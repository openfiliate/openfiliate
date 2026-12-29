/**
 * Security fixes that shipped ahead of the wider review:
 *  - brand-written texts on the app download page can't run script (escaped, and a strict CSP);
 *  - an import can't point at, read or delete another workspace's stored files;
 *  - a key limited to one program, or a test key, can't take over a live billing connector;
 *  - a ledger snapshot can't name another workspace's partner.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(public ctx: unknown, public env: unknown) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { jsonForInlineScript, signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema, importOrgDataBundle } from "../packages/db/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const SECRET = "security_hotfix_secret_32_bytes_long!";
const HOST = "https://aff.hotfix.test";

describe("pages, files and connectors", () => {
  const realFetch = globalThis.fetch;
  const files = new Map<string, string>();
  let sq: import("node:sqlite").DatabaseSync;
  let db: D1Database;
  let owner: Headers;
  let program = "";
  let program2 = "";
  let raw: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  const call = async (path: string, init?: Parameters<typeof raw>[1]) => {
    const res = await raw(path, init);
    return { status: res.status, json: (await res.json().catch(() => ({}))) as J };
  };

  beforeAll(async () => {
    const selfHost = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    db = mem.db;
    await applyDataPlaneSchema(db);
    const env = {
      DB: db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never)),
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: doNamespace(() => new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never)),
      ASSETS_R2: {
        get: async (k: string) => (files.has(k) ? { body: files.get(k), httpMetadata: { contentType: "text/csv" } } : null),
        delete: async (k: string) => void files.delete(k),
        put: async (k: string) => void files.set(k, "uploaded"),
      },
      SIGNING_SECRET: SECRET,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    raw = async (path, init = {}) =>
      selfHost.default.fetch(
        new Request(`${HOST}${path}`, {
          method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
          headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.8", ...(init.headers ?? {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_h', 'org_default', 'o@hot.test', 'h', 'O', 'owner', 1, ?)").run(now);
    owner = json(await signPayloadToken({ sub: "adm_h", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 }, SECRET));
    const mk = async (name: string) => (await call("/v1/programs", { headers: owner, body: { name, primaryLandingUrl: "https://shop.hot.test" } })).json.data.id as string;
    program = await mk("Main");
    program2 = await mk("Second");
  }, 60_000);
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it("a value can't end the script element it is written into, and still reads the same", () => {
    const nasty = "</script><script src=//evil.example>\u2028&<!--";
    const out = jsonForInlineScript(nasty);
    expect(out).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(out)).toBe(nasty);
  });

  it("brand texts on the app download page never run as script", async () => {
    const aff = (await call("/v1/affiliates", { headers: owner, body: { programId: program, email: "a@hot.test", displayName: "Ann", referralHandle: "ann", status: "active" } })).json.data.id;
    const evil = "</script><script>alert(1)</script>";
    const put = await call(`/v1/programs/${program}/i18n`, { method: "PUT", headers: owner, body: { i18nOverrides: { "bridge.copied": evil, "bridge.copiedOpeningStore": evil, "bridge.invitedYou": evil } } });
    expect(put.status).toBe(200);
    const link = await call("/v1/links", { headers: owner, body: { programId: program, affiliateId: aff, destinationUrl: "https://shop.hot.test/a", shortSlug: "app-page", linkMode: "web_to_app_bridge" } });
    expect(link.status).toBe(201);
    const res = await raw("/r/app-page", { headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/605.1.15" } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).not.toContain("<script>alert(1)");
    expect(html.match(/<script/g)).toHaveLength(1);
    const nonce = html.match(/<script nonce="([a-f0-9]{32})">/)?.[1];
    expect(nonce).toBeTruthy();
    const csp = res.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain(`script-src 'nonce-${nonce}'`);
    expect(csp).toContain("default-src 'none'");
  });

  it("an import keeps only the workspace's own file keys", async () => {
    const now = Date.now();
    const asset = (id: string, key: string) => ({ id, program_id: program, asset_type: "banner_image", visibility: "public", allowed_group_ids_json: "[]", title: id, r2_object_key: key, created_at: now });
    await importOrgDataBundle(db, "org_default", {
      creative_assets: [
        asset("ast_steal", "exports/payouts/pbt_victim.csv"),
        asset("ast_other", "creatives/org_victim/ast_1_logo.png"),
        asset("ast_own", "creatives/org_default/ast_own_logo.png"),
      ],
      payout_batches: [
        { id: "pbt_mine", program_id: program, env_mode: "live", currency: "USD", execution_mode: "manual_export", status: "completed", affiliate_count: 0, total_amount_minor: 0, export_csv_r2_key: "exports/payouts/pbt_victim.csv", created_at: now },
      ],
    });
    const keys = Object.fromEntries((sq.prepare("SELECT id, r2_object_key AS k FROM creative_assets").all() as J[]).map((r) => [r.id, r.k]));
    expect(keys).toEqual({ ast_steal: null, ast_other: null, ast_own: "creatives/org_default/ast_own_logo.png" });
    expect(sq.prepare("SELECT export_csv_r2_key AS k FROM payout_batches WHERE id = 'pbt_mine'").get()).toEqual({ k: null });
  });

  it("a stored key outside the workspace's folder is neither served nor deleted", async () => {
    files.set("exports/payouts/pbt_victim.csv", "email,amount");
    files.set("creatives/org_default/ast_own_logo.png", "logo");
    sq.prepare("UPDATE creative_assets SET r2_object_key = 'exports/payouts/pbt_victim.csv' WHERE id = 'ast_steal'").run();
    expect((await raw("/v1/creatives/ast_steal/file", { headers: owner })).status).toBe(404);
    expect((await raw("/portal/api/creatives/ast_steal/file")).status).toBe(404);
    await call("/v1/creatives/ast_steal", { method: "DELETE", headers: owner });
    expect(files.has("exports/payouts/pbt_victim.csv")).toBe(true);
    expect((await raw("/v1/creatives/ast_own/file", { headers: owner })).status).toBe(200);
    await call("/v1/creatives/ast_own", { method: "DELETE", headers: owner });
    expect(files.has("creatives/org_default/ast_own_logo.png")).toBe(false);
  });

  it("a key limited to one program can't save another program's connector by naming its own in the address", async () => {
    const key = (await call("/v1/api-keys", { headers: owner, body: { keyType: "secret", envMode: "live", programId: program, scopes: ["developers:write"] } })).json.key;
    const body = (programId: string) => ({ programId, provider: "revenuecat", webhookSecret: "chosen_secret_value" });
    for (const path of ["/v1/connectors", `/v1/connectors?programId=${program}`]) {
      const r = await call(path, { headers: json(key), body: body(program2) });
      expect([r.status, r.json.error?.code]).toEqual([403, "forbidden_program_scope"]);
    }
    expect(sq.prepare("SELECT COUNT(*) AS n FROM billing_connectors WHERE program_id = ?").get(program2)).toEqual({ n: 0 });
    expect((await call("/v1/connectors", { headers: json(key), body: body(program) })).status).toBeLessThan(300);
  });

  it("a test key manages only connectors saved for test data", async () => {
    const test = json((await call("/v1/api-keys", { headers: owner, body: { keyType: "secret", envMode: "test", scopes: ["developers:write"] } })).json.key);
    const live = (await call("/v1/connectors", { headers: owner, body: { programId: program2, provider: "revenuecat", webhookSecret: "real_secret_value" } })).json.data.id;
    const saved = () => sq.prepare("SELECT credentials_enc AS c FROM billing_connectors WHERE id = ?").get(live);
    const before = saved();
    const refused = async (path: string, init: J) => {
      const r = await call(path, { headers: test, ...init });
      expect([r.status, r.json.error?.code]).toEqual([403, "env_mode_mismatch"]);
    };
    await refused("/v1/connectors", { body: { programId: program2, provider: "revenuecat", webhookSecret: "chosen_secret_value" } });
    await refused("/v1/connectors", { body: { programId: program2, provider: "revenuecat", webhookSecret: "chosen_secret_value", config: { envMode: "test" } } });
    await refused(`/v1/connectors/${live}`, { method: "DELETE" });
    expect(before).toBeTruthy();
    expect(saved()).toEqual(before);
    const own = await call("/v1/connectors", { headers: test, body: { programId: program2, provider: "polar", webhookSecret: "polar_secret_value", config: { envMode: "test" } } });
    expect(own.status).toBeLessThan(300);
    expect((await call(`/v1/connectors/${own.json.data.id}`, { method: "DELETE", headers: test })).status).toBe(200);
  });

  it("a ledger snapshot naming another workspace's partner changes nothing", async () => {
    const now = Date.now();
    sq.prepare("INSERT INTO programs (id, org_id, slug, name, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prg_victim', 'org_victim', 'victim', 'V', 'active', 'USD', 'https://v.test', ?, ?)").run(now, now);
    sq.prepare("INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, created_at) VALUES ('aff_victim', 'org_victim', 'prg_victim', 'live', 'v@v.test', 'v@v.test', 'V', 'victim', 'active', ?)").run(now);
    sq.prepare("INSERT INTO affiliate_balances_projection (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at) VALUES ('org_victim', 'prg_victim', 'live', 'aff_victim', 'USD', 0, 700, 0, 0, 1, ?)").run(now);
    const ledger = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
    const lines = [
      { account_code: "EXPENSE:COMMISSION", debit_minor: 900, credit_minor: 0 },
      { account_code: "AFF_PAYABLE:aff_victim", debit_minor: 0, credit_minor: 900 },
    ];
    await expect(
      ledger.hydrateFromExport("org_default", program, {
        accounts: [
          { account_code: "EXPENSE:COMMISSION", account_type: "expense", currency: "USD", balance_minor: 900, updated_seq: 1 },
          { account_code: "AFF_PAYABLE:aff_victim", account_type: "liability", currency: "USD", balance_minor: 900, updated_seq: 1 },
        ],
        transactions: [{ seq: 1, tx_id: "jtx_1", idempotency_key: "k1", tx_type: "commission_approved", currency: "USD", reference_type: "commission", reference_id: "com_1", memo: null, created_at: now }],
        postings: lines.map((l) => ({ tx_seq: 1, ...l })),
        lifetimePaid: [],
      }),
    ).rejects.toThrow(/another workspace/);
    expect(sq.prepare("SELECT org_id, payable_minor FROM affiliate_balances_projection WHERE affiliate_id = 'aff_victim'").get()).toEqual({ org_id: "org_victim", payable_minor: 700 });
  });
});
