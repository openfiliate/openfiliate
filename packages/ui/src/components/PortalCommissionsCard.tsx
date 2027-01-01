import React, { useEffect, useRef, useState } from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { DataTable, type DataTableLabels } from "./DataTable.js";
import { PortalEarningAmount, PortalEarningStatus, portalEarningStatusText, portalReversalText } from "./PortalAttribution.js";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;

/** One entry of `GET /portal/api/commissions`. */
interface Row {
  id: string;
  amountMinor: number;
  /** What it was before a refund, chargeback or rejection; only on a reduced or reversed one. */
  originalAmountMinor?: number;
  reversalReason?: string | null;
  reversalNote?: string | null;
  currency: string;
  status: string;
  tier: number;
  kind: "sale" | "bonus";
  orderReference: string | null;
  maturesAt: number | null;
  createdAt: number;
}
type Page = { data: Row[]; hasMore?: boolean; nextCursor?: string | null };

/** What each filter asks the server for. Every status is in exactly one of them. */
export const PORTAL_COMMISSION_FILTERS = {
  all: "",
  pending: "pending,flagged_hold",
  available: "approved",
  in_payout: "locked_in_batch",
  paid: "paid",
  reversed: "clawed_back,voided",
} as const;
type Filter = keyof typeof PORTAL_COMMISSION_FILTERS;

const pathOf = (filter: Filter, cursor?: string | null) => {
  const q = new URLSearchParams({ limit: "50" });
  if (PORTAL_COMMISSION_FILTERS[filter]) q.set("status", PORTAL_COMMISSION_FILTERS[filter]);
  if (cursor) q.set("cursor", cursor);
  return `/portal/api/commissions?${q}`;
};

/** Everything a partner earned, newest first: loads in parts, filters on the server, and exports all of it. */
export function PortalCommissionsCard({
  t,
  apiFetch,
  formatMoney,
  formatDate,
  labels,
  note,
  refreshKey,
}: {
  t: T;
  /** Sends the partner's session. */
  apiFetch: ApiFetch;
  formatMoney: (minor: number, currency: string) => string;
  formatDate: (ms: number | null | undefined) => string;
  labels?: DataTableLabels;
  /** Shown under the title, such as the hold window. */
  note?: string | null;
  /** Loads the list again when it changes. */
  refreshKey?: string | number;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const [rows, setRows] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "more" | "ready" | "error">("loading");
  const asked = useRef(0);

  const load = async (next: Filter, after: string | null) => {
    const id = ++asked.current;
    setState(after ? "more" : "loading");
    try {
      const page = await apiFetch<Page>(pathOf(next, after));
      if (id !== asked.current) return;
      setRows((prev) => (after ? [...prev, ...page.data] : page.data));
      setCursor(page.hasMore ? (page.nextCursor ?? null) : null);
      setState("ready");
    } catch {
      if (id === asked.current) setState("error");
    }
  };
  useEffect(() => {
    void load(filter, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter, refreshKey]);

  const allRows = async () => {
    const out: Row[] = [];
    let after: string | null = null;
    for (let i = 0; i < 200; i++) {
      const page: Page = await apiFetch<Page>(pathOf(filter, after));
      out.push(...page.data);
      if (!page.hasMore || !page.nextCursor) break;
      after = page.nextCursor;
    }
    return out;
  };

  const source = (r: Row) => r.orderReference || t("portal.sourceSponsorshipBonus", undefined, "Sponsorship or bonus");
  const type = (r: Row) =>
    r.tier === 2
      ? t("portal.typeReferredPartner", undefined, "From a partner you referred")
      : r.kind === "bonus" || !r.orderReference
        ? t("portal.commissionTypeBonus", undefined, "Bonus")
        : t("portal.typeYourSale", undefined, "Your sale");
  const filters: Array<[Filter, string]> = [
    ["all", t("portal.filterAll", undefined, "All")],
    ["pending", t("portal.statusPending", undefined, "Pending")],
    ["available", t("portal.statusAvailable", undefined, "Available")],
    ["in_payout", t("portal.statusInPayout", undefined, "In a payout")],
    ["paid", t("portal.statusPaid", undefined, "Paid")],
    ["reversed", t("portal.filterReversed", undefined, "Taken back")],
  ];
  const head = {
    date: t("portal.colDate", undefined, "Date"),
    source: t("portal.colOrderSource", undefined, "Order / source"),
    type: t("portal.colType", undefined, "Type"),
    amount: t("portal.colCommission", undefined, "Commission"),
    status: t("common.status", undefined, "Status"),
  };
  const columns: ColumnDef<Row, unknown>[] = [
    { accessorKey: "createdAt", header: head.date, cell: (i) => <span className="of-muted">{formatDate(Number(i.getValue()))}</span> },
    { id: "source", accessorFn: source, header: head.source, cell: (i) => <span className="of-mono">{String(i.getValue())}</span> },
    { id: "type", accessorFn: type, header: head.type, cell: (i) => <span className="of-badge">{String(i.getValue())}</span> },
    {
      accessorKey: "amountMinor",
      header: head.amount,
      cell: (i) => {
        const r = i.row.original;
        return <PortalEarningAmount amountMinor={r.amountMinor} originalMinor={r.originalAmountMinor} currency={r.currency} status={r.status} formatMoney={formatMoney} t={t} />;
      },
    },
    {
      accessorKey: "status",
      header: head.status,
      cell: (i) => {
        const r = i.row.original;
        return <PortalEarningStatus status={r.status} t={t} maturesAt={r.maturesAt} fmtDate={formatDate} reversal={{ code: r.reversalReason, note: r.reversalNote, reduced: r.originalAmountMinor != null }} />;
      },
    },
  ];

  return (
    <section className="of-card of-stack" aria-labelledby="portal-commissions-title" data-testid="portal-commissions">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <h3 id="portal-commissions-title" className="of-card-title" style={{ margin: 0 }}>
          {t("portal.commissionsTitle", undefined, "Your commissions")}
        </h3>
        <div className="of-row" role="group" aria-label={t("portal.filterByStatus", undefined, "Filter by status")} style={{ gap: 6, flexWrap: "wrap" }}>
          {filters.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={filter === id} className={`of-btn of-btn-sm ${filter === id ? "of-btn-primary" : ""}`} onClick={() => setFilter(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {note ? (
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {note}
        </p>
      ) : null}
      <DataTable
        data={rows}
        columns={columns}
        loading={state === "loading"}
        error={state === "error" && rows.length === 0 ? true : undefined}
        onRetry={() => void load(filter, null)}
        searchPlaceholder={t("portal.searchCommissions", undefined, "Search commissions…")}
        emptyMessage={
          filter === "all"
            ? t("portal.noCommissionsYet", undefined, "No commissions yet. Share your link to start earning.")
            : t("portal.noCommissionsInFilter", undefined, "No commissions with this status.")
        }
        exportCsvFilename="partner-commissions.csv"
        exportCsvAllRows={allRows}
        exportCsvColumns={[
          { header: head.date, accessor: (r) => new Date(r.createdAt).toISOString().slice(0, 10) },
          { header: head.source, accessor: source },
          { header: head.type, accessor: type },
          { header: head.amount, accessor: (r) => formatMoney(r.amountMinor, r.currency) },
          { header: t("portal.colCurrency", undefined, "Currency"), accessor: (r) => r.currency },
          { header: head.status, accessor: (r) => portalEarningStatusText(r.status, t) },
          { header: t("portal.colReason", undefined, "Reason"), accessor: (r) => (r.originalAmountMinor != null ? [portalReversalText(r.reversalReason, r.status, t), r.reversalNote].filter(Boolean).join(" ") : "") },
          { header: t("portal.colAvailableOn", undefined, "Available on"), accessor: (r) => (r.status === "pending" && r.maturesAt ? new Date(r.maturesAt).toISOString().slice(0, 10) : "") },
        ]}
        labels={labels}
      />
      {cursor ? (
        <button type="button" className="of-btn of-btn-sm" style={{ alignSelf: "flex-start" }} disabled={state === "more"} onClick={() => void load(filter, cursor)}>
          {state === "more"
            ? t("common.pleaseWait", undefined, "Please wait…")
            : state === "error"
              ? t("portal.retry", undefined, "Try again")
              : t("portal.loadOlder", undefined, "Load older commissions")}
        </button>
      ) : null}
    </section>
  );
}
