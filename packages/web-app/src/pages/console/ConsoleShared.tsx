import React, { useCallback } from "react";
import { Link, useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { copyToClipboard, StatusBadge, type StatusBadgeProps } from "@openfiliate/ui";
import { partnerShareUrl } from "@openfiliate/ui";
import { shortLinkUrl } from "../../lib/boot";
import { useI18n } from "../../lib/i18n";
import {
  consolePath,
  keepConsoleSearch,
  withoutOneShotSearch,
  OSS_PARTNER_DRAWER_TABS,
  parseConsolePath,
  type ConsoleSection,
  type ConsoleTarget,
  type PartnerDrawerTab,
} from "../../route-constants";

/**
 * Small helpers shared by the merchant console tabs (copy feedback, referral links,
 * tracking snippet, "create a program first" state, table loading/error props,
 * bulk-action summaries and translated status badges).
 */

export type ConsoleNotify = (msg: string, kind?: "info" | "error") => void;
type Translate = ReturnType<typeof useI18n>["t"];

/** Copy text and tell the user whether it really worked (never claims success on failure). */
export function useCopyText(notify: ConsoleNotify) {
  const { t } = useI18n();
  return useCallback(
    async (text: string, successMsg?: string): Promise<boolean> => {
      const ok = await copyToClipboard(text);
      if (ok) {
        notify(successMsg ?? t("common.copied"));
      } else {
        notify(
          t("console.copyFailed", undefined, "Couldn't copy automatically. Select the text and copy it yourself."),
          "error",
        );
      }
      return ok;
    },
    [notify, t],
  );
}

/**
 * The link a partner shares: `https://brand.com/?via=handle`, which the tracking script recognizes, or
 * their short link when the landing page is an app store page (stores ignore `via`).
 */
export function buildReferralLink(
  landingUrl: string | null | undefined,
  partner: { referral_handle: string; default_link_slug?: string | null },
): string {
  if (!partner.referral_handle) return "";
  const shortUrl = partner.default_link_slug ? shortLinkUrl(partner.default_link_slug) : null;
  return partnerShareUrl({ landingUrl, handle: partner.referral_handle, shortUrl }) ?? "";
}

/** The one tracking snippet used everywhere in the console. Returns "" when there is no publishable key yet. */
export function buildTrackingSnippet(publishableKey: string | null | undefined): string {
  if (!publishableKey) return "";
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `<script async src="${origin}/of.js" data-key="${publishableKey}" data-welcome-banner="true"></script>`;
}

/**
 * Partner signup page for a program. Links carry the program ID (`prg_…`), which never changes;
 * slugs in older links still resolve inside the workspace.
 */
export function buildSignupLink(programId: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/portal/join?program=${encodeURIComponent(programId)}`;
}

/**
 * Turn a display name into a referral handle. Non-Latin names (e.g. "李雷") would otherwise
 * become an empty string, so fall back to `partner-xxxx`.
 */
export function suggestReferralHandle(name: string, seed?: string): string {
  const ascii = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 24);
  if (ascii.length >= 3) return ascii;
  const suffix = (seed ?? Math.random().toString(36).slice(2))
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase()
    .slice(0, 4)
    .padEnd(4, "0");
  return `partner-${suffix}`;
}

/** Props that give every DataTable honest loading / error / retry states. */
export function tableQueryState(
  q: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown },
  t: Translate,
) {
  return {
    loading: q.isLoading,
    error: q.isError ? (q.error ?? true) : undefined,
    onRetry: () => {
      void q.refetch();
    },
    loadingMessage: t("common.loading"),
    errorMessage: t("console.listLoadFailed", undefined, "Couldn't load this list."),
    retryLabel: t("console.tryAgain", undefined, "Try again"),
  };
}

/** Inline loading / error / retry line for non-table sections. */
export function QueryStatusLine({
  q,
  emptyText,
  isEmpty,
}: {
  q: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown };
  emptyText?: React.ReactNode;
  isEmpty?: boolean;
}) {
  const { t } = useI18n();
  if (q.isLoading) {
    return (
      <p className="of-muted" role="status" style={{ margin: 0, fontSize: 12.5 }}>
        {t("common.loading")}
      </p>
    );
  }
  if (q.isError) {
    return (
      <div className="of-row" role="alert" style={{ gap: 8, fontSize: 12.5, color: "var(--err)" }}>
        <span>
          {t("console.sectionLoadFailed", undefined, "Couldn't load this section.")}
          {q.error instanceof Error && q.error.message ? ` ${q.error.message}` : ""}
        </span>
        <button type="button" className="of-btn of-btn-sm" onClick={() => void q.refetch()}>
          {t("console.tryAgain", undefined, "Try again")}
        </button>
      </div>
    );
  }
  if (isEmpty && emptyText) {
    return (
      <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
        {emptyText}
      </p>
    );
  }
  return null;
}

/**
 * The one "you need a program first" empty state: one sentence and one button. Without
 * `onCreateProgram` the button is a real link to `/app/programs#create`.
 */
export function CreateProgramFirst({
  onCreateProgram,
  what,
  canCreate = true,
}: {
  onCreateProgram?: () => void;
  what?: string;
  canCreate?: boolean;
}) {
  const { t } = useI18n();
  const text = canCreate
    ? (what ?? t("home.needsProgramSentence", undefined, "Create a program to set what partners earn. This page fills in after that."))
    : (what ?? t("home.needsProgramAskSentence", undefined, "There's no program yet. Ask a workspace owner or admin to create one."));
  return (
    <div className="of-hp-empty" data-testid="create-program-first">
      <p>{text}</p>
      {canCreate &&
        (onCreateProgram ? (
          <button type="button" className="of-btn of-btn-primary" onClick={onCreateProgram}>
            <Plus size={14} aria-hidden="true" /> {t("console.createProgram")}
          </button>
        ) : (
          <Link
            to={consolePath({ section: "programs" }) as "/app"}
            search={((prev: SearchRecord) => keepConsoleSearch(prev)) as never}
            hash="create"
            className="of-btn of-btn-primary"
          >
            <Plus size={14} aria-hidden="true" /> {t("console.createProgram")}
          </Link>
        ))}
    </div>
  );
}

export interface BulkResult<T> {
  succeeded: T[];
  failed: Array<{ row: T; message: string }>;
}

/** Run an action for every row, never stopping at the first failure. */
export async function runForEachRow<T>(rows: T[], fn: (row: T) => Promise<unknown>): Promise<BulkResult<T>> {
  const result: BulkResult<T> = { succeeded: [], failed: [] };
  for (const row of rows) {
    try {
      await fn(row);
      result.succeeded.push(row);
    } catch (err) {
      result.failed.push({ row, message: err instanceof Error ? err.message : String(err) });
    }
  }
  return result;
}

/** "Updated 3 of 5. 2 failed: Alex (reason); Sam (reason)" and report it with the right tone. */
export function notifyBulkResult<T>(
  notify: ConsoleNotify,
  t: Translate,
  result: BulkResult<T>,
  rowLabel: (row: T) => string,
) {
  const total = result.succeeded.length + result.failed.length;
  if (result.failed.length === 0) {
    notify(t("console.bulkAllDone", { count: total }, "Updated {{count}} {{count|item|items}}."));
    return;
  }
  const details = result.failed
    .slice(0, 5)
    .map((f) => `${rowLabel(f.row)} (${f.message})`)
    .join("; ");
  const more = result.failed.length > 5 ? ` +${result.failed.length - 5}` : "";
  notify(
    t(
      "console.bulkPartial",
      { done: result.succeeded.length, total, failed: result.failed.length, details: `${details}${more}` },
      "Updated {{done}} of {{total}}. {{failed}} failed: {{details}}",
    ),
    "error",
  );
}

/** Status badge with translated labels for the statuses we have strings for. */
export function useStatusLabels() {
  const { t } = useI18n();
  return useCallback(
    (raw: string, english: string): string | undefined => {
      switch (raw) {
        case "active":
          return t("ux.statusActive");
        case "paused":
          return t("ux.statusPaused");
        case "rejected":
          return t("ux.statusRejected");
        case "pending":
          return t("common.pending");
        case "verified":
          return t("common.verified");
        case "pending_hold":
          return t("ux.statusPendingHold");
        case "approved":
          return t("ux.statusApproved");
        case "payable":
          return t("ux.statusPayable");
        case "processing":
          return t("ux.statusProcessing");
        case "paid":
          return t("ux.statusPaid");
        case "flagged_hold":
          return t("ux.statusFlagged");
        case "clawed_back":
          return t("ux.statusClawedBack");
        case "banned_fraud":
          return t("console.statusBannedFraud", undefined, "Banned (fraud)");
        default:
          return t(`statusLabel.${raw}`, undefined, english);
      }
    },
    [t],
  );
}

export function Status(props: Omit<StatusBadgeProps, "labels">) {
  const labels = useStatusLabels();
  return <StatusBadge {...props} labels={labels} />;
}

// ============================================================================
// Console routing helpers (pages live in the path; filters live in the search)
// ============================================================================

/** The console page the current URL points at (`/app/partners/aff_1/payouts` → partners, aff_1, payouts). */
export function useConsoleRoute(): ConsoleTarget {
  const location = useLocation();
  return parseConsolePath(location.pathname) ?? { section: "overview" };
}

type SearchRecord = Record<string, unknown>;

/**
 * Search to carry onto `next`: within the same page keep everything (filters stay put when a drawer
 * opens or a sub-tab changes); across pages keep only `program`, `env`, `lang` and `range`.
 */
function searchFor(current: ConsoleTarget, next: ConsoleTarget) {
  return (prev: SearchRecord) => (current.section === next.section ? withoutOneShotSearch(prev) : keepConsoleSearch(prev));
}

/** Navigates the console between pages, sub-pages and the partner drawer (history push). */
export function useConsoleNavigation() {
  const navigate = useNavigate();
  const current = useConsoleRoute();
  const goTo = (next: ConsoleTarget, opts?: { replace?: boolean }) => {
    void navigate({
      to: consolePath(next) as "/app",
      search: searchFor(current, next) as never,
      replace: opts?.replace,
      // Opening a drawer or switching a sub-tab keeps your place on the page.
      resetScroll: current.section !== next.section,
    });
  };
  const goToSection = (nextSection: ConsoleSection, opts?: { replace?: boolean }) => goTo({ section: nextSection }, opts);
  return { route: current, goTo, goToSection };
}

/**
 * A real link to a console page (works with middle-click / open in new tab). `active` marks the
 * current page with `aria-current="page"`.
 */
export function ConsoleLink({
  to,
  active,
  children,
  ...rest
}: { to: ConsoleTarget; active?: boolean; children: React.ReactNode } & Omit<
  React.AnchorHTMLAttributes<HTMLAnchorElement>,
  "href" | "children"
>) {
  const current = useConsoleRoute();
  return (
    <Link
      {...rest}
      to={consolePath(to) as "/app"}
      search={searchFor(current, to) as never}
      resetScroll={current.section !== to.section}
      activeOptions={{ exact: true, includeSearch: false }}
      aria-current={active ? "page" : undefined}
    >
      {children}
    </Link>
  );
}

/**
 * Page state kept in the URL search (`?status=pending`, `?report=subids`). Changes replace the
 * history entry; the default value is left out of the URL.
 */
export function useSearchParamState<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): [T, (next: T) => void] {
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as SearchRecord;
  const raw = search[key];
  const value = typeof raw === "string" && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
  const setValue = (next: T) => {
    void navigate({
      to: ".",
      search: ((prev: SearchRecord) => ({ ...withoutOneShotSearch(prev), [key]: next === fallback ? undefined : next })) as never,
      replace: true,
      resetScroll: false,
    });
  };
  return [value, setValue];
}

/** Partner drawer tab from the path, defaulting to `overview`. */
export function partnerDrawerTabOf(route: ConsoleTarget): PartnerDrawerTab {
  return route.partnerTab && (OSS_PARTNER_DRAWER_TABS as readonly string[]).includes(route.partnerTab)
    ? route.partnerTab
    : "overview";
}
