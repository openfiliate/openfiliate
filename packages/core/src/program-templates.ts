/**
 * Starting points for a new program (`GET /v1/program-templates`, `POST /v1/programs { templateId }`).
 * A template only pre-fills settings; every value can be changed in the create form or sent explicitly
 * in the request (a field in the request always wins over the template). Amounts are in major units
 * of the program's currency and converted when the program is created.
 *
 * Copy may contain `{{brand}}`, replaced by the program name when the program is created.
 */
import { majorToMinorUnits } from "./money.js";
import { commissionMonthsToDays } from "./partner-terms.js";

export type ProgramTemplateId =
  | "saas_recurring"
  | "saas_one_time"
  | "ecommerce_per_order"
  | "creator_coupon"
  | "b2b_bounty"
  | "two_sided_referral";

export type TemplatePayoutSchedule = "manual" | "weekly" | "monthly_1st" | "instant_on_request";

export interface ProgramTemplate {
  id: ProgramTemplateId;
  name: string;
  description: string;
  bestFor: string;
  commission: {
    calcType: "percentage" | "flat";
    /** Percentage rules: basis points (2000 = 20%). */
    rateBps?: number;
    /** Flat rules: amount per sale in major units of the program currency (500 = $500.00). */
    flatAmountMajor?: number;
    recurrenceMode: "one_time" | "recurring_capped" | "recurring_lifetime";
    /** `recurring_capped`: calendar months from the customer's first payment, whatever the billing period. */
    months?: number;
    /** `recurring_capped`: a number of payments instead. */
    maxRecurringPayments?: number;
  };
  cookieWindowDays: number;
  holdWindowDays: number;
  /** Minimum payout in major units of the program currency. */
  minPayoutMajor: number;
  payoutScheduleFrequency: TemplatePayoutSchedule;
  autoApproveAffiliates: boolean;
  attributionModel: "last_touch" | "first_touch";
  couponVsClickPriority: "coupon_wins" | "click_wins" | "split_50_50";
  commissionBasis: "net_proceeds" | "net_excl_tax" | "gross";
  coupons: {
    /** Each approved partner gets their own promo code. */
    autoIssueCouponOnApprove: boolean;
    /** Code pattern, `{HANDLE}` = partner handle. */
    autoCouponTemplate: string;
    /** Referred customers see a welcome discount (two-sided offer). */
    doubleSidedEnabled: boolean;
    buyerDiscountPercent: number;
    buyerDiscountLabel: string;
  };
  /** Draft for the partner recruiting page (saved unpublished, so it can be reviewed first). */
  onboarding: { heroTitle: string; heroIntro: string; features: string[] };
}

export const PROGRAM_TEMPLATES: readonly ProgramTemplate[] = [
  {
    id: "saas_recurring",
    name: "SaaS: 20% recurring for 12 months",
    description: "20% of every subscription payment for the customer's first 12 months, 60-day cookie, 30-day hold, paid monthly.",
    bestFor: "Subscription software with monthly or yearly plans",
    commission: { calcType: "percentage", rateBps: 2000, recurrenceMode: "recurring_capped", months: 12 },
    cookieWindowDays: 60,
    holdWindowDays: 30,
    minPayoutMajor: 50,
    payoutScheduleFrequency: "monthly_1st",
    autoApproveAffiliates: true,
    attributionModel: "last_touch",
    couponVsClickPriority: "coupon_wins",
    commissionBasis: "net_proceeds",
    coupons: { autoIssueCouponOnApprove: false, autoCouponTemplate: "{HANDLE}20", doubleSidedEnabled: false, buyerDiscountPercent: 0, buyerDiscountLabel: "" },
    onboarding: {
      heroTitle: "Earn 20% for a full year with {{brand}}",
      heroIntro: "Recommend {{brand}} and earn 20% of every payment your referrals make for their first 12 months.",
      features: ["20% recurring commission for 12 months", "60-day cookie", "Monthly payouts"],
    },
  },
  {
    id: "saas_one_time",
    name: "SaaS: 30% of the first payment",
    description: "30% of each new customer's first payment, 60-day cookie, 30-day hold to cover refunds, paid monthly.",
    bestFor: "Software with annual plans or one-off licences",
    commission: { calcType: "percentage", rateBps: 3000, recurrenceMode: "one_time" },
    cookieWindowDays: 60,
    holdWindowDays: 30,
    minPayoutMajor: 50,
    payoutScheduleFrequency: "monthly_1st",
    autoApproveAffiliates: true,
    attributionModel: "last_touch",
    couponVsClickPriority: "coupon_wins",
    commissionBasis: "net_proceeds",
    coupons: { autoIssueCouponOnApprove: false, autoCouponTemplate: "{HANDLE}", doubleSidedEnabled: false, buyerDiscountPercent: 0, buyerDiscountLabel: "" },
    onboarding: {
      heroTitle: "Earn 30% on every new {{brand}} customer",
      heroIntro: "Share {{brand}} with your audience and earn 30% of each new customer's first payment.",
      features: ["30% of the first payment", "60-day cookie", "Monthly payouts"],
    },
  },
  {
    id: "ecommerce_per_order",
    name: "E-commerce: 10% of the first order",
    description: "10% of each new customer's first order before tax, 30-day cookie, 30-day hold for returns, a promo code for every partner.",
    bestFor: "Online stores (Shopify, WooCommerce and others)",
    commission: { calcType: "percentage", rateBps: 1000, recurrenceMode: "one_time" },
    cookieWindowDays: 30,
    holdWindowDays: 30,
    minPayoutMajor: 25,
    payoutScheduleFrequency: "monthly_1st",
    autoApproveAffiliates: true,
    attributionModel: "last_touch",
    couponVsClickPriority: "coupon_wins",
    commissionBasis: "net_excl_tax",
    coupons: { autoIssueCouponOnApprove: true, autoCouponTemplate: "{HANDLE}10", doubleSidedEnabled: true, buyerDiscountPercent: 10, buyerDiscountLabel: "10% off your order" },
    onboarding: {
      heroTitle: "Earn 10% when you send new customers to {{brand}}",
      heroIntro: "Get your own link and discount code, and earn 10% of each new customer's first order at {{brand}}.",
      features: ["10% of each new customer's first order", "Your own discount code for followers", "30-day cookie"],
    },
  },
  {
    id: "creator_coupon",
    name: "Creators & influencers: code first",
    description: "Each approved creator gets a code that gives followers 15% off and earns 15% of each new customer's first order; codes win over links. Applications are reviewed.",
    bestFor: "Brands working with YouTube, TikTok, Instagram and podcast creators",
    commission: { calcType: "percentage", rateBps: 1500, recurrenceMode: "one_time" },
    cookieWindowDays: 30,
    holdWindowDays: 30,
    minPayoutMajor: 25,
    payoutScheduleFrequency: "monthly_1st",
    autoApproveAffiliates: false,
    attributionModel: "last_touch",
    couponVsClickPriority: "coupon_wins",
    commissionBasis: "net_proceeds",
    coupons: { autoIssueCouponOnApprove: true, autoCouponTemplate: "{HANDLE}15", doubleSidedEnabled: true, buyerDiscountPercent: 15, buyerDiscountLabel: "15% off with a creator's code" },
    onboarding: {
      heroTitle: "Partner with {{brand}} as a creator",
      heroIntro: "Get a personal code that gives your followers 15% off, and earn 15% of each new customer's first order placed with it.",
      features: ["Personal discount code", "15% of each new customer's first order", "Monthly payouts"],
    },
  },
  {
    id: "b2b_bounty",
    name: "B2B referrals: flat bounty",
    description: "A fixed bounty of 500 (in the program's currency) for each referred customer that pays, 90-day cookie, 60-day hold, the first referrer gets the credit. Partners are reviewed.",
    bestFor: "B2B products with longer sales cycles, agencies and consultants",
    commission: { calcType: "flat", flatAmountMajor: 500, recurrenceMode: "one_time" },
    cookieWindowDays: 90,
    holdWindowDays: 60,
    minPayoutMajor: 0,
    payoutScheduleFrequency: "monthly_1st",
    autoApproveAffiliates: false,
    attributionModel: "first_touch",
    couponVsClickPriority: "click_wins",
    commissionBasis: "net_proceeds",
    coupons: { autoIssueCouponOnApprove: false, autoCouponTemplate: "{HANDLE}", doubleSidedEnabled: false, buyerDiscountPercent: 0, buyerDiscountLabel: "" },
    onboarding: {
      heroTitle: "Refer a business to {{brand}}, earn a bounty",
      heroIntro: "Introduce companies that need {{brand}}. When a customer you referred pays, you earn a fixed bounty.",
      features: ["Fixed bounty per new customer", "90-day cookie", "Credit goes to whoever referred first"],
    },
  },
  {
    id: "two_sided_referral",
    name: "Customer referrals: give 20%, get a reward",
    description: "Referred friends get 20% off; the customer who referred them earns a fixed 20 (in the program's currency) per new customer. Anyone can join.",
    bestFor: "Refer-a-friend programs for your existing customers",
    commission: { calcType: "flat", flatAmountMajor: 20, recurrenceMode: "one_time" },
    cookieWindowDays: 30,
    holdWindowDays: 30,
    minPayoutMajor: 20,
    payoutScheduleFrequency: "monthly_1st",
    autoApproveAffiliates: true,
    attributionModel: "last_touch",
    couponVsClickPriority: "coupon_wins",
    commissionBasis: "net_proceeds",
    coupons: { autoIssueCouponOnApprove: true, autoCouponTemplate: "{HANDLE}20", doubleSidedEnabled: true, buyerDiscountPercent: 20, buyerDiscountLabel: "20% off from a friend" },
    onboarding: {
      heroTitle: "Give 20%, get rewarded with {{brand}}",
      heroIntro: "Share your link or code: your friends get 20% off, and you earn a reward for every friend who becomes a customer.",
      features: ["Friends get 20% off", "A reward for every new customer", "Share by link or code"],
    },
  },
];

export function findProgramTemplate(id: unknown): ProgramTemplate | undefined {
  return typeof id === "string" ? PROGRAM_TEMPLATES.find((t) => t.id === id) : undefined;
}

/** Replaces `{{brand}}` in template copy with the program name. */
export function fillTemplateCopy(text: string, brand: string): string {
  return text.replace(/\{\{\s*brand\s*\}\}/g, brand);
}

/**
 * The template as `POST /v1/programs` fields for a program in `currency` (amounts in minor units),
 * so the console and agents can show and edit exactly what will be saved.
 */
export function programTemplateDefaults(t: ProgramTemplate, currency = "USD") {
  return {
    templateId: t.id,
    cookieWindowDays: t.cookieWindowDays,
    holdWindowDays: t.holdWindowDays,
    minPayoutMinor: majorToMinorUnits(t.minPayoutMajor, currency),
    autoApproveAffiliates: t.autoApproveAffiliates,
    attributionModel: t.attributionModel,
    couponVsClickPriority: t.couponVsClickPriority,
    commissionBasis: t.commissionBasis,
    defaultCalcType: t.commission.calcType,
    defaultRateBps: t.commission.calcType === "percentage" ? (t.commission.rateBps ?? 0) : 0,
    defaultFlatAmountMinor: t.commission.calcType === "flat" ? majorToMinorUnits(t.commission.flatAmountMajor ?? 0, currency) : 0,
    recurrenceMode: t.commission.recurrenceMode,
    maxRecurringDays: t.commission.months ? commissionMonthsToDays(t.commission.months) : null,
    maxRecurringPayments: t.commission.maxRecurringPayments ?? null,
    payoutScheduleFrequency: t.payoutScheduleFrequency,
    autoCouponTemplate: t.coupons.autoCouponTemplate,
    autoIssueCouponOnApprove: t.coupons.autoIssueCouponOnApprove,
    doubleSidedEnabled: t.coupons.doubleSidedEnabled,
    buyerDiscountPercent: t.coupons.buyerDiscountPercent,
    buyerDiscountLabel: t.coupons.buyerDiscountLabel,
    onboarding: { ...t.onboarding, features: [...t.onboarding.features] },
  };
}

/** Public shape for `GET /v1/program-templates`. */
export function describeProgramTemplate(t: ProgramTemplate, currency = "USD") {
  return { id: t.id, name: t.name, description: t.description, bestFor: t.bestFor, defaults: programTemplateDefaults(t, currency) };
}
