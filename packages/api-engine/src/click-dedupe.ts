import { readLinkMarks } from "@openfiliate/core";

/**
 * One visit reported twice must stay one click. On a Shopify store, for example, the web pixel and the
 * theme embed's tracking script both see `?ref=` on the same page load and each report it. The second
 * report reuses the click the first one recorded when it is the same visitor (anonymised IP subnet hash),
 * the same partner and the same landing page, moments apart. Different visitors are never merged: without
 * a visitor hash nothing is deduplicated.
 */
export const DUPLICATE_CLICK_WINDOW_MS = 60_000;

export async function findRecentDuplicateClick(
  db: D1Database,
  input: {
    orgId: string;
    programId: string;
    envMode: string;
    affiliateId: string;
    landingUrl: string | null | undefined;
    ipSubnetHash: string | null | undefined;
    now: number;
  },
): Promise<string | null> {
  const landingUrl = (input.landingUrl ?? "").trim();
  if (!input.ipSubnetHash || !landingUrl) return null;
  const row = await db
    .prepare(
      `SELECT id FROM attributed_clicks
       WHERE org_id = ? AND program_id = ? AND env_mode = ? AND affiliate_id = ? AND ip_subnet_hash = ?
         AND landing_url = ? AND clicked_at >= ? AND clicked_at <= ?
       ORDER BY clicked_at ASC LIMIT 1`,
    )
    .bind(
      input.orgId,
      input.programId,
      input.envMode,
      input.affiliateId,
      input.ipSubnetHash,
      landingUrl,
      input.now - DUPLICATE_CLICK_WINDOW_MS,
      input.now,
    )
    .first<{ id: string }>()
    .catch(() => null);
  return row?.id ?? null;
}

/**
 * The partner's short link a visit came through, when its redirect asked first (`of_c=1&of_l=…`): that redirect stored
 * nothing and only counted the visit on the link. Pass the row's link here, and call `countsItself` once it is stored.
 */
export async function askedFirstLink(
  db: D1Database,
  input: { orgId: string; affiliateId: string; landingUrl: string | null | undefined },
): Promise<{ id: string; countsItself: () => Promise<void> } | null> {
  const marks = readLinkMarks(input.landingUrl);
  if (!marks.askFirst || !marks.linkId) return null;
  const row = await db
    .prepare("SELECT id FROM referral_links WHERE id = ? AND +org_id = ? AND affiliate_id = ?")
    .bind(marks.linkId, input.orgId, input.affiliateId)
    .first<{ id: string }>();
  if (!row) return null;
  return {
    id: row.id,
    countsItself: async () => {
      await db.prepare("UPDATE referral_links SET archived_clicks = MAX(0, archived_clicks - 1) WHERE id = ? AND +org_id = ?").bind(row.id, input.orgId).run();
    },
  };
}
