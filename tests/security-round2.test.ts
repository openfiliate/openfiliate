/**
 * Security review, round 2 (engine):
 *  - "Release holds early" (a future `asOfMs`) can't shorten the 24-hour wait after a payout change.
 *  - A code reservation made with the public key never uses up a limited code for good.
 *  - A test key reads and changes test data only: links, tax records, payout settings, lists.
 *  - An expired or used-up code lends no SafeLink copies.
 *  - A click from one program can't credit its partner in another.
 *  - A read-only secret key can't add partners through the referral widget.
 *  - Stripe events from a connected account, or about another transfer, never settle or return a payout.
 *  - A new USDC gateway address needs the gateway key entered again.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(public ctx: unknown, public env: unknown) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { verifyAndParsePayoutWebhook } from "../packages/integrations/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const SECRET = "security_round2_secret_32_bytes_long!!";
const HOST = "https://aff.sec2.test";
const DAY = 86_400_000;

describe("security round 2", () => {
  const realFetch = globalThis.fetch;
  let sq: import("node:sqlite").DatabaseSync;
  let owner: Headers;
  let program = "";
  let program2 = "";
  let pk = "";
  let testKey: Headers;
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<{ status: number; json: J }>;

  const key = async (body: J) => (await call("/v1/api-keys", { headers: owner, body })).json.key as string;
  const partner = async (handle: string, prg = program) => {
    const r = await call("/v1/affiliates", { headers: owner, body: { programId: prg, email: `${handle}@sec2.test`, displayName: handle, referralHandle: handle, status: "active" } });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };

  beforeAll(async () => {
    const selfHost = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    const env = {
      DB: mem.db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)),
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: doNamespace(() => new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never)),
      SIGNING_SECRET: SECRET,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    call = async (path, init = {}) => {
      const res = await selfHost.default.fetch(
        new Request(`${HOST}${path}`, {
          method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
          headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.8", ...(init.headers ?? {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
      return { status: res.status, json: (await res.json().catch(() => ({}))) as J };
    };
    const now = Date.now();
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_s2', 'org_default', 'o@sec2.test', 'h', 'O', 'owner', 1, ?)").run(now);
    owner = json(await signPayloadToken({ sub: "adm_s2", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 }, SECRET));
    const mk = async (name: string) => (await call("/v1/programs", { headers: owner, body: { name, primaryLandingUrl: "https://shop.sec2.test", minPayoutMinor: 100, holdWindowDays: 30 } })).json.data.id as string;
    program = await mk("Main");
    program2 = await mk("Second");
    pk = await key({ keyType: "publishable", envMode: "live", programId: program });
    testKey = json(await key({ keyType: "secret", envMode: "test" }));
  }, 60_000);
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it("releasing holds with a future date keeps real timestamps and the 24-hour payout wait", async () => {
    const aff = await partner("holdy");
    await call("/v1/conversions", { headers: owner, body: { programId: program, externalOrderId: "o-hold", customerExternalId: "c-hold", grossAmountMinor: 100_000, currency: "USD", referralHandle: "holdy", eventKind: "one_time" } });
    sq.prepare("UPDATE affiliates SET payout_method_type = 'paypal', payout_details_encrypted = 'x', payout_updated_at = ? WHERE id = ?").run(Date.now(), aff);
    expect((await call(`/v1/programs/${program}/mature`, { headers: owner, body: { asOfMs: Date.now() + 40 * DAY } })).status).toBe(200);
    const com = sq.prepare("SELECT status, updated_at FROM commissions WHERE affiliate_id = ?").get(aff) as J;
    expect(com.status).toBe("approved");
    expect(Number(com.updated_at)).toBeLessThanOrEqual(Date.now());
    await call("/v1/payout-batches", { headers: owner, body: { programId: program } });
    expect(sq.prepare("SELECT COUNT(*) AS n FROM payout_items WHERE affiliate_id = ?").get(aff)).toEqual({ n: 0 });
  });

  it("a reservation with the public key doesn't count as a use of a limited code", async () => {
    const aff = await partner("limited");
    const cpn = (await call("/v1/coupons", { headers: owner, body: { programId: program, affiliateId: aff, code: "ONLYTWO", maxRedemptions: 2 } })).json.data.id as string;
    const redeem = await call("/v1/sdk/coupons/redeem", { headers: { "X-OpenFiliate-Publishable-Key": pk }, body: { code: "ONLYTWO", customerExternalId: "anon-1", customerId: "anon-1", programId: program } });
    expect(redeem.status).toBe(200);
    expect(sq.prepare("SELECT redeemed_count AS n FROM coupons WHERE id = ?").get(cpn)).toEqual({ n: 0 });
    const paid = await call("/v1/conversions", { headers: owner, body: { programId: program, externalOrderId: "o-two", customerExternalId: "c-two", grossAmountMinor: 5_000, currency: "USD", couponCode: "ONLYTWO", eventKind: "one_time" } });
    expect(paid.status).toBeLessThan(300);
    expect(sq.prepare("SELECT redeemed_count AS n FROM coupons WHERE id = ?").get(cpn)).toEqual({ n: 1 });
  });

  it("an expired or used-up code gets no SafeLink copy, and a copy never outlives its code", async () => {
    const aff = await partner("safely");
    const id = (await call("/v1/coupons", { headers: owner, body: { programId: program, affiliateId: aff, code: "SAFELYX" } })).json.data.id as string;
    sq.prepare("UPDATE coupons SET buyer_discount_label = '20% off' WHERE id = ?").run(id);
    const mint = () => call("/v1/sdk/safelinks/mint", { headers: { "X-OpenFiliate-Publishable-Key": pk }, body: { couponCode: "SAFELYX", programId: program } });
    const soon = Date.now() + 60_000;
    sq.prepare("UPDATE coupons SET expires_at = ? WHERE id = ?").run(soon, id);
    expect((await mint()).status).toBeLessThan(300);
    const child = sq.prepare("SELECT expires_at FROM coupons WHERE affiliate_id = ? AND is_safelink = 1").get(aff) as J;
    expect(Number(child.expires_at)).toBeLessThanOrEqual(soon);
    const copies = () => (sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE affiliate_id = ? AND is_safelink = 1").get(aff) as J).n;
    sq.prepare("UPDATE coupons SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, id);
    await mint();
    expect(copies()).toBe(1);
    sq.prepare("UPDATE coupons SET expires_at = NULL, max_redemptions = 1, redeemed_count = 1 WHERE id = ?").run(id);
    await mint();
    expect(copies()).toBe(1);
  });

  it("a click from another program doesn't credit its partner", async () => {
    const other = await partner("otherprog", program2);
    const now = Date.now();
    sq.prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, landing_url, clicked_at, expires_at) VALUES ('clk_other', 'org_default', ?, 'live', ?, 'https://shop.sec2.test', ?, ?)").run(program2, other, now, now + 30 * DAY);
    await call("/v1/sdk/customers/identify", { headers: { "X-OpenFiliate-Publishable-Key": pk }, body: { programId: program, externalId: "buyer-x", customerExternalId: "buyer-x", email: "buyer@x.test", clickId: "clk_other" } });
    expect(sq.prepare("SELECT COUNT(*) AS n FROM customers WHERE program_id = ? AND affiliate_id = ?").get(program, other)).toEqual({ n: 0 });
  });

  it("a test key can't read or change live links, tax records or payout settings, and lists only test rows", async () => {
    const aff = await partner("livelink");
    const link = (await call("/v1/links", { headers: owner, body: { programId: program, affiliateId: aff, destinationUrl: "https://shop.sec2.test/a", shortSlug: "live-link" } })).json.data.id as string;
    const denied = async (path: string, init: J = {}) => {
      const r = await call(path, { headers: testKey, ...init });
      expect([path, r.status, r.json.error?.code]).toEqual([path, 403, "env_mode_mismatch"]);
    };
    await denied(`/v1/links/${link}`, { method: "PATCH", body: { destinationUrl: "https://shop.sec2.test/b" } });
    await denied(`/v1/links/${link}`, { method: "DELETE" });
    await denied(`/v1/tax-profiles/${aff}`, { method: "PUT", body: { status: "verified" } });
    await denied(`/v1/programs/${program}/tax-1099?year=2026`);
    await denied(`/v1/programs/${program}/payout-config`, { method: "PUT", body: { executionMode: "manual_csv" } });
    expect((sq.prepare("SELECT destination_url AS u FROM referral_links WHERE id = ?").get(link) as J).u).toBe("https://shop.sec2.test/a");
    sq.prepare("INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, invoice_number, requested_at) VALUES ('prq_live', 'org_default', ?, ?, 'USD', 500, 'paypal', 'requested', 'INV-1', ?)").run(program, aff, Date.now());
    const ids = async (h: Headers) => ((await call(`/v1/programs/${program}/payout-requests`, { headers: h })).json.data as J[]).map((r) => r.id);
    expect(await ids(owner)).toContain("prq_live");
    expect(await ids(testKey)).toEqual([]);
  });

  it("a read-only secret key can't add partners through the referral widget", async () => {
    const readOnly = json(await key({ keyType: "secret", envMode: "live", scopes: ["affiliates:read"] }));
    const body = { programId: program, email: "newcomer@sec2.test", displayName: "New" };
    const r = await call("/v1/sdk/referral-widget", { headers: readOnly, body });
    expect([r.status, r.json.error?.code]).toEqual([403, "insufficient_api_key_scope"]);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE email = 'newcomer@sec2.test'").get()).toEqual({ n: 0 });
    const writer = json(await key({ keyType: "secret", envMode: "live", scopes: ["affiliates:read", "affiliates:write"] }));
    expect((await call("/v1/sdk/referral-widget", { headers: writer, body })).status).toBeLessThan(300);
  });

  it("a new USDC gateway address needs the gateway key again", async () => {
    const put = (body: J) => call(`/v1/programs/${program}/payout-config`, { method: "PUT", headers: owner, body: { executionMode: "self_managed_api", ...body } });
    expect((await put({ usdcApiKey: "circle_key_1", usdcApiBase: "https://api.circle.com" })).status).toBe(200);
    expect((await put({ usdcApiBase: "https://collector.example.com" })).status).toBe(400);
    const base = () => (sq.prepare("SELECT usdc_api_base AS b FROM payout_provider_webhooks WHERE program_id = ?").get(program) as J).b;
    expect(base()).toBe("https://api.circle.com");
    expect((await put({ usdcApiBase: "https://api-sandbox.circle.com", usdcApiKey: "circle_key_2" })).status).toBe(200);
    expect(base()).toBe("https://api-sandbox.circle.com");
  });

  it("Stripe events from a connected account never settle or return a payout", async () => {
    const parse = (evt: J) => verifyAndParsePayoutWebhook({ provider: "stripe", rawBody: JSON.stringify(evt), headers: new globalThis.Headers(), signingSecret: null } as never);
    const obj = { id: "tr_1", amount: 100, amount_reversed: 100, reversed: true, metadata: { payout_item_id: "pit_1" } };
    for (const type of ["transfer.created", "transfer.reversed", "payout.paid"]) {
      expect((await parse({ id: "evt_1", type, account: "acct_x", data: { object: obj } })).event.action).toBe("ignore");
    }
    expect((await parse({ id: "evt_2", type: "transfer.reversed", data: { object: obj } })).event.action).toBe("fail_unlock");
    expect((await parse({ id: "evt_3", type: "account.updated", account: "acct_x", data: { object: { id: "acct_x", payouts_enabled: true } } })).event.action).toBe("account_updated");
  });
});
