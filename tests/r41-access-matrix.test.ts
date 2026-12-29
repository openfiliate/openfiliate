/**
 * Round 41: systematic access-control matrix over EVERY HTTP route of the self-host app
 * (api-engine routes + extended routes + MCP + self-host extras).
 *
 * - Routes are enumerated from the constructed Hono app (`app.routes`), so a new route that is not
 *   classified in tests/fixtures/oss-route-access.json fails this test.
 * - Two workspaces (A = org_default, B = org_zzb) are seeded through the API itself, each with an
 *   owner, a read-only viewer, two programs, partners with portal sessions, a full secret key, a
 *   key restricted to one program and a test-mode key, plus every object the routes take an id for.
 * - Every non-public route is called with the victim's ids under several identities. Mutations are
 *   detected with SQLite triggers on every tenant table (no snapshot diffing), leaks by looking for
 *   the victim's ids and marker strings in the response.
 */
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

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
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import {
  createDoSqlCtx,
  createMemoryD1,
  doNamespace,
  installMutationLog,
  json,
  routesOf,
  runMatrix,
  seedWorkspace,
  type Headers,
  type RouteSpec,
} from "./helpers/access-matrix.js";

const FIXTURE_PATH = new URL("./fixtures/oss-route-access.json", import.meta.url);
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as Record<string, RouteSpec>;

async function buildHarness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "r41_access_matrix_secret_32_bytes!!!!";
  const env = {
    DB: db,
    LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never)),
    COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET: signingSecret,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const realFetch = globalThis.fetch;
  // No network: outbound webhooks / provider calls fail fast and locally.
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;

  const call = async (
    path: string,
    init: { method?: string; headers?: Headers; body?: unknown; rawBody?: string } = {},
  ): Promise<{ status: number; text: string; json: Record<string, any> }> => {
    const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method,
        headers: init.headers ?? {},
        body: method === "GET" || method === "HEAD" ? undefined : (init.rawBody ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined)),
      }),
      env as never,
      ctx,
    );
    const text = await res.text();
    let parsed: Record<string, any> = {};
    try {
      parsed = JSON.parse(text) as Record<string, any>;
    } catch {
      parsed = {};
    }
    return { status: res.status, text, json: parsed };
  };

  const now = Date.now();
  const mkAdmin = async (org: string, id: string, role: string) => {
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, ?, ?, 'hash', ?, ?, 1, ?)",
    ).run(id, org, `${id}@${org}.test`, id, role, now);
    const jwt = await signPayloadToken(
      { sub: id, orgId: org, role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    return json(jwt);
  };
  const portalToken = async (org: string, affiliateId: string, programId: string) =>
    json(await signPayloadToken({ sub: affiliateId, orgId: org, programId, scope: "portal_session", iat: now, exp: now + 3600_000 }, signingSecret));

  const mkPair = async (org: string, tag: string) =>
    seedWorkspace(
      { call, sq, now },
      {
        org,
        tag,
        owner: await mkAdmin(org, `adm_${tag}_owner`, "owner"),
        viewer: await mkAdmin(org, `adm_${tag}_viewer`, "viewer"),
        viewerUserId: `adm_${tag}_viewer`,
        portalToken: (affiliateId, programId) => portalToken(org, affiliateId, programId),
      },
    );
  const A = await mkPair("org_default", "zzalpha");
  const B = await mkPair("org_zzb", "zzbeta");
  const { mutationsSince, lastSeq } = installMutationLog(sq);
  const restoreFetch = () => {
    globalThis.fetch = realFetch;
  };
  return { call, sq, A, B, mutationsSince, lastSeq, selfHostMod, env, restoreFetch, signingSecret };
}

type Harness = Awaited<ReturnType<typeof buildHarness>>;

describe("Round 41: access-control matrix over every self-host route", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await buildHarness();
  }, 60_000);

  it("classifies every registered route and finds no authN/authZ/IDOR holes", async () => {
    const t0 = Date.now();
    const routes = routesOf(h.selfHostMod.buildApp(h.env as never));
    const result = await runMatrix(h, routes, fixture, { unconfiguredCodes: ["workflow_unbound"] });
    const ms = Date.now() - t0;
    if (process.env.R41_DUMP) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(process.env.R41_DUMP, JSON.stringify({ ms, ...result }, null, 2));
    }
    expect(result.unclassified, "routes missing from tests/fixtures/oss-route-access.json").toEqual([]);
    expect(result.stale, "fixture lists routes that no longer exist").toEqual([]);
    expect(result.missingReason, "public routes and probe exceptions need a reason").toEqual([]);
    expect(result.skipped, "non-public routes whose path params could not be filled (add paramValues)").toEqual([]);
    expect(result.findings).toEqual([]);
    // The probes only mean something if the caller can reach its OWN objects through the same paths.
    expect(result.control.ok / result.control.tried).toBeGreaterThan(0.85);
    expect(result.portalControl.ok / result.portalControl.tried).toBeGreaterThan(0.85);
    expect(result.mcpTools).toBeGreaterThanOrEqual(10);
    expect(result.requests).toBeGreaterThan(1000);
  }, 120_000);

  it("regressions for the holes the matrix found", async () => {
    const { call, sq, A, B } = h;
    // 0. Webhook sources ("any payment provider"): another workspace, or a key restricted to another
    //    program, can neither see nor change a source, nor read its captured payloads.
    for (const [headers, id] of [[B.owner, A.ids.webhookSource], [A.restrictedKey, A.ids.webhookSource2]] as const) {
      expect((await call(`/v1/webhook-sources/${id}`, { method: "PATCH", headers, body: { status: "paused" } })).status).toBe(404);
      expect((await call(`/v1/webhook-sources/${id}/deliveries`, { headers })).status).toBe(404);
    }
    expect((await call(`/v1/webhook-sources?programId=${A.ids.program2}`, { headers: A.restrictedKey })).status).toBe(403);
    // Provider events: another workspace, a key for another program and a viewer can't process them again.
    for (const [headers, id, status] of [[B.owner, A.ids.billingEvent, 404], [A.restrictedKey, A.ids.billingEvent2, 404], [A.viewer, A.ids.billingEvent, 403]] as const) {
      expect((await call(`/v1/billing-events/${id}/replay`, { headers, body: {} })).status).toBe(status);
    }
    expect((await call(`/v1/billing-events?programId=${A.ids.program2}`, { headers: A.restrictedKey })).status).toBe(403);
    expect((await call("/v1/billing-events", { headers: A.restrictedKey })).text).not.toContain(A.ids.billingEvent2!);
    expect((await call("/v1/billing-events", { headers: B.owner })).text).not.toContain(A.ids.billingEvent!);
    const ownList = await call("/v1/webhook-sources", { headers: A.restrictedKey });
    expect(ownList.text).not.toContain(A.ids.webhookSource2!);
    expect(sq.prepare("SELECT status FROM webhook_sources WHERE id = ?").get(A.ids.webhookSource2!)).toEqual({ status: "awaiting_sample" });
    // 1. A test-mode key could settle / unlock a payout item of a LIVE batch (payout items were
    //    missing from the env-mode guard; the service settles in the batch's mode).
    for (const action of ["settle", "fail-unlock"]) {
      const r = await call(`/v1/payout-items/${A.ids.payoutItem}/${action}`, { headers: A.testKey, body: {} });
      expect(r.status).toBe(403);
      expect(r.json.error.code).toBe("env_mode_mismatch");
    }
    // ...while a live key reaches the item (409: the seeded ledger holds no balance; was a 500).
    const live = await call(`/v1/payout-items/${A.ids.payoutItem}/settle`, { headers: A.fullKey, body: {} });
    expect(live.status).toBe(409);
    expect(live.json.error.code).toBe("conflict_state");
    expect(live.text).not.toContain("AFF_LOCKED");

    // 2. Reading payout settings for another workspace's program created that program's payout
    //    webhook row (primary key = program id) under the caller's org, which then blocked the real
    //    owner from ever saving payout webhook secrets for it.
    const foreign = await call(`/v1/programs/${B.ids.program}/payout-config`, { headers: A.owner });
    expect(foreign.status).toBe(404);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM payout_provider_webhooks WHERE program_id = ?").get(B.ids.program!)).toEqual({ n: 0 });
    const own = await call(`/v1/programs/${B.ids.program}/payout-config`, { headers: B.owner });
    expect(own.status).toBe(200);
    expect(sq.prepare("SELECT org_id FROM payout_provider_webhooks WHERE program_id = ?").get(B.ids.program!)).toEqual({ org_id: B.org });

    // 3. Foreign ids in the path are 404, not 200 with defaults / empty lists / "deleted: true".
    for (const [method, path] of [
      ["GET", `/v1/programs/${B.ids.program}/guardrails`],
      ["GET", `/v1/programs/${B.ids.program}/i18n`],
      ["GET", `/v1/programs/${B.ids.program}/payout-requests`],
      ["GET", `/v1/affiliates/${B.ids.affiliate}/downline`],
      ["DELETE", `/v1/webhooks/${B.ids.webhook}`],
      ["DELETE", `/v1/triggers/${B.ids.trigger}`],
      ["POST", `/v1/affiliates/${B.ids.affiliate}/gdpr-erase`],
      ["GET", `/v1/payout-batches/${B.ids.payoutBatch}/export.csv`],
      ["DELETE", `/v1/team/invitations/${B.ids.teamInvite}`],
    ] as const) {
      const r = await call(path, { method, headers: A.owner, body: method === "GET" ? undefined : {} });
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    // ...and the owner still reaches its own objects through the same paths.
    expect((await call(`/v1/programs/${A.ids.program}/guardrails`, { headers: A.owner })).status).toBe(200);
    expect((await call(`/v1/programs/${A.ids.programSlug}/payout-requests`, { headers: A.owner })).status).toBe(200);

    // 4. Unknown ids sent in a body were a 500 ("Program ... not found" thrown by the service).
    const conv = await call("/v1/conversions", {
      headers: A.owner,
      body: { programId: "prg_does_not_exist", externalOrderId: "x1", customerExternalId: "c1", amountMinor: 100, currency: "USD", eventKind: "one_time" },
    });
    expect(conv.status).toBe(404);

    // 5. Self-host workflow routes without a Workflow binding: 503 (not configured), not 500;
    //    a program of another workspace is refused before anything is queued.
    expect((await call("/v1/workflows/payout-export", { headers: A.owner, body: { programId: B.ids.program } })).status).toBe(404);
    const unbound = await call("/v1/workflows/payout-export", { headers: A.owner, body: { programId: A.ids.program } });
    expect(unbound.status).toBe(503);
    expect(unbound.json.error.code).toBe("workflow_unbound");
  });
});
