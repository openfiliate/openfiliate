/**
 * Typed text in a search: any length and every character as typed. D1 refuses a LIKE pattern over 50 bytes, which
 * made long searches answer 500, and `%` or `_` in a pattern match anything.
 */
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { searchText, sqlContains, sqlStartsWith } from "../packages/core/src/index.js";
import { findUnsafeSqlText, findUnsafeSqlTextIn } from "../scripts/sql-text-guard.js";
import { twoBrands } from "./helpers/two-brands.js";

const LONG = `someone.with.a.very.long.address.${"x".repeat(40)}@partners.example.org`;
const HOSTILE = ["' OR 1=1 --", "x') OR ('1'='1", "%", "_", "\\", '"; DROP TABLE affiliates; --', "é".repeat(60)];
let w: Awaited<ReturnType<typeof twoBrands>>;

beforeAll(async () => {
  w = await twoBrands();
  await w.partner(w.alpha, "long_mail", LONG);
  w.sq.prepare("INSERT INTO audit_logs (id, org_id, actor_type, actor_id, action, target_type, target_id, diff_json, created_at) VALUES ('aud_x', 'org_default', 'merchant_user', 'u', 'api_key.test_made', 'api_key', 'k', '{}', 1)").run();
});

describe("searching with typed text", () => {
  it("tests run with the limits of D1", () => {
    const db = new DatabaseSync(":memory:");
    expect(() => db.prepare("SELECT 1 WHERE ? LIKE ?").all("a", "a".repeat(51))).toThrow(/too complex/);
    expect(() => db.prepare(`SELECT ${Array(101).fill("?").join(",")}`)).toThrow(/too many/i);
  });

  it("finds a partner by an address longer than 50 characters", async () => {
    const r = await w.call("GET", `/v1/search?q=${encodeURIComponent(LONG.toUpperCase())}`);
    expect(r.status).toBe(200);
    expect(r.json.partners.map((p: { handle: string }) => p.handle)).toEqual(["long_mail"]);
  });

  it("answers 200 and finds nothing for long or hostile text, in every list", async () => {
    for (const q of [...HOSTILE, LONG])
      for (const list of ["commissions", "conversions", "customers"]) {
        const r = await w.call("GET", `/v1/${list}?q=${encodeURIComponent(q)}`);
        expect([list, q, r.status, r.json.data]).toEqual([list, q, 200, []]);
      }
    expect((await w.call("GET", "/v1/search?q=%25%25")).json.partners).toEqual([]);
  });

  it("filters the audit log by an action with an underscore", async () => {
    const r = await w.call("GET", "/v1/audit-logs?action=api_key.");
    expect(r.json.data.map((a: { action: string }) => a.action)).toContain("api_key.test_made");
    expect((await w.call("GET", "/v1/audit-logs?action=apiXkey.")).json.data).toEqual([]);
  });

  it("ignores the case of A-Z only, like the database", () => {
    const db = new DatabaseSync(":memory:");
    const hit = (sql: string, value: string, q: string) => (db.prepare(`SELECT ${sql} AS hit`).get(value, searchText(q)) as { hit: number }).hit;
    expect(hit(sqlContains("?"), "Élodie Martin", "ÉLODIE mar")).toBe(1);
    expect(hit(sqlStartsWith("?"), "ORD_7", "ord_")).toBe(1);
    expect(hit(sqlStartsWith("?"), "my ORD_7", "ord_")).toBe(0);
  });

  it("no SQL text in the sources is built from a value", () => {
    expect(findUnsafeSqlTextIn(path.resolve(__dirname, ".."))).toEqual([]);
  });

  it("the check notices values in SQL text", () => {
    const bad = [
      "db.prepare(`SELECT * FROM users WHERE email = '${email}'`)",
      "db.prepare(`SELECT * FROM users WHERE id = ${body.id}`)",
      'db.prepare(`SELECT * FROM users WHERE org_id = ? ORDER BY ${c.req.query("sort")}`)',
      'db.prepare("SELECT * FROM users WHERE name LIKE ?")',
    ];
    for (const source of bad) expect(findUnsafeSqlText(source), source).toHaveLength(1);
    expect(findUnsafeSqlText('db.prepare(`SELECT * FROM users WHERE id IN (${ids.map(() => "?").join(", ")})`)')).toEqual([]);
  });
});

describe("the hourly cleanup", () => {
  it("removes more expired one-time codes than D1 takes values in one statement", async () => {
    const aff = await w.partner(w.alpha, "many_codes", "many@p.example.org");
    const add = w.sq.prepare(
      "INSERT INTO coupons (id, org_id, program_id, affiliate_id, env_mode, code, status, is_safelink, redeemed_count, expires_at, created_at, updated_at) VALUES (?, 'org_default', ?, ?, 'live', ?, 'active', 1, 0, 1, 1, 1)",
    );
    for (let i = 0; i < 150; i++) add.run(`cpn_old_${i}`, w.alpha, aff, `OLD${i}`);
    const self = await import("../apps/self-host/src/index.js");
    const jobs: Promise<unknown>[] = [];
    await self.default.scheduled({} as never, w.env as never, { waitUntil: (p: Promise<unknown>) => jobs.push(p) } as never);
    await Promise.all(jobs);
    expect((w.sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE id LIKE 'cpn_old_%'").get() as { n: number }).n).toBe(0);
  });
});
