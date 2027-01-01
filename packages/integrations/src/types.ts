import type { EnvMode } from "@openfiliate/core";

export type BillingProvider =
  | "stripe"
  | "revenuecat"
  | "adapty"
  | "apple_app_store"
  | "google_play"
  | "shopify"
  | "woocommerce"
  | "paddle"
  | "lemonsqueezy"
  | "polar"
  | "chargebee"
  /** Merchant-signed normalized events for any other provider (Standard Webhooks HMAC). */
  | "custom";

/**
 * What app stores and subscription platforms say about the buyer besides the one id the event is filed under.
 * All optional: most providers know a single id.
 */
export interface CustomerEvidence {
  /**
   * Other ids the provider knows the same person by: the anonymous id from before they signed in, earlier
   * ids, the purchase this one replaces. A partner's code may have been typed under any of them.
   */
  knownCustomerIds?: string[];
  /** Those of the ids (the event's own one included) the provider made up itself: replaced by the brand's id once known. */
  anonymousCustomerIds?: string[];
  /** OpenFiliate's own customer id (`cus_…`), which the redeem call returns and the app passed on. */
  openfiliateCustomerId?: string | null;
  /** OpenFiliate's program id (`prg_…`), passed on the same way. */
  openfiliateProgramId?: string | null;
}

/** What the store says the buyer redeemed there, as opposed to a partner's code the app passed on. */
export interface StoreOfferEvidence {
  /**
   * The code typed in the store, or the name of its offer (stores differ). Tried as a partner's code, but a
   * name nobody knows is just an offer, not one of the brand's own sale codes.
   */
  storeOfferCode?: string | null;
}

export type NormalizedBillingEvent =
    | ({
      kind: "trial_started";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      channel: "web" | "ios" | "android" | "api";
      customerExternalId: string;
      stripeCustomerId?: string | null;
      appleOriginalTransactionId?: string | null;
      appleAppAccountToken?: string | null;
      googleObfuscatedAccountId?: string | null;
      buyerEmail?: string | null;
      clickId?: string | null;
      couponCode?: string | null;
      referralHandle?: string | null;
      candidateCouponCodes?: string[];
      stripePromotionCodeId?: string | null;
      candidateStripePromotionCodeIds?: string[];
      appleOfferIdentifier?: string | null;
      googlePlayOfferId?: string | null;
      skuCode?: string | null;
      isSessionBindOnly?: boolean;
      /** A payment whose price the store didn't send: the customer is linked, and the sale is listed as not credited. */
      amountUnknown?: boolean;
      sessionInvoiceId?: string | null;
      sessionGrossMinor?: number;
      sessionTaxMinor?: number;
      currency?: string;
      timestampMs: number;
    } & CustomerEvidence & StoreOfferEvidence)
  | ({
      kind: "payment_succeeded";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      externalOrderId: string;
      alternateOrderId?: string | null;
      additionalOrderIds?: string[];
      channel: "web" | "ios" | "android" | "api";
      eventKind: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
      countryCode?: string | null;
      customerExternalId: string;
      stripeCustomerId?: string | null;
      appleOriginalTransactionId?: string | null;
      appleAppAccountToken?: string | null;
      googleObfuscatedAccountId?: string | null;
      buyerEmail?: string | null;
      /** Credit lands in manual review (e.g. it came from an unsigned "any provider" source). */
      holdForReview?: { ruleCode: string; detail: string } | null;
      clickId?: string | null;
      /** The visitor's first click (of.js `_of_fclk`): credited instead of clickId on first-touch programs when valid. */
      firstClickId?: string | null;
      couponCode?: string | null;
      referralHandle?: string | null;
      candidateCouponCodes?: string[];
      stripePromotionCodeId?: string | null;
      candidateStripePromotionCodeIds?: string[];
      appleOfferIdentifier?: string | null;
      googlePlayOfferId?: string | null;
      housePromoCode?: string | null;
      skuCode?: string | null;
      lineItems?: Array<{
        skuCode?: string | null;
        grossAmountMinor: number;
        taxAmountMinor?: number;
        storeFeeAmountMinor?: number;
      }>;
      currency: string;
      fxRateMicros?: number | null;
      fxTargetCurrency?: string;
      grossAmountMinor: number;
      taxAmountMinor: number;
      storeFeeAmountMinor: number;
      timestampMs: number;
    } & CustomerEvidence & StoreOfferEvidence)
  | {
      kind: "refund_or_dispute";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      externalOrderId: string;
      alternateOrderId?: string | null;
      /** More ids of the same payment (for example the Stripe invoice a refunded charge paid). */
      additionalOrderIds?: string[];
      refundAmountMinor: number;
      /** A partial refund whose amount the store didn't send: nothing is taken back, and it is listed as such. */
      amountUnknown?: boolean;
      refundCurrency?: string;
      isCumulativeRefund?: boolean;
      /** What the order still comes to for the customer now (gross, in the sale's currency): see `processRefund`. */
      keptGrossMinor?: number;
      isNetOfTax?: boolean;
      isDispute?: boolean;
      fullRefund: boolean;
      reason: string;
      timestampMs: number;
    }
  | {
      kind: "dispute_won";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      externalOrderId: string;
      alternateOrderId?: string | null;
      additionalOrderIds?: string[];
      reason: string;
      timestampMs: number;
    }
  | {
      kind: "customer_alias";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      fromCustomerExternalIds: string[];
      toCustomerExternalIds: string[];
      timestampMs: number;
    }
  | ({
      kind: "subscription_canceled";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      customerExternalId?: string | null;
      stripeCustomerId?: string | null;
      appleOriginalTransactionId?: string | null;
      googleObfuscatedAccountId?: string | null;
      buyerEmail?: string | null;
      isAutoRenewDisabledOnly?: boolean;
      timestampMs: number;
    } & CustomerEvidence)
  | ({
      kind: "payment_failed";
      provider: BillingProvider;
      envMode: EnvMode;
      externalEventId: string;
      customerExternalId?: string | null;
      stripeCustomerId?: string | null;
      appleOriginalTransactionId?: string | null;
      googleObfuscatedAccountId?: string | null;
      buyerEmail?: string | null;
      timestampMs: number;
    } & CustomerEvidence)
  | {
      kind: "consumption_request";
      provider: "apple_app_store";
      envMode: EnvMode;
      externalEventId: string;
      externalOrderId: string;
      customerExternalId?: string | null;
      appleOriginalTransactionId?: string | null;
      appleAppAccountToken?: string | null;
      skuCode?: string | null;
      consumptionRequestReason?: string | null;
      currency?: string;
      grossAmountMinor?: number;
      timestampMs: number;
    }
  | {
      kind: "noop";
      provider: BillingProvider;
      reason: string;
    };

export type NormalizedPaymentSucceededEvent = Extract<NormalizedBillingEvent, { kind: "payment_succeeded" }>;
export type NormalizedRefundOrDisputeEvent = Extract<NormalizedBillingEvent, { kind: "refund_or_dispute" }>;

/**
 * App-store sales arrive in the buyer's currency together with the same price in US dollars: that pair is
 * the exact rate of this sale, better than any daily one. Null when either price is missing or zero.
 */
export function usdRateFromPrices(currency: string, nativeMajor: number, usdMajor: unknown): { fxRateMicros: number; fxTargetCurrency: "USD" } | null {
  if (currency === "USD" || typeof usdMajor !== "number") return null;
  const fxRateMicros = Math.round((Math.abs(usdMajor) / Math.abs(nativeMajor)) * 1_000_000);
  return Number.isSafeInteger(fxRateMicros) && fxRateMicros > 0 ? { fxRateMicros, fxTargetCurrency: "USD" } : null;
}

/** The ids that aren't the event's own one, once each, at most 20 (a shared test device collects many). */
export function otherCustomerIds(own: string, ids: readonly unknown[]): string[] {
  const out = new Set<string>();
  for (const id of ids) {
    const clean = typeof id === "string" ? id.trim() : "";
    if (clean && clean.length <= 256 && clean !== own.trim()) out.add(clean);
    if (out.size >= 20) break;
  }
  return [...out];
}

/** An OpenFiliate id of this kind (`cus`, `prg`), or null for anything else an app may have stored there. */
export function openfiliateId(prefix: "cus" | "prg", raw: string | null): string | null {
  return raw && new RegExp(`^${prefix}_[\\w-]{4,60}$`).test(raw) ? raw : null;
}

/** The first value that can be a click id. `openfiliate_cid` holds the customer's id, or a click id in older apps. */
export function openfiliateClickId(values: ReadonlyArray<string | null>): string | null {
  const raw = values.find((v) => v && !/^(cus|prg|aff)_/.test(v)) ?? null;
  return raw?.startsWith("of_clk_") ? raw.slice(3) : raw;
}
