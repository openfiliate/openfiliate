import { normalizeCouponCode } from "@openfiliate/core";
import type { NormalizedBillingEvent } from "./types.js";

/**
 * Normalized event a merchant (or a tiny relay) posts to a "Custom / other provider" connector.
 * Field names follow what affiliate-platform developers already know (Dub `customerExternalId` /
 * `invoiceId`, Tolt/FirstPromoter integer minor-unit amounts), with short canonical names:
 *
 * { "type": "sale" | "renewal" | "refund" | "chargeback" | "chargeback_won" | "cancel" | "payment_failed",
 *   "id": "evt_1001",              // optional; the `webhook-id` header is used when absent
 *   "orderId": "order_1001",       // sale/renewal: this order; refund, chargeback: the ORIGINAL sale's order id
 *   "customerId": "cus_42",        // your customer id (stable across renewals)
 *   "amountMinor": 4900,           // integer minor units (cents); refund: amount refunded
 *   "taxMinor": 0, "currency": "USD",
 *   "clickId": "clk_…", "couponCode": "MAYA20", "referralHandle": "maya",
 *   "email": "buyer@example.com", "productId": "pro_monthly",
 *   "fullRefund": true, "occurredAt": "2026-12-08T10:00:00Z" | 1765188000000,
 *   "test": false, "dryRun": false }
 */
export type CustomWebhookParseResult =
  | { ok: true; event: NormalizedBillingEvent; dryRun: boolean }
  | { ok: false; field: string; message: string };

const str = (v: unknown, max = 200): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) v = String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max ? t : null;
};

export function parseCustomWebhook(
  payload: Record<string, unknown>,
  opts: { webhookId: string; nowMs?: number },
): CustomWebhookParseResult {
  const nowMs = opts.nowMs ?? Date.now();
  const type = (str(payload.type, 32) ?? str(payload.eventType, 32) ?? "").toLowerCase();
  const eventId = str(payload.id) ?? str(opts.webhookId);
  if (!eventId) return { ok: false, field: "id", message: "id (or the webhook-id header) is required" };
  const envMode = payload.test === true || payload.livemode === false ? "test" : "live";
  const dryRun = payload.dryRun === true;

  let timestampMs = nowMs;
  const occ = payload.occurredAt ?? payload.occurred_at;
  if (typeof occ === "number" && Number.isFinite(occ) && occ > 0) {
    timestampMs = occ < 1e12 ? Math.round(occ * 1000) : Math.round(occ);
  } else if (typeof occ === "string" && occ.trim()) {
    const parsed = Date.parse(occ);
    if (!Number.isFinite(parsed)) return { ok: false, field: "occurredAt", message: "occurredAt must be ISO-8601 or epoch" };
    timestampMs = parsed;
  }
  // Never let a sender back-date or future-date events beyond what attribution windows tolerate.
  if (timestampMs > nowMs + 300_000) timestampMs = nowMs;

  const orderId = str(payload.orderId) ?? str(payload.invoiceId) ?? str(payload.order_id);
  const customerId = str(payload.customerId) ?? str(payload.customerExternalId) ?? str(payload.customer_id);
  const email = str(payload.email, 320) ?? str(payload.customerEmail, 320);
  const rawAmount = payload.amountMinor ?? payload.amount;
  const amountMinor = typeof rawAmount === "number" ? rawAmount : NaN;
  const taxMinor = typeof payload.taxMinor === "number" ? payload.taxMinor : 0;
  const currency = (str(payload.currency, 3) ?? "").toUpperCase();
  const clickId = str(payload.clickId, 64)?.replace(/^of_(?=clk_)/, "") ?? null;
  const rawCode = str(payload.couponCode, 64) ?? str(payload.promoCode, 64) ?? str(payload.discountCode, 64);
  const couponCode = rawCode ? normalizeCouponCode(rawCode) || null : null;
  const referralHandle = str(payload.referralHandle, 64) ?? str(payload.ref, 64);

  const needAmount = () => {
    if (!Number.isInteger(amountMinor) || amountMinor < 0) {
      return { ok: false as const, field: "amountMinor", message: "amountMinor must be a non-negative integer in minor units (e.g. cents)" };
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      return { ok: false as const, field: "currency", message: "currency must be a 3-letter ISO 4217 code" };
    }
    if (!Number.isInteger(taxMinor) || taxMinor < 0 || taxMinor > amountMinor) {
      return { ok: false as const, field: "taxMinor", message: "taxMinor must be an integer between 0 and amountMinor" };
    }
    return null;
  };

  if (type === "sale" || type === "renewal" || type === "purchase" || type === "order") {
    if (!orderId) return { ok: false, field: "orderId", message: "orderId is required" };
    if (!customerId && !email) return { ok: false, field: "customerId", message: "customerId (or email) is required" };
    const bad = needAmount();
    if (bad) return bad;
    return {
      ok: true,
      dryRun,
      event: {
        kind: "payment_succeeded",
        provider: "custom",
        envMode,
        externalEventId: `custom:${eventId}`,
        externalOrderId: orderId,
        channel: "web",
        eventKind: type === "renewal" ? "renewal" : "initial",
        customerExternalId: customerId ?? email!,
        buyerEmail: email,
        clickId,
        couponCode,
        candidateCouponCodes: couponCode ? [couponCode] : [],
        referralHandle,
        skuCode: str(payload.productId) ?? null,
        currency,
        grossAmountMinor: amountMinor,
        taxAmountMinor: taxMinor,
        storeFeeAmountMinor: 0,
        timestampMs,
      },
    };
  }
  if (type === "refund" || type === "chargeback") {
    if (!orderId) return { ok: false, field: "orderId", message: "orderId of the original sale is required" };
    const fullRefund = payload.fullRefund === true;
    if (!fullRefund) {
      const bad = needAmount();
      if (bad) return bad;
    }
    return {
      ok: true,
      dryRun,
      event: {
        kind: "refund_or_dispute",
        provider: "custom",
        envMode,
        externalEventId: `custom:${eventId}`,
        externalOrderId: orderId,
        refundAmountMinor: Number.isInteger(amountMinor) && amountMinor > 0 ? amountMinor : 0,
        ...(currency ? { refundCurrency: currency } : {}),
        isNetOfTax: false,
        isDispute: type === "chargeback",
        fullRefund,
        reason: str(payload.reason) ?? (type === "chargeback" ? "chargeback" : "refund"),
        timestampMs,
      },
    };
  }
  if (type === "chargeback_won") {
    if (!orderId) return { ok: false, field: "orderId", message: "orderId of the original sale is required" };
    return {
      ok: true,
      dryRun,
      event: {
        kind: "dispute_won",
        provider: "custom",
        envMode,
        externalEventId: `custom:${eventId}`,
        externalOrderId: orderId,
        reason: "chargeback_won",
        timestampMs,
      },
    };
  }
  if (type === "cancel" || type === "cancellation" || type === "payment_failed") {
    if (!customerId && !email) return { ok: false, field: "customerId", message: "customerId (or email) is required" };
    return {
      ok: true,
      dryRun,
      event: {
        kind: type === "payment_failed" ? "payment_failed" : "subscription_canceled",
        provider: "custom",
        envMode,
        externalEventId: `custom:${eventId}`,
        customerExternalId: customerId,
        buyerEmail: email,
        timestampMs,
      },
    };
  }
  return { ok: false, field: "type", message: "type must be one of: sale, renewal, refund, chargeback, chargeback_won, cancel, payment_failed" };
}
