/**
 * The buyer discount a program's partner codes carry (`program_guardrails.buyer_discount_label` and
 * `buyer_discount_percent`), and how a changed program discount reaches codes already in Shopify.
 */

const PERCENT_IN_LABEL = /(?<![\d.])(\d{1,3}(?:\.\d+)?)\s*%/;

/** The percentage a buyer-discount label states ("15% OFF" -> 15), or null when it states none. */
export function percentOffFromDiscountLabel(label: string | null | undefined): number | null {
  const pct = Number((String(label ?? "").match(PERCENT_IN_LABEL) ?? [])[1]);
  return Number.isFinite(pct) && pct > 0 && pct <= 100 ? pct : null;
}

/** Start of `coupons.shopify_sync_error` for a code that couldn't be created in a store (retried with backoff). */
export const SHOPIFY_CODE_NOT_CREATED_PREFIX = "Not created in Shopify:";
/** Start of `coupons.shopify_sync_error` for a code without a stated percentage (never given an invented discount). */
export const SHOPIFY_CODE_NEEDS_PERCENTAGE_PREFIX = "Needs a percentage:";
/** Start of `coupons.shopify_sync_error` while Shopify still gives a code's previous buyer discount. */
export const SHOPIFY_DISCOUNT_NOT_UPDATED_PREFIX = "Discount not updated in Shopify:";
/** A changed discount that hasn't been sent to Shopify yet (the console shows it as in progress, not as failed). */
export const SHOPIFY_DISCOUNT_WAITING_MESSAGE = `${SHOPIFY_DISCOUNT_NOT_UPDATED_PREFIX} waiting to be sent.`;

export type BuyerDiscountSettings = { label: string; percent: number };

/**
 * A program's buyer discount after an edit that may send the label, the percentage, or both. The two
 * describe one discount, so the one that wasn't sent follows the other: Shopify codes are made from the
 * label, WooCommerce sign-up codes from the percentage.
 */
export function resolveBuyerDiscountEdit(
  existing: { buyer_discount_label: string | null; buyer_discount_percent: number | null } | null | undefined,
  edit: { buyerDiscountLabel?: string | null; buyerDiscountPercent?: number | null },
): BuyerDiscountSettings {
  const before: BuyerDiscountSettings = { label: existing?.buyer_discount_label ?? "20% OFF", percent: existing?.buyer_discount_percent ?? 20 };
  const label = edit.buyerDiscountLabel ?? undefined;
  const percent = edit.buyerDiscountPercent ?? undefined;
  if (label !== undefined && percent !== undefined) return { label, percent };
  if (label !== undefined) {
    const stated = percentOffFromDiscountLabel(label);
    if (stated !== null) return { label, percent: Math.max(1, Math.round(stated)) };
    return { label, percent: label.trim() === before.label.trim() ? before.percent : 0 };
  }
  if (percent === undefined) return before;
  const stated = percentOffFromDiscountLabel(before.label);
  if (stated === null || Math.round(stated) === percent || !(percent >= 0 && percent <= 100)) return { label: before.label, percent };
  return { label: percent > 0 ? before.label.replace(PERCENT_IN_LABEL, `${percent}%`) : "", percent };
}

/** The label new codes get from these settings: the stated one, else the percentage ("" when there is none). */
export function effectiveBuyerDiscountLabel(settings: BuyerDiscountSettings): string {
  const label = settings.label.trim();
  if (label) return label;
  return settings.percent > 0 && settings.percent <= 100 ? `${Math.round(settings.percent)}% OFF` : "";
}
