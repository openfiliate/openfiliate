import type { Context } from "hono";
import {
  createId,
  isExplicitlySupportedLocale,
  normalizeLocale,
  parseCustomI18nOverridesJson,
  partnerSenderName,
  renderApplicationReceivedEmail,
  resolveRequestLocale,
  type TenantContext,
  consoleLink,
} from "@openfiliate/core";
import type { OpenFiliateService } from "./service.js";

/**
 * Keys of `application_answers_json` that the server writes and later trusts (who created the partner,
 * held promo codes, pending store syncs). A partner's own answers can never set them.
 */
export const RESERVED_APPLICATION_ANSWER_KEYS: ReadonlySet<string> = new Set([
  "source",
  "couponOnEmailVerify",
  "couponStoreSyncPending",
]);

/** A partner's application answers as stored: a plain object of their answers, minus reserved keys. */
export function partnerSuppliedApplicationAnswers(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!RESERVED_APPLICATION_ANSWER_KEYS.has(k)) out[k] = v;
  }
  return out;
}

/** A link, or something mail programs turn into one. Email addresses are fine. */
export function containsLink(text: string): boolean {
  const withoutEmails = text.replace(/[^\s@<>]+@[^\s@<>]+/g, " ");
  return /[a-z][a-z0-9+.-]*:\/\/|\bwww\.|[\p{L}\p{N}-]+\.\p{L}{2,}\/|[\p{L}\p{N}-]+\.(?:com|net|org|io|co|app|dev|ai|shop|store|xyz|info|biz|me|ly|link|site|online|top|ru|cn|uk|de|click|live|page|pro)\b/iu.test(withoutEmails);
}

/** One of the brand's own sale codes (Partner rules): never a partner's. */
export async function isHousePromoCode(db: D1Database, orgId: string, programId: string, code: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT non_commissionable_promos_json AS list FROM program_guardrails WHERE program_id = ? AND org_id = ?")
    .bind(programId, orgId)
    .first<{ list: string | null }>();
  if (!row?.list) return false;
  const list = JSON.parse(row.list) as unknown;
  return Array.isArray(list) && list.some((p) => typeof p === "string" && p.trim().toUpperCase() === code.trim().toUpperCase());
}

/**
 * Whether an applicant's preferred promo code is already a coupon in this program (another partner's
 * code). Returns null when free, else a refusal body with a free suggestion the applicant can use.
 */
export async function preferredCouponCodeTakenError(
  db: D1Database,
  input: { orgId: string; programId: string; envMode: string; code: string; now: number },
): Promise<{ code: "coupon_taken"; message: string; field: "preferredCouponCode"; suggestion: string | null } | null> {
  const taken = async (code: string) =>
    (await isHousePromoCode(db, input.orgId, input.programId, code)) ||
    Boolean(
      await db
        .prepare("SELECT 1 AS hit FROM coupons WHERE +org_id = ? AND +program_id = ? AND +env_mode = ? AND UPPER(code) = ? LIMIT 1")
        .bind(input.orgId, input.programId, input.envMode, code.toUpperCase())
        .first(),
    );
  if (!(await taken(input.code))) return null;
  let suggestion: string | null = null;
  const base = input.code.slice(0, 20);
  for (let i = 0; i < 3 && !suggestion; i++) {
    const candidate = `${base}${((input.now + i * 7919) % 1296).toString(36).toUpperCase().padStart(2, "0")}`;
    if (!(await taken(candidate))) suggestion = candidate;
  }
  return {
    code: "coupon_taken",
    field: "preferredCouponCode",
    suggestion,
    message: `The promo code ${input.code} is already used by another partner. Please choose a different code${suggestion ? ` (for example ${suggestion})` : ""}.`,
  };
}

/** The applicant's language: the one they picked on the join page, else their browser's, else the program's. */
export function resolveApplicantLocale(request: Request, chosen: unknown, programDefault: string | null | undefined): string {
  if (typeof chosen === "string" && isExplicitlySupportedLocale(chosen)) return normalizeLocale(chosen);
  return resolveRequestLocale(request, programDefault).locale;
}

/**
 * What happens after a new partner application is stored and waits for the brand's review:
 * the partner's "application received" email (in their language), the live feed event, the
 * `affiliate.applied` webhook, the brand's "new application" email and the advisory AI screening.
 * Shared by every way of applying (form, Google sign-up, applying again) so no path skips a step.
 */
export async function announcePendingPartnerApplication(
  c: Context,
  input: {
    db: D1Database;
    service: OpenFiliateService;
    ctx: TenantContext;
    program: { id: string; name: string };
    i18nOverridesJson?: string | null;
    affiliateId: string;
    displayName: string;
    email: string;
    referralHandle: string;
    locale: string;
    source: string;
  },
): Promise<void> {
  const { db, service, ctx, program } = input;
  const origin = new URL(c.req.url).origin;
  const now = Date.now();
  const mail = renderApplicationReceivedEmail(
    {
      brandName: program.name,
      portalUrl: await service.partnerPortalUrl(ctx.orgId, { id: program.id }, { portalOrigin: origin }),
      locale: input.locale,
      i18nOverrides: parseCustomI18nOverridesJson(input.i18nOverridesJson ?? null),
    },
    { displayName: input.displayName },
  );
  await service
    .dispatchAndLogEmail(db, {
      orgId: ctx.orgId,
      programId: program.id,
      template: "partner.application_received",
      to: input.email,
      fromName: partnerSenderName(program.name),
      ...mail,
    })
    .catch(() => {});
  try {
    await service.getLiveDO(ctx.orgId).broadcastEvent({
      id: createId("evt", now),
      type: "affiliate.applied",
      envMode: ctx.envMode,
      programId: program.id,
      timestamp: now,
      summary: `New partner application from ${input.displayName} (@${input.referralHandle})`,
      payload: { affiliateId: input.affiliateId, email: input.email, referralHandle: input.referralHandle, displayName: input.displayName },
    });
  } catch {
    // The live feed is best effort; the application itself is already stored.
  }
  await service.emitOutboundEvent(db, ctx, program.id, "affiliate.applied", {
    affiliateId: input.affiliateId,
    displayName: input.displayName,
    email: input.email,
    referralHandle: input.referralHandle,
  });
  await service.notifyMerchantOfApplication(db, {
    orgId: ctx.orgId,
    programId: program.id,
    programName: program.name,
    affiliateId: input.affiliateId,
    displayName: input.displayName,
    email: input.email,
    reviewUrl: consoleLink(`${origin}/app/partners?status=pending`, { orgId: ctx.orgId, programId: program.id }),
    source: input.source,
  });
  // Advisory AI fit score, in the background so applying stays fast (only when the brand set criteria).
  const screen = service.screenApplication(db, input.affiliateId).catch(() => null);
  try {
    c.executionCtx.waitUntil(screen);
  } catch {
    await screen;
  }
}
