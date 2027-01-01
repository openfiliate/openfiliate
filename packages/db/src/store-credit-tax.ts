import { convertCurrencyMinor, getFederal1099NecThresholdUsdMinor, loadPayeeTaxStanding, resolveFxRateMicros, taxYearOf } from "@openfiliate/core";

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
    .prepare("SELECT status, expires_at FROM affiliate_tax_profiles WHERE affiliate_id = ? AND +org_id = ? LIMIT 1")
    .bind(input.affiliateId, input.orgId)
    .first<{ status: string; expires_at: number | null }>();
  // Counted across the business's programs: the same person paid by two of its brands is one payee.
  const standing = (await loadPayeeTaxStanding(db, { orgId: input.orgId, affiliateIds: [input.affiliateId], now })).get(input.affiliateId)!;
  if (standing.formRejected || standing.backupWithholdingBps > 0) {
    return { code: "tax_form_required", message: "Store credit isn't available until the brand has approved your tax form. Check the Tax tab of your partner portal." };
  }
  if (tax?.status === "verified" && (tax.expires_at == null || tax.expires_at >= now)) return null;

  const ccy = (input.currency || "USD").trim().toUpperCase();
  const thisUsdMinor = ccy === "USD" ? input.amountMinor : convertCurrencyMinor(input.amountMinor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
  if (standing.paidUsdMinor + standing.storeCreditUsdMinor + thisUsdMinor < getFederal1099NecThresholdUsdMinor(taxYearOf(now))) return null;
  return { code: "tax_form_required", message: "A verified tax form is needed before more earnings can be paid out this year. Submit it in the Tax tab of your partner portal." };
}
