/**
 * GitHub issues #31 and #38: the server and browser SDKs follow the same consent rule as of.js, and a click sent
 * from a server carries the visitor's own browser and country in the body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenFiliateServer } from "../sdks/sdk-server/src/index.js";
import { createOpenFiliateClient } from "../sdks/sdk-web/src/index.js";

const DAY = 86_400;

describe("withTrackingCookie", () => {
  const setup = (reply: Record<string, unknown> = {}) => {
    const sent: Array<{ path: string; body: Record<string, unknown> }> = [];
    const of = new OpenFiliateServer({
      secretKey: "of_sk_live_x",
      baseUrl: "https://api.example.test",
      fetchImpl: (async (url: string, init: RequestInit) => {
        sent.push({ path: new URL(url).pathname, body: JSON.parse(String(init.body)) });
        return Response.json(reply);
      }) as unknown as typeof fetch,
    });
    const visit = async (url: string, options: Parameters<OpenFiliateServer["withTrackingCookie"]>[2] = {}) => {
      let seen: { clickId: string | null; couponCode: string | null } | null = null;
      const req = new Request(url, { headers: { "User-Agent": "Mozilla/5.0 (iPhone)" } });
      const res = await of.withTrackingCookie(req, async (_r, a) => ((seen = a), new Response("ok")), options);
      return { cookies: res.headers.getSetCookie().map((c) => c.split("=")[0]), seen: seen!, res };
    };
    return { sent, visit };
  };

  it("sets no cookie while of_c=1 is in the address, unless consent is given", async () => {
    const { visit } = setup();
    const url = "https://shop.test/?of_cid=clk_abcdef&of_w=30&of_c=1";
    const asked = await visit(url);
    expect(asked.cookies).toEqual([]);
    expect(asked.seen.clickId).toBe("clk_abcdef");
    expect((await visit(url, { consentGiven: true })).cookies).toEqual(["_of_clk", "_of_clk_js", "_of_fclk"]);
    expect((await visit("https://shop.test/?of_cid=clk_abcdef&of_w=30")).cookies).toContain("_of_clk");
  });

  it("sets no cookie for a promo code when the API says consent is needed", async () => {
    const { visit, sent } = setup({ valid: true, code: "MAYA20", clickId: "clk_promo1", cookieWindowDays: 45, consentRequired: true });
    const asked = await visit("https://shop.test/?promo=maya20", { visitorCountry: "DE" });
    expect(sent[0]).toMatchObject({ path: "/v1/sdk/coupons/validate", body: { visitorCountry: "DE" } });
    expect(asked.cookies).toEqual([]);
    expect(asked.seen).toEqual({ clickId: "clk_promo1", couponCode: "MAYA20" });
    const given = await visit("https://shop.test/?promo=maya20", { visitorCountry: "DE", consentGiven: true });
    expect(given.cookies).toContain("_of_cpn");
    expect(given.res.headers.get("Set-Cookie")).toContain(`Max-Age=${45 * DAY}`);
  });

  it("does not report a visit from a short link that says to ask first, until consent is given", async () => {
    const { visit, sent } = setup({ clickId: "clk_abcdef", cookieWindowDays: 30 });
    const url = "https://shop.test/?via=alex&of_w=30&of_c=1&of_l=lnk_abc";
    const asked = await visit(url);
    expect(sent).toEqual([]);
    expect(asked.cookies).toEqual([]);
    const given = await visit(url, { consentGiven: true });
    expect(sent[0]!.body).toMatchObject({ handle: "alex", consent: true, landingUrl: url });
    expect(given.cookies).toContain("_of_clk");
  });

  it("sends the visitor's browser in the body: the API ignores the header of a server call", async () => {
    const { visit, sent } = setup({ clickId: "clk_abcdef", cookieWindowDays: 30 });
    await visit("https://shop.test/?via=alex");
    expect(sent[0]).toMatchObject({ path: "/v1/sdk/clicks", body: { handle: "alex", userAgent: "Mozilla/5.0 (iPhone)" } });
  });
});

describe("sdk-web", () => {
  let jar: Map<string, { v: string; maxAge: number }>;
  let store: Map<string, string>;
  beforeEach(() => {
    jar = new Map();
    store = new Map();
    vi.stubGlobal("document", {
      referrer: "",
      get cookie() {
        return [...jar].map(([k, c]) => `${k}=${c.v}`).join("; ");
      },
      set cookie(raw: string) {
        const [, k, v] = raw.match(/^([^=]+)=([^;]*)/)!;
        const maxAge = Number(raw.match(/Max-Age=(\d+)/)![1]);
        if (maxAge) jar.set(k, { v, maxAge });
        else jar.delete(k);
      },
    });
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const open = (url: string, reply: Record<string, unknown> = {}, config: Partial<Parameters<typeof createOpenFiliateClient>[0]> = {}) => {
    vi.stubGlobal("location", new URL(url));
    vi.stubGlobal("fetch", async () => Response.json(reply));
    return createOpenFiliateClient({ publishableKey: "of_pk_live_x", endpoint: "https://api.example.test", ...config });
  };
  const nothingStored = () => expect([...jar.keys(), ...store.keys()]).toEqual([]);

  it("keeps a click in memory until consent when the API asks for it, then stores it for the program's window", async () => {
    const of = open("https://shop.test/", { clickId: "clk_web001", cookieWindowDays: 90, consentRequired: true });
    await of.trackClick({ handle: "maya" });
    nothingStored();
    expect(of.getClickId()).toBe("clk_web001");
    of.setConsent(true);
    expect(jar.get("_of_clk")).toEqual({ v: "clk_web001", maxAge: 90 * DAY });
    expect(jar.get("_of_fclk")).toEqual({ v: "clk_web001", maxAge: 90 * DAY });
  });

  it("does the same for a promo code", async () => {
    const reply = { valid: true, code: "MAYA20", clickId: "clk_web002", cookieWindowDays: 14, consentRequired: true };
    const of = open("https://shop.test/", reply);
    await of.applyCoupon("maya20");
    nothingStored();
    expect(of.getCoupon()).toBe("MAYA20");
    of.setConsent(true);
    expect(jar.get("_of_cpn")).toEqual({ v: "MAYA20", maxAge: 14 * DAY });
    expect(jar.get("_of_clk")).toEqual({ v: "clk_web002", maxAge: 14 * DAY });
    // A yes given on this page is not taken back by a later answer.
    await of.applyCoupon("maya20");
    expect(jar.has("_of_cpn")).toBe(true);
  });

  it("waits for consent when a partner link says so (of_c=1)", () => {
    const of = open("https://shop.test/?of_cid=clk_web003&of_c=1");
    of.setClickId("clk_web003", 30);
    nothingStored();
    of.setConsent(true);
    expect(jar.has("_of_clk")).toBe(true);
  });

  it("sends nothing about a visit from a short link that says to ask first, and reports it after a yes", async () => {
    const url = "https://shop.test/?via=maya&of_c=1&of_l=lnk_abc";
    const of = open(url);
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ clickId: "clk_web009", cookieWindowDays: 45 });
    });
    expect(await of.trackClick({ handle: "maya" })).toMatchObject({ clickId: null, consentRequired: true });
    of.setConsent(false);
    expect(sent).toEqual([]);
    vi.stubGlobal("location", new URL("https://shop.test/checkout"));
    of.setConsent(true);
    await vi.waitFor(() => expect(jar.get("_of_clk")).toEqual({ v: "clk_web009", maxAge: 45 * DAY }));
    of.setConsent(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ handle: "maya", consent: true, landingUrl: url });
  });

  it("empties the browser when consent is denied, and keeps the rest of the window when it is given again", async () => {
    const of = open("https://shop.test/", { clickId: "clk_web004", cookieWindowDays: 60 });
    await of.trackClick({ handle: "maya" });
    of.setCoupon("MAYA20", 7);
    expect(jar.size).toBe(3);
    of.setConsent(false);
    nothingStored();
    expect([of.getClickId(), of.getCoupon()]).toEqual(["clk_web004", "MAYA20"]);
    of.setConsent(true);
    expect(jar.get("_of_clk")?.maxAge).toBe(60 * DAY);
    expect(jar.get("_of_cpn")?.maxAge).toBe(7 * DAY);
  });

  it("gives an id read from the browser only the days it had left", () => {
    store.set("_of_clk", JSON.stringify({ id: "clk_web005", exp: Date.now() + 5 * DAY * 1000 }));
    const of = open("https://shop.test/");
    of.setConsent(true);
    expect(jar.get("_of_clk")?.maxAge).toBeLessThanOrEqual(5 * DAY);
  });
});
