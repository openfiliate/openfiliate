/**
 * SDK security follow-up (audit):
 *  1. Browser / app SDKs refuse secret keys; the engine refuses a secret key on /v1/sdk/* when the
 *     request came from a browser (Origin / Sec-Fetch-Site), while server-to-server calls still work.
 *  2. identitySignature is sent on coupon redeem and identify (sdk-web, sdk-mobile).
 *  6. sdk-server forwards a visitor IP only from a trusted source (caller value or Cloudflare's cf).
 *  7. triggerPayout no longer falls back to payout-export on a 404, and sends an Idempotency-Key.
 *  8. Refunds need a reason before any request, and a refund id becomes the Idempotency-Key.
 *  9/10. Requests carry a timeout signal; API errors are typed (code, request id, doc link) with the old message text.
 * Follow-up review:
 *  - Payout workflow starts honour Idempotency-Key (replay, 409 while starting, 422 on a different body).
 *  - sdk-server forwards clicks with the secret key when it has one (so the API trusts X-Forwarded-For).
 *  - The browser-guard message tells proxies to strip Origin / Sec-Fetch-*; the guard is exported for hosts.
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
import { OpenFiliateApiError, OpenFiliateServer, resolveVisitorCountry, resolveVisitorIp } from "../sdks/sdk-server/src/index.js";
import { OpenFiliateMobile } from "../sdks/sdk-mobile/src/index.js";
import { createOpenFiliateClient } from "../sdks/sdk-web/src/index.js";
import { runIdempotentWorkflowStart, secretKeyInBrowserResponse } from "../packages/api-engine/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

type Sent = { url: string; init: RequestInit };
const recorder = (respond: (s: Sent) => Response = () => new Response(JSON.stringify({ ok: true }), { status: 200 })) => {
  const sent: Sent[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    const s = { url: String(url), init: init ?? {} };
    sent.push(s);
    return respond(s);
  }) as typeof fetch;
  return { sent, fetchImpl };
};
const bodyOf = (s: Sent) => JSON.parse(String(s.init.body ?? "{}")) as Record<string, unknown>;
const headerOf = (s: Sent, name: string) => (s.init.headers as Record<string, string> | undefined)?.[name];

describe("browser and app SDKs refuse secret keys", () => {
  it("sdk-web throws for of_sk_ / of_oat_ and accepts of_pk_", () => {
    expect(() => createOpenFiliateClient({ publishableKey: "of_sk_live_abc" })).toThrow(/publishable key \(of_pk_/);
    expect(() => createOpenFiliateClient({ publishableKey: "of_oat_abc" })).toThrow(/secret key or OAuth token/);
    expect(() => createOpenFiliateClient({ publishableKey: "of_pk_live_abc" })).not.toThrow();
  });

  it("sdk-mobile throws on configure() and the constructor", () => {
    expect(() => OpenFiliateMobile.configure({ publishableKey: "of_sk_test_abc" })).toThrow(/can't be used in a mobile app/);
    expect(() => new OpenFiliateMobile({ publishableKey: " of_oat_abc" })).toThrow(/publishable key/);
    expect(() => new OpenFiliateMobile({ publishableKey: "of_pk_test_abc" })).not.toThrow();
  });
});

describe("identitySignature is sent on redeem and identify", () => {
  const realFetch = globalThis.fetch;
  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  it("sdk-web redeem path", async () => {
    const rec = recorder(() => new Response(JSON.stringify({ valid: true, code: "ALEX20" }), { status: 200 }));
    globalThis.fetch = rec.fetchImpl;
    const web = createOpenFiliateClient({ publishableKey: "of_pk_live_abc", endpoint: "https://t.example.test" });
    await web.validateCoupon("ALEX20", "user_1", { redeem: true, identitySignature: "abc123" });
    expect(rec.sent[0].url).toBe("https://t.example.test/v1/sdk/coupons/redeem");
    expect(bodyOf(rec.sent[0]).identitySignature).toBe("abc123");
    // Without one, nothing extra is sent.
    await web.validateCoupon("ALEX20", "user_1");
    expect("identitySignature" in bodyOf(rec.sent[1])).toBe(false);
  });

  it("sdk-mobile redeem and identify", async () => {
    const rec = recorder((s) =>
      new Response(JSON.stringify(s.url.endsWith("/redeem") ? { valid: true, code: "ALEX20" } : { attributed: true, customerId: "cus_1" }), {
        status: 200,
      }),
    );
    const m = new OpenFiliateMobile({ publishableKey: "of_pk_live_abc", fetchImpl: rec.fetchImpl, endpoint: "https://t.example.test" });
    await m.redeemCoupon({ code: "ALEX20", customerExternalId: "user_1", platform: "ios", identitySignature: "sig_r" });
    await m.identifyCustomer({ externalId: "user_1", identitySignature: "sig_i" });
    expect(bodyOf(rec.sent[0]).identitySignature).toBe("sig_r");
    expect(rec.sent[1].url).toBe("https://t.example.test/v1/sdk/customers/identify");
    expect(bodyOf(rec.sent[1]).identitySignature).toBe("sig_i");
  });
});

describe("sdk-server", () => {
  it("forwards a visitor IP only from the caller or from Cloudflare", () => {
    const spoofed = new Request("https://shop.test/?via=alex", { headers: { "X-Forwarded-For": "6.6.6.6", "CF-Connecting-IP": "7.7.7.7" } });
    // Not on Cloudflare: client-typed proxy headers are ignored.
    expect(resolveVisitorIp(spoofed)).toBeNull();
    // The caller's own (trusted-proxy) value wins.
    expect(resolveVisitorIp(spoofed, "203.0.113.9")).toBe("203.0.113.9");
    // On Cloudflare (request.cf present), CF-Connecting-IP is set by Cloudflare itself.
    const onCf = Object.assign(new Request("https://shop.test/", { headers: { "CF-Connecting-IP": "198.51.100.4" } }), { cf: { colo: "AMS" } });
    expect(resolveVisitorIp(onCf)).toBe("198.51.100.4");
  });

  it("withTrackingCookie does not forward a spoofed X-Forwarded-For", async () => {
    const rec = recorder(() => new Response(JSON.stringify({ clickId: "clk_abcdef", cookieWindowDays: 30 }), { status: 200 }));
    const of = new OpenFiliateServer({ secretKey: "of_sk_live_x", publishableKey: "of_pk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl });
    const req = new Request("https://shop.test/?via=alex", { headers: { "X-Forwarded-For": "6.6.6.6" } });
    await of.withTrackingCookie(req, async () => new Response("ok"));
    expect(headerOf(rec.sent[0], "X-Forwarded-For")).toBeUndefined();
    await of.withTrackingCookie(req, async () => new Response("ok"), { clientIp: "203.0.113.9" });
    expect(headerOf(rec.sent[1], "X-Forwarded-For")).toBe("203.0.113.9");
  });

  it("withTrackingCookie forwards a trusted visitor country and stores nothing when the API says consent is needed", async () => {
    // Only Cloudflare's own request.cf or the caller's value count; a typed header never does.
    expect(resolveVisitorCountry(new Request("https://shop.test/", { headers: { "cf-ipcountry": "US" } }))).toBeNull();
    expect(resolveVisitorCountry(Object.assign(new Request("https://shop.test/"), { cf: { country: "fr" } }))).toBe("FR");
    expect(resolveVisitorCountry(new Request("https://shop.test/"), "de")).toBe("DE");
    const rec = recorder(() => new Response(JSON.stringify({ clickId: "clk_abcdef", cookieWindowDays: 30, consentRequired: true }), { status: 200 }));
    const of = new OpenFiliateServer({ secretKey: "of_sk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl });
    let seen: string | null = null;
    const blocked = await of.withTrackingCookie(new Request("https://shop.test/?via=alex"), async (_r, a) => ((seen = a.clickId), new Response("ok")), { visitorCountry: "FR" });
    expect(bodyOf(rec.sent[0]).visitorCountry).toBe("FR");
    expect(blocked.headers.get("Set-Cookie")).toBeNull();
    // The attribution still reaches this request's handler (a same-request sale is credited).
    expect(seen).toBe("clk_abcdef");
    const allowed = await of.withTrackingCookie(new Request("https://shop.test/?via=alex"), async () => new Response("ok"), { visitorCountry: "FR", consentGiven: true });
    expect(allowed.headers.get("Set-Cookie")).toContain("_of_clk=clk_abcdef");
  });

  it("click forwarding uses the secret key when one is configured; the publishable key only without one", async () => {
    const rec = recorder(() => new Response(JSON.stringify({ clickId: "clk_abcdef", cookieWindowDays: 30 }), { status: 200 }));
    const both = new OpenFiliateServer({ secretKey: "of_sk_live_x", publishableKey: "of_pk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl });
    await both.withTrackingCookie(new Request("https://shop.test/?via=alex"), async () => new Response("ok"), { clientIp: "203.0.113.9" });
    expect(rec.sent[0].url).toBe("https://api.example.test/v1/sdk/clicks");
    expect(headerOf(rec.sent[0], "Authorization")).toBe("Bearer of_sk_live_x");
    expect(headerOf(rec.sent[0], "X-Forwarded-For")).toBe("203.0.113.9");
    const pkOnly = new OpenFiliateServer({ secretKey: "", publishableKey: "of_pk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl });
    await pkOnly.withTrackingCookie(new Request("https://shop.test/?via=alex"), async () => new Response("ok"));
    expect(headerOf(rec.sent[1], "Authorization")).toBe("Bearer of_pk_live_x");
  });

  it("API requests carry a timeout signal and fail with a typed error that keeps the old message", async () => {
    const errBody = JSON.stringify({ error: { code: "validation_failed", message: "Bad input", request_id: "req_123", doc_url: "https://docs.example/errors#validation_failed" } });
    const rec = recorder(() => new Response(errBody, { status: 400, headers: { "X-Request-Id": "req_123" } }));
    const of = new OpenFiliateServer({ secretKey: "of_sk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl, timeoutMs: 1234 });
    const err = (await of.customers.upsert({ programId: "prg_1", externalId: "cus_1" }).catch((e: unknown) => e)) as OpenFiliateApiError;
    expect(rec.sent[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(err).toBeInstanceOf(OpenFiliateApiError);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(`OpenFiliate API POST /v1/customers failed (400): ${errBody}`);
    expect(err.status).toBe(400);
    expect(err.code).toBe("validation_failed");
    expect(err.apiMessage).toBe("Bad input");
    expect(err.requestId).toBe("req_123");
    expect(err.docUrl).toBe("https://docs.example/errors#validation_failed");
  });

  it("triggerPayout does not fall back to payout-export on a 404 and sends an Idempotency-Key", async () => {
    const rec = recorder(() => new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 }));
    const of = new OpenFiliateServer({ secretKey: "of_sk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl });
    await expect(of.workflows.triggerPayout("prg_1", true, { idempotencyKey: "run_2026_12" })).rejects.toBeInstanceOf(OpenFiliateApiError);
    expect(rec.sent).toHaveLength(1);
    expect(rec.sent[0].url).toBe("https://api.example.test/v1/workflows/payout");
    expect(headerOf(rec.sent[0], "Idempotency-Key")).toBe("run_2026_12");
    expect(bodyOf(rec.sent[0])).toEqual({ programId: "prg_1", dryRun: true });
  });

  it("refund needs a reason before any request; a refund id becomes the Idempotency-Key", async () => {
    const rec = recorder();
    const of = new OpenFiliateServer({ secretKey: "of_sk_live_x", baseUrl: "https://api.example.test", fetchImpl: rec.fetchImpl });
    await expect(of.conversions.refund("cnv_1", { refundAmountMinor: 100, reason: " " })).rejects.toThrow(/reason is required/);
    expect(rec.sent).toHaveLength(0);
    await of.conversions.refund("cnv_1", { refundAmountMinor: 100, reason: "Customer refund", externalRefundId: "re_123" });
    expect(headerOf(rec.sent[0], "Idempotency-Key")).toBe("re_123");
    await of.conversions.refund("cnv_1", { refundAmountMinor: 100, reason: "Customer refund", externalRefundId: "re_123", idempotencyKey: "mine" });
    expect(headerOf(rec.sent[1], "Idempotency-Key")).toBe("mine");
  });
});

describe("engine refuses a secret key sent from a browser on /v1/sdk/*", () => {
  const signingSecret = "sdk_security_secret_32_bytes!!!!!!!!";
  const host = "https://aff.sdksec.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let secretKey = "";
  let owner: Headers = {};
  let memDb: D1Database;
  const workflowCreates: unknown[] = [];
  const workflowInstances = new Set<string>();
  const workflowFaults = { throwAfterCreate: false, statusThrows: false };
  const realFetch = globalThis.fetch;

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    await applyDataPlaneSchema(mem.db);
    memDb = mem.db as unknown as D1Database;
    const env = {
      DB: mem.db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)),
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: doNamespace(
        () => new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never),
      ),
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
      PAYOUT_WF: {
        // Like Cloudflare Workflows: an explicit id that already exists is refused.
        create: async (opts: unknown) => {
          const wanted = (opts as { id?: string }).id;
          if (wanted && workflowInstances.has(wanted)) throw new Error("instance.already_exists");
          workflowCreates.push(opts);
          const id = wanted ?? `wf_${workflowCreates.length}`;
          workflowInstances.add(id);
          if (workflowFaults.throwAfterCreate) {
            workflowFaults.throwAfterCreate = false;
            throw new Error("timeout after the instance was created");
          }
          const failStatus = workflowFaults.statusThrows;
          workflowFaults.statusThrows = false;
          return {
            id,
            status: async () => {
              if (failStatus) throw new Error("status unavailable");
              return { status: "queued" };
            },
          };
        },
        get: async (id: string) => {
          if (!workflowInstances.has(id)) throw new Error("instance.not_found");
          return { id, status: async () => ({ status: "queued" }) };
        },
      },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    call = (path, init = {}) =>
      selfHostMod.default.fetch(
        new Request(`${host}${path}`, {
          method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
          headers: { "cf-connecting-ip": "203.0.113.8", ...(init.headers ?? {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    mem.sq
      .prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_sdksec', 'org_default', 'o@sdksec.test', 'hash', 'U', 'owner', 1, ?)",
      )
      .run(now);
    owner = json(
      await signPayloadToken({ sub: "adm_sdksec", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret),
    );
    await call("/v1/programs", { headers: owner, body: { name: "SDK sec", primaryLandingUrl: "https://sdksec.example.com" } });
    const keyRes = await call("/v1/api-keys", { headers: owner, body: { keyType: "secret", envMode: "live" } });
    secretKey = ((await keyRes.json()) as { key: string }).key;
    expect(secretKey.startsWith("of_sk_")).toBe(true);
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const validate = (headers: Headers) => call("/v1/sdk/coupons/validate", { headers: { ...json(secretKey), ...headers }, body: { code: "NOPE20" } });

  it("refuses with secret_key_in_browser when an Origin header is present", async () => {
    const res = await validate({ Origin: "https://shop.example.com" });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("secret_key_in_browser");
    expect(body.error.message).toMatch(/publishable key \(of_pk_/);
    expect(body.error.message).toContain("If you proxy requests, strip Origin and Sec-Fetch-* headers before calling the API.");
  });

  it("exports the same guard for host-registered /v1/sdk/* routes", async () => {
    const fromPage = secretKeyInBrowserResponse(new Headers({ Authorization: "Bearer of_sk_live_x", Origin: "https://shop.example.com" }));
    expect(fromPage?.status).toBe(400);
    expect(((await fromPage!.json()) as { error: { code: string } }).error.code).toBe("secret_key_in_browser");
    expect(secretKeyInBrowserResponse(new Headers({ Authorization: "Bearer of_sk_live_x", "Sec-Fetch-Mode": "cors" }))).toBeNull();
    expect(secretKeyInBrowserResponse(new Headers({ Authorization: "Bearer of_pk_live_x", Origin: "https://shop.example.com" }))).toBeNull();
  });

  it("payout-export with an Idempotency-Key starts one run, replays it, and rejects a reused key with a different body", async () => {
    const programs = (await (await call("/v1/programs", { headers: owner })).json()) as { data: Array<{ id: string }> };
    const programId = programs.data[0].id;
    const start = (key: string | null, body: Record<string, unknown>) =>
      call("/v1/workflows/payout-export", { headers: { ...owner, ...(key ? { "Idempotency-Key": key } : {}) }, body });
    const before = workflowCreates.length;
    const first = await start("run_2026_12", { programId });
    expect(first.status).toBe(202);
    const firstBody = (await first.json()) as { instanceId: string };
    const again = await start("run_2026_12", { programId });
    expect(again.status).toBe(202);
    expect(again.headers.get("Idempotent-Replayed")).toBe("true");
    expect(((await again.json()) as { instanceId: string }).instanceId).toBe(firstBody.instanceId);
    expect(workflowCreates.length).toBe(before + 1);
    const reused = await start("run_2026_12", { programId, batchId: "pb_other" });
    expect(reused.status).toBe(422);
    expect(((await reused.json()) as { error: { code: string } }).error.code).toBe("idempotency_key_reused");
    // Without a key every call starts a run, as before.
    expect((await start(null, { programId })).status).toBe(202);
    expect(workflowCreates.length).toBe(before + 2);
  });

  it("a start that fails after the run was created never leads to a second run on retry", async () => {
    const programs = (await (await call("/v1/programs", { headers: owner })).json()) as { data: Array<{ id: string }> };
    const programId = programs.data[0].id;
    const start = (key: string) => call("/v1/workflows/payout-export", { headers: { ...owner, "Idempotency-Key": key }, body: { programId } });
    // The status read fails right after the run was created: the run is still reported and kept.
    let before = workflowCreates.length;
    workflowFaults.statusThrows = true;
    const first = await start("run_status_fails");
    expect(first.status).toBe(202);
    const firstId = ((await first.json()) as { instanceId: string }).instanceId;
    const retry = await start("run_status_fails");
    expect(((await retry.json()) as { instanceId: string }).instanceId).toBe(firstId);
    expect(workflowCreates.length).toBe(before + 1);
    // The create call times out although the run exists: the retry picks that run up by its fixed id.
    before = workflowCreates.length;
    workflowFaults.throwAfterCreate = true;
    const timedOut = await start("run_create_times_out");
    expect(timedOut.status).toBe(202);
    const again = await start("run_create_times_out");
    expect(((await again.json()) as { instanceId: string }).instanceId).toBe(((await timedOut.json()) as { instanceId: string }).instanceId);
    expect(workflowCreates.length).toBe(before + 1);
  });

  it("a repeat while the first payout run is still starting gets 409 idempotency_in_progress", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let starts = 0;
    const opts = {
      orgId: "org_cloud_a",
      route: "/v1/workflows/payout",
      idempotencyKey: "run_slow",
      body: { programId: "prg_1", dryRun: false },
      start: async () => {
        starts++;
        await gate;
        return { status: 202, body: { instanceId: "wf_slow" } };
      },
    };
    const firstP = runIdempotentWorkflowStart(memDb, opts);
    await new Promise((r) => setTimeout(r, 20));
    const during = await runIdempotentWorkflowStart(memDb, opts);
    expect(during.status).toBe(409);
    expect((during.body as { error: { code: string } }).error.code).toBe("idempotency_in_progress");
    release();
    expect((await firstP).body).toEqual({ instanceId: "wf_slow" });
    const replay = await runIdempotentWorkflowStart(memDb, opts);
    expect(replay).toMatchObject({ status: 202, replayed: true, body: { instanceId: "wf_slow" } });
    // Keys are per organization: another org's identical key starts its own run.
    const otherOrg = await runIdempotentWorkflowStart(memDb, { ...opts, orgId: "org_cloud_b" });
    expect(otherOrg.replayed).toBeUndefined();
    expect(starts).toBe(2);
  });

  it("refuses when the browser-only Sec-Fetch-Site header is present, and through the first-party alias", async () => {
    expect((await validate({ "Sec-Fetch-Site": "same-origin" })).status).toBe(400);
    const viaAlias = await call("/_of/sdk/coupons/validate", {
      headers: { ...json(secretKey), Origin: "https://shop.example.com" },
      body: { code: "NOPE20" },
    });
    expect(((await viaAlias.json()) as { error?: { code?: string } }).error?.code).toBe("secret_key_in_browser");
  });

  it("still serves server-to-server calls (no Origin; Node's fetch sends Sec-Fetch-Mode: cors)", async () => {
    const res = await validate({ "Sec-Fetch-Mode": "cors" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { error?: { code?: string } }).error?.code).not.toBe("secret_key_in_browser");
  });

  it("still serves a publishable-key style call from a browser", async () => {
    const res = await call("/v1/sdk/coupons/validate", { headers: { "Content-Type": "application/json", Origin: "https://shop.example.com" }, body: { code: "NOPE20" } });
    expect(((await res.json().catch(() => ({}))) as { error?: { code?: string } }).error?.code).not.toBe("secret_key_in_browser");
  });
});
