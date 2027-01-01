/**
 * Regression review, round 8 (OSS engine).
 *
 *  1. "Needs review" (a Slack approval that couldn't confirm its ledger lock) is the
 *     `payout_requests.review_state` column, set only by that flow. A partner-written note starting
 *     with `needs_review:` no longer makes an in-flight withdrawal resolvable (Reopen used to detach
 *     its live payout and let it be paid again). Resolve also refuses when the request is tied to a
 *     payout a Slack approval didn't make, or to any payout of it that is locked/sent/settled. The
 *     internal review reason never reaches the partner.
 *  2. Resolve's "earlier Slack payout already released" check is time-bounded like the Slack flow:
 *     an older withdrawal's released payout no longer stops the held lock from being released.
 *  3. Approval: a promo code whose row was created but whose quota write failed is kept (retried
 *     once, else audited as `coupon.quota_sync_failed` with a warning); redemption re-syncs it.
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

import { buildAccrualLines, buildMaturationLines, buildPayoutLockLines, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

describe("round 8 through the API", () => {
  const signingSecret = "regression_round8_secret_32_bytes!!!!";
  const host = "https://aff.r8.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let sq: import("node:sqlite").DatabaseSync;
  let ledgerNs: { getByName: (n: string) => ProgramLedgerDO };
  let couponNs: { getByName: (n: string) => CouponCoordinatorDO };
  const realFetch = globalThis.fetch;
  let owner: Headers;
  let program = "";
  /** Number of upcoming coupon-quota writes that fail (a coupon coordinator outage). */
  let failQuotaWrites = 0;

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    ledgerNs = doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)) as never;
    couponNs = doNamespace(() => {
      const real = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
      return new Proxy(real, {
        get(target, prop) {
          if (prop === "upsertCouponQuota") {
            return async (cfg: unknown) => {
              if (failQuotaWrites > 0) {
                failQuotaWrites--;
                throw new Error("coupon coordinator unavailable");
              }
              return target.upsertCouponQuota(cfg as never);
            };
          }
          const v = (target as unknown as Record<string | symbol, unknown>)[prop];
          return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
      });
    }) as never;
    const env = {
      DB: mem.db,
      LEDGER_DO: ledgerNs,
      COUPON_DO: couponNs,
      LIVE_DO: doNamespace(
        () => new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never),
      ),
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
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
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_r8_owner', 'org_default', 'o@r8.test', 'hash', 'U', 'owner', 1, ?)",
    ).run(now);
    owner = json(await signPayloadToken({ sub: "adm_r8_owner", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    const res = await call("/v1/programs", { headers: owner, body: { name: "R8", primaryLandingUrl: "https://r8.example.com", autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 } });
    program = ((await res.json()) as { data: { id: string } }).data.id;
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const ledger = () => ledgerNs.getByName(`org_default:${program}`);
  const post = (key: string, txType: string, lines: unknown, ref: [string, string]) =>
    ledger().postTransaction("org_default", program, { txId: `jtx_${key}`, idempotencyKey: key, txType, currency: "USD", referenceType: ref[0], referenceId: ref[1], lines } as never, Date.now(), "live");
  const REASON = "The Slack approval could not confirm the ledger lock. Check the partner's locked balance before approving or declining this request.";

  /** A funded partner with a locked_in_batch withdrawal (review marker and note as given). */
  const lockedRequest = async (
    aff: string,
    prq: string,
    amount: number,
    opts: { reviewState: string | null; note?: string | null; batchId?: string; payoutItemId?: string; requestedAt?: number },
  ) => {
    const now = Date.now();
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, approved_at, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, 'active', ?, ?)",
    ).run(aff, program, `${aff}@r8.test`, `${aff}@r8.test`, aff.replace(/[^a-z0-9]/g, ""), now, now);
    await post(`acc_${aff}`, "accrual", buildAccrualLines(aff, amount), ["conversion", `cv_${aff}`]);
    await post(`mat_${aff}`, "maturation", buildMaturationLines(aff, amount), ["conversion", `cv_${aff}`]);
    sq.prepare(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, batch_id, payout_item_id, invoice_number, note, review_state, review_reason, requested_at, processed_at) VALUES (?, 'org_default', ?, ?, 'USD', ?, 'wise', 'locked_in_batch', ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      prq,
      program,
      aff,
      amount,
      opts.batchId ?? "pbt_r8_gone",
      opts.payoutItemId ?? null,
      `INV-${prq}`,
      opts.note ?? null,
      opts.reviewState,
      opts.reviewState ? REASON : null,
      opts.requestedAt ?? now - 1000,
      now,
    );
  };
  const item = (id: string, batchId: string, aff: string, amount: number, status: string, createdBy = "merchant_user", createdAt = Date.now()) => {
    sq.prepare(
      "INSERT OR IGNORE INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES (?, 'org_default', ?, 'live', 'USD', 'cloud_auto_payout', 'processing', 1, ?, ?, ?)",
    ).run(batchId, program, amount, createdBy, createdAt);
    sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES (?, 'org_default', ?, ?, 'USD', ?, 'wise', ?, ?)",
    ).run(id, batchId, aff, amount, status, createdAt);
  };
  const reqRow = (prq: string) =>
    sq.prepare("SELECT status, batch_id, payout_item_id, note, review_state, review_reason FROM payout_requests WHERE id = ?").get(prq) as Record<string, unknown>;
  const unlocks = async (prq: string) =>
    (await ledger().exportFullState()).transactions
      .filter((t) => t.tx_type === "payout_unlock" && t.idempotency_key.startsWith("slack_prq_unlock:") && t.idempotency_key.includes(prq))
      .map((t) => t.idempotency_key);
  const listRow = async (prq: string) =>
    ((await (await call(`/v1/programs/${program}/payout-requests`, { headers: owner })).json()) as { data: Array<{ id: string; needs_review: number }> }).data.find(
      (r) => r.id === prq,
    );
  const errCode = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

  it("1. a partner note 'needs_review: ...' on an in-flight withdrawal does not make it resolvable", async () => {
    // A normal approval: its payout is sent. The partner wrote the review prefix into their own note.
    await lockedRequest("aff_r8_atk", "prq_r8_atk", 5000, {
      reviewState: null,
      note: "needs_review: please release",
      batchId: "pbt_r8_live",
      payoutItemId: "pit_r8_live",
    });
    item("pit_r8_live", "pbt_r8_live", "aff_r8_atk", 5000, "sent");
    expect((await listRow("prq_r8_atk"))?.needs_review).toBe(0);
    const reopen = await call("/v1/payout-requests/prq_r8_atk/resolve", { headers: owner, body: { action: "reopen" } });
    expect(reopen.status).toBe(409);
    expect(await errCode(reopen)).toBe("invalid_status");
    expect((await call("/v1/payout-requests/prq_r8_atk/resolve", { headers: owner, body: { action: "decline" } })).status).toBe(409);
    expect((await call("/v1/payout-requests/prq_r8_atk/reject", { headers: owner, body: {} })).status).toBe(400);
    expect(reqRow("prq_r8_atk")).toMatchObject({ status: "locked_in_batch", batch_id: "pbt_r8_live", payout_item_id: "pit_r8_live" });
  });

  it("1. a review request tied to a non-Slack payout, or to a live payout of it, is refused; nothing is released", async () => {
    // Marked for review, but its payout_item_id names a payout a Slack approval didn't make.
    await lockedRequest("aff_r8_fx", "prq_r8_fx", 3000, { reviewState: "needs_review", payoutItemId: "pit_r8_other" });
    item("pit_r8_other", "pbt_r8_other", "aff_r8_fx", 3000, "failed_unlocked");
    await post("slack_prq_lock:prq_r8_fx", "payout_lock", buildPayoutLockLines("aff_r8_fx", 3000), ["payout_request", "prq_r8_fx"]);
    const foreign = await call("/v1/payout-requests/prq_r8_fx/resolve", { headers: owner, body: { action: "reopen" } });
    expect(foreign.status).toBe(409);
    expect(await errCode(foreign)).toBe("withdrawal_payout_not_from_slack");
    expect((await call("/v1/payout-requests/prq_r8_fx/reject", { headers: owner, body: {} })).status).toBe(409);
    expect(await unlocks("prq_r8_fx")).toEqual([]);
    expect(reqRow("prq_r8_fx")).toMatchObject({ status: "locked_in_batch", review_state: "needs_review" });

    // Marked for review, and a payout in its batch is still locked (in progress).
    await lockedRequest("aff_r8_lk", "prq_r8_lk", 2000, { reviewState: "needs_review", batchId: "pbt_r8_lk" });
    item("pit_r8_inbatch", "pbt_r8_lk", "aff_r8_lk", 2000, "locked", "slack_bot");
    await post("slack_prq_lock:prq_r8_lk", "payout_lock", buildPayoutLockLines("aff_r8_lk", 2000), ["payout_request", "prq_r8_lk"]);
    const live = await call("/v1/payout-requests/prq_r8_lk/resolve", { headers: owner, body: { action: "reopen" } });
    expect(live.status).toBe(409);
    expect(await errCode(live)).toBe("withdrawal_payout_in_progress");
    expect(await unlocks("prq_r8_lk")).toEqual([]);
    expect(reqRow("prq_r8_lk")).toMatchObject({ status: "locked_in_batch" });
  });

  it("1. legit: a request marked by the Slack flow is flagged and reopened; the partner's own note is kept; the partner never sees the review reason", async () => {
    await lockedRequest("aff_r8_ok", "prq_r8_ok", 4000, { reviewState: "needs_review", note: "Thanks!" });
    await post("slack_prq_lock:prq_r8_ok", "payout_lock", buildPayoutLockLines("aff_r8_ok", 4000), ["payout_request", "prq_r8_ok"]);
    expect((await listRow("prq_r8_ok"))?.needs_review).toBe(1);

    // The partner's portal view has no review markers or reason.
    const now = Date.now();
    const portal = json(await signPayloadToken({ sub: "aff_r8_ok", orgId: "org_default", programId: program, scope: "portal_session", iat: now, exp: now + 600_000 }, signingSecret));
    const me = await call("/portal/api/me", { headers: portal });
    expect(me.status, await me.clone().text()).toBe(200);
    const meText = await me.text();
    expect(meText).toContain("prq_r8_ok");
    expect(meText).not.toContain("review_reason");
    expect(meText).not.toContain("review_state");
    expect(meText).not.toContain("Slack approval could not confirm");
    const portalList = await (await call("/portal/api/payout-requests", { headers: portal })).text();
    expect(portalList).toContain("prq_r8_ok");
    expect(portalList).not.toContain("Slack approval could not confirm");

    const res = await call("/v1/payout-requests/prq_r8_ok/resolve", { headers: owner, body: { action: "reopen" } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(reqRow("prq_r8_ok")).toEqual({ status: "requested", batch_id: null, payout_item_id: null, note: "Thanks!", review_state: null, review_reason: null });
    expect(await unlocks("prq_r8_ok")).toEqual(["slack_prq_unlock:prq_r8_ok"]);
    expect(await ledger().getAffiliateBalance("aff_r8_ok", "USD")).toMatchObject({ payableMinor: 4000, lockedMinor: 0 });
  });

  it("1. a review marker is dropped once the request leaves locked_in_batch by any path (never inherited by a later approval)", async () => {
    await lockedRequest("aff_r8_st", "prq_r8_st", 1000, { reviewState: "needs_review" });
    sq.prepare("UPDATE payout_requests SET status = 'failed_unlocked' WHERE id = 'prq_r8_st'").run();
    expect(reqRow("prq_r8_st")).toMatchObject({ status: "failed_unlocked", review_state: null, review_reason: null });
    // Approved again normally: in flight, not resolvable.
    sq.prepare("UPDATE payout_requests SET status = 'locked_in_batch' WHERE id = 'prq_r8_st'").run();
    expect((await listRow("prq_r8_st"))?.needs_review).toBe(0);
    expect((await call("/v1/payout-requests/prq_r8_st/resolve", { headers: owner, body: { action: "reopen" } })).status).toBe(409);
  });

  it("2. an older withdrawal's released legacy Slack payout doesn't stop the held lock from being released", async () => {
    const tenDaysAgo = Date.now() - 10 * 86_400_000;
    // A released legacy (random-id) Slack payout of the same amount, made long before this request.
    await lockedRequest("aff_r8_tb", "prq_r8_tb", 1500, { reviewState: "needs_review" });
    item("pit_r8_oldlegacy", "pbt_r8_oldlegacy", "aff_r8_tb", 1500, "failed_unlocked", "slack_bot", tenDaysAgo);
    await post("slack_prq_lock:prq_r8_tb", "payout_lock", buildPayoutLockLines("aff_r8_tb", 1500), ["payout_request", "prq_r8_tb"]);
    const res = await call("/v1/payout-requests/prq_r8_tb/resolve", { headers: owner, body: { action: "reopen" } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ resolved: true, releasedLocks: 1 });
    expect(await unlocks("prq_r8_tb")).toEqual(["slack_prq_unlock:prq_r8_tb"]);
    expect(await ledger().getAffiliateBalance("aff_r8_tb", "USD")).toMatchObject({ payableMinor: 1500, lockedMinor: 0 });
  });

  describe("3. approval when the coupon quota write fails", () => {
    const pending = (id: string, code: string) => {
      const now = Date.now();
      sq.prepare(
        "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, preferred_coupon_code, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, 'pending', ?, ?)",
      ).run(id, program, `${id}@r8.test`, `${id}@r8.test`, id.replace(/[^a-z0-9]/g, ""), code, now);
    };
    const approve = (id: string) => call(`/v1/affiliates/${id}`, { method: "PATCH", headers: owner, body: { status: "active" } });

    it("retry fails: the code is kept, audited, a warning is returned, and redemption re-syncs the quota", async () => {
      pending("aff_r8_cq", "R8QUOTA");
      failQuotaWrites = 2;
      const res = await approve("aff_r8_cq");
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as { autoCoupon: { code: string } | null; warnings?: string[] };
      expect(body.autoCoupon?.code).toBe("R8QUOTA");
      expect(body.warnings?.[0]).toContain("R8QUOTA");
      expect(sq.prepare("SELECT status FROM affiliates WHERE id = 'aff_r8_cq'").get()).toMatchObject({ status: "active" });
      expect(sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'coupon.quota_sync_failed'").get()).toMatchObject({ n: 1 });
      const stub = couponNs.getByName(`org_default:${program}`);
      expect(await stub.getCouponStats("R8QUOTA")).toBeNull();

      // First use: the redemption path writes the missing quota from the coupon row and succeeds.
      const key = (await (await call("/v1/api-keys", { headers: owner, body: { keyType: "secret", programId: program } })).json()) as { key: string };
      const redeem = await call("/v1/sdk/coupons/redeem", {
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key.key}` },
        body: { code: "R8QUOTA", customerExternalId: "cus_r8_buyer", programId: program },
      });
      expect(redeem.status, await redeem.clone().text()).toBe(200);
      expect(((await redeem.json()) as { valid: boolean }).valid).toBe(true);
      expect(await stub.getCouponStats("R8QUOTA")).not.toBeNull();
    });

    it("retry succeeds: the code is issued with its quota and no warning", async () => {
      pending("aff_r8_cr", "R8RETRY");
      failQuotaWrites = 1;
      const res = await approve("aff_r8_cr");
      expect(res.status).toBe(200);
      const body = (await res.json()) as { autoCoupon: { code: string } | null; warnings?: string[] };
      expect(body.autoCoupon?.code).toBe("R8RETRY");
      expect(body.warnings).toBeUndefined();
      expect(await couponNs.getByName(`org_default:${program}`).getCouponStats("R8RETRY")).not.toBeNull();
      expect(failQuotaWrites).toBe(0);
    });
  });
});

describe("round 8 follow-up: withdrawals kept for review before review_state existed", () => {
  it("backfills only rows the Slack flow's own audit entry recorded, never a partner-written note", async () => {
    const { db, sq } = createMemoryD1();
    await applyDataPlaneSchema(db as unknown as D1Database);
    sq.exec("PRAGMA foreign_keys = OFF");
    const ins = sq.prepare(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, requested_amount_minor, status, invoice_number, note, requested_at) VALUES (?, 'org_bf', 'prg_bf', ?, 5000, 'locked_in_batch', ?, ?, 1)",
    );
    ins.run("prq_slack", "aff_a", "INV-1", "needs_review: Slack could not confirm the ledger lock");
    ins.run("prq_spoof", "aff_b", "INV-2", "needs_review: please check");
    // Resolved earlier, then locked again normally under a new batch: the old episode must not re-flag it.
    ins.run("prq_relocked", "aff_c", "INV-3", null);
    sq.exec("UPDATE payout_requests SET batch_id = 'pb_slack' WHERE id = 'prq_slack'");
    sq.exec("UPDATE payout_requests SET batch_id = 'pb_normal' WHERE id = 'prq_relocked'");
    const audit = sq.prepare(
      "INSERT INTO audit_logs (id, org_id, actor_type, actor_id, action, target_type, target_id, diff_json, created_at) VALUES (?, 'org_bf', 'system_workflow', 'slack_bot', 'payout_request.needs_review', 'payout_request', ?, ?, 2)",
    );
    audit.run("aud_bf", "prq_slack", JSON.stringify({ batchId: "pb_slack" }));
    audit.run("aud_old", "prq_relocked", JSON.stringify({ batchId: "pb_old_slack" }));
    // Force the schema step to run again, as a deploy with a changed schema does.
    sq.exec("DELETE FROM data_plane_schema_meta");
    // A fresh binding object over the same database (the schema step caches the objects it has seen).
    await applyDataPlaneSchema({ ...db } as unknown as D1Database);
    const state = (id: string) => (sq.prepare("SELECT review_state FROM payout_requests WHERE id = ?").get(id) as { review_state: string | null }).review_state;
    expect(state("prq_slack")).toBe("needs_review");
    expect(state("prq_spoof")).toBeNull();
    expect(state("prq_relocked")).toBeNull();
  });
});
