import { DatabaseSync } from "node:sqlite";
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

import { signPayloadToken, verifyBalancedLines, type JournalLine } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

// Merchant setup UX follow-up: the server facts the console now relies on (connector account /
// pending-secret state, Standard Webhooks secrets, explicit payout readiness).

type J = Record<string, any>;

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
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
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

const SIGNING_SECRET = "setup_ux_fixes_secret_32_bytes_minimum!";

async function setup(opts: { withAdmin?: boolean; env?: Record<string, unknown> } = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerTx: Array<{ txType: string; referenceId?: string }> = [];
  const ledgerHooks: { onPost?: (tx: { txType: string }) => Promise<void> } = {};
  const ledgerStub = {
    postTransaction: async (_o: string, _p: string, tx: { txId: string; txType: string; referenceId?: string; lines: JournalLine[] }) => {
      verifyBalancedLines(tx.lines);
      await ledgerHooks.onPost?.(tx);
      ledgerTx.push({ txType: tx.txType, referenceId: tx.referenceId });
      return { seq: ledgerTx.length, txId: tx.txId, duplicate: false };
    },
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 1 }),
    listEligiblePayables: async () => [],
  };
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET,
    ...opts.env,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}, origin = "https://aff.acme.io") =>
    selfHostMod.default.fetch(new Request(`${origin}${path}`, init), env as never, execCtx);
  const now = Date.now();
  const mkAdmin = async (id: string, role: string) => {
    await db
      .prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'Admin', ?, 1, ?)",
      )
      .bind(id, `${id}@acme.io`, role, now)
      .run();
    const jwt = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING_SECRET);
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const send = async (method: string, path: string, body: unknown, headers: Record<string, string>) => {
    const res = await call(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as J };
  };
  if (opts.withAdmin === false) return { db, env, call, send, mkAdmin, ledgerTx, ledgerHooks } as const;

  const H = await mkAdmin("adm_owner", "owner");
  const prog = await send("POST", "/v1/programs", {
    name: "Acme Partners",
    slug: "acme-partners",
    currency: "USD",
    primaryLandingUrl: "https://acme.io/pricing",
    defaultRateBps: 2000,
    holdWindowDays: 0,
  }, H);
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const mkAff = async (handle: string, status = "active") => {
    const r = await send("POST", "/v1/affiliates", { programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status }, H);
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const portal = async (affId: string) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000 }, SIGNING_SECRET)}`,
  });
  return { db, env, call, send, mkAdmin, ledgerTx, ledgerHooks, H, programId, mkAff, portal } as const;
}

type StripeStub = { accountCreates: Array<{ key: string | null; form: URLSearchParams }>; accountLinks: string[]; promoCreates: string[] };
describe("setup UX fixes: billing connectors", () => {
  it("records which Paddle / Polar account a connector is for and shows it back (sandbox sales stay test)", async () => {
    const t = await setup();
    const paddle = await t.send("POST", "/v1/connectors", { programId: t.programId, provider: "paddle", webhookSecret: "pdl_ntfset_real", config: { envMode: "test" } }, t.H);
    expect(paddle.status).toBe(201);
    const polar = await t.send("POST", "/v1/connectors", { programId: t.programId, provider: "polar", webhookSecret: "polar_whs_real" }, t.H);
    expect(polar.status).toBe(201);
    const list = await t.send("GET", `/v1/connectors?programId=${t.programId}`, undefined, t.H);
    const byProvider = new Map((list.json.data as J[]).map((c) => [c.provider, c]));
    expect(byProvider.get("paddle")?.envMode).toBe("test");
    // No choice sent: the server's default (live) is what the console shows.
    expect(byProvider.get("polar")?.envMode).toBe("live");
    // Anything else is still refused.
    const bad = await t.send("POST", "/v1/connectors", { programId: t.programId, provider: "paddle", webhookSecret: "x", config: { envMode: "sandbox" } }, t.H);
    expect(bad.status).toBe(400);
  });

  it("can create the receiving address before the provider's secret exists, then finish with the real secret", async () => {
    const t = await setup();
    const first = await t.send(
      "POST",
      "/v1/connectors",
      { programId: t.programId, provider: "lemonsqueezy", webhookSecret: "of_pending_0123456789abcdef", config: { awaitingSecret: true } },
      t.H,
    );
    expect(first.status).toBe(201);
    expect(String(first.json.data.ingestUrl)).toContain("/v1/ingest/lemonsqueezy/");
    let row = ((await t.send("GET", `/v1/connectors?programId=${t.programId}`, undefined, t.H)).json.data as J[]).find((c) => c.provider === "lemonsqueezy")!;
    expect(row.awaitingSecret).toBe(true);
    const token = row.inbound_webhook_token as string;

    // An event signed with anything but the real secret is still refused while the secret is pending.
    const ingest = await t.call(`/v1/ingest/lemonsqueezy/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Signature": "deadbeef" },
      body: JSON.stringify({ meta: { event_name: "order_created" }, data: { id: "1", attributes: {} } }),
    });
    expect(ingest.status).toBe(401);

    const second = await t.send(
      "POST",
      "/v1/connectors",
      { programId: t.programId, provider: "lemonsqueezy", webhookSecret: "ls_real_secret", config: { awaitingSecret: false } },
      t.H,
    );
    expect(second.status).toBe(201);
    row = ((await t.send("GET", `/v1/connectors?programId=${t.programId}`, undefined, t.H)).json.data as J[]).find((c) => c.provider === "lemonsqueezy")!;
    expect(row.awaitingSecret).toBe(false);
    // Same address: what the merchant already pasted keeps working.
    expect(row.inbound_webhook_token).toBe(token);
  });

  it("connects Apple App Store with a bundle ID and no secret of the merchant's own", async () => {
    const t = await setup();
    const missing = await t.send("POST", "/v1/connectors", { programId: t.programId, provider: "apple_app_store", webhookSecret: "of_unused_abc" }, t.H);
    expect(missing.status).toBe(400);
    const ok = await t.send(
      "POST",
      "/v1/connectors",
      { programId: t.programId, provider: "apple_app_store", webhookSecret: "of_unused_0123456789abcdef", config: { bundleId: "com.acme.app" } },
      t.H,
    );
    expect(ok.status).toBe(201);
  });
});

describe("setup UX fixes: webhooks and payouts", () => {
  it("issues a Standard Webhooks (whsec_) secret when asked, and the legacy format otherwise", async () => {
    const t = await setup();
    const std = await t.send("POST", "/v1/webhooks", { programId: t.programId, url: "https://hooks.acme.io/of", subscribedEvents: ["*"], signatureFormat: "standard_webhooks" }, t.H);
    expect(std.status).toBeLessThan(300);
    const stdSecret = String(std.json.signingSecret ?? std.json.data?.signingSecret);
    expect(stdSecret.startsWith("whsec_")).toBe(true);
    const legacy = await t.send("POST", "/v1/webhooks", { programId: t.programId, url: "https://hooks.acme.io/of2", subscribedEvents: ["*"] }, t.H);
    expect(String(legacy.json.signingSecret ?? legacy.json.data?.signingSecret).startsWith("of_whsec_")).toBe(true);
    // Who added each endpoint is recorded (Cloud's review of access added before an email was confirmed).
    const audit = await t.db.prepare("SELECT actor_type, actor_id, target_id FROM audit_logs WHERE action = 'webhook.created' ORDER BY rowid").all<J>();
    expect(audit.results.map((r) => [r.actor_type, r.actor_id, r.target_id])).toEqual([
      ["merchant_user", "adm_owner", std.json.id ?? std.json.data?.id],
      ["merchant_user", "adm_owner", legacy.json.id ?? legacy.json.data?.id],
    ]);
  });

  it("reports payouts as not set up until a method is chosen (the default CSV export doesn't count)", async () => {
    const t = await setup();
    const before = await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H);
    expect(before.status).toBe(200);
    expect(before.json.data.payoutsConfigured).toBe(false);
    expect(typeof before.json.data.payoutsSetupNote).toBe("string");
    const put = await t.send(
      "PUT",
      `/v1/programs/${t.programId}/payout-config`,
      { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 1000 },
      t.H,
    );
    expect(put.status).toBeLessThan(300);
    const after = await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H);
    expect(after.json.data.payoutsConfigured).toBe(true);
    expect(after.json.data.payoutsSetupNote).toBeNull();
  });
});
