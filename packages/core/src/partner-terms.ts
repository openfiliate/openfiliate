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

const pct = (bps: number) => {
  const v = bps / 100;
  return Number.isInteger(v) ? `${v}%` : `${v.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}%`;
};

/** e.g. "20% of each payment for 12 months" / "$50 per new customer" / "20% of the first payment". */
export function describeCommissionTerms(
  terms: PartnerCommissionTerms | null,
  formatMoney: (minor: number) => string,
): string | null {
  if (!terms) return null;
  const base =
    terms.calcType === "flat"
      ? `${formatMoney(terms.flatAmountMinor)} per sale`
      : terms.calcType === "hybrid"
        ? `${formatMoney(terms.flatAmountMinor)} + ${pct(terms.initialRateBps)} of each payment`
        : `${pct(terms.initialRateBps)} of each payment`;
  if (terms.recurrenceMode === "one_time") {
    return terms.calcType === "flat" ? `${formatMoney(terms.flatAmountMinor)} per new customer` : `${pct(terms.initialRateBps)} of the first payment`;
  }
  const renewalNote =
    terms.calcType !== "flat" && terms.renewalRateBps > 0 && terms.renewalRateBps !== terms.initialRateBps
      ? ` (${pct(terms.initialRateBps)} first payment, then ${pct(terms.renewalRateBps)})`
      : "";
  if (terms.recurrenceMode === "recurring_capped") {
    if (terms.maxRecurringPayments) return `${base} for up to ${terms.maxRecurringPayments} payments${renewalNote}`;
    if (terms.maxRecurringDays) {
      const months = terms.maxRecurringDays >= 15 ? commissionDaysToMonths(terms.maxRecurringDays) : 0;
      return `${base} for ${months >= 1 ? `${months} month${months === 1 ? "" : "s"}` : `${terms.maxRecurringDays} days`}${renewalNote}`;
    }
  }
  return `${base} for as long as the customer stays${renewalNote}`;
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
