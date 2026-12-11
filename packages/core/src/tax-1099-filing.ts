/**
 * US Form 1099-NEC e-filing: the pure rules (no I/O). The routes live in
 * `api-engine/src/tax-1099-filing-routes.ts`, the e-file provider clients in `tax-1099-providers.ts`.
 *
 * Rules and assumptions (tax year 2026 onward; sources in the docs article "tax-compliance"):
 * - Box 1 threshold: $2,000 for payments made after Dec 31, 2025 (P.L. 119-21 §70433, IRC §6041A(a)),
 *   $600 before; indexed for inflation from 2027 (until the IRS publishes the indexed amount the
 *   $2,000 floor is used: filing a form under a slightly higher indexed threshold is allowed).
 *   Any Box 4 backup withholding requires a form whatever the amount.
 * - Cash basis: a payment counts in the calendar year it was made (settled) in the payer's time zone.
 * - Foreign currency payments are converted to USD at the platform's reference rate (consistent
 *   method; the brand can correct Box 1 before filing).
 * - Payments made through a third-party settlement organization (PayPal, Stripe Connect) are
 *   reported by that organization on Form 1099-K, not by the payer on 1099-NEC (Treas. Reg.
 *   §1.6041-1(a)(1)(iv), Instructions for Forms 1099-MISC and 1099-NEC): they are left out of Box 1
 *   and flagged so the brand can review them.
 * - Corporations (C/S corporations and LLCs taxed as one) are generally exempt.
 * - Non-US partners (W-8BEN / W-8BEN-E) are not reported on 1099-NEC; Form 1042-S is out of scope.
 * - The brand is the payer and filer; OpenFiliate only transmits through the e-file provider.
 */
import { convertCurrencyMinor, getFederal1099NecThresholdUsdMinor, resolveFxRateMicros } from "./money.js";

/** Payout rails whose payments a third-party settlement organization reports on Form 1099-K. */
export const TPSO_1099K_RAILS: readonly string[] = ["paypal", "stripe_connect"];

export function isTpso1099kRail(rail: string | null | undefined): boolean {
  return TPSO_1099K_RAILS.includes(String(rail ?? "").toLowerCase());
}

/** IRS Box 1 reporting threshold for payments made in `taxYear`, in US cents. */
export function get1099NecFilingThresholdUsdMinor(taxYear: number): number {
  return getFederal1099NecThresholdUsdMinor(taxYear);
}

export interface Settled1099Payment {
  currency: string;
  amountMinor: number;
  taxWithheldMinor: number;
  rail: string;
}

export interface Aggregated1099Amounts {
  /** Box 1 (nonemployee compensation) in US cents: settled payments outside 1099-K rails. */
  box1UsdMinor: number;
  /** Box 4 (federal income tax withheld) in US cents, all rails. */
  box4UsdMinor: number;
  /** Paid through PayPal / Stripe Connect (reported on 1099-K by them), in US cents. */
  tpsoUsdMinor: number;
  /** Currencies the payments were made in (upper case, sorted). */
  currencies: string[];
  /** Currencies without a known USD rate (their payments are left out and flagged). */
  unconvertibleCurrencies: string[];
}

/**
 * Sums one payee's settled payments for a year into USD, by currency first (each currency is
 * converted once, so rounding never accumulates per payment).
 */
export function aggregate1099PaymentsUsd(payments: readonly Settled1099Payment[]): Aggregated1099Amounts {
  const byCcy = new Map<string, { direct: number; withheld: number; tpso: number }>();
  for (const p of payments) {
    const ccy = (p.currency || "USD").trim().toUpperCase();
    const cur = byCcy.get(ccy) ?? { direct: 0, withheld: 0, tpso: 0 };
    const amount = Math.max(0, Math.round(Number(p.amountMinor) || 0));
    if (isTpso1099kRail(p.rail)) cur.tpso += amount;
    else cur.direct += amount;
    cur.withheld += Math.max(0, Math.round(Number(p.taxWithheldMinor) || 0));
    byCcy.set(ccy, cur);
  }
  const out: Aggregated1099Amounts = { box1UsdMinor: 0, box4UsdMinor: 0, tpsoUsdMinor: 0, currencies: [], unconvertibleCurrencies: [] };
  for (const [ccy, v] of [...byCcy.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    out.currencies.push(ccy);
    let rate: number;
    try {
      rate = resolveFxRateMicros(ccy, "USD");
    } catch {
      out.unconvertibleCurrencies.push(ccy);
      continue;
    }
    const usd = (minor: number) => (ccy === "USD" ? minor : convertCurrencyMinor(minor, ccy, "USD", rate));
    out.box1UsdMinor += usd(v.direct);
    out.box4UsdMinor += usd(v.withheld);
    out.tpsoUsdMinor += usd(v.tpso);
  }
  return out;
}

/** Why a partner is (not) on the 1099-NEC filing list. One status per partner, most blocking first. */
export type Tax1099RecipientStatus =
  | "eligible"
  | "below_threshold"
  | "missing_w9"
  | "w9_not_verified"
  | "missing_tin"
  | "invalid_tin"
  | "incomplete_address"
  | "foreign_not_reportable"
  | "exempt_corporation"
  | "tpso_only"
  | "excluded_by_brand"
  | "currency_unconvertible";

export interface Tax1099ClassifyInput {
  box1UsdMinor: number;
  box4UsdMinor: number;
  tpsoUsdMinor: number;
  /** Workspace-wide Box 1 total for this payee (the threshold is per payer, not per program). */
  payerWideBox1UsdMinor?: number;
  thresholdUsdMinor: number;
  unconvertibleCurrencies?: string[];
  taxFormType: string | null;
  taxStatus: string | null;
  countryCode: string | null;
  entityType: string | null;
  llcTaxClassification: string | null;
  /** A full TIN is stored (encrypted); only its validity is passed in, never the value. */
  hasFullTin: boolean;
  tinValid?: boolean;
  addressComplete: boolean;
  excludedByBrand?: boolean;
}

export interface Tax1099Classification {
  status: Tax1099RecipientStatus;
  /** A 1099-NEC is required for this partner (whether or not it can be filed yet). */
  reportable: boolean;
  /** Ready to file now. */
  fileable: boolean;
  /** Extra flags shown next to the status. */
  flags: Array<"tpso_payments_excluded" | "backup_withholding" | "currency_unconvertible">;
}

export function isCorporateExemptPayee(entityType: string | null | undefined, llcTaxClassification: string | null | undefined): boolean {
  const e = String(entityType ?? "").toLowerCase();
  const llc = String(llcTaxClassification ?? "").toUpperCase();
  return e === "corporation" || e === "c_corporation" || e === "s_corporation" || (e === "llc" && (llc === "C" || llc === "S"));
}

export function classify1099Recipient(i: Tax1099ClassifyInput): Tax1099Classification {
  const flags: Tax1099Classification["flags"] = [];
  if (i.tpsoUsdMinor > 0) flags.push("tpso_payments_excluded");
  if (i.box4UsdMinor > 0) flags.push("backup_withholding");
  if ((i.unconvertibleCurrencies ?? []).length > 0) flags.push("currency_unconvertible");
  const form = String(i.taxFormType ?? "").toUpperCase();
  const country = String(i.countryCode ?? "").toUpperCase();
  const done = (status: Tax1099RecipientStatus, reportable: boolean): Tax1099Classification => ({
    status,
    reportable,
    fileable: status === "eligible",
    flags,
  });
  if (form === "W8BEN" || form === "W8BENE" || form === "DAC7" || (country !== "" && country !== "US")) {
    return done("foreign_not_reportable", false);
  }
  const amountForThreshold = Math.max(i.box1UsdMinor, i.payerWideBox1UsdMinor ?? 0);
  const withheld = i.box4UsdMinor > 0;
  if (i.box1UsdMinor <= 0 && !withheld) {
    if (i.tpsoUsdMinor > 0) return done("tpso_only", false);
    if ((i.unconvertibleCurrencies ?? []).length > 0) return done("currency_unconvertible", false);
    return done("below_threshold", false);
  }
  // Backup withholding must be reported even for a corporation that failed to certify.
  if (!withheld && isCorporateExemptPayee(i.entityType, i.llcTaxClassification)) return done("exempt_corporation", false);
  if (!withheld && amountForThreshold < i.thresholdUsdMinor) return done("below_threshold", false);
  if (i.excludedByBrand) return done("excluded_by_brand", true);
  if (form !== "W9") return done("missing_w9", true);
  if (i.taxStatus !== "verified") return done("w9_not_verified", true);
  if (!i.hasFullTin) return done("missing_tin", true);
  if (i.tinValid === false) return done("invalid_tin", true);
  if (!i.addressComplete) return done("incomplete_address", true);
  return done("eligible", true);
}

// ---------------------------------------------------------------------------------------------
// TINs: only ever shown as the last 4 digits.
// ---------------------------------------------------------------------------------------------

/** "***-**-1234" for a last-4 (or any longer string: only its last 4 digits are kept). */
export function maskTinLast4(value: string | null | undefined): string | null {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length < 4) return null;
  return `***-**-${digits.slice(-4)}`;
}

/** The 9 digits of a US SSN/ITIN/EIN, or null. */
export function normalizeUsTin(raw: string | null | undefined): string | null {
  const digits = String(raw ?? "").replace(/[\s-]/g, "");
  return /^\d{9}$/.test(digits) ? digits : null;
}

const INVALID_EIN_PREFIXES = new Set(["00", "07", "08", "09", "17", "18", "19", "28", "29", "49", "69", "70", "78", "79", "89", "96", "97"]);

/** Structural check (no IRS lookup): SSN/ITIN area, group and serial, or a valid EIN prefix. */
export function isPlausibleUsTin(digits: string, type: "SSN" | "EIN"): boolean {
  if (!/^\d{9}$/.test(digits)) return false;
  if (/^(\d)\1{8}$/.test(digits) || digits === "123456789") return false;
  if (type === "EIN") return !INVALID_EIN_PREFIXES.has(digits.slice(0, 2));
  const area = digits.slice(0, 3);
  // 9xx areas are ITINs (valid with the middle group 50-65, 70-88, 90-92, 94-99).
  if (area.startsWith("9")) {
    const g = Number(digits.slice(3, 5));
    return (g >= 50 && g <= 65) || (g >= 70 && g <= 88) || (g >= 90 && g <= 92) || (g >= 94 && g <= 99);
  }
  return area !== "000" && area !== "666" && digits.slice(3, 5) !== "00" && digits.slice(5) !== "0000";
}

export function formatUsTin(digits: string, type: "SSN" | "EIN"): string {
  return type === "EIN" ? `${digits.slice(0, 2)}-${digits.slice(2)}` : `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

/** Replaces anything that looks like a full SSN/EIN in provider text before it is stored or shown. */
export function redactTins(text: string): string {
  return text.replace(/\b\d{3}-?\d{2}-?\d{4}\b|\b\d{2}-\d{7}\b/g, (m) => `***-**-${m.replace(/\D/g, "").slice(-4)}`);
}

/** Individual payees default to an SSN, every other W-9 entity type to an EIN (the brand can change it). */
export function defaultTinType(entityType: string | null | undefined): "SSN" | "EIN" {
  const e = String(entityType ?? "individual").toLowerCase();
  return e === "individual" || e === "" ? "SSN" : "EIN";
}

// ---------------------------------------------------------------------------------------------
// Names and addresses
// ---------------------------------------------------------------------------------------------

export const US_STATE_CODES: ReadonlySet<string> = new Set(
  (
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY " +
    "AS GU MP PR VI AA AE AP"
  ).split(" "),
);

export interface UsPostalAddress {
  address1: string;
  address2?: string | null;
  city: string;
  state: string;
  zip: string;
}

export function isCompleteUsAddress(a: Partial<UsPostalAddress> | null | undefined): a is UsPostalAddress {
  return Boolean(
    a &&
      String(a.address1 ?? "").trim().length >= 3 &&
      String(a.city ?? "").trim().length >= 2 &&
      US_STATE_CODES.has(String(a.state ?? "").trim().toUpperCase()) &&
      /^\d{5}(-\d{4})?$/.test(String(a.zip ?? "").trim()),
  );
}

/**
 * Best-effort split of the single address line a W-9 collects ("12 Main St, Apt 4, Springfield, IL 62704")
 * into the parts a 1099 needs. Returns null when the state and ZIP can't be found.
 */
export function parseUsAddressLine(line: string | null | undefined): UsPostalAddress | null {
  const raw = String(line ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return null;
  const m = /^(.*?)[,\s]+([A-Za-z]{2})[,\s]+(\d{5}(?:-\d{4})?)(?:[,\s]+(?:US|USA|United States))?$/i.exec(raw);
  if (!m) return null;
  const state = m[2]!.toUpperCase();
  if (!US_STATE_CODES.has(state)) return null;
  const parts = m[1]!.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const city = parts.pop()!;
  const address1 = parts.shift()!;
  const address2 = parts.length ? parts.join(", ") : null;
  return { address1, address2, city, state, zip: m[3]! };
}

/** "Maria J. Garcia Jr." -> first/middle/last/suffix (the last word is the last name). */
export function splitIndividualName(full: string): { first: string; middle: string | null; last: string; suffix: string | null } {
  const words = full.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  let suffix: string | null = null;
  if (words.length > 2 && /^(jr|sr|ii|iii|iv|v)\.?$/i.test(words[words.length - 1]!)) suffix = words.pop()!.replace(/\.$/, "");
  if (words.length === 1) return { first: words[0]!, middle: null, last: words[0]!, suffix };
  const first = words.shift() ?? "";
  const last = words.pop() ?? "";
  return { first, middle: words.length ? words.join(" ") : null, last, suffix };
}

// ---------------------------------------------------------------------------------------------
// Dates, keys and provider statuses
// ---------------------------------------------------------------------------------------------

/**
 * Due date (to recipients and to the IRS) of Form 1099-NEC for `taxYear`: January 31 of the next
 * year, moved to the next business day when it falls on a weekend (federal holidays are not checked
 * because none falls on Jan 31 – Feb 2). Returns "YYYY-MM-DD".
 */
export function form1099NecDueDate(taxYear: number): string {
  const d = new Date(Date.UTC(taxYear + 1, 0, 31));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Deterministic idempotency key of one filing attempt (never time-based). */
export function tax1099FilingKey(parts: {
  programId: string;
  taxYear: number;
  affiliateId: string;
  envMode: string;
  kind: "original" | "correction";
  attempt: number;
}): string {
  return ["t1099", parts.kind, parts.envMode, parts.programId, parts.taxYear, parts.affiliateId, parts.attempt].join(":");
}

export type Tax1099FilingStatus =
  | "queued"
  | "created"
  | "transmitted"
  | "sent_to_agency"
  | "accepted"
  | "accepted_with_errors"
  | "rejected"
  | "failed";

/** Statuses after which a new original form for the same partner and year is allowed. */
export const TAX_1099_RETRYABLE_STATUSES: ReadonlySet<Tax1099FilingStatus> = new Set(["rejected", "failed"]);
/** Statuses that are still moving at the provider (polled on refresh). */
export const TAX_1099_OPEN_STATUSES: ReadonlySet<Tax1099FilingStatus> = new Set(["created", "transmitted", "sent_to_agency"]);
/** Statuses after which a correction can be filed. */
export const TAX_1099_CORRECTABLE_STATUSES: ReadonlySet<Tax1099FilingStatus> = new Set(["accepted", "accepted_with_errors"]);

/** Maps a provider's federal status word to ours (unknown words keep the previous status). */
export function normalizeProviderFilingStatus(raw: string | null | undefined, previous: Tax1099FilingStatus): Tax1099FilingStatus {
  switch (String(raw ?? "").trim().toUpperCase()) {
    case "CREATED":
      return "created";
    case "TRANSMITTED":
      return "transmitted";
    // A rejected form that was edited at the provider but not sent again: still rejected here.
    case "YET_TO_RETRANSMIT":
      return "rejected";
    case "SENT_TO_AGENCY":
      return "sent_to_agency";
    case "ACCEPTED":
      return "accepted";
    case "ACCEPTED_WITH_ERRORS":
      return "accepted_with_errors";
    case "REJECTED":
      return "rejected";
    default:
      return previous;
  }
}

/** Dollars as the providers expect them (a number with 2 decimals) from US cents. */
export function usdMinorToDollars(minor: number): number {
  return Math.round(minor) / 100;
}
