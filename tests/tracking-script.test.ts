import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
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

import { OF_SCRIPT_BROTLI_BYTES, OF_SCRIPT_MINIFIED } from "../sdks/tracking-script/src/index.js";
import { evaluateConversionFraud, signPayloadToken, verifyBalancedLines, type JournalLine } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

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

/**
 * Cookies like a real browser: a host-only cookie and a Domain cookie of the same name are two cookies, the
 * older one is listed first, and a Domain that is a public suffix (or an IP address) is refused.
 */
function domainCookies(refuseDomain: boolean) {
  const jar = new Map<string, string>();
  return {
    jar,
    read: () => [...jar].map(([key, v]) => `${key.split("|")[0]}=${v}`).join("; "),
    write: (raw: string) => {
      const [kv, ...rest] = raw.split(";");
      const domain = rest.find((p) => p.startsWith("Domain="))?.slice(7) ?? "";
      if (domain && refuseDomain) return;
      const key = `${kv!.slice(0, kv!.indexOf("="))}|${domain}`;
      if (Number(rest.find((p) => p.startsWith("Max-Age="))?.slice(8) ?? "1") <= 0) jar.delete(key);
      else jar.set(key, kv!.slice(kv!.indexOf("=") + 1));
    },
  };
}
/** What a server (WordPress plugin, a backend) reads: the first cookie of that name. */
const serverCookie = (c: { read: () => string }, k: string) => c.read().match(`(?:^|; )${k}=([^;]*)`)?.[1];

describe("of.js: first touch, cookie window, events (served bundle)", () => {
  it("keeps the first click in _of_fclk, always stores the latest click, and sends both with identify", async () => {
    const b = newBrowser();
    const p1 = await openPage(b, { url: "https://shop.example/?of_cid=clk_first01&of_w=10" });
    expect(ck(b, "_of_clk")?.v).toBe("clk_first01");
    expect(ck(b, "_of_fclk")?.v).toBe("clk_first01");
    expect(ck(b, "_of_clk")?.maxAge).toBe(10 * 86400);
    expect(p1.events.find((e) => e.type === "openfiliate:attributed")?.detail.clickId).toBe("clk_first01");

    // Last touch (default): the newer click wins, but the first click is never overwritten.
    const p2 = await openPage(b, { url: "https://shop.example/?of_cid=clk_second2&of_w=10" });
    expect(ck(b, "_of_clk")?.v).toBe("clk_second2");
    expect(ck(b, "_of_fclk")?.v).toBe("clk_first01");
    await p2.of("identify", "cus_1");
    expect(p2.calls.at(-1)).toMatchObject({
      path: "/v1/sdk/customers/identify",
      body: { externalId: "cus_1", clickId: "clk_second2", firstClickId: "clk_first01" },
    });

    // of_m in the URL no longer holds the old click: the latest is stored, the server picks by model.
    await openPage(b, { url: "https://shop.example/?of_cid=clk_third33&of_m=first" });
    expect(ck(b, "_of_clk")?.v).toBe("clk_third33");
    // data-attribution=last-touch on the site's tag stops sending the first click.
    const p4 = await openPage(b, { url: "https://shop.example/?of_cid=clk_fourth4&of_m=first", attrs: { "data-attribution": "last-touch" } });
    expect(ck(b, "_of_clk")?.v).toBe("clk_fourth4");
    expect(ck(b, "_of_fclk")?.v).toBe("clk_first01");
    await p4.of("identify", "cus_4");
    expect(p4.calls.at(-1)!.body).toMatchObject({ clickId: "clk_fourth4", firstClickId: null });
  });

  it("the latest click replaces the cookie servers read, whatever domain the older cookie was set on", async () => {
    // Shared domains (*.myshopify.com, *.vercel.app) and IP addresses refuse a Domain cookie.
    const shared = domainCookies(true);
    const b1 = newBrowser();
    await openPage(b1, { url: "https://acme.myshopify.com/?via=maya", clicksReply: { clickId: "clk_sharedA" }, cookies: shared });
    expect(serverCookie(shared, "_of_clk")).toBe("clk_sharedA");
    await openPage(b1, { url: "https://acme.myshopify.com/?via=noah", clicksReply: { clickId: "clk_sharedB" }, cookies: shared });
    expect(serverCookie(shared, "_of_clk")).toBe("clk_sharedB");
    expect(serverCookie(shared, "_of_fclk")).toBe("clk_sharedA");

    // The WordPress plugin sets a host-only cookie on a partner landing page; a later partner link must win.
    const own = domainCookies(false);
    own.write("_of_clk=clk_landing;Path=/;Max-Age=2592000");
    own.write("_of_cpn=OLD20;Path=/;Max-Age=2592000");
    const page = await openPage(newBrowser(), {
      url: "https://www.shop.example/?via=noah&promo=NEW20",
      clicksReply: { clickId: "clk_newlink" },
      replies: { "/v1/sdk/coupons/validate": { valid: true, code: "NEW20", cookieWindowDays: 30 } },
      cookies: own,
    });
    expect(serverCookie(own, "_of_clk")).toBe("clk_newlink");
    expect(serverCookie(own, "_of_cpn")).toBe("NEW20");
    expect([...own.jar.keys()].filter((k) => k.startsWith("_of_clk"))).toEqual(["_of_clk|.shop.example"]);
    page.of("consent", "denied");
    expect(own.jar.size).toBe(0);
  });

  it("a crafted link (fake id + of_m=first + of_w=365) cannot block later partner clicks", async () => {
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?of_cid=clk_attack1&of_m=first&of_w=365" });
    expect(ck(b, "_of_fclk")?.v).toBe("clk_attack1");
    // A real partner click afterwards (from /r, also with of_m=first) is stored as the latest click...
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_legit01&of_m=first&of_w=30" });
    expect(ck(b, "_of_clk")).toEqual({ v: "clk_legit01", maxAge: 30 * 86400 });
    expect(p.of("getClickId")).toBe("clk_legit01");
    // ...and the same through the clicks API (handle param), even when it says first_touch.
    const p2 = await openPage(b, {
      url: "https://shop.example/?via=maya&of_m=first",
      clicksReply: { clickId: "clk_legit02", cookieWindowDays: 30, attributionModel: "first_touch" },
    });
    expect(ck(b, "_of_clk")?.v).toBe("clk_legit02");
    // Both go to the server, which validates them; it reports the fake first click as invalid and of.js drops it.
    const p3 = await openPage(b, { url: "https://shop.example/", replies: { "/v1/sdk/customers/identify": { attributed: true, firstClickInvalid: true } } });
    await p3.of("identify", "cus_9");
    expect(p3.calls.at(-1)!.body).toMatchObject({ clickId: "clk_legit02", firstClickId: "clk_attack1" });
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
    expect(ck(b, "_of_fclk")).toBeUndefined();
    expect(b.store.has("_of_fclk")).toBe(false);
    expect(ck(b, "_of_clk")?.v).toBe("clk_legit02");
    expect(p2.of("getFirstClickId")).toBeNull();
    // The next click becomes the new first click.
    await openPage(b, { url: "https://shop.example/?of_cid=clk_next001" });
    expect(ck(b, "_of_fclk")?.v).toBe("clk_next001");
  });

  it("a valid first click is kept when the server does not flag it", async () => {
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?of_cid=clk_valid01" });
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_valid02", replies: { "/v1/sdk/customers/identify": { attributed: true } } });
    await p.of("identify", "cus_10");
    await new Promise((r) => setTimeout(r, 0));
    expect(ck(b, "_of_fclk")?.v).toBe("clk_valid01");
    expect(p.of("getFirstClickId")).toBe("clk_valid01");
  });

  it("data-attribution=first-touch puts a server-windowed first click on checkout; identify sends latest + first", async () => {
    const b = newBrowser();
    const attrs = { "data-attribution": "first-touch" };
    // A URL click id counts only once the server confirms it (POST /v1/sdk/clicks/confirm).
    const p0 = await openPage(b, {
      url: "https://shop.example/?of_cid=clk_ftfirst&of_w=30",
      attrs,
      replies: { "/v1/sdk/clicks/confirm": { windowSeconds: 20 * 86400 } },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(p0.calls.find((c) => c.path === "/v1/sdk/clicks/confirm")?.body).toEqual({ clickId: "clk_ftfirst" });
    expect(JSON.parse(b.store.get("_of_fclk")!).c).toBe("s");
    expect(ck(b, "_of_fclk")?.maxAge).toBe(20 * 86400);
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_ftlater&of_w=30", attrs });
    // Only the first click is confirmed for its window; a later click only reports the click before it
    // (conversion paths), which never changes which click is credited.
    expect(p.calls.filter((c) => c.path === "/v1/sdk/clicks/confirm").map((c) => c.body)).toEqual([{ clickId: "clk_ftlater", previousClickId: "clk_ftfirst" }]);
    expect(ck(b, "_of_clk")?.v).toBe("clk_ftlater");
    expect(p.of("getClickId")).toBe("clk_ftfirst");
    await p.of("identify", "cus_ft");
    expect(p.calls.at(-1)!.body).toMatchObject({ clickId: "clk_ftlater", firstClickId: "clk_ftfirst" });
    // The clicks API's cookieWindowDays also counts as a server window.
    const b2 = newBrowser();
    await openPage(b2, { url: "https://shop.example/?via=maya", attrs, clicksReply: { clickId: "clk_ftapi01", cookieWindowDays: 14 } });
    const p2 = await openPage(b2, { url: "https://shop.example/?of_cid=clk_ftapi02&of_w=30", attrs });
    expect(p2.of("getClickId")).toBe("clk_ftapi01");
  });

  it("first-touch: an unconfirmed or expired _of_fclk never outranks a valid later click on checkout links", async () => {
    const attrs = { "data-attribution": "first-touch" };
    // Unconfirmed: stored from a bare ?of_cid (no server window).
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?of_cid=clk_unconf1", attrs });
    expect(ck(b, "_of_fclk")?.v).toBe("clk_unconf1");
    const link = { href: "https://acme.myshopify.com/cart", getAttribute: () => "https://acme.myshopify.com/cart", hasAttribute: () => false };
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_later01&of_w=30", attrs, links: [link] });
    expect(p.of("getClickId")).toBe("clk_later01");
    expect(new URL(link.href).searchParams.get("attributes[of_click_id]")).toBe("clk_later01");
    expect(p.of("getFirstClickId")).toBe("clk_unconf1");
    await p.of("identify", "cus_u");
    expect(p.calls.at(-1)!.body).toMatchObject({ clickId: "clk_later01", firstClickId: "clk_unconf1" });
    // Dead: server-windowed but its stored expiry has passed (cookie kept by the browser, storage expired).
    const b2 = newBrowser();
    b2.store.set("_of_fclk", JSON.stringify({ v: "clk_dead001", c: "s", exp: Date.now() - 1000 }));
    b2.jar.set("_of_fclk", { v: "clk_dead001", maxAge: 86400 });
    const p2 = await openPage(b2, { url: "https://shop.example/?of_cid=clk_later02&of_w=30", attrs });
    expect(p2.of("getClickId")).toBe("clk_later02");
    // A forged marker in a cookie alone is not read; only the stored server window counts.
    const b3 = newBrowser();
    b3.jar.set("_of_fclk", { v: "clk_cookie1", maxAge: 86400 });
    const p3 = await openPage(b3, { url: "https://shop.example/?of_cid=clk_later03&of_w=30", attrs });
    expect(p3.of("getClickId")).toBe("clk_later03");
  });

  it("first-touch: a crafted ?of_cid / ?_of_clk + of_w URL is never marked server-confirmed and never outranks a later click", async () => {
    const attrs = { "data-attribution": "first-touch" };
    const link = () => ({ href: "https://acme.myshopify.com/cart", getAttribute: () => "https://acme.myshopify.com/cart", hasAttribute: () => false });
    for (const q of ["of_cid=clk_forged01&of_w=365&of_m=first", "_of_clk=clk_forged01&of_w=365"]) {
      const b = newBrowser();
      // No confirmation from the server (it answers click_not_found): the forged first click is dropped.
      const p1 = await openPage(b, {
        url: `https://shop.example/?${q}`,
        attrs,
        replies: { "/v1/sdk/clicks/confirm": { error: { code: "click_not_found" } } },
      });
      expect(p1.calls.find((c) => c.path === "/v1/sdk/clicks/confirm")?.body).toEqual({ clickId: "clk_forged01" });
      await new Promise((r) => setTimeout(r, 0));
      expect(b.store.has("_of_fclk")).toBe(false);
      // Even if the confirm call never answers, the stored first click carries no server marker.
      const b2 = newBrowser();
      await openPage(b2, { url: `https://shop.example/?${q}`, attrs });
      await new Promise((r) => setTimeout(r, 0));
      expect(JSON.parse(b2.store.get("_of_fclk")!).c ?? null).toBeNull();
      const l = link();
      const p2 = await openPage(b2, { url: "https://shop.example/?of_cid=clk_legit099&of_w=30", attrs, links: [l] });
      expect(p2.of("getClickId")).toBe("clk_legit099");
      expect(new URL(l.href).searchParams.get("attributes[of_click_id]")).toBe("clk_legit099");
    }
    // Last-touch sites never make the extra call.
    const b3 = newBrowser();
    const p3 = await openPage(b3, { url: "https://shop.example/?of_cid=clk_lastt001&of_w=30" });
    expect(p3.calls.some((c) => c.path === "/v1/sdk/clicks/confirm")).toBe(false);
  });

  it("clamps of_w to 1–365 days, and granting consent keeps the click's window (not 30 days)", async () => {
    const b1 = newBrowser();
    await openPage(b1, { url: "https://shop.example/?of_cid=clk_window1&of_w=99999" });
    expect(ck(b1, "_of_clk")?.maxAge).toBe(365 * 86400);
    const b2 = newBrowser();
    await openPage(b2, { url: "https://shop.example/?of_cid=clk_window2&of_w=-4" });
    expect(ck(b2, "_of_clk")?.maxAge).toBe(86400);

    const b3 = newBrowser();
    const p = await openPage(b3, { url: "https://shop.example/?of_cid=clk_window3&of_w=7", attrs: { "data-consent": "opt-in" } });
    expect(b3.jar.size).toBe(0);
    p.of("consent", "granted");
    expect(ck(b3, "_of_clk")).toEqual({ v: "clk_window3", maxAge: 7 * 86400 });
  });

  it("of_c (the server says this visitor's region needs consent) keeps ids in memory until consent", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_eeavis1&of_w=30&of_c=1" });
    expect(b.jar.size).toBe(0);
    expect(b.store.size).toBe(0);
    // Same-page checkout still carries the click.
    expect(p.of("getClickId")).toBe("clk_eeavis1");
    p.of("consent", "granted");
    expect(ck(b, "_of_clk")).toEqual({ v: "clk_eeavis1", maxAge: 30 * 86400 });
    // A script-recorded click whose answer says consentRequired is not stored either.
    const b2 = newBrowser();
    const p2 = await openPage(b2, {
      url: "https://shop.example/?via=maya",
      clicksReply: { clickId: "clk_eeavis2", cookieWindowDays: 30, consentRequired: true },
    });
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
    expect(b2.jar.size).toBe(0);
    expect(p2.of("getClickId")).toBe("clk_eeavis2");
  });

  it("of('consent','denied') clears stored click ids, codes and cookies", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_deny001&promo=SAVE10" });
    expect(ck(b, "_of_clk")).toBeTruthy();
    expect(b.store.has("_of_fclk")).toBe(true);
    expect(p.of("consent", "denied")).toBe(true);
    expect([...b.jar.keys()]).toEqual([]);
    expect([...b.store.keys()]).toEqual([]);
    // While denied on this page, a new click is kept in memory only.
    p.of("coupon", "X");
    expect(b.jar.size).toBe(0);
  });

  it("blocked cookies/storage never make later of() calls reject", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_blocked1", failStorage: true });
    expect(p.of("getClickId")).toBe("clk_blocked1");
    await expect(p.of("identify", "cus_2")).resolves.toBeDefined();
    await expect(p.of("conversion", {})).resolves.toEqual({ rejected: true });
    expect(p.of("consent", "granted")).toBe(true);
  });
});

describe("of.js: consent modes", () => {
  it("data-gpc=respect + Global Privacy Control stores nothing until consent", async () => {
    const b = newBrowser();
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_gpc0001", attrs: { "data-gpc": "respect" }, gpc: true });
    expect(b.jar.size + b.store.size).toBe(0);
    expect(p.of("getClickId")).toBe("clk_gpc0001");
    // Without data-gpc the signal is not read (unchanged behaviour).
    const b2 = newBrowser();
    await openPage(b2, { url: "https://shop.example/?of_cid=clk_gpc0002", gpc: true });
    expect(ck(b2, "_of_clk")?.v).toBe("clk_gpc0002");
  });

  it("data-consent=gcm waits for Google Consent Mode ad_storage/analytics_storage", async () => {
    const b = newBrowser();
    const dataLayer: unknown[] = [["consent", "default", { ad_storage: "denied", analytics_storage: "denied" }]];
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_gcm0001&of_w=5", attrs: { "data-consent": "gcm" }, dataLayer });
    p.intervals.forEach((f) => f());
    expect(b.jar.size).toBe(0);
    dataLayer.push(["consent", "update", { ad_storage: "granted" }]);
    p.intervals.forEach((f) => f());
    expect(ck(b, "_of_clk")).toEqual({ v: "clk_gcm0001", maxAge: 5 * 86400 });
  });

  it("data-consent=tcf stores once TCF purpose 1 is consented", async () => {
    const denied = newBrowser();
    await openPage(denied, {
      url: "https://shop.example/?of_cid=clk_tcf0001",
      attrs: { "data-consent": "tcf" },
      tcfapi: (_c, _v, cb) => cb({ gdprApplies: true, purpose: { consents: {} } }, true),
    });
    expect(denied.jar.size).toBe(0);
    const ok = newBrowser();
    await openPage(ok, {
      url: "https://shop.example/?of_cid=clk_tcf0002",
      attrs: { "data-consent": "tcf" },
      tcfapi: (_c, _v, cb) => setTimeout(() => cb({ gdprApplies: true, purpose: { consents: { 1: true } } }, true), 0),
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(ck(ok, "_of_clk")?.v).toBe("clk_tcf0002");
  });

  it("data-consent=gcm: a later 'denied' withdraws consent and clears the ids; granting again stores them", async () => {
    const b = newBrowser();
    const dataLayer: unknown[] = [["consent", "default", { ad_storage: "denied" }], ["consent", "update", { ad_storage: "granted" }]];
    const p = await openPage(b, { url: "https://shop.example/?of_cid=clk_gcmwd01", attrs: { "data-consent": "gcm" }, dataLayer });
    p.intervals.forEach((f) => f());
    expect(ck(b, "_of_clk")?.v).toBe("clk_gcmwd01");
    expect(b.store.has("_of_fclk")).toBe(true);
    dataLayer.push(["consent", "update", { ad_storage: "denied" }]);
    p.intervals.forEach((f) => f());
    expect(b.jar.size + b.store.size).toBe(0);
    // Still denied: nothing is written again on the next tick.
    p.intervals.forEach((f) => f());
    expect(b.jar.size).toBe(0);
    dataLayer.push(["consent", "update", { ad_storage: "granted" }]);
    p.intervals.forEach((f) => f());
    expect(ck(b, "_of_clk")?.v).toBe("clk_gcmwd01");
  });

  it("data-consent=tcf: purpose 1 withdrawn clears the ids; consent given again stores them", async () => {
    const b = newBrowser();
    let cb: ((data: unknown, ok: boolean) => void) | null = null;
    const p = await openPage(b, {
      url: "https://shop.example/?of_cid=clk_tcfwd01",
      attrs: { "data-consent": "tcf" },
      tcfapi: (_c, _v, f) => (cb = f),
    });
    expect(b.jar.size).toBe(0);
    cb!({ gdprApplies: true, purpose: { consents: { 1: true } } }, true);
    expect(ck(b, "_of_clk")?.v).toBe("clk_tcfwd01");
    cb!({ gdprApplies: true, purpose: { consents: {} } }, true);
    expect(b.jar.size + b.store.size).toBe(0);
    expect(p.of("getClickId")).toBe("clk_tcfwd01"); // kept in memory for this page only
    cb!({ gdprApplies: true, purpose: { consents: { 1: true } } }, true);
    expect(ck(b, "_of_clk")?.v).toBe("clk_tcfwd01");
  });

  it("a queued of('consent','granted') (Shopify embed stub) is applied when of.js loads", async () => {
    const b = newBrowser();
    await openPage(b, { url: "https://shop.example/?of_cid=clk_queue01", attrs: { "data-consent": "opt-in" }, queue: [["consent", "granted"]] });
    expect(ck(b, "_of_clk")?.v).toBe("clk_queue01");
  });
});

describe("of.js: landing URL privacy", () => {
  it("drops the #fragment and sensitive parameters from the recorded landing URL", async () => {
    const b = newBrowser();
    const p = await openPage(b, {
      url: "https://shop.example/p?via=maya&token=t1&email=a%40b.co&password=x&sig=s&session=q&utm_source=yt#access_token=zzz",
      clicksReply: { clickId: "clk_landing1", cookieWindowDays: 30 },
    });
    const click = p.calls.find((c) => c.path === "/v1/sdk/clicks")!;
    expect(click.body.landingUrl).toBe("https://shop.example/p?via=maya&utm_source=yt");
    expect(ck(b, "_of_clk")?.v).toBe("clk_landing1");
  });

  it("the served bundle stays small", () => {
    expect(OF_SCRIPT_BROTLI_BYTES).toBeLessThan(4000);
  });
});

// ---------------------------------------------------------------------------------------------
// Server side: /r passes the program's window and model; tracking text is capped; identify
// credits the first click on first-touch programs.
// ---------------------------------------------------------------------------------------------
function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    prepare: (sql: string) => mkStmt(sql),
    exec: async (sql: string) => (sq.exec(sql), { count: 1, duration: 0 }),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
  } as unknown as D1Database;
}

async function setupApp(attributionModel: "last_touch" | "first_touch") {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const db = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerStub = {
    postTransaction: async (_o: string, _p: string, tx: { txId: string; lines: JournalLine[] }) => {
      verifyBalancedLines(tx.lines);
      return { seq: 1, txId: tx.txId, duplicate: false };
    },
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 1 }),
    listEligiblePayables: async () => [],
  };
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "tracking_script_test_secret_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo({
      fetch: async () => Response.json({}),
      upsertCouponQuota: async () => ({ ok: true }),
      claimWebhookEvent: async (_k: string, cid: string) => ({ claimed: true, conversionId: cid }),
      releaseWebhookEvent: async () => ({ ok: true }),
      redeemCoupon: async () => ({ valid: true, redeemedCount: 1 }),
    }),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: signingSecret,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, execCtx);
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_ts', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
    )
    .bind(now)
    .run();
  const jwt = await signPayloadToken(
    { sub: "adm_ts", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const post = async (path: string, body: unknown, headers: Record<string, string> = H) => {
    const res = await call(path, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
  };
  const prog = await post("/v1/programs", {
    name: "Tracking",
    slug: `tracking-${attributionModel}`,
    currency: "USD",
    primaryLandingUrl: "https://acme.io/pricing",
    defaultRateBps: 2000,
    cookieWindowDays: 45,
    attributionModel,
  });
  expect(prog.status, JSON.stringify(prog.json)).toBe(201);
  const programId = prog.json.data.id as string;
  const mkAff = async (handle: string) => {
    const r = await post("/v1/affiliates", { programId, email: `${handle}@creator.io`, displayName: handle, referralHandle: handle, status: "active" });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const pk = await post("/v1/api-keys", { keyType: "publishable", label: "site", envMode: "live" });
  expect(pk.status).toBeLessThan(300);
  const PK = { "Content-Type": "application/json", Authorization: `Bearer ${pk.json.key}` };
  return { db, env, call, post, programId, mkAff, PK };
}

describe("tracking server side", () => {
  it("/r passes the program's cookie window (of_w) and attribution model (of_m) to the landing page", async () => {
    const t = await setupApp("first_touch");
    const maya = await t.mkAff("maya");
    const link = await t.post("/v1/links", { programId: t.programId, affiliateId: maya, shortSlug: "maya-ft", destinationUrl: "https://acme.io/pricing" });
    expect(link.status, JSON.stringify(link.json)).toBeLessThan(300);
    const r = await t.call("/r/maya-ft?of_w=999&of_m=last");
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get("Location")!);
    expect(loc.searchParams.get("of_cid")).toMatch(/^clk_/);
    // The visitor cannot override the program's values through the short link.
    expect(loc.searchParams.get("of_w")).toBe("45");
    expect(loc.searchParams.get("of_m")).toBe("first");

    const t2 = await setupApp("last_touch");
    const sam = await t2.mkAff("sam");
    await t2.post("/v1/links", { programId: t2.programId, affiliateId: sam, shortSlug: "sam-lt", destinationUrl: "https://acme.io/pricing" });
    const r2 = new URL((await t2.call("/r/sam-lt")).headers.get("Location")!);
    expect(r2.searchParams.get("of_m")).toBe("last");
  });

  it("POST /v1/sdk/clicks/confirm returns only the remaining window of a real, unexpired click of this org/env", async () => {
    const t = await setupApp("first_touch");
    const maya = await t.mkAff("maya");
    await t.post("/v1/links", { programId: t.programId, affiliateId: maya, shortSlug: "maya-cf", destinationUrl: "https://acme.io/pricing" });
    const clickId = new URL((await t.call("/r/maya-cf?of_w=365")).headers.get("Location")!).searchParams.get("of_cid");
    const ok = await t.post("/v1/sdk/clicks/confirm", { clickId }, t.PK);
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(Object.keys(ok.json)).toEqual(["windowSeconds"]);
    // The program's 45-day window, not the of_w in the URL.
    expect(ok.json.windowSeconds).toBeGreaterThan(44 * 86400);
    expect(ok.json.windowSeconds).toBeLessThanOrEqual(45 * 86400);
    // Forged, expired, or without a key: refused.
    expect((await t.post("/v1/sdk/clicks/confirm", { clickId: "clk_forged_by_link" }, t.PK)).status).toBe(404);
    await t.db.prepare("UPDATE attributed_clicks SET expires_at = ? WHERE id = ?").bind(Date.now() - 1000, clickId).run();
    const expired = await t.post("/v1/sdk/clicks/confirm", { clickId }, t.PK);
    expect(expired.status).toBe(404);
    expect(expired.json.error.code).toBe("click_not_found");
    expect((await t.post("/v1/sdk/clicks/confirm", { clickId }, { "Content-Type": "application/json" })).status).toBe(401);
  });

  it("caps landing URL and sub1–sub5 at 2 KB on click ingest and short links", async () => {
    const t = await setupApp("last_touch");
    await t.mkAff("maya");
    const huge = "x".repeat(50_000);
    const res = await t.post("/v1/sdk/clicks", { handle: "maya", landingUrl: `https://acme.io/?utm_campaign=${huge}`, sub1: huge, sub5: huge }, t.PK);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const row = await t.db
      .prepare("SELECT landing_url, sub1, sub5 FROM attributed_clicks WHERE id = ?")
      .bind(res.json.clickId)
      .first<{ landing_url: string; sub1: string; sub5: string }>();
    expect(row!.landing_url.length).toBe(2048);
    expect(row!.sub1.length).toBe(2048);
    expect(row!.sub5.length).toBe(2048);
    // Normal values are stored unchanged.
    const ok = await t.post("/v1/sdk/clicks", { handle: "maya", landingUrl: "https://acme.io/?utm_source=yt", sub1: "yt" }, t.PK);
    const okRow = await t.db.prepare("SELECT landing_url, sub1 FROM attributed_clicks WHERE id = ?").bind(ok.json.clickId).first<{ landing_url: string; sub1: string }>();
    expect(okRow).toEqual({ landing_url: "https://acme.io/?utm_source=yt", sub1: "yt" });

    const maya = (await t.db.prepare("SELECT id FROM affiliates WHERE referral_handle = 'maya'").first<{ id: string }>())!.id;
    await t.post("/v1/links", { programId: t.programId, affiliateId: maya, shortSlug: "maya-cap", destinationUrl: "https://acme.io/pricing" });
    const r = await t.call(`/r/maya-cap?sub2=${"y".repeat(5000)}`);
    const clickId = new URL(r.headers.get("Location")!).searchParams.get("of_cid");
    const rRow = await t.db.prepare("SELECT sub2 FROM attributed_clicks WHERE id = ?").bind(clickId).first<{ sub2: string }>();
    expect(rRow!.sub2.length).toBe(2048);
  });

  it("identify credits firstClickId on a first-touch program, and ignores it on last touch", async () => {
    for (const model of ["first_touch", "last_touch"] as const) {
      const t = await setupApp(model);
      const first = await t.mkAff("first");
      const latest = await t.mkAff("latest");
      const c1 = await t.post("/v1/sdk/clicks", { handle: "first" }, t.PK);
      const c2 = await t.post("/v1/sdk/clicks", { handle: "latest" }, t.PK);
      const idr = await t.post(
        "/v1/sdk/customers/identify",
        { externalId: `cus_${model}`, clickId: c2.json.clickId, firstClickId: c1.json.clickId },
        t.PK,
      );
      expect(idr.status, JSON.stringify(idr.json)).toBeLessThan(300);
      const cust = await t.db.prepare("SELECT affiliate_id FROM customers WHERE external_id = ?").bind(`cus_${model}`).first<{ affiliate_id: string }>();
      expect(cust?.affiliate_id, model).toBe(model === "first_touch" ? first : latest);
    }
  });

  it("identify flags an unknown or expired firstClickId (firstClickInvalid) and still credits the latest click", async () => {
    const t = await setupApp("first_touch");
    const latest = await t.mkAff("latest");
    const first = await t.mkAff("first");
    const c2 = await t.post("/v1/sdk/clicks", { handle: "latest" }, t.PK);
    const bogus = await t.post("/v1/sdk/customers/identify", { externalId: "cus_bogus", clickId: c2.json.clickId, firstClickId: "clk_forged_by_link" }, t.PK);
    expect(bogus.status, JSON.stringify(bogus.json)).toBeLessThan(300);
    expect(bogus.json.firstClickInvalid).toBe(true);
    const cust = await t.db.prepare("SELECT affiliate_id FROM customers WHERE external_id = 'cus_bogus'").first<{ affiliate_id: string }>();
    expect(cust?.affiliate_id).toBe(latest);

    // An expired first click is invalid too.
    const c1 = await t.post("/v1/sdk/clicks", { handle: "first" }, t.PK);
    await t.db.prepare("UPDATE attributed_clicks SET expires_at = ? WHERE id = ?").bind(Date.now() - 1000, c1.json.clickId).run();
    const expired = await t.post("/v1/sdk/customers/identify", { externalId: "cus_exp", clickId: c2.json.clickId, firstClickId: c1.json.clickId }, t.PK);
    expect(expired.json.firstClickInvalid).toBe(true);

    // A valid first click is credited and not flagged.
    const c3 = await t.post("/v1/sdk/clicks", { handle: "first" }, t.PK);
    const ok = await t.post("/v1/sdk/customers/identify", { externalId: "cus_ok", clickId: c2.json.clickId, firstClickId: c3.json.clickId }, t.PK);
    expect(ok.json.firstClickInvalid).toBeUndefined();
    const okCust = await t.db.prepare("SELECT affiliate_id FROM customers WHERE external_id = 'cus_ok'").first<{ affiliate_id: string }>();
    expect(okCust?.affiliate_id).toBe(first);
  });

  it("billing webhooks (e.g. Shopify order with _of_fclk) credit firstClickId on first touch, else clickId", async () => {
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    for (const model of ["first_touch", "last_touch"] as const) {
      const t = await setupApp(model);
      const first = await t.mkAff("first");
      const latest = await t.mkAff("latest");
      const c1 = await t.post("/v1/sdk/clicks", { handle: "first" }, t.PK);
      const c2 = await t.post("/v1/sdk/clicks", { handle: "latest" }, t.PK);
      const svc = new OpenFiliateService(t.env as never, {
        quota: { check: async () => ({ allowed: true }), record: async () => {} },
        fraud: { evaluate: async (x: never) => evaluateConversionFraud(x) },
      } as never);
      vi.spyOn(svc, "dispatchAndLogEmail").mockResolvedValue(undefined as never);
      vi.spyOn(svc, "emitOutboundEvent").mockResolvedValue(undefined as never);
      const ingest =(order: string, firstClickId: string) =>
        svc.ingestBillingEvent(t.db, { orgId: "org_default", envMode: "live" } as never, t.programId, {
          kind: "payment_succeeded",
          provider: "shopify",
          envMode: "live",
          externalEventId: `shp_ord_${order}`,
          externalOrderId: order,
          channel: "web",
          eventKind: "one_time",
          customerExternalId: `shp_cus_${order}`,
          clickId: c2.json.clickId,
          firstClickId,
          currency: "USD",
          grossAmountMinor: 10_000,
          taxAmountMinor: 0,
          storeFeeAmountMinor: 0,
          timestampMs: Date.now(),
        } as never);
      await ingest(`o_${model}`, c1.json.clickId);
      const conv = await t.db.prepare("SELECT affiliate_id FROM conversions WHERE external_order_id = ?").bind(`o_${model}`).first<{ affiliate_id: string }>();
      expect(conv?.affiliate_id, model).toBe(model === "first_touch" ? first : latest);
      // A forged first click never blocks the valid latest click.
      await ingest(`o_forged_${model}`, "clk_forged_by_link");
      const forged = await t.db.prepare("SELECT affiliate_id FROM conversions WHERE external_order_id = ?").bind(`o_forged_${model}`).first<{ affiliate_id: string }>();
      expect(forged?.affiliate_id, model).toBe(latest);
    }
  });

  it("signed browser conversions flag an unknown firstClickId (firstClickInvalid)", async () => {
    const t = await setupApp("first_touch");
    await t.mkAff("maya");
    const clk = await t.post("/v1/sdk/clicks", { handle: "maya" }, t.PK);
    const mint = async (order: string) =>
      (await t.post("/v1/conversions/client-token", { programId: t.programId, externalOrderId: order, customerExternalId: `cus_${order}`, amountMinor: 1000, currency: "USD" })).json
        .signedToken as string;
    const bad = await t.post("/v1/sdk/conversions", { signedToken: await mint("o1"), clickId: clk.json.clickId, firstClickId: "clk_forged_by_link" }, t.PK);
    expect(bad.status, JSON.stringify(bad.json)).toBeLessThan(300);
    expect(bad.json.firstClickInvalid).toBe(true);
    const good = await t.post("/v1/sdk/conversions", { signedToken: await mint("o2"), clickId: clk.json.clickId, firstClickId: clk.json.clickId }, t.PK);
    expect(good.status, JSON.stringify(good.json)).toBeLessThan(300);
    expect(good.json.firstClickInvalid).toBeUndefined();
  });
});
