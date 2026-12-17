import { describe, expect, it } from "vitest";
import { parseStripeWebhook } from "../packages/integrations/src/index.js";
import { enrichStripeEventForIngest } from "../packages/api-engine/src/stripe-ingest-enrichment.js";

/**
 * Stripe API 2025-03-31.basil+ payloads share no id between an `invoice.paid` and the `charge.refunded` /
 * dispute that reverses it. With an API key, the paid invoice records its payments, and a refund or dispute
 * naming only a charge / payment intent learns the invoice it paid.
 */
type Call = { url: string; auth: string | null };
function stubStripe(routes: Record<string, unknown>, calls: Call[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, auth: new Headers(init?.headers).get("Authorization") });
    const hit = Object.entries(routes).find(([k]) => url.includes(k));
    return hit ? new Response(JSON.stringify(hit[1]), { status: 200 }) : new Response("{}", { status: 404 });
  }) as typeof fetch;
}

const invoicePaid = {
  id: "evt_1",
  type: "invoice.paid",
  livemode: false,
  created: 1_800_000_000,
  data: { object: { id: "in_1", object: "invoice", amount_paid: 4900, currency: "usd", customer: "cus_1", billing_reason: "manual", metadata: {}, lines: { data: [] } } },
};
const refund = (obj: Record<string, unknown>) => ({
  id: "evt_2",
  type: "charge.refunded",
  livemode: false,
  created: 1_800_000_100,
  data: { object: { id: "ch_1", object: "charge", amount: 4900, amount_refunded: 4900, currency: "usd", status: "succeeded", metadata: {}, ...obj } },
});
const payments = { data: [{ invoice: "in_1", payment: { type: "payment_intent", payment_intent: "pi_1" } }] };

describe("enrichStripeEventForIngest", () => {

  it("adds the invoice's payment intents to a paid invoice", async () => {
    const calls: Call[] = [];
    const out = await enrichStripeEventForIngest(invoicePaid, parseStripeWebhook(invoicePaid), {
      apiKey: "rk_test_x",
      fetchImpl: stubStripe({ "invoice_payments?invoice=in_1": payments }, calls),
    });
    expect(out.kind).toBe("payment_succeeded");
    expect(out.kind === "payment_succeeded" && out.additionalOrderIds).toContain("pi_1");
    expect(calls[0]?.auth).toBe("Bearer rk_test_x");
  });

  it("adds the paid invoice to a refund that names only the charge and payment intent", async () => {
    const calls: Call[] = [];
    const evt = refund({ payment_intent: "pi_1", invoice: null });
    const out = await enrichStripeEventForIngest(evt, parseStripeWebhook(evt), {
      apiKey: "rk_test_x",
      fetchImpl: stubStripe({ "payment[payment_intent]=pi_1": payments }, calls),
    });
    expect(out.kind).toBe("refund_or_dispute");
    expect(out.kind === "refund_or_dispute" && out.additionalOrderIds).toEqual(["in_1"]);
    expect(out.kind === "refund_or_dispute" && out.externalOrderId).toBe("ch_1");
  });

  it("makes no call without a key, and none for a refund that already names its invoice", async () => {
    const calls: Call[] = [];
    const evt = refund({ payment_intent: "pi_1" });
    const parsed = parseStripeWebhook(evt);
    expect(await enrichStripeEventForIngest(evt, parsed, { apiKey: "", fetchImpl: stubStripe({}, calls) })).toBe(parsed);
    const withInvoice = refund({ payment_intent: null, invoice: "in_1" });
    await enrichStripeEventForIngest(withInvoice, parseStripeWebhook(withInvoice), { apiKey: "rk", fetchImpl: stubStripe({}, calls) });
    expect(calls).toHaveLength(0);
  });

  it("keeps the event as parsed when Stripe refuses the lookup", async () => {
    const evt = refund({ payment_intent: "pi_1", invoice: null });
    const parsed = parseStripeWebhook(evt);
    const out = await enrichStripeEventForIngest(evt, parsed, { apiKey: "rk", fetchImpl: stubStripe({}, []) });
    expect(out).toEqual(parsed);
  });
  it("expands bare discount ids and the promotion code behind them (a code typed into Stripe by the merchant)", async () => {
    const calls: Call[] = [];
    const evt = { ...invoicePaid, data: { object: { ...invoicePaid.data.object, discounts: ["di_1"] } } };
    const out = await enrichStripeEventForIngest(evt, parseStripeWebhook(evt), {
      apiKey: "rk_test_x",
      fetchImpl: stubStripe(
        {
          "/v1/invoices/in_1?expand[]=discounts&expand[]=discounts.promotion_code": {
            discounts: [{ id: "di_1", object: "discount", promotion_code: { id: "promo_1", code: "MAYACHEN20" } }],
          },
          "invoice_payments?invoice=in_1": payments,
        },
        calls,
      ),
    });
    expect(out.kind === "payment_succeeded" && out.candidateCouponCodes).toContain("MAYACHEN20");
    expect(out.kind === "payment_succeeded" && out.stripePromotionCodeId).toBe("promo_1");
    expect(out.kind === "payment_succeeded" && out.additionalOrderIds).toContain("pi_1");
  });
});
