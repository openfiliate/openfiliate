/**
 * Regression review follow-ups (engine):
 * - Google pre-hijack hook keeps two-factor that is ON (only password/sessions are dropped).
 * - Shared short domain: a retirement hides only links registered after the retired one.
 * - Referral widget: a verified caller's portal sign-in matches the exact email, not the normalized one.
 * - left_program_at is cleared on transitions to active / rejected.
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

import { createOpenFiliateAuth } from "../packages/auth/src/index.js";
import { signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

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

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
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
            return { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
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
          return { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerDo = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "regression_auth_2_secret_32_bytes_min!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerDo),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET: signingSecret,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    OF_PUBLIC_ORIGIN: "https://partners.example.test",
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  sq.prepare(
    "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_owner', 'org_default', 'owner@shop.test', 'hash', 'Owner', 'owner', 1, ?)",
  ).run(now);
  const ownerJwt = await signPayloadToken(
    { sub: "adm_owner", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const owner = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: init.headers ?? owner,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        redirect: "manual",
      }),
      env as never,
      ctx,
    );
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: res.status, json: json as J, headers: res.headers };
  };
  const mkProgram = async (name: string) => {
    const prg = await call("/v1/programs", { body: { name, primaryLandingUrl: `https://${name.toLowerCase()}.test` } });
    expect(prg.status).toBe(201);
    return { id: prg.json.data.id as string, pkLive: prg.json.keys.live as string };
  };
  const mkPartner = async (programId: string, handle: string, extra: Record<string, unknown> = {}) => {
    const r = await call("/v1/affiliates", { body: { programId, email: `${handle}@p.test`, displayName: handle, referralHandle: handle, ...extra } });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const mkKey = async (scopes: string[]) => {
    const k = await call("/v1/api-keys", { body: { keyType: "secret", label: scopes.join(","), envMode: "live", scopes } });
    expect(k.status).toBeLessThan(300);
    return { "Content-Type": "application/json", Authorization: `Bearer ${k.json.key}` };
  };
  return { call, sq, db, mkProgram, mkPartner, mkKey };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Google pre-hijack hook keeps two-factor that is on", () => {
  it("drops the unproven password and sessions, keeps enabled 2FA, drops only an unfinished setup", async () => {
    const { db, sq } = createMemoryD1();
    await applyDataPlaneSchema(db);
    const now = Date.now();
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES ('u_owner', 'o', 'owner@shop.test', 0, ?, ?)").run(now, now);
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES ('u_half', 'h', 'half@shop.test', 0, ?, ?)").run(now, now);
    sq.prepare("INSERT INTO ba_account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES ('acc_o', 'u_owner', 'credential', 'u_owner', 'pw', ?, ?)").run(now, now);
    sq.prepare("INSERT INTO ba_session (id, expires_at, token, created_at, updated_at, user_id) VALUES ('s_o', ?, 'tok_o', ?, ?, 'u_owner')").run(now + 86_400_000, now, now);
    sq.prepare("INSERT INTO brand_two_factor (email, secret_enc, enabled_at, updated_at) VALUES ('owner@shop.test', 'enc', ?, ?)").run(now, now);
    sq.prepare("INSERT INTO brand_two_factor (email, pending_secret_enc, enabled_at, updated_at) VALUES ('half@shop.test', 'enc', NULL, ?)").run(now);
    const auth = createOpenFiliateAuth({ db, secret: "regression_auth_2_secret_32_bytes_min!!", baseURL: "https://aff.shop.test" });
    const hook = (auth.options.databaseHooks as any).account.create.before as (a: unknown) => Promise<void>;
    // Only Google's own ID token saying it verified the address counts as proof.
    const idToken = (email: string) =>
      `e30.${Buffer.from(JSON.stringify({ iss: "https://accounts.google.com", email, email_verified: true })).toString("base64url")}.sig`;
    await hook({ providerId: "google", userId: "u_owner", idToken: idToken("owner@shop.test") });
    await hook({ providerId: "google", userId: "u_half", idToken: idToken("half@shop.test") });
    // Attack (mailbox / provider only) can't strip the owner's second factor.
    expect(sq.prepare("SELECT email, enabled_at IS NOT NULL AS on_ FROM brand_two_factor ORDER BY email").all()).toEqual([{ email: "owner@shop.test", on_: 1 }]);
    // Password and sessions set while unproven are still dropped.
    expect(sq.prepare("SELECT id FROM ba_account WHERE user_id = 'u_owner' AND provider_id = 'credential'").get()).toBeUndefined();
    expect(sq.prepare("SELECT id FROM ba_session WHERE user_id = 'u_owner'").get()).toBeUndefined();
  });
});

describe("Shared short domain: only the first registrant's retirement hides a slug", () => {
  const seedOrg = (sq: DatabaseSync, org: string, now: number) => {
    sq.prepare(
      "INSERT INTO programs (id, org_id, slug, name, primary_landing_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
    ).run(`prg_${org}`, org, org, org, `https://${org}.example`, now, now);
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'P', 'active', ?)",
    ).run(`aff_${org}`, org, `prg_${org}`, `h${org}`, `${org}@x.test`, `${org}@x.test`, now);
  };
  const addLink = (sq: DatabaseSync, org: string, id: string, slug: string, createdAt: number) =>
    sq.prepare(
      "INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, 'direct', ?)",
    ).run(id, org, `prg_${org}`, `aff_${org}`, slug, `https://${org}.example/`, createdAt);

  it("a later registrant creating and deleting the same slug can't take down the older live link", async () => {
    const { call, sq } = await harness();
    const now = Date.now();
    seedOrg(sq, "org_a", now);
    seedOrg(sq, "org_b", now);
    addLink(sq, "org_a", "lnk_a", "spring", now - 60_000);
    // Attack: org_b registers /spring later and deletes it (its retirement records its own link's age).
    sq.prepare("INSERT INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at) VALUES ('org_b', 'spring', ?, ?)").run(now, now - 1_000);
    const res = await call("/r/spring");
    expect([301, 302, 303, 307]).toContain(res.status);
    expect(res.headers.get("location") ?? "").toContain("org_a.example");
  });

  it("the first registrant's retirement still keeps a newer link of another workspace from taking the traffic", async () => {
    const { call, sq } = await harness();
    const now = Date.now();
    seedOrg(sq, "org_a", now);
    seedOrg(sq, "org_b", now);
    addLink(sq, "org_b", "lnk_b", "autumn", now - 1_000);
    sq.prepare("INSERT INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at) VALUES ('org_a', 'autumn', ?, ?)").run(now, now - 60_000);
    expect((await call("/r/autumn")).status).toBe(404);
  });

  it("deleting a link stores when it was created", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Slugs");
    const aff = await mkPartner(programId, "rio", { autoApprove: true });
    const made = await call("/v1/links", { body: { programId, affiliateId: aff, shortSlug: "rio-promo", destinationUrl: "https://slugs.test/x" } });
    expect(made.status).toBe(201);
    const createdAt = (sq.prepare("SELECT created_at FROM referral_links WHERE id = ?").get(made.json.data.id) as J).created_at as number;
    expect((await call(`/v1/links/${made.json.data.id}`, { method: "DELETE" })).status).toBe(200);
    expect(sq.prepare("SELECT link_created_at FROM retired_short_slugs WHERE short_slug = 'rio-promo'").get()).toEqual({ link_created_at: createdAt });
  });
});

describe("Referral widget mints portal sign-in only for the exact email", () => {
  it("a verified call for jane+x@ does not sign in as jane@; the exact address still does", async () => {
    const { call, sq, mkProgram, mkPartner, mkKey } = await harness();
    const { id: programId } = await mkProgram("Widget");
    await mkPartner(programId, "jane", { autoApprove: true });
    const reader = await mkKey(["affiliates:read"]);

    const tagged = await call("/v1/sdk/referral-widget", { headers: reader, body: { programId, email: "jane+x@p.test" } });
    expect([tagged.status, tagged.json.error?.code]).toEqual([409, "partner_email_mismatch"]);
    expect(JSON.stringify(tagged.json)).not.toContain("sso=");
    expect(sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'affiliate.sso_token_minted'").get()).toEqual({ n: 0 });

    const exact = await call("/v1/sdk/referral-widget", { headers: reader, body: { programId, email: "JANE@p.test" } });
    expect(exact.status).toBe(200);
    expect(exact.json.verified).toBe(true);
    expect(new URL(exact.json.portalSsoUrl as string).searchParams.get("sso")).toBeTruthy();
  });
});

describe("left_program_at is cleared when a partner becomes active or rejected", () => {
  it("reject and approve both clear it", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Leavers");
    const a = await mkPartner(programId, "lena");
    const b = await mkPartner(programId, "omar");
    // Stale marker from an earlier leave on two applications awaiting review.
    sq.prepare("UPDATE affiliates SET status = 'pending', approved_at = NULL, left_program_at = 123 WHERE id IN (?, ?)").run(a, b);
    const left = (id: string) => (sq.prepare("SELECT left_program_at FROM affiliates WHERE id = ?").get(id) as J).left_program_at;

    const rej = await call(`/v1/affiliates/${a}`, { method: "PATCH", body: { status: "rejected", rejectionReason: "not a fit" } });
    expect(rej.status).toBe(200);
    expect(left(a)).toBeNull();

    const appr = await call(`/v1/affiliates/${b}`, { method: "PATCH", body: { status: "active" } });
    expect(appr.status).toBe(200);
    expect((sq.prepare("SELECT status FROM affiliates WHERE id = ?").get(b) as J).status).toBe("active");
    expect(left(b)).toBeNull();
  });
});
