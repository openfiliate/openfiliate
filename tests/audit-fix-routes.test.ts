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

// A verified Google session, controlled per test (null = fall through to the real resolver).
const google: { session: null | { email: string; emailVerified: boolean; name?: string } } = { session: null };
vi.mock("../packages/auth/src/index.ts", async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, unknown> & { resolveBetterAuthSession: (...a: unknown[]) => Promise<unknown> };
  return {
    ...orig,
    resolveBetterAuthSession: async (...args: unknown[]) => google.session ?? orig.resolveBetterAuthSession(...args),
    // The mocked session stands for a real Google sign-in (Google linked and vouching for the address).
    betterAuthGoogleVouchesFor: async (...args: unknown[]) =>
      google.session ? true : (orig.betterAuthGoogleVouchesFor as (...a: unknown[]) => Promise<boolean>)(...args),
    // …with no password left that no one proved through the mailbox.
    betterAuthCredentialsTrusted: async (...args: unknown[]) =>
      google.session ? true : (orig.betterAuthCredentialsTrusted as (...a: unknown[]) => Promise<boolean>)(...args),
  };
});

import { hmacSha256Hex, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema, exportOrgDataBundle } from "../packages/db/src/index.js";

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
  const signingSecret = "audit_fix_routes_secret_32_bytes!!!!";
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
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; rawBody?: string } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method: init.method ?? (init.body !== undefined || init.rawBody !== undefined ? "POST" : "GET"),
        headers: init.headers ?? owner,
        body: init.rawBody ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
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
    return { status: res.status, json: json as Record<string, any>, headers: res.headers };
  };
  const portalHeaders = async (affId: string, programId: string, extra: Record<string, unknown> = {}) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${await signPayloadToken(
      { sub: affId, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000, ...extra },
      signingSecret,
    )}`,
  });
  const mkProgram = async (name: string, extra: Record<string, unknown> = {}) => {
    const prg = await call("/v1/programs", { body: { name, primaryLandingUrl: `https://${name.toLowerCase()}.test`, ...extra } });
    expect(prg.status).toBe(201);
    return { id: prg.json.data.id as string, pkLive: prg.json.keys.live as string };
  };
  const mkPartner = async (programId: string, handle: string, extra: Record<string, unknown> = {}) => {
    const r = await call("/v1/affiliates", { body: { programId, email: `${handle}@p.test`, displayName: handle, referralHandle: handle, autoApprove: true, ...extra } });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  return { call, sq, db, owner, signingSecret, portalHeaders, mkProgram, mkPartner };
}

describe("audit fixes: routes", () => {
  it("#1 a payout item whose unlock reached the ledger is never re-opened, so mark-paid can't pay it twice", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Payme", { currency: "JPY", holdWindowDays: 0, minPayoutMinor: 100 });
    // Manual payouts that require a verified tax form: the partner has none, so the provider step
    // returns "held_missing_tax" and the amount is unlocked back to payable.
    sq.prepare(
      "INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, schedule_frequency, require_verified_tax_form, auto_settle_threshold_minor, updated_at) VALUES (?, 'org_default', 'manual_export', 'manual', 1, 100, ?)",
    ).run(programId, Date.now());
    const alice = await mkPartner(programId, "alice");
    expect((await call("/v1/coupons", { body: { programId, affiliateId: alice, code: "ALICE5" } })).status).toBe(201);
    const conv = await call("/v1/conversions", { body: { programId, currency: "JPY", eventKind: "one_time", externalOrderId: "o1", customerExternalId: "u1", amountMinor: 10000, couponCode: "ALICE5" } });
    expect(conv.json.conversion.affiliate_id).toBe(alice);
    await call(`/v1/programs/${programId}/mature`, { body: {} });

    // The bookkeeping after the unlock fails (simulated database error on the commission update).
    sq.exec(
      "CREATE TRIGGER boom BEFORE UPDATE OF status ON commissions WHEN OLD.status = 'locked_in_batch' AND NEW.status = 'approved' BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;",
    );
    const batch = await call("/v1/payout-batches", { body: { programId } });
    expect(batch.status).toBe(201);
    const batchId = batch.json.batchId as string;
    sq.exec("DROP TRIGGER boom");
    const item = sq.prepare("SELECT status FROM payout_items WHERE batch_id = ?").get(batchId) as { status: string };
    expect(item.status).toBe("held_missing_tax"); // before the fix: reverted to 'locked'
    const markPaid = await call(`/v1/payout-batches/${batchId}/mark-paid`, { body: {} });
    expect([markPaid.status, markPaid.json.error?.code]).toEqual([409, "nothing_to_settle"]);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM payout_items WHERE status = 'settled'").get()).toEqual({ n: 0 });

    // A cloud auto-payout batch waiting for its funding invoice can't be marked paid by hand.
    const now = Date.now();
    sq.prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES ('pb_fund', 'org_default', ?, 'live', 'JPY', 'cloud_auto_payout', 'awaiting_funding', 1, 500, ?)",
    ).run(programId, now);
    sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, tax_withheld_minor, payout_rail, status, created_at) VALUES ('pi_fund', 'org_default', 'pb_fund', ?, 'JPY', 500, 0, 'paypal', 'locked', ?)",
    ).run(alice, now);
    const funding = await call(`/v1/payout-batches/pb_fund/mark-paid`, { body: {} });
    expect([funding.status, funding.json.error?.code]).toEqual([409, "batch_awaiting_funding"]);
    expect(sq.prepare("SELECT status FROM payout_items WHERE id = 'pi_fund'").get()).toEqual({ status: "locked" });

    // Legitimate path: a manual batch with open items still settles once.
    sq.prepare("UPDATE payout_rail_configs SET require_verified_tax_form = 0 WHERE program_id = ?").run(programId);
    const batch2 = await call("/v1/payout-batches", { body: { programId } });
    expect(batch2.status).toBe(201);
    const paid = await call(`/v1/payout-batches/${batch2.json.batchId}/mark-paid`, { body: {} });
    expect(paid.json).toMatchObject({ status: "completed", settledItems: 1 });
    expect((await call(`/v1/payout-batches/${batch2.json.batchId}/mark-paid`, { body: {} })).json).toMatchObject({ settledItems: 0, duplicate: true });
  });

  it("#2 Google join applies the same join rules as the application form", async () => {
    const { call, sq, mkProgram } = await harness();
    const { id: programId } = await mkProgram("Gadgetry");
    const gJoin = (email: string, body: Record<string, unknown> = {}) => {
      google.session = { email, emailVerified: true, name: email.split("@")[0] };
      return call("/portal/api/auth/google-session", {
        headers: { "Content-Type": "application/json", Origin: "https://aff.shop.test" },
        body: { programId, mode: "join", ...body },
      });
    };
    try {
      // Required signup fields.
      sq.prepare("INSERT OR IGNORE INTO program_guardrails (program_id, org_id, updated_at) VALUES (?, 'org_default', ?)").run(programId, Date.now());
      sq.prepare("UPDATE program_guardrails SET custom_signup_fields_json = ? WHERE program_id = ?").run(
        JSON.stringify([{ key: "channel", label: "Your channel", required: true }]),
        programId,
      );
      const noField = await gJoin("nofield@creator.test");
      expect([noField.status, noField.json.error?.code]).toEqual([400, "missing_required_field"]);
      const answers = { applicationAnswers: { channel: "youtube.com/@me" } };

      // Handle policy: a handle impersonating the brand is refused.
      const brandHandle = await gJoin("brand@creator.test", { ...answers, preferredHandle: "gadgetry" });
      expect([brandHandle.status, brandHandle.json.error?.code]).toEqual([400, "handle_not_allowed"]);

      // Risk flags: a disposable address is never auto-approved (the program auto-approves by default).
      const risky = await gJoin("someone@mailinator.com", answers);
      expect(risky.status).toBe(200);
      const riskyRow = sq.prepare("SELECT status, risk_flags_json FROM affiliates WHERE email = 'someone@mailinator.com'").get() as { status: string; risk_flags_json: string | null };
      expect(riskyRow.status).toBe("pending");
      expect(riskyRow.risk_flags_json).toContain("disposable_email");

      // Legitimate applicant: auto-approved as before.
      const ok = await gJoin("maker@creator.test", answers);
      expect(ok.status).toBe(200);
      expect(ok.json.affiliate.status).toBe("active");

      // Work email required.
      sq.prepare("UPDATE program_guardrails SET require_business_email = 1 WHERE program_id = ?").run(programId);
      const freemail = await gJoin("someone@gmail.com", answers);
      expect([freemail.status, freemail.json.error?.code]).toEqual([422, "business_email_required"]);
      expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE email = 'someone@gmail.com'").get()).toEqual({ n: 0 });
    } finally {
      google.session = null;
    }
  });

  it("#3 a team member's /me omits the owner's tax profile, payout requests and payout destination", async () => {
    const { call, sq, mkProgram, mkPartner, portalHeaders } = await harness();
    const { id: programId } = await mkProgram("Crew");
    const owner = await mkPartner(programId, "olive");
    const now = Date.now();
    sq.prepare("INSERT INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, tax_form_type, tin_last4, electronic_signature, status, signed_at) VALUES (?, 'org_default', ?, 'Olive Legal Name', 'W9', '1234', 'Olive', 'verified', ?)").run(owner, programId, now);
    sq.prepare("INSERT INTO partner_team_members (id, org_id, affiliate_id, email, status, invited_at, accepted_at) VALUES ('ptm_1', 'org_default', ?, 'helper@agency.test', 'active', ?, ?)").run(owner, now, now);
    const ownerMe = await call("/portal/api/me", { headers: await portalHeaders(owner, programId) });
    expect(ownerMe.status).toBe(200);
    expect(ownerMe.json.taxProfile).toMatchObject({ legal_name: "Olive Legal Name" });
    const memberMe = await call("/portal/api/me", { headers: await portalHeaders(owner, programId, { teamMemberId: "ptm_1" }) });
    expect(memberMe.status).toBe(200);
    expect(memberMe.json.viewer).toEqual({ role: "member", email: "helper@agency.test" });
    expect(memberMe.json.taxProfile).toBeNull();
    expect(memberMe.json.payoutRequests).toEqual([]);
    expect(memberMe.json.affiliate.payoutDestinationMasked).toBeNull();
    expect(JSON.stringify(memberMe.json)).not.toContain("Olive Legal Name");
  });

  it("#4 reinstating never gives commission back to a banned partner or on a rejected conversion", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Disputes", { holdWindowDays: 0 });
    const good = await mkPartner(programId, "good");
    const bad = await mkPartner(programId, "bad");
    const conv = async (handle: string, order: string) =>
      (await call("/v1/conversions", { body: { programId, currency: "USD", eventKind: "one_time", externalOrderId: order, customerExternalId: `c_${order}`, amountMinor: 10000, referralHandle: handle } })).json.conversion.id as string;
    const goodConv = await conv("good", "g1");
    const badConv = await conv("bad", "b1");
    const otherConv = await conv("good", "g2");
    for (const id of [goodConv, badConv, otherConv]) {
      expect((await call(`/v1/conversions/${id}/refund`, { body: { fullRefund: true, reason: "chargeback" } })).status).toBe(200);
    }
    expect((await call(`/v1/affiliates/${bad}`, { method: "PATCH", body: { status: "banned_fraud", rejectionReason: "Fake orders" } })).status).toBe(200);
    const commissionOf = (id: string) => sq.prepare("SELECT SUM(amount_minor) AS amt FROM commissions WHERE conversion_id = ?").get(id) as { amt: number };
    const badBefore = commissionOf(badConv).amt;

    const refused = await call(`/v1/conversions/${badConv}/reinstate`, { body: { reason: "dispute won" } });
    expect([refused.status, refused.json.error?.code]).toEqual([409, "partner_inactive"]);
    expect(commissionOf(badConv).amt).toBe(badBefore);

    sq.prepare("UPDATE conversions SET status = 'rejected' WHERE id = ?").run(otherConv);
    const rejected = await call(`/v1/conversions/${otherConv}/reinstate`, { body: {} });
    expect([rejected.status, rejected.json.error?.code]).toEqual([409, "conversion_rejected"]);

    const ok = await call(`/v1/conversions/${goodConv}/reinstate`, { body: {} });
    expect(ok.status).toBe(200);
    expect(ok.json.reinstated).toBe(true);
    expect(ok.json.totalReinstatedMinor).toBeGreaterThan(0);
    void good;
  });

  it("#5 an OAuth app with portal:write can't change where the partner is paid or sign-in security", async () => {
    const { call, mkProgram, mkPartner, portalHeaders } = await harness();
    const { id: programId } = await mkProgram("Apps");
    const maya = await mkPartner(programId, "maya");
    const app = await portalHeaders(maya, programId, { jti: "oat_jti_1", oauthScopes: ["portal:read", "portal:write"] });
    for (const [method, path] of [
      ["PUT", "/portal/api/payout-settings"],
      ["PATCH", "/portal/api/payout-settings"],
      ["POST", "/portal/api/payouts/stripe-connect/onboard"],
      ["POST", "/portal/api/2fa/setup"],
      ["POST", "/portal/api/team"],
      ["PUT", "/portal/api/postback"],
      ["POST", "/portal/api/account/erase"],
      ["PATCH", "/portal/api/me"],
    ] as const) {
      const res = await call(path, { method, headers: app, body: { payoutMethodType: "paypal", payoutDestination: "thief@example.com" } });
      expect([path, method, res.status, res.json.error?.code]).toEqual([path, method, 403, "oauth_app_forbidden"]);
    }
    // Day-to-day work still goes through.
    expect((await call("/portal/api/me", { headers: app })).status).toBe(200);
    expect((await call("/portal/api/links", { method: "POST", headers: app, body: { shortSlug: "maya-app" } })).status).not.toBe(403);
    // The partner's own session can still set their payout destination.
    const own = await call("/portal/api/payout-settings", { method: "PUT", headers: await portalHeaders(maya, programId), body: { payoutMethodType: "paypal", payoutDestination: "maya@p.test" } });
    expect(own.status).toBe(200);
  });

  it("#6 partner 2FA material never leaves the server (API rows and data export)", async () => {
    const { call, sq, db, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Secure");
    const id = await mkPartner(programId, "sec");
    sq.prepare("UPDATE affiliates SET totp_secret_enc = 'enc_secret', totp_pending_secret_enc = 'enc_pending', totp_recovery_json = '[\"h1\"]', totp_enabled_at = 1, totp_last_step = 5 WHERE id = ?").run(id);
    const list = await call(`/v1/affiliates?programId=${programId}`);
    const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === id)!;
    expect(row).toBeTruthy();
    expect(row.has_2fa).toBe(true);
    for (const k of ["totp_secret_enc", "totp_pending_secret_enc", "totp_recovery_json", "password_hash"]) expect(row).not.toHaveProperty(k);
    const unchanged = await call(`/v1/affiliates/${id}`, { method: "PATCH", body: { status: "active" } });
    expect(JSON.stringify(unchanged.json)).not.toContain("enc_secret");
    const bundle = await exportOrgDataBundle(db, "org_default");
    const exported = (bundle.affiliates as Array<Record<string, unknown>>).find((r) => r.id === id)!;
    expect(exported).toMatchObject({ totp_secret_enc: null, totp_pending_secret_enc: null, totp_recovery_json: null });
    // A full backup (secrets included) keeps them for a faithful restore.
    const full = await exportOrgDataBundle(db, "org_default", { includeSecrets: true });
    expect((full.affiliates as Array<Record<string, unknown>>).find((r) => r.id === id)).toMatchObject({ totp_secret_enc: "enc_secret" });
  });

  it("#7 the referral widget needs the customer signature for any registered partner, not only ones with a password", async () => {
    const { call, signingSecret, mkProgram, mkPartner } = await harness();
    const { id: programId, pkLive } = await mkProgram("Widget");
    await mkPartner(programId, "vip"); // added and approved by the brand; no password
    const PK = { "Content-Type": "application/json", Authorization: `Bearer ${pkLive}` };
    const unsigned = await call("/v1/sdk/referral-widget", { headers: PK, body: { programId, email: "vip@p.test" } });
    expect([unsigned.status, unsigned.json.error?.code]).toEqual([401, "customer_signature_required"]);
    expect(JSON.stringify(unsigned.json)).not.toContain("vip");

    const sig = await hmacSha256Hex(signingSecret, "org_default:vip@p.test");
    const signed = await call("/v1/sdk/referral-widget", { headers: { ...PK, "X-OpenFiliate-Customer-Signature": sig }, body: { programId, email: "vip@p.test" } });
    expect(signed.status).toBe(200);

    // A customer the widget itself enrolled keeps loading their own widget without a signature.
    const first = await call("/v1/sdk/referral-widget", { headers: PK, body: { programId, email: "buyer@shop.test", displayName: "Buyer" } });
    expect(first.status).toBe(200);
    const again = await call("/v1/sdk/referral-widget", { headers: PK, body: { programId, email: "buyer@shop.test" } });
    expect(again.status).toBe(200);
  });

  it("#8 rotating a code never revives a banned partner's code or a retired one", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Rotate");
    const maya = await mkPartner(programId, "maya");
    const cpn = await call("/v1/coupons", { body: { programId, affiliateId: maya, code: "ROTA10" } });
    expect(cpn.status).toBe(201);
    const couponId = cpn.json.data.id as string;
    const rotated = await call(`/v1/coupons/${couponId}/rotate`, { body: { replacementCode: "ROTB77" } });
    expect([rotated.status, rotated.json.error]).toEqual([200, undefined]);
    const again = await call(`/v1/coupons/${couponId}/rotate`, { body: { replacementCode: "ROTC88" } });
    expect([again.status, again.json.error?.code]).toEqual([409, "coupon_not_rotatable"]);

    const newId = rotated.json.data.newCoupon.id as string;
    expect((await call(`/v1/affiliates/${maya}`, { method: "PATCH", body: { status: "banned_fraud", rejectionReason: "fraud" } })).status).toBe(200);
    sq.prepare("UPDATE coupons SET status = 'active' WHERE id = ?").run(newId); // even if the code itself is still live
    const banned = await call(`/v1/coupons/${newId}/rotate`, { body: { replacementCode: "ROTD99" } });
    expect([banned.status, banned.json.error?.code]).toEqual([409, "partner_not_active"]);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE code = 'ROTD99'").get()).toEqual({ n: 0 });
  });

  it("#9 creating a partner validates the parent like PATCH does", async () => {
    const { call, mkProgram, mkPartner } = await harness();
    const { id: a } = await mkProgram("ProgA");
    const { id: b } = await mkProgram("ProgB");
    const otherProgParent = await mkPartner(b, "outsider");
    const cross = await call("/v1/affiliates", { body: { programId: a, email: "kid@p.test", displayName: "Kid", referralHandle: "kid", parentAffiliateId: otherProgParent } });
    expect([cross.status, cross.json.error?.code]).toEqual([400, "invalid_parent_affiliate"]);
    const ghost = await call("/v1/affiliates", { body: { programId: a, email: "kid@p.test", displayName: "Kid", referralHandle: "kid", parentAffiliateId: "aff_missing" } });
    expect([ghost.status, ghost.json.error?.code]).toEqual([400, "invalid_parent_affiliate"]);
    const parent = await mkPartner(a, "parent");
    const ok = await call("/v1/affiliates", { body: { programId: a, email: "kid@p.test", displayName: "Kid", referralHandle: "kid", parentAffiliateId: parent } });
    expect(ok.status).toBe(201);
    expect(ok.json.data.parent_affiliate_id).toBe(parent);
    // A key limited to program A can't add partners to program B.
    const scoped = await call("/v1/api-keys", { body: { keyType: "secret", label: "A only", envMode: "live", programId: a } });
    expect(scoped.status).toBeLessThan(300);
    const KH = { "Content-Type": "application/json", Authorization: `Bearer ${scoped.json.key}` };
    const outside = await call("/v1/affiliates", { headers: KH, body: { programId: b, email: "x@p.test", displayName: "X", referralHandle: "xoutside" } });
    expect([outside.status, outside.json.error?.code]).toEqual([403, "forbidden_program_scope"]);
    expect((await call("/v1/affiliates", { headers: KH, body: { programId: a, email: "y@p.test", displayName: "Y", referralHandle: "yinside" } })).status).toBe(201);
  });

  it("a deleted short link's slug stays reserved: no other partner can claim the traffic", async () => {
    const { call, sq, mkProgram, mkPartner, portalHeaders } = await harness();
    const { id: programId } = await mkProgram("Slugs");
    const maya = await mkPartner(programId, "maya");
    const leo = await mkPartner(programId, "leo");
    const MH = await portalHeaders(maya, programId);
    const created = await call("/portal/api/links", { method: "POST", headers: MH, body: { shortSlug: "spring-sale", destinationUrl: "https://slugs.test/spring" } });
    expect(created.status).toBe(201);
    expect((await call(`/portal/api/links/${created.json.data.id}`, { method: "DELETE", headers: MH })).status).toBe(200);
    const steal = await call("/portal/api/links", { method: "POST", headers: await portalHeaders(leo, programId), body: { shortSlug: "spring-sale", destinationUrl: "https://slugs.test/x" } });
    expect([steal.status, steal.json.error?.code]).toEqual([409, "slug_taken"]);
    // Every other way of writing a link is refused by the database too.
    const org = (sq.prepare("SELECT org_id FROM affiliates WHERE id = ?").get(leo) as { org_id: string }).org_id;
    expect(() =>
      sq.prepare("INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, created_at) VALUES ('lnk_x', ?, ?, ?, 'spring-sale', 'https://slugs.test/x', ?)").run(org, programId, leo, Date.now()),
    ).toThrow(/slug_retired/);
  });

  it("#10 SSO exchange refuses cross-site and non-JSON requests (login CSRF)", async () => {
    const { call, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Sso");
    const maya = await mkPartner(programId, "maya");
    const mint = async () => (await call(`/v1/affiliates/${maya}/sso-token`, { body: {} })).json.token as string;
    const form = await call("/portal/api/sso/exchange", { headers: { "Content-Type": "text/plain" }, rawBody: JSON.stringify({ ssoToken: await mint() }) });
    expect([form.status, form.json.error?.code]).toEqual([415, "unsupported_media_type"]);
    const crossSite = await call("/portal/api/sso/exchange", {
      headers: { "Content-Type": "application/json", Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
      body: { ssoToken: await mint() },
    });
    expect([crossSite.status, crossSite.json.error?.code]).toEqual([403, "csrf_origin_rejected"]);
    expect(crossSite.headers.get("Set-Cookie")).toBeNull();
    const ok = await call("/portal/api/sso/exchange", { headers: { "Content-Type": "application/json", Origin: "https://aff.shop.test" }, body: { ssoToken: await mint() } });
    expect(ok.status).toBe(200);
    expect(typeof ok.json.token).toBe("string");
  });
});
