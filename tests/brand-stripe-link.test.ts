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

import { signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

// A Stripe account a brand links for a partner (POST /v1/programs/:id/payout-config/stripe-app/link-account)
// is only a proposal: the partner confirms it in the portal before it becomes the payout destination,
// and Stripe setup pages (Account Links) are never opened for it.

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
    sq,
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
      setAlarm: async () => {},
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

const SIGNING_SECRET = "brand_stripe_link_test_secret_32_bytes!!";

async function setup(opts: { env?: Record<string, unknown> } = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledger = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledger),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET,
    ...opts.env,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (p: string, init: RequestInit = {}, origin = "https://aff.acme.io") =>
    selfHostMod.default.fetch(new Request(`${origin}${p}`, init), env as never, execCtx);
  const now = Date.now();
  const mkAdmin = async (id: string, role: string) => {
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'Admin', ?, 1, ?)",
    ).run(id, `${id}@acme.io`, role, now);
    const jwt = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING_SECRET);
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const send = async (method: string, p: string, body: unknown, headers: Record<string, string>, origin?: string) => {
    const res = await call(p, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }, origin);
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {}
    return { status: res.status, json, text };
  };
  const H = await mkAdmin("adm_owner", "owner");
  const prog = await send(
    "POST",
    "/v1/programs",
    { name: "Acme Partners", slug: "acme-partners", currency: "USD", primaryLandingUrl: "https://acme.io/pricing", defaultRateBps: 2000, holdWindowDays: 0, minPayoutMinor: 1000 },
    H,
  );
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const mkAff = async (handle: string, extra: Record<string, unknown> = {}) => {
    const r = await send("POST", "/v1/affiliates", { programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status: "active", ...extra }, H);
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const portal = async (affId: string) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000 }, SIGNING_SECRET)}`,
  });
  let orderSeq = 0;
  const order = async (handle: string, amountMinor = 10_000) => {
    const r = await send(
      "POST",
      "/v1/conversions",
      { programId, externalOrderId: `ord_${++orderSeq}`, customerExternalId: `cus_${orderSeq}`, amountMinor, currency: "USD", eventKind: "one_time", referralHandle: handle },
      H,
    );
    expect(r.status).toBeLessThan(300);
  };
  const mature = () => send("POST", `/v1/programs/${programId}/mature`, { asOfMs: Date.now() + 90 * 86_400_000 }, H);
  const saveConfig = (cfg: Record<string, unknown>, headers = H) =>
    send("PUT", `/v1/programs/${programId}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 1000, ...cfg }, headers);
  const row = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).get(...(args as never[])) as T;
  const rows = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).all(...(args as never[])) as T[];
  return { db, sq, env, send, mkAdmin, H, programId, mkAff, portal, order, mature, saveConfig, row, rows };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("brand-linked Stripe accounts need the partner's confirmation", () => {
  it("a proposal changes nothing, never gets an Account Link, and only the partner (signed in directly) can confirm it", async () => {
    const calls: Array<{ url: string; method: string; body: string }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: typeof init?.body === "string" ? init.body : "" });
      const p = new URL(url).pathname;
      if (method === "GET" && p === "/v1/accounts/acct_1Foreign0001") return Response.json({ id: "acct_1Foreign0001", payouts_enabled: true });
      if (method === "POST" && p === "/v1/accounts") return Response.json({ id: "acct_1OwnByPartner" });
      if (method === "POST" && p === "/v1/account_links") return Response.json({ url: "https://connect.stripe.com/setup/x" });
      return Response.json({ id: "acct_1OwnByPartner", payouts_enabled: false });
    });
    const t = await setup();
    expect((await t.saveConfig({ executionMode: "self_managed_api", stripeSecretKey: "rk_live_programlive" })).status).toBe(200);
    const maya = await t.mkAff("maya");
    t.sq.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").run(Date.now(), maya);
    const P = await t.portal(maya);

    const proposed = await t.send("POST", `/v1/programs/${t.programId}/payout-config/stripe-app/link-account`, { affiliateId: maya, accountId: "acct_1Foreign0001" }, t.H);
    expect([proposed.status, proposed.json.data?.status]).toEqual([200, "pending_partner_confirmation"]);
    expect(t.row("SELECT payout_details_encrypted FROM affiliates WHERE id = ?", maya).payout_details_encrypted).toBeNull();
    expect(t.row("SELECT COUNT(*) AS n FROM operation_idempotency WHERE scope_key LIKE 'stripe_connect_account:%'").n).toBe(0);

    // Onboarding never resumes the brand's account: an Account Link is only for the partner's own account.
    const onboard = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "US" }, P);
    expect(onboard.status).toBe(201);
    const linkBodies = calls.filter((c) => c.url.endsWith("/v1/account_links")).map((c) => new URLSearchParams(c.body).get("account"));
    expect(linkBodies).not.toContain("acct_1Foreign0001");

    // A session the brand's server minted (single sign-on) can't confirm for the partner.
    const now = Date.now();
    const minted = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signPayloadToken({ sub: maya, orgId: "org_default", programId: t.programId, scope: "portal_session", mintedBy: "adm_owner", iat: now, exp: now + 600_000 }, SIGNING_SECRET)}`,
    };
    const pending = (await t.send("GET", "/portal/api/payouts/stripe-connect/linked-account", undefined, P)).json.data.pending;
    expect(pending.accountIdMasked).toBe("acct••••0001");
    expect((await t.send("POST", "/portal/api/payouts/stripe-connect/linked-account/confirm", { id: pending.id }, minted)).status).toBe(403);

    const confirmed = await t.send("POST", "/portal/api/payouts/stripe-connect/linked-account/confirm", { id: pending.id }, P);
    expect([confirmed.status, confirmed.json.data?.coolingActive]).toEqual([200, true]);
    const aff = t.row("SELECT payout_method_type, payout_updated_at FROM affiliates WHERE id = ?", maya);
    expect(aff.payout_method_type).toBe("stripe_connect");
    expect(Number(aff.payout_updated_at)).toBeGreaterThan(Date.now() - 60_000);
    const audit = t.rows("SELECT action FROM audit_logs WHERE action LIKE 'affiliate.stripe_account_link.%' ORDER BY rowid").map((r) => r.action);
    expect(audit).toEqual(["affiliate.stripe_account_link.proposed", "affiliate.stripe_account_link.confirmed"]);
  });
});
