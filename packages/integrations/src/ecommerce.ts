import {
  hmacSha256Hex,
  inferShopifyTaxesIncluded,
  majorInputToMinorUnits,
  majorToMinorUnits,
  normalizeCouponCode,
  normalizeProcessorMinorToIsoMinor,
  readWooCommerceSiteKey,
  shopifyMoneyIn,
  shopifyShippingRefundMinor,
  successfulShopifyRefundTxns,
  timingSafeEqualString,
  type ShopifyRefundLineItem,
  type ShopifyRefundTxn,
  type ShopifyShippingRefund,
} from "@openfiliate/core";
import type { NormalizedBillingEvent } from "./types.js";

function parseSafeTimestampMs(raw: unknown): number {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string" && raw.trim()) {
    const asNum = Number(raw);
    if (Number.isFinite(asNum)) return asNum < 1e12 ? Math.round(asNum * 1000) : Math.round(asNum);
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

function toSafeMinorInt(raw: unknown): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

/** Keys merchants / our tracking script use to carry the click id through checkout custom data. */
const CLICK_ID_KEYS = ["of_click_id", "_of_clk", "of_cid", "openfiliate_click_id", "_openfiliate_click_id"];
/** Keys carrying the creator's coupon code through checkout custom data. */
const COUPON_KEYS = ["of_coupon_code", "_of_cpn", "of_code", "openfiliate_code", "_openfiliate_coupon"];
/** Keys carrying a partner referral handle (`?via=maya` / `?ref=maya`). */
const HANDLE_KEYS = ["of_referral_handle", "of_via", "via", "ref"];

/** Trims a click id and drops the `of_` prefix the tracking script adds for Stripe (`of_clk_...`). */
function cleanClickId(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const s = String(raw).trim();
  if (!s) return null;
  return s.startsWith("of_clk_") ? s.slice(3) : s;
}

function cleanReferralHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9_-]{1,64}$/.test(s) ? s : null;
}

/** First non-empty string value among `keys` in a flat key/value bag (custom_data / metadata). */
function pickKey(bag: Record<string, unknown> | null | undefined, keys: string[]): string | null {
  if (!bag || typeof bag !== "object") return null;
  for (const k of keys) {
    const v = bag[k];
    if ((typeof v === "string" && v.trim()) || (typeof v === "number" && Number.isFinite(v))) return String(v).trim();
  }
  return null;
}

/** Reads click id / referral handle from a landing URL query string (`?of_cid=clk_...&via=maya`). */
function readLandingUrl(raw: unknown): { clickId: string | null; referralHandle: string | null } {
  if (typeof raw !== "string" || !raw.trim()) return { clickId: null, referralHandle: null };
  try {
    const u = new URL(raw, "https://shop.local");
    const sp = u.searchParams;
    return {
      clickId: cleanClickId(sp.get("of_cid") ?? sp.get("_of_clk") ?? sp.get("of_click_id")),
      referralHandle: cleanReferralHandle(sp.get("via") ?? sp.get("ref")),
    };
  } catch {
    return { clickId: null, referralHandle: null };
  }
}

export function normalizeShopifyOrderId(rawId: unknown): string {
  const s = String(rawId ?? "").trim();
  const gidPrefix = "gid://shopify/Order/";
  return s.startsWith(gidPrefix) ? s.slice(gidPrefix.length) : s;
}

export async function verifyShopifyHmac(
  rawBody: string,
  hmacHeader: string | null,
  shopifySecret: string,
): Promise<boolean> {
  if (!hmacHeader || !shopifySecret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(shopifySecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return timingSafeEqualString(b64, hmacHeader.trim());
}

export function parseShopifyWebhook(
  topic: string,
  payload: Record<string, unknown>,
): NormalizedBillingEvent {
  const envMode = payload.test === true ? "test" : "live";
  const orderId = normalizeShopifyOrderId(payload.order_id ?? payload.id ?? "");
  const timestampMs = parseSafeTimestampMs(payload.created_at);
  const currency = String(payload.currency ?? "USD").toUpperCase();

  if (topic === "orders/paid") {
    const rawLineItems =
      (payload.line_items as Array<{
        sku?: string;
        product_id?: number | string;
        gift_card?: boolean;
        price?: string | number;
        quantity?: number;
        total_discount?: string | number;
        discount_allocations?: Array<{ amount?: string | number }>;
        tax_lines?: Array<{ price?: string | number }>;
      }> | undefined) ?? [];

    // Exclude `gift_card: true` line items so buying + redeeming a Shopify Gift Card never pays 2x commission!
    const giftCardLines = rawLineItems.filter((li) => li.gift_card === true);
    const nonGiftLines = rawLineItems.filter((li) => li.gift_card !== true);
    if (rawLineItems.length > 0 && nonGiftLines.length === 0) {
      return { kind: "noop", provider: "shopify", reason: "gift_card_purchase_excluded" };
    }

    const giftCardSubtotalMajor = giftCardLines.reduce((sum, li) => {
      const qty = Math.max(1, Number(li.quantity ?? 1));
      const disc = Number(li.total_discount ?? 0);
      return sum + Math.max(0, Number(li.price ?? 0) * qty - disc);
    }, 0);
    const rawSubtotalMajor = Math.max(
      0,
      Number(payload.current_subtotal_price ?? payload.subtotal_price ?? payload.total_price ?? 0) - giftCardSubtotalMajor,
    );
    const subtotal = majorToMinorUnits(rawSubtotalMajor, currency);

    const shippingLines =
      (payload.shipping_lines as Array<{ tax_lines?: Array<{ price?: string | number }> }> | undefined) ?? [];
    const shippingTaxMajor = shippingLines.reduce(
      (sum, sl) => sum + (sl.tax_lines ?? []).reduce((ts, tl) => ts + Number(tl.price ?? 0), 0),
      0,
    );
    const giftCardTaxMajor = giftCardLines.reduce(
      (sum, li) => sum + (li.tax_lines ?? []).reduce((ts, tl) => ts + Number(tl.price ?? 0), 0),
      0,
    );
    const hasExplicitItemTaxes = nonGiftLines.some((li) => Array.isArray(li.tax_lines) && li.tax_lines.length > 0);
    const itemTaxMajor = hasExplicitItemTaxes
      ? nonGiftLines.reduce(
          (sum, li) => sum + (li.tax_lines ?? []).reduce((ts, tl) => ts + Number(tl.price ?? 0), 0),
          0,
        )
      : Math.max(
          0,
          Number(payload.current_total_tax ?? payload.total_tax ?? 0) - shippingTaxMajor - giftCardTaxMajor,
        );
    const tax = majorToMinorUnits(itemTaxMajor, currency);
    // In EU/UK/AU Shopify stores with `taxes_included === true`, `subtotal_price` already includes VAT!
    const gross = payload.taxes_included === true ? subtotal : subtotal + tax;
    const noteAttrs = (payload.note_attributes as Array<{ name: string; value: string }> | undefined) ?? [];
    // Cart `attributes[of_click_id]` arrive as order `note_attributes` ({ name, value }).
    const noteBag: Record<string, unknown> = {};
    for (const a of noteAttrs) {
      if (a && typeof a.name === "string" && !(a.name in noteBag)) noteBag[a.name] = a.value;
    }
    const landing = readLandingUrl(payload.landing_site);
    const clickId = cleanClickId(pickKey(noteBag, CLICK_ID_KEYS)) ?? landing.clickId;
    const noteCoupon = pickKey(noteBag, COUPON_KEYS);
    const referralHandle = cleanReferralHandle(pickKey(noteBag, HANDLE_KEYS)) ?? landing.referralHandle;
    const candidates: string[] = [];
    const pushCode = (raw: unknown) => {
      if (typeof raw === "string" && raw.trim()) {
        const norm = normalizeCouponCode(raw);
        if (norm && !candidates.includes(norm)) candidates.push(norm);
      }
    };
    pushCode(noteCoupon);
    const discountCodes = (payload.discount_codes as Array<{ code?: string }> | undefined) ?? [];
    for (const dc of discountCodes) pushCode(dc?.code);
    const discountApps = (payload.discount_applications as Array<{ type?: string; code?: string; title?: string }> | undefined) ?? [];
    for (const da of discountApps) {
      // Only include explicit discount codes — never treat automatic shipping/bundle `title` strings as house promo codes
      if (typeof da?.code === "string" && da.code.trim()) {
        pushCode(da.code);
      } else if (da?.type === "discount_code" && typeof da?.title === "string") {
        pushCode(da.title);
      }
    }

    const couponCode = candidates[0] ?? null;
    const customer = (payload.customer as Record<string, unknown> | undefined) ?? {};
    const lineItems = nonGiftLines;
    const skuCode =
      (typeof lineItems[0]?.sku === "string" && lineItems[0].sku.trim() ? lineItems[0].sku.trim() : null) ??
      (lineItems[0]?.product_id != null ? String(lineItems[0].product_id) : null);
    const normalizedShopifyLines =
      lineItems.length > 1
        ? lineItems
            .map((li) => {
              const qty = Math.max(1, Number(li.quantity ?? 1));
              // A discount code's share of a line is in `discount_allocations`; `total_discount` is often 0 then.
              const allocations = li.discount_allocations ?? [];
              const disc = allocations.length > 0 ? allocations.reduce((s, a) => s + Number(a?.amount ?? 0), 0) : Number(li.total_discount ?? 0);
              const lineSubMajor = Math.max(0, Number(li.price ?? 0) * qty - disc);
              const lineTaxMajor = (li.tax_lines ?? []).reduce((ts, tl) => ts + Number(tl.price ?? 0), 0);
              const lineSubMinor = majorToMinorUnits(lineSubMajor, currency);
              const lineTaxMinor = majorToMinorUnits(lineTaxMajor, currency);
              return {
                skuCode:
                  (typeof li.sku === "string" && li.sku.trim() ? li.sku.trim() : null) ??
                  (li.product_id != null ? String(li.product_id) : null),
                grossAmountMinor: payload.taxes_included === true ? lineSubMinor : lineSubMinor + lineTaxMinor,
                taxAmountMinor: lineTaxMinor,
              };
            })
            .filter((li) => li.grossAmountMinor > 0)
        : undefined;

    return {
      kind: "payment_succeeded",
      provider: "shopify",
      envMode,
      externalEventId: `shopify_paid_${orderId}`,
      externalOrderId: orderId,
      channel: "web",
      eventKind: "one_time",
      customerExternalId: customer.id != null ? String(customer.id) : `shp_ord_${orderId}`,
      buyerEmail: (payload.email as string | undefined) ?? (customer.email as string | undefined) ?? null,
      clickId,
      couponCode,
      referralHandle,
      candidateCouponCodes: candidates,
      skuCode,
      lineItems: normalizedShopifyLines,
      currency,
      grossAmountMinor: gross,
      taxAmountMinor: tax,
      storeFeeAmountMinor: 0,
      timestampMs,
    };
  }

  const computeShopifyRefundTotals = (
    refundLines: ShopifyRefundLineItem[],
    txns: ShopifyRefundTxn[],
    fallbackCurrency: string,
    taxesIncluded: boolean,
    shippingRefunds: ShopifyShippingRefund[] = [],
  ): { refundedMinor: number; refundCurrency: string; isNetOfTax: boolean } => {
    // Refund lines carry shop money; refund transactions are in the buyer's presentment currency. The
    // currency reported is the one the amount was read in (see the transaction fallback below).
    let refundCurrency = String(
      fallbackCurrency ||
        refundLines.find((rl) => rl.subtotal_set?.shop_money?.currency_code)?.subtotal_set?.shop_money?.currency_code ||
        txns.find((t) => t.currency)?.currency ||
        "USD",
    ).toUpperCase();

    const nonGiftLines = refundLines.filter((rl) => rl.line_item?.gift_card !== true);
    let refundedMinor = 0;
    let isNetOfTax = false;

    if (nonGiftLines.length > 0) {
      const hasExplicitLineTax = nonGiftLines.some((rl) => {
        const t = Number(rl.total_tax_set?.shop_money?.amount ?? rl.total_tax ?? 0);
        return Number.isFinite(t) && t > 0;
      });
      refundedMinor = nonGiftLines.reduce((sum, rl) => {
        const lineCurr = String(rl.subtotal_set?.shop_money?.currency_code ?? refundCurrency).toUpperCase();
        const rawAmt = Number(rl.subtotal_set?.shop_money?.amount ?? rl.subtotal ?? 0);
        const safeAmt = Number.isFinite(rawAmt) ? Math.max(0, rawAmt) : 0;
        const rawTax = Number(rl.total_tax_set?.shop_money?.amount ?? rl.total_tax ?? 0);
        const safeTax = Number.isFinite(rawTax) ? Math.max(0, rawTax) : 0;
        const effectiveMajor = taxesIncluded && hasExplicitLineTax ? Math.max(0, safeAmt - safeTax) : safeAmt;
        return sum + majorToMinorUnits(effectiveMajor, lineCurr);
      }, 0);
      if (refundedMinor > 0) {
        // When taxes_included === true without explicit per-line total_tax, subtotal includes VAT -> isNetOfTax = false
        isNetOfTax = !taxesIncluded || hasExplicitLineTax;
      }
    }

    if (refundedMinor <= 0) {
      const validRefundTxns = successfulShopifyRefundTxns(txns);
      const txnCurrency = validRefundTxns.find((t) => t.currency)?.currency;
      if (txnCurrency) refundCurrency = String(txnCurrency).toUpperCase();
      refundedMinor = validRefundTxns.reduce((sum, t) => {
        const amt = Number(t.amount ?? 0);
        const safeAmt = Number.isFinite(amt) ? Math.max(0, amt) : 0;
        return sum + majorToMinorUnits(safeAmt, String(t.currency ?? refundCurrency).toUpperCase());
      }, 0);
      const shippingMinor = shippingRefunds.reduce((sum, x) => sum + shopifyShippingRefundMinor(x, refundCurrency), 0);
      if (shippingMinor > 0) {
        refundedMinor = Math.max(0, refundedMinor - shippingMinor);
        // Shipping lines are listed without their tax: a small rest with no adjustment of its own is that tax.
        const otherAdjustments = shippingRefunds.some((x) => (x.order_adjustments ?? []).some((a) => a.kind !== "shipping_refund"));
        if (!otherAdjustments && refundedMinor <= shippingMinor * 0.3) refundedMinor = 0;
      }
    }

    return { refundedMinor, refundCurrency, isNetOfTax };
  };

  if (topic === "refunds/create") {
    const txns = (payload.transactions as ShopifyRefundTxn[] | undefined) ?? [];
    const refundLines = (payload.refund_line_items as ShopifyRefundLineItem[] | undefined) ?? [];
    const taxesIncluded =
      typeof payload.taxes_included === "boolean" ? payload.taxes_included : inferShopifyTaxesIncluded(payload, refundLines, txns);
    const fallbackCurr = typeof payload.currency === "string" ? payload.currency : "";
    const { refundedMinor, refundCurrency, isNetOfTax } = computeShopifyRefundTotals(
      refundLines,
      txns,
      fallbackCurr,
      taxesIncluded,
      [payload],
    );
    if (refundedMinor <= 0 && shopifyShippingRefundMinor(payload, refundCurrency) > 0) {
      return { kind: "noop", provider: "shopify", reason: "shipping_only_refund" };
    }
    return {
      kind: "refund_or_dispute",
      provider: "shopify",
      envMode,
      externalEventId: `shopify_refund_${String(payload.id ?? orderId)}`,
      externalOrderId: orderId,
      refundAmountMinor: refundedMinor,
      refundCurrency,
      isNetOfTax,
      fullRefund: false,
      reason: `shopify:${topic}`,
      timestampMs,
    };
  }

  if (topic === "orders/cancelled") {
    const nestedRefunds =
      (payload.refunds as Array<{
        id?: unknown;
        refund_line_items?: ShopifyRefundLineItem[];
        transactions?: ShopifyRefundTxn[];
      }> | undefined) ?? [];
    const allRefundLines: ShopifyRefundLineItem[] = [
      ...((payload.refund_line_items as ShopifyRefundLineItem[] | undefined) ?? []),
      ...nestedRefunds.flatMap((r) => r.refund_line_items ?? []),
    ];
    const allTxns: ShopifyRefundTxn[] = [
      ...((payload.transactions as ShopifyRefundTxn[] | undefined) ?? []),
      ...nestedRefunds.flatMap((r) => r.transactions ?? []),
    ];
    const shippingRefunds: ShopifyShippingRefund[] = [payload, ...(nestedRefunds as ShopifyShippingRefund[])];
    const taxesIncluded = payload.taxes_included === true;
    const fallbackCurr = typeof payload.currency === "string" ? payload.currency : "";
    const { refundedMinor, refundCurrency, isNetOfTax } = computeShopifyRefundTotals(
      allRefundLines,
      allTxns,
      fallbackCurr,
      taxesIncluded,
      shippingRefunds,
    );

    const rawOrderSub = Number(payload.subtotal_price ?? payload.total_price ?? 0);
    const safeOrderSub = Number.isFinite(rawOrderSub) ? Math.max(0, rawOrderSub) : 0;
    const rawOrderTax = Number(payload.total_tax ?? 0);
    const safeOrderTax = Number.isFinite(rawOrderTax) ? Math.max(0, rawOrderTax) : 0;
    const orderCompareMajor = taxesIncluded
      ? isNetOfTax
        ? Math.max(0, safeOrderSub - safeOrderTax)
        : safeOrderSub
      : isNetOfTax
        ? safeOrderSub
        : safeOrderSub + safeOrderTax;
    const orderCompareMinor = orderCompareMajor > 0 ? majorToMinorUnits(orderCompareMajor, refundCurrency) : 0;
    const finStatus = String(payload.financial_status ?? "").toLowerCase();
    const isFullCancel =
      refundedMinor <= 0 ||
      finStatus === "refunded" ||
      finStatus === "voided" ||
      (orderCompareMinor > 0 && refundedMinor >= orderCompareMinor);

    return {
      kind: "refund_or_dispute",
      provider: "shopify",
      envMode,
      externalEventId: `shopify_cancel_${orderId}`,
      externalOrderId: orderId,
      refundAmountMinor: refundedMinor,
      refundCurrency,
      isCumulativeRefund: nestedRefunds.length > 0 && refundedMinor > 0,
      isNetOfTax,
      fullRefund: isFullCancel,
      reason: "shopify:orders/cancelled",
      timestampMs: parseSafeTimestampMs(payload.cancelled_at ?? payload.updated_at ?? payload.created_at),
    };
  }

  if (topic === "orders/edited") {
    const ordObj = (
      payload.order && typeof payload.order === "object" ? payload.order : payload
    ) as Record<string, unknown>;
    const editObj = (
      payload.order_edit && typeof payload.order_edit === "object" ? payload.order_edit : null
    ) as Record<string, unknown> | null;
    const editedOrderId = normalizeShopifyOrderId(editObj?.order_id ?? ordObj.order_id ?? ordObj.id ?? orderId);
    const editCurrency = String(ordObj.currency ?? payload.currency ?? "USD").toUpperCase();
    const taxesIncluded = ordObj.taxes_included === true || payload.taxes_included === true;
    const editTs = parseSafeTimestampMs(
      ordObj.updated_at ?? editObj?.created_at ?? payload.updated_at ?? payload.created_at,
    );

    if (ordObj.current_subtotal_price != null && (ordObj.subtotal_price != null || ordObj.original_subtotal_price != null)) {
      const origSub = Number(ordObj.subtotal_price ?? ordObj.original_subtotal_price ?? 0);
      const currSub = Number(ordObj.current_subtotal_price ?? 0);
      if (Number.isFinite(origSub) && Number.isFinite(currSub) && origSub > currSub) {
        const rawDeltaMajor = origSub - currSub;
        const hasTaxDelta =
          taxesIncluded &&
          ordObj.total_tax != null &&
          ordObj.current_total_tax != null &&
          Number.isFinite(Number(ordObj.total_tax)) &&
          Number.isFinite(Number(ordObj.current_total_tax));
        const taxDeltaMajor = hasTaxDelta
          ? Math.max(0, Number(ordObj.total_tax) - Number(ordObj.current_total_tax))
          : 0;
        const effectiveDeltaMajor = taxesIncluded && hasTaxDelta ? Math.max(0, rawDeltaMajor - taxDeltaMajor) : rawDeltaMajor;
        const deltaMinor = majorToMinorUnits(effectiveDeltaMajor, editCurrency);
        if (deltaMinor > 0) {
          const suffix = editObj?.id != null ? String(editObj.id) : String(deltaMinor);
          return {
            kind: "refund_or_dispute",
            provider: "shopify",
            envMode,
            externalEventId: `shopify_edit_${editedOrderId}_${suffix}`,
            externalOrderId: editedOrderId,
            refundAmountMinor: deltaMinor,
            refundCurrency: editCurrency,
            isCumulativeRefund: true,
            isNetOfTax: !taxesIncluded || hasTaxDelta,
            fullRefund: currSub <= 0,
            reason: "shopify:orders/edited",
            timestampMs: editTs,
          };
        }
      }
    }

    const editLineItems = (editObj?.line_items as Record<string, unknown> | undefined) ?? {};
    const removals = (editLineItems.removals as Array<{ subtotal?: number | string; delta?: number; price?: number | string }> | undefined) ?? [];
    if (removals.length > 0) {
      const removedMajor = removals.reduce((sum, r) => {
        if (r.subtotal != null && Number.isFinite(Number(r.subtotal))) {
          return sum + Math.max(0, Number(r.subtotal));
        }
        const qty = Math.max(1, Math.abs(Number(r.delta ?? 1)));
        const price = Number(r.price ?? 0);
        return sum + (Number.isFinite(price) ? Math.max(0, price * qty) : 0);
      }, 0);
      const removedMinor = majorToMinorUnits(removedMajor, editCurrency);
      if (removedMinor > 0) {
        const suffix = editObj?.id != null ? String(editObj.id) : String(removedMinor);
        return {
          kind: "refund_or_dispute",
          provider: "shopify",
          envMode,
          externalEventId: `shopify_edit_${editedOrderId}_${suffix}`,
          externalOrderId: editedOrderId,
          refundAmountMinor: removedMinor,
          refundCurrency: editCurrency,
          isCumulativeRefund: false,
          isNetOfTax: !taxesIncluded,
          fullRefund: false,
          reason: "shopify:orders/edited",
          timestampMs: editTs,
        };
      }
    }

    return { kind: "noop", provider: "shopify", reason: "order_edit_no_downward_delta" };
  }

  if (topic === "disputes/create" || topic === "disputes/update") {
    if (payload.order_id == null) return { kind: "noop", provider: "shopify", reason: "dispute_without_order" };
    // An inquiry only asks a question. If the merchant refunds it, that arrives as a refund.
    if (payload.type !== "chargeback") return { kind: "noop", provider: "shopify", reason: "dispute_inquiry" };
    const status = String(payload.status ?? "");
    if (status === "charge_refunded") return { kind: "noop", provider: "shopify", reason: "dispute_refunded_separately" };
    const disputeEventId = `shopify_dispute_${String(payload.id ?? orderId)}`;
    const base = {
      provider: "shopify" as const,
      envMode: envMode as "live" | "test",
      externalOrderId: orderId,
      timestampMs: parseSafeTimestampMs(payload.finalized_on ?? payload.initiated_at),
    };
    if (status === "won") {
      return { ...base, kind: "dispute_won", externalEventId: `${disputeEventId}:won`, reason: "shopify_dispute_won" };
    }
    return {
      ...base,
      kind: "refund_or_dispute",
      externalEventId: disputeEventId,
      refundAmountMinor: shopifyMoneyIn(undefined, payload.amount, currency),
      refundCurrency: currency,
      isDispute: true,
      fullRefund: false,
      reason: "shopify_chargeback",
    };
  }

  return { kind: "noop", provider: "shopify", reason: `unhandled_topic:${topic}` };
}

/**
 * Verifies Paddle Billing `Paddle-Signature: ts=...,h1=...` HMAC-SHA256 header with replay protection.
 */
export async function verifyPaddleWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  paddleSecret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!signatureHeader || !paddleSecret) return false;
  let ts: number | null = null;
  const hashes: string[] = [];
  for (const part of signatureHeader.split(/[;,]/)) {
    const [k, v] = part.split("=");
    if (k?.trim() === "ts") ts = Number(v?.trim());
    if (k?.trim() === "h1" && v) hashes.push(v.trim().toLowerCase());
  }
  if (!ts || !Number.isFinite(ts) || hashes.length === 0) return false;
  if (Math.abs(nowSec - ts) > toleranceSec) return false;
  const expected = await hmacSha256Hex(paddleSecret, `${ts}:${rawBody}`);
  return hashes.some((h) => timingSafeEqualString(expected, h));
}

export function parsePaddleWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const eventType = String(payload.event_type ?? "");
  const eventId = String(payload.event_id ?? "");
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const customData = (data.custom_data ?? {}) as Record<string, string | undefined>;
  // Paddle.js `data-custom-data='{"of_click_id":"clk_..","of_coupon_code":".."}'` lands in `custom_data`.
  const paddleClickId = cleanClickId(pickKey(customData, CLICK_ID_KEYS));
  const paddleReferralHandle = cleanReferralHandle(pickKey(customData, HANDLE_KEYS));
  const timestampMs = parseSafeTimestampMs(payload.occurred_at);
  const envMode =
    String(payload.environment ?? "").toLowerCase() === "sandbox" || payload.sandbox === true ? "test" : "live";
  const customerObj = (data.customer ?? {}) as Record<string, unknown>;
  const buyerEmail =
    (typeof customerObj.email === "string" ? customerObj.email : null) ?? customData.email ?? null;

  if (eventType === "transaction.completed") {
    const totals = ((data.details as Record<string, unknown> | undefined)?.totals ?? {}) as Record<string, string>;
    const grossMinor = toSafeMinorInt(totals.total);
    const taxMinor = toSafeMinorInt(totals.tax);
    const feeMinor = Math.max(0, toSafeMinorInt(totals.fee));
    const discountObj = (data.discount ?? {}) as Record<string, unknown>;
    // Paddle transactions only carry `discount_id` (dsc_...); the code string itself is not in the
    // webhook, so the code must come from custom_data (our tracking script sets `of_coupon_code`).
    const rawCoupon =
      pickKey(customData, COUPON_KEYS) ??
      customData.discount_code ??
      customData.promo_code ??
      (typeof data.discount_code === "string" ? data.discount_code : null) ??
      (typeof discountObj.code === "string" ? discountObj.code : null);
    const couponCode = rawCoupon ? normalizeCouponCode(rawCoupon) : null;
    const items = (data.items as Array<{ price?: { id?: string } }> | undefined) ?? [];
    const skuCode = typeof items[0]?.price?.id === "string" ? items[0].price.id : null;

    if (grossMinor <= 0) {
      if (data.origin === "subscription_recurring") {
        return { kind: "noop", provider: "paddle", reason: "zero_due_recurring" };
      }
      // A customer saving a new card is a completed transaction of zero, not a trial.
      if (data.origin === "subscription_payment_method_change") {
        return { kind: "noop", provider: "paddle", reason: "payment_method_change" };
      }
      return {
        kind: "trial_started",
        provider: "paddle",
        envMode,
        externalEventId: eventId,
        channel: "web",
        customerExternalId: String(data.customer_id ?? data.id),
        buyerEmail,
        clickId: paddleClickId,
        couponCode,
        referralHandle: paddleReferralHandle,
        skuCode,
        timestampMs,
      };
    }

    return {
      kind: "payment_succeeded",
      provider: "paddle",
      envMode,
      externalEventId: eventId,
      externalOrderId: String(data.id ?? eventId),
      channel: "web",
      eventKind:
        data.origin === "subscription_recurring"
          ? "renewal"
          : data.origin === "subscription_update"
            ? "upgrade"
            : "initial",
      customerExternalId: String(data.customer_id ?? data.id),
      buyerEmail,
      clickId: paddleClickId,
      couponCode,
      referralHandle: paddleReferralHandle,
      skuCode,
      currency: String(data.currency_code ?? "USD").toUpperCase(),
      grossAmountMinor: grossMinor,
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: feeMinor,
      timestampMs,
    };
  }

  if (eventType === "adjustment.created" || eventType === "adjustment.updated") {
    const action = String(data.action ?? "");
    const status = String(data.status ?? "approved").toLowerCase();
    const adjEventId = data.id ? `paddle_adj_${String(data.id)}` : eventId;
    if (
      (action === "chargeback_reverse" && status === "approved") ||
      (action === "chargeback" && status === "reversed")
    ) {
      return {
        kind: "dispute_won",
        provider: "paddle",
        envMode,
        externalEventId: `${adjEventId}:reverse`,
        externalOrderId: String(data.transaction_id ?? data.id),
        reason: "paddle_chargeback_reverse",
        timestampMs,
      };
    }
    if ((action === "refund" || action === "chargeback" || action === "credit") && status === "approved") {
      const totals = (data.totals as Record<string, string> | undefined) ?? {};
      // Tax alone given back (the buyer added a VAT number later) leaves the sale itself untouched.
      if (action !== "chargeback" && totals.subtotal != null && toSafeMinorInt(totals.subtotal) === 0 && toSafeMinorInt(totals.tax) !== 0) {
        return { kind: "noop", provider: "paddle", reason: "tax_only_adjustment" };
      }
      const refundCurrency = typeof data.currency_code === "string" && data.currency_code ? data.currency_code.toUpperCase() : undefined;
      return {
        kind: "refund_or_dispute",
        provider: "paddle",
        envMode,
        externalEventId: adjEventId,
        externalOrderId: String(data.transaction_id ?? data.id),
        refundAmountMinor: Math.abs(toSafeMinorInt(totals.total)),
        refundCurrency,
        isDispute: action === "chargeback",
        fullRefund: action === "chargeback",
        reason: `paddle_${action}`,
        timestampMs,
      };
    }
    return { kind: "noop", provider: "paddle", reason: `paddle_adjustment_${status}` };
  }

  if (eventType === "transaction.payment_failed") {
    return {
      kind: "payment_failed",
      provider: "paddle",
      envMode,
      externalEventId: eventId,
      customerExternalId: typeof data.customer_id === "string" ? data.customer_id : null,
      buyerEmail,
      timestampMs,
    };
  }

  if (eventType === "subscription.canceled") {
    return {
      kind: "subscription_canceled",
      provider: "paddle",
      envMode,
      externalEventId: eventId,
      customerExternalId: typeof data.customer_id === "string" ? data.customer_id : null,
      buyerEmail,
      timestampMs,
    };
  }

  return { kind: "noop", provider: "paddle", reason: `unhandled:${eventType}` };
}

/**
 * Verifies LemonSqueezy `X-Signature` HMAC-SHA256 hex digest (fail-closed when secret is empty).
 */
export async function verifyLemonSqueezyHmac(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!signatureHeader || !webhookSecret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const computedHex = Array.from(new Uint8Array(sigBuf), (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqualString(computedHex, signatureHeader.trim().toLowerCase());
}

/**
 * Normalizes LemonSqueezy `order_created`, `subscription_payment_success`, and `order_refunded` webhooks.
 */
export function parseLemonSqueezyWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const meta = (payload.meta as Record<string, unknown> | undefined) ?? {};
  const customData = (meta.custom_data as Record<string, string> | undefined) ?? {};
  // `checkout[custom][of_click_id]` / `checkout[custom][of_coupon_code]` arrive in `meta.custom_data`
  // on order AND subscription webhooks.
  const lsClickId = cleanClickId(pickKey(customData, CLICK_ID_KEYS));
  const lsReferralHandle = cleanReferralHandle(pickKey(customData, HANDLE_KEYS));
  const eventName = String(meta.event_name ?? "");
  const data = (payload.data as Record<string, unknown> | undefined) ?? {};
  const attrs = (data.attributes as Record<string, unknown> | undefined) ?? {};
  const eventId = `ls_${eventName}_${String(data.id ?? "evt")}`;
  const timestampMs = parseSafeTimestampMs(attrs.created_at);
  const isTest = Boolean(attrs.test_mode || meta.test_mode);
  // `created_at` is when the order or subscription began; what happens to it later is dated by its last change.
  const changedAtMs = parseSafeTimestampMs(attrs.updated_at ?? attrs.ends_at ?? attrs.created_at);
  const lsCustomer = {
    customerExternalId: attrs.customer_id ? String(attrs.customer_id) : null,
    buyerEmail: typeof attrs.user_email === "string" ? attrs.user_email : null,
  };

  if (eventName === "order_created" || eventName === "subscription_payment_success") {
    // Prevent double-counting: LemonSqueezy emits BOTH `order_created` and `subscription_payment_success` (`billing_reason === "initial"`) on the first subscription payment!
    if (
      eventName === "subscription_payment_success" &&
      String(attrs.billing_reason ?? "").toLowerCase() === "initial"
    ) {
      return {
        kind: "noop",
        provider: "lemonsqueezy",
        reason: "initial_subscription_covered_by_order_created",
      };
    }
    const orderStatus = String(attrs.status ?? "").toLowerCase();
    if (orderStatus === "failed" || orderStatus === "fraudulent") {
      return { kind: "noop", provider: "lemonsqueezy", reason: `order_${orderStatus}` };
    }

    const grossMinor = toSafeMinorInt(attrs.total ?? attrs.subtotal);
    const taxMinor = toSafeMinorInt(attrs.tax);
    const firstOrderItem = (attrs.first_order_item ?? {}) as Record<string, unknown>;
    const skuCode =
      firstOrderItem.variant_id != null
        ? String(firstOrderItem.variant_id)
        : attrs.variant_id != null
          ? String(attrs.variant_id)
          : null;
    // LemonSqueezy orders expose only `discount_total`, never the redeemed code string, so the code
    // must come from custom data (our tracking script sets `checkout[custom][of_coupon_code]`).
    const rawCoupon =
      pickKey(customData, COUPON_KEYS) ??
      customData.discount_code ??
      (typeof attrs.discount_code === "string" && attrs.discount_code ? attrs.discount_code : null) ??
      (typeof firstOrderItem.discount_code === "string" && firstOrderItem.discount_code
        ? firstOrderItem.discount_code
        : null);
    const couponCode = rawCoupon ? normalizeCouponCode(rawCoupon) : null;

    if (grossMinor <= 0) {
      return {
        kind: "trial_started",
        provider: "lemonsqueezy",
        envMode: isTest ? "test" : "live",
        externalEventId: eventId,
        channel: "web",
        customerExternalId: String(attrs.customer_id ?? attrs.user_email ?? data.id),
        buyerEmail: typeof attrs.user_email === "string" ? attrs.user_email : null,
        clickId: lsClickId,
        couponCode,
        referralHandle: lsReferralHandle,
        skuCode,
        timestampMs,
      };
    }

    return {
      kind: "payment_succeeded",
      provider: "lemonsqueezy",
      envMode: isTest ? "test" : "live",
      externalEventId: eventId,
      externalOrderId:
        eventName === "subscription_payment_success"
          ? String(data.id ?? attrs.order_id ?? eventId)
          : String(attrs.order_id ?? data.id ?? eventId),
      alternateOrderId: attrs.order_id ? String(attrs.order_id) : null,
      channel: "web",
      eventKind:
        eventName === "subscription_payment_success"
          ? String(attrs.billing_reason ?? "").toLowerCase() === "updated"
            ? "upgrade"
            : "renewal"
          : "initial",
      customerExternalId: String(attrs.customer_id ?? attrs.user_email ?? data.id),
      buyerEmail: typeof attrs.user_email === "string" ? attrs.user_email : null,
      clickId: lsClickId,
      couponCode,
      referralHandle: lsReferralHandle,
      skuCode,
      currency: String(attrs.currency ?? "USD").toUpperCase(),
      grossAmountMinor: grossMinor,
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: 0,
      timestampMs,
    };
  }

  if (eventName === "order_refunded" || eventName === "subscription_payment_refunded") {
    const hasCumulativeField = typeof attrs.refunded_amount === "number";
    const refundedMinor = toSafeMinorInt(attrs.refunded_amount ?? attrs.total);
    const totalMinor = toSafeMinorInt(attrs.total);
    return {
      kind: "refund_or_dispute",
      provider: "lemonsqueezy",
      envMode: isTest ? "test" : "live",
      externalEventId: hasCumulativeField ? `${eventId}_${refundedMinor}` : eventId,
      externalOrderId:
        eventName === "subscription_payment_refunded"
          ? String(data.id ?? attrs.order_id)
          : String(attrs.order_id ?? data.id),
      alternateOrderId: attrs.order_id ? String(attrs.order_id) : String(data.id),
      refundAmountMinor: refundedMinor,
      refundCurrency: attrs.currency ? String(attrs.currency).toUpperCase() : undefined,
      isCumulativeRefund: hasCumulativeField,
      fullRefund: attrs.refunded === true || (refundedMinor > 0 && totalMinor > 0 && refundedMinor >= totalMinor),
      reason: `lemonsqueezy_${eventName}`,
      timestampMs: parseSafeTimestampMs(attrs.refunded_at ?? attrs.updated_at ?? attrs.created_at),
    };
  }

  if (eventName === "dispute_created" || eventName === "dispute_resolved") {
    // Sent with the disputed order or subscription invoice, not with a dispute of its own.
    const disputed = {
      provider: "lemonsqueezy" as const,
      envMode: (isTest ? "test" : "live") as "test" | "live",
      externalOrderId: String(data.id ?? eventId),
      timestampMs: changedAtMs,
    };
    if (eventName === "dispute_created") {
      return {
        ...disputed,
        kind: "refund_or_dispute",
        externalEventId: eventId,
        refundAmountMinor: toSafeMinorInt(attrs.total),
        refundCurrency: attrs.currency ? String(attrs.currency).toUpperCase() : undefined,
        isDispute: true,
        fullRefund: true,
        reason: "lemonsqueezy_dispute",
      };
    }
    // "Resolved" covers won and lost: the payment is still paid only when it was won.
    if (attrs.refunded === true || String(attrs.status ?? "").toLowerCase() !== "paid") {
      return { kind: "noop", provider: "lemonsqueezy", reason: "dispute_resolved_not_won" };
    }
    return { ...disputed, kind: "dispute_won", externalEventId: eventId, reason: "lemonsqueezy_dispute_won" };
  }

  if (eventName === "subscription_payment_failed") {
    return {
      kind: "payment_failed",
      provider: "lemonsqueezy",
      envMode: isTest ? "test" : "live",
      externalEventId: `${eventId}_${changedAtMs}`,
      ...lsCustomer,
      timestampMs: changedAtMs,
    };
  }

  if (eventName === "subscription_cancelled" || eventName === "subscription_expired") {
    return {
      kind: "subscription_canceled",
      provider: "lemonsqueezy",
      envMode: isTest ? "test" : "live",
      // Dated, so cancelling again after resuming counts.
      externalEventId: `${eventId}_${changedAtMs}`,
      ...lsCustomer,
      isAutoRenewDisabledOnly: eventName === "subscription_cancelled",
      timestampMs: changedAtMs,
    };
  }

  return { kind: "noop", provider: "lemonsqueezy", reason: `unhandled:${eventName}` };
}

/**
 * Verifies WooCommerce `X-WC-Webhook-Signature` Base64 HMAC-SHA256 digest.
 */
export async function verifyWooCommerceHmac(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
): Promise<boolean> {
  if (!signatureHeader || !webhookSecret) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const b64 = btoa(String.fromCharCode(...new Uint8Array(sig)));
  return timingSafeEqualString(b64, signatureHeader.trim());
}

/**
 * Normalizes WooCommerce HPOS / REST webhooks (`order.completed`, `order.processing`, `order.refunded`, `order.cancelled`).
 */
export function parseWooCommerceWebhook(
  topic: string,
  payload: Record<string, unknown>,
  deliveryId?: string | null,
): NormalizedBillingEvent {
  const siteKey = readWooCommerceSiteKey(payload);
  const rawOrderId = String(payload.id ?? payload.order_id ?? "");
  const orderId = rawOrderId && siteKey ? `${siteKey}_${rawOrderId}` : rawOrderId;
  const status = String(payload.status ?? "").toLowerCase();
  const currency = String(payload.currency ?? "USD").toUpperCase();
  const envMode =
    payload.is_test === true || String(payload.environment ?? "").toLowerCase() === "sandbox" ? "test" : "live";
  const timestampMs = payload.date_created_gmt
    ? parseSafeTimestampMs(`${String(payload.date_created_gmt)}Z`)
    : parseSafeTimestampMs(payload.date_created);
  const billing = (payload.billing as Record<string, unknown> | undefined) ?? {};
  const buyerEmail = typeof billing.email === "string" && billing.email.trim() ? billing.email.trim() : null;
  const customerId = Number(payload.customer_id ?? 0);
  // A guest is known by the order. An id made from the email could be registered in advance by anyone who
  // knows it; the email itself still brings a returning guest back to the same customer (service.ts).
  const customerExternalId = customerId > 0 ? `wc_${siteKey ? `${siteKey}_` : ""}${customerId}` : `wc_ord_${orderId}`;

  // WooCommerce sends amounts as decimal strings ("19.99"): each is read exactly into minor units and
  // all arithmetic below is on integers.
  const toMinor = (raw: unknown): number => {
    if (raw == null || raw === "") return 0;
    const minor = majorInputToMinorUnits(typeof raw === "number" ? raw : String(raw), currency);
    return Number.isSafeInteger(minor) ? minor : 0;
  };
  // WooCommerce Subscriptions sends the subscription itself, with its own id and statuses.
  if (topic.startsWith("subscription.")) {
    const kind =
      status === "cancelled" || status === "expired" ? "subscription_canceled" : status === "on-hold" ? "payment_failed" : null;
    if (!kind) return { kind: "noop", provider: "woocommerce", reason: `subscription_${status || "updated"}` };
    const changedMs = payload.date_modified_gmt ? parseSafeTimestampMs(`${String(payload.date_modified_gmt)}Z`) : Date.now();
    return {
      kind,
      provider: "woocommerce",
      envMode,
      externalEventId: `wc_sub_${orderId}_${status}_${payload.date_modified_gmt ? changedMs : deliveryId ?? changedMs}`,
      customerExternalId,
      buyerEmail,
      timestampMs: changedMs,
    };
  }

  const refunds = (payload.refunds as Array<{ id?: number | string; total?: string | number }> | undefined) ?? [];
  // WooCommerce cancels orders nobody paid for. Nothing was credited, and a refund kept waiting for the
  // sale would wipe out its commission if the buyer pays after all.
  if (
    status === "cancelled" &&
    refunds.length === 0 &&
    ("date_paid" in payload || "date_paid_gmt" in payload) &&
    !payload.date_paid &&
    !payload.date_paid_gmt
  ) {
    return { kind: "noop", provider: "woocommerce", reason: "unpaid_order_cancelled" };
  }
  const explicitRefundMinor = Math.abs(toMinor(payload.refund_amount));
  const hasPartialRefunds = refunds.length > 0 || explicitRefundMinor > 0;
  if (
    topic === "order.refunded" ||
    status === "refunded" ||
    status === "cancelled" ||
    (hasPartialRefunds && (topic === "order.updated" || topic.includes("refund")))
  ) {
    const refundTotalMinor =
      refunds.length > 0 ? refunds.reduce((sum, r) => sum + Math.abs(toMinor(r.total)), 0) : explicitRefundMinor;
    const shippingMinor = Math.max(0, toMinor(payload.shipping_total) + toMinor(payload.shipping_tax));
    const orderTotalMinor = Math.max(0, toMinor(payload.total));
    const netOrderTotalMinor = Math.max(0, orderTotalMinor - shippingMinor);
    const refundedMinor =
      refundTotalMinor > 0 ? Math.min(netOrderTotalMinor || refundTotalMinor, refundTotalMinor) : netOrderTotalMinor;
    // WooCommerce lists refunds newest first; use the highest refund id so each new partial refund
    // gets its own event id (the last array item is the OLDEST, which made later refunds look like duplicates).
    const latestRefundId = (() => {
      const ids = refunds.map((r) => Number(r.id)).filter((n) => Number.isFinite(n) && n > 0);
      if (ids.length > 0) return String(Math.max(...ids));
      return refunds[0]?.id != null ? String(refunds[0].id) : null;
    })();
    const isFull =
      status === "cancelled" ||
      status === "refunded" ||
      (netOrderTotalMinor > 0 && refundedMinor >= netOrderTotalMinor);
    return {
      kind: "refund_or_dispute",
      provider: "woocommerce",
      envMode,
      externalEventId: deliveryId
        ? `wc_deliv_${deliveryId}`
        : latestRefundId
          ? `wc_refund_${orderId}_${latestRefundId}`
          : `wc_refund_${orderId}_${refundedMinor}`,
      externalOrderId: orderId,
      // Sales reported by the WordPress plugin were stored as `wc_ord_<id>`; match those too.
      alternateOrderId: orderId ? `wc_ord_${orderId}` : null,
      refundAmountMinor: refundedMinor,
      refundCurrency: currency,
      isCumulativeRefund: refunds.length > 0,
      fullRefund: isFull,
      reason: `woocommerce:${topic || status}`,
      timestampMs,
    };
  }

  if (topic === "order.completed" || topic === "order.processing" || status === "completed" || status === "processing") {
    const paymentMethod = String(payload.payment_method ?? "").toLowerCase();
    const isOfflineMethod = paymentMethod === "cod" || paymentMethod === "bacs" || paymentMethod === "cheque";
    const hasPaidDate = Boolean(payload.date_paid || payload.date_paid_gmt);
    if ((status === "processing" || topic === "order.processing") && isOfflineMethod && !hasPaidDate) {
      return { kind: "noop", provider: "woocommerce", reason: "awaiting_offline_payment_settlement" };
    }
    const totalMinor = Math.max(0, toMinor(payload.total));
    const shippingMinor = Math.max(0, toMinor(payload.shipping_total) + toMinor(payload.shipping_tax));
    const taxMinor = Math.max(0, toMinor(payload.total_tax) - toMinor(payload.shipping_tax));
    const grossExclShippingMinor = Math.max(0, totalMinor - shippingMinor);
    if (grossExclShippingMinor <= 0) {
      return { kind: "noop", provider: "woocommerce", reason: "zero_order_total" };
    }
    const metaData = (payload.meta_data as Array<{ key?: string; value?: unknown }> | undefined) ?? [];
    // WooCommerce Subscriptions marks a renewal order with the subscription it renews.
    const isRenewal = metaData.some(
      (m) => m.key === "_subscription_renewal" && m.value != null && String(m.value).trim() !== "" && String(m.value).trim() !== "0",
    );
    const findMeta = (keys: string[]): string | null => {
      for (const m of metaData) {
        if (m.key && keys.includes(m.key) && typeof m.value === "string" && m.value.trim()) {
          return m.value.trim();
        }
      }
      return null;
    };
    // WooCommerce 8.5+ order attribution stores the landing URL (`?of_cid=clk_..&via=maya`) in
    // `_wc_order_attribution_session_entry`; use it when no explicit OpenFiliate meta was saved.
    const wcLanding = readLandingUrl(findMeta(["_wc_order_attribution_session_entry"]));
    const clickId =
      cleanClickId(findMeta(["_openfiliate_click_id", "of_click_id", "_of_clk", "of_cid", "openfiliate_click_id"])) ??
      wcLanding.clickId;
    // `_openfiliate_referral_handle` / `_openfiliate_coupon_code` are what the OpenFiliate WordPress
    // plugin saves on the order at checkout (referral link, promo box or "Referred by" field).
    const referralHandle = cleanReferralHandle(findMeta(["_openfiliate_referral_handle", ...HANDLE_KEYS])) ?? wcLanding.referralHandle;
    const candidates: string[] = [];
    const pushCode = (raw: unknown) => {
      if (typeof raw === "string" && raw.trim()) {
        const norm = normalizeCouponCode(raw);
        if (norm && !candidates.includes(norm)) candidates.push(norm);
      }
    };
    pushCode(findMeta(["_openfiliate_coupon_code", "_openfiliate_coupon", "of_coupon_code", "_of_cpn", "of_code", "openfiliate_code"]));
    const couponLines = (payload.coupon_lines as Array<{ code?: string }> | undefined) ?? [];
    for (const cl of couponLines) pushCode(cl.code);
    const lineItems = (payload.line_items as Array<{ sku?: string; product_id?: number | string }> | undefined) ?? [];
    const skuCode =
      (typeof lineItems[0]?.sku === "string" && lineItems[0].sku.trim() ? lineItems[0].sku.trim() : null) ??
      (lineItems[0]?.product_id != null ? String(lineItems[0].product_id) : null);

    return {
      kind: "payment_succeeded",
      provider: "woocommerce",
      envMode,
      externalEventId: `wc_paid_${orderId}`,
      externalOrderId: orderId,
      channel: "web",
      eventKind: isRenewal ? "renewal" : "one_time",
      customerExternalId,
      buyerEmail,
      clickId,
      couponCode: candidates[0] ?? null,
      referralHandle,
      candidateCouponCodes: candidates,
      skuCode,
      currency,
      grossAmountMinor: grossExclShippingMinor,
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: 0,
      timestampMs,
    };
  }

  return { kind: "noop", provider: "woocommerce", reason: `unhandled:${topic || status}` };
}

/**
 * Verifies Polar.sh Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64>`)
 * with 5-minute replay protection and support for `polar_whs_` / `whsec_` base64 or UTF-8 secrets.
 */
export async function verifyPolarWebhookSignature(
  rawBody: string,
  headers: Headers,
  webhookSecret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const secret = webhookSecret.trim();
  if (!secret) return false;
  const msgId = headers.get("webhook-id") ?? headers.get("svix-id");
  const msgTs = headers.get("webhook-timestamp") ?? headers.get("svix-timestamp");
  const msgSig = headers.get("webhook-signature") ?? headers.get("svix-signature");

  if (msgId && msgTs && msgSig) {
    const tsNum = Number(msgTs);
    if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > toleranceSec) {
      return false;
    }
    const signedContent = `${msgId}.${msgTs}.${rawBody}`;
    const candidateKeyBytes: Uint8Array<ArrayBuffer>[] = [];
    const utf8Raw = new TextEncoder().encode(secret);
    const utf8Copy = new Uint8Array(new ArrayBuffer(utf8Raw.byteLength));
    utf8Copy.set(utf8Raw);
    candidateKeyBytes.push(utf8Copy);

    const strippedPrefix = secret.replace(/^(?:polar_whs_|whsec_)/, "");
    try {
      const bin = atob(strippedPrefix);
      if (bin.length > 0) {
        const b64Decoded = new Uint8Array(new ArrayBuffer(bin.length));
        for (let i = 0; i < bin.length; i++) b64Decoded[i] = bin.charCodeAt(i);
        candidateKeyBytes.push(b64Decoded);
      }
    } catch {
      // Not base64-encoded; UTF-8 candidate still checked
    }

    const sigParts = msgSig
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.startsWith("v1,"))
      .map((s) => s.slice(3));
    if (sigParts.length === 0) return false;

    for (const keyBytes of candidateKeyBytes) {
      const key = await crypto.subtle
        .importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
        .catch(() => null);
      if (!key) continue;
      const digest = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signedContent));
      const expectedB64 = btoa(String.fromCharCode(...new Uint8Array(digest)));
      if (sigParts.some((s) => timingSafeEqualString(expectedB64, s))) {
        return true;
      }
    }
    return false;
  }

  // Fallback for explicit HMAC-SHA256 `X-Polar-Signature` / `X-Signature` hex headers when configured
  const legacySig = headers.get("X-Polar-Signature") ?? headers.get("X-Signature");
  if (legacySig) {
    const expectedHex = await hmacSha256Hex(secret, rawBody);
    const cleaned = legacySig.replace(/^sha256=/i, "").trim().toLowerCase();
    return timingSafeEqualString(expectedHex, cleaned);
  }
  return false;
}

/**
 * Normalizes Polar.sh Merchant-of-Record webhooks (`order.paid`, `order.created`, `order.refunded`,
 * `subscription.created`, `subscription.canceled`, `subscription.revoked`).
 */
export function parsePolarWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const type = String(payload.type ?? "");
  const data = (payload.data as Record<string, unknown> | undefined) ?? {};
  const metadata = (data.metadata as Record<string, string | undefined> | undefined) ?? {};
  const timestampMs = parseSafeTimestampMs(payload.timestamp);
  const envMode = payload.sandbox === true || String(payload.environment ?? "").toLowerCase() === "sandbox" ? "test" : "live";
  const customer = (data.customer as Record<string, unknown> | undefined) ?? {};
  const buyerEmail =
    (typeof customer.email === "string" ? customer.email : null) ??
    (typeof data.customer_email === "string" ? data.customer_email : null) ??
    metadata.email ??
    null;
  const customerExternalId = String(
    data.customer_id ?? customer.id ?? buyerEmail ?? data.id ?? "polar_unknown",
  );
  const discount = (data.discount as Record<string, unknown> | undefined) ?? {};
  const rawCoupon =
    pickKey(metadata, COUPON_KEYS) ??
    metadata.discount_code ??
    metadata.promo_code ??
    (typeof discount.code === "string" ? discount.code : null);
  const couponCode = rawCoupon ? normalizeCouponCode(rawCoupon) : null;
  const clickId = cleanClickId(pickKey(metadata, CLICK_ID_KEYS));
  const referralHandle = cleanReferralHandle(pickKey(metadata, HANDLE_KEYS));
  const product = (data.product as Record<string, unknown> | undefined) ?? {};
  const skuCode =
    typeof data.product_price_id === "string"
      ? data.product_price_id
      : typeof data.product_id === "string"
        ? data.product_id
        : typeof product.id === "string"
          ? product.id
          : null;
  const eventId = `polar_${type}_${String(data.id ?? timestampMs)}`;

  const isPaidOrderEvent =
    type === "order.paid" ||
    (type === "order.created" && (data.paid === true || String(data.status ?? "").toLowerCase() === "paid"));
  if (isPaidOrderEvent) {
    const currency = String(data.currency ?? "USD").toUpperCase();
    const netMinor = toSafeMinorInt(
      normalizeProcessorMinorToIsoMinor(
        toSafeMinorInt(data.net_amount ?? data.subtotal_amount ?? data.amount),
        currency,
        "polar",
      ),
    );
    const taxMinor = Math.max(
      0,
      toSafeMinorInt(normalizeProcessorMinorToIsoMinor(toSafeMinorInt(data.tax_amount), currency, "polar")),
    );
    const totalMinor =
      data.total_amount != null
        ? toSafeMinorInt(normalizeProcessorMinorToIsoMinor(toSafeMinorInt(data.total_amount), currency, "polar"))
        : netMinor + taxMinor;
    const billingReason = String(data.billing_reason ?? "").toLowerCase();
    // `subscription_meter_cycle` bills metered usage on a cycle of its own.
    const isCycle = billingReason === "subscription_cycle" || billingReason === "subscription_meter_cycle";

    if (totalMinor <= 0 && netMinor <= 0) {
      if (isCycle) {
        return { kind: "noop", provider: "polar", reason: "zero_due_recurring" };
      }
      return {
        kind: "trial_started",
        provider: "polar",
        envMode,
        externalEventId: eventId,
        channel: "web",
        customerExternalId,
        buyerEmail,
        clickId,
        couponCode,
        referralHandle,
        skuCode,
        timestampMs,
      };
    }

    return {
      kind: "payment_succeeded",
      provider: "polar",
      envMode,
      externalEventId: eventId,
      externalOrderId: String(data.id ?? eventId),
      channel: "web",
      eventKind:
        isCycle
          ? "renewal"
          : billingReason === "subscription_update"
            ? "upgrade"
            : billingReason === "purchase"
              ? "one_time"
              : "initial",
      customerExternalId,
      buyerEmail,
      clickId,
      couponCode,
      referralHandle,
      skuCode,
      currency,
      grossAmountMinor: Math.max(0, totalMinor),
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: 0,
      timestampMs,
    };
  }

  // Polar reports one refund twice: `refund.created` (the incremental amount) and `order.refunded`
  // (the order's cumulative refunded total). They carry different event ids, so applying both
  // clawed the commission back twice. `order.refunded` is the single source of truth.
  if (type === "refund.created") {
    return { kind: "noop", provider: "polar", reason: "refund_created_superseded_by_order_refunded" };
  }
  if (type === "order.refunded") {
    const currency = typeof data.currency === "string" && data.currency ? data.currency.toUpperCase() : "USD";
    const refundedMinor = toSafeMinorInt(
      normalizeProcessorMinorToIsoMinor(
        Math.abs(toSafeMinorInt(data.refunded_amount ?? data.amount)),
        currency,
        "polar",
      ),
    );
    const totalMinor = toSafeMinorInt(
      normalizeProcessorMinorToIsoMinor(
        Math.abs(toSafeMinorInt(data.total_amount ?? data.net_amount)),
        currency,
        "polar",
      ),
    );
    const targetOrderId = String(data.order_id ?? data.id ?? eventId);
    // An order's `refunded_amount` leaves tax out; the tax given back is in `refunded_tax_amount`.
    const isNetOfTax = typeof data.refunded_amount === "number" && data.tax_amount != null;
    const comparableTotalMinor = isNetOfTax
      ? Math.max(0, totalMinor - toSafeMinorInt(normalizeProcessorMinorToIsoMinor(toSafeMinorInt(data.tax_amount), currency, "polar")))
      : totalMinor;
    return {
      kind: "refund_or_dispute",
      provider: "polar",
      envMode,
      externalEventId: `${eventId}_${refundedMinor}`,
      externalOrderId: targetOrderId,
      refundAmountMinor: refundedMinor,
      refundCurrency: currency,
      isCumulativeRefund: typeof data.refunded_amount === "number",
      isNetOfTax,
      fullRefund: data.status === "refunded" || (comparableTotalMinor > 0 && refundedMinor >= comparableTotalMinor),
      reason: `polar_${type}`,
      timestampMs,
    };
  }

  if (type === "dispute.created" || type === "dispute.updated") {
    const status = String(data.status ?? "").toLowerCase();
    // `early_warning` and `prevented` are alerts that never became a dispute; a refund made to prevent one
    // arrives as `order.refunded`.
    if (!data.order_id || !["needs_response", "under_review", "lost", "won"].includes(status)) {
      return { kind: "noop", provider: "polar", reason: `dispute_${status || "unknown"}` };
    }
    const disputeEventId = `polar_dispute_${String(data.id ?? data.order_id)}`;
    const base = { provider: "polar" as const, envMode: envMode as "live" | "test", externalOrderId: String(data.order_id), timestampMs };
    if (status === "won") {
      return { ...base, kind: "dispute_won", externalEventId: `${disputeEventId}:won`, reason: "polar_dispute_won" };
    }
    const currency = typeof data.currency === "string" && data.currency ? data.currency.toUpperCase() : "USD";
    return {
      ...base,
      kind: "refund_or_dispute",
      externalEventId: disputeEventId,
      refundAmountMinor: toSafeMinorInt(normalizeProcessorMinorToIsoMinor(Math.abs(toSafeMinorInt(data.amount)), currency, "polar")),
      refundCurrency: currency,
      // Like refunds, the amount is stated apart from its tax.
      isNetOfTax: data.tax_amount != null,
      isDispute: true,
      fullRefund: false,
      reason: "polar_dispute",
    };
  }

  if (type === "subscription.past_due") {
    return {
      kind: "payment_failed",
      provider: "polar",
      envMode,
      externalEventId: `${eventId}_${timestampMs}`,
      customerExternalId,
      buyerEmail,
      timestampMs,
    };
  }

  if (type === "subscription.canceled" || type === "subscription.revoked") {
    return {
      kind: "subscription_canceled",
      provider: "polar",
      envMode,
      // Dated, so cancelling again after resuming counts.
      externalEventId: `${eventId}_${timestampMs}`,
      customerExternalId,
      buyerEmail,
      isAutoRenewDisabledOnly: type === "subscription.canceled",
      timestampMs,
    };
  }

  return { kind: "noop", provider: "polar", reason: `unhandled:${type}` };
}

/**
 * Bi-directional Polar.sh Discount Code sync client (`POST /v1/discounts`, `DELETE /v1/discounts/{id}`).
 */
export class PolarDiscountSyncClient {
  private readonly apiBase: string;

  constructor(
    private readonly polarAccessToken: string,
    sandbox = false,
    apiBase?: string,
  ) {
    const fallback = sandbox ? "https://sandbox-api.polar.sh" : "https://api.polar.sh";
    const cleaned = (apiBase ?? fallback).replace(/\/$/, "");
    const u = new URL(cleaned);
    const h = u.hostname.toLowerCase();
    const isLocal = h === "localhost" || h === "127.0.0.1" || h.endsWith(".local") || h.endsWith(".test");
    if (!isLocal && (u.protocol !== "https:" || (h !== "api.polar.sh" && h !== "sandbox-api.polar.sh"))) {
      throw new Error("polarApiBase must be https://api.polar.sh or https://sandbox-api.polar.sh");
    }
    this.apiBase = cleaned;
  }

  async createDiscountCode(input: {
    name: string;
    code: string;
    basisPoints?: number;
    amountMinor?: number;
    currency?: string;
    duration?: "once" | "forever" | "repeating";
    durationInMonths?: number;
    maxRedemptions?: number | null;
    organizationId?: string;
  }): Promise<{ discountId: string; code: string }> {
    const normCode = normalizeCouponCode(input.code);
    const body: Record<string, unknown> = {
      name: input.name,
      code: normCode,
      duration: input.duration ?? "once",
      ...(input.duration === "repeating" && input.durationInMonths ? { duration_in_months: input.durationInMonths } : {}),
      ...(input.maxRedemptions != null ? { max_redemptions: input.maxRedemptions } : {}),
      ...(input.organizationId ? { organization_id: input.organizationId } : {}),
    };
    if (input.basisPoints != null) {
      body.type = "percentage";
      body.basis_points = input.basisPoints;
    } else {
      body.type = "fixed";
      body.amount = input.amountMinor ?? 0;
      body.currency = (input.currency ?? "USD").toLowerCase();
    }
    const res = await fetch(`${this.apiBase}/v1/discounts/`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${this.polarAccessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`Polar createDiscountCode failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { id: string; code?: string };
    return { discountId: json.id, code: normalizeCouponCode(json.code ?? normCode) };
  }

  async deleteDiscountCode(discountId: string): Promise<void> {
    const res = await fetch(`${this.apiBase}/v1/discounts/${encodeURIComponent(discountId)}`, {
      method: "DELETE",
      redirect: "manual",
      headers: { Authorization: `Bearer ${this.polarAccessToken}` },
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(`Polar deleteDiscountCode failed (${res.status})`);
    }
  }
}

/** Checkout custom-data keys shared by every connector (click id, promo code, referral handle). */
export { CLICK_ID_KEYS as CHECKOUT_CLICK_ID_KEYS, COUPON_KEYS as CHECKOUT_COUPON_KEYS, HANDLE_KEYS as CHECKOUT_HANDLE_KEYS };
