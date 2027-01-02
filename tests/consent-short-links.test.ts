/**
 * A partner's short link opened by a visitor who must be asked first (consent policy "auto"; EEA, UK, Switzerland):
 * the redirect stores nothing about them, and the site reports the visit once they agree.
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

import { signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

let sq: any;
let call: (method: string, path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: J; location: URL | null }>;
let pid = "";
let affId = "";
let events: J[] = [];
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
    LIVE_DO: wrapDo({ broadcastEvent: async (e: J) => void events.push(e) }),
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
    const to = r.headers.get("Location");
    return { status: r.status, json: ((await r.json().catch(() => null)) ?? {}) as J, location: to ? new URL(to) : null };
  };
  const p1 = await call("POST", "/v1/programs", { name: "One", primaryLandingUrl: "https://one.io", defaultRateBps: 1000 });
  pid = p1.json.data.id;
  H.pk = auth(JSON.stringify(p1.json.keys).match(/of_pk_[A-Za-z0-9_]+/)![0]);
  const aff = await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.io", displayName: "Amy", referralHandle: "amy" });
  affId = aff.json.data.id;
  await call("POST", "/v1/coupons", { programId: pid, affiliateId: aff.json.data.id, code: "AMY20" });
}, 60_000);


const UA = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130 Safari/537.36" };
const rows = () => sq.prepare("SELECT * FROM attributed_clicks ORDER BY clicked_at").all() as J[];
const link = (slug: string) => sq.prepare("SELECT * FROM referral_links WHERE short_slug = ?").get(slug) as J;
const shown = (slug: string) => link(slug).archived_clicks + rows().filter((r) => r.link_id === link(slug).id).length;
const makeLink = async (slug: string, extra: J = {}) => {
  const r = await call("POST", "/v1/links", { programId: pid, affiliateId: affId, shortSlug: slug, destinationUrl: "https://one.io/pricing?plan=pro", ...extra });
  expect(r.status, JSON.stringify(r.json)).toBe(201);
};
const open = (slug: string, country: string, ip: string, query = "") => call("GET", `/r/${slug}${query}`, undefined, { ...UA, "cf-ipcountry": country, "cf-connecting-ip": ip });

describe("short links and consent", () => {
  it("stores nothing about a visitor who hasn't been asked, and counts the visit on the link", async () => {
    await makeLink("amy-ask");
    events = [];
    const r = await open("amy-ask", "DE", "91.1.1.1", "?sub1=video7");
    expect(r.status).toBe(302);
    const q = Object.fromEntries(r.location!.searchParams);
    expect(q).toMatchObject({ plan: "pro", via: "amy", of_c: "1", of_l: link("amy-ask").id, sub1: "video7" });
    expect(q).not.toHaveProperty("of_cid");
    expect(rows()).toEqual([]);
    expect(events).toEqual([]);
    expect(shown("amy-ask")).toBe(1);
  });

  it("refuses to store the visit without a yes, whatever the client is", async () => {
    const at = (await open("amy-ask", "DE", "91.1.1.2")).location!.toString();
    const click = await call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: at }, { ...H.pk, ...UA, "cf-ipcountry": "DE", "cf-connecting-ip": "91.1.1.2" });
    expect(click.status).toBe(200);
    expect(click.json).toMatchObject({ clickId: null, consentRequired: true, banner: { couponCode: "AMY20" } });
    const code = await call("POST", "/v1/sdk/coupons/validate", { code: "AMY20", landingUrl: at }, { ...H.pk, ...UA, "cf-ipcountry": "DE", "cf-connecting-ip": "91.1.1.2" });
    expect(code.json).toMatchObject({ valid: true, code: "AMY20", clickId: null, consentRequired: true });
    expect(rows()).toEqual([]);
    expect(shown("amy-ask")).toBe(2);
  });

  it("stores the visit for its link after a yes, and counts it once", async () => {
    const at = (await open("amy-ask", "FR", "91.1.1.3", "?sub1=video7&sub2=bio")).location!.toString();
    expect(shown("amy-ask")).toBe(3);
    const report = () => call("POST", "/v1/sdk/clicks", { handle: "amy", landingUrl: at, consent: true }, { ...H.pk, ...UA, "cf-ipcountry": "FR", "cf-connecting-ip": "91.1.1.3" });
    const r = await report();
    expect(r.json.clickId).toMatch(/^clk_/);
    expect(r.json).not.toHaveProperty("consentRequired");
    expect(rows()).toEqual([expect.objectContaining({ id: r.json.clickId, link_id: link("amy-ask").id, country_code: "FR", sub1: "video7", sub2: "bio" })]);
    expect(rows()[0]!.landing_url).not.toContain("of_l");
    expect(shown("amy-ask")).toBe(3);
    // The same page load reported twice stays one click.
    expect((await report()).json.clickId).toBe(r.json.clickId);
    expect(shown("amy-ask")).toBe(3);
  });

  it("ignores a link that isn't the partner's", async () => {
    const other = await call("POST", "/v1/affiliates", { programId: pid, email: "bo@creator.io", displayName: "Bo", referralHandle: "bo" });
    expect(other.status).toBe(201);
    const before = shown("amy-ask");
    const r = await call("POST", "/v1/sdk/clicks", { handle: "bo", landingUrl: `https://one.io/?via=bo&of_c=1&of_l=${link("amy-ask").id}`, consent: true }, { ...H.pk, ...UA, "cf-connecting-ip": "91.1.1.4" });
    expect(rows().find((x) => x.id === r.json.clickId)!.link_id).toBeNull();
    expect(shown("amy-ask")).toBe(before);
  });

  it("records other visitors, and all visitors of a program that leaves consent to the site, in the redirect", async () => {
    await makeLink("amy-now");
    const us = await open("amy-now", "US", "8.8.4.4");
    expect(us.location!.searchParams.get("of_cid")).toMatch(/^clk_/);
    expect(us.location!.searchParams.has("of_l")).toBe(false);
    await call("PUT", `/v1/programs/${pid}/guardrails`, { consentPolicy: "site" });
    const de = await open("amy-now", "DE", "91.1.1.5");
    expect(de.location!.searchParams.get("of_cid")).toMatch(/^clk_/);
    expect(de.location!.searchParams.has("of_c")).toBe(false);
    expect(rows().filter((r) => r.link_id === link("amy-now").id)).toHaveLength(2);
    expect(shown("amy-now")).toBe(2);
    await call("PUT", `/v1/programs/${pid}/guardrails`, { consentPolicy: "auto" });
  });

  it("the app page stores nothing either", async () => {
    await makeLink("amy-app", { linkMode: "web_to_app_bridge" });
    const before = rows().length;
    const r = await open("amy-app", "DE", "91.1.1.6");
    expect(r.status).toBe(200);
    expect(rows()).toHaveLength(before);
    expect(shown("amy-app")).toBe(1);
  });
});

describe("site links only", () => {
  const set = (body: J) => call("PUT", `/v1/programs/${pid}/guardrails`, body);
  const refused = { error: { code: "short_links_off" } };

  it("turns short links off everywhere, and back on", async () => {
    await makeLink("amy-old");
    expect((await set({ siteLinksOnly: "yes" })).status).toBe(400);
    expect((await set({ siteLinksOnly: true })).status).toBe(200);
    expect((await call("GET", `/v1/programs/${pid}/guardrails`)).json.data.site_links_only).toBe(1);

    // Links made before: 404, and nothing is counted.
    const before = shown("amy-old");
    for (const country of ["US", "DE"]) {
      const r = await open("amy-old", country, "8.8.8.8");
      expect(r.status).toBe(404);
      expect(r.location).toBeNull();
    }
    expect(shown("amy-old")).toBe(before);

    // None can be made or changed.
    const made = await call("POST", "/v1/links", { programId: pid, affiliateId: affId, shortSlug: "amy-new", destinationUrl: "https://one.io" });
    expect([made.status, made.json]).toMatchObject([409, refused]);
    const changed = await call("PATCH", `/v1/links/${link("amy-old").id}`, { destinationUrl: "https://one.io/other" });
    expect([changed.status, changed.json]).toMatchObject([409, refused]);
    const cy = await call("POST", "/v1/affiliates", { programId: pid, email: "cy@creator.io", displayName: "Cy", referralHandle: "cy" });
    expect(cy.status).toBe(201);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM referral_links WHERE affiliate_id = ?").get(cy.json.data.id)).toMatchObject({ n: 0 });
    expect(JSON.stringify(cy.json)).not.toContain("/r/cy");

    // The partner's portal shows none and says why.
    const portal = { "Content-Type": "application/json", Authorization: `Bearer ${await signPayloadToken({ sub: affId, orgId: "org_default", programId: pid, scope: "portal_session", iat: Date.now(), exp: Date.now() + 3600_000 }, "issue_consent_server_secret_32_bytes!!")}` };
    const me = await call("GET", "/portal/api/me", undefined, portal);
    expect(me.status, JSON.stringify(me.json)).toBe(200);
    expect(me.json.program.siteLinksOnly).toBe(true);
    expect(me.json.links).toEqual([]);
    expect(me.json.affiliate.defaultShortLinkSlug).toBeNull();
    const own = await call("POST", "/portal/api/links", { shortSlug: "amy-mine", destinationUrl: "https://one.io" }, portal);
    expect([own.status, own.json]).toMatchObject([409, refused]);
    expect((await call("GET", "/portal/api/links/stats", undefined, portal)).json.links).toEqual([]);

    expect((await set({ siteLinksOnly: false })).status).toBe(200);
    expect((await open("amy-old", "US", "8.8.8.8")).status).toBe(302);
    expect((await call("GET", "/portal/api/me", undefined, portal)).json.links.length).toBeGreaterThan(0);
  });

  it("isn't possible for a program whose landing page is an app store page", async () => {
    await call("PATCH", `/v1/programs/${pid}`, { primaryLandingUrl: "https://apps.apple.com/app/id123" });
    const r = await set({ siteLinksOnly: true });
    expect([r.status, JSON.stringify(r.json)]).toEqual([400, expect.stringContaining("app store")]);
    await call("PATCH", `/v1/programs/${pid}`, { primaryLandingUrl: "https://one.io" });
    await set({ siteLinksOnly: true });
    expect((await call("PATCH", `/v1/programs/${pid}`, { primaryLandingUrl: "https://apps.apple.com/app/id123" })).status).toBe(400);
    await set({ siteLinksOnly: false });
  });
});
