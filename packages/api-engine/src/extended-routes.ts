import { PLATFORM_CANNOT_PAY_ERROR, platformCannotPay } from "./platform-rails.js";
import { loadFailedPayouts, loadOpenPayoutRuns, recordSinglePayoutWaiting, loadPayoutFacts, MAX_PARTNERS_PER_RUN } from "./payout-readiness.js";
import { loadTrackingIssues } from "./tracking-issues.js";
import { readAppOffers } from "./app-offers.js";
import { minorToDecimalString } from "./partner-postbacks.js";
import { buildPage, decodeCursor, encodeCursor, keysetClause, orderSearchClause, parseListFilters, parsePageRequest, withPartnerNames } from "./pagination.js";
import type { Context, Hono } from "hono";
import {
  brandMfaPendingCookie,
  brandTwoFactorEnabled,
  brandTwoFactorPolicyBlock,
  createOpenFiliateAuth,
  getWorkspaceRequiresTwoFactor,
  interceptBetterAuthSignInForTwoFactor,
  proveBetterAuthEmail,
  signBrandMfaPending,
} from "@openfiliate/auth";
import { afterBrandSignIn } from "./brand-sign-in-alert.js";
import { loadInviteTerms, loadPartnerEmailBrand } from "./partner-email-brand.js";
import { registerBrandAccountSecurityRoutes } from "./brand-account-security-routes.js";
import { isReservedPartnerHandle, insertDefaultReferralLink, isShortSlugUnavailable, SHORT_LINK_ON_SQL, SHORT_LINKS_OFF, shortLinksOff } from "./short-slugs.js";
import { tenantContextForOrg } from "./tenant-context.js";
import { SIGNUP_PREVIEW_SCOPE } from "./landing-page-routes.js";
import { publicDefaultRule } from "./public-terms.js";
import { allowEmailAgain, recordEmailOptOut, renderEmailOptOutPage } from "./email-optouts.js";
import { fillBodyProgram, fillProgramFromKey, portalJoinUrl, programRefFromInput, resolvePortalProgramRef, resolveProgramRef, withLinkParams, withPortalProgram } from "./program-ref.js";
import {
  isEdgeRequest,
  parseLandingPage,
  partnerSenderName,
  partnerDisplayNameError,
  merchantPartnerDisplayNameError,
  sanitizePartnerDisplayName,
  commissionMonthsToDays,
  commissionTermsOf,
  describeCommissionTerms,
  toCommissionRule,
  describeInviteOffer,
  renderPartnerAnnouncementEmail,
  renderPartnerEmailVerificationEmail,
  renderPartnerInvitationEmail,
  renderPasswordResetEmail,
  renderWithdrawalDeclinedEmail,
  taxYearBoundsMs,
  taxYearOf,
  buildPayoutLockLines,
  buildPayoutSettleLines,
  buildPayoutUnlockLines,
  convertCurrencyMinor,
  CORE_LOCALE_CONFIG,
  createApiKey,
  createId,
  decryptField,
  decryptStoredField,
  denormalizeIsoMinorToProcessorMinor,
  encodeQrMatrix,
  encryptField,
  escapeCsvCell,
  escapeHtml,
  extractIpSubnet,
  formatLocalizedMoney,
  formatMinorCurrency,
  moneyAmountInputError,
  generateBrandThemeTokens,
  getCurrencyMinorExponent,
  getEnabledLocales,
  loadPayeeTaxStanding,
  getFederal1099NecThresholdUsdMinor,
  hashPassword,
  hmacSha256Hex,
  isLoopbackHostname,
  isSafePublicHttpUrl,
  isValidOrgRole,
  normalizeCouponCode,
  normalizeEmail,
  normalizeLocale,
  parseCustomI18nOverridesJson,
  assessApplicantRisk,
  type ApplicantRiskFlag,
  renderApplicationReceivedEmail,
  renderBriefApplicationDecisionEmail,
  renderProgramStatusChangedEmail,
  renderPayoutDestinationChangedEmail,
  renderStripeAccountLinkProposedEmail,
  renderTaxFormActionRequiredEmail,
  resolveFxRateMicros,
  resolveRequestLocale,
  sanitizeCustomCssSafe,
  sanitizeExternalHttpUrl,
  sha256Hex,
  signPayloadToken,
  timingSafeEqualString,
  validateScopesForRole,
  verifyPassword,
  verifyPayloadToken,
  EMAIL_CATEGORY_LABELS,
  EMAIL_UNSUBSCRIBE_TOKEN_SCOPE,
  isPartnerEmailCategory,
  parseEarningsAlertMinimum,
  serializeEmailPreferences,
  mergeEmailPreferences,
  parseEmailPreferences,
  PARTNER_EMAIL_CATEGORIES,
  type OpenFiliatePorts,
  type OrgRole,
  type RbacPermission,
  type TenantContext,
  isFreemailDomain,
  isNonOrganisationEmailDomain,
  systemTenantContext,
  brandTermsFor,
  parseProtectedSlugTerms,
  partnerSlugPolicyError,
  summarizePayoutDestination,
  portalSessionRevoked,
  nullIfMissingSchema,
  appStoreOf,
  defaultLinkMode,
  partnerShareUrl,
  effectiveBuyerDiscountLabel,
  resolveBuyerDiscountEdit,
  consoleLink,
  searchText,
  sqlStartsWith,
} from "@openfiliate/core";
import { couponCodeInOtherProgram, isOwnCreativeFileKey, pickProgram, programPickProblem, type AffiliateRow, type CommissionRuleRow, type CouponRow, type ProgramRow } from "@openfiliate/db";
import { eventStreamPermissionsOf, redactWebhookDeliveryRow } from "./event-stream-routes.js";
import {
  createStripeConnectOnboardingSession,
  verifyStripeConnectedAccount,
  DEFAULT_PAYOUT_SETTINGS,
  fetchStripeAccountPayoutsEnabled,
  partnerFacingPayoutFailure,
  payoutMethodDisplayName,
  isValidUsdcWalletAddress,
  StripePromoSyncClient,
  testPayPalPayoutProvider,
  testStripePayoutProvider,
  testWisePayoutProvider,
  verifyAndParsePayoutWebhook,
  USDC_WEBHOOK_PROVIDERS,
} from "@openfiliate/integrations";
import {
  authenticateMerchantRequest,
  checkAuthRateLimit,
  hasActorPermission,
  readBoundedRequestText,
  readCookieValue,
  requireSigningSecret,
  type AuthenticatedActor,
  type ExternalAuthResult,
} from "./auth.js";
import { checkPayoutExecutionModePlan, type PayoutExecutionMode } from "./program-create.js";
import { authenticatePortalAffiliate, describePayoutSetup, isPartnerWhoLeftProgram, maskPayoutDestination, partnerVisibleRows, sanitizeTaxProfileRow, taxProfileForSession } from "./routes.js";
import {
  parseTaxReportParams,
  zonedMidnightUtcMs,
  PARTNER_PAYOUT_METHODS,
  parseHttpUrl,
  validateCommissionRule,
  validateLaterRate,
  validatePayoutDestinationFormat,
  validateProgramSettings,
  validationErrorBody,
  normalizeCustomHostname,
} from "./validation.js";
import { CLICK_RETENTION_DEFAULT_MONTHS, CLICK_RETENTION_MAX_MONTHS, CLICK_RETENTION_MIN_MONTHS, isSafeOutboundWebhookUrl, type EngineBindings, type OpenFiliateService } from "./service.js";
import { announcePendingPartnerApplication, containsLink, isHousePromoCode, partnerSuppliedApplicationAnswers, preferredCouponCodeTakenError } from "./partner-application.js";
import { loadConversionPaths, loadCustomerJourney, recordCustomerEvent } from "./journey-store.js";
import { FUNNEL_GROUPS, loadFunnel,
  loadProgramComparison, loadReportPrograms, loadTrackingHealth, periodBefore, type FunnelGroupBy } from "./analytics-store.js";

export interface ExtendedRouteHelpers {
  initRequest: (req: Request) => Promise<{
    ctx: TenantContext;
    db: D1Database;
    bindings: EngineBindings;
    ports: OpenFiliatePorts;
    service: OpenFiliateService;
  }>;
  /** The program the request's custom domain is bound to; null on a shared address. */
  boundPortalProgram: (req: Request) => Promise<string | null>;
  /** See `CreateEngineOptions.programsKeptSeparate`. */
  programsKeptSeparate: (orgId: string) => Promise<boolean>;
  externalAuthVerifier?: (request: Request, orgId: string) => Promise<ExternalAuthResult>;
  isDefaultSharedOrg?: (orgId: string) => boolean;
  /** See `CreateEngineOptions.multiTenant`. */
  multiTenant?: boolean;
  verifyExternalTaxGrant?: (request: Request, affiliateId: string, orgId: string) => Promise<boolean>;
  validateShortLinkDestination?: (
    url: URL,
    ctx: TenantContext,
    request: Request,
  ) => Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  validatePartnerSignup?: (input: {
    email: string;
    displayName: string;
    request: Request;
    ctx: TenantContext;
  }) => Promise<{ ok: true } | { ok: false; status?: 400 | 403 | 429; code: string; message: string }>;
  delegatedTeamManagement?: {
    inviteCode?: string;
    inviteMessage?: string;
    setupDisabledCode?: string;
    setupDisabledMessage?: string;
  };
  resolveSdkKeyContext?: (
    req: Request,
    db: D1Database,
    ctx: TenantContext,
    bodyProgramId?: string,
  ) => Promise<
    | { ok: true; ctx: TenantContext; programId?: string; keyType?: "publishable" | "secret" }
    | { ok: false; status: 401 | 403; code: string; message: string }
  >;
  setAuthenticatedActor?: (req: Request, actor: AuthenticatedActor) => void;
  getAuthenticatedActor?: (req: Request) => AuthenticatedActor | undefined;
}

/** For audit entries of an edit: the stored values of the fields the request changes, under the request's names. */
export function valuesBefore(body: object, row: object): Record<string, unknown> {
  const stored = row as Record<string, unknown>;
  const before: Record<string, unknown> = {};
  for (const key of Object.keys(body)) {
    const column = key.replace(/[A-Z]/g, (ch) => `_${ch.toLowerCase()}`);
    if (column in stored) before[key] = stored[column];
    else if (`${column}_json` in stored) before[key] = stored[`${column}_json`];
  }
  return before;
}

/**
 * A store-credit payout whose failure reason says the store definitely refused it (no coupon or
 * gift card exists), so its balance may go back without the brand confirming a deletion.
 */
export function isDefiniteStoreCreditRejection(failureReason: string | null | undefined): boolean {
  return /^(shopify_rejected|woocommerce_rejected|store_credit_rejected|woocommerce_coupon_sync_failed|ledger_lock_failed)\b/.test(
    String(failureReason ?? ""),
  );
}

/** A payout-request row as merchants see it: the destination is always a masked summary. */
export function maskPayoutRequestRow<T extends { destination_summary?: unknown; payout_rail?: unknown }>(row: T): T {
  if (!row || typeof row.destination_summary !== "string") return row;
  return {
    ...row,
    destination_summary: summarizePayoutDestination(
      typeof row.payout_rail === "string" ? row.payout_rail : null,
      row.destination_summary,
    ),
  };
}

/** Where the docs explain which restricted-key permissions own-Stripe payouts need. */
export const STRIPE_RESTRICTED_KEY_DOCS_URL = "https://openfiliate.com/docs/payouts#own-stripe-key";

/**
 * Own-Stripe payouts need only: Connect Accounts (write), Account Links (write), Transfers (write) and
 * Balance (read) — the calls this server makes are POST/GET /v1/accounts, POST /v1/account_links,
 * POST/GET /v1/transfers and GET /v1/balance (plus Customers (write) only for partners paid as Stripe
 * customer-balance credit). A full secret key can do anything in the account, so new saves must be
 * restricted keys.
 */
export function classifyStripeKey(key: string | null | undefined): "restricted" | "secret" | "invalid" | null {
  const k = (key ?? "").trim();
  if (!k) return null;
  if (/^rk_(live|test)_[A-Za-z0-9]+$/.test(k)) return "restricted";
  if (/^sk_(live|test)_[A-Za-z0-9]+$/.test(k)) return "secret";
  return "invalid";
}

export function stripeKeyEnvMode(key: string | null | undefined): "live" | "test" | null {
  const m = /^(?:rk|sk)_(live|test)_/.exec((key ?? "").trim());
  return m ? (m[1] as "live" | "test") : null;
}

/** The refusal for a Stripe key that isn't a restricted key (null when the key is acceptable to save). */
export function stripeKeyRefusal(key: string): { code: string; message: string } | null {
  const kind = classifyStripeKey(key);
  if (kind === "restricted") return null;
  if (kind === "secret") {
    return {
      code: "stripe_restricted_key_required",
      message: `Use a Stripe restricted key (rk_live_… or rk_test_…), not a full secret key (sk_…). In Stripe, open Developers → API keys → Create restricted key and allow Connect Accounts (write), Account Links (write), Transfers (write) and Balance (read). Details: ${STRIPE_RESTRICTED_KEY_DOCS_URL}`,
    };
  }
  return {
    code: "invalid_stripe_key",
    message: `That doesn't look like a Stripe restricted key. It starts with rk_live_ or rk_test_. Details: ${STRIPE_RESTRICTED_KEY_DOCS_URL}`,
  };
}

/** The saved payout credentials of one provider, and the webhook secret that belongs to it. */
export const PAYOUT_CREDENTIAL_PROVIDERS = {
  stripe: { fields: ["stripe_secret_key_enc", "stripe_webhook_secret_enc"] },
  wise: { fields: ["wise_api_token_enc", "wise_profile_id", "wise_webhook_secret_enc"] },
  paypal: { fields: ["paypal_client_id", "paypal_client_secret_enc", "paypal_webhook_secret_enc"] },
  usdc: { fields: ["usdc_api_key_enc", "usdc_webhook_secret_enc"] },
} as const;
export type PayoutCredentialProvider = keyof typeof PAYOUT_CREDENTIAL_PROVIDERS;

// The Stripe Express account this platform created for a partner, kept as a durable record (it never
// expires) so the portal can tell it apart from an `acct_` id someone typed in.
const PLATFORM_CONNECT_RECORD_EXPIRES_AT = 253_402_300_799_000; // 9999-12-31
/** Bound where a program id goes when several programs fit: only rows of the whole workspace match it. */
const NO_ONE_PROGRAM = "";

function platformConnectRecordKey(orgId: string, affiliateId: string): string {
  return `stripe_connect_account:${orgId}:${affiliateId}`;
}

async function readPlatformConnectAccount(db: D1Database, orgId: string, affiliateId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT response_json FROM operation_idempotency WHERE scope_key = ? AND org_id = ? LIMIT 1")
    .bind(platformConnectRecordKey(orgId, affiliateId), orgId)
    .first<{ response_json: string }>()
    .catch(() => null);
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.response_json) as { accountId?: unknown };
    return typeof parsed.accountId === "string" && parsed.accountId.startsWith("acct_") ? parsed.accountId : null;
  } catch {
    return null;
  }
}

async function recordPlatformConnectAccount(db: D1Database, orgId: string, affiliateId: string, accountId: string, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(scope_key) DO UPDATE SET response_json = excluded.response_json, created_at = excluded.created_at, expires_at = excluded.expires_at`,
    )
    .bind(platformConnectRecordKey(orgId, affiliateId), orgId, JSON.stringify({ accountId }), now, PLATFORM_CONNECT_RECORD_EXPIRES_AT)
    .run();
}

// A Stripe account a BRAND proposed for a partner (brands paying through the Stripe App can't create
// accounts). Kept apart from the platform-created record above: it never gets onboarding or Account
// Links, and it becomes the partner's payout destination only once the partner confirms it in the portal.
const BRAND_STRIPE_LINK_PENDING_TTL_MS = 14 * 86_400_000;

type BrandStripeLink = {
  pending: {
    id: string;
    accountId: string;
    programId: string;
    proposedBy: { type: string; id: string };
    proposedAt: number;
    payoutsEnabled: boolean | null;
  } | null;
  confirmed: { accountId: string; confirmedAt: number } | null;
};

function brandStripeLinkKey(orgId: string, affiliateId: string): string {
  return `stripe_account_link:${orgId}:${affiliateId}`;
}

function parseBrandStripeLink(raw: string, now: number): BrandStripeLink {
  const link: BrandStripeLink = { pending: null, confirmed: null };
  try {
    const parsed = JSON.parse(raw) as Partial<BrandStripeLink>;
    const p = parsed.pending;
    if (p && typeof p.accountId === "string" && p.accountId.startsWith("acct_") && typeof p.id === "string" && typeof p.proposedAt === "number") {
      // An unanswered proposal lapses: the brand has to propose it again.
      if (now - p.proposedAt < BRAND_STRIPE_LINK_PENDING_TTL_MS) link.pending = p as BrandStripeLink["pending"];
    }
    const conf = parsed.confirmed;
    if (conf && typeof conf.accountId === "string" && conf.accountId.startsWith("acct_")) link.confirmed = conf as BrandStripeLink["confirmed"];
  } catch {
    // malformed record: treat as empty
  }
  return link;
}

async function readBrandStripeLink(db: D1Database, orgId: string, affiliateId: string, now: number): Promise<{ link: BrandStripeLink; raw: string | null }> {
  const row = await db
    .prepare("SELECT response_json FROM operation_idempotency WHERE scope_key = ? AND org_id = ? LIMIT 1")
    .bind(brandStripeLinkKey(orgId, affiliateId), orgId)
    .first<{ response_json: string }>()
    .catch(() => null);
  if (!row) return { link: { pending: null, confirmed: null }, raw: null };
  return { link: parseBrandStripeLink(row.response_json, now), raw: row.response_json };
}

/** Compare-and-set: writes only when the stored record is still `expectedRaw` (null = no record yet). */
async function writeBrandStripeLink(
  db: D1Database,
  orgId: string,
  affiliateId: string,
  link: BrandStripeLink,
  expectedRaw: string | null,
  now: number,
): Promise<boolean> {
  const key = brandStripeLinkKey(orgId, affiliateId);
  if (!link.pending && !link.confirmed) {
    if (expectedRaw === null) return true;
    const del = await db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND org_id = ? AND response_json = ?").bind(key, orgId, expectedRaw).run();
    return Number(del.meta?.changes ?? 0) > 0;
  }
  const json = JSON.stringify(link);
  const res =
    expectedRaw === null
      ? await db
          .prepare("INSERT INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope_key) DO NOTHING")
          .bind(key, orgId, json, now, PLATFORM_CONNECT_RECORD_EXPIRES_AT)
          .run()
      : await db
          .prepare("UPDATE operation_idempotency SET response_json = ?, created_at = ? WHERE scope_key = ? AND org_id = ? AND response_json = ?")
          .bind(json, now, key, orgId, expectedRaw)
          .run();
  return Number(res.meta?.changes ?? 0) > 0;
}

/**
 * True when `accountId` is already another partner's: created by our onboarding for them, or proposed
 * to / confirmed by them through a brand link. One Stripe account pays one partner.
 */
async function stripeAccountTakenByOtherPartner(db: D1Database, orgId: string, affiliateId: string, accountId: string, now: number): Promise<boolean> {
  const rows =
    (
      await db
        .prepare(
          `SELECT scope_key, response_json FROM operation_idempotency
           WHERE +org_id = ? AND ((scope_key >= ? AND scope_key < ?) OR (scope_key >= ? AND scope_key < ?)) AND scope_key NOT IN (?, ?) AND instr(response_json, ?) > 0 LIMIT 20`,
        )
        .bind(
          orgId,
          `stripe_connect_account:${orgId}:`,
          `stripe_connect_account:${orgId};`,
          `stripe_account_link:${orgId}:`,
          `stripe_account_link:${orgId};`,
          platformConnectRecordKey(orgId, affiliateId),
          brandStripeLinkKey(orgId, affiliateId),
          `"accountId":"${accountId}"`,
        )
        .all<{ scope_key: string; response_json: string }>()
        .catch(() => ({ results: [] as Array<{ scope_key: string; response_json: string }> }))
    ).results ?? [];
  for (const r of rows) {
    if (r.scope_key.startsWith("stripe_connect_account:")) return true;
    const other = parseBrandStripeLink(r.response_json, now);
    if (other.pending?.accountId === accountId || other.confirmed?.accountId === accountId) return true;
  }
  return false;
}

export function resolveRequiredPermission(method: string, path: string): RbacPermission | undefined {
  // Credential introspection: any valid credential may ask what it is (no specific scope needed).
  if (path === "/v1/whoami" && (method === "GET" || method === "HEAD")) return undefined;
  // Signed-identify settings and secret are an integration credential.
  if (/^\/v1\/programs\/[^/]+\/identify-(settings|secret)$/.test(path)) return method === "GET" ? "programs:read" : "developers:write";
  if (path.startsWith("/v1/workflows")) {
    if (method === "GET") {
      if (path.includes("/mature/") || path.includes("/payout-export/")) return "ledger:read";
      return "programs:read";
    }
    if (path.includes("partner-lifecycle")) return "affiliates:write";
    if (path.includes("domain") || path.includes("webhook") || path.includes("migration")) return "developers:write";
    return "payouts:execute";
  }
  if (
    path.startsWith("/v1/tax-profiles") ||
    path.includes("/tax-profiles") ||
    path.includes("/tax-1099") ||
    path.includes("/tax-dac7") ||
    path.includes("/payout-config") ||
    // Alias of /payout-config/test-provider: it decrypts and uses the saved payout keys.
    /^\/v1\/programs\/[^/]+\/payout-rails(\/|$)/.test(path) ||
    (path.startsWith("/v1/payout-batches/") && path.endsWith("/export.csv"))
  ) {
    return "payouts:execute";
  }
  if (/^\/v1\/programs\/[^/]+\/payout-readiness$/.test(path)) return "ledger:read";
  if (
    path.startsWith("/v1/payout-batches") ||
    path.startsWith("/v1/payout-items") ||
    path.startsWith("/v1/payout-requests") ||
    path.includes("/payout-requests") ||
    path.includes("write-off-clawback") ||
    path.endsWith("/mature")
  ) {
    return method === "GET" ? "ledger:read" : "payouts:execute";
  }
  if (path.startsWith("/v1/request-logs")) {
    return "programs:read";
  }
  // The live event stream: programs:read to connect; inside the stream each event family is
  // filtered by its own read permission (affiliates:read / conversions:read / ledger:read).
  if (path === "/v1/events/stream") return "programs:read";
  // A one-minute ticket to open the console's live feed (`/ws/live?ticket=`): the same right as the feed.
  if (path === "/v1/live/ticket" && method === "POST") return "programs:read";
  if (path.startsWith("/v1/webhook-sources")) {
    // A source's receiving address is its only credential, and captured deliveries can hold customer
    // data: every webhook-source route needs developer rights.
    return "developers:write";
  }
  // Which events the connected billing providers sent and what became of them (no customer details).
  if (path === "/v1/billing-events" || path.startsWith("/v1/billing-events/")) {
    return method === "GET" ? "programs:read" : "conversions:write";
  }
  if (path.startsWith("/v1/api-keys") || path.startsWith("/v1/webhooks") || path.startsWith("/v1/connectors") || path.startsWith("/v1/export-bundle")) {
    return method === "GET" && !path.startsWith("/v1/export-bundle") ? "programs:read" : "developers:write";
  }
  if (path.startsWith("/v1/team")) {
    return method === "GET" ? "programs:read" : "team:manage";
  }
  // Imports (CSV and from another platform's API): reading progress needs affiliates:read.
  if (path === "/v1/imports" || path.startsWith("/v1/imports/")) {
    return method === "GET" ? "affiliates:read" : "affiliates:write";
  }
  if (
    path.startsWith("/v1/campaigns") ||
    path.startsWith("/v1/deliverables") ||
    path.startsWith("/v1/campaign-applications") ||
    path.startsWith("/v1/deals") ||
    path.includes("/campaigns") ||
    path.includes("/deliverables") ||
    path.includes("/campaign-applications") ||
    path.includes("/deals") ||
    path.includes("/invitations") ||
    path.includes("/contracts") ||
    path.endsWith("/groups") ||
    path.endsWith("/auto-upgrade-tiers") ||
    /^\/v1\/programs\/[^/]+\/contests(\/|$)/.test(path)
  ) {
    return method === "GET" ? "affiliates:read" : "affiliates:write";
  }
  if (path.includes("/ledger/")) {
    return method === "GET" ? "ledger:read" : "payouts:execute";
  }
  if (path.startsWith("/v1/triggers")) {
    return method === "GET" ? "programs:read" : "programs:write";
  }
  // A milestone bonus commits future payments: creating one needs payout rights.
  if (method === "POST" && /^\/v1\/programs\/[^/]+\/bonuses$/.test(path)) return "payouts:execute";
  if (path.startsWith("/v1/programs") || path === "/v1/program-templates") {
    return method === "GET" ? "programs:read" : "programs:write";
  }
  if (path.startsWith("/v1/affiliates") || path.startsWith("/v1/messages") || path.startsWith("/v1/announcements") || path.startsWith("/v1/creatives") || path.startsWith("/v1/invitations") || path.startsWith("/v1/emails")) {
    if (path.endsWith("/bonuses") && method === "POST") return "payouts:execute";
    if (/^\/v1\/affiliates\/[^/]+\/payouts$/.test(path)) return "ledger:read";
    // Retainers commit future payments: creating or canceling one needs payout rights.
    if (path.includes("/retainers") && method !== "GET") return "payouts:execute";
    return method === "GET" ? "affiliates:read" : "affiliates:write";
  }
  if (path === "/v1/payout-readiness") return "ledger:read";
  // Each part of the answer needs its own right: partners affiliates:read, orders conversions:read.
  if (path === "/v1/search") return "programs:read";
  if (path === "/v1/review-queue") {
    return "affiliates:read";
  }
  if (path.startsWith("/v1/coupons") || path.startsWith("/v1/links")) {
    return method === "GET" ? "affiliates:read" : "coupons:write";
  }
  if (path === "/v1/events" && method === "POST") return "conversions:write";
  if (path.startsWith("/v1/conversions") || path.startsWith("/v1/refunds") || path.startsWith("/v1/customers") || path.startsWith("/v1/clicks") || path.startsWith("/v1/leads") || path.startsWith("/v1/fraud-flags")) {
    return method === "GET" ? "conversions:read" : "conversions:write";
  }
  if (path === "/v1/commissions/manual") {
    return "payouts:execute";
  }
  if (path.startsWith("/v1/ledger") || path.startsWith("/v1/commissions")) {
    return method === "GET" ? "ledger:read" : "conversions:write";
  }
  // This report lists balances and payouts, like the ledger routes.
  if (/^\/v1\/analytics\/reports\/(?:ledger-)?reconciliation(?:\/|$)/.test(path)) return "ledger:read";
  if (path.startsWith("/v1/audit-logs") || path.startsWith("/v1/analytics/")) {
    if (path === "/v1/audit-logs/export") return "developers:write";
    return "programs:read";
  }
  // Minting an embed token provisions an active partner, a link, a coupon and a payout destination.
  if (path.startsWith("/v1/embed")) {
    return method === "GET" ? "affiliates:read" : "affiliates:write";
  }
  // Default-deny for writes: a mutating route that is not mapped above must never be reachable
  // with a read-only credential just because nobody remembered to list it.
  if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") return "programs:write";
  return "programs:read";
}

/**
 * First-owner bootstrap guard for self-hosted instances.
 *
 * Until an owner exists, the setup endpoints are necessarily unauthenticated — so on a public
 * hostname whoever calls them first would own the instance (and receive its live API keys). Off
 * loopback the caller must therefore present a setup token that only the operator can know:
 * the `SETUP_TOKEN` secret if one is configured, otherwise a value derived from `SIGNING_SECRET`
 * (first 32 hex chars of HMAC-SHA256(SIGNING_SECRET, "openfiliate:first-owner-setup:v1")).
 */
async function checkFirstOwnerSetupToken(
  request: Request,
  bindings: { SETUP_TOKEN?: string },
  signingSecret: string,
): Promise<{ required: boolean; ok: boolean }> {
  const url = new URL(request.url);
  if (isLoopbackHostname(url.hostname.toLowerCase())) return { required: false, ok: true };
  const supplied = (request.headers.get("X-OpenFiliate-Setup-Token") ?? url.searchParams.get("setup_token") ?? "").trim();
  if (!supplied) return { required: true, ok: false };
  const configured = (bindings.SETUP_TOKEN ?? "").trim();
  const expected = configured || (await hmacSha256Hex(signingSecret, "openfiliate:first-owner-setup:v1")).slice(0, 32);
  return { required: true, ok: timingSafeEqualString(supplied, expected) };
}

const SETUP_TOKEN_ERROR = {
  error: {
    code: "setup_token_required",
    message:
      "Creating the first owner on a public hostname requires the instance setup token (your SETUP_TOKEN secret, or the token derived from SIGNING_SECRET — see the quickstart).",
  },
} as const;

/**
 * Emails a single-purpose link that proves the partner controls their address. Memberships are
 * linked across programs (and to the Creator Passport) by email, so that link — not the address
 * typed into a public join form — is what unlocks cross-program actions.
 */
async function sendPartnerEmailVerification(
  db: D1Database,
  service: OpenFiliateService,
  signingSecret: string,
  origin: string,
  input: { affiliateId: string; orgId: string; programId: string; email: string; locale?: string | null },
): Promise<void> {
  const token = await signPayloadToken(
    {
      sub: input.affiliateId,
      orgId: input.orgId,
      email: input.email.trim().toLowerCase(),
      scope: "portal_email_verify",
      exp: Date.now() + 3 * 86_400_000,
    },
    signingSecret,
  );
  const verifyUrl = withLinkParams(await service.partnerPortalUrl(input.orgId, { id: input.programId }, { portalOrigin: origin }), { verify_email: token });
  const brand = await loadPartnerEmailBrand(db, service, { orgId: input.orgId, programId: input.programId, origin, locale: input.locale });
  await service.dispatchAndLogEmail(db, {
    orgId: input.orgId,
    programId: input.programId,
    template: "partner.email_verification",
    to: input.email.trim(),
    fromName: partnerSenderName(brand.brandName),
    ...renderPartnerEmailVerificationEmail(brand, { verifyUrl }),
  });
}

/** Where a partner checks or changes how they are paid: their own program's portal, on the payout settings. */
function payoutSettingsUrl(service: OpenFiliateService, aff: { org_id: string; program_id: string }, portalOrigin: string): Promise<string> {
  return service.partnerPortalUrl(aff.org_id, { id: aff.program_id }, { portalOrigin, tab: "earnings", anchor: "payout-settings" });
}

// Shared with Cloud sign-up routes (WordPress registration form), so it lives in core.
export { assessApplicantRisk, type ApplicantRiskFlag } from "@openfiliate/core";

/**
 * Application responsiveness for one program (or the whole workspace): pending count and age,
 * approval rate and median hours from application to decision over the last 90 days. Rates are
 * null until at least 5 decisions exist.
 */
export async function computeApplicationStats(
  db: D1Database,
  orgId: string,
  envMode: string,
  programId: string | null,
  now = Date.now(),
): Promise<{
  pendingCount: number;
  oldestPendingAt: number | null;
  decisions90d: number;
  approvalRate90d: number | null;
  medianDecisionHours: number | null;
}> {
  const since = now - 90 * 86_400_000;
  const pending = await db
    .prepare(
      "SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM affiliates WHERE org_id = ? AND env_mode = ? AND status = 'pending' AND (? IS NULL OR program_id = ?)",
    )
    .bind(orgId, envMode, programId, programId)
    .first<{ n: number; oldest: number | null }>();
  const decided = (
    await db
      .prepare(
        `SELECT a.created_at, a.approved_at, a.status,
                (SELECT MIN(l.created_at) FROM audit_logs l WHERE l.org_id = a.org_id AND l.target_id = a.id AND l.action = 'affiliate.rejected') AS rejected_at
         FROM affiliates a
         WHERE a.org_id = ? AND COALESCE(a.env_mode, 'live') = ? AND a.created_at >= ? AND a.status != 'pending' AND (? IS NULL OR a.program_id = ?)
         LIMIT 5000`,
      )
      .bind(orgId, envMode, since, programId, programId)
      .all<{ created_at: number; approved_at: number | null; status: string; rejected_at: number | null }>()
  ).results;
  const hours: number[] = [];
  let approved = 0;
  for (const r of decided) {
    const at = r.approved_at ?? r.rejected_at;
    if (at == null) continue;
    if (r.approved_at != null) approved++;
    hours.push(Math.max(0, (at - r.created_at) / 3_600_000));
  }
  hours.sort((a, b) => a - b);
  const enough = hours.length >= 5;
  const mid = Math.floor(hours.length / 2);
  const median = hours.length === 0 ? null : hours.length % 2 ? hours[mid]! : (hours[mid - 1]! + hours[mid]!) / 2;
  return {
    pendingCount: Number(pending?.n ?? 0),
    oldestPendingAt: pending?.oldest ?? null,
    decisions90d: hours.length,
    approvalRate90d: enough ? Math.round((approved / hours.length) * 1000) / 1000 : null,
    medianDecisionHours: enough && median != null ? Math.round(median * 10) / 10 : null,
  };
}

/** Whether `next` is what's left of `saved` after deleting characters, and adds nothing. */
export function onlyShortens(next: string, saved: string): boolean {
  let kept = 0;
  for (const ch of saved.split("")) if (ch === next[kept]) kept++;
  return kept === next.length;
}

/** Whether a list only keeps or drops entries of the saved one: always allowed, also below the plan that adds entries. */
function isSubsetOfSavedList(next: unknown[], savedJson: string | null | undefined): boolean {
  let saved: unknown;
  try {
    saved = JSON.parse(savedJson || "[]");
  } catch {
    return false;
  }
  return Array.isArray(saved) && next.every((entry) => saved.includes(entry));
}

/** A group's own hold window: whole days 0–365, or null to use the program's. */
export function groupHoldDaysError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 365) {
    return "Use a whole number of days from 0 to 365, or null to use the program's hold window.";
  }
  return null;
}

/**
 * Merchant routes whose path names one object: the object must belong to the caller's workspace
 * (`?` 1 = id from the path, `?` 2 = org). Program sub-resources accept the id or the slug.
 */
/** Only a connector saved with `envMode: "test"` records test sales alone; all others can record live ones. */
export function isTestOnlyConnector(configJson: string | null | undefined): boolean {
  try {
    return (JSON.parse(configJson || "{}") as { envMode?: unknown }).envMode === "test";
  } catch {
    return false;
  }
}

export const TEST_KEY_LIVE_CONNECTOR_ERROR = {
  error: {
    code: "env_mode_mismatch",
    message: "This billing connection records live sales. A test key can only manage a connection saved with config.envMode set to 'test'. Use a live key.",
  },
};

/** Postbacks and webhook/Slack automations carry live sales too, so a test key can't choose where they go. */
const TEST_KEY_OUTBOUND_ERROR = {
  error: {
    code: "env_mode_mismatch",
    message: "Postbacks and webhook or Slack automations also send live sales. A test key can't set them up. Use a live key, or a webhook endpoint in test mode.",
  },
};

const OWNED_PATH_OBJECTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/v1\/programs\/([^/]+)\/.+/, "SELECT 1 AS found FROM programs WHERE (id = ?1 OR slug = ?1) AND org_id = ?2 LIMIT 1"],
  [/^\/v1\/triggers\/([^/]+)$/, "SELECT 1 AS found FROM automation_triggers WHERE id = ?1 AND org_id = ?2"],
  [/^\/v1\/webhooks\/(?!deliveries$)([^/]+)$/, "SELECT 1 AS found FROM webhook_endpoints WHERE id = ?1 AND org_id = ?2"],
  [/^\/v1\/connectors\/([^/]+)$/, "SELECT 1 AS found FROM billing_connectors WHERE id = ?1 AND org_id = ?2"],
  [/^\/v1\/creatives\/(?!upload$)([^/]+)$/, "SELECT 1 AS found FROM creative_assets WHERE id = ?1 AND org_id = ?2"],
  [/^\/v1\/campaigns\/([^/]+)(?:\/applications)?$/, "SELECT 1 AS found FROM creator_campaigns WHERE id = ?1 AND org_id = ?2"],
  [/^\/v1\/payout-batches\/([^/]+)\/(?:items|export\.csv)$/, "SELECT 1 AS found FROM payout_batches WHERE id = ?1 AND org_id = ?2"],
  [/^\/v1\/affiliates\/([^/]+)\/gdpr-erase$/, "SELECT 1 AS found FROM affiliates WHERE id = ?1 AND org_id = ?2"],
];

export function registerExtendedRoutes(app: Hono, helpers: ExtendedRouteHelpers): void {
  const {
    initRequest,
    boundPortalProgram,
    programsKeptSeparate,
    externalAuthVerifier,
    isDefaultSharedOrg,
    verifyExternalTaxGrant,
    validateShortLinkDestination,
    validatePartnerSignup,
    delegatedTeamManagement,
    setAuthenticatedActor,
    getAuthenticatedActor,
  } = helpers;

  /**
   * A campaign bounty is paid straight into the ledger when a deliverable is approved, so a
   * non-zero bounty is money movement: bounded, and only for actors who may move money.
   */
  const checkCampaignBountyInput = (req: Request, flatBountyMinor: unknown, bonusRateBps: unknown): Response | null => {
    if (flatBountyMinor !== undefined && flatBountyMinor !== null) {
      if (!Number.isInteger(flatBountyMinor) || (flatBountyMinor as number) < 0 || (flatBountyMinor as number) > 100_000_000) {
        return Response.json(
          validationErrorBody([{ field: "flatBountyMinor", message: "flatBountyMinor must be a non-negative integer in minor units (max 100,000,000)" }]),
          { status: 400 },
        );
      }
    }
    if (bonusRateBps !== undefined && bonusRateBps !== null) {
      if (!Number.isInteger(bonusRateBps) || (bonusRateBps as number) < 0 || (bonusRateBps as number) > 10_000) {
        return Response.json(
          validationErrorBody([{ field: "bonusRateBps", message: "bonusRateBps must be an integer between 0 and 10000" }]),
          { status: 400 },
        );
      }
    }
    if (typeof flatBountyMinor === "number" && flatBountyMinor > 0) {
      const bountyActor = getAuthenticatedActor?.(req);
      if (bountyActor && !hasActorPermission(bountyActor, "payouts:execute")) {
        return Response.json(
          { error: { code: "forbidden_insufficient_role", message: "Setting a paid campaign bounty requires payouts:execute" } },
          { status: 403 },
        );
      }
    }
    // A bonus rate is a commission rate: creating a campaign only needs partner-management rights,
    // but a rate on it needs the same permission as editing commission rules (0 means no bonus).
    if (typeof bonusRateBps === "number" && bonusRateBps > 0) {
      const rateActor = getAuthenticatedActor?.(req);
      if (rateActor && !hasActorPermission(rateActor, "programs:write")) {
        return Response.json(
          { error: { code: "forbidden_insufficient_role", message: "Setting a campaign bonus commission rate requires programs:write" } },
          { status: 403 },
        );
      }
    }
    return null;
  };
  const isSharedDefaultOrg = (id: string) => id === "org_default" || Boolean(isDefaultSharedOrg?.(id));
  /**
   * The active program a public portal page or a sign-up is for: the domain's own program, else the named
   * one, else the workspace's only one. Never a guess: with several programs and none named the caller gets
   * the list to choose from, and a name that doesn't resolve (or belongs to another brand than the domain)
   * is refused, so a partner's details never land in a program they didn't choose. On a multi-tenant host
   * (Cloud) a request that names no workspace (the shared default org) has to name the program.
   */
  const portalProgramFor = async (
    c: Context,
    db: D1Database,
    ctx: TenantContext,
    ref: string,
    /** Also a program that isn't open (draft, paused). Only to tell a visitor so: nobody can join it. */
    opts: { unopened?: boolean } = {},
  ): Promise<{ program: ProgramRow; problem: null } | { program: null; problem: ReturnType<typeof programPickProblem> }> => {
    const hasScopedOrg = Boolean(c.req.header("X-OpenFiliate-Org")) || !isSharedDefaultOrg(ctx.orgId);
    const notFound = {
      program: null,
      problem: {
        status: 404 as const,
        error: {
          code: "program_not_found",
          message: "This program link isn't valid or the program isn't accepting partners. Ask the brand for its current sign-up link.",
        },
      },
    };
    const load = async (id: string, orgId: string) => {
      const program = await db
        .prepare(`SELECT * FROM programs WHERE id = ? AND org_id = ? AND ${opts.unopened ? "status != 'archived'" : "status = 'active'"}`)
        .bind(id, orgId)
        .first<ProgramRow>();
      return program ? { program, problem: null } : notFound;
    };
    const named = ref ? await resolvePortalProgramRef(db, ref, { orgId: ctx.orgId, hasScopedOrg, activeOnly: !opts.unopened }) : null;
    if (ref && !named) return notFound;
    const bound = await boundPortalProgram(c.req.raw);
    if (bound) return named && named.id !== bound ? notFound : load(bound, ctx.orgId);
    if (named) return load(named.id, named.orgId);
    if (!hasScopedOrg && helpers.multiTenant) return notFound;
    const pick = await pickProgram(db, ctx.orgId);
    if (pick.program) return load(pick.program.id, ctx.orgId);
    const choices = pick.choices.filter((p) => p.status === "active");
    // Programs kept separate: the answer doesn't say that there are several.
    if (choices.length && (await programsKeptSeparate(ctx.orgId))) return notFound;
    return choices.length ? { program: null, problem: programPickProblem({ ...pick, choices }, { listChoices: true }) } : notFound;
  };

  // =========================================================================
  // 0. REAL AUTHENTICATION & RBAC ENFORCEMENT MIDDLEWARE ON /v1/* & /mcp
  // =========================================================================
  app.use("/v1/*", async (c, next) => {
    // Decoded, as the router matches it (disguised encodings are already refused before this runs).
    let path = new URL(c.req.url).pathname;
    try {
      path = decodeURIComponent(path);
    } catch {
      return c.json({ error: { code: "invalid_path", message: "Malformed request path" } }, 400);
    }
    // Public SDK edge ingest, inbound billing/payout webhook receivers, and /v1/mcp (which enforces tool-level RBAC + OAuth 2.1 headers)
    if (
      path === "/v1/mcp" ||
      (path === "/v1/mcp/server-card" && c.req.method === "GET") || // public discovery document (SEP-2127)
      ((path === "/v1" || path === "/v1/") && c.req.method === "GET") || // public API root (links only)
      path.startsWith("/v1/auth/") ||
      path.startsWith("/v1/sdk/") ||
      path.startsWith("/v1/ingest/") ||
      path.startsWith("/v1/webhooks/payouts/")
    ) {
      return next();
    }
    const { ctx, db, bindings, ports } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const perm = resolveRequiredPermission(c.req.method, path);
    const authRes = await authenticateMerchantRequest({
      request: c.req.raw,
      db,
      orgId: ctx.orgId,
      signingSecret: secretRes.secret,
      requiredPermission: perm,
      externalAuthVerifier,
      isDefaultSharedOrg: isSharedDefaultOrg,
    });
    if (!authRes.ok) {
      return c.json({ error: { code: authRes.code, message: authRes.message } }, authRes.status);
    }
    // The export holds everything: personal data, every balance and payout. Developer rights alone are not enough.
    if (path === "/v1/export-bundle") {
      if (!hasActorPermission(authRes.actor, "ledger:read") || !hasActorPermission(authRes.actor, "payouts:execute")) {
        return c.json(
          { error: { code: "forbidden_insufficient_role", message: "A full export needs developers:write, ledger:read and payouts:execute (workspace owners and admins have all three)." } },
          403,
        );
      }
      if (authRes.actor.envMode === "test") {
        return c.json({ error: { code: "env_mode_mismatch", message: "A test key can't export the workspace: the export holds live data. Use a live key." } }, 403);
      }
    }
    // Single-object reads (GET /v1/affiliates/:id and friends) scope their own query by workspace,
    // mode and the key's program, and answer anything outside that as 404, so a key can't tell an
    // object of another mode or program apart from one that doesn't exist.
    const isScopedRetrieve =
      (c.req.method === "GET" || c.req.method === "HEAD") &&
      /^\/v1\/(?:affiliates|coupons|links|conversions|customers|commissions)\/[^/]+$/.test(path);
    if (authRes.actor.actorType === "api_key" && authRes.actor.envMode && !isScopedRetrieve) {
      const effectiveOrgForEnv = authRes.actor.orgId || ctx.orgId;
      const envScopedEntities: Array<[RegExp, string, string]> = [
        [/^\/v1\/affiliates\/([^/]+)/, "affiliates", "id"],
        [/^\/v1\/coupons\/([^/]+)/, "coupons", "id"],
        [/^\/v1\/tax-profiles\/([^/]+)/, "affiliates", "id"],
        [/^\/v1\/conversions\/(?!client-token$)([^/]+)/, "conversions", "id"],
        [/^\/v1\/customers\/(?!merge$)([^/]+)/, "customers", "id"],
        [/^\/v1\/payout-batches\/([^/]+)/, "payout_batches", "id"],
        [/^\/v1\/deals\/([^/]+)/, "deal_registrations", "id"],
        [/^\/v1\/fraud-flags\/([^/]+)/, "fraud_flags", "id"],
        [/^\/v1\/webhooks\/(?!deliveries\/)([^/]+)/, "webhook_endpoints", "id"],
        [/^\/v1\/api-keys\/([^/]+)/, "local_api_keys", "key_id"],
      ];
      // Money-moving and review entities: a sandbox key must never approve a live withdrawal or
      // approve a live deliverable (which posts a bounty). These tables have no env_mode column of
      // their own; they belong to the partner's mode, exactly as the service decides when it settles
      // them. (Campaigns are program-level and shared by both modes, so they are not listed.)
      const affiliateOwnedEnvEntities: Array<[RegExp, string]> = [
        [/^\/v1\/payout-requests\/([^/]+)/, "payout_requests"],
        [/^\/v1\/deliverables\/([^/]+)/, "creator_deliverables"],
        [/^\/v1\/campaign-applications\/([^/]+)/, "creator_campaign_applications"],
        [/^\/v1\/links\/([^/]+)/, "referral_links"],
      ];
      // A billing connector holds the secret that proves real sales, so a test key may only touch one
      // that is explicitly for test data (saving is checked again in the handler, with the new settings).
      if (authRes.actor.envMode === "test" && c.req.method !== "GET" && c.req.method !== "HEAD") {
        const connectorId = path.match(/^\/v1\/connectors\/([^/]+)/)?.[1];
        if (connectorId) {
          const conn = await db
            .prepare("SELECT config_json FROM billing_connectors WHERE id = ? AND org_id = ? LIMIT 1")
            .bind(connectorId, effectiveOrgForEnv)
            .first<{ config_json: string | null }>();
          if (conn && !isTestOnlyConnector(conn.config_json)) return c.json(TEST_KEY_LIVE_CONNECTOR_ERROR, 403);
        }
      }
      // Real tax documents and the credentials that send real money have no test copy.
      if (
        authRes.actor.envMode === "test" &&
        (/^\/v1\/programs\/[^/]+\/tax-(?:1099|dac7)(?:\/|$)/.test(path) ||
          (c.req.method !== "GET" && c.req.method !== "HEAD" && /^\/v1\/programs\/[^/]+\/payout-config(?:\/|$)/.test(path)))
      ) {
        return c.json(
          { error: { code: "env_mode_mismatch", message: "A test key can't use tax reports or change payout settings. Use a live key." } },
          403,
        );
      }
      // These lists cover the whole workspace and don't record a mode, so they hold live people and activity.
      if (
        authRes.actor.envMode === "test" &&
        (c.req.method === "GET" || c.req.method === "HEAD") &&
        /^\/v1\/(?:(?:emails|audit-logs|team|workflows\/runs)(?:\/|$)|programs\/[^/]+\/invitations(?:\/|$))/.test(path)
      ) {
        return c.json(
          { error: { code: "env_mode_mismatch", message: "A test key can't read this list: it covers the live workspace. Use a live key." } },
          403,
        );
      }
      let envRow: { env_mode: string } | null | undefined;
      for (const [rx, tbl, pkCol] of envScopedEntities) {
        const m = path.match(rx);
        if (m?.[1]) {
          envRow = await db
            .prepare(`SELECT COALESCE(env_mode, 'live') as env_mode FROM ${tbl} WHERE ${pkCol} = ? AND org_id = ? LIMIT 1`)
            .bind(m[1], effectiveOrgForEnv)
            .first<{ env_mode: string }>();
          break;
        }
      }
      if (envRow === undefined) {
        // Payout items carry no env_mode of their own; they settle in their batch's mode (as the
        // service does), so a sandbox key must not settle or unlock an item of a live batch.
        const payoutItemEnvMatch = path.match(/^\/v1\/payout-items\/([^/]+)/);
        if (payoutItemEnvMatch?.[1]) {
          envRow = await db
            .prepare(
              "SELECT COALESCE(pb.env_mode, 'live') as env_mode FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.id = ? AND pi.org_id = ? LIMIT 1",
            )
            .bind(payoutItemEnvMatch[1], effectiveOrgForEnv)
            .first<{ env_mode: string }>();
        }
      }
      if (envRow === undefined) {
        for (const [rx, tbl] of affiliateOwnedEnvEntities) {
          const m = path.match(rx);
          if (m?.[1]) {
            envRow = await db
              .prepare(
                `SELECT COALESCE(a.env_mode, 'live') as env_mode FROM ${tbl} e JOIN affiliates a ON a.id = e.affiliate_id WHERE e.id = ? AND e.org_id = ? LIMIT 1`,
              )
              .bind(m[1], effectiveOrgForEnv)
              .first<{ env_mode: string }>();
            break;
          }
        }
      }
      if (envRow && envRow.env_mode !== authRes.actor.envMode) {
        return c.json(
          {
            error: {
              code: "env_mode_mismatch",
              message: `API key belongs to '${authRes.actor.envMode}' mode and cannot access '${envRow.env_mode}' resources`,
            },
          },
          403,
        );
      }
    }
    if (authRes.actor.programId) {
      if (
        path.startsWith("/v1/team") ||
        path === "/v1/export-bundle" ||
        path.startsWith("/v1/audit-logs") ||
        path === "/v1/workflows/runs"
      ) {
        return c.json(
          { error: { code: "forbidden_program_scope", message: "Program-scoped key cannot access workspace-wide administration endpoints" } },
          403,
        );
      }
      const reqUrl = new URL(c.req.url);
      const progMatch = path.match(/^\/v1\/programs\/([^/]+)/);
      let targetProgId = progMatch?.[1] ?? reqUrl.searchParams.get("programId");
      if (c.req.method !== "GET" && c.req.method !== "HEAD") {
        // The body is checked even when the path or query names a program: handlers act on the body's.
        const clonedBody = (await c.req.raw.clone().json().catch(() => null)) as { programId?: unknown } | null;
        const bodyProgId = clonedBody && typeof clonedBody === "object" ? clonedBody.programId : undefined;
        if (bodyProgId && (!targetProgId || bodyProgId !== authRes.actor.programId)) targetProgId = String(bodyProgId);
      }
      // Always resolve the program that owns the entity named in the path. A caller-supplied
      // `programId` (query or body) is only an additional constraint: it must never stand in for
      // the entity's real program, or a key scoped to program A could act on program B's rows by
      // simply claiming `programId=A`.
      let entityProgId: string | null = null;
      {
        const effectiveOrgForCheck = authRes.actor.orgId || ctx.orgId;
        const entityChecks: Array<[RegExp, string]> = [
          [/^\/v1\/affiliates\/([^/]+)/, "affiliates"],
          [/^\/v1\/coupons\/([^/]+)/, "coupons"],
          [/^\/v1\/links\/([^/]+)/, "referral_links"],
          [/^\/v1\/conversions\/(?!client-token$)([^/]+)/, "conversions"],
          [/^\/v1\/customers\/([^/]+)/, "customers"],
          [/^\/v1\/payout-batches\/([^/]+)/, "payout_batches"],
          [/^\/v1\/payout-requests\/([^/]+)/, "payout_requests"],
          [/^\/v1\/campaigns\/([^/]+)/, "creator_campaigns"],
          [/^\/v1\/campaign-applications\/([^/]+)/, "creator_campaign_applications"],
          [/^\/v1\/deliverables\/([^/]+)/, "creator_deliverables"],
          [/^\/v1\/deals\/([^/]+)/, "deal_registrations"],
          [/^\/v1\/fraud-flags\/([^/]+)/, "fraud_flags"],
          [/^\/v1\/triggers\/([^/]+)/, "automation_triggers"],
          [/^\/v1\/announcements\/([^/]+)/, "partner_announcements"],
          [/^\/v1\/creatives\/(?!upload$)([^/]+)/, "creative_assets"],
          [/^\/v1\/connectors\/([^/]+)/, "billing_connectors"],
          [/^\/v1\/invitations\/([^/]+)/, "affiliate_invitations"],
          [/^\/v1\/webhooks\/(?!deliveries\/)([^/]+)/, "webhook_endpoints"],
        ];
        for (const [rx, tbl] of entityChecks) {
          const m = path.match(rx);
          if (m?.[1]) {
            const ent = await db
              .prepare(`SELECT program_id FROM ${tbl} WHERE id = ? AND org_id = ? LIMIT 1`)
              .bind(m[1], effectiveOrgForCheck)
              .first<{ program_id: string | null }>();
            if (ent) entityProgId = ent.program_id ?? "__org_wide__";
            break;
          }
        }
        if (!entityProgId) {
          const payoutItemMatch = path.match(/^\/v1\/payout-items\/([^/]+)/);
          if (payoutItemMatch?.[1]) {
            const piRow = await db
              .prepare(
                "SELECT pb.program_id FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.id = ? AND pi.org_id = ? LIMIT 1",
              )
              .bind(payoutItemMatch[1], effectiveOrgForCheck)
              .first<{ program_id: string }>();
            if (piRow?.program_id) entityProgId = piRow.program_id;
          }
          const whDelivMatch = path.match(/^\/v1\/webhooks\/deliveries\/([^/]+)/);
          if (whDelivMatch?.[1]) {
            const wdRow = await db
              .prepare(
                "SELECT we.program_id FROM webhook_deliveries wd JOIN webhook_endpoints we ON we.id = wd.endpoint_id WHERE wd.id = ? AND wd.org_id = ? LIMIT 1",
              )
              .bind(whDelivMatch[1], effectiveOrgForCheck)
              .first<{ program_id: string | null }>();
            if (wdRow) entityProgId = wdRow.program_id ?? "__org_wide__";
          }
          const taxProfMatch = path.match(/^\/v1\/tax-profiles\/([^/]+)/);
          if (taxProfMatch?.[1]) {
            const tpRow = await db
              .prepare("SELECT program_id FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ? LIMIT 1")
              .bind(taxProfMatch[1], effectiveOrgForCheck)
              .first<{ program_id: string }>();
            if (tpRow?.program_id) entityProgId = tpRow.program_id;
          }
          const apiKeyMatch = path.match(/^\/v1\/api-keys\/([^/]+)/);
          if (apiKeyMatch?.[1]) {
            const akRow = await db
              .prepare("SELECT program_id FROM local_api_keys WHERE key_id = ? AND org_id = ? LIMIT 1")
              .bind(apiKeyMatch[1], effectiveOrgForCheck)
              .first<{ program_id: string | null }>();
            if (akRow) entityProgId = akRow.program_id ?? "__org_wide__";
          }
        }
      }
      if (
        (targetProgId && targetProgId !== authRes.actor.programId) ||
        (entityProgId && entityProgId !== authRes.actor.programId)
      ) {
        if (isScopedRetrieve && !(targetProgId && targetProgId !== authRes.actor.programId)) {
          return c.json({ error: { code: "not_found", message: "No such object in this workspace" } }, 404);
        }
        return c.json(
          { error: { code: "forbidden_program_scope", message: `This access is limited to program '${authRes.actor.programId}'` } },
          403,
        );
      }
      // Automatically inject `?programId=` onto unscoped GET list requests so program-scoped keys never read other programs!
      if (!targetProgId && !entityProgId && c.req.method === "GET" && path !== "/v1/programs" && path !== "/v1/analytics/programs" && !reqUrl.searchParams.has("programId")) {
        reqUrl.searchParams.set("programId", authRes.actor.programId);
        // Update Hono request URL for downstream query("programId") calls
        Object.defineProperty(c.req, "url", { value: reqUrl.toString(), configurable: true });
      }
    }
    // A path that names another workspace's (or a non-existent) object is answered 404, the same
    // way for every route below. These handlers already scope their queries by org, but without
    // this they answered 200 with an empty list, a no-op "deleted: true" or default settings for
    // a foreign id, which reads as success and lets a caller probe for valid ids.
    {
      const ownerOrg = authRes.actor.orgId || ctx.orgId;
      for (const [rx, sql] of OWNED_PATH_OBJECTS) {
        const m = path.match(rx);
        if (!m?.[1]) continue;
        const owned = await db
          .prepare(sql)
          .bind(decodeURIComponent(m[1]), ownerOrg)
          .first<{ found: number }>()
          .catch(() => ({ found: 1 }));
        if (!owned) {
          return c.json({ error: { code: "not_found", message: "No such object in this workspace" } }, 404);
        }
        break;
      }
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.method !== "OPTIONS") {
      const wsGate = await ports.quota.check(ctx, "mutate_workspace");
      if (!wsGate.allowed) {
        return c.json(
          { error: { code: "workspace_read_only", message: wsGate.reason ?? "Workspace is read-only due to billing status." } },
          403,
        );
      }
    }
    setAuthenticatedActor?.(c.req.raw, authRes.actor);
    return next();
  });

  // =========================================================================
  // 1. BETTER AUTH (`/api/auth/*`) + MERCHANT ADMIN AUTH, TEAM INVITES & RECOVERY
  // =========================================================================
  app.all("/api/auth/*", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const url = new URL(c.req.url);
    if (
      !externalAuthVerifier &&
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      c.req.method !== "OPTIONS" &&
      url.pathname.includes("/organization")
    ) {
      return c.json(
        {
          error: {
            code: "organization_mutation_disabled",
            message: "Multi-organization mutations are disabled on single-workspace instances.",
          },
        },
        403,
      );
    }
    const origin = url.origin;
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const secret = secretRes.secret;

    if (c.req.method === "POST" && (url.pathname.includes("/sign-in/") || url.pathname.endsWith("/forget-password"))) {
      const authIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
      if (!(await checkAuthRateLimit(db, `ba_auth:${ctx.orgId}:${authIp}`, 15, 300_000))) {
        return c.json({ error: { code: "rate_limited", message: "Too many authentication attempts; please try again shortly." } }, 429);
      }
    }

    // On Self-Hosted instances (!externalAuthVerifier), lock down public /api/auth/sign-up/email once initial owner exists,
    // allowing new signups ONLY with a valid signed `oss_team_invite` token!
    let verifiedInvite: { email: string; role: OrgRole; orgId: string } | null = null;
    const isEmailSignup = c.req.method === "POST" && url.pathname.endsWith("/sign-up/email");
    let signupBodyClone: { email?: string; name?: string } | null = null;

    if (isEmailSignup && !externalAuthVerifier) {
      signupBodyClone = ((await c.req.raw.clone().json().catch(() => null)) ?? {}) as { email?: string; name?: string };
      // Only console members count: a sign-in user row with no member (a refused Google sign-in, a
      // partner) must never lock the instance out of its first-owner setup.
      const countRow = await db
        .prepare("SELECT COUNT(*) as cnt FROM admin_users WHERE org_id = ?")
        .bind(ctx.orgId)
        .first<{ cnt: number }>();
      const inviteRaw =
        c.req.header("X-OpenFiliate-Invite") ?? url.searchParams.get("invite") ?? "";
      let inviteHashToConsume: string | null = null;
      if (inviteRaw) {
        const claims = await verifyPayloadToken<{
          email: string;
          role: OrgRole;
          orgId: string;
          scope?: string;
        }>(inviteRaw, secret, { expectedScope: "oss_team_invite" });
        const invHash = await sha256Hex(inviteRaw);
        const invRow = await db
          .prepare("SELECT used_at, revoked_at FROM team_invitations WHERE token_hash = ? LIMIT 1")
          .bind(invHash)
          .first<{ used_at: number | null; revoked_at: number | null }>();
        const invRevokedOrUsed = Boolean(invRow && (invRow.used_at != null || invRow.revoked_at != null));
        if (
          claims &&
          !invRevokedOrUsed &&
          claims.scope === "oss_team_invite" &&
          claims.email.toLowerCase() === (signupBodyClone.email ?? "").trim().toLowerCase()
        ) {
          // An invite never re-adds (or re-roles) someone who is already a member.
          const alreadyMember = await db
            .prepare("SELECT id FROM admin_users WHERE org_id = ? AND LOWER(email) = ? LIMIT 1")
            .bind(ctx.orgId, claims.email.trim().toLowerCase())
            .first<{ id: string }>()
            .catch(nullIfMissingSchema);
          if (alreadyMember) {
            return c.json(
              { error: { code: "already_member", message: "This email already belongs to a team member. Sign in instead." } },
              409,
            );
          }
          verifiedInvite = claims;
          inviteHashToConsume = invHash;
        } else {
          return c.json(
            { error: { code: "invalid_invite", message: "Team invitation link is invalid, expired, already used, or for a different email." } },
            403,
          );
        }
      } else if ((countRow?.cnt ?? 0) > 0) {
        return c.json(
          {
            error: {
              code: "setup_already_completed",
              message: "Initial admin setup is already complete. Sign in or use a team invitation link.",
            },
          },
          403,
        );
      }

      // First-owner bootstrap through Better Auth sign-up: same guard and the same one-time lock as
      // `/auth/setup`, so two concurrent first sign-ups can never both become `owner`.
      if (!inviteRaw && (countRow?.cnt ?? 0) === 0) {
        const setupTok = await checkFirstOwnerSetupToken(c.req.raw, bindings, secret);
        if (!setupTok.ok) return c.json(SETUP_TOKEN_ERROR, 403);
        const bootLock = await db
          .prepare("INSERT OR IGNORE INTO system_locks (lock_key, owner_id, created_at) VALUES (?, ?, ?)")
          .bind(`setup:${ctx.orgId}`, "better_auth_signup", Date.now())
          .run()
          .catch(() => null);
        if (bootLock && (bootLock.meta?.changes ?? 1) === 0) {
          return c.json(
            { error: { code: "setup_already_completed", message: "Initial admin setup is already in progress or complete." } },
            403,
          );
        }
        (c.req.raw as unknown as { __heldSetupLock?: boolean }).__heldSetupLock = true;
      }

      if (inviteHashToConsume) {
        (c.req.raw as unknown as { __consumeInviteHash?: string }).__consumeInviteHash = inviteHashToConsume;
      }
    }

    const auth = createOpenFiliateAuth({
      db,
      secret,
      baseURL: origin,
      allowUserToCreateOrganization: Boolean(externalAuthVerifier),
      googleClientId: bindings.GOOGLE_CLIENT_ID,
      googleClientSecret: bindings.GOOGLE_CLIENT_SECRET,
    });
    const isSocialSignInInit = c.req.method === "POST" && url.pathname.endsWith("/sign-in/social");
    const isGoogleCallback = c.req.method === "GET" && url.pathname.endsWith("/callback/google");
    const res = await auth.handler(c.req.raw);

    // Preserve OSS team invitation token across the Google OAuth redirect round-trip via short-lived HttpOnly cookie
    if (isSocialSignInInit && !externalAuthVerifier) {
      const inviteHeaderOrQuery = c.req.header("X-OpenFiliate-Invite") ?? url.searchParams.get("invite") ?? "";
      if (inviteHeaderOrQuery) {
        const outHeaders = new Headers(res.headers);
        const isHttps = url.protocol === "https:";
        outHeaders.append(
          "Set-Cookie",
          `of_oss_invite=${encodeURIComponent(inviteHeaderOrQuery)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${isHttps ? "; Secure" : ""}`,
        );
        return new Response(res.body, { status: res.status, statusText: res.statusText, headers: outHeaders });
      }
    }

    // Reconcile Self-Hosted Google OAuth callback: allow initial owner bootstrap, valid team invite, or existing admin_users;
    // block uninvited accounts once workspace setup is complete (unless signing into Partner Portal!).
    if (isGoogleCallback && !externalAuthVerifier) {
      const setCookieRaw = res.headers.get("set-cookie") ?? "";
      const locHeader = res.headers.get("location") ?? "";
      const isPortalCallback = locHeader.includes("/portal");
      if (!isPortalCallback && setCookieRaw.includes("better-auth.session_token=")) {
        const syntheticCookies = [c.req.header("Cookie") ?? "", ...setCookieRaw.split(/,(?=\s*[A-Za-z0-9_.-]+=)/).map((s) => s.split(";")[0] ?? "")]
          .filter(Boolean)
          .join("; ");
        const syntheticReq = new Request(c.req.url, { headers: { Cookie: syntheticCookies } });
        const { resolveBetterAuthSession } = await import("@openfiliate/auth");
        const baSess = await resolveBetterAuthSession({
          db,
          secret,
          request: syntheticReq,
          orgId: ctx.orgId,
          allowUnassignedUser: true,
          googleClientId: bindings.GOOGLE_CLIENT_ID,
          googleClientSecret: bindings.GOOGLE_CLIENT_SECRET,
        });
        if (baSess?.email && baSess.emailVerified) {
          const cleanEmail = baSess.email.trim().toLowerCase();
          const now = Date.now();
          const existingAdmin = await db
            .prepare("SELECT id, role FROM admin_users WHERE org_id = ? AND LOWER(email) = ? LIMIT 1")
            .bind(ctx.orgId, cleanEmail)
            .first<{ id: string; role: OrgRole }>();
          if (existingAdmin) {
            await db.prepare("UPDATE admin_users SET last_login_at = ? WHERE id = ?").bind(now, existingAdmin.id).run();
          } else {
            // Check cookie invite token OR pending unused invitation matching this verified Google email
            const cookieHeader = c.req.header("Cookie") ?? "";
            const inviteCookieMatch = cookieHeader.match(/(?:^|;\s*)of_oss_invite=([^;]+)/);
            const inviteCookieTok = inviteCookieMatch?.[1] ? decodeURIComponent(inviteCookieMatch[1]) : "";
            let assignedRole: OrgRole | null = null;
            let matchedInviteHash: string | null = null;

            if (inviteCookieTok) {
              const claims = await verifyPayloadToken<{ email: string; role: OrgRole; scope?: string }>(
                inviteCookieTok,
                secret,
                { expectedScope: "oss_team_invite" },
              );
              const invHash = await sha256Hex(inviteCookieTok);
              const invRow = await db
                .prepare("SELECT used_at, revoked_at FROM team_invitations WHERE token_hash = ? LIMIT 1")
                .bind(invHash)
                .first<{ used_at: number | null; revoked_at: number | null }>();
              if (claims && claims.email.toLowerCase() === cleanEmail && !(invRow && (invRow.used_at != null || invRow.revoked_at != null))) {
                assignedRole = claims.role;
                matchedInviteHash = invHash;
              }
            }
            if (!assignedRole) {
              const pendingEmailInv = await db
                .prepare(
                  "SELECT token_hash, role FROM team_invitations WHERE +org_id = ? AND LOWER(email) = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
                )
                .bind(ctx.orgId, cleanEmail, now)
                .first<{ token_hash: string; role: OrgRole }>()
                .catch(() => null);
              if (pendingEmailInv) {
                assignedRole = pendingEmailInv.role;
                matchedInviteHash = pendingEmailInv.token_hash;
              }
            }
            if (!assignedRole) {
              const adminCnt = await db
                .prepare("SELECT COUNT(*) as cnt FROM admin_users WHERE org_id = ?")
                .bind(ctx.orgId)
                .first<{ cnt: number }>();
              if ((adminCnt?.cnt ?? 0) === 0) {
                // The first owner is created only through setup with the one-time setup token (and its
                // lock). Google sign-in can't carry that token, so it never claims an empty instance:
                // otherwise anyone reaching the login page first would own it.
                await db.prepare("DELETE FROM ba_session WHERE id = ?").bind(baSess.sessionId).run().catch(() => {});
                // Also remove the sign-in user this attempt created (it has only its Google link and no
                // other session), so nothing is left that could later block setup or a same-email sign-up.
                const otherUse = await db
                  .prepare(
                    `SELECT (SELECT COUNT(*) FROM ba_account WHERE user_id = ?1 AND provider_id != 'google')
                          + (SELECT COUNT(*) FROM ba_session WHERE user_id = ?1) AS n`,
                  )
                  .bind(baSess.userId)
                  .first<{ n: number }>()
                  .catch(() => null);
                if (otherUse && Number(otherUse.n) === 0) {
                  await db
                    .batch([
                      db.prepare("DELETE FROM ba_account WHERE user_id = ?").bind(baSess.userId),
                      db.prepare("DELETE FROM ba_user WHERE id = ?").bind(baSess.userId),
                    ])
                    .catch(() => {});
                }
                const setupHeaders = new Headers();
                setupHeaders.set("Location", `${origin}/auth/login?error=setup_with_email_first`);
                setupHeaders.append("Set-Cookie", "better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
                return new Response(null, { status: 302, headers: setupHeaders });
              }
            }

            if (!assignedRole) {
              // Reject uninvited Google login on already-initialized Self-Hosted console!
              await db.prepare("DELETE FROM ba_session WHERE id = ?").bind(baSess.sessionId).run().catch(() => {});
              const denyHeaders = new Headers();
              denyHeaders.set("Location", `${origin}/auth/login?error=uninvited_google_account`);
              denyHeaders.append("Set-Cookie", "better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
              denyHeaders.append("Set-Cookie", "of_oss_invite=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax");
              return new Response(null, { status: 302, headers: denyHeaders });
            }

            if (matchedInviteHash) {
              await db.prepare("UPDATE team_invitations SET used_at = ? WHERE token_hash = ?").bind(now, matchedInviteHash).run().catch(() => {});
            }
            await db
              .prepare(
                "INSERT INTO admin_users (id, org_id, email, full_name, password_hash, role, created_at, last_login_at) VALUES (?, ?, ?, ?, 'better_auth_managed', ?, ?, ?)",
              )
              .bind(createId("usr", now), ctx.orgId, cleanEmail, baSess.name || cleanEmail.split("@")[0] || "Admin", assignedRole, now, now)
              .run();
            if (assignedRole === "owner") {
              const keyCnt = await db
                .prepare("SELECT COUNT(*) as cnt FROM local_api_keys WHERE org_id = ? AND key_type = 'secret'")
                .bind(ctx.orgId)
                .first<{ cnt: number }>();
              if ((keyCnt?.cnt ?? 0) === 0) {
                const skLive = createApiKey("sk", "live");
                const skTest = createApiKey("sk", "test");
                const pkLive = createApiKey("pk", "live");
                const pkTest = createApiKey("pk", "test");
                await db.batch([
                  db
                    .prepare(
                      "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_at) VALUES (?, ?, 'Default Live Secret', ?, ?, 'secret', 'live', '[\"*\"]', ?)",
                    )
                    .bind(createId("key", now), ctx.orgId, skLive.prefix, await sha256Hex(skLive.fullKey), now),
                  db
                    .prepare(
                      "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_at) VALUES (?, ?, 'Default Test Secret', ?, ?, 'secret', 'test', '[\"*\"]', ?)",
                    )
                    .bind(createId("key", now + 1), ctx.orgId, skTest.prefix, await sha256Hex(skTest.fullKey), now),
                  db
                    .prepare(
                      "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, 'Default Live Publishable', ?, 'publishable', 'live', ?)",
                    )
                    .bind(createId("key", now + 2), ctx.orgId, pkLive.fullKey, now),
                  db
                    .prepare(
                      "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, 'Default Test Publishable', ?, 'publishable', 'test', ?)",
                    )
                    .bind(createId("key", now + 3), ctx.orgId, pkTest.fullKey, now),
                ]);
              }
            }
          }
        }
      }
    }

    // A failed first sign-up (weak password, malformed email) must not leave the instance locked out.
    if (isEmailSignup && !res.ok && (c.req.raw as unknown as { __heldSetupLock?: boolean }).__heldSetupLock) {
      await db
        .prepare("DELETE FROM system_locks WHERE lock_key = ? AND owner_id = 'better_auth_signup'")
        .bind(`setup:${ctx.orgId}`)
        .run()
        .catch(() => {});
    }

    // Sync Self-Hosted Better Auth signup into `admin_users` with exact RBAC role (`owner` on bootstrap, invited role on invite!)
    if (isEmailSignup && !externalAuthVerifier && res.ok && signupBodyClone?.email) {
      const assignedRole: OrgRole = verifiedInvite?.role ?? "owner";
      const cleanEmail = signupBodyClone.email.trim().toLowerCase();
      const now = Date.now();
      const consumeHash = (c.req.raw as unknown as { __consumeInviteHash?: string }).__consumeInviteHash;
      if (consumeHash) {
        await db
          .prepare("UPDATE team_invitations SET used_at = ? WHERE token_hash = ?")
          .bind(now, consumeHash)
          .run()
          .catch(() => {});
      }
      await db
        .prepare("UPDATE ba_user SET email_verified = 1, updated_at = ? WHERE LOWER(email) = ?")
        .bind(now, cleanEmail)
        .run()
        .catch(() => {});
      const existingAdmin = await db
        .prepare("SELECT id FROM admin_users WHERE org_id = ? AND LOWER(email) = ?")
        .bind(ctx.orgId, cleanEmail)
        .first<{ id: string }>();
      if (existingAdmin) {
        // Never change an existing member's role from a sign-up.
        await db
          .prepare("UPDATE admin_users SET full_name = COALESCE(full_name, ?), last_login_at = ? WHERE id = ?")
          .bind(signupBodyClone.name?.trim() || null, now, existingAdmin.id)
          .run();
      } else {
        await db
          .prepare(
            "INSERT INTO admin_users (id, org_id, email, full_name, password_hash, role, created_at, last_login_at) VALUES (?, ?, ?, ?, 'better_auth_managed', ?, ?, ?)",
          )
          .bind(
            createId("usr", now),
            ctx.orgId,
            cleanEmail,
            signupBodyClone.name?.trim() || cleanEmail.split("@")[0] || "Admin",
            assignedRole,
            now,
            now,
          )
          .run();
      }

      // Mint initial default Live & Test Secret Keys on fresh OSS owner bootstrap if none exist yet!
      if (!verifiedInvite) {
        const keyCnt = await db
          .prepare("SELECT COUNT(*) as cnt FROM local_api_keys WHERE org_id = ? AND key_type = 'secret'")
          .bind(ctx.orgId)
          .first<{ cnt: number }>();
        if ((keyCnt?.cnt ?? 0) === 0) {
          const skLive = createApiKey("sk", "live");
          const skTest = createApiKey("sk", "test");
          const pkLive = createApiKey("pk", "live");
          const pkTest = createApiKey("pk", "test");
          await db.batch([
            db
              .prepare(
                "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_at) VALUES (?, ?, 'Default Live Secret', ?, ?, 'secret', 'live', '[\"*\"]', ?)",
              )
              .bind(createId("key", now), ctx.orgId, skLive.prefix, await sha256Hex(skLive.fullKey), now),
            db
              .prepare(
                "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_at) VALUES (?, ?, 'Default Test Secret', ?, ?, 'secret', 'test', '[\"*\"]', ?)",
              )
              .bind(createId("key", now + 1), ctx.orgId, skTest.prefix, await sha256Hex(skTest.fullKey), now),
            db
              .prepare(
                "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, 'Default Live Publishable', ?, 'publishable', 'live', ?)",
              )
              .bind(createId("key", now + 2), ctx.orgId, pkLive.fullKey, now),
            db
              .prepare(
                "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, 'Default Test Publishable', ?, 'publishable', 'test', ?)",
              )
              .bind(createId("key", now + 3), ctx.orgId, pkTest.fullKey, now),
          ]);
        }
      }
    }

    // Accounts with two-factor sign-in on never get a session from the first step alone.
    return interceptBetterAuthSignInForTwoFactor({
      db,
      signingSecret: secret,
      request: c.req.raw,
      response: res,
      ...(externalAuthVerifier ? {} : { onSignedIn: ({ email }) => afterBrandSignIn(c, { db, service, orgId: ctx.orgId, signingSecret: secret, email }) }),
    });
  });

  registerBrandAccountSecurityRoutes(app, { initRequest, externalAuthVerifier, isSharedDefaultOrg });

  app.get("/auth/status", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const countRow = await db
      .prepare("SELECT COUNT(*) as cnt FROM admin_users WHERE org_id = ?")
      .bind(ctx.orgId)
      .first<{ cnt: number }>();
    const setupRequired = !externalAuthVerifier && (countRow?.cnt ?? 0) === 0;
    const authRes = await authenticateMerchantRequest({
      request: c.req.raw,
      db,
      orgId: ctx.orgId,
      signingSecret: secretRes.secret,
      externalAuthVerifier,
      isDefaultSharedOrg: isSharedDefaultOrg,
      // Still "signed in" while a workspace rule asks for two-factor setup (the console sends them there).
      skipTwoFactorPolicy: true,
    });
    const twoFactorSetupRequired =
      authRes.ok && authRes.actor.actorType === "merchant_user" && !externalAuthVerifier
        ? Boolean(await brandTwoFactorPolicyBlock(db, authRes.actor.orgId, authRes.actor.email))
        : false;
    return c.json({
      betterAuthEnabled: true,
      googleOAuthEnabled: Boolean(bindings.GOOGLE_CLIENT_ID?.trim() && bindings.GOOGLE_CLIENT_SECRET?.trim()),
      setupRequired,
      setupTokenRequired: setupRequired && !isLoopbackHostname(new URL(c.req.url).hostname.toLowerCase()),
      authenticated: authRes.ok && authRes.actor.actorType !== "bootstrap_open",
      actor: authRes.ok ? authRes.actor : null,
      twoFactorSetupRequired,
    });
  });

  app.post("/auth/setup", async (c) => {
    if (externalAuthVerifier) {
      return c.json(
        {
          error: {
            code: delegatedTeamManagement?.setupDisabledCode ?? "setup_delegated",
            message: delegatedTeamManagement?.setupDisabledMessage ?? "Initial workspace setup is managed by the control plane.",
          },
        },
        403,
      );
    }
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const existing = await db
      .prepare("SELECT COUNT(*) as cnt FROM admin_users WHERE org_id = ?")
      .bind(ctx.orgId)
      .first<{ cnt: number }>();
    if ((existing?.cnt ?? 0) > 0) {
      return c.json({ error: { code: "already_initialized", message: "Admin account already exists. Please sign in." } }, 409);
    }
    const setupTok = await checkFirstOwnerSetupToken(c.req.raw, bindings, secretRes.secret);
    if (!setupTok.ok) return c.json(SETUP_TOKEN_ERROR, 403);

    const body = ((await c.req.json().catch(nullIfMissingSchema)) ?? {}) as { email?: unknown; password?: unknown; fullName?: unknown };
    // Validate everything before taking the one-time setup lock: a bad request must never leave the
    // lock held with no owner created (which would block setup for good).
    if (typeof body.email !== "string" || !body.email.trim() || typeof body.password !== "string" || body.password.length < 8) {
      return c.json({ error: { code: "invalid_input", message: "Valid email and password (min 8 chars) required" } }, 400);
    }
    if (body.fullName != null && (typeof body.fullName !== "string" || body.fullName.trim().length > 120)) {
      return c.json({ error: { code: "invalid_input", message: "fullName must be text of at most 120 characters" } }, 400);
    }
    const setupEmail = body.email.trim().toLowerCase();
    const setupFullName = (typeof body.fullName === "string" ? body.fullName.trim() : "") || "Admin";
    const pwHash = await hashPassword(body.password);

    const now = Date.now();
    const userId = createId("usr", now);
    // Atomically acquire the one-time setup lock in D1 so concurrent requests can never both bootstrap owner!
    const setupLockKey = `setup:${ctx.orgId}`;
    const lockRes = await db
      .prepare("INSERT OR IGNORE INTO system_locks (lock_key, owner_id, created_at) VALUES (?, ?, ?)")
      .bind(setupLockKey, userId, now)
      .run();
    if ((lockRes.meta?.changes ?? 1) === 0) {
      return c.json({ error: { code: "already_initialized", message: "Admin account setup is already completed." } }, 409);
    }

    try {
      await db
        .prepare(
          "INSERT INTO admin_users (id, org_id, email, full_name, password_hash, role, created_at, last_login_at) VALUES (?, ?, ?, ?, ?, 'owner', ?, ?)",
        )
        .bind(userId, ctx.orgId, setupEmail, setupFullName, pwHash, now, now)
        .run();
    } catch (err) {
      // Release our lock so setup can be retried.
      await db.prepare("DELETE FROM system_locks WHERE lock_key = ? AND owner_id = ?").bind(setupLockKey, userId).run().catch(() => {});
      throw err;
    }

    // Auto-mint initial Live & Test Secret + Publishable Keys (storing only SHA-256 hash for secrets!)
    const skLive = createApiKey("sk", "live");
    const skTest = createApiKey("sk", "test");
    const pkLive = createApiKey("pk", "live");
    const pkTest = createApiKey("pk", "test");
    await db.batch([
      db
        .prepare(
          "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_at) VALUES (?, ?, 'Default Live Secret', ?, ?, 'secret', 'live', '[\"*\"]', ?)",
        )
        .bind(createId("key", now), ctx.orgId, skLive.prefix, await sha256Hex(skLive.fullKey), now),
      db
        .prepare(
          "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_at) VALUES (?, ?, 'Default Test Secret', ?, ?, 'secret', 'test', '[\"*\"]', ?)",
        )
        .bind(createId("key", now + 1), ctx.orgId, skTest.prefix, await sha256Hex(skTest.fullKey), now),
      db
        .prepare(
          "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, 'Default Live Publishable', ?, 'publishable', 'live', ?)",
        )
        .bind(createId("key", now + 2), ctx.orgId, pkLive.fullKey, now),
      db
        .prepare(
          "INSERT INTO local_api_keys (key_id, org_id, label, key_prefix, key_type, env_mode, created_at) VALUES (?, ?, 'Default Test Publishable', ?, 'publishable', 'test', ?)",
        )
        .bind(createId("key", now + 3), ctx.orgId, pkTest.fullKey, now),
    ]);

    const token = await signPayloadToken(
      { sub: userId, orgId: ctx.orgId, role: "owner" as OrgRole, email: setupEmail, scope: "merchant_session", ver: 1, iat: now, exp: now + 7 * 86_400_000 },
      secretRes.secret,
    );

    await service.writeAuditLog(db, ctx.orgId, "merchant_user", userId, "admin.setup_completed", "admin_user", userId);
    const isHttpsSetup = new URL(c.req.url).protocol === "https:";
    c.header(
      "Set-Cookie",
      `of_admin_sess=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${isHttpsSetup ? "; Secure" : ""}`,
    );
    return c.json(
      {
        userId,
        email: setupEmail,
        role: "owner",
        token,
        secretKeys: { live: skLive.fullKey, test: skTest.fullKey },
        publishableKeys: { live: pkLive.fullKey, test: pkTest.fullKey },
      },
      201,
    );
  });

  app.post("/auth/login", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json()) as { email: string; password: string };
    const cleanEmail = (body.email ?? "").trim().toLowerCase();
    const loginIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `admin_login:${ctx.orgId}:${loginIp}:${cleanEmail}`, 10, 300_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many login attempts; please try again shortly" } }, 429);
    }
    if (!(await checkAuthRateLimit(db, `admin_login:acct:${ctx.orgId}:${cleanEmail}`, 25, 900_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many login attempts; please try again shortly" } }, 429);
    }
    const user = await db
      .prepare("SELECT * FROM admin_users WHERE org_id = ? AND email = ?")
      .bind(ctx.orgId, cleanEmail)
      .first<{ id: string; email: string; full_name: string; password_hash: string; role: OrgRole; session_version?: number }>();
    if (!user || !(await verifyPassword(body.password ?? "", user.password_hash))) {
      return c.json({ error: { code: "invalid_credentials", message: "Invalid email or password" } }, 401);
    }
    // Two-factor sign-in on: no session yet, only the short-lived "enter your code" step.
    if (await brandTwoFactorEnabled(db, user.email)) {
      const pendingTok = await signBrandMfaPending({ email: user.email, kind: "legacy", userId: user.id, orgId: ctx.orgId }, secretRes.secret);
      c.header("Set-Cookie", brandMfaPendingCookie(pendingTok, c.req.url));
      return c.json({ twoFactorRequired: true });
    }

    const now = Date.now();
    await db.prepare("UPDATE admin_users SET last_login_at = ? WHERE id = ?").bind(now, user.id).run();
    const token = await signPayloadToken(
      { sub: user.id, orgId: ctx.orgId, role: user.role, email: user.email, scope: "merchant_session", ver: user.session_version ?? 1, iat: now, exp: now + 7 * 86_400_000 },
      secretRes.secret,
    );
    const isHttpsLogin = new URL(c.req.url).protocol === "https:";
    c.header(
      "Set-Cookie",
      `of_admin_sess=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800${isHttpsLogin ? "; Secure" : ""}`,
    );
    const deviceCookie = await afterBrandSignIn(c, { db, service, orgId: ctx.orgId, signingSecret: secretRes.secret, email: user.email }).catch(() => null);
    if (deviceCookie) c.header("Set-Cookie", deviceCookie, { append: true });
    return c.json({ userId: user.id, email: user.email, fullName: user.full_name, role: user.role, token });
  });

  const clearMerchantAuthCookies = (c: Context) => {
    const isHttps = new URL(c.req.url).protocol === "https:";
    const securePart = isHttps ? "; Secure" : "";
    c.header("Set-Cookie", `of_admin_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`, { append: true });
    c.header("Set-Cookie", `better-auth.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`, {
      append: true,
    });
    if (isHttps) {
      c.header("Set-Cookie", `__Host-of_admin_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`, {
        append: true,
      });
      c.header(
        "Set-Cookie",
        `__Secure-better-auth.session_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`,
        { append: true },
      );
    }
  };

  const handleAdminLogout = async (c: Context) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (secretRes.ok) {
      const bearer = c.req.header("Authorization")?.startsWith("Bearer ")
        ? c.req.header("Authorization")!.slice(7).trim()
        : null;
      const cookieSess =
        readCookieValue(c.req.raw, "__Host-of_admin_sess") ?? readCookieValue(c.req.raw, "of_admin_sess");
      const rawJwt = bearer && !bearer.startsWith("of_") ? bearer : cookieSess;
      if (rawJwt) {
        const claims = await verifyPayloadToken<{ sub?: string; orgId?: string; scope?: string }>(
          rawJwt,
          secretRes.secret,
          { expectedScope: "merchant_session" },
        ).catch(() => null);
        // Never answer "signed out" while the session still works: a failed write is an error the caller retries.
        if (claims?.sub) {
          await db
            .prepare("UPDATE admin_users SET session_version = COALESCE(session_version, 1) + 1 WHERE id = ? AND org_id = ?")
            .bind(claims.sub, claims.orgId || ctx.orgId)
            .run();
        }
      }
    }
    const baTokenRaw =
      readCookieValue(c.req.raw, "__Secure-better-auth.session_token") ??
      readCookieValue(c.req.raw, "better-auth.session_token");
    if (baTokenRaw) {
      const cleanBaTok = baTokenRaw.split(".")[0]?.trim();
      if (cleanBaTok) {
        const baRow = await db
          .prepare(
            "SELECT u.email FROM ba_session s JOIN ba_user u ON u.id = s.user_id WHERE s.token = ? LIMIT 1",
          )
          .bind(cleanBaTok)
          .first<{ email: string }>();
        if (baRow?.email) {
          await db
            .prepare(
              "UPDATE admin_users SET session_version = COALESCE(session_version, 1) + 1 WHERE org_id = ? AND LOWER(email) = LOWER(?)",
            )
            .bind(ctx.orgId, baRow.email)
            .run();
        }
        await db.prepare("DELETE FROM ba_session WHERE token = ?").bind(cleanBaTok).run();
      }
    }
    clearMerchantAuthCookies(c);
    return c.json({ ok: true });
  };
  app.post("/auth/logout", handleAdminLogout);
  app.post("/v1/auth/logout", handleAdminLogout);

  app.post("/auth/forgot-password", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json().catch(() => ({}))) as { email?: string };
    const cleanEmail = (body.email ?? "").trim().toLowerCase();
    const genericMsg = "If an admin account exists with this email, a password reset link has been sent.";
    if (!cleanEmail) return c.json({ ok: true, message: genericMsg });
    const resetIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `admin_pw_reset:${ctx.orgId}:${resetIp}:${cleanEmail}`, 6, 300_000))) {
      return c.json({ ok: true, message: genericMsg });
    }
    // Per-address cap regardless of IP, so rotating addresses can't flood one inbox with reset mail.
    if (!(await checkAuthRateLimit(db, `admin_pw_reset:acct:${ctx.orgId}:${cleanEmail}`, 5, 3_600_000))) {
      return c.json({ ok: true, message: genericMsg });
    }

    const adminRow = await db
      .prepare("SELECT id, email, full_name, password_hash FROM admin_users WHERE org_id = ? AND LOWER(email) = ? LIMIT 1")
      .bind(ctx.orgId, cleanEmail)
      .first<{ id: string; email: string; full_name: string; password_hash: string }>();
    const baUser = !externalAuthVerifier
      ? await db
          .prepare("SELECT id, email, name FROM ba_user WHERE LOWER(email) = ? LIMIT 1")
          .bind(cleanEmail)
          .first<{ id: string; email: string; name: string }>()
          .catch(nullIfMissingSchema)
      : null;

    if (!adminRow && !baUser) {
      return c.json({ ok: true, message: genericMsg });
    }

    const baAcc = baUser
      ? await db
          .prepare("SELECT password FROM ba_account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1")
          .bind(baUser.id)
          .first<{ password: string | null }>()
          .catch(nullIfMissingSchema)
      : null;
    const fingerprint = (
      await sha256Hex(`${adminRow?.password_hash ?? ""}:${baAcc?.password ?? ""}`)
    ).slice(0, 16);

    const resetToken = await signPayloadToken(
      {
        email: cleanEmail,
        orgId: ctx.orgId,
        ph: fingerprint,
        scope: "oss_admin_pw_reset",
        exp: Date.now() + 30 * 60_000,
      },
      secretRes.secret,
    );
    const resetUrl = `${new URL(c.req.url).origin}/auth/login?reset=${encodeURIComponent(resetToken)}`;
    await service.dispatchAndLogEmail(db, {
      orgId: ctx.orgId,
      template: "admin.password_reset",
      to: cleanEmail,
      fromName: "OpenFiliate Security",
      subject: "Reset your workspace password",
      html: `<p>Hi ${escapeHtml(adminRow?.full_name ?? baUser?.name ?? "there")},</p><p>Use the link below within 30 minutes to reset your workspace password:</p><p><a href="${escapeHtml(resetUrl)}">Reset Workspace Password</a></p>`,
      text: `Reset your workspace password (valid 30 minutes): ${resetUrl}`,
    });
    return c.json({ ok: true, message: genericMsg });
  });

  const handleAdminResetPassword = async (c: Context) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json().catch(() => ({}))) as { token?: string; newPassword?: string };
    if (!body.newPassword || body.newPassword.length < 8) {
      return c.json({ error: { code: "weak_password", message: "Password must be at least 8 characters" } }, 400);
    }
    const claims = await verifyPayloadToken<{
      email: string;
      orgId: string;
      ph: string;
      scope?: string;
    }>(body.token ?? "", secretRes.secret, { expectedScope: "oss_admin_pw_reset" });
    if (!claims) {
      return c.json({ error: { code: "invalid_token", message: "Reset link is invalid or expired" } }, 401);
    }

    const adminRow = await db
      .prepare("SELECT id, password_hash FROM admin_users WHERE org_id = ? AND LOWER(email) = ? LIMIT 1")
      .bind(claims.orgId, claims.email)
      .first<{ id: string; password_hash: string }>();
    const baUser = !externalAuthVerifier
      ? await db
          .prepare("SELECT id FROM ba_user WHERE LOWER(email) = ? LIMIT 1")
          .bind(claims.email)
          .first<{ id: string }>()
          .catch(nullIfMissingSchema)
      : null;
    const baAcc = baUser
      ? await db
          .prepare("SELECT id, password FROM ba_account WHERE user_id = ? AND provider_id = 'credential' LIMIT 1")
          .bind(baUser.id)
          .first<{ id: string; password: string | null }>()
          .catch(nullIfMissingSchema)
      : null;

    const currentFp = (
      await sha256Hex(`${adminRow?.password_hash ?? ""}:${baAcc?.password ?? ""}`)
    ).slice(0, 16);
    if (!timingSafeEqualString(currentFp, claims.ph ?? "")) {
      return c.json({ error: { code: "token_already_used", message: "This password reset link has already been used" } }, 401);
    }

    const newHash = await hashPassword(body.newPassword);
    const now = Date.now();
    if (adminRow) {
      await db
        .prepare(
          "UPDATE admin_users SET password_hash = ?, password_updated_at = ?, session_version = COALESCE(session_version, 1) + 1 WHERE id = ?",
        )
        .bind(newHash, now, adminRow.id)
        .run();
    }
    if (baUser) {
      await db.prepare("UPDATE ba_user SET email_verified = 1, updated_at = ? WHERE id = ?").bind(now, baUser.id).run();
      if (baAcc) {
        await db.prepare("UPDATE ba_account SET password = ?, updated_at = ? WHERE id = ?").bind(newHash, now, baAcc.id).run();
      } else {
        await db
          .prepare(
            "INSERT INTO ba_account (id, account_id, provider_id, user_id, password, created_at, updated_at) VALUES (?, ?, 'credential', ?, ?, ?, ?)",
          )
          .bind(createId("usr", now), baUser.id, baUser.id, newHash, now, now)
          .run();
      }
      // Invalidate all active sessions on password reset
      await db.prepare("DELETE FROM ba_session WHERE user_id = ?").bind(baUser.id).run();
      // The emailed reset proved the mailbox (same proof path as every other; sessions already ended).
      await proveBetterAuthEmail(db, { id: baUser.id, email: claims.email }, { setterProven: true });
    }
    clearMerchantAuthCookies(c);
    await service.writeAuditLog(db, claims.orgId || ctx.orgId, "merchant_user", adminRow?.id ?? baUser?.id ?? claims.email, "admin.password_reset_completed", "admin_user", claims.email);
    return c.json({ ok: true, message: "Password updated! Please sign in with your new password." });
  };
  app.post("/auth/reset-password", handleAdminResetPassword);
  app.post("/v1/auth/reset-password", handleAdminResetPassword);

  app.get("/auth/invite/:token", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const rawTok = c.req.param("token");
    const claims = await verifyPayloadToken<{
      email: string;
      role: OrgRole;
      orgId: string;
      scope?: string;
    }>(rawTok, secretRes.secret, { expectedScope: "oss_team_invite" });
    if (!claims) {
      return c.json({ error: { code: "invalid_invite", message: "Invitation link is invalid or expired" } }, 404);
    }
    const invHash = await sha256Hex(rawTok);
    const invRow = await db
      .prepare("SELECT used_at, revoked_at FROM team_invitations WHERE token_hash = ? LIMIT 1")
      .bind(invHash)
      .first<{ used_at: number | null; revoked_at: number | null }>();
    if (invRow && (invRow.used_at != null || invRow.revoked_at != null)) {
      return c.json({ error: { code: "invalid_invite", message: "Invitation link has already been used or revoked" } }, 404);
    }
    return c.json({ valid: true, email: claims.email, role: claims.role, orgId: claims.orgId });
  });

  app.get("/v1/team", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const now = Date.now();
    const [rowsRes, invRes] = await Promise.all([
      db
        .prepare(
          "SELECT a.id, a.email, a.full_name, a.role, a.created_at, a.last_login_at, CASE WHEN t.enabled_at IS NULL THEN 0 ELSE 1 END AS two_factor_enabled FROM admin_users a LEFT JOIN brand_two_factor t ON t.email = LOWER(a.email) WHERE a.org_id = ? ORDER BY a.created_at ASC",
        )
        .bind(ctx.orgId)
        .all(),
      db
        .prepare(
          "SELECT token_hash, email, role, created_at, expires_at FROM team_invitations WHERE org_id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? ORDER BY created_at DESC",
        )
        .bind(ctx.orgId, now)
        .all()
        .catch(() => ({ results: [] })),
    ]);
    return c.json({ data: rowsRes.results, invitations: invRes.results ?? [], requireTwoFactor: await getWorkspaceRequiresTwoFactor(db, ctx.orgId) });
  });

  app.delete("/v1/team/invitations/:tokenHash", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const tokenHash = c.req.param("tokenHash");
    const invite = await db
      .prepare("SELECT token_hash FROM team_invitations WHERE token_hash = ? AND org_id = ?")
      .bind(tokenHash, ctx.orgId)
      .first<{ token_hash: string }>();
    if (!invite) return c.json({ error: { code: "not_found", message: "Invitation not found" } }, 404);
    await db
      .prepare("UPDATE team_invitations SET revoked_at = ? WHERE token_hash = ? AND org_id = ? AND used_at IS NULL")
      .bind(Date.now(), tokenHash, ctx.orgId)
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "owner", "team.invitation_revoked", "team_invitation", tokenHash);
    return c.json({ revoked: true, tokenHash });
  });

  app.post("/v1/team/invite", async (c) => {
    if (externalAuthVerifier) {
      return c.json(
        {
          error: {
            code: delegatedTeamManagement?.inviteCode ?? "delegated_team_management",
            message: delegatedTeamManagement?.inviteMessage ?? "Workspace team memberships are managed via the control plane.",
          },
        },
        403,
      );
    }
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json()) as { email: string; role: OrgRole; fullName?: string };
    const cleanEmail = (body.email ?? "").trim().toLowerCase();
    const invitableRoles: OrgRole[] = ["admin", "partner_manager", "finance", "developer", "viewer"];
    if (body.role !== undefined && (!isValidOrgRole(body.role) || !invitableRoles.includes(body.role))) {
      return c.json(
        {
          error: {
            code: "invalid_role",
            message: "Invited role must be one of: admin, partner_manager, finance, developer, viewer",
          },
        },
        400,
      );
    }
    const role: OrgRole = body.role ?? "partner_manager";
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return c.json({ error: { code: "invalid_email", message: "Valid teammate email required" } }, 400);
    }
    // An invite only ever adds someone new; an existing member's role changes from the team list.
    const alreadyMember = await db
      .prepare("SELECT id FROM admin_users WHERE org_id = ? AND LOWER(email) = ? LIMIT 1")
      .bind(ctx.orgId, cleanEmail)
      .first<{ id: string }>()
      .catch(nullIfMissingSchema);
    if (alreadyMember) {
      return c.json(
        { error: { code: "already_member", message: "This person is already on your team. Change their role from the team list instead." } },
        409,
      );
    }
    const now = Date.now();
    const expMs = now + 7 * 86_400_000;
    const inviteToken = await signPayloadToken(
      {
        email: cleanEmail,
        role,
        orgId: ctx.orgId,
        scope: "oss_team_invite",
        jti: createId("inv", now),
        exp: expMs,
      },
      secretRes.secret,
    );
    const invHash = await sha256Hex(inviteToken);
    await db
      .prepare(
        "INSERT OR REPLACE INTO team_invitations (token_hash, org_id, email, role, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(invHash, ctx.orgId, cleanEmail, role, now, expMs)
      .run()
      .catch(() => {});
    const inviteUrl = `${new URL(c.req.url).origin}/auth/signup?invite=${encodeURIComponent(inviteToken)}`;
    await service.dispatchAndLogEmail(db, {
      orgId: ctx.orgId,
      template: "team.invitation",
      to: cleanEmail,
      fromName: "OpenFiliate Workspace",
      subject: `You've been invited to join as ${role.replace(/_/g, " ")}`,
      html: `<p>Hi ${escapeHtml(body.fullName ?? cleanEmail.split("@")[0] ?? "teammate")},</p><p>You've been invited to join the workspace as <strong>${escapeHtml(role)}</strong>.</p><p><a href="${escapeHtml(inviteUrl)}">Accept Team Invitation</a></p>`,
      text: `Accept your team invitation (${role}): ${inviteUrl}`,
    });
    return c.json({ email: cleanEmail, role, inviteToken, inviteUrl }, 201);
  });

  app.patch("/v1/team/:userId", async (c) => {
    if (externalAuthVerifier) {
      return c.json(
        {
          error: {
            code: delegatedTeamManagement?.inviteCode ?? "delegated_team_management",
            message: delegatedTeamManagement?.inviteMessage ?? "Workspace team memberships are managed via the control plane.",
          },
        },
        403,
      );
    }
    const { ctx, db, service } = await initRequest(c.req.raw);
    const actor = getAuthenticatedActor?.(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as { role?: OrgRole };
    if (!body.role || !isValidOrgRole(body.role)) {
      return c.json(
        {
          error: {
            code: "invalid_role",
            message: "Role must be one of: owner, admin, partner_manager, finance, developer, viewer",
          },
        },
        400,
      );
    }
    const target = await db
      .prepare("SELECT id, email, role FROM admin_users WHERE id = ? AND org_id = ?")
      .bind(c.req.param("userId"), ctx.orgId)
      .first<{ id: string; email: string; role: OrgRole }>();
    if (!target) return c.json({ error: { code: "not_found", message: "Team member not found" } }, 404);

    if ((target.role === "owner" || body.role === "owner") && actor && actor.role !== "owner") {
      return c.json(
        { error: { code: "owner_role_required", message: "Only a workspace owner can assign or modify the owner role" } },
        403,
      );
    }
    if (target.role === "owner" && body.role !== "owner") {
      const ownerCnt = await db
        .prepare("SELECT COUNT(*) as cnt FROM admin_users WHERE org_id = ? AND role = 'owner'")
        .bind(ctx.orgId)
        .first<{ cnt: number }>();
      if ((ownerCnt?.cnt ?? 0) <= 1) {
        return c.json(
          { error: { code: "cannot_demote_last_owner", message: "Cannot demote the last workspace owner" } },
          400,
        );
      }
    }

    const now = Date.now();
    // The keys this member made are capped or revoked in the same transaction as the role change, so a
    // failed write can never leave the smaller role with a key that still has the larger one.
    const userKeys = (
      await db
        .prepare(
          "SELECT key_id, scopes_json FROM local_api_keys WHERE org_id = ? AND created_by_user_id = ? AND revoked_at IS NULL",
        )
        .bind(ctx.orgId, target.id)
        .all<{ key_id: string; scopes_json: string | null }>()
    ).results;
    const writes: D1PreparedStatement[] = [];
    for (const uk of userKeys) {
      let parsedScopes: string[] | null = null;
      try {
        const parsed = JSON.parse(uk.scopes_json || '["*"]') as unknown;
        if (Array.isArray(parsed)) parsedScopes = parsed.map(String);
      } catch {}
      const stillValid = parsedScopes ? validateScopesForRole(body.role, parsedScopes) : null;
      writes.push(
        stillValid?.ok
          ? db
              .prepare("UPDATE local_api_keys SET created_by_role = ?, scopes_json = ? WHERE key_id = ? AND org_id = ?")
              .bind(body.role, JSON.stringify(stillValid.scopes), uk.key_id, ctx.orgId)
          : db
              .prepare("UPDATE local_api_keys SET created_by_role = ?, revoked_at = ? WHERE key_id = ? AND org_id = ?")
              .bind(body.role, now, uk.key_id, ctx.orgId),
      );
    }
    writes.push(
      db
        .prepare(
          "UPDATE ba_member SET role = ? WHERE organization_id = ? AND user_id IN (SELECT id FROM ba_user WHERE LOWER(email) = LOWER(?))",
        )
        .bind(body.role, ctx.orgId, target.email),
      db.prepare("DELETE FROM ba_session WHERE user_id IN (SELECT id FROM ba_user WHERE LOWER(email) = LOWER(?))").bind(target.email),
      db
        .prepare("UPDATE admin_users SET role = ?, session_version = COALESCE(session_version, 1) + 1 WHERE id = ? AND org_id = ?")
        .bind(body.role, target.id, ctx.orgId),
    );
    await db.batch(writes);

    await service.writeAuditLog(
      db,
      ctx.orgId,
      actor?.actorType ?? "merchant_user",
      actor?.actorId ?? "owner",
      "team.role_updated",
      "admin_user",
      target.id,
      { previousRole: target.role, role: body.role },
    );
    return c.json({ updated: true, userId: target.id, role: body.role });
  });

  app.delete("/v1/team/:userId", async (c) => {
    if (externalAuthVerifier) {
      return c.json(
        {
          error: {
            code: delegatedTeamManagement?.inviteCode ?? "delegated_team_management",
            message: delegatedTeamManagement?.inviteMessage ?? "Workspace team memberships are managed via the control plane.",
          },
        },
        403,
      );
    }
    const { ctx, db } = await initRequest(c.req.raw);
    const target = await db
      .prepare("SELECT id, email, role FROM admin_users WHERE id = ? AND org_id = ?")
      .bind(c.req.param("userId"), ctx.orgId)
      .first<{ id: string; email: string; role: OrgRole }>();
    if (!target) return c.json({ error: { code: "not_found", message: "Team member not found" } }, 404);
    if (target.role === "owner") {
      return c.json({ error: { code: "cannot_remove_owner", message: "Workspace owner cannot be removed" } }, 409);
    }
    const now = Date.now();
    // One transaction: the member is never gone from the list while a key or invitation of theirs works.
    await db.batch([
      db
        .prepare("UPDATE local_api_keys SET revoked_at = ? WHERE org_id = ? AND created_by_user_id = ? AND revoked_at IS NULL")
        .bind(now, ctx.orgId, target.id),
      db
        .prepare("UPDATE team_invitations SET revoked_at = ? WHERE +org_id = ? AND LOWER(email) = LOWER(?) AND revoked_at IS NULL")
        .bind(now, ctx.orgId, target.email),
      db.prepare("DELETE FROM admin_users WHERE id = ? AND org_id = ?").bind(target.id, ctx.orgId),
    ]);
    const remainingAdmins = await db
      .prepare("SELECT COUNT(*) as cnt FROM admin_users WHERE LOWER(email) = LOWER(?)")
      .bind(target.email)
      .first<{ cnt: number }>();
    if ((remainingAdmins?.cnt ?? 0) === 0) {
      const baU = await db
        .prepare("SELECT id FROM ba_user WHERE LOWER(email) = LOWER(?)")
        .bind(target.email)
        .first<{ id: string }>();
      if (baU) {
        await db.prepare("DELETE FROM ba_session WHERE user_id = ?").bind(baU.id).run();
        await db.prepare("DELETE FROM ba_user WHERE id = ?").bind(baU.id).run();
      }
      await db.prepare("DELETE FROM brand_known_devices WHERE email = ?").bind(target.email.trim().toLowerCase()).run();
    }
    return c.json({ removed: true });
  });

  // =========================================================================
  // 2. API KEYS CRUD (/v1/api-keys) & SIGNED CLIENT CONVERSION GUARD
  // =========================================================================
  // Credential introspection for CLIs, SDKs and agents (`GET /v1/whoami`): which workspace, mode,
  // program scope, role and scopes this credential has, plus the programs it can use and where the
  // API and MCP server live. Works for secret keys, OAuth access tokens and console sessions.
  app.get("/v1/whoami", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const actor = getAuthenticatedActor?.(c.req.raw);
    if (!actor) {
      return c.json({ error: { code: "unauthorized", message: "Send a secret API key or OAuth access token as 'Authorization: Bearer ...'." } }, 401);
    }
    const bearer = (c.req.header("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
    const credentialType = bearer.startsWith("of_sk_")
      ? "secret_key"
      : bearer.startsWith("of_oat_")
        ? "oauth_token"
        : actor.actorType === "merchant_user"
          ? "session"
          : actor.actorType;
    const orgId = actor.orgId || ctx.orgId;
    const mode: "live" | "test" = actor.envMode ?? (ctx.envMode === "test" ? "test" : "live");
    const programScope = actor.programId ?? null;
    const canReadPrograms = hasActorPermission(actor, "programs:read");
    const programs = canReadPrograms
      ? (
          await db
            .prepare(
              "SELECT id, name, slug, status, currency FROM programs WHERE org_id = ? AND (? IS NULL OR id = ?) ORDER BY created_at ASC LIMIT 100",
            )
            .bind(orgId, programScope, programScope)
            .all<{ id: string; name: string; slug: string; status: string; currency: string }>()
        ).results
      : [];
    // Never a guess: with several programs there is no default, and no one brand's publishable key.
    const pick = programScope ? null : await pickProgram(db, orgId);
    const keyProgramId = programScope ?? pick?.program?.id ?? (pick?.program === null && pick.reason === "program_required" ? NO_ONE_PROGRAM : null);
    const defaultProgramId = programScope ?? (canReadPrograms ? (pick?.program?.id ?? null) : null);
    const pk = await db
      .prepare(
        "SELECT key_prefix FROM local_api_keys WHERE org_id = ? AND key_type = 'publishable' AND revoked_at IS NULL AND env_mode = ? AND (? IS NULL OR program_id IS NULL OR program_id = ?) ORDER BY CASE WHEN program_id = ? THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
      )
      .bind(orgId, mode, keyProgramId, keyProgramId, keyProgramId)
      .first<{ key_prefix: string }>()
      .catch(() => null);
    const origin = new URL(c.req.url).origin;
    c.header("Cache-Control", "no-store");
    return c.json({
      object: "whoami",
      org: { id: orgId },
      mode,
      credential: {
        type: credentialType,
        id: actor.actorId,
        role: actor.role,
        scopes: actor.scopes,
        mode,
        programId: programScope,
        ...(actor.email ? { email: actor.email } : {}),
      },
      programs,
      defaultProgramId,
      publishableKey: pk?.key_prefix ?? null,
      links: {
        api: `${origin}/v1`,
        mcp: `${origin}/v1/mcp`,
        openapi: `${origin}/openapi.json`,
        docs: "https://docs.openfiliate.com/api-reference",
        errors: "https://docs.openfiliate.com/errors",
      },
      ...(mode === "test"
        ? { notice: "Test mode: this credential only reads and writes test data. Use a live key (or switch the console to live) for real sales and payouts." }
        : {}),
    });
  });

  // The publishable key for the tracking snippet. Publishable keys are public by design (they ship
  // in the website's HTML), so any team member who can read the program may see it, even without
  // permission to manage API keys.
  app.get("/v1/publishable-key", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const asked = ctx.restrictedProgramId ?? (c.req.query("programId") || null);
    const pick = asked ? null : await pickProgram(db, ctx.orgId);
    const several = pick?.program === null && pick.reason === "program_required" ? pick : null;
    const programId = several ? NO_ONE_PROGRAM : (asked ?? pick?.program?.id ?? null);
    const row = await db
      .prepare(
        "SELECT key_prefix, program_id, env_mode, created_at FROM local_api_keys WHERE org_id = ? AND key_type = 'publishable' AND revoked_at IS NULL AND env_mode = ? AND (? IS NULL OR program_id IS NULL OR program_id = ?) ORDER BY CASE WHEN program_id = ? THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
      )
      .bind(ctx.orgId, ctx.envMode, programId, programId, programId)
      .first<{ key_prefix: string; program_id: string | null; env_mode: string; created_at: number }>();
    if (!row && several) {
      const problem = programPickProblem(several, { listChoices: true });
      return c.json({ error: problem.error }, problem.status);
    }
    return c.json({ data: row ? { publishableKey: row.key_prefix, programId: row.program_id, envMode: row.env_mode } : null });
  });

  app.get("/v1/api-keys", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const actor = getAuthenticatedActor?.(c.req.raw);
    const restrictProg = actor?.programId ?? ctx.restrictedProgramId ?? c.req.query("programId") ?? null;
    const restrictEnv =
      actor?.actorType === "api_key"
        ? (actor.envMode ?? ctx.envMode)
        : c.req.query("envMode") === "live" || c.req.query("envMode") === "test"
          ? c.req.query("envMode")!
          : c.req.header("X-OpenFiliate-Env")
            ? ctx.envMode
            : null;
    const rows = await db
      .prepare(
        "SELECT key_id, program_id, label, key_prefix, key_type, env_mode, scopes_json, created_by_role, revoked_at, last_used_at, created_at FROM local_api_keys WHERE org_id = ? AND (? IS NULL OR program_id = ?) AND (? IS NULL OR env_mode = ?) ORDER BY created_at DESC",
      )
      .bind(ctx.orgId, restrictProg, restrictProg, restrictEnv, restrictEnv)
      .all();
    return c.json({ data: rows.results });
  });

  app.post("/v1/api-keys", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const actor = getAuthenticatedActor?.(c.req.raw);
    const body = (await c.req.json()) as {
      label?: string;
      keyType: "publishable" | "secret";
      envMode?: "live" | "test";
      programId?: string;
      scopes?: string[];
    };
    if (body.keyType !== "publishable" && body.keyType !== "secret") {
      return c.json(
        validationErrorBody([{ field: "keyType", message: 'keyType must be "secret" (server-side) or "publishable" (browser/app SDK)' }]),
        400,
      );
    }
    if (body.envMode !== undefined && body.envMode !== "live" && body.envMode !== "test") {
      return c.json(validationErrorBody([{ field: "envMode", message: 'envMode must be "live" or "test"' }]), 400);
    }
    if (actor?.actorType === "api_key" && actor.envMode && body.envMode && body.envMode !== actor.envMode) {
      return c.json(
        { error: { code: "env_mode_mismatch", message: `A '${actor.envMode}' API key cannot mint '${body.envMode}' API keys` } },
        403,
      );
    }
    if (body.programId) {
      const progOwned = await db
        .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
        .bind(body.programId, ctx.orgId)
        .first<{ id: string }>();
      if (!progOwned) {
        return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
      }
      if (actor?.programId && actor.programId !== body.programId) {
        return c.json({ error: { code: "forbidden_program_scope", message: "Cannot mint API key for another program" } }, 403);
      }
    }
    const scopeCheck = validateScopesForRole(actor?.role ?? "owner", body.scopes);
    if (!scopeCheck.ok) {
      return c.json({ error: { code: "forbidden_scope_escalation", message: scopeCheck.message } }, 403);
    }
    if (actor?.actorType === "api_key" && !actor.scopes.includes("*") && !actor.scopes.includes("workspace:write")) {
      const disallowed = scopeCheck.scopes.find((s) => !actor.scopes.includes(s));
      if (disallowed) {
        return c.json(
          { error: { code: "forbidden_scope_escalation", message: `API key cannot grant scope '${disallowed}' beyond its own scopes` } },
          403,
        );
      }
    }
    const effectiveScopes = scopeCheck.scopes;
    const effectiveProgramId = actor?.programId ?? body.programId ?? null;
    const envMode = (actor?.actorType === "api_key" ? actor.envMode : undefined) ?? body.envMode ?? ctx.envMode;
    const generated = createApiKey(body.keyType === "secret" ? "sk" : "pk", envMode);
    const keyId = createId("key");
    const now = Date.now();

    const createdByRole: OrgRole = actor?.role ?? "owner";
    const createdByUserId = actor?.actorType === "merchant_user" ? actor.actorId : null;

    await db
      .prepare(
        `INSERT INTO local_api_keys (key_id, org_id, program_id, label, key_prefix, secret_sha256_hex, key_type, env_mode, scopes_json, created_by_role, created_by_user_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        keyId,
        ctx.orgId,
        effectiveProgramId,
        body.label ?? `${body.keyType} ${envMode} key`,
        body.keyType === "secret" ? generated.prefix : generated.fullKey,
        body.keyType === "secret" ? await sha256Hex(generated.fullKey) : null,
        body.keyType,
        envMode,
        JSON.stringify(effectiveScopes),
        createdByRole,
        createdByUserId,
        now,
      )
      .run();

    await service.writeAuditLog(db, ctx.orgId, actor?.actorType ?? "merchant_user", actor?.actorId ?? "admin", "api_key.created", "api_key", keyId, {
      keyType: body.keyType,
      envMode,
      scopes: effectiveScopes,
    });
    return c.json(
      {
        keyId,
        key: generated.fullKey,
        fullKey: generated.fullKey,
        prefix: generated.prefix,
        keyType: body.keyType,
        envMode,
        programId: effectiveProgramId,
        scopes: effectiveScopes,
      },
      201,
    );
  });

  app.delete("/v1/api-keys/:keyId", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const actor = getAuthenticatedActor?.(c.req.raw);
    const keyId = c.req.param("keyId");
    const targetKey = await db
      .prepare(
        "SELECT key_id, program_id, env_mode, scopes_json, created_by_role FROM local_api_keys WHERE key_id = ? AND org_id = ? LIMIT 1",
      )
      .bind(keyId, ctx.orgId)
      .first<{
        key_id: string;
        program_id: string | null;
        env_mode: "live" | "test";
        scopes_json: string | null;
        created_by_role?: string | null;
      }>();
    if (!targetKey) {
      return c.json({ error: { code: "not_found", message: "API key not found" } }, 404);
    }
    if (actor) {
      if (actor.programId && targetKey.program_id !== actor.programId) {
        return c.json(
          { error: { code: "forbidden_program_scope", message: "Cannot revoke an API key outside your program scope" } },
          403,
        );
      }
      if (actor.actorType === "api_key" && actor.envMode && targetKey.env_mode !== actor.envMode) {
        return c.json(
          { error: { code: "env_mode_mismatch", message: `A '${actor.envMode}' API key cannot revoke '${targetKey.env_mode}' keys` } },
          403,
        );
      }
      // Whoever could have made a key with these scopes may also turn it off, whoever made it.
      let targetScopes: string[] = ["*"];
      try {
        targetScopes = JSON.parse(targetKey.scopes_json || '["*"]') as string[];
      } catch {}
      const scopeCheck = validateScopesForRole(actor.role, targetScopes);
      if (!scopeCheck.ok) {
        return c.json({ error: { code: "forbidden_scope_escalation", message: scopeCheck.message } }, 403);
      }
      if (actor.actorType === "api_key" && !actor.scopes.includes("*") && !actor.scopes.includes("workspace:write")) {
        const disallowed = targetScopes.find((s) => !actor.scopes.includes(s));
        if (disallowed) {
          return c.json(
            { error: { code: "forbidden_scope_escalation", message: `API key cannot revoke a key possessing scope '${disallowed}'` } },
            403,
          );
        }
      }
    }
    await db
      .prepare("UPDATE local_api_keys SET revoked_at = ? WHERE key_id = ? AND org_id = ?")
      .bind(Date.now(), keyId, ctx.orgId)
      .run();
    await service.writeAuditLog(
      db,
      ctx.orgId,
      actor?.actorType ?? "merchant_user",
      actor?.actorId ?? "admin",
      "api_key.revoked",
      "api_key",
      keyId,
    );
    return c.json({ revoked: true, keyId });
  });

  // Authenticated server-to-server endpoint to mint a short-lived signed browser conversion token
  app.post("/v1/conversions/client-token", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json()) as {
      programId: string;
      externalOrderId: string;
      customerExternalId: string;
      amountMinor: number;
      currency: string;
      couponCode?: string | null;
      eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
      ttlMs?: number;
    };
    const clientTokenAmountProblem = moneyAmountInputError(body.amountMinor ?? 0, "amountMinor");
    if (clientTokenAmountProblem) {
      return c.json({ error: { code: "validation_failed", message: clientTokenAmountProblem, field: "amountMinor" } }, 400);
    }
    const programProblem = await fillBodyProgram(db, ctx, body);
    if (programProblem) return c.json({ error: programProblem.error }, programProblem.status);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const ownsProg = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!ownsProg) {
      return c.json({ error: { code: "program_not_found", message: "Program not found in this workspace" } }, 404);
    }
    const clampedTtlMs = Math.min(3_600_000, Math.max(5_000, Math.round(Number(body.ttlMs ?? 300_000))));
    const expiresAt = Date.now() + clampedTtlMs;
    const signedToken = await signPayloadToken(
      {
        orgId: ctx.orgId,
        envMode: ctx.envMode,
        programId: body.programId,
        externalOrderId: body.externalOrderId,
        customerExternalId: body.customerExternalId,
        amountMinor: body.amountMinor,
        currency: body.currency,
        ...(body.couponCode !== undefined ? { couponCode: body.couponCode } : {}),
        ...(body.eventKind ? { eventKind: body.eventKind } : {}),
        scope: "signed_client_conversion",
        exp: expiresAt,
      },
      secretRes.secret,
    );
    return c.json({ signedToken, expiresAt }, 201);
  });

  // Security: Blocks unsigned browser DevTools conversions; accepts only server-signed HMAC tokens!
  app.post("/v1/sdk/conversions", async (c) => {
    const { ctx: baseCtx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    let ctx = baseCtx;
    if (helpers.resolveSdkKeyContext) {
      const sdkAuth = await helpers.resolveSdkKeyContext(c.req.raw, db, baseCtx);
      if (!sdkAuth.ok) {
        return c.json({ error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
      }
      ctx = sdkAuth.ctx;
    }
    const body = (await c.req.json()) as {
      signedToken?: string;
      clickId?: string | null;
      firstClickId?: string | null;
      couponCode?: string | null;
    };
    if (!body.signedToken) {
      return c.json(
        {
          error: {
            code: "unsigned_client_conversion_blocked",
            message: "Unsigned browser monetary conversions are disabled. Provide a server-signed HMAC token or use billing webhooks.",
          },
        },
        403,
      );
    }

    const claims = await verifyPayloadToken<{
      orgId?: string;
      envMode?: "live" | "test";
      programId: string;
      externalOrderId: string;
      customerExternalId: string;
      amountMinor: number;
      currency: string;
      couponCode?: string | null;
      eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
      scope: string;
    }>(body.signedToken, secretRes.secret, { expectedScope: "signed_client_conversion" });

    if (!claims) {
      return c.json({ error: { code: "invalid_signed_token", message: "Invalid or expired conversion token" } }, 403);
    }
    if (claims.orgId && claims.orgId !== ctx.orgId) {
      return c.json({ error: { code: "tenant_mismatch", message: "Conversion token belongs to a different workspace" } }, 403);
    }
    const effectiveCtx: TenantContext = claims.envMode ? { ...ctx, envMode: claims.envMode } : ctx;
    // If server explicitly bound `couponCode` into `signedToken` (even `null`), ignore browser-supplied `body.couponCode`!
    const effectiveCouponCode = claims.couponCode !== undefined ? claims.couponCode : body.couponCode;

    const res = await service.processConversion(db, effectiveCtx, {
      programId: claims.programId,
      externalEventId: `signed_cli:${claims.externalOrderId}`,
      externalOrderId: claims.externalOrderId,
      customerExternalId: claims.customerExternalId,
      channel: "web",
      eventKind: claims.eventKind ?? "one_time",
      currency: claims.currency,
      grossAmountMinor: claims.amountMinor,
      clickId: body.clickId,
      firstClickId: body.firstClickId,
      couponCode: effectiveCouponCode,
      buyerIpSubnet: extractIpSubnet(c.req.header("cf-connecting-ip")),
    });
    // of.js drops a stored first click this workspace does not know (or that expired).
    const firstClickInvalid =
      typeof body.firstClickId === "string" && body.firstClickId
        ? !(await db
            .prepare("SELECT id FROM attributed_clicks WHERE id = ? AND org_id = ? AND env_mode = ? AND expires_at >= ? LIMIT 1")
            .bind(body.firstClickId, effectiveCtx.orgId, effectiveCtx.envMode, Date.now())
            .first())
        : false;
    return c.json(firstClickInvalid ? { ...res, firstClickInvalid: true } : res, res.duplicate ? 200 : 201);
  });

  // =========================================================================
  // 3. PROGRAM EDIT, GROUPS, MILESTONE BONUSES, TRIGGERS, ANNOUNCEMENTS, EMAILS
  // =========================================================================
  app.get("/v1/programs/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const row = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<ProgramRow>();
    if (!row) return c.json({ error: { code: "not_found", message: "Program not found" } }, 404);
    const branding = JSON.parse(row.branding_json || "{}") as { primaryColor?: string };
    return c.json({ data: row, theme: generateBrandThemeTokens(branding.primaryColor ?? "#5b6f00") });
  });

  app.patch("/v1/programs/:id", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const id = c.req.param("id");
    const existing = await db.prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?").bind(id, ctx.orgId).first<ProgramRow>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Program not found" } }, 404);

    const body = (await c.req.json()) as {
      name?: string;
      status?: ProgramRow["status"];
      primaryLandingUrl?: string;
      iosAppStoreUrl?: string | null;
      androidPlayStoreUrl?: string | null;
      /** What the app shows a buyer with a partner's code, unless the code has its own (app-offers.ts). */
      mobileOfferingKey?: string | null;
      appleOfferIdentifier?: string | null;
      googlePlayOfferId?: string | null;
      cookieWindowDays?: number;
      holdWindowDays?: number;
      minPayoutMinor?: number;
      autoApproveAffiliates?: boolean;
      attributionModel?: ProgramRow["attribution_model"];
      couponVsClickPriority?: ProgramRow["coupon_vs_click_priority"];
      commissionBasis?: ProgramRow["commission_basis"];
      allowHousePromoStacking?: boolean;
      mlmEnabled?: boolean;
      mlmTier2Mode?: ProgramRow["mlm_tier2_mode"];
      mlmTier2RateBps?: number;
      allowReattributionAfterChurnDays?: number | null;
      postTerminationSunsetDays?: number;
      oneTimePurchasePolicy?: "as_payment" | "first_purchase_only" | "exclude";
      firstPurchaseWindowDays?: number | null;
      refundClawbackPolicy?: "always" | "until_paid" | "within_days";
      refundClawbackDays?: number | null;
      commissionReview?: "auto" | "first_sale" | "all";
      customDomain?: string | null;
      autoCouponTemplate?: string;
      branding?: Record<string, unknown>;
      termsMarkdown?: string;
      protectedSlugTerms?: string[] | null;
      /** Accepted only unchanged: the slug is fixed at creation so old links that carry it keep working. */
      slug?: string;
      /** Accepted only unchanged: every amount of the program is kept in it. */
      currency?: string;
    };
    // "within_days" may rely on days already saved on the program.
    const progErrors = validateProgramSettings(
      body.refundClawbackPolicy === "within_days" && body.refundClawbackDays === undefined && existing.refund_clawback_days != null
        ? { ...body, refundClawbackDays: existing.refund_clawback_days }
        : body,
      { partial: true },
    );
    if (body.slug !== undefined && String(body.slug).trim() !== existing.slug) {
      progErrors.push({
        field: "slug",
        message:
          "A program's slug can't be changed after it is created, so links that already use it keep working. Change the program name instead; links and the API use the program ID.",
      });
    }
    if (body.currency !== undefined && String(body.currency).trim().toUpperCase() !== existing.currency) {
      progErrors.push({
        field: "currency",
        message: `A program's currency can't be changed after it is created (this one uses ${existing.currency}). Create a new program in the other currency and archive this one.`,
      });
    }
    if (existing.site_links_only && body.primaryLandingUrl !== undefined && appStoreOf(body.primaryLandingUrl)) {
      progErrors.push({
        field: "primaryLandingUrl",
        message: "This program uses site links only, and app stores ignore partner links. Turn on short links in the program's settings first.",
      });
    }
    // The custom domain ends up in partner emails and links: a bare public hostname only.
    if (body.customDomain !== undefined && body.customDomain !== null && String(body.customDomain).trim() !== "") {
      const host = normalizeCustomHostname(body.customDomain);
      if (!host) {
        progErrors.push({
          field: "customDomain",
          message: "customDomain must be a domain name like partners.example.com (no https://, path, port or IP address).",
        });
      } else {
        body.customDomain = host;
      }
    }
    if (progErrors.length > 0) return c.json(validationErrorBody(progErrors), 400);
    if (body.protectedSlugTerms !== undefined) {
      const cleanTerms = Array.from(new Set((body.protectedSlugTerms ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)));
      await db
        .prepare("UPDATE programs SET protected_slug_terms_json = ? WHERE id = ? AND org_id = ?")
        .bind(cleanTerms.length ? JSON.stringify(cleanTerms) : null, c.req.param("id"), ctx.orgId)
        .run();
    }
    if (body.primaryLandingUrl !== undefined) body.primaryLandingUrl = parseHttpUrl(body.primaryLandingUrl)!;

    if (existing.status === "archived" && body.status && body.status !== "archived") {
      const activeCountRow = await db
        .prepare("SELECT COUNT(*) as cnt FROM programs WHERE org_id = ? AND status != 'archived'")
        .bind(ctx.orgId)
        .first<{ cnt: number }>();
      const progQuota = await ports.quota.check(ctx, "create_program", activeCountRow?.cnt ?? 0);
      if (!progQuota.allowed) {
        return c.json(
          {
            error: {
              code: "plan_upgrade_required",
              message: progQuota.reason ?? "Active program limit reached for current plan",
              upgradeTier: progQuota.upgradeTier,
            },
          },
          403,
        );
      }
    }

    if (body.mlmEnabled === true && existing.mlm_enabled === 0) {
      const mlmQuota = await ports.quota.check(ctx, "enable_mlm");
      if (!mlmQuota.allowed) {
        return c.json({ error: { code: "mlm_not_in_plan", message: mlmQuota.reason } }, 403);
      }
    }

    const mergedBranding = body.branding
      ? { ...(JSON.parse(existing.branding_json || "{}") as Record<string, unknown>), ...body.branding }
      : JSON.parse(existing.branding_json || "{}");

    const { offers } = readAppOffers(body);
    const nextTermsMarkdown = body.termsMarkdown !== undefined ? body.termsMarkdown : existing.terms_markdown;
    const nextTermsVersion =
      body.termsMarkdown !== undefined && body.termsMarkdown !== existing.terms_markdown
        ? (existing.terms_version ?? 1) + 1
        : (existing.terms_version ?? 1);

    const now = Date.now();
    await db
      .prepare(
        `UPDATE programs SET
           name = ?, status = ?, primary_landing_url = ?, ios_app_store_url = ?, android_play_store_url = ?,
           mobile_offering_key = ?, apple_offer_identifier = ?, google_play_offer_id = ?,
           cookie_window_days = ?, hold_window_days = ?, min_payout_minor = ?, auto_approve_affiliates = ?,
           attribution_model = ?, coupon_vs_click_priority = ?, commission_basis = ?, allow_house_promo_stacking = ?,
           mlm_enabled = ?, mlm_tier2_mode = ?, mlm_tier2_rate_bps = ?,
           allow_reattribution_after_churn_days = ?, post_termination_sunset_days = ?, custom_domain = ?, auto_coupon_template = ?,
           branding_json = ?, terms_markdown = ?, terms_version = ?, updated_at = ?
         WHERE id = ? AND org_id = ?`,
      )
      .bind(
        body.name ?? existing.name,
        body.status ?? existing.status,
        body.primaryLandingUrl ?? existing.primary_landing_url,
        // A landing page on an app store also is that store's address, unless one is set.
        body.iosAppStoreUrl !== undefined
          ? body.iosAppStoreUrl
          : (existing.ios_app_store_url ?? (appStoreOf(body.primaryLandingUrl) === "ios" ? body.primaryLandingUrl! : null)),
        body.androidPlayStoreUrl !== undefined
          ? body.androidPlayStoreUrl
          : (existing.android_play_store_url ?? (appStoreOf(body.primaryLandingUrl) === "android" ? body.primaryLandingUrl! : null)),
        offers.mobileOfferingKey !== undefined ? offers.mobileOfferingKey : (existing.mobile_offering_key ?? null),
        offers.appleOfferIdentifier !== undefined ? offers.appleOfferIdentifier : (existing.apple_offer_identifier ?? null),
        offers.googlePlayOfferId !== undefined ? offers.googlePlayOfferId : (existing.google_play_offer_id ?? null),
        body.cookieWindowDays ?? existing.cookie_window_days,
        body.holdWindowDays ?? existing.hold_window_days,
        body.minPayoutMinor ?? existing.min_payout_minor,
        body.autoApproveAffiliates === undefined ? existing.auto_approve_affiliates : body.autoApproveAffiliates ? 1 : 0,
        body.attributionModel ?? existing.attribution_model,
        body.couponVsClickPriority ?? existing.coupon_vs_click_priority,
        body.commissionBasis ?? existing.commission_basis,
        body.allowHousePromoStacking === undefined ? existing.allow_house_promo_stacking : body.allowHousePromoStacking ? 1 : 0,
        body.mlmEnabled === undefined ? existing.mlm_enabled : body.mlmEnabled ? 1 : 0,
        body.mlmTier2Mode ?? existing.mlm_tier2_mode,
        body.mlmTier2RateBps ?? existing.mlm_tier2_rate_bps,
        body.allowReattributionAfterChurnDays !== undefined
          ? body.allowReattributionAfterChurnDays
          : (existing.allow_reattribution_after_churn_days ?? null),
        body.postTerminationSunsetDays !== undefined
          ? Math.max(0, Math.round(body.postTerminationSunsetDays))
          : (existing.post_termination_sunset_days ?? 0),
        body.customDomain !== undefined ? (body.customDomain?.trim().toLowerCase() || null) : (existing.custom_domain ?? null),
        body.autoCouponTemplate ?? existing.auto_coupon_template,
        JSON.stringify(mergedBranding),
        nextTermsMarkdown,
        nextTermsVersion,
        now,
        id,
        ctx.orgId,
      )
      .run();
    if (body.minPayoutMinor !== undefined) {
      // The payout setup keeps a copy of the minimum.
      await db
        .prepare("UPDATE payout_rail_configs SET auto_settle_threshold_minor = ? WHERE program_id = ? AND org_id = ?")
        .bind(body.minPayoutMinor, id, ctx.orgId)
        .run();
    }

    if (existing.status === "archived" && body.status && body.status !== "archived") {
      // Programs brought back by requests sent together were each counted before any was saved. Now that this
      // one counts too, check again and archive it if the plan has no room.
      const others = await db
        .prepare("SELECT COUNT(*) as cnt FROM programs WHERE org_id = ? AND status != 'archived' AND id != ?")
        .bind(ctx.orgId, id)
        .first<{ cnt: number }>();
      const placed = await ports.quota.check(ctx, "create_program", others?.cnt ?? 0);
      if (!placed.allowed) {
        await db.prepare("UPDATE programs SET status = 'archived', updated_at = ? WHERE id = ? AND org_id = ?").bind(now, id, ctx.orgId).run();
        return c.json(
          {
            error: {
              code: "plan_upgrade_required",
              message: placed.reason ?? "Active program limit reached for current plan",
              upgradeTier: placed.upgradeTier,
            },
          },
          403,
        );
      }
    }

    if (body.commissionReview !== undefined) {
      await db
        .prepare("UPDATE programs SET commission_review = ?, updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(body.commissionReview === "auto" ? null : body.commissionReview, now, id, ctx.orgId)
        .run();
      await service
        .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "owner", "program.commission_review_updated", "program", id, {
          before: existing.commission_review ?? "auto",
          after: body.commissionReview,
        })
        .catch(() => {});
    }
    const policyChanged =
      body.oneTimePurchasePolicy !== undefined ||
      body.firstPurchaseWindowDays !== undefined ||
      body.refundClawbackPolicy !== undefined ||
      body.refundClawbackDays !== undefined;
    if (policyChanged) {
      await db
        .prepare(
          `UPDATE programs SET one_time_purchase_policy = ?, first_purchase_window_days = ?,
             refund_clawback_policy = ?, refund_clawback_days = ?, updated_at = ?
           WHERE id = ? AND org_id = ?`,
        )
        .bind(
          body.oneTimePurchasePolicy !== undefined
            ? body.oneTimePurchasePolicy === "as_payment"
              ? null
              : body.oneTimePurchasePolicy
            : (existing.one_time_purchase_policy ?? null),
          body.firstPurchaseWindowDays !== undefined ? body.firstPurchaseWindowDays : (existing.first_purchase_window_days ?? null),
          body.refundClawbackPolicy !== undefined
            ? body.refundClawbackPolicy === "always"
              ? null
              : body.refundClawbackPolicy
            : (existing.refund_clawback_policy ?? null),
          body.refundClawbackDays !== undefined ? body.refundClawbackDays : (existing.refund_clawback_days ?? null),
          now,
          id,
          ctx.orgId,
        )
        .run();
      await service
        .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "owner", "program.commission_policy_updated", "program", id, {
          before: {
            oneTimePurchasePolicy: existing.one_time_purchase_policy ?? "as_payment",
            firstPurchaseWindowDays: existing.first_purchase_window_days ?? null,
            refundClawbackPolicy: existing.refund_clawback_policy ?? "always",
            refundClawbackDays: existing.refund_clawback_days ?? null,
          },
          changes: {
            oneTimePurchasePolicy: body.oneTimePurchasePolicy,
            firstPurchaseWindowDays: body.firstPurchaseWindowDays,
            refundClawbackPolicy: body.refundClawbackPolicy,
            refundClawbackDays: body.refundClawbackDays,
          },
        })
        .catch(() => {});
    }

    if (body.status && body.status !== existing.status) {
      // Shopify discounts of the program's codes follow the program (off while paused/archived).
      await service.requestCouponStoreSync(ctx.orgId, id, "live", "program.status_changed");
      const shouldDeactivateStripePromos =
        existing.status === "active" && (body.status === "paused" || body.status === "archived");
      const shouldReactivateStripePromos =
        (existing.status === "paused" || existing.status === "archived") && body.status === "active";
      if (shouldDeactivateStripePromos || shouldReactivateStripePromos) {
        try {
          const { bindings } = await initRequest(c.req.raw);
          const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
          if (secretRes.ok) {
            const stripeConn = await db
              .prepare("SELECT credentials_enc, config_json FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = 'stripe' AND status = 'active' LIMIT 1")
              .bind(ctx.orgId, id)
              .first<{ credentials_enc: string; config_json: string | null }>()
              .catch(() => null);
            if (stripeConn) {
              const cfg = JSON.parse(stripeConn.config_json || "{}") as { stripeApiKey?: string; stripeCouponId?: string; stripeApiBase?: string };
              let stripeApiKey = cfg.stripeApiKey;
              if (!stripeApiKey && stripeConn.credentials_enc) {
                const dec = await decryptField(stripeConn.credentials_enc, secretRes.secret, { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" });
                if (dec && dec.trim().startsWith("{")) {
                  try {
                    stripeApiKey = (JSON.parse(dec) as { stripeApiKey?: string }).stripeApiKey;
                  } catch {}
                }
              }
              if (stripeApiKey && cfg.stripeCouponId) {
                const stripeClient = new StripePromoSyncClient(stripeApiKey, cfg.stripeApiBase || "https://api.stripe.com");
                const syncedCoupons = (
                  await db
                    .prepare(
                      shouldDeactivateStripePromos
                        ? "SELECT stripe_promotion_code_id FROM coupons WHERE org_id = ? AND program_id = ? AND stripe_promotion_code_id IS NOT NULL"
                        : `SELECT c.stripe_promotion_code_id
                           FROM coupons c
                           LEFT JOIN affiliates a ON a.id = c.affiliate_id
                           WHERE c.org_id = ? AND c.program_id = ?
                             AND c.stripe_promotion_code_id IS NOT NULL
                             AND c.status = 'active'
                             AND COALESCE(c.is_safelink, 0) = 0
                             AND (c.expires_at IS NULL OR c.expires_at > ?)
                             AND (c.affiliate_id IS NULL OR a.status = 'active')`,
                    )
                    .bind(
                      ...(shouldDeactivateStripePromos ? [ctx.orgId, id] : [ctx.orgId, id, now]),
                    )
                    .all<{ stripe_promotion_code_id: string }>()
                    .catch(() => ({ results: [] as Array<{ stripe_promotion_code_id: string }> }))
                ).results;
                for (const sc of syncedCoupons) {
                  if (sc.stripe_promotion_code_id) {
                    await stripeClient
                      .setPromotionCodeActive(sc.stripe_promotion_code_id, !shouldDeactivateStripePromos)
                      .catch(() => {});
                  }
                }
              }
            }
          }
        } catch {
          // Non-fatal best-effort Stripe sync
        }
      }
    }

    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "program.updated", "program", id, { ...body, before: valuesBefore(body, existing) });

    // Pausing, closing or reopening the whole program changes what partners earn: tell them.
    // (Paused/archived programs also drop out of the public marketplace automatically.)
    if (body.status && body.status !== existing.status) {
      const notice: "paused" | "archived" | "resumed" | null =
        // A draft was never open, so opening it isn't "open again" and setting it to paused stops nothing.
        existing.status === "draft" && body.status !== "archived"
          ? null
          : body.status === "active"
            ? "resumed"
            : body.status === "paused" || body.status === "archived"
              ? body.status
              : null;
      if (notice) {
        const sendProgramNotices = async () => {
          const partners = (
            await db
              .prepare(
                "SELECT email, display_name, preferred_locale FROM affiliates WHERE org_id = ? AND program_id = ? AND status IN ('active', 'paused') AND env_mode = 'live' LIMIT 5000",
              )
              .bind(ctx.orgId, id)
              .all<{ email: string; display_name: string; preferred_locale: string | null }>()
          ).results;
          const portalUrl = await service.partnerPortalUrl(ctx.orgId, { id }, { portalOrigin: new URL(c.req.url).origin });
          const programName = body.name?.trim() || existing.name;
          for (const p of partners) {
            if (!p.email) continue;
            const mail = renderProgramStatusChangedEmail(
              { brandName: programName, portalUrl, locale: p.preferred_locale },
              { displayName: p.display_name, status: notice },
            );
            await service
              .dispatchAndLogEmail(db, { orgId: ctx.orgId, programId: id, template: `partner.program_${notice}`, to: p.email, fromName: partnerSenderName(programName), ...mail })
              .catch(() => {});
          }
          await service
            .writeAuditLog(db, ctx.orgId, "system_workflow", "program_status_notice", `program.partners_notified_${notice}`, "program", id, {
              notified: partners.length,
            })
            .catch(() => {});
        };
        let deferred = false;
        try {
          c.executionCtx.waitUntil(sendProgramNotices().catch(() => {}));
          deferred = true;
        } catch {
          deferred = false;
        }
        if (!deferred) await sendProgramNotices().catch(() => {});
      }
    }
    const updated = await db.prepare("SELECT * FROM programs WHERE id = ?").bind(id).first<ProgramRow>();
    return c.json({
      data: updated,
      theme: generateBrandThemeTokens(String((mergedBranding as { primaryColor?: string }).primaryColor ?? "#5b6f00")),
    });
  });

  app.get("/v1/programs/:id/commission-rules", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = await db
      .prepare("SELECT * FROM commission_rules WHERE org_id = ? AND program_id = ? ORDER BY priority DESC, created_at DESC")
      .bind(ctx.orgId, c.req.param("id"))
      .all();
    return c.json({ data: rows.results });
  });

  app.post("/v1/programs/:id/commission-rules", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const body = (await c.req.json()) as {
      scopeType: "program_default" | "group" | "sku" | "affiliate_override" | "affiliate";
      scopeTargetId?: string | null;
      countryCodes?: string[] | null;
      priority?: number;
      calcType?: "percentage" | "flat" | "hybrid";
      initialRateBps?: number;
      renewalRateBps?: number | null;
      flatAmountMinor?: number;
      recurrenceMode?: "one_time" | "recurring_lifetime" | "recurring_capped";
      recurrenceCapMonths?: number | null;
      recurrenceCapPayments?: number | null;
      lifetimeCapMinor?: number | null;
      maxRecurringDays?: number | null;
      maxRecurringPayments?: number | null;
      maxCommissionPerCustomerMinor?: number | null;
      laterRateBps?: number | null;
      laterRateAfterDays?: number | null;
      minCustomerRevenueMinor?: number | null;
      maxCommissionPerPartnerMinor?: number | null;
    };
    const ruleErrors = validateCommissionRule({ ...body, scopeType: body.scopeType ?? "program_default" });
    if (ruleErrors.length > 0) return c.json(validationErrorBody(ruleErrors), 400);
    const normalizedScope = (body.scopeType ?? "program_default") === "affiliate" ? "affiliate_override" : (body.scopeType ?? "program_default");
    // A scoped rule must point at something that exists in THIS program.
    if (normalizedScope === "affiliate_override" || normalizedScope === "group") {
      const target = String(body.scopeTargetId ?? "").trim();
      const table = normalizedScope === "group" ? "affiliate_groups" : "affiliates";
      const owned = target
        ? await db.prepare(`SELECT id FROM ${table} WHERE id = ? AND org_id = ? AND program_id = ? LIMIT 1`).bind(target, ctx.orgId, programId).first()
        : null;
      if (!owned) {
        return c.json(
          validationErrorBody([{ field: "scopeTargetId", message: `scopeTargetId must be a ${normalizedScope === "group" ? "partner group" : "partner"} in this program` }]),
          400,
        );
      }
    }
    const countryCodesJson =
      Array.isArray(body.countryCodes) && body.countryCodes.length > 0
        ? JSON.stringify(body.countryCodes.map((cc) => String(cc).trim().toUpperCase()).filter((cc) => /^[A-Z]{2}$/.test(cc)))
        : null;
    // Replacing the program default is done in ONE batch with the insert below, so a failed insert
    // can never leave the program with no default rule at all.
    const replaceDefaultStmt =
      normalizedScope === "program_default" && !countryCodesJson
        ? db
            .prepare("DELETE FROM commission_rules WHERE org_id = ? AND program_id = ? AND scope_type = 'program_default' AND country_codes_json IS NULL")
            .bind(ctx.orgId, programId)
        : null;
    const now = Date.now();
    const id = createId("rul", now);
    const defaultPriority =
      body.priority ??
      (normalizedScope === "affiliate_override"
        ? 300
        : normalizedScope === "sku"
          ? 200
          : normalizedScope === "group"
            ? 150
            : countryCodesJson
              ? 125
              : 100);
    // Days are kept as sent; `null` is "no limit in time" (e.g. 12 payments) even beside a number of months.
    const derivedMaxDays =
      body.maxRecurringDays !== undefined ? body.maxRecurringDays : body.recurrenceCapMonths ? commissionMonthsToDays(body.recurrenceCapMonths) : null;
    const laterRateErrors = validateLaterRate({
      calcType: body.calcType ?? "percentage",
      recurrenceMode: body.recurrenceMode ?? "recurring_lifetime",
      maxRecurringDays: derivedMaxDays,
      laterRateBps: body.laterRateBps ?? null,
      laterRateAfterDays: body.laterRateAfterDays ?? null,
    });
    if (laterRateErrors.length > 0) return c.json(validationErrorBody(laterRateErrors), 400);
    const insertRuleStmt = db
      .prepare(
        `INSERT INTO commission_rules (
           id, org_id, program_id, scope_type, scope_target_id, country_codes_json, priority,
           calc_type, initial_rate_bps, renewal_rate_bps, flat_amount_minor,
           recurrence_mode, max_recurring_days, max_recurring_payments,
           max_commission_per_customer_minor, later_rate_bps, later_rate_after_days,
           min_customer_revenue_minor, max_commission_per_partner_minor, active, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        programId,
        normalizedScope,
        body.scopeTargetId ?? null,
        countryCodesJson,
        defaultPriority,
        body.calcType ?? "percentage",
        body.initialRateBps ?? 2000,
        body.renewalRateBps ?? null,
        body.flatAmountMinor ?? 0,
        body.recurrenceMode ?? "recurring_lifetime",
        derivedMaxDays,
        body.maxRecurringPayments ?? body.recurrenceCapPayments ?? null,
        body.maxCommissionPerCustomerMinor ?? body.lifetimeCapMinor ?? null,
        body.laterRateBps ?? null,
        body.laterRateAfterDays ?? null,
        body.minCustomerRevenueMinor || null,
        body.maxCommissionPerPartnerMinor ?? null,
        now,
      );
    await db.batch(replaceDefaultStmt ? [replaceDefaultStmt, insertRuleStmt] : [insertRuleStmt]);
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "commission_rule.created", "commission_rule", id, body);
    return c.json({ data: await db.prepare("SELECT * FROM commission_rules WHERE id = ?").bind(id).first() }, 201);
  });

  app.patch("/v1/programs/:id/commission-rules/:ruleId", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const ruleId = c.req.param("ruleId");
    const existing = await db
      .prepare("SELECT * FROM commission_rules WHERE id = ? AND program_id = ? AND org_id = ?")
      .bind(ruleId, programId, ctx.orgId)
      .first<{
        id: string;
        country_codes_json?: string | null;
        calc_type: string;
        initial_rate_bps: number;
        renewal_rate_bps: number | null;
        flat_amount_minor: number;
        recurrence_mode: string;
        max_recurring_days: number | null;
        max_recurring_payments: number | null;
        max_commission_per_customer_minor: number | null;
        later_rate_bps: number | null;
        later_rate_after_days: number | null;
        min_customer_revenue_minor: number | null;
        max_commission_per_partner_minor: number | null;
        priority: number;
        active: number;
      }>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Commission rule not found" } }, 404);
    const body = (await c.req.json()) as {
      countryCodes?: string[] | null;
      calcType?: "percentage" | "flat" | "hybrid";
      initialRateBps?: number;
      renewalRateBps?: number | null;
      flatAmountMinor?: number;
      recurrenceMode?: "one_time" | "recurring_lifetime" | "recurring_capped";
      recurrenceCapMonths?: number | null;
      maxRecurringDays?: number | null;
      maxRecurringPayments?: number | null;
      maxCommissionPerCustomerMinor?: number | null;
      laterRateBps?: number | null;
      laterRateAfterDays?: number | null;
      minCustomerRevenueMinor?: number | null;
      maxCommissionPerPartnerMinor?: number | null;
      priority?: number;
      active?: boolean;
    };
    const rulePatchErrors = validateCommissionRule(body);
    if (rulePatchErrors.length > 0) return c.json(validationErrorBody(rulePatchErrors), 400);
    if (body.maxRecurringDays === undefined && body.recurrenceCapMonths) body.maxRecurringDays = commissionMonthsToDays(body.recurrenceCapMonths);
    const next = {
      calcType: body.calcType ?? existing.calc_type,
      recurrenceMode: body.recurrenceMode ?? existing.recurrence_mode,
      maxRecurringDays: body.maxRecurringDays !== undefined ? body.maxRecurringDays : existing.max_recurring_days,
      laterRateBps: body.laterRateBps !== undefined ? body.laterRateBps : existing.later_rate_bps,
      laterRateAfterDays: body.laterRateAfterDays !== undefined ? body.laterRateAfterDays : existing.later_rate_after_days,
    };
    const laterRateErrors = validateLaterRate(next);
    if (laterRateErrors.length > 0) return c.json(validationErrorBody(laterRateErrors), 400);
    const nextCountryCodesJson =
      body.countryCodes !== undefined
        ? Array.isArray(body.countryCodes) && body.countryCodes.length > 0
          ? JSON.stringify(body.countryCodes.map((cc) => String(cc).trim().toUpperCase()).filter((cc) => /^[A-Z]{2}$/.test(cc)))
          : null
        : (existing.country_codes_json ?? null);
    await db
      .prepare(
        `UPDATE commission_rules SET
           country_codes_json = ?, calc_type = ?, initial_rate_bps = ?, renewal_rate_bps = ?, flat_amount_minor = ?,
           recurrence_mode = ?, max_recurring_days = ?, max_recurring_payments = ?,
           max_commission_per_customer_minor = ?, later_rate_bps = ?, later_rate_after_days = ?,
           min_customer_revenue_minor = ?, max_commission_per_partner_minor = ?, priority = ?, active = ?
         WHERE id = ? AND program_id = ? AND org_id = ?`,
      )
      .bind(
        nextCountryCodesJson,
        body.calcType ?? existing.calc_type,
        body.initialRateBps ?? existing.initial_rate_bps,
        body.renewalRateBps !== undefined ? body.renewalRateBps : existing.renewal_rate_bps,
        body.flatAmountMinor ?? existing.flat_amount_minor,
        body.recurrenceMode ?? existing.recurrence_mode,
        body.maxRecurringDays !== undefined ? body.maxRecurringDays : existing.max_recurring_days,
        body.maxRecurringPayments !== undefined ? body.maxRecurringPayments : existing.max_recurring_payments,
        body.maxCommissionPerCustomerMinor !== undefined ? body.maxCommissionPerCustomerMinor : existing.max_commission_per_customer_minor,
        next.laterRateBps,
        next.laterRateAfterDays,
        body.minCustomerRevenueMinor !== undefined ? body.minCustomerRevenueMinor || null : existing.min_customer_revenue_minor,
        body.maxCommissionPerPartnerMinor !== undefined ? body.maxCommissionPerPartnerMinor : existing.max_commission_per_partner_minor,
        body.priority ?? existing.priority,
        body.active === undefined ? existing.active : body.active ? 1 : 0,
        ruleId,
        programId,
        ctx.orgId,
      )
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "commission_rule.updated", "commission_rule", ruleId, { ...body, before: valuesBefore(body, existing) });
    return c.json({ data: await db.prepare("SELECT * FROM commission_rules WHERE id = ?").bind(ruleId).first() });
  });

  app.delete("/v1/programs/:id/commission-rules/:ruleId", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const ruleId = c.req.param("ruleId");
    const removed = await db
      .prepare("DELETE FROM commission_rules WHERE id = ? AND program_id = ? AND org_id = ? RETURNING *")
      .bind(ruleId, c.req.param("id"), ctx.orgId)
      .first<Record<string, unknown>>();
    // What partners earn changed: keep who removed the rule and what it said.
    if (removed) {
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "commission_rule.deleted", "commission_rule", ruleId, { before: removed });
    }
    return c.json({ deleted: true });
  });

  app.get("/v1/programs/:id/groups", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = await db
      .prepare("SELECT * FROM affiliate_groups WHERE org_id = ? AND program_id = ? ORDER BY is_default DESC, created_at ASC")
      .bind(ctx.orgId, c.req.param("id"))
      .all();
    return c.json({ data: rows.results });
  });

  app.post("/v1/programs/:id/groups", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const vipGate = await ports.quota.check(ctx, "vip_auto_tiers");
    if (!vipGate.allowed) {
      return c.json(
        { error: { code: "plan_upgrade_required", message: vipGate.reason ?? "VIP tiers need the Growth plan or higher", upgradeTier: vipGate.upgradeTier } },
        403,
      );
    }
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const body = (await c.req.json()) as {
      name: string;
      autoUpgradeMinConversions?: number | null;
      autoUpgradeMinRevenueMinor?: number | null;
      rateBps?: number;
      holdWindowDays?: number | null;
    };
    if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80) {
      return c.json(validationErrorBody([{ field: "name", message: "Give the group a name (up to 80 characters)." }]), 400);
    }
    const holdErr = groupHoldDaysError(body.holdWindowDays);
    if (holdErr) return c.json(validationErrorBody([{ field: "holdWindowDays", message: holdErr }]), 400);
    // A commission rate is a share of the sale: 0–100% (0–10,000 basis points), whole numbers only.
    if (body.rateBps !== undefined && body.rateBps !== null && (!Number.isInteger(body.rateBps) || body.rateBps < 0 || body.rateBps > 10_000)) {
      return c.json(validationErrorBody([{ field: "rateBps", message: "rateBps must be an integer between 0 and 10000 basis points" }]), 400);
    }
    // Creating a group only needs partner-management rights, but a rate on it becomes a commission
    // rule, so it needs the same permission as editing commission rules.
    if (body.rateBps !== undefined && body.rateBps !== null) {
      const groupActor = getAuthenticatedActor?.(c.req.raw);
      if (groupActor && !hasActorPermission(groupActor, "programs:write")) {
        return c.json(
          { error: { code: "forbidden_insufficient_role", message: "Setting a commission rate on a group requires programs:write" } },
          403,
        );
      }
    }
    const now = Date.now();
    const id = createId("grp", now);
    await db
      .prepare(
        `INSERT INTO affiliate_groups (id, org_id, program_id, name, is_default, auto_upgrade_min_conversions, auto_upgrade_min_revenue_minor, hold_window_days, created_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        programId,
        body.name.trim(),
        body.autoUpgradeMinConversions ?? null,
        body.autoUpgradeMinRevenueMinor ?? null,
        body.holdWindowDays ?? null,
        now,
      )
      .run();

    // Optionally create a matching group commission rule immediately!
    if (body.rateBps) {
      await db
        .prepare(
          `INSERT INTO commission_rules (id, org_id, program_id, scope_type, scope_target_id, priority, calc_type, initial_rate_bps, recurrence_mode, active, created_at)
           VALUES (?, ?, ?, 'group', ?, 150, 'percentage', ?, 'recurring_lifetime', 1, ?)`,
        )
        .bind(createId("rul", now), ctx.orgId, programId, id, body.rateBps, now)
        .run();
    }

    return c.json({ data: await db.prepare("SELECT * FROM affiliate_groups WHERE id = ?").bind(id).first() }, 201);
  });

  // Rename a group or set its own hold window (null = use the program's hold window).
  app.patch("/v1/programs/:id/groups/:groupId", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const groupId = c.req.param("groupId");
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const grp = await db
      .prepare(
        `SELECT id, name, hold_window_days, one_time_purchase_policy, first_purchase_window_days, refund_clawback_policy, refund_clawback_days
         FROM affiliate_groups WHERE id = ? AND program_id = ? AND org_id = ?`,
      )
      .bind(groupId, programId, ctx.orgId)
      .first<{
        id: string;
        name: string;
        hold_window_days: number | null;
        one_time_purchase_policy: string | null;
        first_purchase_window_days: number | null;
        refund_clawback_policy: string | null;
        refund_clawback_days: number | null;
      }>();
    if (!grp) return c.json({ error: { code: "not_found", message: "Group not found" } }, 404);
    const body = (await c.req.json().catch(() => null)) as {
      name?: unknown;
      holdWindowDays?: unknown;
      oneTimePurchasePolicy?: unknown;
      firstPurchaseWindowDays?: unknown;
      refundClawbackPolicy?: unknown;
      refundClawbackDays?: unknown;
    } | null;
    if (!body || typeof body !== "object") {
      return c.json(validationErrorBody([{ field: "body", message: "Send a JSON object with name and/or holdWindowDays." }]), 400);
    }
    const GROUP_FIELDS = ["name", "holdWindowDays", "oneTimePurchasePolicy", "firstPurchaseWindowDays", "refundClawbackPolicy", "refundClawbackDays"];
    const unknownField = Object.keys(body).find((k) => !GROUP_FIELDS.includes(k));
    if (unknownField) return c.json(validationErrorBody([{ field: unknownField, message: "Unknown field." }]), 400);
    // Tier overrides of the program's commission policies; null = use the program's setting.
    const policyErrors: Array<{ field: string; message: string }> = [];
    const isNullableEnum = (v: unknown, allowed: string[]) => v === undefined || v === null || (typeof v === "string" && allowed.includes(v));
    const isNullableInt = (v: unknown, min: number, max: number) =>
      v === undefined || v === null || (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max);
    if (!isNullableEnum(body.oneTimePurchasePolicy, ["as_payment", "first_purchase_only", "exclude"])) {
      policyErrors.push({ field: "oneTimePurchasePolicy", message: "oneTimePurchasePolicy must be as_payment, first_purchase_only, exclude or null (the program's setting)." });
    }
    if (!isNullableInt(body.firstPurchaseWindowDays, 0, 3650)) {
      policyErrors.push({ field: "firstPurchaseWindowDays", message: "firstPurchaseWindowDays must be 0 (no limit) to 3650 days, or null (the program's setting)." });
    }
    if (!isNullableEnum(body.refundClawbackPolicy, ["always", "until_paid", "within_days"])) {
      policyErrors.push({ field: "refundClawbackPolicy", message: "refundClawbackPolicy must be always, until_paid, within_days or null (the program's setting)." });
    }
    if (!isNullableInt(body.refundClawbackDays, 1, 3650)) {
      policyErrors.push({ field: "refundClawbackDays", message: "refundClawbackDays must be 1 to 3650 days, or null." });
    }
    const nextOneTime = body.oneTimePurchasePolicy !== undefined ? ((body.oneTimePurchasePolicy as string | null) ?? null) : grp.one_time_purchase_policy;
    const nextWindow = body.firstPurchaseWindowDays !== undefined ? ((body.firstPurchaseWindowDays as number | null) ?? null) : grp.first_purchase_window_days;
    const nextRefund = body.refundClawbackPolicy !== undefined ? ((body.refundClawbackPolicy as string | null) ?? null) : grp.refund_clawback_policy;
    const nextRefundDays =
      nextRefund === "within_days"
        ? body.refundClawbackDays !== undefined
          ? ((body.refundClawbackDays as number | null) ?? null)
          : grp.refund_clawback_days
        : null;
    if (policyErrors.length === 0 && nextRefund === "within_days" && nextRefundDays == null) {
      policyErrors.push({ field: "refundClawbackDays", message: "refundClawbackDays is required with refundClawbackPolicy \"within_days\"." });
    }
    if (policyErrors.length) return c.json(validationErrorBody(policyErrors), 400);
    let name = grp.name;
    if (body.name !== undefined) {
      if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80) {
        return c.json(validationErrorBody([{ field: "name", message: "Give the group a name (up to 80 characters)." }]), 400);
      }
      name = body.name.trim();
    }
    let hold = grp.hold_window_days;
    if (body.holdWindowDays !== undefined) {
      const holdErr = groupHoldDaysError(body.holdWindowDays);
      if (holdErr) return c.json(validationErrorBody([{ field: "holdWindowDays", message: holdErr }]), 400);
      hold = body.holdWindowDays as number | null;
    }
    await db
      .prepare(
        `UPDATE affiliate_groups SET name = ?, hold_window_days = ?, one_time_purchase_policy = ?, first_purchase_window_days = ?,
           refund_clawback_policy = ?, refund_clawback_days = ?
         WHERE id = ? AND org_id = ?`,
      )
      .bind(name, hold, nextOneTime, nextWindow, nextRefund, nextRefundDays, groupId, ctx.orgId)
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "group.updated", "affiliate_group", groupId, {
      before: {
        name: grp.name,
        holdWindowDays: grp.hold_window_days,
        oneTimePurchasePolicy: grp.one_time_purchase_policy,
        firstPurchaseWindowDays: grp.first_purchase_window_days,
        refundClawbackPolicy: grp.refund_clawback_policy,
        refundClawbackDays: grp.refund_clawback_days,
      },
      after: {
        name,
        holdWindowDays: hold,
        oneTimePurchasePolicy: nextOneTime,
        firstPurchaseWindowDays: nextWindow,
        refundClawbackPolicy: nextRefund,
        refundClawbackDays: nextRefundDays,
      },
    });
    return c.json({ data: await db.prepare("SELECT * FROM affiliate_groups WHERE id = ?").bind(groupId).first() });
  });

  app.delete("/v1/programs/:id/groups/:groupId", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const groupId = c.req.param("groupId");
    const grp = await db
      .prepare("SELECT id, is_default FROM affiliate_groups WHERE id = ? AND program_id = ? AND org_id = ?")
      .bind(groupId, programId, ctx.orgId)
      .first<{ id: string; is_default: number }>();
    if (!grp) return c.json({ error: { code: "not_found", message: "Group not found" } }, 404);
    if (grp.is_default === 1) {
      return c.json({ error: { code: "cannot_delete_default_group", message: "Cannot delete the default partner tier" } }, 400);
    }
    const defGrp = await db
      .prepare("SELECT id FROM affiliate_groups WHERE program_id = ? AND org_id = ? AND is_default = 1 LIMIT 1")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    await db.batch([
      db
        .prepare("UPDATE affiliates SET group_id = ? WHERE group_id = ? AND +org_id = ?")
        .bind(defGrp?.id ?? null, groupId, ctx.orgId),
      db
        .prepare("DELETE FROM commission_rules WHERE scope_type = 'group' AND scope_target_id = ? AND org_id = ?")
        .bind(groupId, ctx.orgId),
      db
        .prepare("DELETE FROM affiliate_groups WHERE id = ? AND org_id = ?")
        .bind(groupId, ctx.orgId),
    ]);
    return c.json({ deleted: true });
  });

  app.get("/v1/programs/:id/bonuses", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = await db
      .prepare("SELECT * FROM milestone_bonuses WHERE org_id = ? AND program_id = ? ORDER BY created_at DESC")
      .bind(ctx.orgId, c.req.param("id"))
      .all();
    return c.json({ data: rows.results });
  });

  app.post("/v1/programs/:id/bonuses", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const bonusGate = await ports.quota.check(ctx, "vip_auto_tiers");
    if (!bonusGate.allowed) {
      return c.json(
        { error: { code: "plan_upgrade_required", message: bonusGate.reason ?? "Milestone bonuses need the Growth plan or higher", upgradeTier: bonusGate.upgradeTier } },
        403,
      );
    }
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as {
      name: string;
      metric: "conversions_count" | "revenue_minor";
      thresholdValue: number;
      windowType?: "first_n_days" | "calendar_month" | "lifetime";
      windowDays?: number | null;
      bonusAmountMinor: number;
    };
    const bonusErrors: Array<{ field: string; message: string }> = [];
    if (typeof body?.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
      bonusErrors.push({ field: "name", message: "Give the bonus a name (up to 120 characters)." });
    }
    if (body?.metric !== "conversions_count" && body?.metric !== "revenue_minor") {
      bonusErrors.push({ field: "metric", message: "metric must be conversions_count or revenue_minor." });
    }
    if (!Number.isSafeInteger(body?.thresholdValue) || body.thresholdValue <= 0) {
      bonusErrors.push({ field: "thresholdValue", message: "thresholdValue must be a positive whole number." });
    }
    if (body?.windowType != null && !["first_n_days", "calendar_month", "lifetime"].includes(body.windowType)) {
      bonusErrors.push({ field: "windowType", message: "windowType must be first_n_days, calendar_month or lifetime." });
    }
    if (body?.windowDays != null && (!Number.isInteger(body.windowDays) || body.windowDays < 1 || body.windowDays > 3650)) {
      bonusErrors.push({ field: "windowDays", message: "windowDays must be a whole number of days between 1 and 3650." });
    }
    if (!Number.isInteger(body?.bonusAmountMinor) || body.bonusAmountMinor < 1 || body.bonusAmountMinor > 100_000_000) {
      bonusErrors.push({ field: "bonusAmountMinor", message: "bonusAmountMinor must be a whole number of minor units between 1 and 100000000." });
    }
    if (bonusErrors.length > 0) return c.json(validationErrorBody(bonusErrors), 400);
    // Saved and read back in one statement: a failed second read would answer an error for a bonus that exists,
    // and sending the request again would pay it twice.
    const saved = await db
      .prepare(
        `INSERT INTO milestone_bonuses (id, org_id, program_id, name, metric, threshold_value, window_type, window_days, bonus_amount_minor, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?) RETURNING *`,
      )
      .bind(
        createId("bns"),
        ctx.orgId,
        c.req.param("id"),
        body.name.trim(),
        body.metric,
        body.thresholdValue,
        body.windowType ?? "lifetime",
        body.windowDays ?? null,
        body.bonusAmountMinor,
        Date.now(),
      )
      .first();
    return c.json({ data: saved }, 201);
  });

  app.delete("/v1/programs/:id/bonuses/:bonusId", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    await db
      .prepare("DELETE FROM milestone_bonuses WHERE id = ? AND program_id = ? AND org_id = ?")
      .bind(c.req.param("bonusId"), c.req.param("id"), ctx.orgId)
      .run();
    return c.json({ deleted: true });
  });

  // Declarative Automation Triggers
  const sanitizeTriggerRow = (row: Record<string, unknown> | null | undefined) => {
    if (!row) return row;
    if (typeof row.action_config_json !== "string") return row;
    try {
      const cfg = JSON.parse(row.action_config_json) as Record<string, unknown>;
      const hasSecret = Boolean(cfg.signingSecretEnc || cfg.signingSecret);
      delete cfg.signingSecret;
      delete cfg.signingSecretEnc;
      if (hasSecret) cfg.hasSigningSecret = true;
      // A Slack incoming-webhook URL is itself the credential: never return it.
      if (row.action_type === "slack_notify") {
        const hadUrl = Boolean(cfg.webhookUrlEnc || cfg.webhookUrl || cfg.url);
        delete cfg.webhookUrlEnc;
        delete cfg.webhookUrl;
        delete cfg.url;
        if (hadUrl) cfg.hasWebhookUrl = true;
      }
      return { ...row, action_config_json: JSON.stringify(cfg) };
    } catch {
      return row;
    }
  };

  app.get("/v1/triggers", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.query("programId");
    const rows = await db
      .prepare("SELECT * FROM automation_triggers WHERE org_id = ? AND (? IS NULL OR program_id = ?) ORDER BY created_at DESC")
      .bind(ctx.orgId, programId ?? null, programId ?? null)
      .all<Record<string, unknown>>();
    // After a downgrade the newest automations wait: say so, instead of listing them as if they ran.
    const runnable = rows.results.length > 0 ? await service.runnableTriggerIds(db, ctx) : null;
    return c.json({
      data: rows.results.map((r) => ({ ...sanitizeTriggerRow(r), runnable: Number(r.active) === 1 && (!runnable || runnable.has(String(r.id))) })),
    });
  });

  app.post("/v1/triggers", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const activeTrigRow = await db
      .prepare("SELECT COUNT(*) as cnt FROM automation_triggers WHERE org_id = ? AND active = 1")
      .bind(ctx.orgId)
      .first<{ cnt: number }>();
    const trigGate = await ports.quota.check(ctx, "create_automation_trigger", activeTrigRow?.cnt ?? 0);
    if (!trigGate.allowed) {
      return c.json(
        { error: { code: "plan_upgrade_required", message: trigGate.reason ?? "Automation trigger quota reached for current plan", upgradeTier: trigGate.upgradeTier } },
        403,
      );
    }
    const body = (await c.req.json()) as {
      programId: string;
      name: string;
      eventType: string;
      filterExpression?: Record<string, unknown>;
      actionType: "send_email" | "provision_coupon" | "fire_webhook" | "move_group" | "slack_notify";
      actionConfig: Record<string, unknown>;
    };
    fillProgramFromKey(ctx, body);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id, primary_landing_url FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string; primary_landing_url: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const VALID_TRIGGER_ACTIONS = ["send_email", "provision_coupon", "fire_webhook", "move_group", "slack_notify"];
    if (!VALID_TRIGGER_ACTIONS.includes(body.actionType)) {
      return c.json(validationErrorBody([{ field: "actionType", message: `actionType must be one of: ${VALID_TRIGGER_ACTIONS.join(", ")}` }]), 400);
    }
    if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 120) {
      return c.json(validationErrorBody([{ field: "name", message: "name is required (1–120 characters)" }]), 400);
    }
    // Sending data to an external URL is integration plumbing, governed like outbound webhooks.
    if (body.actionType === "fire_webhook" || body.actionType === "slack_notify") {
      const trgActor = getAuthenticatedActor?.(c.req.raw);
      if (trgActor?.actorType === "api_key" && trgActor.envMode === "test") return c.json(TEST_KEY_OUTBOUND_ERROR, 403);
      if (trgActor && !hasActorPermission(trgActor, "developers:write")) {
        return c.json(
          { error: { code: "forbidden_insufficient_role", message: "Webhook and Slack automations require developers:write" } },
          403,
        );
      }
    }
    const actionCfg = { ...(body.actionConfig ?? {}) };
    if (body.actionType === "send_email") {
      // Automation email goes out on the platform's sending domain, so it must not become an open
      // relay: the recipient is the partner the event is about (leave "to" empty), a member of the
      // workspace team, or an address on one of the workspace's verified sending domains. The sender
      // name is always the program's own. Headers are kept to plain single-line text.
      const rawTo = typeof actionCfg.to === "string" ? actionCfg.to.trim().toLowerCase() : "";
      if (rawTo) {
        if (!(await service.isAllowedTriggerRecipient(db, ctx.orgId, rawTo))) {
          return c.json(
            validationErrorBody([
              {
                field: "actionConfig.to",
                message:
                  'Automation emails can only go to the partner (leave "to" empty), a member of your team, or an address on one of your verified sending domains.',
              },
            ]),
            400,
          );
        }
        actionCfg.to = rawTo;
      } else {
        delete actionCfg.to;
      }
      delete actionCfg.fromName;
      if (actionCfg.subject !== undefined) actionCfg.subject = String(actionCfg.subject).replace(/[\r\n\u0000]+/g, " ").slice(0, 150);
      if (actionCfg.body !== undefined) actionCfg.body = String(actionCfg.body).slice(0, 5000);
    }
    if (body.actionType === "fire_webhook" || body.actionType === "slack_notify") {
      const targetUrl = String(actionCfg.url ?? actionCfg.webhookUrl ?? "").trim();
      if (targetUrl) {
        const safeCheck = isSafeOutboundWebhookUrl(targetUrl, {
          allowLocalhost: isLoopbackHostname(new URL(c.req.url).hostname),
        });
        if (!safeCheck.ok) {
          return c.json({ error: { code: "unsafe_webhook_url", message: safeCheck.reason } }, 400);
        }
      }
      if (body.actionType === "fire_webhook" && typeof actionCfg.signingSecret !== "string") {
        actionCfg.signingSecret = `of_trgsec_${createId("key").slice(4)}`;
      }
      if (typeof actionCfg.signingSecret === "string" && actionCfg.signingSecret.trim()) {
        actionCfg.signingSecretEnc = await encryptField(actionCfg.signingSecret.trim(), secretRes.secret, {
          orgId: ctx.orgId,
          purpose: "automation_triggers.action_config_json.signingSecret",
        });
        delete actionCfg.signingSecret;
      }
      // Encrypt Slack webhook URLs at rest (the executor already reads `webhookUrlEnc`).
      if (body.actionType === "slack_notify") {
        const slackUrl = String(actionCfg.webhookUrl ?? actionCfg.url ?? "").trim();
        if (slackUrl) {
          actionCfg.webhookUrlEnc = await encryptField(slackUrl, secretRes.secret, {
            orgId: ctx.orgId,
            purpose: "automation_triggers.action_config_json.webhookUrl",
          });
          delete actionCfg.webhookUrl;
          delete actionCfg.url;
        }
      }
    }
    const id = createId("trg");
    await db
      .prepare(
        `INSERT INTO automation_triggers (id, org_id, program_id, name, event_type, filter_expression_json, action_type, action_config_json, active, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        body.programId,
        body.name.trim(),
        body.eventType,
        JSON.stringify(body.filterExpression ?? {}),
        body.actionType,
        JSON.stringify(actionCfg),
        Date.now(),
      )
      .run();
    // Requests sent together all counted before any was saved: check this one's own place in line.
    const ahead = await db
      .prepare("SELECT COUNT(*) as cnt FROM automation_triggers WHERE org_id = ? AND active = 1 AND rowid < (SELECT rowid FROM automation_triggers WHERE id = ?)")
      .bind(ctx.orgId, id)
      .first<{ cnt: number }>();
    const placed = await ports.quota.check(ctx, "create_automation_trigger", ahead?.cnt ?? 0);
    if (!placed.allowed) {
      await db.prepare("DELETE FROM automation_triggers WHERE id = ? AND org_id = ?").bind(id, ctx.orgId).run();
      return c.json(
        { error: { code: "plan_upgrade_required", message: placed.reason ?? "Automation trigger quota reached for current plan", upgradeTier: placed.upgradeTier } },
        403,
      );
    }
    const createdRow = await db.prepare("SELECT * FROM automation_triggers WHERE id = ?").bind(id).first<Record<string, unknown>>();
    return c.json({ data: sanitizeTriggerRow(createdRow) }, 201);
  });

  app.delete("/v1/triggers/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    await db.prepare("DELETE FROM automation_triggers WHERE id = ? AND org_id = ?").bind(c.req.param("id"), ctx.orgId).run();
    return c.json({ deleted: true });
  });

  // Partner Broadcast Announcements
  app.get("/v1/announcements", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    if (ctx.restrictedProgramId && c.req.query("programId") && c.req.query("programId") !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? c.req.query("programId");
    const rows = await db
      .prepare(
        "SELECT * FROM partner_announcements WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) ORDER BY published_at DESC LIMIT 200",
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
      .all();
    return c.json({ data: rows.results });
  });

  app.post("/v1/announcements", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as {
      programId: string;
      title: string;
      bodyMarkdown: string;
      sendEmailCopy?: boolean;
      targetGroupIds?: string[];
    };
    fillProgramFromKey(ctx, body);
    {
      const annErrors: Array<{ field: string; message: string }> = [];
      if (typeof body.programId !== "string" || !body.programId.trim()) annErrors.push({ field: "programId", message: "programId is required" });
      if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200) {
        annErrors.push({ field: "title", message: "Enter a title of 1–200 characters." });
      }
      if (typeof body.bodyMarkdown !== "string" || !body.bodyMarkdown.trim() || body.bodyMarkdown.length > 20_000) {
        annErrors.push({ field: "bodyMarkdown", message: "Enter a message of 1–20000 characters." });
      }
      if (body.targetGroupIds != null && (!Array.isArray(body.targetGroupIds) || body.targetGroupIds.some((g) => typeof g !== "string"))) {
        annErrors.push({ field: "targetGroupIds", message: "targetGroupIds must be a list of group ids" });
      }
      if (annErrors.length > 0) return c.json(validationErrorBody(annErrors), 400);
    }
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id, name FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string; name: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    for (const gid of body.targetGroupIds ?? []) {
      const grp = await db
        .prepare("SELECT id FROM affiliate_groups WHERE id = ? AND org_id = ? AND program_id = ?")
        .bind(gid, ctx.orgId, body.programId)
        .first();
      if (!grp) return c.json(validationErrorBody([{ field: "targetGroupIds", message: `Group ${gid} is not in this program` }]), 400);
    }
    const targetIds = body.targetGroupIds ?? [];
    // Everything is read before the announcement is saved: an error after that would invite the caller to send it
    // again, and every partner would get the email twice.
    const emailCopy = body.sendEmailCopy
      ? {
          partners: (
            await db
              // Only partners of the same environment: a test-mode announcement never emails live partners.
              .prepare(
                "SELECT email, group_id, email_verified_at, preferred_locale FROM affiliates WHERE org_id = ? AND program_id = ? AND status = 'active' AND env_mode = ?",
              )
              .bind(ctx.orgId, body.programId, ctx.envMode)
              .all<{ email: string; group_id: string | null; email_verified_at: number | null; preferred_locale: string | null }>()
          ).results.filter((p) => targetIds.length === 0 || (p.group_id != null && targetIds.includes(p.group_id))),
          brand: await loadPartnerEmailBrand(db, service, { orgId: ctx.orgId, programId: progOwned.id, origin: new URL(c.req.url).origin }),
        }
      : null;
    const now = Date.now();
    const id = createId("ann", now);
    const saved = await db
      .prepare(
        `INSERT INTO partner_announcements (id, org_id, program_id, target_group_ids_json, title, body_markdown, send_email_copy, published_at, created_by_user_id, env_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .bind(
        id,
        ctx.orgId,
        body.programId,
        JSON.stringify(body.targetGroupIds ?? []),
        body.title.trim(),
        body.bodyMarkdown,
        body.sendEmailCopy ? 1 : 0,
        now,
        ctx.actorId ?? "admin",
        ctx.envMode,
      )
      .first();

    let emailedCount = 0;
    let emailsNotSent = 0;
    let emailErrorCode: string | null = null;
    const count = (sent: { delivered: boolean; suppressed?: boolean; errorCode?: string }) => {
      if (sent.delivered) emailedCount++;
      else if (!sent.suppressed) {
        emailsNotSent++;
        emailErrorCode ??= sent.errorCode ?? null;
      }
    };
    if (emailCopy) {
      const { brand } = emailCopy;
      for (const p of emailCopy.partners) {
        const mail = renderPartnerAnnouncementEmail(
          { ...brand, locale: p.preferred_locale ?? brand.locale },
          // Nobody has shown that an unproven address belongs to the partner (added by hand, imported): it gets a
          // notice with our own words only, so an announcement can't be used to write to strangers.
          { announcement: p.email_verified_at ? { title: body.title, body: body.bodyMarkdown } : null },
        );
        count(
          await service.dispatchAndLogEmail(db, {
            orgId: ctx.orgId,
            programId: progOwned.id,
            template: "partner.announcement",
            to: p.email,
            fromName: partnerSenderName(progOwned.name),
            ...mail,
            // One partner whose email fails must not keep the others from getting theirs.
          }).catch((err) => {
            console.error(JSON.stringify({ message: "announcement_email_failed", announcementId: id, error: err instanceof Error ? err.message : String(err) }));
            return { delivered: false, errorCode: "unknown" };
          }),
        );
      }
    }

    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "announcement.published", "announcement", id, {
      title: body.title.trim().slice(0, 200),
      emailedCount,
      targetGroupIds: targetIds,
    }).catch((err) => console.error(JSON.stringify({ message: "audit_log_failed", action: "announcement.published", error: err instanceof Error ? err.message : String(err) })));
    return c.json({ data: saved, emailedCount, ...(emailsNotSent ? { emailsNotSent, emailErrorCode } : {}) }, 201);
  });

  app.delete("/v1/announcements/:id", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const annId = c.req.param("id");
    const annRow = await db
      .prepare("SELECT program_id, title FROM partner_announcements WHERE id = ? AND org_id = ?")
      .bind(annId, ctx.orgId)
      .first<{ program_id: string; title: string }>();
    if (!annRow) return c.json({ error: { code: "not_found", message: "Announcement not found" } }, 404);
    if (ctx.restrictedProgramId && annRow.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    await db.prepare("DELETE FROM partner_announcements WHERE id = ? AND org_id = ?").bind(annId, ctx.orgId).run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "announcement.deleted", "announcement", annId, {
      title: annRow.title,
    });
    return c.json({ deleted: true });
  });

  // Transactional Email Inspector, Webhooks Inspector, Connectors, Links, Customers, Commissions, Batches, Audit Logs
  app.get("/v1/emails", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const pg = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pg) return c.json(validationErrorBody([{ field: pg.field, message: pg.error }]), 400);
    // Someone limited to one program sees only what is known to be about it. Everyone else also gets the rows that
    // name no program: the workspace's own emails, and those sent before the program was kept.
    const only = ctx.restrictedProgramId ?? null;
    const programId = only ?? c.req.query("programId")?.trim() ?? "";
    const page = keysetClause(pg);
    const rows = await (only
      ? db
          .prepare(
            `SELECT id, program_id, template, to_email, from_name, subject, status, created_at FROM email_deliveries WHERE org_id = ? AND program_id = ?${page.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          )
          .bind(ctx.orgId, only, ...page.binds, pg.limit + 1)
      : db
          .prepare(
            `SELECT id, program_id, template, to_email, from_name, subject, status, created_at FROM email_deliveries WHERE org_id = ? AND (? = '' OR +program_id IS NULL OR +program_id = ?)${page.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          )
          .bind(ctx.orgId, programId, programId, ...page.binds, pg.limit + 1)
    ).all();
    return c.json(buildPage(rows.results as Array<{ created_at: number; id: string }>, pg.limit));
  });

  app.get("/v1/webhooks", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? c.req.query("programId") ?? null;
    const rows = await db
      .prepare(
        "SELECT id, program_id, env_mode, url, signature_format, subscribed_events_json, status, consecutive_failures, created_at FROM webhook_endpoints WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) ORDER BY created_at DESC",
      )
      .bind(ctx.orgId, ctx.envMode, programId, programId)
      .all();
    return c.json({ data: rows.results });
  });

  app.delete("/v1/webhooks/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    await db
      .prepare("DELETE FROM webhook_endpoints WHERE id = ? AND org_id = ? AND env_mode = ?")
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode)
      .run();
    return c.json({ deleted: true });
  });

  // Turn an endpoint that was paused after repeated failures back on once the receiver is fixed.
  // The failure count starts over; a failing receiver is paused again after the same number of tries.
  app.post("/v1/webhooks/:id/resume", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const endpointId = c.req.param("id");
    const ep = await db
      .prepare("SELECT id, program_id, status, suspended_at FROM webhook_endpoints WHERE id = ? AND org_id = ? AND env_mode = ?")
      .bind(endpointId, ctx.orgId, ctx.envMode)
      .first<{ id: string; program_id: string | null; status: string; suspended_at?: number | null }>();
    if (!ep) return c.json({ error: { code: "not_found", message: "Webhook endpoint not found" } }, 404);
    if (ctx.restrictedProgramId && ep.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    // Paused for the owner's access review (added before the address was confirmed): only the review
    // turns it back on, with a new signing secret.
    if (ep.suspended_at) {
      return c.json(
        {
          error: {
            code: "access_review_required",
            message: "This webhook was added before the account's email was confirmed. The workspace owner can keep it from the review banner in the dashboard.",
          },
        },
        409,
      );
    }
    await db
      .prepare("UPDATE webhook_endpoints SET status = 'active', consecutive_failures = 0 WHERE id = ? AND org_id = ?")
      .bind(endpointId, ctx.orgId)
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "webhook.resumed", "webhook_endpoint", endpointId, {
      previousStatus: ep.status,
    });
    return c.json({ id: endpointId, status: "active", previousStatus: ep.status });
  });

  // What API keys and OAuth tokens did in this environment (newest first, 30-day retention).
  // An API key sees only its own requests; signed-in team members see every credential.
  app.get("/v1/request-logs", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const pg = parsePageRequest((k) => c.req.query(k), { defaultLimit: 50, maxLimit: 200 });
    if ("error" in pg) return c.json(validationErrorBody([{ field: pg.field, message: pg.error }]), 400);
    const statusClass = c.req.query("status");
    if (statusClass && !/^[2-5]xx$/.test(statusClass)) {
      return c.json(validationErrorBody([{ field: "status", message: "Use 2xx, 3xx, 4xx or 5xx." }]), 400);
    }
    const credential = ctx.actorType === "api_key" ? (ctx.actorId ?? "") : (c.req.query("credentialId") ?? null);
    const minStatus = statusClass ? Number(statusClass[0]) * 100 : null;
    const rows = await db
      .prepare(
        `SELECT id, credential_kind, actor_id, method, path, status, duration_ms, user_agent, created_at
         FROM api_request_logs
         WHERE org_id = ? AND env_mode = ?
           AND (? IS NULL OR actor_id = ?)
           AND (? IS NULL OR (status >= ? AND status < ? + 100))
           ${keysetClause(pg).sql}
         ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, credential, credential, minStatus, minStatus, minStatus, ...keysetClause(pg).binds, pg.limit + 1)
      .all();
    return c.json(buildPage(rows.results as Array<{ created_at: number; id: string }>, pg.limit));
  });

  app.get("/v1/webhooks/deliveries", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? c.req.query("programId") ?? null;
    const pg = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pg) return c.json(validationErrorBody([{ field: pg.field, message: pg.error }]), 400);
    const rows = await db
      .prepare(
        `SELECT wd.*
         FROM webhook_deliveries wd
         JOIN webhook_endpoints we ON we.id = wd.endpoint_id
         WHERE wd.org_id = ?
           AND COALESCE(we.env_mode, 'live') = ?
           AND (? IS NULL OR we.program_id = ?)
           ${keysetClause(pg, "wd").sql}
         ORDER BY wd.created_at DESC, wd.id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, programId, programId, ...keysetClause(pg, "wd").binds, pg.limit + 1)
      .all();
    // programs:read lists every delivery, but an event body (partner emails, sale and payout
    // details) and the receiver's reply only come back for event types the credential may read.
    const perms = eventStreamPermissionsOf(getAuthenticatedActor?.(c.req.raw));
    const visible = (rows.results as Array<{ created_at: number; id: string; event_type?: unknown }>).map((r) => redactWebhookDeliveryRow(r, perms));
    return c.json(buildPage(visible, pg.limit));
  });

  app.post("/v1/webhooks/deliveries/:id/replay", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    try {
      const res = await service.replayWebhookDelivery(db, ctx.orgId, c.req.param("id"), {
        expectedEnvMode: ctx.envMode,
        isManualReplay: true,
      });
      return c.json({ data: res });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Replay failed";
      if (msg.includes("not found")) {
        return c.json({ error: { code: "not_found", message: msg } }, 404);
      }
      throw err;
    }
  });

  app.get("/v1/links", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // A key restricted to one program only ever sees that program.
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const affiliateId = c.req.query("affiliateId") || null;
    const pageReq = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pageReq) return c.json(validationErrorBody([{ field: pageReq.field, message: pageReq.error }]), 400);
    const pageKeyset = keysetClause(pageReq, "rl");
    const rows = await db
      .prepare(
        `SELECT rl.*, a.referral_handle, a.display_name,
                (SELECT COUNT(*) FROM attributed_clicks ck WHERE ck.link_id = rl.id AND ck.env_mode = ?)
                  -- The tracking script's clicks name no link: they count toward the partner's handle link.
                  + CASE WHEN LOWER(rl.short_slug) = LOWER(COALESCE(a.referral_handle, '')) THEN
                      (SELECT COUNT(*) FROM attributed_clicks ck
                       WHERE ck.org_id = a.org_id AND ck.program_id = a.program_id AND ck.env_mode = ? AND ck.affiliate_id = a.id AND ck.link_id IS NULL)
                    ELSE 0 END
                  + COALESCE(rl.archived_clicks, 0) as clicks_count
         FROM referral_links rl
         LEFT JOIN affiliates a ON a.id = rl.affiliate_id
         WHERE ${affiliateId ? "+rl.org_id = ? AND rl.affiliate_id = ?" : "rl.org_id = ?"} AND (? IS NULL OR rl.program_id = ?)
           AND (rl.affiliate_id IS NULL OR COALESCE(a.env_mode, 'live') = ?)${pageKeyset.sql}
         ORDER BY rl.created_at DESC, rl.id DESC
         LIMIT ?`,
      )
      .bind(ctx.envMode, ctx.envMode, ctx.orgId, ...(affiliateId ? [affiliateId] : []), programId ?? null, programId ?? null, ctx.envMode, ...pageKeyset.binds, pageReq.limit + 1)
      .all<{ created_at: number; id: string }>();
    return c.json(buildPage(rows.results, pageReq.limit));
  });

  // Retrieve one short link: same scoping and columns as the list; outside it is "not found".
  app.get("/v1/links/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? null;
    const row = await db
      .prepare(
        `SELECT rl.*, a.referral_handle, a.display_name,
                (SELECT COUNT(*) FROM attributed_clicks ck WHERE ck.link_id = rl.id AND ck.env_mode = ?)
                  -- The tracking script's clicks name no link: they count toward the partner's handle link.
                  + CASE WHEN LOWER(rl.short_slug) = LOWER(COALESCE(a.referral_handle, '')) THEN
                      (SELECT COUNT(*) FROM attributed_clicks ck
                       WHERE ck.org_id = a.org_id AND ck.program_id = a.program_id AND ck.env_mode = ? AND ck.affiliate_id = a.id AND ck.link_id IS NULL)
                    ELSE 0 END
                  + COALESCE(rl.archived_clicks, 0) as clicks_count
         FROM referral_links rl
         LEFT JOIN affiliates a ON a.id = rl.affiliate_id
         WHERE rl.id = ? AND rl.org_id = ? AND (? IS NULL OR rl.program_id = ?)
           AND (rl.affiliate_id IS NULL OR COALESCE(a.env_mode, 'live') = ?)
         LIMIT 1`,
      )
      .bind(ctx.envMode, ctx.envMode, c.req.param("id"), ctx.orgId, programId, programId, ctx.envMode)
      .first<Record<string, unknown>>();
    if (!row) return c.json({ error: { code: "not_found", message: "No short link with this id in this workspace." } }, 404);
    return c.json({ data: row });
  });

  app.patch("/v1/links/:id", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const linkId = c.req.param("id");
    const existing = await db
      .prepare("SELECT * FROM referral_links WHERE id = ? AND org_id = ? LIMIT 1")
      .bind(linkId, ctx.orgId)
      .first<{
        id: string;
        program_id: string;
        short_slug: string;
        destination_url: string;
        link_mode: string;
        default_sub1: string | null;
      }>();
    if (!existing) {
      return c.json({ error: { code: "not_found", message: "Short link not found" } }, 404);
    }
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    if (await shortLinksOff(db, existing.program_id)) return c.json({ error: SHORT_LINKS_OFF }, 409);

    const body = (await c.req.json()) as {
      shortSlug?: string;
      destinationUrl?: string;
      defaultSub1?: string | null;
      linkMode?: "direct" | "web_to_app_bridge" | "safelink";
    };

    let nextDest = existing.destination_url;
    if (body.destinationUrl !== undefined) {
      const safeDest = isSafePublicHttpUrl(body.destinationUrl.trim(), {
        allowLocalhost: isLoopbackHostname(new URL(c.req.url).hostname),
      });
      if (!safeDest.ok) {
        return c.json({ error: { code: "invalid_url", message: safeDest.reason } }, 400);
      }
      const parsedDest = safeDest.url;
      const progLanding = await db
        .prepare("SELECT primary_landing_url FROM programs WHERE id = ? AND org_id = ?")
        .bind(existing.program_id, ctx.orgId)
        .first<{ primary_landing_url: string }>()
        .catch(() => null);
      if (progLanding?.primary_landing_url) {
        try {
          const allowedBaseHost = new URL(progLanding.primary_landing_url).hostname.toLowerCase().replace(/^www\./, "");
          const destHost = parsedDest.hostname.toLowerCase().replace(/^www\./, "");
          if (
            allowedBaseHost &&
            allowedBaseHost !== "localhost" &&
            destHost !== allowedBaseHost &&
            !destHost.endsWith(`.${allowedBaseHost}`)
          ) {
            return c.json(
              {
                error: {
                  code: "destination_domain_not_allowed",
                  message: `Short link destination must belong to ${allowedBaseHost}`,
                },
              },
              400,
            );
          }
        } catch {
          // Fail closed: if the program's landing URL cannot be parsed there is no domain to
          // restrict links to, and allowing any destination would turn links into open redirects.
          return c.json(
            {
              error: {
                code: "program_landing_url_invalid",
                message: "This program's primary landing URL is not a valid URL. Fix it in program settings before creating links.",
              },
            },
            400,
          );
        }
      }
      if (validateShortLinkDestination) {
        const destPolicy = await validateShortLinkDestination(parsedDest, ctx, c.req.raw);
        if (!destPolicy.ok) {
          return c.json({ error: { code: destPolicy.code, message: destPolicy.message } }, 400);
        }
      }
      nextDest = parsedDest.toString();
    }

    let nextSlug = existing.short_slug;
    if (body.shortSlug !== undefined && body.shortSlug.trim()) {
      const cleaned = body.shortSlug
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "");
      if (!cleaned) {
        return c.json({ error: { code: "invalid_slug", message: "Invalid shortSlug" } }, 400);
      }
      if (cleaned !== existing.short_slug) {
        // A deleted link's slug stays reserved (retired_short_slugs), like a live one.
        if (await isShortSlugUnavailable(db, ctx.orgId, cleaned, linkId)) {
          return c.json({ error: { code: "slug_taken", message: `Short slug /${cleaned} is already in use` } }, 409);
        }
        nextSlug = cleaned;
      }
    }

    const nextMode =
      body.linkMode && ["direct", "web_to_app_bridge", "safelink"].includes(body.linkMode)
        ? body.linkMode
        : existing.link_mode;
    const nextSub1 = body.defaultSub1 !== undefined ? (body.defaultSub1?.trim() || null) : existing.default_sub1;

    const renameAt = Date.now();
    // A rename records when the link took its new slug: the shared short domain ranks links by that,
    // not by when the link was first created.
    const updateLink =
      nextSlug !== existing.short_slug
        ? db
            .prepare(
              "UPDATE referral_links SET short_slug = ?, destination_url = ?, link_mode = ?, default_sub1 = ?, slug_registered_at = ? WHERE id = ? AND org_id = ?",
            )
            .bind(nextSlug, nextDest, nextMode, nextSub1, renameAt, linkId, ctx.orgId)
        : db
            .prepare(
              "UPDATE referral_links SET short_slug = ?, destination_url = ?, link_mode = ?, default_sub1 = ? WHERE id = ? AND org_id = ?",
            )
            .bind(nextSlug, nextDest, nextMode, nextSub1, linkId, ctx.orgId);
    if (nextSlug !== existing.short_slug) {
      // The old slug stays reserved (like a deleted one), so links already shared with it can't be
      // taken over by another partner. Same batch, so a rename never leaves it unreserved.
      try {
        await db.batch([
          db
            .prepare(
              "INSERT OR IGNORE INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at) SELECT org_id, short_slug, ?, COALESCE(slug_registered_at, created_at) FROM referral_links WHERE id = ? AND org_id = ?",
            )
            .bind(renameAt, linkId, ctx.orgId),
          updateLink,
        ]);
      } catch (err) {
        if (/slug_retired|UNIQUE/i.test(String((err as Error)?.message ?? err))) {
          return c.json({ error: { code: "slug_taken", message: `Short slug /${nextSlug} is already in use` } }, 409);
        }
        throw err;
      }
    } else {
      await updateLink.run();
    }
    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "console",
      "referral_link.updated",
      "referral_link",
      linkId,
      // A slug change is recorded so operators can audit renames on the shared short domain.
      nextSlug !== existing.short_slug ? { short_slug: { from: existing.short_slug, to: nextSlug } } : undefined,
    );
    const updated = await db
      .prepare("SELECT * FROM referral_links WHERE id = ? AND org_id = ?")
      .bind(linkId, ctx.orgId)
      .first();
    return c.json({ data: updated });
  });

  app.delete("/v1/links/:id", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const linkId = c.req.param("id");
    const existing = await db
      .prepare("SELECT id, program_id, short_slug FROM referral_links WHERE id = ? AND org_id = ? LIMIT 1")
      .bind(linkId, ctx.orgId)
      .first<{ id: string; program_id: string; short_slug: string }>();
    if (!existing) {
      return c.json({ error: { code: "not_found", message: "Short link not found" } }, 404);
    }
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    // The slug stays reserved, so traffic still arriving on it can't be claimed by another partner.
    await db.batch([
      db
        .prepare(
          "INSERT OR IGNORE INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at) SELECT org_id, short_slug, ?, COALESCE(slug_registered_at, created_at) FROM referral_links WHERE id = ? AND org_id = ?",
        )
        .bind(Date.now(), linkId, ctx.orgId),
      db.prepare("DELETE FROM referral_links WHERE id = ? AND org_id = ?").bind(linkId, ctx.orgId),
    ]);
    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "console",
      "referral_link.deleted",
      "referral_link",
      linkId,
    );
    return c.json({ deleted: true, id: linkId });
  });

  // Unified Merchant Action Queue for Raycast, Slack, Discord & MCP OAuth Clients
  app.get("/v1/review-queue", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const actor = getAuthenticatedActor?.(c.req.raw);
    const canReadConversions = !actor || hasActorPermission(actor, "conversions:read");
    const canReadLedger = !actor || hasActorPermission(actor, "ledger:read");
    const programId = ctx.restrictedProgramId ?? c.req.query("programId") ?? null;

    const [pendingAffiliates, flaggedConversions, pendingDeliverables, pendingPayoutRequests, pendingDeals, failedPayouts, openPayoutRuns, trackingIssues] = await Promise.all([
      db
        .prepare(
          `SELECT id, program_id, email, display_name, referral_handle, status, created_at
           FROM affiliates
           WHERE org_id = ? AND env_mode = ? AND status = 'pending' AND (? IS NULL OR program_id = ?)
           ORDER BY created_at DESC LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId)
        .all()
        .then((r) => r.results),
      canReadConversions
        ? db
            .prepare(
              `SELECT cv.id, cv.program_id, cv.external_order_id, cv.gross_amount_minor,
                      COALESCE(cv.base_currency, cv.original_currency) as currency,
                      cv.risk_score as fraud_score, cv.status, cv.created_at, a.referral_handle, a.display_name
               FROM conversions cv
               LEFT JOIN affiliates a ON a.id = cv.affiliate_id
               WHERE cv.org_id = ? AND cv.env_mode = ? AND cv.status = 'flagged_hold' AND (? IS NULL OR cv.program_id = ?)
               ORDER BY cv.created_at DESC LIMIT 50`,
            )
            .bind(ctx.orgId, ctx.envMode, programId, programId)
            .all()
            .then((r) => r.results)
        : Promise.resolve([]),
      db
        .prepare(
          `SELECT d.id, d.program_id, d.campaign_id, d.platform, d.content_url, d.status, d.submitted_at,
                  cp.title as campaign_title, cp.flat_bounty_minor, a.referral_handle, a.display_name
           FROM creator_deliverables d
           JOIN creator_campaigns cp ON cp.id = d.campaign_id
           JOIN affiliates a ON a.id = d.affiliate_id
           WHERE d.org_id = ? AND COALESCE(a.env_mode, 'live') = ? AND d.status = 'submitted' AND (? IS NULL OR d.program_id = ?)
           ORDER BY d.submitted_at DESC LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId)
        .all()
        .catch(() => ({ results: [] }))
        .then((r) => r.results),
      canReadLedger
        ? db
            .prepare(
              `SELECT pr.id, pr.program_id, pr.affiliate_id, pr.requested_amount_minor, pr.currency, pr.status, pr.requested_at,
                      a.referral_handle, a.display_name, COALESCE(pr.payout_rail, a.payout_method_type) as payout_method_type
               FROM payout_requests pr
               JOIN affiliates a ON a.id = pr.affiliate_id
               WHERE pr.org_id = ? AND COALESCE(a.env_mode, 'live') = ? AND pr.status IN ('requested', 'held_missing_tax') AND (? IS NULL OR pr.program_id = ?)
               ORDER BY pr.requested_at DESC LIMIT 50`,
            )
            .bind(ctx.orgId, ctx.envMode, programId, programId)
            .all()
            .catch(() => ({ results: [] }))
            .then((r) => r.results)
        : Promise.resolve([]),
      db
        .prepare(
          `SELECT dr.id, dr.program_id, dr.affiliate_id, dr.company_name, dr.prospect_email, dr.estimated_value_minor,
                  dr.status, dr.created_at, a.referral_handle, a.display_name
           FROM deal_registrations dr
           JOIN affiliates a ON a.id = dr.affiliate_id
           WHERE dr.org_id = ? AND dr.env_mode = ? AND dr.status IN ('submitted', 'pending') AND (? IS NULL OR dr.program_id = ?)
           ORDER BY dr.created_at DESC LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId)
        .all()
        .catch(() => ({ results: [] }))
        .then((r) => r.results),
      canReadLedger ? loadFailedPayouts(db, { orgId: ctx.orgId, envMode: ctx.envMode, programId }) : Promise.resolve([]),
      canReadLedger ? loadOpenPayoutRuns(db, { orgId: ctx.orgId, envMode: ctx.envMode, programId }) : Promise.resolve([]),
      // Test mode has no steady traffic to compare with.
      canReadConversions && ctx.envMode === "live" ? loadTrackingIssues(db, { orgId: ctx.orgId, envMode: ctx.envMode, programId }) : Promise.resolve([]),
    ]);

    // How quickly this program answers applicants (last 90 days). Shown to the merchant to keep the
    // queue moving; only reported once there are enough decisions to mean something.
    const applicationStats = await computeApplicationStats(db, ctx.orgId, ctx.envMode, programId).catch(() => null);

    return c.json({
      pendingAffiliates,
      flaggedConversions,
      pendingDeliverables,
      pendingPayoutRequests,
      pendingDeals,
      failedPayouts,
      openPayoutRuns,
      trackingIssues,
      applicationStats,
      totalOpen:
        pendingAffiliates.length +
        flaggedConversions.length +
        pendingDeliverables.length +
        pendingPayoutRequests.length +
        pendingDeals.length +
        failedPayouts.length +
        openPayoutRuns.length +
        trackingIssues.length,
    });
  });

  app.get("/v1/customers", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // A key restricted to one program only ever sees that program.
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const pageReq = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pageReq) return c.json(validationErrorBody([{ field: pageReq.field, message: pageReq.error }]), 400);
    const pageKeyset = keysetClause(pageReq);
    const lf = parseListFilters((k) => c.req.query(k), { statuses: ["lead", "trialing", "active", "past_due", "canceled", "refunded"], affiliate: true, statusColumn: "subscription_status" });
    if ("error" in lf) return c.json(validationErrorBody([{ field: lf.field, message: lf.error }]), 400);
    // `q`: the start of a customer's external id (exact prefix, case-insensitive).
    const q = (c.req.query("q") ?? "").trim().slice(0, 100);
    const qText = q ? searchText(q) : null;
    const rows = await db
      .prepare(
        `SELECT * FROM customers WHERE ${lf.org}org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND (? IS NULL OR ${sqlStartsWith("external_id")})${lf.sql}${pageKeyset.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, qText, qText, ...lf.binds, ...pageKeyset.binds, pageReq.limit + 1)
      .all<{ created_at: number; id: string }>();
    const out = buildPage(rows.results, pageReq.limit);
    return c.json({ ...out, data: await withPartnerNames(db, ctx.orgId, out.data as Array<(typeof out.data)[number] & { affiliate_id?: string | null }>) });
  });

  app.get("/v1/commissions", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // A key restricted to one program only ever sees that program.
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const pageReq = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pageReq) return c.json(validationErrorBody([{ field: pageReq.field, message: pageReq.error }]), 400);
    const pageKeyset = keysetClause(pageReq);
    const lf = parseListFilters((k) => c.req.query(k), { statuses: ["pending", "flagged_hold", "approved", "locked_in_batch", "paid", "voided", "clawed_back"], affiliate: true });
    if ("error" in lf) return c.json(validationErrorBody([{ field: lf.field, message: lf.error }]), 400);
    const search = orderSearchClause(c.req.query("q"), ctx, "commissions");
    const conversionId = c.req.query("conversionId") || null;
    const rows = await db
      .prepare(
        `SELECT * FROM commissions WHERE ${conversionId ? "+org_id = ? AND conversion_id = ?" : `${lf.org}org_id = ?`} AND env_mode = ? AND (? IS NULL OR program_id = ?)${lf.sql}${search.sql}${pageKeyset.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ...(conversionId ? [conversionId] : []), ctx.envMode, programId ?? null, programId ?? null, ...lf.binds, ...search.binds, ...pageKeyset.binds, pageReq.limit + 1)
      .all<{ created_at: number; id: string; affiliate_id: string; conversion_id: string | null }>();
    const out = buildPage(rows.results, pageReq.limit);
    return c.json({ ...out, data: await withPartnerNames(db, ctx.orgId, out.data) });
  });

  // Retrieve one customer / commission, scoped exactly like their lists; outside it is "not found".
  const retrieveScopedRow = (table: "customers" | "commissions", label: string) => async (c: Context) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? null;
    // Static statements (one per table) so the schema checker can verify them.
    const sql =
      table === "customers"
        ? "SELECT * FROM customers WHERE id = ? AND org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) LIMIT 1"
        : "SELECT * FROM commissions WHERE id = ? AND org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) LIMIT 1";
    const row = await db
      .prepare(sql)
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode, programId, programId)
      .first<Record<string, unknown>>();
    if (!row) return c.json({ error: { code: "not_found", message: `No ${label} with this id in this workspace.` } }, 404);
    return c.json({ data: (await withPartnerNames(db, ctx.orgId, [row]))[0] });
  };
  app.get("/v1/customers/:id", retrieveScopedRow("customers", "customer"));

  // Conversion paths: one customer's journey (clicks, codes, sign-up, milestones, sales, refunds).
  app.get("/v1/customers/:id/journey", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const journey = await loadCustomerJourney(db, { orgId: ctx.orgId, envMode: ctx.envMode }, c.req.param("id"));
    if (!journey || (ctx.restrictedProgramId && journey.customer.programId !== ctx.restrictedProgramId)) {
      return c.json({ error: { code: "not_found", message: "No customer with this id in this workspace." } }, 404);
    }
    return c.json({ data: journey });
  });

  // A milestone on a customer's journey ("Onboarding completed", "Demo booked"). Shown on the journey
  // and in reports; it never creates a commission. eventId makes retries and browser + server copies count once.
  app.post("/v1/events", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const body = ((await c.req.json().catch(() => ({}))) ?? {}) as {
      customerId?: unknown;
      customerExternalId?: unknown;
      programId?: unknown;
      eventName?: unknown;
      eventId?: unknown;
      occurredAt?: unknown;
      properties?: unknown;
    };
    const problems: Array<{ field: string; message: string }> = [];
    const eventName = typeof body.eventName === "string" ? body.eventName.trim() : "";
    if (!eventName || eventName.length > 80) problems.push({ field: "eventName", message: "eventName is required (1-80 characters)" });
    const customerId = typeof body.customerId === "string" ? body.customerId.trim() : "";
    const externalId = typeof body.customerExternalId === "string" ? body.customerExternalId.trim() : "";
    if (!customerId && !externalId) problems.push({ field: "customerExternalId", message: "customerExternalId (or customerId) is required" });
    const eventId = body.eventId == null ? null : typeof body.eventId === "string" && /^[\w.:-]{1,120}$/.test(body.eventId) ? body.eventId : undefined;
    if (eventId === undefined) problems.push({ field: "eventId", message: "eventId must be 1-120 letters, digits, '_', '-', '.' or ':'" });
    const occurredAt = body.occurredAt == null ? Date.now() : typeof body.occurredAt === "number" ? body.occurredAt : typeof body.occurredAt === "string" ? Date.parse(body.occurredAt) : NaN;
    if (!Number.isFinite(occurredAt) || occurredAt < Date.UTC(2015, 0, 1)) problems.push({ field: "occurredAt", message: "occurredAt must be a Unix millisecond time or an ISO 8601 date" });
    if (problems.length) return c.json(validationErrorBody(problems), 400);
    const programId = ctx.restrictedProgramId ?? (typeof body.programId === "string" && body.programId ? body.programId : null);
    const matches = (
      await db
        .prepare(
          customerId
            ? "SELECT id, program_id, affiliate_id FROM customers WHERE id = ? AND +org_id = ? AND +env_mode = ? AND (? IS NULL OR program_id = ?) LIMIT 1"
            : "SELECT id, program_id, affiliate_id FROM customers WHERE external_id = ? AND +org_id = ? AND +env_mode = ? AND (? IS NULL OR program_id = ?) ORDER BY created_at ASC LIMIT 2",
        )
        .bind(customerId || externalId, ctx.orgId, ctx.envMode, programId, programId)
        .all<{ id: string; program_id: string; affiliate_id: string | null }>()
    ).results;
    const cust = matches[0];
    if (!cust) {
      return c.json({ error: { code: "customer_not_found", message: "No customer with this id. Send the sign-up first (POST /v1/customers or the tracking script's identify)." } }, 404);
    }
    if (matches.length > 1) {
      // Two brands can both have a user "42": the event belongs to one of them, and only the caller knows which.
      return c.json({ error: { code: "program_required", message: "Customers of several programs have this id. Send programId to say which one." } }, 400);
    }
    const res = await recordCustomerEvent(
      db,
      { orgId: ctx.orgId, envMode: ctx.envMode },
      {
        programId: cust.program_id,
        customerId: cust.id,
        type: "event",
        name: eventName,
        affiliateId: cust.affiliate_id,
        properties: body.properties as Record<string, unknown> | null,
        dedupeKey: eventId ? `event:${eventId}` : `event:${cust.id}:${eventName}:${Math.floor(occurredAt / 1000)}`,
        occurredAt,
      },
    );
    return c.json({ data: { id: res.id, customerId: cust.id, eventName, occurredAt, duplicate: !res.recorded } }, res.recorded ? 201 : 200);
  });

  /**
   * The history a plan's analytics reports may query (quota port `analytics_history`): a range that
   * starts earlier is cut to the limit and the answer says so (`historyLimit`), so the console can
   * show what more history needs instead of failing. Self-hosted: unlimited.
   */
  const applyAnalyticsHistory = async (
    ports: { quota: { check: (ctx: TenantContext, f: "analytics_history") => Promise<{ limitDays?: number; upgradeTier?: string }> } },
    ctx: TenantContext,
    range: { fromMs: number | null; toMs: number | null },
  ) => {
    const gate = await ports.quota.check(ctx, "analytics_history").catch(() => ({}) as { limitDays?: number; upgradeTier?: string });
    if (!gate.limitDays) return { range, historyLimit: null };
    const earliestMs = Date.now() - gate.limitDays * 86_400_000;
    const clamped = range.fromMs == null || range.fromMs < earliestMs;
    return {
      range: { fromMs: clamped ? earliestMs : range.fromMs, toMs: range.toMs },
      historyLimit: { days: gate.limitDays, earliestMs, clamped, upgradeTier: gate.upgradeTier ?? null },
    };
  };

  // A report on a program this workspace doesn't have is "not found", never a page of zeros.
  const reportProgramMissing = async (c: Context, db: D1Database, orgId: string, programId: string | null) =>
    programId && (await loadReportPrograms(db, orgId, programId)).length === 0
      ? c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404)
      : null;

  // Every program of the workspace side by side, each in its own currency.
  app.get("/v1/analytics/programs", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const { range, historyLimit } = await applyAnalyticsHistory(ports, ctx, parseReportRangeQuery(c));
    const actor = getAuthenticatedActor?.(c.req.raw);
    const may = (permission: Parameters<typeof hasActorPermission>[1]) => !actor || hasActorPermission(actor, permission);
    const has = actor?.programIds ?? null;
    const before = c.req.query("compare") === "previous_period" ? periodBefore(range, historyLimit?.earliestMs) : null;
    const data = await loadProgramComparison(db, { orgId: ctx.orgId, envMode: ctx.envMode }, {
      programId: has ? null : ctx.restrictedProgramId,
      fromMs: range.fromMs,
      toMs: range.toMs,
      before,
      sees: { partners: may("affiliates:read"), conversions: may("conversions:read"), ledger: may("ledger:read") },
    });
    return c.json({ dateRange: range, ...(before ? { previousRange: before } : {}), historyLimit, data: has ? data.filter((p) => has.includes(p.programId)) : data });
  });

  // Conversion paths across customers whose first sale falls in the range.
  app.get("/v1/analytics/conversion-paths", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const requested = c.req.query("programId") || null;
    if (ctx.restrictedProgramId && requested && requested !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const missing = await reportProgramMissing(c, db, ctx.orgId, requested);
    if (missing) return missing;
    const { range, historyLimit } = await applyAnalyticsHistory(ports, ctx, parseReportRangeQuery(c));
    const data = await loadConversionPaths(db, { orgId: ctx.orgId, envMode: ctx.envMode }, {
      programId: ctx.restrictedProgramId ?? requested,
      fromMs: range.fromMs,
      toMs: range.toMs,
    });
    return c.json({ dateRange: range, historyLimit, data });
  });

  // Funnel: clicks → sign-ups → first sales in the range, optionally by partner, channel, country or device.
  app.get("/v1/analytics/funnel", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const requested = c.req.query("programId") || null;
    if (ctx.restrictedProgramId && requested && requested !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const missing = await reportProgramMissing(c, db, ctx.orgId, requested);
    if (missing) return missing;
    const rawGroup = c.req.query("groupBy");
    if (rawGroup && !(FUNNEL_GROUPS as readonly string[]).includes(rawGroup)) {
      return c.json(validationErrorBody([{ field: "groupBy", message: `Use one of: ${FUNNEL_GROUPS.join(", ")}` }]), 400);
    }
    const { range, historyLimit } = await applyAnalyticsHistory(ports, ctx, parseReportRangeQuery(c));
    const data = await loadFunnel(db, { orgId: ctx.orgId, envMode: ctx.envMode }, {
      programId: ctx.restrictedProgramId ?? requested,
      fromMs: range.fromMs,
      toMs: range.toMs,
      groupBy: (rawGroup as FunnelGroupBy | undefined) ?? null,
    });
    return c.json({ dateRange: range, historyLimit, data });
  });

  // Tracking health: is data arriving and complete (last 30 days against the 30 before)?
  app.get("/v1/analytics/tracking-health", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const requested = c.req.query("programId") || null;
    if (ctx.restrictedProgramId && requested && requested !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const missing = await reportProgramMissing(c, db, ctx.orgId, requested);
    if (missing) return missing;
    const data = await loadTrackingHealth(db, { orgId: ctx.orgId, envMode: ctx.envMode }, {
      programId: ctx.restrictedProgramId ?? requested,
      nameOtherPrograms: !ctx.restrictedProgramId,
    });
    return c.json({ data });
  });
  app.get("/v1/commissions/:id", retrieveScopedRow("commissions", "commission"));

  app.get("/v1/payout-batches", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.query("programId");
    const pg = parsePageRequest((k) => c.req.query(k), { defaultLimit: 50, maxLimit: 500 });
    if ("error" in pg) return c.json(validationErrorBody([{ field: pg.field, message: pg.error }]), 400);
    const rows = await db
      .prepare(
        `SELECT * FROM payout_batches WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)${keysetClause(pg).sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, ...keysetClause(pg).binds, pg.limit + 1)
      .all();
    return c.json(buildPage(rows.results as Array<{ created_at: number; id: string }>, pg.limit));
  });

  app.get("/v1/connectors", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? c.req.query("programId") ?? null;
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    const rows = await db
      .prepare(
        "SELECT id, program_id, provider, inbound_webhook_token, credentials_enc, config_json, status, last_event_at, created_at FROM billing_connectors WHERE org_id = ? AND (? IS NULL OR program_id = ?)",
      )
      .bind(ctx.orgId, programId, programId)
      .all<{
        id: string;
        program_id: string;
        provider: string;
        inbound_webhook_token: string;
        credentials_enc: string | null;
        config_json: string | null;
        status: string;
        last_event_at: number | null;
        created_at: number;
      }>();
    const data = await Promise.all(
      rows.results.map(async (r) => {
        let stripePromoSyncEnabled = false;
        let stripeCouponId: string | null = null;
        let hasStripeApiKey = false;
        // Which account (live or sandbox) a Paddle / Polar connector is for, so the console can show it.
        let envMode: "live" | "test" | null = null;
        // Created to get the receiving address first; the provider's real signing secret isn't saved yet.
        let awaitingSecret = false;
        let flagKnown = false;
        // Chargebee: site name and whether a read-only API key is saved (never the key itself).
        let chargebeeSite: string | null = null;
        let hasChargebeeApiKey = false;
        try {
          if (r.config_json) {
            const cfg = JSON.parse(r.config_json) as {
              stripeApiKey?: string;
              hasStripeApiKey?: boolean;
              stripeCouponId?: string;
              envMode?: string;
              awaitingSecret?: boolean;
              chargebeeSite?: string;
              hasChargebeeApiKey?: boolean;
            };
            chargebeeSite = typeof cfg.chargebeeSite === "string" ? cfg.chargebeeSite : null;
            hasChargebeeApiKey = cfg.hasChargebeeApiKey === true;
            if (cfg.stripeApiKey || cfg.hasStripeApiKey === true) hasStripeApiKey = true;
            // Saved since the flag exists: known without decrypting the credentials.
            if (typeof cfg.hasStripeApiKey === "boolean") flagKnown = true;
            stripeCouponId = cfg.stripeCouponId ?? null;
            if (cfg.envMode === "live" || cfg.envMode === "test") envMode = cfg.envMode;
            awaitingSecret = cfg.awaitingSecret === true;
          }
          // Older connectors (saved before the flag): read once from the credentials.
          if (!hasStripeApiKey && !flagKnown && r.credentials_enc && secretRes.ok) {
            const dec = await decryptField(r.credentials_enc, secretRes.secret, { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" });
            if (dec && dec.trim().startsWith("{")) {
              const parsed = JSON.parse(dec) as { stripeApiKey?: string };
              if (parsed.stripeApiKey) hasStripeApiKey = true;
            }
          }
          stripePromoSyncEnabled = Boolean(hasStripeApiKey && stripeCouponId);
        } catch {}
        const { config_json: _hidden, credentials_enc: _hiddenCreds, ...rest } = r;
        return {
          ...rest,
          stripePromoSyncEnabled,
          stripeCouponId,
          envMode,
          awaitingSecret,
          ...(r.provider === "chargebee" ? { chargebeeSite, hasChargebeeApiKey } : {}),
        };
      }),
    );
    return c.json({ data });
  });

  app.delete("/v1/connectors/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    await db.prepare("DELETE FROM billing_connectors WHERE id = ? AND org_id = ?").bind(c.req.param("id"), ctx.orgId).run();
    return c.json({ deleted: true });
  });

  const auditDetailPermissions = (action: string): RbacPermission[] => {
    const subject = action.split(".")[0] ?? "";
    if (/^(program|team|api_key|webhook|connector|trigger|automation|workspace|oauth|extension|domain)/.test(subject)) return ["programs:read"];
    if (/^(affiliate|partner|coupon|link|invitation|deliverable|campaign|deal|announcement|creative|creator|contest|contract|group|platform_import)/.test(subject)) return ["affiliates:read"];
    if (/^(conversion|customer|refund|fraud|lead)/.test(subject)) return ["conversions:read"];
    if (/^(payout|commission|ledger|tax|bonus|retainer)/.test(subject)) return ["ledger:read"];
    return ["affiliates:read", "conversions:read", "ledger:read"];
  };
  app.get("/v1/audit-logs", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const actorType = c.req.query("actorType")?.trim() || null;
    const actionPrefix = c.req.query("action")?.trim() || null;
    const fromMs = c.req.query("from") ? Number(c.req.query("from")) : null;
    const toMs = c.req.query("to") ? Number(c.req.query("to")) : null;
    const parsedLimit = Number(c.req.query("limit") ?? 100);
    const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(500, Math.round(parsedLimit))) : 100;
    const rows = await db
      .prepare(
        `SELECT * FROM audit_logs
         WHERE org_id = ?
           AND (? IS NULL OR actor_type = ?)
           AND (? IS NULL OR ${sqlStartsWith("action")})
           AND created_at >= COALESCE(?, ?, 0)
           AND created_at <= COALESCE(?, ?, 9007199254740991)
         ORDER BY created_at DESC LIMIT ?`,
      )
      .bind(
        ctx.orgId,
        actorType,
        actorType,
        actionPrefix ? searchText(actionPrefix) : null,
        actionPrefix ? searchText(actionPrefix) : null,
        Number.isFinite(fromMs ?? NaN) ? fromMs : null,
        Number.isFinite(fromMs ?? NaN) ? fromMs : null,
        Number.isFinite(toMs ?? NaN) ? toMs : null,
        Number.isFinite(toMs ?? NaN) ? toMs : null,
        limit,
      )
      .all<Record<string, unknown> & { action: string }>();
    // Everyone who may open the log sees who did what; the details of an entry (names, emails, amounts, the
    // IP address) need the permission that shows the same data elsewhere.
    const actor = getAuthenticatedActor?.(c.req.raw);
    return c.json({
      data: rows.results.map((r) => (auditDetailPermissions(r.action).every((p) => !actor || hasActorPermission(actor, p)) ? r : { ...r, diff_json: null, ip_address: null })),
    });
  });

  app.get("/v1/audit-logs/export", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const gate = await ports.quota.check(ctx, "audit_log_export");
    if (!gate.allowed) {
      return c.json(
        {
          error: {
            code: "plan_upgrade_required",
            message: gate.reason ?? "Tamper-evident audit log exports need the Enterprise plan.",
            upgradeTier: gate.upgradeTier ?? "enterprise",
          },
        },
        403,
      );
    }
    const format = (c.req.query("format") || "csv").trim().toLowerCase();
    const actorType = c.req.query("actorType")?.trim() || null;
    const actionPrefix = c.req.query("action")?.trim() || null;
    const fromMs = c.req.query("from") ? Number(c.req.query("from")) : null;
    const toMs = c.req.query("to") ? Number(c.req.query("to")) : null;
    const parsedLimit = Number(c.req.query("limit") ?? 2500);
    const limit = Number.isFinite(parsedLimit) ? Math.max(1, Math.min(5000, Math.round(parsedLimit))) : 2500;
    const rows = (
      await db
        .prepare(
          `SELECT id, org_id, actor_type, actor_id, action, target_type, target_id, diff_json, created_at
           FROM audit_logs
           WHERE org_id = ?
             AND (? IS NULL OR actor_type = ?)
             AND (? IS NULL OR ${sqlStartsWith("action")})
             AND created_at >= COALESCE(?, ?, 0)
             AND created_at <= COALESCE(?, ?, 9007199254740991)
           ORDER BY created_at DESC LIMIT ?`,
        )
        .bind(
          ctx.orgId,
          actorType,
          actorType,
          actionPrefix ? searchText(actionPrefix) : null,
          actionPrefix ? searchText(actionPrefix) : null,
          Number.isFinite(fromMs ?? NaN) ? fromMs : null,
          Number.isFinite(fromMs ?? NaN) ? fromMs : null,
          Number.isFinite(toMs ?? NaN) ? toMs : null,
          Number.isFinite(toMs ?? NaN) ? toMs : null,
          limit,
        )
        .all<{
          id: string;
          org_id: string;
          actor_type: string;
          actor_id: string;
          action: string;
          target_type: string;
          target_id: string;
          diff_json: string | null;
          created_at: number;
        }>()
    ).results;

    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "security.audit_logs_exported", "org", ctx.orgId, {
      format,
      recordCount: rows.length,
    });

    let payloadText: string;
    let contentType: string;
    let ext: string;
    if (format === "ndjson") {
      payloadText = rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length > 0 ? "\n" : "");
      contentType = "application/x-ndjson; charset=utf-8";
      ext = "ndjson";
    } else if (format === "json") {
      payloadText = JSON.stringify(
        {
          orgId: ctx.orgId,
          exportedAt: new Date().toISOString(),
          recordCount: rows.length,
          data: rows,
        },
        null,
        2,
      );
      contentType = "application/json; charset=utf-8";
      ext = "json";
    } else {
      const lines = [
        "id,org_id,created_at_iso,actor_type,actor_id,action,target_type,target_id,diff_json",
        ...rows.map((r) =>
          [
            escapeCsvCell(r.id),
            escapeCsvCell(r.org_id),
            escapeCsvCell(new Date(r.created_at).toISOString()),
            escapeCsvCell(r.actor_type),
            escapeCsvCell(r.actor_id),
            escapeCsvCell(r.action),
            escapeCsvCell(r.target_type),
            escapeCsvCell(r.target_id),
            escapeCsvCell(r.diff_json ?? "{}"),
          ].join(","),
        ),
      ];
      payloadText = lines.join("\n") + "\n";
      contentType = "text/csv; charset=utf-8";
      ext = "csv";
    }

    const digestHex = await sha256Hex(payloadText);
    const sigSecret = bindings.SIGNING_SECRET?.trim() || "openfiliate-audit-digest";
    const hmacHex = await hmacSha256Hex(sigSecret, `audit_export:${ctx.orgId}:${digestHex}`);
    return new Response(payloadText, {
      status: 200,
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="openfiliate-audit-logs-${ctx.orgId}.${ext}"`,
        "Cache-Control": "no-store",
        "X-OpenFiliate-Audit-Count": String(rows.length),
        "X-OpenFiliate-Audit-SHA256": digestHex,
        "X-OpenFiliate-Audit-Signature": `v1=${hmacHex}`,
      },
    });
  });

  // =========================================================================
  // 4. ALL ANALYTICS REPORTS + STREAMING CSV EXPORTS (Doc 12 Sec 3)
  // =========================================================================
  async function queryReportData(
    db: D1Database,
    ctx: TenantContext,
    rawReport: string,
    programId: string | null,
    range?: { fromMs?: number | null; toMs?: number | null },
  ) {
    const report =
      rawReport === "coupons_vs_links"
        ? "coupons-vs-links"
        : rawReport === "mobile_cohorts"
          ? "mobile-cohorts"
          : rawReport === "reconciliation"
            ? "ledger-reconciliation"
            : rawReport;
    const fromMs = range?.fromMs != null && Number.isFinite(range.fromMs) ? Math.round(range.fromMs) : null;
    const toMs = range?.toMs != null && Number.isFinite(range.toMs) ? Math.round(range.toMs) : null;
    const fromDayUtc = fromMs != null ? new Date(fromMs).toISOString().slice(0, 10) : null;
    const toDayUtc = toMs != null ? new Date(toMs).toISOString().slice(0, 10) : null;

    if (report === "traffic") {
      const [clickRows, convRows, commRows] = await Promise.all([
        db
          .prepare(
            `SELECT day_utc, COALESCE(SUM(clicks_total), 0) as clicks
             FROM click_daily_rollups
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND day_utc >= COALESCE(?, ?, '') AND day_utc <= COALESCE(?, ?, '9999-12-31')
             GROUP BY day_utc
             ORDER BY day_utc ASC`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromDayUtc, fromDayUtc, toDayUtc, toDayUtc)
          .all<{ day_utc: string; clicks: number }>(),
        db
          .prepare(
            `SELECT strftime('%Y-%m-%d', CAST(created_at / 1000 AS INTEGER), 'unixepoch') as day_utc,
                    COUNT(*) as conversions,
                    COALESCE(SUM(gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as net_revenue_minor
             FROM conversions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND status NOT IN ('rejected', 'voided', 'clawed_back')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY day_utc`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all<{ day_utc: string; conversions: number; gross_minor: number; net_revenue_minor: number }>(),
        db
          .prepare(
            `SELECT strftime('%Y-%m-%d', CAST(created_at / 1000 AS INTEGER), 'unixepoch') as day_utc,
                    COALESCE(SUM(amount_minor), 0) as commissions_minor
             FROM commissions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND status NOT IN ('flagged_hold', 'voided', 'clawed_back')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY day_utc`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all<{ day_utc: string; commissions_minor: number }>(),
      ]);
      const byDay = new Map<
        string,
        { day_utc: string; clicks: number; conversions: number; gross_minor: number; net_revenue_minor: number; commissions_minor: number }
      >();
      const getDay = (d: string) => {
        let row = byDay.get(d);
        if (!row) {
          row = { day_utc: d, clicks: 0, conversions: 0, gross_minor: 0, net_revenue_minor: 0, commissions_minor: 0 };
          byDay.set(d, row);
        }
        return row;
      };
      for (const r of clickRows.results ?? []) {
        if (r.day_utc) getDay(r.day_utc).clicks += Number(r.clicks ?? 0);
      }
      for (const r of convRows.results ?? []) {
        if (r.day_utc) {
          const entry = getDay(r.day_utc);
          entry.conversions += Number(r.conversions ?? 0);
          entry.gross_minor += Number(r.gross_minor ?? 0);
          entry.net_revenue_minor += Number(r.net_revenue_minor ?? 0);
        }
      }
      for (const r of commRows.results ?? []) {
        if (r.day_utc) getDay(r.day_utc).commissions_minor += Number(r.commissions_minor ?? 0);
      }
      return Array.from(byDay.values()).sort((a, b) => a.day_utc.localeCompare(b.day_utc));
    }

    if (report === "links") {
      return (
        await db
          .prepare(
            `SELECT rl.id as link_id, rl.short_slug, rl.destination_url, rl.link_mode,
                    a.referral_handle, a.display_name,
                    COALESCE((
                      SELECT COUNT(*) FROM attributed_clicks ck
                      WHERE ck.link_id = rl.id AND ck.env_mode = ?
                        AND ck.clicked_at >= COALESCE(?, ?, 0) AND ck.clicked_at <= COALESCE(?, ?, 9007199254740991)
                    ), 0) + (CASE WHEN ? IS NULL THEN COALESCE(rl.archived_clicks, 0) ELSE 0 END) as clicks,
                    COALESCE((
                      SELECT COUNT(*) FROM conversions cv
                      WHERE cv.org_id = rl.org_id AND cv.env_mode = ?
                        AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
                        AND cv.customer_id IN (
                          SELECT cu.id FROM customers cu
                          WHERE cu.click_id IN (SELECT ck2.id FROM attributed_clicks ck2 WHERE ck2.link_id = rl.id)
                        )
                        AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
                    ), 0) as conversions,
                    COALESCE((
                      SELECT SUM(MAX(0, cv.net_basis_amount_minor - COALESCE(cv.refunded_amount_minor, 0)))
                      FROM conversions cv
                      WHERE cv.org_id = rl.org_id AND cv.env_mode = ?
                        AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
                        AND cv.customer_id IN (
                          SELECT cu.id FROM customers cu
                          WHERE cu.click_id IN (SELECT ck2.id FROM attributed_clicks ck2 WHERE ck2.link_id = rl.id)
                        )
                        AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
                    ), 0) as net_revenue_minor
             FROM referral_links rl
             LEFT JOIN affiliates a ON a.id = rl.affiliate_id
             WHERE rl.org_id = ? AND (? IS NULL OR rl.program_id = ?)
             ORDER BY net_revenue_minor DESC, clicks DESC LIMIT 500`,
          )
          .bind(
            ctx.envMode,
            fromMs,
            fromMs,
            toMs,
            toMs,
            fromMs,
            ctx.envMode,
            fromMs,
            fromMs,
            toMs,
            toMs,
            ctx.envMode,
            fromMs,
            fromMs,
            toMs,
            toMs,
            ctx.orgId,
            programId,
            programId,
          )
          .all()
      ).results;
    }

    if (report === "coupons") {
      return (
        await db
          .prepare(
            `SELECT cp.id as coupon_id, cp.code, cp.status, COALESCE(cp.is_safelink, 0) as is_safelink,
                    a.referral_handle, a.display_name,
                    COALESCE((
                      SELECT COUNT(*) FROM conversions cv
                      WHERE cv.coupon_id = cp.id AND cv.env_mode = ?
                        AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
                        AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
                    ), 0) as conversions,
                    COALESCE((
                      SELECT SUM(cv.gross_amount_minor) FROM conversions cv
                      WHERE cv.coupon_id = cp.id AND cv.env_mode = ?
                        AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
                        AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
                    ), 0) as gross_minor,
                    COALESCE((
                      SELECT SUM(MAX(0, cv.net_basis_amount_minor - COALESCE(cv.refunded_amount_minor, 0)))
                      FROM conversions cv
                      WHERE cv.coupon_id = cp.id AND cv.env_mode = ?
                        AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
                        AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
                    ), 0) as net_revenue_minor
             FROM coupons cp
             LEFT JOIN affiliates a ON a.id = cp.affiliate_id
             WHERE cp.org_id = ? AND cp.env_mode = ? AND (? IS NULL OR cp.program_id = ?)
             ORDER BY net_revenue_minor DESC, conversions DESC LIMIT 500`,
          )
          .bind(
            ctx.envMode,
            fromMs,
            fromMs,
            toMs,
            toMs,
            ctx.envMode,
            fromMs,
            fromMs,
            toMs,
            toMs,
            ctx.envMode,
            fromMs,
            fromMs,
            toMs,
            toMs,
            ctx.orgId,
            ctx.envMode,
            programId,
            programId,
          )
          .all()
      ).results;
    }

    if (report === "skus") {
      return (
        await db
          .prepare(
            `SELECT COALESCE(NULLIF(TRIM(sku_code), ''), '(unspecified)') as sku_id,
                    COUNT(*) as conversions,
                    COALESCE(SUM(gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as net_revenue_minor,
                    COALESCE(SUM(refunded_amount_minor), 0) as refunded_minor,
                    base_currency as currency
             FROM conversions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND status NOT IN ('rejected', 'voided', 'clawed_back')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY COALESCE(NULLIF(TRIM(sku_code), ''), '(unspecified)'), base_currency
             ORDER BY net_revenue_minor DESC LIMIT 500`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all()
      ).results;
    }

    if (report === "cohorts") {
      return (
        await db
          .prepare(
            `SELECT strftime('%Y-%m', CAST(COALESCE(cu.first_paid_at, cu.created_at, cv.created_at) / 1000 AS INTEGER), 'unixepoch') as cohort_month,
                    cv.channel,
                    COUNT(DISTINCT cv.customer_id) as customers,
                    COUNT(cv.id) as conversions,
                    COALESCE(SUM(cv.gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(MAX(0, cv.net_basis_amount_minor - COALESCE(cv.refunded_amount_minor, 0))), 0) as net_revenue_minor,
                    COALESCE(SUM(cv.refunded_amount_minor), 0) as refunded_minor,
                    cv.base_currency as currency
             FROM conversions cv
             LEFT JOIN customers cu ON cu.id = cv.customer_id
             WHERE cv.org_id = ? AND cv.env_mode = ? AND (? IS NULL OR cv.program_id = ?)
               AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
               AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY cohort_month, cv.channel, cv.base_currency
             ORDER BY cohort_month DESC, net_revenue_minor DESC`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all()
      ).results;
    }

    if (report === "geos") {
      return (
        await db
          .prepare(
            // Conversions carry no buyer country; the attributed click's geo is the same signal
            // the commission engine falls back to for country-targeted rules.
            `SELECT COALESCE(NULLIF(TRIM(ck.country_code), ''), 'XX') as country_code,
                    COUNT(*) as conversions,
                    COALESCE(SUM(cv.gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(MAX(0, cv.net_basis_amount_minor - COALESCE(cv.refunded_amount_minor, 0))), 0) as net_revenue_minor,
                    cv.base_currency as currency
             FROM conversions cv
             LEFT JOIN customers cu ON cu.id = cv.customer_id
             LEFT JOIN attributed_clicks ck ON ck.id = cu.click_id
             WHERE cv.org_id = ? AND cv.env_mode = ? AND (? IS NULL OR cv.program_id = ?)
               AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
               AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY COALESCE(NULLIF(TRIM(ck.country_code), ''), 'XX'), cv.base_currency
             ORDER BY net_revenue_minor DESC LIMIT 250`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all()
      ).results;
    }

    if (report === "partners") {
      const res = await db
        .prepare(
          `SELECT a.id as affiliate_id, a.referral_handle, a.display_name, a.status,
                  COALESCE((SELECT SUM(clicks_total) FROM click_daily_rollups r WHERE r.affiliate_id = a.id AND r.env_mode = ? AND r.day_utc >= COALESCE(?, ?, '') AND r.day_utc <= COALESCE(?, ?, '9999-12-31')), 0) as clicks,
                  COALESCE((SELECT COUNT(*) FROM customers cu WHERE cu.affiliate_id = a.id AND cu.env_mode = ? AND cu.trial_started_at IS NOT NULL AND (? IS NULL OR cu.trial_started_at >= ?) AND (? IS NULL OR cu.trial_started_at <= ?)), 0) as trials,
                  COALESCE((SELECT COUNT(*) FROM conversions cv WHERE cv.affiliate_id = a.id AND cv.env_mode = ? AND cv.status NOT IN ('rejected','voided','clawed_back') AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)), 0) as paid_conversions,
                  COALESCE((SELECT SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))) FROM conversions cv WHERE cv.affiliate_id = a.id AND cv.env_mode = ? AND cv.status NOT IN ('rejected','voided','clawed_back') AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)), 0) as net_revenue_minor,
                  COALESCE((SELECT SUM(amount_minor) FROM commissions cm WHERE cm.affiliate_id = a.id AND cm.env_mode = ? AND cm.status NOT IN ('flagged_hold','voided','clawed_back') AND cm.created_at >= COALESCE(?, ?, 0) AND cm.created_at <= COALESCE(?, ?, 9007199254740991)), 0) as total_commission_minor,
                  (SELECT p.currency FROM programs p WHERE p.id = a.program_id) as currency
           FROM affiliates a
           WHERE a.org_id = ? AND a.env_mode = ? AND (? IS NULL OR a.program_id = ?)
           ORDER BY net_revenue_minor DESC LIMIT 500`,
        )
        .bind(
          ctx.envMode,
          fromDayUtc,
          fromDayUtc,
          toDayUtc,
          toDayUtc,
          ctx.envMode,
          fromMs,
          fromMs,
          toMs,
          toMs,
          ctx.envMode,
          fromMs,
          fromMs,
          toMs,
          toMs,
          ctx.envMode,
          fromMs,
          fromMs,
          toMs,
          toMs,
          ctx.envMode,
          fromMs,
          fromMs,
          toMs,
          toMs,
          ctx.orgId,
          ctx.envMode,
          programId,
          programId,
        )
        .all<Record<string, number | string>>();
      return res.results.map((r) => {
        const clicks = Number(r.clicks || 0);
        const trials = Number(r.trials || 0);
        const paid = Number(r.paid_conversions || 0);
        const comm = Number(r.total_commission_minor || 0);
        return {
          ...r,
          epc_per_100_clicks_minor: clicks > 0 ? Math.round((comm * 100) / clicks) : 0,
          trial_to_paid_cvr_pct: trials > 0 ? Number(((paid / trials) * 100).toFixed(1)) : 0,
        };
      });
    }

    if (report === "subids") {
      return (
        await db
          .prepare(
            `SELECT COALESCE(cu.sub1, '(direct)') as sub1,
                    COUNT(cv.id) as conversions,
                    COALESCE(SUM(MAX(0, cv.net_basis_amount_minor - COALESCE(cv.refunded_amount_minor, 0))), 0) as net_revenue_minor,
                    cv.base_currency as currency
             FROM conversions cv
             JOIN customers cu ON cu.id = cv.customer_id
             WHERE cv.org_id = ? AND cv.env_mode = ? AND (? IS NULL OR cv.program_id = ?)
               AND cv.status NOT IN ('rejected', 'voided', 'clawed_back')
               AND cv.created_at >= COALESCE(?, ?, 0) AND cv.created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY COALESCE(cu.sub1, '(direct)'), cv.base_currency
             ORDER BY net_revenue_minor DESC`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all()
      ).results;
    }

    if (report === "coupons-vs-links") {
      return (
        await db
          .prepare(
            `SELECT CASE WHEN coupon_id IS NOT NULL THEN 'coupon' ELSE 'link' END as attribution_type,
                    COUNT(*) as conversions,
                    COALESCE(SUM(gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as net_minor,
                    base_currency as currency
             FROM conversions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND status NOT IN ('rejected', 'voided', 'clawed_back')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY attribution_type, base_currency`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all()
      ).results;
    }

    if (report === "mobile-cohorts") {
      return (
        await db
          .prepare(
            `SELECT channel,
                    COUNT(*) as paid_orders,
                    COALESCE(SUM(gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(store_fee_amount_minor), 0) as store_fees_minor,
                    COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as net_proceeds_minor,
                    COALESCE(SUM(refunded_amount_minor), 0) as refunded_minor,
                    base_currency as currency
             FROM conversions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND status NOT IN ('rejected', 'voided', 'clawed_back')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
             GROUP BY channel, base_currency`,
          )
          .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
          .all()
      ).results;
    }

    // ledger-reconciliation
    return (
      await db
        .prepare(
          `SELECT tx_type, account_code, currency,
                  SUM(debit_minor) as total_debits_minor,
                  SUM(credit_minor) as total_credits_minor,
                  COUNT(*) as posting_count
           FROM ledger_entries_projection
           WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
             AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
           GROUP BY tx_type, account_code, currency
           ORDER BY tx_type ASC`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId, fromMs, fromMs, toMs, toMs)
        .all()
    ).results;
  }

  // A program has one currency, so its report rows don't repeat it. A report on the whole workspace has a row per
  // currency, with `currency` in each: amounts of programs that sell in different currencies are never added up.
  const reportRows = (report: string, programId: string | null, rows: unknown): Array<Record<string, unknown>> => {
    const list = rows as Array<Record<string, unknown>>;
    if (!programId || report.endsWith("reconciliation")) return list;
    return list.map(({ currency: _one, ...row }) => row);
  };

  // An unknown name must not fall through to the last report: the permission check goes by name.
  const REPORT_NAMES = /^(skus|cohorts|geos|partners|subids|coupons[-_]vs[-_]links|mobile[-_]cohorts|(ledger-)?reconciliation)$/;
  const unknownReport = (c: Context) => c.json({ error: { code: "report_not_found", message: "There is no report with this name." } }, 404);

  const parseReportRangeQuery = (c: Context): { fromMs: number | null; toMs: number | null } => {
    const rawFrom = c.req.query("fromMs");
    const rawTo = c.req.query("toMs");
    const fromMs = rawFrom !== undefined && rawFrom.trim() !== "" && Number.isFinite(Number(rawFrom)) ? Math.round(Number(rawFrom)) : null;
    const toMs = rawTo !== undefined && rawTo.trim() !== "" && Number.isFinite(Number(rawTo)) ? Math.round(Number(rawTo)) : null;
    return { fromMs, toMs };
  };

  app.get("/v1/analytics/reports/:report/export.csv", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const report = c.req.param("report");
    if (!REPORT_NAMES.test(report)) return unknownReport(c);
    const range = parseReportRangeQuery(c);
    const programId = ctx.restrictedProgramId ?? (c.req.query("programId") || null);
    const missing = await reportProgramMissing(c, db, ctx.orgId, programId);
    if (missing) return missing;
    const rows = reportRows(report, programId, await queryReportData(db, ctx, report, programId, range));
    const headers = rows[0] ? Object.keys(rows[0]) : ["empty"];
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(headers.map((h) => escapeCsvCell(h)).join(",") + "\n"));
        for (const r of rows) {
          const line = headers.map((h) => escapeCsvCell(r[h] ?? "")).join(",");
          controller.enqueue(encoder.encode(line + "\n"));
        }
        controller.close();
      },
    });
    const safeReportSlug = report.replace(/[^a-zA-Z0-9_-]/g, "") || "report";
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="openfiliate-${safeReportSlug}.csv"`,
      },
    });
  });

  app.get("/v1/analytics/reports/:report", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const report = c.req.param("report");
    if (!REPORT_NAMES.test(report)) return unknownReport(c);
    const range = parseReportRangeQuery(c);
    const programId = ctx.restrictedProgramId ?? (c.req.query("programId") || null);
    const missing = await reportProgramMissing(c, db, ctx.orgId, programId);
    if (missing) return missing;
    const data = reportRows(report, programId, await queryReportData(db, ctx, report, programId, range));
    return c.json({ report, dateRange: range, data, rows: data });
  });

  // =========================================================================
  // 5. AFFILIATE PORTAL PUBLIC SIGNUP & SELF-SERVICE (/portal/api/*)
  // =========================================================================
  async function formatPublicProgram(db: D1Database, program: ProgramRow) {
    const rule = await db
      .prepare("SELECT initial_rate_bps, recurrence_mode, calc_type FROM commission_rules WHERE program_id = ? AND scope_type = 'program_default' AND active = 1 AND country_codes_json IS NULL ORDER BY priority DESC LIMIT 1")
      .bind(program.id)
      .first<{ initial_rate_bps: number; recurrence_mode: string; calc_type: string | null }>();
    const branding = JSON.parse(program.branding_json || "{}") as { primaryColor?: string; heroHeadline?: string };
    return {
      id: program.id,
      slug: program.slug,
      name: program.name,
      currency: program.currency,
      cookieWindowDays: program.cookie_window_days,
      minPayoutMinor: program.min_payout_minor,
      autoApprove: program.auto_approve_affiliates === 1,
      mlmEnabled: program.mlm_enabled === 1,
      // Only a rate the program actually has: no default rule (or a flat one) advertises no percentage.
      defaultRatePct: rule && rule.calc_type !== "flat" ? (rule.initial_rate_bps ?? 0) / 100 : null,
      recurrenceMode: rule?.recurrence_mode ?? "recurring_lifetime",
      heroHeadline: branding.heroHeadline ?? `Partner with ${program.name} & earn recurring commissions`,
      theme: generateBrandThemeTokens(branding.primaryColor ?? "#5b6f00"),
    };
  }

  app.get("/portal/api/public-default", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // Only this workspace's own programs; with several, the answer lists them so the page can ask which one.
    const { program, problem } = await portalProgramFor(c, db, ctx, "");
    if (problem) return c.json({ error: problem.error }, problem.status);
    return c.json({ program: await formatPublicProgram(db, program) });
  });

  app.get("/portal/api/public/:slug", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // The path takes the program ID (canonical) or, for old links, its slug inside this workspace.
    const { program, problem } = await portalProgramFor(c, db, ctx, c.req.param("slug"));
    if (problem) return c.json({ error: problem.error }, problem.status);
    return c.json({ program: await formatPublicProgram(db, program) });
  });

  const handlePortalJoin = async (c: Context) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json()) as {
      programSlug?: string;
      programId?: string;
      displayName: string;
      email: string;
      password: string;
      referralHandle?: string;
      preferredHandle?: string;
      recruiterHandle?: string | null;
      preferredCouponCode?: string | null;
      applicationAnswers?: Record<string, string>;
    };
    if (!body.email || !body.password || body.password.length < 8) {
      return c.json({ error: { code: "weak_password", message: "Email and password (min 8 characters) required" } }, 400);
    }
    // The name is shown in emails to the brand and the partner: no links or domains.
    const displayNameError = partnerDisplayNameError(body.displayName);
    if (displayNameError) {
      return c.json(validationErrorBody([{ field: "displayName", message: displayNameError }]), 400);
    }
    if (validatePartnerSignup) {
      const signupGuard = await validatePartnerSignup({
        email: body.email,
        displayName: body.displayName ?? "",
        request: c.req.raw,
        ctx,
      });
      if (!signupGuard.ok) {
        return c.json(
          { error: { code: signupGuard.code, message: signupGuard.message } },
          signupGuard.status ?? 400,
        );
      }
    }
    const joinIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `portal_join:${ctx.orgId}:${joinIp}`, 15, 300_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many signup attempts; please try again shortly" } }, 429);
    }
    // `programId` is canonical; `programSlug` (deprecated) resolves only inside this workspace.
    const { program, problem } = await portalProgramFor(c, db, ctx, programRefFromInput(body));
    if (problem) return c.json({ error: problem.error }, problem.status);
    const targetCtx = await tenantContextForOrg(ports, c.req.raw, ctx, program.org_id);

    // Validate required custom signup fields if configured in program_guardrails
    const guardRow = await db
      .prepare("SELECT custom_signup_fields_json, default_locale, i18n_overrides_json, reapply_cooldown_days, require_business_email FROM program_guardrails WHERE program_id = ?")
      .bind(program.id)
      .first<{ custom_signup_fields_json: string; default_locale?: string | null; i18n_overrides_json?: string | null; reapply_cooldown_days?: number | null; require_business_email?: number | null }>()
      .catch(nullIfMissingSchema);
    if (guardRow?.custom_signup_fields_json) {
      try {
        const fields = JSON.parse(guardRow.custom_signup_fields_json) as Array<{
          key: string;
          label: string;
          required?: boolean;
        }>;
        const answers = body.applicationAnswers ?? {};
        for (const f of fields) {
          if (f.required && !String(answers[f.key] ?? "").trim()) {
            return c.json(
              { error: { code: "missing_required_field", message: `Required field missing: ${f.label}` } },
              400,
            );
          }
        }
      } catch {
        // ignore malformed custom_signup_fields_json
      }
    }

    const alreadyMember = await db
      .prepare(
        "SELECT id, status, rejected_at, created_at, password_hash, display_name, referral_handle, email, preferred_locale FROM affiliates WHERE org_id = ? AND program_id = ? AND normalized_email = ? LIMIT 1",
      )
      .bind(targetCtx.orgId, program.id, normalizeEmail(body.email))
      .first<{
        id: string;
        status?: string;
        rejected_at?: number | null;
        created_at: number;
        password_hash: string | null;
        display_name: string;
        referral_handle: string;
        email: string;
        preferred_locale: string | null;
      }>();
    // B2B programs can ask for a work email. Only new applicants are checked: partners approved
    // before the rule was switched on keep signing in with the address they have.
    if (!alreadyMember && guardRow?.require_business_email === 1 && isFreemailDomain(body.email.trim().split("@")[1])) {
      return c.json(
        {
          error: {
            code: "business_email_required",
            field: "email",
            message: "This program only accepts work email addresses. Please apply with your company email.",
          },
        },
        422,
      );
    }
    if (alreadyMember?.status === "rejected") {
      // Re-apply policy set by the merchant: null = after 30 days, 0 = immediately, -1 = never.
      const cooldownDays = guardRow?.reapply_cooldown_days ?? 30;
      const declinedAt = alreadyMember.rejected_at ?? alreadyMember.created_at;
      const reapplyAt = cooldownDays < 0 ? null : declinedAt + cooldownDays * 86_400_000;
      if (reapplyAt !== null && Date.now() >= reapplyAt) {
        // Only the owner of the original application can re-open it (their password), so a
        // stranger cannot take over or overwrite someone else's declined application.
        // Same per-account guess budget as sign-in, so this check can't be used to test passwords.
        if (!(await checkAuthRateLimit(db, `portal_join_acct:${targetCtx.orgId}:${body.email.trim().toLowerCase()}`, 30, 900_000))) {
          return c.json({ error: { code: "rate_limited", message: "Too many attempts for this account; please try again shortly" } }, 429);
        }
        const ownsApplication = alreadyMember.password_hash ? await verifyPassword(body.password, alreadyMember.password_hash) : false;
        if (!ownsApplication) {
          return c.json(
            {
              error: {
                code: "reapply_sign_in_required",
                message: "You can apply again. Use the password from your first application (or reset it) to send a new application.",
              },
            },
            409,
          );
        }
        const reNow = Date.now();
        const reFlags = await assessApplicantRisk(db, {
          orgId: targetCtx.orgId,
          programId: program.id,
          affiliateId: alreadyMember.id,
          email: body.email,
          ipSubnet: extractIpSubnet(c.req.header("cf-connecting-ip")),
          landingUrl: program.primary_landing_url,
        }).catch(() => [] as ApplicantRiskFlag[]);
        await db
          .prepare(
            "UPDATE affiliates SET status = 'pending', rejection_reason = NULL, application_answers_json = ?, risk_flags_json = ?, created_at = ? WHERE id = ? AND org_id = ? AND status = 'rejected'",
          )
          .bind(JSON.stringify(partnerSuppliedApplicationAnswers(body.applicationAnswers)), reFlags.length ? JSON.stringify(reFlags) : null, reNow, alreadyMember.id, targetCtx.orgId)
          .run();
        await service.writeAuditLog(db, targetCtx.orgId, "affiliate_user", alreadyMember.id, "affiliate.reapplied", "affiliate", alreadyMember.id, {
          previousDeclineAt: declinedAt,
          ...(reFlags.length ? { riskFlags: reFlags } : {}),
        });
        await announcePendingPartnerApplication(c, {
          db,
          service,
          ctx: targetCtx,
          program: { id: program.id, name: program.name },
          i18nOverridesJson: guardRow?.i18n_overrides_json ?? null,
          affiliateId: alreadyMember.id,
          displayName: alreadyMember.display_name,
          email: alreadyMember.email,
          referralHandle: alreadyMember.referral_handle,
          locale: normalizeLocale(alreadyMember.preferred_locale ?? guardRow?.default_locale),
          source: "reapply",
        });
        // Same answer as a new application (the password above proved who they are), so the portal
        // signs them in and shows the pending state instead of expecting a token that never comes.
        const reToken = await signPayloadToken(
          { sub: alreadyMember.id, orgId: targetCtx.orgId, programId: program.id, iat: reNow, scope: "portal_session", exp: reNow + 7 * 86_400_000 },
          secretRes.secret,
        );
        c.header(
          "Set-Cookie",
          `of_portal_sess=${reToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86_400}${new URL(c.req.url).protocol === "https:" ? "; Secure" : ""}`,
          { append: true },
        );
        return c.json(
          {
            affiliateId: alreadyMember.id,
            referralHandle: alreadyMember.referral_handle,
            status: "pending",
            parentAffiliateId: null,
            couponCode: null,
            token: reToken,
            reapplied: true,
            message: "Application re-submitted. We'll email you when the brand decides.",
          },
          201,
        );
      }
      if (reapplyAt !== null) {
        return c.json(
          {
            error: {
              code: "application_not_approved",
              message: `This email already applied to this program and was not approved. You can apply again after ${new Date(reapplyAt).toISOString().slice(0, 10)}. Sign in to see the brand's note.`,
              reapplyAfter: reapplyAt,
            },
          },
          409,
        );
      }
      // Re-apply rule: one application per email per program. The reason is only shown after sign-in
      // (never to an unauthenticated caller), so this cannot be used to read someone else's outcome.
      return c.json(
        {
          error: {
            code: "application_not_approved",
            message: "This email already applied to this program and was not approved. Sign in to see the brand's note, or contact the brand to be reconsidered.",
          },
        },
        409,
      );
    }
    if (alreadyMember) {
      return c.json(
        { error: { code: "already_registered", message: "An account with this email already belongs to this program — please sign in." } },
        409,
      );
    }

    // An account under this address in another program of the workspace is never mentioned here: brands are
    // separate to the applicant, and the answer would tell a stranger who works with whom. The new account is
    // its own one, with its own password, and stays unconnected to the other until the address is proven
    // (see verify-email/confirm, which drops a password the address owner may not have set).

    let parentAffiliateId: string | null = null;
    if (body.recruiterHandle && program.mlm_enabled === 1) {
      const parent = await db
        // The recruiter must be in the same mode as the new partner (a sandbox partner never recruits live).
        .prepare(
          "SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND LOWER(referral_handle) = LOWER(?) AND status = 'active'",
        )
        .bind(targetCtx.orgId, program.id, targetCtx.envMode, body.recruiterHandle.trim())
        .first<{ id: string }>();
      parentAffiliateId = parent?.id ?? null;
    }

    const now = Date.now();
    const id = createId("aff", now);
    const chosenHandle = await choosePartnerHandle(db, {
      program,
      typed: body.referralHandle || body.preferredHandle,
      fallback: body.displayName || body.email.split("@")[0],
      now,
    });
    if ("error" in chosenHandle) return c.json({ error: chosenHandle.error }, 400);
    const handle = chosenHandle.handle;
    const pwHash = await hashPassword(body.password);
    const defaultGroup = await db
      .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
      .bind(targetCtx.orgId, program.id)
      .first<{ id: string }>();

    const partnerLocale = resolveRequestLocale(
      c.req.raw,
      (body as { locale?: string }).locale ?? guardRow?.default_locale,
    ).locale;

    const preferredCouponNorm =
      body.preferredCouponCode && normalizeCouponCode(body.preferredCouponCode).length >= 3
        ? normalizeCouponCode(body.preferredCouponCode)
        : null;
    // 22 characters at most: approval may add a 2-character suffix, and codes are capped at 24.
    if (preferredCouponNorm && preferredCouponNorm.length > 22) {
      return c.json({ error: { code: "invalid_coupon_code", message: "Your preferred promo code can be at most 22 letters, digits, '-' or '_'." } }, 400);
    }
    // Another partner's code is refused up front (with a free suggestion) instead of being stored.
    if (preferredCouponNorm) {
      const takenErr = await preferredCouponCodeTakenError(db, {
        orgId: targetCtx.orgId,
        programId: program.id,
        envMode: targetCtx.envMode,
        code: preferredCouponNorm,
        now,
      });
      if (takenErr) return c.json({ error: takenErr }, 409);
    }

    await db
      .prepare(
        `INSERT INTO affiliates (
           id, org_id, program_id, env_mode, group_id, parent_affiliate_id, referral_handle,
           email, normalized_email, display_name, password_hash, status, application_answers_json,
           accepted_terms_version, preferred_locale, preferred_coupon_code, last_portal_ip_subnet, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        targetCtx.orgId,
        program.id,
        targetCtx.envMode,
        defaultGroup?.id ?? null,
        parentAffiliateId,
        handle,
        body.email.trim(),
        normalizeEmail(body.email),
        body.displayName.trim(),
        pwHash,
        JSON.stringify(partnerSuppliedApplicationAnswers(body.applicationAnswers)),
        program.terms_version ?? 1,
        partnerLocale,
        preferredCouponNorm,
        extractIpSubnet(c.req.header("cf-connecting-ip")),
        now,
      )
      .run();

    // A slug retired by an earlier link (or taken in another program) gets a suffix instead of failing.
    await insertDefaultReferralLink(db, {
      orgId: targetCtx.orgId,
      programId: program.id,
      affiliateId: id,
      slugBase: handle,
      destinationUrl: program.primary_landing_url,
      now,
    });

    // Auto-approval never applies to an applicant with a risk signal: they wait for a person,
    // and the merchant sees why in the review queue.
    const riskFlags = await assessApplicantRisk(db, {
      orgId: targetCtx.orgId,
      programId: program.id,
      affiliateId: id,
      email: body.email,
      ipSubnet: extractIpSubnet(c.req.header("cf-connecting-ip")),
      landingUrl: program.primary_landing_url,
    }).catch(() => [] as ApplicantRiskFlag[]);
    if (riskFlags.length > 0) {
      await db.prepare("UPDATE affiliates SET risk_flags_json = ? WHERE id = ?").bind(JSON.stringify(riskFlags), id).run();
    }
    const autoApproveNow = program.auto_approve_affiliates === 1 && riskFlags.length === 0;
    let coupon: CouponRow | null = null;
    if (autoApproveNow) {
      const approved = await service.approveAffiliate(db, targetCtx, id, new URL(c.req.url).origin);
      coupon = approved.autoCoupon;
    } else {
      await announcePendingPartnerApplication(c, {
        db,
        service,
        ctx: targetCtx,
        program: { id: program.id, name: program.name },
        i18nOverridesJson: guardRow?.i18n_overrides_json ?? null,
        affiliateId: id,
        displayName: body.displayName.trim(),
        email: body.email.trim(),
        referralHandle: handle,
        locale: partnerLocale,
        source: "portal",
      });
    }

    // The address is unproven until its owner clicks the emailed link. Until then this membership
    // cannot switch into other programs or act on the global Creator Passport.
    await sendPartnerEmailVerification(db, service, secretRes.secret, new URL(c.req.url).origin, {
      affiliateId: id,
      orgId: targetCtx.orgId,
      programId: program.id,
      email: body.email.trim(),
      locale: partnerLocale,
    }).catch(() => {});

    const token = await signPayloadToken(
      { sub: id, orgId: targetCtx.orgId, programId: program.id, iat: now, scope: "portal_session", exp: now + 7 * 86_400_000 },
      secretRes.secret,
    );
    const isHttpsJoin = new URL(c.req.url).protocol === "https:";
    c.header(
      "Set-Cookie",
      `of_portal_sess=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86_400}${isHttpsJoin ? "; Secure" : ""}`,
      { append: true },
    );

    return c.json(
      {
        affiliateId: id,
        // The canonical ID of the program joined (also when the request named it by its old slug).
        programId: program.id,
        referralHandle: handle,
        status: autoApproveNow ? "active" : "pending",
        parentAffiliateId,
        couponCode: coupon?.code ?? null,
        token,
      },
      201,
    );
  };

  app.post("/portal/api/join", handlePortalJoin);
  app.post("/portal/api/register", handlePortalJoin);

  /**
   * A new partner's referral handle. One they typed must not impersonate the brand or the platform; one
   * derived from their name or email silently falls back to a neutral generated handle instead. A handle
   * someone else has gets a suffix.
   */
  async function choosePartnerHandle(
    db: D1Database,
    input: { program: ProgramRow; typed: string | null | undefined; fallback: string | null | undefined; now: number },
  ): Promise<{ handle: string } | { error: { code: "handle_not_allowed"; message: string; field: "referralHandle" } }> {
    const { program, now } = input;
    const typed = typeof input.typed === "string" ? input.typed : "";
    let rawHandle = (typed || input.fallback || "creator")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 18);
    const policyError = rawHandle
      ? partnerSlugPolicyError(rawHandle, brandTermsFor(program.name, program.primary_landing_url), {
          protectedTerms: parseProtectedSlugTerms((program as { protected_slug_terms_json?: string | null }).protected_slug_terms_json),
        })
      : null;
    if (policyError && typed) return { error: { code: "handle_not_allowed", message: policyError, field: "referralHandle" } };
    if (policyError) rawHandle = `creator_${now.toString(36).slice(-5)}`;
    const taken =
      (await db
        .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode IN ('live', 'test') AND referral_handle = ?")
        .bind(program.org_id, program.id, rawHandle)
        .first()) ?? (await isReservedPartnerHandle(db, program.org_id, program.id, rawHandle));
    return { handle: taken ? `${rawHandle}_${now.toString(36).slice(-3)}` : rawHandle || `creator_${now.toString(36).slice(-4)}` };
  }

  // ---------------------------------------------------------------------------------------------
  // Partner self-service account: data export (GDPR Art. 15/20), leave program, erase personal data.
  // Every query is keyed on the session's own affiliate id + org; nothing here accepts an id from
  // the caller, so one partner can never read or change another partner's records.
  // ---------------------------------------------------------------------------------------------
  const readOwnOutstandingBalance = async (db: D1Database, aff: AffiliateRow) => {
    const affEnv = aff.env_mode === "test" ? "test" : "live";
    const [bal, openReq, nextRelease] = await Promise.all([
      db
        .prepare(
          "SELECT COALESCE(pending_minor, 0) AS pending_minor, COALESCE(payable_minor, 0) AS payable_minor, COALESCE(locked_minor, 0) AS locked_minor FROM affiliate_balances_projection WHERE affiliate_id = ? AND env_mode = ?",
        )
        .bind(aff.id, affEnv)
        .first<{ pending_minor: number; payable_minor: number; locked_minor: number }>()
        .catch(nullIfMissingSchema),
      db
        .prepare("SELECT id FROM payout_requests WHERE affiliate_id = ? AND status IN ('requested', 'locked_in_batch', 'held_missing_tax') LIMIT 1")
        .bind(aff.id)
        .first<{ id: string }>()
        .catch(nullIfMissingSchema),
      db
        .prepare("SELECT MIN(matures_at) AS next_release_at FROM commissions WHERE affiliate_id = ? AND org_id = ? AND status = 'pending'")
        .bind(aff.id, aff.org_id)
        .first<{ next_release_at: number | null }>()
        .catch(() => null),
    ]);
    const pendingMinor = Math.max(0, bal?.pending_minor ?? 0);
    const payableMinor = Math.max(0, bal?.payable_minor ?? 0);
    const lockedMinor = Math.max(0, bal?.locked_minor ?? 0);
    return {
      pendingMinor,
      payableMinor,
      lockedMinor,
      /** Paid out before a refund took it back, and not earned back since. */
      unrecoveredMinor: Math.max(0, -(bal?.payable_minor ?? 0)),
      hasOpenPayoutRequest: Boolean(openReq),
      nextReleaseAt: nextRelease?.next_release_at ?? null,
      outstanding: pendingMinor + payableMinor + lockedMinor > 0 || Boolean(openReq),
    };
  };

  const outstandingBalanceResponse = (
    c: Context,
    currency: string,
    outstanding: Awaited<ReturnType<typeof readOwnOutstandingBalance>>,
    canGiveUpBalance = false,
  ) =>
    c.json(
      {
        error: {
          code: "balance_outstanding",
          message:
            "You still have earnings with this brand. Cash out your payable balance and wait for pending earnings to be released (or paid) first, so nothing is forfeited.",
          currency,
          pendingMinor: outstanding.pendingMinor,
          payableMinor: outstanding.payableMinor,
          lockedMinor: outstanding.lockedMinor,
          hasOpenPayoutRequest: outstanding.hasOpenPayoutRequest,
          nextReleaseAt: outstanding.nextReleaseAt,
          // The rest is under the payout minimum: erasing works with `giveUpBalance: true`.
          canGiveUpBalance,
        },
      },
      409,
    );

  // Partner email settings. Optional categories only; security and money emails are always sent.
  // Each program is its own brand to the partner, so a change here is about this program's emails only.
  app.get("/portal/api/email-preferences", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const row = await db
      .prepare("SELECT email_prefs_json FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(portalAuth.affiliate.id, portalAuth.affiliate.org_id)
      .first<{ email_prefs_json: string | null }>();
    return c.json({
      preferences: parseEmailPreferences(row?.email_prefs_json ?? null, PARTNER_EMAIL_CATEGORIES),
      earningsMinMinor: parseEarningsAlertMinimum(row?.email_prefs_json ?? null),
      categories: PARTNER_EMAIL_CATEGORIES.map((id) => ({ id, label: EMAIL_CATEGORY_LABELS[id] })),
      alwaysSent: ["sign-in and password", "payout destination changes", "failed payouts", "tax forms", "clawbacks"],
    });
  });

  app.put("/portal/api/email-preferences", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const body = (await c.req.json().catch(() => ({}))) as { preferences?: unknown; earningsMinMinor?: unknown };
    let earningsMinMinor: number | null | undefined;
    if (body.earningsMinMinor !== undefined) {
      if (body.earningsMinMinor === null || body.earningsMinMinor === 0) earningsMinMinor = null;
      else if (typeof body.earningsMinMinor === "number" && Number.isSafeInteger(body.earningsMinMinor) && body.earningsMinMinor > 0 && body.earningsMinMinor <= 100_000_000) {
        earningsMinMinor = body.earningsMinMinor;
      } else {
        return c.json(validationErrorBody([{ field: "earningsMinMinor", message: "Use a whole amount in minor units (0 to email every commission)" }]), 400);
      }
    }
    const current = await db
      .prepare("SELECT email_prefs_json FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(portalAuth.affiliate.id, portalAuth.affiliate.org_id)
      .first<{ email_prefs_json: string | null }>();
    const next = mergeEmailPreferences(current?.email_prefs_json ?? null, body.preferences, PARTNER_EMAIL_CATEGORIES);
    const aff = portalAuth.affiliate as { id: string; org_id: string; program_id: string; email: string; email_verified_at?: number | null };
    await db
      .prepare("UPDATE affiliates SET email_prefs_json = ? WHERE id = ? AND org_id = ?")
      .bind(serializeEmailPreferences(current?.email_prefs_json ?? null, next, earningsMinMinor), aff.id, aff.org_id)
      .run();
    // A partner who proved the address may turn back on emails they stopped from an email link — but
    // only when the partner signed in themselves: a session the brand's server signed in, a "view as"
    // preview, a connected app or a team member must never undo the partner's own unsubscribe.
    const prefClaims = (portalAuth.claims ?? {}) as {
      mintedBy?: string;
      impersonatedBy?: string;
      oauthScopes?: unknown;
      jti?: string;
      teamMemberId?: string;
    };
    const partnerSignedInThemselves =
      !prefClaims.mintedBy && !prefClaims.impersonatedBy && !Array.isArray(prefClaims.oauthScopes) && !prefClaims.jti && !prefClaims.teamMemberId;
    if (aff.email_verified_at != null && partnerSignedInThemselves) {
      const asked = body.preferences && typeof body.preferences === "object" ? (body.preferences as Record<string, unknown>) : {};
      const turnedOn = PARTNER_EMAIL_CATEGORIES.filter((cat) => asked[cat] === true && next[cat] === true);
      for (const cat of turnedOn) {
        await allowEmailAgain(db, { orgId: aff.org_id, email: aff.email.trim().toLowerCase(), category: cat }, aff.program_id);
      }
    }
    const saved = earningsMinMinor === undefined ? parseEarningsAlertMinimum(current?.email_prefs_json ?? null) : earningsMinMinor ?? 0;
    return c.json({ ok: true, preferences: next, earningsMinMinor: saved });
  });

  // One-click unsubscribe from the footer link. GET shows a confirmation button (so link scanners
  // never unsubscribe anyone); POST (the button, or a mail client's RFC 8058 one-click) applies it.
  const handleEmailUnsubscribe = async (c: Context) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    const requestLocale = resolveRequestLocale(c.req.raw).locale;
    if (!secretRes.ok) return c.html(renderEmailOptOutPage({ kind: "unavailable" }, requestLocale), 400);
    const token = c.req.query("token") ?? "";
    const claims = await verifyPayloadToken<{ orgId: string; programId?: string; email?: string; affiliateId?: string; category: string }>(
      token,
      secretRes.secret,
      { expectedScope: EMAIL_UNSUBSCRIBE_TOKEN_SCOPE },
    );
    if (!claims || typeof claims.orgId !== "string" || !isPartnerEmailCategory(claims.category)) {
      return c.html(renderEmailOptOutPage({ kind: "expired" }, requestLocale), 400);
    }
    const category = claims.category;
    // The link was signed for one address in one workspace (links sent before that name a membership).
    let optOutEmail = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    if (!optOutEmail && typeof claims.affiliateId === "string") {
      const legacy = await db
        .prepare("SELECT email FROM affiliates WHERE id = ? AND org_id = ?")
        .bind(claims.affiliateId, claims.orgId)
        .first<{ email: string }>();
      optOutEmail = legacy?.email?.trim().toLowerCase() ?? "";
    }
    if (!optOutEmail.includes("@")) return c.html(renderEmailOptOutPage({ kind: "expired" }, requestLocale), 400);
    const memberships = (
      await db
        .prepare(
          `SELECT a.id, a.program_id, a.email_prefs_json, a.preferred_locale, p.name AS program_name
           FROM affiliates a JOIN programs p ON p.id = a.program_id
           WHERE +a.org_id = ? AND LOWER(a.email) = ? ORDER BY a.created_at ASC, a.id ASC LIMIT 200`,
        )
        .bind(claims.orgId, optOutEmail)
        .all<{ id: string; program_id: string; email_prefs_json: string | null; preferred_locale: string | null; program_name: string }>()
    ).results;
    // Links in emails sent before opt-outs were kept per program name none: they stop every program, as the
    // page they used to open did.
    const linkProgramId = typeof claims.programId === "string" && claims.programId ? claims.programId : null;
    const programs = (
      await db
        .prepare("SELECT id, name FROM programs WHERE org_id = ? AND (status != 'archived' OR id = ?) ORDER BY created_at ASC LIMIT 200")
        .bind(claims.orgId, linkProgramId)
        .all<{ id: string; name: string }>()
    ).results;
    const own = memberships.find((m) => m.program_id === linkProgramId) ?? memberships[0];
    const separate = await programsKeptSeparate(claims.orgId);
    const locale = own?.preferred_locale || requestLocale;
    const brandName = linkProgramId
      ? (programs.find((p) => p.id === linkProgramId)?.name ?? "Partner Program")
      : ((names) => (separate && names.length > 1 ? "" : names.join(", ")))([...new Set(memberships.map((m) => m.program_name))]) || "Partner Program";
    const canChooseAll = Boolean(linkProgramId) && programs.length > 1 && !separate;
    if (c.req.method === "GET") {
      return c.html(renderEmailOptOutPage({ kind: "ask", brandName, category, canChooseAll }, locale));
    }
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const scopeProgramId = form.scope === "all" && canChooseAll ? null : linkProgramId;
    // Opening the emailed link proves the person reads this mailbox, so the opt-out is kept for the
    // address itself and always applies, whatever memberships exist under it.
    await recordEmailOptOut(db, { orgId: claims.orgId, email: optOutEmail, category }, scopeProgramId);
    // The memberships it covers show the change in their portal settings too.
    for (const m of memberships) {
      if (scopeProgramId && m.program_id !== scopeProgramId) continue;
      const next = mergeEmailPreferences(m.email_prefs_json, { [category]: false }, PARTNER_EMAIL_CATEGORIES);
      await db
        .prepare("UPDATE affiliates SET email_prefs_json = ? WHERE id = ? AND org_id = ?")
        .bind(serializeEmailPreferences(m.email_prefs_json, next), m.id, claims.orgId)
        .run();
    }
    return c.html(renderEmailOptOutPage({ kind: scopeProgramId ? "done_program" : "done_all", brandName, category, canChooseAll }, locale));
  };
  app.get("/portal/api/email-preferences/unsubscribe", handleEmailUnsubscribe);
  app.post("/portal/api/email-preferences/unsubscribe", handleEmailUnsubscribe);

  app.get("/portal/api/account/export", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const aff = portalAuth.affiliate;
    const exportClaims = portalAuth.claims;
    // Same rule as GET /portal/api/postback: only the partner signed in themselves sees the full URL.
    const postbackHidden = Boolean(
      exportClaims.impersonatedBy || exportClaims.mintedBy || Array.isArray(exportClaims.oauthScopes) || exportClaims.jti,
    );
    if (!(await checkAuthRateLimit(db, `portal_export:${aff.id}`, 10, 3_600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many exports; please try again in an hour" } }, 429);
    }
    const all = <T,>(sql: string, ...binds: unknown[]) =>
      db
        .prepare(sql)
        .bind(...binds)
        .all<T>()
        .then((r) => r.results)
        .catch(() => [] as T[]);
    const [program, links, coupons, commissions, conversions, payoutItems, payoutRequests, taxProfile, contracts, deliverables, deals, campaignApplications, messages, postbackRows, teamMembers] =
      await Promise.all([
        db.prepare("SELECT id, name, slug, currency FROM programs WHERE id = ? AND org_id = ?").bind(aff.program_id, aff.org_id).first().catch(() => null),
        all("SELECT id, short_slug, destination_url, link_mode, created_at FROM referral_links WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC", aff.id, aff.org_id),
        all("SELECT id, code, status, buyer_discount_label, redeemed_count, created_at FROM coupons WHERE affiliate_id = ? AND +org_id = ? ORDER BY created_at DESC", aff.id, aff.org_id),
        all("SELECT id, conversion_id, commission_tier, currency, amount_minor, status, matures_at, created_at FROM commissions WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 5000", aff.id, aff.org_id),
        // Privacy-safe: order reference, channel, amount and status only; never the buyer's identity.
        all("SELECT id, external_order_id, channel, event_kind, net_basis_amount_minor, status, created_at FROM conversions WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 5000", aff.id, aff.org_id),
        all("SELECT id, amount_minor, currency, payout_rail, status, created_at FROM payout_items WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 5000", aff.id, aff.org_id),
        all("SELECT id, requested_amount_minor as amount_minor, currency, status, destination_summary, requested_at FROM payout_requests WHERE affiliate_id = ? AND +org_id = ? ORDER BY requested_at DESC LIMIT 1000", aff.id, aff.org_id),
        db.prepare("SELECT * FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?").bind(aff.id, aff.org_id).first<Record<string, unknown>>().catch(() => null),
        all("SELECT contract_id, signer_full_name, accepted_at FROM partner_contract_acceptances WHERE affiliate_id = ? AND org_id = ?", aff.id, aff.org_id),
        all("SELECT id, campaign_id, platform, content_url, status, submitted_at FROM creator_deliverables WHERE affiliate_id = ? ORDER BY submitted_at DESC", aff.id),
        all("SELECT id, company_name, prospect_email, estimated_value_minor, currency, status, created_at FROM deal_registrations WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC", aff.id, aff.org_id),
        all("SELECT campaign_id, status FROM creator_campaign_applications WHERE affiliate_id = ?", aff.id),
        all("SELECT id, sender, body, created_at, read_at FROM partner_messages WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at ASC LIMIT 5000", aff.id, aff.org_id),
        all<{ url_template: string; updated_at: number }>("SELECT url_template, updated_at FROM partner_postbacks WHERE affiliate_id = ? AND org_id = ?", aff.id, aff.org_id),
        all("SELECT email, status, invited_at, accepted_at FROM partner_team_members WHERE affiliate_id = ? AND +org_id = ?", aff.id, aff.org_id),
      ]);
    const decrypted = aff.payout_details_encrypted
      ? await decryptField(aff.payout_details_encrypted, secretRes.secret, { orgId: aff.org_id, purpose: "affiliates.payout_details_encrypted" })
      : null;
    let applicationAnswers: unknown = {};
    try {
      applicationAnswers = JSON.parse(aff.application_answers_json || "{}");
    } catch {
      applicationAnswers = {};
    }
    c.header("Content-Disposition", `attachment; filename="openfiliate-partner-data-${aff.id}.json"`);
    c.header("Cache-Control", "no-store");
    return c.json({
      exportedAt: new Date().toISOString(),
      format: "openfiliate.partner_export.v1",
      profile: {
        id: aff.id,
        email: aff.email,
        displayName: aff.display_name,
        referralHandle: aff.referral_handle,
        status: aff.status,
        preferredLocale: aff.preferred_locale ?? null,
        createdAt: aff.created_at,
        approvedAt: (aff as { approved_at?: number | null }).approved_at ?? null,
        applicationAnswers,
        payoutMethodType: aff.payout_method_type ?? null,
        // Masked: an export file must not become a way to lift full bank or wallet details.
        payoutDestinationMasked: maskPayoutDestination(decrypted),
      },
      program,
      links,
      coupons,
      commissions,
      conversions,
      payoutItems,
      // Masked, like the payout destination above.
      payoutRequests: (payoutRequests as Array<Record<string, unknown>>).map((r) => ({
        ...r,
        destination_summary: maskPayoutDestination(typeof r.destination_summary === "string" ? r.destination_summary : null),
      })),
      taxProfile: taxProfileForSession(taxProfile, exportClaims),
      contractAcceptances: contracts,
      messages,
      postback: postbackRows[0]
        ? {
            url: postbackHidden
              ? (() => {
                  try {
                    return `https://${new URL(postbackRows[0].url_template.replace(/\{[^}]*\}/g, "x")).host}/…`;
                  } catch {
                    return "https://?/…";
                  }
                })()
              : postbackRows[0].url_template,
            updatedAt: postbackRows[0].updated_at,
          }
        : null,
      teamMembers,
      deliverables,
      dealRegistrations: deals,
      campaignApplications,
    });
  });

  const handlePortalLeaveOrErase = (mode: "leave" | "erase") => async (c: Context) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { affiliate: aff, claims } = portalAuth;
    if ((claims as { impersonatedBy?: string }).impersonatedBy) {
      return c.json(
        { error: { code: "impersonated_session_forbidden", message: "Only the partner can leave a program or erase their data; a team preview session cannot." } },
        403,
      );
    }
    if (!(await checkAuthRateLimit(db, `portal_${mode}:${aff.id}`, 5, 3_600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many attempts; please try again later" } }, 429);
    }
    const body = (await c.req.json().catch(() => ({}))) as { confirmEmail?: string; reason?: string; giveUpBalance?: boolean };
    // Typed confirmation: a destructive action must be an explicit act by the account owner.
    if ((body.confirmEmail ?? "").trim().toLowerCase() !== aff.email.trim().toLowerCase()) {
      return c.json(
        { error: { code: "confirmation_required", message: "Type your account email to confirm.", field: "confirmEmail" } },
        400,
      );
    }
    if (aff.status === "banned_fraud") {
      return c.json({ error: { code: "account_suspended", message: "This account is under review. Contact the brand team." } }, 403);
    }
    // Leaving must not turn a brand pause into "left the program" (which unlocks withdrawals and
    // replaces the brand's note). Erasing personal data stays available either way.
    if (mode === "leave" && aff.status === "paused" && !isPartnerWhoLeftProgram(aff as { left_program_at?: number | null })) {
      return c.json({ error: { code: "paused_by_brand", message: "Your account is paused by the brand. Message them to resolve it." } }, 409);
    }
    const program = await db
      .prepare("SELECT id, name, currency FROM programs WHERE id = ? AND org_id = ?")
      .bind(aff.program_id, aff.org_id)
      .first<{ id: string; name: string; currency: string | null }>();
    const outstanding = await readOwnOutstandingBalance(db, aff);
    // Earnings under the payout minimum can't be cashed out while active, so they must not lock the partner
    // in: they may leave (and then withdraw that amount, whatever the minimum), or erase their data after
    // saying they give it up.
    const belowMinimumOnly =
      outstanding.outstanding &&
      outstanding.pendingMinor === 0 &&
      outstanding.lockedMinor === 0 &&
      !outstanding.hasOpenPayoutRequest &&
      outstanding.payableMinor < (await service.resolvePayoutSettings(db, aff.org_id, aff.program_id)).minPayoutMinor;
    const givenUp = mode === "erase" && belowMinimumOnly && body.giveUpBalance === true ? outstanding.payableMinor : 0;
    if (outstanding.outstanding && !(mode === "leave" && belowMinimumOnly) && !givenUp) {
      return outstandingBalanceResponse(c, program?.currency ?? "USD", outstanding, mode === "erase" && belowMinimumOnly);
    }
    // A partner who owes the brand can leave too, but the brand is told how much stays unrecovered.
    const owed = outstanding.unrecoveredMinor > 0 ? { unrecoveredMinor: outstanding.unrecoveredMinor, currency: program?.currency ?? "USD" } : {};

    const now = Date.now();
    const affEnv: "live" | "test" = aff.env_mode === "test" ? "test" : "live";
    const targetCtx = await tenantContextForOrg(ports, c.req.raw, ctx, aff.org_id, affEnv);
    const reason = String(body.reason ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300);
    if (mode === "erase") {
      await service.gdprEraseAffiliate(db, targetCtx, aff.id);
    } else {
      const activeCoupons = (
        await db
          .prepare("SELECT * FROM coupons WHERE affiliate_id = ? AND org_id = ? AND status = 'active'")
          .bind(aff.id, aff.org_id)
          .all<CouponRow>()
      ).results;
      await db.batch([
        db
          .prepare(
            "UPDATE affiliates SET status = 'paused', paused_at = ?, left_program_at = ?, rejection_reason = ? WHERE id = ? AND org_id = ? AND status != 'banned_fraud' AND (status != 'paused' OR left_program_at IS NOT NULL)",
          )
          .bind(now, now, reason ? `Partner left the program: ${reason}` : "Partner left the program", aff.id, aff.org_id),
        db.prepare("UPDATE coupons SET status = 'paused', updated_at = ? WHERE affiliate_id = ? AND org_id = ? AND status = 'active'").bind(now, aff.id, aff.org_id),
        // Leaving ends any retainer: no further instalments.
        db.prepare("UPDATE partner_retainers SET status = 'ended' WHERE affiliate_id = ? AND +org_id = ? AND status = 'active'").bind(aff.id, aff.org_id),
      ]);
      const couponDO = service.getCouponDO(aff.org_id, aff.program_id, affEnv);
      for (const cpn of activeCoupons) {
        await couponDO
          .upsertCouponQuota({
            code: cpn.code,
            couponId: cpn.id,
            affiliateId: cpn.affiliate_id,
            status: "paused",
            maxRedemptions: cpn.max_redemptions,
            redeemedCount: cpn.redeemed_count,
            newCustomersOnly: cpn.new_customers_only === 1,
            expiresAt: cpn.expires_at,
            rewardPayload: {},
          })
          .catch(() => {});
      }
    }
    await service
      .writeAuditLog(db, aff.org_id, "affiliate", aff.id, mode === "erase" ? "affiliate.self_erased" : "affiliate.left_program", "affiliate", aff.id, {
        ...(reason ? { reason } : {}),
        ...owed,
        ...(givenUp ? { givenUpMinor: givenUp, currency: program?.currency ?? "USD" } : {}),
      })
      .catch(() => {});
    await service
      .emitOutboundEvent(db, targetCtx, aff.program_id, "affiliate.left", {
        affiliateId: aff.id,
        referralHandle: mode === "erase" ? null : aff.referral_handle,
        dataErased: mode === "erase",
        reason: reason || null,
        ...owed,
      })
      .catch(() => {});
    await service
      .getLiveDO(aff.org_id)
      .broadcastEvent({
        id: createId("evt", now),
        type: "affiliate.left",
        envMode: affEnv,
        programId: aff.program_id,
        timestamp: now,
        summary:
          (mode === "erase" ? "A partner left the program and erased their personal data" : `@${aff.referral_handle} left the program`) +
          (owed.unrecoveredMinor ? ` owing ${minorToDecimalString(owed.unrecoveredMinor, owed.currency)} ${owed.currency}` : ""),
        payload: {
          affiliateId: aff.id,
          referralHandle: mode === "erase" ? null : aff.referral_handle,
          owedMinor: owed.unrecoveredMinor ?? null,
          currency: owed.currency ?? null,
        },
      })
      .catch(() => {});
    if (mode === "erase") {
      const securePart = new URL(c.req.url).protocol === "https:" ? "; Secure" : "";
      c.header("Set-Cookie", `of_portal_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`, { append: true });
    }
    return c.json({
      ok: true,
      status: "paused",
      left: true,
      dataErased: mode === "erase",
      programName: program?.name ?? null,
    });
  };
  app.post("/portal/api/account/leave", handlePortalLeaveOrErase("leave"));
  app.post("/portal/api/account/erase", handlePortalLeaveOrErase("erase"));

  // Switch between multiple joined brand programs using an authenticated portal session
  app.post("/portal/api/switch-program", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret, {
      allowPausedRead: true,
      allowReadScopeMutation: true,
    });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    // A brand preview (or a team member) is bound to the one membership it was opened for: switching
    // would mint a full partner session for another membership.
    if (portalAuth.claims.impersonatedBy || portalAuth.claims.teamMemberId) {
      return c.json({ error: { code: "impersonated_session_forbidden", message: "Switching programs isn't available in a preview or team session." } }, 403);
    }
    const currentAff = portalAuth.affiliate;
    // Memberships are linked by email string, so the caller must have PROVEN control of that
    // address. Otherwise anyone could self-register in an open program under a victim's email and
    // switch straight into the victim's other memberships (balances, payout destination).
    const curVerified = await db
      .prepare("SELECT email_verified_at FROM affiliates WHERE id = ? AND org_id = ? LIMIT 1")
      .bind(currentAff.id, currentAff.org_id)
      .first<{ email_verified_at: number | null }>();
    if (!curVerified?.email_verified_at) {
      return c.json(
        {
          error: {
            code: "email_verification_required",
            message: "Verify your email address before switching between programs. Use the verification link we emailed you, or request a new one.",
          },
        },
        403,
      );
    }

    const body = (await c.req.json()) as { affiliateId: string };
    const targetAff = await db
      .prepare(
        `SELECT a.id, a.org_id, a.program_id, a.email, a.status, a.totp_enabled_at, p.name as program_name, p.slug as program_slug
         FROM affiliates a
         JOIN programs p ON p.id = a.program_id
         WHERE a.id = ? AND a.org_id = ? AND LOWER(a.email) = LOWER(?)`,
      )
      .bind(body.affiliateId, currentAff.org_id, currentAff.email)
      .first<{
        id: string;
        org_id: string;
        program_id: string;
        email: string;
        status: string;
        totp_enabled_at: number | null;
        program_name: string;
        program_slug: string;
      }>();
    if (!targetAff) {
      return c.json({ error: { code: "forbidden", message: "Target program membership not linked to your email in this workspace" } }, 403);
    }
    // A domain bound to one program shows that program only; the partner's others open on their own address. In a
    // workspace that keeps its programs separate every program does.
    const switchBound = await boundPortalProgram(c.req.raw);
    if ((switchBound && targetAff.program_id !== switchBound) || (await programsKeptSeparate(currentAff.org_id))) {
      return c.json({ error: { code: "forbidden", message: "Target program membership not linked to your email in this workspace" } }, 403);
    }
    if (targetAff.status === "banned_fraud" || targetAff.status === "rejected") {
      return c.json({ error: { code: "account_suspended", message: "Target partner membership is suspended" } }, 403);
    }
    if (portalAuth.claims.programScoped && targetAff.program_id !== portalAuth.claims.programId) {
      return c.json(
        { error: { code: "forbidden_program_scope", message: "This OAuth grant is restricted to a single program" } },
        403,
      );
    }

    const nowSw = Date.now();
    // A connected app's token (OAuth grant or AI-assistant token) keeps its original expiry, so
    // switching programs can never extend it.
    const claimsAny = portalAuth.claims as typeof portalAuth.claims & { mcpToken?: string };
    const isConnectedAppToken = Boolean(claimsAny.jti || Array.isArray(claimsAny.oauthScopes) || claimsAny.mcpToken);
    if (isConnectedAppToken && typeof claimsAny.exp !== "number") {
      return c.json({ error: { code: "session_expired", message: "This connected app's access has no expiry; reconnect it." } }, 401);
    }
    const preservedExp = isConnectedAppToken ? (claimsAny.exp as number) : nowSw + 7 * 86_400_000;
    // Two-factor sign-in carries over only when this session proved it (issued after 2FA was last turned
    // on) and the target membership shares that 2FA: turning it on applies one authenticator to every
    // membership under the same verified email in the workspace (same `totp_enabled_at`). A membership
    // with its own, separate 2FA asks for its own code.
    const sourceMfaProven =
      portalAuth.claims.mfa === true &&
      Boolean(currentAff.totp_enabled_at) &&
      typeof portalAuth.claims.iat === "number" &&
      portalAuth.claims.iat >= Number(currentAff.totp_enabled_at);
    const carryMfa =
      sourceMfaProven && Boolean(targetAff.totp_enabled_at) && Number(targetAff.totp_enabled_at) === Number(currentAff.totp_enabled_at);
    const nextToken = await signPayloadToken(
      {
        sub: targetAff.id,
        orgId: targetAff.org_id,
        programId: targetAff.program_id,
        iat: nowSw,
        scope: "portal_session",
        exp: preservedExp,
        ...(portalAuth.claims.jti ? { jti: portalAuth.claims.jti } : {}),
        ...(Array.isArray(portalAuth.claims.oauthScopes) ? { oauthScopes: portalAuth.claims.oauthScopes } : {}),
        ...(portalAuth.claims.programScoped ? { programScoped: true } : {}),
        ...(claimsAny.mcpToken ? { mcpToken: claimsAny.mcpToken } : {}),
        ...(carryMfa ? { mfa: true } : {}),
      },
      signingSecret,
    );
    if (!isConnectedAppToken) {
      const isHttpsSw = new URL(c.req.url).protocol === "https:";
      const maxAgeSw = Math.max(60, Math.round((preservedExp - nowSw) / 1000));
      c.header(
        "Set-Cookie",
        `of_portal_sess=${nextToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSw}${isHttpsSw ? "; Secure" : ""}`,
        { append: true },
      );
    }
    return c.json({
      token: nextToken,
      affiliateId: targetAff.id,
      programId: targetAff.program_id,
      programName: targetAff.program_name,
      programSlug: targetAff.program_slug,
      orgId: targetAff.org_id,
    });
  });

  // Portal Self-Service: Claim Custom Coupon Handle, Create Deep Link, Update Payout Settings
  /**
   * Rules for a promo code a partner picks themselves: no brand-like, reserved or protected words, and
   * never a code the merchant already runs in Stripe or in a connected store such as Shopify (their own
   * sale code, e.g. STAFF50), since every customer who used it would then be credited to that partner,
   * and never a code another program of the workspace uses. If Stripe or the store can't be asked, the
   * code is refused.
   */
  async function partnerChosenCouponCodeError(
    db: D1Database,
    service: OpenFiliateService,
    orgId: string,
    programId: string,
    code: string,
    envMode: "live" | "test" = "live",
  ): Promise<{ status: 400 | 409 | 502; code: string; message: string } | null> {
    const codeProg = await db
      .prepare("SELECT name, primary_landing_url, protected_slug_terms_json FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, orgId)
      .first<{ name: string; primary_landing_url: string | null; protected_slug_terms_json: string | null }>()
      .catch(() => null);
    const policyError = partnerSlugPolicyError(code, brandTermsFor(codeProg?.name, codeProg?.primary_landing_url), {
      protectedTerms: parseProtectedSlugTerms(codeProg?.protected_slug_terms_json),
    });
    if (policyError) return { status: 400, code: "coupon_code_not_allowed", message: policyError };
    if (await isHousePromoCode(db, orgId, programId, code)) {
      return { status: 409, code: "coupon_taken", message: `Code ${code} is already in use. Please choose a different code.` };
    }
    const stripeLookup = await service.lookupStripePromotionCode(db, orgId, programId, code);
    if (stripeLookup === "exists") {
      return { status: 409, code: "coupon_taken", message: `Code ${code} is already in use. Please choose a different code.` };
    }
    if (stripeLookup === "error") {
      return { status: 502, code: "stripe_unavailable", message: "We couldn't check this code with Stripe right now. Please try again in a moment." };
    }
    if (await couponCodeInOtherProgram(db, { orgId, programId, envMode }, code)) {
      return { status: 409, code: "coupon_taken", message: `Code ${code} is already in use. Please choose a different code.` };
    }
    const storeLookup = await service.lookupStoreDiscountCode(orgId, programId, code, envMode);
    if (storeLookup === "exists") {
      return { status: 409, code: "coupon_taken", message: `Code ${code} is already in use. Please choose a different code.` };
    }
    if (storeLookup === "error") {
      return { status: 502, code: "store_unavailable", message: "We couldn't check this code with the store right now. Please try again in a moment." };
    }
    return null;
  }

  app.post("/portal/api/claim-coupon", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: affCheck } = portalAuth;
    if (affCheck.status !== "active") {
      return c.json(
        { error: { code: "affiliate_not_active", message: "Your partner application must be approved before claiming promo codes." } },
        403,
      );
    }

    const affEnv: "live" | "test" = affCheck.env_mode === "test" ? "test" : "live";
    const body = ((await c.req.json().catch(() => null)) ?? {}) as { code?: unknown };
    const code = normalizeCouponCode(typeof body.code === "string" ? body.code : "");
    // Same limit as the coupon service (3–24), so a valid-looking code never fails later with a 500.
    if (code.length < 3 || code.length > 24) {
      return c.json({ error: { code: "invalid_coupon_code", message: "Promo code must be between 3 and 24 characters" } }, 400);
    }
    const [existing, activeCountRow, guardRow] = await Promise.all([
      db
        .prepare("SELECT id FROM coupons WHERE org_id = ? AND program_id = ? AND env_mode = ? AND code = ?")
        .bind(claims.orgId, claims.programId, affEnv, code)
        .first(),
      db
        .prepare("SELECT COUNT(*) as cnt FROM coupons WHERE org_id = ? AND affiliate_id = ? AND COALESCE(is_safelink, 0) = 0 AND status = 'active'")
        .bind(claims.orgId, claims.sub)
        .first<{ cnt: number }>(),
      db
        .prepare("SELECT buyer_discount_label FROM program_guardrails WHERE program_id = ?")
        .bind(claims.programId)
        .first<{ buyer_discount_label: string | null }>()
        .catch(() => null),
    ]);
    if (existing) {
      return c.json({ error: { code: "coupon_taken", message: `Code ${code} is already claimed` } }, 409);
    }
    if ((activeCountRow?.cnt ?? 0) >= 5) {
      return c.json(
        { error: { code: "coupon_limit_reached", message: "Maximum of 5 active custom promo codes per partner reached" } },
        429,
      );
    }
    const codeErr = await partnerChosenCouponCodeError(db, service, claims.orgId, claims.programId, code, affEnv);
    if (codeErr) return c.json({ error: { code: codeErr.code, message: codeErr.message, field: "code" } }, codeErr.status);

    const claimCtx = await tenantContextForOrg(ports, c.req.raw, ctx, claims.orgId, affEnv);
    const coupon = await service.createAndSyncCoupon(db, claimCtx, {
      programId: claims.programId,
      affiliateId: claims.sub,
      code,
      buyerDiscountLabel: guardRow?.buyer_discount_label ?? "Creator Custom Code",
    });
    // When codes are pushed to Stripe, a code Stripe refused (taken in the meantime, or an error) is
    // withdrawn instead of being left active here without a matching Stripe code.
    if (!coupon.stripe_promotion_code_id && (await service.isStripePromoSyncConfigured(db, claims.orgId, claims.programId))) {
      await db.prepare("DELETE FROM coupons WHERE id = ? AND org_id = ?").bind(coupon.id, claims.orgId).run();
      await service.getCouponDO(claims.orgId, claims.programId, affEnv).upsertCouponQuota({
        code: coupon.code,
        couponId: coupon.id,
        affiliateId: claims.sub,
        status: "expired",
        maxRedemptions: coupon.max_redemptions,
        redeemedCount: 0,
        newCustomersOnly: coupon.new_customers_only === 1,
        expiresAt: coupon.expires_at,
        rewardPayload: {},
      });
      return c.json(
        { error: { code: "coupon_unavailable", message: `Stripe didn't accept the code ${code}. Please choose a different code or try again later.` } },
        409,
      );
    }
    return c.json({ data: coupon }, 201);
  });

  app.post("/portal/api/links", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: affCheck } = portalAuth;
    if (affCheck.status !== "active") {
      return c.json(
        { error: { code: "affiliate_not_active", message: "Your partner application must be approved before creating links." } },
        403,
      );
    }
    if (await shortLinksOff(db, claims.programId)) {
      return c.json({ error: { code: SHORT_LINKS_OFF.code, message: "This program uses links to its own site only. Share your referral link instead." } }, 409);
    }

    const body = (await c.req.json()) as {
      shortSlug: string;
      destinationUrl: string;
      defaultSub1?: string;
      linkMode?: "direct" | "web_to_app_bridge" | "safelink";
    };
    const cleanSlug = (typeof body?.shortSlug === "string" ? body.shortSlug : "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (cleanSlug.length < 2) {
      return c.json({ error: { code: "invalid_slug", message: "Short link slug must be at least 2 characters" } }, 400);
    }
    {
      const slugProg = await db
        .prepare("SELECT name, primary_landing_url, protected_slug_terms_json FROM programs WHERE id = ? AND org_id = ?")
        .bind(claims.programId, claims.orgId)
        .first<{ name: string; primary_landing_url: string | null; protected_slug_terms_json: string | null }>()
        .catch(() => null);
      const slugPolicyError = partnerSlugPolicyError(cleanSlug, brandTermsFor(slugProg?.name, slugProg?.primary_landing_url), {
        protectedTerms: parseProtectedSlugTerms(slugProg?.protected_slug_terms_json),
      });
      if (slugPolicyError) {
        return c.json({ error: { code: "slug_not_allowed", message: slugPolicyError, field: "shortSlug" } }, 400);
      }
    }
    let cleanDestUrl: string;
    const safePortalDest = isSafePublicHttpUrl(body.destinationUrl, {
      allowLocalhost: isLoopbackHostname(new URL(c.req.url).hostname),
    });
    if (!safePortalDest.ok) {
      return c.json({ error: { code: "invalid_destination_url", message: safePortalDest.reason } }, 400);
    }
    try {
      const parsedDest = safePortalDest.url;
      const progLanding = await db
        .prepare("SELECT primary_landing_url FROM programs WHERE id = ? AND org_id = ?")
        .bind(claims.programId, claims.orgId)
        .first<{ primary_landing_url: string }>()
        .catch(() => null);
      if (progLanding?.primary_landing_url) {
        try {
          const allowedBaseHost = new URL(progLanding.primary_landing_url).hostname.toLowerCase().replace(/^www\./, "");
          const destHost = parsedDest.hostname.toLowerCase().replace(/^www\./, "");
          if (
            allowedBaseHost &&
            allowedBaseHost !== "localhost" &&
            destHost !== allowedBaseHost &&
            !destHost.endsWith(`.${allowedBaseHost}`)
          ) {
            return c.json(
              {
                error: {
                  code: "destination_domain_not_allowed",
                  message: `Deep link destination must belong to ${allowedBaseHost}`,
                },
              },
              400,
            );
          }
        } catch {
          // Fail closed: if the program's landing URL cannot be parsed there is no domain to
          // restrict links to, and allowing any destination would turn links into open redirects.
          return c.json(
            {
              error: {
                code: "program_landing_url_invalid",
                message: "This program's primary landing URL is not a valid URL. Fix it in program settings before creating links.",
              },
            },
            400,
          );
        }
      }
      if (validateShortLinkDestination) {
        const destPolicy = await validateShortLinkDestination(parsedDest, ctx, c.req.raw);
        if (!destPolicy.ok) {
          return c.json({ error: { code: destPolicy.code, message: destPolicy.message } }, 400);
        }
      }
      cleanDestUrl = parsedDest.toString();
    } catch {
      return c.json({ error: { code: "invalid_destination_url", message: "Malformed destination URL" } }, 400);
    }
    if (await isShortSlugUnavailable(db, claims.orgId, cleanSlug)) {
      return c.json({ error: { code: "slug_taken", message: `Short link '/${cleanSlug}' is already in use` } }, 409);
    }
    const id = createId("lnk");
    await db
      .prepare(
        `INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, default_sub1, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        claims.orgId,
        claims.programId,
        claims.sub,
        cleanSlug,
        cleanDestUrl,
        body.linkMode ?? defaultLinkMode(cleanDestUrl),
        body.defaultSub1 ?? null,
        Date.now(),
      )
      .run();
    return c.json({ data: await db.prepare("SELECT * FROM referral_links WHERE id = ?").bind(id).first() }, 201);
  });

  app.delete("/portal/api/links/:linkId", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    const link = await db
      .prepare("SELECT id, short_slug FROM referral_links WHERE id = ? AND affiliate_id = ? AND org_id = ?")
      .bind(c.req.param("linkId"), claims.sub, claims.orgId)
      .first<{ id: string; short_slug: string }>();
    if (!link) return c.json({ error: { code: "not_found", message: "Link not found" } }, 404);
    if (link.short_slug === aff.referral_handle) {
      return c.json({ error: { code: "cannot_delete_primary_link", message: "Your primary referral handle link cannot be deleted" } }, 400);
    }
    // The slug stays reserved, so traffic still arriving on it can't be claimed by another partner.
    await db.batch([
      db
        .prepare(
          "INSERT OR IGNORE INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at) SELECT org_id, short_slug, ?, COALESCE(slug_registered_at, created_at) FROM referral_links WHERE id = ? AND org_id = ?",
        )
        .bind(Date.now(), link.id, claims.orgId),
      db.prepare("DELETE FROM referral_links WHERE id = ? AND affiliate_id = ?").bind(link.id, claims.sub),
    ]);
    return c.json({ deleted: true });
  });

  const handleUpdatePortalPayoutSettings = async (c: Context) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;

    const body = (await c.req.json()) as {
      payoutMethodType: string;
      payoutDestination: string;
    };
    const requestedMethod = body.payoutMethodType || "stripe_connect";
    // Unknown methods are rejected rather than silently stored as Stripe Connect (which skipped the
    // acct_ check and saved a destination no rail can pay).
    if (!(PARTNER_PAYOUT_METHODS as readonly string[]).includes(requestedMethod)) {
      return c.json(
        validationErrorBody([{ field: "payoutMethodType", message: `payoutMethodType must be one of: ${PARTNER_PAYOUT_METHODS.join(", ")}` }]),
        400,
      );
    }
    const rawDest = (body.payoutDestination ?? "").trim();
    if (!rawDest) {
      return c.json({ error: { code: "missing_destination", message: "Payout destination is required" } }, 400);
    }
    const destFormatError = validatePayoutDestinationFormat(requestedMethod, rawDest);
    if (destFormatError) {
      return c.json(validationErrorBody([{ field: "payoutDestination", message: destFormatError }]), 400);
    }
    const cleanCheck = rawDest.replace(/^(usdc|ach|stripe_credit):/i, "").trim();
    if (requestedMethod === "stripe_connect" && !cleanCheck.startsWith("acct_")) {
      return c.json(
        { error: { code: "invalid_stripe_account", message: "Stripe Connect destination must be a connected account ID starting with acct_" } },
        400,
      );
    }
    // A Stripe account id typed in by hand proves nothing about who owns it: only the account this
    // platform created for this partner (through "Connect with Stripe"), or one the brand linked and
    // this partner confirmed, can be saved.
    if (
      requestedMethod === "stripe_connect" &&
      cleanCheck !== (await readPlatformConnectAccount(db, claims.orgId, aff.id)) &&
      cleanCheck !== (await readBrandStripeLink(db, claims.orgId, aff.id, Date.now())).link.confirmed?.accountId
    ) {
      return c.json(
        {
          error: {
            code: "stripe_connect_onboarding_required",
            message: "Use \"Connect with Stripe\" to link your Stripe account. Stripe account IDs can't be entered by hand.",
          },
        },
        400,
      );
    }
    if (requestedMethod === "paypal" && !cleanCheck.includes("@")) {
      return c.json({ error: { code: "invalid_paypal_email", message: "PayPal destination must be a valid email address" } }, 400);
    }
    if (requestedMethod === "crypto_usdc") {
      const bareWallet = cleanCheck.replace(/^[a-z]+:/i, "");
      if (!isValidUsdcWalletAddress(bareWallet, "base") && !isValidUsdcWalletAddress(bareWallet, "solana")) {
        return c.json(
          { error: { code: "invalid_usdc_wallet", message: "Enter a valid EVM (0x...) or Solana wallet address for USDC payouts" } },
          400,
        );
      }
    }

    const dbMethod: AffiliateRow["payout_method_type"] = (
      ["stripe_connect", "wise", "paypal", "crypto_usdc", "ach", "wire", "stripe_customer_credit", "manual"].includes(requestedMethod)
        ? requestedMethod
        : "stripe_connect"
    ) as AffiliateRow["payout_method_type"];
    const encodedDest =
      requestedMethod === "crypto_usdc" && !rawDest.startsWith("usdc:")
        ? `usdc:${rawDest}`
        : requestedMethod === "ach" && !rawDest.startsWith("ach:")
          ? `ach:${rawDest}`
          : requestedMethod === "stripe_customer_credit" && !rawDest.startsWith("stripe_credit:")
            ? `stripe_credit:${rawDest}`
            : rawDest;
    const destScope = { orgId: claims.orgId, purpose: "affiliates.payout_details_encrypted" };
    const encryptedDest = await encryptField(encodedDest, signingSecret, destScope);

    const prevDecrypted = aff.payout_details_encrypted
      ? await decryptField(aff.payout_details_encrypted, signingSecret, destScope)
      : null;
    const destChangedFromExisting =
      (prevDecrypted !== null && prevDecrypted !== encodedDest) ||
      (aff.payout_details_encrypted != null && aff.payout_method_type != null && aff.payout_method_type !== dbMethod);
    const nowPayoutSet = Date.now();

    await db
      .prepare(
        "UPDATE affiliates SET payout_method_type = ?, payout_details_encrypted = ?, payout_updated_at = CASE WHEN ? = 1 THEN ? ELSE payout_updated_at END WHERE id = ? AND org_id = ?",
      )
      .bind(dbMethod, encryptedDest, destChangedFromExisting ? 1 : 0, nowPayoutSet, claims.sub, claims.orgId)
      .run();

    // Audit trail of payout-detail changes: who, when, and masked old → new (never the full values).
    if (prevDecrypted !== encodedDest || aff.payout_method_type !== dbMethod) {
      await service
        .writeAuditLog(db, claims.orgId, "affiliate_user", aff.id, "affiliate.payout_details_changed", "affiliate", aff.id, {
          via: "portal",
          programId: aff.program_id,
          method: { from: aff.payout_method_type ?? null, to: dbMethod },
          destination: {
            from: summarizePayoutDestination(aff.payout_method_type ?? null, prevDecrypted),
            to: summarizePayoutDestination(dbMethod, encodedDest),
          },
        })
        .catch(() => {});
    }

    const maskedDest = maskPayoutDestination(encodedDest) ?? cleanCheck;
    // Anti-Account-Takeover Security Notice whenever payout destination changes
    if ((prevDecrypted !== encodedDest || destChangedFromExisting) && !aff.email.endsWith("@redacted.invalid")) {
      const prog = await db
        .prepare("SELECT name, primary_landing_url FROM programs WHERE id = ? AND org_id = ?")
        .bind(aff.program_id, claims.orgId)
        .first<{ name: string; primary_landing_url: string }>();
      const secMail = renderPayoutDestinationChangedEmail(
        {
          brandName: prog?.name ?? "Partner Program",
          portalUrl: await payoutSettingsUrl(service, aff, new URL(c.req.url).origin),
          locale: normalizeLocale(aff.preferred_locale),
        },
        {
          displayName: aff.display_name,
          methodType: requestedMethod,
          maskedDestination: maskedDest,
        },
      );
      await service.dispatchAndLogEmail(db, {
        orgId: claims.orgId,
        programId: aff.program_id,
        template: "partner.payout_destination_changed",
        to: aff.email,
        fromName: `${prog?.name ?? "OpenFiliate"} Security`,
        ...secMail,
      });
    }

    return c.json({
      updated: true,
      payoutMethodType: requestedMethod,
      payoutDestination: cleanCheck,
      payoutDestinationMasked: maskedDest,
      coolingActive: destChangedFromExisting,
    });
  };
  app.patch("/portal/api/payout-settings", handleUpdatePortalPayoutSettings);
  app.put("/portal/api/payout-settings", handleUpdatePortalPayoutSettings);

  // Creator 1-Click Stripe Connect Express Onboarding Session
  app.post("/portal/api/payouts/stripe-connect/onboard", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const secret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;

    const body = (await c.req.json().catch(() => ({}))) as { countryCode?: string; returnUrl?: string };

    const cfg = await db
      .prepare("SELECT stripe_secret_key_enc FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
      .bind(claims.programId, claims.orgId)
      .first<{ stripe_secret_key_enc: string | null }>()
      .catch(() => null);
    // A brand paying from its own Stripe account through the OpenFiliate Stripe App: its OAuth token
    // makes the onboarding link for an account already linked to this partner (it can't create one).
    const onboardEnv: "live" | "test" = aff.env_mode === "test" ? "test" : "live";
    const stripeApp = await service.resolveProgramStripeApp(db, claims.orgId, claims.programId, onboardEnv, true);
    const stripeAppToken = stripeApp?.status === "active" ? (stripeApp.accessToken ?? null) : null;
    const stripeAppInstalled = Boolean(stripeApp && stripeApp.status !== "not_installed");
    // The program's own Stripe key wins; otherwise the host's platform key (Cloud consolidated
    // payouts) performs the Express onboarding. A brand that pays through its Stripe App never
    // falls back to the host's key: that account couldn't receive the brand's transfers.
    const programOrPlatformKey =
      (await decryptField(cfg?.stripe_secret_key_enc, secret, { orgId: claims.orgId, purpose: "payout_rail_configs.stripe_secret_key_enc" })) ||
      (stripeAppInstalled ? null : bindings.STRIPE_PLATFORM_KEY || bindings.STRIPE_API_KEY) ||
      null;
    // Never hand a live partner a made-up account id: without a Stripe key there is no account to
    // link, and a placeholder saved as the payout destination can never be paid.
    const onboardIsLive = onboardEnv === "live";
    // A test-mode partner is onboarded only with a test-mode key (rk_test_/sk_test_), never a live one:
    // with only a live key available, test onboarding uses the built-in sandbox and creates nothing at Stripe.
    const decryptedStripeKey = onboardIsLive
      ? programOrPlatformKey
      : stripeKeyEnvMode(programOrPlatformKey) === "test"
        ? programOrPlatformKey
        : null;
    if (!decryptedStripeKey && !stripeAppToken && onboardIsLive && !isLoopbackHostname(new URL(c.req.url).hostname.toLowerCase())) {
      return c.json(
        {
          error: {
            code: "stripe_connect_unavailable",
            message: "Stripe payouts are not enabled for this program yet. Choose another payout method or contact the program manager.",
          },
        },
        409,
      );
    }
    const existingDecrypted = aff.payout_details_encrypted
      ? await decryptField(aff.payout_details_encrypted, secret, { orgId: claims.orgId, purpose: "affiliates.payout_details_encrypted" })
      : null;
    const origin = new URL(c.req.url).origin;
    let returnUrl = withPortalProgram(`${origin}/portal`, aff.program_id);
    if (body.returnUrl) {
      try {
        const parsedRet = new URL(body.returnUrl, origin);
        if (parsedRet.origin === origin) {
          returnUrl = parsedRet.toString();
        }
      } catch {}
    }

    // Only an account this platform created for this partner is ever resumed: an `acct_` id saved by
    // hand (or by an older version) could belong to someone else, and an onboarding link for it would
    // let this partner take over that account's bank details.
    const platformAccountId = await readPlatformConnectAccount(db, claims.orgId, aff.id);
    // App token first when it can do the job (an account is already linked), else the restricted key.
    const useStripeApp = Boolean(stripeAppToken) && (Boolean(platformAccountId) || !decryptedStripeKey);
    if (useStripeApp && !platformAccountId) {
      // A Stripe account the brand linked (and this partner confirmed) is paid as it is: Stripe setup
      // pages are only ever opened for an account our own onboarding created for this partner.
      const brandLink = (await readBrandStripeLink(db, claims.orgId, aff.id, Date.now())).link;
      if (brandLink.confirmed || brandLink.pending) {
        return c.json(
          {
            error: {
              code: brandLink.confirmed ? "stripe_account_linked_by_brand" : "stripe_account_link_pending",
              message: brandLink.confirmed
                ? "Your Stripe account was linked by the brand. Update its details in Stripe, or contact the brand."
                : "The brand proposed a Stripe account for your payouts. Confirm or reject it in your payout settings.",
            },
          },
          409,
        );
      }
      return c.json(
        {
          error: {
            code: "stripe_account_link_required",
            message:
              "This brand pays through its Stripe App, which can't create Stripe accounts. Ask the brand to link your existing Stripe account, or choose another payout method.",
          },
        },
        409,
      );
    }
    if (!platformAccountId && !aff.email_verified_at) {
      return c.json(
        {
          error: {
            code: "email_verification_required",
            message: "Confirm your email address before connecting Stripe. Check your inbox for the verification link.",
          },
        },
        403,
      );
    }

    // The Express account's country is permanent: take it from the partner (this request, or the
    // country on their tax form) and never fall back to a guess.
    const bodyCountry = typeof body.countryCode === "string" ? body.countryCode.trim().toUpperCase() : "";
    let onboardCountry = /^[A-Z]{2}$/.test(bodyCountry) ? bodyCountry : "";
    if (!onboardCountry && !platformAccountId) {
      const taxCountry = await db
        .prepare("SELECT country_code FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
        .bind(aff.id, claims.orgId)
        .first<{ country_code: string | null }>()
        .catch(() => null);
      const tc = (taxCountry?.country_code ?? "").trim().toUpperCase();
      if (/^[A-Z]{2}$/.test(tc)) onboardCountry = tc;
    }
    if (!onboardCountry && !platformAccountId) {
      return c.json(
        { error: { code: "country_required", message: "Choose the country your bank account is in before connecting Stripe." } },
        400,
      );
    }

    let session: Awaited<ReturnType<typeof createStripeConnectOnboardingSession>>;
    try {
      session = await createStripeConnectOnboardingSession({
        secretKey: useStripeApp ? stripeAppToken : decryptedStripeKey,
        allowAccountCreation: !useStripeApp,
        email: aff.email,
        affiliateId: aff.id,
        countryCode: onboardCountry || undefined,
        existingAccountId: platformAccountId,
        returnUrl,
        refreshUrl: returnUrl,
      });
    } catch (err) {
      if (err instanceof Error && (err as { code?: string }).code === "country_required") {
        return c.json({ error: { code: "country_required", message: err.message } }, 400);
      }
      console.error("stripe_connect_error", {
        requestId: c.req.header("X-Request-Id") ?? c.req.header("CF-Ray") ?? null,
        error: err instanceof Error ? err.message : String(err),
      });
      return c.json(
        {
          error: {
            code: "stripe_connect_error",
            message: "Stripe couldn't start the onboarding. Check the country you chose and try again, or choose another payout method; contact the brand if it keeps failing.",
          },
        },
        400,
      );
    }

    const destChangedFromExisting =
      (existingDecrypted !== null && existingDecrypted !== session.accountId) ||
      (aff.payout_details_encrypted != null && aff.payout_method_type != null && aff.payout_method_type !== "stripe_connect");
    const nowConnect = Date.now();
    let stripePayoutsEnabled: boolean | null = null;
    if (session.accountId !== platformAccountId) {
      await recordPlatformConnectAccount(db, claims.orgId, aff.id, session.accountId, nowConnect);
    } else if (session.mode === "live_api") {
      // Resuming (typically right after returning from Stripe): record whether the account can be paid yet.
      stripePayoutsEnabled = await service
        .refreshStripeConnectReadiness(db, claims.orgId, claims.programId, aff.id, { force: true, nowMs: nowConnect })
        .catch(() => null);
    }
    const encAccountId = await encryptField(session.accountId, secret, { orgId: claims.orgId, purpose: "affiliates.payout_details_encrypted" });
    await db
      .prepare(
        "UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = CASE WHEN ? = 1 THEN ? ELSE payout_updated_at END WHERE id = ? AND org_id = ?",
      )
      .bind(encAccountId, destChangedFromExisting ? 1 : 0, nowConnect, aff.id, claims.orgId)
      .run();

    if (existingDecrypted !== session.accountId || aff.payout_method_type !== "stripe_connect") {
      await service
        .writeAuditLog(db, claims.orgId, "affiliate_user", aff.id, "affiliate.payout_details_changed", "affiliate", aff.id, {
          via: "stripe_connect_onboarding",
          programId: aff.program_id,
          method: { from: aff.payout_method_type ?? null, to: "stripe_connect" },
          destination: {
            from: summarizePayoutDestination(aff.payout_method_type ?? null, existingDecrypted),
            to: summarizePayoutDestination("stripe_connect", session.accountId),
          },
        })
        .catch(() => {});
    }

    if (destChangedFromExisting && !aff.email.endsWith("@redacted.invalid")) {
      const prog = await db
        .prepare("SELECT name FROM programs WHERE id = ? AND org_id = ?")
        .bind(aff.program_id, claims.orgId)
        .first<{ name: string }>();
      const secMail = renderPayoutDestinationChangedEmail(
        {
          brandName: prog?.name ?? "Partner Program",
          portalUrl: await payoutSettingsUrl(service, aff, origin),
          locale: normalizeLocale(aff.preferred_locale),
        },
        {
          displayName: aff.display_name,
          methodType: "stripe_connect",
          maskedDestination: maskPayoutDestination(session.accountId) ?? session.accountId,
        },
      );
      await service.dispatchAndLogEmail(db, {
        orgId: claims.orgId,
        programId: aff.program_id,
        template: "partner.payout_destination_changed",
        to: aff.email,
        fromName: `${prog?.name ?? "OpenFiliate"} Security`,
        ...secMail,
      });
    }

    return c.json({ ...session, payoutsEnabled: stripePayoutsEnabled }, 201);
  });

  // A Stripe account the brand proposed for this partner: shown masked with the brand's name, and
  // only the partner can make it their payout destination (confirm) or drop it (reject).
  app.get("/portal/api/payouts/stripe-connect/linked-account", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    // Where the owner's money goes stays with the owner.
    if (claims.teamMemberId) return c.json({ data: { pending: null, confirmed: null } });
    const now = Date.now();
    const { link } = await readBrandStripeLink(db, claims.orgId, aff.id, now);
    const pending = link.pending && link.pending.programId === aff.program_id ? link.pending : null;
    const prog = pending
      ? await db.prepare("SELECT name FROM programs WHERE id = ? AND org_id = ?").bind(aff.program_id, claims.orgId).first<{ name: string }>().catch(() => null)
      : null;
    return c.json({
      data: {
        pending: pending
          ? {
              id: pending.id,
              accountIdMasked: maskPayoutDestination(pending.accountId),
              brandName: prog?.name ?? null,
              proposedAt: pending.proposedAt,
              expiresAt: pending.proposedAt + BRAND_STRIPE_LINK_PENDING_TTL_MS,
            }
          : null,
        confirmed: link.confirmed ? { accountIdMasked: maskPayoutDestination(link.confirmed.accountId), confirmedAt: link.confirmed.confirmedAt } : null,
      },
    });
  });

  const handleBrandStripeLinkDecision = (decision: "confirm" | "reject") => async (c: Context) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const secret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    const body = (await c.req.json().catch(() => ({}))) as { id?: unknown };
    const linkId = typeof body.id === "string" ? body.id.trim() : "";
    const now = Date.now();
    const { link, raw } = await readBrandStripeLink(db, claims.orgId, aff.id, now);
    const pending = link.pending;
    if (!pending || pending.programId !== aff.program_id) {
      return c.json({ error: { code: "stripe_link_not_found", message: "There's no Stripe account waiting for your confirmation." } }, 404);
    }
    // The id the partner was shown: a proposal replaced in the meantime is never confirmed blind.
    if (!linkId || linkId !== pending.id) {
      return c.json({ error: { code: "stripe_link_changed", message: "The brand changed the proposed Stripe account. Reload the page and check it again." } }, 409);
    }
    const auditDiff = {
      programId: aff.program_id,
      linkId: pending.id,
      account: summarizePayoutDestination("stripe_connect", pending.accountId),
      proposedBy: pending.proposedBy,
      proposedAt: pending.proposedAt,
    };
    if (decision === "reject") {
      if (!(await writeBrandStripeLink(db, claims.orgId, aff.id, { pending: null, confirmed: link.confirmed }, raw, now))) {
        return c.json({ error: { code: "stripe_link_changed", message: "The brand changed the proposed Stripe account. Reload the page and check it again." } }, 409);
      }
      await service.writeAuditLog(db, claims.orgId, "affiliate_user", aff.id, "affiliate.stripe_account_link.rejected", "affiliate", aff.id, auditDiff).catch(() => {});
      return c.json({ data: { rejected: true } });
    }

    if (!aff.email_verified_at) {
      return c.json(
        { error: { code: "email_verification_required", message: "Confirm your email address before choosing where you get paid. Check your inbox for the verification link." } },
        403,
      );
    }
    if (await stripeAccountTakenByOtherPartner(db, claims.orgId, aff.id, pending.accountId, now)) {
      return c.json({ error: { code: "account_already_linked", message: "That Stripe account is already linked to another partner." } }, 409);
    }
    if (!(await writeBrandStripeLink(db, claims.orgId, aff.id, { pending: null, confirmed: { accountId: pending.accountId, confirmedAt: now } }, raw, now))) {
      return c.json({ error: { code: "stripe_link_changed", message: "The brand changed the proposed Stripe account. Reload the page and check it again." } }, 409);
    }
    const destScope = { orgId: claims.orgId, purpose: "affiliates.payout_details_encrypted" };
    const prevDecrypted = aff.payout_details_encrypted ? await decryptField(aff.payout_details_encrypted, secret, destScope) : null;
    const enc = await encryptField(pending.accountId, secret, destScope);
    // A confirmed account always starts the usual 24-hour cooling period before the next payout.
    await db
      .prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = ? WHERE id = ? AND org_id = ?")
      .bind(enc, now, aff.id, claims.orgId)
      .run();
    await service.writeAuditLog(db, claims.orgId, "affiliate_user", aff.id, "affiliate.stripe_account_link.confirmed", "affiliate", aff.id, auditDiff).catch(() => {});
    await service
      .writeAuditLog(db, claims.orgId, "affiliate_user", aff.id, "affiliate.payout_details_changed", "affiliate", aff.id, {
        via: "stripe_account_link_confirmed",
        programId: aff.program_id,
        method: { from: aff.payout_method_type ?? null, to: "stripe_connect" },
        destination: {
          from: summarizePayoutDestination(aff.payout_method_type ?? null, prevDecrypted),
          to: summarizePayoutDestination("stripe_connect", pending.accountId),
        },
      })
      .catch(() => {});
    const masked = maskPayoutDestination(pending.accountId) ?? pending.accountId;
    if (!aff.email.endsWith("@redacted.invalid")) {
      const prog = await db.prepare("SELECT name FROM programs WHERE id = ? AND org_id = ?").bind(aff.program_id, claims.orgId).first<{ name: string }>();
      const secMail = renderPayoutDestinationChangedEmail(
        { brandName: prog?.name ?? "Partner Program", portalUrl: await payoutSettingsUrl(service, aff, new URL(c.req.url).origin), locale: normalizeLocale(aff.preferred_locale) },
        { displayName: aff.display_name, methodType: "stripe_connect", maskedDestination: masked },
      );
      await service.dispatchAndLogEmail(db, {
        orgId: claims.orgId,
        programId: aff.program_id,
        template: "partner.payout_destination_changed",
        to: aff.email,
        fromName: `${prog?.name ?? "OpenFiliate"} Security`,
        ...secMail,
      });
    }
    return c.json({ data: { confirmed: true, payoutMethodType: "stripe_connect", payoutDestinationMasked: masked, coolingActive: true } });
  };
  app.post("/portal/api/payouts/stripe-connect/linked-account/confirm", handleBrandStripeLinkDecision("confirm"));
  app.post("/portal/api/payouts/stripe-connect/linked-account/reject", handleBrandStripeLinkDecision("reject"));

  // Format-specific Payout Batch CSV Export (`generic`, `wise`, `paypal`, `stripe`, `usdc` Mass Pay ready!)
  app.get("/v1/payout-batches/:id/export.csv", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const batchId = c.req.param("id");
    const format = (c.req.query("format") ?? "generic").toLowerCase();
    const rawItems = (
      await db
        .prepare(
          `SELECT pi.*, a.display_name, a.email, a.payout_details_encrypted
           FROM payout_items pi
           JOIN affiliates a ON a.id = pi.affiliate_id
           WHERE pi.batch_id = ? AND pi.org_id = ?
             -- Only items that are actually due to be paid: held (missing tax form), failed-and-released
             -- and already-settled items would otherwise be paid by whoever uploads this file.
             AND pi.status IN ('locked', 'sent')
           ORDER BY pi.created_at ASC`,
        )
        .bind(batchId, ctx.orgId)
        .all<{
          id: string;
          affiliate_id: string;
          display_name: string;
          email: string;
          payout_details_encrypted: string | null;
          currency: string;
          amount_minor: number;
          tax_withheld_minor?: number;
          payout_rail: string;
          status: string;
        }>()
    ).results;

    const items = await Promise.all(
      rawItems.map(async (i) => {
        const plain = i.payout_details_encrypted
          ? await decryptField(i.payout_details_encrypted, signingSecret, { orgId: ctx.orgId, purpose: "affiliates.payout_details_encrypted" })
          : null;
        const exp = getCurrencyMinorExponent(i.currency);
        const withheldMinor = Math.max(0, Math.min(i.amount_minor, Math.round(Number(i.tax_withheld_minor ?? 0))));
        const netMinor = Math.max(0, i.amount_minor - withheldMinor);
        const majorAmt = (netMinor / 10 ** exp).toFixed(exp);
        return { ...i, netMinor, withheldMinor, plainDest: plain ?? "", majorAmt };
      }),
    );

    let lines: string[];
    if (format === "wise") {
      lines = [
        "name,recipientEmail,paymentReference,receiverType,amountCurrency,amount,sourceCurrency,targetCurrency,accountDetails",
        ...items.map(
          (i) =>
            `${escapeCsvCell(i.display_name)},${escapeCsvCell(i.plainDest.replace(/^(usdc|ach|stripe_credit):/i, "") || i.email)},${escapeCsvCell(`OpenFiliate ${batchId}`)},PERSON,target,${escapeCsvCell(i.majorAmt)},${escapeCsvCell(i.currency)},${escapeCsvCell(i.currency)},${escapeCsvCell(i.plainDest.replace(/^(usdc|ach|stripe_credit):/i, ""))}`,
        ),
      ];
    } else if (format === "paypal") {
      lines = [
        "Recipient,Amount,Currency,Customer ID,Note",
        ...items.map(
          (i) =>
            `${escapeCsvCell(i.plainDest.replace(/^(usdc|ach|stripe_credit):/i, "") || i.email)},${escapeCsvCell(i.majorAmt)},${escapeCsvCell(i.currency)},${escapeCsvCell(i.affiliate_id)},${escapeCsvCell(`Affiliate Payout Batch ${batchId}`)}`,
        ),
      ];
    } else if (format === "stripe") {
      lines = [
        "connected_account_id,amount_cents,currency,transfer_group,payout_item_id,partner_email",
        ...items.map(
          (i) =>
            `${escapeCsvCell(i.plainDest.replace(/^(usdc|ach|stripe_credit):/i, ""))},${escapeCsvCell(String(denormalizeIsoMinorToProcessorMinor(i.netMinor, i.currency, "stripe")))},${escapeCsvCell(i.currency.toLowerCase())},${escapeCsvCell(batchId)},${escapeCsvCell(i.id)},${escapeCsvCell(i.email)}`,
        ),
      ];
    } else if (format === "usdc") {
      // A USDC amount is a dollar amount, and there is no live exchange rate to turn another currency into one.
      const otherCurrency = items.find((i) => !["USD", "USDC"].includes(i.currency.toUpperCase()))?.currency.toUpperCase();
      if (otherCurrency) {
        return c.json(
          {
            error: {
              code: "usdc_requires_usd",
              message: `USDC payouts only work for USD balances, and this batch is in ${otherCurrency}. Use another file format.`,
            },
          },
          409,
        );
      }
      const batchRow = await db
        .prepare("SELECT program_id FROM payout_batches WHERE id = ? AND org_id = ?")
        .bind(batchId, ctx.orgId)
        .first<{ program_id: string }>()
        .catch(() => null);
      const whCfg = batchRow
        ? await db
            .prepare("SELECT usdc_network FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?")
            .bind(batchRow.program_id, ctx.orgId)
            .first<{ usdc_network: string | null }>()
            .catch(() => null)
        : null;
      const defaultNet = (whCfg?.usdc_network || "base").replace(/[^a-zA-Z0-9_-]/g, "").toUpperCase() || "BASE";
      lines = [
        "wallet_address,amount_usdc,network,payout_item_id,partner_email",
        ...items.map((i) => {
          const netMatch = i.plainDest.match(/^usdc:([a-z0-9_-]+):/i);
          const itemNet = netMatch?.[1] ? netMatch[1].toUpperCase() : defaultNet;
          const wallet = i.plainDest.replace(/^usdc:([a-z0-9_-]+:)?/i, "");
          const usdcMajor = (i.netMinor / 100).toFixed(2);
          return `${escapeCsvCell(wallet)},${usdcMajor},${itemNet},${escapeCsvCell(i.id)},${escapeCsvCell(i.email)}`;
        }),
      ];
    } else {
      lines = [
        "payout_item_id,affiliate_id,display_name,email,destination,amount,tax_withheld,currency,rail,status",
        ...items.map((i) => {
          const exp = getCurrencyMinorExponent(i.currency);
          const taxMajor = (i.withheldMinor / 10 ** exp).toFixed(exp);
          return `${escapeCsvCell(i.id)},${escapeCsvCell(i.affiliate_id)},${escapeCsvCell(i.display_name)},${escapeCsvCell(i.email)},${escapeCsvCell(i.plainDest.replace(/^(usdc|ach|stripe_credit):/i, ""))},${escapeCsvCell(i.majorAmt)},${escapeCsvCell(taxMajor)},${escapeCsvCell(i.currency)},${escapeCsvCell(i.payout_rail)},${escapeCsvCell(i.status)}`;
        }),
      ];
    }

    const safeBatchSlug = batchId.replace(/[^a-zA-Z0-9_-]/g, "") || "batch";
    const safeFormatSlug = format.replace(/[^a-zA-Z0-9_-]/g, "") || "generic";
    return new Response(lines.join("\n") + "\n", {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="openfiliate-${safeBatchSlug}-${safeFormatSlug}.csv"`,
      },
    });
  });

  // Affiliate Portal Payout History & Printable Statement Receipt
  app.get("/portal/api/payouts", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, {
      allowPausedRead: true,
    });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const items = (
      await db
        .prepare("SELECT * FROM payout_items WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 50")
        .bind(claims.sub, claims.orgId)
        .all<Record<string, unknown> & { failure_reason?: string | null; payout_rail?: string | null }>()
    ).results;
    // Raw provider/internal failure text (API errors, funding notes) never reaches the partner.
    const data = items.map((it) => ({
      ...partnerVisibleRows([it])[0],
      failure_reason: partnerFacingPayoutFailure(it.failure_reason ?? null, it.payout_rail ?? null),
    }));
    return c.json({ data });
  });

  app.get("/portal/api/payouts/:itemId/receipt", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, {
      allowPausedRead: true,
      allowQueryToken: true,
    });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const item = await db
      .prepare(
        `SELECT pi.*, a.display_name, a.email, p.name as program_name, p.primary_landing_url,
                tp.legal_name as payee_legal_name, tp.entity_type as payee_entity_type, tp.country_code as payee_country, tp.tax_form_type as payee_tax_form, tp.vat_id as payee_vat_id,
                (SELECT invoice_number FROM payout_requests pr WHERE pr.payout_item_id = pi.id OR (pr.batch_id = pi.batch_id AND pr.affiliate_id = pi.affiliate_id) LIMIT 1) as invoice_number
         FROM payout_items pi
         JOIN affiliates a ON a.id = pi.affiliate_id
         JOIN payout_batches pb ON pb.id = pi.batch_id
         JOIN programs p ON p.id = pb.program_id
         LEFT JOIN affiliate_tax_profiles tp ON tp.affiliate_id = pi.affiliate_id
         WHERE pi.id = ? AND pi.affiliate_id = ? AND pi.org_id = ?`,
      )
      .bind(c.req.param("itemId"), claims.sub, claims.orgId)
      .first<{
        id: string;
        batch_id: string;
        invoice_number: string | null;
        display_name: string;
        email: string;
        program_name: string;
        primary_landing_url: string;
        payee_legal_name: string | null;
        payee_entity_type: string | null;
        payee_country: string | null;
        payee_tax_form: string | null;
        payee_vat_id: string | null;
        currency: string;
        amount_minor: number;
        payout_rail: string;
        external_transfer_id: string | null;
        status: string;
        settled_at: number | null;
        created_at: number;
      }>();
    if (!item) return c.json({ error: { code: "not_found", message: "Payout not found" } }, 404);
    // A receipt says money was paid: only for payouts that actually settled.
    if (item.status !== "settled") {
      return c.json(
        { error: { code: "payout_not_paid", message: "A receipt is available once this payout has been paid." } },
        409,
      );
    }
    const esc = (s: string) => escapeHtml(s);
    const withheldReceiptMinor = Math.max(0, Number((item as { tax_withheld_minor?: number }).tax_withheld_minor ?? 0));
    const netDisbursedMinor = Math.max(0, item.amount_minor - withheldReceiptMinor);
    const docNum = item.invoice_number ?? `SBI-${item.id.slice(-8).toUpperCase()}`;
    const payeeTitle = item.payee_legal_name ? `${item.payee_legal_name} (${item.display_name})` : item.display_name;
    // "VAT reverse charge" only applies to a business payee with a VAT id; never claim it otherwise.
    const hasVatId = Boolean(item.payee_vat_id && item.payee_vat_id.trim());
    const taxJurisdictionNote =
      item.payee_country && item.payee_country.toUpperCase() !== "US" && hasVatId
        ? `0% — Self-Billed Cross-Border Commission (${item.payee_country.toUpperCase()} • VAT Reverse Charge, payee VAT ID ${item.payee_vat_id!.trim()})`
        : item.payee_country && item.payee_country.toUpperCase() !== "US"
          ? `No VAT charged — Self-Billed Cross-Border Commission (${item.payee_country.toUpperCase()})`
          : `0% — Self-Billed Partner Commission Statement (${item.payee_tax_form ?? "Tax Profile on File"})`;
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Self-Billing Invoice ${esc(docNum)}</title>
<style>body{font-family:"Plus Jakarta Sans",-apple-system,BlinkMacSystemFont,sans-serif;background:#fcfcf8;margin:0;padding:40px 20px;color:#292929;}
.sheet{max-width:660px;margin:0 auto;padding:36px;background:#ffffff;border:1px solid #e5e5de;border-radius:22px;box-shadow:0 8px 28px -8px rgba(41,41,41,0.08);}
.row{display:flex;justify-content:space-between;gap:16px;padding:11px 0;border-bottom:1px solid #efefea;font-size:14px;}.amt{font-size:36px;font-weight:700;margin:14px 0 20px;color:#5b6f00;}
.note{margin-top:18px;padding:12px 14px;border-radius:12px;background:#f7f7f2;font-size:12px;color:#686862;line-height:1.5;}
.print-btn{background:#5b6f00;color:#fcfcf8;border:none;border-radius:999px;padding:9px 18px;font-weight:600;cursor:pointer;font-size:13px;}
@media print{.no-print{display:none;}}</style></head>
<body><div class="sheet">
<div style="display:flex;justify-content:space-between;align-items:center;">
  <div style="font-size:11.5px;text-transform:uppercase;color:#686862;letter-spacing:.08em;font-weight:600;">SELF-BILLING INVOICE / PARTNER PAYOUT STATEMENT</div>
  <button class="print-btn no-print" onclick="window.print()">Print / Save PDF</button>
</div>
<h1 style="margin:8px 0 4px;font-size:26px;">${esc(item.program_name)}</h1>
<div class="amt">${esc(formatMinorCurrency(netDisbursedMinor, item.currency))}</div>
<div class="row"><span>Self-Billing Invoice #</span><code>${esc(docNum)}</code></div>
<div class="row"><span>Statement ID</span><code>${esc(item.id)}</code></div>
<div class="row"><span>Payout Batch</span><code>${esc(item.batch_id)}</code></div>
<div class="row"><span>Payer (Customer)</span><span>${esc(item.program_name)} (${esc(item.primary_landing_url)})</span></div>
<div class="row"><span>Payee (Supplier)</span><strong>${esc(payeeTitle)} (${esc(item.email)})</strong></div>
${item.payee_country || item.payee_entity_type ? `<div class="row"><span>Payee Tax Classification</span><span>${esc([item.payee_entity_type, item.payee_country, item.payee_tax_form].filter(Boolean).join(" • "))}</span></div>` : ""}
<div class="row"><span>Gross Commissions</span><span>${esc(formatMinorCurrency(item.amount_minor, item.currency))}</span></div>
${withheldReceiptMinor > 0 ? `<div class="row"><span>Backup Tax Withheld</span><span>-${esc(formatMinorCurrency(withheldReceiptMinor, item.currency))}</span></div>` : ""}
<div class="row"><span>Net Disbursed</span><strong>${esc(formatMinorCurrency(netDisbursedMinor, item.currency))}</strong></div>
<div class="row"><span>VAT / Indirect Tax</span><span>${esc(taxJurisdictionNote)}</span></div>
<div class="row"><span>Payout Method</span><span>${esc(payoutMethodDisplayName(item.payout_rail))}</span></div>
<div class="row"><span>Transfer Reference</span><code>${esc(item.external_transfer_id ?? "Pending")}</code></div>
<div class="row"><span>Status</span><strong>PAID</strong></div>
<div class="row"><span>Issue / Settlement Date</span><span>${new Date(item.settled_at ?? item.created_at).toISOString().slice(0, 10)}</span></div>
<div class="note">Self-Billing Notice (EU VAT Directive Art. 224 / UK VAT Notice 700/62): Issued by the payer on behalf of the partner under the accepted Partner Program Terms. The partner agrees not to issue separate VAT invoices for the commissions covered by this statement and remains responsible for reporting applicable income or reverse-charge taxes in their jurisdiction.</div>
</div></body></html>`;
    return c.html(html, 200);
  });

  // Edge-Generated Branded 1200x630 Creator Social Promo Card SVG!
  app.get("/portal/api/promo-card.svg", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    let defaultCode = "CREATOR20";
    let defaultBrand = "Partner Program";
    let defaultOffer = "Unlock Exclusive Creator Discount";
    let defaultHandle = "partner";
    let allowedLandingHost: string | null = null;
    /** The signed-in partner's own link: a handle alone could open another brand's partner of that name. */
    let ownLink: string | null = null;

    if (c.req.header("Authorization") || /(?:^|;\s*)of_portal_sess=/.test(c.req.header("Cookie") ?? "")) {
      try {
        const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
        if (secretRes.ok) {
          const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
          if (portalAuth.ok) {
            defaultHandle = portalAuth.affiliate.referral_handle || defaultHandle;
            const [progRow, cpnRow] = await Promise.all([
              db
                .prepare("SELECT name, primary_landing_url FROM programs WHERE id = ? LIMIT 1")
                .bind(portalAuth.affiliate.program_id)
                .first<{ name: string; primary_landing_url: string }>(),
              db
                .prepare(
                  "SELECT code, buyer_discount_label FROM coupons WHERE affiliate_id = ? AND status = 'active' AND COALESCE(is_safelink, 0) = 0 AND (expires_at IS NULL OR expires_at >= ?) ORDER BY created_at ASC LIMIT 1",
                )
                .bind(portalAuth.affiliate.id, Date.now())
                .first<{ code: string; buyer_discount_label: string | null }>(),
            ]);
            if (progRow?.name) defaultBrand = progRow.name;
            if (progRow?.primary_landing_url) {
              try {
                allowedLandingHost = new URL(progRow.primary_landing_url).hostname.toLowerCase().replace(/^www\./, "");
              } catch {}
            }
            if (progRow) {
              const { affiliate } = portalAuth;
              ownLink = await service.partnerReferralUrl(
                db,
                affiliate.org_id,
                { id: affiliate.program_id, primary_landing_url: progRow.primary_landing_url },
                affiliate,
                await service.partnerPortalUrl(affiliate.org_id, { id: affiliate.program_id }, { portalOrigin: new URL(c.req.url).origin }),
              );
            }
            if (cpnRow?.code) defaultCode = cpnRow.code;
            if (cpnRow?.buyer_discount_label) defaultOffer = cpnRow.buyer_discount_label;
          }
        }
      } catch {
        // Fallback to query params if unauthenticated
      }
    }

    const code = normalizeCouponCode(c.req.query("code") ?? defaultCode) || defaultCode;
    const brand = (c.req.query("brand") ?? defaultBrand).slice(0, 42);
    const offer = (c.req.query("offer") ?? defaultOffer).slice(0, 64);
    const handle = (c.req.query("handle") ?? defaultHandle).slice(0, 32);
    const color = /^#[0-9a-fA-F]{6}$/.test(c.req.query("color") ?? "") ? c.req.query("color")! : "#5b6f00";
    const theme = generateBrandThemeTokens(color);
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const origin = new URL(c.req.url).origin;
    const originHost = new URL(c.req.url).hostname.toLowerCase().replace(/^www\./, "");
    const rawScanQuery = c.req.query("url")?.trim();
    let scanTarget = ownLink ? withLinkParams(ownLink, { promo: code }) : `${origin}/r/${encodeURIComponent(handle)}?promo=${encodeURIComponent(code)}`;
    if (rawScanQuery) {
      try {
        const parsedScan = new URL(rawScanQuery);
        const scanHost = parsedScan.hostname.toLowerCase().replace(/^www\./, "");
        if (
          (parsedScan.protocol === "https:" || parsedScan.protocol === "http:") &&
          (scanHost === originHost || (allowedLandingHost != null && (scanHost === allowedLandingHost || scanHost.endsWith(`.${allowedLandingHost}`))))
        ) {
          scanTarget = parsedScan.toString().slice(0, 512);
        }
      } catch {}
    }
    const qrModules = encodeQrMatrix(scanTarget);
    const qrSize = qrModules.length || 29;
    const cellPx = Math.max(4, Math.floor(176 / qrSize));
    const offset = 900 + Math.floor((212 - qrSize * cellPx) / 2);
    const offsetY = 200 + Math.floor((212 - qrSize * cellPx) / 2);
    let qrPath = "";
    for (let y = 0; y < qrSize; y++) {
      for (let x = 0; x < qrSize; x++) {
        if (qrModules[y]?.[x]) {
          qrPath += `M${offset + x * cellPx} ${offsetY + y * cellPx}h${cellPx}v${cellPx}h-${cellPx}z`;
        }
      }
    }
    const qrRects = `<rect x="908" y="208" width="196" height="196" rx="14" fill="#FFFFFF"/><path d="${qrPath}" fill="#111115"/>`;

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#09090B"/>
      <stop offset="100%" stop-color="#18181D"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#bg)"/>
  <circle cx="1050" cy="90" r="260" fill="${theme.primaryHex}" opacity="0.16"/>
  <rect x="64" y="64" width="1072" height="502" rx="28" fill="#111115" stroke="#27272F" stroke-width="2"/>
  <rect x="104" y="108" width="220" height="36" rx="18" fill="${theme.primaryHex}"/>
  <text x="214" y="132" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="16" font-weight="700" fill="${theme.onPrimaryHex}">OFFICIAL PARTNER CODE</text>
  <text x="104" y="218" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="52" font-weight="800" fill="#FAFAFA">${esc(brand)}</text>
  <text x="104" y="268" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="26" fill="#A1A1AA">${esc(offer)}</text>
  <rect x="104" y="320" width="540" height="120" rx="20" fill="#09090B" stroke="${theme.primaryHex}" stroke-width="3" stroke-dasharray="10 6"/>
  <text x="374" y="397" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="54" font-weight="800" letter-spacing="6" fill="#FAFAFA">${esc(code)}</text>
  <text x="104" y="502" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="22" fill="#A1A1AA">Invited by <tspan fill="#FAFAFA" font-weight="700">@${esc(handle)}</tspan> • Enter code in App or Checkout</text>
  <rect x="900" y="200" width="212" height="212" rx="20" fill="#09090B" stroke="#27272F" stroke-width="2"/>
  ${qrRects}
  <text x="1006" y="446" text-anchor="middle" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="16" fill="#A1A1AA">Scan or Type Code</text>
</svg>`;
    return new Response(svg, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        // Personalised for a signed-in partner: never store it in shared caches.
        "Cache-Control": c.req.header("Authorization") ? "private, no-store" : "public, max-age=300",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
      },
    });
  });

  // =========================================================================
  // COMPETITOR PARITY & WORKFLOW INSPECTOR ENDPOINTS
  // =========================================================================

  // 1. Program Guardrails (Brand-Bidding keywords, Blocked Referrers, Double-Sided Offer, Custom Signup Fields, Custom CSS)
  const guardrailsWithoutSecret = (row: Record<string, unknown> | null) => {
    if (!row) return row;
    const { identify_secret_enc: secret, ...rest } = row;
    return { ...rest, has_identify_secret: Boolean(secret) };
  };
  app.get("/v1/programs/:id/guardrails", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const [storedRow, progRow] = await Promise.all([
      db
        .prepare("SELECT * FROM program_guardrails WHERE program_id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<Record<string, unknown>>(),
      db
        .prepare("SELECT allow_house_promo_stacking, consent_policy, mlm_enabled, site_links_only FROM programs WHERE id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<{ allow_house_promo_stacking: number; consent_policy: string | null; mlm_enabled: number; site_links_only: number }>(),
    ]);
    const row = guardrailsWithoutSecret(storedRow);
    const allowStacking = progRow?.allow_house_promo_stacking ?? 1;
    const consentPolicy = progRow?.consent_policy === "auto" ? "auto" : "site";
    if (!row) {
      return c.json({
        data: {
          program_id: programId,
          org_id: ctx.orgId,
          blocked_referrers_json: '["joinhoney.com","retailmenot.com","rakuten.com","capitaloneshopping.com"]',
          blocked_utm_terms_json: "[]",
          double_sided_enabled: 1,
          allow_house_promo_stacking: allowStacking,
          allowHousePromoStacking: allowStacking === 1,
          buyer_discount_label: "20% OFF",
          buyer_discount_percent: 20,
          auto_issue_coupon_on_approve: 1,
          auto_create_short_link: 1,
          mlm_max_tiers: 2,
          custom_signup_fields_json:
            '[{"key":"social_handle","label":"Primary Channel (YouTube / TikTok / Blog)","required":false},{"key":"audience_size","label":"Estimated Monthly Reach","required":false}]',
          custom_css: "",
          default_locale: "en",
          i18n_overrides_json: "{}",
          prohibit_paid_social_ads: 0,
          consent_policy: consentPolicy,
          site_links_only: progRow?.site_links_only ?? 0,
        },
      });
    }
    return c.json({
      data: {
        ...row,
        // A program created with one level has two once the second one is switched on in its settings.
        ...(progRow?.mlm_enabled === 1 ? { mlm_max_tiers: Math.max(2, Number(storedRow?.mlm_max_tiers ?? 2)) } : {}),
        allow_house_promo_stacking: allowStacking,
        allowHousePromoStacking: allowStacking === 1,
        consent_policy: consentPolicy,
        site_links_only: progRow?.site_links_only ?? 0,
      },
    });
  });

  app.get("/v1/i18n", async (c) => {
    await initRequest(c.req.raw);
    return c.json({
      config: CORE_LOCALE_CONFIG,
      locales: getEnabledLocales(),
    });
  });

  app.get("/v1/programs/:id/i18n", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const row = await db
      .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ default_locale?: string | null; i18n_overrides_json?: string | null }>()
      .catch(() => null);
    return c.json({
      programId,
      defaultLocale: normalizeLocale(row?.default_locale),
      i18nOverrides: parseCustomI18nOverridesJson(row?.i18n_overrides_json),
      locales: getEnabledLocales(),
    });
  });

  app.put("/v1/programs/:id/i18n", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const prog = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!prog) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);

    const body = (await c.req.json().catch(() => ({}))) as {
      defaultLocale?: string;
      i18nOverrides?: Record<string, unknown> | string;
    };
    const nextDefaultLocale = normalizeLocale(body.defaultLocale);
    let overridesJson = "{}";
    if (body.i18nOverrides !== undefined) {
      if (typeof body.i18nOverrides === "string") {
        const trimmed = body.i18nOverrides.trim();
        if (trimmed) {
          try {
            const parsed = JSON.parse(trimmed);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
              return c.json({ error: { code: "invalid_json", message: "i18nOverrides must be a JSON object" } }, 400);
            }
            overridesJson = JSON.stringify(parsed);
          } catch {
            return c.json({ error: { code: "invalid_json", message: "Invalid JSON syntax in i18nOverrides" } }, 400);
          }
        }
      } else if (body.i18nOverrides && typeof body.i18nOverrides === "object" && !Array.isArray(body.i18nOverrides)) {
        overridesJson = JSON.stringify(body.i18nOverrides);
      } else {
        return c.json({ error: { code: "invalid_json", message: "i18nOverrides must be a JSON object" } }, 400);
      }
    }

    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const now = Date.now();
    await db
      .prepare(
        `INSERT INTO program_guardrails (program_id, org_id, default_locale, i18n_overrides_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           default_locale = excluded.default_locale,
           i18n_overrides_json = CASE WHEN ? THEN excluded.i18n_overrides_json ELSE program_guardrails.i18n_overrides_json END,
           updated_at = excluded.updated_at
         WHERE program_guardrails.org_id = excluded.org_id`,
      )
      .bind(programId, ctx.orgId, nextDefaultLocale, overridesJson, now, body.i18nOverrides !== undefined ? 1 : 0)
      .run();

    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "program.i18n_updated", "program", programId, {
      defaultLocale: nextDefaultLocale,
    });
    const saved = await db
      .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?")
      .bind(programId)
      .first<{ default_locale?: string | null; i18n_overrides_json?: string | null }>();
    return c.json({
      programId,
      defaultLocale: normalizeLocale(saved?.default_locale),
      i18nOverrides: parseCustomI18nOverridesJson(saved?.i18n_overrides_json),
      locales: getEnabledLocales(),
    });
  });

  app.put("/v1/programs/:id/guardrails", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id, primary_landing_url FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string; primary_landing_url: string | null }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const existing = await db
      .prepare("SELECT * FROM program_guardrails WHERE program_id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{
        blocked_referrers_json: string;
        blocked_utm_terms_json: string;
        double_sided_enabled: number;
        buyer_discount_label: string | null;
        buyer_discount_percent: number | null;
        auto_issue_coupon_on_approve: number;
        auto_create_short_link: number;
        mlm_max_tiers: number;
        custom_signup_fields_json: string;
        custom_css: string | null;
        s2s_postback_url?: string | null;
        default_locale?: string | null;
        i18n_overrides_json?: string | null;
      }>();

    const body = (await c.req.json()) as {
      blockedReferrers?: string[];
      blockedUtmTerms?: string[];
      /** The brand's own sale codes (e.g. BLACKFRIDAY): partners can't claim them, and they never earn commission. */
      housePromoCodes?: string[];
      doubleSidedEnabled?: boolean;
      allowHousePromoStacking?: boolean;
      buyerDiscountLabel?: string;
      buyerDiscountPercent?: number;
      autoIssueCouponOnApprove?: boolean;
      autoCreateShortLink?: boolean;
      mlmMaxTiers?: number;
      customSignupFields?: Array<{ key: string; label: string; required?: boolean }>;
      customCss?: string;
      s2sPostbackUrl?: string | null;
      defaultLocale?: string;
      i18nOverrides?: Record<string, unknown>;
      /** Days a declined applicant waits before re-applying: null = 30, 0 = immediately, -1 = never. */
      reapplyCooldownDays?: number | null;
      /** Decline applications still pending after this many days (null = never). */
      pendingAutoExpireDays?: number | null;
      requireBusinessEmail?: boolean;
      onboardingEmails?: boolean;
      aiScreeningCriteria?: string | null;
      /** Partners may not run paid social ads: orders from such clicks wait for review. */
      prohibitPaidSocialAds?: boolean;
      /** Months raw clicks are kept (3-25); null = the default. */
      clickRetentionMonths?: number | null;
      /** "auto": EEA/UK/Swiss visitors get nothing stored until consent; "site": the script tag decides. */
      consentPolicy?: "auto" | "site";
      /** No short links: partners share only links to the program's own site, and short links made before stop working. */
      siteLinksOnly?: boolean;
    };
    {
      const reviewErrors: Array<{ field: string; message: string }> = [];
      if (body.consentPolicy !== undefined && body.consentPolicy !== "auto" && body.consentPolicy !== "site") {
        reviewErrors.push({ field: "consentPolicy", message: 'Use "auto" (ask EEA, UK and Swiss visitors for consent first) or "site" (the script tag decides).' });
      }
      if (body.siteLinksOnly !== undefined && typeof body.siteLinksOnly !== "boolean") {
        reviewErrors.push({ field: "siteLinksOnly", message: "Use true or false." });
      }
      if (body.siteLinksOnly === true && appStoreOf(progOwned.primary_landing_url)) {
        reviewErrors.push({ field: "siteLinksOnly", message: "The landing page is an app store page, and app stores ignore partner links: partners need short links. Set a page of your own site as the landing page first." });
      }
      const crm = body.clickRetentionMonths;
      if (crm !== undefined && crm !== null && (typeof crm !== "number" || !Number.isInteger(crm) || crm < CLICK_RETENTION_MIN_MONTHS || crm > CLICK_RETENTION_MAX_MONTHS)) {
        reviewErrors.push({
          field: "clickRetentionMonths",
          message: `A whole number of months from ${CLICK_RETENTION_MIN_MONTHS} to ${CLICK_RETENTION_MAX_MONTHS}, or null for the default (${CLICK_RETENTION_DEFAULT_MONTHS}).`,
        });
      }
      if (
        body.housePromoCodes !== undefined &&
        (!Array.isArray(body.housePromoCodes) || body.housePromoCodes.length > 200 || body.housePromoCodes.some((p) => typeof p !== "string" || !normalizeCouponCode(p) || p.length > 64))
      ) {
        reviewErrors.push({ field: "housePromoCodes", message: "A list of at most 200 codes, each up to 64 characters." });
      }
      if (body.prohibitPaidSocialAds !== undefined && typeof body.prohibitPaidSocialAds !== "boolean") {
        reviewErrors.push({ field: "prohibitPaidSocialAds", message: "Use true or false." });
      }
      const rc = body.reapplyCooldownDays;
      if (rc !== undefined && rc !== null && (!Number.isInteger(rc) || rc < -1 || rc > 365)) {
        reviewErrors.push({ field: "reapplyCooldownDays", message: "Use -1 (never), 0 (immediately) or 1–365 days." });
      }
      const ae = body.pendingAutoExpireDays;
      if (ae !== undefined && ae !== null && (!Number.isInteger(ae) || ae < 3 || ae > 365)) {
        reviewErrors.push({ field: "pendingAutoExpireDays", message: "Use 3–365 days, or null to keep applications open." });
      }
      if (body.requireBusinessEmail !== undefined && typeof body.requireBusinessEmail !== "boolean") {
        reviewErrors.push({ field: "requireBusinessEmail", message: "Use true or false." });
      }
      if (body.onboardingEmails !== undefined && typeof body.onboardingEmails !== "boolean") {
        reviewErrors.push({ field: "onboardingEmails", message: "Use true or false." });
      }
      if (body.aiScreeningCriteria !== undefined && body.aiScreeningCriteria !== null && (typeof body.aiScreeningCriteria !== "string" || body.aiScreeningCriteria.length > 1500)) {
        reviewErrors.push({ field: "aiScreeningCriteria", message: "Describe your ideal partner in at most 1,500 characters." });
      }
      if (reviewErrors.length > 0) return c.json(validationErrorBody(reviewErrors), 400);
    }

    let nextS2sPostbackUrl = existing?.s2s_postback_url ?? null;
    if (body.s2sPostbackUrl !== undefined) {
      const trimmedS2s = body.s2sPostbackUrl?.trim() || "";
      if (!trimmedS2s) {
        nextS2sPostbackUrl = null;
      } else {
        const probeUrl = trimmedS2s.replace(/\{[a-zA-Z0-9_]+\}/g, "probe");
        const safePostback = isSafeOutboundWebhookUrl(probeUrl, {
          allowLocalhost: isLoopbackHostname(new URL(c.req.url).hostname),
        });
        if (!safePostback.ok) {
          return c.json({ error: { code: "unsafe_postback_url", message: safePostback.reason } }, 400);
        }
        nextS2sPostbackUrl = trimmedS2s.slice(0, 1024);
      }
      const postbackActor = getAuthenticatedActor?.(c.req.raw);
      if (nextS2sPostbackUrl && nextS2sPostbackUrl !== existing?.s2s_postback_url && postbackActor?.actorType === "api_key" && postbackActor.envMode === "test") {
        return c.json(TEST_KEY_OUTBOUND_ERROR, 403);
      }
    }

    const sanitizedCss = body.customCss !== undefined ? sanitizeCustomCssSafe(body.customCss) : undefined;
    if (sanitizedCss !== undefined && sanitizedCss.trim().length > 0 && !onlyShortens(sanitizedCss.trim(), existing?.custom_css ?? "")) {
      const wlGate = await ports.quota.check(ctx, "full_white_label");
      if (!wlGate.allowed) {
        return c.json(
          { error: { code: "plan_upgrade_required", field: "customCss", message: wlGate.reason ?? "Custom portal styling needs the Scale plan or higher", upgradeTier: wlGate.upgradeTier } },
          403,
        );
      }
    }

    if (
      Array.isArray(body.blockedUtmTerms) &&
      body.blockedUtmTerms.length > 0 &&
      !isSubsetOfSavedList(body.blockedUtmTerms, existing?.blocked_utm_terms_json)
    ) {
      const brandShieldGate = await ports.quota.check(ctx, "brand_bid_shield");
      if (!brandShieldGate.allowed) {
        return c.json(
          {
            error: {
              code: "plan_upgrade_required",
              // One setting the plan lacks refuses the whole save, so the answer says which one it is.
              field: "blockedUtmTerms",
              message: `${brandShieldGate.reason ?? "Brand-bidding alerts need the Scale plan or higher"}. Nothing was saved: leave out \`blockedUtmTerms\` (search ad keywords partners may not bid on) to save the other settings.`,
              upgradeTier: brandShieldGate.upgradeTier ?? "scale",
            },
          },
          403,
        );
      }
    }

    const buyerDiscount = resolveBuyerDiscountEdit(existing, body);
    const discountBefore = existing ? effectiveBuyerDiscountLabel(resolveBuyerDiscountEdit(existing, {})) : "";
    const discountAfter = effectiveBuyerDiscountLabel(buyerDiscount);
    // A new discount is offered to customers unless the request says otherwise.
    const nextDoubleSided =
      body.doubleSidedEnabled !== undefined
        ? body.doubleSidedEnabled
          ? 1
          : 0
        : discountAfter && discountAfter !== discountBefore
          ? 1
          : (existing?.double_sided_enabled ?? 1);
    const discountChange = await service.programDiscountChange(db, {
      orgId: ctx.orgId,
      programId,
      before: discountBefore,
      after: discountAfter,
      offeredToBuyers: nextDoubleSided === 1,
    });

    const now = Date.now();
    if (body.allowHousePromoStacking !== undefined) {
      await db
        .prepare("UPDATE programs SET allow_house_promo_stacking = ?, updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(body.allowHousePromoStacking ? 1 : 0, now, programId, ctx.orgId)
        .run();
    }
    const saveSettings = db
      .prepare(
        `INSERT INTO program_guardrails
          (program_id, org_id, blocked_referrers_json, blocked_utm_terms_json, double_sided_enabled, buyer_discount_label, buyer_discount_percent, auto_issue_coupon_on_approve, auto_create_short_link, mlm_max_tiers, custom_signup_fields_json, custom_css, s2s_postback_url, default_locale, i18n_overrides_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           blocked_referrers_json = excluded.blocked_referrers_json,
           blocked_utm_terms_json = excluded.blocked_utm_terms_json,
           double_sided_enabled = excluded.double_sided_enabled,
           buyer_discount_label = excluded.buyer_discount_label,
           buyer_discount_percent = excluded.buyer_discount_percent,
           auto_issue_coupon_on_approve = excluded.auto_issue_coupon_on_approve,
           auto_create_short_link = excluded.auto_create_short_link,
           mlm_max_tiers = excluded.mlm_max_tiers,
           custom_signup_fields_json = excluded.custom_signup_fields_json,
           custom_css = excluded.custom_css,
           s2s_postback_url = excluded.s2s_postback_url,
           default_locale = excluded.default_locale,
           i18n_overrides_json = excluded.i18n_overrides_json,
           updated_at = excluded.updated_at
         WHERE program_guardrails.org_id = excluded.org_id`,
      )
      .bind(
        programId,
        ctx.orgId,
        body.blockedReferrers !== undefined
          ? JSON.stringify(body.blockedReferrers)
          : existing?.blocked_referrers_json ?? '["joinhoney.com","retailmenot.com","rakuten.com"]',
        body.blockedUtmTerms !== undefined
          ? JSON.stringify(body.blockedUtmTerms)
          : existing?.blocked_utm_terms_json ?? "[]",
        nextDoubleSided,
        buyerDiscount.label,
        buyerDiscount.percent,
        body.autoIssueCouponOnApprove !== undefined
          ? (body.autoIssueCouponOnApprove ? 1 : 0)
          : existing?.auto_issue_coupon_on_approve ?? 1,
        body.autoCreateShortLink !== undefined
          ? (body.autoCreateShortLink ? 1 : 0)
          : existing?.auto_create_short_link ?? 1,
        Math.min(3, Math.max(1, body.mlmMaxTiers ?? existing?.mlm_max_tiers ?? 2)),
        body.customSignupFields !== undefined
          ? JSON.stringify(body.customSignupFields)
          : existing?.custom_signup_fields_json ?? "[]",
        sanitizedCss !== undefined ? sanitizedCss : existing?.custom_css ?? "",
        nextS2sPostbackUrl,
        body.defaultLocale !== undefined ? normalizeLocale(body.defaultLocale) : normalizeLocale(existing?.default_locale),
        body.i18nOverrides !== undefined
          ? JSON.stringify(body.i18nOverrides)
          : existing?.i18n_overrides_json ?? "{}",
        now,
      );
    // Together, so a saved discount never leaves codes on the previous one.
    await db.batch(discountChange.statement ? [saveSettings, discountChange.statement] : [saveSettings]);
    await discountChange.finish();
    if (body.reapplyCooldownDays !== undefined || body.pendingAutoExpireDays !== undefined || body.requireBusinessEmail !== undefined) {
      const reviewRow = await db
        .prepare("SELECT reapply_cooldown_days, pending_auto_expire_days, require_business_email FROM program_guardrails WHERE program_id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<{ reapply_cooldown_days: number | null; pending_auto_expire_days: number | null; require_business_email: number | null }>();
      await db
        .prepare(
          "UPDATE program_guardrails SET reapply_cooldown_days = ?, pending_auto_expire_days = ?, require_business_email = ? WHERE program_id = ? AND org_id = ?",
        )
        .bind(
          body.reapplyCooldownDays !== undefined ? body.reapplyCooldownDays : (reviewRow?.reapply_cooldown_days ?? null),
          body.pendingAutoExpireDays !== undefined ? body.pendingAutoExpireDays : (reviewRow?.pending_auto_expire_days ?? null),
          body.requireBusinessEmail !== undefined ? (body.requireBusinessEmail === true ? 1 : 0) : (reviewRow?.require_business_email ?? 0),
          programId,
          ctx.orgId,
        )
        .run();
    }
    if (body.aiScreeningCriteria !== undefined) {
      await db
        .prepare("UPDATE program_guardrails SET ai_screening_criteria = ? WHERE program_id = ? AND org_id = ?")
        .bind(typeof body.aiScreeningCriteria === "string" && body.aiScreeningCriteria.trim() ? body.aiScreeningCriteria.trim() : null, programId, ctx.orgId)
        .run();
    }
    if (body.onboardingEmails !== undefined) {
      await db
        .prepare("UPDATE program_guardrails SET onboarding_emails = ? WHERE program_id = ? AND org_id = ?")
        .bind(body.onboardingEmails ? 1 : 0, programId, ctx.orgId)
        .run();
    }
    if (body.prohibitPaidSocialAds !== undefined) {
      await db
        .prepare("UPDATE program_guardrails SET prohibit_paid_social_ads = ? WHERE program_id = ? AND org_id = ?")
        .bind(body.prohibitPaidSocialAds ? 1 : 0, programId, ctx.orgId)
        .run();
    }
    if (body.housePromoCodes !== undefined) {
      await db
        .prepare("UPDATE program_guardrails SET non_commissionable_promos_json = ? WHERE program_id = ? AND org_id = ?")
        .bind(JSON.stringify([...new Set(body.housePromoCodes.map((p) => normalizeCouponCode(p)))]), programId, ctx.orgId)
        .run();
    }
    if (body.consentPolicy !== undefined) {
      await db.prepare("UPDATE programs SET consent_policy = ? WHERE id = ? AND org_id = ?").bind(body.consentPolicy, programId, ctx.orgId).run();
    }
    if (body.siteLinksOnly !== undefined) {
      await db.prepare("UPDATE programs SET site_links_only = ? WHERE id = ? AND org_id = ?").bind(body.siteLinksOnly ? 1 : 0, programId, ctx.orgId).run();
    }
    if (body.clickRetentionMonths !== undefined) {
      await db
        .prepare("UPDATE program_guardrails SET click_retention_months = ? WHERE program_id = ? AND org_id = ?")
        .bind(body.clickRetentionMonths, programId, ctx.orgId)
        .run();
    }
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "program.guardrails_updated", "program", programId, body);
    return c.json({
      data: guardrailsWithoutSecret(await db.prepare("SELECT * FROM program_guardrails WHERE program_id = ?").bind(programId).first<Record<string, unknown>>()),
      // Partner codes in Shopify now being changed to the new buyer discount.
      shopifyCodesUpdating: discountChange.codes,
    });
  });

  // 2. Direct Partner Invitations (Pre-approved links with optional VIP Group + Custom Commission Override)
  app.get("/v1/programs/:id/invitations", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    if (ctx.restrictedProgramId && programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const rows = (
      await db
        .prepare("SELECT * FROM affiliate_invitations WHERE org_id = ? AND program_id = ? ORDER BY created_at DESC LIMIT 100")
        .bind(ctx.orgId, programId)
        .all<Record<string, unknown>>()
    ).results;
    // The invite token is a bearer credential for the invitee: list responses never carry it.
    return c.json({ data: rows.map(({ invite_token: _inviteToken, ...rest }) => rest) });
  });

  app.post("/v1/programs/:id/invitations", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    if (ctx.restrictedProgramId && programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id, name, status, currency FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string; name: string; status: string; currency: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    if (progOwned.status !== "active") {
      return c.json({ error: { code: "program_not_active", message: "Resume this program before inviting partners to it." } }, 409);
    }
    const body = ((await c.req.json().catch(() => null)) ?? {}) as {
      email?: unknown;
      displayName?: string;
      groupId?: string | null;
      customRateBps?: number | null;
      personalMessage?: string;
    };
    const inviteEmail = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(inviteEmail) || inviteEmail.length > 254) {
      return c.json(validationErrorBody([{ field: "email", message: "Enter a valid email address." }]), 400);
    }
    if (body.personalMessage != null && (typeof body.personalMessage !== "string" || body.personalMessage.length > 2000)) {
      return c.json(validationErrorBody([{ field: "personalMessage", message: "personalMessage must be text of at most 2000 characters." }]), 400);
    }
    if (body.displayName != null && (typeof body.displayName !== "string" || body.displayName.trim().length > 120)) {
      return c.json(validationErrorBody([{ field: "displayName", message: "displayName must be text of at most 120 characters." }]), 400);
    }
    // The invitation goes to people who never asked for it: the only link in it is the invitation itself.
    for (const field of ["personalMessage", "displayName"] as const) {
      if (containsLink(body[field] ?? "")) {
        return c.json(validationErrorBody([{ field, message: "Leave links out: the email already has a button to accept your invitation." }]), 400);
      }
    }
    const alreadyPartner = await db
      .prepare("SELECT id, status FROM affiliates WHERE org_id = ? AND program_id = ? AND normalized_email = ? LIMIT 1")
      .bind(ctx.orgId, programId, normalizeEmail(inviteEmail))
      .first<{ id: string; status: string }>();
    if (alreadyPartner) {
      return c.json(
        {
          error: {
            code: "already_partner",
            message: `This email already belongs to a partner in this program (status: ${alreadyPartner.status}).`,
            affiliateId: alreadyPartner.id,
          },
        },
        409,
      );
    }
    // A custom rate on an invitation becomes a partner-specific commission rule when it is
    // accepted, so it carries the same bounds and the same permission as editing commission rules.
    if (body.customRateBps != null) {
      if (!Number.isInteger(body.customRateBps) || body.customRateBps < 0 || body.customRateBps > 10_000) {
        return c.json(validationErrorBody([{ field: "customRateBps", message: "customRateBps must be an integer between 0 and 10000 basis points" }]), 400);
      }
      const inviteActor = getAuthenticatedActor?.(c.req.raw);
      if (inviteActor && !hasActorPermission(inviteActor, "programs:write")) {
        return c.json(
          { error: { code: "forbidden_insufficient_role", message: "Setting a custom commission rate on an invitation requires programs:write" } },
          403,
        );
      }
    }
    if (body.groupId) {
      const grpOwned = await db
        .prepare("SELECT id FROM affiliate_groups WHERE id = ? AND org_id = ? AND program_id = ? LIMIT 1")
        .bind(body.groupId, ctx.orgId, programId)
        .first();
      if (!grpOwned) return c.json(validationErrorBody([{ field: "groupId", message: "groupId must be a partner group in this program" }]), 400);
    }
    const now = Date.now();
    const expiresAt = now + 14 * 86_400_000;
    const inviteOrigin = new URL(c.req.url).origin;
    const sendInviteEmail = async (
      inviteToken: string,
      displayName: string | null,
      personalMessage: string | null,
      offered: { groupId: string | null; customRateBps: number | null },
    ) => {
      // The program ID makes the page show this program's name and terms, not the workspace's newest one.
      const brand = await loadPartnerEmailBrand(db, service, { orgId: ctx.orgId, programId, origin: inviteOrigin });
      const portalUrl = await service.partnerPortalUrl(ctx.orgId, { id: programId }, { portalOrigin: inviteOrigin });
      const inviteUrl = withLinkParams(portalJoinUrl(portalUrl), { invite: inviteToken });
      const terms = await loadInviteTerms(db, { orgId: ctx.orgId, programId, ...offered });
      const sent = await service.dispatchAndLogEmail(db, {
        orgId: ctx.orgId,
        programId,
        template: "partner.direct_invitation",
        to: inviteEmail,
        fromName: partnerSenderName(progOwned.name),
        ...renderPartnerInvitationEmail(brand, {
          displayName,
          acceptUrl: inviteUrl,
          offer: describeInviteOffer(brand, terms, progOwned.currency),
          personalMessage,
        }),
      });
      // The invitation counts either way; when its email was refused (a daily limit, a blocked address), the
      // brand is told to share the link itself.
      return { inviteUrl, emailSent: sent.delivered, ...(sent.errorCode ? { emailErrorCode: sent.errorCode } : {}) };
    };
    // Inviting the same address again resends the pending invitation (with a fresh expiry)
    // instead of creating a second one.
    const pendingInvite = await db
      .prepare("SELECT * FROM affiliate_invitations WHERE org_id = ? AND program_id = ? AND email = ? AND status = 'pending' LIMIT 1")
      .bind(ctx.orgId, programId, inviteEmail)
      .first<{
        id: string;
        invite_token: string;
        display_name: string | null;
        personal_message: string | null;
        group_id: string | null;
        custom_rate_bps: number | null;
      }>();
    if (pendingInvite) {
      // Terms named in this request replace the earlier ones (the email names them); the rest stays as it was.
      const offered = {
        groupId: body.groupId === undefined ? pendingInvite.group_id : body.groupId || null,
        customRateBps: body.customRateBps === undefined ? pendingInvite.custom_rate_bps : body.customRateBps,
      };
      const displayName = body.displayName?.trim() || pendingInvite.display_name;
      await db
        .prepare("UPDATE affiliate_invitations SET expires_at = ?, display_name = ?, personal_message = COALESCE(?, personal_message), group_id = ?, custom_rate_bps = ? WHERE id = ? AND org_id = ?")
        .bind(expiresAt, displayName, body.personalMessage ?? null, offered.groupId, offered.customRateBps, pendingInvite.id, ctx.orgId)
        .run();
      const invite = await sendInviteEmail(
        pendingInvite.invite_token,
        displayName,
        // A message saved before links were refused goes out without it.
        body.personalMessage ?? (containsLink(pendingInvite.personal_message ?? "") ? null : pendingInvite.personal_message),
        offered,
      );
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "invitation.resent", "invitation", pendingInvite.id, {
        email: inviteEmail,
        ...(offered.groupId !== pendingInvite.group_id ? { groupId: offered.groupId } : {}),
        ...(offered.customRateBps !== pendingInvite.custom_rate_bps ? { customRateBps: offered.customRateBps } : {}),
      });
      return c.json(
        { data: await db.prepare("SELECT * FROM affiliate_invitations WHERE id = ?").bind(pendingInvite.id).first(), ...invite, resent: true },
        200,
      );
    }
    const id = createId("inv", now);
    const token = createId("ofinv", now).replace(/_/g, "");
    await db
      .prepare(
        `INSERT INTO affiliate_invitations (id, org_id, program_id, email, display_name, group_id, custom_rate_bps, invite_token, personal_message, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        programId,
        inviteEmail,
        body.displayName?.trim() || null,
        body.groupId ?? null,
        body.customRateBps ?? null,
        token,
        body.personalMessage ?? null,
        expiresAt,
        now,
      )
      .run();

    const invite = await sendInviteEmail(token, body.displayName?.trim() || null, body.personalMessage ?? null, {
      groupId: body.groupId ?? null,
      customRateBps: body.customRateBps ?? null,
    });
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "invitation.created", "invitation", id, {
      email: inviteEmail,
      ...(body.groupId ? { groupId: body.groupId } : {}),
      ...(body.customRateBps != null ? { customRateBps: body.customRateBps } : {}),
    });
    return c.json({ data: await db.prepare("SELECT * FROM affiliate_invitations WHERE id = ?").bind(id).first(), ...invite }, 201);
  });

  app.delete("/v1/invitations/:id", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const id = c.req.param("id");
    const invRow = await db
      .prepare("SELECT program_id, status FROM affiliate_invitations WHERE id = ? AND org_id = ?")
      .bind(id, ctx.orgId)
      .first<{ program_id: string; status: string }>();
    if (!invRow) return c.json({ error: { code: "not_found", message: "Invitation not found" } }, 404);
    if (ctx.restrictedProgramId && invRow.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (invRow.status !== "pending") {
      return c.json({ error: { code: "invitation_not_pending", message: `This invitation was already ${invRow.status}.` } }, 409);
    }
    await db
      .prepare("UPDATE affiliate_invitations SET status = 'revoked' WHERE id = ? AND org_id = ? AND status = 'pending'")
      .bind(id, ctx.orgId)
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "invitation.revoked", "invitation", id);
    return c.json({ revoked: true, id });
  });

  app.get("/portal/api/invitations/:token", async (c) => {
    const { db } = await initRequest(c.req.raw);
    const token = c.req.param("token");
    const inv = await db
      .prepare("SELECT * FROM affiliate_invitations WHERE invite_token = ? LIMIT 1")
      .bind(token)
      .first<{
        id: string;
        org_id: string;
        program_id: string;
        email: string;
        display_name: string | null;
        custom_rate_bps: number | null;
        personal_message: string | null;
        status: string;
        expires_at: number;
      }>();
    if (!inv || inv.status !== "pending" || inv.expires_at < Date.now()) {
      return c.json({ error: { code: "invalid_invite", message: "Invitation is invalid, expired, or already accepted" } }, 404);
    }
    const prog = await db
      .prepare("SELECT id, name, slug, currency FROM programs WHERE id = ? LIMIT 1")
      .bind(inv.program_id)
      .first<{ id: string; name: string; slug: string; currency: string }>();
    return c.json({
      valid: true,
      email: inv.email,
      displayName: inv.display_name,
      customRateBps: inv.custom_rate_bps,
      personalMessage: inv.personal_message,
      programId: inv.program_id,
      programName: prog?.name ?? "Partner Program",
      programSlug: prog?.slug ?? "",
      expiresAt: inv.expires_at,
    });
  });

  app.post("/portal/api/invitations/:token/accept", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const token = c.req.param("token");
    const body = (await c.req.json().catch(() => ({}))) as { displayName?: string; password?: string; preferredCouponCode?: string; locale?: string; referralHandle?: string; applicationAnswers?: unknown };
    if (body.password !== undefined && body.password.length > 0 && body.password.length < 8) {
      return c.json({ error: { code: "weak_password", message: "Password must be at least 8 characters" } }, 400);
    }
    const inv = await db
      .prepare("SELECT * FROM affiliate_invitations WHERE invite_token = ? AND status = 'pending'")
      .bind(token)
      .first<{
        id: string;
        org_id: string;
        program_id: string;
        email: string;
        display_name: string | null;
        group_id: string | null;
        custom_rate_bps: number | null;
        expires_at: number;
      }>();
    if (!inv || inv.expires_at < Date.now()) {
      return c.json({ error: { code: "invalid_invite", message: "Invitation is invalid or expired" } }, 404);
    }
    // The name is shown in brand and partner emails: a typed one follows the display-name rule, and
    // the one the brand put on the invite (or the email's local part) is cleaned.
    const inviteNameError = partnerDisplayNameError(body.displayName);
    if (inviteNameError) return c.json({ error: { code: "invalid_display_name", message: inviteNameError, field: "displayName" } }, 400);
    const now = Date.now();
    const displayName =
      body.displayName?.trim() || sanitizePartnerDisplayName(inv.display_name) || sanitizePartnerDisplayName(inv.email.split("@")[0]) || "Partner";
    const pwHash = body.password ? await hashPassword(body.password) : null;

    // Gracefully upgrade if an affiliate application already exists for this email in the same program, EXCEPT banned fraudsters!
    const existingAff = await db
      .prepare("SELECT id, password_hash, status, email_verified_at FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND normalized_email = ? AND gdpr_redacted_at IS NULL LIMIT 1")
      .bind(inv.org_id, inv.program_id, ctx.envMode === "test" ? "test" : "live", normalizeEmail(inv.email))
      .first<{ id: string; password_hash: string | null; status: string; email_verified_at: number | null }>();

    if (existingAff?.status === "banned_fraud") {
      await db.prepare("UPDATE affiliate_invitations SET status = 'revoked' WHERE id = ?").bind(inv.id).run();
      return c.json(
        { error: { code: "account_suspended", message: "This partner account has been permanently suspended for policy violations." } },
        403,
      );
    }

    // An invitation link is visible to the brand that sent it (and anyone it was forwarded to), so it
    // is not proof of who controls an existing partner account. It must never sign someone in to an
    // account that already exists, nor change that account's status (a paused or rejected partner is
    // not reactivated by an old link). The existing partner signs in with their own password instead.
    if (existingAff) {
      return c.json(
        {
          error: {
            code: "existing_partner_sign_in",
            message: "You already have a partner account for this program. Sign in with your password (or reset it) to continue.",
          },
        },
        409,
      );
    }
    if (!body.password || body.password.length < 8) {
      return c.json(
        { error: { code: "password_required", message: "Please choose a password (at least 8 characters) to activate your partner portal." } },
        400,
      );
    }

    // A code the partner chose is checked before the account exists, so they can pick another one. It is
    // stored on the partner and issued by the approval below, as for any application.
    const affEnv: "live" | "test" = ctx.envMode === "test" ? "test" : "live";
    const preferredInviteCode = typeof body.preferredCouponCode === "string" ? normalizeCouponCode(body.preferredCouponCode) : "";
    if (preferredInviteCode) {
      if (preferredInviteCode.length < 3 || preferredInviteCode.length > 22) {
        return c.json(
          { error: { code: "invalid_coupon_code", message: "Your preferred promo code needs 3–22 letters, digits, '-' or '_'.", field: "preferredCouponCode" } },
          400,
        );
      }
      const takenErr = await preferredCouponCodeTakenError(db, {
        orgId: inv.org_id,
        programId: inv.program_id,
        envMode: affEnv,
        code: preferredInviteCode,
        now,
      });
      if (takenErr) return c.json({ error: takenErr }, 409);
      const codeErr = await partnerChosenCouponCodeError(db, service, inv.org_id, inv.program_id, preferredInviteCode, affEnv);
      if (codeErr) return c.json({ error: { code: codeErr.code, message: codeErr.message, field: "preferredCouponCode" } }, codeErr.status);
    }
    const inviteGuard = await db
      .prepare("SELECT default_locale FROM program_guardrails WHERE program_id = ?")
      .bind(inv.program_id)
      .first<{ default_locale: string | null }>()
      .catch(nullIfMissingSchema);
    const inviteLocale = resolveRequestLocale(c.req.raw, body.locale ?? inviteGuard?.default_locale).locale;

    const inviteProgram = await db.prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?").bind(inv.program_id, inv.org_id).first<ProgramRow>();
    if (!inviteProgram) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    const typedHandle = typeof body.referralHandle === "string" ? body.referralHandle.trim() : "";
    const derivedHandle = `${displayName.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 14) || "vip"}${createId("aff", now).slice(-4).toLowerCase()}`;
    const chosenHandle = await choosePartnerHandle(db, { program: inviteProgram, typed: typedHandle, fallback: derivedHandle, now });
    if ("error" in chosenHandle) return c.json({ error: chosenHandle.error }, 400);

    const affId = createId("aff", now);
    {
      const handle = chosenHandle.handle;
      await db
        .prepare(
          `INSERT INTO affiliates (id, org_id, program_id, env_mode, group_id, referral_handle, email, normalized_email, display_name, password_hash, status, application_answers_json, accepted_terms_version,
             preferred_locale, preferred_coupon_code, created_at, approved_at, email_verified_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, NULL)`,
        )
        .bind(affId, inv.org_id, inv.program_id, ctx.envMode, inv.group_id, handle, inv.email, normalizeEmail(inv.email), displayName, pwHash,
          JSON.stringify(partnerSuppliedApplicationAnswers(body.applicationAnswers)), inviteProgram.terms_version ?? 1,
          inviteLocale, preferredInviteCode || null, now, now)
        .run();
    }

    if (inv.custom_rate_bps && inv.custom_rate_bps > 0) {
      await db
        .prepare(
          `INSERT INTO commission_rules (id, org_id, program_id, scope_type, scope_target_id, priority, calc_type, initial_rate_bps, renewal_rate_bps, recurrence_mode, active, created_at)
           VALUES (?, ?, ?, 'affiliate_override', ?, 300, 'percentage', ?, ?, 'recurring_lifetime', 1, ?)`,
        )
        .bind(createId("rul", now), inv.org_id, inv.program_id, affId, inv.custom_rate_bps, inv.custom_rate_bps, now)
        .run();
    }

    const inviteCtx = await tenantContextForOrg(ports, c.req.raw, ctx, inv.org_id);
    const approved = await service.approveAffiliate(db, inviteCtx, affId, new URL(c.req.url).origin);
    await db
      .prepare("UPDATE affiliate_invitations SET status = 'accepted', accepted_affiliate_id = ? WHERE id = ?")
      .bind(affId, inv.id)
      .run();

    const portalToken = await signPayloadToken(
      { sub: affId, orgId: inv.org_id, programId: inv.program_id, iat: now, scope: "portal_session", exp: now + 7 * 86_400_000 },
      secretRes.secret,
    );
    const isHttpsInv = new URL(c.req.url).protocol === "https:";
    c.header(
      "Set-Cookie",
      `of_portal_sess=${portalToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 86_400}${isHttpsInv ? "; Secure" : ""}`,
      { append: true },
    );
    return c.json({ affiliateId: affId, status: "active", couponCode: approved.autoCoupon?.code ?? null, token: portalToken }, 201);
  });

  // 3. Live Test Webhook Trigger (`POST /v1/webhooks/:id/test`)
  app.post("/v1/webhooks/:id/test", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    try {
      const result = await service.sendTestWebhook(db, ctx.orgId, c.req.param("id"), ctx.envMode);
      return c.json({ data: result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Test webhook failed";
      if (msg.includes("not found")) {
        return c.json({ error: { code: "not_found", message: msg } }, 404);
      }
      throw err;
    }
  });

  // 4. Durable Workflow Runs Inspector (`GET /v1/workflows/runs`)
  app.get("/v1/workflows/runs", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = (
      await db
        .prepare("SELECT * FROM workflow_runs WHERE org_id = ? ORDER BY started_at DESC LIMIT 50")
        .bind(ctx.orgId)
        .all<Record<string, unknown>>()
    ).results;
    // What a run was given and returned names partners, orders and amounts.
    const actor = getAuthenticatedActor?.(c.req.raw);
    const full = !actor || (["affiliates:read", "conversions:read", "ledger:read"] as const).every((p) => hasActorPermission(actor, p));
    return c.json({ data: full ? rows : rows.map(({ input_json: _i, steps_json: _s, output_json: _o, error_message: _e, ...r }) => r) });
  });

  // 5. VIP Affiliate Group Auto-Promotion (`POST /v1/programs/:id/auto-upgrade-tiers`)
  app.post("/v1/programs/:id/auto-upgrade-tiers", async (c) => {
    const { ctx, db, service, ports } = await initRequest(c.req.raw);
    // Same plan gate as creating VIP tiers: after a downgrade to a plan without VIP auto-tiers the
    // existing tiers stay, but nobody is promoted automatically anymore.
    const vipGate = await ports.quota.check(ctx, "vip_auto_tiers");
    if (!vipGate.allowed) {
      return c.json(
        { error: { code: "plan_upgrade_required", message: vipGate.reason ?? "VIP tiers need the Growth plan or higher", upgradeTier: vipGate.upgradeTier } },
        403,
      );
    }
    const upgrades = await service.evaluateVipTierUpgrades(db, ctx, c.req.param("id"));
    return c.json({ upgradedCount: upgrades.length, upgrades });
  });

  // 6. 2-Tier MLM Sub-Affiliate Downline Tree (`GET /v1/affiliates/:id/downline`)
  app.get("/v1/affiliates/:id/downline", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const parentId = c.req.param("id");
    const parent = await db
      .prepare("SELECT id FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(parentId, ctx.orgId)
      .first<{ id: string }>();
    if (!parent) return c.json({ error: { code: "not_found", message: "Partner not found" } }, 404);
    const subAffiliates = (
      await db
        .prepare(
          `SELECT a.id, a.display_name, a.email, a.referral_handle, a.status, a.created_at,
                  COALESCE((SELECT COUNT(*) FROM conversions cv WHERE cv.affiliate_id = a.id AND cv.env_mode = ? AND cv.status = 'approved'), 0) as approved_conversions,
                  COALESCE((SELECT SUM(cm.amount_minor) FROM commissions cm WHERE cm.affiliate_id = ? AND cm.env_mode = ? AND cm.commission_tier = 2 AND cm.status NOT IN ('flagged_hold', 'voided', 'clawed_back') AND cm.conversion_id IN (SELECT id FROM conversions WHERE affiliate_id = a.id AND env_mode = ?)), 0) as tier2_earned_minor
           FROM affiliates a
           WHERE +a.org_id = ? AND +a.env_mode = ? AND a.parent_affiliate_id = ?
           ORDER BY a.created_at DESC`,
        )
        .bind(ctx.envMode, parentId, ctx.envMode, ctx.envMode, ctx.orgId, ctx.envMode, parentId)
        .all()
    ).results;
    return c.json({ parentAffiliateId: parentId, downlineCount: subAffiliates.length, data: subAffiliates });
  });

  // Everything one partner was paid or asked for: scheduled payouts, withdrawals and declined requests in one list.
  app.get("/v1/affiliates/:id/payouts", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const limit = Math.min(500, Math.max(1, Math.round(Number(c.req.query("limit")) || 200)));
    const partner = await db
      .prepare("SELECT id, program_id FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string; program_id: string }>();
    if (!partner || (ctx.restrictedProgramId && partner.program_id !== ctx.restrictedProgramId)) {
      return c.json({ error: { code: "not_found", message: "Partner not found" } }, 404);
    }
    const rows = (
      await db
        .prepare(
          // A request that became a payout is shown once, as the payout.
          `SELECT * FROM (
             SELECT pi.id, 'payout' AS kind, pi.id AS reference, pi.amount_minor, COALESCE(pi.tax_withheld_minor, 0) AS tax_withheld_minor, pi.currency,
                    pi.payout_rail, CASE WHEN pi.status = 'locked' AND pb.status = 'awaiting_funding' THEN 'awaiting_funding'
                         WHEN pi.status IN ('locked', 'sent') AND pb.execution_mode = 'manual_export' THEN 'awaiting_funding' ELSE pi.status END AS status,
                    pi.failure_reason AS reason, pi.created_at, pi.settled_at, pi.batch_id, pi.external_transfer_id
             FROM payout_items pi LEFT JOIN payout_batches pb ON pb.id = pi.batch_id
             WHERE pi.affiliate_id = ? AND pi.org_id = ?
             UNION ALL
             SELECT pr.id, 'request', pr.invoice_number, pr.requested_amount_minor, 0, pr.currency,
                    pr.payout_rail, pr.status, pr.note, pr.requested_at, NULL, NULL, NULL
             FROM payout_requests pr
             WHERE pr.affiliate_id = ? AND +pr.org_id = ? AND pr.payout_item_id IS NULL
           ) ORDER BY created_at DESC, id DESC LIMIT ?`,
        )
        .bind(partner.id, ctx.orgId, partner.id, ctx.orgId, limit + 1)
        .all<{
          id: string;
          kind: "payout" | "request";
          reference: string;
          amount_minor: number;
          tax_withheld_minor: number;
          currency: string;
          payout_rail: string | null;
          status: string;
          reason: string | null;
          created_at: number;
          settled_at: number | null;
          batch_id: string | null;
          external_transfer_id: string | null;
        }>()
    ).results;
    return c.json({ data: rows.slice(0, limit), hasMore: rows.length > limit });
  });

  const EU_MEMBER_STATE_CODES = new Set([
    "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE",
    "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  ]);

  // 7. US 1099-NEC + EU DAC7 Tax Schedule Compliance Export + Merchant Tax Form Review (`W-9` / `W-8BEN` / `DAC7`)
  // Who can be paid now in one program, and what holds the others back.
  app.get("/v1/programs/:id/payout-readiness", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const program = await db
      .prepare("SELECT id, currency, min_payout_minor FROM programs WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string; currency: string; min_payout_minor: number | null }>();
    if (!program) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    const now = new Date();
    const since = Number(c.req.query("paidSince"));
    const paidSinceMs = Number.isFinite(since) && since > 0 ? Math.round(since) : Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    const scope = { orgId: ctx.orgId, envMode: ctx.envMode, programId: program.id };
    const [{ rows, summary, truncated, settings }, failedPayouts, openPayoutRuns, facts] = await Promise.all([
      service.payoutReadiness(db, ctx, program),
      loadFailedPayouts(db, { ...scope, limit: 200 }),
      loadOpenPayoutRuns(db, scope),
      loadPayoutFacts(db, { ...scope, paidSinceMs }),
    ]);
    return c.json({
      data: rows,
      summary,
      failedPayouts,
      openPayoutRuns,
      ...facts,
      truncated,
      programId: program.id,
      currency: program.currency,
      minPayoutMinor: settings.minPayoutMinor,
      executionMode: settings.executionMode,
      requireVerifiedTaxForm: settings.requireVerifiedTaxForm,
      maxPartnersPerRun: MAX_PARTNERS_PER_RUN,
    });
  });

  // The same, as totals for every program of the workspace: each in its own currency, with its own rules.
  app.get("/v1/payout-readiness", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const allowed = getAuthenticatedActor?.(c.req.raw)?.programIds ?? null;
    // Someone with several programs, but not all, gets the ones they have, not only the open one.
    const only = allowed ? null : (ctx.restrictedProgramId ?? null);
    const programs = (
      await db
        .prepare(
          `SELECT p.id, p.name, p.slug, p.status, p.currency, p.min_payout_minor, p.branding_json
           FROM programs p
           WHERE p.org_id = ? AND (? IS NULL OR p.id = ?)
             AND EXISTS (SELECT 1 FROM affiliate_balances_projection b
                         WHERE b.org_id = p.org_id AND b.program_id = p.id AND COALESCE(b.env_mode, 'live') = ? AND (b.payable_minor > 0 OR b.pending_minor > 0))
           ORDER BY p.created_at, p.id LIMIT 100`,
        )
        .bind(ctx.orgId, only, only, ctx.envMode)
        .all<{ id: string; name: string; slug: string; status: string; currency: string; min_payout_minor: number | null; branding_json: string }>()
    ).results.filter((p) => !allowed || allowed.includes(p.id));
    const data: Array<Record<string, unknown>> = [];
    for (let i = 0; i < programs.length; i += 5) {
      data.push(
        ...(await Promise.all(
          programs.slice(i, i + 5).map(async (p) => {
            const { summary, settings, truncated } = await service.payoutReadiness(db, ctx, p);
            const gate =
              settings.executionMode === "manual_export"
                ? { allowed: true }
                : await ports.quota.check(ctx, settings.executionMode === "self_managed_api" ? "byok_auto_payout" : "cloud_auto_payout");
            return {
              programId: p.id,
              name: p.name,
              status: p.status,
              currency: p.currency,
              brandingJson: p.branding_json,
              executionMode: settings.executionMode,
              minPayoutMinor: settings.minPayoutMinor,
              planAllowsPayouts: gate.allowed,
              truncated,
              ...summary,
            };
          }),
        )),
      );
    }
    return c.json({ data, maxPartnersPerRun: MAX_PARTNERS_PER_RUN });
  });

  app.get("/v1/programs/:id/tax-profiles", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const rows = (
      await db
        .prepare(
          `SELECT tp.*, a.display_name, a.email, a.referral_handle
           FROM affiliate_tax_profiles tp
           JOIN affiliates a ON a.id = tp.affiliate_id
           WHERE tp.org_id = ? AND tp.program_id = ? AND COALESCE(a.env_mode, 'live') = ?
           ORDER BY tp.signed_at DESC`,
        )
        .bind(ctx.orgId, programId, ctx.envMode)
        .all<Record<string, unknown>>()
    ).results;
    return c.json({ data: rows.map((r) => sanitizeTaxProfileRow(r)) });
  });

  app.post("/v1/tax-profiles/:affiliateId/review", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const affiliateId = c.req.param("affiliateId");
    const body = (await c.req.json()) as {
      decision: "verified" | "rejected";
      reviewNote?: string;
      backupWithholdingBps?: number;
    };
    const tp = await db
      .prepare("SELECT * FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
      .bind(affiliateId, ctx.orgId)
      .first<{ affiliate_id: string; program_id: string; status: string; backup_withholding_bps?: number }>();
    if (!tp) return c.json({ error: { code: "not_found", message: "Tax profile not found" } }, 404);

    const withholdingBps =
      body.backupWithholdingBps !== undefined
        ? Math.max(0, Math.min(5000, Math.round(Number(body.backupWithholdingBps))))
        : (tp.backup_withholding_bps ?? 0);

    const now = Date.now();
    if (body.decision === "verified") {
      await db.batch([
        db
          .prepare(
            "UPDATE affiliate_tax_profiles SET status = 'verified', review_note = ?, backup_withholding_bps = ?, verified_at = ? WHERE affiliate_id = ? AND org_id = ?",
          )
          .bind(body.reviewNote?.trim() ?? null, withholdingBps, now, affiliateId, ctx.orgId),
        db
          .prepare("UPDATE payout_requests SET status = 'requested', tax_verified_snapshot = 1 WHERE affiliate_id = ? AND +org_id = ? AND status = 'held_missing_tax'")
          .bind(affiliateId, ctx.orgId),
      ]);
    } else {
      const note = body.reviewNote?.trim() || "Tax form requires correction — please re-sign in your Partner Portal.";
      await db
        .prepare(
          "UPDATE affiliate_tax_profiles SET status = 'rejected', review_note = ?, backup_withholding_bps = ?, verified_at = NULL WHERE affiliate_id = ? AND org_id = ?",
        )
        .bind(note, withholdingBps, affiliateId, ctx.orgId)
        .run();

      const [aff, prog, bal] = await Promise.all([
        db
          .prepare("SELECT display_name, email, preferred_locale FROM affiliates WHERE id = ? AND org_id = ?")
          .bind(affiliateId, ctx.orgId)
          .first<{ display_name: string; email: string; preferred_locale: string | null }>(),
        db
          .prepare("SELECT name, currency, branding_json FROM programs WHERE id = ? AND org_id = ?")
          .bind(tp.program_id, ctx.orgId)
          .first<{ name: string; currency: string; branding_json: string }>(),
        db
          .prepare("SELECT payable_minor FROM affiliate_balances_projection WHERE affiliate_id = ?")
          .bind(affiliateId)
          .first<{ payable_minor: number }>(),
      ]);
      if (aff && prog) {
        const branding = JSON.parse(prog.branding_json || "{}") as { primaryColor?: string };
        const mail = renderTaxFormActionRequiredEmail(
          {
            brandName: prog.name,
            primaryColorHex: branding.primaryColor ?? "#5b6f00",
            portalUrl: await service.partnerPortalUrl(ctx.orgId, { id: tp.program_id }, { portalOrigin: new URL(c.req.url).origin, tab: "earnings" }),
            locale: normalizeLocale(aff.preferred_locale),
          },
          {
            displayName: `${aff.display_name} (${note})`,
            payableMinor: bal?.payable_minor ?? 0,
            currency: prog.currency,
          },
        );
        await service.dispatchAndLogEmail(db, {
          orgId: ctx.orgId,
          programId: tp.program_id,
          template: "partner.tax_form_rejected",
          to: aff.email,
          fromName: `${prog.name} Tax Compliance`,
          ...mail,
        });
      }
    }

    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "finance",
      `tax_profile.${body.decision}`,
      "affiliate",
      affiliateId,
      { reviewNote: body.reviewNote ?? null },
    );
    const updatedTp = await db
      .prepare("SELECT * FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(affiliateId)
      .first<Record<string, unknown>>();
    return c.json({ data: sanitizeTaxProfileRow(updatedTp) });
  });

  async function buildProgramTax1099Schedule(
    db: D1Database,
    orgId: string,
    programId: string,
    taxYear: number,
    thresholdUsdMinorOverride?: number,
    timeZone = "America/New_York",
  ) {
    const thresholdUsdMinor =
      thresholdUsdMinorOverride != null && Number.isFinite(thresholdUsdMinorOverride) && thresholdUsdMinorOverride > 0
        ? Math.round(thresholdUsdMinorOverride)
        : getFederal1099NecThresholdUsdMinor(taxYear);
    // A payment belongs to the calendar year in which it was made in the payer's time zone, not UTC.
    const yearStartMs = zonedMidnightUtcMs(taxYear, timeZone);
    const yearEndMs = zonedMidnightUtcMs(taxYear + 1, timeZone);
    const rows = (
      await db
        .prepare(
          `SELECT a.id as affiliate_id, a.display_name, a.email,
                  COALESCE((
                    SELECT SUM(pi.amount_minor)
                    FROM payout_items pi
                    JOIN payout_batches pb ON pb.id = pi.batch_id
                    WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id
                      AND COALESCE(pb.env_mode, 'live') = 'live'
                      AND pi.status = 'settled'
                      AND COALESCE(pi.settled_at, pi.created_at) >= ?
                      AND COALESCE(pi.settled_at, pi.created_at) < ?
                  ), 0) as paid_minor,
                  COALESCE((
                    SELECT SUM(COALESCE(pi.tax_withheld_minor, 0))
                    FROM payout_items pi
                    JOIN payout_batches pb ON pb.id = pi.batch_id
                    WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id
                      AND COALESCE(pb.env_mode, 'live') = 'live'
                      AND pi.status = 'settled'
                      AND COALESCE(pi.settled_at, pi.created_at) >= ?
                      AND COALESCE(pi.settled_at, pi.created_at) < ?
                  ), 0) as tax_withheld_minor,
                  COALESCE((
                    SELECT SUM(pi.amount_minor)
                    FROM payout_items pi
                    JOIN payout_batches pb ON pb.id = pi.batch_id
                    WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id
                      AND COALESCE(pb.env_mode, 'live') = 'live'
                      AND pi.status = 'settled'
                      AND pi.payout_rail NOT IN ('stripe_connect', 'paypal')
                      AND COALESCE(pi.settled_at, pi.created_at) >= ?
                      AND COALESCE(pi.settled_at, pi.created_at) < ?
                  ), 0) as direct_1099_nec_minor,
                  COALESCE((
                    SELECT SUM(pi.amount_minor)
                    FROM payout_items pi
                    JOIN payout_batches pb ON pb.id = pi.batch_id
                    WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id
                      AND COALESCE(pb.env_mode, 'live') = 'live'
                      AND pi.status = 'settled'
                      AND pi.payout_rail IN ('stripe_connect', 'paypal')
                      AND COALESCE(pi.settled_at, pi.created_at) >= ?
                      AND COALESCE(pi.settled_at, pi.created_at) < ?
                  ), 0) as processor_1099_k_minor,
                  COALESCE(p.currency, 'USD') as currency,
                  tp.legal_name, tp.entity_type, tp.llc_tax_classification, tp.tax_form_type, tp.tin_last4, tp.country_code, tp.status as tax_status, tp.expires_at as tax_expires_at
           FROM affiliates a
           JOIN programs p ON p.id = a.program_id
           LEFT JOIN affiliate_tax_profiles tp ON tp.affiliate_id = a.id
           WHERE a.org_id = ? AND a.program_id = ? AND a.env_mode = 'live'
           ORDER BY paid_minor DESC`,
        )
        .bind(yearStartMs, yearEndMs, yearStartMs, yearEndMs, yearStartMs, yearEndMs, yearStartMs, yearEndMs, orgId, programId)
        .all<{
          affiliate_id: string;
          display_name: string;
          email: string;
          paid_minor: number;
          tax_withheld_minor: number;
          direct_1099_nec_minor: number;
          processor_1099_k_minor: number;
          currency: string;
          legal_name: string | null;
          entity_type: string | null;
          llc_tax_classification?: string | null;
          tax_form_type: string | null;
          tin_last4: string | null;
          country_code: string | null;
          tax_status: string | null;
          tax_expires_at: number | null;
        }>()
    ).results;

    // The 1099-NEC threshold applies per payee per payer (this workspace), so a partner paid in
    // several programs is assessed on the combined amount. Payees are matched by email.
    const orgWide = (
      await db
        .prepare(
          `SELECT LOWER(a.email) AS payee, COALESCE(p.currency, 'USD') AS currency,
                  SUM(CASE WHEN pi.payout_rail NOT IN ('stripe_connect', 'paypal') THEN pi.amount_minor ELSE 0 END) AS direct_minor
           FROM payout_items pi
           JOIN payout_batches pb ON pb.id = pi.batch_id
           JOIN affiliates a ON a.id = pi.affiliate_id
           JOIN programs p ON p.id = pb.program_id
           WHERE pi.org_id = ? AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled'
             AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?
           GROUP BY LOWER(a.email), COALESCE(p.currency, 'USD')`,
        )
        .bind(orgId, yearStartMs, yearEndMs)
        .all<{ payee: string; currency: string; direct_minor: number }>()
        .catch(() => ({ results: [] as Array<{ payee: string; currency: string; direct_minor: number }> }))
    ).results;
    const orgWideDirectUsdByPayee = new Map<string, number>();
    for (const o of orgWide) {
      const ccy = (o.currency || "USD").toUpperCase();
      const usd = ccy === "USD" ? o.direct_minor : convertCurrencyMinor(o.direct_minor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
      orgWideDirectUsdByPayee.set(o.payee, (orgWideDirectUsdByPayee.get(o.payee) ?? 0) + usd);
    }

    return {
      thresholdUsdMinor,
      timeZone,
      yearStartMs,
      yearEndMs,
      items: rows.map((r) => {
        const ccy = (r.currency || "USD").toUpperCase();
        const directUsdMinor =
          ccy === "USD"
            ? r.direct_1099_nec_minor
            : convertCurrencyMinor(r.direct_1099_nec_minor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
        const taxWithheldUsdMinor =
          ccy === "USD"
            ? r.tax_withheld_minor
            : convertCurrencyMinor(r.tax_withheld_minor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
        const isForeignExempt =
          r.tax_form_type === "W8BEN" || r.tax_form_type === "W8BENE" || (r.country_code != null && r.country_code !== "US");
        const llcClass = (r.llc_tax_classification ?? "").toUpperCase();
        const isCorporateExempt =
          r.entity_type === "corporation" ||
          r.entity_type === "c_corporation" ||
          r.entity_type === "s_corporation" ||
          (r.entity_type === "llc" && (llcClass === "C" || llcClass === "S"));
        // IRS Form 1099-NEC Box 1 >= threshold ($2,000 for >= 2026 per OBBBA P.L. 119-21; $600 for <= 2025) OR ANY Box 4 federal backup tax withheld (> $0)!
        const payeeDirectUsdMinor = Math.max(directUsdMinor, orgWideDirectUsdByPayee.get((r.email ?? "").toLowerCase()) ?? 0);
        const requires1099Nec =
          !isForeignExempt && ((!isCorporateExempt && payeeDirectUsdMinor >= thresholdUsdMinor) || taxWithheldUsdMinor > 0);
        return {
          ...r,
          direct_1099_nec_usd_minor: directUsdMinor,
          workspace_direct_1099_nec_usd_minor: payeeDirectUsdMinor,
          tax_withheld_usd_minor: taxWithheldUsdMinor,
          federalTaxWithheldMinor: r.tax_withheld_minor,
          federalTaxWithheldUsdMinor: taxWithheldUsdMinor,
          taxYear,
          thresholdUsdMinor,
          requires1099Nec,
          coveredBy1099K: r.processor_1099_k_minor > 0 && payeeDirectUsdMinor < thresholdUsdMinor && taxWithheldUsdMinor === 0,
        };
      }),
    };
  }

  app.get("/v1/programs/:id/tax-1099", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const taxParams = parseTaxReportParams(c.req.query("year"), c.req.query("timeZone"));
    if ("error" in taxParams) return c.json(validationErrorBody([{ field: taxParams.field, message: taxParams.error }]), 400);
    const { taxYear, timeZone } = taxParams;
    const overrideThreshold = c.req.query("thresholdMinor") ? Number(c.req.query("thresholdMinor")) : undefined;
    const { thresholdUsdMinor, items: schedule } = await buildProgramTax1099Schedule(
      db,
      ctx.orgId,
      programId,
      taxYear,
      overrideThreshold,
      timeZone,
    );
    return c.json({
      taxYear,
      timeZone,
      thresholdMinor: thresholdUsdMinor,
      reportableCount: schedule.filter((s) => s.requires1099Nec).length,
      data: schedule,
    });
  });

  app.get("/v1/programs/:id/tax-1099/export.csv", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const taxGate = await ports.quota.check(ctx, "tax_compliance_export");
    if (!taxGate.allowed) {
      return c.json(
        { error: { code: "plan_upgrade_required", message: taxGate.reason ?? "1099-NEC tax exports need the Growth plan or higher", upgradeTier: taxGate.upgradeTier } },
        403,
      );
    }
    const programId = c.req.param("id");
    const taxParams = parseTaxReportParams(c.req.query("year"), c.req.query("timeZone"));
    if ("error" in taxParams) return c.json(validationErrorBody([{ field: taxParams.field, message: taxParams.error }]), 400);
    const { taxYear, timeZone } = taxParams;
    const overrideThreshold = c.req.query("thresholdMinor") ? Number(c.req.query("thresholdMinor")) : undefined;
    const { items: schedule } = await buildProgramTax1099Schedule(db, ctx.orgId, programId, taxYear, overrideThreshold, timeZone);
    const lines = [
      "tax_year,affiliate_id,display_name,legal_name,entity_type,llc_tax_classification,email,country_code,tax_form_type,tin_last4,tax_status,total_settled_amount,direct_1099_nec_amount,box4_federal_tax_withheld,processor_1099_k_amount,currency,requires_1099_nec",
      ...schedule.map((r) => {
        const exp = getCurrencyMinorExponent(r.currency);
        const div = 10 ** exp;
        return [
          taxYear,
          escapeCsvCell(r.affiliate_id),
          escapeCsvCell(r.display_name),
          escapeCsvCell(r.legal_name ?? r.display_name),
          escapeCsvCell(r.entity_type ?? "individual"),
          escapeCsvCell(r.llc_tax_classification ?? ""),
          escapeCsvCell(r.email),
          escapeCsvCell(r.country_code ?? "US"),
          escapeCsvCell(r.tax_form_type ?? "UNSUBMITTED"),
          escapeCsvCell(r.tin_last4 ? `***-**-${r.tin_last4}` : ""),
          escapeCsvCell(r.tax_status ?? "unsubmitted"),
          (r.paid_minor / div).toFixed(exp),
          (r.direct_1099_nec_minor / div).toFixed(exp),
          (r.tax_withheld_minor / div).toFixed(exp),
          (r.processor_1099_k_minor / div).toFixed(exp),
          escapeCsvCell(r.currency),
          r.requires1099Nec ? "YES" : "NO",
        ].join(",");
      }),
    ];
    return new Response(lines.join("\n") + "\n", {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="openfiliate-1099-nec-${taxYear}.csv"`,
      },
    });
  });

  async function buildProgramTaxDac7Schedule(db: D1Database, orgId: string, programId: string, taxYear: number) {
    const q1Start = Date.UTC(taxYear, 0, 1);
    const q2Start = Date.UTC(taxYear, 3, 1);
    const q3Start = Date.UTC(taxYear, 6, 1);
    const q4Start = Date.UTC(taxYear, 9, 1);
    const yearEnd = Date.UTC(taxYear + 1, 0, 1);

    const rows = (
      await db
        .prepare(
          `SELECT a.id as affiliate_id, a.display_name, a.email,
                  COALESCE(p.currency, 'EUR') as currency,
                  tp.legal_name, tp.entity_type, tp.tax_form_type, tp.tin_last4, tp.tin_encrypted,
                  tp.tin_issuing_country, tp.vat_id, tp.birth_date, tp.business_reg_number,
                  tp.permanent_establishment_countries_json, tp.address_line, tp.country_code, tp.status as tax_status,
                  COALESCE((SELECT SUM(MAX(0, pi.amount_minor - COALESCE(pi.tax_withheld_minor, 0))) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q1_amount_minor,
                  COALESCE((SELECT COUNT(*) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q1_tx_count,
                  COALESCE((SELECT SUM(MAX(0, pi.amount_minor - COALESCE(pi.tax_withheld_minor, 0))) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q2_amount_minor,
                  COALESCE((SELECT COUNT(*) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q2_tx_count,
                  COALESCE((SELECT SUM(MAX(0, pi.amount_minor - COALESCE(pi.tax_withheld_minor, 0))) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q3_amount_minor,
                  COALESCE((SELECT COUNT(*) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q3_tx_count,
                  COALESCE((SELECT SUM(MAX(0, pi.amount_minor - COALESCE(pi.tax_withheld_minor, 0))) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q4_amount_minor,
                  COALESCE((SELECT COUNT(*) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as q4_tx_count,
                  COALESCE((SELECT SUM(COALESCE(pi.tax_withheld_minor, 0)) FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.affiliate_id = a.id AND pb.program_id = a.program_id AND COALESCE(pb.env_mode, 'live') = 'live' AND pi.status = 'settled' AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?), 0) as total_tax_withheld_minor
           FROM affiliates a
           JOIN programs p ON p.id = a.program_id
           LEFT JOIN affiliate_tax_profiles tp ON tp.affiliate_id = a.id
           WHERE a.org_id = ? AND a.program_id = ? AND a.env_mode = 'live'`,
        )
        .bind(
          q1Start, q2Start, q1Start, q2Start,
          q2Start, q3Start, q2Start, q3Start,
          q3Start, q4Start, q3Start, q4Start,
          q4Start, yearEnd, q4Start, yearEnd,
          q1Start, yearEnd,
          orgId, programId,
        )
        .all<{
          affiliate_id: string;
          display_name: string;
          email: string;
          currency: string;
          legal_name: string | null;
          entity_type: string | null;
          tax_form_type: string | null;
          tin_last4: string | null;
          tin_encrypted: string | null;
          tin_issuing_country: string | null;
          vat_id: string | null;
          birth_date: string | null;
          business_reg_number: string | null;
          permanent_establishment_countries_json: string | null;
          address_line: string | null;
          country_code: string | null;
          tax_status: string | null;
          q1_amount_minor: number;
          q1_tx_count: number;
          q2_amount_minor: number;
          q2_tx_count: number;
          q3_amount_minor: number;
          q3_tx_count: number;
          q4_amount_minor: number;
          q4_tx_count: number;
          total_tax_withheld_minor: number;
        }>()
    ).results;

    return rows
      .map((r) => {
        let peCountries: string[] = [];
        try {
          const parsed = JSON.parse(r.permanent_establishment_countries_json || "[]");
          if (Array.isArray(parsed)) peCountries = parsed.map((c) => String(c).toUpperCase());
        } catch {
          peCountries = [];
        }
        const cc = (r.country_code ?? "").toUpperCase();
        const isEuSeller =
          EU_MEMBER_STATE_CODES.has(cc) ||
          r.tax_form_type === "DAC7" ||
          peCountries.some((pe) => EU_MEMBER_STATE_CODES.has(pe));
        const totalSettledMinor = r.q1_amount_minor + r.q2_amount_minor + r.q3_amount_minor + r.q4_amount_minor;
        const totalTxCount = r.q1_tx_count + r.q2_tx_count + r.q3_tx_count + r.q4_tx_count;
        const ccy = (r.currency || "EUR").toUpperCase();
        const totalSettledEurMinor =
          ccy === "EUR"
            ? totalSettledMinor
            : convertCurrencyMinor(totalSettledMinor, ccy, "EUR", resolveFxRateMicros(ccy, "EUR"));
        const { tin_encrypted, permanent_establishment_countries_json: _peJson, ...rest } = r;
        // EU Directive 2021/514 (DAC7): personal/promotional services performed by EU sellers have NO €2,000/30-tx small-seller exemption (which applies only to sale of goods)
        const reportableDac7 = isEuSeller && totalSettledMinor > 0;
        return {
          ...rest,
          has_encrypted_tin: Boolean(tin_encrypted),
          permanent_establishment_countries: peCountries,
          total_settled_minor: totalSettledMinor,
          total_settled_eur_minor: totalSettledEurMinor,
          total_tx_count: totalTxCount,
          isEuSeller,
          reportableDac7,
          taxYear,
        };
      })
      .filter((r) => r.isEuSeller || r.total_settled_minor > 0)
      .sort((a, b) => b.total_settled_eur_minor - a.total_settled_eur_minor);
  }

  app.get("/v1/programs/:id/tax-dac7", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const taxYear = Number(c.req.query("year") ?? new Date().getUTCFullYear());
    const schedule = await buildProgramTaxDac7Schedule(db, ctx.orgId, programId, taxYear);
    return c.json({
      taxYear,
      directive: "EU_2021_514_DAC7",
      reportableCount: schedule.filter((s) => s.reportableDac7).length,
      data: schedule,
    });
  });

  app.get("/v1/programs/:id/tax-dac7/export.csv", async (c) => {
    const { ctx, db, ports } = await initRequest(c.req.raw);
    const taxGate = await ports.quota.check(ctx, "tax_compliance_export");
    if (!taxGate.allowed) {
      return c.json(
        { error: { code: "plan_upgrade_required", message: taxGate.reason ?? "DAC7 tax exports need the Growth plan or higher", upgradeTier: taxGate.upgradeTier } },
        403,
      );
    }
    const programId = c.req.param("id");
    const taxYear = Number(c.req.query("year") ?? new Date().getUTCFullYear());
    const schedule = await buildProgramTaxDac7Schedule(db, ctx.orgId, programId, taxYear);
    const lines = [
      "tax_year,affiliate_id,legal_name,entity_type,email,residence_country,tin_issuing_country,tin_last4,has_encrypted_tin,vat_id,birth_date,business_reg_number,pe_countries,q1_consideration,q1_tx_count,q2_consideration,q2_tx_count,q3_consideration,q3_tx_count,q4_consideration,q4_tx_count,taxes_withheld,total_consideration_eur,currency,reportable_dac7",
      ...schedule.map((r) => {
        const exp = getCurrencyMinorExponent(r.currency);
        const div = 10 ** exp;
        return [
          taxYear,
          escapeCsvCell(r.affiliate_id),
          escapeCsvCell(r.legal_name ?? r.display_name),
          escapeCsvCell(r.entity_type ?? "individual"),
          escapeCsvCell(r.email),
          escapeCsvCell(r.country_code ?? ""),
          escapeCsvCell(r.tin_issuing_country ?? r.country_code ?? ""),
          escapeCsvCell(r.tin_last4 ? `***${r.tin_last4}` : ""),
          r.has_encrypted_tin ? "YES" : "NO",
          escapeCsvCell(r.vat_id ?? ""),
          escapeCsvCell(r.birth_date ?? ""),
          escapeCsvCell(r.business_reg_number ?? ""),
          escapeCsvCell(r.permanent_establishment_countries.join(";")),
          (r.q1_amount_minor / div).toFixed(exp),
          r.q1_tx_count,
          (r.q2_amount_minor / div).toFixed(exp),
          r.q2_tx_count,
          (r.q3_amount_minor / div).toFixed(exp),
          r.q3_tx_count,
          (r.q4_amount_minor / div).toFixed(exp),
          r.q4_tx_count,
          ((r.total_tax_withheld_minor ?? 0) / div).toFixed(exp),
          (r.total_settled_eur_minor / 100).toFixed(2),
          escapeCsvCell(r.currency),
          r.reportableDac7 ? "YES" : "NO",
        ].join(",");
      }),
    ];
    return new Response(lines.join("\n") + "\n", {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="openfiliate-eu-dac7-${taxYear}.csv"`,
      },
    });
  });

  // 8. Public Program Metadata (for Branded Signup Page value prop + custom fields + Mandatory T&Cs!)
  app.get("/portal/api/public-program", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const programLookup = c.req.query("programId") || c.req.query("program") || c.req.query("slug");
    type PublicProgramLookupRow = {
      id: string;
      name: string;
      slug: string;
      currency: string;
      cookie_window_days: number;
      min_payout_minor: number;
      auto_approve_affiliates: number;
      mlm_enabled: number;
      terms_version: number;
      terms_markdown: string | null;
      branding_json: string;
    };
    const publicProgramCols =
      "id, name, slug, currency, cookie_window_days, min_payout_minor, auto_approve_affiliates, mlm_enabled, terms_version, terms_markdown, branding_json";
    // `programId` / `program` take the program ID (canonical); `slug` and a slug in `program` are
    // the deprecated form, resolved only inside this workspace. With several programs and none named the
    // page gets the list to choose from instead of whichever brand is newest.
    const ref = String(programLookup ?? "").trim();
    let found = await portalProgramFor(c, db, ctx, ref);
    let preview = false;
    if (!found.program && !found.problem.error.programs) {
      // Named, but not open yet (or paused). Its terms are shown only to somebody the brand invited, and to the
      // brand itself through a preview link; everybody else learns no more than that it isn't open.
      const unopened = await portalProgramFor(c, db, ctx, ref, { unopened: true });
      if (unopened.program) {
        const programId = unopened.program.id;
        const secret = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
        const claims = secret.ok
          ? await verifyPayloadToken<{ sub: string }>(c.req.query("preview") ?? "", secret.secret, { expectedScope: SIGNUP_PREVIEW_SCOPE })
          : null;
        preview = claims?.sub === programId;
        const inviteToken = c.req.query("invite");
        const invited =
          !preview && inviteToken
            ? await db
                .prepare("SELECT 1 AS ok FROM affiliate_invitations WHERE invite_token = ? AND program_id = ? AND status = 'pending' AND expires_at >= ?")
                .bind(inviteToken, programId, Date.now())
                .first()
            : null;
        if (!preview && !invited) return c.json({ data: null, notOpen: true });
        found = unopened;
      }
    }
    const prog = found.program
      ? await db
          .prepare(`SELECT ${publicProgramCols} FROM programs WHERE id = ? AND org_id = ?`)
          .bind(found.program.id, found.program.org_id)
          .first<PublicProgramLookupRow>()
      : null;
    if (!prog) return c.json({ data: null, ...(found.problem?.error.programs ? { programs: found.problem.error.programs } : {}) });
    const rule = await publicDefaultRule(db, prog.id);
    // Partners see only the program's real terms; nothing is invented when a value isn't set.
    const publicCurrency = (prog as { currency?: string }).currency ?? "USD";
    const publicTerms = rule ? commissionTermsOf(toCommissionRule(rule)) : null;
    const guard = await db
      .prepare(
        "SELECT buyer_discount_label, custom_signup_fields_json, default_locale, i18n_overrides_json, require_business_email, landing_page_json FROM program_guardrails WHERE program_id = ?",
      )
      .bind(prog.id)
      .first<{
        buyer_discount_label: string | null;
        require_business_email?: number | null;
        landing_page_json?: string | null;
        custom_signup_fields_json: string;
        default_locale?: string | null;
        i18n_overrides_json?: string | null;
      }>()
      .catch(() => null);
    const termsLocale = resolveRequestLocale(c.req.raw, guard?.default_locale).locale;
    return c.json({
      ...(preview ? { preview: true } : {}),
      data: {
        ...prog,
        cookieWindowDays: prog.cookie_window_days,
        minPayoutMinor: prog.min_payout_minor,
        autoApprove: prog.auto_approve_affiliates === 1,
        requireBusinessEmail: guard?.require_business_email === 1,
        mlmEnabled: prog.mlm_enabled === 1,
        defaultRatePct: rule && rule.calc_type !== "flat" ? (rule.initial_rate_bps ?? 0) / 100 : null,
        recurrenceMode: rule?.recurrence_mode ?? null,
        commissionTerms: publicTerms,
        commissionSummary: describeCommissionTerms(publicTerms, (minor) => formatLocalizedMoney(minor, publicCurrency, termsLocale), termsLocale),
        buyerDiscountLabel: guard?.buyer_discount_label ?? null,
        customSignupFields: guard?.custom_signup_fields_json ? JSON.parse(guard.custom_signup_fields_json) : [],
        defaultLocale: normalizeLocale(guard?.default_locale),
        i18nOverrides: parseCustomI18nOverridesJson(guard?.i18n_overrides_json),
        googleOAuthEnabled: Boolean(bindings.GOOGLE_CLIENT_ID?.trim() && bindings.GOOGLE_CLIENT_SECRET?.trim()),
        // The brand's recruiting page, only once they publish it.
        landingPage: (() => {
          const lp = parseLandingPage(guard?.landing_page_json);
          return lp.enabled ? lp : null;
        })(),
      },
    });
  });

  // 9. Partner Forgot Password & Single-Use Signed Token Reset Flow
  // Partner email verification: (re)send the link for the signed-in membership.
  app.post("/portal/api/verify-email/send", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, {
      allowPausedRead: true,
      allowReadScopeMutation: true,
    });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const aff = portalAuth.affiliate;
    const row = await db
      .prepare(
        "SELECT email_verified_at, program_id, preferred_locale FROM affiliates WHERE id = ? AND org_id = ? LIMIT 1",
      )
      .bind(aff.id, aff.org_id)
      .first<{ email_verified_at: number | null; program_id: string; preferred_locale: string | null }>();
    if (!row) return c.json({ error: { code: "not_found", message: "Partner account not found" } }, 404);
    if (row.email_verified_at) return c.json({ ok: true, alreadyVerified: true });
    if (!(await checkAuthRateLimit(db, `portal_email_verify:${aff.org_id}:${aff.id}`, 3, 900_000))) {
      return c.json(
        { error: { code: "rate_limit_exceeded", message: "A verification email was sent recently. Check your inbox or try again in a few minutes." } },
        429,
      );
    }
    await sendPartnerEmailVerification(db, service, secretRes.secret, new URL(c.req.url).origin, {
      affiliateId: aff.id,
      orgId: aff.org_id,
      programId: row.program_id,
      email: aff.email,
      locale: row.preferred_locale,
    });
    return c.json({ ok: true, sent: true });
  });

  // Partner email verification: confirm the emailed single-purpose token.
  app.post("/portal/api/verify-email/confirm", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const body = (await c.req.json().catch(() => ({}))) as { token?: string };
    const claims = await verifyPayloadToken<{ sub: string; orgId: string; email: string; scope?: string }>(
      String(body.token ?? ""),
      secretRes.secret,
      { expectedScope: "portal_email_verify" },
    );
    if (!claims?.sub || !claims.orgId || !claims.email) {
      return c.json({ error: { code: "invalid_token", message: "Verification link is invalid or expired. Request a new one from your portal." } }, 401);
    }
    // Bound to the row AND the address it was issued for: a later email change voids old links.
    const row = await db
      .prepare(
        "SELECT id, program_id, password_hash, email_verified_at FROM affiliates WHERE id = ? AND org_id = ? AND LOWER(email) = LOWER(?) AND gdpr_redacted_at IS NULL",
      )
      .bind(claims.sub, claims.orgId, claims.email)
      .first<{ id: string; program_id: string; password_hash: string | null; email_verified_at: number | null }>();
    const confirmBound = await boundPortalProgram(c.req.raw);
    if (!row || (confirmBound && row.program_id !== confirmBound)) {
      return c.json({ error: { code: "invalid_token", message: "Verification link no longer matches this account." } }, 401);
    }
    // Verifying connects this account to the address's other programs. Anyone can sign up with someone
    // else's address and a password of their own, and the owner then opens this link. So unless the browser
    // that opens it is signed in to this very account, an address with other accounts here gets this one
    // without the password and sessions made before the proof: the owner signs in by email or sets a password.
    let passwordCleared = false;
    if (!row.email_verified_at && row.password_hash) {
      const session = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
      if (!session.ok || session.affiliate.id !== row.id) {
        passwordCleared = Boolean(
          await db
            .prepare("SELECT 1 AS ok FROM affiliates WHERE +org_id = ? AND LOWER(email) = LOWER(?) AND id != ? AND gdpr_redacted_at IS NULL LIMIT 1")
            .bind(claims.orgId, claims.email, row.id)
            .first(),
        );
      }
    }
    const nowVerified = Date.now();
    await db
      .prepare(
        `UPDATE affiliates SET email_verified_at = COALESCE(email_verified_at, ?),
           password_hash = CASE WHEN ? = 1 THEN NULL ELSE password_hash END,
           password_updated_at = CASE WHEN ? = 1 THEN ? ELSE password_updated_at END,
           sessions_valid_after = CASE WHEN ? = 1 THEN ? ELSE sessions_valid_after END
         WHERE id = ? AND org_id = ?`,
      )
      .bind(nowVerified, passwordCleared ? 1 : 0, passwordCleared ? 1 : 0, nowVerified, passwordCleared ? 1 : 0, nowVerified + 1, row.id, claims.orgId)
      .run();
    return c.json({ ok: true, verified: true, ...(passwordCleared ? { signInAgain: true } : {}) });
  });

  app.post("/portal/api/forgot-password", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const body = (await c.req.json()) as { email: string; programId?: string; programSlug?: string };
    const cleanEmail = (body.email ?? "").trim().toLowerCase();
    const fpIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `portal_pw_reset:${ctx.orgId}:${fpIp}:${cleanEmail}`, 6, 300_000))) {
      return c.json({ ok: true, message: "If an account exists, a password reset link has been sent." });
    }
    if (cleanEmail && !(await checkAuthRateLimit(db, `portal_pw_reset:acct:${ctx.orgId}:${cleanEmail}`, 5, 3_600_000))) {
      return c.json({ ok: true, message: "If an account exists, a password reset link has been sent." });
    }
    const hasScopedOrg =
      Boolean(c.req.header("X-OpenFiliate-Org")) ||
      !isSharedDefaultOrg(ctx.orgId);
    // The domain's own program, else the one the page names (`programId`, or the deprecated `programSlug`
    // inside this workspace). A named program without an account for this address sends nothing: the reset
    // never moves on to another program or workspace.
    const namedProgram = programRefFromInput(body);
    const resetProgramId =
      (await boundPortalProgram(c.req.raw)) ??
      (await resolvePortalProgramRef(db, namedProgram, { orgId: ctx.orgId, hasScopedOrg }))?.id ??
      (namedProgram || null);
    type ResetAccount = { id: string; org_id: string; program_id: string; email: string; password_hash: string | null; status: string; preferred_locale: string | null };
    const resetColumns = "id, org_id, program_id, email, password_hash, status, preferred_locale";
    const resetOrder = "(CASE WHEN status = 'active' THEN 0 ELSE 1 END), COALESCE(last_seen_at, 0) DESC, created_at DESC LIMIT 5";
    let accounts = (
      await db
        .prepare(
          `SELECT ${resetColumns} FROM affiliates WHERE +org_id = ? AND LOWER(email) = LOWER(?) AND (? IS NULL OR program_id = ?) AND gdpr_redacted_at IS NULL ORDER BY ${resetOrder}`,
        )
        .bind(ctx.orgId, cleanEmail, resetProgramId, resetProgramId)
        .all<ResetAccount>()
    ).results;
    if (accounts.length === 0 && !hasScopedOrg) {
      accounts = (
        await db
          .prepare(
            `SELECT ${resetColumns} FROM affiliates WHERE LOWER(email) = LOWER(?) AND (? IS NULL OR program_id = ?) AND gdpr_redacted_at IS NULL ORDER BY ${resetOrder}`,
          )
          .bind(cleanEmail, resetProgramId, resetProgramId)
          .all<ResetAccount>()
      ).results;
    }
    // Every program has its own password. With none named, each active account gets a mail from and about
    // its own program (the answer here can't say that there are several).
    const active = accounts.filter((a) => a.status === "active");
    for (const aff of active.length > 0 ? active : accounts.slice(0, 1)) {
      const ph = (await sha256Hex(aff.password_hash ?? "none")).slice(0, 16);
      const resetToken = await signPayloadToken(
        { sub: aff.id, email: cleanEmail, orgId: aff.org_id, ph, scope: "portal_pw_reset", exp: Date.now() + 30 * 60_000 },
        secretRes.secret,
      );
      const origin = new URL(c.req.url).origin;
      const resetUrl = withLinkParams(await service.partnerPortalUrl(aff.org_id, { id: aff.program_id }, { portalOrigin: origin }), { reset: resetToken });
      const brand = await loadPartnerEmailBrand(db, service, { orgId: aff.org_id, programId: aff.program_id, origin, locale: aff.preferred_locale });
      await service.dispatchAndLogEmail(db, {
        orgId: aff.org_id,
        programId: aff.program_id,
        template: "partner.password_reset",
        to: aff.email,
        fromName: partnerSenderName(brand.brandName),
        ...renderPasswordResetEmail(brand, { resetUrl, audienceLabel: brand.brandName }),
      });
    }
    // Never leak email existence
    return c.json({ ok: true, message: "If an account exists, a password reset link has been sent." });
  });

  app.post("/portal/api/reset-password", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const body = (await c.req.json()) as { token: string; newPassword: string };
    if (!body.newPassword || body.newPassword.length < 8) {
      return c.json({ error: { code: "weak_password", message: "Password must be at least 8 characters" } }, 400);
    }
    const claims = await verifyPayloadToken<{ sub: string; email?: string; orgId: string; ph?: string; scope?: string }>(
      body.token ?? "",
      secretRes.secret,
      { expectedScope: "portal_pw_reset" },
    );
    if (!claims) {
      return c.json({ error: { code: "invalid_token", message: "Reset link is invalid or expired" } }, 401);
    }
    const aff = await db
      .prepare("SELECT id, org_id, program_id, email, password_hash FROM affiliates WHERE id = ? AND org_id = ? LIMIT 1")
      .bind(claims.sub, claims.orgId)
      .first<{ id: string; org_id: string; program_id: string; email: string; password_hash: string | null }>();
    const resetBound = await boundPortalProgram(c.req.raw);
    if (!aff || (resetBound && aff.program_id !== resetBound)) {
      return c.json({ error: { code: "not_found", message: "Partner account not found" } }, 404);
    }
    if (claims.ph) {
      const currentPh = (await sha256Hex(aff.password_hash ?? "none")).slice(0, 16);
      if (!timingSafeEqualString(currentPh, claims.ph)) {
        return c.json({ error: { code: "token_already_used", message: "This reset link has already been used" } }, 401);
      }
    }
    const pwHash = await hashPassword(body.newPassword);
    const nowReset = Date.now();
    // Only the account the link was made for: sign-in checks each program's own password, so changing the
    // password of one brand must not change (or reveal) the account at another. The emailed single-use link
    // proves control of the address, and this account now has a password chosen by that owner: verified.
    await db
      .prepare("UPDATE affiliates SET password_hash = ?, password_updated_at = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND org_id = ?")
      .bind(pwHash, nowReset, nowReset, aff.id, aff.org_id)
      .run();
    return c.json({ ok: true, message: "Password updated! You can now sign in." });
  });

  // =========================================================================
  // 10. REAL R2 CREATIVE BINARY UPLOAD & DOWNLOAD
  // =========================================================================
  app.post("/v1/creatives/upload", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      title: string;
      assetType?: "banner_image" | "video_broll" | "swipe_copy" | "story_stamp" | "deep_link";
      fileName: string;
      mimeType: string;
      base64Data: string;
      dimensions?: string;
      contentTemplate?: string;
    };
    fillProgramFromKey(ctx, body);
    // Required fields, named, instead of a crash on the missing file data.
    {
      const missing: Array<{ field: string; message: string }> = [];
      for (const [field, why] of [
        ["programId", "the program the creative belongs to"],
        ["title", "a short name partners see"],
        ["fileName", "the file name, e.g. banner.png"],
        ["base64Data", "the file content, Base64-encoded (a data: URL is fine)"],
      ] as const) {
        const v = (body as Record<string, unknown> | null)?.[field];
        if (typeof v !== "string" || !v.trim()) missing.push({ field, message: `${field} is required: ${why}` });
      }
      if (missing.length) return c.json(validationErrorBody(missing), 400);
    }
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const ALLOWED_CREATIVE_MIMES = new Set([
      "image/png",
      "image/jpeg",
      "image/jpg",
      "image/webp",
      "image/gif",
      "video/mp4",
      "video/webm",
      "application/pdf",
      "application/octet-stream",
    ]);
    const cleanMime = (body.mimeType || "application/octet-stream").trim().toLowerCase();
    if (!ALLOWED_CREATIVE_MIMES.has(cleanMime)) {
      return c.json(
        {
          error: {
            code: "unsupported_mime_type",
            message: "Creative assets must be PNG, JPEG, WebP, GIF, MP4, WebM, or PDF.",
          },
        },
        400,
      );
    }
    const now = Date.now();
    const id = createId("ast", now);
    const safeName = (body.fileName || "asset.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
    const r2Key = `creatives/${ctx.orgId}/${id}_${safeName}`;
    const rawBase64 = body.base64Data.includes(",") ? body.base64Data.split(",")[1]! : body.base64Data;
    // Enforce 25MB raw upload ceiling BEFORE base64 decoding to prevent Worker isolate memory exhaustion
    if (rawBase64.length > 34_000_000) {
      return c.json({ error: { code: "payload_too_large", message: "Creative asset exceeds 25MB maximum upload size" } }, 413);
    }
    let binStr: string;
    try {
      binStr = atob(rawBase64);
    } catch {
      return c.json({ error: { code: "invalid_base64", message: "Malformed base64 creative data" } }, 400);
    }
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);

    let storedKey: string | null = null;
    let fallbackTemplate = body.contentTemplate ?? null;
    if (bindings.ASSETS_R2) {
      try {
        await bindings.ASSETS_R2.put(r2Key, bytes, {
          httpMetadata: { contentType: cleanMime },
        });
      } catch {
        return c.json(
          { error: { code: "storage_unavailable", message: "The file could not be stored right now. Please try again in a moment." } },
          503,
        );
      }
      storedKey = r2Key;
    } else if (bytes.byteLength <= 512_000) {
      fallbackTemplate = `data:${cleanMime};base64,${rawBase64}`;
    } else {
      // Without object storage only small files can be kept inline; saving the record without the
      // file would publish a creative partners cannot download.
      return c.json(
        {
          error: {
            code: "file_storage_not_configured",
            message: "Files over 500 KB need object storage (an R2 bucket bound as ASSETS_R2). Upload a smaller file or configure storage.",
          },
        },
        413,
      );
    }

    try {
      await db
        .prepare(
          `INSERT INTO creative_assets (id, org_id, program_id, asset_type, visibility, allowed_group_ids_json, title, r2_object_key, content_template, dimensions, created_at)
           VALUES (?, ?, ?, ?, 'public', '[]', ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          ctx.orgId,
          body.programId,
          body.assetType ?? "banner_image",
          body.title.trim(),
          storedKey,
          fallbackTemplate,
          body.dimensions ?? `${bytes.byteLength}B`,
          now,
        )
        .run();
    } catch (err) {
      // Don't leave an unreferenced file behind.
      if (storedKey && bindings.ASSETS_R2) await bindings.ASSETS_R2.delete(storedKey).catch(() => {});
      throw err;
    }
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "creative.uploaded", "creative", id, {
      r2Key: storedKey,
      bytes: bytes.byteLength,
    });
    return c.json({ data: await db.prepare("SELECT * FROM creative_assets WHERE id = ?").bind(id).first() }, 201);
  });

  const buildCreativeSecurityHeaders = (mimeType: string): Record<string, string> => {
    const clean = mimeType.toLowerCase();
    const isSafeInline =
      clean.startsWith("image/png") ||
      clean.startsWith("image/jpeg") ||
      clean.startsWith("image/jpg") ||
      clean.startsWith("image/webp") ||
      clean.startsWith("image/gif") ||
      clean.startsWith("video/mp4") ||
      clean.startsWith("video/webm");
    return {
      "Content-Type": isSafeInline ? clean : "application/octet-stream",
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'",
      ...(isSafeInline ? {} : { "Content-Disposition": "attachment" }),
    };
  };

  const renderCreativeBinary = async (
    bindings: EngineBindings,
    row: { org_id: string; r2_object_key: string | null; content_template: string | null },
    c: Context,
  ) => {
    if (isOwnCreativeFileKey(row.r2_object_key, row.org_id) && bindings.ASSETS_R2) {
      const obj = await bindings.ASSETS_R2.get(row.r2_object_key);
      if (obj) {
        return new Response(obj.body, {
          status: 200,
          headers: buildCreativeSecurityHeaders(obj.httpMetadata?.contentType ?? "application/octet-stream"),
        });
      }
    }
    if (row.content_template?.startsWith("data:")) {
      const [meta, b64] = row.content_template.split(",");
      const mime = meta?.replace(/^data:/, "").replace(/;base64$/, "") || "application/octet-stream";
      const bin = atob(b64 ?? "");
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return new Response(out, { status: 200, headers: buildCreativeSecurityHeaders(mime) });
    }
    return c.json({ error: { code: "file_unavailable", message: "This file is no longer available. Ask the brand to upload it again." } }, 404);
  };

  app.get("/v1/creatives/:id/file", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const row = await db
      .prepare("SELECT org_id, r2_object_key, content_template, title FROM creative_assets WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ org_id: string; r2_object_key: string | null; content_template: string | null; title: string }>();
    if (!row) return c.json({ error: { code: "not_found" } }, 404);
    return renderCreativeBinary(bindings, row, c);
  });

  app.get("/portal/api/creatives/:id/file", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const hasScopedOrg =
      Boolean(c.req.header("X-OpenFiliate-Org")) ||
      !isSharedDefaultOrg(ctx.orgId);
    const row = await db
      .prepare(
        "SELECT id, org_id, program_id, r2_object_key, content_template, title, visibility, allowed_group_ids_json FROM creative_assets WHERE id = ?",
      )
      .bind(c.req.param("id"))
      .first<{
        id: string;
        org_id: string;
        program_id: string;
        r2_object_key: string | null;
        content_template: string | null;
        title: string;
        visibility: string;
        allowed_group_ids_json: string;
      }>();
    if (!row) return c.json({ error: { code: "not_found" } }, 404);
    if (hasScopedOrg && row.org_id !== ctx.orgId) {
      return c.json({ error: { code: "not_found" } }, 404);
    }
    // Only an explicitly public creative is served without signing in; anything else (group-private,
    // or a value this code doesn't know) needs a merchant or an allowed partner of the program.
    if (row.visibility !== "public") {
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
      const merchantAuth = await authenticateMerchantRequest({
        request: c.req.raw,
        db,
        orgId: row.org_id,
        signingSecret: secretRes.secret,
        requiredPermission: "affiliates:read",
        externalAuthVerifier,
        isDefaultSharedOrg: isSharedDefaultOrg,
      });
      if (!merchantAuth.ok || merchantAuth.actor.orgId !== row.org_id) {
        const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, {
          allowQueryToken: true,
        });
        if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
        const { affiliate: aff } = portalAuth;
        if (aff.org_id !== row.org_id || aff.program_id !== row.program_id) {
          return c.json({ error: { code: "not_found" } }, 404);
        }
        const allowed = JSON.parse(row.allowed_group_ids_json || "[]") as string[];
        if (!aff.group_id || !allowed.includes(aff.group_id)) {
          return c.json({ error: { code: "forbidden", message: "Creative asset is restricted to VIP partner groups" } }, 403);
        }
      }
    }
    return renderCreativeBinary(bindings, row, c);
  });

  app.delete("/v1/creatives/:id", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const row = await db
      .prepare("SELECT r2_object_key FROM creative_assets WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ r2_object_key: string | null }>();
    if (row && isOwnCreativeFileKey(row.r2_object_key, ctx.orgId) && bindings.ASSETS_R2) {
      await bindings.ASSETS_R2.delete(row.r2_object_key).catch(() => {});
    }
    await db.prepare("DELETE FROM creative_assets WHERE id = ? AND org_id = ?").bind(c.req.param("id"), ctx.orgId).run();
    return c.json({ deleted: true });
  });

  // =========================================================================
  // 11. CREATOR SYSTEM END-TO-END: CAMPAIGNS, BRIEFS & UGC DELIVERABLE BOUNTIES
  // =========================================================================
  app.get("/v1/programs/:id/campaigns", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = (
      await db
        .prepare("SELECT * FROM creator_campaigns WHERE org_id = ? AND program_id = ? ORDER BY created_at DESC")
        .bind(ctx.orgId, c.req.param("id"))
        .all()
    ).results;
    return c.json({ data: rows });
  });

  app.post("/v1/programs/:id/campaigns", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const gate = await ports.quota.check(ctx, "create_campaign");
    if (!gate.allowed) {
      return c.json({ error: { code: "plan_upgrade_required", message: gate.reason ?? "Upgrade required", upgradeTier: gate.upgradeTier } }, 403);
    }
    const body = (await c.req.json()) as {
      title: string;
      platform?: "tiktok" | "youtube" | "instagram" | "x" | "newsletter" | "podcast" | "blog" | "any";
      briefMarkdown?: string;
      deliverablesRequired?: string;
      flatBountyMinor?: number;
      bonusRateBps?: number;
      maxCreators?: number | null;
      deadlineAt?: number | null;
      requiresApproval?: boolean;
    };
    const campaignBountyError = checkCampaignBountyInput(c.req.raw, body.flatBountyMinor, body.bonusRateBps);
    if (campaignBountyError) return campaignBountyError;
    if (typeof body.title !== "string" || !body.title.trim() || body.title.trim().length > 200) {
      return c.json(validationErrorBody([{ field: "title", message: "title is required (1–200 characters)" }]), 400);
    }
    const now = Date.now();
    const id = createId("cmp", now);
    await db
      .prepare(
        `INSERT INTO creator_campaigns
          (id, org_id, program_id, title, platform, brief_markdown, deliverables_required, flat_bounty_minor, bonus_rate_bps, max_creators, requires_approval, status, deadline_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        programId,
        body.title.trim(),
        body.platform ?? "tiktok",
        body.briefMarkdown ?? "",
        body.deliverablesRequired ?? "1 dedicated video or post with coupon code & link",
        body.flatBountyMinor ?? 0,
        body.bonusRateBps ?? 0,
        body.maxCreators ?? null,
        body.requiresApproval ? 1 : 0,
        body.deadlineAt ?? null,
        now,
        now,
      )
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "campaign.created", "campaign", id, body);
    return c.json({ data: await db.prepare("SELECT * FROM creator_campaigns WHERE id = ?").bind(id).first() }, 201);
  });

  app.patch("/v1/campaigns/:campaignId", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as { status?: "active" | "paused" | "completed"; title?: string; flatBountyMinor?: number };
    const campaignPatchError = checkCampaignBountyInput(c.req.raw, body.flatBountyMinor, undefined);
    if (campaignPatchError) return campaignPatchError;
    if (body.status !== undefined && !["active", "paused", "completed"].includes(body.status)) {
      return c.json(validationErrorBody([{ field: "status", message: "status must be one of: active, paused, completed" }]), 400);
    }
    const existing = await db
      .prepare("SELECT * FROM creator_campaigns WHERE id = ? AND org_id = ?")
      .bind(c.req.param("campaignId"), ctx.orgId)
      .first<{ id: string; status: string; title: string; flat_bounty_minor: number }>();
    if (!existing) return c.json({ error: { code: "not_found" } }, 404);
    await db
      .prepare("UPDATE creator_campaigns SET status = ?, title = ?, flat_bounty_minor = ?, updated_at = ? WHERE id = ? AND org_id = ?")
      .bind(
        body.status ?? existing.status,
        body.title?.trim() ?? existing.title,
        body.flatBountyMinor ?? existing.flat_bounty_minor,
        Date.now(),
        existing.id,
        ctx.orgId,
      )
      .run();
    return c.json({ data: await db.prepare("SELECT * FROM creator_campaigns WHERE id = ?").bind(existing.id).first() });
  });

  app.delete("/v1/campaigns/:campaignId", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const id = c.req.param("campaignId");
    await db.batch([
      db.prepare("DELETE FROM creator_deliverables WHERE campaign_id = ? AND org_id = ?").bind(id, ctx.orgId),
      db.prepare("DELETE FROM creator_campaigns WHERE id = ? AND org_id = ?").bind(id, ctx.orgId),
    ]);
    return c.json({ deleted: true });
  });

  app.get("/v1/programs/:id/deliverables", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const listLimit = Math.min(500, Math.max(1, Number(c.req.query("limit")) || 100));
    const rows = (
      await db
        .prepare(
          `SELECT d.*, c.title as campaign_title, c.flat_bounty_minor as campaign_bounty_minor,
                  a.display_name as affiliate_name, a.referral_handle, a.email as affiliate_email
           FROM creator_deliverables d
           JOIN creator_campaigns c ON c.id = d.campaign_id
           JOIN affiliates a ON a.id = d.affiliate_id
           WHERE d.org_id = ? AND d.program_id = ? AND +a.env_mode = ?
           ORDER BY d.submitted_at DESC LIMIT ?`,
        )
        .bind(ctx.orgId, c.req.param("id"), ctx.envMode, listLimit + 1)
        .all()
    ).results;
    return c.json({ data: rows.slice(0, listLimit), hasMore: rows.length > listLimit });
  });

  app.post("/v1/deliverables/:id/review", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => null)) as {
      decision?: unknown;
      reviewerNote?: string;
    } | null;
    const decision = body?.decision;
    if (decision !== "approved" && decision !== "revision_requested" && decision !== "rejected") {
      return c.json(
        validationErrorBody([{ field: "decision", message: 'Use "approved", "revision_requested" or "rejected".' }]),
        400,
      );
    }
    const dlvScope = await db
      .prepare(
        "SELECT cc.program_id FROM creator_deliverables d JOIN creator_campaigns cc ON cc.id = d.campaign_id WHERE d.id = ? AND d.org_id = ?",
      )
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ program_id: string }>()
      .catch(() => null);
    if (!dlvScope) return c.json({ error: { code: "not_found", message: "Deliverable not found" } }, 404);
    if (ctx.restrictedProgramId && dlvScope.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    const res = await service.reviewCreatorDeliverable(db, ctx, c.req.param("id"), decision, body?.reviewerNote);
    return c.json({ data: res });
  });

  // Creator Portal Campaign & Deliverable Self-Service
  app.get("/portal/api/campaigns", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const campaigns = (
      await db
        .prepare("SELECT * FROM creator_campaigns WHERE org_id = ? AND program_id = ? AND status = 'active' ORDER BY created_at DESC")
        .bind(claims.orgId, claims.programId)
        .all()
    ).results;
    const deliverables = (
      await db
        .prepare("SELECT * FROM creator_deliverables WHERE affiliate_id = ? ORDER BY submitted_at DESC")
        .bind(claims.sub)
        .all()
    ).results;
    const applications = (
      await db
        .prepare("SELECT * FROM creator_campaign_applications WHERE affiliate_id = ? ORDER BY created_at DESC")
        .bind(claims.sub)
        .all()
        .catch(() => ({ results: [] }))
    ).results;
    return c.json({ campaigns, deliverables, applications });
  });

  app.post("/portal/api/campaigns/:id/apply", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const campaignId = c.req.param("id");
    const campaign = await db
      .prepare("SELECT * FROM creator_campaigns WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(campaignId, claims.orgId, claims.programId)
      .first<{ id: string; status: string; max_creators: number | null; deadline_at: number | null; requires_approval?: number }>();
    if (!campaign || campaign.status !== "active") {
      return c.json({ error: { code: "campaign_inactive", message: "Campaign is not active" } }, 400);
    }
    const now = Date.now();
    if (campaign.deadline_at != null && campaign.deadline_at < now) {
      return c.json({ error: { code: "campaign_expired", message: "Campaign deadline has passed" } }, 400);
    }
    if (campaign.max_creators != null) {
      const slotRow = await db
        .prepare("SELECT COUNT(*) as cnt FROM creator_campaign_applications WHERE campaign_id = ? AND status = 'approved'")
        .bind(campaignId)
        .first<{ cnt: number }>();
      if ((slotRow?.cnt ?? 0) >= campaign.max_creators) {
        return c.json({ error: { code: "campaign_slots_full", message: "All creator slots for this campaign are full" } }, 409);
      }
    }
    const body = (await c.req.json().catch(() => ({}))) as { pitchNote?: string };
    // The pitch is the partner's own words to the brand; an empty application is not useful.
    const pitchNote = (body.pitchNote ?? "").trim();
    if (pitchNote.length < 10 || pitchNote.length > 2000) {
      return c.json(
        validationErrorBody([{ field: "pitchNote", message: "Tell the brand why you're a good fit (10–2,000 characters)." }]),
        400,
      );
    }
    const appId = createId("cca", now);
    const initialStatus = campaign.requires_approval === 1 ? "applied" : "approved";
    // A declined application is not silently kept declined: the partner may apply again once the
    // program's re-apply rule allows it (null = after 30 days, 0 = immediately, -1 = never).
    const previous = await db
      .prepare("SELECT id, status, reviewed_at, created_at FROM creator_campaign_applications WHERE campaign_id = ? AND affiliate_id = ? AND org_id = ?")
      .bind(campaignId, claims.sub, claims.orgId)
      .first<{ id: string; status: string; reviewed_at: number | null; created_at: number }>();
    if (previous?.status === "rejected") {
      const guard = await db
        .prepare("SELECT reapply_cooldown_days FROM program_guardrails WHERE program_id = ? AND org_id = ?")
        .bind(claims.programId, claims.orgId)
        .first<{ reapply_cooldown_days: number | null }>()
        .catch(nullIfMissingSchema);
      const cooldownDays = guard?.reapply_cooldown_days ?? 30;
      const declinedAt = previous.reviewed_at ?? previous.created_at;
      const reapplyAt = cooldownDays < 0 ? null : declinedAt + cooldownDays * 86_400_000;
      if (reapplyAt === null || now < reapplyAt) {
        return c.json(
          {
            error: {
              code: "brief_application_declined",
              message:
                reapplyAt === null
                  ? "Your earlier application to this brief was declined."
                  : `Your earlier application to this brief was declined. You can apply again after ${new Date(reapplyAt).toISOString().slice(0, 10)}.`,
              ...(reapplyAt === null ? {} : { reapplyAfter: reapplyAt }),
            },
          },
          409,
        );
      }
      // The brand already said no once: a re-application always waits for a person to review it,
      // even on a brief that auto-approves first-time applicants.
      const reopened = await db
        .prepare(
          "UPDATE creator_campaign_applications SET status = 'applied', pitch_note = ?, reviewer_note = NULL, reviewed_at = NULL, created_at = ? WHERE id = ? AND org_id = ? AND status = 'rejected'",
        )
        .bind(pitchNote, now, previous.id, claims.orgId)
        .run();
      if ((reopened.meta?.changes ?? 0) > 0) {
        await service.writeAuditLog(db, claims.orgId, "affiliate", claims.sub, "creator.campaign_reapplied", "campaign", campaignId, {
          previousDeclineAt: declinedAt,
        });
        // The brand sees it in the live feed, like a new application waiting for review.
        try {
          await service.getLiveDO(claims.orgId).broadcastEvent({
            id: createId("evt", now),
            type: "campaign.application_resubmitted",
            envMode: portalAuth.affiliate.env_mode === "test" ? "test" : "live",
            programId: claims.programId,
            timestamp: now,
            summary: `@${portalAuth.affiliate.referral_handle} applied again to a brief`,
            payload: { applicationId: previous.id, campaignId, affiliateId: claims.sub, status: "applied", referralHandle: portalAuth.affiliate.referral_handle },
          });
        } catch {
          // The live feed is best effort; the application itself is saved.
        }
      }
      return c.json(
        { data: await db.prepare("SELECT * FROM creator_campaign_applications WHERE id = ? AND org_id = ?").bind(previous.id, claims.orgId).first(), reapplied: true },
        201,
      );
    }
    await db
      .prepare(
        `INSERT INTO creator_campaign_applications (id, org_id, program_id, campaign_id, affiliate_id, pitch_note, status, created_at, reviewed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(campaign_id, affiliate_id) DO UPDATE SET pitch_note = excluded.pitch_note`,
      )
      .bind(appId, claims.orgId, claims.programId, campaignId, claims.sub, pitchNote, initialStatus, now, initialStatus === "approved" ? now : null)
      .run();
    await service.writeAuditLog(db, claims.orgId, "affiliate", claims.sub, "creator.campaign_applied", "campaign", campaignId);
    return c.json({ data: await db.prepare("SELECT * FROM creator_campaign_applications WHERE campaign_id = ? AND affiliate_id = ?").bind(campaignId, claims.sub).first() }, 201);
  });

  app.get("/v1/campaigns/:id/applications", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = (
      await db
        .prepare(
          `SELECT a.*, af.display_name, af.referral_handle, af.email, cp.title as campaign_title
           FROM creator_campaign_applications a
           JOIN affiliates af ON af.id = a.affiliate_id
           JOIN creator_campaigns cp ON cp.id = a.campaign_id
           WHERE +a.org_id = ? AND a.campaign_id = ? AND COALESCE(af.env_mode, 'live') = ?
           ORDER BY a.created_at DESC`,
        )
        .bind(ctx.orgId, c.req.param("id"), ctx.envMode)
        .all()
        .catch(() => ({ results: [] }))
    ).results;
    return c.json({ data: rows });
  });

  app.get("/v1/programs/:id/campaign-applications", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rows = (
      await db
        .prepare(
          `SELECT a.*, af.display_name, af.referral_handle, af.email, cp.title as campaign_title
           FROM creator_campaign_applications a
           JOIN affiliates af ON af.id = a.affiliate_id
           JOIN creator_campaigns cp ON cp.id = a.campaign_id
           WHERE a.org_id = ? AND a.program_id = ? AND COALESCE(af.env_mode, 'live') = ?
           ORDER BY a.created_at DESC`,
        )
        .bind(ctx.orgId, c.req.param("id"), ctx.envMode)
        .all()
        .catch(() => ({ results: [] }))
    ).results;
    return c.json({ data: rows });
  });

  app.post("/v1/campaign-applications/:id/review", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const appId = c.req.param("id");
    const body = (await c.req.json()) as { decision: "approved" | "rejected"; reviewerNote?: string };
    if (body.decision !== "approved" && body.decision !== "rejected") {
      return c.json(validationErrorBody([{ field: "decision", message: 'decision must be "approved" or "rejected"' }]), 400);
    }
    const decision: "approved" | "rejected" = body.decision;
    const now = Date.now();
    const before = await db
      .prepare("SELECT status FROM creator_campaign_applications WHERE id = ? AND org_id = ?")
      .bind(appId, ctx.orgId)
      .first<{ status: string }>();
    await db
      .prepare("UPDATE creator_campaign_applications SET status = ?, reviewer_note = ?, reviewed_at = ? WHERE id = ? AND org_id = ?")
      .bind(decision, body.reviewerNote ?? null, now, appId, ctx.orgId)
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", `campaign_application.${decision}`, "campaign_application", appId);
    // Only a change of decision is emailed (repeating the same decision, e.g. to edit the note, sends nothing).
    if (before && before.status !== decision) {
      // Tell the partner what the brand decided (they are otherwise left waiting on "sent").
      const row = await db
        .prepare(
          `SELECT ap.program_id, cp.title AS campaign_title, af.email, af.display_name, af.preferred_locale, p.name AS program_name, p.custom_domain,
                  g.reapply_cooldown_days, g.default_locale, g.i18n_overrides_json
           FROM creator_campaign_applications ap
           JOIN creator_campaigns cp ON cp.id = ap.campaign_id AND cp.org_id = ap.org_id
           JOIN affiliates af ON af.id = ap.affiliate_id AND af.org_id = ap.org_id
           JOIN programs p ON p.id = ap.program_id AND p.org_id = ap.org_id
           LEFT JOIN program_guardrails g ON g.program_id = ap.program_id
           WHERE ap.id = ? AND ap.org_id = ?`,
        )
        .bind(appId, ctx.orgId)
        .first<{
          program_id: string;
          campaign_title: string;
          email: string;
          display_name: string;
          preferred_locale: string | null;
          program_name: string;
          custom_domain: string | null;
          reapply_cooldown_days: number | null;
          default_locale: string | null;
          i18n_overrides_json: string | null;
        }>()
        .catch(() => null);
      if (row && row.email && !row.email.endsWith("@redacted.invalid")) {
        const cooldownDays = row.reapply_cooldown_days ?? 30;
        const mail = renderBriefApplicationDecisionEmail(
          {
            brandName: row.program_name,
            portalUrl: await service.partnerPortalUrl(ctx.orgId, { id: row.program_id, custom_domain: row.custom_domain }, { tab: "campaigns" }),
            locale: normalizeLocale(row.preferred_locale ?? row.default_locale),
            i18nOverrides: parseCustomI18nOverridesJson(row.i18n_overrides_json),
          },
          {
            displayName: row.display_name,
            campaignTitle: row.campaign_title,
            decision,
            reviewerNote: body.reviewerNote?.trim() || null,
            reapplyAfterDate: decision === "rejected" && cooldownDays >= 0 ? new Date(now + cooldownDays * 86_400_000).toISOString().slice(0, 10) : null,
          },
        );
        await service
          .dispatchAndLogEmail(db, {
            orgId: ctx.orgId,
            programId: row.program_id,
            template: `partner.brief_application_${decision}`,
            to: row.email,
            fromName: partnerSenderName(row.program_name),
            ...mail,
          })
          .catch(() => {});
      }
    }
    return c.json({ id: appId, status: decision });
  });

  app.post("/portal/api/deliverables", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: affCheck } = portalAuth;
    if (affCheck.status !== "active") {
      return c.json(
        { error: { code: "affiliate_not_active", message: "Your partner application must be approved before submitting deliverables." } },
        403,
      );
    }
    const body = (await c.req.json()) as {
      campaignId: string;
      contentUrl: string;
      platform?: string;
      captionNotes?: string;
      reportedViews?: number;
    };
    if (!body.campaignId || !body.contentUrl?.trim()) {
      return c.json({ error: { code: "invalid_input", message: "campaignId and contentUrl are required" } }, 400);
    }
    const safeContentUrl = sanitizeExternalHttpUrl(body.contentUrl);
    if (!safeContentUrl) {
      return c.json({ error: { code: "invalid_content_url", message: "Deliverable contentUrl must be a valid https:// or http:// URL" } }, 400);
    }

    const now = Date.now();
    const campaign = await db
      .prepare("SELECT * FROM creator_campaigns WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(body.campaignId, claims.orgId, claims.programId)
      .first<{ id: string; status: string; max_creators: number | null; deadline_at: number | null; requires_approval?: number }>();
    if (!campaign) {
      return c.json({ error: { code: "campaign_not_found", message: "Campaign not found in this program" } }, 404);
    }
    if (campaign.status !== "active") {
      return c.json({ error: { code: "campaign_inactive", message: "This campaign is paused or completed" } }, 400);
    }
    if (campaign.deadline_at != null && campaign.deadline_at < now) {
      return c.json({ error: { code: "campaign_expired", message: "Campaign submission deadline has passed" } }, 400);
    }
    if (campaign.requires_approval === 1) {
      const appRow = await db
        .prepare("SELECT status FROM creator_campaign_applications WHERE campaign_id = ? AND affiliate_id = ?")
        .bind(campaign.id, claims.sub)
        .first<{ status: string }>();
      if (!appRow || appRow.status !== "approved") {
        return c.json({ error: { code: "campaign_application_required", message: "Please apply and get approved for a creator slot before submitting a deliverable." } }, 403);
      }
    }
    if (campaign.max_creators != null) {
      const existingByCreator = await db
        .prepare("SELECT id FROM creator_deliverables WHERE campaign_id = ? AND affiliate_id = ? LIMIT 1")
        .bind(campaign.id, claims.sub)
        .first<{ id: string }>();
      if (!existingByCreator) {
        const distinctCreators = await db
          .prepare("SELECT COUNT(DISTINCT affiliate_id) as cnt FROM creator_deliverables WHERE campaign_id = ? AND status != 'rejected'")
          .bind(campaign.id)
          .first<{ cnt: number }>();
        if ((distinctCreators?.cnt ?? 0) >= campaign.max_creators) {
          return c.json({ error: { code: "campaign_slots_full", message: "Maximum creator capacity reached for this campaign" } }, 409);
        }
      }
    }

    const id = createId("dlv", now);
    await db
      .prepare(
        `INSERT INTO creator_deliverables
          (id, org_id, program_id, campaign_id, affiliate_id, platform, content_url, caption_notes, reported_views, status, submitted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?)`,
      )
      .bind(
        id,
        claims.orgId,
        claims.programId,
        body.campaignId,
        claims.sub,
        body.platform ?? "tiktok",
        safeContentUrl,
        body.captionNotes ?? "",
        Number(body.reportedViews ?? 0),
        now,
      )
      .run();
    await service.writeAuditLog(db, claims.orgId, "affiliate", claims.sub, "creator.deliverable_submitted", "deliverable", id, {
      campaignId: body.campaignId,
      contentUrl: body.contentUrl,
    });
    return c.json({ data: await db.prepare("SELECT * FROM creator_deliverables WHERE id = ?").bind(id).first() }, 201);
  });

  app.patch("/portal/api/deliverables/:id", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const dlvId = c.req.param("id");
    const existing = await db
      .prepare("SELECT id, status, campaign_id FROM creator_deliverables WHERE id = ? AND affiliate_id = ? AND org_id = ?")
      .bind(dlvId, claims.sub, claims.orgId)
      .first<{ id: string; status: string; campaign_id: string }>();
    if (!existing) return c.json({ error: { code: "not_found" } }, 404);
    if (existing.status === "approved") {
      return c.json({ error: { code: "already_approved", message: "Approved deliverables cannot be modified" } }, 400);
    }
    // Only work still under review (or sent back for changes) can be edited: a rejected deliverable
    // must not be revived into the review queue by editing it.
    if (existing.status !== "submitted" && existing.status !== "revision_requested") {
      return c.json({ error: { code: "deliverable_not_editable", message: `This deliverable was ${existing.status} and can no longer be edited.` } }, 409);
    }
    const body = ((await c.req.json().catch(() => null)) ?? {}) as { contentUrl?: unknown; captionNotes?: unknown; reportedViews?: unknown };
    let safeUpdatedUrl: string | null = null;
    if (body.contentUrl !== undefined && body.contentUrl !== null) {
      if (typeof body.contentUrl !== "string") {
        return c.json({ error: { code: "invalid_content_url", message: "Deliverable contentUrl must be a valid https:// or http:// URL" } }, 400);
      }
      if (body.contentUrl.trim()) {
        safeUpdatedUrl = sanitizeExternalHttpUrl(body.contentUrl);
        if (!safeUpdatedUrl) {
          return c.json({ error: { code: "invalid_content_url", message: "Deliverable contentUrl must be a valid https:// or http:// URL" } }, 400);
        }
      }
    }
    if (body.captionNotes != null && (typeof body.captionNotes !== "string" || body.captionNotes.length > 5000)) {
      return c.json(validationErrorBody([{ field: "captionNotes", message: "captionNotes must be text of at most 5000 characters." }]), 400);
    }
    if (body.reportedViews != null && (!Number.isSafeInteger(body.reportedViews) || (body.reportedViews as number) < 0)) {
      return c.json(validationErrorBody([{ field: "reportedViews", message: "reportedViews must be a whole number of 0 or more." }]), 400);
    }
    const now = Date.now();
    const dlvCampaign = await db
      .prepare("SELECT status, deadline_at FROM creator_campaigns WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(existing.campaign_id, claims.orgId, claims.programId)
      .first<{ status: string; deadline_at: number | null }>();
    if (!dlvCampaign || dlvCampaign.status !== "active") {
      return c.json({ error: { code: "campaign_inactive", message: "This campaign is paused or completed" } }, 400);
    }
    if (dlvCampaign.deadline_at != null && dlvCampaign.deadline_at < now) {
      return c.json({ error: { code: "campaign_expired", message: "Campaign submission deadline has passed" } }, 400);
    }
    // Compare-and-set on the status read above, so a merchant decision made in between isn't overwritten.
    const dlvUpdate = await db
      .prepare(
        "UPDATE creator_deliverables SET content_url = COALESCE(?, content_url), caption_notes = COALESCE(?, caption_notes), reported_views = COALESCE(?, reported_views), status = 'submitted', submitted_at = ? WHERE id = ? AND org_id = ? AND status = ?",
      )
      .bind(
        safeUpdatedUrl,
        (body.captionNotes as string | null | undefined) ?? null,
        (body.reportedViews as number | null | undefined) ?? null,
        now,
        dlvId,
        claims.orgId,
        existing.status,
      )
      .run();
    if ((dlvUpdate.meta?.changes ?? 0) === 0) {
      return c.json({ error: { code: "deliverable_changed", message: "This deliverable was just reviewed. Refresh and try again." } }, 409);
    }
    return c.json({ data: await db.prepare("SELECT * FROM creator_deliverables WHERE id = ?").bind(dlvId).first() });
  });

  // Creator Portal Electronic W-9 / W-8BEN / EU DAC7 Tax Vault (Works on BOTH OSS & Cloud!)
  app.get("/portal/api/tax-profile", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, {
      allowPausedRead: true,
    });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const row = await db
      .prepare("SELECT * FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(claims.sub)
      .first<Record<string, unknown>>();
    return c.json({ data: taxProfileForSession(row, claims) });
  });

  app.put("/portal/api/tax-profile", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const body = (await c.req.json()) as {
      legalName: string;
      entityType?:
        | "individual"
        | "corporation"
        | "c_corporation"
        | "s_corporation"
        | "llc"
        | "partnership"
        | "foreign_entity";
      llcTaxClassification?: "C" | "S" | "P" | "D" | null;
      countryCode: string;
      taxFormType: "W9" | "W8BEN" | "W8BENE" | "DAC7";
      tinLast4?: string;
      fullTin?: string;
      tinIssuingCountry?: string;
      vatId?: string;
      birthDate?: string;
      businessRegNumber?: string;
      permanentEstablishmentCountries?: string[];
      addressLine?: string;
      electronicSignature: string;
    };
    const countryCode = (body.countryCode ?? "US").trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      return c.json({ error: { code: "invalid_country_code", message: "countryCode must be a 2-letter ISO-3166 alpha-2 code" } }, 400);
    }
    if (!body.legalName?.trim() || !body.electronicSignature?.trim()) {
      return c.json({ error: { code: "invalid_tax_form", message: "Legal name and electronic signature are required" } }, 400);
    }
    if (!["W9", "W8BEN", "W8BENE", "DAC7"].includes(body.taxFormType)) {
      return c.json({ error: { code: "invalid_tax_form", message: "Unsupported taxFormType; expected W9, W8BEN, W8BENE, or DAC7" } }, 400);
    }
    if (countryCode === "US" && body.taxFormType !== "W9") {
      return c.json({ error: { code: "form_country_mismatch", message: "US persons/entities must submit IRS Form W-9" } }, 400);
    }
    if (countryCode !== "US" && body.taxFormType === "W9") {
      return c.json({ error: { code: "form_country_mismatch", message: "Non-US partners must submit IRS Form W-8BEN, W-8BEN-E, or EU DAC7" } }, 400);
    }
    const rawFullTin = (body.fullTin ?? "").replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
    const cleanTin = (rawFullTin || (body.tinLast4 ?? "")).replace(/[^a-zA-Z0-9]/g, "").slice(-4);
    if (body.taxFormType === "W9" && !/^\d{4}$/.test(cleanTin)) {
      return c.json({ error: { code: "invalid_tin", message: "Form W-9 requires the last 4 digits (or full 9 digits) of your SSN or EIN" } }, 400);
    }
    if (body.taxFormType === "DAC7" && cleanTin.length < 4 && !body.vatId?.trim()) {
      return c.json({ error: { code: "invalid_tin", message: "EU DAC7 declaration requires a national TIN or EU VAT ID" } }, 400);
    }
    const birthDate = body.birthDate?.trim() || null;
    if (birthDate && !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) {
      return c.json({ error: { code: "invalid_birth_date", message: "birthDate must use ISO YYYY-MM-DD format" } }, 400);
    }
    const tinEncrypted =
      rawFullTin.length >= 5
        ? await encryptField(rawFullTin, signingSecret, { orgId: claims.orgId, purpose: "affiliate_tax_profiles.tin_encrypted" })
        : null;
    const tinIssuingCountry = (body.tinIssuingCountry ?? countryCode).trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(tinIssuingCountry)) {
      return c.json({ error: { code: "invalid_tin_country", message: "tinIssuingCountry must be a 2-letter ISO-3166 alpha-2 code" } }, 400);
    }
    const vatId = body.vatId ? body.vatId.trim().toUpperCase().slice(0, 32) : null;
    const businessRegNumber = body.businessRegNumber ? body.businessRegNumber.trim().slice(0, 64) : null;
    const peCountriesJson = JSON.stringify(
      Array.isArray(body.permanentEstablishmentCountries)
        ? body.permanentEstablishmentCountries.map((c) => String(c).trim().toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c))
        : [],
    );

    const now = Date.now();
    const curYear = new Date(now).getUTCFullYear();
    // IRS W-8BEN / W-8BEN-E expires Dec 31 of the 3rd succeeding calendar year; W-9 / DAC7 remain valid unless circumstances change
    const expiresAt =
      body.taxFormType === "W8BEN" || body.taxFormType === "W8BENE"
        ? Date.UTC(curYear + 3, 11, 31, 23, 59, 59, 999)
        : null;

    const prevProfile = await db
      .prepare("SELECT status FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(claims.sub)
      .first<{ status: string }>()
      .catch(nullIfMissingSchema);
    // An approved form is a signed statement by the partner: the brand's app may collect one, never replace it.
    if (claims.mintedBy && prevProfile?.status === "verified") {
      return c.json(
        {
          error: {
            code: "sso_session_forbidden",
            message: "Your tax form is already approved. To change it, sign in to the partner portal directly (not through the brand's app).",
          },
        },
        403,
      );
    }
    // If previously rejected by finance reviewer, require merchant re-verification (`pending_review`) instead of bypassing review.
    // A form already waiting for that review stays there too: re-submitting twice must never turn a rejection into `verified`.
    // The same goes for a form turned down in another program of this business: signing it again here is not a way around the review.
    const standing = (await loadPayeeTaxStanding(db, { orgId: claims.orgId, affiliateIds: [claims.sub], now })).get(claims.sub);
    const nextTaxStatus =
      prevProfile?.status === "rejected" || prevProfile?.status === "pending_review" || standing?.formRejected ? "pending_review" : "verified";

    const rawLlcClass = body.llcTaxClassification ? String(body.llcTaxClassification).trim().toUpperCase() : null;
    const llcTaxClassification =
      body.entityType === "llc" && rawLlcClass && ["C", "S", "P", "D"].includes(rawLlcClass)
        ? (rawLlcClass as "C" | "S" | "P" | "D")
        : body.entityType === "c_corporation"
          ? "C"
          : body.entityType === "s_corporation"
            ? "S"
            : null;

    await db
      .prepare(
        `INSERT INTO affiliate_tax_profiles
          (affiliate_id, org_id, program_id, legal_name, entity_type, llc_tax_classification, country_code, tax_form_type, tin_last4, tin_encrypted, tin_issuing_country, vat_id, birth_date, business_reg_number, permanent_establishment_countries_json, address_line, electronic_signature, status, review_note, expires_at, signed_at, verified_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
         ON CONFLICT(affiliate_id) DO UPDATE SET
           legal_name = excluded.legal_name,
           entity_type = excluded.entity_type,
           llc_tax_classification = excluded.llc_tax_classification,
           country_code = excluded.country_code,
           tax_form_type = excluded.tax_form_type,
           tin_last4 = excluded.tin_last4,
           tin_encrypted = COALESCE(excluded.tin_encrypted, affiliate_tax_profiles.tin_encrypted),
           tin_issuing_country = excluded.tin_issuing_country,
           vat_id = excluded.vat_id,
           birth_date = excluded.birth_date,
           business_reg_number = excluded.business_reg_number,
           permanent_establishment_countries_json = excluded.permanent_establishment_countries_json,
           address_line = excluded.address_line,
           electronic_signature = excluded.electronic_signature,
           status = excluded.status,
           review_note = NULL,
           expires_at = excluded.expires_at,
           signed_at = excluded.signed_at,
           verified_at = excluded.verified_at`,
      )
      .bind(
        claims.sub,
        claims.orgId,
        claims.programId,
        body.legalName.trim(),
        body.entityType === "c_corporation" || body.entityType === "s_corporation" || body.entityType === "foreign_entity"
          ? "corporation"
          : (body.entityType ?? "individual"),
        llcTaxClassification,
        countryCode,
        body.taxFormType,
        cleanTin || "",
        tinEncrypted,
        tinIssuingCountry,
        vatId,
        birthDate,
        businessRegNumber,
        peCountriesJson,
        body.addressLine?.trim() ?? "",
        body.electronicSignature.trim(),
        nextTaxStatus,
        expiresAt,
        now,
        nextTaxStatus === "verified" ? now : null,
      )
      .run();
    await service.writeAuditLog(db, claims.orgId, "affiliate", claims.sub, "creator.tax_form_signed", "affiliate", claims.sub, {
      taxFormType: body.taxFormType,
      countryCode,
      status: nextTaxStatus,
    });
    if (nextTaxStatus === "verified") {
      await db
        .prepare(
          "UPDATE payout_requests SET status = 'requested', tax_verified_snapshot = 1 WHERE affiliate_id = ? AND +org_id = ? AND status = 'held_missing_tax'",
        )
        .bind(claims.sub, claims.orgId)
        .run();
    }
    const savedRow = await db
      .prepare("SELECT * FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(claims.sub)
      .first<Record<string, unknown>>();
    return c.json({ data: taxProfileForSession(savedRow, claims) });
  });

  // =========================================================================
  // 11B. B2B DEAL & LEAD REGISTRATION (`Dub Partners` / `PartnerStack` parity)
  // =========================================================================
  app.get("/portal/api/deals", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const rows = (
      await db
        .prepare("SELECT * FROM deal_registrations WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 100")
        .bind(claims.sub, claims.orgId)
        .all()
    ).results;
    return c.json({ data: rows });
  });

  app.post("/portal/api/deals", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    if (aff.status !== "active") {
      return c.json({ error: { code: "affiliate_not_active", message: "Only active partners can register B2B deals" } }, 403);
    }

    const body = (await c.req.json()) as {
      prospectEmail: string;
      companyName: string;
      contactName?: string;
      estimatedValueMinor?: number;
      notes?: string;
    };
    const rawEmail = (body.prospectEmail ?? "").trim();
    const companyName = (body.companyName ?? "").trim();
    if (!rawEmail.includes("@") || companyName.length < 2) {
      return c.json({ error: { code: "invalid_deal", message: "Valid prospectEmail and companyName are required" } }, 400);
    }
    // The value is shown to the brand and sent in webhooks: a whole number of minor units, within reason.
    const rawEst = body.estimatedValueMinor as unknown;
    const estParsed =
      rawEst === undefined || rawEst === null || rawEst === ""
        ? 0
        : typeof rawEst === "number"
          ? rawEst
          : typeof rawEst === "string" && /^\d+$/.test(rawEst.trim())
            ? Number(rawEst.trim())
            : Number.NaN;
    if (!Number.isSafeInteger(estParsed) || estParsed < 0 || estParsed > 10_000_000_000) {
      return c.json(
        validationErrorBody([{ field: "estimatedValueMinor", message: "estimatedValueMinor must be a whole number of minor units between 0 and 10,000,000,000." }]),
        400,
      );
    }
    const dealFieldErrors: Array<{ field: string; message: string }> = [];
    if (companyName.length > 200) dealFieldErrors.push({ field: "companyName", message: "companyName can be at most 200 characters." });
    if (typeof body.contactName === "string" && body.contactName.trim().length > 200) {
      dealFieldErrors.push({ field: "contactName", message: "contactName can be at most 200 characters." });
    }
    if (typeof body.notes === "string" && body.notes.trim().length > 2000) {
      dealFieldErrors.push({ field: "notes", message: "notes can be at most 2,000 characters." });
    }
    if ((body.contactName != null && typeof body.contactName !== "string") || (body.notes != null && typeof body.notes !== "string")) {
      dealFieldErrors.push({ field: "body", message: "contactName and notes must be text." });
    }
    if (dealFieldErrors.length > 0) return c.json(validationErrorBody(dealFieldErrors), 400);
    // Each attempt tells the partner something about an email address, so attempts are capped.
    if (!(await checkAuthRateLimit(db, `portal_deal_register:${aff.id}`, 20, 3_600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many deal registrations in the last hour. Please try again later." } }, 429);
    }
    const normEmail = normalizeEmail(rawEmail);
    let payoutNormEmail: string | null = null;
    if (aff.payout_details_encrypted) {
      const decDest = await decryptField(aff.payout_details_encrypted, secretRes.secret, {
        orgId: aff.org_id,
        purpose: "affiliates.payout_details_encrypted",
      });
      const cleanDest = decDest?.replace(/^(usdc|ach):/i, "").trim() ?? "";
      if (cleanDest.includes("@")) payoutNormEmail = normalizeEmail(cleanDest);
    }
    if (normEmail === aff.normalized_email || (payoutNormEmail !== null && normEmail === payoutNormEmail)) {
      return c.json({ error: { code: "self_deal_blocked", message: "Partners cannot register their own email address as a deal" } }, 400);
    }
    const emailHash = await sha256Hex(normEmail);
    const domainPart = normEmail.split("@")[1]?.toLowerCase() ?? null;
    const prospectDomain = domainPart && !isNonOrganisationEmailDomain(domainPart) ? domainPart : null;
    const affEnv: "live" | "test" = aff.env_mode === "test" ? "test" : "live";
    const now = Date.now();

    const [alreadyCustomer, activeDeal, prog] = await Promise.all([
      db
        .prepare("SELECT id FROM customers WHERE org_id = ? AND program_id = ? AND env_mode = ? AND normalized_email_hash = ? AND paid_invoice_count > 0 LIMIT 1")
        .bind(claims.orgId, claims.programId, affEnv, emailHash)
        .first<{ id: string }>(),
      db
        .prepare(
          "SELECT id, affiliate_id, status FROM deal_registrations WHERE org_id = ? AND program_id = ? AND env_mode = ? AND normalized_email_hash = ? AND status IN ('submitted', 'approved') AND expires_at >= ? LIMIT 1",
        )
        .bind(claims.orgId, claims.programId, affEnv, emailHash, now)
        .first<{ id: string; affiliate_id: string; status: string }>(),
      db
        .prepare("SELECT id, currency, status FROM programs WHERE id = ? AND org_id = ?")
        .bind(claims.programId, claims.orgId)
        .first<{ id: string; currency: string; status: string }>(),
    ]);
    if (!prog || prog.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Partner program is not currently active" } }, 403);
    }
    // One answer for every reason a prospect can't be registered (already a customer, or already
    // registered by someone), so the form can't be used to learn who the brand's customers are.
    if (alreadyCustomer || activeDeal) {
      return c.json(
        { error: { code: "deal_not_registrable", message: "This prospect can't be registered as a new deal. Contact the brand team if you think this is wrong." } },
        409,
      );
    }

    const dealId = createId("del", now);
    const expiresAt = now + 90 * 86_400_000;
    const estMinor = estParsed;
    await db
      .prepare(
        `INSERT INTO deal_registrations
          (id, org_id, program_id, env_mode, affiliate_id, prospect_email, normalized_email_hash, prospect_domain, company_name, contact_name, estimated_value_minor, currency, notes, status, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'submitted', ?, ?, ?)`,
      )
      .bind(
        dealId,
        claims.orgId,
        claims.programId,
        affEnv,
        aff.id,
        rawEmail,
        emailHash,
        prospectDomain,
        companyName,
        body.contactName?.trim() || null,
        estMinor,
        prog?.currency ?? "USD",
        body.notes?.trim() ?? "",
        expiresAt,
        now,
        now,
      )
      .run();

    await service.getLiveDO(claims.orgId).broadcastEvent({
      id: createId("evt", now),
      type: "deal.registered",
      envMode: affEnv,
      programId: claims.programId,
      timestamp: now,
      summary: `B2B Deal registered: ${companyName} (@${aff.referral_handle})`,
      payload: { dealId, affiliateId: aff.id, companyName, estimatedValueMinor: estMinor, referralHandle: aff.referral_handle },
    });
    await service.emitOutboundEvent(db, await tenantContextForOrg(ports, c.req.raw, ctx, claims.orgId, affEnv), claims.programId, "deal.registered", {
      dealId,
      affiliateId: aff.id,
      companyName,
      prospectEmail: rawEmail,
      estimatedValueMinor: estMinor,
    });

    return c.json({ data: await db.prepare("SELECT * FROM deal_registrations WHERE id = ?").bind(dealId).first() }, 201);
  });

  app.get("/v1/programs/:id/deals", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const pg = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pg) return c.json(validationErrorBody([{ field: pg.field, message: pg.error }]), 400);
    const rows = (
      await db
        .prepare(
          `SELECT d.*, a.display_name as affiliate_name, a.referral_handle, a.email as affiliate_email
           FROM deal_registrations d
           JOIN affiliates a ON a.id = d.affiliate_id
           WHERE d.org_id = ? AND d.program_id = ? AND d.env_mode = ?
             ${keysetClause(pg, "d").sql}
           ORDER BY d.created_at DESC, d.id DESC LIMIT ?`,
        )
        .bind(ctx.orgId, c.req.param("id"), ctx.envMode, ...keysetClause(pg, "d").binds, pg.limit + 1)
        .all()
    ).results;
    return c.json(buildPage(rows as Array<{ created_at: number; id: string }>, pg.limit));
  });

  app.post("/v1/deals/:id/review", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const dealId = c.req.param("id");
    const deal = await db
      .prepare("SELECT * FROM deal_registrations WHERE id = ? AND org_id = ?")
      .bind(dealId, ctx.orgId)
      .first<{
        id: string;
        program_id: string;
        env_mode: "live" | "test";
        affiliate_id: string;
        company_name: string;
        prospect_email: string;
        status: string;
      }>();
    if (!deal) return c.json({ error: { code: "not_found", message: "Deal registration not found" } }, 404);
    if (ctx.restrictedProgramId && deal.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    if (deal.status === "converted") {
      return c.json({ error: { code: "already_converted", message: "Deal has already converted into a customer" } }, 400);
    }

    const body = (await c.req.json()) as {
      decision: "approved" | "rejected";
      lockDays?: number;
      reviewerNote?: string;
    };
    if (body.decision !== "approved" && body.decision !== "rejected") {
      return c.json(validationErrorBody([{ field: "decision", message: 'decision must be "approved" or "rejected"' }]), 400);
    }
    const decision: "approved" | "rejected" = body.decision;
    const lockDays = Math.min(365, Math.max(7, Math.round(Number(body.lockDays ?? 90))));
    const now = Date.now();
    const nextExpiresAt = decision === "approved" ? now + lockDays * 86_400_000 : now;

    await db
      .prepare(
        "UPDATE deal_registrations SET status = ?, reviewer_note = ?, expires_at = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND org_id = ?",
      )
      .bind(decision, body.reviewerNote?.trim() ?? null, nextExpiresAt, now, now, deal.id, ctx.orgId)
      .run();

    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "console",
      `deal.${decision}`,
      "deal_registration",
      deal.id,
      { decision, lockDays, reviewerNote: body.reviewerNote ?? null },
    );
    await service.emitOutboundEvent(db, { ...ctx, envMode: deal.env_mode }, deal.program_id, `deal.${decision}`, {
      dealId: deal.id,
      affiliateId: deal.affiliate_id,
      companyName: deal.company_name,
      prospectEmail: deal.prospect_email,
      expiresAt: nextExpiresAt,
    });

    return c.json({ data: await db.prepare("SELECT * FROM deal_registrations WHERE id = ?").bind(deal.id).first() });
  });

  // =========================================================================
  // 12. PAYOUT SYSTEM END-TO-END: CONFIG, WITHDRAWAL REQUESTS & ITEM SETTLE/BOUNCE
  // =========================================================================
  app.get("/v1/programs/:id/payout-config", async (c) => {
    const { ctx, db, service, bindings, ports } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    // Ownership first: the payout webhook token row below is keyed by program id alone, so a read
    // for another workspace's program must not create (and thereby squat) that program's row.
    const ownedProgram = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!ownedProgram) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    const row = await db
      .prepare(
        "SELECT program_id, org_id, execution_mode, schedule_frequency, schedule_day_of_month, require_verified_tax_form, auto_settle_threshold_minor, wise_profile_id, paypal_client_id, paypal_sandbox, updated_at, stripe_key_kind, (stripe_secret_key_enc IS NOT NULL) as has_stripe_key, (wise_api_token_enc IS NOT NULL) as has_wise_token, (paypal_client_secret_enc IS NOT NULL) as has_paypal_secret FROM payout_rail_configs WHERE program_id = ? AND org_id = ?",
      )
      .bind(programId, ctx.orgId)
      .first<Record<string, unknown>>();

    let whRow = await db
      .prepare(
        "SELECT webhook_token, usdc_network, usdc_api_base, (usdc_api_key_enc IS NOT NULL) as has_usdc_key FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?",
      )
      .bind(programId, ctx.orgId)
      .first<{ webhook_token: string; usdc_network: string; usdc_api_base: string | null; has_usdc_key: number }>()
      .catch(() => null);

    if (!whRow) {
      const tok = createId("pwh");
      const now = Date.now();
      await db
        .prepare(
          "INSERT OR IGNORE INTO payout_provider_webhooks (program_id, org_id, webhook_token, usdc_network, created_at, updated_at) VALUES (?, ?, ?, 'base', ?, ?)",
        )
        .bind(programId, ctx.orgId, tok, now, now)
        .run()
        .catch(() => {});
      whRow = { webhook_token: tok, usdc_network: "base", usdc_api_base: null, has_usdc_key: 0 };
    }

    // Nothing saved yet: show the default this plan can actually use. When the host's default is
    // "we pay everyone" but the plan doesn't include it (Cloud Free), the default is a CSV you pay
    // yourself, so the page never shows a payout method that would fail at "Pay".
    // The values shown are the ones the batch run, scheduler, executor and portal actually use.
    const effective = await service.resolvePayoutSettings(db, ctx.orgId, programId, { ctx });
    const baseData = row ?? {
      program_id: programId,
      org_id: ctx.orgId,
      execution_mode: effective.executionMode,
      schedule_frequency: effective.scheduleFrequency,
      require_verified_tax_form: effective.requireVerifiedTaxForm ? 1 : 0,
      auto_settle_threshold_minor: effective.minPayoutMinor,
      has_stripe_key: 0,
      has_wise_token: 0,
      has_paypal_secret: 0,
    };

    // The brand's Stripe App (OpenFiliate Cloud): status only, no token is fetched for a read.
    const stripeAppStatus = ports.payouts.resolveStripeAppCredential
      ? await ports.payouts
          .resolveStripeAppCredential({ orgId: ctx.orgId, programId, envMode: ctx.envMode === "test" ? "test" : "live", withToken: false })
          .catch(() => null)
      : null;
    const payoutSetup = await describePayoutSetup(db, ctx.orgId, programId, { stripeApp: stripeAppStatus?.status === "active" });
    // Which kind of Stripe key is saved (never the key itself): a full secret key saved before
    // restricted keys were required keeps working, but the console asks to replace it.
    let stripeKeyKind: "restricted" | "secret" | "invalid" | null =
      row?.has_stripe_key && (row as { stripe_key_kind?: string | null }).stripe_key_kind
        ? ((row as { stripe_key_kind?: string | null }).stripe_key_kind as "restricted" | "secret" | "invalid")
        : null;
    // Keys saved before the kind was recorded: classify once, store the kind, and never decrypt again.
    if (row?.has_stripe_key && !stripeKeyKind) {
      const keyRow = await db
        .prepare("SELECT stripe_secret_key_enc FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<{ stripe_secret_key_enc: string | null }>()
        .catch(() => null);
      const sec = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      const plain = keyRow?.stripe_secret_key_enc && sec.ok
        ? await decryptField(keyRow.stripe_secret_key_enc, sec.secret, { orgId: ctx.orgId, purpose: "payout_rail_configs.stripe_secret_key_enc" })
        : null;
      stripeKeyKind = classifyStripeKey(plain);
      if (stripeKeyKind) {
        await db
          .prepare("UPDATE payout_rail_configs SET stripe_key_kind = ? WHERE program_id = ? AND org_id = ? AND stripe_key_kind IS NULL")
          .bind(stripeKeyKind, programId, ctx.orgId)
          .run()
          .catch(() => {});
      }
    }
    const usdcWebhookSecretRow = await db
      .prepare("SELECT (usdc_webhook_secret_enc IS NOT NULL) AS has_usdc_webhook_secret FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ has_usdc_webhook_secret: number }>()
      .catch(() => null);
    return c.json({
      data: {
        ...baseData,
        stripe_key_kind: stripeKeyKind,
        ...(stripeKeyKind === "secret"
          ? {
              stripe_key_warning: `The saved Stripe key is a full secret key (sk_…). It keeps working, but replace it with a restricted key (rk_…) so a leak can't reach the rest of your Stripe account. Details: ${STRIPE_RESTRICTED_KEY_DOCS_URL}`,
            }
          : {}),
        webhook_token: whRow.webhook_token,
        usdc_network: whRow.usdc_network,
        usdc_api_base: whRow.usdc_api_base,
        has_usdc_key: whRow.has_usdc_key,
        has_usdc_webhook_secret: usdcWebhookSecretRow?.has_usdc_webhook_secret ?? 0,
        encryption: "AES-256-GCM",
        // Explicit readiness instead of guessing from saved keys.
        payoutsConfigured: payoutSetup.configured,
        payoutsSetupNote: payoutSetup.reason,
        // The methods the host can pay by when it pays partners for the brand; null = no limit.
        platform_rails: effective.executionMode === "cloud_auto_payout" && ctx.envMode !== "test" ? (ports.payouts.platformRails ?? null) : null,
        // Paying through the brand's Stripe App (never the token itself).
        stripe_app: stripeAppStatus
          ? {
              status: stripeAppStatus.status,
              stripe_account_id: stripeAppStatus.stripeAccountId ?? null,
              livemode: stripeAppStatus.livemode ?? null,
              message: stripeAppStatus.message ?? null,
            }
          : null,
      },
    });
  });

  app.put("/v1/programs/:id/payout-config", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id, min_payout_minor FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string; min_payout_minor: number | null }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const body = (await c.req.json()) as {
      executionMode?: "cloud_auto_payout" | "self_managed_api" | "manual_export";
      scheduleFrequency?: "manual" | "weekly" | "monthly_1st" | "instant_on_request";
      /** Monthly payouts: day of the month they run (1-28; null = the 1st). */
      scheduleDayOfMonth?: number | null;
      requireVerifiedTaxForm?: boolean;
      autoSettleThresholdMinor?: number;
      stripeSecretKey?: string;
      wiseApiToken?: string;
      wiseProfileId?: string;
      paypalClientId?: string;
      paypalClientSecret?: string;
      paypalSandbox?: boolean;
      usdcApiKey?: string;
      usdcNetwork?: "base" | "polygon" | "arbitrum" | "solana";
      usdcApiBase?: string;
      stripeWebhookSecret?: string;
      wiseWebhookSecret?: string;
      paypalWebhookSecret?: string;
      /** Signing secret your USDC gateway uses for HMAC-signed webhooks (separate from the API key). */
      usdcWebhookSecret?: string;
      /** true: the server generates a new USDC webhook signing secret and returns it once. */
      generateUsdcWebhookSecret?: boolean;
    };
    // New Stripe keys must be restricted keys (a saved full secret key keeps working until replaced).
    if (body.stripeSecretKey?.trim()) {
      const refusal = stripeKeyRefusal(body.stripeSecretKey);
      if (refusal) return c.json({ error: refusal }, 400);
    }
    const payoutCfgErrors: Array<{ field: string; message: string }> = [];
    if (body.executionMode != null && !["cloud_auto_payout", "self_managed_api", "manual_export"].includes(body.executionMode)) {
      payoutCfgErrors.push({ field: "executionMode", message: "executionMode must be cloud_auto_payout, self_managed_api or manual_export." });
    }
    if (body.scheduleFrequency != null && !["manual", "weekly", "monthly_1st", "instant_on_request"].includes(body.scheduleFrequency)) {
      payoutCfgErrors.push({ field: "scheduleFrequency", message: "scheduleFrequency must be manual, weekly, monthly_1st or instant_on_request." });
    }
    if (
      body.scheduleDayOfMonth != null &&
      (!Number.isInteger(body.scheduleDayOfMonth) || body.scheduleDayOfMonth < 1 || body.scheduleDayOfMonth > 28)
    ) {
      payoutCfgErrors.push({
        field: "scheduleDayOfMonth",
        message: "scheduleDayOfMonth must be a day from 1 to 28 (so it exists in every month), or null for the 1st.",
      });
    }
    if (
      body.autoSettleThresholdMinor != null &&
      (!Number.isSafeInteger(body.autoSettleThresholdMinor) || body.autoSettleThresholdMinor < 0)
    ) {
      payoutCfgErrors.push({ field: "autoSettleThresholdMinor", message: "autoSettleThresholdMinor must be a whole number of minor units (0 or more)." });
    }
    if (body.usdcNetwork != null && !["base", "polygon", "arbitrum", "solana"].includes(body.usdcNetwork)) {
      payoutCfgErrors.push({ field: "usdcNetwork", message: "usdcNetwork must be base, polygon, arbitrum or solana." });
    }
    if (payoutCfgErrors.length > 0) return c.json(validationErrorBody(payoutCfgErrors), 400);

    if (body.executionMode) {
      const gate = await checkPayoutExecutionModePlan(ports, ctx, body.executionMode);
      if (!gate.allowed) {
        return c.json({ error: { code: "plan_upgrade_required", message: gate.reason, upgradeTier: gate.upgradeTier } }, 403);
      }
    }
    // A setting that isn't sent keeps its saved value: saving one credential must not reset the schedule, the
    // threshold or the tax form rule, nor switch a CSV-export program to automatic payouts. A first save uses
    // the defaults, and the platform's payout mode only when the plan includes it.
    const saved = await db
      .prepare(
        `SELECT execution_mode, schedule_frequency, require_verified_tax_form, auto_settle_threshold_minor, paypal_sandbox
         FROM payout_rail_configs WHERE program_id = ? AND org_id = ?`,
      )
      .bind(programId, ctx.orgId)
      .first<{
        execution_mode: PayoutExecutionMode;
        schedule_frequency: string;
        require_verified_tax_form: number;
        auto_settle_threshold_minor: number;
        paypal_sandbox: number;
      }>()
      .catch(nullIfMissingSchema);
    let effectiveExecutionMode: PayoutExecutionMode;
    if (body.executionMode) {
      effectiveExecutionMode = body.executionMode as PayoutExecutionMode;
    } else {
      if (saved?.execution_mode) {
        effectiveExecutionMode = saved.execution_mode;
      } else {
        const fallback = ports.payouts.mode as PayoutExecutionMode;
        const gate = await checkPayoutExecutionModePlan(ports, ctx, fallback).catch(() => ({ allowed: false as const }));
        effectiveExecutionMode = gate.allowed ? fallback : "manual_export";
      }
    }

    if (body.usdcApiBase?.trim()) {
      const safeUsdc = isSafeOutboundWebhookUrl(body.usdcApiBase.trim(), {
        allowLocalhost: isLoopbackHostname(new URL(c.req.url).hostname),
      });
      if (!safeUsdc.ok) {
        return c.json({ error: { code: "invalid_usdc_api_base", message: safeUsdc.reason } }, 400);
      }
    }
    // The saved gateway key is sent to this address. A new address needs the key entered again, so
    // changing the address alone can't make us send the saved key somewhere else.
    const savedUsdc = await db
      .prepare("SELECT usdc_api_base, usdc_network, (usdc_api_key_enc IS NOT NULL) AS has_key FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ usdc_api_base: string | null; usdc_network: string | null; has_key: number }>();
    const trimBase = (v: string | null | undefined) => (v ?? "").trim().replace(/\/+$/, "");
    const usdcBaseChanged = Boolean(body.usdcApiBase?.trim()) && trimBase(body.usdcApiBase) !== trimBase(savedUsdc?.usdc_api_base);
    if (usdcBaseChanged && savedUsdc?.has_key && !body.usdcApiKey?.trim()) {
      return c.json(
        validationErrorBody([{ field: "usdcApiKey", message: "Enter the USDC gateway API key again to change its address." }]),
        400,
      );
    }

    const now = Date.now();
    // Each saved credential is bound to this workspace and its own column.
    const encFor = (value: string | undefined, purpose: string) =>
      value?.trim() ? encryptField(value.trim(), signingSecret, { orgId: ctx.orgId, purpose }) : Promise.resolve(null);
    const encStripe = await encFor(body.stripeSecretKey, "payout_rail_configs.stripe_secret_key_enc");
    const encWise = await encFor(body.wiseApiToken, "payout_rail_configs.wise_api_token_enc");
    const encPaypal = await encFor(body.paypalClientSecret, "payout_rail_configs.paypal_client_secret_enc");
    const encUsdc = await encFor(body.usdcApiKey, "payout_provider_webhooks.usdc_api_key_enc");
    const encStripeWh = await encFor(body.stripeWebhookSecret, "payout_provider_webhooks.stripe_webhook_secret_enc");
    const encWiseWh = await encFor(body.wiseWebhookSecret, "payout_provider_webhooks.wise_webhook_secret_enc");
    const encPaypalWh = await encFor(body.paypalWebhookSecret, "payout_provider_webhooks.paypal_webhook_secret_enc");
    // The USDC webhook secret is its own value (never the USDC API key): supplied, or generated here
    // and shown once in this response.
    let generatedUsdcWebhookSecret: string | null = null;
    if (body.generateUsdcWebhookSecret === true && !body.usdcWebhookSecret?.trim()) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      generatedUsdcWebhookSecret = `whsec_usdc_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
    const usdcWebhookSecretPlain = body.usdcWebhookSecret?.trim() || generatedUsdcWebhookSecret;
    const encUsdcWh = await encFor(usdcWebhookSecretPlain ?? undefined, "payout_provider_webhooks.usdc_webhook_secret_enc");

    // Which credentials were already saved, so the audit entry says "added" or "replaced".
    const priorCreds = await db
      .prepare(
        `SELECT (c.stripe_secret_key_enc IS NOT NULL) AS stripe, (c.wise_api_token_enc IS NOT NULL) AS wise,
                (c.paypal_client_secret_enc IS NOT NULL) AS paypal, (w.usdc_api_key_enc IS NOT NULL) AS usdc,
                (w.stripe_webhook_secret_enc IS NOT NULL) AS stripe_webhook, (w.wise_webhook_secret_enc IS NOT NULL) AS wise_webhook,
                (w.paypal_webhook_secret_enc IS NOT NULL) AS paypal_webhook, (w.usdc_webhook_secret_enc IS NOT NULL) AS usdc_webhook
         FROM programs p
         LEFT JOIN payout_rail_configs c ON c.program_id = p.id AND c.org_id = p.org_id
         LEFT JOIN payout_provider_webhooks w ON w.program_id = p.id AND w.org_id = p.org_id
         WHERE p.id = ? AND p.org_id = ?`,
      )
      .bind(programId, ctx.orgId)
      .first<Record<string, number | null>>()
      .catch(() => null);
    const credentialChanges: Record<string, "added" | "replaced"> = {};
    const noteChange = (name: string, supplied: unknown) => {
      if (supplied) credentialChanges[name] = priorCreds?.[name] ? "replaced" : "added";
    };
    noteChange("stripe", encStripe);
    noteChange("wise", encWise);
    noteChange("paypal", encPaypal);
    noteChange("usdc", encUsdc);
    noteChange("stripe_webhook", encStripeWh);
    noteChange("wise_webhook", encWiseWh);
    noteChange("paypal_webhook", encPaypalWh);
    noteChange("usdc_webhook", encUsdcWh);

    await db
      .prepare(
        `INSERT INTO payout_rail_configs
          (program_id, org_id, execution_mode, schedule_frequency, require_verified_tax_form, auto_settle_threshold_minor, stripe_secret_key_enc, stripe_key_kind, wise_api_token_enc, wise_profile_id, paypal_client_id, paypal_client_secret_enc, paypal_sandbox, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           execution_mode = excluded.execution_mode,
           schedule_frequency = excluded.schedule_frequency,
           require_verified_tax_form = excluded.require_verified_tax_form,
           auto_settle_threshold_minor = excluded.auto_settle_threshold_minor,
           stripe_secret_key_enc = COALESCE(excluded.stripe_secret_key_enc, payout_rail_configs.stripe_secret_key_enc),
           stripe_key_kind = CASE WHEN excluded.stripe_secret_key_enc IS NOT NULL THEN excluded.stripe_key_kind ELSE payout_rail_configs.stripe_key_kind END,
           wise_api_token_enc = COALESCE(excluded.wise_api_token_enc, payout_rail_configs.wise_api_token_enc),
           wise_profile_id = COALESCE(excluded.wise_profile_id, payout_rail_configs.wise_profile_id),
           paypal_client_id = COALESCE(excluded.paypal_client_id, payout_rail_configs.paypal_client_id),
           paypal_client_secret_enc = COALESCE(excluded.paypal_client_secret_enc, payout_rail_configs.paypal_client_secret_enc),
           paypal_sandbox = excluded.paypal_sandbox,
           updated_at = excluded.updated_at
         WHERE payout_rail_configs.org_id = excluded.org_id`,
      )
      .bind(
        programId,
        ctx.orgId,
        effectiveExecutionMode,
        body.scheduleFrequency ?? saved?.schedule_frequency ?? DEFAULT_PAYOUT_SETTINGS.scheduleFrequency,
        body.requireVerifiedTaxForm == null ? (saved?.require_verified_tax_form ?? 1) : body.requireVerifiedTaxForm === false ? 0 : 1,
        body.autoSettleThresholdMinor ?? progOwned.min_payout_minor ?? saved?.auto_settle_threshold_minor ?? 5000,
        encStripe,
        // Only the kind of key ("restricted" / "secret"), never the key: the settings page shows it
        // without decrypting anything.
        encStripe ? classifyStripeKey(body.stripeSecretKey?.trim() ?? null) : null,
        encWise,
        body.wiseProfileId || null,
        body.paypalClientId || null,
        encPaypal,
        body.paypalSandbox == null ? (saved?.paypal_sandbox ?? 0) : body.paypalSandbox ? 1 : 0,
        now,
      )
      .run();

    // Without the tax form rule nothing else would pick up the withdrawals that were waiting for one.
    if (body.requireVerifiedTaxForm === false) {
      await db
        .prepare("UPDATE payout_requests SET status = 'requested', note = NULL WHERE org_id = ? AND program_id = ? AND status = 'held_missing_tax'")
        .bind(ctx.orgId, programId)
        .run();
    }

    if (body.scheduleDayOfMonth !== undefined) {
      await db
        .prepare("UPDATE payout_rail_configs SET schedule_day_of_month = ? WHERE program_id = ? AND org_id = ?")
        .bind(body.scheduleDayOfMonth === null || body.scheduleDayOfMonth === 1 ? null : body.scheduleDayOfMonth, programId, ctx.orgId)
        .run();
    }

    // Keep programs.min_payout_minor synchronized with payout_rail_configs.auto_settle_threshold_minor!
    if (body.autoSettleThresholdMinor !== undefined && Number.isFinite(body.autoSettleThresholdMinor)) {
      await db
        .prepare("UPDATE programs SET min_payout_minor = ?, updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(Math.max(0, Math.round(body.autoSettleThresholdMinor)), now, programId, ctx.orgId)
        .run();
    }

    await db
      .prepare(
        `INSERT INTO payout_provider_webhooks
          (program_id, org_id, webhook_token, stripe_webhook_secret_enc, wise_webhook_secret_enc, paypal_webhook_secret_enc, usdc_api_key_enc, usdc_webhook_secret_enc, usdc_network, usdc_api_base, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           stripe_webhook_secret_enc = COALESCE(excluded.stripe_webhook_secret_enc, payout_provider_webhooks.stripe_webhook_secret_enc),
           wise_webhook_secret_enc = COALESCE(excluded.wise_webhook_secret_enc, payout_provider_webhooks.wise_webhook_secret_enc),
           paypal_webhook_secret_enc = COALESCE(excluded.paypal_webhook_secret_enc, payout_provider_webhooks.paypal_webhook_secret_enc),
           usdc_api_key_enc = COALESCE(excluded.usdc_api_key_enc, payout_provider_webhooks.usdc_api_key_enc),
           usdc_webhook_secret_enc = COALESCE(excluded.usdc_webhook_secret_enc, payout_provider_webhooks.usdc_webhook_secret_enc),
           usdc_network = COALESCE(excluded.usdc_network, payout_provider_webhooks.usdc_network),
           usdc_api_base = COALESCE(excluded.usdc_api_base, payout_provider_webhooks.usdc_api_base),
           updated_at = excluded.updated_at
         WHERE payout_provider_webhooks.org_id = excluded.org_id`,
      )
      .bind(
        programId,
        ctx.orgId,
        createId("pwh", now),
        encStripeWh,
        encWiseWh,
        encPaypalWh,
        encUsdc,
        encUsdcWh,
        body.usdcNetwork ?? savedUsdc?.usdc_network ?? "base",
        body.usdcApiBase?.trim() || null,
        now,
        now,
      )
      .run();

    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "unknown",
      "payout_config.updated",
      "program",
      programId,
      {
        executionMode: effectiveExecutionMode,
        scheduleFrequency: body.scheduleFrequency,
        // Which credentials were added or replaced (names only, never values).
        credentials: credentialChanges,
        ...(usdcBaseChanged ? { usdcApiBase: { from: savedUsdc?.usdc_api_base ?? null, to: body.usdcApiBase!.trim() } } : {}),
        encryption: "AES-256-GCM",
      },
    );
    return c.json({
      ok: true,
      executionMode: effectiveExecutionMode,
      encryption: "AES-256-GCM",
      ...(generatedUsdcWebhookSecret
        ? {
            usdcWebhookSecret: generatedUsdcWebhookSecret,
            usdcWebhookSecretNote: "Copy this USDC webhook signing secret into your USDC gateway now. It is shown only once.",
          }
        : {}),
    });
  });

  // Remove one provider's saved payout credentials (and that provider's webhook secret). To replace a
  // credential, save the new one with PUT /payout-config: it overwrites the old value.
  app.delete("/v1/programs/:id/payout-config/credentials/:provider", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const provider = (c.req.param("provider") ?? "").toLowerCase() as PayoutCredentialProvider;
    const spec = Object.prototype.hasOwnProperty.call(PAYOUT_CREDENTIAL_PROVIDERS, provider)
      ? PAYOUT_CREDENTIAL_PROVIDERS[provider]
      : null;
    if (!spec) {
      return c.json(
        { error: { code: "unknown_payout_provider", message: "provider must be one of: stripe, wise, paypal, usdc." } },
        400,
      );
    }
    const owned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!owned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);

    const now = Date.now();
    const statements: D1PreparedStatement[] =
      provider === "stripe"
        ? [
            db.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = NULL, stripe_key_kind = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?"),
            db.prepare("UPDATE payout_provider_webhooks SET stripe_webhook_secret_enc = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?"),
          ]
        : provider === "wise"
          ? [
              db.prepare("UPDATE payout_rail_configs SET wise_api_token_enc = NULL, wise_profile_id = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?"),
              db.prepare("UPDATE payout_provider_webhooks SET wise_webhook_secret_enc = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?"),
            ]
          : provider === "paypal"
            ? [
                db.prepare(
                  "UPDATE payout_rail_configs SET paypal_client_id = NULL, paypal_client_secret_enc = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?",
                ),
                db.prepare("UPDATE payout_provider_webhooks SET paypal_webhook_secret_enc = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?"),
              ]
            : [
                db.prepare(
                  "UPDATE payout_provider_webhooks SET usdc_api_key_enc = NULL, usdc_webhook_secret_enc = NULL, updated_at = ? WHERE program_id = ? AND org_id = ?",
                ),
              ];
    const results = await db.batch(statements.map((s) => s.bind(now, programId, ctx.orgId)));
    const removed = results.some((r) => (r.meta?.changes ?? 0) > 0);

    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "unknown",
      "payout_config.credentials_removed",
      "program",
      programId,
      { provider, removedFields: spec.fields },
    );
    return c.json({ ok: true, provider, removed });
  });

  // Live Payout Provider Connection & Balance Verification (`Stripe`, `Wise`, `PayPal`, `USDC`)
  const handleTestPayoutProvider = async (c: Context) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const body = (await c.req.json()) as {
      provider: "stripe_connect" | "wise" | "paypal" | "crypto_usdc";
      stripeSecretKey?: string;
      stripeApiBase?: string;
      wiseApiToken?: string;
      wiseProfileId?: string;
      wiseApiBase?: string;
      paypalClientId?: string;
      paypalClientSecret?: string;
      paypalSandbox?: boolean;
      paypalApiBase?: string;
      testUsdcWallet?: string;
      usdcNetwork?: "base" | "polygon" | "arbitrum" | "solana";
    };

    const [saved, savedWh] = await Promise.all([
      db
        .prepare("SELECT * FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<{
          stripe_secret_key_enc: string | null;
          wise_api_token_enc: string | null;
          wise_profile_id: string | null;
          paypal_client_id: string | null;
          paypal_client_secret_enc: string | null;
          paypal_sandbox: number;
        }>()
        .catch(() => null),
      db
        .prepare("SELECT usdc_network FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<{ usdc_network: "base" | "polygon" | "arbitrum" | "solana" | null }>()
        .catch(() => null),
    ]);

    const isAllowedProviderApiBase = (rawBase: string | undefined, allowedHosts: string[]): boolean => {
      if (!rawBase) return true;
      try {
        const u = new URL(rawBase);
        const h = u.hostname.toLowerCase();
        if (h === "localhost" || h === "127.0.0.1") return true;
        return u.protocol === "https:" && allowedHosts.includes(h);
      } catch {
        return false;
      }
    };

    if (body.provider === "stripe_connect") {
      if (!isAllowedProviderApiBase(body.stripeApiBase, ["api.stripe.com"])) {
        return c.json({ ok: false, provider: "stripe_connect", message: "Disallowed Stripe API base URL." }, 400);
      }
      // A key typed in to test must be one that could be saved (restricted); the saved key is tested as-is.
      if (body.stripeSecretKey?.trim()) {
        const refusal = stripeKeyRefusal(body.stripeSecretKey);
        if (refusal) return c.json({ ok: false, provider: "stripe_connect", code: refusal.code, message: refusal.message }, 400);
      }
      const key =
        body.stripeSecretKey?.trim() ||
        (await decryptField(saved?.stripe_secret_key_enc, signingSecret, { orgId: ctx.orgId, purpose: "payout_rail_configs.stripe_secret_key_enc" }));
      if (!key) {
        return c.json({ ok: false, provider: "stripe_connect", message: "No Stripe restricted key provided or saved yet." }, 400);
      }
      const res = await testStripePayoutProvider({ secretKey: key, apiBase: body.stripeApiBase });
      return c.json(res);
    }

    if (body.provider === "wise") {
      if (!isAllowedProviderApiBase(body.wiseApiBase, ["api.wise.com", "api.sandbox.transferwise.tech"])) {
        return c.json({ ok: false, provider: "wise", message: "Disallowed Wise API base URL." }, 400);
      }
      const tok =
        body.wiseApiToken?.trim() ||
        (await decryptField(saved?.wise_api_token_enc, signingSecret, { orgId: ctx.orgId, purpose: "payout_rail_configs.wise_api_token_enc" }));
      if (!tok) {
        return c.json({ ok: false, provider: "wise", message: "No Wise API Token provided or saved yet." }, 400);
      }
      const res = await testWisePayoutProvider({
        apiToken: tok,
        profileId: body.wiseProfileId?.trim() || saved?.wise_profile_id,
        apiBase: body.wiseApiBase,
      });
      if (res.ok && res.discoveredProfileId && !saved?.wise_profile_id) {
        await db
          .prepare("UPDATE payout_rail_configs SET wise_profile_id = ? WHERE program_id = ? AND org_id = ?")
          .bind(res.discoveredProfileId, programId, ctx.orgId)
          .run()
          .catch(() => {});
      }
      return c.json(res);
    }

    if (body.provider === "paypal") {
      if (!isAllowedProviderApiBase(body.paypalApiBase, ["api-m.paypal.com", "api-m.sandbox.paypal.com"])) {
        return c.json({ ok: false, provider: "paypal", message: "Disallowed PayPal API base URL." }, 400);
      }
      const cid = body.paypalClientId?.trim() || saved?.paypal_client_id;
      const sec =
        body.paypalClientSecret?.trim() ||
        (await decryptField(saved?.paypal_client_secret_enc, signingSecret, { orgId: ctx.orgId, purpose: "payout_rail_configs.paypal_client_secret_enc" }));
      if (!cid || !sec) {
        return c.json({ ok: false, provider: "paypal", message: "PayPal Client ID and Client Secret are required." }, 400);
      }
      const res = await testPayPalPayoutProvider({
        clientId: cid,
        clientSecret: sec,
        sandbox: body.paypalSandbox ?? saved?.paypal_sandbox === 1,
        apiBase: body.paypalApiBase,
      });
      return c.json(res);
    }

    const effectiveUsdcNet = body.usdcNetwork ?? savedWh?.usdc_network ?? "base";
    // Honest result: this check validates a wallet ADDRESS FORMAT only. It does not contact the
    // USDC provider, so it never reports "valid" without an address to check.
    if (!body.testUsdcWallet || !body.testUsdcWallet.trim()) {
      return c.json({
        ok: false,
        provider: "crypto_usdc",
        network: effectiveUsdcNet,
        checked: "nothing",
        message: `Enter a ${effectiveUsdcNet.toUpperCase()} wallet address to validate. This test checks the address format only; it does not connect to your USDC provider.`,
      });
    }
    const walletOk =
      isValidUsdcWalletAddress(body.testUsdcWallet, effectiveUsdcNet) ||
      (body.usdcNetwork === undefined && isValidUsdcWalletAddress(body.testUsdcWallet, "solana"));
    return c.json({
      ok: walletOk,
      provider: "crypto_usdc",
      network: effectiveUsdcNet,
      checked: "address_format",
      message: walletOk
        ? `Wallet address format is valid for ${effectiveUsdcNet.toUpperCase()}. (Provider connectivity is not tested.)`
        : `Invalid USDC wallet address format for ${effectiveUsdcNet.toUpperCase()}.`,
    });
  };
  app.post("/v1/programs/:id/payout-config/test-provider", handleTestPayoutProvider);
  app.post("/v1/programs/:id/payout-rails/test-provider", handleTestPayoutProvider);

  // Link a partner's EXISTING Stripe connected account (brands paying through their Stripe App can't
  // create accounts). The id is checked at Stripe with the program's credential: only an account
  // connected to the brand's own Stripe account is accepted, and never the brand's own account.
  app.post("/v1/programs/:id/payout-config/stripe-app/link-account", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const secret = secretRes.secret;
    const body = (await c.req.json().catch(() => ({}))) as { affiliateId?: unknown; accountId?: unknown };
    const affiliateId = typeof body.affiliateId === "string" ? body.affiliateId.trim() : "";
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    if (!affiliateId || !accountId) {
      return c.json({ error: { code: "validation_failed", message: "Send the partner (affiliateId) and their Stripe account ID (accountId, acct_…)." } }, 400);
    }
    const aff = await db
      .prepare("SELECT id, program_id, env_mode, email, display_name, preferred_locale FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(affiliateId, ctx.orgId, programId)
      .first<{ id: string; program_id: string; env_mode: string | null; email: string; display_name: string; preferred_locale: string | null }>()
      .catch(nullIfMissingSchema);
    if (!aff) return c.json({ error: { code: "affiliate_not_found", message: "Partner not found in this program" } }, 404);
    const cfg = await db
      .prepare("SELECT execution_mode, stripe_secret_key_enc FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ execution_mode: string; stripe_secret_key_enc: string | null }>()
      .catch(nullIfMissingSchema);
    if (cfg?.execution_mode !== "self_managed_api") {
      return c.json(
        {
          error: {
            code: "own_stripe_payouts_required",
            message: "Linking a partner's Stripe account works when the program pays from your own Stripe account. Choose My Stripe account in payout settings first.",
          },
        },
        409,
      );
    }
    const envMode: "live" | "test" = aff.env_mode === "test" ? "test" : "live";
    // Same order as payouts: the Stripe App token, then the restricted key of the same mode.
    const app = await service.resolveProgramStripeApp(db, ctx.orgId, programId, envMode, true);
    let credential: { key: string; type: "stripe_app_oauth" | "restricted_key" } | null =
      app?.status === "active" && app.accessToken ? { key: app.accessToken, type: "stripe_app_oauth" } : null;
    if (!credential) {
      const pasted = await decryptField(cfg.stripe_secret_key_enc, secret, { orgId: ctx.orgId, purpose: "payout_rail_configs.stripe_secret_key_enc" });
      if (pasted && stripeKeyEnvMode(pasted) === envMode) credential = { key: pasted, type: "restricted_key" };
    }
    if (!credential) {
      return c.json(
        {
          error: {
            code: "stripe_credentials_missing",
            message:
              app && app.status !== "not_installed" && app.message
                ? app.message
                : `Install the OpenFiliate Stripe App or save a ${envMode === "test" ? "test-mode " : ""}Stripe restricted key in payout settings, then try again.`,
          },
        },
        409,
      );
    }
    const verified = await verifyStripeConnectedAccount({
      secretKey: credential.key,
      accountId,
      platformAccountId: app?.stripeAccountId ?? null,
    });
    if (!verified.ok) {
      return c.json({ error: { code: verified.code, message: verified.message } }, verified.code === "stripe_unreachable" ? 502 : 400);
    }
    const now = Date.now();
    // One Stripe account pays one partner: never hand another partner's account to this one.
    if (await stripeAccountTakenByOtherPartner(db, ctx.orgId, aff.id, verified.accountId, now)) {
      return c.json({ error: { code: "account_already_linked", message: "That Stripe account is already linked to another partner." } }, 409);
    }
    // Which credential checked the account (the type, never the value).
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "payout_credentials.used", "affiliate", aff.id, {
        programId,
        provider: "stripe",
        purpose: "link_connected_account",
        credentialType: credential.type,
      })
      .catch(() => {});
    const result = (status: "pending_partner_confirmation" | "confirmed", proposedAt: number | null) =>
      c.json({
        data: {
          linked: status === "confirmed",
          status,
          affiliateId: aff.id,
          accountId: verified.accountId,
          payoutsEnabled: verified.payoutsEnabled,
          credentialType: credential.type,
          proposedAt,
        },
      });
    // Already this partner's own account (made by our onboarding, or one they confirmed): nothing to do.
    const { link, raw } = await readBrandStripeLink(db, ctx.orgId, aff.id, now);
    if ((await readPlatformConnectAccount(db, ctx.orgId, aff.id)) === verified.accountId || (link.confirmed?.accountId === verified.accountId && !link.pending)) {
      return result("confirmed", null);
    }
    if (envMode === "test") {
      // Test mode: the partner's confirmation guards real earnings against a brand redirecting them, and
      // test mode has none (test transfers only). The account is used at once, so a brand (or a Stripe
      // app reviewer) can try the whole payout flow without signing in as the partner.
      if (!(await writeBrandStripeLink(db, ctx.orgId, aff.id, { pending: null, confirmed: { accountId: verified.accountId, confirmedAt: now } }, raw, now))) {
        return c.json({ error: { code: "conflict", message: "This partner's Stripe account was changed at the same moment. Try again." } }, 409);
      }
      const destScope = { orgId: ctx.orgId, purpose: "affiliates.payout_details_encrypted" };
      await db
        .prepare("UPDATE affiliates SET payout_method_type = 'stripe_connect', payout_details_encrypted = ?, payout_updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(await encryptField(verified.accountId, secret, destScope), now, aff.id, ctx.orgId)
        .run();
      await service
        .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.stripe_account_link.confirmed", "affiliate", aff.id, {
          programId,
          account: summarizePayoutDestination("stripe_connect", verified.accountId),
          credentialType: credential.type,
          testMode: true,
        })
        .catch(() => {});
      return result("confirmed", null);
    }
    if (link.pending?.accountId === verified.accountId && link.pending.programId === programId) {
      return result("pending_partner_confirmation", link.pending.proposedAt);
    }
    // The brand only PROPOSES the account. It never becomes the payout destination (and never gets
    // Stripe setup pages) until the partner confirms it in their portal.
    const pending: NonNullable<BrandStripeLink["pending"]> = {
      id: `slk_${crypto.randomUUID().replace(/-/g, "")}`,
      accountId: verified.accountId,
      programId,
      proposedBy: { type: ctx.actorType ?? "merchant_user", id: ctx.actorId ?? "admin" },
      proposedAt: now,
      payoutsEnabled: verified.payoutsEnabled,
    };
    if (!(await writeBrandStripeLink(db, ctx.orgId, aff.id, { pending, confirmed: link.confirmed }, raw, now))) {
      return c.json({ error: { code: "conflict", message: "This partner's Stripe account was changed at the same moment. Try again." } }, 409);
    }
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.stripe_account_link.proposed", "affiliate", aff.id, {
        programId,
        linkId: pending.id,
        account: summarizePayoutDestination("stripe_connect", verified.accountId),
        replaced: link.pending ? summarizePayoutDestination("stripe_connect", link.pending.accountId) : null,
        credentialType: credential.type,
      })
      .catch(() => {});
    if (aff.email && !aff.email.endsWith("@redacted.invalid")) {
      const prog = await db
        .prepare("SELECT id, name, custom_domain FROM programs WHERE id = ? AND org_id = ?")
        .bind(programId, ctx.orgId)
        .first<{ id: string; name: string; custom_domain: string | null }>()
        .catch(() => null);
      const mail = renderStripeAccountLinkProposedEmail(
        {
          brandName: prog?.name ?? "Partner Program",
          portalUrl: await service.partnerPortalUrl(ctx.orgId, prog ?? { id: programId }, { tab: "earnings", anchor: "payout-settings" }),
          locale: normalizeLocale(aff.preferred_locale),
        },
        { displayName: aff.display_name, maskedAccount: maskPayoutDestination(verified.accountId) ?? verified.accountId },
      );
      await service
        .dispatchAndLogEmail(db, {
          orgId: ctx.orgId,
          programId,
          template: "partner.stripe_account_link_proposed",
          to: aff.email,
          fromName: `${prog?.name ?? "OpenFiliate"} Security`,
          ...mail,
        })
        .catch(() => {});
    }
    return result("pending_partner_confirmation", now);
  });

  // Where a brand-proposed Stripe account stands for one partner (the console's "waiting" state).
  app.get("/v1/programs/:id/payout-config/stripe-app/link-account", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const affiliateId = (c.req.query("affiliateId") ?? "").trim();
    if (!affiliateId) return c.json({ error: { code: "validation_failed", message: "Send the partner (affiliateId)." } }, 400);
    const aff = await db
      .prepare("SELECT id FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(affiliateId, ctx.orgId, programId)
      .first<{ id: string }>()
      .catch(nullIfMissingSchema);
    if (!aff) return c.json({ error: { code: "affiliate_not_found", message: "Partner not found in this program" } }, 404);
    const now = Date.now();
    const { link } = await readBrandStripeLink(db, ctx.orgId, aff.id, now);
    const pending = link.pending && link.pending.programId === programId ? link.pending : null;
    return c.json({
      data: {
        affiliateId: aff.id,
        status: pending ? "pending_partner_confirmation" : link.confirmed ? "confirmed" : "none",
        pending: pending
          ? { accountId: pending.accountId, proposedAt: pending.proposedAt, expiresAt: pending.proposedAt + BRAND_STRIPE_LINK_PENDING_TTL_MS }
          : null,
        confirmed: link.confirmed,
      },
    });
  });

  // Asynchronous Payout Settlement & Bounce Webhook Receiver (Idempotent + Ledger Safe!)
  const handlePayoutWebhook = async (c: Context) => {
    const { db, service } = await initRequest(c.req.raw);
    const provider = c.req.param("provider") ?? "generic";
    const token = c.req.param("token") ?? "";

    const normProvider = provider.toLowerCase();
    const isUsdcWebhook = (USDC_WEBHOOK_PROVIDERS as readonly string[]).includes(normProvider);
    // Only known providers: an unknown name no longer falls through to the USDC branch.
    if (!isUsdcWebhook && !["stripe", "stripe_connect", "wise", "paypal"].includes(normProvider)) {
      return c.json(
        { error: { code: "unknown_payout_provider", message: "Payout webhooks are accepted for stripe, wise, paypal and usdc only." } },
        404,
      );
    }
    const wh = await db
      .prepare(
        "SELECT program_id, org_id, webhook_token, stripe_webhook_secret_enc, wise_webhook_secret_enc, paypal_webhook_secret_enc, usdc_api_key_enc, usdc_webhook_secret_enc, usdc_api_base FROM payout_provider_webhooks WHERE webhook_token = ?",
      )
      .bind(token)
      .first<{
        program_id: string;
        org_id: string;
        webhook_token: string;
        stripe_webhook_secret_enc?: string | null;
        wise_webhook_secret_enc?: string | null;
        paypal_webhook_secret_enc?: string | null;
        usdc_api_key_enc: string | null;
        usdc_webhook_secret_enc: string | null;
        usdc_api_base: string | null;
      }>()
      .catch(() => null);
    if (!wh) {
      return c.json({ error: { code: "invalid_webhook_token", message: "Unknown payout webhook receiver token" } }, 404);
    }

    const bodyRead = await readBoundedRequestText(c.req.raw, 1_048_576);
    if (!bodyRead.ok) {
      return c.json({ error: { code: "payload_too_large", message: "Payout webhook payload exceeds 1MB limit" } }, 413);
    }
    const rawBody = bodyRead.text;
    const { bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const encKey = secretRes.secret;
    const normProv = provider.toLowerCase();
    const providerSecretColumn =
      normProv === "stripe" || normProv === "stripe_connect"
        ? "stripe_webhook_secret_enc"
        : normProv === "wise"
          ? "wise_webhook_secret_enc"
          : normProv === "paypal"
            ? "paypal_webhook_secret_enc"
            : // USDC: its own webhook secret, never the USDC API key.
              "usdc_webhook_secret_enc";
    const encryptedProviderSecret = wh[providerSecretColumn];
    // A secret that can't be decrypted is treated as missing (the request is refused), never used as-is.
    const configuredSecret = encryptedProviderSecret
      ? await decryptStoredField(
          db,
          { table: "payout_provider_webhooks", column: providerSecretColumn, idColumn: "program_id", id: wh.program_id, orgId: wh.org_id },
          encryptedProviderSecret,
          encKey,
        ).catch(() => null)
      : null;
    // Circle-signed notifications are checked against Circle's public key, looked up with the saved
    // USDC API key (an outbound call only; the key is never compared with anything in the request).
    const circleSigned = isUsdcWebhook && Boolean(c.req.header("X-Circle-Signature"));
    const circleApiKey =
      circleSigned && wh.usdc_api_key_enc
        ? await decryptField(wh.usdc_api_key_enc, encKey, { orgId: wh.org_id, purpose: "payout_provider_webhooks.usdc_api_key_enc" })
        : null;
    const reqHost = new URL(c.req.url).hostname.toLowerCase();
    const allowLocalDevSkip =
      configuredSecret === "dev_skip_sig" &&
      !isEdgeRequest(c.req.raw) &&
      (reqHost === "localhost" || reqHost === "127.0.0.1" || reqHost === "[::1]" || reqHost.endsWith(".test"));
    if (!allowLocalDevSkip && !(circleSigned && circleApiKey) && (!configuredSecret || configuredSecret === "dev_skip_sig")) {
      return c.json(
        {
          error: {
            code: "webhook_secret_not_configured",
            message: isUsdcWebhook
              ? "Configure a USDC webhook signing secret (separate from the USDC API key), or save your Circle API key to receive Circle-signed notifications"
              : `Configure a ${normProv} payout webhook signing secret before receiving webhook events`,
          },
        },
        401,
      );
    }
    const effectiveSigningSecret = allowLocalDevSkip ? null : configuredSecret;
    let ppClientId: string | null = null;
    let ppClientSecret: string | null = null;
    let ppSandbox = false;
    if (normProv === "paypal" && c.req.header("PAYPAL-TRANSMISSION-SIG")) {
      const ppRailCfg = await db
        .prepare("SELECT paypal_client_id, paypal_client_secret_enc, paypal_sandbox FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
        .bind(wh.program_id, wh.org_id)
        .first<{ paypal_client_id: string | null; paypal_client_secret_enc: string | null; paypal_sandbox: number }>()
        .catch(nullIfMissingSchema);
      ppClientId = ppRailCfg?.paypal_client_id ?? null;
      ppClientSecret = ppRailCfg?.paypal_client_secret_enc
        ? await decryptField(ppRailCfg.paypal_client_secret_enc, encKey, { orgId: wh.org_id, purpose: "payout_rail_configs.paypal_client_secret_enc" })
        : null;
      ppSandbox = ppRailCfg?.paypal_sandbox === 1;
    }
    const parsed = await verifyAndParsePayoutWebhook({
      provider,
      rawBody,
      headers: c.req.raw.headers,
      signingSecret: effectiveSigningSecret,
      paypalClientId: ppClientId,
      paypalClientSecret: ppClientSecret,
      paypalSandbox: ppSandbox,
      circleApiKey,
      circleApiBase: wh.usdc_api_base,
    });
    if (!parsed.verified) {
      return c.json({ error: { code: "invalid_signature", message: "Payout webhook signature verification failed" } }, 401);
    }

    const evt = parsed.event;
    // Strict At-Least-Once Deduplication Check & Atomic Pre-Claim scoped to (org_id, provider, event_id)
    const already = await db
      .prepare("SELECT event_id, status_applied FROM payout_webhook_events WHERE org_id = ? AND provider = ? AND event_id = ?")
      .bind(wh.org_id, normProv, evt.eventId)
      .first<{ event_id: string; status_applied: string }>()
      .catch(nullIfMissingSchema);
    // A delivery that died halfway leaves its claim behind: after a few minutes the next retry takes over.
    if (already?.status_applied === "processing") {
      await db
        .prepare("DELETE FROM payout_webhook_events WHERE org_id = ? AND provider = ? AND event_id = ? AND status_applied = 'processing' AND processed_at < ?")
        .bind(wh.org_id, normProv, evt.eventId, Date.now() - 5 * 60_000)
        .run();
    }
    if (already && already.status_applied !== "processing") {
      return c.json({
        received: true,
        deduplicated: true,
        duplicate: true,
        eventId: evt.eventId,
        statusApplied: already.status_applied,
      });
    }
    const claimEvt = await db
      .prepare(
        `INSERT OR IGNORE INTO payout_webhook_events
          (event_id, org_id, program_id, provider, payout_item_id, event_type, status_applied, payload_json, processed_at)
         VALUES (?, ?, ?, ?, NULL, ?, 'processing', ?, ?)`,
      )
      .bind(evt.eventId, wh.org_id, wh.program_id, normProv, evt.eventType, rawBody.slice(0, 8000), Date.now())
      .run();
    if ((claimEvt.meta?.changes ?? 0) === 0) {
      // Another delivery of this event is being handled right now. If it fails, only a retry can finish it.
      c.header("Retry-After", "300");
      return c.json({ error: { code: "event_in_progress", message: "This event is already being processed. Please retry shortly." }, eventId: evt.eventId }, 503);
    }

    let targetItemId: string | null = evt.payoutItemId ?? null;
    let statusApplied = "ignored";
    try {
      if (!targetItemId && evt.externalTransferId) {
        const match = await db
          .prepare(
            `SELECT pi.id
             FROM payout_items pi
             JOIN payout_batches pb ON pb.id = pi.batch_id
             WHERE pi.org_id = ? AND pi.external_transfer_id = ?
             ORDER BY pb.program_id = ? DESC
             LIMIT 1`,
          )
          .bind(wh.org_id, evt.externalTransferId, wh.program_id)
          .first<{ id: string }>();
        targetItemId = match?.id ?? null;
      }

      let itemRow = targetItemId
        ? await db
            .prepare(
              `SELECT pi.status, pi.external_transfer_id, pb.program_id, a.env_mode
               FROM payout_items pi
               JOIN payout_batches pb ON pb.id = pi.batch_id
               JOIN affiliates a ON a.id = pi.affiliate_id
               WHERE pi.id = ? AND +pi.org_id = ?`,
            )
            .bind(targetItemId, wh.org_id)
            .first<{ status: string; external_transfer_id: string | null; program_id: string; env_mode: "live" | "test" }>()
        : null;
      // Programs that pay from one provider account get all its events at one address, whichever program it was
      // set up for. Someone who can only change one program's webhook secret must not be able to settle another's
      // payouts, so the event has to name the transfer that paid the item, or both programs must share the secret.
      if (itemRow && itemRow.program_id !== wh.program_id && (!evt.externalTransferId || itemRow.external_transfer_id !== evt.externalTransferId)) {
        const other = await db
          .prepare(`SELECT ${providerSecretColumn} AS secret FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?`)
          .bind(itemRow.program_id, wh.org_id)
          .first<{ secret: string | null }>();
        const otherSecret = other?.secret
          ? await decryptStoredField(
              db,
              { table: "payout_provider_webhooks", column: providerSecretColumn, idColumn: "program_id", id: itemRow.program_id, orgId: wh.org_id },
              other.secret,
              encKey,
            ).catch(() => null)
          : null;
        if (!effectiveSigningSecret || otherSecret !== effectiveSigningSecret) itemRow = null;
      }
      // A reversal only counts for the transfer that paid the item, not for an earlier attempt's.
      const otherTransfer = Boolean(
        evt.action === "fail_unlock" &&
          evt.externalTransferId?.startsWith("tr_") &&
          itemRow?.external_transfer_id?.startsWith("tr_") &&
          itemRow.external_transfer_id !== evt.externalTransferId,
      );

      const whCtx: TenantContext = systemTenantContext(
        wh.org_id,
        itemRow?.env_mode === "test" ? "test" : "live",
        "payout_provider_webhook",
      );

      if (targetItemId && evt.action === "settle") {
        if (itemRow && (itemRow.status === "locked" || itemRow.status === "sent")) {
          await service.settleSinglePayoutItem(
            db,
            whCtx,
            targetItemId,
            evt.externalTransferId ?? undefined,
            new URL(c.req.url).origin,
          );
          statusApplied = "settled";
        } else if (itemRow?.status === "failed_unlocked") {
          // The money was released (by a person or a sweep), and now the provider says it did arrive. Events can
          // also come out of order, so nothing is booked by itself: the item says so and the log keeps it.
          await db
            .prepare("UPDATE payout_items SET failure_reason = ? WHERE id = ? AND org_id = ? AND status = 'failed_unlocked'")
            .bind(
              "The provider reported this payout as paid after it was returned to the partner's balance. Check with the provider before paying this partner again.",
              targetItemId,
              wh.org_id,
            )
            .run();
          await service.writeAuditLog(db, wh.org_id, "system_workflow", "payout_provider_webhook", "payout_item.paid_after_release", "payout_item", targetItemId, {
            provider: normProv,
            eventId: evt.eventId,
            externalTransferId: evt.externalTransferId ?? null,
          });
          statusApplied = "paid_after_release";
        } else {
          statusApplied = itemRow?.status ?? "not_found";
        }
      } else if (targetItemId && evt.action === "fail_unlock") {
        if (otherTransfer) {
          statusApplied = "ignored_other_transfer";
        } else if (itemRow && (itemRow.status === "locked" || itemRow.status === "sent")) {
          await service.failAndUnlockPayoutItem(db, whCtx, targetItemId, evt.failureReason);
          statusApplied = "failed_unlocked";
        } else if (itemRow && itemRow.status === "settled") {
          await service.reverseSettledPayoutItemOnBounce(db, whCtx, targetItemId, evt.failureReason);
          statusApplied = "failed_unlocked";
        } else {
          statusApplied = itemRow?.status ?? "not_found";
        }
      } else if (evt.action === "account_updated" && evt.stripeAccountId) {
        const n = await service.recordStripeConnectReadinessForAccount(db, wh.org_id, evt.stripeAccountId, evt.payoutsEnabled === true);
        statusApplied = n > 0 ? "account_updated" : "ignored_unmatched_account";
      }

      if (statusApplied === "not_found") {
        if (!evt.payoutItemId) {
          await db
            .prepare(
              "UPDATE payout_webhook_events SET status_applied = 'ignored_unmatched', processed_at = ? WHERE org_id = ? AND provider = ? AND event_id = ?",
            )
            .bind(Date.now(), wh.org_id, normProv, evt.eventId)
            .run()
            .catch(() => {});
          return c.json({ received: true, matched: false, eventId: evt.eventId, statusApplied: "ignored_unmatched" });
        }
        await db
          .prepare("DELETE FROM payout_webhook_events WHERE org_id = ? AND provider = ? AND event_id = ? AND status_applied = 'processing'")
          .bind(wh.org_id, normProv, evt.eventId)
          .run()
          .catch(() => {});
        return c.json(
          { received: false, error: { code: "payout_item_not_found", message: "Referenced payout item not found yet; retry allowed" } },
          404,
        );
      }

      await db
        .prepare(
          "UPDATE payout_webhook_events SET payout_item_id = ?, status_applied = ?, processed_at = ? WHERE org_id = ? AND provider = ? AND event_id = ?",
        )
        .bind(targetItemId, statusApplied, Date.now(), wh.org_id, normProv, evt.eventId)
        .run();
    } catch (err) {
      await db
        .prepare("DELETE FROM payout_webhook_events WHERE org_id = ? AND provider = ? AND event_id = ? AND status_applied = 'processing'")
        .bind(wh.org_id, normProv, evt.eventId)
        .run()
        .catch(() => {});
      throw err;
    }

    return c.json({ received: true, eventId: evt.eventId, action: evt.action, payoutItemId: targetItemId, statusApplied });
  };

  app.post("/v1/ingest/payouts/:provider/:token", handlePayoutWebhook);
  app.post("/v1/webhooks/payouts/:provider/:token", handlePayoutWebhook);

  app.get("/v1/payout-batches/:id/items", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const items = (
      await db
        .prepare(
          `SELECT pi.*, a.display_name, a.email, a.referral_handle
           FROM payout_items pi
           JOIN affiliates a ON a.id = pi.affiliate_id
           WHERE pi.batch_id = ? AND pi.org_id = ?
           ORDER BY pi.created_at ASC`,
        )
        .bind(c.req.param("id"), ctx.orgId)
        .all()
    ).results;
    return c.json({ data: items });
  });

  app.post("/v1/payout-items/:id/settle", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as { externalTransferId?: string };
    // Same rule as batch mark-paid: an unfunded cloud auto-payout batch pays itself once its funding
    // invoice is paid, so marking one of its items paid by hand would settle the money twice.
    const settleBatch = await db
      .prepare(
        "SELECT pb.status, pb.execution_mode FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id WHERE pi.id = ? AND pi.org_id = ? AND pb.org_id = ?",
      )
      .bind(c.req.param("id"), ctx.orgId, ctx.orgId)
      .first<{ status: string; execution_mode: string }>();
    if (settleBatch?.execution_mode === "cloud_auto_payout" && settleBatch.status === "awaiting_funding") {
      return c.json(
        {
          error: {
            code: "batch_awaiting_funding",
            message: "This payout is paid automatically once its batch's funding invoice is paid, so it can't be marked as paid by hand.",
          },
        },
        409,
      );
    }
    const res = await service.settleSinglePayoutItem(
      db,
      ctx,
      c.req.param("id"),
      body.externalTransferId,
      new URL(c.req.url).origin,
    );
    return c.json({ data: res });
  });

  app.post("/v1/payout-items/:id/fail-unlock", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as { failureReason?: string; confirmNotPaid?: boolean; confirmDeleted?: boolean };
    // A "sent" transfer may still arrive: unlocking it puts the money back to be paid again, so a
    // person must confirm the provider says it failed (provider webhooks unlock failed items themselves).
    const itemRow = await db
      .prepare("SELECT status, failure_reason, payout_rail FROM payout_items WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ status: string; failure_reason: string | null; payout_rail: string | null }>();
    // A store-credit redemption whose outcome is unknown may have left a live coupon / gift card in
    // the store. Unlocking it returns the balance, so the partner could spend it twice: the brand
    // must delete the coupon / gift card in the store first and then confirm. Every store-credit item
    // still `locked` counts (the needs-review marker may not have been written), unless the store
    // definitely refused it.
    const storeCreditLockedUnresolved =
      itemRow?.payout_rail === "store_credit" && itemRow.status === "locked" && !isDefiniteStoreCreditRejection(itemRow.failure_reason);
    if (
      itemRow &&
      itemRow.status !== "settled" &&
      itemRow.status !== "failed_unlocked" &&
      (storeCreditLockedUnresolved || (itemRow.failure_reason ?? "").startsWith("store_credit_needs_review")) &&
      body.confirmDeleted !== true
    ) {
      return c.json(
        {
          error: {
            code: "store_credit_confirmation_required",
            message:
              "A coupon or gift card for this payout may already exist in the store. Delete it in your store first, then send confirmDeleted: true to return the balance to the partner.",
          },
        },
        409,
      );
    }
    if ((itemRow?.status === "sent" || itemRow?.status === "settled") && body.confirmNotPaid !== true) {
      return c.json(
        {
          error: {
            code: "confirmation_required",
            message:
              itemRow.status === "settled"
                ? "This payout is marked as paid. Check with the provider that the money came back, then send confirmNotPaid: true to return it to the partner's balance."
                : "This payout was sent and may still arrive. Check with the provider, then send confirmNotPaid: true to unlock it.",
          },
        },
        409,
      );
    }
    const res = await service.reverseSettledPayoutItemOnBounce(db, ctx, c.req.param("id"), body.failureReason);
    return c.json({ data: { unlocked: res.reversed, ...res } });
  });

  app.get("/v1/programs/:id/payout-requests", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const listLimit = Math.min(500, Math.max(1, Number(c.req.query("limit")) || 100));
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== c.req.param("id")) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This API key can only read its own program's payout requests." } }, 403);
    }
    // Keyset cursor over (requested_at, id), newest first: pass the previous page's `nextCursor`.
    const rawCursor = c.req.query("cursor");
    const after = rawCursor ? decodeCursor(rawCursor) : null;
    if (rawCursor && !after) {
      return c.json(validationErrorBody([{ field: "cursor", message: "cursor is invalid or expired; restart from the first page" }]), 400);
    }
    const affiliateId = c.req.query("affiliateId") || null;
    const rows = (
      await db
        .prepare(
          `SELECT pr.*, a.display_name, a.email, a.referral_handle,
                  -- A failed request the partner has since replaced with a newer one: approving it
                  -- again would pay twice, so it is no longer actionable.
                  CASE WHEN pr.status = 'failed_unlocked' AND EXISTS (
                    SELECT 1 FROM payout_requests n
                    WHERE +n.org_id = pr.org_id AND n.program_id = pr.program_id AND n.affiliate_id = pr.affiliate_id
                      AND n.requested_at > pr.requested_at
                  ) THEN 1 ELSE 0 END AS superseded,
                  -- Kept for review after a Slack approval couldn't confirm its ledger lock: resolve
                  -- it with POST /v1/payout-requests/:id/resolve (or decline it).
                  -- Only the review_state column (set by the Slack flow) counts, never the note.
                  CASE WHEN pr.status = 'locked_in_batch' AND pr.review_state = 'needs_review' THEN 1 ELSE 0 END AS needs_review
           FROM payout_requests pr
           JOIN affiliates a ON a.id = pr.affiliate_id
           WHERE ${affiliateId ? "+pr.org_id = ? AND pr.affiliate_id = ?" : "pr.org_id = ?"} AND pr.program_id = ? AND COALESCE(a.env_mode, 'live') = ?${after ? " AND (pr.requested_at < ? OR (pr.requested_at = ? AND pr.id < ?))" : ""}
           ORDER BY pr.requested_at DESC, pr.id DESC LIMIT ?`,
        )
        .bind(ctx.orgId, ...(affiliateId ? [affiliateId] : []), c.req.param("id"), ctx.envMode, ...(after ? [after.createdAt, after.createdAt, after.id] : []), listLimit + 1)
        .all<{ requested_at: number; id: string }>()
    ).results;
    const page = rows
      .slice(0, listLimit)
      .map((r) => maskPayoutRequestRow(r as typeof r & { destination_summary?: unknown; payout_rail?: unknown }));
    const hasMore = rows.length > listLimit;
    const last = page[page.length - 1];
    return c.json({ data: page, hasMore, nextCursor: hasMore && last ? encodeCursor(Number(last.requested_at), String(last.id)) : null });
  });

  type ReviewableWithdrawal = {
    id: string;
    program_id: string;
    affiliate_id: string;
    status: string;
    note: string | null;
    review_state: string | null;
    batch_id: string | null;
    payout_item_id: string | null;
    requested_at: number | null;
    requested_amount_minor: number;
    tax_verified_snapshot: number;
    currency: string;
    email: string;
    display_name: string;
    program_name: string;
    preferred_locale: string | null;
    affiliate_env_mode: string | null;
  };
  const loadReviewableWithdrawal = (db: D1Database, orgId: string, reqId: string) =>
    db
      .prepare(
        `SELECT pr.*, a.email, a.display_name, a.preferred_locale, a.env_mode AS affiliate_env_mode, p.name as program_name
         FROM payout_requests pr
         JOIN affiliates a ON a.id = pr.affiliate_id
         JOIN programs p ON p.id = pr.program_id
         WHERE pr.id = ? AND pr.org_id = ?`,
      )
      .bind(reqId, orgId)
      .first<ReviewableWithdrawal>();
  /**
   * A withdrawal whose Slack approval could not confirm its ledger lock: kept `locked_in_batch` with
   * `review_state = 'needs_review'` (and possibly a lock still held) until the brand resolves it here.
   * Only that column counts: the note is partner-writable and never decides this.
   */
  const isNeedsReviewWithdrawal = (r: { status: string; review_state?: string | null }) =>
    r.status === "locked_in_batch" && r.review_state === "needs_review";
  /**
   * Releases every lock a Slack approval of this request may still hold. Each generation's lock key
   * (`slack_prq_lock:<id>`, then `:r1` ...) is looked up in the ledger; one that is held and not yet
   * closed — no release under its own unlock key, no payout item of its own that was released — is
   * released under that key (deterministic, so a retry is a duplicate, never a second release). A
   * generation whose own payout is live or paid refuses the resolution.
   */
  const releaseNeedsReviewWithdrawalLocks = async (
    db: D1Database,
    service: OpenFiliateService,
    orgId: string,
    pr: ReviewableWithdrawal,
  ): Promise<{ ok: true; released: number } | { ok: false; status: 409 | 503; code: string; message: string }> => {
    const envMode = pr.affiliate_env_mode === "test" ? "test" : "live";
    const ledger = service.getLedgerDO(orgId, pr.program_id, envMode);
    const gens = Array.from({ length: 20 }, (_, g) => g);
    const lockKey = (g: number) => (g === 0 ? `slack_prq_lock:${pr.id}` : `slack_prq_lock:${pr.id}:r${g}`);
    const unlockKey = (g: number) => lockKey(g).replace("slack_prq_lock:", "slack_prq_unlock:");
    const itemId = (g: number) => `pit_slk_${pr.id}_r${g}`;
    // The request must not be tied to a payout that is live or paid, or to one a Slack approval of it
    // didn't make: resolving would detach that payout and let the request be paid a second time.
    const slackPrefix = `pit_slk_${pr.id}_r`;
    try {
      const linked = (
        await db
          .prepare(
            `SELECT id, status FROM payout_items
             WHERE +org_id = ? AND (id = ? OR (id >= ? AND id < ?) OR (batch_id = ? AND affiliate_id = ?))`,
          )
          .bind(orgId, pr.payout_item_id ?? "", slackPrefix, `${slackPrefix.slice(0, -1)}s`, pr.batch_id ?? "", pr.affiliate_id)
          .all<{ id: string; status: string }>()
      ).results;
      const foreign = pr.payout_item_id && !pr.payout_item_id.startsWith(slackPrefix) ? linked.find((r) => r.id === pr.payout_item_id) : undefined;
      if (foreign) {
        return {
          ok: false,
          status: 409,
          code: "withdrawal_payout_not_from_slack",
          message: `This withdrawal is linked to payout ${foreign.id}, which a Slack approval didn't make. Check it in Payout history; it can't be resolved here.`,
        };
      }
      const live = linked.find((r) => r.status === "locked" || r.status === "sent" || r.status === "settled");
      if (live) {
        return {
          ok: false,
          status: 409,
          code: "withdrawal_payout_in_progress",
          message: `A payout of this withdrawal (${live.id}) is still in progress or was paid. Check it in Payout history before resolving this request.`,
        };
      }
    } catch {
      return { ok: false, status: 503, code: "ledger_unavailable", message: "The payouts of this withdrawal could not be checked right now. Nothing was changed; try again in a moment." };
    }
    let journal: Set<string>;
    let items: Map<string, string>;
    try {
      const found = await ledger.findTransactionsByIdempotencyKeys([...gens.map(lockKey), ...gens.map(unlockKey)]);
      journal = new Set(found.map((t) => t.idempotencyKey));
      const rows = (
        await db
          .prepare(`SELECT id, status FROM payout_items WHERE org_id = ? AND id IN (${gens.map(() => "?").join(", ")})`)
          .bind(orgId, ...gens.map(itemId))
          .all<{ id: string; status: string }>()
      ).results;
      items = new Map(rows.map((r) => [r.id, r.status]));
    } catch {
      return { ok: false, status: 503, code: "ledger_unavailable", message: "The ledger could not be checked right now. Nothing was changed; try again in a moment." };
    }
    // Payouts made before lock keys were recorded on their items (random item ids): a released one
    // means the earlier keys were closed already (same rule as the Slack approval).
    let legacyReleased: boolean | null = null;
    let released = 0;
    for (const g of gens) {
      if (!journal.has(lockKey(g)) || journal.has(unlockKey(g))) continue;
      const own = items.get(itemId(g));
      if (own === "failed_unlocked" || own === "held_missing_tax") continue;
      if (own) {
        return {
          ok: false,
          status: 409,
          code: "withdrawal_payout_in_progress",
          message: `A payout of this withdrawal (${itemId(g)}) is still in progress or was paid. Check it in Payout history before resolving this request.`,
        };
      }
      if (legacyReleased === null) {
        legacyReleased = Boolean(
          await db
            .prepare(
              `SELECT 1 AS hit FROM payout_items pi
               JOIN payout_batches pb ON pb.id = pi.batch_id AND pb.org_id = pi.org_id
               WHERE pi.org_id = ? AND pb.program_id = ? AND pb.created_by_user_id = 'slack_bot' AND COALESCE(pb.env_mode, 'live') = ?
                 AND pi.affiliate_id = ? AND pi.status = 'failed_unlocked' AND pi.id NOT LIKE 'pit_slk_%'
                 -- This request's own payout, or one made since it was requested (same bound as the
                 -- Slack approval): an older withdrawal's released payout never counts.
                 AND (pi.id = ? OR (pi.amount_minor = ? AND pi.currency = ? AND pi.created_at >= ?))
               LIMIT 1`,
            )
            .bind(orgId, pr.program_id, envMode, pr.affiliate_id, pr.payout_item_id ?? "", pr.requested_amount_minor, pr.currency || "USD", pr.requested_at ?? 0)
            .first()
            .catch(() => null),
        );
      }
      if (legacyReleased) continue;
      try {
        const now = Date.now();
        await ledger.postTransaction(
          orgId,
          pr.program_id,
          {
            txId: createId("jtx", now),
            idempotencyKey: unlockKey(g),
            txType: "payout_unlock",
            currency: pr.currency || "USD",
            referenceType: "payout_request",
            referenceId: pr.id,
            memo: `Released the lock on withdrawal ${pr.id} (resolved after review)`,
            lines: buildPayoutUnlockLines(pr.affiliate_id, pr.requested_amount_minor),
          },
          now,
          envMode,
        );
        released++;
      } catch {
        return { ok: false, status: 503, code: "ledger_release_failed", message: "The locked balance could not be released right now. Nothing else was changed; try again in a moment." };
      }
    }
    if (released > 0) await ledger.flushOutboxToD1().catch(() => {});
    return { ok: true, released };
  };

  app.post("/v1/payout-requests/:id/reject", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const reqId = c.req.param("id");
    const existing = await loadReviewableWithdrawal(db, ctx.orgId, reqId);
    if (!existing) {
      return c.json({ error: { code: "not_found", message: "Withdrawal request not found" } }, 404);
    }
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    const needsReview = isNeedsReviewWithdrawal(existing);
    if (!needsReview && existing.status !== "requested" && existing.status !== "held_missing_tax") {
      return c.json(
        { error: { code: "invalid_status", message: `Cannot reject withdrawal request in '${existing.status}' status` } },
        400,
      );
    }
    const body = (await c.req.json().catch(() => ({}))) as { note?: string };
    const out = await declineWithdrawalRequest(db, service, ctx, existing, new URL(c.req.url).origin, typeof body.note === "string" ? body.note : undefined);
    return c.json(out.body, out.status);
  });

  /** Declines a withdrawal request (a request marked for review first has its held lock released). */
  const declineWithdrawalRequest = async (
    db: D1Database,
    service: OpenFiliateService,
    ctx: Pick<TenantContext, "orgId" | "actorType" | "actorId">,
    existing: ReviewableWithdrawal,
    origin: string,
    rawNote: string | undefined,
  ): Promise<{ status: 200 | 409 | 503; body: Record<string, unknown> }> => {
    const reqId = existing.id;
    const needsReview = isNeedsReviewWithdrawal(existing);
    const note = rawNote?.trim() || "Declined by merchant finance";
    const now = Date.now();
    if (needsReview) {
      // Release whatever lock the failed Slack approval may still hold before closing the request.
      const rel = await releaseNeedsReviewWithdrawalLocks(db, service, ctx.orgId, existing);
      if (!rel.ok) return { status: rel.status, body: { error: { code: rel.code, message: rel.message } } };
      const upd = await db
        .prepare(
          "UPDATE payout_requests SET status = 'rejected', note = ?, processed_at = ?, batch_id = NULL, payout_item_id = NULL, review_state = NULL, review_reason = NULL WHERE id = ? AND org_id = ? AND status = 'locked_in_batch' AND review_state = 'needs_review'",
        )
        .bind(note, now, reqId, ctx.orgId)
        .run();
      if ((upd.meta?.changes ?? 0) === 0) {
        return { status: 409, body: { error: { code: "invalid_status", message: "This withdrawal request was already resolved." } } };
      }
    } else {
      const upd = await db
        .prepare(
          "UPDATE payout_requests SET status = 'rejected', note = ?, processed_at = ? WHERE id = ? AND org_id = ? AND status IN ('requested', 'held_missing_tax')",
        )
        .bind(note, now, reqId, ctx.orgId)
        .run();
      // Approved or canceled meanwhile: nothing was declined, so nobody is told it was.
      if ((upd.meta?.changes ?? 0) === 0) {
        return { status: 409, body: { error: { code: "invalid_status", message: "This withdrawal request was already resolved." } } };
      }
    }
    const brand = await loadPartnerEmailBrand(db, service, {
      orgId: ctx.orgId,
      programId: existing.program_id,
      origin,
      locale: existing.preferred_locale,
    });
    await service.dispatchAndLogEmail(db, {
      orgId: ctx.orgId,
      programId: existing.program_id,
      template: "partner.withdrawal_rejected",
      to: existing.email,
      fromName: partnerSenderName(existing.program_name),
      ...renderWithdrawalDeclinedEmail(brand, { amountMinor: existing.requested_amount_minor, currency: existing.currency, note: rawNote }),
    });
    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "finance",
      "payout_request.rejected",
      "payout_request",
      reqId,
      needsReview ? { note, resolvedNeedsReview: true } : { note },
    );
    return { status: 200, body: { rejected: true, status: "rejected" } };
  };

  // Resolve a withdrawal kept for review after a Slack approval couldn't confirm its ledger lock:
  // release any lock still held (all key generations, each under its own key) and reopen it for a
  // normal approval (`reopen`), or decline it (`decline`, same as reject).
  app.post("/v1/payout-requests/:id/resolve", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const reqId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { action?: unknown; note?: unknown };
    if (body.action !== "reopen" && body.action !== "decline") {
      return c.json({ error: { code: "invalid_action", message: "action must be 'reopen' or 'decline'." } }, 400);
    }
    const existing = await loadReviewableWithdrawal(db, ctx.orgId, reqId);
    if (!existing) {
      return c.json({ error: { code: "not_found", message: "Withdrawal request not found" } }, 404);
    }
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    if (!isNeedsReviewWithdrawal(existing)) {
      return c.json(
        { error: { code: "invalid_status", message: "Only a withdrawal request marked for review can be resolved here." } },
        409,
      );
    }
    if (body.action === "decline") {
      const out = await declineWithdrawalRequest(db, service, ctx, existing, new URL(c.req.url).origin, typeof body.note === "string" ? body.note : undefined);
      return c.json(out.body, out.status);
    }
    const rel = await releaseNeedsReviewWithdrawalLocks(db, service, ctx.orgId, existing);
    if (!rel.ok) return c.json({ error: { code: rel.code, message: rel.message } }, rel.status);
    const upd = await db
      .prepare(
        "UPDATE payout_requests SET status = 'requested', batch_id = NULL, payout_item_id = NULL, processed_at = NULL, review_state = NULL, review_reason = NULL WHERE id = ? AND org_id = ? AND status = 'locked_in_batch' AND review_state = 'needs_review'",
      )
      .bind(reqId, ctx.orgId)
      .run();
    if ((upd.meta?.changes ?? 0) === 0) {
      return c.json({ error: { code: "invalid_status", message: "This withdrawal request was already resolved." } }, 409);
    }
    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "finance",
      "payout_request.review_resolved",
      "payout_request",
      reqId,
      { action: "reopen", releasedLocks: rel.released },
    );
    return c.json({ resolved: true, status: "requested", releasedLocks: rel.released });
  });

  // Merchant Finance Single Withdrawal Request Approval & Disbursement (`POST /v1/payout-requests/:id/approve`)
  app.post("/v1/payout-requests/:id/approve", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const reqId = c.req.param("id");
    const pr = await db
      .prepare(
        `SELECT pr.*, a.email, a.display_name, a.status as affiliate_status, a.env_mode as affiliate_env_mode,
                a.payout_method_type, a.payout_details_encrypted, a.payout_updated_at, a.creator_passport_id,
                p.name as program_name, p.currency as program_currency
         FROM payout_requests pr
         JOIN affiliates a ON a.id = pr.affiliate_id
         JOIN programs p ON p.id = pr.program_id
         WHERE pr.id = ? AND pr.org_id = ?`,
      )
      .bind(reqId, ctx.orgId)
      .first<{
        id: string;
        program_id: string;
        affiliate_id: string;
        status: string;
        requested_amount_minor: number;
        tax_verified_snapshot: number;
        currency: string;
        payout_rail: string;
        email: string;
        display_name: string;
        affiliate_status: string;
        affiliate_env_mode: "live" | "test";
        payout_method_type: string | null;
        payout_details_encrypted: string | null;
        payout_updated_at: number | null;
        creator_passport_id: string | null;
        program_name: string;
        program_currency: string;
      }>();
    if (!pr) {
      return c.json({ error: { code: "not_found", message: "Withdrawal request not found" } }, 404);
    }
    if (ctx.restrictedProgramId && pr.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    if (pr.status !== "requested" && pr.status !== "held_missing_tax" && pr.status !== "failed_unlocked") {
      return c.json(
        { error: { code: "invalid_status", message: `Cannot approve withdrawal request in '${pr.status}' status` } },
        400,
      );
    }
    if (pr.status === "failed_unlocked") {
      const newer = await db
        .prepare("SELECT id FROM payout_requests WHERE org_id = ? AND program_id = ? AND affiliate_id = ? AND requested_at > (SELECT requested_at FROM payout_requests WHERE id = ?) LIMIT 1")
        .bind(ctx.orgId, pr.program_id, pr.affiliate_id, reqId)
        .first<{ id: string }>()
        .catch(nullIfMissingSchema);
      if (newer) {
        return c.json(
          { error: { code: "withdrawal_superseded", message: "The partner has made a newer payout request since this one failed. Approve the newer request instead." } },
          409,
        );
      }
    }
    const approveBody = (await c.req.json().catch(() => ({}))) as { forceOverrideTaxHold?: unknown };
    // "Pay without tax form": only an explicit true from someone allowed to execute payouts (this
    // route already requires payouts:execute). The default — a verified tax form required — is unchanged.
    const forceOverrideTaxHold = approveBody.forceOverrideTaxHold === true;
    // Paused partners (and partners who left) are still paid what they earned; fraud bans stay held.
    if (pr.affiliate_status !== "active" && pr.affiliate_status !== "paused") {
      return c.json(
        { error: { code: "affiliate_not_active", message: `This partner is ${pr.affiliate_status === "banned_fraud" ? "banned for fraud" : pr.affiliate_status}; their balance stays held for review.` } },
        400,
      );
    }

    const affEnv: "live" | "test" = pr.affiliate_env_mode === "test" ? "test" : "live";
    const ledgerDO = service.getLedgerDO(ctx.orgId, pr.program_id, affEnv);
    const bal = await ledgerDO.getAffiliateBalance(pr.affiliate_id, pr.program_currency);
    const amountMinor = Math.min(bal.payableMinor, Math.max(0, pr.requested_amount_minor));
    if (amountMinor <= 0) {
      return c.json({ error: { code: "insufficient_payable_balance", message: "Affiliate has insufficient payable balance" } }, 400);
    }

    const now = Date.now();
    // No 24-hour wait in test mode: only test money moves (see the batch payout route).
    if (pr.payout_updated_at != null && affEnv !== "test") {
      if (now - pr.payout_updated_at < 86_400_000) {
        return c.json(
          {
            error: {
              code: "payout_destination_cooling_period",
              message:
                "Partner payout destination is within the mandatory 24-hour security cooling period after a recent destination update.",
            },
          },
          409,
        );
      }
    }
    // Shared resolver: the same settings the console shows and the batch run uses.
    const approveSettings = await service.resolvePayoutSettings(db, ctx.orgId, pr.program_id, { ctx });
    const effectiveMode: string = approveSettings.executionMode;
    if (effectiveMode === "cloud_auto_payout" || effectiveMode === "self_managed_api") {
      const gate = await ports.quota.check(
        ctx,
        effectiveMode === "cloud_auto_payout" ? "cloud_auto_payout" : "byok_auto_payout",
      );
      if (!gate.allowed) {
        return c.json(
          { error: { code: "plan_upgrade_required", message: gate.reason ?? "Plan upgrade required", upgradeTier: gate.upgradeTier } },
          403,
        );
      }
    }
    const programRequiresTax = approveSettings.requireVerifiedTaxForm;
    const curYearStartMs = taxYearBoundsMs(taxYearOf(now)).startMs;
    const [taxProf, ytdByCurr] = await Promise.all([
      db
        .prepare("SELECT status, country_code, expires_at FROM affiliate_tax_profiles WHERE affiliate_id = ?")
        .bind(pr.affiliate_id)
        .first<{ status: string; country_code: string | null; expires_at: number | null }>()
        .catch(nullIfMissingSchema),
      db
        .prepare(
          "SELECT currency, COALESCE(SUM(amount_minor), 0) as ytd FROM payout_items WHERE org_id = ? AND affiliate_id = ? AND status = 'settled' AND settled_at >= ? GROUP BY currency",
        )
        .bind(ctx.orgId, pr.affiliate_id, curYearStartMs)
        .all<{ currency: string; ytd: number }>(),
    ]);
    let ytdPaidUsdMinor = 0;
    for (const yr of ytdByCurr.results ?? []) {
      try {
        ytdPaidUsdMinor += convertCurrencyMinor(yr.ytd, yr.currency, "USD", resolveFxRateMicros(yr.currency, "USD"));
      } catch {
        ytdPaidUsdMinor += yr.ytd;
      }
    }
    const localTaxCurrentlyValid = Boolean(
      taxProf?.status === "verified" && (taxProf.expires_at == null || taxProf.expires_at >= now),
    );
    const localTaxInvalidated = Boolean(
      taxProf && (taxProf.status === "rejected" || (taxProf.expires_at != null && taxProf.expires_at < now)),
    );
    const passportSnapshotValid = pr.tax_verified_snapshot === 1 && !localTaxInvalidated;
    const isTaxVerified = localTaxCurrentlyValid || passportSnapshotValid;
    const taxOverridden = programRequiresTax && !isTaxVerified && forceOverrideTaxHold;
    const requireTax = programRequiresTax && !taxOverridden;
    if (requireTax && !isTaxVerified) {
      await db
        .prepare("UPDATE payout_requests SET status = 'held_missing_tax', note = ? WHERE id = ? AND org_id = ? AND status IN ('requested', 'held_missing_tax', 'failed_unlocked')")
        .bind("A verified tax form is required before this payout can be sent", reqId, ctx.orgId)
        .run();
      return c.json(
        { error: { code: "tax_form_required", message: "Partner must complete a verified W-9 / W-8BEN tax form before disbursement." } },
        400,
      );
    }

    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const decryptedDest = pr.payout_details_encrypted
      ? await decryptField(pr.payout_details_encrypted, signingSecret, { orgId: ctx.orgId, purpose: "affiliates.payout_details_encrypted" })
      : null;
    const rail = (
      decryptedDest?.startsWith("usdc:")
        ? "crypto_usdc"
        : decryptedDest?.startsWith("ach:")
          ? "ach"
          : decryptedDest?.startsWith("stripe_credit:")
            ? "stripe_customer_credit"
            : (pr.payout_method_type ?? pr.payout_rail ?? "manual")
    ) as "stripe_connect" | "wise" | "paypal" | "crypto_usdc" | "ach" | "wire" | "stripe_customer_credit" | "manual";
    const cleanDest = decryptedDest ? decryptedDest.replace(/^(usdc|ach|stripe_credit):/i, "") : null;

    if (platformCannotPay(ports.payouts, { executionMode: effectiveMode, envMode: affEnv, rail })) {
      return c.json({ error: PLATFORM_CANNOT_PAY_ERROR }, 409);
    }
    if (rail === "stripe_connect") {
      // A Stripe Express account that hasn't finished onboarding can't receive the money yet.
      const stripeReady = await service
        .refreshStripeConnectReadiness(db, ctx.orgId, pr.program_id, pr.affiliate_id, { force: true, nowMs: now })
        .catch(() => null);
      if (stripeReady === false) {
        return c.json(
          {
            error: {
              code: "stripe_onboarding_incomplete",
              message: "This partner hasn't finished setting up their Stripe account, so Stripe can't pay them yet. Ask them to finish Stripe setup in their portal.",
            },
          },
          409,
        );
      }
    }
    const batchId = createId("pbt", now);
    const itemId = createId("pit", now);

    // Atomically claim the withdrawal request BEFORE locking ledger funds to eliminate concurrent double-approve TOCTOU races
    const claimPrq = await db
      .prepare(
        "UPDATE payout_requests SET status = 'locked_in_batch', batch_id = ?, payout_item_id = ? WHERE id = ? AND status IN ('requested', 'held_missing_tax', 'failed_unlocked')",
      )
      .bind(batchId, itemId, reqId)
      .run();
    if ((claimPrq.meta?.changes ?? 0) === 0) {
      return c.json(
        { error: { code: "withdrawal_already_processing", message: "Withdrawal request is already being processed" } },
        409,
      );
    }

    if (taxOverridden) {
      await service.writeAuditLog(
        db,
        ctx.orgId,
        ctx.actorType ?? "merchant_user",
        ctx.actorId ?? "finance",
        "payout_request.tax_hold_overridden",
        "payout_request",
        reqId,
        { affiliateId: pr.affiliate_id, amountMinor, currency: pr.program_currency, previousStatus: pr.status },
      );
    }

    await service.writeAuditLog(
      db,
      ctx.orgId,
      ctx.actorType ?? "merchant_user",
      ctx.actorId ?? "finance",
      "payout_request.approved",
      "payout_request",
      reqId,
      { affiliateId: pr.affiliate_id, payoutItemId: itemId, amountMinor, currency: pr.program_currency, rail },
    );

    let disp: Awaited<ReturnType<typeof ports.payouts.dispatchBatch>>;
    let approveDispatchStarted = false;
    let approveLedgerLocked = false;
    try {
      // The payout item exists BEFORE anything is locked, so every lock below has a record to be
      // found (and released) by. Locking happens inside this try so a failure always releases.
      await db.batch([
        db
          .prepare(
            `INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'processing', 1, ?, ?, ?)`,
          )
          .bind(batchId, ctx.orgId, pr.program_id, affEnv, pr.program_currency, effectiveMode, amountMinor, ctx.actorId ?? "finance", now),
        db
          .prepare(
            `INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, tax_withheld_minor, payout_rail, status, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'locked', ?)`,
          )
          .bind(itemId, ctx.orgId, batchId, pr.affiliate_id, pr.program_currency, amountMinor, rail, now),
      ]);
      await ledgerDO.postTransaction(
        ctx.orgId,
        pr.program_id,
        {
          txId: createId("jtx", now),
          idempotencyKey: `approve_prq_lock:${itemId}`,
          txType: "payout_lock",
          currency: pr.program_currency,
          referenceType: "payout_item",
          referenceId: itemId,
          memo: `Approved withdrawal request ${reqId}`,
          lines: buildPayoutLockLines(pr.affiliate_id, amountMinor),
        },
        now,
        affEnv,
      );
      approveLedgerLocked = true;
      await service.lockCommissionsForPayoutItem(
        db,
        ctx.orgId,
        pr.program_id,
        affEnv,
        pr.affiliate_id,
        itemId,
        amountMinor,
        now,
      );

      approveDispatchStarted = true;
      disp = await ports.payouts.dispatchBatch({
        orgId: ctx.orgId,
        programId: pr.program_id,
        batchId,
        requireVerifiedTaxForm: requireTax,
        envMode: affEnv,
        executionMode: effectiveMode as "cloud_auto_payout" | "self_managed_api" | "manual_export",
        items: [
          {
            payoutItemId: itemId,
            affiliateId: pr.affiliate_id,
            amountMinor,
            currency: pr.program_currency,
            payoutRail: rail,
            recipientEmail: pr.email,
            destinationAccount: cleanDest,
            creatorPassportId: pr.creator_passport_id,
            taxVerified: isTaxVerified || taxOverridden,
            countryCode: taxProf?.country_code ?? null,
            ytdPaidUsdMinor,
          },
        ],
      });
    } catch (err) {
      const failMsg = err instanceof Error ? err.message : "Withdrawal approval dispatch failed";
      if (!approveDispatchStarted) {
        // Nothing was sent: release exactly what this attempt locked and give the request back.
        if (approveLedgerLocked) {
          await ledgerDO
            .postTransaction(
              ctx.orgId,
              pr.program_id,
              {
                txId: createId("jtx", Date.now()),
                idempotencyKey: `approve_prq_rollback:${itemId}`,
                txType: "payout_unlock",
                currency: pr.program_currency,
                referenceType: "payout_item",
                referenceId: itemId,
                memo: failMsg,
                lines: buildPayoutUnlockLines(pr.affiliate_id, amountMinor),
              },
              Date.now(),
              affEnv,
            )
            .catch(() => {});
        }
        await db
          .batch([
            db
              .prepare("UPDATE commissions SET status = 'approved', payout_item_id = NULL WHERE org_id = ? AND payout_item_id = ? AND status = 'locked_in_batch'")
              .bind(ctx.orgId, itemId),
            db.prepare("UPDATE payout_batches SET status = 'failed', completed_at = ? WHERE id = ? AND org_id = ?").bind(Date.now(), batchId, ctx.orgId),
            db.prepare("UPDATE payout_items SET status = 'failed_unlocked', failure_reason = ? WHERE id = ? AND org_id = ? AND status = 'locked'").bind(failMsg, itemId, ctx.orgId),
            db
              .prepare("UPDATE payout_requests SET status = ?, batch_id = NULL, payout_item_id = NULL WHERE id = ? AND org_id = ? AND status = 'locked_in_batch' AND payout_item_id = ?")
              .bind(pr.status, reqId, ctx.orgId, itemId),
          ])
          .catch(() => {});
        await ledgerDO.flushOutboxToD1().catch(() => {});
        return c.json(
          {
            error: {
              code: "withdrawal_approval_failed",
              message: "This payout couldn't be started, so nothing was sent and the request is open again. Try again in a moment.",
            },
          },
          503,
        );
      }
      await db
        .prepare("UPDATE payout_items SET status = 'sent', failure_reason = ? WHERE id = ? AND status = 'locked'")
        .bind(failMsg, itemId)
        .run()
        .catch(() => {});
      await ledgerDO.flushOutboxToD1().catch(() => {});
      throw err;
    }

    const out = disp.results[0];
    const withheldMinor = Math.max(0, Math.min(amountMinor, Math.round(out?.taxWithheldMinor ?? 0)));
    if (withheldMinor > 0) {
      await db.prepare("UPDATE payout_items SET tax_withheld_minor = ? WHERE id = ?").bind(withheldMinor, itemId).run();
    }
    if (out?.status === "settled") {
      await service.settleSinglePayoutItem(
        db,
        { ...ctx, envMode: affEnv },
        itemId,
        out.externalTransferId,
        new URL(c.req.url).origin,
      );
    } else if (out?.status === "sent") {
      await db
        .prepare(
          "UPDATE payout_items SET status = 'sent', tax_withheld_minor = ?, external_transfer_id = ? WHERE id = ? AND org_id = ? AND status IN ('locked', 'sent')",
        )
        .bind(withheldMinor, out.externalTransferId ?? null, itemId, ctx.orgId)
        .run();
      await ledgerDO.flushOutboxToD1();
    } else if (out?.status === "held_missing_tax" || out?.status === "failed_unlocked") {
      await service.failAndUnlockPayoutItem(db, { ...ctx, envMode: affEnv }, itemId, out.failureReason);
      if (out.status === "held_missing_tax") {
        await db.prepare("UPDATE payout_requests SET status = 'held_missing_tax' WHERE id = ?").bind(reqId).run();
      }
    } else {
      await ledgerDO.flushOutboxToD1();
    }
    const batchStatus = await recordSinglePayoutWaiting(db, { orgId: ctx.orgId, batchId, executionMode: effectiveMode, dispatch: disp });

    return c.json({
      approved: true,
      batchId,
      // `draft`: pay it yourself, then mark it as paid. `awaiting_funding`: paid once you pay the invoice for this run.
      batchStatus,
      payoutItemId: itemId,
      // True when the merchant chose "pay without tax form" for a partner without a verified one.
      taxHoldOverridden: taxOverridden,
      data: await db
        .prepare("SELECT * FROM payout_requests WHERE id = ? AND org_id = ?")
        .bind(reqId, ctx.orgId)
        .first<Record<string, unknown>>()
        .then((r) => (r ? maskPayoutRequestRow(r) : r)),
    });
  });

  // Creator Self-Service Withdrawal Cancellation (`POST /portal/api/payout-requests/:id/cancel`)
  app.post("/portal/api/payout-requests/:id/cancel", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const reqId = c.req.param("id");
    const existing = await db
      .prepare("SELECT id, status FROM payout_requests WHERE id = ? AND affiliate_id = ? AND org_id = ?")
      .bind(reqId, claims.sub, claims.orgId)
      .first<{ id: string; status: string }>();
    if (!existing) {
      return c.json({ error: { code: "not_found", message: "Withdrawal request not found" } }, 404);
    }
    if (existing.status !== "requested" && existing.status !== "held_missing_tax") {
      return c.json(
        { error: { code: "cannot_cancel", message: `Withdrawal request in '${existing.status}' status can no longer be canceled.` } },
        409,
      );
    }
    const now = Date.now();
    // Compare-and-swap: an approval racing this cancel must win or lose cleanly, never leave a
    // request marked "canceled" while its payout is being dispatched.
    const cancelRes = await db
      .prepare(
        "UPDATE payout_requests SET status = 'canceled', note = 'Canceled by partner', processed_at = ? WHERE id = ? AND affiliate_id = ? AND status IN ('requested', 'held_missing_tax')",
      )
      .bind(now, reqId, claims.sub)
      .run();
    if ((cancelRes.meta?.changes ?? 1) === 0) {
      return c.json(
        { error: { code: "cannot_cancel", message: "This withdrawal is already being processed and can no longer be canceled." } },
        409,
      );
    }
    await service.writeAuditLog(db, claims.orgId, "affiliate_user", claims.sub, "payout_request.canceled", "payout_request", reqId, {});
    return c.json({ canceled: true, status: "canceled" });
  });

  // Creator Self-Service Withdrawal / Cash-Out Request (`POST /portal/api/payout-requests`)
  app.get("/portal/api/payout-requests", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, {
      allowPausedRead: true,
    });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims } = portalAuth;
    const rows = (
      await db
        .prepare(
          `SELECT id, program_id, currency, requested_amount_minor, payout_rail, destination_summary, tax_verified_snapshot, status,
                  batch_id, payout_item_id, invoice_number, note, requested_at, processed_at
           FROM payout_requests WHERE affiliate_id = ? AND +org_id = ? ORDER BY requested_at DESC LIMIT 30`,
        )
        .bind(claims.sub, claims.orgId)
        .all<Record<string, unknown> & { destination_summary: string | null }>()
    ).results;
    // The destination is shown masked to every session (a full bank or wallet number never leaves the server).
    return c.json({ data: rows.map((r) => ({ ...r, destination_summary: maskPayoutDestination(r.destination_summary) })) });
  });

  app.post("/portal/api/payout-requests", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    const body = (await c.req.json().catch(() => ({}))) as { note?: string; amountMinor?: number };

    const prog = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(claims.programId, claims.orgId)
      .first<ProgramRow>();
    if (!prog) return c.json({ error: { code: "not_found", message: "Program not found" } }, 404);
    // A partner who left keeps (and can withdraw) what they already earned; a paused or pending one can't.
    if (aff.status !== "active" && !(aff.status === "paused" && isPartnerWhoLeftProgram(aff as { left_program_at?: number | null }))) {
      return c.json(
        { error: { code: "affiliate_not_active", message: "Only active approved partners can request payouts." } },
        403,
      );
    }

    // Closed-loop Enterprise Custom Partner Contract guardrail: enforce e-signature on mandatory active agreements before payout
    const pendingMandatoryContract = await db
      .prepare(
        `SELECT pc.id, pc.title, pc.version
         FROM partner_contracts pc
         WHERE pc.org_id = ? AND pc.program_id = ? AND pc.active = 1 AND pc.require_acceptance_before_payout = 1
           AND (
             pc.scope_type = 'program'
             OR (pc.scope_type = 'group' AND pc.scope_target_id = ?)
             OR (pc.scope_type = 'affiliate' AND pc.scope_target_id = ?)
           )
           AND NOT EXISTS (
             SELECT 1 FROM partner_contract_acceptances pca
             WHERE pca.contract_id = pc.id AND pca.contract_version = pc.version AND pca.affiliate_id = ?
           )
         ORDER BY CASE pc.scope_type WHEN 'affiliate' THEN 0 WHEN 'group' THEN 1 ELSE 2 END, pc.version DESC
         LIMIT 1`,
      )
      .bind(claims.orgId, prog.id, aff.group_id ?? "__none__", aff.id, aff.id)
      .first<{ id: string; title: string; version: number }>()
      .catch(nullIfMissingSchema);
    if (pendingMandatoryContract) {
      return c.json(
        {
          error: {
            code: "contract_acceptance_required",
            message: `Please review and accept partner agreement "${pendingMandatoryContract.title}" (v${pendingMandatoryContract.version}) before requesting a withdrawal.`,
            contractId: pendingMandatoryContract.id,
            contractTitle: pendingMandatoryContract.title,
            version: pendingMandatoryContract.version,
          },
        },
        409,
      );
    }

    // Prevent duplicate open withdrawal requests before current one is processed
    const existingOpen = await db
      .prepare("SELECT id FROM payout_requests WHERE affiliate_id = ? AND status IN ('requested', 'locked_in_batch', 'held_missing_tax') LIMIT 1")
      .bind(aff.id)
      .first<{ id: string }>();
    if (existingOpen) {
      const heldOpen = await db
        .prepare("SELECT id FROM payout_requests WHERE id = ? AND status = 'held_missing_tax'")
        .bind(existingOpen.id)
        .first<{ id: string }>()
        .catch(nullIfMissingSchema);
      return c.json(
        {
          error: {
            code: "withdrawal_already_pending",
            message: heldOpen
              ? "Your earlier payout request is waiting for a verified tax form. Submit your tax form (it moves forward once checked), or cancel that request to make a new one."
              : "You already have an active withdrawal request queued for payout.",
          },
        },
        409,
      );
    }

    const affEnv: "live" | "test" = aff.env_mode === "test" ? "test" : "live";
    const ledgerDO = service.getLedgerDO(claims.orgId, prog.id, affEnv);
    const bal = await ledgerDO.getAffiliateBalance(aff.id, prog.currency);
    // Shared resolver: same minimum, schedule and tax rule the console, cron and executor use.
    const claimCtx = await tenantContextForOrg(ports, c.req.raw, ctx, claims.orgId, affEnv);
    const instantSettings = await service.resolvePayoutSettings(db, claims.orgId, prog.id, {
      ctx: claimCtx,
      programMinPayoutMinor: prog.min_payout_minor,
    });
    // Whoever left can always take out the rest: it can't grow to the minimum any more.
    const effectiveMinPayout = isPartnerWhoLeftProgram(aff as { left_program_at?: number | null }) && aff.status === "paused" ? 0 : instantSettings.minPayoutMinor;
    const rawReqAmt = body.amountMinor != null ? Number(body.amountMinor) : null;
    if (rawReqAmt != null && moneyAmountInputError(rawReqAmt, "amountMinor", { positive: true })) {
      return c.json(
        { error: { code: "invalid_amount", message: moneyAmountInputError(rawReqAmt, "amountMinor", { positive: true }), field: "amountMinor" } },
        400,
      );
    }
    const requestedMinor = rawReqAmt ? Math.min(bal.payableMinor, rawReqAmt) : bal.payableMinor;
    if (requestedMinor < effectiveMinPayout || requestedMinor <= 0) {
      return c.json(
        {
          error: {
            code: "below_minimum_threshold",
            message: `Payable balance (${formatMinorCurrency(bal.payableMinor, prog.currency)}) is below program minimum (${formatMinorCurrency(effectiveMinPayout, prog.currency)})`,
          },
        },
        400,
      );
    }

    const taxProf = await db
      .prepare("SELECT status, country_code, expires_at FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(aff.id)
      .first<{ status: string; country_code: string | null; expires_at: number | null }>()
      .catch(nullIfMissingSchema);

    const now = Date.now();
    const curYearStartMs = taxYearBoundsMs(taxYearOf(now)).startMs;
    const ytdByCurr = await db
      .prepare(
        "SELECT currency, COALESCE(SUM(amount_minor), 0) as ytd FROM payout_items WHERE org_id = ? AND affiliate_id = ? AND status = 'settled' AND settled_at >= ? GROUP BY currency",
      )
      .bind(claims.orgId, aff.id, curYearStartMs)
      .all<{ currency: string; ytd: number }>();
    let ytdPaidUsdMinor = 0;
    for (const yr of ytdByCurr.results ?? []) {
      try {
        ytdPaidUsdMinor += convertCurrencyMinor(yr.ytd, yr.currency, "USD", resolveFxRateMicros(yr.currency, "USD"));
      } catch {
        ytdPaidUsdMinor += yr.ytd;
      }
    }

    const decryptedDest = aff.payout_details_encrypted
      ? await decryptField(aff.payout_details_encrypted, signingSecret, { orgId: claims.orgId, purpose: "affiliates.payout_details_encrypted" })
      : null;
    const rail = decryptedDest?.startsWith("usdc:")
      ? "crypto_usdc"
      : decryptedDest?.startsWith("ach:")
        ? "ach"
        : decryptedDest?.startsWith("stripe_credit:")
          ? "stripe_customer_credit"
          : (aff.payout_method_type ?? "stripe_connect");
    const cleanDest = decryptedDest ? decryptedDest.replace(/^(usdc|ach|stripe_credit):/i, "") : null;

    if (platformCannotPay(ports.payouts, { executionMode: instantSettings.executionMode, envMode: affEnv, rail })) {
      return c.json(
        { error: { code: PLATFORM_CANNOT_PAY_ERROR.code, message: "This program can't pay by the payout method you saved. Choose another one, then request your payout again." } },
        409,
      );
    }

    const reqId = createId("prq", now);
    const invoiceNum = `INV-${new Date(now).getUTCFullYear()}-${reqId.slice(-6).toUpperCase()}`;
    const externalTaxVerified = verifyExternalTaxGrant
      ? await verifyExternalTaxGrant(c.req.raw, aff.id, claims.orgId)
      : false;
    const isTaxVerified =
      externalTaxVerified ||
      (taxProf?.status === "verified" && (taxProf.expires_at == null || taxProf.expires_at >= now));
    const requireTax = instantSettings.requireVerifiedTaxForm;
    const initialStatus = requireTax && !isTaxVerified ? "held_missing_tax" : "requested";

    await db
      .prepare(
        `INSERT INTO payout_requests
          (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, destination_summary, tax_verified_snapshot, status, invoice_number, note, requested_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        reqId,
        claims.orgId,
        prog.id,
        aff.id,
        prog.currency,
        requestedMinor,
        rail,
        // Masked summary only: the full destination stays encrypted on the affiliate row
        // (affiliates.payout_details_encrypted, referenced by affiliate_id) and is decrypted
        // only inside the step that sends the money.
        summarizePayoutDestination(rail, decryptedDest ?? aff.email),
        isTaxVerified ? 1 : 0,
        initialStatus,
        invoiceNum,
        body.note ?? null,
        now,
      )
      .run();

    // If merchant configured `instant_on_request` schedule AND tax gate passed (and plan allows auto-payout), lock & execute immediately with rollback protection!
    const effectiveInstantMode = instantSettings.executionMode;
    const instantGate =
      effectiveInstantMode === "cloud_auto_payout" || effectiveInstantMode === "self_managed_api"
        ? await ports.quota.check(
            claimCtx,
            effectiveInstantMode === "cloud_auto_payout" ? "cloud_auto_payout" : "byok_auto_payout",
          )
        : { allowed: true };
    const payoutCoolingActive = Boolean(aff.payout_updated_at != null && now - aff.payout_updated_at < 86_400_000);
    if (
      initialStatus === "requested" &&
      !payoutCoolingActive &&
      instantSettings.scheduleFrequency === "instant_on_request" &&
      instantGate.allowed
    ) {
      const batchId = createId("pbt", now);
      const itemId = createId("pit", now);
      const effectiveMode = effectiveInstantMode;
      let disp: Awaited<ReturnType<typeof ports.payouts.dispatchBatch>> | null = null;
      let instantDispatchStarted = false;
      let instantLedgerLocked = false;
      try {
        // Record the batch/item and claim the request BEFORE locking anything, and lock inside this
        // try: whatever fails before dispatch is released and the request goes back to "requested".
        const instantClaim = await db.batch([
          db
            .prepare(
              "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, 'processing', 1, ?, ?, ?)",
            )
            .bind(batchId, claims.orgId, prog.id, affEnv, prog.currency, effectiveMode, requestedMinor, aff.id, now),
          db
            .prepare(
              "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, tax_withheld_minor, payout_rail, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'locked', ?)",
            )
            .bind(itemId, claims.orgId, batchId, aff.id, prog.currency, requestedMinor, rail, now),
          db
            .prepare("UPDATE payout_requests SET status = 'locked_in_batch', batch_id = ?, payout_item_id = ? WHERE id = ? AND org_id = ? AND status = 'requested'")
            .bind(batchId, itemId, reqId, claims.orgId),
        ]);
        if (((instantClaim[2] as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 1) === 0) {
          throw new Error("Withdrawal request was changed before the instant payout started");
        }
        await ledgerDO.postTransaction(
          claims.orgId,
          prog.id,
          {
            txId: createId("jtx", now),
            idempotencyKey: `instant_lock:${reqId}`,
            txType: "payout_lock",
            currency: prog.currency,
            referenceType: "payout_item",
            referenceId: itemId,
            memo: `Instant withdrawal lock ${invoiceNum}`,
            lines: buildPayoutLockLines(aff.id, requestedMinor),
          },
          now,
          affEnv,
        );
        instantLedgerLocked = true;
        await service.lockCommissionsForPayoutItem(
          db,
          claims.orgId,
          prog.id,
          affEnv,
          aff.id,
          itemId,
          requestedMinor,
          now,
        );
        instantDispatchStarted = true;
        disp = await ports.payouts.dispatchBatch({
          orgId: claims.orgId,
          programId: prog.id,
          batchId,
          requireVerifiedTaxForm: requireTax,
          envMode: affEnv,
          executionMode: effectiveInstantMode as "cloud_auto_payout" | "self_managed_api" | "manual_export",
          items: [
            {
              payoutItemId: itemId,
              affiliateId: aff.id,
              amountMinor: requestedMinor,
              currency: prog.currency,
              payoutRail: rail,
              recipientEmail: aff.email,
              destinationAccount: cleanDest,
              creatorPassportId: aff.creator_passport_id,
              taxVerified: isTaxVerified,
              countryCode: taxProf?.country_code ?? null,
              ytdPaidUsdMinor,
            },
          ],
        });
      } catch (err) {
        const failMsg = err instanceof Error ? err.message : "Instant dispatch error";
        if (!instantDispatchStarted) {
          if (instantLedgerLocked) {
            await ledgerDO
              .postTransaction(
                claims.orgId,
                prog.id,
                {
                  txId: createId("jtx", Date.now()),
                  idempotencyKey: `instant_rollback:${reqId}`,
                  txType: "payout_unlock",
                  currency: prog.currency,
                  referenceType: "payout_item",
                  referenceId: itemId,
                  memo: "Rollback before instant withdrawal dispatch",
                  lines: buildPayoutUnlockLines(aff.id, requestedMinor),
                },
                Date.now(),
                affEnv,
              )
              .catch(() => {});
          }
          await db
            .batch([
              db
                .prepare("UPDATE commissions SET status = 'approved', payout_item_id = NULL WHERE org_id = ? AND payout_item_id = ? AND status = 'locked_in_batch'")
                .bind(claims.orgId, itemId),
              db.prepare("UPDATE payout_batches SET status = 'failed', completed_at = ? WHERE id = ? AND org_id = ?").bind(Date.now(), batchId, claims.orgId),
              db.prepare("UPDATE payout_items SET status = 'failed_unlocked', failure_reason = ? WHERE id = ? AND org_id = ? AND status = 'locked'").bind(failMsg, itemId, claims.orgId),
              // Nothing was sent: the request simply waits for the next payout run / merchant approval.
              db
                .prepare("UPDATE payout_requests SET status = 'requested', batch_id = NULL, payout_item_id = NULL WHERE id = ? AND org_id = ? AND status = 'locked_in_batch' AND payout_item_id = ?")
                .bind(reqId, claims.orgId, itemId),
            ])
            .catch(() => {});
          await ledgerDO.flushOutboxToD1().catch(() => {});
          console.error(`[instant-withdrawal] ${reqId} not started: ${failMsg}`);
        } else {
          await db
            .prepare("UPDATE payout_items SET status = 'sent', failure_reason = ? WHERE id = ? AND status = 'locked'")
            .bind(failMsg, itemId)
            .run()
            .catch(() => {});
          await ledgerDO.flushOutboxToD1().catch(() => {});
          throw err;
        }
      }
      if (disp) {
      const out = disp.results[0];
      const instantWithheldMinor = Math.max(0, Math.min(requestedMinor, Math.round(out?.taxWithheldMinor ?? 0)));
      if (instantWithheldMinor > 0) {
        await db.prepare("UPDATE payout_items SET tax_withheld_minor = ? WHERE id = ?").bind(instantWithheldMinor, itemId).run();
      }
      if (out?.status === "settled") {
        await service.settleSinglePayoutItem(
          db,
          claimCtx,
          itemId,
          out.externalTransferId,
          new URL(c.req.url).origin,
        );
      } else if (out?.status === "sent") {
        await db
          .prepare(
            "UPDATE payout_items SET status = 'sent', tax_withheld_minor = ?, external_transfer_id = ? WHERE id = ? AND org_id = ? AND status IN ('locked', 'sent')",
          )
          .bind(instantWithheldMinor, out.externalTransferId ?? null, itemId, claims.orgId)
          .run();
        await ledgerDO.flushOutboxToD1();
      } else if (out?.status === "held_missing_tax" || out?.status === "failed_unlocked") {
        await service.failAndUnlockPayoutItem(db, claimCtx, itemId, out.failureReason);
        if (out.status === "held_missing_tax") {
          await db.prepare("UPDATE payout_requests SET status = 'held_missing_tax' WHERE id = ?").bind(reqId).run();
        }
      } else {
        await ledgerDO.flushOutboxToD1();
      }
      await recordSinglePayoutWaiting(db, { orgId: claims.orgId, batchId, executionMode: effectiveInstantMode, dispatch: disp });
      }
    }

    await service.addToActivity(claimCtx.orgId, {
      type: "payout.withdrawal_requested",
      envMode: claimCtx.envMode,
      programId: prog.id,
      summary: `@${aff.referral_handle} asked to be paid ${formatMinorCurrency(requestedMinor, prog.currency)}`,
      payload: { requestId: reqId, affiliateId: aff.id, referralHandle: aff.referral_handle, amountMinor: requestedMinor, currency: prog.currency },
    });
    await service.emitOutboundEvent(db, claimCtx, prog.id, "payout.withdrawal_requested", {
      requestId: reqId,
      invoiceNumber: invoiceNum,
      affiliateId: aff.id,
      amountMinor: requestedMinor,
      currency: prog.currency,
      coolingHold: payoutCoolingActive,
    });

    const createdRow = await db.prepare("SELECT * FROM payout_requests WHERE id = ?").bind(reqId).first<Record<string, unknown>>();
    // The internal review markers are never sent to the partner.
    const createdRequest = createdRow ? (({ review_state: _rs, review_reason: _rr, ...rest }) => rest)(createdRow) : null;
    return c.json(
      {
        data: createdRequest
          ? { ...createdRequest, destination_summary:maskPayoutDestination(typeof createdRequest.destination_summary === "string" ? createdRequest.destination_summary : null) }
          : null,
      },
      201,
    );
  });

  // Cello / Rewardful Parity: Server-Minted Read-Only Customer Advocate Embed Token (`POST /v1/embed/referrals-token` + `GET /portal/api/embed/summary`)
  app.post("/v1/embed/referrals-token", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const body = (await c.req.json()) as {
      programId: string;
      customerEmail: string;
      displayName?: string;
      stripeCustomerId?: string;
    };
    fillProgramFromKey(ctx, body);
    const embedNameProblem = merchantPartnerDisplayNameError(body.displayName);
    if (embedNameProblem) {
      return c.json({ error: { code: "validation_failed", message: embedNameProblem, field: "displayName" } }, 400);
    }
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const prog = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<ProgramRow>();
    if (!prog) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    if (prog.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Partner program is not currently active" } }, 403);
    }
    const rawEmail = (body.customerEmail ?? "").trim();
    const normEmail = normalizeEmail(rawEmail);
    if (!normEmail || !normEmail.includes("@")) {
      return c.json({ error: { code: "invalid_email", message: "Valid customerEmail is required" } }, 400);
    }
    const now = Date.now();
    let aff = await db
      .prepare(
        "SELECT * FROM affiliates WHERE +org_id = ? AND +program_id = ? AND +env_mode = ? AND normalized_email = ? LIMIT 1",
      )
      .bind(ctx.orgId, prog.id, ctx.envMode, normEmail)
      .first<AffiliateRow>();
    if (!aff) {
      const affId = createId("aff", now);
      const baseHandle =
        (body.displayName ?? rawEmail.split("@")[0] ?? "friend").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12) || "friend";
      const handle = `${baseHandle}${affId.slice(-4).toLowerCase()}`;
      const encryptedStripeCust = body.stripeCustomerId
        ? await encryptField(body.stripeCustomerId.trim(), secretRes.secret, { orgId: ctx.orgId, purpose: "affiliates.payout_details_encrypted" })
        : null;
      await db
        .prepare(
          `INSERT INTO affiliates
            (id, org_id, program_id, env_mode, referral_handle, email, normalized_email, display_name, payout_method_type, payout_details_encrypted, status, created_at, approved_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .bind(
          affId,
          ctx.orgId,
          prog.id,
          ctx.envMode,
          handle,
          rawEmail,
          normEmail,
          body.displayName?.trim() || rawEmail.split("@")[0]!,
          body.stripeCustomerId ? "stripe_customer_credit" : "manual",
          encryptedStripeCust,
          now,
          now,
        )
        .run();
      await insertDefaultReferralLink(db, {
        orgId: ctx.orgId,
        programId: prog.id,
        affiliateId: affId,
        slugBase: handle,
        destinationUrl: prog.primary_landing_url,
        now,
      });
      const autoCode = (prog.auto_coupon_template || "{HANDLE}20").replace(/\{HANDLE\}/gi, handle.toUpperCase()).slice(0, 24);
      await service.createAndSyncCoupon(db, ctx, { programId: prog.id, affiliateId: affId, code: autoCode, generated: true }).catch(() => {});
      aff = (await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(affId).first<AffiliateRow>())!;
    }
    const expiresAt = now + 3_600_000;
    const embedToken = await signPayloadToken(
      {
        sub: aff.id,
        orgId: ctx.orgId,
        programId: prog.id,
        envMode: ctx.envMode,
        iat: now,
        scope: "advocate_embed",
        exp: expiresAt,
      },
      secretRes.secret,
    );
    return c.json({ embedToken, affiliateId: aff.id, referralHandle: aff.referral_handle, expiresAt }, 201);
  });

  app.get("/portal/api/embed/summary", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const rawTok = (c.req.header("Authorization")?.replace(/^Bearer\s+/i, "") ?? c.req.query("token") ?? "").trim();
    const claims = await verifyPayloadToken<{
      sub: string;
      orgId: string;
      programId: string;
      envMode?: "live" | "test";
      iat?: number;
      scope: string;
    }>(rawTok, secretRes.secret, { expectedScope: "advocate_embed" });
    if (!claims) {
      return c.json({ error: { code: "invalid_embed_token", message: "Invalid or expired embed token" } }, 401);
    }
    const nowEmbed = Date.now();
    const [aff, prog, link, cpn, convCnt] = await Promise.all([
      db.prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?").bind(claims.sub, claims.orgId).first<AffiliateRow>(),
      db.prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?").bind(claims.programId, claims.orgId).first<ProgramRow>(),
      db.prepare(`SELECT short_slug FROM referral_links WHERE affiliate_id = ? AND ${SHORT_LINK_ON_SQL} LIMIT 1`).bind(claims.sub).first<{ short_slug: string }>(),
      db
        .prepare(
          "SELECT code, buyer_discount_label FROM coupons WHERE affiliate_id = ? AND status = 'active' AND COALESCE(is_safelink, 0) = 0 AND (expires_at IS NULL OR expires_at >= ?) LIMIT 1",
        )
        .bind(claims.sub, nowEmbed)
        .first<{ code: string; buyer_discount_label: string | null }>(),
      db.prepare("SELECT COUNT(*) as cnt FROM conversions WHERE affiliate_id = ? AND status NOT IN ('rejected', 'voided', 'clawed_back')").bind(claims.sub).first<{ cnt: number }>(),
    ]);
    if (!aff || !prog || aff.status !== "active") {
      return c.json({ error: { code: "not_found", message: "Advocate profile inactive" } }, 404);
    }
    if (prog.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Partner program is not currently active" } }, 403);
    }
    if (portalSessionRevoked(claims.iat, aff)) {
      return c.json({ error: { code: "session_revoked", message: "Embed token expired after password update" } }, 401);
    }
    const envMode = claims.envMode ?? (aff.env_mode === "test" ? "test" : "live");
    const bal = await service.getLedgerDO(claims.orgId, prog.id, envMode).getAffiliateBalance(aff.id, prog.currency);
    const origin = new URL(c.req.url).origin;
    const ownShortUrl = link ? `${origin}/r/${link.short_slug}` : null;
    const referralUrl =
      partnerShareUrl({ landingUrl: prog.primary_landing_url, handle: aff.referral_handle, shortUrl: ownShortUrl }) ?? prog.primary_landing_url;
    return c.json({
      program: { id: prog.id, name: prog.name, currency: prog.currency },
      advocate: { id: aff.id, displayName: aff.display_name, referralHandle: aff.referral_handle },
      referralUrl,
      // Never `/r/<handle>` without a short link of that name: in another program it may belong to someone else.
      shortUrl: ownShortUrl ?? referralUrl,
      couponCode: cpn?.code ?? null,
      discountLabel: cpn?.buyer_discount_label ?? null,
      stats: {
        referrals: convCnt?.cnt ?? 0,
        pendingMinor: bal.pendingMinor,
        payableMinor: bal.payableMinor,
        lockedMinor: bal.lockedMinor,
        lifetimePaidMinor: bal.lifetimePaidMinor,
        totalEarnedMinor: bal.pendingMinor + bal.payableMinor + bal.lockedMinor + bal.lifetimePaidMinor,
        currency: prog.currency,
      },
    });
  });

  // =========================================================================
  // 14. ENTERPRISE CUSTOM PARTNER CONTRACTS & VERSIONED E-SIGNATURE LEDGER
  // =========================================================================
  app.get("/v1/programs/:id/contracts", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const rows = (
      await db
        .prepare(
          `SELECT pc.*,
                  COALESCE((SELECT COUNT(*) FROM partner_contract_acceptances pca WHERE pca.contract_id = pc.id AND pca.contract_version = pc.version), 0) as accepted_count
           FROM partner_contracts pc
           WHERE pc.org_id = ? AND pc.program_id = ?
           ORDER BY pc.active DESC, pc.updated_at DESC`,
        )
        .bind(ctx.orgId, programId)
        .all()
    ).results;
    return c.json({ data: rows });
  });

  app.post("/v1/programs/:id/contracts", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const gate = await ports.quota.check(ctx, "custom_partner_contracts");
    if (!gate.allowed) {
      return c.json(
        {
          error: {
            code: "plan_upgrade_required",
            message: gate.reason ?? "Custom partner contracts need the Scale plan or higher.",
            upgradeTier: gate.upgradeTier ?? "enterprise",
          },
        },
        403,
      );
    }
    const programId = c.req.param("id");
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);

    const body = (await c.req.json().catch(() => ({}))) as {
      scopeType?: "program" | "group" | "affiliate";
      scopeTargetId?: string | null;
      title?: string;
      summaryNote?: string;
      bodyMarkdown?: string;
      requireAcceptanceBeforePayout?: boolean;
      contractId?: string;
    };
    const scopeType: "program" | "group" | "affiliate" =
      body.scopeType === "group" || body.scopeType === "affiliate" ? body.scopeType : "program";
    const scopeTargetId = scopeType === "program" ? null : (body.scopeTargetId?.trim() || null);
    const title = (body.title ?? "").trim().slice(0, 180);
    const bodyMarkdown = (body.bodyMarkdown ?? "").trim().slice(0, 50_000);
    if (!title || !bodyMarkdown) {
      return c.json({ error: { code: "invalid_contract", message: "Contract title and bodyMarkdown are required." } }, 400);
    }
    if (scopeType === "group") {
      if (!scopeTargetId) return c.json({ error: { code: "missing_group_id", message: "scopeTargetId (groupId) is required for group contracts" } }, 400);
      const grp = await db
        .prepare("SELECT id FROM affiliate_groups WHERE id = ? AND org_id = ? AND program_id = ?")
        .bind(scopeTargetId, ctx.orgId, programId)
        .first<{ id: string }>();
      if (!grp) return c.json({ error: { code: "group_not_found", message: "Target partner group not found in program" } }, 404);
    } else if (scopeType === "affiliate") {
      if (!scopeTargetId) return c.json({ error: { code: "missing_affiliate_id", message: "scopeTargetId (affiliateId) is required for partner contracts" } }, 400);
      const aff = await db
        .prepare("SELECT id FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ?")
        .bind(scopeTargetId, ctx.orgId, programId)
        .first<{ id: string }>();
      if (!aff) return c.json({ error: { code: "affiliate_not_found", message: "Target partner not found in program" } }, 404);
    }

    const now = Date.now();
    const contentSha = await sha256Hex(`${title}\n---\n${bodyMarkdown}`);
    const requireBeforePayout = body.requireAcceptanceBeforePayout === false ? 0 : 1;

    const matchedContract = body.contractId
      ? await db
          .prepare("SELECT id, version, content_sha256_hex, require_acceptance_before_payout FROM partner_contracts WHERE id = ? AND org_id = ? AND program_id = ?")
          .bind(body.contractId, ctx.orgId, programId)
          .first<{ id: string; version: number; content_sha256_hex: string; require_acceptance_before_payout: number }>()
      : await db
          .prepare(
            `SELECT id, version, content_sha256_hex, require_acceptance_before_payout
             FROM partner_contracts
             WHERE org_id = ? AND program_id = ? AND scope_type = ? AND COALESCE(scope_target_id, '') = ? AND LOWER(title) = LOWER(?) AND active = 1
             ORDER BY version DESC
             LIMIT 1`,
          )
          .bind(ctx.orgId, programId, scopeType, scopeTargetId ?? "", title)
          .first<{ id: string; version: number; content_sha256_hex: string; require_acceptance_before_payout: number }>();

    if (body.contractId && !matchedContract) {
      return c.json({ error: { code: "contract_not_found", message: "Contract not found" } }, 404);
    }

    if (matchedContract) {
      if (
        !body.contractId &&
        matchedContract.content_sha256_hex === contentSha &&
        matchedContract.require_acceptance_before_payout === requireBeforePayout
      ) {
        return c.json({
          data: await db.prepare("SELECT * FROM partner_contracts WHERE id = ?").bind(matchedContract.id).first(),
          idempotent: true,
        });
      }
      const nextVersion =
        matchedContract.content_sha256_hex === contentSha ? matchedContract.version : matchedContract.version + 1;
      await db
        .prepare(
          `UPDATE partner_contracts
           SET title = ?, version = ?, summary_note = ?, body_markdown = ?, content_sha256_hex = ?, require_acceptance_before_payout = ?, active = 1, updated_at = ?
           WHERE id = ? AND org_id = ?`,
        )
        .bind(
          title,
          nextVersion,
          (body.summaryNote ?? "").trim().slice(0, 500),
          bodyMarkdown,
          contentSha,
          requireBeforePayout,
          now,
          matchedContract.id,
          ctx.orgId,
        )
        .run();
      await service.writeAuditLog(
        db,
        ctx.orgId,
        ctx.actorType ?? "merchant_user",
        ctx.actorId ?? "console",
        "contract.version_published",
        "partner_contract",
        matchedContract.id,
        {
          title,
          version: nextVersion,
          scopeType,
          scopeTargetId,
        },
      );
      return c.json({ data: await db.prepare("SELECT * FROM partner_contracts WHERE id = ?").bind(matchedContract.id).first() });
    }

    const id = createId("ctr", now);
    await db
      .prepare(
        `INSERT INTO partner_contracts
          (id, org_id, program_id, scope_type, scope_target_id, title, version, summary_note, body_markdown, content_sha256_hex, require_acceptance_before_payout, active, created_by_actor, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        programId,
        scopeType,
        scopeTargetId,
        title,
        (body.summaryNote ?? "").trim().slice(0, 500),
        bodyMarkdown,
        contentSha,
        requireBeforePayout,
        ctx.actorId ?? "console",
        now,
        now,
      )
      .run();
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "contract.created", "partner_contract", id, {
      title,
      scopeType,
      scopeTargetId,
      contentSha256: contentSha,
    });
    return c.json({ data: await db.prepare("SELECT * FROM partner_contracts WHERE id = ?").bind(id).first() }, 201);
  });

  app.delete("/v1/programs/:id/contracts/:contractId", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id");
    const contractId = c.req.param("contractId");
    const res = await db
      .prepare("UPDATE partner_contracts SET active = 0, updated_at = ? WHERE id = ? AND program_id = ? AND org_id = ?")
      .bind(Date.now(), contractId, programId, ctx.orgId)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return c.json({ error: { code: "contract_not_found", message: "Contract not found" } }, 404);
    }
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "contract.archived", "partner_contract", contractId);
    return c.json({ archived: true, contractId });
  });

  app.get("/portal/api/contracts", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    const rows = (
      await db
        .prepare(
          `SELECT pc.id, pc.program_id, pc.scope_type, pc.title, pc.version, pc.summary_note, pc.body_markdown,
                  pc.content_sha256_hex, pc.require_acceptance_before_payout, pc.updated_at,
                  pca.accepted_at, pca.signer_full_name
           FROM partner_contracts pc
           LEFT JOIN partner_contract_acceptances pca
             ON pca.contract_id = pc.id AND pca.contract_version = pc.version AND pca.affiliate_id = ?
           WHERE pc.org_id = ? AND pc.program_id = ? AND pc.active = 1
             AND (
               pc.scope_type = 'program'
               OR (pc.scope_type = 'group' AND pc.scope_target_id = ?)
               OR (pc.scope_type = 'affiliate' AND pc.scope_target_id = ?)
             )
           ORDER BY CASE pc.scope_type WHEN 'affiliate' THEN 0 WHEN 'group' THEN 1 ELSE 2 END, pc.updated_at DESC`,
        )
        .bind(aff.id, claims.orgId, claims.programId, aff.group_id ?? "__none__", aff.id)
        .all()
    ).results;
    return c.json({ data: rows });
  });

  app.post("/portal/api/contracts/:contractId/accept", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    const { claims, affiliate: aff } = portalAuth;
    const contractId = c.req.param("contractId");
    const contract = await db
      .prepare(
        `SELECT * FROM partner_contracts
         WHERE id = ? AND org_id = ? AND program_id = ? AND active = 1
           AND (
             scope_type = 'program'
             OR (scope_type = 'group' AND scope_target_id = ?)
             OR (scope_type = 'affiliate' AND scope_target_id = ?)
           )
         LIMIT 1`,
      )
      .bind(contractId, claims.orgId, claims.programId, aff.group_id ?? "__none__", aff.id)
      .first<{
        id: string;
        version: number;
        title: string;
        content_sha256_hex: string;
      }>();
    if (!contract) {
      return c.json({ error: { code: "contract_not_found", message: "Active partner contract not found" } }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as { signerFullName?: string };
    // An electronic signature must be typed by the signer; never fall back to a stored name.
    const signerFullName = (body.signerFullName ?? "").trim().slice(0, 160);
    if (signerFullName.length < 2) {
      return c.json({ error: { code: "signer_name_required", message: "Full legal signer name is required to accept agreement" } }, 400);
    }
    const now = Date.now();
    const rawIp = c.req.header("CF-Connecting-IP") || c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() || "0.0.0.0";
    const ipHash = await sha256Hex(`contract_sign_ip:${claims.orgId}:${rawIp}`);
    const ua = (c.req.header("User-Agent") || "").slice(0, 255);
    const accId = createId("csg", now);
    await db
      .prepare(
        `INSERT INTO partner_contract_acceptances
          (id, org_id, program_id, contract_id, contract_version, affiliate_id, signer_full_name, signer_email, signer_ip_hash, user_agent, content_sha256_hex, accepted_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(contract_id, contract_version, affiliate_id) DO UPDATE SET
           signer_full_name = excluded.signer_full_name,
           accepted_at = excluded.accepted_at`,
      )
      .bind(
        accId,
        claims.orgId,
        claims.programId,
        contract.id,
        contract.version,
        aff.id,
        signerFullName,
        aff.email,
        ipHash,
        ua,
        contract.content_sha256_hex,
        now,
      )
      .run();
    await service.writeAuditLog(db, claims.orgId, "affiliate_user", aff.id, "contract.accepted", "partner_contract", contract.id, {
      version: contract.version,
      signerFullName,
      contentSha256: contract.content_sha256_hex,
    });
    return c.json({
      accepted: true,
      contractId: contract.id,
      version: contract.version,
      contentSha256Hex: contract.content_sha256_hex,
      acceptedAt: now,
    });
  });
}
