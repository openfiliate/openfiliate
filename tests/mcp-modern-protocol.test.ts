/**
 * MCP 2026-07-28 (stateless) next to the handshake-based revisions on the same endpoints.
 *
 * - Modern requests carry their version and capabilities in `_meta` and mirror `method` /
 *   `params.name|uri` into `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`; mismatches are 400
 *   `-32020`, unknown versions 400 `-32022` (listing what is supported), missing `_meta` 400 `-32602`,
 *   removed methods 404 `-32601`. Results carry `resultType`, `serverInfo` in `_meta`, and list/read
 *   results `ttlMs` + `cacheScope`. No session id is minted.
 * - Legacy clients (initialize, sessions, batches) behave exactly as before.
 * - Permission errors name the missing scope in a step-up `WWW-Authenticate` challenge.
 * - Server cards (SEP-2127) and the AI Catalog describe both servers consistently with `server/discover`.
 */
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

import { OPENFILIATE_MCP_PROTOCOL_VERSIONS, signPayloadToken } from "../packages/core/src/index.js";
import { ALL_MCP_PROTOCOL_VERSIONS, decodeMcpHeaderValue } from "../packages/api-engine/src/mcp-protocol.js";
import { MCP_SERVER_INFO } from "../packages/api-engine/src/mcp.js";
import { PARTNER_MCP_SERVER_INFO } from "../packages/api-engine/src/partner-mcp.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const MODERN = "2026-07-28";

async function setup() {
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
  const signingSecret = "mcp_modern_protocol_secret_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: signingSecret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  const now = Date.now();
  for (const [id, role] of [
    ["adm_mm_owner", "owner"],
    ["adm_mm_viewer", "viewer"],
  ]) {
    await db
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'X', ?, 1, ?)")
      .bind(id, `${id}@acme.io`, role, now)
      .run();
  }
  const jwt = (sub: string, role: string) => signPayloadToken({ sub, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
  const owner = `Bearer ${await jwt("adm_mm_owner", "owner")}`;
  const viewer = `Bearer ${await jwt("adm_mm_viewer", "viewer")}`;
  const prog = (await (
    await call("/v1/programs", { method: "POST", headers: { "Content-Type": "application/json", Authorization: owner }, body: JSON.stringify({ name: "Modern", primaryLandingUrl: "https://acme.io" }) })
  ).json()) as J;
  return { call, db, sq, owner, viewer, programId: prog.data.id as string, signingSecret };
}

const meta = (version = MODERN, extra: J = {}) => ({
  "io.modelcontextprotocol/protocolVersion": version,
  "io.modelcontextprotocol/clientInfo": { name: "test-client", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
  ...extra,
});

/** A modern POST with the mirrored headers a conforming client sends (overridable per test). */
function modernInit(auth: string | null, method: string, params: J = {}, headerOverrides: Record<string, string | null> = {}, id: number | undefined = 1): RequestInit {
  const name = typeof params.name === "string" ? params.name : typeof params.uri === "string" ? params.uri : null;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": MODERN,
    "Mcp-Method": method,
    ...(name !== null ? { "Mcp-Name": name } : {}),
    ...(auth ? { Authorization: auth } : {}),
  };
  for (const [k, v] of Object.entries(headerOverrides)) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  const body: J = { jsonrpc: "2.0", method, params: { ...params, _meta: params._meta ?? meta() } };
  if (id !== undefined) body.id = id;
  return { method: "POST", headers, body: JSON.stringify(body) };
}

describe("MCP 2026-07-28 on the brand server (/v1/mcp)", () => {
  it("answers server/discover statelessly with versions, capabilities, identity and a cache hint", async () => {
    const { call, owner } = await setup();
    const res = await call("/v1/mcp", modernInit(owner, "server/discover"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Mcp-Session-Id")).toBeNull();
    const body = (await res.json()) as J;
    expect(body.id).toBe(1);
    expect(body.result).toMatchObject({ resultType: "complete", cacheScope: "public" });
    expect(body.result.ttlMs).toBeGreaterThan(0);
    expect(body.result.supportedVersions).toEqual([...ALL_MCP_PROTOCOL_VERSIONS]);
    expect(body.result.supportedVersions[0]).toBe(MODERN);
    expect(body.result.capabilities.tools).toBeDefined();
    expect(body.result.instructions).toContain("integer minor");
    expect(body.result._meta["io.modelcontextprotocol/serverInfo"]).toMatchObject({ name: MCP_SERVER_INFO.name, version: MCP_SERVER_INFO.version });
  });

  it("lists and calls tools with resultType, serverInfo and per-credential cache scope", async () => {
    const { call, owner, programId } = await setup();
    const list = (await (await call("/v1/mcp", modernInit(owner, "tools/list"))).json()) as J;
    expect(list.result).toMatchObject({ resultType: "complete", cacheScope: "private", ttlMs: 300_000 });
    expect(list.result.tools.length).toBeGreaterThan(10);
    // Deterministic order (prompt-cache friendly): the same list twice.
    const again = (await (await call("/v1/mcp", modernInit(owner, "tools/list"))).json()) as J;
    expect(again.result.tools.map((t: J) => t.name)).toEqual(list.result.tools.map((t: J) => t.name));

    const res = await call("/v1/mcp", modernInit(owner, "tools/call", { name: "list_programs", arguments: {} }));
    expect(res.status).toBe(200);
    const out = (await res.json()) as J;
    expect(out.result.resultType).toBe("complete");
    expect(out.result.structuredContent.programs.map((p: J) => p.id)).toContain(programId);
    expect(out.result._meta["io.modelcontextprotocol/serverInfo"].name).toBe(MCP_SERVER_INFO.name);
    expect(out.result.ttlMs).toBeUndefined(); // tool results are not cacheable

    // A tool that fails is still a result (isError) the model can read.
    const bad = (await (await call("/v1/mcp", modernInit(owner, "tools/call", { name: "search_partners", arguments: { program_id: "x" } }))).json()) as J;
    expect(bad.result.isError).toBe(true);
    expect(bad.result.resultType).toBe("complete");

    // Playbooks are the same for everyone (public); workspace data is never cached.
    const skill = (await (await call("/v1/mcp", modernInit(owner, "resources/read", { uri: "skill://index.json" }))).json()) as J;
    expect(skill.result.cacheScope).toBe("public");
    const programs = (await (await call("/v1/mcp", modernInit(owner, "resources/read", { uri: "openfiliate://programs" }))).json()) as J;
    expect(programs.result).toMatchObject({ cacheScope: "private", ttlMs: 0 });
  });

  it("accepts a Base64-encoded Mcp-Name and rejects headers that disagree with the body", async () => {
    const { call, owner } = await setup();
    const encoded = `=?base64?${btoa("list_programs")}?=`;
    expect(decodeMcpHeaderValue(encoded)).toBe("list_programs");
    expect((await call("/v1/mcp", modernInit(owner, "tools/call", { name: "list_programs", arguments: {} }, { "Mcp-Name": encoded }))).status).toBe(200);

    const cases: Array<[string, Record<string, string | null>]> = [
      ["name mismatch", { "Mcp-Name": "grant_manual_bonus" }],
      ["missing Mcp-Name", { "Mcp-Name": null }],
      ["missing Mcp-Method", { "Mcp-Method": null }],
      ["method mismatch", { "Mcp-Method": "tools/list" }],
      ["version header mismatch", { "MCP-Protocol-Version": "2025-11-25" }],
      ["bad base64", { "Mcp-Name": "=?base64?%%%?=" }],
    ];
    for (const [label, overrides] of cases) {
      const res = await call("/v1/mcp", modernInit(owner, "tools/call", { name: "list_programs", arguments: {} }, overrides));
      const body = (await res.json()) as J;
      expect(`${label}: ${res.status} ${body.error?.code}`).toBe(`${label}: 400 -32020`);
    }
  });

  it("refuses unknown versions with the supported list, malformed _meta, removed methods and batches", async () => {
    const { call, owner } = await setup();
    const future = await call(
      "/v1/mcp",
      modernInit(owner, "tools/list", { _meta: meta("2099-01-01") }, { "MCP-Protocol-Version": "2099-01-01" }),
    );
    expect(future.status).toBe(400);
    const fb = (await future.json()) as J;
    expect(fb.error).toMatchObject({ code: -32022, data: { requested: "2099-01-01" } });
    expect(fb.error.data.supported).toContain(MODERN);
    expect(fb.error.data.supported).toContain("2025-11-25");

    const noCaps = await call("/v1/mcp", modernInit(owner, "tools/list", { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN } }));
    expect(noCaps.status).toBe(400);
    expect(((await noCaps.json()) as J).error.code).toBe(-32602);

    // The header alone says 2026-07-28 but the body has no _meta: malformed, not legacy.
    const noMeta = await call("/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: owner, "MCP-Protocol-Version": MODERN, "Mcp-Method": "tools/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(noMeta.status).toBe(400);
    expect(((await noMeta.json()) as J).error.code).toBe(-32602);

    const ping = await call("/v1/mcp", modernInit(owner, "ping"));
    expect(ping.status).toBe(404);
    expect(((await ping.json()) as J).error.code).toBe(-32601);

    const batch = await call("/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: owner, "MCP-Protocol-Version": MODERN, "Mcp-Method": "tools/list" },
      body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: meta() } }]),
    });
    expect(batch.status).toBe(400);
  });

  it("challenges unauthenticated and under-scoped calls in a way OAuth clients can act on", async () => {
    const { call, viewer, programId } = await setup();
    const anon = await call("/v1/mcp", modernInit(null, "tools/list"));
    expect(anon.status).toBe(401);
    expect(anon.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
    expect(((await anon.json()) as J).error.code).toBe(-31001); // outside the retired -32000…-32019 range

    const modernDenied = await call("/v1/mcp", modernInit(viewer, "tools/call", { name: "create_program", arguments: { name: "Nope" } }));
    expect(modernDenied.status).toBe(403);
    expect(modernDenied.headers.get("WWW-Authenticate")).toMatch(/error="insufficient_scope", scope="programs:write"/);
    const md = (await modernDenied.json()) as J;
    expect(md.error).toMatchObject({ code: -31003, data: { code: "insufficient_scope", requiredScope: "programs:write" } });

    // Legacy clients get the same challenge with their familiar code.
    const legacyDenied = await call("/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: viewer },
      body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "mint_creator_coupon", arguments: { programId } } }),
    });
    expect(legacyDenied.status).toBe(403);
    expect(legacyDenied.headers.get("WWW-Authenticate")).toContain('error="insufficient_scope"');
    expect(((await legacyDenied.json()) as J).error.code).toBe(-32003);
  });

  it("keeps the initialize handshake, sessions and batches for earlier protocol versions", async () => {
    const { call, owner } = await setup();
    const init = await call("/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: owner, Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "legacy", version: "1" } } }),
    });
    expect(init.status).toBe(200);
    expect(init.headers.get("Mcp-Session-Id")).toBeTruthy();
    const ib = (await init.json()) as J;
    expect(ib.result.protocolVersion).toBe("2025-11-25");
    expect(ib.result.resultType).toBeUndefined();
    expect(ib.result.serverInfo).toMatchObject({ name: MCP_SERVER_INFO.name, version: MCP_SERVER_INFO.version });
    // A legacy client that asks for the new revision in initialize still gets a handshake version.
    const newer = (await (
      await call("/v1/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: owner },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: MODERN, capabilities: {} } }),
      })
    ).json()) as J;
    expect(newer.result.protocolVersion).toBe("2025-11-25");

    const batch = await call("/v1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: owner, "MCP-Protocol-Version": "2025-03-26" },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]),
    });
    expect(batch.status).toBe(200);
    const bb = (await batch.json()) as J[];
    expect(bb).toHaveLength(2);
    expect(bb[1]!.result.tools.length).toBeGreaterThan(10);
    expect(bb[1]!.result.resultType).toBeUndefined();

    // A client that picked a handshake version from server/discover's list and sends it in _meta is served as legacy.
    const pickedLegacy = await call("/v1/mcp", modernInit(owner, "tools/list", { _meta: meta("2025-11-25") }, { "MCP-Protocol-Version": "2025-11-25" }));
    expect(pickedLegacy.status).toBe(200);
    expect(((await pickedLegacy.json()) as J).result.tools.length).toBeGreaterThan(10);
  });
});

describe("MCP 2026-07-28 on the partner server (/portal/mcp)", () => {
  it("validates modern requests before authenticating and challenges with an application error code", async () => {
    const { call } = await setup();
    const mismatch = await call("/portal/mcp", modernInit(null, "tools/call", { name: "get_my_earnings", arguments: {} }, { "Mcp-Name": "request_payout" }));
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as J).error.code).toBe(-32020);
    const anon = await call("/portal/mcp", modernInit(null, "server/discover"));
    expect(anon.status).toBe(401);
    expect(anon.headers.get("WWW-Authenticate")).toContain("/.well-known/oauth-protected-resource/portal/mcp");
    expect(((await anon.json()) as J).error.code).toBe(-31001);
  });

  it("serves discover and tools to a signed-in partner without a session", async () => {
    const { call, sq, programId } = await setup();
    const joined = (await (
      await call("/portal/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ programId, email: "maya@creator.io", displayName: "Maya", password: "correct-horse-battery" }),
      })
    ).json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(joined.affiliateId);
    const auth = `Bearer ${joined.token}`;
    const disc = await call("/portal/mcp", modernInit(auth, "server/discover"));
    expect(disc.status).toBe(200);
    expect(disc.headers.get("Mcp-Session-Id")).toBeNull();
    const db = (await disc.json()) as J;
    expect(db.result._meta["io.modelcontextprotocol/serverInfo"]).toMatchObject({ name: PARTNER_MCP_SERVER_INFO.name, version: PARTNER_MCP_SERVER_INFO.version });
    const tools = (await (await call("/portal/mcp", modernInit(auth, "tools/list"))).json()) as J;
    expect(tools.result).toMatchObject({ resultType: "complete", cacheScope: "private" });
    const earnings = (await (await call("/portal/mcp", modernInit(auth, "tools/call", { name: "get_my_earnings", arguments: {} }))).json()) as J;
    expect(earnings.result.resultType).toBe("complete");
    expect(earnings.result.isError).toBeFalsy();
  });
});

describe("Server cards and AI Catalog (SEP-2127)", () => {
  it("describe both servers under the instance's own namespace, consistent with server/discover", async () => {
    const { call } = await setup();
    const res = await call("/v1/mcp/server-card");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("application/mcp-server-card+json");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const card = (await res.json()) as J;
    expect(card.$schema).toBe("https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json");
    expect(card.name).toMatch(/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
    expect(card.name).toBe("io.acme.aff/openfiliate"); // a self-hosted instance never claims com.openfiliate
    expect(card.version).toBe(MCP_SERVER_INFO.version);
    expect(card.description.length).toBeLessThanOrEqual(100);
    expect(card.remotes[0]).toMatchObject({ type: "streamable-http", url: "https://aff.acme.io/v1/mcp" });
    expect(card.remotes[0].supportedProtocolVersions).toEqual([...OPENFILIATE_MCP_PROTOCOL_VERSIONS]);
    expect([...OPENFILIATE_MCP_PROTOCOL_VERSIONS]).toEqual([...ALL_MCP_PROTOCOL_VERSIONS]);
    // The card names no tools (they are listed at runtime).
    expect(JSON.stringify(card)).not.toContain("list_programs");

    const partner = (await (await call("/portal/mcp/server-card")).json()) as J;
    expect(partner).toMatchObject({ name: "io.acme.aff/partners", version: PARTNER_MCP_SERVER_INFO.version });
    expect(partner.remotes[0].url).toBe("https://aff.acme.io/portal/mcp");

    const catRes = await call("/.well-known/ai-catalog.json");
    expect(catRes.headers.get("Content-Type")).toContain("application/ai-catalog+json");
    const catalog = (await catRes.json()) as J;
    expect(catalog.specVersion).toBe("1.0");
    expect(catalog.entries.map((e: J) => e.url)).toEqual(["https://aff.acme.io/v1/mcp/server-card", "https://aff.acme.io/portal/mcp/server-card"]);
    for (const e of catalog.entries) expect(e.type).toBe("application/mcp-server-card+json");

    // The well-known paths used before SEP-2127 serve the same card.
    expect(((await (await call("/.well-known/mcp/server-card.json")).json()) as J).name).toBe(card.name);
  });
});

describe("REST auth challenges (RFC 6750 / RFC 9728)", () => {
  it("challenges every 401, says invalid_token only when credentials were sent, and names a missing scope", async () => {
    const { call, db, owner, programId } = await setup();
    const anon = await call("/v1/programs");
    expect(anon.status).toBe(401);
    expect(anon.headers.get("WWW-Authenticate")).toBe('Bearer realm="OpenFiliate API"');
    const bad = await call("/v1/programs", { headers: { Authorization: "Bearer of_sk_test_not_a_real_key_000000" } });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("WWW-Authenticate")).toBe('Bearer realm="OpenFiliate API", error="invalid_token"');

    // A key without the scope: 403 with the scope in a header and a field (not only in prose).
    const keyRes = await call("/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: owner },
      body: JSON.stringify({ keyType: "secret", name: "ro", scopes: ["programs:read"], envMode: "live" }),
    });
    const keyJson = (await keyRes.json()) as J;
    const readOnlyKey = String(keyJson.data?.key ?? keyJson.key ?? keyJson.data?.secret ?? "");
    expect(readOnlyKey.startsWith("of_sk_")).toBe(true);
    const denied = await call("/v1/affiliates", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${readOnlyKey}` },
      body: JSON.stringify({ programId, email: "x@creator.io", displayName: "X" }),
    });
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as J;
    expect(deniedBody.error).toMatchObject({ code: "insufficient_api_key_scope", required_scope: "affiliates:write" });
    expect(denied.headers.get("WWW-Authenticate")).toBe('Bearer realm="OpenFiliate API", error="insufficient_scope", scope="affiliates:write"');
    void db;
  });

  it("builds challenges from the error alone", async () => {
    const { buildRestAuthChallenge, requiredScopeFromMessage } = await import("../packages/api-engine/src/routes.js");
    expect(requiredScopeFromMessage("This API key doesn't have the 'affiliates:write' scope this request needs.")).toBe("affiliates:write");
    expect(
      buildRestAuthChallenge({
        status: 403,
        code: "insufficient_api_key_scope",
        sentCredentials: true,
        requiredScope: "affiliates:write",
        resourceMetadataUrl: "https://app.openfiliate.com/.well-known/oauth-protected-resource/v1",
      }),
    ).toBe('Bearer realm="OpenFiliate API", error="insufficient_scope", scope="affiliates:write", resource_metadata="https://app.openfiliate.com/.well-known/oauth-protected-resource/v1"');
    expect(buildRestAuthChallenge({ status: 403, code: "forbidden_insufficient_role", sentCredentials: true, requiredScope: null, resourceMetadataUrl: null })).toBeNull();
    expect(buildRestAuthChallenge({ status: 401, code: "unauthorized", sentCredentials: false, requiredScope: null, resourceMetadataUrl: 'https://x" injected' })).toBe(
      'Bearer realm="OpenFiliate API"',
    );
  });
});

describe("Rest of the agent surface: API root, problem details, quoted idempotency keys, docs and setup tools", () => {
  it("answers GET /v1 publicly with where everything is", async () => {
    const { call } = await setup();
    const res = await call("/v1");
    expect(res.status).toBe(200);
    expect(res.headers.get("Link")).toContain('rel="service-desc"');
    const body = (await res.json()) as J;
    expect(body.object).toBe("api_root");
    expect(body.links).toMatchObject({ openapi: "https://aff.acme.io/openapi.json", mcp: "https://aff.acme.io/v1/mcp", mcpServerCard: "https://aff.acme.io/v1/mcp/server-card" });
  });

  it("returns RFC 9457 problem details when asked, and the usual envelope otherwise", async () => {
    const { call, owner } = await setup();
    const res = await call("/v1/conversions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: owner, Accept: "application/problem+json" }, body: JSON.stringify({}) });
    expect(res.status).toBe(400);
    expect(res.headers.get("Content-Type")).toContain("application/problem+json");
    const p = (await res.json()) as J;
    expect(p).toMatchObject({ title: "validation_failed", status: 400, instance: "/v1/conversions", code: "validation_failed" });
    expect(p.type).toBe("https://docs.openfiliate.com/errors#validation_failed");
    expect(p.errors.map((e: J) => e.pointer)).toContain("#/customerExternalId");
    expect(typeof p.request_id).toBe("string");
    const plain = await call("/v1/conversions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: owner }, body: JSON.stringify({}) });
    expect(plain.headers.get("Content-Type")).toContain("application/json");
    expect(((await plain.json()) as J).error.code).toBe("validation_failed");
    // JSON preferred over problem+json: the envelope.
    const pref = await call("/v1/programs", { headers: { Accept: "application/json, application/problem+json;q=0.5" } });
    expect(pref.headers.get("Content-Type")).toContain("application/json");
  });

  it("treats a quoted Idempotency-Key (the draft's sf-string) as the same key", async () => {
    const { call, owner } = await setup();
    const body = JSON.stringify({ name: "Quoted", primaryLandingUrl: "https://acme.io" });
    const a = (await (await call("/v1/programs", { method: "POST", headers: { "Content-Type": "application/json", Authorization: owner, "Idempotency-Key": "quoted-key-1" }, body })).json()) as J;
    const replay = await call("/v1/programs", { method: "POST", headers: { "Content-Type": "application/json", Authorization: owner, "Idempotency-Key": '"quoted-key-1"' }, body });
    expect(replay.headers.get("Idempotent-Replayed")).toBe("true");
    expect(((await replay.json()) as J).data.id).toBe(a.data.id);
  });

  it("searches the docs and reads a page, and reports setup status as a tool", async () => {
    const { call, owner, programId } = await setup();
    const tool = async (name: string, args: J) =>
      ((await (await call("/v1/mcp", { method: "POST", headers: { "Content-Type": "application/json", Authorization: owner }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()) as J).result;
    const found = await tool("search_docs", { query: "verify webhook signature", limit: 3 });
    expect(found.isError).toBeFalsy();
    expect(found.structuredContent.results.length).toBeGreaterThan(0);
    expect(found.structuredContent.results[0].markdownUrl).toMatch(/^https:\/\/aff\.acme\.io\/docs\/[a-z0-9-]+\.md$/);
    const page = await tool("search_docs", { guide: found.structuredContent.results[0].guide });
    expect(page.structuredContent.markdown).toContain("# ");
    const bad = await tool("search_docs", { guide: "no-such-page" });
    expect(bad.isError).toBe(true);
    const status = await tool("get_integration_status", { programId });
    expect(status.isError).toBeFalsy();
    expect(status.structuredContent.program.id).toBe(programId);
    expect(Array.isArray(status.structuredContent.checks)).toBe(true);
  });
});
