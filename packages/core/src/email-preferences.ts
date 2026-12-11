/**
 * Email preferences for partners and merchant teammates.
 *
 * Every email belongs to a category. Optional categories can be switched off by the recipient (in
 * the portal, the console or with the one-click link in the email footer). Security, money-safety
 * and account emails (password reset, sign-in, payout destination changed, bounced payout, tax
 * forms, clawbacks, invitations) have no category: they are always sent.
 */
export const PARTNER_EMAIL_CATEGORIES = ["decisions", "earnings", "payouts", "announcements", "messages", "tips"] as const;
export type PartnerEmailCategory = (typeof PARTNER_EMAIL_CATEGORIES)[number];

export const MERCHANT_EMAIL_CATEGORIES = ["applications", "messages"] as const;
export type MerchantEmailCategory = (typeof MERCHANT_EMAIL_CATEGORIES)[number];

export type EmailCategory = PartnerEmailCategory | MerchantEmailCategory;

const TEMPLATE_CATEGORY: Record<string, EmailCategory> = {
  "partner.application_received": "decisions",
  "partner.application_rejected": "decisions",
  "partner.application_expired": "decisions",
  "partner.welcome_approved": "decisions",
  // Invitation to partners created by a platform import (same email, own template for its quota).
  "partner.imported_welcome": "decisions",
  "partner.commission_earned": "earnings",
  "partner.first_trial": "earnings",
  "partner.tier_or_bonus_unlocked": "earnings",
  "partner.manual_bonus": "earnings",
  "creator.bounty_approved": "earnings",
  "partner.payout_disbursed": "payouts",
  "partner.announcement": "announcements",
  partner_announcement: "announcements",
  "merchant.application_received": "applications",
  "merchant.pending_digest": "applications",
  "partner.message_received": "messages",
  "partner.onboarding_share": "tips",
  "partner.onboarding_checkin": "tips",
  "merchant.partner_message": "messages",
};

/** The optional category of an email template, or null when the email is always sent. */
export function emailCategoryForTemplate(template: string): EmailCategory | null {
  // Automation emails a brand sets up (`trigger.<id>`) are optional program news: they carry the
  // unsubscribe link and stop when the partner turns off announcements.
  if (template.startsWith("trigger.")) return "announcements";
  return TEMPLATE_CATEGORY[template] ?? null;
}

export function isPartnerEmailCategory(value: unknown): value is PartnerEmailCategory {
  return typeof value === "string" && (PARTNER_EMAIL_CATEGORIES as readonly string[]).includes(value);
}

export function isMerchantEmailCategory(value: unknown): value is MerchantEmailCategory {
  return typeof value === "string" && (MERCHANT_EMAIL_CATEGORIES as readonly string[]).includes(value);
}

/** Stored preferences: a JSON map of category → false for the categories switched off. Default on. */
export function parseEmailPreferences<C extends string>(raw: unknown, categories: readonly C[]): Record<C, boolean> {
  let parsed: Record<string, unknown> = {};
  if (typeof raw === "string" && raw.trim()) {
    try {
      const v = JSON.parse(raw) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    parsed = raw as Record<string, unknown>;
  }
  const out = {} as Record<C, boolean>;
  for (const c of categories) out[c] = parsed[c] !== false;
  return out;
}

/** Merges a partial update (only known categories, only booleans) into stored preferences. */
export function mergeEmailPreferences<C extends string>(
  raw: unknown,
  update: unknown,
  categories: readonly C[],
): Record<C, boolean> {
  const current = parseEmailPreferences(raw, categories);
  if (update && typeof update === "object" && !Array.isArray(update)) {
    for (const [k, v] of Object.entries(update as Record<string, unknown>)) {
      if ((categories as readonly string[]).includes(k) && typeof v === "boolean") current[k as C] = v;
    }
  }
  return current;
}

/** Partner setting: only email new commissions of at least this amount (minor units; 0 = every commission). */
export function parseEarningsAlertMinimum(raw: unknown): number {
  let parsed: Record<string, unknown> = {};
  if (typeof raw === "string" && raw.trim()) {
    try {
      const v = JSON.parse(raw) as unknown;
      if (v && typeof v === "object" && !Array.isArray(v)) parsed = v as Record<string, unknown>;
    } catch {
      parsed = {};
    }
  }
  const n = parsed.earningsMinMinor;
  return typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : 0;
}

/**
 * The stored preferences JSON: category switches plus the commission-email minimum. Keeps the minimum
 * from `previousRaw` unless a new one is given (null or 0 clears it), so saving a switch never drops it.
 */
export function serializeEmailPreferences(
  previousRaw: unknown,
  switches: Record<string, boolean>,
  earningsMinMinor?: number | null,
): string {
  const min = earningsMinMinor === undefined ? parseEarningsAlertMinimum(previousRaw) : earningsMinMinor ?? 0;
  return JSON.stringify({ ...switches, ...(min > 0 ? { earningsMinMinor: min } : {}) });
}

/** Scope of the signed token inside one-click unsubscribe links. */
export const EMAIL_UNSUBSCRIBE_TOKEN_SCOPE = "email_unsubscribe";

export const EMAIL_CATEGORY_LABELS: Record<EmailCategory, string> = {
  decisions: "application decisions",
  earnings: "new commissions and bonuses",
  payouts: "payout receipts",
  announcements: "announcements and campaign briefs",
  applications: "new partner applications",
  messages: "new messages",
  tips: "tips for getting started",
};
