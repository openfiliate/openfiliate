import React, { useState } from "react";
import { CurrencyAmountInput, PercentBpsInput } from "./ConsolePrimitives.js";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;

/** The optional parts of a commission: a rate that changes later, a minimum spend, a limit per partner. */
export interface CommissionLimits {
  laterOn: boolean;
  laterRateBps: number;
  laterMonths: number;
  /** The saved number of days, when it isn't the usual length of `laterMonths` (365 for 12 months). */
  laterDays?: number;
  minSpendMinor: number;
  partnerMaxMinor: number;
}

export interface CommissionLimitColumns {
  later_rate_bps?: number | null;
  later_rate_after_days?: number | null;
  min_customer_revenue_minor?: number | null;
  max_commission_per_partner_minor?: number | null;
}

/** What the rest of the rule says: a fixed amount or a first-payment commission has no later rate. */
export interface CommissionLimitContext {
  calcType: string;
  recurrence: string;
  /** Set when the commission is paid for a number of months. */
  capMonths: number | null;
  /** The days that limit is saved as, when known. */
  capDays?: number | null;
}

// Same conversion as core `commissionMonthsToDays` / `commissionDaysToMonths`.
const AVG_MONTH_DAYS = 30.4375;
export const monthsToCapDays = (months: number) => Math.max(1, Math.round((Math.max(1, months) - 0.5) * AVG_MONTH_DAYS));
export const capDaysToMonths = (days: number) => Math.max(1, Math.round(days / AVG_MONTH_DAYS + 0.5));

/** Forms show a limit in months but it is saved in days: the saved days stay until the number of months changes. */
const capDaysFor = (months: number, savedDays?: number | null) =>
  savedDays && capDaysToMonths(savedDays) === months ? savedDays : monthsToCapDays(months);

/** Saved days that aren't the usual length of the months they are shown as, else null. */
const unusualCapDays = (days: number | null | undefined) => (days && days !== monthsToCapDays(capDaysToMonths(days)) ? days : null);

/** "for 12 months", or "for 12 months (365 days)" when the saved days aren't the usual 350. */
export function withExactDays(text: string, days: number | null | undefined, t: T): string {
  const exact = unusualCapDays(days);
  return exact == null ? text : t("programsPage.exactDays", { text, count: exact }, "{{text}} ({{count}} {{count|day|days}})");
}

/** Said under a number of months whose saved days aren't the usual length. */
export function ExactDaysHelp({ id, days, t }: { id?: string; days: number | null | undefined; t: T }) {
  const exact = unusualCapDays(days);
  if (exact == null) return null;
  return (
    <span id={id} className="of-hp-field-help">
      {t("programsPage.exactDaysHelp", { count: exact }, "Saved as {{count}} {{count|day|days}}. It stays that way unless you change the number of months.")}
    </span>
  );
}

/** The API fields for how long a commission is paid. `saved` is the rule being edited. */
export function commissionCapBody(
  form: { recurrence: string; capUnit: "months" | "payments"; capCount: number },
  saved?: { max_recurring_days?: number | null; max_recurring_payments?: number | null } | null,
): { maxRecurringPayments: number | null; maxRecurringDays: number | null } {
  if (form.recurrence !== "recurring_capped") return { maxRecurringPayments: null, maxRecurringDays: null };
  if (form.capUnit === "payments") return { maxRecurringPayments: form.capCount, maxRecurringDays: null };
  const days = capDaysFor(form.capCount, saved?.max_recurring_days);
  return { maxRecurringPayments: days === saved?.max_recurring_days ? (saved.max_recurring_payments ?? null) : null, maxRecurringDays: days };
}

export const NO_COMMISSION_LIMITS: CommissionLimits = { laterOn: false, laterRateBps: 1000, laterMonths: 12, minSpendMinor: 0, partnerMaxMinor: 0 };

export function commissionLimitsOf(rule: CommissionLimitColumns | undefined): CommissionLimits {
  const laterOn = rule?.later_rate_bps != null && rule.later_rate_after_days != null;
  const laterDays = laterOn ? unusualCapDays(rule!.later_rate_after_days) : null;
  return {
    laterOn,
    laterRateBps: laterOn ? rule!.later_rate_bps! : NO_COMMISSION_LIMITS.laterRateBps,
    laterMonths: laterOn ? capDaysToMonths(rule!.later_rate_after_days!) : NO_COMMISSION_LIMITS.laterMonths,
    ...(laterDays == null ? {} : { laterDays }),
    minSpendMinor: rule?.min_customer_revenue_minor ?? 0,
    partnerMaxMinor: rule?.max_commission_per_partner_minor ?? 0,
  };
}

const laterApplies = (c: CommissionLimitContext) => c.calcType !== "flat" && c.recurrence !== "one_time";

/** The API fields for these limits. */
export function commissionLimitsBody(l: CommissionLimits, c: CommissionLimitContext) {
  const later = l.laterOn && laterApplies(c);
  return {
    laterRateBps: later ? l.laterRateBps : null,
    laterRateAfterDays: later ? capDaysFor(l.laterMonths, l.laterDays) : null,
    minCustomerRevenueMinor: l.minSpendMinor > 0 ? l.minSpendMinor : null,
    maxCommissionPerPartnerMinor: l.partnerMaxMinor > 0 ? l.partnerMaxMinor : null,
  };
}

export function commissionLimitsError(l: CommissionLimits, c: CommissionLimitContext, t: T): string | null {
  return l.laterOn && laterApplies(c) && c.capMonths != null && capDaysFor(l.laterMonths, l.laterDays) >= (c.capDays ?? monthsToCapDays(c.capMonths))
    ? t("programsPage.limitLaterInvalid", undefined, "The new rate has to start before the commission ends.")
    : null;
}

/** Short phrases for a summary line, e.g. "10% after 12 months". */
export function commissionLimitLabels(l: CommissionLimits, c: CommissionLimitContext, money: (minor: number) => string, t: T): string[] {
  const out: string[] = [];
  if (l.laterOn && laterApplies(c))
    out.push(
      withExactDays(
        t("programsPage.limitLaterSummary", { rate: l.laterRateBps / 100, count: l.laterMonths }, "{{rate}}% after {{count}} {{count|month|months}}"),
        capDaysFor(l.laterMonths, l.laterDays),
        t,
      ),
    );
  if (l.minSpendMinor > 0) out.push(t("programsPage.limitMinSummary", { amount: money(l.minSpendMinor) }, "once the customer has spent {{amount}}"));
  if (l.partnerMaxMinor > 0) out.push(t("programsPage.limitMaxSummary", { amount: money(l.partnerMaxMinor) }, "up to {{amount}} per partner"));
  return out;
}

export function CommissionLimitFields({
  idPrefix,
  value,
  onChange,
  context,
  currency,
  disabled,
  t,
}: {
  idPrefix: string;
  value: CommissionLimits;
  onChange: (next: CommissionLimits) => void;
  context: CommissionLimitContext;
  currency: string;
  disabled?: boolean;
  t: T;
}) {
  const set = (part: Partial<CommissionLimits>) => onChange({ ...value, ...part });
  const error = commissionLimitsError(value, context, t);
  return (
    <>
      <div className="of-grid-3" style={{ gap: 8, alignItems: "start" }}>
        <div className="of-field">
          <label className="of-label" htmlFor={`${idPrefix}-minspend`}>
            {t("programsPage.limitMinSpend", { currency }, "Customer must spend first ({{currency}})")}
          </label>
          <CurrencyAmountInput
            id={`${idPrefix}-minspend`}
            aria-describedby={`${idPrefix}-limits-help`}
            valueMinor={value.minSpendMinor}
            currency={currency}
            onChangeMinor={(v) => set({ minSpendMinor: v })}
            minMinor={0}
            maxMinor={1_000_000_000}
            disabled={disabled}
          />
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${idPrefix}-partnermax`}>
            {t("programsPage.limitPartnerMax", { currency }, "Maximum per partner ({{currency}})")}
          </label>
          <CurrencyAmountInput
            id={`${idPrefix}-partnermax`}
            aria-describedby={`${idPrefix}-limits-help`}
            valueMinor={value.partnerMaxMinor}
            currency={currency}
            onChangeMinor={(v) => set({ partnerMaxMinor: v })}
            minMinor={0}
            maxMinor={100_000_000_000}
            disabled={disabled}
          />
        </div>
      </div>
      <p id={`${idPrefix}-limits-help`} className="of-muted" style={{ fontSize: 12, margin: "6px 0 12px" }}>
        {t(
          "programsPage.limitHelp",
          undefined,
          "0 means no limit. The customer's total counts what they've paid after refunds. The partner's total counts commission from their sales, not bonuses.",
        )}
      </p>
      {laterApplies(context) && (
        <div className="of-field">
          <label className="of-row" style={{ gap: 6, fontSize: 13 }}>
            <input
              type="checkbox"
              id={`${idPrefix}-later`}
              checked={value.laterOn}
              disabled={disabled}
              onChange={(e) => set({ laterOn: (e.target as unknown as { checked: boolean }).checked })}
            />
            {t("programsPage.limitLaterToggle", undefined, "Change the rate later on")}
          </label>
          {value.laterOn && (
            <div className="of-grid-3" style={{ gap: 8, alignItems: "start" }}>
              <div className="of-field">
                <label className="of-label" htmlFor={`${idPrefix}-later-rate`}>
                  {t("programsPage.limitLaterRate", undefined, "New rate (%)")}
                </label>
                <PercentBpsInput
                  id={`${idPrefix}-later-rate`}
                  valueBps={value.laterRateBps}
                  onChangeBps={(v) => set({ laterRateBps: v })}
                  disabled={disabled}
                />
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor={`${idPrefix}-later-after`}>
                  {t("programsPage.limitLaterAfter", undefined, "Months after the first payment")}
                </label>
                <input
                  id={`${idPrefix}-later-after`}
                  className="of-input"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={119}
                  value={value.laterMonths}
                  disabled={disabled}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? `${idPrefix}-later-err` : unusualCapDays(capDaysFor(value.laterMonths, value.laterDays)) ? `${idPrefix}-later-days` : undefined}
                  onChange={(e) => set({ laterMonths: Math.min(119, Math.max(1, Math.round(Number((e.target as unknown as { value: string }).value) || 1))) })}
                />
                <ExactDaysHelp id={`${idPrefix}-later-days`} days={capDaysFor(value.laterMonths, value.laterDays)} t={t} />
                {error && (
                  <span id={`${idPrefix}-later-err`} className="of-hp-field-error">
                    {error}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The same fields folded under "More options"; starts open when the rule already uses one. */
export function CommissionLimitsDisclosure({ initiallyOpen, ...fields }: { initiallyOpen: boolean } & Parameters<typeof CommissionLimitFields>[0]) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <details className="of-hp-disclosure" open={open} onToggle={(e) => setOpen((e.currentTarget as unknown as { open: boolean }).open)}>
      <summary style={{ fontSize: 12.5 }}>{fields.t("programsPage.moreOptions", undefined, "More options")}</summary>
      <CommissionLimitFields {...fields} />
    </details>
  );
}
