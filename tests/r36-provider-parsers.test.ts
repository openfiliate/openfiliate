import { describe, expect, it } from "vitest";
import {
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
  type NormalizedBillingEvent,
} from "../packages/integrations/src/index.js";

// Every built-in billing parser must surface (a) the promo/discount code, (b) the click id that the
// tracking script (sdks/tracking-script/src/of.ts) threads through checkout, and (c) map refunds /
// cancellations to clawback events.

const CLK = "clk_01JEY9P8K2W3X4Y5Z6A7B8C9D0";

function expectKind<K extends NormalizedBillingEvent["kind"]>(
  ev: NormalizedBillingEvent,
  kind: K,
): Extract<NormalizedBillingEvent, { kind: K }> {
  expect(ev.kind).toBe(kind);
  return ev as Extract<NormalizedBillingEvent, { kind: K }>;
}

describe("r36: Stripe parser attribution", () => {
  it("reads client_reference_id=of_<clickId>, prefilled promotion code and metadata code from checkout.session.completed", () => {
    const ev = expectKind(
      parseStripeWebhook({
        id: "evt_1QabcCheckout",
        object: "event",
        type: "checkout.session.completed",
        livemode: true,
        created: 1765180800,
        data: {
          object: {
            id: "cs_live_a1B2c3",
            object: "checkout.session",
            mode: "payment",
            payment_status: "paid",
            status: "complete",
            client_reference_id: `of_${CLK}`,
            customer: "cus_Qx1",
            customer_details: { email: "buyer@example.com" },
            currency: "usd",
            amount_subtotal: 5000,
            amount_total: 4500,
            total_details: { amount_discount: 500, amount_shipping: 0, amount_tax: 0 },
            discounts: [{ coupon: null, promotion_code: "promo_1QmayaPc" }],
            payment_intent: "pi_3Qabc",
            metadata: { of_coupon_code: "maya20" },
          },
        },
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.customerExternalId).toBe("cus_Qx1");
    expect(ev.stripePromotionCodeId).toBe("promo_1QmayaPc");
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.grossAmountMinor).toBe(4500);
    expect(ev.externalOrderId).toBe("pi_3Qabc");
  });

  it("reads click id aliases and referral handle from subscription metadata on a basil invoice.paid", () => {
    const ev = expectKind(
      parseStripeWebhook({
        id: "evt_1QinvoicePaid",
        type: "invoice.paid",
        livemode: true,
        created: 1765180800,
        data: {
          object: {
            id: "in_1Qabc",
            object: "invoice",
            billing_reason: "subscription_create",
            currency: "eur",
            customer: "cus_Qx2",
            customer_email: "sub@example.com",
            amount_paid: 1900,
            total: 1900,
            total_taxes: [],
            discounts: ["di_1Qabc"],
            parent: {
              type: "subscription_details",
              subscription_details: {
                subscription: "sub_1Qabc",
                metadata: { _of_clk: `of_${CLK}`, of_coupon_code: "maya20", via: "@Maya" },
              },
            },
            lines: { data: [{ amount: 1900, pricing: { price_details: { price: "price_pro" } } }] },
            metadata: {},
          },
        },
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.referralHandle).toBe("maya");
    expect(ev.skuCode).toBe("price_pro");
  });

  it("maps charge.refunded, charge.dispute.created and customer.subscription.deleted to clawback/cancel events", () => {
    const refund = expectKind(
      parseStripeWebhook({
        id: "evt_refund",
        type: "charge.refunded",
        created: 1765180800,
        data: {
          object: { id: "ch_3Qabc", payment_intent: "pi_3Qabc", currency: "usd", amount: 4500, amount_refunded: 4500 },
        },
      }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "ch_3Qabc", alternateOrderId: "pi_3Qabc", refundAmountMinor: 4500, fullRefund: true });

    const dispute = expectKind(
      parseStripeWebhook({
        id: "evt_dispute",
        type: "charge.dispute.created",
        created: 1765180800,
        data: { object: { id: "dp_1", charge: "ch_3Qabc", payment_intent: "pi_3Qabc", currency: "usd", amount: 4500, reason: "fraudulent" } },
      }),
      "refund_or_dispute",
    );
    expect(dispute.isDispute).toBe(true);

    const cancel = parseStripeWebhook({
      id: "evt_subdel",
      type: "customer.subscription.deleted",
      created: 1765180800,
      data: { object: { id: "sub_1Qabc", customer: "cus_Qx2", status: "canceled", metadata: {} } },
    });
    expect(cancel).toMatchObject({ kind: "subscription_canceled", stripeCustomerId: "cus_Qx2" });
  });

  it("a dispute inquiry moves no money: commission is taken back only by a chargeback, once per dispute", () => {
    const dispute = (type: string, status: string) =>
      parseStripeWebhook({ id: `evt_${type}_${status}`, type, created: 1765180800, data: { object: { id: "dp_9", charge: "ch_9", payment_intent: "pi_9", currency: "usd", amount: 4500, status } } });
    for (const [type, status] of [["charge.dispute.created", "warning_needs_response"], ["charge.dispute.closed", "warning_closed"]] as const) {
      expect(dispute(type, status)).toMatchObject({ kind: "noop", reason: `dispute_inquiry:${status}` });
    }
    // An inquiry that turned into a chargeback, and an ordinary chargeback: every event names the same dispute.
    const taken = [dispute("charge.dispute.created", "needs_response"), dispute("charge.dispute.funds_withdrawn", "needs_response"), dispute("charge.dispute.closed", "lost")];
    for (const ev of taken) expect(ev).toMatchObject({ kind: "refund_or_dispute", isDispute: true, externalOrderId: "ch_9", externalEventId: "stripe_dispute_dp_9" });
    expect(dispute("charge.dispute.closed", "won")).toMatchObject({ kind: "dispute_won", externalOrderId: "ch_9" });
  });

  it("App Store: an immediate upgrade is a sale, a downgrade isn't yet, and later events carry their own date", () => {
    const bought = 1765180800000;
    const later = bought + 20 * 86_400_000;
    const note = (notificationType: string, subtype = "") =>
      parseAppleAppStoreV2Webhook({
        notificationType,
        subtype,
        notificationUUID: `n_${notificationType}_${subtype}`,
        signedDate: later,
        data: { environment: "Production", transactionInfo: { transactionId: "200", originalTransactionId: "100", productId: "pro_year", purchaseDate: bought, price: 49990, currency: "USD" } },
      });
    expect(note("DID_CHANGE_RENEWAL_PREF", "UPGRADE")).toMatchObject({ kind: "payment_succeeded", eventKind: "upgrade", externalOrderId: "200", grossAmountMinor: 4999, timestampMs: bought });
    for (const subtype of ["DOWNGRADE", ""]) expect(note("DID_CHANGE_RENEWAL_PREF", subtype).kind).toBe("noop");
    expect(note("REFUND")).toMatchObject({ kind: "refund_or_dispute", timestampMs: later });
    expect(note("EXPIRED", "VOLUNTARY")).toMatchObject({ kind: "subscription_canceled", timestampMs: later });
  });

  it("leaves the charge of a one-off invoice to invoice.paid on API versions without charge.invoice (no double credit)", () => {
    const charge = (description: string, invoice?: string) =>
      parseStripeWebhook({
        id: `evt_ch_${description.length}_${invoice ?? "none"}`,
        type: "charge.succeeded",
        created: 1765180800,
        data: {
          object: { id: "ch_inv1", payment_intent: "pi_inv1", status: "succeeded", paid: true, currency: "usd", amount: 9900, amount_captured: 9900, description, ...(invoice ? { invoice } : {}) },
        },
      });
    // basil+: the charge names no invoice, and invoice.paid (keyed by in_...) credits the payment.
    expect(charge("Payment for Invoice")).toMatchObject({ kind: "noop" });
    // Older API versions name the invoice, so the shared id deduplicates and the charge is parsed.
    expect(charge("Payment for Invoice", "in_inv1")).toMatchObject({ kind: "payment_succeeded", additionalOrderIds: ["ch_inv1", "pi_inv1", "in_inv1"] });
    // An ordinary one-time charge is still credited.
    expect(charge("Lifetime license")).toMatchObject({ kind: "payment_succeeded", eventKind: "one_time" });
  });
});

describe("r36: Shopify parser attribution", () => {
  const order = {
    id: 5_123_456_789,
    admin_graphql_api_id: "gid://shopify/Order/5123456789",
    created_at: "2026-12-08T10:00:00-05:00",
    currency: "USD",
    test: false,
    email: "buyer@example.com",
    financial_status: "paid",
    subtotal_price: "40.00",
    current_subtotal_price: "40.00",
    total_price: "43.20",
    total_tax: "3.20",
    taxes_included: false,
    discount_codes: [{ code: "maya20", amount: "10.00", type: "percentage" }],
    discount_applications: [
      { type: "discount_code", code: "maya20", value: "20.0", value_type: "percentage", target_type: "line_item" },
      { type: "automatic", title: "Free shipping over $40", value: "100.0", target_type: "shipping_line" },
    ],
    note_attributes: [{ name: "of_click_id", value: CLK }],
    landing_site: "/products/widget?via=maya&utm_source=yt",
    customer: { id: 7_001, email: "buyer@example.com" },
    line_items: [{ sku: "WIDGET", product_id: 1, price: "50.00", quantity: 1, total_discount: "10.00", tax_lines: [{ price: "3.20" }] }],
  };

  it("reads /discount/CODE (discount_codes), cart attributes[of_click_id] (note_attributes) and ?via handle", () => {
    const ev = expectKind(parseShopifyWebhook("orders/paid", order), "payment_succeeded");
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.candidateCouponCodes).toEqual(["MAYA20"]);
    expect(ev.clickId).toBe(CLK);
    expect(ev.referralHandle).toBe("maya");
    expect(ev.externalOrderId).toBe("5123456789");
  });

  it("falls back to of_cid in landing_site and accepts the _of_clk note attribute alias", () => {
    const viaLanding = expectKind(
      parseShopifyWebhook("orders/paid", { ...order, note_attributes: [], landing_site: `/?of_cid=${CLK}` }),
      "payment_succeeded",
    );
    expect(viaLanding.clickId).toBe(CLK);
    const viaAlias = expectKind(
      parseShopifyWebhook("orders/paid", { ...order, note_attributes: [{ name: "_of_clk", value: `of_${CLK}` }] }),
      "payment_succeeded",
    );
    expect(viaAlias.clickId).toBe(CLK);
  });

  it("maps refunds/create and orders/cancelled to clawbacks", () => {
    const refund = expectKind(
      parseShopifyWebhook("refunds/create", {
        id: 9_001,
        order_id: 5_123_456_789,
        created_at: "2026-12-09T10:00:00-05:00",
        refund_line_items: [
          { subtotal: "40.00", total_tax: "3.20", subtotal_set: { shop_money: { amount: "40.00", currency_code: "USD" } }, line_item: { gift_card: false } },
        ],
        transactions: [{ kind: "refund", status: "success", amount: "43.20", currency: "USD" }],
      }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "5123456789", refundAmountMinor: 4000, refundCurrency: "USD" });

    const cancel = expectKind(
      parseShopifyWebhook("orders/cancelled", { ...order, financial_status: "refunded", cancelled_at: "2026-12-09T10:00:00Z" }),
      "refund_or_dispute",
    );
    expect(cancel).toMatchObject({ externalOrderId: "5123456789", fullRefund: true });
  });

  // Regression: on a multi-currency store the refund-line amount (shop money, USD) was labelled with the
  // transaction's presentment currency (EUR), so the clawback was converted as if it were euros.
  it("labels a refund with the currency its amount was read in", () => {
    const lines = expectKind(
      parseShopifyWebhook("refunds/create", {
        id: 9_002,
        order_id: 5_123_456_789,
        refund_line_items: [{ subtotal: "50.00", subtotal_set: { shop_money: { amount: "50.00", currency_code: "USD" } } }],
        transactions: [{ kind: "refund", status: "success", amount: "46.00", currency: "EUR" }],
      }),
      "refund_or_dispute",
    );
    expect(lines).toMatchObject({ refundAmountMinor: 5000, refundCurrency: "USD" });

    const txnOnly = expectKind(
      parseShopifyWebhook("refunds/create", {
        id: 9_003,
        order_id: 5_123_456_789,
        refund_line_items: [],
        transactions: [{ kind: "refund", status: "success", amount: "46.00", currency: "EUR" }],
      }),
      "refund_or_dispute",
    );
    expect(txnOnly).toMatchObject({ refundAmountMinor: 4600, refundCurrency: "EUR" });
  });
});

describe("r36: WooCommerce parser attribution", () => {
  const wcOrder = {
    id: 4321,
    status: "processing",
    currency: "EUR",
    date_created_gmt: "2026-12-08T10:00:00",
    date_paid_gmt: "2026-12-08T10:00:05",
    payment_method: "stripe",
    total: "48.00",
    total_tax: "8.00",
    shipping_total: "0.00",
    shipping_tax: "0.00",
    customer_id: 0,
    billing: { email: "buyer@example.com" },
    coupon_lines: [{ id: 11, code: "maya20", discount: "10.00" }],
    meta_data: [
      { id: 1, key: "of_click_id", value: CLK },
      { id: 2, key: "of_coupon_code", value: "maya20" },
    ],
    line_items: [{ sku: "EBOOK", product_id: 77 }],
  };

  it("reads coupon_lines and the of_click_id / of_coupon_code order meta saved from tracked forms", () => {
    const ev = expectKind(parseWooCommerceWebhook("order.updated", wcOrder), "payment_succeeded");
    expect(ev.clickId).toBe(CLK);
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.grossAmountMinor).toBe(4800);
    expect(ev.taxAmountMinor).toBe(800);
  });

  it("falls back to the WooCommerce order-attribution landing URL for click id and ?via handle", () => {
    const ev = expectKind(
      parseWooCommerceWebhook("order.updated", {
        ...wcOrder,
        meta_data: [
          { id: 3, key: "_wc_order_attribution_source_type", value: "referral" },
          { id: 4, key: "_wc_order_attribution_session_entry", value: `https://shop.example/landing/?of_cid=${CLK}&via=maya` },
        ],
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.referralHandle).toBe("maya");
    expect(ev.couponCode).toBe("MAYA20");
  });

  it("maps refunded / cancelled orders to clawbacks", () => {
    const refunded = expectKind(
      parseWooCommerceWebhook("order.updated", { ...wcOrder, status: "refunded", refunds: [{ id: 900, total: "-48.00" }] }),
      "refund_or_dispute",
    );
    expect(refunded).toMatchObject({ externalOrderId: "4321", refundAmountMinor: 4800, fullRefund: true });
    const cancelled = expectKind(parseWooCommerceWebhook("order.updated", { ...wcOrder, status: "cancelled" }), "refund_or_dispute");
    expect(cancelled.fullRefund).toBe(true);
  });
});

describe("r36: Paddle Billing parser attribution", () => {
  it("reads data-custom-data click id / code from transaction.completed custom_data", () => {
    const ev = expectKind(
      parsePaddleWebhook({
        event_id: "evt_01jpaddle",
        event_type: "transaction.completed",
        occurred_at: "2026-12-08T10:00:00.000Z",
        notification_id: "ntf_01j",
        data: {
          id: "txn_01jabc",
          status: "completed",
          customer_id: "ctm_01jabc",
          origin: "web",
          currency_code: "USD",
          discount_id: "dsc_01jmaya",
          custom_data: { of_click_id: CLK, of_coupon_code: "maya20" },
          items: [{ price: { id: "pri_01jpro" }, quantity: 1 }],
          details: { totals: { subtotal: "4000", discount: "1000", tax: "300", total: "3300", fee: "215", earnings: "2785", currency_code: "USD" } },
        },
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.grossAmountMinor).toBe(3300);
    expect(ev.skuCode).toBe("pri_01jpro");
  });

  it("accepts the _of_clk alias with the of_ prefix and a via handle", () => {
    const ev = expectKind(
      parsePaddleWebhook({
        event_id: "evt_01jpaddle2",
        event_type: "transaction.completed",
        occurred_at: "2026-12-08T10:00:00.000Z",
        data: {
          id: "txn_01jdef",
          customer_id: "ctm_01jdef",
          currency_code: "USD",
          custom_data: { _of_clk: `of_${CLK}`, via: "maya" },
          details: { totals: { total: "1000", tax: "0" } },
        },
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.referralHandle).toBe("maya");
  });

  it("maps approved refund adjustments and subscription.canceled", () => {
    const refund = expectKind(
      parsePaddleWebhook({
        event_id: "evt_01jadj",
        event_type: "adjustment.updated",
        occurred_at: "2026-12-09T10:00:00.000Z",
        data: {
          id: "adj_01jabc",
          action: "refund",
          status: "approved",
          transaction_id: "txn_01jabc",
          currency_code: "USD",
          totals: { subtotal: "3000", tax: "300", total: "3300", fee: "215", earnings: "2785" },
        },
      }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "txn_01jabc", refundAmountMinor: 3300 });
    expect(
      parsePaddleWebhook({ event_id: "evt_01jcan", event_type: "subscription.canceled", data: { id: "sub_01j", customer_id: "ctm_01jabc" } }).kind,
    ).toBe("subscription_canceled");
  });
});

describe("r36: Lemon Squeezy parser attribution", () => {
  it("reads checkout[custom][of_click_id] / [of_coupon_code] from meta.custom_data on order_created", () => {
    const ev = expectKind(
      parseLemonSqueezyWebhook({
        meta: { event_name: "order_created", test_mode: false, custom_data: { of_click_id: CLK, of_coupon_code: "maya20" } },
        data: {
          type: "orders",
          id: "1234567",
          attributes: {
            store_id: 1,
            customer_id: 99,
            user_email: "buyer@example.com",
            currency: "USD",
            subtotal: 4000,
            discount_total: 800,
            tax: 0,
            total: 3200,
            status: "paid",
            refunded: false,
            first_order_item: { variant_id: 555, product_id: 44 },
            created_at: "2026-12-08T10:00:00.000000Z",
          },
        },
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.grossAmountMinor).toBe(3200);
    expect(ev.externalOrderId).toBe("1234567");
  });

  it("keeps custom data on renewals and maps order_refunded / subscription_cancelled", () => {
    const renewal = expectKind(
      parseLemonSqueezyWebhook({
        meta: { event_name: "subscription_payment_success", custom_data: { of_cid: CLK } },
        data: { type: "subscription-invoices", id: "inv_88", attributes: { billing_reason: "renewal", order_id: 1234567, total: 3200, tax: 0, currency: "USD", customer_id: 99 } },
      }),
      "payment_succeeded",
    );
    expect(renewal.clickId).toBe(CLK);
    expect(renewal.eventKind).toBe("renewal");

    const refund = expectKind(
      parseLemonSqueezyWebhook({
        meta: { event_name: "order_refunded" },
        data: { type: "orders", id: "1234567", attributes: { total: 3200, refunded: true, refunded_amount: 3200, currency: "USD" } },
      }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "1234567", refundAmountMinor: 3200, fullRefund: true });

    const cancel = parseLemonSqueezyWebhook({
      meta: { event_name: "subscription_cancelled" },
      data: { type: "subscriptions", id: "sub_1", attributes: { customer_id: 99, user_email: "buyer@example.com" } },
    });
    expect(cancel).toMatchObject({ kind: "subscription_canceled", isAutoRenewDisabledOnly: true });
  });
});

describe("r36: Polar parser attribution", () => {
  it("reads metadata[of_click_id] and the redeemed discount.code on order.paid", () => {
    const ev = expectKind(
      parsePolarWebhook({
        type: "order.paid",
        timestamp: "2026-12-08T10:00:00Z",
        data: {
          id: "ord_7f3c",
          status: "paid",
          paid: true,
          billing_reason: "purchase",
          currency: "usd",
          subtotal_amount: 4000,
          discount_amount: 800,
          net_amount: 3200,
          tax_amount: 0,
          total_amount: 3200,
          customer_id: "cust_1",
          customer: { id: "cust_1", email: "buyer@example.com" },
          product_id: "prod_1",
          discount_id: "disc_1",
          discount: { id: "disc_1", code: "maya20", name: "Maya 20%", type: "percentage", basis_points: 2000 },
          metadata: { of_click_id: CLK },
        },
      }),
      "payment_succeeded",
    );
    expect(ev.clickId).toBe(CLK);
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.grossAmountMinor).toBe(3200);
  });

  it("prefers metadata[of_coupon_code] and maps order.refunded / subscription.revoked", () => {
    const ev = expectKind(
      parsePolarWebhook({
        type: "order.paid",
        data: { id: "ord_2", currency: "usd", net_amount: 1000, total_amount: 1000, metadata: { of_coupon_code: "maya20", via: "maya" } },
      }),
      "payment_succeeded",
    );
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.referralHandle).toBe("maya");

    const refund = expectKind(
      parsePolarWebhook({ type: "order.refunded", data: { id: "ord_7f3c", currency: "usd", status: "refunded", total_amount: 3200, refunded_amount: 3200 } }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "ord_7f3c", refundAmountMinor: 3200, fullRefund: true });

    expect(parsePolarWebhook({ type: "subscription.revoked", data: { id: "sub_1", customer_id: "cust_1" } })).toMatchObject({
      kind: "subscription_canceled",
      isAutoRenewDisabledOnly: false,
    });
    expect(parsePolarWebhook({ type: "subscription.canceled", data: { id: "sub_1", customer_id: "cust_1" } })).toMatchObject({
      kind: "subscription_canceled",
      isAutoRenewDisabledOnly: true,
    });
  });
});

describe("r36: RevenueCat parser attribution", () => {
  it("reads code and click id from subscriber attributes, falling back to offer_code", () => {
    const base = {
      api_version: "1.0",
      event: {
        id: "rc_evt_1",
        type: "INITIAL_PURCHASE",
        environment: "PRODUCTION",
        store: "APP_STORE",
        app_user_id: "user_42",
        original_app_user_id: "$RCAnonymousID:abc",
        product_id: "pro_monthly",
        period_type: "NORMAL",
        transaction_id: "2000000111",
        original_transaction_id: "2000000111",
        price: 9.99,
        price_in_purchased_currency: 9.99,
        currency: "USD",
        tax_percentage: 0,
        commission_percentage: 0.15,
        event_timestamp_ms: 1765180800000,
        subscriber_attributes: {
          of_coupon_code: { value: "maya20", updated_at_ms: 1765180700000 },
          of_click_id: { value: CLK, updated_at_ms: 1765180700000 },
          $email: { value: "buyer@example.com", updated_at_ms: 1765180700000 },
        },
      },
    };
    const ev = expectKind(parseRevenueCatWebhook(base), "payment_succeeded");
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.clickId).toBe(CLK);
    expect(ev.channel).toBe("ios");

    const offer = expectKind(
      parseRevenueCatWebhook({
        event: { ...base.event, id: "rc_evt_2", offer_code: "MAYA_OFFER", subscriber_attributes: { _of_clk: { value: `of_${CLK}` }, via: { value: "maya" } } },
      }),
      "payment_succeeded",
    );
    // What was redeemed in the store: tried as a partner's code, never taken for one the app passed on.
    expect(offer.couponCode).toBeNull();
    expect(offer.storeOfferCode).toBe("MAYA_OFFER");
    expect(offer.appleOfferIdentifier).toBe("MAYA_OFFER");
    expect(offer.clickId).toBe(CLK);
    expect(offer.referralHandle).toBe("maya");
  });

  it("maps CUSTOMER_SUPPORT cancellations (refunds) to clawbacks and UNSUBSCRIBE to subscription_canceled", () => {
    const refund = expectKind(
      parseRevenueCatWebhook({
        event: {
          id: "rc_evt_ref",
          type: "CANCELLATION",
          cancel_reason: "CUSTOMER_SUPPORT",
          environment: "PRODUCTION",
          store: "APP_STORE",
          app_user_id: "user_42",
          transaction_id: "2000000111",
          price: -9.99,
          price_in_purchased_currency: -9.99,
          currency: "USD",
        },
      }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "2000000111", refundAmountMinor: 999, fullRefund: true });
    expect(
      parseRevenueCatWebhook({ event: { id: "rc_evt_unsub", type: "CANCELLATION", cancel_reason: "UNSUBSCRIBE", app_user_id: "user_42", price: 0 } }).kind,
    ).toBe("subscription_canceled");
  });
});

describe("r36: Adapty parser attribution", () => {
  const adaptyBase = {
    profile_id: "00000000-0000-0000-0000-000000000042",
    customer_user_id: "user_42",
    email: "buyer@example.com",
    event_type: "subscription_initial_purchase",
    event_datetime: "2026-12-08T10:00:00.000000+0000",
    event_api_version: 1,
    user_attributes: { openfiliate_code: "maya20", openfiliate_click_id: CLK },
    event_properties: {
      store: "app_store",
      environment: "Production",
      vendor_product_id: "pro_monthly",
      transaction_id: "2000000222",
      original_transaction_id: "2000000222",
      price_usd: 9.99,
      proceeds_usd: 8.49,
      currency: "USD",
      price_local: 9.99,
      proceeds_local: 8.49,
      tax_amount_local: 0,
    },
  };

  it("reads code / click id from top-level user_attributes (custom attributes) and top-level email", () => {
    const ev = expectKind(parseAdaptyWebhook(adaptyBase), "payment_succeeded");
    expect(ev.couponCode).toBe("MAYA20");
    expect(ev.clickId).toBe(CLK);
    expect(ev.buyerEmail).toBe("buyer@example.com");
    expect(ev.externalOrderId).toBe("2000000222");
  });

  it("maps subscription_refunded to a clawback and renewal cancellation to subscription_canceled", () => {
    const refund = expectKind(parseAdaptyWebhook({ ...adaptyBase, event_type: "subscription_refunded" }), "refund_or_dispute");
    expect(refund).toMatchObject({ externalOrderId: "2000000222", refundAmountMinor: 999, fullRefund: true });
    expect(parseAdaptyWebhook({ ...adaptyBase, event_type: "subscription_renewal_cancelled" })).toMatchObject({
      kind: "subscription_canceled",
      isAutoRenewDisabledOnly: true,
    });
  });
});

describe("r36: Apple App Store Server Notifications V2", () => {
  const tx = {
    transactionId: "2000000333",
    originalTransactionId: "2000000333",
    productId: "pro_monthly",
    purchaseDate: 1765180800000,
    appAccountToken: "6f1c1c6e-8d2a-4a8e-9b7e-0c2f6a1d9e11",
    inAppOwnershipType: "PURCHASED",
    offerType: 3,
    offerIdentifier: "MAYA_CREATOR_OFFER",
    price: 9990,
    currency: "USD",
    storefront: "USA",
    environment: "Production",
  };

  it("surfaces the offer-code offerIdentifier and appAccountToken (no click id exists in Apple payloads)", () => {
    const ev = expectKind(
      parseAppleAppStoreV2Webhook({ notificationType: "SUBSCRIBED", subtype: "INITIAL_BUY", notificationUUID: "apple-uuid-1", data: { environment: "Production", transactionInfo: tx } }),
      "payment_succeeded",
    );
    expect(ev.appleOfferIdentifier).toBe("MAYA_CREATOR_OFFER");
    expect(ev.appleAppAccountToken).toBe(tx.appAccountToken);
    expect(ev.grossAmountMinor).toBe(999);
  });

  it("maps REFUND to a clawback and AUTO_RENEW_DISABLED to subscription_canceled", () => {
    const refund = expectKind(
      parseAppleAppStoreV2Webhook({ notificationType: "REFUND", notificationUUID: "apple-uuid-2", data: { transactionInfo: { ...tx, revocationReason: 0 } } }),
      "refund_or_dispute",
    );
    expect(refund).toMatchObject({ externalOrderId: "2000000333", refundAmountMinor: 999, fullRefund: true });
    expect(
      parseAppleAppStoreV2Webhook({ notificationType: "DID_CHANGE_RENEWAL_STATUS", subtype: "AUTO_RENEW_DISABLED", notificationUUID: "apple-uuid-3", data: { transactionInfo: tx } }).kind,
    ).toBe("subscription_canceled");
  });
});

describe("r36: Google Play RTDN", () => {
  const push = (rtdn: Record<string, unknown>) => ({
    message: { data: btoa(JSON.stringify(rtdn)), messageId: `gp-${String(rtdn.eventTimeMillis)}` },
    subscription: "projects/x/subscriptions/play-rtdn",
  });
  const subRtdn = (notificationType: number) => ({
    version: "1.0",
    packageName: "com.example.app",
    eventTimeMillis: String(1765180800000 + notificationType),
    subscriptionNotification: { version: "1.0", notificationType, purchaseToken: "tok_abc", subscriptionId: "pro_monthly" },
  });

  it("never guesses that a purchase it couldn't look up was a free trial", () => {
    for (const type of [1, 2, 4, 7]) expect(parseGooglePlayRtdnWebhook(push(subRtdn(type)))).toMatchObject({ kind: "noop", reason: "purchase_lookup_unavailable" });
    expect(parseGooglePlayRtdnWebhook(push(subRtdn(4)), { orderId: "GPA.1", priceAmountMicros: 0, priceCurrencyCode: "USD" }).kind).toBe("trial_started");
  });

  it("uses the offerId as a code and obfuscatedExternalProfileId=clk_... as the click id", () => {
    const ev = expectKind(
      parseGooglePlayRtdnWebhook(push(subRtdn(4)), {
        orderId: "GPA.1234-5678-9012-34567",
        priceAmountMicros: 9_990_000,
        priceCurrencyCode: "USD",
        offerId: "maya20",
        obfuscatedExternalAccountId: "acct_hash_42",
        obfuscatedExternalProfileId: CLK,
      }),
      "payment_succeeded",
    );
    expect(ev.storeOfferCode).toBe("maya20");
    expect(ev.googlePlayOfferId).toBe("maya20");
    expect(ev.clickId).toBe(CLK);
    expect(ev.googleObfuscatedAccountId).toBe("acct_hash_42");
    expect(ev.grossAmountMinor).toBe(999);
  });

  it("maps SUBSCRIPTION_REVOKED / voided purchases to clawbacks and CANCELED to subscription_canceled", () => {
    const revoked = expectKind(
      parseGooglePlayRtdnWebhook(push(subRtdn(12)), { orderId: "GPA.1234-5678-9012-34567", priceAmountMicros: 9_990_000, priceCurrencyCode: "USD" }),
      "refund_or_dispute",
    );
    expect(revoked).toMatchObject({ externalOrderId: "GPA.1234-5678-9012-34567", refundAmountMinor: 999, fullRefund: true });

    const voided = expectKind(
      parseGooglePlayRtdnWebhook(
        push({
          version: "1.0",
          packageName: "com.example.app",
          eventTimeMillis: "1765180900000",
          voidedPurchaseNotification: { purchaseToken: "tok_abc", orderId: "GPA.1234-5678-9012-34567", productType: 1, refundType: 1 },
        }),
      ),
      "refund_or_dispute",
    );
    expect(voided).toMatchObject({ externalOrderId: "GPA.1234-5678-9012-34567", fullRefund: true });

    expect(parseGooglePlayRtdnWebhook(push(subRtdn(3)))).toMatchObject({ kind: "subscription_canceled", isAutoRenewDisabledOnly: true });
  });
});
