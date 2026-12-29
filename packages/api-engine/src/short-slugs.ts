import { createId } from "@openfiliate/core";

/**
 * Short-link slugs are unique per workspace, and a deleted (or renamed-away) slug stays reserved in
 * `retired_short_slugs` so traffic still arriving on it never lands on someone else. A database
 * trigger refuses inserts on a retired slug; `INSERT OR IGNORE` does not swallow that, so default
 * links pick a free slug up front instead of failing after the partner row is written.
 */
export async function isShortSlugUnavailable(db: D1Database, orgId: string, slug: string): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS t FROM referral_links WHERE org_id = ? AND short_slug = ? UNION ALL SELECT 1 AS t FROM retired_short_slugs WHERE org_id = ? AND short_slug = ? LIMIT 1",
    )
    .bind(orgId, slug, orgId, slug)
    .first()
    .catch(() =>
      // Older databases without the retired-slug table: only live links can collide.
      db.prepare("SELECT 1 AS t FROM referral_links WHERE org_id = ? AND short_slug = ? LIMIT 1").bind(orgId, slug).first(),
    );
  return Boolean(row);
}

/** `base` when it is free in the workspace, else `base-xxxx` with a fresh random suffix; null if none found. */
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
        "INSERT OR IGNORE INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, created_at) VALUES (?, ?, ?, ?, ?, ?, 'direct', ?)",
      )
      .bind(createId("lnk", input.now), input.orgId, input.programId, input.affiliateId, slug, input.destinationUrl, input.now)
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
