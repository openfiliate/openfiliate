/**
 * One page load reported twice stays one click (a Shopify store's web pixel and its theme embed both
 * see `?ref=`); different visitors, pages or partners are never merged.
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
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

it("the same visitor, partner and page reported twice within a minute is one click", async () => {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const secret = "click_dedupe_secret_32_bytes_minimum!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo({ postTransaction: async () => ({ seq: 1, txId: "t", duplicate: false }), flushOutboxToD1: async () => 1 }),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_cd', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_cd", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const call = async (method: string, path: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; json: J }> => {
    const r = await selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, { method, headers, body: JSON.stringify(body) }), env as never, ctx);
    return { status: r.status, json: ((await r.json().catch(() => null)) ?? {}) as J };
  };
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const prog = await call("POST", "/v1/programs", { name: "Dedupe", primaryLandingUrl: "https://acme.io" }, H);
  const pid = prog.json.data.id as string;
  const pk = JSON.stringify(prog.json.keys ?? {}).match(/of_pk_[A-Za-z0-9_]+/)?.[0] ?? "";
  await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.io", displayName: "Amy", referralHandle: "amy" }, H);
  await call("POST", "/v1/affiliates", { programId: pid, email: "ben@creator.io", displayName: "Ben", referralHandle: "ben" }, H);

  const click = (handle: string, landingUrl: string, ip: string | null) =>
    call("POST", "/v1/sdk/clicks", { handle, landingUrl }, {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pk}`,
      "User-Agent": "Mozilla/5.0 (Macintosh) Safari/605.1",
      ...(ip ? { "cf-connecting-ip": ip } : {}),
    });
  const page = "https://shop.acme.io/?ref=amy";
  const first = await click("amy", page, "203.0.113.7");
  const again = await click("amy", page, "203.0.113.9"); // same /24 subnet: the same visitor's second report
  expect(first.status).toBe(200);
  expect(again.json.clickId).toBe(first.json.clickId);
  expect(again.json.banner).toBeTruthy();

  // Never merged: another visitor, another page, another partner, or no visitor hash at all.
  const otherVisitor = await click("amy", page, "198.51.100.4");
  const otherPage = await click("amy", "https://shop.acme.io/products/mug?ref=amy", "203.0.113.7");
  const otherPartner = await click("ben", "https://shop.acme.io/?ref=ben", "203.0.113.7");
  const noIpA = await click("amy", page, null);
  const noIpB = await click("amy", page, null);
  const ids = [first, otherVisitor, otherPage, otherPartner, noIpA, noIpB].map((r) => r.json.clickId);
  expect(new Set(ids).size).toBe(6);
  expect(sq.prepare("SELECT COUNT(*) AS n FROM attributed_clicks").get().n).toBe(6);
});
