import { normalizeCouponCode, timingSafeEqualString } from "@openfiliate/core";
import { CHECKOUT_CLICK_ID_KEYS, CHECKOUT_COUPON_KEYS, CHECKOUT_HANDLE_KEYS } from "./ecommerce.js";
import type { NormalizedBillingEvent } from "./types.js";

/**
 * Chargebee (Billing v2) webhooks.
 *
 * Chargebee does not sign webhook bodies: a webhook is protected with HTTP basic authentication
 * (Settings → Configure Chargebee → Webhooks → "Protect webhook URL with basic authentication"),
 * so every delivery carries `Authorization: Basic base64(username:password)`. The connector stores
 * `username:password` encrypted and compares it in constant time. With an optional read-only API key
 * and the site name, every event is also re-read from Chargebee by id and only that copy is used.
 *
 * Events → engine:
 * - `payment_succeeded`  → sale (first invoice = initial, recurring invoice = renewal), keyed by the invoice id
 * - `invoice_generated`  → sale only when the invoice is already paid (same invoice id, so it never
 *   double-counts with `payment_succeeded`)
 * - `subscription_created` → links the customer to the partner (trial or sign-up); no commission
 * - `payment_refunded` / `credit_note_created` → refund, de-duplicated by credit note id, so a credit
 *   note and the refund issued from it claw back once
 * - `subscription_cancelled` → cancel, `payment_failed` → failed payment
 * Attribution: `of_click_id` / `of_coupon_code` / `of_referral_handle` in the subscription's or
 * customer's `meta_data`, or as custom fields `cf_of_click_id`, `cf_of_coupon_code`,
 * `cf_of_referral_handle`; otherwise the Chargebee customer id or the coupon used.
 * Chargebee events carry no live/test marker: the connector says which site (live or `-test`) it is for.
 */

export const CHARGEBEE_BASIC_AUTH_USERNAME = "openfiliate";

/** Constant-time check of `Authorization: Basic …` against the stored `username:password`. */
export function verifyChargebeeBasicAuth(authorizationHeader: string | null | undefined, storedCredentials: string): boolean {
  if (!authorizationHeader || !storedCredentials || !storedCredentials.includes(":")) return false;
  const m = /^\s*Basic\s+([A-Za-z0-9+/=_-]+)\s*$/i.exec(authorizationHeader);
  if (!m) return false;
  let decoded: string;
  try {
    const bin = atob(m[1]!.replace(/-/g, "+").replace(/_/g, "/"));
    decoded = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
  } catch {
    return false;
  }
  return timingSafeEqualString(decoded, storedCredentials);
}

/** A strong password for the connector's basic auth (24 random bytes, base64url). */
export function generateChargebeeWebhookPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * A Chargebee site name (`acme`, `acme-test`, `acme.chargebee.com` or `https://acme.chargebee.com`)
 * as its API host, or null. Only a single label under `chargebee.com` is accepted, so the API key is
 * never sent anywhere else.
 */
export function chargebeeSiteHost(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^https:\/\//, "").replace(/\/+$/, "");
  if (s.endsWith(".chargebee.com")) s = s.slice(0, -".chargebee.com".length);
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)) return null;
  return `${s}.chargebee.com`;
}

/**
 * Re-reads one event from Chargebee (`GET /api/v2/events/{id}`) with the connector's read-only API
 * key, so only Chargebee's own copy of the event is used. Any failure is reported, never guessed.
 */
export async function fetchChargebeeEvent(input: {
  site: string;
  apiKey: string;
  eventId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ ok: true; event: Record<string, unknown> } | { ok: false; status: number | null; reason: string }> {
  const host = chargebeeSiteHost(input.site);
  if (!host) return { ok: false, status: null, reason: "invalid_site" };
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(input.eventId)) return { ok: false, status: null, reason: "invalid_event_id" };
  const doFetch = input.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`https://${host}/api/v2/events/${encodeURIComponent(input.eventId)}`, {
      method: "GET",
      headers: { Authorization: `Basic ${btoa(`${input.apiKey}:`)}`, Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(input.timeoutMs ?? 8_000),
    });
  } catch {
    return { ok: false, status: null, reason: "unreachable" };
  }
  if (!res.ok) return { ok: false, status: res.status, reason: `http_${res.status}` };
  const body = (await res.json().catch(() => null)) as { event?: unknown } | null;
  const event = body && typeof body.event === "object" && body.event && !Array.isArray(body.event) ? (body.event as Record<string, unknown>) : null;
  if (!event || event.id !== input.eventId) return { ok: false, status: res.status, reason: "event_mismatch" };
  return { ok: true, event };
}

type Obj = Record<string, unknown>;
const asObj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null;
const minor = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
};

/**
 * The documented attribution custom fields. Other `cf_*` fields (a sign-up form's "How did you hear
 * about us?", `cf_ref`, `cf_via`…) are the merchant's own data and never pick a partner.
 */
const CHARGEBEE_ATTRIBUTION_CUSTOM_FIELDS = ["cf_of_click_id", "cf_of_coupon_code", "cf_of_referral_handle"] as const;

/** `meta_data` (object or JSON text) plus the documented `cf_of_*` custom fields (prefix removed) of one Chargebee object. */
function checkoutBag(o: Obj): Obj {
  const bag: Obj = {};
  let meta: unknown = o.meta_data;
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta);
    } catch {
      meta = null;
    }
  }
  Object.assign(bag, asObj(meta));
  for (const k of CHARGEBEE_ATTRIBUTION_CUSTOM_FIELDS) if (o[k] !== undefined && o[k] !== null) bag[k.slice(3)] = o[k];
  return bag;
}

function pick(bags: Obj[], keys: string[]): string | null {
  for (const bag of bags) for (const k of keys) {
    const v = str(bag[k]);
    if (v) return v;
  }
  return null;
}

function attributionFrom(content: Obj) {
  const subscription = asObj(content.subscription);
  const customer = asObj(content.customer);
  const bags = [checkoutBag(subscription), checkoutBag(customer)];
  const rawClick = pick(bags, CHECKOUT_CLICK_ID_KEYS);
  const clickId = rawClick ? (rawClick.startsWith("of_clk_") ? rawClick.slice(3) : rawClick) : null;
  const rawHandle = pick(bags, CHECKOUT_HANDLE_KEYS)?.replace(/^@/, "").toLowerCase() ?? null;
  const referralHandle = rawHandle && /^[a-z0-9_-]{1,64}$/.test(rawHandle) ? rawHandle : null;
  const explicitCoupon = pick(bags, CHECKOUT_COUPON_KEYS);
  // Coupons used on the subscription (`coupon_code` when a code was typed) and on the invoice.
  const candidates = new Set<string>();
  for (const c of Array.isArray(subscription.coupons) ? subscription.coupons : []) {
    const co = asObj(c);
    for (const v of [co.coupon_code, co.coupon_id]) {
      const s = str(v);
      if (s) candidates.add(normalizeCouponCode(s));
    }
  }
  for (const d of Array.isArray(asObj(content.invoice).discounts) ? (asObj(content.invoice).discounts as unknown[]) : []) {
    const dd = asObj(d);
    if (String(dd.entity_type ?? "").includes("coupon")) {
      const s = str(dd.coupon_set_code) ?? str(dd.entity_id);
      if (s) candidates.add(normalizeCouponCode(s));
    }
  }
  const couponCode = explicitCoupon ? normalizeCouponCode(explicitCoupon) : ([...candidates][0] ?? null);
  const email = str(customer.email) ?? str(asObj(content.invoice).email) ?? null;
  const country =
    str(asObj(customer.billing_address).country) ?? str(asObj(asObj(content.invoice).billing_address).country) ?? null;
  return {
    clickId,
    referralHandle,
    couponCode,
    candidateCouponCodes: [...candidates].filter((c) => c !== couponCode),
    buyerEmail: email,
    countryCode: country && /^[A-Za-z]{2}$/.test(country) ? country.toUpperCase() : null,
  };
}

export function parseChargebeeWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const eventType = String(payload.event_type ?? "");
  const eventId = str(payload.id) ?? "";
  const content = asObj(payload.content);
  const occurred = Number(payload.occurred_at);
  const timestampMs = Number.isFinite(occurred) && occurred > 0 ? (occurred < 1e12 ? occurred * 1000 : occurred) : Date.now();
  // Chargebee events carry no environment marker; the connector's envMode replaces this.
  const envMode = "live" as const;
  if (!eventId) return { kind: "noop", provider: "chargebee", reason: "missing_event_id" };

  const invoice = asObj(content.invoice);
  const transaction = asObj(content.transaction);
  const customer = asObj(content.customer);
  const subscription = asObj(content.subscription);
  const creditNote = asObj(content.credit_note);
  const customerId = str(customer.id) ?? str(invoice.customer_id) ?? str(transaction.customer_id) ?? str(subscription.customer_id);

  const sale = (): NormalizedBillingEvent => {
    const invoiceId = str(invoice.id);
    const txnId = str(transaction.id);
    const orderId = invoiceId ?? txnId;
    if (!orderId || !customerId) return { kind: "noop", provider: "chargebee", reason: "missing_invoice_or_customer" };
    const gross = invoiceId ? minor(invoice.total) : minor(transaction.amount);
    if (gross <= 0) return { kind: "noop", provider: "chargebee", reason: "zero_amount_invoice" };
    const recurring = invoice.recurring === true;
    const first = invoice.first_invoice === true;
    const subId = str(invoice.subscription_id) ?? str(subscription.id);
    const eventKind = first ? "initial" : recurring ? "renewal" : subId ? "upgrade" : "one_time";
    const items = Array.isArray(invoice.line_items) ? (invoice.line_items as unknown[]).map(asObj) : [];
    const a = attributionFrom(content);
    return {
      kind: "payment_succeeded",
      provider: "chargebee",
      envMode,
      externalEventId: eventId,
      externalOrderId: orderId,
      alternateOrderId: invoiceId && txnId ? txnId : null,
      channel: "web",
      eventKind,
      countryCode: a.countryCode,
      customerExternalId: customerId,
      buyerEmail: a.buyerEmail,
      clickId: a.clickId,
      couponCode: a.couponCode,
      referralHandle: a.referralHandle,
      candidateCouponCodes: a.candidateCouponCodes,
      skuCode: str(items[0]?.entity_id) ?? str(items[0]?.item_price_id) ?? null,
      currency: (str(invoice.currency_code) ?? str(transaction.currency_code) ?? "USD").toUpperCase(),
      grossAmountMinor: gross,
      taxAmountMinor: invoiceId ? Math.max(0, minor(invoice.tax)) : 0,
      storeFeeAmountMinor: 0,
      timestampMs,
    };
  };

  if (eventType === "payment_succeeded") return sale();

  if (eventType === "invoice_generated") {
    // An invoice paid on creation (card charged or offline payment recorded) is credited here; any
    // other invoice is credited by its payment_succeeded event (same invoice id, never twice).
    if (String(invoice.status ?? "") !== "paid") return { kind: "noop", provider: "chargebee", reason: "invoice_not_paid_yet" };
    return sale();
  }

  if (eventType === "subscription_created") {
    if (!customerId) return { kind: "noop", provider: "chargebee", reason: "missing_customer" };
    const a = attributionFrom(content);
    return {
      kind: "trial_started",
      provider: "chargebee",
      envMode,
      externalEventId: eventId,
      channel: "web",
      customerExternalId: customerId,
      buyerEmail: a.buyerEmail,
      clickId: a.clickId,
      couponCode: a.couponCode,
      candidateCouponCodes: a.candidateCouponCodes,
      referralHandle: a.referralHandle,
      // A paid sign-up only links the customer; the money arrives with payment_succeeded.
      isSessionBindOnly: String(subscription.status ?? "") !== "in_trial",
      currency: str(subscription.currency_code)?.toUpperCase(),
      timestampMs,
    };
  }

  if (eventType === "payment_refunded" || eventType === "credit_note_created") {
    if (eventType === "credit_note_created" && String(creditNote.status ?? "") === "voided") {
      return { kind: "noop", provider: "chargebee", reason: "credit_note_voided" };
    }
    const linkedCn = Array.isArray(transaction.linked_credit_notes) ? asObj((transaction.linked_credit_notes as unknown[])[0]) : {};
    const cnId = str(creditNote.id) ?? str(linkedCn.cn_id);
    const linkedInv = Array.isArray(transaction.linked_invoices) ? asObj((transaction.linked_invoices as unknown[])[0]) : {};
    const invoiceId =
      str(creditNote.reference_invoice_id) ?? str(linkedCn.cn_reference_invoice_id) ?? str(invoice.id) ?? str(linkedInv.invoice_id);
    const originalTxn = str(transaction.reference_transaction_id);
    const amount =
      eventType === "credit_note_created" ? minor(creditNote.total) : minor(transaction.amount) || minor(creditNote.amount_refunded);
    if (!invoiceId && !originalTxn) return { kind: "noop", provider: "chargebee", reason: "refund_without_invoice" };
    if (amount <= 0) return { kind: "noop", provider: "chargebee", reason: "zero_refund" };
    return {
      kind: "refund_or_dispute",
      provider: "chargebee",
      envMode,
      // One credit note = one clawback, whether it arrives as credit_note_created, payment_refunded or both.
      externalEventId: cnId ? `chargebee_cn_${cnId}` : `chargebee_txn_${str(transaction.id) ?? eventId}`,
      externalOrderId: invoiceId ?? originalTxn!,
      alternateOrderId: invoiceId && originalTxn ? originalTxn : null,
      refundAmountMinor: amount,
      refundCurrency: (str(creditNote.currency_code) ?? str(transaction.currency_code) ?? str(invoice.currency_code) ?? "USD").toUpperCase(),
      fullRefund: false,
      reason: `chargebee_${eventType}${str(creditNote.reason_code) ? `:${str(creditNote.reason_code)}` : ""}`,
      timestampMs,
    };
  }

  if (eventType === "subscription_cancelled") {
    return { kind: "subscription_canceled", provider: "chargebee", envMode, externalEventId: eventId, customerExternalId: customerId, buyerEmail: str(customer.email), timestampMs };
  }

  if (eventType === "payment_failed") {
    return { kind: "payment_failed", provider: "chargebee", envMode, externalEventId: eventId, customerExternalId: customerId, buyerEmail: str(customer.email), timestampMs };
  }

  return { kind: "noop", provider: "chargebee", reason: `unhandled:${eventType}` };
}
