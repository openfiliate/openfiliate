import {
  DEFAULT_SIGNUP_QUESTIONS,
  createApiKey,
  createId,
  effectiveBuyerDiscountLabel,
  fillTemplateCopy,
  findProgramTemplate,
  PROGRAM_TEMPLATES,
  programTemplateDefaults,
  resolveBuyerDiscountEdit,
  sanitizeLandingPage,
  EMPTY_LANDING_PAGE,
  type OpenFiliatePorts,
  type TenantContext,
  appStoreOf,
} from "@openfiliate/core";
import type { ProgramRow } from "@openfiliate/db";
import { hasActorPermission, hasApiKeyScope, type AuthenticatedActor } from "./auth.js";
import { readAppOffers } from "./app-offers.js";
import type { OpenFiliateService } from "./service.js";
import { validateProgramSettings, validationErrorBody, type FieldError } from "./validation.js";

export type PayoutExecutionMode = "cloud_auto_payout" | "self_managed_api" | "manual_export";

/**
 * The plan check for a payout execution mode, shared by the payout settings route and program
 * creation: paying partners automatically needs a plan that includes it; a CSV export never does.
 */
export async function checkPayoutExecutionModePlan(
  ports: OpenFiliatePorts,
  ctx: TenantContext,
  mode: PayoutExecutionMode,
): Promise<{ allowed: true } | { allowed: false; reason: string; upgradeTier?: string }> {
  if (mode === "manual_export") return { allowed: true };
  const gate = await ports.quota.check(ctx, mode === "cloud_auto_payout" ? "cloud_auto_payout" : "byok_auto_payout");
  if (gate.allowed) return { allowed: true };
  return { allowed: false, reason: gate.reason ?? "Plan upgrade required", upgradeTier: gate.upgradeTier };
}

/** Body of `POST /v1/programs` (also used by the MCP `create_program` tool). */
export interface CreateProgramInput {
  name: string;
  slug?: string;
  currency?: string;
  primaryLandingUrl: string;
  iosAppStoreUrl?: string;
  /** What the app shows a buyer with a partner's code, unless the code has its own (app-offers.ts). */
  mobileOfferingKey?: string | null;
  appleOfferIdentifier?: string | null;
  googlePlayOfferId?: string | null;
  androidPlayStoreUrl?: string;
  cookieWindowDays?: number;
  holdWindowDays?: number;
  minPayoutMinor?: number;
  autoApproveAffiliates?: boolean;
  attributionModel?: "last_touch" | "first_touch";
  couponVsClickPriority?: "coupon_wins" | "click_wins" | "split_50_50";
  commissionBasis?: "net_proceeds" | "net_excl_tax" | "gross";
  allowHousePromoStacking?: boolean;
  mlmEnabled?: boolean;
  mlmTier2Mode?: "revenue_bps" | "commission_share_bps";
  mlmTier2RateBps?: number;
  /** One-time purchases (credit packs, add-ons): "as_payment" (default), "first_purchase_only" or "exclude". */
  oneTimePurchasePolicy?: "as_payment" | "first_purchase_only" | "exclude";
  /** Days from referral to the first payment; omitted = no limit. */
  firstPurchaseWindowDays?: number | null;
  /** Refunds: "always" (default), "until_paid" or "within_days" (with refundClawbackDays). */
  refundClawbackPolicy?: "always" | "until_paid" | "within_days";
  refundClawbackDays?: number | null;
  /** Which sales wait for your approval: "auto" (none, default), "first_sale" or "all". */
  commissionReview?: "auto" | "first_sale" | "all";
  autoCouponTemplate?: string;
  defaultRateBps?: number;
  recurrenceMode?: "one_time" | "recurring_capped" | "recurring_lifetime";
  /** `recurring_capped`: days from the customer's first payment (12 months = 350), whatever the billing period. */
  maxRecurringDays?: number | null;
  /** `recurring_capped`: a number of payments; with maxRecurringDays too, whichever comes first. */
  maxRecurringPayments?: number | null;
  branding?: Record<string, unknown>;
  /** Start from a program template (`GET /v1/program-templates`); fields sent here win over it. */
  templateId?: string;
  /** Default rule type: a percentage of the sale (default) or a flat amount per sale. */
  defaultCalcType?: "percentage" | "flat";
  /** Flat default rules: amount per sale in minor units of the program currency. */
  defaultFlatAmountMinor?: number;
  payoutScheduleFrequency?: "manual" | "weekly" | "monthly_1st" | "instant_on_request";
  /**
   * Id of another program of this workspace whose payout setup the new one starts with: how partners are paid,
   * the saved provider accounts, the schedule, the tax form rule and the payout threshold.
   */
  copyPayoutSetupFrom?: string;
  /** Each approved partner gets their own promo code. Off unless set here or by the template. */
  autoIssueCouponOnApprove?: boolean;
  /** Referred customers get a discount. Off unless set here, by a buyer discount below, or by the template. */
  doubleSidedEnabled?: boolean;
  buyerDiscountPercent?: number;
  buyerDiscountLabel?: string;
  /** Draft of the partner recruiting page; saved unpublished so it can be reviewed first. */
  onboarding?: { heroTitle?: string; heroIntro?: string; features?: string[] };
}

export type CreateProgramResult =
  | { ok: true; status: 201; body: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 409; body: { error: Record<string, unknown> } };

const SCHEDULES = ["manual", "weekly", "monthly_1st", "instant_on_request"] as const;

function validateCreateExtras(body: CreateProgramInput): FieldError[] {
  const errors: FieldError[] = [];
  if (body.templateId !== undefined && body.templateId !== null && !findProgramTemplate(body.templateId)) {
    errors.push({ field: "templateId", message: `templateId must be one of: ${PROGRAM_TEMPLATES.map((t) => t.id).join(", ")}` });
  }
  if (body.defaultCalcType !== undefined && body.defaultCalcType !== "percentage" && body.defaultCalcType !== "flat") {
    errors.push({ field: "defaultCalcType", message: "defaultCalcType must be one of: percentage, flat" });
  }
  if (
    body.defaultFlatAmountMinor !== undefined &&
    (!Number.isInteger(body.defaultFlatAmountMinor) || body.defaultFlatAmountMinor < 0 || body.defaultFlatAmountMinor > 1_000_000_000)
  ) {
    errors.push({ field: "defaultFlatAmountMinor", message: "defaultFlatAmountMinor must be an integer between 0 and 1000000000 minor units" });
  }
  if (body.recurrenceMode !== undefined && !["one_time", "recurring_capped", "recurring_lifetime"].includes(body.recurrenceMode)) {
    errors.push({ field: "recurrenceMode", message: "recurrenceMode must be one of: one_time, recurring_capped, recurring_lifetime" });
  }
  if (body.payoutScheduleFrequency !== undefined && !SCHEDULES.includes(body.payoutScheduleFrequency)) {
    errors.push({ field: "payoutScheduleFrequency", message: `payoutScheduleFrequency must be one of: ${SCHEDULES.join(", ")}` });
  }
  if (body.copyPayoutSetupFrom !== undefined && body.copyPayoutSetupFrom !== null && (typeof body.copyPayoutSetupFrom !== "string" || !body.copyPayoutSetupFrom.trim())) {
    errors.push({ field: "copyPayoutSetupFrom", message: "copyPayoutSetupFrom must be the id (prg_…) of another program in this workspace" });
  }
  for (const f of ["autoIssueCouponOnApprove", "doubleSidedEnabled"] as const) {
    if (body[f] !== undefined && typeof body[f] !== "boolean") errors.push({ field: f, message: `${f} must be true or false` });
  }
  if (
    body.buyerDiscountPercent !== undefined &&
    (!Number.isInteger(body.buyerDiscountPercent) || body.buyerDiscountPercent < 0 || body.buyerDiscountPercent > 100)
  ) {
    errors.push({ field: "buyerDiscountPercent", message: "buyerDiscountPercent must be an integer between 0 and 100" });
  }
  if (body.buyerDiscountLabel !== undefined && (typeof body.buyerDiscountLabel !== "string" || body.buyerDiscountLabel.length > 80)) {
    errors.push({ field: "buyerDiscountLabel", message: "buyerDiscountLabel must be text of at most 80 characters" });
  }
  if (body.autoCouponTemplate !== undefined && (typeof body.autoCouponTemplate !== "string" || !/^[A-Za-z0-9{}_-]{1,40}$/.test(body.autoCouponTemplate))) {
    errors.push({ field: "autoCouponTemplate", message: "autoCouponTemplate must be 1–40 letters, digits, - or _, with {HANDLE} for the partner's handle" });
  }
  if (body.onboarding !== undefined && (body.onboarding === null || typeof body.onboarding !== "object" || Array.isArray(body.onboarding))) {
    errors.push({ field: "onboarding", message: "onboarding must be an object: { heroTitle, heroIntro, features }" });
  }
  return errors;
}

/** "Südwind Bücher" -> "sudwind-bucher": how a program is named in links, Slack commands and the CLI. */
export function shortNameFrom(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/ß/g, "ss")
    .replace(/æ/g, "ae")
    .replace(/œ/g, "oe")
    .replace(/ø/g, "o")
    .replace(/ł/g, "l")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

/**
 * Creates a program with its default partner group, default commission rule and publishable keys.
 * With `templateId`, the template fills every setting the request leaves out (commission, cookie and
 * hold windows, payout schedule, coupon settings, recruiting-page draft).
 */
export async function createProgram(
  db: D1Database,
  ports: OpenFiliatePorts,
  service: OpenFiliateService,
  ctx: TenantContext,
  rawBody: CreateProgramInput,
  /** The signed-in caller; payout settings need its `payouts:execute` permission. */
  opts: { actor: AuthenticatedActor | undefined },
): Promise<CreateProgramResult> {
  if (ctx.restrictedProgramId) {
    return { ok: false, status: 403, body: { error: { code: "forbidden_program_scope", message: "Program-scoped API key cannot create new programs" } } };
  }
  const countRow = await db
    .prepare("SELECT COUNT(*) as cnt FROM programs WHERE org_id = ? AND status != 'archived'")
    .bind(ctx.orgId)
    .first<{ cnt: number }>();
  const quota = await ports.quota.check(ctx, "create_program", countRow?.cnt ?? 0);
  if (!quota.allowed) {
    return { ok: false, status: 403, body: { error: { code: "plan_quota_exceeded", message: quota.reason, upgradeTier: quota.upgradeTier } } };
  }

  const body = (rawBody && typeof rawBody === "object" ? rawBody : {}) as CreateProgramInput;
  const extraErrors = validateCreateExtras(body);
  const createErrors = [...validateProgramSettings(body, { partial: false }), ...extraErrors];
  if (createErrors.length > 0) return { ok: false, status: 400, body: validationErrorBody(createErrors) };
  // Payout settings are a payouts:execute decision (as on the payout settings page). "manual" pays nothing by
  // itself, so anyone who may create the program may choose it.
  const canExecutePayouts = !opts.actor || hasActorPermission(opts.actor, "payouts:execute");
  const askedSchedule = body.payoutScheduleFrequency;
  if (askedSchedule !== undefined && askedSchedule !== "manual" && !canExecutePayouts) {
    const keyLacksScope = opts.actor?.actorType === "api_key" && !hasApiKeyScope(opts.actor.scopes, "payouts:execute");
    const later = `To create the program now, leave payoutScheduleFrequency out or send "manual", and set the schedule later in payout settings.`;
    return {
      ok: false,
      status: 403,
      body: {
        error: keyLacksScope
          ? {
              code: "insufficient_api_key_scope",
              message: `This API key or sign-in doesn't have the 'payouts:execute' permission that the payout schedule "${askedSchedule}" needs. Use one that includes 'payouts:execute'. ${later}`,
            }
          : {
              code: "forbidden_insufficient_role",
              message: `Your role '${opts.actor?.role ?? ""}' doesn't include 'payouts:execute', which the payout schedule "${askedSchedule}" needs. ${later}`,
            },
      },
    };
  }

  if (body.copyPayoutSetupFrom && !canExecutePayouts) {
    return {
      ok: false,
      status: 403,
      body: {
        error: {
          code: "forbidden_insufficient_role",
          message:
            "Copying a payout setup (copyPayoutSetupFrom) requires the payouts:execute permission. Leave it out to create the program; someone with payout rights can set up payouts in payout settings.",
        },
      },
    };
  }

  const currency = (body.currency ?? "USD").toUpperCase();
  const template = findProgramTemplate(body.templateId);
  const tpl = template ? programTemplateDefaults(template, currency) : null;
  const pick = <T>(v: T | undefined, fallback: T): T => (v !== undefined && v !== null ? v : fallback);

  const programName = typeof body.name === "string" ? body.name.replace(/\s+/g, " ").trim().slice(0, 120) : "";
  if (!programName) {
    return { ok: false, status: 400, body: { error: { code: "invalid_request", message: "Program name is required" } } };
  }
  const askedSlug = typeof body.slug === "string" ? body.slug.trim() : "";
  let programSlug = shortNameFrom(askedSlug || programName);
  if (!programSlug) {
    if (askedSlug) {
      return { ok: false, status: 400, body: { error: { code: "invalid_request", message: "Program slug must contain letters or numbers" } } };
    }
    // A name without Latin letters or digits ("北风茶").
    programSlug = "program";
  }
  const payoutSource = body.copyPayoutSetupFrom
    ? await db
        .prepare(
          `SELECT p.id, p.currency, p.min_payout_minor, c.execution_mode, c.schedule_frequency
           FROM programs p LEFT JOIN payout_rail_configs c ON c.program_id = p.id AND c.org_id = p.org_id
           WHERE p.id = ? AND +p.org_id = ?`,
        )
        .bind(body.copyPayoutSetupFrom.trim(), ctx.orgId)
        .first<{ id: string; currency: string; min_payout_minor: number; execution_mode: PayoutExecutionMode | null; schedule_frequency: string | null }>()
    : null;
  if (body.copyPayoutSetupFrom && !payoutSource) {
    return {
      ok: false,
      status: 400,
      body: validationErrorBody([{ field: "copyPayoutSetupFrom", message: "No program with this id in this workspace to copy the payout setup from" }]),
    };
  }
  const landingUrl = typeof body.primaryLandingUrl === "string" ? body.primaryLandingUrl.trim() : "";
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(landingUrl)) {
    return { ok: false, status: 400, body: { error: { code: "invalid_request", message: "Primary landing URL must be a full http(s):// URL" } } };
  }
  const withSlug = (slug: string) =>
    db.prepare("SELECT name FROM programs WHERE org_id = ? AND slug = ? LIMIT 1").bind(ctx.orgId, slug).first<{ name: string }>();
  const clash = await withSlug(programSlug);
  if (clash) {
    // The same name again is most likely a retry, not a second brand.
    if (askedSlug || clash.name.trim().toLowerCase() === programName.toLowerCase()) {
      return { ok: false, status: 409, body: { error: { code: "slug_taken", message: `A program with the slug "${programSlug}" already exists` } } };
    }
    // Nobody chose this short name: two different names that shorten to the same text ("北风茶", "南风咖啡").
    programSlug = `${programSlug.slice(0, 41).replace(/-+$/g, "")}-${crypto.randomUUID().slice(0, 6)}`;
  }

  if (body.mlmEnabled) {
    const mlmQuota = await ports.quota.check(ctx, "enable_mlm");
    if (!mlmQuota.allowed) {
      return { ok: false, status: 403, body: { error: { code: "mlm_not_in_plan", message: mlmQuota.reason } } };
    }
  }

  // Checked on the values that will be saved (request merged over the template), so a request
  // field can never leave the template's rule without its rate, amount or cap.
  const calcType = pick(body.defaultCalcType, tpl?.defaultCalcType ?? "percentage");
  const flatAmountMinor = pick(body.defaultFlatAmountMinor, tpl?.defaultFlatAmountMinor ?? 0);
  const rateBps = pick(body.defaultRateBps, tpl?.defaultRateBps ?? 2000);
  const recurrenceMode = pick(body.recurrenceMode, tpl?.recurrenceMode ?? "recurring_lifetime");
  // A limit in the request replaces the template's, also when it counts the other thing.
  const ownLimit = typeof body.maxRecurringDays === "number" || typeof body.maxRecurringPayments === "number";
  const maxRecurringDays = body.maxRecurringDays !== undefined ? body.maxRecurringDays : ownLimit ? null : (tpl?.maxRecurringDays ?? null);
  const maxRecurring = body.maxRecurringPayments !== undefined ? body.maxRecurringPayments : ownLimit ? null : (tpl?.maxRecurringPayments ?? null);
  const ruleErrors: FieldError[] = [];
  if (calcType === "flat" && !(flatAmountMinor > 0)) {
    ruleErrors.push({ field: "defaultFlatAmountMinor", message: "A flat commission needs defaultFlatAmountMinor above 0" });
  }
  if (calcType === "percentage" && !(rateBps > 0)) {
    ruleErrors.push({ field: "defaultRateBps", message: "A percentage commission needs defaultRateBps above 0 (basis points: 2000 = 20%)" });
  }
  if (recurrenceMode === "recurring_capped" && maxRecurringDays === null && maxRecurring === null) {
    ruleErrors.push({
      field: "maxRecurringPayments",
      message:
        "recurrenceMode recurring_capped needs a limit: maxRecurringDays (days from the first payment; 12 months = 350) or maxRecurringPayments (how many payments earn commission)",
    });
  }
  if (ruleErrors.length > 0) return { ok: false, status: 400, body: validationErrorBody(ruleErrors) };
  // A copied threshold is an amount, so it only carries over in the same currency.
  const copiedMinPayout = payoutSource && payoutSource.currency.toUpperCase() === currency ? payoutSource.min_payout_minor : undefined;
  const minPayoutMinor = pick(body.minPayoutMinor, copiedMinPayout ?? tpl?.minPayoutMinor ?? 5000);

  // A discount for buyers, promo codes for every partner and a second partner level cost the merchant money, so a
  // program has them only when the request or its template says so. The answer names what is on (`features`).
  const asksForDiscount = (body.buyerDiscountPercent ?? 0) > 0 || Boolean(body.buyerDiscountLabel?.trim());
  const twoSided = body.doubleSidedEnabled ?? (asksForDiscount || (body.buyerDiscountPercent !== 0 && (tpl?.doubleSidedEnabled ?? false)));
  const discount = twoSided
    ? resolveBuyerDiscountEdit(
        tpl?.doubleSidedEnabled ? { buyer_discount_label: tpl.buyerDiscountLabel, buyer_discount_percent: tpl.buyerDiscountPercent } : null,
        { buyerDiscountLabel: body.buyerDiscountLabel, buyerDiscountPercent: body.buyerDiscountPercent },
      )
    : { label: body.buyerDiscountLabel ?? "", percent: body.buyerDiscountPercent ?? 0 };
  const buyerDiscount = { label: effectiveBuyerDiscountLabel(discount), percent: discount.percent };
  const autoCoupons = pick(body.autoIssueCouponOnApprove, tpl?.autoIssueCouponOnApprove ?? false);
  // Without a pattern of its own, a code promises the discount it gives and nothing else: MAYA20, or MAYA.
  const couponTemplate = pick(body.autoCouponTemplate, tpl?.autoCouponTemplate ?? `{HANDLE}${twoSided && buyerDiscount.percent > 0 ? buyerDiscount.percent : ""}`);
  const switchedOn = {
    buyerDiscount: { enabled: twoSided, ...buyerDiscount },
    automaticCoupons: autoCoupons ? { enabled: true, codeTemplate: couponTemplate } : { enabled: false },
    partnerLevels: body.mlmEnabled ? 2 : 1,
  };

  const { offers: appOffers } = readAppOffers(body);
  const now = Date.now();
  const id = createId("prg", now);
  await db
    .prepare(
      `INSERT INTO programs (
         id, org_id, slug, name, status, currency, primary_landing_url,
         ios_app_store_url, android_play_store_url, mobile_offering_key, apple_offer_identifier, google_play_offer_id, cookie_window_days,
         hold_window_days, min_payout_minor, auto_approve_affiliates,
         attribution_model, coupon_vs_click_priority, commission_basis,
         allow_house_promo_stacking, mlm_enabled, mlm_tier2_mode, mlm_tier2_rate_bps,
         auto_coupon_template, branding_json, created_at, updated_at, consent_policy,
         one_time_purchase_policy, first_purchase_window_days, refund_clawback_policy, refund_clawback_days, commission_review
       ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      ctx.orgId,
      programSlug,
      programName,
      currency,
      landingUrl,
      body.iosAppStoreUrl ?? (appStoreOf(landingUrl) === "ios" ? landingUrl : null),
      body.androidPlayStoreUrl ?? (appStoreOf(landingUrl) === "android" ? landingUrl : null),
      appOffers.mobileOfferingKey ?? null,
      appOffers.appleOfferIdentifier ?? null,
      appOffers.googlePlayOfferId ?? null,
      pick(body.cookieWindowDays, tpl?.cookieWindowDays ?? 30),
      pick(body.holdWindowDays, tpl?.holdWindowDays ?? 30),
      minPayoutMinor,
      pick(body.autoApproveAffiliates, tpl?.autoApproveAffiliates ?? true) === false ? 0 : 1,
      pick(body.attributionModel, tpl?.attributionModel ?? "last_touch"),
      pick(body.couponVsClickPriority, tpl?.couponVsClickPriority ?? "coupon_wins"),
      pick(body.commissionBasis, tpl?.commissionBasis ?? "net_proceeds"),
      body.allowHousePromoStacking === false ? 0 : 1,
      body.mlmEnabled ? 1 : 0,
      body.mlmTier2Mode ?? "revenue_bps",
      body.mlmTier2RateBps ?? 0,
      couponTemplate,
      JSON.stringify(body.branding ?? { primaryColor: "#5b6f00" }),
      now,
      now,
      body.oneTimePurchasePolicy && body.oneTimePurchasePolicy !== "as_payment" ? body.oneTimePurchasePolicy : null,
      body.firstPurchaseWindowDays ?? null,
      body.refundClawbackPolicy && body.refundClawbackPolicy !== "always" ? body.refundClawbackPolicy : null,
      body.refundClawbackDays ?? null,
      body.commissionReview && body.commissionReview !== "auto" ? body.commissionReview : null,
    )
    .run();
  // Several requests at once each counted the programs before any of them was saved. Now that this one has a
  // place in line, check it against the plan again and take it back if it doesn't fit.
  const ahead = await db
    .prepare("SELECT COUNT(*) as cnt FROM programs WHERE org_id = ? AND status != 'archived' AND rowid < (SELECT rowid FROM programs WHERE id = ?)")
    .bind(ctx.orgId, id)
    .first<{ cnt: number }>();
  const placed = await ports.quota.check(ctx, "create_program", ahead?.cnt ?? 0);
  if (!placed.allowed) {
    await db.prepare("DELETE FROM programs WHERE id = ? AND org_id = ?").bind(id, ctx.orgId).run();
    return { ok: false, status: 403, body: { error: { code: "plan_quota_exceeded", message: placed.reason, upgradeTier: placed.upgradeTier } } };
  }

  // Default partner group and default commission rule, so the program works from minute one.
  const groupId = createId("grp", now);
  await db
    .prepare("INSERT INTO affiliate_groups (id, org_id, program_id, name, is_default, created_at) VALUES (?, ?, ?, 'Standard Partners', 1, ?)")
    .bind(groupId, ctx.orgId, id, now)
    .run();

  const ruleId = createId("rul", now);
  await db
    .prepare(
      `INSERT INTO commission_rules (
         id, org_id, program_id, scope_type, priority, calc_type, initial_rate_bps, flat_amount_minor,
         recurrence_mode, max_recurring_days, max_recurring_payments, active, created_at
       ) VALUES (?, ?, ?, 'program_default', 100, ?, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .bind(
      ruleId,
      ctx.orgId,
      id,
      calcType,
      calcType === "flat" ? 0 : rateBps,
      calcType === "flat" ? flatAmountMinor : 0,
      recurrenceMode,
      recurrenceMode === "recurring_capped" ? maxRecurringDays : null,
      recurrenceMode === "one_time" ? null : maxRecurring,
      now,
    )
    .run();

  // Coupon, two-sided offer and recruiting-page draft. Always saved: a program without this row reads as one
  // from before these were a choice, with all of them on.
  {
    const ob = body.onboarding ?? {};
    const features = Array.isArray(ob.features) ? ob.features : (tpl?.onboarding.features ?? []);
    const heroTitle = typeof ob.heroTitle === "string" ? ob.heroTitle : (tpl?.onboarding.heroTitle ?? "");
    const heroIntro = typeof ob.heroIntro === "string" ? ob.heroIntro : (tpl?.onboarding.heroIntro ?? "");
    const landingDraft =
      heroTitle || heroIntro || features.length > 0
        ? sanitizeLandingPage({
            ...EMPTY_LANDING_PAGE,
            enabled: false,
            hero: { label: "", title: fillTemplateCopy(heroTitle, programName), intro: fillTemplateCopy(heroIntro, programName) },
            features: features.map((f) => (typeof f === "string" ? fillTemplateCopy(f, programName) : "")),
          })
        : null;
    await db
      .prepare(
        `INSERT INTO program_guardrails
           (program_id, org_id, double_sided_enabled, buyer_discount_label, buyer_discount_percent, auto_issue_coupon_on_approve, mlm_max_tiers, landing_page_json, custom_signup_fields_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO NOTHING`,
      )
      .bind(
        id,
        ctx.orgId,
        twoSided ? 1 : 0,
        buyerDiscount.label,
        buyerDiscount.percent,
        autoCoupons ? 1 : 0,
        switchedOn.partnerLevels,
        landingDraft ? JSON.stringify(landingDraft) : null,
        JSON.stringify(DEFAULT_SIGNUP_QUESTIONS),
        now,
      )
      .run();
  }

  // Payout schedule: saved only when chosen (template or request); otherwise the program keeps the
  // engine default until payouts are set up. A template only suggests a schedule: automatic payouts
  // are switched on only for a caller with payouts:execute on a plan that includes them (the same
  // checks as the payout settings page); otherwise payouts start as a CSV export.
  const schedule = body.payoutScheduleFrequency ?? payoutSource?.schedule_frequency ?? tpl?.payoutScheduleFrequency;
  let payoutSettings: { executionMode: PayoutExecutionMode; scheduleFrequency: string; copiedFrom?: string; note?: string } | null = null;
  if (schedule) {
    let executionMode: PayoutExecutionMode = payoutSource?.execution_mode ?? ports.payouts.mode;
    let note: string | undefined;
    if (executionMode !== "manual_export") {
      if (!canExecutePayouts) {
        executionMode = "manual_export";
        note = "Payouts start as a CSV export: switching on automatic payouts needs the payouts:execute permission (payout settings).";
      } else {
        const gate = await checkPayoutExecutionModePlan(ports, ctx, executionMode).catch(() => ({ allowed: false as const, reason: "Plan check unavailable" }));
        if (!gate.allowed) {
          executionMode = "manual_export";
          note = `Payouts start as a CSV export: ${gate.reason}`;
        }
      }
    }
    await db
      .prepare(
        `INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, schedule_frequency, require_verified_tax_form, auto_settle_threshold_minor, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(program_id) DO NOTHING`,
      )
      .bind(id, ctx.orgId, executionMode, schedule, minPayoutMinor, now)
      .run();
    if (payoutSource?.execution_mode) {
      // Saved credentials are encrypted for the workspace, not for one program, so they are copied as they are.
      // The new program gets its own webhook address.
      await db.batch([
        db
          .prepare(
            `UPDATE payout_rail_configs SET (schedule_day_of_month, require_verified_tax_form, stripe_secret_key_enc, stripe_key_kind, wise_api_token_enc,
                    wise_profile_id, paypal_client_id, paypal_client_secret_enc, paypal_sandbox) =
               (SELECT s.schedule_day_of_month, s.require_verified_tax_form, s.stripe_secret_key_enc, s.stripe_key_kind, s.wise_api_token_enc,
                       s.wise_profile_id, s.paypal_client_id, s.paypal_client_secret_enc, s.paypal_sandbox
                FROM payout_rail_configs s WHERE s.program_id = ?1 AND +s.org_id = ?2)
             WHERE program_id = ?3 AND +org_id = ?2`,
          )
          .bind(payoutSource.id, ctx.orgId, id),
        db
          .prepare(
            `INSERT OR IGNORE INTO payout_provider_webhooks
               (program_id, org_id, webhook_token, stripe_webhook_secret_enc, wise_webhook_secret_enc, paypal_webhook_secret_enc,
                usdc_api_key_enc, usdc_webhook_secret_enc, usdc_network, usdc_api_base, created_at, updated_at)
             SELECT ?3, org_id, ?4, stripe_webhook_secret_enc, wise_webhook_secret_enc, paypal_webhook_secret_enc,
                    usdc_api_key_enc, usdc_webhook_secret_enc, usdc_network, usdc_api_base, ?5, ?5
             FROM payout_provider_webhooks WHERE program_id = ?1 AND +org_id = ?2`,
          )
          .bind(payoutSource.id, ctx.orgId, id, createId("pwh", now), now),
      ]);
    }
    payoutSettings = {
      executionMode,
      scheduleFrequency: schedule,
      ...(payoutSource?.execution_mode ? { copiedFrom: payoutSource.id } : {}),
      ...(note ? { note } : {}),
    };
  }

  // Live and test publishable keys for this program. A workspace nobody has claimed yet is test-only: its
  // programs get their live key when a person claims it.
  const pkLive = ctx.visitorSurfacesDisabled ? null : createApiKey("pk", "live");
  const pkTest = createApiKey("pk", "test");
  await db.batch([
    ...(pkLive
      ? [
          db
            .prepare(
              "INSERT INTO local_api_keys (key_id, org_id, program_id, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, ?, ?, 'publishable', 'live', ?)",
            )
            .bind(createId("key", now), ctx.orgId, id, pkLive.fullKey, now),
        ]
      : []),
    db
      .prepare(
        "INSERT INTO local_api_keys (key_id, org_id, program_id, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, ?, ?, 'publishable', 'test', ?)",
      )
      .bind(createId("key", now + 1), ctx.orgId, id, pkTest.fullKey, now),
  ]);

  await service.writeAuditLog(
    db,
    ctx.orgId,
    ctx.actorType === "api_key" ? "api_key" : "merchant_user",
    ctx.actorId ?? "admin",
    "program.created",
    "program",
    id,
    template || payoutSource ? { ...(template ? { templateId: template.id } : {}), ...(payoutSource ? { payoutSetupCopiedFrom: payoutSource.id } : {}) } : undefined,
  );
  const program = await db.prepare("SELECT * FROM programs WHERE id = ?").bind(id).first<ProgramRow>();
  return {
    ok: true,
    status: 201,
    body: {
      data: program,
      defaultGroupId: groupId,
      defaultRuleId: ruleId,
      keys: { live: pkLive?.fullKey ?? null, test: pkTest.fullKey },
      features: switchedOn,
      ...(template ? { templateId: template.id } : {}),
      ...(payoutSettings ? { payoutSettings } : {}),
    },
  };
}
