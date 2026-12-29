export interface OpenFiliateWebConfig {
  publishableKey: string;
  endpoint?: string;
  cookieDomain?: string;
  autoDecorateDomains?: string[];
  shopifyDomains?: string[];
  attributionModel?: "last_touch" | "first_touch";
  consentMode?: "granted" | "opt-in";
}

export interface CouponValidationResponse {
  valid: boolean;
  code?: string;
  discountLabel?: string | null;
  cookieWindowDays?: number;
  clickId?: string | null;
  reason?: string;
  affiliate?: { displayName: string; referralHandle?: string };
  rewardPayload?: {
    stripePromotionCodeId?: string | null;
    mobileOfferingKey?: string | null;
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
  let memoryClickId: string | null = null;
  let memoryCouponCode: string | null = null;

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

  function getClickId(): string | null {
    if (memoryClickId) return memoryClickId;
    if (typeof document === "undefined") return null;
    const match =
      document.cookie.match(/(?:^|; )_of_clk=([^;]*)/) ??
      document.cookie.match(/(?:^|; )_of_clk_js=([^;]*)/);
    if (match?.[1]) {
      const decoded = safeDecodeUri(match[1]);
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
    const match = document.cookie.match(/(?:^|; )_of_cpn=([^;]*)/);
    if (match?.[1]) {
      memoryCouponCode = safeDecodeUri(match[1]);
      return memoryCouponCode;
    }
    try {
      const raw = localStorage.getItem("_of_cpn");
      if (raw) {
        const parsed = JSON.parse(raw) as { code?: string; v?: string; exp: number };
        const code = parsed.code ?? parsed.v;
        if (parsed.exp > Date.now() && code) {
          memoryCouponCode = code;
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
    if (!consentGranted || typeof document === "undefined") return;
    const maxAge = Math.max(86400, cookieDays * 86400);
    const domainAttr = config.cookieDomain ? `; Domain=${config.cookieDomain}` : "";
    const secureAttr = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `_of_clk=${encodeURIComponent(clickId)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureAttr}${domainAttr}`;
    if (!document.cookie.match(/(?:^|; )_of_fclk=([^;]*)/)) {
      document.cookie = `_of_fclk=${encodeURIComponent(clickId)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureAttr}${domainAttr}`;
    }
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
    if (!consentGranted || typeof document === "undefined") return;
    const maxAge = Math.max(86400, cookieDays * 86400);
    const domainAttr = config.cookieDomain ? `; Domain=${config.cookieDomain}` : "";
    const secureAttr = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `_of_cpn=${encodeURIComponent(normalized)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secureAttr}${domainAttr}`;
    try {
      localStorage.setItem("_of_cpn", JSON.stringify({ code: normalized, exp: Date.now() + maxAge * 1000 }));
    } catch {
      // ignore
    }
  }

  function clearCoupon(): void {
    memoryCouponCode = null;
    if (typeof document === "undefined") return;
    const secureAttr = typeof location !== "undefined" && location.protocol === "https:" ? "; Secure" : "";
    const domainAttr = config.cookieDomain ? `; Domain=${config.cookieDomain}` : "";
    document.cookie = `_of_cpn=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}${domainAttr}`;
    if (domainAttr) {
      document.cookie = `_of_cpn=; Path=/; Max-Age=0; SameSite=Lax${secureAttr}`;
    }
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

  function setConsent(granted: boolean): void {
    consentGranted = granted;
    if (granted) {
      if (memoryClickId) setClickId(memoryClickId);
      if (memoryCouponCode) setCoupon(memoryCouponCode);
    }
  }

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
  }): Promise<{ clickId: string; cookieWindowDays: number; attributionModel?: "last_touch" | "first_touch" }> {
    const res = await fetch(`${baseUrl}/v1/sdk/clicks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.publishableKey}`,
      },
      body: JSON.stringify({
        ...input,
        landingUrl: sanitizeLandingUrl(input.landingUrl ?? (typeof location !== "undefined" ? location.href : undefined)),
        referrer: input.referrer ?? (typeof document !== "undefined" ? document.referrer || null : null),
      }),
    });
    if (!res.ok) throw new Error(`OpenFiliate trackClick failed: ${res.status}`);
    const data = (await res.json()) as {
      clickId: string;
      cookieWindowDays: number;
      attributionModel?: "last_touch" | "first_touch";
      banner?: { couponCode?: string | null };
    };
    const priorClickId = getClickId();
    const isFirstTouch = config.attributionModel === "first_touch" || data.attributionModel === "first_touch";
    if (!(isFirstTouch && priorClickId)) {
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
        landingUrl: sanitizeLandingUrl(typeof location !== "undefined" ? location.href : undefined),
        referrer: typeof document !== "undefined" ? document.referrer || null : null,
      }),
    });
    if (!res.ok && res.status >= 500) {
      throw new Error(`OpenFiliate validateCoupon failed: ${res.status}`);
    }
    return (await res.json()) as CouponValidationResponse;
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
    };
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
