import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApplicationReviewSettings } from "./ApplicationReviewSettings";
import { TierHoldInput } from "./TierHoldInput";
import { TierPolicyControls } from "./TierPolicyControls";
import {
  ProgramTemplatePicker,
  TemplateSettingsFields,
  settingsFromTemplate,
  templateRequestFields,
  useProgramTemplates,
  useTemplateCopy,
  type ProgramTemplateItem,
  type TemplateSettings,
} from "./ProgramTemplatePicker";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useBlocker, useLocation, useNavigate } from "@tanstack/react-router";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Circle,
  Copy,
  KeyRound,
  Layers,
  Plus,
  Sparkles,
  Trash2,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import {
  CURRENCY_EXPONENTS,
  capDaysToMonths,
  CommissionLimitFields,
  CommissionLimitsDisclosure,
  commissionCapBody,
  commissionLimitLabels,
  commissionLimitsBody,
  commissionLimitsError,
  commissionLimitsOf,
  ExactDaysHelp,
  LandingPageEditor,
  NO_COMMISSION_LIMITS,
  withExactDays,
  type CommissionLimitContext,
  type CommissionLimits,
  TrademarkMonitorCard,
  CurrencyAmountInput,
  DateRangePickerPill,
  PercentBpsInput,
  resolveDateRangeBounds,
  TrendAreaChart,
  useActionLock,
  useWorkspaceRbac,
  type DateRangePreset,
  type TrendChartMetric,
  type TrendSeriesPoint,
  PeriodChange,
  activityTime,
  describeActivity,
  type ActivityEvent,
  type AppOfferValues,
  MobileAppFields,
  openSignupPreview,
} from "@openfiliate/ui";
import { apiFetch, getApiContext } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { getLocaleMeta, useI18n } from "../../lib/i18n";
import {
  consolePath,
  keepConsoleSearch,
  OSS_DATE_RANGE_PRESETS,
  type ConsoleTarget,
} from "../../route-constants";
import {
  ConsoleLink,
  buildSignupLink,
  buildTrackingSnippet,
  CreateProgramFirst,
  QueryStatusLine,
  Status,
  useCopyText,
  useSearchParamState,
} from "./ConsoleShared";
import "./console-home-programs.css";

export interface ProgramItem {
  id: string;
  slug: string;
  name: string;
  status: string;
  currency: string;
  primary_landing_url: string;
  ios_app_store_url?: string | null;
  android_play_store_url?: string | null;
  mobile_offering_key?: string | null;
  apple_offer_identifier?: string | null;
  google_play_offer_id?: string | null;
  attribution_model?: string;
  cookie_window_days: number;
  hold_window_days: number;
  min_payout_minor: number;
  auto_approve_affiliates?: number;
  allow_reattribution_after_churn_days?: number | null;
  one_time_purchase_policy?: string | null;
  first_purchase_window_days?: number | null;
  refund_clawback_policy?: string | null;
  refund_clawback_days?: number | null;
  commission_review?: string | null;
  allow_house_promo_stacking?: number;
  commission_basis: string;
  coupon_vs_click_priority: string;
  mlm_enabled: number;
  mlm_tier2_mode?: string;
  mlm_tier2_rate_bps: number | null;
  /** 1: no short links, partners share only links to the program's own site. */
  site_links_only?: number;
  branding_json: string;
  terms_markdown?: string | null;
}

/** Every ISO 4217 currency the server accepts for a program (`packages/core/src/money.ts`). */
const PROGRAM_CURRENCY_CODES: readonly string[] = Object.keys(CURRENCY_EXPONENTS)
  .filter((code) => /^[A-Z]{3}$/.test(code))
  .sort();

/** Region → its own currency, for the default guess (only used when the server supports it). */
const REGION_CURRENCY: Readonly<Record<string, string>> = (() => {
  const map: Record<string, string> = {
    US: "USD", PR: "USD", EC: "USD", SV: "USD", PA: "USD", GB: "GBP", CA: "CAD", AU: "AUD", NZ: "NZD", CH: "CHF", LI: "CHF",
    CN: "CNY", HK: "HKD", TW: "TWD", SG: "SGD", BR: "BRL", IN: "INR", MX: "MXN", SE: "SEK", NO: "NOK", DK: "DKK",
    PL: "PLN", CZ: "CZK", HU: "HUF", RO: "RON", TR: "TRY", ZA: "ZAR", ID: "IDR", TH: "THB", PH: "PHP", MY: "MYR",
    AE: "AED", SA: "SAR", IL: "ILS", CO: "COP", AR: "ARS", PE: "PEN", NG: "NGN", PK: "PKR", EG: "EGP", UA: "UAH",
    BI: "BIF", CL: "CLP", DJ: "DJF", GN: "GNF", IS: "ISK", JP: "JPY", KM: "KMF", KR: "KRW", MG: "MGA", PY: "PYG",
    RW: "RWF", UG: "UGX", VN: "VND", VU: "VUV", BH: "BHD", IQ: "IQD", JO: "JOD", KW: "KWD", LY: "LYD", OM: "OMR",
    TN: "TND", PF: "XPF", NC: "XPF", WF: "XPF",
  };
  for (const r of ["AT", "BE", "BG", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK", "AD", "MC", "SM", "VA", "ME", "XK"]) map[r] = "EUR";
  for (const r of ["CM", "CF", "TD", "CG", "GQ", "GA"]) map[r] = "XAF";
  for (const r of ["BJ", "BF", "CI", "GW", "ML", "NE", "SN", "TG"]) map[r] = "XOF";
  return map;
})();

/**
 * Searchable list of every currency the server supports: type a code or a name ("yen", "EUR"),
 * then pick from the list. The chosen currency always stays in the list.
 */
function CurrencyPicker({
  id,
  value,
  onChange,
  disabled,
  describedBy,
}: {
  id: string;
  value: string;
  onChange: (code: string) => void;
  disabled?: boolean;
  describedBy?: string;
}) {
  const { t, locale } = useI18n();
  const intlLocale = getLocaleMeta(locale).intlLocale;
  const [query, setQuery] = useState("");
  const options = useMemo(() => {
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames([intlLocale], { type: "currency" });
    } catch {
      names = null;
    }
    return PROGRAM_CURRENCY_CODES.map((code) => {
      const name = names?.of(code);
      return { code, label: name && name !== code ? `${code} · ${name}` : code };
    });
  }, [intlLocale]);
  const q = query.trim().toLowerCase();
  const shown = q ? options.filter((o) => o.code === value || o.label.toLowerCase().includes(q)) : options;
  return (
    <div className="of-stack" style={{ gap: 6 }}>
      <input
        type="search"
        className="of-input"
        aria-label={t("setupUx.currencySearch", undefined, "Search currencies")}
        aria-controls={id}
        placeholder={t("setupUx.currencySearch", undefined, "Search currencies")}
        value={query}
        disabled={disabled}
        onChange={(e) => setQuery(e.target.value)}
      />
      <select
        id={id}
        className="of-select"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={describedBy}
      >
        {shown.map((c) => (
          <option key={c.code} value={c.code}>
            {c.label}
          </option>
        ))}
      </select>
      <span className="of-sr-only" aria-live="polite">
        {q ? t("setupUx.currencyMatches", { count: shown.length }, "{{count}} currencies match") : ""}
      </span>
    </div>
  );
}

type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

function makeProgramLabels(t: Translate) {
  const basisLabel = (b: string): string =>
    b === "gross"
      ? t("console.basisGross", undefined, "Full order amount")
      : b === "net_excl_tax"
        ? t("console.basisNetExclTax", undefined, "Order amount minus tax")
        : t("console.basisNetProceeds", undefined, "What you actually receive (after refunds and any app-store fee)");
  const priorityLabel = (p: string): string =>
    p === "click_wins"
      ? t("console.priorityClickWins", undefined, "The partner whose link was clicked")
      : p === "split_50_50"
        ? t("console.prioritySplit", undefined, "Split 50/50 between both partners")
        : t("console.priorityCouponWins", undefined, "The partner whose promo code was used");
  const scopeLabel = (scopeType: string): string =>
    scopeType === "group"
      ? t("console.ruleScopeTier", undefined, "A partner tier")
      : scopeType === "affiliate_override"
        ? t("console.ruleScopePartner", undefined, "One partner")
        : scopeType === "program_default"
          ? t("console.ruleScopeDefault", undefined, "Everything (default)")
          : t("console.ruleScopeSku", undefined, "A plan or product");
  return { basisLabel, priorityLabel, scopeLabel };
}

function normalizeHttpUrl(value: string): string {
  const v = value.trim();
  if (!v) return v;
  return /^https?:\/\//i.test(v) ? v : `https://${v.replace(/^\/+/, "")}`;
}

function slugifyHandle(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
}

function bpsToPercent(bps: number): string {
  const pct = Math.round(bps) / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/\.?0+$/, "");
}

// ============================================================================
// Navigation helpers: a page is a path, a filter is a search param.
// ============================================================================

export type ConsoleLinkExtras = {
  /** Page filters to set on arrival (`{ status: "pending" }` → `?status=pending`). */
  search?: Record<string, string>;
  /** Element to scroll to / open on arrival (`create` → `#create`). */
  hash?: string;
};

function searchWith(extra?: Record<string, string>) {
  return (prev: Record<string, unknown>) => ({ ...keepConsoleSearch(prev), ...(extra ?? {}) });
}

/** Navigate to a console page with optional filters, keeping `program`, `env`, `lang` and `range`. */
export function useConsoleGoTo() {
  const navigate = useNavigate();
  return (target: ConsoleTarget, extra?: ConsoleLinkExtras) => {
    void navigate({
      to: consolePath(target) as "/app",
      search: searchWith(extra?.search) as never,
      hash: extra?.hash,
    });
  };
}

/** A real link to a console page plus filters (`/app/orders?status=flagged_hold`). */
export function ConsolePathLink({
  to,
  search,
  hash,
  children,
  ...rest
}: { to: ConsoleTarget; children: React.ReactNode } & ConsoleLinkExtras &
  Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href" | "children">) {
  return (
    <Link {...rest} to={consolePath(to) as "/app"} search={searchWith(search) as never} hash={hash} activeProps={{}}>
      {children}
    </Link>
  );
}

/** Where "Create program" goes from anywhere in the console. */
export const CREATE_PROGRAM_TARGET: { to: ConsoleTarget; hash: string } = { to: { section: "programs" }, hash: "create" };

type TrackingKeyRecord = {
  key_prefix: string;
  key_type: string;
  env_mode: string;
  program_id?: string | null;
  revoked_at?: number | null;
  last_used_at?: number | null;
};

/**
 * When the tracking code was last seen for this workspace and mode: the latest use of a website
 * (publishable) key, or the latest day with a partner-link visit. `null` = never seen.
 */
export function trackingLastSeenAt(
  keys: TrackingKeyRecord[] | undefined,
  envMode: string,
  programId: string | null | undefined,
  series: Array<{ bucketStartMs: number; clicks: number }> | undefined,
  /** With several programs, a key they share says nothing about this one's website: only its own key or visits do. */
  severalPrograms = false,
): number | null {
  let seen = 0;
  for (const k of keys ?? []) {
    if (k.key_type !== "publishable" || k.revoked_at || k.env_mode !== envMode) continue;
    if (k.program_id && programId && k.program_id !== programId) continue;
    if (!k.program_id && severalPrograms) continue;
    if (k.last_used_at && k.last_used_at > seen) seen = k.last_used_at;
  }
  for (const p of series ?? []) {
    if (p.clicks > 0 && p.bucketStartMs > seen) seen = p.bucketStartMs;
  }
  return seen > 0 ? seen : null;
}

export const WEBSITE_TRACKING_ANCHOR = "website-tracking";

/**
 * "Website tracking" card (top of Developers): the tracking code, "Create website key" when there's
 * none yet, and "Check installation", which reports whether we've seen the code working.
 */
export function WebsiteTrackingCard({
  program,
  programCount = 1,
  userRole = "owner",
  notify,
}: {
  program: ProgramItem | null;
  /** How many programs the instance has. */
  programCount?: number;
  userRole?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t, locale } = useI18n();
  const intlLocale = getLocaleMeta(locale).intlLocale;
  const qc = useQueryClient();
  const rbac = useWorkspaceRbac(userRole);
  const copyText = useCopyText(notify);
  const { isLocked, runLocked } = useActionLock();
  const location = useLocation();
  const cardRef = useRef<HTMLElement | null>(null);
  const ctx = getApiContext();
  const envMode: "live" | "test" = ctx.envMode === "test" ? "test" : "live";
  const envScope = `${ctx.orgId || ""}:${envMode}`;
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<{ ok: true; seenAt: number | null } | { ok: false } | null>(null);

  useEffect(() => {
    if (String(location.hash ?? "").replace(/^#/, "") === WEBSITE_TRACKING_ANCHOR) {
      cardRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [location.hash]);
  useEffect(() => setCheck(null), [program?.id, envMode]);

  const keysQuery = useQuery({
    queryKey: ["api-keys", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () => apiFetch<{ data: TrackingKeyRecord[] }>("/v1/api-keys"),
  });
  const publishableKey = useMemo<string | null>(() => {
    const candidates = (keysQuery.data?.data ?? []).filter((k) => k.key_type === "publishable" && !k.revoked_at && k.env_mode === envMode);
    const exact = program?.id ? candidates.find((k) => k.program_id === program.id) : undefined;
    return exact?.key_prefix || candidates.find((k) => !k.program_id)?.key_prefix || null;
  }, [keysQuery.data?.data, envMode, program?.id]);
  const snippet = buildTrackingSnippet(publishableKey);

  function createKey() {
    if (!rbac.canManageApiKeys) return;
    void runLocked("tracking-card-create-pk", async () => {
      try {
        await apiFetch<{ fullKey: string }>("/v1/api-keys", {
          method: "POST",
          body: JSON.stringify({
            label: t("console.websiteScriptKeyLabel", undefined, "Website script"),
            keyType: "publishable",
            envMode,
            programId: program?.id,
          }),
        });
        await qc.invalidateQueries({ queryKey: ["api-keys"] });
        notify(t("console.publishableKeyCreated", undefined, "Website key created. Your tracking snippet is ready to copy."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.publishableKeyFailed", undefined, "Couldn't create the website key"), "error");
      }
    });
  }

  async function checkInstallation() {
    if (checking) return;
    setChecking(true);
    setCheck(null);
    try {
      const keys = await keysQuery.refetch();
      let series: TrendSeriesPoint[] | undefined;
      if (program?.id) {
        const now = Date.now();
        const qs = new URLSearchParams({ programId: program.id, bucket: "day", fromMs: String(now - 30 * 86_400_000), toMs: String(now) });
        series = (await apiFetch<{ series?: TrendSeriesPoint[] }>(`/v1/analytics/overview?${qs.toString()}`)).series;
      }
      if (keys.isError && !series) throw keys.error ?? new Error("check_failed");
      setCheck({ ok: true, seenAt: trackingLastSeenAt(keys.data?.data, envMode, program?.id, series, programCount > 1) });
    } catch {
      setCheck({ ok: false });
    } finally {
      setChecking(false);
    }
  }

  return (
    <section
      ref={cardRef}
      id={WEBSITE_TRACKING_ANCHOR}
      className="of-card of-stack"
      style={{ gap: 10, scrollMarginTop: 72 }}
      aria-labelledby="of-website-tracking-title"
      data-testid="website-tracking-card"
    >
      <div className="of-card-header">
        <h3 className="of-card-title" id="of-website-tracking-title">
          {t("setupUx.websiteTrackingTitle", undefined, "Website tracking")}
        </h3>
        <span className="of-row" style={{ gap: 6 }}>
          {snippet ? (
            <>
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() => void copyText(snippet, t("console.copiedSnippet", undefined, "Tracking code copied"))}
              >
                <Copy size={12} aria-hidden="true" /> {t("console.copySnippet")}
              </button>
              <button type="button" className="of-btn of-btn-sm" disabled={checking} onClick={() => void checkInstallation()}>
                {checking ? t("setupUx.checkingInstall", undefined, "Checking…") : t("setupUx.checkInstall", undefined, "Check installation")}
              </button>
            </>
          ) : rbac.canManageApiKeys && !keysQuery.isLoading && !keysQuery.isError ? (
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              disabled={isLocked("tracking-card-create-pk")}
              onClick={createKey}
            >
              <KeyRound size={12} aria-hidden="true" /> {t("console.createPublishableKey", undefined, "Create website key")}
            </button>
          ) : null}
        </span>
      </div>
      <p className="ofs-desc" style={{ margin: 0 }}>
        {t(
          "setupUx.websiteTrackingDesc",
          undefined,
          "Add the tracking code to every page of your website so visits from partner links are credited, even before you connect payments.",
        )}
      </p>
      {keysQuery.isLoading ? (
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>{t("common.loading")}</p>
      ) : keysQuery.isError ? (
        <QueryStatusLine q={keysQuery} />
      ) : snippet ? (
        <pre className="of-code" style={{ margin: 0, fontSize: 11.5, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{snippet}</pre>
      ) : (
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {rbac.canManageApiKeys
            ? t(
                "console.noPublishableKey",
                { mode: envMode === "test" ? t("common.sandbox") : t("common.live") },
                "You need a website key for {{mode}} mode before the script can work. Create one and the snippet appears here.",
              )
            : t("console.noPublishableKeyAskAdmin", undefined, "There's no website key yet. Ask a developer or admin to create one under Developers.")}
        </p>
      )}
      <p className="of-muted" role="status" style={{ margin: 0, fontSize: 12.5 }}>
        {check === null
          ? ""
          : !check.ok
            ? t("setupUx.checkInstallFailed", undefined, "Couldn't check right now. Try again.")
            : check.seenAt
              ? t(
                  "setupUx.trackingSeen",
                  { time: new Date(check.seenAt).toLocaleString(intlLocale, { dateStyle: "medium", timeStyle: "short" }) },
                  "Tracking code seen {{time}}",
                )
              : t(
                  "setupUx.trackingNotSeen",
                  undefined,
                  "We haven't seen your tracking code yet. Add it to your site, then open your site through one of your partner links.",
                )}
      </p>
    </section>
  );
}

/** A sensible default currency from the browser's region (a program's currency can't be changed later). */
function guessCurrency(): string {
  try {
    const lang = typeof navigator !== "undefined" ? navigator.language : "en-US";
    const region = (new Intl.Locale(lang).maximize().region ?? "US").toUpperCase();
    const code = REGION_CURRENCY[region] ?? "USD";
    return PROGRAM_CURRENCY_CODES.includes(code) ? code : "USD";
  } catch {
    return "USD";
  }
}

// ============================================================================
// Home
// ============================================================================

type OverviewStats = {
  clicksTotal: number;
  conversionsTotal: number;
  grossRevenueMinor: number;
  netRevenueMinor: number;
  totalCommissionsMinor: number;
  activeAffiliates: number;
  flaggedFraudCount: number;
  series?: TrendSeriesPoint[];
  /** The same length of time right before the chosen one; absent for "all time". */
  previous?: { fromMs: number; toMs: number; conversionsTotal: number; netRevenueMinor: number; totalCommissionsMinor: number } | null;
};

/** `GET /v1/review-queue`: open items that need a person (lists, newest first, max 50 each). */
export type ReviewQueueResponse = {
  pendingAffiliates?: unknown[];
  flaggedConversions?: unknown[];
  pendingPayoutRequests?: unknown[];
  pendingDeliverables?: unknown[];
  pendingDeals?: unknown[];
  /** Partners whose latest payment failed and who are still owed the money. */
  failedPayouts?: unknown[];
  /** Payout runs to pay by hand and mark as paid, or whose invoice is unpaid. */
  openPayoutRuns?: unknown[];
  /** Clicks or sales that stopped arriving, and sales that were turned away. */
  trackingIssues?: TrackingIssue[];
};

type TrackingIssue = {
  kind: "clicks_silent" | "sales_silent" | "sales_not_recorded" | "webhooks_not_processed";
  lastAt: number;
  count?: number;
  /** With `sales_not_recorded`: the provider that sent them, when it was one. */
  provider?: string | null;
};

export function reviewQueueCounts(data: ReviewQueueResponse | undefined) {
  return {
    applications: data?.pendingAffiliates?.length ?? 0,
    ordersToReview: data?.flaggedConversions?.length ?? 0,
    payoutRequests: data?.pendingPayoutRequests?.length ?? 0,
    deliverables: data?.pendingDeliverables?.length ?? 0,
    deals: data?.pendingDeals?.length ?? 0,
    failedPayouts: data?.failedPayouts?.length ?? 0,
    openPayoutRuns: data?.openPayoutRuns?.length ?? 0,
    tracking: data?.trackingIssues?.length ?? 0,
  };
}

export function reviewQueueQueryKey(orgId: string, envMode: string, programId: string | undefined) {
  return ["review-queue", orgId, envMode, programId] as const;
}

type SetupStep = {
  id: string;
  title: string;
  desc: string;
  done: boolean;
  /** Can't be checked with this role: shown, but not counted. */
  skipped?: boolean;
  checking: boolean;
  action: React.ReactNode;
};

export function OverviewTab({
  program,
  userRole = "owner",
  programsLoading,
  envMode: envModeProp,
  notify,
}: {
  program: ProgramItem | null;
  userRole?: string;
  programsLoading?: boolean;
  envMode?: "live" | "test";
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const ctx = getApiContext();
  const qc = useQueryClient();
  const effectiveOrgId = ctx.orgId || "org_default";
  const envMode: "live" | "test" = envModeProp ?? (ctx.envMode === "test" ? "test" : "live");
  const envScope = `${effectiveOrgId}:${envMode}`;
  const rbac = useWorkspaceRbac(userRole);
  const { t, locale, formatDate } = useI18n();
  const intlLocale = getLocaleMeta(locale).intlLocale;
  const copyText = useCopyText(notify);
  const { isLocked, runLocked } = useActionLock();
  const [dateRangePreset, setDateRangePreset] = useSearchParamState<DateRangePreset>("range", OSS_DATE_RANGE_PRESETS, "30d");
  const [chartMetric, setChartMetric] = useState<TrendChartMetric>("revenueMinor");
  const [showSteps, setShowSteps] = useState(false);
  const stepsId = useId();

  const fetchOverview = (preset: DateRangePreset, env?: "live" | "test") => {
    const bounds = resolveDateRangeBounds(preset);
    const qs = new URLSearchParams({ programId: program!.id, bucket: bounds.bucket });
    if (preset !== "all" && bounds.fromMs !== undefined && bounds.toMs !== undefined) {
      qs.set("fromMs", String(Math.round(bounds.fromMs)));
      qs.set("toMs", String(Math.round(bounds.toMs)));
      qs.set("compare", "previous_period");
    }
    return apiFetch<OverviewStats>(`/v1/analytics/overview?${qs.toString()}`, {}, env ? { envMode: env } : undefined);
  };

  const overviewQuery = useQuery({
    queryKey: ["analytics-overview", effectiveOrgId, envMode, program?.id, dateRangePreset],
    enabled: Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () => fetchOverview(dateRangePreset),
  });

  // Checklist signals: all-time and independent of the selected date range.
  const liveAllTimeQuery = useQuery({
    queryKey: ["analytics-overview", effectiveOrgId, "live", program?.id, "all"],
    enabled: Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () => fetchOverview("all", "live"),
  });
  const testAllTimeQuery = useQuery({
    queryKey: ["analytics-overview", effectiveOrgId, "test", program?.id, "all"],
    enabled: Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () => fetchOverview("all", "test"),
  });
  // "Invite your first partner" counts real (live) partners, whichever mode the console shows.
  const partnersCountQuery = useQuery({
    queryKey: ["setup-affiliates", effectiveOrgId, "live", program?.id],
    enabled: Boolean(program?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string }> }>(`/v1/affiliates?programId=${encodeURIComponent(program!.id)}`, {}, { envMode: "live" }),
  });
  const connectorsQuery = useQuery({
    queryKey: ["connectors", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; provider: string; status?: string; awaitingSecret?: boolean }> }>(`/v1/connectors?programId=${program!.id}`),
  });
  const checklistPayoutQuery = useQuery({
    queryKey: ["payout-config", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canExecutePayouts,
    queryFn: () =>
      apiFetch<{
        data: {
          execution_mode?: string;
          /** The server's own answer to "can this program pay partners?" (no guessing from saved keys). */
          payoutsConfigured?: boolean;
          /** What's missing when it can't, in plain words. */
          payoutsSetupNote?: string | null;
        } | null;
      }>(`/v1/programs/${program!.id}/payout-config`),
  });

  // "Needs attention" signals.
  const reviewQueueQuery = useQuery({
    queryKey: reviewQueueQueryKey(effectiveOrgId, envMode, program?.id),
    enabled: Boolean(program?.id) && rbac.canReadAffiliates,
    queryFn: () => apiFetch<ReviewQueueResponse>(`/v1/review-queue?programId=${encodeURIComponent(program!.id)}`),
  });

  const ov = overviewQuery.data;
  const pc = checklistPayoutQuery.data?.data;
  const clicksSeen = (liveAllTimeQuery.data?.clicksTotal ?? 0) > 0 || (testAllTimeQuery.data?.clicksTotal ?? 0) > 0;
  // "Any payment provider" sources count as connected too.
  const webhookSourcesQuery = useQuery({
    queryKey: ["webhook-sources", program?.id],
    enabled: Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () => apiFetch<{ data: Array<{ status: string }> }>(`/v1/webhook-sources?programId=${encodeURIComponent(program!.id)}`),
  });
  const billingConnected =
    (webhookSourcesQuery.data?.data ?? []).some((s) => s.status === "active") ||
    (connectorsQuery.data?.data ?? []).some((c) => !c.awaitingSecret && (c.status ?? "active") === "active");
  const payoutsConfigured = pc?.payoutsConfigured === true;
  const payoutsNote = pc && !pc.payoutsConfigured && pc.payoutsSetupNote ? pc.payoutsSetupNote : null;

  const stepLink = (to: ConsoleTarget, label: string, extra?: ConsoleLinkExtras) => (
    <ConsolePathLink to={to} search={extra?.search} hash={extra?.hash} className="of-btn of-btn-sm">
      {label}
    </ConsolePathLink>
  );
  const askText = (text: string) => (
    <span className="of-muted" style={{ fontSize: 12 }}>
      {text}
    </span>
  );

  const firstSaleEarned = (liveAllTimeQuery.data?.conversionsTotal ?? 0) > 0 && (liveAllTimeQuery.data?.totalCommissionsMinor ?? 0) > 0;
  const steps: SetupStep[] = [
    {
      id: "program",
      title: t("home.stepProgramTitle", undefined, "Create your program"),
      desc: t("home.stepProgramDesc", undefined, "Name it, add your website and choose what partners earn."),
      done: Boolean(program),
      checking: Boolean(programsLoading),
      action: rbac.canWritePrograms
        ? stepLink(CREATE_PROGRAM_TARGET.to, t("console.createProgram"), { hash: CREATE_PROGRAM_TARGET.hash })
        : askText(t("home.askAdmin", undefined, "Ask an owner or admin")),
    },
    {
      id: "connect",
      title: t("home.stepConnectTitle", undefined, "Connect your store or add tracking"),
      desc: t(
        "home.stepConnectDesc",
        undefined,
        "Connect Stripe, Shopify or your app store, or add the tracking code to your site, so sales are credited.",
      ),
      // Sales sent by the merchant's own server need neither: they show that it works.
      done: billingConnected || clicksSeen || (liveAllTimeQuery.data?.conversionsTotal ?? 0) > 0,
      checking: connectorsQuery.isLoading || liveAllTimeQuery.isLoading,
      // Developers opens with the "Website tracking" card (tracking code + "Check installation").
      action: stepLink({ section: "developers" }, t("home.stepConnectBtn", undefined, "Connect"), { hash: WEBSITE_TRACKING_ANCHOR }),
    },
    {
      id: "test",
      title: t("home.stepTestTitle", undefined, "Record a test order"),
      desc: t("home.stepTestDesc", undefined, "See a commission appear in test mode. No real money moves."),
      // Done only once a commission exists: a conversion that earned nothing hasn't shown the step works.
      // A real sale that earned a commission shows it too.
      done: (testAllTimeQuery.data?.totalCommissionsMinor ?? 0) > 0 || firstSaleEarned,
      checking: testAllTimeQuery.isLoading || liveAllTimeQuery.isLoading,
      action: stepLink({ section: "conversions" }, t("home.stepTestBtn", undefined, "Record a test order"), {
        search: { env: "test" },
      }),
    },
    {
      id: "partner",
      title: t("home.stepPartnerTitle", undefined, "Invite your first partner"),
      desc: t("home.stepPartnerDesc", undefined, "Invite someone by email or share your signup link."),
      done: (partnersCountQuery.data?.data?.length ?? 0) > 0 || (liveAllTimeQuery.data?.activeAffiliates ?? 0) > 0,
      checking: partnersCountQuery.isLoading || liveAllTimeQuery.isLoading,
      action: rbac.canWriteAffiliates
        ? stepLink({ section: "partners" }, t("home.stepPartnerBtn", undefined, "Invite a partner"), { hash: "invite" })
        : askText(t("home.askAdmin", undefined, "Ask an owner or admin")),
    },
    {
      id: "payouts",
      title: t("home.stepPayoutsTitle", undefined, "Set up payouts"),
      // The server's note is English only.
      desc: (locale === "en" && payoutsNote) || t("home.stepPayoutsDesc", undefined, "Choose how partners get paid: Stripe, PayPal, Wise or a CSV file."),
      done: payoutsConfigured,
      skipped: !rbac.canExecutePayouts,
      checking: checklistPayoutQuery.isLoading,
      action: rbac.canExecutePayouts
        ? stepLink({ section: "ledger" }, t("home.stepPayoutsBtn", undefined, "Set up payouts"))
        : askText(t("home.askFinance", undefined, "Ask an owner or finance teammate")),
    },
    {
      // Setup isn't over while everything so far happened in test mode: the launch ends with a real sale.
      id: "sale",
      title: t("home.stepSaleTitle", undefined, "Get your first real sale"),
      desc: t(
        "home.stepSaleDesc",
        undefined,
        "It appears here when a customer buys through a partner's link or code. Test orders don't count.",
      ),
      done: (liveAllTimeQuery.data?.conversionsTotal ?? 0) > 0,
      checking: liveAllTimeQuery.isLoading,
      action: stepLink({ section: "conversions" }, t("home.stepSaleBtn", undefined, "View live orders"), { search: { env: "live" } }),
    },
  ];
  const counted = steps.filter((s) => !s.skipped);
  const doneCount = counted.filter((s) => s.done).length;
  const complete = doneCount === counted.length;
  const nextStepId = steps.find((s) => !s.done && !s.skipped && !s.checking)?.id;
  const stepsVisible = !complete || showSteps;

  // ---- Needs attention ----
  const rq = reviewQueueCounts(reviewQueueQuery.data);
  const attention: Array<{
    id: string;
    count: number;
    label: string;
    to: ConsoleTarget;
    search?: Record<string, string>;
    hash?: string;
    tone?: "err";
    /** Something is wrong rather than waiting: a sign instead of a number. */
    alert?: boolean;
  }> = [
    ...(reviewQueueQuery.data?.trackingIssues ?? []).map((issue) => ({
      id: issue.kind,
      count: issue.count ?? 1,
      label:
        issue.kind === "clicks_silent"
          ? t("home.attnClicksSilent", { date: formatDate(issue.lastAt) }, "No partner clicks since {{date}}. Check your website tracking.")
          : issue.kind === "sales_silent"
            ? t("home.attnSalesSilent", { date: formatDate(issue.lastAt) }, "No partner sales since {{date}}. Check your store connection.")
            : issue.kind === "webhooks_not_processed"
              ? t("home.attnWebhooksNotProcessed", { count: issue.count ?? 0 }, "{{count|Webhook that couldn't be processed|Webhooks that couldn't be processed}}")
              : t("home.attnSalesNotRecorded", { count: issue.count ?? 0 }, "{{count|Sale that wasn't recorded|Sales that weren't recorded}}"),
      to: { section: "developers" as const },
      search: issue.kind === "sales_not_recorded" ? { events: "problems" } : undefined,
      hash: issue.kind === "clicks_silent" ? WEBSITE_TRACKING_ANCHOR : issue.kind === "sales_not_recorded" ? "recent-events" : issue.kind === "webhooks_not_processed" ? "webhook-sources" : undefined,
      tone: "err" as const,
      alert: issue.kind === "clicks_silent" || issue.kind === "sales_silent",
    })),
    ...(rbac.canReadConversions
      ? [
          {
            id: "orders",
            count: rq.ordersToReview,
            label: t("home.attnOrders", { count: rq.ordersToReview }, "Orders to review"),
            to: { section: "conversions" as const },
            search: { status: "flagged_hold" },
          },
        ]
      : []),
    ...(rbac.canReadLedger
      ? [
          {
            id: "payout-requests",
            count: rq.payoutRequests,
            label: t("home.attnPayoutRequests", { count: rq.payoutRequests }, "Payout requests to approve"),
            to: { section: "ledger" as const },
            search: { view: "requests" },
          },
          {
            id: "open-payout-runs",
            count: rq.openPayoutRuns,
            label: t("openRuns.title", { count: rq.openPayoutRuns }, "{{count|Payout run waiting for you|Payout runs waiting for you}}"),
            to: { section: "ledger" as const },
            search: { view: "ready" },
          },
          {
            id: "failed-payouts",
            count: rq.failedPayouts,
            label: t("home.attnFailedPayouts", { count: rq.failedPayouts }, "Failed payouts"),
            to: { section: "ledger" as const },
            search: { view: "ready" },
            tone: "err" as const,
          },
        ]
      : []),
    {
      id: "applications",
      count: rq.applications,
      label: t("home.attnApplications", { count: rq.applications }, "Partner applications"),
      to: { section: "partners" },
      search: { status: "pending" },
    },
    {
      id: "posts",
      count: rq.deliverables,
      label: t("home.attnPosts", { count: rq.deliverables }, "Partner posts to approve"),
      to: { section: "partners", partnersView: "campaigns" },
    },
    {
      id: "deals",
      count: rq.deals,
      label: t("home.attnDeals", { count: rq.deals }, "Business deals to approve"),
      to: { section: "partners", partnersView: "vip" },
    },
  ];
  const attentionLoading = reviewQueueQuery.isLoading;
  const attentionOpen = attention.filter((a) => a.count > 0);

  // ---- Developer details (tracking code, widget, readiness) ----
  const pubKeysQuery = useQuery({
    queryKey: ["api-keys", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: Array<{ key_prefix: string; key_type: string; env_mode: string; program_id?: string | null; revoked_at?: number | null }>;
      }>("/v1/api-keys"),
  });
  // Program key first, then a workspace-wide one. Never a placeholder key.
  const activePubKey = useMemo<string | null>(() => {
    const candidates = (pubKeysQuery.data?.data ?? []).filter(
      (k) => k.key_type === "publishable" && !k.revoked_at && k.env_mode === envMode,
    );
    const exactMatch = program?.id ? candidates.find((k) => k.program_id === program.id) : undefined;
    return exactMatch?.key_prefix || candidates.find((k) => !k.program_id)?.key_prefix || null;
  }, [pubKeysQuery.data?.data, envMode, program?.id]);
  const trackingSnippet = buildTrackingSnippet(activePubKey);
  function createPublishableKey() {
    if (!rbac.canManageApiKeys) return;
    void runLocked("overview-create-pk", async () => {
      try {
        await apiFetch<{ fullKey: string }>("/v1/api-keys", {
          method: "POST",
          body: JSON.stringify({
            label: t("console.websiteScriptKeyLabel", undefined, "Website script"),
            keyType: "publishable",
            envMode,
            programId: program?.id,
          }),
        });
        qc.invalidateQueries({ queryKey: ["api-keys"] });
        notify(t("console.publishableKeyCreated", undefined, "Website key created. Your tracking snippet is ready to copy."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.publishableKeyFailed", undefined, "Couldn't create the website key"), "error");
      }
    });
  }
  const referralWidgetSnippet = `<div data-of-referral-widget data-user-email="{{customer_email}}" data-user-name="{{customer_name}}"></div>`;

  const [verifying, setVerifying] = useState(false);
  const [readiness, setReadiness] = useState<Array<{ id: string; ok: boolean | null; text: string }> | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [liveEvents, setLiveEvents] = useState<Array<ActivityEvent & { id: string; timestamp: number }>>([]);

  useEffect(() => {
    setLiveEvents([]);
    setReadiness(null);
    if (typeof window === "undefined") return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const apiCtx = getApiContext();
    const wsParams = new URLSearchParams();
    if (apiCtx.orgId) wsParams.set("orgId", apiCtx.orgId);
    if (program?.id) wsParams.set("programId", program.id);
    let ws: WebSocket | null = null;
    let cancelled = false;
    let failures = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    type RawLiveEvent = { id?: string; type?: string; envMode?: string; programId?: string; summary?: string; timestamp?: number; payload?: ActivityEvent["payload"] };
    const activeEnv = apiCtx.envMode || "live";
    const matchesScope = (e: { programId?: string; envMode?: string }) =>
      (!program?.id || !e.programId || e.programId === program.id) && (!e.envMode || e.envMode === activeEnv);
    const normalizeEvent = (e: RawLiveEvent) => ({
      id: e.id ?? `${Date.now()}_${Math.random()}`,
      type: e.type ?? "event",
      envMode: e.envMode,
      summary: e.summary ?? "",
      payload: e.payload ?? null,
      timestamp: e.timestamp ?? Date.now(),
      programId: e.programId,
    });
    // Something new also changes the figures and the to-dos on this page. A busy moment refreshes them once.
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const arrived = (item: ReturnType<typeof normalizeEvent>) => {
      setLiveEvents((prev) => [item, ...prev.slice(0, 14)]);
      if (item.type === "click.recorded") return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ["analytics-overview"] });
        void qc.invalidateQueries({ queryKey: ["review-queue"] });
        void qc.invalidateQueries({ queryKey: ["program-figures"] });
      }, 3_000);
    };
    const connect = async () => {
      // A token never goes in the address: trade it for a one-minute, single-use ticket first.
      // (A cookie session needs neither.)
      if (apiCtx.bearerToken) {
        const res = await apiFetch<{ ticket: string }>("/v1/live/ticket", { method: "POST" });
        wsParams.set("ticket", res.ticket);
      }
      if (cancelled) return;
      const qs = wsParams.toString();
      ws = new WebSocket(`${proto}//${window.location.host}/ws/live${qs ? `?${qs}` : ""}`);
      ws.onopen = () => {
        failures = 0;
        setWsConnected(true);
      };
      ws.onclose = () => {
        setWsConnected(false);
        retry();
      };
      ws.onmessage = (evt) => {
        try {
          const parsed = JSON.parse(String(evt.data)) as RawLiveEvent & {
            kind?: "snapshot" | "event";
            events?: RawLiveEvent[];
            event?: RawLiveEvent;
          };
          if (parsed.kind === "snapshot" && Array.isArray(parsed.events)) {
            setLiveEvents(parsed.events.map(normalizeEvent).filter((e) => e.summary && matchesScope(e)).slice(0, 15));
          } else if (parsed.kind === "event" && parsed.event?.summary) {
            const item = normalizeEvent(parsed.event);
            if (matchesScope(item)) arrived(item);
          } else if (parsed.summary) {
            const item = normalizeEvent(parsed);
            if (matchesScope(item)) arrived(item);
          }
        } catch {}
      };
    };
    // The feed ends every few minutes so access is checked again: connect once more, waiting longer after
    // each failure, and stop when it keeps failing (signed out, or access removed).
    const retry = () => {
      if (cancelled || failures >= 6) return;
      retryTimer = setTimeout(() => connect().catch(retry), 1_000 * 2 ** failures);
      failures += 1;
    };
    connect().catch(retry);
    return () => {
      cancelled = true;
      clearTimeout(retryTimer);
      clearTimeout(refreshTimer);
      try {
        ws?.close();
      } catch {}
    };
  }, [program?.id, ctx.orgId, ctx.envMode]);

  // Honest readiness check: only claims what it actually checked.
  async function runProgramReadinessCheck() {
    if (!program || verifying) return;
    setVerifying(true);
    setReadiness(null);
    const results: Array<{ id: string; ok: boolean | null; text: string }> = [];
    try {
      if (rbac.canReadLedger) {
        try {
          const audit = await apiFetch<{ balanced: boolean; transactionCount: number }>(`/v1/programs/${program.id}/ledger/audit`);
          results.push({
            id: "ledger",
            ok: audit.balanced,
            text: audit.balanced
              ? t("console.checkLedgerOk", { count: audit.transactionCount }, "Balances add up ({{count}} entries).")
              : t("console.checkLedgerBad", { count: audit.transactionCount }, "Balances don't add up ({{count}} entries). Review the Payouts page before paying anyone."),
          });
        } catch (err) {
          results.push({
            id: "ledger",
            ok: false,
            text: t("console.checkLedgerError", { message: err instanceof Error ? err.message : "" }, "Couldn't check balances: {{message}}"),
          });
        }
      } else {
        results.push({ id: "ledger", ok: null, text: t("console.checkLedgerSkipped", undefined, "Balance check skipped: your role can't view payouts.") });
      }
      try {
        const stats = await fetchOverview("all");
        results.push({
          id: "tracking",
          ok: stats.clicksTotal > 0,
          text:
            stats.clicksTotal > 0
              ? t("console.checkTrackingOk", { count: stats.clicksTotal }, "Tracking works: {{count}} partner link {{count|click|clicks}} received.")
              : t("console.checkTrackingBad", undefined, "No partner link clicks received yet. Install the tracking script and open a partner link to test it."),
        });
      } catch (err) {
        results.push({
          id: "tracking",
          ok: false,
          text: t("console.checkTrackingError", { message: err instanceof Error ? err.message : "" }, "Couldn't check tracking: {{message}}"),
        });
      }
      const conns = await connectorsQuery.refetch();
      results.push({
        id: "billing",
        ok: conns.isError ? null : (conns.data?.data ?? []).length > 0,
        text: conns.isError
          ? t("console.checkBillingError", { message: conns.error instanceof Error ? conns.error.message : "" }, "Couldn't check billing: {{message}}")
          : (conns.data?.data ?? []).length > 0
            ? t("console.checkBillingOk", { providers: (conns.data?.data ?? []).map((c) => c.provider).join(", ") }, "Billing connected: {{providers}}.")
            : t("console.checkBillingBad", undefined, "No billing connection yet, so real orders won't be tracked automatically."),
      });
      setReadiness(results);
      const failed = results.filter((r) => r.ok === false).length;
      notify(
        failed === 0
          ? t("console.readinessPassed", undefined, "All checks passed.")
          : t("console.readinessFailed", { count: failed }, "{{count}} {{count|check|checks}} {{count|needs attention|need attention}}."),
        failed === 0 ? "info" : "error",
      );
    } finally {
      setVerifying(false);
    }
  }

  const currency = program?.currency ?? "USD";
  const kpiLoading = overviewQuery.isLoading || (programsLoading && !program);
  const kpi = (value: string | number | undefined) => (kpiLoading || overviewQuery.isError || value === undefined ? "—" : value);

  return (
    <div className="of-stack">
      {/* 1. Get started */}
      <section className="of-card of-hp-checklist" aria-labelledby="of-home-setup-title" data-testid="setup-checklist">
        <div className="of-hp-checklist-head">
          <h2 id="of-home-setup-title">
            {complete ? (
              <CheckCircle2 size={17} color="var(--brand)" aria-hidden />
            ) : (
              <Sparkles size={17} color="var(--brand)" aria-hidden />
            )}
            {complete
              ? t("home.setupDoneTitle", undefined, "Setup complete")
              : t("home.setupTitle", undefined, "Get started")}
          </h2>
          <div className="of-row" style={{ gap: 10 }}>
            <span className="of-muted" style={{ fontSize: 12.5 }} data-testid="checklist-progress">
              {t("console.setupProgress", { done: doneCount, total: counted.length }, "{{done}} of {{total}} done")}
            </span>
            <div
              className="of-hp-progress"
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={counted.length}
              aria-valuenow={doneCount}
              aria-label={t("console.setupProgressAria", undefined, "Setup progress")}
            >
              <span style={{ width: `${counted.length ? (doneCount / counted.length) * 100 : 0}%` }} />
            </div>
            {complete && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                aria-expanded={showSteps}
                aria-controls={stepsId}
                onClick={() => setShowSteps((v) => !v)}
              >
                {showSteps ? t("home.hideSteps", undefined, "Hide steps") : t("home.showSteps", undefined, "Show steps")}
              </button>
            )}
          </div>
        </div>
        {stepsVisible && (
          <ol className="of-hp-steps" id={stepsId}>
            {steps.map((step, idx) => {
              const blocked = idx > 0 && !program;
              return (
                <li
                  key={step.id}
                  className="of-hp-step"
                  data-setup-step={step.id}
                  data-done={step.done ? "true" : "false"}
                  data-next={step.id === nextStepId ? "true" : "false"}
                  aria-current={step.id === nextStepId ? "step" : undefined}
                >
                  <span className="of-hp-step-icon">
                    {step.done ? (
                      <CheckCircle2 size={18} color="var(--brand)" aria-hidden />
                    ) : (
                      <Circle size={18} color="var(--muted)" aria-hidden />
                    )}
                  </span>
                  <span className="of-hp-step-text">
                    <span className="of-hp-step-title">
                      <span className="of-sr-only">
                        {step.done
                          ? t("home.stepDoneSr", undefined, "Done:")
                          : t("home.stepTodoSr", undefined, "To do:")}{" "}
                      </span>
                      {step.title}
                    </span>
                    <span className="of-hp-step-desc">{step.desc}</span>
                  </span>
                  <span className="of-hp-step-action">
                    {step.done ? null : step.checking ? (
                      <span className="of-muted" style={{ fontSize: 12 }} aria-busy="true">
                        {t("console.checking", undefined, "Checking...")}
                      </span>
                    ) : blocked ? null : (
                      step.action
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {!program ? (
        programsLoading ? (
          <div className="of-card" aria-busy="true">
            <span className="of-muted">{t("common.loading")}</span>
          </div>
        ) : null
      ) : (
        <>
          {/* 2. Needs attention */}
          <section className="of-stack" style={{ gap: 8 }} aria-labelledby="of-home-attention-title">
            <h2 id="of-home-attention-title" style={{ margin: 0, fontSize: 16 }}>
              {t("home.attentionTitle", undefined, "Needs attention")}
            </h2>
            <div className="of-hp-attention" aria-busy={attentionLoading || undefined} data-testid="needs-attention">
              {attentionLoading ? (
                <div className="of-hp-allclear">{t("console.checking", undefined, "Checking...")}</div>
              ) : reviewQueueQuery.isError ? (
                <div className="of-hp-allclear" role="alert">
                  <AlertTriangle size={16} color="var(--err)" aria-hidden />
                  {t("home.attentionError", undefined, "We couldn't check what needs you.")}
                  <button type="button" className="of-btn of-btn-sm" onClick={() => void reviewQueueQuery.refetch()}>
                    {t("console.retry", undefined, "Try again")}
                  </button>
                </div>
              ) : attentionOpen.length === 0 ? (
                <div className="of-hp-allclear">
                  <CheckCircle2 size={16} color="var(--brand)" aria-hidden />
                  {t("home.attentionClear", undefined, "You're all caught up.")}
                </div>
              ) : (
                attentionOpen.map((a) => (
                  <ConsolePathLink
                    key={a.id}
                    to={a.to}
                    search={a.search}
                    hash={a.hash}
                    className="of-hp-attention-item"
                    data-tone={a.tone}
                    data-attention={a.id}
                  >
                    <span className="of-hp-attention-count">{a.alert ? <AlertTriangle size={14} aria-hidden /> : a.count >= 50 ? "50+" : a.count}</span>
                    <span className="of-hp-attention-label">{a.label}</span>
                    <ChevronRight size={15} aria-hidden style={{ marginInlineStart: "auto" }} />
                  </ConsolePathLink>
                ))
              )}
            </div>
          </section>

          {/* 3. KPIs + trend */}
          <div className="of-row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <div className="of-stack" style={{ gap: 2 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>{t("ux.trendTitle")}</h2>
              <span className="of-muted" style={{ fontSize: 12.5 }}>
                {t("ux.trendSubtitle")}
                {ov?.previous && (
                  <>
                    {" "}
                    {t("home.compareNote", { from: formatDate(ov.previous.fromMs), to: formatDate(ov.previous.toMs) }, "Changes compare with {{from}} – {{to}}, the same length of time just before.")}
                  </>
                )}
              </span>
            </div>
            <DateRangePickerPill
              value={dateRangePreset}
              onChange={setDateRangePreset}
              labels={{
                "7d": t("ux.range7d"),
                "30d": t("ux.range30d"),
                "90d": t("ux.range90d"),
                mtd: t("ux.rangeMtd"),
                ytd: t("ux.rangeYtd"),
                all: t("ux.rangeAll"),
              }}
            />
          </div>

          {overviewQuery.isError && (
            <div
              role="alert"
              className="of-card of-row"
              style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap", borderColor: "var(--err-border)", background: "var(--err-bg)" }}
            >
              <span style={{ fontSize: 13 }}>
                {t("console.statsLoadError", undefined, "We couldn't load your numbers. The figures below aren't up to date.")}
              </span>
              <button type="button" className="of-btn of-btn-sm" onClick={() => void overviewQuery.refetch()}>
                {t("console.tryAgain", undefined, "Try again")}
              </button>
            </div>
          )}

          <div className="of-grid-4" aria-busy={kpiLoading || undefined}>
            <div className="of-card">
              <div className="of-kpi-label">
                <TrendingUp size={14} aria-hidden /> {t("console.kpiNetRevenue")}
              </div>
              <div className="of-kpi-val">{kpi(ov ? formatMoney(ov.netRevenueMinor ?? 0, currency) : undefined)}</div>
              <div className="of-kpi-sub">
                {t("console.kpiGrossPrefix")}: {kpi(ov ? formatMoney(ov.grossRevenueMinor ?? 0, currency) : undefined)}
              </div>
              <PeriodChange now={ov?.netRevenueMinor} before={ov?.previous?.netRevenueMinor} show={(n) => formatMoney(n, currency)} t={t} locale={intlLocale} goodWhenUp />
            </div>
            <div className="of-card">
              <div className="of-kpi-label">
                <Activity size={14} aria-hidden /> {t("console.kpiOrdersClicks")}
              </div>
              <div className="of-kpi-val">{kpi(ov ? (ov.conversionsTotal ?? 0).toLocaleString(intlLocale) : undefined)}</div>
              <div className="of-kpi-sub">
                {t("console.kpiClicksTrackedPlain", { clicks: kpi(ov ? (ov.clicksTotal ?? 0).toLocaleString(intlLocale) : undefined) }, "{{clicks}} clicks tracked")}
              </div>
              <PeriodChange now={ov?.conversionsTotal} before={ov?.previous?.conversionsTotal} show={(n) => n.toLocaleString(intlLocale)} t={t} locale={intlLocale} goodWhenUp />
            </div>
            <div className="of-card">
              <div className="of-kpi-label">
                <Users size={14} aria-hidden /> {t("console.kpiActivePartners")}
              </div>
              <div className="of-kpi-val">{kpi(ov ? (ov.activeAffiliates ?? 0).toLocaleString(intlLocale) : undefined)}</div>
              <div className="of-kpi-sub">{t("console.kpiPartnersSub")}</div>
            </div>
            <div className="of-card">
              <div className="of-kpi-label">
                <Wallet size={14} aria-hidden /> {t("home.kpiCommissions", undefined, "Commissions earned")}
              </div>
              <div className="of-kpi-val">
                {rbac.canReadLedger ? kpi(ov ? formatMoney(ov.totalCommissionsMinor ?? 0, currency) : undefined) : "—"}
              </div>
              <div className="of-kpi-sub">{t("home.kpiCommissionsSub", undefined, "Paid and unpaid, for this period")}</div>
              {rbac.canReadLedger && (
                <PeriodChange now={ov?.totalCommissionsMinor} before={ov?.previous?.totalCommissionsMinor} show={(n) => formatMoney(n, currency)} t={t} locale={intlLocale} />
              )}
            </div>
          </div>

          <div className="of-card of-stack" data-testid="overview-trend-card">
            {overviewQuery.isLoading ? (
              <span className="of-muted" aria-busy="true">
                {t("common.loading")}
              </span>
            ) : (
              <TrendAreaChart
                series={ov?.series ?? []}
                metric={chartMetric}
                onMetricChange={setChartMetric}
                currency={currency}
                locale={locale}
                metricLabels={{
                  revenueMinor: t("ux.metricRevenue"),
                  commissionsMinor: t("ux.metricCommissions"),
                  conversions: t("ux.metricConversions"),
                  clicks: t("ux.metricClicks"),
                }}
                emptyLabel={
                  overviewQuery.isError ? t("console.statsLoadErrorShort", undefined, "Couldn't load this chart.") : t("ux.chartEmpty")
                }
              />
            )}
          </div>

          {/* Recent activity */}
          <section className="of-card of-stack" aria-labelledby="of-home-activity-title">
            <div className="of-card-header">
              <h2 className="of-card-title" id="of-home-activity-title" style={{ fontSize: 15 }}>
                <Activity size={16} color={wsConnected ? "#5b6f00" : "var(--muted)"} aria-hidden />{" "}
                {t("home.activityTitle", undefined, "Recent activity")}
              </h2>
              <span className={`of-badge ${wsConnected ? "of-badge-ok" : ""}`}>
                {wsConnected ? `● ${t("console.connected")}` : `○ ${t("console.standby")}`}
              </span>
            </div>
            {liveEvents.length === 0 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
                {t("console.liveFeedEmpty")}
              </p>
            ) : (
              <ul className="of-stack" style={{ gap: 6, maxHeight: 240, overflowY: "auto", margin: 0, padding: 0, listStyle: "none" }}>
                {liveEvents.map((ev) => {
                  const line = describeActivity(ev, t, formatMoney);
                  return (
                    <li key={ev.id} className="of-row" style={{ justifyContent: "space-between", alignItems: "baseline", gap: 12, flexWrap: "nowrap", fontSize: 13 }}>
                      {line.to ? (
                        <ConsolePathLink to={{ section: line.to.section }} search={line.to.search}>
                          {line.text}
                        </ConsolePathLink>
                      ) : (
                        <span>{line.text}</span>
                      )}
                      <span className="of-muted" style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
                        {activityTime(ev.timestamp, intlLocale)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Developer details: tracking code, referral widget, readiness check */}
          <details className="of-card of-hp-disclosure" id="developer-details" data-testid="developer-details">
            <summary>{t("home.devDetailsTitle", undefined, "Developer details")}</summary>
            <div className="of-stack" style={{ gap: 14 }}>
              <div className="of-stack" style={{ gap: 6 }} id="tracking-snippet">
                <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{t("console.trackingScriptTitle")}</span>
                  {trackingSnippet ? (
                    <button
                      type="button"
                      className="of-btn of-btn-sm"
                      onClick={() => void copyText(trackingSnippet, t("console.copiedSnippet", undefined, "Tracking script copied"))}
                    >
                      <Copy size={12} aria-hidden="true" /> {t("console.copySnippet")}
                    </button>
                  ) : rbac.canManageApiKeys ? (
                    <button
                      type="button"
                      className="of-btn of-btn-primary of-btn-sm"
                      disabled={!program || isLocked("overview-create-pk") || pubKeysQuery.isLoading}
                      onClick={createPublishableKey}
                    >
                      <KeyRound size={12} aria-hidden="true" /> {t("console.createPublishableKey", undefined, "Create website key")}
                    </button>
                  ) : null}
                </div>
                <span className="of-muted" style={{ fontSize: 12 }}>
                  {t(
                    "console.trackingScriptHelp",
                    undefined,
                    "Add this line to every page of your website, just before </body>. It records partner link clicks and promo codes.",
                  )}
                </span>
                {pubKeysQuery.isLoading ? (
                  <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>{t("common.loading")}</p>
                ) : pubKeysQuery.isError ? (
                  <QueryStatusLine q={pubKeysQuery} />
                ) : trackingSnippet ? (
                  <pre className="of-code" style={{ margin: 0, fontSize: 11.5 }}>{trackingSnippet}</pre>
                ) : (
                  <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                    {rbac.canManageApiKeys
                      ? t(
                          "console.noPublishableKey",
                          { mode: envMode === "test" ? t("common.sandbox") : t("common.live") },
                          "You need a website key for {{mode}} mode before the script can work. Create one and the snippet appears here.",
                        )
                      : t("console.noPublishableKeyAskAdmin", undefined, "There's no website key yet. Ask a developer or admin to create one under Developers.")}
                  </p>
                )}
              </div>
              <div className="of-stack" style={{ gap: 6, paddingTop: 10, borderTop: "1px dashed var(--border)" }}>
                <div className="of-row" style={{ justifyContent: "space-between", fontSize: 12, gap: 8, flexWrap: "wrap" }}>
                  <span className="of-muted">
                    {t(
                      "home.widgetHelp",
                      undefined,
                      "Optional referral box for inside your app. Replace the two placeholders with your signed-in customer's email and name.",
                    )}
                  </span>
                  <button
                    type="button"
                    className="of-btn of-btn-sm"
                    onClick={() => void copyText(referralWidgetSnippet, t("console.copiedWidget", undefined, "Referral box code copied"))}
                  >
                    <Copy size={11} aria-hidden /> {t("console.copyWidget", undefined, "Copy widget code")}
                  </button>
                </div>
                <code className="of-mono" style={{ fontSize: 11, wordBreak: "break-all", color: "var(--muted)" }}>
                  {referralWidgetSnippet}
                </code>
              </div>
              <div className="of-stack" style={{ gap: 8, paddingTop: 10, borderTop: "1px dashed var(--border)" }}>
                <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>{t("console.readinessTitle")}</span>
                  <button
                    type="button"
                    className="of-btn of-btn-sm"
                    onClick={() => void runProgramReadinessCheck()}
                    disabled={!program || verifying}
                  >
                    <CheckCircle2 size={13} aria-hidden /> {verifying ? t("console.checking") : t("console.runHealthCheck")}
                  </button>
                </div>
                {readiness && (
                  <ul className="of-stack" style={{ gap: 6, margin: 0, padding: 0, listStyle: "none" }} aria-live="polite">
                    {readiness.map((r) => (
                      <li key={r.id} className="of-row" style={{ gap: 8, alignItems: "flex-start", fontSize: 12.5 }}>
                        <span className={`of-badge ${r.ok === true ? "of-badge-ok" : r.ok === false ? "of-badge-err" : ""}`}>
                          {r.ok === true
                            ? `✓ ${t("console.checkPassed", undefined, "Passed:")}`
                            : r.ok === false
                              ? `✗ ${t("console.checkFailed", undefined, "Needs attention:")}`
                              : `– ${t("console.checkSkipped", undefined, "Skipped:")}`}
                        </span>
                        <span>{r.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </details>
        </>
      )}
    </div>
  );
}

// ============================================================================
// Programs
// ============================================================================

type CreatedProgramResponse = { data: ProgramItem; defaultRuleId?: string };

/**
 * Create a program with three answers: name, website and reward. Everything else gets a default
 * (shown as an editable summary afterwards). Exported so other pages can embed it.
 */
export function CreateProgramForm({
  canWrite,
  onCreated,
  onCancel,
  notify,
}: {
  canWrite: boolean;
  onCreated: (program: ProgramItem) => void;
  onCancel?: () => void;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const { t } = useI18n();
  const uid = useId();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [rewardType, setRewardType] = useState<"percent" | "flat">("percent");
  const [rateBps, setRateBps] = useState(2500);
  const [flatMinor, setFlatMinor] = useState(2000);
  const [issueCoupons, setIssueCoupons] = useState(false);
  const [buyerPercent, setBuyerPercent] = useState(0);
  const [currency, setCurrency] = useState(guessCurrency);
  const [showCurrency, setShowCurrency] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [creating, setCreating] = useState(false);
  // Optional template: pre-fills the reward and every setting below it (all editable).
  const templatesQuery = useProgramTemplates(currency);
  const templateCopy = useTemplateCopy();
  const [template, setTemplate] = useState<ProgramTemplateItem | null>(null);
  const [templateSettings, setTemplateSettings] = useState<TemplateSettings | null>(null);
  const selectTemplate = (next: ProgramTemplateItem | null) => {
    setTemplate(next);
    if (!next) {
      setTemplateSettings(null);
      return;
    }
    setTemplateSettings(settingsFromTemplate(next, templateCopy(next)));
    if (next.defaults.defaultCalcType === "flat") {
      setRewardType("flat");
      setFlatMinor(next.defaults.defaultFlatAmountMinor);
    } else {
      setRewardType("percent");
      setRateBps(next.defaults.defaultRateBps);
    }
  };
  const nameId = `${uid}-name`;
  const urlId = `${uid}-url`;
  const rewardId = `${uid}-reward`;
  const currencyId = `${uid}-currency`;

  const normalizedUrl = normalizeHttpUrl(url);
  const nameError = !name.trim() ? t("programsPage.nameRequired", undefined, "Enter a program name.") : null;
  const urlError = !url.trim()
    ? t("programsPage.urlRequired", undefined, "Enter your website address.")
    : !/^https?:\/\/[^\s/$.?#][^\s]*\.[^\s]+$/i.test(normalizedUrl)
      ? t("programsPage.urlInvalid", undefined, "Enter a full website address, like https://yourbrand.com")
      : null;
  const rewardError =
    rewardType === "percent" && rateBps <= 0
      ? t("programsPage.rewardRequired", undefined, "Enter a reward above 0.")
      : rewardType === "flat" && flatMinor <= 0
        ? t("programsPage.rewardRequired", undefined, "Enter a reward above 0.")
        : null;
  const showErr = (err: string | null) => (submitted ? err : null);

  useEffect(() => {
    document.getElementById(nameId)?.focus();
  }, [nameId]);

  async function createWithSlug(slug: string): Promise<CreatedProgramResponse> {
    if (template && templateSettings) {
      return apiFetch<CreatedProgramResponse>("/v1/programs", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          slug,
          currency,
          primaryLandingUrl: normalizedUrl,
          ...templateRequestFields(template, templateSettings),
          defaultCalcType: rewardType === "flat" ? "flat" : "percentage",
          defaultRateBps: rewardType === "percent" ? rateBps : 0,
          defaultFlatAmountMinor: rewardType === "flat" ? flatMinor : 0,
        }),
      });
    }
    return apiFetch<CreatedProgramResponse>("/v1/programs", {
      method: "POST",
      body: JSON.stringify({
        name: name.trim(),
        slug,
        currency,
        primaryLandingUrl: normalizedUrl,
        cookieWindowDays: 30,
        holdWindowDays: 30,
        autoApproveAffiliates: true,
        // All in one request: a program never exists with another reward than the one chosen here.
        defaultCalcType: rewardType === "flat" ? "flat" : "percentage",
        defaultFlatAmountMinor: rewardType === "flat" ? flatMinor : 0,
        defaultRateBps: rewardType === "percent" ? rateBps : 0,
        autoIssueCouponOnApprove: issueCoupons,
        buyerDiscountPercent: buyerPercent,
      }),
    });
  }

  return (
    <form
      className="of-stack"
      style={{ gap: 12 }}
      noValidate
      aria-labelledby={`${uid}-title`}
      onSubmit={async (e) => {
        e.preventDefault();
        setSubmitted(true);
        if (!canWrite || creating) return;
        const firstInvalid = nameError ? nameId : urlError ? urlId : rewardError ? rewardId : null;
        if (firstInvalid) {
          document.getElementById(firstInvalid)?.focus();
          return;
        }
        setCreating(true);
        try {
          const base = slugifyHandle(name) || "program";
          let res: CreatedProgramResponse;
          try {
            res = await createWithSlug(base);
          } catch (err) {
            // The link name is chosen for you, so a clash just gets a short suffix.
            if ((err as { status?: number }).status !== 409) throw err;
            res = await createWithSlug(`${base.slice(0, 42)}-${Math.random().toString(36).slice(2, 6)}`);
          }
          notify(t("console.programCreated", { name: res.data.name, currency: res.data.currency }, "Created \"{{name}}\" ({{currency}})."));
          onCreated(res.data);
        } catch (err) {
          notify(err instanceof Error ? err.message : t("console.programCreateFailed", undefined, "Couldn't create the program"), "error");
        } finally {
          setCreating(false);
        }
      }}
    >
      <h2 id={`${uid}-title`} style={{ margin: 0, fontSize: 18 }}>
        {t("programsPage.createTitle", undefined, "Create a program")}
      </h2>
      <div className="of-field">
        <label className="of-label" htmlFor={nameId}>
          {t("console.programNameLabel", undefined, "Program name")}
        </label>
        <input
          id={nameId}
          className="of-input"
          name="progName"
          autoComplete="off"
          placeholder={t("programsPage.namePlaceholder", undefined, "e.g. Your brand partners")}
          value={name}
          maxLength={120}
          disabled={!canWrite}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={showErr(nameError) ? true : undefined}
          aria-describedby={showErr(nameError) ? `${nameId}-err` : undefined}
          required
        />
        {showErr(nameError) && (
          <span id={`${nameId}-err`} className="of-hp-field-error">
            {nameError}
          </span>
        )}
      </div>
      <div className="of-field">
        <label className="of-label" htmlFor={urlId}>
          {t("programsPage.websiteLabel", undefined, "Website")}
        </label>
        <input
          id={urlId}
          className="of-input"
          name="progLandingUrl"
          type="text"
          inputMode="url"
          autoComplete="url"
          placeholder="https://yourbrand.com"
          value={url}
          disabled={!canWrite}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => setUrl((v) => (v.trim() ? normalizeHttpUrl(v) : v))}
          aria-invalid={showErr(urlError) ? true : undefined}
          aria-describedby={`${urlId}-help${showErr(urlError) ? ` ${urlId}-err` : ""}`}
          required
        />
        <span id={`${urlId}-help`} className="of-hp-field-help">
          {t("programsPage.websiteHelp", undefined, "Partner links send visitors here.")}
        </span>
        {showErr(urlError) && (
          <span id={`${urlId}-err`} className="of-hp-field-error">
            {urlError}
          </span>
        )}
      </div>
      {/* After what every program needs: a template only fills in the reward and rules below. */}
      <ProgramTemplatePicker
        templates={templatesQuery.data?.data ?? []}
        selectedId={template?.id ?? null}
        onSelect={selectTemplate}
        disabled={!canWrite}
      />
      <fieldset className="of-field" style={{ border: "none", margin: 0, padding: 0 }}>
        <legend className="of-label">{t("programsPage.rewardLabel", undefined, "Partners earn")}</legend>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <div className="of-hp-segmented" role="radiogroup" aria-label={t("programsPage.rewardTypeAria", undefined, "Reward type")}>
            <label>
              <input
                type="radio"
                name={`${uid}-reward-type`}
                checked={rewardType === "percent"}
                onChange={() => setRewardType("percent")}
                disabled={!canWrite}
              />
              {t("programsPage.rewardPercent", undefined, "% of each sale")}
            </label>
            <label>
              <input
                type="radio"
                name={`${uid}-reward-type`}
                checked={rewardType === "flat"}
                onChange={() => setRewardType("flat")}
                disabled={!canWrite}
              />
              {t("programsPage.rewardFlat", undefined, "Fixed amount per sale")}
            </label>
          </div>
          <div className="of-hp-suffix" style={{ width: 160 }}>
            {rewardType === "percent" ? (
              <PercentBpsInput
                id={rewardId}
                valueBps={rateBps}
                onChangeBps={setRateBps}
                disabled={!canWrite}
                aria-label={t("programsPage.rewardPercentAria", undefined, "Commission percentage")}
                aria-invalid={showErr(rewardError) ? true : undefined}
                aria-describedby={showErr(rewardError) ? `${rewardId}-err` : undefined}
              />
            ) : (
              <CurrencyAmountInput
                id={rewardId}
                valueMinor={flatMinor}
                currency={currency}
                onChangeMinor={setFlatMinor}
                minMinor={0}
                disabled={!canWrite}
                aria-label={t("programsPage.rewardFlatAria", { currency }, "Fixed amount in {{currency}}")}
                aria-invalid={showErr(rewardError) ? true : undefined}
                aria-describedby={showErr(rewardError) ? `${rewardId}-err` : undefined}
              />
            )}
            <span aria-hidden="true">{rewardType === "percent" ? "%" : currency}</span>
          </div>
        </div>
        {showErr(rewardError) && (
          <span id={`${rewardId}-err`} className="of-hp-field-error">
            {rewardError}
          </span>
        )}
        <span className="of-hp-field-help">
          {showCurrency ? null : (
            <>
              {t("programsPage.currencyNote", { currency }, "Paid in {{currency}}.")}{" "}
              <button
                type="button"
                className="of-hp-linkbtn"
                aria-controls={currencyId}
                aria-expanded={showCurrency}
                onClick={() => {
                  setShowCurrency(true);
                  setTimeout(() => document.getElementById(currencyId)?.focus(), 0);
                }}
              >
                {t("programsPage.changeCurrency", undefined, "Change currency")}
              </button>
            </>
          )}
        </span>
        {showCurrency && (
          <div className="of-field" style={{ maxWidth: 320 }}>
            <label className="of-label" htmlFor={currencyId}>
              {t("console.currencyLabel", undefined, "Currency")}
            </label>
            <CurrencyPicker
              id={currencyId}
              value={currency}
              disabled={!canWrite}
              onChange={setCurrency}
              describedBy={`${currencyId}-help`}
            />
            <span id={`${currencyId}-help`} className="of-hp-field-help">
              {t("programsPage.currencyPermanent", undefined, "You can't change the currency after the program is created.")}
            </span>
          </div>
        )}
      </fieldset>
      {template && templateSettings ? (
        <TemplateSettingsFields settings={templateSettings} programName={name} onChange={setTemplateSettings} disabled={!canWrite} />
      ) : (
        <>
          <div className="of-field">
            <label className="of-label" htmlFor={`${uid}-buyer`}>
              {t("gapWins.tplBuyerDiscount", undefined, "Discount for referred customers (%, 0 = none)")}
            </label>
            <input
              id={`${uid}-buyer`}
              className="of-input"
              style={{ width: 160 }}
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              value={buyerPercent}
              disabled={!canWrite}
              onChange={(e) => setBuyerPercent(Math.min(100, Math.max(0, Math.round(Number(e.target.value) || 0))))}
            />
          </div>
          <label className="of-row" style={{ gap: 6, fontSize: 12.5 }}>
            <input type="checkbox" checked={issueCoupons} disabled={!canWrite} onChange={(e) => setIssueCoupons(e.target.checked)} />
            <span>{t("gapWins.tplCoupons", undefined, "Give each approved partner their own promo code")}</span>
          </label>
          <p className="of-muted" style={{ fontSize: 12, margin: 0 }}>
            {t(
              "programsPage.defaultsNote",
              undefined,
              "We'll use common defaults for the rest (30-day click window, 30-day refund wait, automatic approval). You can change them after.",
            )}
          </p>
        </>
      )}
      <div className="of-row" style={{ gap: 8 }}>
        <button type="submit" id="create-prog-btn" className="of-btn of-btn-primary" disabled={!canWrite || creating}>
          <Plus size={14} aria-hidden /> {creating ? t("programsPage.creating", undefined, "Creating…") : t("console.createProgram")}
        </button>
        {onCancel && (
          <button type="button" className="of-btn" onClick={onCancel}>
            {t("common.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}

/** A card that shows a one-line summary until it's opened. */
function CollapsibleCard({
  id,
  title,
  summary,
  open,
  onToggle,
  action,
  children,
  testId,
}: {
  id: string;
  title: string;
  summary: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  action?: React.ReactNode;
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="of-card of-hp-ccard" aria-labelledby={`${id}-title`} data-testid={testId}>
      <div className="of-hp-ccard-head">
        <div className="of-hp-ccard-titles">
          <h3 id={`${id}-title`}>
            <button
              type="button"
              className="of-hp-ccard-toggle"
              aria-expanded={open}
              aria-controls={`${id}-body`}
              aria-describedby={`${id}-summary`}
              onClick={onToggle}
            >
              <ChevronRight size={16} className="of-hp-ccard-chevron" aria-hidden />
              {title}
            </button>
          </h3>
          <span id={`${id}-summary`} className="of-hp-ccard-summary">
            {summary}
          </span>
        </div>
        {action}
      </div>
      <div id={`${id}-body`} hidden={!open} className="of-stack" style={{ gap: 10 }}>
        {open ? children : null}
      </div>
    </section>
  );
}

type ProgramForm = {
  name: string;
  landingUrl: string;
  iosUrl: string;
  androidUrl: string;
} & AppOfferValues & {
  attribution: "last_touch" | "first_touch";
  basis: "net_proceeds" | "net_excl_tax" | "gross";
  priority: "coupon_wins" | "click_wins" | "split_50_50";
  cookieDays: string;
  holdDays: string;
  minPayoutMinor: number;
  autoApprove: boolean;
  oneTimePurchases: "as_payment" | "first_purchase_only" | "exclude";
  firstPurchaseDays: string;
  refundPolicy: "always" | "until_paid" | "within_days";
  refundDays: string;
  review: "auto" | "first_sale" | "all";
  mlmEnabled: boolean;
  mlmMode: "revenue_bps" | "commission_share_bps";
  mlmBps: number;
  churnDays: string;
  terms: string;
  status: "draft" | "active" | "paused" | "archived";
};

export function programToForm(p: ProgramItem): ProgramForm {
  return {
    name: p.name ?? "",
    landingUrl: p.primary_landing_url ?? "",
    iosUrl: p.ios_app_store_url ?? "",
    androidUrl: p.android_play_store_url ?? "",
    offeringKey: p.mobile_offering_key ?? "",
    appleOffer: p.apple_offer_identifier ?? "",
    googleOffer: p.google_play_offer_id ?? "",
    attribution: p.attribution_model === "first_touch" ? "first_touch" : "last_touch",
    basis: p.commission_basis === "gross" ? "gross" : p.commission_basis === "net_excl_tax" ? "net_excl_tax" : "net_proceeds",
    priority:
      p.coupon_vs_click_priority === "click_wins"
        ? "click_wins"
        : p.coupon_vs_click_priority === "split_50_50"
          ? "split_50_50"
          : "coupon_wins",
    cookieDays: String(p.cookie_window_days ?? 30),
    holdDays: String(p.hold_window_days ?? 30),
    minPayoutMinor: p.min_payout_minor ?? 5000,
    autoApprove: p.auto_approve_affiliates !== 0,
    oneTimePurchases:
      p.one_time_purchase_policy === "exclude"
        ? "exclude"
        : p.one_time_purchase_policy === "first_purchase_only"
          ? "first_purchase_only"
          : "as_payment",
    firstPurchaseDays: p.first_purchase_window_days != null ? String(p.first_purchase_window_days) : "",
    refundPolicy:
      p.refund_clawback_policy === "until_paid"
        ? "until_paid"
        : p.refund_clawback_policy === "within_days"
          ? "within_days"
          : "always",
    refundDays: p.refund_clawback_days != null ? String(p.refund_clawback_days) : "",
    review: p.commission_review === "all" ? "all" : p.commission_review === "first_sale" ? "first_sale" : "auto",
    mlmEnabled: p.mlm_enabled === 1,
    mlmMode: p.mlm_tier2_mode === "commission_share_bps" ? "commission_share_bps" : "revenue_bps",
    mlmBps: p.mlm_tier2_rate_bps ?? 500,
    churnDays: p.allow_reattribution_after_churn_days != null ? String(p.allow_reattribution_after_churn_days) : "",
    terms: p.terms_markdown ?? "",
    // A draft stays a draft until someone chooses "Active": saving another setting must not open the program.
    status: p.status === "draft" || p.status === "paused" || p.status === "archived" ? p.status : "active",
  };
}

type SectionKey = "basics" | "rules" | "terms" | "app" | "advanced";
const SECTION_FIELDS: Record<SectionKey, Array<keyof ProgramForm>> = {
  basics: ["name", "landingUrl"],
  rules: [
    "cookieDays",
    "holdDays",
    "minPayoutMinor",
    "autoApprove",
    "oneTimePurchases",
    "firstPurchaseDays",
    "refundPolicy",
    "refundDays",
    "review",
  ],
  terms: ["terms"],
  app: ["iosUrl", "androidUrl", "offeringKey", "appleOffer", "googleOffer"],
  advanced: ["status", "attribution", "basis", "priority", "mlmEnabled", "mlmMode", "mlmBps", "churnDays"],
};

/** The program PATCH body for the given sections (the API merges partial updates). */
export function programPatchFor(form: ProgramForm, sections: SectionKey[]): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (sections.includes("basics")) {
    body.name = form.name.trim();
    body.primaryLandingUrl = form.landingUrl.trim() ? normalizeHttpUrl(form.landingUrl) : undefined;
  }
  if (sections.includes("rules")) {
    body.cookieWindowDays = Number(form.cookieDays);
    body.holdWindowDays = Number(form.holdDays);
    body.minPayoutMinor = form.minPayoutMinor;
    body.autoApproveAffiliates = form.autoApprove;
    body.oneTimePurchasePolicy = form.oneTimePurchases;
    body.firstPurchaseWindowDays = form.firstPurchaseDays.trim() !== "" ? Number(form.firstPurchaseDays) : null;
    body.refundClawbackPolicy = form.refundPolicy;
    body.commissionReview = form.review;
    body.refundClawbackDays =
      form.refundPolicy === "within_days" && form.refundDays.trim() !== "" ? Number(form.refundDays) : null;
  }
  if (sections.includes("terms")) body.termsMarkdown = form.terms;
  if (sections.includes("app")) {
    body.iosAppStoreUrl = form.iosUrl.trim() ? normalizeHttpUrl(form.iosUrl) : null;
    body.androidPlayStoreUrl = form.androidUrl.trim() ? normalizeHttpUrl(form.androidUrl) : null;
    body.mobileOfferingKey = form.offeringKey.trim() || null;
    body.appleOfferIdentifier = form.appleOffer.trim() || null;
    body.googlePlayOfferId = form.googleOffer.trim() || null;
  }
  if (sections.includes("advanced")) {
    body.status = form.status;
    body.attributionModel = form.attribution;
    body.commissionBasis = form.basis;
    body.couponVsClickPriority = form.priority;
    body.mlmEnabled = form.mlmEnabled;
    body.mlmTier2Mode = form.mlmMode;
    body.mlmTier2RateBps = form.mlmEnabled ? form.mlmBps : 0;
    body.allowReattributionAfterChurnDays = form.churnDays.trim() !== "" ? Number(form.churnDays) : null;
  }
  return body;
}

type CommissionRule = {
  id: string;
  scope_type: string;
  scope_target_id: string | null;
  calc_type?: string;
  initial_rate_bps: number;
  renewal_rate_bps?: number | null;
  flat_amount_minor?: number;
  recurrence_mode: string;
  max_recurring_payments?: number | null;
  max_recurring_days?: number | null;
  country_codes_json?: string | null;
  later_rate_bps?: number | null;
  later_rate_after_days?: number | null;
  min_customer_revenue_minor?: number | null;
  max_commission_per_partner_minor?: number | null;
  active?: number;
};

type RewardForm = {
  calcType: "percentage" | "flat" | "hybrid";
  rateBps: number;
  flatMinor: number;
  recurrence: "recurring_lifetime" | "recurring_capped" | "one_time";
  capMonths: string;
  /** What the limit counts: calendar time since the first payment, or a number of payments. */
  capUnit: "months" | "payments";
  /** The limit as saved, kept while the number of months is unchanged. */
  savedCap: Pick<CommissionRule, "max_recurring_days" | "max_recurring_payments"> | null;
  limits: CommissionLimits;
};

const rewardCap = (r: RewardForm) => commissionCapBody({ recurrence: r.recurrence, capUnit: r.capUnit, capCount: Number(r.capMonths) }, r.savedCap);

const rewardLimitContext = (r: RewardForm): CommissionLimitContext => ({
  calcType: r.calcType,
  recurrence: r.recurrence,
  capMonths: r.recurrence === "recurring_capped" && r.capUnit === "months" ? Number(r.capMonths) || null : null,
  capDays: rewardCap(r).maxRecurringDays,
});

const parseCountries = (json: string | null | undefined): string[] => {
  try {
    const v = JSON.parse(json || "[]") as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

function ruleToReward(r: CommissionRule | undefined): RewardForm {
  return {
    calcType: r?.calc_type === "flat" ? "flat" : r?.calc_type === "hybrid" ? "hybrid" : "percentage",
    rateBps: r?.initial_rate_bps ?? 2000,
    flatMinor: r?.flat_amount_minor ?? 0,
    recurrence:
      r?.recurrence_mode === "one_time" ? "one_time" : r?.recurrence_mode === "recurring_capped" ? "recurring_capped" : "recurring_lifetime",
    // A day limit is shown in months; a saved payment count stays a payment count (as stored).
    capMonths: String(
      r?.max_recurring_days ? capDaysToMonths(r.max_recurring_days) : (r?.max_recurring_payments ?? 12),
    ),
    capUnit: r?.max_recurring_days || !r?.max_recurring_payments ? "months" : "payments",
    savedCap: r ?? null,
    limits: commissionLimitsOf(r),
  };
}

export function ProgramsTab({
  programs,
  selectedProgram,
  userRole = "owner",
  onSelectProgram,
  programsLoading = false,
  programsError = false,
  onRetryPrograms,
  notify,
}: {
  programs: ProgramItem[];
  selectedProgram: ProgramItem | null;
  userRole?: string;
  onSelectProgram: (id: string) => void;
  programsLoading?: boolean;
  programsError?: boolean;
  onRetryPrograms?: () => void;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const qc = useQueryClient();
  const { t } = useI18n();
  const { basisLabel, priorityLabel, scopeLabel } = makeProgramLabels(t);
  const copyText = useCopyText(notify);
  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;
  const rbac = useWorkspaceRbac(userRole);
  const canWritePrograms = rbac.canWritePrograms;
  const { isLocked, runLocked } = useActionLock();
  const location = useLocation();
  const navigate = useNavigate();
  const hash = String(location.hash ?? "").replace(/^#/, "");

  const [showCreate, setShowCreate] = useState(false);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  const programHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const createOpen =
    canWritePrograms && !programsLoading && !programsError && (programs.length === 0 || showCreate || hash === "create");
  const closeCreate = () => {
    setShowCreate(false);
    if (hash === "create") void navigate({ to: ".", search: true, hash: "", replace: true } as never);
  };


  const signupUrl = selectedProgram ? buildSignupLink(selectedProgram.id) : "";
  // Before the program opens, its sign-up page is shown only through a preview link.
  const previewSignup =
    selectedProgram && selectedProgram.status !== "active" && selectedProgram.status !== "archived" && canWritePrograms
      ? () =>
          void openSignupPreview(apiFetch, selectedProgram.id, signupUrl).catch(() =>
            notify(t("programsPage.previewSignupFailed", undefined, "The preview couldn't be opened. Try again."), "error"),
          )
      : undefined;

  // ---- Settings form ----
  const [form, setForm] = useState<ProgramForm | null>(selectedProgram ? programToForm(selectedProgram) : null);
  const baseline = useMemo(() => (selectedProgram ? programToForm(selectedProgram) : null), [selectedProgram]);
  useEffect(() => {
    setForm(selectedProgram ? programToForm(selectedProgram) : null);
  }, [selectedProgram?.id]);
  const setField = <K extends keyof ProgramForm>(key: K, value: ProgramForm[K]) =>
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));

  // After creating, move focus to the new program's summary (once it has rendered).
  const focusedCreatedRef = useRef<string | null>(null);
  const programReady = Boolean(form) && !createOpen;
  useEffect(() => {
    if (justCreatedId && selectedProgram?.id === justCreatedId && programReady && focusedCreatedRef.current !== justCreatedId) {
      focusedCreatedRef.current = justCreatedId;
      programHeadingRef.current?.focus();
    }
  }, [justCreatedId, selectedProgram?.id, programReady]);

  const rulesQuery = useQuery({
    queryKey: ["comm-rules", envScope, selectedProgram?.id],
    enabled: Boolean(selectedProgram?.id) && rbac.canReadPrograms,
    queryFn: () => apiFetch<{ data: CommissionRule[] }>(`/v1/programs/${selectedProgram!.id}/commission-rules`),
  });
  const defaultRule = (rulesQuery.data?.data ?? []).find((r) => r.scope_type === "program_default" && !r.country_codes_json);
  const specialRules = (rulesQuery.data?.data ?? []).filter((r) => r.scope_type !== "program_default" || r.country_codes_json);
  const rewardBaseline = useMemo(() => ruleToReward(defaultRule), [defaultRule]);
  const [reward, setReward] = useState<RewardForm>(rewardBaseline);
  useEffect(() => {
    setReward(rewardBaseline);
  }, [rewardBaseline]);

  const wholeNumberError = (raw: string, min: number, max: number | null, allowBlank = false): string | null => {
    const v = raw.trim();
    if (v === "") return allowBlank ? null : t("console.progNumberRequired", undefined, "Enter a number.");
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || (max !== null && n > max)) {
      return max === null
        ? t("console.progNumberMin", { min }, "Enter a whole number of {{min}} or more.")
        : t("console.progNumberRange", { min, max }, "Enter a whole number from {{min}} to {{max}}.");
    }
    return null;
  };
  const errors: Partial<Record<keyof ProgramForm | "capMonths", string | null>> = form
    ? {
        name: form.name.trim() ? null : t("programsPage.nameRequired", undefined, "Enter a program name."),
        // Only said about a website you take away; an old program without one can still save its other fields.
        landingUrl: !form.landingUrl.trim()
          ? baseline?.landingUrl
            ? t("programsPage.urlRequired", undefined, "Enter your website address.")
            : null
          : !/^https?:\/\/\S+\.\S+/i.test(normalizeHttpUrl(form.landingUrl))
            ? t("programsPage.urlInvalid", undefined, "Enter a full website address, like https://yourbrand.com")
            : null,
        cookieDays: wholeNumberError(form.cookieDays, 1, 730),
        holdDays: wholeNumberError(form.holdDays, 0, 365),
        churnDays: wholeNumberError(form.churnDays, 1, null, true),
        firstPurchaseDays: wholeNumberError(form.firstPurchaseDays, 1, 3650, true),
        refundDays: form.refundPolicy === "within_days" ? wholeNumberError(form.refundDays, 1, 3650) : null,
        capMonths:
          reward.recurrence === "recurring_capped"
            ? wholeNumberError(reward.capMonths, 1, reward.capUnit === "payments" ? 1200 : 120)
            : null,
      }
    : {};
  const errorIds: Partial<Record<keyof ProgramForm | "capMonths", string>> = {
    name: "of-prog-edit-name",
    landingUrl: "of-prog-edit-landing",
    cookieDays: "of-prog-edit-cookie",
    holdDays: "of-prog-edit-hold",
    churnDays: "of-prog-edit-churn",
    firstPurchaseDays: "of-prog-edit-firstpurchase",
    refundDays: "of-prog-edit-refunddays",
    capMonths: "of-prog-edit-capmonths",
  };
  const sectionDirty = (s: SectionKey) =>
    Boolean(form && baseline && SECTION_FIELDS[s].some((k) => form[k] !== baseline[k]));
  const rewardDirty =
    Boolean(defaultRule) &&
    (reward.calcType !== rewardBaseline.calcType ||
      reward.rateBps !== rewardBaseline.rateBps ||
      reward.flatMinor !== rewardBaseline.flatMinor ||
      reward.recurrence !== rewardBaseline.recurrence ||
      (reward.recurrence === "recurring_capped" &&
        (reward.capMonths !== rewardBaseline.capMonths || reward.capUnit !== rewardBaseline.capUnit)) ||
      JSON.stringify(commissionLimitsBody(reward.limits, rewardLimitContext(reward))) !==
        JSON.stringify(commissionLimitsBody(rewardBaseline.limits, rewardLimitContext(rewardBaseline))));
  const dirtySections = (["basics", "rules", "terms", "app", "advanced"] as SectionKey[]).filter(sectionDirty);
  const anyDirty = dirtySections.length > 0 || rewardDirty;
  // Switching to another program, mode or page would drop what was typed: ask first.
  useBlocker({
    shouldBlockFn: ({ current, next }) => {
      const at = (l: { pathname: string; search: unknown }) => {
        const q = (l.search ?? {}) as Record<string, unknown>;
        return [l.pathname, q.program ?? "", q.env ?? "", q.org ?? ""].join("|");
      };
      if (!anyDirty || at(current) === at(next)) return false;
      return !window.confirm(t("programsPage.leaveUnsaved", undefined, "Leave without saving? Your changes to this program will be lost."));
    },
    enableBeforeUnload: () => anyDirty,
    disabled: !anyDirty,
  });

  const errorFor = (k: keyof ProgramForm | "capMonths") => errors[k] ?? null;
  const fieldErrorProps = (k: keyof ProgramForm | "capMonths", helpId?: string) => {
    const err = errorFor(k);
    const ids = [helpId, err ? `${errorIds[k]}-err` : undefined].filter(Boolean).join(" ");
    return { "aria-invalid": err ? true : undefined, "aria-describedby": ids || undefined } as const;
  };
  const fieldError = (k: keyof ProgramForm | "capMonths") =>
    errorFor(k) ? (
      <span id={`${errorIds[k]}-err`} className="of-hp-field-error">
        {errorFor(k)}
      </span>
    ) : null;

  async function save(sections: SectionKey[], includeReward: boolean) {
    if (!selectedProgram || !form) return;
    const keys = sections.flatMap((s) => SECTION_FIELDS[s]) as Array<keyof ProgramForm | "capMonths">;
    if (includeReward) keys.push("capMonths");
    const firstBad = keys.find((k) => errorFor(k));
    if (firstBad) {
      notify(errorFor(firstBad) ?? "", "error");
      const id = errorIds[firstBad];
      if (id) document.getElementById(id)?.focus();
      return;
    }
    const limitsError = includeReward ? commissionLimitsError(reward.limits, rewardLimitContext(reward), t) : null;
    if (limitsError) {
      notify(limitsError, "error");
      document.getElementById("of-prog-reward-later-after")?.focus();
      return;
    }
    // Every partner of this program is emailed when it pauses or closes.
    if (sections.includes("advanced") && form.status !== baseline?.status && form.status !== "active" && (baseline?.status !== "draft" || form.status === "archived")) {
      const ask =
        form.status === "archived"
          ? t(
              "confirm.archiveProgram",
              { program: selectedProgram.name },
              "Archive {{program}}? Its partners get an email that the program has closed, and its links and codes stop crediting new customers. Commissions already earned are still paid.",
            )
          : t(
              "confirm.pauseProgram",
              { program: selectedProgram.name },
              "Pause {{program}}? Its partners get an email, and new clicks and customers aren't credited until you turn it on again. Commissions already earned are still paid.",
            );
      if (!window.confirm(ask)) return;
    }
    await runLocked("save-program", async () => {
      try {
        if (sections.length > 0) {
          await apiFetch(`/v1/programs/${selectedProgram.id}`, {
            method: "PATCH",
            body: JSON.stringify(programPatchFor(form, sections)),
          });
        }
        if (includeReward && defaultRule) {
          await apiFetch(`/v1/programs/${selectedProgram.id}/commission-rules/${defaultRule.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              calcType: reward.calcType,
              initialRateBps: reward.calcType === "flat" ? 0 : reward.rateBps,
              renewalRateBps: reward.calcType === "flat" ? 0 : reward.rateBps,
              flatAmountMinor: reward.calcType === "percentage" ? 0 : reward.flatMinor,
              recurrenceMode: reward.recurrence,
              // "12 months" means 12 months from the first payment, also on annual plans (one
              // payment); "12 payments" counts payments whatever the billing period.
              ...rewardCap(reward),
              ...commissionLimitsBody(reward.limits, rewardLimitContext(reward)),
            }),
          });
        }
        await Promise.all([
          qc.invalidateQueries({ queryKey: ["programs"] }),
          // The smallest payout is part of these settings.
          qc.invalidateQueries({ queryKey: ["payout-config"] }),
          qc.invalidateQueries({ queryKey: ["payout-readiness"] }),
          includeReward ? qc.invalidateQueries({ queryKey: ["comm-rules"] }) : Promise.resolve(),
        ]);
        notify(t("console.programSaved", undefined, "Program settings saved."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.programSaveFailed", undefined, "Couldn't save program settings"), "error");
      }
    });
  }
  const saving = isLocked("save-program");
  const sectionSaveButton = (s: SectionKey | "reward") => {
    const dirty = s === "reward" ? rewardDirty : sectionDirty(s);
    if (!dirty || !canWritePrograms) return null;
    return (
      <button
        type="button"
        className="of-btn of-btn-sm of-btn-primary"
        disabled={saving}
        onClick={() => void (s === "reward" ? save([], true) : save([s], false))}
      >
        {t("programsPage.saveSection", undefined, "Save")}
      </button>
    );
  };
  const focusField = (id: string, openAdvanced = false) => {
    if (openAdvanced) {
      const adv = document.getElementById("of-prog-advanced") as HTMLDetailsElement | null;
      if (adv) adv.open = true;
    }
    const el = document.getElementById(id);
    el?.scrollIntoView({ block: "center", behavior: "smooth" });
    el?.focus({ preventScroll: true });
  };

  // ---- Cards: tiers, special rates, bonuses, partner rules ----
  const [openCard, setOpenCard] = useState<string | null>(null);
  const toggleCard = (id: string) => setOpenCard((cur) => (cur === id ? null : id));
  const [addForm, setAddForm] = useState<string | null>(null);
  const openAdd = (id: string) => {
    setOpenCard(id);
    setAddForm(id);
    setTimeout(() => document.getElementById(`of-add-${id}-first`)?.focus(), 0);
  };
  const defaultRateBps = defaultRule && defaultRule.calc_type !== "flat" ? defaultRule.initial_rate_bps : 2000;

  const partnersForRulesQuery = useQuery({
    queryKey: ["affiliates", envScope, selectedProgram?.id],
    enabled: Boolean(selectedProgram?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; display_name: string; referral_handle: string }> }>(
        `/v1/affiliates?programId=${selectedProgram!.id}`,
      ),
  });
  const groupsQuery = useQuery({
    queryKey: ["aff-groups", envScope, selectedProgram?.id],
    enabled: Boolean(selectedProgram?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          name: string;
          is_default?: number;
          auto_upgrade_min_conversions: number | null;
          auto_upgrade_min_revenue_minor: number | null;
          hold_window_days?: number | null;
          one_time_purchase_policy?: string | null;
          first_purchase_window_days?: number | null;
          refund_clawback_policy?: string | null;
          refund_clawback_days?: number | null;
        }>;
      }>(`/v1/programs/${selectedProgram!.id}/groups`),
  });
  const bonusesQuery = useQuery({
    queryKey: ["bonuses", envScope, selectedProgram?.id],
    enabled: Boolean(selectedProgram?.id) && rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; name: string; metric: string; threshold_value: number; bonus_amount_minor: number }> }>(
        `/v1/programs/${selectedProgram!.id}/bonuses`,
      ),
  });
  const guardrailsQuery = useQuery({
    queryKey: ["guardrails", envScope, selectedProgram?.id],
    enabled: Boolean(selectedProgram?.id) && rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: {
          blocked_utm_terms_json?: string;
          blocked_referrers_json?: string;
          non_commissionable_promos_json?: string | null;
          buyer_discount_label?: string | null;
          custom_signup_fields_json?: string;
          allow_house_promo_stacking?: number;
          prohibit_paid_social_ads?: number | null;
          auto_issue_coupon_on_approve?: number;
        } | null;
      }>(`/v1/programs/${selectedProgram!.id}/guardrails`),
  });
  const contractsQuery = useQuery({
    queryKey: ["program-contracts", envScope, selectedProgram?.id],
    enabled: Boolean(selectedProgram?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          scope_type: string;
          scope_target_id: string | null;
          title: string;
          version: number;
          require_acceptance_before_payout: number;
          acceptanceCount?: number;
          acceptance_count?: number;
        }>;
      }>(`/v1/programs/${selectedProgram!.id}/contracts`),
  });

  // Tier form (smart default: a step above the program's rate).
  const [groupName, setGroupName] = useState("");
  const [groupRateBps, setGroupRateBps] = useState(3000);
  const [groupMinConv, setGroupMinConv] = useState(10);
  const [groupMinRev, setGroupMinRev] = useState(0);
  // Special rate form.
  const [ruleScope, setRuleScope] = useState<"program_default" | "sku" | "group" | "affiliate_override">("sku");
  const [ruleTarget, setRuleTarget] = useState("");
  const [ruleCalcType, setRuleCalcType] = useState<"percentage" | "flat" | "hybrid">("percentage");
  const [ruleRateBps, setRuleRateBps] = useState(3000);
  const [ruleRenewalBps, setRuleRenewalBps] = useState(3000);
  const [ruleFlatMinor, setRuleFlatMinor] = useState(1000);
  const [ruleMaxCustomerMinor, setRuleMaxCustomerMinor] = useState<number>(0);
  const [ruleLimits, setRuleLimits] = useState<CommissionLimits>(NO_COMMISSION_LIMITS);
  const [ruleRecurrence, setRuleRecurrence] = useState<"recurring_lifetime" | "recurring_capped" | "one_time">("recurring_lifetime");
  const [ruleCapMonths, setRuleCapMonths] = useState(12);
  const [ruleCapUnit, setRuleCapUnit] = useState<"months" | "payments">("months");
  // Milestone bonus form.
  const [bonusName, setBonusName] = useState("");
  const [bonusMetric, setBonusMetric] = useState<"conversions_count" | "revenue_minor">("conversions_count");
  const [bonusWindowType, setBonusWindowType] = useState<"calendar_month" | "lifetime" | "first_n_days">("calendar_month");
  const [bonusOrdersThreshold, setBonusOrdersThreshold] = useState(5);
  const [bonusRevenueMinorThreshold, setBonusRevenueMinorThreshold] = useState(50000);
  const [bonusReward, setBonusReward] = useState(5000);
  // Partner rules (guardrails): empty until the merchant fills them in.
  const [blockedTerms, setBlockedTerms] = useState("");
  const [blockedRefs, setBlockedRefs] = useState("");
  const [housePromos, setHousePromos] = useState("");
  const [buyerLabel, setBuyerLabel] = useState("");
  const [customQuestions, setCustomQuestions] = useState("");
  const [allowStacking, setAllowStacking] = useState(false);
  const [prohibitPaidSocial, setProhibitPaidSocial] = useState(false);
  const [autoIssueCouponOnApprove, setAutoIssueCouponOnApprove] = useState(false);
  // Partner agreement form: empty fields with placeholders, never sample text that looks real.
  const [contractTitle, setContractTitle] = useState("");
  const [contractScope, setContractScope] = useState<"program" | "group" | "affiliate">("program");
  const [contractScopeTargetId, setContractScopeTargetId] = useState("");
  const [contractSummary, setContractSummary] = useState("");
  const [contractBody, setContractBody] = useState("");
  const [contractRequireBeforePayout, setContractRequireBeforePayout] = useState(true);

  useEffect(() => {
    const step = Math.min(10_000, defaultRateBps + 500);
    setGroupRateBps(step);
    setRuleRateBps(step);
    setRuleRenewalBps(step);
  }, [selectedProgram?.id, defaultRateBps]);

  useEffect(() => {
    const g = guardrailsQuery.data?.data;
    if (!g) {
      setBlockedTerms("");
      setBlockedRefs("");
      setHousePromos("");
      setBuyerLabel("");
      setAllowStacking(selectedProgram?.allow_house_promo_stacking === 1);
      setProhibitPaidSocial(false);
      setAutoIssueCouponOnApprove(false);
      setCustomQuestions("");
      return;
    }
    setProhibitPaidSocial(g.prohibit_paid_social_ads === 1);
    setAutoIssueCouponOnApprove(g.auto_issue_coupon_on_approve !== 0);
    try {
      const arr = g.blocked_utm_terms_json ? (JSON.parse(g.blocked_utm_terms_json) as string[]) : [];
      setBlockedTerms(Array.isArray(arr) && arr.length > 0 ? arr.join(", ") : "");
    } catch {
      setBlockedTerms("");
    }
    try {
      const refs = g.blocked_referrers_json ? (JSON.parse(g.blocked_referrers_json) as string[]) : [];
      setBlockedRefs(Array.isArray(refs) && refs.length > 0 ? refs.join(", ") : "");
    } catch {
      setBlockedRefs("");
    }
    try {
      const promos = g.non_commissionable_promos_json ? (JSON.parse(g.non_commissionable_promos_json) as string[]) : [];
      setHousePromos(Array.isArray(promos) ? promos.join(", ") : "");
    } catch {
      setHousePromos("");
    }
    setBuyerLabel(g.buyer_discount_label || "");
    setAllowStacking(
      g.allow_house_promo_stacking !== undefined ? g.allow_house_promo_stacking === 1 : selectedProgram?.allow_house_promo_stacking === 1,
    );
    try {
      const fields = g.custom_signup_fields_json
        ? (JSON.parse(g.custom_signup_fields_json) as Array<{ label?: string; required?: boolean }>)
        : [];
      setCustomQuestions(
        Array.isArray(fields) && fields.length > 0
          ? fields
              .map((f) => (f.label ? `${f.label}${f.required ? "*" : ""}` : ""))
              .filter(Boolean)
              .join(", ")
          : "",
      );
    } catch {
      setCustomQuestions("");
    }
  }, [selectedProgram?.id, guardrailsQuery.data]);

  const ruleLimitContext: CommissionLimitContext = {
    calcType: ruleCalcType,
    recurrence: ruleRecurrence,
    capMonths: ruleRecurrence === "recurring_capped" && ruleCapUnit === "months" ? ruleCapMonths : null,
  };

  const rewardSummary = (r: RewardForm, currency: string) => {
    const base =
      r.calcType === "flat"
        ? t("programsPage.rewardSummaryFlat", { amount: formatMoney(r.flatMinor, currency) }, "{{amount}} per sale")
        : r.calcType === "hybrid"
          ? t(
              "programsPage.rewardSummaryHybrid",
              { rate: bpsToPercent(r.rateBps), amount: formatMoney(r.flatMinor, currency) },
              "{{rate}}% + {{amount}} per sale",
            )
          : t("programsPage.rewardSummaryPercent", { rate: bpsToPercent(r.rateBps) }, "{{rate}}% of each sale");
    const dur =
      r.recurrence === "one_time"
        ? t("programsPage.durationOnce", undefined, "first payment only")
        : r.recurrence === "recurring_capped"
          ? r.capUnit === "payments"
            ? t("programsPage.durationPayments", { payments: r.capMonths }, "for {{payments}} payments")
            : withExactDays(t("programsPage.durationMonths", { months: r.capMonths }, "for {{months}} months"), rewardCap(r).maxRecurringDays, t) +
              (rewardCap(r).maxRecurringPayments
                ? `, ${t("programsPage.durationPayments", { payments: rewardCap(r).maxRecurringPayments ?? 0 }, "for {{payments}} payments")}`
                : "")
          : t("programsPage.durationLifetime", undefined, "for as long as the customer pays");
    return [base, dur, ...commissionLimitLabels(r.limits, rewardLimitContext(r), (minor) => formatMoney(minor, currency), t)].join(", ");
  };

  const guardCount = {
    blocked: blockedRefs.split(",").map((s) => s.trim()).filter(Boolean).length + blockedTerms.split(",").map((s) => s.trim()).filter(Boolean).length,
    questions: customQuestions.split(",").map((s) => s.trim()).filter(Boolean).length,
  };
  const tiers = (groupsQuery.data?.data ?? []).filter((g) => !g.is_default);

  // ---------------------------------------------------------------- render
  if (programsLoading) {
    return (
      <div className="of-card" aria-busy="true">
        <span className="of-muted">{t("common.loading")}</span>
      </div>
    );
  }
  if (programsError && programs.length === 0) {
    return (
      <div role="alert" className="of-card of-row" style={{ gap: 10, justifyContent: "space-between", flexWrap: "wrap" }}>
        <span style={{ color: "var(--err)" }}>{t("console.programsLoadFailed", undefined, "Couldn't load programs")}</span>
        {onRetryPrograms && (
          <button type="button" className="of-btn of-btn-sm" onClick={onRetryPrograms}>
            {t("console.tryAgain", undefined, "Try again")}
          </button>
        )}
      </div>
    );
  }
  if (programs.length === 0 && !canWritePrograms) {
    return <CreateProgramFirst canCreate={false} />;
  }

  return (
    <div className="of-stack">
      {createOpen && (
        <div className="of-card" id="create" data-testid="program-create-card" style={{ maxWidth: 640 }}>
          <CreateProgramForm
            canWrite={canWritePrograms}
            notify={notify}
            onCancel={programs.length > 0 ? closeCreate : undefined}
            onCreated={(p) => {
              setJustCreatedId(p.id);
              closeCreate();
              void qc.invalidateQueries({ queryKey: ["programs"] });
              onSelectProgram(p.id);
            }}
          />
        </div>
      )}

      {selectedProgram && form && (
        <>
          <section className="of-card of-stack" aria-labelledby="of-prog-heading" data-testid="program-overview">
            <div className="of-hp-program-head">
              <h2 id="of-prog-heading" ref={programHeadingRef} tabIndex={-1}>
                <Layers size={18} aria-hidden /> {selectedProgram.name}
                <Status status={selectedProgram.status} />
              </h2>
              {canWritePrograms && !createOpen ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => setShowCreate(true)}>
                  <Plus size={13} aria-hidden /> {t("console.progNew", undefined, "New program")}
                </button>
              ) : !canWritePrograms ? (
                <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>
              ) : null}
            </div>
            {programs.length > 1 && (
              <div className="of-hp-program-list" role="group" aria-label={t("console.progListAria", undefined, "Select a program")}>
                {programs.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className="of-hp-program-chip"
                    aria-pressed={selectedProgram.id === p.id}
                    onClick={() => onSelectProgram(p.id)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
            {justCreatedId === selectedProgram.id && (
              <div className="of-stack" style={{ gap: 8 }} data-testid="program-created-next">
              <p role="status" className="of-badge of-badge-ok" style={{ margin: 0, alignSelf: "flex-start", whiteSpace: "normal" }}>
                {t("programsPage.createdNote", undefined, "Your program is ready. We filled in common defaults; change anything below.")}
              </p>
                <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <ConsolePathLink to={{ section: "developers" }} hash={WEBSITE_TRACKING_ANCHOR} className="of-btn of-btn-primary of-btn-sm">
                    {t("programsPage.nextTracking", undefined, "Next: connect this website")}
                  </ConsolePathLink>
                  <ConsolePathLink to={{ section: "partners" }} hash="invite" className="of-btn of-btn-sm">
                    {t("home.stepPartnerBtn", undefined, "Invite a partner")}
                  </ConsolePathLink>
                </div>
              </div>
            )}
            <dl className="of-hp-summary" data-testid="program-summary">
              <div>
                <dt>{t("programsPage.sumReward", undefined, "Partners earn")}</dt>
                <dd>
                  <span>{defaultRule ? rewardSummary(rewardBaseline, selectedProgram.currency) : "—"}</span>
                  {canWritePrograms && (
                    <button type="button" className="of-hp-linkbtn" onClick={() => focusField("of-prog-reward-value")}>
                      {t("programsPage.edit", undefined, "Edit")}
                    </button>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("programsPage.sumClickWindow", undefined, "A click counts for")}</dt>
                <dd>
                  <span>{t("programsPage.days", { count: selectedProgram.cookie_window_days }, "{{count}} days")}</span>
                  {canWritePrograms && (
                    <button type="button" className="of-hp-linkbtn" onClick={() => focusField("of-prog-edit-cookie")}>
                      {t("programsPage.edit", undefined, "Edit")}
                    </button>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("programsPage.sumHold", undefined, "Commissions are payable after")}</dt>
                <dd>
                  <span>{t("programsPage.days", { count: selectedProgram.hold_window_days }, "{{count}} days")}</span>
                  {canWritePrograms && (
                    <button type="button" className="of-hp-linkbtn" onClick={() => focusField("of-prog-edit-hold")}>
                      {t("programsPage.edit", undefined, "Edit")}
                    </button>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("programsPage.sumApproval", undefined, "New partners")}</dt>
                <dd>
                  <span>
                    {selectedProgram.auto_approve_affiliates !== 0
                      ? t("programsPage.approvedAuto", undefined, "Approved automatically")
                      : t("programsPage.approvedManual", undefined, "Reviewed by you")}
                  </span>
                  {canWritePrograms && (
                    <button type="button" className="of-hp-linkbtn" onClick={() => focusField("of-prog-edit-autoapprove")}>
                      {t("programsPage.edit", undefined, "Edit")}
                    </button>
                  )}
                </dd>
              </div>
              <div>
                <dt>{t("console.currencyLabel", undefined, "Currency")}</dt>
                <dd>
                  <span>{selectedProgram.currency}</span>
                </dd>
              </div>
              <div>
                <dt>{t("programsPage.sumProgramId", undefined, "Program ID")}</dt>
                <dd>
                  <code
                    className="of-mono"
                    style={{ fontSize: 11.5, userSelect: "all", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    title={t("programsPage.programIdHint", undefined, "Stable ID for links, the API and AI agents. It never changes, even if you rename the program.")}
                    data-testid="program-id"
                  >
                    {selectedProgram.id}
                  </code>
                  <button
                    type="button"
                    className="of-hp-linkbtn"
                    onClick={() => void copyText(selectedProgram.id, t("common.copied", undefined, "Copied to clipboard!"))}
                  >
                    {t("common.copy")}
                  </button>
                </dd>
              </div>
              <div>
                <dt>{t("programsPage.sumSignup", undefined, "Partner signup link")}</dt>
                <dd>
                  <code className="of-mono" style={{ fontSize: 11.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} data-testid="program-portal-url-preview">
                    {signupUrl.replace(/^https?:\/\//, "")}
                  </code>
                  <button
                    type="button"
                    className="of-hp-linkbtn"
                    onClick={() => void copyText(signupUrl, t("console.copiedSignupUrl", { name: selectedProgram.name }))}
                  >
                    {t("common.copy")}
                  </button>
                  {previewSignup && (
                    <button type="button" className="of-hp-linkbtn" onClick={previewSignup} data-testid="program-signup-preview">
                      {t("programsPage.previewSignup", undefined, "Preview")}
                    </button>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          <section className="of-card of-stack" aria-labelledby="of-prog-settings-title" data-testid="program-settings" style={{ gap: 16 }}>
            <h2 id="of-prog-settings-title" style={{ margin: 0, fontSize: 16 }}>
              {t("programsPage.settingsTitle", undefined, "Program settings")}
            </h2>

            <div className="of-hp-section" role="group" aria-labelledby="of-prog-sec-basics">
              <div className="of-hp-section-head">
                <h3 id="of-prog-sec-basics">{t("programsPage.secBasics", undefined, "Basics")}</h3>
                {sectionSaveButton("basics")}
              </div>
              <div className="of-grid-3" style={{ gap: 10 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-name">
                    {t("console.programNameLabel", undefined, "Program name")}
                  </label>
                  <input
                    id="of-prog-edit-name"
                    className="of-input"
                    value={form.name}
                    maxLength={120}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("name", e.target.value)}
                    {...fieldErrorProps("name")}
                  />
                  {fieldError("name")}
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-landing">
                    {t("programsPage.websiteLabel", undefined, "Website")}
                  </label>
                  <input
                    id="of-prog-edit-landing"
                    className="of-input"
                    inputMode="url"
                    value={form.landingUrl}
                    disabled={!canWritePrograms}
                    placeholder="https://yourbrand.com"
                    onChange={(e) => setField("landingUrl", e.target.value)}
                    {...fieldErrorProps("landingUrl", "of-prog-edit-landing-help")}
                  />
                  <span id="of-prog-edit-landing-help" className="of-hp-field-help">
                    {t("programsPage.websiteHelp", undefined, "Partner links send visitors here.")}
                  </span>
                  {fieldError("landingUrl")}
                </div>
                <div className="of-field">
                  <span className="of-label" id="of-prog-currency-label">
                    {t("console.currencyLabel", undefined, "Currency")}
                  </span>
                  <span className="of-input" aria-labelledby="of-prog-currency-label" style={{ background: "var(--surface)" }}>
                    {selectedProgram.currency}
                  </span>
                  <span className="of-hp-field-help">
                    {t("programsPage.currencyLocked", undefined, "Set when the program was created.")}
                  </span>
                </div>
              </div>
            </div>

            <div className="of-hp-section" role="group" aria-labelledby="of-prog-sec-reward">
              <div className="of-hp-section-head">
                <h3 id="of-prog-sec-reward">{t("programsPage.secReward", undefined, "Reward")}</h3>
                {sectionSaveButton("reward")}
              </div>
              {rulesQuery.isLoading ? (
                <span className="of-muted" aria-busy="true" style={{ fontSize: 12.5 }}>
                  {t("common.loading")}
                </span>
              ) : !defaultRule ? (
                <span className="of-muted" style={{ fontSize: 12.5 }}>
                  {t("programsPage.noDefaultRule", undefined, "This program has no default reward. Add one under Special rates.")}
                </span>
              ) : reward.calcType === "hybrid" ? (
                <span className="of-muted" style={{ fontSize: 12.5 }}>
                  {rewardSummary(reward, selectedProgram.currency)}.{" "}
                  {t("programsPage.hybridNote", undefined, "This reward mixes a percentage and a fixed amount.")}
                </span>
              ) : (
                <div className="of-grid-3" style={{ gap: 10, alignItems: "start" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-reward-type">
                      {t("programsPage.rewardTypeLabel", undefined, "Reward type")}
                    </label>
                    <select
                      id="of-prog-reward-type"
                      className="of-select"
                      value={reward.calcType}
                      disabled={!canWritePrograms}
                      onChange={(e) => setReward((r) => ({ ...r, calcType: e.target.value as RewardForm["calcType"] }))}
                    >
                      <option value="percentage">{t("programsPage.rewardPercent", undefined, "% of each sale")}</option>
                      <option value="flat">{t("programsPage.rewardFlat", undefined, "Fixed amount per sale")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-reward-value">
                      {reward.calcType === "flat"
                        ? t("programsPage.rewardFlatAria", { currency: selectedProgram.currency }, "Fixed amount in {{currency}}")
                        : t("programsPage.rewardPercentAria", undefined, "Commission percentage")}
                    </label>
                    {reward.calcType === "flat" ? (
                      <CurrencyAmountInput
                        id="of-prog-reward-value"
                        valueMinor={reward.flatMinor}
                        currency={selectedProgram.currency}
                        onChangeMinor={(v) => setReward((r) => ({ ...r, flatMinor: v }))}
                        minMinor={0}
                        disabled={!canWritePrograms}
                      />
                    ) : (
                      <PercentBpsInput
                        id="of-prog-reward-value"
                        valueBps={reward.rateBps}
                        onChangeBps={(v) => setReward((r) => ({ ...r, rateBps: v }))}
                        disabled={!canWritePrograms}
                      />
                    )}
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-reward-duration">
                      {t("programsPage.durationLabel", undefined, "Paid on")}
                    </label>
                    <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <select
                        style={{ flex: "1 1 100%" }}
                        id="of-prog-reward-duration"
                        className="of-select"
                        value={reward.recurrence}
                        disabled={!canWritePrograms}
                        onChange={(e) => setReward((r) => ({ ...r, recurrence: e.target.value as RewardForm["recurrence"] }))}
                      >
                        <option value="recurring_lifetime">{t("console.ruleRecurLifetime", undefined, "Every payment, forever")}</option>
                        <option value="recurring_capped">{t("programsPage.recurLimited", undefined, "Payments for a limited time")}</option>
                        <option value="one_time">{t("console.ruleRecurOnce", undefined, "First payment only")}</option>
                      </select>
                      {reward.recurrence === "recurring_capped" && (
                        <input
                          id="of-prog-edit-capmonths"
                          className="of-input"
                          style={{ width: 80 }}
                          type="number"
                          min={1}
                          max={reward.capUnit === "payments" ? 1200 : 120}
                          inputMode="numeric"
                          value={reward.capMonths}
                          disabled={!canWritePrograms}
                          aria-label={
                            reward.capUnit === "payments"
                              ? t("programsPage.capPaymentsAria", undefined, "Number of payments")
                              : t("console.ruleCapMonths", undefined, "Number of months")
                          }
                          onChange={(e) => setReward((r) => ({ ...r, capMonths: e.target.value }))}
                          {...fieldErrorProps("capMonths")}
                        />
                      )}
                      {reward.recurrence === "recurring_capped" && (
                        <select
                          id="of-prog-edit-capunit"
                          className="of-select"
                          style={{ width: "auto" }}
                          value={reward.capUnit}
                          disabled={!canWritePrograms}
                          aria-label={t("programsPage.capUnitLabel", undefined, "Count the limit in")}
                          onChange={(e) => setReward((r) => ({ ...r, capUnit: e.target.value as RewardForm["capUnit"] }))}
                        >
                          <option value="months">{t("programsPage.capUnitMonths", undefined, "months")}</option>
                          <option value="payments">{t("programsPage.capUnitPayments", undefined, "payments")}</option>
                        </select>
                      )}
                    </div>
                    {!errors.capMonths && <ExactDaysHelp days={rewardCap(reward).maxRecurringDays} t={t} />}
                    {fieldError("capMonths")}
                  </div>
                </div>
              )}
              {defaultRule && (
                <CommissionLimitsDisclosure
                  key={defaultRule.id}
                  initiallyOpen={
                    rewardBaseline.limits.laterOn || rewardBaseline.limits.minSpendMinor > 0 || rewardBaseline.limits.partnerMaxMinor > 0
                  }
                  idPrefix="of-prog-reward"
                  value={reward.limits}
                  onChange={(limits) => setReward((r) => ({ ...r, limits }))}
                  context={rewardLimitContext(reward)}
                  currency={selectedProgram.currency}
                  disabled={!canWritePrograms}
                  t={t}
                />
              )}
            </div>

            <div className="of-hp-section" role="group" aria-labelledby="of-prog-sec-rules">
              <div className="of-hp-section-head">
                <h3 id="of-prog-sec-rules">{t("programsPage.secRules", undefined, "Rules")}</h3>
                {sectionSaveButton("rules")}
              </div>
              <div className="of-grid-4" style={{ gap: 10, alignItems: "start" }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-cookie">
                    {t("programsPage.cookieLabel", undefined, "A click counts for (days)")}
                  </label>
                  <input
                    id="of-prog-edit-cookie"
                    className="of-input"
                    type="number"
                    min={1}
                    max={730}
                    step={1}
                    inputMode="numeric"
                    value={form.cookieDays}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("cookieDays", e.target.value)}
                    {...fieldErrorProps("cookieDays", "of-prog-edit-cookie-help")}
                  />
                  <span id="of-prog-edit-cookie-help" className="of-hp-field-help">
                    {t("programsPage.cookieHelpOss", undefined, "Sales within this many days of a click are credited. 1–730.")}
                  </span>
                  {fieldError("cookieDays")}
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-hold">
                    {t("programsPage.holdLabel", undefined, "Refund wait (days)")}
                  </label>
                  <input
                    id="of-prog-edit-hold"
                    className="of-input"
                    type="number"
                    min={0}
                    max={365}
                    step={1}
                    inputMode="numeric"
                    value={form.holdDays}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("holdDays", e.target.value)}
                    {...fieldErrorProps("holdDays", "of-prog-edit-hold-help")}
                  />
                  <span id="of-prog-edit-hold-help" className="of-hp-field-help">
                    {t("programsPage.holdHelpOss", undefined, "Commissions wait this long so refunds can be taken back. 0–365.")}
                  </span>
                  {fieldError("holdDays")}
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-minpayout">
                    {t("console.minPayoutLabel", { currency: selectedProgram.currency }, "Minimum payout ({{currency}})")}
                  </label>
                  <CurrencyAmountInput
                    id="of-prog-edit-minpayout"
                    valueMinor={form.minPayoutMinor}
                    currency={selectedProgram.currency}
                    onChangeMinor={(v) => setField("minPayoutMinor", v)}
                    minMinor={0}
                    disabled={!canWritePrograms}
                    aria-describedby="of-prog-edit-minpayout-help"
                  />
                  <span id="of-prog-edit-minpayout-help" className="of-hp-field-help">
                    {t("programsPage.minPayoutHelp", undefined, "Smaller balances roll over to the next payout.")}
                  </span>
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-autoapprove">
                    {t("console.progApplications", undefined, "New partner applications")}
                  </label>
                  <select
                    id="of-prog-edit-autoapprove"
                    className="of-select"
                    value={form.autoApprove ? "auto" : "manual"}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("autoApprove", e.target.value === "auto")}
                  >
                    <option value="auto">{t("console.progAutoApprove", undefined, "Approve automatically")}</option>
                    <option value="manual">{t("console.progManualReview", undefined, "I'll review each one")}</option>
                  </select>
                </div>
              </div>
              <div className="of-grid-3" style={{ gap: 10, alignItems: "start", marginTop: 10 }} data-testid="program-commission-policy">
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-onetime">
                    {t("programsPage.oneTimeLabel", undefined, "One-time purchases (credit packs, add-ons)")}
                  </label>
                  <select
                    id="of-prog-edit-onetime"
                    className="of-select"
                    value={form.oneTimePurchases}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("oneTimePurchases", e.target.value as ProgramForm["oneTimePurchases"])}
                    aria-describedby="of-prog-edit-onetime-help"
                  >
                    <option value="as_payment">{t("programsPage.oneTimeAsPayment", undefined, "Earn commission like any payment")}</option>
                    <option value="first_purchase_only">
                      {t("programsPage.oneTimeFirstOnly", undefined, "Earn only as the customer's first purchase")}
                    </option>
                    <option value="exclude">{t("programsPage.oneTimeExclude", undefined, "Never earn (subscriptions only)")}</option>
                  </select>
                  <span id="of-prog-edit-onetime-help" className="of-hp-field-help">
                    {t(
                      "programsPage.oneTimeHelp",
                      undefined,
                      "Purchases that aren't a subscription payment. Subscription renewals follow \"Paid on\" above.",
                    )}
                  </span>
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-firstpurchase">
                    {t("programsPage.firstPurchaseLabel", undefined, "First payment must come within (days)")}
                  </label>
                  <input
                    id="of-prog-edit-firstpurchase"
                    className="of-input"
                    type="number"
                    min={1}
                    max={3650}
                    step={1}
                    inputMode="numeric"
                    placeholder={t("programsPage.noLimit", undefined, "No limit")}
                    value={form.firstPurchaseDays}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("firstPurchaseDays", e.target.value)}
                    {...fieldErrorProps("firstPurchaseDays", "of-prog-edit-firstpurchase-help")}
                  />
                  <span id="of-prog-edit-firstpurchase-help" className="of-hp-field-help">
                    {t(
                      "programsPage.firstPurchaseHelp",
                      undefined,
                      "Counted from sign-up. A referred customer who first pays later earns the partner nothing. Blank = no limit.",
                    )}
                  </span>
                  {fieldError("firstPurchaseDays")}
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-refund">
                    {t("programsPage.refundLabel", undefined, "When a sale is refunded")}
                  </label>
                  <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <select
                        style={{ flex: "1 1 100%" }}
                      id="of-prog-edit-refund"
                      className="of-select"
                      value={form.refundPolicy}
                      disabled={!canWritePrograms}
                      onChange={(e) => setField("refundPolicy", e.target.value as ProgramForm["refundPolicy"])}
                      aria-describedby="of-prog-edit-refund-help"
                    >
                      <option value="always">{t("programsPage.refundAlways", undefined, "Take it back, even if already paid")}</option>
                      <option value="until_paid">{t("programsPage.refundUntilPaid", undefined, "Take it back only before it's paid")}</option>
                      <option value="within_days">{t("programsPage.refundWithinDays", undefined, "Take it back only within a time limit")}</option>
                    </select>
                    {form.refundPolicy === "within_days" && (
                      <>
                      <input
                        id="of-prog-edit-refunddays"
                        className="of-input"
                        style={{ width: 80 }}
                        type="number"
                        min={1}
                        max={3650}
                        inputMode="numeric"
                        value={form.refundDays}
                        disabled={!canWritePrograms}
                        aria-label={t("programsPage.refundDaysLabel", undefined, "Days after the sale")}
                        onChange={(e) => setField("refundDays", e.target.value)}
                        {...fieldErrorProps("refundDays")}
                      />
                        <span className="of-muted" style={{ fontSize: 12.5, alignSelf: "center" }} aria-hidden="true">
                          {t("programsPage.refundDaysLabel", undefined, "Days after the sale")}
                        </span>
                      </>
                    )}
                  </div>
                  <span id="of-prog-edit-refund-help" className="of-hp-field-help">
                    {form.refundPolicy === "always"
                      ? t(
                          "programsPage.refundAlwaysHelp",
                          undefined,
                          "Paid commissions are taken from the partner's next payouts. Chargebacks always take it back.",
                        )
                      : t("programsPage.refundOtherHelp", undefined, "Chargebacks always take the commission back.")}
                  </span>
                  {fieldError("refundDays")}
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-prog-edit-review">
                    {t("programsPage.reviewLabel", undefined, "Approve commissions")}
                  </label>
                  <select
                    id="of-prog-edit-review"
                    className="of-select"
                    value={form.review}
                    disabled={!canWritePrograms}
                    onChange={(e) => setField("review", e.target.value as ProgramForm["review"])}
                    aria-describedby="of-prog-edit-review-help"
                  >
                    <option value="auto">{t("programsPage.reviewAuto", undefined, "Automatically")}</option>
                    <option value="first_sale">{t("programsPage.reviewFirstSale", undefined, "I review each new customer's first sale")}</option>
                    <option value="all">{t("programsPage.reviewAll", undefined, "I review every sale")}</option>
                  </select>
                  <span id="of-prog-edit-review-help" className="of-hp-field-help">
                    {t(
                      "programsPage.reviewHelp",
                      undefined,
                      "Fraud checks apply either way. Sales to approve wait under Orders → To review. Nothing is paid until you approve; while a customer's first sale waits, their later payments wait with it.",
                    )}
                  </span>
                </div>
              </div>
            </div>

            <div className="of-hp-section" role="group" aria-labelledby="of-prog-sec-terms">
              <div className="of-hp-section-head">
                <h3 id="of-prog-sec-terms">{t("programsPage.secTerms", undefined, "Portal & terms")}</h3>
                {sectionSaveButton("terms")}
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor="of-prog-edit-terms">
                  {t("console.progTerms", undefined, "Partner agreement")}
                </label>
                <textarea
                  id="of-prog-edit-terms"
                  className="of-input"
                  rows={4}
                  placeholder={t("programsPage.termsPlaceholder", undefined, "Your terms for partners (Markdown supported).")}
                  value={form.terms}
                  disabled={!canWritePrograms}
                  onChange={(e) => setField("terms", e.target.value)}
                  style={{ resize: "vertical", fontFamily: "inherit" }}
                  aria-describedby="of-prog-edit-terms-help"
                />
                <span id="of-prog-edit-terms-help" className="of-hp-field-help">
                  {t("programsPage.termsHelp", undefined, "When you change the terms, partners are asked to accept the new version.")}
                </span>
              </div>
            </div>

            <details className="of-hp-section of-hp-disclosure" id="of-prog-app" data-testid="program-app">
              <summary>
                {t("mobileApp.title", undefined, "Mobile app")}
                {sectionDirty("app") ? ` · ${t("programsPage.unsaved", undefined, "unsaved changes")}` : ""}
              </summary>
              <div className="of-stack" style={{ gap: 10 }}>
                <MobileAppFields
                  t={t}
                  iosUrl={form.iosUrl}
                  androidUrl={form.androidUrl}
                  offers={form}
                  disabled={!canWritePrograms}
                  onIosUrl={(v) => setField("iosUrl", v)}
                  onAndroidUrl={(v) => setField("androidUrl", v)}
                  onOffers={({ offeringKey, appleOffer, googleOffer }) => {
                    setField("offeringKey", offeringKey);
                    setField("appleOffer", appleOffer);
                    setField("googleOffer", googleOffer);
                  }}
                />
                <div className="of-row" style={{ justifyContent: "flex-end" }}>{sectionSaveButton("app")}</div>
              </div>
            </details>

            <details className="of-hp-section of-hp-disclosure" id="of-prog-advanced" data-testid="program-advanced">
              <summary>
                {t("programsPage.secAdvanced", undefined, "Advanced")}
                {sectionDirty("advanced") ? ` · ${t("programsPage.unsaved", undefined, "unsaved changes")}` : ""}
              </summary>
              <div className="of-stack" style={{ gap: 10 }}>
                <div className="of-grid-3" style={{ gap: 10, alignItems: "start" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-edit-status">
                      {t("common.status")}
                    </label>
                    <select
                      id="of-prog-edit-status"
                      className="of-select"
                      value={form.status}
                      disabled={!canWritePrograms}
                      onChange={(e) => setField("status", e.target.value as ProgramForm["status"])}
                    >
                      {baseline?.status === "draft" && <option value="draft">{t("statusLabel.draft", undefined, "Draft")}</option>}
                      <option value="active">{t("ux.statusActive")}</option>
                      <option value="paused">{t("ux.statusPaused")}</option>
                      <option value="archived">{t("console.statusArchived", undefined, "Archived")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-edit-attribution">
                      {t("console.attributionModelLabel", undefined, "If a customer clicked several partners' links, credit")}
                    </label>
                    <select
                      id="of-prog-edit-attribution"
                      className="of-select"
                      value={form.attribution}
                      disabled={!canWritePrograms}
                      onChange={(e) => setField("attribution", e.target.value as ProgramForm["attribution"])}
                    >
                      <option value="last_touch">{t("console.attributionLastTouch", undefined, "The last partner they clicked")}</option>
                      <option value="first_touch">{t("console.attributionFirstTouch", undefined, "The first partner they clicked")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-edit-basis">
                      {t("console.commissionBasisLabel", undefined, "Pay commission on")}
                    </label>
                    <select
                      id="of-prog-edit-basis"
                      className="of-select"
                      value={form.basis}
                      disabled={!canWritePrograms}
                      onChange={(e) => setField("basis", e.target.value as ProgramForm["basis"])}
                    >
                      <option value="net_proceeds">{basisLabel("net_proceeds")}</option>
                      <option value="net_excl_tax">{basisLabel("net_excl_tax")}</option>
                      <option value="gross">{basisLabel("gross")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-edit-priority">
                      {t("console.priorityLabel", undefined, "If a link and a promo code point to different partners, credit")}
                    </label>
                    <select
                      id="of-prog-edit-priority"
                      className="of-select"
                      value={form.priority}
                      disabled={!canWritePrograms}
                      onChange={(e) => setField("priority", e.target.value as ProgramForm["priority"])}
                    >
                      <option value="coupon_wins">{priorityLabel("coupon_wins")}</option>
                      <option value="click_wins">{priorityLabel("click_wins")}</option>
                      <option value="split_50_50">{priorityLabel("split_50_50")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-prog-edit-churn">
                      {t("console.churnReattrLabel", undefined, "Days after a customer cancels before another partner can claim them (blank = never)")}
                    </label>
                    <input
                      id="of-prog-edit-churn"
                      className="of-input"
                      type="number"
                      min={1}
                      step={1}
                      inputMode="numeric"
                      placeholder={t("console.never", undefined, "Never")}
                      value={form.churnDays}
                      disabled={!canWritePrograms}
                      onChange={(e) => setField("churnDays", e.target.value)}
                      {...fieldErrorProps("churnDays", "of-prog-edit-churn-help")}
                    />
                    <span id="of-prog-edit-churn-help" className="of-hp-field-help">
                      {t("console.progChurnHelp", undefined, "Leave blank to keep the customer with their first partner forever.")}
                    </span>
                    {fieldError("churnDays")}
                  </div>
                  <div className="of-field">
                    <span className="of-label">{t("console.mlmShortLabel", undefined, "Reward partners who recruit partners")}</span>
                    <label className="of-row" style={{ gap: 6, fontSize: 12.5, cursor: canWritePrograms ? "pointer" : "default" }}>
                      <input
                        type="checkbox"
                        checked={form.mlmEnabled}
                        disabled={!canWritePrograms}
                        onChange={(e) => setField("mlmEnabled", e.target.checked)}
                      />
                      <span>{t("programsPage.mlmOn", undefined, "Turn on referral bonus")}</span>
                    </label>
                  </div>
                  {form.mlmEnabled && (
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-prog-edit-mlm-rate">
                        {t("console.mlmRateLabel", undefined, "Recruiter reward (%)")}
                      </label>
                      <div className="of-row" style={{ gap: 6, flexWrap: "nowrap" }}>
                        <PercentBpsInput
                          id="of-prog-edit-mlm-rate"
                          style={{ width: 90 }}
                          valueBps={form.mlmBps}
                          onChangeBps={(v) => setField("mlmBps", v)}
                          disabled={!canWritePrograms}
                        />
                        <select
                          className="of-select"
                          aria-label={t("console.mlmModeLabel", undefined, "Recruiter reward")}
                          value={form.mlmMode}
                          disabled={!canWritePrograms}
                          onChange={(e) => setField("mlmMode", e.target.value as ProgramForm["mlmMode"])}
                        >
                          <option value="revenue_bps">{t("console.mlmModeRevenue", undefined, "% of the order")}</option>
                          <option value="commission_share_bps">
                            {t("console.mlmModeCommission", undefined, "% of the recruited partner's commission")}
                          </option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
                <div className="of-row" style={{ justifyContent: "flex-end" }}>{sectionSaveButton("advanced")}</div>
              </div>
            </details>
          </section>

          {canWritePrograms && (
            <div
              className="of-hp-savebar"
              data-dirty={anyDirty ? "true" : "false"}
              aria-hidden={anyDirty ? undefined : true}
              role="region"
              aria-label={t("programsPage.saveBarAria", undefined, "Unsaved changes")}
              data-testid="program-savebar"
            >
              <span style={{ fontSize: 13 }} aria-live="polite">
                {anyDirty ? t("programsPage.unsavedLong", undefined, "You have unsaved changes.") : ""}
              </span>
              <div className="of-row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  tabIndex={anyDirty ? undefined : -1}
                  disabled={saving}
                  onClick={() => {
                    setForm(programToForm(selectedProgram));
                    setReward(rewardBaseline);
                  }}
                >
                  {t("programsPage.discard", undefined, "Discard")}
                </button>
                <button
                  type="button"
                  className="of-btn of-btn-sm of-btn-primary"
                  tabIndex={anyDirty ? undefined : -1}
                  disabled={saving}
                  onClick={() => void save(dirtySections, rewardDirty)}
                >
                  {saving ? t("programsPage.saving", undefined, "Saving…") : t("programsPage.saveChanges", undefined, "Save changes")}
                </button>
              </div>
            </div>
          )}

          {/* Tiers */}
          <CollapsibleCard
            id="of-card-tiers"
            testId="program-tiers-card"
            title={t("programsPage.tiersTitle", undefined, "Partner tiers")}
            summary={
              tiers.length === 0
                ? t("programsPage.tiersEmpty", undefined, "None yet. Give top partners a higher rate automatically.")
                : t("programsPage.tiersCount", { count: tiers.length, names: tiers.map((g) => g.name).join(", ") }, "{{count}} tiers: {{names}}")
            }
            open={openCard === "tiers"}
            onToggle={() => toggleCard("tiers")}
            action={
              rbac.canWriteAffiliates ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => openAdd("tiers")}>
                  <Plus size={12} aria-hidden /> {t("programsPage.add", undefined, "Add")}
                </button>
              ) : undefined
            }
          >
            {addForm === "tiers" && rbac.canWriteAffiliates && (
              <form
                className="of-hp-subform"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runLocked("add-vip-tier", async () => {
                    try {
                      await apiFetch(`/v1/programs/${selectedProgram.id}/groups`, {
                        method: "POST",
                        body: JSON.stringify({
                          name: groupName.trim(),
                          autoUpgradeMinConversions: groupMinConv,
                          autoUpgradeMinRevenueMinor: groupMinRev > 0 ? groupMinRev : null,
                          rateBps: groupRateBps,
                        }),
                      });
                      setGroupName("");
                      setAddForm(null);
                      qc.invalidateQueries({ queryKey: ["aff-groups"] });
                      qc.invalidateQueries({ queryKey: ["comm-rules"] });
                      notify(t("console.tierCreated", undefined, "Partner tier created."));
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("programsPage.addFailed", undefined, "Couldn't add it. Please try again."), "error");
                    }
                  });
                }}
              >
                <div className="of-grid-4" style={{ gap: 8, alignItems: "start" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-tiers-first">
                      {t("console.tierNameLabel", undefined, "Tier name")}
                    </label>
                    <input
                      id="of-add-tiers-first"
                      className="of-input"
                      placeholder={t("programsPage.tierNamePlaceholder", undefined, "e.g. Gold")}
                      value={groupName}
                      maxLength={80}
                      onChange={(e) => setGroupName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-tier-rate">
                      {t("console.tierRateLabel", undefined, "Tier commission (%)")}
                    </label>
                    <PercentBpsInput id="of-add-tier-rate" valueBps={groupRateBps} onChangeBps={setGroupRateBps} />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-tier-orders">
                      {t("console.tierMinOrdersLabel", undefined, "Orders needed to move up")}
                    </label>
                    <input
                      id="of-add-tier-orders"
                      className="of-input"
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={groupMinConv}
                      onChange={(e) => setGroupMinConv(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-tier-revenue">
                      {t("console.tierMinRevenueLabel", { currency: selectedProgram.currency }, "…or revenue needed to move up ({{currency}})")}
                    </label>
                    <CurrencyAmountInput
                      id="of-add-tier-revenue"
                      valueMinor={groupMinRev}
                      currency={selectedProgram.currency}
                      onChangeMinor={setGroupMinRev}
                      minMinor={0}
                      aria-describedby="of-add-tier-revenue-help"
                    />
                    <span id="of-add-tier-revenue-help" className="of-hp-field-help">
                      {t("programsPage.tierRevenueHelp", undefined, "Leave at 0 to promote by orders only.")}
                    </span>
                  </div>
                </div>
                <div className="of-row" style={{ gap: 8 }}>
                  <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("add-vip-tier")}>
                    {t("console.addTier", undefined, "Add tier")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setAddForm(null)}>
                    {t("common.cancel")}
                  </button>
                </div>
              </form>
            )}
            {tiers.length > 0 && (
              <ul className="of-hp-rowlist">
                {tiers.map((g) => (
                  <li key={g.id}>
                    <strong>{g.name}</strong>
                    <span className="of-row" style={{ gap: 8 }}>
                      <span className="of-muted">
                        {g.auto_upgrade_min_revenue_minor
                          ? t(
                              "console.tierRule",
                              {
                                orders: g.auto_upgrade_min_conversions ?? "—",
                                revenue: formatMoney(g.auto_upgrade_min_revenue_minor ?? 0, selectedProgram.currency),
                              },
                              "Promoted at {{orders}} orders or {{revenue}} in sales",
                            )
                          : t("programsPage.tierRuleOrders", { orders: g.auto_upgrade_min_conversions ?? "—" }, "Promoted at {{orders}} orders")}
                      </span>
                      <TierHoldInput
                        programId={selectedProgram.id}
                        group={g}
                        programHoldDays={selectedProgram.hold_window_days ?? 30}
                        disabled={!canWritePrograms}
                        notify={notify}
                      />
                      {canWritePrograms && (
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          style={{ padding: "2px 6px" }}
                          aria-label={t("console.deleteTierLabel", { name: g.name }, "Delete tier {{name}}")}
                          disabled={isLocked(`del-group-${g.id}`)}
                          onClick={() =>
                            void runLocked(`del-group-${g.id}`, async () => {
                              if (!window.confirm(t("confirm.deleteGroup"))) return;
                              await apiFetch(`/v1/programs/${selectedProgram.id}/groups/${g.id}`, { method: "DELETE" });
                              qc.invalidateQueries({ queryKey: ["aff-groups"] });
                              qc.invalidateQueries({ queryKey: ["comm-rules"] });
                              notify(t("console.tierDeleted", { name: g.name }, "Tier “{{name}}” deleted."));
                            })
                          }
                        >
                          <Trash2 size={11} aria-hidden />
                        </button>
                      )}
                    </span>
                    <TierPolicyControls programId={selectedProgram.id} group={g} disabled={!canWritePrograms} notify={notify} />
                  </li>
                ))}
              </ul>
            )}
            {tiers.length > 0 && rbac.canWriteAffiliates && (
              <div>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  disabled={isLocked("auto-upgrade-tiers")}
                  onClick={() =>
                    void runLocked("auto-upgrade-tiers", async () => {
                      const res = await apiFetch<{ upgradedCount: number }>(`/v1/programs/${selectedProgram.id}/auto-upgrade-tiers`, {
                        method: "POST",
                      });
                      qc.invalidateQueries({ queryKey: ["affiliates"] });
                      notify(t("console.tierCheckDone", { count: res.upgradedCount }, "Tier check done: {{count}} {{count|partner|partners}} moved up."));
                    })
                  }
                >
                  {t("console.checkTierUpgrades", undefined, "Move qualifying partners up now")}
                </button>
              </div>
            )}
          </CollapsibleCard>

          {/* Special rates */}
          <CollapsibleCard
            id="of-card-rates"
            testId="program-rates-card"
            title={t("programsPage.ratesTitle", undefined, "Special rates")}
            summary={
              specialRules.length === 0
                ? t("programsPage.ratesEmpty", undefined, "None. Pay a different rate for one plan, tier or partner.")
                : t("programsPage.ratesCount", { count: specialRules.length }, "{{count}} {{count|special rate|special rates}}")
            }
            open={openCard === "rates"}
            onToggle={() => toggleCard("rates")}
            action={
              canWritePrograms ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => openAdd("rates")}>
                  <Plus size={12} aria-hidden /> {t("programsPage.add", undefined, "Add")}
                </button>
              ) : undefined
            }
          >
            {addForm === "rates" && canWritePrograms && (
              <form
                className="of-hp-subform"
                onSubmit={(e) => {
                  e.preventDefault();
                  const limitsError = commissionLimitsError(ruleLimits, ruleLimitContext, t);
                  if (limitsError) {
                    notify(limitsError, "error");
                    document.getElementById("of-add-rate-later-after")?.focus();
                    return;
                  }
                  void runLocked("add-comm-rule", async () => {
                    try {
                      await apiFetch(`/v1/programs/${selectedProgram.id}/commission-rules`, {
                        method: "POST",
                        body: JSON.stringify({
                          scopeType: ruleScope,
                          scopeTargetId: ruleScope === "program_default" ? null : ruleTarget.trim(),
                          calcType: ruleCalcType,
                          initialRateBps: ruleCalcType !== "flat" ? ruleRateBps : 0,
                          renewalRateBps: ruleCalcType !== "flat" ? ruleRenewalBps : 0,
                          flatAmountMinor: ruleCalcType !== "percentage" ? ruleFlatMinor : 0,
                          maxCommissionPerCustomerMinor: ruleMaxCustomerMinor > 0 ? ruleMaxCustomerMinor : null,
                          recurrenceMode: ruleRecurrence,
                          ...commissionCapBody({ recurrence: ruleRecurrence, capUnit: ruleCapUnit, capCount: ruleCapMonths }),
                          ...commissionLimitsBody(ruleLimits, ruleLimitContext),
                        }),
                      });
                      setRuleTarget("");
                      setRuleLimits(NO_COMMISSION_LIMITS);
                      setAddForm(null);
                      qc.invalidateQueries({ queryKey: ["comm-rules"] });
                      notify(t("console.ruleSaved", undefined, "Rate rule saved."));
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("programsPage.addFailed", undefined, "Couldn't add it. Please try again."), "error");
                    }
                  });
                }}
              >
                <div className="of-grid-3" style={{ gap: 8, alignItems: "start" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-rates-first">
                      {t("console.ruleAppliesTo", undefined, "Rule applies to")}
                    </label>
                    <select
                      id="of-add-rates-first"
                      className="of-select"
                      value={ruleScope}
                      onChange={(e) => {
                        const next = e.target.value as typeof ruleScope;
                        setRuleScope(next);
                        if (next === "group") setRuleTarget(tiers[0]?.id ?? "");
                        else if (next === "affiliate_override") setRuleTarget(partnersForRulesQuery.data?.data?.[0]?.id ?? "");
                        else setRuleTarget("");
                      }}
                    >
                      <option value="sku">{scopeLabel("sku")}</option>
                      <option value="group">{scopeLabel("group")}</option>
                      <option value="affiliate_override">{scopeLabel("affiliate_override")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-rate-target">
                      {t("console.ruleTarget", undefined, "Which one")}
                    </label>
                    {ruleScope === "group" ? (
                      <select id="of-add-rate-target" className="of-select" value={ruleTarget} onChange={(e) => setRuleTarget(e.target.value)} required>
                        <option value="">{t("console.selectTier", undefined, "Choose a tier…")}</option>
                        {tiers.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    ) : ruleScope === "affiliate_override" ? (
                      <select id="of-add-rate-target" className="of-select" value={ruleTarget} onChange={(e) => setRuleTarget(e.target.value)} required>
                        <option value="">{t("console.selectPartner", undefined, "Choose a partner…")}</option>
                        {(partnersForRulesQuery.data?.data ?? []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.display_name} (@{a.referral_handle})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        id="of-add-rate-target"
                        className="of-input"
                        placeholder={t("programsPage.skuPlaceholder", undefined, "Plan or product ID from your store")}
                        value={ruleTarget}
                        onChange={(e) => setRuleTarget(e.target.value)}
                        required
                      />
                    )}
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-rate-calc">
                      {t("console.ruleTypeLabel", undefined, "How the commission is calculated")}
                    </label>
                    <select
                      id="of-add-rate-calc"
                      className="of-select"
                      value={ruleCalcType}
                      onChange={(e) => setRuleCalcType(e.target.value as typeof ruleCalcType)}
                    >
                      <option value="percentage">{t("console.ruleTypePercent", undefined, "Percentage (%)")}</option>
                      <option value="flat">{t("console.ruleTypeFlat", { currency: selectedProgram.currency }, "Fixed amount ({{currency}})")}</option>
                      <option value="hybrid">{t("console.ruleTypeHybrid", undefined, "Percentage + fixed amount")}</option>
                    </select>
                  </div>
                  {ruleCalcType !== "flat" && (
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-add-rate-initial">
                        {t("programsPage.rateLabel", undefined, "Rate (%)")}
                      </label>
                      <PercentBpsInput
                        id="of-add-rate-initial"
                        valueBps={ruleRateBps}
                        onChangeBps={(next) => {
                          setRuleRateBps(next);
                          setRuleRenewalBps(next);
                        }}
                      />
                    </div>
                  )}
                  {ruleCalcType !== "percentage" && (
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-add-rate-flat">
                        {t("console.ruleFlatAmount", { currency: selectedProgram.currency }, "Fixed amount ({{currency}})")}
                      </label>
                      <CurrencyAmountInput
                        id="of-add-rate-flat"
                        valueMinor={ruleFlatMinor}
                        currency={selectedProgram.currency}
                        onChangeMinor={setRuleFlatMinor}
                        minMinor={0}
                      />
                    </div>
                  )}
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-rate-recurrence">
                      {t("programsPage.durationLabel", undefined, "Paid on")}
                    </label>
                    <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                      <select
                        style={{ flex: "1 1 100%" }}
                        id="of-add-rate-recurrence"
                        className="of-select"
                        value={ruleRecurrence}
                        onChange={(e) => setRuleRecurrence(e.target.value as typeof ruleRecurrence)}
                      >
                        <option value="recurring_lifetime">{t("console.ruleRecurLifetime", undefined, "Every payment, forever")}</option>
                        <option value="recurring_capped">{t("programsPage.recurLimited", undefined, "Payments for a limited time")}</option>
                        <option value="one_time">{t("console.ruleRecurOnce", undefined, "First payment only")}</option>
                      </select>
                      {ruleRecurrence === "recurring_capped" && (
                        <input
                          className="of-input"
                          style={{ width: 80 }}
                          type="number"
                          min={1}
                          value={ruleCapMonths}
                          onChange={(e) => setRuleCapMonths(Math.max(1, Math.round(Number(e.target.value) || 1)))}
                          aria-label={
                            ruleCapUnit === "payments"
                              ? t("programsPage.capPaymentsAria", undefined, "Number of payments")
                              : t("console.ruleCapMonths", undefined, "Number of months")
                          }
                        />
                      )}
                      {ruleRecurrence === "recurring_capped" && (
                        <select
                          className="of-select"
                          style={{ width: "auto" }}
                          value={ruleCapUnit}
                          aria-label={t("programsPage.capUnitLabel", undefined, "Count the limit in")}
                          onChange={(e) => setRuleCapUnit(e.target.value as "months" | "payments")}
                        >
                          <option value="months">{t("programsPage.capUnitMonths", undefined, "months")}</option>
                          <option value="payments">{t("programsPage.capUnitPayments", undefined, "payments")}</option>
                        </select>
                      )}
                    </div>
                  </div>
                </div>
                <details className="of-hp-disclosure">
                  <summary style={{ fontSize: 12.5 }}>{t("programsPage.moreOptions", undefined, "More options")}</summary>
                  <div className="of-grid-3" style={{ gap: 8 }}>
                    {ruleCalcType !== "flat" && (
                      <div className="of-field">
                        <label className="of-label" htmlFor="of-add-rate-renewal">
                          {t("console.ruleRenewalRate", undefined, "Renewals (%)")}
                        </label>
                        <PercentBpsInput id="of-add-rate-renewal" valueBps={ruleRenewalBps} onChangeBps={setRuleRenewalBps} />
                      </div>
                    )}
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-add-rate-cap">
                        {t("console.ruleCapAmount", { currency: selectedProgram.currency }, "Maximum per customer ({{currency}})")}
                      </label>
                      <CurrencyAmountInput
                        id="of-add-rate-cap"
                        valueMinor={ruleMaxCustomerMinor}
                        currency={selectedProgram.currency}
                        onChangeMinor={setRuleMaxCustomerMinor}
                        minMinor={0}
                      />
                    </div>
                  </div>
                  <CommissionLimitFields
                    idPrefix="of-add-rate"
                    value={ruleLimits}
                    onChange={setRuleLimits}
                    context={ruleLimitContext}
                    currency={selectedProgram.currency}
                    t={t}
                  />
                </details>
                <div className="of-row" style={{ gap: 8 }}>
                  <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("add-comm-rule")}>
                    {t("console.addRule", undefined, "Add rule")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setAddForm(null)}>
                    {t("common.cancel")}
                  </button>
                </div>
              </form>
            )}
            {specialRules.length > 0 && (
              <ul className="of-hp-rowlist">
                {specialRules.map((r) => {
                  const rateLabel =
                    r.calc_type === "flat"
                      ? formatMoney(r.flat_amount_minor ?? 0, selectedProgram.currency)
                      : r.calc_type === "hybrid"
                        ? `${r.initial_rate_bps / 100}% + ${formatMoney(r.flat_amount_minor ?? 0, selectedProgram.currency)}`
                        : r.renewal_rate_bps != null && r.renewal_rate_bps !== r.initial_rate_bps
                          ? t(
                              "console.ruleRateSplit",
                              { first: r.initial_rate_bps / 100, renewal: r.renewal_rate_bps / 100 },
                              "{{first}}% first payment, {{renewal}}% renewals",
                            )
                          : `${r.initial_rate_bps / 100}%`;
                  const recLabel =
                    r.recurrence_mode === "one_time"
                      ? t("console.ruleRecurOnce", undefined, "First payment only")
                      : r.recurrence_mode === "recurring_capped"
                        ? r.max_recurring_days
                          ? withExactDays(
                              t("console.ruleRecurMonths", { months: capDaysToMonths(r.max_recurring_days) }, "for {{months}} months"),
                              r.max_recurring_days,
                              t,
                            ) +
                            (r.max_recurring_payments
                              ? ` · ${t("programsPage.ruleRecurPayments", { payments: r.max_recurring_payments }, "for {{payments}} payments")}`
                              : "")
                          : t("programsPage.ruleRecurPayments", { payments: r.max_recurring_payments ?? 12 }, "for {{payments}} payments")
                        : t("console.ruleRecurLifetime", undefined, "Every payment, forever");
                  const targetName =
                    r.scope_type === "group"
                      ? ((groupsQuery.data?.data ?? []).find((g) => g.id === r.scope_target_id)?.name ?? r.scope_target_id ?? "")
                      : r.scope_type === "affiliate_override"
                        ? ((partnersForRulesQuery.data?.data ?? []).find((a) => a.id === r.scope_target_id)?.display_name ?? r.scope_target_id ?? "")
                        : (r.scope_target_id ?? parseCountries(r.country_codes_json).join(", "));
                  const limitLabels = commissionLimitLabels(
                    commissionLimitsOf(r),
                    { calcType: r.calc_type ?? "percentage", recurrence: r.recurrence_mode, capMonths: null },
                    (minor) => formatMoney(minor, selectedProgram.currency),
                    t,
                  );
                  const isActive = r.active !== 0;
                  return (
                    <li key={r.id} style={{ opacity: isActive ? 1 : 0.7 }}>
                      <span>
                        <strong>
                          {scopeLabel(r.scope_type)}
                          {targetName ? `: ${targetName}` : ""}
                        </strong>{" "}
                        <span className="of-muted">
                          {[rateLabel, recLabel, ...limitLabels].join(" · ")}
                          {isActive ? "" : ` · ${t("ux.statusPaused")}`}
                        </span>
                      </span>
                      {canWritePrograms && (
                        <span className="of-row" style={{ gap: 6 }}>
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            disabled={isLocked(`toggle-rule-${r.id}`)}
                            onClick={() =>
                              void runLocked(`toggle-rule-${r.id}`, async () => {
                                await apiFetch(`/v1/programs/${selectedProgram.id}/commission-rules/${r.id}`, {
                                  method: "PATCH",
                                  body: JSON.stringify({ active: !isActive }),
                                });
                                qc.invalidateQueries({ queryKey: ["comm-rules"] });
                                notify(isActive ? t("console.rulePaused", undefined, "Rule paused.") : t("console.ruleEnabled", undefined, "Rule turned on."));
                              })
                            }
                          >
                            {isActive ? t("console.pause", undefined, "Pause") : t("console.enable", undefined, "Turn on")}
                          </button>
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            style={{ padding: "2px 6px" }}
                            disabled={isLocked(`del-rule-${r.id}`)}
                            aria-label={t("console.deleteRuleLabel", { name: targetName || scopeLabel(r.scope_type) }, "Delete rule for {{name}}")}
                            onClick={() =>
                              void runLocked(`del-rule-${r.id}`, async () => {
                                if (!window.confirm(t("confirm.deleteCommissionRule"))) return;
                                await apiFetch(`/v1/programs/${selectedProgram.id}/commission-rules/${r.id}`, { method: "DELETE" });
                                qc.invalidateQueries({ queryKey: ["comm-rules"] });
                              })
                            }
                          >
                            <Trash2 size={11} aria-hidden />
                          </button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CollapsibleCard>

          {/* Milestone bonuses */}
          <CollapsibleCard
            id="of-card-bonuses"
            testId="program-bonuses-card"
            title={t("programsPage.bonusesTitle", undefined, "Milestone bonuses")}
            summary={
              (bonusesQuery.data?.data ?? []).length === 0
                ? t("programsPage.bonusesEmpty", undefined, "None. Pay a one-off bonus when a partner hits a goal.")
                : t(
                    "programsPage.bonusesCount",
                    { count: (bonusesQuery.data?.data ?? []).length, names: (bonusesQuery.data?.data ?? []).map((b) => b.name).join(", ") },
                    "{{count}} bonuses: {{names}}",
                  )
            }
            open={openCard === "bonuses"}
            onToggle={() => toggleCard("bonuses")}
            action={
              canWritePrograms ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => openAdd("bonuses")}>
                  <Plus size={12} aria-hidden /> {t("programsPage.add", undefined, "Add")}
                </button>
              ) : undefined
            }
          >
            {addForm === "bonuses" && canWritePrograms && (
              <form
                className="of-hp-subform"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runLocked("add-milestone-bonus", async () => {
                    try {
                      await apiFetch(`/v1/programs/${selectedProgram.id}/bonuses`, {
                        method: "POST",
                        body: JSON.stringify({
                          name: bonusName.trim(),
                          metric: bonusMetric,
                          thresholdValue: bonusMetric === "revenue_minor" ? bonusRevenueMinorThreshold : bonusOrdersThreshold,
                          windowType: bonusWindowType,
                          windowDays: bonusWindowType === "first_n_days" ? 30 : undefined,
                          bonusAmountMinor: bonusReward,
                        }),
                      });
                      setBonusName("");
                      setAddForm(null);
                      qc.invalidateQueries({ queryKey: ["bonuses"] });
                      notify(t("console.milestoneAdded", undefined, "Milestone bonus added."));
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("programsPage.addFailed", undefined, "Couldn't add it. Please try again."), "error");
                    }
                  });
                }}
              >
                <div className="of-grid-3" style={{ gap: 8, alignItems: "start" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-bonuses-first">
                      {t("console.milestoneNameLabel", undefined, "Bonus name")}
                    </label>
                    <input
                      id="of-add-bonuses-first"
                      className="of-input"
                      placeholder={t("console.milestoneNamePlaceholder", undefined, "Bonus name, e.g. 5 sales bonus")}
                      value={bonusName}
                      onChange={(e) => setBonusName(e.target.value)}
                      required
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-bonus-metric">
                      {t("console.milestoneMetricLabel", undefined, "Bonus is based on")}
                    </label>
                    <select
                      id="of-add-bonus-metric"
                      className="of-select"
                      value={bonusMetric}
                      onChange={(e) => setBonusMetric(e.target.value as typeof bonusMetric)}
                    >
                      <option value="conversions_count">{t("console.milestoneMetricOrders", undefined, "Number of paid orders")}</option>
                      <option value="revenue_minor">{t("console.milestoneMetricRevenue", { currency: selectedProgram.currency }, "Revenue ({{currency}})")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-bonus-window">
                      {t("console.milestoneWindowLabel", undefined, "Counted over")}
                    </label>
                    <select
                      id="of-add-bonus-window"
                      className="of-select"
                      value={bonusWindowType}
                      onChange={(e) => setBonusWindowType(e.target.value as typeof bonusWindowType)}
                    >
                      <option value="calendar_month">{t("console.milestoneWindowMonth", undefined, "Each calendar month")}</option>
                      <option value="first_n_days">{t("console.milestoneWindowFirst30", undefined, "A partner's first 30 days")}</option>
                      <option value="lifetime">{t("console.milestoneWindowLifetime", undefined, "All time")}</option>
                    </select>
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-bonus-threshold">
                      {bonusMetric === "revenue_minor"
                        ? t("console.milestoneRevenueTarget", { currency: selectedProgram.currency }, "Revenue target ({{currency}})")
                        : t("console.milestoneOrderTarget", undefined, "Orders needed")}
                    </label>
                    {bonusMetric === "revenue_minor" ? (
                      <CurrencyAmountInput
                        id="of-add-bonus-threshold"
                        valueMinor={bonusRevenueMinorThreshold}
                        currency={selectedProgram.currency}
                        onChangeMinor={setBonusRevenueMinorThreshold}
                        minMinor={1}
                      />
                    ) : (
                      <input
                        id="of-add-bonus-threshold"
                        className="of-input"
                        type="number"
                        min={1}
                        step={1}
                        value={bonusOrdersThreshold}
                        onChange={(e) => setBonusOrdersThreshold(Math.max(1, Math.round(Number(e.target.value) || 1)))}
                      />
                    )}
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-bonus-reward">
                      {t("console.milestoneReward", { currency: selectedProgram.currency }, "Bonus amount ({{currency}})")}
                    </label>
                    <CurrencyAmountInput
                      id="of-add-bonus-reward"
                      valueMinor={bonusReward}
                      currency={selectedProgram.currency}
                      onChangeMinor={setBonusReward}
                      minMinor={0}
                    />
                  </div>
                </div>
                <div className="of-row" style={{ gap: 8 }}>
                  <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("add-milestone-bonus")}>
                    {t("console.addMilestone", undefined, "Add bonus")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setAddForm(null)}>
                    {t("common.cancel")}
                  </button>
                </div>
              </form>
            )}
            {(bonusesQuery.data?.data ?? []).length > 0 && (
              <ul className="of-hp-rowlist">
                {(bonusesQuery.data?.data ?? []).map((b) => (
                  <li key={b.id}>
                    <span>
                      <strong>{b.name}</strong>{" "}
                      <span className="of-muted">+{formatMoney(b.bonus_amount_minor, selectedProgram.currency)}</span>
                    </span>
                    {canWritePrograms && (
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        style={{ padding: "2px 6px" }}
                        disabled={isLocked(`del-bonus-${b.id}`)}
                        aria-label={t("console.deleteMilestoneLabel", { name: b.name }, "Delete bonus {{name}}")}
                        onClick={() =>
                          void runLocked(`del-bonus-${b.id}`, async () => {
                            if (!window.confirm(t("confirm.deleteBonus"))) return;
                            await apiFetch(`/v1/programs/${selectedProgram.id}/bonuses/${b.id}`, { method: "DELETE" });
                            qc.invalidateQueries({ queryKey: ["bonuses"] });
                            notify(t("console.milestoneRemoved", undefined, "Milestone bonus removed."));
                          })
                        }
                      >
                        <Trash2 size={11} aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleCard>

          <ApplicationReviewSettings programId={selectedProgram.id} canWrite={canWritePrograms} notify={notify} />
          <LandingPageEditor
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            programId={selectedProgram.id}
            canWrite={canWritePrograms}
            notify={notify}
            previewUrl={`/portal?program=${encodeURIComponent(selectedProgram.id)}`}
            onPreview={previewSignup}
          />
          <TrademarkMonitorCard
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            programId={selectedProgram.id}
            canWrite={canWritePrograms}
            notify={notify}
            renderPartnerLink={(affiliateId, label) => (
              <ConsoleLink to={{ section: "partners", partnerId: affiliateId }}>{label}</ConsoleLink>
            )}
          />

          {/* Partner rules (guardrails) */}
          <CollapsibleCard
            id="of-card-guard"
            testId="program-guardrails-card"
            title={t("programsPage.guardTitle", undefined, "Partner rules and customer discount")}
            summary={
              guardrailsQuery.isLoading
                ? t("common.loading")
                : !guardrailsQuery.data?.data
                  ? t("programsPage.guardDefaults", undefined, "Using defaults. Block coupon sites, add signup questions or show a discount.")
                  : t(
                      "programsPage.guardSummary",
                      { blocked: guardCount.blocked, questions: guardCount.questions, discount: buyerLabel || "—" },
                      "{{blocked}} blocked · {{questions}} signup questions · Customer discount: {{discount}}",
                    )
            }
            open={openCard === "guard"}
            onToggle={() => toggleCard("guard")}
            action={
              canWritePrograms ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => openAdd("guard")}>
                  {t("programsPage.edit", undefined, "Edit")}
                </button>
              ) : undefined
            }
          >
            <form
              className="of-stack"
              style={{ gap: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!canWritePrograms) return;
                void runLocked("save-guardrails", async () => {
                  try {
                    const g = guardrailsQuery.data?.data;
                    const existingFields: Array<{ key?: string; label?: string; required?: boolean }> = (() => {
                      try {
                        const raw = g?.custom_signup_fields_json;
                        return raw ? JSON.parse(raw) : [];
                      } catch {
                        return [];
                      }
                    })();
                    const customSignupFields = customQuestions
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean)
                      .map((rawToken) => {
                        const explicitReq = rawToken.endsWith("*");
                        const cleanLabel = explicitReq ? rawToken.slice(0, -1).trim() : rawToken;
                        const prev = existingFields.find((ef) => ef.label && ef.label.trim().toLowerCase() === cleanLabel.toLowerCase());
                        return {
                          key:
                            prev?.key ||
                            cleanLabel
                              .toLowerCase()
                              .replace(/[^a-z0-9]+/g, "_")
                              .replace(/^_|_$/g, ""),
                          label: cleanLabel,
                          required: explicitReq ? true : Boolean(prev?.required),
                        };
                      });
                    const payload: Record<string, unknown> = {
                      blockedUtmTerms: blockedTerms.split(",").map((s) => s.trim()).filter(Boolean),
                      blockedReferrers: blockedRefs.split(",").map((s) => s.trim()).filter(Boolean),
                      housePromoCodes: housePromos.split(",").map((s) => s.trim()).filter(Boolean),
                      buyerDiscountLabel: buyerLabel,
                      customSignupFields,
                      allowHousePromoStacking: allowStacking,
                      prohibitPaidSocialAds: prohibitPaidSocial,
                      autoIssueCouponOnApprove,
                    };
                    await apiFetch(`/v1/programs/${selectedProgram.id}/guardrails`, { method: "PUT", body: JSON.stringify(payload) });
                    qc.invalidateQueries({ queryKey: ["guardrails"] });
                    notify(t("console.guardrailsSaved", undefined, "Partner rules saved."));
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t("console.guardrailsSaveFailed", undefined, "Couldn't save partner rules"), "error");
                  }
                });
              }}
            >
              <div className="of-grid-2" style={{ gap: 10 }}>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-add-guard-first">
                    {t("console.buyerLabelLabel", undefined, "Discount shown to referred customers, e.g. 20% off")}
                  </label>
                  <input
                    id="of-add-guard-first"
                    className="of-input"
                    placeholder={t("programsPage.buyerLabelPlaceholder", undefined, "e.g. 20% off your first order")}
                    value={buyerLabel}
                    disabled={!canWritePrograms}
                    onChange={(e) => setBuyerLabel(e.target.value)}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-guard-questions">
                    {t("console.signupQuestionsLabel", undefined, "Extra questions on the partner signup form (comma-separated, add * to make one required)")}
                  </label>
                  <input
                    id="of-guard-questions"
                    className="of-input"
                    placeholder={t("console.signupQuestionsPlaceholder", undefined, "Main social channel*, Audience size")}
                    value={customQuestions}
                    disabled={!canWritePrograms}
                    onChange={(e) => setCustomQuestions(e.target.value)}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-guard-refs">
                    {t("console.blockedRefsLabel", undefined, "Don't credit visits from these coupon sites (comma-separated)")}
                  </label>
                  <input
                    id="of-guard-refs"
                    className="of-input"
                    placeholder={t("programsPage.blockedRefsPlaceholder", undefined, "e.g. a coupon site's domain")}
                    value={blockedRefs}
                    disabled={!canWritePrograms}
                    onChange={(e) => setBlockedRefs(e.target.value)}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-guard-promos">
                    {t("console.housePromosLabel", undefined, "Your own sale codes: partners can't claim them and never earn commission on them (comma-separated)")}
                  </label>
                  <input
                    id="of-guard-promos"
                    className="of-input"
                    placeholder={t("programsPage.housePromosPlaceholder", undefined, "e.g. BLACKFRIDAY, WELCOME10")}
                    value={housePromos}
                    disabled={!canWritePrograms}
                    onChange={(e) => setHousePromos(e.target.value)}
                  />
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-guard-terms">
                    {t("console.blockedTermsLabel", undefined, "Don't credit clicks from paid search ads on these brand words (comma-separated)")}
                  </label>
                  <input
                    id="of-guard-terms"
                    className="of-input"
                    placeholder={t("programsPage.blockedTermsPlaceholder", undefined, "e.g. your brand name")}
                    value={blockedTerms}
                    disabled={!canWritePrograms}
                    onChange={(e) => setBlockedTerms(e.target.value)}
                  />
                </div>
              </div>
              <div className="of-stack" style={{ gap: 6 }}>
                {(
                  [
                    [allowStacking, setAllowStacking, t("console.allowStackingLabel", undefined, "Let customers use your own sale codes (e.g. BLACKFRIDAY) and still credit the partner")],
                    [autoIssueCouponOnApprove, setAutoIssueCouponOnApprove, t("gapWins.tplCoupons", undefined, "Give each approved partner their own promo code")],
                    [
                      prohibitPaidSocial,
                      setProhibitPaidSocial,
                      t(
                        "gapWins.guardPaidSocial",
                        undefined,
                        "Partners may not run paid social ads (Meta, TikTok, X, LinkedIn, Reddit, Snapchat, Pinterest): hold those orders for review",
                      ),
                    ],
                  ] as Array<[boolean, (v: boolean) => void, string]>
                ).map(([checked, setChecked, label]) => (
                  <label key={label} className="of-row" style={{ gap: 6, cursor: canWritePrograms ? "pointer" : "default", fontSize: 12.5 }}>
                    <input type="checkbox" checked={checked} disabled={!canWritePrograms} onChange={(e) => setChecked(e.target.checked)} />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              {canWritePrograms && (
                <div>
                  <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("save-guardrails")}>
                    {t("console.saveGuardrails", undefined, "Save partner rules")}
                  </button>
                </div>
              )}
            </form>
          </CollapsibleCard>

          {/* Partner agreements (signed, versioned) */}
          <CollapsibleCard
            id="of-card-contracts"
            testId="program-contracts-card"
            title={t("programsPage.contractsTitle", undefined, "Signed partner agreements")}
            summary={
              (contractsQuery.data?.data ?? []).length === 0
                ? t("programsPage.contractsEmpty", undefined, "None. Ask partners to sign an agreement before they're paid.")
                : t(
                    "programsPage.contractsCount",
                    { count: (contractsQuery.data?.data ?? []).length, names: (contractsQuery.data?.data ?? []).map((c) => c.title).join(", ") },
                    "{{count}} agreements: {{names}}",
                  )
            }
            open={openCard === "contracts"}
            onToggle={() => toggleCard("contracts")}
            action={
              rbac.canWriteAffiliates ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => openAdd("contracts")}>
                  <Plus size={12} aria-hidden /> {t("programsPage.add", undefined, "Add")}
                </button>
              ) : undefined
            }
          >
            {addForm === "contracts" && rbac.canWriteAffiliates && (
              <form
                className="of-hp-subform"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runLocked("publish-contract", async () => {
                    try {
                      await apiFetch(`/v1/programs/${selectedProgram.id}/contracts`, {
                        method: "POST",
                        body: JSON.stringify({
                          title: contractTitle.trim(),
                          scopeType: contractScope,
                          scopeTargetId: contractScope === "program" ? null : contractScopeTargetId || null,
                          summaryNote: contractSummary.trim() || undefined,
                          bodyMarkdown: contractBody,
                          requireAcceptanceBeforePayout: contractRequireBeforePayout,
                        }),
                      });
                      qc.invalidateQueries({ queryKey: ["program-contracts"] });
                      notify(t("console.contractPublished", { title: contractTitle }, "Published \"{{title}}\"."));
                      setContractTitle("");
                      setContractSummary("");
                      setContractBody("");
                      setAddForm(null);
                    } catch (err) {
                      notify(err instanceof Error ? err.message : t("console.contractPublishFailed", undefined, "Couldn't publish the agreement"), "error");
                    }
                  });
                }}
              >
                <div className="of-grid-3" style={{ gap: 8, alignItems: "start" }}>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-contracts-first">
                      {t("console.contractTitleLabel", undefined, "Agreement title")}
                    </label>
                    <input
                      id="of-add-contracts-first"
                      className="of-input"
                      placeholder={t("programsPage.contractTitlePlaceholder", undefined, "e.g. Partner agreement")}
                      value={contractTitle}
                      onChange={(e) => setContractTitle(e.target.value)}
                      required
                    />
                  </div>
                  <div className="of-field">
                    <label className="of-label" htmlFor="of-add-contract-scope">
                      {t("console.contractScopeLabel", undefined, "Who must sign")}
                    </label>
                    <select
                      id="of-add-contract-scope"
                      className="of-select"
                      value={contractScope}
                      onChange={(e) => {
                        const next = e.target.value as typeof contractScope;
                        setContractScope(next);
                        if (next === "group") setContractScopeTargetId(tiers[0]?.id ?? "");
                        else if (next === "affiliate") setContractScopeTargetId(partnersForRulesQuery.data?.data?.[0]?.id ?? "");
                        else setContractScopeTargetId("");
                      }}
                    >
                      <option value="program">{t("console.contractScopeProgram", undefined, "All partners")}</option>
                      <option value="group">{t("console.contractScopeTier", undefined, "Partners in one tier")}</option>
                      <option value="affiliate">{t("console.contractScopePartner", undefined, "One partner")}</option>
                    </select>
                  </div>
                  {contractScope === "group" ? (
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-add-contract-target">
                        {t("console.selectTier", undefined, "Choose a tier…")}
                      </label>
                      <select id="of-add-contract-target" className="of-select" value={contractScopeTargetId} onChange={(e) => setContractScopeTargetId(e.target.value)} required>
                        <option value="">{t("console.selectTier", undefined, "Choose a tier…")}</option>
                        {tiers.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : contractScope === "affiliate" ? (
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-add-contract-target">
                        {t("console.selectPartner", undefined, "Choose a partner…")}
                      </label>
                      <select id="of-add-contract-target" className="of-select" value={contractScopeTargetId} onChange={(e) => setContractScopeTargetId(e.target.value)} required>
                        <option value="">{t("console.selectPartner", undefined, "Choose a partner…")}</option>
                        {(partnersForRulesQuery.data?.data ?? []).map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.display_name} (@{a.referral_handle})
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div className="of-field">
                      <label className="of-label" htmlFor="of-add-contract-summary">
                        {t("console.contractSummaryLabel", undefined, "What changed (optional)")}
                      </label>
                      <input
                        id="of-add-contract-summary"
                        className="of-input"
                        value={contractSummary}
                        onChange={(e) => setContractSummary(e.target.value)}
                      />
                    </div>
                  )}
                </div>
                <div className="of-field">
                  <label className="of-label" htmlFor="of-add-contract-body">
                    {t("console.contractBodyLabel", undefined, "Agreement text")}
                  </label>
                  <textarea
                    id="of-add-contract-body"
                    className="of-textarea"
                    rows={4}
                    placeholder={t("programsPage.contractBodyPlaceholder", undefined, "Paste or write your agreement. Markdown is supported.")}
                    value={contractBody}
                    onChange={(e) => setContractBody(e.target.value)}
                    required
                  />
                </div>
                <label className="of-row" style={{ gap: 6, fontSize: 12.5, cursor: "pointer" }}>
                  <input type="checkbox" checked={contractRequireBeforePayout} onChange={(e) => setContractRequireBeforePayout(e.target.checked)} />
                  <span>{t("console.contractRequireSign", undefined, "Partners must sign before they can be paid")}</span>
                </label>
                <div className="of-row" style={{ gap: 8 }}>
                  <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("publish-contract")}>
                    {t("console.publishContract", undefined, "Publish agreement")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setAddForm(null)}>
                    {t("common.cancel")}
                  </button>
                </div>
              </form>
            )}
            {(contractsQuery.data?.data ?? []).length > 0 && (
              <ul className="of-hp-rowlist">
                {(contractsQuery.data?.data ?? []).map((ct) => (
                  <li key={ct.id}>
                    <span>
                      <strong>{ct.title}</strong> <span className="of-muted">(v{ct.version}) · </span>
                      <span className="of-muted">
                        {t("console.contractSignedCount", { count: ct.acceptanceCount ?? ct.acceptance_count ?? 0 }, "{{count}} signed")}
                        {ct.require_acceptance_before_payout ? ` · ${t("console.contractRequiredForPayout", undefined, "required before payout")}` : ""}
                      </span>
                    </span>
                    {rbac.canWriteAffiliates && (
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        style={{ padding: "2px 6px" }}
                        disabled={isLocked(`arch-contract-${ct.id}`)}
                        aria-label={t("console.archiveContractLabel", { title: ct.title }, "Archive agreement {{title}}")}
                        onClick={() =>
                          void runLocked(`arch-contract-${ct.id}`, async () => {
                            if (!window.confirm(t("confirm.archiveContract"))) return;
                            try {
                              await apiFetch(`/v1/programs/${selectedProgram.id}/contracts/${ct.id}`, { method: "DELETE" });
                              qc.invalidateQueries({ queryKey: ["program-contracts"] });
                              notify(t("console.contractArchived", { title: ct.title }, "Archived \"{{title}}\"."));
                            } catch (err) {
                              notify(err instanceof Error ? err.message : t("console.contractArchiveFailed", undefined, "Couldn't archive the agreement"), "error");
                            }
                          })
                        }
                      >
                        <Trash2 size={11} aria-hidden />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CollapsibleCard>
        </>
      )}

      {!selectedProgram && !createOpen && canWritePrograms && (
        <CreateProgramFirst onCreateProgram={() => setShowCreate(true)} />
      )}
    </div>
  );
}

