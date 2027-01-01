import { brandTwoFactorPolicyBlock, resolveBetterAuthSession } from "@openfiliate/auth";
import {
  hasRolePermission,
  storedCredentialRole,
  resolveVerifiedSigningSecret,
  sha256Hex,
  timingSafeEqualString,
  verifyPayloadToken,
  type OrgRole,
  type RbacPermission,
} from "@openfiliate/core";

export async function readBoundedRequestText(
  request: Request,
  maxBytes = 1_048_576,
): Promise<{ ok: true; text: string } | { ok: false; status: 413; code: "payload_too_large"; message: string }> {
  const cl = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(cl) && cl > maxBytes) {
    return {
      ok: false,
      status: 413,
      code: "payload_too_large",
      message: `Request payload exceeds ${maxBytes} byte limit`,
    };
  }
  if (!request.body) {
    return { ok: true, text: "" };
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          ok: false,
          status: 413,
          code: "payload_too_large",
          message: `Request payload exceeds ${maxBytes} byte limit`,
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(merged) };
}

export interface AuthenticatedActor {
  actorType: "merchant_user" | "api_key" | "bootstrap_open";
  actorId: string;
  orgId: string;
  role: OrgRole;
  scopes: string[];
  email?: string;
  envMode?: "live" | "test";
  programId?: string | null;
  /**
   * For someone who may use several programs, but not all: every one they have (`programId` is the one this request
   * is about). Lists of programs answer for all of them. Null or absent: no such limit.
   */
  programIds?: string[] | null;
  /**
   * Groups a credential's event streams for the per-credential cap when `actorId` changes with
   * every refresh (OAuth: the authorizing subject + client). Defaults to `actorType:actorId`.
   */
  streamCredentialKey?: string;
  /**
   * The person a credential acts for when `actorId` isn't them (OAuth: the authorizing member). Written
   * into audit entries at the time, so the attribution survives the credential's row being purged.
   */
  onBehalfOfUserId?: string;
}

const trustedInternalActors = new WeakMap<Request, AuthenticatedActor>();

/**
 * Marks an in-process Worker `Request` (e.g., `scheduled()` cron handler) as trusted without exposing
 * any HTTP bearer scope (`system_cron`) to external callers.
 */
export function markTrustedInternalRequest(request: Request, actor: AuthenticatedActor): void {
  trustedInternalActors.set(request, actor);
}

/** True for a request this worker made itself (marked above); it never came over the network. */
export function isTrustedInternalRequest(request: Request): boolean {
  return trustedInternalActors.has(request);
}

export function isLocalDevRequestHost(request: Request): boolean {
  // Real Cloudflare Edge requests always attach `CF-Ray`; local `cf dev` (`workerd` Miniflare) sets `request.cf` without `CF-Ray`.
  if (request.headers.get("CF-Ray")) {
    return false;
  }
  try {
    const u = new URL(request.url);
    const h = u.hostname.toLowerCase();
    return u.protocol === "http:" && (h === "localhost" || h === "127.0.0.1" || h === "[::1]");
  } catch {
    return false;
  }
}

export type ExternalAuthResult =
  | { status: "authenticated"; actor: AuthenticatedActor }
  /** `httpStatus` 403: the sign-in is fine, but it doesn't reach what the request asks for. */
  | { status: "unauthenticated"; code: string; message: string; httpStatus?: 403 }
  | { status: "not_applicable" };

export function readCookieValue(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get("Cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      const raw = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export function hasApiKeyScope(scopes: string[], requiredPermission: RbacPermission): boolean {
  if (scopes.includes("*") || scopes.includes(requiredPermission)) return true;
  const isReadPerm = requiredPermission.endsWith(":read");
  if (isReadPerm && (scopes.includes("workspace:read") || scopes.includes("workspace:write"))) {
    return true;
  }
  if (!isReadPerm && scopes.includes("workspace:write")) {
    return true;
  }
  return false;
}

export function hasActorPermission(actor: AuthenticatedActor, requiredPermission: RbacPermission): boolean {
  if (actor.actorType === "api_key" && !hasApiKeyScope(actor.scopes, requiredPermission)) {
    return false;
  }
  return hasRolePermission(actor.role, requiredPermission);
}

/**
 * Resolves `SIGNING_SECRET` with fail-closed enforcement on non-loopback production origins.
 */
export function requireSigningSecret(
  rawSecret: string | undefined | null,
  request: Request,
): { ok: true; secret: string } | { ok: false; status: 503; code: string; message: string } {
  try {
    const secret = resolveVerifiedSigningSecret(rawSecret, {
      requestUrl: request.url,
      allowDevFallback: isLocalDevRequestHost(request),
    });
    return { ok: true, secret };
  } catch {
    return {
      ok: false,
      status: 503,
      code: "server_misconfigured_signing_secret",
      message: "Production SIGNING_SECRET (>= 32 random chars) must be configured in your Worker secrets.",
    };
  }
}

/**
 * CSRF Guard for browser cookie-authenticated mutating requests (`POST`, `PUT`, `PATCH`, `DELETE`).
 * Blocks cross-site (`Sec-Fetch-Site: cross-site`), cross-origin / sibling-subdomain requests (`Origin !== url.origin`),
 * and HTML `<form>` / `text/plain` simple-request bypasses.
 */
export function verifyCookieCsrfOrigin(
  request: Request,
  options?: { allowFormUrlEncoded?: boolean },
): { ok: true } | { ok: false; message: string } {
  const method = request.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return { ok: true };
  }
  // Bearer-authenticated API/SDK requests do not use ambient browser cookies
  const authHeader = request.headers.get("Authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    return { ok: true };
  }
  const secFetchSite = (request.headers.get("Sec-Fetch-Site") ?? "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return { ok: false, message: "Cross-site cookie mutation blocked by CSRF protection" };
  }
  let hasVerifiedSameOrigin = secFetchSite === "same-origin";
  const origin = request.headers.get("Origin");
  if (origin) {
    try {
      const reqOrigin = new URL(request.url).origin;
      if (new URL(origin).origin !== reqOrigin) {
        return { ok: false, message: "Origin mismatch on cookie-authenticated mutation" };
      }
      hasVerifiedSameOrigin = true;
    } catch {
      return { ok: false, message: "Malformed Origin header" };
    }
  } else {
    const referer = request.headers.get("Referer");
    if (referer) {
      try {
        const reqOrigin = new URL(request.url).origin;
        if (new URL(referer).origin !== reqOrigin) {
          return { ok: false, message: "Referer mismatch on cookie-authenticated mutation" };
        }
        hasVerifiedSameOrigin = true;
      } catch {
        return { ok: false, message: "Malformed Referer header" };
      }
    }
  }
  const ct = (request.headers.get("Content-Type") ?? "").toLowerCase();
  const hasCustomHeader = request.headers.has("X-Requested-With");
  if (ct.includes("application/json") || hasCustomHeader) {
    return { ok: true };
  }
  if (ct.includes("multipart/form-data")) {
    return hasVerifiedSameOrigin
      ? { ok: true }
      : { ok: false, message: "Multipart cookie mutation requires verified same-origin header" };
  }
  if (options?.allowFormUrlEncoded && ct.includes("application/x-www-form-urlencoded")) {
    return hasVerifiedSameOrigin
      ? { ok: true }
      : { ok: false, message: "Form-encoded cookie mutation requires verified same-origin header" };
  }
  if (!ct) {
    if (method !== "POST" || hasVerifiedSameOrigin) {
      return { ok: true };
    }
    return { ok: false, message: "Empty-body POST cookie mutation requires verified same-origin header or X-Requested-With" };
  }
  return { ok: false, message: "Cookie-authenticated API mutations require application/json or multipart/form-data" };
}

/**
 * D1-backed sliding-window brute-force rate limiter for login and password-reset endpoints.
 */
export async function checkAuthRateLimit(
  db: D1Database,
  bucketKey: string,
  maxAttempts = 12,
  windowMs = 300_000,
): Promise<boolean> {
  const now = Date.now();
  const cutoff = now - windowMs;
  // Buckets fail CLOSED (OWASP ASVS V2.2): if the limiter cannot count, the attempt is refused rather
  // than allowed unthrottled. Only the traffic buckets named here (clicks, SDK, coupon checks) fail open,
  // so a storage blip never breaks tracking; a new bucket is safe without being added to a list.
  const failOpen = /^(link_click|sdk_[a-z_]+|cpn_val|cpn_redeem)\b/.test(bucketKey);
  try {
    // Pruning is housekeeping; it only touches this bucket so it stays cheap.
    await db
      .prepare("DELETE FROM auth_rate_limits WHERE bucket_key = ? AND attempted_at < ?")
      .bind(bucketKey, cutoff)
      .run()
      .catch(() => {});
    // Count-and-record in ONE statement: the row is inserted only while the window still has room,
    // so concurrent requests cannot all read the same count and slip past the limit together.
    const res = await db
      .prepare(
        `INSERT INTO auth_rate_limits (bucket_key, attempted_at)
         SELECT ?, ? WHERE (SELECT COUNT(*) FROM auth_rate_limits WHERE bucket_key = ? AND attempted_at >= ?) < ?`,
      )
      .bind(bucketKey, now, bucketKey, cutoff, maxAttempts)
      .run();
    return (res.meta?.changes ?? 1) > 0;
  } catch {
    return failOpen;
  }
}

/**
 * Verifies Merchant Console session cookie / Bearer JWT OR Secret API Key (`of_sk_*`).
 * Supports OSS (`admin_users` + `local_api_keys`) and pluggable host auth verifiers.
 */
type MerchantAuthOptions = {
  request: Request;
  db: D1Database;
  orgId: string;
  signingSecret: string;
  requiredPermission?: RbacPermission;
  /** Optional external API key / session verifier injected by host platform */
  externalAuthVerifier?: (request: Request, orgId: string) => Promise<ExternalAuthResult>;
  /** Optional predicate identifying shared/unscoped default org IDs */
  isDefaultSharedOrg?: (orgId: string) => boolean;
  /**
   * Skip the workspace rule "every member must use two-factor sign-in" (only for the routes a member
   * needs in order to turn it on: sign-in status and Account → Security).
   */
  skipTwoFactorPolicy?: boolean;
};
type MerchantAuthResult = { ok: true; actor: AuthenticatedActor } | { ok: false; status: 401 | 403; code: string; message: string };

export async function authenticateMerchantRequest(opts: MerchantAuthOptions): Promise<MerchantAuthResult> {
  const res = await authenticateMerchantRequestCore(opts);
  // Signed-in members of a workspace that requires two-factor sign-in must turn it on before doing
  // anything else. Hosts with their own verifier (Cloud) enforce it there, against their own tables.
  if (res.ok && res.actor.actorType === "merchant_user" && !opts.skipTwoFactorPolicy && !opts.externalAuthVerifier) {
    const block = await brandTwoFactorPolicyBlock(opts.db, res.actor.orgId, res.actor.email);
    if (block) return { ok: false, status: 403, code: block.code, message: block.message };
  }
  return res;
}

async function authenticateMerchantRequestCore(opts: MerchantAuthOptions): Promise<MerchantAuthResult> {
  const { request, db, orgId, signingSecret, requiredPermission, externalAuthVerifier, isDefaultSharedOrg } = opts;
  const isSharedDefaultOrg = (id: string) => id === "org_default" || Boolean(isDefaultSharedOrg?.(id));

  // 0. In-process trusted request (e.g. `scheduled()` cron trigger) — unreachable from external HTTP
  const internalActor = trustedInternalActors.get(request);
  if (internalActor) {
    if (requiredPermission && !hasRolePermission(internalActor.role, requiredPermission)) {
      return {
        ok: false,
        status: 403,
        code: "forbidden_insufficient_role",
        message: `Internal actor lacks permission '${requiredPermission}'`,
      };
    }
    return { ok: true, actor: internalActor };
  }

  const secretRes = requireSigningSecret(signingSecret, request);
  if (!secretRes.ok) {
    return {
      ok: false,
      status: 401,
      code: secretRes.code,
      message: secretRes.message,
    };
  }
  const verifiedSecret = secretRes.secret;

  // 1. Check host-injected verifier first (if configured by host platform)
  if (externalAuthVerifier) {
    const extRes = await externalAuthVerifier(request, orgId);
    if (extRes.status === "authenticated") {
      if (extRes.actor.actorType === "merchant_user") {
        const csrf = verifyCookieCsrfOrigin(request);
        if (!csrf.ok) {
          return { ok: false, status: 403, code: "csrf_origin_rejected", message: csrf.message };
        }
      }
      if (
        requiredPermission &&
        extRes.actor.actorType === "api_key" &&
        !hasApiKeyScope(extRes.actor.scopes, requiredPermission)
      ) {
        return {
          ok: false,
          status: 403,
          code: "insufficient_api_key_scope",
          message: `This API key doesn't have the '${requiredPermission}' scope this request needs. Use a key that includes '${requiredPermission}' (create one under Developers → API keys).`,
        };
      }
      if (requiredPermission && !hasRolePermission(extRes.actor.role, requiredPermission)) {
        return {
          ok: false,
          status: 403,
          code: "forbidden_insufficient_role",
          message: `Your role '${extRes.actor.role}' doesn't include '${requiredPermission}'. Ask a workspace owner or admin to do this, or to give you a role that includes it.`,
        };
      }
      return { ok: true, actor: extRes.actor };
    }
    if (extRes.status === "unauthenticated") {
      return {
        ok: false,
        status: extRes.httpStatus ?? 401,
        code: extRes.code,
        message: extRes.message,
      };
    }
  }

  // 2. Check Authorization Bearer header (`of_sk_*` secret API key OR signed session JWT)
  const authHeader = request.headers.get("Authorization") ?? "";
  const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";

  if (bearer.startsWith("of_sk_")) {
    const prefix = bearer.slice(0, 20);
    const hash = await sha256Hex(bearer);
    const row = await db
      .prepare(
        "SELECT * FROM local_api_keys WHERE key_prefix = ? AND key_type = 'secret' AND revoked_at IS NULL LIMIT 1",
      )
      .bind(prefix)
      .first<{
        key_id: string;
        org_id: string;
        program_id: string | null;
        env_mode: "live" | "test";
        secret_sha256_hex: string | null;
        scopes_json: string;
        created_by_role?: string | null;
        created_by_user_id?: string | null;
        last_used_at: number | null;
      }>();

    if (!row || !row.secret_sha256_hex || !timingSafeEqualString(row.secret_sha256_hex, hash)) {
      return { ok: false, status: 401, code: "invalid_api_key", message: "Invalid or revoked secret API key" };
    }
    if (orgId && !isSharedDefaultOrg(orgId) && row.org_id !== orgId) {
      return {
        ok: false,
        status: 403,
        code: "cross_org_key_forbidden",
        message: "Secret API key belongs to a different workspace",
      };
    }

    let scopes: string[] = [];
    try {
      const parsed = JSON.parse(row.scopes_json || '["*"]');
      if (Array.isArray(parsed)) scopes = parsed.map(String);
    } catch {
      scopes = [];
    }
    const keyRole = storedCredentialRole(row.created_by_role);
    if (requiredPermission && !hasApiKeyScope(scopes, requiredPermission)) {
      return {
        ok: false,
        status: 403,
        code: "insufficient_api_key_scope",
        message: `This API key doesn't have the '${requiredPermission}' scope this request needs. Use a key that includes '${requiredPermission}' (create one under Developers → API keys).`,
      };
    }
    if (requiredPermission && !hasRolePermission(keyRole, requiredPermission)) {
      return {
        ok: false,
        status: 403,
        code: "forbidden_insufficient_role",
        message: `This API key was created by a '${keyRole}', whose role doesn't include '${requiredPermission}'. Ask a workspace owner or admin for a key that can do this.`,
      };
    }

    // Throttle `last_used_at` D1 writes to once per 5 minutes to eliminate per-request SQLite write contention
    const nowTs = Date.now();
    if (!row.last_used_at || nowTs - row.last_used_at > 300_000) {
      await db.prepare("UPDATE local_api_keys SET last_used_at = ? WHERE key_id = ?").bind(nowTs, row.key_id).run().catch(() => {});
    }
    return {
      ok: true,
      actor: {
        actorType: "api_key",
        actorId: row.key_id,
        orgId: row.org_id,
        role: keyRole,
        scopes,
        envMode: row.env_mode === "test" ? "test" : "live",
        programId: row.program_id ?? null,
      },
    };
  }

  // 2B. Check Better Auth session cookie / bearer token against OSS D1
  const baSession = await resolveBetterAuthSession({
    db,
    secret: verifiedSecret,
    request,
    orgId,
  });
  if (baSession) {
    const csrf = verifyCookieCsrfOrigin(request);
    if (!csrf.ok) {
      return { ok: false, status: 403, code: "csrf_origin_rejected", message: csrf.message };
    }
    if (
      orgId &&
      !isSharedDefaultOrg(orgId) &&
      baSession.activeOrganizationId &&
      baSession.activeOrganizationId !== orgId
    ) {
      return {
        ok: false,
        status: 403,
        code: "cross_org_session_forbidden",
        message: "Active organization does not match target workspace",
      };
    }
    if (requiredPermission && !hasRolePermission(baSession.role, requiredPermission)) {
      return {
        ok: false,
        status: 403,
        code: "forbidden_insufficient_role",
        message: `Your role '${baSession.role}' doesn't include '${requiredPermission}'. Ask a workspace owner or admin to do this, or to give you a role that includes it.`,
      };
    }
    return {
      ok: true,
      actor: {
        actorType: "merchant_user",
        actorId: baSession.userId,
        orgId: baSession.activeOrganizationId || orgId,
        role: baSession.role,
        scopes: ["*"],
        email: baSession.email,
      },
    };
  }

  // 3. Check signed admin session token (either Bearer JWT or `__Host-of_admin_sess` / `of_admin_sess` HttpOnly cookie)
  const sessionToken =
    bearer ||
    readCookieValue(request, "__Host-of_admin_sess") ||
    readCookieValue(request, "of_admin_sess");
  if (sessionToken) {
    if (!bearer) {
      const csrf = verifyCookieCsrfOrigin(request);
      if (!csrf.ok) {
        return { ok: false, status: 403, code: "csrf_origin_rejected", message: csrf.message };
      }
    }
    const claims = await verifyPayloadToken<{
      sub: string;
      orgId: string;
      role: OrgRole;
      email?: string;
      scope?: string;
      ver?: number;
      iat?: number;
      exp?: number;
    }>(sessionToken, verifiedSecret, { expectedScope: "merchant_session" });

    if (claims && claims.scope === "merchant_session" && typeof claims.exp === "number") {
      if (
        orgId &&
        !isSharedDefaultOrg(orgId) &&
        claims.orgId &&
        claims.orgId !== orgId
      ) {
        return {
          ok: false,
          status: 403,
          code: "cross_org_session_forbidden",
          message: "Session token belongs to a different workspace",
        };
      }
      const targetOrgId = claims.orgId || orgId;
      const adminRow = await db
        .prepare(
          "SELECT id, org_id, role, email, password_updated_at, COALESCE(session_version, 1) as session_version FROM admin_users WHERE id = ? AND org_id = ? LIMIT 1",
        )
        .bind(claims.sub, targetOrgId)
        .first<{
          id: string;
          org_id: string;
          role: OrgRole;
          email: string;
          password_updated_at: number | null;
          session_version?: number | null;
        }>()
;
      if (!adminRow) {
        return {
          ok: false,
          status: 401,
          code: "session_revoked",
          message: "Workspace user session is no longer active.",
        };
      }
      const tokenVer = typeof claims.ver === "number" ? claims.ver : 1;
      const liveVer = typeof adminRow.session_version === "number" ? adminRow.session_version : 1;
      if (liveVer !== tokenVer) {
        return {
          ok: false,
          status: 401,
          code: "session_revoked",
          message: "Workspace session has been logged out or superseded; please sign in again.",
        };
      }
      if (adminRow.password_updated_at && (!claims.iat || claims.iat < adminRow.password_updated_at)) {
        return {
          ok: false,
          status: 401,
          code: "session_expired_password_changed",
          message: "Password was updated; please sign in again.",
        };
      }
      const liveRole = adminRow.role;
      if (requiredPermission && !hasRolePermission(liveRole, requiredPermission)) {
        return {
          ok: false,
          status: 403,
          code: "forbidden_insufficient_role",
          message: `Your role '${liveRole}' doesn't include '${requiredPermission}'. Ask a workspace owner or admin to do this, or to give you a role that includes it.`,
        };
      }
      return {
        ok: true,
        actor: {
          actorType: "merchant_user",
          actorId: adminRow.id,
          orgId: adminRow.org_id,
          role: liveRole,
          scopes: ["*"],
          email: adminRow.email,
        },
      };
    }
  }

  // 4. Check if this OSS instance has any admin users configured yet (via Better Auth or /auth/setup).
  const adminCount = await db
    .prepare("SELECT (EXISTS (SELECT 1 FROM admin_users WHERE org_id = ?) OR EXISTS (SELECT 1 FROM ba_user)) as cnt")
    .bind(orgId)
    .first<{ cnt: number }>();

  const isLocalDev = isLocalDevRequestHost(request);
  if ((adminCount?.cnt ?? 0) > 0 || !isLocalDev) {
    return {
      ok: false,
      status: 401,
      code: (adminCount?.cnt ?? 0) > 0 ? "unauthorized" : "setup_required",
      message:
        (adminCount?.cnt ?? 0) > 0
          ? "Authentication required. Sign in at /auth/login or provide a valid of_sk_* Bearer key."
          : "Complete initial owner setup at /auth/signup before calling API endpoints.",
    };
  }

  return {
    ok: true,
    actor: {
      actorType: "bootstrap_open",
      actorId: "initial_setup",
      orgId,
      role: "owner",
      scopes: ["*"],
    },
  };
}
