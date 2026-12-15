/**
 * OAuth 2.1 authorization-code flow with PKCE (S256) on a loopback redirect (RFC 8252), for the
 * first-party public client `openfiliate-cli`.
 *
 * 1. discover endpoints from `/.well-known/oauth-authorization-server`
 * 2. listen on http://127.0.0.1:<random port>/callback
 * 3. open the browser at the authorize URL (state + code_challenge)
 * 4. check `state`, exchange the code with the `code_verifier`
 */
import crypto from "node:crypto";
import http from "node:http";
import { assertSecureUrl, isLoopbackHost, OAUTH_CLIENT_ID } from "./config.mjs";
import { CliError, EXIT } from "./output.mjs";

/**
 * Scopes the CLI asks for by default. `developers:write` is a sensitive scope that is never part
 * of `workspace:write`, so it is requested explicitly: the CLI manages API keys and webhooks
 * (`keys create`, `webhooks create|rotate-secret`, `init` creating keys). `mcp:read`/`mcp:write`
 * are used by the stdio MCP bridge (`mcp stdio`). Pass `--read-only` or `--scopes` for less.
 */
export const DEFAULT_SCOPES = [
  "openid",
  "email",
  "profile",
  "workspace:read",
  "workspace:write",
  "mcp:read",
  "mcp:write",
  "developers:write",
];
export const READ_ONLY_SCOPES = ["openid", "email", "profile", "workspace:read", "mcp:read"];

export function base64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** RFC 7636: 32 random bytes → 43-char verifier; challenge = BASE64URL(SHA256(verifier)). */
export function createPkcePair() {
  const codeVerifier = base64url(crypto.randomBytes(32));
  const codeChallenge = base64url(crypto.createHash("sha256").update(codeVerifier).digest());
  return { codeVerifier, codeChallenge, codeChallengeMethod: "S256" };
}

export function createState() {
  return base64url(crypto.randomBytes(24));
}

export function statesMatch(expected, received) {
  if (typeof expected !== "string" || typeof received !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Reads the authorization server metadata. Endpoints must be HTTPS (or loopback) and on the same
 * host as the API, so a tampered discovery document cannot send codes or tokens elsewhere.
 */
export async function discover(io, apiUrl) {
  const apiHost = new URL(apiUrl).host;
  // RFC 9728: the API's protected-resource metadata names the resource and its authorization server.
  let resource = `${apiUrl}/v1`;
  let asOrigin = apiUrl;
  try {
    const prm = await io.fetch(`${apiUrl}/.well-known/oauth-protected-resource/v1`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (prm.ok) {
      const body = await prm.json().catch(() => null);
      if (body && typeof body.resource === "string" && new URL(body.resource).host === apiHost) resource = body.resource;
      const as = body && Array.isArray(body.authorization_servers) ? body.authorization_servers[0] : null;
      if (typeof as === "string" && new URL(as).host === apiHost) asOrigin = as.replace(/\/+$/, "");
    }
  } catch {
    // fall back to the API origin
  }
  const url = `${asOrigin}/.well-known/oauth-authorization-server`;
  let res;
  try {
    res = await io.fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  } catch (err) {
    throw new CliError(`Could not reach ${apiUrl} (${err && err.message ? err.message : "network error"})`, {
      exitCode: EXIT.NETWORK,
      code: "network_error",
      hint: "Check the URL and your connection. For CI, use an API key: OPENFILIATE_API_KEY=of_sk_test_…",
    });
  }
  if (!res.ok) {
    throw new CliError(`${new URL(apiUrl).host} does not offer browser sign-in (no OAuth server metadata, HTTP ${res.status})`, {
      exitCode: EXIT.AUTH,
      code: "oauth_unavailable",
      hint: "Self-hosted instances sign in with an API key: openfiliate login --url <your-url> --api-key -",
    });
  }
  const meta = await res.json().catch(() => null);
  if (!meta || typeof meta.authorization_endpoint !== "string" || typeof meta.token_endpoint !== "string") {
    throw new CliError("The OAuth server metadata is missing the authorize or token endpoint", { exitCode: EXIT.AUTH, code: "oauth_unavailable" });
  }
  for (const key of ["authorization_endpoint", "token_endpoint", "revocation_endpoint", "userinfo_endpoint", "device_authorization_endpoint"]) {
    if (!meta[key]) continue;
    const u = new URL(meta[key]);
    assertSecureUrl(u.toString());
    if (u.host !== apiHost) {
      throw new CliError(`OAuth ${key} points to another host (${u.host})`, { exitCode: EXIT.AUTH, code: "oauth_untrusted_endpoint" });
    }
  }
  const methods = Array.isArray(meta.code_challenge_methods_supported) ? meta.code_challenge_methods_supported : ["S256"];
  if (!methods.includes("S256")) {
    throw new CliError("The OAuth server does not support PKCE S256", { exitCode: EXIT.AUTH, code: "oauth_unavailable" });
  }
  return { ...meta, resource };
}

/**
 * `resource` (RFC 8707) binds the token to the API (`<api>/v1`, which includes `/v1/mcp`); it is
 * sent on the authorize, code-exchange and refresh requests.
 */
export function buildAuthorizeUrl(meta, { redirectUri, state, codeChallenge, scopes, orgId, programId }) {
  const u = new URL(meta.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", OAUTH_CLIENT_ID);
  u.searchParams.set("redirect_uri", redirectUri);
  u.searchParams.set("scope", scopes.join(" "));
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", codeChallenge);
  u.searchParams.set("code_challenge_method", "S256");
  if (meta.resource) u.searchParams.set("resource", meta.resource);
  if (orgId) u.searchParams.set("org_id", orgId);
  if (programId) u.searchParams.set("program_id", programId);
  return u.toString();
}

const CALLBACK_HTML = (ok, message) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OpenFiliate CLI</title>
<style>body{font:16px/1.5 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f7f6f2;color:#1c1c1a}main{max-width:420px;padding:24px;text-align:center}h1{font-size:22px}</style></head>
<body><main><h1>${ok ? "You're signed in" : "Sign-in did not finish"}</h1><p>${message}</p></main></body></html>`;

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * Starts the loopback listener on 127.0.0.1 with an OS-assigned port. `wait()` resolves with the
 * authorization code once a callback with the expected `state` arrives.
 */
export async function startLoopback({ state, timeoutMs = 5 * 60_000, host = "127.0.0.1" }) {
  let settle;
  const result = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${host}`);
    if (url.pathname !== "/callback") {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not found");
      return;
    }
    const err = url.searchParams.get("error");
    const gotState = url.searchParams.get("state") || "";
    const code = url.searchParams.get("code") || "";
    const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
    if (!statesMatch(state, gotState)) {
      // A request without our state is ignored (it could be forged); keep waiting for the real one.
      res.writeHead(400, headers);
      res.end(CALLBACK_HTML(false, "This sign-in link is not the one the CLI started. Return to the terminal and try again."));
      return;
    }
    if (err) {
      const desc = url.searchParams.get("error_description") || err;
      res.writeHead(400, headers);
      res.end(CALLBACK_HTML(false, `${escapeHtml(desc)}. You can close this tab.`));
      settle.reject(
        new CliError(err === "access_denied" ? "Sign-in was cancelled in the browser" : `Sign-in failed: ${desc}`, {
          exitCode: err === "access_denied" ? EXIT.CANCELLED : EXIT.AUTH,
          code: err,
        }),
      );
      return;
    }
    if (!code) {
      res.writeHead(400, headers);
      res.end(CALLBACK_HTML(false, "No authorization code was returned. Return to the terminal and try again."));
      return;
    }
    res.writeHead(200, headers);
    res.end(CALLBACK_HTML(true, "You can close this tab and return to the terminal."));
    settle.resolve(code);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, resolve);
  });
  const port = server.address().port;
  const timer = setTimeout(() => {
    settle.reject(new CliError("Timed out waiting for the browser sign-in", { exitCode: EXIT.AUTH, code: "timeout", hint: "Run `openfiliate login` again." }));
  }, timeoutMs);
  const close = () => {
    clearTimeout(timer);
    server.closeAllConnections?.();
    server.close();
  };
  return {
    port,
    redirectUri: `http://${host}:${port}/callback`,
    wait: () => result.finally(close),
    /** Accepts a pasted redirect URL (headless machines). */
    submitUrl(raw) {
      let u;
      try {
        u = new URL(String(raw).trim());
      } catch {
        return false;
      }
      if (!isLoopbackHost(u.hostname) || !statesMatch(state, u.searchParams.get("state") || "")) return false;
      const code = u.searchParams.get("code");
      if (!code) return false;
      settle.resolve(code);
      return true;
    },
    close,
  };
}

async function tokenRequest(io, tokenEndpoint, params) {
  let res;
  try {
    res = await io.fetch(tokenEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams(params).toString(),
      // Codes and refresh tokens are never re-posted to wherever a redirect points.
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new CliError(`Could not reach the token endpoint (${err && err.message ? err.message : "network error"})`, {
      exitCode: EXIT.NETWORK,
      code: "network_error",
    });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    const code = body.error || `http_${res.status}`;
    throw new CliError(`Token request failed: ${body.error_description || code}`, {
      exitCode: EXIT.AUTH,
      code,
      status: res.status,
      hint: "Run `openfiliate login` again.",
    });
  }
  return body;
}

export function tokensToAuth(body, now, scopesFallback) {
  return {
    type: "oauth",
    accessToken: body.access_token,
    refreshToken: body.refresh_token || null,
    expiresAt: now + Math.max(60, Number(body.expires_in) || 3600) * 1000,
    scope: body.scope || scopesFallback || "",
    orgId: body.org_id || null,
    restrictedProgramId: body.program_id || null,
  };
}

export async function exchangeCode(io, meta, { code, redirectUri, codeVerifier }) {
  return tokenRequest(io, meta.token_endpoint, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    client_id: OAUTH_CLIENT_ID,
    code_verifier: codeVerifier,
    ...(meta.resource ? { resource: meta.resource } : {}),
  });
}

export async function refreshTokens(io, tokenEndpoint, refreshToken, resource) {
  return tokenRequest(io, tokenEndpoint, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: OAUTH_CLIENT_ID,
    ...(resource ? { resource } : {}),
  });
}

export async function revokeToken(io, revocationEndpoint, token) {
  try {
    await io.fetch(revocationEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, client_id: OAUTH_CLIENT_ID }).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    return true;
  } catch {
    return false;
  }
}

export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/**
 * Machines where a browser on the same machine can't reach a loopback port: SSH sessions, cloud
 * dev environments and remote agent sandboxes. `login` uses device sign-in there (RFC 8628).
 */
export function isRemoteSession(env) {
  return Boolean(env.SSH_CONNECTION || env.SSH_TTY || env.CODESPACES === "true" || env.GITPOD_WORKSPACE_ID || env.REMOTE_CONTAINERS === "true" || env.CLOUD_SHELL === "true");
}

/** RFC 8628 §3.1-3.2: ask for a device code and the code the person enters at `verification_uri`. */
export async function startDeviceAuthorization(io, meta, { scopes }) {
  let res;
  try {
    res = await io.fetch(meta.device_authorization_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: OAUTH_CLIENT_ID, scope: scopes.join(" "), ...(meta.resource ? { resource: meta.resource } : {}) }).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw new CliError(`Could not start device sign-in (${err && err.message ? err.message : "network error"})`, { exitCode: EXIT.NETWORK, code: "network_error" });
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.device_code !== "string" || typeof body.user_code !== "string" || typeof body.verification_uri !== "string") {
    throw new CliError(`Device sign-in failed: ${body.error_description || body.error || `HTTP ${res.status}`}`, {
      exitCode: EXIT.AUTH,
      code: body.error || "device_authorization_failed",
      status: res.status,
    });
  }
  // The person is sent to these pages: they must be on the API's own host, over HTTPS.
  for (const key of ["verification_uri", "verification_uri_complete"]) {
    if (!body[key]) continue;
    const u = new URL(body[key]);
    assertSecureUrl(u.toString());
    if (u.host !== new URL(meta.token_endpoint).host) {
      throw new CliError(`Device sign-in ${key} points to another host (${u.host})`, { exitCode: EXIT.AUTH, code: "oauth_untrusted_endpoint" });
    }
  }
  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    verificationUriComplete: typeof body.verification_uri_complete === "string" ? body.verification_uri_complete : null,
    expiresIn: Math.max(30, Number(body.expires_in) || 600),
    interval: Math.max(1, Number(body.interval) || 5),
  };
}

/**
 * RFC 8628 §3.4-3.5: poll the token endpoint until the person approves, declines, or the code
 * expires. `slow_down` adds 5 seconds to the interval, as the RFC requires.
 */
export async function pollDeviceToken(io, meta, start) {
  const sleepMs = (ms) => (io.sleep ? io.sleep(ms) : new Promise((r) => setTimeout(r, ms)));
  const deadline = io.now() + start.expiresIn * 1000;
  let interval = start.interval;
  while (io.now() < deadline) {
    await sleepMs(interval * 1000);
    if (io.aborted && io.aborted()) throw new CliError("Sign-in cancelled", { exitCode: EXIT.CANCELLED, code: "cancelled" });
    let res;
    try {
      res = await io.fetch(meta.token_endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({ grant_type: DEVICE_GRANT_TYPE, device_code: start.deviceCode, client_id: OAUTH_CLIENT_ID }).toString(),
        redirect: "manual",
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      continue; // a dropped poll is retried at the next interval
    }
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.access_token) return body;
    if (body.error === "authorization_pending") continue;
    if (body.error === "slow_down") {
      interval = Math.max(interval + 5, Number(body.interval) || 0);
      continue;
    }
    if (body.error === "access_denied") throw new CliError("Sign-in was declined in the browser", { exitCode: EXIT.CANCELLED, code: "access_denied" });
    if (body.error === "expired_token") {
      throw new CliError("The sign-in code expired before it was approved", { exitCode: EXIT.AUTH, code: "expired_token", hint: "Run `openfiliate login --device` again." });
    }
    throw new CliError(`Device sign-in failed: ${body.error_description || body.error || `HTTP ${res.status}`}`, {
      exitCode: EXIT.AUTH,
      code: body.error || `http_${res.status}`,
      status: res.status,
      hint: "Run `openfiliate login --device` again.",
    });
  }
  throw new CliError("The sign-in code expired before it was approved", { exitCode: EXIT.AUTH, code: "expired_token", hint: "Run `openfiliate login --device` again." });
}
