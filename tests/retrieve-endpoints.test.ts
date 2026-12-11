/**
 * Retrieve endpoints: GET /v1/{affiliates,coupons,links,conversions,customers,commissions}/:id.
 *
 * Each one needs the same permission as its list route, is scoped exactly like it (workspace,
 * live/test mode, a program-limited key's program) and returns the same row shape. Anything outside
 * that scope is a plain 404 `not_found` (never a 403 that would confirm the object exists).
 */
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
import { createDoSqlCtx, createMemoryD1, doNamespace, json, seedWorkspace, type Headers } from "./helpers/access-matrix.js";

async function buildHarness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "retrieve_endpoints_secret_32_bytes!!!";
  const env = {
    DB: db,
    LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never)),
    COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET: signingSecret,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;

  const call = async (path: string, init: { method?: string; headers?: Headers; body?: unknown } = {}) => {
    const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method,
        headers: init.headers ?? {},
        body: method === "GET" ? undefined : init.body !== undefined ? JSON.stringify(init.body) : undefined,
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
    return json(await signPayloadToken({ sub: id, orgId: org, role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
  };
  const mkPair = async (org: string, tag: string) =>
    seedWorkspace(
      { call, sq, now },
      {
        org,
        tag,
        owner: await mkAdmin(org, `adm_${tag}_owner`, "owner"),
        viewer: await mkAdmin(org, `adm_${tag}_viewer`, "viewer"),
        viewerUserId: `adm_${tag}_viewer`,
        portalToken: async (affiliateId, programId) =>
          json(await signPayloadToken({ sub: affiliateId, orgId: org, programId, scope: "portal_session", iat: now, exp: now + 3600_000 }, signingSecret)),
      },
    );
  const A = await mkPair("org_default", "zzalpha");
  const B = await mkPair("org_zzb", "zzbeta");
  return { call, sq, A, B };
}

type Harness = Awaited<ReturnType<typeof buildHarness>>;

/** [path segment, ids key, list route] */
const KINDS = [
  ["affiliates", "affiliate"],
  ["coupons", "coupon"],
  ["links", "link"],
  ["conversions", "conversion"],
  ["customers", "customer"],
  ["commissions", "commission"],
] as const;

const expectNotFound = (r: { status: number; json: Record<string, any>; text: string }, label: string) => {
  expect(r.status, label).toBe(404);
  expect(r.json.error?.code, label).toBe("not_found");
  expect(typeof r.json.error?.request_id, label).toBe("string");
  expect(String(r.json.error?.doc_url), label).toContain("not_found");
};

describe("GET /v1/<kind>/:id retrieve endpoints", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await buildHarness();
  }, 60_000);

  it("returns the caller's own object to the owner and to a full key", async () => {
    const { call, A } = h;
    for (const [seg, key] of KINDS) {
      const id = A.ids[key]!;
      expect(id, `${key} seeded`).toBeTruthy();
      for (const headers of [A.owner, A.fullKey, A.viewer]) {
        const r = await call(`/v1/${seg}/${id}`, { headers });
        expect(r.status, `${seg}/${id}`).toBe(200);
        expect(r.json.data.id).toBe(id);
      }
    }
  });

  it("answers 401 without credentials", async () => {
    const { call, A } = h;
    for (const [seg, key] of KINDS) {
      const r = await call(`/v1/${seg}/${A.ids[key]}`, { headers: { "Content-Type": "application/json" } });
      expect(r.status, seg).toBe(401);
      expect(r.text).not.toContain(A.ids[key]!);
    }
  });

  it("answers 404 for another workspace's object (session and key)", async () => {
    const { call, A, B } = h;
    for (const [seg, key] of KINDS) {
      for (const headers of [A.owner, A.fullKey]) {
        const r = await call(`/v1/${seg}/${B.ids[key]}`, { headers });
        expectNotFound(r, `cross-org ${seg}`);
        expect(r.text).not.toMatch(/zzbeta/i);
      }
    }
    // Unknown ids too.
    for (const [seg] of KINDS) expectNotFound(await call(`/v1/${seg}/nope_123456`, { headers: A.owner }), `unknown ${seg}`);
  });

  it("answers 404 for an object of the other mode (test key on live data, test session header)", async () => {
    const { call, A } = h;
    for (const [seg, key] of KINDS) {
      const r = await call(`/v1/${seg}/${A.ids[key]}`, { headers: A.testKey });
      expectNotFound(r, `test key ${seg}`);
      const s = await call(`/v1/${seg}/${A.ids[key]}`, { headers: { ...A.owner, "X-OpenFiliate-Env": "test" } });
      expectNotFound(s, `test session ${seg}`);
    }
  });

  it("confines a program-limited key to its program with 404 (not 403) elsewhere", async () => {
    const { call, A } = h;
    for (const [seg, key] of KINDS) {
      const other = await call(`/v1/${seg}/${A.ids[`${key}2`]}`, { headers: A.restrictedKey });
      expectNotFound(other, `restricted key, program 2 ${seg}`);
      expect(other.text).not.toContain(A.ids[`${key}2`]!);
      const own = await call(`/v1/${seg}/${A.ids[key]}`, { headers: A.restrictedKey });
      expect(own.status, `restricted key, own program ${seg}`).toBe(200);
      expect(own.json.data.id).toBe(A.ids[key]);
    }
  });

  const mint = async (scopes: string[]) => {
    const r = await h.call("/v1/api-keys", { headers: h.A.owner, body: { keyType: "secret", name: `ro ${scopes.join(",")}`, scopes } });
    expect(r.status, r.text).toBe(201);
    expect(r.json.scopes).toEqual(scopes);
    return json(String(r.json.key));
  };

  it("needs the same read permission as the list route; a read-only key works", async () => {
    const { call, A } = h;
    const readOnly = await mint(["affiliates:read", "conversions:read", "ledger:read"]);
    for (const [seg, key] of KINDS) {
      const r = await call(`/v1/${seg}/${A.ids[key]}`, { headers: readOnly });
      expect(r.status, `read-only key ${seg}`).toBe(200);
    }
    const partnersOnly = await mint(["affiliates:read"]);
    for (const [seg, key] of KINDS) {
      const list = await call(`/v1/${seg}`, { headers: partnersOnly });
      const one = await call(`/v1/${seg}/${A.ids[key]}`, { headers: partnersOnly });
      expect(one.status, `same permission as GET /v1/${seg}`).toBe(list.status);
      // affiliates:read covers partners, coupons and links; conversions / ledger need their own scope.
      expect(one.status, seg).toBe(["affiliates", "coupons", "links"].includes(seg) ? 200 : 403);
    }
    // Read-only keys cannot change anything through the same path.
    expect((await call(`/v1/links/${A.ids.link}`, { method: "PATCH", headers: readOnly, body: { defaultSub1: "x" } })).status).toBe(403);
  });

  it("returns exactly the list's row shape and redaction", async () => {
    const { call, sq, A } = h;
    // Give the partner two-factor material and a payout destination: none of it may come back.
    sq.prepare(
      "UPDATE affiliates SET totp_secret_enc = 'enc_totp_secret_zz', totp_pending_secret_enc = 'enc_pending_zz', totp_recovery_json = '[\"rc_zz\"]', totp_last_step = 7, totp_enabled_at = 1, payout_details_encrypted = 'enc_payout_dest_zz', password_hash = 'pbkdf2_zz' WHERE id = ?",
    ).run(A.ids.affiliate!);
    const partnersOnly = await mint(["affiliates:read"]);
    for (const headers of [A.owner, A.restrictedKey, partnersOnly]) {
      const one = await call(`/v1/affiliates/${A.ids.affiliate}`, { headers });
      expect(one.status).toBe(200);
      for (const secret of ["enc_totp_secret_zz", "enc_pending_zz", "rc_zz", "enc_payout_dest_zz", "pbkdf2_zz"]) expect(one.text).not.toContain(secret);
      for (const col of ["password_hash", "payout_details_encrypted", "totp_secret_enc", "totp_pending_secret_enc", "totp_recovery_json", "totp_last_step"]) {
        expect(one.json.data).not.toHaveProperty(col);
      }
      expect(one.json.data.has_payout_details).toBe(true);
      expect(one.json.data.has_2fa).toBe(true);
      const list = await call(`/v1/affiliates?programId=${A.ids.program}`, { headers });
      const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === A.ids.affiliate);
      expect(one.json.data).toEqual(row);
    }
    // Without ledger:read, balances are null in both.
    const noLedger = await call(`/v1/affiliates/${A.ids.affiliate}`, { headers: partnersOnly });
    expect(noLedger.json.data.payable_minor).toBeNull();

    for (const [seg, key] of KINDS.filter(([s]) => s !== "affiliates")) {
      const one = await call(`/v1/${seg}/${A.ids[key]}`, { headers: A.owner });
      const list = await call(`/v1/${seg}?programId=${A.ids.program}&limit=500`, { headers: A.owner });
      const row = (list.json.data as Array<Record<string, unknown>>).find((r) => r.id === A.ids[key]);
      expect(row, `${seg} list contains the object`).toBeTruthy();
      expect(one.json.data, `${seg} row shape`).toEqual(row);
    }
  });
});
