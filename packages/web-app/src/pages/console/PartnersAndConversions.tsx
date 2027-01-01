import React, { useEffect, useId, useMemo, useState } from "react";
import { fetchAllPages, LoadMoreRow, useDebounced, usePagedList, withQuery, type ListPage } from "./paged-list";
import { isPartnerWhoLeft, parseRiskFlags } from "./PartnerReviewFacts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import { CheckCircle2, Copy, Download, PauseCircle, Plus, ShieldAlert, Sparkles, Tag, UserPlus, Users, Video, XCircle } from "lucide-react";
import {
  humanizeStatusLabel,
  createIdempotencyKey,
  CurrencyAmountInput,
  ModalDialog,
  openSafePopup,
  toSafeExternalHref,
  useActionLock,
  useWorkspaceRbac,
  PendingInvitesList,
  type PendingInvite,
  copyToClipboard,
} from "@openfiliate/ui";
import { DataTable, downloadRecordsCsv, type CsvExportColumn } from "../../components/DataTable";
import { apiFetch, getApiContext } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { getLocaleMeta, useI18n } from "../../lib/i18n";
import type { ProgramItem } from "./OverviewAndPrograms";
import {
  buildReferralLink,
  buildSignupLink,
  CreateProgramFirst,
  notifyBulkResult,
  QueryStatusLine,
  runForEachRow,
  Status,
  tableQueryState,
  useConsoleNavigation,
  useSearchParamState,
} from "./ConsoleShared";
import { PartnerDetailDrawer, type PartnerDrawerAffiliateItem } from "./PartnerDetailDrawer";
import {
  ActiveFilterChips,
  AddPartnerDrawer,
  AdvancedOptions,
  BonusForm,
  BriefForm,
  ConfirmDialog,
  copyText,
  FilterChips,
  KebabMenu,
  PromoCodeForm,
  PromoCodeTable,
  useSearchTextParam,
  useSearchTextState,
  useStableCallback,
  useTableLabels,
  type ConfirmRequest,
  type PromoCodeItem,
} from "./PartnerFlows";
import {
  ORDER_FILTERS,
  ORDER_STATUS_PARAM_VALUES,
  normalizeOrderFilter,
  OrderDetailDrawer,
  TestOrderForm,
  canReinstate,
  fullRefundRequest,
  isRefundable,
  orderMatchesFilter,
  riskReasons,
  reviewReasonLabel,
  useOrderActions,
  type CommissionItem,
  type ConversionItem,
} from "./OrderReview";

const PARTNER_STATUS_FILTERS = ["all", "pending", "active", "no_clicks", "no_sales", "suspended", "left"] as const;
type PartnerStatusFilter = (typeof PARTNER_STATUS_FILTERS)[number];
/** The other filters appear once a partner is in them. */
const ALWAYS_SHOWN_FILTERS = new Set<PartnerStatusFilter>(["all", "active", "pending"]);
const COMMISSION_STATUS_FILTERS = ["all", "pending", "payable", "processing", "paid", "refunded"] as const;
/** What each filter asks the server for. */
const ORDER_FILTER_STATUSES: Record<(typeof ORDER_FILTERS)[number], string | undefined> = {
  all: undefined,
  review: "flagged_hold",
  approved: "approved,pending",
  rejected: "rejected,voided",
  refunded: "clawed_back,partially_refunded",
};
const COMMISSION_FILTER_STATUSES: Record<(typeof COMMISSION_STATUS_FILTERS)[number], string | undefined> = {
  all: undefined,
  pending: "pending,flagged_hold",
  payable: "approved",
  processing: "locked_in_batch",
  paid: "paid",
  refunded: "clawed_back,voided",
};
const ORDERS_VIEWS = ["orders", "commissions", "customers"] as const;

type AffiliateItem = PartnerDrawerAffiliateItem;

interface CustomerItem {
  partner_name?: string | null;
  partner_handle?: string | null;
  id: string;
  external_id: string;
  affiliate_id?: string | null;
  attributed_affiliate_id?: string | null;
  attribution_method: string;
  subscription_status: string;
  paid_invoice_count: number;
  total_net_revenue_minor: number;
  gdpr_redacted_at?: number | null;
}

function partnerMatchesStatus(aff: Pick<AffiliateItem, "status" | "rejection_reason" | "activity">, filter: PartnerStatusFilter): boolean {
  const status = aff.status;
  if (filter === "left") return isPartnerWhoLeft(aff);
  if (filter === "all") return true;
  // Active partners who need a nudge: nobody has opened their link, or people did and nobody bought.
  if (filter === "no_clicks") return status === "active" && aff.activity === "none";
  if (filter === "no_sales") return status === "active" && aff.activity === "clicks";
  if (filter === "pending") return status === "pending";
  if (filter === "active") return status === "active";
  return status !== "active" && status !== "pending";
}

export function PartnersTab({
  program,
  userRole = "owner",
  notify,
}: {
  program: ProgramItem | null;
  userRole?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  onNavigate?: (section: string) => void;
}) {
  const qc = useQueryClient();
  const { t, formatDate, locale } = useI18n();
  const intlLocale = getLocaleMeta(locale).intlLocale;
  const rbac = useWorkspaceRbac(userRole);
  const { isLocked, runLocked } = useActionLock();
  const labels = useTableLabels();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;

  // The open partner lives in the path (`/app/partners/$partnerId`); sub-pages scroll to their section.
  const { route, goTo } = useConsoleNavigation();
  const selectedPartnerId = route.partnerId ?? null;
  const closePartnerDrawer = useStableCallback(() => goTo({ section: "partners" }));
  const [statusFilter, setStatusFilter] = useSearchParamState("status", PARTNER_STATUS_FILTERS, "all");
  const [query, setQuery] = useSearchTextState("q");

  const [addOpen, setAddOpen] = useState(false);
  const closeAdd = useStableCallback(() => setAddOpen(false));
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkGroupId, setBulkGroupId] = useState("");
  const [codeFormOpen, setCodeFormOpen] = useState(false);
  const [couponStatusFilter, setCouponStatusFilter] = useState<"all" | "active" | "paused" | "rotated">("all");
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [dealLockDays, setDealLockDays] = useState(90);

  // Deep links from Home / ⌘K: `/app/partners#invite` opens "Add partner", `/app/partners/promo-codes#create`
  // opens the promo-code form (this page is stacked, so it also scrolls there). The hash is cleared once used.
  const location = useLocation();
  const navigate = useNavigate();
  const hash = (location.hash ?? "").replace(/^#/, "");
  useEffect(() => {
    if (hash !== "invite" && hash !== "create") return;
    if (hash === "invite" && !route.partnerId) setAddOpen(true);
    else if (hash === "create" && !route.partnerId) {
      setCodeFormOpen(true);
      if (typeof document !== "undefined") {
        setTimeout(() => document.getElementById("partners-codes")?.scrollIntoView({ block: "start", behavior: "smooth" }), 0);
      }
    } else return;
    void navigate({ to: ".", search: (prev: Record<string, unknown>) => prev, hash: "", replace: true, resetScroll: false } as never);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hash, route.partnerId]);

  // `/app/partners/promo-codes`, `/briefs`, `/bonuses`: this page shows every section at once, so jump to it.
  const partnersView = route.partnerId ? undefined : route.partnersView;
  useEffect(() => {
    if (!partnersView || partnersView === "directory" || typeof document === "undefined") return;
    const el = document.getElementById(`partners-${partnersView}`);
    if (!el) return;
    el.scrollIntoView({ block: "start", behavior: "smooth" });
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "-1");
    el.focus({ preventScroll: true });
  }, [partnersView, program?.id]);

  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;
  const currency = program?.currency ?? "USD";

  const invitationsQuery = useQuery({
    queryKey: ["partner-invitations", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{ data: PendingInvite[] }>(`/v1/programs/${program!.id}/invitations`),
  });

  const affiliatesQuery = useQuery({
    queryKey: ["affiliates", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () => apiFetch<{ data: AffiliateItem[] }>(`/v1/affiliates?programId=${program!.id}`),
  });

  const dealsQuery = useQuery({
    queryKey: ["deal-registrations", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          affiliate_id: string;
          affiliate_name?: string;
          referral_handle?: string;
          prospect_email: string;
          company_name: string;
          estimated_value_minor: number;
          currency: string;
          status: string;
          expires_at: number;
          notes?: string | null;
        }>;
      }>(`/v1/programs/${program!.id}/deals`),
  });

  const groupsQuery = useQuery({
    queryKey: ["aff-groups", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () => apiFetch<{ data: Array<{ id: string; name: string }> }>(`/v1/programs/${program!.id}/groups`),
  });

  const couponsQuery = useQuery({
    queryKey: ["coupons", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () => apiFetch<{ data: PromoCodeItem[] }>(`/v1/coupons?programId=${program!.id}`),
  });

  const campaignsQuery = useQuery({
    queryKey: ["creator-campaigns", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          title: string;
          platform: string;
          flat_bounty_minor: number;
          bonus_rate_bps?: number;
          max_creators?: number | null;
          requires_approval?: number;
          status: string;
        }>;
      }>(`/v1/programs/${program!.id}/campaigns`),
  });

  const campaignAppsQuery = useQuery({
    queryKey: ["campaign-applications", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          campaign_id: string;
          campaign_title: string;
          affiliate_id: string;
          display_name: string;
          referral_handle: string;
          pitch_note?: string | null;
          pitch_text?: string | null;
          status: string;
        }>;
      }>(`/v1/programs/${program!.id}/campaign-applications`),
  });

  const deliverablesQuery = useQuery({
    queryKey: ["creator-deliverables", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          campaign_title: string;
          campaign_bounty_minor: number;
          affiliate_name: string;
          referral_handle: string;
          platform: string;
          content_url: string;
          reported_views: number;
          status: string;
          bounty_amount_minor: number;
          reviewer_note?: string | null;
        }>;
      }>(`/v1/programs/${program!.id}/deliverables`),
  });

  const affiliates = affiliatesQuery.data?.data ?? [];
  const groups = groupsQuery.data?.data ?? [];
  const allCoupons = couponsQuery.data?.data ?? [];
  const promoCodes = allCoupons.filter((c) => !c.is_safelink);
  const filteredCoupons = promoCodes.filter((c) => {
    if (couponStatusFilter === "all") return true;
    if (couponStatusFilter === "active") return c.status === "active";
    if (couponStatusFilter === "paused") return c.status === "paused";
    return c.status !== "active" && c.status !== "paused";
  });
  const selectedPartner = affiliates.find((a) => a.id === selectedPartnerId) ?? null;
  const activePartners = useMemo(() => affiliates.filter((a) => a.status === "active"), [affiliates]);
  const groupNameById = useMemo(() => new Map(groups.map((g) => [g.id, g.name] as const)), [groups]);
  const partnerNameById = useMemo(
    () => new Map(affiliates.map((a) => [a.id, `${a.display_name} (@${a.referral_handle})`] as const)),
    [affiliates],
  );

  const needle = query.trim().toLowerCase();
  const filteredAffiliates = affiliates.filter(
    (a) =>
      partnerMatchesStatus(a, statusFilter) &&
      (!needle ||
        a.display_name.toLowerCase().includes(needle) ||
        a.email.toLowerCase().includes(needle) ||
        a.referral_handle.toLowerCase().includes(needle) ||
        promoCodes.some((c) => c.affiliate_id === a.id && c.code.toLowerCase().includes(needle))),
  );
  const statusCount = (f: PartnerStatusFilter) => affiliates.filter((a) => partnerMatchesStatus(a, f)).length;

  const patchPartner = async (aff: AffiliateItem, body: Record<string, unknown>) => {
    await apiFetch(`/v1/affiliates/${aff.id}`, { method: "PATCH", body: JSON.stringify(body) });
    qc.invalidateQueries({ queryKey: ["affiliates"] });
    qc.invalidateQueries({ queryKey: ["coupons"] });
  };
  const failNotify = (err: unknown) =>
    notify(err instanceof Error ? err.message : t("console.partnerUpdateFailed", undefined, "Couldn't update the partner"), "error");

  const setPartnerStatus = (aff: AffiliateItem, status: "active" | "paused") =>
    void runLocked(`status-${aff.id}`, async () => {
      try {
        await patchPartner(aff, { status });
        notify(
          status === "paused"
            ? t("console.partnerPaused", { name: aff.display_name }, "Paused {{name}}.")
            : t("console.partnerActivated", { name: aff.display_name }, "{{name}} is active."),
        );
      } catch (err) {
        failNotify(err);
      }
    });

  // Synchronous pre-`await` popup helper for Merchant -> Partner Portal SSO (`FE-06`)
  function handleOpenPartnerPortalSso(aff: AffiliateItem) {
    if (!rbac.canWriteAffiliates) return;
    const popup = openSafePopup();
    void runLocked(`sso-${aff.id}`, async () => {
      try {
        const res = await apiFetch<{ embedUrl: string }>(`/v1/affiliates/${aff.id}/sso-token`, { method: "POST" });
        if (!popup.navigate(res.embedUrl)) {
          throw new Error(t("console.portalOpenInvalid", undefined, "The partner portal link is invalid."));
        }
        notify(t("console.portalOpened", { name: aff.display_name }, "Opened {{name}}'s partner portal in a new tab."));
      } catch (err) {
        popup.close();
        notify(err instanceof Error ? err.message : t("console.portalOpenFailed", undefined, "Couldn't open the partner portal"), "error");
      }
    });
  }

  /** Pausing tells the partner why (optional note) and can be undone with Resume. */
  const askPause = (aff: AffiliateItem) =>
    setConfirm({
      title: t("partnerFlows.pauseTitle", { name: aff.display_name }, "Pause {{name}}?"),
      body: t(
        "partnerFlows.pauseBody",
        undefined,
        "Their links and promo codes stop earning until you resume them. Earned commissions are kept. We email them that they're paused.",
      ),
      confirmLabel: t("console.pause", undefined, "Pause"),
      reason: {
        label: t("partnerFlows.pauseReason", undefined, "Reason (shared with the partner, optional)"),
        placeholder: t("partnerFlows.pauseReasonPlaceholder", undefined, "e.g. Please remove the coupon from deal sites"),
      },
      onConfirm: async (reason) => {
        try {
          await patchPartner(aff, { status: "paused", ...(reason ? { rejectionReason: reason } : {}) });
          notify(t("console.partnerPaused", { name: aff.display_name }, "Paused {{name}}."));
        } catch (err) {
          failNotify(err);
        }
      },
    });

  const askDecline = (aff: AffiliateItem) =>
    setConfirm({
      title: t("partnerFlows.declineTitle", { name: aff.display_name }, "Decline {{name}}'s application?"),
      confirmLabel: t("console.decline", undefined, "Decline"),
      danger: true,
      reason: {
        label: t("partnerFlows.declineReason", undefined, "Reason (shared with the applicant)"),
        placeholder: t("partnerFlows.declineReasonPlaceholder", undefined, "e.g. Your audience doesn't match our customers yet"),
        // The applicant sees exactly what is in the field: start from the default text, never send hidden text.
        initial: t("console.defaultDeclineReason", undefined, "Application did not match current partner audience criteria."),
        required: true,
      },
      onConfirm: async (reason) => {
        try {
          await patchPartner(aff, {
            status: "rejected",
            rejectionReason: reason,
          });
          notify(t("console.partnerDeclined", { name: aff.display_name }, "Declined {{name}}."));
        } catch (err) {
          failNotify(err);
        }
      },
    });

  const askBan = (aff: AffiliateItem) =>
    setConfirm({
      title: t("partnerFlows.banTitle", { name: aff.display_name }, "Ban {{name}} for fraud?"),
      body: t("partnerFlows.banBody", undefined, "Their promo codes and links stop working and all unpaid commissions are cancelled."),
      confirmLabel: t("partnerFlows.banConfirm", undefined, "Ban partner"),
      danger: true,
      reason: { label: t("partnerFlows.banReason", undefined, "Reason (kept in the audit log)"), required: true },
      onConfirm: async (reason) => {
        try {
          await patchPartner(aff, { status: "banned_fraud", rejectionReason: reason });
          qc.invalidateQueries({ queryKey: ["ledger"] });
          notify(t("console.partnerBanned", { name: aff.display_name }, "Banned {{name}} and cancelled unpaid commissions."));
        } catch (err) {
          failNotify(err);
        }
      },
    });

  /** Lifting a fraud ban needs a recorded reason; the API rejects it without `unban: true`. */
  const askLiftBan = (aff: AffiliateItem) =>
    setConfirm({
      title: t("partnerFlows.liftBanTitle", { name: aff.display_name }, "Lift the ban on {{name}}?"),
      body: t("partnerFlows.liftBanBody", undefined, "They can earn commissions again. Codes that were turned off stay off."),
      confirmLabel: t("partnerFlows.liftBanConfirm", undefined, "Lift ban"),
      reason: { label: t("partnerFlows.liftBanReason", undefined, "Why are you lifting the ban? (kept in the audit log)"), required: true },
      onConfirm: async (reason) => {
        try {
          await patchPartner(aff, { status: "active", unban: true, rejectionReason: reason });
          notify(t("console.partnerActivated", { name: aff.display_name }, "{{name}} is active."));
        } catch (err) {
          failNotify(err);
        }
      },
    });

  const askErase = (aff: AffiliateItem) =>
    setConfirm({
      title: t("partnerFlows.eraseTitle", { name: aff.display_name }, "Erase {{name}}'s personal data?"),
      body: t("partnerFlows.eraseBody", undefined, "Name, email and payout details are removed for good. Payment records are kept. This can't be undone."),
      confirmLabel: t("partnerFlows.eraseConfirm", undefined, "Erase personal data"),
      danger: true,
      onConfirm: async () => {
        try {
          await apiFetch(`/v1/affiliates/${aff.id}/gdpr-erase`, { method: "DELETE" });
          qc.invalidateQueries({ queryKey: ["affiliates"] });
          qc.invalidateQueries({ queryKey: ["coupons"] });
          notify(t("console.partnerErased", { name: aff.display_name }, "Erased personal data for {{name}}."));
        } catch (err) {
          notify(err instanceof Error ? err.message : t("console.eraseFailed", undefined, "Couldn't erase personal data"), "error");
        }
      },
    });

  const sendWelcome = (aff: AffiliateItem) =>
    void runLocked(`welcome-${aff.id}`, async () => {
      try {
        await apiFetch("/v1/workflows/partner-lifecycle", {
          method: "POST",
          body: JSON.stringify({ programId: aff.program_id, affiliateId: aff.id }),
        });
        notify(t("console.welcomeSent", { name: aff.display_name }, "Sent welcome emails to {{name}}."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.welcomeFailed", undefined, "Couldn't send the welcome emails"), "error");
      }
    });

  const partnerCsvColumns: CsvExportColumn<AffiliateItem>[] = [
    { header: "Partner ID", accessor: (r) => r.id },
    { header: "Name", accessor: (r) => r.display_name },
    { header: "Email", accessor: (r) => r.email },
    { header: "Handle", accessor: (r) => r.referral_handle },
    { header: "Referral Link", accessor: (r) => buildReferralLink(program?.primary_landing_url, r) },
    { header: "Status", accessor: (r) => r.status },
    { header: "Group", accessor: (r) => (r.group_id ? (groupNameById.get(r.group_id) ?? "") : "") },
    { header: "On Hold", accessor: (r) => formatMoney(r.pending_minor ?? 0, currency) },
    { header: "Available Balance", accessor: (r) => formatMoney(r.payable_minor ?? 0, currency) },
    { header: "Paid So Far", accessor: (r) => formatMoney(r.lifetime_paid_minor ?? 0, currency) },
  ];

  const columns: ColumnDef<AffiliateItem, unknown>[] = [
    {
      accessorKey: "display_name",
      header: t("console.colPartner", undefined, "Partner"),
      cell: (i) => (
        <div>
          <strong>{String(i.getValue())}</strong>
          <div className="of-muted" style={{ fontSize: 12 }}>
            {i.row.original.email} • @{i.row.original.referral_handle}
          </div>
          {parseRiskFlags(i.row.original.risk_flags_json).length > 0 && i.row.original.status === "pending" && (
            <span className="of-badge of-badge-warn" style={{ fontSize: 10.5, marginTop: 4 }}>
              {t("partnerReview.needsReview", undefined, "Held for review")}
            </span>
          )}
        </div>
      ),
    },
    {
      id: "balances",
      header: t("console.colBalances", undefined, "Earnings"),
      cell: (i) => {
        const a = i.row.original;
        return (
          <div style={{ fontSize: 12 }}>
            <span style={{ color: (a.payable_minor ?? 0) < 0 ? "var(--err)" : "var(--brand)", fontWeight: 700 }}>
              {t("portal.availableBalance")}: {formatMoney(a.payable_minor ?? 0, currency)}
            </span>
            <div className="of-muted">
              {t(
                "console.balanceHoldPaid",
                { hold: formatMoney(a.pending_minor ?? 0, currency), paid: formatMoney(a.lifetime_paid_minor ?? 0, currency) },
                "Waiting: {{hold}} • Paid: {{paid}}",
              )}
            </div>
            {(a.locked_minor ?? 0) > 0 && (
              <div className="of-muted">{t("openRuns.partnerLocked", { amount: formatMoney(a.locked_minor ?? 0, currency) }, "Being paid out: {{amount}}")}</div>
            )}
          </div>
        );
      },
    },
    {
      accessorKey: "status",
      header: t("partnerFlows.colStatusGroup", undefined, "Status"),
      cell: (i) => {
        const aff = i.row.original;
        return (
          <div className="of-stack" style={{ gap: 3 }}>
            <Status status={String(i.getValue())} />
            {(partnerMatchesStatus(aff, "no_clicks") || partnerMatchesStatus(aff, "no_sales")) && (
              <span className="of-muted" style={{ fontSize: 11.5 }}>
                {aff.activity === "none"
                  ? t("partnerFlows.filterNoClicks", undefined, "No clicks yet")
                  : t("partnerFlows.filterNoSales", undefined, "Clicks, no sales yet")}
              </span>
            )}
            {/* With one group, its name says nothing. */}
            {groups.length > 1 && aff.group_id && groupNameById.get(aff.group_id) && (
              <span className="of-muted" style={{ fontSize: 11.5 }}>
                {groupNameById.get(aff.group_id)}
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "actions",
      header: t("common.actions"),
      cell: (i) => {
        const aff = i.row.original;
        const referralLink = buildReferralLink(program?.primary_landing_url, aff);
        const canWrite = rbac.canWriteAffiliates;
        return (
          <div className="of-row" style={{ gap: 6, flexWrap: "nowrap" }} onClick={(e) => e.stopPropagation()}>
            {canWrite && (aff.status === "pending" || aff.status === "paused") ? (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={isLocked(`status-${aff.id}`)}
                onClick={() => setPartnerStatus(aff, "active")}
              >
                <CheckCircle2 size={12} aria-hidden="true" />{" "}
                {aff.status === "paused" ? t("console.resume", undefined, "Resume") : t("console.approve", undefined, "Approve")}
              </button>
            ) : referralLink && aff.status === "active" ? (
              <button
                type="button"
                className="of-btn of-btn-sm"
                data-testid={`copy-ref-link-${aff.id}`}
                aria-label={t("console.copyReferralLinkFor", { name: aff.display_name }, "Copy referral link for {{name}}")}
                onClick={() =>
                  void copyText(referralLink, t("console.copiedReferralLink", { link: referralLink }, "Copied referral link: {{link}}"), notify, t)
                }
              >
                <Copy size={11} aria-hidden="true" /> {t("console.copyReferralLink", undefined, "Copy link")}
              </button>
            ) : null}
            <KebabMenu
              label={t("console.moreActionsFor", { name: aff.display_name }, "More actions for {{name}}")}
              testId={`partner-menu-${aff.id}`}
              items={[
                {
                  id: "open",
                  label: t("console.viewDetails", undefined, "View details"),
                  testId: `inspect-partner-${aff.id}`,
                  onSelect: () => goTo({ section: "partners", partnerId: aff.id }),
                },
                aff.status === "active" &&
                  rbac.canWriteCoupons && {
                    id: "code",
                    label: t("partnerFlows.menuCreateCode", undefined, "Create promo code"),
                    onSelect: () => goTo({ section: "partners", partnerId: aff.id, partnerTab: "links" }),
                  },
                aff.status === "active" &&
                  rbac.canExecutePayouts && {
                    id: "bonus",
                    label: t("partnerFlows.menuGiveBonus", undefined, "Give a bonus"),
                    onSelect: () => goTo({ section: "partners", partnerId: aff.id, partnerTab: "referrals" }),
                  },
                canWrite &&
                  aff.status !== "banned_fraud" &&
                  aff.status !== "rejected" && {
                    id: "portal",
                    label: t("partnerFlows.menuOpenPortal", undefined, "Open their partner portal"),
                    disabled: isLocked(`sso-${aff.id}`),
                    onSelect: () => handleOpenPartnerPortalSso(aff),
                  },
                canWrite &&
                  aff.status === "active" && {
                    id: "welcome",
                    label: t("console.sendWelcome", undefined, "Send welcome emails"),
                    disabled: isLocked(`welcome-${aff.id}`),
                    onSelect: () => sendWelcome(aff),
                  },
                canWrite &&
                  aff.status === "active" && {
                    id: "pause",
                    label: t("console.pause", undefined, "Pause"),
                    disabled: isLocked(`status-${aff.id}`),
                    onSelect: () => askPause(aff),
                  },
                canWrite &&
                  aff.status === "pending" && {
                    id: "decline",
                    label: t("partnerFlows.menuDecline", undefined, "Decline…"),
                    danger: true,
                    onSelect: () => askDecline(aff),
                  },
                canWrite &&
                  aff.status === "banned_fraud" && {
                    id: "unban",
                    label: t("console.liftBan", undefined, "Lift ban…"),
                    testId: `lift-ban-${aff.id}`,
                    onSelect: () => askLiftBan(aff),
                  },
                canWrite &&
                  aff.status !== "banned_fraud" &&
                  aff.status !== "rejected" && {
                    id: "ban",
                    label: t("partnerFlows.menuBan", undefined, "Ban for fraud…"),
                    danger: true,
                    onSelect: () => askBan(aff),
                  },
                canWrite &&
                  (aff.status === "banned_fraud" || aff.status === "rejected" || aff.status === "paused") && {
                    id: "erase",
                    label: t("partnerFlows.menuErase", undefined, "Erase personal data…"),
                    danger: true,
                    onSelect: () => askErase(aff),
                  },
              ]}
            />
          </div>
        );
      },
    },
  ];

  const runBulkPartnerStatus = (rows: AffiliateItem[], nextStatus: "active" | "paused", clearSelection: () => void) => {
    if (!rbac.canWriteAffiliates || rows.length === 0) return;
    // Never reactivate banned or declined partners in bulk: lifting a ban needs a recorded reason.
    const eligible = rows.filter((aff) =>
      nextStatus === "active" ? aff.status === "pending" || aff.status === "paused" : aff.status === "active",
    );
    const skippedBlocked = nextStatus === "active" ? rows.filter((a) => a.status === "banned_fraud" || a.status === "rejected").length : 0;
    if (eligible.length === 0) {
      notify(
        skippedBlocked > 0
          ? t(
              "console.bulkSkipBlocked",
              { count: skippedBlocked },
              "{{count}} banned or declined {{count|partner|partners}} will be skipped. {{count|Open the partner to reinstate it|Open each one to reinstate it}}.",
            )
          : t("partnerFlows.bulkNothingToDo", undefined, "None of the selected rows need this change."),
      );
      return;
    }
    void runLocked("bulk-partners", async () => {
      const result = await runForEachRow(eligible, (aff) =>
        apiFetch(`/v1/affiliates/${aff.id}`, { method: "PATCH", body: JSON.stringify({ status: nextStatus }) }),
      );
      clearSelection();
      qc.invalidateQueries({ queryKey: ["affiliates"] });
      qc.invalidateQueries({ queryKey: ["coupons"] });
      notifyBulkResult(notify, t, result, (a) => `${a.display_name} (@${a.referral_handle})`);
      if (skippedBlocked > 0 && result.failed.length === 0) {
        notify(
          t(
            "console.bulkApprovedSkipped",
            { done: result.succeeded.length, skipped: skippedBlocked },
            "Approved {{done}}. Skipped {{skipped}} banned or declined {{skipped|partner|partners}}; {{skipped|open the partner to reinstate it|open each one to reinstate it}}.",
          ),
        );
      }
    });
  };

  /** Declines the selected applications with one reason; partners who already joined are left alone. */
  const askBulkDecline = (rows: AffiliateItem[], clearSelection: () => void) => {
    const pending = rows.filter((a) => a.status === "pending");
    if (!rbac.canWriteAffiliates || pending.length === 0) return;
    setConfirm({
      title: t("partnerFlows.bulkDeclineTitle", { count: pending.length }, "Decline {{count}} {{count|application|applications}}?"),
      body: t("partnerFlows.bulkDeclineBody", undefined, "Each applicant gets an email with the reason below."),
      confirmLabel: t("console.decline", undefined, "Decline"),
      danger: true,
      reason: {
        label: t("partnerFlows.declineReason", undefined, "Reason (shared with the applicant)"),
        placeholder: t("partnerFlows.declineReasonPlaceholder", undefined, "e.g. Your audience doesn't match our customers yet"),
        initial: t("console.defaultDeclineReason", undefined, "Application did not match current partner audience criteria."),
        required: true,
      },
      onConfirm: async (reason) => {
        const result = await runForEachRow(pending, (aff) => patchPartner(aff, { status: "rejected", rejectionReason: reason }));
        clearSelection();
        notifyBulkResult(notify, t, result, (a) => `${a.display_name} (@${a.referral_handle})`);
      },
    });
  };

  const runBulkGroup = (rows: AffiliateItem[], clearSelection: () => void) => {
    if (!rbac.canWriteAffiliates || !bulkGroupId) return;
    const eligible = rows.filter((a) => a.group_id !== bulkGroupId);
    if (eligible.length === 0) {
      notify(t("partnerFlows.bulkNothingToDo", undefined, "None of the selected rows need this change."));
      return;
    }
    void runLocked("bulk-partners", async () => {
      const result = await runForEachRow(eligible, (aff) =>
        apiFetch(`/v1/affiliates/${aff.id}`, { method: "PATCH", body: JSON.stringify({ groupId: bulkGroupId }) }),
      );
      clearSelection();
      setBulkGroupId("");
      qc.invalidateQueries({ queryKey: ["affiliates"] });
      notifyBulkResult(notify, t, result, (a) => `${a.display_name} (@${a.referral_handle})`);
    });
  };

  if (!program) {
    return <CreateProgramFirst canCreate={rbac.canWritePrograms} />;
  }

  const signupUrl = buildSignupLink(program.id);
  const pendingInvites = (invitationsQuery.data?.data ?? []).filter((inv) => inv.status === "pending");
  const copySignupLink = () =>
    void copyText(signupUrl, t("partnerFlows.copiedSignupLink", { url: signupUrl }, "Copied your partner signup link: {{url}}"), notify, t);

  const statusOptions: Array<{ id: PartnerStatusFilter; label: string; count: number }> = [
    { id: "all", label: t("partnerFlows.filterAll", undefined, "All"), count: affiliates.length },
    { id: "pending", label: t("partnerFlows.filterPending", undefined, "Waiting for approval"), count: statusCount("pending") },
    { id: "active", label: t("partnerFlows.filterActive", undefined, "Active"), count: statusCount("active") },
    { id: "no_clicks", label: t("partnerFlows.filterNoClicks", undefined, "No clicks yet"), count: statusCount("no_clicks") },
    { id: "no_sales", label: t("partnerFlows.filterNoSales", undefined, "Clicks, no sales yet"), count: statusCount("no_sales") },
    { id: "suspended", label: t("console.filterPausedBlocked", undefined, "Paused or blocked"), count: statusCount("suspended") },
    { id: "left", label: t("partnerReview.filterLeft", undefined, "Left the program"), count: statusCount("left") },
  ];
  const activeChips = [
    ...(statusFilter !== "all"
      ? [
          {
            id: "status",
            label: t("partnerFlows.chipStatus", { status: statusOptions.find((o) => o.id === statusFilter)?.label ?? statusFilter }, "Status: {{status}}"),
            onRemove: () => setStatusFilter("all"),
          },
        ]
      : []),
    ...(query.trim()
      ? [{ id: "q", label: t("partnerFlows.chipSearch", { q: query.trim() }, "Search: “{{q}}”"), onRemove: () => setQuery("") }]
      : []),
  ];
  const clearAllFilters = () => {
    setQuery("");
    setStatusFilter("all");
  };

  return (
    <div className="of-stack">
      <div className="of-card of-stack" data-testid="partners-grow-card">
        <div className="of-card-header" style={{ flexWrap: "wrap", gap: 8 }}>
          <h3 className="of-card-title">{t("console.partnerDirectoryTitle", undefined, "Partners")}</h3>
          <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
            {rbac.canWriteAffiliates && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                data-testid="invite-partner-btn"
                aria-haspopup="dialog"
                onClick={() => setAddOpen(true)}
              >
                <UserPlus size={13} aria-hidden="true" /> {t("partnerFlows.addPartnerTitle", undefined, "Add partner")}
              </button>
            )}
            <button type="button" className="of-btn of-btn-sm" data-testid="copy-signup-link-btn" onClick={copySignupLink}>
              <Copy size={12} aria-hidden="true" /> {t("partnerFlows.copySignupLink", undefined, "Copy signup link")}
            </button>
          </div>
        </div>

        {pendingInvites.length > 0 && (
          <AdvancedOptions label={t("console.pendingInvites", { count: pendingInvites.length }, "Waiting for a reply ({{count}})")}>
            <PendingInvitesList
              t={t}
              programId={program.id}
              invites={pendingInvites}
              canWrite={rbac.canWriteAffiliates}
              lock={{ isLocked, runLocked }}
              apiFetch={apiFetch}
              formatDate={formatDate}
              notify={notify}
              copyText={copyToClipboard}
              onChanged={() => void qc.invalidateQueries({ queryKey: ["partner-invitations"] })}
            />
          </AdvancedOptions>
        )}

        {affiliatesQuery.isError && affiliates.length === 0 ? (
          <QueryStatusLine q={affiliatesQuery} />
        ) : affiliates.length === 0 && !affiliatesQuery.isLoading ? (
          <div className="of-empty ofp-empty-cta" data-testid="partners-empty">
            <Users size={22} color="#5b6f00" aria-hidden="true" />
            <h4>{t("partnerFlows.partnersEmptyTitle", undefined, "Add your first partner")}</h4>
            <p>
              {t(
                "partnerFlows.partnersEmptyBody",
                undefined,
                "Paste their email and we'll invite them. Each partner gets a referral link and their own portal.",
              )}
            </p>
            {rbac.canWriteAffiliates && (
              <button type="button" className="of-btn of-btn-primary" onClick={() => setAddOpen(true)}>
                <UserPlus size={14} aria-hidden="true" /> {t("partnerFlows.addPartnerTitle", undefined, "Add partner")}
              </button>
            )}
            <span className="ofp-hint">
              {t("partnerFlows.emptySignupHint", undefined, "Partners can also apply on their own:")}{" "}
              <button type="button" className="ofp-linkish" onClick={copySignupLink}>
                {t("partnerFlows.copySignupLinkLower", undefined, "copy your signup link")}
              </button>
            </span>
          </div>
        ) : (
          <>
            <FilterChips
              options={statusOptions.filter((o) => o.count > 0 || ALWAYS_SHOWN_FILTERS.has(o.id) || o.id === statusFilter)}
              value={statusFilter}
              onChange={(v) => setStatusFilter(v)}
              ariaLabel={t("partnerFlows.filterByStatus", undefined, "Filter by status")}
              testId="partners-status-pills"
              dataAttr="data-partner-filter"
            />
            <ActiveFilterChips chips={activeChips} onClearAll={clearAllFilters} />
            <DataTable
              data={filteredAffiliates}
              columns={columns}
              getRowId={(row) => row.id}
              selectable={rbac.canWriteAffiliates}
              selectedIds={selectedIds}
              onSelectedIdsChange={setSelectedIds}
              onRowClick={(row) => goTo({ section: "partners", partnerId: row.id })}
              exportCsvFilename={`partners-${program.slug}.csv`}
              exportCsvColumns={partnerCsvColumns}
              labels={labels}
              {...tableQueryState(affiliatesQuery, t)}
              searchValue={query}
              onSearchChange={setQuery}
              emptyMessage={t("console.noPartnersMatch", undefined, "No partners match this filter.")}
              emptyAction={
                activeChips.length > 0 ? (
                  <button type="button" className="of-btn of-btn-sm" onClick={clearAllFilters}>
                    {t("partnerFlows.clearFilters", undefined, "Clear all")}
                  </button>
                ) : undefined
              }
              searchPlaceholder={t("console.searchPartners", undefined, "Search by name, email or handle…")}
              bulkActions={
                rbac.canWriteAffiliates
                  ? (selectedRows: AffiliateItem[], clearSelection: () => void) => (
                      <>
                        {selectedRows.length < filteredAffiliates.length && (
                          <button
                            type="button"
                            className="ofp-linkish"
                            data-testid="select-all-matching"
                            onClick={() => setSelectedIds(filteredAffiliates.map((a) => a.id))}
                          >
                            {t("partnerFlows.selectAllMatching", { count: filteredAffiliates.length }, "Select all {{count}} matching")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="of-btn of-btn-primary of-btn-sm"
                          disabled={isLocked("bulk-partners")}
                          onClick={() => runBulkPartnerStatus(selectedRows, "active", clearSelection)}
                        >
                          <CheckCircle2 size={12} aria-hidden="true" /> {t("partnerFlows.bulkApprove", undefined, "Approve")}
                        </button>
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          disabled={isLocked("bulk-partners")}
                          onClick={() => runBulkPartnerStatus(selectedRows, "paused", clearSelection)}
                        >
                          <PauseCircle size={12} aria-hidden="true" /> {t("partnerFlows.bulkPause", undefined, "Pause")}
                        </button>
                        {selectedRows.some((a) => a.status === "pending") && (
                          <button
                            type="button"
                            className="of-btn of-btn-sm"
                            disabled={isLocked("bulk-partners")}
                            title={t("partnerFlows.bulkDeclineHint", undefined, "Declines the selected applications. Partners who already joined are skipped.")}
                            onClick={() => askBulkDecline(selectedRows, clearSelection)}
                          >
                            <XCircle size={12} aria-hidden="true" /> {t("console.decline", undefined, "Decline")}
                          </button>
                        )}
                        {groups.length > 0 && (
                          <span className="of-row" style={{ gap: 4 }}>
                            <select
                              className="of-select"
                              style={{ width: "auto", padding: "3px 8px", fontSize: 12, maxWidth: 160 }}
                              aria-label={t("partnerFlows.bulkGroupLabel", undefined, "Move to group")}
                              value={bulkGroupId}
                              onChange={(e) => setBulkGroupId(e.target.value)}
                            >
                              <option value="">{t("partnerFlows.bulkGroupPlaceholder", undefined, "Move to group…")}</option>
                              {groups.map((g) => (
                                <option key={g.id} value={g.id}>
                                  {g.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="of-btn of-btn-sm"
                              disabled={!bulkGroupId || isLocked("bulk-partners")}
                              onClick={() => runBulkGroup(selectedRows, clearSelection)}
                            >
                              {t("partnerFlows.bulkGroupApply", undefined, "Move")}
                            </button>
                          </span>
                        )}
                        <button
                          type="button"
                          className="of-btn of-btn-sm"
                          onClick={() => downloadRecordsCsv(`partners-${program.slug}-selected.csv`, selectedRows, partnerCsvColumns)}
                        >
                          <Download size={12} aria-hidden="true" /> {t("partnerFlows.bulkExport", undefined, "Export")}
                        </button>
                      </>
                    )
                  : undefined
              }
            />
          </>
        )}
      </div>

      {/* Promo codes */}
      <div className="of-card of-stack" id="partners-codes">
        <div className="of-card-header" style={{ flexWrap: "wrap", gap: 8 }}>
          <h3 className="of-card-title">
            <Tag size={16} aria-hidden="true" /> {t("console.promoCodesTitle", { count: promoCodes.length }, "Promo codes ({{count}})")}
          </h3>
          {rbac.canWriteCoupons ? (
            !codeFormOpen && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                aria-expanded={codeFormOpen}
                data-testid="open-promo-code-form"
                onClick={() => setCodeFormOpen(true)}
              >
                <Plus size={12} aria-hidden="true" /> {t("partnerFlows.createCode", undefined, "Create promo code")}
              </button>
            )
          ) : (
            <span className="of-badge">{t("ux.readOnlyRoleBadge")}</span>
          )}
        </div>
        <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
          {t(
            "promoCodes.disclosureHint",
            undefined,
            "Remind creators to disclose the partnership (for example \"#ad\") whenever they share their code. FTC and ASA rules require it.",
          )}
        </p>
        {rbac.canWriteCoupons && codeFormOpen && (
          <div className="of-card of-stack" style={{ padding: 14, background: "var(--bg)" }}>
            <PromoCodeForm
              program={program}
              partners={activePartners}
              codes={allCoupons}
              notify={notify}
              autoFocus
              onDone={() => setCodeFormOpen(false)}
            />
            <button type="button" className="of-btn of-btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setCodeFormOpen(false)}>
              {t("partnerFlows.closeForm", undefined, "Close")}
            </button>
          </div>
        )}
        {promoCodes.length > 0 && (
          <FilterChips
            options={[
              { id: "all" as const, label: t("partnerFlows.filterAll", undefined, "All") },
              { id: "active" as const, label: t("partnerFlows.filterActive", undefined, "Active") },
              { id: "paused" as const, label: t("partnerFlows.filterPaused", undefined, "Paused") },
              { id: "rotated" as const, label: t("console.promoReplacedExpired", undefined, "Replaced or expired") },
            ]}
            value={couponStatusFilter}
            onChange={setCouponStatusFilter}
            ariaLabel={t("partnerFlows.filterByStatus", undefined, "Filter by status")}
          />
        )}
        <PromoCodeTable
          program={program}
          codes={filteredCoupons}
          partnerNameById={partnerNameById}
          query={couponsQuery}
          notify={notify}
          canWrite={rbac.canWriteCoupons}
          selectable
          csvFilename={`promo-codes-${program.slug}.csv`}
          emptyMessage={
            promoCodes.length > 0
              ? t("console.noPromoMatch", undefined, "No promo codes match this filter.")
              : activePartners.length === 0
                ? t("partnerFlows.codesEmptyNoPartners", undefined, "No promo codes yet. Approve a partner first, then create a code for them.")
                : t("partnerFlows.codesEmpty", undefined, "No promo codes yet. Give each creator one code they can say out loud.")
          }
          emptyAction={
            rbac.canWriteCoupons && !codeFormOpen && activePartners.length > 0 && promoCodes.length === 0 ? (
              <button type="button" className="of-btn of-btn-primary of-btn-sm" onClick={() => setCodeFormOpen(true)}>
                {t("partnerFlows.createCode", undefined, "Create promo code")}
              </button>
            ) : undefined
          }
        />
      </div>

      {/* Briefs */}
      <div className="of-card of-stack" id="partners-campaigns">
        <div className="of-card-header">
          <h3 className="of-card-title">
            <Video size={16} aria-hidden="true" /> {t("partnerFlows.briefsListTitle", undefined, "Your briefs")}
          </h3>
          <span className="of-badge of-badge-brand">
            {t(
              "console.campaignsCounts",
              { briefs: (campaignsQuery.data?.data ?? []).length, posts: (deliverablesQuery.data?.data ?? []).length },
              "{{briefs}} campaigns • {{posts}} submitted posts",
            )}
          </span>
        </div>
        {rbac.canWriteAffiliates && (
          <AdvancedOptions label={t("partnerFlows.newBriefTitle", undefined, "New brief")} defaultOpen={(campaignsQuery.data?.data ?? []).length === 0}>
            <BriefForm program={program} canWrite={rbac.canWriteAffiliates} notify={notify} />
          </AdvancedOptions>
        )}
        {(campaignsQuery.data?.data ?? []).length === 0 ? (
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t("partnerFlows.briefsEmpty", undefined, "No briefs yet. Publish one above and partners see it in their portal.")}
          </p>
        ) : (
          <div className="of-stack" style={{ gap: 5 }}>
            {(campaignsQuery.data?.data ?? []).map((cmp) => (
              <div
                key={cmp.id}
                className="of-row"
                style={{ justifyContent: "space-between", fontSize: 12.5, padding: "6px 8px", background: "var(--bg)", borderRadius: 8, gap: 8, flexWrap: "wrap" }}
              >
                <span>
                  <strong>{cmp.title}</strong> ({cmp.platform} • {formatMoney(cmp.flat_bounty_minor, currency)}
                  {cmp.bonus_rate_bps ? ` • ${t("partnerFlows.briefExtraRate", { rate: cmp.bonus_rate_bps / 100 }, "+{{rate}}% commission")}` : ""}
                  {cmp.max_creators ? ` • ${t("partnerFlows.briefSlots", { count: cmp.max_creators }, "{{count}} spots")}` : ""})
                </span>
                <div className="of-row" style={{ gap: 6 }}>
                  <Status status={cmp.status} />
                  {rbac.canWriteAffiliates && (
                    <KebabMenu
                      label={t("partnerFlows.moreForBrief", { title: cmp.title }, "More actions for {{title}}")}
                      items={[
                        {
                          id: "toggle",
                          label: cmp.status === "active" ? t("console.pause", undefined, "Pause") : t("console.resume", undefined, "Resume"),
                          disabled: isLocked(`cmp-toggle-${cmp.id}`),
                          onSelect: () =>
                            void runLocked(`cmp-toggle-${cmp.id}`, async () => {
                              const next = cmp.status === "active" ? "paused" : "active";
                              try {
                                await apiFetch(`/v1/campaigns/${cmp.id}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
                                qc.invalidateQueries({ queryKey: ["creator-campaigns"] });
                                notify(
                                  next === "active"
                                    ? t("console.campaignResumed", { title: cmp.title }, "Resumed \"{{title}}\".")
                                    : t("console.campaignPaused", { title: cmp.title }, "Paused \"{{title}}\"."),
                                );
                              } catch (err) {
                                failNotify(err);
                              }
                            }),
                        },
                        {
                          id: "delete",
                          label: t("partnerFlows.deleteBrief", undefined, "Delete brief…"),
                          danger: true,
                          onSelect: () =>
                            setConfirm({
                              title: t("partnerFlows.deleteBriefTitle", { title: cmp.title }, "Delete brief “{{title}}”?"),
                              body: t("partnerFlows.deleteBriefBody", undefined, "Submitted posts stay in the history."),
                              confirmLabel: t("partnerFlows.deleteConfirm", undefined, "Delete"),
                              danger: true,
                              onConfirm: async () => {
                                try {
                                  await apiFetch(`/v1/campaigns/${cmp.id}`, { method: "DELETE" });
                                  qc.invalidateQueries({ queryKey: ["creator-campaigns"] });
                                  notify(t("console.campaignDeleted", { title: cmp.title }, "Deleted \"{{title}}\"."));
                                } catch (err) {
                                  failNotify(err);
                                }
                              },
                            }),
                        },
                      ]}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="of-stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 13 }}>{t("console.deliverablesTitle", undefined, "Posts submitted by creators")}</strong>
          {deliverablesQuery.isLoading || deliverablesQuery.isError ? (
            <QueryStatusLine q={deliverablesQuery} />
          ) : (deliverablesQuery.data?.data ?? []).length === 0 ? (
            <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
              {t(
                "console.deliverablesEmpty",
                undefined,
                "Creators submit links to their posts from the partner portal. Approve a post here to add the campaign fee to their balance.",
              )}
            </p>
          ) : (
            deliverablesQuery.data!.data.map((d) => (
              <div key={d.id} className="of-stack" style={{ gap: 6, padding: "8px 0", borderBottom: "1px solid var(--border)", fontSize: 12.5 }}>
                <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
                  <div>
                    <strong>@{d.referral_handle}</strong> • {d.campaign_title} (
                    {t("console.viewsCount", { count: d.reported_views.toLocaleString(intlLocale) }, "{{count}} views")})
                    <div>
                      <a href={toSafeExternalHref(d.content_url)} target="_blank" rel="noreferrer" style={{ color: "var(--brand)", textDecoration: "underline" }}>
                        {d.content_url.slice(0, 46)}
                      </a>
                    </div>
                    {d.reviewer_note && (
                      <div className="of-muted" style={{ fontSize: 11.5 }}>
                        {t("console.noteLabel", { note: d.reviewer_note }, "Note: {{note}}")}
                      </div>
                    )}
                  </div>
                  <Status status={d.status} />
                </div>
                {rbac.canWriteAffiliates && d.status === "submitted" && (
                  <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <input
                      className="of-input"
                      style={{ flex: 1, minWidth: 160, padding: "4px 8px", fontSize: 12 }}
                      placeholder={t("console.feedbackForCreator", undefined, "Feedback for the creator (optional)")}
                      aria-label={t("console.feedbackForCreator", undefined, "Feedback for the creator (optional)")}
                      value={reviewNotes[d.id] ?? ""}
                      onChange={(e) => setReviewNotes((prev) => ({ ...prev, [d.id]: e.target.value }))}
                    />
                    <button
                      type="button"
                      className="of-btn of-btn-primary of-btn-sm"
                      disabled={isLocked(`dlv-rev-${d.id}`)}
                      onClick={() =>
                        void runLocked(`dlv-rev-${d.id}`, async () => {
                          try {
                            const r = await apiFetch<{ data: { bountyCommissionMinor?: number; bountyAmountMinor?: number } }>(
                              `/v1/deliverables/${d.id}/review`,
                              {
                                method: "POST",
                                headers: { "Idempotency-Key": `dlv_approve_${d.id}` },
                                body: JSON.stringify({ decision: "approved", reviewerNote: reviewNotes[d.id] || undefined }),
                              },
                            );
                            qc.invalidateQueries({ queryKey: ["creator-deliverables"] });
                            qc.invalidateQueries({ queryKey: ["affiliates"] });
                            qc.invalidateQueries({ queryKey: ["ledger"] });
                            qc.invalidateQueries({ queryKey: ["ledger-audit"] });
                            notify(
                              t(
                                "console.deliverableApproved",
                                { amount: formatMoney(r.data.bountyCommissionMinor ?? r.data.bountyAmountMinor ?? d.campaign_bounty_minor, currency) },
                                "Post approved. Added {{amount}} to the creator's balance.",
                              ),
                            );
                          } catch (err) {
                            notify(err instanceof Error ? err.message : t("console.reviewFailed", undefined, "Couldn't save the review"), "error");
                          }
                        })
                      }
                    >
                      {t("console.approveAndPay", { amount: formatMoney(d.campaign_bounty_minor, currency) }, "Approve ({{amount}})")}
                    </button>
                    <button
                      type="button"
                      className="of-btn of-btn-sm"
                      disabled={isLocked(`dlv-rev-${d.id}`)}
                      onClick={() =>
                        void runLocked(`dlv-rev-${d.id}`, async () => {
                          const note = (reviewNotes[d.id] ?? "").trim();
                          if (!note) {
                            notify(t("console.revisionNeedsNote", undefined, "Write what the creator should change first."), "error");
                            return;
                          }
                          try {
                            await apiFetch(`/v1/deliverables/${d.id}/review`, {
                              method: "POST",
                              body: JSON.stringify({ decision: "revision_requested", reviewerNote: note }),
                            });
                            qc.invalidateQueries({ queryKey: ["creator-deliverables"] });
                            notify(t("console.revisionRequested", undefined, "Asked the creator for changes."));
                          } catch (err) {
                            notify(err instanceof Error ? err.message : t("console.reviewFailed", undefined, "Couldn't save the review"), "error");
                          }
                        })
                      }
                    >
                      {t("console.requestChanges", undefined, "Ask for changes")}
                    </button>
                    <button
                      type="button"
                      className="of-btn of-btn-danger of-btn-sm"
                      disabled={isLocked(`dlv-rev-${d.id}`)}
                      onClick={() =>
                        void runLocked(`dlv-rev-${d.id}`, async () => {
                          try {
                            await apiFetch(`/v1/deliverables/${d.id}/review`, {
                              method: "POST",
                              body: JSON.stringify({ decision: "rejected", reviewerNote: reviewNotes[d.id] || undefined }),
                            });
                            qc.invalidateQueries({ queryKey: ["creator-deliverables"] });
                            notify(t("console.deliverableDeclined", undefined, "Post declined."));
                          } catch (err) {
                            notify(err instanceof Error ? err.message : t("console.reviewFailed", undefined, "Couldn't save the review"), "error");
                          }
                        })
                      }
                    >
                      {t("console.decline", undefined, "Decline")}
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
          {(campaignAppsQuery.data?.data?.length ?? 0) > 0 && (
            <div className="of-stack" style={{ gap: 6, marginTop: 8, paddingTop: 8, borderTop: "1px solid var(--border)" }}>
              <strong style={{ fontSize: 12.5 }}>
                {t("console.campaignApplications", { count: campaignAppsQuery.data!.data.length }, "Creators asking to join ({{count}})")}
              </strong>
              {campaignAppsQuery.data!.data.map((app) => (
                <div key={app.id} className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontSize: 12 }}>
                  <div>
                    <strong>@{app.referral_handle}</strong> • {app.campaign_title}
                    {(app.pitch_note ?? app.pitch_text) && <div className="of-muted" style={{ fontSize: 11.5 }}>“{app.pitch_note ?? app.pitch_text}”</div>}
                  </div>
                  <div className="of-row" style={{ gap: 6 }}>
                    <Status status={app.status} />
                    {rbac.canWriteAffiliates && (app.status === "applied" || app.status === "pending") && (
                      <>
                        {(["approved", "rejected"] as const).map((decision) => (
                          <button
                            key={decision}
                            type="button"
                            className={`of-btn of-btn-sm ${decision === "approved" ? "of-btn-primary" : ""}`}
                            disabled={isLocked(`app-rev-${app.id}`)}
                            onClick={() =>
                              void runLocked(`app-rev-${app.id}`, async () => {
                                try {
                                  await apiFetch(`/v1/campaign-applications/${app.id}/review`, {
                                    method: "POST",
                                    body: JSON.stringify({ decision }),
                                  });
                                  qc.invalidateQueries({ queryKey: ["campaign-applications"] });
                                  notify(
                                    decision === "approved"
                                      ? t(
                                          "console.campaignAppApproved",
                                          { handle: app.referral_handle, title: app.campaign_title },
                                          "Approved @{{handle}} for {{title}}.",
                                        )
                                      : t("console.campaignAppDeclined", { handle: app.referral_handle }, "Declined @{{handle}}."),
                                  );
                                } catch (err) {
                                  notify(err instanceof Error ? err.message : t("console.reviewFailed", undefined, "Couldn't save the review"), "error");
                                }
                              })
                            }
                          >
                            {decision === "approved" ? t("console.approve", undefined, "Approve") : t("console.decline", undefined, "Decline")}
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bonuses & business deals */}
      <div className="of-card of-stack" id="partners-vip">
        <div className="of-card-header">
          <h3 className="of-card-title">
            <Sparkles size={16} color="#5b6f00" aria-hidden="true" /> {t("console.grantBonusTitle", undefined, "Give a partner a bonus")}
          </h3>
          {!rbac.canExecutePayouts && <span className="of-badge">{t("console.needsFinanceRole", undefined, "Needs the Finance, Admin or Owner role")}</span>}
        </div>
        <span className="of-muted" style={{ fontSize: 12 }}>
          {t("partnerFlows.bonusDesc", undefined, "Adds money to the partner's balance and emails them a receipt.")}
        </span>
        <BonusForm program={program} partners={activePartners} canGrant={rbac.canExecutePayouts} notify={notify} />
      </div>

      <div className="of-card of-stack">
        <div className="of-card-header">
          <h3 className="of-card-title">
            <Users size={16} aria-hidden="true" />{" "}
            {t("partnerFlows.dealsTitle", { count: dealsQuery.data?.data?.length ?? 0 }, "Business deals partners registered ({{count}})")}
          </h3>
        </div>
        {rbac.canWriteAffiliates && (
          <AdvancedOptions>
            <div className="of-field" style={{ maxWidth: 260 }}>
              <label className="of-label" htmlFor={fid("deal-lock")}>
                {t("partnerFlows.dealLockLabel", undefined, "Days an approved deal stays with the partner")}
              </label>
              <input
                id={fid("deal-lock")}
                className="of-input"
                type="number"
                min={7}
                max={365}
                value={dealLockDays}
                onChange={(e) => setDealLockDays(Math.max(7, Math.min(365, Number(e.target.value) || 90)))}
              />
            </div>
          </AdvancedOptions>
        )}
        {(dealsQuery.data?.data?.length ?? 0) === 0 ? (
          dealsQuery.isLoading || dealsQuery.isError ? (
            <QueryStatusLine q={dealsQuery} />
          ) : (
            <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
              {t(
                "console.dealsEmpty",
                undefined,
                "No leads yet. Partners can register a business they're talking to, so the sale is credited to them if it closes.",
              )}
            </p>
          )
        ) : (
          <div className="of-stack" style={{ gap: 8 }}>
            {dealsQuery.data!.data.slice(0, 20).map((d) => (
              <div key={d.id} className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--border)" }}>
                <div>
                  <strong>{d.company_name}</strong> ({d.prospect_email}) •{" "}
                  {t("console.dealEstimate", { amount: formatMoney(d.estimated_value_minor, d.currency) }, "Estimated {{amount}}")}
                  <div className="of-muted" style={{ fontSize: 12 }}>
                    {t("console.dealMeta", { handle: d.referral_handle || d.affiliate_id, date: formatDate(d.expires_at) }, "Partner: @{{handle}} • Expires {{date}}")}
                    {d.notes ? ` • "${d.notes}"` : ""}
                  </div>
                </div>
                <div className="of-row" style={{ gap: 6 }}>
                  <Status status={d.status} />
                  {rbac.canWriteAffiliates && d.status === "submitted" && (
                    <>
                      {(["approved", "rejected"] as const).map((decision) => (
                        <button
                          key={decision}
                          type="button"
                          className={`of-btn of-btn-sm ${decision === "approved" ? "of-btn-primary" : ""}`}
                          disabled={isLocked(`deal-rev-${d.id}`)}
                          onClick={() =>
                            void runLocked(`deal-rev-${d.id}`, async () => {
                              try {
                                await apiFetch(`/v1/deals/${d.id}/review`, {
                                  method: "POST",
                                  body: JSON.stringify(decision === "approved" ? { decision, lockDays: dealLockDays } : { decision }),
                                });
                                qc.invalidateQueries({ queryKey: ["deal-registrations"] });
                                notify(
                                  decision === "approved"
                                    ? t(
                                        "console.dealApproved",
                                        { company: d.company_name, days: dealLockDays },
                                        "Approved {{company}}. The lead stays with this partner for {{days}} days.",
                                      )
                                    : t("console.dealDeclined", { company: d.company_name }, "Declined {{company}}."),
                                );
                              } catch (err) {
                                notify(err instanceof Error ? err.message : t("console.reviewFailed", undefined, "Couldn't save the review"), "error");
                              }
                            })
                          }
                        >
                          {decision === "approved"
                            ? t("console.dealApprove", { days: dealLockDays }, "Approve ({{days}} days)")
                            : t("console.decline", undefined, "Decline")}
                        </button>
                      ))}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <AddPartnerDrawer
        open={addOpen}
        onClose={closeAdd}
        program={program}
        groups={groups}
        canSetCustomRate={rbac.canWritePrograms}
        notify={notify}
      />
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} testId="partner-confirm-dialog" />
      <PartnerDetailDrawer
        open={Boolean(selectedPartner)}
        partner={selectedPartner}
        program={program}
        groups={groups}
        userRole={rbac.role}
        onClose={closePartnerDrawer}
        onOpenPortalSso={handleOpenPartnerPortalSso}
        notify={notify}
      />
    </div>
  );
}

export function ConversionsTab({
  program,
  userRole = "owner",
  notify,
  envMode,
  onSwitchEnv,
}: {
  program: ProgramItem | null;
  userRole?: string;
  notify: (msg: string, kind?: "info" | "error") => void;
  envMode?: "live" | "test";
  onSwitchEnv?: (next: "live" | "test") => void;
  onNavigate?: (section: string) => void;
}) {
  const qc = useQueryClient();
  const { t, formatDate } = useI18n();
  const rbac = useWorkspaceRbac(userRole);
  const { isLocked, runLocked } = useActionLock();
  const { goTo } = useConsoleNavigation();
  const labels = useTableLabels();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const currency = program?.currency ?? "USD";
  const actions = useOrderActions(notify, currency);
  const isTestMode = (envMode ?? getApiContext().envMode) === "test";

  const [view, setView] = useSearchParamState("view", ORDERS_VIEWS, "orders");
  const [rawStatus, setOrderStatusFilter] = useSearchParamState("status", ORDER_STATUS_PARAM_VALUES, "all");
  const orderStatusFilter = normalizeOrderFilter(rawStatus);
  useEffect(() => {
    if (rawStatus !== orderStatusFilter) setOrderStatusFilter(orderStatusFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawStatus, orderStatusFilter]);
  const [commissionStatusFilter, setCommissionStatusFilter] = useSearchParamState("commissionStatus", COMMISSION_STATUS_FILTERS, "all");
  const [openOrderId, setOpenOrderId] = useSearchTextParam("order");
  const closeOrder = useStableCallback(() => setOpenOrderId(""));
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [partialRefundTarget, setPartialRefundTarget] = useState<ConversionItem | null>(null);
  const [partialRefundMinor, setPartialRefundMinor] = useState(0);
  const [partialRefundReason, setPartialRefundReason] = useState("");
  const [linkFormOpen, setLinkFormOpen] = useState(false);
  const [newCustExtId, setNewCustExtId] = useState("");
  const [newCustAffId, setNewCustAffId] = useState("");

  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;

  // Search and filters are answered by the server: an order from last year is found as easily as today's.
  const [orderSearch, setOrderSearch] = useState("");
  const [commissionSearch, setCommissionSearch] = useState("");
  const [customerSearch, setCustomerSearch] = useState("");
  const orderQ = useDebounced(orderSearch.trim());
  const commissionQ = useDebounced(commissionSearch.trim());
  const customerQ = useDebounced(customerSearch.trim());
  const ordersPath = withQuery("/v1/conversions", { programId: program?.id, status: ORDER_FILTER_STATUSES[orderStatusFilter], q: orderQ });
  const { query: convsQuery, rows: allOrders } = usePagedList<ConversionItem>(
    ["conversions", envScope, program?.id, orderStatusFilter, orderQ],
    Boolean(program?.id) && rbac.canReadConversions,
    ordersPath,
  );
  // Everything that waits for a decision, whatever the list below shows.
  const toReviewQuery = useQuery({
    queryKey: ["conversions", envScope, program?.id, "to-review"],
    enabled: Boolean(program?.id) && rbac.canReadConversions,
    queryFn: () =>
      apiFetch<ListPage<ConversionItem>>(withQuery("/v1/conversions", { programId: program!.id, status: "flagged_hold", limit: "500" })),
  });

  const fraudFlagsQuery = useQuery({
    queryKey: ["fraud-flags", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadConversions,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          program_id: string;
          conversion_id: string | null;
          affiliate_id: string;
          rule_code: string;
          risk_points: number;
          resolution: string;
          created_at: number;
        }>;
      }>(`/v1/fraud-flags?programId=${encodeURIComponent(program!.id)}`),
  });

  // Zero-403 RBAC Guard (`FE-10`): `GET /v1/commissions` requires `ledger:read`.
  const commissionsPath = withQuery("/v1/commissions", { programId: program?.id, status: COMMISSION_FILTER_STATUSES[commissionStatusFilter], q: commissionQ });
  const { query: commissionsQuery, rows: allCommissions } = usePagedList<CommissionItem>(
    ["commissions", envScope, program?.id, commissionStatusFilter, commissionQ],
    Boolean(program?.id) && rbac.canReadLedger && view === "commissions",
    commissionsPath,
  );

  const partnersListQuery = useQuery({
    queryKey: ["affiliates", envScope, program?.id],
    enabled: !!program?.id && rbac.canReadAffiliates,
    queryFn: () => apiFetch<{ data: AffiliateItem[] }>(`/v1/affiliates?programId=${program!.id}`),
  });

  const customersPath = withQuery("/v1/customers", { programId: program?.id, q: customerQ });
  const { query: customersQuery, rows: allCustomers } = usePagedList<CustomerItem>(
    ["customers", envScope, program?.id, customerQ],
    Boolean(program?.id) && rbac.canReadConversions && view === "customers",
    customersPath,
  );

  const partners = partnersListQuery.data?.data ?? [];
  const partnerNameById = useMemo(
    () => new Map(partners.map((a) => [a.id, `${a.display_name} (@${a.referral_handle})`] as const)),
    [partners],
  );
  /** Names come with each row, so they show for every partner, not only the ones loaded in the picker. */
  const partnerLabel = (id: string, row?: { partner_name?: string | null; partner_handle?: string | null }) =>
    row?.partner_name ? `${row.partner_name}${row.partner_handle ? ` (@${row.partner_handle})` : ""}` : (partnerNameById.get(id) ?? id);

  const reviewOrders = toReviewQuery.data?.data ?? [];
  const reviewQueue = reviewOrders.map((cv) => cv.id);
  const loadedOrder = openOrderId ? (allOrders.find((cv) => cv.id === openOrderId) ?? reviewOrders.find((cv) => cv.id === openOrderId) ?? null) : null;
  const openOrderQuery = useQuery({
    queryKey: ["conversions", envScope, "one", openOrderId],
    enabled: Boolean(openOrderId) && !loadedOrder && !convsQuery.isLoading && !toReviewQuery.isLoading && rbac.canReadConversions,
    queryFn: () => apiFetch<{ data: ConversionItem }>(`/v1/conversions/${encodeURIComponent(openOrderId)}`),
  });
  const openOrder = loadedOrder ?? (openOrderId ? (openOrderQuery.data?.data ?? null) : null);
  const openOrderCommissionsQuery = useQuery({
    queryKey: ["commissions", envScope, "order", openOrder?.id],
    enabled: Boolean(openOrder) && rbac.canReadLedger,
    queryFn: () => apiFetch<{ data: CommissionItem[] }>(withQuery("/v1/commissions", { conversionId: openOrder!.id })),
  });

  const orderCsvColumns: CsvExportColumn<ConversionItem>[] = [
    { header: "Order ID", accessor: (r) => r.external_order_id },
    { header: "Partner", accessor: (r) => (r.affiliate_id ? partnerLabel(r.affiliate_id, r) : "Unattributed") },
    { header: "Channel", accessor: (r) => r.channel },
    { header: "Kind", accessor: (r) => r.event_kind },
    { header: "Gross", accessor: (r) => formatMoney(r.gross_amount_minor, currency) },
    { header: "Net Basis", accessor: (r) => formatMoney(r.net_basis_amount_minor, currency) },
    { header: "Refunded", accessor: (r) => formatMoney(r.refunded_amount_minor ?? 0, currency) },
    { header: "Risk Score", accessor: (r) => r.risk_score },
    { header: "Status", accessor: (r) => r.status },
  ];

  const columns: ColumnDef<ConversionItem, unknown>[] = [
    {
      accessorKey: "external_order_id",
      header: t("console.colOrder", undefined, "Order"),
      cell: (i) => (
        <div className="of-stack" style={{ gap: 2 }}>
          <span className="of-mono">{String(i.getValue())}</span>
          <span className="of-muted" style={{ fontSize: 11 }}>
            {i.row.original.created_at ? formatDate(i.row.original.created_at) : ""}
          </span>
        </div>
      ),
    },
    {
      id: "partner",
      header: t("console.colPartner", undefined, "Partner"),
      accessorFn: (row) => (row.affiliate_id ? partnerLabel(row.affiliate_id, row) : ""),
      cell: (i) =>
        i.getValue() ? <span>{String(i.getValue())}</span> : <span className="of-muted">{t("console.unassigned", undefined, "No partner")}</span>,
    },
    {
      accessorKey: "net_basis_amount_minor",
      header: t("console.colCommissionable", undefined, "Amount commission is based on"),
      cell: (i) => <strong>{formatMoney(Number(i.getValue()), currency)}</strong>,
    },
    {
      accessorKey: "risk_score",
      header: t("console.colRisk", undefined, "Fraud risk"),
      cell: (i) => {
        const score = Number(i.getValue());
        const cls = score >= 70 ? "of-badge-err" : score >= 40 ? "of-badge-warn" : "of-badge-ok";
        const reasons = riskReasons(i.row.original, t);
        return (
          <span className={`of-badge ${cls}`} style={{ width: "fit-content" }} title={reasons.join(", ") || undefined}>
            {score >= 70
              ? t("console.riskHigh", undefined, "High")
              : score >= 40
                ? t("console.riskMedium", undefined, "Medium")
                : t("console.riskLow", undefined, "Low")}
          </span>
        );
      },
    },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) => <Status status={String(i.getValue())} />,
    },
    {
      id: "actions",
      header: t("common.actions"),
      cell: (i) => {
        const cv = i.row.original;
        if (!rbac.canWriteConversions) return <span className="of-muted" style={{ fontSize: 12 }}>—</span>;
        return (
          <div className="of-row" style={{ gap: 6, flexWrap: "nowrap" }} onClick={(e) => e.stopPropagation()}>
            {cv.status === "flagged_hold" && (
              <button type="button" className="of-btn of-btn-primary of-btn-sm" data-testid={`review-order-${cv.id}`} onClick={() => setOpenOrderId(cv.id)}>
                <ShieldAlert size={12} aria-hidden="true" /> {t("partnerFlows.orders.review", undefined, "Review")}
              </button>
            )}
            <KebabMenu
              label={t("partnerFlows.orders.moreFor", { order: cv.external_order_id }, "More actions for order {{order}}")}
              items={[
                isRefundable(cv) && {
                  id: "partial",
                  label: t("partnerFlows.orders.partialRefund", undefined, "Partial refund…"),
                  disabled: actions.isLocked(`refund-cv-${cv.id}`),
                  onSelect: () => {
                    const remaining = Math.max(0, cv.net_basis_amount_minor - (cv.refunded_amount_minor ?? 0));
                    setPartialRefundTarget(cv);
                    setPartialRefundMinor(Math.max(1, Math.floor(remaining / 2)));
                  },
                },
                isRefundable(cv) && {
                  id: "full",
                  label: t("partnerFlows.orders.fullRefund", undefined, "Refund in full…"),
                  danger: true,
                  disabled: actions.isLocked(`refund-cv-${cv.id}`),
                  onSelect: () => setConfirm(fullRefundRequest(cv, actions, t, currency)),
                },
                canReinstate(cv) && {
                  id: "reinstate",
                  label: t("partnerFlows.orders.reinstate", undefined, "Give commission back (dispute won)"),
                  disabled: actions.isLocked(`reinstate-cv-${cv.id}`),
                  onSelect: () => void actions.reinstate(cv),
                },
              ]}
            />
          </div>
        );
      },
    },
  ];

  const commissionCsvColumns: CsvExportColumn<CommissionItem>[] = [
    { header: "Commission ID", accessor: (r) => r.id },
    { header: "Partner", accessor: (r) => partnerLabel(r.affiliate_id, r) },
    { header: "Type", accessor: (r) => (r.commission_tier === 2 ? "From a recruited partner's sale" : "Own sale") },
    { header: "Order", accessor: (c) => c.external_order_id ?? "" },
    { header: "Amount", accessor: (r) => formatMoney(r.amount_minor, r.currency || currency) },
    { header: "Status", accessor: (r) => r.status },
    { header: "Available On", accessor: (r) => new Date(r.matures_at).toISOString().slice(0, 10) },
  ];

  const commissionColumns: ColumnDef<CommissionItem, unknown>[] = [
    {
      accessorKey: "created_at",
      header: t("console.colEarnedOn", undefined, "Earned on"),
      cell: (i) => <span className="of-muted">{formatDate(Number(i.getValue()))}</span>,
    },
    {
      id: "partner",
      header: t("console.colPartner", undefined, "Partner"),
      accessorFn: (row) => partnerLabel(row.affiliate_id, row),
      cell: (i) => <span>{String(i.getValue())}</span>,
    },
    {
      accessorKey: "commission_tier",
      header: t("console.colCommissionType", undefined, "Type"),
      cell: (i) => (
        <span className="of-badge">
          {Number(i.getValue()) === 2
            ? t("partnerFlows.commissionFromRecruit", undefined, "From a recruited partner's sale")
            : (i.row.original as { conversion_id?: string | null }).conversion_id === null
              ? t("console.commissionBonus", undefined, "Bonus")
              : t("console.commissionDirect", undefined, "Direct sale")}
        </span>
      ),
    },
    {
      accessorKey: "amount_minor",
      header: t("console.colAmount", undefined, "Amount"),
      cell: (i) => <strong>{formatMoney(Number(i.getValue()), i.row.original.currency || currency)}</strong>,
    },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) => <Status status={String(i.getValue())} />,
    },
    {
      accessorKey: "matures_at",
      header: t("console.colPayableFrom", undefined, "Can be paid from"),
      cell: (i) => <span className="of-muted">{formatDate(Number(i.getValue()))}</span>,
    },
    {
      id: "order",
      header: t("console.colOrder", undefined, "Order"),
      cell: (i) => {
        const convId = i.row.original.conversion_id;
        return convId ? (
          <button type="button" className="ofp-linkish of-mono" onClick={() => setOpenOrderId(convId)}>
            {i.row.original.external_order_id ?? t("partnerFlows.orders.viewOrder", undefined, "View order")}
          </button>
        ) : (
          <span className="of-muted">—</span>
        );
      },
    },
  ];

  const customerCsvColumns: CsvExportColumn<CustomerItem>[] = [
    { header: "Customer External ID", accessor: (r) => r.external_id },
    {
      header: "Credited Partner",
      accessor: (r) => {
        const pid = r.affiliate_id ?? r.attributed_affiliate_id ?? "";
        return pid ? partnerLabel(pid, r) : "None";
      },
    },
    { header: "How Referred", accessor: (r) => r.attribution_method },
    { header: "Status", accessor: (r) => r.subscription_status },
    { header: "Paid Invoices", accessor: (r) => r.paid_invoice_count },
    { header: "Total Revenue", accessor: (r) => formatMoney(r.total_net_revenue_minor, currency) },
  ];

  const askReassign = (cu: CustomerItem, targetAffId: string, currentAffId: string) => {
    const fromLabel = currentAffId ? partnerLabel(currentAffId) : t("console.unassigned", undefined, "No partner");
    const toLabel = partnerLabel(targetAffId);
    setConfirm({
      title: t("partnerFlows.reassignTitle", { customer: cu.external_id }, "Credit customer {{customer}} to another partner?"),
      body: t(
        "console.confirmReassignCustomer",
        { customer: cu.external_id, from: fromLabel, to: toLabel },
        "Move customer {{customer}} from {{from}} to {{to}}? Commissions not yet paid move to {{to}}, and future orders are credited to them.",
      ),
      confirmLabel: t("partnerFlows.reassignConfirm", undefined, "Change partner"),
      onConfirm: async () => {
        try {
          await apiFetch(`/v1/customers/${cu.id}/assign`, {
            method: "PATCH",
            body: JSON.stringify({ affiliateId: targetAffId, transferPendingCommissions: true }),
          });
          qc.invalidateQueries({ queryKey: ["customers"] });
          qc.invalidateQueries({ queryKey: ["affiliates"] });
          qc.invalidateQueries({ queryKey: ["ledger"] });
          notify(t("console.customerReassigned", { customer: cu.external_id }, "Moved customer {{customer}}."));
        } catch (err) {
          notify(err instanceof Error ? err.message : t("console.customerReassignFailed", undefined, "Couldn't move the customer"), "error");
        }
      },
    });
  };

  const customerColumns: ColumnDef<CustomerItem, unknown>[] = [
    {
      accessorKey: "external_id",
      header: t("console.colCustomer", undefined, "Customer"),
      cell: (i) => <span className="of-mono">{String(i.getValue())}</span>,
    },
    {
      id: "partner",
      header: t("console.colCreditedPartner", undefined, "Credited partner"),
      accessorFn: (row) => {
        const pid = row.affiliate_id ?? row.attributed_affiliate_id ?? "";
        return pid ? partnerLabel(pid, row) : "";
      },
      cell: (i) => {
        const cu = i.row.original;
        const currentAffId = cu.affiliate_id ?? cu.attributed_affiliate_id ?? "";
        if (!rbac.canWriteConversions) {
          return <span>{currentAffId ? partnerLabel(currentAffId, i.row.original) : t("console.unassigned", undefined, "No partner")}</span>;
        }
        return (
          <select
            className="of-select"
            style={{ padding: "2px 6px", fontSize: 11.5, maxWidth: 175 }}
            aria-label={t("console.creditedPartnerFor", { customer: cu.external_id }, "Partner credited for {{customer}}")}
            value={currentAffId}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => {
              const targetAffId = e.target.value;
              if (!targetAffId || targetAffId === currentAffId) return;
              askReassign(cu, targetAffId, currentAffId);
            }}
          >
            <option value="">{t("console.unassigned", undefined, "No partner")}</option>
            {partners
              .filter((a) => a.status === "active" || a.id === currentAffId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.display_name} (@{a.referral_handle})
                </option>
              ))}
          </select>
        );
      },
    },
    {
      accessorKey: "attribution_method",
      header: t("console.colHowCredited", undefined, "How they were credited"),
      cell: (i) => <span className="of-badge">{humanizeStatusLabel(String(i.getValue()))}</span>,
    },
    {
      accessorKey: "subscription_status",
      header: t("common.status"),
      cell: (i) => <Status status={String(i.getValue())} />,
    },
    {
      accessorKey: "paid_invoice_count",
      header: t("console.colPaidInvoices", undefined, "Payments"),
      cell: (i) => <span>{Number(i.getValue() ?? 0)}</span>,
    },
    {
      accessorKey: "total_net_revenue_minor",
      header: t("console.colLifetimeRevenue", undefined, "Total spent"),
      cell: (i) => <span>{formatMoney(Number(i.getValue() ?? 0), currency)}</span>,
    },
    {
      id: "privacy",
      header: "",
      cell: (i) => {
        const cu = i.row.original;
        if (cu.gdpr_redacted_at) {
          return <span className="of-badge of-badge-warn">{t("console.personalDataErased", undefined, "Personal data erased")}</span>;
        }
        if (!rbac.canWriteConversions) return null;
        return (
          <KebabMenu
            label={t("partnerFlows.moreForCustomer", { customer: cu.external_id }, "More actions for customer {{customer}}")}
            items={[
              {
                id: "erase",
                label: t("partnerFlows.menuErase", undefined, "Erase personal data…"),
                danger: true,
                onSelect: () =>
                  setConfirm({
                    title: t("partnerFlows.eraseCustomerTitle", { customer: cu.external_id }, "Erase personal data for customer {{customer}}?"),
                    body: t("partnerFlows.eraseCustomerBody", undefined, "Order totals are kept. This can't be undone."),
                    confirmLabel: t("partnerFlows.eraseConfirm", undefined, "Erase personal data"),
                    danger: true,
                    onConfirm: async () => {
                      try {
                        await apiFetch(`/v1/customers/${cu.id}/gdpr-erase`, { method: "DELETE" });
                        qc.invalidateQueries({ queryKey: ["customers"] });
                        notify(t("console.customerErased", { customer: cu.external_id }, "Erased personal data for {{customer}}."));
                      } catch (err) {
                        notify(err instanceof Error ? err.message : t("console.eraseFailed", undefined, "Couldn't erase personal data"), "error");
                      }
                    },
                  }),
              },
            ]}
          />
        );
      },
    },
  ];

  const runBulkFlaggedDecision = (rows: ConversionItem[], decision: "approve" | "reject", clearSelection: () => void) => {
    if (!rbac.canWriteConversions) return;
    const flagged = rows.filter((r) => r.status === "flagged_hold");
    if (flagged.length === 0) {
      notify(t("partnerFlows.orders.bulkSelectReview", undefined, "Select one or more orders that need review."));
      return;
    }
    void runLocked("bulk-orders", async () => {
      const result = await runForEachRow(flagged, (cv) =>
        apiFetch(`/v1/conversions/${cv.id}/review`, {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey(`bulk_${decision}`) },
          body: JSON.stringify({ decision }),
        }),
      );
      clearSelection();
      for (const key of ["conversions", "commissions", "fraud-flags", "customers", "affiliates", "ledger"]) qc.invalidateQueries({ queryKey: [key] });
      notifyBulkResult(notify, t, result, (cv) => cv.external_order_id);
    });
  };

  const partialRefundRemainingMinor = partialRefundTarget
    ? Math.max(0, partialRefundTarget.net_basis_amount_minor - (partialRefundTarget.refunded_amount_minor ?? 0))
    : 0;

  if (!program) {
    return <CreateProgramFirst canCreate={rbac.canWritePrograms} />;
  }

  const activePartners = partners.filter((a) => a.status === "active");
  const programFlags = (fraudFlagsQuery.data?.data ?? []).filter((f) => f.program_id === program.id);
  const reviewCount = toReviewQuery.data?.hasMore ? `${reviewQueue.length}+` : String(reviewQueue.length);
  const orderFilterOptions = [
    { id: "all" as const, label: t("partnerFlows.filterAll", undefined, "All") },
    { id: "review" as const, label: t("partnerFlows.orders.filterReview", undefined, "Needs review"), count: reviewQueue.length },
    { id: "approved" as const, label: t("partnerFlows.orders.filterApproved", undefined, "Approved") },
    { id: "rejected" as const, label: t("partnerFlows.orders.filterRejected", undefined, "Rejected") },
    { id: "refunded" as const, label: t("partnerFlows.orders.filterRefunded", undefined, "Refunded") },
  ];
  const ordersNarrowed = orderStatusFilter !== "all" || orderQ !== "";
  const viewTabs: Array<{ id: (typeof ORDERS_VIEWS)[number]; label: string }> = [
    { id: "orders", label: t("console.ordersTitle", undefined, "Orders") },
    {
      id: "commissions",
      label: t("partnerFlows.orders.commissionsTitle", undefined, "Commissions"),
    },
    {
      id: "customers",
      label: t("partnerFlows.orders.customersTitle", undefined, "Referred customers"),
    },
  ];

  return (
    <div className="of-stack">
      <div className="of-tabs" role="tablist" aria-label={t("partnerFlows.orders.sections", undefined, "Order sections")}>
        {viewTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            data-orders-view={tab.id}
            className={`of-tab ${view === tab.id ? "active" : ""}`}
            onClick={() => setView(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {view === "orders" && rbac.canWriteConversions && isTestMode && (
        <div className="of-card of-stack" data-testid="test-order-card">
          <h3 className="of-card-title">{t("console.testOrderTitle", undefined, "Record a test order")}</h3>
          <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
            {t("partnerFlows.orders.testHint", undefined, "Pretend a customer bought through a partner to check the commission. Test data never touches real money.")}
          </p>
          <TestOrderForm program={program} partners={activePartners} notify={notify} onOpenOrder={setOpenOrderId} />
        </div>
      )}

      {view === "orders" && (
        <div className="of-card of-stack">
          <div className="of-card-header" style={{ flexWrap: "wrap", gap: 8 }}>
            <h3 className="of-card-title">{t("partnerFlows.orders.ordersTitle", undefined, "Orders")}</h3>
            {rbac.canWriteConversions && reviewQueue.length > 0 && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                data-testid="start-review"
                onClick={() => {
                  if (orderStatusFilter !== "review" && orderStatusFilter !== "all") setOrderStatusFilter("review");
                  setOpenOrderId(reviewQueue[0]!);
                }}
              >
                <ShieldAlert size={12} aria-hidden="true" />{" "}
                {t("partnerFlows.orders.startReview", { count: reviewCount }, "Review {{count}} {{count|order|orders}}")}
              </button>
            )}
          </div>
          <FilterChips
            options={orderFilterOptions}
            value={orderStatusFilter}
            onChange={setOrderStatusFilter}
            ariaLabel={t("partnerFlows.filterByStatus", undefined, "Filter by status")}
            testId="orders-status-pills"
            dataAttr="data-order-filter"
          />
          <DataTable
            data={allOrders}
            columns={columns}
            getRowId={(row) => row.id}
            selectable={rbac.canWriteConversions}
            onRowClick={(row) => setOpenOrderId(row.id)}
            exportCsvFilename={`orders-${program.slug}.csv`}
            exportCsvColumns={orderCsvColumns}
            exportCsvAllRows={() => fetchAllPages<ConversionItem>(`${ordersPath}&limit=500`)}
            searchValue={orderSearch}
            onSearchChange={setOrderSearch}
            labels={labels}
            {...tableQueryState(convsQuery, t)}
            emptyMessage={
              ordersNarrowed
                ? t("console.noOrdersMatch", undefined, "No orders match these filters.")
                : isTestMode
                  ? t("console.noOrdersTest", undefined, "No test orders yet. Record one above to see how commissions work.")
                  : t("console.noOrdersLive", undefined, "No orders yet. Orders appear here once billing is connected and a referred customer pays.")
            }
            emptyAction={
              !ordersNarrowed && !isTestMode && onSwitchEnv && rbac.canWriteConversions ? (
                <button type="button" className="of-btn of-btn-primary of-btn-sm" onClick={() => onSwitchEnv("test")}>
                  {t("console.switchToTestMode", undefined, "Switch to test mode")}
                </button>
              ) : orderStatusFilter !== "all" ? (
                <button type="button" className="of-btn of-btn-sm" onClick={() => setOrderStatusFilter("all")}>
                  {t("partnerFlows.orders.showAll", undefined, "Show all orders")}
                </button>
              ) : undefined
            }
            searchPlaceholder={t("console.searchOrders", undefined, "Search orders…")}
            bulkActions={
              rbac.canWriteConversions
                ? (selectedRows: ConversionItem[], clearSelection: () => void) => (
                    <>
                      <button
                        type="button"
                        className="of-btn of-btn-primary of-btn-sm"
                        disabled={isLocked("bulk-orders")}
                        onClick={() => runBulkFlaggedDecision(selectedRows, "approve", clearSelection)}
                      >
                        <CheckCircle2 size={12} aria-hidden="true" /> {t("partnerFlows.bulkApprove", undefined, "Approve")}
                      </button>
                      <button
                        type="button"
                        className="of-btn of-btn-danger of-btn-sm"
                        disabled={isLocked("bulk-orders")}
                        onClick={() => runBulkFlaggedDecision(selectedRows, "reject", clearSelection)}
                      >
                        <XCircle size={12} aria-hidden="true" /> {t("partnerFlows.bulkReject", undefined, "Reject")}
                      </button>
                    </>
                  )
                : undefined
            }
          />
          <LoadMoreRow
            shown={allOrders.length}
            hasMore={Boolean(convsQuery.hasNextPage)}
            loading={convsQuery.isFetchingNextPage}
            onLoadMore={() => void convsQuery.fetchNextPage()}
            testId="orders-load-more"
          />
        </div>
      )}

      {view === "orders" && programFlags.length > 0 && (
        <AdvancedOptions label={t("console.fraudSignalsTitle", { count: programFlags.length }, "Fraud warnings ({{count}})")}>
          {programFlags.slice(0, 20).map((ff) => (
            <div
              key={ff.id}
              className="of-row"
              style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 6, fontSize: 12.5, padding: "4px 0", borderBottom: "1px solid var(--border)" }}
            >
              <span>
                <strong>{reviewReasonLabel(ff.rule_code, t)}</strong> {t("console.riskPoints", { points: ff.risk_points }, "(+{{points}} risk)")} •{" "}
                {partnerLabel(ff.affiliate_id)} • <span className="of-muted">{formatDate(ff.created_at)}</span>
                {ff.conversion_id && (
                  <>
                    {" "}
                    •{" "}
                    <button type="button" className="ofp-linkish" onClick={() => setOpenOrderId(ff.conversion_id!)}>
                      {t("partnerFlows.orders.viewOrder", undefined, "View order")}
                    </button>
                  </>
                )}
              </span>
              <Status status={ff.resolution} />
            </div>
          ))}
        </AdvancedOptions>
      )}

      {view === "commissions" && (
        <div className="of-card of-stack">
          <div className="of-card-header" style={{ flexWrap: "wrap", gap: 8 }}>
            <h3 className="of-card-title">{t("partnerFlows.orders.commissionsTitle", undefined, "Commissions")}</h3>
            {!rbac.canReadLedger && <span className="of-badge">{t("console.needsFinanceRole", undefined, "Needs the Finance, Admin or Owner role")}</span>}
          </div>
          {!rbac.canReadLedger ? (
            <p className="of-muted" style={{ margin: 0 }}>
              {t("console.commissionsNoAccess", undefined, "Your role can't see commission amounts. Ask an owner or admin if you need access.")}
            </p>
          ) : (
            <>
              <FilterChips
                options={[
                  { id: "all" as const, label: t("partnerFlows.filterAll", undefined, "All") },
                  { id: "pending" as const, label: t("partnerFlows.commOnHold", undefined, "On hold") },
                  { id: "payable" as const, label: t("partnerFlows.commReady", undefined, "Ready to pay") },
                  { id: "processing" as const, label: t("partnerFlows.commProcessing", undefined, "Being paid") },
                  { id: "paid" as const, label: t("partnerFlows.commPaid", undefined, "Paid") },
                  { id: "refunded" as const, label: t("partnerFlows.commTakenBack", undefined, "Taken back") },
                ]}
                value={commissionStatusFilter}
                onChange={setCommissionStatusFilter}
                ariaLabel={t("partnerFlows.filterByStatus", undefined, "Filter by status")}
                testId="commissions-status-pills"
                dataAttr="data-commission-filter"
              />
              <DataTable
                data={allCommissions}
                columns={commissionColumns}
                getRowId={(row) => row.id}
                exportCsvFilename={`commissions-${program.slug}.csv`}
                exportCsvColumns={commissionCsvColumns}
                exportCsvAllRows={() => fetchAllPages<CommissionItem>(`${commissionsPath}&limit=500`)}
                searchValue={commissionSearch}
                onSearchChange={setCommissionSearch}
                labels={labels}
                {...tableQueryState(commissionsQuery, t)}
                searchPlaceholder={t("console.searchCommissions", undefined, "Search commissions…")}
                emptyMessage={
                  commissionStatusFilter !== "all" || commissionQ !== ""
                    ? t("console.noCommissionsMatch", undefined, "No commissions match this filter.")
                    : t("console.noCommissionsYet", undefined, "No commissions yet. They appear when a referred customer pays.")
                }
              />
              <LoadMoreRow
                shown={allCommissions.length}
                hasMore={Boolean(commissionsQuery.hasNextPage)}
                loading={commissionsQuery.isFetchingNextPage}
                onLoadMore={() => void commissionsQuery.fetchNextPage()}
                testId="commissions-load-more"
              />
            </>
          )}
        </div>
      )}

      {view === "customers" && (
        <div className="of-card of-stack">
          <div className="of-card-header" style={{ flexWrap: "wrap", gap: 8 }}>
            <h3 className="of-card-title">
              <Users size={16} aria-hidden="true" /> {t("partnerFlows.orders.customersTitle", undefined, "Referred customers")}
            </h3>
            {rbac.canWriteConversions && !linkFormOpen && (
              <button type="button" className="of-btn of-btn-sm" aria-expanded={linkFormOpen} onClick={() => setLinkFormOpen(true)}>
                <Plus size={12} aria-hidden="true" /> {t("console.linkCustomer", undefined, "Credit customer to partner")}
              </button>
            )}
          </div>
          {rbac.canWriteConversions && linkFormOpen && (
            <form
              className="ofp-form-row"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newCustExtId.trim() || !newCustAffId) return;
                void runLocked("link-customer", async () => {
                  const extId = newCustExtId.trim();
                  try {
                    await apiFetch("/v1/customers", {
                      method: "POST",
                      body: JSON.stringify({ programId: program.id, externalId: extId, affiliateId: newCustAffId }),
                    });
                    setNewCustExtId("");
                    setLinkFormOpen(false);
                    qc.invalidateQueries({ queryKey: ["customers"] });
                    notify(t("console.customerLinked", { customer: extId }, "Credited customer {{customer}} to the partner."));
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t("console.customerLinkFailed", undefined, "Couldn't credit the customer"), "error");
                  }
                });
              }}
            >
              <div className="of-field">
                <label className="of-label" htmlFor={fid("cust-id")}>
                  {t("console.customerIdPlaceholder", undefined, "Customer ID from Stripe or your app")}
                </label>
                <input
                  id={fid("cust-id")}
                  className="of-input of-mono"
                  autoFocus
                  placeholder="cus_…"
                  value={newCustExtId}
                  onChange={(e) => setNewCustExtId(e.target.value)}
                  required
                />
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor={fid("cust-partner")}>
                  {t("partnerFlows.partnerLabel", undefined, "Partner")}
                </label>
                <select id={fid("cust-partner")} className="of-select" value={newCustAffId} onChange={(e) => setNewCustAffId(e.target.value)} required>
                  <option value="">{t("partnerFlows.choosePartner", undefined, "Choose a partner…")}</option>
                  {activePartners.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.display_name} (@{a.referral_handle})
                    </option>
                  ))}
                </select>
              </div>
              <div className="ofp-actions">
                <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("link-customer")}>
                  {t("partnerFlows.orders.creditCustomer", undefined, "Credit customer")}
                </button>
                <button type="button" className="of-btn of-btn-sm" onClick={() => setLinkFormOpen(false)}>
                  {t("common.cancel")}
                </button>
              </div>
            </form>
          )}
          <DataTable
            data={allCustomers}
            columns={customerColumns}
            getRowId={(row) => row.id}
            exportCsvFilename={`customers-${program.slug}.csv`}
            exportCsvColumns={customerCsvColumns}
            exportCsvAllRows={() => fetchAllPages<CustomerItem>(`${customersPath}&limit=500`)}
            searchValue={customerSearch}
            onSearchChange={setCustomerSearch}
            labels={labels}
            {...tableQueryState(customersQuery, t)}
            searchPlaceholder={t("console.searchCustomers", undefined, "Search customers…")}
            emptyMessage={t(
              "console.noCustomersYet",
              undefined,
              "No referred customers yet. A customer appears here after they arrive through a partner link or code.",
            )}
          />
          <LoadMoreRow
            shown={allCustomers.length}
            hasMore={Boolean(customersQuery.hasNextPage)}
            loading={customersQuery.isFetchingNextPage}
            onLoadMore={() => void customersQuery.fetchNextPage()}
            testId="customers-load-more"
          />
        </div>
      )}

      <OrderDetailDrawer
        order={openOrder}
        orders={openOrder && !allOrders.some((o) => o.id === openOrder.id) ? [...reviewOrders, ...(reviewQueue.includes(openOrder.id) ? [] : [openOrder])] : allOrders}
        reviewQueue={reviewQueue}
        commissions={openOrderCommissionsQuery.data?.data ?? []}
        canSeeCommissions={rbac.canReadLedger}
        partnerLabel={partnerLabel}
        currency={currency}
        canWrite={rbac.canWriteConversions}
        canBan={rbac.canWriteAffiliates}
        actions={actions}
        notify={notify}
        onOpen={setOpenOrderId}
        onClose={closeOrder}
        onOpenPartner={(affiliateId) => goTo({ section: "partners", partnerId: affiliateId })}
      />
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} testId="orders-confirm-dialog" />
      <ModalDialog
        open={Boolean(partialRefundTarget)}
        onClose={() => setPartialRefundTarget(null)}
        dataTestId="partial-refund-modal"
        title={t("partnerFlows.orders.partialRefundTitle", { order: partialRefundTarget?.external_order_id ?? "" }, "Partial refund for {{order}}")}
        subtitle={t("partnerFlows.orders.partialRefundMax", { amount: formatMoney(partialRefundRemainingMinor, currency) }, "You can refund up to {{amount}}.")}
        footer={
          <>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setPartialRefundTarget(null)}>
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-danger of-btn-sm"
              disabled={
                !partialRefundTarget ||
                partialRefundMinor <= 0 ||
                partialRefundMinor > partialRefundRemainingMinor ||
                partialRefundReason.trim().length < 3 ||
                actions.isLocked(`refund-cv-${partialRefundTarget.id}`)
              }
              onClick={() => {
                if (!partialRefundTarget) return;
                void actions.refund(partialRefundTarget, partialRefundMinor, partialRefundReason).then((ok) => {
                  if (!ok) return;
                  setPartialRefundTarget(null);
                  setPartialRefundReason("");
                });
              }}
            >
              {t("console.confirmRefundBtn", { amount: formatMoney(partialRefundMinor, currency) }, "Refund {{amount}}")}
            </button>
          </>
        }
      >
        <div className="of-field">
          <label className="of-label" htmlFor={fid("refund-amount")}>
            {t("console.refundAmountLabel", { currency }, "Refund amount ({{currency}})")}
          </label>
          <CurrencyAmountInput
            id={fid("refund-amount")}
            valueMinor={partialRefundMinor}
            currency={currency}
            minMinor={1}
            maxMinor={partialRefundRemainingMinor}
            onChangeMinor={setPartialRefundMinor}
          />
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={fid("refund-reason")}>
            {t("refundReason.label", undefined, "Reason (shown to the partner)")}
          </label>
          <input
            id={fid("refund-reason")}
            className="of-input"
            required
            minLength={3}
            maxLength={500}
            value={partialRefundReason}
            onChange={(e) => setPartialRefundReason(e.target.value)}
            placeholder={t("refundReason.placeholder", undefined, "e.g. Customer refunded within 14 days")}
          />
        </div>
      </ModalDialog>
    </div>
  );
}
