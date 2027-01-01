/**
 * One workspace, two brands. A call that doesn't say which brand it is for is placed by evidence (the click, the
 * page's site, the only program that has the code) or refused with `program_required`, never given to the
 * newest or oldest program.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { hashPassword } from "../packages/core/src/index.js";
import { API, BETA_LINKS, twoBrands } from "./helpers/two-brands.js";

type Env = Awaited<ReturnType<typeof twoBrands>>;
const UA = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15" };

describe("browser calls with a key of the whole workspace", () => {
  let e: Env;
  let pk: Record<string, string>;
  let a: string;
  let b: string;
  beforeEach(async () => {
    e = await twoBrands();
    a = await e.partner(e.alpha, "maya");
    b = await e.partner(e.beta, "maya");
    pk = { ...UA, ...(await e.key({ keyType: "publishable" })) };
  });
  const click = (body: Record<string, unknown>, headers: Record<string, string> = {}) => e.call("POST", "/v1/sdk/clicks", body, { ...pk, ...headers });
  const clickOf = (id: string) => e.sq.prepare("SELECT program_id, affiliate_id FROM attributed_clicks WHERE id = ?").get(id);

  it("places a handle both brands have by the page's site, and asks when the site says nothing", async () => {
    const onAlpha = await click({ handle: "maya", landingUrl: "https://alpha.example/?via=maya" });
    expect(onAlpha.status).toBe(200);
    expect(clickOf(onAlpha.json.clickId)).toMatchObject({ program_id: e.alpha, affiliate_id: a });
    const onBeta = await click({ handle: "maya", landingUrl: "https://shop.beta.example/?via=maya" });
    expect(clickOf(onBeta.json.clickId)).toMatchObject({ program_id: e.beta, affiliate_id: b });

    const nowhere = await click({ handle: "maya", landingUrl: "https://elsewhere.example/?via=maya" });
    expect(nowhere.status).toBe(400);
    expect(nowhere.json.error.code).toBe("program_required");
    // A browser key never learns which brands the workspace runs.
    expect(JSON.stringify(nowhere.json)).not.toMatch(/Alpha|Beta|prg_/);
    const named = await click({ handle: "maya", landingUrl: "https://elsewhere.example/?via=maya", programId: e.alpha });
    expect(clickOf(named.json.clickId)).toMatchObject({ program_id: e.alpha });
  });

  it("takes a handle only one brand has, on any page", async () => {
    await e.partner(e.beta, "onlybeta");
    const r = await click({ handle: "onlybeta", landingUrl: "https://elsewhere.example/?via=onlybeta" });
    expect(r.status).toBe(200);
    expect(clickOf(r.json.clickId)).toMatchObject({ program_id: e.beta });
  });

  it("doesn't guess for a code both brands have: validate, redeem and identify", async () => {
    await e.oldCoupon(e.alpha, a, "MAYA20");
    await e.oldCoupon(e.beta, b, "MAYA20");
    const validate = (body: Record<string, unknown>) => e.call("POST", "/v1/sdk/coupons/validate", { code: "MAYA20", ...body }, pk);
    expect((await validate({})).json).toMatchObject({ valid: false, reason: "program_required" });
    expect((await validate({ landingUrl: "https://beta.example/" })).json).toMatchObject({ valid: true });
    expect((await validate({ programId: e.alpha })).json).toMatchObject({ valid: true });

    const redeem = await e.call("POST", "/v1/sdk/coupons/redeem", { code: "MAYA20", customerExternalId: "u_1" }, pk);
    expect(JSON.stringify(redeem.json)).toContain("program_required");

    const identify = (headers: Record<string, string>) => e.call("POST", "/v1/sdk/customers/identify", { externalId: "u_2", couponCode: "MAYA20" }, { ...pk, ...headers });
    const unsure = await identify({});
    expect(unsure.status).toBe(400);
    expect(unsure.json.error.code).toBe("program_required");
    expect(e.sq.prepare("SELECT COUNT(*) AS n FROM customers").get().n).toBe(0);
    expect((await identify({ Origin: "https://beta.example" })).status).toBe(200);
    expect(e.sq.prepare("SELECT program_id FROM customers WHERE external_id = 'u_2'").get()).toMatchObject({ program_id: e.beta });
  });

  it("opens the referral widget for the page's brand only", async () => {
    const open = (headers: Record<string, string>) => e.call("POST", "/v1/sdk/referral-widget", { email: "fan@example.com" }, { ...pk, ...headers });
    const unsure = await open({});
    expect(unsure.status).toBe(400);
    expect(unsure.json.error.code).toBe("program_required");
    expect((await open({ Origin: "https://alpha.example" })).status).toBe(200);
    const fans = e.sq.prepare("SELECT program_id FROM affiliates WHERE email = 'fan@example.com'").all();
    expect(fans.map((f: { program_id: string }) => f.program_id)).toEqual([e.alpha]);
  });
});

it("a workspace with one program works as before, without naming it", async () => {
  const e = await twoBrands({ single: true });
  await e.partner(e.alpha, "maya");
  const pk = { ...UA, ...(await e.key({ keyType: "publishable" })) };
  expect((await e.call("POST", "/v1/sdk/clicks", { handle: "maya", landingUrl: "https://elsewhere.example/?via=maya" }, pk)).status).toBe(200);
  expect((await e.call("POST", "/v1/sdk/referral-widget", { email: "fan@example.com" }, pk)).status).toBe(200);
  expect((await e.call("GET", "/v1/setup-status")).json.data.programId).toBe(e.alpha);
  const who = await e.call("GET", "/v1/whoami", undefined, await e.key({}));
  expect(who.json.defaultProgramId).toBe(e.alpha);
  expect(who.json.publishableKey).toMatch(/^of_pk_live_/);
});

describe("codes", () => {
  it("one code belongs to one brand, however it is made or renamed", async () => {
    const e = await twoBrands();
    const a = await e.partner(e.alpha, "maya");
    const b = await e.partner(e.beta, "ben");
    expect((await e.call("POST", "/v1/coupons", { programId: e.alpha, affiliateId: a, code: "SUMMER" })).status).toBe(201);
    const other = await e.call("POST", "/v1/coupons", { programId: e.beta, affiliateId: b, code: "summer" });
    expect(other.status).toBe(409);
    expect(other.json.error.code).toBe("coupon_code_taken");

    const mine = await e.call("POST", "/v1/coupons", { programId: e.beta, affiliateId: b, code: "WINTER" });
    const id = (mine.json.data ?? mine.json.coupon ?? mine.json).id ?? e.sq.prepare("SELECT id FROM coupons WHERE code = 'WINTER'").get().id;
    const renamed = await e.call("POST", `/v1/coupons/${id}/rotate`, { newCode: "SUMMER", reason: "rename" });
    expect(renamed.status).toBe(409);
    expect(renamed.json.error.code).toBe("coupon_code_taken");
    expect(e.sq.prepare("SELECT COUNT(*) AS n FROM coupons WHERE code = 'SUMMER'").get().n).toBe(1);
  });
});

describe("links on a domain given to one brand", () => {
  it("open that brand's first; another brand's link that was already shared there keeps opening its own site", async () => {
    const e = await twoBrands();
    const a = await e.partner(e.alpha, "maya");
    const b = await e.partner(e.beta, "ben");
    for (const [programId, affiliateId, shortSlug, destinationUrl] of [
      [e.alpha, a, "alpha-deal", "https://alpha.example/deal"],
      [e.beta, b, "beta-deal", "https://beta.example/deal"],
    ])
      expect((await e.call("POST", "/v1/links", { programId, affiliateId, shortSlug, destinationUrl })).status).toBe(201);
    const open = (url: string) => e.raw(url, { headers: UA, redirect: "manual" });
    expect((await open(`${BETA_LINKS}/r/beta-deal`)).headers.get("Location")).toContain("https://beta.example/deal");
    expect((await open(`${BETA_LINKS}/r/alpha-deal`)).headers.get("Location")).toContain("https://alpha.example/deal");
    // The workspace's own address opens both.
    expect((await open(`${API}/r/alpha-deal`)).headers.get("Location")).toContain("https://alpha.example/deal");

    await e.oldCoupon(e.alpha, a, "ALPHACODE");
    await e.oldCoupon(e.beta, b, "BETACODE");
    expect((await open(`${BETA_LINKS}/c/BETACODE`)).headers.get("Location") ?? "").toContain("beta.example");
    // A bare code doesn't say which brand it is for, so here it can only be Beta's. A path that names Alpha does.
    expect((await open(`${BETA_LINKS}/c/ALPHACODE`)).headers.get("Location") ?? "").not.toContain("alpha.example");
    expect((await open(`${BETA_LINKS}/c/${e.alpha}/ALPHACODE`)).headers.get("Location") ?? "").toContain("alpha.example");
  });
});

describe("server calls", () => {
  it("a key limited to one program needs no programId, and can't name another", async () => {
    const e = await twoBrands();
    const b = await e.partner(e.beta, "ben");
    const sk = await e.key({ programId: e.beta });
    const post = (path: string, body: Record<string, unknown>) => e.call("POST", path, body, sk);

    expect((await post("/v1/customers", { externalId: "cus_1", affiliateId: b })).status).toBe(201);
    expect((await post("/v1/leads", { externalId: "cus_2", affiliateId: b })).status).toBe(201);
    expect((await post("/v1/coupons", { affiliateId: b, code: "BEN10" })).status).toBe(201);
    expect((await post("/v1/links", { affiliateId: b, destinationUrl: "https://beta.example/x" })).status).toBe(201);
    expect((await post("/v1/conversions/client-token", { externalOrderId: "o1", customerExternalId: "cus_1", amountMinor: 1000, currency: "USD" })).status).toBe(201);
    expect((await post("/v1/conversions", { externalOrderId: "o2", customerExternalId: "cus_1", amountMinor: 1000, currency: "USD" })).status).toBe(201);
    expect((await post("/v1/refunds", { orderId: "o2", refundId: "r1", fullRefund: true })).status).toBe(200);
    for (const [table, where] of [["customers", "1=1"], ["coupons", "code = 'BEN10'"], ["conversions", "1=1"]])
      for (const row of e.sq.prepare(`SELECT program_id FROM ${table} WHERE ${where}`).all()) expect(row.program_id).toBe(e.beta);

    const other = await post("/v1/links", { programId: e.alpha, affiliateId: b, destinationUrl: "https://beta.example/x" });
    expect(other.status).toBe(403);
    expect(other.json.error.code).toBe("forbidden_program_scope");
  });

  it("a workspace key is told which programs there are instead of 'program not found'", async () => {
    const e = await twoBrands();
    const b = await e.partner(e.beta, "ben");
    for (const [path, body] of [
      ["/v1/customers", { externalId: "cus_1", affiliateId: b }],
      ["/v1/coupons", { affiliateId: b, code: "BEN10" }],
      ["/v1/links", { affiliateId: b, destinationUrl: "https://beta.example/x" }],
      ["/v1/refunds", { orderId: "o2", refundId: "r1", fullRefund: true }],
      ["/v1/connectors", { provider: "custom" }],
      ["/v1/conversions/client-token", { externalOrderId: "o1", customerExternalId: "c", amountMinor: 1, currency: "USD" }],
    ] as const) {
      const r = await e.call("POST", path, body);
      expect(r.status, path).toBe(400);
      expect(r.json.error, path).toMatchObject({ code: "program_required", programs: [{ id: e.alpha, name: "Alpha" }, { id: e.beta, name: "Beta" }] });
    }
  });

  it("whoami, the browser key and the setup checklist don't pick a brand", async () => {
    const e = await twoBrands();
    const sk = await e.key({});
    const who = await e.call("GET", "/v1/whoami", undefined, sk);
    expect(who.json).toMatchObject({ defaultProgramId: null, publishableKey: null });
    expect(who.json.programs).toHaveLength(2);
    const bound = await e.call("GET", "/v1/whoami", undefined, await e.key({ programId: e.beta }));
    expect(bound.json.defaultProgramId).toBe(e.beta);

    const unsure = await e.call("GET", "/v1/publishable-key", undefined, sk);
    expect(unsure.status).toBe(400);
    expect(unsure.json.error).toMatchObject({ code: "program_required", programs: [{ name: "Alpha" }, { name: "Beta" }] });
    expect((await e.call("GET", `/v1/publishable-key?programId=${e.beta}`, undefined, sk)).json.data.programId).toBe(e.beta);
    // A key made for the whole workspace fits every brand.
    await e.key({ keyType: "publishable" });
    expect((await e.call("GET", "/v1/publishable-key", undefined, sk)).json.data.programId).toBeNull();
    expect((await e.call("GET", "/v1/whoami", undefined, sk)).json.publishableKey).toMatch(/^of_pk_live_/);

    expect((await e.call("GET", "/v1/setup-status")).json.error.code).toBe("program_required");
    expect((await e.call("GET", "/v1/setup-status?programId=prg_nope")).status).toBe(404);
    expect((await e.call("GET", `/v1/setup-status?programId=${e.beta}`)).json.data.programId).toBe(e.beta);
  });

  it("a milestone goes to the customer meant, and asks when two brands know the id", async () => {
    const e = await twoBrands();
    for (const [programId, handle] of [[e.alpha, "maya"], [e.beta, "ben"]])
      await e.call("POST", "/v1/customers", { programId, externalId: "u_9", affiliateId: await e.partner(programId, handle) });
    const unsure = await e.call("POST", "/v1/events", { customerExternalId: "u_9", eventName: "Demo booked" });
    expect(unsure.status).toBe(400);
    expect(unsure.json.error.code).toBe("program_required");
    const named = await e.call("POST", "/v1/events", { customerExternalId: "u_9", eventName: "Demo booked", programId: e.beta });
    expect(named.status).toBe(201);
    expect(e.sq.prepare("SELECT program_id FROM customers WHERE id = ?").get(named.json.data.customerId)).toMatchObject({ program_id: e.beta });
  });

  it("a browser that visited both brands' sites gives each customer only that brand's clicks", async () => {
    const e = await twoBrands();
    await e.partner(e.alpha, "maya");
    await e.partner(e.beta, "ben");
    const pk = { ...UA, ...(await e.key({ keyType: "publishable" })) };
    const click = async (handle: string, landingUrl: string, previousClickId?: string) =>
      (await e.call("POST", "/v1/sdk/clicks", { handle, landingUrl, previousClickId }, pk)).json.clickId as string;
    const first = await click("ben", "https://beta.example/?via=ben");
    const second = await click("maya", "https://alpha.example/?via=maya", first);
    const third = await click("ben", "https://beta.example/?via=ben", second);
    expect((await e.call("POST", "/v1/customers", { programId: e.beta, externalId: "u_1", clickId: third })).json.attributed).toBe(true);
    const owner = (id: string) => e.sq.prepare("SELECT customer_id FROM attributed_clicks WHERE id = ?").get(id).customer_id;
    expect(owner(third)).toMatch(/^cus_/);
    expect(owner(first)).toBe(owner(third));
    expect(owner(second)).toBeNull();
  });
});

describe("partner sign-in with one email in both brands (#17)", () => {
  it("asks which program to open, signs in to the one named, and mails a link for each", async () => {
    const e = await twoBrands();
    const email = "maya@creator.example";
    const a = await e.partner(e.alpha, "maya", email);
    const b = await e.partner(e.beta, "maya", email);
    await e.db.prepare("UPDATE affiliates SET password_hash = ?, email_verified_at = 1 WHERE email = ?").bind(await hashPassword("correct horse battery"), email).run();
    const login = (body: Record<string, unknown>) => e.call("POST", "/portal/api/login", { email, password: "correct horse battery", ...body }, {});

    const unsure = await login({});
    expect(unsure.status).toBe(400);
    expect(unsure.json.error).toMatchObject({ code: "program_required", programs: [{ id: e.alpha, name: "Alpha" }, { id: e.beta, name: "Beta" }] });
    // Only the right password learns which programs there are.
    const wrong = await login({ password: "wrong password" });
    expect(wrong.status).toBe(401);
    expect(JSON.stringify(wrong.json)).not.toContain("Beta");
    const beta = await login({ programId: e.beta });
    expect(beta.status).toBe(200);
    expect(JSON.stringify(beta.json)).toContain(b);
    expect(JSON.stringify(beta.json)).not.toContain(a);

    expect((await e.call("POST", "/portal/api/auth/magic-link/request", { email }, {})).status).toBeLessThan(300);
    // The mails are sent after the answer, which is the same for every address.
    await vi.waitFor(() => {
      const links = e.sq.prepare("SELECT subject_id FROM auth_magic_links WHERE email = ? ORDER BY subject_id").all(email) as Array<{ subject_id: string }>;
      expect(links.map((l) => l.subject_id)).toEqual([a, b].sort());
    });
  });
});
