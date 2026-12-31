import { createId, defaultLinkMode } from "@openfiliate/core";

/**
 * Whether a short-link slug can't be given to a new link: a live link has it, or it is retired
 * (`retired_short_slugs`: a deleted or renamed-away slug stays reserved, so traffic still arriving on it
 * never lands on someone else). A database trigger refuses inserts on a slug this workspace retired;
 * `INSERT OR IGNORE` does not swallow that, so default links pick a free slug up front instead of
 * failing after the partner row is written.
 *
 * Slugs of other workspaces count too. They share one short domain, where the first link with a slug
 * keeps it: a second "maya" would send that partner's visitors to another brand.
 */
export async function isShortSlugUnavailable(db: D1Database, orgId: string, slug: string, exceptLinkId = ""): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS t FROM referral_links WHERE short_slug = ? AND id != ?
       UNION ALL
       SELECT 1 AS t FROM retired_short_slugs WHERE short_slug = ? AND (org_id = ? OR expires_at IS NULL OR expires_at > ?)
       LIMIT 1`,
    )
    .bind(slug, exceptLinkId, slug, orgId, Date.now())
    .first()
    .catch(() =>
      // Older databases without the retired-slug table: only live links can collide.
      db.prepare("SELECT 1 AS t FROM referral_links WHERE short_slug = ? AND id != ? LIMIT 1").bind(slug, exceptLinkId).first(),
    );
  return Boolean(row);
}

/** `base` when it is free, else `base-xxxx` with a fresh random suffix; null if none found. */
export async function pickAvailableShortSlug(db: D1Database, orgId: string, base: string): Promise<string | null> {
  const clean = base.trim().toLowerCase();
  if (!clean) return null;
  if (!(await isShortSlugUnavailable(db, orgId, clean))) return clean;
  for (let attempt = 0; attempt < 5; attempt++) {
    const candidate = `${clean}-${crypto.randomUUID().replace(/-/g, "").slice(0, attempt < 3 ? 4 : 8)}`;
    if (!(await isShortSlugUnavailable(db, orgId, candidate))) return candidate;
  }
  return null;
}

/**
 * Creates a partner's default short link on a free slug (the handle when possible). Never throws:
 * a partner account must not fail half-written because its convenience link could not be made.
 * Returns the slug used, or null when no link was created.
 */
export async function insertDefaultReferralLink(
  db: D1Database,
  input: { orgId: string; programId: string; affiliateId: string; slugBase: string; destinationUrl: string; now: number },
): Promise<string | null> {
  try {
    const slug = await pickAvailableShortSlug(db, input.orgId, input.slugBase);
    if (!slug) return null;
    const res = await db
      .prepare(
        "INSERT OR IGNORE INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(createId("lnk", input.now), input.orgId, input.programId, input.affiliateId, slug, input.destinationUrl, defaultLinkMode(input.destinationUrl), input.now)
      .run();
    return (res.meta?.changes ?? 1) > 0 ? slug : null;
  } catch {
    return null;
  }
}

/**
 * A handle a new partner can't have although no partner uses it now: an imported partner's old tracking id
 * (their published links still carry it) or the handle of an erased partner. Whoever got it would be paid
 * for the other partner's old links.
 */
export async function isReservedPartnerHandle(db: D1Database, orgId: string, programId: string, handle: string): Promise<boolean> {
  const clean = handle.trim().toLowerCase();
  if (!clean) return false;
  const row = await db
    .prepare(
      `SELECT 1 AS t FROM affiliates WHERE LOWER(external_legacy_id) = ? AND external_legacy_id IS NOT NULL AND +org_id = ? AND +program_id = ?
       UNION ALL SELECT 1 AS t FROM retired_short_slugs WHERE org_id = ? AND short_slug = '@' || ? LIMIT 1`,
    )
    .bind(clean, orgId, programId, orgId, clean)
    .first();
  return Boolean(row);
}

/**
 * The slug of the short link a partner shares by default: the one named after their handle, else the
 * oldest one to the program's landing page (the handle's slug can be taken by another workspace).
 */
export async function partnerDefaultSlug(db: D1Database, orgId: string, affiliateId: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT l.short_slug FROM referral_links l
       JOIN affiliates a ON a.id = l.affiliate_id
       JOIN programs p ON p.id = l.program_id
       WHERE l.affiliate_id = ? AND l.org_id = ?
         AND (LOWER(l.short_slug) = LOWER(a.referral_handle) OR l.destination_url = p.primary_landing_url)
       ORDER BY (LOWER(l.short_slug) = LOWER(a.referral_handle)) DESC, l.created_at ASC LIMIT 1`,
    )
    .bind(affiliateId, orgId)
    .first<{ short_slug: string }>()
    .catch(() => null);
  return row?.short_slug ?? null;
}

/**
 * Column expression for lists of partners (`affiliates a`): the slug of the short link each one shares.
 * Never build a partner's link from the handle alone: the slug differs when another partner had it first.
 */
export const SHARE_SLUG_SQL = `(SELECT sl.short_slug FROM referral_links sl WHERE sl.affiliate_id = a.id
  ORDER BY (LOWER(sl.short_slug) = LOWER(a.referral_handle)) DESC, sl.created_at ASC LIMIT 1)`;
