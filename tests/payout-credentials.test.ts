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

import { encryptAesGcm, hmacSha256Hex, signPayloadToken, summarizePayoutDestination } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema, exportOrgDataBundle } from "../packages/db/src/index.js";
import { maskPayoutDestination } from "../packages/api-engine/src/routes.js";
import { classifyStripeKey, resolveRequiredPermission } from "../packages/api-engine/src/extended-routes.js";

// Payout credentials and destinations (security audit follow-up): each test shows the attack or leak
// no longer works and the legitimate path still does.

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
      setAlarm: async () => {},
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

const SIGNING_SECRET = "payout_credentials_test_secret_32_bytes!!";

async function setup(opts: { env?: Record<string, unknown> } = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledger = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledger),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET,
    ...opts.env,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (p: string, init: RequestInit = {}, origin = "https://aff.acme.io") =>
    selfHostMod.default.fetch(new Request(`${origin}${p}`, init), env as never, execCtx);
  const now = Date.now();
  const mkAdmin = async (id: string, role: string) => {
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'Admin', ?, 1, ?)",
    ).run(id, `${id}@acme.io`, role, now);
    const jwt = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING_SECRET);
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const send = async (method: string, p: string, body: unknown, headers: Record<string, string>, origin?: string) => {
    const res = await call(p, { method, headers, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }, origin);
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {}
    return { status: res.status, json, text };
  };
  const H = await mkAdmin("adm_owner", "owner");
  const prog = await send(
    "POST",
    "/v1/programs",
    { name: "Acme Partners", slug: "acme-partners", currency: "USD", primaryLandingUrl: "https://acme.io/pricing", defaultRateBps: 2000, holdWindowDays: 0, minPayoutMinor: 1000 },
    H,
  );
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const mkAff = async (handle: string, extra: Record<string, unknown> = {}) => {
    const r = await send("POST", "/v1/affiliates", { programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status: "active", ...extra }, H);
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const portal = async (affId: string) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000 }, SIGNING_SECRET)}`,
  });
  let orderSeq = 0;
  const order = async (handle: string, amountMinor = 10_000) => {
    const r = await send(
      "POST",
      "/v1/conversions",
      { programId, externalOrderId: `ord_${++orderSeq}`, customerExternalId: `cus_${orderSeq}`, amountMinor, currency: "USD", eventKind: "one_time", referralHandle: handle },
      H,
    );
    expect(r.status).toBeLessThan(300);
  };
  const mature = () => send("POST", `/v1/programs/${programId}/mature`, { asOfMs: Date.now() + 90 * 86_400_000 }, H);
  const saveConfig = (cfg: Record<string, unknown>, headers = H) =>
    send("PUT", `/v1/programs/${programId}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 1000, ...cfg }, headers);
  const row = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).get(...(args as never[])) as T;
  const rows = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).all(...(args as never[])) as T[];
  return { db, sq, env, send, mkAdmin, H, programId, mkAff, portal, order, mature, saveConfig, row, rows };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("payout destinations are stored and shown masked", () => {
  it("summaries are masked, labelled by rail, and safe to apply twice", () => {
    expect(summarizePayoutDestination("paypal", "jane.doe@gmail.com")).toBe("PayPal j•••@gmail.com");
    expect(summarizePayoutDestination("ach", "ach:021000021:123456789")).toBe("Bank •••• 6789");
    expect(summarizePayoutDestination("crypto_usdc", "usdc:base:0x1234567890abcdef1234567890abcdef1234ab34")).toBe("USDC 0x12…ab34 (base)");
    const once = summarizePayoutDestination("paypal", "jane.doe@gmail.com");
    expect(summarizePayoutDestination("paypal", once)).toBe(once);
    expect(maskPayoutDestination(once)).toBe(once);
  });

  it("a withdrawal request stores only a masked destination; viewers, exports and the partner never see the full one", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.saveConfig({});
    const P = await t.portal(maya);
    expect((await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "paypal", payoutDestination: "maya.secret@pay.test" }, P)).status).toBeLessThan(300);
    const req = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, P);
    expect(req.status).toBe(201);

    const stored = t.row<{ destination_summary: string }>("SELECT destination_summary FROM payout_requests WHERE affiliate_id = ?", maya);
    expect(stored.destination_summary).toBe("PayPal m•••@pay.test");
    expect(JSON.stringify(t.rows("SELECT * FROM payout_requests"))).not.toContain("maya.secret");

    const viewer = await t.mkAdmin("adm_viewer", "viewer");
    const list = await t.send("GET", `/v1/programs/${t.programId}/payout-requests`, undefined, viewer);
    expect(list.status).toBe(200);
    expect(list.json.data[0].destination_summary).toBe("PayPal m•••@pay.test");
    expect(list.text).not.toContain("maya.secret");

    const bundle = await exportOrgDataBundle(t.db, "org_default");
    expect(JSON.stringify((bundle as J).payout_requests ?? bundle)).not.toContain("maya.secret");

    const mine = await t.send("GET", "/portal/api/payout-requests", undefined, P);
    expect(mine.text).not.toContain("maya.secret");
  });

  it("the one-time migration masks legacy plain-text rows in place and leaves masked rows alone", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const insert = (id: string, rail: string, dest: string) =>
      t.sq
        .prepare(
          "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, destination_summary, status, invoice_number, requested_at) VALUES (?, 'org_default', ?, ?, 'USD', 1000, ?, ?, 'settled', ?, ?)",
        )
        .run(id, t.programId, maya, rail, dest, `INV-${id}`, Date.now());
    insert("prq_a", "paypal", "maya.legacy@pay.test");
    insert("prq_b", "ach", "021000021:987654321");
    insert("prq_c", "crypto_usdc", "base:0x1234567890abcdef1234567890abcdef12345678");
    insert("prq_d", "paypal", "PayPal m•••@pay.test");
    t.sq.exec(readFileSync(path.resolve(__dirname, "../packages/db/migrations/0016_mask_payout_request_destinations.sql"), "utf8"));
    const after = Object.fromEntries(t.rows<{ id: string; destination_summary: string }>("SELECT id, destination_summary FROM payout_requests").map((r) => [r.id, r.destination_summary]));
    expect(after).toEqual({
      prq_a: "PayPal m•••@pay.test",
      prq_b: "Bank •••• 4321",
      prq_c: "USDC …5678",
      prq_d: "PayPal m•••@pay.test",
    });
  });

  it("changing payout details is audited with the partner as actor and masked old → new values", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const P = await t.portal(maya);
    await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "paypal", payoutDestination: "first.one@pay.test" }, P);
    await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "paypal", payoutDestination: "second.one@pay.test" }, P);
    const audits = t.rows<{ actor_type: string; actor_id: string; diff_json: string }>(
      "SELECT actor_type, actor_id, diff_json FROM audit_logs WHERE action = 'affiliate.payout_details_changed' ORDER BY created_at",
    );
    expect(audits).toHaveLength(2);
    expect(audits[1]!.actor_type).toBe("affiliate");
    expect(audits[1]!.actor_id).toBe(maya);
    const diff = JSON.parse(audits[1]!.diff_json);
    expect(diff.destination).toEqual({ from: "PayPal f•••@pay.test", to: "PayPal s•••@pay.test" });
    expect(audits[1]!.diff_json).not.toContain("second.one");
  });
});

describe("own-Stripe payouts need a restricted key", () => {
  it("refuses new full secret keys with a clear message, accepts restricted keys", async () => {
    expect(classifyStripeKey("rk_live_abc123")).toBe("restricted");
    expect(classifyStripeKey("sk_live_abc123")).toBe("secret");
    const t = await setup();
    const full = await t.saveConfig({ stripeSecretKey: "sk_live_fullpowerkey123" });
    expect(full.status).toBe(400);
    expect(full.json.error.code).toBe("stripe_restricted_key_required");
    expect(full.json.error.message).toContain("rk_live_");
    expect(full.json.error.message).toContain("docs/payouts#own-stripe-key");
    expect(t.row<J>("SELECT stripe_secret_key_enc FROM payout_rail_configs WHERE program_id = ?", t.programId)?.stripe_secret_key_enc ?? null).toBeNull();

    const typedTest = await t.send("POST", `/v1/programs/${t.programId}/payout-config/test-provider`, { provider: "stripe_connect", stripeSecretKey: "sk_test_x123" }, t.H);
    expect([typedTest.status, typedTest.json.code]).toEqual([400, "stripe_restricted_key_required"]);

    const ok = await t.saveConfig({ stripeSecretKey: "rk_test_restricted123" });
    expect(ok.status).toBe(200);
    const cfg = await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H);
    expect(cfg.json.data.stripe_key_kind).toBe("restricted");
    expect(cfg.json.data.stripe_key_warning).toBeUndefined();
    expect(cfg.text).not.toContain("rk_test_restricted123");
  });

  it("a full key saved before keeps working but the settings warn about it", async () => {
    const t = await setup();
    await t.saveConfig({});
    t.sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = ?").run(await encryptAesGcm("sk_live_legacyfullkey", SIGNING_SECRET), t.programId);
    const cfg = await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H);
    expect(cfg.json.data.has_stripe_key).toBe(1);
    expect(cfg.json.data.stripe_key_kind).toBe("secret");
    expect(cfg.json.data.stripe_key_warning).toContain("restricted key");
    expect(cfg.text).not.toContain("sk_live_legacyfullkey");
    // Saving other settings doesn't touch (or refuse) the saved key.
    expect((await t.saveConfig({ scheduleFrequency: "weekly" })).status).toBe(200);
    expect(t.row<J>("SELECT stripe_secret_key_enc FROM payout_rail_configs WHERE program_id = ?", t.programId).stripe_secret_key_enc).not.toBeNull();
  });
});

describe("saved payout credentials can be removed and replaced, with a real audit actor", () => {
  it("DELETE removes one provider's keys and its webhook secret; others stay; viewers can't", async () => {
    const t = await setup();
    expect((await t.saveConfig({ stripeSecretKey: "rk_live_first111", stripeWebhookSecret: "whsec_one", paypalClientId: "pp_id", paypalClientSecret: "pp_secret" })).status).toBe(200);
    // Replace: saving a new key overwrites the old one and is audited as "replaced".
    expect((await t.saveConfig({ stripeSecretKey: "rk_live_second222" })).status).toBe(200);
    const audits = t.rows<{ actor_id: string; diff_json: string }>("SELECT actor_id, diff_json FROM audit_logs WHERE action = 'payout_config.updated' ORDER BY created_at");
    expect(audits.at(-1)!.actor_id).toBe("adm_owner");
    expect(JSON.parse(audits.at(-1)!.diff_json).credentials).toEqual({ stripe: "replaced" });
    expect(audits.map((a) => a.diff_json).join("")).not.toContain("rk_live_");

    const viewer = await t.mkAdmin("adm_viewer", "viewer");
    expect((await t.send("DELETE", `/v1/programs/${t.programId}/payout-config/credentials/stripe`, undefined, viewer)).status).toBe(403);
    expect((await t.send("DELETE", `/v1/programs/${t.programId}/payout-config/credentials/bogus`, undefined, t.H)).status).toBe(400);

    const del = await t.send("DELETE", `/v1/programs/${t.programId}/payout-config/credentials/stripe`, undefined, t.H);
    expect(del.status).toBe(200);
    expect(del.json).toMatchObject({ ok: true, provider: "stripe", removed: true });
    const cfgRow = t.row<J>("SELECT stripe_secret_key_enc, paypal_client_secret_enc FROM payout_rail_configs WHERE program_id = ?", t.programId);
    expect(cfgRow.stripe_secret_key_enc).toBeNull();
    expect(cfgRow.paypal_client_secret_enc).not.toBeNull();
    expect(t.row<J>("SELECT stripe_webhook_secret_enc FROM payout_provider_webhooks WHERE program_id = ?", t.programId).stripe_webhook_secret_enc).toBeNull();
    const removedAudit = t.row<J>("SELECT actor_type, actor_id FROM audit_logs WHERE action = 'payout_config.credentials_removed'");
    expect(removedAudit).toMatchObject({ actor_type: "merchant_user", actor_id: "adm_owner" });
    const cfg = await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H);
    expect(cfg.json.data.has_stripe_key).toBe(0);
    expect(cfg.json.data.has_paypal_secret).toBe(1);
  });

  it("the payout-rails/test-provider alias needs payouts:execute like the main route", () => {
    expect(resolveRequiredPermission("POST", "/v1/programs/prg_1/payout-rails/test-provider")).toBe("payouts:execute");
    expect(resolveRequiredPermission("POST", "/v1/programs/prg_1/payout-config/test-provider")).toBe("payouts:execute");
    expect(resolveRequiredPermission("DELETE", "/v1/programs/prg_1/payout-config/credentials/stripe")).toBe("payouts:execute");
  });
});

describe("USDC webhooks are never verified with the USDC API key", () => {
  const LOCAL = "http://localhost";
  it("the API key as bearer or HMAC key is refused; a separate generated secret (HMAC) or Circle's signature works", async () => {
    const t = await setup();
    const saved = await t.saveConfig({ usdcApiKey: "usdc_api_key_live_123", generateUsdcWebhookSecret: true });
    expect(saved.status).toBe(200);
    const whSecret = saved.json.usdcWebhookSecret as string;
    expect(whSecret).toMatch(/^whsec_usdc_[0-9a-f]{64}$/);
    expect(t.row<J>("SELECT usdc_webhook_secret_enc FROM payout_provider_webhooks WHERE program_id = ?", t.programId).usdc_webhook_secret_enc).not.toContain(whSecret);
    const token = (await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H)).json.data.webhook_token as string;
    const body = JSON.stringify({ id: "evt_usdc_1", type: "transfers", status: "pending" });
    const post = (headers: Record<string, string>, provider = "usdc", b = body) =>
      t.send("POST", `/v1/webhooks/payouts/${provider}/${token}`, b, { "Content-Type": "application/json", ...headers }, LOCAL);

    expect((await post({ Authorization: "Bearer usdc_api_key_live_123" })).status).toBe(401);
    expect((await post({ "X-Signature": await hmacSha256Hex("usdc_api_key_live_123", body) })).status).toBe(401);
    expect((await post({ Authorization: `Bearer ${whSecret}` })).status).toBe(401);
    // Unknown provider names no longer fall into the USDC branch.
    expect((await post({ "X-Signature": await hmacSha256Hex(whSecret, body) }, "generic")).status).toBe(404);
    expect((await post({ "X-Signature": await hmacSha256Hex(whSecret, body) })).status).toBe(200);

    // Circle's own ECDSA signature, checked with the public key fetched from Circle.
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
    const pubB64 = btoa(String.fromCharCode(...spki));
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(`${url} ${(init?.headers as Record<string, string>)?.Authorization ?? ""}`);
      if (url.startsWith("https://api.circle.com/v2/notifications/publicKey/")) return Response.json({ data: { publicKey: pubB64 } });
      return new Response("{}", { status: 404 });
    });
    const circleBody = JSON.stringify({ id: "evt_circle_1", type: "transfers", status: "pending" });
    const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(circleBody)));
    const sigB64 = btoa(String.fromCharCode(...sig));
    const keyId = "a1b2c3d4-0000-4000-8000-000000000001";
    expect((await post({ "X-Circle-Signature": sigB64, "X-Circle-Key-Id": keyId }, "usdc", circleBody)).status).toBe(200);
    expect(seen[0]).toContain("Bearer usdc_api_key_live_123");
    const forged = JSON.stringify({ id: "evt_circle_2", type: "transfers", status: "complete" });
    expect((await post({ "X-Circle-Signature": sigB64, "X-Circle-Key-Id": keyId }, "usdc", forged)).status).toBe(401);
  });
});

describe("fail closed when saved secrets can't be decrypted", () => {
  it("a billing connector whose credentials don't decrypt rejects webhooks instead of using the ciphertext as the key", async () => {
    const t = await setup();
    const cipher = "v1.000102030405060708090a0b.deadbeefdeadbeefdeadbeefdeadbeef";
    t.sq
      .prepare("INSERT INTO billing_connectors (id, org_id, program_id, provider, inbound_webhook_token, credentials_enc, status, created_at) VALUES ('bc_1', 'org_default', ?, 'custom', 'tok_bc_1', ?, 'active', ?)")
      .run(t.programId, cipher, Date.now());
    const body = JSON.stringify({ id: "evt_1", type: "sale" });
    const res = await t.send("POST", "/v1/ingest/custom/tok_bc_1", body, {
      "Content-Type": "application/json",
      "X-Signature": await hmacSha256Hex(cipher, body),
    });
    expect(res.status).toBe(401);
    expect(res.json.error.code).toBe("connector_credentials_unreadable");
  });
});

describe("test-mode partners never onboard on a live Stripe key", () => {
  it("uses the sandbox with only a live key saved, and the program's test key when it has one", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(`${url} ${(init?.headers as Record<string, string>)?.Authorization ?? ""}`);
      if (url.endsWith("/v1/accounts")) return Response.json({ id: "acct_test_1" });
      if (url.endsWith("/v1/account_links")) return Response.json({ url: "https://connect.stripe.com/setup/acct_test_1" });
      return Response.json({ id: "acct_test_1", payouts_enabled: false });
    });
    const t = await setup({ env: { STRIPE_PLATFORM_KEY: "sk_live_platformkey" } });
    expect((await t.saveConfig({ stripeSecretKey: "rk_live_programlive" })).status).toBe(200);
    const testAff = await t.mkAff("tessa");
    t.sq.prepare("UPDATE affiliates SET env_mode = 'test', email_verified_at = ? WHERE id = ?").run(Date.now(), testAff);
    const P = await t.portal(testAff);
    const sandbox = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "US" }, P);
    expect(sandbox.status).toBe(201);
    expect(sandbox.json.mode).toBe("instant_sandbox");
    expect(calls.filter((c) => c.includes("api.stripe.com"))).toEqual([]);

    // A test-mode key saved for the program is used for test partners.
    expect((await t.saveConfig({ stripeSecretKey: "rk_test_programtest" })).status).toBe(200);
    const other = await t.mkAff("theo");
    t.sq.prepare("UPDATE affiliates SET env_mode = 'test', email_verified_at = ? WHERE id = ?").run(Date.now(), other);
    const real = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "US" }, await t.portal(other));
    expect(real.status).toBe(201);
    const stripeCalls = calls.filter((c) => c.includes("api.stripe.com"));
    expect(stripeCalls.length).toBeGreaterThan(0);
    expect(stripeCalls.every((c) => c.endsWith("Bearer rk_test_programtest"))).toBe(true);
  });
});
