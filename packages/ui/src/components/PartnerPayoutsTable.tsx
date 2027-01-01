import React from "react";
import type { ColumnDef } from "@tanstack/react-table";
import { StatusBadge } from "./ConsolePrimitives.js";
import { DataTable, type DataTableProps } from "./DataTable.js";

type T = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** One entry of `GET /v1/affiliates/:id/payouts`. */
export interface PartnerPayoutRow {
  id: string;
  /** `request`: a withdrawal that isn't part of a payout (waiting, declined or canceled). */
  kind: "payout" | "request";
  reference: string;
  amount_minor: number;
  tax_withheld_minor: number;
  currency: string;
  payout_rail: string | null;
  status: string;
  reason: string | null;
  created_at: number;
  settled_at: number | null;
  batch_id: string | null;
  external_transfer_id: string | null;
}

/** Everything one partner was paid or asked for, with the reason next to what failed or was declined. */
export function PartnerPayoutsTable({
  t,
  rows,
  hasMore,
  formatMoney,
  formatDate,
  methodLabel,
  table,
}: {
  t: T;
  rows: PartnerPayoutRow[];
  hasMore?: boolean;
  formatMoney: (minor: number, currency: string) => string;
  formatDate: (ms: number | null | undefined) => string;
  methodLabel: (rail?: string | null) => string;
  /** Labels, file name, and loading / error state. */
  table: Omit<DataTableProps<PartnerPayoutRow>, "data" | "columns">;
}) {
  const columns: ColumnDef<PartnerPayoutRow, unknown>[] = [
    {
      accessorKey: "created_at",
      header: t("console.colDate", undefined, "Date"),
      cell: (i) => {
        const r = i.row.original;
        return (
          <div className="of-stack" style={{ gap: 2 }}>
            <span>{formatDate(r.settled_at ?? r.created_at)}</span>
            <span className="of-muted" style={{ fontSize: 11.5 }}>
              {r.kind === "request" ? t("console.payoutKindRequest", undefined, "Withdrawal request") : t("console.payoutKindPayout", undefined, "Payout")}
            </span>
          </div>
        );
      },
    },
    {
      accessorKey: "amount_minor",
      header: t("console.colAmount", undefined, "Amount"),
      cell: (i) => {
        const r = i.row.original;
        return (
          <div className="of-stack" style={{ gap: 2 }}>
            <strong>{formatMoney(r.amount_minor, r.currency)}</strong>
            {r.tax_withheld_minor > 0 && (
              <span className="of-muted" style={{ fontSize: 11.5 }}>
                {t("console.payoutTaxWithheld", { amount: formatMoney(r.tax_withheld_minor, r.currency) }, "{{amount}} tax withheld")}
              </span>
            )}
          </div>
        );
      },
    },
    { id: "method", accessorFn: (r) => methodLabel(r.payout_rail), header: t("console.colPayoutMethod", undefined, "Payout method"), cell: (i) => <span>{String(i.getValue())}</span> },
    {
      accessorKey: "status",
      header: t("common.status"),
      cell: (i) => {
        const r = i.row.original;
        // A paid or waiting one has nothing to explain.
        const why = r.status === "settled" || r.status === "requested" || r.status === "awaiting_funding" ? null : r.reason?.trim();
        return (
          <div className="of-stack" style={{ gap: 3 }}>
            <StatusBadge status={r.status} />
            {why && <span style={{ fontSize: 11.5, overflowWrap: "anywhere" }}>{why}</span>}
          </div>
        );
      },
    },
    {
      id: "reference",
      accessorFn: (r) => r.external_transfer_id ?? r.reference,
      header: t("console.colReference", undefined, "Reference"),
      cell: (i) => <span className="of-mono" style={{ fontSize: 11.5, overflowWrap: "anywhere" }}>{String(i.getValue())}</span>,
    },
  ];
  return (
    <>
      <DataTable {...table} data={rows} columns={columns} />
      {hasMore && (
        <span className="of-muted" style={{ fontSize: 12 }}>
          {t("console.payoutsShowingLatest", { count: rows.length }, "Showing the latest {{count}}.")}
        </span>
      )}
    </>
  );
}
