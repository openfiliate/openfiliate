/**
 * `TenantContext.visitorSurfacesDisabled`: a host (OpenFiliate Cloud, for trial workspaces nobody has
 * claimed yet) can turn off a workspace's referral short links without touching its API.
 */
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

import { signPayloadToken } from "../packages/core/src/index.js";
import { createOpenFiliateApp } from "../packages/api-engine/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createMemoryD1 } from "./helpers/access-matrix.js";

it("answers 404 on a workspace's short links while the host has its visitor surfaces off", async () => {
  const { createSingleTenantPorts } = await import("../apps/self-host/src/index.ts");
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrap = (o: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => o, getByName: () => o }) as never;
  const stub = wrap({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") });
  const exec = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} } as never;
  const secret = "visitor_surfaces_secret_32_bytes_min!!";
  const env = { DB: db, LEDGER_DO: stub, COUPON_DO: stub, LIVE_DO: stub, SIGNING_SECRET: secret };
  let disabled = false;
  const app = createOpenFiliateApp({
    getBindings: () => env as never,
    getPorts: () => {
      const base = createSingleTenantPorts(env as never);
      return {
        ...base,
        tenant: {
          resolveFromRequest: async (req: Request) => ({ ...(await base.tenant.resolveFromRequest(req)), ...(disabled ? { visitorSurfacesDisabled: true } : {}) }),
          getDataDb: base.tenant.getDataDb,
        },
      };
    },
    autoInitSchema: true,
  });
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_v', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_v", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const prog = (await (await app.request("https://aff.acme.io/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "V", primaryLandingUrl: "https://acme.io" }) })).json()) as { data: { id: string } };
  const aff = await app.request("https://aff.acme.io/v1/affiliates", {
    method: "POST",
    headers: H,
    body: JSON.stringify({ programId: prog.data.id, email: "v@creator.io", displayName: "V", referralHandle: "vvlink" }),
  });
  expect(aff.status).toBeLessThan(300);
  const link = await db.prepare("SELECT short_slug FROM referral_links WHERE org_id = 'org_default' LIMIT 1").first<{ short_slug: string }>();
  expect(link?.short_slug).toBeTruthy();

  const on = await app.request(`https://aff.acme.io/r/${link!.short_slug}`, { redirect: "manual" }, env, exec);
  expect(on.status).toBe(302);
  disabled = true;
  const off = await app.request(`https://aff.acme.io/r/${link!.short_slug}`, { redirect: "manual" }, env, exec);
  expect(off.status).toBe(404);
  expect(((await off.json()) as { error: { code: string } }).error.code).toBe("link_not_active");
  expect(off.headers.get("X-Robots-Tag")).toContain("noindex");
});
