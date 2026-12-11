/**
 * Auth regression fixes (self-hosted engine):
 * - Better Auth sign-up (which signs in at once) gets the two-factor second step like every sign-in.
 * - Team invites and invite sign-ups never touch someone who is already a member (or their role).
 * - Password change checks the current password only against the signed-in account's own credential.
 * - The pre-account-hijack guard drops two-factor set up while the address was unproven.
 * - "Left the program" is a column only the partner's own leave action sets; a brand pause (whatever
 *   its note says) never unlocks it, and a brand-paused partner can't "leave" their way out.
 */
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

import { hashPassword, signPayloadToken, totpCodeAt, totpStep } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { createOpenFiliateAuth, interceptBetterAuthSignInForTwoFactor } from "../packages/auth/src/index.js";

type J = Record<string, any>;

/** In-memory D1 good enough for Drizzle (Better Auth) too. */
function wrapD1(sq: DatabaseSync) {
  const norm = (a: unknown) => (a === undefined ? null : typeof a === "boolean" ? (a ? 1 : 0) : a instanceof Date ? a.getTime() : a);
  const isRead = (sql: string) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const stmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => stmt(sql, args.map(norm)),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => {
      if (!isRead(sql)) {
        const r = sq.prepare(sql).run(...(bound as never[]));
        return { results: [] as T[], success: true, meta: { changes: Number(r.changes ?? 0) } };
      }
      return { results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true, meta: { changes: 0 } };
    },
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => {
      if (!isRead(sql)) {
        sq.prepare(sql).run(...(bound as never[]));
        return [];
      }
      const p = sq.prepare(sql);
      p.setReturnArrays?.(true);
      return (p.all(...(bound as never[])) as unknown[]).map((r) => (Array.isArray(r) ? r : Object.values(r as Record<string, unknown>)));
    },
  });
  return {
    prepare: (sql: string) => stmt(sql),
    exec: async (sql: string) => {
      sq.exec(sql);
      return { count: 1, duration: 0 };
    },
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
}

/** Durable Object SQL storage backed by node:sqlite (for the coupon coordinator). */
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
            return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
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

const ORIGIN = "https://aff.shop.test";
const SECRET = "regression_auth_secret_32_bytes_minimum!";

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const sq = new DatabaseSync(":memory:");
  const db = wrapD1(sq);
  await applyDataPlaneSchema(db);
  const stub = { idFromName: (n: string) => ({ toString: () => n }), get: () => ({}), getByName: () => ({}) } as never;
  const ledgerStub = {
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
  };
  const wrapDo = (s: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => s, getByName: () => s }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  const pw = await hashPassword("correct-horse-battery");
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; cookie?: string } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: { "Content-Type": "application/json", Origin: ORIGIN, ...(init.cookie ? { Cookie: init.cookie } : {}), ...(init.headers ?? {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
      env as never,
      ctx,
    );
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    return { res, status: res.status, json, cookies };
  };
  const cookieValue = (cookies: string[], name: string) => cookies.find((x) => x.startsWith(`${name}=`))?.split(";")[0] ?? "";
  const addBaUser = (id: string, email: string, role: string | null, password = pw) => {
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)").run(id, email, email, now, now);
    sq.prepare("INSERT INTO ba_account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)").run(`acc_${id}`, id, id, password, now, now);
    if (role) {
      sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'better_auth_managed', ?, ?, 1, ?)").run(`adm_${id}`, email, email, role, now);
    }
  };
  const addLegacyAdmin = async (id: string, role: string, password: string | null = null) => {
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, ?, ?, ?, 1, ?)").run(
      id,
      `${id}@shop.test`,
      password ?? "hash",
      id,
      role,
      now,
    );
    const jwt = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SECRET);
    return { Authorization: `Bearer ${jwt}` };
  };
  const signIn = async (email: string, password = "correct-horse-battery") => {
    const r = await call("/api/auth/sign-in/email", { body: { email, password } });
    return { ...r, session: cookieValue(r.cookies, "__Secure-better-auth.session_token") };
  };
  return { call, sq, db, pw, addBaUser, addLegacyAdmin, signIn, cookieValue };
}

describe("Two-factor on sign-up and the pre-account-hijack guard", () => {
  it("a Better Auth sign-up response that signs in is converted into the second step for accounts with two-factor", async () => {
    const { call, sq, db, addBaUser, signIn } = await harness();
    addBaUser("u_tf", "tf@shop.test", "owner");
    const me = { cookie: (await signIn("tf@shop.test")).session };
    const setup = await call("/auth/account/two-factor/setup", { ...me, body: {} });
    const enabled = await call("/auth/account/two-factor/enable", { ...me, body: { code: await totpCodeAt(setup.json.secret, totpStep(Date.now())) } });
    expect(enabled.status).toBe(200);
    const now = Date.now();
    sq.prepare("INSERT INTO ba_session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('sess_signup', ?, 'tok_signup', ?, ?, 'u_tf')").run(now + 86_400_000, now, now);
    const upstream = new Response(JSON.stringify({ token: "tok_signup", user: { id: "u_tf" } }), {
      status: 200,
      headers: [
        ["Content-Type", "application/json"],
        ["Set-Cookie", "__Secure-better-auth.session_token=tok_signup.sig; Path=/; HttpOnly; Secure; SameSite=Lax"],
      ],
    });
    const out = await interceptBetterAuthSignInForTwoFactor({ db, signingSecret: SECRET, request: new Request(`${ORIGIN}/api/auth/sign-up/email`, { method: "POST" }), response: upstream });
    expect(await out.json()).toMatchObject({ twoFactorRequired: true });
    expect(out.headers.getSetCookie().some((c) => c.includes("session_token"))).toBe(false);
    expect(sq.prepare("SELECT id FROM ba_session WHERE id = 'sess_signup'").get()).toBeUndefined();
    // Accounts without two-factor: the sign-up response passes through untouched.
    addBaUser("u_plain", "plain@shop.test", null);
    sq.prepare("INSERT INTO ba_session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('sess_plain', ?, 'tok_plain', ?, ?, 'u_plain')").run(now + 86_400_000, now, now);
    const plain = new Response("{}", { status: 200, headers: [["Set-Cookie", "__Secure-better-auth.session_token=tok_plain.sig; Path=/"]] });
    expect(await interceptBetterAuthSignInForTwoFactor({ db, signingSecret: SECRET, request: new Request(`${ORIGIN}/api/auth/sign-up/email`), response: plain })).toBe(plain);
  });

  it("linking a verified provider to an unproven account keeps two-factor that is ON (an unfinished setup is dropped)", async () => {
    const sq = new DatabaseSync(":memory:");
    const db = wrapD1(sq);
    await applyDataPlaneSchema(db);
    const now = Date.now();
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES ('u_squat', 'x', 'victim@shop.test', 0, ?, ?)").run(now, now);
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES ('u_ok', 'y', 'ok@shop.test', 1, ?, ?)").run(now, now);
    sq.prepare("INSERT INTO brand_two_factor (email, secret_enc, enabled_at, updated_at) VALUES ('victim@shop.test', 'enc', ?, ?)").run(now, now);
    sq.prepare("INSERT INTO brand_two_factor (email, secret_enc, enabled_at, updated_at) VALUES ('ok@shop.test', 'enc', ?, ?)").run(now, now);
    const auth = createOpenFiliateAuth({ db, secret: SECRET, baseURL: ORIGIN });
    const hook = (auth.options.databaseHooks as any).account.create.before as (a: unknown) => Promise<void>;
    await hook({ providerId: "google", userId: "u_squat" });
    await hook({ providerId: "google", userId: "u_ok" });
    // Enabled 2FA is never stripped by a provider sign-in (see regression-auth-2 for the details).
    expect(sq.prepare("SELECT email FROM brand_two_factor ORDER BY email").all()).toEqual([{ email: "ok@shop.test" }, { email: "victim@shop.test" }]);
  });
});

describe("Team invites never touch an existing member", () => {
  it("refuses to invite, or sign up with an invite for, an email that is already on the team; new people still join with the invited role", async () => {
    const { call, sq, addLegacyAdmin } = await harness();
    const owner = await addLegacyAdmin("adm_owner", "owner");
    await addLegacyAdmin("adm_mem", "viewer");

    const again = await call("/v1/team/invite", { headers: owner, body: { email: "ADM_MEM@shop.test", role: "admin" } });
    expect(again.status).toBe(409);
    expect(again.json.error.code).toBe("already_member");

    // Even a validly signed invite for a member's email can't be used to re-add or re-role them.
    const forged = await signPayloadToken({ email: "adm_mem@shop.test", role: "admin", orgId: "org_default", scope: "oss_team_invite", exp: Date.now() + 600_000 }, SECRET);
    const signup = await call("/api/auth/sign-up/email", {
      headers: { "X-OpenFiliate-Invite": forged },
      body: { email: "adm_mem@shop.test", password: "brand-new-password-1", name: "Mem" },
    });
    expect(signup.status).toBe(409);
    expect(signup.json.error.code).toBe("already_member");
    expect((sq.prepare("SELECT role FROM admin_users WHERE id = 'adm_mem'").get() as J).role).toBe("viewer");
    expect(sq.prepare("SELECT id FROM ba_user WHERE email = 'adm_mem@shop.test'").get()).toBeUndefined();

    // Legitimate: a new person is invited and signs up with the invited role.
    const invited = await call("/v1/team/invite", { headers: owner, body: { email: "new@shop.test", role: "finance" } });
    expect(invited.status).toBe(201);
    const joined = await call("/api/auth/sign-up/email", {
      headers: { "X-OpenFiliate-Invite": invited.json.inviteToken },
      body: { email: "new@shop.test", password: "brand-new-password-1", name: "New" },
    });
    expect(joined.status).toBe(200);
    expect((sq.prepare("SELECT role FROM admin_users WHERE LOWER(email) = 'new@shop.test'").get() as J).role).toBe("finance");
  });
});

describe("Password change checks only the signed-in account's own credential", () => {
  it("a legacy session can't use the Better Auth password of the same email, and vice versa", async () => {
    const { call, sq, addBaUser, addLegacyAdmin, signIn, pw } = await harness();
    // Legacy admin with its own password; a separate Better Auth user shares the address with another password.
    const legacy = await addLegacyAdmin("adm_l", "admin", pw);
    addBaUser("u_other", "adm_l@shop.test", null, await hashPassword("other-account-pass"));
    const wrong = await call("/auth/account/password", { headers: legacy, body: { currentPassword: "other-account-pass", newPassword: "new-password-123" } });
    expect(wrong.status).toBe(400);
    expect(wrong.json.error.code).toBe("invalid_current_password");
    const ok = await call("/auth/account/password", { headers: legacy, body: { currentPassword: "correct-horse-battery", newPassword: "new-password-123" } });
    expect(ok.status).toBe(200);

    // Better Auth session: the admin row's legacy password for the same address doesn't count.
    addBaUser("u_ba", "ba@shop.test", "admin");
    sq.prepare("UPDATE admin_users SET password_hash = ? WHERE id = 'adm_u_ba'").run(await hashPassword("legacy-row-pass"));
    const session = (await signIn("ba@shop.test")).session;
    expect(session).not.toBe("");
    const withRowPw = await call("/auth/account/password", { cookie: session, body: { currentPassword: "legacy-row-pass", newPassword: "new-password-456" } });
    expect(withRowPw.status).toBe(400);
    const own = await call("/auth/account/password", { cookie: session, body: { currentPassword: "correct-horse-battery", newPassword: "new-password-456" } });
    expect(own.status).toBe(200);
  });
});

describe("Leaving the program vs. a brand pause", () => {
  async function partnerSetup() {
    const h = await harness();
    const owner = await h.addLegacyAdmin("adm_brand", "owner");
    const prog = await h.call("/v1/programs", { headers: owner, body: { name: "Regression Program", primaryLandingUrl: "https://shop.test", currency: "USD" } });
    const programId: string = prog.json.data?.id ?? prog.json.id;
    const join = async (email: string) => {
      const r = await h.call("/portal/api/join", { body: { programId, email, displayName: email.split("@")[0], password: "correct-horse-battery" } });
      if (r.status !== 201) throw new Error(`join failed ${r.status} ${JSON.stringify(r.json)} prog=${JSON.stringify(prog.json).slice(0, 300)}`);
      const id = r.json.affiliateId as string;
      h.sq.prepare("UPDATE affiliates SET status = 'active', approved_at = ? WHERE id = ?").run(Date.now(), id);
      return { id, P: { Authorization: `Bearer ${r.json.token as string}` } };
    };
    return { ...h, owner, join };
  }

  it("a brand pause whose note mimics a leave never unlocks withdrawals, and the partner can't 'leave' it", async () => {
    const { call, sq, owner, join } = await partnerSetup();
    const a = await join("paused@creator.test");
    const paused = await call(`/v1/affiliates/${a.id}`, { method: "PATCH", headers: owner, body: { status: "paused", rejectionReason: "Partner left the program: under review" } });
    expect(paused.status).toBe(200);
    const me = await call("/portal/api/me", { headers: a.P });
    expect(me.json.affiliate.leftProgram).toBe(false);
    expect((await call("/portal/api/payout-settings", { method: "PUT", headers: a.P, body: { payoutMethodType: "paypal", payoutDestination: "p@pay.test" } })).status).toBe(403);
    const leave = await call("/portal/api/account/leave", { headers: a.P, body: { confirmEmail: "paused@creator.test", reason: "bye" } });
    expect(leave.status).toBe(409);
    expect(leave.json.error).toEqual({ code: "paused_by_brand", message: "Your account is paused by the brand. Message them to resolve it." });
    const row = sq.prepare("SELECT rejection_reason, left_program_at FROM affiliates WHERE id = ?").get(a.id) as J;
    expect(row).toEqual({ rejection_reason: "Partner left the program: under review", left_program_at: null });
  });

  it("the partner's own leave sets left_program_at (withdrawals stay open); a brand pause or resume clears it", async () => {
    const { call, sq, owner, join } = await partnerSetup();
    const b = await join("leaver@creator.test");
    const left = await call("/portal/api/account/leave", { headers: b.P, body: { confirmEmail: "leaver@creator.test", reason: "Taking a break" } });
    expect(left.status).toBe(200);
    expect((sq.prepare("SELECT left_program_at FROM affiliates WHERE id = ?").get(b.id) as J).left_program_at).toBeGreaterThan(0);
    expect((await call("/portal/api/me", { headers: b.P })).json.affiliate.leftProgram).toBe(true);
    expect((await call("/portal/api/payout-settings", { method: "PUT", headers: b.P, body: { payoutMethodType: "paypal", payoutDestination: "b@pay.test" } })).status).toBeLessThan(300);
    // The brand resumes them, then pauses them: now it's a brand pause.
    expect((await call(`/v1/affiliates/${b.id}`, { method: "PATCH", headers: owner, body: { status: "active" } })).status).toBe(200);
    expect((sq.prepare("SELECT left_program_at FROM affiliates WHERE id = ?").get(b.id) as J).left_program_at).toBeNull();
    sq.prepare("UPDATE affiliates SET left_program_at = 1 WHERE id = ?").run(b.id); // a stale value from before
    await call(`/v1/affiliates/${b.id}`, { method: "PATCH", headers: owner, body: { status: "paused", rejectionReason: "Brand review" } });
    expect((sq.prepare("SELECT left_program_at FROM affiliates WHERE id = ?").get(b.id) as J).left_program_at).toBeNull();
    expect((await call("/portal/api/me", { headers: b.P })).json.affiliate.leftProgram).toBe(false);
  });

  it("backfills left_program_at only for rows whose leave is in the audit log", async () => {
    const sq = new DatabaseSync(":memory:");
    await applyDataPlaneSchema(wrapD1(sq));
    const now = Date.now();
    sq.prepare("INSERT INTO programs (id, org_id, name, slug, primary_landing_url, created_at, updated_at) VALUES ('prg_1', 'org_1', 'P', 'p', 'https://x.test', ?, ?)").run(now, now);
    const ins = sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, rejection_reason, paused_at, created_at) VALUES (?, 'org_1', 'prg_1', ?, ?, ?, ?, 'paused', 'Partner left the program', ?, ?)",
    );
    ins.run("aff_real", "real", "real@x.test", "real@x.test", "Real", now - 5, now - 10);
    ins.run("aff_typed", "typed", "typed@x.test", "typed@x.test", "Typed", now - 5, now - 10);
    sq.prepare("UPDATE affiliates SET left_program_at = NULL").run();
    sq.prepare(
      "INSERT INTO audit_logs (id, org_id, actor_type, actor_id, action, target_type, target_id, created_at) VALUES ('al_1', 'org_1', 'affiliate', 'aff_real', 'affiliate.left_program', 'affiliate', 'aff_real', ?)",
    ).run(now);
    sq.prepare("DELETE FROM data_plane_schema_meta").run();
    await applyDataPlaneSchema(wrapD1(sq));
    expect(sq.prepare("SELECT id, left_program_at FROM affiliates ORDER BY id").all()).toEqual([
      { id: "aff_real", left_program_at: now - 5 },
      { id: "aff_typed", left_program_at: null },
    ]);
  });
});
