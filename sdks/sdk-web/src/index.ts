export interface OpenFiliateWebConfig {
  publishableKey: string;
  endpoint?: string;
  cookieDomain?: string;
  autoDecorateDomains?: string[];
  shopifyDomains?: string[];
  attributionModel?: "last_touch" | "first_touch";
  /**
   * `"opt-in"` stores nothing in the browser until `setConsent(true)`. Otherwise ids are stored, except where
   * OpenFiliate answers that this visitor must be asked first (programs that ask EEA, UK and Swiss visitors) or
   * the partner link says so (`of_c=1` in the address): then they also wait for `setConsent(true)`.
   */
  consentMode?: "granted" | "opt-in";
}

export interface CouponValidationResponse {
  valid: boolean;
  code?: string;
  discountLabel?: string | null;
  cookieWindowDays?: number;
  clickId?: string | null;
  reason?: string;
  /** This visitor must agree first: until `setConsent(true)` the code is only kept in memory. */
  consentRequired?: boolean;
  affiliate?: { displayName: string; referralHandle?: string };
  rewardPayload?: {
    stripePromotionCodeId?: string | null;
    mobileOfferingKey?: string | null;
    appleOfferIdentifier?: string | null;
    googlePlayOfferId?: string | null;
    subscriberAttributes?: Record<string, string>;
  };
}

/**
 * Browser code is public, so it may only carry a publishable key (`of_pk_...`). A secret key
 * (`of_sk_...`) or OAuth token (`of_oat_...`) here would let anyone who opens the page act as you.
 */
export function assertPublishableKey(key: unknown, where = "the browser"): void {
  const k = typeof key === "string" ? key.trim() : "";
  if (k.startsWith("of_sk_") || k.startsWith("of_oat_")) {
    throw new Error(
      `OpenFiliate: a secret key or OAuth token (${k.slice(0, 7)}...) can't be used in ${where}. ` +
        "Anyone who opens your page or app could read it. Use your publishable key (of_pk_...) here, " +
        "and keep secret keys on your server.",
    );
  }
}

export function createOpenFiliateClient(config: OpenFiliateWebConfig) {
  assertPublishableKey(config.publishableKey);
  const baseUrl = (config.endpoint ?? "https://t.openfiliate.com").replace(/\/$/, "");
  let consentGranted = config.consentMode !== "opt-in";
  /** The visitor said yes on this page: an answer that asks for consent in their region can't take it back. */
  let consentStated = false;
  let memoryClickId: string | null = null;
  let memoryFirstClickId: string | null = null;
  let memoryCouponCode: string | null = null;
  /** How long each may still be stored: the program's window, or what was left of it when read from the browser. */
  let clickDays = 30;
  let couponDays = 30;

  function safeDecodeUri(raw: string): string {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  function sanitizeLandingUrl(rawUrl: string | undefined): string | undefined {
    if (!rawUrl) return undefined;
    try {
      const u = new URL(rawUrl);
      for (const k of ["code", "state", "token", "access_token", "id_token", "reset", "sso", "invite"]) {
        u.searchParams.delete(k);
      }
      return u.toString();
    } catch {
      return undefined;
    }
  }

  function isValidClickId(cid: string | null | undefined): cid is string {
    return typeof cid === "string" && /^[a-zA-Z0-9_-]{4,64}$/.test(cid);
  }

  function askFirst(needed: unknown): void {
    if (needed && !consentStated) consentGranted = false;
  }
  if (typeof location !== "undefined") askFirst(new URLSearchParams(location.search).get("of_c"));

  function readCookie(name: string): string | null {
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return match?.[1] ? safeDecodeUri(match[1]) : null;
  }

  function writeCookie(name: string, value: string, maxAge: number): void {
    const secureAttr = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
    const base = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureAttr}`;
    document.cookie = config.cookieDomain ? `${base}; Domain=${config.cookieDomain}` : base;
    if (!maxAge && config.cookieDomain) document.cookie = base;
  }

  function getClickId(): string | null {
    if (memoryClickId) return memoryClickId;
    if (typeof document === "undefined") return null;
    const decoded = readCookie("_of_clk") ?? readCookie("_of_clk_js");
    if (decoded) {
      const norm = decoded.startsWith("of_clk_") ? decoded.slice(3) : decoded;
      if (isValidClickId(norm)) {
        memoryClickId = norm;
        return memoryClickId;
      }
    }
    try {
      const raw = localStorage.getItem("_of_clk");
      if (raw) {
        const parsed = JSON.parse(raw) as { id?: string; v?: string; exp: number; code?: string; c?: string };
        const cid = parsed.id ?? parsed.v;
        const cpn = parsed.code ?? parsed.c;
        if (parsed.exp > Date.now() && isValidClickId(cid)) {
          memoryClickId = cid;
          clickDays = (parsed.exp - Date.now()) / 86_400_000;
          if (cpn && !memoryCouponCode) memoryCouponCode = cpn;
          return cid;
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  function getCoupon(): string | null {
    if (memoryCouponCode) return memoryCouponCode;
    if (typeof document === "undefined") return null;
    memoryCouponCode = readCookie("_of_cpn");
    if (memoryCouponCode) return memoryCouponCode;
    try {
      const raw = localStorage.getItem("_of_cpn");
      if (raw) {
        const parsed = JSON.parse(raw) as { code?: string; v?: string; exp: number };
        const code = parsed.code ?? parsed.v;
        if (parsed.exp > Date.now() && code) {
          memoryCouponCode = code;
          couponDays = (parsed.exp - Date.now()) / 86_400_000;
          return code;
        }
      }
    } catch {
      // ignore
    }
    getClickId();
    return memoryCouponCode;
  }

  function setClickId(clickId: string, cookieDays = 30): void {
    if (!isValidClickId(clickId)) return;
    memoryClickId = clickId;
    memoryFirstClickId ??= clickId;
    clickDays = cookieDays;
    if (!consentGranted || typeof document === "undefined") return;
    const maxAge = Math.max(86400, Math.floor(cookieDays * 86400));
    writeCookie("_of_clk", clickId, maxAge);
    if (!readCookie("_of_fclk")) writeCookie("_of_fclk", memoryFirstClickId, maxAge);
    try {
      localStorage.setItem("_of_clk", JSON.stringify({ id: clickId, exp: Date.now() + maxAge * 1000, code: memoryCouponCode }));
    } catch {
      // ignore
    }
  }

  function setCoupon(code: string, cookieDays = 30): void {
    const normalized = code.trim().toUpperCase();
    if (!normalized) return;
    memoryCouponCode = normalized;
    couponDays = cookieDays;
    if (!consentGranted || typeof document === "undefined") return;
    const maxAge = Math.max(86400, Math.floor(cookieDays * 86400));
    writeCookie("_of_cpn", normalized, maxAge);
    try {
      localStorage.setItem("_of_cpn", JSON.stringify({ code: normalized, exp: Date.now() + maxAge * 1000 }));
    } catch {
      // ignore
    }
  }

  function clearCoupon(): void {
    memoryCouponCode = null;
    if (typeof document === "undefined") return;
    writeCookie("_of_cpn", "", 0);
    try {
      localStorage.removeItem("_of_cpn");
      const rawClk = localStorage.getItem("_of_clk");
      if (rawClk) {
        const parsedClk = JSON.parse(rawClk) as { id?: string; v?: string; exp?: number };
        localStorage.setItem("_of_clk", JSON.stringify({ id: parsedClk.id ?? parsedClk.v, exp: parsedClk.exp }));
      }
    } catch {
      // ignore
    }
  }

  /**
   * The visitor's answer. `true` stores what this page knows, for the days it has left; `false` removes the stored
   * ids (a server-set HttpOnly cookie is out of a script's reach) and keeps them only until the page is closed.
   */
  function setConsent(granted: boolean): void {
    consentGranted = consentStated = granted;
    if (granted && heldClick) {
      const held = heldClick;
      heldClick = null;
      void trackClick(held).catch(() => {});
    }
    if (typeof document === "undefined") return;
    const clickId = getClickId();
    const couponCode = getCoupon();
    if (granted) {
      if (clickId && clickId !== (readCookie("_of_clk") ?? readCookie("_of_clk_js"))) setClickId(clickId, clickDays);
      if (couponCode && couponCode !== readCookie("_of_cpn")) setCoupon(couponCode, couponDays);
      return;
    }
    memoryFirstClickId = readCookie("_of_fclk") ?? memoryFirstClickId;
    for (const name of ["_of_clk", "_of_clk_js", "_of_fclk", "_of_cpn"]) {
      writeCookie(name, "", 0);
      try {
        localStorage.removeItem(name);
      } catch {
        // ignore
      }
    }
  }

  /** A visit that waits for a yes: a partner's short link said to ask this visitor first. */
  let heldClick: Parameters<typeof trackClick>[0] | null = null;

  /**
   * Reports a visit. On a page opened from a short link that says to ask first (`of_c=1`), nothing is sent until
   * `setConsent(true)`: the answer then has `clickId: null` and `consentRequired: true`.
   */
  async function trackClick(input: {
    handle: string;
    landingUrl?: string;
    referrer?: string | null;
    sub1?: string;
    sub2?: string;
    sub3?: string;
    sub4?: string;
    sub5?: string;
    isLegacyTap?: boolean;
  }): Promise<{ clickId: string | null; cookieWindowDays: number; attributionModel?: "last_touch" | "first_touch"; consentRequired?: boolean }> {
    const landingUrl = sanitizeLandingUrl(input.landingUrl ?? (typeof location !== "undefined" ? location.href : undefined));
    if (!consentStated && landingUrl && new URL(landingUrl).searchParams.get("of_c")) {
      heldClick = { ...input, landingUrl };
      return { clickId: null, cookieWindowDays: clickDays, consentRequired: true };
    }
    const res = await fetch(`${baseUrl}/v1/sdk/clicks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        ...input,
        landingUrl,
        referrer: input.referrer ?? (typeof document !== "undefined" ? document.referrer || null : null),
        consent: consentStated || undefined,
      }),
    });
    if (!res.ok) throw new Error(`OpenFiliate trackClick failed: ${res.status}`);
    const data = (await res.json()) as {
      clickId: string | null;
      cookieWindowDays: number;
      attributionModel?: "last_touch" | "first_touch";
      consentRequired?: boolean;
      banner?: { couponCode?: string | null };
    };
    askFirst(data.consentRequired);
    const priorClickId = getClickId();
    const isFirstTouch = config.attributionModel === "first_touch" || data.attributionModel === "first_touch";
    if (data.clickId && !(isFirstTouch && priorClickId)) {
      setClickId(data.clickId, data.cookieWindowDays);
    }
    return data;
  }

  async function identifyCustomer(input: {
    externalId: string;
    email?: string;
    couponCode?: string;
    subscriptionStatus?: "lead" | "trialing" | "active";
    /** HMAC-SHA256 of `externalId` with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
    /** HMAC-SHA256 of the lowercase `email` with the same secret; a program with signed identify stores the email only with it. */
    emailSignature?: string;
  }): Promise<{ customerId: string | null; attributed: boolean }> {
    const res = await fetch(`${baseUrl}/v1/sdk/customers/identify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        ...input,
        clickId: getClickId(),
        couponCode: input.couponCode ?? getCoupon() ?? undefined,
      }),
    });
    if (!res.ok) throw new Error(`OpenFiliate identifyCustomer failed: ${res.status}`);
    return (await res.json()) as { customerId: string | null; attributed: boolean };
  }

  async function validateCoupon(
    code: string,
    customerExternalId?: string,
    options?: {
      redeem?: boolean;
      /** HMAC-SHA256 of `customerExternalId` with the program's identify secret, computed on your server (required when the program turns on signed identify). */
      identitySignature?: string;
    },
  ): Promise<CouponValidationResponse> {
    if (customerExternalId) {
      const res = await fetch(`${baseUrl}/v1/sdk/coupons/redeem`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.publishableKey}`,
        },
        body: JSON.stringify({
          code,
          customerExternalId,
          platform: "web",
          dryRun: options?.redeem !== true,
          ...(options?.identitySignature ? { identitySignature: options.identitySignature } : {}),
        }),
      });
      if (!res.ok && res.status >= 500) {
        throw new Error(`OpenFiliate redeemCoupon failed: ${res.status}`);
      }
      const json = (await res.json()) as CouponValidationResponse;
      askFirst(json.consentRequired);
      if (json.valid && json.code && options?.redeem === true) setCoupon(json.code);
      return json;
    }

    const res = await fetch(`${baseUrl}/v1/sdk/coupons/validate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        code,
        consent: consentStated || undefined,
        landingUrl: sanitizeLandingUrl(typeof location !== "undefined" ? location.href : undefined),
        referrer: typeof document !== "undefined" ? document.referrer || null : null,
      }),
    });
    if (!res.ok && res.status >= 500) {
      throw new Error(`OpenFiliate validateCoupon failed: ${res.status}`);
    }
    const json = (await res.json()) as CouponValidationResponse;
    askFirst(json.consentRequired);
    return json;
  }

  async function applyCoupon(code: string): Promise<CouponValidationResponse> {
    const result = await validateCoupon(code);
    if (result.valid && result.code) {
      const days = result.cookieWindowDays ?? 30;
      setCoupon(result.code, days);
      if (result.clickId && !getClickId()) setClickId(result.clickId, days);
    }
    return result;
  }

  async function mintSafeLink(input: {
    handle: string;
    sub1?: string;
    landingUrl?: string;
  }): Promise<{ valid: boolean; code?: string; clickId?: string | null; expiresAt?: number | null; discountLabel?: string | null }> {
    const res = await fetch(`${baseUrl}/v1/sdk/safelinks/mint`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        handle: input.handle,
        sub1: input.sub1,
        landingUrl: input.landingUrl ?? (typeof location !== "undefined" ? location.href : undefined),
      }),
    });
    if (!res.ok) throw new Error(`OpenFiliate mintSafeLink failed: ${res.status}`);
    const data = (await res.json()) as {
      valid: boolean;
      code?: string;
      clickId?: string | null;
      expiresAt?: number | null;
      discountLabel?: string | null;
      cookieWindowDays?: number;
      consentRequired?: boolean;
    };
    askFirst(data.consentRequired);
    if (data.valid && data.code) {
      setCoupon(data.code, data.cookieWindowDays ?? 1);
      if (data.clickId && !getClickId()) setClickId(data.clickId, data.cookieWindowDays ?? 30);
    }
    return data;
  }

  function decorateOutboundUrl(targetUrl: string): string {
    const clickId = getClickId();
    const couponCode = getCoupon();
    if (!clickId && !couponCode) return targetUrl;
    try {
      const u = new URL(targetUrl);
      const host = u.hostname.toLowerCase();
      if (host === "buy.stripe.com" || host.endsWith(".stripe.com")) {
        if (clickId && !u.searchParams.has("client_reference_id")) u.searchParams.set("client_reference_id", `of_${clickId}`);
        if (couponCode && !u.searchParams.has("prefilled_promo_code")) u.searchParams.set("prefilled_promo_code", couponCode);
        return u.toString();
      }
      if ((host === "lemonsqueezy.com" || host.endsWith(".lemonsqueezy.com")) && u.pathname.includes("/checkout/buy/")) {
        if (clickId) u.searchParams.set("checkout[custom][of_click_id]", clickId);
        if (couponCode) {
          u.searchParams.set("checkout[custom][of_coupon_code]", couponCode);
          if (!u.searchParams.has("checkout[discount_code]")) u.searchParams.set("checkout[discount_code]", couponCode);
        }
        return u.toString();
      }
      if (host === "polar.sh" || host.endsWith(".polar.sh")) {
        if (clickId) u.searchParams.set("metadata[of_click_id]", clickId);
        if (couponCode && !u.searchParams.has("discount_code")) u.searchParams.set("discount_code", couponCode);
        return u.toString();
      }
      const isShopifyDomain =
        host.endsWith(".myshopify.com") ||
        Boolean(
          config.shopifyDomains?.some(( rawDom ) => {
            const d = rawDom.toLowerCase().replace(/^\./, "");
            return host === d || host.endsWith(`.${d}`);
          }),
        );
      if (isShopifyDomain) {
        if (clickId) u.searchParams.set("attributes[of_click_id]", clickId);
        if (couponCode && !u.pathname.startsWith("/discount/")) {
          const destPath = `${u.pathname}${u.search}`;
          return `${u.origin}/discount/${encodeURIComponent(couponCode)}?redirect=${encodeURIComponent(destPath)}`;
        }
        return u.toString();
      }
      const isSameOrigin = typeof location !== "undefined" && host === location.hostname.toLowerCase();
      const isAllowedCustomDomain = Boolean(
        config.autoDecorateDomains?.some((rawDom) => {
          const d = rawDom.toLowerCase().replace(/^\./, "");
          return host === d || host.endsWith(`.${d}`);
        }),
      );
      if (isSameOrigin || isAllowedCustomDomain) {
        if (clickId) u.searchParams.set("of_cid", clickId);
        if (couponCode) u.searchParams.set("promo", couponCode);
      }
      return u.toString();
    } catch {
      return targetUrl;
    }
  }

  async function recordConversion(input: {
    signedToken: string;
    couponCode?: string | null;
  }): Promise<Record<string, unknown>> {
    const res = await fetch(`${baseUrl}/v1/sdk/conversions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        signedToken: input.signedToken,
        clickId: getClickId(),
        couponCode: input.couponCode ?? getCoupon() ?? null,
      }),
    });
    if (!res.ok) throw new Error(`OpenFiliate recordConversion failed: ${res.status}`);
    return (await res.json()) as Record<string, unknown>;
  }

  async function loadReferralWidget(input: {
    email: string;
    displayName?: string;
    externalCustomerId?: string;
    programId?: string;
    customerSignature?: string;
    signedUserToken?: string;
  }) {
    const res = await fetch(`${baseUrl}/v1/sdk/referral-widget`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        ...input,
        customerSignature: input.customerSignature ?? input.signedUserToken,
      }),
    });
    if (!res.ok) throw new Error(`OpenFiliate loadReferralWidget failed: ${res.status}`);
    return (await res.json()) as {
      referralUrl: string;
      shortUrl: string;
      couponCode: string | null;
      friendDiscountLabel: string;
      advocateRewardLabel: string;
      portalSsoUrl: string;
      stats: { clicks: number; referrals: number; totalEarnedMinor: number; currency: string };
      cardHtml?: string;
    };
  }

  async function mountReferralWidget(
    target: string | HTMLElement,
    input: {
      email: string;
      displayName?: string;
      externalCustomerId?: string;
      programId?: string;
      signedUserToken?: string;
    },
  ) {
    if (typeof document === "undefined") return null;
    const el = typeof target === "string" ? document.querySelector<HTMLElement>(target) : target;
    if (!el) return null;
    const data = await loadReferralWidget(input);
    const root = el.shadowRoot ?? el.attachShadow({ mode: "open" });
    root.textContent = "";
    const card = document.createElement("div");
    card.style.cssText =
      "border:1px solid rgba(128,128,128,.25);border-radius:12px;padding:14px;font:14px system-ui,sans-serif;display:grid;gap:8px";
    const title = document.createElement("strong");
    title.textContent = data.advocateRewardLabel || "Refer & Earn";
    card.appendChild(title);
    if (data.friendDiscountLabel) {
      const sub = document.createElement("div");
      sub.textContent = data.friendDiscountLabel;
      card.appendChild(sub);
    }
    const shareUrl = data.shortUrl || data.referralUrl || "";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:8px;align-items:center";
    const inp = document.createElement("input");
    inp.readOnly = true;
    inp.value = shareUrl;
    inp.style.cssText = "flex:1;padding:6px 8px;border:1px solid rgba(128,128,128,.35);border-radius:6px";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.setAttribute("data-of-copy", shareUrl);
    copyBtn.textContent = "Copy";
    copyBtn.style.cssText = "padding:6px 12px;border-radius:6px;cursor:pointer";
    copyBtn.addEventListener("click", () => {
      navigator.clipboard?.writeText(shareUrl).catch(() => {});
      copyBtn.textContent = "Copied ✓";
    });
    row.appendChild(inp);
    row.appendChild(copyBtn);
    card.appendChild(row);
    root.appendChild(card);
    return data;
  }

  return {
    getClickId,
    setClickId,
    getCoupon,
    setCoupon,
    clearCoupon,
    setConsent,
    trackClick,
    identifyCustomer,
    validateCoupon,
    applyCoupon,
    mintSafeLink,
    recordConversion,
    loadReferralWidget,
    mountReferralWidget,
    decorateOutboundUrl,
  };
}

export type OpenFiliateWebClient = ReturnType<typeof createOpenFiliateClient>;
