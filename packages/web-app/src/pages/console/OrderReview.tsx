import React, { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronLeft, ChevronRight, RotateCcw, ShieldAlert, XCircle } from "lucide-react";
import { createIdempotencyKey, CurrencyAmountInput, saleChannelLabel, saleKindLabel, SlideOverDrawer, StatusBadge, useActionLock,
  commissionFactText,
  creditReasonText,
} from "@openfiliate/ui";
import { apiFetch } from "../../lib/auth-client";
import { formatMoney } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import { reasonLabel } from "./BillingEventsCard";
import { ConsoleLink } from "./ConsoleShared";
import { reviewReasonLabel } from "./reviewReasons";
export { reviewReasonLabel };
import type { ProgramItem } from "./OverviewAndPrograms";
import { ConfirmDialog, useStableCallback, type ConfirmRequest, type FlowNotify, type FlowPartner } from "./PartnerFlows";

/**
 * Orders: status filters, the order drawer with a keyboard-driven review queue, refunds and the
 * test-mode "Record test order" form. (Mirrored in the open-source app; keep both copies in sync.)
 */

export interface ConversionItem {
  /** How the customer was credited to the partner. */
  attribution_method?: string | null;
  partner_name?: string | null;
  partner_handle?: string | null;
  id: string;
  external_order_id: string;
  affiliate_id: string;
  customer_id?: string | null;
  channel: string;
  event_kind: string;
  gross_amount_minor: number;
  tax_amount_minor?: number;
  store_fee_amount_minor?: number;
  net_basis_amount_minor: number;
  refunded_amount_minor?: number;
  status: string;
  risk_score: number;
  risk_reasons_json: string;
  created_at: number;
}

export interface CommissionItem {
  partner_name?: string | null;
  partner_handle?: string | null;
  external_order_id?: string | null;
  id: string;
  conversion_id: string | null;
  affiliate_id: string;
  commission_tier: number;
  currency: string;
  amount_minor: number;
  original_amount_minor?: number;
  status: string;
  /** Why it was taken back or reduced, and the note the partner got. */
  reversal_code?: string | null;
  reversal_note?: string | null;
  matures_at: number;
  created_at: number;
}

/** `?status=` on the Orders page. */
export const ORDER_FILTERS = ["all", "review", "approved", "rejected", "refunded"] as const;
export type OrderFilter = (typeof ORDER_FILTERS)[number];

/**
 * Every `?status=` value the Orders page accepts: the filters above plus older/raw statuses that
 * other pages link to (Home's "Needs attention" uses `?status=flagged_hold`).
 */
export const ORDER_STATUS_PARAM_VALUES = [
  ...ORDER_FILTERS,
  "flagged_hold",
  "needs_review",
  "pending",
  "pending_hold",
  "payable",
  "paid",
  "voided",
  "clawed_back",
  "partially_refunded",
] as const;
export type OrderStatusParam = (typeof ORDER_STATUS_PARAM_VALUES)[number];

/** Maps a raw `?status=` value onto one of the four filters (or "all"). */
export function normalizeOrderFilter(raw: OrderStatusParam): OrderFilter {
  switch (raw) {
    case "flagged_hold":
    case "needs_review":
      return "review";
    case "pending":
    case "pending_hold":
    case "payable":
    case "paid":
      return "approved";
    case "voided":
      return "rejected";
    case "clawed_back":
    case "partially_refunded":
      return "refunded";
    default:
      return raw;
  }
}

export function orderMatchesFilter(rawStatus: string, filter: OrderFilter): boolean {
  const st = rawStatus.toLowerCase();
  switch (filter) {
    case "all":
      return true;
    case "review":
      return st === "flagged_hold";
    case "rejected":
      return st === "rejected" || st === "voided";
    case "refunded":
      return st === "clawed_back" || st === "partially_refunded";
    case "approved":
      return !["flagged_hold", "rejected", "voided", "clawed_back", "partially_refunded"].includes(st);
  }
}

export function isRefundable(cv: ConversionItem): boolean {
  return (
    (cv.status === "pending" || cv.status === "approved" || cv.status === "partially_refunded") &&
    cv.net_basis_amount_minor - (cv.refunded_amount_minor ?? 0) > 0
  );
}

export function canReinstate(cv: ConversionItem): boolean {
  return (cv.status === "clawed_back" || cv.status === "partially_refunded") && (cv.refunded_amount_minor ?? 0) > 0;
}

/** Plain-language fraud signals from `risk_reasons_json`. */
export function riskReasons(cv: ConversionItem, t?: Parameters<typeof reviewReasonLabel>[1]): string[] {
  try {
    const parsed = JSON.parse(cv.risk_reasons_json || "[]") as Array<
      string | { ruleCode?: string; points?: number; detail?: string; evidence?: { platform?: unknown } }
    >;
    return Array.isArray(parsed)
      ? parsed.map((r) =>
          typeof r === "string"
            ? t
              ? reviewReasonLabel(r, t)
              : r.replace(/_/g, " ")
            : `${r.ruleCode && t ? reviewReasonLabel(r.ruleCode, t) : String(r.ruleCode ?? r.detail ?? "risk signal").replace(/_/g, " ")}${
                // Paid social ad clicks name the ad network (tiktok, meta, x, ...).
                typeof r.evidence?.platform === "string" && r.evidence.platform ? ` · ${r.evidence.platform}` : ""
              }${r.points ? ` (+${r.points})` : ""}`,
        )
      : [];
  } catch {
    return [];
  }
}

const ORDER_QUERY_KEYS = ["conversions", "commissions", "fraud-flags", "customers", "affiliates", "ledger", "ledger-audit", "analytics-overview", "bonuses"];

/** Review, refund and reinstate calls shared by the orders table and the order drawer. */
export function useOrderActions(notify: FlowNotify, currency = "USD") {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const refresh = (extra: string[] = []) => {
    for (const key of [...ORDER_QUERY_KEYS, ...extra]) qc.invalidateQueries({ queryKey: [key] });
  };
  const fail = (err: unknown, fallback: string) => notify(err instanceof Error && err.message ? err.message : fallback, "error");

  const review = (cv: ConversionItem, decision: "approve" | "reject", opts: { ban?: boolean; reason?: string } = {}) =>
    runLocked(`review-cv-${cv.id}`, async () => {
      try {
        const res = await apiFetch<{ reviewed?: boolean; partnerBanned?: boolean }>(`/v1/conversions/${cv.id}/review`, {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey(decision === "approve" ? "approve_conv" : opts.ban ? "reject_ban_conv" : "reject_conv") },
          body: JSON.stringify({
            decision,
            ...(opts.ban ? { banAffiliate: true } : {}),
            ...(opts.reason ? { reason: opts.reason } : {}),
          }),
        });
        refresh(opts.ban ? ["coupons"] : []);
        if (res?.reviewed === false) {
          // Someone already decided it, or it was never held: nothing changed.
          notify(t("console.orderNotHeld", { order: cv.external_order_id }, "Order {{order}} isn't waiting for review, so nothing was changed."), "error");
          return false;
        }
        notify(
          decision === "approve"
            ? t("console.orderApproved", { order: cv.external_order_id }, "Approved order {{order}}.")
            : opts.ban && res?.partnerBanned
              ? t("console.orderRejectedBanned", { order: cv.external_order_id }, "Rejected order {{order}} and banned the partner.")
              : t("console.orderRejected", { order: cv.external_order_id }, "Rejected order {{order}}. No commission is paid for it."),
          opts.ban && res?.partnerBanned === false ? "error" : "info",
        );
        return true;
      } catch (err) {
        fail(err, t("partnerFlows.orders.reviewFailed", undefined, "Couldn't save the review."));
        return false;
      }
    });

  /** Every manual refund carries a reason; the partner sees it on their clawback notice. */
  const refund = (cv: ConversionItem, amountMinor?: number, reason?: string) =>
    runLocked(`refund-cv-${cv.id}`, async () => {
      const why = (reason ?? "").trim();
      if (why.length < 3) {
        notify(t("refundReason.required", undefined, "Add a short reason for this refund (at least 3 characters)."), "error");
        return false;
      }
      const remaining = Math.max(0, cv.net_basis_amount_minor - (cv.refunded_amount_minor ?? 0));
      const amount = amountMinor ?? remaining;
      if (amount <= 0 || amount > remaining) {
        notify(t("console.partialRefundRange", { amount: formatMoney(remaining, currency) }, "Enter an amount between 0 and {{amount}}."), "error");
        return false;
      }
      try {
        await apiFetch(`/v1/conversions/${cv.id}/refund`, {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey(amountMinor === undefined ? "full_refund" : "partial_refund") },
          body: JSON.stringify(
            amountMinor === undefined
              ? { fullRefund: true, refundAmountMinor: cv.net_basis_amount_minor, reason: why }
              : { fullRefund: amount === remaining, refundAmountMinor: amount, reason: why },
          ),
        });
        refresh();
        notify(
          amountMinor === undefined
            ? t("console.fullRefundRecorded", { order: cv.external_order_id }, "Recorded a full refund for {{order}}.")
            : t(
                "console.partialRefundRecorded",
                { order: cv.external_order_id },
                "Recorded a partial refund for {{order}}. The partner's commission was reduced by the same share.",
              ),
        );
        return true;
      } catch (err) {
        fail(err, t("console.partialRefundFailed", undefined, "Couldn't record the refund."));
        return false;
      }
    });

  const reinstate = (cv: ConversionItem) =>
    runLocked(`reinstate-cv-${cv.id}`, async () => {
      try {
        await apiFetch(`/v1/conversions/${cv.id}/reinstate`, {
          method: "POST",
          headers: { "Idempotency-Key": createIdempotencyKey("reinstate_conv") },
          body: JSON.stringify({ reason: "Dispute won — reinstating partner commission" }),
        });
        refresh();
        notify(t("console.commissionReinstated", { order: cv.external_order_id }, "Gave back the commission for {{order}}."));
        return true;
      } catch (err) {
        fail(err, t("partnerFlows.orders.reinstateFailed", undefined, "Couldn't give the commission back."));
        return false;
      }
    });

  return { review, refund, reinstate, isLocked };
}

export type OrderActions = ReturnType<typeof useOrderActions>;

/** Full refund needs a confirmation; shared by the row menu and the drawer. */
export function fullRefundRequest(
  cv: ConversionItem,
  actions: OrderActions,
  t: ReturnType<typeof useI18n>["t"],
  currency = "USD",
): ConfirmRequest {
  return {
    title: t("partnerFlows.orders.refundTitle", { order: cv.external_order_id }, "Refund order {{order}} in full?"),
    body: t(
      "console.confirmFullRefund",
      { order: cv.external_order_id, amount: formatMoney(cv.net_basis_amount_minor, currency) },
      "Record a full refund for {{order}}? The partner's commission is taken back (deducted from future earnings if already paid).",
    ),
    confirmLabel: t("partnerFlows.orders.refundConfirm", undefined, "Record full refund"),
    danger: true,
    reason: {
      label: t("refundReason.label", undefined, "Reason (shown to the partner)"),
      placeholder: t("refundReason.placeholder", undefined, "e.g. Customer refunded within 14 days"),
      required: true,
    },
    onConfirm: async (reason) => {
      await actions.refund(cv, undefined, reason);
    },
  };
}

/** A keyboard review decision waiting out its undo window before it is saved. */
interface PendingDecision {
  order: ConversionItem;
  decision: "approve" | "reject";
  opts: { ban?: boolean; reason?: string };
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** How long A/R decisions can be undone before they are saved. */
export const REVIEW_UNDO_MS = 5000;

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || Boolean(el.closest?.("[role=menu]"));
}

/** One order in a side drawer. Flagged orders show the review bar: A approve, R reject, J/K next/previous. */
export function OrderDetailDrawer({
  order,
  orders,
  reviewQueue,
  commissions,
  canSeeCommissions,
  partnerLabel,
  currency,
  canWrite,
  canBan,
  actions,
  notify,
  onOpen,
  onClose,
  onOpenPartner,
}: {
  order: ConversionItem | null;
  /** The list J/K walk through (the table as filtered). */
  orders: readonly ConversionItem[];
  /** Ids waiting for review, in table order; the next one opens after a decision. */
  reviewQueue: readonly string[];
  commissions: readonly CommissionItem[];
  canSeeCommissions: boolean;
  partnerLabel: (affiliateId: string) => string;
  currency: string;
  canWrite: boolean;
  canBan: boolean;
  actions: OrderActions;
  notify: FlowNotify;
  onOpen: (orderId: string) => void;
  onClose: () => void;
  onOpenPartner: (affiliateId: string) => void;
}) {
  const { t, formatDate } = useI18n();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const [reason, setReason] = useState("");
  const [ban, setBan] = useState(false);
  const [partialMinor, setPartialMinor] = useState<number | null>(null);
  const [partialReason, setPartialReason] = useState("");
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [banConfirm, setBanConfirm] = useState<ConfirmRequest | null>(null);
  const [pending, setPending] = useState<PendingDecision | null>(null);
  const pendingRef = useRef<PendingDecision | null>(null);
  /** Orders decided (or waiting to be saved) that the queue should skip until the list refreshes. */
  const decidedRef = useRef<Set<string>>(new Set());
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const approveRef = useRef<HTMLButtonElement | null>(null);
  const stableClose = useStableCallback(onClose);

  const orderId = order?.id ?? null;
  const openIdRef = useRef(orderId);
  openIdRef.current = orderId;
  useEffect(() => {
    setReason("");
    setBan(false);
    setPartialMinor(null);
    setPartialReason("");
    setConfirm(null);
    setBanConfirm(null);
  }, [orderId]);

  // The order whose decision is waiting out its undo window shows the undo bar instead of the review bar.
  const inReview = Boolean(order && order.status === "flagged_hold" && canWrite && pending?.order.id !== order.id);
  const index = order ? orders.findIndex((o) => o.id === order.id) : -1;
  const queueIndex = order ? reviewQueue.indexOf(order.id) : -1;

  const goRelative = useStableCallback((delta: 1 | -1) => {
    if (index < 0 || orders.length === 0) return;
    const next = orders[(index + delta + orders.length) % orders.length];
    if (next && next.id !== order?.id) onOpen(next.id);
  });

  const nextInQueue = (currentId: string): string | null => {
    const qi = reviewQueue.indexOf(currentId);
    const rest = [...reviewQueue.slice(qi + 1), ...reviewQueue.slice(0, Math.max(0, qi))].filter(
      (id) => id !== currentId && !decidedRef.current.has(id),
    );
    return rest[0] ?? null;
  };

  /** After a decision: open the next order waiting for review, or close when the queue is empty. */
  const advanceFrom = useStableCallback((currentId: string) => {
    const next = nextInQueue(currentId);
    if (next) {
      onOpen(next);
    } else {
      notify(t("partnerFlows.orders.queueDone", undefined, "All caught up. No more orders need review."));
      stableClose();
    }
  });

  const commit = useStableCallback(async (target: ConversionItem, decision: "approve" | "reject", opts: PendingDecision["opts"]) => {
    decidedRef.current.add(target.id);
    const ok = await actions.review(target, decision, opts);
    if (!ok) {
      decidedRef.current.delete(target.id);
      return;
    }
    advanceFrom(target.id);
  });

  /** Saves the decision waiting in the undo window now. */
  const flushPending = useStableCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingRef.current = null;
    setPending(null);
    void actionsRef.current.review(p.order, p.decision, p.opts).then((ok) => {
      if (!ok) {
        decidedRef.current.delete(p.order.id);
        return;
      }
      // The last order of the queue stays open (with the undo bar) until its decision is saved.
      if (openIdRef.current === p.order.id) advanceFrom(p.order.id);
    });
  });

  /** A/R shortcuts: move on right away, but wait REVIEW_UNDO_MS before saving so a slip can be undone. */
  const queueWithUndo = useStableCallback((target: ConversionItem, decision: "approve" | "reject", opts: PendingDecision["opts"]) => {
    const prev = pendingRef.current;
    if (prev && prev.order.id !== target.id) flushPending();
    else if (prev) clearTimeout(prev.timer);
    const entry: PendingDecision = { order: target, decision, opts, timer: undefined };
    entry.timer = setTimeout(() => {
      if (pendingRef.current === entry) flushPending();
    }, REVIEW_UNDO_MS);
    pendingRef.current = entry;
    setPending(entry);
    decidedRef.current.add(target.id);
    const next = nextInQueue(target.id);
    if (next) onOpen(next);
  });

  const undo = useStableCallback(() => {
    const p = pendingRef.current;
    if (!p) return;
    clearTimeout(p.timer);
    pendingRef.current = null;
    setPending(null);
    decidedRef.current.delete(p.order.id);
    onOpen(p.order.id);
    notify(t("partnerFlows.orders.undone", { order: p.order.external_order_id }, "Undone. Order {{order}} still needs review."));
  });

  // Leaving the page saves a decision that is still waiting (like closing a mail app after "Send").
  useEffect(
    () => () => {
      const p = pendingRef.current;
      if (!p) return;
      clearTimeout(p.timer);
      pendingRef.current = null;
      void actionsRef.current.review(p.order, p.decision, p.opts);
    },
    [],
  );

  const decide = useStableCallback((decision: "approve" | "reject", via: "key" | "button") => {
    if (!order || !inReview || banConfirm) return;
    const target = order;
    const opts = { ban: decision === "reject" && ban && canBan, reason: reason.trim() || undefined };
    if (opts.ban) {
      // Banning a partner always needs an explicit confirmation, from the keyboard or a click.
      setBanConfirm({
        title: t(
          "partnerFlows.orders.banConfirmTitle",
          { order: target.external_order_id, partner: partnerLabel(target.affiliate_id) },
          "Reject order {{order}} and ban {{partner}}?",
        ),
        body: t("partnerFlows.orders.banConfirmBody", undefined, "The partner is banned from your program. You can lift the ban later from their page."),
        confirmLabel: t("partnerFlows.orders.banConfirm", undefined, "Reject and ban"),
        danger: true,
        onConfirm: async () => {
          await commit(target, decision, opts);
        },
      });
      return;
    }
    if (via === "key") {
      queueWithUndo(target, decision, opts);
      return;
    }
    void commit(target, decision, opts);
  });

  useEffect(() => {
    if (!orderId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "j") {
        e.preventDefault();
        goRelative(1);
      } else if (key === "k") {
        e.preventDefault();
        goRelative(-1);
      } else if (key === "a" && inReview) {
        e.preventDefault();
        decide("approve", "key");
      } else if (key === "r" && inReview) {
        e.preventDefault();
        decide("reject", "key");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [orderId, inReview, goRelative, decide]);

  useEffect(() => {
    if (!pending) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
      if (e.key.toLowerCase() === "u") {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending, undo]);

  useEffect(() => {
    if (!inReview) return;
    const timer = setTimeout(() => approveRef.current?.focus(), 60);
    return () => clearTimeout(timer);
  }, [orderId, inReview]);

  const pendingText = pending
    ? pending.decision === "approve"
      ? t("partnerFlows.orders.pendingApprove", { order: pending.order.external_order_id }, "Approving order {{order}}…")
      : t("partnerFlows.orders.pendingReject", { order: pending.order.external_order_id }, "Rejecting order {{order}}…")
    : "";
  const undoButton = (
    <button type="button" className="of-btn of-btn-sm" onClick={undo} data-testid="order-review-undo">
      <RotateCcw size={12} aria-hidden="true" /> {t("partnerFlows.orders.undoKey", undefined, "Undo (U)")}
    </button>
  );

  if (!order) {
    // Drawer closed while a decision waits to be saved: keep the undo offer on screen.
    return pending ? (
      <div className="of-toast" role="status" data-testid="order-review-pending" style={{ display: "flex", alignItems: "center", gap: 12, bottom: 80 }}>
        <span>{pendingText}</span>
        {undoButton}
      </div>
    ) : null;
  }

  const remaining = Math.max(0, order.net_basis_amount_minor - (order.refunded_amount_minor ?? 0));
  const tax = order.tax_amount_minor ?? 0;
  const storeFee = order.store_fee_amount_minor ?? 0;
  // The program's "Pay commission on" setting decides what comes off; the stored basis shows what did.
  const deductions = [
    { key: "tax", label: t("console.orderTax", undefined, "Tax"), amount: tax, subtracted: order.net_basis_amount_minor <= order.gross_amount_minor - tax },
    {
      key: "store-fee",
      label: t("console.orderStoreFee", undefined, "Store fee"),
      amount: storeFee,
      subtracted: order.net_basis_amount_minor <= Math.max(0, order.gross_amount_minor - tax - storeFee),
    },
  ].filter((d) => d.amount > 0);
  const reasons = riskReasons(order, t);
  const orderCommissions = commissions.filter((c) => c.conversion_id === order.id);
  const busy = actions.isLocked(`review-cv-${order.id}`);
  const riskTone = order.risk_score >= 70 ? "of-badge-err" : order.risk_score >= 40 ? "of-badge-warn" : "of-badge-ok";

  return (
    <SlideOverDrawer
      open
      onClose={stableClose}
      width={620}
      dataTestId="order-detail-drawer"
      closeLabel={t("partnerFlows.closeDrawer", undefined, "Close")}
      title={
        <span className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          <span className="of-mono">{order.external_order_id}</span>
          <StatusBadge status={order.status} showIcon />
        </span>
      }
      subtitle={`${order.created_at ? formatDate(order.created_at) : ""}${order.affiliate_id ? ` · ${partnerLabel(order.affiliate_id)}` : ""}`}
      headerActions={
        orders.length > 1 ? (
          <span className="of-row" style={{ gap: 4 }}>
            <button
              type="button"
              className="of-btn of-btn-sm"
              aria-label={t("partnerFlows.orders.prevOrder", undefined, "Previous order (K)")}
              title={t("partnerFlows.orders.prevOrder", undefined, "Previous order (K)")}
              onClick={() => goRelative(-1)}
            >
              <ChevronLeft size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              aria-label={t("partnerFlows.orders.nextOrder", undefined, "Next order (J)")}
              title={t("partnerFlows.orders.nextOrder", undefined, "Next order (J)")}
              onClick={() => goRelative(1)}
            >
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </span>
        ) : undefined
      }
    >
      {pending && (
        <div className="ofp-result" role="status" data-testid="order-review-pending">
          <span>{pendingText}</span>
          {undoButton}
        </div>
      )}
      {inReview && banConfirm && (
        <ConfirmDialog inline request={banConfirm} onClose={() => setBanConfirm(null)} testId="order-ban-confirm" />
      )}
      {inReview && !banConfirm && (
        <div className="of-stack" style={{ gap: 8 }} data-testid="order-review-bar">
          <div className="ofp-review-bar">
            <strong style={{ fontSize: 13 }}>
              <ShieldAlert size={14} aria-hidden="true" style={{ verticalAlign: -2, marginInlineEnd: 4 }} />
              {queueIndex >= 0
                ? t("partnerFlows.orders.reviewPosition", { n: queueIndex + 1, total: reviewQueue.length }, "Needs review · {{n}} of {{total}}")
                : t("partnerFlows.orders.needsReview", undefined, "Needs review")}
            </strong>
            <div className="ofp-actions">
              <button
                ref={approveRef}
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                disabled={busy}
                data-testid="order-approve"
                onClick={() => decide("approve", "button")}
              >
                <CheckCircle2 size={12} aria-hidden="true" /> {t("partnerFlows.orders.approveKey", undefined, "Approve (A)")}
              </button>
              <button type="button" className="of-btn of-btn-danger of-btn-sm" disabled={busy} data-testid="order-reject" onClick={() => decide("reject", "button")}>
                <XCircle size={12} aria-hidden="true" /> {t("partnerFlows.orders.rejectKey", undefined, "Reject (R)")}
              </button>
            </div>
          </div>
          <div className="ofp-form-row">
            <div className="of-field">
              <label className="of-label" htmlFor={fid("reason")}>
                {t("partnerFlows.orders.reasonLabel", undefined, "Reason (optional)")}
              </label>
              <input
                id={fid("reason")}
                className="of-input"
                value={reason}
                maxLength={300}
                placeholder={t("partnerFlows.orders.reasonPlaceholder", undefined, "e.g. Same card as the partner")}
                onChange={(e) => setReason(e.target.value)}
              />
            </div>
            {canBan && order.affiliate_id && (
              <label className="ofp-check">
                <input type="checkbox" checked={ban} onChange={(e) => setBan(e.target.checked)} />
                <span>{t("partnerFlows.orders.banOnReject", undefined, "When rejecting, also ban the partner")}</span>
              </label>
            )}
          </div>
          <div className="ofp-kbd-hint" aria-hidden="true" data-testid="order-shortcuts-hint">
            <span>
              <kbd>A</kbd> {t("partnerFlows.orders.kbdApprove", undefined, "approve")}
            </span>
            <span>
              <kbd>R</kbd> {t("partnerFlows.orders.kbdReject", undefined, "reject")}
            </span>
            <span>
              <kbd>J</kbd> {t("partnerFlows.orders.kbdNext", undefined, "next")}
            </span>
            <span>
              <kbd>K</kbd> {t("partnerFlows.orders.kbdPrev", undefined, "previous")}
            </span>
            <span>
              <kbd>U</kbd> {t("partnerFlows.orders.kbdUndo", undefined, "undo (5 seconds)")}
            </span>
            <span>{t("partnerFlows.orders.kbdAuto", undefined, "The next order opens after each decision.")}</span>
          </div>
        </div>
      )}

      <div className="ofp-facts">
        <div className="ofp-fact">
          <span className="ofp-fact-label">{t("console.colPartner", undefined, "Partner")}</span>
          <span className="ofp-fact-value">
            {order.affiliate_id ? (
              <button type="button" className="ofp-linkish" onClick={() => onOpenPartner(order.affiliate_id)}>
                {partnerLabel(order.affiliate_id)}
              </button>
            ) : (
              t("console.noPartnerCredited", undefined, "No partner")
            )}
          </span>
        </div>
        {order.affiliate_id && creditReasonText(t, order.attribution_method) ? (
          <div className="ofp-fact" data-testid="order-credit-reason">
            <span className="ofp-fact-label">{t("orderFacts.creditedBecause", undefined, "Credited because")}</span>
            <span className="ofp-fact-value">{creditReasonText(t, order.attribution_method)}</span>
          </div>
        ) : null}
        {order.customer_id ? (
          <div className="ofp-fact">
            <span className="ofp-fact-label">{t("journey.orderFact", undefined, "How they found you")}</span>
            <span className="ofp-fact-value">
              <ConsoleLink to={{ section: "customers", customerId: order.customer_id }} className="ofp-linkish" data-testid="order-customer-journey">
                {t("journey.orderLink", undefined, "Customer journey")}
              </ConsoleLink>
            </span>
          </div>
        ) : null}
        <div className="ofp-fact">
          <span className="ofp-fact-label">{t("console.orderPaid", undefined, "Customer paid")}</span>
          <span className="ofp-fact-value">{formatMoney(order.gross_amount_minor, currency)}</span>
        </div>
        {deductions.map((d) => (
          <div className="ofp-fact" key={d.key} data-testid={`order-${d.key}`}>
            <span className="ofp-fact-label">{d.label}</span>
            <span className="ofp-fact-value">{formatMoney(d.amount, currency)}</span>
            {!d.subtracted && (
              <span className="ofp-hint">
                {t("console.orderNotSubtracted", undefined, "Not subtracted. You can change this in the program's settings under “Pay commission on”.")}
              </span>
            )}
          </div>
        ))}
        <div className="ofp-fact" data-testid="order-commission-basis">
          <span className="ofp-fact-label">{t("console.colCommissionable", undefined, "Amount commission is based on")}</span>
          <span className="ofp-fact-value">{formatMoney(order.net_basis_amount_minor, currency)}</span>
        </div>
        {(order.refunded_amount_minor ?? 0) > 0 && (
          <div className="ofp-fact">
            <span className="ofp-fact-label">{t("partnerFlows.orders.refunded", undefined, "Refunded")}</span>
            <span className="ofp-fact-value">{formatMoney(order.refunded_amount_minor ?? 0, currency)}</span>
            {order.gross_amount_minor !== order.net_basis_amount_minor && (
              <span className="ofp-hint">{t("partnerFlows.orders.refundedHint", undefined, "Of the amount commission is based on, so without tax and fees.")}</span>
            )}
          </div>
        )}
        <div className="ofp-fact">
          <span className="ofp-fact-label">{t("console.colSoldOn", undefined, "Sold on")}</span>
          <span className="ofp-fact-value">{saleChannelLabel(order.channel)}</span>
          <span className="ofp-hint">{saleKindLabel(order.event_kind, t)}</span>
        </div>
        <div className="ofp-fact">
          <span className="ofp-fact-label">{t("console.colFraudRisk", undefined, "Fraud risk")}</span>
          <span className={`of-badge ${riskTone}`} style={{ width: "fit-content" }}>
            {order.risk_score}/100
          </span>
        </div>
      </div>
      {reasons.length > 0 && (
        <div className="of-stack" style={{ gap: 4 }}>
          <strong style={{ fontSize: 12.5 }}>{t("partnerFlows.orders.whyFlagged", undefined, "Why it was flagged")}</strong>
          <div className="of-row" style={{ gap: 4, flexWrap: "wrap" }}>
            {reasons.map((r, idx) => (
              <span key={`${r}-${idx}`} className="of-badge">
                {r}
              </span>
            ))}
          </div>
        </div>
      )}

      {canSeeCommissions && (
        <div className="of-stack" style={{ gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>{t("partnerFlows.orders.commissionsForOrder", undefined, "Commission for this order")}</strong>
          {orderCommissions.length === 0 ? (
            <span className="ofp-hint">{t("partnerFlows.orders.noCommission", undefined, "No commission for this order.")}</span>
          ) : (
            orderCommissions.map((c) => (
              <div key={c.id} className="of-row" style={{ justifyContent: "space-between", fontSize: 12.5, gap: 8, flexWrap: "wrap" }}>
                <span>
                  {partnerLabel(c.affiliate_id)}
                  {c.commission_tier === 2 ? ` · ${t("console.commissionFromSubPartner", undefined, "From a sub-partner's sale")}` : ""}
                </span>
                <span className="of-row" style={{ gap: 6 }}>
                  <strong>{formatMoney(c.amount_minor, c.currency || currency)}</strong>
                  <StatusBadge status={c.status} />
                </span>
                {commissionFactText(t, c, { date: formatDate, money: (minor) => formatMoney(minor, c.currency || currency) }) ? (
                  <span className="ofp-hint" style={{ flexBasis: "100%" }}>
                    {commissionFactText(t, c, { date: formatDate, money: (minor) => formatMoney(minor, c.currency || currency) })}
                  </span>
                ) : null}
              </div>
            ))
          )}
        </div>
      )}

      {canWrite && (isRefundable(order) || canReinstate(order)) && (
        <div className="of-stack" style={{ gap: 8 }}>
          <strong style={{ fontSize: 12.5 }}>{t("partnerFlows.orders.refundsTitle", undefined, "Refunds")}</strong>
          {confirm ? (
            <ConfirmDialog inline request={confirm} onClose={() => setConfirm(null)} testId="order-refund-confirm" />
          ) : partialMinor !== null ? (
            <form
              className="ofp-inline-confirm"
              data-testid="partial-refund-form"
              onSubmit={(e) => {
                e.preventDefault();
                void actions.refund(order, partialMinor, partialReason).then((ok) => {
                  if (!ok) return;
                  setPartialMinor(null);
                  setPartialReason("");
                });
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.nativeEvent.stopPropagation();
                  setPartialMinor(null);
                }
              }}
            >
              <div className="of-field">
                <label className="of-label" htmlFor={fid("partial")}>
                  {t("console.refundAmountLabel", { currency }, "Refund amount ({{currency}})")}
                </label>
                <CurrencyAmountInput
                  id={fid("partial")}
                  valueMinor={partialMinor}
                  currency={currency}
                  minMinor={1}
                  maxMinor={remaining}
                  autoFocus
                  aria-describedby={fid("partial-hint")}
                  onChangeMinor={setPartialMinor}
                />
                <span id={fid("partial-hint")} className="ofp-hint">
                  {t("console.partialRefundMax", { amount: formatMoney(remaining, currency) }, "You can refund up to {{amount}}.")}
                </span>
              </div>
              <div className="of-field">
                <label className="of-label" htmlFor={fid("partial-reason")}>
                  {t("refundReason.label", undefined, "Reason (shown to the partner)")}
                </label>
                <input
                  id={fid("partial-reason")}
                  className="of-input"
                  required
                  minLength={3}
                  maxLength={500}
                  value={partialReason}
                  onChange={(e) => setPartialReason(e.target.value)}
                  placeholder={t("refundReason.placeholder", undefined, "e.g. Customer refunded within 14 days")}
                />
              </div>
              <div className="ofp-actions">
                <button
                  type="submit"
                  className="of-btn of-btn-danger of-btn-sm"
                  disabled={
                    partialMinor <= 0 || partialMinor > remaining || partialReason.trim().length < 3 || actions.isLocked(`refund-cv-${order.id}`)
                  }
                >
                  {t("console.confirmRefundBtn", { amount: formatMoney(partialMinor, currency) }, "Refund {{amount}}")}
                </button>
                <button type="button" className="of-btn of-btn-sm" onClick={() => setPartialMinor(null)}>
                  {t("common.cancel")}
                </button>
              </div>
            </form>
          ) : (
            <div className="ofp-actions">
              {isRefundable(order) && (
                <>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => setPartialMinor(Math.max(1, Math.floor(remaining / 2)))}>
                    {t("partnerFlows.orders.partialRefund", undefined, "Partial refund…")}
                  </button>
                  <button type="button" className="of-btn of-btn-danger of-btn-sm" onClick={() => setConfirm(fullRefundRequest(order, actions, t, currency))}>
                    <RotateCcw size={12} aria-hidden="true" /> {t("partnerFlows.orders.fullRefund", undefined, "Refund in full…")}
                  </button>
                </>
              )}
              {canReinstate(order) && (
                <button
                  type="button"
                  className="of-btn of-btn-sm"
                  title={t("console.reinstateHint", undefined, "Give the commission back after you won a chargeback dispute")}
                  disabled={actions.isLocked(`reinstate-cv-${order.id}`)}
                  onClick={() => void actions.reinstate(order)}
                >
                  {t("partnerFlows.orders.reinstate", undefined, "Give commission back (dispute won)")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
      {index >= 0 && orders.length > 1 && (
        <span className="ofp-hint">
          {t("partnerFlows.orders.position", { n: index + 1, total: orders.length }, "Order {{n}} of {{total}} in this list")}
        </span>
      )}
    </SlideOverDrawer>
  );
}

/** Test mode only: 2 fields, shows the commission it created with a link to the order. */
export function TestOrderForm({
  program,
  partners,
  notify,
  onOpenOrder,
}: {
  program: ProgramItem;
  partners: readonly FlowPartner[];
  notify: FlowNotify;
  onOpenOrder: (orderId: string) => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const currency = program.currency || "USD";
  const [partnerId, setPartnerId] = useState<string | null>(null);
  const [amountMinor, setAmountMinor] = useState(10000);
  const [result, setResult] = useState<{ orderId?: string; commission?: string; partner?: string; none?: string } | null>(null);
  /** A partner made here with "Create a test partner", shown until the partner list refreshes. */
  const [createdPartner, setCreatedPartner] = useState<FlowPartner | null>(null);
  const partnerList = createdPartner && !partners.some((p) => p.id === createdPartner.id) ? [...partners, createdPartner] : partners;
  const effectivePartnerId = partnerId ?? partnerList[0]?.id ?? "";
  const selectedPartner = partnerList.find((p) => p.id === effectivePartnerId) ?? null;

  /** Test mode has no active partner yet: make one, so the test order earns a commission. */
  const createTestPartner = async (): Promise<FlowPartner> => {
    const stamp = Date.now().toString(36);
    const res = await apiFetch<{ data?: Partial<FlowPartner> }>("/v1/affiliates", {
      method: "POST",
      body: JSON.stringify({
        programId: program.id,
        displayName: t("partnerFlows.orders.testPartnerName", undefined, "Test partner"),
        email: `test-partner-${stamp}@example.com`,
        referralHandle: `test-partner-${stamp}`,
        autoApprove: true,
      }),
    });
    const created = res.data;
    if (!created?.id) throw new Error(t("partnerFlows.orders.testPartnerFailed", undefined, "Couldn't create a test partner."));
    const next: FlowPartner = {
      id: created.id,
      display_name: created.display_name ?? t("partnerFlows.orders.testPartnerName", undefined, "Test partner"),
      email: created.email ?? "",
      referral_handle: created.referral_handle ?? `test-partner-${stamp}`,
      status: created.status ?? "active",
    };
    setCreatedPartner(next);
    setPartnerId(next.id);
    return next;
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void runLocked("record-test-order", async () => {
      try {
        const partner = selectedPartner ?? (partnerList.length === 0 ? await createTestPartner() : null);
        const idem = createIdempotencyKey("manual_order");
        const stamp = Date.now();
        const res = await apiFetch<{
          attributed?: boolean;
          reason?: string;
          conversion?: { id?: string };
          commissions?: Array<{ amount_minor?: number; amountMinor?: number; currency?: string; affiliate_id?: string }>;
        }>("/v1/conversions", {
          method: "POST",
          headers: { "Idempotency-Key": idem },
          body: JSON.stringify({
            programId: program.id,
            externalEventId: `evt_${idem}`,
            externalOrderId: `test_${stamp.toString(36)}`,
            customerExternalId: `cus_test_${stamp}`,
            referralHandle: partner?.referral_handle || undefined,
            channel: "web",
            eventKind: "initial",
            currency: program.currency,
            grossAmountMinor: amountMinor,
            storeFeeAmountMinor: 0,
            buyerEmail: `test-buyer-${stamp}@example.com`,
          }),
        });
        for (const key of ["conversions", "commissions", "customers", "affiliates", "ledger", "ledger-audit", "analytics-overview"]) {
          qc.invalidateQueries({ queryKey: [key] });
        }
        // Only claim a commission when the response really holds one (a positive amount for this partner).
        const amountOf = (c: { amount_minor?: number; amountMinor?: number }) => Number(c.amount_minor ?? c.amountMinor ?? 0);
        const direct = (res.commissions ?? []).find((c) => amountOf(c) > 0 && (!partner || !c.affiliate_id || c.affiliate_id === partner.id));
        const creditedTo = partner ?? partnerList.find((p) => p.id === direct?.affiliate_id) ?? null;
        setResult({
          orderId: res.conversion?.id,
          partner: creditedTo ? `@${creditedTo.referral_handle}` : (direct?.affiliate_id ?? undefined),
          commission: direct ? formatMoney(amountOf(direct), direct.currency || currency) : undefined,
          none: direct
            ? undefined
            : partner
              ? t("partnerFlows.orders.testNoCommission", { reason: reasonLabel(t, res.reason ?? null) || "—" }, "No commission was created ({{reason}}).")
              : t("partnerFlows.orders.testNoPartner", undefined, "No partner picked, so no commission was created."),
        });
        notify(t("partnerFlows.orders.testRecorded", undefined, "Test order recorded."));
      } catch (err) {
        notify(err instanceof Error && err.message ? err.message : t("console.testOrderFailed", undefined, "Couldn't record the test order."), "error");
      }
    });
  };

  return (
    <form className="ofp-form" onSubmit={submit} data-testid="test-order-form">
      <p className="ofp-hint" style={{ margin: 0 }}>
        {t(
          "partnerFlows.orders.testScope",
          undefined,
          "This checks your commission rules only. To check your website and store too, open a partner link and make a test purchase.",
        )}
      </p>
      <div className="ofp-form-row">
        <div className="of-field">
          <label className="of-label" htmlFor={fid("partner")}>
            {t("partnerFlows.orders.testPartner", undefined, "Partner (optional)")}
          </label>
          <select id={fid("partner")} className="of-select" value={effectivePartnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">{t("partnerFlows.noPartner", undefined, "No partner")}</option>
            {partnerList.map((p) => (
              <option key={p.id} value={p.id}>
                {p.display_name} (@{p.referral_handle})
              </option>
            ))}
          </select>
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={fid("amount")}>
            {t("console.orderAmountLabel", { currency }, "Order amount ({{currency}})")}
          </label>
          <CurrencyAmountInput id={fid("amount")} valueMinor={amountMinor} currency={currency} minMinor={1} onChangeMinor={setAmountMinor} />
        </div>
        <button type="submit" className="of-btn of-btn-primary of-btn-sm" style={{ height: 38 }} disabled={isLocked("record-test-order")}>
          {t("console.recordTestOrder", undefined, "Record test order")}
        </button>
      </div>
      {partnerList.length === 0 && (
        <div className="ofp-result" data-testid="test-order-no-partners">
          <span>
            {t(
              "partnerFlows.orders.noTestPartners",
              undefined,
              "No partners in test mode yet. We'll add a test partner with this order, so you can see the commission.",
            )}
          </span>
        </div>
      )}
      {result && (
        <div className="ofp-result" role="status" data-testid="test-order-result">
          {result.commission ? (
            <span>
              {t("partnerFlows.orders.testCommission", { amount: result.commission, partner: result.partner ?? "" }, "Commission: {{amount}} for {{partner}}.")}
            </span>
          ) : (
            <span>{result.none}</span>
          )}
          {result.orderId && (
            <button type="button" className="ofp-linkish" style={{ alignSelf: "flex-start" }} onClick={() => onOpenOrder(result.orderId!)}>
              {t("partnerFlows.orders.viewOrder", undefined, "View order")}
            </button>
          )}
        </div>
      )}
    </form>
  );
}
