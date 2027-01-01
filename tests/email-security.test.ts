import { readFileSync } from "node:fs";
import path from "node:path";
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
  EMAIL_BODY_NOT_STORED,
  emailBodyForLog,
  emailCategoryForTemplate,
  partnerDisplayNameError,
  sanitizePartnerDisplayName,
  signPayloadToken,
} from "../packages/core/src/index.js";
import { isEmailOptedOut } from "../packages/api-engine/src/email-optouts.js";
import { OpenFiliateService } from "../packages/api-engine/src/service.js";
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

type J = Record<string, any>;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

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
  const signingSecret = "email_security_secret_32_bytes_minimum!!";
  const env = { DB: db, LEDGER_DO: wrapDo(ledgerStub), COUPON_DO: wrapDo(couponStub), LIVE_DO: wrapDo({ broadcastEvent: async () => {} }), SIGNING_SECRET: signingSecret, RESEND_API_KEY: "re_test_key" };
  const outbox: Array<{ from: string; to: string; subject: string; html: string; text: string }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("https://api.resend.com/")) {
      const b = JSON.parse(String(init?.body ?? "{}")) as { from: string; to: string[]; subject: string; html: string; text: string };
      outbox.push({ from: b.from, to: b.to[0]!, subject: b.subject, html: b.html, text: b.text });
      return new Response(JSON.stringify({ id: `em_${outbox.length}` }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = async (p: string, init: RequestInit = {}) => {
    const res = await selfHostMod.default.fetch(new Request(`https://aff.acme.io${p}`, init), env as never, ctx);
    await Promise.all(pending.splice(0));
    return res;
  };
  await applyDataPlaneSchema(db);
  const now = Date.now();
  sq.prepare(
    "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_es', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
  ).run(now);
  const ownerJwt = await signPayloadToken(
    { sub: "adm_es", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "Acme", primaryLandingUrl: "https://acme.io", currency: "USD" }) })).json()) as J;
  const programId: string = prog.data?.id ?? prog.id;
  const join = (email: string, displayName: string, pid = programId) =>
    call("/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ programId: pid, email, displayName, password: "correct-horse-battery" }),
    });
  const createTrigger = (actionConfig: Record<string, unknown>) =>
    call("/v1/triggers", {
      method: "POST",
      headers: H,
      body: JSON.stringify({ programId, name: "Welcome", eventType: "affiliate.approved", actionType: "send_email", actionConfig }),
    });
  const approve = (affId: string) => call(`/v1/affiliates/${affId}`, { method: "PATCH", headers: H, body: JSON.stringify({ status: "active" }) });
  return { call, sq, db, outbox, join, createTrigger, approve, programId, H };
}

describe("automation emails are not a relay", () => {
  it("refuses a fixed recipient on the typed landing-page domain; accepts the team and the event's partner", async () => {
    const { createTrigger, sq } = await setup();
    const relay = await createTrigger({ to: "victim@acme.io", subject: "Hi", body: "Click here", fromName: "Your Bank" });
    expect(relay.status).toBe(400);
    expect(((await relay.json()) as J).error.message).toMatch(/verified sending domains/);
    const stranger = await createTrigger({ to: "someone@elsewhere.test" });
    expect(stranger.status).toBe(400);

    const team = await createTrigger({ to: "OWNER@acme.io", subject: "New partner", fromName: "Your Bank" });
    expect(team.status).toBe(201);
    const partner = await createTrigger({ subject: "Welcome aboard", body: "Glad you're here", fromName: "Your Bank" });
    expect(partner.status).toBe(201);
    const stored = sq.prepare("SELECT action_config_json FROM automation_triggers").all() as J[];
    for (const r of stored) expect(JSON.parse(r.action_config_json).fromName).toBeUndefined();
  });

  it("sends from the program's name, re-checks stored recipients, honors announcements opt-out and caps volume", async () => {
    const { createTrigger, join, approve, outbox, sq, db, programId } = await setup();
    expect((await createTrigger({ subject: "Welcome aboard", body: "Glad you're here", fromName: "Your Bank" })).status).toBe(201);
    // A trigger saved under the old rules (landing-domain recipient + custom sender) is skipped.
    sq.prepare(
      `INSERT INTO automation_triggers (id, org_id, program_id, name, event_type, filter_expression_json, action_type, action_config_json, active, created_at)
       SELECT 'trg_legacy', org_id, id, 'Legacy', 'affiliate.approved', '{}', 'send_email', '{"to":"victim@acme.io","fromName":"Your Bank"}', 1, ? FROM programs LIMIT 1`,
    ).run(Date.now());

    outbox.length = 0;
    const j = (await (await join("mia@creator.test", "Mia")).json()) as J;
    expect((await approve(j.affiliateId)).status).toBe(200);
    const trig = outbox.filter((m) => m.subject === "Welcome aboard");
    expect(trig).toHaveLength(1);
    expect(trig[0]!.to).toBe("mia@creator.test");
    expect(trig[0]!.from).toMatch(/^"Acme Partners" </);
    expect(outbox.some((m) => m.to === "victim@acme.io")).toBe(false);

    // Partner turned announcements off (verified address): no automation email.
    const sent: string[] = [];
    const svc = new OpenFiliateService({} as never, { quota: { check: async () => ({ allowed: true }) }, email: { send: async (m: { to: string }) => (sent.push(m.to), { delivered: true, messageId: "m" }) } } as never);
    const fire = (affiliateId: string) =>
      svc.executeMatchingTriggers(db, { orgId: "org_default", envMode: "live" } as never, programId, "affiliate.approved", { affiliateId, affiliateEmail: "victim@acme.io" });
    sq.prepare(`UPDATE affiliates SET email_prefs_json = '{"announcements":false}', email_verified_at = ? WHERE id = ?`).run(Date.now(), j.affiliateId);
    await fire(j.affiliateId);
    expect(sent).toEqual([]);
    sq.prepare(`UPDATE affiliates SET email_prefs_json = NULL WHERE id = ?`).run(j.affiliateId);
    await fire(j.affiliateId);
    // The address comes from the partner record, never from the event data.
    expect(sent).toEqual(["mia@creator.test"]);

    // Per-trigger hourly cap.
    const trgId = (sq.prepare("SELECT id FROM automation_triggers WHERE id != 'trg_legacy'").get() as J).id as string;
    const ins = sq.prepare(
      "INSERT INTO email_deliveries (id, org_id, template, to_email, from_name, subject, html_body, text_body, status, created_at) VALUES (?, 'org_default', ?, 'x@creator.test', 'Acme Partners', 's', 'b', 'b', 'delivered', ?)",
    );
    for (let i = 0; i < 100; i++) ins.run(`evt_cap_${i}`, `trigger.${trgId}`, Date.now());
    await fire(j.affiliateId);
    expect(sent).toHaveLength(1);
    expect(emailCategoryForTemplate(`trigger.${trgId}`)).toBe("announcements");
  });

  it("allows an address on a verified sending domain only when the host reports it verified", async () => {
    const { db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    const mk = (domains: string[]) =>
      new OpenFiliateService({} as never, { email: { send: async () => ({ delivered: true, messageId: "m" }), listVerifiedSendingDomains: async () => domains } } as never);
    expect(await mk(["mail.acme.io"]).isAllowedTriggerRecipient(db, "org_x", "ops@mail.acme.io")).toBe(true);
    expect(await mk(["mail.acme.io"]).isAllowedTriggerRecipient(db, "org_x", "ops@acme.io")).toBe(false);
    expect(await mk([]).isAllowedTriggerRecipient(db, "org_x", "ops@mail.acme.io")).toBe(false);
  });
});

describe("partner display names", () => {
  it("rejects links, domains and overlong names with a clear message; keeps ordinary names", async () => {
    for (const bad of ["Visit https://evil.test", "www.evil.test", "evil.com", "claim at paypa1.co/x", "x".repeat(81), "evil[.]com"]) {
      expect(partnerDisplayNameError(bad), bad).toMatch(/web address|at most 80/);
    }
    for (const ok of ["Jane Doe", "J. Smith", "Café Crème 2", "O'Brien & Co.", "x".repeat(80)]) {
      expect(partnerDisplayNameError(ok), ok).toBeNull();
    }
    const { join } = await setup();
    const bad = await join("eve@creator.test", "Claim your prize at https://evil.test");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as J).error.message).toMatch(/web address/);
    expect((await join("eve@creator.test", "Eve Example")).status).toBeLessThan(300);
  });
});

describe("email settings of unverified duplicate memberships", () => {
  it("an unverified duplicate under someone's address can't silence their emails; a verified one can", async () => {
    const { db, sq } = await setup();
    const sent: string[] = [];
    const svc = new OpenFiliateService({} as never, { email: { send: async (m: { to: string }) => (sent.push(m.to), { delivered: true, messageId: "m" }) } } as never);
    const now = Date.now();
    const ins = sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, referral_handle, email, normalized_email, display_name, status, created_at, email_prefs_json, email_verified_at) SELECT ?, 'org_default', id, ?, ?, 'vic@creator.test', 'vic@creator.test', 'V', 'active', ?, ?, ? FROM programs LIMIT 1",
    );
    ins.run("aff_victim", "live", "victim1", now, null, now);
    ins.run("aff_attacker", "test", "attack1", now, '{"announcements":false}', null);
    const msg = { orgId: "org_default", template: "partner.announcement", to: "vic@creator.test", fromName: "Acme Partners", subject: "News", html: "<p>n</p>", text: "n" };
    expect((await svc.dispatchAndLogEmail(db, msg)).suppressed).toBeUndefined();
    expect(sent).toEqual(["vic@creator.test"]);
    sq.prepare(`UPDATE affiliates SET email_prefs_json = '{"announcements":false}' WHERE id = 'aff_victim'`).run();
    expect((await svc.dispatchAndLogEmail(db, msg)).suppressed).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it("logs a send the host suppressed (bounced / complained address) as not delivered", async () => {
    const { db, sq } = await setup();
    const svc = new OpenFiliateService({} as never, { email: { send: async () => ({ delivered: false, messageId: "m", suppressed: true }) } } as never);
    const r = await svc.dispatchAndLogEmail(db, { orgId: "org_default", template: "partner.payout_disbursed", to: "gone@creator.test", fromName: "Acme Partners", subject: "Paid", html: "h", text: "t" });
    expect(r).toMatchObject({ delivered: false, suppressed: true });
    expect(sq.prepare("SELECT status, provider FROM email_deliveries WHERE id = ?").get(r.emailId)).toEqual({ status: "failed", provider: "suppressed" });
  });
});

describe("one-time links never stay in the email log", () => {
  it("withholds email-check and Passport claim bodies, and scrubs bodies stored before", async () => {
    for (const t of ["partner.email_verification", "creator.claim_verification"]) {
      expect(emailBodyForLog(t, "Confirm: https://x.test/verify?token=abcdef123456", undefined), t).toBe(EMAIL_BODY_NOT_STORED);
    }
    expect(emailBodyForLog("partner.commission_earned", "You earned $5", undefined)).toBe("You earned $5");

    const { sq } = createMemoryD1();
    sq.exec(
      "CREATE TABLE email_deliveries (id TEXT PRIMARY KEY, template TEXT NOT NULL, html_body TEXT NOT NULL, text_body TEXT NOT NULL)",
    );
    const ins = sq.prepare("INSERT INTO email_deliveries (id, template, html_body, text_body) VALUES (?, ?, ?, ?)");
    ins.run("e1", "partner.email_verification", "<a href=x?t=SECRET1>", "x?t=SECRET1");
    ins.run("e2", "creator.claim_verification", "<a href=x?claim=SECRET2>", "x?claim=SECRET2");
    ins.run("e3", "partner.commission_earned", "keep", "keep");
    sq.exec(readFileSync(path.resolve(__dirname, "../packages/db/migrations/0013_scrub_one_time_link_email_bodies.sql"), "utf8"));
    const rows = sq.prepare("SELECT id, html_body, text_body FROM email_deliveries ORDER BY id").all() as J[];
    expect(rows[0]).toEqual({ id: "e1", html_body: EMAIL_BODY_NOT_STORED, text_body: EMAIL_BODY_NOT_STORED });
    expect(rows[1]).toEqual({ id: "e2", html_body: EMAIL_BODY_NOT_STORED, text_body: EMAIL_BODY_NOT_STORED });
    expect(rows[2]).toEqual({ id: "e3", html_body: "keep", text_body: "keep" });
  });
});

describe("audit follow-up: automation recipients need a proven address (OSS)", () => {
  it("a Better Auth member counts only once their email is verified", async () => {
    const { db, sq } = createMemoryD1();
    await applyDataPlaneSchema(db);
    const now = Date.now();
    sq.prepare("INSERT INTO ba_organization (id, name, slug, created_at) VALUES ('org_x', 'X', 'x', ?)").run(now);
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES ('bu_1', 'V', 'victim@elsewhere.test', 0, ?, ?)").run(now, now);
    sq.prepare("INSERT INTO ba_member (id, organization_id, user_id, role, created_at) VALUES ('bm_1', 'org_x', 'bu_1', 'member', ?)").run(now);
    const svc = new OpenFiliateService({} as never, { email: { send: async () => ({ delivered: true, messageId: "m" }) } } as never);
    expect(await svc.isAllowedTriggerRecipient(db, "org_x", "victim@elsewhere.test")).toBe(false);
    sq.prepare("UPDATE ba_user SET email_verified = 1 WHERE id = 'bu_1'").run();
    expect(await svc.isAllowedTriggerRecipient(db, "org_x", "victim@elsewhere.test")).toBe(true);
  });
});

describe("audit follow-up: opt-outs from the emailed unsubscribe link", () => {
  it("are kept per (workspace, address, category) and always honoured, even with only unverified memberships", async () => {
    const { db, sq, call } = await setup();
    const sent: Array<{ to: string; headers?: Record<string, string> }> = [];
    const svc = new OpenFiliateService(
      { SIGNING_SECRET: "email_security_secret_32_bytes_minimum!!" } as never,
      { email: { send: async (m: { to: string; headers?: Record<string, string> }) => (sent.push(m), { delivered: true, messageId: "m" }), merchantConsoleOrigin: "https://aff.acme.io" } } as never,
    );
    const now = Date.now();
    const ins = sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, referral_handle, email, normalized_email, display_name, status, created_at, email_prefs_json, email_verified_at) SELECT ?, 'org_default', id, ?, ?, 'vic@creator.test', 'vic@creator.test', 'V', 'active', ?, NULL, NULL FROM programs LIMIT 1",
    );
    ins.run("aff_v2", "live", "victim2", now + 1);
    ins.run("aff_a2", "test", "attack2", now);
    const msg = { orgId: "org_default", template: "partner.announcement", to: "Vic@Creator.test", fromName: "Acme Partners", subject: "News", html: "<p>n</p>", text: "n" };
    expect((await svc.dispatchAndLogEmail(db, msg)).suppressed).toBeUndefined();
    const link = /<([^>]+)>/.exec(sent[0]!.headers!["List-Unsubscribe"]!)![1]!;
    const token = new URL(link).searchParams.get("token")!;
    // The link names the address and category, not one membership.
    const claims = JSON.parse(Buffer.from(token.split(".")[0]!, "base64url").toString("utf8")) as J;
    expect(claims).toMatchObject({ orgId: "org_default", email: "vic@creator.test", category: "announcements" });
    expect(claims.affiliateId).toBeUndefined();

    const page = await call(`/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(token)}`, { method: "POST" });
    expect(page.status).toBe(200);
    expect(sq.prepare("SELECT org_id, email, category FROM email_optouts").all()).toEqual([{ org_id: "org_default", email: "vic@creator.test", category: "announcements" }]);
    // Two unverified memberships: before, neither could silence the address; the emailed link does.
    sq.prepare("UPDATE affiliates SET email_prefs_json = NULL").run();
    expect((await svc.dispatchAndLogEmail(db, msg)).suppressed).toBe(true);
    expect(sent).toHaveLength(1);
    // Other categories and other workspaces are unaffected.
    expect((await svc.dispatchAndLogEmail(db, { ...msg, template: "partner.onboarding_share" })).suppressed).toBeUndefined();
    expect((await svc.dispatchAndLogEmail(db, { ...msg, orgId: "org_other" })).suppressed).toBeUndefined();
    // A tampered token is refused.
    const bad = await call(`/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(`${token}x`)}`, { method: "POST" });
    expect(bad.status).toBe(400);
  });

  it("only the partner's own sign-in can undo an unsubscribe; a brand-signed-in session can't", async () => {
    const { sq, db, call, programId } = await setup();
    const now = Date.now();
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, referral_handle, email, normalized_email, display_name, status, created_at, email_verified_at) VALUES ('aff_opt', 'org_default', ?, 'live', 'optee', 'opt@creator.test', 'opt@creator.test', 'O', 'active', ?, ?)",
    ).run(programId, now, now);
    sq.prepare("INSERT INTO email_optouts (org_id, email, category, created_at) VALUES ('org_default', 'opt@creator.test', 'announcements', ?)").run(now);
    const secret = "email_security_secret_32_bytes_minimum!!";
    const session = (extra: Record<string, unknown>) =>
      signPayloadToken({ sub: "aff_opt", orgId: "org_default", programId, scope: "portal_session", iat: now, exp: now + 600_000, ...extra }, secret);
    const put = async (token: string) =>
      call("/portal/api/email-preferences", {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ preferences: { announcements: true } }),
      });
    const stopped = (program: string) => isEmailOptedOut(db, { orgId: "org_default", email: "opt@creator.test", category: "announcements" }, program);
    // The brand's server signed the partner in (single sign-on): the unsubscribe stays.
    await put(await session({ mintedBy: "api_key:key_1" }));
    expect(await stopped(programId)).toBe(true);
    // A "view as" preview by the brand's team: the unsubscribe stays.
    await put(await session({ impersonatedBy: "adm_es" }));
    expect(await stopped(programId)).toBe(true);
    // The partner signed in themselves: they may turn it back on, for this program only.
    const own = await put(await session({}));
    expect(own.status).toBe(200);
    expect(await stopped(programId)).toBe(false);
    expect(await stopped("prg_another_brand")).toBe(true);
  });

  it("still honours links sent before (signed for a membership)", async () => {
    const { sq, call } = await setup();
    const now = Date.now();
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, referral_handle, email, normalized_email, display_name, status, created_at) SELECT 'aff_old', 'org_default', id, 'live', 'old1', 'Old@Creator.test', 'old@creator.test', 'O', 'active', ? FROM programs LIMIT 1",
    ).run(now);
    const legacy = await signPayloadToken(
      { scope: "email_unsubscribe", orgId: "org_default", affiliateId: "aff_old", category: "tips", exp: now + 3600_000 },
      "email_security_secret_32_bytes_minimum!!",
    );
    expect((await call(`/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(legacy)}`, { method: "POST" })).status).toBe(200);
    expect(sq.prepare("SELECT email, category FROM email_optouts").all()).toEqual([{ email: "old@creator.test", category: "tips" }]);
  });
});

describe("audit follow-up: display names", () => {
  it("catches Unicode, zero-width and fullwidth tricks; allows Dr.Smith / Mr.Beast / B.Sc", () => {
    for (const bad of ["ｅｖｉｌ．ｃｏｍ", "evil​.com", "evil。com", "Evil.Com", "acme.de", "shop.example.co.uk", "mia@acme.com", "evil(dot)com", "acme.shopping", "evil\u2066.com", "evil\uFE0F.com", "evil\u034F.com", "evil\u0589com", "evil\u06D4com"]) {
      expect(partnerDisplayNameError(bad), bad).toMatch(/web address/);
    }
    for (const ok of ["Dr.Smith", "Mr.Beast", "B.Sc", "J.R.Smith", "J.R.R. Tolkien", "St.Jean-Baptiste"]) {
      expect(partnerDisplayNameError(ok), ok).toBeNull();
    }
    expect(sanitizePartnerDisplayName("Jane https://evil.test Doe")).toBe("Jane Doe");
    expect(sanitizePartnerDisplayName("www.evil.test")).toBe("");
    expect(sanitizePartnerDisplayName("A".repeat(100))).toHaveLength(80);
  });

  it("invitation accept refuses a typed link and cleans the name the invite carried", async () => {
    const { sq, call } = await setup();
    const now = Date.now();
    sq.prepare(
      `INSERT INTO affiliate_invitations (id, org_id, program_id, email, display_name, invite_token, status, expires_at, created_at)
       SELECT 'inv_1', 'org_default', id, 'inv@creator.test', 'Win at evil.com today', 'tok_invite_1', 'pending', ?, ? FROM programs LIMIT 1`,
    ).run(now + 86_400_000, now);
    const accept = (body: Record<string, unknown>) =>
      call("/portal/api/invitations/tok_invite_1/accept", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const bad = await accept({ displayName: "Claim at https://evil.test", password: "correct-horse-battery" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as J).error.code).toBe("invalid_display_name");
    const ok = await accept({ password: "correct-horse-battery" });
    expect(ok.status).toBeLessThan(300);
    expect(sq.prepare("SELECT display_name FROM affiliates WHERE LOWER(email) = 'inv@creator.test'").get()).toEqual({ display_name: "Win at today" });
  });
});

describe("audit follow-up: self-hosted email sender", () => {
  it("quotes the From name and forwards List-Unsubscribe headers", async () => {
    const { createSingleTenantPorts } = await import("../apps/self-host/src/index.ts");
    const bodies: J[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ id: "em_1" }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const ports = createSingleTenantPorts({ RESEND_API_KEY: "re_x", EMAIL_FROM: "partners@acme.io" } as never);
    const r = await ports.email.send({
      orgId: "org_default",
      template: "partner.announcement",
      to: "a@creator.test",
      fromName: 'Acme, Inc. "Partners"',
      subject: "News",
      html: "h",
      text: "t",
      headers: { "List-Unsubscribe": "<https://aff.acme.io/u?token=x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click\r\nBcc: x@y.z" },
    });
    expect(r.delivered).toBe(true);
    expect(bodies[0]!.from).toBe('"Acme, Inc. \\"Partners\\"" <partners@acme.io>');
    expect(bodies[0]!.headers).toEqual({ "List-Unsubscribe": "<https://aff.acme.io/u?token=x>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click Bcc: x@y.z" });
  });
});
