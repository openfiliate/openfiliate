import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {},
  WorkerEntrypoint: class {},
  WorkflowEntrypoint: class {},
}));

// The root workspace has no direct TanStack dependency; use the web app's copy (same instance as router.tsx).
import { createMemoryHistory } from "../packages/web-app/node_modules/@tanstack/react-router";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createOssRouter } from "../packages/web-app/src/router.tsx";
import {
  consolePath,
  OSS_CONSOLE_SECTION_ALIASES,
  OSS_CONSOLE_SECTIONS,
  parseConsolePath,
  resolveConsoleRedirect,
  type ConsoleTarget,
} from "../packages/web-app/src/route-constants.ts";

type Landing = {
  pathname: string;
  search: Record<string, unknown>;
  routeId?: string;
  params: Record<string, string>;
  redirect?: { href: string; replace: boolean };
};

/** Loads `url` in a fresh router (server-style, as in Node) and reports the route or the redirect it produced. */
async function load(url: string): Promise<Landing> {
  const router = createOssRouter(undefined, createMemoryHistory({ initialEntries: [url] }), "en");
  await router.load();
  const result = (router as unknown as { _serverResult?: { type: string; redirect?: { options: { href: string; replace?: boolean } } } })
    ._serverResult;
  const leaf = router.state.matches[router.state.matches.length - 1];
  return {
    pathname: router.state.location.pathname,
    search: router.state.location.search as Record<string, unknown>,
    routeId: leaf?.routeId,
    params: (leaf?.params ?? {}) as Record<string, string>,
    ...(result?.type === "redirect" && result.redirect
      ? { redirect: { href: result.redirect.options.href, replace: Boolean(result.redirect.options.replace) } }
      : {}),
  };
}

/** Follows redirects like the browser router would and returns where the user ends up. */
async function land(url: string): Promise<Landing & { hops: Array<{ href: string; replace: boolean }> }> {
  const hops: Array<{ href: string; replace: boolean }> = [];
  let current = await load(url);
  while (current.redirect && hops.length < 5) {
    hops.push(current.redirect);
    current = await load(current.redirect.href);
  }
  return { ...current, hops };
}

describe("Self-hosted console path-based routes", () => {
  const canonical: Array<[string, string, ConsoleTarget]> = [
    ["/app", "/app/", { section: "overview" }],
    ["/app/programs", "/app/programs", { section: "programs" }],
    ["/app/partners", "/app/partners", { section: "partners" }],
    ["/app/partners/promo-codes", "/app/partners/promo-codes", { section: "partners", partnersView: "codes" }],
    ["/app/partners/briefs", "/app/partners/briefs", { section: "partners", partnersView: "campaigns" }],
    ["/app/partners/bonuses", "/app/partners/bonuses", { section: "partners", partnersView: "vip" }],
    ["/app/partners/aff_123", "/app/partners/$partnerId", { section: "partners", partnerId: "aff_123" }],
    [
      "/app/partners/aff_123/network",
      "/app/partners/$partnerId/$tab",
      { section: "partners", partnerId: "aff_123", partnerTab: "network" },
    ],
    ["/app/orders", "/app/orders", { section: "conversions" }],
    ["/app/payouts", "/app/payouts", { section: "ledger" }],
    ["/app/automations", "/app/automations", { section: "workflows" }],
    ["/app/reports", "/app/reports", { section: "analytics" }],
    ["/app/brand", "/app/brand", { section: "creatives" }],
    ["/app/settings", "/app/settings", { section: "developers" }],
    ["/app/settings/developers", "/app/settings/$sub", { section: "developers", settingsSub: "api" }],
    ["/app/settings/team", "/app/settings/$sub", { section: "developers", settingsSub: "team" }],
    ["/app/settings/migration", "/app/settings/$sub", { section: "developers", settingsSub: "migration" }],
    ["/app/settings/ai", "/app/settings/$sub", { section: "developers", settingsSub: "ai" }],
  ];

  it.each(canonical)("resolves %s to its own route without redirecting", async (url, routeId, target) => {
    const res = await land(url);
    expect(res.hops).toEqual([]);
    expect(res.pathname.replace(/\/$/, "") || "/").toBe(url);
    expect(res.routeId).toBe(routeId);
    expect(parseConsolePath(url)).toEqual(target);
    expect(consolePath(target)).toBe(url);
  });

  it("lets static partner sub-pages win over $partnerId", async () => {
    expect((await land("/app/partners/bonuses")).routeId).toBe("/app/partners/bonuses");
    expect((await land("/app/partners/aff_9/links")).params).toMatchObject({ partnerId: "aff_9", tab: "links" });
  });

  it.each([
    ["/app/ledger", "/app/payouts"],
    ["/app/conversions", "/app/orders"],
    ["/app/workflows", "/app/automations"],
    ["/app/analytics", "/app/reports"],
    ["/app/creatives", "/app/brand"],
    ["/app/developers", "/app/settings"],
    ["/app/api-keys", "/app/settings/developers"],
    ["/app/overview", "/app"],
    ["/app/billing", "/app"],
    ["/app?section=conversions", "/app/orders"],
    ["/app?section=ledger", "/app/payouts"],
    ["/app?partner=aff_7", "/app/partners/aff_7"],
    ["/app?section=partners&partner=aff_7", "/app/partners/aff_7"],
    ["/app/partners?partner=aff_7", "/app/partners/aff_7"],
    ["/app?subtab=team", "/app/settings/team"],
    ["/app?section=developers&subtab=api", "/app/settings/developers"],
    ["/app/developers?subtab=migration", "/app/settings/migration"],
    ["/app/settings?subtab=ai", "/app/settings/ai"],
    ["/?section=ledger", "/app/payouts"],
  ])("redirects %s to %s with replace", async (from, to) => {
    const res = await land(from);
    expect(res.pathname.replace(/\/$/, "") || "/").toBe(to);
    expect(res.search.section).toBeUndefined();
    expect(res.search.partner).toBeUndefined();
    expect(res.search.subtab).toBeUndefined();
    expect(res.hops.length).toBeGreaterThan(0);
    // (Node-only: the server loader may first canonicalize `/`'s search; the console redirect itself replaces.)
    expect(res.hops[res.hops.length - 1]!.replace).toBe(true);
  });

  it("keeps program, env and filters through legacy redirects", async () => {
    const res = await land("/app?section=partners&partner=aff_7&program=prg_1&env=test&range=90d");
    expect(res.pathname).toBe("/app/partners/aff_7");
    expect(res.search).toMatchObject({ program: "prg_1", env: "test", range: "90d" });
    expect(resolveConsoleRedirect("/app/orders", { status: "pending" })).toBeNull();
    expect(resolveConsoleRedirect("/", {})).toBeNull();
  });

  it("maps every alias to a real page and never shadows a canonical slug", () => {
    for (const [alias, target] of Object.entries(OSS_CONSOLE_SECTION_ALIASES)) {
      expect(OSS_CONSOLE_SECTIONS as readonly string[], alias).toContain(target.section);
      expect(parseConsolePath(`/app/${alias}`), alias).toBeNull();
      expect(parseConsolePath(consolePath(target)), alias).toEqual(target);
    }
  });
});

function createMemoryD1(): D1Database {
  const sq = new DatabaseSync(":memory:");
  const stmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => stmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => [],
  });
  return {
    prepare: (sql: string) => stmt(sql),
    exec: async (sql: string) => {
      sq.exec(sql);
      return { count: 1, duration: 0 };
    },
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((st) => st.run())),
  } as unknown as D1Database;
}

describe("Self-host SPA fallback for deep console paths", () => {
  it("serves the console shell for nested /app paths, localized paths and legacy paths", async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const db = createMemoryD1();
    await applyDataPlaneSchema(db);
    const stub = { idFromName: (n: string) => ({ toString: () => n }), get: () => ({}), getByName: () => ({}) } as never;
    const env = {
      DB: db,
      LEDGER_DO: stub,
      COUPON_DO: stub,
      LIVE_DO: stub,
      SIGNING_SECRET: "console_routes_self_host_secret_32bytes!",
      ASSETS: {
        fetch: async () =>
          new Response('<!doctype html><html lang="en"><head><!--__OF_BOOT__--></head><body><div id="root"></div></body></html>', {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    for (const url of [
      "https://aff.acme.io/app/partners/aff_123/payouts",
      "https://aff.acme.io/app/partners/promo-codes?status=active",
      "https://aff.acme.io/app/settings/team",
      "https://aff.acme.io/app/reports?report=subids&range=90d",
      "https://aff.acme.io/ja/app/partners/aff_123/links",
      "https://aff.acme.io/app/ledger",
    ]) {
      const res = await selfHostMod.default.fetch(new Request(url), env as never, ctx);
      expect(res.status, url).toBe(200);
      expect(res.headers.get("Content-Type"), url).toContain("text/html");
      const html = await res.text();
      expect(html, url).toContain('id="of-boot-json"');
      expect(html, url).toContain('"initialSurface":"console"');
    }
  });
});
