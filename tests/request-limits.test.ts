/** What is answered before the database: scanner paths, limits shared by every instance, keys refused again and again. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import {
  clientLimitKey,
  isDatabaseBusyError,
  isRouteTemplatePath,
  isScannerPath,
  isWellKnownSiteFile,
  overSharedLimit,
  RefusedRequests,
  requestLimitKind,
  SHARED_REQUEST_LIMITS,
  type SharedRateLimiter,
} from "../packages/core/src/index.js";
import selfHost from "../apps/self-host/src/index.js";

/** Counts like Cloudflare's binding: refuses once `max` was reached. */
const counter = (max: number) => {
  const seen = new Map<string, number>();
  const limiter: SharedRateLimiter = {
    limit: async ({ key }) => {
      const n = (seen.get(key) ?? 0) + 1;
      if (n <= max) seen.set(key, n);
      return { success: n <= max };
    },
  };
  return { limiter, seen };
};
const from = (ip: string | null, url = "https://app.example/app", init: { method?: string; headers?: Record<string, string> } = {}) =>
  new Request(url, { method: init.method, headers: { ...(ip ? { "CF-Connecting-IP": ip } : {}), ...init.headers } });

describe("scanner paths", () => {
  it("are recognised", () => {
    for (const p of ["/.env", "/.env.production", "/.git/config", "/%2egit/config", "/server.key", "/backup.sql", "/wp-login.php", "/wp-admin/setup-config.php", "/wp-json/batch/v1", "/blog/wp-includes/x.js", "/cgi-bin/test", "/config.toml", "/docker-compose.yml", "/serverless.yaml", "/a/.aws/credentials", "/site.tar.gz", "/kubeconfig", "/id_rsa", "/phpMyAdmin/"])
      expect(isScannerPath(p), p).toBe(true);
  });

  it("never include a page, a file or an API path of ours", () => {
    const ours = [
      "/", "/app", "/portal", "/portal/api/me", "/join/acme", "/acme/portal", "/alex", "/r/alex", "/r/wp-admin", "/robots.txt", "/llms.txt", "/llms-full.txt", "/sitemap.xml", "/rss.xml", "/security.txt",
      "/.well-known/security.txt", "/.well-known/oauth-authorization-server", "/auth.md", "/agent-setup.md", "/skills/x/SKILL.md", "/openapi.json", "/of.js", "/t/of.js", "/favicon.ico", "/site.webmanifest",
      "/media/review/shopify.mp4", "/downloads/openfiliate.zip", "/portal/api/promo-card.svg", "/v1/coupons/SAVE.KEY", "/v1/customers/user.env", "/v1/reports/export.csv", "/100%", "/docs/guides/keys",
    ];
    for (const p of ours) expect(isScannerPath(p), p).toBe(false);
  });

  it("leave unfilled placeholders to a check of their own", () => {
    for (const p of ["/$orgSlug/portal", "/compare/$vendor", "/docs/%24guide", "/portal/$tab"]) {
      expect(isRouteTemplatePath(p), p).toBe(true);
      expect(isScannerPath(p), p).toBe(false);
    }
    for (const p of ["/", "/portal", "/alex", "/r/alex", "/pricing$", "/a$b", "/$5-off", "/v1/coupons/$SAVE", "/control/orgs/$ORG_ID"]) expect(isRouteTemplatePath(p), p).toBe(false);
  });

  it("match no path the API documents", () => {
    const spec = fs.readFileSync(path.resolve(__dirname, "fixtures/oss-route-access.json"), "utf8");
    const routes = [...spec.matchAll(/"(?:path|route)"\s*:\s*"([^"]+)"|"(?:GET|POST|PUT|PATCH|DELETE|ALL) ([^"]+)"/g)].map((m) => (m[1] ?? m[2])!);
    expect(routes.length).toBeGreaterThan(200);
    expect(routes.filter((r) => isScannerPath(r))).toEqual([]);
  });
});

describe("who a limit counts", () => {
  it("is an IPv4 address or the /64 of an IPv6 one", () => {
    expect(clientLimitKey(from("203.0.113.9"))).toBe("203.0.113.9");
    expect(clientLimitKey(from("::ffff:203.0.113.9"))).toBe("203.0.113.9");
    expect(clientLimitKey(from("2001:db8:1:2:aaaa::1"))).toBe("2001:db8:1:2::/64");
    expect(clientLimitKey(from("2001:0db8:0001:0002:bbbb:0:0:7"))).toBe("2001:db8:1:2::/64");
    expect(clientLimitKey(from(null))).toBeNull();
  });

  it("tells backends on Cloudflare Workers apart, and nobody else can claim to be one", () => {
    const worker = (zone: string) => clientLimitKey(from("2a06:98c0:3600::103", undefined, { headers: { "CF-Worker": zone } }));
    expect(worker("a.example")).not.toBe(worker("b.example"));
    expect(clientLimitKey(from("203.0.113.9", undefined, { headers: { "CF-Worker": "a.example" } }))).toBe("203.0.113.9");
  });
});

describe("limits shared by every instance", () => {
  it("sort requests by what they do", () => {
    expect([
      requestLimitKind("GET", "/app"),
      requestLimitKind("POST", "/v1/conversions"),
      requestLimitKind("POST", "/api/auth/sign-in/email"),
      requestLimitKind("POST", "/portal/api/login"),
      requestLimitKind("GET", "/auth/login"),
      requestLimitKind("POST", "/v1/sdk/clicks"),
      requestLimitKind("GET", "/r/alex"),
    ]).toEqual(["read", "change", "sign_in", "sign_in", "read", "tracking", "tracking"]);
  });

  it("refuse an address over its limit, not others; a missing or failing binding refuses nobody", async () => {
    const { limiter } = counter(2);
    const post = (ip: string) => from(ip, "https://app.example/v1/conversions", { method: "POST" });
    const env = { RL_CHANGE: limiter };
    expect([await overSharedLimit(env, post("203.0.113.9")), await overSharedLimit(env, post("203.0.113.9"))]).toEqual([null, null]);
    expect(await overSharedLimit(env, post("203.0.113.9"))).toEqual({ kind: "change", limit: SHARED_REQUEST_LIMITS.change });
    expect(await overSharedLimit(env, post("203.0.113.10"))).toBeNull();
    expect(await overSharedLimit({}, post("203.0.113.9"))).toBeNull();
    expect(await overSharedLimit({ RL_CHANGE: { limit: async () => { throw new Error("down"); } } }, post("203.0.113.9"))).toBeNull();
  });

  it("the configuration declares the same numbers", () => {
    const config = fs.readFileSync(path.resolve(__dirname, "../apps/self-host/cloudflare.config.ts"), "utf8");
    const declared = Object.fromEntries([...config.matchAll(/RL_(\w+): bindings\.rateLimit\(\{ namespace: "\d+", simple: \{ limit: (\d+), period: 60 \} \}\)/g)].map((m) => [m[1]!.toLowerCase(), Number(m[2])]));
    expect(declared).toEqual(SHARED_REQUEST_LIMITS);
    const wrangler = fs.readFileSync(path.resolve(__dirname, "../wrangler.jsonc"), "utf8");
    const same = Object.fromEntries([...wrangler.matchAll(/"name": "RL_(\w+)", "namespace_id": "\d+", "simple": \{ "limit": (\d+), "period": 60 \}/g)].map((m) => [m[1]!.toLowerCase(), Number(m[2])]));
    expect(same).toEqual(SHARED_REQUEST_LIMITS);
  });
});

describe("refused again and again", () => {
  const call = (key: string | null, url = "https://app.example/v1/conversions", ip = "203.0.113.9") => from(ip, url, { method: "POST", headers: key ? { Authorization: `Bearer ${key}` } : {} });

  it("a bad key is paused for a minute; a working key behind the same address goes on", async () => {
    const guard = new RefusedRequests();
    const env = { RL_REFUSED: counter(3).limiter };
    const now = 1_800_000_000_000;
    for (let i = 0; i < 3; i++) await guard.note(env, call("of_sk_live_bad"), "key", now);
    expect(guard.pausedFor(call("of_sk_live_bad"), "/v1/conversions", now)).toBe(0);
    await guard.note(env, call("of_sk_live_bad"), "key", now);
    expect(guard.pausedFor(call("of_sk_live_bad"), "/v1/conversions", now)).toBe(60);
    expect(guard.pausedFor(call("of_sk_live_good"), "/v1/conversions", now)).toBe(0);
    expect(guard.pausedFor(call(null), "/v1/conversions", now)).toBe(0);
    expect(guard.pausedFor(call("of_sk_live_bad"), "/v1/conversions", now + 60_001)).toBe(0);
  });

  it("an instance pauses by itself when the shared limiter never says no, as it did in production", async () => {
    const guard = new RefusedRequests();
    const now = 1_800_000_000_000;
    const bad = call("of_sk_test_bad");
    for (const env of [{ RL_REFUSED: counter(1000).limiter }, {}]) {
      const g = new RefusedRequests();
      for (let i = 0; i < 4; i++) await g.note(env, bad, "key", now + i);
      expect(g.pausedFor(bad, "/v1/programs", now + 4)).toBe(0);
      await g.note(env, bad, "key", now + 4);
      expect(g.pausedFor(bad, "/v1/programs", now + 4)).toBe(60);
    }
    // Four a minute, minute after minute, is a mistake in a cron job, not a flood.
    for (let i = 0; i < 20; i++) await guard.note({}, bad, "key", now + i * 15_001);
    expect(guard.pausedFor(bad, "/v1/programs", now + 20 * 15_001)).toBe(0);
  });

  it("an app with an expired access token keeps getting the 401 that makes it fetch a new one", async () => {
    const guard = new RefusedRequests();
    for (let i = 0; i < 50; i++) await guard.note({ RL_REFUSED: counter(0).limiter }, call("of_oat_expired"), "key");
    expect(guard.pausedFor(call("of_oat_expired"), "/v1/programs")).toBe(0);
  });

  it("a limiter that fails stops nobody, and the log says so once a minute", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken: SharedRateLimiter = { limit: async () => { throw new Error("binding unavailable"); } };
    vi.useFakeTimers({ now: Date.now() + 3_600_000 });
    for (let i = 0; i < 3; i++) expect(await overSharedLimit({ RL_READ: broken }, from("203.0.113.9"))).toBeNull();
    vi.advanceTimersByTime(60_000);
    await overSharedLimit({ RL_READ: broken }, from("203.0.113.9"));
    vi.useRealTimers();
    expect(warn.mock.calls.filter((c) => String(c[0]).includes("rate_limiter_failed"))).toHaveLength(2);
    warn.mockRestore();
  });

  it("a provider's webhooks are never paused, nor counted", async () => {
    const guard = new RefusedRequests();
    const { limiter, seen } = counter(0);
    const hook = call("x", "https://app.example/v1/ingest/stripe/tok");
    await guard.note({ RL_REFUSED: limiter }, hook, "key");
    expect(seen.size).toBe(0);
    expect(guard.pausedFor(hook, "/v1/ingest/stripe/tok")).toBe(0);
  });

  it("links and tracking keep working for others behind a scanner's address", async () => {
    const guard = new RefusedRequests();
    await guard.note({ RL_REFUSED: counter(0).limiter }, from("203.0.113.9", "https://app.example/.env"), "scan");
    expect(guard.pausedFor(from("203.0.113.9"), "/admin")).toBeGreaterThan(0);
    for (const p of ["/r/alex", "/t/of.js", "/_of/sdk/clicks"]) expect(guard.pausedFor(from("203.0.113.9"), p), p).toBe(0);
  });
});

describe("files every website is asked for", () => {
  it("are told apart from what only a scanner wants", () => {
    for (const p of ["/favicon.png", "/apple-touch-icon-precomposed.png", "/apple-touch-icon-120x120.png", "/sitemap.xml", "/sitemap_index.xml", "/ads.txt", "/app-ads.txt", "/llms.txt", "/manifest.json", "/security.txt"])
      expect([p, isWellKnownSiteFile(p), isScannerPath(p)]).toEqual([p, true, false]);
    for (const p of ["/licensor.js", "/config.json", "/asset-manifest.json", "/js/favicon.png", "/wlwmanifest.xml", "/.env"]) expect(isWellKnownSiteFile(p), p).toBe(false);
  });
});

describe("a busy database", () => {
  it("is told apart from a bug", () => {
    for (const m of ["D1 DB is overloaded. Requests queued for too long.", "D1_ERROR: D1 DB is overloaded. Too many requests queued.", "D1_ERROR: Network connection lost.", "D1 DB storage operation exceeded timeout which caused object to be reset.", "Durable Object is overloaded. Too many requests for the same object within a 10 second window."])
      expect(isDatabaseBusyError(new Error(m)), m).toBe(true);
    for (const m of ["D1_ERROR: no such column: x", "UNIQUE constraint failed: orgs.id", "Cannot read properties of null", "Insufficient sub-ledger balance"]) expect(isDatabaseBusyError(new Error(m)), m).toBe(false);
  });
});

describe("the self-hosted Worker", () => {
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as never;
  // Any use of a binding other than the limiters throws: nothing here may reach the database.
  const env = (limiters: object) => new Proxy(limiters, { get: (t, k) => { if (k in t) return (t as never)[k]; if (String(k).startsWith("RL_")) return undefined; throw new Error(`used ${String(k)}`); } }) as never;

  it("answers scanner paths and an address over its limit without the database", async () => {
    expect((await selfHost.fetch(from("203.0.113.9", "https://aff.example/.env"), env({}), ctx)).status).toBe(404);
    const res = await selfHost.fetch(from("203.0.113.9", "https://aff.example/v1/conversions", { method: "POST" }), env({ RL_CHANGE: counter(0).limiter }), ctx);
    expect([res.status, res.headers.get("Retry-After"), ((await res.json()) as { error: { code: string } }).error.code]).toEqual([429, "60", "rate_limited"]);
  });
});
