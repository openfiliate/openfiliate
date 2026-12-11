/**
 * Canonical list of outbound webhook event types the engine actually emits. Docs, skills and
 * catalogs render from this list; a test checks it against the code so they cannot drift.
 */
export const WEBHOOK_EVENT_TYPES = [
  { type: "affiliate.applied", group: "partners", summary: "A partner applied to the program." },
  { type: "affiliate.approved", group: "partners", summary: "A partner application was approved." },
  { type: "affiliate.rejected", group: "partners", summary: "A partner application was rejected." },
  { type: "affiliate.paused", group: "partners", summary: "A partner was paused." },
  { type: "affiliate.resumed", group: "partners", summary: "A paused partner was reactivated." },
  { type: "affiliate.banned", group: "partners", summary: "A partner was banned for fraud." },
  { type: "affiliate.left", group: "partners", summary: "A partner left the program (or erased their data) from the partner portal." },
  { type: "affiliate.tier_changed", group: "partners", summary: "A partner moved to a different tier or group." },
  { type: "affiliate.tier_upgraded", group: "partners", summary: "A partner was promoted to a higher tier automatically." },
  { type: "customer.attributed", group: "attribution", summary: "A customer was attributed to a partner." },
  { type: "coupon.redeemed", group: "attribution", summary: "A partner promo code was redeemed." },
  { type: "coupon.rotated", group: "attribution", summary: "A leaked promo code was replaced with a new one." },
  { type: "conversion.created", group: "attribution", summary: "A sale was attributed and commission recorded." },
  { type: "conversion.flagged", group: "attribution", summary: "A sale was held for fraud review." },
  { type: "conversion.approved", group: "attribution", summary: "A held sale was approved after review." },
  { type: "conversion.rejected", group: "attribution", summary: "A held sale was rejected after review." },
  { type: "conversion.refunded", group: "attribution", summary: "A sale was refunded before its commission was paid." },
  { type: "conversion.reinstated", group: "attribution", summary: "A refunded or disputed sale was reinstated." },
  { type: "commission.matured", group: "earnings", summary: "Commissions passed the hold period and became payable." },
  { type: "commission.clawed_back", group: "earnings", summary: "An already-earned commission was reversed after a refund." },
  { type: "commission.manual_granted", group: "earnings", summary: "A manual bonus was credited to a partner." },
  { type: "payout.withdrawal_requested", group: "payouts", summary: "A partner requested a payout." },
  { type: "payout.item_settled", group: "payouts", summary: "A payment to one partner completed." },
  { type: "payout.item_failed", group: "payouts", summary: "A payment to one partner failed; the amount returned to their balance." },
  { type: "payout.completed", group: "payouts", summary: "A payout batch finished." },
  { type: "deal.registered", group: "deals", summary: "A partner registered a B2B deal." },
  { type: "deal.approved", group: "deals", summary: "A registered deal was approved." },
  { type: "deal.rejected", group: "deals", summary: "A registered deal was rejected." },
  { type: "creator.deliverable_approved", group: "campaigns", summary: "A creator's sponsored content was approved." },
  { type: "creator.deliverable_rejected", group: "campaigns", summary: "A creator's sponsored content was rejected." },
  { type: "creator.deliverable_revision_requested", group: "campaigns", summary: "Changes were requested on a creator's sponsored content." },
] as const;

export type WebhookEventType = (typeof WEBHOOK_EVENT_TYPES)[number]["type"];
