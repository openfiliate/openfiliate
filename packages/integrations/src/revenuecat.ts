import { majorToMinorUnits, normalizeCouponCode, timingSafeEqualString } from "@openfiliate/core";
import { openfiliateClickId, openfiliateId, otherCustomerIds, usdRateFromPrices, type NormalizedBillingEvent } from "./types.js";

export function verifyRevenueCatAuthHeader(
  authHeader: string | null,
  expectedBearerToken: string,
): boolean {
  if (!authHeader || !expectedBearerToken) return false;
  const cleanedActual = authHeader.replace(/^Bearer\s+/i, "").trim();
  const cleanedExpected = expectedBearerToken.replace(/^Bearer\s+/i, "").trim();
  if (!cleanedActual || !cleanedExpected) return false;
  return timingSafeEqualString(cleanedActual, cleanedExpected);
}

/**
 * Parses RevenueCat Webhooks (Doc 03 & Doc 10):
 * - Strictly isolates `environment === "SANDBOX"` into `envMode = "test"`!
 * - Excludes `is_family_share === true` non-paying Apple Family Sharing seats
 * - Handles `TRANSFER` anonymous -> authenticated `app_user_id` customer aliasing
 * - Reads `aliases` and `original_app_user_id`: a code is often typed before the user signs in, and RevenueCat
 *   sends no event when it joins the two ids
 * - Reads the `openfiliate_*` subscriber attributes, and `offer_code` as what was redeemed in the store
 * - Tracks $0 `TRIAL` as `trial_started` so creators get Day-0 funnel visibility
 * - Computes exact Apple/Google Store Fee + Tax deductions via `takehome_percentage` & `tax_percentage`
 * - Handles refund clawbacks on `CANCELLATION` with `cancel_reason === "CUSTOMER_SUPPORT"` or negative price!
 */
export function parseRevenueCatWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const evt = (payload.event ?? payload) as Record<string, unknown>;
  const type = String(evt.type ?? "");
  const eventId = String(evt.id ?? "");
  const envRaw = String(evt.environment ?? "PRODUCTION").toUpperCase();
  const envMode = envRaw === "PRODUCTION" ? "live" : "test";
  const timestampMs =
    typeof evt.event_timestamp_ms === "number" && Number.isFinite(evt.event_timestamp_ms)
      ? evt.event_timestamp_ms
      : Date.now();

  if (evt.is_family_share === true) {
    return { kind: "noop", provider: "revenuecat", reason: "family_share_excluded" };
  }

  if (type === "TRANSFER") {
    const fromIds = Array.isArray(evt.transferred_from)
      ? (evt.transferred_from as unknown[]).map((x) => String(x)).filter(Boolean)
      : [];
    const toIds = Array.isArray(evt.transferred_to)
      ? (evt.transferred_to as unknown[]).map((x) => String(x)).filter(Boolean)
      : [];
    if (fromIds.length > 0 && toIds.length > 0) {
      return {
        kind: "customer_alias",
        provider: "revenuecat",
        envMode,
        externalEventId: eventId,
        fromCustomerExternalIds: fromIds,
        toCustomerExternalIds: toIds,
        timestampMs,
      };
    }
    return { kind: "noop", provider: "revenuecat", reason: "empty_transfer" };
  }

  const store = String(evt.store ?? "APP_STORE").toUpperCase();
  const channel: "ios" | "android" | "web" =
    store === "APP_STORE" || store === "MAC_APP_STORE"
      ? "ios"
      : store === "PLAY_STORE" || store === "AMAZON"
        ? "android"
        : "web";

  const appUserId = String(evt.app_user_id ?? evt.original_app_user_id ?? "");
  const knownCustomerIds = otherCustomerIds(appUserId, [
    evt.original_app_user_id,
    ...(Array.isArray(evt.aliases) ? (evt.aliases as unknown[]) : []),
  ]);
  const attrs = (evt.subscriber_attributes ?? {}) as Record<string, { value?: string } | undefined>;
  const readAttr = (keys: string[]): string | null => {
    for (const key of keys) {
      const val = attrs[key]?.value;
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
    }
    return null;
  };
  const rawCode = readAttr([
    "openfiliate_code",
    "of_coupon_code",
    "openfiliate_coupon",
    "of_code",
    "$openfiliate_code",
    "$of_coupon_code",
    "affiliate_code",
    "insert_affiliate",
    "$insert_affiliate",
  ]);
  const couponCode = rawCode ? normalizeCouponCode(rawCode) : null;
  // The offer's name for the App Store, the code the buyer typed for Google Play.
  const storeOfferCode = typeof evt.offer_code === "string" && evt.offer_code.trim() ? evt.offer_code.trim() : null;
  const clickId = openfiliateClickId([
    readAttr(["openfiliate_click_id", "of_click_id", "of_cid", "_of_clk", "$openfiliate_click_id", "$of_click_id", "$of_cid"]),
    readAttr(["openfiliate_cid"]),
  ]);
  const evidence = {
    ...(knownCustomerIds.length > 0
      ? { knownCustomerIds, anonymousCustomerIds: [appUserId, ...knownCustomerIds].filter((id) => id.startsWith("$RCAnonymousID:")) }
      : {}),
    openfiliateCustomerId: openfiliateId("cus", readAttr(["openfiliate_cid"])),
    openfiliateProgramId: openfiliateId("prg", readAttr(["openfiliate_pid"])),
  };
  const storeOffer = { storeOfferCode, appleOfferIdentifier: channel === "ios" ? storeOfferCode : null, googlePlayOfferId: null };
  const referralHandle = readAttr([
    "of_affiliate_handle",
    "openfiliate_partner_id",
    "openfiliate_handle",
    "of_handle",
    "$of_affiliate_handle",
    "$openfiliate_partner_id",
    "insert_affiliate",
    "$insert_affiliate",
    "of_referral_handle",
    "via",
    "ref",
  ]);
  const googleObfuscatedAccountId = readAttr(["openfiliate_google_obf_id", "$openfiliate_google_obf_id"]);
  const buyerEmail = readAttr(["$email", "email"]);
  const originalTxId = typeof evt.original_transaction_id === "string" ? evt.original_transaction_id : null;
  const txId = String(evt.transaction_id ?? evt.original_transaction_id ?? eventId);
  const skuCode =
    typeof evt.new_product_id === "string" && evt.new_product_id.trim()
      ? evt.new_product_id.trim()
      : typeof evt.product_id === "string"
        ? evt.product_id
        : null;

  // Prefer native purchased currency when provided (`price_in_purchased_currency` + `currency`), else USD `price`
  const rawCurr = typeof evt.currency === "string" ? evt.currency.trim().toUpperCase() : "";
  const hasNativeCurrency = typeof evt.price_in_purchased_currency === "number" && rawCurr.length > 0;
  const currency = hasNativeCurrency ? rawCurr : "USD";
  const rawMajorPrice = hasNativeCurrency ? Number(evt.price_in_purchased_currency) : Number(evt.price ?? 0);
  // Null means the store didn't tell RevenueCat the price; free is 0.
  const priceUnknown = !hasNativeCurrency && typeof evt.price !== "number";
  const safeMajorPrice = Number.isFinite(rawMajorPrice) ? rawMajorPrice : 0;
  const grossMinor = majorToMinorUnits(Math.abs(safeMajorPrice), currency);
  const taxPct =
    typeof evt.tax_percentage === "number" && Number.isFinite(evt.tax_percentage)
      ? Math.max(0, evt.tax_percentage)
      : 0;
  const commissionPct =
    typeof evt.commission_percentage === "number" && Number.isFinite(evt.commission_percentage)
      ? Math.max(0, evt.commission_percentage)
      : null;
  const takehomePct =
    typeof evt.takehome_percentage === "number" && Number.isFinite(evt.takehome_percentage)
      ? Math.max(0, evt.takehome_percentage)
      : null;

  const taxMinor = Math.round(grossMinor * taxPct);
  let storeFeeMinor = 0;
  if (commissionPct !== null) {
    // Prefer non-deprecated RevenueCat formula: net proceeds = gross * (1 - tax_percentage - commission_percentage)
    const effectiveTakehomePct = Math.max(0, 1 - taxPct - commissionPct);
    storeFeeMinor = Math.max(0, grossMinor - taxMinor - Math.round(grossMinor * effectiveTakehomePct));
  } else if (takehomePct !== null) {
    // Fallback to `takehome_percentage` (fraction of GROSS price `grossMinor`) when `commission_percentage` is absent
    storeFeeMinor = Math.max(0, grossMinor - taxMinor - Math.round(grossMinor * takehomePct));
  } else if (channel === "ios" || channel === "android") {
    storeFeeMinor = Math.round((grossMinor - taxMinor) * 0.15);
  }

  // "Send test event" in RevenueCat: the address and authorization work; there is no purchase in it.
  if (type === "TEST") {
    return { kind: "noop", provider: "revenuecat", reason: "test_event_received" };
  }

  // `PRODUCT_CHANGE` is a plan-selection notification (actual charges arrive via `RENEWAL` / `INITIAL_PURCHASE`)
  if (type === "PRODUCT_CHANGE") {
    return { kind: "noop", provider: "revenuecat", reason: "product_change_not_billed" };
  }

  if (type === "INITIAL_PURCHASE" || type === "NON_RENEWING_PURCHASE" || type === "RENEWAL") {
    const periodType = String(evt.period_type ?? "NORMAL").toUpperCase();
    if (periodType === "PROMOTIONAL") {
      return { kind: "noop", provider: "revenuecat", reason: "promotional_grant_excluded" };
    }
    if (periodType === "TRIAL" || rawMajorPrice <= 0) {
      return {
        kind: "trial_started",
        provider: "revenuecat",
        envMode,
        externalEventId: eventId,
        channel,
        customerExternalId: appUserId,
        appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
        googleObfuscatedAccountId: channel === "android" ? googleObfuscatedAccountId : null,
        buyerEmail,
        clickId,
        couponCode,
        referralHandle,
        ...storeOffer,
        ...evidence,
        skuCode,
        ...(periodType !== "TRIAL" && priceUnknown ? { isSessionBindOnly: true, amountUnknown: true } : {}),
        timestampMs,
      };
    }

    const eventKind =
      type === "RENEWAL"
        ? evt.is_trial_conversion
          ? "initial"
          : "renewal"
        : type === "NON_RENEWING_PURCHASE"
          ? "one_time"
          : "initial";

    return {
      kind: "payment_succeeded",
      provider: "revenuecat",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      channel,
      eventKind,
      customerExternalId: appUserId,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      googleObfuscatedAccountId: channel === "android" ? googleObfuscatedAccountId : null,
      buyerEmail,
      clickId,
      couponCode,
      referralHandle,
      ...storeOffer,
      ...evidence,
      skuCode,
      currency,
      ...usdRateFromPrices(currency, safeMajorPrice, evt.price),
      grossAmountMinor: grossMinor,
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: storeFeeMinor,
      timestampMs,
    };
  }

  if (type === "REFUND_REVERSED") {
    return {
      kind: "dispute_won",
      provider: "revenuecat",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      reason: "revenuecat_refund_reversed",
      timestampMs,
    };
  }

  if (type === "CANCELLATION" || type === "REFUND" || type === "SUBSCRIPTION_PAUSED") {
    const cancelReason = String(evt.cancel_reason ?? "").toUpperCase();
    if (type === "REFUND" || cancelReason === "CUSTOMER_SUPPORT" || rawMajorPrice < 0) {
      const origMajor = typeof evt.original_price === "number" ? Math.abs(evt.original_price) : 0;
      const isPartial = origMajor > 0 && Math.abs(rawMajorPrice) > 0 && Math.abs(rawMajorPrice) < origMajor;
      return {
        kind: "refund_or_dispute",
        provider: "revenuecat",
        envMode,
        externalEventId: eventId,
        externalOrderId: txId,
        refundAmountMinor: grossMinor,
        refundCurrency: currency,
        fullRefund: !isPartial,
        reason: `revenuecat_refund:${cancelReason || "refund"}`,
        timestampMs,
      };
    }
    return {
      kind: "subscription_canceled",
      provider: "revenuecat",
      envMode,
      externalEventId: eventId,
      customerExternalId: appUserId,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      googleObfuscatedAccountId: channel === "android" ? googleObfuscatedAccountId : null,
      buyerEmail,
      ...evidence,
      isAutoRenewDisabledOnly: true,
      timestampMs,
    };
  }

  if (type === "BILLING_ISSUE") {
    return {
      kind: "payment_failed",
      provider: "revenuecat",
      envMode,
      externalEventId: eventId,
      customerExternalId: appUserId,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      buyerEmail,
      ...evidence,
      timestampMs,
    };
  }

  if (type === "EXPIRATION") {
    return {
      kind: "subscription_canceled",
      provider: "revenuecat",
      envMode,
      externalEventId: eventId,
      customerExternalId: appUserId,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      buyerEmail,
      ...evidence,
      timestampMs,
    };
  }

  return { kind: "noop", provider: "revenuecat", reason: `unhandled_event:${type}` };
}
