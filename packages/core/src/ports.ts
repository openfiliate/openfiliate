import type { D1Database } from "@cloudflare/workers-types";
import type { EnvMode } from "./attribution.js";
import type { FraudEvaluationInput, FraudEvaluationResult } from "./fraud.js";

/**
 * The 7 Core Dependency Inversion Ports (Doc 02 Section 2.1).
 * OSS `apps/self-host` binds SingleTenant* adapters;
 * Cloud `openfiliate-cloud` binds MultiTenantCloud* adapters with zero fork drift!
 */

export interface TenantContext {
  orgId: string;
  cellId: string;
  envMode: EnvMode;
  planTier: "self_hosted" | "starter" | "pro" | "scale" | "enterprise" | "oss_unlimited";
  billingStatus: "active" | "past_due_grace" | "past_due_restricted" | "suspended" | "canceled";
  actorType?: "merchant_user" | "api_key" | "affiliate_user" | "system_workflow" | "bootstrap_open";
  actorId?: string;
  restrictedProgramId?: string | null;
  /**
   * The host has turned off this workspace's visitor-facing redirects (referral short links), for
   * example a trial workspace nobody has claimed yet: the API still works, but its links answer 404
   * instead of sending visitors anywhere. Self-hosted deployments never set it.
   */
  visitorSurfacesDisabled?: boolean;
}

/**
 * Context for work the platform does on its own (maturation sweeps, provider webhooks) rather
 * than for an authenticated caller. It carries no deployment-specific cell or plan: hosts that
 * need those resolve them from `orgId` themselves.
 */
export function systemTenantContext(orgId: string, envMode: EnvMode, actorId = "system"): TenantContext {
  return {
    orgId,
    cellId: "system",
    envMode,
    planTier: "self_hosted",
    billingStatus: "active",
    actorType: "system_workflow",
    actorId,
  };
}

export interface TenantContextPort {
  resolveFromRequest(request: Request): Promise<TenantContext>;
  getDataDb(ctx: TenantContext): D1Database;
}

export interface DomainProvisionResult {
  hostname: string;
  cfCustomHostnameId: string | null;
  /** "active" = the domain reaches us and its certificate is issued. */
  status: "pending" | "active" | "failed";
  sslStatus: string;
  /** Whether the domain reaches us, whatever the state of its certificate (for example while it is renewed). */
  hostnameActive?: boolean;
  cnameTarget: string;
  txtVerification?: { name: string; value: string };
  caaDiagnostic?: string | null;
}

export interface DomainProvisionerPort {
  provisionHostname(input: {
    orgId: string;
    hostname: string;
    role: "portal" | "short_link" | "tracking_cname" | "unified";
    programId?: string | null;
  }): Promise<DomainProvisionResult>;
  checkStatus(cfCustomHostnameId: string, hostname: string): Promise<DomainProvisionResult>;
  deleteHostname(cfCustomHostnameId: string | null, hostname: string): Promise<void>;
}

export interface TransactionalEmailMessage {
  orgId: string;
  /**
   * The program (brand) the email is about. Partner emails always name it: the host picks the sender
   * address by it, and the partner's opt-outs are kept per program.
   */
  programId?: string | null;
  template: string;
  to: string;
  fromName: string;
  fromAddress?: string;
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  /** Extra mail headers, e.g. `List-Unsubscribe` / `List-Unsubscribe-Post` (RFC 8058). */
  headers?: Record<string, string>;
  /**
   * Secrets (e.g. a sign-in token) that are delivered to the recipient but must never be written to
   * the stored delivery log. Each value (and its URL-encoded form) is replaced with `[redacted]`.
   */
  redactInLog?: string[];
  /**
   * Names this one email (at most 256 characters). A host whose provider supports it sends an email with the same
   * key only once, so trying again after a timeout can't deliver it twice.
   */
  idempotencyKey?: string;
}

/** Returns a copy of `text` with every secret (raw or URL-encoded) replaced by `[redacted]`. */
/**
 * Emails that carry a working one-time link (sign-in, password reset, email check, invitation, account
 * confirmation). Their bodies are never written to the email log: a database read or backup must not
 * hand out account access. Subject, recipient and status are still logged.
 */
export const ONE_TIME_LINK_EMAIL_TEMPLATE = /(password_reset|magic_link|verify_email|verification|claim|invit|confirm|setup_token|login_code|otp)/i;

export const EMAIL_BODY_NOT_STORED = "[Not stored: this email contains a one-time link.]";

/** The body as it may be stored in the email log. */
export function emailBodyForLog(template: string, body: string, secrets: readonly string[] | undefined): string {
  if (ONE_TIME_LINK_EMAIL_TEMPLATE.test(template)) return EMAIL_BODY_NOT_STORED;
  return redactEmailLogSecrets(body, secrets);
}

export function redactEmailLogSecrets(text: string, secrets: readonly string[] | undefined): string {
  if (!secrets || secrets.length === 0) return text;
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 8) continue;
    for (const form of new Set([s, encodeURIComponent(s)])) out = out.split(form).join("[redacted]");
  }
  return out;
}

/**
 * RFC 5322 `From` header: the display name as a quoted string (`\` and `"` escaped, `<>` and line
 * breaks removed), so a name like `Acme, Inc.` stays one mailbox.
 */
export function formatEmailFromHeader(name: string, address: string): string {
  const cleanName = name.replace(/[\r\n\u0000]+/g, " ").replace(/[<>]/g, "").replace(/\s+/g, " ").trim();
  const cleanAddress = address.replace(/[\r\n\u0000<>\s"]+/g, "").trim();
  if (!cleanName) return cleanAddress;
  return `"${cleanName.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" <${cleanAddress}>`;
}

/**
 * Short, PII-free reason a send failed, as stored in `email_deliveries.error_code`
 * (e.g. `resend_401_invalid_api_key`, `resend_403_domain_not_verified`, `network_timeout`).
 * Anything else is reduced to lowercase `[a-z0-9_]`, at most 64 characters.
 */
export function normalizeEmailErrorCode(code: string | null | undefined): string | null {
  if (typeof code !== "string") return null;
  const clean = code
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "")
    .slice(0, 64);
  return clean || null;
}

/**
 * Error code for a provider's HTTP error answer: `<provider>_<status>_<name>`. Only the provider's
 * error name (Resend: `invalid_api_key`, `validation_error`, ...) is kept, never its message, which can
 * quote the recipient. A message saying the sending domain is not verified becomes `domain_not_verified`.
 */
export function emailProviderErrorCode(provider: string, status: number, body: unknown): string {
  const b = body && typeof body === "object" ? (body as { name?: unknown; message?: unknown; error?: unknown }) : {};
  const message = typeof b.message === "string" ? b.message : typeof b.error === "string" ? b.error : "";
  let name = typeof b.name === "string" ? b.name : "";
  if (/domain[^.]{0,80}not verified|verify (?:a|your) domain/i.test(message)) name = "domain_not_verified";
  const statusPart = Number.isInteger(status) && status > 0 && status < 1000 ? String(status) : "0";
  return normalizeEmailErrorCode(`${provider}_${statusPart}${name ? `_${name.slice(0, 40)}` : ""}`) ?? `${provider}_error`;
}

/** Error code for a send that never got an HTTP answer (timeout, DNS, connection reset). */
export function emailNetworkErrorCode(err: unknown): string {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name?: unknown }).name) : "";
  return name === "TimeoutError" || name === "AbortError" ? "network_timeout" : "network_error";
}

/**
 * Whether an error code means the sending setup itself is broken (bad or missing API key, sender
 * domain not verified, unusable provider URL), so every email fails until an operator fixes it.
 */
export function isEmailProviderConfigErrorCode(code: string | null | undefined): boolean {
  if (!code) return false;
  if (/^[a-z]+_(401|403)(_|$)/.test(code)) return true;
  return /(missing_api_key|invalid_api_key|restricted_api_key|domain_not_verified|invalid_from_address|provider_base_unsafe|email_not_configured)/.test(code);
}

export interface EmailDeliveryPort {
  /**
   * `suppressed`: not sent because the address bounced or reported spam earlier (see the host's suppression list).
   * `errorCode`: when not delivered, a short PII-free reason (see `normalizeEmailErrorCode`); stored in the email log.
   */
  send(message: TransactionalEmailMessage): Promise<{ delivered: boolean; messageId: string; suppressed?: boolean; errorCode?: string }>;
  /**
   * Optional: whether `email` belongs to a member of the workspace team when the team lives outside
   * the data-plane database (Cloud keeps it in the control plane). Used to limit automation emails,
   * so it must only answer true for a member who proved the address (verified it or signed in).
   */
  isWorkspaceMemberEmail?(orgId: string, email: string): Promise<boolean>;
  /** Optional: the workspace's verified sending domains (DKIM/SPF checked), lowercase. */
  listVerifiedSendingDomains?(orgId: string): Promise<string[]>;
  /**
   * Optional: the address that receives merchant alerts (new applications, paused webhooks) when
   * the workspace's team lives outside the data-plane database (Cloud keeps it in the control plane).
   */
  resolveMerchantAlertEmail?(orgId: string): Promise<string | null>;
  /**
   * Optional: everyone on the team who works on this program's partners (owner first). Applications, held orders
   * and partner messages go to each of them, minus the emails they turned off. Empty falls back to the address above.
   */
  resolveProgramAlertEmails?(orgId: string, programId: string): Promise<string[]>;
  /** Optional: origin of the merchant console when it differs from the API/portal host. */
  merchantConsoleOrigin?: string;
  /**
   * Optional: the partner portal address (`https://…/portal`) for a program when the host keeps it
   * outside the data plane (Cloud: the workspace's custom portal domain or `partners.openfiliate.com/<org>`).
   * Partner emails link here; never the brand's marketing site.
   */
  resolvePartnerPortalUrl?(orgId: string, programId: string): Promise<string | null>;
  /**
   * Optional: what a program's short links start with, without the slug (Cloud: `https://go.openfiliate.com`
   * or the workspace's own short domain). Without it they are `/r/<slug>` on the portal's host.
   */
  resolveShortLinkBase?(orgId: string, programId: string): Promise<string | null>;
}

export interface ClickTelemetryPoint {
  orgId: string;
  programId: string;
  envMode: EnvMode;
  eventType: "click" | "banner_impression" | "bridge_copy_code" | "bot_filtered";
  affiliateId: string;
  linkOrCouponId: string;
  sub1?: string;
  sub2?: string;
  countryCode?: string;
  deviceOs?: string;
  referrerDomain?: string;
  isUniqueVisitor: boolean;
}

export interface TelemetryStorePort {
  recordClick(point: ClickTelemetryPoint): Promise<void>;
}

export interface PayoutDispatchItem {
  payoutItemId: string;
  affiliateId: string;
  amountMinor: number;
  currency: string;
  payoutRail: string;
  recipientEmail: string;
  destinationAccount?: string | null;
  creatorPassportId?: string | null;
  taxVerified?: boolean;
  countryCode?: string | null;
  ytdPaidUsdMinor?: number;
  /**
   * Set when this item must not be sent (for example the partner's payout details changed after the
   * run was created). The adapter returns it as `failed_unlocked` with this reason, unless it was
   * already sent, and never counts it as paid out of the run's funding.
   */
  blockedReason?: string | null;
}

export interface PayoutDispatchResult {
  payoutItemId: string;
  status: "sent" | "settled" | "held_missing_tax" | "failed_unlocked" | "awaiting_funding";
  externalTransferId?: string;
  failureReason?: string;
  taxWithheldMinor?: number;
}

/**
 * Whether a program in "My Stripe account" mode can pay through the brand's installed Stripe App
 * (OpenFiliate Cloud): its short-lived OAuth token acts on the brand's own Stripe account, so no
 * pasted key is needed. Stripe Apps can't create connected accounts (no `connected_account_write`),
 * so new partners either link an existing account or are onboarded with a restricted key.
 */
export type StripeAppPayoutStatus =
  /** Installed in the batch's mode with the payout permissions; `accessToken` is set when one was asked for. */
  | "active"
  /** Installed, but the grant predates the payout permissions: the brand must re-authorize the app in Stripe. */
  | "missing_permissions"
  /** Installed in the other mode (test install for live payouts, or the reverse). */
  | "mode_mismatch"
  /** Installed, but the token could not be refreshed (revoked, expired or Stripe unreachable). */
  | "needs_reconnect"
  | "not_installed";

export interface StripeAppPayoutCredential {
  status: StripeAppPayoutStatus;
  /** Short-lived OAuth access token (never stored by the engine, never logged). */
  accessToken?: string;
  /** The brand's Stripe account the app is installed on (the Connect platform). */
  stripeAccountId?: string;
  livemode?: boolean;
  /** Plain next step for the brand when the app can't be used. */
  message?: string;
}

/** A tax form a partner keeps in an account the host runs (OpenFiliate Cloud: their Creator Passport). */
export interface LinkedTaxForm {
  status: string;
  formType: string | null;
  countryCode: string | null;
  expiresAt: number | null;
}

export interface PayoutExecutionPort {
  readonly mode: "manual_export" | "self_managed_api" | "cloud_auto_payout";
  /**
   * Optional: the payout methods the host itself can send live money by when it pays partners for the brand
   * (`cloud_auto_payout`). Unset means all of them. A partner with another method is left out of the run
   * before anything is locked or invoiced, so a brand never funds a payout that can't be sent.
   */
  readonly platformRails?: readonly string[];
  /**
   * Optional: the tax forms partners keep in an account the host runs, by affiliate id. The host's own payouts
   * accept them, so the list of who can be paid has to know them too.
   */
  linkedTaxForms?(
    partners: Array<{ affiliateId: string; creatorPassportId: string | null; email: string; emailVerified: boolean }>,
  ): Promise<Map<string, LinkedTaxForm>>;
  /**
   * Optional (OpenFiliate Cloud): the brand's Stripe App credential for a program, for the batch or
   * partner's environment. `withToken: false` only reports the status and never returns a token.
   */
  resolveStripeAppCredential?(input: {
    orgId: string;
    programId: string;
    envMode: "live" | "test";
    withToken: boolean;
  }): Promise<StripeAppPayoutCredential>;
  dispatchBatch(input: {
    orgId: string;
    programId: string;
    batchId: string;
    requireVerifiedTaxForm?: boolean;
    usTaxThresholdUsdMinor?: number;
    requireUpfrontFunding?: boolean;
    /** The mode recorded on the run (setup and plan already considered). Cloud's cell refuses a run without one. */
    executionMode?: "cloud_auto_payout" | "self_managed_api" | "manual_export";
    /** The batch's environment. A test batch never moves real money, funding or brand credit. */
    envMode?: "live" | "test";
    items: PayoutDispatchItem[];
  }): Promise<{
    exportCsv?: string;
    merchantStripeInvoiceId?: string;
    platformFeeMinor?: number;
    awaitingFunding?: boolean;
    fundingInvoiceId?: string;
    fundingCheckoutUrl?: string;
    results: PayoutDispatchResult[];
  }>;
}

export interface FraudEvaluatorPort {
  evaluate(input: FraudEvaluationInput): Promise<FraudEvaluationResult>;
}

export type QuotaFeature =
  | "create_program"
  | "add_custom_domain"
  | "add_email_domain"
  | "invite_team_member"
  | "create_campaign"
  | "vip_auto_tiers"
  | "tax_compliance_export"
  | "enable_mlm"
  | "white_label_hide_badge"
  /** Custom portal CSS and the portal embedded in the merchant's app (single sign-on). */
  | "full_white_label"
  | "brand_bid_shield"
  | "create_automation_trigger"
  | "custom_partner_contracts"
  | "audit_log_export"
  | "byok_auto_payout"
  | "cloud_auto_payout"
  | "list_marketplace"
  /** The hosted console AI assistant (a Cloud feature; self-hosted deployments don't offer it). */
  | "ai_assistant"
  | "ingest_conversion"
  | "mutate_workspace"
  /**
   * How far back analytics reports (conversion paths, funnel) can look. Always allowed; `limitDays`
   * is the history the plan includes (none = unlimited). Customer journeys are never limited.
   */
  | "analytics_history";

export interface QuotaGatePort {
  check(
    ctx: TenantContext,
    feature: QuotaFeature,
    currentCount?: number,
  ): Promise<{ allowed: boolean; reason?: string; upgradeTier?: string; limitDays?: number }>;
  recordAttributedConversion?(
    ctx: TenantContext,
    attributedRevenueUsdMinor: number,
    options?: { conversionCreatedAtMs?: number; countDelta?: number },
  ): Promise<void>;
}

/**
 * Optional: checks a promo code against the stores a host connects (e.g. Shopify) before a partner or
 * brand takes it, so a code the merchant already runs as their own discount is never handed out.
 */
export interface StoreCodeLookupPort {
  /**
   * "exists": a connected store already has this code as a discount OpenFiliate didn't create;
   * "not_configured": no store to ask; "error": a store couldn't be asked (callers refuse the code).
   */
  lookupCode(input: { orgId: string; programId: string; code: string; envMode: EnvMode }): Promise<"exists" | "absent" | "not_configured" | "error">;
}

export interface OpenFiliatePorts {
  tenant: TenantContextPort;
  domains: DomainProvisionerPort;
  email: EmailDeliveryPort;
  telemetry: TelemetryStorePort;
  payouts: PayoutExecutionPort;
  fraud: FraudEvaluatorPort;
  quota: QuotaGatePort;
  storeCodes?: StoreCodeLookupPort;
}
