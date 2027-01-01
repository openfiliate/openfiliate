/**
 * Commission rules mean what the person chose (GitHub issues openfiliate-cloud #22-#25, #27, #40):
 * - "manual" payouts need no payout permission, and a missing token scope is named as such;
 * - "N months" is one number of days everywhere, and a limit in days is accepted wherever a limit is set;
 * - a sale is judged by when it was paid, not by when it was reported;
 * - a new program gives no buyer discount, promo codes or second partner level unless asked to.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(public ctx: unknown, public env: unknown) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { commissionMonthsToDays, findProgramTemplate, programTemplateDefaults } from "../packages/core/src/index.js";
import { boot, json, type J } from "./helpers/overlap-engine.js";

const DAY = 86_400_000;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function setup() {
  const e = await boot();
  const create = (body: J, headers: unknown = e.owner) =>
    e.call("/v1/programs", { headers, body: { name: `P ${Math.random().toString(36).slice(2, 8)}`, primaryLandingUrl: "https://shop.brand.co", ...body } });
  const ruleOf = (programId: string) =>
    e.rows("SELECT recurrence_mode, max_recurring_days, max_recurring_payments FROM commission_rules WHERE program_id = ? AND scope_type = 'program_default'", programId)[0];
  const guardrails = async (programId: string) => (await e.call(`/v1/programs/${programId}/guardrails`, { headers: e.owner })).json.data as J;
  return { ...e, create, ruleOf, guardrails };
}

describe("#22 the payout schedule of a new program", () => {
  it("\"manual\" needs no payout permission; another schedule names the scope the key lacks", async () => {
    const t = await setup();
    const key = json(await t.key({ keyType: "secret", envMode: "live", scopes: ["programs:read", "programs:write"] }));
    for (const extra of [{}, { templateId: "saas_recurring" }]) {
      const manual = await t.create({ ...extra, payoutScheduleFrequency: "manual" }, key);
      expect([manual.status, manual.json.error]).toEqual([201, undefined]);
      expect(t.rows("SELECT execution_mode, schedule_frequency FROM payout_rail_configs WHERE program_id = ?", manual.json.data.id)).toEqual([
        { execution_mode: "manual_export", schedule_frequency: "manual" },
      ]);
    }
    const weekly = await t.create({ payoutScheduleFrequency: "weekly" }, key);
    expect([weekly.status, weekly.json.error.code]).toEqual([403, "insufficient_api_key_scope"]);
    expect(weekly.json.error.message).toContain("'payouts:execute'");
    expect(weekly.json.error.message).not.toMatch(/your role|ask an owner/i);
    expect(weekly.headers.get("WWW-Authenticate")).toContain('scope="payouts:execute"');
  });
});

describe("#23, #24, #25 a limit in months or days", () => {
  it("the 12-month template stops after 12 months, also on a yearly plan", async () => {
    const t = await setup();
    expect(commissionMonthsToDays(12)).toBe(350);
    expect(programTemplateDefaults(findProgramTemplate("saas_recurring")!)).toMatchObject({ recurrenceMode: "recurring_capped", maxRecurringDays: 350, maxRecurringPayments: null });
    const made = await t.create({ templateId: "saas_recurring" });
    expect(t.ruleOf(made.json.data.id)).toEqual({ recurrence_mode: "recurring_capped", max_recurring_days: 350, max_recurring_payments: null });
    // A limit in the request replaces the template's.
    const payments = await t.create({ templateId: "saas_recurring", maxRecurringPayments: 6 });
    expect(t.ruleOf(payments.json.data.id)).toEqual({ recurrence_mode: "recurring_capped", max_recurring_days: null, max_recurring_payments: 6 });
    const days = await t.create({ templateId: "saas_recurring", maxRecurringDays: 180 });
    expect(t.ruleOf(days.json.data.id)).toEqual({ recurrence_mode: "recurring_capped", max_recurring_days: 180, max_recurring_payments: null });
  });

  it("a program can be created with a limit in days alone, and one without any limit says both ways", async () => {
    const t = await setup();
    const made = await t.create({ recurrenceMode: "recurring_capped", maxRecurringDays: 350 });
    expect(made.status).toBe(201);
    expect(t.ruleOf(made.json.data.id)).toEqual({ recurrence_mode: "recurring_capped", max_recurring_days: 350, max_recurring_payments: null });
    const none = await t.create({ recurrenceMode: "recurring_capped" });
    expect(none.status).toBe(400);
    expect(none.json.error.errors[0].message).toMatch(/maxRecurringDays.*maxRecurringPayments/);
    for (const bad of [0, 1.5, 3651, "350"]) expect((await t.create({ recurrenceMode: "recurring_capped", maxRecurringDays: bad })).status).toBe(400);
    // Left on a rule that isn't limited, the number says nothing.
    const lifetime = await t.create({ recurrenceMode: "recurring_lifetime", maxRecurringDays: 350 });
    expect(t.ruleOf(lifetime.json.data.id).max_recurring_days).toBeNull();
  });

  it("recurrenceCapMonths is the same length as everywhere else, and days stay as sent", async () => {
    const t = await setup();
    const program = await t.mkProgram("Months");
    const add = async (body: J) =>
      (await t.call(`/v1/programs/${program}/commission-rules`, { headers: t.owner, body: { scopeType: "sku", scopeTargetId: "pro", recurrenceMode: "recurring_capped", ...body } })).json.data as J;
    for (const m of [1, 6, 12, 24]) expect((await add({ recurrenceCapMonths: m })).max_recurring_days).toBe(commissionMonthsToDays(m));
    expect((await add({ maxRecurringDays: 365 })).max_recurring_days).toBe(365);
    // "12 payments" is no limit in time.
    expect(await add({ maxRecurringPayments: 12, maxRecurringDays: null, recurrenceCapMonths: 12 })).toMatchObject({ max_recurring_days: null, max_recurring_payments: 12 });
    const rule = await add({ maxRecurringPayments: 12 });
    const patch = (body: J) => t.call(`/v1/programs/${program}/commission-rules/${rule.id}`, { method: "PATCH", headers: t.owner, body });
    expect((await patch({ maxRecurringDays: 364, maxRecurringPayments: null })).json.data).toMatchObject({ max_recurring_days: 364, max_recurring_payments: null });
    expect((await patch({ recurrenceCapMonths: 12 })).json.data).toMatchObject({ max_recurring_days: 350 });
    expect((await patch({ recurrenceCapMonths: 0 })).status).toBe(400);
  });

  it("the API description has the field on both", async () => {
    const t = await setup();
    const spec = (await t.call("/openapi.json")).json;
    const schemaOf = (path: string, method: string) => spec.paths[path][method].requestBody.content["application/json"].schema as J;
    const fields = (path: string, method: string) => {
      const schema = schemaOf(path, method);
      return (schema.$ref ? spec.components.schemas[schema.$ref.split("/").pop()] : schema).properties as J;
    };
    expect(fields("/v1/programs", "post").maxRecurringDays).toBeTruthy();
    expect(fields("/v1/programs/{id}/commission-rules/{ruleId}", "patch").maxRecurringDays).toBeTruthy();
    expect(fields("/v1/conversions", "post").paidAt).toBeTruthy();
  });
});

describe("#27 a sale is judged by when it was paid", () => {
  async function shop(rule: J = {}) {
    const t = await setup();
    const program = (await t.create({ holdWindowDays: 30, defaultRateBps: 2000, ...rule })).json.data.id as string;
    const aff = await t.partner(program, "maya");
    const secret = json(await t.key({ keyType: "secret", envMode: "live", programId: program }));
    const click = (id: string, clickedAt: number, expiresAt: number) =>
      t.insert("attributed_clicks", { id, org_id: "org_default", program_id: program, env_mode: "live", affiliate_id: aff, clicked_at: clickedAt, expires_at: expiresAt });
    const sell = (order: string, body: J, headers: unknown = secret) =>
      t.call("/v1/conversions", { headers, body: { programId: program, externalOrderId: order, customerExternalId: `cus_${order}`, amountMinor: 10_000, currency: "USD", ...body } });
    return { ...t, program, aff, secret, click, sell };
  }

  it("a payment inside the click window counts when the report comes after it", async () => {
    const s = await shop();
    const now = Date.now();
    s.click("clk_old", now - 40 * DAY, now - 10 * DAY);
    expect((await s.sell("late", { clickId: "clk_old" })).json.attributed).toBe(false);
    const paid = await s.sell("late2", { clickId: "clk_old", paidAt: now - 11 * DAY });
    expect(paid.json).toMatchObject({ attributed: true });
    expect(s.rows("SELECT first_paid_at FROM customers WHERE external_id = 'cus_late2'")).toEqual([{ first_paid_at: now - 11 * DAY }]);
    // The same time as text, and one after the window.
    expect((await s.sell("late3", { clickId: "clk_old", paidAt: new Date(now - 11 * DAY).toISOString() })).json.attributed).toBe(true);
    expect((await s.sell("late4", { clickId: "clk_old", paidAt: now - 9 * DAY })).json.attributed).toBe(false);
    // What is held is held from the day it was recorded: reporting late never pays out earlier.
    const held = s.rows("SELECT matures_at FROM commissions WHERE affiliate_id = ? LIMIT 1", s.aff)[0].matures_at as number;
    expect(held).toBeGreaterThanOrEqual(now + 30 * DAY);
  });

  it("a payment inside maxRecurringDays earns when it is reported after the limit", async () => {
    const s = await shop({ recurrenceMode: "recurring_capped", maxRecurringDays: 350 });
    const now = Date.now();
    s.click("clk_1", now - DAY, now + 30 * DAY);
    await s.sell("first", { customerExternalId: "sub", clickId: "clk_1" });
    s.sq.prepare("UPDATE customers SET first_paid_at = ? WHERE external_id = 'sub'").run(now - 352 * DAY);
    const earned = async (order: string, body: J) =>
      (await s.sell(order, { customerExternalId: "sub", eventKind: "renewal", ...body })).json.commissions.reduce((sum: number, c: J) => sum + c.amount_minor, 0);
    expect(await earned("r1", {})).toBe(0);
    expect(await earned("r2", { paidAt: now - 3 * DAY })).toBe(2_000);
  });

  it("refuses a time that can't be one, and only takes it from a secret key", async () => {
    const s = await shop();
    const now = Date.now();
    for (const paidAt of ["yesterday", now + DAY, now - 400 * DAY, Math.floor(now / 1000), {}, -1]) {
      const r = await s.sell("bad", { paidAt });
      expect([paidAt, r.status, r.json.error?.errors?.[0]?.field]).toEqual([paidAt, 400, "paidAt"]);
    }
    // A clock a few seconds ahead is fine.
    expect((await s.sell("ahead", { paidAt: now + 20_000 })).status).toBe(201);
    const signedIn = await s.sell("console", { paidAt: now - DAY }, s.owner);
    expect([signedIn.status, signedIn.json.error?.code]).toEqual([403, "secret_key_required"]);
  });
});

describe("#40 a new program has nothing switched on that wasn't asked for", () => {
  it("gives no discount, promo codes or second level, and says so", async () => {
    const t = await setup();
    const made = await t.create({ defaultRateBps: 2000 });
    expect(made.json.features).toEqual({
      buyerDiscount: { enabled: false, label: "", percent: 0 },
      automaticCoupons: { enabled: false },
      partnerLevels: 1,
    });
    const program = made.json.data.id as string;
    expect(await t.guardrails(program)).toMatchObject({ double_sided_enabled: 0, buyer_discount_label: "", buyer_discount_percent: 0, auto_issue_coupon_on_approve: 0, mlm_max_tiers: 1 });
    const aff = await t.partner(program, "maya");
    expect(t.rows("SELECT code FROM coupons WHERE affiliate_id = ?", aff)).toEqual([]);
    expect(t.rows("SELECT id FROM referral_links WHERE affiliate_id = ?", aff)).toHaveLength(1);
  });

  it("offers a discount once one is set later, unless told not to", async () => {
    const t = await setup();
    const program = (await t.create({})).json.data.id as string;
    const put = (body: J) => t.call(`/v1/programs/${program}/guardrails`, { method: "PUT", headers: t.owner, body });
    await put({ prohibitPaidSocialAds: true });
    expect(await t.guardrails(program)).toMatchObject({ double_sided_enabled: 0, auto_issue_coupon_on_approve: 0 });
    await put({ buyerDiscountLabel: "10% off", doubleSidedEnabled: false });
    expect(await t.guardrails(program)).toMatchObject({ double_sided_enabled: 0, buyer_discount_label: "10% off" });
    // Saving the same discount again changes nothing.
    await put({ buyerDiscountLabel: "10% off" });
    expect((await t.guardrails(program)).double_sided_enabled).toBe(0);
    await put({ buyerDiscountLabel: "15% off" });
    expect(await t.guardrails(program)).toMatchObject({ double_sided_enabled: 1, buyer_discount_percent: 15 });
  });

  it("switches on exactly what the request asks for, and names it", async () => {
    const t = await setup();
    const both = await t.create({ autoIssueCouponOnApprove: true, buyerDiscountPercent: 15 });
    expect(both.json.features).toEqual({
      buyerDiscount: { enabled: true, label: "15% OFF", percent: 15 },
      automaticCoupons: { enabled: true, codeTemplate: "{HANDLE}15" },
      partnerLevels: 1,
    });
    const aff = await t.partner(both.json.data.id, "maya");
    expect(t.rows("SELECT code, buyer_discount_label FROM coupons WHERE affiliate_id = ?", aff)).toEqual([{ code: "MAYA15", buyer_discount_label: "15% OFF" }]);
    // Codes without a discount don't promise one in their name.
    const codes = await t.create({ autoIssueCouponOnApprove: true });
    expect(codes.json.features.buyerDiscount.enabled).toBe(false);
    const sam = await t.partner(codes.json.data.id, "sam");
    expect(t.rows("SELECT code FROM coupons WHERE affiliate_id = ?", sam)).toEqual([{ code: "SAM" }]);
    const levels = await t.create({ mlmEnabled: true, mlmTier2RateBps: 500 });
    expect(levels.json.features.partnerLevels).toBe(2);
    expect((await t.guardrails(levels.json.data.id)).mlm_max_tiers).toBe(2);
    const template = await t.create({ templateId: "two_sided_referral" });
    expect(template.json.features).toMatchObject({ buyerDiscount: { enabled: true, percent: 20 }, automaticCoupons: { enabled: true } });
  });

  it("keeps what an existing program has: one without saved settings still gives its codes", async () => {
    const t = await setup();
    const program = await t.mkProgram("Old");
    t.sq.prepare("DELETE FROM program_guardrails WHERE program_id = ?").run(program);
    t.sq.prepare("UPDATE programs SET auto_coupon_template = '{HANDLE}20' WHERE id = ?").run(program);
    expect(await t.guardrails(program)).toMatchObject({ double_sided_enabled: 1, buyer_discount_label: "20% OFF", auto_issue_coupon_on_approve: 1, mlm_max_tiers: 2 });
    const aff = await t.partner(program, "maya");
    expect(t.rows("SELECT code FROM coupons WHERE affiliate_id = ?", aff)).toEqual([{ code: "MAYA20" }]);
  });
});
