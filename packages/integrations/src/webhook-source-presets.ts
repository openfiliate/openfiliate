import type { FieldMapping, SignatureScheme } from "./mapped-webhook.js";

/**
 * Starting points for "any payment provider" webhook sources. A preset fills in what is documented and
 * stable for that provider: the signature scheme, what each event means, and the field paths its docs show
 * for payments, renewals, refunds and disputes. Anything a preset leaves out is filled from the merchant's
 * first captured delivery (`suggestFieldMapping`), then reviewed.
 *
 * Event meanings: an event a provider fires for BOTH first and repeat charges maps to "sale" — the
 * engine keeps a returning customer with their partner, and credits a new one from the click or code.
 */
export interface WebhookSourcePreset {
  id: string;
  name: string;
  docsUrl?: string;
  signature: SignatureScheme;
  /** Header carrying a unique delivery/event id, used for de-duplication when the body has none. */
  deliveryIdHeader?: string;
  mapping: Partial<FieldMapping> & Pick<FieldMapping, "eventType" | "eventMap">;
  /** Paths our suggestions used before this preset listed its own. Sources saved with them follow the preset now. */
  supersedes?: Partial<Record<keyof FieldMapping, string>>;
  /** How the merchant passes OpenFiliate's click id into checkout so it comes back in the webhook. */
  checkoutHint: string;
  /** Metadata key we recommend; of.js writes it on `data-of-checkout` links and `data-of-track` forms. */
  metadataKey: string;
}

export const WEBHOOK_SOURCE_PRESETS: WebhookSourcePreset[] = [
  {
    id: "creem",
    name: "Creem",
    docsUrl: "https://docs.creem.io",
    signature: { kind: "hmac", header: "creem-signature", algorithm: "sha256", encoding: "hex" },
    mapping: {
      eventType: "eventType",
      eventId: "id",
      // `checkout.completed` and the first `subscription.paid` describe one payment: its transaction id is
      // the only id both carry (and the one refunds and disputes name).
      orderId: "object.order.transaction | object.last_transaction_id | object.order.id",
      refundOrderId: "object.transaction.id | object.order.id",
      customerId: "object.customer.id",
      email: "object.customer.email",
      // `amount` leaves tax out, `amount_paid` (like refunds) includes it.
      amount: "object.order.amount_paid | object.last_transaction.amount_paid | object.order.amount | object.last_transaction.amount",
      amountUnit: "minor",
      tax: "object.order.tax_amount | object.last_transaction.tax_amount",
      currency: "object.order.currency | object.last_transaction.currency",
      refundAmount: "object.refund_amount | object.amount",
      refundCurrency: "object.refund_currency | object.currency",
      disputeId: "object.id",
      clickId: "object.metadata.of_click_id | object.subscription.metadata.of_click_id",
      productId: "object.product.id",
      occurredAt: "created_at",
      testFlag: "object.mode",
      eventMap: {
        "checkout.completed": "sale",
        "subscription.paid": "sale",
        "refund.created": "refund",
        "dispute.created": "chargeback",
        "subscription.canceled": "cancel",
        "subscription.expired": "cancel",
        "subscription.past_due": "payment_failed",
        "subscription.unpaid": "payment_failed",
      },
    },
    supersedes: { orderId: "object.order.id", amount: "object.order.amount", currency: "object.order.currency" },
    checkoutHint:
      "When your server creates a Creem checkout, add metadata: { of_click_id: <click id> }. Read the id in the browser with OpenFiliate.getClickId(), or add data-of-track to your checkout form and read the hidden of_click_id field.",
    metadataKey: "of_click_id",
  },
  {
    id: "dodo_payments",
    name: "Dodo Payments",
    docsUrl: "https://docs.dodopayments.com/developer-resources/webhooks",
    signature: { kind: "standard_webhooks" },
    deliveryIdHeader: "webhook-id",
    mapping: {
      eventType: "type",
      orderId: "data.payment_id",
      customerId: "data.customer.customer_id",
      email: "data.customer.email",
      amount: "data.total_amount",
      amountUnit: "minor",
      tax: "data.tax",
      currency: "data.currency",
      refundAmount: "data.amount",
      partialRefundFlag: "data.is_partial",
      disputeId: "data.dispute_id",
      // The dispute amount is a string whose unit isn't documented.
      fullChargebacks: true,
      clickId: "data.metadata.of_click_id",
      occurredAt: "timestamp",
      eventMap: {
        "payment.succeeded": "sale",
        "refund.succeeded": "refund",
        "dispute.opened": "chargeback",
        // Disputes settled automatically (Visa RDR) are only ever reported as lost.
        "dispute.lost": "chargeback",
        "dispute.accepted": "chargeback",
        "dispute.expired": "chargeback",
        "dispute.won": "chargeback_won",
        "dispute.cancelled": "chargeback_won",
        "subscription.cancelled": "cancel",
        "subscription.expired": "cancel",
        "subscription.past_due": "payment_failed",
        "subscription.on_hold": "payment_failed",
      },
    },
    checkoutHint:
      "When you create a Dodo payment or subscription, add metadata: { of_click_id: <click id> } (from OpenFiliate.getClickId() in the browser).",
    metadataKey: "of_click_id",
  },
  {
    id: "razorpay",
    name: "Razorpay",
    docsUrl: "https://razorpay.com/docs/webhooks/validate-test/",
    signature: { kind: "hmac", header: "X-Razorpay-Signature", algorithm: "sha256", encoding: "hex" },
    deliveryIdHeader: "x-razorpay-event-id",
    mapping: {
      eventType: "event",
      amountUnit: "minor",
      orderId: "payload.payment.entity.id",
      refundOrderId: "payload.refund.entity.payment_id | payload.dispute.entity.payment_id",
      customerId: "payload.subscription.entity.customer_id | payload.payment.entity.customer_id",
      email: "payload.payment.entity.email",
      amount: "payload.payment.entity.amount",
      currency: "payload.payment.entity.currency",
      refundAmount: "payload.refund.entity.amount | payload.dispute.entity.amount",
      refundCurrency: "payload.refund.entity.currency | payload.dispute.entity.currency",
      disputeId: "payload.dispute.entity.id",
      // `payment.entity.tax` is the tax on Razorpay's own fee, not on the sale.
      tax: undefined,
      clickId: "payload.payment.entity.notes.of_click_id | payload.subscription.entity.notes.of_click_id",
      occurredAt: "created_at",
      eventMap: {
        "payment.captured": "sale",
        "subscription.charged": "sale",
        "refund.processed": "refund",
        "payment.dispute.created": "chargeback",
        "payment.dispute.lost": "chargeback",
        "payment.dispute.won": "chargeback_won",
        "payment.dispute.closed": "chargeback_won",
        "subscription.cancelled": "cancel",
        "subscription.completed": "cancel",
        "subscription.pending": "payment_failed",
        "subscription.halted": "payment_failed",
      },
    },
    supersedes: { tax: "payload.payment.entity.tax" },
    checkoutHint: "Add notes: { of_click_id: <click id> } to the Razorpay order or subscription (from OpenFiliate.getClickId()).",
    metadataKey: "of_click_id",
  },
  {
    id: "standard_webhooks",
    name: "Any provider using Standard Webhooks",
    docsUrl: "https://www.standardwebhooks.com",
    signature: { kind: "standard_webhooks" },
    deliveryIdHeader: "webhook-id",
    mapping: { eventType: "type", eventMap: {} },
    checkoutHint:
      "Pass of_click_id in the checkout's metadata. For a hosted checkout link, add data-of-checkout to the link and of.js appends metadata[of_click_id] for you.",
    metadataKey: "of_click_id",
  },
  {
    id: "other",
    name: "Other provider",
    signature: { kind: "hmac", header: "X-Signature", algorithm: "sha256", encoding: "hex" },
    mapping: { eventType: "type", eventMap: {} },
    checkoutHint:
      "Pass of_click_id (OpenFiliate.getClickId()) in whatever your provider calls metadata, custom fields, notes or reference, so it comes back in the webhook. For hosted checkout links, add data-of-checkout to the link and of.js appends it. A partner's promo code works too.",
    metadataKey: "of_click_id",
  },
];

export function findWebhookSourcePreset(id: string | null | undefined): WebhookSourcePreset | undefined {
  return WEBHOOK_SOURCE_PRESETS.find((p) => p.id === id);
}

/**
 * A saved mapping, completed with what its preset has learned since: fields and events the merchant never
 * saw take the preset's value, and paths we used to suggest wrongly are replaced. A path or meaning the
 * merchant chose stays as it is.
 */
export function completeMapping(mapping: FieldMapping, presetId: string | null | undefined): FieldMapping {
  const preset = findWebhookSourcePreset(presetId);
  if (!preset || !preset.mapping.orderId) return mapping;
  const out = { ...mapping } as Record<string, unknown>;
  for (const [key, old] of Object.entries(preset.supersedes ?? {})) {
    if (out[key] === old) out[key] = preset.mapping[key as keyof FieldMapping];
  }
  const fill = (...keys: Array<keyof FieldMapping>) => {
    for (const key of keys) if (out[key] === undefined && preset.mapping[key] !== undefined) out[key] = preset.mapping[key];
  };
  fill("disputeId", "fullChargebacks", "testFlag");
  if (out.amountUnit === preset.mapping.amountUnit) fill("refundAmount", "refundCurrency", "partialRefundFlag");
  if (out.amount === preset.mapping.amount) fill("tax");
  // Which sale a refund names only makes sense when sales are recorded under the preset's id.
  if (out.orderId === preset.mapping.orderId) fill("refundOrderId");
  out.eventMap = { ...preset.mapping.eventMap, ...mapping.eventMap };
  return out as unknown as FieldMapping;
}
