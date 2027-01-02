/**
 * No statement in the sources may read a whole table, a whole workspace when it names one partner, sale,
 * email or code, or a workspace again for every row of another table. D1 bills every row a query looks at and runs one query at a time per database, so such a
 * query is cheap in tests and slow and expensive once a customer has data.
 *
 * When this fails: add an index in DATA_PLANE_LOOKUP_INDEXES (packages/db/src/schema.ts explains how they are
 * laid out), or rewrite the query. Usual causes: a function around the column (`COALESCE(x, …) = ?`), `LIKE`,
 * `(? IS NULL OR created_at >= ?)` instead of `created_at >= COALESCE(?, ?, 0)`, or an index on (org_id, time)
 * that SQLite prefers: write `+org_id = ?` next to the specific id.
 */
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import {
  type AllowlistEntry,
  applyAllowlist,
  checkSqlAgainstSchema,
  findCostlyReads,
  formatCostlyRead,
  listSourceFiles,
  makeSchemaDb,
} from "../scripts/sql-schema-check.js";

const ROOT = path.resolve(__dirname, "..");
const LEDGER = "packages/durable-objects/src/program-ledger.do.ts";
const COUPONS = "packages/durable-objects/src/coupon-coordinator.do.ts";
const STREAM = "packages/durable-objects/src/live-stream.do.ts";
const ledger = (sqlIncludes: string, reason: string): AllowlistEntry => ({ file: LEDGER, sqlIncludes, reason });

/** Whole-table reads that were reviewed. Each says why the table is small, or the read rare and unavoidable. */
const REVIEWED: AllowlistEntry[] = [
  ...["totp_last_step = ? WHERE", "totp_recovery_json = ? WHERE", "totp_secret_enc = ?", "totp_secret_enc = NULL"].map(
    (sqlIncludes): AllowlistEntry => ({
      file: "packages/api-engine/src/routes.ts",
      sqlIncludes: `UPDATE affiliates SET ${sqlIncludes}`,
      reason: "The WHERE clause is built from the signed-in partner's ids (always present); the checker can't see it.",
    }),
  ),
  { file: "packages/db/src/index.ts", sqlIncludes: "org_id != ?", reason: "Import ownership check: looks up a list of primary keys; the checker can't see the column name." },
  { file: "packages/db/src/index.ts", sqlIncludes: "FROM sqlite_master", reason: "One table definition, once per bundle import." },
  { file: "packages/api-engine/src/auth.ts", sqlIncludes: "EXISTS (SELECT 1 FROM ba_user)", reason: "Stops at the first row." },
  { file: "packages/api-engine/src/service.ts", sqlIncludes: "FROM programs p LEFT JOIN program_guardrails", reason: "Hourly click retention: one row per program, then only that program's expired clicks." },
  { file: "packages/api-engine/src/service.ts", sqlIncludes: "FROM programs p CROSS JOIN conversions cv", reason: "Hourly: one row per program, then only that program's pending orders whose hold is over." },
  { file: "packages/api-engine/src/service.ts", sqlIncludes: "WITH RECURSIVE seen(id)", reason: "Steps through the index from one program id to the next: one row per program, not per click." },
  { file: "packages/api-engine/src/service.ts", sqlIncludes: "FROM api_request_logs ORDER BY rowid LIMIT 1", reason: "Reads the oldest row only." },
  { file: "packages/api-engine/src/service.ts", sqlIncludes: "DELETE FROM api_request_logs WHERE rowid IN", reason: "The 5,000 oldest rows, and only when the oldest has expired." },
  { file: "packages/api-engine/src/trademark-monitor.ts", sqlIncludes: "FROM program_guardrails g JOIN programs p", reason: "One row per program, in a scheduled job." },
  // Durable Objects: one small database per program, and rows read there are the same object's own.
  { file: COUPONS, sqlIncludes: "FROM coupon_redemptions WHERE", reason: "GDPR erasure of one customer: rare." },
  { file: STREAM, sqlIncludes: "stream_events", reason: "Capped at about a hundred rows." },
  { file: STREAM, sqlIncludes: "recent_events", reason: "Capped at 100 rows." },
  ledger("FROM journal_postings", "Integrity audit, export and reset: they cover every posting by definition."),
  ledger("FROM journal_transactions", "Integrity audit, export, reset and GDPR redaction."),
  ledger("FROM ledger_accounts", "Integrity audit, export and reset."),
  ledger("FROM affiliate_lifetime_paid", "Export."),
  ledger("FROM d1_outbox", "Entries waiting to be copied to D1: normally none."),
  { file: "packages/durable-objects/src/storage-purge.ts", sqlIncludes: "FROM sqlite_master", reason: "Counts tables when an object is erased." },
];

let costly: ReturnType<typeof findCostlyReads>;

beforeAll(async () => {
  const report = checkSqlAgainstSchema({
    root: ROOT,
    files: [
      ...listSourceFiles(path.join(ROOT, "packages")),
      ...listSourceFiles(path.join(ROOT, "apps/self-host/src")),
      ...listSourceFiles(path.join(ROOT, "cli")),
    ].filter((f) => !/\/(oss-docs-locales|web-app|ui)\//.test(f)),
    databases: [{ name: "data", db: await makeSchemaDb(applyDataPlaneSchema) }],
    classifyReceiver: () => ["data"],
    skipFunctions: ["upgradeDataPlaneSchema", "applyIndexStatements"],
  });
  costly = findCostlyReads(report.ok);
}, 60_000);

describe("query plans", () => {
  it("no statement reads a whole table", () => {
    const { unexpected, staleAllowlist } = applyAllowlist(costly.scans, REVIEWED);
    const left = new Set(unexpected);
    expect(costly.scans.filter((f) => left.has(f)).map(formatCostlyRead).join("\n\n")).toBe("");
    expect(staleAllowlist.map((a) => `${a.file}: ${a.sqlIncludes}`), "remove stale entries").toEqual([]);
  });

  it("no statement that names a specific id, email or code reads the whole workspace", () => {
    expect(costly.workspaceReads.map(formatCostlyRead).join("\n\n")).toBe("");
  });

  it("no statement reads a workspace's rows again for every program or order", () => {
    expect(costly.repeatedReads.map(formatCostlyRead).join("\n\n")).toBe("");
  });

  it("the check notices all three kinds", async () => {
    const db = await makeSchemaDb(applyDataPlaneSchema);
    const find = (sql: string) =>
      findCostlyReads([{ file: "x.ts", line: 1, sql, status: "ok", compiled: [{ db, dbName: "data", sql }] } as never]);
    expect(find("SELECT id FROM conversions WHERE COALESCE(org_id, '') = ?").scans).toHaveLength(1);
    expect(find("SELECT id FROM customers WHERE org_id = ? AND external_id = ? ORDER BY created_at DESC LIMIT 1").workspaceReads).toHaveLength(1);
    const good = find("SELECT id FROM customers WHERE +org_id = ? AND external_id = ? ORDER BY created_at DESC LIMIT 1");
    expect([good.scans.length, good.workspaceReads.length]).toEqual([0, 0]);
    // Every sale of the workspace, once per program: 300 programs with 30 sales read 9,000 rows, not 30.
    const perProgram = (time: string) =>
      `SELECT cv.id FROM programs p CROSS JOIN conversions cv ON cv.program_id = p.id AND cv.org_id = p.org_id AND cv.env_mode IN ('live', 'test') AND cv.status = 'pending' AND cv.matures_at <= ? WHERE ${time} <= ?`;
    expect(find(perProgram("cv.created_at")).repeatedReads).toHaveLength(1);
    expect(find(perProgram("+cv.created_at")).repeatedReads).toHaveLength(0);
    const correlated = (org: string) =>
      `SELECT a.id, (SELECT COUNT(*) FROM conversions v WHERE ${org} = a.org_id AND v.created_at > ? AND v.affiliate_id = a.id) FROM affiliates a WHERE a.program_id = ?`;
    expect(find("SELECT a.id, (SELECT COUNT(*) FROM conversions v WHERE v.org_id = a.org_id AND v.created_at > ?) FROM affiliates a WHERE a.program_id = ?").repeatedReads).toHaveLength(1);
    expect(find(correlated("+v.org_id")).repeatedReads).toHaveLength(0);
    // One workspace looked up by its ID: nothing repeats.
    expect(find("SELECT p.id, (SELECT COUNT(*) FROM conversions v WHERE v.org_id = p.org_id AND v.created_at > ?) FROM programs p WHERE p.id = ?").repeatedReads).toHaveLength(0);
    // A work queue: walking its partial index reads only the waiting rows.
    expect(find("SELECT id FROM affiliates WHERE status = 'pending' AND created_at < ?").scans).toHaveLength(0);
  });
});
