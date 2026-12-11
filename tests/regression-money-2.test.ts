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

import { applyDataPlaneSchema } from "../packages/db/src/index.js";

// Money regression review, round 2 (engine): a retainer run cut short between claiming an instalment
// and granting it no longer skips that payment.

/** In-memory D1 whose batches are one transaction (like D1), and which can "die" mid-run. */
function memD1() {
  const sq = new DatabaseSync(":memory:");
  const state = { dead: false };
  const guard = () => {
    if (state.dead) throw new Error("worker terminated");
  };
  const stmt = (sql: string, bound: unknown[] = []) => {
    const runSync = () => {
      guard();
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    };
    return {
      bind: (...args: unknown[]) => stmt(sql, args.map((a) => (a === undefined ? null : a))),
      first: async <T = Record<string, unknown>>(col?: string) => {
        guard();
        const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        return row ? ((col ? row[col] : row) as T) : null;
      },
      all: async <T = Record<string, unknown>>() => {
        guard();
        return { results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true };
      },
      run: async () => runSync(),
      raw: async () => [],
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

afterEach(() => {
  vi.restoreAllMocks();
});

async function harness() {
  const { sq, db, state } = memD1();
  await applyDataPlaneSchema(db);
  const now = Date.now();
  sq.prepare(
    "INSERT INTO programs (id, org_id, slug, name, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prg_r', 'org_r', 'r', 'R', 'active', 'USD', 'https://r.io', ?, ?)",
  ).run(now, now);
  sq.prepare(
    "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, approved_at, created_at) VALUES ('aff_r', 'org_r', 'prg_r', 'live', 'r@p.io', 'r@p.io', 'R', 'rr', 'active', ?, ?)",
  ).run(now, now);
  const ins = sq.prepare(
    `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
     VALUES (?, 'org_r', 'prg_r', 'aff_r', 1000, 'USD', 1, ?, 0, ?, 'active', 'Monthly', NULL, ?)`,
  );
  const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
  const { runRetainerPayments } = await import("../packages/api-engine/src/retainer-routes.js");
  const svc = new OpenFiliateService({ DB: db } as never, {} as never);
  const granted: string[] = [];
  let behaviour: "ok" | "crash" | "fail" = "ok";
  vi.spyOn(OpenFiliateService.prototype, "grantManualCommission").mockImplementation((async (_db: unknown, _ctx: unknown, input: { idempotencyKey?: string }) => {
    granted.push(String(input.idempotencyKey));
    if (behaviour === "crash") {
      // The worker dies mid-grant: nothing after this point runs (no revert, no cleanup).
      state.dead = true;
      throw new Error("worker terminated");
    }
    if (behaviour === "fail") throw new Error("ledger unavailable");
    return {};
  }) as never);
  const row = (id: string) => sq.prepare("SELECT status, payments_made FROM partner_retainers WHERE id = ?").get(id);
  const markers = () => (sq.prepare("SELECT COUNT(*) as n FROM operation_idempotency WHERE scope_key LIKE 'retainer_grant:%'").get() as { n: number }).n;
  return {
    sq,
    db,
    state,
    now,
    ins,
    granted,
    row,
    markers,
    run: (at: number) => runRetainerPayments(db, svc, at),
    setBehaviour: (b: "ok" | "crash" | "fail") => {
      behaviour = b;
    },
  };
}

describe("6. retainers: a run cut short after the claim doesn't skip the payment", () => {
  it("the interrupted instalment is granted once by a later run, under the same idempotency key", async () => {
    const h = await harness();
    h.ins.run("rt_a", 3, h.now - 1000, h.now);
    h.setBehaviour("crash");
    await h.run(h.now).catch(() => null);
    h.state.dead = false;
    h.setBehaviour("ok");
    // The claim happened (payments_made = 1) but the grant never finished: a marker remembers it.
    expect(h.row("rt_a")).toEqual({ status: "active", payments_made: 1 });
    expect(h.markers()).toBe(1);
    // Too soon to call it interrupted: an in-flight grant is not doubled.
    await h.run(h.now + 60_000);
    expect(h.granted).toEqual(["retainer:rt_a:1"]);
    // Later: the instalment is granted again with the same key (the engine dedupes by it), exactly once.
    const out = await h.run(h.now + 20 * 60_000);
    expect(out.paid).toBe(1);
    expect(h.granted).toEqual(["retainer:rt_a:1", "retainer:rt_a:1"]);
    expect(h.markers()).toBe(0);
    await h.run(h.now + 40 * 60_000);
    expect(h.granted).toHaveLength(2);
    expect(h.row("rt_a")).toEqual({ status: "active", payments_made: 1 });
  });

  it("legit: a normal payment leaves no marker; a failed grant is given back and retried as before (not by recovery)", async () => {
    const h = await harness();
    h.ins.run("rt_ok", 2, h.now - 1000, h.now);
    expect((await h.run(h.now)).paid).toBe(1);
    expect(h.granted).toEqual(["retainer:rt_ok:1"]);
    expect(h.markers()).toBe(0);

    h.ins.run("rt_fail", 2, h.now - 500, h.now);
    h.setBehaviour("fail");
    await h.run(h.now);
    expect(h.row("rt_fail")).toEqual({ status: "active", payments_made: 0 });
    expect(h.markers()).toBe(0);
    h.setBehaviour("ok");
    await h.run(h.now + 20 * 60_000);
    // Not due yet (retried tomorrow), and recovery has nothing to do.
    expect(h.granted.filter((k) => k.startsWith("retainer:rt_fail"))).toEqual(["retainer:rt_fail:1"]);
    await h.run(h.now + 2 * 86_400_000);
    expect(h.granted.filter((k) => k.startsWith("retainer:rt_fail"))).toEqual(["retainer:rt_fail:1", "retainer:rt_fail:1"]);
    expect(h.row("rt_fail")).toEqual({ status: "active", payments_made: 1 });
  });

  it("the last instalment's claim (which ends the retainer) is recovered too", async () => {
    const h = await harness();
    h.ins.run("rt_last", 1, h.now - 1000, h.now);
    h.setBehaviour("crash");
    await h.run(h.now).catch(() => null);
    h.state.dead = false;
    h.setBehaviour("ok");
    expect(h.row("rt_last")).toEqual({ status: "ended", payments_made: 1 });
    await h.run(h.now + 20 * 60_000);
    expect(h.granted).toEqual(["retainer:rt_last:1", "retainer:rt_last:1"]);
    expect(h.markers()).toBe(0);
  });
});
