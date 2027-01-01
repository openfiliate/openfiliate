import React, { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  formatLocalizedMoney,
  getCurrencyInputStep,
  getCurrencyMinorExponent,
  hasRolePermission,
  majorInputToMinorUnits,
  minorToMajorInputString,
  type OrgRole,
  type RbacPermission,
} from "@openfiliate/core";
import { Calendar, CheckCircle2, Clock, ShieldAlert, X, XCircle } from "lucide-react";

// ============================================================================
// 1. 6-Role Workspace RBAC Helper & Hook (`FE-09`, `FE-10`)
// ============================================================================

const VALID_ORG_ROLES: readonly OrgRole[] = [
  "owner",
  "admin",
  "partner_manager",
  "finance",
  "developer",
  "viewer",
];

export function normalizeOrgRole(rawRole?: string | null): OrgRole {
  const clean = (rawRole ?? "").trim().toLowerCase() as OrgRole;
  return VALID_ORG_ROLES.includes(clean) ? clean : "viewer";
}

export interface WorkspaceRbacCapabilities {
  role: OrgRole;
  isOwner: boolean;
  isAdminOrOwner: boolean;
  isReadOnlyViewer: boolean;
  /** Has access to some of the workspace's programs only: no billing, team, workspace settings or new programs. */
  isLimited: boolean;
  /** Adding programs is for people with access to all of them. */
  canCreatePrograms: boolean;
  can: (permission: RbacPermission) => boolean;
  canReadPrograms: boolean;
  canWritePrograms: boolean;
  canReadAffiliates: boolean;
  canWriteAffiliates: boolean;
  canWriteCoupons: boolean;
  canReadConversions: boolean;
  canWriteConversions: boolean;
  canReadLedger: boolean;
  canExecutePayouts: boolean;
  canWriteDevelopers: boolean;
  canReadWebhooks: boolean;
  canWriteWebhooks: boolean;
  canManageApiKeys: boolean;
  canManageDomains: boolean;
  canReadBilling: boolean;
  canWriteBilling: boolean;
  canManageTeam: boolean;
  canReadAudit: boolean;
}

/** What a teammate with access to some programs can't do, whatever their role (the server refuses it as well). */
const WHOLE_WORKSPACE_ONLY: ReadonlySet<RbacPermission> = new Set(["team:manage", "billing:write", "domains:write"]);

export function getWorkspaceRbac(rawRole?: string | null, isLimited = false): WorkspaceRbacCapabilities {
  const role = normalizeOrgRole(rawRole);
  const can = (permission: RbacPermission) => hasRolePermission(role, permission) && !(isLimited && WHOLE_WORKSPACE_ONLY.has(permission));
  return {
    role,
    isOwner: role === "owner",
    isAdminOrOwner: role === "owner" || role === "admin",
    isReadOnlyViewer: role === "viewer",
    isLimited,
    canCreatePrograms: can("programs:write") && !isLimited,
    can,
    canReadPrograms: can("programs:read"),
    canWritePrograms: can("programs:write"),
    canReadAffiliates: can("affiliates:read"),
    canWriteAffiliates: can("affiliates:write"),
    canWriteCoupons: can("coupons:write"),
    canReadConversions: can("conversions:read"),
    canWriteConversions: can("conversions:write"),
    canReadLedger: can("ledger:read"),
    canExecutePayouts: can("payouts:execute"),
    canWriteDevelopers: can("developers:write"),
    canReadWebhooks: can("developers:write"),
    canWriteWebhooks: can("developers:write"),
    canManageApiKeys: can("developers:write"),
    canManageDomains: can("domains:write"),
    canReadBilling: !isLimited && (can("billing:write") || role === "admin"),
    canWriteBilling: can("billing:write"),
    canManageTeam: can("team:manage"),
    canReadAudit: can("team:manage") || can("developers:write") || role === "finance",
  };
}

const LimitedAccessContext = createContext(false);

/** Everything inside treats the signed-in person as having access to some programs only. */
export function WorkspaceAccess({ limited, children }: { limited: boolean; children: React.ReactNode }) {
  return <LimitedAccessContext.Provider value={limited}>{children}</LimitedAccessContext.Provider>;
}

export function useWorkspaceRbac(rawRole?: string | null, limited?: boolean): WorkspaceRbacCapabilities {
  const inherited = useContext(LimitedAccessContext);
  const isLimited = limited ?? inherited;
  return useMemo(() => getWorkspaceRbac(rawRole, isLimited), [rawRole, isLimited]);
}

// ============================================================================
// 2. Synchronous Action Mutex & CSPRNG Idempotency Keys (`FE-12`)
// ============================================================================

export function createIdempotencyKey(prefix = "idem"): string {
  const cleanPrefix = prefix.replace(/[^a-zA-Z0-9_-]/g, "") || "idem";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${cleanPrefix}_${crypto.randomUUID()}`;
  }
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${cleanPrefix}_${hex}`;
  }
  return `${cleanPrefix}_${Date.now().toString(36)}`;
}

export function useActionLock() {
  const activeSetRef = useRef<Set<string>>(new Set());
  const [, bumpRender] = useState(0);

  const isLocked = useCallback((key = "default"): boolean => {
    return activeSetRef.current.has(key);
  }, []);

  const runLocked = useCallback(async <T,>(key: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (activeSetRef.current.has(key)) return undefined;
    activeSetRef.current.add(key);
    bumpRender((n) => n + 1);
    try {
      return await fn();
    } finally {
      activeSetRef.current.delete(key);
      bumpRender((n) => n + 1);
    }
  }, []);

  return { isLocked, runLocked };
}

// ============================================================================
// 3. Multi-Exponent Currency & Basis-Point Inputs (`FE-15`, `FE-17`, `FE-18`)
// ============================================================================

export interface CurrencyAmountInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "step"> {
  valueMinor: number;
  currency: string;
  onChangeMinor: (nextMinor: number) => void;
  minMinor?: number;
  maxMinor?: number;
}

export function CurrencyAmountInput({
  valueMinor,
  currency,
  onChangeMinor,
  minMinor = 0,
  maxMinor,
  onBlur,
  onFocus,
  className = "of-input",
  ...rest
}: CurrencyAmountInputProps) {
  const normCurrency = (currency || "USD").trim().toUpperCase();
  const step = getCurrencyInputStep(normCurrency);
  const exp = getCurrencyMinorExponent(normCurrency);
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string>(() => minorToMajorInputString(valueMinor, normCurrency));

  useEffect(() => {
    if (!focused) {
      setDraft(minorToMajorInputString(valueMinor, normCurrency));
    }
  }, [valueMinor, normCurrency, focused]);

  return (
    <input
      {...rest}
      type="number"
      inputMode={exp === 0 ? "numeric" : "decimal"}
      step={step}
      min={minMinor !== undefined ? minorToMajorInputString(minMinor, normCurrency) : undefined}
      max={maxMinor !== undefined ? minorToMajorInputString(maxMinor, normCurrency) : undefined}
      className={className}
      value={draft}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = (e.target as unknown as { value: string }).value;
        setDraft(raw);
        if (raw.trim() === "" || raw.trim() === "-") {
          onChangeMinor(Math.max(minMinor, 0));
          return;
        }
        let parsed = majorInputToMinorUnits(raw, normCurrency);
        if (minMinor !== undefined && parsed < minMinor) parsed = minMinor;
        if (maxMinor !== undefined && parsed > maxMinor) parsed = maxMinor;
        onChangeMinor(parsed);
      }}
      onBlur={(e) => {
        setFocused(false);
        setDraft(minorToMajorInputString(valueMinor, normCurrency));
        onBlur?.(e);
      }}
    />
  );
}

export interface PercentBpsInputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "type" | "step"> {
  valueBps: number;
  onChangeBps: (nextBps: number) => void;
  minBps?: number;
  maxBps?: number;
}

function bpsToPercentString(bps: number): string {
  if (!Number.isFinite(bps)) return "0";
  const pct = Math.round(bps) / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/\.?0+$/, "");
}

export function PercentBpsInput({
  valueBps,
  onChangeBps,
  minBps = 0,
  maxBps = 10_000,
  onBlur,
  onFocus,
  className = "of-input",
  ...rest
}: PercentBpsInputProps) {
  const [focused, setFocused] = useState(false);
  const [draft, setDraft] = useState<string>(() => bpsToPercentString(valueBps));

  useEffect(() => {
    if (!focused) {
      setDraft(bpsToPercentString(valueBps));
    }
  }, [valueBps, focused]);

  return (
    <input
      {...rest}
      type="number"
      inputMode="decimal"
      step="0.01"
      min={bpsToPercentString(minBps)}
      max={bpsToPercentString(maxBps)}
      className={className}
      value={draft}
      onFocus={(e) => {
        setFocused(true);
        onFocus?.(e);
      }}
      onChange={(e) => {
        const raw = (e.target as unknown as { value: string }).value;
        setDraft(raw);
        const num = Number(raw);
        if (!Number.isFinite(num)) {
          onChangeBps(minBps);
          return;
        }
        const clamped = Math.min(maxBps, Math.max(minBps, Math.round(num * 100)));
        onChangeBps(clamped);
      }}
      onBlur={(e) => {
        setFocused(false);
        setDraft(bpsToPercentString(valueBps));
        onBlur?.(e);
      }}
    />
  );
}

// ============================================================================
// 4. Accessible ModalDialog & SlideOverDrawer (`FE-22`, `4.4.1`)
// ============================================================================

interface FocusableOverlayHost {
  window?: {
    addEventListener: (type: string, fn: (e: unknown) => void) => void;
    removeEventListener: (type: string, fn: (e: unknown) => void) => void;
  };
  document?: {
    activeElement?: unknown;
    body?: { style: { overflow: string } };
  };
}

// Exported for tests. The effect depends on `open` (and the stable ref) only:
// parents usually pass an inline `onClose`, whose identity changes on every
// render. Depending on it re-ran the effect on each keystroke, and the cleanup
// sent focus back to the opener, so typing in a dialog field lost focus.
export function useAccessibleDialogEffects(
  open: boolean,
  onClose: () => void,
  containerRef: React.RefObject<HTMLDivElement | null>,
) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const g = globalThis as unknown as FocusableOverlayHost;
    const prevActive = g.document?.activeElement as { focus?: () => void } | null;
    const prevOverflow = g.document?.body?.style.overflow ?? "";
    if (g.document?.body) {
      g.document.body.style.overflow = "hidden";
    }

    const focusTimer = setTimeout(() => {
      const root = containerRef.current as unknown as {
        querySelectorAll?: (sel: string) => ArrayLike<{ focus?: () => void }>;
        focus?: () => void;
      } | null;
      if (!root) return;
      const focusables = root.querySelectorAll?.(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      );
      if (focusables && focusables.length > 0) {
        focusables[0]?.focus?.();
      } else {
        root.focus?.();
      }
    }, 15);

    const onKeyDown = (rawEv: unknown) => {
      const ev = rawEv as {
        key?: string;
        shiftKey?: boolean;
        preventDefault?: () => void;
      };
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        onCloseRef.current();
        return;
      }
      if (ev.key === "Tab") {
        const root = containerRef.current as unknown as {
          querySelectorAll?: (sel: string) => ArrayLike<{ focus?: () => void }>;
        } | null;
        if (!root?.querySelectorAll) return;
        const nodes = Array.from(
          root.querySelectorAll(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (nodes.length === 0) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const active = g.document?.activeElement;
        if (ev.shiftKey && active === first) {
          ev.preventDefault?.();
          last?.focus?.();
        } else if (!ev.shiftKey && active === last) {
          ev.preventDefault?.();
          first?.focus?.();
        }
      }
    };

    g.window?.addEventListener("keydown", onKeyDown);
    return () => {
      clearTimeout(focusTimer);
      g.window?.removeEventListener("keydown", onKeyDown);
      if (g.document?.body) {
        g.document.body.style.overflow = prevOverflow;
      }
      prevActive?.focus?.();
    };
  }, [open, containerRef]);
}

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  maxWidth?: number;
  footer?: React.ReactNode;
  closeLabel?: string;
  dataTestId?: string;
  children: React.ReactNode;
}

export function ModalDialog({
  open,
  onClose,
  title,
  subtitle,
  maxWidth = 540,
  footer,
  closeLabel = "Close dialog",
  dataTestId,
  children,
}: ModalDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useAccessibleDialogEffects(open, onClose, dialogRef);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 90,
        background: "rgba(25, 25, 24, 0.46)",
        backdropFilter: "blur(5px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
        overflowY: "auto",
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={dataTestId}
        className="of-card of-card-white of-stack"
        onClick={(e) => e.stopPropagation()}
        style={{
          width: "100%",
          maxWidth,
          maxHeight: "calc(100vh - 36px)",
          overflowY: "auto",
          borderRadius: 22,
          padding: 22,
          gap: 16,
          boxShadow: "0 24px 64px rgba(0, 0, 0, 0.22)",
        }}
      >
        <div className="of-row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "nowrap" }}>
          <div className="of-stack" style={{ gap: 3, minWidth: 0 }}>
            <h3 id={titleId} style={{ margin: 0, fontSize: 18 }}>
              {title}
            </h3>
            {subtitle && (
              <div className="of-muted" style={{ fontSize: 13 }}>
                {subtitle}
              </div>
            )}
          </div>
          <button
            type="button"
            className="of-btn of-btn-sm"
            aria-label={closeLabel}
            onClick={onClose}
            style={{ flexShrink: 0 }}
          >
            <X size={14} />
          </button>
        </div>
        <div className="of-stack" style={{ gap: 14 }}>
          {children}
        </div>
        {footer && (
          <div
            className="of-row"
            style={{
              justifyContent: "flex-end",
              gap: 8,
              paddingTop: 12,
              borderTop: "1px solid var(--border, rgba(41,41,41,0.1))",
              flexWrap: "wrap",
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export interface SlideOverDrawerProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  headerActions?: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
  closeLabel?: string;
  dataTestId?: string;
  children: React.ReactNode;
}

export function SlideOverDrawer({
  open,
  onClose,
  title,
  subtitle,
  headerActions,
  footer,
  width = 680,
  closeLabel = "Close drawer",
  dataTestId,
  children,
}: SlideOverDrawerProps) {
  const titleId = useId();
  const drawerRef = useRef<HTMLDivElement | null>(null);
  useAccessibleDialogEffects(open, onClose, drawerRef);

  if (!open) return null;

  return (
    <div
      role="presentation"
      onClick={onClose}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 95,
        background: "rgba(25, 25, 24, 0.44)",
        backdropFilter: "blur(4px)",
        display: "flex",
        justifyContent: "flex-end",
      }}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={dataTestId}
        onClick={(e) => e.stopPropagation()}
        style={{
          width,
          maxWidth: "100vw",
          height: "100%",
          background: "var(--bg-warm, #fcfcf8)",
          borderInlineStart: "1px solid var(--border, rgba(41,41,41,0.14))",
          boxShadow: "-16px 0 48px rgba(0, 0, 0, 0.16)",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "18px 22px",
            borderBottom: "1px solid var(--border, rgba(41,41,41,0.12))",
            background: "var(--surface-white, #ffffff)",
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div className="of-stack" style={{ gap: 4, minWidth: 0, flex: 1 }}>
            <h2 id={titleId} style={{ margin: 0, fontSize: 20, lineHeight: 1.25 }}>
              {title}
            </h2>
            {subtitle && (
              <div className="of-muted" style={{ fontSize: 13 }}>
                {subtitle}
              </div>
            )}
          </div>
          <div className="of-row" style={{ gap: 8 }}>
            {headerActions}
            <button
              type="button"
              className="of-btn of-btn-sm"
              aria-label={closeLabel}
              onClick={onClose}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div
          className="of-stack"
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "18px 22px 24px",
            gap: 16,
          }}
        >
          {children}
        </div>

        {footer && (
          <div
            className="of-row"
            style={{
              padding: "14px 22px",
              borderTop: "1px solid var(--border, rgba(41,41,41,0.12))",
              background: "var(--surface-white, #ffffff)",
              justifyContent: "space-between",
              gap: 10,
              flexWrap: "wrap",
            }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// 5. Standardized Lifecycle Status Badge (`4.4.3`)
// ============================================================================

export type StatusTone = "ok" | "warn" | "err" | "brand" | "neutral";

export function classifyLifecycleStatusTone(rawStatus?: string | null): StatusTone {
  const s = (rawStatus ?? "").trim().toLowerCase();
  if (
    s === "active" ||
    s === "approved" ||
    s === "payable" ||
    s === "settled" ||
    s === "completed" ||
    s === "paid" ||
    s === "verified" ||
    s === "delivered" ||
    s === "processed" ||
    s === "operational" ||
    s === "funded"
  ) {
    return "ok";
  }
  if (
    s === "pending" ||
    s === "pending_hold" ||
    s === "pending_review" ||
    s === "in_review" ||
    s === "processing" ||
    s === "locked" ||
    s === "sent" ||
    s === "disbursing" ||
    s === "trialing" ||
    s === "awaiting_funding" ||
    s === "unfunded" ||
    s === "partially_refunded"
  ) {
    return "brand";
  }
  if (
    s === "flagged_hold" ||
    s === "held_missing_tax" ||
    s === "needs_review" ||
    s === "past_due" ||
    s === "paused" ||
    s === "paused_failing" ||
    s === "degraded" ||
    s === "revision_requested" ||
    s === "unsubmitted"
  ) {
    return "warn";
  }
  if (
    s === "clawed_back" ||
    s === "voided" ||
    s === "refunded" ||
    s === "disputed" ||
    s === "rejected" ||
    s === "banned_fraud" ||
    s === "failed" ||
    s === "failed_unlocked" ||
    s === "bounced" ||
    s === "canceled" ||
    s === "suspended" ||
    s === "expired"
  ) {
    return "err";
  }
  return "neutral";
}

/**
 * Optional localization for status labels: either a map keyed by the raw lowercase
 * status (e.g. `{ pending_hold: "En attente" }`) or a translator function that returns
 * a label (or `undefined` to fall back to the English default).
 */
export type StatusLabelTranslator =
  | Record<string, string>
  | ((rawStatus: string, englishLabel: string) => string | undefined | null);

let defaultStatusLabelTranslator: StatusLabelTranslator | undefined;

/**
 * Sets the app-wide translator used when a call site passes no `labels` (one per app, set from the
 * active language). Returns the previous translator.
 */
export function setDefaultStatusLabelTranslator(next: StatusLabelTranslator | undefined): StatusLabelTranslator | undefined {
  const prev = defaultStatusLabelTranslator;
  defaultStatusLabelTranslator = next;
  return prev;
}

export function humanizeStatusLabel(rawStatus?: string | null, labelsArg?: StatusLabelTranslator): string {
  const s = (rawStatus ?? "").trim();
  if (!s) return "—";
  const lower = s.toLowerCase();
  const english = humanizeStatusLabelEnglish(lower);
  const labels = labelsArg ?? defaultStatusLabelTranslator;
  if (labels) {
    const localized = typeof labels === "function" ? labels(lower, english) : labels[lower];
    if (localized) return localized;
  }
  return english;
}

function humanizeStatusLabelEnglish(lower: string): string {
  const knownMap: Record<string, string> = {
    pending_hold: "Pending Hold",
    flagged_hold: "Flagged Review",
    clawed_back: "Clawed Back",
    partially_refunded: "Partial Refund",
    banned_fraud: "Banned (Fraud)",
    held_missing_tax: "Held (Missing Tax)",
    awaiting_funding: "Awaiting Funding",
    failed_unlocked: "Failed (Unlocked)",
    paused_failing: "Paused (Failing)",
    pending_review: "Pending Review",
    past_due: "Past Due",
  };
  if (knownMap[lower]) return knownMap[lower]!;
  return lower.replace(/_/g, " ").replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
}

export interface StatusBadgeProps {
  status?: string | null;
  label?: React.ReactNode;
  /** Optional localized labels for raw statuses (map or translator); ignored when `label` is set. */
  labels?: StatusLabelTranslator;
  showIcon?: boolean;
  style?: React.CSSProperties;
}

export function StatusBadge({ status, label, labels, showIcon = false, style }: StatusBadgeProps) {
  const tone = classifyLifecycleStatusTone(status);
  const cls =
    tone === "ok"
      ? "of-badge of-badge-ok"
      : tone === "warn"
        ? "of-badge of-badge-warn"
        : tone === "err"
          ? "of-badge of-badge-err"
          : tone === "brand"
            ? "of-badge of-badge-brand"
            : "of-badge";

  return (
    <span className={cls} data-status={(status ?? "").toLowerCase()} style={style}>
      {showIcon &&
        (tone === "ok" ? (
          <CheckCircle2 size={11} />
        ) : tone === "warn" ? (
          <ShieldAlert size={11} />
        ) : tone === "err" ? (
          <XCircle size={11} />
        ) : (
          <Clock size={11} />
        ))}
      {label ?? humanizeStatusLabel(status, labels)}
    </span>
  );
}

// ============================================================================
// 6. Date-Range Selector Pill & SVG TrendAreaChart (`4.4.2`)
// ============================================================================

export type DateRangePreset = "7d" | "30d" | "90d" | "mtd" | "ytd" | "all";

export interface ResolvedDateRangeBounds {
  preset: DateRangePreset;
  fromMs?: number;
  toMs?: number;
  bucket: "day" | "week" | "month";
}

export function resolveDateRangeBounds(
  preset: DateRangePreset,
  nowMs = Date.now(),
): ResolvedDateRangeBounds {
  const now = new Date(nowMs);
  const DAY = 86_400_000;
  switch (preset) {
    case "7d":
      return { preset, fromMs: nowMs - 7 * DAY, toMs: nowMs, bucket: "day" };
    case "30d":
      return { preset, fromMs: nowMs - 30 * DAY, toMs: nowMs, bucket: "day" };
    case "90d":
      return { preset, fromMs: nowMs - 90 * DAY, toMs: nowMs, bucket: "day" };
    case "mtd": {
      const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
      return { preset, fromMs: monthStart, toMs: nowMs, bucket: "day" };
    }
    case "ytd": {
      const yearStart = Date.UTC(now.getUTCFullYear(), 0, 1);
      const spanDays = (nowMs - yearStart) / DAY;
      return {
        preset,
        fromMs: yearStart,
        toMs: nowMs,
        bucket: spanDays > 95 ? "week" : "day",
      };
    }
    case "all":
    default:
      return { preset: "all", bucket: "month" };
  }
}

export interface DateRangePickerPillProps {
  value: DateRangePreset;
  onChange: (next: DateRangePreset) => void;
  labels?: Partial<Record<DateRangePreset, string>>;
}

const DEFAULT_RANGE_LABELS: Record<DateRangePreset, string> = {
  "7d": "7D",
  "30d": "30D",
  "90d": "90D",
  mtd: "MTD",
  ytd: "YTD",
  all: "All Time",
};

export function DateRangePickerPill({ value, onChange, labels }: DateRangePickerPillProps) {
  const presets: DateRangePreset[] = ["7d", "30d", "90d", "mtd", "ytd", "all"];
  return (
    <div
      role="group"
      aria-label="Date range"
      data-testid="date-range-picker"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 3,
        padding: 3,
        borderRadius: 999,
        background: "var(--surface, #f4f4ee)",
        border: "1px solid var(--border, rgba(41,41,41,0.12))",
        flexWrap: "wrap",
      }}
    >
      <span
        style={{
          display: "inline-flex",
          alignItems: "center",
          paddingInlineStart: 8,
          paddingInlineEnd: 4,
          color: "var(--muted, #686862)",
        }}
      >
        <Calendar size={13} />
      </span>
      {presets.map((preset) => {
        const active = value === preset;
        return (
          <button
            key={preset}
            type="button"
            data-range-preset={preset}
            aria-pressed={active}
            onClick={() => onChange(preset)}
            style={{
              border: "none",
              cursor: "pointer",
              borderRadius: 999,
              padding: "5px 11px",
              fontSize: 12,
              fontWeight: active ? 700 : 500,
              background: active ? "var(--surface-white, #ffffff)" : "transparent",
              color: active ? "var(--text, #292929)" : "var(--muted, #686862)",
              boxShadow: active ? "0 1px 3px rgba(0,0,0,0.08)" : "none",
              transition: "background 0.14s ease",
            }}
          >
            {labels?.[preset] ?? DEFAULT_RANGE_LABELS[preset]}
          </button>
        );
      })}
    </div>
  );
}

export type TrendChartMetric = "revenueMinor" | "commissionsMinor" | "clicks" | "conversions";

export interface TrendSeriesPoint {
  bucketStartMs: number;
  label: string;
  clicks: number;
  conversions: number;
  revenueMinor: number;
  commissionsMinor: number;
}

export interface TrendAreaChartProps {
  series: TrendSeriesPoint[];
  metric: TrendChartMetric;
  onMetricChange?: (metric: TrendChartMetric) => void;
  currency?: string;
  locale?: string;
  brandColor?: string;
  height?: number;
  metricLabels?: Partial<Record<TrendChartMetric, string>>;
  emptyLabel?: string;
}

const DEFAULT_METRIC_LABELS: Record<TrendChartMetric, string> = {
  revenueMinor: "Attributed Revenue",
  commissionsMinor: "Commissions",
  conversions: "Conversions",
  clicks: "Clicks",
};

/** "Dec 2" under the chart; with `full`, the year too, and both ends of a week. Buckets are whole UTC days, weeks or months. */
export function trendBucketLabel(series: readonly TrendSeriesPoint[], idx: number, locale: string, full = false): string {
  const point = series[idx];
  if (!point) return "";
  const at = (ms: number, options: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(ms);
    } catch {
      return point.label;
    }
  };
  if (/^\d{4}-\d{2}$/.test(point.label)) return at(point.bucketStartMs, { month: full ? "long" : "short", year: "numeric" });
  const day = at(point.bucketStartMs, full ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" });
  const next = series[idx + 1] ?? series[idx - 1];
  const days = next ? Math.round(Math.abs(next.bucketStartMs - point.bucketStartMs) / 86_400_000) : 1;
  return full && days === 7 ? `${day} – ${at(point.bucketStartMs + 6 * 86_400_000, { day: "numeric", month: "short", year: "numeric" })}` : day;
}

export function TrendAreaChart({
  series,
  metric,
  onMetricChange,
  currency = "USD",
  locale = "en",
  brandColor = "#5b6f00",
  height = 220,
  metricLabels,
  emptyLabel = "No activity recorded in this window yet.",
}: TrendAreaChartProps) {
  const gradId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const safeSeries: TrendSeriesPoint[] = useMemo(() => {
    if (Array.isArray(series) && series.length > 0) return series;
    const now = Date.now();
    return Array.from({ length: 7 }, (_, idx) => {
      const ts = now - (6 - idx) * 86_400_000;
      return {
        bucketStartMs: ts,
        label: new Date(ts).toISOString().slice(5, 10),
        clicks: 0,
        conversions: 0,
        revenueMinor: 0,
        commissionsMinor: 0,
      };
    });
  }, [series]);

  const formatMetricVal = useCallback(
    (val: number) => {
      if (metric === "revenueMinor" || metric === "commissionsMinor") {
        return formatLocalizedMoney(val, currency, locale);
      }
      try {
        return new Intl.NumberFormat(locale).format(Math.round(val));
      } catch {
        return String(Math.round(val));
      }
    },
    [metric, currency, locale],
  );

  const values = safeSeries.map((pt) => Number(pt[metric] ?? 0));
  const maxVal = Math.max(0, ...values);
  const totalVal = values.reduce((acc, v) => acc + v, 0);

  // Drawn at the size it is shown, so it fills its card and text stays readable on a phone.
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [vbWidth, setVbWidth] = useState(760);
  useEffect(() => {
    const el = frameRef.current as unknown as { clientWidth: number } | null;
    if (!el) return;
    const fit = () => setVbWidth((w) => (el.clientWidth > 0 ? Math.max(240, el.clientWidth) : w));
    fit();
    const Observer = (globalThis as { ResizeObserver?: new (cb: () => void) => { observe(target: unknown): void; disconnect(): void } }).ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const vbHeight = height;
  const padLeft = 14;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 30;
  const plotW = vbWidth - padLeft - padRight;
  const plotH = vbHeight - padTop - padBottom;

  const coords = safeSeries.map((pt, idx) => {
    const x =
      safeSeries.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (safeSeries.length - 1)) * plotW;
    const ratio = maxVal > 0 ? Math.max(0, Number(pt[metric] ?? 0)) / maxVal : 0;
    const y = padTop + plotH - ratio * (plotH - 8);
    return { x, y, pt, val: Number(pt[metric] ?? 0) };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(" ");
  const baselineY = padTop + plotH;
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${baselineY.toFixed(1)} L ${coords[0]!.x.toFixed(1)} ${baselineY.toFixed(1)} Z`
      : "";

  const activePoint = hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx]! : coords[coords.length - 1];
  const xTickIndices = useMemo(() => {
    const len = coords.length;
    if (len <= 7) return coords.map((_, i) => i);
    const step = Math.max(1, Math.floor((len - 1) / 5));
    const idxs: number[] = [];
    for (let i = 0; i < len; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== len - 1) {
      // The last date always shows; the one before it gives way when they would touch.
      if (len - 1 - idxs[idxs.length - 1]! < step / 2 + 1) idxs.pop();
      idxs.push(len - 1);
    }
    return idxs;
  }, [coords]);

  const metricsOrder: TrendChartMetric[] = ["revenueMinor", "commissionsMinor", "conversions", "clicks"];

  return (
    <div className="of-stack" data-testid="trend-area-chart" style={{ gap: 12 }}>
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <div className="of-row" style={{ gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong style={{ fontSize: 22, letterSpacing: "-0.02em" }}>
            {formatMetricVal(hoverIdx !== null && activePoint ? activePoint.val : totalVal)}
          </strong>
          <span className="of-muted" style={{ fontSize: 12.5 }}>
            {hoverIdx !== null && activePoint
              ? trendBucketLabel(safeSeries, hoverIdx, locale, true)
              : `${metricLabels?.[metric] ?? DEFAULT_METRIC_LABELS[metric]}`}
          </span>
        </div>

        {onMetricChange && (
          <div className="of-row" style={{ gap: 4, flexWrap: "wrap" }}>
            {metricsOrder.map((m) => {
              const selected = m === metric;
              return (
                <button
                  key={m}
                  type="button"
                  data-chart-metric={m}
                  aria-pressed={selected}
                  className={`of-btn of-btn-sm ${selected ? "of-btn-primary" : ""}`}
                  onClick={() => onMetricChange(m)}
                >
                  {metricLabels?.[m] ?? DEFAULT_METRIC_LABELS[m]}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div ref={frameRef} style={{ position: "relative", width: "100%" }}>
        <svg
          viewBox={`0 0 ${vbWidth} ${vbHeight}`}
          role="img"
          aria-label={`${metricLabels?.[metric] ?? DEFAULT_METRIC_LABELS[metric]}: ${formatMetricVal(totalVal)}`}
          style={{ width: "100%", height, display: "block", overflow: "visible" }}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={`of-trend-grad-${gradId}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={brandColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={brandColor} stopOpacity="0.02" />
            </linearGradient>
          </defs>

          {[0, 0.5, 1].map((frac) => {
            const gy = padTop + plotH - frac * (plotH - 8);
            return (
              <line
                key={frac}
                x1={padLeft}
                y1={gy}
                x2={vbWidth - padRight}
                y2={gy}
                stroke="rgba(41, 41, 41, 0.08)"
                strokeDasharray={frac === 0 ? undefined : "4 4"}
              />
            );
          })}

          {areaPath && <path d={areaPath} fill={`url(#of-trend-grad-${gradId})`} />}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke={brandColor}
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {coords.map((c, idx) => {
            const isHovered = hoverIdx === idx;
            const sliceW = coords.length > 1 ? plotW / (coords.length - 1) : plotW;
            return (
              <g key={`${c.pt.bucketStartMs}-${idx}`}>
                {isHovered && (
                  <line
                    x1={c.x}
                    y1={padTop}
                    x2={c.x}
                    y2={baselineY}
                    stroke={brandColor}
                    strokeOpacity="0.35"
                    strokeDasharray="3 3"
                  />
                )}
                {(isHovered || coords.length <= 14 || idx === coords.length - 1) && (
                  <circle
                    cx={c.x}
                    cy={c.y}
                    r={isHovered ? 5 : 3}
                    fill={isHovered ? brandColor : "#ffffff"}
                    stroke={brandColor}
                    strokeWidth={2}
                  />
                )}
                <rect
                  x={Math.max(0, c.x - sliceW / 2)}
                  y={padTop}
                  width={sliceW}
                  height={plotH}
                  fill="transparent"
                  style={{ cursor: "crosshair" }}
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              </g>
            );
          })}

          {xTickIndices.map((idx) => {
            const c = coords[idx];
            if (!c) return null;
            const anchor = idx === 0 ? "start" : idx === coords.length - 1 ? "end" : "middle";
            return (
              <text
                key={`lbl-${idx}`}
                x={c.x}
                y={vbHeight - 8}
                textAnchor={anchor}
                fill="var(--muted, #686862)"
                fontSize="11"
              >
                {trendBucketLabel(safeSeries, idx, locale)}
              </text>
            );
          })}
        </svg>

        {totalVal === 0 && (
          <div
            className="of-muted"
            style={{
              position: "absolute",
              insetInline: 0,
              top: "38%",
              textAlign: "center",
              fontSize: 12.5,
              pointerEvents: "none",
            }}
          >
            {emptyLabel}
          </div>
        )}
      </div>
    </div>
  );
}

type TabBox = { left: number; width: number };
/** The parts of a DOM element used below (this package is also type-checked without the DOM library). */
interface TabStripElement {
  scrollWidth: number;
  clientWidth: number;
  querySelector(selector: string): { getBoundingClientRect(): TabBox } | null;
  getBoundingClientRect(): TabBox;
  scrollBy(options: { left: number }): void;
}

/** Scrolls a sideways-scrolling tab strip (the phone menu) so its `.active` tab is in the middle. */
export function centerActiveTab(strip: TabStripElement | null): void {
  const active = strip?.querySelector(".active");
  if (!strip || !active || strip.scrollWidth <= strip.clientWidth) return;
  const s = strip.getBoundingClientRect();
  const a = active.getBoundingClientRect();
  strip.scrollBy({ left: a.left + a.width / 2 - (s.left + s.width / 2) });
}
