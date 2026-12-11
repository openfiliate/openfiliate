/**
 * Regression round 4 (#14 support): renaming a short link records the slug change in its audit entry,
 * so the read-only shared-slug ops report can tell a renamed winner apart from a plain edit.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

describe("PATCH /v1/links/:id audit entry", () => {
  const signingSecret = "round4_github_test_secret_32_bytes!!!";
  const host = "https://aff.shop.test";
  const realFetch = globalThis.fetch;
  let sq: import("node:sqlite").DatabaseSync;
  let owner: Headers;
  let call: (path: string, init?: { method?: string; body?: unknown }) => Promise<{ status: number; json: Record<string, any> }>;

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    const env = {
      DB: mem.db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)),
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: doNamespace(() => new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never)),
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    const now = Date.now();
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_r4', 'org_default', 'o@r4.test', 'hash', 'O', 'owner', 1, ?)",
    ).run(now);
    owner = json(await signPayloadToken({ sub: "adm_r4", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    call = async (path, init = {}) => {
      const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
      const res = await selfHostMod.default.fetch(
        new Request(`${host}${path}`, { method, headers: owner, body: init.body !== undefined ? JSON.stringify(init.body) : undefined }),
        env as never,
        ctx,
      );
      const text = await res.text();
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
      return { status: res.status, json: parsed };
    };
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it("records { short_slug: { from, to } } on a rename and no slug diff on a plain edit", async () => {
    const prog = await call("/v1/programs", { body: { name: "R4", primaryLandingUrl: "https://r4.example.com" } });
    expect(prog.status).toBeLessThan(300);
    const aff = await call("/v1/affiliates", { body: { programId: prog.json.data.id, email: "p@r4.test", displayName: "p", referralHandle: "pat", status: "active" } });
    expect(aff.status).toBeLessThan(300);
    const link = sq.prepare("SELECT id, short_slug FROM referral_links WHERE org_id = 'org_default' LIMIT 1").get() as { id: string; short_slug: string } | undefined;
    expect(link).toBeTruthy();
    const plain = await call(`/v1/links/${link!.id}`, { method: "PATCH", body: { destinationUrl: "https://r4.example.com/x" } });
    expect(plain.status).toBe(200);
    const renamed = await call(`/v1/links/${link!.id}`, { method: "PATCH", body: { shortSlug: "pat-new" } });
    expect(renamed.status).toBe(200);
    const audits = sq
      .prepare("SELECT diff_json FROM audit_logs WHERE action = 'referral_link.updated' AND target_id = ? ORDER BY created_at, rowid")
      .all(link!.id) as Array<{ diff_json: string | null }>;
    expect(audits).toHaveLength(2);
    expect(String(audits[0]!.diff_json ?? "")).not.toContain("short_slug");
    expect(JSON.parse(String(audits[1]!.diff_json))).toEqual({ short_slug: { from: link!.short_slug, to: "pat-new" } });
  });
});
