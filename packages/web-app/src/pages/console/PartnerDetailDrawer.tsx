import React, { useEffect, useId, useState } from "react";
import { reviewReasonLabel } from "./reviewReasons";
import { PartnerReviewFacts } from "./PartnerReviewFacts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Copy, GitBranch, Link2, ShieldAlert, ShieldCheck, Sparkles, Tag, Trash2, Users, Wallet } from "lucide-react";
import {
  PartnerMessagesPanel,
  PartnerPostbackStatus,
  PartnerRetainersPanel,
  ApplicationScreeningCard,
  CurrencyAmountInput,
  humanizeStatusLabel,
  monthsToCapDays,
  PercentBpsInput,
  SlideOverDrawer,
  useActionLock,
  useWorkspaceRbac,
  commissionFactText,
  PartnerPayoutsTable,
  type PartnerPayoutRow,
} from "@openfiliate/ui";
import { apiFetch, getApiContext } from "../../lib/auth-client";
import { formatMoney, getBootConfig } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import { ConsolePathLink, type ProgramItem } from "./OverviewAndPrograms";
import type { PartnerDrawerTab } from "../../route-constants";
import { buildReferralLink, ConsoleLink, partnerDrawerTabOf, QueryStatusLine, Status, tableQueryState, useConsoleRoute } from "./ConsoleShared";
import {
  AdvancedOptions,
  BonusForm,
  ConfirmDialog,
  copyText,
  KebabMenu,
  PromoCodeForm,
  PromoCodeTable,
  type ConfirmRequest,
  type MenuAction,
  type PromoCodeItem,
} from "./PartnerFlows";

export interface PartnerDrawerAffiliateItem {
  id: string;
  program_id: string;
  display_name: string;
  email: string;
  referral_handle: string;
  default_link_slug?: string | null;
  status: string;
  rejection_reason?: string | null;
  group_id: string | null;
  parent_affiliate_id: string | null;
  payout_method_type?: string | null;
  application_answers_json?: string | null;
  risk_flags_json?: string | null;
  last_seen_at?: number | null;
  terms_accepted_at?: number | null;
  /** "none": nobody opened their link yet; "clicks": visits but no sale; "sales". */
  activity?: "none" | "clicks" | "sales";
  pending_minor?: number;
  payable_minor?: number;
  locked_minor?: number;
  lifetime_paid_minor?: number;
  created_at: number;
}

export interface PartnerDrawerCouponItem {
  id: string;
  code: string;
  status: string;
  affiliate_id: string;
  redeemed_count: number;
  buyer_discount_label: string | null;
  stripe_promotion_code_id?: string | null;
}

type DrawerSubTab = PartnerDrawerTab;

interface CommissionRuleRow {
  id: string;
  scope_type: string;
  scope_target_id: string | null;
  calc_type?: string;
  initial_rate_bps: number;
  renewal_rate_bps?: number | null;
  flat_amount_minor?: number;
  recurrence_mode: string;
}

/** Plain-language payout method names. */
function usePayoutMethodLabel() {
  const { t } = useI18n();
  return (rail?: string | null): string => {
    switch ((rail ?? "").toLowerCase()) {
      case "stripe_connect":
        return t("partnerFlows.drawer.payStripe", undefined, "Stripe");
      case "wise":
        return t("partnerFlows.drawer.payWise", undefined, "Wise bank transfer");
      case "paypal":
        return "PayPal";
      case "crypto_usdc":
        return t("partnerFlows.drawer.payUsdc", undefined, "USDC (crypto)");
      case "ach":
        return t("partnerFlows.drawer.payAch", undefined, "US bank transfer (ACH)");
      case "wire":
        return t("partnerFlows.drawer.payWire", undefined, "International bank transfer");
      case "stripe_customer_credit":
        return t("partnerFlows.drawer.payStoreCredit", undefined, "Store credit on their account");
      case "manual":
        return t("partnerFlows.drawer.payManual", undefined, "You pay them yourself");
      default:
        return t("partnerFlows.drawer.payNotSet", undefined, "Not set up yet");
    }
  };
}

export function PartnerDetailDrawer({
  open,
  partner,
  program,
  groups,
  userRole = "owner",
  onClose,
  onOpenPortalSso,
  notify,
}: {
  open: boolean;
  partner: PartnerDrawerAffiliateItem | null;
  program: ProgramItem | null;
  groups: Array<{ id: string; name: string }>;
  userRole?: string;
  onClose: () => void;
  onOpenPortalSso: (partner: PartnerDrawerAffiliateItem) => void;
  notify: (msg: string, kind?: "info" | "error") => void;
}) {
  const qc = useQueryClient();
  const { t, formatDate } = useI18n();
  const boot = getBootConfig();
  const rbac = useWorkspaceRbac(userRole);
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const payoutMethodLabel = usePayoutMethodLabel();

  // The open tab lives in the path (`/app/partners/$partnerId/$tab`) so Back/Forward and shared links work.
  const subTab: DrawerSubTab = partnerDrawerTabOf(useConsoleRoute());
  const [overrideCalcType, setOverrideCalcType] = useState<"percentage" | "flat" | "hybrid">("percentage");
  const [overrideRateBps, setOverrideRateBps] = useState(3000);
  const [overrideRenewalBps, setOverrideRenewalBps] = useState(3000);
  const [overrideFlatMinor, setOverrideFlatMinor] = useState(5000);
  const [overrideRecurrence, setOverrideRecurrence] = useState<"recurring_lifetime" | "recurring_capped" | "one_time">(
    "recurring_lifetime",
  );
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const partnerId = partner?.id ?? null;
  useEffect(() => setConfirm(null), [partnerId]);

  const ctx = getApiContext();
  const envScope = `${ctx.orgId || ""}:${ctx.envMode || "live"}`;
  const currency = program?.currency ?? "USD";

  const couponsQuery = useQuery({
    queryKey: ["coupons", envScope, program?.id, partner?.id],
    enabled: open && Boolean(program?.id && partner?.id) && rbac.canReadAffiliates,
    queryFn: () => apiFetch<{ data: PromoCodeItem[] }>(`/v1/coupons?programId=${program!.id}&affiliateId=${partner!.id}&limit=500`),
  });

  const rulesQuery = useQuery({
    queryKey: ["comm-rules", envScope, program?.id],
    enabled: open && Boolean(program?.id) && rbac.canReadPrograms,
    queryFn: () => apiFetch<{ data: CommissionRuleRow[] }>(`/v1/programs/${program!.id}/commission-rules`),
  });

  const linksQuery = useQuery({
    queryKey: ["links", envScope, program?.id, partner?.id],
    enabled: open && Boolean(program?.id && partner?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; affiliate_id: string; short_slug: string; destination_url: string; link_mode: string; clicks_count?: number }>;
      }>(`/v1/links?programId=${encodeURIComponent(program!.id)}&affiliateId=${partner!.id}&limit=500`),
  });

  const customersQuery = useQuery({
    queryKey: ["customers", envScope, program?.id, partner?.id],
    enabled: open && Boolean(program?.id && partner?.id) && rbac.canReadConversions,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          external_id: string;
          affiliate_id?: string | null;
          attributed_affiliate_id?: string | null;
          attribution_method: string;
          subscription_status: string;
          paid_invoice_count: number;
          total_net_revenue_minor: number;
        }>;
      }>(`/v1/customers?programId=${encodeURIComponent(program!.id)}&affiliateId=${partner!.id}&limit=500`),
  });

  const payoutHistoryQuery = useQuery({
    queryKey: ["partner-payouts", envScope, partner?.id],
    enabled: open && Boolean(partner?.id) && rbac.canReadLedger,
    queryFn: () => apiFetch<{ data: PartnerPayoutRow[]; hasMore?: boolean }>(`/v1/affiliates/${encodeURIComponent(partner!.id)}/payouts`),
  });

  const commissionsQuery = useQuery({
    queryKey: ["commissions", envScope, program?.id, partner?.id],
    enabled: open && Boolean(program?.id && partner?.id) && rbac.canReadLedger,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          id: string;
          affiliate_id: string;
          commission_tier: number;
          currency: string;
          amount_minor: number;
          status: string;
          matures_at: number;
          created_at: number;
          conversion_id?: string | null;
          external_order_id?: string | null;
          original_amount_minor?: number | null;
          reversal_code?: string | null;
          reversal_note?: string | null;
        }>;
      }>(`/v1/commissions?programId=${encodeURIComponent(program!.id)}&affiliateId=${partner!.id}&limit=500`),
  });

  const taxProfilesQuery = useQuery({
    queryKey: ["tax-profiles", envScope, program?.id],
    enabled: open && Boolean(program?.id) && rbac.canExecutePayouts,
    queryFn: () =>
      apiFetch<{
        data: Array<{
          affiliate_id: string;
          legal_name: string;
          country_code: string;
          tax_form_type: string;
          tin_last4: string | null;
          status: string;
        }>;
      }>(`/v1/programs/${encodeURIComponent(program!.id)}/tax-profiles`),
  });

  const downlineQuery = useQuery({
    queryKey: ["downline", envScope, partner?.id],
    enabled: open && Boolean(partner?.id) && rbac.canReadAffiliates,
    queryFn: () =>
      apiFetch<{
        downlineCount: number;
        data: Array<{
          id: string;
          display_name: string;
          email: string;
          referral_handle: string;
          approved_conversions: number;
          tier2_earned_minor: number;
        }>;
      }>(`/v1/affiliates/${encodeURIComponent(partner!.id)}/downline`),
  });

  const fraudFlagsQuery = useQuery({
    queryKey: ["fraud-flags", envScope, program?.id],
    enabled: open && Boolean(program?.id) && rbac.canReadConversions,
    queryFn: () =>
      apiFetch<{
        data: Array<{ id: string; program_id: string; affiliate_id: string; rule_code: string; risk_points: number; resolution: string; created_at: number }>;
      }>("/v1/fraud-flags"),
  });

  if (!open || !partner) return null;

  const allCoupons = couponsQuery.data?.data ?? [];
  const partnerCoupons = allCoupons.filter((c) => c.affiliate_id === partner.id && !c.is_safelink);
  const partnerOverrides = (rulesQuery.data?.data ?? []).filter(
    (r) => r.scope_type === "affiliate_override" && r.scope_target_id === partner.id,
  );
  const allPartnerLinks = (linksQuery.data?.data ?? []).filter((l) => l.affiliate_id === partner.id);
  // Short links that no longer open aren't offered, but the clicks they brought still count.
  const partnerLinks = program?.site_links_only === 1 ? [] : allPartnerLinks;
  const partnerCustomers = (customersQuery.data?.data ?? []).filter(
    (cu) => (cu.affiliate_id ?? cu.attributed_affiliate_id) === partner.id,
  );
  const partnerCommissions = (commissionsQuery.data?.data ?? []).filter((cm) => cm.affiliate_id === partner.id);
  const partnerTax = (taxProfilesQuery.data?.data ?? []).find((tp) => tp.affiliate_id === partner.id) ?? null;
  const partnerFlags = (fraudFlagsQuery.data?.data ?? []).filter((ff) => ff.affiliate_id === partner.id);
  const shortOrigin = boot.shortLinkOrigin || (typeof window !== "undefined" ? window.location.origin : "");
  const referralLink = buildReferralLink(program?.primary_landing_url, partner);
  const canWrite = rbac.canWriteAffiliates;
  const totalClicks = allPartnerLinks.reduce((sum, l) => sum + Number(l.clicks_count ?? 0), 0);


  const updatePartnerStatus = async (nextStatus: string, rejectionReason?: string, unban = false) => {
    if (!canWrite) return;
    await runLocked(`partner-status-${partner.id}`, async () => {
      try {
        await apiFetch(`/v1/affiliates/${partner.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            status: nextStatus,
            ...(unban ? { unban: true } : {}),
            ...(rejectionReason ? { rejectionReason } : {}),
          }),
        });
        qc.invalidateQueries({ queryKey: ["affiliates"] });
        qc.invalidateQueries({ queryKey: ["coupons"] });
        if (nextStatus === "banned_fraud") {
          qc.invalidateQueries({ queryKey: ["ledger"] });
          qc.invalidateQueries({ queryKey: ["commissions"] });
          qc.invalidateQueries({ queryKey: ["analytics-overview"] });
        }
        notify(
          t("partnerFlows.drawer.statusNow", { name: partner.display_name, status: humanizeStatusLabel(nextStatus) }, "{{name}} is now {{status}}."),
        );
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.partnerUpdateFailed", undefined, "Couldn't update the partner"), "error");
      }
    });
  };

  const sendWelcome = () =>
    void runLocked(`welcome-${partner.id}`, async () => {
      try {
        await apiFetch("/v1/workflows/partner-lifecycle", {
          method: "POST",
          body: JSON.stringify({ programId: partner.program_id, affiliateId: partner.id }),
        });
        notify(t("console.welcomeSent", { name: partner.display_name }, "Sent welcome emails to {{name}}."));
      } catch (err) {
        notify(err instanceof Error ? err.message : t("console.welcomeFailed", undefined, "Couldn't send the welcome emails"), "error");
      }
    });

  // ⋮ menu: rare and destructive actions, each destructive one confirmed (with a reason where it's recorded).
  const menuItems: MenuAction[] = [
    canWrite &&
      partner.status !== "banned_fraud" &&
      partner.status !== "rejected" && {
        id: "portal",
        label: t("partnerFlows.menuOpenPortal", undefined, "Open their partner portal"),
        testId: "drawer-preview-portal-btn",
        onSelect: () => onOpenPortalSso(partner),
      },
    canWrite &&
      partner.status === "active" && {
        id: "welcome",
        label: t("console.sendWelcome", undefined, "Send welcome emails"),
        disabled: isLocked(`welcome-${partner.id}`),
        onSelect: sendWelcome,
      },
    canWrite &&
      partner.status === "active" && {
        id: "pause",
        label: t("console.pausePartner", undefined, "Pause partner"),
        onSelect: () =>
          setConfirm({
            title: t("partnerFlows.pauseTitle", { name: partner.display_name }, "Pause {{name}}?"),
            body: t(
              "partnerFlows.pauseBody",
              undefined,
              "Their links and promo codes stop earning until you resume them. Earned commissions are kept. We email them that they're paused.",
            ),
            confirmLabel: t("console.pausePartner", undefined, "Pause partner"),
            reason: {
              label: t("partnerFlows.pauseReason", undefined, "Reason (shared with the partner, optional)"),
              placeholder: t("partnerFlows.pauseReasonPlaceholder", undefined, "e.g. Please remove the coupon from deal sites"),
            },
            onConfirm: (reason) => updatePartnerStatus("paused", reason || undefined),
          }),
      },
    rbac.canExecutePayouts &&
      (partner.payable_minor ?? 0) < 0 && {
        id: "writeoff",
        label: t("partnerFlows.drawer.forgiveBalance", undefined, "Forgive negative balance"),
        onSelect: () =>
          setConfirm({
            title: t("partnerFlows.writeOffTitle", { name: partner.display_name }, "Forgive {{name}}'s negative balance?"),
            body: t("partnerFlows.writeOffBody", undefined, "This is money they owe from refunds. This can't be undone."),
            confirmLabel: t("partnerFlows.drawer.forgiveBalance", undefined, "Forgive negative balance"),
            reason: { label: t("partnerFlows.drawer.noteLabel", undefined, "Note for your records") },
            onConfirm: async (reason) => {
              try {
                await apiFetch(`/v1/affiliates/${partner.id}/write-off-clawback`, {
                  method: "POST",
                  body: JSON.stringify({
                    programId: partner.program_id,
                    force: true,
                    reason: reason || "Finance admin forgave negative refund clawback balance",
                  }),
                });
                qc.invalidateQueries({ queryKey: ["affiliates"] });
                qc.invalidateQueries({ queryKey: ["ledger"] });
                qc.invalidateQueries({ queryKey: ["ledger-audit"] });
                notify(t("console.writeOffDone", { name: partner.display_name }, "Forgave the refund balance for {{name}}."));
              } catch (err) {
                notify(err instanceof Error ? err.message : t("console.writeOffFailed", undefined, "Couldn't forgive the balance"), "error");
              }
            },
          }),
      },
    canWrite &&
      partner.status === "pending" && {
        id: "decline",
        label: t("partnerFlows.menuDecline", undefined, "Decline…"),
        danger: true,
        onSelect: () =>
          setConfirm({
            title: t("partnerFlows.declineTitle", { name: partner.display_name }, "Decline {{name}}'s application?"),
            confirmLabel: t("console.decline", undefined, "Decline"),
            danger: true,
            reason: {
              label: t("partnerFlows.declineReason", undefined, "Reason (shared with the applicant)"),
              placeholder: t("partnerFlows.declineReasonPlaceholder", undefined, "e.g. Your audience doesn't match our customers yet"),
              // The applicant sees exactly what is in the field: start from the default text, never send hidden text.
              initial: t("console.defaultDeclineReason", undefined, "Application did not match current partner audience criteria."),
              required: true,
            },
            onConfirm: (reason) => updatePartnerStatus("rejected", (reason ?? "").trim()),
          }),
      },
    canWrite &&
      partner.status === "banned_fraud" && {
        id: "unban",
        label: t("console.liftBan", undefined, "Lift ban…"),
        testId: "drawer-lift-ban",
        onSelect: () =>
          setConfirm({
            title: t("partnerFlows.liftBanTitle", { name: partner.display_name }, "Lift the ban on {{name}}?"),
            body: t("partnerFlows.liftBanBody", undefined, "They can earn commissions again. Codes that were turned off stay off."),
            confirmLabel: t("partnerFlows.liftBanConfirm", undefined, "Lift ban"),
            reason: { label: t("partnerFlows.liftBanReason", undefined, "Why are you lifting the ban? (kept in the audit log)"), required: true },
            // Lifting a fraud ban always sends `unban: true` with the reason.
            onConfirm: (reason) => updatePartnerStatus("active", reason, true),
          }),
      },
    canWrite &&
      partner.status !== "banned_fraud" && {
        id: "ban",
        label: t("partnerFlows.menuBan", undefined, "Ban for fraud…"),
        danger: true,
        testId: "drawer-ban",
        onSelect: () =>
          setConfirm({
            title: t("partnerFlows.banTitle", { name: partner.display_name }, "Ban {{name}} for fraud?"),
            body: t("partnerFlows.banBody", undefined, "Their promo codes and links stop working and all unpaid commissions are cancelled."),
            confirmLabel: t("partnerFlows.banConfirm", undefined, "Ban partner"),
            danger: true,
            reason: { label: t("partnerFlows.banReason", undefined, "Reason (kept in the audit log)"), required: true },
            onConfirm: (reason) => updatePartnerStatus("banned_fraud", reason),
          }),
      },
    canWrite &&
      (partner.status === "banned_fraud" || partner.status === "rejected" || partner.status === "paused") && {
        id: "erase",
        label: t("partnerFlows.menuErase", undefined, "Erase personal data…"),
        danger: true,
        onSelect: () =>
          setConfirm({
            title: t("partnerFlows.eraseTitle", { name: partner.display_name }, "Erase {{name}}'s personal data?"),
            body: t(
              "partnerFlows.eraseBody",
              undefined,
              "Name, email and payout details are removed for good. Payment records are kept. This can't be undone.",
            ),
            confirmLabel: t("partnerFlows.eraseConfirm", undefined, "Erase personal data"),
            danger: true,
            onConfirm: async () => {
              try {
                await apiFetch(`/v1/affiliates/${partner.id}/gdpr-erase`, { method: "DELETE" });
                qc.invalidateQueries({ queryKey: ["affiliates"] });
                qc.invalidateQueries({ queryKey: ["coupons"] });
                notify(t("console.partnerErased", { name: partner.display_name }, "Erased personal data for {{name}}."));
                onClose();
              } catch (err) {
                notify(err instanceof Error ? err.message : t("console.eraseFailed", undefined, "Couldn't erase personal data"), "error");
              }
            },
          }),
      },
  ].filter(Boolean) as MenuAction[];

  const copyReferral = () =>
    referralLink && void copyText(referralLink, t("console.copiedReferralLink", { link: referralLink }, "Copied referral link: {{link}}"), notify, t);

  const primaryAction =
    canWrite && (partner.status === "pending" || partner.status === "paused") ? (
      <button
        type="button"
        className="of-btn of-btn-primary of-btn-sm"
        data-testid="drawer-approve"
        disabled={isLocked(`partner-status-${partner.id}`)}
        onClick={() => void updatePartnerStatus("active")}
      >
        <CheckCircle2 size={13} aria-hidden="true" />{" "}
        {partner.status === "paused" ? t("console.reactivate", undefined, "Reactivate") : t("console.approveApplication", undefined, "Approve application")}
      </button>
    ) : referralLink && partner.status === "active" ? (
      <button type="button" className="of-btn of-btn-sm" data-testid="drawer-copy-referral-link" onClick={copyReferral}>
        <Link2 size={12} aria-hidden="true" /> {t("console.copyReferralLink", undefined, "Copy link")}
      </button>
    ) : null;

  const drawerTabs: Array<[DrawerSubTab, string]> = [
    ["overview", t("partnerFlows.drawer.tabOverview", undefined, "Overview")],
    ["links", t("partnerFlows.drawer.tabLinks", undefined, "Links & codes")],
    ["referrals", t("partnerFlows.drawer.tabEarnings", undefined, "Earnings")],
    ["payouts", t("partnerFlows.drawer.tabPayouts", undefined, "Payouts & tax")],
    ["network", t("partnerFlows.drawer.tabRisk", undefined, "Recruits & safety")],
    ["messages", t("partnerFlows.drawer.tabMessages", undefined, "Messages")],
  ];

  return (
    <SlideOverDrawer
      open={open}
      onClose={onClose}
      width={690}
      dataTestId="partner-360-drawer"
      closeLabel={t("partnerFlows.closeDrawer", undefined, "Close")}
      title={
        <span className="of-row" style={{ gap: 8 }}>
          <span>{partner.display_name}</span>
          <Status status={partner.status} />
        </span>
      }
      subtitle={`${partner.email} • @${partner.referral_handle}`}
      headerActions={
        <span className="of-row" style={{ gap: 6 }}>
          {primaryAction}
          <KebabMenu
            label={t("partnerFlows.drawer.moreActions", { name: partner.display_name }, "More actions for {{name}}")}
            items={menuItems}
            testId="drawer-more-menu"
          />
        </span>
      }
    >
      {confirm && <ConfirmDialog inline request={confirm} onClose={() => setConfirm(null)} testId="drawer-confirm" />}

      <div className="of-subtabs" style={{ flexWrap: "wrap", gap: 6 }} role="tablist" aria-label={t("ux.partner360Title")}>
        {drawerTabs.map(([id, label]) => (
          <ConsoleLink
            key={id}
            to={{ section: "partners", partnerId: partner.id, partnerTab: id }}
            active={subTab === id}
            role="tab"
            aria-selected={subTab === id}
            data-drawer-tab={id}
            className={`of-subtab ${subTab === id ? "active" : ""}`}
          >
            {label}
          </ConsoleLink>
        ))}
      </div>

      {subTab === "messages" && (
        <PartnerMessagesPanel
          t={t}
          apiFetch={(path, init) => apiFetch(path, init)}
          affiliateId={partner.id}
          partnerName={partner.display_name}
          canWrite={canWrite}
          notify={notify}
        />
      )}

      {subTab === "overview" && (
        <div className="of-stack" style={{ gap: 14 }}>
          {partner.status === "pending" && (
            <ApplicationScreeningCard t={t} apiFetch={(path, init) => apiFetch(path, init)} affiliateId={partner.id} canWrite={canWrite} notify={notify} />
          )}
          {partner.status === "banned_fraud" && (
            <p className="of-badge of-badge-err" style={{ margin: 0, whiteSpace: "normal" }} role="note">
              {t(
                "console.bannedNotice",
                undefined,
                "This partner is banned for fraud. Reinstating them asks for a reason that's saved in the audit log.",
              )}
              {partner.rejection_reason ? ` ${t("console.noteLabel", { note: partner.rejection_reason }, "Note: {{note}}")}` : ""}
            </p>
          )}
          {partner.status === "rejected" && partner.rejection_reason && (
            <div className="of-card of-card-white" style={{ padding: 12, fontSize: 12.5 }}>
              {t("partnerFlows.drawer.declinedBecause", { reason: partner.rejection_reason }, "Declined: {{reason}}")}
            </div>
          )}

          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>{t("partnerFlows.drawer.referralLink", undefined, "Referral link")}</strong>
            {referralLink ? (
              <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
                <code className="of-mono" style={{ fontSize: 12.5, wordBreak: "break-all", flex: 1, minWidth: 200 }}>
                  {referralLink}
                </code>
                <button type="button" className="of-btn of-btn-sm" onClick={copyReferral}>
                  <Copy size={11} aria-hidden="true" /> {t("console.copyReferralLink", undefined, "Copy link")}
                </button>
              </div>
            ) : (
              <span className="of-muted" style={{ fontSize: 12.5 }}>
                {t("console.noLandingUrl", undefined, "Add a landing page to the program to get a referral link.")}
              </span>
            )}
          </div>

          <div className="ofp-facts">
            <div className="ofp-fact">
              <span className="ofp-fact-label">{t("portal.availableBalance")}</span>
              <span className="ofp-fact-value" style={{ color: (partner.payable_minor ?? 0) < 0 ? "var(--err)" : undefined }}>
                {formatMoney(partner.payable_minor ?? 0, currency)}
              </span>
            </div>
            <div className="ofp-fact">
              <span className="ofp-fact-label">{t("partnerFlows.drawer.onHold", undefined, "On hold")}</span>
              <span className="ofp-fact-value">{formatMoney(partner.pending_minor ?? 0, currency)}</span>
            </div>
            {(partner.locked_minor ?? 0) > 0 && (
              <div className="ofp-fact">
                <span className="ofp-fact-label">{t("openRuns.locked", undefined, "Being paid out")}</span>
                <span className="ofp-fact-value">{formatMoney(partner.locked_minor ?? 0, currency)}</span>
              </div>
            )}
            <div className="ofp-fact">
              <span className="ofp-fact-label">{t("portal.lifetimePaid")}</span>
              <span className="ofp-fact-value">{formatMoney(partner.lifetime_paid_minor ?? 0, currency)}</span>
            </div>
            <div className="ofp-fact">
              <span className="ofp-fact-label">{t("partnerFlows.drawer.clicksCustomers", undefined, "Clicks / customers")}</span>
              <span className="ofp-fact-value">
                {totalClicks} / {partnerCustomers.length}
              </span>
            </div>
          </div>

          <PartnerReviewFacts partner={partner} />

          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 10 }}>
            <div className="of-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "flex-end" }}>
              {groups.length > 0 && (
                <div className="of-field" style={{ minWidth: 200 }}>
                  <label className="of-label" htmlFor={fid("group")}>
                    {t("partnerFlows.groupLabel", undefined, "Group")}
                  </label>
                  <select
                    id={fid("group")}
                    className="of-select"
                    value={partner.group_id ?? ""}
                    disabled={!canWrite || isLocked(`tier-${partner.id}`)}
                    onChange={(e) => {
                      const nextGroupId = e.target.value || null;
                      void runLocked(`tier-${partner.id}`, async () => {
                        try {
                          await apiFetch(`/v1/affiliates/${partner.id}`, { method: "PATCH", body: JSON.stringify({ groupId: nextGroupId }) });
                          qc.invalidateQueries({ queryKey: ["affiliates"] });
                          notify(t("console.tierUpdated", { name: partner.display_name }, "Updated {{name}}'s tier."));
                        } catch (err) {
                          notify(err instanceof Error ? err.message : t("console.partnerUpdateFailed", undefined, "Couldn't update the partner"), "error");
                        }
                      });
                    }}
                  >
                    <option value="">{t("partnerFlows.defaultGroup", undefined, "Default group")}</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <span className="of-muted" style={{ fontSize: 12, paddingBottom: 10 }}>
                {t("partnerFlows.drawer.joinedOn", { date: formatDate(partner.created_at) }, "Joined {{date}}")}
              </span>
            </div>
            {partnerOverrides.length > 0 && (
              <div className="of-row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center", fontSize: 12.5 }}>
                <span className="of-muted">{t("partnerFlows.drawer.customRateActive", undefined, "Custom rate:")}</span>
                {partnerOverrides.map((r) => (
                  <span key={r.id} className="of-badge of-badge-brand">
                    {r.calc_type === "flat"
                      ? t("partnerFlows.drawer.rateFlatValue", { amount: formatMoney(r.flat_amount_minor ?? 0, currency) }, "{{amount}} per sale")
                      : r.calc_type === "hybrid"
                        ? `${r.initial_rate_bps / 100}% + ${formatMoney(r.flat_amount_minor ?? 0, currency)}`
                        : `${r.initial_rate_bps / 100}%`}
                    {" · "}
                    {r.recurrence_mode === "one_time"
                      ? t("partnerFlows.drawer.firstPaymentOnly", undefined, "first payment only")
                      : r.recurrence_mode === "recurring_capped"
                        ? t("partnerFlows.drawer.twelveMonths", undefined, "every payment for 12 months")
                        : t("partnerFlows.drawer.everyPayment", undefined, "every payment")}
                    {rbac.canWritePrograms && (
                      <button
                        type="button"
                        aria-label={t("partnerFlows.drawer.removeRateTitle", undefined, "Remove this custom rate?")}
                        title={t("partnerFlows.drawer.removeRateTitle", undefined, "Remove this custom rate?")}
                        disabled={isLocked(`del-ov-${r.id}`)}
                        style={{ background: "none", border: "none", cursor: "pointer", paddingInlineStart: 6, color: "inherit" }}
                        onClick={() =>
                          setConfirm({
                            title: t("partnerFlows.drawer.removeRateTitle", undefined, "Remove this custom rate?"),
                            body: t("partnerFlows.drawer.removeRateBody", undefined, "Future sales use the program's normal rate."),
                            confirmLabel: t("partnerFlows.drawer.removeRateConfirm", undefined, "Remove rate"),
                            danger: true,
                            onConfirm: async () => {
                              try {
                                await apiFetch(`/v1/programs/${partner.program_id}/commission-rules/${r.id}`, { method: "DELETE" });
                                qc.invalidateQueries({ queryKey: ["comm-rules"] });
                                notify(t("partnerFlows.drawer.rateRemoved", undefined, "Removed this partner's custom rate."));
                              } catch (err) {
                                notify(err instanceof Error ? err.message : t("partnerFlows.drawer.rateRemoveFailed", undefined, "Couldn't remove the custom rate."), "error");
                              }
                            },
                          })
                        }
                      >
                        <Trash2 size={11} aria-hidden="true" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
            {program && rbac.canWritePrograms && (
              <AdvancedOptions label={t("partnerFlows.drawer.customRateDisclosure", undefined, "Advanced: custom commission rate")} testId="drawer-custom-rate">
                <form
                  className="ofp-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runLocked(`save-override-${partner.id}`, async () => {
                      try {
                        await apiFetch(`/v1/programs/${program.id}/commission-rules`, {
                          method: "POST",
                          body: JSON.stringify({
                            scopeType: "affiliate_override",
                            scopeTargetId: partner.id,
                            calcType: overrideCalcType,
                            initialRateBps: overrideCalcType !== "flat" ? overrideRateBps : 0,
                            renewalRateBps: overrideCalcType !== "flat" ? overrideRenewalBps : 0,
                            flatAmountMinor: overrideCalcType !== "percentage" ? overrideFlatMinor : 0,
                            recurrenceMode: overrideRecurrence,
                            maxRecurringDays: overrideRecurrence === "recurring_capped" ? monthsToCapDays(12) : null,
                          }),
                        });
                        qc.invalidateQueries({ queryKey: ["comm-rules"] });
                        notify(t("partnerFlows.drawer.rateSaved", { name: partner.display_name }, "Saved a custom rate for {{name}}."));
                      } catch (err) {
                        notify(err instanceof Error ? err.message : t("partnerFlows.drawer.rateSaveFailed", undefined, "Couldn't save the custom rate."), "error");
                      }
                    });
                  }}
                >
                  <span className="ofp-hint">
                    {t("partnerFlows.drawer.customRateHint", undefined, "Pays this partner differently from the program's normal rate.")}
                  </span>
                  <div className="ofp-form-row">
                    <div className="of-field">
                      <label className="of-label" htmlFor={fid("calc")}>
                        {t("partnerFlows.drawer.rateType", undefined, "Rate type")}
                      </label>
                      <select
                        id={fid("calc")}
                        className="of-select"
                        value={overrideCalcType}
                        onChange={(e) => setOverrideCalcType(e.target.value as typeof overrideCalcType)}
                      >
                        <option value="percentage">{t("partnerFlows.drawer.ratePercentage", undefined, "Percentage of each sale")}</option>
                        <option value="flat">{t("partnerFlows.drawer.rateFlat", { currency }, "Fixed amount per sale ({{currency}})")}</option>
                        <option value="hybrid">{t("partnerFlows.drawer.rateHybrid", undefined, "Percentage + fixed amount")}</option>
                      </select>
                    </div>
                    {overrideCalcType !== "flat" && (
                      <div className="of-field">
                        <label className="of-label" htmlFor={fid("initial")}>
                          {t("partnerFlows.drawer.rateFirstPayment", undefined, "First payment (%)")}
                        </label>
                        <PercentBpsInput
                          id={fid("initial")}
                          valueBps={overrideRateBps}
                          onChangeBps={(bps) => {
                            setOverrideRateBps(bps);
                            setOverrideRenewalBps(bps);
                          }}
                        />
                      </div>
                    )}
                    {overrideCalcType !== "flat" && overrideRecurrence !== "one_time" && (
                      <div className="of-field">
                        <label className="of-label" htmlFor={fid("renewal")}>
                          {t("partnerFlows.drawer.rateRenewals", undefined, "Renewals (%)")}
                        </label>
                        <PercentBpsInput id={fid("renewal")} valueBps={overrideRenewalBps} onChangeBps={setOverrideRenewalBps} />
                      </div>
                    )}
                    {overrideCalcType !== "percentage" && (
                      <div className="of-field">
                        <label className="of-label" htmlFor={fid("flat")}>
                          {t("partnerFlows.drawer.fixedAmount", { currency }, "Fixed amount ({{currency}})")}
                        </label>
                        <CurrencyAmountInput id={fid("flat")} valueMinor={overrideFlatMinor} currency={currency} onChangeMinor={setOverrideFlatMinor} minMinor={0} />
                      </div>
                    )}
                    <div className="of-field">
                      <label className="of-label" htmlFor={fid("recurrence")}>
                        {t("partnerFlows.drawer.rateDuration", undefined, "How long the partner earns")}
                      </label>
                      <select
                        id={fid("recurrence")}
                        className="of-select"
                        value={overrideRecurrence}
                        onChange={(e) => setOverrideRecurrence(e.target.value as typeof overrideRecurrence)}
                      >
                        <option value="recurring_lifetime">
                          {t("partnerFlows.drawer.recurringLifetime", undefined, "Every payment, for as long as the customer pays")}
                        </option>
                        <option value="recurring_capped">{t("partnerFlows.drawer.recurringCapped", undefined, "Every payment for 12 months")}</option>
                        <option value="one_time">{t("partnerFlows.drawer.recurringOneTime", undefined, "First payment only")}</option>
                      </select>
                    </div>
                  </div>
                  <div className="ofp-actions">
                    <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked(`save-override-${partner.id}`)}>
                      {t("partnerFlows.drawer.saveRate", undefined, "Save custom rate")}
                    </button>
                  </div>
                </form>
              </AdvancedOptions>
            )}
          </div>
        </div>
      )}

      {subTab === "links" && (
        <div className="of-stack" style={{ gap: 14 }}>
          <PartnerPostbackStatus t={t} apiFetch={(path, init) => apiFetch(path, init)} affiliateId={partner.id} />
          {program && rbac.canWriteCoupons && partner.status === "active" && (
            <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 10 }}>
              <strong style={{ fontSize: 13.5 }}>
                <Tag size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
                {t("partnerFlows.drawer.newCodeTitle", undefined, "New promo code")}
              </strong>
              <PromoCodeForm key={partner.id} program={program} partners={[]} fixedPartner={partner} codes={allCoupons} notify={notify} />
            </div>
          )}
          {program && (
            <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 10 }}>
              <strong style={{ fontSize: 13.5 }}>{t("console.promoCodesTitle", { count: partnerCoupons.length }, "Promo codes ({{count}})")}</strong>
              <PromoCodeTable
                program={program}
                codes={partnerCoupons}
                query={couponsQuery}
                notify={notify}
                canWrite={rbac.canWriteCoupons}
                csvFilename={`partner-${partner.referral_handle}-codes.csv`}
                emptyMessage={
                  partner.status === "active"
                    ? t("partnerFlows.drawer.noCodesActive", undefined, "No promo code yet. Create one above.")
                    : t("partnerFlows.drawer.noCodesInactive", undefined, "Promo codes can be created once this partner is approved.")
                }
              />
            </div>
          )}
          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              <Link2 size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
              {t("partnerFlows.drawer.linksTitle", { count: partnerLinks.length + (referralLink ? 1 : 0) }, "Links ({{count}})")}
            </strong>
            {referralLink ? (
              <div className="of-row" style={{ justifyContent: "space-between", gap: 8, fontSize: 12.5, flexWrap: "wrap" }}>
                <code className="of-mono" style={{ wordBreak: "break-all" }}>
                  {referralLink}
                </code>
                <button type="button" className="of-btn of-btn-sm" onClick={copyReferral}>
                  <Copy size={11} aria-hidden="true" /> {t("common.copy")}
                </button>
              </div>
            ) : (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.noLandingUrl", undefined, "Add a landing page to the program to get a referral link.")}
              </p>
            )}
            {partner.status !== "active" && referralLink && (
              <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
                {t("console.linkInactiveNote", undefined, "Clicks only count while the partner is active.")}
              </p>
            )}
            {program?.site_links_only === 1 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
                {t("journey.siteLinksNote", undefined, "This program uses site links only. Short links are off.")}
              </p>
            ) : linksQuery.isLoading || linksQuery.isError ? (
              <QueryStatusLine q={linksQuery} />
            ) : (
              partnerLinks.map((l) => {
                const shortHref = `${shortOrigin}/r/${l.short_slug}`;
                return (
                  <div key={l.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                    <span className="of-mono">{shortHref}</span>
                    <div className="of-row" style={{ gap: 6 }}>
                      <span className="of-badge">{t("console.clicksCount", { count: l.clicks_count ?? 0 }, "{{count}} clicks")}</span>
                      <button
                        type="button"
                        className="of-btn of-btn-sm"
                        aria-label={t("console.copyShortLink", { link: shortHref }, "Copy {{link}}")}
                        onClick={() => void copyText(shortHref, `${t("common.copied")} (${shortHref})`, notify, t)}
                      >
                        <Copy size={11} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {subTab === "referrals" && (
        <div className="of-stack" style={{ gap: 14 }}>
          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              <Wallet size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
              {t("console.commissionsTitle", { count: partnerCommissions.length }, "Commissions ({{count}})")}
            </strong>
            {!rbac.canReadLedger ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.commissionsNoAccess", undefined, "Your role can't see commission amounts. Ask an owner or admin if you need access.")}
              </p>
            ) : commissionsQuery.isLoading || commissionsQuery.isError ? (
              <QueryStatusLine q={commissionsQuery} />
            ) : partnerCommissions.length === 0 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.noCommissionsYet", undefined, "No commissions yet. They appear when a referred customer pays.")}
              </p>
            ) : (
              <div className="of-stack" style={{ gap: 6 }}>
                {partnerCommissions.slice(0, 25).map((cm) => (
                  <div key={cm.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5, padding: "5px 0", borderBottom: "1px solid var(--border)" }}>
                    <span>
                      <strong>{formatMoney(cm.amount_minor, cm.currency || currency)}</strong> •{" "}
                      <span className="of-muted">
                        {cm.commission_tier === 2
                          ? t("partnerFlows.commissionFromRecruit", undefined, "From a recruited partner's sale")
                          : cm.conversion_id === null
                            ? t("console.commissionBonus", undefined, "Bonus")
                            : t("console.commissionDirect", undefined, "Direct sale")}{" "}
                        ·{" "}
                        {commissionFactText(t, { ...cm, matures_at: null }, { date: (ms) => formatDate(ms), money: (m) => formatMoney(m, cm.currency || currency) }) ??
                          t("console.payableFromDate", { date: formatDate(cm.matures_at) }, "can be paid from {{date}}")}
                      </span>
                      {cm.conversion_id && cm.external_order_id && (
                        <>
                          {" · "}
                          <ConsolePathLink to={{ section: "conversions" }} search={{ order: cm.conversion_id }} className="of-mono" style={{ overflowWrap: "anywhere" }}>
                            {cm.external_order_id}
                          </ConsolePathLink>
                        </>
                      )}
                    </span>
                    <Status status={cm.status} />
                  </div>
                ))}
              </div>
            )}
          </div>

          {program && rbac.canExecutePayouts && partner.status === "active" && (
            <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
              <strong style={{ fontSize: 13.5 }}>
                <Sparkles size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
                {t("console.grantBonusTitle", undefined, "Give a partner a bonus")}
              </strong>
              <BonusForm key={partner.id} program={program} partners={[]} fixedPartner={partner} canGrant={rbac.canExecutePayouts} notify={notify} />
            </div>
          )}

          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              <Users size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
              {t("console.customersTitle", { count: partnerCustomers.length }, "Referred customers ({{count}})")}
            </strong>
            {customersQuery.isLoading || customersQuery.isError ? (
              <QueryStatusLine q={customersQuery} />
            ) : partnerCustomers.length === 0 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.partnerNoCustomers", undefined, "No customers credited to this partner yet.")}
              </p>
            ) : (
              <div className="of-stack" style={{ gap: 6 }}>
                {partnerCustomers.slice(0, 20).map((cu) => (
                  <div key={cu.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5, padding: "5px 0", borderBottom: "1px solid var(--border)" }}>
                    <span>
                      <span className="of-mono">{cu.external_id}</span> •{" "}
                      <span className="of-muted">{t("console.customerPayments", { count: cu.paid_invoice_count }, "{{count}} {{count|payment|payments}}")}</span>
                    </span>
                    <div className="of-row" style={{ gap: 8 }}>
                      <strong>{formatMoney(cu.total_net_revenue_minor, currency)}</strong>
                      <Status status={cu.subscription_status} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "payouts" && (
        <div className="of-stack" style={{ gap: 14 }}>
          <PartnerRetainersPanel
            t={t}
            apiFetch={(path, init) => apiFetch(path, init)}
            affiliateId={partner.id}
            currency={currency}
            canPay={rbac.canExecutePayouts}
            partnerActive={partner.status === "active"}
            notify={notify}
          />
          <div className="ofp-facts">
            <div className="ofp-fact">
              <span className="ofp-fact-label">{t("partnerFlows.drawer.payoutDestination", undefined, "Where they get paid")}</span>
              <span className="ofp-fact-value">{payoutMethodLabel(partner.payout_method_type)}</span>
            </div>
            <div className="ofp-fact">
              <span className="ofp-fact-label">{t("partnerFlows.drawer.beingPaid", undefined, "Being paid now")}</span>
              <span className="ofp-fact-value">{formatMoney(partner.locked_minor ?? 0, currency)}</span>
            </div>
          </div>
          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>{t("console.payoutHistory", undefined, "Payout history")}</strong>
            {!rbac.canReadLedger ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.payoutHistoryNoAccess", undefined, "Your role can't see payouts.")}
              </p>
            ) : (
              <PartnerPayoutsTable
                t={t}
                rows={payoutHistoryQuery.data?.data ?? []}
                hasMore={payoutHistoryQuery.data?.hasMore}
                formatMoney={formatMoney}
                formatDate={formatDate}
                methodLabel={payoutMethodLabel}
                table={{
                  exportCsvFilename: `partner-${partner.referral_handle}-payouts.csv`,
                  ...tableQueryState(payoutHistoryQuery, t),
                  emptyMessage: t("console.partnerNothingPaid", undefined, "Nothing has been paid or asked for yet."),
                }}
              />
            )}
          </div>
          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <div className="of-row" style={{ justifyContent: "space-between" }}>
              <strong style={{ fontSize: 13.5 }}>
                <ShieldCheck size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
                {t("partnerFlows.drawer.taxForm", undefined, "Tax form")}
              </strong>
              {!rbac.canExecutePayouts && <span className="of-badge">{t("console.needsFinanceRole", undefined, "Needs the Finance, Admin or Owner role")}</span>}
            </div>
            {!rbac.canExecutePayouts ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.taxNoAccess", undefined, "Only the Owner, Admin or Finance roles can check tax forms and adjust balances.")}
              </p>
            ) : partnerTax ? (
              <div className="of-row" style={{ justifyContent: "space-between", background: "var(--surface)", padding: "8px 12px", borderRadius: 10, gap: 8, flexWrap: "wrap" }}>
                <span style={{ fontSize: 12.5 }}>
                  <strong>{partnerTax.legal_name}</strong> • {partnerTax.tax_form_type} ({partnerTax.country_code})
                  {partnerTax.tin_last4
                    ? ` · ${t("partnerFlows.drawer.taxIdEnding", { last4: partnerTax.tin_last4 }, "tax ID ending {{last4}}")}`
                    : ""}
                </span>
                <div className="of-row" style={{ gap: 6 }}>
                  <Status status={partnerTax.status} />
                  {partnerTax.status !== "verified" && (
                    <button
                      type="button"
                      className="of-btn of-btn-primary of-btn-sm"
                      disabled={isLocked(`verify-tax-${partner.id}`)}
                      onClick={() =>
                        void runLocked(`verify-tax-${partner.id}`, async () => {
                          try {
                            await apiFetch(`/v1/tax-profiles/${partner.id}/review`, {
                              method: "POST",
                              body: JSON.stringify({ decision: "verified" }),
                            });
                            qc.invalidateQueries({ queryKey: ["tax-profiles"] });
                            notify(
                              t("console.taxVerified", { form: partnerTax.tax_form_type, name: partner.display_name }, "Marked {{name}}'s {{form}} as checked."),
                            );
                          } catch (err) {
                            notify(err instanceof Error ? err.message : t("console.taxVerifyFailed", undefined, "Couldn't update the tax form"), "error");
                          }
                        })
                      }
                    >
                      {t("console.markTaxChecked", undefined, "Mark as checked")}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <span className="of-badge of-badge-warn" style={{ alignSelf: "flex-start" }}>
                {t("console.noTaxForm", undefined, "No tax form submitted yet")}
              </span>
            )}
            {rbac.canExecutePayouts && (partner.payable_minor ?? 0) < 0 && (
              <span style={{ fontSize: 12.5, color: "var(--err)" }}>
                {t("console.negativeBalance", undefined, "Owes you from refunds:")} <strong>{formatMoney(partner.payable_minor ?? 0, currency)}</strong>{" "}
                <span className="ofp-hint">{t("partnerFlows.drawer.forgiveHint", undefined, "Use the ⋯ menu to forgive it.")}</span>
              </span>
            )}
          </div>
        </div>
      )}

      {subTab === "network" && (
        <div className="of-stack" style={{ gap: 14 }}>
          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              <GitBranch size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
              {t("console.recruitedPartners", { count: downlineQuery.data?.data?.length ?? 0 }, "Partners they recruited ({{count}})")}
            </strong>
            {downlineQuery.isLoading || downlineQuery.isError ? (
              <QueryStatusLine q={downlineQuery} />
            ) : (downlineQuery.data?.data ?? []).length === 0 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.noRecruitedPartners", undefined, "They haven't recruited any partners yet.")}
              </p>
            ) : (
              downlineQuery.data!.data.map((sub) => (
                <div key={sub.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                  <span>
                    <strong>{sub.display_name}</strong> (@{sub.referral_handle})
                  </span>
                  <span className="of-badge of-badge-ok">
                    {t(
                      "console.recruitedStats",
                      { orders: sub.approved_conversions, amount: formatMoney(sub.tier2_earned_minor, currency) },
                      "{{orders}} orders • earned them {{amount}}",
                    )}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="of-card of-card-white of-stack" style={{ padding: 14, gap: 8 }}>
            <strong style={{ fontSize: 13.5 }}>
              <ShieldAlert size={14} style={{ verticalAlign: -2, marginInlineEnd: 5 }} aria-hidden="true" />
              {t("console.fraudSignalsTitle", { count: partnerFlags.length }, "Fraud warnings ({{count}})")}
            </strong>
            {fraudFlagsQuery.isLoading || fraudFlagsQuery.isError ? (
              <QueryStatusLine q={fraudFlagsQuery} />
            ) : partnerFlags.length === 0 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("console.noFraudSignals", undefined, "No fraud warnings for this partner.")}
              </p>
            ) : (
              partnerFlags.map((ff) => (
                <div key={ff.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5 }}>
                  <span>
                    <strong>{reviewReasonLabel(ff.rule_code, t)}</strong> {t("console.riskPoints", { points: ff.risk_points }, "(+{{points}} risk)")} ·{" "}
                    <span className="of-muted">{formatDate(ff.created_at)}</span>
                  </span>
                  <Status status={ff.resolution} />
                </div>
              ))
            )}
            {canWrite && (
              <span className="ofp-hint">
                {t("partnerFlows.drawer.safetyHint", undefined, "To pause, ban or erase this partner, use the ⋯ menu at the top.")}
              </span>
            )}
          </div>
        </div>
      )}
    </SlideOverDrawer>
  );
}
