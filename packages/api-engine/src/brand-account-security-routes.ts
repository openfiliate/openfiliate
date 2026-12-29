/**
 * Account → Security for workspace (brand) users on the self-hosted engine: two-factor sign-in, the
 * second sign-in step, signed-in devices, password change and the workspace rule "require two-factor
 * sign-in for all members". Storage and Better Auth glue live in @openfiliate/auth (brand-security).
 */
import { afterBrandSignIn } from "./brand-sign-in-alert.js";
import type { Context, Hono } from "hono";
import {
  beginBrandTwoFactorSetup,
  brandTwoFactorPolicyBlock,
  brandTwoFactorStatus,
  checkBrandSecondFactor,
  clearBrandMfaPendingCookie,
  disableBrandTwoFactor,
  enableBrandTwoFactor,
  getWorkspaceRequiresTwoFactor,
  forgetOtherBrandDevices,
  issueBetterAuthSession,
  listBrandSessions,
  readBrandMfaPending,
  regenerateBrandRecoveryCodes,
  resolveBetterAuthSession,
  revokeBrandSession,
  revokeOtherBrandSessions,
  setWorkspaceRequiresTwoFactor,
  brandTwoFactorEnabled,
} from "@openfiliate/auth";
import { escapeHtml, hashPassword, signPayloadToken, verifyPassword, type OrgRole, type TenantContext } from "@openfiliate/core";
import { authenticateMerchantRequest, checkAuthRateLimit, requireSigningSecret, type AuthenticatedActor, type ExternalAuthResult } from "./auth.js";
import type { EngineBindings, OpenFiliateService } from "./service.js";

export interface BrandAccountSecurityDeps {
  initRequest: (req: Request) => Promise<{ ctx: TenantContext; db: D1Database; bindings: EngineBindings; service: OpenFiliateService }>;
  externalAuthVerifier?: (request: Request, orgId: string) => Promise<ExternalAuthResult>;
  isSharedDefaultOrg: (orgId: string) => boolean;
}

/** Password hashes that mean "no password of its own" (Google / Better Auth managed, or reset forced). */
const NON_PASSWORD_HASHES = new Set(["better_auth_managed", "reset_required", ""]);

const err = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 429, code: string, message: string) => c.json({ error: { code, message } }, status);

export function registerBrandAccountSecurityRoutes(app: Hono, deps: BrandAccountSecurityDeps): void {
  const { initRequest, externalAuthVerifier, isSharedDefaultOrg } = deps;

  const sessionCookie = (c: Context, token: string) =>
    `of_admin_sess=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${new URL(c.req.url).protocol === "https:" ? "; Secure" : ""}`;

  const signAdminSession = async (secret: string, orgId: string, admin: { id: string; email: string; role: OrgRole; session_version?: number | null }) => {
    const now = Date.now();
    return signPayloadToken(
      { sub: admin.id, orgId, role: admin.role, email: admin.email, scope: "merchant_session", ver: admin.session_version ?? 1, iat: now, exp: now + 7 * 86_400_000 },
      secret,
    );
  };

  const sendSecurityEmail = async (service: OpenFiliateService, db: D1Database, orgId: string, to: string, kind: "two_factor_off" | "password_changed") => {
    const subject = kind === "two_factor_off" ? "Two-factor sign-in was turned off" : "Your password was changed";
    const what = kind === "two_factor_off" ? "Two-factor sign-in was turned off for your workspace account." : "The password for your workspace account was changed.";
    const tail = "If this wasn't you, reset your password right away and turn two-factor sign-in back on under Account → Security.";
    await service
      .dispatchAndLogEmail(db, {
        orgId,
        template: kind === "two_factor_off" ? "admin.two_factor_disabled" : "admin.password_changed",
        to,
        fromName: "OpenFiliate Security",
        subject,
        html: `<p>${escapeHtml(what)}</p><p>${escapeHtml(tail)}</p>`,
        text: `${what}\n\n${tail}`,
      })
      .catch(() => {});
  };

  /** The signed-in person (never an API key), with both of their user rows. */
  const accountAuth = async (c: Context) => {
    if (externalAuthVerifier) {
      return { error: err(c, 404, "not_found", "Account security is managed by the hosting control plane.") };
    }
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return { error: c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status) };
    const secret = secretRes.secret;
    const authRes = await authenticateMerchantRequest({
      request: c.req.raw,
      db,
      orgId: ctx.orgId,
      signingSecret: secret,
      isDefaultSharedOrg: isSharedDefaultOrg,
      skipTwoFactorPolicy: true,
    });
    if (!authRes.ok) return { error: c.json({ error: { code: authRes.code, message: authRes.message } }, authRes.status) };
    const actor: AuthenticatedActor = authRes.actor;
    if (actor.actorType !== "merchant_user" || !actor.email) {
      return { error: err(c, 403, "signed_in_person_required", "Only a signed-in person can change account security, not an API key.") };
    }
    const email = actor.email.trim().toLowerCase();
    const ba = await resolveBetterAuthSession({ db, secret, request: c.req.raw, orgId: ctx.orgId });
    const baUserId =
      ba?.userId ??
      (await db.prepare("SELECT id FROM ba_user WHERE LOWER(email) = ? LIMIT 1").bind(email).first<{ id: string }>().catch(() => null))?.id ??
      null;
    const admin = await db
      .prepare("SELECT id, email, role, password_hash, COALESCE(session_version, 1) AS session_version FROM admin_users WHERE org_id = ? AND LOWER(email) = ? LIMIT 1")
      .bind(actor.orgId || ctx.orgId, email)
      .first<{ id: string; email: string; role: OrgRole; password_hash: string | null; session_version: number }>()
      .catch(() => null);
    return { ctx, db, service, secret, actor, email, orgId: actor.orgId || ctx.orgId, baUserId, currentSessionId: ba?.sessionId ?? null, admin, viaBetterAuth: Boolean(ba) };
  };
  type Account = Exclude<Awaited<ReturnType<typeof accountAuth>>, { error: Response }>;

  const limited = async (a: Account, what: string) => !(await checkAuthRateLimit(a.db, `brand_${what}:${a.orgId}:${a.email}`, 8, 600_000));

  /** Signs out the person's other devices: other Better Auth sessions and every older session token. */
  const signOutOtherDevices = async (c: Context, a: Account, opts: { passwordChanged?: boolean } = {}) => {
    const removed = a.baUserId ? await revokeOtherBrandSessions(a.db, a.baUserId, a.currentSessionId) : 0;
    await forgetOtherBrandDevices({ db: a.db, signingSecret: a.secret, email: a.email, request: c.req.raw });
    return { removed, token: await endAdminSessionTokens(c, a, opts) };
  };

  /** Ends every older session token of this person (they aren't tied to a listed session); keeps THIS device signed in. */
  const endAdminSessionTokens = async (c: Context, a: Account, opts: { passwordChanged?: boolean } = {}): Promise<string | undefined> => {
    let token: string | undefined;
    if (a.admin) {
      const now = Date.now();
      await a.db
        .prepare(
          `UPDATE admin_users SET session_version = COALESCE(session_version, 1) + 1${opts.passwordChanged ? ", password_updated_at = ?" : ""} WHERE id = ? AND org_id = ?`,
        )
        .bind(...(opts.passwordChanged ? [now] : []), a.admin.id, a.orgId)
        .run();
      // Keep THIS device signed in when it uses the older session token.
      if (!a.currentSessionId) {
        token = await signAdminSession(a.secret, a.orgId, { ...a.admin, session_version: (a.admin.session_version ?? 1) + 1 });
        c.header("Set-Cookie", sessionCookie(c, token), { append: true });
      }
    }
    return token;
  };

  // Second sign-in step: the password (or Google) was right; now the code.
  app.post("/auth/two-factor/verify", async (c) => {
    if (externalAuthVerifier) return err(c, 404, "not_found", "Sign-in is managed by the hosting control plane.");
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    // A cross-site form can't send JSON, so it can't finish someone else's sign-in in this browser.
    if (!(c.req.header("content-type") ?? "").toLowerCase().includes("application/json")) {
      return err(c, 400, "json_required", "Send the code as JSON.");
    }
    const pending = await readBrandMfaPending(c.req.raw, secretRes.secret);
    if (!pending) return err(c, 401, "two_factor_session_expired", "This sign-in step has expired. Sign in again.");
    if (!(await checkAuthRateLimit(db, `brand_2fa:${ctx.orgId}:${pending.email}`, 8, 600_000))) {
      return err(c, 429, "rate_limited", "Too many attempts; please wait a few minutes.");
    }
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown; recoveryCode?: unknown };
    const check = await checkBrandSecondFactor(db, pending.email, secretRes.secret, body);
    if (!check.ok) return err(c, 400, "invalid_code", "That code didn't work. Try the newest code, or a recovery code.");

    let token: string | undefined;
    if (pending.kind === "ba") {
      const user = await db.prepare("SELECT id, email FROM ba_user WHERE id = ? LIMIT 1").bind(pending.userId).first<{ id: string; email: string }>();
      if (!user || user.email.trim().toLowerCase() !== pending.email) return err(c, 401, "two_factor_session_expired", "This sign-in step has expired. Sign in again.");
      const issued = await issueBetterAuthSession({ db, secret: secretRes.secret, baseURL: new URL(c.req.url).origin, userId: user.id, request: c.req.raw });
      c.header("Set-Cookie", issued.setCookie, { append: true });
    } else {
      const admin = await db
        .prepare("SELECT id, email, role, COALESCE(session_version, 1) AS session_version FROM admin_users WHERE id = ? AND org_id = ? LIMIT 1")
        .bind(pending.userId, pending.orgId ?? ctx.orgId)
        .first<{ id: string; email: string; role: OrgRole; session_version: number }>();
      if (!admin || admin.email.trim().toLowerCase() !== pending.email) return err(c, 401, "two_factor_session_expired", "This sign-in step has expired. Sign in again.");
      token = await signAdminSession(secretRes.secret, pending.orgId ?? ctx.orgId, admin);
      c.header("Set-Cookie", sessionCookie(c, token), { append: true });
    }
    await db.prepare("UPDATE admin_users SET last_login_at = ? WHERE org_id = ? AND LOWER(email) = ?").bind(Date.now(), ctx.orgId, pending.email).run().catch(() => {});
    c.header("Set-Cookie", clearBrandMfaPendingCookie(c.req.url), { append: true });
    const deviceCookie = await afterBrandSignIn(c, { db, service, orgId: ctx.orgId, signingSecret: secretRes.secret, email: pending.email }).catch(() => null);
    if (deviceCookie) c.header("Set-Cookie", deviceCookie, { append: true });
    await service.writeAuditLog(db, ctx.orgId, "merchant_user", pending.userId, "admin.two_factor_sign_in", "admin_user", pending.userId, { via: check.via }).catch(() => {});
    return c.json({ ok: true, usedRecoveryCode: check.via === "recovery", ...(token ? { token } : {}) });
  });

  app.get("/auth/account/security", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    const baPw = a.baUserId
      ? await a.db
          .prepare("SELECT password FROM ba_account WHERE user_id = ? AND provider_id = 'credential' AND password IS NOT NULL LIMIT 1")
          .bind(a.baUserId)
          .first<{ password: string }>()
          .catch(() => null)
      : null;
    return c.json({
      email: a.email,
      twoFactor: await brandTwoFactorStatus(a.db, a.email),
      twoFactorSetupRequired: Boolean(await brandTwoFactorPolicyBlock(a.db, a.orgId, a.email)),
      sessions: await listBrandSessions(a.db, a.baUserId, a.currentSessionId),
      hasPassword: Boolean(baPw) || Boolean(a.admin?.password_hash && !NON_PASSWORD_HASHES.has(a.admin.password_hash)),
      workspace: { requireTwoFactor: await getWorkspaceRequiresTwoFactor(a.db, a.orgId), canManage: a.actor.role === "owner" },
    });
  });

  app.post("/auth/account/two-factor/setup", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    const res = await beginBrandTwoFactorSetup(a.db, a.email, a.secret);
    if (!res.ok) return err(c, res.status, res.code, res.message);
    return c.json({ secret: res.secret, otpauthUri: res.otpauthUri });
  });

  app.post("/auth/account/two-factor/enable", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    if (await limited(a, "2fa")) return err(c, 429, "rate_limited", "Too many attempts; please wait a few minutes.");
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown };
    const res = await enableBrandTwoFactor(a.db, a.email, a.secret, body.code);
    if (!res.ok) return err(c, res.status, res.code, res.message);
    await a.service.writeAuditLog(a.db, a.orgId, "merchant_user", a.actor.actorId, "admin.two_factor_enabled", "admin_user", a.actor.actorId).catch(() => {});
    return c.json({ enabled: true, recoveryCodes: res.recoveryCodes });
  });

  app.post("/auth/account/two-factor/disable", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    if (!(await brandTwoFactorEnabled(a.db, a.email))) return c.json({ ok: true, enabled: false });
    if (await getWorkspaceRequiresTwoFactor(a.db, a.orgId)) {
      return err(c, 409, "two_factor_required_by_workspace", "This workspace requires two-factor sign-in, so it can't be turned off.");
    }
    if (await limited(a, "2fa")) return err(c, 429, "rate_limited", "Too many attempts; please wait a few minutes.");
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown; recoveryCode?: unknown };
    const check = await checkBrandSecondFactor(a.db, a.email, a.secret, body);
    if (!check.ok) return err(c, 400, "invalid_code", "Enter a current code (or a recovery code) to turn two-factor sign-in off.");
    await disableBrandTwoFactor(a.db, a.email);
    await a.service.writeAuditLog(a.db, a.orgId, "merchant_user", a.actor.actorId, "admin.two_factor_disabled", "admin_user", a.actor.actorId).catch(() => {});
    await sendSecurityEmail(a.service, a.db, a.orgId, a.email, "two_factor_off");
    return c.json({ ok: true, enabled: false });
  });

  app.post("/auth/account/two-factor/recovery-codes", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    if (!(await brandTwoFactorEnabled(a.db, a.email))) return err(c, 400, "two_factor_not_enabled", "Two-factor sign-in is not on.");
    if (await limited(a, "2fa")) return err(c, 429, "rate_limited", "Too many attempts; please wait a few minutes.");
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown };
    const check = await checkBrandSecondFactor(a.db, a.email, a.secret, { code: body.code });
    if (!check.ok) return err(c, 400, "invalid_code", "Enter a current code to make new recovery codes.");
    return c.json({ recoveryCodes: await regenerateBrandRecoveryCodes(a.db, a.email) });
  });

  app.post("/auth/account/sessions/revoke-others", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    const out = await signOutOtherDevices(c, a);
    await a.service.writeAuditLog(a.db, a.orgId, "merchant_user", a.actor.actorId, "admin.sessions_revoked", "admin_user", a.actor.actorId, { removed: out.removed }).catch(() => {});
    return c.json({ ok: true, removed: out.removed, ...(out.token ? { token: out.token } : {}) });
  });

  app.delete("/auth/account/sessions/:sessionId", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    const ok = a.baUserId ? await revokeBrandSession(a.db, a.baUserId, c.req.param("sessionId")) : false;
    if (!ok) return err(c, 404, "session_not_found", "That session was not found. It may have already ended.");
    await a.service.writeAuditLog(a.db, a.orgId, "merchant_user", a.actor.actorId, "admin.session_revoked", "admin_user", a.actor.actorId).catch(() => {});
    const token = await endAdminSessionTokens(c, a);
    return c.json({ ok: true, ...(token ? { token } : {}) });
  });

  app.post("/auth/account/password", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    const body = (await c.req.json().catch(() => ({}))) as { currentPassword?: unknown; newPassword?: unknown };
    const current = typeof body.currentPassword === "string" ? body.currentPassword : "";
    const next = typeof body.newPassword === "string" ? body.newPassword : "";
    if (next.length < 8 || next.length > 256) return err(c, 400, "weak_password", "Choose a new password of at least 8 characters.");
    if (await limited(a, "pw_change")) return err(c, 429, "rate_limited", "Too many attempts; please wait a few minutes.");
    const baAcc = a.baUserId
      ? await a.db
          .prepare("SELECT id, password FROM ba_account WHERE user_id = ? AND provider_id = 'credential' AND password IS NOT NULL LIMIT 1")
          .bind(a.baUserId)
          .first<{ id: string; password: string }>()
          .catch(() => null)
      : null;
    const legacyHash = a.admin?.password_hash && !NON_PASSWORD_HASHES.has(a.admin.password_hash) ? a.admin.password_hash : null;
    // The current password is checked only against the credential of the account this session
    // belongs to (a Better Auth user, or the workspace's own admin row), never "any password that
    // shares this email".
    const ownHash = a.viaBetterAuth ? (baAcc?.password ?? null) : legacyHash;
    if (!ownHash) {
      return err(c, 400, "no_password", "Your account signs in without a password (for example with Google). Use “Reset password” on the sign-in page to set one.");
    }
    const okCurrent = await verifyPassword(current, ownHash);
    if (!okCurrent) return err(c, 400, "invalid_current_password", "Your current password isn't right.");
    if (current === next) return err(c, 400, "same_password", "Choose a password you haven't used for this account.");
    const newHash = await hashPassword(next);
    const now = Date.now();
    if (baAcc) await a.db.prepare("UPDATE ba_account SET password = ?, updated_at = ? WHERE id = ?").bind(newHash, now, baAcc.id).run();
    if (legacyHash && a.admin) await a.db.prepare("UPDATE admin_users SET password_hash = ? WHERE id = ? AND org_id = ?").bind(newHash, a.admin.id, a.orgId).run();
    const out = await signOutOtherDevices(c, a, { passwordChanged: true });
    await a.service.writeAuditLog(a.db, a.orgId, "merchant_user", a.actor.actorId, "admin.password_changed", "admin_user", a.actor.actorId).catch(() => {});
    await sendSecurityEmail(a.service, a.db, a.orgId, a.email, "password_changed");
    return c.json({ ok: true, signedOutOthers: out.removed, ...(out.token ? { token: out.token } : {}) });
  });

  app.put("/auth/account/workspace-policy", async (c) => {
    const a = await accountAuth(c);
    if ("error" in a) return a.error;
    if (a.actor.role !== "owner") return err(c, 403, "owner_required", "Only the workspace owner can change this.");
    const body = (await c.req.json().catch(() => ({}))) as { requireTwoFactor?: unknown };
    if (typeof body.requireTwoFactor !== "boolean") return err(c, 400, "invalid_input", "requireTwoFactor must be true or false.");
    if (body.requireTwoFactor && !(await brandTwoFactorEnabled(a.db, a.email))) {
      return err(c, 409, "owner_two_factor_required", "Turn on two-factor sign-in for your own account first.");
    }
    await setWorkspaceRequiresTwoFactor(a.db, a.orgId, body.requireTwoFactor, a.actor.actorId);
    await a.service
      .writeAuditLog(a.db, a.orgId, "merchant_user", a.actor.actorId, "workspace.two_factor_policy_changed", "workspace", a.orgId, { requireTwoFactor: body.requireTwoFactor })
      .catch(() => {});
    return c.json({ requireTwoFactor: body.requireTwoFactor });
  });
}
