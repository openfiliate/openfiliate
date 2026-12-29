/**
 * Commission rules that change over time or have limits: a different rate after some months, a minimum
 * customer spend, and the most one partner can earn. The calculation, the API and real sales, including
 * sales that arrive together.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import {
  calculateCommissions,
  calculateMultiItemCommissions,
  commissionMonthsToDays,
  commissionTermsOf,
  describeCommissionTerms,
  describeInviteOffer,
  signPayloadToken,
  toCommissionRule,
  type CommissionCalcInput,
  type CommissionRuleRecord,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

const rule = (over: Partial<CommissionRuleRecord> = {}): CommissionRuleRecord => ({
  id: "rul_1",
  scopeType: "program_default",
  scopeTargetId: null,
  priority: 100,
  calcType: "percentage",
  initialRateBps: 2000,
  renewalRateBps: null,
  flatAmountMinor: 0,
  recurrenceMode: "recurring_lifetime",
  maxRecurringPayments: null,
  maxRecurringDays: null,
  maxCommissionPerCustomerMinor: null,
  active: true,
  ...over,
});
const input = (r: Partial<CommissionRuleRecord>, over: Partial<CommissionCalcInput> = {}): CommissionCalcInput => ({
  netBasisAmountMinor: 10_000,
  currency: "USD",
  eventKind: "initial",
  affiliateId: "aff_a",
  affiliateGroupId: null,
  parentAffiliateId: null,
  parentAffiliateActive: false,
  shareBps: 10_000,
  couponCommissionOverrideBps: null,
  priorPaidInvoiceCount: 0,
  priorCustomerCommissionMinor: 0,
  firstPaidAtMs: null,
  nowMs: NOW,
  rules: [rule(r)],
  mlm: { enabled: false, tier2Mode: null, tier2RateBps: 0 },
  ...over,
});
const tier1 = (i: CommissionCalcInput) => calculateCommissions(i).lines.filter((l) => l.tier === 1).reduce((s, l) => s + l.amountMinor, 0);

describe("a different rate after some months", () => {
  const stepped = { laterRateBps: 500, laterRateAfterDays: commissionMonthsToDays(12) };
  const at = (days: number, r: Partial<CommissionRuleRecord> = {}, over: Partial<CommissionCalcInput> = {}) =>
    tier1(input({ ...stepped, ...r }, { eventKind: "renewal", priorPaidInvoiceCount: 5, firstPaidAtMs: NOW - days * DAY, ...over }));

  it("pays the first 12 monthly payments at the first rate and later ones at the new rate", () => {
    expect(tier1(input(stepped))).toBe(2000);
    expect(at(11 * 30.44)).toBe(2000);
    expect(at(12 * 30.44)).toBe(500);
  });
  it("replaces the renewal rate too, and works for percentage + fixed", () => {
    expect(at(100, { renewalRateBps: 1000 })).toBe(1000);
    expect(at(400, { renewalRateBps: 1000 })).toBe(500);
    expect(at(400, { calcType: "hybrid", flatAmountMinor: 900 })).toBe(500);
  });
  it("can go to zero, and a code's own rate doesn't outlast it", () => {
    expect(at(400, { laterRateBps: 0 })).toBe(0);
    expect(at(400, {}, { couponCommissionOverrideBps: 3000 })).toBe(500);
    expect(at(100, {}, { couponCommissionOverrideBps: 3000 })).toBe(3000);
  });
});

describe("a minimum customer spend", () => {
  const min = { minCustomerRevenueMinor: 25_000 };
  it("starts with the payment that reaches it", () => {
    const pay = (n: number, earned = 0) =>
      calculateCommissions(input(min, { eventKind: n ? "renewal" : "initial", priorPaidInvoiceCount: n, priorCustomerRevenueMinor: n * 10_000, priorCustomerCommissionMinor: earned }));
    expect(pay(0)).toMatchObject({ lines: [], capReason: "min_customer_revenue_not_reached" });
    expect(pay(1).lines).toEqual([]);
    expect(pay(2).lines[0]!.amountMinor).toBe(2000);
    expect(pay(3, 2000).lines[0]!.amountMinor).toBe(2000);
  });
  it("treats that payment as the first one: first-payment rules pay it, once", () => {
    const once = { ...min, recurrenceMode: "one_time" as const };
    expect(tier1(input(once, { eventKind: "renewal", priorPaidInvoiceCount: 2, priorCustomerRevenueMinor: 20_000 }))).toBe(2000);
    expect(tier1(input(once, { eventKind: "renewal", priorPaidInvoiceCount: 3, priorCustomerRevenueMinor: 30_000, priorCustomerCommissionMinor: 2000 }))).toBe(0);
    // A partial refund brought the customer back under the minimum: the next payment doesn't pay the bounty again.
    expect(tier1(input(once, { eventKind: "renewal", priorPaidInvoiceCount: 3, priorCustomerRevenueMinor: 24_000, priorCustomerCommissionMinor: 1800 }))).toBe(0);
    expect(tier1(input({ ...min, renewalRateBps: 500 }, { eventKind: "renewal", priorPaidInvoiceCount: 2, priorCustomerRevenueMinor: 20_000 }))).toBe(2000);
  });
  it("measures an order with several products as one, and pays no sign-up bounty before it", () => {
    const { netBasisAmountMinor: _n, ...order } = input({ ...min, recurrenceMode: "one_time" }, { priorPaidInvoiceCount: 1, priorCustomerRevenueMinor: 5_000 });
    const items = [
      { skuCode: "a", netBasisAmountMinor: 10_000 },
      { skuCode: "b", netBasisAmountMinor: 10_000 },
    ];
    expect(calculateMultiItemCommissions(order, items).lines[0]!.amountMinor).toBe(4000);
    expect(calculateMultiItemCommissions({ ...order, priorCustomerRevenueMinor: 4_999 }, items).lines).toEqual([]);
    expect(calculateCommissions(input({ ...min, calcType: "flat", flatAmountMinor: 500 }, { eventKind: "lead", netBasisAmountMinor: 0 })).capReason).toBe("min_customer_revenue_not_reached");
  });
});

describe("the most one partner can earn", () => {
  const cap = { maxCommissionPerPartnerMinor: 5_000 };
  it("pays what is left, then nothing", () => {
    expect(tier1(input(cap, { priorPartnerCommissionMinor: 1_000 }))).toBe(2000);
    expect(tier1(input(cap, { priorPartnerCommissionMinor: 4_200 }))).toBe(800);
    expect(calculateCommissions(input(cap, { priorPartnerCommissionMinor: 5_000 }))).toMatchObject({ lines: [], capReason: "max_commission_per_partner_reached" });
  });
  it("counts the lines of one order together, and each partner of a split on their own", () => {
    const { netBasisAmountMinor: _n, ...order } = input(cap, { priorPartnerCommissionMinor: 2_500 });
    const items = [
      { skuCode: "a", netBasisAmountMinor: 10_000 },
      { skuCode: "b", netBasisAmountMinor: 10_000 },
    ];
    expect(calculateMultiItemCommissions(order, items).lines).toMatchObject([{ amountMinor: 2_500, partnerCapMinor: 5_000 }]);
    expect(tier1(input(cap, { shareBps: 5_000, priorPartnerCommissionMinor: 4_500 }))).toBe(500);
    expect(tier1(input(cap, { shareBps: 5_000, priorPartnerCommissionMinor: 0 }))).toBe(1000);
  });
  it("cuts the recruiter's share of the order alike", () => {
    const mlm = { enabled: true, tier2Mode: "revenue_bps" as const, tier2RateBps: 500 };
    const lines = calculateCommissions(input(cap, { priorPartnerCommissionMinor: 4_000, parentAffiliateId: "aff_p", parentAffiliateActive: true, mlm })).lines;
    expect(lines.map((l) => [l.tier, l.amountMinor])).toEqual([[1, 1000], [2, 250]]);
  });
});

describe("what partners read", () => {
  const usd = (minor: number) => `$${minor / 100}`;
  it("names every condition, and an invitation leaves out terms that don't fit one sentence", () => {
    const terms = commissionTermsOf(rule({ laterRateBps: 1000, laterRateAfterDays: commissionMonthsToDays(12), minCustomerRevenueMinor: 10_000, maxCommissionPerPartnerMinor: 500_000 }));
    expect(describeCommissionTerms(terms, usd)).toBe(
      "20% of each payment for as long as the customer stays, 10% after 12 months, once the customer has paid $100, up to $5000 in total",
    );
    expect(describeCommissionTerms(commissionTermsOf(rule()), usd)).toBe("20% of each payment for as long as the customer stays");
    const brand = { brandName: "Acme", portalUrl: "https://acme.test", locale: "en" };
    expect(describeInviteOffer(brand, commissionTermsOf(rule()), "USD")).toBeTruthy();
    for (const over of [{ laterRateBps: 0, laterRateAfterDays: 30 }, { minCustomerRevenueMinor: 1 }, { maxCommissionPerPartnerMinor: 1 }]) {
      expect(describeInviteOffer(brand, commissionTermsOf(rule(over)), "USD")).toBeNull();
    }
  });
});

it("works for real sales through the API", async () => {
  const selfHost = (await import("../apps/self-host/src/index.ts")).default;
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const accrued = new Map<string, number>();
  const ledger = {
    postTransaction: async (_o: string, _p: string, tx: J) => {
      if (tx.txType === "accrual") accrued.set(tx.referenceId, tx.lines.reduce((s: number, l: J) => s + (l.debitMinor ?? l.debit_minor ?? 0), 0));
      return { seq: 1, txId: "jtx", duplicate: false };
    },
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
  };
  const secret = "commission_limits_secret_32_bytes!!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledger),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_lim', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_lim", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: J }> => {
    const res = await selfHost.fetch(
      new Request(`https://aff.acme.io${path}`, {
        method,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      env as never,
      ctx,
    );
    return { status: res.status, json: ((await res.json().catch(() => null)) ?? {}) as J };
  };
  const pid = (await call("POST", "/v1/programs", { name: "Limits", primaryLandingUrl: "https://acme.io" })).json.data.id as string;
  const rules = `/v1/programs/${pid}/commission-rules`;
  const ruleId = (await call("GET", rules)).json.data[0].id as string;
  const amy = (await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.io", displayName: "Amy", referralHandle: "amy" })).json.data.id as string;
  const link = async (externalId: string) => expect((await call("POST", "/v1/customers", { programId: pid, externalId, affiliateId: amy, reason: "intro" })).status).toBeLessThan(300);
  const post = (externalId: string, orderId: string, amountMinor = 10_000, eventKind = "renewal") =>
    call("POST", "/v1/conversions", { programId: pid, customerExternalId: externalId, externalOrderId: orderId, amountMinor, currency: "USD", eventKind });
  const earned = (orderId: string) =>
    (sq.prepare("SELECT COALESCE(SUM(cm.amount_minor), 0) AS n FROM commissions cm JOIN conversions cv ON cv.id = cm.conversion_id WHERE cv.external_order_id = ?").get(orderId) as { n: number }).n;
  const sale = async (externalId: string, orderId: string, amountMinor?: number) => {
    expect((await post(externalId, orderId, amountMinor)).status).toBeLessThan(300);
    return earned(orderId);
  };
  const customer = (externalId: string) => sq.prepare("SELECT paid_invoice_count AS paid, total_commission_minor AS commission FROM customers WHERE external_id = ?").get(externalId);

  // The API names what is wrong, also when a change only touches part of a rule.
  const refused = async (body: J, field: string) => {
    const res = await call("PATCH", `${rules}/${ruleId}`, body);
    expect(res.status, JSON.stringify(body)).toBe(400);
    expect(res.json.error.errors[0].field).toBe(field);
  };
  await refused({ laterRateBps: 500 }, "laterRateAfterDays");
  await refused({ laterRateAfterDays: 30 }, "laterRateBps");
  await refused({ laterRateBps: 500, laterRateAfterDays: 30, recurrenceMode: "one_time" }, "laterRateBps");
  await refused({ laterRateBps: 500, laterRateAfterDays: 30, calcType: "flat", flatAmountMinor: 100 }, "laterRateBps");
  await refused({ laterRateBps: 500, laterRateAfterDays: 90, recurrenceMode: "recurring_capped", maxRecurringDays: 60 }, "laterRateAfterDays");
  await refused({ minCustomerRevenueMinor: 1.5 }, "minCustomerRevenueMinor");
  await refused({ maxCommissionPerPartnerMinor: 0 }, "maxCommissionPerPartnerMinor");

  const set = async (body: J) => {
    const res = await call("PATCH", `${rules}/${ruleId}`, body);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json.data as J;
  };
  // A later rate, by the customer's first payment.
  expect(await set({ laterRateBps: 500, laterRateAfterDays: 60 })).toMatchObject({ later_rate_bps: 500, later_rate_after_days: 60 });
  await refused({ recurrenceMode: "one_time" }, "laterRateBps");
  await link("u_step");
  expect(await sale("u_step", "step_1")).toBe(2000);
  sq.prepare("UPDATE customers SET first_paid_at = ? WHERE external_id = 'u_step'").run(Date.now() - 61 * DAY);
  expect(await sale("u_step", "step_2")).toBe(500);
  expect(toCommissionRule(sq.prepare("SELECT * FROM commission_rules WHERE id = ?").get(ruleId))).toMatchObject({ laterRateBps: 500, laterRateAfterDays: 60 });

  // A minimum spend. Payments that arrive together can't both miss it.
  await set({ laterRateBps: null, laterRateAfterDays: null, minCustomerRevenueMinor: 25_000 });
  await link("u_min");
  expect(await sale("u_min", "min_1")).toBe(0);
  await Promise.all([post("u_min", "min_2"), post("u_min", "min_3")]);
  expect(earned("min_2") + earned("min_3")).toBe(2000);
  expect(await sale("u_min", "min_4")).toBe(2000);

  // The most this partner can earn: 6,500 so far, 3,500 left, whoever buys and however many at once.
  await set({ minCustomerRevenueMinor: 0, maxCommissionPerPartnerMinor: 10_000 });
  const buyers = ["c1", "c2", "c3", "c4"];
  for (const b of buyers) await link(b);
  await Promise.all(buyers.map((b) => post(b, `cap_${b}`)));
  const total = () => (sq.prepare("SELECT SUM(amount_minor) AS n FROM commissions WHERE affiliate_id = ? AND status NOT IN ('voided','clawed_back')").get(amy) as { n: number }).n;
  expect(total()).toBe(10_000);
  // What was booked and what each customer counts are the amounts written, not the amounts asked for.
  for (const row of sq.prepare("SELECT id, amount_minor FROM commissions WHERE affiliate_id = ?").all(amy) as Array<{ id: string; amount_minor: number }>) {
    expect(accrued.get(row.id), row.id).toBe(row.amount_minor);
  }
  for (const b of buyers) expect(customer(b)).toEqual({ paid: 1, commission: earned(`cap_${b}`) });
  expect(await sale("c1", "cap_after")).toBe(0);
  // A refund frees its part.
  await call("POST", "/v1/refunds", { programId: pid, orderId: "min_4", fullRefund: true, refundId: "re_cap" });
  expect(total()).toBe(8_000);
  expect(await sale("c2", "cap_again", 50_000)).toBe(2_000);
  expect(total()).toBe(10_000);

  // A rate for some countries only is never shown as everyone's.
  await call("POST", rules, { scopeType: "program_default", countryCodes: ["US"], initialRateBps: 5000 });
  const pub = await call("GET", `/portal/api/public-program?program=${pid}`);
  expect(pub.json.data).toMatchObject({ defaultRatePct: 20, commissionTerms: { maxCommissionPerPartnerMinor: 10_000 } });
  expect(pub.json.data.commissionSummary).toContain("up to $100.00 in total");
  expect(sq.prepare("SELECT COUNT(*) AS n FROM commission_rules WHERE program_id = ?").get(pid)).toEqual({ n: 2 });
});
