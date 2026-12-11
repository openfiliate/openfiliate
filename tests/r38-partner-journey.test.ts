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

import { signPayloadToken } from "../packages/core/src/index.js";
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
    all: async <T = Record<string, unknown>>() => ({
      results: sq.prepare(sql).all(...(bound as never[])) as T[],
      success: true,
    }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async (opts?: { columnNames?: boolean }) => {
      const rows = sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>;
      const vals = rows.map((r) => Object.values(r));
      if (opts?.columnNames && rows.length > 0) {
        return [Object.keys(rows[0]!), ...vals];
      }
      return vals;
    },
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  return {
    storage: {
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return {
              toArray: () => [],
              one: () => ({}),
              [Symbol.iterator]: () => [][Symbol.iterator](),
            };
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
          return {
            toArray: () => [],
            one: () => ({}),
            [Symbol.iterator]: () => [][Symbol.iterator](),
          };
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}



type J = Record<string, any>;

async function setup() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
    listEligiblePayables: async () => [],
  };
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "r38_partner_journey_secret_32_bytes_min!";
  const env = { DB: db, LEDGER_DO: wrapDo(ledgerStub), COUPON_DO: wrapDo(couponDo), LIVE_DO: wrapDo({ broadcastEvent: async () => {} }), SIGNING_SECRET: signingSecret };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  await applyDataPlaneSchema(db);
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_38', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)")
    .bind(now)
    .run();
  const ownerJwt = await signPayloadToken(
    { sub: "adm_38", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "R38 Partner Program", primaryLandingUrl: "https://acme.io", currency: "USD" }) })).json()) as J;
  const programId: string = prog.data?.id ?? prog.id;
  const join = async (email: string, name: string) =>
    call("/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ programId, email, displayName: name, password: "correct-horse-battery" }),
    });
  const P = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
  return { call, db, sq, programId, join, P, signingSecret, H };
}

describe("Round 38: partner journey — re-apply rules, data export, leave program, self-erase", () => {
  it("keeps one application per email, hides a rejection reason from strangers and shows it after sign-in", async () => {
    const { call, sq, join } = await setup();
    const first = await join("rae@creator.test", "Rae");
    expect(first.status).toBe(201);
    const firstJson = (await first.json()) as J;
    expect(["pending", "active"]).toContain(firstJson.status);

    const dup = await join("rae@creator.test", "Rae again");
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as J).error.code).toBe("already_registered");

    sq.prepare("UPDATE affiliates SET status = 'rejected', rejection_reason = 'Audience outside our markets' WHERE id = ?").run(firstJson.affiliateId);
    const reapply = await join("rae@creator.test", "Rae");
    expect(reapply.status).toBe(409);
    const reapplyJson = (await reapply.json()) as J;
    expect(reapplyJson.error.code).toBe("application_not_approved");
    // The brand's note is private to the applicant: never shown to an unauthenticated caller.
    expect(JSON.stringify(reapplyJson)).not.toContain("Audience outside");

    const login = await call("/portal/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "rae@creator.test", password: "correct-horse-battery" }),
    });
    expect(login.status).toBe(403);
    expect(((await login.json()) as J).error.message).toContain("Audience outside our markets");
  });

  it("exports only the caller's own data, without secrets", async () => {
    const { call, join, P, sq } = await setup();
    const a = (await (await join("ana@creator.test", "Ana")).json()) as J;
    const b = (await (await join("ben@creator.test", "Ben")).json()) as J;
    const res = await call("/portal/api/account/export", { headers: P(a.token) });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition") ?? "").toContain("attachment");
    const text = await res.text();
    const json = JSON.parse(text) as J;
    expect(json.profile.id).toBe(a.affiliateId);
    expect(json.profile.email).toBe("ana@creator.test");
    expect(json.links.every((l: J) => l.short_slug !== b.referralHandle)).toBe(true);
    expect(text).not.toContain("ben@creator.test");
    expect(text).not.toContain(b.affiliateId);
    expect(text).not.toMatch(/password_hash|pbkdf2|\$argon/i);
    const row = sq.prepare("SELECT password_hash FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    expect(text).not.toContain(String(row.password_hash));
    // No session, no export.
    expect((await call("/portal/api/account/export")).status).toBe(401);
  });

  it("lets a partner leave (typed confirmation, balance guard, coupons paused, merchant audit) and blocks team previews", async () => {
    const { call, join, P, sq, signingSecret } = await setup();
    const a = (await (await join("lee@creator.test", "Lee")).json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(a.affiliateId);
    const claim = await call("/portal/api/claim-coupon", { method: "POST", headers: P(a.token), body: JSON.stringify({ code: "LEE10" }) });
    expect(claim.status).toBe(201);

    const noConfirm = await call("/portal/api/account/leave", { method: "POST", headers: P(a.token), body: JSON.stringify({}) });
    expect(noConfirm.status).toBe(400);
    expect(((await noConfirm.json()) as J).error.code).toBe("confirmation_required");

    // Earnings outstanding: refuse, and say how much and why, so nothing is silently forfeited.
    sq.prepare(
      "INSERT INTO affiliate_balances_projection (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at) VALUES ('org_default', ?, 'live', ?, 'USD', 1200, 3400, 0, 0, 1, ?)",
    ).run(a.affiliateId ? (sq.prepare("SELECT program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J).program_id : "", a.affiliateId, Date.now());
    const blocked = await call("/portal/api/account/leave", { method: "POST", headers: P(a.token), body: JSON.stringify({ confirmEmail: "lee@creator.test" }) });
    expect(blocked.status).toBe(409);
    const blockedJson = (await blocked.json()) as J;
    expect(blockedJson.error.code).toBe("balance_outstanding");
    expect(blockedJson.error.payableMinor).toBe(3400);
    expect(blockedJson.error.pendingMinor).toBe(1200);
    sq.prepare("UPDATE affiliate_balances_projection SET pending_minor = 0, payable_minor = 0 WHERE affiliate_id = ?").run(a.affiliateId);

    // A team member's "view as" session cannot leave on the partner's behalf.
    const aRow = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    const now = Date.now();
    const preview = await signPayloadToken(
      { sub: a.affiliateId, orgId: aRow.org_id, programId: aRow.program_id, scope: "portal_session", impersonatedBy: "usr_team", iat: now, exp: now + 600_000 },
      signingSecret,
    );
    const previewLeave = await call("/portal/api/account/leave", { method: "POST", headers: P(preview), body: JSON.stringify({ confirmEmail: "lee@creator.test" }) });
    expect(previewLeave.status).toBe(403);

    const left = await call("/portal/api/account/leave", {
      method: "POST",
      headers: P(a.token),
      body: JSON.stringify({ confirmEmail: "LEE@creator.test", reason: "Taking a break" }),
    });
    expect(left.status).toBe(200);
    expect(((await left.json()) as J).left).toBe(true);
    const after = sq.prepare("SELECT status, rejection_reason FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    expect(after.status).toBe("paused");
    expect(String(after.rejection_reason)).toContain("Taking a break");
    const coupon = sq.prepare("SELECT status FROM coupons WHERE affiliate_id = ? AND code = 'LEE10'").get(a.affiliateId) as J;
    expect(coupon.status).toBe("paused");
    const audit = sq.prepare("SELECT action, actor_type FROM audit_logs WHERE target_id = ? AND action = 'affiliate.left_program'").get(a.affiliateId) as J;
    expect(audit?.actor_type).toBe("affiliate");
    // The partner can still read their history after leaving.
    const me = await call("/portal/api/me", { headers: P(a.token) });
    expect(me.status).toBe(200);
    const meJson = (await me.json()) as J;
    expect(meJson.affiliate.status).toBe("paused");
    // The portal can explain why it's paused (own data only).
    expect(meJson.affiliate.statusReason).toContain("Taking a break");
  });

  it("erases the caller's personal data and revokes the session; other partners are untouched", async () => {
    const { call, join, P, sq } = await setup();
    const a = (await (await join("eve@creator.test", "Eve")).json()) as J;
    const b = (await (await join("max@creator.test", "Max")).json()) as J;
    const wrongEmail = await call("/portal/api/account/erase", { method: "POST", headers: P(a.token), body: JSON.stringify({ confirmEmail: "max@creator.test" }) });
    expect(wrongEmail.status).toBe(400);
    // Make sure the session predates the erase timestamp.
    await new Promise((r) => setTimeout(r, 1100));
    const erased = await call("/portal/api/account/erase", { method: "POST", headers: P(a.token), body: JSON.stringify({ confirmEmail: "eve@creator.test" }) });
    expect(erased.status).toBe(200);
    const row = sq.prepare("SELECT email, display_name, gdpr_redacted_at FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    expect(row.email).not.toContain("eve@");
    expect(row.gdpr_redacted_at).toBeTruthy();
    const other = sq.prepare("SELECT email, status FROM affiliates WHERE id = ?").get(b.affiliateId) as J;
    expect(other.email).toBe("max@creator.test");
    expect((await call("/portal/api/me", { headers: P(a.token) })).status).toBe(401);
  });

  it("does not change another account's language from an unverified session", async () => {
    const { call, join, P, sq, H } = await setup();
    const prog2 = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "Second", primaryLandingUrl: "https://acme.io/b", currency: "USD" }) })).json()) as J;
    const prog2Id: string = prog2.data?.id ?? prog2.id;
    const victim = await call("/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ programId: prog2Id, email: "zoe@creator.test", displayName: "Zoe", password: "correct-horse-battery" }),
    });
    const victimJson = (await victim.json()) as J;
    sq.prepare("UPDATE affiliates SET preferred_locale = 'en', email_verified_at = ? WHERE id = ?").run(Date.now(), victimJson.affiliateId);
    // A second sign-up under the same address (not yet verified) in another program.
    const squatter = (await (await join("zoe@creator.test", "Not Zoe")).json()) as J;
    expect(squatter.token).toBeTruthy();
    const res = await call("/portal/api/locale", { method: "PATCH", headers: P(squatter.token), body: JSON.stringify({ locale: "de" }) });
    expect(res.status).toBe(200);
    const v = sq.prepare("SELECT preferred_locale FROM affiliates WHERE id = ?").get(victimJson.affiliateId) as J;
    expect(v.preferred_locale).toBe("en");
  });
});
