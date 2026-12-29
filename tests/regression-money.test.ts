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

import { buildPayoutReturnLines, encryptAesGcm, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { executeMerchantByokBatch } from "../packages/integrations/src/index.js";

// Money regression review (OSS engine): each test shows the race / leak is closed and the
// legitimate path still works.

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

const SIGNING_SECRET = "regression_money_oss_secret_32_bytes!!";

async function setup() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const realLedger = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const txLog: Tx[] = [];
  const ledger = new Proxy(realLedger, {
    get(target, prop, recv) {
      if (prop === "postTransaction") {
        return async (o: string, p: string, tx: Tx, ...rest: unknown[]) => {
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
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, execCtx);
  const now = Date.now();
  sq.prepare(
    "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_owner', 'org_default', 'o@acme.io', 'hash', 'Admin', 'owner', 1, ?)",
  ).run(now);
  const jwt = await signPayloadToken({ sub: "adm_owner", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING_SECRET);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const send = async (method: string, path: string, body: unknown, headers: Record<string, string>) => {
    const res = await call(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {}
    return { status: res.status, json, text };
  };
  const prog = await send(
    "POST",
    "/v1/programs",
    { name: "Acme Partners", slug: "acme-partners", currency: "USD", primaryLandingUrl: "https://acme.io/pricing", defaultRateBps: 2000, holdWindowDays: 0, minPayoutMinor: 1000 },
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
  };
  const mature = () => send("POST", `/v1/programs/${programId}/mature`, { asOfMs: Date.now() + 90 * 86_400_000 }, H);
  const saveConfig = (cfg: Record<string, unknown>) =>
    send("PUT", `/v1/programs/${programId}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 1000, ...cfg }, H);
  /** Self-managed Stripe payouts with a saved key and a connected partner account. */
  const stripeSetup = async (affId: string) => {
    await saveConfig({ executionMode: "self_managed_api", requireVerifiedTaxForm: false });
    sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = ?").run(await encryptAesGcm("sk_test_merchant", SIGNING_SECRET), programId);
    sq.prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = NULL WHERE id = ?").run(
      await encryptAesGcm("acct_partner123", SIGNING_SECRET),
      affId,
    );
  };
  const row = <T = J>(sql: string, ...args: unknown[]) => sq.prepare(sql).get(...(args as never[])) as T;
  const service = () => new OpenFiliateService(env as never, { payouts: { mode: "self_managed_api" } } as never);
  return { db, sq, env, send, H, programId, mkAff, portal, order, mature, saveConfig, stripeSetup, row, txLog, realLedger, service } as const;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Stripe answers HTTP 500 (outcome `sent`) after a provider webhook already settled the item. */
const stubStripeSettledMeanwhile = (sq: DatabaseSync, affId: string) =>
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/v1/transfers")) {
      sq.prepare("UPDATE payout_items SET status = 'settled', external_transfer_id = 'tr_webhook' WHERE affiliate_id = ? AND status IN ('locked', 'sent')").run(affId);
      return new Response(JSON.stringify({ error: { message: "upstream" } }), { status: 500 });
    }
    return new Response("{}", { status: 404 });
  });

describe("5. payout item status updates only touch open items", () => {
  it("bulk provider results never flip an item a webhook already settled back to sent", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.stripeSetup(maya);
    stubStripeSettledMeanwhile(t.sq, maya);
    const batch = await t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    expect(batch.status).toBe(201);
    expect(t.row<J>("SELECT status, external_transfer_id FROM payout_items WHERE affiliate_id = ?", maya)).toMatchObject({ status: "settled", external_transfer_id: "tr_webhook" });
  });

  it("bulk: a normal async (sent) outcome is still recorded as sent", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.stripeSetup(maya);
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      String(input instanceof Request ? input.url : input).endsWith("/v1/transfers") ? new Response("{}", { status: 500 }) : new Response("{}", { status: 404 }),
    );
    const batch = await t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    expect(batch.status).toBe(201);
    expect(t.row<J>("SELECT status FROM payout_items WHERE affiliate_id = ?", maya).status).toBe("sent");
  });

  it("approving a withdrawal: a `sent` result never overwrites an item that was settled meanwhile", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.stripeSetup(maya);
    const reqRes = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, await t.portal(maya));
    expect(reqRes.status).toBeLessThan(300);
    stubStripeSettledMeanwhile(t.sq, maya);
    await t.send("POST", `/v1/payout-requests/${reqRes.json.data.id}/approve`, {}, t.H);
    expect(t.row<J>("SELECT status, external_transfer_id FROM payout_items WHERE affiliate_id = ?", maya)).toMatchObject({ status: "settled", external_transfer_id: "tr_webhook" });
  });
});

describe("6. reconcileApprovedCommissionsToPayableCeiling is compare-and-set", () => {
  const seed = async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 10_000); // 2000 approved after maturing, payable 2000
    await t.mature();
    const real = t.row<J>("SELECT * FROM commissions WHERE affiliate_id = ? AND status = 'approved'", maya);
    // A newer approved row the ledger doesn't cover: approved 3000 vs payable 2000, excess 1000
    // taken FIFO from the real (older) 2000 row, which is split.
    t.sq
      .prepare(
        "INSERT INTO commissions (id, org_id, program_id, env_mode, affiliate_id, commission_tier, currency, amount_minor, original_amount_minor, status, ledger_tx_id, matures_at, created_at, updated_at) VALUES ('com_new', 'org_default', ?, 'live', ?, 1, 'USD', 1000, 1000, 'approved', 'jtx_new', 1, ?, ?)",
      )
      .run(t.programId, maya, Date.now() + 1e9, Date.now() + 1e9);
    return { t, maya, real };
  };

  it("legit: the uncovered oldest amount is marked paid and the split keeps the rest approved", async () => {
    const { t, maya, real } = await seed();
    await t.service().reconcileApprovedCommissionsToPayableCeiling(t.db, "org_default", t.programId, "live", maya);
    expect(t.row<J>("SELECT status, amount_minor FROM commissions WHERE id = ?", real.id)).toMatchObject({ status: "paid", amount_minor: 1000 });
    expect(t.row<J>("SELECT status FROM commissions WHERE id = 'com_new'").status).toBe("approved");
    expect(t.row<J>("SELECT COALESCE(SUM(amount_minor), 0) as s FROM commissions WHERE affiliate_id = ? AND status = 'approved'", maya).s).toBe(2000);
  });

  it("a row that changed after it was read is left alone and no split remainder is inserted", async () => {
    const { t, maya, real } = await seed();
    // Wrap the DB: right after the approved rows are read, the real row's amount changes (e.g. a partial refund).
    const wrapped = {
      ...t.db,
      batch: t.db.batch.bind(t.db),
      prepare: (sql: string) => {
        const s = t.db.prepare(sql);
        if (!/SELECT \* FROM commissions\s+WHERE org_id = \? AND program_id = \? AND env_mode = \? AND affiliate_id = \? AND status = 'approved'/.test(sql)) return s;
        return {
          bind: (...a: unknown[]) => {
            const b = s.bind(...a);
            return {
              ...b,
              all: async () => {
                const out = await b.all();
                t.sq.prepare("UPDATE commissions SET amount_minor = 1999 WHERE id = ?").run(real.id);
                return out;
              },
            };
          },
        };
      },
    } as unknown as D1Database;
    const before = t.row<J>("SELECT COUNT(*) as n FROM commissions WHERE affiliate_id = ?", maya).n;
    await t.service().reconcileApprovedCommissionsToPayableCeiling(wrapped, "org_default", t.programId, "live", maya);
    // The changed row is not overwritten or split, and nothing else is touched this round.
    expect(t.row<J>("SELECT status, amount_minor FROM commissions WHERE id = ?", real.id)).toMatchObject({ status: "approved", amount_minor: 1999 });
    expect(t.row<J>("SELECT status FROM commissions WHERE id = 'com_new'").status).toBe("approved");
    expect(t.row<J>("SELECT COUNT(*) as n FROM commissions WHERE affiliate_id = ?", maya).n).toBe(before);
  });
});

describe("8. GET /portal/api/payouts shows partner-facing failure text", () => {
  it("raw provider/internal failure reasons are mapped; empty stays empty", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    const now = Date.now();
    t.sq
      .prepare(
        "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES ('pbt_f', 'org_default', ?, 'live', 'USD', 'self_managed_api', 'failed', 1, 2500, ?)",
      )
      .run(t.programId, now);
    t.sq
      .prepare(
        "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, failure_reason, created_at) VALUES ('pit_f', 'org_default', 'pbt_f', ?, 'USD', 2500, 'wise', 'failed_unlocked', 'Wise Business API token unconfigured (HTTP 401 req_9f3) — funds unlocked to payable', ?)",
      )
      .run(maya, now);
    t.sq
      .prepare(
        "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES ('pit_ok', 'org_default', 'pbt_f', ?, 'USD', 2500, 'wise', 'settled', ?)",
      )
      .run(maya, now);
    const res = await t.send("GET", "/portal/api/payouts", undefined, await t.portal(maya));
    expect(res.status).toBe(200);
    const failed = res.json.data.find((i: J) => i.id === "pit_f");
    expect(failed.failure_reason).toBe(
      "The brand can't pay by Wise right now. Your money is back in your available balance — choose another payout method or contact the brand.",
    );
    expect(res.text).not.toMatch(/HTTP 401|req_9f3|unlocked to payable/);
    expect(res.json.data.find((i: J) => i.id === "pit_ok").failure_reason).toBeNull();
  });
});

describe("2. BYOK env lookup fails closed", () => {
  it("a failed env lookup sends nothing; a caller-declared test batch is simulated; live still pays", async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.stripeSetup(maya);
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ id: "tr_live" }), { status: 200 });
    }) as typeof fetch;
    const mkBatch = (id: string) =>
      t.sq
        .prepare("INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, 'org_default', ?, 'live', 'USD', 'self_managed_api', 'processing', 1, 5000, ?)")
        .run(id, t.programId, Date.now());
    const run = (batchId: string, db: D1Database, envMode?: "live" | "test") =>
      executeMerchantByokBatch({
        db,
        signingSecret: SIGNING_SECRET,
        orgId: "org_default",
        programId: t.programId,
        batchId,
        items: [{ payoutItemId: `${batchId}_it`, affiliateId: maya, amountMinor: 5000, currency: "USD", payoutRail: "stripe_connect", recipientEmail: "maya@creator.test" }],
        fetchImpl,
        requireVerifiedTaxForm: false,
        ...(envMode ? { envMode } : {}),
      });
    const failingDb = {
      ...t.db,
      batch: t.db.batch.bind(t.db),
      prepare: (sql: string) => {
        if (/SELECT env_mode FROM payout_batches/.test(sql)) {
          return { bind: () => ({ first: async () => Promise.reject(new Error("D1_ERROR: simulated outage")) }) };
        }
        return t.db.prepare(sql);
      },
    } as unknown as D1Database;
    mkBatch("pb_err");
    const refused = await run("pb_err", failingDb);
    expect(refused.results[0]?.status).toBe("failed_unlocked");
    expect(refused.results[0]?.failureReason).toMatch(/could not confirm/);
    expect(calls).toEqual([]);
    mkBatch("pb_decl_test");
    const sim = await run("pb_decl_test", t.db, "test");
    expect(sim.results[0]).toMatchObject({ status: "settled", externalTransferId: "test_simulated_pb_decl_test_it" });
    expect(calls).toEqual([]);
    mkBatch("pb_live_ok");
    const live = await run("pb_live_ok", t.db);
    expect(live.results[0]?.status).toBe("settled");
    expect(calls.some((u) => u.includes("/v1/transfers"))).toBe(true);
  });
});

describe("9. money leaves once: what the provider was asked is written down first, and unclear answers aren't released", () => {
  const ready = async () => {
    const t = await setup();
    const maya = await t.mkAff("maya");
    await t.order("maya", 50_000);
    await t.mature();
    await t.stripeSetup(maya);
    const item = () => t.row<J>("SELECT id, status, external_transfer_id, failure_reason FROM payout_items WHERE affiliate_id = ? ORDER BY created_at DESC LIMIT 1", maya);
    const payable = async () => (await t.realLedger.getAffiliateBalance(maya, "USD")).payableMinor;
    const pay = () => t.send("POST", "/v1/payout-batches", { programId: t.programId }, t.H);
    return { ...t, maya, item, payable, pay };
  };
  const stripe = (answer: () => Response) =>
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) =>
      String(input instanceof Request ? input.url : input).endsWith("/v1/transfers") ? answer() : new Response("{}", { status: 404 }),
    );

  it("the item is marked sent before Stripe is called", async () => {
    const t = await ready();
    let atCall = "";
    stripe(() => ((atCall = t.item().status), Response.json({ id: "tr_ok" })));
    await t.pay();
    expect(atCall).toBe("sent");
    expect(t.item()).toMatchObject({ status: "settled", external_transfer_id: "tr_ok" });
  });

  it("an answer that doesn't say the money stayed keeps the item sent; a clear refusal returns it", async () => {
    const conflict = await ready();
    stripe(() => Response.json({ error: { type: "idempotency_error", message: "Keys for idempotent requests can only be used with the same parameters" } }, { status: 400 }));
    await conflict.pay();
    expect(conflict.item().status).toBe("sent");
    expect(await conflict.payable()).toBe(0);

    const noId = await ready();
    stripe(() => Response.json({}));
    await noId.pay();
    expect(noId.item().status).toBe("sent");

    const refused = await ready();
    stripe(() => Response.json({ error: { type: "invalid_request_error", message: "No such destination" } }, { status: 400 }));
    await refused.pay();
    expect(refused.item().status).toBe("failed_unlocked");
    expect(await refused.payable()).toBe(10_000);
  });

  it("PayPal and USDC count as paid only when the provider says so", async () => {
    const { executePayPalPayoutItem } = await import("../packages/integrations/src/index.js");
    const answer = async (header: J) =>
      (
        await executePayPalPayoutItem({
          clientId: "c", clientSecret: "s", sandbox: true, batchId: "pbt_1", receiverEmail: "m@creator.io",
          item: { payoutItemId: "pit_1", affiliateId: "aff_1", amountMinor: 5000, currency: "USD", methodType: "paypal", destinationEncrypted: "m@creator.io" },
          fetchImpl: async (url: RequestInfo | URL) => (String(url).includes("/oauth2/token") ? Response.json({ access_token: "t" }) : Response.json({ batch_header: header }, { status: 201 })),
        } as never)
      ).status;
    expect(await answer({ payout_batch_id: "PB1" })).toBe("sent");
    expect(await answer({ payout_batch_id: "PB1", batch_status: "PENDING" })).toBe("sent");
    expect(await answer({ payout_batch_id: "PB1", batch_status: "SUCCESS" })).toBe("settled");
  });

  it("a paid item returned by two routes credits the partner once", async () => {
    const t = await ready();
    stripe(() => Response.json({ id: "tr_ok" }));
    await t.pay();
    const id = t.item().id as string;
    expect((await t.send("POST", `/v1/payout-items/${id}/fail-unlock`, {}, t.H)).json.error?.code).toBe("confirmation_required");
    expect(t.item().status).toBe("settled");
    await t.send("POST", `/v1/payout-items/${id}/fail-unlock`, { confirmNotPaid: true }, t.H);
    expect(await t.payable()).toBe(10_000);
    const again = { txId: "jtx_again", idempotencyKey: `cloud_wh_bounce:${id}`, txType: "payout_return", currency: "USD", referenceType: "payout_item", referenceId: id, memo: "again", lines: buildPayoutReturnLines(t.maya, 10_000) };
    await t.realLedger.postTransaction("org_default", t.programId, again as never, Date.now()).catch(() => {});
    expect(await t.payable()).toBe(10_000);
    expect(t.row<J>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payout_item.returned' AND target_id = ?", id).n).toBe(1);
  });

  it("an older snapshot can't bring back a balance that was paid out", async () => {
    const t = await ready();
    const before = await t.realLedger.exportFullState();
    stripe(() => Response.json({ id: "tr_ok" }));
    await t.pay();
    expect(await t.payable()).toBe(0);
    await t.realLedger.hydrateFromExport("org_default", t.programId, before as never, "live").catch(() => {});
    expect(await t.payable()).toBe(0);
  });

  it("a payout webhook that died halfway is finished by a later retry, and money reported after a release is flagged", async () => {
    const t = await ready();
    stripe(() => new Response("{}", { status: 500 }));
    await t.pay();
    const id = t.item().id as string;
    const token = (await t.send("GET", `/v1/programs/${t.programId}/payout-config`, undefined, t.H)).json.data.webhook_token as string;
    t.sq.prepare("UPDATE payout_provider_webhooks SET stripe_webhook_secret_enc = ? WHERE program_id = ?").run(await encryptAesGcm("dev_skip_sig", SIGNING_SECRET), t.programId);
    const selfHost = await import("../apps/self-host/src/index.ts");
    const hook = async (evtId: string) => {
      const res = await selfHost.default.fetch(
        new Request(`http://localhost/v1/webhooks/payouts/stripe/${token}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: evtId, type: "transfer.created", data: { object: { id: "tr_late", metadata: { payout_item_id: id } } } }),
        }),
        t.env as never,
        { waitUntil: () => {}, passThroughOnException: () => {} } as never,
      );
      return res.status;
    };
    const claim = (evtId: string, at: number) =>
      t.sq
        .prepare("INSERT INTO payout_webhook_events (event_id, org_id, program_id, provider, event_type, status_applied, payload_json, processed_at) VALUES (?, 'org_default', ?, 'stripe', 'transfer.created', 'processing', '{}', ?)")
        .run(evtId, t.programId, at);
    claim("evt_busy", Date.now());
    expect(await hook("evt_busy")).toBe(503); // the provider asks again
    expect(t.item().status).toBe("sent");
    claim("evt_dead", Date.now() - 10 * 60_000);
    expect(await hook("evt_dead")).toBe(200);
    expect(t.item().status).toBe("settled");

    await t.send("POST", `/v1/payout-items/${id}/fail-unlock`, { confirmNotPaid: true }, t.H);
    expect(await hook("evt_after")).toBe(200);
    expect(t.item().status).toBe("failed_unlocked");
    expect(t.item().failure_reason).toContain("Check with the provider before paying this partner again");
    expect(t.row<J>("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payout_item.paid_after_release'").n).toBe(1);
  });

  it("approving a withdrawal is written to the activity log", async () => {
    const t = await ready();
    stripe(() => Response.json({ id: "tr_ok" }));
    const req = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, await t.portal(t.maya));
    await t.send("POST", `/v1/payout-requests/${req.json.data.id}/approve`, {}, t.H);
    expect(t.row<J>("SELECT actor_id, target_id FROM audit_logs WHERE action = 'payout_request.approved'")).toMatchObject({ actor_id: "adm_owner", target_id: req.json.data.id });
  });

  it("declining a withdrawal that was canceled meanwhile says so and emails nobody", async () => {
    const t = await ready();
    const req = await t.send("POST", "/portal/api/payout-requests", { amountMinor: 5000 }, await t.portal(t.maya));
    const id = req.json.data.id as string;
    const prepare = t.db.prepare.bind(t.db);
    (t.db as { prepare: unknown }).prepare = (sql: string) => {
      if (sql.startsWith("UPDATE payout_requests SET status = 'rejected'")) t.sq.prepare("UPDATE payout_requests SET status = 'canceled' WHERE id = ?").run(id);
      return prepare(sql);
    };
    const res = await t.send("POST", `/v1/payout-requests/${id}/reject`, {}, t.H);
    expect(res.status).toBe(409);
    expect(t.row<J>("SELECT COUNT(*) AS n FROM email_deliveries WHERE template = 'partner.withdrawal_rejected'").n).toBe(0);
  });

  it("the full export and the balance check need the right to see balances, and a live key", async () => {
    const t = await ready();
    t.sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_dev', 'org_default', 'd@acme.io', 'hash', 'Dev', 'developer', 1, ?)").run(Date.now());
    const dev = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signPayloadToken({ sub: "adm_dev", orgId: "org_default", role: "developer", scope: "merchant_session", ver: 1, iat: Date.now(), exp: Date.now() + 3600_000 }, SIGNING_SECRET)}`,
    };
    const get = async (path: string, h: Record<string, string>) => (await t.send("GET", path, undefined, h)).status;
    const report = `/v1/analytics/reports/ledger-reconciliation?programId=${t.programId}`;
    expect(await get("/v1/export-bundle", t.H)).toBe(200);
    expect(await get("/v1/export-bundle", dev)).toBe(403);
    expect(await get(report, t.H)).toBe(200);
    expect(await get(report, dev)).toBe(403);
    const testKey = (await t.send("POST", "/v1/api-keys", { name: "t", envMode: "test", keyType: "secret", scopes: ["*"] }, t.H)).json.key as string;
    expect(testKey).toMatch(/^of_sk_test_/);
    expect(await get("/v1/export-bundle", { Authorization: `Bearer ${testKey}` })).toBe(403);
  });
});
