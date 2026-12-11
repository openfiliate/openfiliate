import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, organization } from "better-auth/plugins";
import { magicLink } from "better-auth/plugins/magic-link";
import { drizzle } from "drizzle-orm/d1";
import {
  generateMagicLinkToken,
  hashPassword,
  MAGIC_LINK_TTL_MS,
  isValidOrgRole,
  verifyPassword,
  type OrgRole,
} from "@openfiliate/core";
import { betterAuthDrizzleSchema } from "./schema.js";
import { effectiveBetterAuthSecret } from "./brand-security.js";

export { betterAuthDrizzleSchema };
export * from "./brand-security.js";

export interface CreateAuthOptions {
  db: D1Database;
  secret: string;
  baseURL: string;
  trustedOrigins?: string[];
  crossSubDomainCookieDomain?: string;
  allowUserToCreateOrganization?: boolean;
  googleClientId?: string;
  googleClientSecret?: string;
  /**
   * Sends the email-ownership link. When provided, a verification email goes out on sign-up and
   * on request (`/api/auth/send-verification-email`); following the link verifies and signs in.
   */
  sendVerificationEmail?: (input: { email: string; name: string | null; url: string }) => Promise<void>;
  /**
   * Enumeration-safe email sign-up (OWASP). When set together with `sendVerificationEmail`, sign-up
   * never signs anyone in and answers an address that already has an account exactly like a new one
   * (`200 { token: null, user }`, same password-hashing work). Instead of creating a duplicate, this
   * callback tells the existing owner that someone tried to register (offer sign-in / reset). New
   * accounts get in through the emailed verification link (`autoSignInAfterVerification`).
   */
  onExistingAccountSignUp?: (input: { email: string; name: string | null }, request?: Request) => Promise<void>;
  /**
   * Runs Better Auth's deferred work (verification / existing-account emails) after the response,
   * e.g. `(p) => ctx.waitUntil(p)`, so sending mail adds no timing difference to sign-up.
   */
  runInBackground?: (promise: Promise<unknown>) => void;
}

/**
 * Dynamically creates a request-scoped Better Auth instance backed by Cloudflare D1 (via Drizzle ORM),
 * WebCrypto PBKDF2-SHA256 (<3ms native workerd hashing), Bearer tokens, and Multi-Tenant Organizations.
 */
function isLoopbackBaseUrl(baseURL: string): boolean {
  try {
    const h = new URL(baseURL).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]" || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

function buildBaseAuthOptions(opts: CreateAuthOptions) {
  const db = drizzle(opts.db, { schema: betterAuthDrizzleSchema });
  const originHost = (() => {
    try {
      return new URL(opts.baseURL).hostname;
    } catch {
      return "localhost";
    }
  })();

  // Security: Keep session cookies host-only by default so white-label sibling subdomains
  // (e.g. `{slug}.openfiliate.com` or `{slug}.partners.openfiliate.com`) cannot send or read
  // merchant console session cookies cross-origin. Only share across subdomains when explicitly opted in.
  const cookieDomain = opts.crossSubDomainCookieDomain;

  // Better Auth requires >=32 chars; expand 16..31-char test/custom secrets deterministically without
  // static public padding (shared with `issueBetterAuthSession`, which signs the same cookie).
  const effectiveSecret = effectiveBetterAuthSecret(opts.secret, opts.baseURL);
  const googleClientId = opts.googleClientId?.trim();
  const googleClientSecret = opts.googleClientSecret?.trim();
  const enumerationSafeSignUp = Boolean(opts.sendVerificationEmail && opts.onExistingAccountSignUp);

  return {
    appName: "OpenFiliate",
    baseURL: opts.baseURL,
    basePath: "/api/auth",
    secret: effectiveSecret,
    database: drizzleAdapter(db, {
      provider: "sqlite",
      schema: betterAuthDrizzleSchema,
    }),
    account: {
      encryptOAuthTokens: true,
    },
    databaseHooks: {
      account: {
        create: {
          // Pre-account-hijack guard. Email/password sign-up does not prove ownership of the
          // address, so someone can register a victim's email first. When the real owner later
          // signs in with a provider that HAS verified the address, the provider account is linked
          // to that same user. Any password set while the address was unverified is dropped at
          // that moment (and existing sessions are revoked), so the earlier registrant is locked
          // out instead of keeping a working password on the owner's account.
          before: async (account) => {
            const providerId = String((account as { providerId?: string }).providerId ?? "");
            const userId = String((account as { userId?: string }).userId ?? "");
            if (!userId || !providerId || providerId === "credential") return;
            const userRow = await opts.db
              .prepare("SELECT email, email_verified FROM ba_user WHERE id = ? LIMIT 1")
              .bind(userId)
              .first<{ email: string; email_verified: number }>()
              .catch(() => null);
            if (!userRow || userRow.email_verified) return;
            const nowMs = Date.now();
            await opts.db
              .batch([
                opts.db.prepare("DELETE FROM ba_account WHERE user_id = ? AND provider_id = 'credential'").bind(userId),
                opts.db.prepare("DELETE FROM ba_session WHERE user_id = ?").bind(userId),
                opts.db.prepare("UPDATE ba_user SET email_verified = 1, updated_at = ? WHERE id = ?").bind(nowMs, userId),
              ])
              .catch(() => {});
            // A second factor that is already ON is kept. Hosts never required a verified address
            // before this point, so a real owner's long-standing account can look "unverified"; a
            // provider sign-in (or anyone with only the mailbox) must not strip their 2FA. An earlier
            // registrant can't have one: turning 2FA on requires a verified address. Only an
            // unfinished setup (no enabled_at) is dropped with the password.
            await opts.db
              .prepare("DELETE FROM brand_two_factor WHERE email = ? AND enabled_at IS NULL")
              .bind(userRow.email.trim().toLowerCase())
              .run()
              .catch(() => {});
            // Hosts that mirror credentials into their own user table (Cloud control plane). That
            // table has no email_verified column; the address is already known to be unverified here.
            await opts.db
              .prepare(
                "UPDATE users SET password_hash = 'reset_required', session_version = COALESCE(session_version, 1) + 1 WHERE LOWER(email) = LOWER(?) AND password_hash IS NOT NULL",
              )
              .bind(userRow.email)
              .run()
              .catch(() => {});
          },
        },
      },
    },
    ...(googleClientId && googleClientSecret
      ? {
          socialProviders: {
            google: {
              clientId: googleClientId,
              clientSecret: googleClientSecret,
            },
          },
        }
      : {}),
    // Local development origins are trusted only when the auth instance itself is running on a
    // loopback host; a production instance never accepts credentialed requests from localhost.
    // Only this deployment's own origin is trusted by default; a host that serves sign-in from
    // other origins (e.g. a marketing site) passes them explicitly in `trustedOrigins`.
    trustedOrigins: [
      opts.baseURL,
      ...(isLoopbackBaseUrl(opts.baseURL)
        ? ["http://localhost:8787", "http://localhost:8788", "http://127.0.0.1:8787", "http://127.0.0.1:8788"]
        : []),
      ...(opts.trustedOrigins ?? []),
    ],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      // Enumeration-safe sign-up: no session from sign-up itself (new accounts sign in through the
      // verification link), so a new and an existing address get the same answer.
      autoSignIn: !enumerationSafeSignUp,
      ...(enumerationSafeSignUp
        ? {
            onExistingUserSignUp: async ({ user }: { user: { email: string; name?: string | null } }, request?: Request) => {
              await opts.onExistingAccountSignUp!({ email: user.email, name: user.name ?? null }, request);
            },
          }
        : {}),
      password: {
        hash: (password) => hashPassword(password),
        verify: ({ hash, password }) => verifyPassword(password, hash),
      },
    },
    ...(opts.sendVerificationEmail
      ? {
          emailVerification: {
            sendOnSignUp: true,
            autoSignInAfterVerification: true,
            expiresIn: 60 * 60 * 24, // 24h link
            sendVerificationEmail: async ({ user, url }: { user: { email: string; name?: string | null }; url: string }) => {
              await opts.sendVerificationEmail!({ email: user.email, name: user.name ?? null, url });
            },
          },
        }
      : {}),
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
      },
      ...(opts.runInBackground ? { backgroundTasks: { handler: opts.runInBackground } } : {}),
      ...(cookieDomain
        ? {
            crossSubDomainCookies: {
              enabled: true,
              domain: cookieDomain,
            },
          }
        : {}),
    },
  } satisfies BetterAuthOptions;
}

export function createOpenFiliateAuth(opts: CreateAuthOptions) {
  return betterAuth({
    ...buildBaseAuthOptions(opts),
    plugins: [
      bearer(),
      organization({
        allowUserToCreateOrganization: opts.allowUserToCreateOrganization ?? true,
      }),
    ],
  });
}

export type OpenFiliateBetterAuth = ReturnType<typeof createOpenFiliateAuth>;

export interface CreateMagicLinkAuthOptions extends CreateAuthOptions {
  /** Receives the raw emailed token; the host builds its own scanner-safe link and sends the email. */
  sendMagicLink: (input: { email: string; token: string }) => Promise<void>;
}

/**
 * The same Better Auth instance plus the official magic-link plugin, configured for passwordless
 * sign-in of EXISTING accounts only:
 * - 256-bit CSPRNG tokens, stored hashed (`storeToken: "hashed"`), valid for 15 minutes, consumed
 *   atomically on first use, and never create an account (`disableSignUp`).
 * - Sessions come from the same `createSession` + `setSessionCookie` path as password sign-in, so
 *   cookie name and flags are identical. An unverified account is promoted only after its
 *   pre-existing password/OAuth links and sessions are revoked (the link proves the mailbox).
 *
 * The plugin's own verify route is a GET, which mail scanners (e.g. Microsoft Safe Links) would
 * trigger. Hosts must therefore NOT mount this instance on a public catch-all; they call
 * `auth.api.signInMagicLink` / `auth.api.magicLinkVerify` server-side from their own POST routes.
 */
export function createOpenFiliateMagicLinkAuth(opts: CreateMagicLinkAuthOptions) {
  return betterAuth({
    ...buildBaseAuthOptions(opts),
    plugins: [
      bearer(),
      organization({
        allowUserToCreateOrganization: opts.allowUserToCreateOrganization ?? true,
      }),
      magicLink({
        storeToken: "hashed",
        disableSignUp: true,
        expiresIn: MAGIC_LINK_TTL_MS / 1000,
        generateToken: () => generateMagicLinkToken(),
        sendMagicLink: async ({ email, token }) => {
          await opts.sendMagicLink({ email, token });
        },
      }),
    ],
  });
}

/** Better Auth's storage key for a hashed magic-link token (`magic-link:` + base64url(SHA-256)). */
export async function betterAuthMagicLinkIdentifier(token: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return `magic-link:${btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

export function mapBetterAuthRoleToOrgRole(role?: string | null): OrgRole {
  const normalized = (role ?? "").trim().toLowerCase();
  if (normalized === "owner") return "owner";
  if (normalized === "admin") return "admin";
  if (normalized === "finance") return "finance";
  if (normalized === "developer") return "developer";
  if (normalized === "partner_manager") return "partner_manager";
  if (normalized === "viewer") return "viewer";
  // Least-privilege default for Better Auth 'member' or unknown custom roles
  return "viewer";
}

export interface BetterAuthResolvedSession {
  userId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  image?: string | null;
  activeOrganizationId: string | null;
  sessionId: string;
  role: OrgRole;
}

/**
 * Resolves a live Better Auth session from request Cookies or Authorization Bearer token.
 * Safe to invoke on every API request; returns `null` cleanly when no Better Auth session is present.
 */
export async function resolveBetterAuthSession(opts: {
  db: D1Database;
  secret: string;
  request: Request;
  orgId?: string;
  allowUnassignedUser?: boolean;
  googleClientId?: string;
  googleClientSecret?: string;
}): Promise<BetterAuthResolvedSession | null> {
  const cookieHeader = opts.request.headers.get("Cookie") ?? "";
  const authHeader = opts.request.headers.get("Authorization") ?? "";
  const hasBaCookie = cookieHeader.includes("better-auth.session_token");
  const hasNonApiKeyBearer = authHeader.startsWith("Bearer ") && !authHeader.startsWith("Bearer of_");
  if (!hasBaCookie && !hasNonApiKeyBearer) return null;

  try {
    const url = new URL(opts.request.url);
    const auth = createOpenFiliateAuth({
      db: opts.db,
      secret: opts.secret,
      baseURL: url.origin,
      googleClientId: opts.googleClientId,
      googleClientSecret: opts.googleClientSecret,
    });
    const sessionData = await auth.api.getSession({ headers: opts.request.headers });
    if (!sessionData?.user || !sessionData?.session) return null;

    const explicitTargetOrg = opts.orgId && opts.orgId !== "org_default" ? opts.orgId : null;
    let activeOrgId =
      explicitTargetOrg ??
      (sessionData.session as { activeOrganizationId?: string | null }).activeOrganizationId ??
      opts.orgId ??
      null;

    let resolvedRole: OrgRole | null = null;
    if (activeOrgId) {
      const mem = await opts.db
        .prepare("SELECT role FROM ba_member WHERE organization_id = ? AND user_id = ? LIMIT 1")
        .bind(activeOrgId, sessionData.user.id)
        .first<{ role: string }>()
        .catch(() => null);
      if (mem?.role) {
        resolvedRole = mapBetterAuthRoleToOrgRole(mem.role);
      } else {
        const orgMem = await opts.db
          .prepare("SELECT role FROM org_memberships WHERE org_id = ? AND user_id = ? LIMIT 1")
          .bind(activeOrgId, sessionData.user.id)
          .first<{ role: string }>()
          .catch(() => null);
        if (orgMem?.role) {
          resolvedRole = isValidOrgRole(orgMem.role) ? orgMem.role : mapBetterAuthRoleToOrgRole(orgMem.role);
        }
      }
    }
    if (!resolvedRole && (!opts.orgId || opts.orgId === "org_default")) {
      const fallbackMem = await opts.db
        .prepare("SELECT organization_id, role FROM ba_member WHERE user_id = ? ORDER BY created_at ASC LIMIT 1")
        .bind(sessionData.user.id)
        .first<{ organization_id: string; role: string }>()
        .catch(() => null);
      if (fallbackMem?.role) {
        activeOrgId = fallbackMem.organization_id;
        resolvedRole = mapBetterAuthRoleToOrgRole(fallbackMem.role);
      }
    }
    if (!resolvedRole && sessionData.user.email && sessionData.user.emailVerified === true) {
      const adminRow = await opts.db
        .prepare(
          "SELECT org_id, role, password_hash FROM admin_users WHERE (? IS NULL OR org_id = ?) AND LOWER(email) = LOWER(?) LIMIT 1",
        )
        .bind(activeOrgId, activeOrgId, sessionData.user.email)
        .first<{ org_id: string; role: OrgRole; password_hash?: string | null }>()
        .catch(() => null);
      if (adminRow?.role) {
        activeOrgId = adminRow.org_id || activeOrgId;
        resolvedRole = adminRow.role;
      }
    }

    // Security: Never escalate an unmapped user to default 'owner' unless caller is a user-level bootstrap/me endpoint
    if (!resolvedRole && !opts.allowUnassignedUser) return null;

    return {
      userId: sessionData.user.id,
      email: sessionData.user.email,
      emailVerified: Boolean(sessionData.user.emailVerified),
      name: sessionData.user.name,
      image: sessionData.user.image ?? null,
      activeOrganizationId: activeOrgId,
      sessionId: sessionData.session.id,
      role: resolvedRole ?? "owner",
    };
  } catch {
    return null;
  }
}
