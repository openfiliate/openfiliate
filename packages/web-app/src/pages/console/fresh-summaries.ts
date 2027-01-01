import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

/** Lists that change when someone approves, pays, refunds or edits. */
const SOURCES = new Set([
  "affiliates",
  "conversions",
  "commissions",
  "fraud-flags",
  "customers",
  "ledger",
  "payout-batches",
  "payout-requests",
  "payout-config",
  "tax-profiles",
  "creator-deliverables",
  "deal-registrations",
]);
/** What is made from those lists: the to-dos, the figures per program, who can be paid, and a partner's payouts. */
const SUMMARIES = ["review-queue", "program-figures", "payout-readiness", "partner-payouts"];

/** Refreshes the summaries once after any of their lists was refreshed. Returns the undo. */
export function keepSummariesFresh(qc: QueryClient, wait = 50): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (event.type !== "updated" || event.action.type !== "invalidate" || !SOURCES.has(String(event.query.queryKey[0]))) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      for (const key of SUMMARIES) void qc.invalidateQueries({ queryKey: [key] });
    }, wait);
  });
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}

/** Used once by the console's frame, so no action has to remember which badges and totals it changes. */
export function useFreshSummaries(): void {
  const qc = useQueryClient();
  useEffect(() => keepSummariesFresh(qc), [qc]);
}
