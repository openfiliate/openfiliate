/**
 * "We pay everyone for you": a host that can send money only by some methods (`payouts.platformRails`) never
 * takes a partner with another method into a live run, so the brand isn't billed for a payout that can't go out.
 * Also: programs made in an unclaimed (test-only) workspace get no live key.
 */
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";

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

import { createOpenFiliateApp } from "../packages/api-engine/src/index.js";
import { platformCannotPay } from "../packages/api-engine/src/platform-rails.js";
import { encryptField, signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createMemoryD1 } from "./helpers/access-matrix.js";

const SECRET = "platform_rails_secret_32_bytes_minimum!!";

async function setup(extra: { sandbox?: boolean } = {}) {
  const { createSingleTenantPorts } = await import("../apps/self-host/src/index.ts");
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const balance = { payableMinor: 5000, pendingMinor: 0, lockedMinor: 0, paidMinor: 0 };
  const posted: Array<{ txType: string }> = [];
  const ledger = {
    getAffiliateBalance: async () => balance,
    postTransaction: async (_o: string, _p: string, tx: { txType: string }) => (posted.push(tx), {}),
    flushOutboxToD1: async () => ({}),
    broadcastEvent: async () => {},
    fetch: async () => new Response("ok"),
  };
  const wrap = { idFromName: (n: string) => ({ toString: () => n }), get: () => ledger, getByName: () => ledger } as never;
  const env = { DB: db, LEDGER_DO: wrap, COUPON_DO: wrap, LIVE_DO: wrap, SIGNING_SECRET: SECRET, STRIPE_PLATFORM_KEY: "sk_test_x" };
  const dispatched: unknown[] = [];
  const app = createOpenFiliateApp({
    getBindings: () => env as never,
    getPorts: () => {
      const base = createSingleTenantPorts(env as never);
      return {
        ...base,
        tenant: {
          resolveFromRequest: async (req: Request) => ({ ...(await base.tenant.resolveFromRequest(req)), ...(extra.sandbox ? { visitorSurfacesDisabled: true } : {}) }),
          getDataDb: base.tenant.getDataDb,
        },
        payouts: { mode: "cloud_auto_payout", platformRails: ["stripe_connect"], dispatchBatch: async (i: unknown) => (dispatched.push(i), { results: [], platformFeeMinor: 0 }) },
      } as never;
    },
    autoInitSchema: true,
  });
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)")
    .bind(now)
    .run();
  const token = (p: Record<string, unknown>) => signPayloadToken({ orgId: "org_default", iat: now, exp: now + 3600_000, ...p } as never, SECRET);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${await token({ sub: "adm", role: "owner", scope: "merchant_session", ver: 1 })}` };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = H) => {
    const res = await app.request(`https://aff.acme.io${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }, env as never, { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as never);
    return { status: res.status, json: (await res.json()) as Record<string, any> };
  };
  const prog = await call("POST", "/v1/programs", { name: "P", primaryLandingUrl: "https://acme.io", currency: "USD", minPayoutMinor: 1000 });
  expect(prog.status).toBe(201);
  return { db, call, token, prog, dispatched, posted, programId: prog.json.data.id as string };
}

it("limits only live runs the host pays for", () => {
  const p = { platformRails: ["stripe_connect"] };
  const live = { executionMode: "cloud_auto_payout", envMode: "live" };
  expect(platformCannotPay(p, { ...live, rail: "paypal" })).toBe(true);
  expect(platformCannotPay(p, { ...live, rail: null })).toBe(true);
  expect(platformCannotPay(p, { ...live, rail: "stripe_connect" })).toBe(false);
  expect(platformCannotPay(p, { ...live, envMode: "test", rail: "paypal" })).toBe(false);
  expect(platformCannotPay(p, { ...live, executionMode: "self_managed_api", rail: "paypal" })).toBe(false);
  expect(platformCannotPay(p, { ...live, executionMode: "manual_export", rail: "paypal" })).toBe(false);
  expect(platformCannotPay({}, { ...live, rail: "paypal" })).toBe(false);
});

it("offers partners only the methods it can pay, says why a saved one won't work, and refuses the request before locking money", async () => {
  const t = await setup();
  const aff = await t.call("POST", "/v1/affiliates", { programId: t.programId, email: "maya@creator.io", displayName: "Maya", referralHandle: "maya", autoApprove: true });
  expect(aff.status).toBe(201);
  const id = aff.json.data.id as string;
  await t.db
    .prepare("UPDATE affiliates SET status = 'active', payout_method_type = 'paypal', payout_details_encrypted = ? WHERE id = ?")
    .bind(await encryptField("maya@creator.io", SECRET, { orgId: "org_default", purpose: "affiliates.payout_details_encrypted" }), id)
    .run();
  const mode = (m: string) =>
    t.db
      .prepare("INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, schedule_frequency, require_verified_tax_form, auto_settle_threshold_minor, updated_at) VALUES (?, 'org_default', ?, 'monthly_1st', 0, 1000, 1) ON CONFLICT(program_id) DO UPDATE SET execution_mode = excluded.execution_mode")
      .bind(t.programId, m)
      .run();
  const P = { "Content-Type": "application/json", Authorization: `Bearer ${await t.token({ sub: id, programId: t.programId, scope: "portal_session" })}` };

  await mode("cloud_auto_payout");
  const me = await t.call("GET", "/portal/api/me", undefined, P);
  expect(me.json.program.acceptedPayoutMethods).toEqual(["stripe_connect"]);
  expect(me.json.program.payoutSchedule.nextPayoutBlockedBy).toContain("payout_method_not_supported");
  const req = await t.call("POST", "/portal/api/payout-requests", { amountMinor: 2000 }, P);
  expect([req.status, req.json.error?.code]).toEqual([409, "payout_method_not_supported"]);
  expect(await t.db.prepare("SELECT COUNT(*) AS n FROM payout_requests").first("n")).toBe(0);
  expect(t.posted).toEqual([]);
  expect(t.dispatched).toEqual([]);

  expect((await t.call("GET", `/v1/programs/${t.programId}/payout-config`)).json.data.platform_rails).toEqual(["stripe_connect"]);

  // The brand paying by hand or from its own account can use any method.
  await mode("manual_export");
  const own = await t.call("GET", "/portal/api/me", undefined, P);
  expect((await t.call("GET", `/v1/programs/${t.programId}/payout-config`)).json.data.platform_rails).toBeNull();
  expect(own.json.program.acceptedPayoutMethods).toContain("paypal");
  expect(own.json.program.payoutSchedule.nextPayoutBlockedBy).not.toContain("payout_method_not_supported");
  expect((await t.call("POST", "/portal/api/payout-requests", { amountMinor: 2000 }, P)).status).toBe(201);
});

it("gives a program no live key while its workspace is unclaimed", async () => {
  const sandbox = await setup({ sandbox: true });
  expect(sandbox.prog.json.keys.live).toBeNull();
  expect(sandbox.prog.json.keys.test).toMatch(/^of_pk_test_/);
  expect(await sandbox.db.prepare("SELECT COUNT(*) AS n FROM local_api_keys WHERE env_mode = 'live'").first("n")).toBe(0);
  const normal = await setup();
  expect(normal.prog.json.keys.live).toMatch(/^of_pk_live_/);
});
