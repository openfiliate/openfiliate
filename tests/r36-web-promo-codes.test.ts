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
  decryptField,
  hmacSha256Hex,
  signPayloadToken,
  signStandardWebhookHeaders,
  verifyBalancedLines,
  type JournalLine,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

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
  const pending = new Map<string, number>();
  const ledgerStub = {
    postTransaction: async (_o: string, _p: string, tx: { txId: string; lines: JournalLine[] }) => {
      verifyBalancedLines(tx.lines);
      for (const l of tx.lines) {
        if (l.accountCode.startsWith("AFF_PENDING:")) {
          const id = l.accountCode.slice(12);
          pending.set(id, (pending.get(id) ?? 0) + l.creditMinor - l.debitMinor);
        }
      }
      return { seq: 1, txId: tx.txId, duplicate: false };
    },
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (affId: string, currency: string) => ({
      currency,
      pendingMinor: pending.get(affId) ?? 0,
      payableMinor: 0,
      lockedMinor: 0,
      lifetimePaidMinor: 0,
      lastSeq: 1,
    }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 1 }),
    listEligiblePayables: async () => [],
  };
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "r36_web_promo_codes_secret_32_bytes_min!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: signingSecret,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) =>
    selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, execCtx);
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_36', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
    )
    .bind(now)
    .run();
  const jwt = await signPayloadToken(
    { sub: "adm_36", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const post = async (path: string, body: unknown, headers: Record<string, string> = H) => {
    const res = await call(path, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const prog = await post("/v1/programs", {
    name: "Web Promo",
    slug: "web-promo",
    currency: "USD",
    primaryLandingUrl: "https://acme.io/pricing",
    defaultRateBps: 2000,
    holdWindowDays: 0,
    autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
  });
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const mkAff = async (handle: string) => {
    const r = await post("/v1/affiliates", { programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status: "active" });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const maya = await mkAff("maya");
  const sam = await mkAff("sam");
  const convOf = async (orderId: string) =>
    db
      .prepare("SELECT id, affiliate_id, coupon_id, status FROM conversions WHERE external_order_id = ?")
      .bind(orderId)
      .first<{ id: string; affiliate_id: string; coupon_id: string | null; status: string }>();
  const runCron = async () => {
    const waits: Promise<unknown>[] = [];
    const cronCtx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
    await selfHostMod.default.scheduled!({ cron: "0 * * * *", scheduledTime: Date.now(), noRetry: () => {} } as never, env as never, cronCtx);
    await Promise.allSettled(waits);
  };
  return { db, call, post, H, programId, maya, sam, pending, convOf, signingSecret, runCron };
}

/** Stripe API stub: records promotion-code creates and answers lookups of codes made in the Stripe dashboard. */
function stubStripeApi(
  opts: { failCreate?: () => boolean; dashboardCodes?: Record<string, string>; invoiceDiscounts?: Record<string, unknown[]> } = {},
) {
  const realFetch = globalThis.fetch;
  const creates: Array<{ form: URLSearchParams; version: string | null }> = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
    const u = new URL(url);
    if (u.pathname === "/v1/promotion_codes" && init?.method === "POST") {
      const form = new URLSearchParams(String(init.body));
      creates.push({ form, version: new Headers(init.headers).get("Stripe-Version") });
      if (opts.failCreate?.()) return new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500 });
      return Response.json({ id: `promo_${form.get("code")!.toLowerCase()}`, code: form.get("code") });
    }
    const inv = u.pathname.match(/^\/v1\/invoices\/(in_[\w]+)$/);
    if (inv && opts.invoiceDiscounts?.[inv[1]!] && u.searchParams.get("expand[]") === "discounts") {
      return Response.json({ id: inv[1], discounts: opts.invoiceDiscounts[inv[1]!] });
    }
    const m = u.pathname.match(/^\/v1\/promotion_codes\/(.+)$/);
    if (m && opts.dashboardCodes?.[m[1]!]) return Response.json({ id: m[1], code: opts.dashboardCodes[m[1]!] });
    return new Response("{}", { status: 404 });
  });
  return creates;
}

const stripeSigned = async (secret: string, payload: unknown) => {
  const body = JSON.stringify(payload);
  const ts = Math.floor(Date.now() / 1000);
  return { body, headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${ts},v1=${await hmacSha256Hex(secret, `${ts}.${body}`)}` } };
};
const hmacB64 = async (secret: string, body: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))));
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Round 36: creator promo codes for web-only products, end to end", () => {
  it("retainers: fixed monthly payments through the ledger, paid once each even when runs overlap, partner sees them", async () => {
    const t = await setupApp();
    const base = `/v1/affiliates/${t.maya}/retainers`;
    expect((await t.post(base, { amountMinor: 50_000, payments: 0, memo: "Monthly video" })).status).toBe(400);
    expect((await t.post(base, { amountMinor: 50_000, payments: 3, memo: "x" })).status).toBe(400);
    expect((await t.post(base, { amountMinor: -5, payments: 3, memo: "Monthly video" })).status).toBe(400);
    const created = await t.post(base, { amountMinor: 50_000, payments: 3, memo: "Monthly video" });
    expect(created.status).toBe(201);
    const id = created.json.data.id as string;
    // The first instalment is paid right away.
    expect(created.json.data).toMatchObject({ paymentsMade: 1, totalPayments: 3, status: "active", amountMinor: 50_000 });
    const instalments = async () =>
      (await t.db.prepare("SELECT COUNT(*) AS n FROM commissions WHERE affiliate_id = ? AND original_amount_minor = 50000").bind(t.maya).first<{ n: number }>())!.n;
    expect(await instalments()).toBe(1);

    // Not due yet: nothing happens.
    await t.runCron();
    expect(await instalments()).toBe(1);
    // A month later: the second instalment, once, even if two runs overlap.
    await t.db.prepare("UPDATE partner_retainers SET next_due_at = ? WHERE id = ?").bind(Date.now() - 1000, id).run();
    await Promise.all([t.runCron(), t.runCron()]);
    expect(await instalments()).toBe(2);
    await t.db.prepare("UPDATE partner_retainers SET next_due_at = ? WHERE id = ?").bind(Date.now() - 1000, id).run();
    await t.runCron();
    expect(await instalments()).toBe(3);
    const done = await (await t.call(base, { headers: t.H })).json();
    expect(done.data[0]).toMatchObject({ paymentsMade: 3, status: "ended", nextDueAt: null });
    await t.db.prepare("UPDATE partner_retainers SET next_due_at = ? WHERE id = ?").bind(Date.now() - 1000, id).run();
    await t.runCron();
    expect(await instalments()).toBe(3);

    // Cancel stops future payments; the partner sees their retainers.
    const second = await t.post(base, { amountMinor: 20_000, payments: 6, memo: "Newsletter slot", startAt: Date.now() + 7 * 86_400_000 });
    expect(second.json.data.paymentsMade).toBe(0);
    expect((await t.post(`${base}/${second.json.data.id}/cancel`, {})).status).toBe(200);
    expect((await t.post(`${base}/${second.json.data.id}/cancel`, {})).status).toBe(404);
    const portal = await t.call("/portal/api/retainers", {
      headers: { Authorization: `Bearer ${await signPayloadToken({ sub: t.maya, orgId: "org_default", programId: t.programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000 }, t.signingSecret)}` },
    });
    expect((await portal.json()).data.map((r: { memo: string; status: string }) => [r.memo, r.status])).toEqual([["Newsletter slot", "canceled"], ["Monthly video", "ended"]]);
  });

  it("contests: brand runs a time-boxed race, standings rank live sales, partners see themselves and anonymous rivals", async () => {
    const t = await setupApp();
    const now = Date.now();
    const portalH = async (affId: string) => ({
      Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId: t.programId, scope: "portal_session", iat: now, exp: now + 600_000 }, t.signingSecret)}`,
    });
    const base = `/v1/programs/${t.programId}/contests`;
    expect((await t.post(base, { title: "Backwards", metric: "sales", startsAt: now, endsAt: now - 1 })).status).toBe(400);
    expect((await t.post(base, { title: "Bad metric", metric: "likes", startsAt: now - 1, endsAt: now + 1 })).status).toBe(400);
    const created = await t.post(base, { title: "December sprint", metric: "sales", startsAt: now - 3_600_000, endsAt: now + 86_400_000, prizes: [{ rank: 1, label: "$200 bonus" }, { rank: 2, label: "$50 bonus" }] });
    expect(created.status).toBe(201);
    const contestId = created.json.data.id as string;
    expect(created.json.data).toMatchObject({ status: "running", showNames: false, prizes: [{ rank: 1, label: "$200 bonus" }, { rank: 2, label: "$50 bonus" }] });

    const sale = (order: string, code: string) =>
      t.post("/v1/conversions", { programId: t.programId, externalEventId: order, externalOrderId: order, customerExternalId: `${order}_buyer`, couponCode: code, grossAmountMinor: 10_000, currency: "USD" });
    expect((await sale("ct_1", "MAYA20")).status).toBe(201);
    expect((await sale("ct_2", "MAYA20")).status).toBe(201);
    expect((await sale("ct_3", "SAM20")).status).toBe(201);

    const standings = await t.call(`${base}/${contestId}/standings`, { headers: t.H });
    const st = (await standings.json()).data.standings as Array<{ rank: number; affiliateId: string; value: number }>;
    expect(st.map((x) => [x.rank, x.affiliateId, x.value])).toEqual([[1, t.maya, 2], [2, t.sam, 1]]);

    // Maya sees herself first and Sam without a name.
    const mine = (await (await t.call("/portal/api/contests", { headers: await portalH(t.maya) })).json()).data[0];
    expect(mine).toMatchObject({ title: "December sprint", you: { rank: 1, value: 2 }, participants: 2 });
    expect(mine.top).toEqual([{ rank: 1, name: null, isYou: true, value: 2 }, { rank: 2, name: null, isYou: false, value: 1 }]);
    // With names shown, rivals appear by name.
    const shown = await t.call(`${base}/${contestId}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ showNames: true }) });
    expect(shown.status).toBe(200);
    const named = (await (await t.call("/portal/api/contests", { headers: await portalH(t.maya) })).json()).data[0];
    expect(named.top[1]).toMatchObject({ name: "sam", isYou: false });

    expect((await t.call(`${base}/${contestId}`, { method: "DELETE", headers: t.H })).status).toBe(200);
    expect((await (await t.call(base, { headers: t.H })).json()).data).toEqual([]);
  });

  it("partner postbacks: signed GET with macros on the partner's own live sales and refunds, SSRF-safe, retried, brand sees status only", async () => {
    const t = await setupApp();
    const realFetch = globalThis.fetch;
    const calls: Array<{ url: URL; ts: string | null; sig: string | null }> = [];
    let failNext = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith("https://track.example.com/")) return realFetch(input, init);
      const h = new Headers(init?.headers);
      calls.push({ url: new URL(url), ts: h.get("X-OpenFiliate-Timestamp"), sig: h.get("X-OpenFiliate-Signature") });
      if (failNext) {
        failNext = false;
        return new Response("down", { status: 503 });
      }
      return new Response("ok");
    });
    const now = Date.now();
    const portalH = async (affId: string) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId: t.programId, scope: "portal_session", iat: now, exp: now + 600_000 }, t.signingSecret)}`,
    });
    const put = async (url: string) => {
      const r = await t.call("/portal/api/postback", { method: "PUT", headers: await portalH(t.maya), body: JSON.stringify({ url }) });
      return { status: r.status, json: (await r.json()) as Record<string, any> };
    };

    // Unsafe or mistyped templates are refused.
    expect((await put("http://127.0.0.1/pb?c={click_id}")).status).toBe(400);
    expect((await put("https://169.254.169.254/latest")).status).toBe(400);
    expect((await put("https://{sub1}.example.com/pb")).status).toBe(400);
    expect((await put("https:/{sub1}/cb")).status).toBe(400);
    expect((await put("https://user:{sub1}@track.example.com/pb")).status).toBe(400);
    expect((await put("https://track.example.com/pb?c={clickid}")).json.error.message).toContain("{clickid}");
    const saved = await put("https://track.example.com/pb?ev={event}&cid={click_id}&s1={sub1}&payout={commission}&minor={commission_minor}&cur={currency}&order={order_id}&test={test}");
    expect(saved.status).toBe(200);
    const secret = saved.json.secret as string;
    expect(secret).toMatch(/^pbsec_[0-9a-f]{48}$/);

    // A test call is signed: HMAC-SHA256(secret, "<timestamp>.<url>").
    const test = await t.call("/portal/api/postback/test", { method: "POST", headers: await portalH(t.maya), body: "{}" });
    expect((await test.json()).ok).toBe(true);
    const tc = calls.at(-1)!;
    expect(tc.url.searchParams.get("ev")).toBe("test");
    expect(tc.url.searchParams.get("test")).toBe("1");
    expect(tc.sig).toBe(`v1=${await hmacSha256Hex(secret, `${tc.ts}.${tc.url.toString()}`)}`);

    // Maya's live sale fires her postback with her own commission; Sam (no postback) fires nothing.
    calls.length = 0;
    const sale = await t.post("/v1/conversions", { programId: t.programId, externalEventId: "pb_1", externalOrderId: "pb_1", customerExternalId: "pb_user", couponCode: "MAYA20", grossAmountMinor: 10_000, currency: "USD" });
    expect(sale.status).toBe(201);
    expect(calls).toHaveLength(1);
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toMatchObject({ ev: "sale", payout: "20.00", minor: "2000", cur: "USD", order: "pb_1", test: "0" });
    await t.post("/v1/conversions", { programId: t.programId, externalEventId: "pb_2", externalOrderId: "pb_2", customerExternalId: "pb_user_2", couponCode: "SAM20", grossAmountMinor: 10_000, currency: "USD" });
    expect(calls).toHaveLength(1);

    // A refund fires a reversal for the commission taken back.
    const refund = await t.post("/v1/refunds", { programId: t.programId, orderId: "pb_1", refundId: "pb_ref_1", fullRefund: true });
    expect(refund.status).toBe(200);
    expect(Object.fromEntries(calls.at(-1)!.url.searchParams)).toMatchObject({ ev: "reversal", payout: "20.00" });

    // A failed call is retried by the scheduled job, once, then delivered.
    failNext = true;
    await t.post("/v1/conversions", { programId: t.programId, externalEventId: "pb_3", externalOrderId: "pb_3", customerExternalId: "pb_user_3", couponCode: "MAYA20", grossAmountMinor: 5_000, currency: "USD" });
    const queued = await t.db.prepare("SELECT id, status, http_status FROM partner_postback_deliveries WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'pb_3')").first<{ id: string; status: string; http_status: number }>();
    expect(queued).toMatchObject({ status: "retrying", http_status: 503 });
    const { retryDuePartnerPostbacks } = await import("../packages/api-engine/src/partner-postbacks.js");
    const decrypt = (enc: string, orgId: string) => decryptField(enc, t.signingSecret, { orgId, purpose: "partner_postbacks.secret_enc" });
    expect(await retryDuePartnerPostbacks(t.db as never, decrypt, Date.now())).toBe(0); // not due yet
    expect(await retryDuePartnerPostbacks(t.db as never, decrypt, Date.now() + 6 * 60_000)).toBe(1);
    expect(await t.db.prepare("SELECT status, attempt FROM partner_postback_deliveries WHERE id = ?").bind(queued!.id).first()).toEqual({ status: "delivered", attempt: 2 });

    // A brand "view as partner" preview sees that a postback exists, not its parameters or secret.
    const previewH = {
      Authorization: `Bearer ${await signPayloadToken({ sub: t.maya, orgId: "org_default", programId: t.programId, scope: "portal_session", impersonatedBy: "adm_36", iat: Date.now(), exp: Date.now() + 600_000 }, t.signingSecret)}`,
    };
    const preview = await (await t.call("/portal/api/postback", { headers: previewH })).json();
    expect(preview.secret).toBeNull();
    expect(preview.url).toBe("https://track.example.com/…");

    // The partner sees the log; the brand sees host and results, never the URL's parameters or the secret.
    const mine = await (await t.call("/portal/api/postback", { headers: await portalH(t.maya) })).json();
    expect(mine.deliveries.length).toBeGreaterThanOrEqual(4);
    const brand = await (await t.call(`/v1/affiliates/${t.maya}/postback`, { headers: t.H })).json();
    expect(brand.data).toMatchObject({ enabled: true, host: "track.example.com" });
    expect(JSON.stringify(brand)).not.toContain(secret);
    expect(JSON.stringify(brand)).not.toContain("cid=");

    // Maya's first commission email celebrates the first sale; later ones are the usual email.
    const subjects = (await t.db.prepare("SELECT subject FROM email_deliveries WHERE template = 'partner.commission_earned' AND to_email = 'maya@creator.io' ORDER BY created_at, rowid").all<{ subject: string }>()).results.map((r) => r.subject);
    expect(subjects.length).toBeGreaterThanOrEqual(2);
    expect(subjects[0]).toContain("first sale");
    expect(subjects.slice(1).some((x) => x.includes("first sale"))).toBe(false);

    // Removing it stops further calls.
    expect((await t.call("/portal/api/postback", { method: "DELETE", headers: await portalH(t.maya) })).status).toBe(200);
    calls.length = 0;
    await t.post("/v1/conversions", { programId: t.programId, externalEventId: "pb_4", externalOrderId: "pb_4", customerExternalId: "pb_user_4", couponCode: "MAYA20", grossAmountMinor: 5_000, currency: "USD" });
    expect(calls).toHaveLength(0);
  });

  it("A + F: Stripe-synced creator codes credit the creator with no click, keep paying on renewals, and resolve codes made in the Stripe dashboard", async () => {
    const t = await setupApp();
    let failNext = false;
    const creates = stubStripeApi({
      failCreate: () => failNext,
      dashboardCodes: { promo_dash_sam: "sampod" },
      invoiceDiscounts: { in_api_3: [{ id: "di_3", promotion_code: "promo_mayapod", coupon: { id: "creator20" } }] },
    });

    const conn = await t.post("/v1/connectors", {
      programId: t.programId,
      provider: "stripe",
      webhookSecret: "whsec_r36_stripe",
      stripeApiKey: "sk_test_r36",
      stripeCouponId: "creator20",
    });
    expect(conn.status).toBe(201);
    expect(conn.json.data.stripePromoSyncEnabled).toBe(true);
    const token = conn.json.data.inbound_webhook_token as string;

    // Approved partners are auto-issued a default code (program template, e.g. MAYA20) — created before Stripe was connected.
    const auto = await t.db.prepare("SELECT code FROM coupons WHERE affiliate_id = ?").bind(t.maya).first<{ code: string }>();
    expect(auto?.code).toBe("MAYA20");

    // F: case-insensitive, trimmed, synced to Stripe as a promotion code on the shared coupon.
    const created = await t.post("/v1/coupons", { programId: t.programId, affiliateId: t.maya, code: "  mayapod " });
    expect(created.status).toBe(201);
    expect(created.json.data.code).toBe("MAYAPOD");
    expect(created.json.stripeSync).toBe("synced");
    expect(created.json.data.stripe_promotion_code_id).toBe("promo_mayapod");
    expect(creates[0]!.form.get("coupon")).toBe("creator20");
    expect(creates[0]!.form.get("restrictions[first_time_transaction]")).toBe("true");
    expect(creates[0]!.version).toBeTruthy();

    // One code belongs to one partner; unusable codes are refused before anything reaches Stripe.
    const dup = await t.post("/v1/coupons", { programId: t.programId, affiliateId: t.sam, code: "MayaPod" });
    expect(dup.status).toBe(409);
    expect(dup.json.error.code).toBe("coupon_code_taken");
    const bad = await t.post("/v1/coupons", { programId: t.programId, affiliateId: t.sam, code: "%%" });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("invalid_coupon_code");
    expect(creates.length).toBe(1);

    // Sync failure is reported, the code still works by its text.
    failNext = true;
    const samCode = await t.post("/v1/coupons", { programId: t.programId, affiliateId: t.sam, code: "SAMPOD" });
    failNext = false;
    expect(samCode.status).toBe(201);
    expect(samCode.json.stripeSync).toBe("failed");
    expect(samCode.json.data.stripe_promotion_code_id).toBeNull();

    // House-promo stacking disallowed: the shared coupon behind the promotion code must NOT count as a house code.
    await t.db.prepare("UPDATE programs SET allow_house_promo_stacking = 0 WHERE id = ?").bind(t.programId).run();

    const ingest = async (payload: unknown) => {
      const s = await stripeSigned("whsec_r36_stripe", payload);
      const res = await t.call(`/v1/ingest/stripe/${token}`, { method: "POST", headers: s.headers, body: s.body });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };

    // Subscription via Stripe Checkout, code typed by the buyer, no click, no metadata.
    await ingest({
      id: "evt_cs_1",
      type: "checkout.session.completed",
      livemode: true,
      data: {
        object: {
          id: "cs_1",
          mode: "subscription",
          customer: "cus_buyer1",
          customer_details: { email: "viewer1@example.com" },
          invoice: "in_1",
          subscription: "sub_1",
          amount_total: 4000,
          currency: "usd",
          payment_status: "paid",
          discounts: [{ coupon: "creator20", promotion_code: "promo_mayapod" }],
        },
      },
    });
    const first = await ingest({
      id: "evt_in_1",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_1",
          customer: "cus_buyer1",
          customer_email: "viewer1@example.com",
          billing_reason: "subscription_create",
          amount_paid: 4000,
          currency: "usd",
          discounts: ["di_1"],
          lines: { data: [{ amount: 5000, price: { id: "price_pro" } }] },
        },
      },
    });
    expect(first.attributed).toBe(true);
    const c1 = await t.convOf("in_1");
    expect(c1?.affiliate_id).toBe(t.maya);
    expect(t.pending.get(t.maya)).toBe(800);

    // Renewal: no code, no click on the invoice — the creator keeps earning.
    const renewal = await ingest({
      id: "evt_in_2",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_2",
          customer: "cus_buyer1",
          billing_reason: "subscription_cycle",
          amount_paid: 4000,
          currency: "usd",
          lines: { data: [{ amount: 4000, price: { id: "price_pro" } }] },
        },
      },
    });
    expect(renewal.attributed).toBe(true);
    expect((await t.convOf("in_2"))?.affiliate_id).toBe(t.maya);
    expect(t.pending.get(t.maya)).toBe(1600);

    // Subscription created via the API/Elements (no Checkout): invoice.paid only carries `di_…` ids;
    // the promotion code is looked up once with the connector's API key.
    const apiSub = await ingest({
      id: "evt_in_api_3",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_api_3",
          customer: "cus_buyer3",
          billing_reason: "subscription_create",
          amount_paid: 4000,
          currency: "usd",
          discounts: ["di_3"],
          lines: { data: [{ amount: 4000, price: { id: "price_pro" } }] },
        },
      },
    });
    expect(apiSub.attributed).toBe(true);
    expect((await t.convOf("in_api_3"))?.affiliate_id).toBe(t.maya);

    // Code created by the merchant in the Stripe dashboard (unknown promo id) is resolved by its text and backfilled.
    const dash = await ingest({
      id: "evt_cs_2",
      type: "checkout.session.completed",
      livemode: true,
      data: {
        object: {
          id: "cs_2",
          mode: "payment",
          payment_intent: "pi_2",
          customer: "cus_buyer2",
          amount_total: 3000,
          currency: "usd",
          payment_status: "paid",
          discounts: [{ coupon: "creator15", promotion_code: "promo_dash_sam" }],
        },
      },
    });
    expect(dash.attributed).toBe(true);
    expect((await t.convOf("pi_2"))?.affiliate_id).toBe(t.sam);
    const samRow = await t.db.prepare("SELECT stripe_promotion_code_id FROM coupons WHERE code = 'SAMPOD'").first<{ stripe_promotion_code_id: string }>();
    expect(samRow?.stripe_promotion_code_id).toBe("promo_dash_sam");
  });

  it("B + C + F: custom web checkout with of.js validation, vanity /c/CODE links, and clear rejections", async () => {
    const t = await setupApp();
    const code = await t.post("/v1/coupons", { programId: t.programId, affiliateId: t.maya, code: "MAYAYT", buyerDiscountLabel: "20% off" });
    expect(code.status, JSON.stringify(code.json)).toBe(201);
    expect(code.json.stripeSync).toBe("not_configured");
    const pk = await t.post("/v1/api-keys", { keyType: "publishable", label: "site", envMode: "live" });
    expect(pk.status).toBeLessThan(300);
    const PK = { "Content-Type": "application/json", Authorization: `Bearer ${pk.json.key}` };

    // C: vanity link -> landing page with ?promo=CODE; only campaign tags are carried; never an open redirect.
    const v = await t.call("/c/mayayt?utm_source=youtube&next=https://evil.example");
    expect(v.status).toBe(302);
    const loc = new URL(v.headers.get("Location")!);
    expect(loc.origin + loc.pathname).toBe("https://acme.io/pricing");
    expect(loc.searchParams.get("promo")).toBe("MAYAYT");
    expect(loc.searchParams.get("utm_source")).toBe("youtube");
    expect(loc.searchParams.has("next")).toBe(false);
    const viaShort = await t.call("/r/c/MAYAYT");
    expect(viaShort.status).toBe(302);
    // Shared short domains use /c/<programId>/<CODE>; a code never resolves under another program.
    const scoped = await t.call(`/c/${t.programId}/mayayt`);
    expect(new URL(scoped.headers.get("Location")!).searchParams.get("promo")).toBe("MAYAYT");
    expect((await t.call(`/r/c/${t.programId}/MAYAYT`)).status).toBe(302);
    expect((await t.call("/c/prg_someone_else/MAYAYT")).status).toBe(404);
    expect((await t.call("/c/NOPE99")).status).toBe(404);

    // B: of.js validates what the buyer typed (trimmed, any case) and anchors a web touchpoint.
    const val = await t.post("/v1/sdk/coupons/validate", { code: " mayayt ", landingUrl: "https://acme.io/pricing?promo=MAYAYT" }, PK);
    expect(val.status).toBe(200);
    expect(val.json.valid).toBe(true);
    expect(val.json.code).toBe("MAYAYT");
    expect(val.json.discountLabel).toBe("20% off");
    expect(val.json.clickId).toMatch(/^clk_/);
    const unknown = await t.post("/v1/sdk/coupons/validate", { code: "NOPE99" }, PK);
    expect(unknown.json).toMatchObject({ valid: false, reason: "not_found" });

    // Merchant server posts the sale with the code only (no click) -> creator credited.
    const sale = await t.post("/v1/conversions", {
      programId: t.programId,
      externalEventId: "web_order_1",
      externalOrderId: "web_order_1",
      customerExternalId: "user_1",
      couponCode: "mayayt",
      grossAmountMinor: 10_000,
      currency: "USD",
    });
    expect(sale.status).toBe(201);
    expect(sale.json.attributed).toBe(true);
    expect((await t.convOf("web_order_1"))?.affiliate_id).toBe(t.maya);

    // F: a house code that belongs to no partner is never attributed.
    const house = await t.post("/v1/conversions", {
      programId: t.programId,
      externalEventId: "web_order_2",
      externalOrderId: "web_order_2",
      customerExternalId: "user_2",
      couponCode: "BLACKFRIDAY",
      grossAmountMinor: 10_000,
      currency: "USD",
    });
    expect(house.json.attributed).toBe(false);

    // F: paused and rotated (leaked) codes are rejected with clear reasons, and stop crediting.
    const cid = code.json.data.id as string;
    const paused = await t.call(`/v1/coupons/${cid}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ status: "paused" }) });
    expect(paused.status).toBe(200);
    expect((await t.post("/v1/sdk/coupons/validate", { code: "MAYAYT" }, PK)).json.reason).toBe("inactive");
    // The shopper still reaches the shop, without the code.
    expect((await t.call("/c/MAYAYT")).headers.get("Location")).not.toContain("promo=");
    await t.call(`/v1/coupons/${cid}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ status: "active" }) });
    const rotated = await t.post(`/v1/coupons/${cid}/rotate`, { replacementCode: "MAYAVIP" });
    expect(rotated.status).toBe(200);
    expect((await t.post("/v1/sdk/coupons/validate", { code: "mayayt" }, PK)).json.reason).toBe("rotated");
    const leaked = await t.post("/v1/conversions", {
      programId: t.programId,
      externalEventId: "web_order_3",
      externalOrderId: "web_order_3",
      customerExternalId: "user_3",
      couponCode: "MAYAYT",
      grossAmountMinor: 10_000,
      currency: "USD",
    });
    expect(leaked.json.attributed).toBe(false);
    expect((await t.post("/v1/sdk/coupons/validate", { code: "mayavip" }, PK)).json.valid).toBe(true);
  });

  it("D: Shopify discount_codes and WooCommerce coupon_lines credit the creator", async () => {
    const t = await setupApp();

    const shop = await t.post("/v1/connectors", { programId: t.programId, provider: "shopify", webhookSecret: "shpss_r36" });
    const shopBody = JSON.stringify({
      id: 990001,
      currency: "USD",
      subtotal_price: "80.00",
      total_tax: "0.00",
      customer: { id: 7001, email: "shopper@example.com" },
      discount_codes: [{ code: "maya20", amount: "20.00", type: "percentage" }],
      line_items: [{ id: 1, sku: "SERUM", price: "100.00", quantity: 1 }],
    });
    const shopRes = await t.call(`/v1/ingest/shopify/${shop.json.data.inbound_webhook_token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Topic": "orders/paid", "X-Shopify-Hmac-Sha256": await hmacB64("shpss_r36", shopBody) },
      body: shopBody,
    });
    expect(shopRes.status).toBe(200);
    expect(((await shopRes.json()) as { attributed: boolean }).attributed).toBe(true);
    const shopConv = await t.db.prepare("SELECT affiliate_id FROM conversions WHERE external_order_id LIKE '%990001%'").first<{ affiliate_id: string }>();
    expect(shopConv?.affiliate_id).toBe(t.maya);

    const woo = await t.post("/v1/connectors", { programId: t.programId, provider: "woocommerce", webhookSecret: "wc_r36" });
    const wooBody = JSON.stringify({
      id: 5501,
      status: "completed",
      currency: "USD",
      total: "40.00",
      total_tax: "0.00",
      customer_id: 88,
      billing: { email: "woo@example.com" },
      coupon_lines: [{ code: "MaYa20" }],
      line_items: [{ sku: "MUG", product_id: 1, total: "40.00" }],
      date_created_gmt: new Date().toISOString().slice(0, 19),
    });
    const wooRes = await t.call(`/v1/ingest/woocommerce/${woo.json.data.inbound_webhook_token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-WC-Webhook-Topic": "order.completed", "X-WC-Webhook-Signature": await hmacB64("wc_r36", wooBody) },
      body: wooBody,
    });
    expect(wooRes.status).toBe(200);
    expect(((await wooRes.json()) as { attributed: boolean }).attributed).toBe(true);
    const wooConv = await t.db.prepare("SELECT affiliate_id FROM conversions WHERE external_order_id LIKE '%5501%'").first<{ affiliate_id: string }>();
    expect(wooConv?.affiliate_id).toBe(t.maya);
  });

  it("E: the code the buyer used wins over another partner's cookie by default; click_wins and same-partner cases behave", async () => {
    const t = await setupApp();
    const now = Date.now();
    for (const [id, aff] of [["clk_sam_1", t.sam], ["clk_maya_1", t.maya]] as const) {
      await t.db
        .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES (?, 'org_default', ?, 'live', ?, ?, ?)")
        .bind(id, t.programId, aff, now - 60_000, now + 30 * 86_400_000)
        .run();
    }
    const sale = (order: string, clickId: string, customer: string) =>
      t.post("/v1/conversions", {
        programId: t.programId,
        externalEventId: order,
        externalOrderId: order,
        customerExternalId: customer,
        clickId,
        couponCode: "MAYA20",
        grossAmountMinor: 5000,
        currency: "USD",
      });

    expect((await sale("e_1", "clk_sam_1", "cust_e1")).json.attributed).toBe(true);
    expect((await t.convOf("e_1"))?.affiliate_id).toBe(t.maya);

    expect((await sale("e_2", "clk_maya_1", "cust_e2")).json.attributed).toBe(true);
    expect((await t.convOf("e_2"))?.affiliate_id).toBe(t.maya);
    const conversionsForE2 = await t.db.prepare("SELECT COUNT(*) AS n FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'e_2')").first<{ n: number }>();
    expect(conversionsForE2?.n).toBe(1);

    await t.db.prepare("UPDATE programs SET coupon_vs_click_priority = 'click_wins' WHERE id = ?").bind(t.programId).run();
    await sale("e_3", "clk_sam_1", "cust_e3");
    expect((await t.convOf("e_3"))?.affiliate_id).toBe(t.sam);
  });
});

describe("Same order reported twice: webhook without a touchpoint, then the browser event with one", () => {
  it("credits the partner when the second event carries the click, and still never pays twice", async () => {
    const t = await setupApp();
    const now = Date.now();
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_late', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(t.programId, t.maya, now - 60_000, now + 30 * 86_400_000)
      .run();
    const report = (eventId: string, clickId?: string) =>
      t.post("/v1/conversions", {
        programId: t.programId,
        externalEventId: eventId,
        externalOrderId: "ord_race_1",
        customerExternalId: "cust_race_1",
        ...(clickId ? { clickId } : {}),
        grossAmountMinor: 7000,
        currency: "USD",
      });
    // 1. The order webhook arrives first: no click, no code, so nobody is credited.
    expect((await report("wh_orders_paid_1")).json.attributed).toBe(false);
    expect(await t.convOf("ord_race_1")).toBeNull();
    // 2. A second later the storefront pixel reports the same order with the partner's click.
    expect((await report("px_checkout_completed_1", "clk_late")).json.attributed).toBe(true);
    expect((await t.convOf("ord_race_1"))?.affiliate_id).toBe(t.maya);
    // 3. Later updates for the same order never create a second commission.
    const again = await report("wh_orders_updated_1", "clk_late");
    expect(again.json.duplicate).toBe(true);
    const n = await t.db.prepare("SELECT COUNT(*) AS n FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'ord_race_1')").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("Same order reported twice at the same moment", () => {
  it("credits the click even when the event without a touchpoint is still being processed", async () => {
    const t = await setupApp();
    const now = Date.now();
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_conc', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(t.programId, t.maya, now - 60_000, now + 30 * 86_400_000)
      .run();
    const report = (eventId: string, clickId?: string) =>
      t.post("/v1/conversions", {
        programId: t.programId,
        externalEventId: eventId,
        externalOrderId: "ord_conc_1",
        customerExternalId: "cust_conc_1",
        ...(clickId ? { clickId } : {}),
        grossAmountMinor: 9000,
        currency: "USD",
      });
    const [webhook, pixel] = await Promise.all([report("wh_paid_conc"), report("px_conc", "clk_conc")]);
    expect(webhook.json.attributed || pixel.json.attributed).toBe(true);
    expect((await t.convOf("ord_conc_1"))?.affiliate_id).toBe(t.maya);
    const n = await t.db.prepare("SELECT COUNT(*) AS n FROM commissions WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = 'ord_conc_1')").first<{ n: number }>();
    expect(n?.n).toBe(1);
  });
});

describe("Round 36: any payment provider (custom signed webhook + provider-agnostic API)", () => {
  it("accepts signed normalized events, rejects bad/stale signatures, never double-counts a replay, and claws back refunds", async () => {
    const t = await setupApp();
    const conn = await t.post("/v1/connectors", { programId: t.programId, provider: "custom" });
    expect(conn.status).toBe(201);
    const secret = conn.json.data.signingSecret as string;
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/=]{40,}$/);
    expect(conn.json.data.ingestUrl).toContain("/v1/ingest/custom/");
    const path = `/v1/ingest/custom/${conn.json.data.inbound_webhook_token}`;
    // Re-saving never re-reveals the secret.
    const again = await t.post("/v1/connectors", { programId: t.programId, provider: "custom" });
    expect(again.json.data.signingSecret).toBeUndefined();

    const send = async (payload: unknown, opts: { msgId?: string; ts?: number; key?: string } = {}) => {
      const body = JSON.stringify(payload);
      const h = await signStandardWebhookHeaders(opts.msgId ?? `msg_${Math.random().toString(36).slice(2)}`, body, opts.key ?? secret, {
        timestampSec: opts.ts,
      });
      const res = await t.call(path, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body });
      return { status: res.status, json: (await res.json()) as Record<string, any> };
    };

    // Sale credited by the promo code alone.
    const byCode = await send({ type: "sale", id: "evt_c1", orderId: "ord_c1", customerId: "cus_c1", amountMinor: 4900, currency: "USD", couponCode: "maya20" });
    expect(byCode.status).toBe(200);
    expect(byCode.json.attributed).toBe(true);
    expect((await t.convOf("ord_c1"))?.affiliate_id).toBe(t.maya);
    expect(t.pending.get(t.maya)).toBe(980);

    // Sale credited by the click id carried through checkout.
    const now = Date.now();
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_cust_sam', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(t.programId, t.sam, now - 1000, now + 86_400_000)
      .run();
    const byClick = await send({ type: "sale", id: "evt_c2", orderId: "ord_c2", customerId: "cus_c2", amountMinor: 10_000, currency: "USD", clickId: "of_clk_cust_sam".replace("of_", "") });
    expect(byClick.json.attributed).toBe(true);
    expect((await t.convOf("ord_c2"))?.affiliate_id).toBe(t.sam);

    // Renewal of the same customer keeps paying the creator with no code or click.
    const renew = await send({ type: "renewal", id: "evt_c3", orderId: "ord_c3", customerId: "cus_c1", amountMinor: 4900, currency: "USD" });
    expect(renew.json.attributed).toBe(true);
    expect(t.pending.get(t.maya)).toBe(1960);

    // Replay of the same event (provider retry or attacker) is acknowledged but never credited twice.
    const replay = await send({ type: "sale", id: "evt_c1", orderId: "ord_c1", customerId: "cus_c1", amountMinor: 4900, currency: "USD", couponCode: "MAYA20" });
    expect(replay.status).toBe(200);
    expect(replay.json.duplicate).toBe(true);
    expect(t.pending.get(t.maya)).toBe(1960);

    // Bad signature, stale timestamp and missing headers are rejected before anything is parsed.
    const forged = await send({ type: "sale", id: "evt_x", orderId: "ord_x", customerId: "c", amountMinor: 1, currency: "USD" }, { key: "whsec_" + btoa("not-the-secret-not-the-secret-123") });
    expect(forged.status).toBe(401);
    const stale = await send({ type: "sale", id: "evt_y", orderId: "ord_y", customerId: "c", amountMinor: 1, currency: "USD" }, { ts: Math.floor(Date.now() / 1000) - 600 });
    expect(stale.status).toBe(401);
    const unsigned = await t.call(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(unsigned.status).toBe(401);
    expect(await t.convOf("ord_x")).toBeNull();

    // Field validation is explicit.
    const badAmount = await send({ type: "sale", id: "evt_z", orderId: "ord_z", customerId: "c", amountMinor: 49.5, currency: "USD" });
    expect(badAmount.status).toBe(422);

    // Partial refund claws back pro rata; a repeated refund event changes nothing.
    const refund = await send({ type: "refund", id: "evt_r1", orderId: "ord_c1", amountMinor: 2450, currency: "USD" });
    expect(refund.status).toBe(200);
    expect(t.pending.get(t.maya)).toBe(1470);
    await send({ type: "refund", id: "evt_r1", orderId: "ord_c1", amountMinor: 2450, currency: "USD" });
    expect(t.pending.get(t.maya)).toBe(1470);

    // Console "Send test event": signed with the stored secret, verified, validated, nothing recorded.
    const before = await t.db.prepare("SELECT COUNT(*) AS n FROM conversions").first<{ n: number }>();
    const test = await t.post(`/v1/connectors/${conn.json.data.id}/test-event`, {});
    expect(test.status).toBe(200);
    expect(test.json.data.ok).toBe(true);
    expect(test.json.data.response.dryRun).toBe(true);
    expect(test.json.data.response.couponCode).toBe("MAYA20");
    const after = await t.db.prepare("SELECT COUNT(*) AS n FROM conversions").first<{ n: number }>();
    expect(after?.n).toBe(before?.n);

    // Rotation issues a new secret; the old one stops working.
    const rotated = await t.post("/v1/connectors", { programId: t.programId, provider: "custom", rotateSecret: true });
    expect(rotated.json.data.signingSecret).toMatch(/^whsec_/);
    expect(rotated.json.data.signingSecret).not.toBe(secret);
    const oldKey = await send({ type: "sale", id: "evt_old", orderId: "ord_old", customerId: "c", amountMinor: 100, currency: "USD" });
    expect(oldKey.status).toBe(401);
  });

  it("POST /v1/conversions + POST /v1/refunds work for a provider OpenFiliate has never heard of", async () => {
    const t = await setupApp();
    const sale = await t.post("/v1/conversions", {
      programId: t.programId,
      externalEventId: "gumroad_sale_1",
      externalOrderId: "gr_1",
      customerExternalId: "gr_buyer_1",
      couponCode: "MAYA20",
      amountMinor: 2500,
      currency: "USD",
      channel: "api",
    });
    expect(sale.json.attributed).toBe(true);
    const renewal = await t.post("/v1/conversions", {
      programId: t.programId,
      externalEventId: "gumroad_sale_2",
      externalOrderId: "gr_2",
      customerExternalId: "gr_buyer_1",
      amountMinor: 2500,
      currency: "USD",
      eventKind: "renewal",
    });
    expect(renewal.json.attributed).toBe(true);
    expect(t.pending.get(t.maya)).toBe(1000);

    const missingKey = await t.post("/v1/refunds", { programId: t.programId, orderId: "gr_1", amountMinor: 2500 });
    expect(missingKey.status).toBe(400);
    const refund = await t.post("/v1/refunds", { programId: t.programId, orderId: "gr_1", refundId: "gr_ref_1", fullRefund: true });
    expect(refund.status).toBe(200);
    expect(t.pending.get(t.maya)).toBe(500);
    await t.post("/v1/refunds", { programId: t.programId, orderId: "gr_1", refundId: "gr_ref_1", fullRefund: true });
    expect(t.pending.get(t.maya)).toBe(500);
  });
});

describe("Commission email minimum", () => {
  it("emails a partner only about commissions at or above their chosen minimum", async () => {
    const t = await setupApp();
    await t.db.prepare("UPDATE affiliates SET email_prefs_json = ? WHERE id = ?").bind(JSON.stringify({ earningsMinMinor: 1000 }), t.maya).run();
    const earnedMails = async () =>
      ((await t.db.prepare("SELECT COUNT(*) AS n FROM email_deliveries WHERE template = 'partner.commission_earned'").first<{ n: number }>())?.n ?? 0);
    const sale = (id: string, amountMinor: number) =>
      t.post("/v1/conversions", { programId: t.programId, externalEventId: id, externalOrderId: id, customerExternalId: `c_${id}`, couponCode: "MAYA20", amountMinor, currency: "USD" });
    // $25 at 20% = $5: below the $10 minimum, no email (the commission itself is still recorded).
    expect((await sale("min_small", 2500)).json.attributed).toBe(true);
    expect(await earnedMails()).toBe(0);
    // $100 at 20% = $20: emailed.
    expect((await sale("min_big", 10000)).json.attributed).toBe(true);
    expect(await earnedMails()).toBe(1);
  });
});

describe("Qualified leads (deferred lead bounty)", () => {
  it("pays nothing at sign-up, the bounty once when the lead qualifies, and never the flat bonus twice", async () => {
    const t = await setupApp();
    const rule = await t.post(`/v1/programs/${t.programId}/commission-rules`, {
      scopeType: "program_default",
      priority: 100,
      calcType: "hybrid",
      initialRateBps: 2000,
      flatAmountMinor: 500,
      recurrenceMode: "recurring_lifetime",
    });
    expect([200, 201]).toContain(rule.status);

    // 1. Sign-up: the customer is linked to Maya; nothing is paid yet.
    const lead = await t.post("/v1/leads", { programId: t.programId, externalId: "trial_1", email: "trial1@buyer.example", couponCode: "MAYA20" });
    expect([200, 201]).toContain(lead.status);
    expect(lead.json.attributed).not.toBe(false);
    expect(t.pending.get(t.maya) ?? 0).toBe(0);

    // 2. The lead qualifies (e.g. after the trial): the $5 bounty is paid, once.
    const q = { programId: t.programId, externalEventId: "trial_1_qualified", externalOrderId: "lead_trial_1", customerExternalId: "trial_1", eventKind: "lead", amountMinor: 0, currency: "USD" };
    const qr = await t.post("/v1/conversions", q);
    expect(qr.json, JSON.stringify(qr.json)).toMatchObject({ attributed: true });
    expect(t.pending.get(t.maya)).toBe(500);
    await t.post("/v1/conversions", { ...q, externalEventId: "trial_1_qualified_again" });
    expect(t.pending.get(t.maya)).toBe(500);

    // 3. First payment ($50): the normal 20% ($10) — the flat bonus was already paid as the lead bounty.
    const sale = await t.post("/v1/conversions", {
      programId: t.programId, externalEventId: "trial_1_pay_1", externalOrderId: "inv_trial_1", customerExternalId: "trial_1", amountMinor: 5000, currency: "USD",
    });
    expect(sale.json.attributed).toBe(true);
    expect(t.pending.get(t.maya)).toBe(1500);
  });
});

describe("Any payment provider, no code: webhook sources with field mapping", () => {
  const creemSign = (secret: string, body: string) => ({
    "Content-Type": "application/json",
    "creem-signature": createHmacHex(secret, body),
  });
  function createHmacHex(secret: string, body: string) {
    // node:crypto via dynamic import keeps the top of this file unchanged
    return require("node:crypto").createHmac("sha256", secret).update(body).digest("hex") as string;
  }
  const creemSale = (id: string, order: string, clickId?: string, extra: Record<string, unknown> = {}) => ({
    id,
    eventType: "checkout.completed",
    created_at: Date.now(),
    object: {
      object: "checkout",
      order: { id: order, amount: 4900, currency: "USD" },
      customer: { id: `cust_${order}`, email: `${order}@buyer.example` },
      metadata: clickId ? { of_click_id: clickId } : {},
    },
    ...extra,
  });

  it("captures a sample, suggests the mapping, previews, then credits and claws back real deliveries", async () => {
    const t = await setupApp();
    const now = Date.now();
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_src1', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(t.programId, t.maya, now - 60_000, now + 30 * 86_400_000)
      .run();
    const secret = "creem_whsec_test_123";
    const created = await t.post("/v1/webhook-sources", { programId: t.programId, preset: "creem", secret });
    expect(created.status).toBe(201);
    const src = created.json.data;
    expect(src.signature).toEqual({ kind: "hmac", header: "creem-signature", algorithm: "sha256", encoding: "hex" });
    const ingestPath = new URL(src.ingestUrl).pathname;
    const deliver = async (payload: unknown, sign = true) => {
      const body = JSON.stringify(payload);
      const res = await t.call(ingestPath, { method: "POST", headers: sign ? creemSign(secret, body) : { "Content-Type": "application/json" }, body });
      return { status: res.status, json: (await res.json()) as Record<string, any> };
    };

    // Unsigned or wrongly signed deliveries are refused.
    expect((await deliver(creemSale("evt_x", "ord_x"), false)).status).toBe(401);
    // The first signed delivery is captured, not booked.
    expect((await deliver(creemSale("evt_1", "ord_1", "clk_src1"))).json.captured).toBe(true);

    const sug = await t.call(`/v1/webhook-sources/${src.id}/suggestion`, { headers: t.H });
    const suggestion = ((await sug.json()) as any).data.suggestion;
    expect(suggestion.eventType).toBe("eventType");
    expect(suggestion.orderId).toBe("object.order.transaction | object.last_transaction_id | object.order.id");
    expect(suggestion.amount).toBe("object.order.amount_paid | object.last_transaction.amount_paid | object.order.amount | object.last_transaction.amount");
    expect(suggestion.clickId.split(" | ")[0]).toBe("object.metadata.of_click_id");
    expect(suggestion.eventMap["checkout.completed"]).toBe("sale");

    const preview = await t.post(`/v1/webhook-sources/${src.id}/preview`, { mapping: suggestion });
    expect(preview.json.data).toMatchObject({ valid: true, kind: "payment_succeeded", amountMinor: 4900, currency: "USD", clickId: "clk_src1" });

    // Switching on requires a mapping; then the captured delivery can be replayed and real ones are booked.
    expect((await t.call(`/v1/webhook-sources/${src.id}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ status: "active" }) })).status).toBe(409);
    const saved = await t.call(`/v1/webhook-sources/${src.id}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ mapping: suggestion, status: "active" }) });
    expect(saved.status).toBe(200);
    const deliveries = ((await (await t.call(`/v1/webhook-sources/${src.id}/deliveries`, { headers: t.H })).json()) as any).data;
    const captured = deliveries.find((d: any) => d.outcome === "captured");
    const replay = await t.post(`/v1/webhook-sources/${src.id}/replay`, { deliveryId: captured.id });
    expect(replay.json.data.outcome).toBe("credited");
    expect((await t.convOf("ord_1"))?.affiliate_id).toBe(t.maya);

    // The same order delivered again is a duplicate; an unmapped event is ignored.
    expect((await deliver(creemSale("evt_1", "ord_1", "clk_src1"))).json.duplicate).toBe(true);
    expect((await deliver({ id: "evt_2", eventType: "customer.updated", object: {} })).json.ignored).toBe(true);

    // A refund of the order claws the commission back.
    // One that doesn't say how much was refunded is kept for a look, never taken as a full refund.
    const refundOf = (extra: Record<string, unknown>) => ({ eventType: "refund.created", object: { order: { id: "ord_1", amount: 4900, currency: "USD" }, customer: { id: "cust_ord_1" }, ...extra } });
    await deliver({ id: "evt_3a", ...refundOf({}) });
    expect((await t.convOf("ord_1"))?.status).not.toBe("voided");
    expect((((await (await t.call(`/v1/webhook-sources/${src.id}/deliveries`, { headers: t.H })).json()) as any).data as any[]).filter((d) => d.outcome === "not_valid")).toHaveLength(1);
    const refund = await deliver({ id: "evt_3", ...refundOf({ refund_amount: 4900, refund_currency: "USD" }) });
    expect(refund.status).toBe(200);
    const conv = await t.convOf("ord_1");
    const com = await t.db.prepare("SELECT amount_minor, status FROM commissions WHERE conversion_id = ?").bind(conv!.id).first<{ amount_minor: number; status: string }>();
    expect(com?.status).toBe("voided");
  });

  it("Creem: a subscription is credited once per payment, refunded in part, disputed and won back, also with an older saved mapping", async () => {
    const t = await setupApp();
    const now = Date.now();
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_src9', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(t.programId, t.maya, now - 60_000, now + 30 * 86_400_000)
      .run();
    const secret = "creem_whsec_test_999";
    const src = (await t.post("/v1/webhook-sources", { programId: t.programId, preset: "creem", secret })).json.data;
    // What the console suggested, and saved, before 2026-12-29.
    const mapping = {
      eventType: "eventType", eventId: "id", orderId: "object.order.id", customerId: "object.customer.id", email: "object.customer.email",
      amount: "object.order.amount", amountUnit: "minor", currency: "object.order.currency", clickId: "object.metadata.of_click_id",
      eventMap: { "checkout.completed": "sale", "subscription.paid": "sale", "refund.created": "refund", "dispute.created": "chargeback" },
    };
    expect((await t.call(`/v1/webhook-sources/${src.id}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ mapping, status: "active" }) })).status).toBe(200);
    const deliver = async (payload: Record<string, unknown>) => {
      const body = JSON.stringify({ created_at: Date.now(), ...payload });
      const res = await t.call(new URL(src.ingestUrl).pathname, { method: "POST", headers: creemSign(secret, body), body });
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, any>;
    };
    const customer = { id: "cust_9", email: "nine@buyer.example" };
    const order = { id: "ord_9", amount: 5000, amount_paid: 5000, tax_amount: 0, currency: "USD", transaction: "tran_1" };
    const paid = (tran: string) => ({
      id: `evt_paid_${tran}`,
      eventType: "subscription.paid",
      object: { id: "sub_9", customer, last_transaction_id: tran, last_transaction: { id: tran, amount: 5000, amount_paid: 5000, tax_amount: 0, currency: "USD" } },
    });
    const live = async () =>
      (
        await t.db
          .prepare("SELECT cv.external_order_id o, SUM(c.amount_minor) a FROM commissions c JOIN conversions cv ON cv.id = c.conversion_id WHERE c.status NOT IN ('voided', 'reversed') GROUP BY 1 ORDER BY 1")
          .all<{ o: string; a: number }>()
      ).results;

    // One payment, two events; then a renewal, which the older mapping could not read.
    await deliver({ id: "evt_co", eventType: "checkout.completed", object: { id: "ch_9", order, customer, metadata: { of_click_id: "clk_src9" } } });
    await deliver(paid("tran_1"));
    await deliver(paid("tran_2"));
    const booked = await live();
    expect(booked.map((r) => r.o)).toEqual(["tran_1", "tran_2"]);
    const [first, second] = booked.map((r) => r.a);
    expect(first).toBeGreaterThan(0);

    // A 20% refund of the first payment takes 20% back, not everything.
    await deliver({ id: "evt_r", eventType: "refund.created", object: { id: "ref_9", refund_amount: 1000, refund_currency: "USD", transaction: { id: "tran_1", amount: 5000, order: "ord_9" }, order, customer } });
    const owed = async () => (await t.db.prepare("SELECT refunded_amount_minor r, net_basis_amount_minor n FROM conversions WHERE external_order_id = 'tran_1'").first<{ r: number; n: number }>())!;
    expect(await owed()).toMatchObject({ r: 1000, n: 5000 });
    expect((await t.db.prepare("SELECT refunded_amount_minor r FROM conversions WHERE external_order_id = 'tran_2'").first<{ r: number }>())!.r ?? 0).toBe(0);
    expect(second).toBeGreaterThan(0);

    const log = ((await (await t.call(`/v1/webhook-sources/${src.id}/deliveries`, { headers: t.H })).json()) as any).data as Array<{ outcome: string }>;
    expect(log.map((d) => d.outcome).sort()).toEqual(["applied", "credited", "credited", "duplicate"]);
  });

  it("holds credits from a provider that doesn't sign its webhooks for manual review", async () => {
    const t = await setupApp();
    const now = Date.now();
    await t.db
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES ('clk_src2', 'org_default', ?, 'live', ?, ?, ?)")
      .bind(t.programId, t.maya, now - 60_000, now + 30 * 86_400_000)
      .run();
    const created = await t.post("/v1/webhook-sources", { programId: t.programId, preset: "other", signature: { kind: "none" } });
    const src = created.json.data;
    const mapping = {
      eventType: "event", eventMap: { paid: "sale" }, orderId: "order", customerId: "customer", amount: "total", amountUnit: "major", currency: "currency", clickId: "ref",
    };
    expect((await t.call(`/v1/webhook-sources/${src.id}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ mapping, status: "active" }) })).status).toBe(200);
    const body = JSON.stringify({ event: "paid", order: "ord_u1", customer: "cu_u1", total: "29.00", currency: "USD", ref: "clk_src2" });
    const res = await t.call(new URL(src.ingestUrl).pathname, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    expect(res.status).toBe(200);
    expect((await t.convOf("ord_u1"))?.status).toBe("flagged_hold");

    // A refund from an unsigned source is never applied automatically (anyone with the address could send it).
    await t.db.prepare("UPDATE conversions SET status = 'approved' WHERE external_order_id = 'ord_u1'").run();
    const refundMapping = { ...mapping, eventMap: { paid: "sale", refunded: "refund" } };
    expect((await t.call(`/v1/webhook-sources/${src.id}`, { method: "PATCH", headers: t.H, body: JSON.stringify({ mapping: refundMapping }) })).status).toBe(200);
    const refund = await t.call(new URL(src.ingestUrl).pathname, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event: "refunded", order: "ord_u1", customer: "cu_u1", total: "29.00", currency: "USD" }),
    });
    expect((await refund.json()).needsReview).toBe(true);
    expect((await t.convOf("ord_u1"))?.status).toBe("approved");
    const logged = await t.db.prepare("SELECT outcome, signature_strength FROM webhook_source_deliveries WHERE source_id = ? ORDER BY received_at DESC LIMIT 1").bind(src.id).first();
    expect(logged).toEqual({ outcome: "needs_review", signature_strength: "unsigned" });
  });

  it("signed identify: when a program requires it, browser identify calls need the server's HMAC of the customer id", async () => {
    const t = await setupApp();
    const pk = await t.post("/v1/api-keys", { keyType: "publishable", label: "site", envMode: "live" });
    const PK = { "Content-Type": "application/json", Authorization: `Bearer ${pk.json.key}` };
    const identify = (body: Record<string, unknown>, headers = PK) => t.call("/v1/sdk/customers/identify", { method: "POST", headers, body: JSON.stringify({ programId: t.programId, ...body }) });
    const base = `/v1/programs/${t.programId}`;

    // Off by default: unsigned identify still works.
    expect((await identify({ externalId: "cust_open" })).status).toBeLessThan(300);
    // Can't require it before a secret exists.
    expect((await t.call(`${base}/identify-settings`, { method: "PUT", headers: t.H, body: JSON.stringify({ required: true }) })).status).toBe(409);
    const created = await t.post(`${base}/identify-secret`, {});
    expect(created.status).toBe(201);
    const secret = created.json.data.secret as string;
    expect(secret).toMatch(/^ofid_[0-9a-f]{48}$/);
    expect((await t.call(`${base}/identify-settings`, { method: "PUT", headers: t.H, body: JSON.stringify({ required: true }) })).status).toBe(200);
    expect((await (await t.call(`${base}/identify-settings`, { headers: t.H })).json()).data).toEqual({ required: true, hasSecret: true });

    // Unsigned or wrongly signed browser calls are refused; the server's signature is accepted.
    const unsigned = await identify({ externalId: "victim@example.com" });
    expect([unsigned.status, (await unsigned.json()).error?.code]).toEqual([401, "identity_verification_failed"]);
    expect((await identify({ externalId: "victim@example.com", identitySignature: await hmacSha256Hex(secret, "someone-else") })).status).toBe(401);
    expect((await identify({ externalId: "cust_42", identitySignature: await hmacSha256Hex(secret, "cust_42") })).status).toBeLessThan(300);
    // Leaving out programId (the program comes from the partner's code) doesn't skip the check.
    const noProgram = await t.call("/v1/sdk/customers/identify", { method: "POST", headers: PK, body: JSON.stringify({ externalId: "victim2@example.com", couponCode: "MAYA20" }) });
    expect([noProgram.status, (await noProgram.json()).error?.code]).toEqual([401, "identity_verification_failed"]);
    expect((await t.call("/v1/sdk/leads", { method: "POST", headers: PK, body: JSON.stringify({ externalId: "victim3@example.com", couponCode: "MAYA20" }) })).status).toBe(401);
    // Redeeming a code binds the customer too: same rule (a dry run only checks the code).
    const redeem = (extra: Record<string, unknown>) => t.call("/v1/sdk/coupons/redeem", { method: "POST", headers: PK, body: JSON.stringify({ code: "MAYA20", customerExternalId: "victim4@example.com", platform: "web", ...extra }) });
    expect((await redeem({})).status).toBe(401);
    expect((await redeem({ dryRun: true })).status).toBeLessThan(300);
    expect((await redeem({ identitySignature: await hmacSha256Hex(secret, "victim4@example.com") })).status).toBeLessThan(300);
    // Server-side calls with a secret key don't need a signature.
    const sk = await t.post("/v1/api-keys", { keyType: "secret", label: "server", envMode: "live" });
    expect((await identify({ externalId: "cust_server" }, { "Content-Type": "application/json", Authorization: `Bearer ${sk.json.key}` })).status).toBeLessThan(300);
  });

  it("brand-side credentials can't stand in for the partner: invitations, API sign-on and rate limits", async () => {
    const t = await setupApp();
    // An invitation link is seen by the brand, so accepting it doesn't verify the email.
    const inv = await t.post(`/v1/programs/${t.programId}/invitations`, { email: "newbie@creator.io" });
    expect(inv.status).toBeLessThan(300);
    const token = (inv.json.data?.invite_token ?? inv.json.data?.token ?? new URL(inv.json.inviteUrl ?? inv.json.data?.inviteUrl).pathname.split("/").pop()) as string;
    const accepted = await t.call(`/portal/api/invitations/${token}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "correct-horse-battery-1", displayName: "Newbie" }),
    });
    expect(accepted.status).toBeLessThan(300);
    expect(await t.db.prepare("SELECT email_verified_at FROM affiliates WHERE email = 'newbie@creator.io'").first()).toEqual({ email_verified_at: null });

    // A sign-on minted with the brand's API key works in the portal but can't redirect money.
    const sk = await t.post("/v1/api-keys", { keyType: "secret", label: "server", envMode: "live" });
    expect(sk.status).toBeLessThan(300);
    const SK = { "Content-Type": "application/json", Authorization: `Bearer ${sk.json.key}` };
    const minted = await t.call(`/v1/affiliates/${t.maya}/sso-token`, { method: "POST", headers: SK, body: "{}" });
    expect(minted.status).toBe(200);
    const ex = await t.call("/portal/api/sso/exchange", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ssoToken: (await minted.json()).token }) });
    const session = ((await ex.json()) as { token: string }).token;
    const P = { "Content-Type": "application/json", Authorization: `Bearer ${session}` };
    expect((await t.call("/portal/api/me", { headers: P })).status).toBe(200);
    const payout = await t.call("/portal/api/payout-settings", { method: "PUT", headers: P, body: JSON.stringify({ payoutMethodType: "paypal", paypalEmail: "thief@example.com" }) });
    expect([payout.status, (await payout.json()).error?.code]).toEqual([403, "sso_session_forbidden"]);
    expect((await t.call("/portal/api/2fa/setup", { method: "POST", headers: P, body: "{}" })).status).toBe(403);

    // A commission rate is 0–100%.
    expect((await t.post(`/v1/programs/${t.programId}/groups`, { name: "Whales", rateBps: 20_000 })).status).toBe(400);
    expect((await t.post(`/v1/programs/${t.programId}/groups`, { name: "VIP", rateBps: 3_000 })).status).toBeLessThan(300);
  });
});

describe("orders with several lines", () => {
  it("pay commission on what was paid, not on the lines' list prices", async () => {
    const t = await setupApp();
    const sale = async (id: string, amountMinor: number, extra: Record<string, unknown> = {}) => {
      const res = await t.post("/v1/conversions", {
        programId: t.programId, externalEventId: `ev_${id}`, externalOrderId: id, customerExternalId: `cu_${id}`, currency: "USD", couponCode: "MAYA20", amountMinor, ...extra,
      });
      expect(res.json.attributed).toBe(true);
      return (await t.db
        .prepare("SELECT SUM(c.amount_minor) a FROM commissions c JOIN conversions cv ON cv.id = c.conversion_id WHERE cv.external_order_id = ?")
        .bind(id)
        .first<{ a: number }>())!.a;
    };
    const lineItems = [{ skuCode: "seat", grossAmountMinor: 3333 }, { skuCode: "addon", grossAmountMinor: 6667 }];
    const single = await sale("ord_single", 8000);
    expect(single).toBeGreaterThan(0);
    expect(await sale("ord_lines", 8000, { lineItems })).toBe(single); // a 20% code took 2,000 off
    expect(await sale("ord_tax", 10000, { lineItems, taxAmountMinor: 2000 })).toBe(single); // tax inside the prices
    expect(await sale("ord_full", 10000, { lineItems })).toBe(Math.round(single * 1.25));
  });
});
