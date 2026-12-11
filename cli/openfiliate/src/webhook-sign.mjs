/**
 * Builds and signs webhook deliveries exactly the way the OpenFiliate engine does
 * (packages/core/src/crypto.ts `signWebhookHeader` / `signStandardWebhookHeaders`):
 *
 *   OpenFiliate-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
 *
 * plus, for endpoints set to the Standard Webhooks format:
 *
 *   webhook-id, webhook-timestamp, webhook-signature: v1,<base64 HMAC-SHA256(key, "<id>.<t>.<body>")>
 *   (key = base64-decoded part after `whsec_` when it decodes to >= 16 bytes, else the UTF-8 secret)
 */
import crypto from "node:crypto";

export const WEBHOOK_API_VERSION = "2026-12-01";

/** Event types the engine emits (packages/core/src/webhook-events.ts), plus the test ping. */
export const WEBHOOK_EVENTS = [
  "webhook.test",
  "affiliate.applied",
  "affiliate.approved",
  "affiliate.rejected",
  "affiliate.paused",
  "affiliate.resumed",
  "affiliate.banned",
  "affiliate.left",
  "affiliate.tier_changed",
  "affiliate.tier_upgraded",
  "customer.attributed",
  "coupon.redeemed",
  "coupon.rotated",
  "conversion.created",
  "conversion.flagged",
  "conversion.approved",
  "conversion.rejected",
  "conversion.refunded",
  "conversion.reinstated",
  "commission.matured",
  "commission.clawed_back",
  "commission.manual_granted",
  "payout.withdrawal_requested",
  "payout.item_settled",
  "payout.item_failed",
  "payout.completed",
  "deal.registered",
  "deal.approved",
  "deal.rejected",
  "creator.deliverable_approved",
  "creator.deliverable_rejected",
  "creator.deliverable_revision_requested",
];

export function signatureHeader(rawBody, secret, timestampSec) {
  const digest = crypto.createHmac("sha256", secret).update(`${timestampSec}.${rawBody}`).digest("hex");
  return `t=${timestampSec},v1=${digest}`;
}

export function standardWebhookKey(secret) {
  const trimmed = String(secret).trim();
  if (trimmed.startsWith("whsec_")) {
    const raw = trimmed.slice(6);
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(raw)) {
      const normalized = raw.replace(/-/g, "+").replace(/_/g, "/");
      if (normalized.length % 4 !== 1) {
        const bytes = Buffer.from(normalized, "base64");
        if (bytes.length >= 16) return bytes;
      }
    }
  }
  return Buffer.from(trimmed, "utf8");
}

export function standardWebhookHeaders(webhookId, rawBody, secret, timestampSec) {
  const sig = crypto.createHmac("sha256", standardWebhookKey(secret)).update(`${webhookId}.${timestampSec}.${rawBody}`).digest("base64");
  return { "webhook-id": webhookId, "webhook-timestamp": String(timestampSec), "webhook-signature": `v1,${sig}` };
}

/** Verifies an `OpenFiliate-Signature` header (same rules as the SDK helper, 300 s tolerance). */
export function verifySignatureHeader(rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300) {
  if (!header || !secret) return false;
  let ts = Number.NaN;
  const candidates = [];
  for (const part of String(header).split(",")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t" && Number.isNaN(ts)) ts = Number(v);
    else if (k === "v1" && v) candidates.push(v);
  }
  if (!Number.isFinite(ts) || !candidates.length || Math.abs(nowSec - ts) > toleranceSec) return false;
  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex"));
  return candidates.some((c) => {
    const b = Buffer.from(c);
    return b.length === expected.length && crypto.timingSafeEqual(b, expected);
  });
}

const rid = (prefix) => `${prefix}_cli${crypto.randomBytes(6).toString("hex")}`;

/** Sample `data` for an event type. Shapes follow what the engine sends; ids are fake. */
export function sampleData(type, { programId } = {}) {
  const affiliateId = rid("aff");
  const conversionId = rid("cnv");
  const now = Date.now();
  const affiliate = {
    affiliateId,
    referralHandle: "sample-partner",
    displayName: "Sample Partner",
    email: "partner@example.com",
  };
  const conversion = {
    id: conversionId,
    program_id: programId || "prg_sample",
    affiliate_id: affiliateId,
    external_order_id: "order_sample_1001",
    customer_external_id: "cus_sample_42",
    gross_amount_minor: 4900,
    currency: "USD",
    status: "approved",
    event_kind: "initial",
    created_at: now,
  };
  switch (type) {
    case "webhook.test":
      return { message: "OpenFiliate CLI webhook test ping", endpointId: "whk_cli_local" };
    case "affiliate.approved":
      return { ...affiliate, referralUrl: "https://go.openfiliate.com/r/sample-partner", couponCode: null };
    case "conversion.created":
    case "conversion.flagged":
      return {
        conversion: type === "conversion.flagged" ? { ...conversion, status: "flagged_hold" } : conversion,
        commissions: [
          { id: rid("com"), affiliate_id: affiliateId, conversion_id: conversionId, amount_minor: 980, currency: "USD", status: "pending", commission_tier: 1 },
        ],
        riskScore: type === "conversion.flagged" ? 72 : 4,
      };
    case "conversion.approved":
    case "conversion.rejected":
    case "conversion.refunded":
    case "conversion.reinstated":
      return { conversionId, externalOrderId: "order_sample_1001", affiliateId, amountMinor: 4900, currency: "USD" };
    case "commission.matured":
      return { maturedCount: 3, totalMaturedMinor: 2940 };
    case "commission.clawed_back":
      return { conversionId, affiliateId, clawedBackMinor: 980, currency: "USD" };
    case "commission.manual_granted":
      return { affiliateId, amountMinor: 5000, currency: "USD", reason: "Launch bonus" };
    case "payout.completed":
    case "payout.item_settled":
    case "payout.item_failed":
      return { batchId: rid("pob"), payoutItemId: rid("poi"), affiliateId, amountMinor: 12500, currency: "USD" };
    case "payout.withdrawal_requested":
      return { requestId: rid("pwr"), affiliateId, amountMinor: 12500, currency: "USD" };
    case "customer.attributed":
      return { customerExternalId: "cus_sample_42", affiliateId, clickId: rid("clk"), couponCode: null };
    case "coupon.redeemed":
    case "coupon.rotated":
      return { couponId: rid("cpn"), code: "SAMPLE20", affiliateId };
    default:
      if (type.startsWith("affiliate.")) return { ...affiliate };
      if (type.startsWith("deal.")) return { dealId: rid("deal"), affiliateId, companyName: "Example Corp" };
      if (type.startsWith("creator.")) return { deliverableId: rid("dlv"), campaignId: rid("cmp"), affiliateId };
      return { sample: true };
  }
}

export function buildEnvelope(type, { orgId, programId, envMode = "test", data, now = Date.now() } = {}) {
  return {
    id: rid("evt"),
    apiVersion: WEBHOOK_API_VERSION,
    type,
    createdAt: now,
    envMode,
    orgId: orgId || "org_sample",
    programId: programId || "prg_sample",
    data: data ?? sampleData(type, { programId }),
  };
}

/**
 * Headers for one delivery of `rawBody`, the same set the engine sends.
 * @param {"openfiliate" | "standard_webhooks"} format
 */
export function deliveryHeaders({ rawBody, secret, eventId, eventType, format = "openfiliate", timestampSec = Math.floor(Date.now() / 1000) }) {
  const sig = signatureHeader(rawBody, secret, timestampSec);
  const headers = {
    "Content-Type": "application/json",
    "User-Agent": "OpenFiliate-CLI-Webhooks",
    "OpenFiliate-Signature": sig,
    "X-OpenFiliate-Signature": sig,
    "OpenFiliate-Event-Id": eventId,
    "OpenFiliate-Event-Type": eventType,
    "X-OpenFiliate-Event": eventType,
    "X-OpenFiliate-Delivery": rid("whd"),
  };
  if (format === "standard_webhooks") Object.assign(headers, standardWebhookHeaders(eventId, rawBody, secret, timestampSec));
  return headers;
}

export function generateLocalSecret() {
  return `whsec_${crypto.randomBytes(24).toString("base64")}`;
}
