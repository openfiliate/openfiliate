/**
 * Every SQL statement in the OSS sources must compile against the real data-plane schema (and each
 * Durable Object's own storage schema). A column or table that does not exist only fails at runtime,
 * often inside a `.catch(() => null)` that silently turns a guard or a GDPR job into a no-op, so it
 * is caught here instead. See scripts/sql-schema-check.ts for how statements are extracted.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import {
  type AllowlistEntry,
  applyAllowlist,
  checkSqlAgainstSchema,
  formatResult,
  listSourceFiles,
  makeSchemaDb,
  type SqlCheckReport,
} from "../scripts/sql-schema-check.js";

const ROOT = path.resolve(__dirname, "..");

/** Verified false positives. Each entry: a statement that legitimately does not compile here. */
const ALLOWLIST: AllowlistEntry[] = [
  {
    file: "packages/auth/src/index.ts",
    sqlIncludes: "UPDATE users SET password_hash = 'reset_required'",
    reason: "Mirror table of hosts that have one (Cloud control plane); .catch()-guarded no-op on self-host. Cloud's guard checks it against the control plane.",
  },
  {
    file: "packages/auth/src/index.ts",
    sqlIncludes: "UPDATE users SET session_version = COALESCE(session_version, 1) + 1 WHERE id = ? OR LOWER(email)",
    reason: "Same Cloud control-plane mirror table (session versions); .catch()-guarded no-op on self-host.",
  },
  {
    file: "packages/auth/src/index.ts",
    sqlIncludes: "FROM org_memberships",
    reason: "Cloud control-plane membership table; .catch()-guarded fallback, no-op on self-host. Checked by Cloud's guard.",
  },
  ...["customer_aliases", "order_aliases", "affiliate_balances_projection", "click_daily_rollups", "program_guardrails"].map(
    (t): AllowlistEntry => ({
      file: "packages/db/src/index.ts",
      sqlIncludes: `as pk, org_id FROM ${t} WHERE`,
      reason: `${t} has a conflictTargets spec, so the owner check uses its singleOwnerCol (or is skipped), never the "id" fallback the checker also tries.`,
    }),
  ),
];

/** Statements whose table/column names are runtime values, reviewed by hand. New ones must be added. */
const KNOWN_UNCHECKED: AllowlistEntry[] = [
  {
    file: "packages/db/src/schema.ts",
    sqlIncludes: "${…}",
    reason: "watchUpgradeFailures passes the upgrade's own statements through; each is checked where it is written.",
  },
  {
    file: "packages/db/src/index.ts",
    sqlIncludes: "INSERT INTO ${…} (${…}) VALUES",
    reason: "Bundle import upsert: table from the fixed import list, columns filtered through PRAGMA table_info at runtime.",
  },
  {
    file: "packages/core/src/data-encryption.ts",
    sqlIncludes: "UPDATE ${…} SET ${…} = ? WHERE ${…} = ? AND ${…} = ?",
    reason:
      "Re-encryption compare-and-set: identifiers come from DATA_PLANE_/CONTROL_PLANE_ENCRYPTED_COLUMNS or fixed call-site refs, checked against /^[a-z_][a-z0-9_]*$/; tests/data-encryption.test.ts checks every listed column exists.",
  },
  {
    file: "packages/core/src/data-encryption.ts",
    sqlIncludes: "AS row_id,",
    reason: "Re-encryption sweep read: identifiers from the fixed encrypted-column lists (validated identifiers, checked against the schema in tests/data-encryption.test.ts).",
  },
  {
    file: "packages/core/src/data-encryption.ts",
    sqlIncludes: "AS stale_key,",
    reason: "Re-encryption status counts (dataEncryptionStatus): identifiers from the fixed encrypted-column lists, validated against /^[a-z_][a-z0-9_]*$/ and checked against the schema in tests/data-encryption.test.ts.",
  },
];

let report: SqlCheckReport;

beforeAll(async () => {
  const data = await makeSchemaDb(applyDataPlaneSchema);
  const files = [
    ...listSourceFiles(path.join(ROOT, "packages")),
    ...listSourceFiles(path.join(ROOT, "apps/self-host/src")),
    ...listSourceFiles(path.join(ROOT, "cli")),
  ].filter((f) => !/\/(oss-docs-locales|web-app|ui)\//.test(f));
  report = checkSqlAgainstSchema({
    root: ROOT,
    files,
    databases: [{ name: "data", db: data }],
    classifyReceiver: () => ["data"],
    skipFunctions: ["upgradeDataPlaneSchema", "applyIndexStatements"],
  });
}, 60_000);

describe("SQL statements compile against the real schema", () => {
  it("extracts the codebase's statements (sanity floor)", () => {
    expect(report.ok.length).toBeGreaterThan(1000);
    expect(report.ok.some((r) => r.targets.includes("durable-object"))).toBe(true);
  });

  it("has no statement referencing a missing table or column", () => {
    const { unexpected, staleAllowlist } = applyAllowlist(report.failed, ALLOWLIST);
    expect(unexpected.map(formatResult).join("\n\n"), "fix the SQL, or allowlist a verified false positive").toBe("");
    expect(staleAllowlist.map((a) => `${a.file}: ${a.sqlIncludes}`), "remove stale allowlist entries").toEqual([]);
  });

  it("has no new statement with dynamic identifiers that the checker cannot verify", () => {
    const { unexpected, staleAllowlist } = applyAllowlist(report.unchecked, KNOWN_UNCHECKED);
    expect(unexpected.map(formatResult).join("\n\n"), "make the SQL static, or review it and add it to KNOWN_UNCHECKED").toBe("");
    expect(staleAllowlist.map((a) => `${a.file}: ${a.sqlIncludes}`)).toEqual([]);
  });

  it("legacy table rebuilds in applyDataPlaneSchema keep every column of the current table", async () => {
    // A `<table>_v2` rebuild that omits a column drops it (and its data) from upgraded databases,
    // and every query that reads it starts failing there although fresh databases are fine.
    const fresh = await makeSchemaDb(applyDataPlaneSchema);
    const src = fs.readFileSync(path.join(ROOT, "packages/db/src/schema.ts"), "utf8");
    const missing: string[] = [];
    let n = 0;
    for (const m of src.matchAll(/CREATE TABLE IF NOT EXISTS (\w+)_v2 \(([\s\S]*?)\n\s*\)`/g)) {
      const table = m[1]!;
      const scratch = new DatabaseSync(":memory:");
      scratch.exec(`CREATE TABLE ${table}_v2 (${m[2]!.replace(/REFERENCES \w+\(\w+\)( ON DELETE (CASCADE|SET NULL))?/g, "")})`);
      const v2 = new Set((scratch.prepare(`PRAGMA table_info(${table}_v2)`).all() as Array<{ name: string }>).map((r) => r.name));
      for (const { name } of fresh.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>) {
        if (!v2.has(name)) missing.push(`${table}.${name}`);
      }
      n++;
    }
    expect(n).toBeGreaterThan(5);
    expect(missing).toEqual([]);
  });

  it("the checker catches the bug classes it exists for", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sql-check-"));
    const file = path.join(dir, "fixture.ts");
    fs.writeFileSync(
      file,
      `
      declare const env: any;
      export async function f(db: any, id: string) {
        await env.DB.prepare("SELECT a.country_code FROM affiliates a WHERE a.id = ?").bind(id).first().catch(() => null);
        for (const [tbl, pk] of [["affiliates", "id"], ["payout_requests", "env_mode"]] as Array<[string, string]>) {
          await db.prepare(\`SELECT \${pk} FROM \${tbl} WHERE org_id = ?\`).first();
        }
        const all = (sql: string, ...b: unknown[]) => db.prepare(sql).bind(...b).all();
        await all("SELECT amount_minor FROM payout_requests WHERE id = ?", id);
        const envClause = id ? " AND env_mode = ?" : "";
        await db.prepare(\`SELECT id FROM affiliates WHERE org_id = ?\${envClause}\`).first();
      }`,
    );
    try {
      const rep = checkSqlAgainstSchema({
        root: dir,
        files: [file],
        databases: [{ name: "data", db: await makeSchemaDb(applyDataPlaneSchema) }],
        classifyReceiver: () => ["data"],
      });
      expect(rep.failed.map((r) => r.error).sort()).toEqual([
        "no such column: a.country_code",
        "no such column: amount_minor",
        "no such column: env_mode", // the payout_requests element of the loop
      ]);
      expect(rep.ok.length).toBe(1); // both branches of the conditional clause compile
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
