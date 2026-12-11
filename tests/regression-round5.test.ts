/**
 * Regression review, round 5 (OSS engine).
 *
 *  2. GET /v1/webhooks/deliveries lists every delivery, but an event body (and the receiver's reply)
 *     only for event types the credential may read.
 *  3. Event permissions: conversion.* needs affiliates:read + conversions:read (bodies name the
 *     partner), coupon.redeemed the same, commission.* conversions:read + ledger:read.
 *  5. Retainer recovery keeps the marker of a paused partner (granted once active again) and drops
 *     it only for blocked / rejected / left / removed partners or a canceled retainer.
 *  6. Batch "Mark as paid" settles a Slack-approved item under the reference its lock used, so the
 *     ledger's one-close-per-lock guard holds.
 *  7. A fraud ban leaves locked store-credit payouts locked for review and says so.
 * 10. /ws/live: an API key's (or OAuth token's) console feed only carries the event types it may
 *     read; a signed-in brand user keeps the full feed; a caller can't send its own permissions.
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

import {
  buildAccrualLines,
  buildMaturationLines,
  buildPayoutLockLines,
  buildPayoutUnlockLines,
  eventStreamAllows,
  eventStreamPermissionsFor,
  signPayloadToken,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { runRetainerPayments } from "../packages/api-engine/src/retainer-routes.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

describe("3. event types need every permission reading their body needs", () => {
  it("conversion.*, coupon.redeemed and commission.* need the extra read permission", () => {
    expect(eventStreamPermissionsFor("conversion.created")).toEqual(["affiliates:read", "conversions:read"]);
    expect(eventStreamAllows("conversion.created", ["conversions:read"])).toBe(false);
    expect(eventStreamAllows("conversion.approved", ["affiliates:read", "conversions:read"])).toBe(true);
    expect(eventStreamAllows("coupon.redeemed", ["affiliates:read"])).toBe(false);
    expect(eventStreamAllows("coupon.redeemed", ["affiliates:read", "conversions:read"])).toBe(true);
    // A code rotation only carries codes: partner read is enough.
    expect(eventStreamAllows("coupon.rotated", ["affiliates:read"])).toBe(true);
    expect(eventStreamAllows("commission.manual_granted", ["conversions:read"])).toBe(false);
    expect(eventStreamAllows("commission.clawed_back", ["ledger:read"])).toBe(false);
    expect(eventStreamAllows("commission.matured", ["conversions:read", "ledger:read"])).toBe(true);
    expect(eventStreamAllows("customer.attributed", ["conversions:read"])).toBe(true);
    expect(eventStreamAllows("payout.completed", ["ledger:read"])).toBe(true);
    // Unlisted families (billing.*, trigger.*) still need every read permission.
    expect(eventStreamAllows("trigger.conversion.created", ["affiliates:read", "conversions:read"])).toBe(false);
    expect(eventStreamAllows("billing.apple_consumption_requested", ["affiliates:read", "conversions:read", "ledger:read"])).toBe(true);
  });
});

describe("round 5 through the API", () => {
  const signingSecret = "regression_round5_secret_32_bytes!!!!";
  const host = "https://aff.r5.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let sq: import("node:sqlite").DatabaseSync;
  let db: D1Database;
  let liveNs: { getByName: (n: string) => LiveStreamDO };
  let ledgerNs: { getByName: (n: string) => ProgramLedgerDO };
  const liveReqs: Request[] = [];
  const realFetch = globalThis.fetch;
  const keys: Record<string, Headers> = {};
  let owner: Headers;
  let program = "";
  let seq = 0;

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    db = mem.db;
    const seqBatch = mem.db.batch.bind(mem.db);
    (mem.db as unknown as { batch: (s: unknown[]) => Promise<unknown> }).batch = async (stmts: unknown[]) => {
      mem.sq.exec("BEGIN");
      try {
        const out = await seqBatch(stmts as never);
        mem.sq.exec("COMMIT");
        return out;
      } catch (err) {
        mem.sq.exec("ROLLBACK");
        throw err;
      }
    };
    await applyDataPlaneSchema(mem.db);
    liveNs = doNamespace(() => {
      const d = new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never);
      const orig = d.fetch.bind(d);
      (d as unknown as { fetch: (r: Request) => Promise<Response> }).fetch = (r: Request) => {
        liveReqs.push(r);
        return orig(r);
      };
      return d;
    }) as never;
    ledgerNs = doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)) as never;
    const env = {
      DB: mem.db,
      LEDGER_DO: ledgerNs,
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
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
          headers: init.headers ?? {},
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_r5', 'org_default', 'o@r5.test', 'hash', 'O', 'owner', 1, ?)",
    ).run(now);
    owner = json(await signPayloadToken({ sub: "adm_r5", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    const must = async (path: string, body: unknown) => {
      const res = await call(path, { headers: owner, body });
      const j = (await res.json()) as Record<string, any>;
      if (res.status >= 300) throw new Error(`${path}: ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
      return j;
    };
    program = (await must("/v1/programs", { name: "R5", primaryLandingUrl: "https://r5.example.com" })).data.id;
    for (const [name, scopes] of [
      ["readOnly", ["programs:read"]],
      ["partners", ["programs:read", "affiliates:read"]],
      ["sales", ["programs:read", "affiliates:read", "conversions:read"]],
    ] as const) {
      const j = await must("/v1/api-keys", { keyType: "secret", name, scopes, envMode: "live" });
      keys[name] = json(String(j.data?.key ?? j.key ?? j.data?.secret ?? ""));
    }
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const addAffiliate = (id: string, status = "active") => {
    const now = Date.now();
    const handle = `r5${id.replace(/[^a-z0-9]/gi, "").toLowerCase()}`;
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, approved_at, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, ?, ?, ?)",
    ).run(id, program, `${handle}@r5.test`, `${handle}@r5.test`, handle, status, now, now);
  };
  const ledger = () => ledgerNs.getByName(`org_default:${program}`);
  const post = (key: string, txType: string, lines: unknown, ref: [string, string]) =>
    ledger().postTransaction("org_default", program, { txId: `jtx_${key}`, idempotencyKey: key, txType, currency: "USD", referenceType: ref[0], referenceId: ref[1], lines } as never, Date.now(), "live");
  /** A matured balance of `amount` locked for payout under `ref`. */
  const lockedBalance = async (aff: string, amount: number, ref: [string, string]) => {
    const k = `${aff}_${++seq}`;
    await post(`acc_${k}`, "accrual", buildAccrualLines(aff, amount), ["conversion", `cv_${k}`]);
    await post(`mat_${k}`, "maturation", buildMaturationLines(aff, amount), ["conversion", `cv_${k}`]);
    await post(`lock_${k}`, "payout_lock", buildPayoutLockLines(aff, amount), ref);
  };

  it("2. delivery payloads come back only for event types the key may read; every row is still listed", async () => {
    const now = Date.now();
    sq.prepare(
      "INSERT INTO webhook_endpoints (id, org_id, program_id, env_mode, url, signing_secret_enc, subscribed_events_json, created_at) VALUES ('whe_r5', 'org_default', ?, 'live', 'https://hooks.r5.example.com', 'x', '[\"*\"]', ?)",
    ).run(program, now);
    const types = ["affiliate.applied", "conversion.created", "payout.completed"];
    types.forEach((type, i) =>
      sq.prepare(
        "INSERT INTO webhook_deliveries (id, org_id, endpoint_id, event_id, event_type, payload_json, http_status, response_snippet, status, created_at) VALUES (?, 'org_default', 'whe_r5', ?, ?, ?, 200, 'ok-reply', 'delivered', ?)",
      ).run(`wdl_r5_${i}`, `evt_r5_${i}`, type, JSON.stringify({ type, data: { email: `secret${i}@buyer.example.com` } }), now + i),
    );
    const list = async (h: Headers) => {
      const res = await call(`/v1/webhooks/deliveries?programId=${program}`, { headers: h });
      expect(res.status).toBe(200);
      const rows = ((await res.json()) as { data: Array<Record<string, unknown>> }).data;
      return Object.fromEntries(rows.map((r) => [String(r.event_type), r]));
    };
    // programs:read only: every row listed, no body and no reply.
    const ro = await list(keys.readOnly!);
    expect(Object.keys(ro).sort()).toEqual([...types].sort());
    for (const t of types) expect(ro[t]).toMatchObject({ payload_json: null, response_snippet: null, payload_redacted: true, status: "delivered", http_status: 200 });
    expect(JSON.stringify(ro)).not.toContain("@buyer.example.com");
    // affiliates:read: partner events only. A sale body also needs conversions:read.
    const partners = await list(keys.partners!);
    expect(String(partners["affiliate.applied"]!.payload_json)).toContain("secret0@");
    expect(partners["conversion.created"]!.payload_json).toBeNull();
    expect(partners["payout.completed"]!.payload_json).toBeNull();
    const sales = await list(keys.sales!);
    expect(String(sales["conversion.created"]!.payload_json)).toContain("secret1@");
    expect(sales["payout.completed"]!.payload_redacted).toBe(true);
    // Legit: the owner gets every body and reply.
    const own = await list(owner);
    for (const t of types) {
      expect(own[t]!.payload_redacted).toBeUndefined();
      expect(own[t]!.response_snippet).toBe("ok-reply");
    }
  });

  it("10. /ws/live: a key's feed carries only what it may read; a session keeps its feed; a caller can't send its own permissions", async () => {
    const feed = liveNs.getByName("live:org_default");
    const base = { envMode: "live" as const, programId: program, timestamp: Date.now(), summary: "s" };
    await feed.broadcastEvent({ ...base, id: "evt_f_click", type: "click.recorded", payload: { slug: "x" } });
    await feed.broadcastEvent({ ...base, id: "evt_f_conv", type: "conversion.created", payload: { email: "p@r5.test" } });
    await feed.broadcastEvent({ ...base, id: "evt_f_pay", type: "payout.completed", payload: { amountMinor: 100 } });
    const poll = async (h: Headers) => {
      const res = await call("/ws/live", { headers: h });
      expect(res.status).toBe(200);
      return ((await res.json()) as { events: Array<{ id: string }> }).events.map((e) => e.id).sort();
    };
    expect(await poll(keys.readOnly!)).toEqual([]);
    expect(await poll(keys.partners!)).toEqual(["evt_f_click"]);
    expect(await poll(keys.sales!)).toEqual(["evt_f_click", "evt_f_conv"]);
    // A header the caller sends is replaced by the credential's real permissions.
    expect(await poll({ ...keys.readOnly!, "X-OpenFiliate-Live-Perms": "affiliates:read,conversions:read,ledger:read" })).toEqual([]);
    expect(liveReqs.at(-1)!.headers.get("X-OpenFiliate-Live-Perms")).toBe("");
    // Legit: a signed-in brand user keeps the whole console feed.
    expect(await poll(owner)).toEqual(["evt_f_click", "evt_f_conv", "evt_f_pay"]);
  });

  it("6. batch mark-paid settles a Slack-approved item under its request, so its lock can't be closed again", async () => {
    const now = Date.now();
    addAffiliate("aff_r5_slack");
    await lockedBalance("aff_r5_slack", 3000, ["payout_request", "prq_r5"]);
    sq.prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES ('pbt_r5', 'org_default', ?, 'live', 'USD', 'manual_export', 'processing', 1, 3000, 'slack_bot', ?)",
    ).run(program, now);
    sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES ('pit_r5', 'org_default', 'pbt_r5', 'aff_r5_slack', 'USD', 3000, 'wise', 'locked', ?)",
    ).run(now);
    sq.prepare(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, batch_id, payout_item_id, invoice_number, requested_at) VALUES ('prq_r5', 'org_default', ?, 'aff_r5_slack', 'USD', 3000, 'wise', 'locked_in_batch', 'pbt_r5', 'pit_r5', 'INV-R5', ?)",
    ).run(program, now);
    const res = await call("/v1/payout-batches/pbt_r5/mark-paid", { headers: owner, body: { externalReference: "wire_r5" } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await ledger().getAffiliateBalance("aff_r5_slack", "USD")).toMatchObject({ lockedMinor: 0, lifetimePaidMinor: 3000 });
    // The request's lock is closed: a Slack release of it is refused instead of freeing money twice.
    await expect(post("slack_prq_unlock:prq_r5", "payout_unlock", buildPayoutUnlockLines("aff_r5_slack", 3000), ["payout_request", "prq_r5"])).rejects.toThrow(
      /already closed by payout_settle/,
    );

    // Legit: an ordinary batch item still settles under its own reference.
    addAffiliate("aff_r5_plain");
    await lockedBalance("aff_r5_plain", 1200, ["payout_item", "pit_r5_plain"]);
    sq.prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES ('pbt_r5_plain', 'org_default', ?, 'live', 'USD', 'manual_export', 'processing', 1, 1200, 'adm_r5', ?)",
    ).run(program, now);
    sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES ('pit_r5_plain', 'org_default', 'pbt_r5_plain', 'aff_r5_plain', 'USD', 1200, 'manual', 'locked', ?)",
    ).run(now);
    const plain = await call("/v1/payout-batches/pbt_r5_plain/mark-paid", { headers: owner, body: {} });
    expect(plain.status, await plain.clone().text()).toBe(200);
    expect(await ledger().getAffiliateBalance("aff_r5_plain", "USD")).toMatchObject({ lockedMinor: 0, lifetimePaidMinor: 1200 });
  });

  it("7. a fraud ban leaves a locked store-credit payout locked for review and says so; other unsent payouts are released", async () => {
    const now = Date.now();
    addAffiliate("aff_r5_ban");
    await lockedBalance("aff_r5_ban", 500, ["payout_item", "pit_r5_sc"]);
    await lockedBalance("aff_r5_ban", 700, ["payout_item", "pit_r5_wise"]);
    sq.prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES ('pbt_r5_ban', 'org_default', ?, 'live', 'USD', 'manual_export', 'processing', 1, 1200, 'adm_r5', ?)",
    ).run(program, now);
    for (const [id, rail, amount] of [["pit_r5_sc", "store_credit", 500], ["pit_r5_wise", "wise", 700]] as const) {
      sq.prepare(
        "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES (?, 'org_default', 'pbt_r5_ban', 'aff_r5_ban', 'USD', ?, ?, 'locked', ?)",
      ).run(id, amount, rail, now);
    }
    const res = await call("/v1/affiliates/aff_r5_ban", { method: "PATCH", headers: owner, body: { status: "banned_fraud", rejectionReason: "Fake sales" } });
    const j = (await res.json()) as Record<string, any>;
    expect(res.status, JSON.stringify(j)).toBe(200);
    expect(j.heldPayoutItemIds).toEqual(["pit_r5_sc"]);
    expect(j.notice).toContain("store-credit");
    const status = (id: string) => (sq.prepare("SELECT status FROM payout_items WHERE id = ?").get(id) as { status: string }).status;
    expect(status("pit_r5_sc")).toBe("locked");
    expect(status("pit_r5_wise")).toBe("failed_unlocked");
    // Only the store-credit amount is still locked in the ledger.
    expect((await ledger().getAffiliateBalance("aff_r5_ban", "USD")).lockedMinor).toBe(500);
  });

  it("5. retainer recovery keeps a paused partner's claimed instalment and drops it only for terminal states", async () => {
    const now = Date.now();
    const stale = now - 60 * 60_000;
    const cases = [
      ["paused", "paused", null, "active"],
      ["banned", "banned_fraud", null, "active"],
      ["left", "paused", now - 1000, "active"],
      ["canceled", "active", null, "canceled"],
    ] as const;
    for (const [name, affStatus, leftAt, retStatus] of cases) {
      const aff = `aff_r5_ret_${name}`;
      addAffiliate(aff, affStatus);
      if (leftAt) sq.prepare("UPDATE affiliates SET left_program_at = ? WHERE id = ?").run(leftAt, aff);
      sq.prepare(
        "INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_at) VALUES (?, 'org_default', ?, ?, 1000, 'USD', 1, 3, 1, ?, ?, 'Retainer', ?)",
      ).run(`ret_r5_${name}`, program, aff, now + 30 * 86_400_000, retStatus, now);
      sq.prepare("INSERT INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, 'org_default', ?, ?, ?)").run(
        `retainer_grant:ret_r5_${name}:1`,
        JSON.stringify({ retainerId: `ret_r5_${name}`, n: 1 }),
        stale,
        now + 86_400_000,
      );
    }
    const granted: string[] = [];
    const service = {
      grantManualCommission: async (_db: unknown, _ctx: unknown, input: { affiliateId: string }) => {
        granted.push(input.affiliateId);
        return {};
      },
    };
    const marker = (name: string) => sq.prepare("SELECT created_at FROM operation_idempotency WHERE scope_key = ?").get(`retainer_grant:ret_r5_${name}:1`) as { created_at: number } | undefined;

    await runRetainerPayments(db, service as never, now);
    expect(granted).toEqual([]);
    expect(marker("paused")).toBeDefined(); // kept, looked at again later
    expect(marker("paused")!.created_at).toBeGreaterThan(stale);
    for (const n of ["banned", "left", "canceled"]) expect(marker(n), n).toBeUndefined();

    // Legit: once the partner is active again, the owed instalment is granted exactly once.
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = 'aff_r5_ret_paused'").run();
    await runRetainerPayments(db, service as never, now + 2 * 86_400_000);
    expect(granted).toEqual(["aff_r5_ret_paused"]);
    expect(marker("paused")).toBeUndefined();
  });
});
