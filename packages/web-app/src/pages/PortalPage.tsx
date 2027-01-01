import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  AlertCircle,
  Award,
  CheckCircle2,
  Circle,
  Clock,
  Copy,
  Download,
  FileText,
  Home,
  Image,
  Link2,
  LogOut,
  Megaphone,
  Receipt,
  Settings,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Video,
  Wallet,
} from "lucide-react";
import {
  canonicalProgramSearch,
  ProgramLanding,
  type LandingPageData,
  PortalMessagesPanel,
  PortalContestsCard,
  PortalRetainersCard,
  PortalUnreadMessagesNotice,
  PortalTwoFactorPrompt,
  PortalTwoFactorSettings,
  PortalPostbackSettings,
  PortalAiAssistantSettings,
  PortalTeamSettings,
  PortalTeamMemberBanner,
  PortalBrandPreviewBanner,
  asEnumValue,
  copyToClipboard,
  createIdempotencyKey,
  CurrencyAmountInput,
  blocksPayoutRequest,
  describePayoutBlock,
  downloadRecordsCsv,
  findOpenPayoutRequest,
  isTaxProfileExpired,
  portalPayoutStateLabel,
  mergePortalPayoutHistory,
  normalizePayoutBlockReasons,
  resolvePortalPayoutMethods,
  stripeConnectCountryOptions,
  STRIPE_CONNECT_COUNTRIES,
  type MergedPayoutRow,
  type PayoutBlockKind,
  clearMagicLinkTokenFromLocation,
  MagicLinkConfirmCard,
  MagicLinkRequestForm,
  ModalDialog,
  openSafePopup,
  parseInternalHref,
  readMagicLinkTokenFromLocation,
  sanitizeInternalRedirectPath,
  StatusBadge,
  PortalEarningStatus,
  PortalEarningAmount,
  portalEarningStatusText,
  PortalAttributionRulesCard,
  PortalCreditHelpPanel,
  PortalLinkStatsCard,
  usePortalAttributionRules,
  handlePortalTabListKeyDown,
  portalTabDomId,
  PORTAL_TABPANEL_ID,
  TenantProgramMark,
  toSafeExternalHref,
  useActionLock,
  portalSsoSwitchesAccount,
  type DataTableLabels,
} from "@openfiliate/ui";
import { DataTable } from "../components/DataTable";
import { QrCodeSvg } from "../components/QrCodeSvg";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { PortalAccountPanel } from "./PortalAccountPanel";
import {
  apiFetch as rawApiFetch,
  apiOpenHtmlReceipt,
  authClient,
  clearStoredAuthState,
  scrubSensitiveUrlParams,
} from "../lib/auth-client";
import { appStoreOf, defaultLinkMode, ProgramChooser, programPageHref, type ProgramChoice, readProgramBranding, withLinkLabels } from "@openfiliate/ui";
import { applyBootTheme, formatMoney, getBootConfig } from "../lib/boot";
import { extractLocaleFromPath, getActiveLocale, useI18n, type CustomI18nOverrides } from "../lib/i18n";

export const OSS_PORTAL_TABS = ["home", "share", "campaigns", "kit", "earnings", "recruit", "account"] as const;
export type PortalTab = (typeof OSS_PORTAL_TABS)[number];

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function readInitialUrlParam(param: string, fromRoute?: string): string {
  if (fromRoute) return fromRoute;
  if (typeof window === "undefined") return "";
  try {
    return new URLSearchParams(window.location.search).get(param)?.trim() ?? "";
  } catch {
    return "";
  }
}

/** The join form, kept in this tab's sessionStorage across the "Apply with Google" round trip. */
interface StoredGoogleJoinForm {
  displayName: string;
  preferredHandle: string;
  preferredCode: string;
  socialHandle: string;
  customAnswers: Record<string, string>;
  acceptedTerms: boolean;
}
const GOOGLE_JOIN_FORM_KEY = "of_portal_google_join_form";

function storeGoogleJoinForm(form: StoredGoogleJoinForm): void {
  try {
    sessionStorage.setItem(GOOGLE_JOIN_FORM_KEY, JSON.stringify(form));
  } catch {
    // Storage unavailable: the join form is asked for again after Google.
  }
}

function clearStoredGoogleJoinForm(): void {
  try {
    sessionStorage.removeItem(GOOGLE_JOIN_FORM_KEY);
  } catch {
    // Nothing stored.
  }
}

/** Reads the stored join form (null when there is none or it is unreadable). */
function readStoredGoogleJoinForm(): StoredGoogleJoinForm | null {
  try {
    const raw = sessionStorage.getItem(GOOGLE_JOIN_FORM_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<StoredGoogleJoinForm>;
    const str = (x: unknown) => (typeof x === "string" ? x : "");
    const answers: Record<string, string> = {};
    if (v.customAnswers && typeof v.customAnswers === "object") {
      for (const [k, a] of Object.entries(v.customAnswers)) if (typeof a === "string") answers[k] = a;
    }
    return {
      displayName: str(v.displayName),
      preferredHandle: str(v.preferredHandle),
      preferredCode: str(v.preferredCode),
      socialHandle: str(v.socialHandle),
      customAnswers: answers,
      acceptedTerms: v.acceptedTerms === true,
    };
  } catch {
    return null;
  }
}

type PortalBrief = { requires_approval?: number; applicationStatus?: string | null; reapplyAfter?: number | null };
/** Posts can be submitted for open briefs, and for approval-only briefs once the brand approved the partner. */
const isBriefOpenForPosts = (b: PortalBrief) => b.requires_approval !== 1 || b.applicationStatus === "approved";
/** Declined, and the program's re-apply wait isn't over (or re-applying isn't allowed). */
const isBriefDeclinedForNow = (b: PortalBrief) =>
  b.applicationStatus === "rejected" && (b.reapplyAfter == null || b.reapplyAfter > Date.now());

interface PortalContractItem {
  id: string;
  program_id: string;
  scope_type: string;
  title: string;
  version: number;
  summary_note?: string | null;
  body_markdown: string;
  content_sha256_hex: string;
  require_acceptance_before_payout: number;
  updated_at: number;
  accepted_at?: number | null;
  signer_full_name?: string | null;
}

interface PortalMeResponse {
  /** Messages from the brand the partner hasn't read yet. */
  unreadMessages?: number;
  /** Who is signed in: the partner, or a team member they invited. */
  viewer?: { role: "owner" | "member"; email?: string; preview?: boolean };
  affiliate: {
    /** When the partner applied, and the brand's note while paused (own data). */
    appliedAt?: number | null;
    pausedAt?: number | null;
    statusReason?: string | null;
    /** The partner left the program themselves (set by the server, never inferred from the note). */
    leftProgram?: boolean;
    id: string;
    program_id: string;
    display_name: string;
    email: string;
    referral_handle: string;
    status: string;
    payout_method_type: string | null;
    payout_details_encrypted: string | null;
    has_payout_details?: boolean;
    hasPayoutDetails?: boolean;
    payout_destination_masked?: string | null;
    payoutDestinationMasked?: string | null;
    payout_updated_at?: number | null;
    group_id: string | null;
    groupName?: string;
    /** null when the program has no commission rule (never an invented default). */
    commissionRatePct?: number | null;
    calcType?: string | null;
    recurrenceMode?: string | null;
    /** Plain-language terms, e.g. "20% of each payment for up to 12 payments"; null when no rule. */
    commissionSummary?: string | null;
    commissionTerms?: {
      calcType: string | null;
      initialRateBps: number;
      renewalRateBps: number;
      flatAmountMinor: number;
      recurrenceMode: string | null;
      maxRecurringPayments: number | null;
      maxRecurringDays: number | null;
    } | null;
    payoutMethodType?: string | null;
    clicksTotal?: number;
  };
  /** False until the partner confirms the emailed verification link. */
  emailVerified?: boolean;
  joinedPrograms?: Array<{
    affiliateId: string;
    orgId: string;
    programId: string;
    programName: string;
    programSlug: string;
    referralHandle: string;
    status: string;
    currency?: string;
    payableMinor: number;
    pendingMinor: number;
  }>;
  program: {
    id: string;
    slug?: string;
    name: string;
    currency: string;
    /** The minimum actually enforced on payout requests. */
    minPayoutMinor?: number;
    holdWindowDays?: number | null;
    cookieWindowDays?: number | null;
    payoutSchedule?: {
      frequency: "manual" | "weekly" | "monthly_1st" | "instant_on_request" | string;
      nextPayoutAt: number | null;
      requiresVerifiedTaxForm: boolean;
      /** Why the next payout can't happen yet (codes; empty when nothing blocks it). */
      nextPayoutBlockedBy?: string[];
    };
    acceptedPayoutMethods?: string[];
    primary_landing_url: string | null;
    mlm_enabled: number;
    mlm_tier2_rate_bps: number | null;
    branding_json: string;
  };
  balance: {
    pending_minor: number;
    payable_minor: number;
    locked_minor: number;
    lifetime_paid_minor: number;
    currency: string;
  };
  coupons: Array<{ id: string; code: string; status: string; buyer_discount_label: string | null; redeemed_count: number }>;
  links: Array<{
    id: string;
    short_slug: string;
    destination_url: string;
    link_mode: string;
    default_sub1: string | null;
    click_count?: number;
  }>;
  conversions: Array<{
    id: string;
    external_order_id: string;
    channel: string;
    event_kind: string;
    net_basis_amount_minor: number;
    your_commission_minor?: number;
    status: string;
    created_at: number;
  }>;
  topSources?: Array<{ domain: string | null; clicks: number }>;
  totals?: { clicks: number; conversions: number; commissions: number; payouts: number };
  recentCommissions?: Array<{
    id: string;
    commission_tier: number;
    currency: string;
    amount_minor: number;
    status: string;
    matures_at: number;
    created_at: number;
    external_order_id?: string | null;
    channel?: string | null;
  }>;
  payoutItems?: Array<{
    id: string;
    amount_minor: number;
    currency: string;
    payout_rail: string;
    status: string;
    created_at: number;
    failure_reason?: string | null;
    net_amount_minor?: number | null;
    tax_withheld_minor?: number | null;
    display_status?: string | null;
  }>;
  payoutRequests?: Array<{
    id: string;
    invoice_number: string;
    requested_amount_minor: number;
    currency: string;
    payout_rail: string;
    status: string;
    requested_at: number;
    payout_item_id?: string | null;
    failure_reason?: string | null;
    net_amount_minor?: number | null;
    tax_withheld_minor?: number | null;
    display_status?: string | null;
  }>;
  /** Payout methods this program accepts (absent: the portal's default list). */
  acceptedPayoutMethods?: string[];
  /** False while the partner's Stripe Express account still needs details. */
  stripeOnboardingComplete?: boolean;
  /** When the next payout runs; null when something blocks it (see `nextPayoutBlockedBy`). */
  nextPayoutAt?: number | null;
  nextPayoutBlockedBy?: string[];
  campaigns?: Array<{
    id: string;
    title: string;
    platform: string;
    brief_markdown: string;
    deliverables_required: string;
    flat_bounty_minor: number;
    bonus_rate_bps: number;
    requires_approval?: number;
    max_creators?: number | null;
    deadline_at?: number | null;
    applicationStatus?: string | null;
    /** The brand's note when it declined the application. */
    applicationNote?: string | null;
    /** When a declined partner may apply again (absent/null: only by contacting the brand). */
    reapplyAfter?: number | null;
  }>;
  deliverables?: Array<{
    id: string;
    campaign_id: string;
    campaign_title?: string;
    platform: string;
    content_url: string;
    status: string;
    bounty_amount_minor: number;
    reviewer_note?: string | null;
    submitted_at: number;
  }>;
  taxProfile?: {
    legal_name: string;
    entity_type: string;
    country_code: string;
    tax_form_type: string;
    tin_last4: string;
    vat_id?: string | null;
    birth_date?: string | null;
    business_reg_number?: string | null;
    status: string;
    review_note?: string | null;
    expires_at?: number | null;
    identity_hidden?: boolean;
  } | null;
  announcements?: Array<{ id: string; title: string; body_markdown: string; published_at: number }>;
  subAffiliates?: Array<{ id: string; display_name: string; referral_handle: string; status: string; created_at: number }>;
  creatives: Array<{
    id: string;
    title: string;
    asset_type: string;
    visibility?: string;
    r2_object_key?: string | null;
    content_template: string | null;
    renderedContent?: string | null;
    dimensions: string | null;
  }>;
  bonuses?: Array<{ id: string; name: string; metric: string; threshold_value: number; bonus_amount_minor: number }>;
  trialFunnel?: { totalCustomers: number; trialing: number; activePaid: number };
}

/**
 * Validates deep-link URL strictly against `http:` / `https:` schemes and the merchant program's
 * primary domain (`FE-04`), preventing `javascript:` XSS and off-domain phishing links/QR codes.
 */
export function buildValidatedMerchantDeepLink(opts: {
  deepUrl: string;
  baseLanding: string;
  referralHandle: string;
  sub1?: string;
  sub2?: string;
  utmCampaign?: string;
  t?: (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;
}): { url: string; warning: string | null } {
  const tr =
    opts.t ??
    ((_key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) =>
      (fallback ?? "").replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(vars?.[name] ?? "")));
  const safeBase = toSafeExternalHref(opts.baseLanding, "https://example.com");
  const attachTracking = (target: URL): string => {
    target.searchParams.set("via", opts.referralHandle || "partner");
    if (opts.sub1) target.searchParams.set("sub1", opts.sub1);
    if (opts.sub2) target.searchParams.set("sub2", opts.sub2);
    if (opts.utmCampaign) target.searchParams.set("utm_campaign", opts.utmCampaign);
    return target.toString();
  };

  let baseObj: URL;
  try {
    baseObj = new URL(safeBase);
  } catch {
    baseObj = new URL("https://example.com");
  }

  const trimmed = opts.deepUrl.trim();
  if (!trimmed) {
    return { url: attachTracking(new URL(baseObj.toString())), warning: null };
  }

  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      url: attachTracking(new URL(baseObj.toString())),
      warning: tr("portal.deepLinkErrMustBeUrl", { host: baseObj.hostname }, "Enter a web address on {{host}} or a path like /pricing."),
    };
  }

  try {
    const candidate = trimmed.startsWith("/") && !trimmed.startsWith("//")
      ? new URL(trimmed, baseObj.origin)
      : new URL(trimmed);

    if (candidate.protocol !== "https:" && candidate.protocol !== "http:") {
      return {
        url: attachTracking(new URL(baseObj.toString())),
        warning: tr("portal.deepLinkErrScheme", undefined, "Only web addresses that start with https:// or http:// are allowed."),
      };
    }

    const normalizeHost = (h: string) => h.toLowerCase().replace(/^www\./, "");
    const allowedHost = normalizeHost(baseObj.hostname);
    const targetHost = normalizeHost(candidate.hostname);
    const isLoopback = (h: string) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";

    const domainMatches =
      (isLoopback(allowedHost) && isLoopback(targetHost)) ||
      targetHost === allowedHost ||
      targetHost.endsWith(`.${allowedHost}`);

    if (!domainMatches) {
      return {
        url: attachTracking(new URL(baseObj.toString())),
        warning: tr("portal.deepLinkErrHost", { host: targetHost, allowed: allowedHost }, "Links must point to {{allowed}} (not {{host}})."),
      };
    }

    return { url: attachTracking(candidate), warning: null };
  } catch {
    return {
      url: attachTracking(new URL(baseObj.toString())),
      warning: tr("portal.deepLinkErrInvalid", { host: baseObj.hostname }, "Enter a valid web address on {{host}} or a path like /pricing."),
    };
  }
}

/** Links page: the program's crediting rules and "Why wasn't my sale credited?" (loaded once signed in). */
function PortalCreditingCards({
  t,
  apiFetch,
  onMessageBrand,
}: {
  t: React.ComponentProps<typeof PortalCreditHelpPanel>["t"];
  apiFetch: Parameters<typeof usePortalAttributionRules>[0];
  onMessageBrand?: () => void;
}) {
  const rules = usePortalAttributionRules(apiFetch);
  return (
    <>
      <PortalAttributionRulesCard rules={rules} t={t} />
      <PortalCreditHelpPanel rules={rules} t={t} onMessageBrand={onMessageBrand} />
    </>
  );
}

/**
 * A Stripe account the brand proposed for this partner's payouts (brands paying through the Stripe App
 * can't create accounts). It is used only after the partner confirms it here.
 */
function BrandStripeLinkCard({
  apiFetch,
  fallbackBrand,
  notify,
  onChanged,
}: {
  apiFetch: <T = unknown>(path: string, init?: RequestInit) => Promise<T>;
  fallbackBrand: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const linkQuery = useQuery({
    queryKey: ["portal-brand-stripe-link"],
    queryFn: () =>
      apiFetch<{ data: { pending: { id: string; accountIdMasked: string | null; brandName: string | null } | null } }>(
        "/portal/api/payouts/stripe-connect/linked-account",
      ),
  });
  const pending = linkQuery.data?.data.pending ?? null;
  if (!pending) return null;
  const answer = async (decision: "confirm" | "reject") => {
    if (busy) return;
    setBusy(true);
    try {
      await apiFetch(`/portal/api/payouts/stripe-connect/linked-account/${decision}`, { method: "POST", body: JSON.stringify({ id: pending.id }) });
      notify(
        decision === "confirm"
          ? t("portal.stripeLinkConfirmed", undefined, "Stripe account confirmed. Payouts to it start after a 24-hour safety wait.")
          : t("portal.stripeLinkRejected", undefined, "Stripe account rejected. Nothing changed."),
      );
      onChanged();
    } catch (err) {
      notify(err instanceof Error && err.message ? err.message : t("portal.stripeLinkFailed", undefined, "Couldn't save your answer. Try again."), "error");
    } finally {
      setBusy(false);
      await qc.invalidateQueries({ queryKey: ["portal-brand-stripe-link"] });
    }
  };
  return (
    <div className="of-card of-stack" role="region" data-testid="brand-stripe-link-card" style={{ padding: 12, gap: 8, borderColor: "var(--warn)" }}>
      <strong style={{ fontSize: 13.5 }}>{t("portal.stripeLinkTitle", undefined, "Confirm your Stripe account")}</strong>
      <p style={{ margin: 0, fontSize: 12.5 }}>
        {t(
          "portal.stripeLinkBody",
          { brand: pending.brandName || fallbackBrand, account: pending.accountIdMasked ?? "" },
          "{{brand}} wants to pay you to the Stripe account {{account}}. Confirm it only if this account is yours. Payouts to it start 24 hours after you confirm.",
        )}
      </p>
      <div className="of-row" style={{ gap: 6 }}>
        <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={busy} onClick={() => void answer("confirm")}>
          {t("portal.stripeLinkConfirm", undefined, "Confirm")}
        </button>
        <button type="button" className="of-btn of-btn-sm" disabled={busy} onClick={() => void answer("reject")}>
          {t("portal.stripeLinkReject", undefined, "Reject")}
        </button>
      </div>
    </div>
  );
}

const ssoExchanges = new Map<string, Promise<{ token?: string }>>();

export function PortalPage({
  defaultAuthView = "login",
  initialTab = "home",
}: {
  defaultAuthView?: "login" | "join";
  initialTab?: PortalTab;
}) {
  const boot = getBootConfig();
  const { locale, setLocale, setCustomOverrides, t } = useI18n();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { isLocked, runLocked } = useActionLock();
  const params = useParams({ strict: false }) as { tab?: string };
  const routeSearch = useSearch({ strict: false }) as {
    tab?: string;
    program?: string;
    programId?: string;
    slug?: string;
    recruiter?: string;
    invite?: string;
    sso?: string;
    reset?: string;
    lang?: string;
  };

  const urlTab = asEnumValue(params.tab !== "join" ? (params.tab ?? routeSearch.tab) : routeSearch.tab, OSS_PORTAL_TABS);

  const [portalToken, setPortalToken] = useState<string>(() =>
    typeof window !== "undefined" ? localStorage.getItem("of_portal_token") ?? "" : "",
  );
  const [authView, setAuthView] = useState<"login" | "join">(defaultAuthView);
  const [tab, setTab] = useState<PortalTab>(urlTab ?? initialTab);
  const [toast, setToast] = useState<{ msg: string; kind: "info" | "error" } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Capture secret URL parameters into React state and scrub synchronously on mount (`FE-01`)
  const [inviteToken, setInviteToken] = useState<string>(() => readInitialUrlParam("invite", routeSearch.invite));
  const [ssoToken, setSsoToken] = useState<string>(() => readInitialUrlParam("sso", routeSearch.sso));
  const [resetToken, setResetToken] = useState<string>(() => readInitialUrlParam("reset", routeSearch.reset));

  useIsomorphicLayoutEffect(() => {
    if (routeSearch.invite && routeSearch.invite !== inviteToken) setInviteToken(routeSearch.invite);
    if (routeSearch.sso && routeSearch.sso !== ssoToken) setSsoToken(routeSearch.sso);
    if (routeSearch.reset && routeSearch.reset !== resetToken) setResetToken(routeSearch.reset);
    scrubSensitiveUrlParams(["sso", "reset", "invite"]);
  }, [routeSearch.invite, routeSearch.sso, routeSearch.reset]);

  const recruiterHandle = routeSearch.recruiter ?? "";
  const queryProgramId = routeSearch.programId ?? routeSearch.program ?? routeSearch.slug ?? "";

  useEffect(() => {
    if (urlTab && urlTab !== tab) {
      setTab(urlTab);
    }
  }, [urlTab]);

  function selectTab(nextTab: PortalTab) {
    setTab(nextTab);
    if (location.pathname.startsWith("/portal/") && location.pathname !== "/portal/join") {
      void navigate({
        to: nextTab === "home" ? "/portal" : "/portal/$tab",
        params: nextTab === "home" ? undefined : { tab: nextTab },
        search: (prev) => ({ ...prev, tab: undefined, sso: undefined, reset: undefined, invite: undefined }),
        replace: true,
      });
    } else {
      void navigate({
        to: location.pathname === "/" ? "/" : "/portal",
        search: (prev) => ({
          ...prev,
          tab: nextTab === "home" ? undefined : nextTab,
          sso: undefined,
          reset: undefined,
          invite: undefined,
        }),
        replace: true,
      });
    }
  }

  /** Saves a portal session; never stores a missing token (so "undefined" can't become a session). */
  function storePortalSession(token: string | null | undefined): boolean {
    if (typeof token !== "string" || !token || token === "undefined" || token === "null") return false;
    localStorage.setItem("of_portal_token", token);
    setPortalToken(token);
    return true;
  }

  /**
   * Login CSRF: a `?sso=` link for another partner account must not silently replace the session
   * this browser already has. Asks first (naming the brand and the signed-in account); no question
   * without a session, for the same account, or when the old session no longer works.
   */
  async function confirmSsoAccountSwitch(existingSession: string, sso: string): Promise<boolean> {
    if (!portalSsoSwitchesAccount(existingSession, sso)) return true;
    let account = "";
    try {
      const me = await rawApiFetch<{ affiliate?: { email?: string | null; display_name?: string | null }; viewer?: { email?: string } }>(
        "/portal/api/me",
        {},
        { orgId: boot.orgId || "", envMode: "live", bearerToken: existingSession },
      );
      account = me.viewer?.email || me.affiliate?.email || me.affiliate?.display_name || "";
    } catch (err) {
      if ((err as { status?: number }).status === 401) return true;
    }
    return window.confirm(
      t(
        "portal.ssoSwitchConfirm",
        { brand: boot.brandName, account: account || "—" },
        "You're signed in to {{brand}} as {{account}}. This link signs you in to a different partner account. Switch accounts? Only continue if you opened this link yourself.",
      ),
    );
  }

  /** Opens the conversation with the brand (on the home tab) and puts the cursor in the reply box. */
  function openBrandMessages() {
    selectTab("home");
    setTimeout(() => {
      const panel = typeof document !== "undefined" ? document.getElementById("messages") : null;
      panel?.scrollIntoView({ behavior: "smooth", block: "start" });
      (panel?.querySelector("textarea, input") as HTMLElement | null)?.focus();
    }, 60);
  }

  // Single-use `POST /portal/api/sso/exchange` with token strictly in JSON body (`FE-01`, `IAM-03`)
  useEffect(() => {
    if (!ssoToken || typeof window === "undefined") return;
    scrubSensitiveUrlParams(["sso"]);

    let cancelled = false;
    const sso = ssoToken;
    const existingSession = localStorage.getItem("of_portal_token") ?? "";
    // The token works once: a second mount (React StrictMode, hot reload) shares the first one's exchange.
    const exchange =
      ssoExchanges.get(sso) ??
      confirmSsoAccountSwitch(existingSession, sso).then((ok) =>
        ok
          ? rawApiFetch<{ token?: string }>(
              "/portal/api/sso/exchange",
              { method: "POST", body: JSON.stringify({ ssoToken: sso }) },
              { orgId: boot.orgId || "", envMode: "live", bearerToken: "" },
            )
          : ({} as { token?: string }),
      );
    ssoExchanges.set(sso, exchange);
    void exchange
      .then((ex) => {
        if (cancelled) return;
        if (ex?.token) {
          localStorage.setItem("of_portal_token", ex.token);
          setPortalToken(ex.token);
        }
        setSsoToken("");
      })
      .catch((err) => {
        if (cancelled) return;
        setSsoToken("");
        setAuthError(err instanceof Error ? err.message : t("portal.ssoLinkExpired", undefined, "This sign-in link has expired. Sign in with your email and password."));
      });
    return () => {
      cancelled = true;
    };
  }, [ssoToken]);

  useEffect(() => {
    if (inviteToken || recruiterHandle || routeSearch.program || routeSearch.slug) setAuthView("join");
  }, [inviteToken, recruiterHandle, routeSearch.program, routeSearch.slug]);

  const [email, setEmail] = useState(() =>
    typeof window !== "undefined" ? localStorage.getItem("of_creator_email") ?? "" : "",
  );
  const [password, setPassword] = useState("");
  const [newResetPassword, setNewResetPassword] = useState("");
  const [resetCompleted, setResetCompleted] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [preferredHandle, setPreferredHandle] = useState("");
  const [preferredCode, setPreferredCode] = useState("");
  const [socialHandle, setSocialHandle] = useState("");
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});
  const [resubmitUrls, setResubmitUrls] = useState<Record<string, string>>({});
  // Partners must actively agree to the terms; never pre-checked.
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [showTermsModal, setShowTermsModal] = useState(false);
  const [forgotSent, setForgotSent] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Passwordless sign-in: `magicToken` comes from the emailed link's URL fragment; the page only
  // offers a "Sign in" button, and the token is spent by that button's POST (never by opening it).
  const [magicToken, setMagicToken] = useState<string>(() => readMagicLinkTokenFromLocation());
  const [magicMode, setMagicMode] = useState(false);
  useEffect(() => {
    clearMagicLinkTokenFromLocation();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const oauthMode = sp.get("oauth_google");
    if (!oauthMode) return;
    scrubSensitiveUrlParams(["oauth_google"]);
    // Joining with Google: the application form was filled in (and the terms accepted) before the
    // Google round trip; it is restored here and sent with the join.
    const joinForm = oauthMode === "join" ? readStoredGoogleJoinForm() : null;
    if (joinForm) {
      setDisplayName(joinForm.displayName);
      setPreferredHandle(joinForm.preferredHandle);
      setPreferredCode(joinForm.preferredCode);
      setSocialHandle(joinForm.socialHandle);
      setCustomAnswers(joinForm.customAnswers);
      setAcceptedTerms(joinForm.acceptedTerms);
    }
    if (oauthMode === "join" && !joinForm?.acceptedTerms) {
      setAuthView("join");
      setAuthError(
        t("portal.googleJoinFormMissing", undefined, "Fill in the application form and agree to the program terms, then choose Apply with Google again."),
      );
      void navigate({ to: ".", search: (prev) => ({ ...prev, oauth_google: undefined }), replace: true });
      return;
    }
    let cancelled = false;
    setBusy(true);
    void rawApiFetch<{ token?: string | null; email?: string }>(
      "/portal/api/auth/google-session",
      {
        method: "POST",
        body: JSON.stringify({
          mode: oauthMode === "join" ? "join" : "login",
          programId: queryProgramId || undefined,
          recruiterHandle: recruiterHandle || undefined,
          ...(joinForm
            ? {
                displayName: joinForm.displayName.trim() || undefined,
                preferredHandle: joinForm.preferredHandle || undefined,
                preferredCouponCode: joinForm.preferredCode || undefined,
                applicationAnswers: { social_handle: joinForm.socialHandle, ...joinForm.customAnswers },
                acceptedTerms: true,
                locale,
              }
            : {}),
        }),
      },
      { orgId: boot.orgId || "", envMode: "live", bearerToken: "" },
    )
      .then((res) => {
        if (cancelled) return;
        if (!storePortalSession(res.token)) {
          setAuthError(t("portal.googleSignInFailed", undefined, "Google sign-in didn't work. Try again or use your email."));
          return;
        }
        clearStoredGoogleJoinForm();
        if (res.email) localStorage.setItem("of_creator_email", res.email);
      })
      .catch((err) => {
        if (cancelled || askWhichAccount(err, (programId) => {
          // The Google sign-in is still fresh: only the portal's own step runs again, for the chosen program.
          window.location.assign(programPageHref(programId, window.location, { oauth_google: "login" }));
        })) return;
        setAuthError(err instanceof Error ? err.message : t("portal.googleSignInFailed", undefined, "Google sign-in didn't work. Try again or use your email."));
      })
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
          void navigate({
            to: ".",
            search: (prev) => ({ ...prev, oauth_google: undefined }),
            replace: true,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [location.search]);

  const [deepUrl, setDeepUrl] = useState("");
  // Tracking labels start empty so traffic is never mislabeled with invented values.
  const [sub1, setSub1] = useState("");
  const [sub2, setSub2] = useState("");
  const [utmCampaign, setUtmCampaign] = useState("");
  const [newSlug, setNewSlug] = useState("");
  // Null until the partner picks one: the default depends on where the link leads.
  const [chosenLinkMode, setNewLinkMode] = useState<"direct" | "web_to_app_bridge" | "safelink" | null>(null);
  const [newCode, setNewCode] = useState("");
  const [dealEmail, setDealEmail] = useState("");
  const [dealCompany, setDealCompany] = useState("");
  const [dealValueMinor, setDealValueMinor] = useState(0);
  const [dealNotes, setDealNotes] = useState("");

  const [selectedCampaignId, setSelectedCampaignId] = useState("");
  const [deliverableUrl, setDeliverableUrl] = useState("");
  const [deliverablePlatform, setDeliverablePlatform] = useState("tiktok");
  // Empty until the partner reports real numbers (required before submitting).
  const [deliverableViews, setDeliverableViews] = useState("");
  const [campaignPitches, setCampaignPitches] = useState<Record<string, string>>({});
  const [linkCopiedOnce, setLinkCopiedOnce] = useState(false);
  const [deliverableNotes, setDeliverableNotes] = useState("");

  // No method is preselected: the saved method (if any) is loaded from /me.
  const [payoutRail, setPayoutRail] = useState("");
  const [payoutDest, setPayoutDest] = useState("");
  const [payoutCoolingNotice, setPayoutCoolingNotice] = useState(false);
  // Stripe needs the partner's country up front (never assumed).
  const [stripeCountry, setStripeCountry] = useState("");
  const [withdrawAmountMinor, setWithdrawAmountMinor] = useState(0);
  const [withdrawNote, setWithdrawNote] = useState("");
  const cashoutIdemKeyRef = useRef<string>(createIdempotencyKey("portal_cashout"));

  const [commissionStatusFilter, setCommissionStatusFilter] = useState<
    "all" | "pending" | "payable" | "processing" | "paid" | "refunded"
  >("all");
  const [contractPreview, setContractPreview] = useState<PortalContractItem | null>(null);
  const [contractSignerNames, setContractSignerNames] = useState<Record<string, string>>({});

  const [taxLegalName, setTaxLegalName] = useState("");
  const [taxEntityType, setTaxEntityType] = useState<"individual" | "corporation" | "llc">("individual");
  const [taxFormType, setTaxFormType] = useState<"W9" | "W8BEN" | "W8BENE" | "DAC7">("W9");
  const [taxCountry, setTaxCountry] = useState("US");
  const [taxTinLast4, setTaxTinLast4] = useState("");
  const [taxFullTin, setTaxFullTin] = useState("");
  const [taxVatId, setTaxVatId] = useState("");
  const [taxBirthDate, setTaxBirthDate] = useState("");
  const [taxBusinessReg, setTaxBusinessReg] = useState("");
  const [taxSignature, setTaxSignature] = useState("");

  function notify(msg: string, kind: "info" | "error" = "info") {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ msg, kind });
    // Errors stay longer so they can be read.
    toastTimerRef.current = setTimeout(() => setToast(null), kind === "error" ? 7000 : 3500);
  }

  /** Copies text and only reports success when the copy actually worked. */
  async function copyWithFeedback(text: string, successMsg: string): Promise<boolean> {
    const ok = await copyToClipboard(text);
    if (ok) notify(successMsg);
    else notify(t("portal.copyFailed", undefined, "Couldn't copy automatically. Select the text and copy it by hand."), "error");
    return ok;
  }

  /** Friendly names for payout methods (never show raw internal identifiers). */
  function payoutMethodLabel(method: string | null | undefined): string {
    switch (method) {
      case "stripe_connect":
        return t("portal.payoutMethodStripe", undefined, "Stripe");
      case "wise":
        return t("portal.payoutMethodWise", undefined, "Wise");
      case "paypal":
        return t("portal.payoutMethodPaypal", undefined, "PayPal");
      case "crypto_usdc":
        return t("portal.payoutMethodUsdc", undefined, "USDC crypto wallet");
      case "ach":
        return t("portal.payoutMethodAch", undefined, "US bank transfer");
      case "wire":
        return t("portal.payoutMethodWire", undefined, "Bank wire / SEPA");
      case "stripe_customer_credit":
        return t("portal.payoutMethodCredit", undefined, "Account credit");
      case "manual":
        return t("portal.payoutMethodManual", undefined, "Paid by the brand directly");
      default:
        return method ? method.replace(/_/g, " ") : t("portal.payoutMethodNone", undefined, "Not set");
    }
  }

  function linkModeLabel(mode: string | null | undefined): string {
    if (mode === "web_to_app_bridge") return t("portal.linkModeApp", undefined, "App page with your code");
    if (mode === "safelink") return t("portal.linkModeSafelink", undefined, "One-time discount code");
    return t("portal.linkModeDirect", undefined, "Standard link");
  }

  const tableLabels: DataTableLabels = useMemo(
    () => ({
      exportCsvLabel: t("ux.exportCsv"),
      selectedSummary: (count) => t("ux.selectedCount", { count }),
      clearSelectionLabel: t("ux.clearSelection"),
      rowsPerPageLabel: t("ux.rowsPerPage"),
      rowsSummary: (shown, total) => t("ux.rowsOfTotal", { shown, total }),
      pageSummary: (page, total) => t("ux.pageOfTotal", { page, total }),
      prevLabel: t("ux.prevPage"),
      nextLabel: t("ux.nextPage"),
    }),
    [t],
  );

  const portalCtx = { orgId: boot.orgId || "", envMode: "live" as const, bearerToken: portalToken || "" };
  const publicPortalCtx = { orgId: boot.orgId || "", envMode: "live" as const, bearerToken: "" };
  const apiFetch = <T = unknown,>(path: string, init: RequestInit = {}, overrideCtx = portalCtx) =>
    rawApiFetch<T>(path, init, overrideCtx);

  const invitePreviewQuery = useQuery({
    queryKey: ["portal-invite-preview", inviteToken],
    enabled: !portalToken && Boolean(inviteToken),
    queryFn: () =>
      apiFetch<{
        valid: boolean;
        email: string;
        displayName: string | null;
        customRateBps: number | null;
        personalMessage: string | null;
        programId: string;
        programName: string;
      }>(`/portal/api/invitations/${encodeURIComponent(inviteToken)}`, {}, publicPortalCtx),
  });

  // An invitation belongs to one program: its page shows that program, not the workspace's newest one.
  const publicProgramId = invitePreviewQuery.data?.programId || queryProgramId;
  const publicProgQuery = useQuery({
    queryKey: ["portal-public-prog", boot.orgId || "", publicProgramId],
    // Public data: also needed when a stored session has expired (the sign-in screen shows it).
    enabled: !invitePreviewQuery.isLoading,
    queryFn: () =>
      apiFetch<{
        data: {
          id: string;
          name: string;
          currency?: string;
          cookieWindowDays?: number;
          minPayoutMinor?: number;
          autoApprove?: boolean;
          requireBusinessEmail?: boolean;
          defaultRatePct?: number | null;
          recurrenceMode?: string | null;
          commissionSummary?: string | null;
          branding_json?: string | null;
          terms_markdown: string | null;
          buyerDiscountLabel: string | null;
          customSignupFields: Array<{ key: string; label: string; required?: boolean }>;
          defaultLocale?: string;
          i18nOverrides?: CustomI18nOverrides;
          googleOAuthEnabled?: boolean;
          /** The brand's published recruiting page, if any. */
          landingPage?: LandingPageData | null;
          commissionTerms?: { calcType?: string; flatAmountMinor?: number } | null;
        } | null;
        /** Several brands share this address and the link names none: the visitor chooses. */
        programs?: ProgramChoice[];
      }>(`/portal/api/public-program${publicProgramId ? `?programId=${encodeURIComponent(publicProgramId)}` : ""}`, {}, publicPortalCtx),
  });

  // What a sign-in sends: the program of the link, invitation or domain. One the page only shows because it is
  // the address's single open program is left out, so a partner of a paused program still gets in.
  const signInProgram = publicProgramId ? { programId: publicProgQuery.data?.data?.id || undefined, programSlug: publicProgramId } : {};

  // Old links name the program by its slug (`?program=acme`, `?slug=acme`). Once the server has
  // resolved it (inside this workspace only), show the canonical `?program=<programId>` so copies of
  // this page share the ID, which never changes. No navigation and no new history entry.
  useEffect(() => {
    const resolvedId = publicProgQuery.data?.data?.id;
    if (!resolvedId || !queryProgramId || typeof window === "undefined") return;
    const next = canonicalProgramSearch(window.location.search, resolvedId);
    if (next === null) return;
    try {
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${next}${window.location.hash}`);
    } catch {
      // The old link keeps working; only the address bar stays as it was.
    }
  }, [publicProgQuery.data?.data?.id, queryProgramId]);

  useEffect(() => {
    const pubData = publicProgQuery.data?.data;
    if (pubData?.i18nOverrides) {
      setCustomOverrides(pubData.i18nOverrides);
    }
    if (
      pubData?.defaultLocale &&
      typeof window !== "undefined" &&
      !extractLocaleFromPath(window.location.pathname).locale &&
      !localStorage.getItem("of_locale") &&
      !routeSearch.lang &&
      pubData.defaultLocale !== locale
    ) {
      setLocale(pubData.defaultLocale, { replace: true });
    }
  }, [publicProgQuery.data?.data]);

  useEffect(() => {
    if (invitePreviewQuery.data?.email) {
      setEmail(invitePreviewQuery.data.email);
      if (invitePreviewQuery.data.displayName && !displayName) {
        setDisplayName(invitePreviewQuery.data.displayName);
      }
      setAuthView("join");
    }
  }, [invitePreviewQuery.data?.email]);

  /** Opens this page for one program, with that brand's own name, colors, terms and texts. */
  function openProgram(programId: string) {
    window.location.assign(programPageHref(programId, window.location));
  }
  // The address has several accounts behind the same sign-in: the partner says which one to open.
  const [accountChoice, setAccountChoice] = useState<{ programs: ProgramChoice[]; open: (programId: string) => void } | null>(null);
  function askWhichAccount(err: unknown, open: (programId: string) => void): boolean {
    const programs = (err as { code?: string; programs?: ProgramChoice[] } | null)?.code === "program_required" ? (err as { programs?: ProgramChoice[] }).programs : undefined;
    if (!programs?.length) return false;
    setAccountChoice({ programs, open });
    return true;
  }

  const meQuery = useQuery({
    queryKey: ["portal-me", portalToken],
    enabled: !!portalToken,
    queryFn: () =>
      apiFetch<PortalMeResponse>("/portal/api/me", {
        headers: { Authorization: `Bearer ${portalToken}` },
      }, portalCtx),
  });

  const me = meQuery.data;
  // A person the partner invited (team member) rather than the partner: owner-only settings are hidden.
  const memberViewer = me?.viewer?.role === "member" ? me.viewer : null;
  // A brand previewing this partner: the partner's own account tab is hidden.
  const brandPreview = me?.viewer?.preview === true;
  // Tax and account settings belong to the partner only (not team members or a brand preview).
  const visibleTabIds: PortalTab[] = OSS_PORTAL_TABS.filter((id) => !((memberViewer || brandPreview) && (id === "recruit" || id === "account")));

  // A link names its program. Signed in to another one, the partner gets the named program: switched to when
  // it's theirs too, else its sign-in page. A team member or a brand preview stays on the account it was opened for.
  const namesOtherProgram = Boolean(
    me?.program && queryProgramId && !memberViewer && !brandPreview && me.program.id !== queryProgramId && me.program.slug !== queryProgramId,
  );
  const linkedMembership = namesOtherProgram
    ? me?.joinedPrograms?.find((jp) => jp.programId === queryProgramId || jp.programSlug === queryProgramId)
    : undefined;
  const wantsOtherProgramSignIn = namesOtherProgram && !linkedMembership && publicProgQuery.data?.data != null && publicProgQuery.data.data.id !== me?.program.id;
  const [linkedSwitchFailed, setLinkedSwitchFailed] = useState(false);
  useEffect(() => {
    if (!linkedMembership || linkedSwitchFailed) return;
    void switchToMembership(linkedMembership.affiliateId).catch(() => setLinkedSwitchFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedMembership?.affiliateId]);

  /** Opens another of the partner's programs. The page loads again, so nothing of the previous brand stays on it. */
  async function switchToMembership(affiliateId: string): Promise<void> {
    const res = await apiFetch<{ token: string; programId: string }>(
      "/portal/api/switch-program",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${portalToken}` },
        body: JSON.stringify({ affiliateId }),
      },
    );
    localStorage.setItem("of_portal_token", res.token);
    openProgram(res.programId);
  }

  // Email verification: confirm an emailed link once on arrival, then refresh the session view.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const verifyTok = new URLSearchParams(window.location.search).get("verify_email");
    if (!verifyTok) return;
    scrubSensitiveUrlParams(["verify_email"]);
    apiFetch<{ signInAgain?: boolean }>("/portal/api/verify-email/confirm", { method: "POST", body: JSON.stringify({ token: verifyTok }) })
      .then((res) => {
        notify(
          res.signInAgain
            ? t("portal.verifyEmailSignInAgain", undefined, "Email address confirmed. To keep your account safe, sign in with an emailed link or set a new password.")
            : t("portal.verifyEmailSuccess"),
        );
        void meQuery.refetch();
      })
      .catch(() => notify(t("portal.verifyEmailFailed"), "error"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const contractsQuery = useQuery({
    queryKey: ["portal-contracts", portalToken],
    enabled: !!portalToken,
    queryFn: () =>
      apiFetch<{ data: PortalContractItem[] }>("/portal/api/contracts", {
        headers: { Authorization: `Bearer ${portalToken}` },
      }, portalCtx),
  });

  const dealsQuery = useQuery({
    queryKey: ["portal-deals", portalToken],
    enabled: !!portalToken,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          prospect_email: string;
          company_name: string;
          estimated_value_minor: number;
          currency: string;
          status: string;
          expires_at: number;
        }>;
      }>("/portal/api/deals", {
        headers: { Authorization: `Bearer ${portalToken}` },
      }, portalCtx),
  });

  useEffect(() => {
    const progWithI18n = me?.program as (typeof me extends { program: infer P } ? P : Record<string, unknown>) & {
      i18nOverrides?: CustomI18nOverrides;
    };
    if (progWithI18n?.i18nOverrides) {
      setCustomOverrides(progWithI18n.i18nOverrides);
    }
    if (me?.affiliate) {
      if (typeof window !== "undefined" && me.affiliate.email) {
        localStorage.setItem("of_creator_email", me.affiliate.email.toLowerCase());
      }
      if (typeof window !== "undefined") {
        try {
          setLinkCopiedOnce(localStorage.getItem(`of_portal_link_copied_${me.affiliate.id}`) === "1");
        } catch {
          // Storage unavailable: the checklist falls back to click counts.
        }
      }
      if (me.affiliate.payout_method_type) setPayoutRail(me.affiliate.payout_method_type);
      // The legal name comes only from a saved tax form, and the signature is always typed by the partner.
      if (!taxLegalName && me.taxProfile?.legal_name) setTaxLegalName(me.taxProfile.legal_name);
      // A preview or a session opened by the brand's app sees that a form exists, not what is in it.
      if (me.taxProfile && !me.taxProfile.identity_hidden) {
        const savedEntity = me.taxProfile.entity_type;
        if (savedEntity === "individual" || savedEntity === "llc" || savedEntity === "corporation") {
          setTaxEntityType(savedEntity);
        }
        setTaxFormType(me.taxProfile.tax_form_type as "W9" | "W8BEN" | "W8BENE" | "DAC7");
        setTaxCountry(me.taxProfile.country_code);
        // A suggestion the partner can change; only countries Stripe supports.
        const taxCc = (me.taxProfile.country_code ?? "").toUpperCase();
        if ((STRIPE_CONNECT_COUNTRIES as readonly string[]).includes(taxCc)) setStripeCountry((prev) => prev || taxCc);
        setTaxTinLast4(me.taxProfile.tin_last4);
        if (me.taxProfile.vat_id) setTaxVatId(me.taxProfile.vat_id);
        if (me.taxProfile.birth_date) setTaxBirthDate(me.taxProfile.birth_date);
        if (me.taxProfile.business_reg_number) setTaxBusinessReg(me.taxProfile.business_reg_number);
      }
    }
    if (me?.balance && me.balance.payable_minor > 0) {
      setWithdrawAmountMinor(me.balance.payable_minor);
    }
    const firstOpenBrief = me?.campaigns?.find(isBriefOpenForPosts);
    if (!selectedCampaignId && firstOpenBrief) {
      setSelectedCampaignId(firstOpenBrief.id);
    }
  }, [me?.affiliate?.id, me?.balance?.payable_minor, me?.campaigns?.length]);

  // The colors of the program on screen: the partner's own, or the one they are about to sign in to.
  const shownBranding = (namesOtherProgram ? null : me?.program?.branding_json) || publicProgQuery.data?.data?.branding_json || null;
  const branding = useMemo(() => readProgramBranding(shownBranding), [shownBranding]);
  const brandColor = branding.primaryColor || boot.primaryColorHex || "#5b6f00";
  /** The program's own contact, for questions only the brand can answer. */
  const supportLine = (program: string) =>
    branding.supportEmail ? (
      <p className="of-muted" style={{ textAlign: "center", fontSize: 12.5, margin: 0 }}>
        {t("portal.supportContact", { program }, "Questions about {{program}}? Write to")}{" "}
        <a href={`mailto:${branding.supportEmail}`}>
          <bdi>{branding.supportEmail}</bdi>
        </a>
      </p>
    ) : null;

  useEffect(() => {
    applyBootTheme({ ...boot, primaryColorHex: brandColor });
    return () => {
      if (typeof document !== "undefined") {
        document.getElementById("of-custom-css")?.remove();
        document.documentElement.style.setProperty("--brand", "#5b6f00");
        document.documentElement.style.setProperty("--brand-on", "#fcfcf8");
      }
    };
  }, [brandColor]);

  /**
   * Authenticated file download for Media Kit creatives — never embeds `portalToken` in URL query strings (`FE-02`).
   */
  async function downloadCreativeFile(creativeId: string, filename: string) {
    const headers = new Headers();
    headers.set("X-OpenFiliate-Locale", getActiveLocale());
    if (boot.orgId) headers.set("X-OpenFiliate-Org", boot.orgId);
    if (portalToken) headers.set("Authorization", `Bearer ${portalToken}`);

    const res = await fetch(`/portal/api/creatives/${encodeURIComponent(creativeId)}/file`, {
      method: "GET",
      headers,
      credentials: "include",
    });
    if (!res.ok) {
      throw new Error(t("portal.assetDownloadFailedStatus", { status: res.status }, "Download failed (error {{status}}). Try again."));
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function handlePortalSignOut() {
    await runLocked("portal-signout", async () => {
      const tok = portalToken;
      await clearStoredAuthState("portal", tok);
      await authClient.signOut().catch(() => {});
      if (typeof window !== "undefined") {
        try {
          localStorage.removeItem("of_creator_email");
        } catch {
          // Ignore storage errors
        }
      }
      setCustomOverrides({});
      setPortalToken("");
      setEmail("");
      setPayoutDest("");
      qc.clear();
    });
  }

  async function handlePortalAuth(e?: React.FormEvent, chosenProgramId?: string) {
    e?.preventDefault();
    await runLocked("portal-auth", async () => {
      setAuthError(null);
      setBusy(true);
      try {
        if (authView === "join") {
          if (inviteToken) {
            const res = await apiFetch<{ token: string }>(
              `/portal/api/invitations/${encodeURIComponent(inviteToken)}/accept`,
              {
                method: "POST",
                body: JSON.stringify({
                  displayName,
                  password,
                  referralHandle: preferredHandle || undefined,
                  preferredCouponCode: preferredCode || undefined,
                  applicationAnswers: { social_handle: socialHandle, ...customAnswers },
                }),
              },
              publicPortalCtx,
            );
            localStorage.setItem("of_portal_token", res.token);
            setPortalToken(res.token);
            setInviteToken("");
            scrubSensitiveUrlParams(["invite"]);
            setAuthView("login");
            void navigate({
              to: location.pathname === "/join" || location.pathname === "/portal/join" ? "/portal" : ".",
              search: (prev) => ({ ...prev, invite: undefined, recruiter: undefined }),
              replace: true,
            });
            notify(t("portal.inviteAccepted", undefined, "Invitation accepted. Welcome aboard!"));
          } else {
            const res = await apiFetch<{ token?: string | null; reapplied?: boolean; message?: string }>(
              "/portal/api/join",
              {
                method: "POST",
                body: JSON.stringify({
                  email,
                  password,
                  displayName,
                  referralHandle: preferredHandle || undefined,
                  preferredCouponCode: preferredCode || undefined,
                  recruiterHandle: recruiterHandle || undefined,
                  programId: publicProgQuery.data?.data?.id || queryProgramId || undefined,
                  programSlug: queryProgramId || undefined,
                  applicationAnswers: { social_handle: socialHandle, ...customAnswers },
                }),
              },
              publicPortalCtx,
            );
            if (!storePortalSession(res.token)) {
              // No session came back (never store "undefined"): show the server's message instead.
              setAuthError(res.message || t("portal.authFailed", undefined, "We couldn't sign you in. Check your email and password and try again."));
              return;
            }
            if (email.trim()) localStorage.setItem("of_creator_email", email.trim().toLowerCase());
            setAuthView("login");
            void navigate({
              to: location.pathname === "/join" || location.pathname === "/portal/join" ? "/portal" : ".",
              search: (prev) => ({ ...prev, invite: undefined, recruiter: undefined }),
              replace: true,
            });
            notify(res.reapplied && res.message ? res.message : t("portal.welcomeJoined", undefined, "Welcome! Your partner account is set up."));
          }
        } else {
          const res = await apiFetch<{ token: string }>(
            "/portal/api/login",
            {
              method: "POST",
              body: JSON.stringify({
                email,
                password,
                ...(chosenProgramId ? { programId: chosenProgramId } : signInProgram),
              }),
            },
            publicPortalCtx,
          );
          localStorage.setItem("of_portal_token", res.token);
          if (email.trim()) localStorage.setItem("of_creator_email", email.trim().toLowerCase());
          if (chosenProgramId) return openProgram(chosenProgramId);
          setPortalToken(res.token);
          notify(t("portal.signedIn", undefined, "You're signed in."));
        }
      } catch (err) {
        if (askWhichAccount(err, (programId) => void handlePortalAuth(undefined, programId))) return;
        setAuthError(err instanceof Error ? err.message : t("portal.authFailed", undefined, "We couldn't sign you in. Check your email and password and try again."));
      } finally {
        setBusy(false);
      }
    });
  }

  const isPendingCommissionStatus = (status: string) => {
    const s = status.toLowerCase();
    return s === "pending" || s === "pending_hold" || s === "flagged_hold";
  };
  const commissionTypeLabel = (tier: number, externalOrderId?: string | null) =>
    tier === 2
      ? t("portal.commissionTypeReferredPartner", undefined, "From a partner you referred")
      : !externalOrderId
        ? t("portal.commissionTypeBonus", undefined, "Bonus")
        : t("portal.commissionTypeDirect", undefined, "Your sale");

  const conversionColumns: ColumnDef<PortalMeResponse["conversions"][number], unknown>[] = [
    { accessorKey: "external_order_id", header: t("portal.colOrderRef", undefined, "Order"), cell: (i) => <span className="of-mono">{String(i.getValue())}</span> },
    {
      accessorKey: "created_at",
      header: t("portal.colDate", undefined, "Date"),
      cell: (i) => <span className="of-muted">{new Date(Number(i.getValue())).toLocaleDateString()}</span>,
    },
    { accessorKey: "channel", header: t("portal.colChannel", undefined, "Channel"), cell: (i) => <span className="of-badge">{String(i.getValue())}</span> },
    {
      accessorKey: "net_basis_amount_minor",
      header: t("portal.colOrderValue", undefined, "Order value"),
      cell: (i) => formatMoney(Number(i.getValue()), me?.program.currency ?? "USD"),
    },
    {
      accessorKey: "your_commission_minor",
      header: t("portal.colYourCommission", undefined, "Your commission"),
      cell: (i) => (
        <PortalEarningAmount
          amountMinor={Number(i.getValue() ?? 0)}
          currency={me?.program.currency ?? "USD"}
          status={i.row.original.status}
          formatMoney={formatMoney}
          t={t}
        />
      ),
    },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) => <PortalEarningStatus status={String(i.getValue())} t={t} />,
    },
  ];

  const fmtPortalDate = (ms: number | null | undefined) => (ms ? new Date(ms).toLocaleDateString() : "");

  type CommissionRow = NonNullable<PortalMeResponse["recentCommissions"]>[number];
  const commissionColumns: ColumnDef<CommissionRow, unknown>[] = [
    {
      accessorKey: "external_order_id",
      header: t("portal.colOrderSource", undefined, "Order / source"),
      cell: (i) => <span className="of-mono">{String(i.getValue() || t("portal.sourceSponsorshipBonus", undefined, "Sponsorship or bonus"))}</span>,
    },
    {
      accessorKey: "commission_tier",
      header: t("portal.colCommissionType", undefined, "Type"),
      cell: (i) => <span className="of-badge">{commissionTypeLabel(Number(i.getValue()), (i.row.original as { external_order_id?: string | null }).external_order_id)}</span>,
    },
    {
      accessorKey: "amount_minor",
      header: t("portal.colCommission", undefined, "Commission"),
      cell: (i) => (
        <PortalEarningAmount
          amountMinor={Number(i.getValue())}
          currency={i.row.original.currency || me?.program.currency || "USD"}
          status={i.row.original.status}
          formatMoney={formatMoney}
          t={t}
        />
      ),
    },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) => <PortalEarningStatus status={String(i.getValue())} t={t} maturesAt={i.row.original.matures_at} fmtDate={fmtPortalDate} />,
    },
    {
      accessorKey: "matures_at",
      header: t("portal.colAvailableOn", undefined, "Available on"),
      // Only pending commissions have a meaningful "available on" date.
      cell: (i) =>
        isPendingCommissionStatus(i.row.original.status) ? (
          <span className="of-muted">{new Date(Number(i.getValue())).toLocaleDateString()}</span>
        ) : (
          <span className="of-muted">—</span>
        ),
    },
  ];

  if (magicToken) {
    return (
      <main id="main" tabIndex={-1} className="of-portal-wrap" style={{ maxWidth: 440, paddingTop: 48 }}>
        <div className="of-card" style={{ padding: 24 }}>
          <MagicLinkConfirmCard
            t={t}
            errorText={(err) => (err instanceof Error ? err.message : null)}
            onCancel={() => setMagicToken("")}
            onConfirm={async () => {
              const res = await apiFetch<{ token: string; returnTo?: string | null }>(
                "/portal/api/auth/magic-link/consume",
                { method: "POST", body: JSON.stringify({ token: magicToken }) },
                publicPortalCtx,
              );
              localStorage.setItem("of_portal_token", res.token);
              setPortalToken(res.token);
              setMagicToken("");
              notify(t("portal.signedIn", undefined, "You're signed in."));
              const back = sanitizeInternalRedirectPath(res.returnTo, "");
              if (back && back !== `${window.location.pathname}${window.location.search}`) {
                const parsed = parseInternalHref(back);
                if (!parsed.isExternal) {
                  void navigate({
                    to: parsed.to,
                    search: Object.keys(parsed.search).length > 0 ? (parsed.search as never) : undefined,
                    replace: true,
                  });
                }
              }
            }}
          />
        </div>
      </main>
    );
  }

  if (resetToken && !resetCompleted) {
    return (
      <main id="main" tabIndex={-1} className="of-portal-wrap" style={{ maxWidth: 440, paddingTop: 48 }}>
        <div className="of-card of-stack" style={{ padding: 24 }}>
          <h2 style={{ margin: 0, fontSize: 24 }}>{t("auth.resetNewPasswordTitle")}</h2>
          <p className="of-muted" style={{ margin: 0 }}>{t("portal.resetPasswordHelp", undefined, "Enter a new password (at least 8 characters) for your partner account.")}</p>
          <label className="of-label" htmlFor="portal-reset-password">
            {t("portal.newPasswordLabel", undefined, "New password (at least 8 characters)")}
          </label>
          <input
            id="portal-reset-password"
            className="of-input"
            type="password"
            minLength={8}
            autoComplete="new-password"
            value={newResetPassword}
            onChange={(e) => setNewResetPassword(e.target.value)}
            aria-describedby={authError ? "portal-reset-error" : undefined}
            aria-invalid={authError ? true : undefined}
          />
          {authError && (
            <div id="portal-reset-error" role="alert" className="of-badge of-badge-err" style={{ padding: "8px 12px" }}>
              {authError}
            </div>
          )}
          <button
            className="of-btn of-btn-primary"
            disabled={isLocked("portal-reset") || newResetPassword.length < 8}
            onClick={() =>
              void runLocked("portal-reset", async () => {
                setAuthError(null);
                try {
                  await apiFetch(
                    "/portal/api/reset-password",
                    {
                      method: "POST",
                      body: JSON.stringify({ token: resetToken, newPassword: newResetPassword }),
                    },
                    publicPortalCtx,
                  );
                  setResetCompleted(true);
                  setResetToken("");
                  scrubSensitiveUrlParams(["reset"]);
                  notify(t("portal.passwordUpdated", undefined, "Password updated. Sign in below."));
                } catch (err) {
                  setAuthError(err instanceof Error ? err.message : t("portal.passwordResetFailed", undefined, "Couldn't update your password. The link may have expired — request a new one."));
                }
              })
            }
          >
            {t("auth.saveNewPassword")}
          </button>
        </div>
      </main>
    );
  }

  const wantsProgramJoin = Boolean(
    authView === "join" &&
      (inviteToken ||
        recruiterHandle ||
        (queryProgramId &&
          me?.program &&
          me.program.id !== queryProgramId &&
          me.program.slug !== queryProgramId &&
          !(me.joinedPrograms ?? []).some(
            (jp) => jp.programId === queryProgramId || jp.programSlug === queryProgramId,
          ))),
  );

  // Two-factor sign-in: the session is valid but still needs the authenticator (or recovery) code.
  if (portalToken && meQuery.isError && (meQuery.error as { code?: string } | null)?.code === "two_factor_required") {
    return (
      <PortalTwoFactorPrompt
        t={t}
        apiFetch={(path, init) => apiFetch(path, init)}
        onDone={(tok) => {
          localStorage.setItem("of_portal_token", tok);
          setPortalToken(tok);
        }}
        onCancel={() => {
          void apiFetch("/portal/api/logout", { method: "POST", body: "{}" }).catch(() => {});
          localStorage.removeItem("of_portal_token");
          setPortalToken("");
        }}
      />
    );
  }

  const meErrorStatus = meQuery.isError ? (meQuery.error as { status?: number } | null)?.status : undefined;
  const meUnauthorized = meQuery.isError && meErrorStatus === 401;

  if (portalToken && meQuery.isError && !meUnauthorized && !wantsProgramJoin) {
    return (
      <main id="main" tabIndex={-1} className="of-portal-wrap" style={{ maxWidth: 470, paddingTop: 44 }}>
        <div className="of-card of-stack" role="alert" style={{ padding: 24, gap: 12 }}>
          <div className="of-row" style={{ gap: 10 }}>
            <AlertCircle size={18} color="var(--err)" aria-hidden="true" />
            <strong>{t("portal.meLoadErrorTitle", undefined, "Couldn't load your dashboard")}</strong>
          </div>
          <p className="of-muted" style={{ margin: 0 }}>
            {t(
              "portal.meLoadErrorBody",
              undefined,
              "Something went wrong on our side or your connection dropped. Your account and earnings are safe.",
            )}
          </p>
          <div className="of-row" style={{ gap: 8 }}>
            <button
              type="button"
              className="of-btn of-btn-primary"
              disabled={meQuery.isFetching}
              onClick={() => void meQuery.refetch()}
            >
              {meQuery.isFetching ? t("common.pleaseWait") : t("portal.retry", undefined, "Try again")}
            </button>
            <button
              type="button"
              className="of-btn"
              disabled={isLocked("portal-signout")}
              onClick={() => void handlePortalSignOut()}
            >
              <LogOut size={13} aria-hidden="true" /> {t("common.signOut")}
            </button>
          </div>
        </div>
      </main>
    );
  }

  if (!portalToken || meUnauthorized || wantsProgramJoin || wantsOtherProgramSignIn) {
    const pubProg = publicProgQuery.data?.data;
    const sharedPrograms = !inviteToken && !magicToken ? publicProgQuery.data?.programs : undefined;
    return (
      <main id="main" tabIndex={-1} className="of-portal-wrap" style={{ maxWidth: 470, paddingTop: 44 }}>
        <div className="of-macos-window of-stack" style={{ padding: 26, background: "var(--surface)" }}>
          <div className="of-row" style={{ justifyContent: "space-between", gap: 8 }}>
            <div className="of-brand" style={{ padding: 0 }}>
              <TenantProgramMark brandName={pubProg?.name ?? boot.brandName} primaryColorHex={brandColor} logoUrl={branding.logoUrl} size={32} />
              <span>{pubProg?.name ?? boot.brandName}</span>
            </div>
            <div className="of-row" style={{ gap: 6 }}>
              <LanguageSwitcher compact />
              <span className="of-badge of-badge-brand">
                {pubProg?.buyerDiscountLabel
                  ? t("portal.offerBadge", { offer: pubProg.buyerDiscountLabel }, "Customer offer: {{offer}}")
                  : t("nav.partnerPortal")}
              </span>
            </div>
          </div>

          {inviteToken && invitePreviewQuery.data?.valid && (
            <div className="of-card of-stack" style={{ padding: "12px 14px", gap: 4, background: "var(--brand-tint)", borderColor: "var(--brand)" }}>
              <div className="of-row" style={{ justifyContent: "space-between" }}>
                <strong style={{ fontSize: 13 }}>
                  {t("portal.inviteTitle", { program: invitePreviewQuery.data.programName }, "You're invited to {{program}}")}
                </strong>
                <span className="of-badge of-badge-ok">
                  {invitePreviewQuery.data.customRateBps
                    ? t("portal.inviteCustomRate", { pct: invitePreviewQuery.data.customRateBps / 100 }, "{{pct}}% commission")
                    : t("portal.joinInstantApproval", undefined, "Instant approval")}
                </span>
              </div>
              {invitePreviewQuery.data.personalMessage && (
                <div className="of-muted" style={{ fontSize: 12.5 }}>
                  “{invitePreviewQuery.data.personalMessage}”
                </div>
              )}
            </div>
          )}
          {inviteToken && invitePreviewQuery.isError && (
            <div className="of-badge of-badge-err" style={{ padding: "8px 12px", borderRadius: 10 }}>
              {t("portal.inviteExpired", undefined, "This invitation link has expired or was already used. If you already set a password, sign in below.")}
            </div>
          )}
          {!inviteToken && authView === "join" && pubProg && (
            <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
              {/* Only show terms the server actually returned — never invented defaults. */}
              {pubProg.commissionSummary ? (
                <span className="of-badge of-badge-ok">
                  {t("portal.joinEarn", { terms: pubProg.commissionSummary }, "Earn {{terms}}")}
                </span>
              ) : typeof pubProg.defaultRatePct === "number" && pubProg.defaultRatePct > 0 && (
                <span className="of-badge of-badge-ok">
                  {pubProg.recurrenceMode === "one_time"
                    ? t("portal.joinRateOneTime", { rate: pubProg.defaultRatePct }, "Earn {{rate}}% per sale")
                    : t("portal.joinRateRecurring", { rate: pubProg.defaultRatePct }, "Earn {{rate}}% on recurring payments")}
                </span>
              )}
              {typeof pubProg.cookieWindowDays === "number" && pubProg.cookieWindowDays > 0 && (
                <span className="of-badge">
                  {t(
                    "portal.joinCookieWindow",
                    { days: pubProg.cookieWindowDays },
                    "Sales count for {{days}} days after a click",
                  )}
                </span>
              )}
              {typeof pubProg.autoApprove === "boolean" && (
                <span className="of-badge">
                  {pubProg.autoApprove
                    ? t("portal.joinInstantApproval", undefined, "Instant approval")
                    : t("portal.joinReviewedByBrand", undefined, "Applications are reviewed by the brand")}
                </span>
              )}
              {pubProg.requireBusinessEmail === true && (
                <span className="of-badge">{t("portal.joinBusinessEmailOnly", undefined, "Use your work email to apply to this program.")}</span>
              )}
            </div>
          )}
          {pubProg?.landingPage && (
            <ProgramLanding
              t={t}
              page={pubProg.landingPage}
              commissionSummary={pubProg.commissionSummary ?? null}
              buyerDiscountLabel={pubProg.buyerDiscountLabel ?? null}
              ratePct={pubProg.defaultRatePct ?? null}
              flatAmountMinor={pubProg.commissionTerms?.calcType === "flat" ? pubProg.commissionTerms.flatAmountMinor : null}
              currency={pubProg.currency ?? "USD"}
              onApply={() => {
                setAuthView("join");
                (globalThis as { document?: { querySelector?: (s: string) => { scrollIntoView?: (o: unknown) => void } | null } }).document
                  ?.querySelector?.(".of-tabs")
                  ?.scrollIntoView?.({ block: "start", behavior: "smooth" });
              }}
            />
          )}
          {recruiterHandle && (
            <div className="of-badge of-badge-brand" style={{ padding: "8px 12px", borderRadius: 10 }}>
              {t("portal.invitedByPartner", { handle: recruiterHandle }, "Invited by @{{handle}}")}
            </div>
          )}

          {accountChoice ? (
            <ProgramChooser
              title={t("portal.chooseAccountTitle", undefined, "Which program do you want to open?")}
              hint={t("portal.chooseAccountHint", undefined, "You're a partner of several programs with this email. Each one has its own account.")}
              programs={accountChoice.programs}
              disabled={busy}
              onChoose={accountChoice.open}
            />
          ) : sharedPrograms?.length ? (
            <ProgramChooser
              title={t("portal.chooseProgramTitle", undefined, "Choose a partner program")}
              hint={t("portal.chooseProgramHint", undefined, "Several brands use this page. Choose the one you work with or want to join.")}
              programs={sharedPrograms}
              onChoose={openProgram}
            />
          ) : (
          <>
          <h1 className="of-sr-only">
            {authView === "join"
              ? t("portal.joinHeading", { program: pubProg?.name ?? boot.brandName }, "Join the {{program}} partner program")
              : t("portal.signInHeading", { program: pubProg?.name ?? boot.brandName }, "Sign in to the {{program}} partner portal")}
          </h1>
          <div className="of-tabs">
            <button type="button" className={`of-tab ${authView === "login" ? "active" : ""}`} onClick={() => setAuthView("login")}>
              {t("portal.signInTab")}
            </button>
            <button type="button" className={`of-tab ${authView === "join" ? "active" : ""}`} onClick={() => setAuthView("join")}>
              {t("portal.joinTab")}
            </button>
          </div>

          {authView === "login" && magicMode ? (
            <MagicLinkRequestForm
              t={t}
              idPrefix="portal-magic"
              initialEmail={email}
              errorText={(err) => (err instanceof Error ? err.message : null)}
              onUsePassword={() => setMagicMode(false)}
              onRequest={async (target) => {
                setEmail(target);
                await apiFetch(
                  "/portal/api/auth/magic-link/request",
                  {
                    method: "POST",
                    body: JSON.stringify({
                      email: target,
                      ...signInProgram,
                      returnTo: `${window.location.pathname}${window.location.search}`,
                    }),
                  },
                  publicPortalCtx,
                );
              }}
            />
          ) : (
            <form className="of-stack" style={{ gap: 12 }} onSubmit={handlePortalAuth}>
              {!inviteToken && pubProg?.googleOAuthEnabled && (
                <>
                  <button
                    type="button"
                    className="of-btn of-btn-lg"
                    disabled={busy}
                    onClick={(e) => {
                      if (authView === "join") {
                        // Same application as the email path: name, required answers and the terms first.
                        const form = e.currentTarget.form;
                        const needed = form
                          ? Array.from(form.querySelectorAll<HTMLInputElement>("#portal-join-name, [id^='portal-join-field-'], #portal-join-terms"))
                          : [];
                        for (const el of needed) {
                          if (!el.reportValidity()) return;
                        }
                        if (!acceptedTerms || !displayName.trim()) return;
                        storeGoogleJoinForm({ displayName, preferredHandle, preferredCode, socialHandle, customAnswers, acceptedTerms: true });
                      }
                      const sp = new URLSearchParams(window.location.search);
                      sp.delete("sso");
                      sp.delete("reset");
                      sp.delete("invite");
                      sp.set("oauth_google", authView === "join" ? "join" : "login");
                      void authClient.signIn.social({
                        provider: "google",
                        callbackURL: `${window.location.origin}${window.location.pathname}?${sp.toString()}`,
                      });
                    }}
                    style={{
                      width: "100%",
                      justifyContent: "center",
                      gap: 10,
                      background: "var(--surface)",
                      border: "1px solid var(--border)",
                      fontWeight: 600,
                    }}
                  >
                    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
                      <path
                        fill="#4285F4"
                        d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v2.98h3.86c2.26-2.09 3.56-5.17 3.56-8.8z"
                      />
                      <path
                        fill="#34A853"
                        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-2.98c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M5.27 14.31c-.24-.72-.38-1.49-.38-2.31s.14-1.59.38-2.31V6.6H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.4l3.98-3.09z"
                      />
                      <path
                        fill="#EA4335"
                        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.6l3.98 3.09c.95-2.85 3.6-4.94 6.73-4.94z"
                      />
                    </svg>
                    <span>
                      {authView === "join"
                        ? t("portal.applyWithGoogle", undefined, "Apply with Google")
                        : t("portal.continueWithGoogle", undefined, "Continue with Google")}
                    </span>
                  </button>
                  <div className="of-row" style={{ gap: 10, color: "var(--muted)", fontSize: 12 }}>
                    <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
                    <span>{t("portal.orContinueWithEmail", undefined, "or continue with email")}</span>
                    <div style={{ flex: 1, height: 1, background: "var(--border)" }} />
                  </div>
                </>
              )}
              {authView === "join" && (
                <div className="of-grid-2" style={{ gap: 10 }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-join-name">{t("portal.displayNameLabel", undefined, "Your name or brand name")}</label>
                    <input
                      id="portal-join-name"
                      className="of-input"
                      placeholder="Alex Creates"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-join-handle">{t("portal.handleLabel", undefined, "Link name (optional)")}</label>
                    <input
                      id="portal-join-handle"
                      className="of-input"
                      placeholder="alex"
                      value={preferredHandle}
                      onChange={(e) => setPreferredHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))}
                    />
                  </div>
                </div>
              )}
              <div className="of-field">
                <label className="of-label" htmlFor="portal-auth-email">{t("auth.creatorEmailLabel")}</label>
                <input
                  id="portal-auth-email"
                  className="of-input"
                  type="email"
                  autoComplete="email"
                  aria-describedby={authError ? "portal-auth-error" : undefined}
                  aria-invalid={authError ? true : undefined}
                  placeholder="alex@creator.io"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  readOnly={Boolean(inviteToken && invitePreviewQuery.data?.email && authView === "join")}
                  required={!inviteToken}
                />
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-auth-password">{authView === "join"
                    ? t("portal.passwordLabelNew", undefined, "Password (at least 8 characters)")
                    : t("auth.passwordLabel")}
                </label>
                <input
                  id="portal-auth-password"
                  className="of-input"
                  type="password"
                  autoComplete={authView === "join" ? "new-password" : "current-password"}
                  aria-describedby={authError ? "portal-auth-error" : undefined}
                  aria-invalid={authError ? true : undefined}
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              </div>
              {authView === "join" && (
                <>
                  <div className="of-grid-2" style={{ gap: 10 }}>
                    <div className="of-field">
                      <label className="of-label" htmlFor="portal-join-code">{t("portal.preferredCodeLabel", undefined, "Preferred promo code (optional)")}</label>
                      <input
                        id="portal-join-code"
                        className="of-input"
                        placeholder="ALEX20"
                        value={preferredCode}
                        onChange={(e) => setPreferredCode(e.target.value.toUpperCase())}
                      />
                    </div>
                    {!(pubProg?.customSignupFields ?? []).some((f) => /social|channel/i.test(`${f.key} ${f.label}`)) && (
                      <div className="of-field">
                        <label className="of-label" htmlFor="portal-join-social">{t("portal.socialLabel", undefined, "Main social channel (optional)")}</label>
                        <input
                          id="portal-join-social"
                          className="of-input"
                          placeholder="@alexcreates (120k)"
                          value={socialHandle}
                          onChange={(e) => setSocialHandle(e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                  {(pubProg?.customSignupFields?.length ?? 0) > 0 && (
                    <div className="of-stack" style={{ gap: 8 }}>
                      {pubProg!.customSignupFields.map((field) => (
                        <div key={field.key} className="of-field">
                          <label className="of-label" htmlFor={`portal-join-field-${field.key}`}>{field.label}</label>
                          <input
                            id={`portal-join-field-${field.key}`}
                            className="of-input"
                            required={Boolean(field.required)}
                            value={customAnswers[field.key] ?? ""}
                            onChange={(e) => setCustomAnswers((prev) => ({ ...prev, [field.key]: e.target.value }))}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                  <label
                    className="of-row"
                    style={{ cursor: "pointer", fontSize: 12.5, color: "var(--muted)", flexWrap: "nowrap", alignItems: "flex-start", gap: 8 }}
                  >
                    <input
                      id="portal-join-terms"
                      type="checkbox"
                      style={{ marginTop: 2, flexShrink: 0 }}
                      checked={acceptedTerms}
                      onChange={(e) => setAcceptedTerms(e.target.checked)}
                      required
                    />
                    <span>
                      {t("portal.termsAgreePrefix", undefined, "I agree to the program terms")}{" "}
                      (<button
                        type="button"
                        style={{ background: "none", border: "none", color: "var(--brand)", padding: 0, cursor: "pointer", textDecoration: "underline", fontWeight: 600 }}
                        onClick={() => setShowTermsModal(true)}
                      >
                        {t("portal.readTerms", undefined, "Read terms")}
                      </button>)
                    </span>
                  </label>
                </>
              )}
              {authError && (
                <div id="portal-auth-error" role="alert" className="of-badge of-badge-err" style={{ padding: "8px 12px", borderRadius: 8 }}>
                  {authError}
                </div>
              )}
              {forgotSent && (
                <div role="status" className="of-badge of-badge-ok" style={{ padding: "8px 12px", borderRadius: 8 }}>
                  {forgotSent}
                </div>
              )}
              <button
                type="submit"
                className="of-btn of-btn-primary"
                disabled={busy || isLocked("portal-auth") || (authView === "join" && !acceptedTerms)}
                style={{ width: "100%" }}
              >
                {busy ? t("common.pleaseWait") : authView === "join" ? t("portal.joinCta") : t("portal.signInCta")}
              </button>
              {authView === "login" && (
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  style={{ width: "100%" }}
                  disabled={isLocked("portal-forgot")}
                  onClick={() =>
                    void runLocked("portal-forgot", async () => {
                      if (!email.trim()) {
                        setAuthError(t("portal.forgotNeedsEmail", undefined, "Enter your email above and we'll send you a reset link."));
                        return;
                      }
                      setAuthError(null);
                      try {
                        const r = await apiFetch<{ message: string }>(
                          "/portal/api/forgot-password",
                          {
                            method: "POST",
                            body: JSON.stringify({ email: email.trim(), ...signInProgram }),
                          },
                          publicPortalCtx,
                        );
                        setForgotSent(r.message);
                      } catch (err) {
                        setForgotSent(null);
                        setAuthError(
                          err instanceof Error
                            ? err.message
                            : t("portal.forgotPasswordFailed", undefined, "Couldn't send the reset email. Please try again."),
                        );
                      }
                    })
                  }
                >
                  {t("auth.forgotPasswordLink")}
                </button>
              )}
              {authView === "login" && (
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  style={{ width: "100%" }}
                  onClick={() => {
                    setMagicMode(true);
                    setAuthError(null);
                    setForgotSent(null);
                  }}
                >
                  {t("auth.magicLinkInstead", undefined, "Email me a sign-in link instead")}
                </button>
              )}
            </form>
          )}
          </>
          )}

          {supportLine(pubProg?.name ?? boot.brandName)}
          {!boot.hidePoweredBy && (
            <div className="of-muted" style={{ textAlign: "center", fontSize: 11.5 }}>
              {t("portal.poweredBy")}
            </div>
          )}
        </div>

        <ModalDialog
          open={showTermsModal}
          onClose={() => setShowTermsModal(false)}
          title={t("portal.programTermsTitle", undefined, "Program terms")}
          maxWidth={560}
        >
          <pre className="of-code" style={{ whiteSpace: "pre-wrap", fontSize: 12, maxHeight: 320 }}>
            {pubProg?.terms_markdown ||
              t(
                "portal.noProgramTerms",
                undefined,
                "This program hasn't published separate terms yet. Contact the brand if you have questions before joining.",
              )}
          </pre>
        </ModalDialog>
      </main>
    );
  }

  // The link is for another of the partner's programs: nothing of this one is shown while it opens.
  if (linkedMembership && !linkedSwitchFailed) {
    return (
      <main id="main" tabIndex={-1} className="of-portal-wrap" style={{ maxWidth: 470, paddingTop: 44 }}>
        <p role="status" className="of-muted">
          {t("portal.openingProgram", { program: linkedMembership.programName }, "Opening {{program}}…")}
        </p>
      </main>
    );
  }

  // Never fall back to a placeholder domain: without a landing page there is nothing real to share.
  const baseLanding = me?.program.primary_landing_url?.trim() || "";
  const hasLandingPage = Boolean(baseLanding);
  const deepLinkValidation = buildValidatedMerchantDeepLink({
    deepUrl,
    baseLanding,
    referralHandle: me?.affiliate.referral_handle ?? "partner",
    sub1,
    sub2,
    utmCampaign,
    t,
  });
  const newLinkMode = chosenLinkMode ?? defaultLinkMode(deepLinkValidation.url);

  const shortOrigin = boot.shortLinkOrigin || (typeof window !== "undefined" ? window.location.origin : "");
  const cleanShortPaths = Boolean((boot as { shortLinkCleanPaths?: boolean }).shortLinkCleanPaths);
  const formatShortUrl = (slug: string) =>
    cleanShortPaths ? `${shortOrigin}/${slug}` : `${shortOrigin}/r/${slug}`;

  // Only a real, active code is ever shown (never an invented fallback).
  const primaryCoupon: string | null = me?.coupons.find((c) => c.status === "active")?.code ?? null;
  const promoCardUrl = `/portal/api/promo-card.svg?code=${encodeURIComponent(primaryCoupon ?? "")}&brand=${encodeURIComponent(me?.program.name ?? boot.brandName)}&handle=${encodeURIComponent(me?.affiliate.referral_handle ?? "partner")}&color=${encodeURIComponent(brandColor)}`;
  const recruitUrl = `${typeof window !== "undefined" ? window.location.origin : ""}/portal/join?recruiter=${encodeURIComponent(me?.affiliate.referral_handle ?? "")}&programId=${encodeURIComponent(me?.program.id ?? "")}`;
  const minPayoutMinor = me?.program.minPayoutMinor ?? 0;
  // The default short link only exists if the server created it; otherwise share the full link.
  const defaultShortSlug = (me?.affiliate as { defaultShortLinkSlug?: string | null } | undefined)?.defaultShortLinkSlug ?? null;
  // App stores ignore `via`: there the short link is the one that counts (labels go on it instead).
  const isStoreLink = Boolean(appStoreOf(deepLinkValidation.url) && defaultShortSlug && !deepUrl.trim());
  const builtDeepLink = !hasLandingPage
    ? ""
    : isStoreLink
      ? withLinkLabels(formatShortUrl(defaultShortSlug!), { sub1, sub2, utmCampaign })
      : deepLinkValidation.url;
  const primaryShortUrl = me ? (defaultShortSlug ? formatShortUrl(defaultShortSlug) : builtDeepLink) : "";

  const hasPayoutDetails = Boolean(me?.affiliate.has_payout_details || me?.affiliate.hasPayoutDetails);
  const savedPayoutMethod = me?.affiliate.payout_method_type ?? me?.affiliate.payoutMethodType ?? null;
  const maskedPayoutDestination =
    me?.affiliate.payout_destination_masked ?? me?.affiliate.payoutDestinationMasked ?? null;
  const maskedPayoutSummary = hasPayoutDetails
    ? maskedPayoutDestination ?? t("portal.payoutDestinationOnFile", undefined, "Saved account on file")
    : "";

  const holdWindowDays = me?.program.holdWindowDays ?? null;
  const holdWindowText =
    typeof holdWindowDays === "number" && holdWindowDays > 0
      ? t(
          "portal.holdWindowText",
          { days: holdWindowDays },
          "Commissions become available {{days}} days after the sale.",
        )
      : typeof holdWindowDays === "number"
        ? t("portal.holdWindowNone", undefined, "Commissions become available right after the sale is confirmed.")
        : null;

  const payoutSchedule = me?.program.payoutSchedule;
  // The server's reasons the next payout can't happen yet; when it gives any, there is no date.
  const nextPayoutBlockKinds: PayoutBlockKind[] = normalizePayoutBlockReasons(
    me?.nextPayoutBlockedBy ?? payoutSchedule?.nextPayoutBlockedBy,
  );
  const nextPayoutAt: number | null =
    nextPayoutBlockKinds.length > 0 ? null : (me?.nextPayoutAt !== undefined ? me.nextPayoutAt : payoutSchedule?.nextPayoutAt) ?? null;
  const payoutScheduleText = (() => {
    if (!payoutSchedule && nextPayoutAt == null) return null;
    const when = nextPayoutAt ? new Date(nextPayoutAt).toLocaleDateString() : null;
    if (when) {
      if (payoutSchedule?.frequency === "monthly_1st") return t("portal.nextPayoutMonthly", { date: when }, "Next payout: {{date}} (paid monthly)");
      if (payoutSchedule?.frequency === "weekly") return t("portal.nextPayoutWeekly", { date: when }, "Next payout: {{date}} (paid weekly)");
      return t("portal.nextPayoutDate", { date: when }, "Next payout: {{date}}");
    }
    // No date: the reasons are listed separately.
    if (nextPayoutBlockKinds.length > 0) return null;
    if (payoutSchedule?.frequency === "instant_on_request") {
      return t("portal.payoutOnRequest", undefined, "Paid soon after you request a payout");
    }
    return t("portal.payoutManual", undefined, "Paid when the brand runs payouts");
  })();
  const taxFormRequired = payoutSchedule?.requiresVerifiedTaxForm ?? true;
  // A form past its expiry date counts as expired even if the server still says "verified".
  const taxStatus = isTaxProfileExpired(me?.taxProfile) ? "expired" : (me?.taxProfile?.status ?? null);
  const taxExpiredOn = me?.taxProfile?.expires_at ? new Date(me.taxProfile.expires_at).toLocaleDateString() : null;

  const isCoolingPeriodActive = Boolean(
    payoutCoolingNotice ||
      (me?.affiliate.payout_updated_at != null && Date.now() - me.affiliate.payout_updated_at < 86_400_000),
  );

  const activeContracts = contractsQuery.data?.data ?? [];
  const unsignedMandatoryContracts = activeContracts.filter(
    (c) => !c.accepted_at && c.require_acceptance_before_payout === 1,
  );

  const payableMinor = me?.balance.payable_minor ?? 0;
  const amountToMinimumMinor = Math.max(0, minPayoutMinor - payableMinor);
  const minimumProgressPct =
    minPayoutMinor > 0 ? Math.max(0, Math.min(100, Math.round((Math.max(0, payableMinor) / minPayoutMinor) * 100))) : 100;

  const stripeSetupUnfinished = savedPayoutMethod === "stripe_connect" && me?.stripeOnboardingComplete === false;
  // Only the methods this program accepts (the default list when it doesn't say).
  const offeredPayoutMethods = resolvePortalPayoutMethods(me?.acceptedPayoutMethods ?? me?.program.acceptedPayoutMethods);
  const selectedPayoutRail = offeredPayoutMethods.includes(payoutRail) ? payoutRail : "";
  /** Partner-facing payout history: a request and the transfer that paid it share one row. */
  const payoutHistory: MergedPayoutRow[] = mergePortalPayoutHistory(me?.payoutRequests, me?.payoutItems);
  const openPayoutRequest = findOpenPayoutRequest(me?.payoutRequests);
  const payoutBlockCtx = {
    shortfall: me && amountToMinimumMinor > 0 ? formatMoney(amountToMinimumMinor, me.balance.currency) : null,
    minimum: me && minPayoutMinor > 0 ? formatMoney(minPayoutMinor, me.balance.currency) : null,
    taxExpiredOn,
  };
  /** Each reason the next payout can't happen yet, in plain words. */
  const nextPayoutBlockTexts: string[] = nextPayoutBlockKinds
    .map((k) => describePayoutBlock(k, t, payoutBlockCtx))
    .filter((s): s is string => Boolean(s));

  /** Why "Request Payout" is disabled, in plain words (empty when it can be used). */
  const cashoutBlockReasons: string[] = (() => {
    if (!me) return [];
    const out: string[] = [];
    if (openPayoutRequest) {
      out.push(
        t(
          "portal.requestInProgress",
          { ref: openPayoutRequest.invoice_number },
          "Request {{ref}} is in progress. You can cancel it in Payout history.",
        ),
      );
    }
    // A partner who left the program can still withdraw what they already earned.
    const leftProgram = me.affiliate.status === "paused" && me.affiliate.leftProgram === true;
    const local =
      me.affiliate.status !== "active" && !leftProgram
        ? t("portal.cashoutBlockedNotActive", undefined, "Payouts unlock once the brand approves your account.")
        : !hasPayoutDetails
          ? t("portal.cashoutBlockedNoMethod", undefined, "Add a payout method below before requesting a payout.")
          : stripeSetupUnfinished
            ? t("portal.stripeSetupUnfinished", undefined, "Stripe setup isn't finished.")
            : unsignedMandatoryContracts.length > 0
              ? t("portal.cashoutBlockedAgreement", undefined, "Sign the required partner agreement before requesting a payout.")
              : payableMinor <= 0
                ? t("portal.cashoutBlockedNoBalance", undefined, "You don't have an available balance to cash out yet.")
                : amountToMinimumMinor > 0
                  ? t(
                      "portal.cashoutBlockedMinimum",
                      { amount: formatMoney(amountToMinimumMinor, me.balance.currency) },
                      "You need {{amount}} more to cash out.",
                    )
                  : null;
    if (local) out.push(local);
    // Server reasons that also stop a request (tax, the 24-hour hold and manual programs only delay
    // the payout itself, so they are shown under "Next payout" instead). Without a local reason the
    // server knows something the page doesn't.
    if (!local) {
      for (const k of nextPayoutBlockKinds) {
        if (!blocksPayoutRequest(k) || (k === "request_open" && openPayoutRequest)) continue;
        const text = describePayoutBlock(k, t, payoutBlockCtx);
        if (text && !out.includes(text)) out.push(text);
      }
    }
    return out;
  })();
  const cashoutBlockReason: string | null = cashoutBlockReasons[0] ?? null;

  function renderMinimumProgress() {
    if (!me || minPayoutMinor <= 0 || payableMinor < 0 || amountToMinimumMinor <= 0) return null;
    return (
      <div className="of-stack" style={{ gap: 4, marginTop: 6 }}>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={minimumProgressPct}
          aria-label={t("portal.minimumProgressLabel", undefined, "Progress toward the minimum payout")}
          style={{ height: 6, borderRadius: 999, background: "var(--border)", overflow: "hidden" }}
        >
          <div style={{ width: `${minimumProgressPct}%`, height: "100%", background: "var(--brand)" }} />
        </div>
        <span className="of-muted" style={{ fontSize: 12 }}>
          {t(
            "portal.amountToMinimum",
            {
              amount: formatMoney(amountToMinimumMinor, me.balance.currency),
              min: formatMoney(minPayoutMinor, me.balance.currency),
            },
            "You need {{amount}} more to cash out (minimum {{min}}).",
          )}
        </span>
      </div>
    );
  }

  function markLinkCopied() {
    if (!me) return;
    setLinkCopiedOnce(true);
    try {
      localStorage.setItem(`of_portal_link_copied_${me.affiliate.id}`, "1");
    } catch {
      // Ignore storage errors
    }
  }

  function renderCappedNote(count: number, total?: number) {
    if (count < 30) return null;
    return (
      <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
        {typeof total === "number" && total > count
          ? t("portal.showingLatestOf", { count: 30, total }, "Showing your latest {{count}} of {{total}}.")
          : t("portal.showingLatest", { count: 30 }, "Showing your latest {{count}}.")}
      </p>
    );
  }

  const allCommissions = me?.recentCommissions ?? [];
  const filteredCommissions = allCommissions.filter((cm) => {
    if (commissionStatusFilter === "all") return true;
    const s = cm.status.toLowerCase();
    if (commissionStatusFilter === "pending") return s === "pending" || s === "pending_hold" || s === "flagged_hold";
    if (commissionStatusFilter === "payable") return s === "payable" || s === "approved";
    if (commissionStatusFilter === "processing") return s === "locked" || s === "sent" || s === "processing";
    if (commissionStatusFilter === "paid") return s === "paid" || s === "settled";
    if (commissionStatusFilter === "refunded") return s === "clawed_back" || s === "voided" || s === "partially_refunded";
    return true;
  });

  function renderContractsSection() {
    if (contractsQuery.isError) {
      return (
        <div className="of-card of-row" role="alert" style={{ justifyContent: "space-between", gap: 10, borderColor: "var(--err-border)" }}>
          <span style={{ fontSize: 13 }}>
            {t("portal.contractsLoadError", undefined, "Couldn't load your partner agreements.")}
          </span>
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={contractsQuery.isFetching}
            onClick={() => void contractsQuery.refetch()}
          >
            {t("portal.retry", undefined, "Try again")}
          </button>
        </div>
      );
    }
    if (activeContracts.length === 0) return null;
    return (
      <div className="of-card of-stack" style={{ borderColor: unsignedMandatoryContracts.length > 0 ? "var(--warn-border)" : "var(--ok-border)" }}>
        <div className="of-card-header">
          <h3 className="of-card-title">
            <FileText size={16} /> {t("portal.contractsTitle")}
          </h3>
          <span className={`of-badge ${unsignedMandatoryContracts.length > 0 ? "of-badge-warn" : "of-badge-ok"}`}>
            {unsignedMandatoryContracts.length > 0
              ? t(
                  "portal.contractsPendingCount",
                  { count: unsignedMandatoryContracts.length },
                  "{{count}} waiting for your signature",
                )
              : t("portal.contractSignedBadge")}
          </span>
        </div>
        <div className="of-stack" style={{ gap: 10 }}>
          {activeContracts.map((ct) => {
            const isSigned = Boolean(ct.accepted_at);
            // The partner types their own name; it's never prefilled on their behalf.
            const signerDraft = contractSignerNames[ct.id] ?? "";
            const signerInputId = `portal-contract-signer-${ct.id}`;
            return (
              <div key={ct.id} className="of-card" style={{ background: "var(--bg)", padding: 14 }}>
                <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                  <div>
                    <div className="of-row" style={{ gap: 8 }}>
                      <strong>{ct.title}</strong>
                      <span className="of-badge">v{ct.version}</span>
                      {ct.require_acceptance_before_payout === 1 && !isSigned && (
                        <span className="of-badge of-badge-warn">{t("portal.contractRequired", undefined, "Required before you can be paid")}</span>
                      )}
                    </div>
                    {ct.summary_note && (
                      <div className="of-muted" style={{ fontSize: 12.5, marginTop: 3 }}>
                        {ct.summary_note}
                      </div>
                    )}
                  </div>
                  <div className="of-row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="of-btn of-btn-sm"
                      onClick={() => setContractPreview(ct)}
                    >
                      {t("portal.readAgreement", undefined, "Read agreement")}
                    </button>
                    {isSigned && (
                      <StatusBadge
                        status="verified"
                        showIcon
                        label={`${t("portal.contractSignedBadge")}${ct.signer_full_name ? ` (${ct.signer_full_name})` : ""}`}
                      />
                    )}
                  </div>
                </div>
                {!isSigned && (
                  <div className="of-row" style={{ gap: 8, marginTop: 10, flexWrap: "wrap" }}>
                    <input
                      id={signerInputId}
                      aria-label={t("portal.contractSignerLabel", { title: ct.title }, "Your full legal name to sign {{title}}")}
                      className="of-input"
                      style={{ flex: 1, minWidth: 200 }}
                      autoComplete="name"
                      placeholder={t("portal.signerNameLabel", undefined, "Type your full legal name to sign")}
                      value={signerDraft}
                      onChange={(e) =>
                        setContractSignerNames((prev) => ({ ...prev, [ct.id]: e.target.value }))
                      }
                    />
                    <button
                      type="button"
                      className="of-btn of-btn-primary of-btn-sm"
                      disabled={isLocked(`contract-${ct.id}`) || signerDraft.trim().length < 2}
                      onClick={() =>
                        void runLocked(`contract-${ct.id}`, async () => {
                          try {
                            await apiFetch(`/portal/api/contracts/${encodeURIComponent(ct.id)}/accept`, {
                              method: "POST",
                              headers: { Authorization: `Bearer ${portalToken}` },
                              body: JSON.stringify({ signerFullName: signerDraft.trim() }),
                            });
                            await qc.invalidateQueries({ queryKey: ["portal-contracts"] });
                            notify(t("portal.contractSigned", { title: ct.title }, "You signed {{title}}."));
                          } catch (err) {
                            notify(err instanceof Error ? err.message : t("portal.contractSignFailed", undefined, "Couldn't sign the agreement. Try again."), "error");
                          }
                        })
                      }
                    >
                      <CheckCircle2 size={13} /> {t("portal.acceptContractBtn")}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <main id="main" tabIndex={-1} className="of-portal-wrap">
      <div className="of-row" style={{ justifyContent: "space-between", marginBottom: 18 }}>
        <div className="of-brand" style={{ padding: 0 }}>
          <TenantProgramMark brandName={me?.program.name ?? boot.brandName} primaryColorHex={brandColor} logoUrl={branding.logoUrl} size={34} />
          <div>
            <h1 style={{ margin: 0, fontFamily: "inherit", fontWeight: 700, fontSize: 16, lineHeight: "inherit", letterSpacing: "inherit" }}>
              {me?.program.name ?? boot.brandName}
            </h1>
            <div className="of-muted" style={{ fontSize: 12 }}>
              @{me?.affiliate.referral_handle} •{" "}
              <StatusBadge status={me?.affiliate.status} style={{ fontSize: 10.5, padding: "1px 7px" }} />
              {me?.affiliate.groupName ? ` • ${me.affiliate.groupName}` : ""}
              {me?.affiliate.commissionSummary ? ` • ${me.affiliate.commissionSummary}` : ""}
              {me?.affiliate.clicksTotal !== undefined
                ? ` • ${t("portal.clicksCount", { count: me.affiliate.clicksTotal }, "{{count}} clicks")}`
                : ""}
            </div>
          </div>
        </div>
        <div className="of-row" style={{ gap: 8 }}>
          <LanguageSwitcher
            compact
            onSelectLocale={(code) => {
              if (portalToken) {
                apiFetch("/portal/api/locale", {
                  method: "PATCH",
                  headers: { Authorization: `Bearer ${portalToken}` },
                  body: JSON.stringify({ locale: code }),
                }).catch(() => {});
              }
            }}
          />
          {me && me.emailVerified === false && (
            <button
              type="button"
              className="of-btn of-btn-sm"
              title={t("portal.verifyEmailBanner")}
              data-testid="portal-verify-email"
              onClick={async () => {
                try {
                  await apiFetch("/portal/api/verify-email/send", {
                    method: "POST",
                    headers: { Authorization: `Bearer ${portalToken}` },
                  }, portalCtx);
                  notify(t("portal.verifyEmailSent"));
                } catch (err) {
                  notify(err instanceof Error ? err.message : t("portal.verifyEmailFailed"), "error");
                }
              }}
            >
              {t("portal.verifyEmailResend")}
            </button>
          )}
          {(me?.joinedPrograms?.length ?? 0) > 1 && (
            <select
              className="of-select"
              style={{ width: "auto", flex: "1 1 160px", padding: "6px 12px", fontSize: 12.5 }}
              aria-label={t("portal.switchProgramLabel", undefined, "Switch program")}
              value={me!.affiliate.id}
              disabled={isLocked("portal-switch-program")}
              onChange={(e) => {
                const targetAffiliateId = e.target.value;
                if (!targetAffiliateId || targetAffiliateId === me!.affiliate.id) return;
                void runLocked("portal-switch-program", async () => {
                  try {
                    await switchToMembership(targetAffiliateId);
                  } catch (err) {
                    notify(
                      err instanceof Error ? err.message : t("portal.switchProgramFailed", undefined, "Couldn't switch programs. Please try again."),
                      "error",
                    );
                  }
                });
              }}
            >
              {me!.joinedPrograms!.map((jp) => (
                <option key={jp.affiliateId} value={jp.affiliateId}>
                  {t(
                    "portal.programOption",
                    { program: jp.programName, amount: formatMoney(jp.payableMinor, jp.currency) },
                    "{{program}} ({{amount}} available)",
                  )}
                </option>
              ))}
            </select>
          )}
          {me && !memberViewer && !brandPreview && (
            <button
              type="button"
              className="of-btn of-btn-sm"
              data-testid="portal-account-btn"
              onClick={() => {
                selectTab("account");
                setTimeout(() => document.getElementById("portal-account")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
              }}
            >
              {t("portal.accountTitle", undefined, "Your account")}
            </button>
          )}
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={isLocked("portal-signout")}
            onClick={() => void handlePortalSignOut()}
          >
            <LogOut size={13} /> {t("common.signOut")}
          </button>
        </div>
      </div>

      {me && me.affiliate.status !== "active" && (
        <div
          className="of-card of-row"
          style={{
            marginBottom: 16,
            justifyContent: "space-between",
            background: me.affiliate.status === "pending" ? "var(--warn-bg)" : "var(--err-bg)",
            borderColor: me.affiliate.status === "pending" ? "var(--warn-border)" : "var(--err-border)",
          }}
        >
          <div className="of-row" style={{ gap: 10 }}>
            <AlertCircle size={16} color={me.affiliate.status === "pending" ? "var(--warn)" : "var(--err)"} />
            <span style={{ fontSize: 13 }}>
              {me.affiliate.status === "pending"
                ? t(
                    "portal.pendingReviewNotice",
                    undefined,
                    "Your application is being reviewed by the brand. Your link, promo codes and payouts unlock as soon as you're approved.",
                  )
                : me.affiliate.status === "paused"
                  ? t(
                      "portal.pausedNotice",
                      undefined,
                      "Your partnership is paused. While paused, your links and codes don't earn new commission and payouts are on hold; your history stays here. Contact the brand to resume.",
                    )
                  : t(
                      "portal.inactiveNotice",
                      undefined,
                      "Your partner account isn't active right now. Contact the brand team if you have questions.",
                    )}
              {me.affiliate.status === "pending" && me.affiliate.appliedAt ? (
                <span className="of-muted" style={{ display: "block", fontSize: 12, marginTop: 2 }}>
                  {t(
                    "portal.appliedOn",
                    { date: new Date(me.affiliate.appliedAt).toLocaleDateString() },
                    "Applied {{date}}. You'll get an email as soon as the brand decides.",
                  )}
                </span>
              ) : null}
              {me.affiliate.status === "paused" && me.affiliate.statusReason ? (
                <span style={{ display: "block", fontSize: 12.5, marginTop: 2 }}>
                  {t("portal.statusReason", { reason: me.affiliate.statusReason }, "Note: {{reason}}")}
                </span>
              ) : null}
            </span>
          </div>
          {me.affiliate.status === "pending" && (
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={isLocked("portal-check-status")}
              onClick={() =>
                void runLocked("portal-check-status", async () => {
                  const res = await meQuery.refetch();
                  if (res.isError || !res.data) {
                    notify(t("portal.checkStatusFailed", undefined, "Couldn't check your status. Please try again."), "error");
                    return;
                  }
                  const nextStatus = res.data.affiliate.status;
                  if (nextStatus === "active") {
                    notify(t("portal.checkStatusApproved", undefined, "You're approved! Your link and code are ready."));
                  } else if (nextStatus === "pending") {
                    notify(t("portal.checkStatusPending", undefined, "Still under review. This page updates once the brand approves you."));
                  } else {
                    notify(t("portal.checkStatusOther", { status: nextStatus }, "Your account status is: {{status}}."));
                  }
                })
              }
            >
              {isLocked("portal-check-status") ? t("common.pleaseWait") : t("portal.checkStatus", undefined, "Check status")}
            </button>
          )}
        </div>
      )}

      <div
        className="of-tabs of-portal-desktop-tabs"
        role="tablist"
        aria-label={t("portal.tabsAria", undefined, "Partner portal sections")}
        style={{ marginBottom: 18 }}
        onKeyDown={(e) => handlePortalTabListKeyDown(e, visibleTabIds, tab, selectTab)}
      >
        {(
          [
            ["home", t("portal.tabHome")],
            ["share", t("portal.tabLinks")],
            ["campaigns", t("portal.tabCampaigns")],
            ["kit", t("portal.tabMedia")],
            ["earnings", t("portal.tabEarnings")],
            ["recruit", t("portal.tabTax")],
            ["account", t("portal.tabAccount", undefined, "Account")],
          ] as const
        )
          .filter(([id]) => visibleTabIds.includes(id)).map(([id, label]) => (
          <button
            key={id}
            id={portalTabDomId(id)}
            type="button"
            role="tab"
            data-portal-tab={id}
            aria-selected={tab === id}
            aria-controls={PORTAL_TABPANEL_ID}
            tabIndex={tab === id ? 0 : -1}
            className={`of-tab ${tab === id ? "active" : ""}`}
            onClick={() => selectTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={PORTAL_TABPANEL_ID} aria-labelledby={portalTabDomId(tab)}>
      {meQuery.isLoading && (
        <div className="of-card" role="status" aria-live="polite">
          {t("portal.loadingDashboard", undefined, "Loading your dashboard…")}
        </div>
      )}

      {/* TAB 1: HOME */}
      {me && memberViewer && (
        <PortalTeamMemberBanner t={t} ownerName={me.affiliate.display_name} memberEmail={memberViewer.email ?? ""} />
      )}
      {me && brandPreview && <PortalBrandPreviewBanner t={t} partnerName={me.affiliate.display_name} />}
      {me && tab === "home" && (
        <PortalUnreadMessagesNotice t={t} count={me.unreadMessages ?? 0} brandName={me.program.name ?? ""} />
      )}

      {me && tab === "home" && (
        <div className="of-stack">
          {unsignedMandatoryContracts.length > 0 && renderContractsSection()}

          {me.affiliate.status === "active" && (() => {
            const linkStepDone = linkCopiedOnce || (me.affiliate.clicksTotal ?? 0) > 0;
            const agreementsRequired = activeContracts.some((c) => c.require_acceptance_before_payout === 1);
            const steps: Array<{ id: string; done: boolean; title: string; detail: string; actionLabel?: string; onAction?: () => void }> = [
              {
                id: "link",
                done: linkStepDone,
                title: t("portal.setupStepShare", undefined, "Share your link"),
                detail: linkStepDone
                  ? t("portal.setupStepShareDone", undefined, "Done — keep sharing to earn more.")
                  : hasLandingPage
                    ? t("portal.setupStepShareTodo", undefined, "Copy your link below and post it where your audience will see it.")
                    : t("portal.setupStepShareBlocked", undefined, "Waiting for the brand to set a landing page."),
              },
              {
                id: "payout",
                done: hasPayoutDetails && !stripeSetupUnfinished,
                title: t("portal.setupStepPayout", undefined, "Add a payout method"),
                detail: stripeSetupUnfinished
                  ? t("portal.stripeSetupUnfinished", undefined, "Stripe setup isn't finished.")
                  : hasPayoutDetails
                    ? t("portal.setupStepPayoutDone", { method: payoutMethodLabel(savedPayoutMethod) }, "Payouts go to your {{method}} account.")
                    : t("portal.setupStepPayoutTodo", undefined, "Tell us where to send your earnings."),
                actionLabel: stripeSetupUnfinished
                  ? t("portal.stripeContinueSetup", undefined, "Continue setup")
                  : hasPayoutDetails
                    ? undefined
                    : t("portal.setupStepPayoutAction", undefined, "Add payout method"),
                onAction: () => selectTab("earnings"),
              },
            ];
            if (taxFormRequired) {
              steps.push({
                id: "tax",
                done: taxStatus === "verified",
                // While the brand reviews it there is nothing for the partner to submit.
                title:
                  taxStatus === "pending_review"
                    ? t("portal.taxWaitingReview", undefined, "Waiting for the brand's review")
                    : t("portal.setupStepTax", undefined, "Submit your tax form"),
                detail:
                  taxStatus === "verified"
                    ? t("portal.setupStepTaxDone", undefined, "Your tax form is approved.")
                    : taxStatus === "expired"
                      ? taxExpiredOn
                        ? t("portal.taxExpiredOn", { date: taxExpiredOn }, "Expired on {{date}} — submit a new form")
                        : t("portal.taxExpired", undefined, "Expired — submit a new form")
                      : taxStatus === "pending_review"
                        ? t("portal.setupStepTaxReview", undefined, "Submitted — waiting for the brand to review it.")
                        : taxStatus === "rejected"
                          ? t("portal.setupStepTaxRejected", undefined, "The brand asked for changes. Update and resubmit your form.")
                          : t("portal.setupStepTaxTodo", undefined, "Required before you can be paid."),
                actionLabel: taxStatus === "verified" || taxStatus === "pending_review" ? undefined : t("portal.setupStepTaxAction", undefined, "Open tax form"),
                onAction: () => selectTab("recruit"),
              });
            }
            if (agreementsRequired) {
              steps.push({
                id: "agreements",
                done: unsignedMandatoryContracts.length === 0,
                title: t("portal.setupStepAgreements", undefined, "Sign required agreements"),
                detail:
                  unsignedMandatoryContracts.length === 0
                    ? t("portal.setupStepAgreementsDone", undefined, "All required agreements are signed.")
                    : t(
                        "portal.setupStepAgreementsTodo",
                        { count: unsignedMandatoryContracts.length },
                        "{{count}} {{count|agreement|agreements}} {{count|needs your|need your}} signature before you can cash out.",
                      ),
                actionLabel: unsignedMandatoryContracts.length === 0 ? undefined : t("portal.setupStepAgreementsAction", undefined, "Review and sign"),
                onAction: () => selectTab("recruit"),
              });
            }
            const doneCount = steps.filter((st) => st.done).length;
            return (
              <>
                <div className="of-card of-stack" style={{ gap: 10 }} data-testid="portal-your-link">
                  <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                    <h3 className="of-card-title" style={{ margin: 0 }}>
                      <Link2 size={16} aria-hidden="true" /> {t("portal.yourLinkTitle", undefined, "Your link")}
                    </h3>
                    {hasLandingPage && (
                      <button type="button" className="of-btn of-btn-sm" onClick={() => selectTab("share")}>
                        {t("portal.yourLinkMore", undefined, "More link options")}
                      </button>
                    )}
                  </div>
                  {hasLandingPage ? (
                    <>
                      <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
                        <code className="of-mono" style={{ flex: "1 1 220px", wordBreak: "break-all", fontSize: 14 }}>
                          {primaryShortUrl}
                        </code>
                        <button
                          type="button"
                          className="of-btn of-btn-primary"
                          onClick={async () => {
                            if (await copyWithFeedback(primaryShortUrl, t("portal.linkCopied", undefined, "Link copied."))) {
                              markLinkCopied();
                            }
                          }}
                        >
                          <Copy size={14} aria-hidden="true" /> {t("portal.copyLink")}
                        </button>
                      </div>
                      <span className="of-muted" style={{ fontSize: 12 }}>
                        {t("portal.yourLinkHelp", undefined, "Anyone who buys after clicking this link is credited to you.")}
                      </span>
                    </>
                  ) : (
                    <p className="of-muted" style={{ margin: 0 }}>
                      {t(
                        "portal.noLandingPage",
                        undefined,
                        "This program hasn't set a landing page yet, so there's no link to share. Contact the brand to set one up.",
                      )}
                    </p>
                  )}
                </div>

                {!memberViewer && !brandPreview && doneCount < steps.length && (
                  <div className="of-card of-stack" style={{ gap: 10 }} data-testid="portal-setup-checklist">
                    <div className="of-row" style={{ justifyContent: "space-between" }}>
                      <h3 className="of-card-title" style={{ margin: 0 }}>
                        {t("portal.setupChecklistTitle", undefined, "Finish setting up")}
                      </h3>
                      <span className="of-badge">
                        {t("portal.setupChecklistProgress", { done: doneCount, total: steps.length }, "{{done}} of {{total}} done")}
                      </span>
                    </div>
                    <ol className="of-stack" style={{ gap: 8, listStyle: "none", margin: 0, padding: 0 }}>
                      {steps.map((st) => (
                        <li key={st.id} className="of-row" style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                          <div className="of-row" style={{ gap: 8, alignItems: "flex-start", flex: "1 1 220px" }}>
                            {st.done ? (
                              <CheckCircle2 size={16} color="var(--ok, #2e7d32)" aria-hidden="true" />
                            ) : (
                              <Circle size={16} color="var(--muted)" aria-hidden="true" />
                            )}
                            <div>
                              <strong style={{ fontSize: 13 }}>
                                {st.title}{" "}
                                <span className="of-muted" style={{ fontWeight: 400 }}>
                                  ({st.done ? t("portal.setupStepDone", undefined, "done") : t("portal.setupStepToDo", undefined, "to do")})
                                </span>
                              </strong>
                              <div className="of-muted" style={{ fontSize: 12.5 }}>{st.detail}</div>
                            </div>
                          </div>
                          {!st.done && st.actionLabel && st.onAction && (
                            <button type="button" className="of-btn of-btn-sm" onClick={st.onAction}>
                              {st.actionLabel}
                            </button>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </>
            );
          })()}

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 14 }}>
            <div className="of-card">
              <div className="of-kpi-label">{t("portal.pendingNotPayable", undefined, "Pending (not yet payable)")}</div>
              <div className="of-kpi-val">{formatMoney(me.balance.pending_minor, me.balance.currency)}</div>
              <div className="of-kpi-sub">{holdWindowText ?? t("portal.pendingHoldSub")}</div>
            </div>
            <div className="of-card">
              <div className="of-kpi-label">{t("portal.availableBalance")}</div>
              <div className="of-kpi-val" style={{ color: me.balance.payable_minor < 0 ? "#b42318" : "var(--brand)" }}>
                {formatMoney(me.balance.payable_minor, me.balance.currency)}
              </div>
              <div className="of-kpi-sub">
                {me.balance.payable_minor < 0
                  ? t("portal.refundAdjustment", undefined, "Refund adjustment — future commissions cover this first")
                  : me.balance.locked_minor > 0
                    ? t("portal.processingAmount", { amount: formatMoney(me.balance.locked_minor, me.balance.currency) }, "Being paid out: {{amount}}")
                    : minPayoutMinor > 0
                      ? t("portal.minCashOut", { amount: formatMoney(minPayoutMinor, me.balance.currency) })
                      : null}
              </div>
              {renderMinimumProgress()}
              {payoutScheduleText ? (
                <div className="of-kpi-sub" style={{ marginTop: 4 }}>{payoutScheduleText}</div>
              ) : nextPayoutBlockTexts.length > 0 ? (
                <div className="of-kpi-sub" style={{ marginTop: 4 }}>
                  {t("portal.noPayoutDateReason", { reason: nextPayoutBlockTexts[0] }, "No payout date yet: {{reason}}")}
                </div>
              ) : null}
            </div>
            <div className="of-card">
              <div className="of-kpi-label">{t("portal.lifetimePaid")}</div>
              <div className="of-kpi-val">{formatMoney(me.balance.lifetime_paid_minor, me.balance.currency)}</div>
              <div className="of-kpi-sub">{t("portal.verifiedPayouts")}</div>
            </div>
            <div className="of-card">
              <div className="of-kpi-label">{t("portal.clicksAndOrders", undefined, "Clicks & orders")}</div>
              <div className="of-kpi-val">{me.affiliate.clicksTotal ?? 0}</div>
              <div className="of-kpi-sub">
                {me.conversions.length >= 30
                  ? t("portal.ordersCountCapped", { count: 30 }, "{{count}}+ referred orders")
                  : t("portal.ordersCount", { count: me.conversions.length }, "{{count}} referred orders")}
              </div>
            </div>
            <div className="of-card">
              <div className="of-kpi-label">{t("portal.activeCustomers")}</div>
              <div className="of-kpi-val">{me.trialFunnel ? me.trialFunnel.activePaid : "—"}</div>
              {me.trialFunnel && (
                <div className="of-kpi-sub">
                  {t(
                    "portal.customersBreakdown",
                    { trialing: me.trialFunnel.trialing, total: me.trialFunnel.totalCustomers },
                    "{{trialing}} on free trial • {{total}} total",
                  )}
                </div>
              )}
            </div>
          </div>

          {(me.topSources?.length ?? 0) > 0 && (
            <div className="of-card" aria-labelledby="of-top-sources-title">
              <div className="of-kpi-label" id="of-top-sources-title">
                {t("portal.topSourcesTitle", undefined, "Where your clicks come from (last 30 days)")}
              </div>
              <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0, display: "grid", gap: 6 }}>
                {(() => {
                  const max = Math.max(1, ...(me.topSources ?? []).map((s) => s.clicks));
                  return (me.topSources ?? []).map((s) => (
                    <li key={s.domain ?? "direct"} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto", gap: 8, alignItems: "center", fontSize: 13 }}>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={s.domain ?? undefined}>
                          {s.domain ?? t("portal.topSourcesDirect", undefined, "Direct, apps or private browsing")}
                        </span>
                        <span aria-hidden="true" style={{ display: "block", height: 4, marginTop: 3, borderRadius: 2, background: "var(--accent, currentColor)", opacity: 0.55, width: `${Math.max(4, Math.round((s.clicks / max) * 100))}%` }} />
                      </span>
                      <span className="of-muted" style={{ fontVariantNumeric: "tabular-nums" }}>
                        {t("portal.clicksCount", { count: s.clicks.toLocaleString() }, "{{count}} clicks")}
                      </span>
                    </li>
                  ));
                })()}
              </ul>
            </div>
          )}

          {me.affiliate.status === "pending" ? (
            <div className="of-card" style={{ background: "var(--surface-2)" }}>
              <strong>{t("portal.applicationPendingTitle", undefined, "Application under review")}</strong>
              <p className="of-muted" style={{ margin: "4px 0 0", fontSize: 13 }}>
                {t(
                  "portal.applicationPendingBody",
                  undefined,
                  "Your promo code and referral link start working as soon as the brand approves your application.",
                )}
              </p>
            </div>
          ) : (
            <div className="of-card of-row" style={{ justifyContent: "space-between", background: "var(--surface-2)", flexWrap: "wrap", gap: 10 }}>
              <div>
                <div className="of-muted" style={{ fontSize: 12 }}>{t("portal.promoCodesTitle")}</div>
                {primaryCoupon ? (
                  <div className="of-mono" style={{ fontSize: 22, fontWeight: 700, letterSpacing: 3, marginTop: 4 }}>
                    {primaryCoupon}
                  </div>
                ) : (
                  <div style={{ marginTop: 4 }}>
                    {t("portal.noPromoCode", undefined, "No promo code yet.")}
                  </div>
                )}
              </div>
              <div className="of-row">
                {primaryCoupon ? (
                  <button
                    type="button"
                    className="of-btn of-btn-primary"
                    onClick={() =>
                      void copyWithFeedback(primaryCoupon, t("portal.codeCopied", { code: primaryCoupon }, "Code {{code}} copied."))
                    }
                  >
                    <Copy size={14} aria-hidden="true" /> {t("portal.copyCode")}
                  </button>
                ) : (
                  <button type="button" className="of-btn of-btn-primary" onClick={() => selectTab("share")}>
                    {t("portal.claimPromoCode", undefined, "Claim a promo code")}
                  </button>
                )}
                <button type="button" className="of-btn" onClick={() => selectTab("earnings")}>
                  <Wallet size={14} aria-hidden="true" /> {t("portal.mobileCashOut")}
                </button>
              </div>
            </div>
          )}

          {(me.announcements?.length ?? 0) > 0 && (
            <div className="of-card of-stack">
              <h3 className="of-card-title">
                <Megaphone size={16} /> {t("portal.announcementsTitle", undefined, "News from the brand")}
              </h3>
              {me.announcements!.map((ann) => (
                <div key={ann.id} className="of-card" style={{ background: "var(--bg)" }}>
                  <div className="of-row" style={{ justifyContent: "space-between" }}>
                    <strong>{ann.title}</strong>
                    <span className="of-muted" style={{ fontSize: 11.5 }}>
                      {new Date(ann.published_at).toLocaleDateString()}
                    </span>
                  </div>
                  <p className="of-muted" style={{ margin: "6px 0 0", whiteSpace: "pre-line" }}>{ann.body_markdown}</p>
                </div>
              ))}
            </div>
          )}

          {(me.bonuses?.length ?? 0) > 0 && (
            <div className="of-card of-stack">
              <h3 className="of-card-title">
                <Award size={16} /> {t("portal.bonusesTitle", undefined, "Bonuses you can earn")}
              </h3>
              <div className="of-grid-2">
                {me.bonuses!.map((b) => (
                  <div key={b.id} className="of-card" style={{ background: "var(--bg)" }}>
                    <div className="of-row" style={{ justifyContent: "space-between" }}>
                      <strong>{b.name}</strong>
                      <span className="of-badge of-badge-ok">+{formatMoney(b.bonus_amount_minor, me.balance.currency)}</span>
                    </div>
                    <div className="of-muted" style={{ marginTop: 6 }}>
                      {b.metric === "revenue_minor"
                        ? t("portal.bonusGoalRevenue", { amount: formatMoney(b.threshold_value, me.balance.currency) }, "Goal: {{amount}} in sales")
                        : t("portal.bonusGoalOrders", { count: b.threshold_value }, "Goal: {{count}} orders")}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: SHARE, LINKS & CODES */}
      {me && tab === "home" && <PortalContestsCard t={t} apiFetch={(path, init) => apiFetch(path, init)} />}
      {me && tab === "earnings" && <PortalRetainersCard t={t} apiFetch={(path, init) => apiFetch(path, init)} />}
      {me && tab === "home" && (
        <PortalMessagesPanel
          t={t}
          apiFetch={(path, init) => apiFetch(path, init)}
          brandName={me.program.name ?? ""}
          notify={notify}
          readOnly={brandPreview}
        />
      )}

      {me && tab === "share" && (
        <div className="of-stack">
          <div className="of-card of-stack">
            <h3 className="of-card-title">
              <Link2 size={16} /> {t("portal.referralLinksTitle")}
            </h3>
            {!hasLandingPage ? (
              <p className="of-muted" style={{ margin: 0 }}>
                {t(
                  "portal.noLandingPage",
                  undefined,
                  "This program hasn't set a landing page yet, so there's no link to share. Contact the brand to set one up.",
                )}
              </p>
            ) : (
            <div className="of-grid-2">
              <div className="of-stack" style={{ gap: 10 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-deep-url">
                    {t("portal.deepLinkLabel", undefined, "Link to a specific page (optional, must be on the brand's site)")}
                  </label>
                  <input
                    id="portal-deep-url"
                    className="of-input"
                    placeholder={baseLanding}
                    value={deepUrl}
                    onChange={(e) => setDeepUrl(e.target.value)}
                    aria-describedby={deepLinkValidation.warning ? "portal-deep-url-warning" : undefined}
                  />
                  {deepLinkValidation.warning && (
                    <span id="portal-deep-url-warning" role="status" className="of-badge of-badge-warn" style={{ alignSelf: "flex-start" }}>
                      {deepLinkValidation.warning}
                    </span>
                  )}
                </div>
                <div className="of-grid-3" style={{ gap: 8, alignItems: "end" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-sub1">
                      {t("portal.trackingLabel1", undefined, "Tracking label (optional)")}
                    </label>
                    <input id="portal-sub1" className="of-input" placeholder="youtube" value={sub1} onChange={(e) => setSub1(e.target.value)} />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-sub2">
                      {t("portal.trackingLabel2", undefined, "Second tracking label (optional)")}
                    </label>
                    <input id="portal-sub2" className="of-input" placeholder="bio" value={sub2} onChange={(e) => setSub2(e.target.value)} />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-utm-campaign">
                      {t("portal.campaignTagLabel", undefined, "Campaign name (optional)")}
                    </label>
                    <input
                      id="portal-utm-campaign"
                      className="of-input"
                      placeholder="spring-launch"
                      value={utmCampaign}
                      onChange={(e) => setUtmCampaign(e.target.value)}
                    />
                  </div>
                </div>
                <pre className="of-code" style={{ wordBreak: "break-all" }}>{builtDeepLink}</pre>
                <div className="of-row">
                  <button
                    type="button"
                    className="of-btn of-btn-primary of-btn-sm"
                    disabled={!builtDeepLink}
                    onClick={async () => {
                      if (await copyWithFeedback(builtDeepLink, t("portal.linkCopied", undefined, "Link copied."))) {
                        markLinkCopied();
                      }
                    }}
                  >
                    <Copy size={13} aria-hidden="true" /> {t("portal.copyLink")}
                  </button>
                </div>
              </div>
              <div className="of-stack" style={{ alignItems: "center", justifyContent: "center" }}>
                <QrCodeSvg value={builtDeepLink} size={140} />
                <span className="of-muted">{t("portal.qrHelp", undefined, "Scan with a phone to open your link")}</span>
              </div>
            </div>
            )}
          </div>

          <div className="of-grid-2">
            <div className="of-card of-stack">
              <h3 className="of-card-title">{t("portal.promoCodesTitle")}</h3>
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t(
                  "portal.promoCodesHelp",
                  undefined,
                  "Customers can type your code at checkout on the website or in the app, or open your code link to have it applied for them.",
                )}
              </p>
              <label className="of-label" htmlFor="portal-claim-code">
                {t("portal.claimCodeLabel", undefined, "Request your own promo code")}
              </label>
              <div className="of-row">
                <input
                  id="portal-claim-code"
                  className="of-input"
                  style={{ flex: 1 }}
                  placeholder="MYCODE25"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                />
                <button
                  type="button"
                  className="of-btn of-btn-primary"
                  disabled={me.affiliate.status !== "active" || isLocked("portal-claim-code") || !newCode.trim()}
                  onClick={() =>
                    void runLocked("portal-claim-code", async () => {
                      try {
                        await apiFetch("/portal/api/claim-coupon", {
                          method: "POST",
                          headers: { Authorization: `Bearer ${portalToken}` },
                          body: JSON.stringify({ code: newCode }),
                        });
                        const claimed = newCode;
                        setNewCode("");
                        qc.invalidateQueries({ queryKey: ["portal-me"] });
                        notify(t("portal.codeClaimed", { code: claimed }, "Code {{code}} is yours."));
                      } catch (err) {
                        notify(err instanceof Error ? err.message : t("portal.codeClaimFailed", undefined, "Couldn't get that code. Try a different one."), "error");
                      }
                    })
                  }
                >
                  {t("portal.claimCodeBtn", undefined, "Request code")}
                </button>
              </div>
              <div className="of-stack" style={{ gap: 6 }}>
                {me.coupons.length === 0 && (
                  <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                    {t("portal.noPromoCodeYet", undefined, "No promo code yet. Request one above.")}
                  </p>
                )}
                {me.coupons.map((c) => {
                  const promoWebUrl = (() => {
                    // An app store ignores ?promo=: partners share the short code link instead.
                    if (!hasLandingPage || appStoreOf(baseLanding)) return "";
                    try {
                      const u = new URL(baseLanding);
                      u.searchParams.set("promo", c.code);
                      return u.toString();
                    } catch {
                      return `${baseLanding}?promo=${encodeURIComponent(c.code)}`;
                    }
                  })();
                  return (
                    <div key={c.id} className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                      <div className="of-row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="of-badge of-badge-brand"
                          style={{ cursor: "pointer" }}
                          aria-label={t("portal.copyCodeAria", { code: c.code }, "Copy code {{code}}")}
                          onClick={() =>
                            void copyWithFeedback(c.code, t("portal.codeCopied", { code: c.code }, "Code {{code}} copied."))
                          }
                        >
                          <Copy size={11} aria-hidden="true" /> {c.code} ({t("portal.codeUses", { count: c.redeemed_count }, "{{count}} uses")}{c.buyer_discount_label ? ` • ${c.buyer_discount_label}` : ""})
                        </button>
                        {c.status !== "active" && <StatusBadge status={c.status} />}
                      </div>
                      {promoWebUrl && (
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          style={{ padding: "2px 8px", fontSize: 11.5 }}
                          onClick={() =>
                            void copyWithFeedback(
                              promoWebUrl,
                              t("portal.autoApplyLinkCopied", undefined, "Link that applies your code copied."),
                            )
                          }
                        >
                          <Copy size={11} aria-hidden="true" />{" "}
                          {t("portal.copyAutoApplyLink", undefined, "Copy link that applies this code")}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="of-card of-stack">
              <h3 className="of-card-title">{t("portal.shortLinksTitle", undefined, "Create a short link")}</h3>
              <div className="of-row" style={{ flexWrap: "wrap", gap: 8, alignItems: "flex-end" }}>
                <div className="of-field" style={{ flex: "1 1 160px" }}>
                  <label className="of-label" htmlFor="portal-new-slug">
                    {t("portal.shortLinkNameLabel", undefined, "Link name (letters, numbers, - or _)")}
                  </label>
                  <input
                    id="portal-new-slug"
                    className="of-input"
                    placeholder="yt-review"
                    value={newSlug}
                    onChange={(e) => setNewSlug(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))}
                  />
                </div>
                <div className="of-field" style={{ flex: "1 1 220px" }}>
                  <label className="of-label" htmlFor="portal-new-link-mode">
                    {t("portal.shortLinkTypeLabel", undefined, "Link type")}
                  </label>
                  <select
                    id="portal-new-link-mode"
                    className="of-select"
                    value={newLinkMode}
                    onChange={(e) => setNewLinkMode(e.target.value as typeof newLinkMode)}
                  >
                    <option value="direct">{linkModeLabel("direct")}</option>
                    <option value="web_to_app_bridge">{linkModeLabel("web_to_app_bridge")}</option>
                    <option value="safelink">{linkModeLabel("safelink")}</option>
                  </select>
                </div>
                <button
                  type="button"
                  className="of-btn of-btn-primary"
                  disabled={
                    me.affiliate.status !== "active" ||
                    !hasLandingPage ||
                    newSlug.trim().length < 2 ||
                    isLocked("portal-create-link")
                  }
                  onClick={() =>
                    void runLocked("portal-create-link", async () => {
                      if (newSlug.trim().length < 2 || !builtDeepLink) return;
                      try {
                        await apiFetch("/portal/api/links", {
                          method: "POST",
                          headers: { Authorization: `Bearer ${portalToken}` },
                          body: JSON.stringify({
                            shortSlug: newSlug,
                            destinationUrl: deepLinkValidation.url,
                            defaultSub1: sub1,
                            linkMode: newLinkMode,
                          }),
                        });
                        setNewSlug("");
                        qc.invalidateQueries({ queryKey: ["portal-me"] });
                        notify(t("portal.shortLinkCreated", undefined, "Short link created."));
                      } catch (err) {
                        notify(err instanceof Error ? err.message : t("portal.shortLinkCreateFailed", undefined, "Couldn't create the short link. Try a different name."), "error");
                      }
                    })
                  }
                >
                  {t("portal.createShortLink", undefined, "Create")}
                </button>
              </div>
              {newLinkMode !== "direct" && (
                <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
                  {newLinkMode === "web_to_app_bridge"
                    ? t("portal.linkModeAppHelp", undefined, "Shows a page with your promo code to copy, then opens the app store.")
                    : t("portal.linkModeSafelinkHelp", undefined, "Each visitor gets a unique one-time discount code, so your code can't be copied to coupon sites.")}
                </p>
              )}
              <div className="of-stack" style={{ gap: 6 }}>
                {me.links.map((l) => {
                  const fullShort = formatShortUrl(l.short_slug);
                  return (
                    <div key={l.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                      <span className="of-mono of-muted">{fullShort}</span>
                      <div className="of-row" style={{ gap: 6 }}>
                        <span className="of-badge">
                          {t("portal.clicksCount", { count: l.click_count ?? 0 }, "{{count}} clicks")}
                        </span>
                        <span className="of-badge">{linkModeLabel(l.link_mode)}</span>
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          style={{ padding: "2px 7px" }}
                          aria-label={t("portal.copyShortLinkAria", { url: fullShort }, "Copy link {{url}}")}
                          title={t("portal.copyLink")}
                          onClick={async () => {
                            if (await copyWithFeedback(fullShort, t("portal.linkCopied", undefined, "Link copied."))) {
                              markLinkCopied();
                            }
                          }}
                        >
                          <Copy size={11} aria-hidden="true" />
                        </button>
                        {l.short_slug !== me.affiliate.referral_handle && (
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            style={{ padding: "2px 7px" }}
                            aria-label={t("portal.deleteShortLinkAria", { url: fullShort }, "Delete link {{url}}")}
                            title={t("common.delete")}
                            disabled={isLocked(`del-link-${l.id}`)}
                            onClick={() =>
                              void runLocked(`del-link-${l.id}`, async () => {
                                if (!window.confirm(t("confirm.deleteLink"))) return;
                                try {
                                  await apiFetch(`/portal/api/links/${l.id}`, {
                                    method: "DELETE",
                                    headers: { Authorization: `Bearer ${portalToken}` },
                                  });
                                  qc.invalidateQueries({ queryKey: ["portal-me"] });
                                  notify(t("portal.shortLinkDeleted", undefined, "Link deleted."));
                                } catch (err) {
                                  notify(
                                    err instanceof Error ? err.message : t("portal.shortLinkDeleteFailed", undefined, "Couldn't delete the link. Please try again."),
                                    "error",
                                  );
                                }
                              })
                            }
                          >
                            <Trash2 size={11} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <PortalLinkStatsCard
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            formatMoney={formatMoney}
            shortUrl={formatShortUrl}
            referralHandle={me.affiliate.referral_handle}
          />
          <PortalCreditingCards
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            onMessageBrand={brandPreview ? undefined : openBrandMessages}
          />

          <div className="of-card of-stack">
            <h3 className="of-card-title">
              <Users size={16} aria-hidden="true" /> {t("portal.dealsTitle", undefined, "Register a business lead")}
            </h3>
            <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
              {t(
                "portal.dealsHelp",
                undefined,
                "Introducing a company directly? Register them here. If the brand approves it, that company's purchases are credited to you for 90 days.",
              )}
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: 8, alignItems: "end" }}>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-deal-email">
                  {t("portal.dealEmailLabel", undefined, "Contact email")}
                </label>
                <input
                  id="portal-deal-email"
                  className="of-input"
                  type="email"
                  placeholder="name@company.com"
                  value={dealEmail}
                  onChange={(e) => setDealEmail(e.target.value)}
                />
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-deal-company">
                  {t("portal.dealCompanyLabel", undefined, "Company name")}
                </label>
                <input
                  id="portal-deal-company"
                  className="of-input"
                  value={dealCompany}
                  onChange={(e) => setDealCompany(e.target.value)}
                />
              </div>
              <div className="of-field">
                <span className="of-label">
                  {t("portal.dealValueLabel", { currency: me.program.currency || "USD" }, "Estimated deal size ({{currency}}, optional)")}
                </span>
                <CurrencyAmountInput
                  valueMinor={dealValueMinor}
                  currency={me.program.currency || "USD"}
                  onChangeMinor={setDealValueMinor}
                  minMinor={0}
                  aria-label={t("portal.dealValueLabel", { currency: me.program.currency || "USD" }, "Estimated deal size ({{currency}}, optional)")}
                />
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-deal-notes">
                  {t("portal.dealNotesLabel", undefined, "Notes (optional)")}
                </label>
                <input
                  id="portal-deal-notes"
                  className="of-input"
                  value={dealNotes}
                  onChange={(e) => setDealNotes(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={
                  me.affiliate.status !== "active" ||
                  !dealEmail.trim() ||
                  !dealCompany.trim() ||
                  isLocked("portal-register-deal")
                }
                onClick={() =>
                  void runLocked("portal-register-deal", async () => {
                    try {
                      await apiFetch("/portal/api/deals", {
                        method: "POST",
                        headers: { Authorization: `Bearer ${portalToken}` },
                        body: JSON.stringify({
                          prospectEmail: dealEmail.trim(),
                          companyName: dealCompany.trim(),
                          estimatedValueMinor: dealValueMinor > 0 ? dealValueMinor : undefined,
                          notes: dealNotes.trim() || undefined,
                        }),
                      });
                      setDealEmail("");
                      setDealCompany("");
                      setDealNotes("");
                      setDealValueMinor(0);
                      qc.invalidateQueries({ queryKey: ["portal-deals"] });
                      notify(t("portal.dealRegistered", undefined, "Lead registered. The brand will review it."));
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("portal.dealRegisterFailed", undefined, "Couldn't register this lead. Try again."), "error");
                    }
                  })
                }
              >
                {t("portal.registerDeal", undefined, "Register lead")}
              </button>
            </div>
            {dealsQuery.isError && (
              <div className="of-row" role="alert" style={{ justifyContent: "space-between", gap: 8 }}>
                <span className="of-muted" style={{ fontSize: 12.5 }}>
                  {t("portal.dealsLoadError", undefined, "Couldn't load your registered leads.")}
                </span>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  disabled={dealsQuery.isFetching}
                  onClick={() => void dealsQuery.refetch()}
                >
                  {t("portal.retry", undefined, "Try again")}
                </button>
              </div>
            )}
            {(dealsQuery.data?.data?.length ?? 0) > 0 && (
              <div className="of-stack" style={{ gap: 6 }}>
                {dealsQuery.data!.data.map((dl) => (
                  <div key={dl.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5, flexWrap: "wrap", gap: 6 }}>
                    <span>
                      <strong>{dl.company_name}</strong> ({dl.prospect_email})
                      {dl.estimated_value_minor > 0
                        ? ` • ${t("portal.dealEstimate", { amount: formatMoney(dl.estimated_value_minor, dl.currency) }, "est. {{amount}}")}`
                        : ""}
                      {dl.expires_at
                        ? ` • ${t("portal.dealExpires", { date: new Date(dl.expires_at).toLocaleDateString() }, "Credited to you until {{date}}")}`
                        : ""}
                    </span>
                    <StatusBadge status={dl.status} />
                  </div>
                ))}
              </div>
            )}
          </div>

          {me.program.mlm_enabled === 1 && (
            <div className="of-card of-stack">
              <h3 className="of-card-title">
                <Users size={16} aria-hidden="true" />{" "}
                {t("portal.recruitTitle", { count: me.subAffiliates?.length ?? 0 }, "Invite other partners ({{count}} joined)")}
              </h3>
              <p className="of-muted" style={{ margin: 0 }}>
                {me.program.mlm_tier2_rate_bps
                  ? t(
                      "portal.recruitHelpRate",
                      { rate: me.program.mlm_tier2_rate_bps / 100 },
                      "Invite other creators with your invite link. You earn an extra {{rate}}% on sales made by partners you refer.",
                    )
                  : t(
                      "portal.recruitHelp",
                      undefined,
                      "Invite other creators with your invite link. You earn a bonus on sales made by partners you refer.",
                    )}
              </p>
              <pre className="of-code" style={{ wordBreak: "break-all" }}>{recruitUrl}</pre>
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                style={{ alignSelf: "flex-start" }}
                onClick={() =>
                  void copyWithFeedback(recruitUrl, t("portal.inviteLinkCopied", undefined, "Invite link copied."))
                }
              >
                <Copy size={13} aria-hidden="true" /> {t("portal.copyInviteLink", undefined, "Copy invite link")}
              </button>
              {(me.subAffiliates?.length ?? 0) > 0 && (
                <div className="of-stack" style={{ gap: 6, marginTop: 8 }}>
                  {me.subAffiliates!.map((sub) => (
                    <div key={sub.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                      <span>
                        <strong>{sub.display_name}</strong> (@{sub.referral_handle})
                      </span>
                      <StatusBadge status={sub.status} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CREATOR CAMPAIGNS & UGC DELIVERABLES */}
      {me && tab === "campaigns" && (
        <div className="of-stack">
          <div className="of-card of-stack">
            <h3 className="of-card-title">
              <Sparkles size={16} /> {t("portal.campaignsTitle", undefined, "Sponsored content briefs")}
            </h3>
            {(me.campaigns?.length ?? 0) === 0 ? (
              <p className="of-muted">
                {t("portal.noCampaigns", undefined, "No sponsored briefs right now. Your link and promo codes keep earning in the meantime.")}
              </p>
            ) : (
              <div className="of-grid-2">
                {me.campaigns!.map((cmp) => (
                  <div key={cmp.id} className="of-card of-stack" style={{ background: "var(--bg)", gap: 8 }}>
                    <div className="of-row" style={{ justifyContent: "space-between" }}>
                      <strong>{cmp.title}</strong>
                      {cmp.flat_bounty_minor > 0 && (
                        <span className="of-badge of-badge-ok">
                          {t("portal.campaignFlatFee", { amount: formatMoney(cmp.flat_bounty_minor, me.program.currency) }, "Paid {{amount}} per approved post")}
                        </span>
                      )}
                    </div>
                    <div className="of-row" style={{ gap: 6 }}>
                      <span className="of-badge of-badge-brand">{cmp.platform.toUpperCase()}</span>
                      {cmp.bonus_rate_bps > 0 && (
                        <span className="of-badge of-badge-ok">
                          {t("portal.campaignBonusRate", { rate: cmp.bonus_rate_bps / 100 }, "+{{rate}}% extra commission")}
                        </span>
                      )}
                      <span className="of-muted" style={{ fontSize: 12 }}>{cmp.deliverables_required}</span>
                    </div>
                    {cmp.brief_markdown && <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>{cmp.brief_markdown}</p>}
                    {cmp.requires_approval === 1 && cmp.applicationStatus === "rejected" && (
                      <div className="of-stack" role="status" style={{ gap: 4, fontSize: 12.5 }}>
                        <span>
                          <StatusBadge status="rejected" label={t("portal.briefDeclined", undefined, "Declined")} />
                        </span>
                        {cmp.applicationNote && (
                          <span className="of-muted">{t("portal.taxReviewNote", { note: cmp.applicationNote }, "Note from the brand: {{note}}")}</span>
                        )}
                        {cmp.reapplyAfter != null && cmp.reapplyAfter > Date.now() && (
                          <span className="of-muted">
                            {t("portal.briefReapplyFrom", { date: new Date(cmp.reapplyAfter).toLocaleDateString() }, "You can apply again from {{date}}.")}
                          </span>
                        )}
                      </div>
                    )}
                    {cmp.requires_approval === 1 &&
                      cmp.applicationStatus !== "approved" &&
                      cmp.applicationStatus !== "applied" &&
                      cmp.applicationStatus !== "pending" &&
                      !isBriefDeclinedForNow(cmp) && (
                        <div className="of-field">
                          <label className="of-label" htmlFor={`portal-pitch-${cmp.id}`}>
                            {t("portal.campaignPitchLabel", undefined, "Why are you a good fit? (shared with the brand)")}
                          </label>
                          <textarea
                            id={`portal-pitch-${cmp.id}`}
                            className="of-input"
                            rows={3}
                            maxLength={1000}
                            placeholder={t(
                              "portal.campaignPitchPlaceholder",
                              undefined,
                              "Your audience, the platform you'll post on, and your idea for the content",
                            )}
                            value={campaignPitches[cmp.id] ?? ""}
                            onChange={(e) => setCampaignPitches((prev) => ({ ...prev, [cmp.id]: e.target.value }))}
                          />
                        </div>
                      )}
                    <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                      {isBriefOpenForPosts(cmp) && (
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        aria-pressed={selectedCampaignId === cmp.id}
                        onClick={() => {
                          setSelectedCampaignId(cmp.id);
                          setDeliverablePlatform(cmp.platform);
                        }}
                      >
                        {selectedCampaignId === cmp.id
                          ? t("portal.campaignSelected", undefined, "Selected")
                          : t("portal.campaignSelect", undefined, "Submit content for this")}
                      </button>
                      )}
                      {cmp.requires_approval === 1 && cmp.applicationStatus !== "approved" && !isBriefDeclinedForNow(cmp) && (
                        <button
                          type="button"
                          className="of-btn of-btn-primary of-btn-sm"
                          disabled={
                            cmp.applicationStatus === "applied" ||
                            cmp.applicationStatus === "pending" ||
                            !(campaignPitches[cmp.id] ?? "").trim() ||
                            isLocked(`apply-cmp-${cmp.id}`)
                          }
                          onClick={() =>
                            void runLocked(`apply-cmp-${cmp.id}`, async () => {
                              try {
                                await apiFetch(`/portal/api/campaigns/${cmp.id}/apply`, {
                                  method: "POST",
                                  headers: { Authorization: `Bearer ${portalToken}` },
                                  body: JSON.stringify({ pitchNote: (campaignPitches[cmp.id] ?? "").trim() }),
                                });
                                setCampaignPitches((prev) => ({ ...prev, [cmp.id]: "" }));
                                qc.invalidateQueries({ queryKey: ["portal-me"] });
                                notify(t("portal.campaignApplied", undefined, "Application sent. The brand will review it."));
                              } catch (err) {
                                notify(err instanceof Error ? err.message : t("portal.campaignApplyFailed", undefined, "Couldn't send your application. Try again."), "error");
                              }
                            })
                          }
                        >
                          {cmp.applicationStatus === "applied" || cmp.applicationStatus === "pending"
                            ? t("portal.campaignAppliedPending", undefined, "Application under review")
                            : t("portal.campaignApply", undefined, "Apply")}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="of-grid-2">
            <div className="of-card of-stack">
              <h3 className="of-card-title">
                <Video size={16} /> {t("portal.submitContentTitle", undefined, "Submit your post")}
              </h3>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-deliverable-campaign">{t("portal.deliverableBriefLabel", undefined, "Brief")}</label>
                <select id="portal-deliverable-campaign" className="of-select" value={selectedCampaignId} onChange={(e) => setSelectedCampaignId(e.target.value)}>
                  <option value="">{t("portal.chooseBrief", undefined, "Choose a brief…")}</option>
                  {(me.campaigns ?? []).filter(isBriefOpenForPosts).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.title} (+{formatMoney(c.flat_bounty_minor, me.program.currency)})
                    </option>
                  ))}
                </select>
              </div>
              <div className="of-grid-2" style={{ gap: 8 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-deliverable-platform">{t("portal.platformLabel", undefined, "Platform")}</label>
                  <select id="portal-deliverable-platform" className="of-select" value={deliverablePlatform} onChange={(e) => setDeliverablePlatform(e.target.value)}>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube">YouTube</option>
                    <option value="instagram">Instagram Reels</option>
                    <option value="x">X / Twitter</option>
                    <option value="newsletter">{t("portal.platformNewsletter", undefined, "Newsletter / blog")}</option>
                  </select>
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-deliverable-views">
                    {t("portal.deliverableViewsLabel", undefined, "Views so far")}
                  </label>
                  <input
                    id="portal-deliverable-views"
                    className="of-input"
                    type="number"
                    inputMode="numeric"
                    min={0}
                    required
                    value={deliverableViews}
                    onChange={(e) => setDeliverableViews(e.target.value.replace(/[^0-9]/g, ""))}
                  />
                </div>
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-deliverable-url">{t("portal.contentUrlLabel", undefined, "Link to your post")}</label>
                <input
                  id="portal-deliverable-url"
                  type="url"
                  className="of-input"
                  placeholder="https://tiktok.com/@creator/video/..."
                  value={deliverableUrl}
                  onChange={(e) => setDeliverableUrl(e.target.value)}
                />
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-deliverable-notes">{t("portal.deliverableNotesLabel", undefined, "Notes for the brand (optional)")}</label>
                <input
                  id="portal-deliverable-notes"
                  className="of-input"
                  placeholder={t("portal.deliverableNotesPlaceholder", undefined, "e.g. Code in the pinned comment and mentioned at 0:15")}
                  value={deliverableNotes}
                  onChange={(e) => setDeliverableNotes(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={
                  me.affiliate.status !== "active" ||
                  !selectedCampaignId ||
                  !deliverableUrl.trim() ||
                  deliverableViews.trim() === "" ||
                  isLocked("portal-deliverable")
                }
                onClick={() =>
                  void runLocked("portal-deliverable", async () => {
                    try {
                      await apiFetch("/portal/api/deliverables", {
                        method: "POST",
                        headers: { Authorization: `Bearer ${portalToken}` },
                        body: JSON.stringify({
                          campaignId: selectedCampaignId,
                          platform: deliverablePlatform,
                          contentUrl: deliverableUrl,
                          reportedViews: Number(deliverableViews),
                          captionNotes: deliverableNotes,
                        }),
                      });
                      setDeliverableUrl("");
                      setDeliverableNotes("");
                      setDeliverableViews("");
                      qc.invalidateQueries({ queryKey: ["portal-me"] });
                      notify(t("portal.deliverableSubmitted", undefined, "Content submitted. The brand will review it."));
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("portal.deliverableSubmitFailed", undefined, "Couldn't submit your post. Try again."), "error");
                    }
                  })
                }
              >
                {t("portal.submitDeliverable", undefined, "Submit content for review")}
              </button>
            </div>

            <div className="of-card of-stack">
              <h3 className="of-card-title">{t("portal.yourSubmissionsTitle", undefined, "Your submitted posts")}</h3>
              {renderCappedNote(me.deliverables?.length ?? 0)}
              {(me.deliverables?.length ?? 0) === 0 ? (
                <p className="of-muted">{t("portal.noSubmissions", undefined, "You haven't submitted any posts yet.")}</p>
              ) : (
                me.deliverables!.map((d) => (
                  <div key={d.id} className="of-stack" style={{ gap: 6, padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
                    <div className="of-row" style={{ justifyContent: "space-between" }}>
                      <div>
                        <strong>{d.campaign_title ?? d.platform.toUpperCase()}</strong>
                        <div className="of-muted" style={{ fontSize: 12 }}>
                          <a href={toSafeExternalHref(d.content_url)} target="_blank" rel="noreferrer" style={{ color: "var(--brand)", textDecoration: "underline" }}>
                            {d.content_url.slice(0, 44)}
                          </a>
                        </div>
                        {d.reviewer_note && (
                          <div className="of-muted" style={{ fontSize: 12, marginTop: 3 }}>
                            {t("portal.brandFeedback", undefined, "Feedback from the brand:")} <strong>{d.reviewer_note}</strong>
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign: "end" }}>
                        <StatusBadge status={d.status} />
                        {d.bounty_amount_minor > 0 && (
                          <div style={{ fontSize: 12, color: "var(--brand)", fontWeight: 600, marginTop: 3 }}>
                            +{formatMoney(d.bounty_amount_minor, me.program.currency)}
                          </div>
                        )}
                      </div>
                    </div>
                    {d.status === "revision_requested" && (
                      <div className="of-row" style={{ gap: 6 }}>
                        <input
                          className="of-input"
                          style={{ flex: 1, fontSize: 12, padding: "5px 9px" }}
                          aria-label={t("portal.resubmitUrlLabel", undefined, "Updated content URL")}
                          placeholder={t("portal.resubmitUrlPlaceholder", undefined, "Paste the updated link…")}
                          value={resubmitUrls[d.id] ?? d.content_url}
                          onChange={(e) => setResubmitUrls((prev) => ({ ...prev, [d.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="of-btn of-btn-primary of-btn-sm"
                          disabled={isLocked(`resubmit-${d.id}`) || !(resubmitUrls[d.id] ?? d.content_url).trim()}
                          onClick={() =>
                            void runLocked(`resubmit-${d.id}`, async () => {
                              try {
                                await apiFetch(`/portal/api/deliverables/${d.id}`, {
                                  method: "PATCH",
                                  headers: { Authorization: `Bearer ${portalToken}` },
                                  body: JSON.stringify({ contentUrl: (resubmitUrls[d.id] ?? d.content_url).trim() }),
                                });
                                qc.invalidateQueries({ queryKey: ["portal-me"] });
                                notify(t("portal.deliverableResubmitted", undefined, "Updated content sent for review."));
                              } catch (err) {
                                notify(
                                  err instanceof Error ? err.message : t("portal.deliverableResubmitFailed", undefined, "Couldn't resubmit. Please try again."),
                                  "error",
                                );
                              }
                            })
                          }
                        >
                          {t("portal.resubmitBtn", undefined, "Resubmit")}
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: MEDIA KIT & PROMO CARD */}
      {me && tab === "kit" && (
        <div className="of-stack">
          <div className="of-card of-stack">
            <div className="of-card-header">
              <h3 className="of-card-title">
                <Image size={16} /> {t("portal.promoCardTitle", undefined, "Shareable promo image (1200×630)")}
              </h3>
              {primaryCoupon && (
                <a href={promoCardUrl} download={`${primaryCoupon}-promo-card.svg`} className="of-btn of-btn-primary of-btn-sm">
                  <Download size={13} aria-hidden="true" /> {t("portal.downloadPromoCard", undefined, "Download image")}
                </a>
              )}
            </div>
            {primaryCoupon ? (
              <img
                src={promoCardUrl}
                alt={t("portal.promoCardAlt", { code: primaryCoupon }, "Promo image showing code {{code}}")}
                style={{ width: "100%", borderRadius: 12, border: "1px solid var(--border)" }}
              />
            ) : (
              <p className="of-muted" style={{ margin: 0 }}>
                {t(
                  "portal.promoCardNeedsCode",
                  undefined,
                  "Your promo card shows your promo code. You don't have one yet — request one on the Links tab.",
                )}
              </p>
            )}
          </div>

          <div className="of-card of-stack">
            <h3 className="of-card-title">{t("portal.creativesTitle", undefined, "Images, videos and ready-made posts")}</h3>
            {me.creatives.length === 0 ? (
              <p className="of-muted">{t("portal.noCreatives", undefined, "The brand hasn't shared any media yet.")}</p>
            ) : (
              <div className="of-grid-2">
                {me.creatives.map((cr) => {
                  const hasFile = Boolean(cr.r2_object_key || cr.content_template?.startsWith("data:"));
                  // Zero `?token=` in `<img src>` or `<a href>` URLs (`FE-02`): uses HttpOnly session cookie or inline data URI
                  const inlineDataUri = cr.content_template?.startsWith("data:") ? cr.content_template : null;
                  const cleanFileUrl = `/portal/api/creatives/${encodeURIComponent(cr.id)}/file`;
                  const textOut = (cr.renderedContent ?? cr.content_template ?? "")
                    .replace(/\{\{code\}\}|\{\{coupon_code\}\}/gi, primaryCoupon ?? "")
                    .replace(/\{\{link\}\}|\{\{referral_url\}\}/gi, builtDeepLink);
                  return (
                    <div key={cr.id} className="of-card of-stack" style={{ background: "var(--bg)", gap: 10 }}>
                      <div className="of-row" style={{ justifyContent: "space-between" }}>
                        <strong>{cr.title}</strong>
                        <span className="of-badge">{cr.asset_type.replace(/_/g, " ")}</span>
                      </div>
                      {hasFile && cr.asset_type === "banner_image" && (
                        <img
                          src={inlineDataUri ?? cleanFileUrl}
                          alt={cr.title}
                          style={{ width: "100%", maxHeight: 160, objectFit: "cover", borderRadius: 8 }}
                        />
                      )}
                      {!hasFile && textOut && <p className="of-muted" style={{ margin: 0 }}>{textOut}</p>}
                      <div className="of-row">
                        {hasFile ? (
                          <button
                            type="button"
                            className="of-btn of-btn-primary of-btn-sm"
                            disabled={isLocked(`dl-cr-${cr.id}`)}
                            onClick={() =>
                              void runLocked(`dl-cr-${cr.id}`, async () => {
                                try {
                                  await downloadCreativeFile(cr.id, cr.title);
                                } catch (err) {
                                  notify(err instanceof Error ? err.message : t("portal.assetDownloadFailed", undefined, "Couldn't download this file. Try again."), "error");
                                }
                              })
                            }
                          >
                            <Download size={12} /> {t("portal.downloadAsset", undefined, "Download")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            disabled={!(textOut || builtDeepLink)}
                            onClick={() =>
                              void copyWithFeedback(textOut || builtDeepLink, t("portal.swipeCopied", undefined, "Text copied."))
                            }
                          >
                            <Copy size={12} aria-hidden="true" /> {t("portal.copySwipeText", undefined, "Copy text")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: WITHDRAWALS & PAYOUTS */}
      {me && tab === "earnings" && (
        <div className="of-stack">
          {(unsignedMandatoryContracts.length > 0 || contractsQuery.isError) && renderContractsSection()}

          {isCoolingPeriodActive && (
            <div
              className="of-card of-row"
              data-testid="payout-cooling-banner"
              style={{ background: "var(--warn-bg)", borderColor: "var(--warn-border)", gap: 10 }}
            >
              <Clock size={16} color="var(--warn)" />
              <span style={{ fontSize: 13 }}>{t("ux.coolingLockNotice")}</span>
            </div>
          )}

          {(me.payoutRequests ?? []).some((pr) => pr.status === "held_missing_tax") && (
            <div
              className="of-card of-row"
              role="status"
              style={{ background: "var(--warn-bg)", borderColor: "var(--warn-border)", gap: 10, justifyContent: "space-between", flexWrap: "wrap" }}
            >
              <span style={{ fontSize: 13 }}>
                <AlertCircle size={14} color="var(--warn)" aria-hidden="true" />{" "}
                {taxStatus === "pending_review"
                  ? t("portal.payoutHeldForTaxReview", undefined, "A payout request is on hold until the brand approves your tax form.")
                  : t(
                      "portal.payoutHeldForTax",
                      undefined,
                      "A payout request is on hold until you submit your tax form.",
                    )}
              </span>
              {taxStatus !== "pending_review" && (
                <button type="button" className="of-btn of-btn-sm" onClick={() => selectTab("recruit")}>
                  {t("portal.goToTaxForm", undefined, "Go to tax form")}
                </button>
              )}
            </div>
          )}

          <div className="of-card of-stack" style={{ borderColor: "var(--ok-border)", gap: 12 }}>
            <div className="of-row" style={{ justifyContent: "space-between", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
              <div style={{ flex: "1 1 260px" }}>
                <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <Wallet size={18} color="#5b6f00" aria-hidden="true" />
                  <strong>{t("portal.availableBalance")}: {formatMoney(me.balance.payable_minor, me.balance.currency)}</strong>
                  {minPayoutMinor > 0 && (
                    <span className="of-badge of-badge-brand">
                      {t("portal.minCashOut", { amount: formatMoney(minPayoutMinor, me.balance.currency) })}
                    </span>
                  )}
                </div>
                {renderMinimumProgress()}
                <div className="of-stack" style={{ gap: 3, marginTop: 6, fontSize: 12.5 }}>
                  {holdWindowText && <span className="of-muted">{holdWindowText}</span>}
                  {payoutScheduleText && <span className="of-muted">{payoutScheduleText}</span>}
                  {!payoutScheduleText && nextPayoutBlockTexts.length > 0 && (
                    <div className="of-stack" style={{ gap: 2 }} data-testid="portal-next-payout-blocked">
                      <span className="of-muted">{t("portal.noPayoutDateYet", undefined, "No payout date yet:")}</span>
                      <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                        {nextPayoutBlockTexts.map((text) => (
                          <li key={text}>{text}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <span className="of-muted">
                    {t("portal.payoutMethodHeading", undefined, "Payout method")}:{" "}
                    {hasPayoutDetails ? (
                      <strong>
                        {payoutMethodLabel(savedPayoutMethod)}
                        {maskedPayoutDestination ? ` (${maskedPayoutDestination})` : ""}
                      </strong>
                    ) : (
                      <>
                        <strong>{t("portal.noPayoutMethod", undefined, "No payout method yet")}</strong> —{" "}
                        <button
                          type="button"
                          style={{ background: "none", border: "none", color: "var(--brand)", fontWeight: 700, textDecoration: "underline", cursor: "pointer", padding: 0 }}
                          onClick={() => {
                            if (typeof document !== "undefined") document.getElementById("portal-payout-method")?.focus();
                          }}
                        >
                          {t("portal.addPayoutMethod", undefined, "Add one")}
                        </button>
                      </>
                    )}
                  </span>
                  {/* The tax form is the owner's (team members can't open it). */}
                  <span className="of-muted" hidden={Boolean(memberViewer)}>
                    {t("portal.taxFormHeading", undefined, "Tax form")}:{" "}
                    {taxStatus === "verified" ? (
                      <strong>
                        {t("portal.taxStatusVerified", { form: me.taxProfile!.tax_form_type }, "{{form}} approved")}
                        {me.taxProfile!.expires_at
                          ? ` · ${t("portal.taxValidUntil", { date: new Date(me.taxProfile!.expires_at).toLocaleDateString() }, "valid until {{date}}")}`
                          : ""}
                      </strong>
                    ) : taxStatus === "pending_review" ? (
                      <strong>{t("portal.taxWaitingReview", undefined, "Waiting for the brand's review")}</strong>
                    ) : (
                      <button
                        type="button"
                        style={{ background: "none", border: "none", color: "var(--brand)", fontWeight: 700, textDecoration: "underline", cursor: "pointer", padding: 0 }}
                        onClick={() => selectTab("recruit")}
                      >
                        {taxStatus === "expired"
                          ? taxExpiredOn
                            ? t("portal.taxExpiredOn", { date: taxExpiredOn }, "Expired on {{date}} — submit a new form")
                            : t("portal.taxExpired", undefined, "Expired — submit a new form")
                          : taxStatus === "rejected"
                          ? t("portal.taxStatusRejectedLink", undefined, "Changes requested — update your tax form")
                          : taxFormRequired
                            ? t("portal.taxStatusMissingRequired", undefined, "Not submitted — required before you're paid")
                            : t("portal.taxStatusMissing", undefined, "Not submitted")}
                      </button>
                    )}
                  </span>
                </div>
              </div>
              <div className="of-row" style={{ gap: 8, flexWrap: "wrap", flex: "1 1 320px", justifyContent: "flex-end", alignItems: "flex-end" }} hidden={brandPreview || Boolean(memberViewer)}>
                <div className="of-field" style={{ flex: "1 1 160px" }}>
                  <span className="of-label">{t("portal.withdrawAmountLabel", undefined, "Amount")}</span>
                  <CurrencyAmountInput
                    valueMinor={withdrawAmountMinor}
                    currency={me.balance.currency}
                    minMinor={minPayoutMinor}
                    maxMinor={Math.max(minPayoutMinor, me.balance.payable_minor)}
                    onChangeMinor={(val) => {
                      setWithdrawAmountMinor(val);
                      cashoutIdemKeyRef.current = createIdempotencyKey("portal_cashout");
                    }}
                    aria-label={t("portal.withdrawAmountLabel", undefined, "Amount")}
                  />
                </div>
                <div className="of-field" style={{ flex: "1 1 160px" }}>
                  <label className="of-label" htmlFor="portal-withdraw-note">
                    {t("portal.withdrawNoteLabel", undefined, "Note for the brand (optional)")}
                  </label>
                  <input
                    id="portal-withdraw-note"
                    className="of-input"
                    value={withdrawNote}
                    onChange={(e) => setWithdrawNote(e.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="of-btn of-btn-primary"
                  aria-describedby={cashoutBlockReason ? "portal-cashout-reason" : undefined}
                  disabled={Boolean(cashoutBlockReason) || isLocked("portal-cashout")}
                  onClick={() =>
                    void runLocked("portal-cashout", async () => {
                      try {
                        const amountToRequest =
                          withdrawAmountMinor >= minPayoutMinor && withdrawAmountMinor <= me.balance.payable_minor
                            ? withdrawAmountMinor
                            : me.balance.payable_minor;
                        const res = await apiFetch<{ data: { invoice_number: string; status: string } }>(
                          "/portal/api/payout-requests",
                          {
                            method: "POST",
                            headers: {
                              Authorization: `Bearer ${portalToken}`,
                              "Idempotency-Key": cashoutIdemKeyRef.current,
                            },
                            body: JSON.stringify({
                              amountMinor: amountToRequest,
                              note: withdrawNote || undefined,
                            }),
                          },
                        );
                        cashoutIdemKeyRef.current = createIdempotencyKey("portal_cashout");
                        setWithdrawNote("");
                        qc.invalidateQueries({ queryKey: ["portal-me"] });
                        if (res.data.status === "held_missing_tax") {
                          notify(
                            t(
                              "portal.payoutRequestHeldTax",
                              undefined,
                              "Request received — it's on hold until you submit your tax form (Tax tab).",
                            ),
                          );
                        } else {
                          notify(
                            t(
                              "portal.payoutRequestReceived",
                              { invoice: res.data.invoice_number },
                              "Payout request {{invoice}} received. We'll let you know when it's paid.",
                            ),
                          );
                        }
                      } catch (err) {
                        notify(err instanceof Error ? err.message : t("portal.payoutRequestFailed", undefined, "Couldn't send your payout request. Try again."), "error");
                      }
                    })
                  }
                >
                  {t(
                    "portal.requestPayoutBtn",
                    {
                      amount: formatMoney(
                        withdrawAmountMinor >= minPayoutMinor && withdrawAmountMinor <= me.balance.payable_minor
                          ? withdrawAmountMinor
                          : Math.max(0, me.balance.payable_minor),
                        me.balance.currency,
                      ),
                    },
                    "Request payout ({{amount}})",
                  )}
                </button>
              </div>
            </div>
            {cashoutBlockReasons.length > 0 && (
              <div id="portal-cashout-reason" className="of-muted of-stack" style={{ margin: 0, fontSize: 12.5, textAlign: "end", gap: 2 }}>
                {cashoutBlockReasons.map((reason) => (
                  <span key={reason}>{reason}</span>
                ))}
              </div>
            )}
          </div>

          <div className="of-grid-2">
            <div className="of-card of-stack">
              <div className="of-card-header">
                <h3 className="of-card-title">
                  <Receipt size={16} /> {t("portal.payoutHistoryTitle", undefined, "Payout history")}
                </h3>
                {payoutHistory.length > 0 && (
                  <button
                    type="button"
                    className="of-btn of-btn-sm"
                    onClick={() => {
                      // Readable words (the same ones shown on screen), never raw status codes.
                      downloadRecordsCsv("partner-payout-statements.csv", payoutHistory, [
                        {
                          header: "Type",
                          accessor: (r) =>
                            r.requestId
                              ? t("portal.kindRequest", undefined, "Payout request")
                              : t("portal.kindTransfer", undefined, "Payment sent"),
                        },
                        { header: "Reference", accessor: (r) => r.reference },
                        { header: "Amount", accessor: (r) => formatMoney(r.amountMinor, r.currency) },
                        { header: "Net", accessor: (r) => (r.netAmountMinor != null ? formatMoney(r.netAmountMinor, r.currency) : "") },
                        { header: "Tax withheld", accessor: (r) => (r.taxWithheldMinor != null ? formatMoney(r.taxWithheldMinor, r.currency) : "") },
                        { header: "Method", accessor: (r) => payoutMethodLabel(r.rail) },
                        { header: "Status", accessor: (r) => portalPayoutStateLabel(r.state, t, me.program.name, r.rawStatus) },
                        { header: "Reason", accessor: (r) => (r.state === "failed" || r.state === "held_missing_tax" ? r.failureReason ?? "" : "") },
                        { header: "Date", accessor: (r) => new Date(r.createdAt).toISOString().slice(0, 10) },
                      ]);
                    }}
                  >
                    <Download size={12} /> {t("ux.exportCsv")}
                  </button>
                )}
              </div>
              {renderCappedNote(Math.max(me.payoutRequests?.length ?? 0, me.payoutItems?.length ?? 0))}
              {payoutHistory.length === 0 ? (
                <p className="of-muted">{t("portal.noPaymentsSentYet", undefined, "No payments sent yet.")}</p>
              ) : (
                payoutHistory.map((row) => {
                  const reasonText =
                    row.state === "failed" || row.state === "held_missing_tax"
                      ? row.failureReason ??
                        (row.state === "held_missing_tax"
                          ? t("portal.payoutHeldReasonDefault", undefined, "Waiting for your tax form to be approved.")
                          : null)
                      : null;
                  return (
                    <div
                      key={row.id}
                      className="of-row"
                      data-testid="portal-payout-row"
                      style={{ justifyContent: "space-between", padding: "8px 0", borderTop: "1px solid var(--border)", gap: 8, flexWrap: "wrap" }}
                    >
                      <div className="of-stack" style={{ gap: 3, minWidth: 0 }}>
                        <span style={{ fontSize: 12.5 }}>
                          {row.requestId && (
                            <>
                              <span className="of-mono">{row.reference}</span> •{" "}
                            </>
                          )}
                          <strong>{formatMoney(row.amountMinor, row.currency)}</strong> ({payoutMethodLabel(row.rail)}) ·{" "}
                          <span className="of-muted">{new Date(row.createdAt).toLocaleDateString()}</span>
                        </span>
                        {row.netAmountMinor != null && row.taxWithheldMinor != null && (
                          <span className="of-muted" style={{ fontSize: 12 }}>
                            {t(
                              "portal.payoutNetTax",
                              { net: formatMoney(row.netAmountMinor, row.currency), tax: formatMoney(row.taxWithheldMinor, row.currency) },
                              "Net {{net}} · tax withheld {{tax}}",
                            )}
                          </span>
                        )}
                        {reasonText && (
                          <span style={{ fontSize: 12, color: row.state === "failed" ? "var(--err)" : "var(--warn)" }}>
                            {t("portal.payoutReasonLine", { reason: reasonText }, "Reason: {{reason}}")}
                          </span>
                        )}
                        <div className="of-row" style={{ gap: 6 }}>
                          <StatusBadge status={row.rawStatus} label={portalPayoutStateLabel(row.state, t, me.program.name, row.rawStatus)} />
                        </div>
                      </div>
                      <div className="of-row" style={{ gap: 6 }}>
                        {row.canCancel && row.requestId && !memberViewer && !brandPreview && (
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            style={{ padding: "2px 8px", fontSize: 11.5 }}
                            aria-label={t("portal.cancelRequestAria", { ref: row.reference }, "Cancel payout request {{ref}}")}
                            disabled={isLocked(`cancel-pr-${row.requestId}`)}
                            onClick={() =>
                              void runLocked(`cancel-pr-${row.requestId}`, async () => {
                                try {
                                  await apiFetch(`/portal/api/payout-requests/${row.requestId}/cancel`, {
                                    method: "POST",
                                    headers: { Authorization: `Bearer ${portalToken}` },
                                  }, portalCtx);
                                  qc.invalidateQueries({ queryKey: ["portal-me"] });
                                  notify(t("portal.payoutRequestCanceled", { invoice: row.reference }, "Payout request {{invoice}} canceled."));
                                } catch (err) {
                                  notify(err instanceof Error ? err.message : t("portal.requestCancelFailed", undefined, "Couldn't cancel the request. Try again."), "error");
                                }
                              })
                            }
                          >
                            {t("common.cancel")}
                          </button>
                        )}
                        {row.hasReceipt && row.payoutItemId && (
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            aria-label={t("portal.receiptAria", { ref: row.reference }, "Receipt for {{ref}}")}
                            onClick={async () => {
                              try {
                                await apiOpenHtmlReceipt(`/portal/api/payouts/${row.payoutItemId}/receipt`, portalCtx);
                              } catch (err) {
                                notify(err instanceof Error ? err.message : t("portal.receiptFailed", undefined, "Couldn't open the receipt. Try again."), "error");
                              }
                            }}
                          >
                            {t("portal.printableReceipt", undefined, "Receipt")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* A brand preview or a team member can't change the partner's payout details, so the editor isn't shown. */}
            <div className="of-card of-stack" hidden={brandPreview || Boolean(memberViewer)}>
              <h3 className="of-card-title">
                <Wallet size={16} /> {t("portal.payoutMethodTitle", undefined, "Where should we send your money?")}
              </h3>
              {!brandPreview && !memberViewer && (
                <BrandStripeLinkCard
                  apiFetch={apiFetch}
                  fallbackBrand={me.program.name ?? ""}
                  notify={notify}
                  onChanged={() => void qc.invalidateQueries({ queryKey: ["portal-me"] })}
                />
              )}
              {hasPayoutDetails ? (
                <div className="of-badge of-badge-ok" style={{ alignSelf: "flex-start" }}>
                  <CheckCircle2 size={12} aria-hidden="true" />{" "}
                  {t("portal.savedPayoutMethod", { method: payoutMethodLabel(savedPayoutMethod) }, "Saved: {{method}}")}{" "}
                  <strong>{maskedPayoutSummary}</strong>
                </div>
              ) : (
                <div className="of-badge of-badge-warn" style={{ alignSelf: "flex-start" }}>
                  <AlertCircle size={12} aria-hidden="true" />{" "}
                  {t("portal.noPayoutMethodLong", undefined, "No payout method yet — add one to get paid")}
                </div>
              )}
              {(() => {
                const offered = offeredPayoutMethods;
                const selected = selectedPayoutRail;
                if (offered.length === 0) {
                  return (
                    <p className="of-muted" role="note" style={{ margin: 0, fontSize: 12.5 }}>
                      {t(
                        "portal.noAcceptedMethods",
                        undefined,
                        "This program hasn't turned on a payout method you can set up here. Contact the brand to get paid.",
                      )}
                    </p>
                  );
                }
                return (
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-payout-method">{t("portal.payoutMethodHeading", undefined, "Payout method")}</label>
                    <select
                      id="portal-payout-method"
                      className="of-select"
                      value={selected}
                      onChange={(e) => {
                        setPayoutRail(e.target.value);
                        setPayoutDest("");
                      }}
                    >
                      {!selected && <option value="">{t("portal.choosePayoutMethod", undefined, "Choose a method…")}</option>}
                      {offered.map((m) => (
                        <option key={m} value={m}>
                          {payoutMethodLabel(m)}
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })()}
              {selectedPayoutRail === "stripe_connect" && stripeSetupUnfinished && (
                <div className="of-row" role="status" style={{ gap: 8, fontSize: 12.5, color: "var(--warn)" }}>
                  <AlertCircle size={14} aria-hidden="true" />
                  <span>{t("portal.stripeSetupUnfinished", undefined, "Stripe setup isn't finished.")}</span>
                </div>
              )}
              {selectedPayoutRail === "stripe_connect" && (
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-stripe-country">
                    {t("portal.stripeCountryLabel", undefined, "Country of your bank account")}
                  </label>
                  <select
                    id="portal-stripe-country"
                    className="of-select"
                    required
                    aria-required="true"
                    value={stripeCountry}
                    onChange={(e) => setStripeCountry(e.target.value)}
                  >
                    <option value="" disabled>
                      {t("portal.stripeCountryChoose", undefined, "Choose your country…")}
                    </option>
                    {stripeConnectCountryOptions(locale).map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {selectedPayoutRail === "stripe_connect" && (
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  data-testid="stripe-express-onboard-btn"
                  aria-describedby={!stripeCountry ? "portal-stripe-country-hint" : undefined}
                  disabled={isLocked("portal-stripe-onboard") || !stripeCountry}
                  onClick={() =>
                    void runLocked("portal-stripe-onboard", async () => {
                      if (!stripeCountry) return;
                      const popup = openSafePopup();
                      // Only replacing an existing, different payout destination starts the 24-hour hold.
                      const replacesOtherDestination = hasPayoutDetails && savedPayoutMethod !== "stripe_connect";
                      try {
                        const res = await apiFetch<{ accountId: string; onboardingUrl: string; mode: string; coolingActive?: boolean }>(
                          "/portal/api/payouts/stripe-connect/onboard",
                          {
                            method: "POST",
                            headers: { Authorization: `Bearer ${portalToken}` },
                            body: JSON.stringify({ countryCode: stripeCountry }),
                          },
                        );
                        if (res.coolingActive ?? replacesOtherDestination) setPayoutCoolingNotice(true);
                        qc.invalidateQueries({ queryKey: ["portal-me"] });
                        if (res.mode === "live_api" && res.onboardingUrl) {
                          popup.navigate(res.onboardingUrl);
                          notify(
                            t(
                              "portal.stripeFinishInNewTab",
                              undefined,
                              "Finish setting up Stripe in the new tab. We'll confirm once it's done.",
                            ),
                          );
                        } else {
                          popup.close();
                          notify(t("portal.stripeAccountSaved", undefined, "Stripe payout account saved."));
                        }
                      } catch (err) {
                        popup.close();
                        notify(err instanceof Error ? err.message : t("portal.stripeFailed", undefined, "Couldn't start Stripe setup. Try again."), "error");
                      }
                    })
                  }
                >
                  {stripeSetupUnfinished
                    ? t("portal.stripeContinueSetup", undefined, "Continue setup")
                    : t("portal.connectStripe", undefined, "Connect with Stripe")}
                </button>
              )}
              {selectedPayoutRail === "stripe_connect" && !stripeCountry && (
                <span id="portal-stripe-country-hint" className="of-muted" style={{ fontSize: 12 }}>
                  {t("portal.stripeCountryRequired", undefined, "Choose your country to continue.")}
                </span>
              )}
              {/* Stripe accounts are only linked through "Connect with Stripe"; typed account ids are refused. */}
              {selectedPayoutRail && selectedPayoutRail !== "stripe_connect" && (
              <>
              <div className="of-field">
                <label className="of-label" htmlFor="portal-payout-destination">
                  {payoutRail === "crypto_usdc"
                    ? t("portal.destUsdc", undefined, "USDC wallet address")
                    : payoutRail === "ach"
                      ? t("portal.destAch", undefined, "Routing and account number")
                      : payoutRail === "wire"
                        ? t("portal.destWire", undefined, "IBAN and SWIFT/BIC")
                        : payoutRail === "paypal"
                          ? t("portal.destPaypal", undefined, "PayPal email")
                          : payoutRail === "wise"
                            ? t("portal.destWise", undefined, "Wise email or account details")
                            : t("portal.destGeneric", undefined, "Account ID, email or IBAN")}
                </label>
                <input
                  id="portal-payout-destination"
                  className="of-input"
                  placeholder={
                    maskedPayoutSummary ||
                    (payoutRail === "crypto_usdc" ? "0x71C...89A" : payoutRail === "paypal" || payoutRail === "wise" ? "payouts@creator.io" : "")
                  }
                  value={payoutDest}
                  onChange={(e) => setPayoutDest(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={isLocked("portal-save-payout") || !selectedPayoutRail || !payoutDest.trim()}
                onClick={() =>
                  void runLocked("portal-save-payout", async () => {
                    try {
                      const updated = await apiFetch<{ coolingActive?: boolean }>("/portal/api/payout-settings", {
                        method: "PATCH",
                        headers: { Authorization: `Bearer ${portalToken}` },
                        body: JSON.stringify({ payoutMethodType: selectedPayoutRail, payoutDestination: payoutDest.trim() }),
                      });
                      setPayoutDest("");
                      // The 24-hour hold only follows a change to an existing destination, never the first save.
                      const holdStarted = updated?.coolingActive ?? hasPayoutDetails;
                      if (holdStarted) setPayoutCoolingNotice(true);
                      qc.invalidateQueries({ queryKey: ["portal-me"] });
                      notify(
                        holdStarted
                          ? t(
                              "portal.payoutMethodSaved",
                              undefined,
                              "Payout method saved. For your security, payouts pause for 24 hours after a change.",
                            )
                          : t("portal.payoutMethodSavedNoHold", undefined, "Payout method saved."),
                      );
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("portal.payoutMethodSaveFailed", undefined, "Couldn't save your payout method. Check the details and try again."), "error");
                    }
                  })
                }
              >
                {t("portal.savePayoutMethod", undefined, "Save payout method")}
              </button>
              </>
              )}
            </div>
          </div>

          <div className="of-card of-stack">
            <div className="of-card-header" style={{ flexWrap: "wrap", gap: 8 }}>
              <h3 className="of-card-title">{t("portal.commissionsTitle", undefined, "Your commissions")}</h3>
              {allCommissions.length > 0 && (
                <div
                  className="of-row"
                  role="group"
                  aria-label={t("portal.commissionFilterLabel", undefined, "Filter commissions by status")}
                  style={{ gap: 5, flexWrap: "wrap" }}
                >
                  {(
                    [
                      ["all", t("ux.filterAllStatuses")],
                      ["pending", t("portal.pendingNotPayable", undefined, "Pending (not yet payable)")],
                      ["payable", t("portal.statusAvailable", undefined, "Available")],
                      ["processing", t("ux.statusProcessing")],
                      ["paid", t("ux.statusPaid")],
                      ["refunded", t("portal.filterRefunded", undefined, "Refunded")],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={commissionStatusFilter === id}
                      className={`of-btn of-btn-sm ${commissionStatusFilter === id ? "of-btn-primary" : ""}`}
                      onClick={() => setCommissionStatusFilter(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            {holdWindowText && (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>{holdWindowText}</p>
            )}
            {renderCappedNote(allCommissions.length, me.totals?.commissions)}
            {allCommissions.length === 0 ? (
              <p className="of-muted" style={{ margin: 0 }}>
                {t(
                  "portal.noCommissionsYet",
                  undefined,
                  "No commissions yet. They show up here after your first referred sale.",
                )}
              </p>
            ) : (
              <DataTable
                data={filteredCommissions}
                columns={commissionColumns}
                searchPlaceholder={t("portal.searchCommissions", undefined, "Search commissions…")}
                emptyMessage={t("portal.noCommissionsInFilter", undefined, "No commissions with this status.")}
                exportCsvFilename="partner-commissions.csv"
                exportCsvColumns={[
                  { header: "Order / Source", accessor: (r) => r.external_order_id || "Sponsorship / Bonus" },
                  { header: t("portal.colCommissionType", undefined, "Type"), accessor: (r) => commissionTypeLabel(r.commission_tier, (r as { external_order_id?: string | null }).external_order_id) },
                  { header: "Amount", accessor: (r) => formatMoney(r.amount_minor, r.currency) },
                  { header: "Status", accessor: (r) => portalEarningStatusText(r.status, t) },
                  {
                    header: t("portal.colAvailableOn", undefined, "Available on"),
                    accessor: (r) => (isPendingCommissionStatus(r.status) ? new Date(r.matures_at).toISOString().slice(0, 10) : ""),
                  },
                ]}
                labels={tableLabels}
              />
            )}
          </div>

          <div className="of-card of-stack">
            <h3 className="of-card-title">{t("portal.ordersTitle", undefined, "Orders from your referrals")}</h3>
            {renderCappedNote(me.conversions.length, me.totals?.conversions)}
            <DataTable
              data={me.conversions}
              columns={conversionColumns}
              searchPlaceholder={t("portal.searchOrders", undefined, "Search orders…")}
              emptyMessage={t("portal.noOrdersYet", undefined, "No orders yet. Share your link or promo code to get started.")}
              exportCsvFilename="partner-referred-orders.csv"
              exportCsvColumns={[
                { header: "Order Ref", accessor: (r) => r.external_order_id },
                { header: "Channel", accessor: (r) => r.channel },
                { header: "Net Revenue", accessor: (r) => formatMoney(r.net_basis_amount_minor, me.program.currency) },
                { header: "Status", accessor: (r) => portalEarningStatusText(r.status, t) },
                { header: "Created", accessor: (r) => new Date(r.created_at).toISOString().slice(0, 10) },
              ]}
              labels={tableLabels}
            />
          </div>
        </div>
      )}

      {/* TAB 6: PARTNER REFERRALS, AGREEMENTS & TAX FORMS */}
      {me && tab === "recruit" && !memberViewer && !brandPreview && (
        <div className="of-stack">
          {renderContractsSection()}

          <div className="of-stack">
            <div className="of-card of-stack">
              <div className="of-card-header">
                <h3 className="of-card-title">
                  <ShieldCheck size={16} aria-hidden="true" /> {t("portal.taxFormTitle", undefined, "Tax form (W-9, W-8BEN or EU DAC7)")}
                </h3>
                {taxStatus === "verified" && (
                  <StatusBadge
                    status="verified"
                    showIcon
                    label={t("portal.taxStatusVerified", { form: me.taxProfile!.tax_form_type }, "{{form}} approved")}
                  />
                )}
                {taxStatus === "pending_review" && (
                  <StatusBadge
                    status="pending_review"
                    showIcon
                    label={t("portal.taxWaitingReview", undefined, "Waiting for the brand's review")}
                  />
                )}
                {taxStatus === "expired" && (
                  <StatusBadge
                    status="expired"
                    showIcon
                    label={
                      taxExpiredOn
                        ? t("portal.taxExpiredOn", { date: taxExpiredOn }, "Expired on {{date}} — submit a new form")
                        : t("portal.taxExpired", undefined, "Expired — submit a new form")
                    }
                  />
                )}
                {taxStatus === "rejected" && (
                  <StatusBadge
                    status="rejected"
                    showIcon
                    label={t("portal.taxStatusRejected", undefined, "Changes requested")}
                  />
                )}
              </div>
              {taxStatus === "rejected" && (
                <div className="of-card" role="status" style={{ background: "var(--err-bg)", borderColor: "var(--err-border)", padding: "10px 12px", fontSize: 13 }}>
                  {me.taxProfile?.review_note
                    ? t("portal.taxReviewNote", { note: me.taxProfile.review_note }, "Note from the brand: {{note}}")
                    : t("portal.taxRejectedNoNote", undefined, "The brand asked you to update your tax form. Check the details and submit it again.")}
                </div>
              )}
              {!taxFormRequired && !taxStatus && (
                <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                  {t("portal.taxFormOptional", undefined, "This program doesn't require a tax form before paying you, but you can submit one now.")}
                </p>
              )}
              <div className="of-grid-2" style={{ gap: 10 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-tax-legal-name">{t("portal.taxLegalNameLabel", undefined, "Legal name (person or business)")}</label>
                  <input
                    id="portal-tax-legal-name"
                    className="of-input"
                    autoComplete="name"
                    required
                    value={taxLegalName}
                    onChange={(e) => setTaxLegalName(e.target.value)}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-tax-entity">{t("portal.taxEntityLabel", undefined, "You are filing as")}</label>
                  <select id="portal-tax-entity" className="of-select" value={taxEntityType} onChange={(e) => setTaxEntityType(e.target.value as typeof taxEntityType)}>
                    <option value="individual">{t("portal.entityIndividual", undefined, "An individual / sole proprietor")}</option>
                    <option value="llc">{t("portal.entityLlc", undefined, "An LLC")}</option>
                    <option value="corporation">{t("portal.entityCorporation", undefined, "A corporation")}</option>
                  </select>
                </div>
              </div>
              <div className="of-grid-3" style={{ gap: 8 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-tax-form-type">{t("portal.taxFormTypeLabel", undefined, "Form")}</label>
                  <select
                    id="portal-tax-form-type"
                    className="of-select"
                    value={taxFormType}
                    onChange={(e) => {
                      const next = e.target.value as typeof taxFormType;
                      setTaxFormType(next);
                      if (next === "W9" && taxCountry !== "US") setTaxCountry("US");
                      if (next === "DAC7" && taxCountry === "US") setTaxCountry("DE");
                      if (next !== "W9" && taxCountry === "US") setTaxCountry("CA");
                    }}
                  >
                    <option value="W9">{t("portal.formW9", undefined, "W-9 (US partners)")}</option>
                    <option value="W8BEN">{t("portal.formW8ben", undefined, "W-8BEN (non-US individuals)")}</option>
                    <option value="W8BENE">{t("portal.formW8bene", undefined, "W-8BEN-E (non-US companies)")}</option>
                    <option value="DAC7">{t("portal.formDac7", undefined, "EU DAC7 form (EU partners)")}</option>
                  </select>
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-tax-country">{t("portal.taxCountryLabel", undefined, "Country (2-letter code)")}</label>
                  <input
                    id="portal-tax-country"
                    className="of-input"
                    maxLength={2}
                    value={taxCountry}
                    onChange={(e) => {
                      const next = e.target.value.toUpperCase();
                      setTaxCountry(next);
                      const euCodes = new Set(["AT","BE","BG","HR","CY","CZ","DK","EE","FI","FR","DE","GR","HU","IE","IT","LV","LT","LU","MT","NL","PL","PT","RO","SK","SI","ES","SE"]);
                      if (next === "US") setTaxFormType("W9");
                      else if (euCodes.has(next) && taxFormType === "W9") setTaxFormType("DAC7");
                      else if (next.length === 2 && taxFormType === "W9") setTaxFormType("W8BEN");
                    }}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="portal-tax-tin-last4">
                    {taxFormType === "W9"
                      ? t("portal.taxTinLast4Us", undefined, "Last 4 digits of your SSN or EIN")
                      : taxFormType === "DAC7"
                        ? t("portal.taxTinLast4Dac7", undefined, "Last 4 digits of your tax ID")
                        : t("portal.taxTinLast4Foreign", undefined, "Last 4 digits of your tax ID (optional)")}
                  </label>
                  <input
                    id="portal-tax-tin-last4"
                    className="of-input"
                    maxLength={4}
                    inputMode="numeric"
                    autoComplete="off"
                    aria-describedby={taxFormType === "DAC7" ? "portal-tax-dac7-help" : undefined}
                    placeholder={t("portal.taxTinLast4Placeholder", undefined, "4 digits")}
                    value={taxTinLast4}
                    onChange={(e) => setTaxTinLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  />
                </div>
              </div>
              {taxFormType === "DAC7" && (
                <p id="portal-tax-dac7-help" className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                  {t(
                    "portal.taxDac7Requirement",
                    undefined,
                    "EU DAC7 needs your tax ID (full or last 4 digits) or your EU VAT ID — at least one is required.",
                  )}
                </p>
              )}
              {taxFormType === "DAC7" && (
                <div className="of-grid-3" style={{ gap: 8 }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-tax-full-tin">
                      {t("portal.taxFullTinLabel", undefined, "Full EU tax ID (stored encrypted)")}
                    </label>
                    <input
                      id="portal-tax-full-tin"
                      autoComplete="off"
                      aria-describedby="portal-tax-dac7-help"
                      className="of-input"
                      value={taxFullTin}
                      onChange={(e) => setTaxFullTin(e.target.value)}
                      placeholder={t("portal.taxFullTinPlaceholder", undefined, "e.g. DE12345678901")}
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-tax-vat">
                      {t("portal.taxVatLabel", undefined, "EU VAT ID")}
                    </label>
                    <input
                      id="portal-tax-vat"
                      aria-describedby="portal-tax-dac7-help"
                      className="of-input"
                      value={taxVatId}
                      onChange={(e) => setTaxVatId(e.target.value.toUpperCase())}
                      placeholder="DE999999999"
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="portal-tax-dob-or-reg">
                      {taxEntityType === "individual"
                        ? t("portal.taxBirthDateLabel", undefined, "Date of birth")
                        : t("portal.taxBusinessRegLabel", undefined, "Business registration number")}
                    </label>
                    {taxEntityType === "individual" ? (
                      <input
                        id="portal-tax-dob-or-reg"
                        className="of-input"
                        type="date"
                        value={taxBirthDate}
                        onChange={(e) => setTaxBirthDate(e.target.value)}
                      />
                    ) : (
                      <input
                        id="portal-tax-dob-or-reg"
                        className="of-input"
                        value={taxBusinessReg}
                        onChange={(e) => setTaxBusinessReg(e.target.value)}
                        placeholder="HRB 12345"
                      />
                    )}
                  </div>
                </div>
              )}
              <div className="of-field">
                <label className="of-label" htmlFor="portal-tax-signature">{t("portal.taxSignatureLabel", undefined, "Sign by typing your legal name")}</label>
                <input
                  id="portal-tax-signature"
                  className="of-input"
                  required
                  autoComplete="off"
                  value={taxSignature}
                  onChange={(e) => setTaxSignature(e.target.value)}
                  placeholder={t("portal.taxSignaturePlaceholder", undefined, "Your full legal name")}
                  aria-describedby="portal-tax-signature-help"
                />
                <span id="portal-tax-signature-help" className="of-muted" style={{ fontSize: 12 }}>
                  {t(
                    "portal.taxSignatureHelp",
                    undefined,
                    "Typing your name here is your legal signature. Only you can sign this form.",
                  )}
                </span>
              </div>
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={
                  isLocked("portal-save-tax") ||
                  !taxLegalName.trim() ||
                  taxSignature.trim().length < 2 ||
                  !/^[A-Za-z]{2}$/.test(taxCountry) ||
                  (taxFormType === "W9" && taxTinLast4.length !== 4) ||
                  (taxFormType === "DAC7" && taxTinLast4.length !== 4 && !taxFullTin.trim() && !taxVatId.trim())
                }
                onClick={() =>
                  void runLocked("portal-save-tax", async () => {
                    try {
                      const saved = await apiFetch<{ data?: { status?: string } | null }>("/portal/api/tax-profile", {
                        method: "PUT",
                        headers: { Authorization: `Bearer ${portalToken}` },
                        body: JSON.stringify({
                          legalName: taxLegalName.trim(),
                          entityType: taxEntityType,
                          countryCode: taxCountry,
                          taxFormType,
                          tinLast4: taxTinLast4,
                          ...(taxFullTin.trim() ? { fullTin: taxFullTin.trim(), tinIssuingCountry: taxCountry } : {}),
                          ...(taxVatId.trim() ? { vatId: taxVatId.trim() } : {}),
                          ...(taxBirthDate.trim() ? { birthDate: taxBirthDate.trim() } : {}),
                          ...(taxBusinessReg.trim() ? { businessRegNumber: taxBusinessReg.trim() } : {}),
                          // Always the partner's own typed signature — never filled in on their behalf.
                          electronicSignature: taxSignature.trim(),
                        }),
                      });
                      setTaxFullTin("");
                      setTaxSignature("");
                      qc.invalidateQueries({ queryKey: ["portal-me"] });
                      const savedStatus = saved?.data?.status;
                      notify(
                        savedStatus === "verified"
                          ? t("portal.taxSavedVerified", undefined, "Tax form signed and approved.")
                          : savedStatus === "pending_review"
                            ? t("portal.taxSavedPendingReview", undefined, "Tax form submitted. The brand will review it.")
                            : t("portal.taxSaved", undefined, "Tax form submitted."),
                      );
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("portal.taxSaveFailed", undefined, "Couldn't submit your tax form. Please try again."), "error");
                    }
                  })
                }
              >
                {t("portal.taxSubmitButton", undefined, "Sign and submit tax form")}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 7: ACCOUNT (sign-in security, email preferences, team, postback, data export, leave/erase) */}
      {me && tab === "account" && !memberViewer && !brandPreview && (
        <div className="of-stack">
          <PortalAccountPanel
            apiFetch={(path, init) => apiFetch(path, init)}
            notify={notify}
            me={me}
            onChanged={() => void meQuery.refetch()}
            onErased={() => void handlePortalSignOut()}
            twoFactor={
              <>
                <PortalTwoFactorSettings
                  t={t}
                  apiFetch={(path, init) => apiFetch(path, init)}
                  notify={notify}
                  onSessionUpgraded={(tok) => {
                    localStorage.setItem("of_portal_token", tok);
                    setPortalToken(tok);
                  }}
                />
                <PortalPostbackSettings t={t} apiFetch={(path, init) => apiFetch(path, init)} notify={notify} />
                <PortalAiAssistantSettings
                  t={t}
                  apiFetch={(path, init) => apiFetch(path, init)}
                  notify={notify}
                  mcpUrl={`${typeof window !== "undefined" ? window.location.origin : ""}/portal/mcp`}
                  signIn="token"
                />
                <PortalTeamSettings
                  t={t}
                  apiFetch={(path, init) => apiFetch(path, init)}
                  notify={notify}
                  returnTo={typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : undefined}
                />
              </>
            }
          />
        </div>
      )}
      </div>

      {me && supportLine(me.program.name)}
      {!boot.hidePoweredBy && (
        <div style={{ textAlign: "center", fontSize: 12, color: "var(--muted)", paddingTop: 12, paddingBottom: 8 }}>
          {t("portal.poweredBy")}
        </div>
      )}

      {/* Accessible Contract Reader Modal (`FE-22`, `FE-29`) */}
      <ModalDialog
        open={Boolean(contractPreview)}
        onClose={() => setContractPreview(null)}
        title={contractPreview ? `${contractPreview.title} (v${contractPreview.version})` : t("portal.contractsTitle")}
        subtitle={contractPreview?.summary_note ?? undefined}
        maxWidth={640}
      >
        {contractPreview && (
          <div className="of-stack" style={{ gap: 10 }}>
            <pre className="of-code" style={{ whiteSpace: "pre-wrap", fontSize: 12.5, maxHeight: 360 }}>
              {contractPreview.body_markdown}
            </pre>
          </div>
        )}
      </ModalDialog>

      {/* Sticky Mobile Floating Pill Bar (`FE-21`) */}
      <nav
        className="of-mobile-tabs"
        role="tablist"
        aria-label={t("portal.tabsAria", undefined, "Partner portal sections")}
        onKeyDown={(e) =>
          handlePortalTabListKeyDown(e, visibleTabIds, tab, (id) => {
            selectTab(id);
            setTimeout(() => document.getElementById(`portal-mobile-tab-${id}`)?.focus(), 0);
          })
        }
      >
        {(
          [
            ["home", t("portal.mobileOverview", undefined, "Overview"), Home],
            ["share", t("portal.mobileLinks"), Share2],
            ["campaigns", t("portal.mobileBriefs"), Video],
            ["kit", t("portal.mobileMedia"), Image],
            ["earnings", t("portal.mobilePayouts", undefined, "Payouts"), Wallet],
            ["recruit", t("portal.mobileTax"), Users],
            ["account", t("portal.tabAccount", undefined, "Account"), Settings],
          ] as const
        )
          .filter(([id]) => visibleTabIds.includes(id)).map(([id, label, Icon]) => (
          <button
            key={id}
            id={`portal-mobile-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            aria-controls={PORTAL_TABPANEL_ID}
            tabIndex={tab === id ? 0 : -1}
            className={`of-mobile-tab ${tab === id ? "active" : ""}`}
            onClick={() => selectTab(id)}
          >
            <Icon size={16} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>

      {toast && (
        <div
          className={`of-toast ${toast.kind === "error" ? "of-toast-error" : ""}`}
          role={toast.kind === "error" ? "alert" : "status"}
          aria-live={toast.kind === "error" ? "assertive" : "polite"}
        >
          {toast.msg}
        </div>
      )}
    </main>
  );
}
