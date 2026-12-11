import type { FieldMapping, SignatureScheme } from "./mapped-webhook.js";

/**
 * Starting points for "any payment provider" webhook sources. A preset fills in what is documented and
 * stable for that provider (signature scheme, where the event name is, what each event means, where a
 * delivery id lives). Field paths for amounts, orders and customers are filled from the merchant's first
 * captured delivery (`suggestFieldMapping`), then reviewed, because providers change payload shapes and
 * some don't document them.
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
      eventMap: {
        "checkout.completed": "sale",
        "subscription.paid": "sale",
        "refund.created": "refund",
        "dispute.created": "chargeback",
        "subscription.canceled": "cancel",
        "subscription.expired": "cancel",
      },
    },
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
      eventMap: {
        "payment.succeeded": "sale",
        "refund.succeeded": "refund",
        "dispute.opened": "chargeback",
        "subscription.cancelled": "cancel",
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
      eventMap: {
        "payment.captured": "sale",
        "subscription.charged": "sale",
        "refund.processed": "refund",
        "payment.dispute.created": "chargeback",
        "subscription.cancelled": "cancel",
      },
    },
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
