import type { D1Database } from "@cloudflare/workers-types";
import type { Context } from "hono";
import { recordBrandSignInDevice } from "@openfiliate/auth";
import { renderNewSignInEmail, resolveRequestLocale } from "@openfiliate/core";
import { checkAuthRateLimit } from "./auth.js";
import type { OpenFiliateService } from "./service.js";

/**
 * After a finished console sign-in on a self-hosted instance: remembers the device (cookie on the answer)
 * and emails the person when it is a new one. Only for people with a console account: partners who use
 * Google to open their portal get nothing from here.
 */
export async function afterBrandSignIn(
  c: Context,
  input: { db: D1Database; service: OpenFiliateService; orgId: string; signingSecret: string; email: string },
): Promise<string | null> {
  const { db, service, orgId } = input;
  const email = input.email.trim().toLowerCase();
  const member = await db.prepare("SELECT 1 AS hit FROM admin_users WHERE email = ? AND +org_id = ? LIMIT 1").bind(email, orgId).first<{ hit: number }>();
  if (!member) return null;
  const { setCookie, newDevice } = await recordBrandSignInDevice({ db, signingSecret: input.signingSecret, email, request: c.req.raw });
  if (newDevice && (await checkAuthRateLimit(db, `sign_in_alert:${orgId}:${email}`, 5, 86_400_000))) {
    const origin = new URL(c.req.url).origin;
    const mail = renderNewSignInEmail(
      { brandName: "OpenFiliate", portalUrl: `${origin}/app`, locale: resolveRequestLocale(c.req.raw).locale },
      { ...newDevice, atMs: Date.now(), securityUrl: `${origin}/app/account/security` },
    );
    const sending = service
      .dispatchAndLogEmail(db, { orgId, template: "admin.new_sign_in", to: email, fromName: "OpenFiliate Security", ...mail })
      .catch(() => {});
    try {
      c.executionCtx.waitUntil(sending);
    } catch {
      await sending;
    }
  }
  return setCookie;
}
