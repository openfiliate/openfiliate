/**
 * Conversion paths: clicks record campaign tags and device, a browser's clicks chain together and
 * become the customer's at sign-up, sales record their credited click, and the journey, the paths
 * report, milestones and GDPR erase work end to end.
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

import { classifyDevice, extractUtmTags, signPayloadToken, summarizeConversionPaths, buildJourney } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

describe("journey helpers", () => {
  it("reads UTM tags from the visitor's link first, then the destination", () => {
    expect(extractUtmTags(new URLSearchParams("utm_source=newsletter&utm_campaign=launch"), "https://acme.io/?utm_source=site&utm_medium=cpc")).toEqual({
      utmSource: "newsletter",
      utmMedium: "cpc",
      utmCampaign: "launch",
      utmContent: null,
      utmTerm: null,
    });
    expect(extractUtmTags("not a url", null).utmSource).toBeNull();
  });

  it("classifies devices coarsely, preferring client hints, and never keeps the user agent", () => {
    expect(classifyDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148")).toEqual({ type: "mobile", os: "iOS" });
    expect(classifyDevice("Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)")).toEqual({ type: "tablet", os: "iOS" });
    expect(classifyDevice("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140", { mobile: "?0", platform: '"Windows"' })).toEqual({ type: "desktop", os: "Windows" });
    expect(classifyDevice("Mozilla/5.0 (Linux; Android 15) Chrome/140", { mobile: "?1", platform: '"Android"' })).toEqual({ type: "mobile", os: "Android" });
    expect(classifyDevice("Googlebot/2.1").type).toBe("bot");
    expect(classifyDevice(null)).toEqual({ type: null, os: "Other" });
  });

  it("summarizes paths with roles, assists, touches and time to convert", () => {
    const day = 86_400_000;
    const r = summarizeConversionPaths([
      { touches: [{ affiliateId: "a", kind: "link" }, { affiliateId: "a", kind: "link" }, { affiliateId: "b", kind: "code" }], firstTouchAt: 0, firstSaleAt: 3 * day, revenueMinor: 5000, creditedAffiliateId: "b" },
      { touches: [{ affiliateId: "a", kind: "link" }], firstTouchAt: 0, firstSaleAt: 1000, revenueMinor: 1000, creditedAffiliateId: "a" },
      { touches: [{ affiliateId: "c", kind: "link" }, { affiliateId: "a", kind: "link" }, { affiliateId: "b", kind: "link" }], firstTouchAt: 0, firstSaleAt: 40 * day, revenueMinor: 2000, creditedAffiliateId: "b" },
    ]);
    expect(r.customers).toBe(3);
    expect(r.multiTouchCustomers).toBe(2);
    expect(r.multiPartnerCustomers).toBe(2);
    expect(r.topPaths[0]).toMatchObject({ customers: 1 });
    expect(r.topPaths.find((p) => p.path.join(">") === "a:link>b:code")).toBeTruthy();
    const a = r.partners.find((p) => p.affiliateId === "a")!;
    expect(a).toMatchObject({ credited: 1, solo: 1, introducer: 1, influencer: 1, assists: 2 });
    expect(r.partners.find((p) => p.affiliateId === "b")).toMatchObject({ credited: 2, closer: 2, assists: 0, creditedRevenueMinor: 7000 });
    expect(r.timeToConvert.find((b) => b.bucket === "same_day")!.customers).toBe(1);
    expect(r.timeToConvert.find((b) => b.bucket === "31_90_days")!.customers).toBe(1);
    expect(r.medianTimeToConvertMs).toBe(3 * day);
  });

  it("orders a journey and measures time and touches to the first sale", () => {
    const j = buildJourney(
      [
        { type: "sale", at: 300, id: "s1", amountMinor: 4900 },
        { type: "click", at: 100, id: "k1", affiliateId: "a" },
        { type: "signup", at: 200, id: "u" },
        { type: "click", at: 150, id: "k2", affiliateId: "b" },
        { type: "refund", at: 400, id: "r", amountMinor: 900 },
      ],
      "b",
    );
    expect(j.events.map((e) => e.id)).toEqual(["k1", "k2", "u", "s1", "r"]);
    expect(j.summary).toMatchObject({ touches: 2, partners: 2, firstTouchAffiliateId: "a", lastTouchAffiliateId: "b", timeToConvertMs: 200, touchesToConvert: 2, revenueMinor: 4900, refundedMinor: 900 });
  });
});

it("records a two-partner path end to end and erases it on request", async () => {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
  };
  const secret = "conversion_paths_secret_32_bytes_min!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_cp', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_cp", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const H: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = H): Promise<{ status: number; json: J }> => {
    const r = await selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), env as never, ctx);
    return { status: r.status, json: ((await r.json().catch(() => null)) ?? {}) as J };
  };

  const prog = await call("POST", "/v1/programs", { name: "Paths", primaryLandingUrl: "https://acme.io" });
  const pid = prog.json.data.id as string;
  const pk = JSON.stringify(prog.json.keys ?? {}).match(/of_pk_[A-Za-z0-9_]+/)?.[0] ?? "";
  expect(pk).not.toBe("");
  const amy = (await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.io", displayName: "Amy", referralHandle: "amy" })).json.data.id as string;
  const ben = (await call("POST", "/v1/affiliates", { programId: pid, email: "ben@creator.io", displayName: "Ben", referralHandle: "ben" })).json.data.id as string;

  const PK = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${pk}`,
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148",
  };
  const c1 = await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://acme.io/pricing?utm_source=youtube&utm_medium=video&utm_campaign=launch" }, PK);
  expect(c1.status).toBeLessThan(300);
  const c2 = await call("POST", "/v1/sdk/clicks", { handle: "ben", landingUrl: "https://acme.io/", previousClickId: c1.json.clickId }, PK);
  const k1 = sq.prepare("SELECT utm_source, utm_medium, utm_campaign, device_type, device_os FROM attributed_clicks WHERE id = ?").get(c1.json.clickId);
  expect(k1).toEqual({ utm_source: "youtube", utm_medium: "video", utm_campaign: "launch", device_type: "mobile", device_os: "iOS" });
  expect(sq.prepare("SELECT previous_click_id FROM attributed_clicks WHERE id = ?").get(c2.json.clickId)).toEqual({ previous_click_id: c1.json.clickId });

  // A browser sign-up with only the latest click still ties the earlier click to the customer.
  const who = await call("POST", "/v1/sdk/customers/identify", { externalId: "user_42", clickId: c2.json.clickId, eventName: "Sign up" }, PK);
  expect(who.json).toMatchObject({ attributed: true, affiliateId: ben });
  const cid = who.json.customerId as string;
  expect(sq.prepare("SELECT COUNT(*) AS n FROM attributed_clicks WHERE customer_id = ?").get(cid)).toEqual({ n: 2 });
  // Identify again (a page reload): still one sign-up step.
  await call("POST", "/v1/sdk/customers/identify", { externalId: "user_42", clickId: c2.json.clickId }, PK);
  expect(sq.prepare("SELECT COUNT(*) AS n FROM customer_events WHERE customer_id = ? AND event_type = 'signup'").get(cid)).toEqual({ n: 1 });

  const sale = await call("POST", "/v1/conversions", { programId: pid, customerExternalId: "user_42", externalOrderId: "o1", amountMinor: 4900, currency: "USD" });
  expect(sale.status).toBeLessThan(300);
  expect(sq.prepare("SELECT click_id FROM conversions WHERE customer_id = ?").get(cid)).toEqual({ click_id: c2.json.clickId });

  const ev = await call("POST", "/v1/events", { customerExternalId: "user_42", eventName: "Onboarding completed", eventId: "onb_42", properties: { plan: "pro", nested: { no: 1 } } });
  expect(ev.status).toBe(201);
  const again = await call("POST", "/v1/events", { customerExternalId: "user_42", eventName: "Onboarding completed", eventId: "onb_42" });
  expect(again).toMatchObject({ status: 200, json: { data: { duplicate: true } } });
  const bad = await call("POST", "/v1/events", { customerExternalId: "user_42" });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(bad.json)).toContain("eventName");
  expect((await call("POST", "/v1/events", { customerExternalId: "nobody", eventName: "X" })).status).toBe(404);

  const j = (await call("GET", `/v1/customers/${cid}/journey`)).json.data;
  expect(j.events.map((e: J) => e.type)).toEqual(["click", "click", "signup", "sale", "event"]);
  expect(j.events[0]).toMatchObject({ affiliateName: "Amy", credited: false, details: { utmSource: "youtube", device: "mobile" } });
  expect(j.events[1]).toMatchObject({ affiliateName: "Ben", credited: true });
  expect(j.events[2]).toMatchObject({ label: "Sign up" });
  expect(j.events[4]).toMatchObject({ label: "Onboarding completed", details: { plan: "pro" } });
  expect(j.summary).toMatchObject({ touches: 2, partners: 2, firstTouchAffiliateId: amy, lastTouchAffiliateId: ben, creditedAffiliateId: ben, touchesToConvert: 2, revenueMinor: 4900 });
  expect((await call("GET", "/v1/customers/cus_nope/journey")).status).toBe(404);

  const paths = (await call("GET", `/v1/analytics/conversion-paths?programId=${pid}`)).json.data;
  expect(paths).toMatchObject({ customers: 1, multiPartnerCustomers: 1, sampled: false });
  expect(paths.topPaths[0].path).toEqual([`${amy}:link`, `${ben}:link`]);
  expect(paths.partners.find((p: J) => p.affiliateId === amy)).toMatchObject({ introducer: 1, assists: 1, credited: 0 });
  expect(paths.partners.find((p: J) => p.affiliateId === ben)).toMatchObject({ closer: 1, credited: 1 });
  expect(paths.partnerNames).toMatchObject({ [amy]: "Amy", [ben]: "Ben" });

  const list = (await call("GET", `/v1/customers?programId=${pid}&q=user_4`)).json;
  expect(list.data.map((c: J) => c.id)).toEqual([cid]);
  expect((await call("GET", `/v1/customers?programId=${pid}&q=%25`)).json.data).toEqual([]);

  expect((await call("DELETE", `/v1/customers/${cid}/gdpr-erase`)).status).toBeLessThan(300);
  expect(sq.prepare("SELECT landing_url, utm_source, device_type FROM attributed_clicks WHERE id = ?").get(c1.json.clickId)).toEqual({ landing_url: null, utm_source: null, device_type: null });
  expect(sq.prepare("SELECT COUNT(*) AS n FROM customer_events WHERE customer_id = ?").get(cid)).toEqual({ n: 0 });
  // Counts stay: both clicks still exist for partner reports.
  expect(sq.prepare("SELECT COUNT(*) AS n FROM attributed_clicks WHERE customer_id = ?").get(cid)).toEqual({ n: 2 });
}, 60_000);
