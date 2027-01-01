import { describe, expect, it } from "vitest";

import {
  blocksPayoutRequest,
  classifyPayoutApproveResult,
  describePayoutBlock,
  findOpenPayoutRequest,
  isTaxProfileExpired,
  mergePortalPayoutHistory,
  normalizePayoutBlockReasons,
  portalPayoutDisplayState,
  resolvePortalPayoutMethods,
} from "../packages/ui/src/components/PayoutDisplay.js";

describe("portal payout history merge", () => {
  it("merges a withdrawal request with the transfer that paid it into one row", () => {
    const rows = mergePortalPayoutHistory(
      [
        {
          id: "prq_1",
          invoice_number: "INV-1",
          requested_amount_minor: 10_000,
          currency: "USD",
          payout_rail: "paypal",
          status: "locked_in_batch",
          requested_at: 1_000,
          payout_item_id: "pit_1",
        },
      ],
      [
        { id: "pit_1", amount_minor: 10_000, currency: "USD", payout_rail: "paypal", status: "settled", created_at: 2_000, tax_withheld_minor: 3_000 },
        { id: "pit_2", amount_minor: 5_000, currency: "USD", payout_rail: "paypal", status: "sent", created_at: 3_000 },
      ],
    );
    expect(rows).toHaveLength(2);
    const merged = rows.find((r) => r.requestId === "prq_1")!;
    expect(merged.reference).toBe("INV-1");
    expect(merged.payoutItemId).toBe("pit_1");
    expect(merged.state).toBe("paid");
    expect(merged.hasReceipt).toBe(true);
    expect(merged.canCancel).toBe(false);
    expect(merged.taxWithheldMinor).toBe(3_000);
    expect(merged.netAmountMinor).toBe(7_000);
    const scheduled = rows.find((r) => r.payoutItemId === "pit_2")!;
    expect(scheduled.state).toBe("processing");
    // A receipt only exists once the money was actually paid.
    expect(scheduled.hasReceipt).toBe(false);
    // Newest first.
    expect(rows[0]!.payoutItemId).toBe("pit_2");
  });

  it("keeps open requests cancelable and shows failure reasons", () => {
    const rows = mergePortalPayoutHistory(
      [
        { id: "a", invoice_number: "INV-A", requested_amount_minor: 100, currency: "EUR", payout_rail: "wise", status: "held_missing_tax", requested_at: 5 },
        { id: "b", invoice_number: "INV-B", requested_amount_minor: 100, currency: "EUR", payout_rail: "wise", status: "failed_unlocked", requested_at: 4, failure_reason: "  Account closed " },
      ],
      [],
    );
    expect(rows[0]!.canCancel).toBe(true);
    expect(rows[0]!.state).toBe("held_missing_tax");
    expect(rows[1]!.state).toBe("failed");
    expect(rows[1]!.failureReason).toBe("Account closed");
    expect(rows[1]!.canCancel).toBe(false);
  });

  it("maps statuses to the partner-facing states, preferring an explicit display state", () => {
    expect(portalPayoutDisplayState("locked")).toBe("processing");
    expect(portalPayoutDisplayState("sent")).toBe("processing");
    expect(portalPayoutDisplayState("locked_in_batch", "waiting_for_funding")).toBe("waiting_for_funding");
    expect(portalPayoutDisplayState("settled")).toBe("paid");
    expect(portalPayoutDisplayState("mystery")).toBe("other");
  });
});

describe("portal payout gating helpers", () => {
  it("offers only the program's accepted payout methods, falling back to the default list", () => {
    expect(resolvePortalPayoutMethods(["paypal", "WISE", "paypal", "manual", 7])).toEqual(["paypal", "wise"]);
    expect(resolvePortalPayoutMethods(undefined)).toContain("stripe_connect");
    expect(resolvePortalPayoutMethods([])).toContain("paypal");
    expect(resolvePortalPayoutMethods(["manual"])).toEqual([]);
  });

  it("finds the one open request", () => {
    expect(findOpenPayoutRequest([{ status: "settled" }, { status: "requested" }])).toEqual({ status: "requested" });
    expect(findOpenPayoutRequest([{ status: "canceled" }])).toBeNull();
  });

  it("normalizes next-payout block reasons", () => {
    expect(
      normalizePayoutBlockReasons([
        "below_minimum",
        "tax_form_missing",
        "tax_form_pending_review",
        "tax_form_expired",
        "no_payout_method",
        "payout_details_cooling",
        "manual_payouts",
        "below_minimum",
        "something_new",
      ]),
    ).toEqual([
      "below_minimum",
      "tax_form_missing",
      "tax_form_pending_review",
      "tax_form_expired",
      "no_payout_method",
      "payout_details_cooling",
      "manual_payouts",
      "other",
    ]);
    expect(normalizePayoutBlockReasons("nope")).toEqual([]);
  });

  it("reports what an approval actually did with the money", () => {
    // Today's server: the request row comes back; a request still locked in its batch is processing.
    expect(classifyPayoutApproveResult({ approved: true, data: { status: "locked_in_batch" } }).outcome).toBe("processing");
    expect(classifyPayoutApproveResult({ data: { status: "settled" } }).outcome).toBe("sent");
    // Paid by hand: approved, but nobody has sent anything yet.
    expect(classifyPayoutApproveResult({ approved: true, batchStatus: "draft", data: { status: "locked_in_batch" } }).outcome).toBe("to_pay");
    expect(classifyPayoutApproveResult({ data: { status: "held_missing_tax" } }).outcome).toBe("held_missing_tax");
    expect(classifyPayoutApproveResult({ data: { status: "failed_unlocked", note: "Account closed" } })).toEqual({
      outcome: "failed",
      reason: "Account closed",
    });
    // Richer responses: the payout's own status and the batch's funding state win.
    expect(classifyPayoutApproveResult({ payoutItemStatus: "sent", data: { status: "locked_in_batch" } }).outcome).toBe("sent");
    expect(classifyPayoutApproveResult({ batchStatus: "awaiting_funding", data: { status: "locked_in_batch" } }).outcome).toBe(
      "awaiting_funding",
    );
    expect(classifyPayoutApproveResult(null).outcome).toBe("processing");
  });

  it("only lets request-relevant reasons disable the request button", () => {
    expect(blocksPayoutRequest("below_minimum")).toBe(true);
    expect(blocksPayoutRequest("manual_payouts")).toBe(false);
    expect(blocksPayoutRequest("tax_form_pending_review")).toBe(false);
    const t = (_k: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) =>
      (fallback ?? "").replace(/\{\{(\w+)\}\}/g, (_m, n: string) => String(vars?.[n] ?? ""));
    expect(describePayoutBlock("below_minimum", t, { shortfall: "$12.00", minimum: "$50.00" })).toBe(
      "You need $12.00 more to reach the $50.00 minimum.",
    );
    expect(describePayoutBlock("other", t)).toBeNull();
  });

  it("treats a tax form past its expiry date as expired", () => {
    expect(isTaxProfileExpired({ status: "expired" })).toBe(true);
    expect(isTaxProfileExpired({ status: "verified", expires_at: 10 }, 20)).toBe(true);
    expect(isTaxProfileExpired({ status: "verified", expires_at: 30 }, 20)).toBe(false);
    expect(isTaxProfileExpired(null)).toBe(false);
  });
});
