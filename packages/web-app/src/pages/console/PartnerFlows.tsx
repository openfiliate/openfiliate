import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import type { ColumnDef } from "@tanstack/react-table";
import { Copy, MoreHorizontal, PauseCircle, PlayCircle, Plus, UserPlus, X } from "lucide-react";
import {
  copyToClipboard,
  createIdempotencyKey,
  CurrencyAmountInput,
  ModalDialog,
  PercentBpsInput,
  SlideOverDrawer,
  StatusBadge,
  useActionLock,
} from "@openfiliate/ui";
import { DataTable, type CsvExportColumn, type DataTableLabels } from "../../components/DataTable";
import { apiFetch } from "../../lib/auth-client";
import { AppOfferFields, appStoreOf, EMPTY_APP_OFFERS, partnerShareUrl, type AppOfferValues } from "@openfiliate/ui";
import { formatMoney, getBootConfig, shortLinkUrl } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import { withoutOneShotSearch } from "../../route-constants";
import type { ProgramItem } from "./OverviewAndPrograms";
import { tableQueryState } from "./ConsoleShared";
import "./console-partners.css";

/**
 * Shared Partners & Orders flows: one "Add partner" drawer, one promo-code form and table, one bonus
 * form, one brief form, confirm-with-reason dialogs and the ⋮ row menu. The Partners page, its
 * sub-pages and the partner drawer all use these, so each task has exactly one form.
 * (Mirrored in the open-source app; keep both copies in sync.)
 */

type Translate = ReturnType<typeof useI18n>["t"];
export type FlowNotify = (msg: string, kind?: "info" | "error") => void;

/** The partner fields these flows need (structurally compatible with the drawer's partner row). */
export interface FlowPartner {
  id: string;
  display_name: string;
  email: string;
  referral_handle: string;
  /** The short link they share by default (from the partner list). */
  default_link_slug?: string | null;
  status: string;
}

export interface PromoCodeItem {
  id: string;
  code: string;
  status: string;
  affiliate_id: string;
  redeemed_count: number;
  buyer_discount_label: string | null;
  stripe_promotion_code_id?: string | null;
  shopify_discount_id?: string | null;
  /** 0 when the code's Shopify discount is switched off (code, partner or program not active). */
  shopify_synced_active?: number | null;
  /** Why switching the Shopify discount on/off last failed (retried automatically). */
  shopify_sync_error?: string | null;
  max_redemptions?: number | null;
  new_customers_only?: number | boolean | null;
  expires_at?: number | null;
  is_safelink?: number;
}

type QueryLike = { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown };

// ============================================================================
// Small helpers
// ============================================================================

/** A callback whose identity never changes but always calls the latest closure. */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  return useCallback((...args: A) => ref.current(...args), []);
}

/** Free-text page state in the URL search (`?q=maya`, `?order=cv_1`); empty removes the key. */
export function useSearchTextParam(key: string): [string, (next: string) => void] {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  const raw = search[key];
  const value = typeof raw === "string" ? raw : typeof raw === "number" ? String(raw) : "";
  const setValue = useStableCallback((next: string) => {
    void navigate({
      to: ".",
      search: ((prev: Record<string, unknown>) => ({ ...withoutOneShotSearch(prev), [key]: next ? next : undefined })) as never,
      replace: true,
      resetScroll: false,
    });
  });
  return [value, setValue];
}

/**
 * Search box text bound to `?<key>=`: typing updates instantly, the URL follows after a short pause,
 * and outside changes (a removed filter chip, Back) flow back into the box.
 */
export function useSearchTextState(key: string, delayMs = 250): [string, (next: string) => void] {
  const [param, setParam] = useSearchTextParam(key);
  const [draft, setDraft] = useState(param);
  const lastWritten = useRef(param);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (param !== lastWritten.current) {
      lastWritten.current = param;
      setDraft(param);
    }
  }, [param]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const update = useStableCallback((next: string) => {
    setDraft(next);
    if (timer.current) clearTimeout(timer.current);
    const commit = () => {
      lastWritten.current = next;
      setParam(next);
    };
    if (!next) commit();
    else timer.current = setTimeout(commit, delayMs);
  });
  return [draft, update];
}

/** Translated labels for every DataTable on these pages. */
export function useTableLabels(): DataTableLabels {
  const { t } = useI18n();
  return useMemo(
    () => ({
      exportCsvLabel: t("ux.exportCsv"),
      selectedSummary: (count: number) => t("ux.selectedCount", { count }),
      clearSelectionLabel: t("ux.clearSelection"),
      rowsPerPageLabel: t("ux.rowsPerPage"),
      rowsSummary: (shown: number, total: number) => t("ux.rowsOfTotal", { shown, total }),
      pageSummary: (page: number, total: number) => t("ux.pageOfTotal", { page, total }),
      prevLabel: t("ux.prevPage"),
      nextLabel: t("ux.nextPage"),
    }),
    [t],
  );
}

/** Copies text and tells the truth about whether it worked. */
export async function copyText(text: string, successMsg: string, notify: FlowNotify, t: Translate): Promise<void> {
  const ok = await copyToClipboard(text);
  if (ok) notify(successMsg);
  else notify(t("partnerFlows.copyFailed", { text }, "Couldn't copy automatically. Select and copy it yourself: {{text}}"), "error");
}

function randomSuffix(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return (buf[0]! % 1_679_616).toString(36).padStart(4, "0");
}

/**
 * Turns a name (or an email's local part) into a referral handle. Names with no Latin letters or
 * digits (e.g. 李明, Мария) would produce an empty handle, so fall back to "partner-xxxx".
 */
export function deriveReferralHandle(name: string, fallbackSuffix: string): string {
  const latin = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  return latin.length >= 2 ? latin.slice(0, 32) : `partner-${fallbackSuffix}`;
}

const EMAIL_RE = /^[^\s@<>(),;:]+@[^\s@<>(),;:]+\.[^\s@<>(),;:]+$/;

/** Splits pasted text (commas, semicolons, spaces or new lines) into unique valid emails + leftovers. */
export function parseEmailList(raw: string): { valid: string[]; invalid: string[] } {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const clean = part.trim().replace(/^<|>$/g, "");
    if (!clean) continue;
    if (!EMAIL_RE.test(clean)) {
      invalid.push(clean);
      continue;
    }
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    valid.push(clean);
  }
  return { valid, invalid };
}

/** "maya.lee+yt@example.com" → "Maya Lee". */
export function nameFromEmail(email: string): string {
  const local = (email.split("@")[0] ?? "").replace(/\+.*$/, "");
  const words = local.split(/[._-]+/).filter(Boolean);
  if (words.length === 0) return email;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

/** The number in a discount label ("20% off" → "20", "$10 off" → "10"), if any. */
export function discountNumber(label: string | null | undefined): string {
  const m = /(\d{1,3})(?:[.,]\d+)?/.exec(label ?? "");
  return m ? m[1]! : "";
}

/** Creator code from handle + discount (`maya` + "20% off" → `MAYA20`), skipping codes already taken. */
export function suggestPromoCode(handle: string, label: string | null | undefined, taken?: ReadonlySet<string>): string {
  const base = handle.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 18);
  let code = `${base}${discountNumber(label)}`.slice(0, 22);
  if (code.length < 3) code = `${code}CODE`;
  if (!taken?.has(code)) return code;
  for (let n = 2; n < 100; n++) {
    const next = `${code.slice(0, 21)}-${n}`;
    if (!taken.has(next)) return next;
  }
  return code;
}

/** The discount label most codes in this program already use (so a new code matches the program's offer). */
export function programDiscountLabel(codes: readonly PromoCodeItem[]): string {
  const counts = new Map<string, number>();
  for (const c of codes) {
    const label = (c.buyer_discount_label ?? "").trim();
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [label, count] of counts) {
    if (count > bestCount) {
      best = label;
      bestCount = count;
    }
  }
  return best;
}

/**
 * The link a partner shares: `https://brand.com/?via=handle`, or their short link (`slug`) when the landing
 * page is an app store page. Empty when the program has no landing page yet.
 */
export function referralLinkFor(landingUrl: string | null | undefined, handle: string, slug: string | null | undefined): string {
  if (!handle) return "";
  return partnerShareUrl({ landingUrl, handle, shortUrl: slug ? shortLinkUrl(slug) : null }) ?? "";
}

/**
 * Public vanity redirect that applies the code on the landing page. Short domains are shared between
 * workspaces, so the link names the program (`/c/<programId>/<CODE>`).
 */
export function vanityPromoUrl(programId: string | null | undefined, code: string): string {
  const origin = getBootConfig().shortLinkOrigin || (typeof window !== "undefined" ? window.location.origin : "");
  return programId
    ? `${origin}/c/${encodeURIComponent(programId)}/${encodeURIComponent(code)}`
    : `${origin}/c/${encodeURIComponent(code)}`;
}

/** Landing-page link with `?promo=CODE` (empty when the program has no landing page yet). */
export function autoApplyPromoUrl(landingUrl: string | null | undefined, code: string): string {
  const base = (landingUrl ?? "").trim();
  // An app store ignores `?promo=`: nothing would be applied.
  if (!base || appStoreOf(base)) return "";
  try {
    const u = new URL(base);
    u.searchParams.set("promo", code);
    return u.toString();
  } catch {
    return "";
  }
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

// ============================================================================
// Building blocks
// ============================================================================

/** "Advanced" disclosure for rarely used options. */
export function AdvancedOptions({
  children,
  label,
  defaultOpen,
  testId,
}: {
  children: React.ReactNode;
  label?: string;
  defaultOpen?: boolean;
  testId?: string;
}) {
  const { t } = useI18n();
  return (
    <details className="ofp-advanced" open={defaultOpen} data-testid={testId}>
      <summary>{label ?? t("partnerFlows.advanced", undefined, "Advanced")}</summary>
      <div className="ofp-advanced-body">{children}</div>
    </details>
  );
}

/** Positions a row "⋮" menu as a fixed popover so the scrollable table never clips it. */
export function positionRowMenu(e: React.SyntheticEvent<HTMLDetailsElement>) {
  const details = e.currentTarget;
  if (!details.open) return;
  document.querySelectorAll<HTMLDetailsElement>("details.of-row-menu[open]").forEach((d) => {
    if (d !== details) d.open = false;
  });
  const summary = details.querySelector("summary");
  const pop = details.querySelector<HTMLElement>(".of-row-menu-pop");
  if (!summary || !pop) return;
  const rect = summary.getBoundingClientRect();
  const popHeight = pop.offsetHeight || 220;
  const popWidth = pop.offsetWidth || 220;
  const openUp = rect.bottom + popHeight + 12 > window.innerHeight && rect.top > popHeight + 12;
  pop.style.position = "fixed";
  pop.style.top = `${openUp ? rect.top - popHeight - 6 : rect.bottom + 6}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - popWidth - 8, rect.right - popWidth))}px`;
  pop.style.right = "auto";
  pop.style.zIndex = "120";
  const close = (ev: Event) => {
    if (ev.type === "mousedown" && details.contains(ev.target as Node)) return;
    details.open = false;
    window.removeEventListener("mousedown", close, true);
    window.removeEventListener("scroll", close, true);
    window.removeEventListener("resize", close);
  };
  window.addEventListener("mousedown", close, true);
  window.addEventListener("scroll", close, true);
  window.addEventListener("resize", close);
}

export interface MenuAction {
  id: string;
  label: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  testId?: string;
}

/** The "⋮" menu: rare and destructive actions live here, never as loose buttons. */
export function KebabMenu({
  label,
  items,
  testId,
}: {
  label: string;
  items: Array<MenuAction | false | null | undefined | "">;
  testId?: string;
}) {
  const list = items.filter(Boolean) as MenuAction[];
  if (list.length === 0) return null;
  return (
    <details
      className="of-row-menu"
      onToggle={positionRowMenu}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape" && e.currentTarget.open) {
          e.nativeEvent.stopPropagation();
          e.currentTarget.open = false;
          e.currentTarget.querySelector("summary")?.focus();
        }
      }}
      data-testid={testId}
    >
      <summary className="of-btn of-btn-sm" aria-label={label} title={label}>
        <MoreHorizontal size={14} aria-hidden="true" />
      </summary>
      <div className="of-user-menu-pop of-row-menu-pop" role="menu">
        {list.map((it) => (
          <button
            key={it.id}
            type="button"
            role="menuitem"
            className={`of-user-menu-item${it.danger ? " of-menu-danger" : ""}`}
            disabled={it.disabled}
            data-testid={it.testId}
            onClick={(e) => {
              const details = e.currentTarget.closest("details");
              if (details) details.open = false;
              it.onSelect();
            }}
          >
            {it.label}
          </button>
        ))}
      </div>
    </details>
  );
}

export interface ConfirmRequest {
  title: string;
  body?: string;
  confirmLabel: string;
  danger?: boolean;
  /** Ask for a reason. Required reasons block the confirm button until filled. */
  reason?: { label: string; required?: boolean; placeholder?: string; initial?: string; hint?: string };
  onConfirm: (reason: string) => void | Promise<void>;
}

/**
 * Confirm (optionally with a reason). `inline` renders inside a drawer instead of stacking a second
 * modal, so Esc closes only the confirmation.
 */
export function ConfirmDialog({
  request,
  onClose,
  inline = false,
  testId,
}: {
  request: ConfirmRequest | null;
  onClose: () => void;
  inline?: boolean;
  testId?: string;
}) {
  const { t } = useI18n();
  const uid = useId();
  const [reason, setReason] = useState("");
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement | null>(null);
  const confirmRef = useRef<HTMLButtonElement | null>(null);
  const stableClose = useStableCallback(onClose);

  useEffect(() => {
    setReason(request?.reason?.initial ?? "");
    setShowError(false);
    setBusy(false);
    if (!request) return;
    const timer = setTimeout(() => {
      if (request.reason) reasonRef.current?.focus();
      else confirmRef.current?.focus();
    }, 40);
    return () => clearTimeout(timer);
  }, [request]);

  if (!request) return null;
  const formId = `${uid}-form`;
  const errorId = `${uid}-error`;
  const hintId = `${uid}-hint`;
  const missingReason = Boolean(request.reason?.required) && !reason.trim();
  // Labels like "Reason (shared with the partner, optional)" already say it: don't add "(optional)" twice.
  const optionalSuffix = t("partnerFlows.optionalSuffix", undefined, "(optional)");
  const optionalWord = optionalSuffix.replace(/[()（）]/g, "").trim().toLowerCase();
  const showOptionalSuffix =
    Boolean(request.reason) && !request.reason?.required && !(optionalWord && request.reason!.label.toLowerCase().includes(optionalWord));

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (missingReason) {
      setShowError(true);
      reasonRef.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await request.onConfirm(reason.trim());
      stableClose();
    } finally {
      setBusy(false);
    }
  };

  const describedBy = [request.reason?.hint ? hintId : "", showError && missingReason ? errorId : ""].filter(Boolean).join(" ");
  const fields = (
    <form id={formId} className="ofp-form" onSubmit={(e) => void submit(e)}>
      {request.body && <p style={{ margin: 0, fontSize: 13, whiteSpace: "pre-line" }}>{request.body}</p>}
      {request.reason && (
        <div className="of-field">
          <label className="of-label" htmlFor={`${uid}-reason`}>
            {request.reason.label}
            {showOptionalSuffix && ` ${optionalSuffix}`}
          </label>
          <textarea
            id={`${uid}-reason`}
            ref={reasonRef}
            className="of-input"
            rows={2}
            maxLength={500}
            placeholder={request.reason.placeholder}
            value={reason}
            aria-required={request.reason.required || undefined}
            aria-invalid={showError && missingReason ? true : undefined}
            aria-describedby={describedBy || undefined}
            onChange={(e) => {
              setReason(e.target.value);
              setShowError(false);
            }}
          />
          {request.reason.hint && (
            <span id={hintId} className="ofp-hint">
              {request.reason.hint}
            </span>
          )}
          {showError && missingReason && (
            <span id={errorId} className="ofp-error" role="alert">
              {t("partnerFlows.reasonRequired", undefined, "Add a reason to continue.")}
            </span>
          )}
        </div>
      )}
    </form>
  );
  const buttons = (
    <>
      <button type="button" className="of-btn of-btn-sm" onClick={stableClose} disabled={busy}>
        {t("common.cancel")}
      </button>
      <button
        ref={confirmRef}
        type="submit"
        form={formId}
        className={`of-btn of-btn-sm ${request.danger ? "of-btn-danger" : "of-btn-primary"}`}
        disabled={busy}
        data-testid="confirm-dialog-confirm"
      >
        {request.confirmLabel}
      </button>
    </>
  );

  if (inline) {
    return (
      <div
        className="ofp-inline-confirm"
        role="alertdialog"
        aria-labelledby={`${uid}-title`}
        data-testid={testId}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.nativeEvent.stopPropagation();
            e.stopPropagation();
            stableClose();
          }
        }}
      >
        <h4 id={`${uid}-title`}>{request.title}</h4>
        {fields}
        <div className="ofp-actions" style={{ justifyContent: "flex-end" }}>
          {buttons}
        </div>
      </div>
    );
  }
  return (
    <ModalDialog
      open
      onClose={stableClose}
      title={request.title}
      dataTestId={testId}
      closeLabel={t("partnerFlows.closeDialog", undefined, "Close")}
      footer={buttons}
    >
      {fields}
    </ModalDialog>
  );
}

/** Partner `<select>` used by the promo-code, bonus and test-order forms. */
function PartnerSelect({
  id,
  partners,
  value,
  onChange,
  allowNone,
  noneLabel,
  disabled,
  required,
  describedBy,
  selectRef,
}: {
  id: string;
  selectRef?: (el: HTMLSelectElement | null) => void;
  partners: readonly FlowPartner[];
  value: string;
  onChange: (id: string) => void;
  allowNone?: boolean;
  noneLabel?: string;
  disabled?: boolean;
  required?: boolean;
  describedBy?: string;
}) {
  const { t } = useI18n();
  return (
    <select
      id={id}
      ref={selectRef}
      className="of-select"
      value={value}
      disabled={disabled}
      required={required}
      aria-describedby={describedBy}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{allowNone ? (noneLabel ?? t("partnerFlows.noPartner", undefined, "No partner")) : t("partnerFlows.choosePartner", undefined, "Choose a partner…")}</option>
      {partners.map((p) => (
        <option key={p.id} value={p.id}>
          {p.display_name} (@{p.referral_handle})
        </option>
      ))}
    </select>
  );
}

// ============================================================================
// Add partner (one flow for invite + direct add, single or bulk)
// ============================================================================

interface AddPartnerResult {
  email: string;
  ok: boolean;
  message?: string;
  name?: string;
  handle?: string;
  link?: string;
  code?: string | null;
  inviteUrl?: string;
}

export function AddPartnerDrawer({
  open,
  onClose,
  program,
  groups,
  canSetCustomRate,
  notify,
}: {
  open: boolean;
  onClose: () => void;
  program: ProgramItem;
  groups: ReadonlyArray<{ id: string; name: string }>;
  canSetCustomRate: boolean;
  notify: FlowNotify;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const emailsRef = useRef<HTMLTextAreaElement | null>(null);

  const [emailsText, setEmailsText] = useState("");
  const [name, setName] = useState("");
  const [sendInvite, setSendInvite] = useState(true);
  const [groupId, setGroupId] = useState("");
  const [useCustomRate, setUseCustomRate] = useState(false);
  const [rateBps, setRateBps] = useState(3000);
  const [message, setMessage] = useState("");
  const [handleInput, setHandleInput] = useState("");
  const [suffix, setSuffix] = useState(randomSuffix);
  const [showErrors, setShowErrors] = useState(false);
  const [results, setResults] = useState<AddPartnerResult[] | null>(null);
  const stableClose = useStableCallback(onClose);

  const reset = () => {
    setEmailsText("");
    setName("");
    setHandleInput("");
    setMessage("");
    setSuffix(randomSuffix());
    setShowErrors(false);
    setResults(null);
  };

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => emailsRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open, results]);

  // Start fresh every time the drawer opens again.
  const resetOnClose = useStableCallback(() => reset());
  useEffect(() => {
    if (!open) resetOnClose();
  }, [open, resetOnClose]);

  const { valid, invalid } = parseEmailList(emailsText);
  const single = valid.length <= 1;
  const sanitizedHandle = handleInput.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const handleFor = (email: string): string => {
    if (single && sanitizedHandle) return sanitizedHandle;
    const fromName = single && name.trim() ? name.trim() : (email.split("@")[0] ?? "").replace(/\+.*$/, "");
    return deriveReferralHandle(fromName, suffix);
  };
  const autoTemplate = (program as ProgramItem & { auto_coupon_template?: string | null }).auto_coupon_template ?? "";
  const codePreviewFor = (handle: string, displayName: string): string =>
    autoTemplate
      ? autoTemplate
          .replace("{HANDLE}", handle.toUpperCase())
          .replace("{FIRSTNAME}", (displayName.split(" ")[0] ?? handle).toUpperCase())
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, "")
      : "";

  const emailError =
    showErrors && valid.length === 0
      ? t("partnerFlows.addEmailRequired", undefined, "Enter at least one email address.")
      : invalid.length > 0
        ? t("partnerFlows.addEmailInvalid", { list: invalid.slice(0, 3).join(", ") }, "These don't look like email addresses: {{list}}")
        : "";

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (valid.length === 0 || invalid.length > 0) {
      setShowErrors(true);
      emailsRef.current?.focus();
      return;
    }
    const rate = useCustomRate && canSetCustomRate ? rateBps : null;
    void runLocked("add-partner-flow", async () => {
      const out: AddPartnerResult[] = [];
      for (const email of valid) {
        const displayName = single && name.trim() ? name.trim() : nameFromEmail(email);
        const handle = handleFor(email);
        try {
          if (sendInvite) {
            const res = await apiFetch<{ inviteUrl: string; emailSent?: boolean }>(`/v1/programs/${program.id}/invitations`, {
              method: "POST",
              body: JSON.stringify({
                email,
                displayName: single && name.trim() ? name.trim() : undefined,
                personalMessage: message.trim() || undefined,
                ...(groupId ? { groupId } : {}),
                ...(rate !== null ? { customRateBps: rate } : {}),
              }),
            });
            out.push({
              email,
              ok: true,
              name: displayName,
              inviteUrl: res.inviteUrl,
              message: res.emailSent === false ? t("partnerFlows.inviteEmailNotSent", undefined, "email not sent, share the invite link yourself") : undefined,
            });
          } else {
            const res = await apiFetch<{
              data?: { id?: string; referral_handle?: string; display_name?: string };
              autoCoupon?: { code?: string } | null;
              defaultLinkSlug?: string | null;
            }>("/v1/affiliates", {
              method: "POST",
              body: JSON.stringify({ programId: program.id, displayName, email, referralHandle: handle }),
            });
            const id = res.data?.id;
            const finalHandle = res.data?.referral_handle ?? handle;
            const notes: string[] = [];
            if (id && groupId) {
              await apiFetch(`/v1/affiliates/${id}`, { method: "PATCH", body: JSON.stringify({ groupId }) }).catch(() =>
                notes.push(t("partnerFlows.addGroupFailed", undefined, "group not set")),
              );
            }
            if (id && rate !== null) {
              await apiFetch(`/v1/programs/${program.id}/commission-rules`, {
                method: "POST",
                body: JSON.stringify({
                  scopeType: "affiliate_override",
                  scopeTargetId: id,
                  calcType: "percentage",
                  initialRateBps: rate,
                  renewalRateBps: rate,
                  flatAmountMinor: 0,
                  recurrenceMode: "recurring_lifetime",
                }),
              }).catch(() => notes.push(t("partnerFlows.addRateFailed", undefined, "custom rate not set")));
            }
            out.push({
              email,
              ok: true,
              name: res.data?.display_name ?? displayName,
              handle: finalHandle,
              link: referralLinkFor(program.primary_landing_url, finalHandle, res.defaultLinkSlug),
              code: res.autoCoupon?.code ?? null,
              message: notes.length ? notes.join(", ") : undefined,
            });
          }
        } catch (err) {
          out.push({ email, ok: false, message: errorMessage(err, t("partnerFlows.addFailedOne", undefined, "Couldn't add this partner.")) });
        }
      }
      qc.invalidateQueries({ queryKey: ["partner-invitations"] });
      qc.invalidateQueries({ queryKey: ["affiliates"] });
      qc.invalidateQueries({ queryKey: ["coupons"] });
      qc.invalidateQueries({ queryKey: ["comm-rules"] });
      const okCount = out.filter((r) => r.ok).length;
      notify(
        sendInvite
          ? t("partnerFlows.invitedSummary", { ok: okCount, total: out.length }, "Sent {{ok}} of {{total}} {{total|invite|invites}}.")
          : t("partnerFlows.addedSummary", { ok: okCount, total: out.length }, "Added {{ok}} of {{total}} {{total|partner|partners}}."),
        okCount === out.length ? "info" : "error",
      );
      setResults(out);
      setEmailsText(out.filter((r) => !r.ok).map((r) => r.email).join("\n"));
      setSuffix(randomSuffix());
    });
  };

  const previewList = valid.slice(0, 3);
  const busy = isLocked("add-partner-flow");

  return (
    <SlideOverDrawer
      open={open}
      onClose={stableClose}
      width={560}
      dataTestId="add-partner-drawer"
      closeLabel={t("partnerFlows.closeDrawer", undefined, "Close")}
      title={
        <span className="of-row" style={{ gap: 8 }}>
          <UserPlus size={18} aria-hidden="true" /> {t("partnerFlows.addPartnerTitle", undefined, "Add partner")}
        </span>
      }
      subtitle={t(
        "partnerFlows.addPartnerSubtitle",
        undefined,
        "Paste one email or many. Invited partners finish signing up themselves; added partners start right away.",
      )}
    >
      {results && results.length > 0 && (
        <div className="ofp-result" role="status" data-testid="add-partner-results">
          <strong>
            {sendInvite
              ? t("partnerFlows.resultsInvitedTitle", undefined, "Invites sent")
              : t("partnerFlows.resultsAddedTitle", undefined, "Partners added")}
          </strong>
          {results.map((r) => (
            <div key={r.email} className="ofp-preview-row">
              <span>
                {r.ok ? "✓" : "✕"} {r.name ?? r.email}
                {r.handle ? ` · @${r.handle}` : ""}
                {r.code ? ` · ${r.code}` : ""}
                {!r.ok || r.message ? ` — ${r.message ?? ""}` : ""}
              </span>
              {r.inviteUrl && (
                <button
                  type="button"
                  className="ofp-linkish"
                  data-testid="copy-invite-url"
                  onClick={() => void copyText(r.inviteUrl!, t("partnerFlows.copiedInviteLink", undefined, "Copied the invite link."), notify, t)}
                >
                  {t("partnerFlows.copyInviteLink", undefined, "Copy invite link")}
                </button>
              )}
              {r.link && (
                <button
                  type="button"
                  className="ofp-linkish"
                  onClick={() => void copyText(r.link!, t("partnerFlows.copiedReferralLink", { name: r.name ?? r.email }, "Copied {{name}}'s referral link."), notify, t)}
                >
                  {t("partnerFlows.copyReferralLink", undefined, "Copy referral link")}
                </button>
              )}
            </div>
          ))}
          <div className="ofp-actions">
            <button type="button" className="of-btn of-btn-sm" onClick={reset}>
              {t("partnerFlows.addMore", undefined, "Add more")}
            </button>
            <button type="button" className="of-btn of-btn-primary of-btn-sm" onClick={stableClose}>
              {t("partnerFlows.done", undefined, "Done")}
            </button>
          </div>
        </div>
      )}

      <form className="ofp-form" onSubmit={submit} data-testid="add-partner-form" noValidate>
        <div className="of-field">
          <label className="of-label" htmlFor={fid("emails")}>
            {t("partnerFlows.emailsLabel", undefined, "Email addresses")}
          </label>
          <textarea
            id={fid("emails")}
            ref={emailsRef}
            className="of-input"
            rows={3}
            placeholder={t("partnerFlows.emailsPlaceholder", undefined, "name@example.com, another@example.com")}
            value={emailsText}
            aria-required="true"
            aria-invalid={emailError ? true : undefined}
            aria-describedby={`${fid("emails-hint")}${emailError ? ` ${fid("emails-error")}` : ""}`}
            onChange={(e) => setEmailsText(e.target.value)}
          />
          <span id={fid("emails-hint")} className="ofp-hint">
            {t("partnerFlows.emailsHint", undefined, "Separate several emails with commas or new lines.")}
            {valid.length > 1 ? ` ${t("partnerFlows.emailsCount", { count: valid.length }, "{{count}} partners will be added.")}` : ""}
          </span>
          {emailError && (
            <span id={fid("emails-error")} className="ofp-error" role="alert">
              {emailError}
            </span>
          )}
        </div>

        {single && (
          <div className="of-field">
            <label className="of-label" htmlFor={fid("name")}>
              {t("partnerFlows.nameOptional", undefined, "Name (optional)")}
            </label>
            <input id={fid("name")} className="of-input" value={name} autoComplete="off" onChange={(e) => setName(e.target.value)} />
          </div>
        )}

        <label className="ofp-toggle" htmlFor={fid("send-invite")}>
          <input
            id={fid("send-invite")}
            type="checkbox"
            role="switch"
            checked={sendInvite}
            aria-describedby={fid("send-invite-hint")}
            onChange={(e) => setSendInvite(e.target.checked)}
          />
          <span className="of-stack" style={{ gap: 2 }}>
            <strong style={{ fontSize: 13 }}>{t("partnerFlows.sendInviteLabel", undefined, "Send invite email")}</strong>
            <span id={fid("send-invite-hint")} className="ofp-hint">
              {sendInvite
                ? t("partnerFlows.sendInviteOnHint", undefined, "They get an email with a link to accept and set up their account.")
                : t("partnerFlows.sendInviteOffHint", undefined, "They're added now with an automatic handle. No email is sent.")}
            </span>
          </span>
        </label>

        {previewList.length > 0 && (
          <div className="ofp-preview" aria-live="polite" data-testid="add-partner-preview">
            <strong style={{ fontSize: 12 }}>{t("partnerFlows.previewTitle", undefined, "What they'll get")}</strong>
            {previewList.map((email) => {
              const handle = handleFor(email);
              const displayName = single && name.trim() ? name.trim() : nameFromEmail(email);
              const link = referralLinkFor(program.primary_landing_url, handle, handle);
              const code = codePreviewFor(handle, displayName);
              return (
                <div key={email} className="ofp-preview-row" data-testid="generated-handle">
                  <span className="of-mono">@{handle}</span>
                  <span className="ofp-hint of-mono">
                    {link || t("partnerFlows.previewNoLanding", undefined, "Add a landing page to your program to get a link")}
                  </span>
                  {code && <span className="ofp-hint">{t("partnerFlows.previewCode", { code }, "Promo code {{code}} when approved")}</span>}
                </div>
              );
            })}
            {valid.length > previewList.length && (
              <span className="ofp-hint">{t("partnerFlows.previewMore", { count: valid.length - previewList.length }, "…and {{count}} more")}</span>
            )}
            {sendInvite && <span className="ofp-hint">{t("partnerFlows.previewInviteHandle", undefined, "Invited partners can change the handle when they accept.")}</span>}
          </div>
        )}

        {(groups.length > 0 || canSetCustomRate || sendInvite || single) && (
          <AdvancedOptions testId="add-partner-advanced">
            {groups.length > 0 && (
              <div className="of-field">
                <label className="of-label" htmlFor={fid("group")}>
                  {t("partnerFlows.groupLabel", undefined, "Group")}
                </label>
                <select id={fid("group")} className="of-select" value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">{t("partnerFlows.defaultGroup", undefined, "Default group")}</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {canSetCustomRate && (
              <div className="of-row" style={{ gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                <label className="ofp-check">
                  <input type="checkbox" checked={useCustomRate} onChange={(e) => setUseCustomRate(e.target.checked)} />
                  <span>{t("partnerFlows.customRateToggle", undefined, "Custom commission rate")}</span>
                </label>
                {useCustomRate && (
                  <PercentBpsInput
                    valueBps={rateBps}
                    onChangeBps={setRateBps}
                    style={{ maxWidth: 110 }}
                    aria-label={t("partnerFlows.customRatePercent", undefined, "Custom commission rate (%)")}
                  />
                )}
              </div>
            )}
            {sendInvite && (
              <div className="of-field">
                <label className="of-label" htmlFor={fid("message")}>
                  {t("partnerFlows.messageLabel", undefined, "Personal message (optional)")}
                </label>
                <textarea
                  id={fid("message")}
                  className="of-input"
                  rows={2}
                  maxLength={1000}
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </div>
            )}
            {!sendInvite && single && (
              <div className="of-field">
                <label className="of-label" htmlFor={fid("handle")}>
                  {t("partnerFlows.handleLabel", undefined, "Referral handle (optional)")}
                </label>
                <input
                  id={fid("handle")}
                  className="of-input"
                  value={handleInput}
                  placeholder={valid[0] ? handleFor(valid[0]) : ""}
                  onChange={(e) => setHandleInput(e.target.value)}
                />
              </div>
            )}
          </AdvancedOptions>
        )}

        <div className="ofp-actions">
          <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={busy} data-testid="add-partner-submit">
            {sendInvite
              ? valid.length > 1
                ? t("partnerFlows.sendInvitesN", { count: valid.length }, "Send {{count}} invites")
                : t("partnerFlows.sendInvite", undefined, "Send invite")
              : valid.length > 1
                ? t("partnerFlows.addPartnersN", { count: valid.length }, "Add {{count}} partners")
                : t("partnerFlows.addPartnerBtn", undefined, "Add partner")}
          </button>
          <button type="button" className="of-btn of-btn-sm" onClick={stableClose}>
            {t("common.cancel")}
          </button>
        </div>
      </form>
    </SlideOverDrawer>
  );
}

// ============================================================================
// Promo codes (one form + one table, used by the Promo codes page and the partner drawer)
// ============================================================================

export function PromoCodeForm({
  program,
  partners,
  fixedPartner,
  codes,
  notify,
  autoFocus,
  onDone,
}: {
  program: ProgramItem;
  /** Active partners to pick from (ignored when `fixedPartner` is set). */
  partners: readonly FlowPartner[];
  fixedPartner?: FlowPartner | null;
  /** Every promo code in the program: used for the default discount and to avoid taken codes. */
  codes: readonly PromoCodeItem[];
  notify: FlowNotify;
  autoFocus?: boolean;
  onDone?: () => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const firstRef = useRef<HTMLSelectElement | HTMLInputElement | null>(null);

  const defaultLabel = useMemo(() => programDiscountLabel(codes), [codes]);
  const taken = useMemo(() => new Set(codes.map((c) => c.code.toUpperCase())), [codes]);
  const [partnerId, setPartnerId] = useState(fixedPartner?.id ?? "");
  const [codeInput, setCodeInput] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [newOnly, setNewOnly] = useState(true);
  const [maxUses, setMaxUses] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [stripeId, setStripeId] = useState("");
  const [appOffers, setAppOffers] = useState<AppOfferValues>(EMPTY_APP_OFFERS);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);

  useEffect(() => {
    if (!autoFocus) return;
    const timer = setTimeout(() => firstRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [autoFocus]);

  const partner = fixedPartner ?? partners.find((p) => p.id === partnerId) ?? null;
  const effectiveLabel = label ?? defaultLabel;
  const suggested = partner ? suggestPromoCode(partner.referral_handle, effectiveLabel, taken) : "";
  const code = (codeInput ?? suggested).toUpperCase();
  const existingForPartner = partner
    ? codes.filter((c) => c.affiliate_id === partner.id && c.status === "active" && !c.is_safelink)
    : [];
  const busy = isLocked(`create-code-${partner?.id ?? "none"}`);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!partner) {
      setError(t("partnerFlows.codeNeedsPartner", undefined, "Choose a partner first."));
      firstRef.current?.focus();
      return;
    }
    if (code.replace(/[^A-Z0-9_-]/g, "").length < 3) {
      setError(t("partnerFlows.codeTooShort", undefined, "Use at least 3 letters or digits."));
      return;
    }
    setError(null);
    const parsedMax = maxUses.trim() ? Number(maxUses.trim()) : undefined;
    const expiresAt = expiresOn ? new Date(`${expiresOn}T23:59:59`).getTime() : undefined;
    void runLocked(`create-code-${partner.id}`, async () => {
      try {
        const res = await apiFetch<{ stripeSync?: "synced" | "not_configured" | "failed" }>("/v1/coupons", {
          method: "POST",
          body: JSON.stringify({
            programId: program.id,
            affiliateId: partner.id,
            code,
            buyerDiscountLabel: effectiveLabel.trim() || undefined,
            newCustomersOnly: newOnly,
            ...(parsedMax && Number.isInteger(parsedMax) && parsedMax > 0 ? { maxRedemptions: parsedMax } : {}),
            ...(expiresAt && Number.isFinite(expiresAt) ? { expiresAt } : {}),
            ...(stripeId.trim() ? { stripePromotionCodeId: stripeId.trim() } : {}),
            ...(appOffers.offeringKey.trim() ? { mobileOfferingKey: appOffers.offeringKey.trim() } : {}),
            ...(appOffers.appleOffer.trim() ? { appleOfferIdentifier: appOffers.appleOffer.trim() } : {}),
            ...(appOffers.googleOffer.trim() ? { googlePlayOfferId: appOffers.googleOffer.trim() } : {}),
          }),
        });
        qc.invalidateQueries({ queryKey: ["coupons"] });
        setCreated(code);
        setCodeInput(null);
        setMaxUses("");
        setExpiresOn("");
        setStripeId("");
        notify(t("partnerFlows.codeCreated", { code, name: partner.display_name }, "Created promo code {{code}} for {{name}}."));
        if (res?.stripeSync === "failed") {
          notify(
            t(
              "promoCodes.stripeSyncFailed",
              { code },
              "{{code}} was saved, but we couldn't create it in Stripe. Sales are still matched by code text; check your Stripe connection.",
            ),
            "error",
          );
        }
      } catch (err) {
        const e2 = err as Error & { code?: string };
        const msg =
          e2?.code === "coupon_code_taken"
            ? t("promoCodes.errorCodeTaken", { code }, "The code {{code}} is already taken. Choose a different code.")
            : e2?.code === "invalid_coupon_code"
              ? t("promoCodes.errorInvalidCode", { reason: e2.message }, "That code can't be used: {{reason}}")
              : errorMessage(err, t("partnerFlows.codeCreateFailed", undefined, "Couldn't create the promo code."));
        setError(msg);
      }
    });
  };

  const vanity = created ? vanityPromoUrl(program.id, created) : "";
  return (
    <form className="ofp-form" onSubmit={submit} data-testid="promo-code-form" noValidate>
      {created && (
        <div className="ofp-result" role="status" data-testid="promo-code-created">
          <strong>{t("partnerFlows.codeReadyTitle", { code: created }, "{{code}} is ready")}</strong>
          <div className="ofp-actions">
            <button type="button" className="of-btn of-btn-sm" onClick={() => void copyText(created, `${t("common.copied")} (${created})`, notify, t)}>
              <Copy size={11} aria-hidden="true" /> {t("partnerFlows.copyCode", undefined, "Copy code")}
            </button>
            <button
              type="button"
              className="of-btn of-btn-sm"
              title={vanity}
              onClick={() => void copyText(vanity, t("promoCodes.copiedVanityLink", { url: vanity }, "Copied vanity link {{url}}"), notify, t)}
            >
              <Copy size={11} aria-hidden="true" /> {t("promoCodes.copyVanityLink", undefined, "Copy vanity link")}
            </button>
            {onDone && (
              <button type="button" className="of-btn of-btn-sm" onClick={onDone}>
                {t("partnerFlows.done", undefined, "Done")}
              </button>
            )}
          </div>
          <span className="ofp-hint">
            {t(
              "promoCodes.disclosureHint",
              undefined,
              "Remind creators to disclose the partnership (for example \"#ad\") whenever they share their code. FTC and ASA rules require it.",
            )}
          </span>
        </div>
      )}
      <div className="ofp-form-row" style={{ alignItems: "start" }}>
        {!fixedPartner && (
          <div className="of-field">
            <label className="of-label" htmlFor={fid("partner")}>
              {t("partnerFlows.partnerLabel", undefined, "Partner")}
            </label>
            <PartnerSelect
              id={fid("partner")}
              selectRef={(el) => {
                firstRef.current = el;
              }}
              partners={partners}
              value={partnerId}
              required
              onChange={(id) => {
                setPartnerId(id);
                setCodeInput(null);
                setError(null);
                setCreated(null);
              }}
            />
          </div>
        )}
        <div className="of-field">
          <label className="of-label" htmlFor={fid("code")}>
            {t("partnerFlows.codeLabel", undefined, "Code")}
          </label>
          <input
            id={fid("code")}
            ref={
              fixedPartner
                ? (el) => {
                    firstRef.current = el;
                  }
                : undefined
            }
            className="of-input of-mono"
            value={code}
            maxLength={24}
            placeholder={t("partnerFlows.codePlaceholder", undefined, "Pick a partner first")}
            aria-invalid={error ? true : undefined}
            aria-describedby={`${fid("code-hint")}${error ? ` ${fid("code-error")}` : ""}`}
            onChange={(e) => {
              setCodeInput(e.target.value.toUpperCase());
              setError(null);
            }}
          />
          <span id={fid("code-hint")} className="ofp-hint">
            {codeInput === null && suggested
              ? t("partnerFlows.codeSuggestedHint", undefined, "Suggested from their handle and discount. You can change it.")
              : t("partnerFlows.codeRulesHint", undefined, "3–24 letters, digits, - or _.")}
          </span>
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={fid("label")}>
            {t("partnerFlows.discountLabel", undefined, "Discount customers see")}
          </label>
          <input
            id={fid("label")}
            className="of-input"
            value={effectiveLabel}
            placeholder={t("partnerFlows.discountPlaceholder", undefined, "e.g. 20% off")}
            aria-describedby={fid("label-hint")}
            onChange={(e) => {
              setLabel(e.target.value);
              setCreated(null);
            }}
          />
          <span id={fid("label-hint")} className="ofp-hint">
            {t("partnerFlows.discountHint", undefined, "Text only. Set up the actual discount in your checkout or app.")}
          </span>
        </div>
      </div>
      {partner && existingForPartner.length > 0 && (
        <span className="ofp-hint" data-testid="promo-code-one-per-partner">
          {t(
            "partnerFlows.codeAlreadyHas",
            { handle: partner?.referral_handle ?? "", codes: existingForPartner.map((c) => c.code).join(", ") },
            "@{{handle}} already has {{codes}}. Most creators only need one code.",
          )}
        </span>
      )}
      <label className="ofp-check">
        <input type="checkbox" checked={newOnly} onChange={(e) => setNewOnly(e.target.checked)} />
        <span>{t("partnerFlows.newCustomersOnly", undefined, "New customers only")}</span>
      </label>
      <AdvancedOptions testId="promo-code-advanced">
        <div className="ofp-form-row">
          <div className="of-field">
            <label className="of-label" htmlFor={fid("max")}>
              {t("partnerFlows.maxUsesLabel", undefined, "Usage limit")}
            </label>
            <input
              id={fid("max")}
              className="of-input"
              type="number"
              min={1}
              value={maxUses}
              placeholder={t("partnerFlows.unlimited", undefined, "Unlimited")}
              onChange={(e) => setMaxUses(e.target.value)}
            />
          </div>
          <div className="of-field">
            <label className="of-label" htmlFor={fid("expires")}>
              {t("partnerFlows.expiresLabel", undefined, "Expires on")}
            </label>
            <input id={fid("expires")} className="of-input" type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
          </div>
        </div>
        <div className="ofp-form-row">
          <div className="of-field">
            <label className="of-label" htmlFor={fid("stripe")}>
              {t("partnerFlows.stripeIdLabel", undefined, "Existing Stripe promotion code ID")}
            </label>
            <input
              id={fid("stripe")}
              className="of-input of-mono"
              value={stripeId}
              placeholder="promo_…"
              aria-describedby={fid("stripe-hint")}
              onChange={(e) => setStripeId(e.target.value)}
            />
            <span id={fid("stripe-hint")} className="ofp-hint">
              {t("partnerFlows.stripeIdHint", undefined, "Only if the code already exists in Stripe. Otherwise we create it for you when Stripe is connected.")}
            </span>
          </div>
        </div>
        <div className="of-stack" style={{ gap: 6 }} role="group" aria-labelledby={fid("app-offers")}>
          <strong id={fid("app-offers")} style={{ fontSize: 13 }}>
            {t("mobileApp.title", undefined, "Mobile app")}
          </strong>
          <span className="ofp-hint">
            {t("mobileApp.codeOfferHint", undefined, "Only if this partner's customers get a different discount in your app. Empty fields use the program's offer.")}
          </span>
          <AppOfferFields t={t} values={appOffers} onChange={setAppOffers} />
        </div>
      </AdvancedOptions>
      {error && (
        <span id={fid("code-error")} className="ofp-error" role="alert">
          {error}
        </span>
      )}
      <div className="ofp-actions">
        <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={busy || !partner} data-testid="promo-code-submit">
          <Plus size={12} aria-hidden="true" />{" "}
          {code && partner
            ? t("partnerFlows.createCodeNamed", { code }, "Create {{code}}")
            : t("partnerFlows.createCode", undefined, "Create promo code")}
        </button>
        {!fixedPartner && partners.length === 0 && (
          <span className="ofp-hint">{t("partnerFlows.codeNoActivePartners", undefined, "Approve a partner first, then create their code.")}</span>
        )}
      </div>
    </form>
  );
}

/** Sync badges + status for a promo code row. */
function PromoCodeStatus({ c, inApp }: { c: PromoCodeItem; inApp: boolean }) {
  const { t } = useI18n();
  return (
    <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
      <StatusBadge status={c.status} />
      {c.stripe_promotion_code_id && <span className="of-badge of-badge-ok">{t("promoCodes.syncStripe", undefined, "Stripe synced")}</span>}
      {c.shopify_discount_id &&
        (c.shopify_sync_error ? (
          <span className="of-badge of-badge-warn" title={c.shopify_sync_error}>
            {t("promoCodes.syncShopifyError", undefined, "Shopify update failed — retrying")}
          </span>
        ) : c.shopify_synced_active === 0 ? (
          <span className="of-badge">{t("promoCodes.syncShopifyPaused", undefined, "Paused in Shopify")}</span>
        ) : (
          <span className="of-badge of-badge-ok">{t("promoCodes.syncShopify", undefined, "Shopify synced")}</span>
        ))}
      {!c.shopify_discount_id && c.shopify_sync_error?.startsWith("Needs a percentage:") ? (
        <span className="of-badge of-badge-warn" title={c.shopify_sync_error}>
          {t("promoCodes.syncShopifyNeedsPercentage", undefined, "Needs a percentage to create in Shopify")}
        </span>
      ) : !c.shopify_discount_id && c.shopify_sync_error?.startsWith("Not created in Shopify:") ? (
        <span className="of-badge of-badge-warn" title={c.shopify_sync_error}>
          {t("promoCodes.syncShopifyNotCreated", undefined, "Not created in Shopify")}
        </span>
      ) : null}
      {/* An app checks codes with OpenFiliate itself: there is no checkout to create them in. */}
      {!inApp && !c.stripe_promotion_code_id && !c.shopify_discount_id && !c.shopify_sync_error && (
        <span
          className="of-badge"
          title={t(
            "promoCodes.syncNoneHint",
            undefined,
            "This code isn't created in Stripe or Shopify. Sales still count when the order arrives with this code text, so create the same code in your checkout.",
          )}
        >
          {t("promoCodes.syncNone", undefined, "Not synced — matched by code text")}
        </span>
      )}
    </div>
  );
}

/** The one promo-code table (Promo codes page: all partners; partner drawer: that partner's codes). */
export function PromoCodeTable({
  program,
  codes,
  partnerNameById,
  query,
  notify,
  canWrite,
  csvFilename,
  emptyMessage,
  emptyAction,
  selectable,
}: {
  program: ProgramItem;
  codes: PromoCodeItem[];
  /** Pass to show a Partner column. */
  partnerNameById?: ReadonlyMap<string, string>;
  query: QueryLike;
  notify: FlowNotify;
  canWrite: boolean;
  csvFilename: string;
  emptyMessage: string;
  emptyAction?: React.ReactNode;
  selectable?: boolean;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const labels = useTableLabels();

  const toggle = (c: PromoCodeItem) =>
    void runLocked(`toggle-cpn-${c.id}`, async () => {
      const nextStatus = c.status === "active" ? "paused" : "active";
      try {
        await apiFetch(`/v1/coupons/${c.id}`, { method: "PATCH", body: JSON.stringify({ status: nextStatus }) });
        qc.invalidateQueries({ queryKey: ["coupons"] });
        notify(
          nextStatus === "active"
            ? t("console.codeEnabled", { code: c.code }, "Turned on code {{code}}")
            : t("console.codePaused", { code: c.code }, "Paused code {{code}}"),
        );
      } catch (err) {
        notify(errorMessage(err, t("partnerFlows.codeUpdateFailed", undefined, "Couldn't update the code.")), "error");
      }
    });
  const replace = (c: PromoCodeItem) =>
    void runLocked(`rotate-cpn-${c.id}`, async () => {
      try {
        const res = await apiFetch<{ data: { newCoupon: { code: string } } }>(`/v1/coupons/${c.id}/rotate`, {
          method: "POST",
          body: JSON.stringify({ reason: "console_leak_rotation" }),
        });
        qc.invalidateQueries({ queryKey: ["coupons"] });
        notify(t("console.codeReplaced", { oldCode: c.code, newCode: res.data.newCoupon.code }, "Replaced code {{oldCode}} with {{newCode}}."));
      } catch (err) {
        notify(errorMessage(err, t("partnerFlows.codeUpdateFailed", undefined, "Couldn't update the code.")), "error");
      }
    });

  const runBulk = (rows: PromoCodeItem[], nextStatus: "active" | "paused", clear: () => void) => {
    const eligible = rows.filter((c) => (c.status === "active" || c.status === "paused") && c.status !== nextStatus);
    if (eligible.length === 0) {
      notify(t("console.bulkNothingToDo", undefined, "None of the selected rows need this change."));
      return;
    }
    void runLocked("bulk-coupons", async () => {
      let ok = 0;
      const failures: string[] = [];
      for (const c of eligible) {
        try {
          await apiFetch(`/v1/coupons/${c.id}`, { method: "PATCH", body: JSON.stringify({ status: nextStatus }) });
          ok++;
        } catch (err) {
          failures.push(`${c.code} (${errorMessage(err, "error")})`);
        }
      }
      clear();
      qc.invalidateQueries({ queryKey: ["coupons"] });
      notify(
        failures.length
          ? t("partnerFlows.bulkPartial", { ok, total: eligible.length, failed: failures.slice(0, 3).join("; ") }, "Updated {{ok}} of {{total}}. Failed: {{failed}}")
          : t("partnerFlows.bulkDone", { ok, total: eligible.length }, "Updated {{ok}} of {{total}}."),
        failures.length ? "error" : "info",
      );
    });
  };

  const csvColumns: CsvExportColumn<PromoCodeItem>[] = [
    { header: "Promo Code", accessor: (c) => c.code },
    ...(partnerNameById ? [{ header: "Partner", accessor: (c: PromoCodeItem) => partnerNameById.get(c.affiliate_id) ?? c.affiliate_id }] : []),
    { header: "Customer Discount", accessor: (c) => c.buyer_discount_label ?? "" },
    { header: "Uses", accessor: (c) => c.redeemed_count },
    { header: "Status", accessor: (c) => c.status },
    { header: "Stripe Synced", accessor: (c) => (c.stripe_promotion_code_id ? "yes" : "no") },
    { header: "Shopify Synced", accessor: (c) => (c.shopify_discount_id ? "yes" : "no") },
    { header: "Vanity Link", accessor: (c) => vanityPromoUrl(program.id, c.code) },
  ];

  const columns: ColumnDef<PromoCodeItem, unknown>[] = [
    {
      accessorKey: "code",
      header: t("console.colPromoCode", undefined, "Promo code"),
      cell: (i) => <strong className="of-mono">{String(i.getValue())}</strong>,
    },
    ...(partnerNameById
      ? [
          {
            id: "partner",
            header: t("console.colPartner", undefined, "Partner"),
            accessorFn: (row: PromoCodeItem) => partnerNameById.get(row.affiliate_id) ?? row.affiliate_id,
            cell: (i: { getValue: () => unknown }) => <span>{String(i.getValue() || "—")}</span>,
          } as ColumnDef<PromoCodeItem, unknown>,
        ]
      : []),
    {
      accessorKey: "buyer_discount_label",
      header: t("console.colBuyerOffer", undefined, "Customer discount"),
      cell: (i) => <span>{String(i.getValue() ?? "—")}</span>,
    },
    {
      accessorKey: "redeemed_count",
      header: t("console.colUses", undefined, "Uses"),
      cell: (i) => <span>{Number(i.getValue() ?? 0)}</span>,
    },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) => <PromoCodeStatus c={i.row.original} inApp={Boolean(appStoreOf(program.primary_landing_url))} />,
    },
    {
      id: "actions",
      header: t("common.actions"),
      cell: (i) => {
        const c = i.row.original;
        const vanity = vanityPromoUrl(program.id, c.code);
        const autoApply = autoApplyPromoUrl(program.primary_landing_url, c.code);
        return (
          <div className="of-row" style={{ gap: 6, flexWrap: "nowrap" }} onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="of-btn of-btn-sm"
              aria-label={t("console.copyCodeAria", { code: c.code }, "Copy promo code {{code}}")}
              onClick={() => void copyText(c.code, `${t("common.copied")} (${c.code})`, notify, t)}
            >
              <Copy size={11} aria-hidden="true" /> {t("common.copy")}
            </button>
            {c.status === "active" && (
              <button
                type="button"
                className="of-btn of-btn-sm"
                title={vanity}
                onClick={() => void copyText(vanity, t("promoCodes.copiedVanityLink", { url: vanity }, "Copied vanity link {{url}}"), notify, t)}
              >
                <Copy size={11} aria-hidden="true" /> {t("promoCodes.copyVanityLink", undefined, "Copy vanity link")}
              </button>
            )}
            <KebabMenu
              label={t("partnerFlows.moreForCode", { code: c.code }, "More actions for {{code}}")}
              items={[
                c.status === "active" &&
                  Boolean(autoApply) && {
                    id: "auto",
                    label: t("console.copyAutoApplyLink", undefined, "Copy auto-apply link"),
                    onSelect: () =>
                      void copyText(autoApply, t("console.copiedAutoApplyLink", { url: autoApply }, "Copied auto-apply link {{url}}"), notify, t),
                  },
                canWrite &&
                  (c.status === "active" || c.status === "paused") && {
                    id: "toggle",
                    label: (
                      <>
                        {c.status === "active" ? <PauseCircle size={12} aria-hidden="true" /> : <PlayCircle size={12} aria-hidden="true" />}{" "}
                        {c.status === "active" ? t("console.pause", undefined, "Pause") : t("console.enable", undefined, "Turn on")}
                      </>
                    ),
                    disabled: isLocked(`toggle-cpn-${c.id}`),
                    onSelect: () => toggle(c),
                  },
                canWrite &&
                  c.status === "active" && {
                    id: "replace",
                    label: t("partnerFlows.replaceCodeLeaked", undefined, "Replace code (it leaked)"),
                    disabled: isLocked(`rotate-cpn-${c.id}`),
                    onSelect: () => replace(c),
                  },
              ]}
            />
          </div>
        );
      },
    },
  ];

  return (
    <DataTable
      data={codes}
      columns={columns}
      getRowId={(row) => row.id}
      selectable={Boolean(selectable && canWrite)}
      exportCsvFilename={csvFilename}
      exportCsvColumns={csvColumns}
      labels={labels}
      {...tableQueryState(query, t)}
      emptyMessage={emptyMessage}
      emptyAction={emptyAction}
      searchPlaceholder={t("console.searchCodes", undefined, "Search code or partner…")}
      bulkActions={
        selectable && canWrite
          ? (rows: PromoCodeItem[], clear: () => void) => (
              <>
                <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked("bulk-coupons")} onClick={() => runBulk(rows, "active", clear)}>
                  <PlayCircle size={12} aria-hidden="true" /> {t("ux.bulkActivate")}
                </button>
                <button type="button" className="of-btn of-btn-sm" disabled={isLocked("bulk-coupons")} onClick={() => runBulk(rows, "paused", clear)}>
                  <PauseCircle size={12} aria-hidden="true" /> {t("ux.bulkPause")}
                </button>
              </>
            )
          : undefined
      }
    />
  );
}

// ============================================================================
// Bonus (one form: Bonuses page picks a partner, the partner drawer passes it)
// ============================================================================

export function BonusForm({
  program,
  partners,
  fixedPartner,
  canGrant,
  notify,
}: {
  program: ProgramItem;
  partners: readonly FlowPartner[];
  fixedPartner?: FlowPartner | null;
  canGrant: boolean;
  notify: FlowNotify;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const currency = program.currency || "USD";
  const [partnerId, setPartnerId] = useState(fixedPartner?.id ?? "");
  const [amountMinor, setAmountMinor] = useState(0);
  const [reason, setReason] = useState("");
  const [payNow, setPayNow] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [errors, setErrors] = useState<{ partner?: string; amount?: string; reason?: string }>({});
  const idemKey = useRef(createIdempotencyKey("manual_bonus"));

  const partner = fixedPartner ?? partners.find((p) => p.id === partnerId) ?? null;
  const amountLabel = formatMoney(amountMinor, currency);
  const lockKey = `bonus-${partner?.id ?? "none"}`;

  const validate = () => {
    const next: typeof errors = {};
    if (!partner) next.partner = t("partnerFlows.bonusNeedsPartner", undefined, "Choose a partner.");
    if (amountMinor <= 0) next.amount = t("partnerFlows.bonusNeedsAmount", undefined, "Enter an amount above zero.");
    if (!reason.trim()) next.reason = t("partnerFlows.bonusNeedsReason", undefined, "Add a short reason. The partner sees it.");
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const grant = () => {
    if (!partner || !canGrant) return;
    void runLocked(lockKey, async () => {
      try {
        await apiFetch("/v1/commissions/manual", {
          method: "POST",
          headers: { "Idempotency-Key": idemKey.current },
          body: JSON.stringify({
            programId: program.id,
            affiliateId: partner.id,
            amountMinor,
            reason: reason.trim(),
            immediatePayable: payNow,
            holdWindow: !payNow,
          }),
        });
        idemKey.current = createIdempotencyKey("manual_bonus");
        qc.invalidateQueries({ queryKey: ["affiliates"] });
        qc.invalidateQueries({ queryKey: ["commissions"] });
        qc.invalidateQueries({ queryKey: ["ledger"] });
        qc.invalidateQueries({ queryKey: ["ledger-audit"] });
        notify(t("console.bonusGranted", { amount: amountLabel, partner: partner.display_name, name: partner.display_name }, "Added a {{amount}} bonus for {{partner}}."));
        setConfirming(false);
        setReason("");
        setAmountMinor(0);
      } catch (err) {
        notify(errorMessage(err, t("console.bonusFailed", undefined, "Couldn't add the bonus.")), "error");
      }
    });
  };

  return (
    <form
      className="ofp-form"
      data-testid="bonus-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!canGrant) return;
        if (!confirming) {
          if (validate()) setConfirming(true);
          return;
        }
        grant();
      }}
    >
      <div className="ofp-form-row">
        {!fixedPartner && (
          <div className="of-field">
            <label className="of-label" htmlFor={fid("partner")}>
              {t("partnerFlows.partnerLabel", undefined, "Partner")}
            </label>
            <PartnerSelect
              id={fid("partner")}
              partners={partners}
              value={partnerId}
              disabled={!canGrant}
              required
              describedBy={errors.partner ? fid("partner-error") : undefined}
              onChange={(id) => {
                setPartnerId(id);
                setConfirming(false);
                setErrors((p) => ({ ...p, partner: undefined }));
              }}
            />
            {errors.partner && (
              <span id={fid("partner-error")} className="ofp-error" role="alert">
                {errors.partner}
              </span>
            )}
          </div>
        )}
        <div className="of-field">
          <label className="of-label" htmlFor={fid("amount")}>
            {t("console.amountWithCurrency", { currency }, "Amount ({{currency}})")}
          </label>
          <CurrencyAmountInput
            id={fid("amount")}
            valueMinor={amountMinor}
            currency={currency}
            minMinor={0}
            disabled={!canGrant}
            aria-invalid={errors.amount ? true : undefined}
            aria-describedby={errors.amount ? fid("amount-error") : undefined}
            onChangeMinor={(v) => {
              setAmountMinor(v);
              setConfirming(false);
              setErrors((p) => ({ ...p, amount: undefined }));
            }}
          />
          {errors.amount && (
            <span id={fid("amount-error")} className="ofp-error" role="alert">
              {errors.amount}
            </span>
          )}
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={fid("reason")}>
            {t("console.bonusReason", undefined, "Reason (shown to the partner)")}
          </label>
          <input
            id={fid("reason")}
            className="of-input"
            value={reason}
            disabled={!canGrant}
            maxLength={200}
            placeholder={t("partnerFlows.bonusReasonPlaceholder", undefined, "e.g. Top partner this month")}
            aria-invalid={errors.reason ? true : undefined}
            aria-describedby={errors.reason ? fid("reason-error") : undefined}
            onChange={(e) => {
              setReason(e.target.value);
              setConfirming(false);
              setErrors((p) => ({ ...p, reason: undefined }));
            }}
          />
          {errors.reason && (
            <span id={fid("reason-error")} className="ofp-error" role="alert">
              {errors.reason}
            </span>
          )}
        </div>
      </div>
      <AdvancedOptions testId="bonus-advanced">
        <label className="ofp-check">
          <input type="checkbox" checked={payNow} disabled={!canGrant} onChange={(e) => setPayNow(e.target.checked)} />
          <span>{t("console.bonusPayableNow", undefined, "Can be paid out right away (skip the hold period)")}</span>
        </label>
      </AdvancedOptions>
      {confirming && partner ? (
        <div className="ofp-inline-confirm" role="alertdialog" aria-labelledby={fid("confirm-title")}>
          <h4 id={fid("confirm-title")}>
            {t("partnerFlows.bonusConfirm", { amount: amountLabel, partner: partner.display_name }, "Give {{partner}} a {{amount}} bonus?")}
          </h4>
          <span className="ofp-hint">
            {t("partnerFlows.bonusConfirmHint", undefined, "It's added to their balance and they get an email receipt.")}
          </span>
          <div className="ofp-actions">
            <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={isLocked(lockKey)} data-testid="bonus-confirm">
              {t("partnerFlows.bonusConfirmBtn", { amount: amountLabel }, "Give {{amount}}")}
            </button>
            <button type="button" className="of-btn of-btn-sm" onClick={() => setConfirming(false)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <div className="ofp-actions">
          <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={!canGrant} data-testid="bonus-submit">
            {t("console.grantBonus", undefined, "Add bonus")}
          </button>
          {!fixedPartner && partners.length === 0 && (
            <span className="ofp-hint">{t("console.bonusNeedsActivePartner", undefined, "You need at least one approved partner to give a bonus.")}</span>
          )}
        </div>
      )}
    </form>
  );
}

// ============================================================================
// Brief (3 visible fields, the rest under Advanced)
// ============================================================================

const BRIEF_PLATFORMS = ["tiktok", "youtube", "instagram", "x", "newsletter"] as const;

export function BriefForm({ program, canWrite, notify }: { program: ProgramItem; canWrite: boolean; notify: FlowNotify }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { isLocked, runLocked } = useActionLock();
  const uid = useId();
  const fid = (name: string) => `${uid}-${name}`;
  const currency = program.currency || "USD";
  const [title, setTitle] = useState("");
  const [bountyMinor, setBountyMinor] = useState(0);
  const [brief, setBrief] = useState("");
  const [platform, setPlatform] = useState<(typeof BRIEF_PLATFORMS)[number]>("tiktok");
  const [boostBps, setBoostBps] = useState(0);
  const [maxCreators, setMaxCreators] = useState("");
  const [deadline, setDeadline] = useState("");
  const [requiresApproval, setRequiresApproval] = useState(false);
  const [errors, setErrors] = useState<{ title?: string; bounty?: string; brief?: string }>({});

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) return;
    const next: typeof errors = {};
    if (!title.trim()) next.title = t("partnerFlows.briefNeedsTitle", undefined, "Give the brief a title.");
    if (bountyMinor <= 0 && boostBps <= 0) next.bounty = t("partnerFlows.briefNeedsPayout", undefined, "Enter what you pay per approved post.");
    if (!brief.trim()) next.brief = t("partnerFlows.briefNeedsText", undefined, "Tell partners what to create.");
    setErrors(next);
    if (Object.keys(next).length > 0) {
      document.getElementById(next.title ? fid("title") : next.bounty ? fid("bounty") : fid("brief"))?.focus();
      return;
    }
    void runLocked("publish-brief", async () => {
      try {
        await apiFetch(`/v1/programs/${program.id}/campaigns`, {
          method: "POST",
          body: JSON.stringify({
            title: title.trim(),
            platform,
            flatBountyMinor: bountyMinor,
            bonusRateBps: boostBps,
            maxCreators: maxCreators.trim() ? Number(maxCreators) : null,
            deadlineAt: deadline ? new Date(deadline).getTime() : null,
            requiresApproval,
            briefMarkdown: brief.trim(),
          }),
        });
        setTitle("");
        setBrief("");
        qc.invalidateQueries({ queryKey: ["creator-campaigns"] });
        notify(t("console.briefPublished", undefined, "Brief published. Partners can see it in their portal."));
      } catch (err) {
        notify(errorMessage(err, t("partnerFlows.briefFailed", undefined, "Couldn't publish the brief.")), "error");
      }
    });
  };

  const fieldError = (key: keyof typeof errors) =>
    errors[key] ? (
      <span id={fid(`${key}-error`)} className="ofp-error" role="alert">
        {errors[key]}
      </span>
    ) : null;

  return (
    <form className="ofp-form" onSubmit={submit} data-testid="brief-form" noValidate>
      <div className="ofp-form-row">
        <div className="of-field">
          <label className="of-label" htmlFor={fid("title")}>
            {t("console.briefTitleLabel", undefined, "Brief title")}
          </label>
          <input
            id={fid("title")}
            className="of-input"
            value={title}
            disabled={!canWrite}
            placeholder={t("partnerFlows.briefTitlePlaceholder", undefined, "e.g. 60-second product demo")}
            aria-invalid={errors.title ? true : undefined}
            aria-describedby={errors.title ? fid("title-error") : undefined}
            onChange={(e) => setTitle(e.target.value)}
          />
          {fieldError("title")}
        </div>
        <div className="of-field">
          <label className="of-label" htmlFor={fid("bounty")}>
            {t("console.briefPaymentLabel", { currency }, "Payment per approved post ({{currency}})")}
          </label>
          <CurrencyAmountInput
            id={fid("bounty")}
            valueMinor={bountyMinor}
            currency={currency}
            minMinor={0}
            disabled={!canWrite}
            aria-invalid={errors.bounty ? true : undefined}
            aria-describedby={errors.bounty ? fid("bounty-error") : undefined}
            onChangeMinor={setBountyMinor}
          />
          {fieldError("bounty")}
        </div>
      </div>
      <div className="of-field">
        <label className="of-label" htmlFor={fid("brief")}>
          {t("partnerFlows.briefTextLabel", undefined, "What partners should create")}
        </label>
        <textarea
          id={fid("brief")}
          className="of-input"
          rows={3}
          value={brief}
          disabled={!canWrite}
          placeholder={t("partnerFlows.briefTextPlaceholder", undefined, "e.g. Show the product in use and mention your promo code early.")}
          aria-invalid={errors.brief ? true : undefined}
          aria-describedby={errors.brief ? fid("brief-error") : undefined}
          onChange={(e) => setBrief(e.target.value)}
        />
        {fieldError("brief")}
      </div>
      <AdvancedOptions testId="brief-advanced">
        <div className="ofp-form-row">
          <div className="of-field">
            <label className="of-label" htmlFor={fid("platform")}>
              {t("console.platformLabel", undefined, "Platform")}
            </label>
            <select
              id={fid("platform")}
              className="of-select"
              value={platform}
              disabled={!canWrite}
              onChange={(e) => setPlatform(e.target.value as (typeof BRIEF_PLATFORMS)[number])}
            >
              <option value="tiktok">TikTok</option>
              <option value="youtube">YouTube</option>
              <option value="instagram">Instagram</option>
              <option value="x">X</option>
              <option value="newsletter">{t("partnerFlows.platformNewsletter", undefined, "Newsletter")}</option>
            </select>
          </div>
          <div className="of-field">
            <label className="of-label" htmlFor={fid("boost")}>
              {t("console.briefBoostLabel", undefined, "Extra commission (%)")}
            </label>
            <PercentBpsInput id={fid("boost")} valueBps={boostBps} onChangeBps={setBoostBps} disabled={!canWrite} />
          </div>
          <div className="of-field">
            <label className="of-label" htmlFor={fid("slots")}>
              {t("console.briefSlotsLabel", undefined, "Max partners (optional)")}
            </label>
            <input
              id={fid("slots")}
              className="of-input"
              type="number"
              min={1}
              value={maxCreators}
              disabled={!canWrite}
              placeholder={t("partnerFlows.unlimited", undefined, "Unlimited")}
              onChange={(e) => setMaxCreators(e.target.value)}
            />
          </div>
          <div className="of-field">
            <label className="of-label" htmlFor={fid("deadline")}>
              {t("console.deadlineOptionalLabel", undefined, "Deadline (optional)")}
            </label>
            <input id={fid("deadline")} className="of-input" type="date" value={deadline} disabled={!canWrite} onChange={(e) => setDeadline(e.target.value)} />
          </div>
        </div>
        <label className="ofp-check">
          <input type="checkbox" checked={requiresApproval} disabled={!canWrite} onChange={(e) => setRequiresApproval(e.target.checked)} />
          <span>{t("console.briefRequiresApproval", undefined, "I approve who can join")}</span>
        </label>
      </AdvancedOptions>
      <div className="ofp-actions">
        <button type="submit" className="of-btn of-btn-primary of-btn-sm" disabled={!canWrite || isLocked("publish-brief")} data-testid="brief-submit">
          {t("partnerFlows.publishBrief", undefined, "Publish brief")}
        </button>
      </div>
    </form>
  );
}

// ============================================================================
// Filter chips (status chips + removable active-filter chips)
// ============================================================================

export function FilterChips<T extends string>({
  options,
  value,
  onChange,
  testId,
  ariaLabel,
  dataAttr,
}: {
  options: ReadonlyArray<{ id: T; label: string; count?: number }>;
  value: T;
  onChange: (next: T) => void;
  testId?: string;
  ariaLabel: string;
  dataAttr?: string;
}) {
  return (
    <div className="ofp-filter-bar" role="group" aria-label={ariaLabel} data-testid={testId}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          aria-pressed={value === o.id}
          {...(dataAttr ? { [dataAttr]: o.id } : {})}
          className={`of-btn of-btn-sm ${value === o.id ? "of-btn-primary" : ""}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
          {o.count !== undefined ? ` (${o.count})` : ""}
        </button>
      ))}
    </div>
  );
}

export function ActiveFilterChips({
  chips,
  onClearAll,
}: {
  chips: ReadonlyArray<{ id: string; label: string; onRemove: () => void }>;
  onClearAll: () => void;
}) {
  const { t } = useI18n();
  if (chips.length === 0) return null;
  return (
    <div className="ofp-active-filters" data-testid="active-filter-chips">
      <span className="ofp-hint">{t("partnerFlows.filteredBy", undefined, "Filtered by:")}</span>
      {chips.map((c) => (
        <span key={c.id} className="ofp-chip">
          {c.label}
          <button type="button" aria-label={t("partnerFlows.removeFilter", { filter: c.label }, "Remove filter {{filter}}")} onClick={c.onRemove}>
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      {chips.length > 1 && (
        <button type="button" className="ofp-linkish" onClick={onClearAll}>
          {t("partnerFlows.clearFilters", undefined, "Clear all")}
        </button>
      )}
    </div>
  );
}
