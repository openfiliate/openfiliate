/**
 * of.js stores nothing a visitor has not agreed to: promo codes wait for consent like click ids, a denied
 * Google Consent Mode state clears what an earlier page stored, and regional consent defaults count as denied.
 */
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { OF_SCRIPT_BROTLI_BYTES, OF_SCRIPT_MINIFIED } from "../sdks/tracking-script/src/index.js";

// ---------------------------------------------------------------------------------------------
// A minimal browser for the served of.js: cookie jar (with Max-Age), localStorage, fetch recorder,
// window events, and just enough document to find the script tag. Cookies and storage outlive one
// "page" so a second visit sees what the first one stored.
// ---------------------------------------------------------------------------------------------
type Jar = Map<string, { v: string; maxAge: number }>;
type Browser = { jar: Jar; store: Map<string, string> };
const newBrowser = (): Browser => ({ jar: new Map(), store: new Map() });

type PageOpts = {
  url: string;
  attrs?: Record<string, string>;
  clicksReply?: Record<string, unknown>;
  /** JSON replies by API path (e.g. "/v1/sdk/customers/identify"). */
  replies?: Record<string, Record<string, unknown>>;
  failStorage?: boolean;
  /** Cookies kept per domain like a real browser, instead of the simple jar (see `domainCookies`). */
  cookies?: { read: () => string; write: (raw: string) => void };
  gpc?: boolean;
  dataLayer?: unknown[];
  tcfapi?: (cmd: string, v: number, cb: (data: unknown, ok: boolean) => void) => void;
  queue?: unknown[][];
  /** Anchors returned for "a[href]" (checkout links of.js decorates). */
  links?: Array<{ href: string; getAttribute: (k: string) => string | null; hasAttribute: (k: string) => boolean }>;
};

async function openPage(b: Browser, o: PageOpts) {
  const attrs: Record<string, string> = { "data-key": "of_pk_test_abc", "data-endpoint": "https://api.example", ...o.attrs };
  const script = { src: "https://t.example/of.js", getAttribute: (k: string) => attrs[k] ?? null };
  const calls: Array<{ path: string; body: Record<string, any> }> = [];
  const events: Array<{ type: string; detail: any }> = [];
  const intervals: Array<() => void> = [];
  const et = new EventTarget();
  const u = new URL(o.url);
  const document = {
    readyState: "complete",
    referrer: "",
    currentScript: null,
    documentElement: {},
    body: { appendChild: (x: unknown) => x },
    get cookie() {
      if (o.failStorage) throw new Error("cookies blocked");
      if (o.cookies) return o.cookies.read();
      return [...b.jar].map(([k, c]) => `${k}=${c.v}`).join("; ");
    },
    set cookie(raw: string) {
      if (o.failStorage) throw new Error("cookies blocked");
      if (o.cookies) return o.cookies.write(raw);
      const [kv, ...rest] = raw.split(";");
      const [k, v] = [kv!.slice(0, kv!.indexOf("=")), kv!.slice(kv!.indexOf("=") + 1)];
      const maxAge = Number(rest.find((p) => p.startsWith("Max-Age="))?.slice(8) ?? "0");
      if (maxAge <= 0) b.jar.delete(k);
      else b.jar.set(k, { v, maxAge });
    },
    querySelector: (sel: string) => (sel.startsWith("script[data-key") && attrs["data-key"]?.startsWith("of_pk_") ? script : null),
    querySelectorAll: (sel: string) => (sel === "a[href]" ? (o.links ?? []) : []),
    addEventListener: () => {},
    createElement: () => ({}),
  };
  const localStorage = {
    getItem: (k: string) => {
      if (o.failStorage) throw new Error("storage blocked");
      return b.store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (o.failStorage) throw new Error("storage blocked");
      b.store.set(k, v);
    },
    removeItem: (k: string) => b.store.delete(k),
  };
  const ctx: Record<string, unknown> = {
    document,
    location: { href: u.href, search: u.search, hostname: u.hostname, origin: u.origin, protocol: u.protocol },
    navigator: { globalPrivacyControl: o.gpc === true },
    localStorage,
    history: { replaceState: () => {} },
    innerWidth: 1024,
    innerHeight: 768,
    URL,
    URLSearchParams,
    CustomEvent,
    encodeURIComponent,
    decodeURIComponent,
    requestAnimationFrame: () => 0,
    setInterval: (f: () => void) => (intervals.push(f), intervals.length),
    clearInterval: () => {},
    dispatchEvent: (e: CustomEvent) => (events.push({ type: e.type, detail: e.detail }), et.dispatchEvent(e)),
    addEventListener: et.addEventListener.bind(et),
    dataLayer: o.dataLayer,
    __tcfapi: o.tcfapi,
    fetch: async (url: string, init: { body: string }) => {
      const path = new URL(url).pathname;
      calls.push({ path, body: JSON.parse(init.body) });
      const reply = path === "/v1/sdk/clicks" ? (o.clicksReply ?? {}) : (o.replies?.[path] ?? {});
      const res = { json: async () => reply, clone: () => res };
      return res;
    },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.top = ctx;
  if (o.queue) ctx.of = Object.assign(() => {}, { q: o.queue });
  vm.runInNewContext(OF_SCRIPT_MINIFIED, ctx);
  const of = ctx.of as (cmd: string, a1?: unknown, a2?: unknown) => any;
  // Let the async tracking pass (clicks API, coupon) finish: an unsigned conversion resolves right after it.
  await of("conversion", {});
  return { of, calls, events, intervals, ctx };
}

const ck = (b: Browser, k: string) => b.jar.get(k);

const DAY = 86_400;
const ids = (b: Browser) => [...b.jar.keys(), ...b.store.keys()].filter((k) => k.startsWith("_of_")).sort();
const tick = (p: { intervals: Array<() => void> }) => p.intervals.forEach((f) => f());
const validate = (extra: Record<string, unknown> = {}) => ({
  "/v1/sdk/coupons/validate": { valid: true, code: "MAYA20", cookieWindowDays: 45, clickId: "clk_promo01", ...extra },
});

describe("promo code before consent (region needs it, no data-consent on the tag)", () => {
  it("keeps the code and its click in memory until the visitor agrees", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?promo=maya20", replies: validate({ consentRequired: true }) });
    expect(ids(b)).toEqual([]);
    expect(p.of("getCoupon")).toBe("MAYA20");
    expect(p.of("getClickId")).toBe("clk_promo01");
    p.of("consent", "granted");
    expect(ck(b, "_of_cpn")).toEqual({ v: "MAYA20", maxAge: 45 * DAY });
    expect(ck(b, "_of_clk")).toEqual({ v: "clk_promo01", maxAge: 45 * DAY });
  });

  it("still stores it at once where no consent is needed", async () => {
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?promo=MAYA20", replies: validate() });
    expect(ck(b, "_of_cpn")?.v).toBe("MAYA20");
  });

  it("an answer that asks for consent never takes back the consent the visitor already gave on this page", async () => {
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?promo=MAYA20", replies: validate({ consentRequired: true }), queue: [["consent", "granted"]] });
    expect(ck(b, "_of_cpn")?.v).toBe("MAYA20");
    const b2 = newBrowser();
    await openPage(b2, { url: "https://shop.example/?via=maya", clicksReply: { clickId: "clk_ok00001", cookieWindowDays: 30, consentRequired: true }, queue: [["consent", "granted"]] });
    expect(ck(b2, "_of_clk")?.v).toBe("clk_ok00001");
  });

  it("a code without a click that waits for consent keeps the program's window, not 30 days", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?promo=MAYA20", attrs: { "data-consent": "opt-in" }, replies: validate({ clickId: null }) });
    expect(ids(b)).toEqual([]);
    p.of("consent", "granted");
    expect(ck(b, "_of_cpn")).toEqual({ v: "MAYA20", maxAge: 45 * DAY });
  });
});

describe("a page that belongs to a partner (data-partner)", () => {
  const attrs = { "data-partner": "maya" };
  it("credits its visitors like a partner link, under the same consent rule", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/maya", attrs, clicksReply: { clickId: "clk_land001", cookieWindowDays: 20 } });
    expect(p.calls.find((c) => c.path === "/v1/sdk/clicks")?.body).toMatchObject({ handle: "maya" });
    expect(ck(b, "_of_clk")).toEqual({ v: "clk_land001", maxAge: 20 * DAY });
    const eu = newBrowser();
    const q = await openPage(eu, { url: "https://shop.example/maya", attrs, clicksReply: { clickId: "clk_land002", cookieWindowDays: 20, consentRequired: true } });
    expect(ids(eu)).toEqual([]);
    expect(q.of("getClickId")).toBe("clk_land002");
  });

  it("never replaces an earlier click, and a link's own partner comes first", async () => {
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?of_cid=clk_earlier" });
    const again = await openPage(b, { url: "https://shop.example/maya", attrs });
    expect(again.calls.some((c) => c.path === "/v1/sdk/clicks")).toBe(false);
    const other = await openPage(b, { url: "https://shop.example/maya?via=ben", attrs });
    expect(other.calls.find((c) => c.path === "/v1/sdk/clicks")?.body).toMatchObject({ handle: "ben" });
  });
});

describe("Google Consent Mode", () => {
  const gcm = { "data-consent": "gcm" };
  const visit = async (b: Browser) => {
    const p = await openPage(b, {
      url: "https://shop.example/?via=maya",
      attrs: gcm,
      dataLayer: [["consent", "default", { ad_storage: "granted" }]],
      clicksReply: { clickId: "clk_first01", cookieWindowDays: 60 },
    });
    tick(p);
    expect(ck(b, "_of_clk")?.v).toBe("clk_first01");
  };

  it("removes ids an earlier page stored when a later page opens with consent denied", async () => {
    const b = newBrowser();
    await visit(b);
    const p = await openPage(b, { url: "https://shop.example/cart", attrs: gcm, dataLayer: [["consent", "default", { ad_storage: "denied" }]] });
    tick(p);
    expect(ids(b)).toEqual([]);
  });

  it("a banner that confirms the earlier consent a moment later loses neither the latest nor the first click", async () => {
    const b = newBrowser();
    await visit(b);
    const second = await openPage(b, {
      url: "https://shop.example/?via=ben",
      attrs: gcm,
      dataLayer: [["consent", "default", { ad_storage: "granted" }]],
      clicksReply: { clickId: "clk_second2", cookieWindowDays: 10 },
    });
    tick(second);
    const dataLayer: unknown[] = [["consent", "default", { ad_storage: "denied" }]];
    const p = await openPage(b, { url: "https://shop.example/cart", attrs: gcm, dataLayer });
    tick(p);
    expect(ids(b)).toEqual([]);
    dataLayer.push(["consent", "update", { ad_storage: "granted" }]);
    tick(p);
    expect(ck(b, "_of_clk")?.v).toBe("clk_second2");
    expect(ck(b, "_of_fclk")?.v).toBe("clk_first01");
    expect(ck(b, "_of_fclk")!.maxAge).toBeGreaterThan(50 * DAY);
  });

  it("a default denied for some regions counts as denied, whatever default follows it, until an update", async () => {
    const b = newBrowser();
    const dataLayer: unknown[] = [
      ["consent", "default", { ad_storage: "denied", analytics_storage: "denied", region: ["DE", "FR"] }],
      ["consent", "default", { ad_storage: "granted", analytics_storage: "granted" }],
    ];
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_region1", attrs: gcm, dataLayer });
    tick(p);
    expect(ids(b)).toEqual([]);
    dataLayer.push(["consent", "update", { ad_storage: "granted" }]);
    tick(p);
    expect(ck(b, "_of_clk")?.v).toBe("clk_region1");
  });

  it("the order of the two defaults makes no difference, and a region's 'granted' never stands for everybody", async () => {
    const b = newBrowser();
    const p = await openPage(b, {
      url: "https://shop.example/?of_cid=clk_region2",
      attrs: gcm,
      dataLayer: [
        ["consent", "default", { ad_storage: "denied" }],
        ["consent", "default", { ad_storage: "granted", region: ["US"] }],
      ],
    });
    tick(p);
    expect(ids(b)).toEqual([]);
  });

  it("without regions the last default still decides", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_region3", attrs: gcm, dataLayer: [["consent", "default", { ad_storage: "granted" }]] });
    tick(p);
    expect(ck(b, "_of_clk")?.v).toBe("clk_region3");
  });
});

it("the served bundle stays under 4000 bytes", () => {
  expect(OF_SCRIPT_BROTLI_BYTES).toBeLessThan(4000);
});

describe("a partner's short link opened by a visitor who must be asked first", () => {
  const url = "https://shop.example/?via=maya&of_w=30&of_c=1&of_l=lnk_abc&sub1=video7";
  const clicks = (p: { calls: Array<{ path: string; body: Record<string, any> }> }) => p.calls.filter((c) => c.path === "/v1/sdk/clicks").map((c) => c.body);

  it("sends nothing until the visitor agrees, and then reports the visit once", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url, clicksReply: { clickId: "clk_after01", cookieWindowDays: 45 } });
    expect(p.calls).toEqual([]);
    p.of("consent", "granted");
    await p.of("conversion", {});
    expect(clicks(p)).toEqual([expect.objectContaining({ handle: "maya", consent: true, sub1: "video7", landingUrl: url })]);
    expect(ck(b, "_of_clk")).toEqual({ v: "clk_after01", maxAge: 45 * DAY });
    p.of("consent", "granted");
    await p.of("conversion", {});
    expect(clicks(p)).toHaveLength(1);
  });

  it("finds our link's partner also when the tag reads other names, or none", async () => {
    for (const param of ["ref", "none"]) {
      const b = newBrowser();
      const p = await openPage(b, { url, attrs: { "data-param": param }, clicksReply: { clickId: "clk_after09", cookieWindowDays: 30 } });
      expect(p.calls, param).toEqual([]);
      p.of("consent", "granted");
      await p.of("conversion", {});
      expect(clicks(p), param).toEqual([expect.objectContaining({ handle: "maya", consent: true })]);
      expect(ck(b, "_of_clk")?.v, param).toBe("clk_after09");
      // A `via` that isn't from our short link stays the site's own business.
      const other = await openPage(newBrowser(), { url: "https://shop.example/?via=maya", attrs: { "data-param": param } });
      expect(clicks(other), param).toEqual([]);
    }
  });

  it("sends nothing after a no, and still reports a yes given later on the page", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url, clicksReply: { clickId: "clk_after02", cookieWindowDays: 30 } });
    p.of("consent", "denied");
    await p.of("conversion", {});
    expect(p.calls).toEqual([]);
    expect(ids(b)).toEqual([]);
    p.of("consent", "granted");
    await p.of("conversion", {});
    expect(ck(b, "_of_clk")?.v).toBe("clk_after02");
  });

  it("reports at once when the yes was given before the script loaded", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url, queue: [["consent", "granted"]], clicksReply: { clickId: "clk_after03", cookieWindowDays: 30 } });
    expect(clicks(p)).toHaveLength(1);
    expect(ck(b, "_of_clk")?.v).toBe("clk_after03");
  });
});
