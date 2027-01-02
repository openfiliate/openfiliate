import { normalizeCouponCode, signPayloadToken, verifyWebhookHeader } from "./signing.js";

export interface OpenFiliateServerConfig {
  secretKey: string;
  publishableKey?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  /** Milliseconds before an API request is aborted (default 10000). */
  timeoutMs?: number;
}

/**
 * An error answer from the OpenFiliate API. `message` keeps the same text as earlier versions
 * ("OpenFiliate API POST /v1/... failed (400): <body>"); the API's details are on the fields.
 */
export class OpenFiliateApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly apiMessage: string;
  readonly requestId: string | null;
  readonly docUrl: string | null;
  readonly body: string;

  constructor(method: string, path: string, status: number, body: string, requestIdHeader: string | null = null) {
    super(`OpenFiliate API ${method} ${path} failed (${status}): ${body}`);
    this.name = "OpenFiliateApiError";
    this.status = status;
    this.body = body;
    type ErrorFields = { code?: unknown; message?: unknown; request_id?: unknown; doc_url?: unknown };
    let err: ErrorFields | null = null;
    try {
      const parsed = JSON.parse(body) as { error?: unknown } | null;
      if (parsed && typeof parsed.error === "object" && parsed.error !== null) err = parsed.error as ErrorFields;
    } catch {
      err = null;
    }
    this.code = typeof err?.code === "string" ? err.code : `http_${status}`;
    this.apiMessage = typeof err?.message === "string" ? err.message : body;
    this.requestId = typeof err?.request_id === "string" ? err.request_id : requestIdHeader;
    this.docUrl = typeof err?.doc_url === "string" ? err.doc_url : null;
  }
}

export interface TrackingCookieMiddlewareOptions {
  cookieDomain?: string;
  maxAgeDays?: number;
  queryParams?: string[];
  couponQueryParams?: string[];
  cookieName?: string;
  couponCookieName?: string;
  httpOnly?: boolean;
  attributionModel?: "last_touch" | "first_touch";
  /**
   * The visitor's IP address, as your framework resolved it from proxies you trust (for example
   * Express `req.ip` with `trust proxy` set). Forwarded to OpenFiliate for click fraud checks.
   * Without it, the SDK only uses `CF-Connecting-IP` when the request really came through Cloudflare
   * (a Workers request with a `cf` object); it never trusts a client-supplied `X-Forwarded-For`.
   */
  clientIp?: string | null;
  /**
   * The visitor's country (ISO 3166-1 alpha-2) from a source you trust: your edge's geolocation header
   * (for example Vercel's `x-vercel-ip-country`, CloudFront's `cloudfront-viewer-country`). On
   * Cloudflare Workers it is read from `request.cf.country` automatically. Programs with the consent
   * policy "auto" store nothing for EEA, UK and Swiss visitors until consent (see `consentGiven`). Without a
   * country the API can't tell, and the cookies are set.
   */
  visitorCountry?: string | null;
  /**
   * True when your consent banner has recorded this visitor's consent to tracking cookies. Without it,
   * no cookie is set for visitors the API says need consent, nor while `of_c=1` is in the address: partner
   * links add it for those visitors, so keep it if your site cleans up unknown parameters. The attribution
   * is still passed to your handler for this request.
   */
  consentGiven?: boolean;
}

/** The visitor's country: the caller's value, else Cloudflare's own `request.cf.country`. */
export function resolveVisitorCountry(request: Request, given?: string | null): string | null {
  const c = typeof given === "string" ? given.trim().toUpperCase() : "";
  if (/^[A-Z0-9]{2}$/.test(c)) return c;
  const cf = (request as Request & { cf?: { country?: unknown } }).cf;
  return cf && typeof cf.country === "string" && /^[A-Z0-9]{2}$/i.test(cf.country) ? cf.country.toUpperCase() : null;
}

/**
 * The visitor IP to forward: the caller's own value, else Cloudflare's `CF-Connecting-IP` when
 * running on Cloudflare (where Cloudflare sets it and strips client copies). Any other proxy
 * header could be typed by the visitor, so it is not used by default.
 */
export function resolveVisitorIp(request: Request, clientIp?: string | null): string | null {
  const given = typeof clientIp === "string" ? clientIp.trim() : "";
  if (given) return given;
  const cf = (request as Request & { cf?: unknown }).cf;
  if (cf && typeof cf === "object") {
    return request.headers.get("CF-Connecting-IP")?.trim() || null;
  }
  return null;
}

/** A web-standard `Request`, or a Node.js request (Express, Fastify, `http`), whose headers are a plain object. */
export type CookieRequest = Request | { headers: Headers | Record<string, string | string[] | undefined> };

function cookieHeaderOf(request: CookieRequest): string | null {
  const headers = request.headers as Headers | Record<string, string | string[] | undefined>;
  if (typeof (headers as Headers).get === "function") return (headers as Headers).get("Cookie");
  const value = (headers as Record<string, string | string[] | undefined>).cookie;
  return (Array.isArray(value) ? value.join("; ") : value) || null;
}

function sanitizeTrackingLandingUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    for (const k of ["code", "state", "token", "access_token", "id_token", "reset", "sso", "invite"]) {
      u.searchParams.delete(k);
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

/**
 * Zero-Node-dependency Web-Standard Server SDK for Cloudflare Workers, Next.js, Hono, Remix, Express.
 * Includes Safari ITP Origin Server First-Party Cookie Middleware (`withTrackingCookie`).
 */
export class OpenFiliateServer {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: OpenFiliateServerConfig) {
    this.baseUrl = (config.baseUrl ?? "https://app.openfiliate.com").replace(/\/$/, "");
    // Keys from different environments would record clicks in one mode and sales in the other.
    const envOf = (k: string | undefined) => (k ? (/_test_/.test(k) ? "test" : /_live_/.test(k) ? "live" : null) : null);
    const skEnv = envOf(config.secretKey);
    const pkEnv = envOf(config.publishableKey);
    if (skEnv && pkEnv && skEnv !== pkEnv) {
      throw new Error(
        `OpenFiliate: publishableKey is a ${pkEnv} key but secretKey is a ${skEnv} key. Use keys from the same environment.`,
      );
    }
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs && config.timeoutMs > 0 ? config.timeoutMs : 10_000;
  }

  private readonly timeoutMs: number;

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.secretKey}`,
      "Content-Type": "application/json",
    };
    if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new OpenFiliateApiError(method, path, res.status, await res.text(), res.headers.get("X-Request-Id"));
    }
    return (await res.json()) as T;
  }

  readClickCookie(request: CookieRequest, cookieName = "_of_clk"): string | null {
    const cookieHeader = cookieHeaderOf(request);
    if (!cookieHeader) return null;
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=");
      if (idx === -1) continue;
      if (part.slice(0, idx).trim() === cookieName) {
        const rawVal = part.slice(idx + 1).trim();
        try {
          return decodeURIComponent(rawVal);
        } catch {
          return rawVal;
        }
      }
    }
    return null;
  }

  readCouponCookie(request: CookieRequest, cookieName = "_of_cpn"): string | null {
    const raw = this.readClickCookie(request, cookieName);
    return raw ? normalizeCouponCode(raw) : null;
  }

  /** The visitor's click and code. Takes a web `Request` or a Node.js one (Express, Fastify, `http`). */
  readAttributionCookies(
    request: CookieRequest,
    options: { clickCookieName?: string; couponCookieName?: string } = {},
  ): { clickId: string | null; firstClickId: string | null; couponCode: string | null } {
    const baseName = options.clickCookieName ?? "_of_clk";
    return {
      clickId: this.readClickCookie(request, baseName) ?? this.readClickCookie(request, `${baseName}_js`),
      firstClickId: this.readClickCookie(request, "_of_fclk"),
      couponCode: this.readCouponCookie(request, options.couponCookieName ?? "_of_cpn"),
    };
  }

  /**
   * Defeats Safari ITP 7-day JS cookie expiration by minting real origin-server `Set-Cookie`
   * headers (30-90 days) whenever `?via=`, `?ref=`, `?tap_s=`, `?of_cid=`, OR `?promo=`/`?code=` arrives!
   */
  async withTrackingCookie(
    request: Request,
    next: (req: Request, attribution: { clickId: string | null; couponCode: string | null }) => Promise<Response>,
    options: TrackingCookieMiddlewareOptions = {},
  ): Promise<Response> {
    const cookieName = options.cookieName ?? "_of_clk";
    const couponCookieName = options.couponCookieName ?? "_of_cpn";
    const url = new URL(request.url);
    const urlWindowDays = Number(url.searchParams.get("of_w"));
    let resolvedMaxAgeDays =
      options.maxAgeDays ?? (Number.isFinite(urlWindowDays) && urlWindowDays > 0 ? urlWindowDays : 60);
    const existingClickCookie =
      this.readClickCookie(request, cookieName) ?? this.readClickCookie(request, `${cookieName}_js`);
    const existingFirstClickCookie = this.readClickCookie(request, "_of_fclk");
    const existingCouponCookie = this.readCouponCookie(request, couponCookieName);
    let serverFirstTouch = options.attributionModel === "first_touch";
    const rawOfCid = url.searchParams.get("of_cid");
    const cleanOfCid = rawOfCid?.startsWith("of_clk_") ? rawOfCid.slice(3) : rawOfCid;
    let clickId = cleanOfCid && /^[a-zA-Z0-9_-]{4,64}$/.test(cleanOfCid) ? cleanOfCid : null;
    if (serverFirstTouch && existingClickCookie) {
      clickId = null;
    }
    let mintClickCookie = Boolean(clickId);
    // `of_c`: the partner link already found out that this visitor must be asked first.
    let consentBlocked = Boolean(url.searchParams.get("of_c")) && !options.consentGiven;
    const visitorCountry = resolveVisitorCountry(request, options.visitorCountry);

    const visitorIp = resolveVisitorIp(request, options.clientIp);
    const visitorUa = request.headers.get("User-Agent");
    // Server-side forwarding uses the secret key when there is one: the API trusts X-Forwarded-For
    // (the visitor's IP) only from a secret key, so per-visitor rate limits and IP signals stay
    // per visitor instead of collapsing onto this server's IP. The publishable key is the fallback.
    const sdkAuthKey = this.config.secretKey || this.config.publishableKey;
    const buildSdkHeaders = (): Record<string, string> => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${sdkAuthKey}`,
      ...(visitorIp ? { "X-Forwarded-For": visitorIp } : {}),
      ...(visitorUa ? { "User-Agent": visitorUa } : {}),
    });
    const cleanLanding = sanitizeTrackingLandingUrl(request.url);

    let couponCode: string | null = null;
    const couponParams = options.couponQueryParams ?? ["promo", "coupon", "discount"];
    for (const cp of couponParams) {
      const rawPromo = url.searchParams.get(cp);
      if (rawPromo) {
        const cleanCode = normalizeCouponCode(rawPromo);
        if (cleanCode) {
          if (sdkAuthKey) {
            try {
              const valRes = await this.fetchImpl(`${this.baseUrl}/v1/sdk/coupons/validate`, {
                method: "POST",
                signal: AbortSignal.timeout(2500),
                headers: buildSdkHeaders(),
                body: JSON.stringify({
                  code: cleanCode,
                  visitorCountry,
                  consent: options.consentGiven,
                  landingUrl: cleanLanding,
                  referrer: request.headers.get("Referer"),
                  sub1: url.searchParams.get("sub1") ?? url.searchParams.get("tm_subid1"),
                }),
              });
              if (valRes.ok) {
                const parsed = (await valRes.json()) as {
                  valid?: boolean;
                  code?: string;
                  clickId?: string | null;
                  cookieWindowDays?: number;
                  consentRequired?: boolean;
                };
                if (parsed.consentRequired && !options.consentGiven) consentBlocked = true;
                if (parsed.valid && parsed.code) {
                  couponCode = parsed.code;
                  if (options.maxAgeDays == null && parsed.cookieWindowDays && parsed.cookieWindowDays > 0) {
                    resolvedMaxAgeDays = parsed.cookieWindowDays;
                  }
                  if (parsed.clickId && /^[a-zA-Z0-9_-]{4,64}$/.test(parsed.clickId) && !clickId) {
                    clickId = parsed.clickId;
                    mintClickCookie = true;
                  }
                }
              }
            } catch {
              // Fail open so transient tracking latency never breaks merchant origin requests
            }
          } else {
            couponCode = cleanCode;
          }
        }
        break;
      }
    }

    if (!clickId) {
      const params = options.queryParams ?? ["via", "ref", "aff", "tap_s", "fpr", "dub_id", "am_id"];
      for (const p of params) {
        const handle = url.searchParams.get(p);
        // A partner's short link said to ask this visitor first: the visit is not reported before a yes.
        if (handle && sdkAuthKey && !consentBlocked) {
          try {
            const clickRes = await this.fetchImpl(`${this.baseUrl}/v1/sdk/clicks`, {
              method: "POST",
              signal: AbortSignal.timeout(2500),
              headers: buildSdkHeaders(),
              body: JSON.stringify({
                handle,
                visitorCountry,
                consent: options.consentGiven,
                userAgent: visitorUa,
                isLegacyTap: p === "tap_s",
                landingUrl: cleanLanding,
                referrer: request.headers.get("Referer"),
                sub1: url.searchParams.get("sub1") ?? url.searchParams.get("tm_subid1"),
                sub2: url.searchParams.get("sub2") ?? url.searchParams.get("tm_subid2"),
                sub3: url.searchParams.get("sub3"),
                sub4: url.searchParams.get("sub4"),
                sub5: url.searchParams.get("sub5"),
              }),
            });
            if (clickRes.ok) {
              const parsed = (await clickRes.json()) as {
                clickId?: string;
                cookieWindowDays?: number;
                attributionModel?: "last_touch" | "first_touch";
                banner?: { couponCode?: string | null };
                consentRequired?: boolean;
              };
              if (parsed.consentRequired && !options.consentGiven) consentBlocked = true;
              if (parsed.attributionModel === "first_touch") {
                serverFirstTouch = true;
              }
              if (options.maxAgeDays == null && parsed.cookieWindowDays && parsed.cookieWindowDays > 0) {
                resolvedMaxAgeDays = parsed.cookieWindowDays;
              }
              if (
                parsed.clickId &&
                /^[a-zA-Z0-9_-]{4,64}$/.test(parsed.clickId) &&
                !(serverFirstTouch && existingClickCookie)
              ) {
                clickId = parsed.clickId;
                mintClickCookie = true;
              }
            }
          } catch {
            // Fail open on transient network errors
          }
          break;
        }
      }
    }

    if (serverFirstTouch && (existingClickCookie || existingCouponCookie)) {
      couponCode = null;
    }
    const activeClickId = clickId ?? existingClickCookie;
    const activeCouponCode = couponCode ?? existingCouponCookie;
    const response = await next(request, { clickId: activeClickId, couponCode: activeCouponCode });

    // EEA / UK / Swiss visitor of a program that asks first, without recorded consent: nothing is stored.
    if (!consentBlocked && ((mintClickCookie && clickId) || couponCode)) {
      const maxAgeSec = Math.max(1, Math.round(resolvedMaxAgeDays)) * 86_400;
      const cloned = new Response(response.body, response);
      // This response now carries one visitor's attribution cookie: it must never be stored by a
      // shared cache (CDN, framework cache) and replayed to other visitors.
      const cc = (cloned.headers.get("Cache-Control") ?? "").toLowerCase();
      if (!/\b(private|no-store)\b/.test(cc)) cloned.headers.set("Cache-Control", "private, no-cache, max-age=0");
      cloned.headers.append("Vary", "Cookie");
      const dom = options.cookieDomain ? `; Domain=${options.cookieDomain}` : "";
      const sec = url.protocol === "https:" ? "; Secure" : "";
      const httpOnlyAttr = options.httpOnly === false ? "" : "; HttpOnly";
      if (mintClickCookie && clickId) {
        cloned.headers.append(
          "Set-Cookie",
          `${cookieName}=${encodeURIComponent(clickId)}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${sec}${httpOnlyAttr}${dom}`,
        );
        // Emit companion JS-readable cookie so client-side `of.js` / `sdk-web` can decorate Stripe/Paddle/Polar checkouts after Safari ITP day 7 without firing duplicate clicks!
        if (options.httpOnly !== false) {
          cloned.headers.append(
            "Set-Cookie",
            `${cookieName}_js=${encodeURIComponent(clickId)}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${sec}${dom}`,
          );
        }
        if (!existingFirstClickCookie) {
          cloned.headers.append(
            "Set-Cookie",
            `_of_fclk=${encodeURIComponent(clickId)}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${sec}${httpOnlyAttr}${dom}`,
          );
        }
      }
      if (couponCode) {
        cloned.headers.append(
          "Set-Cookie",
          `${couponCookieName}=${encodeURIComponent(couponCode)}; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${sec}${dom}`,
        );
      }
      return cloned;
    }
    return response;
  }

  readonly customers = {
    upsert: (input: {
      programId: string;
      externalId: string;
      email?: string;
      clickId?: string | null;
      couponCode?: string | null;
      stripeCustomerId?: string;
      subscriptionStatus?: "lead" | "trialing" | "active";
      /** Name of this step on the customer's journey ("Sign up", "Demo booked"). */
      eventName?: string;
    }) => this.request<{ customer: Record<string, unknown>; attributed: boolean }>("POST", "/v1/customers", input),
    /** The customer's conversion path: clicks, codes, sign-up, milestones, sales and refunds in order. */
    journey: (customerId: string) =>
      this.request<{ data: Record<string, unknown> }>("GET", `/v1/customers/${encodeURIComponent(customerId)}/journey`),
  };

  /**
   * Milestones on a customer's journey ("Onboarding completed", "Demo booked"). Never creates a
   * commission. `eventId` makes retries (and the same event sent from the browser) count once.
   */
  readonly events = {
    track: (input: {
      customerExternalId?: string;
      customerId?: string;
      programId?: string;
      eventName: string;
      eventId?: string;
      occurredAt?: number | string;
      properties?: Record<string, string | number | boolean>;
    }) => this.request<{ data: { id: string | null; customerId: string; eventName: string; occurredAt: number; duplicate: boolean } }>("POST", "/v1/events", input),
  };

  readonly conversions = {
    create: (input: {
      programId: string;
      idempotencyKey: string;
      externalOrderId: string;
      customerExternalId: string;
      amountMinor: number;
      taxAmountMinor?: number;
      storeFeeAmountMinor?: number;
      currency: string;
      channel?: "web" | "ios" | "android" | "api";
      eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
      skuCode?: string;
      clickId?: string | null;
      couponCode?: string | null;
      buyerEmail?: string;
      /** @deprecated Accepted and ignored. */
      buyerCardFingerprint?: string;
      referrerDomain?: string;
    }) =>
      this.request<Record<string, unknown>>(
        "POST",
        "/v1/conversions",
        input,
        input.idempotencyKey,
      ),
    record: (input: {
      programId: string;
      externalEventId?: string;
      idempotencyKey?: string;
      externalOrderId: string;
      customerExternalId: string;
      amountMinor?: number;
      grossAmountMinor?: number;
      taxAmountMinor?: number;
      storeFeeAmountMinor?: number;
      currency: string;
      channel?: "web" | "ios" | "android" | "api";
      eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
      skuCode?: string;
      clickId?: string | null;
      couponCode?: string | null;
      buyerEmail?: string;
      /** @deprecated Accepted and ignored. */
      buyerCardFingerprint?: string;
      referrerDomain?: string;
    }) => this.recordConversion(input),
    refund: (
      conversionId: string,
      input: {
        refundAmountMinor: number;
        currency?: string;
        refundCurrency?: string;
        isOriginalCurrency?: boolean;
        isNetOfTax?: boolean;
        fullRefund?: boolean;
        /** Required (3–500 chars): shown to the partner on their adjustment notice. */
        reason: string;
        idempotencyKey?: string;
        /** Your payment provider's refund id. Used as the Idempotency-Key when none is given, so a retried partial refund is applied once. */
        externalRefundId?: string;
      },
    ) => {
      const reason = typeof input.reason === "string" ? input.reason.trim() : "";
      if (reason.length < 3 || reason.length > 500) {
        return Promise.reject(
          new Error("OpenFiliate: refund reason is required: say why in 3-500 characters (the partner sees it on their adjustment notice)."),
        );
      }
      return this.request<Record<string, unknown>>(
        "POST",
        `/v1/conversions/${encodeURIComponent(conversionId)}/refund`,
        { ...input, reason },
        input.idempotencyKey ?? input.externalRefundId,
      );
    },
    reinstate: (
      conversionId: string,
      input: { reason?: string; idempotencyKey?: string } = {},
    ) =>
      this.request<Record<string, unknown>>(
        "POST",
        `/v1/conversions/${encodeURIComponent(conversionId)}/reinstate`,
        input,
        input.idempotencyKey,
      ),
    /**
     * Mints a short-lived HMAC-signed token allowing trusted browser conversion confirmation
     * without exposing `of_sk_*` or allowing DevTools console spoofing!
     * Uses `signingSecret` locally when supplied, or delegates to `/v1/conversions/client-token` automatically!
     */
    signClientConversionToken: async (
      input: {
        programId: string;
        externalOrderId: string;
        customerExternalId: string;
        amountMinor: number;
        currency: string;
        ttlMs?: number;
      },
      signingSecret?: string,
    ): Promise<string> => {
      if (signingSecret) {
        const derivedEnvMode = this.config.secretKey.startsWith("of_sk_test_") ? "test" : "live";
        return signPayloadToken(
          {
            ...input,
            envMode: derivedEnvMode,
            scope: "signed_client_conversion",
            exp: Date.now() + (input.ttlMs ?? 300_000),
          },
          signingSecret,
        );
      }
      const minted = await this.request<{ signedToken: string; expiresAt: number }>(
        "POST",
        "/v1/conversions/client-token",
        input,
      );
      return minted.signedToken;
    },
    /** Mints a server-verified browser conversion token via API (works on Cloud & OSS without sharing SIGNING_SECRET) */
    mintClientConversionToken: (input: {
      programId: string;
      externalOrderId: string;
      customerExternalId: string;
      amountMinor: number;
      currency: string;
      ttlMs?: number;
    }) => this.request<{ signedToken: string; expiresAt: number }>("POST", "/v1/conversions/client-token", input),
  };

  readonly coupons = {
    create: (input: {
      programId: string;
      affiliateId: string;
      code: string;
      buyerDiscountLabel?: string;
      commissionOverrideBps?: number;
      maxRedemptions?: number;
      newCustomersOnly?: boolean;
      /** Milliseconds since the epoch. */
      expiresAt?: number;
      /** In-app offer for this code when it differs from the program's: RevenueCat offering or Adapty placement. */
      mobileOfferingKey?: string;
      /** App Store offer: its reference name in App Store Connect. */
      appleOfferIdentifier?: string;
      /** Google Play offer: the offer ID in the Play Console. */
      googlePlayOfferId?: string;
      stripePromotionCodeId?: string;
    }) => this.request<Record<string, unknown>>("POST", "/v1/coupons", input),
    validate: (input: { programId?: string; code: string }) =>
      this.request<{
        valid: boolean;
        code?: string;
        discountLabel?: string | null;
        reason?: string;
        rewardPayload?: {
          stripePromotionCodeId?: string | null;
          mobileOfferingKey?: string | null;
          appleOfferIdentifier?: string | null;
          googlePlayOfferId?: string | null;
          subscriberAttributes?: Record<string, string>;
        };
      }>("POST", "/v1/sdk/coupons/validate", input),
    rotate: (couponId: string, input: { replacementCode: string; reason?: string }) =>
      this.request<Record<string, unknown>>("POST", `/v1/coupons/${encodeURIComponent(couponId)}/rotate`, input),
  };

  readonly affiliates = {
    mintSsoToken: (affiliateId: string) =>
      this.request<{ token: string; embedUrl: string; expiresAt: number }>(
        "POST",
        `/v1/affiliates/${encodeURIComponent(affiliateId)}/sso-token`,
      ),
  };

  /**
   * Report a sale from ANY payment provider (or your own billing). Pass the click id and/or promo
   * code the buyer used (read them with `readAttributionCookies(request)`, or `of("getClickId")` / `of("getCoupon")`
   * in the browser, and carry them through your checkout). Idempotent on `eventId` (defaults to
   * `orderId`), so retries never double-pay. Renewals keep paying the partner who referred the customer.
   */
  trackSale(input: {
    programId: string;
    orderId: string;
    customerId: string;
    amountMinor: number;
    currency: string;
    taxMinor?: number;
    kind?: "sale" | "renewal";
    eventId?: string;
    clickId?: string | null;
    couponCode?: string | null;
    email?: string;
    productId?: string;
  }) {
    return this.recordConversion({
      programId: input.programId,
      externalEventId: input.eventId ?? `sale:${input.orderId}`,
      externalOrderId: input.orderId,
      customerExternalId: input.customerId,
      amountMinor: input.amountMinor,
      taxAmountMinor: input.taxMinor,
      currency: input.currency,
      eventKind: input.kind === "renewal" ? "renewal" : "initial",
      skuCode: input.productId,
      clickId: input.clickId ?? null,
      couponCode: input.couponCode ?? null,
      buyerEmail: input.email,
    });
  }

  /** Refund or chargeback by YOUR order id; claws back the commission. Idempotent on `refundId`. */
  trackRefund(input: {
    programId: string;
    orderId: string;
    refundId: string;
    amountMinor?: number;
    currency?: string;
    fullRefund?: boolean;
    isDispute?: boolean;
    reason?: string;
  }) {
    return this.request<{ data: Record<string, unknown> }>("POST", "/v1/refunds", input, `refund:${input.refundId}`);
  }

  /** Convenience top-level alias matching Landing & Docs quickstart snippets */
  recordConversion(input: {
    programId: string;
    externalEventId?: string;
    idempotencyKey?: string;
    externalOrderId: string;
    customerExternalId: string;
    amountMinor?: number;
    grossAmountMinor?: number;
    taxAmountMinor?: number;
    storeFeeAmountMinor?: number;
    currency: string;
    channel?: "web" | "ios" | "android" | "api";
    eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
    skuCode?: string;
    clickId?: string | null;
    couponCode?: string | null;
    buyerEmail?: string;
    /** @deprecated Accepted and ignored. */
    buyerCardFingerprint?: string;
    referrerDomain?: string;
  }) {
    const idem = input.idempotencyKey ?? input.externalEventId ?? `sdk:${input.externalOrderId}`;
    return this.request<Record<string, unknown>>(
      "POST",
      "/v1/conversions",
      {
        ...input,
        // A forgotten amount stays missing, so the answer's `warnings` can say so.
        amountMinor: input.amountMinor ?? input.grossAmountMinor,
      },
      idem,
    );
  }

  readonly workflows = {
    triggerMaturation: (programId: string, asOfMs?: number) =>
      this.request<Record<string, unknown>>("POST", "/v1/workflows/mature", { programId, asOfMs }),
    /**
     * Starts the payout workflow (OpenFiliate Cloud only: self-hosted instances answer 404; use
     * `triggerPayoutExport` there). Pass an `idempotencyKey` (for example your own run id): a
     * retried call with the same key and arguments returns the first run's `instanceId` instead of
     * starting a second run (keys are kept for 24 hours). While the first call is still starting the
     * run, a retry gets 409 `idempotency_in_progress`; reusing a key with different arguments gets
     * 422 `idempotency_key_reused`.
     */
    triggerPayout: (programId: string, dryRun = false, options: { idempotencyKey?: string } = {}) =>
      this.request<Record<string, unknown>>("POST", "/v1/workflows/payout", { programId, dryRun }, options.idempotencyKey),
    /**
     * Self-hosted only: starts the payout export workflow for a program (and optionally one batch).
     * It has no dry run. `idempotencyKey` works as in `triggerPayout`: the same key and arguments
     * return the first run's `instanceId` for 24 hours instead of starting another export.
     */
    triggerPayoutExport: (programId: string, options: { batchId?: string; idempotencyKey?: string } = {}) =>
      this.request<Record<string, unknown>>(
        "POST",
        "/v1/workflows/payout-export",
        { programId, ...(options.batchId ? { batchId: options.batchId } : {}) },
        options.idempotencyKey,
      ),
    triggerPartnerLifecycle: (programId: string, affiliateId: string) =>
      this.request<Record<string, unknown>>("POST", "/v1/workflows/partner-lifecycle", { programId, affiliateId }),
    listRuns: () => this.request<{ data: Record<string, unknown>[] }>("GET", "/v1/workflows/runs"),
  };

  readonly webhooks = {
    /**
     * Verifies the `OpenFiliate-Signature` header and parses the event.
     *
     * Pass the RAW request body exactly as received, not JSON you parsed and re-serialized:
     * re-serializing changes spacing and key order, so the signature no longer matches.
     *
     * ```ts
     * // Hono / Workers / Next.js route handler
     * const raw = await request.text();
     * const event = await of.webhooks.verifyAndParse(raw, request.headers.get("OpenFiliate-Signature"), secret);
     * // Express: app.post("/webhooks/openfiliate", express.raw({ type: "application/json" }), (req) =>
     * //   of.webhooks.verifyAndParse(req.body.toString("utf8"), req.get("OpenFiliate-Signature") ?? null, secret));
     * ```
     */
    verifyAndParse: async <T = Record<string, unknown>>(
      rawBody: string,
      signatureHeader: string | null,
      webhookSecret: string,
    ): Promise<T> => {
      const ok = await verifyWebhookHeader(rawBody, signatureHeader, webhookSecret);
      if (!ok) throw new Error("Invalid OpenFiliate-Signature header");
      return JSON.parse(rawBody) as T;
    },
  };
}
