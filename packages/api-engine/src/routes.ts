import { MAX_PARTNERS_PER_RUN } from "./payout-readiness.js";
import { PLATFORM_CANNOT_PAY_ERROR, platformCannotPay } from "./platform-rails.js";
import { conversionWarnings } from "./conversion-warnings.js";
import { readIdempotencyKey } from "./idempotency-key.js";
import { tenantContextForOrg } from "./tenant-context.js";
import { buildPage, decodeCursor, encodeCursor, keysetClause, orderSearchClause, parseListFilters, parsePageRequest, withCreditMethod, withPartnerNames } from "./pagination.js";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import {
  isEdgeRequest,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  totpAuthUri,
  verifyTotp,

  partnerSenderName,
  partnerDisplayNameError,
  sanitizePartnerDisplayName,
  merchantPartnerDisplayNameError,
  clampPartnerDisplayName,
  commissionTermsOf,
  describeCommissionTerms,
  nextScheduledPayoutAt,
  CURRENCY_EXPONENTS,
  moneyAmountInputError,
  taxYearBoundsMs,
  taxYearOf,
  buildAccrualLines,
  buildAgentSkillsDiscoveryIndex,
  buildClawbackLines,
  buildMcpServerCardJson,
  buildPartnerMcpServerCardJson,
  buildAiCatalogJson,
  MCP_SERVER_CARD_MEDIA_TYPE,
  AI_CATALOG_MEDIA_TYPE,
  buildPayoutLockLines,
  buildPayoutSettleLines,
  buildPayoutUnlockLines,
  buildPendingAdjustmentLines,
  convertCurrencyMinor,
  CORE_LOCALE_CONFIG,
  createApiKey,
  createId,
  configureDataEncryption,
  decryptField,
  decryptStoredField,
  signStandardWebhookHeaders,
  deriveAppleAppAccountToken,
  deriveClientAppleAppAccountToken,
  deriveDeterministicId,
  deriveGoogleObfuscatedAccountId,
  encryptField,
  extractIpSubnet,
  formatLocalizedMoney,
  formatMinorCurrency,
  appStoreOf,
  generateBrandThemeTokens,
  getAgentSkillByName,
  getEnabledLocales,
  hasMlmCycle,
  hasRolePermission,
  hashPassword,
  hmacSha256Hex,
  isLoopbackHostname,
  isSafePublicHttpUrl,
  normalizeCouponCode,
  normalizeEmail,
  normalizeLocale,
  parseCustomI18nOverridesJson,
  renderMagicLinkEmail,
  renderPartnerTeamInviteEmail,
  renderPartnerRejectedEmail,
  buildMagicLinkUrl,
  generateMagicLinkToken,
  hashMagicLinkToken,
  isPlausibleEmail,
  isWellFormedMagicLinkToken,
  MAGIC_LINK_TTL_MS,
  normalizeMagicLinkEmail,
  sanitizeMagicLinkReturnTo,
  renderPartnerStatusChangedEmail,
  renderPayoutBouncedEmail,
  renderTaxFormActionRequiredEmail,
  resolveAttribution,
  resolveFxRateMicros,
  resolveRequestLocale,
  resolveVerifiedSigningSecret,
  selectCommissionRule,
  toCommissionRule,
  sha256Hex,
  signPayloadToken,
  signWebhookHeader,
  timingSafeEqualString,
  verifyPassword,
  verifyPayloadToken,
  type AffiliateSnapshot,
  type AttributionMethod,
  type OpenFiliatePorts,
  type TenantContext,
  brandTermsFor,
  isFreemailDomain,
  parseProtectedSlugTerms,
  partnerSlugPolicyError,
  LIVE_FEED_PERMISSIONS_HEADER,
  isMaskedPayoutDestination,
  describeProgramTemplate,
  PROGRAM_TEMPLATES,
  portalSessionRevoked,
  CHANNEL_RULES_VERSION,
  statedCountryCode,
  visitorNeedsConsent,
  classifyDevice,
  classifyTrafficChannel,
  clickLandingUrl,
  readLinkMarks,
  CONNECTOR_CUSTOMER_ID_ERROR,
  isConnectorCustomerId,
  extractUtmTags,
  nullIfMissingSchema,
  isDatabaseBusyError,
  databaseBusyError,
  DATABASE_BUSY_RETRY_SECONDS,
  apiErrorHint,
  defaultLinkMode,
  partnerShareUrl,
  readJsonBodyAsObject,
  parseJsonBodyAsObject,
} from "@openfiliate/core";
import {
  applyDataPlaneSchema,
  exportOrgDataBundle,
  openReadSession,
  resolvePayoutItemLedgerReference,
  type AffiliateRow,
  type CommissionRow,
  type CommissionRuleRow,
  type CouponRow,
  type ProgramRow,
  pickProgram,
  programPickProblem,
  SHARE_SLUG_SQL,
  couponCodeInOtherProgram,
  otherProgramCodeMessage,
  couponRewardPayload,
} from "@openfiliate/db";
import { enrichStripeEventForIngest } from "./stripe-ingest-enrichment.js";
import { askedFirstLink, findRecentDuplicateClick } from "./click-dedupe.js";
import {
  buildCompetitorMigrationPlan,
  fetchGooglePlayProductPurchase,
  fetchGooglePlaySubscriptionV2,
  type GooglePlayPurchaseDetails,
  parseAdaptyWebhook,
  parseAppleAppStoreV2Webhook,
  parseGooglePlayRtdnWebhook,
  parseLemonSqueezyWebhook,
  parsePaddleWebhook,
  parsePolarWebhook,
  parseCustomWebhook,
  parseChargebeeWebhook,
  verifyChargebeeBasicAuth,
  generateChargebeeWebhookPassword,
  CHARGEBEE_BASIC_AUTH_USERNAME,
  chargebeeSiteHost,
  fetchChargebeeEvent,
  parseRevenueCatWebhook,
  parseShopifyWebhook,
  parseStripeWebhook,
  parseWooCommerceWebhook,
  partnerFacingPayoutFailure,
  payoutMethodDisplayName,
  sendAppleConsumptionInformation,
  StripePromoSyncClient,
  verifyAdaptyWebhookAuth,
  verifyAppleSignedPayloadJws,
  verifyLemonSqueezyHmac,
  verifyMobileStoreWebhookAuth,
  verifyPaddleWebhookSignature,
  verifyPolarWebhookSignature,
  verifyRevenueCatAuthHeader,
  verifyShopifyHmac,
  verifyStripeWebhookSignature,
  verifyWooCommerceHmac,
  type BillingProvider,
} from "@openfiliate/integrations";
import { OF_SCRIPT_MINIFIED } from "@openfiliate/tracking-script";
import {
  MCP_DEFAULT_CHALLENGE_SCOPE,
  MCP_SERVER_INFO,
  handleMcpRequest,
  mcpCachePolicy,
  MUTATING_MCP_TOOLS,
  negotiateMcpProtocolVersion,
  resolveMcpRequiredPermissions,
  type McpJsonRpcRequest,
} from "./mcp.js";
import {
  ALL_MCP_PROTOCOL_VERSIONS,
  MODERN_MCP_PROTOCOL_VERSIONS,
  checkModernMcpRequest,
  declaredMcpVersion,
  isModernMcpRequest,
  modernMcpErrorCode,
  modernMcpHttpStatus,
  toModernMcpResponse,
} from "./mcp-protocol.js";
import { validateProgramSettings, validationErrorBody } from "./validation.js";
import { createProgram, type CreateProgramInput } from "./program-create.js";
import { findCustomerByExternalId, isSafeOutboundWebhookUrl, OpenFiliateService, renderPayoutReceiptHelper, type EngineBindings } from "./service.js";
import {
  authenticateMerchantRequest,
  checkAuthRateLimit,
  hasActorPermission,
  readBoundedRequestText,
  readCookieValue,
  requireSigningSecret,
  verifyCookieCsrfOrigin,
  type AuthenticatedActor,
  type ExternalAuthResult,
  isTrustedInternalRequest,
} from "./auth.js";
import { linkNotFound, renderCodePage, storeLinksFor, subIdsOf } from "./code-page.js";
import { appOffersOf, readAppOffers } from "./app-offers.js";
import { assessApplicantRisk, isTestOnlyConnector, registerExtendedRoutes, TEST_KEY_LIVE_CONNECTOR_ERROR, type ApplicantRiskFlag } from "./extended-routes.js";
import { registerWebhookSourceRoutes } from "./webhook-source-routes.js";
import { creditWaitingSales, recordBillingEvent, registerBillingEventRoutes } from "./billing-event-routes.js";
import { eventStreamPermissionsOf, registerEventStreamRoutes } from "./event-stream-routes.js";
import { registerPartnerMessageRoutes } from "./partner-message-routes.js";
import { registerPartnerPostbackRoutes } from "./partner-postback-routes.js";
import { registerContestRoutes } from "./contest-routes.js";
import { registerRetainerRoutes } from "./retainer-routes.js";
import { registerScreeningRoutes } from "./screening-routes.js";
import { registerSearchRoutes } from "./search-routes.js";
import { registerIdentifyRoutes } from "./identify-routes.js";
import { registerLandingPageRoutes } from "./landing-page-routes.js";
import { registerTrademarkRoutes } from "./trademark-routes.js";
import { registerTax1099FilingRoutes } from "./tax-1099-filing-routes.js";
import { registerPlatformImportRoutes } from "./platform-import-routes.js";
import {
  announcePendingPartnerApplication,
  partnerSuppliedApplicationAnswers,
  preferredCouponCodeTakenError,
  resolveApplicantLocale,
} from "./partner-application.js";
import { registerPortalLinkStatsRoutes } from "./portal-link-stats-routes.js";
import { partnerMcpTokenProblem, registerPartnerMcpRoutes } from "./partner-mcp.js";
import { linkClicksToCustomer, recordCustomerEvent } from "./journey-store.js";
import { loadPeriodTotals, loadReportPrograms, periodBefore, reportCurrency } from "./analytics-store.js";
import { isReservedPartnerHandle, insertDefaultReferralLink, isShortSlugUnavailable, partnerDefaultSlug, SHORT_LINK_ON_SQL, SHORT_LINKS_OFF, shortLinksOff } from "./short-slugs.js";
import { loadSetupStatus } from "./setup-status.js";
import { fillBodyProgram, fillProgramFromKey, programRefFromInput, resolvePortalProgramRef, resolveProgramRef, withLinkParams, withPortalProgram } from "./program-ref.js";

export interface GatewayDomainRouteContext {
  domainProgramId?: string | null;
  verifiedNotFoundRedirectUrl?: string | null;
}

export interface CreateEngineOptions {
  getBindings: (req: Request) => EngineBindings;
  getPorts: (req: Request) => OpenFiliatePorts;
  /** Optional Better Auth DB resolver (used when Better Auth sessions live in a separate control DB) */
  getAuthDb?: (req: Request) => D1Database;
  autoInitSchema?: boolean;
  /** Optional hook allowing host platform to inject custom-domain branding lookup */
  resolvePortalDomain?: (hostname: string) => Promise<{ orgId: string; programId?: string | null } | null>;
  /** Optional host RBAC/API-key verifier */
  externalAuthVerifier?: (request: Request, orgId: string) => Promise<ExternalAuthResult>;
  /** Optional predicate identifying shared/unscoped default org IDs */
  isDefaultSharedOrg?: (orgId: string) => boolean;
  /**
   * True when the workspace keeps its programs separate: partners are never told that two of its programs
   * belong together, so nothing they see lists or links them (Cloud: Settings > General).
   */
  programsKeptSeparate?: (orgId: string) => Promise<boolean>;
  /**
   * True when one deployment serves many independent workspaces (Cloud). A request that names no
   * workspace and no program then never lands in a "default" program: only a single-tenant
   * deployment (self-host, default false) picks its newest active program for such a request.
   */
  multiTenant?: boolean;
  /** Optional host gateway routing resolver for custom short-link / portal domains */
  resolveGatewayDomainContext?: (
    request: Request,
  ) => Promise<GatewayDomainRouteContext | null> | GatewayDomainRouteContext | null;
  /** Optional host external tax verification resolver */
  verifyExternalTaxGrant?: (request: Request, affiliateId: string, orgId: string) => Promise<boolean>;
  /** Optional host anti-phishing / short-link destination policy validator */
  validateShortLinkDestination?: (
    url: URL,
    ctx: TenantContext,
    request: Request,
  ) => Promise<{ ok: true } | { ok: false; code: string; message: string }>;
  /**
   * Partner MCP server (`/portal/mcp`). `dispatch` runs its `/portal/api/*` sub-requests through the
   * host's outermost app (so host middleware applies); default: this engine app. Hosts with an OAuth
   * server set `allowTokenMinting: false` (assistants sign in with OAuth instead of a pasted token).
   */
  partnerMcp?: { dispatch?: (request: Request, executionCtx?: ExecutionContext) => Promise<Response>; allowTokenMinting?: boolean };
  /** Optional host anti-abuse validator for partner portal signups */
  validatePartnerSignup?: (input: {
    email: string;
    displayName: string;
    request: Request;
    ctx: TenantContext;
  }) => Promise<{ ok: true } | { ok: false; status?: 400 | 403 | 429; code: string; message: string }>;
  /** Optional host error descriptor when team management is delegated to an external control plane */
  delegatedTeamManagement?: {
    inviteCode?: string;
    inviteMessage?: string;
    setupDisabledCode?: string;
    setupDisabledMessage?: string;
  };
  /**
   * Hosts with an OAuth authorization server: the RFC 9728 protected-resource metadata URL for the
   * REST API on this request's host (or null), named in `WWW-Authenticate` on 401/403 so OAuth
   * clients and agents can discover how to sign in. Self-hosted installs (API keys only) omit it.
   */
  restResourceMetadataUrl?: (requestUrl: URL) => string | null;
  /** Optional publishable key (`of_pk_*`) resolver */
  resolvePublishableKey?: (
    pubKey: string,
  ) => Promise<{ orgId: string; programId: string | null; envMode: "live" | "test" } | null>;
}

const schemaInitialized = new WeakSet<D1Database>();
/**
 * How far a partner (`a`) got: "none" (no visit through their link yet), "clicks" (visits, no sale) or "sales".
 * A sale by promo code needs no visit, so sales are looked at first. Both lookups stop at the first match.
 */
const PARTNER_ACTIVITY_SQL = `CASE
                  WHEN EXISTS (SELECT 1 FROM conversions cv WHERE cv.affiliate_id = a.id AND cv.org_id = a.org_id AND cv.status NOT IN ('rejected', 'voided')) THEN 'sales'
                  WHEN EXISTS (SELECT 1 FROM click_daily_rollups cr WHERE cr.affiliate_id = a.id AND cr.org_id = a.org_id AND cr.clicks_total > 0) THEN 'clicks'
                  ELSE 'none' END AS activity`;

export interface PortalAuthClaims extends Record<string, unknown> {
  sub: string;
  orgId: string;
  programId: string;
  iat?: number;
  exp?: number;
  scope?: string;
  jti?: string;
  oauthScopes?: string[];
  programScoped?: boolean;
  /** Set when a workspace team member opened this partner's portal from the console ("view as"). */
  impersonatedBy?: string;
  /** Set once the partner passed two-factor sign-in in this session. */
  mfa?: boolean;
  /** Set when a person the partner invited (team member) is signed in to the partner's account. */
  teamMemberId?: string;
  /** Set when the brand's server (API key or OAuth app) signed the partner in, not the partner. */
  mintedBy?: string;
  /** Id of a self-hosted AI-assistant token (POST /portal/api/mcp-token); revocable in `partner_mcp_tokens`. */
  mcpToken?: string;
}

/**
 * What a partner's team member may do. Writes: day-to-day work only (links, campaigns, content,
 * deals, promo codes, messages). Reads: everything except security, tax, the postback secret, the
 * team itself, receipts and the data export. New routes are owner-only until added here.
 */
/** Marks (in `application_answers_json`) an advocate the referral widget created for a customer. */
const REFERRAL_WIDGET_SOURCE = "referral_widget";
/** A code a shopper could still use now (binds: now). An expired or used-up code gets no SafeLink copies. */
const USABLE_COUPON_SQL = "(expires_at IS NULL OR expires_at >= ?) AND (max_redemptions IS NULL OR redeemed_count < max_redemptions)";

/**
 * Visitor-supplied tracking text (landing URL, referrer, sub1–sub5) is stored on every click: each
 * value is cut to 2 KB so one page view cannot write megabytes into click rows and reports.
 * Anything that is not a string is dropped.
 */
export const TRACKING_FIELD_MAX_CHARS = 2048;
export function capTrackingField(v: unknown): string | null {
  return typeof v === "string" ? v.slice(0, TRACKING_FIELD_MAX_CHARS) : null;
}
function capTrackingFields<T extends object>(body: T): T {
  const b = body as Record<string, unknown>;
  for (const k of ["landingUrl", "referrer", "sub1", "sub2", "sub3", "sub4", "sub5", "userAgent"]) {
    if (b[k] != null) b[k] = capTrackingField(b[k]);
  }
  return body;
}
const TEAM_MEMBER_WRITE_ALLOW =
  /^\/portal\/api\/(links(\/[^/]+)?|campaigns\/[^/]+\/apply|deliverables(\/[^/]+)?|deals|claim-coupon|messages(\/read)?|logout|locale)$/;
/**
 * Signed identify: when any of the given programs requires it, the customer id must come with
 * HMAC-SHA256(identify secret, customer id) made by the brand's server. Returns the error body, or null.
 */
const affiliateSnapshotOf = (aff: AffiliateRow): AffiliateSnapshot => ({
  id: aff.id,
  status: aff.status,
  groupId: aff.group_id,
  parentAffiliateId: aff.parent_affiliate_id,
  referralHandle: aff.referral_handle,
  normalizedEmail: aff.normalized_email,
  lastPortalIpSubnet: aff.last_portal_ip_subnet,
  pausedAt: aff.paused_at ?? null,
});

const attributionPolicyOf = (program: ProgramRow) => ({
  attributionModel: program.attribution_model,
  couponVsClickPriority: program.coupon_vs_click_priority,
  commissionBasis: program.commission_basis,
  allowHousePromoStacking: program.allow_house_promo_stacking === 1,
  allowReattributionAfterChurnDays: program.allow_reattribution_after_churn_days ?? null,
  postTerminationSunsetDays: program.post_termination_sunset_days ?? 0,
});

/** How many different customers one click may bring with an email attached, when a browser says so. */
const BROWSER_EMAILS_PER_CLICK = 3;

/**
 * Whether the email a browser sent with identify may be stored. Later orders are matched to a customer by
 * email when nothing better is known, so an email anyone can type is a claim on that person's purchases.
 * With signed identify the brand's server has to vouch for it: the signed customer id is that email, or
 * `emailSignature` signs it. Without, one click may attach emails to a few customers only.
 */
export async function browserEmailUsable(
  db: D1Database,
  bindings: { SIGNING_SECRET?: string },
  req: Request,
  orgId: string,
  programId: string,
  input: { email: string; externalId: string; emailSignature: unknown; clickId: string | null },
): Promise<boolean> {
  const email = normalizeEmail(input.email);
  const guard = await db
    .prepare("SELECT require_signed_identify FROM program_guardrails WHERE program_id = ? AND org_id = ?")
    .bind(programId, orgId)
    .first<{ require_signed_identify: number | null }>();
  if (guard?.require_signed_identify === 1) {
    if (normalizeEmail(input.externalId) === email) return true;
    return (
      (await signedIdentifyProblem(db, bindings, req, orgId, [programId], input.email.trim().toLowerCase(), input.emailSignature)) === null
    );
  }
  if (!input.clickId) return true;
  const used = await db
    .prepare("SELECT COUNT(*) AS n FROM customers WHERE click_id = ? AND +org_id = ? AND external_id != ? AND normalized_email_hash IS NOT NULL")
    .bind(input.clickId, orgId, input.externalId)
    .first<{ n: number }>();
  return (used?.n ?? 0) < BROWSER_EMAILS_PER_CLICK;
}

/** The program's in-app offers next to a code's own, as the redeem and validate queries read them. */
interface ProgramOfferColumns {
  program_offering_key: string | null;
  program_apple_offer: string | null;
  program_google_offer: string | null;
}

const offersForCode = (row: CouponRow & ProgramOfferColumns) =>
  appOffersOf(row, { mobile_offering_key: row.program_offering_key, apple_offer_identifier: row.program_apple_offer, google_play_offer_id: row.program_google_offer });

/** Codes that work right now, when there are any: a retired twin in another program doesn't make a code unclear. */
function usableCodeRows<T extends { status: string; affiliate_status: string; program_status: string }>(rows: T[]): T[] {
  const usable = rows.filter((r) => r.status === "active" && r.affiliate_status === "active" && r.program_status === "active");
  return usable.length > 0 ? usable : rows.slice(0, 1);
}

/** The page an SDK call was made from: the landing URL it reports, else the browser's own headers. */
function sdkCallSite(req: Request, landingUrl?: unknown): string | null {
  if (typeof landingUrl === "string" && /^https?:\/\//i.test(landingUrl)) return landingUrl;
  return req.headers.get("Origin") || req.headers.get("Referer");
}

/**
 * A handle, code or customer id can exist in several programs of a workspace (one per brand), and a call made
 * with a workspace-wide key may not say which one it means. Picks from `rows` (best match first) the one of the
 * only program that has it, else of the program whose site the call came from, and otherwise answers
 * `program_required` instead of crediting whichever brand comes first.
 */
async function rowOfOneProgram<T extends { program_id: string }>(
  db: D1Database,
  orgId: string,
  rows: T[],
  site: string | null,
): Promise<{ row: T | null; problem: { status: 400; error: ReturnType<typeof programPickProblem>["error"] } | null }> {
  const ids = new Set(rows.map((r) => r.program_id));
  if (ids.size <= 1) return { row: rows[0] ?? null, problem: null };
  const { program } = await pickProgram(db, orgId, { site });
  const row = program ? rows.find((r) => r.program_id === program.id) : undefined;
  if (row) return { row, problem: null };
  return { row: null, problem: { status: 400, error: programPickProblem({ program: null, reason: "program_required", choices: [] }).error } };
}

export async function signedIdentifyProblem(
  db: D1Database,
  bindings: { SIGNING_SECRET?: string },
  req: Request,
  orgId: string,
  programIds: Array<string | null | undefined>,
  externalId: string,
  signature: unknown,
): Promise<{ error: { code: string; message: string } } | null> {
  const ids = [...new Set(programIds.filter((p): p is string => typeof p === "string" && p.length > 0))];
  for (const programId of ids) {
    const guard = await db
      .prepare("SELECT identify_secret_enc, require_signed_identify FROM program_guardrails WHERE program_id = ? AND org_id = ?")
      .bind(programId, orgId)
      .first<{ identify_secret_enc: string | null; require_signed_identify: number | null }>();
    if (guard?.require_signed_identify !== 1) continue;
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, req);
    const idSecret =
      guard.identify_secret_enc && secretRes.ok
        ? await decryptStoredField(
            db,
            { table: "program_guardrails", column: "identify_secret_enc", idColumn: "program_id", id: programId, orgId },
            guard.identify_secret_enc,
            secretRes.secret,
          )
        : null;
    const expected = idSecret && externalId ? await hmacSha256Hex(idSecret, externalId) : "";
    const given = String(signature ?? "").trim().toLowerCase();
    if (!expected || !given || !timingSafeEqualString(expected, given)) {
      return {
        error: {
          code: "identity_verification_failed",
          message: "This program requires signed identify: send identitySignature = HMAC-SHA256(identify secret, customer id) from your server.",
        },
      };
    }
  }
  return null;
}

/** What a partner who left the program may still change: getting paid for what they already earned. */
const LEFT_PARTNER_WRITE_ALLOW = /^\/portal\/api\/(payout-settings|payouts\/stripe-connect\/onboard|tax-profile|contracts\/[^/]+\/accept|payout-requests(\/[^/]+\/cancel)?|logout|locale)$/;
/** Set by the partner's own "leave program" action (the brand pausing a partner never sets it). */
export function isPartnerWhoLeftProgram(aff: { status?: string; left_program_at?: number | null }): boolean {
  return aff.left_program_at != null;
}

/** The only writes a brand's preview of a partner's portal may make. */
const PREVIEW_WRITE_ALLOW = /^\/portal\/api\/(logout|locale|messages\/read)$/;
const TEAM_MEMBER_READ_DENY = /^\/portal\/api\/(2fa|account|tax-profile|tax-1099|postback|team|payout-requests|payouts\/[^/]+\/receipt)(\/|$)/;
export function teamMemberMayAccess(method: string, path: string): boolean {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return !TEAM_MEMBER_READ_DENY.test(path);
  return TEAM_MEMBER_WRITE_ALLOW.test(path);
}

/** Paths in the request log never keep secrets that live in the URL (ingest/webhook tokens). */
export function redactRequestLogPath(pathname: string): string {
  return pathname
    .replace(/^(\/v1\/ingest\/[^/]+\/)[^/]+/, "$1[token]")
    .replace(/^(\/v1\/webhooks\/payouts\/[^/]+\/)[^/]+/, "$1[token]")
    .slice(0, 300);
}

export function sanitizeTaxProfileRow<T extends Record<string, unknown>>(
  row: T | null | undefined,
): (Omit<T, "tin_encrypted"> & { has_encrypted_tin: boolean }) | null {
  if (!row) return null;
  const { tin_encrypted, ...safe } = row;
  return {
    ...(safe as Omit<T, "tin_encrypted">),
    has_encrypted_tin: Boolean(tin_encrypted),
  };
}

/**
 * What a session that isn't the partner's own sign-in may see of their tax form: whether there is one and
 * where it stands. A teammate previewing the portal, an app the brand signed in, and an app or AI assistant the
 * partner connected never read the legal name, birth date, address or tax number.
 */
export function taxProfileForSession(
  row: Record<string, unknown> | null | undefined,
  claims: { impersonatedBy?: string; mintedBy?: string; jti?: string; oauthScopes?: unknown; mcpToken?: string },
): Record<string, unknown> | null {
  const safe = sanitizeTaxProfileRow(row);
  const partnerSignedIn = !(claims.impersonatedBy || claims.mintedBy || claims.jti || claims.oauthScopes != null || claims.mcpToken);
  if (!safe || partnerSignedIn) return safe;
  const visible = ["affiliate_id", "program_id", "tax_form_type", "status", "verified_at", "expires_at", "created_at", "updated_at", "has_encrypted_tin"];
  return { ...Object.fromEntries(visible.filter((k) => k in safe).map((k) => [k, (safe as Record<string, unknown>)[k]])), identity_hidden: true };
}

/** Store and provider bookkeeping (sync errors, shop domain) stays with the brand. */
const PARTNER_HIDDEN_COLUMN = /^(shopify_|stripe_sync|normalized_email_hash$|invoice_pdf_r2_key$|gdpr_)/;
export function partnerVisibleRows(rows: readonly unknown[]): Array<Record<string, unknown>> {
  return (rows as Array<Record<string, unknown>>).map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !PARTNER_HIDDEN_COLUMN.test(k))));
}

export function maskPayoutDestination(rawDest: string | null | undefined): string | null {
  if (!rawDest) return null;
  // Stored payout-request summaries are already masked ("PayPal j•••@gmail.com"): never re-mask them.
  if (isMaskedPayoutDestination(rawDest)) return rawDest;
  const clean = rawDest.replace(/^(?:usdc(?::[a-z0-9_-]+)?|ach|stripe_credit):/i, "").trim();
  if (!clean) return null;
  const atIdx = clean.indexOf("@");
  if (atIdx > 0) {
    const local = clean.slice(0, atIdx);
    const domain = clean.slice(atIdx);
    const prefix = local.slice(0, Math.min(2, local.length));
    return `${prefix}••••${domain}`;
  }
  if (clean.length > 8) {
    return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
  }
  return `••••${clean.slice(-Math.min(3, clean.length))}`;
}

/** True when a path percent-encodes a character that never needs it (letters, digits, "-._~", "/" or "\\"). */
export function hasDisguisedPathEncoding(pathname: string): boolean {
  for (const m of pathname.matchAll(/%([0-9a-fA-F]{2})/g)) {
    const ch = String.fromCharCode(parseInt(m[1]!, 16));
    if (/[A-Za-z0-9\-._~/\\]/.test(ch)) return true;
  }
  return false;
}

/** The id to quote in server logs for a request: the caller's `X-Request-Id`, else Cloudflare's ray id. */
export function logRequestId(req: Request): string | null {
  return req.headers.get("X-Request-Id") ?? req.headers.get("CF-Ray");
}

// assignCustomerAffiliate throws these on purpose for the caller to read. Any other error (a database
// failure, say) is logged with the request id and the caller gets a plain message instead.
const ASSIGNMENT_USER_ERRORS = [
  /^Program not found$/,
  /^Target partner not found in this program$/,
  /^Target partner must be active \(current status: '[a-z_]+'\)$/,
  /^externalId is required when creating a new customer attribution$/,
  /^Environment mismatch: cannot assign '[a-z]+' customer to '[a-z]+' partner$/,
  /^Cannot reassign customer: it was just changed by someone else\. Refresh and try again\.$/,
];
function assignmentErrorMessage(req: Request, err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  if (ASSIGNMENT_USER_ERRORS.some((rx) => rx.test(msg))) return msg;
  console.error("assignment_failed", { requestId: logRequestId(req), error: msg || String(err) });
  return "The customer couldn't be assigned to this partner. Check the partner and customer ids and try again; if it keeps failing, contact support with the request id.";
}

/** The request path as routes see it (percent-decoded), for path-based access checks. */
function routePath(raw: Request | undefined): string {
  if (!raw) return "";
  const p = new URL(raw.url).pathname;
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

export async function authenticatePortalAffiliate(
  c: {
    req: {
      raw?: Request;
      method?: string;
      header: (k: string) => string | undefined;
      query: (k: string) => string | undefined;
    };
  },
  db: D1Database,
  signingSecret: string,
  opts?: { allowPausedRead?: boolean; allowQueryToken?: boolean; allowReadScopeMutation?: boolean; allowMissingTwoFactor?: boolean },
): Promise<
  | { ok: true; claims: PortalAuthClaims; affiliate: AffiliateRow }
  | { ok: false; status: 401 | 403 | 404; code: string; message: string }
> {
  if (c.req.query("sso")) {
    return {
      ok: false,
      status: 401,
      code: "sso_exchange_required",
      message: "Single-use portal SSO tokens must be exchanged via POST /portal/api/sso/exchange first.",
    };
  }
  const explicitToken =
    (opts?.allowQueryToken ? c.req.query("token") : undefined) ??
    (c.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim() || undefined);
  const cookieToken =
    !explicitToken && c.req.raw
      ? (readCookieValue(c.req.raw, "__Host-of_portal_sess") ?? readCookieValue(c.req.raw, "of_portal_sess"))
      : null;
  const rawToken = explicitToken ?? cookieToken ?? "";
  if (!rawToken) {
    return { ok: false, status: 401, code: "unauthorized", message: "Missing portal authentication token" };
  }
  if (!explicitToken && cookieToken && c.req.raw) {
    const csrf = verifyCookieCsrfOrigin(c.req.raw);
    if (!csrf.ok) {
      return { ok: false, status: 403, code: "csrf_origin_rejected", message: csrf.message };
    }
  }
  const claims = await verifyPayloadToken<PortalAuthClaims & { typ?: string }>(rawToken, signingSecret, {
    expectedScope: "portal_session",
  });
  if (!claims || claims.scope === "portal_sso" || claims.typ === "portal_sso") {
    return { ok: false, status: 401, code: "unauthorized", message: "Invalid or expired portal session token" };
  }

  const reqMethod = (c.req.method ?? c.req.raw?.method ?? "GET").toUpperCase();
  const isMutationMethod = reqMethod !== "GET" && reqMethod !== "HEAD" && reqMethod !== "OPTIONS";
  // A team member previewing a partner's portal may look, but may not redirect that partner's
  // money: no changes to payout destination, tax profile or withdrawals from a "view as" session.
  // (Otherwise anyone who can open a partner's portal could point the payout at their own account.)
  // Sessions the brand's server signed in (single sign-on from the brand's app) don't prove who the
  // partner is either: no changes to where money goes, sign-in security, team, postback or the account.
  // (Agreements and tax forms are filled in by the partner inside the brand's app, so they stay allowed.)
  if (isMutationMethod && claims.mintedBy && !claims.impersonatedBy && c.req.raw) {
    const mintedPath = routePath(c.req.raw);
    if (/^\/portal\/api\/(payout-settings|payouts\/stripe-connect|2fa|team|postback|account|switch-program)(\/|$)/.test(mintedPath) || (mintedPath === "/portal/api/me" && reqMethod === "PATCH")) {
      return {
        ok: false,
        status: 403,
        code: "sso_session_forbidden",
        message: "This change needs you to sign in to the partner portal directly (not through the brand's app).",
      };
    }
  }
  // Apps the partner connected with OAuth act for the partner, even with `portal:write`, but never
  // change where the partner is paid, sign-in security, the team, the postback or the account itself, and
  // never sign for the partner: tax forms and agreements carry a personal signature.
  // (Switching between the partner's own programs stays allowed: it keeps the grant's scopes.)
  if (isMutationMethod && (claims.oauthScopes != null || claims.jti || claims.mcpToken) && c.req.raw) {
    const oauthPath = routePath(c.req.raw);
    if (/^\/portal\/api\/(payout-settings|payouts\/stripe-connect|2fa|team|postback|account|tax-profile|contracts)(\/|$)/.test(oauthPath) || (oauthPath === "/portal/api/me" && reqMethod === "PATCH")) {
      return {
        ok: false,
        status: 403,
        code: "oauth_app_forbidden",
        message: "Connected apps can't make this change. Sign in to the partner portal directly to do it.",
      };
    }
  }
  // A brand previewing a partner's portal looks; it never acts as the partner. Only these writes are
  // allowed (and each is harmless for a preview: language isn't saved, messages aren't marked read).
  if (isMutationMethod && claims.impersonatedBy && c.req.raw && !PREVIEW_WRITE_ALLOW.test(routePath(c.req.raw))) {
    return {
      ok: false,
      status: 403,
      code: "impersonated_session_forbidden",
      message: "This is a preview of the partner's portal: changes can only be made by the partner, signed in themselves.",
    };
  }
  if (isMutationMethod && !opts?.allowReadScopeMutation && Array.isArray(claims.oauthScopes)) {
    const hasPortalWrite =
      claims.oauthScopes.includes("portal:write") ||
      claims.oauthScopes.includes("creator:write") ||
      claims.oauthScopes.includes("*");
    if (!hasPortalWrite) {
      return {
        ok: false,
        status: 403,
        code: "insufficient_oauth_scope",
        message: "OAuth token requires 'portal:write' scope for partner portal mutations.",
      };
    }
  }

  const aff = await db
    .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?")
    .bind(claims.sub, claims.orgId)
    .first<AffiliateRow>();
  if (!aff) {
    return { ok: false, status: 404, code: "not_found", message: "Partner not found" };
  }
  // A password change or `sessions_valid_after` (e.g. the address owner proved the mailbox on an account
  // someone else may have used first) ends earlier sessions.
  if (portalSessionRevoked(claims.iat, aff)) {
    return {
      ok: false,
      status: 401,
      code: "session_revoked",
      message: "Session expired after password update. Please sign in again.",
    };
  }
  // A self-hosted AI-assistant token works only while the partner hasn't disconnected it.
  const mcpTokenProblem = await partnerMcpTokenProblem(db, claims);
  if (mcpTokenProblem) return { ok: false, ...mcpTokenProblem };
  // A partner who left the program keeps what they already earned: they may still set up payout
  // details, submit a tax form and withdraw (nothing else). A partner the brand paused stays blocked.
  const leftProgramMoneyOut =
    aff.status === "paused" &&
    isPartnerWhoLeftProgram(aff) &&
    Boolean(c.req.raw) &&
    LEFT_PARTNER_WRITE_ALLOW.test(routePath(c.req.raw));
  if (aff.status === "banned_fraud" || aff.status === "rejected" || (aff.status === "paused" && !opts?.allowPausedRead && !leftProgramMoneyOut)) {
    return {
      ok: false,
      status: 403,
      code: "account_suspended",
      message: "Partner account is inactive or suspended",
    };
  }
  // Team members: the invitation must still stand, and they can only do day-to-day work.
  if (claims.teamMemberId) {
    const member = await db
      .prepare("SELECT id, status, last_seen_at FROM partner_team_members WHERE id = ? AND affiliate_id = ? AND org_id = ?")
      .bind(claims.teamMemberId, aff.id, aff.org_id)
      .first<{ id: string; status: string; last_seen_at: number | null }>();
    if (!member || member.status !== "active") {
      return { ok: false, status: 401, code: "team_access_removed", message: "Your access to this partner account was removed. Ask the account owner to invite you again." };
    }
    const memberPath = routePath(c.req.raw);
    if (!teamMemberMayAccess(reqMethod, memberPath)) {
      return {
        ok: false,
        status: 403,
        code: "team_member_forbidden",
        message: "Only the account owner can do this. Team members can't change payouts, tax, agreements, security or account settings.",
      };
    }
    if (!member.last_seen_at || member.last_seen_at < Date.now() - 600_000) {
      await db.prepare("UPDATE partner_team_members SET last_seen_at = ? WHERE id = ?").bind(Date.now(), member.id).run().catch(() => {});
    }
  }
  // Two-factor sign-in: once a partner turns it on, every session needs it, however it was created
  // (password, emailed link, Google, Passport or store sign-in). Checking here, not where sessions
  // are issued, means no sign-in path can skip it. "View as" previews by the brand's team are exempt
  // (they cannot change payout or tax details).
  // Team members sign in with their own emailed link; they can't reach money or security settings.
  // A connected app's token (OAuth grant or AI-assistant token) issued before two-factor sign-in was
  // last turned on doesn't count as two-factor proven: the partner reconnects it.
  const connectedAppToken = Boolean(claims.jti || claims.oauthScopes != null || claims.mcpToken != null);
  const mfaProven = Boolean(claims.mfa) && !(connectedAppToken && aff.totp_enabled_at && (!claims.iat || claims.iat < aff.totp_enabled_at));
  if (aff.totp_enabled_at && !mfaProven && !claims.impersonatedBy && !claims.teamMemberId && !opts?.allowMissingTwoFactor) {
    return {
      ok: false,
      status: 401,
      code: "two_factor_required",
      message: "Enter the code from your authenticator app to finish signing in.",
    };
  }
  // "Last seen" for the merchant's partner list: at most one write per partner every 10 minutes.
  const seenNow = Date.now();
  if (!aff.last_seen_at || aff.last_seen_at < seenNow - 600_000) {
    await db
      .prepare("UPDATE affiliates SET last_seen_at = ? WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)")
      .bind(seenNow, aff.id, seenNow - 600_000)
      .run()
      .catch(() => {});
  }
  return { ok: true, claims, affiliate: aff };
}

/** Every API error code is documented here (anchor = the code). */
export const PUBLIC_ERRORS_DOC_URL = "https://docs.openfiliate.com/errors";

/** True when the client asks for RFC 9457 problem details at least as much as for plain JSON. */
export function prefersProblemJson(accept: string | undefined): boolean {
  if (!accept || !/application\/problem\+json/i.test(accept)) return false;
  const q = (type: RegExp) => {
    const part = accept.split(",").find((p) => type.test(p.split(";")[0]!.trim()));
    if (!part) return -1;
    const m = /;\s*q=([0-9.]+)/i.exec(part);
    return m ? Number(m[1]) : 1;
  };
  return q(/^application\/problem\+json$/i) >= q(/^application\/json$/i);
}

/**
 * The `{ error }` envelope as RFC 9457 problem details: `type` is the error's documentation URL,
 * `title` the stable code, `detail` the message; the envelope's fields stay as extension members
 * (`code`, `request_id`, `doc_url`, `required_scope`…), and per-field problems become
 * `errors: [{ detail, pointer: "#/field", field }]`.
 */
export function toProblemDetails(error: Record<string, unknown>, status: number, instance: string): Record<string, unknown> {
  const { code, message, errors, ...rest } = error;
  const fieldErrors = Array.isArray(errors)
    ? (errors as Array<Record<string, unknown>>).map((e) => ({
        detail: String(e.message ?? ""),
        ...(typeof e.field === "string" ? { pointer: `#/${e.field.replace(/\./g, "/")}`, field: e.field } : {}),
      }))
    : undefined;
  return {
    type: typeof error.doc_url === "string" ? error.doc_url : `${PUBLIC_ERRORS_DOC_URL}#${encodeURIComponent(String(code))}`,
    title: String(code),
    status,
    detail: String(message ?? ""),
    instance,
    code,
    ...rest,
    ...(fieldErrors ? { errors: fieldErrors } : {}),
  };
}

/** How long ago a sale sent to `POST /v1/conversions` may have been paid (`paidAt`). Older history is imported. */
const CONVERSION_PAID_AT_MAX_AGE_DAYS = 365;

/** Error codes that mean "this credential lacks a scope" (engine keys and Cloud OAuth tokens). */
export const REST_SCOPE_ERROR_CODES = new Set(["insufficient_api_key_scope", "forbidden_insufficient_scope", "insufficient_scope"]);

/** The permission a scope refusal names in quotes (`… the 'affiliates:write' scope …`), if any. */
export function requiredScopeFromMessage(message: string): string | null {
  const m = /'([a-z_]+:[a-z_]+)'/.exec(message);
  return m ? m[1]! : null;
}

/**
 * The `WWW-Authenticate` challenge for a REST error (RFC 6750 §3): every 401 gets one, with
 * `error="invalid_token"` only when credentials were sent; a scope refusal (403) gets
 * `error="insufficient_scope"` and the scope to ask for. `resource_metadata` (RFC 9728) is added
 * where the host runs an OAuth authorization server. Returns null when no challenge applies.
 */
export function buildRestAuthChallenge(opts: {
  status: number;
  code: string;
  sentCredentials: boolean;
  requiredScope: string | null;
  resourceMetadataUrl: string | null;
}): string | null {
  const params: string[] = ['realm="OpenFiliate API"'];
  if (opts.status === 401) {
    if (opts.sentCredentials) params.push('error="invalid_token"');
  } else if (opts.status === 403 && REST_SCOPE_ERROR_CODES.has(opts.code)) {
    params.push('error="insufficient_scope"');
    if (opts.requiredScope && /^[a-z_]+:[a-z_]+$/.test(opts.requiredScope)) params.push(`scope="${opts.requiredScope}"`);
  } else {
    return null;
  }
  if (opts.resourceMetadataUrl && /^https?:\/\/[^\s"]+$/.test(opts.resourceMetadataUrl)) params.push(`resource_metadata="${opts.resourceMetadataUrl}"`);
  return `Bearer ${params.join(", ")}`;
}

/**
 * Browser guard for public SDK endpoints (`/v1/sdk/*`): a secret key (or OAuth token) sent from a
 * web page has already leaked to everyone who can open that page, so refuse it with a fix hint.
 * Server-to-server calls (no Origin) keep working. `Sec-Fetch-Mode: cors` alone is NOT a browser
 * signal (Node's fetch sends it on every request), so only browser-only headers count here.
 * Returns the 400 response to send, or null when the request may continue. Hosts that register
 * their own `/v1/sdk/*` routes outside the engine reuse this so every SDK route behaves the same.
 */
export function secretKeyInBrowserResponse(headers: Headers): Response | null {
  const auth = headers.get("Authorization") ?? "";
  const token = (
    auth.startsWith("Bearer ") ? auth.slice(7) : (headers.get("X-OpenFiliate-Publishable-Key") ?? headers.get("X-OpenFiliate-Key") ?? "")
  ).trim();
  if (!token.startsWith("of_sk_") && !token.startsWith("of_oat_")) return null;
  const fromBrowser =
    Boolean(headers.get("Origin")) || Boolean(headers.get("Sec-Fetch-Site")) || (headers.get("Sec-Fetch-Mode") ?? "").toLowerCase() === "navigate";
  if (!fromBrowser) return null;
  return Response.json(
    {
      error: {
        code: "secret_key_in_browser",
        message:
          "A secret key was sent from a browser. Anyone who can open your page can read it, so treat it as leaked: revoke it under Developers → API keys, and use your publishable key (of_pk_...) in browser and app code. Keep secret keys on your server. If you proxy requests, strip Origin and Sec-Fetch-* headers before calling the API.",
      },
    },
    { status: 400 },
  );
}

/**
 * Idempotency-Key support for workflow-start endpoints (payout runs) that hosts register outside
 * the engine. With a key, the first request claims `org + route + key` in `operation_idempotency`
 * (24h TTL) and its 2xx result (the workflow instance id) is stored; a repeat with the same key and
 * body replays that result instead of starting a second run, a repeat while the first is still
 * starting gets 409 `idempotency_in_progress`, and the same key with a different body gets 422
 * `idempotency_key_reused`. Without a key, `start` runs as before. A failed start releases the key.
 */
export async function runIdempotentWorkflowStart(
  db: D1Database,
  opts: {
    orgId: string;
    route: string;
    idempotencyKey: string | null | undefined;
    body: unknown;
    start: () => Promise<{ status: number; body: Record<string, unknown> }>;
  },
): Promise<{ status: number; body: Record<string, unknown>; replayed?: boolean }> {
  const key = opts.idempotencyKey?.trim();
  if (!key) return opts.start();
  if (key.length > 255) {
    return { status: 400, body: { error: { code: "validation_failed", message: "Idempotency-Key must be at most 255 characters", field: "Idempotency-Key" } } };
  }
  const bodyHash = await sha256Hex(JSON.stringify(opts.body ?? null));
  const scopeKey = `wf_idem:${opts.orgId}:${opts.route}:${key}`;
  const now = Date.now();
  await db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND expires_at <= ?").bind(scopeKey, now).run().catch(() => {});
  const claimed = await db
    .prepare("INSERT OR IGNORE INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .bind(scopeKey, opts.orgId, JSON.stringify({ __state: "in_progress", bodyHash }), now, now + 24 * 3_600_000)
    .run()
    .catch(() => ({ meta: { changes: 0 } }));
  if ((claimed.meta?.changes ?? 0) === 0) {
    const existing = await db
      .prepare("SELECT response_json FROM operation_idempotency WHERE scope_key = ? AND org_id = ? LIMIT 1")
      .bind(scopeKey, opts.orgId)
      .first<{ response_json: string }>()
      .catch(nullIfMissingSchema);
    let saved: { __state?: string; bodyHash?: string; status?: number; body?: Record<string, unknown> } | null = null;
    try {
      saved = existing ? JSON.parse(existing.response_json) : null;
    } catch {
      saved = null;
    }
    if (saved?.bodyHash && saved.bodyHash !== bodyHash) {
      return {
        status: 422,
        body: { error: { code: "idempotency_key_reused", message: "This Idempotency-Key was already used with a different request body. Use a new key for a different request." } },
      };
    }
    if (!saved || saved.__state !== "done" || !saved.body) {
      return { status: 409, body: { error: { code: "idempotency_in_progress", message: "A payout run with this Idempotency-Key is still being started. Retry shortly." } } };
    }
    return { status: saved.status ?? 202, body: saved.body, replayed: true };
  }
  let result: { status: number; body: Record<string, unknown> };
  try {
    result = await opts.start();
  } catch (err) {
    await db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND org_id = ?").bind(scopeKey, opts.orgId).run().catch(() => {});
    throw err;
  }
  if (result.status >= 200 && result.status < 300) {
    await db
      .prepare("UPDATE operation_idempotency SET response_json = ? WHERE scope_key = ? AND org_id = ?")
      .bind(JSON.stringify({ __state: "done", bodyHash, status: result.status, body: result.body }), scopeKey, opts.orgId)
      .run()
      .catch(() => {});
  } else {
    await db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND org_id = ?").bind(scopeKey, opts.orgId).run().catch(() => {});
  }
  return result;
}

export function createOpenFiliateApp(options: CreateEngineOptions) {
  const app = new Hono();

  app.use("*", (c, next) => {
    readJsonBodyAsObject(c.req);
    return next();
  });

  // Registers this deployment's data-encryption keys (DATA_ENCRYPTION_KEY) for its signing secret.
  app.use("*", async (c, next) => {
    try {
      configureDataEncryption(options.getBindings(c.req.raw));
    } catch {
      // Bindings unavailable for this request: encryption falls back to the signing-secret-derived key.
    }
    return next();
  });

  // Request ids (Stripe-style): every response carries `X-Request-Id`, and every `/v1/*` JSON error
  // body `{ error: { code, message } }` also gets `request_id`, `doc_url`, `retryable` and `next_step`, so a failed
  // call can be quoted to support and an agent can look the code up. A caller-supplied id that is
  // short and plain is kept (to correlate with the caller's own logs); otherwise one is generated.
  app.use("*", async (c, next) => {
    const inbound = (c.req.header("X-Request-Id") ?? "").trim();
    const requestId = /^[A-Za-z0-9._:-]{8,128}$/.test(inbound) ? inbound : createId("req");
    await next();
    const res = c.res;
    if (res.status === 101) return; // WebSocket upgrade: leave the handshake untouched
    let body: Record<string, unknown> | null = null;
    let challenge: string | null = null;
    const reqUrl = new URL(c.req.url);
    // Error bodies are enriched on the public REST API (`/v1/*`); every route gets the header.
    if (
      res.status >= 400 &&
      reqUrl.pathname.startsWith("/v1/") &&
      (res.headers.get("Content-Type") ?? "").includes("application/json")
    ) {
      const parsed = (await res.clone().json().catch(() => null)) as Record<string, unknown> | null;
      const err = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.error : null;
      if (err && typeof err === "object" && !Array.isArray(err) && typeof (err as { code?: unknown }).code === "string") {
        const e = err as Record<string, unknown>;
        // Scope refusals name the missing scope in a field, not only in prose, so an agent can ask for it.
        const requiredScope = REST_SCOPE_ERROR_CODES.has(String(e.code)) && typeof e.required_scope !== "string" ? requiredScopeFromMessage(String(e.message ?? "")) : null;
        // What to do next, so a client or agent can act without reading the page behind `doc_url`.
        const retryAfter = Number(res.headers.get("Retry-After"));
        const hint = apiErrorHint(String(e.code), res.status, retryAfter);
        body = {
          ...parsed,
          error: {
            ...e,
            ...(requiredScope ? { required_scope: requiredScope } : {}),
            retryable: typeof e.retryable === "boolean" ? e.retryable : hint.retryable,
            ...(hint.retryable && retryAfter > 0 ? { retry_after: retryAfter } : {}),
            next_step: typeof e.next_step === "string" ? e.next_step : hint.next_step,
            doc_url: typeof e.doc_url === "string" ? e.doc_url : `${PUBLIC_ERRORS_DOC_URL}#${encodeURIComponent(String(e.code))}`,
            request_id: typeof e.request_id === "string" ? e.request_id : requestId,
          },
        };
        // RFC 6750 §3 / RFC 9728 §5.1: a 401 always carries a challenge (pointing OAuth clients at the
        // resource metadata where the host has an authorization server), and a scope refusal says
        // which scope to ask for. The MCP endpoints set their own challenges.
        if (!res.headers.get("WWW-Authenticate") && !/^\/v1\/mcp(\/|$)/.test(reqUrl.pathname)) {
          const scope = (body.error as { required_scope?: unknown }).required_scope;
          challenge = buildRestAuthChallenge({
            status: res.status,
            code: String(e.code),
            sentCredentials: Boolean(c.req.header("Authorization")),
            requiredScope: typeof scope === "string" ? scope : null,
            resourceMetadataUrl: options.restResourceMetadataUrl?.(reqUrl) ?? null,
          });
        }
      }
    }
    if (body) {
      const headers = new Headers(res.headers);
      headers.delete("Content-Length");
      headers.set("X-Request-Id", requestId);
      if (challenge) headers.set("WWW-Authenticate", challenge);
      // RFC 9457 problem details for clients that ask for them (`Accept: application/problem+json`);
      // everyone else keeps the `{ error: { code, message, … } }` envelope.
      if (prefersProblemJson(c.req.header("Accept"))) {
        headers.set("Content-Type", "application/problem+json; charset=utf-8");
        headers.append("Vary", "Accept");
        c.res = new Response(JSON.stringify(toProblemDetails(body.error as Record<string, unknown>, res.status, reqUrl.pathname)), { status: res.status, statusText: res.statusText, headers });
        return;
      }
      c.res = new Response(JSON.stringify(body), { status: res.status, statusText: res.statusText, headers });
      return;
    }
    try {
      if (!res.headers.get("X-Request-Id")) res.headers.set("X-Request-Id", requestId);
    } catch {
      // Immutable headers (a passed-through upstream response): copy it once to add the id.
      const headers = new Headers(res.headers);
      headers.set("X-Request-Id", requestId);
      c.res = new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
  });

  // Access checks below match on the request path. The router decodes "%XX" before choosing a route,
  // so "/portal/api/p%6fstback" would reach the postback handler while a check reading the raw path
  // sees something else. No real client percent-encodes letters, digits, "-._~" or slashes in an API
  // path, so such requests are refused before any check or route runs.
  app.use("*", async (c, next) => {
    if (hasDisguisedPathEncoding(new URL(c.req.url).pathname)) {
      return c.json({ error: { code: "invalid_path", message: "Use plain characters in the request path (no percent-encoded letters, digits or slashes)." } }, 400);
    }
    return next();
  });

  // One error contract for every route. Malformed JSON, storage constraint violations and other
  // unexpected exceptions previously surfaced as Hono's plain-text 500, which agents and SDKs cannot
  // parse or act on. Internal error text (SQL, stack details) is never echoed to the caller.
  app.onError((err, c) => {
    const message = err instanceof Error ? err.message : String(err);
    if (isDatabaseBusyError(err)) {
      console.error(JSON.stringify({ message: "database_busy", path: new URL(c.req.url).pathname, error: message.slice(0, 200) }));
      return c.json({ error: databaseBusyError(c.req.method) }, 503, { "Retry-After": String(DATABASE_BUSY_RETRY_SECONDS) });
    }
    if (err instanceof SyntaxError || /JSON|Unexpected token|Unexpected end of/i.test(message)) {
      return c.json({ error: { code: "invalid_json", message: "Request body must be valid JSON" } }, 400);
    }
    if (err instanceof Error && (err as { code?: string }).code === "unsupported_currency") {
      return c.json({ error: { code: "unsupported_currency", message, field: "fxRateMicros" } }, 422);
    }
    if (/UNIQUE constraint failed/i.test(message)) {
      return c.json({ error: { code: "conflict", message: "A record with these values already exists" } }, 409);
    }
    if (/CHECK constraint failed|NOT NULL constraint failed|FOREIGN KEY constraint failed/i.test(message)) {
      return c.json({ error: { code: "validation_failed", message: "One or more fields have an invalid or missing value" } }, 400);
    }
    // Service-layer lookups throw plain errors for ids the caller sent that do not exist in its
    // workspace ("Program prg_x not found", "Payout item not found"): that is a 404, not a crash.
    if (/^[\w '"`.-]{0,80} not found\b/i.test(message) && !/no such (table|column)/i.test(message)) {
      return c.json({ error: { code: "not_found", message: message.slice(0, 200) } }, 404);
    }
    // State conflicts: the object exists but is not in a state (or balance) that allows the action.
    if (/^Cannot (settle|fail-unlock|grant commission|reassign customer)\b|^Insufficient sub-ledger balance\b|must be active \(current status/i.test(message)) {
      return c.json(
        {
          error: {
            code: "conflict_state",
            message: /^Insufficient sub-ledger balance/i.test(message)
              ? "The partner's ledger balance does not cover this operation."
              : message.slice(0, 200),
          },
        },
        409,
      );
    }
    console.error(JSON.stringify({ message: "unhandled_route_error", path: new URL(c.req.url).pathname, error: message.slice(0, 500) }));
    return c.json({ error: { code: "internal_error", message: "Something went wrong on our side. Please retry; if it persists, contact support." } }, 500);
  });
  app.notFound((c) => {
    const url = new URL(c.req.url);
    return c.json(
      {
        error: {
          code: "not_found",
          message: `No route for ${c.req.method} ${url.pathname}`,
          // A wrong path, not a wrong ID (the documented fix for this code): say where the paths are listed.
          ...(url.pathname.startsWith("/v1/") ? { next_step: `Check the method and path. Every route is listed in ${url.origin}/openapi.json.` } : {}),
        },
      },
      404,
    );
  });

  // Generic Idempotency-Key support for create endpoints (IETF draft-ietf-httpapi-idempotency-key):
  // a retried request with the same key returns the original response instead of creating a
  // duplicate; the same key with a different body is rejected. Endpoints whose responses carry
  // secrets (API keys, webhook signing secrets) are deliberately excluded so no secret is cached.
  const GENERIC_IDEMPOTENT_POSTS = new Set(["/v1/affiliates", "/v1/announcements", "/v1/coupons", "/v1/links", "/v1/programs", "/v1/leads", "/v1/customers", "/v1/creatives"]);
  const isGenericIdempotentPost = (path: string) => GENERIC_IDEMPOTENT_POSTS.has(path) || /^\/v1\/programs\/[^/]+\/bonuses$/.test(path);
  app.use("*", async (c, next) => {
    const key = readIdempotencyKey(c.req.raw)?.trim();
    const path = new URL(c.req.url).pathname;
    if (c.req.method !== "POST" || !key || !isGenericIdempotentPost(path)) return next();
    if (key.length > 255) {
      return c.json({ error: { code: "validation_failed", message: "Idempotency-Key must be at most 255 characters", field: "Idempotency-Key" } }, 400);
    }
    let orgId = "";
    let envMode = "live";
    let idemDb: D1Database | null = null;
    try {
      const init = await initRequest(c.req.raw);
      orgId = init.ctx.orgId;
      envMode = init.ctx.envMode;
      idemDb = init.db;
    } catch {
      return next(); // let the route report the auth problem
    }
    // This runs before the route checks who is calling, so a saved response is only ever replayed to
    // the same credential that created it (an anonymous request is never served from the cache).
    const credential = c.req.header("Authorization") || c.req.header("Cookie") || "";
    if (!credential) return next();
    const credentialHash = (await sha256Hex(credential)).slice(0, 32);
    const bodyText = await c.req.raw.clone().text().catch(() => "");
    const bodyHash = await sha256Hex(bodyText);
    const scopeKey = `idem:${orgId}:${envMode}:${credentialHash}:${path}:${key}`;
    const now = Date.now();
    await idemDb.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND expires_at <= ?").bind(scopeKey, now).run().catch(() => {});
    const claimed = await idemDb
      .prepare("INSERT OR IGNORE INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(scopeKey, orgId, JSON.stringify({ __state: "in_progress", bodyHash }), now, now + 24 * 3_600_000)
      .run()
      .catch(() => ({ meta: { changes: 0 } }));
    if ((claimed.meta?.changes ?? 0) === 0) {
      const existing = await idemDb
        .prepare("SELECT response_json FROM operation_idempotency WHERE scope_key = ? LIMIT 1")
        .bind(scopeKey)
        .first<{ response_json: string }>()
        .catch(nullIfMissingSchema);
      const saved = existing ? (JSON.parse(existing.response_json) as { __state?: string; bodyHash?: string; status?: number; body?: unknown }) : null;
      if (saved?.bodyHash && saved.bodyHash !== bodyHash) {
        return c.json(
          { error: { code: "idempotency_key_reused", message: "This Idempotency-Key was already used with a different request body. Use a new key for a different request." } },
          422,
        );
      }
      if (!saved || saved.__state === "in_progress") {
        return c.json({ error: { code: "idempotency_in_progress", message: "A request with this Idempotency-Key is still being processed. Retry shortly." } }, 409);
      }
      c.header("Idempotent-Replayed", "true");
      return c.json(saved.body as Record<string, unknown>, (saved.status ?? 200) as 200);
    }
    await next();
    const res = c.res;
    if (res.status >= 200 && res.status < 300) {
      const body = await res.clone().json().catch(() => null);
      const stored = JSON.stringify({ __state: "done", bodyHash, status: res.status, body });
      if (body !== null && stored.length < 64_000) {
        await idemDb.prepare("UPDATE operation_idempotency SET response_json = ? WHERE scope_key = ?").bind(stored, scopeKey).run().catch(() => {});
        return;
      }
    }
    // Failed (or unstorable) requests release the key so the client can retry.
    await idemDb.prepare("DELETE FROM operation_idempotency WHERE scope_key = ?").bind(scopeKey).run().catch(() => {});
  });

  // Retry guidance for clients and agents (RFC 9110 Retry-After): every 429 says when to retry,
  // and so does a 409 for an operation that is still in progress under the same key.
  app.use("*", async (c, next) => {
    await next();
    const res = c.res;
    if (res.status === 429 && !res.headers.get("Retry-After")) {
      res.headers.set("Retry-After", "60");
    } else if (res.status === 409 && !res.headers.get("Retry-After")) {
      const body = (await res.clone().json().catch(() => null)) as { error?: { code?: string } } | null;
      if (body?.error?.code === "idempotency_in_progress") res.headers.set("Retry-After", "5");
    } else if (res.status === 503 && !res.headers.get("Retry-After")) {
      res.headers.set("Retry-After", "30");
    }
  });

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: [
        "Content-Type",
        "Authorization",
        "Idempotency-Key",
        "X-Request-Id",
        "X-D1-Bookmark",
        "X-OpenFiliate-Env",
        "X-OpenFiliate-Org",
        "X-OpenFiliate-Program",
        "X-OpenFiliate-Key",
        "X-OpenFiliate-Publishable-Key",
        "X-OpenFiliate-Locale",
        "X-OpenFiliate-Invite",
        "X-OpenFiliate-Customer-Signature",
        "Stripe-Signature",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Mcp-Method",
        "Mcp-Name",
        "Last-Event-ID",
      ],
      exposeHeaders: [
        "X-D1-Bookmark",
        "X-Request-Id",
        "WWW-Authenticate",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Idempotent-Replayed",
        "Retry-After",
        "RateLimit",
        "RateLimit-Policy",
        "RateLimit-Limit",
        "RateLimit-Remaining",
        "RateLimit-Reset",
      ],
    }),
  );

  // API request log: what secret API keys and OAuth tokens (agents, integrations) did. Browser
  // sessions and publishable SDK keys are not logged; no IP addresses or bodies are stored.
  app.use("/v1/*", async (c, next) => {
    const started = Date.now();
    await next();
    const auth = c.req.header("Authorization") ?? "";
    const token = auth.replace(/^Bearer\s+/i, "");
    // Only programmatic credentials: secret keys and OAuth access tokens (session tokens are skipped).
    const credentialKind = token.startsWith("of_sk_") ? "api_key" : token.startsWith("of_oat_") ? "oauth" : null;
    if (!credentialKind) return;
    const actor = requestActors.get(c.req.raw);
    if (!actor || actor.actorType === "bootstrap_open") return;
    const path = redactRequestLogPath(new URL(c.req.url).pathname);
    const write = (async () => {
      const { db } = await initRequest(c.req.raw);
      await db
        .prepare(
          `INSERT INTO api_request_logs (id, org_id, env_mode, credential_kind, actor_id, method, path, status, duration_ms, user_agent, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          createId("req"),
          actor.orgId,
          actor.envMode ?? "live",
          credentialKind,
          actor.actorId,
          c.req.method.toUpperCase(),
          path,
          c.res.status,
          Date.now() - started,
          (c.req.header("User-Agent") ?? "").slice(0, 160) || null,
          Date.now(),
        )
        .run();
    })().catch(() => {});
    try {
      c.executionCtx.waitUntil(write);
    } catch {
      await write;
    }
  });

  // Global payload-size ceiling & outbound->inbound webhook self-loop guard
  app.use("*", async (c, next) => {
    const method = c.req.method.toUpperCase();
    const pathname = new URL(c.req.url).pathname;
    if (pathname.startsWith("/v1/ingest/") && c.req.header("X-OpenFiliate-Delivery")) {
      return c.json(
        { error: { code: "webhook_self_loop_blocked", message: "Outbound OpenFiliate webhook cannot target inbound ingest endpoint" } },
        400,
      );
    }
    if (method === "POST" || method === "PUT" || method === "PATCH") {
      const contentLen = Number(c.req.header("content-length") ?? 0);
      const maxBytes = pathname === "/v1/creatives/upload" ? 36 * 1024 * 1024 : 2 * 1024 * 1024;
      if (Number.isFinite(contentLen) && contentLen > maxBytes) {
        return c.json({ error: { code: "payload_too_large", message: "Request payload exceeds maximum allowed size" } }, 413);
      }
      // A body sent in chunks states no length, so it is counted while it is read.
      // (Requests this worker makes itself are trusted by identity and must not be rebuilt.)
      if (!c.req.header("content-length") && c.req.raw.body && !isTrustedInternalRequest(c.req.raw)) {
        const reader = c.req.raw.body.getReader();
        const chunks: Uint8Array[] = [];
        let size = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) {
            await reader.cancel().catch(() => {});
            return c.json({ error: { code: "payload_too_large", message: "Request payload exceeds maximum allowed size" } }, 413);
          }
          chunks.push(value);
        }
        const body = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) {
          body.set(chunk, at);
          at += chunk.byteLength;
        }
        const raw = c.req.raw as Request & { cf?: unknown };
        c.req.raw = new Request(raw.url, { method: raw.method, headers: raw.headers, body, ...(raw.cf ? { cf: raw.cf } : {}) } as RequestInit);
      }
    }
    return next();
  });

  // Defense in depth for the public SDK endpoints: a secret key (or OAuth token) sent from a web
  // page has already leaked to everyone who can open that page, so refuse it with a fix hint.
  // Server-to-server calls (no Origin) keep working. `Sec-Fetch-Mode: cors` alone is NOT a browser
  // signal (Node's fetch sends it on every request), so only browser-only headers count here.
  app.use("/v1/sdk/*", async (c, next) => secretKeyInBrowserResponse(c.req.raw.headers) ?? next());

  const requestActors = new WeakMap<Request, AuthenticatedActor>();
  /**
   * The person behind a request, recorded in audit entries at the time (`byUserId`): the signed-in
   * member, or the member an OAuth grant acts for. Credential rows (e.g. purged OAuth tokens) may be gone
   * when the entry is read later.
   */
  const auditByUserId = (req: Request, ctx: { actorType?: string; actorId?: string }): string | undefined =>
    ctx.actorType === "merchant_user" ? ctx.actorId : requestActors.get(req)?.onBehalfOfUserId;
  /**
   * A coupon's commission override is a commission rate: managing codes (`coupons:write`) is not
   * enough to set one; it needs the same right as editing commission rules (`programs:write`).
   */
  const commissionOverridePermissionError = (req: Request, setsRate: boolean) => {
    if (!setsRate) return null;
    const actor = requestActors.get(req);
    if (actor && !hasActorPermission(actor, "programs:write")) {
      return { error: { code: "forbidden_insufficient_role", message: "Setting a commission rate on a coupon requires programs:write" } };
    }
    return null;
  };
  const sanitizeAffiliateRow = <T extends Record<string, unknown>>(row: T | null | undefined) => {
    if (!row) return row ?? null;
    // Never hand out sign-in secrets: the password hash and the partner's two-factor material.
    const {
      password_hash: _ph,
      payout_details_encrypted,
      totp_secret_enc: _totp,
      totp_pending_secret_enc: _totpPending,
      totp_recovery_json: _totpRecovery,
      totp_last_step: _totpStep,
      payout_dest_key: _payoutKey,
      ...safe
    } = row;
    return {
      ...safe,
      has_payout_details: Boolean(payout_details_encrypted),
      has_2fa: Boolean((row as { totp_enabled_at?: unknown }).totp_enabled_at),
    };
  };

  // Helper to resolve TenantContext, DB, Service & ensure schema in dev/OSS
  async function initRequest(req: Request): Promise<{
    ctx: TenantContext;
    db: D1Database;
    bindings: EngineBindings;
    ports: OpenFiliatePorts;
    service: OpenFiliateService;
  }> {
    const bindings = options.getBindings(req);
    const ports = options.getPorts(req);
    const resolvedCtx = await ports.tenant.resolveFromRequest(req);
    const boundActor = requestActors.get(req);
    const ctx: TenantContext = boundActor
      ? {
          ...resolvedCtx,
          orgId: boundActor.orgId || resolvedCtx.orgId,
          envMode: boundActor.envMode ?? resolvedCtx.envMode,
          actorType: boundActor.actorType,
          actorId: boundActor.actorId,
          restrictedProgramId: boundActor.programId ?? null,
        }
      : resolvedCtx;
    const db = ports.tenant.getDataDb(ctx);
    if (options.autoInitSchema && !schemaInitialized.has(db)) {
      await applyDataPlaneSchema(db);
      schemaInitialized.add(db);
    }
    const service = new OpenFiliateService(bindings, ports);
    return { ctx, db, bindings, ports, service };
  }

  /**
   * Resolves `Authorization: Bearer of_pk_*` on public SDK edge endpoints (`/v1/sdk/*`).
   * If a publishable key is supplied, strictly verifies it (rejecting revoked/invalid keys with 401!)
   * and authoritatively binds orgId, programId, and envMode (`live` vs `test`).
   */
  async function resolveSdkKeyContext(
    req: Request,
    db: D1Database,
    ctx: TenantContext,
    bodyProgramId?: string,
  ): Promise<
    | { ok: true; ctx: TenantContext; programId?: string; keyType?: "publishable" | "secret"; actor?: AuthenticatedActor }
    | { ok: false; status: 401 | 403; code: string; message: string }
  > {
    const auth = req.headers.get("Authorization") ?? "";
    const bearer = auth.startsWith("Bearer ")
      ? auth.slice(7).trim()
      : (req.headers.get("X-OpenFiliate-Publishable-Key") ?? req.headers.get("X-OpenFiliate-Key") ?? "").trim();
    if (!bearer.startsWith("of_pk_")) {
      if (bearer.startsWith("of_sk_")) {
        const skEnv: "live" | "test" = bearer.startsWith("of_sk_test_") ? "test" : "live";
        if (options.externalAuthVerifier) {
          const cRes = await options.externalAuthVerifier(req, ctx.orgId);
          if (cRes.status !== "authenticated") {
            return {
              ok: false,
              status: 401,
              code: cRes.status === "unauthenticated" ? cRes.code : "invalid_secret_key",
              message: cRes.status === "unauthenticated" ? cRes.message : "Invalid or revoked secret key",
            };
          }
          if (cRes.actor.programId && bodyProgramId && bodyProgramId !== cRes.actor.programId) {
            return {
              ok: false,
              status: 403,
              code: "forbidden_program_scope",
              message: "Secret key is restricted to a different program",
            };
          }
          return {
            ok: true,
            ctx: {
              ...ctx,
              orgId: cRes.actor.orgId || ctx.orgId,
              envMode: cRes.actor.envMode ?? skEnv,
              restrictedProgramId: cRes.actor.programId ?? null,
            },
            programId: cRes.actor.programId ?? bodyProgramId,
            keyType: "secret",
            actor: cRes.actor,
          };
        }
        const sha = await sha256Hex(bearer);
        const skRow = await db
          .prepare(
            "SELECT key_id, org_id, program_id, env_mode, last_used_at, scopes_json, created_by_role FROM local_api_keys WHERE secret_sha256_hex = ? AND key_type = 'secret' AND revoked_at IS NULL LIMIT 1",
          )
          .bind(sha)
          .first<{
            key_id: string;
            org_id: string;
            program_id: string | null;
            env_mode: "live" | "test";
            last_used_at: number | null;
            scopes_json: string | null;
            created_by_role: string | null;
          }>();
        if (!skRow) {
          return { ok: false, status: 401, code: "invalid_secret_key", message: "Invalid or revoked secret key" };
        }
        if (skRow.program_id && bodyProgramId && bodyProgramId !== skRow.program_id) {
          return { ok: false, status: 403, code: "forbidden_program_scope", message: "Secret key is restricted to a different program" };
        }
        const nowSk = Date.now();
        if (!skRow.last_used_at || nowSk - skRow.last_used_at > 300_000) {
          await db.prepare("UPDATE local_api_keys SET last_used_at = ? WHERE key_id = ?").bind(nowSk, skRow.key_id).run().catch(() => {});
        }
        // Same scope and role reading as the merchant API, so SDK routes can check what the key may do.
        let skScopes: string[] = [];
        try {
          const parsed = JSON.parse(skRow.scopes_json || '["*"]');
          if (Array.isArray(parsed)) skScopes = parsed.map(String);
        } catch {
          skScopes = [];
        }
        const skRole = (["owner", "admin", "partner_manager", "finance", "developer", "viewer"] as const).find((r) => r === skRow.created_by_role) ?? "owner";
        return {
          ok: true,
          ctx: { ...(await tenantContextForOrg(options.getPorts(req), req, ctx, skRow.org_id, skRow.env_mode)), restrictedProgramId: skRow.program_id },
          programId: skRow.program_id ?? bodyProgramId,
          keyType: "secret",
          actor: {
            actorType: "api_key",
            actorId: skRow.key_id,
            orgId: skRow.org_id,
            role: skRole,
            scopes: skScopes,
            envMode: skRow.env_mode === "test" ? "test" : "live",
            programId: skRow.program_id ?? null,
          },
        };
      }
      const isLoopbackReq = (() => {
        try {
          return isLoopbackHostname(new URL(req.url).hostname);
        } catch {
          return false;
        }
      })();
      if (options.resolvePublishableKey || !isLoopbackReq) {
        return {
          ok: false,
          status: 401,
          code: "missing_publishable_key",
          message: "Publishable key (of_pk_*) is required",
        };
      }
      return { ok: true, ctx, programId: bodyProgramId, keyType: "publishable" };
    }
    if (options.resolvePublishableKey) {
      const resolved = await options.resolvePublishableKey(bearer);
      if (!resolved) {
        return { ok: false, status: 401, code: "invalid_publishable_key", message: "Invalid or revoked publishable key" };
      }
      if (resolved.programId && bodyProgramId && bodyProgramId !== resolved.programId) {
        return { ok: false, status: 403, code: "forbidden_program_scope", message: "Publishable key is restricted to a different program" };
      }
      return {
        ok: true,
        ctx: await tenantContextForOrg(options.getPorts(req), req, ctx, resolved.orgId, resolved.envMode),
        programId: resolved.programId ?? bodyProgramId,
        keyType: "publishable",
      };
    }
    const localRow = await db
      .prepare(
        "SELECT key_id, org_id, program_id, env_mode, last_used_at FROM local_api_keys WHERE (key_prefix = ? OR key_prefix = ?) AND key_type = 'publishable' AND revoked_at IS NULL LIMIT 1",
      )
      .bind(bearer, bearer.slice(0, 20))
      .first<{ key_id: string; org_id: string; program_id: string | null; env_mode: "live" | "test"; last_used_at: number | null }>();
    if (!localRow) {
      return { ok: false, status: 401, code: "invalid_publishable_key", message: "Invalid or revoked publishable key" };
    }
    if (localRow.program_id && bodyProgramId && bodyProgramId !== localRow.program_id) {
      return { ok: false, status: 403, code: "forbidden_program_scope", message: "Publishable key is restricted to a different program" };
    }
    const nowPk = Date.now();
    if (!localRow.last_used_at || nowPk - localRow.last_used_at > 300_000) {
      await db
        .prepare("UPDATE local_api_keys SET last_used_at = ? WHERE key_id = ?")
        .bind(nowPk, localRow.key_id)
        .run()
        .catch(() => {});
    }
    return {
      ok: true,
      ctx: await tenantContextForOrg(options.getPorts(req), req, ctx, localRow.org_id, localRow.env_mode),
      programId: localRow.program_id ?? bodyProgramId,
      keyType: "publishable",
    };
  }

  const isDefaultSharedOrg = (orgId: string) => orgId === "org_default" || Boolean(options.isDefaultSharedOrg?.(orgId));
  const programsKeptSeparate = async (orgId: string) => (await options.programsKeptSeparate?.(orgId)) ?? false;

  /**
   * The program a partner-portal request belongs to because of its address: a custom domain bound to one
   * program serves that program only (the host signs which one). Null on every shared address.
   */
  const boundPortalProgram = async (req: Request): Promise<string | null> => {
    const gateway = options.resolveGatewayDomainContext ? await options.resolveGatewayDomainContext(req) : null;
    return gateway?.domainProgramId?.trim() || null;
  };
  // On such a domain a session for another program doesn't count: the request goes on as if signed out.
  app.use("/portal/api/*", async (c, next) => {
    const bound = await boundPortalProgram(c.req.raw);
    if (!bound) return next();
    const bearer = c.req.header("Authorization")?.replace(/^Bearer\s+/i, "").trim() || null;
    const cookieTokens = ["__Host-of_portal_sess", "of_portal_sess"].map((name) => readCookieValue(c.req.raw, name));
    const secretRes = requireSigningSecret(options.getBindings(c.req.raw).SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok || (!bearer && !cookieTokens.some(Boolean))) return next();
    const belongsElsewhere = async (token: string | null): Promise<boolean> => {
      if (!token) return false;
      const claims = await verifyPayloadToken<PortalAuthClaims>(token, secretRes.secret, { expectedScope: "portal_session" }).catch(() => null);
      return Boolean(claims && claims.programId !== bound);
    };
    const dropBearer = await belongsElsewhere(bearer);
    const dropCookie = (await Promise.all(cookieTokens.map(belongsElsewhere))).some(Boolean);
    if (dropBearer || dropCookie) {
      const headers = new Headers(c.req.raw.headers);
      if (dropBearer) headers.delete("Authorization");
      if (dropCookie) {
        const kept = (headers.get("Cookie") ?? "").split(";").filter((part) => !/^\s*(__Host-)?of_portal_sess=/.test(part));
        if (kept.length) headers.set("Cookie", kept.join(";").trim());
        else headers.delete("Cookie");
      }
      c.req.raw = new Request(c.req.raw, { headers });
    }
    return next();
  });

  // Register Auth/RBAC middleware, API Keys, Signed Client Conversions, Groups, Bonuses,
  // Triggers, Announcements, Emails, Reports/CSV, and Affiliate Portal Self-Service!
  registerExtendedRoutes(app, {
    initRequest,
    boundPortalProgram,
    programsKeptSeparate,
    externalAuthVerifier: options.externalAuthVerifier,
    isDefaultSharedOrg,
    multiTenant: options.multiTenant === true,
    verifyExternalTaxGrant: options.verifyExternalTaxGrant,
    validateShortLinkDestination: options.validateShortLinkDestination,
    validatePartnerSignup: options.validatePartnerSignup,
    delegatedTeamManagement: options.delegatedTeamManagement,
    resolveSdkKeyContext,
    setAuthenticatedActor: (req, actor) => requestActors.set(req, actor),
    getAuthenticatedActor: (req) => requestActors.get(req),
  });
  registerWebhookSourceRoutes(app, { initRequest });
  registerBillingEventRoutes(app, { initRequest });
  registerEventStreamRoutes(app, {
    initRequest,
    getAuthenticatedActor: (req) => requestActors.get(req),
    // Same authentication as the /v1 middleware, with the stream's minimum permission: a revoked
    // or expired key/token, a removed member or a logged-out session no longer authenticates.
    revalidateCredential: async (req) => {
      const { ctx, db, bindings } = await initRequest(req);
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, req);
      if (!secretRes.ok) return null;
      const res = await authenticateMerchantRequest({
        request: req,
        db,
        orgId: ctx.orgId,
        signingSecret: secretRes.secret,
        requiredPermission: "programs:read",
        externalAuthVerifier: options.externalAuthVerifier,
        isDefaultSharedOrg,
      });
      return res.ok ? res.actor : null;
    },
  });
  registerPartnerMessageRoutes(app, { initRequest, authenticatePortalAffiliate, checkRateLimit: checkAuthRateLimit });
  registerPartnerPostbackRoutes(app, { initRequest, authenticatePortalAffiliate, checkRateLimit: checkAuthRateLimit });
  registerPortalLinkStatsRoutes(app, { initRequest, authenticatePortalAffiliate });
  registerPartnerMcpRoutes(app, {
    initRequest,
    authenticatePortalAffiliate,
    getSigningSecret: (req) => options.getBindings(req).SIGNING_SECRET,
    allowTokenMinting: options.partnerMcp?.allowTokenMinting,
    dispatch: async (sub, c) => {
      let execCtx: ExecutionContext | undefined;
      try {
        execCtx = c.executionCtx as ExecutionContext;
      } catch {
        execCtx = undefined;
      }
      if (options.partnerMcp?.dispatch) return options.partnerMcp.dispatch(sub, execCtx);
      return app.fetch(sub, c.env, execCtx);
    },
  });
  registerContestRoutes(app, { initRequest, authenticatePortalAffiliate });
  registerRetainerRoutes(app, { initRequest, authenticatePortalAffiliate });
  registerScreeningRoutes(app, { initRequest, checkRateLimit: checkAuthRateLimit });
  registerSearchRoutes(app, { initRequest, getAuthenticatedActor: (req) => requestActors.get(req) });
  registerIdentifyRoutes(app, { initRequest });
  registerLandingPageRoutes(app, { initRequest, checkRateLimit: checkAuthRateLimit });
  registerTrademarkRoutes(app, { initRequest });
  registerTax1099FilingRoutes(app, { initRequest, authenticatePortalAffiliate, getAuthenticatedActor: (req) => requestActors.get(req) });
  registerPlatformImportRoutes(app, { initRequest, getAuthenticatedActor: (req) => requestActors.get(req) });

  // =========================================================================
  // 1. HEALTH, FIRST-PARTY TRACKING SCRIPT (/t/of.js & /of.js), WEBSOCKET & SHORT LINKS
  // =========================================================================

  app.get("/health", (c) =>
    c.json({ ok: true, service: "openfiliate-engine", timestamp: Date.now() }),
  );
  app.post("/health", (c) =>
    c.json({ ok: true, received: true, service: "openfiliate-engine", timestamp: Date.now() }),
  );

  const trackingScriptBody =
    OF_SCRIPT_MINIFIED ||
    "/* OpenFiliate of.js not built yet — run pnpm --filter @openfiliate/tracking-script build */";
  const trackingScriptEtag = (() => {
    let h = 2166136261;
    for (let i = 0; i < trackingScriptBody.length; i++) {
      h ^= trackingScriptBody.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `W/"ofjs-${trackingScriptBody.length}-${(h >>> 0).toString(16)}"`;
  })();
  const serveTrackingScript = (c: { req: { header: (k: string) => string | undefined } }) => {
    const inm = c.req.header("If-None-Match") ?? "";
    const headers = {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
      ETag: trackingScriptEtag,
      "Access-Control-Allow-Origin": "*",
      "X-Content-Type-Options": "nosniff",
    };
    if (inm && (inm.trim() === "*" || inm.split(",").some((part) => part.trim() === trackingScriptEtag))) {
      return new Response(null, { status: 304, headers });
    }
    return new Response(trackingScriptBody, { status: 200, headers });
  };
  app.get("/t/of.js", serveTrackingScript);
  app.get("/of.js", serveTrackingScript);
  app.get("/_of/of.js", serveTrackingScript);

  // First-Party Reverse-Proxy SDK Alias (`yourdomain.com/_of/sdk/*` -> `/v1/sdk/*`) for 365-day Safari ITP & Ad-Blocker immunity
  app.all("/_of/sdk/*", async (c) => {
    const incoming = new URL(c.req.url);
    incoming.pathname = incoming.pathname.replace(/^\/_of\/sdk\//, "/v1/sdk/");
    const proxied = new Request(incoming.toString(), c.req.raw);
    return app.fetch(proxied, c.env, c.executionCtx);
  });

  // Live feed tickets live in `operation_idempotency` (a short-lived key/value table that is swept
  // by expiry): the key is the SHA-256 of the ticket, never the ticket itself.
  const LIVE_TICKET_SCOPE_PREFIX = "ws_live_ticket:";
  const LIVE_TICKET_TTL_MS = 60_000;
  // `auth` is the issuing request's Authorization header, encrypted, so the credential is checked again
  // when the feed connects (a key revoked inside the ticket's minute can't open it). The row lives at
  // most a minute and is deleted on use. Cookie sessions need nothing stored: the WebSocket sends them.
  type LiveTicketClaims = { orgId: string; programId: string | null; env: "live" | "test" | null; perms: string[]; auth?: string | null };

  app.post("/v1/live/ticket", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const actor = requestActors.get(c.req.raw);
    if (!actor) {
      return c.json({ error: { code: "unauthorized", message: "Sign in or send an API key to open the live feed." } }, 401);
    }
    const ticketSecret = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!ticketSecret.ok) return c.json({ error: { code: ticketSecret.code, message: ticketSecret.message } }, ticketSecret.status);
    const issuingAuth = c.req.header("Authorization")?.trim() || "";
    const now = Date.now();
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const ticket = `wst_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    const orgId = actor.orgId || ctx.orgId;
    const claims: LiveTicketClaims = {
      orgId,
      programId: actor.programId ?? null,
      // An API key only ever sees its own mode; a signed-in user keeps choosing with `?env=`.
      env: actor.actorType === "api_key" ? (actor.envMode === "test" ? "test" : "live") : null,
      perms: eventStreamPermissionsOf(actor),
      auth: issuingAuth ? await encryptField(issuingAuth, ticketSecret.secret, { orgId, purpose: "operation_idempotency.response_json.liveTicketAuth" }) : null,
    };
    await db
      .prepare("DELETE FROM operation_idempotency WHERE scope_key >= ? AND scope_key < ? AND expires_at <= ?")
      .bind(LIVE_TICKET_SCOPE_PREFIX, `${LIVE_TICKET_SCOPE_PREFIX}\uffff`, now)
      .run()
      .catch(() => {});
    await db
      .prepare("INSERT INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(`${LIVE_TICKET_SCOPE_PREFIX}${await sha256Hex(ticket)}`, orgId, JSON.stringify(claims), now, now + LIVE_TICKET_TTL_MS)
      .run();
    c.header("Cache-Control", "no-store");
    return c.json({ ticket, expiresAt: now + LIVE_TICKET_TTL_MS }, 201);
  });

  app.get("/ws/live", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const wsOrigin = c.req.header("Origin");
    if (wsOrigin) {
      try {
        if (new URL(wsOrigin).origin !== new URL(c.req.url).origin) {
          return c.json({ error: { code: "origin_mismatch", message: "Cross-origin WebSocket upgrade forbidden" } }, 403);
        }
      } catch {
        return c.json({ error: { code: "origin_mismatch", message: "Malformed WebSocket Origin header" } }, 403);
      }
    }
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    // Browsers can't set headers on a WebSocket, so the console first gets a one-minute,
    // single-use ticket (POST /v1/live/ticket) and passes that, never its long-lived token, in the URL.
    const qTicket = c.req.query("ticket")?.trim();
    if (qTicket) {
      const ticketKey = `${LIVE_TICKET_SCOPE_PREFIX}${await sha256Hex(qTicket)}`;
      const nowTicket = Date.now();
      const row = await db
        .prepare("SELECT org_id, response_json, expires_at FROM operation_idempotency WHERE scope_key = ? LIMIT 1")
        .bind(ticketKey)
        .first<{ org_id: string; response_json: string; expires_at: number }>()
        .catch(nullIfMissingSchema);
      // Single use: only the request that deletes the row may open the feed.
      const used = row
        ? await db
            .prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND org_id = ?")
            .bind(ticketKey, row.org_id)
            .run()
            .catch(() => null)
        : null;
      let bound: LiveTicketClaims | null = null;
      try {
        bound = row ? (JSON.parse(row.response_json) as LiveTicketClaims) : null;
      } catch {
        bound = null;
      }
      if (!row || !bound || (used?.meta?.changes ?? 0) !== 1 || Number(row.expires_at) <= nowTicket || bound.orgId !== row.org_id) {
        return c.json(
          { error: { code: "invalid_live_ticket", message: "This live feed ticket is invalid, expired or already used. Get a new one from POST /v1/live/ticket." } },
          401,
        );
      }
      // The credential that asked for the ticket must still be valid now (not revoked, expired, removed
      // or logged out), for the same workspace and program; permissions are those it holds now.
      const recheckHdrs = new Headers(c.req.raw.headers);
      recheckHdrs.delete("Authorization");
      if (bound.auth) {
        const plainAuth =
          (await decryptField(bound.auth, secretRes.secret, { orgId: row.org_id, purpose: "operation_idempotency.response_json.liveTicketAuth" })) ?? "";
        if (!plainAuth) {
          return c.json({ error: { code: "invalid_live_ticket", message: "This live feed ticket is invalid. Get a new one from POST /v1/live/ticket." } }, 401);
        }
        recheckHdrs.set("Authorization", plainAuth);
      }
      // Checked against the ticket's own workspace: the WebSocket request carries no workspace header.
      recheckHdrs.set("X-OpenFiliate-Org", bound.orgId);
      if (bound.programId) recheckHdrs.set("X-OpenFiliate-Program", bound.programId);
      const recheck = await authenticateMerchantRequest({
        request: new Request(c.req.url, { method: "GET", headers: recheckHdrs }),
        db,
        orgId: bound.orgId,
        signingSecret: secretRes.secret,
        requiredPermission: "programs:read",
        externalAuthVerifier: options.externalAuthVerifier,
        isDefaultSharedOrg,
      });
      if (!recheck.ok || recheck.actor.orgId !== bound.orgId || (recheck.actor.programId ?? null) !== (bound.programId ?? null)) {
        return c.json(
          { error: { code: "live_ticket_credential_revoked", message: "The sign-in or key behind this live feed ticket is no longer valid. Sign in again." } },
          401,
        );
      }
      // Never more than the credential holds now (a downgraded role or key loses event families).
      const nowPerms = new Set(eventStreamPermissionsOf(recheck.actor));
      bound.perms = (bound.perms ?? []).filter((p) => nowPerms.has(p as never));
      const tHdrs = new Headers(c.req.raw.headers);
      tHdrs.delete(LIVE_FEED_PERMISSIONS_HEADER);
      tHdrs.delete("X-OpenFiliate-Restricted-Program");
      if (bound.programId) tHdrs.set("X-OpenFiliate-Restricted-Program", bound.programId);
      tHdrs.set(LIVE_FEED_PERMISSIONS_HEADER, (bound.perms ?? []).join(","));
      const tUrl = new URL(c.req.url);
      tUrl.searchParams.delete("ticket");
      if (bound.env) tUrl.searchParams.set("env", bound.env);
      return service.getLiveDO(bound.orgId).fetch(new Request(tUrl.toString(), { method: c.req.method, headers: tHdrs }));
    }
    const authRes = await authenticateMerchantRequest({
      request: c.req.raw,
      db,
      orgId: ctx.orgId,
      signingSecret: secretRes.secret,
      requiredPermission: "programs:read",
      externalAuthVerifier: options.externalAuthVerifier,
      isDefaultSharedOrg,
    });
    if (!authRes.ok) {
      return c.json({ error: { code: authRes.code, message: authRes.message } }, authRes.status);
    }
    // An API key only ever sees its own mode, whatever `?env=` asks for.
    const keyEnv = authRes.actor.actorType === "api_key" ? authRes.actor.envMode : undefined;
    const wsHdrs = new Headers(c.req.raw.headers);
    if (authRes.actor.programId) wsHdrs.set("X-OpenFiliate-Restricted-Program", authRes.actor.programId);
    // The feed carries the same details as the event stream: an API key or OAuth token only gets
    // the event types its scopes may read; a signed-in brand user gets the event types their role
    // may read (a developer without ledger:read sees no payout, balance or commission events).
    // Always set here, never taken from the caller's own headers.
    const feedPerms = eventStreamPermissionsOf(authRes.actor);
    wsHdrs.set(LIVE_FEED_PERMISSIONS_HEADER, feedPerms.join(","));
    const wsUrl = new URL(c.req.url);
    if (keyEnv) wsUrl.searchParams.set("env", keyEnv);
    const liveReq = new Request(wsUrl.toString(), { method: c.req.method, headers: wsHdrs });
    return service.getLiveDO(authRes.actor.orgId || ctx.orgId).fetch(liveReq);
  });

  // Creator vanity promo link: `go.brand.com/c/MAYA20` (short-link domains rewrite clean paths to
  // `/r/...`, so `/r/c/:code` is the same route). It only ever redirects to the code's own program
  // landing URL with `?promo=CODE` (no caller-supplied destination, so no open redirect), and with the
  // code only while it is active and unexpired and its partner is active. of.js on the landing page
  // validates the code, stores it and pre-fills checkout, so a later purchase is credited even if
  // the buyer never retypes it.
  const handleVanityPromo = async (c: Context) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const code = normalizeCouponCode(c.req.param("code") ?? "");
    const gatewayCtx = options.resolveGatewayDomainContext
      ? await options.resolveGatewayDomainContext(c.req.raw)
      : null;
    // `/c/<programId>/<CODE>` is the form for shared short domains (e.g. go.openfiliate.com), where
    // codes of different workspaces can collide: the globally unique program id picks the program,
    // and the redirect still only goes to that program's own landing URL.
    const pathProgramId = c.req.param("program")?.trim() || null;
    // Without a program in the path, a domain given to one program only opens that program's codes. A path that
    // names another program of the workspace still opens: links were once made on any brand's domain.
    const domainProgramId = pathProgramId ?? (gatewayCtx?.domainProgramId?.trim() || null);
    const scopeToOrg = !pathProgramId || Boolean(c.req.header("X-OpenFiliate-Org")) || !isDefaultSharedOrg(ctx.orgId);
    const now = Date.now();
    const rows =
      code.length >= 3 && code.length <= 24
        ? (await db
            .prepare(
              `SELECT c.code, c.buyer_discount_label, p.id AS program_id, p.name AS program_name, p.primary_landing_url,
                      p.ios_app_store_url, p.android_play_store_url, p.branding_json, a.display_name AS partner_name, a.referral_handle,
                      CASE WHEN c.status = 'active' AND (c.expires_at IS NULL OR c.expires_at >= ?)
                             AND a.status = 'active' AND p.status = 'active' THEN 1 ELSE 0 END AS usable
               FROM coupons c
               JOIN programs p ON p.id = c.program_id
               JOIN affiliates a ON a.id = c.affiliate_id
               WHERE (? = 0 OR c.org_id = ?) AND c.env_mode = 'live' AND c.code = ? AND (? IS NULL OR c.program_id = ?)
                 AND COALESCE(c.is_safelink, 0) = 0
               ORDER BY usable DESC
               LIMIT 2`,
            )
            .bind(now, scopeToOrg ? 1 : 0, ctx.orgId, code, domainProgramId, domainProgramId)
            .all<{
              code: string;
              buyer_discount_label: string | null;
              program_id: string;
              program_name: string;
              primary_landing_url: string;
              ios_app_store_url: string | null;
              android_play_store_url: string | null;
              branding_json: string | null;
              partner_name: string;
              referral_handle: string;
              usable: number;
            }>()).results
        : [];
    // The same code working in two brands (made before codes were unique in a workspace): a domain that isn't
    // bound to either can't say whose shop was meant, so it opens neither.
    const row = rows[1]?.usable && rows[1].program_id !== rows[0]!.program_id ? null : (rows[0] ?? null);
    const safe = row ? isSafePublicHttpUrl(row.primary_landing_url, { allowLocalhost: true }) : null;
    c.header("X-Robots-Tag", "noindex, nofollow");
    c.header("Cache-Control", "no-store");
    if (!row || !safe?.ok) {
      const fallback = gatewayCtx?.verifiedNotFoundRedirectUrl?.trim();
      const safeFallback = fallback ? isSafePublicHttpUrl(fallback, { allowLocalhost: true }) : null;
      if (safeFallback?.ok) return c.redirect(safeFallback.url.toString(), 302);
      return linkNotFound(c, { code: "promo_code_not_found", message: "This promo code is not active" });
    }
    // The code ended, but the shopper still wants the shop: its page without the code, credited to nobody.
    if (!row.usable) return c.redirect(safe.url.toString(), 302);
    // An app store ignores `?promo=`: show the code to copy first, as short links to a store do.
    if (appStoreOf(row.primary_landing_url)) {
      const guard = await db
        .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?")
        .bind(row.program_id)
        .first<{ default_locale: string | null; i18n_overrides_json: string | null }>()
        .catch(() => null);
      return renderCodePage(c, {
        programName: row.program_name,
        partnerName: row.partner_name,
        code: row.code,
        offer: row.buyer_discount_label,
        stores: storeLinksFor(
          c.req.header("User-Agent") ?? "",
          { ios: row.ios_app_store_url, android: row.android_play_store_url, fallback: row.primary_landing_url },
          { via: row.referral_handle, promo: row.code, ...subIdsOf(new URL(c.req.url)) },
        ),
        brandingJson: row.branding_json,
        guard,
      });
    }
    const dest = safe.url;
    // Keep campaign tags (utm_*, sub1..sub5) from the creator's link; never let them override the code.
    new URL(c.req.url).searchParams.forEach((v, k) => {
      if (/^(utm_[a-z]+|sub[1-5])$/.test(k) && !dest.searchParams.has(k)) dest.searchParams.set(k, v);
    });
    dest.searchParams.set("promo", row.code);
    return c.redirect(dest.toString(), 302);
  };
  app.get("/c/:code", handleVanityPromo);
  app.get("/r/c/:code", handleVanityPromo);
  app.get("/c/:program/:code", handleVanityPromo);
  app.get("/r/c/:program/:code", handleVanityPromo);

  // Ultra-fast Edge Short-Link Redirect OR Mobile Web-to-App Copy-Code Bridge
  app.get("/r/:slug", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const slug = c.req.param("slug");
    const hasExplicitOrg = Boolean(c.req.header("X-OpenFiliate-Org"));
    const gatewayCtx = options.resolveGatewayDomainContext
      ? await options.resolveGatewayDomainContext(c.req.raw)
      : null;
    const domainProgramId = gatewayCtx?.domainProgramId?.trim() ?? "";
    const verifiedNotFoundUrl = gatewayCtx?.verifiedNotFoundRedirectUrl?.trim() ?? "";

    type ResolvedLinkRow = {
      id: string;
      org_id: string;
      program_id: string;
      affiliate_id: string;
      destination_url: string;
      link_mode: "direct" | "web_to_app_bridge" | "safelink";
      default_sub1: string | null;
      primary_landing_url: string;
      cookie_window_days: number;
      attribution_model: "last_touch" | "first_touch";
      consent_policy?: string | null;
      site_links_only: number;
      program_name: string;
      program_status: string;
      ios_app_store_url: string | null;
      android_play_store_url: string | null;
      branding_json: string;
      referral_handle: string;
      affiliate_name: string;
      affiliate_status: string;
      affiliate_env_mode: "live" | "test";
    };

    let link: ResolvedLinkRow | null = null;
    if (domainProgramId) {
      link = await db
        .prepare(
          `SELECT l.*, p.primary_landing_url, p.cookie_window_days, p.attribution_model, p.consent_policy, p.site_links_only, p.name as program_name,
                  p.status as program_status, p.ios_app_store_url, p.android_play_store_url, p.branding_json,
                  a.referral_handle, a.display_name as affiliate_name, a.status as affiliate_status, a.env_mode as affiliate_env_mode
           FROM referral_links l
           JOIN programs p ON p.id = l.program_id
           JOIN affiliates a ON a.id = l.affiliate_id
           WHERE l.org_id = ? AND l.program_id = ? AND l.short_slug = ?`,
        )
        .bind(ctx.orgId, domainProgramId, slug)
        .first<ResolvedLinkRow>();
    }

    // The domain's own program goes first. A slug of another brand in the same workspace still opens that brand's
    // page: links used to be made on any of the workspace's domains, and the ones already shared must keep working.
    // Not on the domain of a program that uses site links only: it has no short links at all.
    const domainLinksOff = !link && domainProgramId ? await shortLinksOff(db, domainProgramId) : false;
    if (!link && !domainLinksOff) {
      link = await db
        .prepare(
          `SELECT l.*, p.primary_landing_url, p.cookie_window_days, p.attribution_model, p.consent_policy, p.site_links_only, p.name as program_name,
                  p.status as program_status, p.ios_app_store_url, p.android_play_store_url, p.branding_json,
                  a.referral_handle, a.display_name as affiliate_name, a.status as affiliate_status, a.env_mode as affiliate_env_mode
           FROM referral_links l
           JOIN programs p ON p.id = l.program_id
           JOIN affiliates a ON a.id = l.affiliate_id
           WHERE l.org_id = ? AND l.short_slug = ?`,
        )
        .bind(ctx.orgId, slug)
        .first<ResolvedLinkRow>();
    }

    if (!link && !domainProgramId && !hasExplicitOrg && isDefaultSharedOrg(ctx.orgId)) {
      link = await db
        .prepare(
          `SELECT l.*, p.primary_landing_url, p.cookie_window_days, p.attribution_model, p.consent_policy, p.site_links_only, p.name as program_name,
                  p.status as program_status, p.ios_app_store_url, p.android_play_store_url, p.branding_json,
                  a.referral_handle, a.display_name as affiliate_name, a.status as affiliate_status, a.env_mode as affiliate_env_mode
           FROM referral_links l
           JOIN programs p ON p.id = l.program_id
           JOIN affiliates a ON a.id = l.affiliate_id
           WHERE l.short_slug = ?
             -- A slug its first registrant retired stays dead on the shared domain: otherwise deleting
             -- that link would hand its traffic to another workspace's newer link. A retirement only
             -- hides links created after the retired one, so a later registrant creating and deleting
             -- the same slug can't take down the older live link. (Rows from before link_created_at
             -- existed are treated as the first registrant's.) Times are when each link TOOK the slug
             -- (slug_registered_at, set on create and rename), so renaming an old link onto a slug
             -- doesn't make it the first registrant. A deleted workspace's tombstones expire.
             AND NOT EXISTS (
               SELECT 1 FROM retired_short_slugs r
               WHERE r.short_slug = l.short_slug
                 AND (r.link_created_at IS NULL OR r.link_created_at <= COALESCE(l.slug_registered_at, l.created_at))
                 AND (r.expires_at IS NULL OR r.expires_at > ?)
             )
           -- First registrant keeps a slug on the shared short domain. Resolving to the NEWEST row
           -- let any other workspace take over an existing slug simply by creating the same one.
           ORDER BY COALESCE(l.slug_registered_at, l.created_at) ASC, l.created_at ASC LIMIT 1`,
        )
        .bind(slug, Date.now())
        .first<ResolvedLinkRow>();
    }

    // A link made before its program chose site links only.
    if (link?.site_links_only) link = null;
    if (!link) {
      if (verifiedNotFoundUrl) {
        const safeFallback = isSafePublicHttpUrl(verifiedNotFoundUrl, { allowLocalhost: true });
        if (safeFallback.ok) {
          const parsedFallback = safeFallback.url;
          const incomingUrl = new URL(c.req.url);
          incomingUrl.searchParams.forEach((v, k) => {
            if (!parsedFallback.searchParams.has(k)) parsedFallback.searchParams.set(k, v);
          });
          return new Response(null, {
            status: 302,
            headers: {
              Location: parsedFallback.toString(),
              "X-Robots-Tag": "noindex, nofollow",
              "Cache-Control": "no-store",
            },
          });
        }
      }
      c.header("X-Robots-Tag", "noindex, nofollow");
      return linkNotFound(c, { code: "link_not_found", message: "Referral link not found" });
    }
    const effectiveOrgId = link.org_id || ctx.orgId;
    const linkEnvMode: "live" | "test" = link.affiliate_env_mode === "test" ? "test" : "live";
    let effectiveCtx = ctx;
    if (effectiveOrgId !== ctx.orgId) {
      const scopedHeaders = new Headers(c.req.raw.headers);
      scopedHeaders.set("X-OpenFiliate-Org", effectiveOrgId);
      effectiveCtx = await ports.tenant.resolveFromRequest(new Request(c.req.url, { headers: scopedHeaders }));
    }

    if (effectiveCtx.visitorSurfacesDisabled) {
      c.header("X-Robots-Tag", "noindex, nofollow");
      c.header("Cache-Control", "no-store");
      return c.json({ error: { code: "link_not_active", message: "This referral link isn't active yet" } }, 404);
    }

    const resolveSafeFallbackDest = (): string | null => {
      // A partner banned for fraud no longer decides where their links lead.
      const rawTarget = link.affiliate_status === "banned_fraud" ? link.primary_landing_url : link.destination_url || link.primary_landing_url;
      try {
        const parsed = new URL(rawTarget);
        return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
      } catch {
        return null;
      }
    };

    // Non-destructive safe redirect: preserve deep-link destination_url without setting attribution cookies when inactive!
    if (
      effectiveCtx.billingStatus === "suspended" ||
      effectiveCtx.billingStatus === "canceled" ||
      link.affiliate_status !== "active" ||
      link.program_status !== "active"
    ) {
      const safeTarget = resolveSafeFallbackDest();
      if (!safeTarget) {
        return c.json({ error: { code: "invalid_destination_url", message: "Link destination must use HTTP/HTTPS" } }, 400);
      }
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.redirect(safeTarget, 302);
    }

    const now = Date.now();
    const clickId = createId("clk", now);
    const expiresAt = now + link.cookie_window_days * 86_400_000;
    const url = new URL(c.req.url);
    const subParam = (k: string) => capTrackingField(url.searchParams.get(k));
    const sub1 = subParam("sub1") ?? link.default_sub1;
    const sub2 = subParam("sub2");
    const sub3 = subParam("sub3");
    const sub4 = subParam("sub4");
    const sub5 = subParam("sub5");
    // Privacy by default (consent_policy "auto"): an EEA / UK / Swiss visitor hasn't been asked yet. Nothing
    // about the visit is stored here; the site reports it once its consent banner says yes.
    const askFirst = link.consent_policy === "auto" && visitorNeedsConsent(c.req.header("cf-ipcountry"));
    const countryCode = askFirst ? null : (c.req.header("cf-ipcountry") ?? null);
    const ipSubnet = extractIpSubnet(c.req.header("cf-connecting-ip"));
    // The request address lets the shipped local-dev secret work on localhost only (never in production).
    const ipHashSecret = resolveVerifiedSigningSecret(bindings.SIGNING_SECRET, { requestUrl: c.req.url });
    const ipSubnetHash = ipSubnet ? await hmacSha256Hex(ipHashSecret, `ip_subnet:${effectiveOrgId}:${ipSubnet}`) : null;
    const ua = c.req.header("User-Agent") ?? "";
    const isBotPreview =
      /Slackbot|Twitterbot|Discordbot|TelegramBot|WhatsApp|facebookexternalhit|LinkedInBot|Googlebot|bingbot|AhrefsBot|SemrushBot/i.test(
        ua,
      );
    const deviceOs = /iPhone|iPad|iOS/i.test(ua)
      ? "iOS"
      : /Android/i.test(ua)
        ? "Android"
        : /Mac/i.test(ua)
          ? "macOS"
          : "Other";

    let refHost: string | null = null;
    try {
      const rawRef = askFirst ? null : c.req.header("Referer");
      if (rawRef) refHost = new URL(rawRef).hostname;
    } catch {
      refHost = null;
    }

    // Click flooding: past a per-network ceiling the visitor is still redirected (never break a real
    // link), but the click is not stored or credited. Inflated click counts distort EPC, partner
    // rankings and click-based fraud signals.
    const overClickCeiling =
      !isBotPreview && Boolean(ipSubnetHash) &&
      !(await checkAuthRateLimit(db, `link_click:${effectiveOrgId}:${ipSubnetHash}`, 120, 300_000));
    if (isBotPreview || overClickCeiling) {
      await ports.telemetry.recordClick({
        orgId: effectiveOrgId,
        programId: link.program_id,
        envMode: linkEnvMode,
        eventType: "bot_filtered",
        affiliateId: link.affiliate_id,
        linkOrCouponId: link.id,
        sub1: sub1 ?? undefined,
        countryCode: countryCode ?? undefined,
        deviceOs: askFirst ? undefined : deviceOs,
        referrerDomain: refHost ?? undefined,
        isUniqueVisitor: false,
      });
      const safeBotTarget = resolveSafeFallbackDest();
      if (!safeBotTarget) {
        return c.json({ error: { code: "invalid_destination_url", message: "Link destination must use HTTP/HTTPS" } }, 400);
      }
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.redirect(safeBotTarget, 302);
    }

    const recordVisit = async () => {
      // Deduplicate unique visitors per (affiliate, ip_subnet_hash, UTC day)
      let isUniqueVisitor = true;
      if (ipSubnetHash) {
        const dayStartMs = Math.floor(now / 86_400_000) * 86_400_000;
        const seenToday = await db
          .prepare(
            "SELECT id FROM attributed_clicks WHERE org_id = ? AND program_id = ? AND env_mode = ? AND affiliate_id = ? AND ip_subnet_hash = ? AND clicked_at >= ? LIMIT 1",
          )
          .bind(effectiveOrgId, link.program_id, linkEnvMode, link.affiliate_id, ipSubnetHash, dayStartMs)
          .first<{ id: string }>();
        isUniqueVisitor = !seenToday;
      }

      // Persist incoming request URL query params on landing_url so paid-search brand bidding (gclid, msclkid, utm_*) is caught!
      const page = link.destination_url.split("#", 1)[0]!;
      const storedLandingUrl = clickLandingUrl(url.search ? `${page}${page.includes("?") ? "&" : "?"}${url.search.slice(1)}` : page);

      // Campaign tags come from the visitor's link first, then the destination's own tags. Device is a
      // coarse class (never the user agent itself).
      const campaign = extractUtmTags(url.searchParams, link.destination_url);
      const device = classifyDevice(ua, { mobile: c.req.header("Sec-CH-UA-Mobile"), platform: c.req.header("Sec-CH-UA-Platform") });
      await db
        .prepare(
          `INSERT INTO attributed_clicks
           (id, org_id, program_id, env_mode, affiliate_id, link_id, sub1, sub2, sub3, sub4, sub5, landing_url, referrer_domain, country_code, ip_subnet_hash, clicked_at, expires_at,
            utm_source, utm_medium, utm_campaign, utm_content, utm_term, device_type, device_os, channel, channel_rules_version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          clickId,
          effectiveOrgId,
          link.program_id,
          linkEnvMode,
          link.affiliate_id,
          link.id,
          sub1,
          sub2,
          sub3,
          sub4,
          sub5,
          storedLandingUrl,
          refHost,
          countryCode,
          ipSubnetHash,
          now,
          expiresAt,
          campaign.utmSource,
          campaign.utmMedium,
          campaign.utmCampaign,
          campaign.utmContent,
          campaign.utmTerm,
          device.type,
          device.os,
          classifyTrafficChannel({ utmSource: campaign.utmSource, utmMedium: campaign.utmMedium, utmCampaign: campaign.utmCampaign, referrerDomain: refHost }),
          CHANNEL_RULES_VERSION,
        )
        .run();

      await ports.telemetry.recordClick({
        orgId: effectiveOrgId,
        programId: link.program_id,
        envMode: linkEnvMode,
        eventType: "click",
        affiliateId: link.affiliate_id,
        linkOrCouponId: link.id,
        sub1: sub1 ?? undefined,
        sub2: sub2 ?? undefined,
        countryCode: countryCode ?? undefined,
        deviceOs,
        referrerDomain: refHost ?? undefined,
        isUniqueVisitor,
      });

      await service.getLiveDO(effectiveOrgId).broadcastEvent({
        id: createId("evt", now),
        type: "click.recorded",
        envMode: linkEnvMode,
        programId: link.program_id,
        timestamp: now,
        summary: `Short-link click /r/${slug} (@${link.referral_handle})`,
        payload: { clickId, slug, affiliateId: link.affiliate_id, mode: link.link_mode, referralHandle: link.referral_handle },
      });
    };
    // A number on the link, without a word about who came. The report after a yes takes it back (see the click ingest).
    if (askFirst) await db.prepare("UPDATE referral_links SET archived_clicks = archived_clicks + 1 WHERE id = ? AND +org_id = ?").bind(link.id, effectiveOrgId).run();
    else await recordVisit();

    // Flow M4: Privacy-Safe Branded Web-to-App Interstitial ("Copy ALEX20 & Download App") — Localized End-to-End!
    if (link.link_mode === "web_to_app_bridge") {
      const [coupon, guard] = await Promise.all([
        db
          .prepare(
            `SELECT code, buyer_discount_label FROM coupons WHERE +org_id = ? AND affiliate_id = ? AND status = 'active' AND COALESCE(is_safelink, 0) = 0 AND ${USABLE_COUPON_SQL} ORDER BY created_at ASC LIMIT 1`,
          )
          .bind(effectiveOrgId, link.affiliate_id, now)
          .first<{ code: string; buyer_discount_label: string | null }>(),
        db
          .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?")
          .bind(link.program_id)
          .first<{ default_locale?: string | null; i18n_overrides_json?: string | null }>()
          .catch(() => null),
      ]);
      return renderCodePage(c, {
        programName: link.program_name,
        partnerName: link.affiliate_name,
        code: coupon?.code ?? null,
        offer: coupon?.buyer_discount_label ?? null,
        stores: storeLinksFor(
          ua,
          { ios: link.ios_app_store_url, android: link.android_play_store_url, fallback: link.destination_url },
          { via: link.referral_handle, of_cid: askFirst ? null : clickId, promo: coupon?.code ?? null, ...subIdsOf(url) },
        ),
        brandingJson: link.branding_json,
        guard,
      });
    }

    let dest: URL;
    try {
      dest = new URL(link.destination_url);
      if (dest.protocol !== "https:" && dest.protocol !== "http:") {
        return c.json({ error: { code: "invalid_destination_url", message: "Link destination must use HTTP/HTTPS" } }, 400);
      }
    } catch {
      return c.json({ error: { code: "invalid_destination_url", message: "Malformed link destination URL" } }, 400);
    }
    // Preserve all incoming query parameters (promo, sub2..sub5, utm_*, gclid, deep-link params) without clobbering destination defaults
    url.searchParams.forEach((v, k) => {
      if (!dest.searchParams.has(k)) {
        dest.searchParams.set(k, v);
      }
    });
    dest.searchParams.set("via", link.referral_handle);
    if (askFirst) {
      // The script waits for the site's consent banner, then reports the visit for this link.
      dest.searchParams.delete("of_cid");
      dest.searchParams.set("of_c", "1");
      dest.searchParams.set("of_l", link.id);
    } else dest.searchParams.set("of_cid", clickId);
    // of.js stores the click for the program's cookie window and follows its attribution model
    // (first touch keeps an earlier click), unless the site's script tag sets data-attribution.
    dest.searchParams.set("of_w", String(link.cookie_window_days));
    dest.searchParams.set("of_m", link.attribution_model === "first_touch" ? "first" : "last");
    if (sub1) dest.searchParams.set("sub1", sub1);

    // Social Snowball-style SafeLinks: dynamically mint a single-use 24h shopper code per click to defeat Honey/RetailMeNot scrapers!
    if (link.link_mode === "safelink" && !dest.searchParams.has("promo")) {
      const ipAllowed = await checkAuthRateLimit(
        db,
        `r_safelink:${effectiveOrgId}:${ipSubnet ?? "anon"}`,
        20,
        300_000,
      );
      const parentCpn = ipAllowed
        ? await db
            .prepare(
              `SELECT * FROM coupons WHERE +org_id = ? AND affiliate_id = ? AND is_safelink = 0 AND status = 'active' AND ${USABLE_COUPON_SQL} ORDER BY created_at ASC LIMIT 1`,
            )
            .bind(effectiveOrgId, link.affiliate_id, now)
            .first<CouponRow>()
        : null;
      // Guard against bot-driven coupon spam: cap unredeemed SafeLink mints per partner at 30 per 5-minute window
      const recentSafeCount = ipAllowed
        ? await db
            .prepare(
              "SELECT COUNT(*) as cnt FROM coupons WHERE org_id = ? AND affiliate_id = ? AND is_safelink = 1 AND redeemed_count = 0 AND created_at >= ?",
            )
            .bind(effectiveOrgId, link.affiliate_id, now - 300_000)
            .first<{ cnt: number }>()
        : { cnt: 999 };
      if (ipAllowed && (recentSafeCount?.cnt ?? 0) < 30) {
        const handlePrefix = link.referral_handle.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "SAFE";
        const dynamicCode = `SFL${handlePrefix}${createId("sfl", now).slice(-6).toUpperCase()}`;
        try {
          const minted = await service.createAndSyncCoupon(
            db,
            { ...effectiveCtx, orgId: effectiveOrgId, envMode: linkEnvMode },
            {
              programId: link.program_id,
              affiliateId: link.affiliate_id,
              code: dynamicCode,
              buyerDiscountLabel: parentCpn?.buyer_discount_label ?? "Partner Exclusive Offer",
              commissionOverrideBps: parentCpn?.commission_override_bps ?? null,
              maxRedemptions: 1,
              newCustomersOnly: parentCpn ? parentCpn.new_customers_only === 1 : true,
              expiresAt: Math.min(now + 86_400_000, parentCpn?.expires_at ?? Number.MAX_SAFE_INTEGER),
              isSafelink: true,
              parentCouponId: parentCpn?.id ?? null,
              skipStripeSync: false,
            },
          );
          dest.searchParams.set("promo", minted.code);
        } catch {
          // Fallback cleanly to click redirect if coupon minting races
        }
      }
    }

    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.redirect(dest.toString(), 302);
  });

  // =========================================================================
  // 2. SDK EDGE INGEST ENDPOINTS (`of_pk_*` Publishable Key)
  // =========================================================================

  const handleSdkClickIngest = async (c: {
    req: { raw: Request; header: (k: string) => string | undefined; json: () => Promise<unknown> };
    json: (data: unknown, status?: 200 | 400 | 401 | 403 | 404 | 429) => Response;
  }) => {
    const { ctx: baseCtx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const body = capTrackingFields((await (c.req.json() as Promise<Record<string, unknown>>).catch(() => ({}))) as {
      programId?: string;
      handle?: string;
      isLegacyTap?: boolean;
      landingUrl?: string;
      referrer?: string | null;
      sub1?: string | null;
      sub2?: string | null;
      sub3?: string | null;
      sub4?: string | null;
      sub5?: string | null;
      previousClickId?: string | null;
      /** The visitor agreed: needed to report a visit whose address says to ask first (`of_c=1`). */
      consent?: boolean;
      userAgent?: string | null;
      /** Server-forwarded clicks: the visitor's country (ISO alpha-2) for the consent policy. */
      visitorCountry?: string | null;
    });
    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) {
      return c.json({ error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    }
    const ctx = sdkAuth.ctx;
    const effectiveProgramId = sdkAuth.programId ?? body.programId ?? null;
    const clickRateIp = extractIpSubnet(c.req.header("cf-connecting-ip"));
    if (clickRateIp && sdkAuth.keyType !== "secret") {
      if (!(await checkAuthRateLimit(db, `sdk_click:${ctx.orgId}:${clickRateIp}`, 120, 300_000))) {
        return c.json({ error: { code: "rate_limited", message: "Too many click events from this network" } }, 429);
      }
    }

    const handle = String(body.handle ?? "").trim();
    if (!handle) {
      return c.json({ error: { code: "missing_handle", message: "Referral handle is required" } }, 400);
    }

    // Resolve either modern referral_handle OR legacy Tapfiliate `external_legacy_id` (?tap_s=...)
    type ClickPartnerRow = AffiliateRow & {
      cookie_window_days: number;
      attribution_model: "last_touch" | "first_touch";
      prog_id: string;
      program_status: string;
    };
    const handleRows = await db
      .prepare(
        `SELECT a.*, p.cookie_window_days, p.attribution_model, p.consent_policy, p.id as prog_id, p.status as program_status
         FROM affiliates a
         JOIN programs p ON p.id = a.program_id
         WHERE +a.org_id = ? AND +a.env_mode = ? AND a.status = 'active'
           AND (? IS NULL OR a.program_id = ?)
           AND (LOWER(a.referral_handle) = LOWER(?) OR a.external_legacy_id = ?)
         ORDER BY CASE WHEN p.status = 'active' THEN 0 ELSE 1 END,
                  CASE WHEN LOWER(a.referral_handle) = LOWER(?) THEN 0 ELSE 1 END,
                  a.created_at DESC
         LIMIT 50`,
      )
      .bind(ctx.orgId, ctx.envMode, effectiveProgramId, effectiveProgramId, handle, handle, handle)
      .all<ClickPartnerRow>();
    const activeRows = handleRows.results.filter((r) => r.program_status === "active");
    const { row: aff, problem: affProblem } = await rowOfOneProgram(
      db,
      ctx.orgId,
      activeRows.length > 0 ? activeRows : handleRows.results.slice(0, 1),
      sdkCallSite(c.req.raw, body.landingUrl),
    );
    if (affProblem) return c.json({ error: affProblem.error }, affProblem.status);

    if (!aff) {
      if (effectiveProgramId) {
        const progCheck = await db
          .prepare("SELECT status FROM programs WHERE id = ? AND org_id = ?")
          .bind(effectiveProgramId, ctx.orgId)
          .first<{ status: string }>();
        if (progCheck && progCheck.status !== "active") {
          return c.json({ error: { code: "program_inactive", message: "Referral program is paused or archived" } }, 403);
        }
      }
      return c.json({ error: { code: "affiliate_not_found", message: "No active affiliate found" } }, 404);
    }
    if (aff.program_status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Referral program is paused or archived" } }, 403);
    }

    const now = Date.now();
    const expiresAt = now + aff.cookie_window_days * 86_400_000;
    const isSecretKeyS2s = sdkAuth.keyType === "secret";
    // A server's own location says nothing about its visitor: with a secret key only the body counts.
    const countryCode = isSecretKeyS2s ? statedCountryCode(body.visitorCountry) : (c.req.header("cf-ipcountry") ?? null);
    const forwardedIp = isSecretKeyS2s ? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() : undefined;
    const ipSubnet = extractIpSubnet(forwardedIp || c.req.header("cf-connecting-ip"));
    // The request address lets the shipped local-dev secret work on localhost only (never in production).
    const ipHashSecret = resolveVerifiedSigningSecret(bindings.SIGNING_SECRET, { requestUrl: c.req.raw.url });
    const ipSubnetHash = ipSubnet ? await hmacSha256Hex(ipHashSecret, `ip_subnet:${ctx.orgId}:${ipSubnet}`) : null;
    const activeCoupon = await db
      .prepare(
        `SELECT code, buyer_discount_label FROM coupons WHERE +org_id = ? AND affiliate_id = ? AND status = 'active' AND COALESCE(is_safelink, 0) = 0 AND ${USABLE_COUPON_SQL} ORDER BY created_at ASC LIMIT 1`,
      )
      .bind(ctx.orgId, aff.id, now)
      .first<{ code: string; buyer_discount_label: string | null }>();
    const answer = (clickId: string | null, consentRequired: boolean) =>
      c.json({
        clickId,
        cookieWindowDays: aff.cookie_window_days,
        attributionModel: aff.attribution_model,
        ...(consentRequired ? { consentRequired: true } : {}),
        affiliateId: aff.id,
        banner: {
          affiliateName: aff.display_name,
          couponCode: activeCoupon?.code ?? null,
          discountLabel: activeCoupon?.buyer_discount_label ?? null,
        },
      });
    const marks = readLinkMarks(body.landingUrl);
    const agreed = body.consent === true;
    // The short link that brought this visitor said to ask first, and nobody says they agreed: nothing is stored.
    if (marks.askFirst && !agreed) return answer(null, true);
    const fromAddress = (...names: string[]) => capTrackingField(names.map((k) => marks.params.get(k)).find(Boolean) ?? null);
    const subs = [
      body.sub1 ?? fromAddress("sub1", "tm_subid1"),
      body.sub2 ?? fromAddress("sub2", "tm_subid2"),
      body.sub3 ?? fromAddress("sub3"),
      body.sub4 ?? fromAddress("sub4"),
      body.sub5 ?? fromAddress("sub5"),
    ] as const;
    const link = await askedFirstLink(db, { orgId: ctx.orgId, affiliateId: aff.id, landingUrl: body.landingUrl });
    const landingUrl = clickLandingUrl(body.landingUrl);
    // The same page load reported twice (a Shopify web pixel and the theme embed both see `?ref=`) stays one click.
    const duplicateOf = await findRecentDuplicateClick(db, {
      orgId: ctx.orgId,
      programId: aff.prog_id,
      envMode: ctx.envMode,
      affiliateId: aff.id,
      landingUrl,
      ipSubnetHash,
      now,
    });
    const clickId = duplicateOf ?? createId("clk", now);
    let refDomain: string | null = null;
    try {
      if (body.referrer) refDomain = new URL(body.referrer).hostname;
    } catch {
      refDomain = body.referrer ?? null;
    }

    let isUniqueVisitor = true;
    if (ipSubnetHash) {
      const dayStartMs = Math.floor(now / 86_400_000) * 86_400_000;
      const seenToday = await db
        .prepare(
          "SELECT id FROM attributed_clicks WHERE org_id = ? AND program_id = ? AND env_mode = ? AND affiliate_id = ? AND ip_subnet_hash = ? AND clicked_at >= ? LIMIT 1",
        )
        .bind(ctx.orgId, aff.prog_id, ctx.envMode, aff.id, ipSubnetHash, dayStartMs)
        .first<{ id: string }>();
      isUniqueVisitor = !seenToday;
    }

    const campaign = extractUtmTags(body.landingUrl ?? null);
    // Browser calls carry the visitor's own user agent; a server forwarding a click may pass it as userAgent.
    const device = classifyDevice(isSecretKeyS2s ? (typeof body.userAgent === "string" ? body.userAgent : null) : c.req.header("User-Agent"), {
      mobile: isSecretKeyS2s ? null : c.req.header("Sec-CH-UA-Mobile"),
      platform: isSecretKeyS2s ? null : c.req.header("Sec-CH-UA-Platform"),
    });
    // The click this browser had before (the tracking script sends it): links a visitor's clicks into one path.
    const prevId = typeof body.previousClickId === "string" && /^[\w-]{4,64}$/.test(body.previousClickId) ? body.previousClickId : null;
    const previousClickId = prevId
      ? ((
          await db
            .prepare("SELECT id FROM attributed_clicks WHERE id = ? AND org_id = ? AND env_mode = ? AND clicked_at <= ? LIMIT 1")
            .bind(prevId, ctx.orgId, ctx.envMode, now)
            .first<{ id: string }>()
            .catch(() => null)
        )?.id ?? null)
      : null;
    if (!duplicateOf) await db
      .prepare(
        `INSERT INTO attributed_clicks
         (id, org_id, program_id, env_mode, affiliate_id, link_id, sub1, sub2, sub3, sub4, sub5, landing_url, referrer_domain, country_code, ip_subnet_hash, clicked_at, expires_at,
          utm_source, utm_medium, utm_campaign, utm_content, utm_term, device_type, device_os, previous_click_id, channel, channel_rules_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        clickId,
        ctx.orgId,
        aff.prog_id,
        ctx.envMode,
        aff.id,
        link?.id ?? null,
        ...subs,
        landingUrl,
        refDomain,
        countryCode,
        ipSubnetHash,
        now,
        expiresAt,
        campaign.utmSource,
        campaign.utmMedium,
        campaign.utmCampaign,
        campaign.utmContent,
        campaign.utmTerm,
        device.type,
        device.os,
        previousClickId,
        classifyTrafficChannel({ utmSource: campaign.utmSource, utmMedium: campaign.utmMedium, utmCampaign: campaign.utmCampaign, referrerDomain: refDomain }),
        CHANNEL_RULES_VERSION,
      )
      .run();

    if (!duplicateOf) await link?.countsItself();

    if (!duplicateOf) await ports.telemetry.recordClick({
      orgId: ctx.orgId,
      programId: aff.prog_id,
      envMode: ctx.envMode,
      eventType: "click",
      affiliateId: aff.id,
      linkOrCouponId: aff.referral_handle,
      sub1: subs[0] ?? undefined,
      sub2: subs[1] ?? undefined,
      countryCode: countryCode ?? undefined,
      referrerDomain: refDomain ?? undefined,
      isUniqueVisitor,
    });

    if (!duplicateOf) await service.getLiveDO(ctx.orgId).broadcastEvent({
      id: createId("evt", now),
      type: "click.recorded",
      envMode: ctx.envMode,
      programId: aff.prog_id,
      timestamp: now,
      summary: `Web click tracked for @${aff.referral_handle}${body.isLegacyTap || marks.params.get("tap_s") ? " (Tapfiliate legacy alias!)" : ""}`,
      payload: { clickId, affiliateId: aff.id, sub1: subs[0], referralHandle: aff.referral_handle },
    });

    // Privacy by default (consent_policy "auto"): this visitor's browser stores nothing until consent.
    // A server forwarding the click (secret key) says where the visitor is with visitorCountry.
    return answer(clickId, !agreed && (aff as { consent_policy?: string | null }).consent_policy === "auto" && visitorNeedsConsent(countryCode));
  };

  app.post("/v1/sdk/clicks", (c) => handleSdkClickIngest(c));
  app.post("/v1/sdk/click", (c) => handleSdkClickIngest(c));

  // of.js asks once whether a click id it read from the landing URL (/r's ?of_cid) is a real, unexpired
  // click of this org/env (and program, for program-scoped keys). Only the remaining window is returned;
  // URL parameters such as of_w never mark a first click as server-confirmed.
  app.post("/v1/sdk/clicks/confirm", async (c) => {
    const { ctx: baseCtx, db } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as { clickId?: unknown; programId?: string; previousClickId?: unknown };
    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) return c.json({ error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    const ctx = sdkAuth.ctx;
    const ip = extractIpSubnet(c.req.header("cf-connecting-ip"));
    if (ip && sdkAuth.keyType !== "secret" && !(await checkAuthRateLimit(db, `sdk_click_confirm:${ctx.orgId}:${ip}`, 120, 300_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many requests from this network" } }, 429);
    }
    const clickId = typeof body.clickId === "string" ? body.clickId.trim() : "";
    const now = Date.now();
    const row =
      clickId && clickId.length <= 64
        ? await db
            .prepare(
              "SELECT expires_at FROM attributed_clicks WHERE id = ? AND org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND expires_at > ? LIMIT 1",
            )
            .bind(clickId, ctx.orgId, ctx.envMode, sdkAuth.programId ?? null, sdkAuth.programId ?? null, now)
            .first<{ expires_at: number }>()
        : null;
    if (!row) return c.json({ error: { code: "click_not_found", message: "This click is unknown or its window has ended" } }, 404);
    // Conversion paths: the click this browser had before (short-link clicks are recorded by the
    // redirect, which can't see the brand site's storage). Set once; never across workspaces or modes.
    const prevId = typeof body.previousClickId === "string" && /^[\w-]{4,64}$/.test(body.previousClickId) ? body.previousClickId : null;
    if (prevId && prevId !== clickId) {
      await db
        .prepare(
          `UPDATE attributed_clicks SET previous_click_id = ?
           WHERE id = ? AND org_id = ? AND env_mode = ? AND previous_click_id IS NULL AND clicked_at > ?
             AND EXISTS (SELECT 1 FROM attributed_clicks p WHERE p.id = ? AND p.org_id = ? AND p.env_mode = ? AND p.clicked_at <= ?)`,
        )
        .bind(prevId, clickId, ctx.orgId, ctx.envMode, now - 86_400_000, prevId, ctx.orgId, ctx.envMode, now)
        .run()
        .catch(() => null);
    }
    return c.json({ windowSeconds: Math.floor((Number(row.expires_at) - now) / 1000) });
  });

  // Website & Custom Checkout Coupon Validation (Non-mutating quota check + DO rate-limiting + optional web touchpoint anchor)
  const handleSdkCouponValidate = async (c: {
    req: {
      raw: Request;
      method: string;
      header: (k: string) => string | undefined;
      query: (k: string) => string | undefined;
      json: () => Promise<unknown>;
    };
    json: (data: unknown, status?: 200 | 400 | 401 | 403 | 429) => Response;
  }) => {
    const { ctx: baseCtx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const body = capTrackingFields(
      c.req.method === "GET"
        ? {
            programId: c.req.query("programId"),
            code: c.req.query("code") ?? "",
            landingUrl: c.req.query("landingUrl"),
            referrer: c.req.query("referrer") ?? null,
            sub1: c.req.query("sub1") ?? null,
            visitorCountry: c.req.query("visitorCountry") ?? null,
            consent: false,
          }
        : ((await (c.req.json() as Promise<Record<string, unknown>>).catch(() => ({}))) as {
            programId?: string;
            code?: string;
            landingUrl?: string;
            referrer?: string | null;
            sub1?: string | null;
            /** Codes checked by a server: the visitor's country (ISO alpha-2) for the consent policy. */
            visitorCountry?: string | null;
            /** The visitor agreed (see the click ingest). */
            consent?: boolean;
          }),
    );

    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) {
      return c.json({ valid: false, error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    }
    const ctx = sdkAuth.ctx;
    const effectiveProgramId = sdkAuth.programId ?? body.programId ?? null;
    const code = normalizeCouponCode(body.code ?? "");
    if (!code) {
      return c.json(
        { valid: false, reason: "invalid_request", error: { code: "validation_failed", field: "code", message: "Send the promo code to check as `code` (e.g. \"MAYA20\")." } },
        400,
      );
    }

    const now = Date.now();
    const codeRows = (
      await db
        .prepare(
          `SELECT c.*, a.display_name as affiliate_name, a.referral_handle, a.status as affiliate_status,
                  p.cookie_window_days, p.attribution_model, p.consent_policy, p.status as program_status,
                  p.mobile_offering_key AS program_offering_key, p.apple_offer_identifier AS program_apple_offer, p.google_play_offer_id AS program_google_offer
           FROM coupons c
           JOIN affiliates a ON a.id = c.affiliate_id
           JOIN programs p ON p.id = c.program_id
           WHERE c.org_id = ? AND c.env_mode = ? AND c.code = ?
             AND (? IS NULL OR c.program_id = ?)
           LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, code, effectiveProgramId, effectiveProgramId)
        .all<
          CouponRow & {
            affiliate_name: string;
            referral_handle: string;
            affiliate_status: string;
            cookie_window_days: number;
            attribution_model: "last_touch" | "first_touch";
            consent_policy: string | null;
            program_status: string;
          } & ProgramOfferColumns
        >()
    ).results;
    const { row: coupon, problem: couponProblem } = await rowOfOneProgram(db, ctx.orgId, usableCodeRows(codeRows), sdkCallSite(c.req.raw, body.landingUrl));
    if (couponProblem) return c.json({ valid: false, code, reason: couponProblem.error.code, error: couponProblem.error }, couponProblem.status);

    const targetValProgramId =
      coupon?.program_id ??
      effectiveProgramId ??
      (await db.prepare("SELECT id FROM programs WHERE org_id = ? LIMIT 1").bind(ctx.orgId).first<{ id: string }>())?.id ??
      "default";
    const valCouponDO = service.getCouponDO(ctx.orgId, targetValProgramId, ctx.envMode);
    const valIpSubnet = extractIpSubnet(c.req.header("cf-connecting-ip"));

    if (coupon) {
      const doStats = await valCouponDO.getCouponStats(coupon.code).catch(() => null);
      if (!doStats) {
        await valCouponDO
          .upsertCouponQuota({
            code: coupon.code,
            couponId: coupon.id,
            affiliateId: coupon.affiliate_id,
            status: coupon.status,
            maxRedemptions: coupon.max_redemptions,
            redeemedCount: coupon.redeemed_count,
            newCustomersOnly: coupon.new_customers_only === 1,
            expiresAt: coupon.expires_at,
            rewardPayload: couponRewardPayload(coupon),
          })
          .catch(() => {});
      }
    }

    if (typeof valCouponDO.validateCoupon === "function") {
      const doVal = await valCouponDO.validateCoupon({
        code,
        networkKey: valIpSubnet ?? "anon",
        // A brand's own server checks codes for all its visitors from one address.
        trusted: sdkAuth.keyType === "secret",
        nowMs: now,
      });
      if (!doVal.valid && doVal.reason === "rate_limited") {
        return c.json({ valid: false, code, reason: "rate_limited", error: { code: "rate_limited", message: "Too many promo code validation attempts" } }, 429);
      }
      if (!doVal.valid && coupon && doVal.reason === "max_redemptions_reached") {
        return c.json({ valid: false, code: coupon.code, reason: "max_redemptions_reached" });
      }
    } else if (valIpSubnet && sdkAuth.keyType !== "secret") {
      if (!(await checkAuthRateLimit(db, `cpn_val:${ctx.orgId}:${valIpSubnet}`, 25, 300_000))) {
        return c.json({ valid: false, code, reason: "rate_limited", error: { code: "rate_limited", message: "Too many promo code validation attempts" } }, 429);
      }
    }

    if (!coupon) {
      if (effectiveProgramId) {
        const progCheck = await db
          .prepare("SELECT status FROM programs WHERE id = ? AND org_id = ?")
          .bind(effectiveProgramId, ctx.orgId)
          .first<{ status: string }>();
        if (progCheck && progCheck.status !== "active") {
          return c.json({ valid: false, code, reason: "program_inactive", error: { code: "program_inactive", message: "Program is paused or archived" } }, 403);
        }
      }
      return c.json({ valid: false, code, reason: "not_found" });
    }
    if (coupon.program_status !== "active") {
      return c.json({ valid: false, code: coupon.code, reason: "program_inactive", error: { code: "program_inactive", message: "Program is paused or archived" } }, 403);
    }
    if (coupon.status !== "active" || coupon.affiliate_status !== "active") {
      return c.json({ valid: false, code: coupon.code, reason: coupon.status === "rotated_leaked" ? "rotated" : "inactive" });
    }
    if (coupon.expires_at != null && coupon.expires_at < now) {
      return c.json({ valid: false, code: coupon.code, reason: "expired" });
    }
    if (coupon.max_redemptions != null) {
      const doStats = await valCouponDO.getCouponStats(coupon.code).catch(() => null);
      const effectiveRedeemed = Math.max(coupon.redeemed_count, doStats?.redeemedCount ?? 0);
      if (effectiveRedeemed >= coupon.max_redemptions) {
        return c.json({ valid: false, code: coupon.code, reason: "max_redemptions_reached" });
      }
    }

    // Where the visitor is: a server with a secret key states it, a browser's own request shows it.
    const countryCode = sdkAuth.keyType === "secret" ? statedCountryCode(body.visitorCountry) : (c.req.header("cf-ipcountry") ?? null);
    let clickId: string | null = null;
    // A visitor a short link said to ask first: the code is checked, and the visit is stored only after a yes.
    const askFirst = readLinkMarks(body.landingUrl).askFirst && body.consent !== true;
    if (c.req.method !== "GET" && body.landingUrl && !askFirst) {
      clickId = createId("clk", now);
      const expiresAt = now + coupon.cookie_window_days * 86_400_000;
      // The request address lets the shipped local-dev secret work on localhost only (never in production).
      const ipHashSecret = resolveVerifiedSigningSecret(bindings.SIGNING_SECRET, { requestUrl: c.req.raw.url });
      const valIpHash = valIpSubnet ? await hmacSha256Hex(ipHashSecret, `ip_subnet:${ctx.orgId}:${valIpSubnet}`) : null;
      let refDomain: string | null = null;
      try {
        if (body.referrer) refDomain = new URL(body.referrer).hostname;
      } catch {
        refDomain = body.referrer ?? null;
      }
      await db
        .prepare(
          `INSERT INTO attributed_clicks
           (id, org_id, program_id, env_mode, affiliate_id, sub1, landing_url, referrer_domain, country_code, ip_subnet_hash, clicked_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          clickId,
          ctx.orgId,
          coupon.program_id,
          ctx.envMode,
          coupon.affiliate_id,
          body.sub1 ?? `coupon:${coupon.code}`,
          clickLandingUrl(body.landingUrl),
          refDomain,
          countryCode,
          valIpHash,
          now,
          expiresAt,
        )
        .run();

      await ports.telemetry.recordClick({
        orgId: ctx.orgId,
        programId: coupon.program_id,
        envMode: ctx.envMode,
        eventType: "click",
        affiliateId: coupon.affiliate_id,
        linkOrCouponId: coupon.code,
        sub1: body.sub1 ?? `coupon:${coupon.code}`,
        referrerDomain: refDomain ?? undefined,
        isUniqueVisitor: true,
      });

      await service.getLiveDO(ctx.orgId).broadcastEvent({
        id: createId("evt", now),
        type: "click.recorded",
        envMode: ctx.envMode,
        programId: coupon.program_id,
        timestamp: now,
        summary: `Website promo code ${coupon.code} applied (@${coupon.referral_handle})`,
        payload: { clickId, couponCode: coupon.code, affiliateId: coupon.affiliate_id, referralHandle: coupon.referral_handle },
      });
    }

    return c.json({
      valid: true,
      code: coupon.code,
      discountLabel: coupon.buyer_discount_label,
      cookieWindowDays: coupon.cookie_window_days,
      attributionModel: coupon.attribution_model,
      clickId,
      // As on clicks: this visitor's browser stores neither the code nor the click until consent.
      ...(askFirst || (body.consent !== true && coupon.consent_policy === "auto" && visitorNeedsConsent(countryCode)) ? { consentRequired: true } : {}),
      affiliate: {
        id: coupon.affiliate_id,
        displayName: coupon.affiliate_name,
        referralHandle: coupon.referral_handle,
      },
      rewardPayload: {
        ...offersForCode(coupon),
        stripePromotionCodeId: coupon.stripe_promotion_code_id,
        subscriberAttributes: {
          openfiliate_code: coupon.code,
          openfiliate_pid: coupon.program_id,
          openfiliate_partner_id: coupon.affiliate_id,
        },
      },
    });
  };

  app.get("/v1/sdk/coupons/validate", (c) => handleSdkCouponValidate(c));
  app.post("/v1/sdk/coupons/validate", (c) => handleSdkCouponValidate(c));
  app.get("/v1/sdk/coupon/validate", (c) => handleSdkCouponValidate(c));
  app.post("/v1/sdk/coupon/validate", (c) => handleSdkCouponValidate(c));

  const handleSdkCouponRedeem = async (c: {
    req: { raw: Request; header: (k: string) => string | undefined; json: () => Promise<unknown> };
    json: (data: unknown, status?: 200 | 400 | 401 | 403 | 429) => Response;
  }) => {
    const { ctx: baseCtx, db, service, bindings } = await initRequest(c.req.raw);
    const body = (await (c.req.json() as Promise<Record<string, unknown>>).catch(() => ({}))) as {
      programId?: string;
      code: string;
      customerExternalId?: string;
      appUserId?: string;
      platform?: "ios" | "android" | "web";
      channel?: "ios" | "android" | "web";
      dryRun?: boolean;
      identitySignature?: string;
    };
    const resolvedCustomerExternalId = body.customerExternalId ?? body.appUserId ?? "";
    // Older apps and servers leave the platform out; the SDKs send it.
    const resolvedPlatform = body.platform ?? body.channel ?? (/\b(okhttp|Android|Dalvik)\b/i.test(c.req.header("User-Agent") ?? "") ? "android" : "ios");
    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) {
      return c.json({ valid: false, error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    }
    const ctx = sdkAuth.ctx;
    const effectiveProgramId = sdkAuth.programId ?? body.programId ?? null;

    const code = normalizeCouponCode(body.code ?? "");
    if (!code || !resolvedCustomerExternalId || resolvedCustomerExternalId.length > 256) {
      const field = !code ? "code" : "customerExternalId";
      const message = !code
        ? "Send the promo code to redeem as `code` (e.g. \"MAYA20\")."
        : "Send the app's user id as `customerExternalId` (or `appUserId`), 1–256 characters, so the redemption can be credited later.";
      return c.json({ valid: false, reason: "invalid_request", error: { code: "validation_failed", field, message } }, 400);
    }
    if (sdkAuth.keyType !== "secret" && isConnectorCustomerId(resolvedCustomerExternalId)) {
      return c.json({ valid: false, reason: "invalid_request", error: CONNECTOR_CUSTOMER_ID_ERROR }, 400);
    }
    // Real (non-dry-run) redemptions with the public publishable key are capped per network. Each
    // one reserves a cap slot, creates a lead and fires webhooks, so an unthrottled loop could burn
    // a capped or single-use code and flood the merchant's webhooks. Mobile carriers put thousands of
    // phones behind one address, so a creator's video can bring many real buyers from the same one.
    const redeemSubnet = extractIpSubnet(c.req.raw.headers.get("cf-connecting-ip") ?? undefined);
    const networkLimited = async (bucket: string, max: number) =>
      !body.dryRun && sdkAuth.keyType !== "secret" && redeemSubnet !== null && !(await checkAuthRateLimit(db, `cpn_redeem:${ctx.orgId}:${bucket}${redeemSubnet}`, max, 300_000));
    const tooManyRedemptions = () =>
      c.json({ valid: false, reason: "rate_limited", error: { code: "rate_limited", message: "Too many code redemptions from this network" } }, 429);
    if (await networkLimited("", 300)) return tooManyRedemptions();

    const codeRows = (
      await db
        .prepare(
          `SELECT c.*, a.display_name as affiliate_name, a.status as affiliate_status,
                  p.allow_reattribution_after_churn_days, p.consent_policy, p.status as program_status,
                  p.mobile_offering_key AS program_offering_key, p.apple_offer_identifier AS program_apple_offer, p.google_play_offer_id AS program_google_offer
           FROM coupons c
           JOIN affiliates a ON a.id = c.affiliate_id
           JOIN programs p ON p.id = c.program_id
           WHERE c.org_id = ? AND c.env_mode = ? AND c.code = ?
             AND (? IS NULL OR c.program_id = ?)
           LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, code, effectiveProgramId, effectiveProgramId)
        .all<
          CouponRow & {
            affiliate_name: string;
            affiliate_status: string;
            allow_reattribution_after_churn_days: number | null;
            consent_policy: string | null;
            program_status: string;
          } & ProgramOfferColumns
        >()
    ).results;
    const { row: coupon, problem: couponProblem } = await rowOfOneProgram(db, ctx.orgId, usableCodeRows(codeRows), sdkCallSite(c.req.raw));
    if (couponProblem) return c.json({ valid: false, reason: couponProblem.error.code, error: couponProblem.error }, couponProblem.status);

    // A redemption binds the customer to the code's partner: programs that require signed identify
    // require it here too (browser calls only; the brand's server with a secret key is trusted).
    if (coupon && !body.dryRun && sdkAuth.keyType !== "secret") {
      const problem = await signedIdentifyProblem(db, bindings, c.req.raw, ctx.orgId, [coupon.program_id, effectiveProgramId], resolvedCustomerExternalId, body.identitySignature);
      if (problem) return c.json({ valid: false, ...problem }, 401);
    }

    // Enforce active program & affiliate status BEFORE calling `couponDO.redeemCoupon` so paused/archived entities never burn DO quota!
    if (coupon && coupon.program_status !== "active") {
      return c.json(
        { valid: false, reason: "program_inactive", error: { code: "program_inactive", message: "Program is paused or archived" } },
        403,
      );
    }
    if (!coupon && effectiveProgramId) {
      const progCheck = await db
        .prepare("SELECT status FROM programs WHERE id = ? AND org_id = ?")
        .bind(effectiveProgramId, ctx.orgId)
        .first<{ status: string }>();
      if (progCheck && progCheck.status !== "active") {
        return c.json(
          { valid: false, reason: "program_inactive", error: { code: "program_inactive", message: "Program is paused or archived" } },
          403,
        );
      }
    }
    if (coupon && (coupon.status !== "active" || coupon.affiliate_status !== "active")) {
      return c.json({ valid: false, reason: coupon.status === "rotated_leaked" ? "rotated" : "inactive" });
    }
    // A code with a limit could be used up by one script: far fewer from one network.
    if (coupon?.max_redemptions != null && (await networkLimited("capped:", 20))) return tooManyRedemptions();

    // Determine target DO program (fallback to first program for rate-limiting unknown guesses!)
    const targetProgramId =
      coupon?.program_id ??
      effectiveProgramId ??
      (await db.prepare("SELECT id FROM programs WHERE org_id = ? LIMIT 1").bind(ctx.orgId).first<{ id: string }>())?.id ??
      "default";

    const couponDO = service.getCouponDO(ctx.orgId, targetProgramId, ctx.envMode);

    // Ensure DO has quota synced if created via SQL seed/import
    if (coupon) {
      const doStats = await couponDO.getCouponStats(coupon.code);
      if (!doStats) {
        await couponDO.upsertCouponQuota({
          code: coupon.code,
          couponId: coupon.id,
          affiliateId: coupon.affiliate_id,
          status: coupon.status,
          maxRedemptions: coupon.max_redemptions,
          redeemedCount: coupon.redeemed_count,
          newCustomersOnly: coupon.new_customers_only === 1,
          expiresAt: coupon.expires_at,
          rewardPayload: couponRewardPayload(coupon),
        });
      }
    }

    // Check existing customer eligibility BEFORE burning quota in CouponCoordinatorDO!
    const existingCus = coupon
      ? await findCustomerByExternalId(db, ctx.orgId, coupon.program_id, ctx.envMode, resolvedCustomerExternalId)
      : null;

    const nowValMs = Date.now();
    const isWinBackEligible = Boolean(
      coupon &&
        existingCus &&
        coupon.allow_reattribution_after_churn_days != null &&
        existingCus.subscription_status === "canceled" &&
        existingCus.churned_at != null &&
        nowValMs - existingCus.churned_at >= coupon.allow_reattribution_after_churn_days * 86_400_000,
    );
    const isUnpaidLeadEligible = Boolean(
      existingCus &&
        existingCus.paid_invoice_count === 0 &&
        existingCus.subscription_status === "lead" &&
        existingCus.attribution_method !== "manual_api" &&
        existingCus.attribution_method !== "deal_registration",
    );

    if (body.dryRun) {
      const nowMs = nowValMs;
      if (!coupon) return c.json({ valid: false, reason: "not_found" });
      if (coupon.status !== "active" || coupon.affiliate_status !== "active") {
        return c.json({ valid: false, reason: "inactive" });
      }
      if (coupon.expires_at != null && coupon.expires_at < nowMs) {
        return c.json({ valid: false, reason: "expired" });
      }
      if (coupon.new_customers_only === 1 && !isWinBackEligible && (existingCus?.paid_invoice_count ?? 0) > 0) {
        return c.json({ valid: false, reason: "customer_not_eligible" });
      }
      if (
        existingCus &&
        !isWinBackEligible &&
        !isUnpaidLeadEligible &&
        !existingCus.attribution_blocked &&
        existingCus.affiliate_id !== coupon.affiliate_id &&
        existingCus.secondary_affiliate_id !== coupon.affiliate_id
      ) {
        return c.json({ valid: false, reason: "customer_not_eligible" });
      }
      if (coupon.max_redemptions != null) {
        const doStats = await couponDO.getCouponStats(coupon.code).catch(() => null);
        const effectiveRedeemed = Math.max(coupon.redeemed_count, doStats?.redeemedCount ?? 0);
        if (effectiveRedeemed >= coupon.max_redemptions) {
          return c.json({ valid: false, reason: "max_redemptions_reached" });
        }
      }
      return c.json({
        valid: true,
        code: coupon.code,
        couponId: coupon.id,
        discountLabel: coupon.buyer_discount_label,
        buyerDiscountLabel: coupon.buyer_discount_label,
        ...offersForCode(coupon),
        affiliate: { displayName: coupon.affiliate_name },
        rewardPayload: {
          ...offersForCode(coupon),
          stripePromotionCodeId: coupon.stripe_promotion_code_id,
          subscriberAttributes: {
            openfiliate_code: coupon.code,
            openfiliate_pid: coupon.program_id,
            openfiliate_partner_id: coupon.affiliate_id,
          },
        },
      });
    }

    const result = await couponDO.redeemCoupon({
      code,
      customerExternalId: resolvedCustomerExternalId,
      // Wrong guesses count against the person, and against their network when the call comes from the app itself.
      actorKey: resolvedCustomerExternalId,
      networkKey: sdkAuth.keyType === "secret" ? null : redeemSubnet,
      mode: "reserve",
      reservationTtlMs: 30 * 60_000,
      nowMs: nowValMs,
      isExistingPaidCustomer: !isWinBackEligible && (existingCus?.paid_invoice_count ?? 0) > 0,
      existingAffiliateId:
        existingCus && !isWinBackEligible && !isUnpaidLeadEligible && !existingCus.attribution_blocked
          ? existingCus.secondary_affiliate_id === coupon?.affiliate_id
            ? existingCus.secondary_affiliate_id
            : existingCus.affiliate_id
          : null,
    });

    if (!result.valid || !coupon || coupon.affiliate_status !== "active") {
      return c.json(
        {
          valid: false,
          reason: result.reason ?? (coupon?.affiliate_status !== "active" ? "inactive" : "not_found"),
        },
        result.reason === "rate_limited" ? 429 : 200,
      );
    }

    const now = Date.now();
    // A redemption here only reserves a slot for 30 minutes (the paid order confirms it), so it is not
    // added to coupons.redeemed_count: anyone can reserve with the public key, and a count saved there
    // would stay after the reservation expired and use up a limited code for good.

    // Permanently bind Customer External ID + Deterministic Apple StoreKit 2 UUIDv5 (server + client-SDK) + Google Play obfuscatedAccountId!
    const [appleUuid, clientAppleUuid, googleObfId] = await Promise.all([
      deriveAppleAppAccountToken(ctx.orgId, coupon.program_id, resolvedCustomerExternalId),
      deriveClientAppleAppAccountToken(resolvedCustomerExternalId),
      deriveGoogleObfuscatedAccountId(resolvedCustomerExternalId),
    ]);
    // A lead another partner referred: the program's rules (click or code first, first touch, 50/50) say who
    // keeps it, exactly as when the order arrives. The discount applies either way.
    let codeTakesLead = true;
    let clickPartnerOfSplit: string | null = null;
    if (existingCus && isUnpaidLeadEligible && !isWinBackEligible && existingCus.affiliate_id !== coupon.affiliate_id) {
      const program = await db.prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?").bind(coupon.program_id, ctx.orgId).first<ProgramRow>();
      const affiliatesById: Record<string, AffiliateSnapshot> = {};
      for (const affId of [existingCus.affiliate_id, existingCus.secondary_affiliate_id, coupon.affiliate_id]) {
        const aff = affId && !affiliatesById[affId] ? await db.prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?").bind(affId, ctx.orgId).first<AffiliateRow>() : null;
        if (aff) affiliatesById[aff.id] = affiliateSnapshotOf(aff);
      }
      const decision = program
        ? resolveAttribution({
            nowMs: now,
            policy: attributionPolicyOf(program),
            existingCustomer: {
              customerId: existingCus.id,
              affiliateId: existingCus.affiliate_id,
              secondaryAffiliateId: existingCus.secondary_affiliate_id,
              attributionMethod: (existingCus.attribution_method ?? "link_click") as AttributionMethod,
              subscriptionStatus: "lead",
              paidInvoiceCount: 0,
              totalCommissionMinor: existingCus.total_commission_minor,
              firstPaidAt: existingCus.first_paid_at,
              churnedAt: existingCus.churned_at,
              clickId: existingCus.click_id,
              couponId: existingCus.coupon_id,
              attributionBlocked: false,
            },
            click: null,
            coupon: {
              couponId: coupon.id,
              code: coupon.code,
              affiliateId: coupon.affiliate_id,
              status: coupon.status,
              expiresAt: coupon.expires_at,
              maxRedemptions: coupon.max_redemptions,
              redeemedCount: coupon.redeemed_count,
              commissionOverrideBps: coupon.commission_override_bps,
              isMobile: resolvedPlatform !== "web",
              quotaVerifiedByCoordinator: true,
            },
            affiliatesById,
          })
        : null;
      codeTakesLead = decision?.winners.some((w) => w.affiliateId === coupon.affiliate_id) ?? false;
      if (codeTakesLead && decision!.winners[0]!.affiliateId !== coupon.affiliate_id) clickPartnerOfSplit = decision!.winners[0]!.affiliateId;
    }
    let customerId = existingCus?.id;
    const method = resolvedPlatform === "web" ? "web_coupon" : "mobile_coupon";
    if (!customerId) {
      customerId = createId("cus", now);
      await db
        .prepare(
          `INSERT INTO customers (
             id, org_id, program_id, env_mode, external_id, apple_app_account_token, client_apple_token_uuid, google_obfuscated_account_id,
             affiliate_id, attribution_method, coupon_id, subscription_status, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'lead', ?, ?)`,
        )
        .bind(
          customerId,
          ctx.orgId,
          coupon.program_id,
          ctx.envMode,
          resolvedCustomerExternalId,
          appleUuid,
          clientAppleUuid,
          googleObfId,
          coupon.affiliate_id,
          method,
          coupon.id,
          now,
          now,
        )
        .run();
    } else if (!existingCus?.attribution_blocked && (isWinBackEligible || (isUnpaidLeadEligible && codeTakesLead))) {
      // `attribution_blocked` is set deliberately (merchant unassign, fraud ban). A public SDK
      // redemption must never lift it; only `PATCH /v1/customers/:id/assign` can re-attribute.
      await db
        .prepare(
          `UPDATE customers SET
             affiliate_id = ?,
             secondary_affiliate_id = ?,
             attribution_method = ?,
             coupon_id = ?,
             apple_app_account_token = COALESCE(apple_app_account_token, ?),
             client_apple_token_uuid = COALESCE(client_apple_token_uuid, ?),
             google_obfuscated_account_id = COALESCE(google_obfuscated_account_id, ?),
             subscription_status = 'lead',
             paid_invoice_count = CASE WHEN ? = 1 THEN 0 ELSE paid_invoice_count END,
             total_net_revenue_minor = CASE WHEN ? = 1 THEN 0 ELSE total_net_revenue_minor END,
             total_commission_minor = CASE WHEN ? = 1 THEN 0 ELSE total_commission_minor END,
             first_paid_at = CASE WHEN ? = 1 THEN NULL ELSE first_paid_at END,
             churned_at = NULL,
             attribution_blocked = 0,
             updated_at = ?
           WHERE id = ?`,
        )
        .bind(
          clickPartnerOfSplit ?? coupon.affiliate_id,
          clickPartnerOfSplit ? coupon.affiliate_id : null,
          clickPartnerOfSplit ? "link_click" : method,
          coupon.id,
          appleUuid,
          clientAppleUuid,
          googleObfId,
          isWinBackEligible ? 1 : 0,
          isWinBackEligible ? 1 : 0,
          isWinBackEligible ? 1 : 0,
          isWinBackEligible ? 1 : 0,
          now,
          customerId,
        )
        .run();
    } else {
      await db
        .prepare(
          "UPDATE customers SET client_apple_token_uuid = COALESCE(client_apple_token_uuid, ?), google_obfuscated_account_id = COALESCE(google_obfuscated_account_id, ?), updated_at = ? WHERE id = ?",
        )
        .bind(clientAppleUuid, googleObfId, now, customerId)
        .run()
        .catch(() => {});
    }

    // The customer's first step is often a code typed in the app, days before they buy. The sale uses the same
    // key, so it isn't counted twice. Never blocks the redemption.
    try {
      await recordCustomerEvent(db, { orgId: ctx.orgId, envMode: ctx.envMode }, {
        programId: coupon.program_id,
        customerId,
        type: "coupon",
        affiliateId: coupon.affiliate_id,
        couponId: coupon.id,
        source: sdkAuth.keyType === "secret" ? "server" : "browser",
        dedupeKey: `coupon:${customerId}:${coupon.id}`,
        occurredAt: now,
      });
    } catch (err) {
      console.warn("[journey] could not record code redemption", err instanceof Error ? err.message : String(err));
    }

    // The store may have reported the purchase a moment before the app could send the code.
    if (resolvedPlatform !== "web" && !existingCus?.paid_invoice_count) {
      await creditWaitingSales(db, service, ctx, [resolvedCustomerExternalId, appleUuid, clientAppleUuid, googleObfId]);
    }

    await service.getLiveDO(ctx.orgId).broadcastEvent({
      id: createId("evt", now),
      type: "coupon.redeemed",
      envMode: ctx.envMode,
      programId: coupon.program_id,
      timestamp: now,
      summary: `Coupon ${coupon.code} redeemed on ${resolvedPlatform.toUpperCase()} (${resolvedCustomerExternalId})`,
      payload: { code: coupon.code, customerId, redeemedCount: result.redeemedCount ?? null },
    });

    await service.emitOutboundEvent(db, ctx, coupon.program_id, "coupon.redeemed", {
      code: coupon.code,
      couponId: coupon.id,
      affiliateId: coupon.affiliate_id,
      customerId,
      customerExternalId: resolvedCustomerExternalId,
      platform: resolvedPlatform,
    });

    return c.json({
      valid: true,
      // Browsers only, as on clicks: the code isn't stored there until consent.
      ...(sdkAuth.keyType !== "secret" && coupon.consent_policy === "auto" && visitorNeedsConsent(c.req.raw.headers.get("cf-ipcountry"))
        ? { consentRequired: true }
        : {}),
      redemptionId: createId("rdm", now),
      couponId: coupon.id,
      code: coupon.code,
      discountLabel: coupon.buyer_discount_label,
      buyerDiscountLabel: coupon.buyer_discount_label,
      ...offersForCode(coupon),
      appleAppAccountTokenUuid: appleUuid,
      clientAppleTokenUuid: clientAppleUuid,
      googleObfuscatedAccountId: googleObfId,
      affiliate: { displayName: coupon.affiliate_name },
      customer: {
        id: customerId,
        externalId: resolvedCustomerExternalId,
        appleAppAccountTokenUuid: appleUuid,
        clientAppleTokenUuid: clientAppleUuid,
        googleObfuscatedAccountId: googleObfId,
      },
      rewardPayload: {
        ...offersForCode(coupon),
        stripePromotionCodeId: coupon.stripe_promotion_code_id,
        subscriberAttributes: {
          openfiliate_code: coupon.code,
          openfiliate_cid: customerId,
          openfiliate_pid: coupon.program_id,
          openfiliate_partner_id: coupon.affiliate_id,
        },
      },
    });
  };

  app.post("/v1/sdk/coupons/redeem", (c) => handleSdkCouponRedeem(c));
  app.post("/v1/sdk/coupon/redeem", (c) => handleSdkCouponRedeem(c));

  const handleSdkLeadIdentify = async (c: {
    req: { raw: Request; json: () => Promise<unknown> };
    json: (data: unknown, status?: 200 | 201 | 400 | 401 | 403 | 429) => Response;
  }) => {
    const { ctx: baseCtx, db, bindings } = await initRequest(c.req.raw);
    const body = capTrackingFields((await (c.req.json() as Promise<Record<string, unknown>>).catch(() => ({}))) as {
      externalId?: string;
      customerExternalId?: string;
      email?: string;
      clickId?: string | null;
      /** of.js `_of_fclk`: the visitor's first click, used when the program credits the first touch. */
      firstClickId?: string | null;
      couponCode?: string | null;
      programId?: string;
      subscriptionStatus?: "lead" | "trialing" | "active";
      sub1?: string | null;
      sub2?: string | null;
      sub3?: string | null;
      sub4?: string | null;
      sub5?: string | null;
      identitySignature?: string;
      /** HMAC of the lowercase email with the identify secret; lets a signed program trust the email too. */
      emailSignature?: string;
      /** Name of the step shown on the customer's journey ("Sign up", "Demo booked"…). */
      eventName?: string;
      /** of.js data-consent ("none", "opt-in", "gcm", "tcf"): which consent mode the site runs. */
      consentMode?: string;
    });
    const resolvedExternalId = (body.externalId ?? body.customerExternalId ?? "").trim();
    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) {
      return c.json({ error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    }
    // Publishable keys are public by design, and this endpoint binds a customer id to a partner.
    // Throttle it per network like clicks, so one click id cannot be used to pre-claim thousands
    // of guessable customer ids in a loop.
    const identifyRateIp = extractIpSubnet(c.req.raw.headers.get("cf-connecting-ip") ?? undefined);
    if (identifyRateIp && sdkAuth.keyType !== "secret") {
      if (!(await checkAuthRateLimit(db, `sdk_identify:${sdkAuth.ctx.orgId}:${identifyRateIp}`, 60, 300_000))) {
        return c.json({ error: { code: "rate_limited", message: "Too many identify calls from this network" } }, 429);
      }
    }
    const ctx = sdkAuth.ctx;

    if (!resolvedExternalId) {
      return c.json({ error: { code: "missing_external_id", message: "externalId is required" } }, 400);
    }
    if (sdkAuth.keyType !== "secret" && isConnectorCustomerId(resolvedExternalId)) {
      return c.json({ error: CONNECTOR_CUSTOMER_ID_ERROR }, 400);
    }

    let programId = sdkAuth.programId ?? body.programId ?? null;
    const now = Date.now();
    const cpnRows = body.couponCode
      ? (
          await db
            .prepare(
              `SELECT c.* FROM coupons c
               JOIN affiliates a ON a.id = c.affiliate_id
               WHERE c.org_id = ? AND c.env_mode = ? AND c.code = ?
                 AND (? IS NULL OR c.program_id = ?)
                 AND c.status = 'active' AND a.status = 'active'
                 AND (c.expires_at IS NULL OR c.expires_at >= ?)
                 AND (c.max_redemptions IS NULL OR c.redeemed_count < c.max_redemptions)
               LIMIT 50`,
            )
            .bind(ctx.orgId, ctx.envMode, normalizeCouponCode(body.couponCode), programId, programId, now)
            .all<CouponRow>()
        ).results
      : [];

    const findClick = (id: string) =>
      db
        .prepare(
          `SELECT c.id, c.program_id, c.affiliate_id, c.clicked_at, c.expires_at,
                  c.sub1, c.sub2, c.sub3, c.sub4, c.sub5, c.referrer_domain, p.attribution_model
           FROM attributed_clicks c
           JOIN affiliates a ON a.id = c.affiliate_id
           JOIN programs p ON p.id = c.program_id
           WHERE c.id = ? AND c.org_id = ? AND c.env_mode = ? AND c.expires_at >= ? AND a.status = 'active'`,
        )
        .bind(id, ctx.orgId, ctx.envMode, now)
        .first<{
          id: string;
          program_id: string;
          affiliate_id: string;
          clicked_at: number;
          expires_at: number;
          sub1: string | null;
          sub2: string | null;
          sub3: string | null;
          sub4: string | null;
          sub5: string | null;
          referrer_domain: string | null;
          attribution_model: "last_touch" | "first_touch";
        }>();
    let clk = typeof body.clickId === "string" && body.clickId ? await findClick(body.clickId) : null;
    // First-touch programs credit the visitor's first click (of.js `_of_fclk`) over the latest one.
    // A first click this workspace does not know (or that expired) is reported back as
    // `firstClickInvalid`, so of.js drops it instead of sending it again.
    let firstClickInvalid = false;
    if (typeof body.firstClickId === "string" && body.firstClickId) {
      const first = body.firstClickId === body.clickId ? clk : await findClick(body.firstClickId);
      firstClickInvalid = !first;
      if (
        body.firstClickId !== body.clickId &&
        first?.attribution_model === "first_touch" &&
        (!clk || clk.program_id === first.program_id) &&
        (!body.programId || body.programId === first.program_id) &&
        (!sdkAuth.programId || sdkAuth.programId === first.program_id)
      ) {
        clk = first;
      }
    }
    const callSite = sdkCallSite(c.req.raw);
    let cpn: CouponRow | null = cpnRows.find((r) => r.program_id === clk?.program_id) ?? null;
    if (!cpn && cpnRows.length > 0) {
      const { row, problem } = await rowOfOneProgram(db, ctx.orgId, cpnRows, callSite);
      if (problem) return c.json({ error: problem.error }, problem.status);
      cpn = row;
      // Brands on one root domain share the browser's cookies, so a code can be left over from another brand's
      // site: on the site of the click's program, the click decides.
      if (cpn && clk && !programId) {
        const site = await pickProgram(db, ctx.orgId, { site: callSite });
        if (site.program && site.via === "site" && site.program.id === clk.program_id) cpn = null;
      }
    }
    // Conversion paths: a sign-up (or lead) is a journey step; the browser's clicks become this
    // customer's; a code entered and a trial start are steps too. Never blocks the response.
    const recordIdentifyJourney = async (customerId: string, affiliateId: unknown) => {
      try {
        // Which consent mode the site's tracking script runs (for the EU/UK consent health check).
        const cm = typeof body.consentMode === "string" && /^(none|opt-in|gcm|tcf)$/.test(body.consentMode) ? body.consentMode : null;
        if (cm && sdkAuth.keyType !== "secret") {
          await db
            .prepare(
              `UPDATE programs SET observed_consent_mode = ?, observed_consent_at = ?
               WHERE id = (SELECT program_id FROM customers WHERE id = ? AND org_id = ?) AND org_id = ?
                 AND (observed_consent_mode IS NULL OR observed_consent_mode != ? OR observed_consent_at < ?)`,
            )
            .bind(cm, Date.now(), customerId, ctx.orgId, ctx.orgId, cm, Date.now() - 3_600_000)
            .run()
            .catch(() => null);
        }
        const scope = { orgId: ctx.orgId, envMode: ctx.envMode };
        const prog = await db
          .prepare("SELECT program_id FROM customers WHERE id = ? AND org_id = ? LIMIT 1")
          .bind(customerId, ctx.orgId)
          .first<{ program_id: string }>();
        if (!prog) return;
        const source = sdkAuth.keyType === "secret" ? "server" : "browser";
        await linkClicksToCustomer(db, scope, customerId, [body.clickId, body.firstClickId]);
        await recordCustomerEvent(db, scope, {
          programId: prog.program_id,
          customerId,
          type: "signup",
          name: typeof body.eventName === "string" && body.eventName.trim() ? body.eventName.trim() : null,
          affiliateId: typeof affiliateId === "string" ? affiliateId : null,
          clickId: clk?.id ?? null,
          source,
          dedupeKey: `signup:${customerId}`,
        });
        if (cpn?.affiliate_id) {
          await recordCustomerEvent(db, scope, {
            programId: prog.program_id,
            customerId,
            type: "coupon",
            affiliateId: cpn.affiliate_id,
            couponId: cpn.id,
            source,
            dedupeKey: `coupon:${customerId}:${cpn.id}`,
          });
        }
        if (body.subscriptionStatus === "trialing") {
          await recordCustomerEvent(db, scope, { programId: prog.program_id, customerId, type: "trial_started", source, dedupeKey: `trial:${customerId}` });
        }
      } catch (err) {
        console.warn("[journey] could not record sign-up", err instanceof Error ? err.message : String(err));
      }
    };
    const out = async (data: Record<string, unknown>) => {
      if (typeof data.customerId === "string" && data.customerId) await recordIdentifyJourney(data.customerId, data.affiliateId);
      return c.json(firstClickInvalid ? { ...data, firstClickInvalid: true } : data);
    };

    programId = programId ?? cpn?.program_id ?? clk?.program_id ?? null;
    // A click from another program of this workspace can't credit its partner in this one.
    if (clk && programId && clk.program_id !== programId) clk = null;
    // Signed identify (opt-in per program): a browser call (publishable key) must carry the HMAC of the
    // customer id made by the brand's server. Checked against every program this call can touch (the
    // given one, the coupon's and the click's), after they are resolved, so leaving out programId
    // never skips it.
    if (sdkAuth.keyType !== "secret") {
      const problem = await signedIdentifyProblem(db, bindings, c.req.raw, ctx.orgId, [programId, cpn?.program_id, clk?.program_id], resolvedExternalId, body.identitySignature);
      if (problem) return c.json(problem, 401);
    }
    if (!programId) {
      const known = await db
        .prepare("SELECT program_id FROM customers WHERE +org_id = ? AND +env_mode = ? AND external_id = ? ORDER BY created_at DESC LIMIT 50")
        .bind(ctx.orgId, ctx.envMode, resolvedExternalId)
        .all<{ program_id: string }>();
      if (known.results.length === 0) return out({ attributed: false, customerId: null });
      // Two brands can both have a user "42". Only the id ties this call to a customer, so the site has the say:
      // on another program's site this is that brand's own visitor, not the customer found.
      const site = await pickProgram(db, ctx.orgId, { site: callSite });
      if (site.program && site.via === "site" && !known.results.some((r) => r.program_id === site.program.id)) {
        return out({ attributed: false, customerId: null });
      }
      const { row: fallbackExisting, problem: whose } = await rowOfOneProgram(db, ctx.orgId, known.results, callSite);
      if (whose) return c.json({ error: whose.error }, whose.status);
      if (!fallbackExisting) return out({ attributed: false, customerId: null });
      programId = fallbackExisting.program_id;
      if (sdkAuth.keyType !== "secret") {
        const problem = await signedIdentifyProblem(db, bindings, c.req.raw, ctx.orgId, [programId], resolvedExternalId, body.identitySignature);
        if (problem) return c.json(problem, 401);
      }
    }

    const progRow = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<ProgramRow>();
    if (!progRow || progRow.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Referral program is paused or archived" } }, 403);
    }

    const [appleUuid, clientAppleUuid, googleObfId] = await Promise.all([
      deriveAppleAppAccountToken(ctx.orgId, programId, resolvedExternalId),
      deriveClientAppleAppAccountToken(resolvedExternalId),
      deriveGoogleObfuscatedAccountId(resolvedExternalId),
    ]);
    const emailHash =
      typeof body.email === "string" &&
      body.email.trim() &&
      (sdkAuth.keyType === "secret" ||
        (await browserEmailUsable(db, bindings, c.req.raw, ctx.orgId, programId, {
          email: body.email,
          externalId: resolvedExternalId,
          emailSignature: body.emailSignature,
          clickId: clk?.id ?? null,
        })))
        ? await sha256Hex(normalizeEmail(body.email))
        : null;

    const existing = await findCustomerByExternalId(db, ctx.orgId, programId, ctx.envMode, resolvedExternalId);

    const snapshots: Record<string, AffiliateSnapshot> = {};
    for (const candId of Array.from(
      new Set(
        [existing?.affiliate_id, existing?.secondary_affiliate_id, cpn?.affiliate_id, clk?.affiliate_id].filter(
          (x): x is string => Boolean(x),
        ),
      ),
    )) {
      const aff = await db
        .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?")
        .bind(candId, ctx.orgId)
        .first<AffiliateRow>();
      if (aff) {
        snapshots[aff.id] = affiliateSnapshotOf(aff);
      }
    }

    const decision = resolveAttribution({
      nowMs: now,
      policy: attributionPolicyOf(progRow),
      existingCustomer: existing
        ? {
            customerId: existing.id,
            affiliateId: existing.affiliate_id,
            secondaryAffiliateId: existing.secondary_affiliate_id,
            attributionMethod: existing.attribution_method,
            subscriptionStatus: existing.subscription_status,
            paidInvoiceCount: existing.paid_invoice_count,
            totalCommissionMinor: existing.total_commission_minor,
            firstPaidAt: existing.first_paid_at,
            churnedAt: existing.churned_at,
            clickId: existing.click_id,
            couponId: existing.coupon_id,
            attributionBlocked: existing.attribution_blocked === 1,
          }
        : null,
      click: clk
        ? {
            clickId: clk.id,
            affiliateId: clk.affiliate_id,
            clickedAt: clk.clicked_at,
            expiresAt: clk.expires_at,
            sub1: clk.sub1,
            referrerDomain: clk.referrer_domain,
          }
        : null,
      coupon: cpn
        ? {
            couponId: cpn.id,
            code: cpn.code,
            affiliateId: cpn.affiliate_id,
            status: cpn.status,
            expiresAt: cpn.expires_at,
            maxRedemptions: cpn.max_redemptions,
            redeemedCount: cpn.redeemed_count,
            commissionOverrideBps: cpn.commission_override_bps,
            isMobile: false,
          }
        : null,
      affiliatesById: snapshots,
    });

    const sub1Val = clk?.sub1 ?? body.sub1 ?? null;
    const sub2Val = clk?.sub2 ?? body.sub2 ?? null;
    const sub3Val = clk?.sub3 ?? body.sub3 ?? null;
    const sub4Val = clk?.sub4 ?? body.sub4 ?? null;
    const sub5Val = clk?.sub5 ?? body.sub5 ?? null;

    if (existing) {
      if (decision.attributed && decision.winners[0] && !decision.preservedStickyCustomer) {
        const win = decision.winners[0];
        const secAff = decision.winners[1]?.affiliateId ?? null;
        await db
          .prepare(
            `UPDATE customers SET
               affiliate_id = ?,
               secondary_affiliate_id = ?,
               attribution_method = ?,
               click_id = COALESCE(?, click_id),
               coupon_id = COALESCE(?, coupon_id),
               sub1 = COALESCE(?, sub1),
               sub2 = COALESCE(?, sub2),
               sub3 = COALESCE(?, sub3),
               sub4 = COALESCE(?, sub4),
               sub5 = COALESCE(?, sub5),
               apple_app_account_token = COALESCE(apple_app_account_token, ?),
               client_apple_token_uuid = COALESCE(client_apple_token_uuid, ?),
               google_obfuscated_account_id = COALESCE(google_obfuscated_account_id, ?),
               normalized_email_hash = COALESCE(normalized_email_hash, ?),
               churned_at = NULL,
               attribution_blocked = 0,
               updated_at = ?
             WHERE id = ?`,
          )
          .bind(
            win.affiliateId,
            secAff,
            win.method,
            win.clickId,
            win.couponId,
            sub1Val,
            sub2Val,
            sub3Val,
            sub4Val,
            sub5Val,
            appleUuid,
            clientAppleUuid,
            googleObfId,
            emailHash,
            now,
            existing.id,
          )
          .run();
        return out({
          attributed: true,
          customerId: existing.id,
          affiliateId: win.affiliateId,
          appleAppAccountToken: existing.apple_app_account_token ?? appleUuid,
          appleAppAccountTokenUuid: existing.apple_app_account_token ?? appleUuid,
          clientAppleTokenUuid: existing.client_apple_token_uuid ?? clientAppleUuid,
          googleObfuscatedAccountId: existing.google_obfuscated_account_id ?? googleObfId,
        });
      }
      await db
        .prepare(
          `UPDATE customers SET
             sub1 = COALESCE(sub1, ?),
             sub2 = COALESCE(sub2, ?),
             sub3 = COALESCE(sub3, ?),
             sub4 = COALESCE(sub4, ?),
             sub5 = COALESCE(sub5, ?),
             apple_app_account_token = COALESCE(apple_app_account_token, ?),
             client_apple_token_uuid = COALESCE(client_apple_token_uuid, ?),
             google_obfuscated_account_id = COALESCE(google_obfuscated_account_id, ?),
             normalized_email_hash = COALESCE(normalized_email_hash, ?),
             updated_at = ?
           WHERE id = ?`,
        )
        .bind(sub1Val, sub2Val, sub3Val, sub4Val, sub5Val, appleUuid, clientAppleUuid, googleObfId, emailHash, now, existing.id)
        .run();
      return out({
        attributed: existing.attribution_blocked !== 1,
        customerId: existing.id,
        affiliateId: existing.affiliate_id,
        appleAppAccountToken: existing.apple_app_account_token ?? appleUuid,
        appleAppAccountTokenUuid: existing.apple_app_account_token ?? appleUuid,
        clientAppleTokenUuid: existing.client_apple_token_uuid ?? clientAppleUuid,
        googleObfuscatedAccountId: existing.google_obfuscated_account_id ?? googleObfId,
      });
    }

    if (!decision.attributed || !decision.winners[0]) {
      return out({
        attributed: false,
        customerId: null,
        appleAppAccountToken: appleUuid,
        appleAppAccountTokenUuid: appleUuid,
        clientAppleTokenUuid: clientAppleUuid,
        googleObfuscatedAccountId: googleObfId,
      });
    }
    const winner = decision.winners[0];
    const secondaryWinnerAffId = decision.winners[1]?.affiliateId ?? null;
    const cusId = createId("cus", now);

    await db
      .prepare(
        `INSERT INTO customers (
           id, org_id, program_id, env_mode, external_id, apple_app_account_token, client_apple_token_uuid, google_obfuscated_account_id,
           normalized_email_hash, affiliate_id, secondary_affiliate_id, attribution_method, click_id, coupon_id,
           sub1, sub2, sub3, sub4, sub5,
           subscription_status, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        cusId,
        ctx.orgId,
        programId,
        ctx.envMode,
        resolvedExternalId,
        appleUuid,
        clientAppleUuid,
        googleObfId,
        emailHash,
        winner.affiliateId,
        secondaryWinnerAffId,
        winner.method,
        winner.clickId,
        winner.couponId,
        sub1Val,
        sub2Val,
        sub3Val,
        sub4Val,
        sub5Val,
        sdkAuth.keyType === "secret"
          ? (body.subscriptionStatus ?? "lead")
          : body.subscriptionStatus === "trialing"
            ? "trialing"
            : "lead",
        now,
        now,
      )
      .run();

    return out({
      attributed: true,
      customerId: cusId,
      affiliateId: winner.affiliateId,
      appleAppAccountToken: appleUuid,
      appleAppAccountTokenUuid: appleUuid,
      clientAppleTokenUuid: clientAppleUuid,
      googleObfuscatedAccountId: googleObfId,
    });
  };

  app.post("/v1/sdk/customers/identify", (c) => handleSdkLeadIdentify(c));
  app.post("/v1/sdk/leads", (c) => handleSdkLeadIdentify(c));

  // Anti-Leak SafeLink Dynamic Single-Use Code Minter (`Social Snowball` parity):
  // Mints a dynamic 1-redemption, 24-hour checkout code per referred shopper so Honey/Capital One Shopping can never scrape static creator codes!
  app.post("/v1/sdk/safelinks/mint", async (c) => {
    const { ctx: baseCtx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as {
      programId?: string;
      handle?: string;
      couponCode?: string;
      expiresInSeconds?: number;
    };
    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) {
      return c.json({ error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    }
    const ctx = sdkAuth.ctx;
    const effectiveProgramId = sdkAuth.programId ?? body.programId ?? null;

    let aff: AffiliateRow | null = null;
    let parentCoupon: CouponRow | null = null;
    const callSite = sdkCallSite(c.req.raw);
    if (body.couponCode?.trim()) {
      const codeRows = await db
        .prepare(
          `SELECT * FROM coupons
           WHERE org_id = ? AND env_mode = ? AND code = ? AND is_safelink = 0 AND status = 'active'
             AND (? IS NULL OR program_id = ?) AND ${USABLE_COUPON_SQL}
           LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, normalizeCouponCode(body.couponCode), effectiveProgramId, effectiveProgramId, Date.now())
        .all<CouponRow>();
      const ofCode = await rowOfOneProgram(db, ctx.orgId, codeRows.results, callSite);
      if (ofCode.problem) return c.json({ error: ofCode.problem.error }, ofCode.problem.status);
      parentCoupon = ofCode.row;
      if (parentCoupon) {
        aff = await db
          .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ? AND status = 'active'")
          .bind(parentCoupon.affiliate_id, ctx.orgId)
          .first<AffiliateRow>();
      }
    }
    if (!aff && body.handle?.trim()) {
      const handleRows = await db
        .prepare(
          `SELECT * FROM affiliates
           WHERE org_id = ? AND env_mode = ? AND LOWER(referral_handle) = LOWER(?) AND status = 'active'
             AND (? IS NULL OR program_id = ?)
           LIMIT 50`,
        )
        .bind(ctx.orgId, ctx.envMode, body.handle.trim(), effectiveProgramId, effectiveProgramId)
        .all<AffiliateRow>();
      const ofHandle = await rowOfOneProgram(db, ctx.orgId, handleRows.results, callSite);
      if (ofHandle.problem) return c.json({ error: ofHandle.problem.error }, ofHandle.problem.status);
      aff = ofHandle.row;
      if (aff && !parentCoupon) {
        parentCoupon = await db
          .prepare(
            `SELECT * FROM coupons WHERE +org_id = ? AND affiliate_id = ? AND is_safelink = 0 AND status = 'active' AND ${USABLE_COUPON_SQL} ORDER BY created_at ASC LIMIT 1`,
          )
          .bind(ctx.orgId, aff.id, Date.now())
          .first<CouponRow>();
      }
    }
    if (!aff) {
      if (effectiveProgramId) {
        const progCheck = await db
          .prepare("SELECT status FROM programs WHERE id = ? AND org_id = ?")
          .bind(effectiveProgramId, ctx.orgId)
          .first<{ status: string }>();
        if (progCheck && progCheck.status !== "active") {
          return c.json({ error: { code: "program_inactive", message: "Referral program is paused or archived" } }, 403);
        }
      }
      return c.json({ error: { code: "partner_not_found", message: "Active partner or template coupon not found" } }, 404);
    }
    const mintProg = await db
      .prepare("SELECT status, consent_policy FROM programs WHERE id = ? AND org_id = ?")
      .bind(aff.program_id, ctx.orgId)
      .first<{ status: string; consent_policy: string | null }>();
    if (!mintProg || mintProg.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Referral program is paused or archived" } }, 403);
    }

    const now = Date.now();
    const mintUa = c.req.header("User-Agent") ?? "";
    if (/bot|spider|crawl|Scrapy|HeadlessChrome|Honey|PayPalHoney|CapitalOneShopping/i.test(mintUa)) {
      return c.json({ error: { code: "bot_rejected", message: "Automated crawlers and coupon scrapers cannot mint SafeLinks" } }, 403);
    }
    const mintReferer = c.req.header("Referer") ?? "";
    if (mintReferer) {
      const guardRow = await db
        .prepare("SELECT blocked_referrers_json FROM program_guardrails WHERE program_id = ?")
        .bind(aff.program_id)
        .first<{ blocked_referrers_json: string | null }>()
        .catch(() => null);
      let blockedRefs: string[] = [];
      try {
        const parsed = JSON.parse(guardRow?.blocked_referrers_json || "[]");
        if (Array.isArray(parsed)) blockedRefs = parsed.map((x) => String(x).toLowerCase());
      } catch {}
      try {
        const refHost = new URL(mintReferer).hostname.toLowerCase().replace(/^www\./, "");
        if (
          blockedRefs.some((b) => refHost === b || refHost.endsWith(`.${b}`)) ||
          /joinhoney\.com|retailmenot\.com|capitaloneshopping\.com|coupert\.com|slickdeals\.net/i.test(refHost)
        ) {
          return c.json({ error: { code: "referrer_blocked", message: "SafeLink minting blocked from coupon aggregator referrer" } }, 403);
        }
      } catch {}
    }
    const mintIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `safelink_mint:${ctx.orgId}:${mintIp}`, 40, 300_000))) {
      return c.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many SafeLinks minted from this network; please try again shortly.",
          },
        },
        429,
      );
    }
    // Guard against bot-driven coupon spam: cap unredeemed SafeLink mints per partner at 30 per 5-minute window
    const recentSafeCount = await db
      .prepare(
        "SELECT COUNT(*) as cnt FROM coupons WHERE org_id = ? AND affiliate_id = ? AND is_safelink = 1 AND redeemed_count = 0 AND created_at >= ?",
      )
      .bind(ctx.orgId, aff.id, now - 300_000)
      .first<{ cnt: number }>();
    if ((recentSafeCount?.cnt ?? 0) >= 30) {
      return c.json(
        {
          error: {
            code: "rate_limited",
            message: "Too many unredeemed SafeLinks minted recently; please try again shortly.",
          },
        },
        429,
      );
    }

    const ttlMs = Math.min(7 * 86_400_000, Math.max(300_000, Number(body.expiresInSeconds ?? 86_400) * 1000));
    const handlePrefix = aff.referral_handle.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6) || "SAFE";
    const dynamicCode = `SFL${handlePrefix}${createId("sfl", now).slice(-6).toUpperCase()}`;

    const minted = await service.createAndSyncCoupon(db, ctx, {
      programId: aff.program_id,
      affiliateId: aff.id,
      code: dynamicCode,
      buyerDiscountLabel: parentCoupon?.buyer_discount_label ?? "Partner Exclusive Offer",
      commissionOverrideBps: parentCoupon?.commission_override_bps ?? null,
      maxRedemptions: 1,
      newCustomersOnly: parentCoupon ? parentCoupon.new_customers_only === 1 : true,
      // Never longer than the code it stands for.
      expiresAt: Math.min(now + ttlMs, parentCoupon?.expires_at ?? Number.MAX_SAFE_INTEGER),
      isSafelink: true,
      parentCouponId: parentCoupon?.id ?? null,
    });

    return c.json(
      {
        valid: true,
        ...(sdkAuth.keyType !== "secret" && mintProg.consent_policy === "auto" && visitorNeedsConsent(c.req.header("cf-ipcountry"))
          ? { consentRequired: true }
          : {}),
        code: minted.code,
        couponId: minted.id,
        isSafelink: true,
        maxRedemptions: 1,
        expiresAt: minted.expires_at,
        discountLabel: minted.buyer_discount_label,
        stripePromotionCodeId: minted.stripe_promotion_code_id,
        affiliate: {
          id: aff.id,
          displayName: aff.display_name,
          referralHandle: aff.referral_handle,
        },
      },
      201,
    );
  });

  // PLG Embedded In-App Customer Referral Widget (`Cello` / `PartnerStack` parity):
  // Lets any logged-in SaaS user get their personal referral link + double-sided promo code + live referral stats in 1 call!
  app.post("/v1/sdk/referral-widget", async (c) => {
    const { ctx: baseCtx, db, bindings, service, ports } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as {
      programId?: string;
      email?: string;
      customerEmail?: string;
      displayName?: string;
      customerName?: string;
      externalCustomerId?: string;
      customerSignature?: string;
    };
    const rawAuthHeader = c.req.header("Authorization") ?? "";
    const rawKeyHeader =
      rawAuthHeader.startsWith("Bearer ")
        ? rawAuthHeader.slice(7).trim()
        : (c.req.header("X-OpenFiliate-Publishable-Key") ?? c.req.header("X-OpenFiliate-Key") ?? "").trim();
    const sdkAuth = await resolveSdkKeyContext(c.req.raw, db, baseCtx, body.programId);
    if (!sdkAuth.ok) {
      return c.json({ error: { code: sdkAuth.code, message: sdkAuth.message } }, sdkAuth.status);
    }
    const ctx = sdkAuth.ctx;

    // Require an SDK key (`of_pk_*` or `of_sk_*`) whenever the workspace has provisioned keys (or runs in Cloud)
    if (!rawKeyHeader.startsWith("of_pk_") && !rawKeyHeader.startsWith("of_sk_")) {
      const keyCount = await db
        .prepare("SELECT COUNT(*) as cnt FROM local_api_keys WHERE org_id = ? AND revoked_at IS NULL")
        .bind(ctx.orgId)
        .first<{ cnt: number }>()
        .catch(() => ({ cnt: 0 }));
      if (options.resolvePublishableKey || (keyCount?.cnt ?? 0) > 0) {
        return c.json(
          { error: { code: "missing_sdk_key", message: "Publishable key (of_pk_*) or secret key (of_sk_*) is required" } },
          401,
        );
      }
    }

    const rawEmail = (body.email ?? body.customerEmail ?? "").trim();
    const rawDisplayName = body.displayName ?? body.customerName;
    if (!rawEmail || !rawEmail.includes("@")) {
      return c.json({ error: { code: "invalid_email", message: "Customer email is required to load referral widget" } }, 400);
    }

    let pickedProgramId = sdkAuth.programId ?? null;
    if (!pickedProgramId && !body.programId) {
      const pick = await pickProgram(db, ctx.orgId, { site: sdkCallSite(c.req.raw) });
      if (!pick.program) {
        if (pick.reason === "program_not_found") return c.json({ error: { code: "program_not_found", message: "No active referral program found" } }, 404);
        const problem = programPickProblem(pick, { listChoices: sdkAuth.keyType === "secret" });
        return c.json({ error: problem.error }, problem.status);
      }
      pickedProgramId = pick.program.id;
    }
    const program = pickedProgramId
      ? await db
          .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
          .bind(pickedProgramId, ctx.orgId)
          .first<ProgramRow>()
      : await (async () => {
          // The program ID is canonical; a slug still resolves, inside this workspace only.
          const ref = await resolveProgramRef(db, body.programId, { orgId: ctx.orgId });
          return ref
            ? await db.prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?").bind(ref.id, ctx.orgId).first<ProgramRow>()
            : null;
        })();

    if (!program) {
      return c.json({ error: { code: "program_not_found", message: "No active referral program found" } }, 404);
    }
    if (program.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Referral program is paused or archived" } }, 403);
    }

    const normEmail = normalizeEmail(rawEmail);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const signingMaster = secretRes.secret;
    const suppliedSig = (c.req.header("X-OpenFiliate-Customer-Signature") ?? body.customerSignature ?? "").trim();
    // Who vouches for this customer (recorded with any portal sign-in link minted below).
    let verifiedBy: { actorType: "api_key"; actorId: string } | null = null;
    if (sdkAuth.keyType === "secret") {
      // A secret key of any role used to be enough. Signing a partner into their portal reads that
      // partner's data, so the key needs `affiliates:read` (scope and the creator's role).
      if (!sdkAuth.actor || !hasActorPermission(sdkAuth.actor, "affiliates:read")) {
        return c.json(
          {
            error: {
              code: "insufficient_api_key_scope",
              message: "This secret key can't load partner profiles. Use a key with the 'affiliates:read' scope, or sign the customer instead (customerSignature).",
            },
          },
          403,
        );
      }
      verifiedBy = { actorType: "api_key", actorId: sdkAuth.actor.actorId };
    }
    if (!verifiedBy && suppliedSig) {
      // customerSignature = HMAC-SHA256(the program's identify secret, the customer's email in lower case),
      // the same secret and HMAC as signed identify, so the brand's server can make it on any host.
      const idGuard = await db
        .prepare("SELECT identify_secret_enc FROM program_guardrails WHERE program_id = ? AND org_id = ?")
        .bind(program.id, ctx.orgId)
        .first<{ identify_secret_enc: string | null }>()
        .catch(() => null);
      const idSecret = idGuard?.identify_secret_enc
        ? await decryptStoredField(
            db,
            { table: "program_guardrails", column: "identify_secret_enc", idColumn: "program_id", id: program.id, orgId: ctx.orgId },
            idGuard.identify_secret_enc,
            signingMaster,
          ).catch(() => null)
        : null;
      const givenSig = suppliedSig.toLowerCase();
      let sigOk = idSecret ? timingSafeEqualString(givenSig, await hmacSha256Hex(idSecret, rawEmail.toLowerCase())) : false;
      // Older self-hosted integrations signed with the instance's SIGNING_SECRET, which on self-host is
      // the operator's own secret. Hosted workspaces never accept that form. Like the current form it
      // covers the exact address (lower case), never the normalized one: a signature for one address
      // must not also vouch for its +tag / dotted variants.
      if (!sigOk && !options.resolvePublishableKey && !options.externalAuthVerifier) {
        sigOk = timingSafeEqualString(givenSig, await hmacSha256Hex(signingMaster, `${ctx.orgId}:${rawEmail.toLowerCase()}`));
      }
      if (sigOk) verifiedBy = { actorType: "api_key", actorId: "customer_signature" };
    }
    const canMintPortalSso = verifiedBy !== null;

    const widgetSubnet = extractIpSubnet(c.req.header("cf-connecting-ip"));
    if (!canMintPortalSso) {
      const allowedRate = await checkAuthRateLimit(
        db,
        `plg_widget:${ctx.orgId}:${widgetSubnet ?? "anon"}`,
        30,
        300_000,
      );
      if (!allowedRate) {
        return c.json(
          { error: { code: "rate_limit_exceeded", message: "Too many referral widget requests from this network" } },
          429,
        );
      }
    }

    // A verified caller vouches for one exact address (the signature covers the email as given), so
    // the portal sign-in link is minted only for the partner with that exact email. Matching on the
    // normalized form (dots and +tags stripped) would let `jane+x@…` sign in as `jane@…`.
    let aff = canMintPortalSso
      ? await db
          .prepare("SELECT * FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND LOWER(email) = LOWER(?) LIMIT 1")
          .bind(ctx.orgId, program.id, ctx.envMode, rawEmail)
          .first<AffiliateRow>()
      : await db
          .prepare(
            "SELECT * FROM affiliates WHERE +org_id = ? AND +program_id = ? AND +env_mode = ? AND (LOWER(email) = LOWER(?) OR normalized_email = ?) LIMIT 1",
          )
          .bind(ctx.orgId, program.id, ctx.envMode, rawEmail, normEmail)
          .first<AffiliateRow>();
    if (!aff && canMintPortalSso) {
      const lookalike = await db
        .prepare("SELECT id FROM affiliates WHERE +org_id = ? AND +program_id = ? AND +env_mode = ? AND normalized_email = ? LIMIT 1")
        .bind(ctx.orgId, program.id, ctx.envMode, normEmail)
        .first<{ id: string }>();
      if (lookalike) {
        return c.json(
          {
            error: {
              code: "partner_email_mismatch",
              message: "A partner in this program already uses a variant of this email address. Use the exact email address of that partner.",
            },
          },
          409,
        );
      }
    }

    // Registered partners require server-verified `customerSignature` or `of_sk_*` so unauthenticated
    // storefront visitors cannot enumerate creators or scrape private VIP coupons. "Registered" is not
    // only "has a password": partners who sign in by email link or Google, or that the brand added and
    // approved, have none. The only profiles an unsigned call may load are advocates this widget
    // itself created for a customer.
    const widgetProvisioned = (() => {
      try {
        return (JSON.parse(aff?.application_answers_json || "{}") as { source?: unknown }).source === REFERRAL_WIDGET_SOURCE;
      } catch {
        return false;
      }
    })();
    const registeredPartner =
      Boolean(aff?.password_hash) || Boolean(aff?.email_verified_at) || (aff?.status === "active" && !widgetProvisioned);
    if (aff && registeredPartner && !canMintPortalSso) {
      return c.json(
        {
          error: {
            code: "customer_signature_required",
            message: "Server-signed X-OpenFiliate-Customer-Signature is required to load registered partner profiles",
          },
        },
        401,
      );
    }

    const now = Date.now();
    const origin = new URL(c.req.url).origin;
    if (!aff) {
      // `affiliates:read` signs an existing partner in. Adding (and approving) one is a change.
      if (sdkAuth.keyType === "secret" && !(sdkAuth.actor && hasActorPermission(sdkAuth.actor, "affiliates:write"))) {
        return c.json(
          {
            error: {
              code: "insufficient_api_key_scope",
              message: "This customer isn't a partner yet, and this secret key can't add partners. Use a key with the 'affiliates:write' scope, or sign the customer instead (customerSignature).",
            },
          },
          403,
        );
      }
      if (!canMintPortalSso && widgetSubnet) {
        const recentIpAdvocates = await db
          .prepare(
            "SELECT COUNT(*) as cnt FROM affiliates WHERE org_id = ? AND program_id = ? AND last_portal_ip_subnet = ? AND created_at >= ?",
          )
          .bind(ctx.orgId, program.id, widgetSubnet, now - 300_000)
          .first<{ cnt: number }>();
        if ((recentIpAdvocates?.cnt ?? 0) >= 15) {
          return c.json(
            { error: { code: "rate_limit_exceeded", message: "Too many referral advocates provisioned from this network" } },
            429,
          );
        }
      }
      const id = createId("aff", now);
      const baseHandle = (rawDisplayName || rawEmail.split("@")[0] || "member")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 16) || "member";
      const taken = await db
        .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND referral_handle = ?")
        .bind(ctx.orgId, program.id, ctx.envMode, baseHandle)
        .first() ?? (await isReservedPartnerHandle(db, ctx.orgId, program.id, baseHandle));
      const handle = taken ? `${baseHandle}_${now.toString(36).slice(-3)}` : baseHandle;
      const defGrp = await db
        .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
        .bind(ctx.orgId, program.id)
        .first<{ id: string }>();

      await db
        .prepare(
          `INSERT INTO affiliates (
             id, org_id, program_id, env_mode, group_id, referral_handle, external_legacy_id,
             email, normalized_email, display_name, status, last_portal_ip_subnet, accepted_terms_version,
             application_answers_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        )
        .bind(
          id,
          ctx.orgId,
          program.id,
          ctx.envMode,
          defGrp?.id ?? null,
          handle,
          // `external_legacy_id` is resolved as a referral identifier by the click endpoint. Only a
          // server-verified caller may set it; otherwise anyone holding the publishable key could
          // register `externalCustomerId: "<someone's handle>"` and capture that partner's clicks.
          canMintPortalSso ? body.externalCustomerId || null : null,
          rawEmail,
          normEmail,
          // Sent from the browser: cut to the display-name limit like every other partner name.
          clampPartnerDisplayName(rawDisplayName) || clampPartnerDisplayName(rawEmail.split("@")[0]) || "Advocate",
          widgetSubnet,
          program.terms_version ?? 1,
          JSON.stringify({ source: REFERRAL_WIDGET_SOURCE }),
          now,
        )
        .run();

      if (program.auto_approve_affiliates === 1 || rawKeyHeader.startsWith("of_sk_")) {
        const approved = await service.approveAffiliate(db, ctx, id, origin, {
          skipStripeSync: !canMintPortalSso,
          suppressWelcomeEmail: !canMintPortalSso,
        });
        aff = approved.affiliate;
      } else {
        return c.json(
          {
            error: {
              code: "application_pending_review",
              message: "Partner application submitted and awaiting manual review",
            },
          },
          403,
        );
      }
    } else if (aff.status === "banned_fraud" || aff.status === "rejected" || aff.status === "paused" || aff.status === "pending") {
      return c.json({ error: { code: "advocate_inactive", message: "Referral advocate profile is inactive" } }, 403);
    }

    const [coupon, shortLink, clicksRow, refCountRow, bal, defRule, guard] = await Promise.all([
      db
        .prepare(
          `SELECT code, buyer_discount_label FROM coupons WHERE +org_id = ? AND affiliate_id = ? AND status = 'active' AND COALESCE(is_safelink, 0) = 0 AND ${USABLE_COUPON_SQL} ORDER BY created_at ASC LIMIT 1`,
        )
        .bind(ctx.orgId, aff.id, now)
        .first<{ code: string; buyer_discount_label: string | null }>(),
      db
        .prepare(`SELECT short_slug FROM referral_links WHERE org_id = ? AND affiliate_id = ? AND ${SHORT_LINK_ON_SQL} ORDER BY created_at ASC LIMIT 1`)
        .bind(ctx.orgId, aff.id)
        .first<{ short_slug: string }>(),
      canMintPortalSso
        ? db
            .prepare("SELECT COALESCE(SUM(clicks_total), 0) as cnt FROM click_daily_rollups WHERE affiliate_id = ?")
            .bind(aff.id)
            .first<{ cnt: number }>()
        : Promise.resolve({ cnt: 0 }),
      canMintPortalSso
        ? db
            .prepare("SELECT COUNT(*) as cnt FROM conversions WHERE affiliate_id = ? AND status NOT IN ('rejected', 'voided', 'clawed_back')")
            .bind(aff.id)
            .first<{ cnt: number }>()
        : Promise.resolve({ cnt: 0 }),
      canMintPortalSso
        ? service.getLedgerDO(ctx.orgId, program.id, ctx.envMode).getAffiliateBalance(aff.id, program.currency)
        : Promise.resolve({ pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0 }),
      db
        .prepare("SELECT calc_type, initial_rate_bps, flat_amount_minor FROM commission_rules WHERE program_id = ? AND active = 1 ORDER BY priority DESC LIMIT 1")
        .bind(program.id)
        .first<{ calc_type: string; initial_rate_bps: number; flat_amount_minor: number }>(),
      db
        .prepare("SELECT buyer_discount_label FROM program_guardrails WHERE program_id = ?")
        .bind(program.id)
        .first<{ buyer_discount_label: string | null }>()
        .catch(() => null),
    ]);

    // A portal sign-in link from the brand's app is embedding the portal: the same plan rule as
    // POST /v1/affiliates/:id/sso-token. Without it the widget still loads and links to the normal portal.
    const embedAllowed = canMintPortalSso ? (await ports.quota.check(ctx, "full_white_label")).allowed : false;
    // The brand vouching for its customer is not the partner proving who they are: `mintedBy` keeps
    // the session away from payout details, sign-in security, team, postback and the account.
    const ssoToken =
      canMintPortalSso && embedAllowed && verifiedBy
        ? await signPayloadToken(
            {
              sub: aff.id,
              orgId: ctx.orgId,
              programId: program.id,
              iat: now,
              jti: createId("jti", now),
              scope: "portal_sso",
              exp: now + 300_000,
              mintedBy: "api_key:referral_widget",
            },
            signingMaster,
          )
        : null;
    if (ssoToken && verifiedBy) {
      await service
        .writeAuditLog(db, ctx.orgId, verifiedBy.actorType, verifiedBy.actorId, "affiliate.sso_token_minted", "affiliate", aff.id, {
          source: "referral_widget",
        })
        .catch(() => {});
    }
    const ownShortUrl = shortLink ? `${origin}/r/${shortLink.short_slug}` : null;
    const referralUrl =
      partnerShareUrl({ landingUrl: program.primary_landing_url, handle: aff.referral_handle, shortUrl: ownShortUrl }) ??
      program.primary_landing_url;
    // Never `/r/<handle>` without a short link of that name: in another program it may belong to someone else.
    const shortUrl = ownShortUrl ?? referralUrl;
    const branding = JSON.parse(program.branding_json || "{}") as { primaryColor?: string };
    // Only what the program actually offers: no default rule advertises no reward, no buyer discount none.
    const commissionLabel: string | null = !defRule
      ? null
      : defRule.calc_type === "flat"
        ? `${formatMinorCurrency(defRule.flat_amount_minor, program.currency)} per referral`
        : `${((defRule.initial_rate_bps ?? 0) / 100).toFixed(0)}% commission`;

    const escWidget = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    const safeBrandClr = generateBrandThemeTokens(branding.primaryColor ?? "#5b6f00").primaryHex;
    const primaryClr = escWidget(safeBrandClr);
    const friendDisc: string | null = coupon?.buyer_discount_label || guard?.buyer_discount_label || null;
    const friendLine = friendDisc
      ? `Friends get ${escWidget(friendDisc)}${coupon?.code ? ` with code <code>${escWidget(coupon.code)}</code>` : ""}.`
      : coupon?.code
        ? `Friends can use code <code>${escWidget(coupon.code)}</code>.`
        : "";
    const portalSsoUrl = withLinkParams(await service.partnerPortalUrl(ctx.orgId, program, { portalOrigin: origin }), { sso: ssoToken });
    const lockedMinor = bal.lockedMinor ?? 0;
    const totalEarnedMinor = bal.pendingMinor + bal.payableMinor + lockedMinor + bal.lifetimePaidMinor;
    const footerSummary = canMintPortalSso
      ? `${clicksRow?.cnt ?? 0} clicks • ${refCountRow?.cnt ?? 0} referrals • ${escWidget(formatMinorCurrency(totalEarnedMinor, program.currency))} earned`
      : `Share your personal link to invite friends`;
    const cardHtml = `<style>:host{display:block}.c{font:13.5px 'Plus Jakarta Sans',system-ui,sans-serif;background:#fcfcf8;border:1px solid #e5e5de;border-radius:16px;padding:18px;color:#292929}.s{color:#686862;font-size:12.5px;margin:4px 0 12px}.r{display:flex;gap:8px;margin-bottom:12px}input{flex:1;padding:8px 10px;border:1px solid #e5e5de;border-radius:10px;background:#fff;font-size:12.5px;color:#292929}button{padding:8px 14px;border-radius:999px;border:0;background:${primaryClr};color:#fff;font-weight:600;font-size:12.5px;cursor:pointer}.f{display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#686862}a{color:${primaryClr};font-weight:600;text-decoration:none}</style><div class="c"><strong>Refer friends to ${escWidget(program.name)}${commissionLabel ? ` — earn ${escWidget(commissionLabel)}` : ""}</strong>${friendLine ? `<div class="s">${friendLine}</div>` : ""}<div class="r"><input readonly value="${escWidget(shortUrl)}"><button type="button" data-of-copy="${escWidget(shortUrl)}">Copy Link</button></div><div class="f"><span>${footerSummary}</span><a href="${escWidget(portalSsoUrl)}" target="_blank" rel="noopener noreferrer">Payouts & Portal →</a></div></div>`;

    return c.json({
      verified: canMintPortalSso,
      program: {
        id: program.id,
        name: program.name,
        currency: program.currency,
        primaryColor: safeBrandClr,
      },
      advocate: {
        id: aff.id,
        displayName: canMintPortalSso ? aff.display_name : (rawDisplayName ?? aff.referral_handle),
        referralHandle: aff.referral_handle,
      },
      referralHandle: aff.referral_handle,
      referralUrl,
      shortUrl,
      couponCode: coupon?.code ?? null,
      friendDiscountLabel: friendDisc,
      advocateRewardLabel: commissionLabel,
      portalSsoUrl,
      cardHtml,
      stats: {
        clicks: clicksRow?.cnt ?? 0,
        referrals: refCountRow?.cnt ?? 0,
        pendingMinor: bal.pendingMinor,
        payableMinor: bal.payableMinor,
        lockedMinor,
        lifetimePaidMinor: bal.lifetimePaidMinor,
        totalEarnedMinor,
        currency: program.currency,
      },
    });
  });

  // =========================================================================
  // 3. MERCHANT CORE REST API (/v1/*)
  // =========================================================================

  // Programs
  app.get("/v1/programs", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // Someone with several programs, but not all, gets the ones they have.
    const has = requestActors.get(c.req.raw)?.programIds ?? null;
    const only = has ? null : (ctx.restrictedProgramId ?? null);
    const session = openReadSession(db, c.req.header("X-D1-Bookmark"));
    const rows = await session.queryable
      .prepare("SELECT * FROM programs WHERE org_id = ? AND (? IS NULL OR id = ?) ORDER BY created_at DESC")
      .bind(ctx.orgId, only, only)
      .all<ProgramRow>();
    const bm = session.getBookmark();
    if (bm) c.header("X-D1-Bookmark", bm);
    return c.json({ data: has ? rows.results.filter((p) => has.includes(p.id)) : rows.results });
  });

  // Program templates: starting points for a new program (every value editable before saving).
  app.get("/v1/program-templates", async (c) => {
    await initRequest(c.req.raw);
    const rawCurrency = (c.req.query("currency") ?? "USD").trim().toUpperCase();
    const currency = /^[A-Z]{3}$/.test(rawCurrency) ? rawCurrency : "USD";
    return c.json({ data: PROGRAM_TEMPLATES.map((t) => describeProgramTemplate(t, currency)) });
  });

  app.post("/v1/programs", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as CreateProgramInput;
    const res = await createProgram(db, ports, service, ctx, body, { actor: requestActors.get(c.req.raw) });
    return c.json(res.body, res.status);
  });

  // Affiliates
  app.get("/v1/affiliates", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // A key restricted to one program only ever sees that program.
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const boundActor = requestActors.get(c.req.raw);
    const canReadLedger = !boundActor || hasActorPermission(boundActor, "ledger:read");
    const page = parsePageRequest((k) => c.req.query(k), { defaultLimit: 1000, maxLimit: 1000 });
    if ("error" in page) return c.json(validationErrorBody([{ field: page.field, message: page.error }]), 400);
    const keyset = keysetClause(page, "a");
    const lf = parseListFilters((k) => c.req.query(k), { statuses: ["pending", "active", "paused", "rejected", "banned_fraud"], alias: "a" });
    if ("error" in lf) return c.json(validationErrorBody([{ field: lf.field, message: lf.error }]), 400);
    const rows = await db
      .prepare(
        `SELECT a.*, COALESCE(b.pending_minor,0) as pending_minor,
                COALESCE(b.payable_minor,0) as payable_minor,
                COALESCE(b.locked_minor,0) as locked_minor,
                COALESCE(b.lifetime_paid_minor,0) as lifetime_paid_minor,
                (SELECT MAX(pca.accepted_at) FROM partner_contract_acceptances pca WHERE pca.affiliate_id = a.id) as terms_accepted_at,
                ${SHARE_SLUG_SQL} as default_link_slug,
                ${PARTNER_ACTIVITY_SQL}
         FROM affiliates a
         LEFT JOIN affiliate_balances_projection b
           ON b.affiliate_id = a.id AND COALESCE(b.env_mode, 'live') = COALESCE(a.env_mode, 'live')
         WHERE a.org_id = ? AND a.env_mode = ? AND (? IS NULL OR a.program_id = ?)${lf.sql}${keyset.sql}
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, ...lf.binds, ...keyset.binds, page.limit + 1)
      .all<Record<string, unknown>>();
    const affPage = buildPage(rows.results as Array<Record<string, unknown> & { created_at?: unknown; id?: unknown }>, page.limit);
    return c.json({
      hasMore: affPage.hasMore,
      nextCursor: affPage.nextCursor,
      data: affPage.data.map((r) => {
        const clean = sanitizeAffiliateRow(r);
        if (!clean || canReadLedger) return clean;
        return {
          ...clean,
          pending_minor: null,
          payable_minor: null,
          locked_minor: null,
          lifetime_paid_minor: null,
        };
      }),
    });
  });

  // Retrieve one partner: same scoping (workspace, mode, a program-limited key's program) and the
  // same row shaping as the list. Anything outside that scope is "not found", never "forbidden".
  app.get("/v1/affiliates/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const boundActor = requestActors.get(c.req.raw);
    const canReadLedger = !boundActor || hasActorPermission(boundActor, "ledger:read");
    const programId = ctx.restrictedProgramId ?? null;
    const row = await db
      .prepare(
        `SELECT a.*, COALESCE(b.pending_minor,0) as pending_minor,
                COALESCE(b.payable_minor,0) as payable_minor,
                COALESCE(b.locked_minor,0) as locked_minor,
                COALESCE(b.lifetime_paid_minor,0) as lifetime_paid_minor,
                (SELECT MAX(pca.accepted_at) FROM partner_contract_acceptances pca WHERE pca.affiliate_id = a.id) as terms_accepted_at,
                ${SHARE_SLUG_SQL} as default_link_slug,
                ${PARTNER_ACTIVITY_SQL}
         FROM affiliates a
         LEFT JOIN affiliate_balances_projection b
           ON b.affiliate_id = a.id AND COALESCE(b.env_mode, 'live') = COALESCE(a.env_mode, 'live')
         WHERE a.id = ? AND a.org_id = ? AND a.env_mode = ? AND (? IS NULL OR a.program_id = ?)
         LIMIT 1`,
      )
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode, programId, programId)
      .first<Record<string, unknown>>();
    const clean = sanitizeAffiliateRow(row);
    if (!clean) return c.json({ error: { code: "not_found", message: "No partner with this id in this workspace." } }, 404);
    if (canReadLedger) return c.json({ data: clean });
    return c.json({ data: { ...clean, pending_minor: null, payable_minor: null, locked_minor: null, lifetime_paid_minor: null } });
  });

  app.post("/v1/affiliates", async (c) => {
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      email: string;
      displayName: string;
      referralHandle: string;
      password?: string;
      parentAffiliateId?: string | null;
      externalLegacyId?: string | null;
      payoutMethodType?: "stripe_connect" | "wise" | "paypal" | "wire" | "manual";
      autoApprove?: boolean;
    };
    fillProgramFromKey(ctx, body);
    const createAffErrors: Array<{ field: string; message: string }> = [];
    if (typeof body?.programId !== "string" || !body.programId.trim()) createAffErrors.push({ field: "programId", message: "programId is required (get it from GET /v1/programs)." });
    if (typeof body?.email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(body.email.trim())) createAffErrors.push({ field: "email", message: "email must be the partner's email address." });
    if (typeof body?.displayName !== "string" || !body.displayName.trim()) createAffErrors.push({ field: "displayName", message: "displayName is required (the partner's name as shown to them and in the console)." });
    else {
      const nameProblem = merchantPartnerDisplayNameError(body.displayName);
      if (nameProblem) createAffErrors.push({ field: "displayName", message: nameProblem });
    }
    if (createAffErrors.length > 0) return c.json(validationErrorBody(createAffErrors), 400);
    // A key limited to one program can only add partners to that program.
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This API key can only add partners to its own program." } }, 403);
    }

    const program = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<ProgramRow>();
    if (!program) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);

    // Cycle prevention & plan-entitlement check for 2-Tier MLM recruitment
    if (body.parentAffiliateId) {
      const mlmQuota = await ports.quota.check(ctx, "enable_mlm");
      if (!mlmQuota.allowed) {
        return c.json({ error: { code: "mlm_not_in_plan", message: mlmQuota.reason ?? "2-tier commissions need the Growth plan or higher" } }, 403);
      }
      // Same rule as PATCH: the parent is an existing partner of this program and environment.
      const parentExists = await db
        .prepare("SELECT id FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ? AND env_mode = ?")
        .bind(body.parentAffiliateId, ctx.orgId, program.id, ctx.envMode)
        .first<{ id: string }>();
      if (!parentExists) {
        return c.json({ error: { code: "invalid_parent_affiliate", message: "Parent affiliate must belong to the same program and environment" } }, 400);
      }
      const allAffs = (
        await db
          .prepare("SELECT id, parent_affiliate_id FROM affiliates WHERE org_id = ? AND program_id = ?")
          .bind(ctx.orgId, program.id)
          .all<{ id: string; parent_affiliate_id: string | null }>()
      ).results;
      const map = new Map(allAffs.map((a) => [a.id, a.parent_affiliate_id]));
      if (hasMlmCycle("__new__", body.parentAffiliateId, (id) => map.get(id) ?? null)) {
        return c.json({ error: { code: "mlm_cycle_detected", message: "Circular MLM parent hierarchy forbidden" } }, 400);
      }
    }

    const now = Date.now();
    const id = createId("aff", now);
    const normEmail = normalizeEmail(body.email);
    const sameEmail = await db
      .prepare("SELECT id, status FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND normalized_email = ? AND gdpr_redacted_at IS NULL LIMIT 1")
      .bind(ctx.orgId, program.id, ctx.envMode, normEmail)
      .first<{ id: string; status: string }>();
    if (sameEmail) {
      return c.json(
        { error: { code: "already_partner", field: "email", message: `This email already belongs to a partner in this program (status: ${sameEmail.status}).`, affiliateId: sameEmail.id } },
        409,
      );
    }
    // Names in non-Latin scripts reduce to nothing here; fall back to a neutral generated handle.
    const handle =
      String(body.referralHandle ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) ||
      `partner-${crypto.randomUUID().slice(0, 6)}`;
    // Pre-check the UNIQUE(org_id, program_id, env_mode, referral_handle) constraint so callers get a 409, not a 500
    const handleTaken = await db
      .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND referral_handle = ? LIMIT 1")
      .bind(ctx.orgId, program.id, ctx.envMode, handle)
      .first<{ id: string }>();
    if (!handleTaken && (await isReservedPartnerHandle(db, ctx.orgId, program.id, handle))) {
      return c.json(
        { error: { code: "handle_taken", message: `"${handle}" was another partner's handle or tracking id, and their old links still use it. Choose a different one.` } },
        409,
      );
    }
    if (handleTaken) {
      return c.json(
        { error: { code: "handle_taken", message: `The referral handle "@${handle}" is already used in this program` } },
        409,
      );
    }
    const pwHash = body.password ? await hashPassword(body.password) : null;
    const defaultGroup = await db
      .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
      .bind(ctx.orgId, program.id)
      .first<{ id: string }>();

    const shouldApprove = body.autoApprove ?? program.auto_approve_affiliates === 1;

    await db
      .prepare(
        `INSERT INTO affiliates (
           id, org_id, program_id, env_mode, group_id, parent_affiliate_id,
           referral_handle, external_legacy_id, email, normalized_email, display_name,
           password_hash, status, payout_method_type, last_portal_ip_subnet, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        program.id,
        ctx.envMode,
        defaultGroup?.id ?? null,
        body.parentAffiliateId ?? null,
        handle,
        body.externalLegacyId ?? null,
        body.email.trim(),
        normEmail,
        body.displayName.trim(),
        pwHash,
        body.payoutMethodType ?? "manual",
        // The brand is calling, not the partner: its address would make the partner look like a buyer on
        // the brand's own network (self-referral check). Set when the partner opens the portal.
        null,
        now,
      )
      .run();

    // Auto-create default short referral link (suffixed when the handle's slug is taken or retired)
    const defaultLinkSlug = await insertDefaultReferralLink(db, {
      orgId: ctx.orgId,
      programId: program.id,
      affiliateId: id,
      slugBase: handle,
      destinationUrl: program.primary_landing_url,
      now,
    });

    if (shouldApprove) {
      const approved = await service.approveAffiliate(db, ctx, id, new URL(c.req.url).origin);
      return c.json(
        {
          data: sanitizeAffiliateRow(approved.affiliate as unknown as Record<string, unknown>),
          autoCoupon: approved.autoCoupon,
          defaultLinkSlug,
          ...(approved.warnings.length ? { warnings: approved.warnings } : {}),
        },
        201,
      );
    }

    const aff = await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(id).first<AffiliateRow>();
    return c.json({ data: sanitizeAffiliateRow(aff as unknown as Record<string, unknown>), autoCoupon: null, defaultLinkSlug }, 201);
  });

  // One call that tells a merchant (or an agent) how far setup has got, so the checklist doesn't
  // need five separate queries and every step is computed the same way everywhere.
  app.get("/v1/setup-status", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const requested = c.req.query("programId");
    if (ctx.restrictedProgramId && requested && requested !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    let programId = ctx.restrictedProgramId ?? (requested || null);
    if (!programId) {
      const pick = await pickProgram(db, ctx.orgId);
      if (!pick.program && pick.reason === "program_required") {
        const problem = programPickProblem(pick, { listChoices: true });
        return c.json({ error: problem.error }, problem.status);
      }
      // No program yet is the first setup step, not an error.
      programId = pick.program?.id ?? null;
    }
    const status = await loadSetupStatus(db, service, ctx, programId);
    if (programId && !status.programId) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    return c.json({ data: status });
  });

  // Change many partners' status in one call. Each row goes through exactly the same rules as
  // PATCH /v1/affiliates/:id (state machine, unban reason, quotas, audit log), and every row
  // reports its own result instead of stopping at the first failure.
  app.post("/v1/affiliates/bulk-status", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      affiliateIds?: unknown;
      status?: string;
      unban?: boolean;
      rejectionReason?: string;
    };
    const ids = Array.isArray(body.affiliateIds) ? body.affiliateIds.filter((x): x is string => typeof x === "string") : [];
    if (ids.length === 0 || ids.length > 200) {
      return c.json(validationErrorBody([{ field: "affiliateIds", message: "Send 1–200 partner ids" }]), 400);
    }
    if (typeof body.status !== "string") {
      return c.json(validationErrorBody([{ field: "status", message: "status is required" }]), 400);
    }
    const forward = new Headers();
    for (const h of ["authorization", "cookie", "x-openfiliate-org", "x-openfiliate-env", "origin", "user-agent", "cf-connecting-ip"]) {
      const v = c.req.header(h);
      if (v) forward.set(h, v);
    }
    forward.set("content-type", "application/json");
    const results: Array<{ affiliateId: string; ok: boolean; status?: number; error?: { code?: string; message?: string } }> = [];
    for (const id of [...new Set(ids)]) {
      const res = await app.request(
        new URL(`/v1/affiliates/${encodeURIComponent(id)}`, c.req.url).toString(),
        {
          method: "PATCH",
          headers: forward,
          body: JSON.stringify({
            status: body.status,
            ...(body.unban ? { unban: true } : {}),
            ...(body.rejectionReason ? { rejectionReason: body.rejectionReason } : {}),
          }),
        },
        c.env,
        c.executionCtx,
      );
      if (res.ok) {
        results.push({ affiliateId: id, ok: true, status: res.status });
      } else {
        const err = ((await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null)?.error;
        results.push({ affiliateId: id, ok: false, status: res.status, error: err ?? { message: `HTTP ${res.status}` } });
      }
    }
    const updated = results.filter((r) => r.ok).length;
    return c.json({ updated, failed: results.length - updated, results });
  });

  app.patch("/v1/affiliates/:id", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const id = c.req.param("id");
    const existing = await db
      .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(id, ctx.orgId)
      .first<AffiliateRow>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Partner not found" } }, 404);
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (ctx.actorType === "api_key" && (existing.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
    }

    const body = (await c.req.json()) as {
      status?: AffiliateRow["status"];
      parentAffiliateId?: string | null;
      groupId?: string | null;
      rejectionReason?: string | null;
      isApprovedAgency?: boolean;
      /** Must be true to lift a fraud ban; a reason is required and the action is audited. */
      unban?: boolean;
    };
    /** Store-credit payouts a fraud ban left locked for a manual review (see the ban branch). */
    const heldStoreCreditItemIds: string[] = [];

    // Partner status state machine. Validated BEFORE any field is written, so a rejected change
    // never leaves a half-applied update behind.
    const PARTNER_STATUSES = ["pending", "active", "paused", "rejected", "banned_fraud"] as const;
    if (body.status !== undefined && !(PARTNER_STATUSES as readonly string[]).includes(body.status)) {
      return c.json(
        validationErrorBody([{ field: "status", message: `status must be one of: ${PARTNER_STATUSES.join(", ")}` }]),
        400,
      );
    }
    if (body.status === "pending" && existing.status !== "pending") {
      return c.json({ error: { code: "invalid_transition", message: "A reviewed partner cannot be moved back to pending" } }, 409);
    }
    // Declining is for applications. An approved partner is paused or banned instead, so they are
    // never sent an "application declined" email months after joining.
    if (body.status === "rejected" && existing.status !== "pending" && existing.status !== "rejected") {
      return c.json(
        {
          error: {
            code: "invalid_transition",
            message: "Only a pending application can be declined. Pause or ban an approved partner instead.",
          },
        },
        409,
      );
    }
    if (existing.status === "banned_fraud" && body.status && body.status !== "banned_fraud") {
      // Lifting a fraud ban is deliberate: it re-enables codes, attribution and payouts.
      if (body.unban !== true || !body.rejectionReason?.trim()) {
        return c.json(
          {
            error: {
              code: "unban_confirmation_required",
              message: "This partner was banned for fraud. To lift the ban send unban: true with a rejectionReason explaining why.",
            },
          },
          409,
        );
      }
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.unbanned", "affiliate", id, {
        reason: body.rejectionReason.trim().slice(0, 500),
        nextStatus: body.status,
      });
    }

    if (body.isApprovedAgency !== undefined) {
      await db
        .prepare("UPDATE affiliates SET is_approved_agency = ? WHERE id = ? AND org_id = ?")
        .bind(body.isApprovedAgency ? 1 : 0, id, ctx.orgId)
        .run();
    }

    if (body.parentAffiliateId !== undefined) {
      if (body.parentAffiliateId) {
        const mlmQuota = await ports.quota.check(ctx, "enable_mlm");
        if (!mlmQuota.allowed) {
          return c.json({ error: { code: "mlm_not_in_plan", message: mlmQuota.reason ?? "2-tier commissions need the Growth plan or higher" } }, 403);
        }
        const parentExists = await db
          .prepare("SELECT id FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ? AND env_mode = ?")
          .bind(body.parentAffiliateId, ctx.orgId, existing.program_id, existing.env_mode || "live")
          .first<{ id: string }>();
        if (!parentExists) {
          return c.json({ error: { code: "invalid_parent_affiliate", message: "Parent affiliate must belong to the same program and environment" } }, 400);
        }
      }
      const allAffs = (
        await db
          .prepare("SELECT id, parent_affiliate_id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ?")
          .bind(ctx.orgId, existing.program_id, existing.env_mode || "live")
          .all<{ id: string; parent_affiliate_id: string | null }>()
      ).results;
      const map = new Map(allAffs.map((a) => [a.id, a.parent_affiliate_id]));
      if (hasMlmCycle(id, body.parentAffiliateId, (x) => map.get(x) ?? null)) {
        return c.json({ error: { code: "mlm_cycle_detected", message: "Circular MLM parent hierarchy forbidden" } }, 400);
      }
      await db
        .prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ? AND org_id = ?")
        .bind(body.parentAffiliateId, id, ctx.orgId)
        .run();
    }

    if (body.groupId !== undefined) {
      if (body.groupId) {
        const grpExists = await db
          .prepare("SELECT id FROM affiliate_groups WHERE id = ? AND org_id = ? AND program_id = ?")
          .bind(body.groupId, ctx.orgId, existing.program_id)
          .first<{ id: string }>();
        if (!grpExists) {
          return c.json({ error: { code: "invalid_group", message: "Affiliate group must belong to the same program" } }, 400);
        }
      }
      await db
        .prepare("UPDATE affiliates SET group_id = ? WHERE id = ? AND org_id = ?")
        .bind(body.groupId, id, ctx.orgId)
        .run();
    }

    const affEnv: "live" | "test" = existing.env_mode === "test" ? "test" : "live";
    const resolveProgramStripePromoClient = async (): Promise<StripePromoSyncClient | null> => {
      const stripeConn = await db
        .prepare(
          "SELECT credentials_enc, config_json FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = 'stripe' AND status = 'active' LIMIT 1",
        )
        .bind(ctx.orgId, existing.program_id)
        .first<{ credentials_enc: string; config_json: string }>()
        .catch(() => null);
      if (!stripeConn) return null;
      try {
        const cfgJson = JSON.parse(stripeConn.config_json || "{}") as { stripeApiKey?: string; stripeApiBase?: string };
        let stripeApiKey = cfgJson.stripeApiKey && cfgJson.stripeApiKey !== "[REDACTED]" ? cfgJson.stripeApiKey : null;
        if (!stripeApiKey && stripeConn.credentials_enc) {
          const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
          const connScope = { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" };
          const dec =
            (secretRes.ok ? await decryptField(stripeConn.credentials_enc, secretRes.secret, connScope) : null) ??
            (bindings.SIGNING_SECRET ? null : await decryptField(stripeConn.credentials_enc, "openfiliate-dev-secret", connScope));
          if (dec?.trim().startsWith("{")) {
            const p = JSON.parse(dec) as { stripeApiKey?: string };
            if (p.stripeApiKey && p.stripeApiKey !== "[REDACTED]") stripeApiKey = p.stripeApiKey;
          }
        }
        return stripeApiKey ? new StripePromoSyncClient(stripeApiKey, cfgJson.stripeApiBase) : null;
      } catch {
        return null;
      }
    };

    // Close the loop with the partner on every status change the merchant makes.
    const notifyPartnerStatus = async (kind: "paused" | "resumed" | "banned", reason: string | null) => {
      const prog = await db.prepare("SELECT name FROM programs WHERE id = ?").bind(existing.program_id).first<{ name: string }>();
      if (!prog || !existing.email) return;
      const mail = renderPartnerStatusChangedEmail(
        {
          brandName: prog.name,
          portalUrl: await service.partnerPortalUrl(ctx.orgId, { id: existing.program_id }, { portalOrigin: new URL(c.req.url).origin }),
          locale: existing.preferred_locale ?? null,
        },
        { displayName: existing.display_name, status: kind, reason },
      );
      await service
        .dispatchAndLogEmail(db, { orgId: ctx.orgId, programId: existing.program_id, template: `partner.status_${kind}`, to: existing.email, fromName: partnerSenderName(prog.name), ...mail })
        .catch(() => {});
    };
    if ((body.status === "paused" || body.status === "rejected") && existing.status === body.status) {
      // Repeating a decision is a no-op: no second email to the partner.
      const current = await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(id).first<AffiliateRow>();
      return c.json({ data: sanitizeAffiliateRow(current as unknown as Record<string, unknown>), unchanged: true });
    }
    if (body.status === "active" && existing.status === "active") {
      // Already approved: no second onboarding and no second welcome email.
      const current = await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(id).first<AffiliateRow>();
      return c.json({ data: sanitizeAffiliateRow(current as unknown as Record<string, unknown>), unchanged: true });
    }
    if (body.status === "active") {
      // If resuming an already-approved partner from 'paused', restore non-expired partner coupons without re-running onboarding!
      if (existing.status === "paused" && existing.approved_at != null) {
        const nowResume = Date.now();
        await db
          .prepare("UPDATE affiliates SET status = 'active', paused_at = NULL, rejection_reason = NULL, left_program_at = NULL WHERE id = ? AND org_id = ?")
          .bind(id, ctx.orgId)
          .run();
        const pausedCoupons = (
          await db
            .prepare(
              `SELECT * FROM coupons
               WHERE org_id = ? AND affiliate_id = ? AND status = 'paused'
                 AND COALESCE(is_safelink, 0) = 0
                 AND (expires_at IS NULL OR expires_at > ?)`,
            )
            .bind(ctx.orgId, id, nowResume)
            .all<CouponRow>()
        ).results;
        if (pausedCoupons.length > 0) {
          const couponDO = service.getCouponDO(ctx.orgId, existing.program_id, affEnv);
          const stripeClient = await resolveProgramStripePromoClient();
          for (const cpn of pausedCoupons) {
            await db.prepare("UPDATE coupons SET status = 'active', updated_at = ? WHERE id = ?").bind(nowResume, cpn.id).run();
            await couponDO.upsertCouponQuota({
              code: cpn.code,
              couponId: cpn.id,
              affiliateId: cpn.affiliate_id,
              status: "active",
              maxRedemptions: cpn.max_redemptions,
              redeemedCount: cpn.redeemed_count,
              newCustomersOnly: cpn.new_customers_only === 1,
              expiresAt: cpn.expires_at,
              rewardPayload: couponRewardPayload(cpn),
            });
            if (cpn.stripe_promotion_code_id && stripeClient) {
              await stripeClient.setPromotionCodeActive(cpn.stripe_promotion_code_id, true).catch(() => {});
            }
          }
        }
        await service.emitOutboundEvent(db, { ...ctx, envMode: affEnv }, existing.program_id, "affiliate.resumed", {
          affiliateId: id,
          restoredCoupons: pausedCoupons.length,
        });
        await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.resumed", "affiliate", id, {
          restoredCoupons: pausedCoupons.length,
        });
        await notifyPartnerStatus("resumed", null);
        const resumed = await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(id).first<AffiliateRow>();
        return c.json({ data: sanitizeAffiliateRow(resumed as unknown as Record<string, unknown>) });
      }
      const res = await service.approveAffiliate(db, ctx, id, new URL(c.req.url).origin);
      await service
        .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.approved", "affiliate", id, {
          previousStatus: existing.status,
        })
        .catch(() => {});
      return c.json({
        data: sanitizeAffiliateRow(res.affiliate as unknown as Record<string, unknown>),
        autoCoupon: res.autoCoupon,
        ...(res.warnings.length ? { warnings: res.warnings } : {}),
      });
    }

    if (body.status === "rejected") {
      const reason = body.rejectionReason?.trim() || null;
      await db
        .prepare("UPDATE affiliates SET status = 'rejected', rejection_reason = ?, rejected_at = ?, left_program_at = NULL WHERE id = ? AND org_id = ?")
        .bind(reason, Date.now(), id, ctx.orgId)
        .run();
      // A rejected partner's codes must stop working too (in D1, the coupon coordinator and Stripe),
      // otherwise buyers keep redeeming them and the program keeps paying a partner it removed.
      {
        const nowRej = Date.now();
        const liveCoupons = (
          await db
            .prepare("SELECT * FROM coupons WHERE org_id = ? AND affiliate_id = ? AND status = 'active'")
            .bind(ctx.orgId, id)
            .all<CouponRow>()
        ).results;
        if (liveCoupons.length > 0) {
          const rejCouponDO = service.getCouponDO(ctx.orgId, existing.program_id, affEnv);
          const rejStripe = await resolveProgramStripePromoClient();
          for (const cpn of liveCoupons) {
            await db.prepare("UPDATE coupons SET status = 'paused', updated_at = ? WHERE id = ?").bind(nowRej, cpn.id).run();
            await rejCouponDO.upsertCouponQuota({
              code: cpn.code,
              couponId: cpn.id,
              affiliateId: cpn.affiliate_id,
              status: "paused",
              maxRedemptions: cpn.max_redemptions,
              redeemedCount: cpn.redeemed_count,
              newCustomersOnly: cpn.new_customers_only === 1,
              expiresAt: cpn.expires_at,
              rewardPayload: {},
            });
            if (cpn.stripe_promotion_code_id && rejStripe) {
              await rejStripe.setPromotionCodeActive(cpn.stripe_promotion_code_id, false).catch(() => {});
            }
          }
        }
      }
      const prog = await db.prepare("SELECT * FROM programs WHERE id = ?").bind(existing.program_id).first<ProgramRow>();
      if (prog) {
        // Say when they may apply again (the program's re-apply rule: null = 30 days, 0 = now, -1 = never).
        const reapplyRow = await db
          .prepare("SELECT reapply_cooldown_days FROM program_guardrails WHERE program_id = ? AND org_id = ?")
          .bind(existing.program_id, ctx.orgId)
          .first<{ reapply_cooldown_days: number | null }>()
          .catch(nullIfMissingSchema);
        const reapplyDays = reapplyRow?.reapply_cooldown_days ?? 30;
        const reapplyAfterDate = reapplyDays < 0 ? null : new Date(Date.now() + reapplyDays * 86_400_000).toISOString().slice(0, 10);
        const mail = renderPartnerRejectedEmail(
          {
            brandName: prog.name,
            portalUrl: await service.partnerPortalUrl(ctx.orgId, prog, { portalOrigin: new URL(c.req.url).origin }),
            locale: existing.preferred_locale ?? null,
          },
          { displayName: existing.display_name, reason, reapplyAfterDate },
        );
        await service.dispatchAndLogEmail(db, {
          orgId: ctx.orgId,
          programId: existing.program_id,
          template: "partner.application_rejected",
          to: existing.email,
          fromName: partnerSenderName(prog.name),
          ...mail,
        });
      }
      await service.emitOutboundEvent(db, { ...ctx, envMode: affEnv }, existing.program_id, "affiliate.rejected", { affiliateId: id, reason });
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.rejected", "affiliate", id, { reason });
    } else if (body.status === "banned_fraud") {
      const now = Date.now();
      const reason = body.rejectionReason?.trim() || "Banned for policy / fraud violation";
      await db
        .prepare("UPDATE affiliates SET status = 'banned_fraud', rejection_reason = ?, password_updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(reason, now, id, ctx.orgId)
        .run();

      // Pause all active coupons in D1 & CouponCoordinatorDO + deactivate synced Stripe Promotion Codes immediately!
      const activeCoupons = (
        await db
          .prepare("SELECT * FROM coupons WHERE org_id = ? AND affiliate_id = ? AND status = 'active'")
          .bind(ctx.orgId, id)
          .all<CouponRow>()
      ).results;
      const couponDO = service.getCouponDO(ctx.orgId, existing.program_id, affEnv);
      const stripeClient = await resolveProgramStripePromoClient();

      for (const cpn of activeCoupons) {
        await db.prepare("UPDATE coupons SET status = 'paused', updated_at = ? WHERE id = ?").bind(now, cpn.id).run();
        await couponDO.upsertCouponQuota({
          code: cpn.code,
          couponId: cpn.id,
          affiliateId: cpn.affiliate_id,
          status: "paused",
          maxRedemptions: cpn.max_redemptions,
          redeemedCount: cpn.redeemed_count,
          newCustomersOnly: cpn.new_customers_only === 1,
          expiresAt: cpn.expires_at,
          rewardPayload: {},
        });
        if (cpn.stripe_promotion_code_id && stripeClient) {
          await stripeClient.setPromotionCodeActive(cpn.stripe_promotion_code_id, false).catch(() => {});
        }
      }

      // CRITICAL (`MON-06`): First fail-unlock any unsent `'locked'` payout_items (`external_transfer_id IS NULL`)
      // back to `'approved'` payable BEFORE clawing back unpaid commissions so locked-but-unsent fraudster funds are clawed back cleanly!
      const unsentLockedItems = (
        await db
          .prepare("SELECT id, payout_rail FROM payout_items WHERE org_id = ? AND affiliate_id = ? AND status = 'locked' AND external_transfer_id IS NULL")
          .bind(ctx.orgId, id)
          .all<{ id: string; payout_rail: string | null }>()
      ).results;
      // A store-credit payout can be issued in the store (gift card, store balance) without a
      // transfer id coming back here, so "unsent" is not provable: leave those locked for a
      // manual review instead of releasing money that may already be in the partner's hands.
      for (const li of unsentLockedItems) {
        if (li.payout_rail === "store_credit") {
          heldStoreCreditItemIds.push(li.id);
          continue;
        }
        await service.failAndUnlockPayoutItem(db, { ...ctx, envMode: affEnv }, li.id, `Partner banned for fraud: ${reason}`).catch(() => {});
      }

      // Void all unpaid pending/flagged_hold AND claw back unpaid approved commissions in ProgramLedgerDO + D1
      const unpaidComms = (
        await db
          .prepare("SELECT * FROM commissions WHERE org_id = ? AND affiliate_id = ? AND status IN ('pending', 'flagged_hold', 'approved')")
          .bind(ctx.orgId, id)
          .all<CommissionRow>()
      ).results;
      const ledgerDO = service.getLedgerDO(ctx.orgId, existing.program_id, affEnv);
      let voidedCount = 0;
      for (const com of unpaidComms) {
        if (com.status === "pending" && com.amount_minor > 0) {
          await ledgerDO.postTransaction(
            ctx.orgId,
            existing.program_id,
            {
              txId: createId("jtx", now),
              idempotencyKey: `ban_void:${com.id}`,
              txType: "pending_adjustment",
              currency: com.currency,
              referenceType: "fraud_ban",
              referenceId: com.id,
              memo: `Voided pending commission on fraud ban (${reason})`,
              lines: buildPendingAdjustmentLines(id, com.amount_minor),
            },
            now,
            affEnv,
          );
        } else if (com.status === "approved" && com.amount_minor > 0) {
          await ledgerDO.postTransaction(
            ctx.orgId,
            existing.program_id,
            {
              txId: createId("jtx", now),
              idempotencyKey: `ban_clawback:${com.id}`,
              txType: "clawback",
              currency: com.currency,
              referenceType: "fraud_ban",
              referenceId: com.id,
              memo: `Clawed back unpaid approved commission on fraud ban (${reason})`,
              lines: buildClawbackLines(id, com.amount_minor),
            },
            now,
            affEnv,
          );
        }
        await db
          .prepare("UPDATE commissions SET status = ?, amount_minor = 0, updated_at = ?, reversal_code = 'partner_removed', reversal_note = NULL WHERE id = ?")
          .bind(com.status === "approved" ? "clawed_back" : "voided", now, com.id)
          .run();
        voidedCount++;
      }
      // Handle co-partner (`split_50_50`) & Tier-2 MLM commissions on open conversions (including `partially_refunded`) so zero `AFF_PENDING` funds are stranded!
      const affectedConvs = (
        await db
          .prepare("SELECT id FROM conversions WHERE org_id = ? AND affiliate_id = ? AND status IN ('pending', 'flagged_hold', 'partially_refunded')")
          .bind(ctx.orgId, id)
          .all<{ id: string }>()
      ).results;
      for (const cv of affectedConvs) {
        const survivingTier1 = await db
          .prepare(
            `SELECT cm.affiliate_id FROM commissions cm
             JOIN affiliates a ON a.id = cm.affiliate_id
             WHERE cm.conversion_id = ? AND cm.org_id = ? AND cm.commission_tier = 1
               AND cm.affiliate_id != ? AND cm.status IN ('pending', 'flagged_hold') AND a.status = 'active'
             LIMIT 1`,
          )
          .bind(cv.id, ctx.orgId, id)
          .first<{ affiliate_id: string }>();
        if (survivingTier1) {
          // Promote surviving innocent split_50_50 co-partner on the conversion so their 50% commission still matures!
          await db
            .prepare("UPDATE conversions SET affiliate_id = ? WHERE id = ? AND org_id = ?")
            .bind(survivingTier1.affiliate_id, cv.id, ctx.orgId)
            .run();
        } else {
          // No surviving Tier-1 partner -> void any Tier-2 MLM parent pending commissions on this conversion too!
          const orphanTier2 = (
            await db
              .prepare(
                "SELECT * FROM commissions WHERE conversion_id = ? AND org_id = ? AND affiliate_id != ? AND status IN ('pending', 'flagged_hold')",
              )
              .bind(cv.id, ctx.orgId, id)
              .all<CommissionRow>()
          ).results;
          for (const t2 of orphanTier2) {
            if (t2.status === "pending" && t2.amount_minor > 0) {
              await ledgerDO.postTransaction(
                ctx.orgId,
                existing.program_id,
                {
                  txId: createId("jtx", now),
                  idempotencyKey: `ban_void_t2:${t2.id}`,
                  txType: "pending_adjustment",
                  currency: t2.currency,
                  referenceType: "fraud_ban",
                  referenceId: t2.id,
                  memo: `Voided Tier-2 commission due to downline fraud ban (${reason})`,
                  lines: buildPendingAdjustmentLines(t2.affiliate_id, t2.amount_minor),
                },
                now,
                affEnv,
              );
            }
            await db
              .prepare("UPDATE commissions SET status = 'voided', amount_minor = 0, updated_at = ?, reversal_code = 'rejected', reversal_note = NULL WHERE id = ?")
              .bind(now, t2.id)
              .run();
            voidedCount++;
          }
          await db
            .prepare("UPDATE conversions SET status = 'rejected' WHERE id = ? AND org_id = ?")
            .bind(cv.id, ctx.orgId)
            .run();
        }
      }
      if (voidedCount > 0) await ledgerDO.flushOutboxToD1();

      // Close open fraud_flags, detach unpaid customers, and reject pending withdrawal requests!
      await db.batch([
        db
          .prepare("UPDATE fraud_flags SET resolution = 'confirmed_fraud', resolved_at = ? WHERE +org_id = ? AND affiliate_id = ? AND resolution = 'open'")
          .bind(now, ctx.orgId, id),
        db
          .prepare("UPDATE customers SET attribution_blocked = 1, updated_at = ? WHERE org_id = ? AND affiliate_id = ? AND paid_invoice_count = 0")
          .bind(now, ctx.orgId, id),
        db
          .prepare("UPDATE payout_requests SET status = 'rejected', note = ?, processed_at = ? WHERE +org_id = ? AND affiliate_id = ? AND status IN ('requested', 'held_missing_tax')")
          // The brand's reason stays in the audit log.
          .bind("Partner removed from the program", now, ctx.orgId, id),
      ]);

      await service.emitOutboundEvent(db, { ...ctx, envMode: affEnv }, existing.program_id, "affiliate.banned", {
        affiliateId: id,
        reason,
        pausedCoupons: activeCoupons.length,
        voidedCommissions: voidedCount,
      });
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.banned_fraud", "affiliate", id, {
        reason,
        pausedCoupons: activeCoupons.length,
        voidedCommissions: voidedCount,
      });
      if (existing.status !== "banned_fraud") await notifyPartnerStatus("banned", null);
    } else if (body.status === "paused") {
      const nowPause = Date.now();
      // The reason is shown to the partner and kept until the partner is resumed.
      const pauseReason = body.rejectionReason?.trim().slice(0, 500) || null;
      await db
        // A brand pause is never "the partner left" (even if the note looks like it).
        .prepare("UPDATE affiliates SET status = 'paused', paused_at = ?, rejection_reason = ?, left_program_at = NULL WHERE id = ? AND org_id = ?")
        .bind(nowPause, pauseReason, id, ctx.orgId)
        .run();
      const activeCoupons = (
        await db
          .prepare("SELECT * FROM coupons WHERE org_id = ? AND affiliate_id = ? AND status = 'active'")
          .bind(ctx.orgId, id)
          .all<CouponRow>()
      ).results;
      const couponDO = service.getCouponDO(ctx.orgId, existing.program_id, affEnv);
      const stripeClient = activeCoupons.length > 0 ? await resolveProgramStripePromoClient() : null;
      for (const cpn of activeCoupons) {
        await db.prepare("UPDATE coupons SET status = 'paused', updated_at = ? WHERE id = ?").bind(nowPause, cpn.id).run();
        await couponDO.upsertCouponQuota({
          code: cpn.code,
          couponId: cpn.id,
          affiliateId: cpn.affiliate_id,
          status: "paused",
          maxRedemptions: cpn.max_redemptions,
          redeemedCount: cpn.redeemed_count,
          newCustomersOnly: cpn.new_customers_only === 1,
          expiresAt: cpn.expires_at,
          rewardPayload: {},
        });
        if (cpn.stripe_promotion_code_id && stripeClient) {
          await stripeClient.setPromotionCodeActive(cpn.stripe_promotion_code_id, false).catch(() => {});
        }
      }
      await service.emitOutboundEvent(db, { ...ctx, envMode: affEnv }, existing.program_id, "affiliate.paused", {
        affiliateId: id,
        pausedCoupons: activeCoupons.length,
      });
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "affiliate.paused", "affiliate", id, {
        ...(pauseReason ? { reason: pauseReason } : {}),
        pausedCoupons: activeCoupons.length,
      });
      if (existing.status === "active") await notifyPartnerStatus("paused", pauseReason);
    } else if (body.status) {
      await db
        // "Left the program" describes a paused partner only; any other status ends it.
        .prepare("UPDATE affiliates SET status = ?, left_program_at = CASE WHEN ? = 'paused' THEN left_program_at ELSE NULL END WHERE id = ? AND org_id = ?")
        .bind(body.status, body.status, id, ctx.orgId)
        .run();
      await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", `affiliate.${body.status}`, "affiliate", id);
    }

    const aff = await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(id).first<AffiliateRow>();
    return c.json({
      data: sanitizeAffiliateRow(aff as unknown as Record<string, unknown>),
      ...(heldStoreCreditItemIds.length > 0
        ? {
            heldPayoutItemIds: heldStoreCreditItemIds,
            notice: `${heldStoreCreditItemIds.length} store-credit payout${heldStoreCreditItemIds.length === 1 ? " was" : "s were"} left locked for review: store credit may already have been issued. Check it in your store, then settle or fail the payout in Payouts.`,
          }
        : {}),
    });
  });

  // Embedded In-App Partner Dashboard SSO Token
  app.post("/v1/affiliates/:id/sso-token", async (c) => {
    const { ctx, db, bindings, service, ports } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    // Embedding the partner portal in your own app is part of full white-label (Scale and above).
    const embedGate = await ports.quota.check(ctx, "full_white_label");
    if (!embedGate.allowed) {
      return c.json(
        {
          error: {
            code: "plan_upgrade_required",
            message: embedGate.reason ?? "Embedding the portal in your app needs the Scale plan or higher",
            upgradeTier: embedGate.upgradeTier,
          },
        },
        403,
      );
    }
    const id = c.req.param("id");
    const aff = await db
      .prepare("SELECT id, program_id, status, env_mode FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(id, ctx.orgId)
      .first<{ id: string; program_id: string; status: string; env_mode: string | null }>();
    if (!aff) return c.json({ error: { code: "affiliate_not_found", message: "Affiliate not found" } }, 404);
    if (ctx.restrictedProgramId && aff.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (ctx.actorType === "api_key" && (aff.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
    }
    if (aff.status === "banned_fraud" || aff.status === "rejected") {
      return c.json({ error: { code: "account_suspended", message: "Cannot mint SSO token for banned or rejected partner" } }, 403);
    }

    const nowSso = Date.now();
    const expiresAt = nowSso + 300_000;
    const token = await signPayloadToken(
      {
        sub: aff.id,
        orgId: ctx.orgId,
        programId: aff.program_id,
        iat: nowSso,
        jti: createId("jti", nowSso),
        scope: "portal_sso",
        exp: expiresAt,
        // A console user opening a partner's portal is a preview, not the partner. A server-to-server
        // mint (API key or OAuth app: the brand's own app signing in its user) works in this brand's
        // portal, but it is the brand vouching, not the partner proving who they are: it can't change
        // where money goes or sign-in security, and other workspaces never accept it.
        ...(ctx.actorType === "merchant_user"
          ? { impersonatedBy: ctx.actorId || "console" }
          : { mintedBy: `${ctx.actorType ?? "api_key"}:${ctx.actorId ?? "unknown"}` }),
      },
      secretRes.secret,
    );
    // Every mint is on the record: it grants access to a partner's portal.
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "console", "affiliate.sso_token_minted", "affiliate", aff.id, {
        preview: ctx.actorType === "merchant_user",
      })
      .catch(() => {});
    const origin = new URL(c.req.url).origin;
    return c.json({ token, embedUrl: withPortalProgram(`${origin}/portal?sso=${encodeURIComponent(token)}`, aff.program_id), expiresAt });
  });

  // GDPR Right-to-Erasure (Preserves 7-year immutable ledger!)
  const handleGdprErase = async (c: { req: { raw: Request; param: (k: string) => string }; json: (b: unknown) => Response }) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    await service.gdprEraseAffiliate(db, ctx, c.req.param("id"));
    return c.json({ erased: true, ledgerIntegrityPreserved: true });
  };
  app.delete("/v1/affiliates/:id/gdpr-erase", handleGdprErase);
  app.post("/v1/affiliates/:id/gdpr-erase", handleGdprErase);

  const handleCustomerGdprErase = async (c: {
    req: { raw: Request; param: (k: string) => string };
    json: (b: unknown, s?: 200 | 403 | 404) => Response;
  }) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const cid = c.req.param("id");
    if (ctx.restrictedProgramId) {
      const cRow = await db.prepare("SELECT program_id FROM customers WHERE id = ? AND org_id = ?").bind(cid, ctx.orgId).first<{ program_id: string }>();
      if (cRow && cRow.program_id !== ctx.restrictedProgramId) {
        return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
      }
    }
    const res = await service.gdprEraseCustomer(db, ctx, cid);
    if (!res.erased) return c.json({ error: { code: "not_found", message: "Customer not found" } }, 404);
    return c.json({ erased: true, ledgerIntegrityPreserved: true });
  };
  app.delete("/v1/customers/:id/gdpr-erase", handleCustomerGdprErase);
  app.post("/v1/customers/:id/gdpr-erase", handleCustomerGdprErase);

  // One visitor's click, by the id in their `_of_clk` cookie: most visitors who ask never became a customer.
  const handleClickGdprErase = async (c: {
    req: { raw: Request; param: (k: string) => string };
    json: (b: unknown, s?: 200 | 403 | 404) => Response;
  }) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const res = await service.gdprEraseClick(db, ctx, c.req.param("id"));
    if (res === "other_program") {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (res === "not_found") return c.json({ error: { code: "click_not_found", message: "No click with this id, so nothing is stored about it" } }, 404);
    return c.json({ erased: true, ledgerIntegrityPreserved: true });
  };
  app.delete("/v1/clicks/:id/gdpr-erase", handleClickGdprErase);
  app.post("/v1/clicks/:id/gdpr-erase", handleClickGdprErase);

  // Coupons & Rotation
  app.get("/v1/coupons", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // A key restricted to one program only ever sees that program.
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const includeSafelinks = c.req.query("includeSafelinks") === "1" ? 1 : 0;
    const affiliateId = c.req.query("affiliateId") || null;
    const couponPage = parsePageRequest((k) => c.req.query(k), { defaultLimit: 500, maxLimit: 1000 });
    if ("error" in couponPage) return c.json(validationErrorBody([{ field: couponPage.field, message: couponPage.error }]), 400);
    const couponKeyset = keysetClause(couponPage);
    const rows = await db
      .prepare(
        `SELECT * FROM coupons WHERE ${affiliateId ? "+org_id = ? AND affiliate_id = ?" : "org_id = ?"} AND env_mode = ? AND (? IS NULL OR program_id = ?) AND (COALESCE(is_safelink, 0) = 0 OR ? = 1)${couponKeyset.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ...(affiliateId ? [affiliateId] : []), ctx.envMode, programId ?? null, programId ?? null, includeSafelinks, ...couponKeyset.binds, couponPage.limit + 1)
      .all<CouponRow>();
    return c.json(buildPage(rows.results as Array<CouponRow & { created_at?: unknown; id?: unknown }>, couponPage.limit));
  });

  // Retrieve one coupon, scoped exactly like the list (a Safelink code is returned by its id).
  app.get("/v1/coupons/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? null;
    const row = await db
      .prepare("SELECT * FROM coupons WHERE id = ? AND org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) LIMIT 1")
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode, programId, programId)
      .first<CouponRow>();
    if (!row) return c.json({ error: { code: "not_found", message: "No coupon with this id in this workspace." } }, 404);
    return c.json({ data: row });
  });

  app.post("/v1/coupons", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      affiliateId: string;
      code: string;
      buyerDiscountLabel?: string;
      commissionOverrideBps?: number;
      maxRedemptions?: number;
      newCustomersOnly?: boolean;
      stripePromotionCodeId?: string;
      appleOfferIdentifier?: string | null;
      googlePlayOfferId?: string | null;
      mobileOfferingKey?: string | null;
      expiresAt?: number;
    };
    const offerFields = readAppOffers(body);
    if (offerFields.errors.length > 0) return c.json(validationErrorBody(offerFields.errors), 400);
    const programProblem = await fillBodyProgram(db, ctx, body);
    if (programProblem) return c.json({ error: programProblem.error }, programProblem.status);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const affOwned = await db
      .prepare("SELECT id, status, env_mode FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(body.affiliateId, ctx.orgId, body.programId)
      .first<{ id: string; status: string; env_mode: string | null }>();
    if (!affOwned) return c.json({ error: { code: "affiliate_not_found", message: "Partner not found in program" } }, 404);
    if ((affOwned.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `Partner belongs to '${affOwned.env_mode || "live"}' mode` } }, 400);
    }
    if (affOwned.status !== "active") {
      return c.json({ error: { code: "affiliate_inactive", message: `Cannot create coupon for '${affOwned.status}' partner` } }, 400);
    }
    // Codes are matched case-insensitively (stored upper-case, letters/digits/-/_ only), like
    // Stripe promotion codes. Reject unusable codes and taken codes with a clear message BEFORE
    // anything is created in Stripe, so a failed create never leaves an orphan promotion code.
    const normalizedCode = normalizeCouponCode(String(body.code ?? ""));
    if (normalizedCode.length < 3 || normalizedCode.length > 24) {
      return c.json(
        { error: { code: "invalid_coupon_code", field: "code", message: "Code must be 3-24 letters, digits, '-' or '_' (case does not matter)" } },
        400,
      );
    }
    if (body.commissionOverrideBps != null && !(Number.isInteger(body.commissionOverrideBps) && body.commissionOverrideBps >= 0 && body.commissionOverrideBps <= 10_000)) {
      return c.json(
        { error: { code: "invalid_commission_override", message: "commissionOverrideBps must be an integer between 0 and 10000 (basis points)" } },
        400,
      );
    }
    const overrideDenied = commissionOverridePermissionError(c.req.raw, body.commissionOverrideBps != null);
    if (overrideDenied) return c.json(overrideDenied, 403);
    if (body.maxRedemptions != null && !(Number.isInteger(body.maxRedemptions) && body.maxRedemptions >= 1)) {
      return c.json({ error: { code: "invalid_max_redemptions", message: "maxRedemptions must be a positive integer" } }, 400);
    }
    const taken = await db
      .prepare("SELECT affiliate_id, status FROM coupons WHERE org_id = ? AND program_id = ? AND env_mode = ? AND code = ?")
      .bind(ctx.orgId, body.programId, ctx.envMode, normalizedCode)
      .first<{ affiliate_id: string; status: string }>();
    if (taken) {
      return c.json(
        {
          error: {
            code: "coupon_code_taken",
            field: "code",
            message:
              taken.status === "rotated_leaked"
                ? `${normalizedCode} was retired as leaked and cannot be reused; pick a new code`
                : `${normalizedCode} is already used in this program; each code belongs to one partner`,
          },
        },
        409,
      );
    }
    // A checkout can't tell two programs' identical codes apart, and a code the merchant already runs
    // as their own discount in a connected store (e.g. Shopify) must stay theirs.
    const brandEnv: "live" | "test" = ctx.envMode === "test" ? "test" : "live";
    if (await couponCodeInOtherProgram(db, { orgId: ctx.orgId, programId: body.programId, envMode: brandEnv }, normalizedCode)) {
      return c.json(
        { error: { code: "coupon_code_taken", field: "code", message: otherProgramCodeMessage(normalizedCode) } },
        409,
      );
    }
    const storeLookup = await service.lookupStoreDiscountCode(ctx.orgId, body.programId, normalizedCode, brandEnv);
    if (storeLookup === "exists") {
      return c.json(
        {
          error: {
            code: "coupon_code_taken",
            field: "code",
            message: `${normalizedCode} already exists in your connected store as a different discount; pick a different code`,
          },
        },
        409,
      );
    }
    if (storeLookup === "error") {
      return c.json(
        { error: { code: "store_unavailable", field: "code", message: "We couldn't check this code with your store right now. Please try again in a moment." } },
        502,
      );
    }
    const coupon = await service.createAndSyncCoupon(db, ctx, { ...body, ...offerFields.offers, code: normalizedCode });
    const stripeSync = coupon.stripe_promotion_code_id
      ? "synced"
      : (await service.isStripePromoSyncConfigured(db, ctx.orgId, body.programId))
        ? "failed"
        : "not_configured";
    return c.json({ data: coupon, stripeSync }, 201);
  });

  app.post("/v1/coupons/:id/rotate", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const existing = await db
      .prepare("SELECT code, program_id, env_mode FROM coupons WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ code: string; program_id: string; env_mode: string | null }>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Coupon not found" } }, 404);
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (ctx.actorType === "api_key" && (existing.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as { replacementCode?: string; newCode?: string; reason?: string };
    let replacementCode = (body.replacementCode ?? body.newCode ?? "").trim();
    if (!replacementCode) {
      replacementCode = `${existing.code.slice(0, 16)}${createId("cpn").slice(-4).toUpperCase()}`;
    }
    try {
      const result = await service.rotateCoupon(db, ctx, c.req.param("id"), replacementCode, body.reason);
      return c.json({ data: result });
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === "coupon_not_rotatable" || code === "partner_not_active" || code === "coupon_code_taken") {
        return c.json({ error: { code, message: (err as Error).message } }, 409);
      }
      if (code === "invalid_coupon_code") {
        return c.json({ error: { code, field: "replacementCode", message: (err as Error).message } }, 400);
      }
      throw err;
    }
  });

  app.patch("/v1/coupons/:id", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const id = c.req.param("id");
    const existing = await db
      .prepare("SELECT * FROM coupons WHERE id = ? AND org_id = ?")
      .bind(id, ctx.orgId)
      .first<CouponRow>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Coupon not found" } }, 404);
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const body = (await c.req.json()) as {
      status?: string;
      buyerDiscountLabel?: string;
      maxRedemptions?: number | null;
      newCustomersOnly?: boolean;
      expiresAt?: number | null;
      commissionOverrideBps?: number | null;
      mobileOfferingKey?: string | null;
      appleOfferIdentifier?: string | null;
      googlePlayOfferId?: string | null;
    };
    const { offers, errors: offerErrors } = readAppOffers(body);
    if (offerErrors.length > 0) return c.json(validationErrorBody(offerErrors), 400);
    let nextStatus: CouponRow["status"] = existing.status;
    if (body.status !== undefined) {
      const normalizedStatus = body.status.trim().toLowerCase();
      if (normalizedStatus === "disabled" || normalizedStatus === "revoked" || normalizedStatus === "paused") {
        nextStatus = "paused";
      } else if (normalizedStatus === "rotated" || normalizedStatus === "rotated_leaked") {
        nextStatus = "rotated_leaked";
      } else if (normalizedStatus === "active" || normalizedStatus === "expired") {
        nextStatus = normalizedStatus;
      } else {
        return c.json({ error: { code: "invalid_status", message: "Unsupported coupon status" } }, 400);
      }
    }
    // Bounds: a commission override is a rate in basis points (0–100%), never a multiplier; caps and
    // expiry must be sane integers. Without this a `coupons:write` actor could grant 500% commission.
    const isIntInRange = (v: unknown, min: number, max: number) =>
      typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
    if (body.commissionOverrideBps != null && !isIntInRange(body.commissionOverrideBps, 0, 10_000)) {
      return c.json(
        { error: { code: "invalid_commission_override", message: "commissionOverrideBps must be an integer between 0 and 10000 (basis points)" } },
        400,
      );
    }
    const overrideDenied = commissionOverridePermissionError(
      c.req.raw,
      body.commissionOverrideBps !== undefined && (body.commissionOverrideBps ?? null) !== (existing.commission_override_bps ?? null),
    );
    if (overrideDenied) return c.json(overrideDenied, 403);
    if (body.maxRedemptions != null && !isIntInRange(body.maxRedemptions, 1, 1_000_000_000)) {
      return c.json(
        { error: { code: "invalid_max_redemptions", message: "maxRedemptions must be a positive integer or null" } },
        400,
      );
    }
    if (body.expiresAt != null && !isIntInRange(body.expiresAt, 1, 32_503_680_000_000)) {
      return c.json(
        { error: { code: "invalid_expires_at", message: "expiresAt must be a Unix epoch in milliseconds or null" } },
        400,
      );
    }
    // State machine: a code retired as leaked has a live replacement and must stay retired; a code
    // can only be (re)activated for a partner who is currently active.
    if (existing.status === "rotated_leaked" && nextStatus !== "rotated_leaked") {
      return c.json(
        { error: { code: "coupon_rotated", message: "A rotated (leaked) code stays retired; manage its replacement code instead" } },
        409,
      );
    }
    if (nextStatus === "active" && existing.status !== "active") {
      if (existing.status === "rotated_leaked") {
        return c.json(
          { error: { code: "coupon_rotated", message: "A rotated (leaked) code cannot be reactivated; use its replacement code" } },
          409,
        );
      }
      const owner = await db
        .prepare("SELECT status FROM affiliates WHERE id = ? AND org_id = ?")
        .bind(existing.affiliate_id, ctx.orgId)
        .first<{ status: string }>();
      if (owner && owner.status !== "active") {
        return c.json(
          { error: { code: "partner_not_active", message: `Cannot activate a code for a partner in '${owner.status}' status` } },
          409,
        );
      }
    }
    const nextLabel = body.buyerDiscountLabel !== undefined ? body.buyerDiscountLabel : existing.buyer_discount_label;
    const nextMax = body.maxRedemptions !== undefined ? body.maxRedemptions : existing.max_redemptions;
    const nextNewOnly = body.newCustomersOnly !== undefined ? (body.newCustomersOnly ? 1 : 0) : existing.new_customers_only;
    const nextExpires = body.expiresAt !== undefined ? body.expiresAt : existing.expires_at;
    const nextOverrideBps =
      body.commissionOverrideBps !== undefined ? body.commissionOverrideBps : existing.commission_override_bps;
    const nextOffers = {
      mobile_offering_key: offers.mobileOfferingKey !== undefined ? offers.mobileOfferingKey : existing.mobile_offering_key,
      apple_offer_identifier: offers.appleOfferIdentifier !== undefined ? offers.appleOfferIdentifier : existing.apple_offer_identifier,
      google_play_offer_id: offers.googlePlayOfferId !== undefined ? offers.googlePlayOfferId : existing.google_play_offer_id,
    };
    await db
      .prepare(
        "UPDATE coupons SET status = ?, buyer_discount_label = ?, max_redemptions = ?, new_customers_only = ?, expires_at = ?, commission_override_bps = ?, mobile_offering_key = ?, apple_offer_identifier = ?, google_play_offer_id = ?, updated_at = ? WHERE id = ?",
      )
      .bind(nextStatus, nextLabel, nextMax, nextNewOnly, nextExpires, nextOverrideBps, nextOffers.mobile_offering_key, nextOffers.apple_offer_identifier, nextOffers.google_play_offer_id, Date.now(), id)
      .run();
    await service.getCouponDO(ctx.orgId, existing.program_id, existing.env_mode).upsertCouponQuota({
      code: existing.code,
      couponId: existing.id,
      affiliateId: existing.affiliate_id,
      status: nextStatus,
      maxRedemptions: nextMax,
      redeemedCount: existing.redeemed_count,
      newCustomersOnly: nextNewOnly === 1,
      expiresAt: nextExpires,
      rewardPayload: couponRewardPayload({ ...nextOffers, buyer_discount_label: nextLabel, stripe_promotion_code_id: existing.stripe_promotion_code_id }),
    });
    // Sync active/paused state to Stripe Promotion Codes when connected!
    if (existing.stripe_promotion_code_id && nextStatus !== existing.status) {
      const stripeConn = await db
        .prepare("SELECT credentials_enc, config_json FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = 'stripe' AND status = 'active' LIMIT 1")
        .bind(ctx.orgId, existing.program_id)
        .first<{ credentials_enc: string; config_json: string }>()
        .catch(() => null);
      if (stripeConn) {
        try {
          const cfgJson = JSON.parse(stripeConn.config_json || "{}") as { stripeApiKey?: string; stripeApiBase?: string };
          let stripeApiKey = cfgJson.stripeApiKey && cfgJson.stripeApiKey !== "[REDACTED]" ? cfgJson.stripeApiKey : null;
          if (!stripeApiKey && stripeConn.credentials_enc) {
            const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
            const dec = secretRes.ok
              ? await decryptField(stripeConn.credentials_enc, secretRes.secret, { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" })
              : null;
            if (dec?.trim().startsWith("{")) {
              const p = JSON.parse(dec) as { stripeApiKey?: string };
              if (p.stripeApiKey && p.stripeApiKey !== "[REDACTED]") stripeApiKey = p.stripeApiKey;
            }
          }
          if (stripeApiKey) {
            const stripeClient = new StripePromoSyncClient(stripeApiKey, cfgJson.stripeApiBase);
            await stripeClient.setPromotionCodeActive(existing.stripe_promotion_code_id, nextStatus === "active").catch(() => {});
          }
        } catch {}
      }
    }
    // Its Shopify discount follows (switched off while the code is unusable, on again after; a changed
    // buyer discount is sent to the store too).
    const labelChanged = nextLabel !== existing.buyer_discount_label;
    if (nextStatus !== existing.status || nextExpires !== existing.expires_at || labelChanged) {
      await service.requestCouponStoreSync(
        ctx.orgId,
        existing.program_id,
        existing.env_mode === "test" ? "test" : "live",
        labelChanged ? "coupon.discount_changed" : "coupon.updated",
        id,
      );
    }
    return c.json({ data: await db.prepare("SELECT * FROM coupons WHERE id = ?").bind(id).first() });
  });

  // Links
  app.post("/v1/links", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      affiliateId: string;
      shortSlug?: string;
      destinationUrl: string;
      linkMode?: "direct" | "web_to_app_bridge" | "safelink";
      defaultSub1?: string;
    };
    if (body.shortSlug !== undefined && body.shortSlug !== null && body.shortSlug !== "") {
      if (typeof body.shortSlug !== "string" || !/^[a-z0-9_-]{2,64}$/i.test(body.shortSlug.trim())) {
        return c.json(validationErrorBody([{ field: "shortSlug", message: "shortSlug must be 2–64 characters: letters, numbers, '-' or '_'" }]), 400);
      }
    }
    const programProblem = await fillBodyProgram(db, ctx, body);
    if (programProblem) return c.json({ error: programProblem.error }, programProblem.status);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    if (await shortLinksOff(db, body.programId)) return c.json({ error: SHORT_LINKS_OFF }, 409);
    const affOwned = await db
      .prepare("SELECT id, status, env_mode FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(body.affiliateId, ctx.orgId, body.programId)
      .first<{ id: string; status: string; env_mode: string | null }>();
    if (!affOwned) return c.json({ error: { code: "affiliate_not_found", message: "Partner not found in program" } }, 404);
    if ((affOwned.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `Partner belongs to '${affOwned.env_mode || "live"}' mode` } }, 400);
    }
    if (affOwned.status !== "active") {
      return c.json({ error: { code: "affiliate_inactive", message: `Cannot create referral link for '${affOwned.status}' partner` } }, 400);
    }
    const safeDest = isSafePublicHttpUrl(body.destinationUrl, {
      allowLocalhost: isLoopbackHostname(new URL(c.req.url).hostname),
    });
    if (!safeDest.ok) {
      return c.json({ error: { code: "invalid_destination_url", message: safeDest.reason } }, 400);
    }
    if (options.validateShortLinkDestination) {
      const destPolicy = await options.validateShortLinkDestination(safeDest.url, ctx, c.req.raw);
      if (!destPolicy.ok) {
        return c.json({ error: { code: destPolicy.code, message: destPolicy.message } }, 400);
      }
    }
    const cleanDestUrl = safeDest.url.toString();
    const id = createId("lnk");
    // Generate a unique slug from the partner's handle when none was given.
    let resolvedLinkSlug = (body.shortSlug ?? "").trim().toLowerCase();
    if (!resolvedLinkSlug) {
      const handleRow = await db
        .prepare("SELECT referral_handle FROM affiliates WHERE id = ?")
        .bind(body.affiliateId)
        .first<{ referral_handle: string }>();
      const base = (handleRow?.referral_handle || "link").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 40) || "link";
      for (let attempt = 0; attempt < 5 && !resolvedLinkSlug; attempt++) {
        const candidate = `${base}-${crypto.randomUUID().slice(0, 4)}`;
        if (!(await isShortSlugUnavailable(db, ctx.orgId, candidate))) resolvedLinkSlug = candidate;
      }
      if (!resolvedLinkSlug) resolvedLinkSlug = `${base}-${crypto.randomUUID().slice(0, 8)}`;
    } else if (await isShortSlugUnavailable(db, ctx.orgId, resolvedLinkSlug)) {
      // Live in this workspace, or retired (a deleted/renamed link's slug stays reserved).
      return c.json({ error: { code: "slug_taken", message: `Short link /${resolvedLinkSlug} is already in use`, field: "shortSlug" } }, 409);
    }
    try {
      await db
        .prepare(
          `INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, default_sub1, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          ctx.orgId,
          body.programId,
          body.affiliateId,
          resolvedLinkSlug,
          cleanDestUrl,
          body.linkMode ?? defaultLinkMode(cleanDestUrl),
          body.defaultSub1 ?? null,
          Date.now(),
        )
        .run();
    } catch (err) {
      // A concurrent create or retirement of the same slug: same answer as the pre-check.
      if (/slug_retired|UNIQUE/i.test(String((err as Error)?.message ?? err))) {
        return c.json({ error: { code: "slug_taken", message: `Short link /${resolvedLinkSlug} is already in use`, field: "shortSlug" } }, 409);
      }
      throw err;
    }
    const row = await db.prepare("SELECT * FROM referral_links WHERE id = ?").bind(id).first();
    return c.json({ data: row }, 201);
  });

  // Customers S2S + Leads + Admin Retroactive Attribution / Re-Attribution + Manual Bonus Grant
  const handleUpsertCustomerOrLead = async (c: {
    req: { raw: Request; json: () => Promise<unknown> };
    json: (data: unknown, status?: 200 | 201 | 400 | 403 | 404) => Response;
  }) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await (c.req.json() as Promise<Record<string, unknown>>).catch(() => ({}))) as {
      programId: string;
      externalId?: string;
      customerExternalId?: string;
      affiliateId?: string;
      email?: string;
      clickId?: string | null;
      couponCode?: string | null;
      stripeCustomerId?: string;
      appleOriginalTransactionId?: string;
      reason?: string;
      transferPendingCommissions?: boolean;
      subscriptionStatus?: "lead" | "trialing" | "active";
      sub1?: string | null;
      sub2?: string | null;
      sub3?: string | null;
      sub4?: string | null;
      sub5?: string | null;
      /** Name of the step shown on the customer's journey ("Sign up", "Demo booked"…). */
      eventName?: string;
    };
    const resolvedExternalId = (body.externalId ?? body.customerExternalId ?? "").trim();
    if (!resolvedExternalId) {
      return c.json({ error: { code: "missing_external_id", message: "externalId is required" } }, 400);
    }
    const programProblem = await fillBodyProgram(db, ctx, body);
    if (programProblem) return c.json({ error: programProblem.error }, programProblem.status);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }

    if (body.affiliateId) {
      try {
        const assigned = await service.assignCustomerAffiliate(db, ctx, {
          programId: body.programId,
          externalId: resolvedExternalId,
          affiliateId: body.affiliateId,
          email: body.email ?? null,
          stripeCustomerId: body.stripeCustomerId ?? null,
          appleOriginalTransactionId: body.appleOriginalTransactionId ?? null,
          reason: body.reason,
          transferPendingCommissions: body.transferPendingCommissions,
        });
        return c.json({ attributed: true, ...assigned }, 201);
      } catch (err) {
        return c.json(
          { error: { code: "assignment_failed", message: assignmentErrorMessage(c.req.raw, err) } },
          400,
        );
      }
    }

    const now = Date.now();
    const progRow = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<ProgramRow>();
    if (!progRow) {
      return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    }
    if (progRow.status !== "active") {
      return c.json({ error: { code: "program_inactive", message: "Program is paused or archived" } }, 403);
    }

    const cpn = body.couponCode
      ? await db
          .prepare(
            `SELECT c.* FROM coupons c
             JOIN affiliates a ON a.id = c.affiliate_id
             WHERE c.org_id = ? AND c.program_id = ? AND c.env_mode = ? AND c.code = ?
               AND c.status = 'active' AND a.status = 'active'
               AND (c.expires_at IS NULL OR c.expires_at >= ?)
               AND (c.max_redemptions IS NULL OR c.redeemed_count < c.max_redemptions)
             LIMIT 1`,
          )
          .bind(ctx.orgId, body.programId, ctx.envMode, normalizeCouponCode(body.couponCode), now)
          .first<CouponRow>()
      : null;

    const clk = body.clickId
      ? await db
          .prepare(
            `SELECT c.id, c.affiliate_id, c.clicked_at, c.expires_at,
                    c.sub1, c.sub2, c.sub3, c.sub4, c.sub5, c.referrer_domain
             FROM attributed_clicks c
             JOIN affiliates a ON a.id = c.affiliate_id
             WHERE c.id = ? AND c.org_id = ? AND c.program_id = ? AND c.env_mode = ? AND c.expires_at >= ? AND a.status = 'active'`,
          )
          .bind(body.clickId, ctx.orgId, body.programId, ctx.envMode, now)
          .first<{
            id: string;
            affiliate_id: string;
            clicked_at: number;
            expires_at: number;
            sub1: string | null;
            sub2: string | null;
            sub3: string | null;
            sub4: string | null;
            sub5: string | null;
            referrer_domain: string | null;
          }>()
      : null;

    const snapshots: Record<string, AffiliateSnapshot> = {};
    for (const candId of Array.from(new Set([cpn?.affiliate_id, clk?.affiliate_id].filter((x): x is string => Boolean(x))))) {
      const aff = await db
        .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?")
        .bind(candId, ctx.orgId)
        .first<AffiliateRow>();
      if (aff) {
        snapshots[aff.id] = {
          id: aff.id,
          status: aff.status,
          groupId: aff.group_id,
          parentAffiliateId: aff.parent_affiliate_id,
          referralHandle: aff.referral_handle,
          normalizedEmail: aff.normalized_email,
          lastPortalIpSubnet: aff.last_portal_ip_subnet,
        };
      }
    }

    const decision = resolveAttribution({
      nowMs: now,
      policy: {
        attributionModel: progRow.attribution_model,
        couponVsClickPriority: progRow.coupon_vs_click_priority,
        commissionBasis: progRow.commission_basis,
        allowHousePromoStacking: progRow.allow_house_promo_stacking === 1,
      },
      click: clk
        ? {
            clickId: clk.id,
            affiliateId: clk.affiliate_id,
            clickedAt: clk.clicked_at,
            expiresAt: clk.expires_at,
            sub1: clk.sub1,
            referrerDomain: clk.referrer_domain,
          }
        : null,
      coupon: cpn
        ? {
            couponId: cpn.id,
            code: cpn.code,
            affiliateId: cpn.affiliate_id,
            status: cpn.status,
            expiresAt: cpn.expires_at,
            maxRedemptions: cpn.max_redemptions,
            redeemedCount: cpn.redeemed_count,
            commissionOverrideBps: cpn.commission_override_bps,
            isMobile: false,
          }
        : null,
      affiliatesById: snapshots,
    });

    if (!decision.attributed || !decision.winners[0]) return c.json({ attributed: false, customer: null });
    const winner = decision.winners[0];
    const secondaryWinnerAffId = decision.winners[1]?.affiliateId ?? null;

    const cusId = createId("cus", now);
    const [appleUuid, clientAppleUuid, googleObfId] = await Promise.all([
      deriveAppleAppAccountToken(ctx.orgId, body.programId, resolvedExternalId),
      deriveClientAppleAppAccountToken(resolvedExternalId),
      deriveGoogleObfuscatedAccountId(resolvedExternalId),
    ]);
    const emailHash = body.email ? await sha256Hex(normalizeEmail(body.email)) : null;
    const hasExplicitSubStatus = body.subscriptionStatus !== undefined ? 1 : 0;

    await db
      .prepare(
        `INSERT INTO customers (
           id, org_id, program_id, env_mode, external_id, stripe_customer_id,
           apple_app_account_token, client_apple_token_uuid, google_obfuscated_account_id, normalized_email_hash,
           affiliate_id, secondary_affiliate_id,
           attribution_method, click_id, coupon_id,
           sub1, sub2, sub3, sub4, sub5,
           subscription_status, trial_started_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(org_id, program_id, env_mode, external_id) DO UPDATE SET
           stripe_customer_id = COALESCE(customers.stripe_customer_id, excluded.stripe_customer_id),
           client_apple_token_uuid = COALESCE(customers.client_apple_token_uuid, excluded.client_apple_token_uuid),
           google_obfuscated_account_id = COALESCE(customers.google_obfuscated_account_id, excluded.google_obfuscated_account_id),
           normalized_email_hash = COALESCE(customers.normalized_email_hash, excluded.normalized_email_hash),
           sub1 = COALESCE(customers.sub1, excluded.sub1),
           sub2 = COALESCE(customers.sub2, excluded.sub2),
           sub3 = COALESCE(customers.sub3, excluded.sub3),
           sub4 = COALESCE(customers.sub4, excluded.sub4),
           sub5 = COALESCE(customers.sub5, excluded.sub5),
           subscription_status = CASE WHEN ? = 1 AND customers.subscription_status != 'active' THEN excluded.subscription_status ELSE customers.subscription_status END,
           updated_at = excluded.updated_at`,
      )
      .bind(
        cusId,
        ctx.orgId,
        body.programId,
        ctx.envMode,
        resolvedExternalId,
        body.stripeCustomerId ?? null,
        appleUuid,
        clientAppleUuid,
        googleObfId,
        emailHash,
        winner.affiliateId,
        secondaryWinnerAffId,
        winner.method,
        winner.clickId,
        winner.couponId,
        clk?.sub1 ?? body.sub1 ?? null,
        clk?.sub2 ?? body.sub2 ?? null,
        clk?.sub3 ?? body.sub3 ?? null,
        clk?.sub4 ?? body.sub4 ?? null,
        clk?.sub5 ?? body.sub5 ?? null,
        body.subscriptionStatus ?? "lead",
        body.subscriptionStatus === "trialing" ? now : null,
        now,
        now,
        hasExplicitSubStatus,
      )
      .run();

    const customer = await db
      .prepare("SELECT * FROM customers WHERE org_id = ? AND program_id = ? AND env_mode = ? AND external_id = ?")
      .bind(ctx.orgId, body.programId, ctx.envMode, resolvedExternalId)
      .first<{ id: string; affiliate_id: string | null; click_id: string | null; coupon_id: string | null }>();
    if (customer) {
      // Conversion paths: the sign-up (or lead) and its click, code and trial are journey steps.
      try {
        const scope = { orgId: ctx.orgId, envMode: ctx.envMode };
        await linkClicksToCustomer(db, scope, customer.id, [body.clickId, customer.click_id]);
        await recordCustomerEvent(db, scope, {
          programId: body.programId,
          customerId: customer.id,
          type: "signup",
          name: typeof body.eventName === "string" && body.eventName.trim() ? body.eventName.trim() : null,
          affiliateId: customer.affiliate_id,
          clickId: customer.click_id,
          dedupeKey: `signup:${customer.id}`,
        });
        if (winner.couponId) {
          await recordCustomerEvent(db, scope, {
            programId: body.programId,
            customerId: customer.id,
            type: "coupon",
            affiliateId: winner.affiliateId,
            couponId: winner.couponId,
            dedupeKey: `coupon:${customer.id}:${winner.couponId}`,
          });
        }
        if (body.subscriptionStatus === "trialing") {
          await recordCustomerEvent(db, scope, { programId: body.programId, customerId: customer.id, type: "trial_started", dedupeKey: `trial:${customer.id}` });
        }
      } catch (err) {
        console.warn("[journey] could not record sign-up", err instanceof Error ? err.message : String(err));
      }
    }
    return c.json({ attributed: true, customer }, 201);
  };

  app.post("/v1/customers", (c) => handleUpsertCustomerOrLead(c));
  app.post("/v1/leads", (c) => handleUpsertCustomerOrLead(c));

  app.post("/v1/customers/merge", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      fromExternalId: string;
      toExternalId: string;
      stripeCustomerId?: string | null;
      buyerEmail?: string | null;
    };
    fillProgramFromKey(ctx, body);
    const mergeErrors = (["programId", "fromExternalId", "toExternalId"] as const)
      .filter((f) => typeof body?.[f] !== "string" || !body[f].trim())
      .map((f) => ({ field: f, message: `${f} is required (a non-empty string).` }));
    if (mergeErrors.length > 0) return c.json(validationErrorBody(mergeErrors), 400);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    const res = await service.mergeCustomerIdentity(db, ctx, body);
    if (!res.merged) {
      const message =
        res.reason === "invalid_merge_ids"
          ? "fromExternalId and toExternalId must be two different customer ids."
          : res.reason === "customer_not_found"
            ? "Neither customer id is known in this program and environment. Record the customer first (POST /v1/customers or /v1/leads), then merge."
            : "Could not merge these customer ids.";
      return c.json({ error: { code: res.reason ?? "merge_failed", message } }, res.reason === "customer_not_found" ? 404 : 400);
    }
    return c.json(res);
  });

  app.patch("/v1/customers/:id/assign", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const customerId = c.req.param("id");
    const body = (await c.req.json()) as {
      programId?: string;
      affiliateId?: string | null;
      reason?: string;
      transferPendingCommissions?: boolean;
    };
    const existing = await db
      .prepare("SELECT id, program_id, env_mode FROM customers WHERE id = ? AND org_id = ?")
      .bind(customerId, ctx.orgId)
      .first<{ id: string; program_id: string; env_mode: string | null }>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Customer not found" } }, 404);
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (ctx.actorType === "api_key" && (existing.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
    }
    if (body.affiliateId === null || body.affiliateId === "") {
      const nowUnassign = Date.now();
      // Preserve NOT NULL `affiliate_id` FK for historical audit while setting `attribution_blocked = 1` to block all future renewals!
      await db
        .prepare(
          "UPDATE customers SET secondary_affiliate_id = NULL, attribution_blocked = 1, updated_at = ? WHERE id = ? AND org_id = ?",
        )
        .bind(nowUnassign, existing.id, ctx.orgId)
        .run();
      await service.writeAuditLog(
        db,
        ctx.orgId,
        ctx.actorType ?? "merchant_user",
        ctx.actorId ?? "admin",
        "customer.unassigned",
        "customer",
        existing.id,
        { reason: body.reason ?? "merchant_manual_unassign" },
      );
      const updated = await db.prepare("SELECT * FROM customers WHERE id = ?").bind(existing.id).first();
      return c.json({ data: updated, customer: updated, unassigned: true });
    }
    try {
      const res = await service.assignCustomerAffiliate(db, ctx, {
        programId: body.programId ?? existing.program_id,
        customerId: existing.id,
        affiliateId: body.affiliateId ?? "",
        reason: body.reason,
        transferPendingCommissions: body.transferPendingCommissions,
      });
      return c.json({ data: res.customer, ...res });
    } catch (err) {
      return c.json(
        { error: { code: "assignment_failed", message: assignmentErrorMessage(c.req.raw, err) } },
        400,
      );
    }
  });

  const handleManualBonusGrant = async (
    c: {
      req: { raw: Request; url: string; header: (k: string) => string | undefined; param: (k: string) => string | undefined; json: () => Promise<unknown> };
      json: (data: unknown, status?: 200 | 201 | 400 | 403) => Response;
    },
    affiliateIdFromParam?: string,
  ) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await (c.req.json() as Promise<Record<string, unknown>>).catch(() => ({}))) as {
      programId?: string;
      affiliateId?: string;
      amountMinor: number;
      reason: string;
      holdWindow?: boolean;
      immediatePayable?: boolean;
      idempotencyKey?: string;
    };
    const bonusAmountProblem = moneyAmountInputError(body.amountMinor, "amountMinor", { positive: true });
    if (bonusAmountProblem) return c.json(validationErrorBody([{ field: "amountMinor", message: bonusAmountProblem }]), 400);
    const resolvedAffiliateId = affiliateIdFromParam ?? body.affiliateId ?? "";
    let resolvedProgramId = body.programId ?? "";
    if (!resolvedProgramId && resolvedAffiliateId) {
      const aRow = await db
        .prepare("SELECT program_id FROM affiliates WHERE id = ? AND org_id = ?")
        .bind(resolvedAffiliateId, ctx.orgId)
        .first<{ program_id: string }>();
      resolvedProgramId = aRow?.program_id ?? "";
    }
    if (ctx.restrictedProgramId && resolvedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const useHold =
      body.holdWindow !== undefined
        ? body.holdWindow
        : body.immediatePayable !== undefined
          ? !body.immediatePayable
          : false;
    try {
      const res = await service.grantManualCommission(db, ctx, {
        programId: resolvedProgramId,
        affiliateId: resolvedAffiliateId,
        amountMinor: body.amountMinor,
        reason: body.reason ?? "",
        holdWindow: useHold,
        portalOrigin: new URL(c.req.url).origin,
        idempotencyKey: readIdempotencyKey(c.req.raw) ?? body.idempotencyKey,
      });
      return c.json({ data: res.commission, status: res.status, duplicate: Boolean(res.duplicate) }, res.duplicate ? 200 : 201);
    } catch (err) {
      return c.json(
        { error: { code: "manual_bonus_failed", message: err instanceof Error ? err.message : "Failed to grant manual commission" } },
        400,
      );
    }
  };

  app.post("/v1/commissions/manual", (c) => handleManualBonusGrant(c));
  app.post("/v1/affiliates/:id/bonuses", (c) => handleManualBonusGrant(c, c.req.param("id")));

  // Conversions, Refunds, Fraud Review & Maturation
  app.get("/v1/conversions", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    // A key restricted to one program only ever sees that program.
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const page = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in page) return c.json(validationErrorBody([{ field: page.field, message: page.error }]), 400);
    const keyset = keysetClause(page);
    const lf = parseListFilters((k) => c.req.query(k), { statuses: ["pending", "flagged_hold", "approved", "partially_refunded", "voided", "clawed_back", "rejected"], affiliate: true });
    if ("error" in lf) return c.json(validationErrorBody([{ field: lf.field, message: lf.error }]), 400);
    const search = orderSearchClause(c.req.query("q"), ctx, "conversions");
    const rows = await db
      .prepare(
        `SELECT * FROM conversions WHERE ${lf.org}org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)${lf.sql}${search.sql}${keyset.sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, ...lf.binds, ...search.binds, ...keyset.binds, page.limit + 1)
      .all<{ created_at: number; id: string; affiliate_id: string | null; customer_id: string }>();
    const out = buildPage(rows.results, page.limit);
    return c.json({ ...out, data: await withCreditMethod(db, ctx.orgId, await withPartnerNames(db, ctx.orgId, out.data)) });
  });

  // Retrieve one conversion, scoped exactly like the list.
  app.get("/v1/conversions/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? null;
    const row = await db
      .prepare("SELECT * FROM conversions WHERE id = ? AND org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) LIMIT 1")
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode, programId, programId)
      .first<Record<string, unknown>>();
    if (!row) return c.json({ error: { code: "not_found", message: "No conversion with this id in this workspace." } }, 404);
    return c.json({ data: (await withCreditMethod(db, ctx.orgId, await withPartnerNames(db, ctx.orgId, [row])))[0] });
  });

  /** The request's `waitUntil`; undefined where there is none, so the work is done before the answer. */
  const afterResponseOf = (c: Context): ((work: Promise<unknown>) => void) | undefined => {
    try {
      const exec = c.executionCtx;
      return (work) => exec.waitUntil(work);
    } catch {
      return undefined;
    }
  };

  app.post("/v1/conversions", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      idempotencyKey?: string;
      externalEventId?: string;
      externalOrderId: string;
      alternateOrderId?: string | null;
      customerExternalId: string;
      googleObfuscatedAccountId?: string | null;
      amountMinor?: number;
      grossAmountMinor?: number;
      taxAmountMinor?: number;
      storeFeeAmountMinor?: number;
      currency?: string;
      fxRateMicros?: number;
      channel?: "web" | "ios" | "android" | "api";
      eventKind?: "initial" | "renewal" | "one_time" | "upgrade" | "downgrade" | "lead";
      skuCode?: string;
      lineItems?: Array<{
        skuCode?: string | null;
        grossAmountMinor: number;
        taxAmountMinor?: number;
        storeFeeAmountMinor?: number;
      }>;
      countryCode?: string | null;
      clickId?: string | null;
      firstClickId?: string | null;
      couponCode?: string | null;
      referralHandle?: string | null;
      housePromoCode?: string | null;
      buyerEmail?: string;
      buyerIp?: string;
      /** Accepted from older clients and ignored. */
      buyerCardFingerprint?: string;
      referrerDomain?: string;
      /** When the customer paid, for a sale reported later: Unix milliseconds or an ISO 8601 date. */
      paidAt?: number | string | null;
    };
    fillProgramFromKey(ctx, body);
    // Required identifiers: a missing one used to crash the handler (500 internal_error) instead of
    // saying which field to send.
    {
      const missing: Array<{ field: string; message: string }> = [];
      const need: Array<[keyof typeof body, string]> = [
        ["programId", "The program this sale belongs to (`prg_…`, from GET /v1/programs)."],
        ["externalOrderId", "Your order or invoice id (also the default idempotency key)."],
        ["customerExternalId", "Your id for the buyer, so renewals and refunds find the same customer."],
      ];
      for (const [field, why] of need) {
        const v = body?.[field];
        if (typeof v !== "string" || !v.trim()) missing.push({ field: String(field), message: `${String(field)} is required: ${why}` });
      }
      if (missing.length) return c.json(validationErrorBody(missing), 400);
    }
    // Amounts are whole minor units in 0…MAX_MONEY_AMOUNT_MINOR (1e12). A negative "sale" is refused:
    // refunds go through POST /v1/conversions/:id/refund or POST /v1/refunds.
    {
      const amountErrors: Array<{ field: string; message: string }> = [];
      for (const field of ["amountMinor", "grossAmountMinor", "taxAmountMinor", "storeFeeAmountMinor"] as const) {
        if (body[field] === undefined || body[field] === null) continue;
        const problem = moneyAmountInputError(body[field], field);
        if (problem) amountErrors.push({ field, message: problem });
      }
      if (body.lineItems !== undefined && body.lineItems !== null) {
        if (!Array.isArray(body.lineItems)) {
          amountErrors.push({ field: "lineItems", message: "lineItems must be an array of { skuCode, grossAmountMinor }." });
        } else {
          body.lineItems.forEach((li, i) => {
            for (const field of ["grossAmountMinor", "taxAmountMinor", "storeFeeAmountMinor"] as const) {
              const v = (li as Record<string, unknown> | null)?.[field];
              if (v === undefined && field !== "grossAmountMinor") continue;
              const problem = moneyAmountInputError(v, `lineItems[${i}].${field}`);
              if (problem) amountErrors.push({ field: `lineItems[${i}].${field}`, message: problem });
            }
          });
        }
      }
      if (amountErrors.length) return c.json(validationErrorBody(amountErrors), 400);
    }
    // Currency is validated up front for every conversion (attributed or not), so no record is
    // ever stored with a code we cannot convert or report on.
    if (body.currency !== undefined) {
      const ccy = String(body.currency).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(ccy)) {
        return c.json(validationErrorBody([{ field: "currency", message: "currency must be a 3-letter ISO 4217 code such as USD" }]), 400);
      }
      if (!(ccy in CURRENCY_EXPONENTS) && !(typeof body.fxRateMicros === "number" && body.fxRateMicros > 0)) {
        return c.json(
          {
            error: {
              code: "unsupported_currency",
              field: "fxRateMicros",
              message: `${ccy} is not a supported currency. Send fxRateMicros (the ${ccy}->program currency rate x 1,000,000) or use a supported currency.`,
            },
          },
          422,
        );
      }
      body.currency = ccy;
    }
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    // The payment time can bring a sale back inside a click window or a commission limit, so only the
    // merchant's own server may state it.
    let paidAtMs: number | undefined;
    if (body.paidAt !== undefined && body.paidAt !== null) {
      if (requestActors.get(c.req.raw)?.actorType !== "api_key") {
        return c.json({ error: { code: "secret_key_required", message: "paidAt is only accepted with a secret API key (of_sk_…), sent from your server." } }, 403);
      }
      const now = Date.now();
      const at = typeof body.paidAt === "number" ? body.paidAt : typeof body.paidAt === "string" ? Date.parse(body.paidAt) : NaN;
      if (!Number.isInteger(at) || at > now + 5 * 60_000 || at < now - CONVERSION_PAID_AT_MAX_AGE_DAYS * 86_400_000) {
        return c.json(
          validationErrorBody([
            {
              field: "paidAt",
              message: `paidAt must be when the customer paid, as Unix milliseconds or an ISO 8601 date: in the past and at most ${CONVERSION_PAID_AT_MAX_AGE_DAYS} days ago`,
            },
          ]),
          400,
        );
      }
      paidAtMs = at;
    }

    // Deduplicate on the business event first: the billing provider's event id (or the caller's
    // idempotencyKey) identifies the sale, so a client that sends a fresh Idempotency-Key header on
    // every retry still cannot record the same sale twice. The header is only the fallback.
    const idemKey =
      body.externalEventId ?? body.idempotencyKey ?? readIdempotencyKey(c.req.raw) ?? `api:${body.externalOrderId}`;

    const res = await service.processConversion(db, ctx, {
      programId: body.programId,
      externalEventId: idemKey,
      externalOrderId: body.externalOrderId,
      alternateOrderId: body.alternateOrderId,
      customerExternalId: body.customerExternalId,
      googleObfuscatedAccountId: body.googleObfuscatedAccountId,
      channel: body.channel ?? "web",
      eventKind: body.eventKind ?? "initial",
      skuCode: body.skuCode,
      lineItems: body.lineItems,
      currency: body.currency ?? "USD",
      fxRateMicros: body.fxRateMicros,
      grossAmountMinor: body.amountMinor ?? body.grossAmountMinor ?? 0,
      taxAmountMinor: body.taxAmountMinor,
      storeFeeAmountMinor: body.storeFeeAmountMinor,
      clickId: body.clickId,
      firstClickId: body.firstClickId,
      couponCode: body.couponCode,
      referralHandle: body.referralHandle,
      housePromoCode: body.housePromoCode,
      buyerEmail: body.buyerEmail,
      buyerIpSubnet: body.buyerIp ? extractIpSubnet(body.buyerIp) : null,
      referrerDomain: body.referrerDomain,
      // The buyer's country, or else (in processConversion) their click's. Never this request's: it comes from the
      // merchant's server, and its country would pick the wrong country rule.
      countryCode: statedCountryCode(body.countryCode),
      paidAtMs,
      afterResponse: afterResponseOf(c),
    });
    // Never let a failed extra lookup turn a recorded sale into an error the caller would retry.
    const warnings = await conversionWarnings(db, { orgId: ctx.orgId, programId: body.programId, envMode: ctx.envMode }, body, res).catch(() => []);
    return c.json(warnings.length ? { ...res, warnings } : res, res.duplicate ? 200 : 201);
  });

  app.post("/v1/conversions/:id/refund", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const convId = c.req.param("id");
    if (ctx.restrictedProgramId) {
      const cRow = await db.prepare("SELECT program_id FROM conversions WHERE id = ? AND org_id = ?").bind(convId, ctx.orgId).first<{ program_id: string }>();
      if (cRow && cRow.program_id !== ctx.restrictedProgramId) {
        return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
      }
    }
    const body = (await c.req.json()) as {
      refundAmountMinor?: number;
      refundGrossAmountMinor?: number;
      currency?: string;
      refundCurrency?: string;
      isOriginalCurrency?: boolean;
      isNetOfTax?: boolean;
      fullRefund?: boolean;
      reason?: string;
      externalRefundId?: string;
      idempotencyKey?: string;
    };
    // A manual reversal always says why: it is stored in the ledger memo and audit log and shown
    // to the partner on their clawback notice. (Provider webhooks and /v1/refunds keep their own reason.)
    const manualReason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (manualReason.length < 3 || manualReason.length > 500) {
      return c.json(
        validationErrorBody([{ field: "reason", message: "Give a reason of 3–500 characters; the partner sees it on their adjustment notice." }]),
        400,
      );
    }
    body.reason = manualReason;
    for (const field of ["refundAmountMinor", "refundGrossAmountMinor"] as const) {
      if (body[field] === undefined || body[field] === null) continue;
      const problem = moneyAmountInputError(body[field], field);
      if (problem) return c.json(validationErrorBody([{ field, message: problem }]), 400);
    }
    // A partial refund is only recognised as a retry by its key: without one, a retried request would
    // claw the partner's commission back twice. Full refunds are naturally idempotent.
    const refundKey = readIdempotencyKey(c.req.raw) ?? body.externalRefundId ?? body.idempotencyKey;
    if (body.fullRefund !== true && !(typeof refundKey === "string" && refundKey.trim().length > 0)) {
      return c.json(
        validationErrorBody([
          {
            field: "externalRefundId",
            message: "A partial refund needs a refund id (externalRefundId, idempotencyKey or an Idempotency-Key header) so a retry is never applied twice.",
          },
        ]),
        400,
      );
    }
    const isGrossSupplied = body.refundAmountMinor === undefined && body.refundGrossAmountMinor !== undefined;
    const effectiveRefundMinor = body.refundAmountMinor ?? body.refundGrossAmountMinor ?? 0;
    const explicitCurrency = (body.refundCurrency ?? body.currency)?.trim().toUpperCase() || undefined;
    try {
      const res = await service.processRefund(db, ctx, {
        conversionId: convId,
        refundAmountMinor: effectiveRefundMinor,
        refundCurrency: explicitCurrency,
        isNetOfTax: body.isNetOfTax !== undefined ? body.isNetOfTax : !isGrossSupplied,
        isOriginalCurrency: body.isOriginalCurrency ?? Boolean(explicitCurrency),
        fullRefund: body.fullRefund === true,
        reason: body.reason,
        idempotencyKey: readIdempotencyKey(c.req.raw) ?? body.externalRefundId ?? body.idempotencyKey ?? undefined,
      });
      // Manual reversals are money movement: who did it and why goes in the audit log.
      await service
        .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "conversion.refunded", "conversion", convId, {
          fullRefund: body.fullRefund === true,
          refundAmountMinor: effectiveRefundMinor,
          ...(explicitCurrency ? { currency: explicitCurrency } : {}),
          ...(body.reason ? { reason: String(body.reason).slice(0, 500) } : {}),
        })
        .catch(() => {});
      return c.json(res);
    } catch (err) {
      if (err instanceof Error && err.message === "Conversion not found for refund") {
        return c.json({ error: { code: "not_found", message: "Conversion not found" } }, 404);
      }
      throw err;
    }
  });

  app.post("/v1/conversions/:id/review", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const convId = c.req.param("id");
    const body = ((await c.req.json().catch(() => null)) ?? {}) as { decision?: unknown; banAffiliate?: boolean; reason?: unknown };
    // Optional free-text reason (the console's reject picker). Kept short and stored in the audit log.
    const reviewReason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
    // Fail closed: anything other than an exact "approve" or "reject" changes nothing.
    if (body.decision !== "approve" && body.decision !== "reject") {
      return c.json(validationErrorBody([{ field: "decision", message: 'Use "approve" or "reject".' }]), 400);
    }
    const reviewScope = await db
      .prepare("SELECT program_id FROM conversions WHERE id = ? AND org_id = ?")
      .bind(convId, ctx.orgId)
      .first<{ program_id: string }>();
    if (!reviewScope) return c.json({ error: { code: "not_found", message: "Conversion not found" } }, 404);
    if (ctx.restrictedProgramId && reviewScope.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This key is restricted to another program." } }, 403);
    }
    const decision: "approve" | "reject" = body.decision;
    if (decision === "reject" && body.banAffiliate) {
      const boundActor = requestActors.get(c.req.raw);
      if (boundActor) {
        const canBan =
          hasRolePermission(boundActor.role, "affiliates:write") &&
          (boundActor.actorType !== "api_key" || boundActor.scopes.includes("*") || boundActor.scopes.includes("affiliates:write"));
        if (!canBan) {
          return c.json(
            { error: { code: "forbidden_insufficient_role", message: "affiliates:write permission required to ban partner" } },
            403,
          );
        }
      }
    }
    try {
      const res = await service.reviewFlaggedConversion(db, ctx, convId, decision, reviewReason);
      if (res.reviewed) {
        await service
          .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", `conversion.review_${decision}`, "conversion", convId, {
            ...(reviewReason ? { reason: reviewReason } : {}),
            ...(decision === "reject" && body.banAffiliate ? { banAffiliate: true } : {}),
          })
          .catch(() => {});
      }
      if (decision === "reject" && body.banAffiliate && res.reviewed) {
        const convAff = await db
          .prepare("SELECT affiliate_id FROM conversions WHERE id = ? AND org_id = ?")
          .bind(convId, ctx.orgId)
          .first<{ affiliate_id: string | null }>();
        if (convAff?.affiliate_id) {
          const banHeaders = new Headers(c.req.raw.headers);
          banHeaders.set("Content-Type", "application/json");
          const banRes = await app.request(
            new Request(new URL(`/v1/affiliates/${convAff.affiliate_id}`, c.req.url).toString(), {
              method: "PATCH",
              headers: banHeaders,
              body: JSON.stringify({ status: "banned_fraud", rejectionReason: reviewReason || "Confirmed fraudulent conversion" }),
            }),
            undefined,
            c.env,
            c.executionCtx,
          );
          // Say whether the ban actually happened instead of implying it did.
          const banBody = banRes.ok ? null : ((await banRes.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null);
          return c.json({
            ...res,
            partnerBanned: banRes.ok,
            ...(banRes.ok ? {} : { banError: banBody?.error ?? { code: "ban_failed", message: "The partner could not be banned." } }),
          });
        }
      }
      return c.json(res);
    } catch (err) {
      if (err instanceof Error && err.message === "Conversion not found") {
        return c.json({ error: { code: "not_found", message: "Conversion not found" } }, 404);
      }
      throw err;
    }
  });

  app.post("/v1/conversions/:id/reinstate", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const convId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { reason?: string; idempotencyKey?: string };
    const existing = await db
      .prepare("SELECT id, program_id, env_mode FROM conversions WHERE id = ? AND org_id = ?")
      .bind(convId, ctx.orgId)
      .first<{ id: string; program_id: string; env_mode: string | null }>();
    if (!existing) {
      return c.json({ error: { code: "not_found", message: "Conversion not found" } }, 404);
    }
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (ctx.actorType === "api_key" && (existing.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
    }
    const res = await service.processDisputeWon(db, ctx, {
      conversionId: convId,
      reason: body.reason ?? "merchant_dispute_won_reinstatement",
      idempotencyKey: readIdempotencyKey(c.req.raw) ?? body.idempotencyKey ?? undefined,
    });
    if (res.refusedReason === "conversion_rejected") {
      return c.json({ error: { code: "conversion_rejected", message: "This conversion was rejected, so it can't be reinstated." } }, 409);
    }
    if (res.refusedReason === "partner_inactive") {
      return c.json(
        { error: { code: "partner_inactive", message: "The partner on this conversion is banned or rejected, so the commission can't be reinstated." } },
        409,
      );
    }
    return c.json(res);
  });

  app.post("/v1/programs/:id/mature", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as { asOfMs?: number };
    const result = await service.maturePendingCommissions(
      db,
      ctx.orgId,
      c.req.param("id"),
      // A future `asOfMs` is the console's deliberate "release holds early" action; it is gated
      // behind `payouts:execute`.
      typeof body.asOfMs === "number" && Number.isFinite(body.asOfMs) ? body.asOfMs : Date.now(),
      ctx.envMode,
    );
    return c.json(result);
  });

  // Ledger Audit, Entries & Payout Batches
  app.get("/v1/programs/:id/ledger/audit", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const progId = c.req.param("id");
    const ledgerDO = service.getLedgerDO(ctx.orgId, progId, ctx.envMode);
    await ledgerDO.flushOutboxToD1();
    const audit = await ledgerDO.auditLedgerIntegrity();
    const projRow = await db
      .prepare(
        `SELECT COALESCE(SUM(pending_minor), 0) as pending_minor,
                COALESCE(SUM(payable_minor), 0) as payable_minor,
                COALESCE(SUM(locked_minor), 0) as locked_minor
         FROM affiliate_balances_projection
         WHERE org_id = ? AND program_id = ? AND env_mode = ?`,
      )
      .bind(ctx.orgId, progId, ctx.envMode)
      .first<{ pending_minor: number; payable_minor: number; locked_minor: number }>()
      .catch(() => ({ pending_minor: 0, payable_minor: 0, locked_minor: 0 }));
    const driftMinor =
      Math.abs((audit.subledgerPendingMinor ?? 0) - (projRow?.pending_minor ?? 0)) +
      Math.abs((audit.subledgerPayableMinor ?? 0) - (projRow?.payable_minor ?? 0)) +
      Math.abs((audit.subledgerLockedMinor ?? 0) - (projRow?.locked_minor ?? 0));
    const enriched = {
      ...audit,
      d1ProjectionSynced: driftMinor === 0,
      projectionDriftMinor: driftMinor,
    };
    return c.json({ ...enriched, envMode: ctx.envMode, data: enriched });
  });

  app.get("/v1/ledger/entries", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const requestedProgramId = c.req.query("programId");
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This API key can only read its own program's ledger." } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    const ledgerLimit = Math.min(1000, Math.max(1, Number(c.req.query("limit")) || 200));
    // Keyset cursor over (tx_seq, id), newest first: pass the previous page's `nextCursor`.
    const rawCursor = c.req.query("cursor");
    const after = rawCursor ? decodeCursor(rawCursor) : null;
    if (rawCursor && !after) {
      return c.json(validationErrorBody([{ field: "cursor", message: "cursor is invalid or expired; restart from the first page" }]), 400);
    }
    const rows = await db
      .prepare(
        `SELECT * FROM ledger_entries_projection WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)${
          after ? " AND (tx_seq < ? OR (tx_seq = ? AND id < ?))" : ""
        } ORDER BY tx_seq DESC, id DESC LIMIT ?`,
      )
      .bind(
        ctx.orgId,
        ctx.envMode,
        programId ?? null,
        programId ?? null,
        ...(after ? [after.createdAt, after.createdAt, after.id] : []),
        ledgerLimit + 1,
      )
      .all<{ tx_seq: number; id: string }>();
    const page = rows.results.slice(0, ledgerLimit);
    const hasMore = rows.results.length > ledgerLimit;
    const last = page[page.length - 1];
    return c.json({ data: page, hasMore, nextCursor: hasMore && last ? encodeCursor(Number(last.tx_seq), String(last.id)) : null });
  });

  app.post("/v1/payout-batches", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      requireUpfrontFunding?: boolean;
      idempotencyKey?: string;
      dryRun?: boolean;
      affiliateIds?: unknown;
      excludeAffiliateIds?: unknown;
    };
    fillProgramFromKey(ctx, body);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    // Optional "pay only these partners" (the console's Pay selected). Everyone else keeps their
    // balance for a later run; the ledger postings per partner are unchanged.
    let onlyAffiliateIds: Set<string> | null = null;
    if (body.affiliateIds !== undefined) {
      const rawIds = Array.isArray(body.affiliateIds) ? body.affiliateIds : null;
      const ids = (rawIds ?? []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 128);
      if (!rawIds || ids.length === 0 || ids.length !== rawIds.length || ids.length > 1000) {
        return c.json(validationErrorBody([{ field: "affiliateIds", message: "Send 1–1000 partner ids, or leave affiliateIds out to pay everyone eligible" }]), 400);
      }
      onlyAffiliateIds = new Set(ids);
    }
    // Optional "everyone except these partners": they keep their balance for a later run.
    let excludedAffiliateIds: Set<string> | null = null;
    if (body.excludeAffiliateIds !== undefined) {
      const rawIds = Array.isArray(body.excludeAffiliateIds) ? body.excludeAffiliateIds : null;
      const ids = (rawIds ?? []).filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 128);
      if (!rawIds || ids.length !== rawIds.length || ids.length > 1000) {
        return c.json(validationErrorBody([{ field: "excludeAffiliateIds", message: "Send up to 1000 partner ids to leave out of this run" }]), 400);
      }
      if (onlyAffiliateIds) {
        return c.json(validationErrorBody([{ field: "excludeAffiliateIds", message: "Use either affiliateIds or excludeAffiliateIds, not both" }]), 400);
      }
      excludedAffiliateIds = new Set(ids);
    }
    const program = await db
      .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<ProgramRow>();
    if (!program) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);

    const idemHeader = (readIdempotencyKey(c.req.raw) ?? body.idempotencyKey ?? "").trim();
    // A dry run only previews; it never claims the idempotency key.
    const idemScopeKey =
      idemHeader && body.dryRun !== true ? `payout_batch:${ctx.orgId}:${program.id}:${ctx.envMode}:${idemHeader}` : null;
    if (idemScopeKey) {
      const cached = await db
        .prepare("SELECT response_json FROM operation_idempotency WHERE scope_key = ? AND expires_at > ? LIMIT 1")
        .bind(idemScopeKey, Date.now())
        .first<{ response_json: string }>()
        .catch(nullIfMissingSchema);
      if (cached) {
        if (cached.response_json === '{"__state":"in_progress"}') {
          return c.json(
            { error: { code: "idempotency_in_progress", message: "A payout batch with this Idempotency-Key is still being processed. Retry shortly." } },
            409,
          );
        }
        return c.json({ ...(JSON.parse(cached.response_json) as Record<string, unknown>), duplicate: true }, 200);
      }
      // Claim the key BEFORE touching the ledger, so two concurrent requests with the same key can
      // never both create a batch. The placeholder is replaced with the real response at the end.
      const claimNow = Date.now();
      await db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND expires_at <= ?").bind(idemScopeKey, claimNow).run().catch(() => {});
      const idemClaim = await db
        .prepare(
          "INSERT OR IGNORE INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, '{\"__state\":\"in_progress\"}', ?, ?)",
        )
        .bind(idemScopeKey, ctx.orgId, claimNow, claimNow + 86_400_000)
        .run();
      if ((idemClaim.meta?.changes ?? 1) === 0) {
        return c.json(
          { error: { code: "idempotency_in_progress", message: "A payout batch with this Idempotency-Key is already being processed." } },
          409,
        );
      }
    }
    // Releases the in-progress claim when this request ends without creating a batch, so the
    // caller can retry with the same key. (Once money may have moved, the claim is kept.)
    const releaseIdemClaim = async () => {
      if (!idemScopeKey) return;
      await db
        .prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND response_json = '{\"__state\":\"in_progress\"}'")
        .bind(idemScopeKey)
        .run()
        .catch(() => {});
    };

    // Same effective settings the console and portal show (saved setup, or the shared defaults; an
    // unsaved "we pay everyone" default the plan doesn't include falls back to a CSV).
    const payoutSettings = await service.resolvePayoutSettings(db, ctx.orgId, program.id, {
      ctx,
      programMinPayoutMinor: program.min_payout_minor,
    });
    const effectiveMode: string = payoutSettings.executionMode;
    const effectiveMinPayout = payoutSettings.minPayoutMinor;
    const requireVerifiedTaxForm = payoutSettings.requireVerifiedTaxForm;

    if (effectiveMode === "cloud_auto_payout" || effectiveMode === "self_managed_api") {
      const gate = await ports.quota.check(
        ctx,
        effectiveMode === "cloud_auto_payout" ? "cloud_auto_payout" : "byok_auto_payout",
      );
      if (!gate.allowed) {
        await releaseIdemClaim();
        return c.json(
          { error: { code: "plan_upgrade_required", message: gate.reason ?? "Plan upgrade required", upgradeTier: gate.upgradeTier } },
          403,
        );
      }
    }

    const ledgerDO = service.getLedgerDO(ctx.orgId, program.id, ctx.envMode);
    // Preview: what WOULD be paid, and who is held back and why, so a person (or agent) can confirm before
    // money moves. Nothing is locked or written.
    if (body.dryRun === true) {
      await ledgerDO.flushOutboxToD1().catch(() => {});
      const readiness = await service.payoutReadiness(db, ctx, program, {
        settings: payoutSettings,
        affiliateIds: onlyAffiliateIds ? [...onlyAffiliateIds] : null,
      });
      const picked = readiness.rows.filter((r) => !excludedAffiliateIds?.has(r.affiliateId));
      const payable = picked.filter((r) => r.reasons.length === 0);
      const held = picked.filter((r) => r.reasons.length > 0);
      if (picked.every((r) => r.reasons.includes("under_min") || r.reasons.includes("inactive"))) {
        return c.json({ error: { code: "no_eligible_payables", message: "No affiliates meet minimum payout threshold" } }, 400);
      }
      return c.json({
        dryRun: true,
        programId: program.id,
        currency: program.currency,
        affiliateCount: payable.length,
        totalAmountMinor: payable.reduce((sum, r) => sum + r.amountMinor, 0),
        minPayoutMinor: effectiveMinPayout,
        // Everyone one run can hold, so a caller can pay exactly the partners it showed.
        partners: payable.slice(0, MAX_PARTNERS_PER_RUN).map((r) => ({ affiliateId: r.affiliateId, payableMinor: r.amountMinor })),
        heldCount: held.length,
        heldAmountMinor: held.reduce((sum, r) => sum + r.payableMinor, 0),
        held: held.slice(0, 200).map((r) => ({ affiliateId: r.affiliateId, payableMinor: r.payableMinor, reasons: r.reasons })),
      });
    }
    // Partners who asked to be paid passed the minimum when they asked: a minimum raised since doesn't hold them.
    const askedToBePaid = new Set(
      (
        (await db
          .prepare("SELECT DISTINCT affiliate_id FROM payout_requests WHERE org_id = ? AND program_id = ? AND status = 'requested'")
          .bind(ctx.orgId, program.id)
          .all<{ affiliate_id: string }>()
          .catch(nullIfMissingSchema)) ?? { results: [] }
      ).results.map((r) => r.affiliate_id),
    );
    const allEligible = (await ledgerDO.listEligiblePayables(askedToBePaid.size > 0 ? 1 : effectiveMinPayout, program.currency)).filter(
      (b) => b.payableMinor >= effectiveMinPayout || askedToBePaid.has(b.affiliateId),
    );
    const pickedEligible = onlyAffiliateIds
      ? allEligible.filter((b) => onlyAffiliateIds.has(b.affiliateId))
      : excludedAffiliateIds
        ? allEligible.filter((b) => !excludedAffiliateIds.has(b.affiliateId))
        : allEligible;
    // Payout policy: active AND paused partners (incl. partners who left) are paid what they earned
    // before the pause. Fraud-banned, declined and pending partners stay held for review.
    const heldIds = new Set<string>();
    for (let i = 0; i < pickedEligible.length; i += 90) {
      const chunk = pickedEligible.slice(i, i + 90).map((b) => b.affiliateId);
      const rows = (
        await db
          .prepare(
            `SELECT id FROM affiliates WHERE org_id = ? AND id IN (${chunk.map(() => "?").join(",")}) AND status NOT IN ('active', 'paused')`,
          )
          .bind(ctx.orgId, ...chunk)
          .all<{ id: string }>()
      ).results;
      for (const r of rows) heldIds.add(r.id);
    }
    const eligible = pickedEligible.filter((b) => !heldIds.has(b.affiliateId));
    if (eligible.length === 0) {
      await releaseIdemClaim();
      return c.json({ error: { code: "no_eligible_payables", message: "No affiliates meet minimum payout threshold" } }, 400);
    }
    const now = Date.now();
    const batchId = createId("pbt", now);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      await releaseIdemClaim();
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const signingSecret = secretRes.secret;
    const dispatchItems: Array<{
      payoutItemId: string;
      affiliateId: string;
      amountMinor: number;
      currency: string;
      payoutRail: "stripe_connect" | "wise" | "paypal" | "crypto_usdc" | "ach" | "wire" | "stripe_customer_credit" | "manual";
      recipientEmail: string;
      destinationAccount: string | null;
      creatorPassportId: string | null;
      taxVerified?: boolean;
      countryCode?: string | null;
      ytdPaidUsdMinor?: number;
      lockedRequestId?: string | null;
    }> = [];

    const curYearStartMs = taxYearBoundsMs(taxYearOf(now)).startMs;
    let totalAmountMinor = 0;
    let skippedCoolingCount = 0;
    let skippedMethodCount = 0;
    let dispatchRes: Awaited<ReturnType<typeof ports.payouts.dispatchBatch>>;
    let externalDispatchStarted = false;
    const ledgerLockedItemIds = new Set<string>();

    try {
      for (const bal of eligible) {
        const aff = await db
          .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ? AND env_mode = ? AND status IN ('active', 'paused')")
          .bind(bal.affiliateId, ctx.orgId, ctx.envMode)
          .first<AffiliateRow>();
        if (!aff) continue;

        // The 24-hour wait after a payout-detail change guards real money against a hijacked account.
        // Test mode moves only test money, so it pays at once (and app reviewers can test payouts).
        if (aff.payout_updated_at != null && ctx.envMode !== "test") {
          if (now - aff.payout_updated_at < 86_400_000) {
            skippedCoolingCount++;
            continue;
          }
        }

        const [localTax, ytdByCurr, openReq] = await Promise.all([
          db
            .prepare("SELECT status, country_code, expires_at FROM affiliate_tax_profiles WHERE affiliate_id = ?")
            .bind(aff.id)
            .first<{ status: string; country_code: string | null; expires_at: number | null }>()
            .catch(nullIfMissingSchema),
          db
            .prepare(
              "SELECT currency, COALESCE(SUM(amount_minor), 0) as ytd FROM payout_items WHERE org_id = ? AND affiliate_id = ? AND status = 'settled' AND settled_at >= ? GROUP BY currency",
            )
            .bind(ctx.orgId, aff.id, curYearStartMs)
            .all<{ currency: string; ytd: number }>(),
          db
            .prepare(
              "SELECT id, requested_amount_minor FROM payout_requests WHERE org_id = ? AND program_id = ? AND affiliate_id = ? AND status = 'requested' ORDER BY requested_at DESC LIMIT 1",
            )
            .bind(ctx.orgId, program.id, aff.id)
            .first<{ id: string; requested_amount_minor: number }>()
            .catch(nullIfMissingSchema),
        ]);
        const itemAmountMinor = openReq
          ? Math.min(bal.payableMinor, Math.max(0, openReq.requested_amount_minor))
          : bal.payableMinor;
        if (itemAmountMinor <= 0) continue;

        let ytdPaidUsdMinor = 0;
        for (const yr of ytdByCurr.results ?? []) {
          try {
            ytdPaidUsdMinor += convertCurrencyMinor(yr.ytd, yr.currency, "USD", resolveFxRateMicros(yr.currency, "USD"));
          } catch {
            ytdPaidUsdMinor += yr.ytd;
          }
        }
        const localTaxOk =
          localTax?.status === "verified" && (localTax.expires_at == null || localTax.expires_at >= now);

        const itemId = createId("pit", now);
        const decryptedDest = aff.payout_details_encrypted
          ? await decryptStoredField(
              db,
              { table: "affiliates", column: "payout_details_encrypted", id: aff.id, orgId: ctx.orgId },
              aff.payout_details_encrypted,
              signingSecret,
            )
          : null;
        const effectiveRail = decryptedDest?.startsWith("usdc:")
          ? "crypto_usdc"
          : decryptedDest?.startsWith("ach:")
            ? "ach"
            : decryptedDest?.startsWith("stripe_credit:")
              ? "stripe_customer_credit"
              : (aff.payout_method_type ?? "manual");
        const cleanDest = decryptedDest ? decryptedDest.replace(/^(usdc|ach|stripe_credit):/i, "") : null;
        if (platformCannotPay(ports.payouts, { executionMode: effectiveMode, envMode: ctx.envMode, rail: effectiveRail })) {
          skippedMethodCount++;
          continue;
        }

        // Track the item before mutating ProgramLedgerDO so a mid-loop failure can clean up its D1 rows.
        // Whether its ledger lock actually landed is tracked separately in `ledgerLockedItemIds`: the
        // rollback must never unlock an item whose `payout_lock` was rejected, because the DO checks
        // the affiliate's aggregate locked balance and would release funds held by another batch.
        dispatchItems.push({
          payoutItemId: itemId,
          affiliateId: aff.id,
          amountMinor: itemAmountMinor,
          currency: program.currency,
          payoutRail: effectiveRail,
          recipientEmail: aff.email,
          destinationAccount: cleanDest,
          creatorPassportId: aff.creator_passport_id,
          taxVerified: localTaxOk,
          countryCode: localTax?.country_code ?? null,
          ytdPaidUsdMinor,
          lockedRequestId: openReq?.id ?? null,
        });

        // 1. Lock funds atomically in ProgramLedgerDO (`AFF_PAYABLE -> AFF_LOCKED`) & bind FIFO commissions
        await ledgerDO.postTransaction(
          ctx.orgId,
          program.id,
          {
            txId: createId("jtx", now),
            idempotencyKey: `lock:${batchId}:${aff.id}`,
            txType: "payout_lock",
            currency: program.currency,
            referenceType: "payout_item",
            referenceId: itemId,
            memo: `Locked for payout batch ${batchId}`,
            lines: buildPayoutLockLines(aff.id, itemAmountMinor),
          },
          now,
          ctx.envMode,
        );
        ledgerLockedItemIds.add(itemId);
        await service.lockCommissionsForPayoutItem(
          db,
          ctx.orgId,
          program.id,
          ctx.envMode,
          aff.id,
          itemId,
          itemAmountMinor,
          now,
        );
        if (openReq) {
          await db
            .prepare("UPDATE payout_requests SET status = 'locked_in_batch', batch_id = ?, payout_item_id = ? WHERE id = ?")
            .bind(batchId, itemId, openReq.id)
            .run()
            .catch(() => {});
        }
      }

      if (dispatchItems.length === 0) {
        if (skippedCoolingCount > 0) {
          await releaseIdemClaim();
          return c.json(
            {
              error: {
                code: "payout_destination_cooling_period",
                message:
                  "Eligible partner payout destinations are within the mandatory 24-hour security cooling period after a recent destination update.",
              },
            },
            409,
          );
        }
        await releaseIdemClaim();
        if (skippedMethodCount > 0) return c.json({ error: PLATFORM_CANNOT_PAY_ERROR }, 409);
        return c.json({ error: { code: "no_eligible_payables", message: "No active affiliates meet minimum payout threshold" } }, 400);
      }

      totalAmountMinor = dispatchItems.reduce((sum, i) => sum + i.amountMinor, 0);
      // Persist `payout_batches` AND pre-locked `payout_items` BEFORE calling external payout rails so an isolate crash
      // after dispatching money NEVER loses `payout_items` records!
      await db.batch([
        db
          .prepare(
            `INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at)
             VALUES (?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?, ?)`,
          )
          .bind(batchId, ctx.orgId, program.id, ctx.envMode, program.currency, effectiveMode, dispatchItems.length, totalAmountMinor, ctx.actorId ?? null, now),
        ...dispatchItems.map((item) =>
          db
            .prepare(
              `INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, tax_withheld_minor, payout_rail, status, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'locked', ?)`,
            )
            .bind(item.payoutItemId, ctx.orgId, batchId, item.affiliateId, item.currency, item.amountMinor, item.payoutRail, now),
        ),
      ]);

      externalDispatchStarted = true;
      dispatchRes = await ports.payouts.dispatchBatch({
        orgId: ctx.orgId,
        programId: program.id,
        batchId,
        requireVerifiedTaxForm,
        envMode: ctx.envMode === "test" ? "test" : "live",
        // Upfront funding is the deployment's decision (Cloud requires it); never taken from the request.
        executionMode: effectiveMode as "cloud_auto_payout" | "self_managed_api" | "manual_export",
        items: dispatchItems,
      });
    } catch (err) {
      // CRITICAL `[LED-06/11]`: Only auto-unlock `AFF_LOCKED` if external wire dispatch did NOT start!
      // Once `dispatchBatch` has begun calling Stripe/Wise/PayPal, leave items `'sent'` in D1 and `'AFF_LOCKED'` in DO
      // for webhook/manual reconciliation so already-dispatched transfers can NEVER be double-paid!
      if (!externalDispatchStarted) {
        for (const item of dispatchItems) {
          if (ledgerLockedItemIds.has(item.payoutItemId)) await ledgerDO
            .postTransaction(
              ctx.orgId,
              program.id,
              {
                txId: createId("jtx", Date.now()),
                idempotencyKey: `rollback_unlock:${item.payoutItemId}`,
                txType: "payout_unlock",
                currency: item.currency,
                referenceType: "payout_item",
                referenceId: item.payoutItemId,
                memo: "Automatic rollback before external batch dispatch",
                lines: buildPayoutUnlockLines(item.affiliateId, item.amountMinor),
              },
              Date.now(),
              ctx.envMode,
            )
            .catch(() => {});
          await db
            .prepare("UPDATE commissions SET status = 'approved', payout_item_id = NULL WHERE payout_item_id = ? AND status = 'locked_in_batch'")
            .bind(item.payoutItemId)
            .run()
            .catch(() => {});
          if (item.lockedRequestId) {
            await db
              .prepare("UPDATE payout_requests SET status = 'requested', batch_id = NULL, payout_item_id = NULL WHERE id = ? AND status = 'locked_in_batch'")
              .bind(item.lockedRequestId)
              .run()
              .catch(() => {});
          }
        }
        await db.batch([
          db.prepare("UPDATE payout_items SET status = 'failed_unlocked', failure_reason = 'Pre-dispatch rollback' WHERE batch_id = ?").bind(batchId),
          db.prepare("UPDATE payout_batches SET status = 'failed', completed_at = ? WHERE id = ?").bind(Date.now(), batchId),
        ]).catch(() => {});
        await ledgerDO.flushOutboxToD1().catch(() => {});
        // Nothing was sent and every lock was rolled back: the key may be retried.
        await releaseIdemClaim();
      } else {
        const errMsg = err instanceof Error ? err.message : "Dispatch interrupted — awaiting manual/webhook reconciliation";
        await db
          .prepare("UPDATE payout_items SET status = 'sent', failure_reason = ? WHERE batch_id = ? AND status = 'locked'")
          .bind(errMsg, batchId)
          .run()
          .catch(() => {});
        await ledgerDO.flushOutboxToD1().catch(() => {});
      }
      throw err;
    }

    // Persist what the provider told us for EVERY item before any per-item bookkeeping. The
    // outcomes (transfer ids, withholding, failure reasons) otherwise exist only in memory; if one
    // item's ledger post or receipt email threw, every later item whose money had already been
    // sent stayed `locked` with no transfer id — and a later "fail & unlock" would pay it twice.
    await db
      .batch(
        dispatchItems.map((item) => {
          const outcome = dispatchRes.results.find((r) => r.payoutItemId === item.payoutItemId);
          const moneyMayHaveMoved = outcome?.status === "settled" || outcome?.status === "sent";
          return db
            .prepare(
              `UPDATE payout_items
               SET tax_withheld_minor = ?, external_transfer_id = COALESCE(?, external_transfer_id), failure_reason = ?,
                   status = CASE WHEN ? = 1 THEN 'sent' ELSE status END
               WHERE id = ? AND org_id = ? AND status IN ('locked', 'sent')`,
            )
            .bind(
              Math.max(0, Math.min(item.amountMinor, Math.round(outcome?.taxWithheldMinor ?? 0))),
              outcome?.externalTransferId ?? null,
              outcome?.failureReason ?? null,
              moneyMayHaveMoved ? 1 : 0,
              item.payoutItemId,
              ctx.orgId,
            );
        }),
      )
      .catch(() => {});

    const itemBookkeepingErrors: Array<{ payoutItemId: string; message: string }> = [];
    // Items whose settle/unlock already reached the ledger: their status is final from then on.
    const ledgerPostedItemIds = new Set<string>();
    for (const item of dispatchItems) {
      try {
        const outcome = dispatchRes.results.find((r) => r.payoutItemId === item.payoutItemId);
        const rawStatus = outcome?.status ?? "locked";
        const status = rawStatus === "awaiting_funding" ? "locked" : rawStatus;
        const taxWithheldMinor = Math.max(0, Math.min(item.amountMinor, Math.round(outcome?.taxWithheldMinor ?? 0)));

        // Compare-and-set: only an item still open (locked/sent) is claimed. One that a provider
        // webhook or a manual mark-paid already settled or unlocked meanwhile is left alone, so its
        // money is never moved on the ledger a second time.
        const claim = await db
          .prepare(
            `UPDATE payout_items
             SET tax_withheld_minor = ?, external_transfer_id = ?, status = ?, failure_reason = ?, settled_at = ?
             WHERE id = ? AND org_id = ? AND status IN ('locked', 'sent')`,
          )
          .bind(
            taxWithheldMinor,
            outcome?.externalTransferId ?? null,
            status,
            outcome?.failureReason ?? null,
            status === "settled" ? now : null,
            item.payoutItemId,
            ctx.orgId,
          )
          .run();
        if ((claim.meta?.changes ?? 0) === 0) continue;

        // Handle immediate settlement, tax hold unlock, or bounced transfer unlock atomically!
        if (status === "settled") {
          await ledgerDO.postTransaction(
            ctx.orgId,
            program.id,
            {
              txId: createId("jtx", now),
              idempotencyKey: `settle:${item.payoutItemId}`,
              txType: "payout_settle",
              currency: item.currency,
              referenceType: "payout_item",
              referenceId: item.payoutItemId,
              memo:
                taxWithheldMinor > 0
                  ? `Auto-settled via ${item.payoutRail} (${taxWithheldMinor} minor backup tax withheld)`
                  : `Auto-settled via ${item.payoutRail}`,
              lines: buildPayoutSettleLines(item.affiliateId, item.amountMinor, taxWithheldMinor),
            },
            now,
            ctx.envMode,
          );
          ledgerPostedItemIds.add(item.payoutItemId);
          await db
            .prepare(
              "UPDATE commissions SET status = 'paid', updated_at = ? WHERE payout_item_id = ? AND status = 'locked_in_batch'",
            )
            .bind(now, item.payoutItemId)
            .run();
          // Only the request this batch locked moves on (never one already settled/canceled elsewhere).
          await db
            .prepare(
              "UPDATE payout_requests SET status = 'settled', external_transfer_id = ?, processed_at = ? WHERE payout_item_id = ? AND org_id = ? AND status = 'locked_in_batch'",
            )
            .bind(outcome?.externalTransferId ?? null, now, item.payoutItemId, ctx.orgId)
            .run()
            .catch(() => {});
          const settledAff = await db
            .prepare("SELECT display_name, email, preferred_locale FROM affiliates WHERE id = ?")
            .bind(item.affiliateId)
            .first<{ display_name: string; email: string; preferred_locale: string | null }>();
          if (settledAff) {
            const mail = renderPayoutReceiptHelper(
              program.name,
              await service.partnerPortalUrl(ctx.orgId, program, { portalOrigin: new URL(c.req.url).origin, tab: "earnings" }),
              settledAff.display_name,
              item.amountMinor,
              item.currency,
              item.payoutRail,
              outcome?.externalTransferId,
              settledAff.preferred_locale,
            );
            await service.dispatchAndLogEmail(db, {
              orgId: ctx.orgId,
              programId: program.id,
              template: "partner.payout_disbursed",
              to: settledAff.email,
              fromName: `${program.name} Payouts`,
              ...mail,
            });
          }
        } else if (status === "held_missing_tax" || status === "failed_unlocked") {
          await ledgerDO.postTransaction(
            ctx.orgId,
            program.id,
            {
              txId: createId("jtx", now),
              idempotencyKey: `unlock:${item.payoutItemId}`,
              txType: "payout_unlock",
              currency: item.currency,
              referenceType: "payout_item",
              referenceId: item.payoutItemId,
              memo: outcome?.failureReason ?? status,
              lines: buildPayoutUnlockLines(item.affiliateId, item.amountMinor),
            },
            now,
            ctx.envMode,
          );
          // From here on the amount is payable again: the item must never go back to `locked`
          // (a later mark-paid would then settle money the partner can already withdraw).
          ledgerPostedItemIds.add(item.payoutItemId);
          await db
            .prepare(
              "UPDATE commissions SET status = 'approved', payout_item_id = NULL, updated_at = ? WHERE payout_item_id = ? AND status = 'locked_in_batch'",
            )
            .bind(now, item.payoutItemId)
            .run();
          // Status guard: a request this batch no longer owns (settled by a webhook that beat us,
          // canceled, re-requested) must not be rewritten from this now-stale dispatch result.
          await db
            .prepare("UPDATE payout_requests SET status = ?, note = ?, processed_at = ? WHERE payout_item_id = ? AND org_id = ? AND status = 'locked_in_batch'")
            .bind(status, partnerFacingPayoutFailure(outcome?.failureReason, item.payoutRail) ?? status, now, item.payoutItemId, ctx.orgId)
            .run()
            .catch(() => {});
          const heldAff = await db
            .prepare("SELECT display_name, email, preferred_locale FROM affiliates WHERE id = ?")
            .bind(item.affiliateId)
            .first<{ display_name: string; email: string; preferred_locale: string | null }>();
          if (heldAff) {
            const branding = JSON.parse(program.branding_json || "{}") as { primaryColor?: string };
            if (status === "held_missing_tax") {
              const mail = renderTaxFormActionRequiredEmail(
                {
                  brandName: program.name,
                  primaryColorHex: branding.primaryColor ?? "#5b6f00",
                  portalUrl: await service.partnerPortalUrl(ctx.orgId, program, { portalOrigin: new URL(c.req.url).origin, tab: "earnings" }),
                  locale: normalizeLocale(heldAff.preferred_locale),
                },
                { displayName: heldAff.display_name, payableMinor: item.amountMinor, currency: item.currency },
              );
              await service.dispatchAndLogEmail(db, {
                orgId: ctx.orgId,
                programId: program.id,
                template: "partner.tax_form_action_required",
                to: heldAff.email,
                fromName: `${program.name} Payouts`,
                ...mail,
              });
            } else {
              const bounceMail = renderPayoutBouncedEmail(
                {
                  brandName: program.name,
                  primaryColorHex: branding.primaryColor ?? "#5b6f00",
                  portalUrl: await service.partnerPortalUrl(ctx.orgId, program, {
                    portalOrigin: new URL(c.req.url).origin,
                    tab: "earnings",
                    anchor: "payout-settings",
                  }),
                  locale: normalizeLocale(heldAff.preferred_locale),
                },
                {
                  displayName: heldAff.display_name,
                  amountMinor: item.amountMinor,
                  currency: item.currency,
                  rail: payoutMethodDisplayName(item.payoutRail),
                  // Plain wording only: never the provider's raw failure text.
                  reason:
                    partnerFacingPayoutFailure(outcome?.failureReason ?? "Transfer bounced — funds returned to payable balance", item.payoutRail) ??
                    "Your payout couldn't be completed.",
                },
              );
              await service.dispatchAndLogEmail(db, {
                orgId: ctx.orgId,
                programId: program.id,
                template: "partner.payout_bounced",
                to: heldAff.email,
                fromName: `${program.name} Payouts`,
                ...bounceMail,
              });
            }
          }
        }
      } catch (itemErr) {
        // One item's bookkeeping failure must not strand the rest of the batch. Leave this item in
        // the non-terminal state recorded above (`sent` if money may have moved, otherwise still
        // `locked`) so it is reconciled by the provider webhook or a manual mark-paid / fail-unlock.
        const outcome = dispatchRes.results.find((r) => r.payoutItemId === item.payoutItemId);
        const moneyMayHaveMoved = outcome?.status === "settled" || outcome?.status === "sent";
        const message = itemErr instanceof Error ? itemErr.message : "Post-dispatch bookkeeping failed";
        itemBookkeepingErrors.push({ payoutItemId: item.payoutItemId, message });
        if (ledgerPostedItemIds.has(item.payoutItemId)) {
          // The settle/unlock is already on the ledger: keep the final status (re-opening it would let
          // a mark-paid settle money that is payable again), and only note what needs a look.
          await db
            .prepare("UPDATE payout_items SET failure_reason = ? WHERE id = ? AND org_id = ?")
            .bind(`Needs reconciliation: ${message}`.slice(0, 480), item.payoutItemId, ctx.orgId)
            .run()
            .catch(() => {});
        } else {
          await db
            .prepare("UPDATE payout_items SET status = ?, failure_reason = ? WHERE id = ? AND org_id = ?")
            .bind(
              moneyMayHaveMoved ? "sent" : "locked",
              `Needs reconciliation: ${message}`.slice(0, 480),
              item.payoutItemId,
              ctx.orgId,
            )
            .run()
            .catch(() => {});
        }
      }
    }

    const allSettled =
      dispatchItems.length > 0 &&
      itemBookkeepingErrors.length === 0 &&
      dispatchItems.every((i) => dispatchRes.results.find((r) => r.payoutItemId === i.payoutItemId)?.status === "settled");
    const anyAwaitingFunding = Boolean(
      dispatchRes.awaitingFunding ||
        dispatchRes.results.some((r) => r.status === "awaiting_funding"),
    );
    const anyInFlight = itemBookkeepingErrors.length > 0 || dispatchItems.some((i) => {
      const st = dispatchRes.results.find((r) => r.payoutItemId === i.payoutItemId)?.status ?? "locked";
      return st === "sent" || st === "locked" || st === "awaiting_funding";
    });
    const anySettled = dispatchItems.some(
      (i) => dispatchRes.results.find((r) => r.payoutItemId === i.payoutItemId)?.status === "settled",
    );
    const batchFinalStatus = anyAwaitingFunding
      ? "awaiting_funding"
      : allSettled
        ? "completed"
        : effectiveMode === "manual_export" && anyInFlight
          ? "draft"
          : anyInFlight
            ? "processing"
            : anySettled
              ? "completed"
              : "failed";
    const r2CsvKey = dispatchRes.exportCsv ? `exports/payouts/${batchId}.csv` : null;
    if (r2CsvKey && options.getBindings(c.req.raw).ASSETS_R2 && dispatchRes.exportCsv) {
      await options.getBindings(c.req.raw).ASSETS_R2!.put(r2CsvKey, dispatchRes.exportCsv);
    }
    await db
      .prepare(
        "UPDATE payout_batches SET status = ?, merchant_stripe_invoice_id = ?, export_csv_r2_key = COALESCE(?, export_csv_r2_key), completed_at = ? WHERE id = ?",
      )
      .bind(
        batchFinalStatus,
        dispatchRes.merchantStripeInvoiceId ?? null,
        r2CsvKey,
        batchFinalStatus === "completed" ? now : null,
        batchId,
      )
      .run();

    // Sync any matching creator `payout_requests` into locked/settled/held state!
    for (const item of dispatchItems) {
      const outcome = dispatchRes.results.find((r) => r.payoutItemId === item.payoutItemId);
      const st = outcome?.status ?? "locked";
      const reqStatus =
        st === "settled"
          ? "settled"
          : st === "held_missing_tax"
            ? "held_missing_tax"
            : st === "failed_unlocked"
              ? "failed_unlocked"
              : "locked_in_batch";
      if (item.lockedRequestId) {
        await db
          .prepare(
            // Status guard: only a request this batch still holds is moved. One that a provider
            // webhook settled, or that was released/re-requested meanwhile, is never rewritten from
            // this (now stale) dispatch result.
            `UPDATE payout_requests
             SET status = ?, batch_id = ?, payout_item_id = ?, external_transfer_id = COALESCE(?, external_transfer_id), processed_at = ?
             WHERE id = ? AND org_id = ? AND status = 'locked_in_batch' AND (payout_item_id IS NULL OR payout_item_id = ?)`,
          )
          .bind(
            reqStatus,
            batchId,
            item.payoutItemId,
            outcome?.externalTransferId ?? null,
            st === "settled" ? now : null,
            item.lockedRequestId,
            ctx.orgId,
            item.payoutItemId,
          )
          .run();
      }
    }

    await ledgerDO.flushOutboxToD1();

    if (batchFinalStatus === "completed") {
      await service.getLiveDO(ctx.orgId).broadcastEvent({
        id: createId("evt", now),
        type: "payout.completed",
        envMode: ctx.envMode,
        programId: program.id,
        timestamp: now,
        summary: `Payout batch ${batchId} settled (${dispatchItems.length} partners • ${formatMinorCurrency(totalAmountMinor, program.currency)})`,
        payload: { batchId, affiliateCount: dispatchItems.length, totalAmountMinor, amountMinor: totalAmountMinor, currency: program.currency },
      });
      await service.emitOutboundEvent(db, ctx, program.id, "payout.completed", {
        batchId,
        affiliateCount: dispatchItems.length,
        totalAmountMinor,
        currency: program.currency,
      });
    }

    const responsePayload = {
      batchId,
      status: batchFinalStatus,
      affiliateCount: dispatchItems.length,
      totalAmountMinor,
      merchantStripeInvoiceId: dispatchRes.merchantStripeInvoiceId ?? null,
      awaitingFunding: anyAwaitingFunding,
      fundingInvoiceId: dispatchRes.fundingInvoiceId ?? null,
      fundingCheckoutUrl: dispatchRes.fundingCheckoutUrl ?? null,
      exportCsv: dispatchRes.exportCsv ?? null,
      results: dispatchRes.results,
    };
    if (idemScopeKey) {
      await db
        .prepare(
          `INSERT OR REPLACE INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(idemScopeKey, ctx.orgId, JSON.stringify(responsePayload), now, now + 86_400_000)
        .run()
        .catch(() => {});
    }
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "payout_batch.created", "payout_batch", batchId, {
        programId: program.id,
        affiliateCount: dispatchItems.length,
        totalAmountMinor,
        currency: program.currency,
        status: batchFinalStatus,
      })
      .catch(() => {});
    return c.json(responsePayload, 201);
  });

  app.post("/v1/payout-batches/:id/mark-paid", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const batchId = c.req.param("id");
    const body = (await c.req.json().catch(() => ({}))) as { externalReference?: string };
    const batch = await db
      .prepare("SELECT * FROM payout_batches WHERE id = ? AND org_id = ?")
      .bind(batchId, ctx.orgId)
      .first<{ id: string; program_id: string; env_mode?: "live" | "test"; currency: string; status: string; total_amount_minor: number; execution_mode?: string | null }>();
    if (!batch) return c.json({ error: { code: "not_found", message: "Payout batch not found" } }, 404);
    if (ctx.restrictedProgramId && batch.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (ctx.actorType === "api_key" && (batch.env_mode || "live") !== ctx.envMode) {
      return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
    }
    // A cloud auto-payout batch waiting for its funding invoice pays itself once funded. Marking it
    // paid by hand as well would settle the same money twice.
    if (batch.execution_mode === "cloud_auto_payout" && batch.status === "awaiting_funding") {
      return c.json(
        {
          error: {
            code: "batch_awaiting_funding",
            message: "This batch is paid automatically once its funding invoice is paid, so it can't be marked as paid by hand.",
          },
        },
        409,
      );
    }

    const items = (
      await db
        .prepare("SELECT * FROM payout_items WHERE batch_id = ? AND status IN ('locked', 'sent')")
        .bind(batchId)
        .all<{ id: string; affiliate_id: string; amount_minor: number; tax_withheld_minor?: number; currency: string; payout_rail: string; status: string; external_transfer_id?: string | null }>()
    ).results;

    if (batch.status === "completed" && items.length === 0) {
      return c.json({ batchId, status: "completed", settledItems: 0, duplicate: true });
    }
    // Nothing left to settle on a batch that never completed (every item failed and was unlocked,
    // or the batch was rolled back): refuse instead of flipping it to `completed` and announcing a
    // payout of the full batch total that never happened.
    if (items.length === 0) {
      return c.json(
        {
          error: {
            code: "nothing_to_settle",
            message: `Payout batch is '${batch.status}' and has no locked or sent items to mark as paid`,
          },
        },
        409,
      );
    }

    const now = Date.now();
    const batchEnv: "live" | "test" = batch.env_mode === "test" ? "test" : "live";
    const ledgerDO = service.getLedgerDO(ctx.orgId, batch.program_id, batchEnv);
    const settledList: typeof items = [];
    for (const item of items) {
      const withheldMinor = Math.max(0, Math.min(item.amount_minor, Math.round(item.tax_withheld_minor ?? 0)));
      // Compare-and-set before touching the ledger: only an item still locked/sent is settled here.
      // One that was unlocked (its money is payable again) or settled meanwhile is skipped.
      const previousStatus = item.status === "sent" ? "sent" : "locked";
      // Settle under the reference the lock was posted under (a Slack-approved withdrawal is locked
      // under its request), so the ledger's one-close-per-lock guard holds. Resolved before the
      // claim: a failed lookup leaves the item untouched.
      const settleRef = await resolvePayoutItemLedgerReference(db, ctx.orgId, item.id);
      const claim = await db
        .prepare(
          "UPDATE payout_items SET status = 'settled', external_transfer_id = ?, settled_at = ? WHERE id = ? AND org_id = ? AND batch_id = ? AND status IN ('locked', 'sent')",
        )
        .bind(body.externalReference ?? `manual_${batchId}`, now, item.id, ctx.orgId, batchId)
        .run();
      if ((claim.meta?.changes ?? 0) === 0) continue;
      try {
        await ledgerDO.postTransaction(
          ctx.orgId,
          batch.program_id,
          {
            txId: createId("jtx", now),
            idempotencyKey: `settle:${item.id}`,
            txType: "payout_settle",
            currency: item.currency,
            ...settleRef,
            memo: body.externalReference ?? `Manual batch settled ${batchId}`,
            lines: buildPayoutSettleLines(item.affiliate_id, item.amount_minor, withheldMinor),
          },
          now,
          batchEnv,
        );
      } catch (err) {
        // Nothing reached the ledger: give the item back its open status so it can be retried.
        await db
          .prepare("UPDATE payout_items SET status = ?, external_transfer_id = ?, settled_at = NULL WHERE id = ? AND org_id = ? AND status = 'settled'")
          .bind(previousStatus, item.external_transfer_id ?? null, item.id, ctx.orgId)
          .run()
          .catch(() => {});
        throw err;
      }
      settledList.push(item);

      // Ensure FIFO commissions up to item.amount_minor are bound ONLY if zero commissions were ever bound to item.id
      const preLocked = await db
        .prepare("SELECT COUNT(*) as cnt FROM commissions WHERE org_id = ? AND payout_item_id = ?")
        .bind(ctx.orgId, item.id)
        .first<{ cnt: number }>();
      if ((preLocked?.cnt ?? 0) === 0) {
        // The money has already been settled in the ledger: a lock conflict here only affects which
        // commission rows are labelled paid, so record it instead of failing the settlement.
        await service
          .lockCommissionsForPayoutItem(db, ctx.orgId, batch.program_id, batchEnv, item.affiliate_id, item.id, item.amount_minor, now)
          .catch((err: unknown) =>
            service
              .writeAuditLog(db, ctx.orgId, "system_workflow", "payout_settlement", "payout_item.commission_binding_deferred", "payout_item", item.id, {
                reason: err instanceof Error ? err.message.slice(0, 300) : "unknown",
              })
              .catch(() => {}),
          );
      }

      await db
        .prepare(
          "UPDATE commissions SET status = 'paid', updated_at = ? WHERE payout_item_id = ? AND status = 'locked_in_batch'",
        )
        .bind(now, item.id)
        .run();

      const aff = await db
        .prepare("SELECT display_name, email, preferred_locale FROM affiliates WHERE id = ?")
        .bind(item.affiliate_id)
        .first<{ display_name: string; email: string; preferred_locale: string | null }>();
      const progRow = await db
        .prepare("SELECT name FROM programs WHERE id = ?")
        .bind(batch.program_id)
        .first<{ name: string }>();
      await db
        .prepare(
          "UPDATE payout_requests SET status = 'settled', external_transfer_id = ?, processed_at = ? WHERE payout_item_id = ? AND org_id = ? AND status = 'locked_in_batch'",
        )
        .bind(body.externalReference ?? `manual_${batchId}`, now, item.id, ctx.orgId)
        .run();
      if (aff) {
        const mail = renderPayoutReceiptHelper(
          progRow?.name ?? "Partner Program",
          await service.partnerPortalUrl(ctx.orgId, { id: batch.program_id }, { portalOrigin: new URL(c.req.url).origin, tab: "earnings" }),
          aff.display_name,
          item.amount_minor,
          item.currency,
          item.payout_rail,
          body.externalReference,
          aff.preferred_locale,
        );
        await service.dispatchAndLogEmail(db, {
          orgId: ctx.orgId,
          programId: batch.program_id,
          template: "partner.payout_disbursed",
          to: aff.email,
          fromName: progRow?.name ? `${progRow.name} Payouts` : "Partner Payouts",
          ...mail,
        });
      }
    }
    if (settledList.length === 0) {
      return c.json(
        { error: { code: "nothing_to_settle", message: "Every item in this batch was already settled or unlocked by another update" } },
        409,
      );
    }

    await db
      .prepare("UPDATE payout_batches SET status = 'completed', completed_at = ? WHERE id = ? AND org_id = ?")
      .bind(now, batchId, ctx.orgId)
      .run();
    await ledgerDO.flushOutboxToD1();

    await service.getLiveDO(ctx.orgId).broadcastEvent({
      id: createId("evt", now),
      type: "payout.completed",
      envMode: batchEnv,
      programId: batch.program_id,
      timestamp: now,
      summary: `Manual CSV payout batch ${batchId} marked paid (${settledList.length} items)`,
      payload: { batchId, settledItems: settledList.length, affiliateCount: settledList.length },
    });
    await service.emitOutboundEvent(db, { ...ctx, envMode: batchEnv }, batch.program_id, "payout.completed", {
      batchId,
      settledItems: settledList.length,
      // Report what this call actually settled, not the batch's original total (items that
      // failed and were unlocked earlier were never paid).
      totalAmountMinor: settledList.reduce((sum, it) => sum + it.amount_minor, 0),
      currency: batch.currency,
    });
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "payout_batch.marked_paid", "payout_batch", batchId, {
        settledItems: settledList.length,
        totalAmountMinor: settledList.reduce((sum, it) => sum + it.amount_minor, 0),
        currency: batch.currency,
      })
      .catch(() => {});

    return c.json({ batchId, status: "completed", settledItems: settledList.length });
  });

  app.post("/v1/affiliates/:id/write-off-clawback", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as { programId: string; reason?: string; force?: boolean };
    fillProgramFromKey(ctx, body);
    try {
      const res = await service.writeOffNegativeBalance(
        db,
        ctx,
        body.programId,
        c.req.param("id"),
        body.reason ?? "90-day unrecoverable negative carryover write-off",
        { force: body.force },
      );
      return c.json(res);
    } catch (err) {
      return c.json(
        { error: { code: "writeoff_blocked", message: err instanceof Error ? err.message : "Write-off failed" } },
        400,
      );
    }
  });

  // =========================================================================
  // 4. NATIVE BILLING WEBHOOK RECEIVER (/v1/ingest/:provider/:token)
  // =========================================================================

  app.post("/v1/connectors", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      provider: BillingProvider;
      webhookSecret: string;
      stripeApiKey?: string;
      stripeCouponId?: string;
      stripeApiBase?: string;
      /** Chargebee only: read-only API key (write-only; "" removes it). Needs `config.chargebeeSite`. */
      chargebeeApiKey?: string;
      config?: Record<string, unknown>;
      /** Custom connector only: issue a new signing secret (the old one stops working). */
      rotateSecret?: boolean;
    };
    const programProblem = await fillBodyProgram(db, ctx, body);
    if (programProblem) return c.json({ error: programProblem.error }, programProblem.status);
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json(
        { error: { code: "forbidden_program_scope", message: `API key is restricted to program '${ctx.restrictedProgramId}'` } },
        403,
      );
    }
    // "Custom / other provider": OpenFiliate issues the Standard Webhooks secret (whsec_ + base64 of
    // 32 random bytes). It is returned once, on first save or rotation, and never again.
    let issuedCustomSecret: string | null = null;
    if (body.provider === "custom") {
      const hasCustom = await db
        .prepare("SELECT id FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = 'custom'")
        .bind(ctx.orgId, body.programId)
        .first<{ id: string }>();
      if (!hasCustom || body.rotateSecret === true) {
        const raw = crypto.getRandomValues(new Uint8Array(32));
        issuedCustomSecret = `whsec_${btoa(String.fromCharCode(...raw))}`;
        body.webhookSecret = issuedCustomSecret;
      } else {
        // A merchant-chosen secret is never accepted for custom connectors; keep the stored one.
        body.webhookSecret = "";
      }
    }
    // Chargebee protects webhooks with HTTP basic auth instead of a signature. OpenFiliate issues the
    // username and password (returned once, on first save or rotation) unless the caller sends its own
    // `username:password` (password of at least 16 characters).
    let issuedChargebeeAuth: { username: string; password: string } | null = null;
    if (body.provider === "chargebee") {
      const supplied = typeof body.webhookSecret === "string" ? body.webhookSecret.trim() : "";
      const suppliedOk = /^[^:\s]{1,64}:\S{16,128}$/.test(supplied);
      if (supplied && !suppliedOk && !supplied.startsWith("of_pending_")) {
        return c.json(
          {
            error: {
              code: "invalid_webhook_secret",
              message: "For Chargebee, send webhookSecret as username:password (password of at least 16 characters), or leave it empty to get one generated.",
            },
          },
          400,
        );
      }
      const hasChargebee = await db
        .prepare("SELECT id FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = 'chargebee'")
        .bind(ctx.orgId, body.programId)
        .first<{ id: string }>();
      if (suppliedOk) {
        body.webhookSecret = supplied;
      } else if (!hasChargebee || body.rotateSecret === true) {
        issuedChargebeeAuth = { username: CHARGEBEE_BASIC_AUTH_USERNAME, password: generateChargebeeWebhookPassword() };
        body.webhookSecret = `${issuedChargebeeAuth.username}:${issuedChargebeeAuth.password}`;
      } else {
        body.webhookSecret = "";
      }
    }
    if (body.stripeApiBase !== undefined && body.stripeApiBase.trim()) {
      try {
        const u = new URL(body.stripeApiBase.trim());
        const h = u.hostname.toLowerCase();
        const allowed = h === "localhost" || h === "127.0.0.1" || (u.protocol === "https:" && h === "api.stripe.com");
        if (!allowed) {
          return c.json({ error: { code: "invalid_stripe_api_base", message: "Disallowed Stripe API base URL" } }, 400);
        }
      } catch {
        return c.json({ error: { code: "invalid_stripe_api_base", message: "Malformed Stripe API base URL" } }, 400);
      }
    }
    // `dev_skip_sig` is a local-development convenience. Off localhost it would simply become a
    // publicly known signing key for this connector, so it is refused at save time.
    if (body.webhookSecret === "dev_skip_sig" && !isLoopbackHostname(new URL(c.req.url).hostname.toLowerCase())) {
      return c.json(
        { error: { code: "invalid_webhook_secret", message: "Provide the provider's real webhook signing secret" } },
        400,
      );
    }
    const existing = await db
      .prepare("SELECT credentials_enc, config_json FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = ?")
      .bind(ctx.orgId, body.programId, body.provider)
      .first<{ credentials_enc: string; config_json: string }>();
    let prevCfg: Record<string, unknown> = {};
    try {
      if (existing?.config_json) prevCfg = JSON.parse(existing.config_json) as Record<string, unknown>;
    } catch {}
    const connSecretRes = requireSigningSecret((await initRequest(c.req.raw)).bindings.SIGNING_SECRET, c.req.raw);
    if (!connSecretRes.ok) {
      return c.json({ error: { code: connSecretRes.code, message: connSecretRes.message } }, connSecretRes.status);
    }
    const signingSecretForConn = connSecretRes.secret;
    let prevSecrets: {
      webhookSecret?: string;
      stripeApiKey?: string;
      serviceAccountPrivateKeyPem?: string;
      applePrivateKeyPem?: string;
      chargebeeApiKey?: string;
    } = {};
    if (existing?.credentials_enc) {
      const decPrev = await decryptField(existing.credentials_enc, signingSecretForConn, { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" });
      if (decPrev && decPrev.trim().startsWith("{")) {
        try {
          prevSecrets = JSON.parse(decPrev) as typeof prevSecrets;
        } catch {}
      } else if (decPrev) {
        prevSecrets = { webhookSecret: decPrev };
      }
    }

    const mergedConfig: Record<string, unknown> = { ...prevCfg, ...(body.config ?? {}) };
    if (mergedConfig.envMode !== undefined && mergedConfig.envMode !== "live" && mergedConfig.envMode !== "test") {
      return c.json(validationErrorBody([{ field: "config.envMode", message: "config.envMode must be 'live' or 'test'" }]), 400);
    }
    if (ctx.actorType === "api_key" && ctx.envMode === "test" && (mergedConfig.envMode !== "test" || (existing && !isTestOnlyConnector(existing.config_json)))) {
      return c.json(TEST_KEY_LIVE_CONNECTOR_ERROR, 403);
    }
    // Paddle and Polar sandbox webhooks are indistinguishable from production ones, so the
    // connector must say which environment it is for. Default: live.
    if ((body.provider === "paddle" || body.provider === "polar" || body.provider === "chargebee") && mergedConfig.envMode === undefined) {
      mergedConfig.envMode = "live";
    }
    // Chargebee: optional read-only API key + site. With both, every webhook event is re-read from
    // Chargebee by id and only that copy is used. The key is write-only (encrypted, never returned).
    let nextChargebeeApiKey = prevSecrets.chargebeeApiKey;
    if (body.provider === "chargebee") {
      const cfgKey = typeof mergedConfig.chargebeeApiKey === "string" ? mergedConfig.chargebeeApiKey : undefined;
      delete mergedConfig.chargebeeApiKey;
      const suppliedKey = typeof body.chargebeeApiKey === "string" ? body.chargebeeApiKey : cfgKey;
      if (suppliedKey !== undefined) {
        const k = suppliedKey.trim();
        if (k && !/^[A-Za-z0-9_-]{8,128}$/.test(k)) {
          return c.json(validationErrorBody([{ field: "chargebeeApiKey", message: "chargebeeApiKey must be a Chargebee API key (letters, digits, _ and -)" }]), 400);
        }
        nextChargebeeApiKey = k || undefined;
      }
      if (mergedConfig.chargebeeSite !== undefined && mergedConfig.chargebeeSite !== null && mergedConfig.chargebeeSite !== "") {
        const host = chargebeeSiteHost(mergedConfig.chargebeeSite);
        if (!host) {
          return c.json(
            validationErrorBody([{ field: "config.chargebeeSite", message: "config.chargebeeSite must be your Chargebee site name, e.g. acme or acme-test (from acme.chargebee.com)" }]),
            400,
          );
        }
        mergedConfig.chargebeeSite = host.slice(0, -".chargebee.com".length);
      } else {
        delete mergedConfig.chargebeeSite;
      }
      if (nextChargebeeApiKey && !mergedConfig.chargebeeSite) {
        return c.json(
          validationErrorBody([{ field: "config.chargebeeSite", message: "Add config.chargebeeSite (e.g. acme for acme.chargebee.com) so events can be checked with the API key" }]),
          400,
        );
      }
      mergedConfig.hasChargebeeApiKey = Boolean(nextChargebeeApiKey);
    } else {
      nextChargebeeApiKey = undefined;
    }
    if (body.provider === "apple_app_store") {
      if (typeof mergedConfig.bundleId !== "string" || !mergedConfig.bundleId.trim()) {
        return c.json(
          {
            error: {
              code: "missing_apple_bundle_id",
              message: "Apple App Store Server Notifications V2 connector requires config.bundleId",
            },
          },
          400,
        );
      }
      mergedConfig.bundleId = mergedConfig.bundleId.trim();
    }
    if (body.stripeCouponId !== undefined) {
      if (body.stripeCouponId.trim()) mergedConfig.stripeCouponId = body.stripeCouponId.trim();
      else delete mergedConfig.stripeCouponId;
    }
    if (body.stripeApiBase !== undefined && body.stripeApiBase.trim()) {
      mergedConfig.stripeApiBase = body.stripeApiBase.trim();
    }
    // Validate `mergedConfig.stripeApiBase` AFTER merging `body.config` so nested `{ config: { stripeApiBase } }` cannot bypass allowlist!
    if (typeof mergedConfig.stripeApiBase === "string" && mergedConfig.stripeApiBase.trim()) {
      try {
        const u = new URL(mergedConfig.stripeApiBase.trim());
        const h = u.hostname.toLowerCase();
        const allowed =
          h === "localhost" ||
          h === "127.0.0.1" ||
          h.endsWith(".local") ||
          h.endsWith(".test") ||
          (u.protocol === "https:" && h === "api.stripe.com");
        if (!allowed) {
          return c.json({ error: { code: "invalid_stripe_api_base", message: "Disallowed Stripe API base URL" } }, 400);
        }
        mergedConfig.stripeApiBase = u.toString().replace(/\/$/, "");
      } catch {
        return c.json({ error: { code: "invalid_stripe_api_base", message: "Malformed Stripe API base URL" } }, 400);
      }
    }

    // Extract sensitive API / private keys into AES-256-GCM `credentials_enc` and strip them from plaintext `config_json`!
    let nextStripeApiKey = prevSecrets.stripeApiKey ?? (typeof prevCfg.stripeApiKey === "string" ? prevCfg.stripeApiKey : undefined);
    if (body.stripeApiKey !== undefined) {
      nextStripeApiKey = body.stripeApiKey.trim() || undefined;
    } else if (typeof mergedConfig.stripeApiKey === "string") {
      nextStripeApiKey = mergedConfig.stripeApiKey.trim() || undefined;
    }
    let nextGoogleSaPem =
      prevSecrets.serviceAccountPrivateKeyPem ??
      (typeof prevCfg.serviceAccountPrivateKeyPem === "string" ? prevCfg.serviceAccountPrivateKeyPem : undefined);
    if (typeof mergedConfig.serviceAccountPrivateKeyPem === "string") {
      nextGoogleSaPem = mergedConfig.serviceAccountPrivateKeyPem.trim() || undefined;
    }
    let nextApplePem =
      prevSecrets.applePrivateKeyPem ??
      (typeof prevCfg.applePrivateKeyPem === "string" ? prevCfg.applePrivateKeyPem : undefined);
    if (typeof mergedConfig.applePrivateKeyPem === "string") {
      nextApplePem = mergedConfig.applePrivateKeyPem.trim() || undefined;
    }
    delete mergedConfig.stripeApiKey;
    delete mergedConfig.serviceAccountPrivateKeyPem;
    delete mergedConfig.applePrivateKeyPem;
    // Non-secret flag so listing connectors never has to decrypt credentials.
    mergedConfig.hasStripeApiKey = Boolean(nextStripeApiKey);

    const id = createId("bcn");
    const token = createId("whk");
    const hasExtraSecrets = Boolean(nextStripeApiKey || nextGoogleSaPem || nextApplePem || nextChargebeeApiKey);
    // Re-posting a connector to add or change one credential must not drop the stored webhook
    // secret: without it every inbound event fails signature verification and tracking stops.
    const effectiveWebhookSecret =
      typeof body.webhookSecret === "string" && body.webhookSecret.trim()
        ? body.webhookSecret
        : (prevSecrets.webhookSecret ?? "");
    if (!effectiveWebhookSecret) {
      return c.json(
        {
          error: {
            code: "webhook_secret_required",
            message: "webhookSecret is required the first time a connector is saved for this provider",
          },
        },
        400,
      );
    }
    // Always encrypted (also the loopback-only `dev_skip_sig` marker): a stored value without a
    // version prefix is never read back as a secret.
    const encSecret = await encryptField(
      hasExtraSecrets
        ? JSON.stringify({
            webhookSecret: effectiveWebhookSecret,
            ...(nextStripeApiKey ? { stripeApiKey: nextStripeApiKey } : {}),
            ...(nextGoogleSaPem ? { serviceAccountPrivateKeyPem: nextGoogleSaPem } : {}),
            ...(nextApplePem ? { applePrivateKeyPem: nextApplePem } : {}),
            ...(nextChargebeeApiKey ? { chargebeeApiKey: nextChargebeeApiKey } : {}),
          })
        : effectiveWebhookSecret,
      signingSecretForConn,
      { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" },
    );
    await db
      .prepare(
        `INSERT INTO billing_connectors (id, org_id, program_id, provider, inbound_webhook_token, credentials_enc, config_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)
         ON CONFLICT(org_id, program_id, provider) DO UPDATE SET
           credentials_enc = excluded.credentials_enc,
           config_json = excluded.config_json,
           status = 'active'`,
      )
      .bind(
        id,
        ctx.orgId,
        body.programId,
        body.provider,
        token,
        encSecret,
        JSON.stringify(mergedConfig),
        Date.now(),
      )
      .run();

    const row = await db
      .prepare("SELECT id, program_id, provider, inbound_webhook_token, status FROM billing_connectors WHERE org_id = ? AND program_id = ? AND provider = ?")
      .bind(ctx.orgId, body.programId, body.provider)
      .first<Record<string, unknown>>();
    return c.json(
      {
        data: {
          ...(row ?? {}),
          ingestUrl: row ? `${new URL(c.req.url).origin}/v1/ingest/${String(row.provider)}/${String(row.inbound_webhook_token)}` : null,
          ...(issuedCustomSecret ? { signingSecret: issuedCustomSecret } : {}),
          // Shown once: paste both into Chargebee's webhook "basic authentication" fields.
          ...(issuedChargebeeAuth ? { basicAuth: issuedChargebeeAuth } : {}),
          stripePromoSyncEnabled: Boolean(nextStripeApiKey && mergedConfig.stripeCouponId),
          stripeCouponId: typeof mergedConfig.stripeCouponId === "string" ? mergedConfig.stripeCouponId : null,
          // Chargebee: whether events are re-read from Chargebee (the key itself is never returned).
          ...(body.provider === "chargebee"
            ? {
                chargebeeSite: typeof mergedConfig.chargebeeSite === "string" ? mergedConfig.chargebeeSite : null,
                hasChargebeeApiKey: Boolean(nextChargebeeApiKey),
              }
            : {}),
        },
      },
      201,
    );
  });

  // "Send test event" for a Custom / other-provider connector: signs a sample sale with the stored
  // secret exactly as the merchant's sender must, posts it through the real ingest route with
  // `dryRun: true`, and returns what that route answered. Nothing is recorded.
  app.post("/v1/connectors/:id/test-event", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const conn = await db
      .prepare("SELECT id, program_id, provider, inbound_webhook_token, credentials_enc FROM billing_connectors WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string; program_id: string; provider: string; inbound_webhook_token: string; credentials_enc: string }>();
    if (!conn || (ctx.restrictedProgramId && conn.program_id !== ctx.restrictedProgramId)) {
      return c.json({ error: { code: "not_found", message: "Connector not found" } }, 404);
    }
    if (conn.provider !== "custom") {
      return c.json(
        { error: { code: "unsupported_provider", message: "Send a test webhook from your payment provider's dashboard for this connector" } },
        400,
      );
    }
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const dec = (await decryptField(conn.credentials_enc, secretRes.secret, { orgId: ctx.orgId, purpose: "billing_connectors.credentials_enc" })) ?? "";
    let whsec = dec;
    try {
      if (dec.trim().startsWith("{")) whsec = (JSON.parse(dec) as { webhookSecret?: string }).webhookSecret ?? "";
    } catch {}
    const [prog, sampleCode] = await Promise.all([
      db.prepare("SELECT currency FROM programs WHERE id = ?").bind(conn.program_id).first<{ currency: string | null }>(),
      db
        .prepare("SELECT code FROM coupons WHERE org_id = ? AND program_id = ? AND status = 'active' AND COALESCE(is_safelink, 0) = 0 ORDER BY created_at ASC LIMIT 1")
        .bind(ctx.orgId, conn.program_id)
        .first<{ code: string }>(),
    ]);
    const nowMs = Date.now();
    const samplePayload = {
      type: "sale",
      id: `evt_test_${nowMs}`,
      orderId: `order_test_${nowMs}`,
      customerId: "cus_test_1",
      amountMinor: 4900,
      currency: prog?.currency || "USD",
      couponCode: sampleCode?.code ?? "MAYA20",
      email: "buyer@example.com",
      occurredAt: new Date(nowMs).toISOString(),
      test: true,
      dryRun: true,
    };
    const rawBody = JSON.stringify(samplePayload);
    const sigHeaders = await signStandardWebhookHeaders(`msg_test_${nowMs}`, rawBody, whsec);
    const ingestUrl = `${new URL(c.req.url).origin}/v1/ingest/custom/${conn.inbound_webhook_token}`;
    const res = await app.fetch(
      new Request(ingestUrl, { method: "POST", headers: { "Content-Type": "application/json", ...sigHeaders }, body: rawBody }),
      c.env,
      c.executionCtx,
    );
    const response = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return c.json({ data: { ok: res.ok && response.valid === true, httpStatus: res.status, response, samplePayload } });
  });

  // Provider-agnostic refund/chargeback by YOUR order id (no OpenFiliate conversion id needed).
  // Same pipeline as provider webhooks: matches the sale by order id, claws back the commission
  // pro rata (or fully), is idempotent on `refundId`, and is staged for 7 days if it arrives first.
  app.post("/v1/refunds", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as {
      programId?: string;
      orderId?: string;
      externalOrderId?: string;
      amountMinor?: number;
      refundAmountMinor?: number;
      currency?: string;
      fullRefund?: boolean;
      isDispute?: boolean;
      refundId?: string;
      idempotencyKey?: string;
      reason?: string;
    };
    const programProblem = await fillBodyProgram(db, ctx, body);
    if (programProblem) return c.json({ error: programProblem.error }, programProblem.status);
    const programId = body.programId ?? "";
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const prog = programId
      ? await db.prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?").bind(programId, ctx.orgId).first<{ id: string }>()
      : null;
    if (!prog) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const orderId = String(body.orderId ?? body.externalOrderId ?? "").trim();
    const amount = body.amountMinor ?? body.refundAmountMinor;
    const errors: Array<{ field: string; message: string }> = [];
    if (!orderId) errors.push({ field: "orderId", message: "orderId of the original sale is required" });
    if (body.fullRefund !== true && !(Number.isInteger(amount) && (amount as number) > 0)) {
      errors.push({ field: "amountMinor", message: "amountMinor must be a positive integer (minor units), or send fullRefund: true" });
    } else if (amount !== undefined && amount !== null) {
      const problem = moneyAmountInputError(amount, "amountMinor", { positive: body.fullRefund !== true });
      if (problem) errors.push({ field: "amountMinor", message: problem });
    }
    const ccy = body.currency?.trim().toUpperCase();
    if (ccy !== undefined && !/^[A-Z]{3}$/.test(ccy)) errors.push({ field: "currency", message: "currency must be a 3-letter ISO 4217 code" });
    const refundKey = (body.refundId ?? body.idempotencyKey ?? readIdempotencyKey(c.req.raw) ?? "").trim();
    if (!refundKey) errors.push({ field: "refundId", message: "refundId (or an Idempotency-Key header) is required so retries never claw back twice" });
    if (errors.length) return c.json(validationErrorBody(errors), 400);
    const res = await service.ingestBillingEvent(db, ctx, prog.id, {
      kind: "refund_or_dispute",
      provider: "custom",
      envMode: ctx.envMode,
      externalEventId: `api_refund:${refundKey}`,
      externalOrderId: orderId,
      refundAmountMinor: body.fullRefund === true && !Number.isInteger(amount) ? 0 : (amount as number),
      ...(ccy ? { refundCurrency: ccy } : {}),
      isNetOfTax: false,
      isDispute: body.isDispute === true,
      fullRefund: body.fullRefund === true,
      reason: body.reason?.slice(0, 200) || (body.isDispute ? "chargeback" : "refund"),
      timestampMs: Date.now(),
    });
    return c.json({ data: res });
  });

  app.post("/v1/ingest/:provider/:token", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const provider = c.req.param("provider") as BillingProvider;
    const token = c.req.param("token");

    const connector = await db
      .prepare("SELECT * FROM billing_connectors WHERE inbound_webhook_token = ? AND provider = ? AND status = 'active'")
      .bind(token, provider)
      .first<{
        id: string;
        org_id: string;
        program_id: string;
        credentials_enc: string;
        config_json: string;
      }>();

    if (!connector) {
      return c.json({ error: { code: "connector_not_found", message: "Invalid webhook token" } }, 404);
    }

    const bodyRead = await readBoundedRequestText(c.req.raw, 1_048_576);
    if (!bodyRead.ok) {
      return c.json({ error: { code: "payload_too_large", message: "Webhook payload exceeds 1MB limit" } }, 413);
    }
    const rawBody = bodyRead.text;
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    // Fail closed: saved credentials that cannot be decrypted are never used as the signing key
    // (the ciphertext would otherwise become the HMAC key).
    const decryptedCreds = await decryptStoredField(
      db,
      { table: "billing_connectors", column: "credentials_enc", id: connector.id, orgId: connector.org_id },
      connector.credentials_enc,
      secretRes.secret,
    ).catch(() => null);
    if (decryptedCreds == null) {
      return c.json(
        {
          error: {
            code: "connector_credentials_unreadable",
            message: "This connector's saved credentials could not be read. Reconnect the billing provider in settings, then resend the event.",
          },
        },
        401,
      );
    }
    let secret = decryptedCreds;
    let decryptedServiceAccountPem: string | undefined;
    let decryptedApplePrivateKeyPem: string | undefined;
    let ingestStripeApiKey: string | undefined;
    let ingestChargebeeApiKey: string | undefined;
    if (decryptedCreds && decryptedCreds.trim().startsWith("{")) {
      try {
        const parsedCreds = JSON.parse(decryptedCreds) as {
          webhookSecret?: string;
          serviceAccountPrivateKeyPem?: string;
          applePrivateKeyPem?: string;
          stripeApiKey?: string;
          chargebeeApiKey?: string;
        };
        secret = parsedCreds.webhookSecret ?? "";
        if (parsedCreds.stripeApiKey) ingestStripeApiKey = parsedCreds.stripeApiKey;
        if (parsedCreds.chargebeeApiKey) ingestChargebeeApiKey = parsedCreds.chargebeeApiKey;
        if (parsedCreds.serviceAccountPrivateKeyPem) {
          decryptedServiceAccountPem = parsedCreds.serviceAccountPrivateKeyPem;
        }
        if (parsedCreds.applePrivateKeyPem) {
          decryptedApplePrivateKeyPem = parsedCreds.applePrivateKeyPem;
        }
      } catch {
        // fallback to raw string
      }
    }

    const reqHost = new URL(c.req.url).hostname.toLowerCase();
    const allowLocalDevSkip =
      secret === "dev_skip_sig" &&
      !isEdgeRequest(c.req.raw) &&
      (reqHost === "localhost" || reqHost === "127.0.0.1" || reqHost === "[::1]");
    // A connector that still carries the dev placeholder must never verify real traffic with it.
    if (secret === "dev_skip_sig" && !allowLocalDevSkip) {
      return c.json(
        { error: { code: "invalid_signature", message: "Connector has no webhook signing secret configured" } },
        401,
      );
    }

    // WooCommerce sends an `application/x-www-form-urlencoded` ping (`webhook_id=...`) when saving a webhook in WP Admin
    if (
      provider === "woocommerce" &&
      (c.req.header("content-type") ?? "").toLowerCase().includes("application/x-www-form-urlencoded") &&
      /^(?:wc_)?webhook_id=\d+/i.test(rawBody.trim())
    ) {
      return c.json({ received: true, ping: true });
    }

    const cfg = JSON.parse(connector.config_json || "{}") as {
      defaultStoreFeeBps?: number;
      bundleId?: string;
      appleIssuerId?: string;
      appleKeyId?: string;
      applePrivateKeyPem?: string;
      packageName?: string;
      serviceAccountEmail?: string;
      serviceAccountPrivateKeyPem?: string;
      /** Which environment this connector's webhook secret belongs to (sandbox vs production). */
      envMode?: "live" | "test";
      /** Chargebee site name (`acme` for acme.chargebee.com), used with the read-only API key. */
      chargebeeSite?: string;
    };
    if (decryptedServiceAccountPem) {
      cfg.serviceAccountPrivateKeyPem = decryptedServiceAccountPem;
    }
    if (decryptedApplePrivateKeyPem) {
      cfg.applePrivateKeyPem = decryptedApplePrivateKeyPem;
    }

    // Cryptographic Signature Verification on raw bytes BEFORE JSON.parse or R2 archival (prevents unauthenticated CPU/storage DoS!)
    if (provider === "stripe" && !allowLocalDevSkip) {
      const ok = await verifyStripeWebhookSignature(rawBody, c.req.header("Stripe-Signature") ?? null, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "Stripe signature verification failed" } }, 401);
    } else if (provider === "revenuecat" && !allowLocalDevSkip) {
      const ok = verifyRevenueCatAuthHeader(c.req.header("Authorization") ?? null, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "RevenueCat auth failed" } }, 401);
    } else if (provider === "shopify" && !allowLocalDevSkip) {
      const ok = await verifyShopifyHmac(rawBody, c.req.header("X-Shopify-Hmac-Sha256") ?? null, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "Shopify HMAC verification failed" } }, 401);
    } else if (provider === "woocommerce" && !allowLocalDevSkip) {
      const ok = await verifyWooCommerceHmac(rawBody, c.req.header("X-WC-Webhook-Signature") ?? null, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "WooCommerce HMAC verification failed" } }, 401);
    } else if (provider === "lemonsqueezy" && !allowLocalDevSkip) {
      const ok = await verifyLemonSqueezyHmac(rawBody, c.req.header("X-Signature") ?? null, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "LemonSqueezy signature verification failed" } }, 401);
    } else if (provider === "paddle" && !allowLocalDevSkip) {
      const ok = await verifyPaddleWebhookSignature(rawBody, c.req.header("Paddle-Signature") ?? null, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "Paddle signature verification failed" } }, 401);
    } else if (provider === "polar" && !allowLocalDevSkip) {
      const ok = await verifyPolarWebhookSignature(rawBody, c.req.raw.headers, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "Polar webhook signature verification failed" } }, 401);
    } else if (provider === "chargebee" && !allowLocalDevSkip) {
      // Chargebee sends the webhook's basic-auth username and password on every delivery.
      const ok = verifyChargebeeBasicAuth(c.req.header("Authorization") ?? null, secret);
      if (!ok) {
        return c.json(
          { error: { code: "invalid_signature", message: "Chargebee basic authentication failed: check the webhook's username and password in Chargebee" } },
          401,
        );
      }
    } else if (provider === "custom") {
      // Standard Webhooks (standardwebhooks.com): HMAC-SHA256 over `${webhook-id}.${webhook-timestamp}.${body}`
      // keyed with the base64-decoded `whsec_` secret, `v1,<base64>` signatures (space-separated for
      // rotation), timestamp within 5 minutes. The dev placeholder is never accepted here.
      const h = c.req.raw.headers;
      if (!h.get("webhook-id") || !h.get("webhook-timestamp") || !h.get("webhook-signature")) {
        return c.json(
          { error: { code: "missing_signature", message: "webhook-id, webhook-timestamp and webhook-signature headers are required" } },
          401,
        );
      }
      const ok = secret.startsWith("whsec_") && (await verifyPolarWebhookSignature(rawBody, h, secret));
      if (!ok) {
        return c.json(
          { error: { code: "invalid_signature", message: "Signature does not match, or webhook-timestamp is more than 5 minutes off" } },
          401,
        );
      }
    } else if (provider === "adapty" && !allowLocalDevSkip) {
      const ok = await verifyAdaptyWebhookAuth(rawBody, c.req.raw.headers, secret);
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "Adapty authorization verification failed" } }, 401);
    } else if (provider === "google_play" && !allowLocalDevSkip) {
      if (!secret || secret === "dev_skip_sig") {
        return c.json({ error: { code: "invalid_signature", message: "Google Play webhook secret required" } }, 401);
      }
      const ok = await verifyMobileStoreWebhookAuth({
        rawBody,
        headers: c.req.raw.headers,
        configuredSecret: secret,
        expectedAudience: c.req.url,
      });
      if (!ok) return c.json({ error: { code: "invalid_signature", message: "google_play webhook authorization failed" } }, 401);
    } else if (
      !allowLocalDevSkip &&
      provider !== "stripe" &&
      provider !== "revenuecat" &&
      provider !== "shopify" &&
      provider !== "woocommerce" &&
      provider !== "lemonsqueezy" &&
      provider !== "paddle" &&
      provider !== "polar" &&
      provider !== "chargebee" &&
      provider !== "adapty" &&
      provider !== "apple_app_store" &&
      provider !== "google_play"
    ) {
      return c.json({ error: { code: "unsupported_provider", message: `Unsupported billing provider: ${String(provider)}` } }, 400);
    }

    let json: Record<string, unknown>;
    try {
      json = parseJsonBodyAsObject(rawBody);
    } catch {
      return c.json({ error: { code: "invalid_json", message: "Webhook payload must be valid JSON" } }, 400);
    }

    // Chargebee with a read-only API key: the delivered body is only a pointer. The event is read
    // back from Chargebee by id and only Chargebee's copy is used; if that fails, the delivery is
    // answered with a retryable error (Chargebee resends it) instead of trusting the body.
    if (provider === "chargebee" && ingestChargebeeApiKey) {
      const eventId = typeof json.id === "string" ? json.id.trim() : "";
      const looked = eventId
        ? await fetchChargebeeEvent({ site: cfg.chargebeeSite ?? "", apiKey: ingestChargebeeApiKey, eventId })
        : ({ ok: false, status: null, reason: "missing_event_id" } as const);
      if (!looked.ok) {
        console.error("chargebee_event_lookup_failed", { requestId: logRequestId(c.req.raw), reason: looked.reason });
        return c.json(
          {
            error: {
              code: "chargebee_event_lookup_failed",
              message:
                "We couldn't read this event back from Chargebee, so it was not recorded. Chargebee will send it again; if this keeps happening, check the connector's site name and read-only API key.",
            },
          },
          502,
        );
      }
      json = looked.event;
    }

    if (provider === "apple_app_store" && !allowLocalDevSkip) {
      if (typeof json.signedPayload === "string") {
        try {
          const jwsCheck = await verifyAppleSignedPayloadJws(json.signedPayload, cfg.bundleId ?? null, {
            requireBundleId: true,
          });
          if (!jwsCheck.valid) {
            return c.json(
              { error: { code: "invalid_signature", message: `Apple JWS verification failed: ${jwsCheck.reason}` } },
              401,
            );
          }
        } catch (err) {
          return c.json(
            {
              error: {
                code: "invalid_signature",
                message: err instanceof Error ? err.message : "Apple JWS verification failed",
              },
            },
            401,
          );
        }
      } else if (secret && secret !== "dev_skip_sig" && (cfg as { allowUnsignedRelay?: boolean }).allowUnsignedRelay === true) {
        // Apple itself only ever sends a signed JWS. An unsigned body can only come from a relay the
        // merchant operates, so it is accepted solely when explicitly enabled for this connector.
        if (!cfg.bundleId || !cfg.bundleId.trim()) {
          return c.json(
            { error: { code: "invalid_signature", message: "Apple bundleId configuration is required" } },
            401,
          );
        }
        const ok = await verifyMobileStoreWebhookAuth({ rawBody, headers: c.req.raw.headers, configuredSecret: secret });
        if (!ok) return c.json({ error: { code: "invalid_signature", message: "Apple webhook authorization failed" } }, 401);
      } else {
        return c.json({ error: { code: "invalid_signature", message: "Apple signedPayload JWS or configured webhook secret required" } }, 401);
      }
    }

    // Archive verified webhook payload into R2 Vault if bound!
    if (bindings.ASSETS_R2) {
      await bindings.ASSETS_R2.put(
        `webhooks/raw/${connector.org_id}/${provider}_${Date.now()}_${createId("evt")}.json`,
        rawBody,
      );
    }

    let normalized;
    if (provider === "stripe") {
      normalized = parseStripeWebhook(json);
      // Expand bare discount ids and link invoice sales with the charges that refund or dispute them
      // (Stripe API 2025-03-31.basil+ payloads share no id between the two). Needs a Stripe API key.
      normalized = await enrichStripeEventForIngest(json, normalized, { apiKey: ingestStripeApiKey });
    } else if (provider === "revenuecat") {
      normalized = parseRevenueCatWebhook(json);
    } else if (provider === "adapty") {
      normalized = parseAdaptyWebhook(json);
    } else if (provider === "apple_app_store") {
      normalized = parseAppleAppStoreV2Webhook(json, cfg.defaultStoreFeeBps ?? 1500);
    } else if (provider === "google_play") {
      let enrichedPurchase = allowLocalDevSkip
        ? (json._enrichedPurchase as GooglePlayPurchaseDetails | undefined)
        : undefined;
      if (!enrichedPurchase && cfg.packageName && cfg.serviceAccountEmail && cfg.serviceAccountPrivateKeyPem) {
        const msgObj = (json.message as Record<string, unknown> | undefined) ?? {};
        let decodedNotif: Record<string, unknown> = json;
        if (typeof msgObj.data === "string") {
          try {
            decodedNotif = JSON.parse(atob(msgObj.data)) as Record<string, unknown>;
          } catch {
            // fallback
          }
        }
        const subNotif = (decodedNotif.subscriptionNotification as Record<string, unknown> | undefined) ?? {};
        const otpNotif = (decodedNotif.oneTimeProductNotification as Record<string, unknown> | undefined) ?? {};
        const voidedNotif = (decodedNotif.voidedPurchaseNotification as Record<string, unknown> | undefined) ?? {};
        const pTok =
          (typeof subNotif.purchaseToken === "string" && subNotif.purchaseToken) ||
          (typeof voidedNotif.purchaseToken === "string" && voidedNotif.purchaseToken) ||
          "";
        const otpTok = typeof otpNotif.purchaseToken === "string" ? otpNotif.purchaseToken : "";
        const otpSku = typeof otpNotif.sku === "string" ? otpNotif.sku : "";
        if (pTok) {
          try {
            enrichedPurchase = await fetchGooglePlaySubscriptionV2({
              packageName: cfg.packageName,
              purchaseToken: pTok,
              serviceAccountEmail: cfg.serviceAccountEmail,
              serviceAccountPrivateKeyPem: cfg.serviceAccountPrivateKeyPem,
              throwOnTransientError: true,
            });
          } catch (enrichErr) {
            console.error("google_play_enrichment_failed", { requestId: logRequestId(c.req.raw), error: enrichErr instanceof Error ? enrichErr.message : String(enrichErr) });
            return c.json(
              {
                error: {
                  code: "google_play_enrichment_failed",
                  message: "We couldn't look up this purchase with Google Play right now. Google Play will send the notification again; check the service account settings if this keeps happening.",
                },
              },
              502,
            );
          }
        } else if (otpTok && otpSku) {
          try {
            enrichedPurchase = await fetchGooglePlayProductPurchase({
              packageName: cfg.packageName,
              productId: otpSku,
              purchaseToken: otpTok,
              serviceAccountEmail: cfg.serviceAccountEmail,
              serviceAccountPrivateKeyPem: cfg.serviceAccountPrivateKeyPem,
              throwOnTransientError: true,
            });
          } catch (enrichErr) {
            console.error("google_play_enrichment_failed", { requestId: logRequestId(c.req.raw), error: enrichErr instanceof Error ? enrichErr.message : String(enrichErr) });
            return c.json(
              {
                error: {
                  code: "google_play_enrichment_failed",
                  message: "We couldn't look up this purchase with Google Play right now. Google Play will send the notification again; check the service account settings if this keeps happening.",
                },
              },
              502,
            );
          }
        }
      }
      normalized = parseGooglePlayRtdnWebhook(json, enrichedPurchase);
    } else if (provider === "shopify") {
      normalized = parseShopifyWebhook(c.req.header("X-Shopify-Topic") ?? "orders/paid", json);
    } else if (provider === "woocommerce") {
      normalized = parseWooCommerceWebhook(
        c.req.header("X-WC-Webhook-Topic") ?? "order.completed",
        json,
        c.req.header("X-WC-Webhook-Delivery-ID") ?? null,
      );
    } else if (provider === "lemonsqueezy") {
      normalized = parseLemonSqueezyWebhook(json);
    } else if (provider === "paddle") {
      normalized = parsePaddleWebhook(json);
    } else if (provider === "polar") {
      normalized = parsePolarWebhook(json);
    } else if (provider === "chargebee") {
      normalized = parseChargebeeWebhook(json);
    } else if (provider === "custom") {
      const parsedCustom = parseCustomWebhook(json, { webhookId: c.req.header("webhook-id") ?? "" });
      if (!parsedCustom.ok) {
        return c.json(validationErrorBody([{ field: parsedCustom.field, message: parsedCustom.message }]), 422);
      }
      if (parsedCustom.dryRun) {
        // Test events (console "Send test event", or `"dryRun": true`): verified and validated, never recorded.
        const ev = parsedCustom.event as Record<string, unknown>;
        return c.json({
          received: true,
          provider,
          dryRun: true,
          valid: true,
          kind: ev.kind,
          envMode: ev.envMode,
          orderId: ev.externalOrderId ?? null,
          amountMinor: ev.grossAmountMinor ?? ev.refundAmountMinor ?? null,
          currency: ev.currency ?? ev.refundCurrency ?? null,
          clickId: ev.clickId ?? null,
          couponCode: ev.couponCode ?? null,
        });
      }
      normalized = parsedCustom.event;
    } else {
      return c.json({ error: { code: "unsupported_provider", message: `Unsupported billing provider: ${String(provider)}` } }, 400);
    }

    // Environment comes from the connector, not the payload. Paddle Billing, Polar and Chargebee webhooks carry
    // no sandbox marker, so a sandbox connector's test purchases were booked into the LIVE ledger and
    // paid out. A connector set up for sandbox (envMode "test") always produces test events; a
    // production connector never accepts an event that itself claims to be a test.
    if (cfg.envMode === "test" || cfg.envMode === "live") {
      const evtEnv = (normalized as { envMode?: string }).envMode;
      if (cfg.envMode === "live" && evtEnv === "test") {
        await recordBillingEvent(db, provider, connector, normalized, { attributed: false, reason: "test_event_on_live_connector" });
        return c.json({ received: true, ignored: "test_event_on_live_connector" });
      }
      if ("envMode" in normalized) (normalized as { envMode?: "live" | "test" }).envMode = cfg.envMode;
    }

    let result: Record<string, unknown>;
    try {
      result = await service.ingestBillingEvent(
        db,
        await tenantContextForOrg(ports, c.req.raw, ctx, connector.org_id),
        connector.program_id,
        normalized,
      );
    } catch (err) {
      await recordBillingEvent(db, provider, connector, normalized, null, err);
      throw err;
    }
    await recordBillingEvent(db, provider, connector, normalized, result);
    const consumptionPayload =
      (result as { consumptionResponse?: Record<string, unknown>; consumptionResponsePayload?: Record<string, unknown> })
        .consumptionResponse ??
      (result as { consumptionResponsePayload?: Record<string, unknown> }).consumptionResponsePayload;
    if (
      normalized.kind === "consumption_request" &&
      cfg.appleIssuerId &&
      cfg.appleKeyId &&
      cfg.bundleId &&
      cfg.applePrivateKeyPem &&
      consumptionPayload
    ) {
      await sendAppleConsumptionInformation({
        transactionId: normalized.externalOrderId,
        environment: normalized.envMode,
        issuerId: cfg.appleIssuerId,
        keyId: cfg.appleKeyId,
        bundleId: cfg.bundleId,
        privateKeyPem: cfg.applePrivateKeyPem,
        consumptionPayload,
      }).catch(() => null);
    }
    await db
      .prepare("UPDATE billing_connectors SET last_event_at = ? WHERE id = ?")
      .bind(Date.now(), connector.id)
      .run();

    // The response goes back to the billing provider and lands in its delivery logs; it gets a
    // minimal outcome only, never conversion/partner records (ids, amounts, emails).
    const outcome = (result ?? {}) as { attributed?: boolean; duplicate?: boolean; kind?: string; reason?: string };
    return c.json({
      received: true,
      provider,
      attributed: Boolean(outcome.attributed),
      duplicate: Boolean(outcome.duplicate),
      ...(typeof outcome.kind === "string" ? { kind: outcome.kind } : {}),
      ...(typeof outcome.reason === "string" ? { reason: outcome.reason } : {}),
    });
  });

  // =========================================================================
  // 5. COMPETITOR MIGRATION, CREATIVES, WEBHOOKS, ANALYTICS & OSS EXPORT
  // =========================================================================

  app.post("/v1/imports/competitor", async (c) => {
    const { ctx, db, service, ports } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      sourcePlatform: "tapfiliate" | "rewardful" | "firstpromoter" | "tolt" | "dub" | "lemonsqueezy" | "polar" | "stripe" | "partnerstack" | "csv";
      affiliates: Array<{
        referralHandle: string;
        externalLegacyId?: string | null;
        email: string;
        displayName: string;
        parentReferralHandle?: string | null;
        couponCode?: string | null;
        stripePromotionCodeId?: string | null;
      }>;
      customers?: Array<{
        externalId: string;
        stripeCustomerId?: string | null;
        appleOriginalTransactionId?: string | null;
        appleAppAccountToken?: string | null;
        googleObfuscatedAccountId?: string | null;
        affiliateReferralHandle: string;
        paidInvoiceCountOffset?: number;
        subscriptionStatus?: "trialing" | "active" | "canceled";
      }>;
      /** Preview only: report what would be created, skipped or flagged. Nothing is written. */
      dryRun?: boolean;
    };
    fillProgramFromKey(ctx, body);
    if (!body || typeof body.programId !== "string" || !body.programId) {
      return c.json(validationErrorBody([{ field: "programId", message: "Choose the program to import partners into." }]), 400);
    }
    if (!Array.isArray(body.affiliates) || body.affiliates.length === 0) {
      return c.json(validationErrorBody([{ field: "affiliates", message: "Add at least one partner (name, email)." }]), 400);
    }
    if (body.affiliates.length > 5000 || (body.customers?.length ?? 0) > 20000) {
      return c.json(
        validationErrorBody([{ field: "affiliates", message: "Import at most 5,000 partners and 20,000 customers per request; split larger files." }]),
        400,
      );
    }
    if (body.customers !== undefined && !Array.isArray(body.customers)) {
      return c.json(validationErrorBody([{ field: "customers", message: "customers must be a list" }]), 400);
    }
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }

    const [program, defaultGroup] = await Promise.all([
      db
        .prepare("SELECT primary_landing_url FROM programs WHERE id = ? AND org_id = ?")
        .bind(body.programId, ctx.orgId)
        .first<{ primary_landing_url: string }>(),
      db
        .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
        .bind(ctx.orgId, body.programId)
        .first<{ id: string }>(),
    ]);
    if (!program) {
      return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);
    }

    const normalizedSourcePlatform: "tapfiliate" | "rewardful" | "firstpromoter" | "tolt" | "dub" | "csv" =
      body.sourcePlatform === "tapfiliate" ||
      body.sourcePlatform === "rewardful" ||
      body.sourcePlatform === "firstpromoter" ||
      body.sourcePlatform === "tolt" ||
      body.sourcePlatform === "dub"
        ? body.sourcePlatform
        : "csv";
    const plan = buildCompetitorMigrationPlan(normalizedSourcePlatform, {
      affiliates: body.affiliates,
      customers: body.customers?.map((c) => ({ ...c, paidInvoiceCountOffset: c.paidInvoiceCountOffset ?? 0 })),
    });
    const now = Date.now();
    const skippedRows = Math.max(0, body.affiliates.length - plan.affiliates.length);

    if (body.dryRun === true) {
      // Same checks as the real run, against what is already in this program: re-running an import
      // never duplicates partners, so existing ones are reported as "already here".
      const existingRows = (
        await db
          .prepare(
            "SELECT referral_handle, normalized_email FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ?",
          )
          .bind(ctx.orgId, body.programId, ctx.envMode)
          .all<{ referral_handle: string | null; normalized_email: string | null }>()
      ).results;
      const existingHandles = new Set(existingRows.map((r) => (r.referral_handle ?? "").toLowerCase()).filter(Boolean));
      const existingEmails = new Set(existingRows.map((r) => (r.normalized_email ?? "").toLowerCase()).filter(Boolean));
      const codes = plan.affiliates.map((a) => a.couponCode).filter((x): x is string => Boolean(x));
      const takenCodes = new Set<string>();
      for (let i = 0; i < codes.length; i += 80) {
        const chunk = codes.slice(i, i + 80);
        const rows = (
          await db
            .prepare(`SELECT code FROM coupons WHERE +org_id = ? AND UPPER(code) IN (${chunk.map(() => "UPPER(?)").join(",")})`)
            .bind(ctx.orgId, ...chunk)
            .all<{ code: string }>()
        ).results;
        for (const r of rows) takenCodes.add(r.code.toUpperCase());
      }
      const preview = plan.affiliates.map((a) => {
        const alreadyHere = existingHandles.has(a.referralHandle) || existingEmails.has(a.normalizedEmail.toLowerCase());
        const couponTaken = Boolean(a.couponCode && takenCodes.has(a.couponCode.toUpperCase()));
        return {
          referralHandle: a.referralHandle,
          email: a.email,
          displayName: a.displayName,
          couponCode: a.couponCode ?? null,
          action: alreadyHere ? ("already_imported" as const) : ("create" as const),
          couponConflict: couponTaken && !alreadyHere,
        };
      });
      return c.json({
        dryRun: true,
        sourcePlatform: body.sourcePlatform,
        totalRows: body.affiliates.length,
        willCreate: preview.filter((p) => p.action === "create").length,
        alreadyImported: preview.filter((p) => p.action === "already_imported").length,
        skippedRows,
        couponConflicts: preview.filter((p) => p.couponConflict).length,
        customers: plan.customers.length,
        warnings: plan.warnings,
        rows: preview.slice(0, 200),
      });
    }

    const handleToAffId = new Map<string, string>();
    let importedAffs = 0;
    let alreadyImported = 0;
    let importedCoupons = 0;
    let importedCustomers = 0;

    for (const a of plan.affiliates) {
      const affId = createId("aff", now);
      const insAff = await db
        .prepare(
          `INSERT OR IGNORE INTO affiliates (
             id, org_id, program_id, env_mode, group_id, referral_handle, external_legacy_id,
             email, normalized_email, display_name, status, created_at, approved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .bind(
          affId,
          ctx.orgId,
          body.programId,
          ctx.envMode,
          defaultGroup?.id ?? null,
          a.referralHandle,
          a.externalLegacyId ?? null,
          a.email,
          a.normalizedEmail,
          a.displayName,
          now,
          now,
        )
        .run();

      const row = await db
        .prepare(
          "SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND referral_handle = ?",
        )
        .bind(ctx.orgId, body.programId, ctx.envMode, a.referralHandle)
        .first<{ id: string }>();
      if (row) {
        handleToAffId.set(a.referralHandle, row.id);
        if ((insAff.meta?.changes ?? 1) > 0) importedAffs++;
        else alreadyImported++;
        // Re-running an import must not add a second default link; a retired handle slug gets a suffix.
        const hasLink = await db
          .prepare("SELECT 1 AS t FROM referral_links WHERE org_id = ? AND program_id = ? AND affiliate_id = ? LIMIT 1")
          .bind(ctx.orgId, body.programId, row.id)
          .first();
        if (!hasLink) {
          await insertDefaultReferralLink(db, {
            orgId: ctx.orgId,
            programId: body.programId,
            affiliateId: row.id,
            slugBase: a.referralHandle,
            destinationUrl: program.primary_landing_url,
            now,
          });
        }
        if (a.couponCode) {
          try {
            await service.createAndSyncCoupon(db, ctx, {
              programId: body.programId,
              affiliateId: row.id,
              code: a.couponCode,
              stripePromotionCodeId: a.stripePromotionCodeId ?? null,
            });
            importedCoupons++;
          } catch {
            plan.warnings.push(`Skipped duplicate coupon code ${a.couponCode} for @${a.referralHandle}`);
          }
        }
      }
    }

    // Wire 2-tier MLM parentReferralHandle relationships after all partners exist (preloading existing DB hierarchy!)
    const mlmImportGate = await ports.quota.check(ctx, "enable_mlm");
    const parentLookup = new Map<string, string | null>();
    if (mlmImportGate.allowed) {
      const existingProgramAffs = (
        await db
          .prepare(
            "SELECT id, referral_handle, parent_affiliate_id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ?",
          )
          .bind(ctx.orgId, body.programId, ctx.envMode)
          .all<{ id: string; referral_handle: string; parent_affiliate_id: string | null }>()
      ).results;
      for (const ea of existingProgramAffs) {
        parentLookup.set(ea.id, ea.parent_affiliate_id);
        if (!handleToAffId.has(ea.referral_handle.toLowerCase())) {
          handleToAffId.set(ea.referral_handle.toLowerCase(), ea.id);
        }
      }
      for (const a of plan.affiliates) {
        if (!a.parentReferralHandle) continue;
        const childId = handleToAffId.get(a.referralHandle);
        const parentId = handleToAffId.get(a.parentReferralHandle.trim().toLowerCase());
        if (childId && parentId && childId !== parentId) {
          if (!hasMlmCycle(childId, parentId, (x) => parentLookup.get(x) ?? null)) {
            parentLookup.set(childId, parentId);
            await db
              .prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ? AND org_id = ?")
              .bind(parentId, childId, ctx.orgId)
              .run();
          }
        }
      }
    } else if (plan.affiliates.some((a) => Boolean(a.parentReferralHandle))) {
      plan.warnings.push("Skipped 2-tier sub-affiliate parent links because current plan does not include MLM.");
    }

    for (const cus of plan.customers) {
      const affId = handleToAffId.get(cus.affiliateReferralHandle);
      if (!affId) continue;
      const cusId = createId("cus", now);
      const appleUuid =
        (cus as { appleAppAccountToken?: string | null }).appleAppAccountToken ??
        (await deriveAppleAppAccountToken(ctx.orgId, body.programId, cus.externalId));
      const clientAppleUuid = await deriveClientAppleAppAccountToken(cus.externalId);
      const googleObfId =
        (cus as { googleObfuscatedAccountId?: string | null }).googleObfuscatedAccountId ??
        (await deriveGoogleObfuscatedAccountId(cus.externalId));
      const offsetCount = Math.max(0, Math.round(Number(cus.paidInvoiceCountOffset ?? 0)));
      const insCus = await db
        .prepare(
          `INSERT OR IGNORE INTO customers (
             id, org_id, program_id, env_mode, external_id, apple_app_account_token, client_apple_token_uuid, google_obfuscated_account_id,
             apple_original_transaction_id, stripe_customer_id,
             affiliate_id, attribution_method, subscription_status, paid_invoice_count,
             first_paid_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual_api', ?, ?, ?, ?, ?)`,
        )
        .bind(
          cusId,
          ctx.orgId,
          body.programId,
          ctx.envMode,
          cus.externalId,
          appleUuid,
          clientAppleUuid,
          googleObfId,
          (cus as { appleOriginalTransactionId?: string | null }).appleOriginalTransactionId ?? null,
          cus.stripeCustomerId ?? null,
          affId,
          cus.subscriptionStatus ?? "active",
          offsetCount,
          offsetCount > 0 ? now - offsetCount * 30 * 86_400_000 : null,
          now,
          now,
        )
        .run();
      if ((insCus.meta?.changes ?? 1) > 0) importedCustomers++;
    }

    const importId = createId("imp", now);
    const stats = {
      sourcePlatform: body.sourcePlatform,
      importedAffs,
      importedAffiliates: importedAffs,
      alreadyImported,
      skippedRows,
      importedCoupons,
      importedCustomers,
      warnings: plan.warnings,
    };
    try {
      await db
        .prepare(
          "INSERT INTO migration_imports (id, org_id, program_id, source_platform, status, stats_json, created_at, completed_at) VALUES (?, ?, ?, ?, 'completed', ?, ?, ?)",
        )
        .bind(importId, ctx.orgId, body.programId, body.sourcePlatform, JSON.stringify(stats), now, now)
        .run();
    } catch {
      await db
        .prepare(
          "INSERT INTO migration_imports (id, org_id, program_id, source_platform, status, stats_json, created_at, completed_at) VALUES (?, ?, ?, 'csv', 'completed', ?, ?, ?)",
        )
        .bind(importId, ctx.orgId, body.programId, JSON.stringify(stats), now, now)
        .run();
    }

    return c.json({ importId, ...stats }, 201);
  });

  app.get("/v1/creatives", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.query("programId");
    const rows = await db
      .prepare("SELECT * FROM creative_assets WHERE org_id = ? AND (? IS NULL OR program_id = ?) ORDER BY created_at DESC")
      .bind(ctx.orgId, programId ?? null, programId ?? null)
      .all();
    return c.json({ data: rows.results });
  });

  app.post("/v1/creatives", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const body = (await c.req.json()) as {
      programId: string;
      assetType: "banner_image" | "video_broll" | "swipe_copy" | "story_stamp" | "deep_link";
      visibility?: "public" | "group_private";
      allowedGroupIds?: string[];
      title: string;
      contentTemplate?: string;
      dimensions?: string;
    };
    fillProgramFromKey(ctx, body);
    if (ctx.restrictedProgramId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const progOwned = await db
      .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
      .bind(body.programId, ctx.orgId)
      .first<{ id: string }>();
    if (!progOwned) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
    const id = createId("ast");
    await db
      .prepare(
        `INSERT INTO creative_assets (id, org_id, program_id, asset_type, visibility, allowed_group_ids_json, title, content_template, dimensions, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        body.programId,
        body.assetType,
        body.visibility ?? "public",
        JSON.stringify(body.allowedGroupIds ?? []),
        body.title,
        body.contentTemplate ?? null,
        body.dimensions ?? null,
        Date.now(),
      )
      .run();
    return c.json({ data: await db.prepare("SELECT * FROM creative_assets WHERE id = ?").bind(id).first() }, 201);
  });

  app.post("/v1/webhooks", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const body = (await c.req.json()) as {
      programId?: string;
      url: string;
      subscribedEvents: string[];
      signatureFormat?: "openfiliate_v1" | "standard_webhooks";
    };
    const effectiveProgId = ctx.restrictedProgramId ?? body.programId ?? null;
    if (ctx.restrictedProgramId && body.programId && body.programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if (effectiveProgId) {
      const progOwned = await db
        .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?")
        .bind(effectiveProgId, ctx.orgId)
        .first<{ id: string }>();
      if (!progOwned) {
        return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);
      }
    }
    const safeCheck = isSafeOutboundWebhookUrl(body.url, {
      allowLocalhost:
        !isEdgeRequest(c.req.raw) && isLoopbackHostname(new URL(c.req.url).hostname),
    });
    if (!safeCheck.ok) {
      return c.json({ error: { code: "unsafe_webhook_url", message: safeCheck.reason } }, 400);
    }
    const sigFormat = body.signatureFormat === "standard_webhooks" ? "standard_webhooks" : "openfiliate_v1";
    const id = createId("whk");
    const secret = (() => {
      if (sigFormat === "standard_webhooks") {
        const rawBytes = crypto.getRandomValues(new Uint8Array(32));
        let bin = "";
        for (const b of rawBytes) bin += String.fromCharCode(b);
        return `whsec_${btoa(bin)}`;
      }
      return `of_whsec_${createId("key").slice(4)}`;
    })();
    const encSecret = await encryptField(secret, secretRes.secret, { orgId: ctx.orgId, purpose: "webhook_endpoints.signing_secret_enc" });
    await db
      .prepare(
        `INSERT INTO webhook_endpoints (id, org_id, program_id, env_mode, url, signing_secret_enc, signature_format, subscribed_events_json, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
      )
      .bind(
        id,
        ctx.orgId,
        effectiveProgId,
        ctx.envMode,
        body.url,
        encSecret,
        sigFormat,
        JSON.stringify(body.subscribedEvents ?? ["*"]),
        Date.now(),
      )
      .run();
    // Who added the endpoint (a teammate, an API key or a connected app), e.g. for reviewing what an
    // account set up before its email address was confirmed.
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "webhook.created", "webhook_endpoint", id, {
        url: body.url,
        ...(auditByUserId(c.req.raw, ctx) ? { byUserId: auditByUserId(c.req.raw, ctx) } : {}),
      })
      .catch(() => {});
    return c.json(
      { id, url: body.url, signingSecret: secret, signatureFormat: sigFormat, subscribedEvents: body.subscribedEvents ?? ["*"] },
      201,
    );
  });

  // Zero-Downtime Rolling Webhook Secret Rotation (preserves previous secret for 24h dual-signature grace period!)
  app.post("/v1/webhooks/:id/rotate-secret", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const endpointId = c.req.param("id");
    const existing = await db
      .prepare("SELECT id, program_id, env_mode, signature_format, signing_secret_enc FROM webhook_endpoints WHERE id = ? AND org_id = ?")
      .bind(endpointId, ctx.orgId)
      .first<{
        id: string;
        program_id: string | null;
        env_mode: string | null;
        signature_format: string | null;
        signing_secret_enc: string;
      }>();
    if (!existing) return c.json({ error: { code: "not_found", message: "Webhook endpoint not found" } }, 404);
    if (ctx.restrictedProgramId && existing.program_id !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    if ((existing.env_mode || "live") !== ctx.envMode) {
      if (ctx.actorType === "api_key") {
        return c.json({ error: { code: "env_mode_mismatch", message: `API key belongs to '${ctx.envMode}' environment` } }, 403);
      }
      return c.json({ error: { code: "not_found", message: "Webhook endpoint not found in current environment" } }, 404);
    }
    const body = (await c.req.json().catch(() => ({}))) as { gracePeriodHours?: number };
    const graceHours = Math.max(0, Math.min(168, Number(body.gracePeriodHours ?? 24)));
    const now = Date.now();
    const prevExpiresAt = graceHours > 0 ? now + graceHours * 3_600_000 : null;
    const nextPlainSecret = (() => {
      if (existing.signature_format === "standard_webhooks") {
        const rawBytes = crypto.getRandomValues(new Uint8Array(32));
        let bin = "";
        for (const b of rawBytes) bin += String.fromCharCode(b);
        return `whsec_${btoa(bin)}`;
      }
      return `of_whsec_${createId("key", now).slice(4)}`;
    })();
    const nextEncSecret = await encryptField(nextPlainSecret, secretRes.secret, { orgId: ctx.orgId, purpose: "webhook_endpoints.signing_secret_enc" });
    // Stored secrets are bound to their column, so the outgoing secret is re-encrypted for
    // `previous_signing_secret_enc` instead of copied; compare-and-set on the value we read.
    const outgoingPlain = prevExpiresAt
      ? await decryptField(existing.signing_secret_enc, secretRes.secret, { orgId: ctx.orgId, purpose: "webhook_endpoints.signing_secret_enc" })
      : null;
    const prevEncSecret = outgoingPlain
      ? await encryptField(outgoingPlain, secretRes.secret, { orgId: ctx.orgId, purpose: "webhook_endpoints.previous_signing_secret_enc" })
      : null;
    const rotated = await db
      .prepare(
        `UPDATE webhook_endpoints
         SET previous_signing_secret_enc = ?,
             previous_secret_expires_at = ?,
             signing_secret_enc = ?
         WHERE id = ? AND org_id = ? AND signing_secret_enc = ?`,
      )
      .bind(prevEncSecret, prevEncSecret ? prevExpiresAt : null, nextEncSecret, endpointId, ctx.orgId, existing.signing_secret_enc)
      .run();
    if ((rotated.meta?.changes ?? 0) === 0) {
      return c.json({ error: { code: "rotation_conflict", message: "The secret was changed at the same time. Try rotating again." } }, 409);
    }
    // Whoever rotates learns the new secret: a later proof of their email address pauses the endpoint
    // for review like one they created (see `byUserId`).
    await service.writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "webhook.secret_rotated", "webhook_endpoint", endpointId, {
      gracePeriodHours: graceHours,
      ...(auditByUserId(c.req.raw, ctx) ? { byUserId: auditByUserId(c.req.raw, ctx) } : {}),
    });
    return c.json({
      id: endpointId,
      signingSecret: nextPlainSecret,
      previousSecretExpiresAt: prevExpiresAt,
      gracePeriodHours: graceHours,
    });
  });

  app.get("/v1/fraud-flags", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? c.req.query("programId") ?? null;
    const pg = parsePageRequest((k) => c.req.query(k), { defaultLimit: 100, maxLimit: 500 });
    if ("error" in pg) return c.json(validationErrorBody([{ field: pg.field, message: pg.error }]), 400);
    const rows = await db
      .prepare(
        `SELECT * FROM fraud_flags WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)${keysetClause(pg).sql} ORDER BY created_at DESC, id DESC LIMIT ?`,
      )
      .bind(ctx.orgId, ctx.envMode, programId, programId, ...keysetClause(pg).binds, pg.limit + 1)
      .all();
    return c.json(buildPage(rows.results as Array<{ created_at: number; id: string }>, pg.limit));
  });

  app.get("/v1/analytics/overview", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = ctx.restrictedProgramId ?? (c.req.query("programId") || undefined);
    const session = openReadSession(db, c.req.header("X-D1-Bookmark"));

    const rawFrom = c.req.query("fromMs");
    const rawTo = c.req.query("toMs");
    const rawBucket = c.req.query("bucket");
    const hasExplicitRange =
      (rawFrom !== undefined && rawFrom.trim() !== "") || (rawTo !== undefined && rawTo.trim() !== "");
    const nowMs = Date.now();
    const parsedTo =
      rawTo !== undefined && rawTo.trim() !== "" && Number.isFinite(Number(rawTo))
        ? Math.round(Number(rawTo))
        : nowMs;
    const parsedFrom =
      rawFrom !== undefined && rawFrom.trim() !== "" && Number.isFinite(Number(rawFrom))
        ? Math.round(Number(rawFrom))
        : parsedTo - 30 * 86_400_000;
    const fromMs = Math.min(parsedFrom, parsedTo);
    const toMs = Math.max(parsedFrom, parsedTo);
    const spanDays = Math.max(1, (toMs - fromMs) / 86_400_000);
    const bucket: "day" | "week" | "month" =
      rawBucket === "day" || rawBucket === "week" || rawBucket === "month"
        ? rawBucket
        : spanDays <= 95
          ? "day"
          : spanDays <= 370
            ? "week"
            : "month";
    const fromDayUtc = new Date(fromMs).toISOString().slice(0, 10);
    const toDayUtc = new Date(toMs).toISOString().slice(0, 10);

    // From the primary: a program made a moment ago must not be "not found" on a replica that hasn't caught up.
    const programs = await loadReportPrograms(db, ctx.orgId, programId ?? null);
    if (programId && programs.length === 0) return c.json({ error: { code: "program_not_found", message: "Program not found in workspace" } }, 404);

    const clicks = hasExplicitRange
      ? await session.queryable
          .prepare(
            "SELECT COALESCE(SUM(clicks_total), 0) as total_clicks FROM click_daily_rollups WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= ? AND day_utc <= ?",
          )
          .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, fromDayUtc, toDayUtc)
          .first<{ total_clicks: number }>()
      : await session.queryable
          .prepare(
            "SELECT COALESCE(SUM(clicks_total), 0) as total_clicks FROM click_daily_rollups WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)",
          )
          .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
          .first<{ total_clicks: number }>();

    type ChannelRow = { channel: string; currency: string; conversions: number; gross_minor: number; store_fee_minor: number; net_minor: number; refunded_minor: number };
    const convByChannel = hasExplicitRange
      ? await session.queryable
          .prepare(
            `SELECT channel, base_currency as currency, COUNT(*) as conversions,
                    COALESCE(SUM(gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(store_fee_amount_minor), 0) as store_fee_minor,
                    COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as net_minor,
                    COALESCE(SUM(refunded_amount_minor), 0) as refunded_minor
             FROM conversions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
               AND status NOT IN ('rejected', 'voided', 'clawed_back')
               AND created_at >= ? AND created_at <= ?
             GROUP BY channel, base_currency`,
          )
          .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, fromMs, toMs)
          .all<ChannelRow>()
      : await session.queryable
          .prepare(
            `SELECT channel, base_currency as currency, COUNT(*) as conversions,
                    COALESCE(SUM(gross_amount_minor), 0) as gross_minor,
                    COALESCE(SUM(store_fee_amount_minor), 0) as store_fee_minor,
                    COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as net_minor,
                    COALESCE(SUM(refunded_amount_minor), 0) as refunded_minor
             FROM conversions
             WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND status NOT IN ('rejected', 'voided', 'clawed_back')
             GROUP BY channel, base_currency`,
          )
          .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
          .all<ChannelRow>();

    const funnel = await session.queryable
      .prepare(
        `SELECT subscription_status, COUNT(*) as count
         FROM customers
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
         GROUP BY subscription_status`,
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
      .all();

    const balanceRows = (
      await session.queryable
        .prepare(
          `SELECT currency, COALESCE(SUM(pending_minor), 0) as pending_minor,
                  COALESCE(SUM(payable_minor), 0) as payable_minor,
                  COALESCE(SUM(locked_minor), 0) as locked_minor,
                  COALESCE(SUM(lifetime_paid_minor), 0) as lifetime_paid_minor
           FROM affiliate_balances_projection
           WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
           GROUP BY currency`,
        )
        .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
        .all<{ currency: string; pending_minor: number; payable_minor: number; locked_minor: number; lifetime_paid_minor: number }>()
    ).results;

    const openFraudCount = hasExplicitRange
      ? await session.queryable
          .prepare(
            "SELECT COUNT(*) as cnt FROM fraud_flags WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND resolution = 'open' AND created_at >= ? AND created_at <= ?",
          )
          .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, fromMs, toMs)
          .first<{ cnt: number }>()
      : await session.queryable
          .prepare(
            "SELECT COUNT(*) as cnt FROM fraud_flags WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND resolution = 'open'",
          )
          .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
          .first<{ cnt: number }>();

    const activeAff = await session.queryable
      .prepare(
        "SELECT COUNT(*) as cnt FROM affiliates WHERE org_id = ? AND env_mode = ? AND status = 'active' AND (? IS NULL OR program_id = ?)",
      )
      .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null)
      .first<{ cnt: number }>();

    // Time-series aggregations over [fromMs..toMs]
    const before = hasExplicitRange && c.req.query("compare") === "previous_period" ? periodBefore({ fromMs, toMs }) : null;
    const [dailyClicksRes, dailyConvsRes, dailyCommsRes, earlier] = await Promise.all([
      session.queryable
        .prepare(
          `SELECT day_utc, COALESCE(SUM(clicks_total), 0) as clicks
           FROM click_daily_rollups
           WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
             AND day_utc >= ? AND day_utc <= ?
           GROUP BY day_utc`,
        )
        .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, fromDayUtc, toDayUtc)
        .all<{ day_utc: string; clicks: number }>()
        .catch(() => ({ results: [] as Array<{ day_utc: string; clicks: number }> })),
      session.queryable
        .prepare(
          `SELECT strftime('%Y-%m-%d', CAST(created_at / 1000 AS INTEGER), 'unixepoch') as day_utc,
                  base_currency as currency, COUNT(*) as conversions,
                  COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) as revenue_minor
           FROM conversions
           WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
             AND status NOT IN ('rejected', 'voided', 'clawed_back')
             AND created_at >= ? AND created_at <= ?
           GROUP BY day_utc, base_currency`,
        )
        .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, fromMs, toMs)
        .all<{ day_utc: string; currency: string; conversions: number; revenue_minor: number }>()
        .catch(() => ({ results: [] as Array<{ day_utc: string; currency: string; conversions: number; revenue_minor: number }> })),
      session.queryable
        .prepare(
          `SELECT strftime('%Y-%m-%d', CAST(created_at / 1000 AS INTEGER), 'unixepoch') as day_utc,
                  currency, COALESCE(SUM(amount_minor), 0) as commissions_minor
           FROM commissions
           WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
             AND status NOT IN ('flagged_hold', 'voided', 'clawed_back')
             AND created_at >= ? AND created_at <= ?
           GROUP BY day_utc, currency`,
        )
        .bind(ctx.orgId, ctx.envMode, programId ?? null, programId ?? null, fromMs, toMs)
        .all<{ day_utc: string; currency: string; commissions_minor: number }>()
        .catch(() => ({ results: [] as Array<{ day_utc: string; currency: string; commissions_minor: number }> })),
      before ? loadPeriodTotals(session.queryable, { orgId: ctx.orgId, envMode: ctx.envMode }, { programId: programId ?? null, ...before }).catch(() => null) : null,
    ]);

    // One workspace can sell in several currencies (one per program). They are never added together: `totalsByCurrency`
    // has each, and every single money total below covers `currency` alone. Counts (orders, clicks) cover everything.
    type CurrencyTotals = {
      currency: string;
      conversionsTotal: number;
      grossRevenueMinor: number;
      netRevenueMinor: number;
      totalCommissionsMinor: number;
      balances: { pending_minor: number; payable_minor: number; locked_minor: number; lifetime_paid_minor: number };
    };
    const perCurrency = new Map<string, CurrencyTotals>();
    const totalsOf = (cur: string): CurrencyTotals => {
      let row = perCurrency.get(cur);
      if (!row) {
        row = { currency: cur, conversionsTotal: 0, grossRevenueMinor: 0, netRevenueMinor: 0, totalCommissionsMinor: 0, balances: { pending_minor: 0, payable_minor: 0, locked_minor: 0, lifetime_paid_minor: 0 } };
        perCurrency.set(cur, row);
      }
      return row;
    };
    for (const r of convByChannel.results) {
      const row = totalsOf(r.currency);
      row.conversionsTotal += Number(r.conversions ?? 0);
      row.grossRevenueMinor += Number(r.gross_minor ?? 0);
      row.netRevenueMinor += Number(r.net_minor ?? 0);
    }
    for (const { currency: cur, ...b } of balanceRows) {
      // Partners with nothing earned yet have empty balances: those don't make a report "mixed".
      const sum = Number(b.pending_minor) + Number(b.payable_minor) + Number(b.locked_minor) + Number(b.lifetime_paid_minor);
      if (sum === 0 && !perCurrency.has(cur)) continue;
      const row = totalsOf(cur);
      row.balances = b;
      if (!hasExplicitRange) row.totalCommissionsMinor += sum;
    }
    if (hasExplicitRange) for (const r of dailyCommsRes.results) totalsOf(r.currency).totalCommissionsMinor += Number(r.commissions_minor ?? 0);
    const { currency, mixedCurrencies } = reportCurrency(programs, new Map([...perCurrency.values()].map((r) => [r.currency, r.conversionsTotal])));
    const counted = (cur: string) => !mixedCurrencies || cur === currency;
    const totalsByCurrency = [...perCurrency.values()].sort(
      (a, b) => Number(b.currency === currency) - Number(a.currency === currency) || b.conversionsTotal - a.conversionsTotal || a.currency.localeCompare(b.currency),
    );
    const balances = { pending_minor: 0, payable_minor: 0, locked_minor: 0, lifetime_paid_minor: 0 };
    for (const b of balanceRows) {
      if (!counted(b.currency)) continue;
      balances.pending_minor += Number(b.pending_minor);
      balances.payable_minor += Number(b.payable_minor);
      balances.locked_minor += Number(b.locked_minor);
      balances.lifetime_paid_minor += Number(b.lifetime_paid_minor);
    }
    const channels = new Map<string, Omit<ChannelRow, "currency">>();
    for (const { currency: cur, ...r } of convByChannel.results) {
      const row = channels.get(r.channel) ?? { channel: r.channel, conversions: 0, gross_minor: 0, store_fee_minor: 0, net_minor: 0, refunded_minor: 0 };
      row.conversions += Number(r.conversions);
      if (counted(cur)) {
        row.gross_minor += Number(r.gross_minor);
        row.store_fee_minor += Number(r.store_fee_minor);
        row.net_minor += Number(r.net_minor);
        row.refunded_minor += Number(r.refunded_minor);
      }
      channels.set(r.channel, row);
    }

    const alignBucketStartUtc = (tsMs: number, b: "day" | "week" | "month"): number => {
      const d = new Date(tsMs);
      if (b === "month") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      if (b === "week") {
        const dow = (d.getUTCDay() + 6) % 7;
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow);
      }
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    };
    const nextBucketStartUtc = (bsMs: number, b: "day" | "week" | "month"): number => {
      if (b === "month") {
        const d = new Date(bsMs);
        return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      }
      if (b === "week") return bsMs + 7 * 86_400_000;
      return bsMs + 86_400_000;
    };
    const formatBucketLabel = (bsMs: number, b: "day" | "week" | "month"): string => {
      const iso = new Date(bsMs).toISOString();
      return b === "month" ? iso.slice(0, 7) : iso.slice(0, 10);
    };

    const bucketMap = new Map<
      number,
      { bucketStartMs: number; label: string; clicks: number; conversions: number; revenueMinor: number; commissionsMinor: number }
    >();
    const firstBucket = alignBucketStartUtc(fromMs, bucket);
    const lastBucket = alignBucketStartUtc(toMs, bucket);
    let cursor = firstBucket;
    let guardSteps = 0;
    while (cursor <= lastBucket && guardSteps < 400) {
      bucketMap.set(cursor, {
        bucketStartMs: cursor,
        label: formatBucketLabel(cursor, bucket),
        clicks: 0,
        conversions: 0,
        revenueMinor: 0,
        commissionsMinor: 0,
      });
      cursor = nextBucketStartUtc(cursor, bucket);
      guardSteps++;
    }
    const ensureBucket = (dayUtc: string | null | undefined) => {
      if (!dayUtc) return null;
      const ts = Date.parse(`${dayUtc}T00:00:00.000Z`);
      if (!Number.isFinite(ts)) return null;
      const bs = alignBucketStartUtc(ts, bucket);
      let entry = bucketMap.get(bs);
      if (!entry) {
        entry = {
          bucketStartMs: bs,
          label: formatBucketLabel(bs, bucket),
          clicks: 0,
          conversions: 0,
          revenueMinor: 0,
          commissionsMinor: 0,
        };
        bucketMap.set(bs, entry);
      }
      return entry;
    };
    for (const row of dailyClicksRes.results ?? []) {
      const b = ensureBucket(row.day_utc);
      if (b) b.clicks += Number(row.clicks ?? 0);
    }
    for (const row of dailyConvsRes.results ?? []) {
      const b = ensureBucket(row.day_utc);
      if (b) {
        b.conversions += Number(row.conversions ?? 0);
        if (counted(row.currency)) b.revenueMinor += Number(row.revenue_minor ?? 0);
      }
    }
    let rangedCommissionsTotal = 0;
    for (const row of dailyCommsRes.results ?? []) {
      if (!counted(row.currency)) continue;
      const amt = Number(row.commissions_minor ?? 0);
      rangedCommissionsTotal += amt;
      const b = ensureBucket(row.day_utc);
      if (b) b.commissionsMinor += amt;
    }
    const series = Array.from(bucketMap.values()).sort((a, b) => a.bucketStartMs - b.bucketStartMs);

    const chRows = [...channels.values()];
    const conversionsTotal = chRows.reduce((s, r) => s + r.conversions, 0);
    const grossRevenueMinor = chRows.reduce((s, r) => s + r.gross_minor, 0);
    const netRevenueMinor = chRows.reduce((s, r) => s + r.net_minor, 0);
    const allTimeCommissionsMinor = balances.pending_minor + balances.payable_minor + balances.locked_minor + balances.lifetime_paid_minor;
    const totalCommissionsMinor = hasExplicitRange ? rangedCommissionsTotal : allTimeCommissionsMinor;
    const totalClicksVal = clicks?.total_clicks ?? 0;

    const kpis = {
      totalClicks: totalClicksVal,
      clicksTotal: totalClicksVal,
      conversionsTotal,
      grossRevenueMinor,
      netRevenueMinor,
      totalCommissionsMinor,
      activeAffiliates: activeAff?.cnt ?? 0,
      flaggedFraudCount: openFraudCount?.cnt ?? 0,
    };

    const then = before && earlier ? earlier.of(currency) : null;
    const previous = then ? { ...before, conversionsTotal: then.conversions, netRevenueMinor: then.netRevenueMinor, totalCommissionsMinor: then.commissionsMinor } : null;

    const bm = session.getBookmark();
    if (bm) c.header("X-D1-Bookmark", bm);
    const overviewActor = requestActors.get(c.req.raw);
    const canReadBalances = !overviewActor || hasActorPermission(overviewActor, "ledger:read");

    return c.json({
      envMode: ctx.envMode,
      programId: programId ?? null,
      currency,
      mixedCurrencies,
      totalsByCurrency: totalsByCurrency.map((r) => (canReadBalances ? r : { ...r, balances: null })),
      kpis,
      dateRange: { fromMs, toMs, bucket },
      ...(before ? { previous } : {}),
      series,
      totalClicks: totalClicksVal,
      clicksTotal: totalClicksVal,
      conversionsTotal,
      grossRevenueMinor,
      netRevenueMinor,
      totalCommissionsMinor,
      activeAffiliates: activeAff?.cnt ?? 0,
      flaggedFraudCount: openFraudCount?.cnt ?? 0,
      channels: chRows,
      customerFunnel: funnel.results,
      // Balances are ledger data, like the ledger routes.
      balances: canReadBalances ? balances : null,
      openFraudCount: openFraudCount?.cnt ?? 0,
    });
  });

  // Portable Signed OSS Export Bundle (D1 + Authoritative ProgramLedgerDO SQLite State for BOTH live & test!)
  app.get("/v1/export-bundle", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const progIds = (
      await db.prepare("SELECT id FROM programs WHERE org_id = ?").bind(ctx.orgId).all<{ id: string }>()
    ).results;
    const ledgerStates: Record<string, unknown> = {};
    const ledgerStatesTest: Record<string, unknown> = {};
    for (const p of progIds) {
      const liveLedger = service.getLedgerDO(ctx.orgId, p.id, "live");
      await liveLedger.flushOutboxToD1();
      ledgerStates[p.id] = await liveLedger.exportFullState();

      const testLedger = service.getLedgerDO(ctx.orgId, p.id, "test");
      await testLedger.flushOutboxToD1();
      ledgerStatesTest[p.id] = await testLedger.exportFullState();
    }
    const data = await exportOrgDataBundle(db, ctx.orgId);
    const payload = {
      version: "1.2",
      exportedAt: Date.now(),
      sourceOrgId: ctx.orgId,
      data,
      ledgerStates,
      ledgerStatesTest,
    };
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const checksum = await sha256Hex(JSON.stringify(payload));
    const signature = await signWebhookHeader(checksum, secretRes.secret);
    return c.json({ ...payload, checksum, signature });
  });

  // =========================================================================
  // 6. AFFILIATE / CREATOR PORTAL API (/portal/api/*)
  // =========================================================================

  const setPortalSessionCookie = (
    c: { req: { url: string }; header: (k: string, v: string, opts?: { append?: boolean }) => void },
    token: string,
    maxAgeSec: number,
  ) => {
    const isHttps = new URL(c.req.url).protocol === "https:";
    const securePart = isHttps ? "; Secure" : "";
    c.header("Set-Cookie", `of_portal_sess=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${securePart}`, {
      append: true,
    });
  };

  /**
   * Membership states that may not sign in, reported only after the caller proved who they are.
   *
   * Paused memberships may sign in: the session itself stays limited by `authenticatePortalAffiliate`
   * (paused: reads, data export, leave/erase, email preferences, messages; a partner who left the
   * program may also set up payouts, submit a tax form and withdraw — `LEFT_PARTNER_WRITE_ALLOW`).
   * So partners keep access to what they earned and to their own data. The portal shows the brand's
   * note (`affiliate.statusReason`). Team members of a paused account are refused, with that note.
   */
  const portalAccountStateError = (c: Context, aff: AffiliateRow, opts?: { teamMember?: boolean }): Response | null => {
    if (aff.status === "paused" && opts?.teamMember) {
      const note = aff.rejection_reason?.trim();
      return c.json(
        {
          error: {
            code: "account_paused",
            message: note
              ? `This partner account is paused. Note from the brand: ${note}`
              : "This partner account is paused. Please contact the brand team.",
          },
        },
        403,
      );
    }
    if (aff.status === "paused") return null;
    if (aff.status === "rejected") {
      return c.json(
        {
          error: {
            code: "application_rejected",
            message: aff.rejection_reason
              ? `Your partner application was not approved: ${aff.rejection_reason}`
              : "Your partner application was not approved for this program.",
          },
        },
        403,
      );
    }
    if (aff.status === "banned_fraud") {
      return c.json(
        {
          error: {
            code: "account_suspended",
            message: "This partner account is inactive or suspended. Please contact the brand team.",
          },
        },
        403,
      );
    }
    return null;
  };

  /**
   * Issues the partner portal session for every interactive sign-in (password or emailed link), so
   * both produce the identical token, `of_portal_sess` cookie (HttpOnly, SameSite=Lax, Secure on
   * HTTPS) and response shape. A brand-new token is minted each time (session rotation).
   */
  const issuePortalSignInSession = async (
    c: Context,
    db: D1Database,
    aff: AffiliateRow,
    fallbackOrgId: string,
    secret: string,
    extra?: Record<string, unknown>,
  ): Promise<Response> => {
    const ipSubnet = extractIpSubnet(c.req.header("cf-connecting-ip"));
    if (ipSubnet) {
      await db.prepare("UPDATE affiliates SET last_portal_ip_subnet = ? WHERE id = ?").bind(ipSubnet, aff.id).run();
    }
    const effectiveOrg = aff.org_id || fallbackOrgId;
    const nowLogin = Date.now();
    const token = await signPayloadToken(
      { sub: aff.id, orgId: effectiveOrg, programId: aff.program_id, iat: nowLogin, scope: "portal_session", exp: nowLogin + 7 * 86_400_000 },
      secret,
    );
    setPortalSessionCookie(c, token, 7 * 86_400);
    return c.json({
      token,
      affiliate: { id: aff.id, displayName: aff.display_name, referralHandle: aff.referral_handle, status: aff.status },
      // The canonical program ID of the membership signed in to (clients store this, not a slug).
      programId: aff.program_id,
      // The portal asks for the authenticator code next (the session works only after that).
      ...(aff.totp_enabled_at ? { twoFactorRequired: true } : {}),
      ...(extra ?? {}),
    });
  };

  // -------------------------------------------------------------------------
  // Partner two-factor sign-in (authenticator app + single-use recovery codes). Turning it on applies
  // to every membership under the same verified email in the workspace. Enforcement lives in
  // authenticatePortalAffiliate, so it covers every way a session can be created.
  // -------------------------------------------------------------------------
  const TWO_FACTOR_ISSUER = "OpenFiliate";
  const twoFactorScope = (aff: AffiliateRow) => ({
    sql: "org_id = ? AND (id = ? OR (LOWER(email) = LOWER(?) AND ? IS NOT NULL))",
    args: [aff.org_id, aff.id, aff.email, (aff as { email_verified_at?: number | null }).email_verified_at ?? null] as const,
  });
  const issueTwoFactorSession = async (c: Context, claims: PortalAuthClaims, secret: string) => {
    const now = Date.now();
    // Same session, now with two-factor done: keep every original limit and never extend its life.
    const { iat: _iat, exp: originalExp, ...rest } = claims;
    const exp = Math.min(typeof originalExp === "number" ? originalExp : now + 7 * 86_400_000, now + 7 * 86_400_000);
    const token = await signPayloadToken({ ...rest, iat: now, exp, scope: "portal_session", mfa: true }, secret);
    setPortalSessionCookie(c, token, Math.max(60, Math.floor((exp - now) / 1000)));
    return token;
  };
  /** Checks an authenticator code or a recovery code; consumes it (replay-safe) when it matches. */
  const checkSecondFactor = async (
    db: D1Database,
    aff: AffiliateRow,
    secret: string,
    input: { code?: unknown; recoveryCode?: unknown },
  ): Promise<{ ok: true; via: "code" | "recovery" } | { ok: false }> => {
    const scope = twoFactorScope(aff);
    if (typeof input.code === "string" && input.code.trim()) {
      const plain = aff.totp_secret_enc
        ? await decryptStoredField(db, { table: "affiliates", column: "totp_secret_enc", id: aff.id, orgId: aff.org_id }, aff.totp_secret_enc, secret)
        : null;
      if (!plain) return { ok: false };
      const step = await verifyTotp(plain, input.code, Date.now(), aff.totp_last_step ?? null);
      if (step === null) return { ok: false };
      // Compare-and-set on the last used step: the same code can never be used twice.
      const upd = await db
        .prepare(`UPDATE affiliates SET totp_last_step = ? WHERE ${scope.sql} AND (totp_last_step IS NULL OR totp_last_step < ?)`)
        .bind(step, ...scope.args, step)
        .run();
      return (upd.meta?.changes ?? 0) > 0 ? { ok: true, via: "code" } : { ok: false };
    }
    if (typeof input.recoveryCode === "string" && input.recoveryCode.trim()) {
      const hashes = (() => {
        try {
          const v = JSON.parse(aff.totp_recovery_json || "[]") as unknown;
          return Array.isArray(v) ? (v.filter((x) => typeof x === "string") as string[]) : [];
        } catch {
          return [];
        }
      })();
      const want = await sha256Hex(normalizeRecoveryCode(input.recoveryCode));
      const idx = hashes.findIndex((h) => timingSafeEqualString(h, want));
      if (idx < 0) return { ok: false };
      const remaining = hashes.filter((_h, i) => i !== idx);
      const upd = await db
        .prepare(`UPDATE affiliates SET totp_recovery_json = ? WHERE ${scope.sql} AND totp_recovery_json = ?`)
        .bind(JSON.stringify(remaining), ...scope.args, aff.totp_recovery_json ?? "[]")
        .run();
      return (upd.meta?.changes ?? 0) > 0 ? { ok: true, via: "recovery" } : { ok: false };
    }
    return { ok: false };
  };
  const recoveryHashes = async (codes: string[]) => Promise.all(codes.map((code) => sha256Hex(normalizeRecoveryCode(code))));
  const portalTwoFactorAuth = async (c: Context, allowMissingTwoFactor: boolean) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return { error: c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status) };
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true, allowMissingTwoFactor });
    if (!auth.ok) return { error: c.json({ error: { code: auth.code, message: auth.message } }, auth.status) };
    if (auth.claims.impersonatedBy) {
      return { error: c.json({ error: { code: "impersonated_session_forbidden", message: "Only the partner can change two-factor sign-in." } }, 403) };
    }
    // Apps connected with OAuth act within the scopes they were granted; they never manage sign-in security.
    if (Array.isArray(auth.claims.oauthScopes) || auth.claims.jti) {
      return { error: c.json({ error: { code: "insufficient_oauth_scope", message: "Two-factor sign-in can only be managed from the partner portal itself." } }, 403) };
    }
    return { db, secret: secretRes.secret, aff: auth.affiliate, claims: auth.claims };
  };
  const recoveryCount = (aff: AffiliateRow) => {
    try {
      const v = JSON.parse(aff.totp_recovery_json || "[]") as unknown;
      return Array.isArray(v) ? v.length : 0;
    } catch {
      return 0;
    }
  };

  app.get("/portal/api/2fa", async (c) => {
    const a = await portalTwoFactorAuth(c, true);
    if ("error" in a) return a.error;
    return c.json({ enabled: Boolean(a.aff.totp_enabled_at), recoveryCodesLeft: a.aff.totp_enabled_at ? recoveryCount(a.aff) : 0 });
  });

  app.post("/portal/api/2fa/setup", async (c) => {
    const a = await portalTwoFactorAuth(c, false);
    if ("error" in a) return a.error;
    if (a.aff.totp_enabled_at) return c.json({ error: { code: "two_factor_already_enabled", message: "Two-factor sign-in is already on." } }, 409);
    const secret = generateTotpSecret();
    await a.db
      .prepare("UPDATE affiliates SET totp_pending_secret_enc = ? WHERE id = ?")
      .bind(await encryptField(secret, a.secret, { orgId: a.aff.org_id, purpose: "affiliates.totp_pending_secret_enc" }), a.aff.id)
      .run();
    return c.json({ secret, otpauthUri: totpAuthUri(secret, a.aff.email, TWO_FACTOR_ISSUER) });
  });

  app.post("/portal/api/2fa/enable", async (c) => {
    const a = await portalTwoFactorAuth(c, false);
    if ("error" in a) return a.error;
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown };
    if (!(await checkAuthRateLimit(a.db, `portal_2fa:${a.aff.org_id}:${a.aff.email.toLowerCase()}`, 8, 600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many attempts; please wait a few minutes." } }, 429);
    }
    const pending = a.aff.totp_pending_secret_enc
      ? await decryptField(a.aff.totp_pending_secret_enc, a.secret, { orgId: a.aff.org_id, purpose: "affiliates.totp_pending_secret_enc" })
      : null;
    if (!pending) return c.json({ error: { code: "two_factor_setup_missing", message: "Start setup again to get a new code." } }, 400);
    const step = typeof body.code === "string" ? await verifyTotp(pending, body.code, Date.now()) : null;
    if (step === null) return c.json({ error: { code: "invalid_code", message: "That code didn't match. Check the time on your phone and try the newest code." } }, 400);
    const codes = generateRecoveryCodes();
    const scope = twoFactorScope(a.aff);
    await a.db
      .prepare(
        `UPDATE affiliates SET totp_secret_enc = ?, totp_pending_secret_enc = NULL, totp_enabled_at = ?, totp_last_step = ?, totp_recovery_json = ? WHERE ${scope.sql}`,
      )
      .bind(
        await encryptField(pending, a.secret, { orgId: a.aff.org_id, purpose: "affiliates.totp_secret_enc" }),
        Date.now(),
        step,
        JSON.stringify(await recoveryHashes(codes)),
        ...scope.args,
      )
      .run();
    const token = await issueTwoFactorSession(c, a.claims, a.secret);
    return c.json({ enabled: true, recoveryCodes: codes, token });
  });

  app.post("/portal/api/2fa/verify", async (c) => {
    const a = await portalTwoFactorAuth(c, true);
    if ("error" in a) return a.error;
    if (!a.aff.totp_enabled_at) return c.json({ error: { code: "two_factor_not_enabled", message: "Two-factor sign-in is not on." } }, 400);
    if (!(await checkAuthRateLimit(a.db, `portal_2fa:${a.aff.org_id}:${a.aff.email.toLowerCase()}`, 8, 600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many attempts; please wait a few minutes." } }, 429);
    }
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown; recoveryCode?: unknown };
    const check = await checkSecondFactor(a.db, a.aff, a.secret, body);
    if (!check.ok) return c.json({ error: { code: "invalid_code", message: "That code didn't work. Try the newest code, or a recovery code." } }, 400);
    const token = await issueTwoFactorSession(c, a.claims, a.secret);
    return c.json({ ok: true, token, usedRecoveryCode: check.via === "recovery" });
  });

  app.post("/portal/api/2fa/disable", async (c) => {
    const a = await portalTwoFactorAuth(c, false);
    if ("error" in a) return a.error;
    if (!a.aff.totp_enabled_at) return c.json({ ok: true, enabled: false });
    if (!(await checkAuthRateLimit(a.db, `portal_2fa:${a.aff.org_id}:${a.aff.email.toLowerCase()}`, 8, 600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many attempts; please wait a few minutes." } }, 429);
    }
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown; recoveryCode?: unknown };
    const check = await checkSecondFactor(a.db, a.aff, a.secret, body);
    if (!check.ok) return c.json({ error: { code: "invalid_code", message: "Enter a current code (or a recovery code) to turn two-factor sign-in off." } }, 400);
    const scope = twoFactorScope(a.aff);
    await a.db
      .prepare(
        `UPDATE affiliates SET totp_secret_enc = NULL, totp_pending_secret_enc = NULL, totp_enabled_at = NULL, totp_last_step = NULL, totp_recovery_json = NULL WHERE ${scope.sql}`,
      )
      .bind(...scope.args)
      .run();
    return c.json({ ok: true, enabled: false });
  });

  app.post("/portal/api/2fa/recovery-codes", async (c) => {
    const a = await portalTwoFactorAuth(c, false);
    if ("error" in a) return a.error;
    if (!a.aff.totp_enabled_at) return c.json({ error: { code: "two_factor_not_enabled", message: "Two-factor sign-in is not on." } }, 400);
    if (!(await checkAuthRateLimit(a.db, `portal_2fa:${a.aff.org_id}:${a.aff.email.toLowerCase()}`, 8, 600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many attempts; please wait a few minutes." } }, 429);
    }
    const body = (await c.req.json().catch(() => ({}))) as { code?: unknown };
    const check = await checkSecondFactor(a.db, a.aff, a.secret, { code: body.code });
    if (!check.ok) return c.json({ error: { code: "invalid_code", message: "Enter a current code to make new recovery codes." } }, 400);
    const codes = generateRecoveryCodes();
    const scope = twoFactorScope(a.aff);
    await a.db.prepare(`UPDATE affiliates SET totp_recovery_json = ? WHERE ${scope.sql}`).bind(JSON.stringify(await recoveryHashes(codes)), ...scope.args).run();
    return c.json({ recoveryCodes: codes });
  });

  app.post("/portal/api/logout", async (c) => {
    const isHttps = new URL(c.req.url).protocol === "https:";
    const securePart = isHttps ? "; Secure" : "";
    c.header("Set-Cookie", `of_portal_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`, { append: true });
    if (isHttps) {
      c.header("Set-Cookie", `__Host-of_portal_sess=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`, { append: true });
    }
    return c.json({ ok: true });
  });

  /** The account to open among a person's own ones (best first): the active one, unless several are. */
  const partnerAccountToOpen = (rows: AffiliateRow[]): { aff: AffiliateRow | null; several: AffiliateRow[] | null } => {
    const active = rows.filter((r) => r.status === "active");
    return active.length > 1 ? { aff: null, several: active } : { aff: active[0] ?? rows[0] ?? null, several: null };
  };

  /** The signed-in person is a partner of several programs and named none: the page asks which one to open. */
  const partnerProgramRequired = async (c: Context, db: D1Database, rows: AffiliateRow[]) => {
    if (await programsKeptSeparate(rows[0]!.org_id)) {
      return c.json({ error: { code: "program_link_required", message: "Open the portal link of the program you want to sign in to. It's in every email from that program." } }, 400);
    }
    const programs = await db
      .prepare("SELECT id, name FROM programs WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name")
      .bind(JSON.stringify(rows.map((r) => r.program_id)))
      .all<{ id: string; name: string }>();
    return c.json(
      {
        error: {
          code: "program_required",
          message: `You're a partner of several programs with this email: ${programs.results.map((p) => p.name).join(", ")}. Choose the one to open.`,
          programs: programs.results.map((p) => ({ id: p.id, name: p.name })),
        },
      },
      400,
    );
  };

  /**
   * The program a sign-in is for: the domain's own program, else the one the request names (`programId`, or
   * the deprecated `programSlug` inside this workspace). A named program that doesn't exist stays the
   * condition, so it matches nobody instead of falling back to another brand. Null when none is named.
   */
  const portalSignInProgramId = async (
    req: Request,
    db: D1Database,
    body: { programId?: unknown; programSlug?: unknown },
    scope: { orgId: string; hasScopedOrg: boolean },
  ): Promise<string | null> => {
    const named = programRefFromInput(body);
    return (await boundPortalProgram(req)) ?? (await resolvePortalProgramRef(db, named, scope))?.id ?? (named || null);
  };

  app.post("/portal/api/login", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    // Login CSRF: a cross-site form can only send simple content types, so requiring JSON stops a
    // third-party page from silently signing the visitor into an attacker's partner account.
    if (!(c.req.header("content-type") ?? "").toLowerCase().includes("application/json")) {
      return c.json({ error: { code: "unsupported_media_type", message: "Content-Type must be application/json" } }, 415);
    }
    const body = (await c.req.json()) as { email: string; password: string; programId?: string; programSlug?: string };
    const cleanEmail = (body.email ?? "").trim();
    const loginIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `portal_login:${loginIp}:${cleanEmail.toLowerCase()}`, 12, 300_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many login attempts; please try again shortly" } }, 429);
    }
    // Per-account ceiling across ALL networks, so a botnet cannot get 12 guesses per subnet against
    // one partner account, plus a per-network ceiling across accounts against password spraying.
    if (
      !(await checkAuthRateLimit(db, `portal_login_acct:${cleanEmail.toLowerCase()}`, 30, 900_000)) ||
      !(await checkAuthRateLimit(db, `portal_login_net:${loginIp}`, 60, 900_000))
    ) {
      return c.json({ error: { code: "rate_limited", message: "Too many login attempts; please try again shortly" } }, 429);
    }
    const hasScopedOrg =
      Boolean(c.req.header("X-OpenFiliate-Org")) ||
      !isDefaultSharedOrg(ctx.orgId);
    const resolvedProgramId = await portalSignInProgramId(c.req.raw, db, body, { orgId: ctx.orgId, hasScopedOrg });
    let memberships = (
      await db
        .prepare(
          "SELECT * FROM affiliates WHERE org_id = ? AND LOWER(email) = LOWER(?) AND (? IS NULL OR program_id = ?) ORDER BY (CASE WHEN status = 'active' THEN 0 ELSE 1 END), created_at DESC LIMIT 10",
        )
        .bind(ctx.orgId, cleanEmail, resolvedProgramId, resolvedProgramId)
        .all<AffiliateRow>()
    ).results;
    // Allow creators visiting global https://openfiliate.com/portal to log in directly without knowing merchant orgId!
    if (memberships.length === 0 && !hasScopedOrg) {
      memberships = (
        await db
          .prepare(
            "SELECT * FROM affiliates WHERE LOWER(email) = LOWER(?) AND (? IS NULL OR program_id = ?) ORDER BY (CASE WHEN status = 'active' THEN 0 ELSE 1 END), created_at DESC LIMIT 10",
          )
          .bind(cleanEmail, resolvedProgramId, resolvedProgramId)
          .all<AffiliateRow>()
      ).results;
    }
    // Each program has its own account and password, so the password says which account this is.
    const proven: AffiliateRow[] = [];
    for (const row of memberships) {
      if (row.password_hash && (await verifyPassword(body.password, row.password_hash))) proven.push(row);
    }
    const { aff, several } = partnerAccountToOpen(proven);
    if (several) return partnerProgramRequired(c, db, several);
    if (!aff) {
      return c.json({ error: { code: "invalid_credentials", message: "Invalid email or password" } }, 401);
    }
    const stateError = portalAccountStateError(c, aff);
    if (stateError) return stateError;
    return issuePortalSignInSession(c, db, aff, ctx.orgId, secretRes.secret);
  });

  // -------------------------------------------------------------------------
  // Passwordless partner sign-in ("email me a sign-in link").
  //
  // 1. POST /portal/api/auth/magic-link/request always answers the same way ("if an account
  //    exists…"), whether or not the email belongs to a partner; the token + email work runs after
  //    the response when the runtime allows it, so timing does not reveal existence either.
  // 2. The emailed link opens the portal with the token in the URL fragment. That page only shows a
  //    "Sign in" button: GETs (including mail-scanner prefetches) never spend the token.
  // 3. POST /portal/api/auth/magic-link/consume spends the token with one atomic compare-and-set,
  //    voids every other outstanding link for the same email + membership org, and then signs in
  //    exactly like the password route (same token, cookie flags, account-state checks).
  // -------------------------------------------------------------------------
  const PORTAL_MAGIC_PURPOSE = "portal_membership" as const;
  const PORTAL_MAGIC_LINK_SENT = "If an account exists for that email, we sent a sign-in link. It expires in 15 minutes.";
  const PORTAL_MAGIC_LINK_INVALID = "This sign-in link is invalid, expired or already used. Request a new one.";

  /** Path of the portal page the emailed link opens: `/portal`, or Cloud's `/{org}/portal`. */
  const portalMagicLinkPath = (returnTo: string | null): string => {
    const m = returnTo ? /^((?:\/[a-z0-9][a-z0-9-]{0,62})?\/portal)(?:[/?#]|$)/.exec(returnTo) : null;
    return m?.[1] ?? "/portal";
  };

  /**
   * The portal page an emailed sign-in link opens: the page the partner asked on when its address names the
   * workspace, else the program's own portal. The link names the program, and the return path is kept only
   * when the partner stays on the same host.
   */
  const portalMagicLinkTarget = async (
    service: OpenFiliateService,
    input: { origin: string; hasScopedOrg: boolean; returnTo: string | null; orgId: string; programId: string },
  ): Promise<{ page: string; returnTo: string | null }> => {
    const here = withPortalProgram(`${input.origin}${portalMagicLinkPath(input.returnTo)}`, input.programId);
    if (input.hasScopedOrg) return { page: here, returnTo: input.returnTo };
    const own = await service.partnerPortalUrl(input.orgId, { id: input.programId }, { portalOrigin: input.origin });
    return new URL(own).origin === input.origin ? { page: here, returnTo: input.returnTo } : { page: own, returnTo: null };
  };

  const deferPortalWork = async (c: Context, work: () => Promise<void>) => {
    const p = work().catch(() => {});
    try {
      c.executionCtx.waitUntil(p);
    } catch {
      await p;
    }
  };

  // -------------------------------------------------------------------------
  // Partner team members: a partner invites people (assistant, manager, agency) to help run their
  // account. Members sign in with their own emailed link, see the account, and do day-to-day work;
  // payouts, tax, agreements, security and the team stay with the owner (see teamMemberMayAccess).
  // Removing a member ends their sessions at once.
  // -------------------------------------------------------------------------
  const PORTAL_TEAM_PURPOSE = "portal_team_member" as const;
  const TEAM_INVITE_TTL_MS = 7 * 86_400_000;
  const MAX_PARTNER_TEAM_MEMBERS = 10;
  type TeamMemberRow = { id: string; org_id: string; affiliate_id: string; email: string; status: "invited" | "active"; invited_at: number; accepted_at: number | null; last_seen_at: number | null };

  const sendTeamMemberLink = async (
    service: OpenFiliateService,
    db: D1Database,
    input: { origin: string; hasScopedOrg: boolean; member: TeamMemberRow; owner: AffiliateRow; invite: boolean; returnTo: string | null; locale: string },
  ) => {
    const now = Date.now();
    const token = generateMagicLinkToken();
    const target = await portalMagicLinkTarget(service, { ...input, orgId: input.owner.org_id, programId: input.owner.program_id });
    await db
      .prepare(
        "INSERT INTO auth_magic_links (token_hash, purpose, org_id, subject_id, email, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        await hashMagicLinkToken(token, PORTAL_TEAM_PURPOSE),
        PORTAL_TEAM_PURPOSE,
        input.member.org_id,
        input.member.id,
        input.member.email,
        target.returnTo,
        now,
        now + (input.invite ? TEAM_INVITE_TTL_MS : MAGIC_LINK_TTL_MS),
      )
      .run();
    const prog = await db
      .prepare("SELECT p.name, g.i18n_overrides_json FROM programs p LEFT JOIN program_guardrails g ON g.program_id = p.id WHERE p.id = ? LIMIT 1")
      .bind(input.owner.program_id)
      .first<{ name: string; i18n_overrides_json: string | null }>()
      .catch(() => null);
    const programName = prog?.name ?? "Partner Program";
    const brand = {
      brandName: programName,
      portalUrl: target.page,
      locale: normalizeLocale(input.locale),
      i18nOverrides: parseCustomI18nOverridesJson(prog?.i18n_overrides_json),
    };
    const url = buildMagicLinkUrl(target.page, token);
    const mail = input.invite
      ? renderPartnerTeamInviteEmail(brand, { ownerName: input.owner.display_name, programName, acceptUrl: url, expiresInDays: TEAM_INVITE_TTL_MS / 86_400_000 })
      : renderMagicLinkEmail(brand, { signInUrl: url, expiresInMinutes: MAGIC_LINK_TTL_MS / 60_000 });
    await service.dispatchAndLogEmail(db, {
      orgId: input.member.org_id,
      programId: input.owner.program_id,
      template: input.invite ? "partner.team_invite" : "partner.team_magic_link",
      to: input.member.email,
      fromName: partnerSenderName(programName),
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
      redactInLog: [token],
    });
  };

  /** Finishes a team member's emailed link: accepts a pending invitation, then opens a member session. */
  const signInTeamMember = async (
    c: Context,
    db: D1Database,
    service: OpenFiliateService,
    spent: { org_id: string; subject_id: string; email: string; return_to: string | null },
    secret: string,
    ipSubnet: string,
  ): Promise<Response> => {
    const member = await db
      .prepare("SELECT * FROM partner_team_members WHERE id = ? AND org_id = ? AND LOWER(email) = ?")
      .bind(spent.subject_id, spent.org_id, spent.email)
      .first<TeamMemberRow>();
    if (!member) return c.json({ error: { code: "invalid_magic_link", message: PORTAL_MAGIC_LINK_INVALID } }, 401);
    const owner = await db
      .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ? AND gdpr_redacted_at IS NULL")
      .bind(member.affiliate_id, member.org_id)
      .first<AffiliateRow>();
    if (!owner) return c.json({ error: { code: "invalid_magic_link", message: PORTAL_MAGIC_LINK_INVALID } }, 401);
    const stateError = portalAccountStateError(c, owner, { teamMember: true });
    if (stateError) return stateError;
    const now = Date.now();
    // One link used: the member's other outstanding links stop working.
    await db
      .prepare("UPDATE auth_magic_links SET consumed_at = ? WHERE purpose = ? AND subject_id = ? AND consumed_at IS NULL")
      .bind(now, PORTAL_TEAM_PURPOSE, member.id)
      .run();
    if (member.status === "invited") {
      await db.prepare("UPDATE partner_team_members SET status = 'active', accepted_at = ? WHERE id = ? AND status = 'invited'").bind(now, member.id).run();
    }
    await db.prepare("UPDATE partner_team_members SET last_seen_at = ? WHERE id = ?").bind(now, member.id).run().catch(() => {});
    await service
      .writeAuditLog(db, owner.org_id, "affiliate", owner.id, member.status === "invited" ? "partner.team_member_joined" : "partner.team_member_signed_in", "affiliate", owner.id, {
        memberId: member.id,
        ipSubnet,
      })
      .catch(() => {});
    const token = await signPayloadToken(
      { sub: owner.id, orgId: owner.org_id, programId: owner.program_id, iat: now, scope: "portal_session", exp: now + 7 * 86_400_000, teamMemberId: member.id },
      secret,
    );
    setPortalSessionCookie(c, token, 7 * 86_400);
    return c.json({
      token,
      affiliate: { id: owner.id, displayName: owner.display_name, referralHandle: owner.referral_handle, status: owner.status },
      teamMember: { id: member.id, email: member.email },
      returnTo: sanitizeMagicLinkReturnTo(spent.return_to),
    });
  };

  /** The signed-in partner themselves (not a team member, not a brand preview) for team management. */
  const portalTeamOwner = async (c: Context, write: boolean) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return { error: c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status) };
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: !write });
    if (!auth.ok) return { error: c.json({ error: { code: auth.code, message: auth.message } }, auth.status) };
    if (write && auth.claims.impersonatedBy) {
      return { error: c.json({ error: { code: "impersonated_session_forbidden", message: "A team preview can't change the partner's team." } }, 403) };
    }
    return { db, service, owner: auth.affiliate };
  };
  const teamToApi = (m: TeamMemberRow) => ({ id: m.id, email: m.email, status: m.status, invitedAt: m.invited_at, acceptedAt: m.accepted_at, lastSeenAt: m.last_seen_at });

  app.get("/portal/api/team", async (c) => {
    const r = await portalTeamOwner(c, false);
    if ("error" in r) return r.error;
    const rows = (
      await r.db
        .prepare("SELECT * FROM partner_team_members WHERE affiliate_id = ? AND +org_id = ? ORDER BY invited_at ASC")
        .bind(r.owner.id, r.owner.org_id)
        .all<TeamMemberRow>()
    ).results;
    return c.json({ data: rows.map(teamToApi), max: MAX_PARTNER_TEAM_MEMBERS });
  });

  app.post("/portal/api/team", async (c) => {
    const r = await portalTeamOwner(c, true);
    if ("error" in r) return r.error;
    if (r.owner.status !== "active") {
      return c.json({ error: { code: "account_inactive", message: "You can add team members once your partnership is approved." } }, 403);
    }
    const inviteBody = (await c.req.json().catch(() => ({}))) as { email?: unknown; returnTo?: unknown };
    const email = normalizeMagicLinkEmail(inviteBody.email);
    if (!isPlausibleEmail(email)) return c.json({ error: { code: "invalid_email", field: "email", message: "Enter an email address like name@example.com." } }, 400);
    if (email === r.owner.email.toLowerCase()) {
      return c.json({ error: { code: "invalid_email", field: "email", message: "That's your own email address. Invite someone else." } }, 400);
    }
    if (!(await checkAuthRateLimit(r.db, `portal_team_invite:${r.owner.id}`, 20, 86_400_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many invitations today; try again tomorrow." } }, 429);
    }
    // However many accounts invite it, one address gets at most 5 invitations a day.
    if (!(await checkAuthRateLimit(r.db, `portal_team_invite_to:${email}`, 5, 86_400_000))) {
      return c.json({ error: { code: "rate_limited", message: "This address has had several invitations today; try again tomorrow." } }, 429);
    }
    let member = await r.db
      .prepare("SELECT * FROM partner_team_members WHERE affiliate_id = ? AND LOWER(email) = ?")
      .bind(r.owner.id, email)
      .first<TeamMemberRow>();
    if (member?.status === "active") {
      return c.json({ error: { code: "already_member", field: "email", message: "This person is already on your team." } }, 409);
    }
    if (member) {
      const lastSent = await r.db
        .prepare("SELECT MAX(created_at) AS at FROM auth_magic_links WHERE purpose = ? AND subject_id = ?")
        .bind(PORTAL_TEAM_PURPOSE, member.id)
        .first<{ at: number | null }>();
      if (lastSent?.at && lastSent.at > Date.now() - 10 * 60_000) {
        return c.json({ error: { code: "rate_limited", message: "An invitation was just sent. You can resend it in a few minutes." } }, 429);
      }
    }
    if (!member) {
      const count = (await r.db.prepare("SELECT COUNT(*) AS n FROM partner_team_members WHERE affiliate_id = ?").bind(r.owner.id).first<{ n: number }>())?.n ?? 0;
      if (count >= MAX_PARTNER_TEAM_MEMBERS) {
        return c.json({ error: { code: "team_full", message: `A partner account can have up to ${MAX_PARTNER_TEAM_MEMBERS} team members.` } }, 409);
      }
      const now = Date.now();
      member = { id: createId("ptm", now), org_id: r.owner.org_id, affiliate_id: r.owner.id, email, status: "invited", invited_at: now, accepted_at: null, last_seen_at: null };
      await r.db
        .prepare("INSERT INTO partner_team_members (id, org_id, affiliate_id, email, status, invited_at) VALUES (?, ?, ?, ?, 'invited', ?)")
        .bind(member.id, member.org_id, member.affiliate_id, member.email, member.invited_at)
        .run();
    }
    // A new invitation replaces any earlier one still outstanding.
    await r.db
      .prepare("UPDATE auth_magic_links SET consumed_at = ? WHERE purpose = ? AND subject_id = ? AND consumed_at IS NULL")
      .bind(Date.now(), PORTAL_TEAM_PURPOSE, member.id)
      .run();
    await sendTeamMemberLink(r.service, r.db, {
      origin: new URL(c.req.url).origin,
      hasScopedOrg: Boolean(c.req.header("X-OpenFiliate-Org")) || !isDefaultSharedOrg(r.owner.org_id),
      member,
      owner: r.owner,
      invite: true,
      returnTo: sanitizeMagicLinkReturnTo(typeof inviteBody.returnTo === "string" ? inviteBody.returnTo : undefined),
      locale: r.owner.preferred_locale ?? resolveRequestLocale(c.req.raw).locale,
    });
    await r.service.writeAuditLog(r.db, r.owner.org_id, "affiliate", r.owner.id, "partner.team_member_invited", "affiliate", r.owner.id, { memberId: member.id }).catch(() => {});
    return c.json({ data: teamToApi(member) }, 201);
  });

  app.delete("/portal/api/team/:memberId", async (c) => {
    const r = await portalTeamOwner(c, true);
    if ("error" in r) return r.error;
    const memberId = c.req.param("memberId");
    const res = await r.db
      .prepare("DELETE FROM partner_team_members WHERE id = ? AND affiliate_id = ? AND org_id = ?")
      .bind(memberId, r.owner.id, r.owner.org_id)
      .run();
    if (!res.meta?.changes) return c.json({ error: { code: "not_found", message: "Team member not found" } }, 404);
    await r.db
      .prepare("UPDATE auth_magic_links SET consumed_at = ? WHERE purpose = ? AND subject_id = ? AND consumed_at IS NULL")
      .bind(Date.now(), PORTAL_TEAM_PURPOSE, memberId)
      .run();
    await r.service.writeAuditLog(r.db, r.owner.org_id, "affiliate", r.owner.id, "partner.team_member_removed", "affiliate", r.owner.id, { memberId }).catch(() => {});
    return c.json({ ok: true });
  });

  app.post("/portal/api/auth/magic-link/request", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    if (!(c.req.header("content-type") ?? "").toLowerCase().includes("application/json")) {
      return c.json({ error: { code: "unsupported_media_type", message: "Content-Type must be application/json" } }, 415);
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      email?: string;
      programId?: string;
      programSlug?: string;
      returnTo?: string;
    };
    const cleanEmail = normalizeMagicLinkEmail(body.email);
    if (!isPlausibleEmail(cleanEmail)) {
      return c.json({ error: { code: "invalid_email", message: "Enter an email address like name@example.com." } }, 400);
    }
    const reqIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `portal_magic:req_net:${reqIp}`, 30, 900_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many sign-in link requests; please try again shortly" } }, 429);
    }
    // Per-address budget: past it the response is unchanged and simply no email goes out, so the
    // limiter itself cannot be used to probe which addresses have accounts.
    const withinAddressBudget = await checkAuthRateLimit(db, `portal_magic:req_acct:${ctx.orgId}:${cleanEmail}`, 5, 900_000);
    const returnTo = sanitizeMagicLinkReturnTo(body.returnTo);
    const hasScopedOrg = Boolean(c.req.header("X-OpenFiliate-Org")) || !isDefaultSharedOrg(ctx.orgId);
    const origin = new URL(c.req.url).origin;
    const reqLocale = resolveRequestLocale(c.req.raw).locale;

    await deferPortalWork(c, async () => {
      if (!withinAddressBudget) return;
      const resolvedProgramId = await portalSignInProgramId(c.req.raw, db, body, { orgId: ctx.orgId, hasScopedOrg });
      let memberships = (
        await db
          .prepare(
            "SELECT * FROM affiliates WHERE org_id = ? AND LOWER(email) = ? AND (? IS NULL OR program_id = ?) AND gdpr_redacted_at IS NULL ORDER BY (CASE WHEN status = 'active' THEN 0 ELSE 1 END), created_at DESC LIMIT 5",
          )
          .bind(ctx.orgId, cleanEmail, resolvedProgramId, resolvedProgramId)
          .all<AffiliateRow>()
      ).results;
      if (memberships.length === 0 && !hasScopedOrg) {
        memberships = (
          await db
            .prepare(
              "SELECT * FROM affiliates WHERE LOWER(email) = ? AND (? IS NULL OR program_id = ?) AND gdpr_redacted_at IS NULL ORDER BY (CASE WHEN status = 'active' THEN 0 ELSE 1 END), created_at DESC LIMIT 5",
            )
            .bind(cleanEmail, resolvedProgramId, resolvedProgramId)
            .all<AffiliateRow>()
        ).results;
      }
      // The response can't say that this address has several accounts, so each one gets its own link,
      // in a mail from and about its own program.
      const { aff: only, several } = partnerAccountToOpen(memberships);
      const recipients = several ?? (only ? [only] : []);
      // Account state (paused, banned, rejected) is deliberately NOT checked here: the link goes out
      // regardless and the state is reported only after the link proves who is signing in.
      if (recipients.length === 0) {
        // Not a partner here, but maybe a partner's team member: same response, a member sign-in link.
        const member = await db
          .prepare(
            `SELECT m.* FROM partner_team_members m JOIN affiliates a ON a.id = m.affiliate_id
             WHERE (? = 0 OR m.org_id = ?) AND LOWER(m.email) = ? AND m.status = 'active' AND (? IS NULL OR a.program_id = ?)
             ORDER BY m.last_seen_at DESC LIMIT 1`,
          )
          .bind(hasScopedOrg ? 1 : 0, ctx.orgId, cleanEmail, resolvedProgramId, resolvedProgramId)
          .first<TeamMemberRow>();
        const owner = member
          ? await db.prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?").bind(member.affiliate_id, member.org_id).first<AffiliateRow>()
          : null;
        if (member && owner) {
          await sendTeamMemberLink(service, db, { origin, hasScopedOrg, member, owner, invite: false, returnTo, locale: reqLocale });
        }
        return;
      }
      for (const aff of recipients) await sendPartnerSignInLink(aff);
    });
    return c.json({ ok: true, message: PORTAL_MAGIC_LINK_SENT });

    async function sendPartnerSignInLink(aff: AffiliateRow): Promise<void> {
      const now = Date.now();
      const token = generateMagicLinkToken();
      const target = await portalMagicLinkTarget(service, { origin, hasScopedOrg, returnTo, orgId: aff.org_id, programId: aff.program_id });
      await db
        .prepare(
          "INSERT INTO auth_magic_links (token_hash, purpose, org_id, subject_id, email, return_to, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(await hashMagicLinkToken(token, PORTAL_MAGIC_PURPOSE), PORTAL_MAGIC_PURPOSE, aff.org_id, aff.id, cleanEmail, target.returnTo, now, now + MAGIC_LINK_TTL_MS)
        .run();
      await db.prepare("DELETE FROM auth_magic_links WHERE expires_at < ?").bind(now - 86_400_000).run().catch(() => {});
      const prog = await db
        .prepare(
          "SELECT p.name, g.i18n_overrides_json FROM programs p LEFT JOIN program_guardrails g ON g.program_id = p.id WHERE p.id = ? LIMIT 1",
        )
        .bind(aff.program_id)
        .first<{ name: string; i18n_overrides_json: string | null }>()
        .catch(() => null);
      const programName = prog?.name ?? "Partner Program";
      const mail = renderMagicLinkEmail(
        {
          brandName: programName,
          portalUrl: target.page,
          locale: normalizeLocale(aff.preferred_locale ?? reqLocale),
          i18nOverrides: parseCustomI18nOverridesJson(prog?.i18n_overrides_json),
        },
        { signInUrl: buildMagicLinkUrl(target.page, token), expiresInMinutes: MAGIC_LINK_TTL_MS / 60_000 },
      );
      await service.dispatchAndLogEmail(db, {
        orgId: aff.org_id,
        programId: aff.program_id,
        template: "partner.magic_link",
        to: aff.email,
        fromName: partnerSenderName(programName),
        subject: mail.subject,
        html: mail.html,
        text: mail.text,
        redactInLog: [token],
      });
      await service
        .writeAuditLog(db, aff.org_id, "affiliate", aff.id, "partner.magic_link_requested", "affiliate", aff.id, { ipSubnet: reqIp })
        .catch(() => {});
    }
  });

  app.post("/portal/api/auth/magic-link/consume", async (c) => {
    const { ctx, db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    // Login CSRF: same JSON-only rule as the password route.
    if (!(c.req.header("content-type") ?? "").toLowerCase().includes("application/json")) {
      return c.json({ error: { code: "unsupported_media_type", message: "Content-Type must be application/json" } }, 415);
    }
    const consumeIp = extractIpSubnet(c.req.header("cf-connecting-ip")) ?? "anon";
    if (!(await checkAuthRateLimit(db, `portal_magic:consume:${consumeIp}`, 30, 900_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many sign-in attempts; please try again shortly" } }, 429);
    }
    const body = (await c.req.json().catch(() => ({}))) as { token?: unknown };
    const invalid = () => c.json({ error: { code: "invalid_magic_link", message: PORTAL_MAGIC_LINK_INVALID } }, 401);
    if (!isWellFormedMagicLinkToken(body.token)) return invalid();
    const hasScopedOrg = Boolean(c.req.header("X-OpenFiliate-Org")) || !isDefaultSharedOrg(ctx.orgId);
    const now = Date.now();
    // On a domain that belongs to one program, another program's link doesn't work (and stays unspent).
    const boundProgramId = await boundPortalProgram(c.req.raw);
    if (boundProgramId) {
      const own =
        (await db
          .prepare("SELECT a.program_id FROM auth_magic_links l JOIN affiliates a ON a.id = l.subject_id WHERE l.token_hash = ? AND l.purpose = ?")
          .bind(await hashMagicLinkToken(body.token, PORTAL_MAGIC_PURPOSE), PORTAL_MAGIC_PURPOSE)
          .first<{ program_id: string }>()) ??
        (await db
          .prepare(
            `SELECT a.program_id FROM auth_magic_links l JOIN partner_team_members m ON m.id = l.subject_id JOIN affiliates a ON a.id = m.affiliate_id
             WHERE l.token_hash = ? AND l.purpose = ?`,
          )
          .bind(await hashMagicLinkToken(body.token, PORTAL_TEAM_PURPOSE), PORTAL_TEAM_PURPOSE)
          .first<{ program_id: string }>());
      if (own?.program_id !== boundProgramId) return invalid();
    }
    // Compare-and-set: only one request can flip `consumed_at`, and only while unexpired, for this
    // purpose, and (on a tenant host) for this tenant. A link for another tenant stays unspent.
    const spent = await db
      .prepare(
        `UPDATE auth_magic_links SET consumed_at = ?
         WHERE token_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? AND (? = 0 OR org_id = ?)
         RETURNING org_id, subject_id, email, return_to`,
      )
      .bind(now, await hashMagicLinkToken(body.token, PORTAL_MAGIC_PURPOSE), PORTAL_MAGIC_PURPOSE, now, hasScopedOrg ? 1 : 0, ctx.orgId)
      .first<{ org_id: string; subject_id: string; email: string; return_to: string | null }>();
    if (!spent) {
      // A team member's invitation or sign-in link.
      const team = await db
        .prepare(
          `UPDATE auth_magic_links SET consumed_at = ?
           WHERE token_hash = ? AND purpose = ? AND consumed_at IS NULL AND expires_at > ? AND (? = 0 OR org_id = ?)
           RETURNING org_id, subject_id, email, return_to`,
        )
        .bind(now, await hashMagicLinkToken(body.token, PORTAL_TEAM_PURPOSE), PORTAL_TEAM_PURPOSE, now, hasScopedOrg ? 1 : 0, ctx.orgId)
        .first<{ org_id: string; subject_id: string; email: string; return_to: string | null }>();
      if (!team) return invalid();
      return signInTeamMember(c, db, service, team, secretRes.secret, consumeIp);
    }
    // Using one link voids the other outstanding links of the same membership. Links to the partner's other
    // programs in this workspace are for other accounts, and keep working.
    await db
      .prepare("UPDATE auth_magic_links SET consumed_at = ? WHERE purpose = ? AND org_id = ? AND email = ? AND subject_id = ? AND consumed_at IS NULL")
      .bind(now, PORTAL_MAGIC_PURPOSE, spent.org_id, spent.email, spent.subject_id)
      .run();
    const aff = await db
      .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ? AND LOWER(email) = ? AND gdpr_redacted_at IS NULL LIMIT 1")
      .bind(spent.subject_id, spent.org_id, spent.email)
      .first<AffiliateRow>();
    if (!aff) return invalid();
    // The link proves control of the mailbox. If the address was never proven, whatever password
    // and sessions the membership had may belong to someone who typed this email into the public
    // join form: drop them (sessions issued before `password_updated_at` stop working) so the
    // proven owner does not inherit another person's access. They can set a password again later.
    if (!aff.email_verified_at) {
      await db
        .prepare("UPDATE affiliates SET email_verified_at = ?, password_hash = NULL, password_updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(now, now, aff.id, aff.org_id)
        .run();
    }
    const stateError = portalAccountStateError(c, aff);
    await service
      .writeAuditLog(
        db,
        aff.org_id,
        "affiliate",
        aff.id,
        stateError ? "partner.magic_link_blocked" : "partner.magic_link_signed_in",
        "affiliate",
        aff.id,
        { ipSubnet: consumeIp, status: aff.status },
      )
      .catch(() => {});
    if (stateError) return stateError;
    return issuePortalSignInSession(c, db, aff, ctx.orgId, secretRes.secret, {
      returnTo: sanitizeMagicLinkReturnTo(spent.return_to),
      // The partner is told, so a password that stops working isn't a surprise.
      ...(!aff.email_verified_at && aff.password_hash ? { passwordRemoved: true } : {}),
    });
  });

  // Single-Use Portal SSO Token Exchange (`?sso=` -> `portal_session` Bearer JWT, burning `jti` atomically!)
  app.post("/portal/api/sso/exchange", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    // Login CSRF: this sets the session cookie, so the same rules as the password sign-in apply
    // (JSON only, never from another site). Otherwise a third-party page could sign the visitor
    // into someone else's partner account.
    if (!(c.req.header("content-type") ?? "").toLowerCase().includes("application/json")) {
      return c.json({ error: { code: "unsupported_media_type", message: "Content-Type must be application/json" } }, 415);
    }
    const ssoCsrf = verifyCookieCsrfOrigin(c.req.raw);
    if (!ssoCsrf.ok) {
      return c.json({ error: { code: "csrf_origin_rejected", message: ssoCsrf.message } }, 403);
    }
    const body = (await c.req.json().catch(() => ({}))) as { ssoToken?: string };
    const rawSso = (body.ssoToken ?? c.req.query("sso") ?? "").trim();
    if (!rawSso) {
      return c.json({ error: { code: "missing_sso_token", message: "ssoToken is required" } }, 400);
    }
    const claims = await verifyPayloadToken<PortalAuthClaims>(rawSso, secretRes.secret, {
      expectedScope: "portal_sso",
    });
    if (!claims) {
      return c.json({ error: { code: "invalid_sso_token", message: "Invalid or expired SSO token" } }, 401);
    }
    const aff = await db
      .prepare("SELECT * FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(claims.sub, claims.orgId)
      .first<AffiliateRow>();
    const ssoBoundProgram = await boundPortalProgram(c.req.raw);
    if (aff && ssoBoundProgram && aff.program_id !== ssoBoundProgram) {
      return c.json({ error: { code: "invalid_sso_token", message: "Invalid or expired SSO token" } }, 401);
    }
    if (!aff || aff.status === "banned_fraud" || aff.status === "rejected") {
      return c.json({ error: { code: "account_suspended", message: "Partner account is inactive or suspended" } }, 403);
    }
    if (portalSessionRevoked(claims.iat, aff)) {
      return c.json({ error: { code: "session_revoked", message: "SSO token expired after password change" } }, 401);
    }
    const now = Date.now();
    const jtiKey = claims.jti ?? (await sha256Hex(rawSso)).slice(0, 32);
    const consumeRes = await db
      .prepare(
        "INSERT OR IGNORE INTO portal_sso_jti_consumed (jti, org_id, affiliate_id, expires_at, consumed_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(jtiKey, claims.orgId, aff.id, claims.exp ?? now + 300_000, now)
      .run();
    if ((consumeRes.meta?.changes ?? 0) === 0) {
      return c.json({ error: { code: "sso_token_already_used", message: "This single-use SSO link has already been consumed" } }, 401);
    }
    const sessionToken = await signPayloadToken(
      {
        sub: aff.id,
        orgId: claims.orgId,
        programId: aff.program_id,
        iat: now,
        scope: "portal_session",
        exp: now + 86_400_000,
        ...(typeof claims.impersonatedBy === "string" && claims.impersonatedBy
          ? { impersonatedBy: claims.impersonatedBy }
          : {}),
        // Single sign-on from the brand's server keeps its mark in the session.
        ...(typeof claims.mintedBy === "string" && claims.mintedBy ? { mintedBy: claims.mintedBy } : {}),
      },
      secretRes.secret,
    );
    setPortalSessionCookie(c, sessionToken, 86_400);
    return c.json({
      token: sessionToken,
      affiliate: { id: aff.id, displayName: aff.display_name, referralHandle: aff.referral_handle, status: aff.status },
    });
  });

  // Google OAuth 2.0 / Better Auth Verified Session -> Partner Portal Session (`POST /portal/api/auth/google-session`)
  app.post("/portal/api/auth/google-session", async (c) => {
    const csrf = verifyCookieCsrfOrigin(c.req.raw);
    if (!csrf.ok) {
      return c.json({ error: { code: "csrf_origin_rejected", message: csrf.message } }, 403);
    }
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const authDb = options.getAuthDb ? options.getAuthDb(c.req.raw) : db;
    const { resolveBetterAuthSession, betterAuthGoogleVouchesFor, betterAuthCredentialsTrusted } = await import("@openfiliate/auth");
    const baSession = await resolveBetterAuthSession({
      db: authDb,
      secret: secretRes.secret,
      request: c.req.raw,
      orgId: ctx.orgId,
      allowUnassignedUser: true,
      googleClientId: bindings.GOOGLE_CLIENT_ID,
      googleClientSecret: bindings.GOOGLE_CLIENT_SECRET,
    });
    if (!baSession?.email || !baSession.emailVerified) {
      return c.json({ error: { code: "unauthorized_google_session", message: "Verified Google session required" } }, 401);
    }
    // A verified address is not Google: the account must have Google linked, vouching for this address
    // (an email sign-up's password may be an earlier registrant's).
    if (!(await betterAuthGoogleVouchesFor(authDb, baSession.userId, baSession.email, bindings.GOOGLE_CLIENT_ID))) {
      return c.json({ error: { code: "unauthorized_google_session", message: "Sign in with Google to continue. This account isn't connected to Google yet." } }, 401);
    }
    // Better Auth doesn't record how this session signed in. While the account still has a password no
    // one proved through the mailbox, the session may be that password's (an earlier registrant's);
    // signing in with Google drops such a password, after which this passes.
    if (!(await betterAuthCredentialsTrusted(authDb, baSession.userId))) {
      return c.json({ error: { code: "unauthorized_google_session", message: "Sign in with Google to continue." } }, 401);
    }

    const body = (await c.req.json().catch(() => ({}))) as {
      programId?: string;
      programSlug?: string;
      mode?: "login" | "join";
      displayName?: string;
      preferredHandle?: string;
      preferredCouponCode?: string;
      recruiterHandle?: string;
      applicationAnswers?: Record<string, string>;
      /** True only when the applicant ticked "I agree to the program terms" (join mode). */
      acceptedTerms?: boolean;
      /** The partner's chosen language for emails and the portal (join mode). */
      locale?: string;
    };
    const cleanEmail = baSession.email.trim().toLowerCase();
    const hasScopedOrg =
      Boolean(c.req.header("X-OpenFiliate-Org")) ||
      !isDefaultSharedOrg(ctx.orgId);

    const resolvedProgramId = await portalSignInProgramId(c.req.raw, db, body, { orgId: ctx.orgId, hasScopedOrg });

    let memberships = (
      await db
        .prepare(
          "SELECT * FROM affiliates WHERE org_id = ? AND LOWER(email) = ? AND (? IS NULL OR program_id = ?) ORDER BY (CASE WHEN status = 'active' THEN 0 ELSE 1 END), created_at DESC LIMIT 50",
        )
        .bind(ctx.orgId, cleanEmail, resolvedProgramId, resolvedProgramId)
        .all<AffiliateRow>()
    ).results;
    if (memberships.length === 0 && !hasScopedOrg) {
      memberships = (
        await db
          .prepare(
            "SELECT * FROM affiliates WHERE LOWER(email) = ? AND (? IS NULL OR program_id = ?) ORDER BY (CASE WHEN status = 'active' THEN 0 ELSE 1 END), created_at DESC LIMIT 50",
          )
          .bind(cleanEmail, resolvedProgramId, resolvedProgramId)
          .all<AffiliateRow>()
      ).results;
    }
    const askedProgram = body.mode === "join" ? programRefFromInput(body) : "";
    if (askedProgram && resolvedProgramId !== askedProgram) {
      // The page asked to join another program than the one this domain belongs to: never join a different brand.
      const asked = await resolvePortalProgramRef(db, askedProgram, { orgId: ctx.orgId, hasScopedOrg });
      if (asked?.id !== resolvedProgramId) {
        return c.json(
          { error: { code: "program_not_found", message: "This program link isn't valid or the program isn't accepting partners. Ask the brand for its current sign-up link." } },
          404,
        );
      }
    }
    const opened = partnerAccountToOpen(memberships);
    if (opened.several) return partnerProgramRequired(c, db, opened.several);
    let aff = opened.aff;

    if (!aff && body.mode === "join") {
      // A named program that doesn't resolve is refused (never another program or workspace); with no
      // program named, only the request's own workspace's single program, and never on a multi-tenant
      // host for a request that names no workspace.
      const namedProgram = resolvedProgramId !== null;
      const unnamed = !namedProgram && (hasScopedOrg || !options.multiTenant) ? await pickProgram(db, ctx.orgId) : null;
      if (unnamed && !unnamed.program && unnamed.reason === "program_required" && !(await programsKeptSeparate(ctx.orgId))) {
        return c.json(
          { error: { code: "program_required", message: "This brand runs several partner programs. Open the sign-up link of the one you want to join." } },
          400,
        );
      }
      const prog = namedProgram
        ? !resolvedProgramId
          ? null
          : hasScopedOrg
          ? await db
              .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ? AND status = 'active' LIMIT 1")
              .bind(resolvedProgramId, ctx.orgId)
              .first<ProgramRow>()
          : await db
              .prepare("SELECT * FROM programs WHERE id = ? AND status = 'active' LIMIT 1")
              .bind(resolvedProgramId)
              .first<ProgramRow>()
        : unnamed?.program
          ? await db
              .prepare("SELECT * FROM programs WHERE id = ? AND org_id = ? AND status = 'active' LIMIT 1")
              .bind(unnamed.program.id, ctx.orgId)
              .first<ProgramRow>()
          : null;
      if (!prog) {
        return c.json(
          {
            error: {
              code: "program_not_found",
              message: namedProgram
                ? "This program link isn't valid or the program isn't accepting partners. Ask the brand for its current sign-up link."
                : "No active partner program found to join",
            },
          },
          404,
        );
      }
      const targetOrgId = prog.org_id || ctx.orgId;
      const targetCtx = await tenantContextForOrg(ports, c.req.raw, ctx, targetOrgId);
      const now = Date.now();
      const newAffId = createId("aff", now);
      // A typed name follows the display-name rule; the Google profile name is cleaned instead of
      // refusing the join (no links or domains, at most 80 characters).
      const typedNameError = partnerDisplayNameError(body.displayName);
      if (typedNameError) return c.json({ error: { code: "invalid_display_name", message: typedNameError, field: "displayName" } }, 400);
      const partnerName = (
        body.displayName?.trim() ||
        sanitizePartnerDisplayName(baSession.name) ||
        sanitizePartnerDisplayName(cleanEmail.split("@")[0]) ||
        "Creator"
      ).trim();
      if (options.validatePartnerSignup) {
        const signupGuard = await options.validatePartnerSignup({
          email: cleanEmail,
          displayName: partnerName,
          request: c.req.raw,
          ctx: targetCtx,
        });
        if (!signupGuard.ok) {
          return c.json({ error: { code: signupGuard.code, message: signupGuard.message } }, signupGuard.status ?? 403);
        }
      }
      // Same join rules as the email/password application form: required signup fields, a work
      // email when the program asks for one, and a handle that doesn't impersonate the brand.
      const joinGuard = await db
        .prepare(
          "SELECT custom_signup_fields_json, require_business_email, default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?",
        )
        .bind(prog.id)
        .first<{
          custom_signup_fields_json: string | null;
          require_business_email?: number | null;
          default_locale?: string | null;
          i18n_overrides_json?: string | null;
        }>()
        .catch(nullIfMissingSchema);
      // The language the partner picked on the join page (else their browser's, else the program's).
      const partnerLocale = resolveApplicantLocale(c.req.raw, body.locale, joinGuard?.default_locale);
      if (joinGuard?.custom_signup_fields_json) {
        let fields: Array<{ key: string; label: string; required?: boolean }> = [];
        try {
          const parsed = JSON.parse(joinGuard.custom_signup_fields_json) as unknown;
          fields = Array.isArray(parsed) ? (parsed as typeof fields) : [];
        } catch {
          fields = [];
        }
        const answers = body.applicationAnswers ?? {};
        for (const f of fields) {
          if (f?.required && !String(answers[f.key] ?? "").trim()) {
            return c.json({ error: { code: "missing_required_field", message: `Required field missing: ${f.label}` } }, 400);
          }
        }
      }
      if (joinGuard?.require_business_email === 1 && isFreemailDomain(cleanEmail.split("@")[1])) {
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
      let rawHandle = (body.preferredHandle || partnerName || cleanEmail.split("@")[0] || "creator")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 18);
      const handlePolicyError = rawHandle
        ? partnerSlugPolicyError(rawHandle, brandTermsFor(prog.name, prog.primary_landing_url), {
            protectedTerms: parseProtectedSlugTerms((prog as { protected_slug_terms_json?: string | null }).protected_slug_terms_json),
          })
        : null;
      if (handlePolicyError && body.preferredHandle) {
        return c.json({ error: { code: "handle_not_allowed", message: handlePolicyError, field: "preferredHandle" } }, 400);
      }
      if (handlePolicyError) rawHandle = `creator_${now.toString(36).slice(-5)}`;
      const existingHandle = await db
        .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND referral_handle = ?")
        .bind(targetOrgId, prog.id, targetCtx.envMode, rawHandle)
        .first() ?? (await isReservedPartnerHandle(db, targetOrgId, prog.id, rawHandle));
      const handle = existingHandle
        ? `${rawHandle}_${now.toString(36).slice(-3)}`
        : rawHandle || `creator_${now.toString(36).slice(-4)}`;
      let parentAffiliateId: string | null = null;
      if (body.recruiterHandle && prog.mlm_enabled === 1) {
        const parent = await db
          .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND env_mode = ? AND LOWER(referral_handle) = LOWER(?) AND status = 'active'")
          .bind(targetOrgId, prog.id, targetCtx.envMode, body.recruiterHandle.trim())
          .first<{ id: string }>();
        parentAffiliateId = parent?.id ?? null;
      }
      const defaultGroup = await db
        .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
        .bind(targetOrgId, prog.id)
        .first<{ id: string }>();
      const preferredCouponNorm =
        body.preferredCouponCode && normalizeCouponCode(body.preferredCouponCode).length >= 3
          ? normalizeCouponCode(body.preferredCouponCode)
          : null;
      // 22 characters at most: approval may add a 2-character suffix, and codes are capped at 24.
      if (preferredCouponNorm && preferredCouponNorm.length > 22) {
        return c.json({ error: { code: "invalid_coupon_code", message: "Your preferred promo code can be at most 22 letters, digits, '-' or '_'." } }, 400);
      }
      // A preferred code another partner already holds is refused up front (with a free suggestion),
      // so no approval path is ever asked to issue someone else's code.
      if (preferredCouponNorm) {
        const takenErr = await preferredCouponCodeTakenError(db, {
          orgId: targetOrgId,
          programId: prog.id,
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
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          newAffId,
          targetOrgId,
          prog.id,
          targetCtx.envMode,
          defaultGroup?.id ?? null,
          parentAffiliateId,
          handle,
          cleanEmail,
          normalizeEmail(cleanEmail),
          partnerName,
          JSON.stringify(partnerSuppliedApplicationAnswers(body.applicationAnswers)),
          // The terms version is only recorded when the applicant actually agreed (0 = not accepted).
          body.acceptedTerms === true ? (prog.terms_version ?? 1) : 0,
          partnerLocale,
          preferredCouponNorm,
          extractIpSubnet(c.req.header("cf-connecting-ip")),
          now,
        )
        .run();
      await insertDefaultReferralLink(db, {
        orgId: targetOrgId,
        programId: prog.id,
        affiliateId: newAffId,
        slugBase: handle,
        destinationUrl: prog.primary_landing_url,
        now,
      });
      // Auto-approval never applies to an applicant with a risk signal: they wait for a person.
      const riskFlags = await assessApplicantRisk(db, {
        orgId: targetOrgId,
        programId: prog.id,
        affiliateId: newAffId,
        email: cleanEmail,
        ipSubnet: extractIpSubnet(c.req.header("cf-connecting-ip")),
        landingUrl: prog.primary_landing_url,
      }).catch(() => [] as ApplicantRiskFlag[]);
      if (riskFlags.length > 0) {
        await db.prepare("UPDATE affiliates SET risk_flags_json = ? WHERE id = ? AND org_id = ?").bind(JSON.stringify(riskFlags), newAffId, targetOrgId).run();
      }
      if (prog.auto_approve_affiliates === 1 && riskFlags.length === 0) {
        await service.approveAffiliate(db, targetCtx, newAffId, new URL(c.req.url).origin);
      } else {
        // Same follow-up as the email/password application: the partner's "application received"
        // email, the brand's alert, the `affiliate.applied` webhook and the AI screening.
        await announcePendingPartnerApplication(c, {
          db,
          service,
          ctx: targetCtx,
          program: { id: prog.id, name: prog.name },
          i18nOverridesJson: joinGuard?.i18n_overrides_json ?? null,
          affiliateId: newAffId,
          displayName: partnerName,
          email: cleanEmail,
          referralHandle: handle,
          locale: partnerLocale,
          source: "portal",
        });
      }
      aff = await db.prepare("SELECT * FROM affiliates WHERE id = ?").bind(newAffId).first<AffiliateRow>();
    }

    if (!aff) {
      return c.json(
        {
          error: {
            code: "partner_not_enrolled",
            message: "No partner account found for this Google email yet. Switch to Apply / Join Program to enroll in one click.",
          },
        },
        404,
      );
    }
    // Same answer as the password sign-in: a paused partner gets in, read-only, and sees the brand's note.
    const googleStateError = portalAccountStateError(c, aff);
    if (googleStateError) return googleStateError;

    const nowLogin = Date.now();
    const effectiveOrg = aff.org_id || ctx.orgId;
    // Google has verified this address. Mark the memberships verified, and drop any password that
    // was set while the address was still unproven: it may have been chosen by someone who applied
    // under this email before its real owner arrived (pre-account hijack).
    await db
      .prepare(
        `UPDATE affiliates
         SET password_hash = CASE WHEN email_verified_at IS NULL THEN NULL ELSE password_hash END,
             password_updated_at = CASE WHEN email_verified_at IS NULL AND password_hash IS NOT NULL THEN ? ELSE password_updated_at END,
             email_verified_at = COALESCE(email_verified_at, ?)
         WHERE +org_id = ? AND LOWER(email) = ?`,
      )
      .bind(nowLogin, nowLogin, effectiveOrg, cleanEmail)
      .run()
      .catch(() => {});
    const token = await signPayloadToken(
      { sub: aff.id, orgId: effectiveOrg, programId: aff.program_id, iat: nowLogin, scope: "portal_session", exp: nowLogin + 7 * 86_400_000 },
      secretRes.secret,
    );
    setPortalSessionCookie(c, token, 7 * 86_400);
    return c.json({
      token,
      email: cleanEmail,
      affiliate: { id: aff.id, displayName: aff.display_name, referralHandle: aff.referral_handle, status: aff.status },
    });
  });

  app.get("/portal/api/me", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret, { allowPausedRead: true });
    if (!portalAuth.ok) {
      return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    }
    const aff = portalAuth.affiliate;
    // Who is looking: the partner, or a team member they invited (the portal hides owner-only parts).
    const viewerMember = portalAuth.claims.teamMemberId
      ? await db.prepare("SELECT email FROM partner_team_members WHERE id = ?").bind(portalAuth.claims.teamMemberId).first<{ email: string }>()
      : null;
    const viewer = {
      ...(viewerMember ? { role: "member" as const, email: viewerMember.email } : { role: "owner" as const }),
      // A brand looking at this partner's portal (read-mostly: the account tab is hidden).
      ...(portalAuth.claims.impersonatedBy ? { preview: true } : {}),
    };
    const unreadMessages =
      (
        await db
          .prepare("SELECT COUNT(*) AS n FROM partner_messages WHERE org_id = ? AND affiliate_id = ? AND sender = 'brand' AND read_at IS NULL")
          .bind(aff.org_id, aff.id)
          .first<{ n: number }>()
          .catch(() => null)
      )?.n ?? 0;

    const affEnvMode = aff.env_mode === "test" ? "test" : "live";
    const program = await db.prepare("SELECT * FROM programs WHERE id = ?").bind(aff.program_id).first<ProgramRow>();
    const balance = await db
      .prepare("SELECT * FROM affiliate_balances_projection WHERE affiliate_id = ? AND env_mode = ?")
      .bind(aff.id, affEnvMode)
      .first();
    const coupons = (
      await db
        .prepare("SELECT * FROM coupons WHERE affiliate_id = ? AND COALESCE(is_safelink, 0) = 0 ORDER BY created_at DESC")
        .bind(aff.id)
        .all<CouponRow>()
    ).results;
    const links = (
      await db
        .prepare(
          `SELECT l.*,
                  COALESCE((SELECT COUNT(*) FROM attributed_clicks ac WHERE ac.link_id = l.id), 0) + COALESCE(l.archived_clicks, 0) as click_count
           FROM referral_links l
           WHERE l.affiliate_id = ?
             AND NOT EXISTS (SELECT 1 FROM programs sp WHERE sp.id = l.program_id AND sp.site_links_only = 1)
           ORDER BY l.created_at DESC`,
        )
        .bind(aff.id)
        .all()
    ).results;
    const clicksRow = await db
      .prepare("SELECT COALESCE(SUM(clicks_total), 0) as total_clicks FROM click_daily_rollups WHERE affiliate_id = ?")
      .bind(aff.id)
      .first<{ total_clicks: number }>();
    // Where the partner's clicks came from in the last 30 days (their own clicks only).
    const topSources = (
      await db
        .prepare(
          `SELECT COALESCE(NULLIF(referrer_domain, ''), '') AS domain, COUNT(*) AS clicks
           FROM attributed_clicks
           WHERE org_id = ? AND program_id = ? AND env_mode = ? AND affiliate_id = ? AND clicked_at > ?
             AND (sub1 IS NULL OR sub1 != 'referral_handle') -- a sale sent with the partner's name has a row here, but no click
           GROUP BY 1 ORDER BY clicks DESC LIMIT 6`,
        )
        .bind(aff.org_id, aff.program_id, affEnvMode, aff.id, Date.now() - 30 * 86_400_000)
        .all<{ domain: string; clicks: number }>()
        .catch(() => ({ results: [] as Array<{ domain: string; clicks: number }> }))
    ).results.map((r) => ({ domain: r.domain || null, clicks: Number(r.clicks) }));
    const groupRow = aff.group_id
      ? await db.prepare("SELECT name FROM affiliate_groups WHERE id = ?").bind(aff.group_id).first<{ name: string }>()
      : null;
    const ruleRows = (
      await db
        .prepare("SELECT * FROM commission_rules WHERE program_id = ? AND active = 1")
        .bind(aff.program_id)
        .all<CommissionRuleRow>()
    ).results;
    const selectedRule = selectCommissionRule(
      ruleRows.map(toCommissionRule),
      { affiliateId: aff.id, groupId: aff.group_id },
    );
    const decryptedPayoutDetails = aff.payout_details_encrypted
      ? await decryptStoredField(
          db,
          { table: "affiliates", column: "payout_details_encrypted", id: aff.id, orgId: aff.org_id },
          aff.payout_details_encrypted,
          signingSecret,
        )
      : null;
    const emailVerifiedAt =
      (
        await db
          .prepare("SELECT email_verified_at FROM affiliates WHERE id = ? LIMIT 1")
          .bind(aff.id)
          .first<{ email_verified_at: number | null }>()
          .catch(() => null)
      )?.email_verified_at ?? null;
    const joinedProgramsRaw = (
      await db
        .prepare(
          `SELECT a.id as affiliate_id, a.org_id, a.program_id, a.referral_handle, a.status,
                  p.name as program_name, p.slug as program_slug, p.currency,
                  COALESCE(b.payable_minor, 0) as payable_minor,
                  COALESCE(b.pending_minor, 0) as pending_minor
           FROM affiliates a
           JOIN programs p ON p.id = a.program_id
           LEFT JOIN affiliate_balances_projection b
             ON b.affiliate_id = a.id AND COALESCE(b.env_mode, 'live') = COALESCE(a.env_mode, 'live')
           WHERE +a.org_id = ? AND LOWER(a.email) = LOWER(?)
             AND (a.id = ? OR (? = 1 AND a.status NOT IN ('rejected', 'banned_fraud')))
           ORDER BY a.created_at DESC`,
        )
        // Other memberships under the same address (ids, balances) are only disclosed once this
        // session's email has been verified; until then the caller sees only its own row. A domain bound
        // to one program never shows the others, nor does a workspace that keeps its programs separate.
        .bind(aff.org_id, aff.email, aff.id, emailVerifiedAt && !(await boundPortalProgram(c.req.raw)) && !(await programsKeptSeparate(aff.org_id)) ? 1 : 0)
        .all<{
          affiliate_id: string;
          org_id: string;
          program_id: string;
          referral_handle: string;
          status: string;
          program_name: string;
          program_slug: string;
          currency: string;
          payable_minor: number;
          pending_minor: number;
        }>()
    ).results;
    const joinedPrograms = joinedProgramsRaw.map((jp) => ({
      ...jp,
      affiliateId: jp.affiliate_id,
      orgId: jp.org_id,
      programId: jp.program_id,
      programName: jp.program_name,
      programSlug: jp.program_slug,
      referralHandle: jp.referral_handle,
      payableMinor: jp.payable_minor,
      pendingMinor: jp.pending_minor,
    }));
    const funnel = (
      await db
        .prepare(
          "SELECT subscription_status, COUNT(*) as count FROM customers WHERE affiliate_id = ? OR secondary_affiliate_id = ? GROUP BY subscription_status",
        )
        .bind(aff.id, aff.id)
        .all()
    ).results;
    const rawCreatives = (
      await db
        .prepare("SELECT * FROM creative_assets WHERE program_id = ? AND org_id = ? ORDER BY created_at DESC")
        .bind(aff.program_id, aff.org_id)
        .all<{ id: string; asset_type: string; visibility: string; allowed_group_ids_json: string; title: string; content_template: string | null }>()
    ).results;
    const announcements = (
      await db
        .prepare(
          "SELECT * FROM partner_announcements WHERE program_id = ? AND org_id = ? AND env_mode = ? ORDER BY published_at DESC LIMIT 25",
        )
        .bind(aff.program_id, aff.org_id, (aff as { env_mode?: string | null }).env_mode === "test" ? "test" : "live")
        .all<{ target_group_ids_json: string | null }>()
    ).results
      // Group-targeted announcements are only shown to partners in those groups.
      .filter((a) => {
        let groups: unknown = [];
        try {
          groups = JSON.parse(a.target_group_ids_json || "[]");
        } catch {
          groups = [];
        }
        const gid = (aff as { group_id?: string | null }).group_id ?? null;
        return !Array.isArray(groups) || groups.length === 0 || (gid != null && groups.includes(gid));
      })
      .slice(0, 10);
    const recentCommissions = (
      await db
        .prepare(
          `SELECT cm.id, cm.conversion_id, cm.bonus_id, cm.commission_tier, cm.currency, cm.amount_minor, cm.original_amount_minor, cm.status,
                  cm.reversal_code, cm.reversal_note, cm.matures_at, cm.created_at,
                  cv.external_order_id, cv.channel
           FROM commissions cm
           LEFT JOIN conversions cv ON cv.id = cm.conversion_id
           WHERE cm.affiliate_id = ?
           ORDER BY cm.created_at DESC LIMIT 30`,
        )
        .bind(aff.id)
        .all()
    ).results;
    // Over all of the partner's pending commissions, not just the newest ones listed above.
    const nextReleaseAt =
      (
        await db
          .prepare("SELECT MIN(matures_at) AS at FROM commissions WHERE affiliate_id = ? AND status = 'pending' AND matures_at > ?")
          .bind(aff.id, Date.now())
          .first<{ at: number | null }>()
      )?.at ?? null;
    const subAffiliates = (
      await db
        .prepare("SELECT id, display_name, referral_handle, status, created_at FROM affiliates WHERE parent_affiliate_id = ? ORDER BY created_at DESC")
        .bind(aff.id)
        .all()
    ).results;

    const primaryUrl = program?.primary_landing_url
      ? await service.partnerReferralUrl(db, aff.org_id, program, aff, await service.partnerPortalUrl(aff.org_id, program, { fallbackOrigin: new URL(c.req.url).origin }))
      : "";
    const primaryCode = coupons.find((x) => x.status === "active")?.code ?? "";
    const creatives = rawCreatives
      .filter((a) => {
        if (a.visibility === "public") return true;
        const allowed = JSON.parse(a.allowed_group_ids_json || "[]") as string[];
        return aff.group_id ? allowed.includes(aff.group_id) : false;
      })
      .map((a) => ({
        ...a,
        renderedContent:
          a.content_template
            ?.replace(/\{\{(?:referral_url|link|url)\}\}/g, primaryUrl)
            .replace(/\{\{(?:coupon_code|code)\}\}/g, primaryCode)
            .replace(/\{\{handle\}\}/g, aff.referral_handle)
            .replace(/\{\{name\}\}/g, aff.display_name) ?? null,
      }));

    const recentConversions = (
      await db
        .prepare(
          // An approved order says nothing about the partner's money: that may be on hold, in a payout or paid
          // (your_status). When they earn several commissions on it, the one furthest from being paid counts.
          `SELECT conversions.id, external_order_id, channel, event_kind, net_basis_amount_minor, conversions.status, conversions.created_at,
                  COALESCE((SELECT SUM(cm.amount_minor) FROM commissions cm
                            WHERE cm.conversion_id = conversions.id AND cm.affiliate_id = ?
                              AND cm.status NOT IN ('voided', 'clawed_back')), 0) AS your_commission_minor,
                  CASE WHEN conversions.status = 'approved' THEN COALESCE(mine.status, 'approved') ELSE conversions.status END AS your_status,
                  CASE WHEN conversions.status = 'approved' AND mine.status = 'pending' THEN mine.matures_at END AS your_status_matures_at,
                  CASE WHEN conversions.status = 'approved' AND mine.status IN ('voided', 'clawed_back') THEN mine.reversal_code END AS your_status_reversal_code
           FROM conversions
           LEFT JOIN commissions mine ON mine.id = (
             SELECT cm.id FROM commissions cm WHERE cm.conversion_id = conversions.id AND cm.affiliate_id = ?
             ORDER BY CASE cm.status WHEN 'flagged_hold' THEN 0 WHEN 'pending' THEN 1 WHEN 'approved' THEN 2 WHEN 'locked_in_batch' THEN 3 WHEN 'paid' THEN 4 ELSE 5 END, cm.matures_at DESC LIMIT 1)
           -- The newest of the partner's own sales and of those they earn a first-tier commission on.
           WHERE conversions.id IN (
             SELECT id FROM (SELECT id FROM conversions WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 30)
             UNION
             SELECT conversion_id FROM (SELECT conversion_id FROM commissions WHERE affiliate_id = ? AND org_id = ? AND commission_tier = 1 AND conversion_id IS NOT NULL ORDER BY created_at DESC LIMIT 200)
           )
           ORDER BY conversions.created_at DESC LIMIT 30`,
        )
        .bind(aff.id, aff.id, aff.id, aff.org_id, aff.id, aff.org_id)
        .all()
    ).results;
    // Partner-facing payout history: plain failure wording (never raw provider text), the net amount
    // after any withholding, and one display state the portal can show as-is.
    const payoutItemRows = (
      await db
        .prepare(
          `SELECT pi.id, pi.batch_id, pi.amount_minor, COALESCE(pi.tax_withheld_minor, 0) AS tax_withheld_minor, pi.currency, pi.payout_rail,
                  pi.status, pi.failure_reason, pi.created_at, pi.settled_at, pb.status AS batch_status
           FROM payout_items pi LEFT JOIN payout_batches pb ON pb.id = pi.batch_id AND pb.org_id = pi.org_id
           WHERE pi.affiliate_id = ? AND pi.org_id = ? ORDER BY pi.created_at DESC LIMIT 200`,
        )
        .bind(aff.id, aff.org_id)
        .all<{
          id: string;
          batch_id: string;
          amount_minor: number;
          tax_withheld_minor: number;
          currency: string;
          payout_rail: string;
          status: string;
          failure_reason: string | null;
          created_at: number;
          settled_at: number | null;
          batch_status: string | null;
        }>()
    ).results;
    const payoutItemDisplayState = (status: string, batchStatus: string | null): string =>
      status === "settled"
        ? "paid"
        : status === "failed_unlocked"
          ? "failed"
          : status === "held_missing_tax"
            ? "waiting_for_tax_form"
            : batchStatus === "awaiting_funding"
              ? "waiting_for_funding"
              : "processing";
    const payoutItems = payoutItemRows.map((it) => {
      const withheld = Math.max(0, Math.min(it.amount_minor, Math.round(Number(it.tax_withheld_minor ?? 0))));
      const displayState = payoutItemDisplayState(it.status, it.batch_status);
      return {
        id: it.id,
        batch_id: it.batch_id,
        amount_minor: it.amount_minor,
        net_amount_minor: it.amount_minor - withheld,
        tax_withheld_minor: withheld,
        currency: it.currency,
        payout_rail: it.payout_rail,
        payout_method_name: payoutMethodDisplayName(it.payout_rail),
        status: it.status,
        display_state: displayState,
        failure_reason:
          displayState === "failed" || displayState === "waiting_for_tax_form"
            ? partnerFacingPayoutFailure(it.failure_reason ?? (displayState === "failed" ? "failed" : "tax form"), it.payout_rail)
            : null,
        created_at: it.created_at,
        settled_at: it.settled_at,
      };
    });
    const payoutItemById = new Map(payoutItems.map((it) => [it.id, it]));
    const bonuses = (
      await db
        .prepare("SELECT id, name, metric, threshold_value, bonus_amount_minor FROM milestone_bonuses WHERE program_id = ? AND org_id = ? AND active = 1")
        .bind(aff.program_id, aff.org_id)
        .all()
    ).results;
    const campaignRows = (
      await db
        .prepare(
          `SELECT c.*, ca.status as applicationStatus, ca.reviewer_note as applicationNote,
                  COALESCE(ca.reviewed_at, ca.created_at) as applicationDecidedAt
           FROM creator_campaigns c
           LEFT JOIN creator_campaign_applications ca ON ca.campaign_id = c.id AND ca.affiliate_id = ? AND ca.org_id = c.org_id
           WHERE c.program_id = ? AND c.org_id = ? AND c.status = 'active'
           ORDER BY c.created_at DESC`,
        )
        .bind(aff.id, aff.program_id, aff.org_id)
        .all<Record<string, unknown> & { applicationStatus: string | null; applicationDecidedAt: number | null }>()
    ).results;
    // A declined brief application: when the partner may apply again (the program's re-apply rule:
    // null = after 30 days, 0 = immediately, -1 = never), the same rule the apply endpoint enforces.
    const briefCooldownDays = campaignRows.some((r) => r.applicationStatus === "rejected")
      ? ((
          await db
            .prepare("SELECT reapply_cooldown_days FROM program_guardrails WHERE program_id = ? AND org_id = ?")
            .bind(aff.program_id, aff.org_id)
            .first<{ reapply_cooldown_days: number | null }>()
            .catch(nullIfMissingSchema)
        )?.reapply_cooldown_days ?? 30)
      : 30;
    const campaigns = campaignRows.map(({ applicationDecidedAt, ...r }) =>
      r.applicationStatus === "rejected"
        ? {
            ...r,
            reapplyAfter: briefCooldownDays < 0 || applicationDecidedAt == null ? null : Number(applicationDecidedAt) + briefCooldownDays * 86_400_000,
          }
        : { ...r, applicationNote: null },
    );
    const deliverables = (
      await db
        .prepare(
          `SELECT d.*, c.title as campaign_title
           FROM creator_deliverables d
           JOIN creator_campaigns c ON c.id = d.campaign_id
           WHERE d.affiliate_id = ?
           ORDER BY d.submitted_at DESC LIMIT 30`,
        )
        .bind(aff.id)
        .all()
    ).results;
    const payoutRequests = (
      await db
        .prepare("SELECT * FROM payout_requests WHERE affiliate_id = ? AND +org_id = ? ORDER BY requested_at DESC LIMIT 200")
        .bind(aff.id, aff.org_id)
        .all<Record<string, unknown> & { status: string; payout_item_id: string | null; note: string | null; payout_rail: string | null }>()
    ).results.map(({ review_state: _reviewState, review_reason: _reviewReason, ...r }) => {
      // review_state / review_reason are the brand's internal review markers: never sent to the partner.
      const linked = r.payout_item_id ? payoutItemById.get(r.payout_item_id) : undefined;
      const displayState =
        r.status === "settled"
          ? "paid"
          : r.status === "failed_unlocked"
            ? "failed"
            : r.status === "held_missing_tax"
              ? "waiting_for_tax_form"
              : r.status === "locked_in_batch"
                ? (linked?.display_state ?? "processing")
                : r.status;
      const plainFailure =
        displayState === "failed" || displayState === "waiting_for_tax_form"
          ? (linked?.failure_reason ?? partnerFacingPayoutFailure(r.note ?? (displayState === "failed" ? "failed" : "tax form"), r.payout_rail))
          : null;
      return {
        ...r,
        // Shown masked: a full bank or wallet number never goes back to the browser.
        destination_summary: maskPayoutDestination(typeof r.destination_summary === "string" ? r.destination_summary : null),
        // Failure notes are written by the payout engine; partners only ever see the plain version.
        note: plainFailure ?? r.note,
        payout_item_id: r.payout_item_id ?? null,
        display_state: displayState,
        failure_reason: plainFailure,
        net_amount_minor: linked?.net_amount_minor ?? null,
        tax_withheld_minor: linked?.tax_withheld_minor ?? null,
      };
    });
    const taxProfile = await db
      .prepare("SELECT * FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(aff.id)
      .first()
      .catch(() => null);
    const deals = (
      await db
        .prepare("SELECT * FROM deal_registrations WHERE affiliate_id = ? ORDER BY created_at DESC LIMIT 50")
        .bind(aff.id)
        .all()
        .catch(() => ({ results: [] }))
    ).results;
    const funnelRows = funnel as Array<{ subscription_status?: string; count?: number }>;
    const trialFunnel = {
      totalCustomers: funnelRows.reduce((s, r) => s + Number(r.count ?? 0), 0),
      trialing: Number(funnelRows.find((r) => r.subscription_status === "trialing")?.count ?? 0),
      activePaid: Number(funnelRows.find((r) => r.subscription_status === "active")?.count ?? 0),
    };

    const branding = JSON.parse(program?.branding_json || "{}") as { primaryColor?: string };
    const portalGuard = await db
      .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ? AND org_id = ?")
      .bind(aff.program_id, aff.org_id)
      .first<{ default_locale?: string | null; i18n_overrides_json?: string | null }>()
      .catch(() => null);
    const effectivePayoutMethod = decryptedPayoutDetails?.startsWith("usdc:")
      ? "crypto_usdc"
      : decryptedPayoutDetails?.startsWith("ach:")
        ? "ach"
        : decryptedPayoutDetails?.startsWith("stripe_credit:")
          ? "stripe_customer_credit"
          : aff.payout_method_type;
    const maskedPayoutDest = maskPayoutDestination(decryptedPayoutDetails);
    // Partner-facing terms and payout timing come only from real configuration (no invented rates).
    // Shared resolver: the same schedule, minimum and tax rule the console, cron and executor use.
    const portalPayoutSettings = await service.resolvePayoutSettings(db, aff.org_id, aff.program_id, {
      programMinPayoutMinor: program?.min_payout_minor ?? null,
    });
    const portalCurrency = program?.currency ?? "USD";
    // Real totals, so capped lists can say "latest 30 of N".
    const portalTotals = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM conversions WHERE affiliate_id = ?) AS conversions,
           (SELECT COUNT(*) FROM commissions WHERE affiliate_id = ?) AS commissions,
           (SELECT COUNT(*) FROM payout_items WHERE affiliate_id = ?) AS payouts`,
      )
      .bind(aff.id, aff.id, aff.id)
      .first<{ conversions: number; commissions: number; payouts: number }>()
      .catch(() => null);
    const defaultShortLinkSlug = await partnerDefaultSlug(db, aff.org_id, aff.id);
    const commissionTerms = selectedRule ? commissionTermsOf(selectedRule) : null;
    const termsLocale = resolveRequestLocale(c.req.raw, portalGuard?.default_locale).locale;
    const commissionSummary = describeCommissionTerms(commissionTerms, (minor) => formatLocalizedMoney(minor, portalCurrency, termsLocale), termsLocale);
    // Whoever left the program can take out the rest, whatever the minimum (as POST /portal/api/payout-requests).
    const effectiveMinPayoutMinor =
      aff.status === "paused" && isPartnerWhoLeftProgram(aff as { left_program_at?: number | null }) ? 0 : portalPayoutSettings.minPayoutMinor;
    const payoutFrequency = portalPayoutSettings.scheduleFrequency;
    const nowMe = Date.now();
    const taxRow = taxProfile as { status?: string; expires_at?: number | null } | null;
    // An approved form past its expiry no longer counts: report it as expired, not approved.
    const taxExpired = taxRow?.status === "verified" && taxRow.expires_at != null && taxRow.expires_at < nowMe;
    const taxCurrentlyVerified = taxRow?.status === "verified" && !taxExpired;
    const stripeOnboardingComplete =
      effectivePayoutMethod === "stripe_connect"
        ? await service.refreshStripeConnectReadiness(db, aff.org_id, aff.program_id, aff.id, { nowMs: nowMe }).catch(() => null)
        : null;
    // How this program really pays, plan included: a Free plan's unsaved default is a CSV, which can pay anyone.
    const partnerEnv = aff.env_mode === "test" ? "test" : "live";
    const payingMode =
      ports.payouts.platformRails && !portalPayoutSettings.saved && portalPayoutSettings.executionMode === "cloud_auto_payout"
        ? (
            await service.resolvePayoutSettings(db, aff.org_id, aff.program_id, {
              ctx: await tenantContextForOrg(ports, c.req.raw, ctx, aff.org_id, partnerEnv),
              programMinPayoutMinor: program?.min_payout_minor ?? null,
            })
          ).executionMode
        : portalPayoutSettings.executionMode;
    const methodNotSupported = platformCannotPay(ports.payouts, { executionMode: payingMode, envMode: partnerEnv, rail: effectivePayoutMethod });
    // Honest "next payout": only a date when this partner will actually be included in that run.
    const scheduledRunAt = nextScheduledPayoutAt(payoutFrequency, nowMe, portalPayoutSettings.scheduleDayOfMonth);
    const payableNow = Number((balance as { payable_minor?: number } | null)?.payable_minor ?? 0);
    const nextPayoutBlockedBy: string[] = [];
    if (payoutFrequency === "manual") nextPayoutBlockedBy.push("manual_schedule");
    // A scheduled run pays from the program's minimum up; whoever left takes out less than that by asking.
    if (payableNow < portalPayoutSettings.minPayoutMinor || payableNow <= 0) nextPayoutBlockedBy.push("below_minimum");
    if (portalPayoutSettings.requireVerifiedTaxForm && !taxCurrentlyVerified) {
      nextPayoutBlockedBy.push(
        taxExpired
          ? "tax_form_expired"
          : taxRow?.status === "pending_review"
            ? "tax_form_pending_review"
            : taxRow?.status === "rejected"
              ? "tax_form_rejected"
              : "tax_form_missing",
      );
    }
    if (!decryptedPayoutDetails) nextPayoutBlockedBy.push("no_payout_method");
    else if (methodNotSupported) nextPayoutBlockedBy.push("payout_method_not_supported");
    else if (stripeOnboardingComplete === false) nextPayoutBlockedBy.push("stripe_onboarding_incomplete");
    const coolingRef = scheduledRunAt ?? nowMe;
    if (aff.payout_updated_at != null && coolingRef - aff.payout_updated_at < 86_400_000) nextPayoutBlockedBy.push("cooling_period");
    // Rails this brand/deployment can actually pay (manual payouts: anything the brand pays by hand).
    const portalStripeApp = await service.resolveProgramStripeApp(db, aff.org_id, aff.program_id, aff.env_mode === "test" ? "test" : "live", false);
    const acceptedPayoutMethods = (
      await describeAcceptedPayoutMethods(db, aff.org_id, aff.program_id, payingMode, {
        stripePlatformKey: Boolean(bindings.STRIPE_PLATFORM_KEY || bindings.STRIPE_API_KEY),
        stripeApp: portalStripeApp?.status === "active",
      })
    ).filter((rail) => !platformCannotPay(ports.payouts, { executionMode: payingMode, envMode: partnerEnv, rail }));
    // A team member works on the partner's links and content; the owner's tax profile, withdrawal
    // requests and where the money goes stay with the owner.
    const ownerOnlyHidden = Boolean(portalAuth.claims.teamMemberId);
    return c.json({
      viewer,
      unreadMessages,
      affiliate: {
        id: aff.id,
        program_id: aff.program_id,
        displayName: aff.display_name,
        display_name: aff.display_name,
        referralHandle: aff.referral_handle,
        referral_handle: aff.referral_handle,
        email: aff.email,
        status: aff.status,
        preferredLocale: normalizeLocale(aff.preferred_locale ?? portalGuard?.default_locale),
        group_id: aff.group_id,
        groupName: groupRow?.name ?? "Standard Partners",
        // null when the program has no active commission rule (never an invented default).
        commissionRatePct: selectedRule ? (selectedRule.initialRateBps ?? 0) / 100 : null,
        calcType: selectedRule?.calcType ?? null,
        flatAmountMinor: selectedRule?.flatAmountMinor ?? 0,
        recurrenceMode: selectedRule?.recurrenceMode ?? null,
        commissionTerms,
        commissionSummary,
        // The partner's own status context: when they applied, and the brand's note while paused.
        appliedAt: aff.created_at ?? null,
        pausedAt: aff.status === "paused" ? ((aff as { paused_at?: number | null }).paused_at ?? null) : null,
        statusReason: aff.status === "paused" ? (aff.rejection_reason ?? null) : null,
        // The partner left the program themselves (they may still set up payouts and withdraw).
        leftProgram: aff.status === "paused" && isPartnerWhoLeftProgram(aff as { left_program_at?: number | null }),
        // Slug of the partner's default short link when it exists (null otherwise).
        defaultShortLinkSlug,
        clicksTotal: clicksRow?.total_clicks ?? 0,
        payoutMethodType: effectivePayoutMethod,
        payout_method_type: effectivePayoutMethod,
        hasPayoutDetails: Boolean(decryptedPayoutDetails),
        has_payout_details: Boolean(decryptedPayoutDetails),
        // null when the payout method isn't Stripe or readiness is unknown.
        stripeOnboardingComplete,
        payoutDestinationMasked: ownerOnlyHidden ? null : maskedPayoutDest,
        payout_destination_masked: ownerOnlyHidden ? null : maskedPayoutDest,
        payout_details_encrypted: null,
      },
      program: {
        id: program?.id,
        slug: program?.slug,
        name: program?.name,
        primaryLandingUrl: program?.primary_landing_url,
        primary_landing_url: program?.primary_landing_url,
        // Partners share only links to the program's own site: the portal offers no short links.
        siteLinksOnly: program?.site_links_only === 1,
        currency: program?.currency ?? "USD",
        // The minimum actually enforced when a partner requests a payout.
        minPayoutMinor: effectiveMinPayoutMinor,
        // The partner's own hold: their group's override when set, otherwise the program's.
        holdWindowDays:
          program?.hold_window_days == null
            ? null
            : await new OpenFiliateService(options.getBindings(c.req.raw), options.getPorts(c.req.raw)).holdDaysFor(
                db,
                aff.org_id,
                program.hold_window_days,
                aff.id,
              ),
        cookieWindowDays: program?.cookie_window_days ?? null,
        payoutSchedule: {
          frequency: payoutFrequency,
          dayOfMonth: payoutFrequency === "monthly_1st" ? portalPayoutSettings.scheduleDayOfMonth : null,
          // null whenever something below would leave this partner out of the next run.
          nextPayoutAt: nextPayoutBlockedBy.length === 0 ? scheduledRunAt : null,
          nextScheduledRunAt: scheduledRunAt,
          nextPayoutBlockedBy,
          requiresVerifiedTaxForm: portalPayoutSettings.requireVerifiedTaxForm,
        },
        acceptedPayoutMethods,
        mlmEnabled: program?.mlm_enabled === 1,
        mlm_enabled: program?.mlm_enabled ?? 0,
        mlm_tier2_rate_bps: program?.mlm_tier2_rate_bps ?? 0,
        branding_json: program?.branding_json ?? "{}",
        defaultLocale: normalizeLocale(portalGuard?.default_locale),
        i18nOverrides: parseCustomI18nOverridesJson(portalGuard?.i18n_overrides_json),
        theme: generateBrandThemeTokens(branding.primaryColor ?? "#5b6f00"),
      },
      joinedPrograms,
      /** Last 30 days; `domain: null` means no referrer (direct, apps, email, private browsing). */
      topSources,
      totals: {
        clicks: clicksRow?.total_clicks ?? 0,
        conversions: portalTotals?.conversions ?? 0,
        commissions: portalTotals?.commissions ?? 0,
        payouts: portalTotals?.payouts ?? 0,
      },
      emailVerified: Boolean(emailVerifiedAt),
      balance: balance ?? { pending_minor: 0, payable_minor: 0, locked_minor: 0, lifetime_paid_minor: 0, currency: program?.currency ?? "USD" },
      coupons: partnerVisibleRows(coupons),
      links,
      conversions: recentConversions,
      payoutItems,
      payoutRequests: ownerOnlyHidden ? [] : payoutRequests,
      bonuses,
      campaigns,
      deliverables,
      deals: partnerVisibleRows(deals),
      taxProfile: ownerOnlyHidden
        ? null
        : (() => {
            const safe = taxProfileForSession(taxProfile as Record<string, unknown> | null, portalAuth.claims);
            return safe ? { ...safe, ...(taxExpired ? { status: "expired", is_expired: true } : { is_expired: false }) } : null;
          })(),
      trialFunnel,
      funnel,
      creatives,
      announcements,
      recentCommissions,
      nextReleaseAt,
      subAffiliates,
      // Also at the top level, where both portals read it (`affiliate.stripeOnboardingComplete` stays).
      stripeOnboardingComplete,
    });
  });

  app.get("/portal/api/i18n", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programLookup = c.req.query("programId") || c.req.query("program") || "";
    let defaultLocale = CORE_LOCALE_CONFIG.defaultLocale;
    let i18nOverrides = {};
    const hasScopedOrg =
      Boolean(c.req.header("X-OpenFiliate-Org")) ||
      !isDefaultSharedOrg(ctx.orgId);
    if (programLookup) {
      const pRow = await resolvePortalProgramRef(db, programLookup, { orgId: ctx.orgId, hasScopedOrg }).catch(() => null);
      if (pRow?.id) {
        const gRow = await db
          .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?")
          .bind(pRow.id)
          .first<{ default_locale?: string | null; i18n_overrides_json?: string | null }>()
          .catch(() => null);
        if (gRow?.default_locale) defaultLocale = normalizeLocale(gRow.default_locale);
        i18nOverrides = parseCustomI18nOverridesJson(gRow?.i18n_overrides_json);
      }
    } else {
      // No program named: one brand's language and wording must not show on another brand's page.
      const pRow = (await pickProgram(db, ctx.orgId).catch(() => null))?.program ?? null;
      if (pRow?.id) {
        const gRow = await db
          .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ?")
          .bind(pRow.id)
          .first<{ default_locale?: string | null; i18n_overrides_json?: string | null }>()
          .catch(() => null);
        if (gRow?.default_locale) defaultLocale = normalizeLocale(gRow.default_locale);
        i18nOverrides = parseCustomI18nOverridesJson(gRow?.i18n_overrides_json);
      }
    }
    const resolved = resolveRequestLocale(c.req.raw, defaultLocale);
    const { bindings: i18nBindings } = await initRequest(c.req.raw);
    return c.json({
      config: CORE_LOCALE_CONFIG,
      locales: getEnabledLocales(),
      activeLocale: resolved.locale,
      defaultLocale,
      i18nOverrides,
      googleOAuthEnabled: Boolean(i18nBindings.GOOGLE_CLIENT_ID?.trim() && i18nBindings.GOOGLE_CLIENT_SECRET?.trim()),
    });
  });

  app.patch("/portal/api/me", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const portalAuth = await authenticatePortalAffiliate(c, db, secretRes.secret);
    if (!portalAuth.ok) {
      return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    }
    const body = (await c.req.json().catch(() => ({}))) as { displayName?: string; preferredLocale?: string };
    if (typeof body.displayName === "string" && body.displayName.trim() !== portalAuth.affiliate.display_name) {
      const nameError = partnerDisplayNameError(body.displayName);
      if (nameError) return c.json(validationErrorBody([{ field: "displayName", message: nameError }]), 400);
    }
    const nextName = typeof body.displayName === "string" && body.displayName.trim() ? body.displayName.trim().slice(0, 120) : portalAuth.affiliate.display_name;
    const nextLocale = body.preferredLocale !== undefined ? normalizeLocale(body.preferredLocale) : normalizeLocale(portalAuth.affiliate.preferred_locale);
    await db
      .prepare("UPDATE affiliates SET display_name = ?, preferred_locale = ? WHERE id = ? AND org_id = ?")
      .bind(nextName, nextLocale, portalAuth.affiliate.id, portalAuth.affiliate.org_id)
      .run();
    return c.json({
      ok: true,
      affiliate: {
        id: portalAuth.affiliate.id,
        displayName: nextName,
        preferredLocale: nextLocale,
      },
    });
  });

  app.patch("/portal/api/locale", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) {
      return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    }
    const signingSecret = secretRes.secret;
    const portalAuth = await authenticatePortalAffiliate(c, db, signingSecret, { allowPausedRead: true });
    if (!portalAuth.ok) {
      return c.json({ error: { code: portalAuth.code, message: portalAuth.message } }, portalAuth.status);
    }
    const body = (await c.req.json().catch(() => ({}))) as { locale?: string };
    const nextLocale = normalizeLocale(body.locale);
    // A team member's (or a brand preview's) language choice stays in their browser; emails keep the partner's language.
    if (portalAuth.claims.teamMemberId || portalAuth.claims.impersonatedBy) return c.json({ ok: true, locale: nextLocale });
    await db
      // Sibling memberships under the same address are only touched once this session's email is
      // verified; an unverified sign-up must not change another person's accounts.
      .prepare(
        "UPDATE affiliates SET preferred_locale = ? WHERE +org_id = ? AND (id = ? OR (LOWER(email) = LOWER(?) AND ? IS NOT NULL))",
      )
      .bind(
        nextLocale,
        portalAuth.affiliate.org_id,
        portalAuth.affiliate.id,
        portalAuth.affiliate.email,
        (portalAuth.affiliate as { email_verified_at?: number | null }).email_verified_at ?? null,
      )
      .run();
    return c.json({ ok: true, locale: nextLocale });
  });

  // =========================================================================
  // 7. REMOTE MCP SERVER (Streamable HTTP 2025-11-25 / 2025-06-18 / 2025-03-26) & AGENT SKILLS DISCOVERY
  // =========================================================================

  const mcpCorsExposeHeaders = "Mcp-Session-Id, MCP-Protocol-Version, WWW-Authenticate";

  for (const skillsIndexPath of ["/.well-known/agent-skills/index.json", "/.well-known/skills/index.json"] as const) {
    app.get(skillsIndexPath, async (c) => {
      const origin = new URL(c.req.url).origin;
      const prefix = skillsIndexPath.startsWith("/.well-known/skills/") ? "/.well-known/skills" : "/.well-known/agent-skills";
      const indexPayload = await buildAgentSkillsDiscoveryIndex(
        origin,
        { apiOrigin: origin, docsOrigin: `${origin}/docs`, trackingOrigin: origin, shortOrigin: origin },
        prefix,
      );
      c.header("Access-Control-Allow-Origin", "*");
      c.header("Cache-Control", "public, max-age=1800");
      return c.json(indexPayload);
    });
  }

  for (const skillRoute of [
    "/.well-known/agent-skills/:skillName/SKILL.md",
    "/.well-known/skills/:skillName/SKILL.md",
    "/skills/:skillName/SKILL.md",
  ] as const) {
    app.get(skillRoute, (c) => {
      const skill = getAgentSkillByName(c.req.param("skillName"));
      if (!skill) return c.json({ error: { code: "skill_not_found", message: "Unknown Agent Skill" } }, 404);
      const origin = new URL(c.req.url).origin;
      const md = skill.renderSkillMarkdown({
        apiOrigin: origin,
        docsOrigin: `${origin}/docs`,
        trackingOrigin: origin,
        shortOrigin: origin,
      });
      return new Response(md, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=1800",
        },
      });
    });
  }

  // MCP discovery before connecting (SEP-2127): a server card at `<mcp-url>/server-card` for each
  // server, listed by the domain's AI Catalog. The older `/.well-known/mcp*.json` paths serve the
  // brand server's card too, for clients that learned them earlier.
  const discoveryCtx = (origin: string) => ({ apiOrigin: origin, docsOrigin: `${origin}/docs`, trackingOrigin: origin, shortOrigin: origin });
  const serveDiscoveryJson = (body: Record<string, unknown>, mediaType: string) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: {
        "Content-Type": `${mediaType}; charset=utf-8`,
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=1800",
      },
    });
  for (const cardPath of ["/v1/mcp/server-card", "/mcp/server-card", "/.well-known/mcp/server-card.json", "/.well-known/mcp.json"] as const) {
    app.get(cardPath, (c) => serveDiscoveryJson(buildMcpServerCardJson(discoveryCtx(new URL(c.req.url).origin)), MCP_SERVER_CARD_MEDIA_TYPE));
  }
  app.get("/portal/mcp/server-card", (c) =>
    serveDiscoveryJson(buildPartnerMcpServerCardJson(discoveryCtx(new URL(c.req.url).origin)), MCP_SERVER_CARD_MEDIA_TYPE),
  );
  // The API root: a public map of where everything is, for agents that start from the base URL
  // (RFC 8631 Link relations in the headers, the same links in the body).
  for (const rootPath of ["/v1", "/v1/"] as const) {
    app.get(rootPath, (c) => {
      const origin = new URL(c.req.url).origin;
      const cloud = /^https:\/\/app\.openfiliate\.com$/.test(origin);
      const docs = cloud ? "https://docs.openfiliate.com" : `${origin}/docs`;
      const links = {
        openapi: `${origin}/openapi.json`,
        docs: cloud ? `${docs}/api-reference` : docs,
        llmsTxt: `${docs}/llms.txt`,
        errors: `${PUBLIC_ERRORS_DOC_URL}`,
        whoami: `${origin}/v1/whoami`,
        mcp: `${origin}/v1/mcp`,
        mcpServerCard: `${origin}/v1/mcp/server-card`,
        partnerMcp: `${origin}/portal/mcp`,
        ...(cloud
          ? {
              oauthProtectedResource: `${origin}/.well-known/oauth-protected-resource/v1`,
              apiCatalog: `${origin}/.well-known/api-catalog`,
              status: "https://status.openfiliate.com/",
            }
          : {}),
      };
      c.header(
        "Link",
        [
          `<${links.openapi}>; rel="service-desc"; type="application/vnd.oai.openapi+json"`,
          `<${links.docs}>; rel="service-doc"`,
          `<${links.llmsTxt}>; rel="describedby"; type="text/plain"`,
          ...(cloud ? [`<${links.status}>; rel="status"`, `<${links.apiCatalog}>; rel="api-catalog"`] : []),
        ].join(", "),
      );
      c.header("Access-Control-Allow-Origin", "*");
      c.header("Cache-Control", "public, max-age=3600");
      return c.json({
        object: "api_root",
        name: "OpenFiliate API",
        version: "v1",
        authentication:
          "Send `Authorization: Bearer <key>`: a secret key (`of_sk_test_…` / `of_sk_live_…`, server only) or an OAuth access token. GET /v1/whoami shows what a credential can do.",
        conventions: "Amounts are integer minor units (4900 = $49.00). Errors are `{ error: { code, message, doc_url, request_id } }` (or RFC 9457 problem details with `Accept: application/problem+json`). Send `Idempotency-Key` on creates.",
        links,
      });
    });
  }
  app.get("/.well-known/ai-catalog.json", (c) => serveDiscoveryJson(buildAiCatalogJson(discoveryCtx(new URL(c.req.url).origin)), AI_CATALOG_MEDIA_TYPE));

  for (const mcpPath of ["/mcp", "/v1/mcp"] as const) {
    app.options(mcpPath, (c) => {
      c.header("Access-Control-Allow-Origin", c.req.header("Origin") || "*");
      c.header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      c.header(
        "Access-Control-Allow-Headers",
        "Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Mcp-Method, Mcp-Name, X-OpenFiliate-Org, X-OpenFiliate-Env",
      );
      c.header("Access-Control-Expose-Headers", mcpCorsExposeHeaders);
      return c.body(null, 204);
    });

    app.get(mcpPath, async (c) => {
      const { ctx, db, bindings } = await initRequest(c.req.raw);
      const origin = new URL(c.req.url).origin;
      c.header("Access-Control-Expose-Headers", mcpCorsExposeHeaders);
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      if (!secretRes.ok) {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: secretRes.message } }, secretRes.status);
      }
      const authRes = await authenticateMerchantRequest({
        request: c.req.raw,
        db,
        orgId: ctx.orgId,
        signingSecret: secretRes.secret,
        externalAuthVerifier: options.externalAuthVerifier,
        isDefaultSharedOrg,
      });
      if (!authRes.ok) {
        if (authRes.status === 401) {
          c.header(
            "WWW-Authenticate",
            `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${mcpPath === "/mcp" ? "/mcp" : ""}", scope="${MCP_DEFAULT_CHALLENGE_SCOPE}"`,
          );
        }
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: authRes.message } }, authRes.status);
      }
      const sessId = c.req.header("Mcp-Session-Id") || createId("ses");
      const negotiatedVer = negotiateMcpProtocolVersion(c.req.header("MCP-Protocol-Version"));
      c.header("Mcp-Session-Id", sessId);
      c.header("MCP-Protocol-Version", negotiatedVer);
      const accept = c.req.header("Accept") ?? "";
      if (accept.includes("text/event-stream")) {
        // Streamable HTTP: this server does not open a server-to-client stream on GET, so it says
        // so with 405 (clients then use POST). Sending the legacy HTTP+SSE "endpoint" event here
        // would push clients onto the deprecated transport.
        c.header("Allow", "POST, DELETE");
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32000, message: "This MCP server does not offer a GET event stream. Send JSON-RPC requests with POST." },
          },
          405,
        );
      }
      return c.json({
        protocolVersion: negotiatedVer,
        supportedProtocolVersions: ALL_MCP_PROTOCOL_VERSIONS,
        serverInfo: { name: MCP_SERVER_INFO.name, version: MCP_SERVER_INFO.version },
        transport: "streamable-http",
        sessionId: sessId,
      });
    });

    app.delete(mcpPath, async (c) => {
      const { ctx, db, bindings } = await initRequest(c.req.raw);
      const origin = new URL(c.req.url).origin;
      c.header("Access-Control-Expose-Headers", mcpCorsExposeHeaders);
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      if (!secretRes.ok) {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: secretRes.message } }, secretRes.status);
      }
      const authRes = await authenticateMerchantRequest({
        request: c.req.raw,
        db,
        orgId: ctx.orgId,
        signingSecret: secretRes.secret,
        externalAuthVerifier: options.externalAuthVerifier,
        isDefaultSharedOrg,
      });
      if (!authRes.ok) {
        if (authRes.status === 401) {
          c.header(
            "WWW-Authenticate",
            `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${mcpPath === "/mcp" ? "/mcp" : ""}", scope="${MCP_DEFAULT_CHALLENGE_SCOPE}"`,
          );
        }
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: authRes.message } }, authRes.status);
      }
      return c.json({ terminated: true, sessionId: c.req.header("Mcp-Session-Id") ?? null });
    });

    app.post(mcpPath, async (c) => {
      const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
      const origin = new URL(c.req.url).origin;
      c.header("Access-Control-Expose-Headers", mcpCorsExposeHeaders);
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      if (!secretRes.ok) {
        return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: secretRes.message } }, secretRes.status);
      }
      let rawJson: unknown;
      try {
        // Read from a copy: the sign-in check below reads the body too, for the program a tool call names.
        rawJson = await c.req.raw.clone().json();
      } catch {
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error: request body must be valid JSON-RPC 2.0 JSON" },
          },
          400,
        );
      }
      if (!rawJson || (typeof rawJson !== "object" && !Array.isArray(rawJson))) {
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Invalid Request: expected JSON-RPC 2.0 object or batch array" },
          },
          400,
        );
      }
      const isBatch = Array.isArray(rawJson);
      const rawItems: unknown[] = isBatch ? (rawJson as unknown[]) : [rawJson];
      // Structurally invalid items (null, non-objects, missing or non-string `method`) get a
      // per-item JSON-RPC "Invalid Request" (-32600) instead of crashing the whole batch with a 500.
      const invalidItemErrors: Array<Record<string, unknown>> = [];
      const rpcItems: McpJsonRpcRequest[] = [];
      for (const item of rawItems) {
        if (
          !item ||
          typeof item !== "object" ||
          Array.isArray(item) ||
          typeof (item as { method?: unknown }).method !== "string"
        ) {
          const itemId = item && typeof item === "object" && "id" in item ? ((item as { id?: unknown }).id ?? null) : null;
          invalidItemErrors.push({ jsonrpc: "2.0", id: itemId, error: { code: -32600, message: "Invalid Request: expected an object with a string 'method'" } });
          continue;
        }
        rpcItems.push(item as McpJsonRpcRequest);
      }
      if (rpcItems.length === 0 && invalidItemErrors.length > 0) {
        return c.json(isBatch ? invalidItemErrors : invalidItemErrors[0]!, 400);
      }
      if (rpcItems.length === 0 || rpcItems.length > 20) {
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: rpcItems.length === 0 ? "Invalid empty JSON-RPC batch" : "JSON-RPC batch exceeds 20-request maximum",
            },
          },
          400,
        );
      }

      // Protocol era (see mcp-protocol.ts): the stateless 2026-07-28 revision is validated here,
      // before anything runs; legacy (initialize-based) traffic is served exactly as before.
      const headerVersion = c.req.header("MCP-Protocol-Version") ?? null;
      const modern = rpcItems.some((r) => isModernMcpRequest(r, headerVersion));
      const rpcCode = (code: number) => (modern ? modernMcpErrorCode(code) : code);
      if (modern) {
        if (isBatch || invalidItemErrors.length > 0) {
          return c.json(
            { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request: protocol 2026-07-28 takes one JSON-RPC request per POST (no batches)." } },
            400,
          );
        }
        if (rpcItems[0]!.id !== undefined) {
          const rejected = checkModernMcpRequest(rpcItems[0]!, c.req.raw.headers);
          if (rejected) return c.json(rejected.body, rejected.status);
        }
      }

      const authRes = await authenticateMerchantRequest({
        request: c.req.raw,
        db,
        orgId: ctx.orgId,
        signingSecret: secretRes.secret,
        externalAuthVerifier: options.externalAuthVerifier,
        isDefaultSharedOrg,
      });
      if (!authRes.ok) {
        if (authRes.status === 401) {
          c.header(
            "WWW-Authenticate",
            `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${mcpPath === "/mcp" ? "/mcp" : ""}", scope="${MCP_DEFAULT_CHALLENGE_SCOPE}"`,
          );
        }
        return c.json(
          { jsonrpc: "2.0", id: rpcItems[0]?.id ?? null, error: { code: rpcCode(-32001), message: authRes.message } },
          authRes.status,
        );
      }
      requestActors.set(c.req.raw, authRes.actor);
      const authedCtx: TenantContext = {
        ...ctx,
        orgId: authRes.actor.orgId || ctx.orgId,
        envMode: authRes.actor.envMode ?? ctx.envMode,
        actorType: authRes.actor.actorType,
        actorId: authRes.actor.actorId,
        restrictedProgramId: authRes.actor.programId ?? null,
      };

      const reqHeaderVer = c.req.header("MCP-Protocol-Version");
      if (modern) {
        // Stateless: no session id is minted or echoed.
        if (rpcItems[0]!.id === undefined) return c.body(null, 202);
        c.header("MCP-Protocol-Version", declaredMcpVersion(rpcItems[0]!) ?? reqHeaderVer ?? MODERN_MCP_PROTOCOL_VERSIONS[0]);
      } else {
        const sessId = c.req.header("Mcp-Session-Id") || createId("ses");
        // MCP transport spec: a malformed protocol version header is rejected with 400. (Newer,
        // well-formed date versions are negotiated down to the newest version this server speaks.)
        if (reqHeaderVer && !/^\d{4}-\d{2}-\d{2}$/.test(reqHeaderVer.trim())) {
          return c.json(
            {
              jsonrpc: "2.0",
              id: null,
              error: {
                code: -32600,
                message: `Unsupported MCP-Protocol-Version '${reqHeaderVer.slice(0, 40)}'`,
                data: { supported: [...ALL_MCP_PROTOCOL_VERSIONS] },
              },
            },
            400,
          );
        }
        c.header("Mcp-Session-Id", sessId);
        if (reqHeaderVer) {
          c.header("MCP-Protocol-Version", negotiateMcpProtocolVersion(reqHeaderVer));
        }
      }
      // Step-up (MCP authorization, RFC 6750 insufficient_scope): name the permission that is
      // missing so an OAuth client can ask the user for it and retry.
      const stepUpChallenge = (scope: string) =>
        `Bearer error="insufficient_scope", scope="${scope}", resource_metadata="${origin}/.well-known/oauth-protected-resource${mcpPath === "/mcp" ? "/mcp" : ""}", error_description="This call needs the ${scope} permission"`;

      const results: Array<Record<string, unknown>> = [...invalidItemErrors];
      let checkedMutateQuota = false;
      let mutateQuotaAllowed = true;
      let mutateQuotaReason = "Workspace is read-only";

      for (const rpcReq of rpcItems) {
        // Enforce EVERY required RBAC permission & API key scope per individual JSON-RPC item (no batch overwrite!)
        const reqPerms = resolveMcpRequiredPermissions(rpcReq);
        const missingPerm = reqPerms.find((p) => !hasActorPermission(authRes.actor, p));
        if (missingPerm) {
          const errPayload = {
            jsonrpc: "2.0",
            id: rpcReq.id ?? null,
            error: {
              code: rpcCode(-32003),
              message: `Forbidden: this key or token doesn't have the '${missingPerm}' permission this call needs. Reconnect with a token (or key) that includes '${missingPerm}', or ask a workspace owner to do it.`,
              data: { code: "insufficient_scope", requiredScope: missingPerm },
            },
          };
          if (!isBatch) {
            c.header("WWW-Authenticate", stepUpChallenge(missingPerm));
            return c.json(errPayload, 403);
          }
          results.push(errPayload);
          continue;
        }

        if (rpcReq.method === "tools/call" && MUTATING_MCP_TOOLS.has(String(rpcReq.params?.name ?? ""))) {
          if (!checkedMutateQuota) {
            const wsGate = await ports.quota.check(authedCtx, "mutate_workspace");
            checkedMutateQuota = true;
            mutateQuotaAllowed = wsGate.allowed;
            if (wsGate.reason) mutateQuotaReason = wsGate.reason;
          }
          if (!mutateQuotaAllowed) {
            const quotaErr = {
              jsonrpc: "2.0",
              id: rpcReq.id ?? null,
              error: { code: rpcCode(-32002), message: mutateQuotaReason },
            };
            if (!isBatch) {
              return c.json(quotaErr, 403);
            }
            results.push(quotaErr);
            continue;
          }
        }

        if (authRes.actor.programId && rpcReq.method === "tools/call") {
          const argProgId =
            rpcReq.params?.arguments && typeof rpcReq.params.arguments === "object"
              ? ((rpcReq.params.arguments as Record<string, unknown>).programId as string | undefined)
              : undefined;
          if (argProgId && argProgId !== authRes.actor.programId) {
            if (!isBatch) {
              return c.json(
                {
                  jsonrpc: "2.0",
                  id: rpcReq.id ?? null,
                  error: { code: rpcCode(-32003), message: `OAuth token or key is restricted to program '${authRes.actor.programId}'` },
                },
                403,
              );
            }
            results.push({
              jsonrpc: "2.0",
              id: rpcReq.id ?? null,
              error: { code: rpcCode(-32003), message: `OAuth token or key is restricted to program '${authRes.actor.programId}'` },
            });
            continue;
          }
        }
        const rpcRes = await handleMcpRequest(rpcReq, db, authedCtx, service, origin, ports, authRes.actor, {
          request: c.req.raw,
          validateShortLinkDestination: options.validateShortLinkDestination,
        });
        if (modern) {
          const modernRes = toModernMcpResponse(rpcReq.method, rpcRes, MCP_SERVER_INFO, mcpCachePolicy, rpcReq.params);
          return c.json(modernRes, modernMcpHttpStatus(modernRes));
        }
        if (rpcReq.id !== undefined) {
          results.push(rpcRes);
        }
      }

      if (results.length === 0) {
        return c.body(null, 202);
      }
      return c.json(isBatch ? results : results[0]);
    });
  }

  return app;
}

/**
 * The payout methods a partner can choose that this brand can actually pay. Bank, PayPal and Wise can
 * always be paid (by API when credentials are saved, otherwise from the payout file); USDC only when the
 * program pays in US dollars (there is no exchange rate source for the rest); Stripe needs a Stripe key (the program's own or the host's platform key) to onboard and pay.
 */
export async function describeAcceptedPayoutMethods(
  db: D1Database,
  orgId: string,
  programId: string,
  _executionMode: string,
  /** `stripeApp`: the brand's Stripe App pays this program (OpenFiliate Cloud), no key saved needed. */
  opts: { stripePlatformKey?: boolean; stripeApp?: boolean } = {},
): Promise<string[]> {
  const [cfg, program] = await Promise.all([
    db
      .prepare("SELECT stripe_secret_key_enc FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
      .bind(programId, orgId)
      .first<{ stripe_secret_key_enc: string | null }>()
      .catch(() => null),
    db.prepare("SELECT currency FROM programs WHERE id = ? AND org_id = ?").bind(programId, orgId).first<{ currency: string | null }>(),
  ]);
  const programStripe = Boolean(cfg?.stripe_secret_key_enc) || Boolean(opts.stripeApp);
  const methods = ["paypal", "wise", "ach", "wire"];
  if ((program?.currency ?? "USD").toUpperCase() === "USD") methods.push("crypto_usdc");
  if (programStripe || opts.stripePlatformKey) methods.unshift("stripe_connect");
  if (programStripe) methods.push("stripe_customer_credit");
  return methods;
}

/**
 * Whether a program can actually pay partners, and if not, what is missing. Used by setup status
 * and by the payout settings response so the console doesn't have to guess.
 */
export async function describePayoutSetup(
  db: D1Database,
  orgId: string,
  programId: string,
  /** `stripeApp`: the brand's Stripe App can pay this program (OpenFiliate Cloud). */
  opts: { stripeApp?: boolean } = {},
): Promise<{ configured: boolean; mode: string | null; reason: string | null }> {
  const cfg = await db
    .prepare(
      "SELECT execution_mode, stripe_secret_key_enc, wise_api_token_enc, paypal_client_secret_enc FROM payout_rail_configs WHERE program_id = ? AND org_id = ?",
    )
    .bind(programId, orgId)
    .first<{ execution_mode: string; stripe_secret_key_enc: string | null; wise_api_token_enc: string | null; paypal_client_secret_enc: string | null }>()
    .catch(() => null);
  if (!cfg) return { configured: false, mode: null, reason: "Choose how partners get paid in Payouts settings." };
  if (cfg.execution_mode === "manual_export" || cfg.execution_mode === "cloud_auto_payout") {
    return { configured: true, mode: cfg.execution_mode, reason: null };
  }
  const hasProvider = Boolean(cfg.stripe_secret_key_enc || cfg.wise_api_token_enc || cfg.paypal_client_secret_enc || opts.stripeApp);
  return hasProvider
    ? { configured: true, mode: cfg.execution_mode, reason: null }
    : { configured: false, mode: cfg.execution_mode, reason: "Add your Stripe, Wise or PayPal credentials in Payouts settings." };
}
