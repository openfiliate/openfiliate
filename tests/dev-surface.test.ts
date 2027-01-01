/**
 * Developer & agent surface: request ids and documented error bodies, credential introspection
 * (`GET /v1/whoami`) for the CLI, and the MCP onboarding surface (integration status resource,
 * `set-up-tracking` prompt, actionable tool errors, explicit test/live mode).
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

import { apiErrorHint, docTableRowAnchors, getDocGuideById, signPayloadToken } from "../packages/core/src/index.js";
import { buildOpenFiliateOpenApiSpec } from "../packages/core/src/openapi-spec.js";
import { resolveRequiredPermission } from "../packages/api-engine/src/extended-routes.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

async function buildEnv() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
    listEligiblePayables: async () => [],
  };
  const signingSecret = "dev_surface_secret_with_32_bytes!!!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: signingSecret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const raw = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await raw(path, init);
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {
      json = {};
    }
    return { status: res.status, headers: res.headers, json };
  };

  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_dev_owner', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_dev_owner", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
  const owner = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const prog = await call("/v1/programs", { method: "POST", headers: owner, body: JSON.stringify({ name: "Dev Surface", primaryLandingUrl: "https://acme.io" }) });
  const prog2 = await call("/v1/programs", { method: "POST", headers: owner, body: JSON.stringify({ name: "Second", primaryLandingUrl: "https://two.acme.io" }) });
  const programId = prog.json.data.id as string;
  const program2Id = prog2.json.data.id as string;
  const mintKey = async (body: Record<string, unknown>) => {
    const r = await call("/v1/api-keys", { method: "POST", headers: owner, body: JSON.stringify({ label: "k", ...body }) });
    if (r.status !== 201) throw new Error(`key mint failed ${r.status} ${JSON.stringify(r.json)}`);
    return r.json.fullKey as string;
  };
  return { call, raw, owner, programId, program2Id, mintKey };
}

const bearer = (k: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${k}` });

describe("request ids and documented error bodies", () => {
  it("puts X-Request-Id on every response and request_id + doc_url on /v1 errors", async () => {
    const { call, owner } = await buildEnv();
    const okRes = await call("/v1/programs", { headers: owner });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get("X-Request-Id")).toMatch(/^req_/);

    const unauth = await call("/v1/programs");
    expect(unauth.status).toBe(401);
    const rid = unauth.headers.get("X-Request-Id");
    expect(rid).toBeTruthy();
    expect(unauth.json.error.code).toBeTypeOf("string");
    expect(unauth.json.error.request_id).toBe(rid);
    expect(unauth.json.error.doc_url).toBe(`https://docs.openfiliate.com/errors#${unauth.json.error.code}`);

    const missing = await call("/v1/no-such-route", { headers: owner });
    expect(missing.status).toBe(404);
    expect(missing.json.error.doc_url).toBe("https://docs.openfiliate.com/errors#not_found");
  });

  it("tells a client what to do next and whether a retry can work", async () => {
    const { call, owner } = await buildEnv();
    const unauth = await call("/v1/programs");
    expect(unauth.json.error).toMatchObject({ retryable: false, next_step: expect.stringContaining("Authorization: Bearer") });
    const route = await call("/v1/no-such-route", { headers: owner });
    expect(route.json.error).toMatchObject({ retryable: false, next_step: expect.stringContaining("/openapi.json") });
    const problem = await call("/v1/programs", { headers: { Accept: "application/problem+json" } });
    expect(problem.json).toMatchObject({ status: 401, retryable: false, next_step: expect.any(String) });
  });

  it("warns when a sale is accepted but probably not as meant", async () => {
    const { call, owner, programId } = await buildEnv();
    const partner = await call("/v1/affiliates", { method: "POST", headers: owner, body: JSON.stringify({ programId, email: "maya@example.com", displayName: "Maya", referralHandle: "maya", autoApprove: true }) });
    expect(partner.status).toBe(201);
    const sale = (order: string, extra: Record<string, unknown>) =>
      call("/v1/conversions", { method: "POST", headers: owner, body: JSON.stringify({ programId, externalOrderId: order, customerExternalId: `cus_${order}`, currency: "USD", ...extra }) });
    const codes = (r: { json: { warnings?: Array<{ code: string }> } }) => (r.json.warnings ?? []).map((w) => w.code);

    const good = await sale("o1", { amountMinor: 4900, referralHandle: "maya" });
    expect(good.status).toBe(201);
    expect(good.json.attributed).toBe(true);
    expect(good.json.warnings).toBeUndefined();
    const repeat = await sale("o1", { amountMinor: 4900, referralHandle: "maya" });
    expect(repeat.status).toBe(200);
    expect(repeat.json.warnings).toBeUndefined();
    expect(codes(await sale("o1", { amountMinor: 9900, referralHandle: "maya" }))).toEqual(["duplicate_with_different_amount"]);
    expect(codes(await sale("o2", { amount: 4900, referralHandle: "maya" }))).toEqual(["amount_missing"]);
    expect(codes(await sale("o3", { amountMinor: 4900, referralHandle: "nobody" }))).toEqual(["unknown_referral_handle"]);
  });

  it("takes the advice from the error-codes page, as plain text", () => {
    expect(apiErrorHint("invalid_api_key", 401)).toEqual({ retryable: false, next_step: "Create a new key under Settings → Developers." });
    expect(apiErrorHint("rate_limited", 429, 30).retryable).toBe(true);
    expect(apiErrorHint("idempotency_in_progress", 409, 5).retryable).toBe(true);
    expect(apiErrorHint("idempotency_key_reused", 422).retryable).toBe(false);
    expect(apiErrorHint("some_new_code", 503, 30)).toEqual({ retryable: true, next_step: "Wait 30 seconds, then send the same request again with the same Idempotency-Key." });
    // Every documented fix reads as plain text: no Markdown marks, placeholders or in-app links left over.
    for (const section of getDocGuideById("errors").sections) {
      for (const row of section.table?.rows ?? []) {
        for (const code of docTableRowAnchors(section.table!, row)) {
          const step = apiErrorHint(code, 400).next_step;
          expect(step, code).not.toMatch(/`|\*\*|\]\(|\{\{|guide:/);
          expect(step.length, code).toBeGreaterThan(8);
        }
      }
    }
  });

  it("keeps a plain caller-supplied request id and replaces a malformed one", async () => {
    const { call, owner } = await buildEnv();
    const kept = await call("/v1/programs", { headers: { ...owner, "X-Request-Id": "cli-7f3a9c21" } });
    expect(kept.headers.get("X-Request-Id")).toBe("cli-7f3a9c21");
    const replaced = await call("/v1/programs", { headers: { ...owner, "X-Request-Id": "bad id\twith spaces" } });
    expect(replaced.headers.get("X-Request-Id")).toMatch(/^req_/);
  });

  it("leaves non-/v1 error bodies as they were (portal contract unchanged)", async () => {
    const { call } = await buildEnv();
    const r = await call("/portal/api/me");
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.headers.get("X-Request-Id")).toBeTruthy();
    if (r.json.error && typeof r.json.error === "object") expect(r.json.error.doc_url).toBeUndefined();
  });
});

describe("GET /v1/whoami", () => {
  it("needs no specific scope, but does need a valid credential", async () => {
    expect(resolveRequiredPermission("GET", "/v1/whoami")).toBeUndefined();
    expect(resolveRequiredPermission("POST", "/v1/whoami")).toBe("programs:write");
    const { call } = await buildEnv();
    const anon = await call("/v1/whoami");
    expect(anon.status).toBe(401);
    const bogus = await call("/v1/whoami", { headers: bearer("of_sk_test_notarealkey000000000000") });
    expect(bogus.status).toBe(401);
    expect(bogus.json.error.code).toBe("invalid_api_key");
  });

  it("describes a test secret key: workspace, mode, programs, publishable key and URLs", async () => {
    const { call, mintKey, programId, program2Id } = await buildEnv();
    const sk = await mintKey({ keyType: "secret", envMode: "test" });
    expect(sk.startsWith("of_sk_test_")).toBe(true);
    await mintKey({ keyType: "publishable", envMode: "test", programId });
    const r = await call("/v1/whoami", { headers: bearer(sk) });
    expect(r.status).toBe(200);
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    expect(r.json).toMatchObject({
      object: "whoami",
      org: { id: "org_default" },
      mode: "test",
      credential: { type: "secret_key", mode: "test", programId: null, scopes: ["*"] },
      // Two programs: neither is "the default", and no one brand's browser key is handed out as the workspace's.
      defaultProgramId: null,
      publishableKey: null,
      links: { api: "https://aff.acme.io/v1", mcp: "https://aff.acme.io/v1/mcp", openapi: "https://aff.acme.io/openapi.json" },
    });
    expect(r.json.programs.map((p: J) => p.id)).toEqual([programId, program2Id]);
    expect(r.json.notice).toMatch(/Test mode/);
    // The secret itself is never echoed back.
    expect(JSON.stringify(r.json)).not.toContain(sk);
  });

  it("a program-scoped, read-only key only sees its own program; a key without programs:read sees none", async () => {
    const { call, mintKey, program2Id } = await buildEnv();
    const scoped = await mintKey({ keyType: "secret", envMode: "live", programId: program2Id, scopes: ["programs:read"] });
    const r = await call("/v1/whoami", { headers: bearer(scoped) });
    expect(r.status).toBe(200);
    expect(r.json.credential).toMatchObject({ programId: program2Id, scopes: ["programs:read"], mode: "live" });
    expect(r.json.programs.map((p: J) => p.id)).toEqual([program2Id]);
    expect(r.json.defaultProgramId).toBe(program2Id);
    expect(r.json.notice).toBeUndefined();

    const writeOnly = await mintKey({ keyType: "secret", envMode: "live", scopes: ["conversions:write"] });
    const w = await call("/v1/whoami", { headers: bearer(writeOnly) });
    expect(w.status).toBe(200);
    expect(w.json.programs).toEqual([]);
    // ...and that key still can't list programs directly.
    expect((await call("/v1/programs", { headers: bearer(writeOnly) })).status).toBe(403);
  });

  it("is documented in OpenAPI with no scope, and errors document doc_url/request_id", () => {
    const spec = buildOpenFiliateOpenApiSpec() as J;
    const op = spec.paths["/v1/whoami"].get;
    expect(op.operationId).toBe("whoami");
    expect(op["x-required-scope"]).toBeUndefined();
    expect(op.responses["200"].content["application/json"].example.object).toBe("whoami");
    const errProps = spec.components.schemas.ErrorEnvelope.properties.error.properties;
    expect(errProps.doc_url).toBeTruthy();
    expect(errProps.request_id).toBeTruthy();
    expect(spec.servers.some((s: J) => s.url === "https://{host}")).toBe(true);
  });
});

describe("MCP onboarding surface", () => {
  const rpc = (method: string, params: Record<string, unknown> = {}) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

  it("advertises the right protected-resource metadata for /mcp and /v1/mcp", async () => {
    const { raw } = await buildEnv();
    const a = await raw("/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: rpc("tools/list") });
    expect(a.status).toBe(401);
    expect(a.headers.get("WWW-Authenticate")).toContain('resource_metadata="https://aff.acme.io/.well-known/oauth-protected-resource/mcp"');
    const b = await raw("/v1/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: rpc("tools/list") });
    expect(b.headers.get("WWW-Authenticate")).toContain('resource_metadata="https://aff.acme.io/.well-known/oauth-protected-resource"');
  });

  it("returns integration status with the real publishable key and snippets, in the key's mode", async () => {
    const { call, mintKey, programId } = await buildEnv();
    const sk = await mintKey({ keyType: "secret", envMode: "test" });
    const pk = await mintKey({ keyType: "publishable", envMode: "test", programId });
    const list = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("resources/list") });
    expect(list.json.result.resources.map((r: J) => r.uri)).toContain("openfiliate://integration-status");

    const read = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("resources/read", { uri: `openfiliate://programs/${programId}/integration-status` }) });
    const status = JSON.parse(read.json.result.contents[0].text) as J;
    expect(status).toMatchObject({ envMode: "test", testMode: true, publishableKey: pk, program: { id: programId } });
    expect(status.snippets.html).toBe(`<script async src="https://aff.acme.io/t/of.js" data-key="${pk}"></script>`);
    expect(status.snippets.serverConversion).toContain(`"https://aff.acme.io/v1/conversions"`);
    expect(status.snippets.serverConversion).toContain("Idempotency-Key");
    expect(status.ready).toBe(false);
    expect(status.nextSteps.length).toBeGreaterThan(0);
    expect(JSON.stringify(status)).not.toContain(sk);

    const foreign = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("resources/read", { uri: "openfiliate://programs/prg_nope/integration-status" }) });
    expect(foreign.json.error.message).toMatch(/list_programs/);
  });

  it("set-up-tracking prompt embeds the workspace's real values for the credential's mode", async () => {
    const { call, mintKey, programId } = await buildEnv();
    const live = await mintKey({ keyType: "secret", envMode: "live" });
    const prompts = await call("/v1/mcp", { method: "POST", headers: bearer(live), body: rpc("prompts/list") });
    expect(prompts.json.result.prompts.map((p: J) => p.name)).toContain("set-up-tracking");
    const got = await call("/v1/mcp", { method: "POST", headers: bearer(live), body: rpc("prompts/get", { name: "set-up-tracking", arguments: { programId, stack: "nextjs-stripe" } }) });
    const text = got.json.result.messages[0].content.text as string;
    expect(text).toContain(programId);
    expect(text).toContain("Mode: LIVE");
    // A new program gets a live browser key; the snippet uses it, never a placeholder.
    expect(text).toMatch(/data-key=\\"of_pk_live_[0-9a-f]+\\"/);
    expect(text).not.toContain(live);

    // A test key gets the test-mode browser key, never the live one.
    const testKey = await mintKey({ keyType: "secret", envMode: "test" });
    const t = await call("/v1/mcp", { method: "POST", headers: bearer(testKey), body: rpc("prompts/get", { name: "set-up-tracking", arguments: { programId } }) });
    const ttext = t.json.result.messages[0].content.text as string;
    expect(ttext).toContain("Mode: TEST");
    expect(ttext).toMatch(/data-key=\\"of_pk_test_/);
    expect(ttext).not.toMatch(/of_pk_live_[0-9a-f]/);
    expect(text).toContain("<target_stack>nextjs-stripe</target_stack>");
  });

  it("list_programs states the mode; tool errors carry a machine-readable next step", async () => {
    const { call, mintKey } = await buildEnv();
    const sk = await mintKey({ keyType: "secret", envMode: "test" });
    const lp = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("tools/call", { name: "list_programs", arguments: {} }) });
    expect(lp.json.result.structuredContent.envMode).toBe("test");

    const bad = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("tools/call", { name: "search_partners", arguments: { programId: "prg_missing" } }) });
    expect(bad.json.result.isError).toBe(true);
    expect(bad.json.result.structuredContent.error).toMatchObject({ code: "not_found", retryable: false });
    expect(bad.json.result.structuredContent.error.nextStep).toMatch(/list_programs/);
    expect(bad.json.result.content[0].text).toMatch(/Next step:/);

    const typo = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("tools/call", { name: "search_partners", arguments: { program_id: "x" } }) });
    expect(typo.json.result.structuredContent.error.code).toBe("invalid_arguments");
    expect(typo.json.result.structuredContent.error.nextStep).toMatch(/inputSchema/);
  });

  it("server instructions explain test vs live mode and the onboarding entry point", async () => {
    const { call, mintKey } = await buildEnv();
    const sk = await mintKey({ keyType: "secret", envMode: "test" });
    const init = await call("/v1/mcp", { method: "POST", headers: bearer(sk), body: rpc("initialize", { protocolVersion: "2025-11-25" }) });
    const instructions = init.json.result.instructions as string;
    expect(instructions).toMatch(/Test vs live mode/);
    expect(instructions).toContain("set-up-tracking");
    expect(instructions).toContain("openfiliate://integration-status");
  });
});

describe("Self-host console developer quickstart", () => {
  it("gives key-based MCP and CLI setup that never embeds a secret", async () => {
    const { buildSelfHostMcpSetup, buildSelfHostCliLogin } = await import("../packages/web-app/src/pages/console/DeveloperQuickstartCard.tsx");
    const s = buildSelfHostMcpSetup("https://aff.acme.io/v1/mcp");
    expect(s.claudeCode).toBe('claude mcp add --transport http openfiliate https://aff.acme.io/v1/mcp --header "Authorization: Bearer $OPENFILIATE_SECRET_KEY"');
    expect(JSON.parse(s.json)).toEqual({ mcpServers: { openfiliate: { url: "https://aff.acme.io/v1/mcp", headers: { Authorization: "Bearer ${OPENFILIATE_SECRET_KEY}" } } } });
    expect(buildSelfHostCliLogin("https://aff.acme.io")).toBe("npx @openfiliate/cli@latest login --url https://aff.acme.io --api-key -");
  });

  it("has every quickstart string in all 10 web-app locales with matching placeholders", async () => {
    const fs = await import("node:fs");
    const read = (loc: string) => JSON.parse(fs.readFileSync(new URL(`../packages/web-app/src/locales/${loc}.json`, import.meta.url), "utf8")).devQuickstart as Record<string, string>;
    const en = read("en");
    const src = fs.readFileSync(new URL("../packages/web-app/src/pages/console/DeveloperQuickstartCard.tsx", import.meta.url), "utf8");
    for (const m of src.matchAll(/"devQuickstart\.([A-Za-z]+)"/g)) expect(en[m[1]!], m[1]).toBeTruthy();
    const vars = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join(",");
    for (const loc of ["de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"]) {
      const tr = read(loc);
      expect(Object.keys(tr).sort(), loc).toEqual(Object.keys(en).sort());
      for (const k of Object.keys(en)) expect(vars(tr[k]!), `${loc}.${k}`).toBe(vars(en[k]!));
    }
  });
});
