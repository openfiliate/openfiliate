/** Who sees what, and what a workspace or a new partner can't use the platform for. */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema, applyIndexStatements, importOrgDataBundle } from "../packages/db/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { containsLink } from "../packages/api-engine/src/partner-application.js";
import { boot, gate, json, memD1, SECRET, type J } from "./helpers/overlap-engine.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  gate.fail = null;
});

const service = (e: J) => new OpenFiliateService(e.env, { email: { send: async () => ({ delivered: true, messageId: "m" }) } } as never);

async function team(e: J, id: string, role: string) {
  e.insert("admin_users", { id, org_id: "org_default", email: `${id}@brand.co`, password_hash: "h", full_name: id, role, session_version: 1, created_at: Date.now() });
  const now = Date.now();
  return json(await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 } as never, SECRET));
}

describe("what a session may read", () => {
  it("shows a preview or a brand-app session that a tax form exists, never what is in it", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const aff = await e.partner(prg, "jane");
    const own = await e.portal(aff, prg);
    const form = { legalName: "Jane Q Doe", countryCode: "US", taxFormType: "W9", fullTin: "123456789", birthDate: "1990-01-02", addressLine: "1 Main St", electronicSignature: "Jane Q Doe" };
    expect((await e.call("/portal/api/tax-profile", { method: "PUT", headers: own, body: form })).status).toBe(200);
    const session = async (extra: J) =>
      json(await signPayloadToken({ sub: aff, orgId: "org_default", programId: prg, iat: Date.now(), scope: "portal_session", exp: Date.now() + 3_600_000, ...extra } as never, SECRET));
    for (const headers of [await session({ impersonatedBy: "adm_s2" }), await session({ mintedBy: "api_key:k" })]) {
      for (const path of ["/portal/api/tax-profile", "/portal/api/me", "/portal/api/account/export"]) {
        const r = await e.call(path, { headers });
        expect(r.status, path).toBe(200);
        const text = JSON.stringify(r.json);
        for (const secret of ["Jane Q Doe", "6789", "1990-01-02", "1 Main St"]) expect(text, `${path} ${secret}`).not.toContain(secret);
        const tax = path.endsWith("tax-profile") ? r.json.data : r.json.taxProfile;
        expect(tax).toMatchObject({ status: "verified", tax_form_type: "W9", identity_hidden: true });
      }
    }
    expect((await e.call("/portal/api/tax-profile", { headers: own })).json.data.legal_name).toBe("Jane Q Doe");
    // The brand's app can't replace the form the partner signed.
    const replaced = await e.call("/portal/api/tax-profile", { method: "PUT", headers: await session({ mintedBy: "api_key:k" }), body: { ...form, legalName: "Someone Else" } });
    expect(replaced.status).toBe(403);
    expect(e.rows("SELECT legal_name n FROM affiliate_tax_profiles")).toEqual([{ n: "Jane Q Doe" }]);
  });

  it("refuses a made-up report name and keeps balances with the ledger permission", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    for (const path of ["/v1/analytics/reports/anything", "/v1/analytics/reports/anything/export.csv", "/v1/analytics/reports/__proto__"]) {
      expect((await e.call(path, { headers: e.owner })).status, path).toBe(404);
    }
    expect((await e.call("/v1/analytics/reports/partners", { headers: e.owner })).status).toBe(200);
    expect((await e.call(`/v1/analytics/overview?programId=${prg}`, { headers: e.owner })).json.balances).toBeTruthy();
    const limited = await e.call(`/v1/analytics/overview?programId=${prg}`, { headers: await team(e, "adm_dev", "developer") });
    expect(limited.status).toBe(200);
    expect(limited.json.balances).toBeNull();
  });

  it("keeps workspace-wide lists of live people from a test key", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const test = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "t", envMode: "test" })}` };
    for (const path of ["/v1/emails", "/v1/audit-logs", "/v1/workflows/runs", "/v1/team", `/v1/programs/${prg}/invitations`]) {
      expect((await e.call(path, { headers: test })).status, path).toBe(403);
      expect((await e.call(path, { headers: e.owner })).status, path).toBe(200);
    }
  });

  it("never returns the encrypted identify secret or a partner's payout key", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const aff = await e.partner(prg, "jane");
    await e.call(`/v1/programs/${prg}/guardrails`, { method: "PUT", headers: e.owner, body: { blockedReferrers: ["x.example"] } });
    e.sq.prepare("UPDATE program_guardrails SET identify_secret_enc = 'v2.cipher'").run();
    e.sq.prepare("UPDATE affiliates SET payout_dest_key = 'keyed-hash'").run();
    const got = await e.call(`/v1/programs/${prg}/guardrails`, { headers: e.owner });
    const put = await e.call(`/v1/programs/${prg}/guardrails`, { method: "PUT", headers: e.owner, body: { blockedReferrers: [] } });
    for (const r of [got, put]) {
      expect(JSON.stringify(r.json)).not.toContain("v2.cipher");
      expect(JSON.stringify(r.json)).toContain('"has_identify_secret":true');
    }
    expect(JSON.stringify((await e.call(`/v1/affiliates/${aff}`, { headers: e.owner })).json)).not.toContain("keyed-hash");
    expect(JSON.stringify((await e.call("/portal/api/me", { headers: await e.portal(aff, prg) })).json)).not.toMatch(/keyed-hash|shopify_|stripe_sync/);
  });

  it("shows a viewer who did what in the audit log, without details of money they may not read", async () => {
    const e = await boot();
    const base = { org_id: "org_default", actor_type: "merchant_user", actor_id: "adm_s2", target_type: "x", target_id: "t", diff_json: '{"secret":"detail"}', ip_address: "198.51.100.9", created_at: Date.now() };
    e.insert("audit_logs", { ...base, id: "a1", action: "payout_batch.created" });
    e.insert("audit_logs", { ...base, id: "a2", action: "program.updated" });
    const read = async (headers: J) => Object.fromEntries((await e.call("/v1/audit-logs", { headers })).json.data.map((r: J) => [r.id, r.diff_json]));
    expect(await read(e.owner)).toMatchObject({ a1: base.diff_json, a2: base.diff_json });
    // Developers can't read the ledger.
    expect(await read(await team(e, "adm_dev", "developer"))).toMatchObject({ a1: null, a2: base.diff_json });
  });
});

describe("what a workspace or partner can't do", () => {
  it("sends no links to strangers: not in invitations, nor in announcements to unconfirmed addresses", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const [known, stranger] = [await e.partner(prg, "known"), await e.partner(prg, "stranger")];
    e.sq.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").run(Date.now(), known);
    e.sq.prepare("UPDATE affiliates SET email_verified_at = NULL WHERE id = ?").run(stranger);
    e.sq.prepare("DELETE FROM email_deliveries").run();
    const invite = (body: J) => e.call(`/v1/programs/${prg}/invitations`, { headers: e.owner, body: { email: "new@people.io", ...body } });
    for (const personalMessage of ["Pay at https://evil.example/x", "see www.evil.example", "go to evil-bank.com now", "evil.museum/login"]) {
      expect((await invite({ personalMessage })).status, personalMessage).toBe(400);
    }
    expect((await invite({ displayName: "Click evil.com" })).status).toBe(400);
    const sent = await invite({ personalMessage: "Hi Jo, loved your video. Questions? mail me at kim@brand.co. Kim" });
    expect(sent.status).toBe(201);
    expect(sent.json).toHaveProperty("emailSent");
    const ann = await e.call("/v1/announcements", { headers: e.owner, body: { programId: prg, title: "Unpaid invoice #2291", bodyMarkdown: "Pay at https://evil.example", sendEmailCopy: true } });
    expect(ann.status).toBe(201);
    const mail = Object.fromEntries(e.rows("SELECT to_email t, subject || ' ' || text_body x FROM email_deliveries WHERE template = 'partner.announcement'").map((r) => [r.t, r.x]));
    expect(mail["known@mail-known.io"]).toContain("https://evil.example");
    expect(mail["stranger@mail-stranger.io"]).toContain("posted an announcement");
    expect(mail["stranger@mail-stranger.io"]).not.toMatch(/evil|invoice/i);
  });

  it("tells ordinary text from links", () => {
    for (const ok of ["See you at 5.30pm", "Great work, e.g. your last video", "Write to kim@brand.co", "v2.0 is out.Thanks"]) expect(containsLink(ok), ok).toBe(false);
    for (const bad of ["http://a.b", "HTTPS://A.B", "www.a.b", "a.com", "пример.com", "x.zip/a"]) expect(containsLink(bad), bad).toBe(true);
  });

  it("doesn't hand an imported partner's tracking id or an erased partner's handle to someone else", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const jane = await e.partner(prg, "jane");
    e.sq.prepare("UPDATE affiliates SET external_legacy_id = '48213-9F3c1e' WHERE id = ?").run(jane);
    const create = (referralHandle: string) => e.call("/v1/affiliates", { headers: e.owner, body: { programId: prg, email: `${referralHandle}@new.io`, displayName: "New", referralHandle, autoApprove: true } });
    expect((await create("48213-9f3c1e")).status).toBe(409);
    const joined = await e.call("/portal/api/join", { body: { programId: prg, email: "evil@new.io", password: "long-enough-pw-1", displayName: "Evil", referralHandle: "48213-9f3c1e", acceptedTerms: true } });
    expect(joined.status, JSON.stringify(joined.json)).toBeLessThan(300);
    expect(e.rows("SELECT referral_handle h FROM affiliates WHERE email = 'evil@new.io'")[0].h).not.toBe("48213-9f3c1e");
    const erased = await e.partner(prg, "miablogs");
    await e.call(`/v1/affiliates/${erased}/gdpr-erase`, { headers: e.owner, body: {} });
    expect((await create("miablogs")).status).toBe(409);
    expect((await create("someoneelse")).status).toBe(201);
  });

  it("reports a failed erasure step instead of calling the partner erased", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const jane = await e.partner(prg, "jane");
    gate.fail = (sql) => /DELETE FROM partner_messages/.test(sql);
    expect((await e.call(`/v1/affiliates/${jane}/gdpr-erase`, { headers: e.owner, body: {} })).status).toBeGreaterThanOrEqual(500);
    gate.fail = null;
    expect((await e.call(`/v1/affiliates/${jane}/gdpr-erase`, { headers: e.owner, body: {} })).status).toBe(200);
    expect(e.rows("SELECT display_name n FROM affiliates")[0].n).toBe("[Redacted Partner]");
  });

  it("keeps the brand's sale codes from partners and pays no commission on them", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const jane = await e.partner(prg, "jane");
    const put = (housePromoCodes: unknown) => e.call(`/v1/programs/${prg}/guardrails`, { method: "PUT", headers: e.owner, body: { housePromoCodes } });
    expect((await put(["ok", 5])).status).toBe(400);
    expect((await put(["summer25", "SUMMER25"])).json.data.non_commissionable_promos_json).toBe('["SUMMER25"]');
    const claim = (code: string) => e.portal(jane, prg).then((headers) => e.call("/portal/api/claim-coupon", { headers, body: { code } }));
    expect((await claim("SUMMER25")).status).toBe(409);
    expect((await claim("JANEFAN")).status).toBe(201);
  });

  it("sends a banned partner's link to the brand's own page", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const jane = await e.partner(prg, "jane");
    e.sq.prepare("UPDATE referral_links SET destination_url = 'https://phish.example/login' WHERE affiliate_id = ?").run(jane);
    e.sq.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = ?").run(jane);
    const r = await e.call("/r/jane");
    expect(r.headers.get("location")).toMatch(/^https:\/\/shop\.brand\.co/);
  });
});

describe("partners paid to the same account", () => {
  it("are found however many partners joined since, and the key follows every change", async () => {
    const e = await boot();
    const prg = await e.mkProgram("Shop");
    const now = Date.now();
    const s = service(e);
    const { encryptField } = await import("../packages/core/src/index.js");
    const enc = (v: string) => encryptField(v, SECRET, { orgId: "org_default", purpose: "affiliates.payout_details_encrypted" });
    const add = async (id: string, dest: string, at: number) =>
      e.insert("affiliates", { id, org_id: "org_default", program_id: prg, env_mode: "live", referral_handle: id, email: `${id}@m.io`, normalized_email: `${id}@m.io`, display_name: id, status: "active", payout_method_type: "paypal", payout_details_encrypted: await enc(dest), created_at: at });
    await add("aff_a", "Shared@pay.example", now - 1_000_000);
    await add("aff_b", "shared@pay.example", now - 900_000);
    for (let i = 0; i < 70; i++) await add(`aff_n${i}`, `n${i}@pay.example`, now - i);
    while ((await s.indexPayoutDestinations(e.db, { limit: 40 })).indexed) await Promise.resolve();
    const keyOf = (id: string) => e.rows("SELECT payout_dest_key k FROM affiliates WHERE id = ?", id)[0].k;
    expect(keyOf("aff_a")).toMatch(/^[0-9a-f]{64}$/);
    expect(keyOf("aff_a")).toBe(keyOf("aff_b"));
    e.insert("attributed_clicks", { id: "clk_a", org_id: "org_default", program_id: prg, env_mode: "live", affiliate_id: "aff_a", clicked_at: now - 600_000, expires_at: now + 86_400_000 });
    const secret = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "s" })}` };
    const sale = (id: string) =>
      e.call("/v1/conversions", { headers: secret, body: { programId: prg, externalOrderId: id, customerExternalId: `c_${id}`, clickId: "clk_a", amountMinor: 10_000, currency: "USD", eventKind: "initial" } });
    await sale("o1");
    expect(e.rows("SELECT rule_code r FROM fraud_flags").map((r) => r.r).join()).toMatch(/payout/);
    // New details clear the key by themselves, whichever code writes them.
    e.sq.prepare("UPDATE affiliates SET payout_details_encrypted = ? WHERE id = 'aff_b'").run(await enc("other@pay.example"));
    expect(keyOf("aff_b")).toBeNull();
    await sale("o2");
    expect(e.rows("SELECT f.rule_code r FROM fraud_flags f JOIN conversions c ON c.id = f.conversion_id WHERE c.external_order_id = 'o2'")).toEqual([]);
  });
});

describe("database upkeep", () => {
  it("doesn't record an upgrade that a lost connection interrupted, and finishes it next time", async () => {
    const m = memD1(false);
    gate.fail = (sql) => /ADD COLUMN payout_dest_key/.test(sql);
    await applyDataPlaneSchema(m.db);
    expect(m.rows("SELECT name FROM sqlite_master WHERE name = 'data_plane_schema_meta'")).toEqual([]);
    gate.fail = null;
    // A new process: the same database behind a new binding.
    await applyDataPlaneSchema({ ...(m.db as object) } as D1Database);
    expect(m.rows("SELECT name FROM pragma_table_info('affiliates') WHERE name = 'payout_dest_key'")).toHaveLength(1);
    expect(m.rows("SELECT key FROM data_plane_schema_meta")).toEqual([{ key: "fingerprint" }]);
  });

  it("keeps the old index when its replacement can't be created", async () => {
    const m = memD1(false);
    m.sq.exec("CREATE TABLE t (a, b); CREATE INDEX idx_old ON t(a)");
    gate.fail = (sql) => /idx_new/.test(sql);
    await applyIndexStatements(m.db, ["CREATE INDEX IF NOT EXISTS idx_new ON t(a, b)", "DROP INDEX IF EXISTS idx_old"]);
    expect(m.rows("SELECT name FROM sqlite_master WHERE type = 'index'")).toEqual([{ name: "idx_old" }]);
  });

  it("deletes the clicks of a deleted program, and checks imported emails again", async () => {
    const m = memD1(false);
    await applyDataPlaneSchema(m.db);
    m.sq.exec("PRAGMA foreign_keys = OFF");
    const now = Date.now();
    m.insert("programs", { id: "prg_live", org_id: "o", name: "P", slug: "p", created_at: now, updated_at: now });
    for (const p of ["prg_live", "prg_gone", "prg_gone2"]) m.insert("attributed_clicks", { id: `c_${p}`, org_id: "o", program_id: p, env_mode: "live", affiliate_id: "a", clicked_at: now, expires_at: now });
    expect(await new OpenFiliateService({ DB: m.db, SIGNING_SECRET: SECRET } as never, {} as never).pruneOldClicks(m.db, now)).toEqual({ deleted: 2 });
    expect(m.rows("SELECT id FROM attributed_clicks")).toEqual([{ id: "c_prg_live" }]);
    m.sq.prepare("INSERT INTO maintenance_cursors (name, value, updated_at) VALUES ('email_bodies_withheld', '900', 1)").run();
    await importOrgDataBundle(m.db, "o", { email_deliveries: [{ id: "e1", template: "partner.magic_link", to_email: "a@b.c", from_name: "x", subject: "s", html_body: "h", text_body: "t", created_at: now }] });
    expect(m.rows("SELECT * FROM maintenance_cursors WHERE name = 'email_bodies_withheld'")).toEqual([]);
  });
});
