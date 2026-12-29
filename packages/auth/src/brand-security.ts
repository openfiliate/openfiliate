/**
 * Account security for brand (merchant) users, shared by the self-hosted engine and Cloud:
 * two-factor sign-in (authenticator app + single-use recovery codes), the "second step" between a
 * correct password / Google sign-in and a real session, the session list, and the workspace rule
 * "require two-factor sign-in for every member".
 *
 * Why not Better Auth's `twoFactor()` plugin: it only gates `/sign-in/email|username|phone-number`
 * (not the Google callback, not the emailed sign-in link, not the hosts' legacy password sign-in),
 * needs a password to turn on (Google-only users have none) and stores backup codes encrypted rather
 * than hashed. Instead this reuses the engine's TOTP helpers (the same ones partner two-factor uses)
 * and converts EVERY session-creating Better Auth response into a short-lived "second step pending"
 * cookie when the account has two-factor on (see `interceptBetterAuthSignInForTwoFactor`).
 *
 * Two-factor is keyed by the lower-cased email: the hosts have more than one user table for the same
 * person (Better Auth `ba_user` plus `admin_users` / `users`), and the email is what they share.
 */
import {
  decryptField,
  decryptStoredField,
  encryptField,
  extractIpSubnet,
  generateRecoveryCodes,
  generateTotpSecret,
  nullIfMissingSchema,
  normalizeRecoveryCode,
  resolveVerifiedSigningSecret,
  sha256Hex,
  signPayloadToken,
  timingSafeEqualString,
  totpAuthUri,
  verifyPayloadToken,
  verifyTotp,
} from "@openfiliate/core";

export const BRAND_TWO_FACTOR_ISSUER = "OpenFiliate";
export const BRAND_MFA_PENDING_COOKIE = "of_brand_mfa";
const PENDING_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 7 * 86_400_000;

export interface BrandTwoFactorRow {
  email: string;
  secret_enc: string | null;
  pending_secret_enc: string | null;
  enabled_at: number | null;
  last_step: number | null;
  recovery_json: string | null;
}

const cleanEmail = (email: string) => String(email ?? "").trim().toLowerCase();

/** Null means "no two-factor row". A read that failed throws, so no sign-in ever skips the second step because of it. */
export async function getBrandTwoFactor(db: D1Database, email: string): Promise<BrandTwoFactorRow | null> {
  const e = cleanEmail(email);
  if (!e) return null;
  return db
    .prepare("SELECT email, secret_enc, pending_secret_enc, enabled_at, last_step, recovery_json FROM brand_two_factor WHERE email = ? LIMIT 1")
    .bind(e)
    .first<BrandTwoFactorRow>()
    .catch(nullIfMissingSchema);
}

export async function brandTwoFactorEnabled(db: D1Database, email: string): Promise<boolean> {
  return Boolean((await getBrandTwoFactor(db, email))?.enabled_at);
}

function recoveryHashesOf(row: BrandTwoFactorRow | null): string[] {
  try {
    const v = JSON.parse(row?.recovery_json || "[]") as unknown;
    return Array.isArray(v) ? (v.filter((x) => typeof x === "string") as string[]) : [];
  } catch {
    return [];
  }
}

export async function brandTwoFactorStatus(db: D1Database, email: string) {
  const row = await getBrandTwoFactor(db, email);
  return { enabled: Boolean(row?.enabled_at), recoveryCodesLeft: row?.enabled_at ? recoveryHashesOf(row).length : 0 };
}

const hashRecoveryCodes = (codes: string[]) => Promise.all(codes.map((c) => sha256Hex(normalizeRecoveryCode(c))));

/** Step 1: a new secret, kept as "pending" until the first code proves the app has it. */
export async function beginBrandTwoFactorSetup(db: D1Database, email: string, signingSecret: string) {
  const e = cleanEmail(email);
  const existing = await getBrandTwoFactor(db, e);
  if (existing?.enabled_at) return { ok: false as const, status: 409 as const, code: "two_factor_already_enabled", message: "Two-factor sign-in is already on." };
  const secret = generateTotpSecret();
  const enc = await encryptField(secret, signingSecret, { orgId: "platform", purpose: "brand_two_factor.pending_secret_enc" });
  await db
    .prepare(
      "INSERT INTO brand_two_factor (email, pending_secret_enc, updated_at) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET pending_secret_enc = excluded.pending_secret_enc, updated_at = excluded.updated_at",
    )
    .bind(e, enc, Date.now())
    .run();
  return { ok: true as const, secret, otpauthUri: totpAuthUri(secret, e, BRAND_TWO_FACTOR_ISSUER) };
}

/** Step 2: the first code turns it on and returns the recovery codes (shown once; stored hashed). */
export async function enableBrandTwoFactor(db: D1Database, email: string, signingSecret: string, code: unknown) {
  const e = cleanEmail(email);
  const row = await getBrandTwoFactor(db, e);
  if (row?.enabled_at) return { ok: false as const, status: 409 as const, code: "two_factor_already_enabled", message: "Two-factor sign-in is already on." };
  // No in-place re-encryption here: the update below compares against this exact stored value.
  const pending = row?.pending_secret_enc
    ? await decryptField(row.pending_secret_enc, signingSecret, { orgId: "platform", purpose: "brand_two_factor.pending_secret_enc" })
    : null;
  if (!pending) return { ok: false as const, status: 400 as const, code: "two_factor_setup_missing", message: "Start setup again to get a new code." };
  const step = typeof code === "string" ? await verifyTotp(pending, code, Date.now()) : null;
  if (step === null) {
    return { ok: false as const, status: 400 as const, code: "invalid_code", message: "That code didn't match. Check the time on your phone and try the newest code." };
  }
  const codes = generateRecoveryCodes();
  const upd = await db
    .prepare(
      "UPDATE brand_two_factor SET secret_enc = ?, pending_secret_enc = NULL, enabled_at = ?, last_step = ?, recovery_json = ?, updated_at = ? WHERE email = ? AND enabled_at IS NULL AND pending_secret_enc = ?",
    )
    .bind(await encryptField(pending, signingSecret, { orgId: "platform", purpose: "brand_two_factor.secret_enc" }), Date.now(), step, JSON.stringify(await hashRecoveryCodes(codes)), Date.now(), e, row!.pending_secret_enc)
    .run();
  if ((upd.meta?.changes ?? 0) === 0) return { ok: false as const, status: 409 as const, code: "two_factor_setup_changed", message: "Setup changed in another window. Start again." };
  return { ok: true as const, recoveryCodes: codes };
}

/** Checks an authenticator code or a recovery code and consumes it (a code never works twice). */
export async function checkBrandSecondFactor(
  db: D1Database,
  email: string,
  signingSecret: string,
  input: { code?: unknown; recoveryCode?: unknown },
): Promise<{ ok: true; via: "code" | "recovery" } | { ok: false }> {
  const e = cleanEmail(email);
  const row = await getBrandTwoFactor(db, e);
  if (!row?.enabled_at) return { ok: false };
  if (typeof input.code === "string" && input.code.trim()) {
    const plain = row.secret_enc
      ? await decryptStoredField(db, { table: "brand_two_factor", column: "secret_enc", idColumn: "email", id: e, orgId: "platform" }, row.secret_enc, signingSecret)
      : null;
    if (!plain) return { ok: false };
    const step = await verifyTotp(plain, input.code, Date.now(), row.last_step ?? null);
    if (step === null) return { ok: false };
    const upd = await db
      .prepare("UPDATE brand_two_factor SET last_step = ? WHERE email = ? AND enabled_at IS NOT NULL AND (last_step IS NULL OR last_step < ?)")
      .bind(step, e, step)
      .run();
    return (upd.meta?.changes ?? 0) > 0 ? { ok: true, via: "code" } : { ok: false };
  }
  if (typeof input.recoveryCode === "string" && input.recoveryCode.trim()) {
    const hashes = recoveryHashesOf(row);
    const want = await sha256Hex(normalizeRecoveryCode(input.recoveryCode));
    const idx = hashes.findIndex((h) => timingSafeEqualString(h, want));
    if (idx < 0) return { ok: false };
    const remaining = hashes.filter((_h, i) => i !== idx);
    // Compare-and-set on the stored list: two requests racing with the same code can't both win.
    const upd = await db
      .prepare("UPDATE brand_two_factor SET recovery_json = ?, updated_at = ? WHERE email = ? AND recovery_json = ?")
      .bind(JSON.stringify(remaining), Date.now(), e, row.recovery_json ?? "[]")
      .run();
    return (upd.meta?.changes ?? 0) > 0 ? { ok: true, via: "recovery" } : { ok: false };
  }
  return { ok: false };
}

export async function disableBrandTwoFactor(db: D1Database, email: string): Promise<void> {
  await db.prepare("DELETE FROM brand_two_factor WHERE email = ?").bind(cleanEmail(email)).run();
}

export async function regenerateBrandRecoveryCodes(db: D1Database, email: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await db
    .prepare("UPDATE brand_two_factor SET recovery_json = ?, updated_at = ? WHERE email = ? AND enabled_at IS NOT NULL")
    .bind(JSON.stringify(await hashRecoveryCodes(codes)), Date.now(), cleanEmail(email))
    .run();
  return codes;
}

// ---------------------------------------------------------------------------------------------
// Workspace rule: every member must use two-factor sign-in.
// ---------------------------------------------------------------------------------------------

export async function getWorkspaceRequiresTwoFactor(db: D1Database, orgId: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT require_two_factor FROM brand_workspace_security WHERE org_id = ? LIMIT 1")
    .bind(orgId)
    .first<{ require_two_factor: number }>()
    .catch(nullIfMissingSchema);
  return Boolean(row?.require_two_factor);
}

export async function setWorkspaceRequiresTwoFactor(db: D1Database, orgId: string, on: boolean, updatedBy: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO brand_workspace_security (org_id, require_two_factor, updated_at, updated_by) VALUES (?, ?, ?, ?) ON CONFLICT(org_id) DO UPDATE SET require_two_factor = excluded.require_two_factor, updated_at = excluded.updated_at, updated_by = excluded.updated_by",
    )
    .bind(orgId, on ? 1 : 0, Date.now(), updatedBy)
    .run();
}

export const TWO_FACTOR_SETUP_REQUIRED = {
  code: "two_factor_setup_required",
  message: "This workspace requires two-factor sign-in. Turn it on under Account → Security to continue.",
} as const;

/**
 * Null when the signed-in member may use the workspace; otherwise the refusal to send. One query,
 * and a missing table (older schema) never locks anyone out. Any other failed read throws: the request
 * is refused, not let through without the rule.
 */
export async function brandTwoFactorPolicyBlock(
  db: D1Database,
  orgId: string | null | undefined,
  email: string | null | undefined,
): Promise<typeof TWO_FACTOR_SETUP_REQUIRED | null> {
  if (!orgId) return null;
  const row = await db
    .prepare(
      "SELECT (SELECT require_two_factor FROM brand_workspace_security WHERE org_id = ?) AS req, (SELECT enabled_at FROM brand_two_factor WHERE email = ?) AS enabled_at",
    )
    .bind(orgId, cleanEmail(email ?? ""))
    .first<{ req: number | null; enabled_at: number | null }>()
    .catch(nullIfMissingSchema);
  if (!row?.req) return null;
  return row.enabled_at ? null : TWO_FACTOR_SETUP_REQUIRED;
}

// ---------------------------------------------------------------------------------------------
// The second step: a short-lived signed cookie between the password (or Google) and the session.
// ---------------------------------------------------------------------------------------------

export interface BrandMfaPendingClaims {
  scope: "brand_mfa_pending";
  email: string;
  /** `ba`: finish with a Better Auth session for `userId`; `legacy`: the host's own session JWT. */
  kind: "ba" | "legacy";
  userId: string;
  orgId?: string;
  iat: number;
  exp: number;
  [k: string]: unknown;
}

export async function signBrandMfaPending(
  input: { email: string; kind: "ba" | "legacy"; userId: string; orgId?: string },
  signingSecret: string,
): Promise<string> {
  const now = Date.now();
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  return signPayloadToken(
    { scope: "brand_mfa_pending", email: cleanEmail(input.email), kind: input.kind, userId: input.userId, ...(input.orgId ? { orgId: input.orgId } : {}), iat: now, exp: now + PENDING_TTL_MS, n: nonce },
    signingSecret,
  );
}

function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("Cookie") ?? "";
  for (const part of raw.split(/;\s*/)) {
    const eq = part.indexOf("=");
    if (eq > 0 && part.slice(0, eq) === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1));
      } catch {
        return null;
      }
    }
  }
  return null;
}

export async function readBrandMfaPending(req: Request, signingSecret: string): Promise<BrandMfaPendingClaims | null> {
  const tok = readCookie(req, BRAND_MFA_PENDING_COOKIE);
  if (!tok) return null;
  const claims = await verifyPayloadToken<BrandMfaPendingClaims>(tok, signingSecret, { expectedScope: "brand_mfa_pending" });
  if (!claims || typeof claims.email !== "string" || typeof claims.userId !== "string" || (claims.kind !== "ba" && claims.kind !== "legacy")) return null;
  return claims;
}

const isHttpsUrl = (url: string) => url.startsWith("https://");

export function brandMfaPendingCookie(token: string, requestUrl: string): string {
  return `${BRAND_MFA_PENDING_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${PENDING_TTL_MS / 1000}${isHttpsUrl(requestUrl) ? "; Secure" : ""}`;
}

export function clearBrandMfaPendingCookie(requestUrl: string): string {
  return `${BRAND_MFA_PENDING_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttpsUrl(requestUrl) ? "; Secure" : ""}`;
}

// ---------------------------------------------------------------------------------------------
// Better Auth glue: sessions are rows in `ba_session`; the cookie is `token.HMAC(secret, token)`.
// ---------------------------------------------------------------------------------------------

/** The secret Better Auth signs cookies with (must match `createOpenFiliateAuth`). */
export function effectiveBetterAuthSecret(secret: string, baseURL: string): string {
  const verified = resolveVerifiedSigningSecret(secret, { requestUrl: baseURL });
  return verified.length >= 32 ? verified : `${verified}:${verified}`;
}

export function betterAuthSessionCookieName(baseURL: string): string {
  return isHttpsUrl(baseURL) ? "__Secure-better-auth.session_token" : "better-auth.session_token";
}

function randomAlnum(len: number): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const out: string[] = [];
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(len * 2))) {
      if (b < 248 && out.length < len) out.push(alphabet[b % 62]!);
    }
  }
  return out.join("");
}

async function hmacBase64(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function requestIpAddress(req: Request): string | null {
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  return ip || null;
}

/** Creates a real Better Auth session (after the second step) and returns its Set-Cookie value. */
export async function issueBetterAuthSession(opts: {
  db: D1Database;
  secret: string;
  baseURL: string;
  userId: string;
  request: Request;
}): Promise<{ sessionId: string; setCookie: string }> {
  const now = Date.now();
  const sessionId = randomAlnum(32);
  const token = randomAlnum(32);
  await opts.db
    .prepare(
      "INSERT INTO ba_session (id, expires_at, token, created_at, updated_at, ip_address, user_agent, user_id, active_organization_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)",
    )
    .bind(sessionId, now + SESSION_TTL_MS, token, now, now, requestIpAddress(opts.request), (opts.request.headers.get("user-agent") ?? "").slice(0, 400) || null, opts.userId)
    .run();
  const sig = await hmacBase64(effectiveBetterAuthSecret(opts.secret, opts.baseURL), token);
  const value = encodeURIComponent(`${token}.${sig}`);
  const setCookie = `${betterAuthSessionCookieName(opts.baseURL)}=${value}; Max-Age=${SESSION_TTL_MS / 1000}; Path=/; HttpOnly; SameSite=Lax${isHttpsUrl(opts.baseURL) ? "; Secure" : ""}`;
  return { sessionId, setCookie };
}

function setCookiesOf(headers: Headers): string[] {
  const h = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === "function") return h.getSetCookie();
  const raw = headers.get("set-cookie");
  return raw ? raw.split(/,(?=\s*[A-Za-z0-9_.-]+=)/) : [];
}

const SESSION_CREATING_PATH = /\/(sign-in\/[^/]+|sign-up\/[^/]+|callback\/[^/]+|oauth2\/callback\/[^/]+|verify-email|magic-link\/verify|one-tap\/callback)$/;
const isBetterAuthSessionCookie = (cookie: string) => /^(__Secure-)?better-auth\.(session_token|session_data|dont_remember)=/.test(cookie.trim());

/**
 * When a Better Auth sign-in (password, Google callback, emailed link, email verification) has just
 * created a session for an account with two-factor on, that session is deleted before it ever reaches
 * the browser and replaced by the "second step pending" cookie. JSON callers get
 * `{ twoFactorRequired: true }`; redirects (Google) land on `/auth/login?two_factor=1`.
 */
export async function interceptBetterAuthSignInForTwoFactor(opts: {
  db: D1Database;
  signingSecret: string;
  request: Request;
  response: Response;
  /** Runs once the sign-in is complete (no second step pending); returns a cookie to add to the answer. */
  onSignedIn?: (user: { userId: string; email: string }) => Promise<string | null>;
}): Promise<Response> {
  const { db, request, response } = opts;
  const url = new URL(request.url);
  if (!SESSION_CREATING_PATH.test(url.pathname)) return response;
  const cookies = setCookiesOf(response.headers);
  const sessCookie = cookies.find((c) => /^(__Secure-)?better-auth\.session_token=[^;]+/.test(c.trim()));
  if (!sessCookie) return response;
  const rawVal = sessCookie.trim().split(";")[0]!.split("=").slice(1).join("=");
  let decoded = rawVal;
  try {
    decoded = decodeURIComponent(rawVal);
  } catch {
    // keep raw
  }
  const token = decoded.split(".")[0]?.trim();
  if (!token) return response;
  const row = await db
    .prepare("SELECT s.id AS session_id, s.user_id AS user_id, u.email AS email FROM ba_session s JOIN ba_user u ON u.id = s.user_id WHERE s.token = ? LIMIT 1")
    .bind(token)
    .first<{ session_id: string; user_id: string; email: string }>();
  if (!row?.email) return response;
  if (!(await brandTwoFactorEnabled(db, row.email))) {
    const extra = await opts.onSignedIn?.({ userId: row.user_id, email: row.email }).catch(() => null);
    if (!extra) return response;
    const signedIn = new Response(response.body, response);
    signedIn.headers.append("Set-Cookie", extra);
    return signedIn;
  }

  await db.prepare("DELETE FROM ba_session WHERE id = ?").bind(row.session_id).run();
  const pending = await signBrandMfaPending({ email: row.email, kind: "ba", userId: row.user_id }, opts.signingSecret);
  const headers = new Headers();
  // Drop the session (cookie, and the bearer plugin's `set-auth-token` copy of it).
  const dropped = new Set(["set-cookie", "content-length", "location", "set-auth-token"]);
  response.headers.forEach((v, k) => {
    if (!dropped.has(k.toLowerCase())) headers.set(k, v);
  });
  for (const c of cookies) if (!isBetterAuthSessionCookie(c)) headers.append("Set-Cookie", c);
  headers.append("Set-Cookie", brandMfaPendingCookie(pending, request.url));

  const location = response.headers.get("location");
  if (response.status >= 300 && response.status < 400 && location) {
    let next = "";
    try {
      const target = new URL(location, url.origin);
      if (target.origin === url.origin) {
        // A sign-in page callback (`/auth/login?oauth_google=1&next=…`) keeps only where it was headed.
        next = target.pathname === "/auth/login" ? (target.searchParams.get("next") ?? "") : `${target.pathname}${target.search}`;
        if (!next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) next = "";
      }
    } catch {
      next = "";
    }
    headers.set("Location", `${url.origin}/auth/login?two_factor=1${next ? `&next=${encodeURIComponent(next)}` : ""}`);
    return new Response(null, { status: 302, headers });
  }
  headers.set("Content-Type", "application/json");
  return new Response(JSON.stringify({ twoFactorRequired: true, redirect: false }), { status: 200, headers });
}

// ---------------------------------------------------------------------------------------------
// Sessions list ("where you're signed in").
// ---------------------------------------------------------------------------------------------

/** Browser and OS names from a user agent (product names; shown as-is in every language). */
export function describeUserAgent(ua: string | null | undefined): { browser: string | null; os: string | null } {
  const s = String(ua ?? "");
  const browser = /Edg\//.test(s)
    ? "Edge"
    : /OPR\//.test(s)
      ? "Opera"
      : /Firefox\//.test(s)
        ? "Firefox"
        : /Chrome\//.test(s)
          ? "Chrome"
          : /Safari\//.test(s)
            ? "Safari"
            : null;
  const os = /iPhone|iPad|iOS/.test(s)
    ? "iOS"
    : /Android/.test(s)
      ? "Android"
      : /Mac OS X|Macintosh/.test(s)
        ? "macOS"
        : /Windows/.test(s)
          ? "Windows"
          : /Linux/.test(s)
            ? "Linux"
            : null;
  return { browser, os };
}

export async function listBrandSessions(db: D1Database, userId: string | null, currentSessionId: string | null) {
  if (!userId) return [];
  const rows = await db
    .prepare("SELECT id, created_at, updated_at, expires_at, ip_address, user_agent FROM ba_session WHERE user_id = ? AND expires_at > ? ORDER BY updated_at DESC LIMIT 50")
    .bind(userId, Date.now())
    .all<{ id: string; created_at: number; updated_at: number; expires_at: number; ip_address: string | null; user_agent: string | null }>()
    .catch(() => ({ results: [] as Array<{ id: string; created_at: number; updated_at: number; expires_at: number; ip_address: string | null; user_agent: string | null }> }));
  return (rows.results ?? []).map((r) => ({
    id: r.id,
    current: r.id === currentSessionId,
    createdAt: Number(r.created_at),
    lastSeenAt: Number(r.updated_at),
    expiresAt: Number(r.expires_at),
    ipAddress: r.ip_address,
    ...describeUserAgent(r.user_agent),
  }));
}

export async function revokeBrandSession(db: D1Database, userId: string, sessionId: string): Promise<boolean> {
  const res = await db.prepare("DELETE FROM ba_session WHERE id = ? AND user_id = ?").bind(sessionId, userId).run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function revokeOtherBrandSessions(db: D1Database, userId: string, keepSessionId: string | null): Promise<number> {
  const res = await db
    .prepare("DELETE FROM ba_session WHERE user_id = ? AND (? IS NULL OR id != ?)")
    .bind(userId, keepSessionId, keepSessionId)
    .run();
  return Number(res.meta?.changes ?? 0);
}

// ---------------------------------------------------------------------------------------------
// Known devices: a sign-in from a device the account hasn't used before is worth telling its owner about.
// ---------------------------------------------------------------------------------------------

export const BRAND_DEVICE_COOKIE = "of_brand_device";
const DEVICE_TTL_MS = 400 * 86_400_000;

export interface NewBrandDevice {
  browser: string | null;
  os: string | null;
  /** ISO country of the request, when the host's network reports it. */
  country: string | null;
}

/** Only keyed hashes are stored: neither the cookie's id nor the network can be read back from the table. */
async function deviceKeys(signingSecret: string, email: string, request: Request) {
  const cookieId = readCookie(request, BRAND_DEVICE_COOKIE);
  const deviceId = cookieId && /^[A-Za-z0-9]{32}$/.test(cookieId) ? cookieId : null;
  const agent = describeUserAgent(request.headers.get("user-agent"));
  const subnet = extractIpSubnet(requestIpAddress(request));
  const hash = (kind: string, value: string) => hmacBase64(signingSecret, `brand_device:${kind}:${email}:${value}`);
  return {
    deviceId,
    agent,
    hashOf: (id: string) => hash("id", id),
    networkHash: subnet ? await hash("network", `${agent.browser}|${agent.os}|${subnet}`) : null,
  };
}

/**
 * Remembers the device of a finished sign-in. `newDevice` is set when the account has signed in before, but
 * not from here: neither this browser's cookie nor the same browser on the same network (cookies get
 * cleared) is known. The first sign-in only starts the list. Never throws: a sign-in must not fail over this.
 */
export async function recordBrandSignInDevice(opts: {
  db: D1Database;
  signingSecret: string;
  email: string;
  request: Request;
  now?: number;
}): Promise<{ setCookie: string | null; newDevice: NewBrandDevice | null }> {
  try {
    const { db, request } = opts;
    const email = cleanEmail(opts.email);
    const now = opts.now ?? Date.now();
    const keys = await deviceKeys(opts.signingSecret, email, request);
    const id = keys.deviceId ?? randomAlnum(32);
    const deviceHash = await keys.hashOf(id);
    const known = (
      await db
        .prepare("SELECT device_hash, network_hash FROM brand_known_devices WHERE email = ? AND last_seen_at > ? ORDER BY last_seen_at DESC LIMIT 200")
        .bind(email, now - DEVICE_TTL_MS)
        .all<{ device_hash: string; network_hash: string | null }>()
    ).results;
    const isKnown = known.some((d) => d.device_hash === deviceHash || (keys.networkHash !== null && d.network_hash === keys.networkHash));
    await db.batch([
      db
        .prepare(
          `INSERT INTO brand_known_devices (email, device_hash, network_hash, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(email, device_hash) DO UPDATE SET network_hash = excluded.network_hash, last_seen_at = excluded.last_seen_at`,
        )
        .bind(email, deviceHash, keys.networkHash, now, now),
      db.prepare("DELETE FROM brand_known_devices WHERE email = ? AND last_seen_at <= ?").bind(email, now - DEVICE_TTL_MS),
    ]);
    const country = (request.headers.get("cf-ipcountry") ?? "").toUpperCase();
    return {
      setCookie: `${BRAND_DEVICE_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DEVICE_TTL_MS / 1000}${isHttpsUrl(request.url) ? "; Secure" : ""}`,
      newDevice: known.length > 0 && !isKnown ? { ...keys.agent, country: /^[A-Z]{2}$/.test(country) && country !== "XX" ? country : null } : null,
    };
  } catch {
    return { setCookie: null, newDevice: null };
  }
}

/** After "sign out other devices": those devices count as new again. Does nothing when this one isn't known. */
export async function forgetOtherBrandDevices(opts: { db: D1Database; signingSecret: string; email: string; request: Request }): Promise<void> {
  try {
    const email = cleanEmail(opts.email);
    const keys = await deviceKeys(opts.signingSecret, email, opts.request);
    const deviceHash = keys.deviceId ? await keys.hashOf(keys.deviceId) : null;
    if (!deviceHash) return;
    await opts.db
      .prepare(
        `DELETE FROM brand_known_devices WHERE email = ? AND device_hash != ?
           AND EXISTS (SELECT 1 FROM brand_known_devices k WHERE k.email = ? AND k.device_hash = ?)`,
      )
      .bind(email, deviceHash, email, deviceHash)
      .run();
  } catch {
    // The sign-out itself already happened.
  }
}
