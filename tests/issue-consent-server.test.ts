/**
 * Where a buyer or visitor is comes from them, never from the server that calls the API; a promo code answer says
 * when the visitor's region needs consent; and one click can be erased on request, with every copy of it.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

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

import { buildOpenFiliateOpenApiSpec, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

let sq: any;
let call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: J }>;
let pid = "";
let pid2 = "";
const H: Record<string, Record<string, string>> = {};

beforeAll(async () => {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const d1 = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  sq = d1.sq;
  await applyDataPlaneSchema(d1.db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const secret = "issue_consent_server_secret_32_bytes!!";
  const env = {
    DB: d1.db,
    LEDGER_DO: wrapDo({
      postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
      flushOutboxToD1: async () => 1,
      getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    }),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_ic', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)").run(now);
  const jwt = await signPayloadToken({ sub: "adm_ic", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const auth = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
  H.owner = auth(jwt);
  call = async (method, path, body, headers = H.owner) => {
    const r = await selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), env as never, ctx);
    return { status: r.status, json: ((await r.json().catch(() => null)) ?? {}) as J };
  };
  const key = async (body: J) => auth(JSON.stringify((await call("POST", "/v1/api-keys", { label: "k", ...body })).json).match(/of_(?:sk|pk)_[A-Za-z0-9_]+/)![0]);
  const p1 = await call("POST", "/v1/programs", { name: "One", primaryLandingUrl: "https://one.io", defaultRateBps: 1000 });
  pid = p1.json.data.id;
  H.pk = auth(JSON.stringify(p1.json.keys).match(/of_pk_[A-Za-z0-9_]+/)![0]);
  pid2 = (await call("POST", "/v1/programs", { name: "Two", primaryLandingUrl: "https://two.io" })).json.data.id;
  H.sk = await key({ keyType: "secret", envMode: "live", programId: pid });
  H.sk2 = await key({ keyType: "secret", envMode: "live", programId: pid2 });
  H.skTest = await key({ keyType: "secret", envMode: "test", programId: pid });
  const aff = await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.io", displayName: "Amy", referralHandle: "amy" });
  await call("POST", "/v1/coupons", { programId: pid, affiliateId: aff.json.data.id, code: "AMY20" });
}, 60_000);

const click = (id: string) => sq.prepare("SELECT * FROM attributed_clicks WHERE id = ?").get(id) as J;
let n = 0;
const sell = async (extra: J, headers: Record<string, string>) => {
  n += 1;
  // A sale seconds after its click is held as suspicious: these clicks are an hour old.
  if (extra.clickId) sq.prepare("UPDATE attributed_clicks SET clicked_at = clicked_at - 3600000 WHERE id = ?").run(extra.clickId);
  const r = await call("POST", "/v1/conversions", { programId: pid, customerExternalId: `buyer_${n}`, externalOrderId: `order_${n}`, amountMinor: 10_000, currency: "USD", ...extra }, headers);
  expect(r.status, JSON.stringify(r.json)).toBe(201);
  return r.json;
};
const commission = (orderId: string) =>
  (sq.prepare("SELECT SUM(m.amount_minor) AS m FROM commissions m JOIN conversions v ON v.id = m.conversion_id WHERE v.external_order_id = ?").get(orderId) as { m: number }).m;

describe("the country of a sale or click sent by a server", () => {
  it("a click sent with a secret key stores visitorCountry, never the server's country", async () => {
    const at = { handle: "amy", landingUrl: "https://one.io/a" };
    const stated = await call("POST", "/v1/sdk/clicks", { ...at, visitorCountry: "fr" }, { ...H.sk, "cf-ipcountry": "US" });
    expect(click(stated.json.clickId).country_code).toBe("FR");
    expect(stated.json.consentRequired).toBe(true);
    const silent = await call("POST", "/v1/sdk/clicks", { ...at, landingUrl: "https://one.io/b" }, { ...H.sk, "cf-ipcountry": "US" });
    expect(click(silent.json.clickId).country_code).toBeNull();
    const nonsense = await call("POST", "/v1/sdk/clicks", { ...at, landingUrl: "https://one.io/c", visitorCountry: "France" }, { ...H.sk, "cf-ipcountry": "US" });
    expect(click(nonsense.json.clickId).country_code).toBeNull();
  });

  it("a browser's own click keeps its country, and can't claim another one", async () => {
    const r = await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://one.io/d", visitorCountry: "US" }, { ...H.pk, "cf-ipcountry": "DE" });
    expect(click(r.json.clickId).country_code).toBe("DE");
    expect(r.json.consentRequired).toBe(true);
  });

  it("a sale takes the country from the body, else from its click, else has none", async () => {
    const rule = await call("POST", `/v1/programs/${pid}/commission-rules`, { scopeType: "program_default", countryCodes: ["US"], calcType: "percentage", initialRateBps: 5000 });
    expect(rule.status, JSON.stringify(rule.json)).toBeLessThan(300);
    const from = { ...H.sk, "cf-ipcountry": "US" };
    const de = (await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://one.io/e" }, { ...H.pk, "cf-ipcountry": "DE" })).json.clickId;
    const us = (await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://one.io/f" }, { ...H.pk, "cf-ipcountry": "US" })).json.clickId;
    await sell({ externalOrderId: "c_click_de", clickId: de }, from);
    await sell({ externalOrderId: "c_none", referralHandle: "amy" }, from);
    await sell({ externalOrderId: "c_click_us", clickId: us }, { ...H.sk, "cf-ipcountry": "IE" });
    await sell({ externalOrderId: "c_body_us", clickId: de, countryCode: "us" }, { ...H.sk, "cf-ipcountry": "IE" });
    expect(["c_click_de", "c_none", "c_click_us", "c_body_us"].map(commission)).toEqual([1000, 1000, 5000, 5000]);
  });
});

describe("promo code answers say when the visitor must be asked first", () => {
  const validate = (headers: Record<string, string>, extra: J = {}) => call("POST", "/v1/sdk/coupons/validate", { code: "AMY20", landingUrl: "https://one.io/", ...extra }, headers);

  it("follows the program's consent policy and the visitor's region, like clicks", async () => {
    const eu = await validate({ ...H.pk, "cf-ipcountry": "DE" });
    expect(eu.json).toMatchObject({ valid: true, code: "AMY20", consentRequired: true });
    expect((await validate({ ...H.pk, "cf-ipcountry": "US" })).json.consentRequired).toBeUndefined();
    expect((await validate({ ...H.sk, "cf-ipcountry": "DE" })).json.consentRequired).toBeUndefined();
    expect((await validate({ ...H.sk, "cf-ipcountry": "US" }, { visitorCountry: "DE" })).json.consentRequired).toBe(true);
    await call("PUT", `/v1/programs/${pid}/guardrails`, { consentPolicy: "site" });
    expect((await validate({ ...H.pk, "cf-ipcountry": "DE" })).json.consentRequired).toBeUndefined();
    await call("PUT", `/v1/programs/${pid}/guardrails`, { consentPolicy: "auto" });
  });
});

describe("every answer a browser stores a code or click from", () => {
  it("says so for redeemed codes and safe links too", async () => {
    const eu = { ...H.pk, "cf-ipcountry": "DE", "User-Agent": "Mozilla/5.0 (Macintosh) Safari/605.1" };
    const us = { ...eu, "cf-ipcountry": "US" };
    const redeem = (headers: Record<string, string>, id: string) => call("POST", "/v1/sdk/coupons/redeem", { code: "AMY20", customerExternalId: id, platform: "web" }, headers);
    expect((await redeem(eu, "web_eu")).json).toMatchObject({ valid: true, consentRequired: true });
    expect((await redeem(us, "web_us")).json.consentRequired).toBeUndefined();
    const mint = (headers: Record<string, string>) => call("POST", "/v1/sdk/safelinks/mint", { handle: "amy" }, headers);
    expect((await mint(eu)).json).toMatchObject({ valid: true, consentRequired: true });
    expect((await mint(us)).json.consentRequired).toBeUndefined();
  });

  it("a click recorded from a promo code keeps the visitor's country, so its sale has one", async () => {
    const r = await call("POST", "/v1/sdk/coupons/validate", { code: "AMY20", landingUrl: "https://one.io/code" }, { ...H.pk, "cf-ipcountry": "DE" });
    expect(click(r.json.clickId).country_code).toBe("DE");
    const s2s = await call("POST", "/v1/sdk/coupons/validate", { code: "AMY20", landingUrl: "https://one.io/code" }, { ...H.sk, "cf-ipcountry": "US" });
    expect(click(s2s.json.clickId).country_code).toBeNull();
  });
});

describe("erasing one click", () => {
  const seed = async () => {
    const r = await call(
      "POST",
      "/v1/sdk/clicks",
      { handle: "amy", landingUrl: `https://one.io/erase-${++n}?utm_source=news&gclid=abc`, referrer: "https://blog.example/", sub1: "s-1" },
      { ...H.pk, "cf-ipcountry": "DE", "cf-connecting-ip": "203.0.113.9", "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148" },
    );
    return r.json.clickId as string;
  };
  const erase = (id: string, headers: Record<string, string>, method = "POST") => call(method, `/v1/clicks/${id}/gdpr-erase`, undefined, headers);

  it("empties the click and its copies on the sale and the customer, keeps the count, and can be repeated", async () => {
    const id = await seed();
    const other = await seed();
    const before = { ...click(id), clicked_at: click(id).clicked_at - 3_600_000 } as J;
    expect(before).toMatchObject({ country_code: "DE", device_type: "mobile", referrer_domain: "blog.example", sub1: "s-1" });
    expect(before.ip_subnet_hash).toBeTruthy();
    await sell({ externalOrderId: "erase_sale", customerExternalId: "erase_buyer", clickId: id }, H.sk);
    await sell({ externalOrderId: "other_sale", clickId: other }, H.sk);
    const sale = () => sq.prepare("SELECT id, click_id, click_evidence_json FROM conversions WHERE external_order_id = 'erase_sale'").get() as J;
    expect(JSON.parse(sale().click_evidence_json)).toMatchObject({ country: "DE", device: "mobile" });
    sq.prepare(
      "INSERT INTO fraud_flags (id, org_id, program_id, env_mode, conversion_id, affiliate_id, rule_code, risk_points, evidence_json, resolution, created_at) VALUES ('frd_ic', 'org_default', ?, 'live', ?, ?, 'paid_search', 40, ?, 'open', 1)",
    ).run(pid, sale().id, before.affiliate_id, JSON.stringify({ platform: "google", matchedParam: "gclid", landingUrl: "https://one.io/erase?gclid=abc" }));

    const r = await erase(id, H.sk);
    expect(r).toMatchObject({ status: 200, json: { erased: true, ledgerIntegrityPreserved: true } });
    for (const col of ["landing_url", "referrer_domain", "country_code", "ip_subnet_hash", "device_type", "device_os", "sub1", "utm_source", "previous_click_id"]) {
      expect(click(id)[col], col).toBeNull();
    }
    expect(click(id)).toMatchObject({ affiliate_id: before.affiliate_id, clicked_at: before.clicked_at });
    expect(sale()).toMatchObject({ click_id: id, click_evidence_json: null });
    expect(sq.prepare("SELECT sub1 FROM customers WHERE external_id = 'erase_buyer'").get()).toEqual({ sub1: null });
    expect(JSON.parse((sq.prepare("SELECT evidence_json AS e FROM fraud_flags WHERE id = 'frd_ic'").get() as { e: string }).e)).toEqual({ platform: "google", matchedParam: "gclid" });
    // Nobody else's click changes.
    expect(click(other).country_code).toBe("DE");
    expect((sq.prepare("SELECT click_evidence_json AS e FROM conversions WHERE external_order_id = 'other_sale'").get() as { e: string }).e).toContain("DE");
    expect(sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'click.gdpr_erased' AND target_id = ?").get(id)).toEqual({ n: 1 });

    expect((await erase(id, H.sk, "DELETE")).status).toBe(200);
    // The raw click may already be gone (click retention): the sale's copy is still found and emptied.
    sq.prepare("UPDATE conversions SET click_evidence_json = '{\"country\":\"DE\"}' WHERE external_order_id = 'erase_sale'").run();
    sq.prepare("DELETE FROM attributed_clicks WHERE id = ?").run(id);
    expect((await erase(id, H.sk)).status).toBe(200);
    expect(sale().click_evidence_json).toBeNull();
  });

  it("is limited to the key's program and mode, and never open to a publishable key", async () => {
    const id = await seed();
    expect((await erase(id, H.pk)).status).toBeGreaterThanOrEqual(401);
    expect((await erase(id, {})).status).toBe(401);
    expect(await erase(id, H.sk2)).toMatchObject({ status: 403, json: { error: { code: "forbidden_program_scope" } } });
    expect(await erase(id, H.skTest)).toMatchObject({ status: 404, json: { error: { code: "click_not_found" } } });
    expect((await erase("clk_does_not_exist", H.sk)).status).toBe(404);
    expect(click(id).country_code).toBe("DE");
  });
});

it("the API description covers clicks sent by a server and the click erase", () => {
  const spec = buildOpenFiliateOpenApiSpec() as J;
  const fields = spec.components.schemas.ClickIngestRequest.properties;
  expect(fields.visitorCountry.description).toMatch(/secret key/i);
  expect(fields.userAgent.description).toMatch(/header/i);
  expect(spec.components.schemas.CouponValidateRequest.properties.visitorCountry).toBeTruthy();
  for (const m of ["post", "delete"]) expect(spec.paths["/v1/clicks/{id}/gdpr-erase"][m].responses["404"]).toBeTruthy();
});
