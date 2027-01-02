import { sha256Hex } from "./sha256.js";

export interface OpenFiliateMobileStorage {
  getItem: (key: string) => string | null | Promise<string | null>;
  setItem: (key: string, value: string) => void | Promise<void>;
}

export interface OpenFiliateMobileConfig {
  publishableKey: string;
  endpoint?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  storage?: OpenFiliateMobileStorage;
}

export interface MobileCouponRedemptionResult {
  valid: boolean;
  reason?: string;
  redemptionId?: string;
  couponId?: string;
  code?: string;
  discountLabel?: string | null;
  buyerDiscountLabel?: string | null;
  mobileOfferingKey?: string | null;
  appleOfferIdentifier?: string | null;
  googlePlayOfferId?: string | null;
  appleAppAccountTokenUuid?: string | null;
  googleObfuscatedAccountId?: string | null;
  affiliate?: { displayName: string };
  customer?: {
    id: string;
    externalId: string;
    appleAppAccountTokenUuid: string;
    googleObfuscatedAccountId?: string;
  };
  rewardPayload?: {
    mobileOfferingKey: string | null;
    stripePromotionCodeId: string | null;
    appleOfferIdentifier: string | null;
    googlePlayOfferId?: string | null;
    subscriberAttributes: Record<string, string>;
  };
}

/**
 * App bundles can be unpacked, so an app may only carry a publishable key (`of_pk_...`). A secret
 * key (`of_sk_...`) or OAuth token (`of_oat_...`) shipped in an app would let anyone act as you.
 */
export function assertPublishableKey(key: unknown): void {
  const k = typeof key === "string" ? key.trim() : "";
  if (k.startsWith("of_sk_") || k.startsWith("of_oat_")) {
    throw new Error(
      `OpenFiliate: a secret key or OAuth token (${k.slice(0, 7)}...) can't be used in a mobile app. ` +
        "Anyone can unpack your app and read it. Use your publishable key (of_pk_...) here, " +
        "and keep secret keys on your server.",
    );
  }
}

/**
 * Post-ATT privacy-safe Mobile App SDK (React Native / Expo / Capacitor).
 * Supports BOTH instance usage (`new OpenFiliateMobile(...)`) and static singleton (`OpenFiliateMobile.configure(...)`).
 * Zero IDFA, zero ATT permission prompt required!
 */
export class OpenFiliateMobile {
  private static config: OpenFiliateMobileConfig | null = null;
  private static activeCustomerExternalId: string | null = null;
  private static activeClickId: string | null = null;

  private readonly instanceConfig: OpenFiliateMobileConfig | null;
  private instanceCustomerExternalId: string | null = null;
  private instanceClickId: string | null = null;
  private instanceCouponCode: string | null = null;
  private static activeCouponCode: string | null = null;

  private static resolveDefaultStorage(cfg: OpenFiliateMobileConfig): OpenFiliateMobileStorage | undefined {
    if (cfg.storage) return cfg.storage;
    const g = globalThis as unknown as { localStorage?: OpenFiliateMobileStorage };
    if (typeof g !== "undefined" && g.localStorage) {
      return g.localStorage;
    }
    return undefined;
  }

  constructor(config?: OpenFiliateMobileConfig) {
    if (config) {
      assertPublishableKey(config.publishableKey);
      this.instanceConfig = {
        ...config,
        endpoint: (config.endpoint ?? config.baseUrl ?? "https://t.openfiliate.com").replace(/\/$/, ""),
      };
    } else {
      this.instanceConfig = null;
    }
  }

  static configure(config: OpenFiliateMobileConfig): void {
    assertPublishableKey(config.publishableKey);
    this.config = {
      ...config,
      endpoint: (config.endpoint ?? config.baseUrl ?? "https://t.openfiliate.com").replace(/\/$/, ""),
    };
  }

  static identify(customerExternalId: string): void {
    this.activeCustomerExternalId = customerExternalId;
  }

  identify(customerExternalId: string): void {
    this.instanceCustomerExternalId = customerExternalId;
  }

  async redeemCoupon(input: {
    code: string;
    customerExternalId?: string;
    appUserId?: string;
    /** `Platform.OS`. Left out, OpenFiliate reads it from the request. */
    platform?: "ios" | "android";
    appBundleId?: string;
    metadata?: Record<string, unknown>;
    /** HMAC-SHA256 of the customer id with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
  }): Promise<MobileCouponRedemptionResult> {
    const cfg = this.instanceConfig ?? OpenFiliateMobile.config;
    if (!cfg) {
      throw new Error("Configure OpenFiliateMobile via constructor or OpenFiliateMobile.configure() before redeemCoupon()");
    }
    const customerExternalId =
      input.customerExternalId ??
      input.appUserId ??
      this.instanceCustomerExternalId ??
      OpenFiliateMobile.activeCustomerExternalId;
    if (!customerExternalId) {
      throw new Error("customerExternalId (or appUserId) is required");
    }

    const fetchFn = cfg.fetchImpl ?? fetch;
    const base = (cfg.endpoint ?? cfg.baseUrl ?? "https://t.openfiliate.com").replace(/\/$/, "");
    const res = await fetchFn(`${base}/v1/sdk/coupons/redeem`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.publishableKey}`,
      },
      body: JSON.stringify({
        code: input.code,
        customerExternalId,
        ...(input.platform ? { platform: input.platform } : {}),
        appBundleId: input.appBundleId,
        metadata: input.metadata,
        ...(input.identitySignature ? { identitySignature: input.identitySignature } : {}),
      }),
    });
    if (res.status >= 500) {
      throw new Error(`OpenFiliate redeemCoupon server error (${res.status})`);
    }
    return (await res.json()) as MobileCouponRedemptionResult;
  }

  static async redeemCoupon(input: {
    code: string;
    customerExternalId?: string;
    appUserId?: string;
    /** `Platform.OS`. Left out, OpenFiliate reads it from the request. */
    platform?: "ios" | "android";
    appBundleId?: string;
    metadata?: Record<string, unknown>;
    /** HMAC-SHA256 of the customer id with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
  }): Promise<MobileCouponRedemptionResult> {
    return new OpenFiliateMobile().redeemCoupon(input);
  }

  async redeemCode(input: {
    code: string;
    customerExternalId?: string;
    appUserId?: string;
    platform?: "ios" | "android";
    appBundleId?: string;
    metadata?: Record<string, unknown>;
    /** HMAC-SHA256 of the customer id with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
  }): Promise<MobileCouponRedemptionResult> {
    return this.redeemCoupon(input);
  }

  static async redeemCode(input: {
    code: string;
    customerExternalId?: string;
    appUserId?: string;
    platform?: "ios" | "android";
    appBundleId?: string;
    metadata?: Record<string, unknown>;
    /** HMAC-SHA256 of the customer id with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
  }): Promise<MobileCouponRedemptionResult> {
    return new OpenFiliateMobile().redeemCode(input);
  }

  /**
   * Tracks a Universal Link / App Link deep-link referral handle (`?via=alex`) on app open.
   */
  async trackClick(input: {
    handle: string;
    landingUrl?: string;
    sub1?: string;
    sub2?: string;
    sub3?: string;
  }): Promise<{ clickId: string | null; cookieWindowDays: number }> {
    const cfg = this.instanceConfig ?? OpenFiliateMobile.config;
    if (!cfg) {
      throw new Error("Configure OpenFiliateMobile via constructor or OpenFiliateMobile.configure() before trackClick()");
    }
    const fetchFn = cfg.fetchImpl ?? fetch;
    const base = (cfg.endpoint ?? cfg.baseUrl ?? "https://t.openfiliate.com").replace(/\/$/, "");
    const res = await fetchFn(`${base}/v1/sdk/clicks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.publishableKey}`,
      },
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      throw new Error(`OpenFiliate trackClick failed (${res.status})`);
    }
    const data = (await res.json()) as { clickId: string | null; cookieWindowDays: number };
    if (data.clickId) {
      this.instanceClickId = data.clickId;
      OpenFiliateMobile.activeClickId = data.clickId;
      const store = OpenFiliateMobile.resolveDefaultStorage(cfg);
      if (store) {
        await Promise.resolve(store.setItem("openfiliate:click_id", data.clickId)).catch(() => {});
      }
    }
    return data;
  }

  /**
   * Parses an Android Google Play Install Referrer query string (e.g. `via=alex&promo=ALEX20&sub1=tiktok`)
   * deterministically on first app launch — 100% compliant, zero Advertising ID / fingerprinting!
   */
  async handlePlayInstallReferrer(rawInstallReferrer: string): Promise<{
    clickId: string | null;
    couponCode: string | null;
  }> {
    const cfg = this.instanceConfig ?? OpenFiliateMobile.config;
    if (!cfg || !rawInstallReferrer || !rawInstallReferrer.trim()) {
      return { clickId: null, couponCode: null };
    }
    const cleanQuery = rawInstallReferrer.trim().replace(/^\?/, "");
    const sp = new URLSearchParams(cleanQuery);
    const store = OpenFiliateMobile.resolveDefaultStorage(cfg);

    const directCid = sp.get("of_cid") ?? sp.get("_of_clk");
    let clickId = directCid && /^[a-zA-Z0-9_-]{4,64}$/.test(directCid) ? directCid : null;
    const rawPromo = sp.get("promo") ?? sp.get("coupon") ?? sp.get("discount");
    const couponCode = rawPromo ? rawPromo.trim().toUpperCase() : null;
    if (couponCode) {
      this.instanceCouponCode = couponCode;
      OpenFiliateMobile.activeCouponCode = couponCode;
      if (store) {
        await Promise.resolve(store.setItem("openfiliate:coupon_code", couponCode)).catch(() => {});
      }
    }

    const handle =
      sp.get("via") ?? sp.get("ref") ?? sp.get("aff") ?? sp.get("dub_id") ?? sp.get("utm_content");
    if (!clickId && handle && !handle.startsWith("utm_")) {
      const tracked = await this.trackClick({
        handle,
        sub1: sp.get("sub1") ?? sp.get("utm_source") ?? undefined,
        sub2: sp.get("sub2") ?? sp.get("utm_medium") ?? undefined,
        sub3: sp.get("sub3") ?? sp.get("utm_campaign") ?? undefined,
      }).catch(() => null);
      if (tracked?.clickId) clickId = tracked.clickId;
    } else if (clickId) {
      this.instanceClickId = clickId;
      OpenFiliateMobile.activeClickId = clickId;
      if (store) {
        await Promise.resolve(store.setItem("openfiliate:click_id", clickId)).catch(() => {});
      }
    }
    return { clickId, couponCode };
  }

  static async handlePlayInstallReferrer(rawInstallReferrer: string): Promise<{
    clickId: string | null;
    couponCode: string | null;
  }> {
    return new OpenFiliateMobile().handlePlayInstallReferrer(rawInstallReferrer);
  }

  static async trackClick(input: {
    handle: string;
    landingUrl?: string;
    sub1?: string;
    sub2?: string;
    sub3?: string;
  }): Promise<{ clickId: string | null; cookieWindowDays: number }> {
    return new OpenFiliateMobile().trackClick(input);
  }

  /**
   * Binds an authenticated app user (`externalId` / `appUserId`) to an attribution click or coupon code,
   * returning the deterministic StoreKit 2 `appleAppAccountTokenUuid`.
   */
  async identifyCustomer(input: {
    externalId: string;
    email?: string;
    clickId?: string | null;
    couponCode?: string | null;
    subscriptionStatus?: "lead" | "trialing" | "active";
    /** HMAC-SHA256 of the customer id with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
  }): Promise<{
    attributed: boolean;
    customerId: string | null;
    appleAppAccountTokenUuid?: string;
    googleObfuscatedAccountId?: string;
  }> {
    const cfg = this.instanceConfig ?? OpenFiliateMobile.config;
    if (!cfg) {
      throw new Error("Configure OpenFiliateMobile via constructor or OpenFiliateMobile.configure() before identifyCustomer()");
    }
    this.instanceCustomerExternalId = input.externalId;
    const store = OpenFiliateMobile.resolveDefaultStorage(cfg);
    let storedClickId = input.clickId ?? this.instanceClickId ?? OpenFiliateMobile.activeClickId;
    if (!storedClickId && store) {
      storedClickId = await Promise.resolve(store.getItem("openfiliate:click_id")).catch(() => null);
    }
    let storedCouponCode = input.couponCode ?? this.instanceCouponCode ?? OpenFiliateMobile.activeCouponCode;
    if (!storedCouponCode && store) {
      storedCouponCode = await Promise.resolve(store.getItem("openfiliate:coupon_code")).catch(() => null);
    }
    const fetchFn = cfg.fetchImpl ?? fetch;
    const base = (cfg.endpoint ?? cfg.baseUrl ?? "https://t.openfiliate.com").replace(/\/$/, "");
    const res = await fetchFn(`${base}/v1/sdk/customers/identify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.publishableKey}`,
      },
      body: JSON.stringify({
        ...input,
        clickId: storedClickId,
        couponCode: storedCouponCode ?? input.couponCode,
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenFiliate identifyCustomer failed (${res.status})`);
    }
    const json = (await res.json()) as {
      attributed: boolean;
      customerId: string | null;
      appleAppAccountTokenUuid?: string;
      googleObfuscatedAccountId?: string;
    };
    if (!json.googleObfuscatedAccountId && input.externalId) {
      json.googleObfuscatedAccountId = await OpenFiliateMobile.deriveGoogleObfuscatedAccountId(input.externalId);
    }
    return json;
  }

  static async identifyCustomer(input: {
    externalId: string;
    email?: string;
    clickId?: string | null;
    couponCode?: string | null;
    subscriptionStatus?: "lead" | "trialing" | "active";
    /** HMAC-SHA256 of the customer id with the program's identify secret, computed on your server (required when the program turns on signed identify). */
    identitySignature?: string;
  }): Promise<{
    attributed: boolean;
    customerId: string | null;
    appleAppAccountTokenUuid?: string;
    googleObfuscatedAccountId?: string;
  }> {
    return new OpenFiliateMobile().identifyCustomer(input);
  }

  /**
   * Derives a privacy-safe <=64-char hex identifier for Google Play Billing `setObfuscatedAccountId(...)`,
   * matching RTDN `externalAccountIdentifiers.obfuscatedExternalAccountId` without transmitting raw emails/PII.
   */
  static async deriveGoogleObfuscatedAccountId(customerExternalId: string): Promise<string> {
    const clean = customerExternalId.trim();
    if (/^[a-zA-Z0-9_-]{1,64}$/.test(clean) && !clean.includes("@")) {
      return clean;
    }
    return sha256Hex(`openfiliate:gplay:${clean}`);
  }
}

export async function deriveGoogleObfuscatedAccountId(customerExternalId: string): Promise<string> {
  return OpenFiliateMobile.deriveGoogleObfuscatedAccountId(customerExternalId);
}
