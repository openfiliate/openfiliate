/**
 * Regression: an order commission booked under a non-canonical accrual key (integrations once used
 * their own keys, e.g. `shp_admin_assign_accrue:<id>`) was booked AGAIN when maturation re-posted
 * the canonical `accrual:<id>` self-heal, leaving the amount stranded in pending.
 */
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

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
import { buildAccrualLines, buildMaturationLines } from "../packages/core/src/index.js";
import { ProgramLedgerDO } from "../packages/durable-objects/src/index.js";

function doCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    sq,
    ctx: {
      storage: {
        setAlarm: async () => {},
        getAlarm: async () => null,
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

const ORG = "org_ledger_dbl";
const PROG = "prg_ledger_dbl";
const AFF = "aff_ledger_dbl";

function accrual(key: string, comId: string, amount: number) {
  return {
    txId: `jtx_${key.replace(/[^a-z0-9]/gi, "_")}`,
    idempotencyKey: key,
    txType: "accrual" as const,
    currency: "USD",
    referenceType: "commission",
    referenceId: comId,
    memo: "test",
    lines: buildAccrualLines(AFF, amount),
  };
}

describe("ProgramLedgerDO canonical accrual guard", () => {
  it("does not re-book a commission already accrued under a legacy integration key", async () => {
    const { ctx } = doCtx();
    const ledger = new ProgramLedgerDO(ctx as never, {} as never);
    const comId = "com_legacy_key";

    const first = await ledger.postTransaction(ORG, PROG, accrual(`shp_admin_assign_accrue:${comId}`, comId, 1_250), 1_000);
    expect(first.duplicate).toBeFalsy();

    // Maturation self-heal under the canonical key must be a no-op.
    const heal = await ledger.postTransaction(ORG, PROG, accrual(`accrual:${comId}`, comId, 1_250), 2_000);
    expect(heal.duplicate).toBe(true);

    await ledger.postTransaction(
      ORG,
      PROG,
      {
        txId: "jtx_mature",
        idempotencyKey: `mature:${comId}`,
        txType: "maturation",
        currency: "USD",
        referenceType: "commission",
        referenceId: comId,
        memo: "mature",
        lines: buildMaturationLines(AFF, 1_250),
      },
      3_000,
    );

    const bal = await ledger.getAffiliateBalance(AFF, "USD");
    expect(bal.pendingMinor).toBe(0);
    expect(bal.payableMinor).toBe(1_250);
  });

  it("still books the canonical accrual for a commission with no prior accrual", async () => {
    const { ctx } = doCtx();
    const ledger = new ProgramLedgerDO(ctx as never, {} as never);
    const res = await ledger.postTransaction(ORG, PROG, accrual("accrual:com_fresh", "com_fresh", 900), 1_000);
    expect(res.duplicate).toBeFalsy();
    expect((await ledger.getAffiliateBalance(AFF, "USD")).pendingMinor).toBe(900);
  });

  it("keeps deliberate extra accruals on the same commission (dispute-won restoration)", async () => {
    const { ctx } = doCtx();
    const ledger = new ProgramLedgerDO(ctx as never, {} as never);
    const comId = "com_dispute";
    await ledger.postTransaction(ORG, PROG, accrual(`accrual:${comId}`, comId, 500), 1_000);
    const restore = await ledger.postTransaction(ORG, PROG, accrual(`dispute_won_pend:${comId}:d1`, comId, 200), 2_000);
    expect(restore.duplicate).toBeFalsy();
    expect((await ledger.getAffiliateBalance(AFF, "USD")).pendingMinor).toBe(700);
  });
});
