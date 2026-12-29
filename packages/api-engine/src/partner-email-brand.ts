import type { D1Database } from "@cloudflare/workers-types";
import { normalizeLocale, parseCustomI18nOverridesJson, type EmailBrandConfig, type PartnerCommissionTerms } from "@openfiliate/core";
import type { OpenFiliateService } from "./service.js";

/** Name, portal address and language of a program's partner emails. `locale` (the partner's own choice) wins over the program's. */
export async function loadPartnerEmailBrand(
  db: D1Database,
  service: OpenFiliateService,
  input: { orgId: string; programId: string; origin: string; locale?: string | null },
): Promise<EmailBrandConfig> {
  const row = await db
    .prepare(
      `SELECT p.name, p.custom_domain, g.default_locale, g.i18n_overrides_json
       FROM programs p LEFT JOIN program_guardrails g ON g.program_id = p.id
       WHERE p.id = ? AND +p.org_id = ? LIMIT 1`,
    )
    .bind(input.programId, input.orgId)
    .first<{ name: string; custom_domain: string | null; default_locale: string | null; i18n_overrides_json: string | null }>();
  return {
    brandName: row?.name ?? "Partner Program",
    portalUrl: await service.partnerPortalUrl(input.orgId, { id: input.programId, custom_domain: row?.custom_domain }, { fallbackOrigin: input.origin }),
    locale: normalizeLocale(input.locale ?? row?.default_locale),
    i18nOverrides: parseCustomI18nOverridesJson(row?.i18n_overrides_json),
  };
}

/** The terms an invited partner would get: their own rate, else their tier's rule, else the program's default. */
export async function loadInviteTerms(
  db: D1Database,
  input: { orgId: string; programId: string; groupId?: string | null; customRateBps?: number | null },
): Promise<PartnerCommissionTerms | null> {
  if (input.customRateBps) {
    return {
      calcType: "percentage",
      initialRateBps: input.customRateBps,
      renewalRateBps: input.customRateBps,
      flatAmountMinor: 0,
      recurrenceMode: "recurring_lifetime",
      maxRecurringPayments: null,
      maxRecurringDays: null,
    };
  }
  const rule = await db
    .prepare(
      `SELECT calc_type, initial_rate_bps, renewal_rate_bps, flat_amount_minor, recurrence_mode, max_recurring_payments, max_recurring_days
       FROM commission_rules
       WHERE program_id = ? AND +org_id = ? AND active = 1 AND country_codes_json IS NULL
         AND (scope_type = 'program_default' OR (scope_type = 'group' AND scope_target_id = ?))
       ORDER BY CASE scope_type WHEN 'group' THEN 0 ELSE 1 END, priority DESC LIMIT 1`,
    )
    .bind(input.programId, input.orgId, input.groupId ?? null)
    .first<{
      calc_type: string;
      initial_rate_bps: number;
      renewal_rate_bps: number | null;
      flat_amount_minor: number | null;
      recurrence_mode: string;
      max_recurring_payments: number | null;
      max_recurring_days: number | null;
    }>();
  if (!rule) return null;
  return {
    calcType: rule.calc_type as PartnerCommissionTerms["calcType"],
    initialRateBps: rule.initial_rate_bps,
    renewalRateBps: rule.renewal_rate_bps ?? rule.initial_rate_bps,
    flatAmountMinor: rule.flat_amount_minor ?? 0,
    recurrenceMode: rule.recurrence_mode as PartnerCommissionTerms["recurrenceMode"],
    maxRecurringPayments: rule.max_recurring_payments,
    maxRecurringDays: rule.max_recurring_days,
  };
}
