/**
 * Regression review, round 3 (engine):
 * 3. Retainer recovery: a grant whose commission row exists but whose ledger posting never landed
 *    is re-posted under its deterministic keys (the ledger dedupes) before the marker is dropped.
 * 5. fail-unlock refuses a store-credit payout whose outcome is unknown unless the brand confirms
 *    it deleted the coupon / gift card (confirmDeleted).
 * 9. Shared short domain ranks links by when they took the slug (slug_registered_at), not when they
 *    were created, so renaming an old link onto someone else's slug can't take its traffic.
 * 10. A deleted workspace's tombstones expire (expires_at); other retirements never do.
 * 11. Referral widget legacy signature covers the exact address, not the normalized one.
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

import { buildPayoutLockLines, deriveDeterministicId, hmacSha256Hex, signPayloadToken } from "../packages/core/src/index.js";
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

const SECRET = "regression_round3_engine_secret_32_bytes!";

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

describe("3. retainer recovery re-posts a grant whose ledger posting never landed", () => {
  it("a commission row left without its ledger accrual is posted once by recovery, and never twice", async () => {
    const h = await harness();
    const { id: programId } = await h.mkProgram("Retain");
    const aff = await h.mkPartner(programId, "rita", { autoApprove: true });
    const { systemTenantContext } = await import("../packages/core/src/index.js");
    const { retainerGrantKey, runRetainerPayments } = await import("../packages/api-engine/src/retainer-routes.js");
    const ledger = h.ledgerFor(`org_default:${programId}`);
    const key = retainerGrantKey("rt_1", 1);
    const comId = await deriveDeterministicId("com", `manual:org_default:${programId}:live:${key}`);
    const posted = (k: string) =>
      (ledger.sq.prepare("SELECT COUNT(*) AS n FROM journal_transactions WHERE idempotency_key = ?").get(k) as { n: number }).n;

    // The worker dies right as it posts: the commission row is written, the ledger never sees it.
    vi.spyOn(ledger.obj, "postTransaction").mockImplementationOnce(async () => {
      h.state.dead = true;
      throw new Error("worker terminated");
    });
    await expect(
      h.service.grantManualCommission(h.db, systemTenantContext("org_default", "live", "retainer"), {
        programId,
        affiliateId: aff,
        amountMinor: 1000,
        reason: "Retainer 1/3: Monthly",
        holdWindow: false,
        idempotencyKey: key,
      }),
    ).rejects.toThrow();
    h.state.dead = false;
    vi.restoreAllMocks();
    expect(h.sq.prepare("SELECT status FROM commissions WHERE id = ?").get(comId)).toEqual({ status: "approved" });
    expect([posted(`manual_accrual:${comId}`), posted(`manual_mature:${comId}`)]).toEqual([0, 0]);

    // The claim and its marker (what the interrupted run left behind).
    h.sq.prepare(
      `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
       VALUES ('rt_1', 'org_default', ?, ?, 1000, 'USD', 1, 3, 1, ?, 'active', 'Monthly', NULL, ?)`,
    ).run(programId, aff, h.now + 30 * 86_400_000, h.now);
    h.sq.prepare("INSERT INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, 'org_default', ?, ?, ?)").run(
      "retainer_grant:rt_1:1",
      JSON.stringify({ retainerId: "rt_1", n: 1 }),
      h.now - 20 * 60_000,
      h.now + 86_400_000,
    );

    await runRetainerPayments(h.db, h.service, h.now);
    expect([posted(`manual_accrual:${comId}`), posted(`manual_mature:${comId}`)]).toEqual([1, 1]);
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM operation_idempotency WHERE scope_key = 'retainer_grant:rt_1:1'").get()).toEqual({ n: 0 });
    const bal = await ledger.obj.getAffiliateBalance(aff, "USD");
    expect((bal as J).payableMinor ?? (bal as J).payable_minor ?? (bal as J).payable).toBe(1000);

    // A later retry of the same grant is a duplicate: the ledger dedupes, nothing is paid twice.
    const again = await h.service.grantManualCommission(h.db, systemTenantContext("org_default", "live", "retainer"), {
      programId,
      affiliateId: aff,
      amountMinor: 1000,
      reason: "Retainer 1/3: Monthly",
      holdWindow: false,
      idempotencyKey: key,
    });
    expect(again.duplicate).toBe(true);
    expect([posted(`manual_accrual:${comId}`), posted(`manual_mature:${comId}`)]).toEqual([1, 1]);
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions WHERE affiliate_id = ?").get(aff)).toEqual({ n: 1 });
  });
});

describe("5. fail-unlock of a store-credit payout whose outcome is unknown", () => {
  it("refuses until the brand confirms the coupon / gift card was deleted, then unlocks", async () => {
    const h = await harness();
    const { id: programId } = await h.mkProgram("Credit");
    const aff = await h.mkPartner(programId, "cora", { autoApprove: true });
    const granted = await h.call("/v1/commissions/manual", {
      body: { programId, affiliateId: aff, amountMinor: 2500, reason: "Store credit test", holdWindow: false, idempotencyKey: "sc-1" },
    });
    expect(granted.status).toBe(201);
    const ledger = h.ledgerFor(`org_default:${programId}`);
    await ledger.obj.postTransaction(
      "org_default",
      programId,
      {
        txId: "jtx_lock_sc",
        idempotencyKey: "item_lock:pi_sc",
        txType: "payout_lock",
        currency: "USD",
        referenceType: "payout_item",
        referenceId: "pi_sc",
        memo: "Store credit redemption",
        lines: buildPayoutLockLines(aff, 2500),
      },
      h.now,
      "live",
    );
    h.sq.prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES ('pb_sc', 'org_default', ?, 'live', 'USD', 'self_managed_api', 'processing', 1, 2500, ?)",
    ).run(programId, h.now);
    h.sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, failure_reason, created_at) VALUES ('pi_sc', 'org_default', 'pb_sc', ?, 'USD', 2500, 'store_credit', 'locked', 'store_credit_needs_review', ?)",
    ).run(aff, h.now);

    // Attack / mistake: unlocking while a coupon may be live would let the partner spend it twice.
    const refused = await h.call("/v1/payout-items/pi_sc/fail-unlock", { body: { failureReason: "timeout" } });
    expect([refused.status, refused.json.error?.code]).toEqual([409, "store_credit_confirmation_required"]);
    expect(h.sq.prepare("SELECT status FROM payout_items WHERE id = 'pi_sc'").get()).toEqual({ status: "locked" });

    const ok = await h.call("/v1/payout-items/pi_sc/fail-unlock", { body: { failureReason: "Coupon deleted", confirmDeleted: true } });
    expect(ok.status).toBe(200);
    expect(ok.json.data.unlocked).toBe(true);
    expect(h.sq.prepare("SELECT status FROM payout_items WHERE id = 'pi_sc'").get()).toEqual({ status: "failed_unlocked" });
  });
});

describe("9. shared short domain: a slug belongs to whoever took it first, renames included", () => {
  const seedOrg = (sq: DatabaseSync, org: string, now: number) => {
    sq.prepare(
      "INSERT INTO programs (id, org_id, slug, name, primary_landing_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)",
    ).run(`prg_${org}`, org, org, org, `https://${org}.example`, now, now);
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'P', 'active', ?)",
    ).run(`aff_${org}`, org, `prg_${org}`, `h${org}`, `${org}@x.test`, `${org}@x.test`, now);
  };
  const addLink = (sq: DatabaseSync, org: string, id: string, slug: string, createdAt: number) =>
    sq.prepare(
      "INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, 'direct', ?)",
    ).run(id, org, `prg_${org}`, `aff_${org}`, slug, `https://${org}.example/`, createdAt);

  it("another workspace's slug can't be taken by renaming an old link; its traffic and the old link stay", async () => {
    const h = await harness();
    seedOrg(h.sq, "org_a", h.now);
    seedOrg(h.sq, "org_b", h.now);
    addLink(h.sq, "org_a", "lnk_a", "spring", h.now - 60_000);
    addLink(h.sq, "org_b", "lnk_b", "old-b", h.now - 3_600_000);
    // Every create records when the link took its slug.
    expect(h.sq.prepare("SELECT slug_registered_at FROM referral_links WHERE id = 'lnk_b'").get()).toEqual({ slug_registered_at: h.now - 3_600_000 });

    // Attack: org_b renames its hour-old link to /spring (created_at would have made it the "first" registrant).
    const ownerB = await h.sessionFor("org_b");
    const renamed = await h.call("/v1/links/lnk_b", { method: "PATCH", headers: ownerB, body: { shortSlug: "spring" } });
    expect([renamed.status, renamed.json.error?.code]).toEqual([409, "slug_taken"]);
    expect(h.sq.prepare("SELECT short_slug FROM referral_links WHERE id = 'lnk_b'").get()).toEqual({ short_slug: "old-b" });
    expect((await h.call("/r/spring", { headers: {} })).headers.get("location") ?? "").toContain("org_a.example");
    expect((await h.call("/r/old-b", { headers: {} })).headers.get("location") ?? "").toContain("org_b.example");
  });

  it("two links that already share a slug (from before it was refused): the first keeps the traffic, deleting the later one doesn't take it down", async () => {
    const h = await harness();
    seedOrg(h.sq, "org_a", h.now);
    seedOrg(h.sq, "org_b", h.now);
    addLink(h.sq, "org_a", "lnk_a", "spring", h.now - 60_000);
    addLink(h.sq, "org_b", "lnk_b", "old-b", h.now - 3_600_000);
    h.sq.prepare("UPDATE referral_links SET short_slug = 'spring' WHERE id = 'lnk_b'").run();
    const reg = (h.sq.prepare("SELECT slug_registered_at FROM referral_links WHERE id = 'lnk_b'").get() as J).slug_registered_at as number;
    expect(reg).toBeGreaterThan(h.now - 60_000);
    expect((await h.call("/r/spring", { headers: {} })).headers.get("location") ?? "").toContain("org_a.example");
    expect((await h.call("/v1/links/lnk_b", { method: "DELETE", headers: await h.sessionFor("org_b") })).status).toBe(200);
    expect(h.sq.prepare("SELECT link_created_at FROM retired_short_slugs WHERE org_id = 'org_b' AND short_slug = 'spring'").get()).toEqual({ link_created_at: reg });
    expect((await h.call("/r/spring", { headers: {} })).headers.get("location") ?? "").toContain("org_a.example");
  });

  it("a rename by any other path still records the time (database trigger)", async () => {
    const h = await harness();
    seedOrg(h.sq, "org_c", h.now);
    addLink(h.sq, "org_c", "lnk_c", "first", h.now - 3_600_000);
    h.sq.prepare("UPDATE referral_links SET short_slug = 'second' WHERE id = 'lnk_c'").run();
    const reg = (h.sq.prepare("SELECT slug_registered_at FROM referral_links WHERE id = 'lnk_c'").get() as J).slug_registered_at as number;
    expect(reg).toBeGreaterThan(h.now - 60_000);
  });

  it("10. a deleted workspace's tombstone stops counting once it expires; other retirements never do", async () => {
    const h = await harness();
    seedOrg(h.sq, "org_new", h.now);
    addLink(h.sq, "org_new", "lnk_n1", "summer", h.now - 1_000);
    addLink(h.sq, "org_new", "lnk_n2", "winter", h.now - 1_000);
    addLink(h.sq, "org_new", "lnk_n3", "autumn", h.now - 1_000);
    const tomb = h.sq.prepare("INSERT INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at, expires_at) VALUES ('org_gone', ?, ?, ?, ?)");
    tomb.run("summer", h.now - 100 * 86_400_000, h.now - 200 * 86_400_000, h.now - 10 * 86_400_000); // expired
    tomb.run("winter", h.now - 10 * 86_400_000, h.now - 200 * 86_400_000, h.now + 80 * 86_400_000); // still reserved
    tomb.run("autumn", h.now - 100 * 86_400_000, h.now - 200 * 86_400_000, null); // brand/partner retirement: forever
    expect((await h.call("/r/summer", { headers: {} })).headers.get("location") ?? "").toContain("org_new.example");
    expect((await h.call("/r/winter", { headers: {} })).status).toBe(404);
    expect((await h.call("/r/autumn", { headers: {} })).status).toBe(404);
  });
});

describe("11. referral widget legacy signature covers the exact address", () => {
  it("a signature for jane+evil@ doesn't vouch for jane@; the exact address still works", async () => {
    const h = await harness();
    const { id: programId, pkLive } = await h.mkProgram("Widget");
    await h.mkPartner(programId, "jane", { autoApprove: true });
    const pk = { "Content-Type": "application/json", "X-OpenFiliate-Publishable-Key": pkLive };
    const sig = (email: string) => hmacSha256Hex(SECRET, `org_default:${email}`);

    // Attack: the brand signed its customer jane+evil@ (legacy form); replayed for jane@ it must not verify.
    const replay = await h.call("/v1/sdk/referral-widget", { headers: pk, body: { programId, email: "jane@p.test", customerSignature: await sig("jane+evil@p.test") } });
    expect([replay.status, replay.json.error?.code]).toEqual([401, "customer_signature_required"]);
    // The old normalized form no longer vouches for a +tag variant either.
    const variant = await h.call("/v1/sdk/referral-widget", { headers: pk, body: { programId, email: "jane+x@p.test", customerSignature: await sig("jane@p.test") } });
    expect(variant.json.verified).not.toBe(true);
    expect(JSON.stringify(variant.json)).not.toContain("sso=");

    const exact = await h.call("/v1/sdk/referral-widget", { headers: pk, body: { programId, email: "JANE@p.test", customerSignature: await sig("jane@p.test") } });
    expect(exact.status).toBe(200);
    expect(exact.json.verified).toBe(true);
  });
});
