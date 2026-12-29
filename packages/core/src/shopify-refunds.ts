import { majorToMinorUnits } from "./money.js";

export type ShopifyRefundLineItem = {
  subtotal?: number | string;
  total_tax?: number | string;
  subtotal_set?: { shop_money?: { amount?: string | number; currency_code?: string } };
  total_tax_set?: { shop_money?: { amount?: string | number; currency_code?: string } };
  line_item?: { gift_card?: boolean; [key: string]: unknown };
};
export type ShopifyRefundTxn = {
  amount?: string | number;
  currency?: string;
  kind?: string;
  status?: string;
};
type ShopifyMoneySet = Partial<Record<"shop_money" | "presentment_money", { amount?: string | number; currency_code?: string }>>;
/** Shipping given back: `refund_shipping_lines` (API 2024-10 on) or `shipping_refund` adjustments (earlier). */
export type ShopifyShippingRefund = {
  refund_shipping_lines?: Array<{ subtotal_amount_set?: ShopifyMoneySet }>;
  order_adjustments?: Array<{
    kind?: string;
    amount?: string | number;
    tax_amount?: string | number;
    amount_set?: ShopifyMoneySet;
    tax_amount_set?: ShopifyMoneySet;
  }>;
};

/** An amount in the given currency, in minor units and without its sign (0 when it is only stated in others). */
export const shopifyMoneyIn = (set: ShopifyMoneySet | undefined, plain: unknown, cur: string): number => {
  const stated = [set?.shop_money, set?.presentment_money].filter((m) => m?.currency_code);
  const hit = stated.find((m) => m?.currency_code?.toUpperCase() === cur);
  if (stated.length > 0 && !hit) return 0;
  const n = Math.abs(Number(hit?.amount ?? plain ?? 0));
  return Number.isFinite(n) ? majorToMinorUnits(n, cur) : 0;
};
/** Sales are recorded without shipping, so refunded shipping never takes commission back. */
export const shopifyShippingRefundMinor = (refund: ShopifyShippingRefund, cur: string): number =>
  (refund.refund_shipping_lines ?? []).reduce((sum, l) => sum + shopifyMoneyIn(l.subtotal_amount_set, 0, cur), 0) +
  (refund.order_adjustments ?? [])
    .filter((a) => a.kind === "shipping_refund")
    .reduce((sum, a) => sum + shopifyMoneyIn(a.amount_set, a.amount, cur) + shopifyMoneyIn(a.tax_amount_set, a.tax_amount, cur), 0);

export const successfulShopifyRefundTxns = (txns: ShopifyRefundTxn[]) =>
  txns.filter((t) => (!t.kind || t.kind === "refund") && (!t.status || t.status === "success"));

/**
 * Refund webhooks don't say whether the shop's prices include tax. The money that moved does: it equals
 * the lines' subtotals when tax is inside them, and subtotals plus tax when it isn't.
 */
export const inferShopifyTaxesIncluded = (refund: ShopifyShippingRefund, lines: ShopifyRefundLineItem[], txns: ShopifyRefundTxn[]): boolean => {
  const cur = String(successfulShopifyRefundTxns(txns)[0]?.currency ?? "").toUpperCase();
  if (!cur) return false;
  const paid = successfulShopifyRefundTxns(txns).reduce((sum, t) => sum + shopifyMoneyIn(undefined, t.amount, cur), 0);
  const sub = lines.reduce((sum, l) => sum + shopifyMoneyIn(l.subtotal_set, l.subtotal, cur), 0);
  const tax = lines.reduce((sum, l) => sum + shopifyMoneyIn(l.total_tax_set, l.total_tax, cur), 0);
  if (tax <= 0 || paid <= 0) return false;
  const items = paid - shopifyShippingRefundMinor(refund, cur);
  return Math.abs(items - sub) < Math.abs(items - (sub + tax));
};
