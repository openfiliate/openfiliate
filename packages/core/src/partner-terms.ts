import type { CommissionRuleRecord } from "./commissions.js";
import { getLocaleDefinition } from "./i18n.js";
import { termsTextFor } from "./partner-terms-text.js";

/**
 * Plain-language commission terms and payout timing for partners, derived only from the
 * program's real configuration. Nothing here invents a rate: if no rule exists, terms are null.
 */
export interface PartnerCommissionTerms {
  calcType: "percentage" | "flat" | "hybrid";
  initialRateBps: number;
  renewalRateBps: number;
  flatAmountMinor: number;
  recurrenceMode: "one_time" | "recurring_capped" | "recurring_lifetime";
  maxRecurringPayments: number | null;
  maxRecurringDays: number | null;
  /** The rate changes to `laterRateBps` this many days after the customer's first payment. */
  laterRateBps?: number | null;
  laterRateAfterDays?: number | null;
  /** The customer must have paid this much in total before the partner earns. */
  minCustomerRevenueMinor?: number | null;
  /** The most the partner can earn in total from sales. */
  maxCommissionPerPartnerMinor?: number | null;
}

/** The terms partners see, from the rule that pays them. */
export function commissionTermsOf(rule: CommissionRuleRecord): PartnerCommissionTerms {
  return {
    calcType: rule.calcType,
    initialRateBps: rule.initialRateBps ?? 0,
    renewalRateBps: rule.renewalRateBps ?? rule.initialRateBps ?? 0,
    flatAmountMinor: rule.flatAmountMinor ?? 0,
    recurrenceMode: rule.recurrenceMode,
    maxRecurringPayments: rule.maxRecurringPayments ?? null,
    maxRecurringDays: rule.maxRecurringDays ?? null,
    laterRateBps: rule.laterRateBps ?? null,
    laterRateAfterDays: rule.laterRateAfterDays ?? null,
    minCustomerRevenueMinor: rule.minCustomerRevenueMinor ?? null,
    maxCommissionPerPartnerMinor: rule.maxCommissionPerPartnerMinor ?? null,
  };
}

const AVG_MONTH_DAYS = 30.4375;

/**
 * A commission period of N months, as the day limit the engine checks (days since the first paid
 * payment). The cut-off sits half a month after the Nth monthly payment, so payment N always counts
 * and payment N+1 never does, even when billing dates drift by a few days; an annual renewal counts
 * only when the period is longer than 12 months.
 */
export function commissionMonthsToDays(months: number): number {
  return Math.max(1, Math.round((Math.max(1, months) - 0.5) * AVG_MONTH_DAYS));
}

/** The number of months a day limit stands for (inverse of `commissionMonthsToDays`). */
export function commissionDaysToMonths(days: number): number {
  return Math.max(1, Math.round(days / AVG_MONTH_DAYS + 0.5));
}

/**
 * The terms in one sentence, in the reader's language (English by default): "20% of each payment for
 * 12 months", "$50 per new customer", "20 % der ersten Zahlung".
 */
export function describeCommissionTerms(
  terms: PartnerCommissionTerms | null,
  formatMoney: (minor: number) => string,
  locale?: string | null,
): string | null {
  if (!terms) return null;
  const text = termsTextFor(locale);
  const { intlLocale } = getLocaleDefinition(locale);
  const pct = (bps: number) => new Intl.NumberFormat(intlLocale, { style: "percent", maximumFractionDigits: 2 }).format(bps / 10_000);
  const unit = (n: number, name: "month" | "day") => new Intl.NumberFormat(intlLocale, { style: "unit", unit: name, unitDisplay: "long" }).format(n);
  const period = (days: number) => (days >= 15 ? unit(commissionDaysToMonths(days), "month") : unit(days, "day"));

  const rate = () => {
    const once = terms.recurrenceMode === "one_time";
    const flat = formatMoney(terms.flatAmountMinor);
    if (once && terms.calcType === "flat") return text.perCustomer(flat);
    const share = once ? text.first(pct(terms.initialRateBps)) : text.each(pct(terms.initialRateBps));
    // The fixed part of a mixed reward is paid once per customer, the percentage on every payment.
    const base =
      terms.calcType === "flat" ? text.perSale(flat) : terms.calcType === "hybrid" && terms.flatAmountMinor > 0 ? `${text.perCustomer(flat)} + ${share}` : share;
    if (once) return base;
    const renewal =
      terms.calcType !== "flat" && terms.renewalRateBps > 0 && terms.renewalRateBps !== terms.initialRateBps
        ? text.renewal(pct(terms.initialRateBps), pct(terms.renewalRateBps))
        : "";
    const capped = terms.recurrenceMode === "recurring_capped";
    if (capped && terms.maxRecurringPayments) return `${base}${text.forPayments(terms.maxRecurringPayments)}${renewal}`;
    if (capped && terms.maxRecurringDays) return `${base}${text.forPeriod(period(terms.maxRecurringDays))}${renewal}`;
    return `${base}${text.lifetime}${renewal}`;
  };
  const later =
    terms.laterRateBps != null && terms.laterRateAfterDays != null && terms.recurrenceMode !== "one_time" && terms.calcType !== "flat"
      ? text.later(pct(terms.laterRateBps), period(terms.laterRateAfterDays))
      : "";
  const minimum = terms.minCustomerRevenueMinor ? text.minimum(formatMoney(terms.minCustomerRevenueMinor)) : "";
  const limit = terms.maxCommissionPerPartnerMinor != null ? text.limit(formatMoney(terms.maxCommissionPerPartnerMinor)) : "";
  return `${rate()}${later}${minimum}${limit}`;
}

export type PayoutScheduleFrequency = "manual" | "weekly" | "monthly_1st" | "instant_on_request";

/** Day of the month a monthly payout runs on: 1-28 (so it exists in every month), default the 1st. */
export function normalizePayoutDayOfMonth(day: number | null | undefined): number {
  return typeof day === "number" && Number.isInteger(day) && day >= 1 && day <= 28 ? day : 1;
}

/** True when a scheduled payout is due on the UTC day of `nowMs`. */
export function isScheduledPayoutDue(frequency: string | null | undefined, nowMs: number, dayOfMonth?: number | null): boolean {
  const d = new Date(nowMs);
  if (frequency === "weekly") return d.getUTCDay() === 1;
  if (frequency === "monthly_1st") return d.getUTCDate() === normalizePayoutDayOfMonth(dayOfMonth);
  return false;
}

/** Next scheduled payout run (UTC), or null when payouts are manual / on request. */
export function nextScheduledPayoutAt(frequency: string | null | undefined, nowMs = Date.now(), dayOfMonth?: number | null): number | null {
  const d = new Date(nowMs);
  if (frequency === "monthly_1st") {
    const day = normalizePayoutDayOfMonth(dayOfMonth);
    const thisMonth = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), day);
    return thisMonth > nowMs ? thisMonth : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, day);
  }
  if (frequency === "weekly") {
    // Runs on Mondays (UTC).
    const dow = d.getUTCDay();
    const daysUntilMonday = (8 - dow) % 7 || 7;
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + daysUntilMonday);
  }
  return null;
}
