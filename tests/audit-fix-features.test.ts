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
  decryptMaybeAesGcm,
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
  return { db, call, post, H, programId, maya, sam, pending, convOf, signingSecret, runCron, env };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const commissionsOf = async (db: D1Database, affId: string) =>
  (await db.prepare("SELECT COUNT(*) AS n FROM commissions WHERE affiliate_id = ?").bind(affId).first<{ n: number }>())!.n;

describe("Audit fixes: retainers, webhook sources, partner postbacks", () => {
  it("retainers: stuck rows (paused partner, failing grant) don't stall other workspaces' payments; caps on amount and count", async () => {
    const t = await setupApp();
    const base = (aff: string) => `/v1/affiliates/${aff}/retainers`;
    // Amount cap.
    const tooBig = await t.post(base(t.maya), { amountMinor: 100_000_001, payments: 1, memo: "Too much" });
    expect(tooBig.status).toBe(400);
    expect(tooBig.json.error.field).toBe("amountMinor");

    // 100 retainers of a paused partner, all overdue and older than Sam's: they used to fill the
    // whole 100-row batch forever, so Sam was never paid.
    const now = Date.now();
    for (let i = 0; i < 100; i++) {
      await t.db
        .prepare(
          `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
           VALUES (?, 'org_default', ?, ?, 1000, 'USD', 1, 3, 0, ?, 'active', 'Stuck', NULL, ?)`,
        )
        .bind(`rtnr_stuck_${i}`, t.programId, t.maya, now - 10 * 86_400_000 - i, now)
        .run();
    }
    await t.db.prepare("UPDATE affiliates SET status = 'paused' WHERE id = ?").bind(t.maya).run();
    const sam = await t.post(base(t.sam), { amountMinor: 30_000, payments: 3, memo: "Sam monthly", startAt: now + 86_400_000 });
    expect(sam.status).toBe(201);
    await t.db.prepare("UPDATE partner_retainers SET next_due_at = ? WHERE id = ?").bind(now - 1000, sam.json.data.id).run();
    await t.runCron();
    expect(await commissionsOf(t.db, t.sam)).toBe(1);
    // The paused partner's retainers wait (not ended, not paid).
    expect(await commissionsOf(t.db, t.maya)).toBe(0);
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM partner_retainers WHERE affiliate_id = ? AND status = 'active'").bind(t.maya).first<{ n: number }>())!.n).toBe(100);

    // A grant that keeps failing is pushed back a day instead of staying at the head of the queue.
    await t.db.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").bind(t.maya).run();
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { runRetainerPayments } = await import("../packages/api-engine/src/retainer-routes.js");
    const spy = vi.spyOn(OpenFiliateService.prototype, "grantManualCommission").mockRejectedValue(new Error("ledger down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const svc = new OpenFiliateService(t.env as never, {} as never);
    await runRetainerPayments(t.db, svc, now);
    expect(spy).toHaveBeenCalled();
    const stuck = await t.db.prepare("SELECT MIN(next_due_at) AS m FROM partner_retainers WHERE affiliate_id = ? AND status = 'active'").bind(t.maya).first<{ m: number }>();
    expect(stuck!.m).toBeGreaterThan(now);
    spy.mockRestore();

    // Blocked partner: their retainers end.
    await t.db.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = ?").bind(t.maya).run();
    await runRetainerPayments(t.db, svc, now + 2 * 86_400_000);
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM partner_retainers WHERE affiliate_id = ? AND status = 'active'").bind(t.maya).first<{ n: number }>())!.n).toBe(0);

    // Workspace cap on active retainers.
    for (let i = 0; i < 199; i++) {
      await t.db
        .prepare(
          `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
           VALUES (?, 'org_default', ?, ?, 1000, 'USD', 1, 3, 0, ?, 'active', 'Filler', NULL, ?)`,
        )
        .bind(`rtnr_fill_${i}`, t.programId, t.sam, now + 30 * 86_400_000, now)
        .run();
    }
    const over = await t.post(base(t.sam), { amountMinor: 1000, payments: 1, memo: "One too many", startAt: now + 86_400_000 });
    expect(over.status).toBe(409);
    expect(over.json.error.code).toBe("limit_reached");
  });

  it("retainers: the same Idempotency-Key returns the original retainer and pays no second instalment", async () => {
    const t = await setupApp();
    const base = `/v1/affiliates/${t.maya}/retainers`;
    const body = { amountMinor: 50_000, payments: 3, memo: "Monthly video" };
    const headers = { ...t.H, "Idempotency-Key": "rtnr-key-1" };
    const first = await t.post(base, body, headers);
    expect(first.status).toBe(201);
    expect(first.json.data.paymentsMade).toBe(1);
    const again = await t.post(base, body, headers);
    expect(again.status).toBe(201);
    expect(again.json.data.id).toBe(first.json.data.id);
    expect(await commissionsOf(t.db, t.maya)).toBe(1);
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM partner_retainers WHERE affiliate_id = ?").bind(t.maya).first<{ n: number }>())!.n).toBe(1);
    // Same key, different request: refused.
    expect((await t.post(base, { ...body, amountMinor: 60_000 }, headers)).status).toBe(422);
    // A new key (or no key) sets up another retainer as before.
    expect((await t.post(base, body, { ...t.H, "Idempotency-Key": "rtnr-key-2" })).json.data.id).not.toBe(first.json.data.id);
    expect((await t.post(base, body)).status).toBe(201);
    expect(await commissionsOf(t.db, t.maya)).toBe(3);
  });

  it("webhook sources: an API key works in its own mode only; console can pick", async () => {
    const t = await setupApp();
    const mkKey = async (envMode: "live" | "test") => {
      const k = await t.post("/v1/api-keys", { keyType: "secret", envMode });
      expect(k.status).toBe(201);
      const secret = (k.json.secret ?? k.json.data?.secret ?? k.json.key ?? k.json.apiKey) as string;
      return { "Content-Type": "application/json", Authorization: `Bearer ${secret}` };
    };
    const testKey = await mkKey("test");
    const liveKey = await mkKey("live");
    // A sandbox key can't create a live source; without envMode it gets a test one.
    const attack = await t.post("/v1/webhook-sources", { programId: t.programId, preset: "other", envMode: "live" }, testKey);
    expect(attack.status).toBe(403);
    expect(attack.json.error.code).toBe("env_mode_mismatch");
    const testSrc = await t.post("/v1/webhook-sources", { programId: t.programId, preset: "other" }, testKey);
    expect(testSrc.status).toBe(201);
    expect(testSrc.json.data.envMode).toBe("test");
    // ...and can't flip its source to live.
    const flip = await t.call(`/v1/webhook-sources/${testSrc.json.data.id}`, { method: "PATCH", headers: testKey, body: JSON.stringify({ envMode: "live" }) });
    expect(flip.status).toBe(403);
    // Console sessions still pick the mode.
    const liveSrc = await t.post("/v1/webhook-sources", { programId: t.programId, preset: "other", envMode: "live" });
    expect(liveSrc.status).toBe(201);
    expect(liveSrc.json.data.envMode).toBe("live");
    // The sandbox key neither sees nor changes the live source.
    const listed = await (await t.call("/v1/webhook-sources", { headers: testKey })).json();
    expect(listed.data.map((s: { id: string }) => s.id)).toEqual([testSrc.json.data.id]);
    const patchLive = await t.call(`/v1/webhook-sources/${liveSrc.json.data.id}`, { method: "PATCH", headers: testKey, body: JSON.stringify({ name: "Hijack" }) });
    expect(patchLive.status).toBe(404);
    expect((await t.call(`/v1/webhook-sources/${liveSrc.json.data.id}/deliveries`, { headers: testKey })).status).toBe(404);
    expect((await t.call(`/v1/webhook-sources/${liveSrc.json.data.id}`, { method: "DELETE", headers: testKey })).status).toBe(404);
    // A live key manages the live source.
    const ok = await t.call(`/v1/webhook-sources/${liveSrc.json.data.id}`, { method: "PATCH", headers: liveKey, body: JSON.stringify({ name: "Paddle live" }) });
    expect(ok.status).toBe(200);
    // The console sees both.
    expect((await (await t.call("/v1/webhook-sources", { headers: t.H })).json()).data).toHaveLength(2);
  });

  it("partner postbacks: brand-minted and OAuth sessions see the host only, never the secret or full URL", async () => {
    const t = await setupApp();
    const now = Date.now();
    const tok = (extra: Record<string, unknown> = {}) =>
      signPayloadToken({ sub: t.maya, orgId: "org_default", programId: t.programId, scope: "portal_session", iat: now, exp: now + 600_000, ...extra }, t.signingSecret);
    const own = { "Content-Type": "application/json", Authorization: `Bearer ${await tok()}` };
    const saved = await t.call("/portal/api/postback", { method: "PUT", headers: own, body: JSON.stringify({ url: "https://track.example.com/pb?cid={click_id}&tok=abc" }) });
    expect(saved.status).toBe(200);
    const secret = ((await saved.json()) as { secret: string }).secret;
    expect(secret).toMatch(/^pbsec_/);

    for (const extra of [{ mintedBy: "api_key:key_1" }, { oauthScopes: ["portal:read"], jti: "jti_oauth_1" }, { oauthScopes: ["portal:write"] }]) {
      const res = await t.call("/portal/api/postback", { headers: { Authorization: `Bearer ${await tok(extra)}` } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { url: string; secret: string | null };
      expect(body.secret).toBeNull();
      expect(body.url).toBe("https://track.example.com/…");
      expect(JSON.stringify(body)).not.toContain(secret);
      expect(JSON.stringify(body)).not.toContain("tok=abc");
    }
    // An OAuth app with write access never receives a (new) signing secret.
    const oauthW = { "Content-Type": "application/json", Authorization: `Bearer ${await tok({ oauthScopes: ["portal:write"], jti: "jti_oauth_2" })}` };
    const rotated = (await (await t.call("/portal/api/postback/rotate-secret", { method: "POST", headers: oauthW, body: "{}" })).json()) as { secret?: string | null };
    expect(rotated.secret ?? null).toBeNull();
    // The partner signed in themselves still sees everything.
    const mine = (await (await t.call("/portal/api/postback", { headers: own })).json()) as { url: string; secret: string };
    expect(mine.url).toBe("https://track.example.com/pb?cid={click_id}&tok=abc");
    expect(mine.secret).toMatch(/^pbsec_/);
  });
});
