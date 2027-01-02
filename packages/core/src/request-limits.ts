/**
 * What a Worker checks before a request reaches the database: paths only a scanner asks for, and limits per
 * address that every running instance of the Worker shares (Cloudflare's rate limiting binding). Counting in
 * memory alone gives each instance its own count.
 */

/** File types no page, script or API of ours has: backups, keys, configuration, server scripts. */
const PROBE_FILE =
  /\.(?:php\d?|phtml|aspx?|jspx?|cgi|cfm|env|bak|backup|old|orig|save|swp|sql|sqlite3?|db|mdb|pem|key|p12|pfx|crt|ini|conf|cfg|config|properties|toml|log|htaccess|htpasswd|tar|t?gz|bz2|rar|7z)$/i;

/**
 * A request that only a scanner makes: `/.env`, `/.git/config`, `/server.key`, `/wp-admin/…`. Such a path is
 * answered before any database is asked: a scan of every domain of one workspace once used up the database for
 * everyone. API paths are left alone, as an ID or code in them may contain anything.
 */
export function isScannerPath(pathname: string): boolean {
  if (/^\/(?:v1|_of|control|api|portal\/api|assets)\//.test(pathname)) return false;
  let path = pathname;
  try {
    path = decodeURIComponent(pathname);
  } catch {
    // Not valid percent-encoding: judged as it was sent.
  }
  if (/\/\.(?!well-known(?:\/|$))/i.test(path)) return true;
  if (/^\/(?:[^/]+\/)?(?:wp-(?:admin|includes|content)|cgi-bin)\//i.test(path)) return true;
  return PROBE_FILE.test(path);
}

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

/** Cloudflare's rate limiting binding. */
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
  const ok = await limiter.limit({ key }).then(
    (r) => r.success,
    () => true,
  );
  return ok ? null : { kind, limit: SHARED_REQUEST_LIMITS[kind] };
}

/**
 * Webhooks with a signature. A payment provider sends those of every brand from the same few addresses, so no
 * limit per address applies to them; each is checked against its signature instead.
 */
export const isProviderWebhookPath = (pathname: string): boolean => /^\/v1\/(?:ingest|webhooks)\//.test(pathname);

/** The API key a request presents, as a short fingerprint that can't be turned back into it. */
function credentialOf(request: Request): string | null {
  const value = request.headers.get("Authorization") ?? request.headers.get("X-OpenFiliate-Key") ?? "";
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
  return value ? h.toString(36) : null;
}

const REFUSED_PAUSE_MS = 60_000;

/**
 * An address that keeps asking for what it can't have is answered without the database for a minute: scanner
 * paths (the whole address), and API calls with a key that isn't valid (only that key from that address, so
 * a second, working key on the same server goes on).
 */
export class RefusedRequests {
  private readonly pausedUntil = new Map<string, number>();

  private keyFor(request: Request, reason: "scan" | "key"): string | null {
    const client = clientLimitKey(request);
    if (!client) return null;
    if (reason === "scan") return `scan:${client}`;
    // Without a key there is nobody to single out: others behind the same address may be fine.
    const credential = credentialOf(request);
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
    if (!key || !env.RL_REFUSED) return;
    const ok = await env.RL_REFUSED.limit({ key }).then(
      (r) => r.success,
      () => true,
    );
    if (ok) return;
    if (this.pausedUntil.size >= 4096) this.pausedUntil.delete(this.pausedUntil.keys().next().value!);
    this.pausedUntil.set(key, now + REFUSED_PAUSE_MS);
  }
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
