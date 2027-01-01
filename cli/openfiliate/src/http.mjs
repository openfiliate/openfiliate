/**
 * Authenticated API client: adds the credential and test/live mode, refreshes OAuth tokens before
 * they expire (and once more on a 401), and turns API errors into CliErrors with next steps.
 */
import { assertSecureUrl, loadConfig, profileOriginMismatchError, updateProfile, withConfigLock } from "./config.mjs";
import { CliError, EXIT, redact } from "./output.mjs";
import { refreshTokens, tokensToAuth } from "./oauth.mjs";
import { VERSION } from "./version.mjs";

const REFRESH_SKEW_MS = 60_000;

export function userAgent() {
  return `openfiliate-cli/${VERSION} node/${process.versions.node}`;
}

export function requireAuth(ctx) {
  if (!ctx.auth && ctx.authBlockedBy) throw profileOriginMismatchError(ctx.authBlockedBy, ctx.apiUrl);
  if (!ctx.auth) {
    throw new CliError("You are not signed in", {
      exitCode: EXIT.AUTH,
      code: "not_signed_in",
      hint: "Run `openfiliate login` (browser) or set OPENFILIATE_API_KEY=of_sk_test_… (CI).",
    });
  }
}

function tokenEndpointFor(ctx) {
  return (ctx.auth && ctx.auth.tokenEndpoint) || `${ctx.apiUrl}/control/oauth/token`;
}

/**
 * Refreshes the OAuth access token and stores the rotated pair. A refresh token works once, so commands running
 * at the same time take turns: the first one renews, the others pick up the tokens it saved.
 */
export async function refreshAuth(io, ctx) {
  if (!ctx.auth || ctx.auth.type !== "oauth" || !ctx.auth.refreshToken) {
    throw new CliError("Your session has expired", { exitCode: EXIT.AUTH, code: "session_expired", hint: "Run `openfiliate login` again." });
  }
  if (ctx.authSource !== "profile") return renew(io, ctx);
  return withConfigLock(io, async () => {
    const saved = loadConfig(io).profiles[ctx.profile]?.auth;
    if (saved?.type === "oauth" && saved.refreshToken && saved.refreshToken !== ctx.auth.refreshToken) {
      ctx.auth = saved;
      if (!saved.expiresAt || saved.expiresAt - io.now() > REFRESH_SKEW_MS) return saved;
    }
    return renew(io, ctx);
  });
}

async function renew(io, ctx) {
  const auth = ctx.auth;
  const endpoint = tokenEndpointFor(ctx);
  assertSecureUrl(endpoint);
  const body = await refreshTokens(io, endpoint, auth.refreshToken, auth.resource);
  const next = {
    ...auth,
    ...tokensToAuth(body, io.now(), auth.scope),
    tokenEndpoint: auth.tokenEndpoint,
    revocationEndpoint: auth.revocationEndpoint,
    userinfoEndpoint: auth.userinfoEndpoint,
    resource: auth.resource,
  };
  if (!next.resource) delete next.resource;
  if (!next.orgId) next.orgId = auth.orgId || null;
  if (!next.refreshToken) next.refreshToken = auth.refreshToken;
  ctx.auth = next;
  if (ctx.authSource === "profile") updateProfile(io, ctx.profile, { auth: next });
  return next;
}

export function authHeaders(ctx) {
  const headers = {};
  if (!ctx.auth) return headers;
  if (ctx.auth.type === "oauth") {
    headers.Authorization = `Bearer ${ctx.auth.accessToken}`;
    // OAuth tokens are not bound to a mode; the header picks test data. Keys carry their own mode.
    if (ctx.mode === "test") headers["X-OpenFiliate-Env"] = "test";
    if (ctx.auth.orgId) headers["X-OpenFiliate-Org"] = ctx.auth.orgId;
    // For teammates with access to some programs only: which one this is about.
    if (ctx.programId) headers["X-OpenFiliate-Program"] = ctx.programId;
  } else {
    headers.Authorization = `Bearer ${ctx.auth.key}`;
  }
  return headers;
}

export function buildUrl(ctx, path, query) {
  let url;
  if (/^https?:\/\//i.test(path)) {
    url = new URL(path);
    if (url.host !== new URL(ctx.apiUrl).host) {
      throw new CliError(`Refusing to send your credentials to another host (${url.host})`, {
        exitCode: EXIT.USAGE,
        code: "foreign_host",
        hint: `Pass a path such as /v1/programs; requests go to ${ctx.apiUrl}.`,
      });
    }
  } else {
    url = new URL(`${ctx.apiUrl}${path.startsWith("/") ? "" : "/"}${path}`);
  }
  for (const [k, v] of Object.entries(query || {})) {
    if (v === undefined || v === null || v === "") continue;
    url.searchParams.set(k, String(v));
  }
  return url.toString();
}

const KNOWN_HINTS = {
  not_signed_in: "Run `openfiliate login`.",
  invalid_api_key: "Check the key, or run `openfiliate login` again.",
  invalid_oauth_token: "Run `openfiliate login` again.",
  invalid_token: "Run `openfiliate login` again.",
  forbidden_insufficient_scope:
    "Sign in again with the scope it names, e.g. `openfiliate login --scopes \"workspace:write developers:write\"`, or use an API key that has it.",
  insufficient_api_key_scope: "Create a key with that scope in the console (Developers → API keys) or with `openfiliate keys create`.",
  forbidden_insufficient_role: "Your role in this workspace does not allow this. Ask a workspace owner.",
  forbidden_program_scope: "This credential is limited to another program. Pass --program <id> for that program.",
  program_not_found: "List programs with `openfiliate programs list` and choose one with `openfiliate programs use <id>`.",
  plan_quota_exceeded: "Upgrade the workspace plan in the console (Billing).",
  not_org_member: "You are no longer a member of this workspace. Run `openfiliate login` and pick another one.",
  rate_limited: "Wait a moment and retry.",
  validation_failed: "Fix the fields listed above and retry.",
};

function extractError(body, status) {
  if (body && typeof body === "object") {
    const e = body.error;
    if (e && typeof e === "object")
      return { code: e.code || `http_${status}`, message: e.message || `HTTP ${status}`, details: e.errors || e.details || e.fields, requestId: e.request_id, docUrl: e.doc_url, nextStep: typeof e.next_step === "string" ? e.next_step : undefined };
    if (typeof e === "string") return { code: e, message: body.error_description || body.message || e };
    if (body.message) return { code: `http_${status}`, message: body.message };
  }
  if (typeof body === "string" && body.trim()) return { code: `http_${status}`, message: body.trim().slice(0, 300) };
  return { code: `http_${status}`, message: `HTTP ${status}` };
}

export function apiError(status, body, method, path, headers) {
  const { code, message, details, requestId: bodyRequestId, docUrl, nextStep } = extractError(body, status);
  const requestId = bodyRequestId || (headers && typeof headers.get === "function" ? headers.get("x-request-id") : null) || undefined;
  let exitCode = EXIT.API;
  if (status === 401) exitCode = EXIT.AUTH;
  else if (status >= 500 || status === 0) exitCode = EXIT.NETWORK;
  // A hint that names the CLI command wins; otherwise the API's own advice.
  let hint = KNOWN_HINTS[code] || nextStep;
  if (!hint && status === 401) hint = "Run `openfiliate login` again (or check OPENFILIATE_API_KEY).";
  if (!hint && status === 404) hint = `Nothing at ${method} ${path} for this workspace/mode. Check the id, the program and --test/--live.`;
  if (!hint && status === 429) hint = KNOWN_HINTS.rate_limited;
  if (!hint && status >= 500) hint = "The server had a problem. Retry; if it persists, see https://status.openfiliate.com.";
  let detailText = "";
  if (Array.isArray(details) && details.length) {
    detailText = ` (${details
      .map((d) => (d && typeof d === "object" ? `${d.field || d.path || "?"}: ${d.message || ""}` : String(d)))
      .join("; ")})`;
  }
  return new CliError(`${redact(message)}${detailText}`, { exitCode, code, status, hint, details: body, requestId, docUrl });
}

export const isRedirect = (status) => status >= 300 && status < 400;

/** Redirects are never followed with credentials attached: report where the server pointed instead. */
export function redirectError(res, url) {
  const location = (res.headers && typeof res.headers.get === "function" && res.headers.get("location")) || "";
  let target = location;
  try {
    if (location) target = new URL(location, url).toString();
  } catch {
    // keep the raw value
  }
  return new CliError(`The server answered with a redirect (HTTP ${res.status})${target ? ` to ${target}` : ""}; it was not followed, so your credentials were not re-sent`, {
    exitCode: EXIT.API,
    code: "unexpected_redirect",
    status: res.status,
    hint: "Check the API URL (`openfiliate whoami`); if the server moved, sign in to the new address with `openfiliate login --url <url>`.",
  });
}

/**
 * Performs one API request.
 * @returns {Promise<{ status: number, headers: Headers, body: any }>}
 */
export async function request(io, ctx, method, path, opts = {}) {
  if (!opts.noAuth) requireAuth(ctx);
  const url = buildUrl(ctx, path, opts.query);
  if (!opts.noAuth) assertSecureUrl(url);
  if (!opts.noAuth && ctx.auth && ctx.auth.type === "oauth" && ctx.auth.expiresAt && ctx.auth.expiresAt - REFRESH_SKEW_MS < io.now()) {
    await refreshAuth(io, ctx);
  }
  const send = async () => {
    const headers = {
      Accept: "application/json",
      "User-Agent": userAgent(),
      ...(opts.noAuth ? {} : authHeaders(ctx)),
      ...(opts.headers || {}),
    };
    let body;
    if (opts.body !== undefined) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    }
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;
    try {
      return await io.fetch(url, { method, headers, body, redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs || 30_000) });
    } catch (err) {
      throw new CliError(`Could not reach ${new URL(url).host} (${err && err.message ? err.message : "network error"})`, {
        exitCode: EXIT.NETWORK,
        code: "network_error",
        hint: "Check your connection and the API URL (`openfiliate whoami`).",
      });
    }
  };
  let res = await send();
  if (res.status === 401 && !opts.noAuth && ctx.auth && ctx.auth.type === "oauth" && ctx.auth.refreshToken && !opts._retried) {
    await refreshAuth(io, ctx);
    res = await send();
  }
  if (isRedirect(res.status) || res.type === "opaqueredirect") throw redirectError(res, url);
  const text = await res.text();
  let parsed = text;
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("json") || /^[[{]/.test(text.trim())) {
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
  }
  if (!res.ok && !opts.allowError) throw apiError(res.status, parsed, method, path, res.headers);
  return { status: res.status, headers: res.headers, body: parsed };
}

export const get = (io, ctx, path, query) => request(io, ctx, "GET", path, { query }).then((r) => r.body);
export const post = (io, ctx, path, body, opts = {}) => request(io, ctx, "POST", path, { ...opts, body }).then((r) => r.body);

/** Unwraps `{ data }` envelopes. */
export function rowsOf(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.data)) return body.data;
  if (body && body.data && typeof body.data === "object") return [body.data];
  return [];
}
