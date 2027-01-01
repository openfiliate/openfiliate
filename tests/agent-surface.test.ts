/**
 * The surfaces AI agents use to integrate OpenFiliate or act for a brand: the OpenAPI document,
 * the MCP server and the agent skills.
 *
 * - Every registered /v1 and /portal/api route is documented (except an explicit list of aliases and
 *   interface-only routes), every documented /v1 and /portal/api operation exists, and the OAuth scope the spec
 *   names is the one the server enforces.
 * - Every MCP tool has an explicit permission matching its REST twin; the new brand tools work end
 *   to end and are refused to a read-only member.
 * - The SKILL.md bundles describe signed identify and partner postbacks with real endpoints, and the
 *   checked-in skills/ files match what /.well-known/agent-skills serves.
 */
import { readFileSync } from "node:fs";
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

import { buildMcpServerCardJson, buildPartnerMcpServerCardJson, OPENFILIATE_AGENT_SKILLS, PLAYGROUND_ENDPOINT_PRESETS, signPayloadToken } from "../packages/core/src/index.js";
import { buildOpenFiliateOpenApiSpec } from "../packages/core/src/openapi-spec.js";
import { UNDOCUMENTED_ROUTES } from "../packages/core/src/openapi-operations.js";
import { resolveRequiredPermission } from "../packages/api-engine/src/extended-routes.js";
import { handleMcpRequest, MCP_SERVER_INFO, MCP_TOOL_REQUIRED_PERMISSION, MUTATING_MCP_TOOLS } from "../packages/api-engine/src/mcp.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1, routesOf } from "./helpers/access-matrix.js";

type Spec = { paths: Record<string, Record<string, Record<string, any>>>; tags: Array<{ name: string }>; components: Record<string, any> };
const METHODS = ["get", "post", "put", "patch", "delete"];
/** Routes that never go through the /v1 permission middleware (they authenticate themselves). */
const SELF_AUTHENTICATED = /^\/v1\/(mcp$|mcp\/server-card$|auth\/|sdk\/|ingest\/|webhooks\/payouts\/)/;

const toSpecPath = (honoPath: string) => honoPath.replace(/:([A-Za-z0-9_]+)(\{[^}]*\})?/g, "{$1}");

async function buildEnv() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
    listEligiblePayables: async () => [],
  };
  const signingSecret = "agent_surface_secret_with_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: signingSecret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  return { selfHostMod, env, db, sq, call, signingSecret };
}

describe("OpenAPI covers the real API", () => {
  it("documents every registered /v1 route (except listed aliases), and every documented route exists", async () => {
    const { selfHostMod, env } = await buildEnv();
    const registered = routesOf(selfHostMod.buildApp(env as never))
      .map((r) => {
        const [method, path] = r.split(" ") as [string, string];
        return { method: method.toLowerCase(), path: toSpecPath(path) };
      })
      .filter((r) => METHODS.includes(r.method));
    const spec = buildOpenFiliateOpenApiSpec() as unknown as Spec;
    const documented = new Set<string>();
    for (const [path, item] of Object.entries(spec.paths)) for (const m of Object.keys(item)) if (METHODS.includes(m)) documented.add(`${m.toUpperCase()} ${path}`);

    const v1 = registered.filter((r) => r.path.startsWith("/v1/"));
    expect(v1.length).toBeGreaterThan(150);
    const missing = v1.map((r) => `${r.method.toUpperCase()} ${r.path}`).filter((k) => !documented.has(k) && !UNDOCUMENTED_ROUTES[k]);
    expect(missing, "add these routes to packages/core/src/openapi-operations.ts (or UNDOCUMENTED_ROUTES with a reason)").toEqual([]);

    // Every partner portal route too: partner apps sign in, manage 2FA, links, payouts and tax with them.
    const portal = registered.filter((r) => r.path.startsWith("/portal/api/"));
    expect(portal.length).toBeGreaterThan(60);
    const missingPortal = portal.map((r) => `${r.method.toUpperCase()} ${r.path}`).filter((k) => !documented.has(k) && !UNDOCUMENTED_ROUTES[k]);
    expect(missingPortal, "add these routes to packages/core/src/openapi-portal-operations.ts (or UNDOCUMENTED_ROUTES with a reason)").toEqual([]);

    const registeredKeys = new Set(registered.map((r) => `${r.method.toUpperCase()} ${r.path}`));
    const stale = [...documented].filter((k) => /^\w+ \/(v1|portal\/api)\//.test(k) && !registeredKeys.has(k));
    expect(stale, "the spec documents routes the server doesn't have").toEqual([]);
    const staleAllow = Object.keys(UNDOCUMENTED_ROUTES).filter((k) => !registeredKeys.has(k) || documented.has(k));
    expect(staleAllow, "UNDOCUMENTED_ROUTES lists routes that are gone or documented").toEqual([]);

    // The partner portal routes agents need for messages, postbacks, contests, retainers and payouts.
    for (const k of [
      "GET /portal/api/me",
      "GET /portal/api/messages",
      "POST /portal/api/messages",
      "POST /portal/api/messages/read",
      "GET /portal/api/postback",
      "PUT /portal/api/postback",
      "DELETE /portal/api/postback",
      "POST /portal/api/postback/rotate-secret",
      "POST /portal/api/postback/test",
      "GET /portal/api/contests",
      "GET /portal/api/retainers",
    ]) {
      expect(documented.has(k), k).toBe(true);
    }
  }, 60_000);

  it("names the OAuth scope the server actually enforces on every secret-key operation", () => {
    const spec = buildOpenFiliateOpenApiSpec({ oauth: { authorizationUrl: "https://a/authorize", tokenUrl: "https://a/token" } }) as unknown as Spec;
    const wrong: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      if (!path.startsWith("/v1/") || SELF_AUTHENTICATED.test(path)) continue;
      for (const [m, op] of Object.entries(item)) {
        if (!METHODS.includes(m)) continue;
        const oauth = (op.security as Array<Record<string, string[]>> | undefined)?.find((s) => s.OAuth2PKCE)?.OAuth2PKCE?.[0];
        const enforced = resolveRequiredPermission(m.toUpperCase(), path.replace(/\{[^}]+\}/g, "x_1"));
        if (oauth !== enforced) wrong.push(`${m.toUpperCase()} ${path}: spec ${oauth}, server ${enforced}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("is internally consistent: unique operationIds, declared tags and path parameters, resolvable refs", () => {
    const spec = buildOpenFiliateOpenApiSpec() as unknown as Spec;
    const ids = new Map<string, string>();
    const declared = new Set(spec.tags.map((t) => t.name));
    const problems: string[] = [];
    for (const [path, item] of Object.entries(spec.paths)) {
      const pathParams = [...path.matchAll(/\{([^}]+)\}/g)].map((x) => x[1]);
      for (const [m, op] of Object.entries(item)) {
        if (!METHODS.includes(m)) continue;
        const key = `${m.toUpperCase()} ${path}`;
        if (!op.operationId) problems.push(`${key}: no operationId`);
        else if (ids.has(op.operationId)) problems.push(`${key}: operationId ${op.operationId} also on ${ids.get(op.operationId)}`);
        else ids.set(op.operationId, key);
        for (const t of op.tags ?? []) if (!declared.has(t)) problems.push(`${key}: undeclared tag ${t}`);
        const declaredParams = new Set(((op.parameters ?? []) as Array<{ in: string; name: string }>).filter((p) => p.in === "path").map((p) => p.name));
        for (const p of pathParams) if (!declaredParams.has(p!)) problems.push(`${key}: path parameter {${p}} not declared`);
        if (!op.summary) problems.push(`${key}: no summary`);
      }
    }
    expect(problems).toEqual([]);
    const json = JSON.stringify(spec);
    const refs = [...new Set([...json.matchAll(/"\$ref":"#\/([^"]+)"/g)].map((x) => x[1]!))];
    expect(refs.filter((r) => r.split("/").reduce((o: any, k) => (o == null ? o : o[k]), spec) == null)).toEqual([]);
  });

  it("documents the new features with real request fields and error codes", () => {
    const spec = buildOpenFiliateOpenApiSpec() as unknown as Spec;
    const op = (m: string, p: string) => spec.paths[p]?.[m];
    // Signed identify on the three browser endpoints.
    expect(spec.components.schemas.IdentifyRequest.properties.identitySignature).toBeTruthy();
    expect(spec.components.schemas.CouponRedeemRequest.properties.identitySignature).toBeTruthy();
    expect(spec.components.schemas.CouponRedeemRequest.required).toEqual(["code"]);
    expect(op("post", "/v1/sdk/customers/identify").requestBody.content["application/json"].schema.$ref).toBe("#/components/schemas/IdentifyRequest");
    expect(op("post", "/v1/sdk/leads").responses["401"].description).toContain("identity_verification_failed");
    expect(op("put", "/v1/programs/{id}/identify-settings").responses["409"].description).toContain("secret_missing");
    // Retainers need payout rights and are idempotent.
    const retainer = op("post", "/v1/affiliates/{id}/retainers");
    expect(retainer["x-required-scope"]).toBe("payouts:execute");
    expect(retainer.parameters.some((p: { name: string }) => p.name === "Idempotency-Key")).toBe(true);
    expect(retainer.requestBody.content["application/json"].schema.required).toEqual(["amountMinor", "payments", "memo"]);
    // Contests, messages, trademark, screening, landing page, postbacks.
    expect(op("post", "/v1/programs/{id}/contests").responses["409"].description).toContain("too_many_contests");
    expect(op("post", "/v1/affiliates/{id}/messages").requestBody.content["application/json"].schema.required).toEqual(["body"]);
    expect(op("get", "/v1/programs/{id}/trademark-findings").responses["200"].content["application/json"].schema.properties.data.items.$ref).toBe(
      "#/components/schemas/TrademarkFinding",
    );
    expect(op("post", "/v1/affiliates/{id}/screening").responses["409"].description).toContain("criteria_missing");
    expect(op("put", "/v1/programs/{id}/landing-page").requestBody.content["application/json"].schema.$ref).toBe("#/components/schemas/LandingPage");
    expect(op("put", "/portal/api/postback").security).toEqual([{ PortalSession: [] }]);
    // Partner payout display fields.
    const me = JSON.stringify(op("get", "/portal/api/me"));
    for (const f of ["nextPayoutBlockedBy", "acceptedPayoutMethods", "display_state", "failure_reason", "net_amount_minor", "tax_withheld_minor"]) expect(me).toContain(f);
    // Partner portal sign-in, 2FA step-up, withdrawals and non-JSON replies.
    const login = op("post", "/portal/api/login");
    expect(login.security).toEqual([]);
    expect(login.requestBody.content["application/json"].schema.required).toEqual(["email", "password"]);
    expect(login.responses["200"].content["application/json"].schema.$ref).toBe("#/components/schemas/PortalSignInResponse");
    expect(spec.components.schemas.PortalSignInResponse.properties.twoFactorRequired).toBeTruthy();
    expect(login.description).toContain("/portal/api/2fa/verify");
    const verify = op("post", "/portal/api/2fa/verify");
    expect(verify.security).toEqual([{ PortalSession: [] }]);
    expect(Object.keys(verify.requestBody.content["application/json"].schema.properties)).toEqual(["code", "recoveryCode"]);
    expect(verify.responses["200"].content["application/json"].schema.required).toEqual(["ok", "token", "usedRecoveryCode"]);
    expect(verify.responses["400"].description).toContain("invalid_code");
    const withdraw = op("post", "/portal/api/payout-requests");
    expect(Object.keys(withdraw.requestBody.content["application/json"].schema.properties).sort()).toEqual(["amountMinor", "note"]);
    expect(withdraw.requestBody.required).toBe(false);
    expect(withdraw.responses["409"].description).toContain("contract_acceptance_required");
    expect(op("put", "/portal/api/tax-profile").requestBody.content["application/json"].schema.properties.taxFormType.enum).toEqual(["W9", "W8BEN", "W8BENE", "DAC7"]);
    expect(op("get", "/portal/api/promo-card.svg").responses["200"].content["image/svg+xml"]).toBeTruthy();
    expect(op("get", "/portal/api/payouts/{itemId}/receipt").responses["200"].content["text/html"]).toBeTruthy();
    expect(op("post", "/portal/api/join").requestBody.content["application/json"].schema.required).toEqual(["email", "password", "displayName"]);
    // Corrected entries.
    expect(spec.components.schemas.RefundIngestRequest.required).toEqual(["reason"]);
    expect(op("get", "/v1/ledger/entries").parameters.map((p: { name: string }) => p.name)).toEqual(["programId", "limit"]);
  });
});

describe("MCP tools map to real permissions", () => {
  it("lists every tool with an explicit permission equal to its REST twin, and counts them consistently", async () => {
    const res = (await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, {} as D1Database, { orgId: "org_x" } as never, {} as never, "https://x")) as {
      result: { tools: Array<{ name: string; annotations: { readOnlyHint: boolean }; inputSchema: { properties?: Record<string, unknown> } }> };
    };
    const tools = res.result.tools;
    expect(tools.map((t) => t.name).filter((n) => !MCP_TOOL_REQUIRED_PERMISSION[n])).toEqual([]);
    // Every tool that changes data is gated as a write (workspace read-only mode, quotas).
    expect(tools.filter((t) => !t.annotations.readOnlyHint && t.name !== "audit_program_ledger" && !MUTATING_MCP_TOOLS.has(t.name)).map((t) => t.name)).toEqual([]);
    const rest: Record<string, [string, string]> = {
      list_unread_partner_messages: ["GET", "/v1/messages/unread"],
      send_partner_message: ["POST", "/v1/affiliates/x/messages"],
      list_trademark_findings: ["GET", "/v1/programs/x/trademark-findings"],
      create_partner_contest: ["POST", "/v1/programs/x/contests"],
      search_partners: ["GET", "/v1/affiliates"],
      search_conversions: ["GET", "/v1/conversions"],
      rotate_leaked_coupon: ["POST", "/v1/coupons/x/rotate"],
    };
    for (const [tool, [m, p]] of Object.entries(rest)) expect(`${tool}: ${MCP_TOOL_REQUIRED_PERMISSION[tool]}`).toBe(`${tool}: ${resolveRequiredPermission(m, p)}`);
    expect(tools.length).toBe(29);
    // The server card (SEP-2127) describes identity and transport only; tools are listed at runtime.
    const card = buildMcpServerCardJson() as Record<string, any>;
    expect(card).toMatchObject({ name: "com.openfiliate/openfiliate", version: MCP_SERVER_INFO.version });
    expect(JSON.stringify(card)).not.toContain('"tools"');
    // The MCP Registry entries (mcp-registry/*.json, published with mcp-publisher) say the same as the cards.
    for (const [file, c] of [
      ["server.json", card],
      ["partners.server.json", buildPartnerMcpServerCardJson() as Record<string, any>],
    ] as const) {
      const registry = JSON.parse(readFileSync(new URL(`../mcp-registry/${file}`, import.meta.url), "utf8")) as Record<string, any>;
      expect(registry.$schema).toBe("https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json");
      for (const k of ["name", "version", "title", "description", "websiteUrl", "repository", "icons"]) expect(registry[k], `${file} ${k}`).toEqual(c[k]);
      expect(registry.remotes).toEqual([{ type: "streamable-http", url: c.remotes[0].url }]);
      expect(registry.description.length).toBeLessThanOrEqual(100);
    }
    expect((PLAYGROUND_ENDPOINT_PRESETS.find((p) => p.id === "mcp-tools-list")!.simulatedResponse.body.result as { toolsCount: number }).toolsCount).toBe(tools.length);
    const spec = buildOpenFiliateOpenApiSpec() as unknown as Spec;
    expect(spec.paths["/v1/mcp"]!.post!.summary).toContain(`(${tools.length} tools)`);
  });

  it("lets an agent with only MCP finish setup: no program → program → a test order that earns, on a live connection", async () => {
    const { call, db, signingSecret } = await buildEnv();
    const now = Date.now();
    for (const [id, role] of [["adm_setup_owner", "owner"], ["adm_setup_viewer", "viewer"]]) {
      await db
        .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'X', ?, 1, ?)")
        .bind(id, `${id}@acme.io`, role, now)
        .run();
    }
    const headers = async (sub: string, role: string) => ({
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signPayloadToken({ sub, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret)}`,
    });
    const H = await headers("adm_setup_owner", "owner");
    const V = await headers("adm_setup_viewer", "viewer");
    const mcp = async (name: string, args: Record<string, unknown> = {}, h = H) => {
      const r = await call("/v1/mcp", { method: "POST", headers: h, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      return { status: r.status, json: (await r.json()) as { result?: { isError?: boolean; structuredContent?: any }; error?: unknown } };
    };
    const steps = (r: Awaited<ReturnType<typeof mcp>>) =>
      Object.fromEntries((r.json.result!.structuredContent.setup.steps as Array<{ id: string; done: boolean }>).map((s) => [s.id, s.done]));
    await db.prepare("DELETE FROM programs WHERE org_id = 'org_default'").run();

    // An empty workspace is a starting point, not an error.
    const empty = await mcp("get_integration_status");
    expect(empty.json.result?.isError).toBeFalsy();
    expect(empty.json.result?.structuredContent).toMatchObject({ ready: false, setup: { doneCount: 0, steps: [{ id: "create_program", done: false }] } });

    const prog = await mcp("create_program", { name: "Agent made", primaryLandingUrl: "https://acme.io", currency: "EUR", defaultRateBps: 2000 });
    const programId = prog.json.result!.structuredContent.id as string;
    expect(steps(await mcp("get_integration_status"))).toMatchObject({ create_program: true, test_conversion: false });

    // The connection is live; the order, the partner and the commission are test data only.
    const order = await mcp("run_test_order", { amountMinor: 10_000 });
    expect(order.json.result?.isError, JSON.stringify(order.json)).toBeFalsy();
    expect(order.json.result?.structuredContent).toMatchObject({
      envMode: "test",
      programId,
      partner: { handle: "test-partner", created: true },
      order: { amountMinor: 10_000, currency: "EUR" },
      commission: { amountMinor: 2000, currency: "EUR" },
    });
    for (const table of ["affiliates", "conversions", "commissions"]) {
      const row = await db.prepare(`SELECT COUNT(*) AS n, SUM(env_mode = 'live') AS live FROM ${table} WHERE program_id = ?`).bind(programId).first<{ n: number; live: number }>();
      expect(row, table).toEqual({ n: 1, live: 0 });
    }
    // The checklist's test step is done; the live-only steps are not.
    expect(steps(await mcp("get_integration_status"))).toMatchObject({ test_conversion: true, first_partner: false, first_live_sale: false });

    // Again: the same partner, one more order. A paused test partner stays paused and another is added.
    expect((await mcp("run_test_order")).json.result?.structuredContent.partner).toMatchObject({ handle: "test-partner", created: false });
    await db.prepare("UPDATE affiliates SET status = 'paused' WHERE program_id = ?").bind(programId).run();
    expect((await mcp("run_test_order")).json.result?.structuredContent.partner.handle).toMatch(/^test-partner-[0-9a-f]{6}$/);

    // Refusals change nothing.
    const before = await db.prepare("SELECT COUNT(*) AS n FROM conversions").first<{ n: number }>();
    expect((await mcp("run_test_order", { referralHandle: "nobody" })).json.result?.structuredContent.error.code).toBe("not_found");
    expect((await mcp("run_test_order", { amountMinor: 0 })).json.result?.isError).toBe(true);
    const viewer = await mcp("run_test_order", {}, V);
    expect(viewer.status === 403 || viewer.json.error || viewer.json.result?.isError).toBeTruthy();
    expect(await db.prepare("SELECT COUNT(*) AS n FROM conversions").first<{ n: number }>()).toEqual(before);
  });

  it("runs the new brand tools end to end and keeps them from a read-only member", async () => {
    const { call, db, signingSecret } = await buildEnv();
    const now = Date.now();
    for (const [id, role] of [
      ["adm_as_owner", "owner"],
      ["adm_as_viewer", "viewer"],
    ]) {
      await db
        .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'X', ?, 1, ?)")
        .bind(id, `${id}@acme.io`, role, now)
        .run();
    }
    const jwt = (sub: string, role: string) => signPayloadToken({ sub, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
    const H = { "Content-Type": "application/json", Authorization: `Bearer ${await jwt("adm_as_owner", "owner")}` };
    const V = { "Content-Type": "application/json", Authorization: `Bearer ${await jwt("adm_as_viewer", "viewer")}` };
    const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "Surface", primaryLandingUrl: "https://acme.io" }) })).json()) as { data: { id: string } };
    const programId = prog.data.id;
    const aff = (await (
      await call("/v1/affiliates", { method: "POST", headers: H, body: JSON.stringify({ programId, email: "maya@creator.io", displayName: "Maya", referralHandle: "maya" }) })
    ).json()) as { data: { id: string } };
    const affiliateId = aff.data.id;

    let rpc = 0;
    const mcp = async (name: string, args: Record<string, unknown>, headers = H) => {
      const r = await call("/v1/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }) });
      return { status: r.status, json: (await r.json()) as { result?: { isError?: boolean; structuredContent?: any }; error?: { code: number; message: string } } };
    };

    // A partner wrote in; the agent sees the unread message (and it stays unread).
    await db
      .prepare("INSERT INTO partner_messages (id, org_id, program_id, affiliate_id, sender, body, created_at) VALUES ('pmsg_in_1', 'org_default', ?, ?, 'partner', 'Can I get a custom code?', ?)")
      .bind(programId, affiliateId, now)
      .run();
    const unread = await mcp("list_unread_partner_messages", { programId });
    expect(unread.json.result?.structuredContent.totalUnread).toBe(1);
    expect(unread.json.result?.structuredContent.partners[0].messages[0].body).toBe("Can I get a custom code?");
    expect((await mcp("list_unread_partner_messages", {})).json.result?.structuredContent.totalUnread).toBe(1);

    // Bad input is refused with a code the agent can branch on, and nothing is stored.
    const empty = await mcp("send_partner_message", { affiliateId, body: "  " });
    expect(empty.json.result?.isError).toBe(true);
    expect(empty.json.result?.structuredContent.error).toMatchObject({ code: "invalid_arguments", retryable: false });
    const ghost = await mcp("send_partner_message", { affiliateId: "aff_nope", body: "hi" });
    expect(ghost.json.result?.structuredContent.error.code).toBe("not_found");
    // A real reply is stored, marks the partner's message read, and is audited without its text.
    const sent = await mcp("send_partner_message", { affiliateId, body: "Yes: MAYA25 is yours." });
    expect(sent.json.result?.isError).toBeFalsy();
    expect(sent.json.result?.structuredContent).toMatchObject({ affiliateId, sender: "brand" });
    const thread = (await (await call(`/v1/affiliates/${affiliateId}/messages`, { headers: H })).json()) as { data: Array<{ sender: string; body: string; readAt: number | null }> };
    expect(thread.data.map((m) => m.sender)).toEqual(["partner", "brand"]);
    expect(thread.data[0]!.readAt).not.toBeNull();
    expect((await mcp("list_unread_partner_messages", { programId })).json.result?.structuredContent.totalUnread).toBe(0);
    const audit = await db.prepare("SELECT diff_json FROM audit_logs WHERE action = 'mcp.send_partner_message'").first<{ diff_json: string }>();
    expect(audit?.diff_json ?? "").toContain("characters");
    expect(audit?.diff_json ?? "").not.toContain("MAYA25");

    // Contests: ISO dates accepted; a bad metric names the field to fix.
    const contest = await mcp("create_partner_contest", {
      programId,
      title: "Spring sprint",
      metric: "sales",
      startsAt: "2027-03-01T00:00:00Z",
      endsAt: "2027-03-31T00:00:00Z",
      prizes: [{ rank: 1, label: "$500 bonus" }],
    });
    expect(contest.json.result?.structuredContent).toMatchObject({ title: "Spring sprint", metric: "sales", status: "scheduled", startsAt: Date.parse("2027-03-01T00:00:00Z") });
    const listed = (await (await call(`/v1/programs/${programId}/contests`, { headers: H })).json()) as { data: Array<{ id: string }> };
    expect(listed.data.map((x) => x.id)).toContain(contest.json.result?.structuredContent.id);
    const badMetric = await mcp("create_partner_contest", { programId, title: "X", metric: "clicks", startsAt: "2027-03-01", endsAt: "2027-03-02" });
    expect(badMetric.json.result?.structuredContent.error.code).toBe("invalid_arguments");
    expect(badMetric.json.result?.structuredContent.error.message).toContain("metric");

    // Trademark findings with the monitoring status.
    await db
      .prepare(
        "INSERT INTO trademark_ad_findings (id, org_id, program_id, affiliate_id, keyword, ad_title, ad_url, displayed_url, found_day, found_at) VALUES ('tmf_1', 'org_default', ?, ?, 'acme', 'Acme 50% off', 'https://ad.example/x', 'acme-deals.example', '2026-12-01', ?)",
      )
      .bind(programId, affiliateId, now)
      .run();
    const findings = await mcp("list_trademark_findings", { programId });
    expect(findings.json.result?.structuredContent.monitoring.enabled).toBe(false);
    expect(findings.json.result?.structuredContent.findings[0]).toMatchObject({ affiliateId, keyword: "acme", adTitle: "Acme 50% off" });

    // A viewer sees only the read tools, and a write call is refused with a clear reason.
    const list = (await (await call("/v1/mcp", { method: "POST", headers: V, body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list" }) })).json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const names = list.result.tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["list_unread_partner_messages", "list_trademark_findings"]));
    expect(names).not.toContain("send_partner_message");
    expect(names).not.toContain("create_partner_contest");
    const denied = await mcp("send_partner_message", { affiliateId, body: "hello" }, V);
    expect(denied.status).toBe(403);
    expect(denied.json.error?.code).toBe(-32003);
    expect(denied.json.error?.message).toContain("affiliates:write");
  }, 60_000);
});

describe("REST errors tell an agent what to send instead", () => {
  it("validates required fields with field-level errors instead of failing", async () => {
    const { call, db, signingSecret } = await buildEnv();
    const now = Date.now();
    await db
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_e', 'org_default', 'e@acme.io', 'hash', 'E', 'owner', 1, ?)")
      .bind(now)
      .run();
    const jwt = await signPayloadToken({ sub: "adm_e", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
    const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
    const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "Errs", primaryLandingUrl: "https://acme.io" }) })).json()) as { data: { id: string } };

    const merge = await call("/v1/customers/merge", { method: "POST", headers: H, body: JSON.stringify({ programId: prog.data.id }) });
    expect(merge.status).toBe(400);
    const mergeErr = ((await merge.json()) as { error: { code: string; errors: Array<{ field: string }> } }).error;
    expect(mergeErr.code).toBe("validation_failed");
    expect(mergeErr.errors.map((e) => e.field)).toEqual(["fromExternalId", "toExternalId"]);
    const unknown = await call("/v1/customers/merge", { method: "POST", headers: H, body: JSON.stringify({ programId: prog.data.id, fromExternalId: "a", toExternalId: "b" }) });
    expect(unknown.status).toBe(404);
    expect(((await unknown.json()) as { error: { code: string; message: string } }).error.message).toContain("POST /v1/customers");

    const aff = await call("/v1/affiliates", { method: "POST", headers: H, body: JSON.stringify({ programId: prog.data.id, displayName: "No Email" }) });
    expect(aff.status).toBe(400);
    expect(((await aff.json()) as { error: { errors: Array<{ field: string }> } }).error.errors.map((e) => e.field)).toEqual(["email"]);

    const key = (await (await call("/v1/api-keys", { method: "POST", headers: H, body: JSON.stringify({ keyType: "secret", programId: prog.data.id }) })).json()) as { key: string };
    const redeem = await call("/v1/sdk/coupons/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` },
      body: JSON.stringify({ code: "MAYA20" }),
    });
    expect(redeem.status).toBe(400);
    const redeemBody = (await redeem.json()) as { valid: boolean; error: { code: string; field: string; message: string } };
    expect(redeemBody.valid).toBe(false);
    expect(redeemBody.error).toMatchObject({ code: "validation_failed", field: "customerExternalId" });

    const contest = await call(`/v1/programs/${prog.data.id}/contests`, { method: "POST", headers: H, body: JSON.stringify({ title: "T", metric: "sales", startsAt: "soon" }) });
    expect(contest.status).toBe(400);
    expect(((await contest.json()) as { error: { field: string; message: string } }).error.message).toContain("millisecond timestamps");
  }, 60_000);
});

describe("Agent skills", () => {
  const rendered = Object.fromEntries(OPENFILIATE_AGENT_SKILLS.map((s) => [s.name, s.renderSkillMarkdown()]));

  it("explain signed identify and partner postbacks with the real endpoints", () => {
    const integrate = rendered["openfiliate-integrate"]!;
    for (const s of ["/v1/programs/{programId}/identify-secret", "/v1/programs/{programId}/identify-settings", "identitySignature", "identity_verification_failed", "/v1/sdk/customers/identify"]) {
      expect(integrate, s).toContain(s);
    }
    expect(rendered["openfiliate-mobile-iap"]).toContain("identitySignature");
    const hooks = rendered["openfiliate-webhooks-s2s"]!;
    for (const s of ["/portal/api/postback", "/portal/api/postback/test", "X-OpenFiliate-Signature: v1=", "X-OpenFiliate-Timestamp", "/v1/affiliates/{affiliateId}/postback", "s2sPostbackUrl", "{commission}"]) {
      expect(hooks, s).toContain(s);
    }
    const revops = rendered["openfiliate-revops-mcp"]!;
    for (const tool of ["list_unread_partner_messages", "send_partner_message", "create_partner_contest", "list_trademark_findings"]) expect(revops).toContain(tool);
  });

  it("checked-in skills/ bundles match what the server serves", () => {
    for (const [name, md] of Object.entries(rendered)) {
      const file = readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), "utf8");
      expect(file, `skills/${name}/SKILL.md is out of date: regenerate it from agent-skills.ts`).toBe(md);
      expect(md.split("\n").length).toBeLessThan(300);
      expect(md).toMatch(new RegExp(`^---\\nname: ${name}\\n`));
    }
  });
});
