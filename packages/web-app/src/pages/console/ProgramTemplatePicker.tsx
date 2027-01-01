import React, { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { capDaysToMonths, commissionCapBody } from "@openfiliate/ui";
import { apiFetch } from "../../lib/auth-client";
import { useI18n } from "../../lib/i18n";

/**
 * "Start from a template" for the create-program form. Templates come from `GET /v1/program-templates`
 * (amounts in the form's currency); picking one pre-fills the reward and every setting below, and the
 * merchant can change anything before the program is created. The same component ships in the
 * OpenFiliate Cloud console (cloud-web).
 */

export type TemplateRecurrence = "one_time" | "recurring_capped" | "recurring_lifetime";
export type TemplateSchedule = "manual" | "weekly" | "monthly_1st" | "instant_on_request";

export interface ProgramTemplateDefaults {
  templateId: string;
  cookieWindowDays: number;
  holdWindowDays: number;
  minPayoutMinor: number;
  autoApproveAffiliates: boolean;
  attributionModel: string;
  couponVsClickPriority: string;
  commissionBasis: string;
  defaultCalcType: "percentage" | "flat";
  defaultRateBps: number;
  defaultFlatAmountMinor: number;
  recurrenceMode: TemplateRecurrence;
  maxRecurringPayments: number | null;
  maxRecurringDays: number | null;
  payoutScheduleFrequency: TemplateSchedule;
  autoCouponTemplate: string;
  autoIssueCouponOnApprove: boolean;
  doubleSidedEnabled: boolean;
  buyerDiscountPercent: number;
  buyerDiscountLabel: string;
  onboarding: { heroTitle: string; heroIntro: string; features: string[] };
}

export interface ProgramTemplateItem {
  id: string;
  name: string;
  description: string;
  bestFor: string;
  defaults: ProgramTemplateDefaults;
}

/** The template settings shown (and editable) in the form. */
export interface TemplateSettings {
  recurrenceMode: TemplateRecurrence;
  /** How long the commission is paid: a number of months from the first payment, or of payments. */
  capUnit: "months" | "payments";
  capCount: number;
  cookieWindowDays: number;
  holdWindowDays: number;
  payoutScheduleFrequency: TemplateSchedule;
  autoApproveAffiliates: boolean;
  autoIssueCouponOnApprove: boolean;
  buyerDiscountPercent: number;
  heroTitle: string;
  heroIntro: string;
}

/** Template copy in the console's language (falls back to the API's English). */
export function useTemplateCopy() {
  const { t } = useI18n();
  return (tpl: ProgramTemplateItem) => ({
    name: t(`gapWins.tpl_${tpl.id}_name`, undefined, tpl.name),
    description: t(`gapWins.tpl_${tpl.id}_desc`, undefined, tpl.description),
    heroTitle: t(`gapWins.tpl_${tpl.id}_heroTitle`, undefined, tpl.defaults.onboarding.heroTitle),
    heroIntro: t(`gapWins.tpl_${tpl.id}_heroIntro`, undefined, tpl.defaults.onboarding.heroIntro),
  });
}

export function settingsFromTemplate(tpl: ProgramTemplateItem, copy: { heroTitle: string; heroIntro: string }): TemplateSettings {
  const d = tpl.defaults;
  return {
    recurrenceMode: d.recurrenceMode,
    capUnit: d.maxRecurringPayments && !d.maxRecurringDays ? "payments" : "months",
    capCount: d.maxRecurringDays ? capDaysToMonths(d.maxRecurringDays) : (d.maxRecurringPayments ?? 12),
    cookieWindowDays: d.cookieWindowDays,
    holdWindowDays: d.holdWindowDays,
    payoutScheduleFrequency: d.payoutScheduleFrequency,
    autoApproveAffiliates: d.autoApproveAffiliates,
    autoIssueCouponOnApprove: d.autoIssueCouponOnApprove,
    buyerDiscountPercent: d.doubleSidedEnabled ? d.buyerDiscountPercent : 0,
    heroTitle: copy.heroTitle,
    heroIntro: copy.heroIntro,
  };
}

/** `POST /v1/programs` fields for the chosen template and the merchant's edits. */
export function templateRequestFields(tpl: ProgramTemplateItem, s: TemplateSettings): Record<string, unknown> {
  const clampInt = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number.isFinite(v) ? v : min)));
  const buyer = clampInt(s.buyerDiscountPercent, 0, 100);
  return {
    templateId: tpl.id,
    recurrenceMode: s.recurrenceMode,
    ...commissionCapBody(
      { recurrence: s.recurrenceMode, capUnit: s.capUnit, capCount: clampInt(s.capCount, 1, s.capUnit === "payments" ? 1200 : 120) },
      { max_recurring_days: tpl.defaults.maxRecurringDays, max_recurring_payments: tpl.defaults.maxRecurringPayments },
    ),
    cookieWindowDays: clampInt(s.cookieWindowDays, 1, 3650),
    holdWindowDays: clampInt(s.holdWindowDays, 0, 365),
    payoutScheduleFrequency: s.payoutScheduleFrequency,
    autoApproveAffiliates: s.autoApproveAffiliates,
    autoIssueCouponOnApprove: s.autoIssueCouponOnApprove,
    doubleSidedEnabled: buyer > 0,
    buyerDiscountPercent: buyer,
    buyerDiscountLabel: buyer > 0 ? `${buyer}%` : "",
    onboarding: { heroTitle: s.heroTitle.slice(0, 120), heroIntro: s.heroIntro.slice(0, 600), features: tpl.defaults.onboarding.features },
  };
}

export function useProgramTemplates(currency: string) {
  return useQuery({
    queryKey: ["program-templates", currency],
    queryFn: () => apiFetch<{ data: ProgramTemplateItem[] }>(`/v1/program-templates?currency=${encodeURIComponent(currency)}`),
    staleTime: 5 * 60_000,
  });
}

export function ProgramTemplatePicker({
  templates,
  selectedId,
  onSelect,
  disabled,
}: {
  templates: ProgramTemplateItem[];
  selectedId: string | null;
  onSelect: (tpl: ProgramTemplateItem | null) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const uid = useId();
  const copyOf = useTemplateCopy();
  if (templates.length === 0) return null;
  const option = (id: string | null, title: string, desc: string, tpl: ProgramTemplateItem | null) => (
    <label
      key={id ?? "blank"}
      className="of-card"
      style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: 10, cursor: disabled ? "default" : "pointer", margin: 0 }}
      data-selected={selectedId === id ? "true" : undefined}
    >
      <input type="radio" name={`${uid}-tpl`} checked={selectedId === id} disabled={disabled} onChange={() => onSelect(tpl)} style={{ marginTop: 3 }} />
      <span className="of-stack" style={{ gap: 2 }}>
        <strong style={{ fontSize: 13 }}>{title}</strong>
        <span className="of-muted" style={{ fontSize: 12 }}>
          {desc}
        </span>
      </span>
    </label>
  );
  return (
    <fieldset className="of-field" style={{ border: "none", margin: 0, padding: 0 }}>
      <legend className="of-label">{t("gapWins.tplLegend", undefined, "Start from a template (optional)")}</legend>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
        {option(null, t("gapWins.tplBlank", undefined, "Blank program"), t("gapWins.tplBlankDesc", undefined, "Set the reward yourself; everything else uses common defaults."), null)}
        {templates.map((tpl) => {
          const c = copyOf(tpl);
          return option(tpl.id, c.name, c.description, tpl);
        })}
      </div>
    </fieldset>
  );
}

/** Every setting the template fills in, editable before the program is created. */
export function TemplateSettingsFields({
  settings,
  programName,
  onChange,
  disabled,
}: {
  settings: TemplateSettings;
  /** Shown in place of the template's `{{brand}}` while the form is filled in. */
  programName?: string;
  onChange: (next: TemplateSettings) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const uid = useId();
  const set = <K extends keyof TemplateSettings>(k: K, v: TemplateSettings[K]) => onChange({ ...settings, [k]: v });
  // The template says `{{brand}}`; people see and type the program's real name. It is stored as
  // `{{brand}}` again, so the text still follows when the name above changes.
  const brand = programName?.trim() || t("gapWins.tplYourBrand", undefined, "your brand");
  const showBrand = (text: string) => text.split("{{brand}}").join(brand);
  const storeBrand = (text: string) => (brand.length > 2 ? text.split(brand).join("{{brand}}") : text);
  const num = (v: string) => (v.trim() === "" ? 0 : Number(v));
  return (
    <div className="of-stack" style={{ gap: 10 }} role="group" aria-labelledby={`${uid}-title`}>
      <strong id={`${uid}-title`} style={{ fontSize: 13 }}>
        {t("gapWins.tplSettingsTitle", undefined, "Template settings: change anything before you create the program")}
      </strong>
      <div className="of-grid-2" style={{ gap: 10 }}>
        <div className="of-field">
          <label className="of-label" htmlFor={`${uid}-dur`}>
            {t("gapWins.tplDuration", undefined, "Commission is paid on")}
          </label>
          <select
            id={`${uid}-dur`}
            className="of-select"
            value={settings.recurrenceMode}
            disabled={disabled}
            onChange={(e) => set("recurrenceMode", e.target.value as TemplateRecurrence)}
          >
            <option value="recurring_lifetime">{t("gapWins.tplDurLifetime", undefined, "Every payment, for as long as the customer pays")}</option>
            <option value="recurring_capped">{t("programsPage.recurLimited", undefined, "Payments for a limited time")}</option>
            <option value="one_time">{t("gapWins.tplDurOnce", undefined, "The first payment only")}</option>
          </select>
        </div>
        {settings.recurrenceMode === "recurring_capped" && (
          <div className="of-field">
            <label className="of-label" htmlFor={`${uid}-months`}>
              {settings.capUnit === "payments"
                ? t("gapWins.tplDurMonths", undefined, "Number of payments")
                : t("console.ruleCapMonths", undefined, "Number of months")}
            </label>
            <div className="of-row" style={{ gap: 6 }}>
              <input
                id={`${uid}-months`}
                className="of-input"
                type="number"
                min={1}
                max={settings.capUnit === "payments" ? 1200 : 120}
                value={settings.capCount}
                disabled={disabled}
                onChange={(e) => set("capCount", num(e.target.value))}
              />
              <select
                className="of-select"
                style={{ width: "auto" }}
                value={settings.capUnit}
                disabled={disabled}
                aria-label={t("programsPage.capUnitLabel", undefined, "Count the limit in")}
                onChange={(e) => set("capUnit", e.target.value as TemplateSettings["capUnit"])}
              >
                <option value="months">{t("programsPage.capUnitMonths", undefined, "months")}</option>
                <option value="payments">{t("programsPage.capUnitPayments", undefined, "payments")}</option>
              </select>
            </div>
          </div>
        )}
        <div className="of-field">
          <label className="of-label" htmlFor={`${uid}-cookie`}>
            {t("gapWins.tplCookie", undefined, "Click window (days)")}
          </label>
          <input
            id={`${uid}-cookie`}
            className="of-input"
            type="number"
            min={1}
            max={3650}
            value={settings.cookieWindowDays}
            disabled={disabled}
            onChange={(e) => set("cookieWindowDays", num(e.target.value))}
          />
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${uid}-hold`}>
            {t("gapWins.tplHold", undefined, "Refund wait before a commission can be paid (days)")}
          </label>
          <input
            id={`${uid}-hold`}
            className="of-input"
            type="number"
            min={0}
            max={365}
            value={settings.holdWindowDays}
            disabled={disabled}
            onChange={(e) => set("holdWindowDays", num(e.target.value))}
          />
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${uid}-sched`}>
            {t("gapWins.tplSchedule", undefined, "Payout schedule")}
          </label>
          <select
            id={`${uid}-sched`}
            className="of-select"
            value={settings.payoutScheduleFrequency}
            disabled={disabled}
            onChange={(e) => set("payoutScheduleFrequency", e.target.value as TemplateSchedule)}
          >
            <option value="monthly_1st">{t("gapWins.tplSchedMonthly", undefined, "Monthly, on the 1st")}</option>
            <option value="weekly">{t("gapWins.tplSchedWeekly", undefined, "Weekly")}</option>
            <option value="manual">{t("gapWins.tplSchedManual", undefined, "Only when I choose Pay")}</option>
          </select>
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={`${uid}-buyer`}>
            {t("gapWins.tplBuyerDiscount", undefined, "Discount for referred customers (%, 0 = none)")}
          </label>
          <input
            id={`${uid}-buyer`}
            className="of-input"
            type="number"
            min={0}
            max={100}
            value={settings.buyerDiscountPercent}
            disabled={disabled}
            onChange={(e) => set("buyerDiscountPercent", num(e.target.value))}
          />
        </div>
      </div>
      <label className="of-row" style={{ gap: 6, fontSize: 12.5 }}>
        <input type="checkbox" checked={settings.autoApproveAffiliates} disabled={disabled} onChange={(e) => set("autoApproveAffiliates", e.target.checked)} />
        <span>{t("gapWins.tplAutoApprove", undefined, "Approve new partners automatically")}</span>
      </label>
      <label className="of-row" style={{ gap: 6, fontSize: 12.5 }}>
        <input type="checkbox" checked={settings.autoIssueCouponOnApprove} disabled={disabled} onChange={(e) => set("autoIssueCouponOnApprove", e.target.checked)} />
        <span>{t("gapWins.tplCoupons", undefined, "Give each approved partner their own promo code")}</span>
      </label>
      <div className="of-field">
        <label className="of-label" htmlFor={`${uid}-hero`}>
          {t("gapWins.tplHeroTitle", undefined, "Recruiting page headline")}
        </label>
        <input
          id={`${uid}-hero`}
          className="of-input"
          maxLength={120}
          value={showBrand(settings.heroTitle)}
          disabled={disabled}
          aria-describedby={`${uid}-hero-help`}
          onChange={(e) => set("heroTitle", storeBrand(e.target.value))}
        />
      </div>
      <div className="of-field">
        <label className="of-label" htmlFor={`${uid}-intro`}>
          {t("gapWins.tplHeroIntro", undefined, "Recruiting page introduction")}
        </label>
        <textarea
          id={`${uid}-intro`}
          className="of-input"
          rows={2}
          maxLength={600}
          value={showBrand(settings.heroIntro)}
          disabled={disabled}
          aria-describedby={`${uid}-hero-help`}
          onChange={(e) => set("heroIntro", storeBrand(e.target.value))}
        />
        <span id={`${uid}-hero-help`} className="of-hp-field-help">
          {t(
            "gapWins.tplHeroHelp",
            undefined,
            "Saved as an unpublished draft of your recruiting page, so you can review it first.",
          )}
        </span>
      </div>
    </div>
  );
}
