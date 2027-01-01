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
  buildMagicLinkUrl,
  generateMagicLinkToken,
  hashMagicLinkToken,
  isWellFormedMagicLinkToken,
  redactEmailLogSecrets,
  renderMagicLinkEmail,
  sanitizeMagicLinkReturnTo,
  signPayloadToken,
  tForLocale,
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
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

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
  const signingSecret = "r40_magic_link_secret_32_bytes_minimum!!";
  const env = { DB: db, LEDGER_DO: wrapDo(ledgerStub), COUPON_DO: wrapDo(couponDo), LIVE_DO: wrapDo({ broadcastEvent: async () => {} }), SIGNING_SECRET: signingSecret, RESEND_API_KEY: "re_test_key" };
  const outbox: Array<{ to: string; subject: string; html: string; text: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("https://api.resend.com/")) {
      const b = JSON.parse(String(init?.body ?? "{}")) as { to: string[]; subject: string; html: string; text: string };
      outbox.push({ to: b.to[0]!, subject: b.subject, html: b.html, text: b.text });
      return new Response(JSON.stringify({ id: `em_${outbox.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
    await Promise.all(pending.splice(0));
    return res;
  };
  await applyDataPlaneSchema(db);
  const now = Date.now();
  sq.prepare(
    "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_40', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
  ).run(now);
  const ownerJwt = await signPayloadToken(
    { sub: "adm_40", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "R40 Program", primaryLandingUrl: "https://acme.io", currency: "USD" }) })).json()) as J;
  const programId: string = prog.data?.id ?? prog.id;
  const join = async (email: string) => {
    const r = (await (
      await call("/portal/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ programId, email, displayName: email.split("@")[0], password: "correct-horse-battery" }),
      })
    ).json()) as J;
    if (!r.affiliateId) throw new Error(`join failed: ${JSON.stringify(r)}`);
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(r.affiliateId);
    outbox.length = 0;
    return r.affiliateId as string;
  };
  const json = { "Content-Type": "application/json" };
  const requestLink = (email: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    call("/portal/api/auth/magic-link/request", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ email, ...extra }) });
  const consume = (token: string, headers: Record<string, string> = {}) =>
    call("/portal/api/auth/magic-link/consume", { method: "POST", headers: { ...json, ...headers }, body: JSON.stringify({ token }) });
  const tokenFrom = (mail: { html: string; text: string }) => {
    const m = /#magic_token=([A-Za-z0-9_%-]+)/.exec(mail.text);
    return m ? decodeURIComponent(m[1]!) : "";
  };
  return { call, sq, db, outbox, join, requestLink, consume, tokenFrom, programId };
}

describe("Round 40: passwordless partner sign-in (email me a sign-in link)", () => {
  it("core helpers: 256-bit tokens, purpose-bound hashes, safe return paths, fragment links, localized plain email", async () => {
    const a = generateMagicLinkToken();
    const b = generateMagicLinkToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isWellFormedMagicLinkToken(a)).toBe(true);
    expect(isWellFormedMagicLinkToken("short")).toBe(false);
    expect(await hashMagicLinkToken(a, "portal_membership")).not.toBe(await hashMagicLinkToken(a, "merchant"));
    expect(await hashMagicLinkToken(a, "portal_membership")).not.toContain(a);

    expect(sanitizeMagicLinkReturnTo("/portal?tab=links")).toBe("/portal?tab=links");
    expect(sanitizeMagicLinkReturnTo("/brand-m/portal")).toBe("/brand-m/portal");
    for (const bad of ["//evil.com", "https://evil.com/x", "/\\evil.com", "\\\\evil.com", "javascript:alert(1)", "/a\nb", "portal", " //evil.com"]) {
      expect(sanitizeMagicLinkReturnTo(bad), bad).toBeNull();
    }
    expect(buildMagicLinkUrl("https://p.io/portal?x=1#old", "tok_abc")).toBe("https://p.io/portal?x=1#magic_token=tok_abc");

    const mail = renderMagicLinkEmail({ brandName: "OpenFiliate", portalUrl: "https://app.openfiliate.com" }, { signInUrl: "https://app.openfiliate.com/auth/login#magic_token=abc" });
    expect(mail.subject).toBe("Your OpenFiliate sign-in link");
    expect(mail.text).toContain("expires in 15 minutes");
    expect(mail.text).toContain("ignore this email");
    const ja = renderMagicLinkEmail({ brandName: "Acme", portalUrl: "https://a.io", locale: "ja" }, { signInUrl: "https://a.io/portal#magic_token=abc" });
    expect(ja.subject).toBe(tForLocale("ja", "emails.magicLinkSubject", { brand: "Acme" }));
    expect(ja.subject).not.toBe("Your Acme sign-in link");
    expect(redactEmailLogSecrets(`go https://x/#magic_token=${encodeURIComponent(a)} or ${a}`, [a])).not.toContain(a);
  });

  it("sends the same answer for unknown and known emails, emails a fragment link, and never stores the raw token", async () => {
    const { requestLink, join, outbox, sq, tokenFrom, programId } = await setup();
    await join("mia@creator.test");
    const unknown = await requestLink("nobody@creator.test");
    const known = await requestLink("MIA@creator.test");
    expect(unknown.status).toBe(200);
    expect(known.status).toBe(200);
    const uj = (await unknown.json()) as J;
    const kj = (await known.json()) as J;
    expect(uj).toEqual(kj);
    expect(Object.keys(kj).sort()).toEqual(["message", "ok"]);
    expect(kj.message).toMatch(/If an account exists/);

    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.to).toBe("mia@creator.test");
    expect(outbox[0]!.subject).toBe("Your R40 Program sign-in link");
    const token = tokenFrom(outbox[0]!);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(outbox[0]!.text).toContain(`https://aff.acme.io/portal?program=${programId}#magic_token=`);
    expect(outbox[0]!.text).not.toContain("?magic_token");

    const stored = sq.prepare("SELECT token_hash, expires_at, created_at, purpose FROM auth_magic_links").all() as J[];
    expect(stored).toHaveLength(1);
    expect(stored[0]!.token_hash).not.toBe(token);
    expect(stored[0]!.token_hash).toBe(await hashMagicLinkToken(token, "portal_membership"));
    expect(stored[0]!.expires_at - stored[0]!.created_at).toBe(15 * 60_000);
    expect(stored[0]!.purpose).toBe("portal_membership");
    const logged = sq.prepare("SELECT html_body, text_body FROM email_deliveries WHERE template = 'partner.magic_link'").all() as J[];
    expect(logged).toHaveLength(1);
    expect(`${logged[0]!.html_body}${logged[0]!.text_body}`).not.toContain(token);
    expect(`${logged[0]!.text_body}`).toContain("Not stored");
  });

  it("GET never consumes; POST signs in with the same cookie as password sign-in; the link is single-use", async () => {
    const { call, requestLink, consume, join, outbox, tokenFrom } = await setup();
    const affId = await join("lou@creator.test");
    const pw = await call("/portal/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: "lou@creator.test", password: "correct-horse-battery" }) });
    expect(pw.status).toBe(200);
    const pwCookie = pw.headers.get("Set-Cookie") ?? "";
    await requestLink("lou@creator.test", { returnTo: "/portal?tab=links" });
    const token = tokenFrom(outbox[0]!);

    // A scanner following the emailed URL, or a GET on the API route, does nothing.
    const linkUrl = new URL(/https:\/\/\S+/.exec(outbox[0]!.text)![0]);
    await call(`${linkUrl.pathname}${linkUrl.search}`);
    expect((await call(`/portal/api/auth/magic-link/consume?token=${encodeURIComponent(token)}`)).status).toBe(404);

    const ok = await consume(token);
    expect(ok.status).toBe(200);
    const okJson = (await ok.json()) as J;
    expect(okJson.affiliate.id).toBe(affId);
    expect(okJson.returnTo).toBe("/portal?tab=links");
    expect(typeof okJson.token).toBe("string");
    const cookie = ok.headers.get("Set-Cookie") ?? "";
    expect(cookie).toMatch(/^of_portal_sess=/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Path=/");

    const flags = (s: string) => s.split(";").slice(1).map((p) => p.trim()).sort();
    expect(flags(cookie)).toEqual(flags(pwCookie));

    const me = await call("/portal/api/me", { headers: { Authorization: `Bearer ${okJson.token}` } });
    expect(me.status).toBe(200);

    const again = await consume(token);
    expect(again.status).toBe(401);
    expect(((await again.json()) as J).error.code).toBe("invalid_magic_link");
  });

  it("proving the mailbox drops a password set while the address was unproven, but keeps a verified partner's password", async () => {
    const { call, requestLink, consume, join, outbox, tokenFrom, sq } = await setup();
    const login = (email: string) =>
      call("/portal/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "correct-horse-battery" }) });
    const squatted = await join("victim@creator.test");
    const squatterSession = (await (await login("victim@creator.test")).json()) as J;
    await new Promise((r) => setTimeout(r, 1100));
    await requestLink("victim@creator.test");
    expect((await consume(tokenFrom(outbox[0]!))).status).toBe(200);
    expect((await login("victim@creator.test")).status).toBe(401);
    expect((await call("/portal/api/me", { headers: { Authorization: `Bearer ${squatterSession.token}` } })).status).toBe(401);
    expect((sq.prepare("SELECT email_verified_at FROM affiliates WHERE id = ?").get(squatted) as J).email_verified_at).toBeGreaterThan(0);

    const verified = await join("owner@creator.test");
    sq.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").run(Date.now(), verified);
    outbox.length = 0;
    await requestLink("owner@creator.test");
    expect((await consume(tokenFrom(outbox[0]!))).status).toBe(200);
    expect((await login("owner@creator.test")).status).toBe(200);
  });

  it("a new link works and consuming one voids the other outstanding links for that email", async () => {
    const { requestLink, consume, join, outbox, tokenFrom } = await setup();
    await join("kai@creator.test");
    await requestLink("kai@creator.test");
    await requestLink("kai@creator.test");
    expect(outbox).toHaveLength(2);
    const [t1, t2] = outbox.map(tokenFrom);
    expect(t1).not.toBe(t2);
    expect((await consume(t2!)).status).toBe(200);
    expect((await consume(t1!)).status).toBe(401);
  });

  it("concurrent POSTs with one token: exactly one wins (atomic compare-and-set)", async () => {
    const { requestLink, consume, join, outbox, tokenFrom } = await setup();
    await join("zed@creator.test");
    await requestLink("zed@creator.test");
    const token = tokenFrom(outbox[0]!);
    const results = await Promise.all([consume(token), consume(token), consume(token)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
  });

  it("rejects expired links, garbage, and tokens minted for another purpose", async () => {
    const { requestLink, consume, join, outbox, tokenFrom, sq } = await setup();
    const affId = await join("eve@creator.test");
    await requestLink("eve@creator.test");
    const token = tokenFrom(outbox[0]!);
    sq.prepare("UPDATE auth_magic_links SET expires_at = ?").run(Date.now() - 1);
    expect((await consume(token)).status).toBe(401);

    expect((await consume("not-a-token")).status).toBe(401);

    // A token whose stored digest was made for the merchant purpose never matches the portal purpose.
    const foreign = generateMagicLinkToken();
    const now = Date.now();
    sq.prepare(
      "INSERT INTO auth_magic_links (token_hash, purpose, org_id, subject_id, email, created_at, expires_at) VALUES (?, 'merchant', 'org_default', ?, 'eve@creator.test', ?, ?)",
    ).run(await hashMagicLinkToken(foreign, "merchant"), affId, now, now + 60_000);
    expect((await consume(foreign)).status).toBe(401);
    // Even if a row were mislabelled with the portal purpose, the digest is purpose-bound.
    sq.prepare("UPDATE auth_magic_links SET purpose = 'portal_membership' WHERE token_hash = ?").run(await hashMagicLinkToken(foreign, "merchant"));
    expect((await consume(foreign)).status).toBe(401);
  });

  it("banned or paused partners get a link but learn the account state only after proving the email", async () => {
    const { requestLink, consume, join, outbox, tokenFrom, sq } = await setup();
    const affId = await join("ban@creator.test");
    sq.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = ?").run(affId);
    const res = await requestLink("ban@creator.test");
    expect(((await res.json()) as J).message).toMatch(/If an account exists/);
    expect(outbox).toHaveLength(1);
    const blocked = await consume(tokenFrom(outbox[0]!));
    expect(blocked.status).toBe(403);
    expect(((await blocked.json()) as J).error.code).toBe("account_suspended");
    expect(blocked.headers.get("Set-Cookie")).toBeNull();
    const audit = sq.prepare("SELECT action FROM audit_logs WHERE target_id = ? AND action LIKE 'partner.magic_link%'").all(affId) as J[];
    expect(audit.map((a) => a.action).sort()).toEqual(["partner.magic_link_blocked", "partner.magic_link_requested"]);
  });

  it("drops unsafe return paths and rate-limits per address (silently) and per network (429)", async () => {
    const { requestLink, consume, join, outbox, tokenFrom, programId } = await setup();
    await join("ray@creator.test");
    await requestLink("ray@creator.test", { returnTo: "//evil.example/steal" });
    const signed = (await (await consume(tokenFrom(outbox[0]!))).json()) as J;
    expect(signed.returnTo).toBeNull();
    expect(outbox[0]!.text).toContain(`https://aff.acme.io/portal?program=${programId}#magic_token=`);

    outbox.length = 0;
    for (let i = 0; i < 7; i++) {
      const r = await requestLink("ray@creator.test");
      expect(r.status).toBe(200);
    }
    // 1 earlier + 4 more fit the 5-per-15-minutes address budget; the rest are silently dropped.
    expect(outbox).toHaveLength(4);

    let last = 200;
    for (let i = 0; i < 30; i++) last = (await requestLink(`n${i}@creator.test`)).status;
    expect(last).toBe(429);
  });

  it("requires JSON on both endpoints (login CSRF guard)", async () => {
    const { call } = await setup();
    const form = { "Content-Type": "application/x-www-form-urlencoded" };
    expect((await call("/portal/api/auth/magic-link/request", { method: "POST", headers: form, body: "email=a@b.co" })).status).toBe(415);
    expect((await call("/portal/api/auth/magic-link/consume", { method: "POST", headers: form, body: "token=x" })).status).toBe(415);
  });
});
