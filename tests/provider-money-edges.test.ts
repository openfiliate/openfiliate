import { describe, expect, it } from "vitest";
import {
  applyFieldMapping,
  completeMapping,
  findWebhookSourcePreset,
  guessEventMeaning,
  parseAdaptyWebhook,
  parseAppleAppStoreV2Webhook,
  parseGooglePlayRtdnWebhook,
  parseLemonSqueezyWebhook,
  parsePaddleWebhook,
  parsePolarWebhook,
  parseRevenueCatWebhook,
  parseShopifyWebhook,
  parseStripeWebhook,
  parseWooCommerceWebhook,
  suggestFieldMapping,
  validateFieldMapping,
  type FieldMapping,
} from "../packages/integrations/src/index.js";
import { CONNECTOR_WEBHOOK_EVENTS, fitLinesToOrderBasis } from "../packages/core/src/index.js";
import { CONNECTOR_WEBHOOK_EVENTS as CONSOLE_EVENTS } from "../packages/web-app/src/pages/console/connector-events.js";
import { billingEventOutcome } from "../packages/api-engine/src/billing-event-routes.js";

/** Payloads follow the providers' own documentation samples, trimmed to the fields that matter. */
type J = Record<string, unknown>;
const presetMapping = (id: string) => findWebhookSourcePreset(id)!.mapping as FieldMapping;
const mapped = (payload: J, mapping: FieldMapping) => {
  const r = applyFieldMapping(payload, mapping, { webhookId: "wh_1" });
  if (!r.ok) throw new Error(`${r.field}: ${r.message}`);
  if ("ignored" in r) throw new Error(`ignored ${r.eventName}`);
  return r.event as J;
};

describe("Creem", () => {
  const m = presetMapping("creem");
  const customer = { id: "cust_1", email: "buyer@example.com" };
  const order = { id: "ord_1", amount: 1000, tax_amount: 210, amount_paid: 1210, currency: "EUR", transaction: "tran_1" };
  const checkout = { id: "evt_1", eventType: "checkout.completed", created_at: 1728734327412, object: { id: "ch_1", order, customer, metadata: { of_click_id: "clk_A" }, mode: "local" } };
  const paid = (tran: string) => ({
    id: `evt_${tran}`, eventType: "subscription.paid", created_at: 1728734327355,
    object: { id: "sub_1", customer, last_transaction_id: tran, last_transaction: { id: tran, amount: 1000, amount_paid: 1210, tax_amount: 210, currency: "EUR" }, mode: "prod" },
  });
  const refund = (amount: number) => ({
    id: "evt_r", eventType: "refund.created",
    object: { id: "ref_1", refund_amount: amount, refund_currency: "EUR", transaction: { id: "tran_1", amount: 1000, order: "ord_1" }, order, customer },
  });

  it("records the first payment once, although two events describe it, and each renewal on its own", () => {
    const first = mapped(checkout, m);
    expect(first).toMatchObject({ kind: "payment_succeeded", externalOrderId: "tran_1", grossAmountMinor: 1210, taxAmountMinor: 210, clickId: "clk_A", envMode: "test" });
    expect(mapped(paid("tran_1"), m)).toMatchObject({ externalOrderId: "tran_1", grossAmountMinor: 1210, taxAmountMinor: 210, envMode: "live" });
    expect(mapped(paid("tran_2"), m).externalOrderId).toBe("tran_2");
  });

  it("reads the refunded amount, not the order's", () => {
    expect(mapped(refund(605), m)).toMatchObject({ kind: "refund_or_dispute", externalOrderId: "tran_1", additionalOrderIds: ["ord_1"], refundAmountMinor: 605, refundCurrency: "EUR", fullRefund: false });
  });

  it("takes a dispute back once and in its own amount", () => {
    const d = { id: "evt_d", eventType: "dispute.created", object: { id: "disp_1", amount: 1210, currency: "EUR", transaction: { id: "tran_1" }, order, customer } };
    expect(mapped(d, m)).toMatchObject({ isDispute: true, refundAmountMinor: 1210, externalEventId: "custom:dispute_disp_1" });
  });

  it("completes a source saved before the preset knew these paths", () => {
    const saved = {
      eventType: "eventType", eventId: "id", orderId: "object.order.id", customerId: "object.customer.id", email: "object.customer.email",
      amount: "object.order.amount", amountUnit: "minor", currency: "object.order.currency",
      eventMap: { "checkout.completed": "sale", "subscription.paid": "sale", "refund.created": "refund", "subscription.canceled": "ignore" },
    } as FieldMapping;
    expect(applyFieldMapping(paid("tran_2"), saved, { webhookId: "w" }).ok).toBe(false); // what used to happen to renewals
    const now = completeMapping(saved, "creem");
    expect(validateFieldMapping(now)).toBeNull();
    expect(mapped(paid("tran_2"), now)).toMatchObject({ externalOrderId: "tran_2", grossAmountMinor: 1210 });
    expect(mapped(refund(605), now)).toMatchObject({ refundAmountMinor: 605, additionalOrderIds: ["ord_1"] });
    expect(now.eventMap["subscription.canceled"]).toBe("ignore"); // the merchant's choice stands
    const own = completeMapping({ ...saved, orderId: "object.request_id" }, "creem");
    expect(own.orderId).toBe("object.request_id");
    expect(own.refundOrderId).toBeUndefined();
  });
});

describe("Dodo Payments", () => {
  const m = presetMapping("dodo_payments");
  const ev = (type: string, data: J) => ({ type, timestamp: "2026-12-20T10:00:00Z", data: { payment_id: "pay_1", currency: "USD", customer: { customer_id: "cus_1", email: "b@example.com" }, ...data } });

  it("tells partial and full refunds apart and never guesses", () => {
    expect(mapped(ev("refund.succeeded", { amount: 500, is_partial: true }), m)).toMatchObject({ refundAmountMinor: 500, fullRefund: false });
    expect(mapped(ev("refund.succeeded", { amount: null, is_partial: false }), m)).toMatchObject({ fullRefund: true });
    expect(applyFieldMapping(ev("refund.succeeded", { amount: null, is_partial: true }), m, { webhookId: "w" })).toMatchObject({ ok: false, field: "refundAmount" });
  });

  it("handles a dispute that is only ever reported as lost, and one that is won", () => {
    const opened = mapped(ev("dispute.opened", { dispute_id: "dp_1", amount: "49.00" }), m);
    const lost = mapped(ev("dispute.lost", { dispute_id: "dp_1", amount: "49.00", is_resolved_by_rdr: true }), m);
    expect(lost).toMatchObject({ kind: "refund_or_dispute", isDispute: true, fullRefund: true });
    expect(lost.externalEventId).toBe(opened.externalEventId);
    for (const type of ["dispute.won", "dispute.cancelled"]) {
      expect(mapped(ev(type, { dispute_id: "dp_1", amount: "49.00" }), m)).toMatchObject({ kind: "dispute_won", externalOrderId: "pay_1" });
    }
  });

  it("marks a failed renewal as past due", () => {
    expect(mapped(ev("subscription.on_hold", { payment_id: undefined }), m)).toMatchObject({ kind: "payment_failed", customerExternalId: "cus_1" });
  });
});

describe("Razorpay", () => {
  const m = presetMapping("razorpay");
  const payment = { entity: { id: "pay_1", amount: 500000, currency: "INR", email: "g@example.com", order_id: "order_1", fee: 11800, tax: 1800, notes: { of_click_id: "clk_R" } } };

  it("reads refund and dispute amounts, and leaves Razorpay's own fee tax out of the sale", () => {
    expect(mapped({ event: "payment.captured", payload: { payment } }, m)).toMatchObject({ externalOrderId: "pay_1", grossAmountMinor: 500000, taxAmountMinor: 0, clickId: "clk_R" });
    expect(mapped({ event: "refund.processed", payload: { payment, refund: { entity: { id: "rfnd_1", amount: 50000, currency: "INR", payment_id: "pay_1" } } } }, m)).toMatchObject({
      externalOrderId: "pay_1", refundAmountMinor: 50000, fullRefund: false,
    });
    const dispute = { entity: { id: "disp_1", amount: 39000, currency: "INR", payment_id: "pay_1" } };
    expect(mapped({ event: "payment.dispute.created", payload: { payment, dispute } }, m)).toMatchObject({ refundAmountMinor: 39000, isDispute: true });
    expect(mapped({ event: "payment.dispute.won", payload: { payment, dispute } }, m)).toMatchObject({ kind: "dispute_won", externalOrderId: "pay_1" });
  });

  it("drops the fee tax from sources that saved our earlier suggestion", () => {
    const saved = { ...m, orderId: "payload.payment.entity.order_id", refundOrderId: undefined, tax: "payload.payment.entity.tax" } as FieldMapping;
    const now = completeMapping(saved, "razorpay");
    expect(now.tax).toBeUndefined();
    // Its sales are stored under the order id, so refunds keep using it.
    expect(mapped({ event: "refund.processed", payload: { payment, refund: { entity: { amount: 50000, currency: "INR", payment_id: "pay_1" } } } }, now).externalOrderId).toBe("order_1");
  });
});

describe("any other provider", () => {
  it("suggests where a refund's amount is and what unknown events mean", () => {
    expect(suggestFieldMapping({ type: "refund.created", id: "e", data: { payment_id: "p", total: 1000, refund_amount: 200, currency: "USD" } }).refundAmount).toBe("data.refund_amount");
    expect(["payment.succeeded", "payment.failed", "order.expired", "refund.failed", "refund.done", "dispute.created", "dispute.won", "dispute.under_review", "customer.updated"].map(guessEventMeaning)).toEqual([
      "sale", "ignore", "ignore", "ignore", "refund", "chargeback", "chargeback_won", "ignore", "ignore",
    ]);
  });
});

describe("Stripe", () => {
  const stripe = (type: string, object: J) => parseStripeWebhook({ id: `evt_${type}`, type, livemode: true, created: 1_790_000_000, data: { object } });

  it("counts a credit note only when money left the business outside a refund", () => {
    const cn = { id: "cn_1", object: "credit_note", invoice: "in_1", currency: "usd", amount: 4000, total_excluding_tax: 4000, refunds: [] };
    expect(stripe("credit_note.created", { ...cn, type: "pre_payment", pre_payment_amount: 4000, post_payment_amount: 0 })).toMatchObject({ kind: "noop", reason: "credit_note_before_payment" });
    expect(stripe("credit_note.created", { ...cn, type: "post_payment", customer_balance_transaction: "cbtxn_1" })).toMatchObject({ kind: "noop", reason: "credit_note_to_customer_balance" });
    expect(stripe("credit_note.created", { ...cn, type: "post_payment", out_of_band_amount: 4000 })).toMatchObject({ kind: "refund_or_dispute", refundAmountMinor: 4000 });
    // Part refunded through Stripe (reported by charge.refunded), part paid back outside it.
    expect(stripe("credit_note.created", { ...cn, type: "mixed", refunds: [{ refund: "re_1" }], out_of_band_amount: 1000 })).toMatchObject({ kind: "refund_or_dispute", refundAmountMinor: 1000 });
  });

  it("credits a manually captured payment when it is captured, for the captured amount", () => {
    const charge = { id: "ch_1", object: "charge", amount: 10000, currency: "usd", paid: true, status: "succeeded", customer: "cus_1", payment_intent: "pi_1" };
    expect(stripe("charge.succeeded", { ...charge, captured: false, amount_captured: 0 }).kind).toBe("noop");
    expect(stripe("charge.captured", { ...charge, captured: true, amount_captured: 6000 })).toMatchObject({ kind: "payment_succeeded", externalOrderId: "ch_1", grossAmountMinor: 6000 });
    expect(stripe("charge.refunded", { ...charge, amount_captured: 6000, amount_refunded: 6000 })).toMatchObject({ fullRefund: true });
  });

  it("calls a paid plan change an upgrade even though it credits unused time", () => {
    const inv = { id: "in_2", object: "invoice", billing_reason: "subscription_update", currency: "usd", amount_paid: 3000, total: 3000, customer: "cus_1" };
    const lines = { data: [{ amount: -1000 }, { amount: 4000 }] };
    expect(stripe("invoice.paid", { ...inv, lines })).toMatchObject({ kind: "payment_succeeded", eventKind: "upgrade", grossAmountMinor: 3000 });
    expect(stripe("invoice.paid", { ...inv, lines, metadata: { change_type: "downgrade" } })).toMatchObject({ eventKind: "downgrade" });
  });
});

describe("lines of an order", () => {
  it("Stripe: carry their own discounts, and the lines an event leaves out", () => {
    const line = (price: string, amount: number, off = 0) => ({ amount, price: { id: price }, discount_amounts: off ? [{ amount: off, discount: "di_1" }] : [] });
    const inv = (extra: J) =>
      parseStripeWebhook({ id: "evt_l", type: "invoice.paid", livemode: true, created: 1_790_000_000, data: { object: { id: "in_l", object: "invoice", billing_reason: "subscription_create", currency: "usd", customer: "cus_1", ...extra } } }) as J;
    expect(inv({ amount_paid: 8000, total: 8000, lines: { data: [line("price_a", 4000, 2000), line("price_b", 6000)] } }).lineItems).toEqual([
      { skuCode: "price_a", grossAmountMinor: 2000 },
      { skuCode: "price_b", grossAmountMinor: 6000 },
    ]);
    expect(inv({ amount_paid: 10000, total: 10000, lines: { has_more: true, data: [line("price_a", 4000), line("price_b", 3000)] } }).lineItems).toContainEqual({ skuCode: null, grossAmountMinor: 3000 });
  });

  it("Shopify: take off their share of a discount code", () => {
    const li = (sku: string, price: string, off: string) => ({ sku, price, quantity: 1, total_discount: "0.00", discount_allocations: [{ amount: off }], tax_lines: [] });
    const e = parseShopifyWebhook("orders/paid", { id: 1, currency: "USD", subtotal_price: "80.00", total_price: "80.00", total_tax: "0.00", customer: { id: 5 }, line_items: [li("a", "40.00", "8.00"), li("b", "60.00", "12.00")] });
    expect((e as J).lineItems).toMatchObject([{ skuCode: "a", grossAmountMinor: 3200 }, { skuCode: "b", grossAmountMinor: 4800 }]);
  });

  it("are brought down to what was paid, to the cent, and never up", () => {
    const l = (...n: number[]) => n.map((netBasisAmountMinor) => ({ skuCode: null, netBasisAmountMinor }));
    const fit = (items: number[], basis: number) => fitLinesToOrderBasis(l(...items), basis).map((x) => x.netBasisAmountMinor);
    expect(fit([3333, 3333, 3334], 1000).reduce((a, b) => a + b)).toBe(1000);
    expect(fit([4000, 6000], 5000)).toEqual([2000, 3000]);
    expect(fit([4000, 6000], 12000)).toEqual([4000, 6000]);
    expect(fit([4000, 6000], 0)).toEqual([0, 0]);
  });
});

describe("Shopify", () => {
  const usd = (amount: string) => ({ shop_money: { amount, currency_code: "USD" }, presentment_money: { amount, currency_code: "USD" } });
  const refund = (extra: J) => parseShopifyWebhook("refunds/create", { id: 9, order_id: 1, created_at: "2026-12-20T10:00:00Z", refund_line_items: [], ...extra });
  const txn = (amount: string) => [{ kind: "refund", status: "success", amount, currency: "USD" }];

  it("doesn't take commission back for refunded shipping", () => {
    expect(refund({ refund_shipping_lines: [{ subtotal_amount_set: usd("10.00") }], transactions: txn("12.00") })).toMatchObject({ kind: "noop", reason: "shipping_only_refund" });
    expect(refund({ order_adjustments: [{ kind: "shipping_refund", amount: "-10.00", tax_amount: "-2.00" }], transactions: txn("12.00") }).kind).toBe("noop");
    expect(refund({ refund_shipping_lines: [{ subtotal_amount_set: usd("10.00") }], order_adjustments: [{ kind: "refund_discrepancy", amount: "20.00" }], transactions: txn("30.00") })).toMatchObject({ refundAmountMinor: 2000 });
  });

  it("works out from the money returned whether prices include tax", () => {
    const line = [{ subtotal_set: usd("60.00"), total_tax_set: usd("10.00") }];
    expect(refund({ refund_line_items: line, transactions: txn("60.00") })).toMatchObject({ refundAmountMinor: 5000, isNetOfTax: true });
    expect(refund({ refund_line_items: line, transactions: txn("70.00") })).toMatchObject({ refundAmountMinor: 6000, isNetOfTax: true });
  });

  it("takes a chargeback back, restores a won one and leaves inquiries alone", () => {
    const d = (type: string, status: string) => parseShopifyWebhook("disputes/update", { id: 7, order_id: 1, type, status, amount: "11.50", currency: "CAD", initiated_at: "2026-12-20T10:00:00Z" });
    expect(d("chargeback", "needs_response")).toMatchObject({ kind: "refund_or_dispute", isDispute: true, externalOrderId: "1", refundAmountMinor: 1150, refundCurrency: "CAD" });
    expect((d("chargeback", "lost") as J).externalEventId).toBe((d("chargeback", "needs_response") as J).externalEventId);
    expect(d("chargeback", "won")).toMatchObject({ kind: "dispute_won", externalOrderId: "1" });
    expect(d("inquiry", "needs_response").kind).toBe("noop");
    expect(d("chargeback", "charge_refunded").kind).toBe("noop");
  });
});

describe("Paddle", () => {
  it("ignores a card change and a tax-only adjustment", () => {
    expect(parsePaddleWebhook({ event_type: "transaction.completed", event_id: "e1", data: { id: "txn_1", customer_id: "ctm_1", origin: "subscription_payment_method_change", details: { totals: { total: "0" } } } })).toMatchObject({ kind: "noop", reason: "payment_method_change" });
    const adj = (totals: J) => parsePaddleWebhook({ event_type: "adjustment.created", event_id: "e2", data: { id: "adj_1", action: "refund", status: "approved", transaction_id: "txn_1", currency_code: "EUR", totals } });
    expect(adj({ subtotal: "0", tax: "210", total: "210" })).toMatchObject({ kind: "noop", reason: "tax_only_adjustment" });
    expect(adj({ subtotal: "1000", tax: "210", total: "1210" })).toMatchObject({ kind: "refund_or_dispute", refundAmountMinor: 1210 });
  });
});

describe("Lemon Squeezy", () => {
  const ls = (event_name: string, id: string, attributes: J) => parseLemonSqueezyWebhook({ meta: { event_name }, data: { id, attributes: { customer_id: 5, user_email: "b@example.com", currency: "USD", created_at: "2026-01-01T00:00:00Z", ...attributes } } });

  it("dates an expiry by when it happened, not by when the subscription began", () => {
    const e = ls("subscription_expired", "77", { updated_at: "2026-12-01T00:00:00Z" });
    expect(e).toMatchObject({ kind: "subscription_canceled", isAutoRenewDisabledOnly: false, timestampMs: Date.parse("2026-12-01T00:00:00Z") });
    const again = ls("subscription_expired", "77", { updated_at: "2026-12-20T00:00:00Z" });
    expect((again as J).externalEventId).not.toBe((e as J).externalEventId);
  });

  it("follows failed payments and disputes, and doesn't credit failed orders", () => {
    expect(ls("subscription_payment_failed", "8", { updated_at: "2026-12-01T00:00:00Z" })).toMatchObject({ kind: "payment_failed", customerExternalId: "5" });
    expect(ls("dispute_created", "8", { total: 1200, status: "paid" })).toMatchObject({ kind: "refund_or_dispute", isDispute: true, fullRefund: true, externalOrderId: "8" });
    expect(ls("dispute_resolved", "8", { total: 1200, status: "paid", refunded: false })).toMatchObject({ kind: "dispute_won", externalOrderId: "8" });
    expect(ls("dispute_resolved", "8", { total: 1200, status: "refunded", refunded: true }).kind).toBe("noop");
    expect(ls("order_created", "8", { total: 1200, status: "failed" }).kind).toBe("noop");
  });
});

describe("Polar", () => {
  const polar = (type: string, data: J, timestamp = "2026-12-20T10:00:00Z") => parsePolarWebhook({ type, timestamp, data });

  it("reads refunds as net of tax", () => {
    const o = { id: "o1", currency: "usd", total_amount: 1210, net_amount: 1000, tax_amount: 210, refunded_tax_amount: 105 };
    expect(polar("order.refunded", { ...o, refunded_amount: 500, status: "partially_refunded" })).toMatchObject({ refundAmountMinor: 500, isNetOfTax: true, fullRefund: false });
    expect(polar("order.refunded", { ...o, refunded_amount: 1000, refunded_tax_amount: 210 })).toMatchObject({ fullRefund: true });
  });

  it("follows disputes from opened to won, past due, metered renewals and a second cancellation", () => {
    const d = (status: string) => polar("dispute.updated", { id: "d1", order_id: "o1", status, amount: 1000, tax_amount: 210, currency: "usd" });
    expect(d("early_warning").kind).toBe("noop");
    expect(d("prevented").kind).toBe("noop");
    expect(d("needs_response")).toMatchObject({ kind: "refund_or_dispute", isDispute: true, externalOrderId: "o1", refundAmountMinor: 1000, isNetOfTax: true });
    expect((d("lost") as J).externalEventId).toBe((d("needs_response") as J).externalEventId);
    expect(d("won")).toMatchObject({ kind: "dispute_won", externalOrderId: "o1" });
    expect(polar("subscription.past_due", { id: "s1", customer_id: "c1" })).toMatchObject({ kind: "payment_failed", customerExternalId: "c1" });
    expect(polar("order.paid", { id: "o2", total_amount: 500, net_amount: 500, currency: "usd", billing_reason: "subscription_meter_cycle" })).toMatchObject({ eventKind: "renewal" });
    const a = polar("subscription.canceled", { id: "s1", customer_id: "c1" }), b = polar("subscription.canceled", { id: "s1", customer_id: "c1" }, "2026-12-25T10:00:00Z");
    expect((a as J).externalEventId).not.toBe((b as J).externalEventId);
  });
});

describe("WooCommerce", () => {
  const base = { id: 12, customer_id: 3, currency: "USD", total: "20.00", billing: { email: "b@example.com" } };

  it("reads WooCommerce Subscriptions as subscriptions, not as refunded orders", () => {
    const s = (status: string) => parseWooCommerceWebhook("subscription.updated", { ...base, status, date_modified_gmt: "2026-12-20T10:00:00" });
    expect(s("cancelled")).toMatchObject({ kind: "subscription_canceled", timestampMs: Date.parse("2026-12-20T10:00:00Z") });
    expect(s("expired").kind).toBe("subscription_canceled");
    expect(s("on-hold").kind).toBe("payment_failed");
    expect(s("active").kind).toBe("noop");
    expect(s("pending-cancel").kind).toBe("noop");
  });

  it("doesn't keep a refund waiting for an order that was cancelled unpaid", () => {
    expect(parseWooCommerceWebhook("order.updated", { ...base, status: "cancelled", date_paid: null, date_paid_gmt: null, refunds: [] })).toMatchObject({ kind: "noop", reason: "unpaid_order_cancelled" });
    expect(parseWooCommerceWebhook("order.updated", { ...base, status: "cancelled", date_paid: "2026-12-01T00:00:00", refunds: [] })).toMatchObject({ kind: "refund_or_dispute", fullRefund: true });
  });
});

describe("the events merchants are told to turn on", () => {
  it("are all read by the provider's parser", () => {
    const unread = (r: J) => /^unhandled/.test(String(r.reason ?? ""));
    const parse: Record<string, (event: string) => J> = {
      stripe: (type) => parseStripeWebhook({ id: "evt", type, livemode: true, data: { object: { id: "x", cancel_at_period_end: true } } }) as J,
      polar: (type) => parsePolarWebhook({ type, data: { id: "x" } }) as J,
      paddle: (event_type) => parsePaddleWebhook({ event_type, event_id: "e", data: { id: "x" } }) as J,
      lemonsqueezy: (event_name) => parseLemonSqueezyWebhook({ meta: { event_name }, data: { id: "x", attributes: {} } }) as J,
    };
    expect(CONSOLE_EVENTS).toEqual(CONNECTOR_WEBHOOK_EVENTS);
    expect(Object.keys(CONNECTOR_WEBHOOK_EVENTS).sort()).toEqual(Object.keys(parse).sort());
    for (const [provider, events] of Object.entries(CONNECTOR_WEBHOOK_EVENTS)) {
      expect(unread(parse[provider]!("made.up_event"))).toBe(true);
      expect(events.filter((e) => unread(parse[provider]!(e)))).toEqual([]);
    }
  });
});

describe("app stores", () => {
  it("RevenueCat and Adapty: an unknown price links the customer and is listed, a free one is a trial", () => {
    const rc = (e: J) => parseRevenueCatWebhook({ event: { id: "e", type: "INITIAL_PURCHASE", app_user_id: "u1", period_type: "NORMAL", store: "APP_STORE", ...e } });
    const unknown = rc({ price: null, price_in_purchased_currency: null, currency: null });
    expect(unknown).toMatchObject({ kind: "trial_started", isSessionBindOnly: true, amountUnknown: true });
    expect(billingEventOutcome(unknown, { attributed: true })).toEqual({ outcome: "refused", keepEvent: false });
    expect(rc({ price: 0 })).not.toHaveProperty("amountUnknown");
    expect(rc({ price: null, period_type: "TRIAL" })).not.toHaveProperty("amountUnknown");
    const ad = (type: string, p: J) => parseAdaptyWebhook({ event_type: type, event_id: "e", customer_user_id: "u1", event_properties: { store: "app_store", environment: "Production", ...p } });
    expect(ad("subscription_renewed", { price_usd: null })).toMatchObject({ kind: "trial_started", amountUnknown: true });
    expect(ad("subscription_renewed", { price_usd: 9.99 })).toMatchObject({ kind: "payment_succeeded", grossAmountMinor: 999 });
    expect(ad("trial_expired", {})).toMatchObject({ kind: "subscription_canceled", isAutoRenewDisabledOnly: false });
    expect(ad("trial_renewal_cancelled", {})).toMatchObject({ kind: "subscription_canceled", isAutoRenewDisabledOnly: true });
  });

  it("App Store: a prorated refund takes back its share", () => {
    const refund = (t: J) => parseAppleAppStoreV2Webhook({ notificationType: "REFUND", notificationUUID: "n", data: { environment: "Production", transactionInfo: { transactionId: "t1", price: 10000, currency: "USD", ...t } } });
    expect(refund({ revocationType: "REFUND_PRORATED", revocationPercentage: 40000 })).toMatchObject({ refundAmountMinor: 400, fullRefund: false });
    expect(refund({ revocationType: "REFUND_FULL", revocationPercentage: 100000 })).toMatchObject({ fullRefund: true });
    expect(refund({})).toMatchObject({ fullRefund: true });
  });

  it("Google Play: a refund of some units says the amount is unknown", () => {
    const rtdn = (refundType: number) =>
      parseGooglePlayRtdnWebhook({ message: { messageId: "m", data: Buffer.from(JSON.stringify({ eventTimeMillis: "1790000000000", voidedPurchaseNotification: { orderId: "GPA.1", purchaseToken: "p", refundType } })).toString("base64") } });
    expect(rtdn(1)).toMatchObject({ fullRefund: true });
    expect(rtdn(2)).toMatchObject({ fullRefund: false, amountUnknown: true });
    expect(billingEventOutcome(rtdn(2), { attributed: true }).outcome).toBe("refused");
  });
});

describe("a field the merchant emptied", () => {
  it("stays empty, and a needed one is asked for", () => {
    const preset = presetMapping("creem");
    const cleared = completeMapping({ ...preset, refundAmount: "", tax: "" }, "creem");
    expect([cleared.refundAmount, cleared.tax]).toEqual(["", ""]);
    expect(validateFieldMapping(cleared)).toBeNull();
    const order = { id: "ord_1", amount_paid: 1210, tax_amount: 210, currency: "EUR", transaction: "tran_1" };
    expect(mapped({ id: "e", eventType: "checkout.completed", object: { order, customer: { id: "cust_1" } } }, cleared)).toMatchObject({ grossAmountMinor: 1210, taxAmountMinor: 0 });
    expect(validateFieldMapping({ ...preset, orderId: "" })).toMatch(/orderId is required/);
  });
});
