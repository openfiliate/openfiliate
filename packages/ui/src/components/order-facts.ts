type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** Why a partner was credited for an order, from `attribution_method`; null when it isn't known. */
export function creditReasonText(t: Translate, method: string | null | undefined): string | null {
  switch (method) {
    case "link_click":
      return t("orderFacts.byLink", undefined, "The customer came through the partner's link");
    // Nobody clicked: the order itself named the partner.
    case "partner_name":
      return t("orderFacts.byName", undefined, "The order was sent with this partner's name");
    case "web_coupon":
    case "mobile_coupon":
      return t("orderFacts.byCode", undefined, "The customer used the partner's promo code");
    case "apple_offer_code":
      return t("orderFacts.byOfferCode", undefined, "The customer used the partner's App Store offer code");
    case "deal_registration":
      return t("orderFacts.byDeal", undefined, "The partner registered this customer as a deal");
    case "manual_api":
      return t("orderFacts.byHand", undefined, "Assigned by your team or through the API");
    default:
      return null;
  }
}

/** One line under a commission: when it becomes available, or why it was taken back or reduced. */
export function commissionFactText(
  t: Translate,
  c: { status: string; amount_minor: number; original_amount_minor?: number | null; matures_at?: number | null; reversal_code?: string | null; reversal_note?: string | null },
  fmt: { date: (ms: number) => string; money: (minor: number) => string },
): string | null {
  const gone = c.status === "voided" || c.status === "clawed_back";
  const before = c.original_amount_minor ?? c.amount_minor;
  if (!gone && c.amount_minor >= before) {
    return c.status === "pending" && c.matures_at ? t("orderFacts.availableOn", { date: fmt.date(c.matures_at) }, "Available on {{date}}") : null;
  }
  const why =
    c.reversal_code === "refund"
      ? t("orderFacts.revRefund", undefined, "order refunded")
      : c.reversal_code === "chargeback"
        ? t("orderFacts.revChargeback", undefined, "customer disputed the payment")
        : c.reversal_code === "rejected"
          ? t("orderFacts.revRejected", undefined, "not approved")
          : c.reversal_code === "partner_removed"
            ? t("orderFacts.revRemoved", undefined, "partner banned")
            : c.reversal_code === "bonus_lost"
              ? t("orderFacts.revBonus", undefined, "bonus target no longer reached")
              : c.reversal_code === "reassigned"
                ? t("orderFacts.revReassigned", undefined, "order given to another partner")
                : null;
  const was = t("orderFacts.was", { amount: fmt.money(before) }, "Was {{amount}}");
  return [why ? `${was} · ${why}` : was, c.reversal_note].filter(Boolean).join(" · ");
}
