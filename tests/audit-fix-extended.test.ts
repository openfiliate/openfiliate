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

import { encryptAesGcm, signPayloadToken, verifyBalancedLines, type JournalLine } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

// Security-audit follow-up for packages/api-engine/src/extended-routes.ts (and the two payout-item
// functions in service.ts): each test shows the attack is refused and the normal path still works.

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

const SIGNING_SECRET = "audit_fix_extended_secret_32_bytes_min!";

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
function stubStripe(opts: { takenCodes?: string[]; lookupFails?: boolean; createFails?: boolean } = {}): StripeStub {
  const realFetch = globalThis.fetch;
  const out: StripeStub = { accountCreates: [], accountLinks: [], promoCreates: [] };
  let acctSeq = 0;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith("https://api.stripe.com/")) return realFetch(input, init);
    const u = new URL(url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (u.pathname === "/v1/accounts" && method === "POST") {
      out.accountCreates.push({ key: new Headers(init?.headers).get("Idempotency-Key"), form: new URLSearchParams(String(init?.body)) });
      return Response.json({ id: `acct_platform_${++acctSeq}` });
    }
    if (u.pathname === "/v1/account_links" && method === "POST") {
      const acct = new URLSearchParams(String(init?.body)).get("account")!;
      out.accountLinks.push(acct);
      return Response.json({ url: `https://connect.stripe.com/setup/${acct}` });
    }
    if (u.pathname === "/v1/promotion_codes" && method === "GET") {
      if (opts.lookupFails) return new Response("{}", { status: 500 });
      const code = (u.searchParams.get("code") ?? "").toUpperCase();
      return Response.json({ data: (opts.takenCodes ?? []).includes(code) ? [{ id: `promo_merchant_${code}`, code }] : [] });
    }
    if (u.pathname === "/v1/promotion_codes" && method === "POST") {
      const code = new URLSearchParams(String(init?.body)).get("code")!;
      out.promoCreates.push(code);
      if (opts.createFails) return new Response(JSON.stringify({ error: { message: "code already exists" } }), { status: 400 });
      return Response.json({ id: `promo_${code.toLowerCase()}` });
    }
    return new Response("{}", { status: 404 });
  });
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("audit fixes: extended routes", () => {
  it("1. a rejected tax form stays in review however many times it is re-submitted", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const P = await t.portal(maya);
    const form = { legalName: "Maya Lee", countryCode: "US", taxFormType: "W9", tinLast4: "1234", electronicSignature: "Maya Lee" };
    // First submission: verified straight away (legitimate path unchanged).
    expect((await t.send("PUT", "/portal/api/tax-profile", form, P)).json.data.status).toBe("verified");
    expect((await t.send("POST", `/v1/tax-profiles/${maya}/review`, { decision: "rejected", reviewNote: "Wrong TIN" }, t.H)).status).toBeLessThan(300);
    await t.db
      .prepare(
        "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, invoice_number, requested_at) VALUES ('preq_held', 'org_default', ?, ?, 'USD', 5000, 'paypal', 'held_missing_tax', 'INV-1', ?)",
      )
      .bind(t.programId, maya, Date.now())
      .run();
    expect((await t.send("PUT", "/portal/api/tax-profile", form, P)).json.data.status).toBe("pending_review");
    // The attack: submitting again used to flip pending_review to verified and release held withdrawals.
    expect((await t.send("PUT", "/portal/api/tax-profile", form, P)).json.data.status).toBe("pending_review");
    expect((await t.db.prepare("SELECT status FROM payout_requests WHERE id = 'preq_held'").first<J>())!.status).toBe("held_missing_tax");
    // Only the merchant's verification releases them.
    expect((await t.send("POST", `/v1/tax-profiles/${maya}/review`, { decision: "verified" }, t.H)).status).toBeLessThan(300);
    expect((await t.db.prepare("SELECT status FROM payout_requests WHERE id = 'preq_held'").first<J>())!.status).toBe("requested");
  });

  it("2. an invitation link never signs in to (or reactivates) an existing partner, and lists hide the token", async () => {
    const t = await setup();
    const fresh = await t.send("POST", `/v1/programs/${t.programId}/invitations`, { email: "newbie@creator.io" }, t.H);
    expect(fresh.status).toBe(201);
    const freshToken = fresh.json.data.invite_token as string;
    const late = await t.send("POST", `/v1/programs/${t.programId}/invitations`, { email: "paused@creator.io" }, t.H);
    const lateToken = late.json.data.invite_token as string;

    const list = await t.send("GET", `/v1/programs/${t.programId}/invitations`, undefined, t.H);
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(2);
    for (const row of list.json.data) expect(row).not.toHaveProperty("invite_token");
    expect(JSON.stringify(list.json)).not.toContain(freshToken);

    // The partner joined (and was paused) after the invitation was sent.
    const paused = await t.mkAff("paused", "active");
    await t.db.prepare("UPDATE affiliates SET status = 'paused', email_verified_at = ? WHERE id = ?").bind(Date.now(), paused).run();
    for (const body of [{}, { password: "attacker-password-1" }]) {
      const res = await t.call(`/portal/api/invitations/${lateToken}/accept`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      expect(res.status).toBe(409);
      expect(((await res.json()) as J).error.code).toBe("existing_partner_sign_in");
      expect(res.headers.get("Set-Cookie")).toBeNull();
    }
    expect((await t.db.prepare("SELECT status FROM affiliates WHERE id = ?").bind(paused).first<J>())!.status).toBe("paused");

    // A brand-new invitee still gets their account and session.
    const ok = await t.call(`/portal/api/invitations/${freshToken}/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password: "correct-horse-battery-1", displayName: "Newbie" }),
    });
    expect(ok.status).toBe(201);
    expect(((await ok.json()) as J).token).toBeTruthy();
  });

  it("3. Stripe onboarding only resumes accounts this platform created for the partner", async () => {
    const t = await setup({ env: { STRIPE_PLATFORM_KEY: "sk_test_platform_audit" } });
    const stripe = stubStripe();
    const maya = await t.mkAff("maya");
    const P = await t.portal(maya);

    // Unverified email: no Stripe account is created.
    const unverified = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "US" }, P);
    expect([unverified.status, unverified.json.error?.code]).toEqual([403, "email_verification_required"]);
    expect(stripe.accountCreates).toHaveLength(0);
    await t.db.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").bind(Date.now(), maya).run();

    // A partner can't type in someone else's account id...
    const typed = await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "stripe_connect", payoutDestination: "acct_victim123" }, P);
    expect([typed.status, typed.json.error?.code]).toEqual([400, "stripe_connect_onboarding_required"]);
    // ...and an id that got stored some other way (older versions) is never handed an onboarding link.
    const legacyEnc = await encryptAesGcm("acct_victim123", SIGNING_SECRET);
    await t.db.prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ? WHERE id = ?").bind(legacyEnc, maya).run();
    const onboard = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "US" }, P);
    expect(onboard.status).toBe(201);
    expect(onboard.json.accountId).toBe("acct_platform_1");
    expect(stripe.accountLinks).toEqual(["acct_platform_1"]);
    expect(stripe.accountCreates[0]!.key).toBe(`of_acct_${maya}_US`);
    expect(stripe.accountCreates[0]!.form.get("metadata[openfiliate_affiliate_id]")).toBe(maya);

    // Resuming reuses the platform-created account; saving that same id is allowed.
    const again = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "US" }, P);
    expect(again.json.accountId).toBe("acct_platform_1");
    expect(stripe.accountCreates).toHaveLength(1);
    const save = await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "stripe_connect", payoutDestination: "acct_platform_1" }, P);
    expect(save.status).toBe(200);
    // Another partner can't claim it.
    const sam = await t.mkAff("sam");
    const steal = await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "stripe_connect", payoutDestination: "acct_platform_1" }, await t.portal(sam));
    expect(steal.status).toBe(400);
  });

  it("4. a partner manager can create groups but not set a commission rate through one", async () => {
    const t = await setup();
    const PM = await t.mkAdmin("adm_pm", "partner_manager");
    const withRate = await t.send("POST", `/v1/programs/${t.programId}/groups`, { name: "VIP", rateBps: 9000 }, PM);
    expect([withRate.status, withRate.json.error?.code]).toEqual([403, "forbidden_insufficient_role"]);
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM affiliate_groups WHERE name = 'VIP'").first<J>())!.n).toBe(0);
    expect((await t.send("POST", `/v1/programs/${t.programId}/groups`, { name: "Plain" }, PM)).status).toBe(201);
    const owner = await t.send("POST", `/v1/programs/${t.programId}/groups`, { name: "Gold", rateBps: 3000 }, t.H);
    expect(owner.status).toBe(201);
    const rule = await t.db.prepare("SELECT initial_rate_bps FROM commission_rules WHERE scope_type = 'group' AND scope_target_id = ?").bind(owner.json.data.id).first<J>();
    expect(rule!.initial_rate_bps).toBe(3000);
  });

  it("5. partners can't claim brand-like codes or the merchant's own Stripe codes; code length matches the service", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const P = await t.portal(maya);
    const claim = (code: string) => t.send("POST", "/portal/api/claim-coupon", { code }, P);

    const brand = await claim("ACME");
    expect([brand.status, brand.json.error?.code]).toEqual([400, "coupon_code_not_allowed"]);
    expect((await claim("OFFICIAL")).status).toBe(400);
    const long = await claim("A".repeat(25));
    expect([long.status, long.json.error?.code]).toEqual([400, "invalid_coupon_code"]);
    expect((await claim("MAYAPOD")).status).toBe(201);

    // Stripe connected: the merchant's own SUMMER20 can't be claimed.
    const stripe = stubStripe({ takenCodes: ["SUMMER20"] });
    const conn = await t.send("POST", "/v1/connectors", { programId: t.programId, provider: "stripe", webhookSecret: "whsec_audit", stripeApiKey: "sk_test_audit", stripeCouponId: "creator20" }, t.H);
    expect(conn.status).toBe(201);
    const taken = await claim("SUMMER20");
    expect([taken.status, taken.json.error?.code]).toEqual([409, "coupon_taken"]);
    expect(stripe.promoCreates).not.toContain("SUMMER20");
    expect(await t.db.prepare("SELECT id FROM coupons WHERE code = 'SUMMER20'").first()).toBeNull();
    const ok = await claim("MAYAVIP");
    expect(ok.status).toBe(201);
    expect(ok.json.data.stripe_promotion_code_id).toBe("promo_mayavip");

    // Stripe can't be asked, or refuses the create: the claim fails and nothing stays active.
    vi.unstubAllGlobals();
    stubStripe({ lookupFails: true });
    expect((await claim("MAYAONE")).status).toBe(502);
    vi.unstubAllGlobals();
    stubStripe({ createFails: true });
    const refused = await claim("MAYATWO");
    expect([refused.status, refused.json.error?.code]).toEqual([409, "coupon_unavailable"]);
    expect(await t.db.prepare("SELECT id FROM coupons WHERE code = 'MAYATWO'").first()).toBeNull();
  });

  it("6. milestone bonuses need payout rights and validated amounts", async () => {
    const t = await setup();
    const base = `/v1/programs/${t.programId}/bonuses`;
    const good = { name: "First 10 sales", metric: "conversions_count", thresholdValue: 10, windowType: "lifetime", bonusAmountMinor: 5000 };
    for (const bad of [
      { ...good, bonusAmountMinor: 1.5 },
      { ...good, bonusAmountMinor: 100_000_001 },
      { ...good, bonusAmountMinor: 0 },
      { ...good, thresholdValue: -1 },
      { ...good, metric: "clicks" },
      { ...good, windowType: "forever" },
      { ...good, name: undefined },
    ]) {
      const r = await t.send("POST", base, bad, t.H);
      expect([r.status, r.json.error?.code]).toEqual([400, "validation_failed"]);
    }
    expect((await t.send("POST", base, good, t.H)).status).toBe(201);
    // A key that may edit programs but not execute payouts can't create one.
    const key = await t.send("POST", "/v1/api-keys", { keyType: "secret", label: "programs", envMode: "live", scopes: ["programs:read", "programs:write"] }, t.H);
    expect(key.status).toBeLessThan(300);
    const K = { "Content-Type": "application/json", Authorization: `Bearer ${key.json.key}` };
    expect((await t.send("POST", base, good, K)).status).toBe(403);
  });

  it("7. a bad first-owner setup request doesn't leave the setup lock held", async () => {
    const t = await setup({ withAdmin: false });
    const setupCall = async (body: unknown) => {
      const res = await t.call("/auth/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, "http://localhost:8787");
      return { status: res.status, json: (await res.json().catch(() => ({}))) as J };
    };
    expect((await setupCall({ email: "owner@acme.io", password: "long-enough-1", fullName: 42 })).status).toBe(400);
    expect(await t.db.prepare("SELECT lock_key FROM system_locks").first()).toBeNull();
    const ok = await setupCall({ email: "owner@acme.io", password: "long-enough-1" });
    expect(ok.status).toBe(201);
    expect((await t.db.prepare("SELECT full_name FROM admin_users WHERE email = 'owner@acme.io'").first<J>())!.full_name).toBe("Admin");
  });

  it("8. password-reset mail to one address is capped per hour across IPs", async () => {
    const t = await setup();
    for (let i = 0; i < 8; i++) {
      const res = await t.call("/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json", "cf-connecting-ip": `203.0.${i}.7` },
        body: JSON.stringify({ email: "adm_owner@acme.io" }),
      });
      expect(res.status).toBe(200);
    }
    const sent = await t.db.prepare("SELECT COUNT(*) AS n FROM email_deliveries WHERE template = 'admin.password_reset'").first<J>();
    expect(sent!.n).toBe(5);
  });

  it("9. only public creatives are served without signing in", async () => {
    const t = await setup();
    const now = Date.now();
    for (const [id, visibility] of [["cr_public", "public"], ["cr_private", "group_private"]]) {
      await t.db
        .prepare(
          "INSERT INTO creative_assets (id, org_id, program_id, asset_type, visibility, allowed_group_ids_json, title, content_template, created_at) VALUES (?, 'org_default', ?, 'banner_image', ?, '[]', 'Banner', 'data:text/plain;base64,aGk=', ?)",
        )
        .bind(id, t.programId, visibility, now)
        .run();
    }
    expect((await t.call("/portal/api/creatives/cr_public/file")).status).toBe(200);
    expect((await t.call("/portal/api/creatives/cr_private/file")).status).toBe(401);
  });

  it("10. deliverable edits: only while under review, campaign open, and views a whole number", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const P = await t.portal(maya);
    const now = Date.now();
    const mkCampaign = async (id: string, status: string, deadline: number | null) =>
      t.db
        .prepare("INSERT INTO creator_campaigns (id, org_id, program_id, title, status, deadline_at, created_at, updated_at) VALUES (?, 'org_default', ?, 'Launch', ?, ?, ?, ?)")
        .bind(id, t.programId, status, deadline, now, now)
        .run();
    const mkDlv = async (id: string, campaignId: string, status: string) =>
      t.db
        .prepare(
          "INSERT INTO creator_deliverables (id, org_id, program_id, campaign_id, affiliate_id, content_url, status, submitted_at) VALUES (?, 'org_default', ?, ?, ?, 'https://tiktok.com/@maya/1', ?, ?)",
        )
        .bind(id, t.programId, campaignId, maya, status, now)
        .run();
    await mkCampaign("cmp_open", "active", null);
    await mkCampaign("cmp_paused", "paused", null);
    await mkCampaign("cmp_late", "active", now - 1000);
    await mkDlv("dlv_rejected", "cmp_open", "rejected");
    await mkDlv("dlv_rev", "cmp_open", "revision_requested");
    await mkDlv("dlv_paused", "cmp_paused", "revision_requested");
    await mkDlv("dlv_late", "cmp_late", "revision_requested");
    const patch = (id: string, body: unknown) => t.send("PATCH", `/portal/api/deliverables/${id}`, body, P);

    expect((await patch("dlv_rejected", { contentUrl: "https://tiktok.com/@maya/2" })).status).toBe(409);
    expect((await t.db.prepare("SELECT status FROM creator_deliverables WHERE id = 'dlv_rejected'").first<J>())!.status).toBe("rejected");
    expect((await patch("dlv_paused", { reportedViews: 10 })).json.error?.code).toBe("campaign_inactive");
    expect((await patch("dlv_late", { reportedViews: 10 })).json.error?.code).toBe("campaign_expired");
    expect((await patch("dlv_rev", { reportedViews: -5 })).status).toBe(400);
    expect((await patch("dlv_rev", { reportedViews: 1.5 })).status).toBe(400);
    const ok = await patch("dlv_rev", { reportedViews: 1200, contentUrl: "https://tiktok.com/@maya/3" });
    expect(ok.status).toBe(200);
    expect(ok.json.data).toMatchObject({ status: "submitted", reported_views: 1200 });
  });

  it("11. payout config rejects bad thresholds and unknown modes", async () => {
    const t = await setup();
    const url = `/v1/programs/${t.programId}/payout-config`;
    for (const bad of [{ autoSettleThresholdMinor: -1 }, { autoSettleThresholdMinor: 12.5 }, { executionMode: "yolo" }, { scheduleFrequency: "hourly" }]) {
      const r = await t.send("PUT", url, { executionMode: "manual_export", ...bad }, t.H);
      expect([r.status, r.json.error?.code]).toEqual([400, "validation_failed"]);
    }
    const ok = await t.send("PUT", url, { executionMode: "manual_export", scheduleFrequency: "weekly", autoSettleThresholdMinor: 2500 }, t.H);
    expect(ok.status).toBe(200);
    expect((await t.db.prepare("SELECT min_payout_minor FROM programs WHERE id = ?").bind(t.programId).first<J>())!.min_payout_minor).toBe(2500);
  });

  it("12. settle and fail-unlock racing on one payout item post only one ledger entry", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const now = Date.now();
    await t.db
      .prepare(
        "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES ('pb_race', 'org_default', ?, 'live', 'USD', 'manual_export', 'processing', 2, 2000, ?)",
      )
      .bind(t.programId, now)
      .run();
    for (const id of ["pi_a", "pi_b"]) {
      await t.db
        .prepare("INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES (?, 'org_default', 'pb_race', ?, 'USD', 1000, 'paypal', 'sent', ?)")
        .bind(id, maya, now)
        .run();
    }
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const svc = new OpenFiliateService(t.env as never, {} as never);
    vi.spyOn(svc, "dispatchAndLogEmail").mockResolvedValue(undefined as never);
    vi.spyOn(svc, "emitOutboundEvent").mockResolvedValue(undefined as never);
    const ctx = { orgId: "org_default", envMode: "live" } as never;

    // While the settle is being posted, a provider "failed" webhook tries to unlock the same item.
    let concurrent: Promise<unknown> | null = null;
    let armed = true;
    t.ledgerHooks.onPost = async (tx) => {
      if (!armed) return;
      armed = false;
      concurrent =
        tx.txType === "payout_settle"
          ? svc.failAndUnlockPayoutItem(t.db, ctx, "pi_a", "bounced").catch((e: Error) => e)
          : svc.settleSinglePayoutItem(t.db, ctx, "pi_b").catch((e: Error) => e);
      await concurrent;
    };
    expect((await svc.settleSinglePayoutItem(t.db, ctx, "pi_a")).status).toBe("settled");
    expect(await concurrent).toBeInstanceOf(Error);
    expect(t.ledgerTx.filter((x) => x.referenceId === "pi_a").map((x) => x.txType)).toEqual(["payout_settle"]);
    expect((await t.db.prepare("SELECT status FROM payout_items WHERE id = 'pi_a'").first<J>())!.status).toBe("settled");

    armed = true;
    expect((await svc.failAndUnlockPayoutItem(t.db, ctx, "pi_b", "bounced")).status).toBe("failed_unlocked");
    expect(await concurrent).toBeInstanceOf(Error);
    expect(t.ledgerTx.filter((x) => x.referenceId === "pi_b").map((x) => x.txType)).toEqual(["payout_unlock"]);
    expect((await t.db.prepare("SELECT status FROM payout_items WHERE id = 'pi_b'").first<J>())!.status).toBe("failed_unlocked");
  });
});
