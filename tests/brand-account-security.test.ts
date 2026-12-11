/**
 * Brand (workspace) account security on the self-hosted engine: two-factor sign-in with recovery
 * codes, the second sign-in step on every sign-in path, signed-in devices, password change, the
 * workspace "require two-factor" rule, and the self-host security headers.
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
import { interceptBetterAuthSignInForTwoFactor, readBrandMfaPending } from "../packages/auth/src/index.js";

/** In-memory D1 good enough for Drizzle (Better Auth) too. */
function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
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
    sq,
    db: {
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
    } as unknown as D1Database,
  };
}

const ORIGIN = "https://aff.shop.test";
const SECRET = "brand_account_security_secret_32_bytes!";
type J = Record<string, any>;

async function harness(extraEnv: Record<string, unknown> = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const stub = { idFromName: (n: string) => ({ toString: () => n }), get: () => ({}), getByName: () => ({}) } as never;
  const env = {
    DB: db,
    LEDGER_DO: stub,
    COUPON_DO: stub,
    LIVE_DO: stub,
    SIGNING_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    OF_PUBLIC_ORIGIN: "https://partners.example.test",
    ...extraEnv,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  const pw = await hashPassword("correct-horse-battery");
  /** A Better Auth user with a password, mirrored into admin_users as the console does. */
  const addBaUser = (id: string, email: string, role: string) => {
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)").run(id, email, email, now, now);
    sq.prepare("INSERT INTO ba_account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)").run(`acc_${id}`, id, id, pw, now, now);
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'better_auth_managed', ?, ?, 1, ?)").run(`adm_${id}`, email, email, role, now);
  };
  /** A legacy (pre-Better Auth) admin with its own password and session tokens. */
  const addLegacyAdmin = async (id: string, role: string, withPassword = false) => {
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, ?, ?, ?, 1, ?)").run(
      id,
      `${id}@shop.test`,
      withPassword ? pw : "hash",
      id,
      role,
      now,
    );
    const jwt = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SECRET);
    return { Authorization: `Bearer ${jwt}` };
  };
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; cookie?: string } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: {
          "Content-Type": "application/json",
          Origin: ORIGIN,
          ...(init.cookie ? { Cookie: init.cookie } : {}),
          ...(init.headers ?? {}),
        },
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
  const cookieValue = (cookies: string[], name: string) => {
    const c = cookies.find((x) => x.startsWith(`${name}=`));
    return c ? c.split(";")[0]! : "";
  };
  const signIn = async (email: string, password = "correct-horse-battery", ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/130.0 Safari/537.36") => {
    const r = await call("/api/auth/sign-in/email", { body: { email, password }, headers: { "User-Agent": ua } });
    return { ...r, session: cookieValue(r.cookies, "__Secure-better-auth.session_token"), pending: cookieValue(r.cookies, "of_brand_mfa") };
  };
  const emails = () => sq.prepare("SELECT template, to_email, subject FROM email_deliveries ORDER BY rowid").all() as Array<{ template: string; to_email: string; subject: string }>;
  /** Sets up and turns on two-factor for whoever `auth` signs in as; returns the secret, step and codes. */
  const turnOnTwoFactor = async (auth: { cookie?: string; headers?: Record<string, string> }) => {
    const setup = await call("/auth/account/two-factor/setup", { ...auth, body: {} });
    expect(setup.status).toBe(200);
    const secret = setup.json.secret as string;
    const step = totpStep(Date.now());
    const enabled = await call("/auth/account/two-factor/enable", { ...auth, body: { code: await totpCodeAt(secret, step) } });
    expect(enabled.status).toBe(200);
    return { secret, step, recovery: enabled.json.recoveryCodes as string[] };
  };
  return { call, sq, db, addBaUser, addLegacyAdmin, signIn, cookieValue, emails, turnOnTwoFactor };
}

describe("Brand two-factor sign-in (self-host)", () => {
  it("setup → verify → enable, then every password sign-in needs the second step; recovery codes work once; disable needs a code", async () => {
    const { call, sq, addBaUser, signIn, emails, turnOnTwoFactor } = await harness();
    addBaUser("u_owner", "owner@shop.test", "owner");
    const first = await signIn("owner@shop.test");
    expect(first.status).toBe(200);
    expect(first.session).not.toBe("");
    const me = { cookie: first.session };
    expect((await call("/auth/account/security", me)).json.twoFactor).toEqual({ enabled: false, recoveryCodesLeft: 0 });

    // Wrong first code: still off.
    const setup = await call("/auth/account/two-factor/setup", { ...me, body: {} });
    expect(setup.json.otpauthUri).toContain("otpauth://totp/");
    expect((await call("/auth/account/two-factor/enable", { ...me, body: { code: "000000" } })).status).toBe(400);
    const step = totpStep(Date.now());
    const enabled = await call("/auth/account/two-factor/enable", { ...me, body: { code: await totpCodeAt(setup.json.secret, step) } });
    expect(enabled.status).toBe(200);
    const recovery = enabled.json.recoveryCodes as string[];
    expect(recovery).toHaveLength(10);
    // Stored encrypted / hashed only.
    const stored = sq.prepare("SELECT secret_enc, recovery_json FROM brand_two_factor WHERE email = 'owner@shop.test'").get() as J;
    expect(stored.secret_enc).not.toContain(setup.json.secret);
    expect(stored.recovery_json).not.toContain(recovery[0]!.replace(/-/g, ""));
    expect((await call("/auth/account/security", me)).json.twoFactor).toEqual({ enabled: true, recoveryCodesLeft: 10 });

    // Sign in again: no session, only the pending step; the session Better Auth made is deleted.
    const sessionsBefore = (sq.prepare("SELECT COUNT(*) AS n FROM ba_session").get() as { n: number }).n;
    const second = await signIn("owner@shop.test");
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ twoFactorRequired: true });
    expect(second.session).toBe("");
    expect(second.res.headers.get("set-auth-token")).toBeNull();
    expect(second.pending).not.toBe("");
    expect((sq.prepare("SELECT COUNT(*) AS n FROM ba_session").get() as { n: number }).n).toBe(sessionsBefore);
    // The pending cookie is not a session.
    expect((await call("/auth/account/security", { cookie: second.pending })).status).toBe(401);
    expect((await call("/v1/programs", { cookie: second.pending })).status).toBe(401);
    // Wrong code, replayed code: refused. Next code: a real session.
    expect((await call("/auth/two-factor/verify", { cookie: second.pending, body: { code: "123456" } })).status).toBe(400);
    expect((await call("/auth/two-factor/verify", { cookie: second.pending, body: { code: await totpCodeAt(setup.json.secret, step) } })).status).toBe(400);
    const verified = await call("/auth/two-factor/verify", { cookie: second.pending, body: { code: await totpCodeAt(setup.json.secret, step + 1) } });
    expect(verified.status).toBe(200);
    const newSession = verified.cookies.find((c) => c.startsWith("__Secure-better-auth.session_token="))!.split(";")[0]!;
    expect((await call("/auth/account/security", { cookie: newSession })).status).toBe(200);
    expect((await call("/v1/programs", { cookie: newSession })).status).toBe(200);

    // A recovery code works exactly once (any case / dashes).
    const third = await signIn("owner@shop.test");
    const viaRecovery = await call("/auth/two-factor/verify", { cookie: third.pending, body: { recoveryCode: recovery[0]!.toLowerCase() } });
    expect(viaRecovery.json).toMatchObject({ ok: true, usedRecoveryCode: true });
    const fourth = await signIn("owner@shop.test");
    expect((await call("/auth/two-factor/verify", { cookie: fourth.pending, body: { recoveryCode: recovery[0] } })).status).toBe(400);
    expect((await call("/auth/two-factor/verify", { cookie: fourth.pending, body: { recoveryCode: recovery[1] } })).status).toBe(200);
    expect((await call("/auth/account/security", { cookie: newSession })).json.twoFactor.recoveryCodesLeft).toBe(8);

    // A forged / expired pending cookie is refused.
    const forged = second.pending.replace(/.$/, (ch) => (ch === "a" ? "b" : "a"));
    expect((await call("/auth/two-factor/verify", { cookie: forged, body: { recoveryCode: recovery[2] } })).status).toBe(401);
    // Code guesses share one budget per account: the 9th attempt in 10 minutes is refused.
    expect((await call("/auth/account/two-factor/disable", { cookie: newSession, body: { code: "000000" } })).status).toBe(429);
    sq.exec("DELETE FROM auth_rate_limits"); // ten minutes later

    // Turning it off needs a valid factor, and emails the user.
    expect((await call("/auth/account/two-factor/disable", { cookie: newSession, body: { code: "000000" } })).status).toBe(400);
    expect((await call("/auth/account/two-factor/disable", { cookie: newSession, body: { recoveryCode: recovery[2] } })).json).toEqual({ ok: true, enabled: false });
    expect(emails().some((m) => m.template === "admin.two_factor_disabled" && m.to_email === "owner@shop.test")).toBe(true);
    const plain = await signIn("owner@shop.test");
    expect(plain.session).not.toBe("");
  });

  it("legacy /auth/login also stops at the second step and only then returns a session token", async () => {
    const { call, addLegacyAdmin, turnOnTwoFactor } = await harness();
    const auth = await addLegacyAdmin("adm_legacy", "owner", true);
    const { recovery } = await turnOnTwoFactor({ headers: auth });
    const login = await call("/auth/login", { body: { email: "adm_legacy@shop.test", password: "correct-horse-battery" } });
    expect(login.status).toBe(200);
    expect(login.json).toEqual({ twoFactorRequired: true });
    expect(login.cookies.some((c) => c.startsWith("of_admin_sess="))).toBe(false);
    const pending = login.cookies.find((c) => c.startsWith("of_brand_mfa="))!.split(";")[0]!;
    // Better Auth sign-in for the same email can't be used to skip it either (no Better Auth account here).
    const verified = await call("/auth/two-factor/verify", { cookie: pending, body: { recoveryCode: recovery[0] } });
    expect(verified.status).toBe(200);
    expect(typeof verified.json.token).toBe("string");
    expect((await call("/v1/programs", { headers: { Authorization: `Bearer ${verified.json.token}` } })).status).toBe(200);
  });

  it("Google (and any other Better Auth redirect sign-in) is converted into the second step too", async () => {
    const { db, sq, addBaUser, turnOnTwoFactor, signIn } = await harness();
    addBaUser("u_g", "g@shop.test", "owner");
    const s = await signIn("g@shop.test");
    await turnOnTwoFactor({ cookie: s.session });
    // What Better Auth's Google callback answers: a redirect that sets a fresh session cookie.
    const now = Date.now();
    sq.prepare("INSERT INTO ba_session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('sess_google', ?, 'tok_google', ?, ?, 'u_g')").run(now + 86_400_000, now, now);
    const upstream = new Response(null, {
      status: 302,
      headers: [
        ["Location", `${ORIGIN}/app/partners`],
        ["Set-Cookie", "__Secure-better-auth.session_token=tok_google.sig; Path=/; HttpOnly; Secure; SameSite=Lax"],
        ["Set-Cookie", "better-auth.state=; Path=/; Max-Age=0"],
      ],
    });
    const out = await interceptBetterAuthSignInForTwoFactor({ db, signingSecret: SECRET, request: new Request(`${ORIGIN}/api/auth/callback/google?code=x`), response: upstream });
    expect(out.status).toBe(302);
    expect(out.headers.get("Location")).toBe(`${ORIGIN}/auth/login?two_factor=1&next=${encodeURIComponent("/app/partners")}`);
    const outCookies = out.headers.getSetCookie();
    expect(outCookies.some((c) => c.includes("session_token"))).toBe(false);
    expect(outCookies.some((c) => c.startsWith("better-auth.state="))).toBe(true);
    expect(sq.prepare("SELECT id FROM ba_session WHERE id = 'sess_google'").get()).toBeUndefined();
    const pendingCookie = outCookies.find((c) => c.startsWith("of_brand_mfa="))!.split(";")[0]!;
    const claims = await readBrandMfaPending(new Request(ORIGIN, { headers: { Cookie: pendingCookie } }), SECRET);
    expect(claims).toMatchObject({ email: "g@shop.test", kind: "ba", userId: "u_g" });
    // Accounts without two-factor pass through untouched.
    addBaUser("u_plain", "plain@shop.test", "viewer");
    sq.prepare("INSERT INTO ba_session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('sess_plain', ?, 'tok_plain', ?, ?, 'u_plain')").run(now + 86_400_000, now, now);
    const plainRes = new Response(null, { status: 302, headers: [["Location", `${ORIGIN}/app`], ["Set-Cookie", "__Secure-better-auth.session_token=tok_plain.sig; Path=/"]] });
    expect(await interceptBetterAuthSignInForTwoFactor({ db, signingSecret: SECRET, request: new Request(`${ORIGIN}/api/auth/callback/google`), response: plainRes })).toBe(plainRes);
  });
});

describe("Signed-in devices and password change (self-host)", () => {
  it("lists sessions with device details, revokes one, and signs out the others", async () => {
    const { call, addBaUser, signIn } = await harness();
    addBaUser("u_s", "s@shop.test", "owner");
    const mac = await signIn("s@shop.test");
    const phone = await signIn("s@shop.test", "correct-horse-battery", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile/15E148 Safari/604.1");
    const tablet = await signIn("s@shop.test", "correct-horse-battery", "Mozilla/5.0 (Linux; Android 14) Firefox/130.0");
    const list = (await call("/auth/account/security", { cookie: mac.session })).json.sessions as J[];
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    expect(list.map((s) => `${s.browser}/${s.os}`).sort()).toEqual(["Chrome/macOS", "Firefox/Android", "Safari/iOS"]);
    const phoneRow = list.find((s) => s.os === "iOS")!;
    expect((await call(`/auth/account/sessions/${phoneRow.id}`, { method: "DELETE", cookie: mac.session })).status).toBe(200);
    expect((await call("/auth/account/security", { cookie: phone.session })).status).toBe(401);
    expect((await call(`/auth/account/sessions/${phoneRow.id}`, { method: "DELETE", cookie: mac.session })).status).toBe(404);
    const others = await call("/auth/account/sessions/revoke-others", { cookie: mac.session, body: {} });
    expect(others.json).toMatchObject({ ok: true, removed: 1 });
    expect((await call("/auth/account/security", { cookie: tablet.session })).status).toBe(401);
    expect((await call("/auth/account/security", { cookie: mac.session })).json.sessions).toHaveLength(1);
    // API keys can't manage a person's security.
    expect((await call("/auth/account/security", { headers: { Authorization: "Bearer of_sk_live_nope" } })).status).toBe(401);
  });

  it("changing the password needs the current one, signs out other devices and emails the user", async () => {
    const { call, addBaUser, signIn, emails, addLegacyAdmin } = await harness();
    addBaUser("u_p", "p@shop.test", "owner");
    const here = await signIn("p@shop.test");
    const there = await signIn("p@shop.test");
    expect((await call("/auth/account/password", { cookie: here.session, body: { currentPassword: "wrong-password", newPassword: "new-horse-battery" } })).status).toBe(400);
    expect((await call("/auth/account/password", { cookie: here.session, body: { currentPassword: "correct-horse-battery", newPassword: "short" } })).status).toBe(400);
    const changed = await call("/auth/account/password", { cookie: here.session, body: { currentPassword: "correct-horse-battery", newPassword: "new-horse-battery" } });
    expect(changed.json).toMatchObject({ ok: true, signedOutOthers: 1 });
    expect((await call("/auth/account/security", { cookie: there.session })).status).toBe(401);
    expect((await call("/auth/account/security", { cookie: here.session })).status).toBe(200);
    expect((await signIn("p@shop.test")).session).toBe("");
    expect((await signIn("p@shop.test", "new-horse-battery")).session).not.toBe("");
    expect(emails().some((m) => m.template === "admin.password_changed" && m.to_email === "p@shop.test")).toBe(true);

    // Legacy session tokens: the old token stops working, the device that changed it gets a new one.
    const legacyAuth = await addLegacyAdmin("adm_lp", "admin", true);
    const legacyChanged = await call("/auth/account/password", { headers: legacyAuth, body: { currentPassword: "correct-horse-battery", newPassword: "another-horse-1" } });
    expect(legacyChanged.status).toBe(200);
    expect((await call("/v1/programs", { headers: legacyAuth })).status).toBe(401);
    expect((await call("/v1/programs", { headers: { Authorization: `Bearer ${legacyChanged.json.token}` } })).status).toBe(200);
  });
});

describe("Workspace rule: require two-factor sign-in for all members (self-host)", () => {
  it("owner only, owner must have it first; members without it are sent to set it up and can't use the console until they do", async () => {
    const { call, addBaUser, signIn, addLegacyAdmin, turnOnTwoFactor } = await harness();
    addBaUser("u_own", "own@shop.test", "owner");
    const owner = { cookie: (await signIn("own@shop.test")).session };
    const member = await addLegacyAdmin("adm_member", "admin");
    // Not the owner: refused. Owner without two-factor: refused.
    expect((await call("/auth/account/workspace-policy", { method: "PUT", headers: member, body: { requireTwoFactor: true } })).status).toBe(403);
    expect((await call("/auth/account/workspace-policy", { method: "PUT", ...owner, body: { requireTwoFactor: true } })).json.error.code).toBe("owner_two_factor_required");
    await turnOnTwoFactor(owner);
    expect((await call("/auth/account/workspace-policy", { method: "PUT", ...owner, body: { requireTwoFactor: true } })).json).toEqual({ requireTwoFactor: true });

    // The member: still signed in, told to set it up, and nothing else works.
    const blocked = await call("/v1/programs", { headers: member });
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.code).toBe("two_factor_setup_required");
    const status = await call("/auth/status", { headers: member });
    expect(status.json).toMatchObject({ authenticated: true, twoFactorSetupRequired: true });
    expect((await call("/auth/account/security", { headers: member })).json.twoFactorSetupRequired).toBe(true);
    // The team list shows who has it.
    const team = await call("/v1/team", owner);
    expect(team.json.requireTwoFactor).toBe(true);
    expect(Object.fromEntries((team.json.data as J[]).map((m) => [m.email, m.two_factor_enabled]))).toEqual({ "own@shop.test": 1, "adm_member@shop.test": 0 });
    // Setting it up lifts the block; it can't then be turned off while the rule is on.
    const { recovery } = await turnOnTwoFactor({ headers: member });
    expect((await call("/v1/programs", { headers: member })).status).toBe(200);
    expect((await call("/auth/account/two-factor/disable", { headers: member, body: { recoveryCode: recovery[0] } })).json.error.code).toBe("two_factor_required_by_workspace");
    expect((await call("/auth/status", { headers: member })).json.twoFactorSetupRequired).toBe(false);
  });
});

describe("Self-host security headers", () => {
  it("adds Permissions-Policy, narrows connect-src to configured origins, and makes HSTS preload opt-in", async () => {
    const { call } = await harness({ OF_CSP_CONNECT_SRC: "https://api.example.test, javascript:alert(1) https://evil.test/path wss://live.example.test" });
    const page = await call("/auth/login");
    expect(page.res.headers.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=(), payment=(), usb=()");
    const csp = page.res.headers.get("Content-Security-Policy")!;
    const connect = csp.split("; ").find((d) => d.startsWith("connect-src"))!;
    expect(connect).not.toMatch(/\shttps:(\s|$)/);
    expect(connect).not.toMatch(/\swss:(\s|$)/);
    expect(connect).toContain("'self'");
    expect(connect).toContain("https://partners.example.test");
    expect(connect).toContain("https://api.example.test");
    expect(connect).toContain("wss://live.example.test");
    expect(connect).not.toContain("evil.test");
    expect(connect).not.toContain("javascript");
    expect(page.res.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
    const preload = await (await harness({ OF_HSTS_PRELOAD: "1" })).call("/auth/login");
    expect(preload.res.headers.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains; preload");
  });
});
