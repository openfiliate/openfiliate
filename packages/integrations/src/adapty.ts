import { hmacSha256Hex, majorToMinorUnits, normalizeCouponCode, timingSafeEqualString } from "@openfiliate/core";
import { openfiliateClickId, openfiliateId, otherCustomerIds, usdRateFromPrices, type NormalizedBillingEvent } from "./types.js";

/**
 * Verifies Adapty S2S Webhook Authorization (`Authorization: Bearer <secret>` or `<secret>` or HMAC `X-Adapty-Signature`).
 */
export async function verifyAdaptyWebhookAuth(
  rawBody: string,
  headers: Headers,
  expectedSecret: string,
): Promise<boolean> {
  if (!expectedSecret) return false;
  const auth = headers.get("Authorization");
  if (auth) {
    const cleanedActual = auth.replace(/^(Bearer|Secret-Key)\s+/i, "").trim();
    const cleanedExpected = expectedSecret.replace(/^(Bearer|Secret-Key)\s+/i, "").trim();
    if (cleanedActual && cleanedExpected && timingSafeEqualString(cleanedActual, cleanedExpected)) return true;
  }
  const sig = headers.get("X-Adapty-Signature") ?? headers.get("X-Signature");
  if (sig) {
    const expectedHex = await hmacSha256Hex(expectedSecret, rawBody);
    const cleaned = sig.replace(/^sha256=/i, "").trim().toLowerCase();
    if (timingSafeEqualString(expectedHex, cleaned)) return true;
  }
  return false;
}

/**
 * Parses Adapty Server-to-Server (S2S) Subscription & In-App Purchase Webhooks:
 * - Isolates `environment === "Sandbox"` into `envMode = "test"`
 * - Reads `profile_attributes.openfiliate_code` / `$openfiliate_code` / `affiliate_code`, and `promotional_offer_id` as the store's offer
 * - Computes exact App Store / Google Play fee from `price_usd` vs `proceeds_usd` (or `price_local` vs `proceeds_local`)
 * - Tracks `trial_started`, `subscription_initial_purchase`, `subscription_renewed`, `non_subscription_purchase`, and `subscription_refunded`!
 */
export function parseAdaptyWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const eventType = String(payload.event_type ?? "");
  if (!eventType && Object.keys(payload).length === 0) {
    return { kind: "noop", provider: "adapty", reason: "adapty_verification_ping" };
  }
  const props = ((payload.event_properties ?? payload.data ?? payload) as Record<string, unknown>) ?? {};
  if (
    props.is_family_shared === true ||
    props.is_family_share === true ||
    String(props.in_app_ownership_type ?? "").toUpperCase() === "FAMILY_SHARED"
  ) {
    return { kind: "noop", provider: "adapty", reason: "family_shared_excluded" };
  }
  const rawDt = payload.event_datetime
    ? Date.parse(String(payload.event_datetime))
    : props.purchase_date
      ? Date.parse(String(props.purchase_date))
      : Number(payload.event_timestamp_ms ?? NaN);
  const timestampMs = Number.isFinite(rawDt) ? rawDt : Date.now();
  const eventId = String(
    payload.event_id ??
      payload.idempotency_key ??
      props.vendor_transaction_id ??
      props.transaction_id ??
      `adapty_${eventType}_${String(payload.customer_user_id ?? payload.profile_id ?? "anon")}_${String(payload.event_datetime ?? props.purchase_date ?? "0")}`,
  );
  const envRaw = String(props.environment ?? payload.environment ?? "Production").toLowerCase();
  const envMode = envRaw === "production" ? "live" : "test";

  const store = String(props.store ?? "app_store").toLowerCase();
  const channel: "ios" | "android" | "web" =
    store.includes("play") || store === "android"
      ? "android"
      : store.includes("stripe") || store === "web"
        ? "web"
        : "ios";

  const customerUserId = String(
    payload.customer_user_id ?? props.customer_user_id ?? payload.profile_id ?? props.profile_id ?? "",
  );
  // Adapty sends its own profile id with every event: a code typed before the user signed in is filed under it.
  const knownCustomerIds = otherCustomerIds(customerUserId, [payload.profile_id, props.profile_id]);
  // Adapty S2S webhooks carry custom attributes (set via `Adapty.updateProfile({ codableCustomAttributes })`)
  // in top-level `user_attributes`; older/custom integrations used `profile_attributes`.
  const profileAttrs: Record<string, unknown> = {
    ...((payload.user_attributes ?? {}) as Record<string, unknown>),
    ...((props.user_attributes ?? {}) as Record<string, unknown>),
    ...((payload.profile_attributes ?? {}) as Record<string, unknown>),
    ...((props.profile_attributes ?? {}) as Record<string, unknown>),
  };
  const pickAttr = (keys: string[]): string | null => {
    for (const k of keys) {
      const v = profileAttrs[k];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };

  const rawCode = pickAttr(["openfiliate_code", "$openfiliate_code", "of_coupon_code", "of_code", "promo_code", "affiliate_code"]);
  const couponCode = rawCode ? normalizeCouponCode(rawCode) : null;
  const storeOfferCode = typeof props.promotional_offer_id === "string" && props.promotional_offer_id.trim() ? props.promotional_offer_id.trim() : null;
  const clickId = openfiliateClickId([
    pickAttr(["openfiliate_click_id", "$openfiliate_click_id", "of_cid", "of_click_id", "_of_clk"]),
    pickAttr(["openfiliate_cid"]),
  ]);
  const evidence = {
    ...(knownCustomerIds.length > 0 ? { knownCustomerIds, anonymousCustomerIds: knownCustomerIds } : {}),
    openfiliateCustomerId: openfiliateId("cus", pickAttr(["openfiliate_cid"])),
    openfiliateProgramId: openfiliateId("prg", pickAttr(["openfiliate_pid"])),
  };
  const storeOffer = {
    storeOfferCode,
    appleOfferIdentifier: channel === "ios" ? storeOfferCode : null,
    googlePlayOfferId: channel === "android" ? storeOfferCode : null,
  };
  const referralHandle = pickAttr([
    "openfiliate_partner_id",
    "openfiliate_handle",
    "$openfiliate_partner_id",
    "of_affiliate_handle",
    "of_referral_handle",
    "via",
    "ref",
  ]);
  const buyerEmail =
    pickAttr(["email"]) ??
    (typeof payload.email === "string" && payload.email.trim() ? payload.email.trim() : null) ??
    (typeof props.customer_email === "string" ? props.customer_email : null);

  const txId = String(props.vendor_transaction_id ?? props.transaction_id ?? eventId);
  const originalTxId =
    typeof props.vendor_original_transaction_id === "string"
      ? props.vendor_original_transaction_id
      : typeof props.original_transaction_id === "string"
        ? props.original_transaction_id
        : null;
  const skuCode = typeof props.vendor_product_id === "string" ? props.vendor_product_id : null;

  const rawCurr = typeof props.currency === "string" ? props.currency.trim().toUpperCase() : "";
  const hasLocalPrice = typeof props.price_local === "number" && rawCurr.length > 0;
  const currency = hasLocalPrice ? rawCurr : "USD";
  const priceMajor = hasLocalPrice ? Number(props.price_local) : Number(props.price_usd ?? props.price ?? 0);

  // Adapty sends null when it doesn't know the price; free is 0.
  const priceUnknown = !hasLocalPrice && (props.price_usd ?? props.price) == null;
  const isPaidEvent = [
    "subscription_initial_purchase",
    "subscription_started",
    "trial_converted",
    "subscription_renewed",
    "non_subscription_purchase",
  ].includes(eventType);

  const grossMinor = majorToMinorUnits(Math.abs(priceMajor), currency);
  const taxLocalMajor =
    hasLocalPrice && typeof props.tax_amount_local === "number" ? Math.max(0, Number(props.tax_amount_local)) : null;
  const priceUsdNum = typeof props.price_usd === "number" ? Math.abs(Number(props.price_usd)) : 0;
  const taxUsdNum = typeof props.tax_amount_usd === "number" ? Math.max(0, Number(props.tax_amount_usd)) : 0;
  const taxMinor =
    taxLocalMajor !== null
      ? majorToMinorUnits(taxLocalMajor, currency)
      : taxUsdNum > 0
        ? currency === "USD"
          ? majorToMinorUnits(taxUsdNum, "USD")
          : priceUsdNum > 0
            ? majorToMinorUnits(Math.abs(priceMajor) * (taxUsdNum / priceUsdNum), currency)
            : 0
        : 0;

  // Adapty distinguishes `net_revenue_*` (post-tax AND post-store-fee) from `proceeds_*` (post-store-fee, BEFORE tax)!
  const netRevMajor = hasLocalPrice
    ? typeof props.net_revenue_local === "number"
      ? Number(props.net_revenue_local)
      : null
    : typeof props.net_revenue_usd === "number"
      ? Number(props.net_revenue_usd)
      : null;
  const preTaxProceedsMajor = hasLocalPrice
    ? typeof props.proceeds_local === "number"
      ? Number(props.proceeds_local)
      : null
    : typeof props.proceeds_usd === "number"
      ? Number(props.proceeds_usd)
      : null;
  const storeFeeMinor =
    netRevMajor !== null
      ? Math.max(0, grossMinor - taxMinor - majorToMinorUnits(Math.max(0, netRevMajor), currency))
      : preTaxProceedsMajor !== null
        ? Math.max(
            0,
            grossMinor > 0 && taxMinor > 0
              ? Math.round(
                  ((grossMinor - taxMinor) *
                    Math.max(0, grossMinor - majorToMinorUnits(Math.max(0, preTaxProceedsMajor), currency))) /
                    grossMinor,
                )
              : grossMinor - majorToMinorUnits(Math.max(0, preTaxProceedsMajor), currency),
          )
        : channel === "ios" || channel === "android"
          ? Math.round((grossMinor - taxMinor) * 0.15)
          : 0;

  if (
    eventType === "trial_started" ||
    ((eventType === "subscription_initial_purchase" || eventType === "subscription_started") && grossMinor <= 0) ||
    (isPaidEvent && priceUnknown)
  ) {
    return {
      kind: "trial_started",
      provider: "adapty",
      envMode,
      externalEventId: eventId,
      channel,
      customerExternalId: customerUserId || txId,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      buyerEmail,
      clickId,
      couponCode,
      referralHandle,
      ...storeOffer,
      ...evidence,
      skuCode,
      ...(isPaidEvent && priceUnknown ? { isSessionBindOnly: true, amountUnknown: true } : {}),
      timestampMs,
    };
  }

  if (isPaidEvent) {
    return {
      kind: "payment_succeeded",
      provider: "adapty",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      channel,
      eventKind:
        eventType === "subscription_renewed"
          ? "renewal"
          : eventType === "non_subscription_purchase"
            ? "one_time"
            : "initial",
      customerExternalId: customerUserId || txId,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      buyerEmail,
      clickId,
      couponCode,
      referralHandle,
      ...storeOffer,
      ...evidence,
      skuCode,
      currency,
      ...usdRateFromPrices(currency, priceMajor, props.price_usd),
      grossAmountMinor: grossMinor,
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: storeFeeMinor,
      timestampMs,
    };
  }

  if (eventType === "profile_merged" || eventType === "customer_user_id_updated") {
    const fromIds = [
      typeof payload.old_profile_id === "string" ? payload.old_profile_id : "",
      typeof props.old_customer_user_id === "string" ? props.old_customer_user_id : "",
    ].filter(Boolean);
    const toIds = [customerUserId].filter(Boolean);
    if (fromIds.length > 0 && toIds.length > 0) {
      return {
        kind: "customer_alias",
        provider: "adapty",
        envMode,
        externalEventId: eventId,
        fromCustomerExternalIds: fromIds,
        toCustomerExternalIds: toIds,
        timestampMs,
      };
    }
    return { kind: "noop", provider: "adapty", reason: "empty_adapty_alias" };
  }

  if (eventType === "subscription_refunded" || eventType === "non_subscription_purchase_refunded") {
    return {
      kind: "refund_or_dispute",
      provider: "adapty",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      refundAmountMinor: grossMinor,
      refundCurrency: currency,
      fullRefund: true,
      reason: `adapty_${eventType}`,
      timestampMs,
    };
  }

  if (eventType === "billing_issue_detected") {
    return {
      kind: "payment_failed",
      provider: "adapty",
      envMode,
      externalEventId: eventId,
      customerExternalId: customerUserId || null,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      buyerEmail,
      ...evidence,
      timestampMs,
    };
  }

  if (
    eventType === "subscription_expired" ||
    eventType === "trial_expired" ||
    eventType === "trial_renewal_cancelled" ||
    eventType === "subscription_Renewal_cancelled" ||
    eventType === "subscription_renewal_cancelled"
  ) {
    return {
      kind: "subscription_canceled",
      provider: "adapty",
      envMode,
      externalEventId: eventId,
      customerExternalId: customerUserId || null,
      appleOriginalTransactionId: channel === "ios" ? originalTxId : null,
      buyerEmail,
      ...evidence,
      isAutoRenewDisabledOnly: !eventType.endsWith("_expired"),
      timestampMs,
    };
  }

  return { kind: "noop", provider: "adapty", reason: `unhandled_event:${eventType}` };
}
