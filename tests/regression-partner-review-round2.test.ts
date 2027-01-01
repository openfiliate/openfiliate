/**
 * Findings of the partner-journey review of 2026-12-31 (each reproduced before it was fixed):
 * an invitation showed another program's terms and issued two promo codes; paused partners could not sign in
 * with Google or message the brand; a balance under the payout minimum locked partners in; code links gave
 * shoppers raw JSON or did nothing for app stores; a pending membership trapped the program switcher.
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


const google: { session: any } = { session: null };
vi.mock("../packages/auth/src/index.ts", async (importOriginal) => {
  const orig = (await importOriginal()) as any;
  return { ...orig, resolveBetterAuthSession: async (...a: any[]) => google.session ?? orig.resolveBetterAuthSession(...a), betterAuthGoogleVouchesFor: async () => true, betterAuthCredentialsTrusted: async () => true };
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
  const signingSecret = "partner_round2_test_secret_32_bytes_min!";
  const env = { DB: db, LEDGER_DO: wrapDo(ledgerStub), COUPON_DO: wrapDo(couponDo), LIVE_DO: wrapDo({ broadcastEvent: async () => {} }), SIGNING_SECRET: signingSecret };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  await applyDataPlaneSchema(db);
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_p2', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)")
    .bind(now)
    .run();
  const ownerJwt = await signPayloadToken(
    { sub: "adm_p2", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "Program A", primaryLandingUrl: "https://acme.io", currency: "USD", autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 }) })).json()) as J;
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

const JSON_H = { "Content-Type": "application/json" };
const read = async (r: Response) => {
  const text = await r.text();
  try {
    return { status: r.status, json: JSON.parse(text) as J, text };
  } catch {
    return { status: r.status, json: {} as J, text };
  }
};

/** An invited, active partner "maya" with the promo code MAYA10 in program A, and a newer program B. */
async function invited(opts: { code?: string; locale?: string } = {}) {
  const t = await setup();
  await new Promise((r) => setTimeout(r, 5));
  const b = await read(
    await t.call("/v1/programs", { method: "POST", headers: t.H, body: JSON.stringify({ name: "Program B", primaryLandingUrl: "https://b.acme.io", currency: "USD", autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 }) }),
  );
  t.sq.prepare("UPDATE programs SET terms_markdown = 'TERMS OF A', auto_coupon_template = '{HANDLE}20' WHERE id = ?").run(t.programId);
  const inv = await read(
    await t.call(`/v1/programs/${t.programId}/invitations`, { method: "POST", headers: t.H, body: JSON.stringify({ programId: t.programId, email: "maya@creator.test", displayName: "Maya" }) }),
  );
  const inviteUrl = new URL(inv.json.inviteUrl);
  const accept = (preferredCouponCode: string | undefined = opts.code ?? "MAYA10") =>
    t
      .call(`/portal/api/invitations/${inviteUrl.searchParams.get("invite")}/accept`, {
        method: "POST",
        headers: { ...JSON_H, "X-OpenFiliate-Locale": opts.locale ?? "de" },
        body: JSON.stringify({ displayName: "Maya", password: "correct-horse-battery", preferredCouponCode }),
      })
      .then(read);
  return { ...t, programB: (b.json.data?.id ?? b.json.id) as string, inviteUrl, accept };
}

/** Joined: the invitation is accepted. */
async function joined() {
  const t = await invited();
  const acc = await t.accept();
  expect(acc.status).toBe(201);
  const id = acc.json.affiliateId as string;
  t.sq.prepare("UPDATE affiliates SET email_verified_at = 1 WHERE id = ?").run(id);
  const post = (path: string, body: unknown) => t.call(path, { method: "POST", headers: t.P(acc.json.token), body: JSON.stringify(body) }).then(read);
  const balance = (payable: number, pending = 0) =>
    t.sq
      .prepare(
        "INSERT INTO affiliate_balances_projection (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at) VALUES ('org_default', ?, 'live', ?, 'USD', ?, ?, 0, 0, 1, 1)",
      )
      .run(t.programId, id, pending, payable);
  return { ...t, id, token: acc.json.token as string, post, balance };
}

const HTML = { Accept: "text/html,application/xhtml+xml" };
const IPHONE = { ...HTML, "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)" };

describe("invitations", () => {
  it("the link names the invited program, so its terms are shown and not the newest program's", async () => {
    const t = await invited();
    expect(t.inviteUrl.searchParams.get("program")).toBe(t.programId);
    const page = await read(await t.call(`/portal/api/public-program?programId=${t.inviteUrl.searchParams.get("program")}`));
    expect(page.json.data.name).toBe("Program A");
    expect(page.json.data.terms_markdown).toBe("TERMS OF A");
  });

  it("issues exactly the code the partner chose and keeps their language", async () => {
    const t = await invited();
    const acc = await t.accept();
    expect(acc.status).toBe(201);
    expect(acc.json.couponCode).toBe("MAYA10");
    expect(t.sq.prepare("SELECT code FROM coupons").all().map((r) => (r as J).code)).toEqual(["MAYA10"]);
    expect((t.sq.prepare("SELECT preferred_locale FROM affiliates WHERE id = ?").get(acc.json.affiliateId) as J).preferred_locale).toBe("de");
  });

  it("keeps everything the form asked for: link name, answers and the agreed terms version", async () => {
    const t = await invited();
    t.sq.prepare("UPDATE programs SET terms_version = 3 WHERE id = ?").run(t.programId);
    const send = (body: object) =>
      t
        .call(`/portal/api/invitations/${t.inviteUrl.searchParams.get("invite")}/accept`, { method: "POST", headers: JSON_H, body: JSON.stringify({ displayName: "Maya", password: "correct-horse-battery", ...body }) })
        .then(read);
    expect((await send({ referralHandle: "admin" })).json.error.code).toBe("handle_not_allowed");
    const acc = await send({ referralHandle: "maya-films", applicationAnswers: { social_handle: "youtube.com/@maya", source: "forged" } });
    expect(acc.status).toBe(201);
    const row = t.sq.prepare("SELECT referral_handle, accepted_terms_version, application_answers_json FROM affiliates WHERE id = ?").get(acc.json.affiliateId) as J;
    expect(row.referral_handle).toBe("maya-films");
    expect(row.accepted_terms_version).toBe(3);
    expect(JSON.parse(row.application_answers_json)).toEqual({ social_handle: "youtube.com/@maya" });
  });

  it("asks for another code instead of quietly giving a different one, and the invitation stays usable", async () => {
    const t = await invited();
    expect((await t.accept("AB")).json.error.code).toBe("invalid_coupon_code");
    await t.join("other@creator.test", "Other");
    t.sq.prepare("UPDATE coupons SET code = 'TAKEN1' WHERE 1 = 1").run();
    const other = t.sq.prepare("SELECT id FROM affiliates WHERE email = 'other@creator.test'").get() as J;
    t.sq
      .prepare("INSERT OR IGNORE INTO coupons (id, org_id, program_id, affiliate_id, env_mode, code, status, created_at, updated_at) VALUES ('cpn_x', 'org_default', ?, ?, 'live', 'TAKEN1', 'active', 1, 1)")
      .run(t.programId, other.id);
    const taken = await t.accept("TAKEN1");
    expect([taken.status, taken.json.error.code]).toEqual([409, "coupon_taken"]);
    expect(t.sq.prepare("SELECT 1 FROM affiliates WHERE email = 'maya@creator.test'").get()).toBeUndefined();
    expect((await t.accept("MAYA10")).status).toBe(201);
  });
});

describe("paused partners", () => {
  it("can sign in with Google, as with a password, and message the brand", async () => {
    const t = await joined();
    t.sq.prepare("UPDATE affiliates SET status = 'paused', paused_at = 1, rejection_reason = 'check' WHERE id = ?").run(t.id);
    google.session = { email: "maya@creator.test", emailVerified: true, name: "Maya", userId: "u1" };
    try {
      const g = await read(
        await t.call("/portal/api/auth/google-session", { method: "POST", headers: { ...JSON_H, Origin: "https://aff.acme.io" }, body: JSON.stringify({ mode: "login" }) }),
      );
      expect(g.status).toBe(200);
      expect(g.json.affiliate.status).toBe("paused");
      t.sq.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = ?").run(t.id);
      const banned = await t.call("/portal/api/auth/google-session", { method: "POST", headers: { ...JSON_H, Origin: "https://aff.acme.io" }, body: JSON.stringify({ mode: "login" }) });
      expect(banned.status).toBe(403);
    } finally {
      google.session = null;
    }
    t.sq.prepare("UPDATE affiliates SET status = 'paused' WHERE id = ?").run(t.id);
    expect((await t.post("/portal/api/messages", { body: "Why am I paused?" })).status).toBeLessThan(300);
  });
});

describe("leaving with a balance under the payout minimum", () => {
  const confirmEmail = "maya@creator.test";

  it("is possible, and the rest can then be withdrawn", async () => {
    const t = await joined();
    t.balance(500);
    expect((await t.post("/portal/api/payout-requests", {})).status).toBeGreaterThanOrEqual(400);
    const left = await t.post("/portal/api/account/leave", { confirmEmail });
    expect(left.status).toBe(200);
    const me = await read(await t.call("/portal/api/me", { headers: t.P(t.token) }));
    expect(me.json.affiliate.leftProgram).toBe(true);
    expect(me.json.program.minPayoutMinor).toBe(0);
    // The mandatory agreement can still be signed (404 here: there is none), so it can't block the payout.
    expect((await t.post("/portal/api/contracts/x/accept", { signerFullName: "Maya X" })).status).toBe(404);
  });

  it("still waits for pending earnings and for a balance that can be cashed out normally", async () => {
    const t = await joined();
    t.balance(500, 100);
    expect((await t.post("/portal/api/account/leave", { confirmEmail })).json.error.code).toBe("balance_outstanding");
    t.sq.prepare("UPDATE affiliate_balances_projection SET pending_minor = 0, payable_minor = 5000").run();
    expect((await t.post("/portal/api/account/leave", { confirmEmail })).status).toBe(409);
    expect((await t.post("/portal/api/account/erase", { confirmEmail, giveUpBalance: true })).status).toBe(409);
  });

  it("lets a partner erase their data only after giving the rest up, which is recorded", async () => {
    const t = await joined();
    t.balance(500);
    const refused = await t.post("/portal/api/account/erase", { confirmEmail });
    expect([refused.status, refused.json.error.canGiveUpBalance]).toEqual([409, true]);
    expect((await t.post("/portal/api/account/erase", { confirmEmail, giveUpBalance: true })).status).toBe(200);
    const log = t.sq.prepare("SELECT * FROM audit_logs WHERE action = 'affiliate.self_erased'").get() as J;
    expect(JSON.stringify(log)).toContain("givenUpMinor");
    expect((t.sq.prepare("SELECT email FROM affiliates WHERE id = ?").get(t.id) as J).email).toContain("redacted");
    // The log still says that someone was invited, no longer who.
    const invited = t.sq.prepare("SELECT diff_json FROM audit_logs WHERE action = 'invitation.created'").all() as J[];
    expect(invited).toHaveLength(1);
    expect(JSON.stringify(invited)).toContain("redacted");
    expect(JSON.stringify(t.sq.prepare("SELECT * FROM audit_logs").all()).toLowerCase()).not.toContain(confirmEmail.toLowerCase());
  });
});

describe("promo code links", () => {
  it("send shoppers to the brand's page when the code has ended, without the code", async () => {
    const t = await joined();
    const ok = await t.call("/c/MAYA10");
    expect(ok.headers.get("location")).toBe("https://acme.io/?promo=MAYA10");
    t.sq.prepare("UPDATE coupons SET expires_at = 1").run();
    const ended = await t.call("/c/MAYA10");
    expect([ended.status, ended.headers.get("location")]).toEqual([302, "https://acme.io/"]);
    t.sq.prepare("UPDATE coupons SET expires_at = NULL").run();
    t.sq.prepare("UPDATE affiliates SET status = 'paused' WHERE id = ?").run(t.id);
    expect((await t.call("/c/MAYA10")).headers.get("location")).toBe("https://acme.io/");
  });

  it("show the code to copy when the program's page is an app store", async () => {
    const t = await joined();
    t.sq.prepare("UPDATE programs SET primary_landing_url = 'https://apps.apple.com/us/app/x/id123', android_play_store_url = 'https://play.google.com/store/apps/details?id=x' WHERE id = ?").run(t.programId);
    const page = await t.call("/c/MAYA10", { headers: IPHONE });
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html).toContain('data-code="MAYA10"');
    expect(html).toContain('href="https://apps.apple.com/us/app/x/id123"');
    expect(page.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    const android = await (await t.call("/c/MAYA10", { headers: { ...HTML, "User-Agent": "Mozilla/5.0 (Linux; Android 16)" } })).text();
    expect(android).toContain("https://play.google.com/store/apps/details?id=x");
  });

  it("an unknown code or link is a readable page for people and JSON for programs", async () => {
    const t = await joined();
    for (const path of ["/c/NOPE99", "/r/nope-nope"]) {
      const page = await t.call(path, { headers: { ...HTML, "Accept-Language": "de" } });
      expect(page.status).toBe(404);
      expect(page.headers.get("content-type")).toContain("text/html");
      expect(await page.text()).toContain("Dieser Link ist nicht aktiv");
      expect((await read(await t.call(path))).json.error.code).toMatch(/not_found/);
    }
  });
});

describe("portal", () => {
  it("a partner looking at a pending application can switch back to their active program", async () => {
    const t = await joined();
    t.sq.prepare("UPDATE programs SET auto_approve_affiliates = 0 WHERE id = ?").run(t.programB);
    const b = await read(
      await t.call("/portal/api/join", { method: "POST", headers: JSON_H, body: JSON.stringify({ programId: t.programB, email: "maya@creator.test", displayName: "Maya", password: "correct-horse-battery" }) }),
    );
    expect(b.json.status).toBe("pending");
    const move = () => t.call("/portal/api/switch-program", { method: "POST", headers: t.P(b.json.token), body: JSON.stringify({ affiliateId: t.id }) });
    // Still only with a confirmed address: anyone could apply with someone else's.
    t.sq.prepare("UPDATE affiliates SET email_verified_at = NULL WHERE id = ?").run(b.json.affiliateId);
    expect((await read(await move())).json.error.code).toBe("email_verification_required");
    t.sq.prepare("UPDATE affiliates SET email_verified_at = 1 WHERE id = ?").run(b.json.affiliateId);
    expect((await move()).status).toBe(200);
  });

  it("shows the same hold period on the Links and Earnings tabs", async () => {
    const t = await joined();
    t.sq.prepare("INSERT INTO affiliate_groups (id, org_id, program_id, name, hold_window_days, created_at) VALUES ('grp1', 'org_default', ?, 'Gold', 7, 1)").run(t.programId);
    t.sq.prepare("UPDATE affiliates SET group_id = 'grp1' WHERE id = ?").run(t.id);
    const me = await read(await t.call("/portal/api/me", { headers: t.P(t.token) }));
    const rules = await read(await t.call("/portal/api/attribution-rules", { headers: t.P(t.token) }));
    expect([me.json.program.holdWindowDays, rules.json.data.holdWindowDays]).toEqual([7, 7]);
  });
});

describe("programs", () => {
  it("refuse a currency change instead of answering OK and ignoring it", async () => {
    const t = await setup();
    const patch = (body: unknown) => t.call(`/v1/programs/${t.programId}`, { method: "PATCH", headers: t.H, body: JSON.stringify(body) }).then(read);
    const res = await patch({ currency: "EUR" });
    expect(res.status).toBe(400);
    expect(res.text).toContain("currency");
    expect((await patch({ currency: "usd", name: "Program A2" })).status).toBe(200);
  });
});
