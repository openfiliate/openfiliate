/**
 * The database upgrade runs once per release (not once per Worker bundle), and the queries rewritten to read
 * only the rows they need still return what the originals did.
 */
import fs from "node:fs";
import path from "node:path";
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

import { signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { DATA_PLANE_RETIRED_INDEXES, DATA_PLANE_SCHEMA_REVISION } from "../packages/db/src/schema.js";
import { applyDataPlaneSchema, DATA_PLANE_LOOKUP_INDEXES, schemaIsCurrent, schemaVersion } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

const DAY = 86_400_000;
type Sq = { exec: (s: string) => void; prepare: (s: string) => { run: (...a: unknown[]) => unknown; get: (...a: unknown[]) => any; all: (...a: unknown[]) => any[] } };
const memory = () => createMemoryD1() as unknown as { db: D1Database; sq: Sq };
async function database() {
  const m = memory();
  await applyDataPlaneSchema(m.db);
  return m;
}
const source = fs.readFileSync(path.resolve(__dirname, "../packages/db/src/schema.ts"), "utf8");
const indexes = (sq: Sq) => new Set(sq.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name as string));
const nameOf = (sql: string) => /INDEX IF NOT EXISTS (\w+)/.exec(sql)![1]!;

describe("schema version", () => {
  it("does not depend on how a bundler renames variables", () => {
    const code = source.slice(source.indexOf("export function schemaVersion")).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/\.toString\(\)\}/);
    expect(schemaVersion("2026-01-01.1", ["CREATE TABLE a (b)"])).toBe(schemaVersion("2026-01-01.1", ["CREATE TABLE a (b)"]));
    expect(schemaVersion("2026-01-01.1", ["CREATE TABLE a (b)"])).not.toBe(schemaVersion("2026-01-01.1", ["CREATE TABLE a (c)"]));
  });

  it("skips the upgrade for the same or a newer version, and runs it for older, changed or legacy ones", () => {
    const mine = "2026-12-29.2:abc";
    expect(schemaIsCurrent(mine, mine)).toBe(true);
    expect(schemaIsCurrent("2026-12-29.10:fff", mine)).toBe(true);
    expect(schemaIsCurrent("2027-01-02.1:fff", mine)).toBe(true);
    for (const v of ["2026-12-29.2:other", "2026-12-29.1:abc", "2026-12-28.9:abc", "8f3a11c09d2e4b77", "", null, undefined]) expect(schemaIsCurrent(v, mine), String(v)).toBe(false);
  });

  it("the revision was bumped with the upgrade code", () => {
    // Changed applyDataPlaneSchema? Raise DATA_PLANE_SCHEMA_REVISION (deployed databases skip the upgrade
    // otherwise), then record the new pair here.
    const upgrade = source.slice(source.indexOf("export async function applyDataPlaneSchema"));
    expect(schemaVersion(DATA_PLANE_SCHEMA_REVISION, [upgrade])).toBe("2026-12-30.1:3ec2e3b591715642");
  });

  it("an older Worker leaves a newer database alone; a database from before is upgraded and loses the replaced indexes", async () => {
    const { db, sq } = await database();
    const all = indexes(sq);
    for (const sql of DATA_PLANE_LOOKUP_INDEXES) expect(all.has(nameOf(sql)), nameOf(sql)).toBe(true);
    for (const name of DATA_PLANE_RETIRED_INDEXES) expect(all.has(name), name).toBe(false);

    const again = (value: string) => {
      sq.prepare("UPDATE data_plane_schema_meta SET value = ? WHERE key = 'fingerprint'").run(value);
      sq.exec("DROP INDEX idx_customers_external; CREATE INDEX idx_clicks_clicked_at ON attributed_clicks(clicked_at)");
      // A new isolate: the same database behind a binding this process hasn't seen.
      return applyDataPlaneSchema({ ...(db as object) } as D1Database);
    };
    await again("2999-01-01.1:abc");
    expect(indexes(sq).has("idx_customers_external")).toBe(false);
    sq.exec("DROP INDEX idx_clicks_clicked_at; CREATE INDEX idx_customers_external ON customers(external_id, org_id, program_id)");
    await again("8f3a11c09d2e4b77");
    expect(indexes(sq).has("idx_customers_external")).toBe(true);
    expect(indexes(sq).has("idx_clicks_clicked_at")).toBe(false);
    expect(sq.prepare("SELECT value FROM data_plane_schema_meta WHERE key = 'fingerprint'").get().value).toMatch(new RegExp(`^${DATA_PLANE_SCHEMA_REVISION}:`));
  });

  it("the migration files create the same indexes as the code", () => {
    const dir = path.resolve(__dirname, "../packages/db/migrations");
    // 0035 lists every lookup index that existed then; later files add their own.
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql") && f >= "0035");
    const lines = files.flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("\n")).filter((l) => /^(CREATE (UNIQUE )?INDEX|DROP INDEX)/.test(l));
    expect(lines.sort()).toEqual([...DATA_PLANE_LOOKUP_INDEXES.map((s) => `${s};`), ...DATA_PLANE_RETIRED_INDEXES.map((n) => `DROP INDEX IF EXISTS ${n};`)].sort());
  });
});

const seedProgram = (sq: Sq) => {
  sq.exec("INSERT INTO programs (id, org_id, slug, name, primary_landing_url, created_at, updated_at) VALUES ('prg_a','org_default','a','A','https://a.io',0,0)");
  for (const [id, handle, status] of [["aff_a", "Amy", "active"], ["aff_b", "bo", "active"], ["aff_c", "cy", "active"]])
    sq.prepare("INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES (?, 'org_default', 'prg_a', ?, ?, ?, ?, ?, 0)").run(id, handle, `${handle}@x.io`, `${handle}@x.io`, handle, status);
};
const addSale = (sq: Sq, id: string, aff: string | null, createdAt: number, extra: { status?: string; kind?: string; net?: number; refunded?: number } = {}) =>
  sq
    .prepare(
      "INSERT INTO conversions (id, org_id, program_id, env_mode, external_event_id, external_order_id, customer_id, affiliate_id, channel, event_kind, original_currency, original_gross_minor, base_currency, gross_amount_minor, net_basis_amount_minor, refunded_amount_minor, status, matures_at, created_at) VALUES (?, 'org_default', 'prg_a', 'live', ?, ?, 'cus_x', ?, 'web', ?, 'USD', 100, 'USD', 100, ?, ?, ?, 0, ?)",
    )
    .run(id, id, id, aff, extra.kind ?? "initial", extra.net ?? 100, extra.refunded ?? 0, extra.status ?? "approved", createdAt);
const addCustomer = (sq: Sq, id: string, cols: Record<string, unknown> = {}, org = "org_default") => {
  const row: Record<string, unknown> = { id, org_id: org, program_id: "prg_a", env_mode: "live", external_id: `ext_${id}`, affiliate_id: "aff_a", attribution_method: "link_click", subscription_status: "active", created_at: 0, updated_at: 0, ...cols };
  sq.prepare(`INSERT INTO customers (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
};
const addCommission = (sq: Sq, id: string, conv: string, aff: string, tier: number, createdAt: number) =>
  sq
    .prepare("INSERT INTO commissions (id, org_id, program_id, env_mode, conversion_id, affiliate_id, commission_tier, currency, amount_minor, original_amount_minor, status, ledger_tx_id, matures_at, created_at, updated_at) VALUES (?, 'org_default', 'prg_a', 'live', ?, ?, ?, 'USD', 10, 10, 'approved', ?, 0, ?, ?)")
    .run(id, conv, aff, tier, `tx_${id}`, createdAt, createdAt);

describe("rewritten queries", () => {
  it("finds an event's customer by any identifier, and an exact id beats a shared email", async () => {
    const { FIND_CUSTOMER_SQL, customerIdentityBinds } = await import("../packages/api-engine/src/service.js");
    const { sq } = await database();
    seedProgram(sq);
    addCustomer(sq, "cus_email", { normalized_email_hash: "hash1" });
    addCustomer(sq, "cus_ids", {
      stripe_customer_id: "cus_S1",
      apple_original_transaction_id: "otx1",
      apple_app_account_token: "ABCD-1",
      client_apple_token_uuid: "FFFF-2",
      google_obfuscated_account_id: "gob1",
      normalized_email_hash: "hash2",
    });
    sq.exec("INSERT INTO customer_aliases (org_id, program_id, env_mode, external_id, customer_id, created_at) VALUES ('org_default','prg_a','live','old_id','cus_ids',0)");
    const find = (ids: Parameters<typeof customerIdentityBinds>[3], scope = ["org_default", "prg_a", "live"]) =>
      sq.prepare(FIND_CUSTOMER_SQL).get(...customerIdentityBinds(scope[0]!, scope[1]!, scope[2]!, ids), scope[0]!)?.id ?? null;
    for (const ids of [
      { externalId: "ext_cus_ids" },
      { externalId: "old_id" },
      { stripeCustomerId: "cus_S1" },
      { appleOriginalTransactionId: "otx1" },
      { appleAppAccountToken: "abcd-1" },
      { appleAppAccountToken: "ffff-2" },
      { googleObfuscatedAccountIds: ["gob1"] },
      { googleObfuscatedAccountIds: [null, "gob1"] },
      { emailHash: "hash2" },
    ])
      expect(find(ids), JSON.stringify(ids)).toBe("cus_ids");
    expect(find({ externalId: "ext_cus_ids", emailHash: "hash1" })).toBe("cus_ids");
    expect(find({ externalId: "nobody", emailHash: "hash1" })).toBe("cus_email");
    expect(find({})).toBeNull();
    // Never across test mode or another workspace.
    expect(find({ stripeCustomerId: "cus_S1" }, ["org_default", "prg_a", "test"])).toBeNull();
    expect(find({ stripeCustomerId: "cus_S1" }, ["org_other", "prg_a", "live"])).toBeNull();
  });

  it("group upgrades count each sale once for its partner and for first-tier commission partners", async () => {
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { db, sq } = await database();
    seedProgram(sq);
    addCustomer(sq, "cus_x");
    sq.exec("INSERT INTO affiliate_groups (id, org_id, program_id, name, is_default, auto_upgrade_min_conversions, created_at) VALUES ('grp_vip','org_default','prg_a','VIP',0,2,0)");
    // Amy: two own sales, one of them also with her own first-tier commission (must not count twice).
    addSale(sq, "s1", "aff_a", 1);
    addCommission(sq, "c1", "s1", "aff_a", 1, 1);
    addSale(sq, "s2", "aff_a", 2);
    // Bo: one own sale and a first-tier commission on Amy's; Cy: one sale, a second-tier commission, a lead and a voided sale.
    addSale(sq, "s3", "aff_b", 3);
    addCommission(sq, "c2", "s2", "aff_b", 1, 2);
    addSale(sq, "s4", "aff_c", 4);
    addCommission(sq, "c3", "s2", "aff_c", 2, 2);
    addSale(sq, "s5", "aff_c", 5, { kind: "lead" });
    addSale(sq, "s6", "aff_c", 6, { status: "voided" });
    const service = new OpenFiliateService({ DB: db } as never, { email: { send: async () => ({ ok: true }) } } as never);
    const ups = (await service.evaluateVipTierUpgrades(db, { orgId: "org_default", envMode: "live" } as never, "prg_a")) as Array<{ affiliateId: string }>;
    expect(ups.map((u) => u.affiliateId).sort()).toEqual(["aff_a", "aff_b"]);
  });

  it("request logs: deletes only expired rows, a bounded batch from the oldest", async () => {
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { db, sq } = await database();
    const service = new OpenFiliateService({ DB: db } as never, {} as never);
    const now = Date.UTC(2026, 11, 29);
    const cols = (sq.prepare("PRAGMA table_info(api_request_logs)").all() as Array<{ name: string; type: string; notnull: number; dflt_value: unknown }>).filter((c) => c.notnull && c.dflt_value === null && !["id", "created_at"].includes(c.name));
    const add = (id: string, at: number) =>
      sq.prepare(`INSERT INTO api_request_logs (id, created_at${cols.map((c) => `, ${c.name}`).join("")}) VALUES (?, ?${", ?".repeat(cols.length)})`).run(id, at, ...cols.map((c) => (c.name === "env_mode" ? "live" : c.name === "credential_kind" ? "api_key" : c.type === "INTEGER" ? 1 : "x")));
    expect(await service.pruneApiRequestLogs(db, now)).toBe(0);
    add("old1", now - 40 * DAY);
    add("old2", now - 31 * DAY);
    add("new1", now - 5 * DAY);
    expect(await service.pruneApiRequestLogs(db, now)).toBe(2);
    expect(await service.pruneApiRequestLogs(db, now)).toBe(0);
    expect(sq.prepare("SELECT id FROM api_request_logs").all()).toEqual([{ id: "new1" }]);
  });

  it("the hourly sweep blanks one-time-link emails added since the last run, and classifies every old click once", async () => {
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { backfillClickChannels } = await import("../packages/api-engine/src/journey-store.js");
    const { db, sq } = await database();
    seedProgram(sq);
    const service = new OpenFiliateService({ DB: db } as never, {} as never);
    const now = Date.now();
    const cols = (sq.prepare("PRAGMA table_info(email_deliveries)").all() as Array<{ name: string; type: string; notnull: number; dflt_value: unknown }>).filter((c) => c.notnull && c.dflt_value === null && !["id", "template", "html_body", "text_body", "status"].includes(c.name));
    const mail = (id: string, template: string) =>
      sq
        .prepare(`INSERT INTO email_deliveries (id, template, html_body, text_body, status${cols.map((c) => `, ${c.name}`).join("")}) VALUES (?, ?, 'https://x/link', 'https://x/link', 'delivered'${", ?".repeat(cols.length)})`)
        .run(id, template, ...cols.map((c) => (c.name === "env_mode" ? "live" : c.type === "INTEGER" ? now : "x")));
    const body = (id: string) => sq.prepare("SELECT text_body AS b FROM email_deliveries WHERE id = ?").get(id).b as string;
    mail("m1", "auth.password_reset");
    mail("m2", "partner.commission_earned");
    await service.runDataRetentionSweep(db, { now });
    expect(body("m1")).not.toContain("https://");
    expect(body("m2")).toContain("https://");
    // An imported workspace brings an old one later.
    mail("m3", "partner.invitation");
    await service.runDataRetentionSweep(db, { now });
    expect(body("m3")).not.toContain("https://");

    const click = (id: string, channel: string | null, version: number | null) =>
      sq
        .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at, utm_source, utm_medium, channel, channel_rules_version) VALUES (?, 'org_default', 'prg_a', 'live', 'aff_a', ?, ?, 'google', 'cpc', ?, ?)")
        .run(id, now, now, channel, version);
    sq.exec("DELETE FROM maintenance_cursors");
    for (let i = 0; i < 5; i++) click(`k${i}`, "referral", 0);
    click("k9", null, null);
    let runs = 0;
    while ((await backfillClickChannels(db, 2)) > 0 && runs < 10) runs++;
    expect(sq.prepare("SELECT DISTINCT channel FROM attributed_clicks").all()).toEqual([{ channel: "paid_search" }]);
    // The walk is over for this rules version; a click stored without a channel is still picked up.
    for (let i = 0; i < 4; i++) await backfillClickChannels(db, 2);
    click("a_early_id", null, null);
    expect(await backfillClickChannels(db, 2)).toBe(1);
  });

  it("link lists count link clicks, the script's clicks on the handle link only, and archived clicks", async () => {
    const selfHost = await import("../apps/self-host/src/index.ts");
    const { db, sq } = await database();
    seedProgram(sq);
    const now = Date.now();
    const secret = "d1_efficiency_secret_32_bytes_min!!!";
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_1', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)").run(now);
    sq.exec("INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, archived_clicks, created_at) VALUES ('lnk_handle','org_default','prg_a','aff_a','amy','https://a.io',5,1), ('lnk_other','org_default','prg_a','aff_a','promo','https://a.io',0,2)");
    const click = (id: string, link: string | null, env = "live") =>
      sq.prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, link_id, clicked_at, expires_at) VALUES (?, 'org_default', 'prg_a', ?, 'aff_a', ?, ?, ?)").run(id, env, link, now, now);
    click("k1", "lnk_handle");
    click("k2", null);
    click("k3", null);
    click("k4", "lnk_other");
    click("k5", null, "test");
    const wrap = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
    const env = { DB: db, LEDGER_DO: wrap({}), COUPON_DO: wrap(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)), LIVE_DO: wrap({ broadcastEvent: async () => {} }), SIGNING_SECRET: secret };
    const jwt = await signPayloadToken({ sub: "adm_1", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 }, secret);
    const get = async (p: string) =>
      (await (
        await selfHost.default.fetch(new Request(`https://aff.acme.io${p}`, { headers: { Authorization: `Bearer ${jwt}` } }), env as never, { waitUntil: () => {}, passThroughOnException: () => {} } as never)
      ).json()) as any;
    const list = (await get("/v1/links")).data as Array<{ id: string; clicks_count: number }>;
    expect(Object.fromEntries(list.map((l) => [l.id, l.clicks_count]))).toEqual({ lnk_handle: 8, lnk_other: 1 });
    expect((await get("/v1/links/lnk_handle")).data.clicks_count).toBe(8);
    expect((await get("/v1/links/lnk_other")).data.clicks_count).toBe(1);
  });
});
