/**
 * Competitor-gap quick wins:
 * 1. Paid-social ad clicks on programs that forbid paid ads go to review (never auto-rejected).
 * 2. Program templates (`GET /v1/program-templates`, `POST /v1/programs { templateId }`, MCP `create_program`).
 * 3. Native Chargebee connector (basic-auth webhooks, sales, renewals, refunds de-duplicated by credit note).
 * 4. Review follow-ups: template payout settings never switch on auto-payout without payouts:execute and the
 *    plan; repeated URL parameters; documented Chargebee custom fields only; merged rule validation;
 *    optional Chargebee read-only API key (events re-read from Chargebee).
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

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
  describeProgramTemplate,
  detectPaidSocialAdClick,
  evaluateConversionFraud,
  PROGRAM_TEMPLATES,
  scoreFraudSignals,
  signPayloadToken,
  verifyBalancedLines,
  type JournalLine,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { chargebeeSiteHost, parseChargebeeWebhook, verifyChargebeeBasicAuth } from "../packages/integrations/src/index.js";
import { createProgram } from "../packages/api-engine/src/program-create.js";

function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => (sq.exec(sql), { count: 1, duration: 0 }),
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    storage: {
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return empty;
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return {
              toArray: () => rows,
              one: () => {
                if (rows.length === 0) throw new Error("Expected one row");
                return rows[0];
              },
              [Symbol.iterator]: () => rows[Symbol.iterator](),
            };
          }
          stmt.run(...norm);
          return empty;
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

async function setupApp() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerStub = {
    postTransaction: async (_o: string, _p: string, tx: { txId: string; lines: JournalLine[] }) => {
      verifyBalancedLines(tx.lines);
      return { seq: 1, txId: tx.txId, duplicate: false };
    },
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 1 }),
    listEligiblePayables: async () => [],
  };
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "gap_quick_wins_secret_with_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: signingSecret,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, execCtx);
  const now = Date.now();
  for (const [id, role] of [
    ["adm_gap_owner", "owner"],
    ["adm_gap_viewer", "viewer"],
  ]) {
    await db
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'X', ?, 1, ?)")
      .bind(id, `${id}@acme.io`, role, now)
      .run();
  }
  const jwt = (sub: string, role: string) =>
    signPayloadToken({ sub, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${await jwt("adm_gap_owner", "owner")}` };
  const V = { "Content-Type": "application/json", Authorization: `Bearer ${await jwt("adm_gap_viewer", "viewer")}` };
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = H) => {
    const res = await call(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  return { db, call, send, H, V };
}

async function makeProgram(t: Awaited<ReturnType<typeof setupApp>>, slug: string, extra: Record<string, unknown> = {}) {
  const prog = await t.send("POST", "/v1/programs", { name: `Acme ${slug}`, slug, primaryLandingUrl: "https://acme.io", holdWindowDays: 0, ...extra });
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const aff = await t.send("POST", "/v1/affiliates", { programId, email: `maya-${slug}@creator.io`, displayName: "Maya", referralHandle: `maya${slug.replace(/[^a-z0-9]/g, "")}`, status: "active" });
  expect(aff.status).toBe(201);
  return { programId, affiliateId: aff.json.data.id as string };
}

describe("1. paid-social ad clicks", () => {
  it("detects ad-only click ids and paid social UTMs, but not organic fbclid or paid search", () => {
    expect(detectPaidSocialAdClick("https://acme.io/?ttclid=E.C.P.abc")).toEqual({ platform: "tiktok", matchedParam: "ttclid" });
    expect(detectPaidSocialAdClick("https://acme.io/?ScCid=123")?.platform).toBe("snapchat");
    expect(detectPaidSocialAdClick("https://acme.io/?li_fat_id=x")?.platform).toBe("linkedin");
    expect(detectPaidSocialAdClick("https://acme.io/?rdt_cid=x")?.platform).toBe("reddit");
    expect(detectPaidSocialAdClick("https://acme.io/?epik=x")?.platform).toBe("pinterest");
    expect(detectPaidSocialAdClick("https://acme.io/?twclid=x")?.platform).toBe("x");
    expect(detectPaidSocialAdClick("https://acme.io/?utm_source=Instagram&utm_medium=Paid%20Social")?.platform).toBe("meta");
    expect(detectPaidSocialAdClick("https://acme.io/?utm_source=facebook&utm_medium=cpc&fbclid=abc")?.platform).toBe("meta");
    // Organic Facebook shares carry fbclid too: not a paid-ad signal on its own.
    expect(detectPaidSocialAdClick("https://acme.io/?fbclid=IwAR123")).toBeNull();
    expect(detectPaidSocialAdClick("https://acme.io/?utm_source=facebook&utm_medium=social")).toBeNull();
    // Paid search belongs to the brand-bidding rule.
    expect(detectPaidSocialAdClick("https://acme.io/?gclid=x&utm_medium=cpc&utm_source=google")).toBeNull();
    // The merchant's own host/path never counts.
    expect(detectPaidSocialAdClick("https://tiktok.com/ttclid/landing")).toBeNull();
  });

  it("holds the order for review only when the program forbids paid social ads, and never auto-rejects on it", () => {
    const base = { affiliateEmail: "maya@creator.io", affiliateNormalizedEmail: "maya@creator.io", landingUrl: "https://acme.io/?ttclid=abc" };
    expect(evaluateConversionFraud({ ...base }).decision).toBe("pass");
    const held = evaluateConversionFraud({ ...base, prohibitPaidSocialAds: true });
    expect(held.decision).toBe("flagged_hold");
    expect(held.signals.map((s) => s.ruleCode)).toEqual(["paid_social_ad_click"]);
    // 60 (paid social) + 70 (same company domain) = 100: still a person decides.
    const stacked = evaluateConversionFraud({ ...base, prohibitPaidSocialAds: true, buyerEmail: "ceo@agency.co", affiliateNormalizedEmail: "maya@agency.co", affiliateEmail: "maya@agency.co" });
    expect(stacked.riskScore).toBe(100);
    expect(stacked.decision).toBe("flagged_hold");
    // Signals that reject on their own still reject.
    expect(scoreFraudSignals([{ ruleCode: "paid_social_ad_click", points: 60, evidence: {} }, { ruleCode: "click_to_conversion_too_fast", points: 85, evidence: {} }]).decision).toBe("auto_reject");
  });

  it("end to end: the guardrail sends the paid-social order to the review queue with the network, a normal click is credited", async () => {
    const t = await setupApp();
    const { programId, affiliateId } = await makeProgram(t, "social");
    expect((await t.send("PUT", `/v1/programs/${programId}/guardrails`, { prohibitPaidSocialAds: "yes" })).status).toBe(400);
    const saved = await t.send("PUT", `/v1/programs/${programId}/guardrails`, { prohibitPaidSocialAds: true });
    expect(saved.status).toBe(200);
    expect(saved.json.data.prohibit_paid_social_ads).toBe(1);
    // A viewer can't change it.
    expect((await t.send("PUT", `/v1/programs/${programId}/guardrails`, { prohibitPaidSocialAds: false }, t.V)).status).toBe(403);

    const clickedAt = Date.now() - 10 * 60_000;
    for (const [id, url] of [
      ["clk_paid_social", "https://acme.io/?via=maya&ttclid=E.C.P.123"],
      ["clk_organic", "https://acme.io/?via=maya&fbclid=IwAR123"],
    ]) {
      await t.db
        .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, landing_url, clicked_at, expires_at) VALUES (?, 'org_default', ?, 'live', ?, ?, ?, ?)")
        .bind(id, programId, affiliateId, url, clickedAt, clickedAt + 30 * 86_400_000)
        .run();
    }
    const sale = (order: string, clickId: string) =>
      t.send("POST", "/v1/conversions", { programId, externalEventId: order, externalOrderId: order, customerExternalId: `${order}_buyer`, clickId, grossAmountMinor: 10_000, currency: "USD" });
    expect((await sale("ord_paid_social", "clk_paid_social")).status).toBeLessThan(300);
    expect((await sale("ord_organic", "clk_organic")).status).toBeLessThan(300);
    const status = async (order: string) =>
      (await t.db.prepare("SELECT status, risk_reasons_json FROM conversions WHERE external_order_id = ?").bind(order).first<{ status: string; risk_reasons_json: string }>())!;
    const held = await status("ord_paid_social");
    expect(held.status).toBe("flagged_hold");
    expect(JSON.parse(held.risk_reasons_json)[0]).toMatchObject({ ruleCode: "paid_social_ad_click", evidence: { platform: "tiktok" } });
    const flag = await t.db.prepare("SELECT rule_code, resolution FROM fraud_flags WHERE program_id = ?").bind(programId).first<{ rule_code: string; resolution: string }>();
    expect(flag).toEqual({ rule_code: "paid_social_ad_click", resolution: "open" });
    expect((await status("ord_organic")).status).toBe("pending");
  });
});

describe("2. program templates", () => {
  it("lists every template with the exact create fields, in the requested currency", async () => {
    const t = await setupApp();
    const res = await t.send("GET", "/v1/program-templates?currency=JPY");
    expect(res.status).toBe(200);
    expect(res.json.data.map((x: { id: string }) => x.id)).toEqual(PROGRAM_TEMPLATES.map((x) => x.id));
    const b2b = res.json.data.find((x: { id: string }) => x.id === "b2b_bounty");
    expect(b2b.defaults).toMatchObject({ defaultCalcType: "flat", defaultFlatAmountMinor: 500, recurrenceMode: "one_time" });
    expect(describeProgramTemplate(PROGRAM_TEMPLATES[0]!).defaults).toMatchObject({ defaultRateBps: 2000, recurrenceMode: "recurring_capped", maxRecurringDays: 350, maxRecurringPayments: null, minPayoutMinor: 5000 });
  });

  it("creates a program from a template (request fields win), and rejects unknown templates", async () => {
    const t = await setupApp();
    const bad = await t.send("POST", "/v1/programs", { name: "Nope", primaryLandingUrl: "https://acme.io", templateId: "mlm_pyramid" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.errors[0].field).toBe("templateId");

    const created = await t.send("POST", "/v1/programs", { name: "Acme Cloud", primaryLandingUrl: "https://acme.io", templateId: "saas_recurring", cookieWindowDays: 45 });
    expect(created.status).toBe(201);
    expect(created.json.templateId).toBe("saas_recurring");
    const pid = created.json.data.id as string;
    expect(created.json.data).toMatchObject({ cookie_window_days: 45, hold_window_days: 30, min_payout_minor: 5000 });
    const rule = await t.db.prepare("SELECT calc_type, initial_rate_bps, recurrence_mode, max_recurring_days, max_recurring_payments FROM commission_rules WHERE program_id = ?").bind(pid).first();
    expect(rule).toEqual({ calc_type: "percentage", initial_rate_bps: 2000, recurrence_mode: "recurring_capped", max_recurring_days: 350, max_recurring_payments: null });
    const payout = await t.db.prepare("SELECT schedule_frequency, auto_settle_threshold_minor FROM payout_rail_configs WHERE program_id = ?").bind(pid).first();
    expect(payout).toEqual({ schedule_frequency: "monthly_1st", auto_settle_threshold_minor: 5000 });
    const g = await t.db.prepare("SELECT landing_page_json, auto_issue_coupon_on_approve FROM program_guardrails WHERE program_id = ?").bind(pid).first<{ landing_page_json: string; auto_issue_coupon_on_approve: number }>();
    const page = JSON.parse(g!.landing_page_json);
    expect(page.enabled).toBe(false);
    expect(page.hero.title).toBe("Earn 20% for a full year with Acme Cloud");
    expect(g!.auto_issue_coupon_on_approve).toBe(0);

    const bounty = await t.send("POST", "/v1/programs", { name: "Acme B2B", primaryLandingUrl: "https://acme.io", templateId: "b2b_bounty", currency: "EUR" });
    expect(bounty.status).toBe(201);
    expect(await t.db.prepare("SELECT calc_type, flat_amount_minor, initial_rate_bps FROM commission_rules WHERE program_id = ?").bind(bounty.json.data.id).first()).toEqual({
      calc_type: "flat",
      flat_amount_minor: 50_000,
      initial_rate_bps: 0,
    });
    expect(bounty.json.data).toMatchObject({ auto_approve_affiliates: 0, attribution_model: "first_touch", cookie_window_days: 90 });

    // A plain create keeps the old defaults (no template rows written).
    const plain = await t.send("POST", "/v1/programs", { name: "Plain", primaryLandingUrl: "https://acme.io" });
    expect(plain.status).toBe(201);
    expect(await t.db.prepare("SELECT 1 FROM payout_rail_configs WHERE program_id = ?").bind(plain.json.data.id).first()).toBeNull();
    expect(await t.db.prepare("SELECT initial_rate_bps, recurrence_mode FROM commission_rules WHERE program_id = ?").bind(plain.json.data.id).first()).toEqual({ initial_rate_bps: 2000, recurrence_mode: "recurring_lifetime" });
  });

  it("MCP create_program uses the same template path and is refused for a read-only member", async () => {
    const t = await setupApp();
    const mcp = (args: Record<string, unknown>, headers = t.H) =>
      t.send("POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_program", arguments: args } }, headers);
    const ok = await mcp({ name: "Creator Codes", primaryLandingUrl: "https://acme.io", templateId: "creator_coupon" });
    expect(ok.json.result?.isError).toBeFalsy();
    expect(ok.json.result.structuredContent).toMatchObject({ name: "Creator Codes", templateId: "creator_coupon" });
    const prog = await t.db.prepare("SELECT auto_coupon_template, coupon_vs_click_priority, commission_basis FROM programs WHERE name = 'Creator Codes'").first();
    expect(prog).toEqual({ auto_coupon_template: "{HANDLE}15", coupon_vs_click_priority: "coupon_wins", commission_basis: "net_proceeds" }); // app-store fees come off before commission
    const bad = await mcp({ name: "X", primaryLandingUrl: "https://acme.io", templateId: "nope" });
    expect(bad.json.result.isError).toBe(true);
    expect(bad.json.result.structuredContent.error.code).toBe("invalid_arguments");
    const denied = await mcp({ name: "Viewer", primaryLandingUrl: "https://acme.io" }, t.V);
    expect(denied.status === 403 || denied.json.error || denied.json.result?.isError).toBeTruthy();
    expect(await t.db.prepare("SELECT 1 FROM programs WHERE name = 'Viewer'").first()).toBeNull();
  });
});

describe("3. Chargebee connector", () => {
  const basic = (user: string, pass: string) => `Basic ${btoa(`${user}:${pass}`)}`;

  it("checks basic auth in constant time and parses the documented events", () => {
    expect(verifyChargebeeBasicAuth(basic("openfiliate", "s3cret-password-123"), "openfiliate:s3cret-password-123")).toBe(true);
    expect(verifyChargebeeBasicAuth(basic("openfiliate", "wrong"), "openfiliate:s3cret-password-123")).toBe(false);
    expect(verifyChargebeeBasicAuth(null, "openfiliate:s3cret-password-123")).toBe(false);
    expect(verifyChargebeeBasicAuth("Bearer abc", "openfiliate:s3cret-password-123")).toBe(false);
    const ev = parseChargebeeWebhook({
      id: "ev_1",
      event_type: "payment_succeeded",
      occurred_at: 1_765_000_000,
      content: {
        transaction: { id: "txn_1", amount: 5900, currency_code: "usd" },
        invoice: { id: "inv_1", total: 5900, tax: 900, currency_code: "USD", recurring: true, first_invoice: false, subscription_id: "sub_1", line_items: [{ entity_id: "pro-monthly" }] },
        customer: { id: "cus_1", email: "b@x.io", cf_of_click_id: "of_clk_abc" },
        subscription: { id: "sub_1", coupons: [{ coupon_id: "launch", coupon_code: "maya20" }] },
      },
    });
    expect(ev).toMatchObject({ kind: "payment_succeeded", eventKind: "renewal", externalOrderId: "inv_1", alternateOrderId: "txn_1", grossAmountMinor: 5900, taxAmountMinor: 900, clickId: "clk_abc", couponCode: "MAYA20", skuCode: "pro-monthly", customerExternalId: "cus_1" });
    expect(parseChargebeeWebhook({ id: "ev_2", event_type: "invoice_generated", content: { invoice: { id: "inv_2", status: "payment_due", total: 100 } } })).toMatchObject({ kind: "noop" });
    const cn = parseChargebeeWebhook({ id: "ev_3", event_type: "credit_note_created", content: { credit_note: { id: "cn_1", reference_invoice_id: "inv_1", total: 2000, currency_code: "USD" } } });
    const refunded = parseChargebeeWebhook({ id: "ev_4", event_type: "payment_refunded", content: { transaction: { id: "txn_r", amount: 2000, currency_code: "USD", linked_credit_notes: [{ cn_id: "cn_1", cn_reference_invoice_id: "inv_1" }] } } });
    expect(cn).toMatchObject({ kind: "refund_or_dispute", externalEventId: "chargebee_cn_cn_1", externalOrderId: "inv_1", refundAmountMinor: 2000 });
    expect(refunded).toMatchObject({ kind: "refund_or_dispute", externalEventId: "chargebee_cn_cn_1", externalOrderId: "inv_1" });
  });

  it("end to end: issues credentials once, refuses bad auth, credits sales and renewals once, claws back a credit note once", async () => {
    const t = await setupApp();
    const { programId, affiliateId } = await makeProgram(t, "cb");
    const weak = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", webhookSecret: "user:short" });
    expect(weak.status).toBe(400);
    const conn = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee" });
    expect(conn.status).toBe(201);
    const { username, password } = conn.json.data.basicAuth as { username: string; password: string };
    expect(username).toBe("openfiliate");
    expect(password.length).toBeGreaterThanOrEqual(24);
    const ingest = new URL(conn.json.data.ingestUrl as string).pathname;
    // Saving again (e.g. switching live/test) never re-shows or changes the password.
    const again = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", config: { envMode: "live" } });
    expect(again.json.data.basicAuth).toBeUndefined();

    const deliver = (payload: unknown, auth: string | null = basic(username, password)) =>
      t.call(ingest, { method: "POST", headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) }, body: JSON.stringify(payload) });
    const clickedAt = Date.now() - 3600_000;
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_cb', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(programId, affiliateId, clickedAt, clickedAt + 30 * 86_400_000)
      .run();
    const firstPayment = {
      id: "ev_cb_pay_1",
      event_type: "payment_succeeded",
      occurred_at: Math.floor(Date.now() / 1000),
      content: {
        transaction: { id: "txn_cb_1", amount: 10_000, currency_code: "USD" },
        invoice: { id: "inv_cb_1", status: "paid", total: 10_000, tax: 0, currency_code: "USD", recurring: true, first_invoice: true, subscription_id: "sub_cb" },
        customer: { id: "cus_cb", email: "buyer@shop.io", meta_data: { of_click_id: "clk_cb" } },
        subscription: { id: "sub_cb", status: "active" },
      },
    };
    expect((await deliver(firstPayment, null)).status).toBe(401);
    expect((await deliver(firstPayment, basic(username, "not-the-password-at-all"))).status).toBe(401);
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM conversions").first<{ n: number }>()).toEqual({ n: 0 });

    const ok = await deliver(firstPayment);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ received: true, provider: "chargebee", attributed: true });
    // Retried delivery, and the same invoice reported again as invoice_generated: still one sale.
    expect(await (await deliver(firstPayment)).json()).toMatchObject({ duplicate: true });
    await deliver({ ...firstPayment, id: "ev_cb_inv_1", event_type: "invoice_generated" });
    // Renewal for the same customer, no click in the payload: credited to the same partner.
    await deliver({
      ...firstPayment,
      id: "ev_cb_pay_2",
      content: {
        transaction: { id: "txn_cb_2", amount: 10_000, currency_code: "USD" },
        invoice: { id: "inv_cb_2", status: "paid", total: 10_000, tax: 0, currency_code: "USD", recurring: true, first_invoice: false, subscription_id: "sub_cb" },
        customer: { id: "cus_cb", email: "buyer@shop.io" },
      },
    });
    const convs = (await t.db.prepare("SELECT external_order_id, event_kind, affiliate_id, env_mode FROM conversions ORDER BY created_at").all()).results;
    expect(convs).toEqual([
      { external_order_id: "inv_cb_1", event_kind: "initial", affiliate_id: affiliateId, env_mode: "live" },
      { external_order_id: "inv_cb_2", event_kind: "renewal", affiliate_id: affiliateId, env_mode: "live" },
    ]);

    // A credit note and the refund paid from it claw back once.
    await deliver({ id: "ev_cb_cn", event_type: "credit_note_created", occurred_at: Math.floor(Date.now() / 1000), content: { credit_note: { id: "cn_cb_1", reference_invoice_id: "inv_cb_1", total: 4000, currency_code: "USD", type: "refundable", status: "refund_due" } } });
    await deliver({ id: "ev_cb_refund", event_type: "payment_refunded", occurred_at: Math.floor(Date.now() / 1000), content: { transaction: { id: "txn_cb_r", amount: 4000, currency_code: "USD", reference_transaction_id: "txn_cb_1", linked_credit_notes: [{ cn_id: "cn_cb_1", cn_reference_invoice_id: "inv_cb_1" }] } } });
    // (`intent:` rows are the refund's own write-ahead marker, not a second refund.)
    const refunds = (await t.db.prepare("SELECT refund_amount_minor FROM refund_events WHERE idempotency_key NOT LIKE 'intent:%'").all()).results;
    expect(refunds).toEqual([{ refund_amount_minor: 4000 }]);
    expect(await t.db.prepare("SELECT refunded_amount_minor FROM conversions WHERE external_order_id = 'inv_cb_1'").first()).toEqual({ refunded_amount_minor: 4000 });
  });

  it("a connector for a Chargebee test site records test-mode sales only", async () => {
    const t = await setupApp();
    const { programId, affiliateId } = await makeProgram(t, "cbtest");
    // A partner of the test site (test-mode data is kept apart from live data).
    await t.db.prepare("UPDATE affiliates SET env_mode = 'test' WHERE id = ?").bind(affiliateId).run();
    const conn = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", config: { envMode: "test" } });
    const { username, password } = conn.json.data.basicAuth as { username: string; password: string };
    const res = await t.call(new URL(conn.json.data.ingestUrl as string).pathname, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: basic(username, password) },
      body: JSON.stringify({
        id: "ev_cbt_1",
        event_type: "payment_succeeded",
        occurred_at: Math.floor(Date.now() / 1000),
        content: {
          invoice: { id: "inv_cbt_1", total: 5000, currency_code: "USD", recurring: false },
          customer: { id: "cus_cbt", cf_of_referral_handle: "mayacbtest" },
        },
      }),
    });
    expect(res.status).toBe(200);
    expect(await t.db.prepare("SELECT env_mode, affiliate_id FROM conversions WHERE external_order_id = 'inv_cbt_1'").first()).toEqual({ env_mode: "test", affiliate_id: affiliateId });
  });
});

describe("4. review follow-ups", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("a template never switches on automatic payouts without payouts:execute; an explicit schedule needs it", async () => {
    const t = await setupApp();
    const key = await t.send("POST", "/v1/api-keys", { keyType: "secret", label: "programs", envMode: "live", scopes: ["programs:read", "programs:write"] });
    expect(key.status).toBeLessThan(300);
    const K = { "Content-Type": "application/json", Authorization: `Bearer ${key.json.key}` };
    const mode = async (pid: string) =>
      (await t.db.prepare("SELECT execution_mode, schedule_frequency FROM payout_rail_configs WHERE program_id = ?").bind(pid).first()) as Record<string, unknown> | null;

    // Attack: a programs:write-only key sets the payout schedule explicitly -> refused, nothing created.
    const explicit = await t.send("POST", "/v1/programs", { name: "Sched", primaryLandingUrl: "https://acme.io", payoutScheduleFrequency: "weekly" }, K);
    expect(explicit.status).toBe(403);
    expect(explicit.json.error.code).toBe("insufficient_api_key_scope");
    expect(explicit.json.error.message).toContain("payouts:execute");
    expect(await t.db.prepare("SELECT 1 FROM programs WHERE name = 'Sched'").first()).toBeNull();

    // The same key with a template: the program is created, payouts start as a CSV export.
    const tpl = await t.send("POST", "/v1/programs", { name: "Tpl Key", primaryLandingUrl: "https://acme.io", templateId: "saas_recurring" }, K);
    expect(tpl.status).toBe(201);
    expect(await mode(tpl.json.data.id)).toEqual({ execution_mode: "manual_export", schedule_frequency: "monthly_1st" });
    expect(tpl.json.payoutSettings).toMatchObject({ executionMode: "manual_export", scheduleFrequency: "monthly_1st" });
    expect(tpl.json.payoutSettings.note).toContain("payouts:execute");

    // Legitimate: the owner (payouts:execute, plan allows it) keeps the engine's payout mode and may set a schedule.
    const owner = await t.send("POST", "/v1/programs", { name: "Tpl Owner", primaryLandingUrl: "https://acme.io", templateId: "saas_recurring", payoutScheduleFrequency: "weekly" });
    expect(owner.status).toBe(201);
    expect(await mode(owner.json.data.id)).toEqual({ execution_mode: "self_managed_api", schedule_frequency: "weekly" });
    expect(owner.json.payoutSettings.note).toBeUndefined();
  });

  it("a template on a plan without automatic payouts saves a CSV export (the payout settings plan check)", async () => {
    const t = await setupApp();
    const ctx = { orgId: "org_default", cellId: "test", envMode: "live", planTier: "starter", billingStatus: "active", actorType: "merchant_user", actorId: "adm_gap_owner" } as const;
    const owner = { actorType: "merchant_user", actorId: "adm_gap_owner", orgId: "org_default", role: "owner", scopes: [] } as const;
    const service = { writeAuditLog: async () => {} } as never;
    const portsFor = (autoPayoutInPlan: boolean) =>
      ({
        payouts: { mode: "cloud_auto_payout" },
        quota: {
          check: async (_c: unknown, feature: string) =>
            feature === "cloud_auto_payout" && !autoPayoutInPlan ? { allowed: false, reason: "Automatic payouts are part of the Pro plan.", upgradeTier: "pro" } : { allowed: true },
        },
      }) as never;
    const starter = await createProgram(t.db, portsFor(false), service, ctx, { name: "Starter", primaryLandingUrl: "https://acme.io", templateId: "saas_recurring" }, { actor: owner });
    expect(starter.ok).toBe(true);
    const sid = (starter.body as { data: { id: string } }).data.id;
    expect(await t.db.prepare("SELECT execution_mode FROM payout_rail_configs WHERE program_id = ?").bind(sid).first()).toEqual({ execution_mode: "manual_export" });
    expect((starter.body as { payoutSettings: { note: string } }).payoutSettings.note).toContain("Pro plan");

    const pro = await createProgram(t.db, portsFor(true), service, ctx, { name: "Pro", primaryLandingUrl: "https://acme.io", templateId: "saas_recurring" }, { actor: owner });
    const pid = (pro.body as { data: { id: string } }).data.id;
    expect(await t.db.prepare("SELECT execution_mode FROM payout_rail_configs WHERE program_id = ?").bind(pid).first()).toEqual({ execution_mode: "cloud_auto_payout" });
  });

  it("saving payout settings without a mode keeps the saved mode (a credential save never switches CSV export to automatic)", async () => {
    const t = await setupApp();
    const created = await t.send("POST", "/v1/programs", { name: "Keep Mode", primaryLandingUrl: "https://acme.io" });
    expect(created.status).toBe(201);
    const id = created.json.data.id as string;
    const modeOf = async () =>
      ((await t.db.prepare("SELECT execution_mode FROM payout_rail_configs WHERE program_id = ?").bind(id).first()) as { execution_mode: string } | null)?.execution_mode;
    const first = await t.send("PUT", `/v1/programs/${id}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "monthly_1st" });
    expect(first.status).toBe(200);
    expect(await modeOf()).toBe("manual_export");
    const again = await t.send("PUT", `/v1/programs/${id}/payout-config`, { scheduleFrequency: "weekly", wiseProfileId: "12345" });
    expect(again.status).toBe(200);
    expect(again.json.executionMode).toBe("manual_export");
    expect(await modeOf()).toBe("manual_export");
  });

  it("checks every value of a repeated URL parameter for paid-social signals", () => {
    expect(detectPaidSocialAdClick("https://acme.io/?ttclid=&ttclid=E.C.P.1")?.platform).toBe("tiktok");
    expect(detectPaidSocialAdClick("https://acme.io/?TTCLID=&ttclid=abc")?.matchedParam).toBe("ttclid");
    expect(detectPaidSocialAdClick("https://acme.io/?utm_medium=email&utm_medium=paid_social&utm_source=google&utm_source=tiktok")?.platform).toBe("tiktok");
    expect(detectPaidSocialAdClick("https://acme.io/?utm_medium=cpc&utm_source=newsletter&utm_source=instagram")?.platform).toBe("meta");
    // Organic traffic with repeated parameters stays organic.
    expect(detectPaidSocialAdClick("https://acme.io/?utm_medium=social&utm_medium=email&utm_source=facebook")).toBeNull();
    expect(detectPaidSocialAdClick("https://acme.io/?ttclid=&ttclid=")).toBeNull();
  });

  it("reads only the documented cf_of_* Chargebee custom fields", () => {
    const sale = (customer: Record<string, unknown>) =>
      parseChargebeeWebhook({ id: "ev_cf", event_type: "payment_succeeded", content: { invoice: { id: "inv_cf", total: 1000, currency_code: "USD" }, customer: { id: "cus_cf", ...customer } } }) as Record<string, unknown>;
    // A merchant's own "How did you hear about us?" fields never pick a partner.
    expect(sale({ cf_ref: "maya", cf_via: "bob", cf_of_cid: "clk_x", cf_of_via: "eve" })).toMatchObject({ referralHandle: null, clickId: null });
    expect(sale({ cf_of_referral_handle: "Maya", cf_of_click_id: "clk_ok", cf_of_coupon_code: "maya20" })).toMatchObject({ referralHandle: "maya", clickId: "clk_ok", couponCode: "MAYA20" });
    // meta_data keeps working as before.
    expect(sale({ meta_data: { via: "maya" } })).toMatchObject({ referralHandle: "maya" });
  });

  it("validates the merged request + template values of the default rule", async () => {
    const t = await setupApp();
    const field = async (body: Record<string, unknown>) => {
      const r = await t.send("POST", "/v1/programs", { name: `V ${Math.random()}`, primaryLandingUrl: "https://acme.io", ...body });
      return [r.status, r.json.error?.errors?.[0]?.field];
    };
    expect(await field({ defaultRateBps: 0 })).toEqual([400, "defaultRateBps"]);
    // The flat template's rate is 0: switching it to percentage without a rate is refused.
    expect(await field({ templateId: "b2b_bounty", defaultCalcType: "percentage" })).toEqual([400, "defaultRateBps"]);
    expect(await field({ templateId: "b2b_bounty", defaultFlatAmountMinor: 0 })).toEqual([400, "defaultFlatAmountMinor"]);
    expect(await field({ recurrenceMode: "recurring_capped" })).toEqual([400, "maxRecurringPayments"]);
    expect(await field({ templateId: "saas_recurring", maxRecurringDays: null })).toEqual([400, "maxRecurringPayments"]);
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM programs").first()).toEqual({ n: 0 });
    // Legitimate merges still work.
    expect((await t.send("POST", "/v1/programs", { name: "Ok1", primaryLandingUrl: "https://acme.io", templateId: "b2b_bounty", defaultCalcType: "percentage", defaultRateBps: 1500 })).status).toBe(201);
    expect((await t.send("POST", "/v1/programs", { name: "Ok2", primaryLandingUrl: "https://acme.io", recurrenceMode: "recurring_capped", maxRecurringPayments: 6 })).status).toBe(201);
  });

  it("Chargebee site names map only to *.chargebee.com", () => {
    expect(chargebeeSiteHost("acme")).toBe("acme.chargebee.com");
    expect(chargebeeSiteHost(" https://Acme-Test.chargebee.com/ ")).toBe("acme-test.chargebee.com");
    for (const bad of ["evil.com", "acme.chargebee.com.evil.com", "169.254.169.254", "a/b", "acme@evil", "-acme", "", "http://acme.chargebee.com"]) {
      expect(chargebeeSiteHost(bad), bad).toBeNull();
    }
  });

  it("with a read-only API key, only Chargebee's own copy of an event is recorded; failures stay retryable", async () => {
    const t = await setupApp();
    const { programId, affiliateId } = await makeProgram(t, "cbkey");
    const conn = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee" });
    const { username, password } = conn.json.data.basicAuth as { username: string; password: string };
    const ingest = new URL(conn.json.data.ingestUrl as string).pathname;
    const auth = `Basic ${btoa(`${username}:${password}`)}`;
    const apiKey = "live_readonly_KEY_123456";

    // A key needs a valid site; the site is never anything but a chargebee.com subdomain.
    expect((await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", chargebeeApiKey: apiKey })).json.error.errors[0].field).toBe("config.chargebeeSite");
    expect((await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", chargebeeApiKey: apiKey, config: { chargebeeSite: "169.254.169.254" } })).status).toBe(400);
    // A viewer can't add one.
    expect((await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", chargebeeApiKey: apiKey, config: { chargebeeSite: "acme" } }, t.V)).status).toBe(403);
    const saved = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", chargebeeApiKey: apiKey, config: { chargebeeSite: "https://acme.chargebee.com" } });
    expect(saved.status).toBe(201);
    expect(saved.json.data).toMatchObject({ chargebeeSite: "acme", hasChargebeeApiKey: true });
    expect(saved.json.data.basicAuth).toBeUndefined();
    // Write-only: shown as set, never returned, never stored in plain text.
    const listed = await t.send("GET", `/v1/connectors?programId=${programId}`);
    expect(listed.json.data.find((c: { provider: string }) => c.provider === "chargebee")).toMatchObject({ chargebeeSite: "acme", hasChargebeeApiKey: true });
    expect(JSON.stringify(listed.json)).not.toContain(apiKey);
    const row = await t.db.prepare("SELECT credentials_enc, config_json FROM billing_connectors WHERE program_id = ?").bind(programId).first<{ credentials_enc: string; config_json: string }>();
    expect(row!.credentials_enc + row!.config_json).not.toContain(apiKey);

    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_cbk', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(programId, affiliateId, Date.now() - 60_000, Date.now() + 86_400_000)
      .run();
    const realEvent = {
      id: "ev_real_1",
      event_type: "payment_succeeded",
      occurred_at: Math.floor(Date.now() / 1000),
      content: {
        invoice: { id: "inv_real_1", status: "paid", total: 10_000, tax: 0, currency_code: "USD", first_invoice: true, recurring: true, subscription_id: "sub_k" },
        customer: { id: "cus_k", meta_data: { of_click_id: "clk_cbk" } },
      },
    };
    const seen: Array<{ url: string; auth: string | null }> = [];
    let chargebeeDown = false;
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.includes("chargebee.com")) return realFetch(input, init);
      seen.push({ url, auth: new Headers(init?.headers).get("Authorization") });
      if (chargebeeDown) throw new TypeError("network down");
      return url.endsWith("/api/v2/events/ev_real_1")
        ? Response.json({ event: realEvent })
        : Response.json({ message: "Sorry, we couldn't find that resource", api_error_code: "resource_not_found" }, { status: 404 });
    });
    const deliver = (payload: unknown) =>
      t.call(ingest, { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth }, body: JSON.stringify(payload) });

    // Attack: valid basic auth but a forged event (unknown id) -> not recorded, answered with a retryable error.
    const forged = await deliver({ ...realEvent, id: "ev_forged", content: { ...realEvent.content, invoice: { ...realEvent.content.invoice, id: "inv_forged", total: 9_999_999 } } });
    expect(forged.status).toBe(502);
    expect((await forged.json()).error.code).toBe("chargebee_event_lookup_failed");
    // Attack: a real event id with a tampered body -> Chargebee's amount is used, not the body's.
    const tampered = await deliver({ ...realEvent, content: { ...realEvent.content, invoice: { ...realEvent.content.invoice, total: 9_999_999 } } });
    expect(tampered.status).toBe(200);
    expect(await t.db.prepare("SELECT external_order_id, gross_amount_minor, affiliate_id FROM conversions").all().then((r) => r.results)).toEqual([
      { external_order_id: "inv_real_1", gross_amount_minor: 10_000, affiliate_id: affiliateId },
    ]);
    expect(seen[0]).toEqual({ url: "https://acme.chargebee.com/api/v2/events/ev_forged", auth: `Basic ${btoa(`${apiKey}:`)}` });
    // Chargebee unreachable -> retryable, nothing recorded from the body.
    chargebeeDown = true;
    const down = await deliver({ ...realEvent, id: "ev_real_2", content: { ...realEvent.content, invoice: { ...realEvent.content.invoice, id: "inv_real_2" } } });
    expect(down.status).toBe(502);
    expect(await t.db.prepare("SELECT COUNT(*) AS n FROM conversions").first()).toEqual({ n: 1 });

    // Removing the key returns to basic-auth-only (the body is used), and the console shows "not set".
    const removed = await t.send("POST", "/v1/connectors", { programId, provider: "chargebee", chargebeeApiKey: "" });
    expect(removed.json.data).toMatchObject({ hasChargebeeApiKey: false });
    const callsBefore = seen.length;
    const plain = await deliver({ ...realEvent, id: "ev_plain", content: { ...realEvent.content, invoice: { ...realEvent.content.invoice, id: "inv_plain", total: 4_000 } } });
    expect(plain.status).toBe(200);
    expect(seen.length).toBe(callsBefore);
    expect(await t.db.prepare("SELECT gross_amount_minor FROM conversions WHERE external_order_id = 'inv_plain'").first()).toEqual({ gross_amount_minor: 4_000 });
  });
});
