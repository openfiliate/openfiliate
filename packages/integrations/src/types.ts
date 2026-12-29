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

export type NormalizedBillingEvent =
    | {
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
    }
  | {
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
      buyerCardFingerprint?: string | null;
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
    }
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
  | {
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
    }
  | {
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
    }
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
