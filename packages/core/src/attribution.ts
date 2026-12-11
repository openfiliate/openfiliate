import type { CommissionBasis } from "./money.js";

export type EnvMode = "live" | "test";
export type AttributionModel = "last_touch" | "first_touch";
export type CouponVsClickPriority = "coupon_wins" | "click_wins" | "split_50_50";
export type AttributionMethod =
  | "link_click"
  | "web_coupon"
  | "mobile_coupon"
  | "apple_offer_code"
  | "manual_api"
  | "deal_registration";

export interface AffiliateSnapshot {
  id: string;
  status: "pending" | "active" | "paused" | "rejected" | "banned_fraud";
  groupId: string | null;
  parentAffiliateId: string | null;
  referralHandle: string;
  normalizedEmail: string;
  lastPortalIpSubnet: string | null;
  gdprRedacted?: boolean;
  pausedAt?: number | null;
}

export interface ClickTouchpoint {
  clickId: string;
  affiliateId: string;
  clickedAt: number;
  expiresAt: number;
  sub1?: string | null;
  referrerDomain?: string | null;
}

export interface CouponTouchpoint {
  couponId: string;
  code: string;
  affiliateId: string;
  status: "active" | "paused" | "rotated_leaked" | "expired";
  expiresAt: number | null;
  maxRedemptions?: number | null;
  redeemedCount?: number;
  quotaVerifiedByCoordinator?: boolean;
  commissionOverrideBps: number | null;
  isMobile: boolean;
  isAppleOfferCode?: boolean;
}

export type CouponCandidate = CouponTouchpoint;

export interface ExistingCustomerAttribution {
  customerId: string;
  affiliateId: string;
  secondaryAffiliateId?: string | null;
  attributionMethod: AttributionMethod;
  subscriptionStatus: "lead" | "trialing" | "active" | "past_due" | "canceled" | "refunded";
  paidInvoiceCount: number;
  totalCommissionMinor: number;
  firstPaidAt: number | null;
  churnedAt?: number | null;
  clickId?: string | null;
  couponId?: string | null;
  couponCommissionOverrideBps?: number | null;
  attributionBlocked?: boolean;
}

export interface ProgramAttributionPolicy {
  attributionModel: AttributionModel;
  couponVsClickPriority: CouponVsClickPriority;
  commissionBasis: CommissionBasis;
  allowHousePromoStacking: boolean;
  nonCommissionableHousePromos?: string[];
  allowReattributionAfterChurnDays?: number | null;
  postTerminationSunsetDays?: number | null;
}

export interface AttributionResolutionInput {
  nowMs: number;
  policy: ProgramAttributionPolicy;
  existingCustomer?: ExistingCustomerAttribution | null;
  click?: ClickTouchpoint | null;
  firstClick?: ClickTouchpoint | null;
  coupon?: CouponTouchpoint | null;
  housePromoCodeUsed?: string | null;
  affiliatesById: Record<string, AffiliateSnapshot>;
  isRenewalEvent?: boolean;
}

export interface AttributionWinner {
  affiliateId: string;
  shareBps: number; // 10000 for 100%, 5000 for 50/50 split
  method: AttributionMethod;
  clickId: string | null;
  couponId: string | null;
  couponCommissionOverrideBps: number | null;
}

export type AttributionDecision =
  | {
      attributed: true;
      winners: AttributionWinner[];
      reason: string;
      preservedStickyCustomer: boolean;
    }
  | {
      attributed: false;
      winners: [];
      reason: string;
    };

function resolveCouponMethod(cpn?: CouponTouchpoint | null): AttributionMethod {
  if (cpn?.isAppleOfferCode) return "apple_offer_code";
  if (cpn?.isMobile) return "mobile_coupon";
  return "web_coupon";
}

const SYNTH_LEAD_CLICK_SENTINEL = "__of_lead_baseline__";

/**
 * Deterministic 10-Rule Attribution Conflict & Priority Resolver (Doc 03 Section 5).
 */
export function resolveAttribution(input: AttributionResolutionInput): AttributionDecision {
  const { nowMs, policy, existingCustomer, click, coupon, housePromoCodeUsed, affiliatesById, isRenewalEvent } = input;

  // Rule 6: Non-commissionable house promo code guardrail (enforced even when stacked alongside an affiliate coupon!)
  if (housePromoCodeUsed) {
    const normalizedHouse = housePromoCodeUsed.trim().toUpperCase();
    const blockedSet = new Set((policy.nonCommissionableHousePromos ?? []).map((c) => c.trim().toUpperCase()));
    if (!policy.allowHousePromoStacking || blockedSet.has(normalizedHouse)) {
      return {
        attributed: false,
        winners: [],
        reason: `house_promo_excluded:${normalizedHouse}`,
      };
    }
  }

  const isValidClickCandidate = (c?: ClickTouchpoint | null): c is ClickTouchpoint =>
    Boolean(c && c.expiresAt >= nowMs && affiliatesById[c.affiliateId]?.status === "active");

  const isCouponWithinCap = (cpn: CouponTouchpoint): boolean =>
    cpn.quotaVerifiedByCoordinator === true ||
    cpn.maxRedemptions == null ||
    (cpn.redeemedCount ?? 0) < cpn.maxRedemptions;

  // Evaluate candidate coupon validity
  const validCoupon =
    coupon &&
    coupon.status === "active" &&
    (coupon.expiresAt == null || coupon.expiresAt >= nowMs) &&
    isCouponWithinCap(coupon) &&
    affiliatesById[coupon.affiliateId]?.status === "active"
      ? coupon
      : null;

  let leadBaselineClick: ClickTouchpoint | null = null;
  let evaluatingUnpaidLead = false;

  // Rule 4 & 5: Sticky Existing Customer Retention (distinguishing unpaid pre-conversion leads from locked customers)
  if (existingCustomer) {
    if (existingCustomer.attributionBlocked) {
      return {
        attributed: false,
        winners: [],
        reason: "customer_attribution_rejected_fraud",
      };
    }

    const stickyAff = affiliatesById[existingCustomer.affiliateId];
    const allowReattrib =
      !isRenewalEvent &&
      policy.allowReattributionAfterChurnDays != null &&
      existingCustomer.subscriptionStatus === "canceled" &&
      existingCustomer.churnedAt != null &&
      nowMs - existingCustomer.churnedAt >= policy.allowReattributionAfterChurnDays * 86_400_000;

    const isRedactedOrBlocked = (aff?: AffiliateSnapshot | null): boolean => {
      if (
        !aff ||
        aff.status === "banned_fraud" ||
        aff.status === "rejected" ||
        aff.status === "pending" ||
        Boolean(aff.gdprRedacted) ||
        aff.normalizedEmail.endsWith("@redacted.invalid")
      ) {
        return true;
      }
      if (aff.status === "paused") {
        if (
          policy.postTerminationSunsetDays != null &&
          policy.postTerminationSunsetDays > 0 &&
          aff.pausedAt != null &&
          nowMs - aff.pausedAt <= policy.postTerminationSunsetDays * 86_400_000
        ) {
          return false;
        }
        return true;
      }
      return false;
    };

    const isUnpaidLead =
      existingCustomer.paidInvoiceCount === 0 &&
      existingCustomer.subscriptionStatus === "lead" &&
      existingCustomer.attributionMethod !== "manual_api" &&
      existingCustomer.attributionMethod !== "deal_registration";

    const hasCompetingValidClick =
      (isValidClickCandidate(click) && click.affiliateId !== existingCustomer.affiliateId) ||
      (policy.attributionModel === "first_touch" &&
        isValidClickCandidate(input.firstClick) &&
        input.firstClick.affiliateId !== existingCustomer.affiliateId);

    const hasCompetingValidCoupon = Boolean(
      validCoupon &&
        validCoupon.affiliateId !== existingCustomer.affiliateId &&
        validCoupon.affiliateId !== existingCustomer.secondaryAffiliateId,
    );

    const shouldReevaluateUnpaidLead =
      !allowReattrib && isUnpaidLead && (hasCompetingValidClick || hasCompetingValidCoupon);

    if (shouldReevaluateUnpaidLead) {
      evaluatingUnpaidLead = true;
      if (affiliatesById[existingCustomer.affiliateId]?.status === "active") {
        leadBaselineClick = {
          clickId: existingCustomer.clickId ?? SYNTH_LEAD_CLICK_SENTINEL,
          affiliateId: existingCustomer.affiliateId,
          clickedAt: 0,
          expiresAt: nowMs + 1,
        };
      }
    } else if (!allowReattrib) {
      const secondaryAff = existingCustomer.secondaryAffiliateId
        ? affiliatesById[existingCustomer.secondaryAffiliateId]
        : null;
      const primaryInvalid = isRedactedOrBlocked(stickyAff);
      const secondaryValid = Boolean(existingCustomer.secondaryAffiliateId && !isRedactedOrBlocked(secondaryAff));

      if (primaryInvalid && !secondaryValid) {
        return {
          attributed: false,
          winners: [],
          reason: "sticky_affiliate_banned_or_inactive",
        };
      }
      const sameClick =
        click && click.affiliateId === existingCustomer.affiliateId && click.expiresAt >= nowMs ? click : null;
      const sameCoupon =
        coupon &&
        (coupon.affiliateId === existingCustomer.affiliateId ||
          coupon.affiliateId === existingCustomer.secondaryAffiliateId) &&
        coupon.status === "active" &&
        (coupon.expiresAt == null || coupon.expiresAt >= nowMs) &&
        isCouponWithinCap(coupon)
          ? coupon
          : null;

      if (!primaryInvalid && secondaryValid && existingCustomer.secondaryAffiliateId) {
        return {
          attributed: true,
          preservedStickyCustomer: true,
          reason: "sticky_customer_split_50_50",
          winners: [
            {
              affiliateId: existingCustomer.affiliateId,
              shareBps: 5_000,
              method: existingCustomer.attributionMethod,
              clickId: existingCustomer.clickId ?? sameClick?.clickId ?? null,
              couponId: null,
              couponCommissionOverrideBps: null,
            },
            {
              affiliateId: existingCustomer.secondaryAffiliateId,
              shareBps: 5_000,
              method: resolveCouponMethod(validCoupon ?? sameCoupon),
              clickId: null,
              couponId: existingCustomer.couponId ?? sameCoupon?.couponId ?? null,
              couponCommissionOverrideBps:
                existingCustomer.couponCommissionOverrideBps ?? sameCoupon?.commissionOverrideBps ?? null,
            },
          ],
        };
      }

      const survivingAffId = !primaryInvalid
        ? existingCustomer.affiliateId
        : existingCustomer.secondaryAffiliateId!;
      const wasSplit5050 = Boolean(existingCustomer.secondaryAffiliateId);
      const survivingIsSecondary =
        wasSplit5050 && primaryInvalid && survivingAffId === existingCustomer.secondaryAffiliateId;
      const survivingShareBps = wasSplit5050 ? 5_000 : 10_000;
      const survivingCouponId = !wasSplit5050
        ? (existingCustomer.couponId ?? sameCoupon?.couponId ?? null)
        : survivingIsSecondary
          ? (existingCustomer.couponId ?? sameCoupon?.couponId ?? null)
          : null;
      const survivingCouponOverride = !wasSplit5050
        ? (existingCustomer.couponCommissionOverrideBps ?? sameCoupon?.commissionOverrideBps ?? null)
        : survivingIsSecondary
          ? (existingCustomer.couponCommissionOverrideBps ?? sameCoupon?.commissionOverrideBps ?? null)
          : null;

      return {
        attributed: true,
        preservedStickyCustomer: true,
        reason: "sticky_customer_attribution",
        winners: [
          {
            affiliateId: survivingAffId,
            shareBps: survivingShareBps,
            method: survivingIsSecondary ? resolveCouponMethod(validCoupon ?? sameCoupon) : existingCustomer.attributionMethod,
            clickId: survivingIsSecondary ? null : (existingCustomer.clickId ?? sameClick?.clickId ?? null),
            couponId: survivingCouponId,
            couponCommissionOverrideBps: survivingCouponOverride,
          },
        ],
      };
    }
  }

  // Evaluate candidate click validity (honoring first_touch vs last_touch model, including unpaid lead baseline)
  const effectiveClick = isValidClickCandidate(click) ? click : leadBaselineClick;
  const effectiveFirstClick =
    leadBaselineClick ?? (isValidClickCandidate(input.firstClick) ? input.firstClick : null);

  const selectedClick =
    policy.attributionModel === "first_touch"
      ? (effectiveFirstClick ?? effectiveClick)
      : effectiveClick;
  const validClick = selectedClick;
  const normalizeClickId = (cid: string | null | undefined): string | null =>
    !cid || cid === SYNTH_LEAD_CLICK_SENTINEL ? null : cid;
  const resolvePreservedFlag = (winners: AttributionWinner[]): boolean =>
    Boolean(
      evaluatingUnpaidLead &&
        existingCustomer &&
        winners.length === 1 &&
        winners[0]!.affiliateId === existingCustomer.affiliateId &&
        !existingCustomer.secondaryAffiliateId,
    );

  const couponMethod: AttributionMethod = resolveCouponMethod(validCoupon);

  // Rule 2: Both valid click AND valid coupon present -> evaluate conflict policy
  if (validClick && validCoupon) {
    if (validClick.affiliateId === validCoupon.affiliateId) {
      const winners: AttributionWinner[] = [
        {
          affiliateId: validCoupon.affiliateId,
          shareBps: 10_000,
          method: couponMethod,
          clickId: normalizeClickId(validClick.clickId),
          couponId: validCoupon.couponId,
          couponCommissionOverrideBps: validCoupon.commissionOverrideBps,
        },
      ];
      return {
        attributed: true,
        preservedStickyCustomer: false,
        reason: "same_affiliate_click_and_coupon",
        winners,
      };
    }

    if (policy.couponVsClickPriority === "coupon_wins") {
      return {
        attributed: true,
        preservedStickyCustomer: false,
        reason: "conflict_coupon_overrides_click",
        winners: [
          {
            affiliateId: validCoupon.affiliateId,
            shareBps: 10_000,
            method: couponMethod,
            clickId: null,
            couponId: validCoupon.couponId,
            couponCommissionOverrideBps: validCoupon.commissionOverrideBps,
          },
        ],
      };
    }

    if (policy.couponVsClickPriority === "click_wins") {
      const winners: AttributionWinner[] = [
        {
          affiliateId: validClick.affiliateId,
          shareBps: 10_000,
          method: "link_click",
          clickId: normalizeClickId(validClick.clickId),
          couponId: null,
          couponCommissionOverrideBps: null,
        },
      ];
      return {
        attributed: true,
        preservedStickyCustomer: resolvePreservedFlag(winners),
        reason: "conflict_click_overrides_coupon",
        winners,
      };
    }

    // split_50_50
    return {
      attributed: true,
      preservedStickyCustomer: false,
      reason: "conflict_split_50_50",
      winners: [
        {
          affiliateId: validClick.affiliateId,
          shareBps: 5_000,
          method: "link_click",
          clickId: normalizeClickId(validClick.clickId),
          couponId: null,
          couponCommissionOverrideBps: null,
        },
        {
          affiliateId: validCoupon.affiliateId,
          shareBps: 5_000,
          method: couponMethod,
          clickId: null,
          couponId: validCoupon.couponId,
          couponCommissionOverrideBps: validCoupon.commissionOverrideBps,
        },
      ],
    };
  }

  // Rule 3: Coupon only (even if click expired!)
  if (validCoupon) {
    return {
      attributed: true,
      preservedStickyCustomer: false,
      reason: "coupon_attribution",
      winners: [
        {
          affiliateId: validCoupon.affiliateId,
          shareBps: 10_000,
          method: couponMethod,
          clickId: null,
          couponId: validCoupon.couponId,
          couponCommissionOverrideBps: validCoupon.commissionOverrideBps,
        },
      ],
    };
  }

  // Rule 1: Click only
  if (validClick) {
    const winners: AttributionWinner[] = [
      {
        affiliateId: validClick.affiliateId,
        shareBps: 10_000,
        method: "link_click",
        clickId: normalizeClickId(validClick.clickId),
        couponId: null,
        couponCommissionOverrideBps: null,
      },
    ];
    return {
      attributed: true,
      preservedStickyCustomer: resolvePreservedFlag(winners),
      reason: "click_attribution",
      winners,
    };
  }

  return {
    attributed: false,
    winners: [],
    reason: "no_valid_attribution_touchpoint",
  };
}
