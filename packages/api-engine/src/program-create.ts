import {
  createApiKey,
  createId,
  fillTemplateCopy,
  findProgramTemplate,
  PROGRAM_TEMPLATES,
  programTemplateDefaults,
  sanitizeLandingPage,
  EMPTY_LANDING_PAGE,
  type OpenFiliatePorts,
  type TenantContext,
  appStoreOf,
} from "@openfiliate/core";
import type { ProgramRow } from "@openfiliate/db";
import { hasActorPermission, type AuthenticatedActor } from "./auth.js";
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
  maxRecurringPayments?: number | null;
  branding?: Record<string, unknown>;
  /** Start from a program template (`GET /v1/program-templates`); fields sent here win over it. */
  templateId?: string;
  /** Default rule type: a percentage of the sale (default) or a flat amount per sale. */
  defaultCalcType?: "percentage" | "flat";
  /** Flat default rules: amount per sale in minor units of the program currency. */
  defaultFlatAmountMinor?: number;
  payoutScheduleFrequency?: "manual" | "weekly" | "monthly_1st" | "instant_on_request";
  autoIssueCouponOnApprove?: boolean;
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
  // Payout settings are a payouts:execute decision (as on the payout settings page).
  const canExecutePayouts = !opts.actor || hasActorPermission(opts.actor, "payouts:execute");
  if (body.payoutScheduleFrequency !== undefined && !canExecutePayouts) {
    return {
      ok: false,
      status: 403,
      body: {
        error: {
          code: "forbidden_insufficient_role",
          message:
            "Choosing a payout schedule (payoutScheduleFrequency) requires the payouts:execute permission. Leave it out to create the program; someone with payout rights can set the schedule in payout settings.",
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
  const programSlug = String(body.slug || programName)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  if (!programSlug) {
    return { ok: false, status: 400, body: { error: { code: "invalid_request", message: "Program slug must contain letters or numbers" } } };
  }
  const landingUrl = typeof body.primaryLandingUrl === "string" ? body.primaryLandingUrl.trim() : "";
  if (!/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(landingUrl)) {
    return { ok: false, status: 400, body: { error: { code: "invalid_request", message: "Primary landing URL must be a full http(s):// URL" } } };
  }
  const slugTaken = await db
    .prepare("SELECT id FROM programs WHERE org_id = ? AND slug = ? LIMIT 1")
    .bind(ctx.orgId, programSlug)
    .first<{ id: string }>();
  if (slugTaken) {
    return { ok: false, status: 409, body: { error: { code: "slug_taken", message: `A program with the slug "${programSlug}" already exists` } } };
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
  const maxRecurring = body.maxRecurringPayments !== undefined ? body.maxRecurringPayments : (tpl?.maxRecurringPayments ?? null);
  const ruleErrors: FieldError[] = [];
  if (calcType === "flat" && !(flatAmountMinor > 0)) {
    ruleErrors.push({ field: "defaultFlatAmountMinor", message: "A flat commission needs defaultFlatAmountMinor above 0" });
  }
  if (calcType === "percentage" && !(rateBps > 0)) {
    ruleErrors.push({ field: "defaultRateBps", message: "A percentage commission needs defaultRateBps above 0 (basis points: 2000 = 20%)" });
  }
  if (recurrenceMode === "recurring_capped" && !(typeof maxRecurring === "number" && maxRecurring >= 1)) {
    ruleErrors.push({ field: "maxRecurringPayments", message: "recurrenceMode recurring_capped needs maxRecurringPayments (how many payments earn commission, 1 or more)" });
  }
  if (ruleErrors.length > 0) return { ok: false, status: 400, body: validationErrorBody(ruleErrors) };
  const minPayoutMinor = pick(body.minPayoutMinor, tpl?.minPayoutMinor ?? 5000);

  const now = Date.now();
  const id = createId("prg", now);
  await db
    .prepare(
      `INSERT INTO programs (
         id, org_id, slug, name, status, currency, primary_landing_url,
         ios_app_store_url, android_play_store_url, cookie_window_days,
         hold_window_days, min_payout_minor, auto_approve_affiliates,
         attribution_model, coupon_vs_click_priority, commission_basis,
         allow_house_promo_stacking, mlm_enabled, mlm_tier2_mode, mlm_tier2_rate_bps,
         auto_coupon_template, branding_json, created_at, updated_at, consent_policy,
         one_time_purchase_policy, first_purchase_window_days, refund_clawback_policy, refund_clawback_days, commission_review
       ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', ?, ?, ?, ?, ?)`,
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
      pick(body.autoCouponTemplate, tpl?.autoCouponTemplate ?? "{HANDLE}20"),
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
         recurrence_mode, max_recurring_payments, active, created_at
       ) VALUES (?, ?, ?, 'program_default', 100, ?, ?, ?, ?, ?, 1, ?)`,
    )
    .bind(
      ruleId,
      ctx.orgId,
      id,
      calcType,
      calcType === "flat" ? 0 : rateBps,
      calcType === "flat" ? flatAmountMinor : 0,
      recurrenceMode,
      recurrenceMode === "one_time" ? null : maxRecurring,
      now,
    )
    .run();

  // Coupon, two-sided offer and recruiting-page draft: only when a template or the request sets them,
  // so a plain create keeps the program's usual defaults.
  const wantsGuardrails =
    Boolean(tpl) ||
    body.autoIssueCouponOnApprove !== undefined ||
    body.doubleSidedEnabled !== undefined ||
    body.buyerDiscountPercent !== undefined ||
    body.buyerDiscountLabel !== undefined ||
    body.onboarding !== undefined;
  if (wantsGuardrails) {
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
    const buyerPercent = pick(body.buyerDiscountPercent, tpl?.buyerDiscountPercent ?? 20);
    await db
      .prepare(
        `INSERT INTO program_guardrails
           (program_id, org_id, double_sided_enabled, buyer_discount_label, buyer_discount_percent, auto_issue_coupon_on_approve, landing_page_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO NOTHING`,
      )
      .bind(
        id,
        ctx.orgId,
        pick(body.doubleSidedEnabled, tpl?.doubleSidedEnabled ?? true) ? 1 : 0,
        pick(body.buyerDiscountLabel, tpl?.buyerDiscountLabel ?? "20% OFF") || (buyerPercent > 0 ? `${buyerPercent}% OFF` : ""),
        buyerPercent,
        pick(body.autoIssueCouponOnApprove, tpl?.autoIssueCouponOnApprove ?? true) ? 1 : 0,
        landingDraft ? JSON.stringify(landingDraft) : null,
        now,
      )
      .run();
  }

  // Payout schedule: saved only when chosen (template or request); otherwise the program keeps the
  // engine default until payouts are set up. A template only suggests a schedule: automatic payouts
  // are switched on only for a caller with payouts:execute on a plan that includes them (the same
  // checks as the payout settings page); otherwise payouts start as a CSV export.
  const schedule = body.payoutScheduleFrequency ?? tpl?.payoutScheduleFrequency;
  let payoutSettings: { executionMode: PayoutExecutionMode; scheduleFrequency: string; note?: string } | null = null;
  if (schedule) {
    let executionMode: PayoutExecutionMode = ports.payouts.mode;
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
    payoutSettings = { executionMode, scheduleFrequency: schedule, ...(note ? { note } : {}) };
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
    template ? { templateId: template.id } : undefined,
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
      ...(template ? { templateId: template.id } : {}),
      ...(payoutSettings ? { payoutSettings } : {}),
    },
  };
}
