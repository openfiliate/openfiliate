import type { D1Database } from "@cloudflare/workers-types";

/**
 * What a partner has earned from their own sales, for rules that limit it. Refunds and rejected sales free
 * their part again; bonuses and commission on recruited partners' sales don't count. Binds: partner,
 * workspace, the order being paid for.
 */
export const PARTNER_COMMISSION_TOTAL_SQL = `SELECT COALESCE(SUM(amount_minor), 0) FROM commissions
  WHERE affiliate_id = ? AND +org_id = ? AND commission_tier = 1 AND conversion_id IS NOT NULL AND conversion_id != ?
    AND status NOT IN ('voided', 'clawed_back')`;

export async function partnerCommissionTotal(
  db: D1Database,
  input: { orgId: string; affiliateId: string; exceptConversionId?: string | null },
): Promise<number> {
  const row = await db
    .prepare(`SELECT (${PARTNER_COMMISSION_TOTAL_SQL}) AS total`)
    .bind(input.affiliateId, input.orgId, input.exceptConversionId ?? "")
    .first<{ total: number }>();
  return Math.max(0, Number(row?.total ?? 0));
}
