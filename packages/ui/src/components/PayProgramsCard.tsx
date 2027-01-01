/// <reference lib="dom" />
import React, { useEffect, useId, useRef, useState } from "react";
import { createIdempotencyKey, ModalDialog } from "./ConsolePrimitives.js";
import {
  checkProgramRun,
  payPrograms,
  totalsByCurrency,
  type PostPayoutBatch,
  type ProgramReadyToPay,
  type ProgramRunCheck,
  type ProgramRunResult,
} from "./pay-programs.js";

type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

export interface PayProgramsCardProps {
  programs: readonly ProgramReadyToPay[];
  currentProgramId?: string;
  canPay: boolean;
  t: Translate;
  formatMoney: (minor: number, currency: string) => string;
  modeLabel: (mode: string) => string;
  post: PostPayoutBatch;
  /** A link to the payouts page of a program. */
  link: (programId: string, view: "ready" | "history", label: React.ReactNode) => React.ReactNode;
  downloadCsv: (batchId: string) => void;
  /** Opens the invoice of a run we pay for the brand; absent where no such invoices exist. */
  payInvoice?: (programId: string, batchId: string) => Promise<void>;
  /** At least one run was created: balances and lists changed. */
  onPaid: () => void;
}

/** Why partners can't be paid yet, with how many each: "No payout method yet (2) · Tax form missing (1)". */
function heldBack(t: Translate, formatMoney: PayProgramsCardProps["formatMoney"], p: ProgramReadyToPay): string {
  const label: Record<string, string> = {
    inactive: t("payoutsUi.reasonHeldStatus", undefined, "Banned or declined: balance held for review"),
    no_method: t("payoutsUi.reasonNoMethod", undefined, "No payout method yet"),
    unsupported_method: t("payoutsUi.reasonMethodUnsupported", undefined, "We can't pay by their method: ask them to choose Stripe"),
    cooling_period: t("payPrograms.reasonCooling", undefined, "Changed their payout details in the last 24 hours"),
    under_min: t("payoutsUi.reasonUnderMin", { amount: formatMoney(p.minPayoutMinor, p.currency) }, "Under the {{amount}} minimum"),
    tax: t("payoutsUi.reasonTax", undefined, "Tax form missing"),
    tax_review: t("payoutsUi.reasonTaxReview", undefined, "Tax form waiting for your review"),
  };
  return Object.entries(p.reasons)
    .filter(([, n]) => (n ?? 0) > 0)
    .map(([reason, n]) => `${label[reason] ?? reason} (${n})`)
    .join(" · ");
}

/** Payouts page, workspaces with several programs: what each has ready to pay, and paying them together. */
export function PayProgramsCard({
  programs,
  currentProgramId,
  canPay,
  t,
  formatMoney,
  modeLabel,
  post,
  link,
  downloadCsv,
  payInvoice,
  onPaid,
}: PayProgramsCardProps) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  /** As they were when the dialog opened: a program that is paid in full leaves the list behind it. */
  const [inDialog, setInDialog] = useState<readonly ProgramReadyToPay[]>([]);
  const [checks, setChecks] = useState<Record<string, ProgramRunCheck>>({});
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const [results, setResults] = useState<Record<string, ProgramRunResult> | null>(null);
  const [running, setRunning] = useState(false);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const runKey = useRef("");

  // Closing the tab halfway leaves the other programs unpaid: ask first.
  useEffect(() => {
    if (!running) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [running]);

  const canBePaid = programs.filter((p) => p.payableCount > 0 && p.planAllowsPayouts);
  if (programs.length < 2 && !open) return null;

  const money = (rows: ReadonlyArray<{ currency: string; totalMinor: number }>) =>
    totalsByCurrency(rows)
      .map((r) => formatMoney(r.totalMinor, r.currency))
      .join(" + ");
  const checkFailed = t("payoutsUi.previewFailed", undefined, "Couldn't check the total. Try again.");
  const payFailed = t("payoutsUi.runFailed", undefined, "Couldn't start the payout.");

  const check = async (ids: string[]) => {
    setChecks((prev) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, { state: "checking" } as const])) }));
    const queue = [...ids];
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        const result = await checkProgramRun(id, post, checkFailed);
        setChecks((prev) => ({ ...prev, [id!]: result }));
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  };

  const start = () => {
    runKey.current = createIdempotencyKey("pay");
    setInDialog(canBePaid);
    setChecks({});
    setLeft(new Set());
    setResults(null);
    setInvoiceError(null);
    setOpen(true);
    void check(canBePaid.map((p) => p.programId));
  };

  const picked = inDialog.flatMap((p) => {
    const c = checks[p.programId];
    return c?.state === "ready" && !left.has(p.programId) ? [c.preview] : [];
  });
  const checking = inDialog.some((p) => checks[p.programId]?.state === "checking");
  const byHand = picked.length > 0 && picked.every((p) => inDialog.find((d) => d.programId === p.programId)?.executionMode === "manual_export");
  const partners = picked.reduce((n, p) => n + p.affiliateIds.length, 0);
  const failedIds = results ? Object.keys(results).filter((id) => results[id]?.state === "failed") : [];

  const pay = async (only?: string[]) => {
    const previews = only ? picked.filter((p) => only.includes(p.programId)) : picked;
    if (previews.length === 0 || running) return;
    setRunning(true);
    setResults((prev) => ({ ...prev, ...Object.fromEntries(previews.map((p) => [p.programId, { state: "waiting" } as const])) }));
    let created = false;
    await payPrograms(
      previews,
      runKey.current,
      post,
      (id, result) => {
        if (result.state === "created") created = true;
        setResults((prev) => ({ ...prev, [id]: result }));
      },
      payFailed,
    );
    setRunning(false);
    if (created) onPaid();
  };

  const resultCell = (p: ProgramReadyToPay, r: ProgramRunResult) => {
    if (r.state === "waiting") return <span className="of-muted">{t("payPrograms.waiting", undefined, "Waiting")}</span>;
    if (r.state === "paying") return <span className="of-muted">{t("payoutsUi.paying", undefined, "Paying…")}</span>;
    if (r.state === "failed") {
      return (
        <span className="ofp-field-error" role="alert">
          {r.message}
        </span>
      );
    }
    return (
      <div className="of-stack" style={{ gap: 4 }}>
        <span>
          {t(
            "payoutsUi.runStarted",
            { count: r.count, amount: formatMoney(r.totalMinor, p.currency) },
            "Payout run created: {{count}} {{count|partner|partners}}, {{amount}}.",
          )}
        </span>
        <div className="of-row" style={{ gap: 8, flexWrap: "wrap" }}>
          {r.awaitingFunding && payInvoice && (
            <button
              type="button"
              className="of-btn of-btn-primary of-btn-sm"
              disabled={running}
              onClick={() => {
                setInvoiceError(null);
                payInvoice(p.programId, r.batchId).catch((err: unknown) =>
                  setInvoiceError(err instanceof Error && err.message ? err.message : t("console.fundInvoiceFailed", undefined, "Couldn't open the invoice.")),
                );
              }}
            >
              {t("console.fundPayoutRun", undefined, "Pay the invoice for this run")}
            </button>
          )}
          {p.executionMode === "manual_export" && (
            <button type="button" className="of-btn of-btn-sm" onClick={() => downloadCsv(r.batchId)}>
              {t("payoutsUi.downloadRunCsv", undefined, "Download CSV")}
            </button>
          )}
          {link(p.programId, "history", t("payoutsUi.viewRun", undefined, "View run"))}
        </div>
      </div>
    );
  };

  return (
    <section className="of-card of-stack" aria-labelledby={`${uid}-title`} data-testid="pay-programs">
      <div className="ofp-toolbar">
        <h3 className="of-card-title" id={`${uid}-title`} style={{ margin: 0 }}>
          {t("payPrograms.title", undefined, "Ready to pay in all programs")}
        </h3>
        {canBePaid.length > 1 && (
          <button type="button" className="of-btn of-btn-sm" disabled={!canPay} title={canPay ? undefined : t("errors.forbidden")} onClick={start}>
            {t("payPrograms.open", undefined, "Pay several programs…")}
          </button>
        )}
      </div>
      <div className="of-table-wrap">
        <table className="of-table of-table-cards of-table-plain">
          <thead>
            <tr>
              <th scope="col">{t("console.programSwitcherAria", undefined, "Program")}</th>
              <th scope="col">{t("payoutsUi.viewReady", undefined, "Ready to pay")}</th>
              <th scope="col">{t("payPrograms.colHeld", undefined, "Can't be paid yet")}</th>
              <th scope="col">{t("payoutsUi.paidThrough", undefined, "Paid through")}</th>
            </tr>
          </thead>
          <tbody>
            {programs.map((p) => (
              <tr key={p.programId} aria-current={p.programId === currentProgramId ? "true" : undefined}>
                <td data-label={t("console.programSwitcherAria", undefined, "Program")}>{p.programId === currentProgramId ? <strong>{p.name}</strong> : link(p.programId, "ready", p.name)}</td>
                <td data-label={t("payoutsUi.viewReady", undefined, "Ready to pay")}>
                  <div className="of-table-cell">
                  <strong>{formatMoney(p.payableMinor, p.currency)}</strong>
                  <div className="of-muted" style={{ fontSize: 11.5 }}>
                    {t("payPrograms.partners", { count: p.payableCount }, "{{count}} {{count|partner|partners}}")}
                  </div>
                  </div>
                </td>
                <td data-label={t("payPrograms.colHeld", undefined, "Can't be paid yet")}>
                  <div className="of-table-cell">
                  {p.blockedCount > 0 ? (
                    <>
                      {formatMoney(p.blockedMinor, p.currency)}
                      <div className="of-muted" style={{ fontSize: 11.5 }}>
                        {heldBack(t, formatMoney, p)}
                      </div>
                    </>
                  ) : (
                    "—"
                  )}
                  </div>
                </td>
                <td data-label={t("payoutsUi.paidThrough", undefined, "Paid through")}>
                  <div className="of-table-cell">
                  {modeLabel(p.executionMode)}
                  {!p.planAllowsPayouts && (
                    <div className="ofp-field-error">{t("payPrograms.planNeeded", undefined, "Your plan doesn't include this way of paying.")}</div>
                  )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ModalDialog
        open={open}
        onClose={() => {
          if (!running) setOpen(false);
        }}
        dataTestId="pay-programs-dialog"
        maxWidth={720}
        closeLabel={t("payoutsUi.close", undefined, "Close")}
        title={t("payPrograms.dialogTitle", undefined, "Pay several programs")}
        subtitle={t("payPrograms.dialogSubtitle", undefined, "Each program gets its own payout run, records and emails. Partners only see their own program.")}
        footer={
          <div className="of-row" style={{ justifyContent: "flex-end", gap: 8 }}>
            <button type="button" className="of-btn of-btn-sm" disabled={running} onClick={() => setOpen(false)}>
              {results ? t("payoutsUi.close", undefined, "Close") : t("payoutsUi.cancel", undefined, "Cancel")}
            </button>
            {results && failedIds.length > 0 && !running && (
              <button type="button" className="of-btn of-btn-primary of-btn-sm" onClick={() => void pay(failedIds)}>
                {t("payPrograms.retryFailed", { count: failedIds.length }, "Try {{count}} again")}
              </button>
            )}
            {!results && (
              <button
                type="button"
                className="of-btn of-btn-primary of-btn-sm"
                data-testid="pay-programs-submit"
                disabled={checking || picked.length === 0}
                onClick={() => void pay()}
              >
                {picked.length > 0 && !checking
                  ? t("payoutsUi.payAmount", { amount: money(picked) }, "Pay {{amount}}")
                  : t("payoutsUi.pay", undefined, "Pay")}
              </button>
            )}
          </div>
        }
      >
        <div className="of-stack" style={{ gap: 12 }}>
          <p role="status" style={{ margin: 0 }}>
            {running
              ? t("payPrograms.keepOpen", undefined, "Paying one program after the other. Keep this page open until all are done.")
              : results
                ? failedIds.length > 0
                  ? t("payPrograms.someFailed", { count: failedIds.length }, "{{count}} {{count|program|programs}} couldn't be paid. Trying again never pays a partner twice.")
                  : t("payPrograms.allDone", undefined, "Done. Every program you picked has its payout run.")
                : checking
                  ? t("payoutsUi.checkingTotal", undefined, "Checking the exact total…")
                  : t(
                      "payPrograms.summary",
                      { count: partners, programs: picked.length, amount: picked.length > 0 ? money(picked) : "0" },
                      "{{amount}} to {{count}} {{count|partner|partners}} in {{programs}} {{programs|program|programs}}.",
                    ) +
                    " " +
                    (byHand
                      ? t("payPrograms.byHand", undefined, "You get a CSV file for each program and send the money yourself.")
                      : t("payPrograms.final", undefined, "Once sent, payments can't be pulled back."))}
          </p>
          <ul className="of-stack" style={{ listStyle: "none", margin: 0, padding: 0, gap: 0 }}>
            {inDialog.map((p) => {
              const c = checks[p.programId] ?? { state: "checking" };
              const r = results?.[p.programId];
              const id = `${uid}-${p.programId}`;
              return (
                <li key={p.programId} className="ofp-pay-program">
                  <input
                    id={id}
                    type="checkbox"
                    checked={c.state === "ready" && !left.has(p.programId)}
                    disabled={c.state !== "ready" || results !== null}
                    onChange={(e) => {
                      const next = new Set(left);
                      if (e.target.checked) next.delete(p.programId);
                      else next.add(p.programId);
                      setLeft(next);
                    }}
                  />
                  <div className="of-stack" style={{ gap: 2, minWidth: 0 }}>
                    <label htmlFor={id}>
                      <strong>{p.name}</strong>
                    </label>
                    <span className="of-muted" style={{ fontSize: 12.5 }}>
                      {modeLabel(p.executionMode)}
                    </span>
                    {r ? (
                      resultCell(p, r)
                    ) : c.state === "error" ? (
                      <span className="ofp-field-error" role="alert">
                        {c.message}{" "}
                        <button type="button" className="of-btn of-btn-sm" onClick={() => void check([p.programId])}>
                          {t("console.retry", undefined, "Try again")}
                        </button>
                      </span>
                    ) : c.state === "nobody" ? (
                      <span className="of-muted">{t("payPrograms.nobody", undefined, "Nobody can be paid here right now.")}</span>
                    ) : c.state === "ready" ? (
                      <>
                        {p.blockedCount > 0 && (
                          <span className="of-muted" style={{ fontSize: 12.5 }}>
                            {t("payPrograms.staysInBalance", { reasons: heldBack(t, formatMoney, p) }, "Stays in their balance: {{reasons}}")}
                          </span>
                        )}
                        {c.preview.waiting > 0 && (
                          <span className="of-muted" style={{ fontSize: 12.5 }}>
                            {t(
                              "payoutsUi.runLimit",
                              { limit: c.preview.affiliateIds.length, count: c.preview.waiting },
                              "One run pays up to {{limit}} partners. Pay the other {{count}} in a second run.",
                            )}
                          </span>
                        )}
                      </>
                    ) : null}
                  </div>
                  <div style={{ textAlign: "end", whiteSpace: "nowrap" }}>
                    {c.state === "ready" && (
                      <>
                        <strong>{formatMoney(c.preview.totalMinor, c.preview.currency)}</strong>
                        <div className="of-muted" style={{ fontSize: 11.5 }}>
                          {t("payPrograms.partners", { count: c.preview.affiliateIds.length }, "{{count}} {{count|partner|partners}}")}
                        </div>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          {invoiceError && (
            <p className="ofp-field-error" role="alert" style={{ margin: 0 }}>
              {invoiceError}
            </p>
          )}
        </div>
      </ModalDialog>
    </section>
  );
}
