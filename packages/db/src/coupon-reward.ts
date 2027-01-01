import type { CouponRow } from "./types.js";

type RewardColumns = Pick<CouponRow, "buyer_discount_label" | "mobile_offering_key" | "stripe_promotion_code_id" | "apple_offer_identifier" | "google_play_offer_id">;

/** What the code coordinator keeps next to a code's limits: the discount and the in-app offers. */
export function couponRewardPayload(coupon: RewardColumns) {
  return {
    discountLabel: coupon.buyer_discount_label,
    mobileOfferingKey: coupon.mobile_offering_key,
    stripePromotionCodeId: coupon.stripe_promotion_code_id,
    appleOfferIdentifier: coupon.apple_offer_identifier,
    googlePlayOfferId: coupon.google_play_offer_id,
  };
}
