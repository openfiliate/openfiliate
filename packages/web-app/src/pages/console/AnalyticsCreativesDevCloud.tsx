import React, { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  Bot,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Image as ImageIcon,
  KeyRound,
  Mail,
  Megaphone,
  Palette,
  Plug,
  Plus,
  RefreshCw,
  Send,
  Shield,
  Sparkles,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  Webhook,
} from "lucide-react";
import {
  copyToClipboard,
  SignedIdentifyCard,
  DateRangePickerPill,
  resolveDateRangeBounds,
  TrendAreaChart,
  useActionLock,
  useWorkspaceRbac,
  type DataTableLabels,
  type DateRangePreset,
  type TrendChartMetric,
  type TrendSeriesPoint,
  ConversionPathsReport,
  FunnelReport,
  TrackingHealthCard,
  ProgramIdentityFields,
  readProgramBranding,
} from "@openfiliate/ui";
import { DataTable } from "../../components/DataTable";
import { CONNECTOR_WEBHOOK_EVENTS } from "./connector-events";
import { ApiActivityPanel } from "./ApiActivityPanel";
import { WebhookSourcesCard } from "./WebhookSourcesCard";
import { BillingEventsCard } from "./BillingEventsCard";
import { PlatformImportWizard } from "./PlatformImportWizard";
import { DeveloperQuickstartCard } from "./DeveloperQuickstartCard";
import { ChargebeeConnectorNote } from "./ChargebeeConnectorNote";
import { apiDownloadFile, apiFetch, getApiContext } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { getLocaleMeta, useI18n, type CustomI18nOverrides } from "../../lib/i18n";
import { WebsiteTrackingCard, type ProgramItem } from "./OverviewAndPrograms";
import {
  ConsoleLink,
  QueryStatusLine,
  Status,
  tableQueryState,
  useConsoleRoute,
  useCopyText,
  useSearchParamState,
} from "./ConsoleShared";
import { OSS_SETTINGS_SUBTABS } from "../../route-constants";
import "./console-settings.css";

const VALID_RANGES: readonly DateRangePreset[] = ["7d", "30d", "90d", "mtd", "ytd", "all"];
type SettingsSubTab = (typeof OSS_SETTINGS_SUBTABS)[number];

const REPORTS = [
  { id: "partners", label: "Partner results", requiresLedger: false },
  { id: "coupons-vs-links", label: "Promo codes vs links", requiresLedger: false },
  { id: "subids", label: "Results by link tag", requiresLedger: false },
  { id: "mobile-cohorts", label: "App trials to paid", requiresLedger: false },
  { id: "ledger-reconciliation", label: "Money in and out", requiresLedger: true },
] as const;

type ReportId = (typeof REPORTS)[number]["id"];

const REPORT_DEFAULT_HEADERS: Record<ReportId, string[]> = {
  partners: ["display_name", "clicks", "trials", "paid_conversions", "net_revenue_minor", "commission_minor", "epc_per_100_clicks_minor"],
  "coupons-vs-links": ["method", "clicks", "orders", "net_revenue_minor", "commission_minor"],
  subids: ["sub_id", "clicks", "orders", "net_revenue_minor", "epc_minor"],
  "mobile-cohorts": ["cohort_month", "trials", "paid_conversions", "trial_to_paid_cvr_pct", "net_revenue_minor"],
  "ledger-reconciliation": ["account_code", "debit_minor", "credit_minor", "net_minor"],
};

type ReportTranslate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

function reportKeyLabels(t: ReportTranslate): Record<string, string> {
  return {
    display_name: t("console.reportColPartner", undefined, "Partner"),
    referral_handle: t("console.reportColHandle", undefined, "Referral name"),
    method: t("console.reportColMethod", undefined, "How the sale was tracked"),
    clicks: t("ux.metricClicks"),
    orders: t("ux.metricConversions"),
    trials: t("console.reportColTrials", undefined, "Free trials"),
    paid_conversions: t("console.reportColPaidOrders", undefined, "Paid orders"),
    net_revenue_minor: t("console.reportColRevenue", undefined, "Sales (after refunds)"),
    total_commission_minor: t("ux.metricCommissions"),
    commission_minor: t("ux.metricCommissions"),
    epc_per_100_clicks_minor: t("console.reportColEpc100", undefined, "Earnings per 100 clicks"),
    epc_minor: t("console.reportColEpc", undefined, "Earnings per click"),
    trial_to_paid_cvr_pct: t("console.reportColTrialToPaid", undefined, "Trials that became paid (%)"),
    sub_id: t("console.reportColCampaignTag", undefined, "Campaign tag"),
    subid: t("console.reportColCampaignTag", undefined, "Campaign tag"),
    account_code: t("console.reportColAccount", undefined, "Balance type"),
    debit_minor: t("console.reportColDebits", undefined, "Money in"),
    credit_minor: t("console.reportColCredits", undefined, "Money out"),
    total_debits_minor: t("console.reportColDebits", undefined, "Money in"),
    total_credits_minor: t("console.reportColCredits", undefined, "Money out"),
    net_minor: t("console.reportColNet", undefined, "Balance"),
    cohort_month: t("console.reportColCohort", undefined, "Month started"),
  };
}

function humanizeReportKey(key: string, labels?: Record<string, string>): string {
  if (labels?.[key]) return labels[key]!;
  const cleaned = key
    .replace(/_minor$/i, "")
    .replace(/_pct$/i, " %")
    .replace(/_bps$/i, " %")
    .replace(/_/g, " ")
    .trim();
  return cleaned
    .split(" ")
    .map((w) =>
      ["epc", "cvr", "roi", "ltv", "id", "utm"].includes(w.toLowerCase())
        ? w.toUpperCase()
        : w.charAt(0).toUpperCase() + w.slice(1),
    )
    .join(" ");
}

function formatReportNumber(key: string, val: number, currency: string): string {
  if (key.endsWith("_minor")) return formatMoney(val, currency);
  if (key.endsWith("_bps")) return `${(val / 100).toFixed(2)}%`;
  if (key.endsWith("_pct")) return `${Number(val).toFixed(1)}%`;
  return Number.isInteger(val) ? val.toLocaleString() : val.toFixed(2);
}

/**
 * Exact Björn Ottosson OKLCH perceptual lightness & contrast ink calculation matching
 * `@openfiliate/core` `generateBrandThemeTokens` (`FE-28`), isolated from Merchant Console chrome.
 */
function computeOklchPreviewTokens(rawHex: string): { safeHex: string; onPrimaryHex: "#09090B" | "#FFFFFF"; lightness: number } {
  const clean = String(rawHex ?? "").trim().replace(/^#/, "");
  const safeHex = /^[0-9A-Fa-f]{3}$/.test(clean)
    ? `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toUpperCase()
    : /^[0-9A-Fa-f]{6}$/.test(clean)
      ? `#${clean.toUpperCase()}`
      : "#5B6F00";
  const toLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const hex6 = safeHex.slice(1);
  const r = toLin(Number.parseInt(hex6.slice(0, 2), 16) / 255);
  const g = toLin(Number.parseInt(hex6.slice(2, 4), 16) / 255);
  const b = toLin(Number.parseInt(hex6.slice(4, 6), 16) / 255);
  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = Number((0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_).toFixed(4));
  return {
    safeHex,
    onPrimaryHex: L > 0.72 ? "#09090B" : "#FFFFFF",
    lightness: L,
  };
}

/**
 * Smart competitor CSV parser (`FE-29`): handles `\r?\n`, preserves row 0 when pasted without a header row,
 * and filters out invalid rows lacking `@` in the email column.
 */
export function parseCompetitorCsvRows(rawCsv: string): Array<{
  displayName: string;
  email: string;
  referralHandle?: string;
  couponCode?: string;
  externalLegacyId?: string;
}> {
  const lines = rawCsv
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];

  const firstCells = lines[0]!.split(",").map((s) => s.trim());
  const looksLikeHeader =
    !firstCells[1]?.includes("@") &&
    firstCells.some((cell) => /^(name|display_name|email|handle|referral_handle|coupon)/i.test(cell));
  const dataLines = looksLikeHeader ? lines.slice(1) : lines;

  return dataLines
    .map((line) => {
      const [displayName, email, referralHandle, couponCode, externalLegacyId] = line
        .split(",")
        .map((s) => s?.trim() ?? "");
      return {
        displayName: displayName || (email ? email.split("@")[0]! : ""),
        email,
        referralHandle: referralHandle || undefined,
        couponCode: couponCode || undefined,
        externalLegacyId: externalLegacyId || undefined,
      };
    })
    .filter((row) => Boolean(row.email && row.email.includes("@")));
}

export function AnalyticsTab({
  program,
  userRole = "owner",
}: {
  program: ProgramItem | null;
  userRole?: string;
  onNavigate?: (section: string) => void;
}) {
  const { t, locale } = useI18n();
  const reportLabel = (id: ReportId, fallback: string) => {
    switch (id) {
      case "partners":
        return t("console.reportPartners", undefined, "Partner results");
      case "coupons-vs-links":
        return t("console.reportCodesVsLinks", undefined, "Promo codes vs links");
      case "subids":
        return t("console.reportByLinkTag", undefined, "Results by link tag");
      case "mobile-cohorts":
        return t("console.reportAppTrialsToPaid", undefined, "App trials to paid");
      case "ledger-reconciliation":
        return t("console.reportMoney", undefined, "Money in and out");
      default:
        return fallback;
    }
  };
  const rbac = useWorkspaceRbac(userRole);

  const visibleReports = useMemo(
    () => REPORTS.filter((r) => (r.requiresLedger ? rbac.canReadLedger : true)),
    [rbac.canReadLedger],
  );
  const [report, setReport] = useSearchParamState<ReportId>(
    "report",
    REPORTS.map((r) => r.id),
    "partners",
  );
  const [rangePreset, setRangePreset] = useSearchParamState<DateRangePreset>("range", VALID_RANGES, "30d");
  const [chartMetric, setChartMetric] = useState<TrendChartMetric>("revenueMinor");
  const [exportStatus, setExportStatus] = useState<"" | "working" | "done" | "failed">("");

  useEffect(() => {
    if (report === "ledger-reconciliation" && !rbac.canReadLedger) {
      setReport("partners");
    }
  }, [report, rbac.canReadLedger]);

  const bounds = useMemo(() => resolveDateRangeBounds(rangePreset), [rangePreset]);
  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;
  const currency = program?.currency ?? "USD";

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

  const overviewTrendQuery = useQuery({
    queryKey: ["analytics-overview", ctx.orgId, ctx.envMode, program?.id, bounds.preset],
    enabled: !!program?.id && rbac.canReadPrograms,
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set("programId", program!.id);
      if (bounds.fromMs !== undefined) qs.set("fromMs", String(bounds.fromMs));
      if (bounds.toMs !== undefined) qs.set("toMs", String(bounds.toMs));
      qs.set("bucket", bounds.bucket);
      return apiFetch<{ series?: TrendSeriesPoint[] }>(`/v1/analytics/overview?${qs.toString()}`);
    },
  });

  const repQuery = useQuery({
    queryKey: ["report", envScope, program?.id, report, bounds.preset],
    enabled: !!program?.id && rbac.canReadPrograms && (report !== "ledger-reconciliation" || rbac.canReadLedger),
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set("programId", program!.id);
      if (bounds.fromMs !== undefined) qs.set("fromMs", String(bounds.fromMs));
      if (bounds.toMs !== undefined) qs.set("toMs", String(bounds.toMs));
      return apiFetch<{
        report: string;
        data?: Array<Record<string, unknown>>;
        rows?: Array<Record<string, unknown>>;
      }>(`/v1/analytics/reports/${report}?${qs.toString()}`);
    },
  });

  const rows = repQuery.data?.data ?? repQuery.data?.rows ?? [];
  const allKeys = rows.length > 0 ? Object.keys(rows[0]!) : [];
  // Hide raw TypeIDs (`aff_...`, `prg_...`) when a human-readable identity column exists (`FE-29`)
  const hasHumanIdentity = allKeys.some((k) =>
    ["display_name", "referral_handle", "code", "sub_id", "subid", "label", "account_code", "cohort_month"].includes(k),
  );
  const keyLabels = reportKeyLabels(t);
  const visibleKeys = allKeys
    .filter((k) => !(hasHumanIdentity && (k === "id" || k.endsWith("_id"))))
    .sort((a, b) => (a === "display_name" ? -1 : b === "display_name" ? 1 : 0));
  const isNumericCol = (k: string) => rows.some((r) => typeof r[k] === "number");

  const dynamicCols: ColumnDef<Record<string, unknown>, unknown>[] =
    rows.length > 0
      ? visibleKeys.map((k) => ({
          accessorKey: k,
          header: humanizeReportKey(k, keyLabels),
          cell: (info) => {
            const val = info.getValue();
            if (typeof val === "number") {
              return <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatReportNumber(k, val, currency)}</span>;
            }
            if (k === "status" && typeof val === "string") {
              return <Status status={val} />;
            }
            return <span>{val === null || val === undefined || val === "" ? "—" : String(val)}</span>;
          },
        }))
      : REPORT_DEFAULT_HEADERS[report].map((hdr, idx) => ({
          id: `empty_${idx}`,
          header: humanizeReportKey(hdr, keyLabels),
          cell: () => "—",
        }));

  // Exclude non-additive `net_minor` across ledger accounts (`FE-17`)
  const kpiKeys = visibleKeys
    .filter(
      (k) =>
        isNumericCol(k) &&
        !/(_pct|_bps|epc|cvr|rate)/i.test(k) &&
        !(report === "ledger-reconciliation" && k === "net_minor"),
    )
    .slice(0, 4);

  const kpis = kpiKeys.map((k) => ({
    key: k,
    label: humanizeReportKey(k, keyLabels),
    value: formatReportNumber(
      k,
      rows.reduce((sum, r) => sum + (typeof r[k] === "number" ? (r[k] as number) : 0), 0),
      currency,
    ),
  }));

  const downloadCsv = async () => {
    if (!program) return;
    const qs = new URLSearchParams();
    qs.set("programId", program.id);
    if (bounds.fromMs !== undefined) qs.set("fromMs", String(bounds.fromMs));
    if (bounds.toMs !== undefined) qs.set("toMs", String(bounds.toMs));
    setExportStatus("working");
    try {
      await apiDownloadFile(`/v1/analytics/reports/${report}/export.csv?${qs.toString()}`, `openfiliate-${report}-${rangePreset}.csv`);
      setExportStatus("done");
    } catch {
      setExportStatus("failed");
    }
  };

  return (
    <div className="of-stack">
      <div className="ofs-toolbar">
        <div className="ofs-page-head">
          <h2 style={{ fontSize: 20 }}>{t("console.reportsTitle", undefined, "Reports")}</h2>
          <p className="ofs-desc">
            {t("simplify.reportsDesc", undefined, "Clicks, sales and commissions for the selected program and dates.")}
          </p>
        </div>
        <div role="group" aria-label={t("simplify.reportsRangeLabel", undefined, "Date range")}>
          <DateRangePickerPill
            value={rangePreset}
            onChange={setRangePreset}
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
      </div>

      <div className="of-card of-stack">
        <div>
          <h3 className="of-card-title">
            <TrendingUp size={16} color="#5b6f00" aria-hidden="true" /> {t("ux.trendTitle")}
          </h3>
          <p className="ofs-desc">{t("ux.trendSubtitle")}</p>
        </div>
        {overviewTrendQuery.isError && <QueryStatusLine q={overviewTrendQuery} />}
        <TrendAreaChart
          series={overviewTrendQuery.data?.series ?? []}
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
          emptyLabel={overviewTrendQuery.isLoading ? t("common.loading") : t("ux.chartEmpty")}
        />
      </div>

      <div className="of-card of-stack">
        <div className="ofs-toolbar">
          <div className="of-tabs" role="tablist" aria-label={t("simplify.reportsPickerAria", undefined, "Choose a report")} style={{ flexWrap: "wrap" }}>
            {visibleReports.map((r) => (
              <button
                key={r.id}
                type="button"
                role="tab"
                id={`of-report-tab-${r.id}`}
                aria-selected={report === r.id}
                aria-controls="of-report-panel"
                data-report-tab={r.id}
                className={`of-tab ${report === r.id ? "active" : ""}`}
                onClick={() => setReport(r.id)}
              >
                {reportLabel(r.id, r.label)}
              </button>
            ))}
          </div>
          {program && (
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={exportStatus === "working"}
              aria-describedby="of-report-export-status"
              onClick={() => void downloadCsv()}
            >
              <Download size={13} aria-hidden="true" /> {t("simplify.reportsDownloadCsv", undefined, "Download CSV")}
            </button>
          )}
        </div>
        <p id="of-report-export-status" className={exportStatus === "failed" ? "" : "of-sr-only"} role="status" aria-live="polite" style={{ margin: 0, fontSize: 12.5, color: exportStatus === "failed" ? "var(--err)" : undefined }}>
          {exportStatus === "working"
            ? t("simplify.reportsExporting", undefined, "Preparing your CSV…")
            : exportStatus === "done"
              ? t("simplify.reportsExported", undefined, "CSV downloaded.")
              : exportStatus === "failed"
                ? t("simplify.reportsExportFailed", undefined, "Couldn't download the CSV. Please try again.")
                : ""}
        </p>
        <div id="of-report-panel" role="tabpanel" aria-labelledby={`of-report-tab-${report}`} className="of-stack">
          {kpis.length > 0 && !repQuery.isError && (
            <div className="of-grid-4" style={{ gap: 10 }} data-testid="report-kpis">
              {kpis.map((kpi) => (
                <div key={kpi.key} className="of-card" style={{ padding: "12px 16px", background: "var(--bg)" }}>
                  <div className="of-muted" style={{ fontSize: 12 }}>
                    {kpi.label}
                  </div>
                  <div className="of-serif" style={{ fontSize: 26, lineHeight: 1.1, marginTop: 4 }}>
                    {kpi.value}
                  </div>
                </div>
              ))}
            </div>
          )}
          <DataTable
            data={rows}
            columns={dynamicCols}
            searchPlaceholder={t("console.searchReport", undefined, "Search this report…")}
            {...tableQueryState(repQuery, t)}
            errorMessage={t("console.reportLoadFailed", undefined, "Couldn't load this report.")}
            emptyMessage={
              program
                ? t("console.reportEmpty", undefined, "No partner sales in this date range yet. Try a longer range.")
                : t("console.reportNoProgram", undefined, "Create a program first to see reports.")
            }
            labels={tableLabels}
          />
        </div>
      </div>
      <TrackingHealthCard t={t} apiFetch={(path, init) => apiFetch(path, init)} programId={program?.id ?? null} locale={locale} />
      <FunnelReport
        t={t}
        apiFetch={(path, init) => apiFetch(path, init)}
        programId={program?.id ?? null}
        fromMs={bounds.fromMs ?? null}
        toMs={bounds.toMs ?? null}
        formatMoney={(minor, cur) => formatMoney(minor, cur ?? program?.currency ?? "USD")}
        currency={program?.currency ?? "USD"}
        locale={locale}
      />
      <ConversionPathsReport
        t={t}
        apiFetch={(path, init) => apiFetch(path, init)}
        programId={program?.id ?? null}
        fromMs={bounds.fromMs ?? null}
        toMs={bounds.toMs ?? null}
        formatMoney={(minor, cur) => formatMoney(minor, cur ?? currency)}
        locale={locale}
        currency={currency}
      />
    </div>
  );
}

export function CreativesBrandTab({
  program,
  userRole = "owner",
  notify: notifyProp,
}: {
  program: ProgramItem | null;
  userRole?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  onNavigate?: (section: string) => void;
}) {
  const qc = useQueryClient();
  const { locales, t } = useI18n();
  const rbac = useWorkspaceRbac(userRole);
  const { isLocked, runLocked } = useActionLock();
  // Every async result is also read out by screen readers (polite live region below).
  const [liveMessage, setLiveMessage] = useState("");
  const notify = (msg: string, kind?: "info" | "error") => {
    setLiveMessage(msg);
    notifyProp(msg, kind);
  };
  const [mediaFormOpen, setMediaFormOpen] = useState(false);
  const [annFormOpen, setAnnFormOpen] = useState(false);
  const mediaTitleRef = useRef<HTMLInputElement>(null);
  const annTitleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (mediaFormOpen) mediaTitleRef.current?.focus();
  }, [mediaFormOpen]);
  useEffect(() => {
    if (annFormOpen) annTitleRef.current?.focus();
  }, [annFormOpen]);

  const [title, setTitle] = useState("");
  const [assetType, setAssetType] = useState<"swipe_copy" | "banner_image" | "video_broll">("swipe_copy");
  const [template, setTemplate] = useState(() =>
    t("console.defaultSwipeCopy", undefined, "Use my code {{code}} for 20% off! Link: {{link}}"),
  );
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [brandColor, setBrandColor] = useState("#5b6f00");
  const [customCss, setCustomCss] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [supportEmail, setSupportEmail] = useState("");
  const [annTitle, setAnnTitle] = useState("");
  const [annBody, setAnnBody] = useState("");
  const [progDefaultLocale, setProgDefaultLocale] = useState("en");
  const [progOverridesText, setProgOverridesText] = useState("{\n  \n}");
  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;

  const progI18nQuery = useQuery({
    queryKey: ["program-i18n", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{ defaultLocale: string; i18nOverrides: CustomI18nOverrides }>(`/v1/programs/${program!.id}/i18n`),
  });

  useEffect(() => {
    if (progI18nQuery.data) {
      setProgDefaultLocale(progI18nQuery.data.defaultLocale || "en");
      setProgOverridesText(JSON.stringify(progI18nQuery.data.i18nOverrides ?? {}, null, 2));
    }
  }, [progI18nQuery.data]);

  useEffect(() => {
    if (!program) return;
    const look = readProgramBranding(program.branding_json);
    setBrandColor(look.primaryColor ?? "#5b6f00");
    setLogoUrl(look.logoUrl ?? "");
    setSupportEmail(look.supportEmail ?? "");
    try {
      setCustomCss((JSON.parse(program.branding_json || "{}") as { customCss?: string }).customCss ?? "");
    } catch {
      setCustomCss("");
    }
  }, [program?.id, program?.branding_json]);

  const creativesQuery = useQuery({
    queryKey: ["creatives", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          title: string;
          asset_type: string;
          r2_object_key: string | null;
          content_template: string | null;
        }>;
      }>(`/v1/creatives?programId=${program!.id}`),
  });

  const announcementsQuery = useQuery({
    queryKey: ["announcements", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; title: string; body_markdown: string; published_at: number }>;
      }>(`/v1/announcements?programId=${program!.id}`),
  });

  const emailsQuery = useQuery({
    queryKey: ["emails", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; template: string; to_email: string; subject: string; status: string }>;
      }>(`/v1/emails?programId=${program!.id}`),
  });

  const previewTheme = useMemo(() => computeOklchPreviewTokens(brandColor), [brandColor]);

  const saveLook = () =>
    runLocked("save-brand-theme", async () => {
      try {
        await apiFetch(`/v1/programs/${program!.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            branding: {
              primaryColor: previewTheme.safeHex,
              logoUrl: logoUrl.trim() || null,
              supportEmail: supportEmail.trim() || null,
              customCss: customCss.trim() || undefined,
            },
          }),
        });
        qc.invalidateQueries({ queryKey: ["programs"] });
        notify(t("console.brandSaved", undefined, "Portal look saved."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.brandSaveFailed", undefined, "Couldn't save the portal look"), "error");
      }
    });

  const creatives = creativesQuery.data?.data ?? [];
  const announcements = announcementsQuery.data?.data ?? [];
  // The card is about partners: what went to the team itself has no place in it.
  const emails = (emailsQuery.data?.data ?? []).filter((m) => !/^(merchant|admin|team)\./.test(m.template));
  const assetTypeLabel = (type: string) =>
    type === "swipe_copy"
      ? t("console.assetTypeText", undefined, "Ready-to-post text")
      : type === "banner_image"
        ? t("console.assetTypeImage", undefined, "Image or PDF")
        : type === "video_broll"
          ? t("console.assetTypeVideo", undefined, "Video clip (MP4 / WebM)")
          : type.replace(/_/g, " ");

  return (
    <div className="of-stack">
      <p className="of-sr-only" role="status" aria-live="polite">
        {liveMessage}
      </p>

      {/* 1. Portal look: color + live preview on top */}
      <section className="of-card of-stack" aria-labelledby="of-brand-look-title">
        <div className="of-card-header">
          <div className="ofs-page-head">
            <h3 className="of-card-title" id="of-brand-look-title">
              <Palette size={16} aria-hidden="true" /> {t("simplify.brandLookTitle", undefined, "Portal look")}
            </h3>
            <p className="ofs-desc">
              {t("simplify.brandLookDesc", undefined, "Pick your brand color. Partners see it on buttons and links in your portal.")}
            </p>
          </div>
          {!rbac.canWritePrograms && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
        </div>
        <div className="ofs-form">
          <div className="ofs-field" style={{ flex: "0 0 auto" }}>
            <label className="of-label" htmlFor="of-brand-color-hex">
              {t("console.brandColorLabel", undefined, "Brand color")}
            </label>
            <div className="of-row" style={{ gap: 8 }}>
              <input
                type="color"
                aria-label={t("console.brandColorLabel", undefined, "Brand color")}
                value={previewTheme.safeHex}
                disabled={!rbac.canWritePrograms}
                onChange={(e) => setBrandColor(e.target.value)}
                style={{ width: 44, height: 38, border: "none", background: "transparent", cursor: "pointer" }}
              />
              <input
                id="of-brand-color-hex"
                className="of-input of-mono"
                style={{ maxWidth: 130 }}
                aria-label={t("console.brandColorHexLabel", undefined, "Brand color (hex code)")}
                value={brandColor}
                disabled={!rbac.canWritePrograms}
                onChange={(e) => setBrandColor(e.target.value)}
              />
            </div>
          </div>
          <div className="ofs-field" style={{ flex: "0 0 auto" }}>
            <span className="of-label">{t("simplify.brandPreviewLabel", undefined, "Preview")}</span>
            {/* Isolated OKLCH WCAG contrast preview badge — never bleeds into Merchant Console chrome (`FE-28`) */}
            <span
              data-testid="oklch-contrast-preview"
              style={{
                display: "inline-flex",
                alignItems: "center",
                padding: "9px 16px",
                borderRadius: 999,
                fontWeight: 600,
                fontSize: 12.5,
                background: previewTheme.safeHex,
                color: previewTheme.onPrimaryHex,
                border: "1px solid rgba(0,0,0,0.12)",
              }}
            >
              {t("console.brandPreviewButton", undefined, "Join our partner program")}
            </span>
          </div>
        </div>
        <ProgramIdentityFields
          t={t}
          programName={program?.name ?? ""}
          primaryColorHex={previewTheme.safeHex}
          logoUrl={logoUrl}
          supportEmail={supportEmail}
          disabled={!program || !rbac.canWritePrograms}
          onLogoUrl={setLogoUrl}
          onSupportEmail={setSupportEmail}
        />
        <button
          type="button"
          className="of-btn of-btn-primary of-btn-sm"
          style={{ alignSelf: "flex-start" }}
          disabled={!program || !rbac.canWritePrograms || isLocked("save-brand-theme")}
          onClick={() => void saveLook()}
        >
          {t("console.saveBrand", undefined, "Save look")}
        </button>
      </section>

      {/* 2. Media kit: one "Add" button, max 3 fields */}
      <section className="of-card of-stack" aria-labelledby="of-media-kit-title">
        <div className="of-card-header">
          <div className="ofs-page-head">
            <h3 className="of-card-title" id="of-media-kit-title">
              <Sparkles size={16} aria-hidden="true" /> {t("simplify.mediaKitTitle", undefined, "Media kit")}
            </h3>
            <p className="ofs-desc">
              {t("simplify.mediaKitDesc", undefined, "Images, videos and ready-made posts partners can download from their portal.")}
            </p>
          </div>
          {!rbac.canWriteAffiliates ? (
            <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>
          ) : (
            !mediaFormOpen && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                aria-expanded={mediaFormOpen}
                aria-controls="of-media-kit-form"
                disabled={!program}
                onClick={() => setMediaFormOpen(true)}
              >
                <Plus size={13} aria-hidden="true" /> {t("simplify.mediaKitAdd", undefined, "Add to media kit")}
              </button>
            )
          )}
        </div>
        {mediaFormOpen && rbac.canWriteAffiliates && (
          <form
            id="of-media-kit-form"
            className="of-stack"
            style={{ gap: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!program || !rbac.canWriteAffiliates) return;
              void runLocked("publish-creative", async () => {
                try {
                  if (selectedFile && assetType !== "swipe_copy") {
                    const base64Data = await new Promise<string>((resolve, reject) => {
                      const reader = new FileReader();
                      reader.onload = () => resolve(String(reader.result ?? ""));
                      reader.onerror = () => reject(new Error(t("console.fileReadFailed", undefined, "Couldn't read that file")));
                      reader.readAsDataURL(selectedFile);
                    });
                    const inferredType = selectedFile.type.startsWith("video/") ? "video_broll" : assetType;
                    await apiFetch("/v1/creatives/upload", {
                      method: "POST",
                      body: JSON.stringify({
                        programId: program.id,
                        title,
                        assetType: inferredType,
                        fileName: selectedFile.name,
                        mimeType: selectedFile.type || "application/octet-stream",
                        base64Data,
                        contentTemplate: template,
                      }),
                    });
                    setSelectedFile(null);
                  } else {
                    await apiFetch("/v1/creatives", {
                      method: "POST",
                      body: JSON.stringify({ programId: program.id, title, assetType, contentTemplate: template }),
                    });
                  }
                  setTitle("");
                  setMediaFormOpen(false);
                  qc.invalidateQueries({ queryKey: ["creatives"] });
                  notify(t("console.assetPublished", undefined, "Added to the media kit. Partners can use it now."));
                } catch (err) {
                  notify(err instanceof Error ? err.message : t("console.assetFailed", undefined, "Couldn't upload the file"), "error");
                }
              });
            }}
          >
            <div className="ofs-form">
              <div className="ofs-field">
                <label className="of-label" htmlFor="of-media-title">
                  {t("console.assetTitle", undefined, "Title")}
                </label>
                <input
                  id="of-media-title"
                  ref={mediaTitleRef}
                  className="of-input"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  required
                />
              </div>
              <div className="ofs-field">
                <label className="of-label" htmlFor="of-media-type">
                  {t("console.assetType", undefined, "Type")}
                </label>
                <select
                  id="of-media-type"
                  className="of-select"
                  value={assetType}
                  onChange={(e) => setAssetType(e.target.value as typeof assetType)}
                >
                  <option value="swipe_copy">{t("console.assetTypeText", undefined, "Ready-to-post text")}</option>
                  <option value="banner_image">{t("console.assetTypeImage", undefined, "Image or PDF")}</option>
                  <option value="video_broll">{t("console.assetTypeVideo", undefined, "Video clip (MP4 / WebM)")}</option>
                </select>
              </div>
            </div>
            {assetType === "swipe_copy" ? (
              <div className="ofs-field">
                <label className="of-label" htmlFor="of-media-text">
                  {t("simplify.mediaKitTextLabel", undefined, "Post text")}
                </label>
                <textarea
                  id="of-media-text"
                  className="of-textarea"
                  rows={2}
                  aria-describedby="of-media-text-hint"
                  value={template}
                  onChange={(e) => setTemplate(e.target.value)}
                />
                <p id="of-media-text-hint" className="ofs-hint">
                  {t(
                    "console.assetTextLabel",
                    undefined,
                    "Text partners can copy. {{code}} and {{link}} are replaced with each partner's code and link.",
                  )}
                </p>
              </div>
            ) : (
              <div className="ofs-field">
                <label className="of-label" htmlFor="of-media-file">
                  {t("simplify.mediaKitFileLabel", undefined, "File")}
                </label>
                {/* Exact backend-supported MIME list (`FE-14`, `FE-29` — excludes unsupported `.zip` / `.svg`) */}
                <input
                  id="of-media-file"
                  type="file"
                  className="of-input"
                  aria-describedby="of-media-file-hint"
                  accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,application/pdf"
                  required
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setSelectedFile(f);
                    if (f?.type.startsWith("video/")) setAssetType("video_broll");
                  }}
                />
                <p id="of-media-file-hint" className="ofs-hint">
                  {t("simplify.ossMediaKitFileHint", undefined, "PNG, JPG, WebP, GIF, MP4, WebM or PDF.")}
                </p>
              </div>
            )}
            <div className="of-row" style={{ gap: 8 }}>
              <button
                type="submit"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!program || isLocked("publish-creative")}
              >
                <ImageIcon size={13} aria-hidden="true" />{" "}
                {isLocked("publish-creative") ? t("console.uploading", undefined, "Uploading…") : t("console.publishAsset", undefined, "Add to media kit")}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() => {
                  setMediaFormOpen(false);
                  setSelectedFile(null);
                }}
              >
                {t("common.cancel")}
              </button>
            </div>
          </form>
        )}
        <QueryStatusLine q={creativesQuery} />
        {creativesQuery.isSuccess && creatives.length === 0 && !mediaFormOpen && (
          <div className="ofs-empty">
            <span>{t("simplify.mediaKitEmpty", undefined, "Nothing in your media kit yet. Add a banner or a ready-made post for partners to share.")}</span>
          </div>
        )}
        {creatives.length > 0 && (
          <ul className="ofs-list">
            {creatives.map((c) => (
              <li key={c.id}>
                <span>
                  <strong>{c.title}</strong> <span className="of-badge" style={{ fontSize: 11 }}>{assetTypeLabel(c.asset_type)}</span>
                </span>
                <span className="of-row" style={{ gap: 6 }}>
                  {(c.r2_object_key || c.content_template?.startsWith("data:")) && (
                    <a
                      className="of-btn of-btn-sm"
                      href={`/portal/api/creatives/${c.id}/file`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={t("console.openAssetLabel", { title: c.title }, "Open {{title}}")}
                    >
                      <ExternalLink size={11} aria-hidden="true" />
                    </a>
                  )}
                  <button
                    type="button"
                    className="of-btn of-btn-sm"
                    aria-label={t("console.deleteAssetLabel", { title: c.title }, "Delete {{title}}")}
                    disabled={!rbac.canWriteAffiliates || isLocked(`del-cr-${c.id}`)}
                    onClick={() =>
                      void runLocked(`del-cr-${c.id}`, async () => {
                        if (!window.confirm(t("confirm.deleteCreative"))) return;
                        try {
                          await apiFetch(`/v1/creatives/${c.id}`, { method: "DELETE" });
                          qc.invalidateQueries({ queryKey: ["creatives"] });
                        } catch (err) {
                          notify(err instanceof Error ? err.message : t("console.deleteFailed", undefined, "Couldn't delete it"), "error");
                        }
                      })
                    }
                  >
                    <Trash2 size={11} aria-hidden="true" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 3. Announcements: one "Add" button, 2 fields (always emailed) */}
      <section className="of-card of-stack" aria-labelledby="of-ann-title">
        <div className="of-card-header">
          <div className="ofs-page-head">
            <h3 className="of-card-title" id="of-ann-title">
              <Megaphone size={16} aria-hidden="true" /> {t("simplify.annTitle", undefined, "Announcements")}
            </h3>
            <p className="ofs-desc">
              {t("simplify.ossAnnDesc", undefined, "News for your partners. It shows in their dashboard and is emailed to every active partner.")}
            </p>
          </div>
          {!rbac.canWriteAffiliates ? (
            <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>
          ) : (
            !annFormOpen && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                aria-expanded={annFormOpen}
                aria-controls="of-ann-form"
                disabled={!program}
                onClick={() => setAnnFormOpen(true)}
              >
                <Plus size={13} aria-hidden="true" /> {t("simplify.annAdd", undefined, "New announcement")}
              </button>
            )
          )}
        </div>
        {annFormOpen && rbac.canWriteAffiliates && (
          <form
            id="of-ann-form"
            className="of-stack"
            style={{ gap: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (!program || !rbac.canWriteAffiliates) return;
              if (!window.confirm(t("console.confirmAnnouncement", undefined, "Post this and email it to all active partners now?"))) {
                return;
              }
              void runLocked("publish-announcement", async () => {
                try {
                  const res = await apiFetch<{ emailsNotSent?: number }>("/v1/announcements", {
                    method: "POST",
                    body: JSON.stringify({ programId: program.id, title: annTitle, bodyMarkdown: annBody, sendEmailCopy: true }),
                  });
                  setAnnTitle("");
                  setAnnBody("");
                  setAnnFormOpen(false);
                  qc.invalidateQueries({ queryKey: ["announcements"] });
                  qc.invalidateQueries({ queryKey: ["emails"] });
                  if (res.emailsNotSent) {
                    notify(t("console.annEmailsNotSent", { count: res.emailsNotSent }, "Posted in the partner portal, but {{count}} {{count|email|emails}} couldn't be sent. See Emails for the reason."), "error");
                  } else {
                    notify(t("console.announcementSent", undefined, "Posted and emailed to your active partners."));
                  }
                } catch (err) {
                  notify(err instanceof Error ? err.message : t("console.announcementFailed", undefined, "Couldn't post the news"), "error");
                }
              });
            }}
          >
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-ann-headline">
                {t("console.announcementTitleLabel", undefined, "Headline")}
              </label>
              <input
                id="of-ann-headline"
                ref={annTitleRef}
                className="of-input"
                value={annTitle}
                onChange={(e) => setAnnTitle(e.target.value)}
                required
              />
            </div>
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-ann-body">
                {t("console.announcementBodyLabel", undefined, "Message for your partners")}
              </label>
              <textarea
                id="of-ann-body"
                className="of-textarea"
                rows={3}
                value={annBody}
                onChange={(e) => setAnnBody(e.target.value)}
                required
              />
            </div>
            <div className="of-row" style={{ gap: 8 }}>
              <button
                type="submit"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!program || isLocked("publish-announcement")}
              >
                <Send size={12} aria-hidden="true" /> {t("console.postAndEmail", undefined, "Post and email")}
              </button>
              <button type="button" className="of-btn of-btn-sm" onClick={() => setAnnFormOpen(false)}>
                {t("common.cancel")}
              </button>
            </div>
          </form>
        )}
        <QueryStatusLine q={announcementsQuery} />
        {announcementsQuery.isSuccess && announcements.length === 0 && !annFormOpen && (
          <div className="ofs-empty">
            <span>{t("simplify.annEmpty", undefined, "No announcements yet. Tell partners about a launch, a bonus or a new offer.")}</span>
          </div>
        )}
        {announcements.length > 0 && (
          <ul className="ofs-list">
            {announcements.map((ann) => (
              <li key={ann.id}>
                <span>
                  <strong>{ann.title}</strong> — <span className="of-muted">{ann.body_markdown}</span>
                </span>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  aria-label={t("console.deleteAnnouncementLabel", { title: ann.title }, "Delete {{title}}")}
                  disabled={!rbac.canWriteAffiliates || isLocked(`del-ann-${ann.id}`)}
                  onClick={() =>
                    void runLocked(`del-ann-${ann.id}`, async () => {
                      try {
                        if (!window.confirm(t("confirm.deleteAnnouncement"))) return;
                        await apiFetch(`/v1/announcements/${ann.id}`, { method: "DELETE" });
                        qc.invalidateQueries({ queryKey: ["announcements"] });
                        notify(t("console.announcementDeleted", undefined, "Deleted."));
                      } catch (err) {
                        notify(err instanceof Error ? err.message : t("console.deleteFailed", undefined, "Couldn't delete it"), "error");
                      }
                    })
                  }
                >
                  <Trash2 size={11} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 4. Emails sent: a plain log */}
      <section className="of-card of-stack" aria-labelledby="of-emails-log-title">
        <div className="ofs-page-head">
          <h3 className="of-card-title" id="of-emails-log-title">
            <Mail size={16} aria-hidden="true" /> {t("simplify.emailsLogTitle", undefined, "Emails sent to partners")}
          </h3>
        </div>
        <QueryStatusLine q={emailsQuery} />
        {emailsQuery.isSuccess && emails.length === 0 ? (
          <div className="ofs-empty">
            <span>
              {t("simplify.emailsLogEmpty", undefined, "No emails sent yet. Partners get emails when they join, are approved, get paid, or when you post an announcement.")}
            </span>
          </div>
        ) : (
          <ul className="ofs-list">
            {emails.slice(0, 10).map((em) => (
              <li key={em.id}>
                <span>
                  <strong>{em.subject}</strong>{" "}
                  <span className="of-muted">
                    {t("simplify.emailsLogTo", { to: em.to_email }, "to {{to}}")}
                  </span>
                </span>
                <Status status={em.status} />
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 5. Advanced: custom portal text (language + JSON wording) and custom styles */}
      <details className="ofs-advanced">
        <summary>
          <Globe size={14} aria-hidden="true" /> {t("simplify.brandAdvancedText", undefined, "Advanced: custom portal text")}
        </summary>
        <div className="of-stack" style={{ gap: 10 }}>
          <p className="ofs-desc">{t("console.i18nStudioDesc")}</p>
          <div className="ofs-field">
            <label className="of-label" htmlFor="of-portal-locale">
              {t("console.defaultPortalLanguage")}
            </label>
            <select
              id="of-portal-locale"
              className="of-select"
              value={progDefaultLocale}
              disabled={!rbac.canWritePrograms}
              onChange={(e) => setProgDefaultLocale(e.target.value)}
            >
              {locales.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeLabel} ({l.label})
                </option>
              ))}
            </select>
          </div>
          <div className="ofs-field">
            <label className="of-label" htmlFor="of-portal-overrides">
              {t("console.customJsonOverrides")}
            </label>
            <textarea
              id="of-portal-overrides"
              className="of-textarea of-mono"
              rows={4}
              style={{ fontSize: 12 }}
              placeholder='{"portal.joinCta": "…"}'
              value={progOverridesText}
              disabled={!rbac.canWritePrograms}
              onChange={(e) => setProgOverridesText(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            style={{ alignSelf: "flex-start" }}
            disabled={!program || !rbac.canWritePrograms || isLocked("save-portal-i18n")}
            onClick={() =>
              void runLocked("save-portal-i18n", async () => {
                if (!program) return;
                try {
                  // Do NOT call `setCustomOverrides` here (`FE-28`): Portal overrides apply strictly inside `PortalPage`!
                  await apiFetch<{ defaultLocale: string; i18nOverrides: CustomI18nOverrides }>(
                    `/v1/programs/${program.id}/i18n`,
                    {
                      method: "PUT",
                      body: JSON.stringify({
                        defaultLocale: progDefaultLocale,
                        i18nOverrides: progOverridesText,
                      }),
                    },
                  );
                  qc.invalidateQueries({ queryKey: ["program-i18n"] });
                  notify(t("console.savedLocalization"));
                } catch (err) {
                  notify(err instanceof Error ? err.message : t("errors.invalid_json"), "error");
                }
              })
            }
          >
            {t("console.saveLocalization")}
          </button>
        </div>
      </details>

      <details className="ofs-advanced">
        <summary>{t("simplify.brandAdvancedCss", undefined, "Advanced: custom styles")}</summary>
        <div className="of-stack" style={{ gap: 10 }}>
          <div className="ofs-field">
            <label className="of-label" htmlFor="of-brand-css">
              {t("console.customCssLabel", undefined, "Custom CSS for the partner portal (optional, advanced)")}
            </label>
            <textarea
              id="of-brand-css"
              className="of-textarea of-mono"
              rows={3}
              style={{ fontSize: 12 }}
              value={customCss}
              disabled={!rbac.canWritePrograms}
              onChange={(e) => setCustomCss(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            style={{ alignSelf: "flex-start" }}
            disabled={!program || !rbac.canWritePrograms || isLocked("save-brand-theme")}
            onClick={() => void saveLook()}
          >
            {t("console.saveBrand", undefined, "Save look")}
          </button>
        </div>
      </details>
    </div>
  );
}

export function DevelopersCloudTab({
  program,
  programCount,
  userRole = "owner",
  actorEmail,
  notify: notifyProp,
}: {
  program: ProgramItem | null;
  programCount?: number;
  userRole?: string;
  actorEmail?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const qc = useQueryClient();
  const { t, locale } = useI18n();
  const intlLocale = getLocaleMeta(locale).intlLocale;
  // Every async result is also read out by screen readers (polite live region below).
  const [liveMessage, setLiveMessage] = useState("");
  const notify = (msg: string, kind?: "info" | "error") => {
    setLiveMessage(msg);
    notifyProp(msg, kind);
  };
  const copyText = useCopyText(notify);
  const rbac = useWorkspaceRbac(userRole);
  const { isLocked, runLocked } = useActionLock();
  const roleName = (role: string) =>
    role === "owner"
      ? t("ux.roleOwner")
      : role === "admin"
        ? t("ux.roleAdmin")
        : role === "partner_manager"
          ? t("ux.rolePartnerManager")
          : role === "finance"
            ? t("ux.roleFinance")
            : role === "developer"
              ? t("ux.roleDeveloper")
              : t("ux.roleViewer");

  /** Run an action and report failures instead of failing silently. */
  async function guarded(fn: () => Promise<void>, fallbackError: string) {
    try {
      await fn();
    } catch (err) {
      notify(err instanceof Error ? err.message : fallbackError, "error");
    }
  }

  // The open sub-page lives in the path (`/app/settings/team`); `/app/settings` shows API keys & webhooks.
  const subTab: SettingsSubTab = useConsoleRoute().settingsSub ?? OSS_SETTINGS_SUBTABS[0];

  const [keyLabel, setKeyLabel] = useState("");
  const [newKeySecret, setNewKeySecret] = useState<string | null>(null);
  // Key list: active keys first; revoked ones only on request.
  const [showRevokedKeys, setShowRevokedKeys] = useState(false);
  const [showAllKeys, setShowAllKeys] = useState(false);
  const [whUrl, setWhUrl] = useState("");
  const [newWhSecret, setNewWhSecret] = useState<string | null>(null);
  const [connProvider, setConnProvider] = useState<
    "stripe" | "revenuecat" | "adapty" | "apple_app_store" | "google_play" | "shopify" | "woocommerce" | "polar" | "paddle" | "lemonsqueezy" | "chargebee"
  >("stripe");
  // Chargebee: the webhook username and password, shown once right after they are created.
  const [chargebeeAuth, setChargebeeAuth] = useState<{ username: string; password: string; address: string | null } | null>(null);
  const [connSecret, setConnSecret] = useState("");
  // Paddle / Polar: which account the connection is for (their webhooks carry no sandbox marker).
  const [connEnvMode, setConnEnvMode] = useState<"live" | "test" | null>(null);
  const [connBundleId, setConnBundleId] = useState("");
  const [stripeCouponId, setStripeCouponId] = useState("");
  const [migPlatform, setMigPlatform] = useState<
    "dub" | "tapfiliate" | "rewardful" | "firstpromoter" | "tolt"
  >("dub");
  const [migCsv, setMigCsv] = useState("");
  const [teamEmail, setTeamEmail] = useState("");
  const [teamRole, setTeamRole] = useState<"admin" | "partner_manager" | "finance" | "developer" | "viewer">("partner_manager");
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  const [mcpTool, setMcpTool] = useState<string>("tools_list");
  const [mcpArgsJson, setMcpArgsJson] = useState<string>("{}");
  const [mcpResult, setMcpResult] = useState<string | null>(null);

  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;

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

  const teamQuery = useQuery({
    queryKey: ["oss-team", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; email: string; full_name: string; role: string; two_factor_enabled?: number }>;
        invitations?: Array<{ token_hash: string; email: string; role: string; expires_at: number; invite_url?: string }>;
        requireTwoFactor?: boolean;
      }>("/v1/team"),
  });

  const connectorsQuery = useQuery({
    queryKey: ["connectors", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          provider: string;
          inbound_webhook_token: string;
          stripePromoSyncEnabled?: boolean;
          stripeCouponId?: string | null;
          envMode?: "live" | "test" | null;
          /** Chargebee: site name and whether a read-only API key is saved. */
          chargebeeSite?: string | null;
          hasChargebeeApiKey?: boolean;
        }>;
      }>(`/v1/connectors?programId=${program!.id}`),
  });
  // Live or sandbox account for Paddle / Polar: what was picked, else the saved choice, else the console's mode.
  const connectorEnv: "live" | "test" =
    connEnvMode ??
    (connectorsQuery.data?.data ?? []).find((cn) => cn.provider === connProvider)?.envMode ??
    (ctx.envMode === "test" ? "test" : "live");

  const apiKeysQuery = useQuery({
    queryKey: ["api-keys", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          key_id: string;
          label?: string;
          key_prefix: string;
          key_type: string;
          env_mode: string;
          program_id?: string | null;
          revoked_at?: number | null;
        }>;
      }>("/v1/api-keys"),
  });
  const allApiKeys = apiKeysQuery.data?.data ?? [];
  const activeApiKeys = allApiKeys.filter((k) => !k.revoked_at);
  const revokedApiKeyCount = allApiKeys.length - activeApiKeys.length;
  const listedApiKeys = showRevokedKeys ? [...activeApiKeys, ...allApiKeys.filter((k) => k.revoked_at)] : activeApiKeys;
  const KEY_LIST_PAGE = 10;

  const webhooksQuery = useQuery({
    queryKey: ["webhooks", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; url: string; status: string; consecutive_failures?: number }> }>("/v1/webhooks"),
  });

  const deliveriesQuery = useQuery({
    queryKey: ["webhook-deliveries", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; event_type: string; http_status: number; duration_ms: number; status: string }>;
      }>("/v1/webhooks/deliveries"),
  });

  const auditLogsQuery = useQuery({
    queryKey: ["audit-logs", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          actor_type: string;
          actor_id: string;
          action: string;
          target_type: string;
          target_id: string;
          created_at: number;
        }>;
      }>("/v1/audit-logs"),
  });

  const origin = typeof window !== "undefined" ? window.location.origin : "";

  type AuditRow = NonNullable<typeof auditLogsQuery.data>["data"][number];
  const auditCols: ColumnDef<AuditRow, unknown>[] = [
    {
      accessorKey: "action",
      header: t("console.colAction", undefined, "What happened"),
      cell: (i) => <span className="of-mono">{String(i.getValue())}</span>,
    },
    {
      id: "actor",
      header: t("console.colActor", undefined, "Who"),
      accessorFn: (r) => `${r.actor_type}: ${r.actor_id}`,
      cell: (i) => <span>{String(i.getValue())}</span>,
    },
    {
      id: "resource",
      header: t("console.colTarget", undefined, "Changed item"),
      accessorFn: (r) => `${r.target_type} (${r.target_id.slice(0, 14)})`,
      cell: (i) => <span className="of-muted">{String(i.getValue())}</span>,
    },
    {
      accessorKey: "created_at",
      header: t("console.colWhen", undefined, "When"),
      cell: (i) => (
        <span className="of-muted">
          {new Date(Number(i.getValue())).toLocaleString(intlLocale, { dateStyle: "medium", timeStyle: "short" })}
        </span>
      ),
    },
  ];

  const subTabs: ReadonlyArray<{ id: SettingsSubTab; label: string; desc: string }> = [
    {
      id: "api",
      label: t("simplify.subDevelopers", undefined, "Developers"),
      desc: t("simplify.ossSettingsDevelopersDesc", undefined, "API keys, billing connections, webhooks and request logs."),
    },
    {
      id: "team",
      label: t("simplify.subTeam", undefined, "Team"),
      desc: t("simplify.settingsTeamDesc", undefined, "Invite teammates and choose what each of them can do."),
    },
    {
      id: "migration",
      label: t("simplify.subMigration", undefined, "Import & backups"),
      desc: t("simplify.ossSettingsMigrationDesc", undefined, "Bring partners over from another tool, or download a full backup."),
    },
    {
      id: "ai",
      label: t("simplify.subAi", undefined, "AI & security"),
      desc: t("simplify.ossSettingsAiDesc", undefined, "Connect an AI assistant and see who changed what in your workspace."),
    },
  ];
  const activeSubTabMeta = subTabs.find((s) => s.id === subTab) ?? subTabs[0]!;

  const connectorProviderNames: Record<typeof connProvider, string> = {
    stripe: "Stripe",
    revenuecat: "RevenueCat",
    adapty: "Adapty",
    apple_app_store: "Apple App Store",
    google_play: "Google Play",
    shopify: "Shopify",
    woocommerce: "WooCommerce",
    polar: "Polar.sh",
    paddle: "Paddle",
    lemonsqueezy: "LemonSqueezy",
    chargebee: "Chargebee",
  };
  // Live or test site: Paddle, Polar and Chargebee webhooks carry no sandbox marker.
  const connEnvChoice = connProvider === "paddle" || connProvider === "polar" || connProvider === "chargebee";

  return (
    <div className="of-stack">
      <p className="of-sr-only" role="status" aria-live="polite">
        {liveMessage}
      </p>
      {/* Sub-Tabbed Settings Architecture (`4.4.5`) */}
      <div className="of-stack" style={{ gap: 8 }}>
        <div className="of-subtabs" role="tablist" aria-label={t("console.settingsTabsLabel", undefined, "Settings sections")}>
          {subTabs.map(({ id, label }) => (
            <ConsoleLink
              key={id}
              to={{ section: "developers", settingsSub: id }}
              active={subTab === id}
              role="tab"
              aria-selected={subTab === id}
              data-settings-subtab={id}
              className={`of-subtab ${subTab === id ? "active" : ""}`}
            >
              {label}
            </ConsoleLink>
          ))}
        </div>
        <p className="ofs-desc" data-testid="settings-subpage-desc">
          {activeSubTabMeta.desc}
        </p>
      </div>

      {/* SUB-PAGE: DEVELOPERS — API keys, billing connections, webhooks, request logs */}
      {subTab === "api" && (
        <div className="of-stack">
          {/* First: the tracking code, so "add tracking" from the setup checklist lands on it. */}
          <WebsiteTrackingCard program={program} programCount={programCount} userRole={userRole} notify={notify} />
          <DeveloperQuickstartCard envMode={getApiContext().envMode || "live"} notify={notify} />
          {program && (
            <SignedIdentifyCard t={t} apiFetch={(path, init) => apiFetch(path, init)} programId={program.id} canWrite={rbac.canWriteDevelopers} notify={notify} />
          )}
          <section className="of-card of-stack" aria-labelledby="of-api-keys-title">
            <div className="of-card-header">
              <h3 className="of-card-title" id="of-api-keys-title">
                <KeyRound size={16} aria-hidden="true" /> {t("console.apiKeysTitle", undefined, "API keys")}
              </h3>
              {!rbac.canManageApiKeys && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
            </div>
            <form
              className="ofs-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!rbac.canManageApiKeys) return;
                void runLocked("create-sk", () =>
                  guarded(async () => {
                    const mode = getApiContext().envMode || "live";
                    const res = await apiFetch<{ fullKey: string }>("/v1/api-keys", {
                      method: "POST",
                      body: JSON.stringify({
                        label: keyLabel.trim() || t("console.defaultSecretKeyName", undefined, "Server key"),
                        keyType: "secret",
                        envMode: mode,
                        programId: program?.id,
                      }),
                    });
                    setNewKeySecret(res.fullKey);
                    setKeyLabel("");
                    qc.invalidateQueries({ queryKey: ["api-keys"] });
                    notify(t("console.secretKeyCreated", undefined, "Secret key created. Copy it now: it won't be shown again."));
                  }, t("console.keyCreateFailed", undefined, "Couldn't create the key")),
                );
              }}
            >
              <div className="ofs-field">
                <label className="of-label" htmlFor="of-api-key-name">
                  {t("simplify.apiKeyNameLabel", undefined, "Key name")}
                </label>
                <input
                  id="of-api-key-name"
                  className="of-input"
                  placeholder={t("console.defaultSecretKeyName", undefined, "Server key")}
                  aria-describedby="of-api-key-hint"
                  value={keyLabel}
                  maxLength={80}
                  disabled={!rbac.canManageApiKeys}
                  onChange={(e) => setKeyLabel(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!rbac.canManageApiKeys || isLocked("create-sk")}
              >
                {t("simplify.apiKeyCreate", undefined, "Create key")}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={!rbac.canManageApiKeys || isLocked("create-pk")}
                onClick={() =>
                  void runLocked("create-pk", () =>
                    guarded(async () => {
                      const mode = getApiContext().envMode || "live";
                      const res = await apiFetch<{ fullKey: string }>("/v1/api-keys", {
                        method: "POST",
                        body: JSON.stringify({
                          label: keyLabel.trim() || t("console.websiteScriptKeyLabel", undefined, "Website script"),
                          keyType: "publishable",
                          envMode: mode,
                          programId: program?.id,
                        }),
                      });
                      setNewKeySecret(res.fullKey);
                      setKeyLabel("");
                      qc.invalidateQueries({ queryKey: ["api-keys"] });
                      notify(t("console.publishableKeyCreated", undefined, "Website key created. Your tracking snippet is ready to copy."));
                    }, t("console.keyCreateFailed", undefined, "Couldn't create the key")),
                  )
                }
              >
                {t("console.createPublishableKey", undefined, "Create website key")}
              </button>
            </form>
            <p id="of-api-key-hint" className="ofs-hint">
              {t(
                "console.apiKeysHelp",
                undefined,
                "A website key goes in your tracking script and is safe to show. A secret key is for your server only. Keys only work in the mode (live or test) they were made in.",
              )}
            </p>
            {/* Only the instruction is announced; the secret itself never goes into a live region or a toast. */}
            <p className="of-sr-only" role="status">
              {newKeySecret ? t("simplify.secretShownOnce", undefined, "Copy this key now. You won't see it again.") : ""}
            </p>
            {newKeySecret && (
              <div className="ofs-secret">
                <span>
                  {t("simplify.secretShownOnce", undefined, "Copy this key now. You won't see it again.")}{" "}
                  <code className="of-mono">{newKeySecret}</code>
                </span>
                <span className="of-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="of-btn of-btn-sm of-btn-primary"
                    onClick={async () => {
                      const ok = await copyToClipboard(newKeySecret);
                      notify(
                        ok ? t("common.copied") : t("setupUx.copyKeyFailed", undefined, "Couldn't copy automatically. Select the key above to copy it."),
                        ok ? "info" : "error",
                      );
                    }}
                  >
                    <Copy size={11} aria-hidden="true" /> {t("common.copy")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setNewKeySecret(null)}>
                    {t("simplify.secretSaved", undefined, "I've saved it")}
                  </button>
                </span>
              </div>
            )}
            <QueryStatusLine q={apiKeysQuery} />
            {apiKeysQuery.isSuccess && activeApiKeys.length === 0 && !showRevokedKeys ? (
              <div className="ofs-empty">
                <span>{t("simplify.apiKeysEmpty", undefined, "No keys yet. Create one to connect your server or website.")}</span>
              </div>
            ) : (
              <ul className="ofs-list">
                {(showAllKeys ? listedApiKeys : listedApiKeys.slice(0, KEY_LIST_PAGE)).map((k) => (
                  <li key={k.key_id}>
                    <span>
                      <span className="of-mono">
                        {k.key_type === "publishable" ? k.key_prefix : `${k.key_prefix.slice(0, 22)}…`}
                      </span>
                      {k.label && <span className="of-muted" style={{ marginInlineStart: 6 }}>{k.label}</span>}
                    </span>
                    <span className="of-row" style={{ gap: 6 }}>
                      <span className={`of-badge ${k.revoked_at ? "of-badge-err" : ""}`}>
                        {k.revoked_at
                          ? t("console.keyRevoked", undefined, "Revoked")
                          : `${k.key_type === "publishable" ? t("setupUx.keyTypePublishable", undefined, "Website key (publishable)") : t("setupUx.keyTypeSecret", undefined, "Server key (secret)")} • ${
                              k.env_mode === "test" ? t("setupUx.testMode", undefined, "Test mode") : t("common.live")
                            }`}
                      </span>
                      {/* Copy button for publishable `of_pk_*` keys (`FE-29` Cloud parity) */}
                      {!k.revoked_at && k.key_type === "publishable" && (
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          onClick={() => void copyText(k.key_prefix, t("console.keyCopied", undefined, "Website key copied"))}
                        >
                          <Copy size={10} aria-hidden="true" /> {t("console.copyKey", undefined, "Copy key")}
                        </button>
                      )}
                      {!k.revoked_at && (
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          disabled={!rbac.canManageApiKeys || isLocked(`rev-key-${k.key_id}`)}
                          onClick={() =>
                            void runLocked(`rev-key-${k.key_id}`, () =>
                              guarded(async () => {
                                if (!window.confirm(t("confirm.revokeApiKey"))) return;
                                await apiFetch(`/v1/api-keys/${k.key_id}`, { method: "DELETE" });
                                qc.invalidateQueries({ queryKey: ["api-keys"] });
                                notify(t("console.keyRevokedToast", undefined, "Key revoked."));
                              }, t("console.keyRevokeFailed", undefined, "Couldn't revoke the key")),
                            )
                          }
                        >
                          {t("console.revoke", undefined, "Revoke")}
                        </button>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {(listedApiKeys.length > KEY_LIST_PAGE || revokedApiKeyCount > 0) && (
              <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                {listedApiKeys.length > KEY_LIST_PAGE && (
                  <button type="button" className="of-btn of-btn-sm" aria-expanded={showAllKeys} onClick={() => setShowAllKeys((v) => !v)}>
                    {showAllKeys
                      ? t("setupUx.showFewerKeys", undefined, "Show fewer")
                      : t("setupUx.showAllKeys", { count: listedApiKeys.length }, "Show all {{count}} keys")}
                  </button>
                )}
                {revokedApiKeyCount > 0 && (
                  <button type="button" className="of-btn of-btn-sm" aria-pressed={showRevokedKeys} onClick={() => setShowRevokedKeys((v) => !v)}>
                    {showRevokedKeys
                      ? t("setupUx.hideRevokedKeys", undefined, "Hide revoked keys")
                      : t("setupUx.showRevokedKeys", { count: revokedApiKeyCount }, "Show revoked keys ({{count}})")}
                  </button>
                )}
              </div>
            )}
          </section>

          <section className="of-card of-stack" aria-labelledby="of-billing-conn-title">
            <div className="of-card-header">
              <div className="ofs-page-head">
                <h3 className="of-card-title" id="of-billing-conn-title">
                  <Plug size={16} aria-hidden="true" /> {t("simplify.billingConnectionsTitle", undefined, "Billing connections")}
                </h3>
                <p className="ofs-desc">
                  {t(
                    "console.billingConnectionsHelp",
                    undefined,
                    "Connect where you take payments so orders, renewals and refunds are tracked automatically.",
                  )}
                </p>
              </div>
              {!rbac.canWriteDevelopers && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
            </div>
            <form
              className="of-stack"
              style={{ gap: 10 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!program || !rbac.canWriteDevelopers) return;
                void runLocked("save-connector", () =>
                  guarded(async () => {
                    const isApple = connProvider === "apple_app_store";
                    const existing = (connectorsQuery.data?.data ?? []).find((cn) => cn.provider === connProvider);
                    const saved = await apiFetch<{ data?: { basicAuth?: { username: string; password: string }; ingestUrl?: string | null } }>("/v1/connectors", {
                      method: "POST",
                      body: JSON.stringify({
                        programId: program.id,
                        provider: connProvider,
                        // Apple has no webhook secret (notifications are verified with Apple's signature and
                        // the bundle ID); the server still stores one, so a random value that verifies nothing.
                        // Chargebee: the server creates the basic-auth username and password.
                        webhookSecret: isApple ? (existing ? "" : randomPlaceholderSecret()) : connProvider === "chargebee" ? "" : connSecret,
                        ...(connProvider === "stripe"
                          ? {
                              stripeCouponId: stripeCouponId || undefined,
                            }
                          : {}),
                        ...(connEnvChoice
                          ? { config: { envMode: connectorEnv } }
                          : isApple && connBundleId.trim()
                            ? { config: { bundleId: connBundleId.trim() } }
                            : {}),
                      }),
                    });
                    setConnSecret("");
                    if (saved?.data?.basicAuth) setChargebeeAuth({ ...saved.data.basicAuth, address: saved.data.ingestUrl ?? null });
                    qc.invalidateQueries({ queryKey: ["connectors"] });
                    notify(
                      t(
                        "console.connectorSaved",
                        { name: connectorProviderNames[connProvider] },
                        "Connected {{name}}. Copy its address below into the provider's webhook settings.",
                      ),
                    );
                  }, t("console.connectorSaveFailed", undefined, "Couldn't save the connection")),
                );
              }}
            >
              <div className="ofs-form">
                <div className="ofs-field">
                  <label className="of-label" htmlFor="of-conn-provider">
                    {t("console.connectorProviderLabel", undefined, "Where you take payments")}
                  </label>
                  <select
                    id="of-conn-provider"
                    className="of-select"
                    value={connProvider}
                    disabled={!rbac.canWriteDevelopers}
                    onChange={(e) => {
                      setConnProvider(e.target.value as typeof connProvider);
                      setConnEnvMode(null);
                      setChargebeeAuth(null);
                    }}
                  >
                    {(Object.keys(connectorProviderNames) as Array<typeof connProvider>).map((id) => (
                      <option key={id} value={id}>
                        {connectorProviderNames[id]}
                      </option>
                    ))}
                  </select>
                </div>
                {connProvider === "apple_app_store" ? (
                  <div className="ofs-field">
                    <label className="of-label" htmlFor="of-conn-bundle">
                      {t("simplify.intAppleBundleId", undefined, "App bundle ID")}
                    </label>
                    <input
                      id="of-conn-bundle"
                      className="of-input of-mono"
                      aria-describedby="of-conn-secret-hint"
                      placeholder="com.yourcompany.app"
                      value={connBundleId}
                      disabled={!rbac.canWriteDevelopers}
                      onChange={(e) => setConnBundleId(e.target.value)}
                      required={!(connectorsQuery.data?.data ?? []).some((cn) => cn.provider === "apple_app_store")}
                    />
                  </div>
                ) : connProvider === "chargebee" ? null : (
                <div className="ofs-field">
                  <label className="of-label" htmlFor="of-conn-secret">
                    {t("simplify.ossConnectorSecretLabel", undefined, "Webhook signing secret")}
                  </label>
                  <input
                    id="of-conn-secret"
                    className="of-input"
                    type="password"
                    aria-describedby="of-conn-secret-hint"
                    value={connSecret}
                    disabled={!rbac.canWriteDevelopers}
                    onChange={(e) => setConnSecret(e.target.value)}
                    autoComplete="off"
                    required
                  />
                </div>
                )}
                <button
                  type="submit"
                  className="of-btn of-btn-primary of-btn-sm"
                  disabled={!program || !rbac.canWriteDevelopers || isLocked("save-connector")}
                >
                  {t("console.saveConnector", undefined, "Connect")}
                </button>
              </div>
              {connEnvChoice && (
                <fieldset className="ofs-field" style={{ border: "none", margin: 0, padding: 0 }}>
                  <legend className="of-label">
                    {t("setupUx.intAccountLabel", { name: connectorProviderNames[connProvider] }, "Which {{name}} account is this?")}
                  </legend>
                  <div className="of-row" style={{ gap: 12, flexWrap: "wrap" }}>
                    {(["live", "test"] as const).map((mode) => (
                      <label key={mode} className="of-row" style={{ gap: 6 }}>
                        <input
                          type="radio"
                          name="of-conn-env"
                          value={mode}
                          required
                          checked={connectorEnv === mode}
                          disabled={!rbac.canWriteDevelopers}
                          onChange={() => setConnEnvMode(mode)}
                        />
                        {mode === "live"
                          ? t("setupUx.intAccountLive", undefined, "Live account")
                          : t("setupUx.intAccountSandbox", undefined, "Sandbox account")}
                      </label>
                    ))}
                  </div>
                  <p className="ofs-hint">
                    {t("setupUx.intAccountHint", undefined, "Sales from a sandbox account are recorded in test mode and never paid out.")}
                  </p>
                </fieldset>
              )}
              {connProvider === "chargebee" && (() => {
                const cbConn = (connectorsQuery.data?.data ?? []).find((cn) => cn.provider === "chargebee");
                // Read-only API key: saved on the existing connector (site in config, key write-only).
                const saveCbKey = (payload: Record<string, unknown>, okMessage: string) => {
                  if (!program || !rbac.canWriteDevelopers) return;
                  void runLocked("save-connector", () =>
                    guarded(async () => {
                      await apiFetch("/v1/connectors", {
                        method: "POST",
                        body: JSON.stringify({ programId: program.id, provider: "chargebee", webhookSecret: "", ...payload }),
                      });
                      qc.invalidateQueries({ queryKey: ["connectors"] });
                      notify(okMessage);
                    }, t("console.connectorSaveFailed", undefined, "Couldn't save the connection")),
                  );
                };
                return (
                  <ChargebeeConnectorNote
                    address={chargebeeAuth?.address ?? null}
                    credentials={chargebeeAuth}
                    copy={(text, msg) => void copyText(text, msg)}
                    apiKey={
                      cbConn
                        ? {
                            site: cbConn.chargebeeSite ?? null,
                            isSet: cbConn.hasChargebeeApiKey === true,
                            disabled: !rbac.canWriteDevelopers || isLocked("save-connector"),
                            onSave: (site, key) =>
                              saveCbKey(
                                { config: { chargebeeSite: site }, ...(key ? { chargebeeApiKey: key } : {}) },
                                t("gapWins.cbKeySaved", undefined, "Saved. Chargebee events are now checked with the API key."),
                              ),
                            onRemove: () =>
                              saveCbKey(
                                { chargebeeApiKey: "" },
                                t("gapWins.cbKeyRemoved", undefined, "Key removed. Events are accepted on the webhook username and password alone."),
                              ),
                          }
                        : null
                    }
                  />
                );
              })()}
              {connProvider === "chargebee" && (connectorsQuery.data?.data ?? []).some((cn) => cn.provider === "chargebee") && (
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  style={{ alignSelf: "flex-start" }}
                  disabled={!program || !rbac.canWriteDevelopers || isLocked("save-connector")}
                  onClick={() => {
                    if (!program || !window.confirm(t("gapWins.cbNewPasswordConfirm", undefined, "Create a new password? Chargebee deliveries fail until you enter the new one in Chargebee."))) return;
                    void runLocked("save-connector", () =>
                      guarded(async () => {
                        const res = await apiFetch<{ data?: { basicAuth?: { username: string; password: string }; ingestUrl?: string | null } }>("/v1/connectors", {
                          method: "POST",
                          body: JSON.stringify({ programId: program.id, provider: "chargebee", webhookSecret: "", rotateSecret: true }),
                        });
                        if (res?.data?.basicAuth) setChargebeeAuth({ ...res.data.basicAuth, address: res.data.ingestUrl ?? null });
                      }, t("console.connectorSaveFailed", undefined, "Couldn't save the connection")),
                    );
                  }}
                >
                  {t("gapWins.cbNewPassword", undefined, "Create a new password")}
                </button>
              )}
              <p id="of-conn-secret-hint" className="ofs-hint" hidden={connProvider === "chargebee"}>
                {connProvider === "apple_app_store"
                  ? t(
                      "setupUx.intAppleNoSecret",
                      undefined,
                      "Apple doesn't use a webhook secret. Apple signs every App Store Server Notification, and we check that signature and your app's bundle ID.",
                    )
                  : t(
                      "simplify.ossConnectorSecretHint",
                      { name: connectorProviderNames[connProvider] },
                      "Find it in {{name}}'s webhook settings. It's stored encrypted and never shown again.",
                    )}
              </p>
              {CONNECTOR_WEBHOOK_EVENTS[connProvider] && (
                <p className="ofs-hint" style={{ overflowWrap: "anywhere" }}>
                  {t(
                    "setupUx.intEvents",
                    { events: CONNECTOR_WEBHOOK_EVENTS[connProvider].join(", ") },
                    "Add a new webhook and turn on these events: {{events}}",
                  )}
                </p>
              )}
              {connProvider === "stripe" && (
                <details className="ofs-advanced">
                  <summary>{t("simplify.advanced", undefined, "Advanced")}</summary>
                  <div className="ofs-field">
                    <label className="of-label" htmlFor="of-conn-stripe-coupon">
                      {t("simplify.ossStripeCouponLabel", undefined, "Stripe coupon for partner promo codes (optional)")}
                    </label>
                    <input
                      id="of-conn-stripe-coupon"
                      className="of-input"
                      value={stripeCouponId}
                      disabled={!rbac.canWriteDevelopers}
                      onChange={(e) => setStripeCouponId(e.target.value)}
                    />
                  </div>
                </details>
              )}
            </form>
            <QueryStatusLine q={connectorsQuery} />
            {connectorsQuery.isSuccess && (connectorsQuery.data?.data ?? []).filter((cn) => cn.provider !== "custom").length === 0 ? (
              <div className="ofs-empty">
                <span>{t("console.noConnectors", undefined, "Nothing connected yet.")}</span>
              </div>
            ) : (
              <ul className="ofs-list">
                {(connectorsQuery.data?.data ?? [])
                  .filter((cn) => cn.provider !== "custom")
                  .map((cn) => (
                    <li key={cn.id}>
                      <span className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <strong>{connectorProviderNames[cn.provider as typeof connProvider] ?? cn.provider}</strong>
                        {cn.envMode === "test" && (
                          <span className="of-badge" style={{ fontSize: 10 }}>
                            {t("setupUx.intAccountSandbox", undefined, "Sandbox account")}
                          </span>
                        )}
                        <span className="of-mono of-muted" style={{ fontSize: 12 }}>
                          /v1/ingest/{cn.provider}/{cn.inbound_webhook_token.slice(0, 10)}…
                        </span>
                        {cn.stripePromoSyncEnabled && (
                          <span className="of-badge of-badge-ok" style={{ fontSize: 10 }}>
                            {t("console.promoSyncOn", undefined, "Promo codes sync to Stripe")}
                            {cn.stripeCouponId ? ` (${cn.stripeCouponId})` : ""}
                          </span>
                        )}
                      </span>
                      <span className="of-row" style={{ gap: 6 }}>
                        {cn.inbound_webhook_token && !cn.inbound_webhook_token.includes("••") && (
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            onClick={() =>
                              void copyText(
                                `${origin}/v1/ingest/${cn.provider}/${cn.inbound_webhook_token}`,
                                t("console.connectorUrlCopied", undefined, "Webhook address copied. Paste it into the provider's settings."),
                              )
                            }
                          >
                            <Copy size={11} aria-hidden="true" /> {t("console.copyWebhookAddress", undefined, "Copy webhook address")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          aria-label={t("console.disconnectLabel", { name: cn.provider }, "Disconnect {{name}}")}
                          disabled={!rbac.canWriteDevelopers || isLocked(`del-conn-${cn.id}`)}
                          onClick={() =>
                            void runLocked(`del-conn-${cn.id}`, () =>
                              guarded(async () => {
                                if (!window.confirm(t("confirm.disconnectConnector"))) return;
                                await apiFetch(`/v1/connectors/${cn.id}`, { method: "DELETE" });
                                qc.invalidateQueries({ queryKey: ["connectors"] });
                                notify(t("console.connectorRemoved", { name: cn.provider }, "Disconnected {{name}}."));
                              }, t("console.connectorRemoveFailed", undefined, "Couldn't disconnect")),
                            )
                          }
                        >
                          <Trash2 size={11} aria-hidden="true" />
                        </button>
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </section>

          {program && rbac.canReadPrograms && (connectorsQuery.data?.data ?? []).length > 0 ? (
            <BillingEventsCard program={program} envMode={ctx.envMode === "test" ? "test" : "live"} canWrite={rbac.canWriteConversions} notify={notify} />
          ) : null}

          {/* Any payment provider with no code: the provider's own webhooks, verified and field-mapped */}
          {program && rbac.canReadPrograms ? (
            <WebhookSourcesCard
              program={program}
              envMode={ctx.envMode === "test" ? "test" : "live"}
              canWrite={rbac.canWriteDevelopers}
              notify={notify}
              copy={copyText}
            />
          ) : null}

          {/* Custom / other payment provider (signed server-to-server events) */}
          <CustomProviderConnectorCard
            program={program}
            envScope={envScope}
            envMode={ctx.envMode === "test" ? "test" : "live"}
            canRead={rbac.canReadPrograms}
            canWrite={rbac.canWriteDevelopers}
            notify={notify}
            copy={copyText}
          />

          <section className="of-card of-stack" aria-labelledby="of-webhooks-title">
            <div className="of-card-header">
              <h3 className="of-card-title" id="of-webhooks-title">
                <Webhook size={16} aria-hidden="true" /> {t("console.webhooksTitle", undefined, "Send events to your systems (webhooks)")}
              </h3>
              {!rbac.canWriteWebhooks && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
            </div>
            <form
              className="ofs-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!rbac.canWriteWebhooks || !whUrl.trim()) return;
                void runLocked("add-webhook", async () => {
                  try {
                    const res = await apiFetch<{ signingSecret?: string }>("/v1/webhooks", {
                      method: "POST",
                      body: JSON.stringify({ programId: program?.id, url: whUrl.trim(), subscribedEvents: ["*"] }),
                    });
                    if (res.signingSecret) setNewWhSecret(res.signingSecret);
                    setWhUrl("");
                    qc.invalidateQueries({ queryKey: ["webhooks"] });
                    notify(t("console.webhookAdded", undefined, "Address added. Copy the signing secret below: it's shown only once."));
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t("console.webhookAddFailed", undefined, "Couldn't add that address"), "error");
                  }
                });
              }}
            >
              <div className="ofs-field">
                <label className="of-label" htmlFor="of-webhook-url">
                  {t("simplify.webhookUrlLabel", undefined, "Endpoint URL")}
                </label>
                <input
                  id="of-webhook-url"
                  className="of-input"
                  type="url"
                  placeholder="https://"
                  aria-describedby="of-webhook-url-hint"
                  value={whUrl}
                  disabled={!rbac.canWriteWebhooks}
                  onChange={(e) => setWhUrl(e.target.value)}
                  required
                />
              </div>
              <button
                type="submit"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!rbac.canWriteWebhooks || !whUrl.trim() || isLocked("add-webhook")}
              >
                {t("console.addWebhook", undefined, "Add address")}
              </button>
            </form>
            <p id="of-webhook-url-hint" className="ofs-hint">
              {t("simplify.webhookEventsAll", undefined, "Sends all events.")}
            </p>
            {newWhSecret && (
              <div className="ofs-secret" role="status">
                <span>
                  {t("console.signingSecret", undefined, "Signing secret:")} <code className="of-mono">{newWhSecret}</code>
                </span>
                <span className="of-row" style={{ gap: 6 }}>
                  <button type="button" className="of-btn of-btn-sm of-btn-primary" onClick={() => void copyText(newWhSecret)}>
                    <Copy size={11} aria-hidden="true" /> {t("common.copy")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setNewWhSecret(null)}>
                    {t("simplify.secretSaved", undefined, "I've saved it")}
                  </button>
                </span>
              </div>
            )}
            <QueryStatusLine q={webhooksQuery} />
            {webhooksQuery.isSuccess && (webhooksQuery.data?.data ?? []).length === 0 ? (
              <div className="ofs-empty">
                <span>{t("simplify.webhooksEmpty", undefined, "No webhook endpoints yet. Add your server's URL to get notified about new sales and partners.")}</span>
              </div>
            ) : (
              <ul className="ofs-list">
                {(webhooksQuery.data?.data ?? []).map((ep) => (
                  <li key={ep.id}>
                    <span style={{ minWidth: 0 }}>
                      <span className="of-mono" style={{ wordBreak: "break-all" }}>{ep.url}</span>
                      {ep.status === "paused_failing" && (
                        <span className="of-muted" style={{ display: "block", fontSize: 12 }}>
                          {t(
                            "platformFlows.webhookPausedNote",
                            { count: ep.consecutive_failures ?? 0 },
                            "Paused after {{count}} failed deliveries in a row. Fix your server, then send a test event or turn it back on. Missed events can be sent again from the list below.",
                          )}
                        </span>
                      )}
                    </span>
                    <span className="of-row" style={{ gap: 6 }}>
                      <Status status={ep.status} />
                      {ep.status !== "active" && (
                        <button
                          type="button"
                          className="of-btn of-btn-sm of-btn-primary"
                          disabled={!rbac.canWriteWebhooks || isLocked(`resume-wh-${ep.id}`)}
                          onClick={() =>
                            void runLocked(`resume-wh-${ep.id}`, () =>
                              guarded(async () => {
                                await apiFetch(`/v1/webhooks/${ep.id}/resume`, { method: "POST" });
                                qc.invalidateQueries({ queryKey: ["webhooks"] });
                                notify(t("platformFlows.webhookResumed", undefined, "Webhook turned back on. New events are sent again."));
                              }, t("platformFlows.webhookResumeFailed", undefined, "Couldn't turn the webhook back on.")),
                            )
                          }
                        >
                          {t("platformFlows.webhookResumeBtn", undefined, "Turn back on")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        disabled={!rbac.canWriteWebhooks || isLocked(`test-wh-${ep.id}`)}
                        onClick={() =>
                          void runLocked(`test-wh-${ep.id}`, () =>
                            guarded(async () => {
                              await apiFetch(`/v1/webhooks/${ep.id}/test`, { method: "POST" });
                              qc.invalidateQueries({ queryKey: ["webhook-deliveries"] });
                              notify(t("console.webhookTestSent", undefined, "Test event sent."));
                            }, t("console.webhookTestFailed", undefined, "Couldn't send the test event")),
                          )
                        }
                      >
                        <Send size={11} aria-hidden="true" /> {t("console.sendTest", undefined, "Send test")}
                      </button>
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        aria-label={t("console.deleteWebhookLabel", { url: ep.url }, "Delete {{url}}")}
                        disabled={!rbac.canWriteWebhooks || isLocked(`del-wh-${ep.id}`)}
                        onClick={() =>
                          void runLocked(`del-wh-${ep.id}`, () =>
                            guarded(async () => {
                              if (!window.confirm(t("confirm.deleteWebhook"))) return;
                              await apiFetch(`/v1/webhooks/${ep.id}`, { method: "DELETE" });
                              qc.invalidateQueries({ queryKey: ["webhooks"] });
                            }, t("console.deleteFailed", undefined, "Couldn't delete it")),
                          )
                        }
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {(deliveriesQuery.data?.data ?? []).length > 0 && (
              <details className="ofs-advanced">
                <summary>
                  {t("simplify.webhookDeliveries", { count: deliveriesQuery.data!.data.length }, "Recent deliveries ({{count}})")}
                </summary>
                <ul className="ofs-list">
                  {deliveriesQuery.data!.data.slice(0, 8).map((d) => (
                    <li key={d.id}>
                      <span>
                        <span className="of-mono">{d.event_type}</span>
                        {d.http_status ? (
                          <span className="of-muted"> · {t("console.httpResponse", { code: d.http_status }, "response {{code}}")}</span>
                        ) : null}
                      </span>
                      <span className="of-row" style={{ gap: 6 }}>
                        <Status status={d.status} />
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          disabled={!rbac.canWriteWebhooks || isLocked(`replay-wh-${d.id}`)}
                          onClick={() =>
                            void runLocked(`replay-wh-${d.id}`, () =>
                              guarded(async () => {
                                await apiFetch(`/v1/webhooks/deliveries/${d.id}/replay`, { method: "POST" });
                                qc.invalidateQueries({ queryKey: ["webhook-deliveries"] });
                                notify(t("console.webhookResent", undefined, "Sent again."));
                              }, t("console.webhookResendFailed", undefined, "Couldn't send it again")),
                            )
                          }
                        >
                          {t("console.resend", undefined, "Send again")}
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>

          {/* Request logs (recent API calls per key) */}
          <ApiActivityPanel keys={apiKeysQuery.data?.data ?? []} />
        </div>
      )}

      {/* SUB-PAGE: TEAM (6-Role RBAC + `PATCH /v1/team/:userId` — `FE-09`, `FE-29`) */}
      {subTab === "team" && (
        <section className="of-card of-stack" aria-labelledby="of-team-title">
          <div className="of-card-header">
            <h3 className="of-card-title" id="of-team-title">
              <Users size={16} aria-hidden="true" /> {t("console.teamTitle", undefined, "Team members")}
            </h3>
            {!rbac.canManageTeam && <span className="of-badge">{t("console.needsAdminRole", undefined, "Only owners and admins can change the team")}</span>}
          </div>
          <form
            className="ofs-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!rbac.canManageTeam) return;
              void runLocked("invite-team", async () => {
                try {
                  const res = await apiFetch<{ inviteUrl: string; email: string; role: string }>("/v1/team/invite", {
                    method: "POST",
                    body: JSON.stringify({ email: teamEmail.trim(), role: teamRole }),
                  });
                  setTeamEmail("");
                  setLastInviteUrl(res.inviteUrl);
                  qc.invalidateQueries({ queryKey: ["oss-team"] });
                  await copyText(
                    res.inviteUrl,
                    t("console.teamInviteCreated", { email: res.email, role: roleName(res.role) }, "Invitation for {{email}} ({{role}}) created and copied."),
                  );
                } catch (err) {
                  notify(err instanceof Error ? err.message : t("console.teamInviteFailed", undefined, "Couldn't create the invitation"), "error");
                }
              });
            }}
          >
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-team-email">
                {t("simplify.teamInviteEmailLabel", undefined, "Email")}
              </label>
              <input
                id="of-team-email"
                className="of-input"
                type="email"
                autoComplete="off"
                value={teamEmail}
                disabled={!rbac.canManageTeam}
                onChange={(e) => setTeamEmail(e.target.value)}
                required
              />
            </div>
            <div className="ofs-field" style={{ flex: "0 1 200px" }}>
              <label className="of-label" htmlFor="of-team-role">
                {t("simplify.teamInviteRoleLabel", undefined, "Role")}
              </label>
              <select
                id="of-team-role"
                className="of-select"
                value={teamRole}
                disabled={!rbac.canManageTeam}
                onChange={(e) => setTeamRole(e.target.value as typeof teamRole)}
              >
                <option value="admin">{t("ux.roleAdmin")}</option>
                <option value="partner_manager">{t("ux.rolePartnerManager")}</option>
                <option value="finance">{t("ux.roleFinance")}</option>
                <option value="developer">{t("ux.roleDeveloper")}</option>
                <option value="viewer">
                  {t("ux.roleViewer")} ({t("ux.readOnlyRoleBadge")})
                </option>
              </select>
            </div>
            <button
              type="submit"
              className="of-btn of-btn-primary of-btn-sm"
              disabled={!rbac.canManageTeam || isLocked("invite-team")}
            >
              {t("console.createTeamInvite", undefined, "Create and copy invitation")}
            </button>
          </form>
          {lastInviteUrl && (
            <div className="ofs-secret" role="status">
              <code className="of-mono">{lastInviteUrl}</code>
              <button type="button" className="of-btn of-btn-sm" onClick={() => void copyText(lastInviteUrl)}>
                <Copy size={11} aria-hidden="true" /> {t("console.copyInviteLink", undefined, "Copy invitation link")}
              </button>
            </div>
          )}

          <div className="of-table-wrap">
            <table className="of-table">
              <thead>
                <tr>
                  <th>{t("console.colMember", undefined, "Member")}</th>
                  <th>{t("console.teammateRole", undefined, "Role")}</th>
                  <th>{t("security.team2faColumn", undefined, "Two-factor sign-in")}</th>
                  <th>{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {(teamQuery.data?.data ?? []).map((tm) => {
                  const isSelf = Boolean(actorEmail && tm.email.toLowerCase() === actorEmail.toLowerCase());
                  const canEditRole =
                    rbac.canManageTeam &&
                    !isSelf &&
                    (rbac.isOwner || tm.role !== "owner");
                  const canRemove = rbac.canManageTeam && !isSelf && tm.role !== "owner";
                  return (
                    <tr key={tm.id}>
                      <td>
                        <strong>{tm.full_name || tm.email}</strong>
                        <div className="of-muted" style={{ fontSize: 12 }}>
                          {tm.email} {isSelf ? `• ${t("console.you", undefined, "(you)")}` : ""}
                        </div>
                      </td>
                      <td>
                        {canEditRole ? (
                          <select
                            className="of-select"
                            style={{ width: 175, padding: "4px 8px", fontSize: 12.5 }}
                            aria-label={t("console.roleFor", { email: tm.email }, "Role for {{email}}")}
                            value={tm.role}
                            disabled={isLocked(`role-${tm.id}`)}
                            onChange={(e) => {
                              const nextRole = e.target.value;
                              if (
                                nextRole === "owner" &&
                                !window.confirm(
                                  t(
                                    "console.confirmMakeOwner",
                                    { email: tm.email },
                                    "Make {{email}} an owner? Owners have full control, including billing and deleting data.",
                                  ),
                                )
                              ) {
                                e.target.value = tm.role;
                                return;
                              }
                              void runLocked(`role-${tm.id}`, async () => {
                                try {
                                  await apiFetch(`/v1/team/${tm.id}`, {
                                    method: "PATCH",
                                    body: JSON.stringify({ role: nextRole }),
                                  });
                                  qc.invalidateQueries({ queryKey: ["oss-team"] });
                                  notify(t("console.roleUpdated", { email: tm.email, role: roleName(nextRole) }, "{{email}} is now {{role}}."));
                                } catch (err) {
                                  notify(err instanceof Error ? err.message : t("console.roleUpdateFailed", undefined, "Couldn't change the role"), "error");
                                }
                              });
                            }}
                          >
                            {rbac.isOwner && <option value="owner">{t("ux.roleOwner")}</option>}
                            <option value="admin">{t("ux.roleAdmin")}</option>
                            <option value="partner_manager">{t("ux.rolePartnerManager")}</option>
                            <option value="finance">{t("ux.roleFinance")}</option>
                            <option value="developer">{t("ux.roleDeveloper")}</option>
                            <option value="viewer">{t("ux.roleViewer")}</option>
                          </select>
                        ) : (
                          <span className="of-badge of-badge-brand">{roleName(tm.role)}</span>
                        )}
                      </td>
                      <td>
                        {tm.two_factor_enabled ? (
                          <span className="of-badge of-badge-ok">{t("security.team2faOn", undefined, "On")}</span>
                        ) : (
                          <span className={`of-badge${teamQuery.data?.requireTwoFactor ? " of-badge-err" : ""}`}>
                            {teamQuery.data?.requireTwoFactor ? t("security.team2faNeeded", undefined, "Needs setup") : t("security.team2faOff", undefined, "Off")}
                          </span>
                        )}
                      </td>
                      <td>
                        {canRemove ? (
                          <button
                            type="button"
                            className="of-btn of-btn-danger of-btn-sm"
                            disabled={isLocked(`rm-team-${tm.id}`)}
                            onClick={() =>
                              void runLocked(`rm-team-${tm.id}`, () =>
                                guarded(async () => {
                                  if (!window.confirm(t("confirm.removeTeammate"))) return;
                                  await apiFetch(`/v1/team/${tm.id}`, { method: "DELETE" });
                                  qc.invalidateQueries({ queryKey: ["oss-team"] });
                                  notify(t("console.teammateRemoved", { email: tm.email }, "Removed {{email}}."));
                                }, t("console.teammateRemoveFailed", undefined, "Couldn't remove the teammate")),
                              )
                            }
                          >
                            <Trash2 size={11} aria-hidden="true" /> {t("console.remove", undefined, "Remove")}
                          </button>
                        ) : (
                          <span className="of-muted" style={{ fontSize: 12 }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {(teamQuery.data?.invitations?.length ?? 0) > 0 && (
            <div className="of-stack" style={{ gap: 6 }}>
              <strong style={{ fontSize: 13 }}>{t("console.pendingTeamInvites", undefined, "Invitations not yet accepted")}</strong>
              <ul className="ofs-list">
                {teamQuery.data!.invitations!.map((inv) => (
                  <li key={inv.token_hash}>
                    <span>
                      <strong>{inv.email}</strong> ({roleName(inv.role)})
                    </span>
                    <span className="of-row" style={{ gap: 6 }}>
                      {inv.invite_url && (
                        <button type="button" className="of-btn of-btn-sm" onClick={() => void copyText(inv.invite_url!)}>
                          <Copy size={11} aria-hidden="true" /> {t("console.copyInviteLink", undefined, "Copy invitation link")}
                        </button>
                      )}
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        disabled={!rbac.canManageTeam || isLocked(`rev-inv-${inv.token_hash}`)}
                        onClick={() =>
                          void runLocked(`rev-inv-${inv.token_hash}`, async () => {
                            try {
                              if (!window.confirm(t("confirm.revokeInvitation"))) return;
                              await apiFetch(`/v1/team/invitations/${encodeURIComponent(inv.token_hash)}`, { method: "DELETE" });
                              qc.invalidateQueries({ queryKey: ["oss-team"] });
                              notify(t("console.inviteRevoked", { email: inv.email }, "Cancelled the invitation for {{email}}."));
                            } catch (err) {
                              notify(err instanceof Error ? err.message : t("console.inviteRevokeFailed", undefined, "Couldn't cancel the invitation"), "error");
                            }
                          })
                        }
                      >
                        <Trash2 size={11} aria-hidden="true" /> {t("console.revokeInvite", undefined, "Cancel invitation")}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      )}

      {/* SUB-PAGE: IMPORT & BACKUPS (`FE-09`, `FE-29`) */}
      {/* Import from another platform's API (partners, codes, customers, commission history) */}
      {subTab === "migration" && (
        <PlatformImportWizard program={program} canWrite={rbac.canWriteAffiliates} canPayouts={rbac.canExecutePayouts} notify={notify} />
      )}
      {subTab === "migration" && (
        <div className="of-grid-2">
          <section className="of-card of-stack" aria-labelledby="of-import-title">
            <div className="of-card-header">
              <h3 className="of-card-title" id="of-import-title">
                <Upload size={16} aria-hidden="true" /> {t("console.importTitle", undefined, "Import partners from another tool")}
              </h3>
              {!rbac.canWriteAffiliates && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
            </div>
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-import-platform">
                {t("console.importFrom", undefined, "Importing from")}
              </label>
              <select
                id="of-import-platform"
                className="of-select"
                value={migPlatform}
                disabled={!rbac.canWriteAffiliates}
                onChange={(e) => setMigPlatform(e.target.value as typeof migPlatform)}
              >
                <option value="dub">Dub Partners</option>
                <option value="tapfiliate">Tapfiliate</option>
                <option value="rewardful">Rewardful</option>
                <option value="firstpromoter">FirstPromoter</option>
                <option value="tolt">Tolt</option>
              </select>
            </div>
            <div className="ofs-field">
              <label className="of-label" htmlFor="of-import-rows">
                {t("console.importRowsLabel", undefined, "Partner rows to import")}
              </label>
              <textarea
                id="of-import-rows"
                className="of-textarea of-mono"
                rows={5}
                aria-describedby="of-import-rows-hint"
                placeholder="name,email,handle,coupon_code"
                value={migCsv}
                disabled={!rbac.canWriteAffiliates}
                onChange={(e) => setMigCsv(e.target.value)}
              />
              <p id="of-import-rows-hint" className="ofs-hint">
                {t("console.importHelp", undefined, "Paste one partner per line (a header line is optional):")} <code>name,email,handle,coupon_code</code>
              </p>
            </div>
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              style={{ alignSelf: "flex-start" }}
              disabled={!program || !rbac.canWriteAffiliates || !migCsv.trim() || isLocked("import-competitor-csv")}
              onClick={() =>
                void runLocked("import-competitor-csv", async () => {
                  const parsedRows = parseCompetitorCsvRows(migCsv);
                  if (parsedRows.length === 0) {
                    notify(t("console.importNoRows", undefined, "No rows with an email address found. Check the format and try again."), "error");
                    return;
                  }
                  if (
                    !window.confirm(
                      t("console.confirmImport", { count: parsedRows.length }, "Import {{count}} {{count|partner|partners}} into this program?"),
                    )
                  ) {
                    return;
                  }
                  try {
                    const res = await apiFetch<{ importedAffiliates: number }>("/v1/imports/competitor", {
                      method: "POST",
                      body: JSON.stringify({
                        programId: program!.id,
                        sourcePlatform: migPlatform,
                        affiliates: parsedRows,
                      }),
                    });
                    qc.invalidateQueries({ queryKey: ["affiliates"] });
                    qc.invalidateQueries({ queryKey: ["coupons"] });
                    notify(t("console.importDone", { count: res.importedAffiliates, total: parsedRows.length }, "Imported {{count}} of {{total}} {{total|partner|partners}}."));
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t("console.importFailed", undefined, "Import failed"), "error");
                  }
                })
              }
            >
              {t("console.importButton", undefined, "Import")}
            </button>
          </section>

          <section className="of-card of-stack" aria-labelledby="of-backup-title">
            <div className="of-card-header">
              <h3 className="of-card-title" id="of-backup-title">
                <Download size={16} aria-hidden="true" /> {t("console.backupTitle", undefined, "Back up your workspace")}
              </h3>
              {!rbac.canWriteDevelopers && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
            </div>
            <p className="ofs-desc">
              {t(
                "console.backupHelp",
                undefined,
                "Download a full copy of your programs, partners, agreements, promo codes, customers and balances (live and test). The file is signed so you can prove it wasn't changed.",
              )}
            </p>
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              style={{ alignSelf: "flex-start" }}
              disabled={!rbac.canWriteDevelopers || !rbac.canExecutePayouts || isLocked("export-bundle")}
              onClick={() =>
                void runLocked("export-bundle", async () => {
                  try {
                    await apiDownloadFile(
                      "/v1/export-bundle",
                      `openfiliate-backup-${new Date().toISOString().slice(0, 10)}.json`,
                    );
                    notify(t("console.backupDownloaded", undefined, "Backup downloaded."));
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t("console.backupFailed", undefined, "Couldn't create the backup"), "error");
                  }
                })
              }
            >
              <Download size={13} aria-hidden="true" /> {t("console.downloadBackup", undefined, "Download backup")}
            </button>
          </section>
        </div>
      )}

      {/* SUB-PAGE: AI & SECURITY — AI assistant (MCP) + activity log (`FE-14`, `FE-24`, `FE-29`, `4.4.5`) */}
      {subTab === "ai" && (
        <div className="of-stack">
          <section className="of-card of-stack" aria-labelledby="of-ai-title">
            <div className="of-card-header">
              <h3 className="of-card-title" id="of-ai-title">
                <Bot size={16} aria-hidden="true" /> {t("console.aiTitle", undefined, "Connect an AI assistant (Claude, ChatGPT, Cursor)")}
              </h3>
              {!rbac.canWriteDevelopers && <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>}
            </div>
            <p className="ofs-desc">
              {t(
                "console.aiHelp",
                undefined,
                "Add this address as a connector in your AI assistant, then sign in with a secret key from the API tab. The assistant can then answer questions about your partners and sales.",
              )}
            </p>
            <div className="ofs-secret">
              <code className="of-mono">{`${origin}/v1/mcp`}</code>
              <button
                type="button"
                className="of-btn of-btn-sm of-btn-primary"
                onClick={() => void copyText(`${origin}/v1/mcp`, t("console.aiUrlCopied", undefined, "Connector address copied"))}
              >
                <Copy size={11} aria-hidden="true" /> {t("console.copyAiUrl", undefined, "Copy address")}
              </button>
            </div>
            <details className="ofs-advanced">
              <summary>{t("simplify.ossAiTryTools", undefined, "Advanced: try the assistant's tools")}</summary>
              <div className="of-stack" style={{ gap: 8 }}>
                <p className="ofs-hint">
                  {t(
                    "console.aiTechNote",
                    undefined,
                    "Uses the Model Context Protocol (MCP). Some tools change real data, the same as clicking in this console.",
                  )}
                </p>
                <div className="ofs-form">
                  <div className="ofs-field">
                    <label className="of-label" htmlFor="of-mcp-tool">
                      {t("console.aiToolLabel", undefined, "Tool")}
                    </label>
                    <select
                      id="of-mcp-tool"
                      className="of-select"
                      value={mcpTool}
                      disabled={!rbac.canWriteDevelopers}
                      onChange={(e) => {
                        const v = e.target.value;
                        setMcpTool(v);
                        const pid = program?.id || "prg_...";
                        // Inputs start empty or as "..." placeholders: never invented names, emails or codes.
                        if (v === "tools_list" || v === "list_programs") {
                          setMcpArgsJson("{}");
                        } else if (
                          v === "get_program_metrics" ||
                          v === "audit_program_ledger" ||
                          v === "inspect_fraud_queue" ||
                          v === "draft_payout_batch_preview"
                        ) {
                          setMcpArgsJson(JSON.stringify({ programId: pid }));
                        } else if (v === "search_partners") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, query: "" }));
                        } else if (v === "search_conversions") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, status: "flagged" }));
                        } else if (v === "list_top_affiliates") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, limit: 10 }));
                        } else if (v === "create_creator_campaign") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, title: "", platform: "youtube", flatBountyMinor: 0 }));
                        } else if (v === "approve_affiliate_application") {
                          setMcpArgsJson(JSON.stringify({ affiliateId: "aff_..." }));
                        } else if (v === "mint_creator_coupon") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, affiliateId: "aff_...", code: "" }));
                        } else if (v === "rotate_leaked_coupon") {
                          setMcpArgsJson(JSON.stringify({ couponId: "cpn_...", reason: "leaked_on_coupon_site" }));
                        } else if (v === "grant_manual_bonus") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, affiliateId: "aff_...", amountMinor: 0, reason: "" }));
                        } else if (v === "assign_customer_partner") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, externalId: "cus_...", affiliateId: "aff_..." }));
                        } else if (v === "review_flagged_conversion") {
                          setMcpArgsJson(JSON.stringify({ conversionId: "cnv_...", decision: "approve" }));
                        } else if (v === "review_creator_deliverable") {
                          setMcpArgsJson(JSON.stringify({ deliverableId: "dlv_...", decision: "approve" }));
                        } else if (v === "bind_attributed_lead") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, email: "", referralHandle: "" }));
                        } else if (v === "create_short_link") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, affiliateId: "aff_...", shortSlug: "", destinationUrl: program?.primary_landing_url || "" }));
                        } else if (v === "register_partner_deal") {
                          setMcpArgsJson(JSON.stringify({ programId: pid, affiliateId: "aff_...", companyName: "", prospectEmail: "", estimatedValueMinor: 0 }));
                        } else {
                          setMcpArgsJson(JSON.stringify({ programId: pid }));
                        }
                      }}
                    >
                      <option value="tools_list">{t("console.aiListTools", undefined, "List all tools")}</option>
                      <option value="list_programs">{t("console.aiToolOptListPrograms", undefined, "1. List programs")}</option>
                      <option value="get_program_metrics">{t("console.aiToolOptProgramMetrics", undefined, "2. Get program results")}</option>
                      <option value="search_partners">{t("console.aiToolOptSearchPartners", undefined, "3. Search partners")}</option>
                      <option value="search_conversions">{t("console.aiToolOptSearchSales", undefined, "4. Search sales credited to partners")}</option>
                      <option value="audit_program_ledger">{t("console.aiToolOptCheckBalances", undefined, "5. Check commission balances")}</option>
                      <option value="list_top_affiliates">{t("console.aiToolOptTopPartners", undefined, "6. List top partners")}</option>
                      <option value="inspect_fraud_queue">{t("console.aiToolOptFraudQueue", undefined, "7. Review suspicious activity")}</option>
                      <option value="draft_payout_batch_preview">{t("console.aiToolOptPayoutPreview", undefined, "8. Preview monthly payouts")}</option>
                      <option value="create_creator_campaign">{t("console.aiToolOptCreateCampaign", undefined, "9. Create a sponsorship campaign")}</option>
                      <option value="approve_affiliate_application">{t("console.aiToolOptApprovePartner", undefined, "10. Approve a partner application")}</option>
                      <option value="mint_creator_coupon">{t("console.aiToolOptIssuePromoCode", undefined, "11. Give a creator a promo code")}</option>
                      <option value="rotate_leaked_coupon">{t("console.aiToolOptReplaceLeakedCode", undefined, "12. Replace a leaked promo code")}</option>
                      <option value="grant_manual_bonus">{t("console.aiToolOptGrantBonus", undefined, "13. Give a partner a bonus")}</option>
                      <option value="assign_customer_partner">{t("console.aiToolOptAssignCustomer", undefined, "14. Credit a customer to a partner")}</option>
                      <option value="review_flagged_conversion">{t("console.aiToolOptReviewFlaggedSale", undefined, "15. Review a flagged sale")}</option>
                      <option value="review_creator_deliverable">{t("console.aiToolOptReviewDeliverable", undefined, "16. Review a creator's content")}</option>
                      <option value="bind_attributed_lead">{t("console.aiToolOptCreditLead", undefined, "17. Credit a new lead to a partner")}</option>
                      <option value="create_short_link">{t("console.aiToolOptCreateShortLink", undefined, "18. Create a tracked short link")}</option>
                      <option value="register_partner_deal">{t("console.aiToolOptRegisterDeal", undefined, "19. Register a partner's business deal")}</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    className="of-btn of-btn-primary of-btn-sm"
                    disabled={!rbac.canWriteDevelopers || isLocked("run-mcp")}
                    onClick={() =>
                      void runLocked("run-mcp", async () => {
                        let parsedArgs: Record<string, unknown> = {};
                        try {
                          parsedArgs = JSON.parse(mcpArgsJson || "{}") as Record<string, unknown>;
                        } catch {
                          notify(t("errors.invalid_json"), "error");
                          return;
                        }
                        if (!parsedArgs.programId && program?.id && mcpTool !== "list_programs") {
                          parsedArgs.programId = program.id;
                        }
                        const rpc =
                          mcpTool === "tools_list"
                            ? { jsonrpc: "2.0", id: 1, method: "tools/list" }
                            : { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: mcpTool, arguments: parsedArgs } };
                        try {
                          const res = await apiFetch("/v1/mcp", { method: "POST", body: JSON.stringify(rpc) });
                          setMcpResult(JSON.stringify(res, null, 2));
                          notify(t("console.aiToolRan", undefined, "Done. See the result below."));
                        } catch (err) {
                          notify(err instanceof Error ? err.message : t("console.aiToolFailed", undefined, "The tool failed"), "error");
                        }
                      })
                    }
                  >
                    {t("console.runTool", undefined, "Run")}
                  </button>
                </div>
                {mcpTool !== "tools_list" && (
                  <div className="ofs-field">
                    <label className="of-label" htmlFor="of-mcp-args">
                      {t("console.aiToolInput", undefined, "Tool input (JSON)")}
                    </label>
                    <input
                      id="of-mcp-args"
                      className="of-input of-mono"
                      style={{ fontSize: 12 }}
                      value={mcpArgsJson}
                      disabled={!rbac.canWriteDevelopers}
                      onChange={(e) => setMcpArgsJson(e.target.value)}
                    />
                  </div>
                )}
                {mcpResult && <pre className="of-code" style={{ maxHeight: 200 }}>{mcpResult}</pre>}
              </div>
            </details>
          </section>

          <section className="of-card of-stack" aria-labelledby="of-audit-title">
            <div className="of-card-header">
              <h3 className="of-card-title" id="of-audit-title">
                <Shield size={16} aria-hidden="true" />{" "}
                {t("console.auditTitle", { count: (auditLogsQuery.data?.data ?? []).length }, "Activity log ({{count}})")}
              </h3>
              {rbac.canWriteDevelopers && (
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  onClick={() =>
                    void apiDownloadFile(
                      "/v1/audit-logs/export?format=csv",
                      `audit-logs-${new Date().toISOString().slice(0, 10)}.csv`,
                    ).then(
                      () => notify(t("simplify.auditDownloaded", undefined, "Activity log downloaded.")),
                      (err: unknown) =>
                        notify(err instanceof Error ? err.message : t("simplify.auditDownloadFailed", undefined, "Couldn't download the activity log."), "error"),
                    )
                  }
                >
                  <Download size={12} aria-hidden="true" /> {t("console.exportAudit", undefined, "Download activity log (CSV)")}
                </button>
              )}
            </div>
            <DataTable
              data={auditLogsQuery.data?.data ?? []}
              columns={auditCols}
              searchPlaceholder={t("console.searchAudit", undefined, "Search by action or person…")}
              {...tableQueryState(auditLogsQuery, t)}
              emptyMessage={t("console.noAudit", undefined, "No changes recorded yet.")}
              exportCsvFilename="workspace-audit-trail.csv"
              exportCsvColumns={[
                { header: "Action", accessor: (r) => r.action },
                { header: "Actor Type", accessor: (r) => r.actor_type },
                { header: "Actor ID", accessor: (r) => r.actor_id },
                { header: "Resource Type", accessor: (r) => r.target_type },
                { header: "Resource ID", accessor: (r) => r.target_id },
                { header: "Timestamp", accessor: (r) => new Date(r.created_at).toISOString() },
              ]}
              labels={tableLabels}
            />
          </section>
        </div>
      )}
    </div>
  );
}

interface CustomConnectorRow {
  id: string;
  program_id?: string;
  provider: string;
  inbound_webhook_token: string;
  status?: string;
  ingestUrl?: string | null;
}

interface CustomConnectorTestResult {
  ok: boolean;
  httpStatus: number;
  response: unknown;
  samplePayload?: unknown;
}

const CUSTOM_EVENT_EXAMPLE_PAYLOAD = `{"type":"sale","id":"evt_1001","orderId":"order_1001","customerId":"cus_42","amountMinor":4900,"currency":"USD","clickId":"<from of.js>","couponCode":"MAYA20","email":"buyer@example.com","occurredAt":"2026-12-08T10:00:00Z"}`;

/** A random secret that verifies nothing (Apple connections have no webhook secret of their own). */
function randomPlaceholderSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `of_unused_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function buildCustomCurlExample(ingestUrl: string): string {
  return [
    `SECRET='whsec_...'  # your signing secret`,
    `BODY='${CUSTOM_EVENT_EXAMPLE_PAYLOAD}'`,
    `ID=evt_1001; TS=$(date +%s)`,
    `KEY=$(printf '%s' "\${SECRET#whsec_}" | base64 -d | xxd -p -c 256)`,
    `SIG=$(printf '%s' "$ID.$TS.$BODY" | openssl dgst -sha256 -mac HMAC -macopt hexkey:$KEY -binary | base64)`,
    `curl -X POST '${ingestUrl}' \\`,
    `  -H 'content-type: application/json' \\`,
    `  -H "webhook-id: $ID" -H "webhook-timestamp: $TS" -H "webhook-signature: v1,$SIG" \\`,
    `  -d "$BODY"`,
  ].join("\n");
}

function buildCustomNodeExample(ingestUrl: string): string {
  return [
    `import crypto from "node:crypto";`,
    ``,
    `const secret = process.env.OPENFILIATE_WEBHOOK_SECRET; // whsec_...`,
    `const event = { type: "sale", id: "evt_1001", orderId: "order_1001", amountMinor: 4900, currency: "USD", clickId, couponCode: "MAYA20" };`,
    `const body = JSON.stringify(event);`,
    `const ts = Math.floor(Date.now() / 1000).toString();`,
    `const key = Buffer.from(secret.slice("whsec_".length), "base64");`,
    `const sig = crypto.createHmac("sha256", key).update(\`\${event.id}.\${ts}.\${body}\`).digest("base64");`,
    ``,
    `await fetch("${ingestUrl}", {`,
    `  method: "POST",`,
    `  headers: { "content-type": "application/json", "webhook-id": event.id, "webhook-timestamp": ts, "webhook-signature": \`v1,\${sig}\` },`,
    `  body,`,
    `});`,
  ].join("\n");
}

/** "Custom / other provider" connector: any billing system can post signed sale/renewal/refund/cancel events. */
function CustomProviderConnectorCard({
  program,
  envScope,
  envMode,
  canRead,
  canWrite,
  notify,
  copy,
}: {
  program: ProgramItem | null;
  envScope: string;
  envMode: "live" | "test";
  canRead: boolean;
  canWrite: boolean;
  notify: (msg: string, kind?: "info" | "error") => void;
  copy: (text: string, successMsg: string) => unknown;
}) {
  const qc = useQueryClient();
  const { t } = useI18n();
  const { isLocked, runLocked } = useActionLock();
  const [freshSecret, setFreshSecret] = useState<string | null>(null);
  const [freshIngestUrl, setFreshIngestUrl] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<CustomConnectorTestResult | null>(null);

  const connectorsQuery = useQuery({
    queryKey: ["connectors", envScope, program?.id],
    enabled: Boolean(program?.id) && canRead,
    queryFn: () => apiFetch<{ data: CustomConnectorRow[] }>(`/v1/connectors?programId=${program!.id}`),
  });

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const connector = (connectorsQuery.data?.data ?? []).find((c) => c.provider === "custom") ?? null;
  const tokenVisible = Boolean(connector?.inbound_webhook_token) && !connector!.inbound_webhook_token.includes("••");
  const ingestUrl =
    freshIngestUrl ||
    connector?.ingestUrl ||
    (connector && tokenVisible ? `${origin}/v1/ingest/custom/${connector.inbound_webhook_token}` : null);
  const exampleUrl = ingestUrl || `${origin}/v1/ingest/custom/<token>`;

  const saveConnector = (rotateSecret: boolean) => {
    if (!program || !canWrite) return;
    if (
      rotateSecret &&
      !window.confirm(
        t(
          "customConnector.rotateConfirm",
          undefined,
          "Rotate the signing secret? The current secret stops working right away, so update your server with the new one.",
        ),
      )
    ) {
      return;
    }
    void runLocked("custom-connector-save", async () => {
      try {
        const res = await apiFetch<{
          data: CustomConnectorRow & { signingSecret?: string; ingestUrl?: string };
        }>("/v1/connectors", {
          method: "POST",
          body: JSON.stringify({
            programId: program.id,
            provider: "custom",
            config: { envMode },
            ...(rotateSecret ? { rotateSecret: true } : {}),
          }),
        });
        setFreshSecret(res.data?.signingSecret ?? null);
        if (res.data?.ingestUrl) setFreshIngestUrl(res.data.ingestUrl);
        qc.invalidateQueries({ queryKey: ["connectors"] });
        notify(
          rotateSecret
            ? t("customConnector.rotated", undefined, "New signing secret created. Copy it now.")
            : t("customConnector.created", undefined, "Custom provider connected. Copy the signing secret now."),
        );
      } catch (err) {
        notify(
          err instanceof Error ? err.message : t("customConnector.saveFailed", undefined, "Couldn't set up the custom provider."),
          "error",
        );
      }
    });
  };

  const sendTestEvent = () => {
    if (!connector || !canWrite) return;
    void runLocked("custom-connector-test", async () => {
      try {
        const res = await apiFetch<{ data: CustomConnectorTestResult }>(`/v1/connectors/${connector.id}/test-event`, {
          method: "POST",
        });
        setTestResult(res.data);
      } catch (err) {
        setTestResult(null);
        notify(
          err instanceof Error ? err.message : t("customConnector.testFailed", undefined, "Couldn't send the test event."),
          "error",
        );
      }
    });
  };

  if (!program || !canRead) return null;

  const curlExample = buildCustomCurlExample(exampleUrl);
  const nodeExample = buildCustomNodeExample(exampleUrl);

  return (
    <div className="of-card of-stack" data-integration-card="custom" style={{ gap: 10 }}>
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <div>
          <h3 className="of-card-title" style={{ margin: 0 }}>
            <Plug size={16} aria-hidden="true" /> {t("customConnector.title", undefined, "Custom / other provider")}
          </h3>
          <p className="of-muted" style={{ margin: "4px 0 0", fontSize: 12.5 }}>
            {t(
              "customConnector.desc",
              undefined,
              "Take payments somewhere else? Send signed sale, renewal, refund and cancel events from your server and they are credited to partners like any other connection.",
            )}
          </p>
        </div>
        {connector ? (
          <Status status={connector.status || "active"} />
        ) : !canWrite ? (
          <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>
        ) : null}
      </div>

      {connectorsQuery.isError ? (
        <div className="of-row" style={{ gap: 8 }} role="alert">
          <span style={{ color: "var(--err)", fontSize: 12 }}>
            {t("customConnector.loadFailed", undefined, "Couldn't load your connections.")}
          </span>
          <button type="button" className="of-btn of-btn-sm" onClick={() => void connectorsQuery.refetch()}>
            {t("customConnector.retry", undefined, "Try again")}
          </button>
        </div>
      ) : !connector ? (
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="of-btn of-btn-primary of-btn-sm"
            disabled={!canWrite || connectorsQuery.isLoading || isLocked("custom-connector-save")}
            onClick={() => saveConnector(false)}
          >
            <Plug size={11} aria-hidden="true" /> {t("customConnector.connect", undefined, "Set up custom provider")}
          </button>
        </div>
      ) : (
        <div className="of-stack" style={{ gap: 8 }}>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 12.5, fontWeight: 600 }}>
              {t("customConnector.ingestUrlLabel", undefined, "Send events to:")}
            </span>
            <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
              {ingestUrl ?? `${origin}/v1/ingest/custom/${connector.inbound_webhook_token}`}
            </code>
            {ingestUrl && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                onClick={() =>
                  void copy(ingestUrl, t("customConnector.ingestUrlCopied", undefined, "Event address copied."))
                }
              >
                <Copy size={11} aria-hidden="true" /> {t("customConnector.copyIngestUrl", undefined, "Copy address")}
              </button>
            )}
          </div>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={!canWrite || isLocked("custom-connector-test")}
              onClick={sendTestEvent}
            >
              <Send size={11} aria-hidden="true" /> {t("customConnector.sendTest", undefined, "Send test event")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={!canWrite || isLocked("custom-connector-save")}
              onClick={() => saveConnector(true)}
            >
              <RefreshCw size={11} aria-hidden="true" /> {t("customConnector.rotateSecret", undefined, "Rotate secret")}
            </button>
          </div>
        </div>
      )}

      {freshSecret && (
        <div
          className="of-stack"
          role="status"
          style={{ gap: 6, padding: 10, borderRadius: 10, border: "1px solid var(--brand)", background: "var(--brand-tint)" }}
        >
          <strong style={{ fontSize: 12.5 }}>
            {t(
              "customConnector.secretOnce",
              undefined,
              "Signing secret — copy it now. It will not be shown again.",
            )}
          </strong>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <code className="of-mono" style={{ fontSize: 12, wordBreak: "break-all" }}>
              {freshSecret}
            </code>
            <button
              type="button"
              className="of-btn of-btn-sm of-btn-primary"
              onClick={() =>
                void copy(freshSecret, t("customConnector.secretCopied", undefined, "Signing secret copied."))
              }
            >
              <Copy size={11} aria-hidden="true" /> {t("customConnector.copySecret", undefined, "Copy secret")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setFreshSecret(null)}>
              {t("customConnector.secretSaved", undefined, "I've saved it")}
            </button>
          </div>
        </div>
      )}

      {testResult && (
        <div className="of-stack" style={{ gap: 6 }} role="status">
          <div className="of-row" style={{ gap: 8 }}>
            <span className={`of-badge ${testResult.ok ? "of-badge-ok" : "of-badge-err"}`}>
              {testResult.ok
                ? t("customConnector.testOk", { status: testResult.httpStatus }, "Test passed (HTTP {{status}})")
                : t("customConnector.testNotOk", { status: testResult.httpStatus }, "Test failed (HTTP {{status}})")}
            </span>
            <span className="of-muted" style={{ fontSize: 12 }}>
              {t("customConnector.testDryRun", undefined, "Dry run: nothing was recorded.")}
            </span>
          </div>
          <pre className="of-code" style={{ maxHeight: 220, margin: 0, fontSize: 11.5 }}>
            {JSON.stringify(testResult.response, null, 2)}
          </pre>
        </div>
      )}

      <details>
        <summary style={{ cursor: "pointer", fontSize: 12.5, fontWeight: 600 }}>
          {t("customConnector.howToSend", undefined, "How to send events (payload, signature, examples)")}
        </summary>
        <div className="of-stack" style={{ gap: 8, marginTop: 8 }}>
          <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
            {t(
              "customConnector.payloadHelp",
              undefined,
              "POST JSON to the address above. \"type\" is sale, renewal, refund, chargeback, chargeback_won, payment_failed or cancel. For a refund, send the original sale's orderId and the refunded amountMinor (add \"fullRefund\": true for a full refund). Pass the clickId from of.js or the couponCode so the sale is credited to the right partner.",
            )}
          </p>
          <div className="of-row" style={{ justifyContent: "space-between", gap: 8 }}>
            <strong style={{ fontSize: 12 }}>{t("customConnector.examplePayload", undefined, "Example payload")}</strong>
            <button
              type="button"
              className="of-btn of-btn-sm"
              onClick={() => void copy(CUSTOM_EVENT_EXAMPLE_PAYLOAD, t("common.copied"))}
            >
              <Copy size={11} aria-hidden="true" /> {t("common.copy")}
            </button>
          </div>
          <pre className="of-code" style={{ margin: 0, fontSize: 11.5 }}>
            {JSON.stringify(JSON.parse(CUSTOM_EVENT_EXAMPLE_PAYLOAD), null, 2)}
          </pre>
          <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
            {t(
              "customConnector.signatureHelp",
              undefined,
              "Sign every request (Standard Webhooks): send webhook-id, webhook-timestamp (Unix seconds) and webhook-signature: \"v1,<base64 HMAC-SHA256 of id.timestamp.body>\", keyed with the base64-decoded part of your secret after whsec_.",
            )}
          </p>
          <div className="of-row" style={{ justifyContent: "space-between", gap: 8 }}>
            <strong style={{ fontSize: 12 }}>{t("customConnector.curlExample", undefined, "curl example")}</strong>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void copy(curlExample, t("common.copied"))}>
              <Copy size={11} aria-hidden="true" /> {t("common.copy")}
            </button>
          </div>
          <pre className="of-code" style={{ margin: 0, fontSize: 11.5 }}>
            {curlExample}
          </pre>
          <div className="of-row" style={{ justifyContent: "space-between", gap: 8 }}>
            <strong style={{ fontSize: 12 }}>{t("customConnector.nodeExample", undefined, "Node.js example")}</strong>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void copy(nodeExample, t("common.copied"))}>
              <Copy size={11} aria-hidden="true" /> {t("common.copy")}
            </button>
          </div>
          <pre className="of-code" style={{ margin: 0, fontSize: 11.5 }}>
            {nodeExample}
          </pre>
        </div>
      </details>
    </div>
  );
}
