/**
 * Regression tests for a review of the money path: held orders and per-customer limits, refunds next to
 * disputes, a database failure while a sale is saved, refunds that arrive first, refunds of rejected orders,
 * currencies in custom webhooks, and bonuses for sales approved late.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { createSingleTenantPorts } from "../apps/self-host/src/index.js";
import { getCurrencyMinorExponent } from "../packages/core/src/index.js";
import { resumeLedgerIntents } from "../packages/db/src/index.js";
import { applyFieldMapping, toMinorUnits } from "../packages/integrations/src/mapped-webhook.js";
import { boot, gate, tick, type J } from "./helpers/overlap-engine.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  gate.fail = null;
});

const DAY = 86_400_000;

/** One program, one partner (ann), one commission rule (10% unless given), one customer (c1). */
async function shop(program: J = {}, rule: J = {}) {
  const e = await boot();
  const prg = await e.mkProgram("Shop", { holdWindowDays: 0 });
  const ann = await e.partner(prg, "ann");
  const added = await e.call(`/v1/programs/${prg}/commission-rules`, {
    headers: e.owner,
    body: { scopeType: "program_default", calcType: "percentage", initialRateBps: 1000, ...rule },
  });
  expect(added.status).toBe(201);
  const set = async (body: J) => expect((await e.call(`/v1/programs/${prg}`, { method: "PATCH", headers: e.owner, body })).status).toBe(200);
  if (Object.keys(program).length > 0) await set(program);
  const service = new OpenFiliateService(e.env, createSingleTenantPorts(e.env));
  const ctx = { orgId: "org_default", envMode: "live" } as never;
  const ingest = (event: J) => service.ingestBillingEvent(e.db, ctx, prg, { provider: "stripe", envMode: "live", timestampMs: Date.now(), ...event } as never) as Promise<J>;
  const pay = (id: string, extra: J = {}) =>
    ingest({
      kind: "payment_succeeded", externalEventId: `evt_${id}`, externalOrderId: id, channel: "web", eventKind: "one_time", customerExternalId: "c1",
      currency: "USD", grossAmountMinor: 100_000, taxAmountMinor: 0, storeFeeAmountMinor: 0, referralHandle: "ann", ...extra,
    });
  const refund = (id: string, order: string, amount: number, extra: J = {}) =>
    ingest({
      kind: "refund_or_dispute", externalEventId: id, externalOrderId: order, refundAmountMinor: amount, refundCurrency: "USD",
      isCumulativeRefund: true, isDispute: false, fullRefund: false, reason: "stripe_charge_refunded", ...extra,
    });
  const dispute = (id: string, order: string, amount: number) =>
    refund(id, order, amount, { isCumulativeRefund: false, isDispute: true, reason: "stripe_dispute:credit_not_processed" });
  const won = (id: string, order: string, reason = "stripe_dispute_won") => ingest({ kind: "dispute_won", externalEventId: id, externalOrderId: order, reason });
  const review = (conversionId: string, decision = "approve") => e.call(`/v1/conversions/${conversionId}/review`, { headers: e.owner, body: { decision } });
  const mature = () => e.call(`/v1/programs/${prg}/mature`, { headers: e.owner, body: { asOfMs: Date.now() + 40 * DAY } });
  const sale = (order: string) => e.rows("SELECT status, refunded_amount_minor AS refunded FROM conversions WHERE external_order_id = ?", order)[0];
  const earned = (order: string, tier = 1) =>
    e.rows(
      `SELECT c.amount_minor AS amount, c.original_amount_minor AS original, c.status FROM commissions c JOIN conversions cv ON cv.id = c.conversion_id
       WHERE cv.external_order_id = ? AND c.commission_tier = ?`,
      order,
      tier,
    );
  const customer = (x = "c1") =>
    e.rows("SELECT paid_invoice_count AS paid, total_net_revenue_minor AS revenue, total_commission_minor AS commission, subscription_status AS status FROM customers WHERE external_id = ?", x)[0];
  const balance = async (aff = ann) => {
    const b = (await e.bal(prg, aff)) as J;
    return { pending: b.pendingMinor, payable: b.payableMinor };
  };
  const audit = () => e.led.ns.getByName(`org_default:${prg}`).auditLedgerIntegrity() as Promise<J>;
  return { ...e, prg, ann, set, service, ctx, pay, refund, dispute, won, review, mature, sale, earned, customer, balance, audit };
}

describe("held orders are approved against the customer's history of that moment", () => {
  it("a one-time rule pays once, however many orders waited", async () => {
    const e = await shop({ commissionReview: "first_sale" }, { initialRateBps: 3000, recurrenceMode: "one_time" });
    const held = [];
    for (const [id, eventKind] of [["in_1", "initial"], ["in_2", "renewal"], ["in_3", "renewal"]] as const) held.push(await e.pay(id, { eventKind }));
    expect(e.earned("in_3")).toEqual([{ amount: 30_000, original: 30_000, status: "flagged_hold" }]);
    for (const h of held) expect((await e.review(h.conversion.id)).json.reviewed).toBe(true);

    expect(e.earned("in_1")).toEqual([{ amount: 30_000, original: 30_000, status: "pending" }]);
    expect(e.earned("in_2")).toEqual([{ amount: 0, original: 0, status: "voided" }]);
    expect(e.earned("in_3")).toEqual([{ amount: 0, original: 0, status: "voided" }]);
    expect(await e.balance()).toEqual({ pending: 30_000, payable: 0 });
    expect(e.customer()).toMatchObject({ paid: 3, revenue: 300_000, commission: 30_000 });
    expect(e.rows("SELECT * FROM ledger_post_intents")).toEqual([]);
    // The terms kept with a held order go once it is decided.
    expect(e.rows("SELECT evidence_json AS j FROM fraud_flags").filter((r) => String(r.j).includes("commissionTerms"))).toEqual([]);

    // Repeated approvals change nothing.
    for (const h of held) expect((await e.review(h.conversion.id)).json).toMatchObject({ reviewed: false });
    expect(await e.balance()).toEqual({ pending: 30_000, payable: 0 });
    expect(e.customer()).toMatchObject({ paid: 3, commission: 30_000 });

    // Orders that earn nothing are still approved once their hold is over.
    await e.mature();
    await e.service.approveOrdersWithoutCommission(e.db, Date.now() + 2 * 3_600_000 + DAY);
    expect(["in_1", "in_2", "in_3"].map((o) => e.sale(o).status)).toEqual(["approved", "approved", "approved"]);
    expect(await e.balance()).toEqual({ pending: 0, payable: 30_000 });
    expect(await e.audit()).toMatchObject({ balanced: true });
  });

  it("the order approved first is the customer's first, whichever came first", async () => {
    const e = await shop({ commissionReview: "all" }, { initialRateBps: 3000, recurrenceMode: "one_time" });
    const older = await e.pay("o_1", { grossAmountMinor: 50_000 });
    const newer = await e.pay("o_2");
    await e.review(newer.conversion.id);
    await e.review(older.conversion.id);
    expect(e.earned("o_2")[0]).toMatchObject({ amount: 30_000, status: "pending" });
    expect(e.earned("o_1")[0]).toMatchObject({ amount: 0, status: "voided" });
  });

  it("two approvals at the same moment stay within the customer's limit", async () => {
    const e = await shop({ commissionReview: "all" }, { initialRateBps: 3000, recurrenceMode: "recurring_lifetime", maxCommissionPerCustomerMinor: 40_000 });
    const a = await e.pay("in_1");
    const b = await e.pay("in_2");
    await Promise.all([e.review(a.conversion.id), e.review(b.conversion.id)]);
    expect([e.earned("in_1")[0].amount, e.earned("in_2")[0].amount].sort()).toEqual([10_000, 30_000]);
    expect(await e.balance()).toEqual({ pending: 40_000, payable: 0 });
    expect(e.customer()).toMatchObject({ paid: 2, commission: 40_000 });
  });

  it("later orders get the renewal rate, and the maximum number of payments holds", async () => {
    const e = await shop(
      { commissionReview: "all" },
      { initialRateBps: 3000, renewalRateBps: 1000, recurrenceMode: "recurring_capped", maxRecurringPayments: 2 },
    );
    const held = [await e.pay("o_1"), await e.pay("o_2"), await e.pay("o_3")];
    for (const h of held) await e.review(h.conversion.id);
    expect(["o_1", "o_2", "o_3"].map((o) => e.earned(o)[0].amount)).toEqual([30_000, 10_000, 0]);
  });

  it("uses the rules and products of the sale, also when they changed since", async () => {
    const e = await shop({ commissionReview: "all" }, { initialRateBps: 1000, recurrenceMode: "one_time" });
    const sku = await e.call(`/v1/programs/${e.prg}/commission-rules`, {
      headers: e.owner,
      body: { scopeType: "sku", scopeTargetId: "PRO", calcType: "percentage", initialRateBps: 2000, recurrenceMode: "recurring_lifetime" },
    });
    expect(sku.status).toBe(201);
    const first = await e.pay("o_1");
    // Two products in one cart: PRO earns on every order, the other only on the first one.
    const cart = await e.pay("o_2", {
      lineItems: [{ skuCode: "PRO", grossAmountMinor: 60_000 }, { skuCode: "BOOK", grossAmountMinor: 40_000 }],
    });
    expect(e.earned("o_2")[0].amount).toBe(12_000 + 4_000);
    e.sq.exec("UPDATE commission_rules SET active = 0");
    await e.review(first.conversion.id);
    await e.review(cart.conversion.id);
    expect(e.earned("o_1")[0].amount).toBe(10_000);
    expect(e.earned("o_2")[0]).toEqual({ amount: 12_000, original: 12_000, status: "pending" });
  });

  it("a refund while held stays taken, and the rest is refunded in proportion later", async () => {
    const e = await shop({ commissionReview: "all" }, { initialRateBps: 3000, recurrenceMode: "recurring_lifetime", maxCommissionPerCustomerMinor: 45_000 });
    const a = await e.pay("o_1");
    const b = await e.pay("o_2");
    await e.refund("r1", "o_2", 50_000);
    expect(e.earned("o_2")[0]).toMatchObject({ amount: 15_000, original: 30_000, status: "flagged_hold" });
    await e.review(a.conversion.id);
    await e.review(b.conversion.id);
    // 15,000 of the limit was left for the whole order, half of which was refunded.
    expect(e.earned("o_2")[0]).toEqual({ amount: 7_500, original: 15_000, status: "pending" });
    expect(e.sale("o_2")).toEqual({ status: "partially_refunded", refunded: 50_000 });
    await e.refund("r2", "o_2", 100_000, { fullRefund: true });
    expect(e.earned("o_2")[0]).toMatchObject({ amount: 0, status: "voided" });
    expect(await e.balance()).toEqual({ pending: 30_000, payable: 0 });
    expect(await e.audit()).toMatchObject({ balanced: true });
  });

  it("the recruiter's share follows the partner's", async () => {
    const e = await shop({ commissionReview: "all" }, { initialRateBps: 3000, recurrenceMode: "one_time" });
    const boss = await e.partner(e.prg, "boss");
    e.sq.exec(`UPDATE affiliates SET parent_affiliate_id = '${boss}' WHERE id = '${e.ann}'`);
    e.sq.exec("UPDATE programs SET mlm_enabled = 1, mlm_tier2_mode = 'commission_share_bps', mlm_tier2_rate_bps = 1000");
    const a = await e.pay("o_1");
    const b = await e.pay("o_2");
    expect(e.earned("o_2", 2)[0]).toMatchObject({ amount: 3_000, status: "flagged_hold" });
    await e.review(a.conversion.id);
    await e.review(b.conversion.id);
    expect(e.earned("o_1", 2)[0]).toMatchObject({ amount: 3_000, status: "pending" });
    expect(e.earned("o_2", 2)[0]).toMatchObject({ amount: 0, status: "voided" });
    expect(await e.balance(boss)).toEqual({ pending: 3_000, payable: 0 });
  });

  it("a dispute won while the order is being approved leaves the order, its commission and the ledger in step", async () => {
    const wrong: J[] = [];
    for (let lead = 0; lead < 80; lead += 1) {
      const e = await shop({ commissionReview: "all" });
      // Anything that touches the review flag on its own is slow, so what depends on it is caught.
      const prepare = (e.db as any).prepare;
      (e.db as any).prepare = (sql: string) => {
        const slow = (st: any): any => ({
          ...st,
          bind: (...v: unknown[]) => slow(st.bind(...v)),
          run: async () => {
            for (let i = 0; i < 40; i++) await tick();
            return st.run();
          },
        });
        const st = prepare.call(e.db, sql);
        return /UPDATE fraud_flags SET resolution/.test(sql) ? slow(st) : st;
      };
      const a = await e.pay("o_1");
      await e.dispute("d1", "o_1", 50_000);
      expect(e.earned("o_1")[0]).toMatchObject({ amount: 5_000, status: "flagged_hold" });
      const win = async () => {
        for (let i = 0; i < lead; i++) await tick();
        return e.won("w1", "o_1");
      };
      await Promise.all([e.review(a.conversion.id), win()]);
      const held = e.sale("o_1").status === "flagged_hold";
      const { pending, payable } = await e.balance();
      const now = { ...e.earned("o_1")[0], refunded: e.sale("o_1").refunded, paid: e.customer().paid, commission: e.customer().commission, booked: pending + payable };
      // Without a hold time a restored commission is approved at once.
      const right = held
        ? { amount: 10_000, original: 10_000, status: "flagged_hold", refunded: 0, paid: 0, commission: 0, booked: 0 }
        : { amount: 10_000, original: 10_000, status: now.status === "approved" ? "approved" : "pending", refunded: 0, paid: 1, commission: 10_000, booked: 10_000 };
      if (JSON.stringify(now) !== JSON.stringify(right)) wrong.push({ lead, ...now });
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it.each([
    [50_000, 5_000],
    [100_000, 0],
  ])("a refund of %i while the order is being approved leaves everything in step", async (amount, left) => {
    const wrong: J[] = [];
    const ends = new Set<string>();
    for (let lead = 0; lead < 90; lead++) {
      const e = await shop({ commissionReview: "all" });
      const a = await e.pay("o_1");
      const refund = async () => {
        for (let i = 0; i < lead; i++) await tick();
        return e.refund("r1", "o_1", amount, { fullRefund: amount === 100_000 });
      };
      await Promise.all([e.review(a.conversion.id), refund()]);
      const { pending, payable } = await e.balance();
      const sale = e.sale("o_1");
      const held = sale.status === "flagged_hold";
      const full = amount === 100_000;
      const now = { amount: e.earned("o_1")[0].amount, refunded: sale.refunded, booked: pending + payable, ...e.customer() };
      const right = { amount: left, refunded: amount, booked: held ? 0 : left, paid: held || full ? 0 : 1, revenue: held || full ? 0 : 50_000, commission: held ? 0 : left };
      if (Object.entries(right).some(([k, v]) => (now as J)[k] !== v)) wrong.push({ lead, sale: sale.status, ...now });
      ends.add(sale.status);
    }
    expect(wrong).toEqual([]);
    expect(ends.size).toBeGreaterThan(0);
  }, 60_000);

  it("two refunds of one order at the same moment both count", async () => {
    const wrong: J[] = [];
    for (let lead = 0; lead < 60; lead++) {
      const e = await shop();
      await e.pay("o_1");
      const second = async () => {
        for (let i = 0; i < lead; i++) await tick();
        return e.refund("r2", "o_1", 70_000, { isCumulativeRefund: false });
      };
      await Promise.all([e.refund("r1", "o_1", 30_000, { isCumulativeRefund: false }), second()]);
      const { pending, payable } = await e.balance();
      const now = { refunded: e.sale("o_1").refunded, amount: e.earned("o_1")[0].amount, booked: pending + payable, revenue: e.customer().revenue, ended: ["voided", "clawed_back"].includes(e.sale("o_1").status) };
      if (JSON.stringify(now) !== JSON.stringify({ refunded: 100_000, amount: 0, booked: 0, revenue: 0, ended: true })) wrong.push({ lead, status: e.sale("o_1").status, ...now });
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it("an order held before the terms were kept is approved at the amount shown", async () => {
    const e = await shop({ commissionReview: "all" });
    const a = await e.pay("o_1");
    e.sq.exec("UPDATE fraud_flags SET evidence_json = '{}'");
    await e.review(a.conversion.id);
    expect(e.earned("o_1")[0]).toEqual({ amount: 10_000, original: 10_000, status: "pending" });
    expect(await e.balance()).toEqual({ pending: 10_000, payable: 0 });
  });

  it("an approval the ledger can't book yet stands and is booked once", async () => {
    const e = await shop({ commissionReview: "all" });
    const a = await e.pay("o_1");
    const ledger = e.led.raw.get(`org_default:${e.prg}`) ?? (await e.balance(), e.led.raw.get(`org_default:${e.prg}`));
    const post = ledger.postTransaction;
    ledger.postTransaction = async () => {
      throw new Error("ledger unreachable");
    };
    expect((await e.review(a.conversion.id)).json).toMatchObject({ reviewed: true, status: "pending" });
    ledger.postTransaction = post;
    expect(await e.balance()).toEqual({ pending: 0, payable: 0 });
    const resume = () => resumeLedgerIntents(e.db, () => e.led.ns.getByName(`org_default:${e.prg}`), Date.now() + 3_600_000);
    expect(await resume()).toMatchObject({ posted: 1, failed: 0 });
    expect(await resume()).toMatchObject({ posted: 0 });
    expect(await e.balance()).toEqual({ pending: 10_000, payable: 0 });
    expect(e.customer()).toMatchObject({ paid: 1, commission: 10_000 });
  });
});

describe("a won dispute gives back what the dispute took, not refunds", () => {
  it("an order refunded in full before the dispute stays refunded", async () => {
    const e = await shop();
    await e.pay("ch_1");
    await e.mature();
    await e.refund("r1", "ch_1", 100_000, { fullRefund: true });
    const state = async () => ({ refunded: e.sale("ch_1").refunded, earned: e.earned("ch_1"), customer: e.customer(), balance: await e.balance() });
    const refunded = await state();
    expect(refunded).toMatchObject({ refunded: 100_000, balance: { payable: 0 }, customer: { paid: 0, status: "refunded" } });
    await e.dispute("d1", "ch_1", 100_000);
    expect(await e.won("w1", "ch_1")).toMatchObject({ reinstated: false, totalReinstatedMinor: 0 });
    expect(await state()).toEqual(refunded);
    expect(["clawed_back", "voided"]).toContain(e.sale("ch_1").status);
  });

  it("the same while the order is still held for review", async () => {
    const e = await shop({ commissionReview: "all" });
    await e.pay("ch_1");
    await e.refund("r1", "ch_1", 100_000, { fullRefund: true });
    await e.dispute("d1", "ch_1", 100_000);
    expect(await e.won("w1", "ch_1")).toMatchObject({ reinstated: false });
    expect(e.sale("ch_1")).toEqual({ status: "voided", refunded: 100_000 });
    expect(e.earned("ch_1")[0]).toMatchObject({ amount: 0, status: "voided" });
  });

  it("a reversed refund, a dispute of the whole order and a person's decision still restore it", async () => {
    const a = await shop();
    await a.pay("ch_1");
    await a.mature();
    await a.refund("r1", "ch_1", 100_000, { fullRefund: true });
    expect(await a.won("w1", "ch_1", "apple_refund_reversed")).toMatchObject({ reinstated: true, totalReinstatedMinor: 10_000 });
    expect(await a.balance()).toEqual({ pending: 0, payable: 10_000 });

    const b = await shop();
    await b.pay("ch_1");
    await b.mature();
    await b.dispute("d1", "ch_1", 100_000);
    expect(await b.balance()).toEqual({ pending: 0, payable: 0 });
    expect(await b.won("w1", "ch_1")).toMatchObject({ reinstated: true, totalReinstatedMinor: 10_000 });
    expect(b.sale("ch_1")).toEqual({ status: "approved", refunded: 0 });

    const c = await shop();
    const sold = await c.pay("ch_1");
    await c.mature();
    await c.refund("r1", "ch_1", 100_000, { fullRefund: true });
    await c.dispute("d1", "ch_1", 100_000);
    await c.call(`/v1/conversions/${sold.conversion.id}/reinstate`, { headers: c.owner, body: {} });
    expect(await c.balance()).toEqual({ pending: 0, payable: 10_000 });
  });

  it.each([
    ["part of the order", 30_000, false],
    ["the whole order", 100_000, true],
  ])("commission kept after a refund of %s comes back whole, once", async (_what, refundedMinor, full) => {
    const e = await shop({ refundClawbackPolicy: "until_paid" });
    await e.pay("ch_1");
    await e.mature();
    e.sq.exec("UPDATE commissions SET status = 'paid'");
    await e.refund("r1", "ch_1", refundedMinor, { fullRefund: full });
    const kept = { sale: e.sale("ch_1"), balance: await e.balance() };
    expect(e.earned("ch_1")[0]).toMatchObject({ amount: 10_000, status: "paid" });
    await e.dispute("d1", "ch_1", 100_000 - (full ? 0 : refundedMinor));
    expect(e.earned("ch_1")[0]).toMatchObject({ amount: 0, status: "clawed_back" });
    await e.won("w1", "ch_1");
    expect(e.earned("ch_1")[0].amount).toBe(10_000);
    expect(await e.balance()).toEqual(kept.balance);
    expect(e.sale("ch_1").refunded).toBe(refundedMinor);
    // The same win reported again under another id.
    await e.won("w2", "ch_1");
    expect(e.earned("ch_1")[0].amount).toBe(10_000);
    expect(await e.balance()).toEqual(kept.balance);
  });

  it("a refund that did reduce the commission is not given back, also when the win is reported twice", async () => {
    const e = await shop({ refundClawbackPolicy: "until_paid" });
    await e.pay("ch_1");
    await e.refund("r1", "ch_1", 30_000);
    await e.mature();
    await e.dispute("d1", "ch_1", 70_000);
    await e.won("w1", "ch_1");
    await e.won("w2", "ch_1");
    expect(e.earned("ch_1")[0]).toMatchObject({ amount: 7_000, status: "approved" });
    expect(await e.balance()).toEqual({ pending: 0, payable: 7_000 });
  });
});

describe("a sale is saved with its commission or not at all", () => {
  it.each(["INTO commissions", "INTO conversions", "UPDATE customers SET paid_invoice_count"])("the retry after a failed %s pays the order once", async (statement) => {
    const e = await shop();
    let failed = 0;
    gate.fail = (sql) => sql.replace(/\s+/g, " ").includes(statement) && ++failed > 0;
    await expect(e.pay("ch_1")).rejects.toThrow("D1_ERROR");
    gate.fail = null;
    expect(failed).toBeGreaterThan(0);
    expect(e.sale("ch_1")).toBeUndefined();
    expect(e.customer()).toMatchObject({ paid: 0, revenue: 0, commission: 0 });

    expect(await e.pay("ch_1")).toMatchObject({ attributed: true });
    expect((await e.pay("ch_1")).duplicate).toBe(true);
    expect(e.earned("ch_1")).toEqual([{ amount: 10_000, original: 10_000, status: "pending" }]);
    expect(e.customer()).toMatchObject({ paid: 1, revenue: 100_000, commission: 10_000 });
    expect(await e.balance()).toEqual({ pending: 10_000, payable: 0 });
  });

  it("an order that rightly earns nothing isn't given a commission by a retry", async () => {
    const e = await shop({}, { recurrenceMode: "one_time" });
    await e.pay("in_1");
    await e.pay("in_2", { eventKind: "renewal" });
    expect(e.earned("in_2")).toEqual([]);
    expect((await e.pay("in_2", { eventKind: "renewal" })).duplicate).toBe(true);
    expect(e.earned("in_2")).toEqual([]);
    expect(e.customer()).toMatchObject({ paid: 2, commission: 10_000 });
  });

  it("orders of one customer arriving together still count one after the other", async () => {
    const e = await shop({}, { initialRateBps: 3000, recurrenceMode: "recurring_lifetime", maxCommissionPerCustomerMinor: 75_000 });
    await e.pay("in_0");
    await Promise.all(["in_1", "in_2", "in_3"].map((id) => e.pay(id)));
    const amounts = ["in_1", "in_2", "in_3"].flatMap((o) => e.earned(o)).map((c) => c.amount);
    expect(amounts.sort()).toEqual([15_000, 30_000]);
    expect(e.customer()).toMatchObject({ paid: 4, revenue: 400_000, commission: 75_000 });
    expect(await e.balance()).toEqual({ pending: 75_000, payable: 0 });
  });
});

describe("refunds of rejected orders", () => {
  it("leave the order rejected and the customer's history alone", async () => {
    const e = await shop({}, { recurrenceMode: "one_time" });
    await e.pay("ch_1");
    await e.set({ commissionReview: "all" });
    const second = await e.pay("ch_2");
    await e.review(second.conversion.id, "reject");
    const before = e.customer();
    await e.refund("r1", "ch_2", 40_000);
    expect(e.sale("ch_2")).toEqual({ status: "rejected", refunded: 40_000 });
    await e.refund("r2", "ch_2", 100_000, { fullRefund: true });
    expect(e.sale("ch_2")).toEqual({ status: "rejected", refunded: 100_000 });
    expect(e.customer()).toEqual(before);
    await e.set({ commissionReview: "auto" });
    await e.pay("ch_3", { eventKind: "renewal" });
    expect(e.earned("ch_3")).toEqual([]);
  });

  it("still take a sale out that counted before its partner was banned", async () => {
    const e = await shop();
    await e.pay("ch_1");
    const banned = await e.call(`/v1/affiliates/${e.ann}`, { method: "PATCH", headers: e.owner, body: { status: "banned_fraud", rejectionReason: "test" } });
    expect(banned.status).toBe(200);
    expect(e.sale("ch_1").status).toBe("rejected");
    expect(e.customer()).toMatchObject({ paid: 1, revenue: 100_000 });
    await e.refund("r1", "ch_1", 100_000, { fullRefund: true });
    expect(e.sale("ch_1")).toEqual({ status: "rejected", refunded: 100_000 });
    expect(e.customer()).toMatchObject({ paid: 0, revenue: 0 });
  });
});

describe("refunds that arrive before their sale", () => {
  it("are read in the sale's currency when they state none", async () => {
    const results = [];
    for (const refundFirst of [true, false]) {
      const e = await shop();
      const steps = [
        () => e.refund("r1", "o1", 5_000, { isCumulativeRefund: false, refundCurrency: undefined, reason: "api" }),
        () => e.pay("o1", { currency: "JPY", grossAmountMinor: 10_000 }),
      ];
      for (const step of refundFirst ? steps : steps.reverse()) await step();
      const [{ amount, original }] = e.earned("o1");
      expect(amount).toBe(original / 2);
      results.push({ sale: e.sale("o1"), amount });
    }
    expect(results[0]).toEqual(results[1]);
  });

  it("fail loudly when they can't be kept, so the provider sends them again", async () => {
    const e = await shop();
    const send = () => e.refund("r1", "o1", 100_000, { fullRefund: true });
    gate.fail = (sql) => /INTO pending_webhook_refunds/.test(sql);
    await expect(send()).rejects.toThrow("D1_ERROR");
    gate.fail = null;
    expect(await send()).toMatchObject({ staged: true });
    await e.pay("o1");
    expect(e.sale("o1")).toEqual({ status: "voided", refunded: 100_000 });
    expect(await e.balance()).toEqual({ pending: 0, payable: 0 });
  });
});

describe("custom webhooks that send decimal amounts", () => {
  it("use the decimals the engine reads each currency with", () => {
    for (const [currency, amount, minor] of [["ISK", 5000, 5000], ["JPY", 5000, 5000], ["USD", 19.99, 1999], ["usd", "19.99", 1999], ["KWD", 1.234, 1234], ["IQD", 1.234, 1234], ["LYD", 1.234, 1234], ["UGX", 5000, 5000]] as const) {
      expect([currency, toMinorUnits(amount, "major", currency)]).toEqual([currency, minor]);
      expect(toMinorUnits(1, "major", currency)).toBe(10 ** getCurrencyMinorExponent(currency));
    }
    expect(toMinorUnits(5000, "minor", "ISK")).toBe(5000);
  });

  it("an Icelandic sale and its refund are booked at their real size", () => {
    const mapping = { eventType: "type", eventMap: { paid: "sale", refunded: "refund" }, orderId: "id", amount: "amount", amountUnit: "major", currency: "currency", customerId: "customer", referralHandle: "ref" } as never;
    const body = { id: "x1", amount: 5000, currency: "ISK", customer: "c9", ref: "ann" };
    const sale = applyFieldMapping({ ...body, type: "paid" }, mapping, { envMode: "live" } as never) as J;
    expect(sale.event).toMatchObject({ kind: "payment_succeeded", currency: "ISK", grossAmountMinor: 5000 });
    const refund = applyFieldMapping({ ...body, type: "refunded" }, mapping, { envMode: "live" } as never) as J;
    expect(refund.event).toMatchObject({ kind: "refund_or_dispute", refundAmountMinor: 5000 });
  });
});

describe("bonuses for sales approved later", () => {
  const bonusOf = (e: Awaited<ReturnType<typeof shop>>) => e.rows("SELECT amount_minor AS amount FROM commissions WHERE bonus_id IS NOT NULL").map((r) => r.amount);
  const periods = (e: Awaited<ReturnType<typeof shop>>) => e.rows("SELECT award_period_key AS p FROM milestone_bonus_awards").map((r) => r.p);
  const addBonus = async (e: Awaited<ReturnType<typeof shop>>, body: J) => {
    const res = await e.call(`/v1/programs/${e.prg}/bonuses`, { headers: e.owner, body: { name: "Two sales", metric: "conversions_count", thresholdValue: 2, bonusAmountMinor: 5_000, ...body } });
    expect(res.status).toBe(201);
  };
  const monthsAgo = (n: number, day: number) => {
    const d = new Date();
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - n, day, 12);
  };

  it("count for the month of the sale, once, and not for a later one", async () => {
    const e = await shop({ commissionReview: "all" });
    await addBonus(e, { windowType: "calendar_month" });
    const a = await e.pay("o_1", { timestampMs: monthsAgo(2, 5), customerExternalId: "a" });
    const b = await e.pay("o_2", { timestampMs: monthsAgo(2, 6), customerExternalId: "b" });
    // One sale each in the month after: neither month may borrow from the other.
    const c = await e.pay("o_3", { timestampMs: monthsAgo(1, 5), customerExternalId: "c" });
    await e.review(a.conversion.id);
    await e.review(c.conversion.id);
    expect(bonusOf(e)).toEqual([]);
    await e.review(b.conversion.id);
    expect(bonusOf(e)).toEqual([5_000]);
    expect(periods(e)).toEqual([new Date(monthsAgo(2, 5)).toISOString().slice(0, 7)]);
    expect(await e.balance()).toEqual({ pending: 35_000, payable: 0 });
  });

  it("count in the partner's first days when they were made in them", async () => {
    const e = await shop({ commissionReview: "all" });
    await addBonus(e, { windowType: "first_n_days", windowDays: 30 });
    const start = Date.now() - 60 * DAY;
    e.sq.exec(`UPDATE affiliates SET approved_at = ${start}, created_at = ${start}`);
    const inside = [await e.pay("o_1", { timestampMs: start + 5 * DAY, customerExternalId: "a" }), await e.pay("o_2", { timestampMs: start + 6 * DAY, customerExternalId: "b" })];
    const outside = await e.pay("o_3", { timestampMs: start + 50 * DAY, customerExternalId: "c" });
    await e.review(outside.conversion.id);
    await e.review(inside[0]!.conversion.id);
    expect(bonusOf(e)).toEqual([]);
    await e.review(inside[1]!.conversion.id);
    expect(bonusOf(e)).toEqual([5_000]);
  });
});
