import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { OpenFiliateService, describeAcceptedPayoutMethods, executeUsdcPayoutItem } from "../packages/api-engine/src/index.js";
import { buildClawbackLines, evaluateConversionFraud } from "../packages/core/src/index.js";
import { ledgerIntent, postLedgerIntent, recordLedgerIntent, resumeLedgerIntents } from "../packages/db/src/index.js";
import { createSingleTenantPorts } from "../apps/self-host/src/index.js";
import "./helpers/offline-rates.js";
import { boot, gate, stagger, tick, type J } from "./helpers/overlap-engine.js";

/** Security review, round 4 (2026-12-29): money that was paid, kept or lost when it should not have been. */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  gate.fail = null;
  vi.restoreAllMocks();
});

const DAY = 86_400_000;
const locales = path.resolve(import.meta.dirname, "../packages/web-app/src/locales");

async function shop(program: J = {}) {
  const e = await boot();
  const prg = await e.mkProgram("Shop", { holdWindowDays: 0, ...program });
  const ann = await e.partner(prg, "ann");
  const currency = (program.currency as string) ?? "USD";
  await e.call(`/v1/programs/${prg}/commission-rules`, { headers: e.owner, body: { scopeType: "program_default", calcType: "percentage", initialRateBps: 1000 } });
  const key = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "k" })}` };
  const order = async (id: string, extra: J = {}) => {
    const r = await e.call("/v1/conversions", {
      headers: key,
      body: { programId: prg, externalOrderId: id, customerExternalId: `c_${id}`, amountMinor: 100_000, currency, referralHandle: "ann", eventKind: "one_time", ...extra },
    });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.conversion as J;
  };
  const mature = () => e.call(`/v1/programs/${prg}/mature`, { headers: e.owner, body: { asOfMs: Date.now() + 40 * DAY } });
  const refund = (cv: string, body: J = { fullRefund: true, reason: "returned" }, headers: J = {}) => e.call(`/v1/conversions/${cv}/refund`, { headers: { ...key, ...headers }, body });
  const reinstate = (cv: string, headers: J = {}) => e.call(`/v1/conversions/${cv}/reinstate`, { headers: { ...e.owner, ...headers }, body: {} });
  const payable = async (aff = ann) => (await e.bal(prg, aff)).payableMinor;
  const pending = async (aff = ann) => (await e.bal(prg, aff)).pendingMinor;
  const service = new OpenFiliateService(e.env, createSingleTenantPorts(e.env));
  const raw = () => e.led.raw.get(`org_default:${prg}`);
  /** The hourly job, `minutes` later as far as interrupted posts are concerned. */
  const cron = async (minutes = 3) => {
    const has = e.rows("SELECT name FROM sqlite_master WHERE name = 'ledger_post_intents'").length > 0;
    if (has) e.sq.prepare("UPDATE ledger_post_intents SET created_at = created_at - ?, taken_at = MAX(0, taken_at - ?)").run(minutes * 60_000, minutes * 60_000);
    const self = await import("../apps/self-host/src/index.js");
    const jobs: Promise<unknown>[] = [];
    await self.default.scheduled({} as never, e.env, { waitUntil: (p: Promise<unknown>) => jobs.push(p) } as never);
    await Promise.all(jobs);
  };
  /** Sends a request whose Worker disappears at the moment it posts to the ledger. */
  const dieAtLedger = async (txType: string, send: () => Promise<unknown>) => {
    const obj = raw();
    const post = obj.postTransaction.bind(obj);
    let died = false;
    obj.postTransaction = (...a: any[]) => {
      if (died || a[2].txType !== txType) return post(...a);
      died = true;
      return new Promise(() => {});
    };
    void send();
    for (let i = 0; i < 4000 && !died; i++) await tick();
    expect(died).toBe(true);
    for (let i = 0; i < 20; i++) await tick();
    obj.postTransaction = post;
  };
  const journal = (key: string) => raw().ctx.__sq.prepare("SELECT COUNT(*) n FROM journal_transactions WHERE idempotency_key LIKE ?").get(key).n as number;
  return { ...e, prg, ann, key, order, mature, refund, reinstate, payable, pending, service, raw, cron, dieAtLedger, journal };
}

describe("1. milestone bonus after refunds", () => {
  const withBonus = async (program: J = {}) => {
    const e = await shop(program);
    const r = await e.call(`/v1/programs/${e.prg}/bonuses`, { headers: e.owner, body: { name: "Two sales", metric: "conversions_count", thresholdValue: 2, bonusAmountMinor: 5000 } });
    expect(r.status).toBe(201);
    const one = await e.order("o1");
    const two = await e.order("o2");
    await e.mature();
    expect(await e.payable()).toBe(25_000);
    const bonus = () => e.rows("SELECT amount_minor a, status s FROM commissions WHERE bonus_id IS NOT NULL");
    return { ...e, one, two, bonus };
  };

  it("takes a released bonus back when refunds bring the partner below its threshold", async () => {
    const e = await withBonus();
    const three = await e.order("o3");
    await e.mature();
    await e.refund(three.id);
    expect([await e.payable(), e.bonus()]).toEqual([25_000, [{ a: 5000, s: "approved" }]]);
    await stagger(3, 0, () => e.refund(e.two.id));
    await e.settle();
    expect([await e.payable(), e.bonus()]).toEqual([10_000, [{ a: 0, s: "clawed_back" }]]);
    // Another sale does not earn the same bonus a second time.
    await e.order("o4");
    await e.mature();
    expect(await e.payable()).toBe(20_000);
    expect((await e.raw().auditLedgerIntegrity()).balanced).toBe(true);
  });

  it("finishes on a retry when the ledger fails on the bonus itself", async () => {
    const e = await withBonus();
    const obj = e.raw();
    const post = obj.postTransaction.bind(obj);
    const failOn = (ref: (tx: J) => boolean) => {
      let armed = true;
      obj.postTransaction = async (...a: any[]) => {
        if (armed && ref(a[2])) { armed = false; throw new Error("ledger down"); }
        return post(...a);
      };
    };
    const refund = () => e.refund(e.two.id, { fullRefund: true, reason: "chargeback dispute" }, { "Idempotency-Key": "d1" });
    failOn((tx) => tx.idempotencyKey.startsWith("bonus_clawback:"));
    expect((await refund()).status).toBe(500);
    expect((await refund()).status).toBe(200);
    expect([await e.payable(), e.bonus()]).toEqual([10_000, [{ a: 0, s: "clawed_back" }]]);
    failOn((tx) => tx.idempotencyKey.startsWith("bonus_restored:"));
    expect((await e.reinstate(e.two.id)).status).toBe(500);
    expect((await e.reinstate(e.two.id)).status).toBe(200);
    expect([await e.payable(), e.bonus()]).toEqual([25_000, [{ a: 5000, s: "approved" }]]);
  });

  it("respects the refund policy, except for chargebacks", async () => {
    const e = await withBonus({ refundClawbackPolicy: "within_days", refundClawbackDays: 30 });
    e.sq.prepare("UPDATE conversions SET created_at = created_at - ?").run(40 * DAY);
    await e.refund(e.one.id);
    expect([await e.payable(), e.bonus()]).toEqual([25_000, [{ a: 5000, s: "approved" }]]);
    await e.refund(e.two.id, { fullRefund: true, reason: "chargeback dispute lost" });
    expect([await e.payable(), e.bonus()]).toEqual([10_000, [{ a: 0, s: "clawed_back" }]]);
  });

  it("gives it back once when the dispute is won, and again only after another clawback", async () => {
    const e = await withBonus();
    for (const n of [1, 2]) {
      await e.refund(e.two.id, { fullRefund: true, reason: "chargeback dispute opened" }, { "Idempotency-Key": `d${n}` });
      expect(await e.payable()).toBe(10_000);
      await stagger(3, 0, (i) => e.reinstate(e.two.id, i ? { "Idempotency-Key": `won${n}` } : {}));
      await e.reinstate(e.two.id);
      await e.settle();
      expect([await e.payable(), e.bonus()]).toEqual([25_000, [{ a: 5000, s: "approved" }]]);
    }
  });

  it("can be earned again after it was voided in its hold, by a won dispute or another sale", async () => {
    const e = await shop();
    const r = await e.call(`/v1/programs/${e.prg}/bonuses`, { headers: e.owner, body: { name: "Two sales", metric: "conversions_count", thresholdValue: 2, bonusAmountMinor: 5000 } });
    expect(r.status).toBe(201);
    const bonus = () => e.rows("SELECT amount_minor a, status s FROM commissions WHERE bonus_id IS NOT NULL");
    await e.order("o1");
    const two = await e.order("o2");
    expect([await e.pending(), bonus()]).toEqual([25_000, [{ a: 5000, s: "pending" }]]);
    const total = async () => (await e.pending()) + (await e.payable());
    // The hold of the bonus ends while the order is refunded: it is voided, not released.
    for (const n of [1, 2]) {
      await e.refund(two.id, { fullRefund: true, reason: "chargeback dispute opened" }, { "Idempotency-Key": `d${n}` });
      await e.mature();
      expect([n, await total(), bonus()]).toEqual([n, 10_000, [{ a: 0, s: "voided" }]]);
      await stagger(3, 0, () => e.reinstate(two.id));
      await e.settle();
      expect([n, await total(), bonus()]).toEqual([n, 25_000, [{ a: 5000, s: "pending" }]]);
    }
    await e.refund(two.id, { fullRefund: true, reason: "returned" }, { "Idempotency-Key": "r3" });
    await e.mature();
    expect([await total(), bonus()]).toEqual([10_000, [{ a: 0, s: "voided" }]]);
    await e.order("o3");
    await e.order("o4");
    expect([await total(), bonus()]).toEqual([35_000, [{ a: 5000, s: "pending" }]]);
    await e.mature();
    expect([await e.payable(), await e.pending(), bonus()]).toEqual([35_000, 0, [{ a: 5000, s: "approved" }]]);
    expect((await e.raw().auditLedgerIntegrity()).balanced).toBe(true);
  });

  it("leaves a bonus the brand took back itself alone when a dispute is won", async () => {
    const e = await withBonus();
    await e.refund(e.two.id, { fullRefund: true, reason: "chargeback dispute opened" });
    await e.reinstate(e.two.id);
    e.sq.exec("UPDATE commissions SET status = 'clawed_back' WHERE bonus_id IS NOT NULL");
    await e.refund(e.two.id, { fullRefund: true, reason: "chargeback dispute opened" });
    await e.reinstate(e.two.id);
    expect(e.bonus()).toEqual([{ a: 5000, s: "clawed_back" }]);
  });
});

describe("2. a Worker that disappears between the commission row and the ledger", () => {
  it("books the clawback of a refund on the next hourly run, once", async () => {
    const e = await shop();
    const cv = await e.order("o1");
    await e.mature();
    const send = () => e.refund(cv.id, { fullRefund: true, reason: "returned" }, { "Idempotency-Key": "r1" });
    await e.dieAtLedger("clawback", send);
    expect((await send()).status).toBe(200);
    expect(await e.payable()).toBe(10_000);
    await Promise.all([e.cron(), e.cron()]);
    await e.cron();
    expect(await e.payable()).toBe(0);
    expect(e.journal("r1:%")).toBe(1);
    expect(e.rows("SELECT * FROM ledger_post_intents")).toEqual([]);
  });

  it("does the same for a won dispute and for the release at the end of the hold", async () => {
    const e = await shop();
    const cv = await e.order("o1");
    await e.dieAtLedger("maturation", e.mature);
    expect(e.rows("SELECT status s FROM commissions")).toEqual([{ s: "approved" }]);
    await e.cron();
    expect(await e.payable()).toBe(10_000);
    await e.refund(cv.id, { fullRefund: true, reason: "chargeback dispute" });
    await e.dieAtLedger("clawback_reversal", () => e.reinstate(cv.id));
    expect(await e.payable()).toBe(0);
    await e.cron();
    expect(await e.payable()).toBe(10_000);
    expect(e.rows("SELECT * FROM ledger_post_intents")).toEqual([]);
  });
});

describe("2. posting what was left behind", () => {
  const MIN = 60_000;
  /** One commission row (approved, 100) whose change to 0 is claimed together with its ledger entry. */
  const claimed = async (createdAgoMs = 5 * MIN) => {
    const e = await shop();
    const cv = await e.order("o1");
    await e.mature();
    const com = e.rows("SELECT * FROM commissions WHERE conversion_id = ?", cv.id)[0];
    const intent = {
      ...ledgerIntent({
        orgId: "org_default", programId: e.prg, envMode: "live", atMs: Date.now(),
        transactions: [{ txId: "jtx_t", idempotencyKey: "test:claw", txType: "clawback", currency: "USD", referenceType: "commission", referenceId: com.id, memo: "t", lines: buildClawbackLines(e.ann, 10_000) }],
      }),
      createdAtMs: Date.now() - createdAgoMs,
    };
    const claim = () =>
      e.db.batch([e.db.prepare("UPDATE commissions SET amount_minor = 0, status = 'clawed_back' WHERE id = ? AND amount_minor = 10000").bind(com.id), recordLedgerIntent(e.db, intent)]);
    const back = () => [e.db.prepare("UPDATE commissions SET amount_minor = 10000, status = 'approved' WHERE id = ? AND amount_minor = 0").bind(com.id)];
    const ledger = e.service.getLedgerDO("org_default", e.prg, "live");
    const resume = (now = Date.now()) => resumeLedgerIntents(e.db, () => ledger, now);
    const intents = () => e.rows("SELECT * FROM ledger_post_intents").length;
    const amount = () => e.rows("SELECT amount_minor a FROM commissions WHERE id = ?", com.id)[0].a;
    await claim();
    return { ...e, intent, claim, back, ledger, resume, intents, amount };
  };

  it("records an entry only when the row really moved", async () => {
    const e = await claimed();
    e.sq.exec("DELETE FROM ledger_post_intents");
    await e.claim();
    expect(e.intents()).toBe(0);
  });

  it("posts once when two runs overlap, and once when the ledger already has the entry", async () => {
    const e = await claimed();
    const runs = await Promise.all([e.resume(), e.resume(), e.resume()]);
    expect(runs.map((r) => r.posted).sort()).toEqual([0, 0, 1]);
    expect([await e.payable(), e.journal("test:claw"), e.intents()]).toEqual([0, 1, 0]);
    // The entry landed and only the answer was lost.
    e.sq.exec("UPDATE commissions SET amount_minor = 10000");
    await e.claim();
    expect(await e.resume()).toMatchObject({ posted: 1, failed: 0 });
    expect([await e.payable(), e.journal("test:claw"), e.intents()]).toEqual([0, 1, 0]);
  });

  it("leaves a request that is still at work alone", async () => {
    const e = await claimed(30_000);
    expect(await e.resume()).toMatchObject({ posted: 0, failed: 0 });
    expect([await e.payable(), e.intents()]).toEqual([10_000, 1]);
  });

  it("never posts for a row that was given back, and a row is not given back once the hourly run has it", async () => {
    const down = { postTransaction: async () => Promise.reject(new Error("ledger down")) };
    const first = await claimed();
    await expect(postLedgerIntent(first.db, down, first.intent, first.back)).rejects.toThrow("ledger down");
    expect([first.amount(), first.intents()]).toEqual([10_000, 0]);
    expect(await first.resume()).toMatchObject({ posted: 0 });
    expect(await first.payable()).toBe(10_000);

    const second = await claimed();
    // The hourly run takes the entry while the request is failing, and is itself still posting.
    let finish!: () => void;
    const slow = { ...second.ledger, flushOutboxToD1: async () => {}, postTransaction: async (...a: any[]) => { await new Promise<void>((r) => (finish = r)); return (second.ledger.postTransaction as any)(...a); } };
    const run = resumeLedgerIntents(second.db, () => slow as never, Date.now());
    for (let i = 0; i < 200 && !finish; i++) await tick();
    await expect(postLedgerIntent(second.db, down, second.intent, second.back)).rejects.toThrow("ledger down");
    finish();
    expect(await run).toMatchObject({ posted: 1 });
    expect([second.amount(), await second.payable(), second.intents()]).toEqual([0, 0, 0]);
  });

  it("raises the alert for an entry that could not be posted for a day", async () => {
    const e = await claimed(26 * 60 * MIN);
    const post = e.raw().postTransaction;
    e.raw().postTransaction = async () => Promise.reject(new Error("ledger down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await e.cron(0);
    const alert = errors.mock.calls.map((c) => String(c[0])).find((l) => l.includes("ledger_intents_stuck"));
    expect(JSON.parse(alert!)).toMatchObject({ message: "ops_alert", stale: 1, oldestAgeHours: 26 });
    expect(e.intents()).toBe(1);
    e.raw().postTransaction = post;
    await e.cron(11);
    expect([await e.payable(), e.intents()]).toEqual([0, 0]);
  });
});

describe("3. USDC and programs in another currency", () => {
  const wallet = "0x71C7656EC7ab88b098defB751B7401B5f6d8976F";
  it("never sends USDC for a balance that isn't in dollars", async () => {
    const calls: string[] = [];
    const pay = (currency: string, apiKey: string | null) =>
      executeUsdcPayoutItem({
        apiKey, apiBase: "https://treasury.example", batchId: "pbt_1", walletAddress: wallet,
        item: { payoutItemId: "pit_1", affiliateId: "aff_1", amountMinor: 10_000, currency, payoutRail: "crypto_usdc" },
        fetchImpl: async (url) => {
          calls.push(String(url));
          return new Response(JSON.stringify({ txHash: "0xabc" }), { status: 201 });
        },
      });
    for (const apiKey of ["key", null]) {
      const res = await pay("EUR", apiKey);
      expect(res.status).toBe("failed_unlocked");
      expect(res.failureReason).toContain("USD balances");
    }
    expect(calls).toEqual([]);
    expect((await pay("USD", "key")).status).toBe("settled");
  });

  it("refuses the USDC payout file and doesn't offer USDC to partners", async () => {
    const e = await shop({ currency: "EUR" });
    const usd = await e.mkProgram("Dollar");
    expect(await describeAcceptedPayoutMethods(e.db, "org_default", e.prg, "manual_export")).not.toContain("crypto_usdc");
    expect(await describeAcceptedPayoutMethods(e.db, "org_default", usd, "manual_export")).toContain("crypto_usdc");
    e.insert("payout_batches", { id: "pbt_eur", org_id: "org_default", program_id: e.prg, currency: "EUR", status: "processing", execution_mode: "manual_export", created_at: 1 });
    e.insert("payout_items", { id: "pit_eur", org_id: "org_default", batch_id: "pbt_eur", affiliate_id: e.ann, currency: "EUR", amount_minor: 5000, payout_rail: "crypto_usdc", status: "locked", created_at: 1 });
    const usdc = await e.call("/v1/payout-batches/pbt_eur/export.csv?format=usdc", { headers: e.owner });
    expect([usdc.status, usdc.json.error?.code]).toEqual([409, "usdc_requires_usd"]);
    expect((await e.call("/v1/payout-batches/pbt_eur/export.csv?format=generic", { headers: e.owner })).status).toBe(200);
  });
});

it("4. reinstating an order does not revive a commission that moved to another partner", async () => {
  const e = await shop({ holdWindowDays: 30 });
  const pat = await e.partner(e.prg, "pat");
  const bob = await e.partner(e.prg, "bob");
  e.sq.prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ?").run(pat, e.ann);
  e.sq.exec("UPDATE programs SET mlm_enabled = 1, mlm_tier2_rate_bps = 500, mlm_tier2_mode = 'revenue_bps'");
  const cv = await e.order("o1");
  const cus = e.rows("SELECT id FROM customers")[0].id;
  expect(await e.pending(pat)).toBe(5000);
  const moved = await e.call(`/v1/customers/${cus}/assign`, { method: "PATCH", headers: e.owner, body: { affiliateId: bob, transferPendingCommissions: true } });
  expect(moved.status).toBe(200);
  await e.refund(cv.id, { fullRefund: true, reason: "chargeback dispute" });
  await e.reinstate(cv.id);
  expect([await e.pending(e.ann), await e.pending(bob), await e.pending(pat)]).toEqual([0, 10_000, 0]);
});

describe("moving a customer with their pending commissions to another partner", () => {
  /** Ann (recruited by Pat) made the sale; the customer moves to Bob (recruited by Sue). */
  const withParents = async () => {
    const e = await shop({ holdWindowDays: 30 });
    const [pat, bob, sue] = [await e.partner(e.prg, "pat"), await e.partner(e.prg, "bob"), await e.partner(e.prg, "sue")];
    e.sq.prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ?").run(pat, e.ann);
    e.sq.prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ?").run(sue, bob);
    e.sq.exec("UPDATE programs SET mlm_enabled = 1, mlm_tier2_rate_bps = 500, mlm_tier2_mode = 'revenue_bps'");
    const cv = await e.order("o1");
    const cus = e.rows("SELECT id FROM customers")[0].id;
    const move = () => e.call(`/v1/customers/${cus}/assign`, { method: "PATCH", headers: e.owner, body: { affiliateId: bob, transferPendingCommissions: true } });
    const balances = async () => [await e.pending(e.ann), await e.pending(pat), await e.pending(bob), await e.pending(sue)];
    expect(await balances()).toEqual([10_000, 5000, 0, 0]);
    return { ...e, cv, move, balances };
  };
  const MOVED = [0, 0, 10_000, 5000];

  it("is finished by the hourly run when the Worker disappears halfway", async () => {
    for (const step of ["pending_adjustment", "accrual"]) {
      const e = await withParents();
      await e.dieAtLedger(step, e.move);
      await e.move();
      await e.cron();
      expect([step, await e.balances()]).toEqual([step, MOVED]);
      expect(e.rows("SELECT * FROM ledger_post_intents")).toEqual([]);
    }
  });

  it("stands when the ledger is down in the middle, and is booked within the hour", async () => {
    const e = await withParents();
    const obj = e.raw();
    const post = obj.postTransaction.bind(obj);
    let n = 0;
    obj.postTransaction = (...a: any[]) => (++n === 2 ? Promise.reject(new Error("ledger down")) : post(...a));
    expect((await e.move()).status).toBe(200);
    obj.postTransaction = post;
    await e.cron();
    await e.cron();
    expect(await e.balances()).toEqual(MOVED);
    // Released later, it pays the new partners only.
    await e.mature();
    expect([await e.payable(), await e.balances()]).toEqual([0, [0, 0, 0, 0]]);
  });

  it("agrees with the ledger when a refund lands at the same moment", async () => {
    for (const gap of [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60]) {
      for (const refundFirst of [true, false]) {
        const e = await withParents();
        const refund = () => e.refund(e.cv.id, { refundAmountMinor: 50_000, reason: "half back" }, { "Idempotency-Key": "half" });
        const order = refundFirst ? [refund, e.move] : [e.move, refund];
        const answers = await stagger(2, gap, (i: number) => order[i]!());
        const at = [gap, refundFirst];
        // The refund can reach the ledger before the moved money does. It is refused then, and sent again.
        const refunded = answers[refundFirst ? 0 : 1]!;
        if (refunded.status === 409) expect([...at, (await refund()).status]).toEqual([...at, 200]);
        else expect([...at, refunded.status]).toEqual([...at, 200]);
        expect([...at, answers[refundFirst ? 1 : 0]!.status]).toEqual([...at, 200]);
        await e.cron();
        const rows = ["ann", "pat", "bob", "sue"].map((h) => e.rows("SELECT COALESCE(SUM(c.amount_minor), 0) n FROM commissions c JOIN affiliates a ON a.id = c.affiliate_id WHERE a.referral_handle = ? AND c.status = 'pending'", h)[0].n);
        expect([...at, ...(await e.balances())]).toEqual([...at, ...rows]);
        expect([...at, ...rows]).toEqual([...at, 0, 0, 5000, 2500]);
      }
    }
  }, 60_000);
});

it("5. a second full refund without a key, after a reinstatement, reaches the ledger", async () => {
  const e = await shop();
  const cv = await e.order("o1");
  await e.mature();
  for (let i = 0; i < 2; i++) {
    await stagger(2, 0, () => e.refund(cv.id));
    expect(await e.payable()).toBe(0);
    await e.reinstate(cv.id);
    expect(await e.payable()).toBe(10_000);
  }
  // A refund the ledger refused is given back unchanged, so repeating it books it once.
  const obj = e.raw();
  const post = obj.postTransaction.bind(obj);
  obj.postTransaction = async (...a: any[]) => {
    const r = await post(...a);
    obj.postTransaction = post;
    void r;
    throw new Error("connection lost after the entry was written");
  };
  expect((await e.refund(cv.id)).status).toBe(500);
  expect((await e.refund(cv.id)).status).toBe(200);
  expect(await e.payable()).toBe(0);
});

describe("7. a purchase by the partner above", () => {
  const twoTier = async (enabled: boolean) => {
    const e = await shop();
    const pat = await e.partner(e.prg, "pat");
    e.sq.prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ?").run(pat, e.ann);
    if (enabled) e.sq.exec("UPDATE programs SET mlm_enabled = 1, mlm_tier2_rate_bps = 500, mlm_tier2_mode = 'revenue_bps'");
    return { ...e, pat };
  };
  it("waits for review when it would pay the buyer's own second-level commission", async () => {
    const e = await twoTier(true);
    expect((await e.order("o1", { buyerEmail: "someone@elsewhere.io" })).status).toBe("pending");
    const cv = await e.order("o2", { buyerEmail: "PAT@mail-pat.io" });
    expect(cv.status).toBe("flagged_hold");
    const flags = e.rows("SELECT rule_code r, evidence_json j FROM fraud_flags WHERE conversion_id = ?", cv.id);
    expect(flags.map((f) => f.r)).toEqual(["self_referral_email"]);
    expect(JSON.parse(flags[0].j).parentAffiliateId).toBe(e.pat);
  });
  it("goes through when the parent earns nothing from it", async () => {
    const off = await twoTier(false);
    expect((await off.order("o1", { buyerEmail: "pat@mail-pat.io" })).status).toBe("pending");
    const banned = await twoTier(true);
    banned.sq.prepare("UPDATE affiliates SET status = 'paused' WHERE id = ?").run(banned.pat);
    expect((await banned.order("o1", { buyerEmail: "pat@mail-pat.io" })).status).toBe("pending");
  });
});

describe("8. a partial Stripe dispute and a partial refund of the same charge", () => {
  const stripeShop = async () => {
    const e = await shop();
    const cv = await e.order("ch_1");
    await e.mature();
    const event = (kind: "refund" | "dispute", id: string, amount: number, extra: J = {}) =>
      e.service.ingestBillingEvent(e.db, { orgId: "org_default", envMode: "live" } as never, e.prg, {
        kind: "refund_or_dispute", provider: "stripe", envMode: "live", externalEventId: id, externalOrderId: "ch_1", refundAmountMinor: amount, refundCurrency: "USD",
        isCumulativeRefund: kind === "refund", isDispute: kind === "dispute", fullRefund: false, reason: kind === "refund" ? "stripe_charge_refunded" : "stripe_dispute", timestampMs: Date.now(), ...extra,
      } as never);
    const won = (id: string) =>
      e.service.ingestBillingEvent(e.db, { orgId: "org_default", envMode: "live" } as never, e.prg, {
        kind: "dispute_won", provider: "stripe", envMode: "live", externalEventId: id, externalOrderId: "ch_1", reason: "stripe_dispute_won", timestampMs: Date.now(),
      } as never);
    const refunded = () => e.rows("SELECT refunded_amount_minor r FROM conversions")[0].r;
    return { ...e, cv, event, won, refunded };
  };

  it("adds them together, and a won dispute gives back only the disputed part", async () => {
    const e = await stripeShop();
    await e.event("dispute", "evt_d", 50_000);
    await e.event("refund", "evt_r1", 20_000);
    expect([e.refunded(), await e.payable()]).toEqual([70_000, 3000]);
    await e.event("refund", "evt_r2", 50_000); // Stripe's total so far, not another 50,000
    expect([e.refunded(), await e.payable()]).toEqual([100_000, 0]);
    await e.won("evt_w");
    expect([e.refunded(), await e.payable()]).toEqual([50_000, 5000]);
    await e.event("refund", "evt_r3", 60_000);
    expect([e.refunded(), await e.payable()]).toEqual([60_000, 4000]);
  });

  it("counts the refund once in the other order, and never more than the order", async () => {
    const e = await stripeShop();
    await e.event("refund", "evt_r1", 50_000);
    await e.event("dispute", "evt_d", 30_000);
    await e.event("refund", "evt_r1b", 50_000);
    expect([e.refunded(), await e.payable()]).toEqual([80_000, 2000]);
    await e.event("refund", "evt_r2", 90_000);
    expect([e.refunded(), await e.payable()]).toEqual([100_000, 0]);
  });

  it("does so for events that arrived before the sale", async () => {
    const e = await stripeShop();
    for (const [id, amount, dispute] of [["evt_a", 50_000, 1], ["evt_b", 50_000, 0]] as const)
      e.insert("pending_webhook_refunds", {
        id, org_id: "org_default", program_id: e.prg, env_mode: "live", external_event_id: id, external_order_id: "ch_2", refund_amount_minor: amount, currency: "USD",
        is_cumulative_refund: dispute ? 0 : 1, is_dispute: dispute, reason: dispute ? "stripe_dispute" : "stripe_charge_refunded", created_at: Date.now() + (dispute ? 0 : 1), expires_at: Date.now() + DAY,
      });
    const cv = await e.order("ch_2");
    expect(e.rows("SELECT refunded_amount_minor r FROM conversions WHERE id = ?", cv.id)).toEqual([{ r: 100_000 }]);
  });
});

it("9. a buyer's card fingerprint is accepted and ignored", async () => {
  const e = await shop();
  expect((await e.order("o1", { buyerCardFingerprint: "fp_1", buyerEmail: "buyer@shop.io" })).status).toBe("pending");
  const res = evaluateConversionFraud({
    buyerEmail: "buyer@shop.io", affiliateEmail: "ann@mail-ann.io", affiliateNormalizedEmail: "ann@mail-ann.io",
    ...({ buyerCardFingerprint: "fp_1", affiliateKnownCardFingerprints: ["fp_1"] } as object),
  });
  expect(res.signals).toEqual([]);
  for (const l of ["en", "zh-CN", "zh-TW", "ja", "ko", "es", "fr", "de", "pt-BR", "ar"]) {
    expect(readFileSync(path.join(locales, `${l}.json`), "utf8"), l).not.toContain("self_referral_card_fingerprint");
  }
});

describe("12. leaving while owing money", () => {
  let e: Awaited<ReturnType<typeof shop>>;
  const left = () => {
    const d = e.rows("SELECT payload_json p FROM webhook_deliveries WHERE event_type = 'affiliate.left'")[0];
    return d ? JSON.parse(d.p).data : null;
  };
  beforeEach(async () => {
    e = await shop();
    e.insert("webhook_endpoints", { id: "whe_1", org_id: "org_default", env_mode: "live", url: "https://hooks.brand.co/x", signing_secret_enc: "whsec_test_secret_123456", subscribed_events_json: '["*"]', status: "active", created_at: 1 });
    await e.order("o1");
    await e.mature();
    e.sq.exec("UPDATE affiliate_balances_projection SET payable_minor = -5000");
  });
  for (const mode of ["leave", "erase"] as const) {
    it(`still works, and tells the brand what was not recovered (${mode})`, async () => {
      const r = await e.call(`/portal/api/account/${mode}`, { headers: await e.portal(e.ann, e.prg), body: { confirmEmail: "ann@mail-ann.io" } });
      expect(r.status, JSON.stringify(r.json)).toBe(200);
      await e.settle();
      const audit = e.rows("SELECT * FROM audit_logs WHERE action IN ('affiliate.self_erased', 'affiliate.left_program')")[0];
      expect(JSON.stringify(audit)).toContain('unrecoveredMinor\\":5000');
      expect(left()).toMatchObject({ unrecoveredMinor: 5000, currency: "USD" });
    });
  }
  it("is on record when the brand erases the partner", async () => {
    expect((await e.call(`/v1/affiliates/${e.ann}/gdpr-erase`, { headers: e.owner, body: {} })).status).toBe(200);
    expect(JSON.stringify(e.rows("SELECT * FROM audit_logs WHERE target_id = ?", e.ann))).toContain('unrecoveredMinor\\":5000');
  });
});
