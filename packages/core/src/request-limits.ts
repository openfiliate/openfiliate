/**
 * What a Worker checks before a request reaches the database: paths only a scanner asks for, and limits per
 * address that every running instance of the Worker shares (Cloudflare's rate limiting binding). Counting in
 * memory alone gives each instance its own count.
 */

/** File types no page, script or API of ours has: backups, keys, configuration, server scripts. */
const PROBE_FILE =
  /\.(?:php\d?|phtml|aspx?|jspx?|cgi|cfm|env|bak|backup|old|orig|save|swp|sql|sqlite3?|db|mdb|pem|key|p12|pfx|crt|ini|conf|cfg|config|properties|toml|ya?ml|log|htaccess|htpasswd|tar|t?gz|bz2|rar|7z)$/i;

/** Names without a file type that only a scanner asks for. */
const PROBE_NAME = /^\/(?:kubeconfig|id_(?:rsa|dsa|ecdsa|ed25519)|phpmyadmin|phpinfo|server-status)\/?$/i;

/** Left alone by the checks below: an ID or a code in these may contain anything. */
const API_PATH = /^\/(?:v1|_of|control|api|portal\/api|assets)\//;

/**
 * A request that only a scanner makes: `/.env`, `/.git/config`, `/server.key`, `/wp-admin/…`, `/wp-json/…`. Such a path is
 * answered before any database is asked: a scan of every domain of one workspace once used up the database for
 * everyone. API paths are left alone, as an ID or code in them may contain anything.
 */
export function isScannerPath(pathname: string): boolean {
  if (API_PATH.test(pathname)) return false;
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Not valid percent-encoding: judged as it was sent.
  }
  if (/\/\.(?!well-known(?:\/|$))/i.test(path)) return true;
  if (/^\/(?:[^/]+\/)?(?:wp-(?:admin|includes|content|json)|cgi-bin)\//i.test(path)) return true;
  if (PROBE_NAME.test(path)) return true;
  return PROBE_FILE.test(path);
}

/**
 * Files that browsers, search engines and ad networks ask every website for by themselves. Having none is normal, so
 * asking isn't held against an address: a crawler that wants the sitemap of each of a workspace's domains is no scanner.
 */
export const isWellKnownSiteFile = (pathname: string): boolean =>
  /^\/(?:favicon\.(?:ico|png|svg|gif)|apple-touch-icon(?:-[\w-]+)?\.png|sitemap[\w-]*\.xml|(?:app-)?ads\.txt|llms(?:-full)?\.txt|humans\.txt|security\.txt|manifest\.(?:json|webmanifest)|browserconfig\.xml)$/i.test(pathname);

/**
 * An address with an unfilled placeholder, such as `/$orgSlug/portal` or `/compare/$vendor`. Crawlers read those
 * names in our scripts and ask for them on every brand's domain. No page, link or code of ours has one, so the
 * answer needs no database. Search engines do it too, so it isn't held against the address that asks.
 */
export const isRouteTemplatePath = (pathname: string): boolean => /\/(?:\$|%24)[a-z]/i.test(pathname) && !API_PATH.test(pathname);

/** Requests made by any Cloudflare Worker come from this network, whoever owns the Worker. */
const WORKERS_NETWORK = "2a06:98c0:3600:";

/**
 * Who a limit counts: an IPv4 address, or the /64 network of an IPv6 address (one connection has all of it).
 * Backends that run on Cloudflare Workers share one address, so they are told apart by the zone Cloudflare
 * names in `CF-Worker`. That header counts only from there: anyone else could make it up.
 */
export function clientLimitKey(request: Request): string | null {
  const ip = (request.headers.get("CF-Connecting-IP") ?? "").trim().toLowerCase();
  if (!ip) return null;
  if (!ip.includes(":")) return ip;
  if (/^::ffff:\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip.slice(7);
  const [left = "", right] = ip.split("%")[0]!.split("::");
  const head = left ? left.split(":") : [];
  const tail = right ? right.split(":") : [];
  const all = right === undefined ? head : [...head, ...Array.from({ length: Math.max(0, 8 - head.length - tail.length) }, () => "0"), ...tail];
  const network = `${all.slice(0, 4).map((h) => h.replace(/^0+(?=.)/, "") || "0").join(":")}::/64`;
  if (!ip.startsWith(WORKERS_NETWORK)) return network;
  return `${network}|${(request.headers.get("CF-Worker") ?? "").trim().toLowerCase().slice(0, 100)}`;
}

/** Cloudflare's rate limiting binding. Its counts reach other instances late, so a short burst passes it. */
export interface SharedRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export type RequestLimitKind = "sign_in" | "change" | "tracking" | "read";

/** Requests per minute from one address, per kind. The Workers' configuration declares the same numbers. */
export const SHARED_REQUEST_LIMITS: Record<RequestLimitKind | "refused", number> = {
  sign_in: 20,
  change: 600,
  // Shops on a phone network, and brands that forward their visitors' clicks from one server, share an address.
  tracking: 3000,
  read: 1500,
  refused: 30,
};

export interface SharedRequestLimiters {
  RL_SIGN_IN?: SharedRateLimiter;
  RL_CHANGE?: SharedRateLimiter;
  RL_TRACKING?: SharedRateLimiter;
  RL_READ?: SharedRateLimiter;
  RL_REFUSED?: SharedRateLimiter;
}

const BINDING = { sign_in: "RL_SIGN_IN", change: "RL_CHANGE", tracking: "RL_TRACKING", read: "RL_READ" } as const;

export function requestLimitKind(method: string, pathname: string): RequestLimitKind {
  const reads = method === "GET" || method === "HEAD";
  if (/^\/(?:_of|t|v1\/sdk|r)\//.test(pathname)) return "tracking";
  if (reads) return "read";
  if (/\/(?:sign-in|sign-up|signup|login|register|magic-link|forgot-password|forget-password|request-password-reset|reset-password)(?:\/|$)/.test(pathname)) return "sign_in";
  return "change";
}

let limiterFailureLoggedAt = 0;

/** Whether the limiter lets this one pass. A limiter that fails lets it pass; the log says so once a minute. */
async function allowedBy(limiter: SharedRateLimiter, key: string): Promise<boolean> {
  try {
    return (await limiter.limit({ key })).success;
  } catch (err) {
    if (Date.now() - limiterFailureLoggedAt >= 60_000) {
      limiterFailureLoggedAt = Date.now();
      console.warn(JSON.stringify({ message: "rate_limiter_failed", error: err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300) }));
    }
    return true;
  }
}

/**
 * Counts the request against its address's limit. Null: go on. A binding that is missing (local development, an
 * older deployment) or fails never stops a request.
 */
export async function overSharedLimit(env: SharedRequestLimiters, request: Request): Promise<{ kind: RequestLimitKind; limit: number } | null> {
  const key = clientLimitKey(request);
  if (!key || request.method === "OPTIONS") return null;
  const kind = requestLimitKind(request.method, new URL(request.url).pathname);
  const limiter = env[BINDING[kind]];
  if (!limiter) return null;
  return (await allowedBy(limiter, key)) ? null : { kind, limit: SHARED_REQUEST_LIMITS[kind] };
}

/**
 * Webhooks with a signature. A payment provider sends those of every brand from the same few addresses, so no
 * limit per address applies to them; each is checked against its signature instead.
 */
export const isProviderWebhookPath = (pathname: string): boolean => /^\/v1\/(?:ingest|webhooks)\//.test(pathname);

/**
 * The secret key a request presents, as a short fingerprint that can't be turned back into it. Null for any other
 * sign-in: an app whose access token ran out has to see the 401, as that is what makes it fetch a new one.
 */
function secretKeyOf(request: Request): string | null {
  const value = (request.headers.get("Authorization") ?? request.headers.get("X-OpenFiliate-Key") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!value.startsWith("of_sk_")) return null;
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
}

const REFUSED_PAUSE_MS = 60_000;
/**
 * Refusals within a minute after which one instance pauses by itself. The shared limiter alone never did: 150
 * refused calls in 44 seconds, spread over a few instances, stayed below what each of them had seen.
 */
const REFUSED_PER_INSTANCE = { scan: 10, key: 5 } as const;
const REFUSED_MAX_ENTRIES = 4096;

/**
 * An address that keeps asking for what it can't have is answered without the database for a minute: scanner
 * paths (the whole address), and API calls with a secret key that isn't valid (only that key from that address,
 * so a second, working key on the same server goes on).
 */
export class RefusedRequests {
  private readonly pausedUntil = new Map<string, number>();
  private readonly recent = new Map<string, { since: number; count: number }>();

  private keyFor(request: Request, reason: "scan" | "key"): string | null {
    const client = clientLimitKey(request);
    if (!client) return null;
    if (reason === "scan") return `scan:${client}`;
    // Without a key there is nobody to single out: others behind the same address may be fine.
    const credential = secretKeyOf(request);
    return credential ? `key:${client}:${credential}` : null;
  }

  /** Seconds left of the pause, or 0. */
  pausedFor(request: Request, pathname: string, now = Date.now()): number {
    if (isProviderWebhookPath(pathname)) return 0;
    const api = pathname.startsWith("/v1/");
    // Links and tracking go on for everyone else behind a scanner's address.
    if (!api && requestLimitKind(request.method, pathname) === "tracking") return 0;
    const key = this.keyFor(request, api ? "key" : "scan");
    const until = key ? (this.pausedUntil.get(key) ?? 0) : 0;
    return until > now ? Math.ceil((until - now) / 1000) : 0;
  }

  async note(env: SharedRequestLimiters, request: Request, reason: "scan" | "key", now = Date.now()): Promise<void> {
    const key = isProviderWebhookPath(new URL(request.url).pathname) ? null : this.keyFor(request, reason);
    if (!key) return;
    let seen = this.recent.get(key);
    if (!seen || now - seen.since >= REFUSED_PAUSE_MS) seen = { since: now, count: 0 };
    seen.count += 1;
    if (seen.count >= REFUSED_PER_INSTANCE[reason]) {
      this.recent.delete(key);
      this.pause(key, now);
      return;
    }
    makeRoom(this.recent, key);
    this.recent.set(key, seen);
    if (env.RL_REFUSED && !(await allowedBy(env.RL_REFUSED, key))) this.pause(key, now);
  }

  private pause(key: string, now: number): void {
    makeRoom(this.pausedUntil, key);
    this.pausedUntil.set(key, now + REFUSED_PAUSE_MS);
  }
}

/** Drops the oldest entry of a full map, so a scan from many addresses can't fill the memory. */
function makeRoom(map: Map<string, unknown>, key: string): void {
  if (map.size >= REFUSED_MAX_ENTRIES && !map.has(key)) map.delete(map.keys().next().value!);
}

/** The answer of every one of these limits. */
export function tooManyRequestsResponse(opts: { scope: string; retryAfterSeconds: number; message?: string }): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: "rate_limited",
        scope: opts.scope,
        message: opts.message ?? "Too many requests from this network. Wait a minute, then try again.",
        retryAfterSeconds: opts.retryAfterSeconds,
      },
    }),
    { status: 429, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Retry-After": String(opts.retryAfterSeconds) } },
  );
}
