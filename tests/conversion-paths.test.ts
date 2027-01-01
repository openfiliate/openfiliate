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

import { classifyDevice, classifyTrafficChannel, extractUtmTags, signPayloadToken, summarizeConversionPaths, buildJourney } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

describe("traffic channels (GA4 default channel group order)", () => {
  it("classifies paid before organic, then AI assistants, email, referral and direct", () => {
    const c = (utmSource: string | null, utmMedium: string | null, referrerDomain: string | null, utmCampaign: string | null = null) =>
      classifyTrafficChannel({ utmSource, utmMedium, referrerDomain, utmCampaign });
    expect(c("google", "cpc", null)).toBe("paid_search");
    expect(c("facebook", "paid_social", null)).toBe("paid_social");
    expect(c("youtube", "cpc", null)).toBe("paid_video");
    expect(c("newsletter", "cpc", null)).toBe("paid_other");
    expect(c(null, "banner", "ads.example")).toBe("display");
    expect(c(null, null, "www.google.co.uk")).toBe("organic_search");
    expect(c(null, null, "l.instagram.com")).toBe("organic_social");
    expect(c("youtube", "video", null)).toBe("organic_video");
    expect(c(null, null, "chatgpt.com")).toBe("ai_assistant");
    expect(c("newsletter", "email", null)).toBe("email");
    expect(c(null, null, "mail.google.com")).toBe("email");
    expect(c(null, null, "blog.partner.example")).toBe("referral");
    expect(c(null, null, null)).toBe("direct");
    expect(c("amazon", "cpc", null)).toBe("paid_shopping");
    expect(c("partner", "referral", null, "black-friday-shop")).toBe("organic_shopping");
  });
});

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
  const who = await call("POST", "/v1/sdk/customers/identify", { externalId: "user_42", clickId: c2.json.clickId, eventName: "Sign up", consentMode: "gcm" }, PK);
  expect(who.json).toMatchObject({ attributed: true, affiliateId: ben });
  const cid = who.json.customerId as string;
  // The site's consent mode is remembered for the EU/UK consent health check.
  expect(sq.prepare("SELECT observed_consent_mode AS m FROM programs WHERE id = ?").get(pid)).toEqual({ m: "gcm" });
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

  // What-if attribution: Amy introduced, Ben closed; linear splits the sale.
  const ben2 = paths.partners.find((p: J) => p.affiliateId === ben);
  const amy2 = paths.partners.find((p: J) => p.affiliateId === amy);
  expect(amy2.models).toMatchObject({ first: { sales: 1, revenueMinor: 4900 }, last: { sales: 0 }, linear: { sales: 0.5, revenueMinor: 2450 }, position: { sales: 0.5 } });
  expect(ben2.models).toMatchObject({ first: { sales: 0 }, last: { sales: 1 }, linear: { sales: 0.5 } });
  expect(sq.prepare("SELECT channel FROM attributed_clicks WHERE id = ?").get(c1.json.clickId)).toEqual({ channel: "organic_video" });
  expect(sq.prepare("SELECT touches_json FROM customer_paths WHERE customer_id = ?").get(cid)).toBeTruthy();
  expect(JSON.parse((sq.prepare("SELECT click_evidence_json AS e FROM conversions WHERE customer_id = ?").get(cid) as { e: string }).e)).toMatchObject({ clickId: c2.json.clickId, device: "mobile" });

  const funnel = (await call("GET", `/v1/analytics/funnel?programId=${pid}&groupBy=partner`)).json.data;
  expect(funnel.totals).toMatchObject({ signups: 1, firstSales: 1, revenueMinor: 4900 });
  expect(funnel.totals.clicks).toBeGreaterThanOrEqual(2);
  expect(funnel.groups.find((g: J) => g.key === ben)).toMatchObject({ label: "Ben", signups: 1, firstSales: 1, revenueMinor: 4900 });
  const byChannel = (await call("GET", `/v1/analytics/funnel?programId=${pid}&groupBy=channel`)).json.data;
  expect(byChannel.usesClickDetail).toBe(true);
  expect(byChannel.groups.find((g: J) => g.key === "organic_video")).toMatchObject({ clicks: 1 });
  expect((await call("GET", `/v1/analytics/funnel?groupBy=planet`)).status).toBe(400);
  const health = (await call("GET", `/v1/analytics/tracking-health?programId=${pid}`)).json.data;
  // A new program with no traffic: nothing is reported as fine, and nothing as broken.
  const quietId = JSON.stringify((await call("POST", "/v1/programs", { name: "Quiet", primaryLandingUrl: "https://quiet.io" })).json).match(/prg_[A-Z0-9]+/)?.[0];
  expect(quietId).toMatch(/^prg_/);
  const quietHealth = (await call("GET", `/v1/analytics/tracking-health?programId=${quietId}`)).json.data;
  expect(quietHealth.checks.filter((h: J) => h.status !== "info")).toEqual([]);
  expect(health.checks.map((h: J) => h.id)).toEqual(["clicks_arriving", "signups_identified", "signups_without_click", "clicks_without_referrer", "clicks_on_other_sites", "bot_filtered", "eu_consent", "sales_by_method", "sales_not_recorded", "custom_events"]);
  expect(health.checks.find((h: J) => h.id === "custom_events").detail).toMatchObject({ "Onboarding completed": 1 });

  // Privacy by default: new programs ask EEA / UK / Swiss visitors for consent before storing a click id.
  const slug = (sq.prepare("SELECT short_slug FROM referral_links WHERE affiliate_id = ? LIMIT 1").get(amy) as { short_slug: string }).short_slug;
  const redirect = async (country: string | null) => {
    const r = await selfHostMod.default.fetch(new Request(`https://aff.acme.io/r/${slug}`, { headers: country ? { "cf-ipcountry": country } : {}, redirect: "manual" }), env as never, ctx);
    return new URL(r.headers.get("Location") ?? "https://x.invalid").searchParams.get("of_c");
  };
  expect(await redirect("FR")).toBe("1");
  expect(await redirect("GB")).toBe("1");
  expect(await redirect("XX")).toBe("1");
  expect(await redirect("US")).toBeNull();
  expect(await redirect(null)).toBeNull();
  const euClick = await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://acme.io/" }, { ...PK, "cf-ipcountry": "DE" });
  expect(euClick.json.consentRequired).toBe(true);
  const usClick = await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://acme.io/" }, { ...PK, "cf-ipcountry": "US" });
  // A server forwarding the click with the secret key passes the visitor's country.
  const sk = JSON.stringify((await call("POST", "/v1/api-keys", { keyType: "secret", envMode: "live", label: "server" })).json).match(/of_sk_[A-Za-z0-9_]+/)?.[0] ?? "";
  const fwd = await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: "https://acme.io/", visitorCountry: "NL" }, { "Content-Type": "application/json", Authorization: `Bearer ${sk}`, "cf-ipcountry": "US" });
  expect(fwd.json.consentRequired).toBe(true);
  expect(usClick.json.consentRequired).toBeUndefined();
  // A program can hand the decision back to the site's script tag.
  expect((await call("PUT", `/v1/programs/${pid}/guardrails`, { consentPolicy: "site" })).status).toBe(200);
  expect(await redirect("FR")).toBeNull();
  expect((await call("PUT", `/v1/programs/${pid}/guardrails`, { consentPolicy: "maybe" })).status).toBe(400);
  expect((await call("GET", `/v1/programs/${pid}/guardrails`)).json.data.consent_policy).toBe("site");

  const list = (await call("GET", `/v1/customers?programId=${pid}&q=user_4`)).json;
  expect(list.data.map((c: J) => c.id)).toEqual([cid]);
  expect((await call("GET", `/v1/customers?programId=${pid}&q=%25`)).json.data).toEqual([]);

  expect((await call("DELETE", `/v1/customers/${cid}/gdpr-erase`)).status).toBeLessThan(300);
  expect(sq.prepare("SELECT landing_url, utm_source, device_type FROM attributed_clicks WHERE id = ?").get(c1.json.clickId)).toEqual({ landing_url: null, utm_source: null, device_type: null });
  expect(sq.prepare("SELECT COUNT(*) AS n FROM customer_events WHERE customer_id = ?").get(cid)).toEqual({ n: 0 });
  // Counts stay: both clicks still exist for partner reports.
  expect(sq.prepare("SELECT COUNT(*) AS n FROM attributed_clicks WHERE customer_id = ?").get(cid)).toEqual({ n: 2 });
}, 60_000);

describe("journey i18n helpers", () => {
  it("uses each language's plural rules, its own number words for durations, and whole sentences", async () => {
    const { pluralT, formatJourneyDuration, richT } = await import("../packages/ui/src/components/CustomerJourney.tsx");
    const catalog: Record<string, string> = {
      "x.n_zero": "Z {{n}}",
      "x.n_one": "O {{n}}",
      "x.n_two": "T {{n}}",
      "x.n_few": "F {{n}}",
      "x.n_many": "M {{n}}",
      "x.n_other": "X {{n}}",
      "journey.creditedSentence": "Die Provision geht über {{how}} an {{partner}}.",
    };
    const t = (k: string, vars?: Record<string, string | number>, fb?: string) =>
      (catalog[k] ?? fb ?? k).replace(/\{\{(\w+)\}\}/g, (_, n) => String(vars?.[n] ?? ""));
    // Arabic picks all six CLDR categories (digits follow the locale's default numbering system).
    expect([0, 1, 2, 3, 11, 100].map((n) => pluralT(t, "ar", "x.n", n).split(" ")[0])).toEqual(["Z", "O", "T", "F", "M", "X"]);
    expect([1, 2].map((n) => pluralT(t, "en", "x.n", n))).toEqual(["O 1", "X 2"]);
    expect(pluralT(t, "ja", "x.n", 1)).toBe("X 1");
    expect(pluralT((k, v, fb) => (fb ?? k).replace("{{n}}", String(v?.n)), "en", "missing", 3, {}, "{{n}} things")).toBe("3 things");
    expect(formatJourneyDuration(3 * 86_400_000, t, "en")).toBe("3 days");
    expect(formatJourneyDuration(86_400_000, t, "en")).toBe("1 day");
    expect(formatJourneyDuration(3 * 86_400_000, t, "de")).toBe("3 Tage");
    expect(formatJourneyDuration(5 * 60_000, t, "fr")).toBe("5 minutes");
    expect(formatJourneyDuration(30_000, t, "en")).toBe("under a minute");
    const parts = richT(t, "journey.creditedSentence", { partner: "<Ben>" }, { how: "einen Link" });
    const text = parts.map((p) => (typeof p === "string" ? p : String((p as { props: { children: unknown } }).props.children))).join("");
    expect(text).toBe("Die Provision geht über einen Link an <Ben>.");
  });
});

it("click retention: deletes old clicks no recent sale depends on, keeps link totals and each program's window", async () => {
  const { OpenFiliateService } = await import("../packages/api-engine/src/service.ts");
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const now = Date.UTC(2026, 11, 16);
  const month = 2_629_800_000;
  const day = 86_400_000;
  sq.exec(`INSERT INTO programs (id, org_id, slug, name, primary_landing_url, cookie_window_days, created_at, updated_at) VALUES ('prg_a','org_default','a','A','https://a.io',30,0,0), ('prg_b','org_default','b','B','https://b.io',30,0,0), ('prg_c','org_default','c','C','https://c.io',365,0,0)`);
  sq.exec(`INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES ('aff_a','org_default','prg_a','amy','a@x.io','a@x.io','Amy','active',0), ('aff_b','org_default','prg_b','bo','b@x.io','b@x.io','Bo','active',0), ('aff_c','org_default','prg_c','cy','c@x.io','c@x.io','Cy','active',0)`);
  sq.exec(`INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, created_at) VALUES ('lnk_a','org_default','prg_a','aff_a','amy','https://a.io',0), ('lnk_b','org_default','prg_b','aff_b','bo','https://b.io',0), ('lnk_c','org_default','prg_c','aff_c','cy','https://c.io',0)`);
  // Program B keeps raw clicks 24 months; C uses the default but has a 365-day window (minimum window + 30 days).
  sq.exec(`INSERT INTO program_guardrails (program_id, org_id, click_retention_months, updated_at) VALUES ('prg_b','org_default',24,0)`);
  const click = (id: string, prog: string, aff: string, link: string | null, ageMonths: number, customer: string | null = null) =>
    sq.prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, link_id, clicked_at, expires_at, customer_id, ip_subnet_hash) VALUES (?, 'org_default', ?, 'live', ?, ?, ?, ?, ?, 'h')").run(id, prog, aff, link, now - ageMonths * month, now - ageMonths * month + 30 * day, customer);
  const customer = (id: string) => sq.prepare("INSERT INTO customers (id, org_id, program_id, env_mode, external_id, affiliate_id, attribution_method, subscription_status, created_at, updated_at) VALUES (?, 'org_default', 'prg_a', 'live', ?, 'aff_a', 'link_click', 'active', 0, 0)").run(id, id);
  const sale = (id: string, cus: string, clickId: string, ageDays: number) =>
    sq.prepare("INSERT INTO conversions (id, org_id, program_id, env_mode, external_event_id, external_order_id, customer_id, affiliate_id, channel, event_kind, original_currency, original_gross_minor, base_currency, gross_amount_minor, net_basis_amount_minor, status, matures_at, created_at, click_id) VALUES (?, 'org_default', 'prg_a', 'live', ?, ?, ?, 'aff_a', 'web', 'initial', 'USD', 100, 'USD', 100, 100, 'approved', 0, ?, ?)").run(id, id, id, cus, now - ageDays * day, clickId);
  customer("cus_lead");
  customer("cus_recent_buyer");
  customer("cus_old_buyer");
  click("old_link", "prg_a", "aff_a", "lnk_a", 14);
  click("old_script", "prg_a", "aff_a", null, 14);
  click("old_lead_only", "prg_a", "aff_a", "lnk_a", 14, "cus_lead");
  click("old_recent_sale", "prg_a", "aff_a", "lnk_a", 14, "cus_recent_buyer");
  sale("cnv_recent", "cus_recent_buyer", "old_recent_sale", 100);
  click("old_stale_sale", "prg_a", "aff_a", "lnk_a", 30, "cus_old_buyer");
  sale("cnv_stale", "cus_old_buyer", "old_stale_sale", 600);
  click("recent", "prg_a", "aff_a", "lnk_a", 3);
  click("b_14_months", "prg_b", "aff_b", "lnk_b", 14);
  click("c_12_months", "prg_c", "aff_c", "lnk_c", 12.5);
  const total = (link: string) => (sq.prepare("SELECT (SELECT COUNT(*) FROM attributed_clicks k WHERE k.link_id = ? OR (k.link_id IS NULL AND k.affiliate_id = (SELECT affiliate_id FROM referral_links WHERE id = ?))) + archived_clicks AS n FROM referral_links WHERE id = ?").get(link, link, link) as { n: number }).n;
  const before = total("lnk_a");
  const service = new OpenFiliateService({ DB: db } as never, {} as never);
  expect(await service.pruneOldClicks(db, now)).toEqual({ deleted: 4 });
  const left = (sq.prepare("SELECT id FROM attributed_clicks ORDER BY id").all() as Array<{ id: string }>).map((r) => r.id);
  expect(left).toEqual(["b_14_months", "c_12_months", "old_recent_sale", "recent"]);
  expect(total("lnk_a")).toBe(before);
  expect(sq.prepare("SELECT archived_clicks FROM referral_links WHERE id = 'lnk_a'").get()).toEqual({ archived_clicks: 4 });
  expect(await service.pruneOldClicks(db, now)).toEqual({ deleted: 0 });
});
