import { clampPartnerDisplayName, hasMlmCycle, normalizeCouponCode, normalizeEmail } from "@openfiliate/core";

export interface ImportedAffiliateInput {
  referralHandle: string;
  externalLegacyId?: string | null; // Tapfiliate `tap_s` or FirstPromoter token
  email: string;
  displayName: string;
  parentReferralHandle?: string | null;
  couponCode?: string | null;
  stripePromotionCodeId?: string | null;
}

export interface ImportedCustomerInput {
  externalId: string;
  stripeCustomerId?: string | null;
  appleOriginalTransactionId?: string | null;
  appleAppAccountToken?: string | null;
  googleObfuscatedAccountId?: string | null;
  affiliateReferralHandle: string;
  /** Preserves historical paid months so a 12-month recurring cap doesn't overpay! */
  paidInvoiceCountOffset?: number;
  subscriptionStatus?: "trialing" | "active" | "canceled";
}

export type CompetitorPlatform =
  | "tapfiliate"
  | "rewardful"
  | "firstpromoter"
  | "tolt"
  | "dub"
  | "lemonsqueezy"
  | "polar"
  | "stripe"
  | "partnerstack"
  | "insertaffiliate"
  | "winwinkit"
  | "csv";

export interface CompetitorMigrationPlan {
  sourcePlatform: CompetitorPlatform;
  affiliates: Array<ImportedAffiliateInput & { normalizedEmail: string }>;
  customers: Array<ImportedCustomerInput & { paidInvoiceCountOffset: number }>;
  warnings: string[];
}

/**
 * Parses Tapfiliate / Rewardful / FirstPromoter / Tolt / Dub JSON or CSV exports into a validated
 * zero-breakage migration plan preserving legacy `?tap_s` handles, Stripe `promo_*` IDs,
 * and `paid_invoice_count` offsets (Doc 12 Section 2).
 */
export function buildCompetitorMigrationPlan(
  sourcePlatform: CompetitorMigrationPlan["sourcePlatform"],
  raw: {
    affiliates: ImportedAffiliateInput[];
    customers?: ImportedCustomerInput[];
  },
): CompetitorMigrationPlan {
  const warnings: string[] = [];
  const seenHandles = new Set<string>();
  const seenEmails = new Set<string>();
  const seenCodes = new Set<string>();
  const affiliates: CompetitorMigrationPlan["affiliates"] = [];

  for (const row of raw.affiliates) {
    const emailClean = typeof row.email === "string" ? row.email.trim() : "";
    // A CSV row without a referral name falls back to the part of the email before "@".
    const rawHandle =
      (typeof row.referralHandle === "string" ? row.referralHandle.trim() : "") || (emailClean.includes("@") ? emailClean.split("@")[0]! : "");
    const handle = rawHandle.toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!handle || !emailClean || !emailClean.includes("@")) {
      warnings.push(`Skipped invalid affiliate record: ${JSON.stringify(row)}`);
      continue;
    }
    const normEmail = normalizeEmail(emailClean);
    if (seenHandles.has(handle)) {
      warnings.push(`Duplicate referral handle skipped: ${handle}`);
      continue;
    }
    if (seenEmails.has(normEmail)) {
      warnings.push(`Duplicate affiliate email skipped: ${emailClean}`);
      continue;
    }
    let couponCode = row.couponCode ? normalizeCouponCode(row.couponCode) : null;
    if (couponCode && seenCodes.has(couponCode)) {
      warnings.push(`Duplicate coupon code '${couponCode}' on handle '${handle}' cleared`);
      couponCode = null;
    }
    if (couponCode) seenCodes.add(couponCode);

    seenHandles.add(handle);
    seenEmails.add(normEmail);
    affiliates.push({
      ...row,
      email: emailClean,
      // Imported names are cut to the display-name limit (never refused: the row still imports).
      displayName: clampPartnerDisplayName(row.displayName) || handle,
      referralHandle: handle,
      parentReferralHandle: row.parentReferralHandle
        ? row.parentReferralHandle.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "")
        : null,
      couponCode,
      normalizedEmail: normEmail,
    });
  }

  // Validate parentReferralHandle references & break any cycles
  const parentByHandle = new Map<string, string | null>(
    affiliates.map((a) => [a.referralHandle, a.parentReferralHandle ?? null]),
  );
  for (const aff of affiliates) {
    if (!aff.parentReferralHandle) continue;
    if (!seenHandles.has(aff.parentReferralHandle)) {
      warnings.push(`Affiliate '${aff.referralHandle}' references unknown parent '${aff.parentReferralHandle}' — cleared`);
      aff.parentReferralHandle = null;
      parentByHandle.set(aff.referralHandle, null);
      continue;
    }
    if (
      hasMlmCycle(aff.referralHandle, aff.parentReferralHandle, (id) => parentByHandle.get(id) ?? null, 10)
    ) {
      warnings.push(`Affiliate '${aff.referralHandle}' parent '${aff.parentReferralHandle}' forms an MLM cycle — cleared`);
      aff.parentReferralHandle = null;
      parentByHandle.set(aff.referralHandle, null);
    }
  }

  const seenCustomerExtIds = new Set<string>();
  const customers: CompetitorMigrationPlan["customers"] = [];
  for (const c of raw.customers ?? []) {
    const extId = c.externalId?.trim() ?? "";
    const handle = (c.affiliateReferralHandle ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!extId) {
      warnings.push(`Skipped customer with empty externalId`);
      continue;
    }
    if (seenCustomerExtIds.has(extId)) {
      warnings.push(`Duplicate customer externalId '${extId}' skipped`);
      continue;
    }
    if (!seenHandles.has(handle)) {
      warnings.push(`Customer ${extId} references unknown affiliate handle '${handle}' — skipped`);
      continue;
    }
    seenCustomerExtIds.add(extId);
    const offsetRaw = Number(c.paidInvoiceCountOffset ?? 0);
    customers.push({
      ...c,
      externalId: extId,
      affiliateReferralHandle: handle,
      paidInvoiceCountOffset: Math.max(0, Number.isFinite(offsetRaw) ? Math.floor(offsetRaw) : 0),
    });
  }

  return { sourcePlatform, affiliates, customers, warnings };
}
