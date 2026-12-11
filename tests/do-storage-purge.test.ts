/**
 * Durable Object erasure: `purgeOrg()` wipes an object's whole storage and alarm (verified empty,
 * idempotent) for workspace deletion, and customer erasure redacts the customer's id in ledger memos
 * (journal, pending outbox, D1 projection) without touching other customers or amounts.
 */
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

import { buildAccrualLines } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/service.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

function purgeableCtx() {
  const base = createDoSqlCtx() as ReturnType<typeof createDoSqlCtx> & Record<string, unknown>;
  let alarmAt: number | null = null;
  const storage = base.storage as unknown as Record<string, unknown>;
  storage.setAlarm = async (at: number) => {
    alarmAt = at;
  };
  storage.getAlarm = async () => alarmAt;
  storage.deleteAlarm = async () => {
    alarmAt = null;
  };
  storage.deleteAll = async () => {
    base.storage.sql.exec("PRAGMA foreign_keys = OFF");
    const tables = base.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").toArray() as Array<{ name: string }>;
    for (const t of tables) base.storage.sql.exec(`DROP TABLE IF EXISTS "${t.name}"`);
  };
  Object.assign(base, { getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} });
  return { ctx: base, alarm: () => alarmAt };
}

const tables = (ctx: ReturnType<typeof createDoSqlCtx>) =>
  (ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").toArray() as Array<{ name: string }>).map((r) => r.name);

const post = (ledger: ProgramLedgerDO, key: string, memo: string) =>
  ledger.postTransaction("org_1", "prg_1", {
    txId: `jtx_${key}`,
    idempotencyKey: key,
    txType: "accrual",
    currency: "USD",
    referenceType: "conversion",
    referenceId: `cv_${key}`,
    memo,
    lines: buildAccrualLines("aff_1", 100),
  });

describe("Durable Object purgeOrg()", () => {
  it("wipes ledger, coupon and live-stream storage and alarms, verifies empty, and is idempotent", async () => {
    const l = purgeableCtx();
    const ledger = new ProgramLedgerDO(l.ctx as never, {} as never);
    await post(ledger, "a1", "Accrual");
    expect(l.alarm()).not.toBeNull();
    expect(await ledger.purgeOrg()).toEqual({ remainingTables: 0 });
    expect(tables(l.ctx)).toEqual([]);
    expect(l.alarm()).toBeNull();
    await expect(ledger.alarm()).resolves.toBeUndefined();
    expect(await ledger.purgeOrg()).toEqual({ remainingTables: 0 });

    const c = purgeableCtx();
    const coupon = new CouponCoordinatorDO(c.ctx as never, {} as never);
    c.ctx.storage.sql.exec("INSERT INTO coupon_redemptions (code, customer_external_id, redeemed_at) VALUES ('X', 'cus_1', 1)");
    expect(await coupon.purgeOrg()).toEqual({ remainingTables: 0 });
    expect(tables(c.ctx)).toEqual([]);

    const v = purgeableCtx();
    const live = new LiveStreamDO(v.ctx as never, {} as never);
    expect(await live.purgeOrg()).toEqual({ remainingTables: 0, closedStreams: 0 });
    expect(await live.purgeOrg()).toEqual({ remainingTables: 0, closedStreams: 0 });
  });
});

describe("customer erasure in ledger memos", () => {
  it("redacts only the erased customer's id in the journal, the outbox and the D1 projection", async () => {
    const db = createMemoryD1();
    await applyDataPlaneSchema(db.db);
    const l = purgeableCtx();
    const ledger = new ProgramLedgerDO(l.ctx as never, { DB: db.db } as never);
    await post(ledger, "a1", "Re-attributed customer cus_12 to @maya");
    await post(ledger, "a2", "Re-attributed customer cus_123 to @maya");
    const now = Date.now();
    for (const [id, memo] of [["lep_1", "Re-attributed customer cus_12 to @maya"], ["lep_2", "Re-attributed customer cus_123 to @maya"]] as const) {
      db.sq
        .prepare(
          `INSERT INTO ledger_entries_projection (id, org_id, program_id, env_mode, tx_seq, tx_id, tx_type, account_code, currency, reference_type, reference_id, memo, created_at)
           VALUES (?, 'org_1', 'prg_1', 'live', 1, ?, 'accrual', 'MERCHANT_EXPENSE_PENDING', 'USD', 'conversion', 'cv', ?, ?)`,
        )
        .run(id, `tx_${id}`, memo, now);
    }
    const service = new OpenFiliateService({ DB: db.db, LEDGER_DO: { getByName: () => ledger } } as never, {} as never);
    const res = await service.redactCustomerLedgerMemos(db.db, "org_1", "prg_1", "live", { customerIds: ["cus_12"] });
    expect(res).toEqual({ ledgerMemos: 1, projectionMemos: 1 });
    const memos = (l.ctx.storage.sql.exec("SELECT memo FROM journal_transactions ORDER BY seq").toArray() as Array<{ memo: string }>).map((r) => r.memo);
    expect(memos).toEqual(["Re-attributed customer [redacted] to @maya", "Re-attributed customer cus_123 to @maya"]);
    const outbox = (l.ctx.storage.sql.exec("SELECT payload_json FROM d1_outbox ORDER BY tx_seq").toArray() as Array<{ payload_json: string }>).map(
      (r) => (JSON.parse(r.payload_json) as { memo: string }).memo,
    );
    expect(outbox).toEqual(["Re-attributed customer [redacted] to @maya", "Re-attributed customer cus_123 to @maya"]);
    expect(db.sq.prepare("SELECT memo FROM ledger_entries_projection ORDER BY id").all()).toEqual([
      { memo: "Re-attributed customer [redacted] to @maya" },
      { memo: "Re-attributed customer cus_123 to @maya" },
    ]);
    // Amounts and balance stay as they were.
    expect((await ledger.auditLedgerIntegrity()).balanced).toBe(true);
  });
});
