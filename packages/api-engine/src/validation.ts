import { readAppOffers } from "./app-offers.js";
import { CURRENCY_EXPONENTS, programBrandingErrors } from "@openfiliate/core";
export { zonedMidnightUtcMs } from "@openfiliate/core";

/**
 * Shared request validation for program settings and commission rules.
 *
 * Every write path (REST create, REST update, MCP) goes through these so the same bounds apply no
 * matter how a value arrives. Errors are returned as `{ field, message }` so API clients and agents
 * can point at the exact input to fix (RFC 9457 style `errors[]`).
 */
export interface FieldError {
  field: string;
  message: string;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function checkIntRange(errors: FieldError[], field: string, v: unknown, min: number, max: number, unit = ""): void {
  if (v === undefined || v === null) return;
  if (!isInt(v) || v < min || v > max) {
    errors.push({ field, message: `${field} must be an integer between ${min} and ${max}${unit ? ` ${unit}` : ""}` });
  }
}

function checkEnum(errors: FieldError[], field: string, v: unknown, allowed: readonly string[]): void {
  if (v === undefined || v === null) return;
  if (typeof v !== "string" || !allowed.includes(v)) {
    errors.push({ field, message: `${field} must be one of: ${allowed.join(", ")}` });
  }
}

/** Absolute http(s) URL with a real host. Returns the normalised string, or null when invalid. */
export function parseHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (!u.hostname || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function checkUrl(errors: FieldError[], field: string, v: unknown, { nullable }: { nullable: boolean }): void {
  if (v === undefined) return;
  if (v === null || v === "") {
    if (!nullable) errors.push({ field, message: `${field} is required` });
    return;
  }
  if (!parseHttpUrl(v)) errors.push({ field, message: `${field} must be a full http(s):// URL` });
}

export interface ProgramSettingsInput {
  name?: unknown;
  branding?: unknown;
  status?: unknown;
  currency?: unknown;
  primaryLandingUrl?: unknown;
  iosAppStoreUrl?: unknown;
  mobileOfferingKey?: unknown;
  appleOfferIdentifier?: unknown;
  googlePlayOfferId?: unknown;
  androidPlayStoreUrl?: unknown;
  cookieWindowDays?: unknown;
  holdWindowDays?: unknown;
  minPayoutMinor?: unknown;
  attributionModel?: unknown;
  couponVsClickPriority?: unknown;
  commissionBasis?: unknown;
  mlmTier2Mode?: unknown;
  mlmTier2RateBps?: unknown;
  allowReattributionAfterChurnDays?: unknown;
  postTerminationSunsetDays?: unknown;
  oneTimePurchasePolicy?: unknown;
  firstPurchaseWindowDays?: unknown;
  refundClawbackPolicy?: unknown;
  refundClawbackDays?: unknown;
  commissionReview?: unknown;
  defaultRateBps?: unknown;
  maxRecurringPayments?: unknown;
  maxRecurringDays?: unknown;
  termsMarkdown?: unknown;
  customDomain?: unknown;
  protectedSlugTerms?: unknown;
}

/**
 * Validates program settings. `partial` is used for PATCH (absent fields are left alone);
 * otherwise `name`, `primaryLandingUrl` are required.
 */
export function validateProgramSettings(body: ProgramSettingsInput, opts: { partial: boolean }): FieldError[] {
  const errors: FieldError[] = [];
  if (!opts.partial || body.name !== undefined) {
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
      errors.push({ field: "name", message: "name is required (1–120 characters)" });
    }
  }
  errors.push(...programBrandingErrors(body.branding));
  checkEnum(errors, "status", body.status, ["draft", "active", "paused", "archived"]);
  if (body.currency !== undefined && body.currency !== null) {
    const ccy = typeof body.currency === "string" ? body.currency.trim().toUpperCase() : "";
    if (!/^[A-Z]{3}$/.test(ccy) || !(ccy in CURRENCY_EXPONENTS)) {
      errors.push({ field: "currency", message: "currency must be a supported ISO 4217 code (e.g. USD, EUR, JPY)" });
    }
  }
  if (!opts.partial) checkUrl(errors, "primaryLandingUrl", body.primaryLandingUrl ?? "", { nullable: false });
  else checkUrl(errors, "primaryLandingUrl", body.primaryLandingUrl, { nullable: false });
  checkUrl(errors, "iosAppStoreUrl", body.iosAppStoreUrl, { nullable: true });
  checkUrl(errors, "androidPlayStoreUrl", body.androidPlayStoreUrl, { nullable: true });
  errors.push(...readAppOffers(body).errors);
  checkIntRange(errors, "cookieWindowDays", body.cookieWindowDays, 1, 3650, "days");
  checkIntRange(errors, "holdWindowDays", body.holdWindowDays, 0, 365, "days");
  checkIntRange(errors, "minPayoutMinor", body.minPayoutMinor, 0, 1_000_000_000, "minor units");
  checkEnum(errors, "attributionModel", body.attributionModel, ["last_touch", "first_touch"]);
  checkEnum(errors, "couponVsClickPriority", body.couponVsClickPriority, ["coupon_wins", "click_wins", "split_50_50"]);
  checkEnum(errors, "commissionBasis", body.commissionBasis, ["net_proceeds", "net_excl_tax", "gross"]);
  checkEnum(errors, "mlmTier2Mode", body.mlmTier2Mode, ["revenue_bps", "commission_share_bps"]);
  checkIntRange(errors, "mlmTier2RateBps", body.mlmTier2RateBps, 0, 10_000, "basis points");
  checkIntRange(errors, "allowReattributionAfterChurnDays", body.allowReattributionAfterChurnDays, 0, 3650, "days");
  checkIntRange(errors, "postTerminationSunsetDays", body.postTerminationSunsetDays, 0, 3650, "days");
  checkEnum(errors, "oneTimePurchasePolicy", body.oneTimePurchasePolicy, ["as_payment", "first_purchase_only", "exclude"]);
  checkIntRange(errors, "firstPurchaseWindowDays", body.firstPurchaseWindowDays, 1, 3650, "days");
  checkEnum(errors, "refundClawbackPolicy", body.refundClawbackPolicy, ["always", "until_paid", "within_days"]);
  checkIntRange(errors, "refundClawbackDays", body.refundClawbackDays, 1, 3650, "days");
  checkEnum(errors, "commissionReview", body.commissionReview, ["auto", "first_sale", "all"]);
  if (body.refundClawbackPolicy === "within_days" && (body.refundClawbackDays === undefined || body.refundClawbackDays === null)) {
    errors.push({
      field: "refundClawbackDays",
      message: "refundClawbackDays is required with refundClawbackPolicy \"within_days\" (days after the sale during which refunds take back commission)",
    });
  }
  checkIntRange(errors, "defaultRateBps", body.defaultRateBps, 0, 10_000, "basis points");
  checkIntRange(errors, "maxRecurringPayments", body.maxRecurringPayments, 1, 1200);
  checkIntRange(errors, "maxRecurringDays", body.maxRecurringDays, 1, 3650, "days");
  if (body.termsMarkdown !== undefined && body.termsMarkdown !== null) {
    if (typeof body.termsMarkdown !== "string" || body.termsMarkdown.length > 100_000) {
      errors.push({ field: "termsMarkdown", message: "termsMarkdown must be text of at most 100,000 characters" });
    }
  }
  if (body.protectedSlugTerms !== undefined && body.protectedSlugTerms !== null) {
    const ok =
      Array.isArray(body.protectedSlugTerms) &&
      body.protectedSlugTerms.length <= 50 &&
      body.protectedSlugTerms.every((t) => typeof t === "string" && /^[a-z0-9][a-z0-9 _-]{1,39}$/i.test(t.trim()));
    if (!ok) {
      errors.push({
        field: "protectedSlugTerms",
        message: "protectedSlugTerms must be up to 50 words of 2–40 letters, digits, spaces, - or _",
      });
    }
  }
  if (body.customDomain !== undefined && body.customDomain !== null && body.customDomain !== "") {
    const d = typeof body.customDomain === "string" ? body.customDomain.trim().toLowerCase() : "";
    if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(d)) {
      errors.push({ field: "customDomain", message: "customDomain must be a hostname such as partners.example.com" });
    }
  }
  return errors;
}

export interface CommissionRuleInput {
  scopeType?: unknown;
  calcType?: unknown;
  initialRateBps?: unknown;
  renewalRateBps?: unknown;
  flatAmountMinor?: unknown;
  recurrenceMode?: unknown;
  maxRecurringPayments?: unknown;
  maxRecurringDays?: unknown;
  recurrenceCapMonths?: unknown;
  maxCommissionPerCustomerMinor?: unknown;
  laterRateBps?: unknown;
  laterRateAfterDays?: unknown;
  minCustomerRevenueMinor?: unknown;
  maxCommissionPerPartnerMinor?: unknown;
  priority?: unknown;
}

export function validateCommissionRule(body: CommissionRuleInput): FieldError[] {
  const errors: FieldError[] = [];
  // `affiliate` is accepted as an alias of `affiliate_override` by the route.
  checkEnum(errors, "scopeType", body.scopeType, ["program_default", "group", "sku", "affiliate_override", "affiliate"]);
  checkEnum(errors, "calcType", body.calcType, ["percentage", "flat", "hybrid"]);
  checkIntRange(errors, "initialRateBps", body.initialRateBps, 0, 10_000, "basis points");
  checkIntRange(errors, "renewalRateBps", body.renewalRateBps, 0, 10_000, "basis points");
  checkIntRange(errors, "flatAmountMinor", body.flatAmountMinor, 0, 100_000_000, "minor units");
  checkEnum(errors, "recurrenceMode", body.recurrenceMode, ["one_time", "recurring_capped", "recurring_lifetime"]);
  checkIntRange(errors, "maxRecurringPayments", body.maxRecurringPayments, 1, 1200);
  checkIntRange(errors, "maxRecurringDays", body.maxRecurringDays, 1, 3650, "days");
  checkIntRange(errors, "recurrenceCapMonths", body.recurrenceCapMonths, 1, 120, "months");
  checkIntRange(errors, "maxCommissionPerCustomerMinor", body.maxCommissionPerCustomerMinor, 0, 1_000_000_000, "minor units");
  checkIntRange(errors, "laterRateBps", body.laterRateBps, 0, 10_000, "basis points");
  checkIntRange(errors, "laterRateAfterDays", body.laterRateAfterDays, 1, 3650, "days");
  checkIntRange(errors, "minCustomerRevenueMinor", body.minCustomerRevenueMinor, 0, 1_000_000_000, "minor units");
  checkIntRange(errors, "maxCommissionPerPartnerMinor", body.maxCommissionPerPartnerMinor, 1, 100_000_000_000, "minor units");
  checkIntRange(errors, "priority", body.priority, -1000, 1000);
  return errors;
}

/** Checks a later rate against the rule it would be saved on (a PATCH may send only part of it). */
export function validateLaterRate(rule: {
  calcType: string;
  recurrenceMode: string;
  maxRecurringDays: number | null;
  laterRateBps: number | null;
  laterRateAfterDays: number | null;
}): FieldError[] {
  if (rule.laterRateBps == null && rule.laterRateAfterDays == null) return [];
  if (rule.laterRateBps == null || rule.laterRateAfterDays == null) {
    const field = rule.laterRateBps == null ? "laterRateBps" : "laterRateAfterDays";
    return [{ field, message: "laterRateBps and laterRateAfterDays go together: set both, or set both to null" }];
  }
  if (rule.calcType === "flat") return [{ field: "laterRateBps", message: "A later rate needs a percentage commission" }];
  if (rule.recurrenceMode === "one_time") return [{ field: "laterRateBps", message: "A later rate needs a commission on more than the first payment" }];
  if (rule.recurrenceMode === "recurring_capped" && rule.maxRecurringDays != null && rule.laterRateAfterDays >= rule.maxRecurringDays) {
    return [{ field: "laterRateAfterDays", message: "The later rate would start after the commission has ended" }];
  }
  return [];
}

/** Standard 400 body for validation failures: stable code, readable message, per-field detail. */
export function validationErrorBody(errors: FieldError[]): {
  error: { code: string; message: string; errors: FieldError[] };
} {
  return {
    error: {
      code: "validation_failed",
      message: errors.map((e) => e.message).join("; "),
      errors,
    },
  };
}

/** US ABA routing number: 9 digits with the 3-7-1 weighted checksum. */
export function isValidAbaRoutingNumber(routing: string): boolean {
  if (!/^\d{9}$/.test(routing)) return false;
  const d = routing.split("").map(Number);
  const sum = 3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!);
  return sum % 10 === 0;
}

/** IBAN per ISO 13616: country code, check digits, BBAN; validated with the mod-97 rule. */
export function isValidIban(raw: string): boolean {
  const iban = raw.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const v = ch >= "A" && ch <= "Z" ? (ch.charCodeAt(0) - 55).toString() : ch;
    for (const digit of v) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

export const PARTNER_PAYOUT_METHODS = [
  "stripe_connect",
  "wise",
  "paypal",
  "crypto_usdc",
  "ach",
  "wire",
  "stripe_customer_credit",
  "manual",
] as const;

/**
 * Format checks for a partner payout destination, so typos are caught when the partner saves it
 * rather than when a transfer bounces weeks later. Returns an error message or null.
 */
export function validatePayoutDestinationFormat(method: string, destination: string): string | null {
  const dest = destination.trim();
  if (dest.length > 256) return "Payout destination is too long";
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dest);
  if (method === "paypal" && !isEmail) return "PayPal destination must be a valid email address";
  if (method === "wise" && !isEmail && !/^\d{5,12}$/.test(dest) && !isValidIban(dest)) {
    return "Wise destination must be the email on your Wise account, a Wise recipient ID, or an IBAN";
  }
  if (method === "ach") {
    // Accepted shapes: "routing:account" or "routing account" (optionally prefixed with ach:).
    const bare = dest.replace(/^ach:/i, "");
    const m = /^(\d{9})[\s:/-]+(\d{4,17})$/.exec(bare);
    if (!m) return "Enter your 9-digit routing number and account number, e.g. 021000021:123456789";
    if (!isValidAbaRoutingNumber(m[1]!)) return "That routing number is not valid — please check it";
  }
  if (method === "wire") {
    const bare = dest.replace(/\s+/g, "");
    const looksLikeIban = /^[A-Za-z]{2}\d{2}/.test(bare);
    if (looksLikeIban ? !isValidIban(bare) : !/^[A-Za-z0-9 .:/,-]{8,256}$/.test(dest)) {
      return looksLikeIban ? "That IBAN is not valid — please check it" : "Enter your IBAN, or your bank account and SWIFT/BIC details";
    }
  }
  return null;
}

/** Validates the tax-year and time-zone query parameters of tax reports. */
export function parseTaxReportParams(
  rawYear: string | undefined,
  rawTimeZone: string | undefined,
): { taxYear: number; timeZone: string } | { error: string; field: "year" | "timeZone" } {
  const nowYear = new Date().getUTCFullYear();
  const taxYear = rawYear === undefined || rawYear === "" ? nowYear : Number(rawYear);
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > nowYear + 1) {
    return { error: `year must be a calendar year between 2000 and ${nowYear + 1}`, field: "year" };
  }
  const timeZone = (rawTimeZone ?? "").trim() || "America/New_York";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(0);
  } catch {
    return { error: "timeZone must be an IANA time zone such as America/New_York", field: "timeZone" };
  }
  return { taxYear, timeZone };
}

/**
 * A brand-entered custom domain as a bare public hostname ("partners.acme.com"), or null when it is
 * anything else: a scheme, path, port, credentials, an IP address, localhost or an internal name.
 * Partner emails and links are only ever built on a value that passed this check.
 */
export function normalizeCustomHostname(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const host = raw.trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.length > 253) return null;
  const labels = host.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  const tld = labels[labels.length - 1]!;
  // A numeric last label means an IPv4 address (or a dotted number), never a public hostname.
  if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return null;
  if (["localhost", "local", "internal", "intranet", "lan", "home", "corp", "invalid", "test", "example", "onion", "arpa"].includes(tld)) {
    return null;
  }
  return host;
}
