import { convertCurrencyMinor, getFederal1099NecThresholdUsdMinor, resolveFxRateMicros, taxYearBoundsMs, taxYearOf } from "@openfiliate/core";

/**
 * Why store credit can't be issued to a partner yet under the program's tax form rule, or null when it can.
 * Store credit is redeemed in small amounts by shoppers, so it waits for a form only from the yearly amount a
 * brand has to report; a rejected form or backup withholding always stops it, because credit can't be withheld from.
 */
export async function storeCreditTaxHold(
  db: D1Database,
  input: { orgId: string; programId: string; affiliateId: string; amountMinor: number; currency: string; now?: number },
): Promise<{ code: "tax_form_required"; message: string } | null> {
  const settings = await db
    .prepare("SELECT require_verified_tax_form AS required FROM payout_rail_configs WHERE program_id = ? AND +org_id = ?")
    .bind(input.programId, input.orgId)
    .first<{ required: number | null }>();
  if ((settings?.required ?? 1) !== 1) return null; // on unless the brand turned it off, like every payout
  const now = input.now ?? Date.now();
  const tax = await db
    .prepare("SELECT status, expires_at, backup_withholding_bps FROM affiliate_tax_profiles WHERE affiliate_id = ? AND +org_id = ? LIMIT 1")
    .bind(input.affiliateId, input.orgId)
    .first<{ status: string; expires_at: number | null; backup_withholding_bps: number | null }>();
  if (tax?.status === "rejected" || (tax?.backup_withholding_bps ?? 0) > 0) {
    return { code: "tax_form_required", message: "Store credit isn't available until the brand has approved your tax form. Check the Tax tab of your partner portal." };
  }
  if (tax?.status === "verified" && (tax.expires_at == null || tax.expires_at >= now)) return null;

  const year = taxYearOf(now);
  const { startMs, endMs } = taxYearBoundsMs(year);
  const paid = await db
    .prepare(
      `SELECT pi.currency, SUM(pi.amount_minor) AS amount_minor
       FROM payout_items pi
       JOIN payout_batches pb ON pb.id = pi.batch_id
       WHERE pi.affiliate_id = ? AND +pi.org_id = ?
         AND (pi.status IN ('settled', 'sent') OR (pi.status = 'locked' AND pi.payout_rail = 'store_credit'))
         AND COALESCE(pb.env_mode, 'live') = 'live'
         AND pi.payout_rail NOT IN ('stripe_connect', 'paypal', 'stripe_customer_credit')
         AND COALESCE(pi.settled_at, pi.created_at) >= ?
         AND COALESCE(pi.settled_at, pi.created_at) < ?
       GROUP BY pi.currency`,
    )
    .bind(input.affiliateId, input.orgId, startMs, endMs)
    .all<{ currency: string; amount_minor: number }>();
  const toUsd = (minor: number, currency: string) => {
    const ccy = (currency || "USD").trim().toUpperCase();
    return ccy === "USD" ? minor : convertCurrencyMinor(minor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
  };
  const total = (paid.results ?? []).reduce((sum, r) => sum + toUsd(r.amount_minor, r.currency), toUsd(input.amountMinor, input.currency));
  if (total < getFederal1099NecThresholdUsdMinor(year)) return null;
  return { code: "tax_form_required", message: "A verified tax form is needed before more earnings can be paid out this year. Submit it in the Tax tab of your partner portal." };
}
