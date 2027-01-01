import type { D1Database } from "@cloudflare/workers-types";
import {
  convertCurrencyMinor,
  decryptStoredField,
  getFederal1099NecThresholdUsdMinor,
  loadPayeeTaxStanding,
  nullIfMissingSchema,
  resolveFxRateMicros,
  taxYearOf,
  type LinkedTaxForm,
  type PayeeTaxStanding,
  type PayoutExecutionPort,
} from "@openfiliate/core";
import type { EffectivePayoutSettings } from "@openfiliate/integrations";
import { platformCannotPay } from "./platform-rails.js";

/**
 * Who can be paid right now, and why the others can't.
 *
 * The console's "Ready to pay" list, the preview before a payout run and the run across several programs all
 * read this, so what a merchant is shown is what a run does. The run itself checks every rule again when it
 * locks and sends the money.
 */
export type PayoutHoldReason =
  /** Banned, declined or not approved yet: the balance stays held for review. */
  | "inactive"
  | "no_method"
  /** The host can't pay by the partner's method for this program. */
  | "unsupported_method"
  /** Payout details changed in the last 24 hours. */
  | "cooling_period"
  | "under_min"
  | "tax"
  /** A tax form was sent in and waits for the brand's review. */
  | "tax_review";

export interface PayoutReadinessRow {
  affiliateId: string;
  displayName: string;
  referralHandle: string;
  payableMinor: number;
  /** What a run pays now: the partner's open request, or the whole balance. */
  amountMinor: number;
  /** Earned, but still inside the hold period. */
  heldMinor: number;
  /** When the next held commission is released. */
  nextReleaseAt: number | null;
  method: string | null;
  openRequestId: string | null;
  /** With `cooling_period`: when the partner can be paid. */
  payableFrom: number | null;
  reasons: PayoutHoldReason[];
}

export interface PayoutReadinessSummary {
  payableCount: number;
  payableMinor: number;
  blockedCount: number;
  blockedMinor: number;
  /** Partners per reason; one partner can have several. */
  reasons: Partial<Record<PayoutHoldReason, number>>;
  openRequestCount: number;
  heldMinor: number;
  nextReleaseAt: number | null;
}

export interface PayoutReadiness {
  rows: PayoutReadinessRow[];
  summary: PayoutReadinessSummary;
  /** More partners have a balance than one answer holds; the largest balances are listed. */
  truncated: boolean;
}

export const COOLING_PERIOD_MS = 86_400_000;
/** One payout run pays at most this many partners (the API's limit on partner ids). */
export const MAX_PARTNERS_PER_RUN = 1000;
const MAX_ROWS = 5000;

type BalanceRow = {
  id: string;
  display_name: string;
  email: string;
  referral_handle: string;
  status: string;
  payout_method_type: string | null;
  payout_details_encrypted: string | null;
  payout_updated_at: number | null;
  creator_passport_id: string | null;
  email_verified_at: number | null;
  payable_minor: number;
  pending_minor: number;
};
type FormRow = { affiliate_id: string; status: string; country_code: string | null; expires_at: number | null; tax_form_type: string | null };
type RequestRow = { id: string; affiliate_id: string; requested_amount_minor: number };

/** Whether a missing or unapproved tax form stops this payout, by the same rules the payout itself applies. */
export function taxHoldReason(input: {
  form: FormRow | null;
  linked: LinkedTaxForm | null;
  standing: PayeeTaxStanding | undefined;
  amountMinor: number;
  currency: string;
  executionMode: EffectivePayoutSettings["executionMode"];
  now: number;
}): "tax" | "tax_review" | null {
  const { form, linked, standing, now } = input;
  const valid = (f: { status: string; expiresAt: number | null } | null) =>
    Boolean(f && f.status === "verified" && (f.expiresAt == null || f.expiresAt >= now));
  const ownForm = form ? { status: form.status, expiresAt: form.expires_at } : null;
  if (valid(ownForm) && !standing?.formRejected) return null;
  if (valid(linked)) return null;
  // A US partner may be paid without an approved form while the year's total stays under the 1099 threshold.
  const platformPays = input.executionMode === "cloud_auto_payout";
  const country = (linked?.countryCode ?? form?.country_code ?? "").toUpperCase();
  const expired = form?.status === "verified" && form.expires_at != null && form.expires_at < now;
  const sentW9 = form?.tax_form_type === "W9" || linked?.formType === "W9";
  if (country === "US" && !standing?.formRejected && form?.status !== "rejected" && (platformPays ? sentW9 : !expired)) {
    const ccy = (input.currency || "USD").toUpperCase();
    const usd = ccy === "USD" ? input.amountMinor : convertCurrencyMinor(input.amountMinor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
    const paid = standing ? standing.paidUsdMinor + standing.lockedUsdMinor + standing.storeCreditUsdMinor : 0;
    if (paid + usd < getFederal1099NecThresholdUsdMinor(taxYearOf(now))) return null;
  }
  return form?.status === "pending_review" || linked?.status === "pending_review" ? "tax_review" : "tax";
}

export async function loadPayoutReadiness(
  db: D1Database,
  input: {
    orgId: string;
    envMode: string;
    program: { id: string; currency: string };
    settings: Pick<EffectivePayoutSettings, "saved" | "executionMode" | "minPayoutMinor" | "requireVerifiedTaxForm">;
    payouts: Pick<PayoutExecutionPort, "platformRails" | "linkedTaxForms">;
    /** Needed to tell a partner's real method when it is only written in their encrypted details. */
    signingSecret?: string | null;
    /** Only these partners. */
    affiliateIds?: string[] | null;
    now?: number;
  },
): Promise<PayoutReadiness> {
  const now = input.now ?? Date.now();
  const { orgId, envMode, program, settings } = input;
  const only = input.affiliateIds ? JSON.stringify(input.affiliateIds) : null;
  const scope = [orgId, program.id, envMode] as const;

  const [balances, totals, requests] = await Promise.all([
    db
      .prepare(
        `SELECT a.id, a.display_name, a.email, a.referral_handle, a.status, a.payout_method_type, a.payout_details_encrypted,
                a.payout_updated_at, a.creator_passport_id, a.email_verified_at, b.payable_minor, b.pending_minor
         FROM affiliate_balances_projection b
         JOIN affiliates a ON a.id = b.affiliate_id AND a.org_id = b.org_id AND a.env_mode = ?3
         WHERE b.org_id = ?1 AND b.program_id = ?2 AND COALESCE(b.env_mode, 'live') = ?3 AND b.payable_minor > 0
           AND (?4 IS NULL OR b.affiliate_id IN (SELECT value FROM json_each(?4)))
         ORDER BY b.payable_minor DESC, a.id LIMIT ?5`,
      )
      .bind(...scope, only, MAX_ROWS + 1)
      .all<BalanceRow>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN pending_minor > 0 THEN pending_minor ELSE 0 END), 0) AS held,
                (SELECT MIN(matures_at) FROM commissions WHERE org_id = ?1 AND program_id = ?2 AND env_mode = ?3 AND status = 'pending') AS next_release
         FROM affiliate_balances_projection WHERE org_id = ?1 AND program_id = ?2 AND COALESCE(env_mode, 'live') = ?3`,
      )
      .bind(...scope)
      .first<{ held: number; next_release: number | null }>(),
    db
      .prepare(
        `SELECT id, affiliate_id, requested_amount_minor FROM payout_requests
         WHERE org_id = ? AND program_id = ? AND status = 'requested' ORDER BY requested_at DESC`,
      )
      .bind(orgId, program.id)
      .all<RequestRow>()
      .catch(nullIfMissingSchema),
  ]);

  // By hand also means: the brand's own providers, but none set up yet. Test payments never leave, so they need no details.
  const paysByHand = settings.executionMode === "manual_export" || (!settings.saved && settings.executionMode === "self_managed_api");
  const truncated = balances.results.length > MAX_ROWS;
  const partners = balances.results.slice(0, MAX_ROWS);
  const ids = JSON.stringify(partners.map((p) => p.id));
  const requestOf = new Map<string, RequestRow>();
  for (const r of requests?.results ?? []) if (!requestOf.has(r.affiliate_id)) requestOf.set(r.affiliate_id, r);

  const checkTax = settings.requireVerifiedTaxForm && partners.length > 0;
  const [releases, forms, standings, linkedForms] = await Promise.all([
    partners.some((p) => p.pending_minor > 0)
      ? db
          .prepare(
            `SELECT affiliate_id, MIN(matures_at) AS next_release FROM commissions
             WHERE org_id = ?1 AND program_id = ?2 AND env_mode = ?3 AND affiliate_id IN (SELECT value FROM json_each(?4)) AND status = 'pending'
             GROUP BY affiliate_id`,
          )
          .bind(...scope, JSON.stringify(partners.filter((p) => p.pending_minor > 0).map((p) => p.id)))
          .all<{ affiliate_id: string; next_release: number | null }>()
          .then((r) => r.results)
      : [],
    checkTax
      ? db
          .prepare(
            `SELECT affiliate_id, status, country_code, expires_at, tax_form_type FROM affiliate_tax_profiles
             WHERE affiliate_id IN (SELECT value FROM json_each(?)) AND +org_id = ?`,
          )
          .bind(ids, orgId)
          .all<FormRow>()
          .then((r) => r.results)
          .catch((err: unknown) => nullIfMissingSchema(err) ?? [])
      : [],
    checkTax ? loadPayeeTaxStanding(db, { orgId, affiliateIds: partners.map((p) => p.id), now }) : new Map<string, PayeeTaxStanding>(),
    // Only the host's own payouts accept a form from the partner's linked account.
    checkTax && settings.executionMode === "cloud_auto_payout" && input.payouts.linkedTaxForms
      ? input.payouts.linkedTaxForms(
          partners.map((p) => ({ affiliateId: p.id, creatorPassportId: p.creator_passport_id, email: p.email, emailVerified: Boolean(p.email_verified_at) })),
        )
      : new Map<string, LinkedTaxForm>(),
  ]);
  const releaseOf = new Map(releases.map((r) => [r.affiliate_id, r.next_release]));
  const formOf = new Map(forms.map((f) => [f.affiliate_id, f]));

  const rows: PayoutReadinessRow[] = [];
  for (const p of partners) {
    const request = requestOf.get(p.id) ?? null;
    const asked = Math.max(0, request?.requested_amount_minor ?? 0);
    const amountMinor = asked > 0 ? Math.min(asked, p.payable_minor) : p.payable_minor;
    const method = await payoutMethodOf(db, p, input);
    const coolingUntil = p.payout_updated_at != null && envMode !== "test" ? p.payout_updated_at + COOLING_PERIOD_MS : 0;
    const reasons: PayoutHoldReason[] = [];
    // Paused partners (and partners who left) are paid what they earned; bans and declines stay held.
    if (p.status !== "active" && p.status !== "paused") reasons.push("inactive");
    // A brand that pays by hand can pay a partner whose details aren't on file.
    if (!p.payout_details_encrypted && !paysByHand && envMode !== "test") reasons.push("no_method");
    else if (platformCannotPay(input.payouts, { executionMode: settings.executionMode, envMode, rail: method })) reasons.push("unsupported_method");
    if (coolingUntil > now) reasons.push("cooling_period");
    // Someone who asked to be paid passed the minimum when they asked; it may have been raised since.
    if (p.payable_minor < settings.minPayoutMinor && !request) reasons.push("under_min");
    if (checkTax) {
      const tax = taxHoldReason({
        form: formOf.get(p.id) ?? null,
        linked: linkedForms.get(p.id) ?? null,
        standing: standings.get(p.id),
        amountMinor,
        currency: program.currency,
        executionMode: settings.executionMode,
        now,
      });
      if (tax) reasons.push(tax);
    }
    rows.push({
      affiliateId: p.id,
      displayName: p.display_name,
      referralHandle: p.referral_handle,
      payableMinor: p.payable_minor,
      amountMinor,
      heldMinor: Math.max(0, p.pending_minor),
      nextReleaseAt: releaseOf.get(p.id) ?? null,
      method,
      openRequestId: request?.id ?? null,
      payableFrom: coolingUntil > now ? coolingUntil : null,
      reasons,
    });
  }

  const summary: PayoutReadinessSummary = {
    payableCount: 0,
    payableMinor: 0,
    blockedCount: 0,
    blockedMinor: 0,
    reasons: {},
    openRequestCount: rows.filter((r) => r.openRequestId).length,
    heldMinor: Number(totals?.held ?? 0),
    nextReleaseAt: totals?.next_release ?? null,
  };
  for (const r of rows) {
    if (r.reasons.length === 0) {
      summary.payableCount++;
      summary.payableMinor += r.amountMinor;
    } else {
      summary.blockedCount++;
      summary.blockedMinor += r.payableMinor;
      for (const reason of r.reasons) summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1;
    }
  }
  return { rows, summary, truncated };
}

/** The method the payout would really use. Bank (ACH), USDC and store credit are only named inside the encrypted details. */
async function payoutMethodOf(
  db: D1Database,
  partner: BalanceRow,
  input: { orgId: string; payouts: Pick<PayoutExecutionPort, "platformRails">; signingSecret?: string | null },
): Promise<string | null> {
  const saved = partner.payout_method_type;
  if (!partner.payout_details_encrypted || !input.signingSecret || (saved && saved !== "manual" && saved !== "wire")) return saved;
  const details = await decryptStoredField(
    db,
    { table: "affiliates", column: "payout_details_encrypted", id: partner.id, orgId: input.orgId },
    partner.payout_details_encrypted,
    input.signingSecret,
  ).catch(() => null);
  const prefix = /^(usdc|ach|stripe_credit):/i.exec(details ?? "")?.[1]?.toLowerCase();
  return prefix === "usdc" ? "crypto_usdc" : prefix === "ach" ? "ach" : prefix === "stripe_credit" ? "stripe_customer_credit" : saved;
}

export interface FailedPayout {
  payoutItemId: string;
  batchId: string;
  programId: string;
  affiliateId: string;
  displayName: string;
  referralHandle: string;
  amountMinor: number;
  currency: string;
  method: string | null;
  /** What the provider answered. */
  failureReason: string | null;
  /** Who has to change something before paying again can work. */
  actionBy: PayoutFailureOwner;
  failedAt: number;
}

export type PayoutFailureOwner = "partner" | "brand" | "unknown";

/** Reads a failure reason the way `partnerFacingPayoutFailure` does: is it the partner's details, or the brand's setup? */
export function payoutFailureOwner(reason: string | null | undefined): PayoutFailureOwner {
  const r = (reason ?? "").toLowerCase();
  if (/unconfigured|not configured|oauth|credential|api token|api key|insufficient|top up|funding|not available for your|test or live/.test(r)) return "brand";
  if (/tax form|w-9|w-8|dac7|wallet address|express account|acct_|onboarding|payouts_enabled|customer id|unregistered|receiver|recipient|payout details|payout method|bank|bounce|returned to sender|destination|usd balances/.test(r)) return "partner";
  return "unknown";
}

/**
 * Partners whose latest payment failed and who are still owed the money. One who has been paid since, whose
 * payment is on its way again, or whose balance is gone needs nothing from the merchant any more.
 */
export async function loadFailedPayouts(
  db: Pick<D1Database, "prepare">,
  input: { orgId: string; envMode: string; programId: string | null; limit?: number },
): Promise<FailedPayout[]> {
  const rows = await db
    .prepare(
      `SELECT pi.id, pi.batch_id, pb.program_id, pi.affiliate_id, a.display_name, a.referral_handle, pi.amount_minor, pi.currency,
              pi.payout_rail, pi.failure_reason, COALESCE(pb.completed_at, pi.created_at) AS failed_at
       FROM payout_items pi
       JOIN payout_batches pb ON pb.id = pi.batch_id
       JOIN affiliates a ON a.id = pi.affiliate_id
       JOIN affiliate_balances_projection b ON b.affiliate_id = pi.affiliate_id AND COALESCE(b.env_mode, 'live') = ?2
       WHERE pi.org_id = ?1 AND pi.status = 'failed_unlocked' AND COALESCE(pb.env_mode, 'live') = ?2 AND (?3 IS NULL OR pb.program_id = ?3)
         AND a.status IN ('active', 'paused') AND b.payable_minor > 0
         AND NOT EXISTS (
           SELECT 1 FROM payout_items later
           WHERE later.affiliate_id = pi.affiliate_id AND later.org_id = pi.org_id
             AND later.status IN ('locked', 'sent', 'settled', 'failed_unlocked')
             AND (later.created_at > pi.created_at OR (later.created_at = pi.created_at AND later.id > pi.id))
         )
       ORDER BY pi.created_at DESC LIMIT ?4`,
    )
    .bind(input.orgId, input.envMode, input.programId, input.limit ?? 50)
    .all<{
      id: string;
      batch_id: string;
      program_id: string;
      affiliate_id: string;
      display_name: string;
      referral_handle: string;
      amount_minor: number;
      currency: string;
      payout_rail: string | null;
      failure_reason: string | null;
      failed_at: number;
    }>();
  return rows.results.map((r) => ({
    payoutItemId: r.id,
    batchId: r.batch_id,
    programId: r.program_id,
    affiliateId: r.affiliate_id,
    displayName: r.display_name,
    referralHandle: r.referral_handle,
    amountMinor: r.amount_minor,
    currency: r.currency,
    method: r.payout_rail,
    failureReason: r.failure_reason,
    actionBy: payoutFailureOwner(r.failure_reason),
    failedAt: r.failed_at,
  }));
}

/** A payout run that waits for the brand: to be paid by hand and marked as paid, or for its invoice to be paid. */
export interface OpenPayoutRun {
  batchId: string;
  programId: string;
  status: "draft" | "awaiting_funding";
  executionMode: string;
  /** What is still to be paid: payments that were marked paid or failed one by one are left out. */
  partnerCount: number;
  amountMinor: number;
  currency: string;
  createdAt: number;
}

/**
 * One withdrawal paid on its own is a run too. When its money waits for the brand, the run says so, as a full run does:
 * only then can its invoice be paid, and only then is it on the brand's to-do list. Returns the run's status now.
 */
export async function recordSinglePayoutWaiting(
  db: Pick<D1Database, "prepare">,
  input: {
    orgId: string;
    batchId: string;
    executionMode: string;
    dispatch: { awaitingFunding?: boolean; merchantStripeInvoiceId?: string; results: Array<{ status: string }> };
  },
): Promise<string> {
  const outcome = input.dispatch.results[0]?.status;
  const waiting =
    input.dispatch.awaitingFunding || outcome === "awaiting_funding"
      ? "awaiting_funding"
      : input.executionMode === "manual_export" && outcome === "sent"
        ? "draft"
        : null;
  if (waiting) {
    await db
      .prepare(
        "UPDATE payout_batches SET status = ?, merchant_stripe_invoice_id = COALESCE(?, merchant_stripe_invoice_id) WHERE id = ? AND org_id = ? AND status = 'processing'",
      )
      .bind(waiting, input.dispatch.merchantStripeInvoiceId ?? null, input.batchId, input.orgId)
      .run();
  }
  const row = await db.prepare("SELECT status FROM payout_batches WHERE id = ? AND org_id = ?").bind(input.batchId, input.orgId).first<{ status: string }>();
  return row?.status ?? "processing";
}

export async function loadOpenPayoutRuns(
  db: Pick<D1Database, "prepare">,
  input: { orgId: string; envMode: string; programId: string | null; limit?: number },
): Promise<OpenPayoutRun[]> {
  const rows = await db
    .prepare(
      `SELECT pb.id, pb.program_id, pb.status, pb.execution_mode, pb.currency, pb.created_at,
              COUNT(DISTINCT pi.affiliate_id) AS partners, SUM(pi.amount_minor) AS open_minor
       FROM payout_batches pb
       JOIN payout_items pi ON pi.batch_id = pb.id AND pi.org_id = pb.org_id AND pi.status IN ('locked', 'sent')
       WHERE pb.org_id = ?1 AND pb.env_mode = ?2 AND (?3 IS NULL OR pb.program_id = ?3)
         AND (pb.status IN ('draft', 'awaiting_funding') OR (pb.status = 'processing' AND pb.execution_mode = 'manual_export'))
       GROUP BY pb.id ORDER BY pb.created_at DESC LIMIT ?4`,
    )
    .bind(input.orgId, input.envMode, input.programId, input.limit ?? 50)
    .all<{ id: string; program_id: string; status: string; execution_mode: string; currency: string; created_at: number; partners: number; open_minor: number }>();
  return rows.results.map((r) => ({
    batchId: r.id,
    programId: r.program_id,
    // A withdrawal approved before it was recorded as waiting still says `processing`; nobody but the brand pays it.
    status: r.status === "awaiting_funding" ? "awaiting_funding" : "draft",
    executionMode: r.execution_mode,
    partnerCount: Number(r.partners),
    amountMinor: Number(r.open_minor),
    currency: r.currency,
    createdAt: r.created_at,
  }));
}

/** What one program's Payouts page shows next to the list: partners who owe money back, and what was paid since a date. */
export async function loadPayoutFacts(
  db: D1Database,
  input: { orgId: string; envMode: string; programId: string; paidSinceMs: number },
): Promise<{
  overpaid: Array<{ affiliateId: string; displayName: string; referralHandle: string; payableMinor: number }>;
  paid: { sinceMs: number; amountMinor: number; partnerCount: number };
}> {
  const [overpaid, paid] = await Promise.all([
    db
      .prepare(
        `SELECT a.id, a.display_name, a.referral_handle, b.payable_minor
         FROM affiliate_balances_projection b JOIN affiliates a ON a.id = b.affiliate_id AND a.org_id = b.org_id AND a.env_mode = ?3
         WHERE b.org_id = ?1 AND b.program_id = ?2 AND COALESCE(b.env_mode, 'live') = ?3 AND b.payable_minor < 0
         ORDER BY b.payable_minor LIMIT 200`,
      )
      .bind(input.orgId, input.programId, input.envMode)
      .all<{ id: string; display_name: string; referral_handle: string; payable_minor: number }>(),
    // By when the money arrived, not by when the run was made. A payment that took longer than 90 days isn't looked for.
    db
      .prepare(
        `SELECT COALESCE(SUM(pi.amount_minor), 0) AS amount, COUNT(DISTINCT pi.affiliate_id) AS partners
         FROM payout_batches pb JOIN payout_items pi ON pi.batch_id = pb.id AND pi.org_id = pb.org_id AND pi.status = 'settled'
         WHERE pb.org_id = ?1 AND pb.program_id = ?2 AND pb.env_mode = ?3 AND pb.created_at >= ?4 - 7776000000 AND pi.settled_at >= ?4`,
      )
      .bind(input.orgId, input.programId, input.envMode, input.paidSinceMs)
      .first<{ amount: number; partners: number }>(),
  ]);
  return {
    overpaid: overpaid.results.map((r) => ({ affiliateId: r.id, displayName: r.display_name, referralHandle: r.referral_handle, payableMinor: r.payable_minor })),
    paid: { sinceMs: input.paidSinceMs, amountMinor: Number(paid?.amount ?? 0), partnerCount: Number(paid?.partners ?? 0) },
  };
}
