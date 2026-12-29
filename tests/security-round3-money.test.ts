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

import { boot, gate, stagger, tick, type J } from "./helpers/overlap-engine.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  gate.fail = null;
});

const DAY = 86_400_000;

async function shop(opts: { program?: J; rule?: J } = {}) {
  const e = await boot();
  const prg = await e.mkProgram("Shop", opts.program ?? {});
  const ann = await e.partner(prg, "ann");
  const rule = await e.call(`/v1/programs/${prg}/commission-rules`, {
    headers: e.owner,
    body: opts.rule ? { scopeType: "affiliate", scopeTargetId: ann, ...opts.rule } : { scopeType: "program_default", calcType: "percentage", initialRateBps: 1000 },
  });
  expect(rule.status).toBe(201);
  const key = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "k" })}` };
  const order = (id: string, amountMinor: number, customer: string, extra: J = {}) =>
    e.call("/v1/conversions", {
      headers: key,
      body: { programId: prg, externalOrderId: id, customerExternalId: customer, amountMinor, currency: "USD", referralHandle: "ann", eventKind: "one_time", ...extra },
    });
  const mature = () => e.call(`/v1/programs/${prg}/mature`, { headers: e.owner, body: { asOfMs: Date.now() + 40 * DAY } });
  return { ...e, prg, ann, key, order, mature };
}

describe("orders, refunds and moves that overlap", () => {
  it("pays a first-order commission once when one customer places several orders at the same moment", async () => {
    const e = await shop({ rule: { calcType: "percentage", initialRateBps: 5000, recurrenceMode: "one_time" } });
    await e.order("signup", 0, "c1", { eventKind: "lead" });
    const res = await stagger(5, 0, (i) => e.order(`o${i}`, 6000, "c1"));
    await e.settle();
    expect(res.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(e.rows("SELECT amount_minor FROM commissions WHERE amount_minor > 0").map((r) => r.amount_minor)).toEqual([3000]);
    expect(e.rows("SELECT paid_invoice_count n, total_commission_minor c, total_net_revenue_minor r FROM customers")).toEqual([{ n: 5, c: 3000, r: 30000 }]);
    expect((await e.bal(e.prg, e.ann)).pendingMinor).toBe(3000);
  });

  it("keeps a per-customer cap when the orders arrive together", async () => {
    const e = await shop({
      rule: { calcType: "percentage", initialRateBps: 5000, renewalRateBps: 5000, recurrenceMode: "recurring_lifetime", maxCommissionPerCustomerMinor: 5000 },
    });
    await e.order("signup", 0, "c1", { eventKind: "lead" });
    await stagger(5, 0, (i) => e.order(`o${i}`, 6000, "c1"));
    await e.settle();
    expect((await e.bal(e.prg, e.ann)).pendingMinor).toBe(5000);
  });

  it("takes one refund off once when the same request is sent several times at once", async () => {
    const e = await shop();
    await e.order("o1", 100_000, "c1");
    const cv = e.rows("SELECT id FROM conversions")[0].id;
    await stagger(4, 0, () =>
      e.call(`/v1/conversions/${cv}/refund`, { headers: { ...e.key, "Idempotency-Key": "refund-1" }, body: { refundAmountMinor: 20_000, reason: "one item returned" } }),
    );
    await e.settle();
    expect(e.rows("SELECT refunded_amount_minor r FROM conversions")).toEqual([{ r: 20_000 }]);
    expect(e.rows("SELECT amount_minor a, status s FROM commissions")).toEqual([{ a: 8000, s: "pending" }]);
    expect((await e.bal(e.prg, e.ann)).pendingMinor).toBe(8000);
  });

  it("restores a commission once after a won dispute, whoever asks, and again after a second dispute", async () => {
    const e = await shop({ program: { holdWindowDays: 0 } });
    await e.order("o1", 100_000, "c1");
    await e.mature();
    const cv = e.rows("SELECT id FROM conversions")[0].id;
    const payable = async () => (await e.bal(e.prg, e.ann)).payableMinor;
    const dispute = (key: string) =>
      e.call(`/v1/conversions/${cv}/refund`, { headers: { ...e.key, "Idempotency-Key": key }, body: { fullRefund: true, reason: "chargeback dispute opened" } });
    const reinstate = (headers: J) => e.call(`/v1/conversions/${cv}/reinstate`, { headers, body: {} });
    expect(await payable()).toBe(10_000);
    await dispute("dispute-1");
    expect(await payable()).toBe(0);
    const customer = () => e.rows("SELECT paid_invoice_count n, total_net_revenue_minor r, total_commission_minor c FROM customers")[0];
    await stagger(3, 0, (i) => reinstate(i === 0 ? { ...e.key, "Idempotency-Key": "won-1" } : e.owner));
    await e.settle();
    expect(await payable()).toBe(10_000);
    expect(customer()).toEqual({ n: 1, r: 100_000, c: 10_000 });
    expect(e.rows("SELECT status s, refunded_amount_minor r FROM conversions")).toEqual([{ s: "approved", r: 0 }]);
    await reinstate(e.owner);
    expect(await payable()).toBe(10_000);
    await dispute("dispute-2");
    await reinstate(e.owner);
    await e.settle();
    expect(await payable()).toBe(10_000);
  });

  it("moves a customer's pending commissions once, and books the new parent's share once", async () => {
    const e = await shop();
    const parent = await e.partner(e.prg, "pat");
    const bob = await e.partner(e.prg, "bob");
    e.sq.prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ?").run(parent, bob);
    e.sq.prepare("UPDATE programs SET mlm_enabled = 1, mlm_tier2_rate_bps = 500, mlm_tier2_mode = 'revenue_bps'").run();
    await e.order("o1", 100_000, "c1");
    await e.order("o2", 100_000, "c2");
    const cus = e.rows("SELECT id FROM customers WHERE external_id = 'c1'")[0].id;
    await stagger(2, 0, () =>
      e.call(`/v1/customers/${cus}/assign`, { method: "PATCH", headers: e.owner, body: { affiliateId: bob, transferPendingCommissions: true } }),
    );
    await e.settle();
    const pending = async () => Promise.all([e.ann, bob, parent].map(async (a) => (await e.bal(e.prg, a)).pendingMinor));
    expect(await pending()).toEqual([10_000, 10_000, 5000]);
    await e.mature();
    expect(await pending()).toEqual([0, 0, 0]);
    const payable = await Promise.all([e.ann, bob, parent].map(async (a) => (await e.bal(e.prg, a)).payableMinor));
    expect(payable).toEqual([10_000, 10_000, 5000]);
  });
});

describe("a payout update that was cut off half-way", () => {
  for (const [what, path, tx] of [
    ["bounced", "fail-unlock", "payout_unlock"],
    ["paid", "settle", "payout_settle"],
  ] as const) {
    it(`finishes in the ledger when it is repeated (${what})`, async () => {
      const e = await shop({ program: { holdWindowDays: 0 } });
      await e.order("o1", 500_000, "c1");
      await e.mature();
      e.insert("affiliate_tax_profiles", {
        affiliate_id: e.ann, org_id: "org_default", program_id: e.prg, legal_name: "Ann", entity_type: "individual", country_code: "DE",
        tax_form_type: "W8BEN", status: "verified", verified_at: Date.now(), expires_at: Date.now() + 1e10,
      });
      await e.call("/v1/payout-batches", { headers: { ...e.owner, "Idempotency-Key": "b1" }, body: { programId: e.prg } });
      const item = e.rows("SELECT id FROM payout_items")[0];
      expect((await e.bal(e.prg, e.ann)).lockedMinor).toBe(50_000);
      const raw = e.led.raw.get(`org_default:${e.prg}`);
      const post = raw.postTransaction.bind(raw);
      let died = false;
      raw.postTransaction = (...a: any[]) => {
        if (died || a[2].txType !== tx) return post(...a);
        died = true;
        return new Promise(() => {}); // the worker is gone: this call never comes back
      };
      const send = () =>
        e.call(`/v1/payout-items/${item.id}/${path}`, { headers: e.owner, body: { confirmNotPaid: true, reason: "IBAN closed", externalTransferId: "tr_1" } });
      void send();
      for (let i = 0; i < 2000 && !died; i++) await tick();
      expect(died).toBe(true);
      for (let i = 0; i < 2; i++) expect((await send()).status).toBe(200);
      const bal = await e.bal(e.prg, e.ann);
      expect([bal.lockedMinor, bal.payableMinor]).toEqual(what === "paid" ? [0, 0] : [0, 50_000]);
      expect(e.rows("SELECT status s FROM commissions")).toEqual([{ s: what === "paid" ? "paid" : "approved" }]);
    });
  }
});
