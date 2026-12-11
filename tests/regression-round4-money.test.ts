/**
 * Regression review, round 4 (engine money):
 * 7. fail-unlock of a store-credit payout: every store-credit item still `locked` needs the brand's
 *    "deleted it in the store" confirmation (confirmDeleted), even when the needs-review marker never
 *    landed, unless the store definitely refused it. Other payouts unlock as before.
 * 8. A store credit settled under the payout item reference (as Shopify / WooCommerce now post it) is
 *    not closed again by Mark as paid or unlock (the real ProgramLedgerDO's one-close guard).
 * 11. Retainer recovery skips a claimed instalment once the partner left the program or the retainer
 *    was canceled after the claim; it still grants an interrupted one otherwise.
 */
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

import { buildPayoutLockLines, buildPayoutSettleLines, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

type J = Record<string, any>;

/** In-memory D1: batches are one transaction (like D1), and the "worker" can die mid-run. */
function memD1() {
  const sq = new DatabaseSync(":memory:");
  const state = { dead: false };
  const guard = () => {
    if (state.dead) throw new Error("worker terminated");
  };
  const isRead = (sql: string) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const stmt = (sql: string, bound: unknown[] = []) => {
    const runSync = () => {
      guard();
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    };
    return {
      bind: (...args: unknown[]) => stmt(sql, args.map((a) => (a === undefined ? null : typeof a === "boolean" ? (a ? 1 : 0) : a))),
      first: async <T = Record<string, unknown>>(col?: string) => {
        guard();
        const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        return row ? ((col ? row[col] : row) as T) : null;
      },
      all: async <T = Record<string, unknown>>() => {
        guard();
        if (!isRead(sql)) return { results: [] as T[], success: true, meta: runSync().meta };
        return { results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true };
      },
      run: async () => runSync(),
      raw: async () => {
        guard();
        return (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r));
      },
      __runSync: runSync,
    };
  };
  const db = {
    prepare: (sql: string) => stmt(sql),
    exec: async (sql: string) => {
      sq.exec(sql);
      return { count: 1, duration: 0 };
    },
    batch: async (stmts: Array<{ __runSync: () => unknown }>) => {
      guard();
      sq.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.__runSync());
        sq.exec("COMMIT");
        return out;
      } catch (err) {
        sq.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { sq, db: db as unknown as D1Database, state };
}

/** Durable Object storage backed by its own SQLite database (exposed for assertions). */
function doCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    sq,
    ctx: {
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
            const st = sq.prepare(trimmed);
            if (isSelect) {
              const rows = st.all(...norm) as Array<Record<string, unknown>>;
              return {
                toArray: () => rows,
                one: () => {
                  if (rows.length === 0) throw new Error("Expected one row");
                  return rows[0];
                },
                [Symbol.iterator]: () => rows[Symbol.iterator](),
              };
            }
            st.run(...norm);
            return empty;
          },
        },
        transactionSync: <T>(fn: () => T): T => {
          sq.exec("SAVEPOINT tx");
          try {
            const out = fn();
            sq.exec("RELEASE tx");
            return out;
          } catch (err) {
            sq.exec("ROLLBACK TO tx");
            sq.exec("RELEASE tx");
            throw err;
          }
        },
      },
      blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
      waitUntil: () => {},
    },
  };
}

const SECRET = "regression_round4_money_engine_secret_32b!";

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq, state } = memD1();
  await applyDataPlaneSchema(db);
  // One ledger per name (org:program for live, org:program:test for test), as in production.
  const ledgers = new Map<string, { obj: ProgramLedgerDO; sq: DatabaseSync }>();
  const ledgerFor = (n: string) => {
    if (!ledgers.has(n)) {
      const d = doCtx();
      ledgers.set(n, { obj: new ProgramLedgerDO(d.ctx as never, { DB: db } as never), sq: d.sq });
    }
    return ledgers.get(n)!;
  };
  const coupon = new CouponCoordinatorDO(doCtx().ctx as never, {} as never);
  const env = {
    DB: db,
    LEDGER_DO: {
      idFromName: (n: string) => ({ toString: () => n, name: n }),
      get: (id: { name?: string; toString: () => string }) => ledgerFor(id.name ?? id.toString()).obj,
      getByName: (n: string) => ledgerFor(n).obj,
    },
    COUPON_DO: { idFromName: (n: string) => ({ toString: () => n }), get: () => coupon, getByName: () => coupon },
    LIVE_DO: {
      idFromName: (n: string) => ({ toString: () => n }),
      get: () => ({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
      getByName: () => ({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    },
    SIGNING_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    OF_PUBLIC_ORIGIN: "https://partners.example.test",
  };
  const ectx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  const sessionFor = async (org: string) => {
    sq.prepare(
      "INSERT OR IGNORE INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, ?, ?, 'hash', 'Owner', 'owner', 1, ?)",
    ).run(`adm_${org}`, org, `owner@${org}.test`, now);
    const jwt = await signPayloadToken(
      { sub: `adm_${org}`, orgId: org, role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      SECRET,
    );
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const owner = await sessionFor("org_default");
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: init.headers ?? owner,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        redirect: "manual",
      }),
      env as never,
      ectx,
    );
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: res.status, json, headers: res.headers };
  };
  const mkProgram = async (name: string) => {
    const prg = await call("/v1/programs", { body: { name, primaryLandingUrl: `https://${name.toLowerCase()}.test` } });
    expect(prg.status).toBe(201);
    return { id: prg.json.data.id as string, pkLive: prg.json.keys.live as string };
  };
  const mkPartner = async (programId: string, handle: string, extra: Record<string, unknown> = {}) => {
    const r = await call("/v1/affiliates", { body: { programId, email: `${handle}@p.test`, displayName: handle, referralHandle: handle, ...extra } });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
  const service = new OpenFiliateService(env as never, {} as never);
  return { call, sq, db, state, env, now, owner, sessionFor, mkProgram, mkPartner, service, ledgerFor };
}

afterEach(() => {
  vi.restoreAllMocks();
});

async function lockedStoreCredit(h: Awaited<ReturnType<typeof harness>>, itemId: string, opts: { rail?: string; reason?: string | null; amount?: number } = {}) {
  const { id: programId } = await h.mkProgram(`Credit${itemId.replace(/[^a-z0-9]/gi, "")}`);
  const aff = await h.mkPartner(programId, `p${itemId.replace(/[^a-z0-9]/gi, "").toLowerCase()}`, { autoApprove: true });
  const amount = opts.amount ?? 2500;
  const granted = await h.call("/v1/commissions/manual", {
    body: { programId, affiliateId: aff, amountMinor: amount, reason: "Store credit test", holdWindow: false, idempotencyKey: `sc-${itemId}` },
  });
  expect(granted.status).toBe(201);
  const ledger = h.ledgerFor(`org_default:${programId}`);
  await ledger.obj.postTransaction(
    "org_default",
    programId,
    {
      txId: `jtx_lock_${itemId}`,
      idempotencyKey: `shp_portal_redeem_lock:${itemId}`,
      txType: "payout_lock",
      currency: "USD",
      referenceType: "payout_item",
      referenceId: itemId,
      memo: "Store credit redemption",
      lines: buildPayoutLockLines(aff, amount),
    },
    h.now,
    "live",
  );
  h.sq.prepare(
    "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, 'org_default', ?, 'live', 'USD', 'self_managed_api', 'processing', 1, ?, ?)",
  ).run(`pb_${itemId}`, programId, amount, h.now);
  h.sq.prepare(
    "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, failure_reason, created_at) VALUES (?, 'org_default', ?, ?, 'USD', ?, ?, 'locked', ?, ?)",
  ).run(itemId, `pb_${itemId}`, aff, amount, opts.rail ?? "store_credit", opts.reason ?? null, h.now);
  return { programId, aff, ledger, amount };
}

describe("7. fail-unlock of a locked store-credit payout needs the deletion confirmation", () => {
  it("a store-credit item whose needs-review marker never landed is still refused without confirmDeleted", async () => {
    const h = await harness();
    const { aff, ledger } = await lockedStoreCredit(h, "pi_nomark", { reason: null });
    const refused = await h.call("/v1/payout-items/pi_nomark/fail-unlock", { body: { failureReason: "timeout", confirmNotPaid: true } });
    expect([refused.status, refused.json.error?.code]).toEqual([409, "store_credit_confirmation_required"]);
    expect(h.sq.prepare("SELECT status FROM payout_items WHERE id = 'pi_nomark'").get()).toEqual({ status: "locked" });
    expect((await ledger.obj.getAffiliateBalance(aff, "USD")) as Record<string, number>).toMatchObject({ lockedMinor: 2500 });

    const ok = await h.call("/v1/payout-items/pi_nomark/fail-unlock", { body: { failureReason: "Deleted in store", confirmNotPaid: true, confirmDeleted: true } });
    expect(ok.status).toBe(200);
    expect(ok.json.data.unlocked).toBe(true);
    expect((await ledger.obj.getAffiliateBalance(aff, "USD")) as Record<string, number>).toMatchObject({ lockedMinor: 0, payableMinor: 2500 });
  });

  it("legit: a store credit the store definitely refused, and an ordinary payout, unlock without it", async () => {
    const h = await harness();
    await lockedStoreCredit(h, "pi_rej", { reason: "shopify_rejected: Gift cards are disabled" });
    const rej = await h.call("/v1/payout-items/pi_rej/fail-unlock", { body: { failureReason: "Store refused" } });
    expect(rej.status).toBe(200);
    expect(rej.json.data.unlocked).toBe(true);

    await lockedStoreCredit(h, "pi_wise", { rail: "wise" });
    const wise = await h.call("/v1/payout-items/pi_wise/fail-unlock", { body: { failureReason: "Bounced" } });
    expect(wise.status).toBe(200);
    expect(h.sq.prepare("SELECT status FROM payout_items WHERE id = 'pi_wise'").get()).toEqual({ status: "failed_unlocked" });
  });
});

describe("8. a store credit settled on the payout item reference is closed once", () => {
  it("Mark as paid after the store's settle is a duplicate; unlocking it is refused and the balance stays", async () => {
    const h = await harness();
    const { programId, aff, ledger, amount } = await lockedStoreCredit(h, "pi_lost", { reason: "store_credit_needs_review" });
    // The store's settle landed in the ledger but its answer was lost (the item stayed locked).
    await ledger.obj.postTransaction(
      "org_default",
      programId,
      {
        txId: "jtx_settle_lost",
        idempotencyKey: "shp_portal_redeem_settle:pi_lost",
        txType: "payout_settle",
        currency: "USD",
        referenceType: "payout_item",
        referenceId: "pi_lost",
        memo: "Redeemed Shopify Store Credit",
        lines: buildPayoutSettleLines(aff, amount),
      },
      h.now,
      "live",
    );
    const unlock = await h.call("/v1/payout-items/pi_lost/fail-unlock", { body: { failureReason: "x", confirmNotPaid: true, confirmDeleted: true } });
    expect(unlock.status).toBeGreaterThanOrEqual(400);
    expect(h.sq.prepare("SELECT status FROM payout_items WHERE id = 'pi_lost'").get()).toEqual({ status: "locked" });
    const paid = await h.call("/v1/payout-items/pi_lost/settle", { body: { externalTransferId: "gid://shopify/GiftCard/77" } });
    expect(paid.status).toBe(200);
    const settles = ledger.sq.prepare("SELECT COUNT(*) AS n FROM journal_transactions WHERE tx_type = 'payout_settle' AND reference_id = 'pi_lost'").get() as { n: number };
    expect(settles.n).toBe(1);
    expect((await ledger.obj.getAffiliateBalance(aff, "USD")) as Record<string, number>).toMatchObject({ lockedMinor: 0, payableMinor: 0 });
  });
});

describe("11. retainer recovery skips a partner who left and a retainer canceled after the claim", () => {
  const seed = async (h: Awaited<ReturnType<typeof harness>>, rid: string, handle: string, status: string) => {
    const { id: programId } = await h.mkProgram(`Ret${rid}`);
    const aff = await h.mkPartner(programId, handle, { autoApprove: true });
    h.sq.prepare(
      `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
       VALUES (?, 'org_default', ?, ?, 1000, 'USD', 1, 3, 1, ?, ?, 'Monthly', NULL, ?)`,
    ).run(rid, programId, aff, h.now + 30 * 86_400_000, status, h.now);
    h.sq.prepare("INSERT INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, 'org_default', ?, ?, ?)").run(
      `retainer_grant:${rid}:1`,
      JSON.stringify({ retainerId: rid, n: 1 }),
      h.now - 20 * 60_000,
      h.now + 86_400_000,
    );
    return { programId, aff };
  };
  const grants = (h: Awaited<ReturnType<typeof harness>>, aff: string) =>
    (h.sq.prepare("SELECT COUNT(*) AS n FROM commissions WHERE affiliate_id = ?").get(aff) as { n: number }).n;
  const marker = (h: Awaited<ReturnType<typeof harness>>, rid: string) =>
    (h.sq.prepare("SELECT COUNT(*) AS n FROM operation_idempotency WHERE scope_key = ?").get(`retainer_grant:${rid}:1`) as { n: number }).n;

  it("left the program or canceled after the claim: nothing is granted and the marker is dropped; otherwise it is granted", async () => {
    const h = await harness();
    const { runRetainerPayments } = await import("../packages/api-engine/src/retainer-routes.js");
    const left = await seed(h, "rt_left", "lefty", "active");
    h.sq.prepare("UPDATE affiliates SET left_program_at = ? WHERE id = ?").run(h.now - 60_000, left.aff);
    const canceled = await seed(h, "rt_cxl", "cxl", "canceled");
    const ok = await seed(h, "rt_ok", "okay", "active");

    // Record the grants recovery makes (the grant itself is covered by round 3's recovery test).
    const granted: string[] = [];
    vi.spyOn(h.service, "grantManualCommission").mockImplementation(async (_db, _ctx, input) => {
      granted.push(`${input.affiliateId}:${input.idempotencyKey}`);
      return { duplicate: false } as never;
    });
    await runRetainerPayments(h.db, h.service, h.now);
    expect([grants(h, left.aff), marker(h, "rt_left")]).toEqual([0, 0]);
    expect([grants(h, canceled.aff), marker(h, "rt_cxl")]).toEqual([0, 0]);
    // Legit: an interrupted instalment of an active retainer is still granted (once, same key).
    expect(granted).toEqual([`${ok.aff}:retainer:rt_ok:1`]);
    expect(marker(h, "rt_ok")).toBe(0);
  });
});
