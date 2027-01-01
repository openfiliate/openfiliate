/**
 * Pure helpers for the partner portal's payout screens (shared by the OSS and Cloud portals):
 * one history row per payout (a withdrawal request merged with the transfer that paid it), the
 * partner-facing state of each row, the payout methods to offer, and why the next payout can't
 * happen yet. No React here so it can be unit-tested directly.
 */

/** Payout methods a partner can pick in the portal when the program doesn't list its own. */
export const DEFAULT_PORTAL_PAYOUT_METHODS = ["stripe_connect", "wise", "paypal", "crypto_usdc", "ach", "wire"] as const;

/** Methods a partner can set up themselves (the brand's "manual" payments are not a portal choice). */
const PORTAL_SELECTABLE_METHODS = new Set<string>([...DEFAULT_PORTAL_PAYOUT_METHODS, "stripe_customer_credit"]);

/**
 * The payout methods to offer: the program's accepted list when it sends one (in its order, without
 * duplicates or methods a partner can't set up), otherwise the default list.
 */
export function resolvePortalPayoutMethods(accepted: unknown): string[] {
  // Missing or empty means the program hasn't narrowed the list.
  if (!Array.isArray(accepted) || accepted.length === 0) return [...DEFAULT_PORTAL_PAYOUT_METHODS];
  const out: string[] = [];
  for (const raw of accepted) {
    if (typeof raw !== "string") continue;
    const m = raw.trim().toLowerCase();
    if (PORTAL_SELECTABLE_METHODS.has(m) && !out.includes(m)) out.push(m);
  }
  // Only methods a partner can't set up themselves (e.g. "manual"): nothing to offer.
  return out;
}

/** Countries where a partner can open a Stripe Express account to receive payouts. */
export const STRIPE_CONNECT_COUNTRIES = [
  "AE", "AT", "AU", "BE", "BG", "BR", "CA", "CH", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GB", "GI", "GR", "HK",
  "HR", "HU", "IE", "IT", "JP", "LI", "LT", "LU", "LV", "MT", "MX", "MY", "NL", "NO", "NZ", "PL", "PT", "RO", "SE", "SG",
  "SI", "SK", "TH", "US",
] as const;

/** A country's name in the given language (falls back to the ISO code). */
export function countryDisplayName(code: string, locale?: string): string {
  try {
    const DisplayNames = (Intl as unknown as { DisplayNames?: new (l: string[] | undefined, o: { type: string }) => { of(c: string): string | undefined } }).DisplayNames;
    if (!DisplayNames) return code;
    return new DisplayNames(locale ? [locale] : undefined, { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
}

/** Stripe countries sorted by their name in the given language. */
export function stripeConnectCountryOptions(locale?: string): Array<{ code: string; name: string }> {
  return STRIPE_CONNECT_COUNTRIES.map((code) => ({ code, name: countryDisplayName(code, locale) })).sort((a, b) =>
    a.name.localeCompare(b.name, locale),
  );
}

export type PortalPayoutDisplayState =
  | "requested"
  | "held_missing_tax"
  | "processing"
  | "waiting_for_funding"
  | "paid"
  | "failed"
  | "rejected"
  | "canceled"
  | "other";

/** The partner-facing state for a raw request/transfer status (an explicit display state wins). */
export function portalPayoutDisplayState(rawStatus: string | null | undefined, explicit?: string | null): PortalPayoutDisplayState {
  const fromExplicit = explicit ? mapPayoutStatus(explicit) : "other";
  if (fromExplicit !== "other") return fromExplicit;
  return mapPayoutStatus(rawStatus ?? "");
}

function mapPayoutStatus(value: string): PortalPayoutDisplayState {
  const s = value.trim().toLowerCase();
  switch (s) {
    case "requested":
      return "requested";
    case "held_missing_tax":
      return "held_missing_tax";
    case "locked":
    case "locked_in_batch":
    case "sent":
    case "processing":
    case "in_transit":
      return "processing";
    case "awaiting_funding":
    case "waiting_for_funding":
      return "waiting_for_funding";
    case "settled":
    case "paid":
    case "completed":
      return "paid";
    case "failed":
    case "failed_unlocked":
    case "bounced":
    case "returned":
      return "failed";
    case "rejected":
    case "declined":
      return "rejected";
    case "canceled":
    case "cancelled":
      return "canceled";
    default:
      return "other";
  }
}

export interface PortalPayoutRequestInput {
  id: string;
  invoice_number: string;
  requested_amount_minor: number;
  currency: string;
  payout_rail: string;
  status: string;
  requested_at: number;
  payout_item_id?: string | null;
  failure_reason?: string | null;
  /** What the brand wrote when it declined the request. */
  note?: string | null;
  net_amount_minor?: number | null;
  tax_withheld_minor?: number | null;
  display_status?: string | null;
  display_state?: string | null;
}

export interface PortalPayoutItemInput {
  id: string;
  amount_minor: number;
  currency: string;
  payout_rail: string;
  status: string;
  created_at: number;
  payout_request_id?: string | null;
  failure_reason?: string | null;
  net_amount_minor?: number | null;
  tax_withheld_minor?: number | null;
  display_status?: string | null;
  display_state?: string | null;
}

export interface MergedPayoutRow {
  id: string;
  /** Invoice number of the request, or the transfer id when there was no request. */
  reference: string;
  amountMinor: number;
  currency: string;
  rail: string;
  /** The raw status the row's state was taken from (the transfer's when there is one). */
  rawStatus: string;
  state: PortalPayoutDisplayState;
  createdAt: number;
  requestId: string | null;
  payoutItemId: string | null;
  /** What actually reaches the partner when tax was withheld (null when unknown / nothing withheld). */
  netAmountMinor: number | null;
  taxWithheldMinor: number | null;
  failureReason: string | null;
  /** The partner can still cancel the request (nothing has been sent). */
  canCancel: boolean;
  /** A receipt exists only once the money was actually paid. */
  hasReceipt: boolean;
}

function positiveOrNull(n: number | null | undefined): number | null {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

function cleanReason(r: string | null | undefined): string | null {
  const s = typeof r === "string" ? r.trim() : "";
  return s ? s : null;
}

/**
 * One row per payout: a withdrawal request and the transfer that paid it (linked by the request's
 * `payout_item_id`, or the transfer's `payout_request_id`) become a single row; transfers without a
 * request (scheduled payouts) keep their own row. Newest first.
 */
export function mergePortalPayoutHistory(
  requests: readonly PortalPayoutRequestInput[] | null | undefined,
  items: readonly PortalPayoutItemInput[] | null | undefined,
): MergedPayoutRow[] {
  const itemList = items ?? [];
  const itemsById = new Map(itemList.map((it) => [it.id, it] as const));
  const itemByRequest = new Map<string, PortalPayoutItemInput>();
  for (const it of itemList) {
    if (it.payout_request_id) itemByRequest.set(it.payout_request_id, it);
  }
  const used = new Set<string>();
  const rows: MergedPayoutRow[] = [];

  for (const pr of requests ?? []) {
    const linked = (pr.payout_item_id ? itemsById.get(pr.payout_item_id) : undefined) ?? itemByRequest.get(pr.id);
    if (linked) used.add(linked.id);
    const state = linked
      ? portalPayoutDisplayState(linked.status, linked.display_status ?? linked.display_state ?? pr.display_status ?? pr.display_state)
      : portalPayoutDisplayState(pr.status, pr.display_status ?? pr.display_state);
    const amountMinor = pr.requested_amount_minor;
    const taxWithheldMinor = positiveOrNull(linked?.tax_withheld_minor ?? pr.tax_withheld_minor);
    const explicitNet = linked?.net_amount_minor ?? pr.net_amount_minor;
    const netAmountMinor =
      typeof explicitNet === "number" && Number.isFinite(explicitNet)
        ? Math.round(explicitNet)
        : taxWithheldMinor != null
          ? Math.max(0, (linked?.amount_minor ?? amountMinor) - taxWithheldMinor)
          : null;
    const rawRequestStatus = pr.status.trim().toLowerCase();
    rows.push({
      id: `req_${pr.id}`,
      reference: pr.invoice_number,
      amountMinor,
      currency: pr.currency,
      rail: linked?.payout_rail || pr.payout_rail,
      rawStatus: linked ? linked.status : pr.status,
      state,
      createdAt: pr.requested_at,
      requestId: pr.id,
      payoutItemId: linked?.id ?? pr.payout_item_id ?? null,
      netAmountMinor,
      taxWithheldMinor,
      failureReason: cleanReason(linked?.failure_reason ?? pr.failure_reason ?? (state === "rejected" ? pr.note : null)),
      canCancel: !linked && (rawRequestStatus === "requested" || rawRequestStatus === "held_missing_tax"),
      hasReceipt: state === "paid" && Boolean(linked?.id ?? pr.payout_item_id),
    });
  }

  for (const it of itemList) {
    if (used.has(it.id)) continue;
    const state = portalPayoutDisplayState(it.status, it.display_status ?? it.display_state);
    const taxWithheldMinor = positiveOrNull(it.tax_withheld_minor);
    const netAmountMinor =
      typeof it.net_amount_minor === "number" && Number.isFinite(it.net_amount_minor)
        ? Math.round(it.net_amount_minor)
        : taxWithheldMinor != null
          ? Math.max(0, it.amount_minor - taxWithheldMinor)
          : null;
    rows.push({
      id: `pit_${it.id}`,
      reference: it.id,
      amountMinor: it.amount_minor,
      currency: it.currency,
      rail: it.payout_rail,
      rawStatus: it.status,
      state,
      createdAt: it.created_at,
      requestId: null,
      payoutItemId: it.id,
      netAmountMinor,
      taxWithheldMinor,
      failureReason: cleanReason(it.failure_reason),
      canCancel: false,
      hasReceipt: state === "paid",
    });
  }

  return rows.sort((a, b) => b.createdAt - a.createdAt);
}

/** The open (not yet sent) withdrawal request, if any: a partner can only have one at a time. */
export function findOpenPayoutRequest<T extends { status: string }>(requests: readonly T[] | null | undefined): T | null {
  for (const pr of requests ?? []) {
    const s = pr.status.trim().toLowerCase();
    if (s === "requested" || s === "held_missing_tax") return pr;
  }
  return null;
}

export type PayoutBlockKind =
  | "below_minimum"
  | "no_balance"
  | "tax_form_missing"
  | "tax_form_pending_review"
  | "tax_form_expired"
  | "tax_form_rejected"
  | "no_payout_method"
  | "payout_method_not_supported"
  | "stripe_onboarding_incomplete"
  | "payout_details_cooling"
  | "manual_payouts"
  | "request_open"
  | "agreement_unsigned"
  | "account_inactive"
  | "other";

/** Maps a server `nextPayoutBlockedBy` code (tolerant of naming variations) to a known kind. */
export function normalizePayoutBlockReason(code: string | null | undefined): PayoutBlockKind {
  const s = (code ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!s) return "other";
  if (s.includes("tax")) {
    if (s.includes("expire")) return "tax_form_expired";
    if (s.includes("review") || s.includes("pending") || s.includes("unverified")) return "tax_form_pending_review";
    if (s.includes("reject") || s.includes("changes")) return "tax_form_rejected";
    return "tax_form_missing";
  }
  if (s.includes("minimum") || s.includes("min_payout") || s.includes("below_min") || s.includes("under_min") || s.includes("threshold")) {
    return "below_minimum";
  }
  if (s.includes("balance") || s === "nothing_payable" || s.includes("no_payable")) return "no_balance";
  if (s.includes("stripe") || s.includes("onboarding")) return "stripe_onboarding_incomplete";
  if (s.includes("cool") || s.includes("24h") || s.includes("security_hold") || s.includes("recently_changed") || s.includes("destination_changed")) {
    return "payout_details_cooling";
  }
  if (s.includes("method") && s.includes("support")) return "payout_method_not_supported";
  if (s.includes("method") || s.includes("destination") || s.includes("payout_details")) return "no_payout_method";
  if (s.includes("manual")) return "manual_payouts";
  if (s.includes("request")) return "request_open";
  if (s.includes("agreement") || s.includes("contract")) return "agreement_unsigned";
  if (s.includes("inactive") || s.includes("not_active") || s.includes("paused") || s.includes("pending_approval")) return "account_inactive";
  return "other";
}

/** Normalized, de-duplicated block kinds from a server list (unknown codes kept once as "other"). */
export function normalizePayoutBlockReasons(codes: unknown): PayoutBlockKind[] {
  if (!Array.isArray(codes)) return [];
  const out: PayoutBlockKind[] = [];
  for (const c of codes) {
    if (typeof c !== "string") continue;
    const kind = normalizePayoutBlockReason(c);
    if (!out.includes(kind)) out.push(kind);
  }
  return out;
}

/** A tax profile counts as expired when the server says so or its expiry date has passed. */
export function isTaxProfileExpired(
  profile: { status?: string | null; expires_at?: number | null } | null | undefined,
  nowMs = Date.now(),
): boolean {
  if (!profile) return false;
  if ((profile.status ?? "").toLowerCase() === "expired") return true;
  return typeof profile.expires_at === "number" && profile.expires_at > 0 && profile.expires_at <= nowMs;
}

/**
 * What the brand reads for a run or a payment whose money waits for them. By hand, "draft" and "sent" only mean the
 * payout was written down: nothing has moved until the brand pays it.
 */
export function shownRunStatus(run: { status: string; execution_mode: string }): string {
  return run.status === "draft" || (run.status === "processing" && run.execution_mode === "manual_export") ? "awaiting_funding" : run.status;
}

export function shownPaymentStatus(itemStatus: string, run: { status: string; execution_mode: string } | null | undefined): string {
  return run && (itemStatus === "locked" || itemStatus === "sent") && shownRunStatus(run) === "awaiting_funding" ? "awaiting_funding" : itemStatus;
}

export type PayoutApproveOutcome = "sent" | "to_pay" | "processing" | "held_missing_tax" | "awaiting_funding" | "failed";

/**
 * What actually happened when a withdrawal request was approved, read from the approve response
 * (the payout's own status when the server returns it, else the request row it returns).
 */
export function classifyPayoutApproveResult(res: unknown): { outcome: PayoutApproveOutcome; reason: string | null } {
  const r = (res && typeof res === "object" ? res : {}) as Record<string, unknown>;
  const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
  const str = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : "");
  const item = { ...obj(r.payoutItem), ...obj(r.item) };
  const batch = obj(r.batch);
  const data = obj(r.data);
  const statuses = [
    str(r.payoutItemStatus),
    str(r.itemStatus),
    str(item.status),
    str(r.displayStatus ?? r.display_status ?? r.displayState ?? r.display_state),
    str(r.batchStatus),
    str(batch.status),
    str(r.status),
    str(r.outcome),
    str(data.display_status ?? data.display_state),
    str(data.status),
  ].filter(Boolean);
  const reasonRaw =
    r.failureReason ?? r.failure_reason ?? item.failure_reason ?? item.failureReason ?? data.failure_reason ?? null;
  const has = (...wanted: string[]) => statuses.some((s) => wanted.includes(s));
  let outcome: PayoutApproveOutcome;
  if (has("held_missing_tax")) outcome = "held_missing_tax";
  else if (has("failed_unlocked", "failed", "bounced")) outcome = "failed";
  else if (has("awaiting_funding", "waiting_for_funding")) outcome = "awaiting_funding";
  else if (has("draft")) outcome = "to_pay";
  else if (has("settled", "paid", "completed", "sent")) outcome = "sent";
  else outcome = "processing";
  let reason = typeof reasonRaw === "string" && reasonRaw.trim() ? reasonRaw.trim() : null;
  // An older server puts the failure text in the request's note.
  if (!reason && outcome === "failed" && typeof data.note === "string" && data.note.trim()) reason = data.note.trim();
  return { outcome, reason };
}

export type PayoutTranslate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** Plain-words label for a payout history row's state (same words in the table and the CSV). */
export function portalPayoutStateLabel(state: PortalPayoutDisplayState, t: PayoutTranslate, brand: string, rawStatus?: string): string {
  switch (state) {
    case "requested":
      return t("portal.payoutStateRequested", undefined, "Requested");
    case "held_missing_tax":
      return t("portal.payoutStateHeldTax", undefined, "On hold: waiting for your tax form");
    case "processing":
      return t("portal.payoutStateProcessing", undefined, "Processing");
    case "waiting_for_funding":
      return t("portal.payoutStateWaitingFunding", { brand }, "Processing — waiting for {{brand}} to fund this payout");
    case "paid":
      return t("portal.payoutStatePaid", undefined, "Paid");
    case "failed":
      return t("portal.payoutStateFailed", undefined, "Failed — back in your balance");
    case "rejected":
      return t("portal.payoutStateRejected", undefined, "Declined");
    case "canceled":
      return t("portal.payoutStateCanceled", undefined, "Canceled");
    default:
      return (rawStatus ?? "").replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) || "—";
  }
}

/** Badge tone for a payout state (matches the StatusBadge raw-status tones). */
export function portalPayoutStateTone(state: PortalPayoutDisplayState): "ok" | "warn" | "err" | "neutral" {
  if (state === "paid") return "ok";
  if (state === "held_missing_tax" || state === "waiting_for_funding") return "warn";
  if (state === "failed" || state === "rejected" || state === "canceled") return "err";
  return "neutral";
}

export interface PayoutBlockContext {
  /** Formatted amount still needed to reach the minimum. */
  shortfall?: string | null;
  /** Formatted minimum payout. */
  minimum?: string | null;
  /** Formatted date the tax form expired. */
  taxExpiredOn?: string | null;
}

/** One plain-words sentence per reason the next payout (or a payout request) can't happen yet. */
export function describePayoutBlock(kind: PayoutBlockKind, t: PayoutTranslate, ctx: PayoutBlockContext = {}): string | null {
  switch (kind) {
    case "below_minimum":
      return ctx.shortfall && ctx.minimum
        ? t("portal.blockBelowMinimum", { amount: ctx.shortfall, min: ctx.minimum }, "You need {{amount}} more to reach the {{min}} minimum.")
        : t("portal.blockBelowMinimumPlain", undefined, "Your available balance is below the minimum payout.");
    case "no_balance":
      return t("portal.blockNoBalance", undefined, "You don't have an available balance yet.");
    case "tax_form_missing":
      return t("portal.blockTaxMissing", undefined, "Your tax form is missing. Submit it to get paid.");
    case "tax_form_pending_review":
      return t("portal.blockTaxReview", undefined, "Your tax form is waiting for the brand's review.");
    case "tax_form_expired":
      return ctx.taxExpiredOn
        ? t("portal.blockTaxExpired", { date: ctx.taxExpiredOn }, "Your tax form expired on {{date}}. Submit a new one.")
        : t("portal.blockTaxExpiredPlain", undefined, "Your tax form expired. Submit a new one.");
    case "tax_form_rejected":
      return t("portal.blockTaxRejected", undefined, "The brand asked for changes to your tax form.");
    case "no_payout_method":
      return t("portal.blockNoMethod", undefined, "Add a payout method so we know where to send your money.");
    case "payout_method_not_supported":
      return t("portal.blockMethodNotSupported", undefined, "This program can't pay by the method you saved. Choose another payout method.");
    case "stripe_onboarding_incomplete":
      return t("portal.stripeSetupUnfinished", undefined, "Stripe setup isn't finished.");
    case "payout_details_cooling":
      return t("portal.blockCooling", undefined, "For your security, payouts pause for 24 hours after you change your payout details.");
    case "manual_payouts":
      return t("portal.blockManual", undefined, "Payouts are manual for this program: the brand sends them when it runs payouts.");
    case "request_open":
      return t("portal.blockRequestOpen", undefined, "You already have a payout request in progress.");
    case "agreement_unsigned":
      return t("portal.blockAgreement", undefined, "Sign the required partner agreement first.");
    case "account_inactive":
      return t("portal.blockInactive", undefined, "Payouts unlock once the brand approves your account.");
    default:
      return null;
  }
}

/** Reasons that stop a partner from sending a payout request (the rest only delay the payout itself). */
export function blocksPayoutRequest(kind: PayoutBlockKind): boolean {
  return (
    kind === "below_minimum" ||
    kind === "no_balance" ||
    kind === "no_payout_method" ||
    kind === "payout_method_not_supported" ||
    kind === "stripe_onboarding_incomplete" ||
    kind === "request_open" ||
    kind === "agreement_unsigned" ||
    kind === "account_inactive"
  );
}

/** One partner on the merchant's Ready to pay list: their available balance and what (if anything) blocks paying it. */
export interface PayoutReadinessRow {
  payableMinor: number;
  reasons: readonly string[];
}

/**
 * Totals for the merchant's Ready to pay summary, using the same rows as the table under it.
 * `balance*` covers every partner with an available balance (what the table lists); `payableNow*` only
 * those with no blocking reason; `blocked*` the ones that need action (payout method, tax form, minimum…).
 */
export interface PayoutReadinessSummary {
  balanceMinor: number;
  partnerCount: number;
  payableNowMinor: number;
  payableNowCount: number;
  blockedMinor: number;
  blockedCount: number;
}

export function summarizePayoutReadiness(rows: readonly PayoutReadinessRow[]): PayoutReadinessSummary {
  const s: PayoutReadinessSummary = { balanceMinor: 0, partnerCount: 0, payableNowMinor: 0, payableNowCount: 0, blockedMinor: 0, blockedCount: 0 };
  for (const r of rows) {
    const amount = Number(r.payableMinor) || 0;
    if (amount <= 0) continue;
    s.balanceMinor += amount;
    s.partnerCount += 1;
    if (r.reasons.length === 0) {
      s.payableNowMinor += amount;
      s.payableNowCount += 1;
    } else {
      s.blockedMinor += amount;
      s.blockedCount += 1;
    }
  }
  return s;
}
