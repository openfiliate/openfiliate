import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  classifyPayoutApproveResult,
  shownPaymentStatus,
  shownRunStatus,
  createIdempotencyKey,
  ModalDialog,
  OpenRunsCard,
  type OpenPayoutRun,
  PayProgramsCard,
  summarizePayoutReadiness,
  useActionLock,
  useWorkspaceRbac,
  type CsvExportColumn,
  type DataTableLabels,
  type ProgramReadyToPay,
  automationProblemText,
} from "@openfiliate/ui";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldAlert,
  Trash2,
  Wallet,
  XCircle,
  Zap,
} from "lucide-react";
import { DataTable, downloadRecordsCsv } from "../../components/DataTable";
import { apiDownloadFile, apiFetch, getApiContext } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import { fetchAllPages, LoadMoreRow, usePagedList, type ListPage } from "./paged-list";
import { ConsolePathLink, type ProgramItem } from "./OverviewAndPrograms";
import {
  CreateProgramFirst,
  notifyBulkResult,
  runForEachRow,
  Status as StatusBadge,
  tableQueryState,
  useConsoleNavigation,
  useSearchParamState,
} from "./ConsoleShared";
import { ConfirmDialog, type ConfirmRequest } from "./PartnerFlows";
import { payModeLabel, PayoutSettingsDrawer, type PayoutConfigData } from "./PayoutSettingsDrawer";
import "./console-partners.css";
import "./console-payouts.css";

// ============================================================================
// Payouts page: Ready to pay · History · Requests · Tax · Transactions (`?view=`)
// ============================================================================

const PAYOUT_VIEWS = ["ready", "history", "requests", "tax", "transactions"] as const;
type PayoutView = (typeof PAYOUT_VIEWS)[number];
const PAYOUT_REQUEST_STATUS_FILTERS = ["all", "requested", "held_missing_tax", "processing", "settled", "failed_unlocked", "rejected", "canceled"] as const;
/** Request statuses the "Processing" filter covers (approved and on its way). */
const PROCESSING_REQUEST_STATUSES = new Set(["locked_in_batch", "sent", "processing"]);
const PAYOUT_BATCH_STATUS_FILTERS = ["all", "processing", "awaiting_funding", "completed", "failed"] as const;
const DAY_MS = 86_400_000;

/** `dryRun` of a payout run: what it pays, and who it leaves out and why. */
interface PayPreview {
  affiliateCount: number;
  totalAmountMinor: number;
  currency: string;
  held?: Array<{ affiliateId: string; payableMinor: number; reasons: IneligibleReason[] }>;
}

type ConsoleTranslate = ReturnType<typeof useI18n>["t"];

interface LedgerEntry {
  id: string;
  tx_seq: number;
  tx_type: string;
  account_code: string;
  debit_minor: number;
  credit_minor: number;
  currency: string;
  memo: string | null;
  created_at: number;
}

interface PayoutBatch {
  id: string;
  status: string;
  execution_mode: string;
  affiliate_count: number;
  total_amount_minor: number;
  currency: string;
  merchant_stripe_invoice_id?: string | null;
  export_csv_r2_key?: string | null;
  created_at: number;
}

interface PayoutItemRow {
  id: string;
  batch_id: string;
  affiliate_id: string;
  display_name: string;
  email: string;
  referral_handle: string;
  currency: string;
  amount_minor: number;
  tax_withheld_minor?: number;
  payout_rail: string;
  external_transfer_id: string | null;
  status: string;
  failure_reason: string | null;
  created_at: number;
  settled_at: number | null;
}

interface PayoutRequestRow {
  id: string;
  affiliate_id: string;
  display_name: string;
  email: string;
  referral_handle: string;
  currency: string;
  requested_amount_minor: number;
  payout_rail: string;
  destination_summary: string | null;
  tax_verified_snapshot: number;
  status: string;
  invoice_number: string;
  batch_id: string | null;
  external_transfer_id: string | null;
  note: string | null;
  requested_at: number;
  /** 1 when this failed request was replaced by a newer one from the same partner (not payable again). */
  superseded?: number | boolean;
  /** 1 when a Slack approval couldn't confirm its ledger lock: resolve it (release and reopen, or decline). */
  needs_review?: number | boolean;
  /** Set only by the Slack approval flow; the partner-writable note never marks a request for review. */
  review_state?: string | null;
}

function isNeedsReviewRequest(req: Pick<PayoutRequestRow, "status" | "needs_review" | "review_state">): boolean {
  return req.status === "locked_in_batch" && (Boolean(req.needs_review) || req.review_state === "needs_review");
}

interface Tax1099Row {
  affiliate_id: string;
  display_name: string;
  email: string;
  legal_name?: string | null;
  tax_form_type?: string | null;
  tin_last4?: string | null;
  paid_minor: number;
  direct_1099_nec_minor?: number;
  tax_withheld_minor?: number;
  federalTaxWithheldMinor?: number;
  federalTaxWithheldUsdMinor?: number;
  processor_1099_k_minor?: number;
  currency: string;
  requires1099Nec: boolean;
}

interface TaxProfileRow {
  affiliate_id: string;
  display_name: string;
  email: string;
  referral_handle: string;
  legal_name: string;
  country_code: string;
  tax_form_type: string;
  tin_last4: string | null;
  status: string;
  expires_at?: number | null;
  review_note?: string | null;
}

/** `GET /v1/programs/:id/payout-readiness`: who can be paid now, decided by the same rules as the payout itself. */
interface PayoutReadinessAnswer {
  executionMode: string;
  data: Array<{
    affiliateId: string;
    displayName: string;
    referralHandle: string;
    payableMinor: number;
    amountMinor: number;
    heldMinor: number;
    nextReleaseAt: number | null;
    method: string | null;
    openRequestId: string | null;
    payableFrom: number | null;
    reasons: IneligibleReason[];
  }>;
  summary: { heldMinor: number; nextReleaseAt: number | null };
  failedPayouts: FailedPayout[];
  openPayoutRuns: OpenPayoutRun[];
  overpaid: Array<{ affiliateId: string; displayName: string; referralHandle: string; payableMinor: number }>;
  paid: { amountMinor: number; partnerCount: number };
  minPayoutMinor: number;
  maxPartnersPerRun: number;
}

/** A partner whose latest payment failed and who is still owed the money. */
interface FailedPayout {
  payoutItemId: string;
  batchId: string;
  affiliateId: string;
  displayName: string;
  referralHandle: string;
  amountMinor: number;
  currency: string;
  method: string | null;
  failureReason: string | null;
  actionBy: "partner" | "brand" | "unknown";
  failedAt: number;
}

interface WorkflowRunItem {
  id: string;
  workflow_name: string;
  cf_instance_id: string | null;
  trigger_source: string;
  status: string;
  steps_json: string;
  output_json: string | null;
  error_message: string | null;
  started_at: number;
  completed_at: number | null;
}

type IneligibleReason = "inactive" | "no_method" | "unsupported_method" | "cooling_period" | "under_min" | "tax" | "tax_review";
/** Ready to pay table filter: everyone with a balance, only those who can be paid now, or only those who need action. */
type ReadyFilter = "all" | "now" | "blocked";

interface ReadyRow {
  id: string;
  name: string;
  handle: string;
  payableMinor: number;
  /** What a run pays: the amount the partner asked for, or the whole balance. */
  amountMinor: number;
  /** With "cooling_period": when they can be paid. */
  payableFrom: number | null;
  hasOpenRequest: boolean;
  heldMinor: number;
  nextReleaseAt: number | null;
  method: string | null;
  reasons: IneligibleReason[];
}

interface PayRunResult {
  batchId: string;
  status: string;
  count: number;
  totalMinor: number;
  mode: string | undefined;
  awaitingFunding: boolean;
  fundingCheckoutUrl: string | null;
}

function isActionableRequest(req: Pick<PayoutRequestRow, "status" | "superseded">): boolean {
  // A failed request the partner has since replaced can't be approved again (it would pay twice).
  return req.status === "requested" || req.status === "held_missing_tax" || (req.status === "failed_unlocked" && !req.superseded);
}


function formatUsdThresholdClean(minor: number): string {
  return formatMoney(minor, "USD").replace(/\.00(?=$|\s)/, "");
}

function rawErrorCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; body?: { error?: { code?: unknown } } } | null;
  if (e && typeof e.code === "string") return e.code;
  if (e && typeof e.body?.error?.code === "string") return e.body.error.code;
  return undefined;
}

function payoutMethodLabel(t: ConsoleTranslate, raw: string | null | undefined): string {
  switch (raw) {
    case "stripe_connect":
      return "Stripe";
    case "paypal":
      return "PayPal";
    case "wise":
      return "Wise";
    case "crypto_usdc":
      return "USDC";
    case "ach":
      return t("payoutsUi.methodAch", undefined, "US bank (ACH)");
    case "wire":
      return t("payoutsUi.methodWire", undefined, "Bank transfer");
    case "stripe_customer_credit":
      return t("payoutsUi.methodCredit", undefined, "Store credit");
    case "manual":
      return t("payoutsUi.methodManual", undefined, "You pay manually");
    default:
      return raw ? raw.replace(/_/g, " ") : "—";
  }
}

/** A short text answer (decline reason, "please fix" note) with a labelled, validated field. */
function ReasonDialog({
  open,
  title,
  label,
  hint,
  confirmLabel,
  busy,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  title: string;
  label: string;
  hint?: string;
  confirmLabel: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (reason: string) => void;
}) {
  const { t } = useI18n();
  const uid = useId();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      setReason("");
      setError(null);
    }
  }, [open]);
  const submit = () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setError(t("payoutsUi.reasonRequired", undefined, "Add a short reason. The partner sees it."));
      document.getElementById(`${uid}-reason`)?.focus();
      return;
    }
    onSubmit(trimmed.slice(0, 500));
  };
  return (
    <ModalDialog
      open={open}
      onClose={onCancel}
      title={title}
      closeLabel={t("payoutsUi.close", undefined, "Close")}
      footer={
        <div className="of-row" style={{ justifyContent: "flex-end", gap: 8 }}>
          <button type="button" className="of-btn of-btn-sm" onClick={onCancel}>
            {t("payoutsUi.cancel", undefined, "Cancel")}
          </button>
          <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={busy} onClick={submit}>
            {confirmLabel}
          </button>
        </div>
      }
    >
      <form
        className="of-field"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="of-label" htmlFor={`${uid}-reason`}>
          {label}
        </label>
        <textarea
          id={`${uid}-reason`}
          className="of-textarea of-input"
          rows={3}
          maxLength={500}
          aria-invalid={Boolean(error) || undefined}
          aria-describedby={error ? `${uid}-err` : hint ? `${uid}-hint` : undefined}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {error ? (
          <p id={`${uid}-err`} className="ofp-field-error" role="alert">
            {error}
          </p>
        ) : hint ? (
          <p id={`${uid}-hint`} className="ofp-hint">
            {hint}
          </p>
        ) : null}
      </form>
    </ModalDialog>
  );
}

function SummaryTile({
  label,
  value,
  sub,
  action,
  testId,
}: {
  label: string;
  value: string;
  sub?: React.ReactNode;
  action?: React.ReactNode;
  testId?: string;
}) {
  return (
    <div className="ofp-tile" data-testid={testId}>
      <span className="of-kpi-label">{label}</span>
      <span className="ofp-tile-value">{value}</span>
      {sub ? <span className="ofp-tile-sub">{sub}</span> : null}
      {action ? <span className="ofp-tile-action">{action}</span> : null}
    </div>
  );
}

export function LedgerPayoutsTab({
  program,
  userRole,
  notify,
}: {
  program: ProgramItem | null;
  userRole?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  onNavigate?: (section: string) => void;
}) {
  const qc = useQueryClient();
  const { t, formatDate } = useI18n();
  const rbac = useWorkspaceRbac(userRole ?? "owner");
  const { isLocked, runLocked } = useActionLock();
  const { goToSection } = useConsoleNavigation();
  const uid = useId();

  const [view, setView] = useSearchParamState<PayoutView>("view", PAYOUT_VIEWS, "ready");
  const [requestStatusFilter, setRequestStatusFilter] = useSearchParamState<string>("status", PAYOUT_REQUEST_STATUS_FILTERS, "all");
  const [batchStatusFilter, setBatchStatusFilter] = useSearchParamState<string>("batchStatus", PAYOUT_BATCH_STATUS_FILTERS, "all");
  const [txTypeFilter, setTxTypeFilter] = useState<string>("all");
  const [expandedBatchId, setExpandedBatchId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [releaseScope, setReleaseScope] = useState<"ended" | "all">("ended");
  const [excluded, setExcluded] = useState<Set<string>>(() => new Set());
  const [readyFilterChoice, setReadyFilter] = useState<ReadyFilter>("all");
  const [payConfirm, setPayConfirm] = useState<{
    ids: string[];
    idemKey: string;
    loading: boolean;
    /** Picked partners that don't fit in this run. */
    waiting?: number;
    preview?: PayPreview;
    error?: string;
  } | null>(null);
  const [lastRun, setLastRun] = useState<PayRunResult | null>(null);
  const [markPaidConfirm, setMarkPaidConfirm] = useState<ConfirmRequest | null>(null);
  const [exportingLedger, setExportingLedger] = useState(false);
  const [reasonFor, setReasonFor] = useState<
    | { kind: "decline"; requests: PayoutRequestRow[]; skippedNote?: string; clear?: () => void }
    | { kind: "tax-fix"; profile: TaxProfileRow }
    | null
  >(null);
  const resultRef = useRef<HTMLDivElement | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);

  const currentYear = new Date().getUTCFullYear();
  const [selectedTaxYear, setSelectedTaxYear] = useState<number>(currentYear);
  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;
  const isSandbox = ctx.envMode === "test";
  const currency = program?.currency || "USD";

  /** Results go to the console toast, which is already a live region (polite, or assertive for errors). */
  const say = (msg: string, kind: "info" | "error" = "info") => notify(msg, kind);

  /** "Mark as paid" confirmation with an optional bank/transfer reference (sent as externalReference). */
  const markPaidRequest = (amount: string, body: string, onConfirm: (reference: string) => Promise<unknown>): ConfirmRequest => ({
    title: t("payoutsUi.markPaidTitle", { amount }, "Mark {{amount}} as paid?"),
    body,
    confirmLabel: t("console.markPaid", undefined, "Mark as paid"),
    danger: true,
    reason: {
      label: t("payoutsUi.manualReferenceLabel", undefined, "Bank or transfer reference"),
      placeholder: t("payoutsUi.manualReferencePlaceholder", undefined, "e.g. Wise transfer #12345"),
    },
    onConfirm: async (reference) => {
      await onConfirm(reference);
    },
  });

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

  const auditQuery = useQuery({
    queryKey: ["ledger-audit", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadLedger,
    queryFn: () =>
      apiFetch<{
        balanced: boolean;
        totalDebitsMinor: number;
        totalCreditsMinor: number;
        transactionCount: number;
      }>(`/v1/programs/${program!.id}/ledger/audit`),
  });

  const payoutConfigQuery = useQuery({
    queryKey: ["payout-config", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadLedger && rbac.canExecutePayouts,
    queryFn: () => apiFetch<{ data: PayoutConfigData }>(`/v1/programs/${program!.id}/payout-config`),
  });

  // The server returns these lists in pages (requests 100, ledger 200, runs 50): say so and load more on demand.
  const { query: payoutRequestsQuery, rows: allRequests } = usePagedList<PayoutRequestRow>(
    ["payout-requests", envScope, program?.id],
    Boolean(program?.id) && rbac.canReadLedger,
    `/v1/programs/${program?.id}/payout-requests`,
  );

  const ledgerPath = `/v1/ledger/entries?programId=${program?.id}`;
  const { query: ledgerQuery, rows: allLedgerEntries } = usePagedList<LedgerEntry>(
    ["ledger", envScope, program?.id],
    Boolean(program?.id) && rbac.canReadLedger,
    ledgerPath,
  );

  const { query: batchesQuery, rows: allBatches } = usePagedList<PayoutBatch>(
    ["payout-batches", envScope, program?.id],
    Boolean(program?.id) && rbac.canReadLedger,
    `/v1/payout-batches?programId=${program?.id}`,
  );

  const batchItemsQuery = useQuery({
    queryKey: ["payout-batch-items", envScope, expandedBatchId],
    enabled: Boolean(expandedBatchId) && rbac.canReadLedger,
    queryFn: () => apiFetch<{ data: PayoutItemRow[] }>(`/v1/payout-batches/${expandedBatchId}/items`),
  });

  const monthStart = useMemo(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  }, []);
  const readinessQuery = useQuery({
    queryKey: ["payout-readiness", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadLedger,
    queryFn: () => apiFetch<PayoutReadinessAnswer>(`/v1/programs/${program!.id}/payout-readiness?paidSince=${monthStart}`),
  });

  const taxProfilesQuery = useQuery({
    queryKey: ["tax-profiles", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadLedger && rbac.canExecutePayouts,
    queryFn: () => apiFetch<{ data: TaxProfileRow[] }>(`/v1/programs/${program!.id}/tax-profiles`),
  });

  const tax1099Query = useQuery({
    queryKey: ["tax-1099", envScope, program?.id, selectedTaxYear],
    enabled: Boolean(program?.id) && rbac.canReadLedger && rbac.canExecutePayouts && view === "tax",
    queryFn: () =>
      apiFetch<{
        taxYear: number;
        thresholdMinor?: number;
        thresholdUsdMinor?: number;
        reportableCount: number;
        data: Tax1099Row[];
      }>(`/v1/programs/${program!.id}/tax-1099?year=${selectedTaxYear}`),
  });

  // Workspaces with several programs: what every one of them has ready, next to the one that is open.
  const allReadyQuery = useQuery({
    queryKey: ["payout-readiness", envScope, "every-program"],
    enabled: rbac.canReadLedger && view === "ready",
    queryFn: () => apiFetch<{ data: ProgramReadyToPay[] }>("/v1/payout-readiness"),
  });

  function refreshAllFinancials() {
    for (const key of [
      "payout-batches",
      "payout-batch-items",
      "payout-requests",
      "commissions",
      "analytics-overview",
      "ledger",
      "ledger-audit",
      "tax-1099",
      "tax-profiles",
      "affiliates",
    ]) {
      qc.invalidateQueries({ queryKey: [key] });
    }
  }

  const cfg = payoutConfigQuery.data?.data;
  const minPayoutMinor = readinessQuery.data?.minPayoutMinor ?? cfg?.auto_settle_threshold_minor ?? program?.min_payout_minor ?? 0;

  // ---- Ready to pay: one row per partner with money they can be paid now ----
  const readyRows: ReadyRow[] = useMemo(
    () =>
      (readinessQuery.data?.data ?? [])
        .map((r) => ({
          id: r.affiliateId,
          name: r.displayName,
          handle: r.referralHandle,
          payableMinor: r.payableMinor,
          amountMinor: r.amountMinor,
          heldMinor: r.heldMinor,
          nextReleaseAt: r.nextReleaseAt,
          method: r.method,
          payableFrom: r.payableFrom,
          hasOpenRequest: Boolean(r.openRequestId),
          reasons: r.reasons,
        }))
        .sort((x, y) => x.reasons.length - y.reasons.length || y.payableMinor - x.payableMinor),
    [readinessQuery.data],
  );
  const nextReleaseAt = readinessQuery.data?.summary.nextReleaseAt ?? null;
  const failedPayouts = readinessQuery.data?.failedPayouts ?? [];
  const openRuns = readinessQuery.data?.openPayoutRuns ?? [];
  const maxPartnersPerRun = readinessQuery.data?.maxPartnersPerRun ?? 1000;

  const eligibleRows = readyRows.filter((r) => r.reasons.length === 0);
  const selectedRows = eligibleRows.filter((r) => !excluded.has(r.id));
  const selectedMinor = selectedRows.reduce((s, r) => s + r.amountMinor, 0);
  // The summary tile and the table below it count the same partners: everyone with a balance,
  // split into who can be paid now and who needs action first.
  const readiness = summarizePayoutReadiness(readyRows);
  // The filter only shows when someone needs action; otherwise everyone is listed.
  const readyFilter = readiness.blockedCount > 0 ? readyFilterChoice : "all";
  const visibleReadyRows =
    readyFilter === "now"
      ? eligibleRows
      : readyFilter === "blocked"
        ? readyRows.filter((r) => r.reasons.length > 0)
        : readyRows;
  const heldMinor = readinessQuery.data?.summary.heldMinor ?? 0;
  // Opened with a long list, the page draws it in parts.
  const [readyShown, setReadyShown] = useState(200);

  useEffect(() => {
    const el = headerCheckboxRef.current;
    if (el) el.indeterminate = selectedRows.length > 0 && selectedRows.length < eligibleRows.length;
  }, [selectedRows.length, eligibleRows.length]);

  useEffect(() => {
    if (lastRun) resultRef.current?.focus();
  }, [lastRun]);

  const openRequests = allRequests.filter((r) => isActionableRequest(r) || isNeedsReviewRequest(r));
  const filteredRequests = useMemo(
    () =>
      requestStatusFilter === "all"
        ? allRequests
        : allRequests.filter((r) => {
            const s = r.status.toLowerCase();
            return requestStatusFilter === "processing" ? PROCESSING_REQUEST_STATUSES.has(s) : s === requestStatusFilter;
          }),
    [allRequests, requestStatusFilter],
  );
  const filteredBatches = useMemo(
    () => (batchStatusFilter === "all" ? allBatches : allBatches.filter((b) => shownRunStatus(b).toLowerCase() === batchStatusFilter)),
    [allBatches, batchStatusFilter],
  );
  const filteredLedgerEntries = useMemo(
    () => (txTypeFilter === "all" ? allLedgerEntries : allLedgerEntries.filter((e) => e.tx_type.toLowerCase() === txTypeFilter)),
    [allLedgerEntries, txTypeFilter],
  );

  // ---- Actions ----

  async function openPayConfirm(ids: string[]) {
    if (!program || ids.length === 0) return;
    const idemKey = createIdempotencyKey("pay");
    const waiting = Math.max(0, ids.length - maxPartnersPerRun);
    ids = ids.slice(0, maxPartnersPerRun);
    setPayConfirm({ ids, idemKey, loading: true, waiting });
    try {
      // Preview first, then require an explicit confirmation: this moves real money.
      const preview = await apiFetch<PayPreview>("/v1/payout-batches", {
        method: "POST",
        body: JSON.stringify({ programId: program.id, dryRun: true, affiliateIds: ids }),
      });
      if (preview.affiliateCount === 0) throw Object.assign(new Error(), { code: "no_eligible_payables" });
      setPayConfirm({ ids, idemKey, loading: false, preview, waiting });
    } catch (err) {
      const msg =
        rawErrorCode(err) === "no_eligible_payables"
          ? t("payoutsUi.noneEligibleNow", undefined, "None of these partners can be paid right now. The reason is next to each name on Ready to pay.")
          : err instanceof Error && err.message
            ? err.message
            : t("payoutsUi.previewFailed", undefined, "Couldn't check the total. Try again.");
      setPayConfirm({ ids, idemKey, loading: false, error: msg });
    }
  }

  function confirmPay() {
    const pc = payConfirm;
    if (!program || !pc?.preview) return;
    void runLocked("run-payout-batch", async () => {
      try {
        const res = await apiFetch<{
          batchId: string;
          affiliateCount: number;
          totalAmountMinor: number;
          status: string;
          awaitingFunding?: boolean;
          fundingCheckoutUrl?: string | null;
        }>("/v1/payout-batches", {
          method: "POST",
          headers: { "Idempotency-Key": pc.idemKey },
          body: JSON.stringify({ programId: program.id, affiliateIds: pc.ids }),
        });
        setPayConfirm(null);
        setExcluded(new Set());
        refreshAllFinancials();
        setLastRun({
          batchId: res.batchId,
          status: res.status,
          count: res.affiliateCount,
          totalMinor: res.totalAmountMinor,
          mode: cfg?.execution_mode,
          awaitingFunding: Boolean(res.awaitingFunding),
          fundingCheckoutUrl: res.fundingCheckoutUrl ?? null,
        });
        say(
          t(
            "payoutsUi.runStarted",
            { count: res.affiliateCount, amount: formatMoney(res.totalAmountMinor, currency) },
            "Payout run created: {{count}} {{count|partner|partners}}, {{amount}}.",
          ),
        );
      } catch (err) {
        const msg =
          rawErrorCode(err) === "payout_destination_cooling_period"
            ? t(
                "payoutsUi.coolingPeriod",
                undefined,
                "These partners changed their payout details in the last 24 hours. For safety they can be paid after that.",
              )
            : err instanceof Error && err.message
              ? err.message
              : t("payoutsUi.runFailed", undefined, "Couldn't start the payout.");
        setPayConfirm((prev) => (prev ? { ...prev, error: msg } : prev));
        say(msg, "error");
      }
    });
  }

  function releaseHolds() {
    if (!program) return;
    void runLocked("release-holds", async () => {
      try {
        const body = releaseScope === "all" ? { asOfMs: Date.now() + 366 * DAY_MS } : {};
        const res = await apiFetch<{ maturedCount: number; totalMaturedMinor: number }>(`/v1/programs/${program.id}/mature`, {
          method: "POST",
          body: JSON.stringify(body),
        });
        setReleaseOpen(false);
        refreshAllFinancials();
        say(
          res.maturedCount === 0
            ? t("payoutsUi.releaseNone", undefined, "Nothing to release right now.")
            : t(
                "payoutsUi.releaseDone",
                { count: res.maturedCount, amount: formatMoney(res.totalMaturedMinor, currency) },
                "{{count}} {{count|commission|commissions}} {{count|is now|are now}} ready to pay ({{amount}}).",
              ),
        );
      } catch (err) {
        say(err instanceof Error && err.message ? err.message : t("payoutsUi.releaseFailed", undefined, "Couldn't release held commissions."), "error");
      }
    });
  }

  function showRun(batchId: string) {
    setExpandedBatchId(batchId);
    setView("history");
  }

  function declineRequests(requests: PayoutRequestRow[], reason: string, skippedNote?: string, clear?: () => void) {
    void runLocked("decline-requests", async () => {
      const result = await runForEachRow(requests, (req) =>
        apiFetch(`/v1/payout-requests/${req.id}/reject`, { method: "POST", body: JSON.stringify({ note: reason }) }),
      );
      setReasonFor(null);
      clear?.();
      refreshAllFinancials();
      if (requests.length === 1 && result.failed.length === 0) {
        say(t("console.requestDeclined", { invoice: requests[0]!.invoice_number }, "Declined {{invoice}}."));
      } else {
        notifyBulkResult(say, t, result, (r) => `${r.invoice_number} (${r.display_name})`);
        if (skippedNote) say(skippedNote);
      }
    });
  }

  function askTaxFix(profile: TaxProfileRow, note: string) {
    void runLocked(`reject-tax:${profile.affiliate_id}`, async () => {
      try {
        await apiFetch(`/v1/tax-profiles/${profile.affiliate_id}/review`, {
          method: "POST",
          body: JSON.stringify({ decision: "rejected", reviewNote: note }),
        });
        setReasonFor(null);
        refreshAllFinancials();
        say(t("console.taxFormUpdateRequested", { name: profile.display_name }, "Asked {{name}} to correct their tax form."));
      } catch (err) {
        say(err instanceof Error ? err.message : t("console.taxFormUpdateFailed", undefined, "Couldn't update the tax form."), "error");
      }
    });
  }

  const reasonLabel = (r: IneligibleReason, row?: Pick<ReadyRow, "payableFrom">): string => {
    switch (r) {
      case "inactive":
        return t("payoutsUi.reasonHeldStatus", undefined, "Banned or declined: balance held for review");
      case "no_method":
        return t("payoutsUi.reasonNoMethod", undefined, "No payout method yet");
      case "unsupported_method":
        return t("payoutsUi.reasonMethodUnsupported", undefined, "Their payout method can't be used here: ask them to choose another");
      case "cooling_period":
        return t("payoutsUi.reasonCooling", { date: formatDate(row?.payableFrom ?? null) }, "Changed their payout details: can be paid from {{date}}");
      case "under_min":
        return t("payoutsUi.reasonUnderMin", { amount: formatMoney(minPayoutMinor, currency) }, "Under the {{amount}} minimum");
      case "tax":
        return t("payoutsUi.reasonTax", undefined, "Tax form missing");
      case "tax_review":
        return t("payoutsUi.reasonTaxReview", undefined, "Tax form waiting for your review");
    }
  };

  // ---- Columns ----

  // Paid by hand, approving moves no money: it makes a payout the brand then sends and marks as paid.
  const byHand = readinessQuery.data?.executionMode === "manual_export";
  const approveText = (count: number, amount: string) =>
    byHand
      ? t("openRuns.confirmApprove", { count, amount }, "Approve {{count}} {{count|request|requests}} for {{amount}}? You then send the money yourself and mark the payout as paid.")
      : t("confirm.payBatch", { count, amount });
  const requestCols: ColumnDef<PayoutRequestRow, unknown>[] = [
    {
      accessorKey: "invoice_number",
      header: t("console.colInvoiceNumber", undefined, "Invoice #"),
      cell: (i) => <span className="of-mono">{String(i.getValue())}</span>,
    },
    {
      accessorKey: "display_name",
      header: t("console.colPartner", undefined, "Partner"),
      cell: (i) => (
        <div>
          <strong>{i.row.original.display_name}</strong>{" "}
          <span className="of-muted" style={{ fontSize: 12 }}>
            (@{i.row.original.referral_handle})
          </span>
        </div>
      ),
    },
    {
      accessorKey: "requested_amount_minor",
      header: t("console.colAmount", undefined, "Amount"),
      cell: (i) => <strong>{formatMoney(Number(i.getValue()), i.row.original.currency)}</strong>,
    },
    {
      accessorKey: "payout_rail",
      header: t("console.colPayoutMethod", undefined, "Payout method"),
      cell: (i) => <span className="of-badge">{payoutMethodLabel(t, String(i.getValue()))}</span>,
    },
    {
      accessorKey: "tax_verified_snapshot",
      header: t("console.colTaxForm", undefined, "Tax form"),
      cell: (i) => (
        <StatusBadge
          status={i.row.original.tax_verified_snapshot ? "verified" : "unsubmitted"}
          label={i.row.original.tax_verified_snapshot ? t("common.verified") : t("console.taxNotVerified", undefined, "Not verified")}
        />
      ),
    },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) =>
        isNeedsReviewRequest(i.row.original) ? (
          <span title={t("payoutsUi.needsReviewHelp", undefined, "A Slack approval couldn't confirm the ledger lock. Release and reopen it, or decline it.")}>
            <StatusBadge status="needs_review" label={t("payoutsUi.needsReview", undefined, "Needs review")} showIcon />
          </span>
        ) : (
          <StatusBadge status={String(i.getValue())} showIcon />
        ),
    },
    {
      id: "actions",
      header: t("common.actions"),
      cell: (i) => {
        const req = i.row.original;
        if (isNeedsReviewRequest(req)) {
          const resolveLockKey = `resolve-req:${req.id}`;
          return (
            <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!rbac.canExecutePayouts || isLocked(resolveLockKey) || isLocked("decline-requests")}
                title={!rbac.canExecutePayouts ? t("errors.forbidden") : undefined}
                onClick={() => {
                  if (
                    !window.confirm(
                      t(
                        "payoutsUi.confirmResolveReopen",
                        { invoice: req.invoice_number },
                        "Release the lock on {{invoice}} and reopen it? Only do this after checking in Payout history that no payout of this request is in progress or paid.",
                      ),
                    )
                  )
                    return;
                  void runLocked(resolveLockKey, async () => {
                    try {
                      await apiFetch(`/v1/payout-requests/${req.id}/resolve`, { method: "POST", body: JSON.stringify({ action: "reopen" }) });
                      refreshAllFinancials();
                      say(t("payoutsUi.requestReopened", { invoice: req.invoice_number }, "Released the lock on {{invoice}} and reopened it."));
                    } catch (err) {
                      say(err instanceof Error ? err.message : t("payoutsUi.resolveFailed", undefined, "Couldn't resolve this request."), "error");
                    }
                  });
                }}
              >
                {t("payoutsUi.resolveReopen", undefined, "Resolve: release and reopen")}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={!rbac.canExecutePayouts || isLocked(resolveLockKey)}
                title={!rbac.canExecutePayouts ? t("errors.forbidden") : undefined}
                onClick={() => setReasonFor({ kind: "decline", requests: [req] })}
              >
                <XCircle size={12} aria-hidden="true" /> {t("payoutsUi.declineWithReason", undefined, "Decline…")}
              </button>
            </div>
          );
        }
        if (!isActionableRequest(req)) {
          return req.batch_id ? (
            <button type="button" className="of-btn of-btn-sm" onClick={() => showRun(req.batch_id!)}>
              {t("payoutsUi.viewRun", undefined, "View run")}
            </button>
          ) : (
            <span className="of-mono of-muted" style={{ fontSize: 11 }}>
              {req.external_transfer_id ?? "—"}
            </span>
          );
        }
        const approveLockKey = `approve-req:${req.id}`;
        return (
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              disabled={!rbac.canExecutePayouts || isLocked(approveLockKey) || isLocked("decline-requests")}
              title={!rbac.canExecutePayouts ? t("errors.forbidden") : undefined}
              onClick={() =>
                void runLocked(approveLockKey, async () => {
                  try {
                    const msg =
                      req.status === "held_missing_tax"
                        ? t(
                            "payoutsUi.confirmPayWithoutTax",
                            { name: req.display_name, amount: formatMoney(req.requested_amount_minor, req.currency) },
                            "{{name}} hasn't sent a checked tax form. Pay {{amount}} anyway? Once sent, it can't be pulled back.",
                          )
                        : approveText(1, formatMoney(req.requested_amount_minor, req.currency));
                    if (!window.confirm(msg)) return;
                    const approveRes = await apiFetch<unknown>(`/v1/payout-requests/${req.id}/approve`, {
                      method: "POST",
                      headers: { "Idempotency-Key": `pr_approve_${req.id}` },
                      body: JSON.stringify({ forceOverrideTaxHold: req.status === "held_missing_tax" }),
                    });
                    refreshAllFinancials();
                    // Say what actually happened to the money, not what was hoped for.
                    const { outcome, reason } = classifyPayoutApproveResult(approveRes);
                    const invoice = req.invoice_number;
                    if (outcome === "to_pay") {
                      say(t("openRuns.approvedToPay", { invoice }, "Approved {{invoice}}. Now send the money yourself and mark the payout above as paid."));
                    } else if (outcome === "sent") {
                      say(t("console.requestPaid", { invoice }, "Approved {{invoice}} and sent the payment."));
                    } else if (outcome === "held_missing_tax") {
                      say(t("console.requestApprovedHeldTax", { invoice }, "{{invoice}} is on hold until the partner's tax form is approved. No money was sent."));
                    } else if (outcome === "awaiting_funding") {
                      say(t("console.requestApprovedAwaitingFunding", { invoice }, "Approved {{invoice}}. It's paid once you fund this payout run."));
                    } else if (outcome === "failed") {
                      say(
                        reason
                          ? t("console.requestApprovedFailed", { invoice, reason }, "Couldn't send {{invoice}}: {{reason}}. The money is back in the partner's balance.")
                          : t("console.requestApprovedFailedNoReason", { invoice }, "Couldn't send {{invoice}}. The money is back in the partner's balance."),
                        "error",
                      );
                    } else {
                      say(t("console.requestApprovedProcessing", { invoice }, "Approved {{invoice}}. The payment is processing; its status updates in Payout history."));
                    }
                  } catch (err) {
                    say(err instanceof Error ? err.message : t("console.requestApproveFailed", undefined, "Couldn't approve this request."), "error");
                  }
                })
              }
            >
              <CheckCircle2 size={12} aria-hidden="true" />{" "}
              {byHand ? t("openRuns.approve", undefined, "Approve") : t("console.approveAndPay", { amount: formatMoney(req.requested_amount_minor, req.currency) }, "Approve and pay")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={!rbac.canExecutePayouts || isLocked(approveLockKey)}
              title={!rbac.canExecutePayouts ? t("errors.forbidden") : undefined}
              onClick={() => setReasonFor({ kind: "decline", requests: [req] })}
            >
              <XCircle size={12} aria-hidden="true" /> {t("payoutsUi.declineWithReason", undefined, "Decline…")}
            </button>
          </div>
        );
      },
    },
  ];

  const requestCsvCols: CsvExportColumn<PayoutRequestRow>[] = [
    { header: "Invoice Number", accessor: (r) => r.invoice_number },
    { header: "Partner", accessor: (r) => r.display_name },
    { header: "Email", accessor: (r) => r.email },
    { header: "Handle", accessor: (r) => r.referral_handle },
    { header: "Amount", accessor: (r) => formatMoney(r.requested_amount_minor, r.currency) },
    { header: "Currency", accessor: (r) => r.currency },
    { header: "Payout Method", accessor: (r) => r.payout_rail },
    { header: "Tax Verified", accessor: (r) => (r.tax_verified_snapshot ? "Yes" : "No") },
    { header: "Status", accessor: (r) => r.status },
    { header: "Requested At", accessor: (r) => new Date(r.requested_at).toISOString() },
  ];

  const csvFormats: Array<{ id: string; label: string }> = [
    { id: "generic", label: t("payoutsUi.csvGeneric", undefined, "Spreadsheet (any bank)") },
    { id: "wise", label: "Wise" },
    { id: "paypal", label: "PayPal" },
    { id: "stripe", label: "Stripe" },
    { id: "usdc", label: "USDC" },
  ];

  /** One dialog: confirm, plus the real bank/transfer reference if there is one. */
  const askMarkRunPaid = (run: { id: string; count: number; amountMinor: number; currency: string }) => {
    const amount = formatMoney(run.amountMinor, run.currency);
    setMarkPaidConfirm(
      markPaidRequest(
        amount,
        t(
          "payoutsUi.confirmMarkRunPaid",
          { count: run.count, amount },
          "Mark all {{count}} {{count|payment|payments}} ({{amount}}) as paid? Only do this after the money has actually been sent. Partners get a receipt email.",
        ),
        (reference) =>
          runLocked(`mark-paid:${run.id}`, async () => {
            try {
              const res = await apiFetch<{ settledItems: number }>(`/v1/payout-batches/${run.id}/mark-paid`, {
                method: "POST",
                body: JSON.stringify({ externalReference: reference || undefined }),
              });
              if (lastRun?.batchId === run.id) setLastRun(null);
              refreshAllFinancials();
              say(t("console.batchMarkedPaid", { count: res.settledItems }, "Marked as paid: {{count}} {{count|payment|payments}}. Partners were emailed a receipt."));
            } catch (err) {
              say(err instanceof Error ? err.message : t("console.batchMarkPaidFailed", undefined, "Couldn't mark this payout run as paid."), "error");
            }
          }),
      ),
    );
  };

  const batchCols: ColumnDef<PayoutBatch, unknown>[] = [
    {
      accessorKey: "created_at",
      header: t("payoutsUi.colRunDate", undefined, "Run"),
      cell: (i) => (
        <div>
          <strong>{formatDate(Number(i.getValue()) || null)}</strong>
          <div className="of-mono of-muted" style={{ fontSize: 11 }}>
            {i.row.original.id}
          </div>
        </div>
      ),
    },
    {
      accessorKey: "affiliate_count",
      header: t("console.colPartners", undefined, "Partners"),
      cell: (i) => <span>{Number(i.getValue())}</span>,
    },
    {
      accessorKey: "total_amount_minor",
      header: t("console.colTotal", undefined, "Total"),
      cell: (i) => <strong>{formatMoney(Number(i.getValue()), i.row.original.currency)}</strong>,
    },
    {
      accessorKey: "execution_mode",
      header: t("console.colPaidVia", undefined, "Paid via"),
      cell: (i) => <span className="of-badge">{payModeLabel(t, String(i.getValue()))}</span>,
    },
    {
      id: "status",
      accessorFn: shownRunStatus,
      header: t("common.status"),
      cell: (i) => <StatusBadge status={String(i.getValue())} showIcon />,
    },
    {
      id: "actions",
      header: t("common.actions"),
      cell: (i) => {
        const b = i.row.original;
        const isExpanded = expandedBatchId === b.id;
        const markPaidKey = `mark-paid:${b.id}`;
        return (
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="of-btn of-btn-sm"
              aria-expanded={isExpanded}
              aria-controls={`${uid}-run-detail`}
              onClick={() => setExpandedBatchId(isExpanded ? null : b.id)}
            >
              {isExpanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}{" "}
              {t("payoutsUi.details", undefined, "Details")}
            </button>
            {/* A run waiting for its funding invoice pays itself once funded: never mark it paid by hand. */}
            {b.status !== "completed" && b.status !== "failed" && b.status !== "awaiting_funding" && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={!rbac.canExecutePayouts || isLocked(markPaidKey)}
                title={!rbac.canExecutePayouts ? t("errors.forbidden") : undefined}
                onClick={() => askMarkRunPaid({ id: b.id, count: b.affiliate_count, amountMinor: b.total_amount_minor, currency: b.currency })}
              >
                <CheckCircle2 size={12} aria-hidden="true" /> {t("payoutsUi.markRunPaid", undefined, "Mark as paid…")}
              </button>
            )}
            {rbac.canExecutePayouts && (
              <details className="of-row-menu">
                <summary className="of-btn of-btn-sm">
                  <Download size={12} aria-hidden="true" /> {t("payoutsUi.downloadCsv", undefined, "CSV")}
                  <span className="of-sr-only"> {t("payoutsUi.csvForRun", { id: b.id }, "for run {{id}}")}</span>
                </summary>
                <div className="of-card of-row-menu-pop of-stack" style={{ position: "absolute", zIndex: 6, gap: 4, padding: 8, right: 0 }}>
                  {csvFormats.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      className="of-btn of-btn-sm"
                      onClick={() => apiDownloadFile(`/v1/payout-batches/${b.id}/export.csv?format=${f.id}`, `payout-${b.id}-${f.id}.csv`)}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </details>
            )}
          </div>
        );
      },
    },
  ];

  const batchCsvCols: CsvExportColumn<PayoutBatch>[] = [
    { header: "Batch ID", accessor: (b) => b.id },
    { header: "Partners", accessor: (b) => b.affiliate_count },
    { header: "Total Amount", accessor: (b) => formatMoney(b.total_amount_minor, b.currency) },
    { header: "Currency", accessor: (b) => b.currency },
    { header: "Mode", accessor: (b) => b.execution_mode },
    { header: "Status", accessor: (b) => b.status },
    { header: "Created At", accessor: (b) => new Date(b.created_at).toISOString() },
  ];

  const txLabel = (raw: string): string => {
    switch (raw) {
      case "accrual":
        return t("console.txEarned", undefined, "Commission earned");
      case "maturation":
        return t("console.txReleased", undefined, "Ready to pay");
      case "payout_lock":
        return t("console.txQueued", undefined, "Payout started");
      case "payout_settle":
      case "payout_settlement":
        return t("ux.statusPaid");
      case "clawback":
        return t("ux.statusClawedBack");
      case "manual_adjustment":
        return t("console.txManual", undefined, "Bonus or adjustment");
      default:
        return raw.replace(/_/g, " ");
    }
  };

  const ledgerCols: ColumnDef<LedgerEntry, unknown>[] = [
    { accessorKey: "tx_seq", header: "#", cell: (i) => <span className="of-mono">#{String(i.getValue())}</span> },
    { accessorKey: "tx_type", header: t("console.colEvent", undefined, "What happened"), cell: (i) => <span className="of-badge">{txLabel(String(i.getValue()))}</span> },
    { accessorKey: "debit_minor", header: t("console.colDebit", undefined, "Debit"), cell: (i) => formatMoney(Number(i.getValue()), i.row.original.currency) },
    { accessorKey: "credit_minor", header: t("console.colCredit", undefined, "Credit"), cell: (i) => formatMoney(Number(i.getValue()), i.row.original.currency) },
    { accessorKey: "memo", header: t("console.colDescription", undefined, "Description"), cell: (i) => <span className="of-muted">{String(i.getValue() ?? "")}</span> },
    { accessorKey: "account_code", header: t("payoutsUi.colAccountCode", undefined, "Account code"), cell: (i) => <span className="of-mono of-muted" style={{ fontSize: 11 }}>{String(i.getValue())}</span> },
    { accessorKey: "created_at", header: t("payoutsUi.colDate", undefined, "Date"), cell: (i) => <span className="of-muted">{formatDate(Number(i.getValue()) || null)}</span> },
  ];

  const ledgerCsvCols: CsvExportColumn<LedgerEntry>[] = [
    { header: "Entry #", accessor: (r) => r.tx_seq },
    { header: "Event", accessor: (r) => r.tx_type },
    { header: "Account", accessor: (r) => r.account_code },
    { header: "Debit", accessor: (r) => formatMoney(r.debit_minor, r.currency) },
    { header: "Credit", accessor: (r) => formatMoney(r.credit_minor, r.currency) },
    { header: "Currency", accessor: (r) => r.currency },
    { header: "Description", accessor: (r) => r.memo ?? "" },
    { header: "Recorded At", accessor: (r) => new Date(r.created_at).toISOString() },
  ];

  /** The CSV holds every entry (paged from the server), not only the rows loaded on screen. */
  async function exportAllLedgerEntries() {
    if (!program || exportingLedger) return;
    setExportingLedger(true);
    try {
      const all = await fetchAllPages<LedgerEntry>(`${ledgerPath}&limit=1000`);
      const rows = txTypeFilter === "all" ? all : all.filter((e) => e.tx_type.toLowerCase() === txTypeFilter);
      downloadRecordsCsv(`transaction-history-${program.slug}.csv`, rows, ledgerCsvCols);
    } catch (err) {
      say(err instanceof Error && err.message ? err.message : t("payoutsUi.exportFailed", undefined, "Couldn't export the transactions. Try again."), "error");
    } finally {
      setExportingLedger(false);
    }
  }

  if (!rbac.canReadLedger) {
    return (
      <div className="of-card of-stack" data-testid="ledger-rbac-restricted">
        <div className="of-row" style={{ gap: 8 }}>
          <ShieldAlert size={18} color="var(--warn)" aria-hidden="true" />
          <strong>{t("payoutsUi.pageTitle", undefined, "Payouts")}</strong>
          <span className="of-badge of-badge-warn">{t("ux.readOnlyRoleBadge")}</span>
        </div>
        <p className="of-muted" style={{ margin: 0 }}>
          {t("errors.forbidden")}
        </p>
      </div>
    );
  }

  if (!program) {
    return <CreateProgramFirst onCreateProgram={() => goToSection("programs")} />;
  }

  const tax1099Rows = (tax1099Query.data?.data ?? []).filter(
    (r) =>
      Number(r.direct_1099_nec_minor ?? r.paid_minor ?? 0) +
        Number(r.processor_1099_k_minor ?? 0) +
        Number(r.federalTaxWithheldMinor ?? r.tax_withheld_minor ?? 0) >
      0,
  );
  const resolvedThresholdUsdMinor =
    tax1099Query.data?.thresholdUsdMinor ??
    tax1099Query.data?.thresholdMinor ??
    (selectedTaxYear >= 2026 ? 200_000 : 60_000);
  const thresholdLabel = formatUsdThresholdClean(resolvedThresholdUsdMinor);

  const audit = auditQuery.data;
  const negativeAffiliates = readinessQuery.data?.overpaid ?? [];
  const runDetailBatch = allBatches.find((b) => b.id === expandedBatchId) ?? null;
  const runItems = batchItemsQuery.data?.data ?? [];
  // Only payments that still stand as failed: someone paid since isn't offered a second payment.
  const failedItemPartnerIds = failedPayouts.filter((f) => f.batchId === expandedBatchId).map((f) => f.affiliateId);
  const allSelected = eligibleRows.length > 0 && selectedRows.length === eligibleRows.length;
  const payTitle = !rbac.canExecutePayouts ? t("errors.forbidden") : undefined;

  const viewLabels: Record<PayoutView, string> = {
    ready: t("payoutsUi.viewReady", undefined, "Ready to pay"),
    history: t("payoutsUi.viewHistory", undefined, "History"),
    requests: t("payoutsUi.viewRequests", { count: openRequests.length }, "Requests"),
    tax: t("payoutsUi.viewTax", undefined, "Tax"),
    transactions: t("payoutsUi.viewTransactions", undefined, "Transactions"),
  };
  const tabId = (v: PayoutView) => `${uid}-tab-${v}`;
  const panelId = `${uid}-panel`;

  const filterPills = (
    options: Array<{ id: string; label: string }>,
    value: string,
    onChange: (next: string) => void,
    label: string,
  ) => (
    <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }} role="group" aria-label={label}>
      {options.map((pill) => (
        <button
          key={pill.id}
          type="button"
          aria-pressed={value === pill.id}
          className={`of-btn of-btn-sm ${value === pill.id ? "of-btn-primary" : ""}`}
          onClick={() => onChange(pill.id)}
        >
          {pill.label}
        </button>
      ))}
    </div>
  );

  // ---- Views ----

  // Above the requests too: an approved one becomes a run to pay.
  const openRunsCard = (
    <OpenRunsCard
      // The run made a moment ago has its own message above.
      runs={openRuns.filter((run) => run.batchId !== lastRun?.batchId)}
      canPay={rbac.canExecutePayouts}
      busy={(run) => isLocked(`mark-paid:${run.batchId}`)}
      t={t}
      formatMoney={formatMoney}
      formatDate={formatDate}
      onMarkPaid={(run) => askMarkRunPaid({ id: run.batchId, count: run.partnerCount, amountMinor: run.amountMinor, currency: run.currency })}
      onDownload={(run) => void apiDownloadFile(`/v1/payout-batches/${run.batchId}/export.csv?format=generic`, `payout-${run.batchId}-generic.csv`)}
      onView={(run) => showRun(run.batchId)}
    />
  );

  const readyView = (
    <div className="of-stack" data-testid="payouts-ready">
      {lastRun && (
        <div
          ref={resultRef}
          tabIndex={-1}
          role="status"
          className={`ofp-result ${lastRun.awaitingFunding ? "ofp-result-warn" : ""}`}
          data-testid="payout-run-result"
        >
          <div className="of-stack" style={{ gap: 4 }}>
            <strong>
              {t(
                "payoutsUi.runStarted",
                { count: lastRun.count, amount: formatMoney(lastRun.totalMinor, currency) },
                "Payout run created: {{count}} {{count|partner|partners}}, {{amount}}.",
              )}
            </strong>
            <span className="of-muted" style={{ fontSize: 12.5 }}>
              {lastRun.awaitingFunding
                ? t("payoutsUi.nextFund", undefined, "Next: pay the invoice. Partners are paid as soon as it clears.")
                : lastRun.mode === "manual_export"
                  ? t("payoutsUi.nextCsv", undefined, "Next: download the CSV, send the money, then mark the run as paid.")
                  : t("payoutsUi.nextTrack", undefined, "Payments are on their way. Each one shows Sent, then Paid when it lands.")}
            </span>
          </div>
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <StatusBadge status={shownRunStatus({ status: lastRun.status, execution_mode: lastRun.mode ?? "" })} showIcon />
            {lastRun.mode === "manual_export" && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                onClick={() => apiDownloadFile(`/v1/payout-batches/${lastRun.batchId}/export.csv?format=generic`, `payout-${lastRun.batchId}-generic.csv`)}
              >
                <Download size={12} aria-hidden="true" /> {t("payoutsUi.downloadRunCsv", undefined, "Download CSV")}
              </button>
            )}
            <button type="button" className="of-btn of-btn-sm" onClick={() => showRun(lastRun.batchId)}>
              {t("payoutsUi.viewRun", undefined, "View run")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setLastRun(null)}>
              {t("payoutsUi.dismiss", undefined, "Dismiss")}
            </button>
          </div>
        </div>
      )}

      {openRunsCard}

      <PayProgramsCard
        programs={allReadyQuery.data?.data ?? []}
        currentProgramId={program.id}
        canPay={rbac.canExecutePayouts}
        t={t}
        formatMoney={formatMoney}
        modeLabel={(mode) => payModeLabel(t, mode)}
        post={(body, idempotencyKey) =>
          apiFetch("/v1/payout-batches", {
            method: "POST",
            headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
            body: JSON.stringify(body),
          })
        }
        link={(programId, to, label) => (
          <ConsolePathLink to={{ section: "ledger" }} search={{ program: programId, view: to }} className="ofp-linkish">
            {label}
          </ConsolePathLink>
        )}
        downloadCsv={(id) => void apiDownloadFile(`/v1/payout-batches/${id}/export.csv?format=generic`, `payout-${id}-generic.csv`)}
        onPaid={refreshAllFinancials}
      />

      {failedPayouts.length > 0 && (
        <section className="of-card of-stack" style={{ borderColor: "var(--err-border)" }} aria-labelledby={`${uid}-failed`} data-testid="payouts-failed">
          <div className="ofp-toolbar">
            <h3 className="of-card-title" id={`${uid}-failed`} style={{ margin: 0 }}>
              <AlertTriangle size={16} color="var(--err)" aria-hidden="true" />{" "}
              {t("payoutsUi.failedTitle", { count: failedPayouts.length }, "Payments that didn't go through ({{count}})")}
            </h3>
            {rbac.canExecutePayouts && failedPayouts.length > 1 && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={isLocked("run-payout-batch") || Boolean(payConfirm)}
                onClick={() => void openPayConfirm(failedPayouts.map((f) => f.affiliateId))}
              >
                <RotateCcw size={12} aria-hidden="true" /> {t("payoutsUi.failedPayAll", undefined, "Pay all again…")}
              </button>
            )}
          </div>
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t("payoutsUi.failedBody", undefined, "The money is back in each partner's balance. Once the cause is fixed, pay them again.")}
          </p>
          <div className="of-table-wrap">
            <table className="of-table">
              <thead>
                <tr>
                  <th scope="col">{t("console.colPartner", undefined, "Partner")}</th>
                  <th scope="col">{t("console.colAmount", undefined, "Amount")}</th>
                  <th scope="col">{t("payoutsUi.colWhy", undefined, "Why, and what to do")}</th>
                  <th scope="col">{t("common.actions")}</th>
                </tr>
              </thead>
              <tbody>
                {failedPayouts.map((f) => (
                  <tr key={f.payoutItemId}>
                    <td>
                      <strong>{f.displayName}</strong>{" "}
                      <span className="of-muted" style={{ fontSize: 12 }}>
                        @{f.referralHandle}
                      </span>
                    </td>
                    <td>
                      <strong>{formatMoney(f.amountMinor, f.currency)}</strong>
                      <div className="of-muted" style={{ fontSize: 11.5 }}>
                        {payoutMethodLabel(t, f.method)} · {formatDate(f.failedAt)}
                      </div>
                    </td>
                    <td>
                      {f.actionBy === "partner"
                        ? t("payoutsUi.failedByPartner", undefined, "The partner has to correct their payout details or choose another method. They got an email about it.")
                        : f.actionBy === "brand"
                          ? t("payoutsUi.failedByBrand", undefined, "Check your payout settings: the account you pay from isn't ready or refused the payment.")
                          : t("payoutsUi.failedUnknown", undefined, "Try again. If it fails again, ask the partner to check their payout details.")}
                      {f.failureReason ? (
                        <div className="of-muted" style={{ fontSize: 11.5 }} dir="auto">
                          {f.failureReason}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                        {rbac.canExecutePayouts && (
                          <button
                            type="button"
                            className="of-btn of-btn-primary of-btn-sm"
                            aria-label={t("payoutsUi.failedPayAgainAria", { name: f.displayName }, "Pay {{name}} again")}
                            disabled={isLocked("run-payout-batch") || Boolean(payConfirm)}
                            onClick={() => void openPayConfirm([f.affiliateId])}
                          >
                            {t("payoutsUi.failedPayAgain", undefined, "Pay again…")}
                          </button>
                        )}
                        {rbac.canExecutePayouts && f.actionBy === "brand" && (
                          <button type="button" className="of-btn of-btn-sm" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
                            {t("payoutsUi.settingsTitle", undefined, "Payout settings")}
                          </button>
                        )}
                        <button type="button" className="of-btn of-btn-sm" onClick={() => showRun(f.batchId)}>
                          {t("payoutsUi.viewRun", undefined, "View run")}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <div className="of-card of-stack">
        <div className="ofp-toolbar">
          <h3 className="of-card-title" style={{ margin: 0 }}>
            <Wallet size={16} aria-hidden="true" /> {t("payoutsUi.readyTitleBalance", undefined, "Partners with a balance")}
          </h3>
          <span className="of-muted" style={{ fontSize: 12.5 }}>
            {t(
              "payoutsUi.readyBalancesAsOf",
              { date: formatDate(Date.now()) },
              "Balances as of today ({{date}}). Commissions still on hold aren't included.",
            )}
          </span>
        </div>
        {readiness.blockedCount > 0 && (
          <div data-testid="payouts-ready-filter">
            {filterPills(
              [
                { id: "all", label: t("payoutsUi.filterReadyAll", { count: readiness.partnerCount }, "All ({{count}})") },
                { id: "now", label: t("payoutsUi.filterReadyNow", { count: readiness.payableNowCount }, "Can be paid now ({{count}})") },
                { id: "blocked", label: t("payoutsUi.filterReadyBlocked", { count: readiness.blockedCount }, "Needs action ({{count}})") },
              ],
              readyFilter,
              (next) => setReadyFilter(next as ReadyFilter),
              t("payoutsUi.filterReadyAria", undefined, "Show partners who can be paid now or who need action first"),
            )}
          </div>
        )}

        {readinessQuery.isLoading ? (
          <p className="of-muted" role="status" style={{ margin: 0 }}>
            {t("console.tableLoading", undefined, "Loading…")}
          </p>
        ) : readinessQuery.isError ? (
          <div className="of-row" style={{ gap: 8 }} role="alert">
            <span style={{ color: "var(--err)" }}>{t("console.tableLoadError", undefined, "Couldn't load this list.")}</span>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void readinessQuery.refetch()}>
              {t("console.retry", undefined, "Try again")}
            </button>
          </div>
        ) : readyRows.length === 0 ? (
          <div className="ofp-empty">
            <CheckCircle2 size={22} color="var(--ok)" aria-hidden="true" />
            <strong>{t("payoutsUi.readyEmptyTitle", undefined, "Nobody is owed a payout right now")}</strong>
            <p>
              {heldMinor > 0
                ? t(
                    "payoutsUi.readyEmptyHeld",
                    { amount: formatMoney(heldMinor, currency) },
                    "{{amount}} is still on hold. It shows up here when the hold ends.",
                  )
                : openRuns.length > 0
                  ? t("openRuns.readyEmpty", undefined, "Everything that could be paid is in the payout run above.")
                  : t("payoutsUi.readyEmptyBody", undefined, "Commissions show up here once their hold period is over.")}
            </p>
            {allBatches.length > 0 && (
              <button type="button" className="of-btn of-btn-sm" onClick={() => setView("history")}>
                {t("payoutsUi.seePastRuns", undefined, "See past payouts")}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="of-table-wrap">
              <table className="of-table" aria-describedby={`${uid}-ready-caption`}>
                <caption id={`${uid}-ready-caption`} className="of-sr-only">
                  {t("payoutsUi.readyCaption", undefined, "Partners with a balance. Ticked partners are paid when you press Pay selected.")}
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="ofp-check-col">
                      <input
                        ref={headerCheckboxRef}
                        type="checkbox"
                        aria-label={t("payoutsUi.selectAllReady", undefined, "Select every partner who can be paid")}
                        checked={allSelected}
                        disabled={eligibleRows.length === 0 || !rbac.canExecutePayouts}
                        onChange={() => setExcluded(allSelected ? new Set(eligibleRows.map((r) => r.id)) : new Set())}
                      />
                    </th>
                    <th scope="col">{t("console.colPartner", undefined, "Partner")}</th>
                    <th scope="col">{t("payoutsUi.colReady", undefined, "Ready to pay")}</th>
                    <th scope="col">{t("payoutsUi.colOnHold", undefined, "On hold")}</th>
                    <th scope="col">{t("payoutsUi.colPaidBy", undefined, "Paid by")}</th>
                    <th scope="col">{t("common.status")}</th>
                    <th scope="col">
                      <span className="of-sr-only">{t("common.actions")}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleReadyRows.length === 0 && (
                    <tr data-testid="payouts-ready-filter-empty">
                      <td colSpan={7} className="of-muted">
                        {readyFilter === "now"
                          ? t("payoutsUi.filterNowEmpty", undefined, "Nobody can be paid yet. Every partner with a balance needs action first.")
                          : t("payoutsUi.filterBlockedEmpty", undefined, "Everyone with a balance can be paid now.")}
                      </td>
                    </tr>
                  )}
                  {visibleReadyRows.slice(0, readyShown).map((r) => {
                    const eligible = r.reasons.length === 0;
                    const included = eligible && !excluded.has(r.id);
                    const blockedWhy = eligible ? undefined : r.reasons.map((x) => reasonLabel(x, r)).join("; ");
                    return (
                      <tr key={r.id} className={included ? undefined : "ofp-row-off"}>
                        <td className="ofp-check-col">
                          <input
                            type="checkbox"
                            aria-label={
                              eligible
                                ? t("payoutsUi.includePartner", { name: r.name }, "Pay {{name}}")
                                : t("payoutsUi.cantPayPartner", { name: r.name, reasons: blockedWhy }, "Can't pay {{name}} yet: {{reasons}}")
                            }
                            title={blockedWhy}
                            checked={included}
                            disabled={!eligible || !rbac.canExecutePayouts}
                            onChange={() =>
                              setExcluded((prev) => {
                                const next = new Set(prev);
                                if (next.has(r.id)) next.delete(r.id);
                                else next.add(r.id);
                                return next;
                              })
                            }
                          />
                        </td>
                        <td>
                          <strong>{r.name}</strong>{" "}
                          <span className="of-muted" style={{ fontSize: 12 }}>
                            @{r.handle}
                          </span>
                        </td>
                        <td>
                          <strong>{formatMoney(r.payableMinor, currency)}</strong>
                          {r.amountMinor < r.payableMinor ? (
                            <div className="of-muted" style={{ fontSize: 11.5 }}>
                              {t("payoutsUi.askedFor", { amount: formatMoney(r.amountMinor, currency) }, "asked for {{amount}}")}
                            </div>
                          ) : null}
                        </td>
                        <td className="of-muted">
                          {r.heldMinor > 0 ? (
                            <>
                              {formatMoney(r.heldMinor, currency)}
                              {r.nextReleaseAt ? (
                                <div style={{ fontSize: 11.5 }}>
                                  {t("payoutsUi.heldUntil", { date: formatDate(r.nextReleaseAt) }, "next on {{date}}")}
                                </div>
                              ) : null}
                            </>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td>
                          {r.method ? (
                            payoutMethodLabel(t, r.method)
                          ) : (
                            <span className="of-muted">{t("payoutsUi.reasonNoMethod", undefined, "No payout method yet")}</span>
                          )}
                        </td>
                        <td>
                          {eligible ? (
                            included ? (
                              <StatusBadge status="ready" label={t("payoutsUi.statusReady", undefined, "Ready")} showIcon />
                            ) : (
                              <span className="of-badge">{t("payoutsUi.statusExcluded", undefined, "Excluded")}</span>
                            )
                          ) : (
                            <span className="ofp-reasons">
                              {r.reasons.map((reason) => (
                                <span key={reason} className="of-badge of-badge-warn">
                                  {reasonLabel(reason, r)}
                                </span>
                              ))}
                            </span>
                          )}
                        </td>
                        <td>
                          {eligible && rbac.canExecutePayouts ? (
                            <button
                              type="button"
                              className="of-btn of-btn-sm"
                              aria-label={
                                included
                                  ? t("payoutsUi.excludeAria", { name: r.name }, "Leave {{name}} out of this payout")
                                  : t("payoutsUi.includeAria", { name: r.name }, "Add {{name}} back to this payout")
                              }
                              onClick={() =>
                                setExcluded((prev) => {
                                  const next = new Set(prev);
                                  if (included) next.add(r.id);
                                  else next.delete(r.id);
                                  return next;
                                })
                              }
                            >
                              {included ? t("payoutsUi.exclude", undefined, "Exclude") : t("payoutsUi.include", undefined, "Include")}
                            </button>
                          ) : r.reasons.includes("tax_review") && rbac.canExecutePayouts ? (
                            <button type="button" className="of-btn of-btn-sm" onClick={() => setView("tax")}>
                              {t("payoutsUi.reviewTaxForm", undefined, "Review tax form")}
                            </button>
                          ) : r.reasons.includes("tax") && rbac.canExecutePayouts ? (
                            <button type="button" className="of-btn of-btn-sm" onClick={() => setView("tax")}>
                              {t("payoutsUi.openTax", undefined, "Tax forms")}
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <LoadMoreRow
              shown={Math.min(readyShown, visibleReadyRows.length)}
              hasMore={visibleReadyRows.length > readyShown}
              loading={false}
              onLoadMore={() => setReadyShown((n) => n + 200)}
            />

            <div className="ofp-paybar" data-testid="payout-paybar">
              <span aria-live="polite" id={`${uid}-paybar-status`}>
                {selectedRows.length > 0 ? (
                  <>
                    {t("payoutsUi.selectedSummary", { count: selectedRows.length }, "{{count}} {{count|partner|partners}} selected")} ·{" "}
                    <strong>{formatMoney(selectedMinor, currency)}</strong>
                  </>
                ) : eligibleRows.length === 0 ? (
                  t(
                    "payoutsUi.noneCanPayYet",
                    undefined,
                    "Nobody can be paid yet. Each partner needs action first: see the reason next to their name.",
                  )
                ) : (
                  t("payoutsUi.noneSelected", undefined, "Nobody selected")
                )}
              </span>
              <button
                type="button"
                className="of-btn of-btn-primary"
                data-testid="pay-selected"
                disabled={selectedRows.length === 0 || !rbac.canExecutePayouts || isLocked("run-payout-batch") || Boolean(payConfirm)}
                aria-describedby={`${uid}-paybar-status`}
                title={
                  payTitle ??
                  (eligibleRows.length === 0
                    ? t(
                        "payoutsUi.noneCanPayYet",
                        undefined,
                        "Nobody can be paid yet. Each partner needs action first: see the reason next to their name.",
                      )
                    : undefined)
                }
                onClick={() => void openPayConfirm(selectedRows.map((r) => r.id))}
              >
                <Wallet size={14} aria-hidden="true" /> {t("payoutsUi.paySelected", undefined, "Pay selected…")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  const historyView = (
    <div className="of-card of-stack" data-testid="payouts-history">
      <div className="ofp-toolbar">
        <h3 className="of-card-title" style={{ margin: 0 }}>
          {t("console.payoutRunsTitle", { count: allBatches.length }, "Payout runs ({{count}})")}
        </h3>
        {filterPills(
          [
            { id: "all", label: t("ux.filterAllStatuses") },
            { id: "processing", label: t("ux.statusProcessing") },
            { id: "awaiting_funding", label: t("console.statusAwaitingFunding", undefined, "Waiting for your payment") },
            { id: "completed", label: t("ux.statusPaid") },
            { id: "failed", label: t("console.statusFailed", undefined, "Failed") },
          ],
          batchStatusFilter,
          setBatchStatusFilter,
          t("payoutsUi.filterRuns", undefined, "Filter payout runs by status"),
        )}
      </div>
      <DataTable
        data={filteredBatches}
        columns={batchCols}
        exportCsvFilename={`payout-batches-${program.slug}.csv`}
        exportCsvColumns={batchCsvCols}
        labels={tableLabels}
        {...tableQueryState(batchesQuery, t)}
        searchPlaceholder={t("console.searchPayoutRuns", undefined, "Search payout runs…")}
        emptyMessage={
          allBatches.length > 0
            ? t("console.payoutRunsFilterEmpty", undefined, "No payout runs match this filter.")
            : t("payoutsUi.historyEmpty", undefined, "No payouts yet. Pay partners from Ready to pay.")
        }
        emptyAction={
          allBatches.length === 0 ? (
            <button type="button" className="of-btn of-btn-sm" onClick={() => setView("ready")}>
              {t("payoutsUi.viewReady", undefined, "Ready to pay")}
            </button>
          ) : undefined
        }
      />
      <LoadMoreRow
        shown={allBatches.length}
        hasMore={Boolean(batchesQuery.hasNextPage)}
        loading={batchesQuery.isFetchingNextPage}
        onLoadMore={() => void batchesQuery.fetchNextPage()}
        testId="payout-runs-load-more"
      />

      {expandedBatchId && (
        <section
          id={`${uid}-run-detail`}
          className="of-card of-stack"
          style={{ background: "var(--bg)", padding: 14, gap: 10 }}
          aria-labelledby={`${uid}-run-detail-title`}
        >
          <div className="ofp-toolbar">
            <h4 id={`${uid}-run-detail-title`} style={{ margin: 0 }}>
              {runDetailBatch
                ? t(
                    "payoutsUi.runDetailTitle",
                    { date: formatDate(runDetailBatch.created_at), amount: formatMoney(runDetailBatch.total_amount_minor, runDetailBatch.currency) },
                    "Payout run of {{date}} · {{amount}}",
                  )
                : t("console.paymentsInRun", undefined, "Payments in this run")}
            </h4>
            <div className="of-row" style={{ gap: 6 }}>
              {failedItemPartnerIds.length > 0 && rbac.canExecutePayouts && (
                <button
                  type="button"
                  className="of-btn of-btn-primary of-btn-sm"
                  disabled={isLocked("run-payout-batch") || Boolean(payConfirm)}
                  onClick={() => void openPayConfirm(failedItemPartnerIds)}
                >
                  <RotateCcw size={12} aria-hidden="true" />{" "}
                  {t("payoutsUi.retryFailed", { count: failedItemPartnerIds.length }, "Pay the {{count}} failed {{count|one|ones}} again…")}
                </button>
              )}
              <button type="button" className="of-btn of-btn-sm" onClick={() => setExpandedBatchId(null)}>
                {t("console.close", undefined, "Close")}
              </button>
            </div>
          </div>
          {batchItemsQuery.isLoading ? (
            <span className="of-muted" role="status">
              {t("console.tableLoading", undefined, "Loading…")}
            </span>
          ) : batchItemsQuery.isError ? (
            <div className="of-row" style={{ gap: 8 }} role="alert">
              <span style={{ color: "var(--err)" }}>{t("console.tableLoadError", undefined, "Couldn't load this list.")}</span>
              <button type="button" className="of-btn of-btn-sm" onClick={() => void batchItemsQuery.refetch()}>
                {t("console.retry", undefined, "Try again")}
              </button>
            </div>
          ) : runItems.length === 0 ? (
            <span className="of-muted">{t("console.noPaymentsInRun", undefined, "This run has no payments.")}</span>
          ) : (
            <div className="of-table-wrap">
              <table className="of-table">
                <thead>
                  <tr>
                    <th scope="col">{t("console.colPartner", undefined, "Partner")}</th>
                    <th scope="col">{t("console.colPayoutMethod", undefined, "Payout method")}</th>
                    <th scope="col">{t("console.colAmount", undefined, "Amount")}</th>
                    <th scope="col">{t("console.colReference", undefined, "Reference")}</th>
                    <th scope="col">{t("common.status")}</th>
                    <th scope="col">{t("common.actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {runItems.map((it) => {
                    const settleItemKey = `settle-item:${it.id}`;
                    const returnItemKey = `return-item:${it.id}`;
                    const amount = formatMoney(it.amount_minor, it.currency);
                    // A store credit / gift card that is still locked may already be live in the store
                    // (unless the store definitely refused it): the brand must delete it there first,
                    // and confirms that (`confirmDeleted`). Same rule as the API.
                    const storeCreditNeedsReview =
                      it.payout_rail === "store_credit" &&
                      ((it.status === "locked" &&
                        !/^(shopify_rejected|woocommerce_rejected|store_credit_rejected|woocommerce_coupon_sync_failed|ledger_lock_failed)\b/.test(it.failure_reason ?? "")) ||
                        (it.failure_reason ?? "").includes("needs_review"));
                    const returnToBalance = (reasonText: string, confirmText: string, doneText: string) => {
                      if (!window.confirm(confirmText)) return;
                      void runLocked(returnItemKey, async () => {
                        try {
                          await apiFetch(`/v1/payout-items/${it.id}/fail-unlock`, {
                            method: "POST",
                            // The person just confirmed the payment did not arrive (and, for a store
                            // credit, that they deleted it in their store).
                            body: JSON.stringify({
                              failureReason: reasonText,
                              confirmNotPaid: true,
                              ...(storeCreditNeedsReview ? { confirmDeleted: true } : {}),
                            }),
                          });
                          refreshAllFinancials();
                          say(doneText);
                        } catch (err) {
                          say(err instanceof Error ? err.message : t("console.paymentUpdateFailed", undefined, "Couldn't update this payment."), "error");
                        }
                      });
                    };
                    return (
                      <tr key={it.id}>
                        <td>
                          <strong>{it.display_name}</strong> (@{it.referral_handle})
                        </td>
                        <td>
                          <span className="of-badge">{payoutMethodLabel(t, it.payout_rail)}</span>
                        </td>
                        <td>{amount}</td>
                        <td className="of-mono" style={{ fontSize: 11 }}>
                          {it.external_transfer_id ?? it.failure_reason ?? "—"}
                        </td>
                        <td>
                          <StatusBadge
                            status={shownPaymentStatus(it.status, runDetailBatch)}
                            showIcon
                            label={
                              it.status === "failed_unlocked"
                                ? t("console.statusFailedReturned", undefined, "Failed (back in balance)")
                                : it.status === "held_missing_tax"
                                  ? t("console.statusHeldTax", undefined, "On hold: tax form missing")
                                  : undefined
                            }
                          />
                        </td>
                        <td>
                          {it.status === "locked" || it.status === "sent" ? (
                            <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                              {runDetailBatch?.status !== "awaiting_funding" && (
                              <button
                                type="button"
                                className="of-btn of-btn-primary of-btn-sm"
                                disabled={!rbac.canExecutePayouts || isLocked(settleItemKey) || isLocked(returnItemKey)}
                                title={payTitle}
                                onClick={() =>
                                  setMarkPaidConfirm(
                                    markPaidRequest(
                                      amount,
                                      t(
                                        "payoutsUi.confirmMarkItemPaid",
                                        { name: it.display_name, amount },
                                        "Mark {{amount}} to {{name}} as paid? Only do this once the money has arrived. They get a receipt email.",
                                      ),
                                      (reference) => {
                                        const ref = reference || undefined;
                                        return runLocked(settleItemKey, async () => {
                                          try {
                                            await apiFetch(`/v1/payout-items/${it.id}/settle`, {
                                              method: "POST",
                                              body: JSON.stringify({ externalTransferId: ref, externalReference: ref }),
                                            });
                                            refreshAllFinancials();
                                            say(t("console.paymentMarkedPaid", { name: it.display_name }, "Marked {{name}}'s payment as paid and emailed a receipt."));
                                          } catch (err) {
                                            say(err instanceof Error ? err.message : t("console.paymentUpdateFailed", undefined, "Couldn't update this payment."), "error");
                                          }
                                        });
                                      },
                                    ),
                                  )
                                }
                              >
                                {t("console.markPaid", undefined, "Mark as paid")}
                              </button>
                              )}
                              <button
                                type="button"
                                className="of-btn of-btn-sm"
                                disabled={!rbac.canExecutePayouts || isLocked(returnItemKey) || isLocked(settleItemKey)}
                                title={payTitle}
                                onClick={() =>
                                  returnToBalance(
                                    storeCreditNeedsReview
                                      ? "Store credit deleted in the store by the brand — restored to available balance"
                                      : "Returned transfer — restored to available balance",
                                    storeCreditNeedsReview
                                      ? t(
                                          "payoutsUi.confirmReturnStoreCredit",
                                          { name: it.display_name, amount },
                                          "The {{amount}} store credit for {{name}} may already be live in your store. Delete that coupon or gift card in your store first. Have you deleted it? Then it goes back to their balance.",
                                        )
                                      : t(
                                          "payoutsUi.confirmReturnItem",
                                          { name: it.display_name, amount },
                                          "The {{amount}} payment to {{name}} didn't go through? It goes back to their balance so you can pay it again.",
                                        ),
                                    t("console.paymentReturned", { name: it.display_name }, "Put the money back in {{name}}'s balance."),
                                  )
                                }
                              >
                                <RotateCcw size={12} aria-hidden="true" />{" "}
                                {storeCreditNeedsReview
                                  ? t("payoutsUi.storeCreditDeletedBtn", undefined, "Deleted it in the store…")
                                  : t("payoutsUi.paymentFailed", undefined, "It failed…")}
                              </button>
                            </div>
                          ) : it.status === "settled" ? (
                            <button
                              type="button"
                              className="of-btn of-btn-sm"
                              disabled={!rbac.canExecutePayouts || isLocked(returnItemKey)}
                              title={payTitle}
                              onClick={() =>
                                returnToBalance(
                                  "Bank transfer returned after settlement",
                                  t(
                                    "payoutsUi.confirmBankReturn",
                                    { name: it.display_name, amount },
                                    "Did the bank send back the {{amount}} paid to {{name}}? It goes back to their balance.",
                                  ),
                                  t("console.paymentBounced", { name: it.display_name }, "Recorded the returned payment and put the money back in {{name}}'s balance."),
                                )
                              }
                            >
                              <RotateCcw size={12} aria-hidden="true" /> {t("console.paymentBouncedBtn", undefined, "Bank returned it")}
                            </button>
                          ) : (
                            <span className="of-muted" style={{ fontSize: 12 }}>
                              —
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );

  const requestsView = (
    <>
    {openRunsCard}
    <div className="of-card of-stack" data-testid="payouts-requests">
      <div className="ofp-toolbar">
        <h3 className="of-card-title" style={{ margin: 0 }}>
          {t("payoutsUi.requestsTitle", { count: openRequests.length }, "Cash-out requests ({{count}} open)")}
        </h3>
      </div>
      <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
        {t(
          "payoutsUi.requestsHint",
          undefined,
          "Partners ask to be paid from their portal once their balance is over your minimum. Approve to pay now, or decline with a reason; declined money stays in their balance.",
        )}
      </p>
      {filterPills(
        [
          { id: "all", label: t("ux.filterAllStatuses") },
          { id: "requested", label: t("console.statusRequested", undefined, "Requested") },
          { id: "held_missing_tax", label: t("console.statusHeldTax", undefined, "On hold: tax form missing") },
          { id: "processing", label: t("ux.statusProcessing") },
          { id: "settled", label: t("ux.statusPaid") },
          { id: "failed_unlocked", label: t("console.statusFailedReturned", undefined, "Failed (back in balance)") },
          { id: "rejected", label: t("ux.statusRejected") },
          { id: "canceled", label: t("console.statusCanceled", undefined, "Canceled") },
        ],
        requestStatusFilter,
        setRequestStatusFilter,
        t("payoutsUi.filterRequests", undefined, "Filter requests by status"),
      )}
      <DataTable
        data={filteredRequests}
        columns={requestCols}
        selectable={rbac.canExecutePayouts}
        getRowId={(r) => r.id}
        exportCsvFilename={`cash-out-requests-${program.slug}.csv`}
        exportCsvColumns={requestCsvCols}
        labels={tableLabels}
        {...tableQueryState(payoutRequestsQuery, t)}
        searchPlaceholder={t("console.searchRequests", undefined, "Search invoice #, partner, email or method…")}
        emptyMessage={
          allRequests.length > 0
            ? t("console.requestsFilterEmpty", undefined, "No requests match this filter.")
            : t(
                "console.requestsEmpty",
                undefined,
                "No payout requests yet. Partners ask to be paid from their portal once their balance is above your minimum payout.",
              )
        }
        bulkActions={(selected, clearSelection) => {
          const actionable = selected.filter((r) => isActionableRequest(r));
          const skipped = selected.length - actionable.length;
          const skippedNote =
            skipped > 0 ? t("console.bulkSkippedNotOpen", { count: skipped }, "Skipped {{count}} {{count|request|requests}} {{count|that was already|that were already}} handled.") : undefined;
          return (
            <>
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!rbac.canExecutePayouts || actionable.length === 0 || isLocked("bulk-approve-requests")}
                onClick={() => {
                  const totalMinor = actionable.reduce((sum, r) => sum + Number(r.requested_amount_minor || 0), 0);
                  if (!window.confirm(approveText(actionable.length, formatMoney(totalMinor, actionable[0]?.currency || currency)))) {
                    return;
                  }
                  void runLocked("bulk-approve-requests", async () => {
                    const result = await runForEachRow(actionable, (req) =>
                      apiFetch(`/v1/payout-requests/${req.id}/approve`, {
                        method: "POST",
                        headers: { "Idempotency-Key": `pr_approve_${req.id}` },
                        // Bulk approval never pays without a tax form: that needs the single-row confirm.
                        body: JSON.stringify({ forceOverrideTaxHold: false }),
                      }),
                    );
                    clearSelection();
                    refreshAllFinancials();
                    notifyBulkResult(say, t, result, (r) => `${r.invoice_number} (${r.display_name})`);
                    if (skippedNote) say(skippedNote);
                  });
                }}
              >
                <CheckCircle2 size={12} aria-hidden="true" /> {byHand ? t("openRuns.approveSelected", undefined, "Approve selected") : t("console.bulkApproveAndPay", undefined, "Approve and pay selected")}
              </button>
              <button
                type="button"
                className="of-btn of-btn-sm"
                disabled={!rbac.canExecutePayouts || actionable.length === 0 || isLocked("decline-requests")}
                onClick={() => setReasonFor({ kind: "decline", requests: actionable, skippedNote, clear: clearSelection })}
              >
                <XCircle size={12} aria-hidden="true" /> {t("payoutsUi.bulkDecline", undefined, "Decline selected…")}
              </button>
            </>
          );
        }}
      />
      <LoadMoreRow
        shown={allRequests.length}
        hasMore={Boolean(payoutRequestsQuery.hasNextPage)}
        loading={payoutRequestsQuery.isFetchingNextPage}
        onLoadMore={() => void payoutRequestsQuery.fetchNextPage()}
        testId="payout-requests-load-more"
      />
    </div>
    </>
  );

  const taxProfiles = taxProfilesQuery.data?.data ?? [];
  const taxView = !rbac.canExecutePayouts ? (
    <div className="of-card">
      <p className="of-muted" style={{ margin: 0 }}>
        {t("console.taxReportsNoAccess", undefined, "Only workspace owners, admins and finance members can see tax reports.")}
      </p>
    </div>
  ) : (
    <div className="of-stack" data-testid="payouts-tax">
      <div className="of-card of-stack">
        <h3 className="of-card-title" style={{ margin: 0 }}>
          {t("console.taxFormsTitle", { count: taxProfiles.length }, "Partner tax forms ({{count}})")}
        </h3>
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {t(
            "payoutsUi.taxFormsHint",
            undefined,
            "Partners fill in a W-9 (US) or W-8BEN (everyone else) in their portal. Check that the name and tax number look right, then mark the form as checked.",
          )}
        </p>
        {taxProfilesQuery.isLoading ? (
          <p className="of-muted" role="status" style={{ margin: 0 }}>
            {t("console.tableLoading", undefined, "Loading…")}
          </p>
        ) : taxProfilesQuery.isError ? (
          <div className="of-row" style={{ gap: 8 }} role="alert">
            <span style={{ color: "var(--err)" }}>{t("console.tableLoadError", undefined, "Couldn't load this list.")}</span>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void taxProfilesQuery.refetch()}>
              {t("console.retry", undefined, "Try again")}
            </button>
          </div>
        ) : taxProfiles.length === 0 ? (
          <p className="of-muted" style={{ margin: 0 }}>
            {t("console.taxFormsEmpty", undefined, "No tax forms yet. Partners fill in their W-9 or W-8BEN once in their portal before their first payout.")}
          </p>
        ) : (
          <div className="of-table-wrap">
            <table className="of-table">
              <thead>
                <tr>
                  <th scope="col">{t("console.colPartner", undefined, "Partner")}</th>
                  <th scope="col">{t("console.colLegalName", undefined, "Legal name")}</th>
                  <th scope="col">{t("console.colFormCountry", undefined, "Form & country")}</th>
                  <th scope="col">{t("common.status")}</th>
                  <th scope="col">{t("console.colReview", undefined, "Review")}</th>
                </tr>
              </thead>
              <tbody>
                {taxProfiles.map((tp) => {
                  const verifyTaxKey = `verify-tax:${tp.affiliate_id}`;
                  const rejectTaxKey = `reject-tax:${tp.affiliate_id}`;
                  return (
                    <tr key={tp.affiliate_id}>
                      <td>
                        <strong>{tp.display_name}</strong> (@{tp.referral_handle})
                      </td>
                      <td>{tp.legal_name}</td>
                      <td>
                        <span className="of-badge">
                          {tp.tax_form_type} ({tp.country_code}){tp.tin_last4 ? ` ••••${tp.tin_last4}` : ""}
                        </span>
                      </td>
                      <td>
                        <StatusBadge status={tp.status} showIcon />
                      </td>
                      <td>
                        <div className="of-row" style={{ gap: 6 }}>
                          {tp.status !== "verified" && (
                            <button
                              type="button"
                              className="of-btn of-btn-primary of-btn-sm"
                              disabled={isLocked(verifyTaxKey) || isLocked(rejectTaxKey)}
                              onClick={() =>
                                void runLocked(verifyTaxKey, async () => {
                                  try {
                                    await apiFetch(`/v1/tax-profiles/${tp.affiliate_id}/review`, {
                                      method: "POST",
                                      body: JSON.stringify({ decision: "verified" }),
                                    });
                                    refreshAllFinancials();
                                    say(t("console.taxFormVerified", { form: tp.tax_form_type, name: tp.display_name }, "Verified {{name}}'s {{form}}."));
                                  } catch (err) {
                                    say(err instanceof Error ? err.message : t("console.taxFormUpdateFailed", undefined, "Couldn't update the tax form."), "error");
                                  }
                                })
                              }
                            >
                              {t("payoutsUi.markChecked", undefined, "Mark as checked")}
                            </button>
                          )}
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            disabled={isLocked(rejectTaxKey) || isLocked(verifyTaxKey)}
                            onClick={() => setReasonFor({ kind: "tax-fix", profile: tp })}
                          >
                            {t("payoutsUi.askToFix", undefined, "Ask to fix…")}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="of-card of-stack">
        <div className="ofp-toolbar">
          <h3 className="of-card-title" style={{ margin: 0 }}>
            {t("payoutsUi.yearEndTitle", undefined, "Year-end tax reports")}
          </h3>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
            <label className="of-sr-only" htmlFor={`${uid}-tax-year`}>
              {t("console.taxYearLabel", undefined, "Tax year")}
            </label>
            <select
              id={`${uid}-tax-year`}
              className="of-select"
              style={{ width: 145, padding: "4px 10px", fontSize: 12 }}
              value={selectedTaxYear}
              onChange={(e) => setSelectedTaxYear(Number(e.target.value))}
            >
              {[currentYear, currentYear - 1, currentYear - 2].map((yr) => (
                <option key={yr} value={yr}>
                  {t("console.taxYearOption", { year: yr }, "Tax year {{year}}")}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="of-btn of-btn-sm"
              onClick={() =>
                apiDownloadFile(`/v1/programs/${program.id}/tax-1099/export.csv?year=${selectedTaxYear}`, `1099-nec-${program.slug}-${selectedTaxYear}.csv`)
              }
            >
              <Download size={12} aria-hidden="true" /> {t("payoutsUi.download1099", undefined, "US 1099-NEC list (CSV)")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              onClick={() =>
                apiDownloadFile(`/v1/programs/${program.id}/tax-dac7/export.csv?year=${selectedTaxYear}`, `dac7-${program.slug}-${selectedTaxYear}.csv`)
              }
            >
              <Download size={12} aria-hidden="true" /> {t("payoutsUi.downloadDac7", undefined, "EU DAC7 list (CSV)")}
            </button>
          </div>
        </div>
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {t(
            "payoutsUi.yearEndHint",
            { amount: thresholdLabel, count: tax1099Query.data?.reportableCount ?? 0 },
            "US partners you paid {{amount}} or more directly need a 1099-NEC from you ({{count}} this year). Money sent through Stripe or PayPal is reported by them instead. DAC7 is the EU's yearly list of what you paid sellers there.",
          )}
        </p>
        {tax1099Query.isLoading ? (
          <p className="of-muted" role="status" style={{ margin: 0 }}>
            {t("console.tableLoading", undefined, "Loading…")}
          </p>
        ) : tax1099Query.isError ? (
          <div className="of-row" role="alert" style={{ gap: 8, fontSize: 12.5, color: "var(--err)" }}>
            <span>{t("setupUx.taxReportLoadFailed", undefined, "Couldn't load the year-end report.")}</span>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void tax1099Query.refetch()}>
              {t("console.retry", undefined, "Try again")}
            </button>
          </div>
        ) : tax1099Rows.length === 0 ? (
          <p className="of-muted" style={{ margin: 0 }}>
            {t("console.taxReportEmpty", { year: selectedTaxYear }, "No partners were paid in {{year}} yet.")}
          </p>
        ) : (
          <div className="of-table-wrap">
            <table className="of-table">
              <thead>
                <tr>
                  <th scope="col">{t("console.colPartner", undefined, "Partner")}</th>
                  <th scope="col">{t("console.colTaxForm", undefined, "Tax form")}</th>
                  <th scope="col">{t("payoutsUi.colPaidDirect", undefined, "Paid directly")}</th>
                  <th scope="col">{t("payoutsUi.colWithheld", undefined, "Tax withheld")}</th>
                  <th scope="col">{t("payoutsUi.colPaidProcessor", undefined, "Paid via Stripe / PayPal")}</th>
                  <th scope="col">{t("payoutsUi.colNeeds1099", undefined, "Needs a 1099-NEC?")}</th>
                </tr>
              </thead>
              <tbody>
                {tax1099Rows.map((r) => {
                  const box4Minor = Number(r.federalTaxWithheldMinor ?? r.tax_withheld_minor ?? 0);
                  const formType = (r.tax_form_type ?? "").toUpperCase();
                  const needsLabel = r.requires1099Nec
                    ? t("payoutsUi.needs1099Yes", undefined, "Yes")
                    : formType.startsWith("W-8") || formType.startsWith("W8")
                      ? t("payoutsUi.needs1099NonUs", undefined, "No, not a US partner")
                      : (r.processor_1099_k_minor ?? 0) > 0 && (r.direct_1099_nec_minor ?? 0) === 0
                        ? t("payoutsUi.needs1099Processor", undefined, "No, Stripe or PayPal reports it")
                        : t("payoutsUi.needs1099Below", { amount: thresholdLabel }, "No, under {{amount}}");
                  return (
                    <tr key={r.affiliate_id}>
                      <td>
                        <strong>{r.legal_name || r.display_name}</strong>
                        <div className="of-muted" style={{ fontSize: 11.5 }}>
                          {r.email}
                        </div>
                      </td>
                      <td>
                        <span className="of-badge">
                          {r.tax_form_type
                            ? `${r.tax_form_type}${r.tin_last4 ? ` ••••${r.tin_last4}` : ""}`
                            : t("payoutsUi.taxFormNone", undefined, "Missing")}
                        </span>
                      </td>
                      <td>{formatMoney(r.direct_1099_nec_minor ?? r.paid_minor, r.currency)}</td>
                      <td style={{ color: box4Minor > 0 ? "var(--warn)" : undefined, fontWeight: box4Minor > 0 ? 600 : 400 }}>
                        {formatMoney(box4Minor, r.currency)}
                      </td>
                      <td className="of-muted">{formatMoney(r.processor_1099_k_minor ?? 0, r.currency)}</td>
                      <td>
                        <span className={`of-badge ${r.requires1099Nec ? "of-badge-warn" : "of-badge-ok"}`}>{needsLabel}</span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );

  const transactionsView = (
    <div className="of-stack" data-testid="payouts-transactions">
      {negativeAffiliates.length > 0 && (
        <div className="of-card of-stack" style={{ borderColor: "var(--warn-border)" }}>
          <h3 className="of-card-title" style={{ margin: 0 }}>
            <AlertTriangle size={16} color="var(--warn)" aria-hidden="true" />{" "}
            {t("console.negativeBalancesTitle", undefined, "Partners who owe money from refunds")}
          </h3>
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t(
              "payoutsUi.negativeHint",
              undefined,
              "A refund took back commission that was already paid. It's taken from their next earnings, or you can forgive it.",
            )}
          </p>
          {negativeAffiliates.map((aff) => {
            const writeOffKey = `write-off:${aff.affiliateId}`;
            return (
              <div key={aff.affiliateId} className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <div>
                  <strong>{aff.displayName}</strong> (@{aff.referralHandle}) ·{" "}
                  <strong style={{ color: "var(--err)" }}>{formatMoney(aff.payableMinor, currency)}</strong>
                </div>
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  disabled={!rbac.canExecutePayouts || isLocked(writeOffKey)}
                  title={payTitle}
                  onClick={() =>
                    void runLocked(writeOffKey, async () => {
                      if (
                        !window.confirm(
                          t(
                            "console.confirmWriteOffAmount",
                            { name: aff.displayName, amount: formatMoney(Math.abs(aff.payableMinor), currency) },
                            "Forgive {{name}}'s negative balance of {{amount}} (money they owe from refunds)? This can't be undone.",
                          ),
                        )
                      ) {
                        return;
                      }
                      try {
                        await apiFetch(`/v1/affiliates/${aff.affiliateId}/write-off-clawback`, {
                          method: "POST",
                          body: JSON.stringify({ programId: program.id, reason: "90-day unrecoverable refund write-off", force: true }),
                        });
                        refreshAllFinancials();
                        say(t("console.writeOffDone", { name: aff.displayName }, "Cleared {{name}}'s negative balance."));
                      } catch (err) {
                        say(err instanceof Error ? err.message : t("console.writeOffFailed", undefined, "Couldn't clear the negative balance."), "error");
                      }
                    })
                  }
                >
                  {t("console.writeOff", undefined, "Forgive negative balance")}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="of-card of-stack">
        <div className="ofp-toolbar">
          <h3 className="of-card-title" style={{ margin: 0 }}>
            {t("payoutsUi.transactionsTitle", undefined, "Every money movement")}
          </h3>
          {auditQuery.isLoading ? (
            <span className="of-badge" role="status">
              {t("console.summaryChecking", undefined, "Checking…")}
            </span>
          ) : audit ? (
            <StatusBadge
              status={audit.balanced === false ? "failed" : "operational"}
              showIcon
              label={
                audit.balanced === false
                  ? t("console.summaryMismatch", undefined, "Totals don't match — contact support")
                  : t("payoutsUi.totalsMatch", { count: audit.transactionCount ?? 0 }, "All {{count}} entries add up")
              }
            />
          ) : null}
        </div>
        {filterPills(
          [
            { id: "all", label: t("ux.filterAllStatuses") },
            { id: "accrual", label: t("console.txEarned", undefined, "Commission earned") },
            { id: "maturation", label: t("console.txReleased", undefined, "Ready to pay") },
            { id: "payout_lock", label: t("console.txQueued", undefined, "Payout started") },
            { id: "payout_settle", label: t("ux.statusPaid") },
            { id: "clawback", label: t("ux.statusClawedBack") },
            { id: "manual_adjustment", label: t("console.txManual", undefined, "Bonus or adjustment") },
          ],
          txTypeFilter,
          setTxTypeFilter,
          t("payoutsUi.filterTransactions", undefined, "Filter transactions by type"),
        )}
        <DataTable
          data={filteredLedgerEntries}
          columns={ledgerCols}
          toolbarRight={
            <button
              type="button"
              className="of-btn of-btn-sm"
              data-testid="transactions-export-all"
              disabled={exportingLedger}
              onClick={() => void exportAllLedgerEntries()}
            >
              <Download size={12} aria-hidden="true" />{" "}
              {exportingLedger ? t("payoutsUi.exportingAll", undefined, "Preparing CSV…") : t("ux.exportCsv")}
            </button>
          }
          labels={tableLabels}
          {...tableQueryState(ledgerQuery, t)}
          searchPlaceholder={t("console.searchTransactions", undefined, "Search transactions…")}
          emptyMessage={
            allLedgerEntries.length > 0
              ? t("console.transactionsFilterEmpty", undefined, "No transactions match this filter.")
              : t("console.transactionsEmpty", undefined, "No transactions yet. They appear when a partner earns a commission, gets a bonus or is paid.")
          }
          emptyAction={
            allLedgerEntries.length === 0 ? (
              <button type="button" className="of-btn of-btn-sm" onClick={() => goToSection("conversions")}>
                {t("console.viewOrders", undefined, "View orders")}
              </button>
            ) : undefined
          }
        />
        <LoadMoreRow
          shown={allLedgerEntries.length}
          hasMore={Boolean(ledgerQuery.hasNextPage)}
          loading={ledgerQuery.isFetchingNextPage}
          onLoadMore={() => void ledgerQuery.fetchNextPage()}
          testId="transactions-load-more"
        />
      </div>
    </div>
  );

  const views: Record<PayoutView, React.ReactNode> = {
    ready: readyView,
    history: historyView,
    requests: requestsView,
    tax: taxView,
    transactions: transactionsView,
  };

  return (
    <div className="of-stack" data-testid="payouts-page">

      {(auditQuery.isError || audit?.balanced === false) && (
        <div className="ofp-banner-err" role="alert">
          <AlertTriangle size={16} color="var(--err)" aria-hidden="true" />
          <span>
            {auditQuery.isError
              ? t("console.summaryLoadErrorBody", undefined, "We couldn't load your payout totals.")
              : t("payoutsUi.mismatchBody", undefined, "Your payout totals don't add up. Don't pay anyone until support has looked at it.")}
          </span>
          {auditQuery.isError && (
            <button type="button" className="of-btn of-btn-sm" onClick={() => void auditQuery.refetch()}>
              {t("console.retry", undefined, "Try again")}
            </button>
          )}
        </div>
      )}

      <div className="ofp-pagehead">
        <span className="of-muted" style={{ fontSize: 12.5 }}>
          {cfg
            ? t(
                "payoutsUi.howYouPaySummary",
                { method: payModeLabel(t, cfg.execution_mode), minimum: formatMoney(minPayoutMinor, currency) },
                "{{method}} · minimum {{minimum}}",
              )
            : null}
        </span>
        <button
          type="button"
          className="of-btn of-btn-sm"
          data-testid="payout-settings-button"
          disabled={!rbac.canExecutePayouts}
          title={!rbac.canExecutePayouts ? t("console.payoutSettingsNoAccess", undefined, "Only workspace owners, admins and finance members can change payout settings.") : undefined}
          aria-haspopup="dialog"
          onClick={() => setSettingsOpen(true)}
        >
          <Settings2 size={14} aria-hidden="true" /> {t("payoutsUi.settingsTitle", undefined, "Payout settings")}
        </button>
      </div>

      <div className="ofp-summary" data-testid="payout-summary">
        <SummaryTile
          testId="payout-summary-ready"
          label={t("payoutsUi.tileReady", undefined, "Ready to pay")}
          value={formatMoney(readiness.balanceMinor, currency)}
          sub={
            <>
              {t("payoutsUi.tileReadySub", { count: readiness.partnerCount }, "{{count}} {{count|partner|partners}}")}
              {readiness.partnerCount > 0 && (
                <span style={{ display: "block" }} data-testid="payout-summary-ready-split">
                  {t(
                    "payoutsUi.tileReadyNow",
                    { count: readiness.payableNowCount, amount: formatMoney(readiness.payableNowMinor, currency) },
                    "{{count}} can be paid now ({{amount}})",
                  )}
                </span>
              )}
            </>
          }
          action={
            readiness.blockedCount > 0 ? (
              <button
                type="button"
                className="of-btn of-btn-sm"
                data-testid="payout-summary-needs-action"
                onClick={() => {
                  setReadyFilter("blocked");
                  setView("ready");
                }}
              >
                {t("payoutsUi.tileReadyBlocked", { count: readiness.blockedCount }, "{{count}} need action first")}
              </button>
            ) : undefined
          }
        />
        <SummaryTile
          testId="payout-summary-held"
          label={t("payoutsUi.tileHeld", undefined, "On hold")}
          value={formatMoney(heldMinor, currency)}
          sub={
            nextReleaseAt
              ? t("payoutsUi.tileHeldNext", { date: formatDate(nextReleaseAt) }, "Next release on {{date}}")
              : t("payoutsUi.tileHeldNone", undefined, "Waiting out your refund window")
          }
          action={
            rbac.canExecutePayouts ? (
              <button
                type="button"
                className="of-btn of-btn-sm"
                aria-haspopup="dialog"
                disabled={isLocked("release-holds")}
                onClick={() => {
                  setReleaseScope("ended");
                  setReleaseOpen(true);
                }}
              >
                {t("payoutsUi.releaseHolds", undefined, "Release holds…")}
              </button>
            ) : undefined
          }
        />
        <SummaryTile
          testId="payout-summary-paid"
          label={t("payoutsUi.tilePaid", undefined, "Paid this month")}
          value={formatMoney(readinessQuery.data?.paid.amountMinor ?? 0, currency)}
          sub={t("payoutsUi.tileReadySub", { count: readinessQuery.data?.paid.partnerCount ?? 0 }, "{{count}} {{count|partner|partners}}")}
        />
      </div>

      <div
        className="of-tabs ofp-views"
        role="tablist"
        aria-label={t("payoutsUi.viewsAria", undefined, "Payouts sections")}
        onKeyDown={(e) => {
          const idx = PAYOUT_VIEWS.indexOf(view);
          const next =
            e.key === "ArrowRight"
              ? PAYOUT_VIEWS[(idx + 1) % PAYOUT_VIEWS.length]
              : e.key === "ArrowLeft"
                ? PAYOUT_VIEWS[(idx - 1 + PAYOUT_VIEWS.length) % PAYOUT_VIEWS.length]
                : e.key === "Home"
                  ? PAYOUT_VIEWS[0]
                  : e.key === "End"
                    ? PAYOUT_VIEWS[PAYOUT_VIEWS.length - 1]
                    : null;
          if (next) {
            e.preventDefault();
            setView(next);
            document.getElementById(tabId(next))?.focus();
          }
        }}
      >
        {PAYOUT_VIEWS.map((v) => (
          <button
            key={v}
            id={tabId(v)}
            type="button"
            role="tab"
            aria-selected={view === v}
            aria-controls={panelId}
            tabIndex={view === v ? 0 : -1}
            className={`of-tab ${view === v ? "active" : ""}`}
            data-testid={`payouts-view-${v}`}
            onClick={() => setView(v)}
          >
            {viewLabels[v]}
            {v === "requests" && openRequests.length > 0 ? (
              <span className="of-badge of-badge-brand" style={{ marginInlineStart: 6 }}>
                {openRequests.length}
              </span>
            ) : null}
          </button>
        ))}
      </div>

      <div id={panelId} role="tabpanel" aria-labelledby={tabId(view)} className="ofp-panel" tabIndex={-1}>
        {views[view]}
      </div>

      <ModalDialog
        open={Boolean(payConfirm)}
        onClose={() => {
          if (!isLocked("run-payout-batch")) setPayConfirm(null);
        }}
        dataTestId="pay-confirm"
        closeLabel={t("payoutsUi.close", undefined, "Close")}
        title={t("payoutsUi.confirmTitle", undefined, "Confirm payout")}
        footer={
          <div className="of-row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="of-btn of-btn-sm" disabled={isLocked("run-payout-batch")} onClick={() => setPayConfirm(null)}>
              {t("payoutsUi.cancel", undefined, "Cancel")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              data-testid="pay-confirm-submit"
              disabled={!payConfirm?.preview || isLocked("run-payout-batch")}
              onClick={confirmPay}
            >
              <Wallet size={13} aria-hidden="true" />{" "}
              {isLocked("run-payout-batch")
                ? t("payoutsUi.paying", undefined, "Paying…")
                : payConfirm?.preview
                  ? t("payoutsUi.payAmount", { amount: formatMoney(payConfirm.preview.totalAmountMinor, payConfirm.preview.currency || currency) }, "Pay {{amount}}")
                  : t("payoutsUi.pay", undefined, "Pay")}
            </button>
          </div>
        }
      >
        {payConfirm?.loading ? (
          <p className="of-muted" role="status" style={{ margin: 0 }}>
            {t("payoutsUi.checkingTotal", undefined, "Checking the exact total…")}
          </p>
        ) : payConfirm?.preview ? (
          <div className="of-stack" style={{ gap: 12 }}>
            <p style={{ margin: 0, whiteSpace: "pre-line" }}>
              {t("confirm.payBatch", {
                count: payConfirm.preview.affiliateCount,
                amount: formatMoney(payConfirm.preview.totalAmountMinor, payConfirm.preview.currency || currency),
              })}
            </p>
            <dl className="ofp-dl">
              <dt>{t("console.colPartners", undefined, "Partners")}</dt>
              <dd>{payConfirm.preview.affiliateCount}</dd>
              <dt>{t("console.colTotal", undefined, "Total")}</dt>
              <dd>{formatMoney(payConfirm.preview.totalAmountMinor, payConfirm.preview.currency || currency)}</dd>
              <dt>{t("payoutsUi.paidThrough", undefined, "Paid through")}</dt>
              <dd>
                {payModeLabel(t, cfg?.execution_mode)}{" "}
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  disabled={isLocked("run-payout-batch")}
                  onClick={() => {
                    setPayConfirm(null);
                    setSettingsOpen(true);
                  }}
                >
                  {t("payoutsUi.change", undefined, "Change")}
                </button>
              </dd>
              <dt>{t("payoutsUi.balancesAsOf", undefined, "Balances as of")}</dt>
              <dd>{t("payoutsUi.today", { date: formatDate(Date.now()) }, "Today, {{date}}")}</dd>
            </dl>
            {payConfirm.preview.affiliateCount < payConfirm.ids.length && (
              <div className="ofp-hint">
                <p style={{ margin: 0 }}>
                  {t(
                    "payoutsUi.leftOut",
                    { count: payConfirm.ids.length - payConfirm.preview.affiliateCount },
                    "{{count}} selected {{count|partner|partners}} can't be paid right now. Their money stays in their balance.",
                  )}
                </p>
                {(payConfirm.preview.held ?? []).length > 0 && (
                  <ul style={{ margin: "4px 0 0", paddingInlineStart: 18 }}>
                    {(payConfirm.preview.held ?? []).slice(0, 10).map((h) => {
                      const row = readyRows.find((r) => r.id === h.affiliateId);
                      return (
                        <li key={h.affiliateId}>
                          {row?.name ?? h.affiliateId}: {h.reasons.map((r) => reasonLabel(r, row)).join(" · ")}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            {(payConfirm.waiting ?? 0) > 0 && (
              <p className="ofp-hint" style={{ margin: 0 }}>
                {t(
                  "payoutsUi.runLimit",
                  { limit: maxPartnersPerRun, count: payConfirm.waiting ?? 0 },
                  "One run pays up to {{limit}} partners. Pay the other {{count}} in a second run.",
                )}
              </p>
            )}
            {payConfirm.error && (
              <p className="ofp-field-error" role="alert">
                {payConfirm.error}
              </p>
            )}
          </div>
        ) : payConfirm?.error ? (
          <div className="of-stack" style={{ gap: 8 }}>
            <p className="ofp-field-error" role="alert" style={{ margin: 0 }}>
              {payConfirm.error}
            </p>
            <button type="button" className="of-btn of-btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => void openPayConfirm(payConfirm.ids)}>
              <RefreshCw size={12} aria-hidden="true" /> {t("console.retry", undefined, "Try again")}
            </button>
          </div>
        ) : null}
      </ModalDialog>

      <ModalDialog
        open={releaseOpen}
        onClose={() => setReleaseOpen(false)}
        dataTestId="release-holds-dialog"
        closeLabel={t("payoutsUi.close", undefined, "Close")}
        title={t("payoutsUi.releaseTitle", undefined, "Release held commissions")}
        subtitle={t(
          "payoutsUi.releaseSubtitle",
          undefined,
          "Commissions wait out a hold so refunds don't cost you money. This runs on its own every hour; use it if you don't want to wait.",
        )}
        footer={
          <div className="of-row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setReleaseOpen(false)}>
              {t("payoutsUi.cancel", undefined, "Cancel")}
            </button>
            <button
              type="button"
              className={`of-btn of-btn-sm ${releaseScope === "all" && !isSandbox ? "of-btn-danger" : "of-btn-primary"}`}
              data-testid="release-holds-submit"
              disabled={isLocked("release-holds")}
              onClick={releaseHolds}
            >
              {t("payoutsUi.releaseNow", undefined, "Release")}
            </button>
          </div>
        }
      >
        <fieldset className="ofp-choices">
          <legend className="of-sr-only">{t("payoutsUi.releaseWhich", undefined, "Which commissions?")}</legend>
          <label className="ofp-choice">
            <input type="radio" name={`${uid}-release`} checked={releaseScope === "ended"} onChange={() => setReleaseScope("ended")} />
            <span>
              <span className="ofp-choice-title">{t("payoutsUi.releaseEnded", undefined, "Only commissions whose hold has ended")}</span>
              <br />
              <span className="ofp-choice-desc">{t("payoutsUi.releaseEndedDesc", undefined, "Safe. Same as the hourly check.")}</span>
            </span>
          </label>
          <label className="ofp-choice">
            <input type="radio" name={`${uid}-release`} checked={releaseScope === "all"} onChange={() => setReleaseScope("all")} />
            <span>
              <span className="ofp-choice-title">
                {isSandbox
                  ? t("payoutsUi.releaseAllTest", undefined, "Skip the hold for everything (test mode only)")
                  : t("payoutsUi.releaseAllLive", undefined, "Release everything now, before the hold ends")}
              </span>
              <br />
              <span className="ofp-choice-desc">
                {isSandbox
                  ? t("payoutsUi.releaseAllTestDesc", undefined, "Lets you try a payout right away with test data.")
                  : t(
                      "payoutsUi.releaseAllLiveDesc",
                      undefined,
                      "If a customer refunds later, the partner's balance goes negative and you'll have to recover it.",
                    )}
              </span>
            </span>
          </label>
        </fieldset>
      </ModalDialog>

      <ReasonDialog
        open={reasonFor?.kind === "decline"}
        title={
          reasonFor?.kind === "decline" && reasonFor.requests.length > 1
            ? t("payoutsUi.declineManyTitle", { count: reasonFor.requests.length }, "Decline {{count}} requests")
            : t("payoutsUi.declineTitle", undefined, "Decline this request")
        }
        label={t("payoutsUi.declineReason", undefined, "Reason (the partner sees this)")}
        hint={t("payoutsUi.declineHint", undefined, "The money stays in their balance.")}
        confirmLabel={t("payoutsUi.declineConfirm", undefined, "Decline")}
        busy={isLocked("decline-requests")}
        onCancel={() => setReasonFor(null)}
        onSubmit={(reason) => {
          if (reasonFor?.kind === "decline") declineRequests(reasonFor.requests, reason, reasonFor.skippedNote, reasonFor.clear);
        }}
      />
      <ReasonDialog
        open={reasonFor?.kind === "tax-fix"}
        title={
          reasonFor?.kind === "tax-fix"
            ? t("payoutsUi.taxFixTitle", { name: reasonFor.profile.display_name }, "Ask {{name}} to fix their tax form")
            : ""
        }
        label={t("payoutsUi.taxFixReason", undefined, "What needs fixing (the partner sees this)")}
        confirmLabel={t("payoutsUi.taxFixConfirm", undefined, "Send request")}
        busy={reasonFor?.kind === "tax-fix" ? isLocked(`reject-tax:${reasonFor.profile.affiliate_id}`) : false}
        onCancel={() => setReasonFor(null)}
        onSubmit={(reason) => {
          if (reasonFor?.kind === "tax-fix") askTaxFix(reasonFor.profile, reason);
        }}
      />
      <ConfirmDialog request={markPaidConfirm} onClose={() => setMarkPaidConfirm(null)} testId="mark-paid-dialog" />

      {rbac.canExecutePayouts && (
        <PayoutSettingsDrawer
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          program={program}
          cfg={cfg}
          cfgLoading={payoutConfigQuery.isLoading}
          canEdit={rbac.canExecutePayouts}
          allowPlatformPay={false}
          envScope={envScope}
          notify={say}
          onNavigateToPrograms={() => goToSection("programs")}
        />
      )}
    </div>
  );
}

// ============================================================================
// Automations page: automatic rules · run a task now · recent tasks
// ============================================================================

type TriggerAction = "provision_coupon" | "send_email" | "fire_webhook" | "slack_notify" | "move_group";

interface AutomationTemplate {
  id: string;
  title: string;
  event: string;
  action: TriggerAction;
  showMore?: boolean;
}

export function WorkflowsTab({
  program,
  userRole,
  notify,
}: {
  program: ProgramItem | null;
  userRole?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  onNavigate?: (section: string) => void;
}) {
  const qc = useQueryClient();
  const { t, formatDate } = useI18n();
  const rbac = useWorkspaceRbac(userRole ?? "owner");
  const { isLocked, runLocked } = useActionLock();
  const { goTo, goToSection } = useConsoleNavigation();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;

  const [builderOpen, setBuilderOpen] = useState(false);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [trigEvent, setTrigEvent] = useState("affiliate.approved");
  const [trigAction, setTrigAction] = useState<TriggerAction>("provision_coupon");
  const [codePattern, setCodePattern] = useState("");
  const [discountLabel, setDiscountLabel] = useState("");
  const [emailMessage, setEmailMessage] = useState("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailTo, setEmailTo] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [targetGroupId, setTargetGroupId] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [ruleError, setRuleError] = useState<{ field: "detail" | "to" | "form"; message: string } | null>(null);
  const [wfAffId, setWfAffId] = useState("");
  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;

  const say = (msg: string, kind: "info" | "error" = "info") => notify(msg, kind);

  const runsQuery = useQuery({
    queryKey: ["workflow-runs", envScope],
    enabled: rbac.canReadPrograms,
    queryFn: () => apiFetch<{ data: WorkflowRunItem[] }>("/v1/workflows/runs"),
    // Poll only while something is still running.
    refetchInterval: (q) => {
      const rows = (q.state.data as { data?: WorkflowRunItem[] } | undefined)?.data ?? [];
      return rows.some((r) => !/^(failed|errored|error|completed|complete|succeeded|success|terminated)$/i.test(r.status)) ? 4000 : false;
    },
  });

  const affsQuery = useQuery({
    queryKey: ["wf-affiliates", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; display_name: string; referral_handle: string }> }>(`/v1/affiliates?programId=${program!.id}`),
  });

  const groupsQuery = useQuery({
    queryKey: ["wf-groups", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadAffiliates,
    queryFn: () => apiFetch<{ data: Array<{ id: string; name: string }> }>(`/v1/programs/${program!.id}/groups`),
  });

  const triggersQuery = useQuery({
    queryKey: ["automation-triggers", envScope, program?.id],
    enabled: Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () =>
      apiFetch<{ data: Array<{ id: string; name: string; event_type: string; action_type: string; action_config_json?: string; active: number; runnable?: boolean; last_run_at?: number | null; last_problem?: string | null }> }>(
        `/v1/triggers?programId=${program!.id}`,
      ),
  });

  const canEditRules = rbac.canWritePrograms;
  const events: Array<[string, string]> = [
    ["affiliate.approved", t("automationsUi.whenApproved", undefined, "a partner is approved")],
    ["conversion.created", t("automationsUi.whenOrder", undefined, "an order is recorded")],
    ["fraud.flagged", t("automationsUi.whenFlagged", undefined, "an order needs review")],
    ["commission.matured", t("automationsUi.whenReady", undefined, "a commission is ready to pay")],
    ["affiliate.tier_upgraded", t("automationsUi.whenGroupUp", undefined, "a partner moves up a group")],
  ];
  const actions: Array<[TriggerAction, string, boolean]> = [
    ["provision_coupon", t("automationsUi.thenCode", undefined, "give them a promo code"), true],
    ["send_email", t("automationsUi.thenEmail", undefined, "send an email"), true],
    ["move_group", t("automationsUi.thenGroup", undefined, "move them to a group"), true],
    ["slack_notify", t("automationsUi.thenSlack", undefined, "post to Slack"), rbac.canWriteDevelopers],
    ["fire_webhook", t("automationsUi.thenWebhook", undefined, "notify my server (webhook)"), rbac.canWriteDevelopers],
  ];
  const templates: AutomationTemplate[] = [
    { id: "promo", title: t("automationsUi.tplPromo", undefined, "Give approved partners a promo code"), event: "affiliate.approved", action: "provision_coupon" },
    { id: "review", title: t("automationsUi.tplReview", undefined, "Notify me when an order needs review"), event: "fraud.flagged", action: "send_email", showMore: true },
    { id: "ready", title: t("automationsUi.tplReady", undefined, "Tell partners when a commission is ready to pay"), event: "commission.matured", action: "send_email" },
    ...(rbac.canWriteDevelopers
      ? [{ id: "slack", title: t("automationsUi.tplSlack", undefined, "Post new orders to Slack"), event: "conversion.created", action: "slack_notify" as const }]
      : []),
  ];
  const eventLabel = (v: string) => events.find(([e]) => e === v)?.[1] ?? v.replace(/[._]/g, " ");
  const actionLabel = (v: string) => actions.find(([a]) => a === v)?.[1] ?? v.replace(/_/g, " ");

  const rules = triggersQuery.data?.data ?? [];
  // Self-hosted workspaces have no plan limit on automations.
  const atLimit = false;

  function resetBuilder(tpl?: AutomationTemplate) {
    setTemplateId(tpl?.id ?? null);
    setTrigEvent(tpl?.event ?? "affiliate.approved");
    setTrigAction(tpl?.action ?? "provision_coupon");
    setCodePattern("");
    setDiscountLabel("");
    setEmailMessage("");
    setEmailSubject("");
    setEmailTo("");
    setTargetUrl("");
    setTargetGroupId("");
    setMoreOpen(Boolean(tpl?.showMore));
    setRuleError(null);
    setBuilderOpen(true);
    window.setTimeout(() => document.getElementById(fid(tpl?.showMore ? "email-to" : "detail"))?.focus(), 0);
  }

  function saveRule() {
    if (!program || !canEditRules) return;
    let detailError: string | null = null;
    if (trigAction === "provision_coupon" && !/\{HANDLE\}/i.test(codePattern)) {
      detailError = t("automationsUi.errCodeHandle", undefined, "Include {HANDLE} so every partner gets their own code, like {HANDLE}10.");
    } else if (trigAction === "send_email" && !emailMessage.trim()) {
      detailError = t("automationsUi.errMessage", undefined, "Write the message to send.");
    } else if ((trigAction === "fire_webhook" || trigAction === "slack_notify") && !/^https:\/\/\S+$/i.test(targetUrl.trim())) {
      detailError = t("automationsUi.errUrl", undefined, "Enter a full https:// address.");
    } else if (trigAction === "move_group" && !(targetGroupId || groupsQuery.data?.data?.[0]?.id)) {
      detailError = t("automationsUi.errGroup", undefined, "Create a partner group first, then pick it here.");
    }
    if (detailError) {
      setRuleError({ field: "detail", message: detailError });
      document.getElementById(fid("detail"))?.focus();
      return;
    }
    if (trigAction === "send_email" && emailTo.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTo.trim())) {
      setMoreOpen(true);
      setRuleError({ field: "to", message: t("automationsUi.errEmail", undefined, "Enter a valid email address, or leave it empty to email the partner.") });
      window.setTimeout(() => document.getElementById(fid("email-to"))?.focus(), 0);
      return;
    }
    if (templateId === "review" && !emailTo.trim()) {
      setMoreOpen(true);
      setRuleError({ field: "to", message: t("automationsUi.errEmailMe", undefined, "Enter your email so the alert reaches you.") });
      window.setTimeout(() => document.getElementById(fid("email-to"))?.focus(), 0);
      return;
    }
    const actionConfig: Record<string, unknown> =
      trigAction === "provision_coupon"
        ? {
            template: codePattern.trim(),
            ...(discountLabel.trim() ? { discountLabel: discountLabel.trim(), buyerDiscountLabel: discountLabel.trim() } : {}),
          }
        : trigAction === "send_email"
          ? {
              body: emailMessage.trim(),
              ...(emailSubject.trim() ? { subject: emailSubject.trim() } : {}),
              ...(emailTo.trim() ? { to: emailTo.trim() } : {}),
            }
          : trigAction === "fire_webhook"
            ? { url: targetUrl.trim() }
            : trigAction === "slack_notify"
              ? { webhookUrl: targetUrl.trim() }
              : { targetGroupId: targetGroupId || groupsQuery.data?.data?.[0]?.id };
    const tplTitle = templates.find((tp) => tp.id === templateId)?.title;
    const name = (tplTitle ?? `${eventLabel(trigEvent)} → ${actionLabel(trigAction)}`).slice(0, 120);
    void runLocked("create-trigger", async () => {
      try {
        await apiFetch("/v1/triggers", {
          method: "POST",
          body: JSON.stringify({ programId: program.id, name, eventType: trigEvent, actionType: trigAction, actionConfig }),
        });
        setBuilderOpen(false);
        setRuleError(null);
        qc.invalidateQueries({ queryKey: ["automation-triggers"] });
        say(t("console.ruleSaved", undefined, "Rule saved."));
      } catch (err) {
        const msg = err instanceof Error && err.message ? err.message : t("automationsUi.saveFailed", undefined, "Couldn't save the automation.");
        setRuleError({ field: "form", message: msg });
        say(msg, "error");
      }
    });
  }

  const workflowTitle = (name: string): string => {
    switch (name) {
      case "CommissionMaturationWorkflow":
        return t("automationsUi.jobRelease", undefined, "Release commissions whose hold ended");
      case "PayoutExecutionWorkflow":
        return t("automationsUi.jobPay", undefined, "Pay partners");
      case "PartnerLifecycleWorkflow":
        return t("automationsUi.jobWelcome", undefined, "Send a partner their welcome kit");
      case "DomainProvisioningWorkflow":
        return t("automationsUi.jobDomain", undefined, "Check custom domain certificates");
      case "TenantMigrationWorkflow":
        return t("automationsUi.jobImport", undefined, "Import workspace data");
      case "WebhookDeliveryWorkflow":
        return t("automationsUi.jobWebhook", undefined, "Deliver webhooks (with retries)");
      case "PayoutExportWorkflow":
        return t("automationsUi.jobExport", undefined, "Save a payout summary for your records");
      default:
        return name.replace(/Workflow$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
    }
  };

  const runOutcome = (run: WorkflowRunItem): { status: string; label: string } => {
    const st = run.status.toLowerCase();
    if (st === "failed" || st === "errored" || st === "error" || st === "terminated") {
      return { status: "failed", label: t("console.runFailed", undefined, "Didn't finish") };
    }
    if (st === "completed" || st === "complete" || st === "succeeded" || st === "success") {
      return { status: "completed", label: t("console.runDone", undefined, "Done") };
    }
    return { status: "running", label: t("console.runInProgress", undefined, "In progress…") };
  };

  const detailField = (() => {
    const errProps =
      ruleError?.field === "detail" ? { "aria-invalid": true as const, "aria-describedby": fid("detail-error") } : { "aria-describedby": fid("detail-hint") };
    if (trigAction === "move_group") {
      return (
        <div className="of-field">
          <label className="of-label" htmlFor={fid("detail")}>
            {t("console.ruleTargetGroup", undefined, "Group to move them to")}
          </label>
          <select
            id={fid("detail")}
            className="of-select"
            disabled={!canEditRules}
            value={targetGroupId || groupsQuery.data?.data?.[0]?.id || ""}
            onChange={(e) => setTargetGroupId(e.target.value)}
            {...errProps}
          >
            {(groupsQuery.data?.data ?? []).length === 0 && <option value="">{t("automationsUi.noGroups", undefined, "No groups yet")}</option>}
            {(groupsQuery.data?.data ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <p id={fid("detail-hint")} className="ofp-hint" hidden={ruleError?.field === "detail"}>
            {t("automationsUi.groupHint", undefined, "Groups can have their own commission rate.")}
          </p>
        </div>
      );
    }
    const cfg =
      trigAction === "provision_coupon"
        ? {
            label: t("automationsUi.codeLabel", undefined, "Code pattern"),
            hint: t("automationsUi.codeHint", undefined, "{HANDLE} becomes the partner's handle, e.g. {HANDLE}10."),
            value: codePattern,
            set: setCodePattern,
            type: "text",
          }
        : trigAction === "send_email"
          ? {
              label: t("automationsUi.messageLabel", undefined, "Message"),
              hint: t("automationsUi.messageHint", undefined, "Goes to the partner unless you set another address under More options."),
              value: emailMessage,
              set: setEmailMessage,
              type: "text",
            }
          : {
              label:
                trigAction === "slack_notify"
                  ? t("automationsUi.slackLabel", undefined, "Slack webhook address")
                  : t("automationsUi.urlLabel", undefined, "Your server's address"),
              hint:
                trigAction === "slack_notify"
                  ? t("automationsUi.slackHint", undefined, "Create an incoming webhook in Slack and paste its address.")
                  : t("automationsUi.urlHint", undefined, "We send a signed POST request with the event details."),
              value: targetUrl,
              set: setTargetUrl,
              type: "url",
            };
    return (
      <div className="of-field">
        <label className="of-label" htmlFor={fid("detail")}>
          {cfg.label}
        </label>
        <input
          id={fid("detail")}
          className="of-input"
          type={cfg.type}
          disabled={!canEditRules}
          value={cfg.value}
          onChange={(e) => cfg.set(e.target.value)}
          {...errProps}
        />
        <p id={fid("detail-hint")} className="ofp-hint" hidden={ruleError?.field === "detail"}>
          {cfg.hint}
        </p>
      </div>
    );
  })();

  const runs = runsQuery.data?.data ?? [];

  return (
    <div className="of-stack" data-testid="automations-page">
      {!program && <CreateProgramFirst onCreateProgram={() => goToSection("programs")} />}

      {program && (
        <section className="of-card of-stack" aria-labelledby={fid("rules-title")}>
          <div className="ofp-toolbar">
            <h3 id={fid("rules-title")} className="of-card-title" style={{ margin: 0 }}>
              <Zap size={16} aria-hidden="true" /> {t("console.rulesTitle", undefined, "Automatic rules")}
            </h3>
            <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
              {rules.length > 0 && !builderOpen && (
                <button
                  type="button"
                  className="of-btn of-btn-primary of-btn-sm"
                  disabled={!canEditRules || atLimit}
                  title={!canEditRules ? t("errors.forbidden") : undefined}
                  onClick={() => resetBuilder()}
                >
                  <Plus size={13} aria-hidden="true" /> {t("automationsUi.add", undefined, "Add automation")}
                </button>
              )}
            </div>
          </div>

          {triggersQuery.isLoading ? (
            <p className="of-muted" role="status" style={{ margin: 0 }}>
              {t("console.tableLoading", undefined, "Loading…")}
            </p>
          ) : triggersQuery.isError ? (
            <div className="of-row" style={{ gap: 8 }} role="alert">
              <span style={{ color: "var(--err)" }}>{t("console.tableLoadError", undefined, "Couldn't load this list.")}</span>
              <button type="button" className="of-btn of-btn-sm" onClick={() => void triggersQuery.refetch()}>
                {t("console.retry", undefined, "Try again")}
              </button>
            </div>
          ) : rules.length === 0 && !builderOpen ? (
            <div className="ofp-empty" data-testid="automations-empty">
              <Zap size={22} aria-hidden="true" />
              <strong>{t("automationsUi.emptyTitle", undefined, "Let routine work run itself")}</strong>
              <p>
                {t(
                  "automationsUi.emptyBody",
                  undefined,
                  "An automation does one thing when something happens, like giving every approved partner their own promo code.",
                )}
              </p>
              <button
                type="button"
                className="of-btn of-btn-primary"
                disabled={!canEditRules || atLimit}
                title={!canEditRules ? t("errors.forbidden") : undefined}
                onClick={() => resetBuilder(templates[0])}
              >
                <Plus size={14} aria-hidden="true" /> {t("automationsUi.addFirst", undefined, "Add your first automation")}
              </button>
            </div>
          ) : rules.length > 0 ? (
            <ul className="ofp-rule-list" aria-label={t("automationsUi.listAria", undefined, "Your automations")}>
              {rules.map((tr) => {
                const delKey = `del-trig:${tr.id}`;
                return (
                  <li key={tr.id} className="ofp-rule">
                    <span>
                      <strong>{t("automationsUi.when", undefined, "When")}</strong> {eventLabel(tr.event_type)} →{" "}
                      <strong>{actionLabel(tr.action_type)}</strong>
                      <span className="of-muted" style={{ fontSize: 12, marginInlineStart: 8 }}>
                        {tr.name}
                      </span>
                      {tr.active === 0 && (
                        <span className="of-badge" style={{ marginInlineStart: 8 }}>
                          {t("automationsUi.paused", undefined, "Paused")}
                        </span>
                      )}
                      {tr.active !== 0 && tr.runnable === false && (
                        <span className="of-badge of-badge-warn" style={{ marginInlineStart: 8 }}>
                          {t("automationsUi.overPlan", undefined, "Waiting: over your plan's limit")}
                        </span>
                      )}
                      <span className="of-muted" style={{ display: "block", fontSize: 12 }}>
                        {tr.last_run_at
                          ? t("automationsUi.lastRun", { date: formatDate(tr.last_run_at) }, "Last ran {{date}}")
                          : t("automationsUi.neverRan", undefined, "Hasn't run yet")}
                      </span>
                      {tr.last_run_at && tr.last_problem ? (
                        <span role="note" style={{ display: "block", fontSize: 12, color: "var(--err)" }}>
                          {automationProblemText(t, tr.last_problem)}
                        </span>
                      ) : null}
                    </span>
                    {canEditRules && (
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        aria-label={t("console.deleteRuleAria", { name: tr.name }, "Delete rule {{name}}")}
                        disabled={isLocked(delKey)}
                        onClick={() =>
                          void runLocked(delKey, async () => {
                            if (!window.confirm(t("confirm.deleteAutomation"))) return;
                            try {
                              await apiFetch(`/v1/triggers/${tr.id}`, { method: "DELETE" });
                              qc.invalidateQueries({ queryKey: ["automation-triggers"] });
                              say(t("console.ruleDeleted", undefined, "Rule deleted."));
                            } catch (err) {
                              say(err instanceof Error ? err.message : t("console.ruleDeleteFailed", undefined, "Couldn't delete the rule."), "error");
                            }
                          })
                        }
                      >
                        <Trash2 size={12} aria-hidden="true" /> {t("automationsUi.delete", undefined, "Delete")}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}

          {builderOpen && (
            <form
              className="of-card of-card-white of-stack"
              style={{ gap: 12, padding: 14 }}
              aria-labelledby={fid("builder-title")}
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                saveRule();
              }}
            >
              <strong id={fid("builder-title")}>{t("automationsUi.builderTitle", undefined, "New automation")}</strong>
              <div className="of-stack" style={{ gap: 6 }}>
                <span className="of-label">{t("automationsUi.startFrom", undefined, "Start from a template")}</span>
                <div className="ofp-templates" role="group" aria-label={t("automationsUi.startFrom", undefined, "Start from a template")}>
                  {templates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      aria-pressed={templateId === tpl.id}
                      className={`of-btn of-btn-sm ${templateId === tpl.id ? "of-btn-primary" : ""}`}
                      onClick={() => resetBuilder(tpl)}
                    >
                      {tpl.title}
                    </button>
                  ))}
                </div>
              </div>

              <div className="ofp-sentence">
                <span className="ofp-sentence-word" aria-hidden="true">
                  {t("automationsUi.when", undefined, "When")}
                </span>
                <div className="of-field">
                  <label className="of-label" htmlFor={fid("event")}>
                    {t("automationsUi.eventLabel", undefined, "When this happens")}
                  </label>
                  <select
                    id={fid("event")}
                    className="of-select"
                    disabled={!canEditRules}
                    value={trigEvent}
                    onChange={(e) => {
                      setTrigEvent(e.target.value);
                      setTemplateId(null);
                    }}
                  >
                    {events.map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </div>
                <span className="ofp-sentence-word" aria-hidden="true">
                  →
                </span>
                <div className="of-field">
                  <label className="of-label" htmlFor={fid("action")}>
                    {t("automationsUi.actionLabel", undefined, "Do this")}
                  </label>
                  <select
                    id={fid("action")}
                    className="of-select"
                    disabled={!canEditRules}
                    value={trigAction}
                    onChange={(e) => {
                      setTrigAction(e.target.value as TriggerAction);
                      setTemplateId(null);
                      setRuleError(null);
                    }}
                  >
                    {actions
                      .filter(([, , allowed]) => allowed)
                      .map(([v, label]) => (
                        <option key={v} value={v}>
                          {label}
                        </option>
                      ))}
                  </select>
                </div>
                {detailField}
              </div>
              {ruleError?.field === "detail" && (
                <p id={fid("detail-error")} className="ofp-field-error" role="alert">
                  {ruleError.message}
                </p>
              )}

              {(trigAction === "provision_coupon" || trigAction === "send_email") && (
                <details className="ofp-advanced" open={moreOpen} onToggle={(e) => setMoreOpen((e.target as HTMLDetailsElement).open)}>
                  <summary>{t("automationsUi.more", undefined, "More options")}</summary>
                  <div className="ofp-advanced-body">
                  {trigAction === "provision_coupon" ? (
                    <div className="of-field">
                      <label className="of-label" htmlFor={fid("discount")}>
                        {t("automationsUi.discountLabel", undefined, "Discount text customers see (optional)")}
                      </label>
                      <input
                        id={fid("discount")}
                        className="of-input"
                        disabled={!canEditRules}
                        value={discountLabel}
                        onChange={(e) => setDiscountLabel(e.target.value)}
                      />
                    </div>
                  ) : (
                    <div className="of-grid-2" style={{ gap: 10 }}>
                      <div className="of-field">
                        <label className="of-label" htmlFor={fid("email-to")}>
                          {t("automationsUi.emailTo", undefined, "Send to (optional)")}
                        </label>
                        <input
                          id={fid("email-to")}
                          className="of-input"
                          type="email"
                          autoComplete="email"
                          disabled={!canEditRules}
                          aria-invalid={ruleError?.field === "to" || undefined}
                          aria-describedby={ruleError?.field === "to" ? fid("to-error") : fid("to-hint")}
                          value={emailTo}
                          onChange={(e) => setEmailTo(e.target.value)}
                        />
                        {ruleError?.field === "to" ? (
                          <p id={fid("to-error")} className="ofp-field-error" role="alert">
                            {ruleError.message}
                          </p>
                        ) : (
                          <p id={fid("to-hint")} className="ofp-hint">
                            {t("automationsUi.emailToHint", undefined, "Leave empty to email the partner. Otherwise use a teammate's address or one on your own domain.")}
                          </p>
                        )}
                      </div>
                      <div className="of-field">
                        <label className="of-label" htmlFor={fid("email-subject")}>
                          {t("automationsUi.emailSubject", undefined, "Subject (optional)")}
                        </label>
                        <input
                          id={fid("email-subject")}
                          className="of-input"
                          maxLength={150}
                          disabled={!canEditRules}
                          value={emailSubject}
                          onChange={(e) => setEmailSubject(e.target.value)}
                        />
                      </div>
                    </div>
                  )}
                  </div>
                </details>
              )}

              {ruleError?.field === "form" && (
                <p className="ofp-field-error" role="alert">
                  {ruleError.message}
                </p>
              )}
              <div className="of-row" style={{ gap: 8, justifyContent: "flex-end" }}>
                <button type="button" className="of-btn of-btn-sm" onClick={() => setBuilderOpen(false)}>
                  {t("payoutsUi.cancel", undefined, "Cancel")}
                </button>
                <button
                  type="submit"
                  className="of-btn of-btn-primary of-btn-sm"
                  disabled={!canEditRules || isLocked("create-trigger") || atLimit}
                  title={!canEditRules ? t("errors.forbidden") : undefined}
                >
                  {t("automationsUi.save", undefined, "Save automation")}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {program && (
        <section className="of-card of-stack" aria-labelledby={fid("tasks-title")}>
          <h3 id={fid("tasks-title")} className="of-card-title" style={{ margin: 0 }}>
            <Play size={16} aria-hidden="true" /> {t("automationsUi.runNowTitle", undefined, "Run a task now")}
          </h3>
          <div className="of-stack" style={{ gap: 8 }}>
            <label className="of-label" htmlFor={fid("welcome-partner")} style={{ margin: 0 }}>
              {t("automationsUi.welcomeLabel", undefined, "Send a partner their welcome kit (promo code, short link and welcome email)")}
            </label>
            <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
              <select
                id={fid("welcome-partner")}
                className="of-select"
                style={{ flex: "1 1 220px", maxWidth: 420 }}
                disabled={!rbac.canWriteAffiliates}
                value={wfAffId}
                onChange={(e) => setWfAffId(e.target.value)}
              >
                <option value="">{t("console.selectPartner", undefined, "Choose a partner…")}</option>
                {(affsQuery.data?.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.display_name} (@{a.referral_handle})
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={!rbac.canWriteAffiliates || !wfAffId || isLocked("wf:partner-lifecycle")}
                title={!rbac.canWriteAffiliates ? t("errors.forbidden") : undefined}
                onClick={() =>
                  void runLocked("wf:partner-lifecycle", async () => {
                    const label = t("automationsUi.jobWelcome", undefined, "Send a partner their welcome kit");
                    try {
                      await apiFetch("/v1/workflows/partner-lifecycle", {
                        method: "POST",
                        body: JSON.stringify({ programId: program.id, affiliateId: wfAffId }),
                      });
                      qc.invalidateQueries({ queryKey: ["workflow-runs"] });
                      say(t("console.automationStarted", { name: label }, "Started \"{{name}}\". Progress appears in the history below."));
                    } catch (err) {
                      say(err instanceof Error ? err.message : t("console.automationStartFailed", { name: label }, "Couldn't start \"{{name}}\"."), "error");
                    }
                  })
                }
              >
                <Play size={12} aria-hidden="true" /> {t("automationsUi.send", undefined, "Send")}
              </button>
            </div>
          </div>
          <div className="of-row" style={{ gap: 8, flexWrap: "wrap", justifyContent: "space-between" }}>
            <span>
              <strong>{t("automationsUi.jobExport", undefined, "Save a payout summary for your records")}</strong>
              <br />
              <span className="of-muted" style={{ fontSize: 12.5 }}>
                {t("automationsUi.jobExportDesc", undefined, "Checks that balances add up and saves who is owed what. It doesn't pay anyone.")}
              </span>
            </span>
            <button
              type="button"
              className="of-btn of-btn-sm"
              disabled={!rbac.canExecutePayouts || isLocked("wf:payout-export")}
              title={!rbac.canExecutePayouts ? t("errors.forbidden") : undefined}
              onClick={() =>
                void runLocked("wf:payout-export", async () => {
                  const label = t("automationsUi.jobExport", undefined, "Save a payout summary for your records");
                  try {
                    await apiFetch("/v1/workflows/payout-export", { method: "POST", body: JSON.stringify({ programId: program.id }) });
                    qc.invalidateQueries({ queryKey: ["workflow-runs"] });
                    say(t("console.automationStarted", { name: label }, "Started \"{{name}}\". Progress appears in the history below."));
                  } catch (err) {
                    say(err instanceof Error ? err.message : t("console.automationStartFailed", { name: label }, "Couldn't start \"{{name}}\"."), "error");
                  }
                })
              }
            >
              <Play size={12} aria-hidden="true" /> {t("automationsUi.runNow", undefined, "Run now")}
            </button>
          </div>
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }} data-testid="automations-moved-note">
            {t("automationsUi.movedNoteOss", undefined, "Paying partners and releasing held commissions are on the Payouts page. Test webhooks are in Settings.")}
          </p>
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            <button type="button" className="of-btn of-btn-sm" disabled={!rbac.canReadLedger} onClick={() => goToSection("ledger")}>
              {t("console.openPayouts", undefined, "Go to Payouts")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => goTo({ section: "developers", settingsSub: "api" })}>
              {t("automationsUi.openWebhooks", undefined, "Webhook settings")}
            </button>
          </div>
        </section>
      )}

      <section className="of-card of-stack" aria-labelledby={fid("history-title")}>
        <div className="ofp-toolbar">
          <h3 id={fid("history-title")} className="of-card-title" style={{ margin: 0 }}>
            <CheckCircle2 size={16} aria-hidden="true" /> {t("console.automationHistoryTitle", undefined, "Recent tasks")}
          </h3>
          <button
            type="button"
            className="of-btn of-btn-sm"
            disabled={runsQuery.isFetching}
            onClick={() => void qc.invalidateQueries({ queryKey: ["workflow-runs"] })}
          >
            <RefreshCw size={13} aria-hidden="true" /> {t("console.refresh", undefined, "Refresh")}
          </button>
        </div>
        {runsQuery.isLoading ? (
          <p className="of-muted" role="status" style={{ margin: 0 }}>
            {t("console.tableLoading", undefined, "Loading…")}
          </p>
        ) : runsQuery.isError && !runsQuery.data ? (
          <div className="of-row" style={{ gap: 8 }} role="alert">
            <span style={{ color: "var(--err)" }}>{t("console.tableLoadError", undefined, "Couldn't load this list.")}</span>
            <button type="button" className="of-btn of-btn-sm" onClick={() => void runsQuery.refetch()}>
              {t("console.retry", undefined, "Try again")}
            </button>
          </div>
        ) : runs.length === 0 ? (
          <p className="of-muted" style={{ margin: 0 }}>
            {t("console.automationHistoryEmpty", undefined, "No tasks have run yet. Tasks you start above, and ones that run on their own, show up here.")}
          </p>
        ) : (
          <div className="of-table-wrap">
            <table className="of-table" data-testid="automations-runs">
              <thead>
                <tr>
                  <th scope="col">{t("automationsUi.colTask", undefined, "Task")}</th>
                  <th scope="col">{t("common.status")}</th>
                  <th scope="col">{t("automationsUi.colStarted", undefined, "Started")}</th>
                  <th scope="col">{t("automationsUi.colDetails", undefined, "Details")}</th>
                </tr>
              </thead>
              <tbody>
                {runs.slice(0, 25).map((run) => {
                  const steps = (() => {
                    try {
                      return JSON.parse(run.steps_json || "[]") as Array<{ name: string; status: string }>;
                    } catch {
                      return [];
                    }
                  })();
                  const outcome = runOutcome(run);
                  const doneSteps = steps.filter((st) => st.status === "completed" || st.status === "complete").length;
                  return (
                    <tr key={run.id}>
                      <td>
                        <strong>{workflowTitle(run.workflow_name)}</strong>
                      </td>
                      <td>
                        <StatusBadge status={outcome.status} label={outcome.label} showIcon />
                      </td>
                      <td className="of-muted">{formatDate(run.started_at)}</td>
                      <td style={{ fontSize: 12.5 }}>
                        {outcome.status === "failed"
                          ? run.error_message
                            ? t("console.runFailedReason", { reason: run.error_message }, "Stopped: {{reason}}")
                            : t("console.runFailedNoReason", undefined, "Stopped before finishing. Try running it again.")
                          : outcome.status === "running" && steps.length > 0
                            ? t("console.runProgress", { done: doneSteps, total: steps.length }, "Step {{done}} of {{total}} done")
                            : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
