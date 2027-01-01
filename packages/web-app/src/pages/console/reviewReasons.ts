// Shared by the order drawer, the orders table and the partner drawer.
/** Plain-language name of a review reason (fraud rule or review setting); unknown codes read as words. */
export function reviewReasonLabel(code: string, t: (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string): string {
  const labels: Record<string, string> = {
    manual_review: t("reviewReasons.manual_review", undefined, "Waiting for your approval (program setting)"),
    customer_under_review: t("reviewReasons.customer_under_review", undefined, "The customer's earlier order is in review"),
    banned_in_another_program: t("reviewReasons.banned_in_another_program", undefined, "You banned this partner in another of your programs"),
    self_referral_email: t("reviewReasons.self_referral_email", undefined, "Buyer's email matches the partner's"),
    self_referral_company_domain: t("reviewReasons.self_referral_company_domain", undefined, "Buyer's company email domain matches the partner's"),
    self_referral_customer_id: t("reviewReasons.self_referral_customer_id", undefined, "Buyer's account is the partner's own"),
    self_referral_ip_subnet: t("reviewReasons.self_referral_ip_subnet", undefined, "Same home or office network as the partner"),
    coupon_scraper_referrer: t("reviewReasons.coupon_scraper_referrer", undefined, "Promo code came from a coupon site or extension"),
    coupon_velocity_leak_spike: t("reviewReasons.coupon_velocity_leak_spike", undefined, "Sudden spike in uses of the promo code (possible leak)"),
    click_to_conversion_too_fast: t("reviewReasons.click_to_conversion_too_fast", undefined, "Bought within seconds of the click (possible cookie stuffing)"),
    paid_search_brand_bidding: t("reviewReasons.paid_search_brand_bidding", undefined, "Partner bid on your brand in search ads"),
    paid_social_ad_click: t("reviewReasons.paid_social_ad_click", undefined, "Came from a paid social ad, which your terms forbid"),
    shared_payout_destination: t("reviewReasons.shared_payout_destination", undefined, "Payout account shared with another partner"),
  };
  return labels[code] ?? code.replace(/_/g, " ");
}
