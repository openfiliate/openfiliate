/**
 * Regression review, round 6 (OSS engine).
 *
 *  1. Promo codes are never re-pointed to another partner: the coupon quota store refuses to move an
 *     active/paused code to a different partner unless the caller passes `reassign` (an
 *     authoritative resync); a partner application whose preferred code is taken is refused with
 *     a free suggestion; approval issues the suffixed code, or none, never someone else's.
 *  2. /ws/live: a signed-in brand user gets the event types their role may read (a developer
 *     without ledger:read gets no payout events); the owner keeps the whole feed.
 *  4. The console feed's recent events are kept at most a day (purged by the alarm too), and an
 *     erasure's purge of stored stream events is retried when the Durable Object call fails.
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
import { OpenFiliateService } from "../packages/api-engine/src/service.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

const quota = (code: string, affiliateId: string, extra: Record<string, unknown> = {}) => ({
  code,
  couponId: `cpn_${affiliateId}`,
  affiliateId,
  status: "active" as const,
  maxRedemptions: null,
  redeemedCount: 0,
  newCustomersOnly: true,
  expiresAt: null,
  rewardPayload: {},
  ...extra,
});

describe("1. the coupon quota store never moves a held code to another partner", () => {
  it("refuses a different partner, accepts the owner, a retired code and an explicit resync", async () => {
    const d = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
    expect(await d.upsertCouponQuota(quota("MAYA20", "aff_maya"))).toEqual({ ok: true });
    // Attack: another partner's approval tries to point MAYA20 at itself.
    expect(await d.upsertCouponQuota(quota("MAYA20", "aff_eve"))).toEqual({ ok: false, reason: "code_owned_by_other_affiliate" });
    expect((await d.validateCoupon({ code: "MAYA20" } as never)) as unknown).toMatchObject({ affiliateId: "aff_maya" });
    // A paused code is still held.
    await d.upsertCouponQuota(quota("MAYA20", "aff_maya", { status: "paused" }));
    expect((await d.upsertCouponQuota(quota("MAYA20", "aff_eve"))).ok).toBe(false);
    // Legit: the owner updates its own code; a batch skips (and doesn't count) the refused item.
    expect((await d.upsertCouponQuota(quota("MAYA20", "aff_maya"))).ok).toBe(true);
    expect(await d.upsertCouponQuotaBatch([quota("MAYA20", "aff_eve"), quota("NEW10", "aff_eve")])).toEqual({ upserted: 1 });
    // Legit: an authoritative resync from the database may move it.
    expect((await d.upsertCouponQuota(quota("MAYA20", "aff_new", { reassign: true }))).ok).toBe(true);
    expect((await d.validateCoupon({ code: "MAYA20" } as never)) as unknown).toMatchObject({ affiliateId: "aff_new" });
    // Legit: a retired (expired) code can go to a new owner.
    await d.upsertCouponQuota(quota("OLD15", "aff_a", { status: "expired" }));
    expect((await d.upsertCouponQuota(quota("OLD15", "aff_b"))).ok).toBe(true);
  });
});

describe("round 6 through the API", () => {
  const signingSecret = "regression_round6_secret_32_bytes!!!!";
  const host = "https://aff.r6.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let sq: import("node:sqlite").DatabaseSync;
  let liveNs: { getByName: (n: string) => LiveStreamDO };
  let couponNs: { getByName: (n: string) => CouponCoordinatorDO };
  const realFetch = globalThis.fetch;
  let owner: Headers;
  let developer: Headers;
  let program = "";

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    liveNs = doNamespace(
      () => new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never),
    ) as never;
    couponNs = doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)) as never;
    const env = {
      DB: mem.db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)),
      COUPON_DO: couponNs,
      LIVE_DO: liveNs,
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    call = (path, init = {}) =>
      selfHostMod.default.fetch(
        new Request(`${host}${path}`, {
          method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
          headers: { "cf-connecting-ip": "203.0.113.6", ...(init.headers ?? {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    for (const [id, role] of [
      ["adm_r6_owner", "owner"],
      ["adm_r6_dev", "developer"],
    ] as const) {
      sq.prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'U', ?, 1, ?)",
      ).run(id, `${id}@r6.test`, role, now);
    }
    const session = async (sub: string, role: string) =>
      json(await signPayloadToken({ sub, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    owner = await session("adm_r6_owner", "owner");
    developer = await session("adm_r6_dev", "developer");
    const res = await call("/v1/programs", { headers: owner, body: { name: "R6", primaryLandingUrl: "https://r6.example.com", autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 } });
    program = ((await res.json()) as { data: { id: string } }).data.id;
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const addCoupon = (id: string, affiliateId: string, code: string) => {
    const now = Date.now();
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, approved_at, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, 'active', ?, ?)",
    ).run(affiliateId, program, `${affiliateId}@r6.test`, `${affiliateId}@r6.test`, affiliateId.replace(/[^a-z0-9]/g, ""), now, now);
    sq.prepare(
      "INSERT INTO coupons (id, org_id, program_id, env_mode, affiliate_id, code, status, created_at, updated_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'active', ?, ?)",
    ).run(id, program, affiliateId, code, now, now);
  };

  it("1. a partner application with another partner's code is refused with a free suggestion", async () => {
    addCoupon("cpn_r6_maya", "aff_r6_maya", "MAYA20");
    const join = (email: string, preferredCouponCode: string) =>
      call("/portal/api/join", {
        body: { programId: program, email, password: "correct-horse-9", displayName: "Applicant", preferredCouponCode },
      });
    const taken = await join("eve@r6-applicant.example.com", "maya20");
    expect(taken.status).toBe(409);
    const err = ((await taken.json()) as { error: { code: string; suggestion: string | null; message: string } }).error;
    expect(err.code).toBe("coupon_taken");
    expect(err.suggestion).toMatch(/^MAYA20[0-9A-Z]{2}$/);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE email = 'eve@r6-applicant.example.com'").get()).toMatchObject({ n: 0 });
    // Legit: a free preferred code is stored with the application.
    const ok = await join("ann@r6-applicant.example.com", "ANN15");
    expect(ok.status, await ok.clone().text()).toBeLessThan(300);
    expect(sq.prepare("SELECT preferred_coupon_code FROM affiliates WHERE email = 'ann@r6-applicant.example.com'").get()).toMatchObject({
      preferred_coupon_code: "ANN15",
    });
  });

  it("1. approval never issues someone else's code: suffixed when free, none when that is taken too", async () => {
    addCoupon("cpn_r6_lee", "aff_r6_lee", "LEE20");
    const now = Date.now();
    const pending = (id: string) =>
      sq.prepare(
        "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, preferred_coupon_code, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, 'pending', 'LEE20', ?)",
      ).run(id, program, `${id}@r6.test`, `${id}@r6.test`, id.replace(/[^a-z0-9]/g, ""), now);
    // A stored preference from before validation existed, now held by aff_r6_lee.
    pending("aff_r6_pxa");
    const approve = (id: string) => call(`/v1/affiliates/${id}`, { method: "PATCH", headers: owner, body: { status: "active" } });
    const a = await approve("aff_r6_pxa");
    expect(a.status, await a.clone().text()).toBe(200);
    expect(sq.prepare("SELECT code FROM coupons WHERE affiliate_id = 'aff_r6_pxa'").all()).toEqual([{ code: "LEE20XA" }]);
    expect(sq.prepare("SELECT affiliate_id FROM coupons WHERE code = 'LEE20'").get()).toMatchObject({ affiliate_id: "aff_r6_lee" });
    // The suffixed code is taken as well: the approval still goes through, with no code.
    addCoupon("cpn_r6_xb", "aff_r6_other", "LEE20XB");
    pending("aff_r6_pxb");
    const b = await approve("aff_r6_pxb");
    expect(b.status, await b.clone().text()).toBe(200);
    expect(sq.prepare("SELECT status FROM affiliates WHERE id = 'aff_r6_pxb'").get()).toMatchObject({ status: "active" });
    expect(sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE affiliate_id = 'aff_r6_pxb'").get()).toMatchObject({ n: 0 });
  });

  it("2. /ws/live: a developer session gets no payout events; the owner keeps the whole feed", async () => {
    const feed = liveNs.getByName("live:org_default");
    const base = { envMode: "live" as const, programId: program, timestamp: Date.now(), summary: "s" };
    await feed.broadcastEvent({ ...base, id: "evt_r6_click", type: "click.recorded", payload: { slug: "x" } });
    await feed.broadcastEvent({ ...base, id: "evt_r6_pay", type: "payout.completed", payload: { amountMinor: 100 } });
    await feed.broadcastEvent({ ...base, id: "evt_r6_com", type: "commission.matured", payload: { amountMinor: 100 } });
    const poll = async (h: Headers) => {
      const res = await call("/ws/live", { headers: h });
      expect(res.status).toBe(200);
      return ((await res.json()) as { events: Array<{ id: string }> }).events.map((e) => e.id).sort();
    };
    const dev = await poll(developer);
    expect(dev).toContain("evt_r6_click");
    expect(dev).not.toContain("evt_r6_pay");
    expect(dev).not.toContain("evt_r6_com");
    expect(await poll(owner)).toEqual(expect.arrayContaining(["evt_r6_click", "evt_r6_com", "evt_r6_pay"]));
  });
});

describe("4. stored live-feed events expire, and the erasure purge is retried", () => {
  class ShortLivedFeed extends LiveStreamDO {
    constructor() {
      const c = { ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} };
      super(c as never, {} as never);
    }
    setMaxAge(ms: number) {
      this.recentEventsMaxAgeMs = ms;
    }
    rowCount(): number {
      return Number(
        (this as unknown as { ctx: { storage: { sql: { exec: (q: string) => { toArray: () => Array<{ n: number }> } } } } }).ctx.storage.sql
          .exec("SELECT COUNT(*) AS n FROM recent_events")
          .toArray()[0]?.n ?? 0,
      );
    }
  }

  it("recent events older than the limit are not served and the alarm deletes them", async () => {
    const d = new ShortLivedFeed();
    const evt = { envMode: "live" as const, programId: "prg_1", summary: "s", type: "click.recorded", payload: {} };
    // A caller-supplied old timestamp doesn't matter: the row is aged from when it was stored.
    await d.broadcastEvent({ ...evt, id: "evt_a", timestamp: 1 });
    expect((await d.getRecentEvents(25)).map((e) => e.id)).toEqual(["evt_a"]);
    d.setMaxAge(5);
    await new Promise((r) => setTimeout(r, 20));
    expect(await d.getRecentEvents(25)).toEqual([]);
    expect(d.rowCount()).toBe(1);
    await d.alarm();
    expect(d.rowCount()).toBe(0);
    // A new event still shows up (legit feed).
    d.setMaxAge(24 * 60 * 60 * 1000);
    await d.broadcastEvent({ ...evt, id: "evt_b", timestamp: Date.now() });
    expect((await d.getRecentEvents(25)).map((e) => e.id)).toEqual(["evt_b"]);
  });

  it("purgeStoredStreamEvents retries a failing Durable Object call, then gives up and says so", async () => {
    let calls = 0;
    let failFirst = 1;
    const stub = {
      purgeStoredEvents: async () => {
        calls++;
        if (calls <= failFirst) throw new Error("do_unavailable");
        return { purgedEvents: 1, closedStreams: 0 };
      },
    };
    const svc = new OpenFiliateService({ LIVE_DO: { getByName: () => stub } } as never, {} as never);
    expect(await svc.purgeStoredStreamEvents("org_x", { retryDelaysMs: [0, 0] })).toBe(true);
    expect(calls).toBe(2);
    calls = 0;
    failFirst = 99;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await svc.purgeStoredStreamEvents("org_x", { retryDelaysMs: [0, 0] })).toBe(false);
    expect(calls).toBe(3);
    warn.mockRestore();
  });
});
