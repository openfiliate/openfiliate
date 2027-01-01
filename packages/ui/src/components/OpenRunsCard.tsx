import React, { useId } from "react";

type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** A payout run that waits for the brand: partners get their money once someone acts. */
export interface OpenPayoutRun {
  batchId: string;
  programId: string;
  status: "draft" | "awaiting_funding";
  partnerCount: number;
  amountMinor: number;
  currency: string;
  createdAt: number;
}

/** "Waiting for you" on the Payouts page: runs to pay by hand and mark as paid, and runs whose invoice is unpaid. */
export function OpenRunsCard({
  runs,
  canPay,
  busy,
  t,
  formatMoney,
  formatDate,
  onMarkPaid,
  onDownload,
  onPayInvoice,
  onView,
}: {
  runs: readonly OpenPayoutRun[];
  canPay: boolean;
  busy: (run: OpenPayoutRun) => boolean;
  t: Translate;
  formatMoney: (minor: number, currency: string) => string;
  formatDate: (ms: number | null | undefined) => string;
  onMarkPaid: (run: OpenPayoutRun) => void;
  onDownload: (run: OpenPayoutRun) => void;
  /** Absent where no such invoices exist. */
  onPayInvoice?: (run: OpenPayoutRun) => void;
  onView: (run: OpenPayoutRun) => void;
}) {
  const titleId = useId();
  if (runs.length === 0) return null;
  return (
    <section className="of-card of-stack" style={{ gap: 10, borderColor: "var(--warn-border)" }} aria-labelledby={titleId} data-testid="payouts-open-runs">
      <h3 className="of-card-title" id={titleId} style={{ margin: 0 }}>
        {t("openRuns.title", { count: runs.length }, "{{count|Payout run waiting for you|Payout runs waiting for you}}")}
      </h3>
      <ul className="of-stack" style={{ gap: 0, margin: 0, padding: 0, listStyle: "none" }}>
        {runs.map((run, n) => (
          <li
            key={run.batchId}
            className="of-row"
            style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 10, padding: "10px 0", borderTop: n > 0 ? "1px solid var(--border)" : undefined }}
          >
            <div className="of-stack" style={{ gap: 2, minWidth: 220, flex: "1 1 260px" }}>
              <strong>
                {t(
                  "openRuns.run",
                  { amount: formatMoney(run.amountMinor, run.currency), count: run.partnerCount, date: formatDate(run.createdAt) },
                  "{{amount}} for {{count}} {{count|partner|partners}}, created {{date}}",
                )}
              </strong>
              <span className="of-muted" style={{ fontSize: 12.5 }}>
                {run.status === "awaiting_funding"
                  ? t("openRuns.fund", undefined, "Pay the invoice. Partners are paid as soon as it clears.")
                  : t("openRuns.pay", undefined, "Send the money yourself, then mark the run as paid. Until then partners see it as being paid out.")}
              </span>
            </div>
            <div className="of-row" style={{ gap: 6, flexWrap: "wrap" }}>
              {canPay && run.status === "draft" && (
                <>
                  <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={busy(run)} onClick={() => onMarkPaid(run)}>
                    {t("payoutsUi.markRunPaid", undefined, "Mark as paid…")}
                  </button>
                  <button type="button" className="of-btn of-btn-sm" onClick={() => onDownload(run)}>
                    {t("payoutsUi.downloadRunCsv", undefined, "Download CSV")}
                  </button>
                </>
              )}
              {canPay && run.status === "awaiting_funding" && onPayInvoice && (
                <button type="button" className="of-btn of-btn-primary of-btn-sm" disabled={busy(run)} onClick={() => onPayInvoice(run)}>
                  {t("console.fundPayoutRun", undefined, "Pay the invoice for this run")}
                </button>
              )}
              <button type="button" className="of-btn of-btn-sm" onClick={() => onView(run)}>
                {t("payoutsUi.viewRun", undefined, "View run")}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
