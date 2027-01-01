import type { D1Database } from "@cloudflare/workers-types";
import { normalizeEmail } from "./crypto.js";

/** Throwaway-inbox providers. Applications from these are never auto-approved. */
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "guerrillamail.net", "sharklasers.com", "10minutemail.com", "10minutemail.net",
  "tempmail.com", "temp-mail.org", "temp-mail.io", "tempmailo.com", "throwawaymail.com", "yopmail.com", "yopmail.fr",
  "getnada.com", "nada.email", "dispostable.com", "maildrop.cc", "trashmail.com", "trashmail.de", "fakeinbox.com",
  "mintemail.com", "mohmal.com", "emailondeck.com", "spamgourmet.com", "mailnesia.com", "tempr.email", "discard.email",
  "burnermail.io", "moakt.com", "mail.tm", "1secmail.com", "1secmail.net", "inboxkitten.com",
]);

export type ApplicantRiskFlag = "disposable_email" | "brand_email_domain" | "banned_elsewhere" | "duplicate_email_alias" | "shared_network";

/**
 * Cheap signals that an application needs a human look even when the program auto-approves:
 * throwaway inbox, the merchant's own domain (employee / self-referral), an address banned in
 * another program of this workspace, a +alias/dot variant of an existing partner, or the same
 * network as an existing partner of this program.
 */
export async function assessApplicantRisk(
  db: D1Database,
  input: { orgId: string; programId: string; /** The application itself, when it is already stored. */ affiliateId?: string | null; email: string; ipSubnet: string | null; landingUrl: string | null },
): Promise<ApplicantRiskFlag[]> {
  const flags: ApplicantRiskFlag[] = [];
  const email = input.email.trim().toLowerCase();
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) flags.push("disposable_email");
  try {
    const landingHost = input.landingUrl ? new URL(input.landingUrl).hostname.toLowerCase().replace(/^www\./, "") : "";
    if (landingHost && (domain === landingHost || domain.endsWith(`.${landingHost}`) || landingHost.endsWith(`.${domain}`))) {
      flags.push("brand_email_domain");
    }
  } catch {
    // ignore malformed landing URL
  }
  const norm = normalizeEmail(email);
  const banned = await db
    .prepare("SELECT id FROM affiliates WHERE +org_id = ? AND status = 'banned_fraud' AND (LOWER(email) = ? OR normalized_email = ?) LIMIT 1")
    .bind(input.orgId, email, norm)
    .first()
    .catch(() => null);
  if (banned) flags.push("banned_elsewhere");
  const alias = await db
    .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND normalized_email = ? AND LOWER(email) != ? LIMIT 1")
    .bind(input.orgId, input.programId, norm, email)
    .first()
    .catch(() => null);
  if (alias) flags.push("duplicate_email_alias");
  if (input.ipSubnet) {
    const sameNet = await db
      .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND last_portal_ip_subnet = ? AND id != ? LIMIT 1")
      .bind(input.orgId, input.programId, input.ipSubnet, input.affiliateId ?? "")
      .first()
      .catch(() => null);
    if (sameNet) flags.push("shared_network");
  }
  return flags;
}
