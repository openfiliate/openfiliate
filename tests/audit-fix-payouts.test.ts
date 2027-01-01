import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import { encryptAesGcm, renderTaxFormActionRequiredEmail, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { executeMerchantByokBatch, partnerFacingPayoutFailure, resolveEffectivePayoutSettings } from "../packages/integrations/src/index.js";

// Security/UX audit follow-up for the OSS payout pipeline: each test shows the broken behaviour is
// gone and the legitimate path still works.

type J = Record<string, any>;
type Tx = { txType: string; idempotencyKey: string; referenceId?: string };

function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => (sq.exec(sql), { count: 1, duration: 0 }),
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    storage: {
      setAlarm: async () => {},
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return empty;
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return {
              toArray: () => rows,
              one: () => {
                if (rows.length === 0) throw new Error("Expected one row");
                return rows[0];
              },
              [Symbol.iterator]: () => rows[Symbol.iterator](),
            };
          }
          stmt.run(...norm);
          return empty;
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

const SIGNING_SECRET = "audit_fix_payouts_secret_32_bytes_min!!";

async function setup(opts: { env?: Record<string, unknown>; holdWindowDays?: number; minPayoutMinor?: number } = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const realLedger = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const txLog: Tx[] = [];
  // Hook run before a posting reaches the real ledger (to interleave requests or inject failures).
  const hooks: { beforePost?: (tx: Tx) => Promise<void> } = {};
  const ledger = new Proxy(realLedger, {
    get(target, prop, recv) {
      if (prop === "postTransaction") {
        return async (o: string, p: string, tx: Tx, ...rest: unknown[]) => {
          await hooks.beforePost?.(tx);
          txLog.push({ txType: tx.txType, idempotencyKey: tx.idempotencyKey, referenceId: tx.referenceId });
          return (target.postTransaction as (...a: unknown[]) => unknown).call(target, o, p, tx, ...rest);
        };
      }
      const v = Reflect.get(target, prop, recv);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledger),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET,
    ...opts.env,
  };
  const waits: Promise<unknown>[] = [];
  const execCtx = { waitUntil: (p: Promise<unknown>) => waits.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) =>
    selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, execCtx);
  const now = Date.now();
  const mkAdmin = async (id: string, role: string) => {
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'Admin', ?, 1, ?)",
    ).run(id, `${id}@acme.io`, role, now);
    const jwt = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING_SECRET);
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const send = async (method: string, path: string, body: unknown, headers: Record<string, string>) => {
    const res = await call(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {}
    return { status: res.status, json, text };
  };
  const H = await mkAdmin("adm_owner", "owner");
  const prog = await send(
    "POST",
    "/v1/programs",
    {
      name: "Acme Partners",
      slug: "acme-partners",
      currency: "USD",
      primaryLandingUrl: "https://acme.io/pricing",
      defaultRateBps: 2000,
      holdWindowDays: opts.holdWindowDays ?? 0,
      minPayoutMinor: opts.minPayoutMinor ?? 1000,
    },
    H,
  );
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const mkAff = async (handle: string) => {
    const r = await send("POST", "/v1/affiliates", { programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status: "active" }, H);
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const portal = async (affId: string) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000 }, SIGNING_SECRET)}`,
  });
  let orderSeq = 0;
  const order = async (handle: string, amountMinor = 10_000) => {
    const orderId = `ord_${++orderSeq}`;
    const r = await send(
      "POST",
      "/v1/conversions",
      { programId, externalOrderId: orderId, customerExternalId: `cus_${orderSeq}`, amountMinor, currency: "USD", eventKind: "one_time", referralHandle: handle },
      H,
    );
    expect(r.status).toBeLessThan(300);
    return { orderId, conversionId: r.json.conversion.id as string };
  };
  const mature = (asOfMs = Date.now() + 90 * 86_400_000) => send("POST", `/v1/programs/${programId}/mature`, { asOfMs }, H);
  const saveConfig = (cfg: Record<string, unknown>) =>
    send("PUT", `/v1/programs/${programId}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 1000, ...cfg }, H);
  const bal = (affId: string) => realLedger.getAffiliateBalance(affId, "USD");
  const row = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).get(...(args as never[])) as T;
  const rows = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).all(...(args as never[])) as T[];
  const service = () => new OpenFiliateService(env as never, { payouts: { mode: "self_managed_api" } } as never);
  return { db, sq, env, call, send, mkAdmin, H, programId, mkAff, portal, order, mature, saveConfig, bal, row, rows, txLog, hooks, realLedger, waits, execCtx, selfHostMod, service } as const;
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Inserts a payout batch with items in the given statuses (raw rows, for export/reconciler tests). */
function seedBatch(t: Setup, affId: string, statuses: string[], opts: { batchStatus?: string; mode?: string; rail?: string; createdAt?: number; refs?: Array<string | null> } = {}) {
  const batchId = `pbt_seed_${Math.random().toString(36).slice(2, 10)}`;
  const at = opts.createdAt ?? Date.now();
  t.sq
    .prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES (?, 'org_default', ?, 'live', 'USD', ?, ?, 1, 0, 'adm_owner', ?)",
    )
    .run(batchId, t.programId, opts.mode ?? "manual_export", opts.batchStatus ?? "processing", at);
  const ids = statuses.map((st, i) => {
    const id = `pit_${st}_${i}_${batchId.slice(-6)}`;
    t.sq
      .prepare(
        "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, external_transfer_id, status, created_at) VALUES (?, 'org_default', ?, ?, 'USD', 2500, ?, ?, ?, ?)",
      )
      .run(id, batchId, affId, opts.rail ?? "paypal", opts.refs?.[i] ?? null, st, at);
    return id;
  });
  return { batchId, ids };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("audit fixes: payout pipeline (OSS engine)", () => {
  it("1. payout CSV exports list only items still due to be paid", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const { batchId, ids } = seedBatch(t, maya, ["locked", "sent", "held_missing_tax", "failed_unlocked", "settled"]);
    for (const format of ["generic", "paypal", "wise", "stripe"]) {
      const res = await t.send("GET", `/v1/payout-batches/${batchId}/export.csv?format=${format}`, undefined, t.H);
      expect(res.status).toBe(200);
      const dataLines = res.text.trim().split("\n").slice(1);
      expect(dataLines).toHaveLength(2);
    }
    const generic = await t.send("GET", `/v1/payout-batches/${batchId}/export.csv`, undefined, t.H);
    expect(generic.text.split("\n")[0]).toContain(",status");
    expect(generic.text).toContain(ids[0]);
    expect(generic.text).toContain(ids[1]);
    for (const skipped of ids.slice(2)) expect(generic.text).not.toContain(skipped);
  });

  it("2. a refund racing the maturation cron books the reduction once, as a clawback of the matured amount", async () => {
    const t = await setup({ holdWindowDays: 30 });
    const maya = await t.mkAff("maya");
    const { conversionId } = await t.order("maya", 10_000);
    const com = t.row<{ id: string; amount_minor: number; status: string }>("SELECT id, amount_minor, status FROM commissions WHERE conversion_id = ?", conversionId);
    expect([com.amount_minor, com.status]).toEqual([2000, "pending"]);

    // The refund lands while the cron is between reading the row and posting the maturation.
    let fired = false;
    t.hooks.beforePost = async (tx) => {
      if (tx.txType !== "maturation" || fired) return;
      fired = true;
      const refund = await t.send("POST", `/v1/conversions/${conversionId}/refund`, { refundAmountMinor: 5000, reason: "Customer refund half", externalRefundId: "re_race_half" }, t.H);
      expect(refund.status).toBe(200);
    };
    const res = await t.mature();
    expect(res.json.maturedCount).toBe(1);
    expect(fired).toBe(true);

    const after = t.row<{ amount_minor: number; status: string }>("SELECT amount_minor, status FROM commissions WHERE id = ?", com.id);
    expect(after).toEqual({ amount_minor: 1000, status: "approved" });
    const b = await t.bal(maya);
    // Old behaviour: pending went to -1000 and payable stayed 2000 (the reduction was lost).
    expect(b.pendingMinor).toBe(0);
    expect(b.payableMinor).toBe(1000);
    const types = t.txLog.filter((x) => x.referenceId === com.id).map((x) => x.txType);
    expect(types).toContain("clawback");
    expect(types.filter((x) => x === "maturation")).toHaveLength(1);
    expect(t.txLog.some((x) => x.txType === "pending_adjustment" && x.referenceId === com.id)).toBe(false);
    expect((await t.realLedger.auditLedgerIntegrity()).balanced).toBe(true);

    // Legitimate path: a refund before the cron reverses pending, and the cron matures the rest.
    t.hooks.beforePost = undefined;
    const second = await t.order("maya", 10_000);
    // A partial refund without a refund id is refused: a retry of it could never be recognised.
    const keyless = await t.send("POST", `/v1/conversions/${second.conversionId}/refund`, { refundAmountMinor: 5000, reason: "Partial refund" }, t.H);
    expect(keyless.status).toBe(400);
    expect((await t.send("POST", `/v1/conversions/${second.conversionId}/refund`, { refundAmountMinor: 5000, reason: "Partial refund", externalRefundId: "re_second_half" }, t.H)).status).toBe(200);
    // The same refund sent again (a retry) is applied once.
    expect((await t.send("POST", `/v1/conversions/${second.conversionId}/refund`, { refundAmountMinor: 5000, reason: "Partial refund", externalRefundId: "re_second_half" }, t.H)).status).toBe(200);
    await t.mature();
    expect((await t.bal(maya)).payableMinor).toBe(2000);
    expect((await t.bal(maya)).pendingMinor).toBe(0);
  });

  it("3. one commission that can't be matured never stops the others (or the other programs)", async () => {
    const t = await setup({ holdWindowDays: 30 });
    const maya = await t.mkAff("maya");
    await t.order("maya");
    await t.order("maya");
    const coms = t.rows<{ id: string }>("SELECT id FROM commissions WHERE affiliate_id = ? ORDER BY created_at ASC, id ASC", maya);
    t.hooks.beforePost = async (tx) => {
      if (tx.txType === "maturation" && tx.referenceId === coms[0]!.id) throw new Error("ledger unavailable");
    };
    const res = await t.mature();
    expect(res.status).toBe(200);
    expect(res.json.maturedCount).toBe(1);
    const first = t.row<{ status: string; matures_at: number }>("SELECT status, matures_at FROM commissions WHERE id = ?", coms[0]!.id);
    expect(first.status).toBe("pending");
    expect(t.row<{ status: string }>("SELECT status FROM commissions WHERE id = ?", coms[1]!.id).status).toBe("approved");
    expect(t.row<{ n: number }>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'commission.maturation_deferred' AND target_id = ?", coms[0]!.id).n).toBe(1);
    expect((await t.bal(maya)).payableMinor).toBe(2000);

    // Per program in the cron: a program whose maturation throws doesn't stop the next one.
    const other = await t.send("POST", "/v1/programs", { name: "Beta", slug: "beta", currency: "USD", primaryLandingUrl: "https://beta.io", defaultRateBps: 2000, holdWindowDays: 0 }, t.H);
    const seen: string[] = [];
    vi.spyOn(OpenFiliateService.prototype, "maturePendingCommissions").mockImplementation(async (_db, _org, programId) => {
      seen.push(programId);
      if (programId === t.programId) throw new Error("bad program");
      return { maturedCount: 0, totalMaturedMinor: 0 };
    });
    await t.selfHostMod.default.scheduled!({} as never, t.env as never, t.execCtx);
    await Promise.all(t.waits);
    expect(seen).toEqual(expect.arrayContaining([t.programId, other.json.data.id]));
  });

  it("4. the scheduled monthly run still happens after a manual batch earlier that day, and only once", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const sam = await t.mkAff("sam");
    await t.order("maya", 50_000);
    await t.order("sam", 50_000);
    await t.mature();
    expect((await t.saveConfig({ scheduleFrequency: "monthly_1st", requireVerifiedTaxForm: false })).status).toBeLessThan(300);
    // The merchant paid Sam by hand this morning.
    const manual = await t.send("POST", "/v1/payout-batches", { programId: t.programId, affiliateIds: [sam] }, t.H);
    expect(manual.status).toBe(201);
    expect(t.row<{ created_by_user_id: string }>("SELECT created_by_user_id FROM payout_batches WHERE id = ?", manual.json.batchId).created_by_user_id).toBe("adm_owner");

    const first = new Date();
    first.setUTCDate(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1, 9) });
    // Today's manual batch must look like "today" to the cron.
    t.sq.prepare("UPDATE payout_batches SET created_at = ?").run(Date.now() - 3_600_000);
    const runCron = async () => {
      await t.selfHostMod.default.scheduled!({} as never, t.env as never, t.execCtx);
      await Promise.all(t.waits.splice(0));
    };
    await runCron();
    const cronBatches = t.rows<{ id: string }>("SELECT id FROM payout_batches WHERE created_by_user_id = 'cron_scheduler'");
    expect(cronBatches).toHaveLength(1);
    expect(t.row<{ n: number }>("SELECT COUNT(*) AS n FROM payout_items WHERE batch_id = ? AND affiliate_id = ?", cronBatches[0]!.id, maya).n).toBe(1);
    await runCron();
    expect(t.rows("SELECT id FROM payout_batches WHERE created_by_user_id = 'cron_scheduler'")).toHaveLength(1);
  });

  it("a partner who left the program can still withdraw what they earned; a partner the brand paused can't", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const leo = await t.mkAff("leo");
    await t.order("maya", 50_000);
    await t.order("leo", 50_000);
    await t.mature();
    await t.saveConfig({ requireVerifiedTaxForm: false });
    t.sq.prepare("UPDATE affiliates SET status = 'paused', left_program_at = ?, rejection_reason = 'Partner left the program: Taking a break' WHERE id = ?").run(Date.now(), maya);
    t.sq.prepare("UPDATE affiliates SET status = 'paused', rejection_reason = 'Paused by the brand for review' WHERE id = ?").run(leo);
    const PM = await t.portal(maya);
    const PL = await t.portal(leo);
    expect((await t.send("PUT", "/portal/api/payout-settings", { payoutMethodType: "paypal", payoutDestination: "maya@pay.test" }, PM)).status).toBeLessThan(300);
    expect((await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, PM)).status).toBe(201);
    // Leaving doesn't reopen anything else: no new links.
    expect((await t.send("POST", "/portal/api/links", { destinationUrl: "https://shop.test/x" }, PM)).status).toBe(403);
    expect((await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, PL)).status).toBe(403);
  });

  it("5. a withdrawal whose lock fails is released cleanly and can be approved again", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.saveConfig({ requireVerifiedTaxForm: false });
    const P = await t.portal(maya);
    const reqRes = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, P);
    expect(reqRes.status).toBe(201);
    const reqId = reqRes.json.data.id as string;

    vi.spyOn(OpenFiliateService.prototype, "lockCommissionsForPayoutItem").mockRejectedValueOnce(new Error("D1 hiccup"));
    const failed = await t.send("POST", `/v1/payout-requests/${reqId}/approve`, {}, t.H);
    expect([failed.status, failed.json.error?.code]).toEqual([503, "withdrawal_approval_failed"]);
    const pr = t.row<{ status: string; payout_item_id: string | null }>("SELECT status, payout_item_id FROM payout_requests WHERE id = ?", reqId);
    expect(pr).toEqual({ status: "requested", payout_item_id: null });
    // The item exists (it was written before the lock) and is closed out; nothing stays locked.
    expect(t.row<{ status: string }>("SELECT status FROM payout_items WHERE affiliate_id = ?", maya).status).toBe("failed_unlocked");
    expect((await t.bal(maya)).lockedMinor).toBe(0);
    expect((await t.bal(maya)).payableMinor).toBe(10_000);
    expect(t.row<{ n: number }>("SELECT COUNT(*) AS n FROM commissions WHERE status = 'locked_in_batch'").n).toBe(0);

    const ok = await t.send("POST", `/v1/payout-requests/${reqId}/approve`, {}, t.H);
    expect(ok.status).toBe(200);
    expect((await t.bal(maya)).payableMinor).toBe(5000);
    // Paid by hand: the run waits for the brand, and says so wherever the brand looks.
    expect(ok.json.batchStatus).toBe("draft");
    const readiness = await t.send("GET", `/v1/programs/${t.programId}/payout-readiness`, undefined, t.H);
    expect(readiness.json.openPayoutRuns).toMatchObject([{ batchId: ok.json.batchId, status: "draft", partnerCount: 1, amountMinor: 5000 }]);
    expect((await t.send("GET", `/v1/affiliates/${maya}/payouts`, undefined, t.H)).json.data[0]).toMatchObject({ kind: "payout", status: "awaiting_funding" });
    expect((await t.send("POST", `/v1/payout-batches/${ok.json.batchId}/mark-paid`, { externalReference: "wire 1" }, t.H)).status).toBe(200);
    expect((await t.send("GET", `/v1/programs/${t.programId}/payout-readiness`, undefined, t.H)).json.openPayoutRuns).toEqual([]);

    // Instant withdrawals: a failed lock leaves the request open ("requested"), never stuck.
    await t.saveConfig({ requireVerifiedTaxForm: false, scheduleFrequency: "instant_on_request" });
    t.sq.prepare("UPDATE payout_items SET status = 'settled' WHERE affiliate_id = ?").run(maya);
    t.sq.prepare("UPDATE payout_requests SET status = 'settled' WHERE id = ?").run(reqId);
    const lockedBefore = (await t.bal(maya)).lockedMinor;
    const payableBefore = (await t.bal(maya)).payableMinor;
    vi.spyOn(OpenFiliateService.prototype, "lockCommissionsForPayoutItem").mockRejectedValueOnce(new Error("D1 hiccup"));
    const instant = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 2000 }, P);
    expect(instant.status).toBe(201);
    expect(instant.json.data.status).toBe("requested");
    expect((await t.bal(maya)).lockedMinor).toBe(lockedBefore);
    expect((await t.bal(maya)).payableMinor).toBe(payableBefore);
  });

  it("6. the reconciler skips manual items, never unlocks placeholder references, and finds lost Stripe transfers", async () => {
    const t = await setup({ env: { STRIPE_PLATFORM_KEY: "sk_test_platform" } });
    const maya = await t.mkAff("maya");
    const old = Date.now() - 3 * 86_400_000;
    // 60 manual-export items with no provider id used to fill the whole 50-item window.
    seedBatch(t, maya, Array.from({ length: 60 }, () => "sent"), { mode: "manual_export", createdAt: old - 1000 });
    const api = seedBatch(t, maya, ["sent", "sent", "sent", "sent"], {
      mode: "self_managed_api",
      rail: "stripe_connect",
      createdAt: old,
      refs: ["tr_real_1", "pending_of_stripe_x_found", "pending_of_stripe_x_missing", "tr_pending_legacy"],
    });
    const [real, foundPh, missingPh, legacyPh] = api.ids as [string, string, string, string];
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      calls.push(url);
      if (url.includes("/v1/transfers/tr_real_1")) return Response.json({ id: "tr_real_1", amount: 2500, amount_reversed: 0 });
      if (url.includes("/v1/transfers?transfer_group=")) return Response.json({ data: [{ id: "tr_found_9", amount: 2500, metadata: { payout_item_id: foundPh } }] });
      if (url.includes("/v1/transfers/")) return new Response("{}", { status: 404 });
      return new Response("{}", { status: 404 });
    });
    const settled: Array<[string, string | undefined]> = [];
    vi.spyOn(OpenFiliateService.prototype, "settleSinglePayoutItem").mockImplementation(async (_db, _ctx, id, ref) => {
      settled.push([id, ref]);
      return { settled: true, payoutItemId: id, status: "settled" };
    });
    const unlock = vi.spyOn(OpenFiliateService.prototype, "failAndUnlockPayoutItem").mockResolvedValue({ unlocked: true } as never);
    const res = await t.service().reconcileStaleSentPayouts(t.db, "org_default", t.programId);
    // Only the 4 API-rail items with a reference were checked (the 60 manual ones no longer crowd them out).
    expect(res.checked).toBe(4);
    expect(res.settled).toBe(2);
    expect(res.unlocked).toBe(0);
    expect(unlock).not.toHaveBeenCalled();
    // The placeholder is replaced by the real Stripe id found through metadata[payout_item_id].
    expect(settled).toEqual(expect.arrayContaining([[real, "tr_real_1"], [foundPh, "tr_found_9"]]));
    expect(settled.map(([id]) => id)).not.toContain(missingPh);
    expect(settled.map(([id]) => id)).not.toContain(legacyPh);
    expect(calls.some((u) => u.includes("tr_pending_legacy"))).toBe(false);
    const flagged = t.rows<{ target_id: string }>("SELECT target_id FROM audit_logs WHERE action = 'payout.needs_reconciliation'").map((r) => r.target_id);
    expect(flagged).toEqual(expect.arrayContaining([missingPh, legacyPh]));
  });

  it("a test-mode payout batch never calls a payout provider, even with real credentials saved", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.saveConfig({ executionMode: "self_managed_api", requireVerifiedTaxForm: false });
    t.sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = ?").run(await encryptAesGcm("sk_live_merchant", SIGNING_SECRET), t.programId);
    t.sq
      .prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = NULL WHERE id = ?")
      .run(await encryptAesGcm("acct_real_person", SIGNING_SECRET), maya);
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    const run = async (batchId: string, env: "test" | "live") => {
      t.sq
        .prepare("INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, 'org_default', ?, ?, 'USD', 'self_managed_api', 'processing', 1, 5000, ?)")
        .run(batchId, t.programId, env, Date.now());
      return executeMerchantByokBatch({
        db: t.db as never,
        signingSecret: SIGNING_SECRET,
        orgId: "org_default",
        programId: t.programId,
        batchId,
        items: [{ payoutItemId: `${batchId}_it`, affiliateId: maya, amountMinor: 5000, currency: "USD", payoutRail: "stripe_connect", recipientEmail: "maya@creator.test" }],
        fetchImpl,
        requireVerifiedTaxForm: false,
      });
    };
    const test = await run("pb_test_mode", "test");
    expect(calls).toEqual([]);
    expect(test.results[0]).toMatchObject({ status: "settled", externalTransferId: "test_simulated_pb_test_mode_it" });
    // The same setup in live mode does call Stripe (so the guard is what stopped it).
    await run("pb_live_mode", "live");
    expect(calls.some((u) => u.includes("/v1/transfers"))).toBe(true);
  });

  it("a test-mode batch makes real Stripe test transfers when the only Stripe credential is a test-mode one", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.saveConfig({ executionMode: "self_managed_api", requireVerifiedTaxForm: false });
    t.sq
      .prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = NULL WHERE id = ?")
      .run(await encryptAesGcm("acct_test_partner", SIGNING_SECRET), maya);
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const u = String(input instanceof Request ? input.url : input);
      calls.push(u);
      return new Response(JSON.stringify(u.includes("/v1/transfers") ? { id: "tr_test_1", object: "transfer" } : { data: [] }), { status: 200 });
    }) as typeof fetch;
    const run = async (batchId: string, extra: Record<string, unknown>) => {
      t.sq
        .prepare("INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, 'org_default', ?, 'test', 'USD', 'self_managed_api', 'processing', 1, 5000, ?)")
        .run(batchId, t.programId, Date.now());
      return executeMerchantByokBatch({
        db: t.db as never,
        signingSecret: SIGNING_SECRET,
        orgId: "org_default",
        programId: t.programId,
        batchId,
        envMode: "test",
        items: [{ payoutItemId: `${batchId}_it`, affiliateId: maya, amountMinor: 5000, currency: "USD", payoutRail: "stripe_connect", recipientEmail: "maya@creator.test" }],
        fetchImpl,
        requireVerifiedTaxForm: false,
        ...extra,
      });
    };
    // A pasted test-mode key: a real Stripe (test) transfer.
    t.sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = ?").run(await encryptAesGcm("sk_test_merchant", SIGNING_SECRET), t.programId);
    const withTestKey = await run("pb_t1", {});
    expect(calls.some((u) => u.endsWith("/v1/transfers"))).toBe(true);
    expect(withTestKey.results[0]!.externalTransferId).not.toMatch(/^test_simulated_/);
    // The Stripe App's test-mode install token: also real (test) transfers.
    calls.length = 0;
    await run("pb_t2", { stripeApp: { status: "active", accessToken: "tok_test_install", livemode: false } });
    expect(calls.some((u) => u.endsWith("/v1/transfers"))).toBe(true);
    // A live key in a test batch stays a simulation (covered above); so does a live app token.
    calls.length = 0;
    t.sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = ?").run(await encryptAesGcm("sk_live_merchant", SIGNING_SECRET), t.programId);
    const live = await run("pb_t3", { stripeApp: { status: "active", accessToken: "tok_live_install", livemode: true } });
    expect(calls).toEqual([]);
    expect(live.results[0]!.externalTransferId).toBe("test_simulated_pb_t3_it");
  });

  it("the 24-hour wait after a payout-detail change holds live payouts but not test-mode ones", async () => {
    // Test mode moves only test money; the wait guards real money (and blocked Stripe app reviewers).
    const t = await setup();
    // One ledger per Durable Object name, so live and test mode each get their own (as in production).
    const ledgers = new Map<string, ProgramLedgerDO>();
    const ledgerFor = (n: string) => {
      if (!ledgers.has(n)) ledgers.set(n, new ProgramLedgerDO(createDoSqlCtx() as never, { DB: t.db } as never));
      return ledgers.get(n)!;
    };
    (t.env as Record<string, unknown>).LEDGER_DO = {
      idFromName: (n: string) => ({ toString: () => n }),
      get: (id: { toString(): string }) => ledgerFor(id.toString()),
      getByName: (n: string) => ledgerFor(n),
    };
    const T = { ...t.H, "X-OpenFiliate-Env": "test" };
    const runFor = async (headers: Record<string, string>, handle: string) => {
      const aff = await t.send("POST", "/v1/affiliates", { programId: t.programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status: "active" }, headers);
      expect(aff.status).toBe(201);
      const affId = aff.json.data.id as string;
      const sale = await t.send(
        "POST",
        "/v1/conversions",
        { programId: t.programId, externalOrderId: `ord_${handle}`, customerExternalId: `cus_${handle}`, amountMinor: 50_000, currency: "USD", eventKind: "one_time", referralHandle: handle },
        headers,
      );
      expect(sale.status).toBeLessThan(300);
      await t.send("POST", `/v1/programs/${t.programId}/mature`, { asOfMs: Date.now() }, headers);
      // Payout details changed a minute ago.
      t.sq.prepare("UPDATE affiliates SET payout_method_type = 'paypal', payout_updated_at = ? WHERE id = ?").run(Date.now() - 60_000, affId);
      return t.send("POST", "/v1/payout-batches", { programId: t.programId }, headers);
    };
    await t.saveConfig({ executionMode: "manual_export", requireVerifiedTaxForm: false });
    await t.send("PUT", `/v1/programs/${t.programId}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 1000 }, T);
    const live = await runFor(t.H, "livey");
    expect([live.status, live.json.error?.code]).toEqual([409, "payout_destination_cooling_period"]);
    const test = await runFor(T, "testy");
    expect(test.status).toBe(201);
  });

  it("7. a stale dispatch result never rewrites a withdrawal request that moved on", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    const stripeKeyEnc = await encryptAesGcm("sk_test_merchant", SIGNING_SECRET);
    await t.saveConfig({ executionMode: "self_managed_api", requireVerifiedTaxForm: false });
    t.sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = ?").run(stripeKeyEnc, t.programId);
    t.sq
      .prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = NULL WHERE id = ?")
      .run(await encryptAesGcm("acct_maya123", SIGNING_SECRET), maya);
    const reqRes = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, await t.portal(maya));
    const reqId = reqRes.json.data.id as string;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/v1/transfers")) {
        // A provider webhook settled this request while our dispatch call was still out.
        t.sq.prepare("UPDATE payout_requests SET status = 'settled' WHERE id = ?").run(reqId);
        return new Response(JSON.stringify({ error: { message: "rejected" } }), { status: 400 });
      }
      return new Response("{}", { status: 404 });
    });
    const batch = await t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    expect(batch.status).toBe(201);
    expect(t.row<{ status: string }>("SELECT status FROM payout_items WHERE affiliate_id = ?", maya).status).toBe("failed_unlocked");
    expect(t.row<{ status: string }>("SELECT status FROM payout_requests WHERE id = ?", reqId).status).toBe("settled");
  });

  it("8. 'pay without tax form' is honoured only when asked, is audited, and the default still holds", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.saveConfig({ requireVerifiedTaxForm: true });
    const reqRes = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, await t.portal(maya));
    expect(reqRes.json.data.status).toBe("held_missing_tax");
    const reqId = reqRes.json.data.id as string;

    const plain = await t.send("POST", `/v1/payout-requests/${reqId}/approve`, {}, t.H);
    expect([plain.status, plain.json.error?.code]).toEqual([400, "tax_form_required"]);
    const truthy = await t.send("POST", `/v1/payout-requests/${reqId}/approve`, { forceOverrideTaxHold: "yes" }, t.H);
    expect(truthy.status).toBe(400);
    const analyst = await t.mkAdmin("adm_viewer", "viewer");
    expect((await t.send("POST", `/v1/payout-requests/${reqId}/approve`, { forceOverrideTaxHold: true }, analyst)).status).toBe(403);

    const forced = await t.send("POST", `/v1/payout-requests/${reqId}/approve`, { forceOverrideTaxHold: true }, t.H);
    expect(forced.status).toBe(200);
    expect(forced.json.taxHoldOverridden).toBe(true);
    expect(t.row<{ status: string }>("SELECT status FROM payout_items WHERE id = ?", forced.json.payoutItemId).status).toBe("sent");
    const audit = t.row<{ actor_id: string; diff_json: string }>("SELECT actor_id, diff_json FROM audit_logs WHERE action = 'payout_request.tax_hold_overridden' AND target_id = ?", reqId);
    expect(audit.actor_id).toBe("adm_owner");
    expect(JSON.parse(audit.diff_json)).toMatchObject({ amountMinor: 5000, previousStatus: "held_missing_tax" });
  });

  it("9. one set of payout defaults everywhere; held requests can be cleared", async () => {
    const t = await setup({ minPayoutMinor: 2500 });
    const maya = await t.mkAff("maya");
    const resolved = await resolveEffectivePayoutSettings(t.db, "org_default", t.programId, { defaultExecutionMode: "self_managed_api" });
    expect(resolved).toMatchObject({ saved: false, scheduleFrequency: "manual", requireVerifiedTaxForm: true, minPayoutMinor: 2500 });
    const cfg = await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H);
    expect(cfg.json.data).toMatchObject({ schedule_frequency: "manual", require_verified_tax_form: 1, auto_settle_threshold_minor: 2500 });
    const P = await t.portal(maya);
    const me = await t.send("GET", "/portal/api/me", undefined, P);
    expect(me.json.program.payoutSchedule).toMatchObject({ frequency: "manual", requiresVerifiedTaxForm: true });
    expect(me.json.program.minPayoutMinor).toBe(2500);

    // The executor applies the same rule: no saved setup, no tax form -> held, not exported for payment.
    await t.order("maya", 50_000);
    await t.mature();
    const batch = await t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    expect(batch.status).toBe(201);
    expect(t.row<{ status: string }>("SELECT status FROM payout_items WHERE affiliate_id = ?", maya).status).toBe("held_missing_tax");
    expect((await t.bal(maya)).payableMinor).toBe(10_000);

    // A held request doesn't block the partner forever: the message says how to move on, cancel works.
    const held = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, P);
    expect(held.json.data.status).toBe("held_missing_tax");
    const again = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, P);
    expect(again.status).toBe(409);
    expect(again.json.error.message).toMatch(/tax form/i);
    expect((await t.send("POST", `/portal/api/payout-requests/${held.json.data.id}/cancel`, {}, P)).status).toBe(200);
    expect((await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, P)).status).toBe(201);
  });

  it("10. locking commissions for a payout re-checks each row and never locks a changed amount", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya");
    await t.order("maya");
    await t.mature();
    const coms = t.rows<{ id: string }>("SELECT id FROM commissions WHERE affiliate_id = ? ORDER BY created_at ASC, id ASC", maya);
    let mutateOnce = true;
    const racingDb = {
      prepare: (sql: string) => t.db.prepare(sql),
      batch: async (stmts: D1PreparedStatement[]) => {
        // A refund lands between the read and the lock.
        if (mutateOnce) {
          mutateOnce = false;
          t.sq.prepare("UPDATE commissions SET amount_minor = 500 WHERE id = ?").run(coms[1]!.id);
        }
        return t.db.batch(stmts);
      },
    } as unknown as D1Database;
    const svc = t.service();
    await svc.lockCommissionsForPayoutItem(racingDb, "org_default", t.programId, "live", maya, "pit_lock_1", 4000);
    const locked = t.rows<{ id: string; amount_minor: number }>("SELECT id, amount_minor FROM commissions WHERE payout_item_id = 'pit_lock_1' ORDER BY id");
    expect(locked.map((r) => r.amount_minor).sort()).toEqual([2000, 500].sort());

    // Rows that keep changing: the lock is refused and nothing is left locked.
    await t.order("maya");
    await t.mature();
    const alwaysRacing = {
      prepare: (sql: string) => t.db.prepare(sql),
      batch: async (stmts: D1PreparedStatement[]) => {
        t.sq.prepare("UPDATE commissions SET amount_minor = amount_minor - 1 WHERE status = 'approved' AND affiliate_id = ?").run(maya);
        return t.db.batch(stmts);
      },
    } as unknown as D1Database;
    await expect(svc.lockCommissionsForPayoutItem(alwaysRacing, "org_default", t.programId, "live", maya, "pit_lock_2", 2000)).rejects.toThrow(/commission_lock_conflict/);
    expect(t.row<{ n: number }>("SELECT COUNT(*) AS n FROM commissions WHERE payout_item_id = 'pit_lock_2'").n).toBe(0);
  });

  it("11. dispute reinstatement and manual commissions use deterministic keys and row-first order", async () => {
    const t = await setup({ holdWindowDays: 30 });
    const maya = await t.mkAff("maya");
    const { orderId, conversionId } = await t.order("maya");
    expect((await t.send("POST", `/v1/conversions/${conversionId}/refund`, { fullRefund: true, refundAmountMinor: 10_000, reason: "Chargeback opened" }, t.H)).status).toBe(200);
    const comId = t.row<{ id: string }>("SELECT id FROM commissions WHERE conversion_id = ?", conversionId).id;
    expect((await t.send("POST", `/v1/conversions/${conversionId}/reinstate`, {}, t.H)).status).toBe(200);
    const key = t.txLog.find((x) => x.idempotencyKey.startsWith("dispute_won"))!.idempotencyKey;
    expect(key.replace(/@\d+$/, "")).toBe(`dispute_won_pend:${comId}:order:${orderId}:0->2000`);
    // A repeat reinstatement finds nothing left to restore and posts nothing new.
    const before = t.txLog.length;
    await t.send("POST", `/v1/conversions/${conversionId}/reinstate`, {}, t.H);
    expect(t.txLog.length).toBe(before);

    // Manual commission: the row exists when the ledger is posted; a failed post leaves no row.
    let rowSeenAtPost = false;
    t.hooks.beforePost = async (tx) => {
      if (tx.idempotencyKey.startsWith("manual_accrual:")) {
        rowSeenAtPost = Boolean(t.row("SELECT id FROM commissions WHERE id = ?", tx.referenceId));
        throw new Error("ledger down");
      }
    };
    const failed = await t.send("POST", "/v1/commissions/manual", { programId: t.programId, affiliateId: maya, amountMinor: 1500, reason: "Launch bonus" }, t.H);
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(rowSeenAtPost).toBe(true);
    expect(t.row<{ n: number }>("SELECT COUNT(*) AS n FROM commissions WHERE conversion_id IS NULL AND bonus_id IS NULL").n).toBe(0);
    t.hooks.beforePost = undefined;
    const ok = await t.send("POST", "/v1/commissions/manual", { programId: t.programId, affiliateId: maya, amountMinor: 1500, reason: "Launch bonus" }, t.H);
    expect(ok.status).toBeLessThan(300);
    expect((await t.bal(maya)).payableMinor).toBe(1500);
  });

  it("12/B/F. the portal shows plain failure text, net amounts, honest next-payout info and expiry", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const failedBatch = seedBatch(t, maya, ["failed_unlocked"]);
    t.sq.prepare("UPDATE payout_items SET failure_reason = 'Wise Business API token unconfigured — funds unlocked to payable', payout_rail = 'wise' WHERE id = ?").run(failedBatch.ids[0]);
    const fundBatch = seedBatch(t, maya, ["locked"], { mode: "cloud_auto_payout", batchStatus: "awaiting_funding" });
    t.sq.prepare("UPDATE payout_items SET tax_withheld_minor = 600 WHERE id = ?").run(fundBatch.ids[0]);
    t.sq
      .prepare(
        "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, invoice_number, payout_item_id, note, requested_at) VALUES ('preq_f', 'org_default', ?, ?, 'USD', 2500, 'wise', 'failed_unlocked', 'INV-F', ?, 'Wise HTTP 401 — funds unlocked to payable', ?)",
      )
      .run(t.programId, maya, failedBatch.ids[0], Date.now() - 5000);
    t.sq
      .prepare(
        "INSERT INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, country_code, tax_form_type, tin_last4, electronic_signature, status, expires_at, signed_at) VALUES (?, 'org_default', ?, 'Maya', 'DE', 'DAC7', '1234', 'Maya', 'verified', ?, ?)",
      )
      .run(maya, t.programId, Date.now() - 86_400_000, Date.now() - 400 * 86_400_000);
    await t.saveConfig({ scheduleFrequency: "monthly_1st", requireVerifiedTaxForm: true });

    const me = (await t.send("GET", "/portal/api/me", undefined, await t.portal(maya))).json;
    const failed = me.payoutItems.find((i: J) => i.id === failedBatch.ids[0]);
    expect(failed.display_state).toBe("failed");
    expect(failed.failure_reason).toBe(
      "The brand can't pay by Wise right now. Your money is back in your available balance — choose another payout method or contact the brand.",
    );
    const funding = me.payoutItems.find((i: J) => i.id === fundBatch.ids[0]);
    expect(funding).toMatchObject({ display_state: "waiting_for_funding", net_amount_minor: 1900, tax_withheld_minor: 600, failure_reason: null });
    const req = me.payoutRequests.find((r: J) => r.id === "preq_f");
    expect(req).toMatchObject({ payout_item_id: failedBatch.ids[0], display_state: "failed" });
    expect(req.note).not.toMatch(/HTTP|unlocked to payable/);
    expect(me.program.payoutSchedule.nextPayoutAt).toBeNull();
    expect(me.program.payoutSchedule.nextScheduledRunAt).toBeGreaterThan(Date.now());
    expect(me.program.payoutSchedule.nextPayoutBlockedBy).toEqual(expect.arrayContaining(["below_minimum", "tax_form_expired", "no_payout_method"]));
    expect(me.taxProfile).toMatchObject({ status: "expired", is_expired: true });
    expect(me.program.acceptedPayoutMethods).not.toContain("stripe_connect");
    expect(me.program.acceptedPayoutMethods).toContain("paypal");
    expect(me.affiliate.stripeOnboardingComplete).toBeNull();

    // Console: a failed request the partner has since replaced is not approvable again.
    t.sq
      .prepare(
        "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, invoice_number, requested_at) VALUES ('preq_new', 'org_default', ?, ?, 'USD', 2500, 'wise', 'canceled', 'INV-N', ?)",
      )
      .run(t.programId, maya, Date.now());
    const list = await t.send("GET", `/v1/programs/${t.programId}/payout-requests`, undefined, t.H);
    expect(list.json.data.find((r: J) => r.id === "preq_f").superseded).toBe(1);
    const stale = await t.send("POST", "/v1/payout-requests/preq_f/approve", {}, t.H);
    expect([stale.status, stale.json.error?.code]).toEqual([409, "withdrawal_superseded"]);
  });

  it("A. a single item of an unfunded cloud batch can't be marked paid by hand", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const unfunded = seedBatch(t, maya, ["locked"], { mode: "cloud_auto_payout", batchStatus: "awaiting_funding" });
    const res = await t.send("POST", `/v1/payout-items/${unfunded.ids[0]}/settle`, {}, t.H);
    expect([res.status, res.json.error?.code]).toEqual([409, "batch_awaiting_funding"]);
    expect(t.row<{ status: string }>("SELECT status FROM payout_items WHERE id = ?", unfunded.ids[0]).status).toBe("locked");
    // A normal (processing) manual batch item still settles.
    await t.order("maya", 50_000);
    await t.mature();
    await t.saveConfig({ requireVerifiedTaxForm: false });
    const batch = await t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    const itemId = t.row<{ id: string }>("SELECT id FROM payout_items WHERE batch_id = ?", batch.json.batchId).id;
    expect((await t.send("POST", `/v1/payout-items/${itemId}/settle`, {}, t.H)).status).toBe(200);
  });

  it("C/E. partner emails use plain wording and the partner's language; tax subject names no US form", async () => {
    const t = await setup({ env: { EMAIL_API_BASE: "https://mail.example.com" } });
    const mails: Array<{ to: string; subject: string; html: string }> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === "https://mail.example.com/emails") {
        const body = JSON.parse(String(init?.body)) as { to: string | string[]; subject: string; html: string };
        mails.push({ to: Array.isArray(body.to) ? body.to[0]! : body.to, subject: body.subject, html: body.html });
        return Response.json({ id: "em_1" });
      }
      return new Response("{}", { status: 404 });
    });
    const maya = await t.mkAff("maya");
    t.sq.prepare("UPDATE affiliates SET preferred_locale = 'de' WHERE id = ?").run(maya);
    await t.order("maya", 50_000);
    await t.mature();
    await t.saveConfig({ requireVerifiedTaxForm: false });
    const batch = await t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    const itemId = t.row<{ id: string }>("SELECT id FROM payout_items WHERE batch_id = ?", batch.json.batchId).id;
    t.sq.prepare("UPDATE payout_items SET payout_rail = 'wise' WHERE id = ?").run(itemId);
    mails.length = 0;
    const unlock = await t.send("POST", `/v1/payout-items/${itemId}/fail-unlock`, { failureReason: "Wise HTTP 500 transfer rejected — funds unlocked to payable", confirmNotPaid: true }, t.H);
    expect(unlock.status).toBe(200);
    const bounce = mails.find((m) => m.to === "maya@creator.io");
    expect(bounce).toBeTruthy();
    expect(bounce!.html).not.toContain("HTTP 500");
    expect(bounce!.html).not.toContain("unlocked to payable");
    // German partner -> German subject (not the English template).
    expect(/[äöüß]|Auszahlung/i.test(bounce!.subject)).toBe(true);

    const taxMail = renderTaxFormActionRequiredEmail({ brandName: "Acme", portalUrl: "https://acme.io/portal" }, { displayName: "Maya", payableMinor: 5000, currency: "EUR" });
    expect(taxMail.subject).not.toMatch(/W-9|W-8/);
    expect(partnerFacingPayoutFailure("Stripe network timeout (abort) — held locked pending reconciliation", "stripe_connect")).toMatch(/being processed/);
    expect(partnerFacingPayoutFailure(null)).toBeNull();
  });

  it("D. receipts exist only for paid payouts, name the method plainly, and claim reverse charge only with a VAT id", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const P = await t.portal(maya);
    const { ids } = seedBatch(t, maya, ["sent", "settled"], { rail: "stripe_connect" });
    const notPaid = await t.send("GET", `/portal/api/payouts/${ids[0]}/receipt`, undefined, P);
    expect([notPaid.status, notPaid.json.error?.code]).toEqual([409, "payout_not_paid"]);
    t.sq
      .prepare(
        "INSERT INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, country_code, tax_form_type, tin_last4, electronic_signature, status, signed_at) VALUES (?, 'org_default', ?, 'Maya GmbH', 'DE', 'DAC7', '1234', 'Maya', 'verified', ?)",
      )
      .run(maya, t.programId, Date.now());
    const paid = await t.send("GET", `/portal/api/payouts/${ids[1]}/receipt`, undefined, P);
    expect(paid.status).toBe(200);
    expect(paid.text).toContain("<span>Stripe</span>");
    expect(paid.text).not.toContain("stripe_connect");
    expect(paid.text).not.toContain("Reverse Charge");
    t.sq.prepare("UPDATE affiliate_tax_profiles SET vat_id = 'DE123456789' WHERE affiliate_id = ?").run(maya);
    expect((await t.send("GET", `/portal/api/payouts/${ids[1]}/receipt`, undefined, P)).text).toContain("Reverse Charge");
  });

  it("G. Stripe readiness is recorded and shown; onboarding needs the partner's country", async () => {
    const t = await setup({ env: { STRIPE_PLATFORM_KEY: "sk_test_platform_readiness" } });
    let payoutsEnabled = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/v1/accounts")) return Response.json({ id: "acct_maya_1" });
      if (url.endsWith("/v1/account_links")) return Response.json({ url: "https://connect.stripe.com/setup/acct_maya_1" });
      if (url.endsWith("/v1/accounts/acct_maya_1")) return Response.json({ id: "acct_maya_1", payouts_enabled: payoutsEnabled });
      return new Response("{}", { status: 404 });
    });
    const maya = await t.mkAff("maya");
    t.sq.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").run(Date.now(), maya);
    const P = await t.portal(maya);
    const noCountry = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", {}, P);
    expect([noCountry.status, noCountry.json.error?.code]).toEqual([400, "country_required"]);
    const onboard = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", { countryCode: "de" }, P);
    expect(onboard.status).toBe(201);

    // Back from Stripe but not finished: not "ready to be paid".
    const back = await t.send("POST", "/portal/api/payouts/stripe-connect/onboard", {}, P);
    expect(back.json.payoutsEnabled).toBe(false);
    const me1 = (await t.send("GET", "/portal/api/me", undefined, P)).json;
    expect(me1.affiliate.stripeOnboardingComplete).toBe(false);
    expect(me1.program.payoutSchedule.nextPayoutBlockedBy).toContain("stripe_onboarding_incomplete");

    // Stripe's account.updated webhook flips it.
    const whToken = (await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H)).json.data.webhook_token as string;
    t.sq.prepare("UPDATE payout_provider_webhooks SET stripe_webhook_secret_enc = ? WHERE program_id = ?").run(await encryptAesGcm("dev_skip_sig", SIGNING_SECRET), t.programId);
    const evt = { id: "evt_acct_1", type: "account.updated", data: { object: { id: "acct_maya_1", payouts_enabled: true } } };
    const whRes = await t.selfHostMod.default.fetch(
      new Request(`http://localhost/v1/webhooks/payouts/stripe/${whToken}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(evt) }),
      t.env as never,
      t.execCtx,
    );
    expect(whRes.status).toBe(200);
    payoutsEnabled = true;
    const me2 = (await t.send("GET", "/portal/api/me", undefined, P)).json;
    expect(me2.affiliate.stripeOnboardingComplete).toBe(true);
    expect(me2.program.payoutSchedule.nextPayoutBlockedBy).not.toContain("stripe_onboarding_incomplete");
  });
});
