/**
 * Program commission policies: one-time purchases (credit packs, add-ons), the window from referral to
 * the first payment, and what refunds do to commission (always / until paid / within N days;
 * chargebacks always take it back). Engine rules, the refund rule, the API and the partner wording.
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
  commissionDaysToMonths,
  commissionMonthsToDays,
  isScheduledPayoutDue,
  nextScheduledPayoutAt,
  programPolicyExclusion,
  refundReducesCommission,
  resolveCommissionPolicy,
  signPayloadToken,
  type CommissionCalcInput,
} from "../packages/core/src/index.js";
import { describeAttributionRules } from "../packages/ui/src/components/PortalAttribution.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);

const base = (over: Partial<CommissionCalcInput> = {}): CommissionCalcInput => ({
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
  rules: [
    {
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
    },
  ],
  mlm: { enabled: false, tier2Mode: null, tier2RateBps: 0 },
  ...over,
});
const paid = (input: CommissionCalcInput) => calculateCommissions(input).lines.reduce((s, l) => s + l.amountMinor, 0);

describe("one-time purchases and the first-payment window", () => {
  it("treats a credit pack like any payment by default (no policy = unchanged behaviour)", () => {
    expect(paid(base({ eventKind: "one_time", priorPaidInvoiceCount: 3 }))).toBe(2000);
    expect(paid(base({ eventKind: "one_time", priorPaidInvoiceCount: 3, policy: { oneTimePurchases: "as_payment" } }))).toBe(2000);
  });

  it("pays a one-time purchase only as the first purchase when asked to", () => {
    const policy = { oneTimePurchases: "first_purchase_only" as const };
    expect(paid(base({ eventKind: "one_time", priorPaidInvoiceCount: 0, policy }))).toBe(2000);
    const later = calculateCommissions(base({ eventKind: "one_time", priorPaidInvoiceCount: 2, policy }));
    expect(later).toMatchObject({ lines: [], cappedOut: true, capReason: "one_time_purchase_not_first" });
    // Subscription renewals are not one-time purchases.
    expect(paid(base({ eventKind: "renewal", priorPaidInvoiceCount: 2, policy }))).toBe(2000);
  });

  it("never pays one-time purchases when excluded, but still pays subscriptions", () => {
    const policy = { oneTimePurchases: "exclude" as const };
    expect(calculateCommissions(base({ eventKind: "one_time", policy })).capReason).toBe("one_time_purchases_excluded");
    expect(paid(base({ eventKind: "initial", policy }))).toBe(2000);
    expect(paid(base({ eventKind: "renewal", priorPaidInvoiceCount: 1, policy }))).toBe(2000);
  });

  it("requires the first payment within the window from the referral; later payments are unaffected", () => {
    const policy = { firstPurchaseWindowDays: 30, referredAtMs: NOW - 31 * DAY };
    expect(calculateCommissions(base({ policy })).capReason).toBe("first_purchase_window_expired");
    expect(paid(base({ policy: { ...policy, referredAtMs: NOW - 29 * DAY } }))).toBe(2000);
    // A customer who already paid inside the window keeps earning on renewals.
    expect(paid(base({ eventKind: "renewal", priorPaidInvoiceCount: 1, policy }))).toBe(2000);
    // Leads (a sign-up bounty) are not payments.
    expect(programPolicyExclusion({ eventKind: "lead", priorPaidInvoiceCount: 0, nowMs: NOW, policy })).toBeNull();
    // No limit or no referral time: nothing excluded.
    expect(programPolicyExclusion({ eventKind: "initial", priorPaidInvoiceCount: 0, nowMs: NOW, policy: { referredAtMs: 0 } })).toBeNull();
  });
});

describe("refund policy", () => {
  const r = (policy: "always" | "until_paid" | "within_days" | null, status: string, refundAfterDays: number, isChargeback = false, clawbackDays: number | null = 30) =>
    refundReducesCommission({ policy, clawbackDays, commissionStatus: status, saleAtMs: NOW, refundAtMs: NOW + refundAfterDays * DAY, isChargeback });

  it("always takes commission back by default, even after it's paid", () => {
    for (const s of ["pending", "approved", "locked_in_batch", "paid"]) expect(r(null, s, 400)).toBe(true);
    expect(r("always", "paid", 400)).toBe(true);
  });

  it("until_paid keeps paid commission (and commission in a payout being sent)", () => {
    expect(r("until_paid", "pending", 1)).toBe(true);
    expect(r("until_paid", "approved", 60)).toBe(true);
    expect(r("until_paid", "locked_in_batch", 60)).toBe(false);
    expect(r("until_paid", "paid", 60)).toBe(false);
  });

  it("within_days only takes commission back inside the window", () => {
    expect(r("within_days", "paid", 30)).toBe(true);
    expect(r("within_days", "pending", 31)).toBe(false);
    expect(r("within_days", "paid", 31)).toBe(false);
  });

  it("chargebacks always take the commission back", () => {
    expect(r("until_paid", "paid", 60, true)).toBe(true);
    expect(r("within_days", "paid", 200, true)).toBe(true);
  });
});

describe("tier overrides", () => {
  it("uses the tier's setting where it has one and the program's elsewhere", () => {
    const program = { one_time_purchase_policy: "exclude", first_purchase_window_days: 30, refund_clawback_policy: null, refund_clawback_days: null };
    expect(resolveCommissionPolicy(program, null)).toEqual({
      oneTimePurchases: "exclude",
      firstPurchaseWindowDays: 30,
      refundClawbackPolicy: "always",
      refundClawbackDays: null,
      fromTier: [],
    });
    const vip = resolveCommissionPolicy(program, { one_time_purchase_policy: "as_payment", first_purchase_window_days: 0, refund_clawback_policy: "until_paid" });
    expect(vip).toMatchObject({ oneTimePurchases: "as_payment", firstPurchaseWindowDays: null, refundClawbackPolicy: "until_paid", fromTier: ["oneTimePurchases", "firstPurchaseWindowDays", "refund"] });
    // A tier with no overrides follows the program, including later program changes.
    expect(resolveCommissionPolicy({ ...program, refund_clawback_policy: "within_days", refund_clawback_days: 14 }, { one_time_purchase_policy: null })).toMatchObject({
      refundClawbackPolicy: "within_days",
      refundClawbackDays: 14,
      fromTier: [],
    });
    // Unknown stored values fall back to the defaults.
    expect(resolveCommissionPolicy({ one_time_purchase_policy: "weird" }, null).oneTimePurchases).toBe("as_payment");
  });
});

describe("commission period in months", () => {
  const capped = (months: number, paymentAtDays: number, prior: number) =>
    paid(
      base({
        eventKind: "renewal",
        priorPaidInvoiceCount: prior,
        firstPaidAtMs: NOW - paymentAtDays * DAY,
        rules: [{ ...base().rules[0]!, recurrenceMode: "recurring_capped", maxRecurringDays: commissionMonthsToDays(months) }],
      }),
    );
  it("counts 12 monthly payments for 12 months, even with billing dates drifting a few days", () => {
    expect(capped(12, 11 * 30.44 + 4, 11)).toBe(2000); // 12th monthly payment, 4 days late
    expect(capped(12, 12 * 30.44 - 4, 12)).toBe(0); // 13th payment, 4 days early
  });
  it("on an annual plan, 12 months is one payment and 13 months includes the first renewal", () => {
    expect(capped(12, 365, 1)).toBe(0);
    expect(capped(13, 365, 1)).toBe(2000);
  });
  it("round-trips months through the stored day limit", () => {
    for (const m of [1, 3, 6, 12, 24, 120]) expect(commissionDaysToMonths(commissionMonthsToDays(m))).toBe(m);
    expect(commissionDaysToMonths(365)).toBe(12); // older rules stored 12 months as 365 days
  });
});

describe("monthly payout day", () => {
  it("runs on the chosen day (default the 1st) and dates the next run correctly", () => {
    expect(isScheduledPayoutDue("monthly_1st", Date.UTC(2026, 5, 1, 9))).toBe(true);
    expect(isScheduledPayoutDue("monthly_1st", Date.UTC(2026, 5, 1, 9), 15)).toBe(false);
    expect(isScheduledPayoutDue("monthly_1st", Date.UTC(2026, 5, 15, 9), 15)).toBe(true);
    expect(isScheduledPayoutDue("monthly_1st", Date.UTC(2026, 5, 15, 9), 31)).toBe(false); // invalid day = the 1st
    expect(isScheduledPayoutDue("weekly", Date.UTC(2026, 5, 8, 9))).toBe(true); // a Monday
    expect(isScheduledPayoutDue("manual", Date.UTC(2026, 5, 1, 9))).toBe(false);
    expect(nextScheduledPayoutAt("monthly_1st", Date.UTC(2026, 5, 10, 9), 15)).toBe(Date.UTC(2026, 5, 15));
    expect(nextScheduledPayoutAt("monthly_1st", Date.UTC(2026, 5, 15, 9), 15)).toBe(Date.UTC(2026, 6, 15));
    expect(nextScheduledPayoutAt("monthly_1st", Date.UTC(2026, 5, 10, 9))).toBe(Date.UTC(2026, 6, 1));
  });
});

describe("partner wording", () => {
  const t = (_k: string, vars?: Record<string, unknown>, fallback?: string) =>
    (fallback ?? "").replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(vars?.[k] ?? ""));

  it("tells partners the program's real policies", () => {
    const lines = describeAttributionRules(
      { holdWindowDays: 30, oneTimePurchasePolicy: "exclude", firstPurchaseWindowDays: 60, refundClawbackPolicy: "until_paid", selfReferralBlocked: true },
      t as never,
    );
    const text = lines.join("\n");
    expect(text).toContain("within 60 days of signing up");
    expect(text).toContain("don't earn commission; subscription payments do");
    expect(text).toContain("a later refund doesn't take it back");
    expect(text).toContain("Chargebacks");
  });

  it("doesn't promise that refunds void commission during a hold longer than the refund deadline", () => {
    const lines = describeAttributionRules({ holdWindowDays: 30, refundClawbackPolicy: "within_days", refundClawbackDays: 14 }, t as never).join("\n");
    expect(lines).toContain("Commissions wait 30 days before they become available.");
    expect(lines).not.toContain("the commission is voided");
    expect(lines).toContain("Only refunds within 14 days of the sale");
  });

  it("tells partners when the brand approves sales first", () => {
    expect(describeAttributionRules({ commissionReview: "first_sale" }, t as never).join("\n")).toContain("first sale before its commission counts");
    expect(describeAttributionRules({ commissionReview: "all" }, t as never).join("\n")).toContain("approves every sale");
    expect(describeAttributionRules({ commissionReview: "auto" }, t as never).join("\n")).not.toContain("approves");
  });

  it("says paid commissions come out of later payouts under the default policy", () => {
    const lines = describeAttributionRules({ holdWindowDays: 30, refundClawbackPolicy: "always" }, t as never).join("\n");
    expect(lines).toContain("taken from your next payouts");
    expect(lines).not.toContain("Chargebacks");
  });
});

it("applies the policies end to end through the API", async () => {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
  };
  const secret = "commission_policies_secret_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_cpol', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_cpol", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const H: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: J }> => {
    const res = await selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, { method, headers: H, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), env as never, ctx);
    return { status: res.status, json: ((await res.json().catch(() => null)) ?? {}) as J };
  };

  const created = await call("POST", "/v1/programs", {
    name: "Policies",
    primaryLandingUrl: "https://acme.io",
    oneTimePurchasePolicy: "first_purchase_only",
    refundClawbackPolicy: "until_paid",
  });
  expect(created.status).toBeLessThan(300);
  const pid = created.json.data.id as string;
  expect(sq.prepare("SELECT one_time_purchase_policy AS o, refund_clawback_policy AS r FROM programs WHERE id = ?").get(pid)).toEqual({ o: "first_purchase_only", r: "until_paid" });

  // within_days needs a number of days; the error names the field.
  const bad = await call("PATCH", `/v1/programs/${pid}`, { refundClawbackPolicy: "within_days" });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(bad.json)).toContain("refundClawbackDays");
  expect((await call("PATCH", `/v1/programs/${pid}`, { oneTimePurchasePolicy: "sometimes" })).status).toBe(400);
  const ok = await call("PATCH", `/v1/programs/${pid}`, { firstPurchaseWindowDays: 30 });
  expect(ok.status).toBe(200);
  const got = (await call("GET", `/v1/programs/${pid}`)).json.data;
  expect(got).toMatchObject({ one_time_purchase_policy: "first_purchase_only", first_purchase_window_days: 30, refund_clawback_policy: "until_paid" });

  const amy = (await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.io", displayName: "Amy", referralHandle: "amy" })).json.data.id as string;
  const link = async (externalId: string) => {
    const r = await call("POST", "/v1/customers", { programId: pid, externalId, affiliateId: amy, reason: "intro" });
    expect(r.status).toBeLessThan(300);
  };
  const sale = async (externalId: string, orderId: string, eventKind: string) => {
    const r = await call("POST", "/v1/conversions", { programId: pid, customerExternalId: externalId, externalOrderId: orderId, amountMinor: 10_000, currency: "USD", eventKind });
    expect(r.status).toBeLessThan(300);
    return (sq.prepare("SELECT COALESCE(SUM(cm.amount_minor), 0) AS n FROM commissions cm JOIN conversions cv ON cv.id = cm.conversion_id WHERE cv.external_order_id = ?").get(orderId) as { n: number }).n;
  };

  // Subscription first, then a credit pack: the pack earns nothing (first purchase only).
  await link("user_1");
  expect(await sale("user_1", "inv_1", "initial")).toBeGreaterThan(0);
  expect(await sale("user_1", "pack_1", "one_time")).toBe(0);
  // A credit pack as a brand-new customer's first purchase earns.
  await link("user_2");
  expect(await sale("user_2", "pack_2", "one_time")).toBeGreaterThan(0);

  // Referred 40 days ago, first paying today: outside the 30-day window.
  await link("user_3");
  sq.prepare("UPDATE customers SET created_at = ? WHERE external_id = 'user_3'").run(Date.now() - 40 * DAY);
  expect(await sale("user_3", "inv_3", "initial")).toBe(0);

  // Exclude one-time purchases entirely.
  await call("PATCH", `/v1/programs/${pid}`, { oneTimePurchasePolicy: "exclude" });
  await link("user_4");
  expect(await sale("user_4", "pack_4", "one_time")).toBe(0);

  // until_paid: a refund after the commission was paid leaves it alone…
  sq.prepare("UPDATE commissions SET status = 'paid' WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'inv_1')").run();
  const refund = await call("POST", "/v1/refunds", { programId: pid, orderId: "inv_1", fullRefund: true, refundId: "re_1" });
  expect(refund.status).toBe(200);
  expect(sq.prepare("SELECT status, amount_minor AS a FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'inv_1')").get()).toEqual({ status: "paid", a: 2000 });
  // …while an unpaid commission is still voided.
  await call("POST", "/v1/refunds", { programId: pid, orderId: "pack_2", fullRefund: true, refundId: "re_2" });
  expect(sq.prepare("SELECT status, amount_minor AS a FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'pack_2')").get()).toEqual({ status: "voided", a: 0 });

  // A chargeback takes back even paid commission.
  await link("user_5");
  await sale("user_5", "inv_5", "initial");
  sq.prepare("UPDATE commissions SET status = 'paid' WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'inv_5')").run();
  await call("POST", "/v1/refunds", { programId: pid, orderId: "inv_5", fullRefund: true, isDispute: true, refundId: "dp_5" });
  expect(sq.prepare("SELECT status, amount_minor AS a FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'inv_5')").get()).toEqual({ status: "clawed_back", a: 0 });

  // A tier can override the program: VIP partners keep paid commission and earn on credit packs.
  const vipRes = await call("POST", `/v1/programs/${pid}/groups`, { name: "VIP" });
  expect(vipRes.status).toBeLessThan(300);
  const vip = vipRes.json.data.id as string;
  expect((await call("PATCH", `/v1/programs/${pid}/groups/${vip}`, { refundClawbackPolicy: "within_days" })).status).toBe(400);
  expect((await call("PATCH", `/v1/programs/${pid}/groups/${vip}`, { oneTimePurchasePolicy: "maybe" })).status).toBe(400);
  const vipPatch = await call("PATCH", `/v1/programs/${pid}/groups/${vip}`, { oneTimePurchasePolicy: "as_payment", refundClawbackPolicy: "always", firstPurchaseWindowDays: 0 });
  expect(vipPatch.status).toBe(200);
  expect(vipPatch.json.data).toMatchObject({ one_time_purchase_policy: "as_payment", refund_clawback_policy: "always", first_purchase_window_days: 0 });
  const zoe = (await call("POST", "/v1/affiliates", { programId: pid, email: "zoe@creator.io", displayName: "Zoe", referralHandle: "zoe" })).json.data.id as string;
  sq.prepare("UPDATE affiliates SET group_id = ? WHERE id = ?").run(vip, zoe);
  const linkTo = async (externalId: string, affiliateId: string) =>
    expect((await call("POST", "/v1/customers", { programId: pid, externalId, affiliateId, reason: "intro" })).status).toBeLessThan(300);
  await linkTo("user_6", zoe);
  // The program excludes one-time purchases and has a 30-day window; Zoe's tier overrides both.
  sq.prepare("UPDATE customers SET created_at = ? WHERE external_id = 'user_6'").run(Date.now() - 40 * DAY);
  expect(await sale("user_6", "pack_6", "one_time")).toBeGreaterThan(0);
  // The program keeps paid commission on refunds (until_paid); Zoe's tier takes it back always.
  sq.prepare("UPDATE commissions SET status = 'paid' WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'pack_6')").run();
  await call("POST", "/v1/refunds", { programId: pid, orderId: "pack_6", fullRefund: true, refundId: "re_6" });
  expect(sq.prepare("SELECT status FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'pack_6')").get()).toEqual({ status: "clawed_back" });
  // Back to "same as the program".
  const cleared = await call("PATCH", `/v1/programs/${pid}/groups/${vip}`, { oneTimePurchasePolicy: null, refundClawbackPolicy: null, firstPurchaseWindowDays: null });
  expect(cleared.json.data).toMatchObject({ one_time_purchase_policy: null, refund_clawback_policy: null, first_purchase_window_days: null });

  // Commission review: each new customer's first sale waits for the brand; renewals then flow.
  expect((await call("PATCH", `/v1/programs/${pid}`, { commissionReview: "sometimes" })).status).toBe(400);
  expect((await call("PATCH", `/v1/programs/${pid}`, { commissionReview: "first_sale" })).status).toBe(200);
  await linkTo("user_7", amy);
  await call("POST", "/v1/conversions", { programId: pid, customerExternalId: "user_7", externalOrderId: "inv_7", amountMinor: 10_000, currency: "USD", eventKind: "initial" });
  const held = sq.prepare("SELECT cv.id, cv.status, cm.status AS cs FROM conversions cv JOIN commissions cm ON cm.conversion_id = cv.id WHERE cv.external_order_id = 'inv_7'").get() as { id: string; status: string; cs: string };
  expect(held).toMatchObject({ status: "flagged_hold", cs: "flagged_hold" });
  expect(sq.prepare("SELECT rule_code, risk_points FROM fraud_flags WHERE conversion_id = ?").get(held.id)).toEqual({ rule_code: "manual_review", risk_points: 0 });
  // The order itself says why it waits.
  expect(JSON.parse((sq.prepare("SELECT risk_reasons_json AS r FROM conversions WHERE id = ?").get(held.id) as { r: string }).r)).toEqual([
    { ruleCode: "manual_review", points: 0 },
  ]);
  const approved = await call("POST", `/v1/conversions/${held.id}/review`, { decision: "approve" });
  expect(approved.status).toBe(200);
  expect(sq.prepare("SELECT status FROM commissions WHERE conversion_id = ?").get(held.id)).toEqual({ status: "pending" });
  expect(approved.json).toMatchObject({ reviewed: true });
  // Reviewing a sale that is no longer held changes nothing and says so, with no audit entry.
  const auditCount = () => (sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE target_id = ? AND action LIKE 'conversion.review_%'").get(held.id) as { n: number }).n;
  const auditBefore = auditCount();
  const lateReject = await call("POST", `/v1/conversions/${held.id}/review`, { decision: "reject" });
  expect(lateReject.status).toBe(200);
  expect(lateReject.json).toMatchObject({ reviewed: false, status: "pending" });
  expect(sq.prepare("SELECT cv.status, cm.status AS cs FROM conversions cv JOIN commissions cm ON cm.conversion_id = cv.id WHERE cv.id = ?").get(held.id)).toEqual({ status: "pending", cs: "pending" });
  expect((await call("POST", `/v1/conversions/${held.id}/review`, { decision: "approve" })).json).toMatchObject({ reviewed: false });
  expect(auditCount()).toBe(auditBefore);
  // A renewal of the approved customer isn't held under "first_sale"…
  await call("POST", "/v1/conversions", { programId: pid, customerExternalId: "user_7", externalOrderId: "inv_7b", amountMinor: 10_000, currency: "USD", eventKind: "renewal" });
  expect(sq.prepare("SELECT status FROM conversions WHERE external_order_id = 'inv_7b'").get()).toEqual({ status: "pending" });
  // …but is under "all".
  await call("PATCH", `/v1/programs/${pid}`, { commissionReview: "all" });
  await call("POST", "/v1/conversions", { programId: pid, customerExternalId: "user_7", externalOrderId: "inv_7c", amountMinor: 10_000, currency: "USD", eventKind: "renewal" });
  expect(sq.prepare("SELECT status FROM conversions WHERE external_order_id = 'inv_7c'").get()).toEqual({ status: "flagged_hold" });
  await call("PATCH", `/v1/programs/${pid}`, { commissionReview: "auto" });
  expect(sq.prepare("SELECT commission_review AS r FROM programs WHERE id = ?").get(pid)).toEqual({ r: null });

  // Monthly payouts on a chosen day.
  expect((await call("PUT", `/v1/programs/${pid}/payout-config`, { scheduleFrequency: "monthly_1st", scheduleDayOfMonth: 31 })).status).toBe(400);
  expect((await call("PUT", `/v1/programs/${pid}/payout-config`, { scheduleFrequency: "monthly_1st", scheduleDayOfMonth: 15, executionMode: "manual_export" })).status).toBe(200);
  expect((await call("GET", `/v1/programs/${pid}/payout-config`)).json.data).toMatchObject({ schedule_frequency: "monthly_1st", schedule_day_of_month: 15 });

  // Changes are audited.
  expect((sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'program.commission_policy_updated'").get() as { n: number }).n).toBeGreaterThanOrEqual(2);
});

it("labels every review reason the engine can record, in every console language", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const sources = ["packages/core/src/fraud.ts", "packages/api-engine/src/service.ts"].map((f) => readFileSync(f, "utf8")).join("\n");
  const codes = new Set([...sources.matchAll(/ruleCode: "([a-z0-9_]+)"/g)].map((m) => m[1]!));
  codes.add((sources.match(/PAID_SOCIAL_AD_RULE = "([a-z_]+)"/) ?? [])[1] ?? "paid_social_ad_click");
  expect(codes.size).toBeGreaterThanOrEqual(13);
  const dir = "packages/web-app/src/locales";
  const languages = ["en", "de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"];
  expect(readdirSync(dir).filter((f) => languages.includes(f.replace(/\.json$/, "")))).toHaveLength(10);
  for (const file of languages.map((l) => `${l}.json`)) {
    const labels = (JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as { reviewReasons?: Record<string, string> }).reviewReasons ?? {};
    for (const code of codes) expect(labels[code], `${file}: reviewReasons.${code}`).toBeTruthy();
  }
  const fn = readFileSync("packages/web-app/src/pages/console/reviewReasons.ts", "utf8");
  for (const code of codes) expect(fn, `reviewReasonLabel handles ${code}`).toContain(`${code}: t(`);
});
