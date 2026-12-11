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

import { encryptAesGcm, hmacSha256Hex, signPayloadToken, verifyPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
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

async function harness(opts: { noOwner?: boolean } = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerDo = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "regression_engine_secret_32_bytes!!!";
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
  if (!opts.noOwner) {
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_owner', 'org_default', 'owner@shop.test', 'hash', 'Owner', 'owner', 1, ?)",
    ).run(now);
  }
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
  const mkKey = async (scopes: string[]) => {
    const k = await call("/v1/api-keys", { body: { keyType: "secret", label: scopes.join(","), envMode: "live", scopes } });
    expect(k.status).toBeLessThan(300);
    return { "Content-Type": "application/json", Authorization: `Bearer ${k.json.key}` };
  };
  return { call, sq, db, env, owner, signingSecret, portalHeaders, mkProgram, mkPartner, mkKey };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("regression fixes: engine", () => {
  it("#1 referral widget: a secret key needs affiliates:read, and its portal link is a brand-minted (restricted) session", async () => {
    const { call, sq, mkProgram, mkPartner, mkKey } = await harness();
    const { id: programId } = await mkProgram("Widget");
    await mkPartner(programId, "vip");
    // A key that can only record conversions can't sign a partner into their portal.
    const weak = await mkKey(["conversions:write"]);
    const denied = await call("/v1/sdk/referral-widget", { headers: weak, body: { programId, email: "vip@p.test" } });
    expect([denied.status, denied.json.error?.code]).toEqual([403, "insufficient_api_key_scope"]);
    expect(JSON.stringify(denied.json)).not.toContain("sso=");

    const reader = await mkKey(["affiliates:read"]);
    const ok = await call("/v1/sdk/referral-widget", { headers: reader, body: { programId, email: "vip@p.test" } });
    expect(ok.status).toBe(200);
    expect(ok.json.verified).toBe(true);
    const sso = new URL(ok.json.portalSsoUrl as string).searchParams.get("sso")!;
    expect(sso).toBeTruthy();
    // The mint is on the record.
    expect(sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'affiliate.sso_token_minted'").get()).toEqual({ n: 1 });

    // The session it opens can't touch payout details (the minted-session block list applies).
    const ex = await call("/portal/api/sso/exchange", { headers: { "Content-Type": "application/json" }, body: { ssoToken: sso } });
    expect(ex.status).toBe(200);
    const sess = { "Content-Type": "application/json", Authorization: `Bearer ${ex.json.token}` };
    const payout = await call("/portal/api/payout-settings", { method: "PUT", headers: sess, body: { payoutMethodType: "paypal", payoutDestination: "evil@attacker.test" } });
    expect([payout.status, payout.json.error?.code]).toEqual([403, "sso_session_forbidden"]);
    // ...while reading the portal still works.
    expect((await call("/portal/api/me", { headers: sess })).status).toBe(200);
  });

  it("#5 customerSignature is made with the program's identify secret (the old SIGNING_SECRET form only works on self-host)", async () => {
    const { call, signingSecret, mkProgram, mkPartner } = await harness();
    const { id: programId, pkLive } = await mkProgram("Signed");
    await mkPartner(programId, "vip");
    const PK = { "Content-Type": "application/json", Authorization: `Bearer ${pkLive}` };
    const rotated = await call(`/v1/programs/${programId}/identify-secret`, { body: {} });
    expect(rotated.status).toBe(201);
    const idSecret = rotated.json.data.secret as string;

    const wrong = await call("/v1/sdk/referral-widget", { headers: { ...PK, "X-OpenFiliate-Customer-Signature": await hmacSha256Hex("not-the-secret", "vip@p.test") }, body: { programId, email: "vip@p.test" } });
    expect([wrong.status, wrong.json.error?.code]).toEqual([401, "customer_signature_required"]);

    const good = await call("/v1/sdk/referral-widget", { headers: PK, body: { programId, email: "VIP@p.test", customerSignature: await hmacSha256Hex(idSecret, "vip@p.test") } });
    expect(good.status).toBe(200);
    expect(good.json.verified).toBe(true);
    const sso = new URL(good.json.portalSsoUrl as string).searchParams.get("sso")!;
    const claims = await verifyPayloadToken<{ mintedBy?: string }>(sso, signingSecret, { expectedScope: "portal_sso" });
    expect(claims?.mintedBy).toBe("api_key:referral_widget");

    // Self-host keeps the older form (the operator's own SIGNING_SECRET).
    const legacy = await call("/v1/sdk/referral-widget", { headers: { ...PK, "X-OpenFiliate-Customer-Signature": await hmacSha256Hex(signingSecret, "org_default:vip@p.test") }, body: { programId, email: "vip@p.test" } });
    expect(legacy.status).toBe(200);
  });

  it("#2 restricted sessions get masked payout destinations and no postback URL; team members can't list payout requests", async () => {
    const { call, sq, signingSecret, portalHeaders, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Leaks");
    const aff = await mkPartner(programId, "maya");
    const now = Date.now();
    sq.prepare(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, destination_summary, status, invoice_number, note, requested_at) VALUES ('prq_1', 'org_default', ?, ?, 'USD', 5000, 'ach', '021000021-123456789012', 'canceled', 'INV-1', 'my note', ?)",
    ).run(programId, aff, now);
    sq.prepare(
      "INSERT INTO partner_postbacks (affiliate_id, org_id, url_template, secret_enc, created_at, updated_at) VALUES (?, 'org_default', 'https://track.example.com/pb?k=SECRETKEY&c={conversion_id}', ?, ?, ?)",
    ).run(aff, await encryptAesGcm("pbsecret", signingSecret), now, now);

    const minted = await portalHeaders(aff, programId, { mintedBy: "api_key:key_1" });
    const exp = await call("/portal/api/account/export", { headers: minted });
    expect(exp.status).toBe(200);
    const body = JSON.stringify(exp.json);
    expect(body).not.toContain("123456789012");
    expect(body).not.toContain("SECRETKEY");
    expect(exp.json.postback.url).toBe("https://track.example.com/…");
    expect(exp.json.payoutRequests[0].destination_summary).toBe("0210••••9012");

    // The partner signed in themselves still sees their own postback URL (destination stays masked).
    const own = await call("/portal/api/account/export", { headers: await portalHeaders(aff, programId) });
    expect(own.json.postback.url).toContain("SECRETKEY");
    expect(JSON.stringify(own.json)).not.toContain("123456789012");

    const list = await call("/portal/api/payout-requests", { headers: await portalHeaders(aff, programId) });
    expect(list.status).toBe(200);
    expect(list.json.data[0].destination_summary).toBe("0210••••9012");
    const me = await call("/portal/api/me", { headers: await portalHeaders(aff, programId) });
    expect(JSON.stringify(me.json)).not.toContain("123456789012");

    sq.prepare("INSERT INTO partner_team_members (id, org_id, affiliate_id, email, status, invited_at, accepted_at) VALUES ('ptm_1', 'org_default', ?, 'helper@p.test', 'active', ?, ?)").run(aff, now, now);
    const member = await call("/portal/api/payout-requests", { headers: await portalHeaders(aff, programId, { teamMemberId: "ptm_1" }) });
    expect([member.status, member.json.error?.code]).toEqual([403, "team_member_forbidden"]);
  });

  it("#3 a sign-in user without a console member (refused Google attempt) doesn't lock first-owner setup", async () => {
    const { call, sq, signingSecret } = await harness({ noOwner: true });
    const now = Date.now();
    sq.prepare("INSERT INTO ba_user (id, name, email, email_verified, created_at, updated_at) VALUES ('bau_1', 'Stranger', 'stranger@gmail.test', 1, ?, ?)").run(now, now);
    const status = await call("/auth/status", { headers: {} });
    expect(status.json.setupRequired).toBe(true);
    const token = (await hmacSha256Hex(signingSecret, "openfiliate:first-owner-setup:v1")).slice(0, 32);
    const setup = await call("/auth/setup", {
      headers: { "Content-Type": "application/json", "X-OpenFiliate-Setup-Token": token },
      body: { email: "owner@shop.test", password: "OwnerPassword123!", fullName: "Owner" },
    });
    expect(setup.status).toBeLessThan(300);
    // Once an owner exists, setup is closed.
    const again = await call("/auth/setup", {
      headers: { "Content-Type": "application/json", "X-OpenFiliate-Setup-Token": token },
      body: { email: "other@shop.test", password: "OwnerPassword123!" },
    });
    expect([again.status, again.json.error?.code]).toEqual([409, "already_initialized"]);
  });

  it("#4 commission rates on coupons and campaigns need programs:write", async () => {
    const { call, mkProgram, mkPartner, mkKey } = await harness();
    const { id: programId } = await mkProgram("Rates");
    const aff = await mkPartner(programId, "maya");
    const couponsOnly = await mkKey(["coupons:write", "affiliates:read", "affiliates:write"]);
    const boosted = await call("/v1/coupons", { headers: couponsOnly, body: { programId, affiliateId: aff, code: "BOOST90", commissionOverrideBps: 9000 } });
    expect([boosted.status, boosted.json.error?.code]).toEqual([403, "forbidden_insufficient_role"]);
    const plain = await call("/v1/coupons", { headers: couponsOnly, body: { programId, affiliateId: aff, code: "PLAIN10" } });
    expect(plain.status).toBe(201);
    const cid = plain.json.data.id as string;
    const patched = await call(`/v1/coupons/${cid}`, { method: "PATCH", headers: couponsOnly, body: { commissionOverrideBps: 9000 } });
    expect([patched.status, patched.json.error?.code]).toEqual([403, "forbidden_insufficient_role"]);
    // Other edits (and sending the unchanged override) still work.
    expect((await call(`/v1/coupons/${cid}`, { method: "PATCH", headers: couponsOnly, body: { buyerDiscountLabel: "10% off", commissionOverrideBps: null } })).status).toBe(200);
    // The owner can set it.
    expect((await call(`/v1/coupons/${cid}`, { method: "PATCH", body: { commissionOverrideBps: 3000 } })).status).toBe(200);

    const bonus = await call(`/v1/programs/${programId}/campaigns`, { headers: couponsOnly, body: { title: "Spring", bonusRateBps: 5000 } });
    expect([bonus.status, bonus.json.error?.code]).toEqual([403, "forbidden_insufficient_role"]);
    expect((await call(`/v1/programs/${programId}/campaigns`, { headers: couponsOnly, body: { title: "Spring", bonusRateBps: 0 } })).status).toBe(201);
  });

  it("#6 rotation checks the replacement before retiring the old code; a rotated code stays retired", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Rotate");
    const maya = await mkPartner(programId, "maya");
    const a = await call("/v1/coupons", { body: { programId, affiliateId: maya, code: "MAYA10" } });
    expect((await call("/v1/coupons", { body: { programId, affiliateId: maya, code: "ZETA77" } })).status).toBe(201);
    const id = a.json.data.id as string;
    const statusOf = () => (sq.prepare("SELECT status FROM coupons WHERE id = ?").get(id) as { status: string }).status;

    const bad = await call(`/v1/coupons/${id}/rotate`, { body: { replacementCode: "x" } });
    expect([bad.status, bad.json.error?.code]).toEqual([400, "invalid_coupon_code"]);
    expect(statusOf()).toBe("active");
    const taken = await call(`/v1/coupons/${id}/rotate`, { body: { replacementCode: "zeta77" } });
    expect([taken.status, taken.json.error?.code]).toEqual([409, "coupon_code_taken"]);
    expect(statusOf()).toBe("active");

    const ok = await call(`/v1/coupons/${id}/rotate`, { body: { replacementCode: "MAYA30" } });
    expect(ok.status).toBe(200);
    expect(statusOf()).toBe("rotated_leaked");
    for (const status of ["paused", "expired", "active"]) {
      const flip = await call(`/v1/coupons/${id}`, { method: "PATCH", body: { status } });
      expect([flip.status, flip.json.error?.code]).toEqual([409, "coupon_rotated"]);
    }
    expect(statusOf()).toBe("rotated_leaked");
  });

  it("#7 MCP approve_affiliate_application never returns two-factor material", async () => {
    const { call, sq, owner, mkProgram } = await harness();
    const { id: programId } = await mkProgram("Mcp");
    const app = await call("/v1/affiliates", { body: { programId, email: "pend@p.test", displayName: "Pend", referralHandle: "pend" } });
    expect(app.status).toBe(201);
    const id = app.json.data.id as string;
    sq.prepare("UPDATE affiliates SET status = 'pending', totp_secret_enc = 'enc_secret', totp_recovery_json = '[\"h1\"]', totp_enabled_at = 1 WHERE id = ?").run(id);
    const res = await call("/v1/mcp", {
      headers: { ...owner, Accept: "application/json, text/event-stream" },
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "approve_affiliate_application", arguments: { affiliateId: id } } },
    });
    expect(res.status).toBe(200);
    const text = JSON.stringify(res.json);
    expect(text).toContain(id);
    expect(text).not.toContain("enc_secret");
    expect(text).not.toContain("totp_recovery_json");
    expect(text).toContain("has_2fa");
  });

  it("#8 a webhook source's mode is fixed after creation", async () => {
    const { call, mkProgram } = await harness();
    const { id: programId } = await mkProgram("Hooks");
    const src = await call("/v1/webhook-sources", { body: { programId, preset: "other", envMode: "test" } });
    expect(src.status).toBe(201);
    const flip = await call(`/v1/webhook-sources/${src.json.data.id}`, { method: "PATCH", body: { envMode: "live" } });
    expect([flip.status, flip.json.error?.code]).toEqual([409, "env_mode_locked"]);
    const same = await call(`/v1/webhook-sources/${src.json.data.id}`, { method: "PATCH", body: { envMode: "test", name: "Paddle sandbox" } });
    expect(same.status).toBe(200);
    expect(same.json.data.envMode).toBe("test");
  });

  it("#10 retainers: a retainer canceled mid-run is not paid; a partner who left the program stops getting paid", async () => {
    const { sq, env, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Retain");
    const maya = await mkPartner(programId, "maya");
    const leo = await mkPartner(programId, "leo");
    const now = Date.now();
    const ins = sq.prepare(
      `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
       VALUES (?, 'org_default', ?, ?, 1000, 'USD', 1, 3, 0, ?, 'active', 'Monthly', NULL, ?)`,
    );
    ins.run("rt_a", programId, maya, now - 3000, now);
    ins.run("rt_b", programId, maya, now - 2000, now);
    ins.run("rt_c", programId, leo, now - 1000, now);
    sq.prepare("UPDATE affiliates SET left_program_at = ? WHERE id = ?").run(now - 5000, leo);

    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { runRetainerPayments } = await import("../packages/api-engine/src/retainer-routes.js");
    const granted: string[] = [];
    vi.spyOn(OpenFiliateService.prototype, "grantManualCommission").mockImplementation((async (_db: unknown, _ctx: unknown, input: { idempotencyKey?: string }) => {
      granted.push(String(input.idempotencyKey));
      // The brand cancels rt_b while the run is paying rt_a.
      if (granted.length === 1) sq.prepare("UPDATE partner_retainers SET status = 'canceled' WHERE id = 'rt_b' AND status = 'active'").run();
      return {};
    }) as never);
    const svc = new OpenFiliateService(env as never, {} as never);
    const out = await runRetainerPayments(env.DB, svc, now);
    expect(granted).toEqual(["retainer:rt_a:1"]);
    expect(out.paid).toBe(1);
    const row = (id: string) => sq.prepare("SELECT status, payments_made FROM partner_retainers WHERE id = ?").get(id);
    expect(row("rt_a")).toEqual({ status: "active", payments_made: 1 });
    expect(row("rt_b")).toEqual({ status: "canceled", payments_made: 0 });
    expect(row("rt_c")).toEqual({ status: "ended", payments_made: 0 });
  });

  it("#11 a join only links a recruiter in the same mode; usdcNetwork must be a supported network", async () => {
    const { call, sq, mkProgram, mkPartner } = await harness();
    const { id: programId } = await mkProgram("Mlm");
    sq.prepare("UPDATE programs SET mlm_enabled = 1 WHERE id = ?").run(programId);
    const sandboxRec = await mkPartner(programId, "sandboxrec");
    sq.prepare("UPDATE affiliates SET env_mode = 'test' WHERE id = ?").run(sandboxRec);
    const liveRec = await mkPartner(programId, "liverec");
    const join = async (email: string, recruiterHandle: string) => {
      const r = await call("/portal/api/join", {
        headers: { "Content-Type": "application/json" },
        body: { programId, email, password: "CreatorPassword123!", displayName: email.split("@")[0], recruiterHandle },
      });
      expect(r.status).toBeLessThan(300);
      return (sq.prepare("SELECT parent_affiliate_id FROM affiliates WHERE LOWER(email) = ?").get(email) as { parent_affiliate_id: string | null }).parent_affiliate_id;
    };
    expect(await join("kid1@creator.test", "sandboxrec")).toBeNull();
    expect(await join("kid2@creator.test", "liverec")).toBe(liveRec);

    const badNet = await call(`/v1/programs/${programId}/payout-config`, { method: "PUT", body: { usdcNetwork: "dogecoin" } });
    expect(badNet.status).toBe(400);
    expect(JSON.stringify(badNet.json)).toContain("usdcNetwork");
    expect((await call(`/v1/programs/${programId}/payout-config`, { method: "PUT", body: { usdcNetwork: "polygon" } })).status).toBe(200);
  });
});
