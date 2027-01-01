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
      // Sequential, and stops at the first failure (D1 batches are atomic; good enough here).
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out: unknown[] = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database,
  };
}

type J = Record<string, any>;

async function setup() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
    listEligiblePayables: async () => [],
  };
  const couponStub = new Proxy({}, { get: () => async () => ({ ok: true }) });
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "regression_partner_secret_32_bytes_min!!";
  const env = { DB: db, LEDGER_DO: wrapDo(ledgerStub), COUPON_DO: wrapDo(couponStub), LIVE_DO: wrapDo({ broadcastEvent: async () => {} }), SIGNING_SECRET: signingSecret };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  await applyDataPlaneSchema(db);
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_rp', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)")
    .bind(now)
    .run();
  const ownerJwt = await signPayloadToken(
    { sub: "adm_rp", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "Regression Program", primaryLandingUrl: "https://acme.io", currency: "USD" }) })).json()) as J;
  const programId: string = prog.data?.id ?? prog.id;
  const join = async (email: string, name: string, extra: Record<string, unknown> = {}, ip = "203.0.113.7") =>
    call("/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ programId, email, displayName: name, password: "correct-horse-battery", ...extra }),
    });
  const P = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
  return { call, db, sq, programId, join, P, H };
}

const retired = (sq: DatabaseSync, slug: string) =>
  Boolean(sq.prepare("SELECT 1 FROM retired_short_slugs WHERE org_id = 'org_default' AND short_slug = ?").get(slug));

describe("regression: short-link slug reservation", () => {
  it("retires the old slug on merchant rename, merchant delete and GDPR erase", async () => {
    const { call, sq, programId, join, H } = await setup();
    const a = (await (await join("alice@creator.test", "Alice", { referralHandle: "alice" })).json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(a.affiliateId);
    const mk = (shortSlug: string) =>
      call("/v1/links", { method: "POST", headers: H, body: JSON.stringify({ programId, affiliateId: a.affiliateId, shortSlug, destinationUrl: "https://acme.io/x" }) });

    const created = await mk("alice-promo");
    expect(created.status).toBe(201);
    const linkId = ((await created.json()) as J).data.id as string;

    const renamed = await call(`/v1/links/${linkId}`, { method: "PATCH", headers: H, body: JSON.stringify({ shortSlug: "alice-new" }) });
    expect(renamed.status).toBe(200);
    expect(retired(sq, "alice-promo")).toBe(true);
    // Attack: claim the slug that was just renamed away (old shared links still point at it).
    const claimRenamed = await mk("alice-promo");
    expect(claimRenamed.status).toBe(409);
    expect(((await claimRenamed.json()) as J).error.code).toBe("slug_taken");

    const del = await call(`/v1/links/${linkId}`, { method: "DELETE", headers: H });
    expect(del.status).toBe(200);
    expect(retired(sq, "alice-new")).toBe(true);
    expect((await mk("alice-new")).status).toBe(409);

    // Legitimate: a fresh slug still works.
    expect((await mk("alice-fresh")).status).toBe(201);

    const erased = await call(`/v1/affiliates/${a.affiliateId}/gdpr-erase`, { method: "POST", headers: H, body: "{}" });
    expect(erased.status).toBeLessThan(300);
    expect(retired(sq, "alice")).toBe(true);
    expect(retired(sq, "alice-fresh")).toBe(true);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM referral_links WHERE affiliate_id = ?").get(a.affiliateId)).toEqual({ n: 0 });
  });

  it("creates partners on a retired handle with a suffixed default link instead of failing; POST /v1/links refuses retired slugs", async () => {
    const { call, sq, programId, join, H } = await setup();
    sq.prepare("INSERT INTO retired_short_slugs (org_id, short_slug, retired_at) VALUES ('org_default', 'bob', 1), ('org_default', 'carol', 1)").run();

    const joined = await join("bob@creator.test", "Bob", { referralHandle: "bob" });
    expect(joined.status).toBe(201);
    const j = (await joined.json()) as J;
    const links = sq.prepare("SELECT short_slug FROM referral_links WHERE affiliate_id = ?").all(j.affiliateId) as J[];
    expect(links.length).toBe(1);
    expect(links[0]!.short_slug).toMatch(/^bob-[a-z0-9]+$/);

    const added = await call("/v1/affiliates", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ programId, email: "carol@creator.test", displayName: "Carol", referralHandle: "carol" }),
    });
    expect(added.status).toBe(201);
    const addedJson = (await added.json()) as J;
    expect(addedJson.defaultLinkSlug).toMatch(/^carol-[a-z0-9]+$/);

    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(addedJson.data.id);
    const claim = await call("/v1/links", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ programId, affiliateId: addedJson.data.id, shortSlug: "carol", destinationUrl: "https://acme.io/" }),
    });
    expect(claim.status).toBe(409);
    expect(((await claim.json()) as J).error.code).toBe("slug_taken");
  });

  it("never resolves a slug retired in any workspace through the shared short-domain fallback", async () => {
    const { call, sq } = await setup();
    const now = Date.now();
    sq.prepare(
      "INSERT INTO programs (id, org_id, slug, name, primary_landing_url, status, created_at, updated_at) VALUES ('prg_b', 'org_b', 'b', 'B', 'https://b.example', 'active', ?, ?)",
    ).run(now, now);
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES ('aff_b', 'org_b', 'prg_b', 'bee', 'b@x.test', 'b@x.test', 'Bee', 'active', ?)",
    ).run(now);
    sq.prepare(
      "INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, created_at) VALUES ('lnk_b1', 'org_b', 'prg_b', 'aff_b', 'spring', 'https://b.example/', 'direct', ?), ('lnk_b2', 'org_b', 'prg_b', 'aff_b', 'summer', 'https://b.example/', 'direct', ?)",
    ).run(now, now);
    // org_a registered /spring first and deleted it: the slug is retired there.
    sq.prepare("INSERT INTO retired_short_slugs (org_id, short_slug, retired_at) VALUES ('org_a', 'spring', ?)").run(now);

    const hijack = await call("/r/spring", { redirect: "manual" });
    expect(hijack.status).toBe(404);
    const legit = await call("/r/summer", { redirect: "manual" });
    expect([200, 301, 302, 303, 307]).toContain(legit.status);
  });
});

describe("regression: join re-apply password checks are rate limited per account", () => {
  it("refuses the password check once the account's budget is spent, other accounts unaffected", async () => {
    const { sq, join } = await setup();
    const a = (await (await join("rae@creator.test", "Rae")).json()) as J;
    const b = (await (await join("sol@creator.test", "Sol")).json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'rejected', rejected_at = 1 WHERE id IN (?, ?)").run(a.affiliateId, b.affiliateId);
    sq.prepare("UPDATE program_guardrails SET reapply_cooldown_days = 0").run();
    const now = Date.now();
    const ins = sq.prepare("INSERT INTO auth_rate_limits (bucket_key, attempted_at) VALUES (?, ?)");
    for (let i = 0; i < 30; i++) ins.run("portal_join_acct:org_default:rae@creator.test", now - i);

    // Even the right password is not checked any more (no oracle), from a fresh network.
    const limited = await join("rae@creator.test", "Rae", {}, "198.51.100.9");
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as J).error.code).toBe("rate_limited");

    const wrong = await join("sol@creator.test", "Sol", { password: "wrong-password-123" }, "198.51.100.10");
    expect(wrong.status).toBe(409);
    expect(((await wrong.json()) as J).error.code).toBe("reapply_sign_in_required");
    const counted = sq.prepare("SELECT COUNT(*) AS n FROM auth_rate_limits WHERE bucket_key = 'portal_join_acct:org_default:sol@creator.test'").get() as J;
    expect(counted.n).toBe(1);
    const ok = await join("sol@creator.test", "Sol", {}, "198.51.100.11");
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as J).reapplied).toBe(true);
  });
});

describe("regression: brief re-application after a rejection", () => {
  it("goes back to review even when the brief auto-approves first applications", async () => {
    const { call, sq, programId, join, P } = await setup();
    const a = (await (await join("cam@creator.test", "Cam")).json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(a.affiliateId);
    sq.prepare(
      "INSERT INTO creator_campaigns (id, org_id, program_id, title, requires_approval, status, created_at, updated_at) VALUES ('cmp_1', 'org_default', ?, 'Spring', 0, 'active', ?, ?)",
    ).run(programId, Date.now(), Date.now());
    const apply = () => call("/portal/api/campaigns/cmp_1/apply", { method: "POST", headers: P(a.token), body: JSON.stringify({ pitchNote: "I post weekly reviews to 20k people." }) });

    const first = await apply();
    expect(first.status).toBe(201);
    expect(((await first.json()) as J).data.status).toBe("approved");

    sq.prepare("UPDATE creator_campaign_applications SET status = 'rejected', reviewed_at = ? WHERE campaign_id = 'cmp_1'").run(Date.now() - 40 * 86_400_000);
    const again = await apply();
    expect(again.status).toBe(201);
    const againJson = (await again.json()) as J;
    expect(againJson.reapplied).toBe(true);
    expect(againJson.data.status).toBe("applied");
    expect(againJson.data.reviewed_at).toBeNull();
  });
});

describe("regression: custom domains in partner links", () => {
  it("accepts only a bare public hostname as customDomain", async () => {
    const { call, programId, H } = await setup();
    const patch = (customDomain: unknown) => call(`/v1/programs/${programId}`, { method: "PATCH", headers: H, body: JSON.stringify({ customDomain }) });
    for (const bad of ["https://evil.example/phish", "evil.example/path", "evil.example:8443", "203.0.113.5", "localhost", "foo.localhost", "user@evil.example", "[::1]"]) {
      const res = await patch(bad);
      expect(res.status, bad).toBe(400);
      expect(JSON.stringify(await res.json())).toContain("customDomain");
    }
    const good = await patch("Partners.Acme.io");
    expect(good.status).toBe(200);
    expect(((await good.json()) as J).data?.custom_domain ?? "partners.acme.io").toBe("partners.acme.io");
    expect((await patch(null)).status).toBe(200);
  });

  it("builds partner portal links only from a verified resolver or a valid hostname, never a raw stored domain", async () => {
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { sendBrandMessage } = await import("../packages/api-engine/src/partner-message-routes.js");
    const selfHosted = new OpenFiliateService({} as never, {} as never);
    expect(await selfHosted.partnerPortalUrl("org_x", { id: "prg_x", custom_domain: "partners.acme.io" })).toBe("https://partners.acme.io/portal?program=prg_x");
    const raw = await selfHosted.partnerPortalUrl("org_x", { id: "prg_x", custom_domain: "evil.example/phish?x=" });
    expect(raw).not.toContain("evil.example");

    // A host that verifies domains never falls back to the brand-typed value.
    const cloud = new OpenFiliateService({} as never, { email: { send: async () => ({ delivered: true }), resolvePartnerPortalUrl: async () => null } } as never);
    expect(await cloud.partnerPortalUrl("org_x", { id: "prg_x", custom_domain: "partners.acme.io" })).not.toContain("partners.acme.io");
    const verified = new OpenFiliateService({} as never, {
      email: { send: async () => ({ delivered: true }), resolvePartnerPortalUrl: async () => "https://go.acme.io/portal" },
    } as never);
    expect(await verified.partnerPortalUrl("org_x", { id: "prg_x", custom_domain: "evil.example" })).toBe("https://go.acme.io/portal?program=prg_x");

    const { db, sq } = createMemoryD1();
    await applyDataPlaneSchema(db);
    sq.exec("PRAGMA foreign_keys = OFF");
    const sent: Array<{ html?: string; text?: string }> = [];
    const svc = {
      dispatchAndLogEmail: async (_db: unknown, m: { html?: string; text?: string }) => {
        sent.push(m);
        return { delivered: true, emailId: "e1" };
      },
      writeAuditLog: async () => {},
      partnerPortalUrl: selfHosted.partnerPortalUrl.bind(selfHosted),
    };
    const aff = {
      id: "aff_m",
      org_id: "org_x",
      program_id: "prg_x",
      email: "p@x.test",
      display_name: "P",
      preferred_locale: null,
      status: "active",
      program_name: "Acme",
      custom_domain: "evil.example/login",
    };
    const out = await sendBrandMessage(db, svc as never, async () => true, { aff, rawBody: "Hello there", requestOrigin: "https://aff.acme.io" });
    expect(out.ok).toBe(true);
    const mail = JSON.stringify(sent[0]);
    expect(mail).not.toContain("evil.example");
    expect(mail).toContain("https://aff.acme.io/portal");
  });
});

describe("regression: deal registration input bounds", () => {
  it("rejects absurd values and over-long text, accepts a normal deal", async () => {
    const { call, sq, join, P } = await setup();
    const a = (await (await join("dee@creator.test", "Dee")).json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(a.affiliateId);
    const post = (extra: Record<string, unknown>, email = "buyer@bigco.example") =>
      call("/portal/api/deals", { method: "POST", headers: P(a.token), body: JSON.stringify({ prospectEmail: email, companyName: "BigCo", ...extra }) });
    for (const bad of [1e15, -5, 1.5, "abc", Number.MAX_SAFE_INTEGER, 10_000_000_001]) {
      const res = await post({ estimatedValueMinor: bad });
      expect(res.status, String(bad)).toBe(400);
    }
    expect((await post({ notes: "x".repeat(2001) })).status).toBe(400);
    expect((await post({ companyName: "C".repeat(201) })).status).toBe(400);
    expect((await post({ contactName: "N".repeat(201) })).status).toBe(400);
    const ok = await post({ estimatedValueMinor: 250_000, notes: "Intro call booked", contactName: "Pat" });
    expect(ok.status).toBe(201);
    const row = sq.prepare("SELECT estimated_value_minor FROM deal_registrations WHERE company_name = 'BigCo'").get() as J;
    expect(row.estimated_value_minor).toBe(250_000);
  });
});
