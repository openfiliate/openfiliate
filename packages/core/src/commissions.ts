import { mulBps } from "./money.js";

export interface CommissionRuleRecord {
  id: string;
  scopeType: "program_default" | "group" | "sku" | "affiliate_override";
  scopeTargetId: string | null;
  priority: number;
  calcType: "percentage" | "flat" | "hybrid";
  initialRateBps: number;
  renewalRateBps: number | null;
  flatAmountMinor: number;
  recurrenceMode: "one_time" | "recurring_capped" | "recurring_lifetime";
  maxRecurringPayments: number | null;
  maxRecurringDays: number | null;
  maxCommissionPerCustomerMinor: number | null;
  /** Optional ISO-3166-1 alpha-2 country filter (e.g. ["US","CA","GB"] for geo-tiered CPA/CPL rules) */
  countryCodes?: string[] | null;
  active: boolean;
}

export interface MlmProgramConfig {
  enabled: boolean;
  tier2Mode: "revenue_bps" | "commission_share_bps" | null;
  tier2RateBps: number;
}

/**
 * Program-level policies that decide whether a payment earns commission at all (before any rule):
 * - `oneTimePurchases`: how one-time purchases (credit packs, add-ons, top-ups, lifetime deals; event
 *   kind `one_time`) are treated. `as_payment` (default): like any other payment, within the rule's
 *   commission duration. `first_purchase_only`: only when it is the customer's first payment.
 *   `exclude`: never (subscription payments only).
 * - `firstPurchaseWindowDays`: a referred customer's first payment must come within this many days of
 *   the referral (when the customer was linked to the partner); null = no limit.
 */
export type OneTimePurchasePolicy = "as_payment" | "first_purchase_only" | "exclude";
export const ONE_TIME_PURCHASE_POLICIES: readonly OneTimePurchasePolicy[] = ["as_payment", "first_purchase_only", "exclude"];

export interface ProgramCommissionPolicy {
  oneTimePurchases?: OneTimePurchasePolicy | null;
  firstPurchaseWindowDays?: number | null;
  /** When the customer was linked to the partner (ms). */
  referredAtMs?: number | null;
}

/** Why a payment earns nothing under the program's policy, or null when it may earn commission. */
export function programPolicyExclusion(
  input: Pick<CommissionCalcInput, "eventKind" | "priorPaidInvoiceCount" | "nowMs" | "policy">,
): string | null {
  const policy = input.policy;
  if (!policy || input.eventKind === "lead") return null;
  if (input.eventKind === "one_time") {
    if (policy.oneTimePurchases === "exclude") return "one_time_purchases_excluded";
    if (policy.oneTimePurchases === "first_purchase_only" && input.priorPaidInvoiceCount >= 1) {
      return "one_time_purchase_not_first";
    }
  }
  if (
    input.priorPaidInvoiceCount === 0 &&
    policy.firstPurchaseWindowDays != null &&
    policy.referredAtMs != null &&
    input.nowMs - policy.referredAtMs > policy.firstPurchaseWindowDays * 86_400_000
  ) {
    return "first_purchase_window_expired";
  }
  return null;
}

export interface CommissionCalcInput {
  netBasisAmountMinor: number;
  currency: string;
  eventKind: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
  skuCode?: string | null;
  countryCode?: string | null;
  affiliateId: string;
  affiliateGroupId: string | null;
  parentAffiliateId: string | null;
  parentAffiliateActive: boolean;
  shareBps: number; // 10000 for 100%, 5000 for split
  couponCommissionOverrideBps: number | null;
  /** Optional active UGC/Sponsorship campaign bonus rate in basis points */
  campaignBoostBps?: number | null;
  /** Number of ALREADY-PAID non-$0 invoices BEFORE this conversion */
  priorPaidInvoiceCount: number;
  /** True when this customer already earned a lead bounty (lead bounties pay once per customer). */
  priorLeadCredited?: boolean;
  priorCustomerCommissionMinor: number;
  firstPaidAtMs: number | null;
  nowMs: number;
  rules: CommissionRuleRecord[];
  mlm: MlmProgramConfig;
  /** Program-level policies (one-time purchases, first-purchase window); absent = no restriction. */
  policy?: ProgramCommissionPolicy | null;
}

export interface ComputedCommissionLine {
  affiliateId: string;
  tier: 1 | 2;
  amountMinor: number;
  currency: string;
  matchedRuleId: string | null;
  reason: string;
}

export interface CommissionCalcResult {
  lines: ComputedCommissionLine[];
  cappedOut: boolean;
  capReason?: string;
  effectivePoolMinor: number;
}

export type CommissionCalculationResult = CommissionCalcResult;

/**
 * Selects winning rule in deterministic precedence order (Doc 04 Section 1):
 * 1. affiliate_override
 * 2. coupon_override (applied as rate override on matched base rule)
 * 3. sku
 * 4. group
 * 5. program_default
 */
export function selectCommissionRule(
  rules: CommissionRuleRecord[],
  ctx: { affiliateId: string; groupId: string | null; skuCode?: string | null; countryCode?: string | null },
): CommissionRuleRecord | null {
  const normCountry = ctx.countryCode ? ctx.countryCode.trim().toUpperCase() : null;
  const active = rules.filter((r) => {
    if (!r.active) return false;
    if (r.countryCodes && r.countryCodes.length > 0) {
      if (!normCountry) return false;
      const allowed = new Set(r.countryCodes.map((c) => c.trim().toUpperCase()));
      if (!allowed.has(normCountry)) return false;
    }
    return true;
  });
  const byScope = (scope: CommissionRuleRecord["scopeType"], target?: string | null) =>
    active
      .filter((r) => r.scopeType === scope && (target === undefined || r.scopeTargetId === target))
      .sort((a, b) => {
        const aGeo = a.countryCodes && a.countryCodes.length > 0 ? 1 : 0;
        const bGeo = b.countryCodes && b.countryCodes.length > 0 ? 1 : 0;
        if (b.priority !== a.priority) return b.priority - a.priority;
        return bGeo - aGeo;
      })[0] ?? null;

  return (
    byScope("affiliate_override", ctx.affiliateId) ??
    (ctx.skuCode ? byScope("sku", ctx.skuCode) : null) ??
    (ctx.groupId ? byScope("group", ctx.groupId) : null) ??
    byScope("program_default")
  );
}

/**
 * Validates that setting `parentId` on `affiliateId` does not create a cycle (`A -> B -> ... -> A`).
 * Walks the full ancestor graph using a visited set (failing closed if `maxDepth` is exceeded).
 */
export function hasMlmCycle(
  affiliateId: string,
  proposedParentId: string | null,
  parentLookup: (id: string) => string | null,
  maxDepth = 1_000,
): boolean {
  if (!proposedParentId) return false;
  if (proposedParentId === affiliateId) return true;
  const visited = new Set<string>([affiliateId]);
  let curr: string | null = proposedParentId;
  let hops = 0;
  while (curr) {
    if (visited.has(curr)) return true;
    visited.add(curr);
    hops += 1;
    if (hops > maxDepth) return true;
    curr = parentLookup(curr);
  }
  return false;
}

export function calculateCommissions(input: CommissionCalcInput): CommissionCalcResult {
  const isLeadEvent = input.eventKind === "lead";
  if (input.netBasisAmountMinor <= 0 && !isLeadEvent) {
    return { lines: [], cappedOut: false, effectivePoolMinor: 0 };
  }

  const policyExclusion = programPolicyExclusion(input);
  if (policyExclusion) {
    return { lines: [], cappedOut: true, capReason: policyExclusion, effectivePoolMinor: 0 };
  }

  const rule = selectCommissionRule(input.rules, {
    affiliateId: input.affiliateId,
    groupId: input.affiliateGroupId,
    skuCode: input.skuCode,
    countryCode: input.countryCode,
  });

  if (!rule) {
    return { lines: [], cappedOut: true, capReason: "no_active_commission_rule", effectivePoolMinor: 0 };
  }

  if (isLeadEvent) {
    if (rule.flatAmountMinor <= 0 || rule.calcType === "percentage") {
      return { lines: [], cappedOut: false, effectivePoolMinor: 0 };
    }
    if (input.priorPaidInvoiceCount >= 1) {
      return { lines: [], cappedOut: true, capReason: "lead_already_converted", effectivePoolMinor: 0 };
    }
    if (input.priorLeadCredited) {
      return { lines: [], cappedOut: true, capReason: "lead_bounty_already_credited", effectivePoolMinor: 0 };
    }
  }

  // Recurrence & Cap checks (note: $0 free trials and $0 leads never increment priorPaidInvoiceCount!)
  const isProrationAdjustment = input.eventKind === "upgrade" || input.eventKind === "downgrade";
  const nextInvoiceNumber = isProrationAdjustment ? Math.max(1, input.priorPaidInvoiceCount) : input.priorPaidInvoiceCount + 1;
  if (rule.recurrenceMode === "one_time" && input.priorPaidInvoiceCount >= 1) {
    // Allow mid-cycle plan upgrades within 30 days of initial paid invoice to credit incremental upgrade value
    const allowInitialCycleUpgrade =
      input.eventKind === "upgrade" &&
      input.firstPaidAtMs != null &&
      input.nowMs - input.firstPaidAtMs <= 30 * 86_400_000;
    if (!allowInitialCycleUpgrade) {
      return { lines: [], cappedOut: true, capReason: "one_time_rule_already_credited", effectivePoolMinor: 0 };
    }
  }
  if (rule.recurrenceMode === "recurring_capped") {
    if (
      rule.maxRecurringPayments != null &&
      (nextInvoiceNumber > rule.maxRecurringPayments ||
        (isProrationAdjustment && input.priorPaidInvoiceCount >= rule.maxRecurringPayments))
    ) {
      return { lines: [], cappedOut: true, capReason: "max_recurring_payments_reached", effectivePoolMinor: 0 };
    }
    if (
      rule.maxRecurringDays != null &&
      input.firstPaidAtMs != null &&
      input.nowMs - input.firstPaidAtMs > rule.maxRecurringDays * 86_400_000
    ) {
      return { lines: [], cappedOut: true, capReason: "max_recurring_days_reached", effectivePoolMinor: 0 };
    }
  }

  // Determine effective rate (coupon override takes precedence over SKU/group/default unless affiliate_override or flat)
  const isRenewal = input.eventKind === "renewal" || input.priorPaidInvoiceCount >= 1;
  let rateBps = isRenewal && rule.renewalRateBps != null ? rule.renewalRateBps : rule.initialRateBps;
  let reason = `rule:${rule.scopeType}`;

  if (
    input.couponCommissionOverrideBps != null &&
    rule.scopeType !== "affiliate_override" &&
    rule.calcType !== "flat"
  ) {
    if (isRenewal && rule.renewalRateBps != null && rule.renewalRateBps < rule.initialRateBps) {
      rateBps = Math.min(input.couponCommissionOverrideBps, rule.renewalRateBps);
    } else {
      rateBps = input.couponCommissionOverrideBps;
    }
    reason = "coupon_commission_override";
  }

  let rawDirectMinor = 0;
  if (rule.calcType === "percentage") {
    rawDirectMinor = mulBps(input.netBasisAmountMinor, rateBps);
  } else if (rule.calcType === "flat") {
    if (isProrationAdjustment) {
      return { lines: [], cappedOut: true, capReason: "flat_rule_skips_proration_adjustment", effectivePoolMinor: 0 };
    }
    if (!isLeadEvent && rule.recurrenceMode === "one_time" && input.priorLeadCredited) {
      return { lines: [], cappedOut: true, capReason: "lead_bounty_already_credited", effectivePoolMinor: 0 };
    }
    rawDirectMinor = rule.flatAmountMinor;
  } else {
    // The flat part is a one-time bonus per customer: a lead bounty already credited for this
    // customer (a $0 qualified lead) has paid it, so the first real payment earns the percentage only.
    const includeInitialFlat =
      input.priorPaidInvoiceCount === 0 && !isProrationAdjustment && (isLeadEvent || !input.priorLeadCredited);
    rawDirectMinor = (includeInitialFlat ? rule.flatAmountMinor : 0) + mulBps(input.netBasisAmountMinor, rateBps);
  }

  if (input.campaignBoostBps != null && input.campaignBoostBps > 0) {
    rawDirectMinor += mulBps(input.netBasisAmountMinor, input.campaignBoostBps);
    reason = `${reason}+campaign_boost`;
  }

  // Enforce per-customer lifetime commission cap BEFORE splitting across co-partners (`split_50_50`)
  let effectivePoolMinor = rawDirectMinor;
  if (rule.maxCommissionPerCustomerMinor != null) {
    const remainingCap = Math.max(0, rule.maxCommissionPerCustomerMinor - input.priorCustomerCommissionMinor);
    if (remainingCap <= 0) {
      return { lines: [], cappedOut: true, capReason: "max_commission_per_customer_reached", effectivePoolMinor: 0 };
    }
    effectivePoolMinor = Math.min(rawDirectMinor, remainingCap);
  }

  // Apply attribution share (e.g., 5000 bps on split_50_50)
  const directMinor = input.shareBps === 10_000 ? effectivePoolMinor : mulBps(effectivePoolMinor, input.shareBps);

  const lines: ComputedCommissionLine[] = [];
  if (directMinor > 0) {
    lines.push({
      affiliateId: input.affiliateId,
      tier: 1,
      amountMinor: directMinor,
      currency: input.currency,
      matchedRuleId: rule.id,
      reason,
    });
  }

  // 2-Tier MLM Recruiter Override (funded by merchant, NOT deducted from child affiliate)
  if (
    input.mlm.enabled &&
    input.mlm.tier2RateBps > 0 &&
    input.parentAffiliateId &&
    input.parentAffiliateId !== input.affiliateId &&
    input.parentAffiliateActive &&
    directMinor > 0
  ) {
    const sharedBasisMinor =
      input.shareBps === 10_000 ? input.netBasisAmountMinor : mulBps(input.netBasisAmountMinor, input.shareBps);
    const scaledRevenueBasisMinor =
      rawDirectMinor > 0 && effectivePoolMinor < rawDirectMinor
        ? Number(
            (BigInt(sharedBasisMinor) * BigInt(effectivePoolMinor) + BigInt(Math.floor(rawDirectMinor / 2))) /
              BigInt(rawDirectMinor),
          )
        : sharedBasisMinor;
    const baseForTier2 =
      input.mlm.tier2Mode === "commission_share_bps" ? directMinor : scaledRevenueBasisMinor;

    const tier2Minor = mulBps(baseForTier2, input.mlm.tier2RateBps);
    if (tier2Minor > 0) {
      lines.push({
        affiliateId: input.parentAffiliateId,
        tier: 2,
        amountMinor: tier2Minor,
        currency: input.currency,
        matchedRuleId: rule.id,
        reason: `mlm_tier2:${input.mlm.tier2Mode ?? "revenue_bps"}`,
      });
    }
  }

  return { lines, cappedOut: false, effectivePoolMinor: lines.length === 0 ? 0 : Math.max(0, effectivePoolMinor) };
}

export interface MultiItemCommissionLineInput {
  skuCode: string | null;
  netBasisAmountMinor: number;
}

/**
 * An order's lines often add up to more than was paid: they are stated before the order's discount or
 * with tax inside, or part was paid from customer credit. Commission is due on what was paid, so the
 * lines are brought down to it in proportion, to the cent. Lines that add up to less are left alone.
 */
export function fitLinesToOrderBasis<T extends MultiItemCommissionLineInput>(items: T[], orderBasisMinor: number): T[] {
  const sum = items.reduce((s, it) => s + Math.max(0, it.netBasisAmountMinor), 0);
  if (sum <= 0 || sum <= orderBasisMinor) return items;
  let seen = 0;
  let given = 0;
  return items.map((it) => {
    seen += Math.max(0, it.netBasisAmountMinor);
    const upTo = Number((BigInt(seen) * BigInt(Math.max(0, orderBasisMinor))) / BigInt(sum));
    const netBasisAmountMinor = upTo - given;
    given = upTo;
    return { ...it, netBasisAmountMinor };
  });
}

/**
 * Evaluates SKU-specific commission rules across a multi-item cart while enforcing
 * customer-level lifetime commission caps and flat-fee deduplication cleanly.
 */
export function calculateMultiItemCommissions(
  baseInput: Omit<CommissionCalcInput, "netBasisAmountMinor" | "skuCode">,
  items: MultiItemCommissionLineInput[],
  excludedSkus?: string[],
): CommissionCalcResult {
  const excludedSet = new Set((excludedSkus ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean));
  const validItems = items.filter(
    (it) =>
      it.netBasisAmountMinor > 0 &&
      (!it.skuCode || !excludedSet.has(it.skuCode.trim().toLowerCase())),
  );
  if (validItems.length === 0) {
    return calculateCommissions({ ...baseInput, netBasisAmountMinor: 0, skuCode: null });
  }
  if (validItems.length === 1) {
    return calculateCommissions({
      ...baseInput,
      netBasisAmountMinor: validItems[0]!.netBasisAmountMinor,
      skuCode: validItems[0]!.skuCode,
    });
  }

  let runningCustomerCommissionMinor = baseInput.priorCustomerCommissionMinor;
  let totalEffectivePoolMinor = 0;
  const creditedFlatRuleIds = new Set<string>();
  const aggregatedByTierAff = new Map<string, ComputedCommissionLine>();
  let anyCapped = false;
  let lastCapReason: string | undefined;

  for (const item of validItems) {
    // A flat or hybrid bounty is paid once per order. For later items the SAME rule stays
    // selected with its flat part zeroed. (Deactivating it instead let a lower-precedence rule —
    // e.g. the program's 20% default — win for the remaining items, paying far more than intended.)
    const effectiveRules = baseInput.rules.map((r) =>
      creditedFlatRuleIds.has(r.id) && (r.calcType === "hybrid" || r.calcType === "flat")
        ? { ...r, flatAmountMinor: 0 }
        : r,
    );
    const sub = calculateCommissions({
      ...baseInput,
      rules: effectiveRules,
      netBasisAmountMinor: item.netBasisAmountMinor,
      skuCode: item.skuCode,
      priorCustomerCommissionMinor: runningCustomerCommissionMinor,
    });
    if (sub.cappedOut) {
      anyCapped = true;
      lastCapReason = sub.capReason;
    }
    runningCustomerCommissionMinor += sub.effectivePoolMinor;
    totalEffectivePoolMinor += sub.effectivePoolMinor;
    for (const line of sub.lines) {
      if (line.tier === 1 && line.matchedRuleId) {
        creditedFlatRuleIds.add(line.matchedRuleId);
      }
      const key = `${line.tier}:${line.affiliateId}`;
      const prev = aggregatedByTierAff.get(key);
      if (prev) {
        prev.amountMinor += line.amountMinor;
      } else {
        aggregatedByTierAff.set(key, { ...line });
      }
    }
  }

  const mergedLines = Array.from(aggregatedByTierAff.values());
  return {
    lines: mergedLines,
    cappedOut: mergedLines.length === 0 && anyCapped,
    effectivePoolMinor: mergedLines.length === 0 ? 0 : totalEffectivePoolMinor,
    ...(mergedLines.length === 0 && lastCapReason ? { capReason: lastCapReason } : {}),
  };
}

/**
 * What a refund does to commission already earned on the sale.
 * - `always` (default): the commission shrinks in proportion to the refund; if it was already paid,
 *   the amount is taken from the partner's next payouts (a negative balance carries over).
 * - `until_paid`: refunds reduce commission only until it has been paid (or is in a payout being sent);
 *   after that the partner keeps it.
 * - `within_days`: refunds reduce commission only when they come within `refundClawbackDays` of the sale.
 * Chargebacks (disputes lost) always take the commission back: they usually mean the sale wasn't genuine.
 */
export type RefundClawbackPolicy = "always" | "until_paid" | "within_days";
export const REFUND_CLAWBACK_POLICIES: readonly RefundClawbackPolicy[] = ["always", "until_paid", "within_days"];

export function refundReducesCommission(input: {
  policy: RefundClawbackPolicy | null | undefined;
  clawbackDays: number | null | undefined;
  commissionStatus: string;
  saleAtMs: number;
  refundAtMs: number;
  isChargeback: boolean;
}): boolean {
  if (input.isChargeback) return true;
  const policy = input.policy ?? "always";
  if (policy === "until_paid") {
    return input.commissionStatus !== "paid" && input.commissionStatus !== "locked_in_batch";
  }
  if (policy === "within_days") {
    if (input.clawbackDays == null) return true;
    return input.refundAtMs - input.saleAtMs <= input.clawbackDays * 86_400_000;
  }
  return true;
}

/** A program's or tier's stored policy columns (snake_case, as in the database). */
export interface CommissionPolicyColumns {
  one_time_purchase_policy?: string | null;
  first_purchase_window_days?: number | null;
  refund_clawback_policy?: string | null;
  refund_clawback_days?: number | null;
}

export interface EffectiveCommissionPolicy {
  oneTimePurchases: OneTimePurchasePolicy;
  /** null = no limit */
  firstPurchaseWindowDays: number | null;
  refundClawbackPolicy: RefundClawbackPolicy;
  refundClawbackDays: number | null;
  /** Which settings came from the partner's tier rather than the program. */
  fromTier: Array<"oneTimePurchases" | "firstPurchaseWindowDays" | "refund">;
}

/**
 * The policy that applies to one partner: their tier's override where it has one, otherwise the
 * program's. A tier's `first_purchase_window_days` of 0 means "no limit" for that tier.
 */
export function resolveCommissionPolicy(
  program: CommissionPolicyColumns | null | undefined,
  tier?: CommissionPolicyColumns | null,
): EffectiveCommissionPolicy {
  const fromTier: EffectiveCommissionPolicy["fromTier"] = [];
  const asOneTime = (v: unknown): OneTimePurchasePolicy | null =>
    ONE_TIME_PURCHASE_POLICIES.includes(v as OneTimePurchasePolicy) ? (v as OneTimePurchasePolicy) : null;
  const asRefund = (v: unknown): RefundClawbackPolicy | null =>
    REFUND_CLAWBACK_POLICIES.includes(v as RefundClawbackPolicy) ? (v as RefundClawbackPolicy) : null;

  let oneTimePurchases = asOneTime(program?.one_time_purchase_policy) ?? "as_payment";
  const tierOneTime = asOneTime(tier?.one_time_purchase_policy);
  if (tierOneTime) {
    oneTimePurchases = tierOneTime;
    fromTier.push("oneTimePurchases");
  }

  const programWindow = program?.first_purchase_window_days;
  let firstPurchaseWindowDays = typeof programWindow === "number" && programWindow > 0 ? programWindow : null;
  if (tier?.first_purchase_window_days != null) {
    firstPurchaseWindowDays = tier.first_purchase_window_days > 0 ? tier.first_purchase_window_days : null;
    fromTier.push("firstPurchaseWindowDays");
  }

  let refundClawbackPolicy = asRefund(program?.refund_clawback_policy) ?? "always";
  let refundClawbackDays = program?.refund_clawback_days ?? null;
  const tierRefund = asRefund(tier?.refund_clawback_policy);
  if (tierRefund) {
    refundClawbackPolicy = tierRefund;
    refundClawbackDays = tier?.refund_clawback_days ?? (tierRefund === "within_days" ? refundClawbackDays : null);
    fromTier.push("refund");
  }
  return { oneTimePurchases, firstPurchaseWindowDays, refundClawbackPolicy, refundClawbackDays, fromTier };
}
