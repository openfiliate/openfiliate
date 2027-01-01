/**
 * Regression review, round 7 (OSS engine).
 *
 *  2. A withdrawal kept for review after a Slack approval couldn't confirm its ledger lock
 *     (`locked_in_batch` + `needs_review:` note) can be resolved from the console: every slack lock
 *     key generation still held is released under its own unlock key (never one already closed),
 *     then the request is reopened (`requested`) or declined. Reject accepts it too.
 *  4. A preferred promo code is at most 22 characters (approval may add a 2-character suffix); at
 *     approval an invalid final code is skipped and the partner is still fully approved.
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

import { buildAccrualLines, buildMaturationLines, buildPayoutLockLines, buildPayoutUnlockLines, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

describe("round 7 through the API", () => {
  const signingSecret = "regression_round7_secret_32_bytes!!!!";
  const host = "https://aff.r7.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let sq: import("node:sqlite").DatabaseSync;
  let ledgerNs: { getByName: (n: string) => ProgramLedgerDO };
  const realFetch = globalThis.fetch;
  let owner: Headers;
  let developer: Headers;
  let program = "";

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    ledgerNs = doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)) as never;
    const env = {
      DB: mem.db,
      LEDGER_DO: ledgerNs,
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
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
          headers: { "cf-connecting-ip": "203.0.113.7", ...(init.headers ?? {}) },
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    for (const [id, role] of [
      ["adm_r7_owner", "owner"],
      ["adm_r7_dev", "developer"],
    ] as const) {
      sq.prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'U', ?, 1, ?)",
      ).run(id, `${id}@r7.test`, role, now);
    }
    const session = async (sub: string, role: string) =>
      json(await signPayloadToken({ sub, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    owner = await session("adm_r7_owner", "owner");
    developer = await session("adm_r7_dev", "developer");
    const res = await call("/v1/programs", { headers: owner, body: { name: "R7", primaryLandingUrl: "https://r7.example.com", autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 } });
    program = ((await res.json()) as { data: { id: string } }).data.id;
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const ledger = () => ledgerNs.getByName(`org_default:${program}`);
  const post = (key: string, txType: string, lines: unknown, ref: [string, string]) =>
    ledger().postTransaction("org_default", program, { txId: `jtx_${key}`, idempotencyKey: key, txType, currency: "USD", referenceType: ref[0], referenceId: ref[1], lines } as never, Date.now(), "live");
  const NOTE = "needs_review: the Slack approval could not confirm the ledger lock. Check the partner's locked balance before approving or declining this request.";

  /** A funded partner with a withdrawal kept for review (locked_in_batch + needs_review note). */
  const reviewCase = async (aff: string, prq: string, amount: number, status = "locked_in_batch", note: string | null = NOTE) => {
    const now = Date.now();
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, approved_at, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, 'active', ?, ?)",
    ).run(aff, program, `${aff}@r7.test`, `${aff}@r7.test`, aff.replace(/[^a-z0-9]/g, ""), now, now);
    await post(`acc_${aff}`, "accrual", buildAccrualLines(aff, amount), ["conversion", `cv_${aff}`]);
    await post(`mat_${aff}`, "maturation", buildMaturationLines(aff, amount), ["conversion", `cv_${aff}`]);
    sq.prepare(
      // Round 8: the review marker is the review_state column (the note is partner-writable).
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, batch_id, payout_item_id, invoice_number, review_state, review_reason, requested_at, processed_at) VALUES (?, 'org_default', ?, ?, 'USD', ?, 'wise', ?, 'pbt_gone', 'pit_gone', ?, ?, ?, ?, ?)",
    ).run(prq, program, aff, amount, status, `INV-${prq}`, note ? "needs_review" : null, note, now - 1000, now);
  };
  const slackItem = (id: string, aff: string, amount: number, status: string) => {
    const now = Date.now();
    sq.prepare(
      "INSERT OR IGNORE INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES (?, 'org_default', ?, 'live', 'USD', 'cloud_auto_payout', 'failed', 1, ?, 'slack_bot', ?)",
    ).run(`pbt_${id}`, program, amount, now);
    sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES (?, 'org_default', ?, ?, 'USD', ?, 'wise', ?, ?)",
    ).run(id, `pbt_${id}`, aff, amount, status, now);
  };
  const unlocks = async (prq: string) =>
    (await ledger().exportFullState()).transactions.filter((t) => t.tx_type === "payout_unlock" && t.idempotency_key.startsWith("slack_prq_unlock:") && t.idempotency_key.includes(prq)).map((t) => t.idempotency_key);
  const reqRow = (prq: string) => sq.prepare("SELECT status, batch_id, payout_item_id, note FROM payout_requests WHERE id = ?").get(prq) as Record<string, unknown>;

  it("2. reopen: the held lock is released under its own key and the request goes back to 'requested'", async () => {
    await reviewCase("aff_r7_a", "prq_r7_a", 4000);
    await post("slack_prq_lock:prq_r7_a", "payout_lock", buildPayoutLockLines("aff_r7_a", 4000), ["payout_request", "prq_r7_a"]);
    expect(await ledger().getAffiliateBalance("aff_r7_a", "USD")).toMatchObject({ payableMinor: 0, lockedMinor: 4000 });
    // A developer (no payouts:execute) can't resolve it; approve still refuses it as it is.
    expect((await call("/v1/payout-requests/prq_r7_a/resolve", { headers: developer, body: { action: "reopen" } })).status).toBe(403);
    expect((await call("/v1/payout-requests/prq_r7_a/approve", { headers: owner, body: {} })).status).toBe(400);
    expect((await call("/v1/payout-requests/prq_r7_a/resolve", { headers: owner, body: { action: "nope" } })).status).toBe(400);

    const res = await call("/v1/payout-requests/prq_r7_a/resolve", { headers: owner, body: { action: "reopen" } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(await res.json()).toMatchObject({ resolved: true, status: "requested", releasedLocks: 1 });
    expect(reqRow("prq_r7_a")).toEqual({ status: "requested", batch_id: null, payout_item_id: null, note: null });
    expect(await ledger().getAffiliateBalance("aff_r7_a", "USD")).toMatchObject({ payableMinor: 4000, lockedMinor: 0 });
    expect(await unlocks("prq_r7_a")).toEqual(["slack_prq_unlock:prq_r7_a"]);
    // A second resolve is refused and releases nothing more.
    expect((await call("/v1/payout-requests/prq_r7_a/resolve", { headers: owner, body: { action: "reopen" } })).status).toBe(409);
    expect(await unlocks("prq_r7_a")).toEqual(["slack_prq_unlock:prq_r7_a"]);
    // The list flags review requests for the console.
    const list = (await (await call(`/v1/programs/${program}/payout-requests`, { headers: owner })).json()) as { data: Array<{ id: string; needs_review: number }> };
    expect(list.data.find((r) => r.id === "prq_r7_a")?.needs_review).toBe(0);
  });

  it("2. decline via reject: a generation whose own payout was released is skipped; only the held one is released", async () => {
    await reviewCase("aff_r7_b", "prq_r7_b", 3000);
    // Generation 0: locked, its own payout failed and was released under the item.
    await post("slack_prq_lock:prq_r7_b", "payout_lock", buildPayoutLockLines("aff_r7_b", 3000), ["payout_request", "prq_r7_b"]);
    await post("item_unlock:pit_slk_prq_r7_b_r0", "payout_unlock", buildPayoutUnlockLines("aff_r7_b", 3000), ["payout_item", "pit_slk_prq_r7_b_r0"]);
    slackItem("pit_slk_prq_r7_b_r0", "aff_r7_b", 3000, "failed_unlocked");
    // Generation 1: locked, outcome unknown (no item).
    await post("slack_prq_lock:prq_r7_b:r1", "payout_lock", buildPayoutLockLines("aff_r7_b", 3000), ["payout_request", "prq_r7_b"]);
    const list = (await (await call(`/v1/programs/${program}/payout-requests`, { headers: owner })).json()) as { data: Array<{ id: string; needs_review: number }> };
    expect(list.data.find((r) => r.id === "prq_r7_b")?.needs_review).toBe(1);

    const res = await call("/v1/payout-requests/prq_r7_b/reject", { headers: owner, body: { note: "Please request again next month" } });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(reqRow("prq_r7_b")).toEqual({ status: "rejected", batch_id: null, payout_item_id: null, note: "Please request again next month" });
    expect(await unlocks("prq_r7_b")).toEqual(["slack_prq_unlock:prq_r7_b:r1"]);
    expect(await ledger().getAffiliateBalance("aff_r7_b", "USD")).toMatchObject({ payableMinor: 3000, lockedMinor: 0 });
  });

  it("2. resolve decline works too; a live payout of the request refuses the resolution; plain locked requests still can't be rejected", async () => {
    await reviewCase("aff_r7_c", "prq_r7_c", 2500);
    await post("slack_prq_lock:prq_r7_c", "payout_lock", buildPayoutLockLines("aff_r7_c", 2500), ["payout_request", "prq_r7_c"]);
    const dec = await call("/v1/payout-requests/prq_r7_c/resolve", { headers: owner, body: { action: "decline", note: "Duplicate" } });
    expect(dec.status, await dec.clone().text()).toBe(200);
    expect(reqRow("prq_r7_c")).toMatchObject({ status: "rejected", note: "Duplicate" });
    expect(await ledger().getAffiliateBalance("aff_r7_c", "USD")).toMatchObject({ payableMinor: 2500, lockedMinor: 0 });

    // Its own payout is in flight (sent): nothing is released, the request stays for review.
    await reviewCase("aff_r7_d", "prq_r7_d", 2000);
    await post("slack_prq_lock:prq_r7_d", "payout_lock", buildPayoutLockLines("aff_r7_d", 2000), ["payout_request", "prq_r7_d"]);
    slackItem("pit_slk_prq_r7_d_r0", "aff_r7_d", 2000, "sent");
    const live = await call("/v1/payout-requests/prq_r7_d/resolve", { headers: owner, body: { action: "reopen" } });
    expect(live.status).toBe(409);
    expect(((await live.json()) as { error: { code: string } }).error.code).toBe("withdrawal_payout_in_progress");
    expect(await unlocks("prq_r7_d")).toEqual([]);
    expect(reqRow("prq_r7_d")).toMatchObject({ status: "locked_in_batch" });

    // A request in a real payout run (no review note) can't be rejected or resolved.
    await reviewCase("aff_r7_e", "prq_r7_e", 2000, "locked_in_batch", null);
    expect((await call("/v1/payout-requests/prq_r7_e/reject", { headers: owner, body: {} })).status).toBe(400);
    expect((await call("/v1/payout-requests/prq_r7_e/resolve", { headers: owner, body: { action: "reopen" } })).status).toBe(409);
    expect(reqRow("prq_r7_e")).toMatchObject({ status: "locked_in_batch" });
  });

  it("4. a preferred promo code over 22 characters is refused at sign-up; 22 is accepted", async () => {
    const join = (email: string, preferredCouponCode: string) =>
      call("/portal/api/join", { body: { programId: program, email, password: "correct-horse-9", displayName: "Applicant", preferredCouponCode } });
    const long = await join("long@r7-applicant.example.com", "A".repeat(23));
    expect(long.status).toBe(400);
    expect(((await long.json()) as { error: { code: string } }).error.code).toBe("invalid_coupon_code");
    expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE email = 'long@r7-applicant.example.com'").get()).toMatchObject({ n: 0 });
    const ok = await join("fits@r7-applicant.example.com", "B".repeat(22));
    expect(ok.status, await ok.clone().text()).toBeLessThan(300);
    expect(sq.prepare("SELECT preferred_coupon_code FROM affiliates WHERE email = 'fits@r7-applicant.example.com'").get()).toMatchObject({
      preferred_coupon_code: "B".repeat(22),
    });
  });

  it("4. approval with an invalid final code skips the code and still completes (never half-approved)", async () => {
    const now = Date.now();
    const pending = (id: string, code: string) =>
      sq.prepare(
        "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, preferred_coupon_code, created_at) VALUES (?, 'org_default', ?, 'live', ?, ?, 'P', ?, 'pending', ?, ?)",
      ).run(id, program, `${id}@r7.test`, `${id}@r7.test`, id.replace(/[^a-z0-9]/g, ""), code, now);
    // Stored before the cap: 30 characters, never a valid code.
    pending("aff_r7_long", "C".repeat(30));
    const approve = (id: string) => call(`/v1/affiliates/${id}`, { method: "PATCH", headers: owner, body: { status: "active" } });
    const a = await approve("aff_r7_long");
    expect(a.status, await a.clone().text()).toBe(200);
    expect(sq.prepare("SELECT status FROM affiliates WHERE id = 'aff_r7_long'").get()).toMatchObject({ status: "active" });
    expect(sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE affiliate_id = 'aff_r7_long'").get()).toMatchObject({ n: 0 });
    // 24 characters and taken: the suffixed code would be 26, so none is issued; still approved.
    sq.prepare(
      "INSERT INTO coupons (id, org_id, program_id, env_mode, affiliate_id, code, status, created_at, updated_at) VALUES ('cpn_r7_taken', 'org_default', ?, 'live', 'aff_r7_a', ?, 'active', ?, ?)",
    ).run(program, "D".repeat(24), now, now);
    pending("aff_r7_tk", "D".repeat(24));
    const b = await approve("aff_r7_tk");
    expect(b.status, await b.clone().text()).toBe(200);
    expect(sq.prepare("SELECT status FROM affiliates WHERE id = 'aff_r7_tk'").get()).toMatchObject({ status: "active" });
    expect(sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE affiliate_id = 'aff_r7_tk'").get()).toMatchObject({ n: 0 });
    // Legit: a 22-character preferred code that is free is issued.
    pending("aff_r7_ok", "E".repeat(22));
    expect((await approve("aff_r7_ok")).status).toBe(200);
    expect(sq.prepare("SELECT code FROM coupons WHERE affiliate_id = 'aff_r7_ok'").all()).toEqual([{ code: "E".repeat(22) }]);
  });
});
