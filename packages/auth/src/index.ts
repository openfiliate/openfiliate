import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, isAPIError } from "better-auth/api";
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
   * on request (`/api/auth/send-verification-email`).
   *
   * Hosts must NOT email `url` (Better Auth's GET `/verify-email` route, which mail scanners would
   * trigger by prefetching it; that route refuses verification). Build a link to a page of your own
   * from `token` instead; the page confirms with a POST that calls {@link confirmBetterAuthEmail}.
   */
  sendVerificationEmail?: (input: { email: string; name: string | null; url: string; token: string }) => Promise<void>;
  /**
   * Only for the host's POST confirmation route ({@link confirmBetterAuthEmail} sets it): the password
   * the person who opened the emailed link typed. `passwordMode: "signup"` means "the password I signed
   * up with" (it must match; nothing set up before is touched); `"new"` (default) means a new password
   * that replaces one set before the address was proven (that one may belong to someone else).
   */
  emailConfirmation?: { password: string | null; passwordMode?: "signup" | "new" };
  /**
   * Host hook, run on EVERY proof of the address (email confirmation, Google proving it, an emailed
   * password reset, a sign-in link: all go through {@link proveBetterAuthEmail}) BEFORE the account is
   * marked proven. `setterProven` is true when whoever set the account's sign-in methods is evidently
   * the prover (no password, a password already proven, or the confirmer typed the sign-up password):
   * nothing needs to end. When false, an earlier registrant may have used the account: the host ends
   * everything tied to the person (its own sessions, OAuth grants, ...) and suspends workspace access
   * they could have added (API keys, teammates, webhooks, integrations) for the owner to review.
   * Throwing aborts the proof: nothing is changed or marked proven, so a later proof runs it again.
   */
  onEmailProven?: (input: { userId: string; email: string; setterProven: boolean }) => Promise<void>;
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

/**
 * `ba_verification` row recording that every credential on the account was set (or dropped) by
 * someone who proved control of the mailbox: on email confirmation, on a provider sign-in that
 * proved the address, or on an emailed password reset. Never expires.
 */
const EMAIL_PROVEN_PREFIX = "email_proven:";
const NEVER_EXPIRES_MS = 253_402_300_799_000; // 9999-12-31

export async function markBetterAuthCredentialsProven(db: D1Database, userId: string): Promise<void> {
  if (!userId) return;
  const nowMs = Date.now();
  await db
    .batch([
      db.prepare("DELETE FROM ba_verification WHERE identifier = ?").bind(`${EMAIL_PROVEN_PREFIX}${userId}`),
      db
        .prepare("INSERT INTO ba_verification (id, identifier, value, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(`bav_proven_${userId}`, `${EMAIL_PROVEN_PREFIX}${userId}`, String(nowMs), NEVER_EXPIRES_MS, nowMs, nowMs),
    ])
    .catch(() => {});
}

async function credentialState(db: D1Database, userId: string): Promise<{ creds: number; proven: boolean } | null> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM ba_account WHERE user_id = ? AND provider_id = 'credential') AS creds,
         (SELECT COUNT(*) FROM ba_verification WHERE identifier = ?) AS proven`,
    )
    .bind(userId, `${EMAIL_PROVEN_PREFIX}${userId}`)
    .first<{ creds: number; proven: number }>()
    .catch(() => null);
  return row ? { creds: Number(row.creds), proven: Number(row.proven) > 0 } : null;
}

/**
 * Whether the account's sign-in methods can be trusted to belong to the address owner: it has no
 * password, or its password was set by someone who proved the mailbox (see
 * {@link markBetterAuthCredentialsProven}). A linked Google account does not make an unproven password
 * trustworthy: a password chosen at sign-up and never re-proven may be an earlier registrant's (account
 * pre-hijacking), so hosts must not hand such an account anything keyed only by its email address
 * (e.g. memberships of other records). Google proving the address drops such a password (see the
 * account-link guard and Google sign-in below), after which the account is trusted again.
 */
export async function betterAuthCredentialsTrusted(db: D1Database, userId: string): Promise<boolean> {
  if (!userId) return false;
  const state = await credentialState(db, userId);
  if (!state) return false;
  return state.creds === 0 || state.proven;
}

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

/**
 * Whether a Google ID token (as received from Google's token endpoint) says Google verified `email`:
 * issued by Google, for this app when the client ID is known, naming this exact address as verified.
 */
function googleIdTokenVouchesFor(idToken: unknown, email: string, googleClientId?: string | null): boolean {
  try {
    const payload = String(idToken ?? "").split(".")[1] ?? "";
    if (!payload || !email) return false;
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "="));
    const claims = JSON.parse(json) as { iss?: unknown; aud?: unknown; email?: unknown; email_verified?: unknown };
    const clientId = googleClientId?.trim();
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    return (
      typeof claims.iss === "string" &&
      GOOGLE_ISSUERS.has(claims.iss) &&
      (!clientId || audiences.includes(clientId)) &&
      typeof claims.email === "string" &&
      claims.email.trim().toLowerCase() === email.trim().toLowerCase() &&
      (claims.email_verified === true || claims.email_verified === "true")
    );
  } catch {
    return false;
  }
}

/**
 * Whether Google vouches for `email` on this account: a linked Google account whose ID token (as
 * received from Google's token endpoint at sign-in) names this exact address as verified. A verified
 * address alone is not enough for "Sign in with Google" hand-offs: it may have been confirmed by a
 * prefetched link, and the password may be an earlier registrant's. Hand-offs must ALSO require
 * {@link betterAuthCredentialsTrusted}: Better Auth does not record how a session signed in, so a
 * session on an account that still has an unproven password may be that earlier registrant's.
 */
export async function betterAuthGoogleVouchesFor(db: D1Database, userId: string, email: string, googleClientId?: string | null): Promise<boolean> {
  if (!userId || !email) return false;
  const row = await db
    .prepare("SELECT id_token FROM ba_account WHERE user_id = ? AND provider_id = 'google' ORDER BY updated_at DESC LIMIT 1")
    .bind(userId)
    .first<{ id_token: string | null }>()
    .catch(() => null);
  return googleIdTokenVouchesFor(row?.id_token, email, googleClientId);
}

/** What a proof does to the account's password when the prover may not be whoever set it. */
export type ProofPasswordChange = "keep" | "drop" | { hash: string };

/**
 * The ONE place an address becomes proven (email confirmation, Google, an emailed password reset, a
 * sign-in link). Order matters: the host hook runs first (so a failure changes nothing and the next
 * proof runs it again), then, when `setterProven` is false, the unproven password is replaced or
 * dropped, every Better Auth session but `exceptSessionId` (the prover's own) ends, an unfinished 2FA
 * setup is dropped and the host's `users.session_version` mirror is bumped; last the account is marked
 * proven. When `setterProven` is true nothing ends (a `{ hash }` password is still applied: the
 * prover's own choice).
 */
export async function proveBetterAuthEmail(
  db: D1Database,
  user: { id: string; email: string },
  opts: {
    setterProven: boolean;
    password?: ProofPasswordChange;
    exceptSessionId?: string;
    onEmailProven?: CreateAuthOptions["onEmailProven"];
  },
): Promise<void> {
  if (!user.id) return;
  if (opts.onEmailProven) {
    await opts.onEmailProven({ userId: user.id, email: user.email.trim().toLowerCase(), setterProven: opts.setterProven });
  }
  const password = opts.password ?? "keep";
  const nowMs = Date.now();
  const passwordStmt =
    password === "drop"
      ? db.prepare("DELETE FROM ba_account WHERE user_id = ? AND provider_id = 'credential'").bind(user.id)
      : password !== "keep"
        ? db.prepare("UPDATE ba_account SET password = ?, updated_at = ? WHERE user_id = ? AND provider_id = 'credential'").bind(password.hash, nowMs, user.id)
        : null;
  if (opts.setterProven) {
    if (passwordStmt) await passwordStmt.run().catch(() => {});
    // An unfinished 2FA setup started before the proof is dropped either way (harmless to redo).
    await db
      .prepare("DELETE FROM brand_two_factor WHERE email = ? AND enabled_at IS NULL")
      .bind(user.email.trim().toLowerCase())
      .run()
      .catch(() => {});
    await markBetterAuthCredentialsProven(db, user.id);
    return;
  }
  await db
    .batch([
      ...(passwordStmt ? [passwordStmt] : []),
      opts.exceptSessionId
        ? db.prepare("DELETE FROM ba_session WHERE user_id = ? AND id != ?").bind(user.id, opts.exceptSessionId)
        : db.prepare("DELETE FROM ba_session WHERE user_id = ?").bind(user.id),
    ])
    .catch(() => {});
  // A second factor that is already ON is kept. Hosts never required a verified address before this
  // point, so a real owner's long-standing account can look "unverified"; proving the mailbox must not
  // strip their 2FA. An earlier registrant can't have one: turning 2FA on requires a verified address.
  // Only an unfinished setup (no enabled_at) is dropped with the password.
  await db
    .prepare("DELETE FROM brand_two_factor WHERE email = ? AND enabled_at IS NULL")
    .bind(user.email.trim().toLowerCase())
    .run()
    .catch(() => {});
  // Hosts that mirror credentials into their own user table (Cloud control plane). A legacy password
  // mirrored there is retired with the unproven one.
  await db
    .prepare("UPDATE users SET password_hash = 'reset_required' WHERE LOWER(email) = LOWER(?) AND password_hash IS NOT NULL")
    .bind(user.email)
    .run()
    .catch(() => {});
  // Every session token keyed to that table's version ends, whether or not the row has a password:
  // rows created for Better Auth users have none, and a session minted from an unproven sign-in (e.g. a
  // workspace switch) must not survive the owner's proof.
  await db
    .prepare("UPDATE users SET session_version = COALESCE(session_version, 1) + 1 WHERE id = ? OR LOWER(email) = LOWER(?)")
    .bind(user.id, user.email)
    .run()
    .catch(() => {});
  await markBetterAuthCredentialsProven(db, user.id);
}

/** The Better Auth session id behind the session cookie in `setCookies` (null when none). */
export async function betterAuthSessionIdFromCookies(db: D1Database, setCookies: string[]): Promise<string | null> {
  for (const ck of setCookies) {
    const m = /^(?:__Secure-)?better-auth\.session_token=([^;]+)/.exec(ck.trim());
    if (!m) continue;
    let value = m[1]!;
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep raw
    }
    const token = value.split(".")[0] ?? "";
    if (!token) continue;
    const row = await db
      .prepare("SELECT id FROM ba_session WHERE token = ? LIMIT 1")
      .bind(token)
      .first<{ id: string }>()
      .catch(() => null);
    if (row?.id) return row.id;
  }
  return null;
}

/**
 * Google just proved the address on this account (a link, or a sign-in with a linked Google account).
 * If a password set before any mailbox proof is still there, it may be an earlier registrant's: it is
 * dropped and every other session and host-issued access ends. Then the account is marked proven (and
 * its address verified).
 */
async function proveAddressThroughGoogle(
  db: D1Database,
  user: { id: string; email: string; emailVerified: boolean },
  opts: { exceptSessionId?: string; onEmailProven?: CreateAuthOptions["onEmailProven"] },
): Promise<void> {
  const state = await credentialState(db, user.id);
  if (!state) return;
  if (!state.proven) {
    const setterProven = state.creds === 0;
    await proveBetterAuthEmail(db, user, {
      setterProven,
      password: setterProven ? "keep" : "drop",
      exceptSessionId: opts.exceptSessionId,
      onEmailProven: opts.onEmailProven,
    });
  }
  if (!user.emailVerified) {
    await db
      .prepare("UPDATE ba_user SET email_verified = 1, updated_at = ? WHERE id = ?")
      .bind(Date.now(), user.id)
      .run()
      .catch(() => {});
  }
}

function buildBaseAuthOptions(opts: CreateAuthOptions, resendConfirmation?: (email: string) => Promise<void>) {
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
      // Better Auth's default refuses to link Google to an account whose address isn't verified yet
      // ("account not linked"), which strands people who signed up by email but never confirmed. The
      // provider only links when Google itself verified the same address; the guard below then drops
      // the unproven password and every session before the link is written.
      accountLinking: {
        requireLocalEmailVerified: false,
      },
    },
    databaseHooks: {
      account: {
        create: {
          // Pre-account-hijack guard. Email/password sign-up does not prove ownership of the
          // address, so someone can register a victim's email first. When the real owner later
          // signs in with a provider that HAS verified the address, the provider account is linked
          // to that same user. Any password not set through a mailbox proof is dropped at that
          // moment (and existing sessions are revoked), so the earlier registrant is locked out
          // instead of keeping a working password on the owner's account. This holds even when the
          // address already looks verified: older confirmation links were GETs a mail scanner could
          // spend. Only Google's own ID token for this app, saying it verified this exact address,
          // counts as proof (and only then is the address marked verified).
          before: async (account) => {
            const providerId = String((account as { providerId?: string }).providerId ?? "");
            const userId = String((account as { userId?: string }).userId ?? "");
            if (!userId || providerId !== "google") return;
            const userRow = await opts.db
              .prepare("SELECT email, email_verified FROM ba_user WHERE id = ? LIMIT 1")
              .bind(userId)
              .first<{ email: string; email_verified: number }>()
              .catch(() => null);
            if (!userRow) return;
            if (!googleIdTokenVouchesFor((account as { idToken?: unknown }).idToken, userRow.email, googleClientId)) return;
            await proveAddressThroughGoogle(
              opts.db,
              { id: userId, email: userRow.email, emailVerified: Boolean(userRow.email_verified) },
              { onEmailProven: opts.onEmailProven },
            );
          },
        },
      },
      session: {
        create: {
          // A sign-in with an already-linked Google account proves the address too. Accounts linked
          // before the guard above covered verified addresses may still carry an earlier registrant's
          // password: it is dropped here, and every other session ends (this one is the owner's).
          after: async (session, ctx) => {
            const path = String((ctx as { path?: string } | null | undefined)?.path ?? "");
            const params = (ctx as { params?: Record<string, unknown> } | null | undefined)?.params ?? {};
            const body = (ctx as { body?: Record<string, unknown> } | null | undefined)?.body ?? {};
            const viaGoogle =
              (path.startsWith("/callback/") && (params.id === "google" || path === "/callback/google")) ||
              (path === "/sign-in/social" && body.provider === "google" && Boolean(body.idToken));
            const s = session as { id?: string; userId?: string };
            if (!viaGoogle || !s.id || !s.userId) return;
            const userRow = await opts.db
              .prepare("SELECT email, email_verified FROM ba_user WHERE id = ? LIMIT 1")
              .bind(s.userId)
              .first<{ email: string; email_verified: number }>()
              .catch(() => null);
            if (!userRow) return;
            const state = await credentialState(opts.db, s.userId);
            if (!state || state.proven) return;
            if (!(await betterAuthGoogleVouchesFor(opts.db, s.userId, userRow.email, googleClientId))) return;
            // The sign-in itself already succeeded: a failed host hook leaves the account unproven
            // (the next Google sign-in runs the proof again) instead of failing the sign-in.
            await proveAddressThroughGoogle(
              opts.db,
              { id: s.userId, email: userRow.email, emailVerified: Boolean(userRow.email_verified) },
              { exceptSessionId: s.id, onEmailProven: opts.onEmailProven },
            ).catch(() => {});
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
            onExistingUserSignUp: async (
              { user }: { user: { email: string; name?: string | null; emailVerified?: boolean } },
              request?: Request,
            ) => {
              // Not confirmed yet: signing up again is how people get a fresh confirmation link
              // (the answer is the same either way). Whoever opens it chooses the password.
              if (!user.emailVerified && resendConfirmation) {
                await resendConfirmation(user.email);
                return;
              }
              await opts.onExistingAccountSignUp!({ email: user.email, name: user.name ?? null }, request);
            },
          }
        : {}),
      // An emailed reset proves the mailbox: every other session ends and the new password is trusted.
      // Whatever an earlier registrant set up goes through the same proof as any other.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }: { user: { id: string; email: string } }) => {
        const state = await credentialState(opts.db, user.id);
        if (state?.proven) return;
        // A credential created by this very reset means there was no earlier password to distrust.
        const cred = await opts.db
          .prepare("SELECT created_at FROM ba_account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1")
          .bind(user.id)
          .first<{ created_at: number }>()
          .catch(() => null);
        const freshCredential = Boolean(cred && Number(cred.created_at) >= Date.now() - 60_000);
        await proveBetterAuthEmail(opts.db, user, { setterProven: freshCredential, onEmailProven: opts.onEmailProven });
      },
      password: {
        hash: (password) => hashPassword(password),
        verify: ({ hash, password }) => verifyPassword(password, hash),
      },
    },
    ...(opts.sendVerificationEmail || opts.emailConfirmation
      ? {
          emailVerification: {
            sendOnSignUp: Boolean(opts.sendVerificationEmail),
            autoSignInAfterVerification: true,
            expiresIn: 60 * 60 * 24, // 24h link
            ...(opts.sendVerificationEmail
              ? {
                  sendVerificationEmail: async ({ user, url, token }: { user: { email: string; name?: string | null }; url: string; token: string }) => {
                    await opts.sendVerificationEmail!({ email: user.email, name: user.name ?? null, url, token });
                  },
                }
              : {}),
            // Confirmation is never a GET: mail scanners prefetch emailed links, and the person who set
            // the password at sign-up may not own the address. Only a host's POST route (through
            // `confirmBetterAuthEmail`) confirms; it revokes every earlier session and replaces the
            // earlier password with the one the address owner chose on the confirmation page.
            beforeEmailVerification: async (user: { id: string; email: string }, request?: Request) => {
              if (request || !opts.emailConfirmation) {
                throw new APIError("FORBIDDEN", {
                  code: "CONFIRM_ON_PAGE",
                  message: "Open the link from your email and confirm on the page it shows.",
                });
              }
              const password = opts.emailConfirmation.password ?? "";
              const credential = await opts.db
                .prepare("SELECT id, password FROM ba_account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1")
                .bind(user.id)
                .first<{ id: string; password: string | null }>();
              if (credential && !password) {
                throw new APIError("BAD_REQUEST", {
                  code: "PASSWORD_REQUIRED",
                  message: "Choose a password (at least 8 characters) to confirm your email.",
                });
              }
              if (password && (password.length < 8 || password.length > 128)) {
                throw new APIError("BAD_REQUEST", {
                  code: "PASSWORD_INVALID_LENGTH",
                  message: "Choose a password between 8 and 128 characters.",
                });
              }
              // Whoever typed the sign-up password set the account up: nothing ends and nothing is
              // suspended. A new password (the sign-up one may be someone else's) replaces it, ends every
              // earlier session and has the host suspend what was added before for the owner's review.
              const state = await credentialState(opts.db, user.id);
              const sameRegistrant = Boolean(
                credential?.password && password && (await verifyPassword(password, credential.password).catch(() => false)),
              );
              if (opts.emailConfirmation.passwordMode === "signup" && credential && !sameRegistrant) {
                throw new APIError("BAD_REQUEST", {
                  code: "WRONG_SIGNUP_PASSWORD",
                  message: "That isn't the password this account was created with. Try again, or choose a new password instead.",
                });
              }
              await proveBetterAuthEmail(opts.db, user, {
                setterProven: !credential || Boolean(state?.proven) || sameRegistrant,
                password: credential && !sameRegistrant ? { hash: await hashPassword(password) } : "keep",
                onEmailProven: opts.onEmailProven,
              });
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
  // Late-bound so the sign-up callback can re-send a confirmation link through Better Auth itself.
  let self: { api: { sendVerificationEmail: (input: { body: { email: string } }) => Promise<unknown> } } | null = null;
  const auth = betterAuth({
    ...buildBaseAuthOptions(opts, async (email) => {
      await self?.api.sendVerificationEmail({ body: { email } });
    }),
    plugins: [
      bearer(),
      organization({
        allowUserToCreateOrganization: opts.allowUserToCreateOrganization ?? true,
      }),
    ],
  });
  self = auth as unknown as typeof self;
  return auth;
}

export type OpenFiliateBetterAuth = ReturnType<typeof createOpenFiliateAuth>;

export type ConfirmBetterAuthEmailResult =
  | { ok: true; signedIn: boolean; setCookies: string[] }
  | {
      ok: false;
      code: "invalid_link" | "password_required" | "invalid_password" | "wrong_signup_password" | "confirmation_failed";
      message: string;
    };

/**
 * Confirms an email address from the host's own POST route (the emailed link opens a page; only that
 * page's POST lands here, so scanners prefetching the link confirm nothing). For an account that has a
 * password, `password` is required: with `passwordMode: "signup"` it must be the sign-up password (the
 * confirmer set the account up, so nothing ends); otherwise it replaces the sign-up password (which may
 * be an earlier registrant's), every earlier session ends and the host's `onEmailProven` suspends what
 * was added before. The confirmer is signed in (`setCookies`). An address that was already confirmed
 * answers `signedIn: false` and changes nothing.
 */
export async function confirmBetterAuthEmail(
  opts: CreateAuthOptions & { token: string; password: string | null; passwordMode?: "signup" | "new"; headers: Headers },
): Promise<ConfirmBetterAuthEmailResult> {
  const { token, password, passwordMode, headers, ...authOpts } = opts;
  const auth = createOpenFiliateAuth({ ...authOpts, emailConfirmation: { password, passwordMode } });
  try {
    const res = (await auth.api.verifyEmail({ query: { token }, headers, returnHeaders: true })) as unknown as { headers: Headers };
    const h = res.headers as Headers & { getSetCookie?: () => string[] };
    const setCookies = typeof h.getSetCookie === "function" ? h.getSetCookie() : [h.get("set-cookie") ?? ""].filter(Boolean);
    return { ok: true, signedIn: setCookies.some((c) => /^(__Secure-)?better-auth\.session_token=[^;]+/.test(c.trim())), setCookies };
  } catch (err) {
    const code = isAPIError(err) ? String((err.body as { code?: string } | undefined)?.code ?? "") : "";
    if (code === "PASSWORD_REQUIRED") {
      return { ok: false, code: "password_required", message: "Choose a password (at least 8 characters) to confirm your email." };
    }
    if (code === "PASSWORD_INVALID_LENGTH") {
      return { ok: false, code: "invalid_password", message: "Choose a password between 8 and 128 characters." };
    }
    if (code === "WRONG_SIGNUP_PASSWORD") {
      return {
        ok: false,
        code: "wrong_signup_password",
        message: "That isn't the password this account was created with. Try again, or choose a new password instead.",
      };
    }
    // Better Auth's own refusals (bad / expired token) are API errors; anything else is ours failing.
    if (!isAPIError(err)) {
      return { ok: false, code: "confirmation_failed", message: "We couldn't confirm your email right now. Please try again." };
    }
    return { ok: false, code: "invalid_link", message: "This confirmation link is invalid or has expired." };
  }
}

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
