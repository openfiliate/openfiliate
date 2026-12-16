/**
 * The OpenAPI document describes what the API really returns, and bad input never crashes it.
 *
 * - For every operation in OPENAPI_RESPONSE_SCHEMAS, a real response from the self-hosted app is
 *   validated against the schema the spec publishes (types, required fields, nullability, items).
 * - Every documented /v1 route answers an empty or minimal body with a 4xx that says what to fix,
 *   never a 500 (a missing `customerExternalId` on a sale used to crash with internal_error).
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

import { OPENAPI_RESPONSE_SCHEMAS, signPayloadToken } from "../packages/core/src/index.js";
import { buildOpenFiliateOpenApiSpec } from "../packages/core/src/openapi-spec.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

/** A small JSON Schema check: $ref, type (incl. arrays of types), required, properties, items, enum, const. */
function validate(schema: J, value: unknown, spec: J, path = "$"): string[] {
  if (schema.$ref) return validate(schema.$ref.split("/").slice(1).reduce((o: J, k: string) => o[k], spec), value, spec, path);
  const errors: string[] = [];
  const types: string[] = schema.type ? (Array.isArray(schema.type) ? schema.type : [schema.type]) : [];
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (types.length && !types.includes(actual) && !(actual === "integer" && types.includes("number"))) return [`${path}: expected ${types.join("|")}, got ${actual}`];
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${path}: ${JSON.stringify(value)} not in ${JSON.stringify(schema.enum)}`);
  if (schema.const !== undefined && value !== schema.const) errors.push(`${path}: expected ${JSON.stringify(schema.const)}`);
  if (actual === "object" && value) {
    for (const k of schema.required ?? []) if (!(k in (value as J))) errors.push(`${path}.${k}: required`);
    for (const [k, sub] of Object.entries<J>(schema.properties ?? {})) if (k in (value as J)) errors.push(...validate(sub, (value as J)[k], spec, `${path}.${k}`));
  }
  if (actual === "array" && schema.items) (value as unknown[]).forEach((v, i) => errors.push(...validate(schema.items, v, spec, `${path}[${i}]`)));
  return errors;
}

async function setup() {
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
    exportFullState: async () => ({ journal: [], balances: [] }),
  };
  const secret = "openapi_response_schemas_secret_32b!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  await db.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_rs', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)").bind(now).run();
  const jwt = await signPayloadToken({ sub: "adm_rs", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const send = async (method: string, path: string, body?: unknown) => {
    const r = await selfHostMod.default.fetch(
      new Request(`https://aff.acme.io${path}`, { method, headers: H, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
      env as never,
      ctx,
    );
    return { status: r.status, body: (await r.json().catch(() => null)) as J };
  };
  return { send };
}

describe("OpenAPI response schemas match real responses", () => {
  it("validates each documented resource response against the published schema", async () => {
    const { send } = await setup();
    const spec = buildOpenFiliateOpenApiSpec() as J;
    const got: Record<string, { status: number; body: J }> = {};
    const run = async (key: string, method: string, path: string, body?: unknown) => {
      const r = await send(method, path, body);
      got[key] = r;
      return r.body;
    };
    const pid = (await run("POST /v1/programs", "POST", "/v1/programs", { name: "Schemas", primaryLandingUrl: "https://acme.io", currency: "USD" })).data.id;
    await run("GET /v1/programs", "GET", "/v1/programs");
    await run("GET /v1/programs/{id}", "GET", `/v1/programs/${pid}`);
    await run("PATCH /v1/programs/{id}", "PATCH", `/v1/programs/${pid}`, { name: "Schemas 2" });
    const aid = (await run("POST /v1/affiliates", "POST", "/v1/affiliates", { programId: pid, email: "maya@creator.io", displayName: "Maya", referralHandle: "maya" })).data.id;
    await run("GET /v1/affiliates", "GET", `/v1/affiliates?programId=${pid}`);
    await run("PATCH /v1/affiliates/{id}", "PATCH", `/v1/affiliates/${aid}`, { status: "active" });
    await run("GET /v1/coupons", "GET", `/v1/coupons?programId=${pid}`);
    await run("POST /v1/links", "POST", "/v1/links", { programId: pid, affiliateId: aid, shortSlug: "maya-schema", destinationUrl: "https://acme.io/p" });
    await run("GET /v1/links", "GET", `/v1/links?programId=${pid}`);
    await run("POST /v1/customers", "POST", "/v1/customers", { programId: pid, externalId: "cus_s1", email: "b@buyer.io", affiliateId: aid });
    await run("GET /v1/customers", "GET", `/v1/customers?programId=${pid}`);
    await run("POST /v1/conversions", "POST", "/v1/conversions", { programId: pid, referralHandle: "maya", externalOrderId: "ord_s1", customerExternalId: "cus_s2", amountMinor: 4900, currency: "USD" });
    await run("GET /v1/conversions", "GET", `/v1/conversions?programId=${pid}`);
    await run("GET /v1/commissions", "GET", `/v1/commissions?programId=${pid}`);
    await run("POST /v1/webhooks", "POST", "/v1/webhooks", { url: "https://hooks.acme.io/of", events: ["conversion.created"] });
    await run("GET /v1/webhooks", "GET", "/v1/webhooks");
    await run("GET /v1/programs/{id}/commission-rules", "GET", `/v1/programs/${pid}/commission-rules`);
    await run("GET /v1/programs/{id}/groups", "GET", `/v1/programs/${pid}/groups`);
    await run("GET /v1/setup-status", "GET", "/v1/setup-status");

    for (const key of Object.keys(OPENAPI_RESPONSE_SCHEMAS)) {
      const res = got[key];
      expect(res, `${key} was not exercised`).toBeDefined();
      expect(res!.status, `${key} status`).toBeLessThan(300);
      const [m, p] = key.split(" ") as [string, string];
      const responses = spec.paths[p][m.toLowerCase()].responses as J;
      const schema = (responses[String(res!.status)] ?? responses["200"] ?? responses["201"]).content["application/json"].schema;
      expect(validate(schema, res!.body, spec), key).toEqual([]);
      expect(validate(schema, { data: [{ id: 1 }], attributed: "x", customer: null, conversion: null }, spec).length, `${key} rejects bad data`).toBeGreaterThan(0);
    }
    // Lists that matter are non-empty, so item schemas were really checked.
    for (const k of ["GET /v1/programs", "GET /v1/affiliates", "GET /v1/conversions", "GET /v1/commissions", "GET /v1/customers", "GET /v1/links"]) {
      expect(got[k]!.body.data.length, k).toBeGreaterThan(0);
    }
  }, 60_000);
});

describe("Bad input never crashes a documented route", () => {
  /** Answers ≥ 500 that are deliberate: the feature needs something a test instance doesn't have. */
  const EXPECTED_UNAVAILABLE: Record<string, string> = {
    "GET /v1/events/stream": "503: the live event stream needs the LiveStream Durable Object's WebSocket",
    "POST /v1/programs/{id}/landing-page/draft": "501: AI drafting is not configured on this instance",
  };

  it("answers {} and minimal bodies on every /v1 route with a 4xx, not a 500", async () => {
    const { send } = await setup();
    const pid = (await send("POST", "/v1/programs", { name: "Fuzz", primaryLandingUrl: "https://acme.io" })).body.data.id;
    const aid = (await send("POST", "/v1/affiliates", { programId: pid, email: "f@creator.io", displayName: "F", referralHandle: "fuzz" })).body.data.id;
    const spec = buildOpenFiliateOpenApiSpec() as J;
    const crashes: string[] = [];
    for (const [path, item] of Object.entries<J>(spec.paths)) {
      if (!path.startsWith("/v1/") || path.startsWith("/v1/mcp")) continue;
      for (const m of ["get", "post", "put", "patch", "delete"]) {
        if (!item[m] || EXPECTED_UNAVAILABLE[`${m.toUpperCase()} ${path}`]) continue;
        const real = path.replace("{id}", pid).replace(/\{[^}]+\}/g, "x_missing");
        const bodies = m === "get" ? [undefined] : [{}, { programId: pid }, { programId: pid, affiliateId: aid }, []];
        for (const body of bodies) {
          const r = await send(m.toUpperCase(), real, body);
          if (r.status >= 500) crashes.push(`${m.toUpperCase()} ${path} ${JSON.stringify(body)} -> ${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
        }
      }
    }
    expect(crashes).toEqual([]);
    // The sale that used to crash names the fields to send.
    const sale = await send("POST", "/v1/conversions", { programId: pid });
    expect(sale.status).toBe(400);
    expect(sale.body.error.code).toBe("validation_failed");
    expect(sale.body.error.errors.map((e: J) => e.field)).toEqual(["externalOrderId", "customerExternalId"]);
  }, 120_000);
});
