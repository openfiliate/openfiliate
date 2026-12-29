import { assertSafeMinor } from "./money.js";

export type LedgerAccountType = "expense" | "liability" | "clearing";

export type LedgerTxType =
  | "accrual"
  | "pending_adjustment"
  | "maturation"
  | "payout_lock"
  | "payout_unlock"
  | "payout_settle"
  | "payout_return"
  | "clawback"
  | "clawback_reversal"
  | "bad_debt_writeoff";

export interface JournalLine {
  accountCode: string;
  accountType: LedgerAccountType;
  debitMinor: number;
  creditMinor: number;
}

export interface JournalTransactionInput {
  txId: string;
  idempotencyKey: string;
  /**
   * Finishing an interrupted payout update: post only when the entry it closes (the lock, or for a return
   * the settlement) is recorded under this same reference. Without it a reference with no recorded lock is
   * allowed one close, which would take the money out of another payout's lock.
   */
  requireOpenEntry?: boolean;
  txType: LedgerTxType;
  currency: string;
  referenceType: string;
  referenceId: string;
  affiliateId?: string;
  memo?: string;
  lines: JournalLine[];
}

export const ACCOUNTS = {
  expensePending: () => "MERCHANT_EXPENSE_PENDING",
  expenseApproved: () => "MERCHANT_EXPENSE_APPROVED",
  badDebtClawback: () => "BAD_DEBT_CLAWBACK_EXPENSE",
  payoutClearing: () => "PAYOUT_CLEARING",
  taxWithholdingPayable: () => "TAX_WITHHOLDING_PAYABLE",
  affPending: (affiliateId: string) => `AFF_PENDING:${affiliateId}`,
  affPayable: (affiliateId: string) => `AFF_PAYABLE:${affiliateId}`,
  affLocked: (affiliateId: string) => `AFF_LOCKED:${affiliateId}`,
} as const;

export function verifyBalancedLines(lines: JournalLine[]): void {
  if (lines.length < 2) {
    throw new Error("A double-entry journal transaction requires at least 2 lines");
  }
  let totalDebits = 0;
  let totalCredits = 0;
  for (const line of lines) {
    assertSafeMinor(line.debitMinor, `debit:${line.accountCode}`);
    assertSafeMinor(line.creditMinor, `credit:${line.accountCode}`);
    if (line.debitMinor < 0 || line.creditMinor < 0) {
      throw new Error(`Negative debit/credit forbidden on ${line.accountCode}`);
    }
    if ((line.debitMinor > 0 && line.creditMinor > 0) || (line.debitMinor === 0 && line.creditMinor === 0)) {
      throw new Error(`Exactly one of debitMinor or creditMinor must be positive on ${line.accountCode}`);
    }
    totalDebits += line.debitMinor;
    totalCredits += line.creditMinor;
  }
  if (totalDebits !== totalCredits) {
    throw new Error(`Unbalanced double-entry transaction: debits=${totalDebits} !== credits=${totalCredits}`);
  }
}

export function buildAccrualLines(affiliateId: string, amountMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.expensePending(), accountType: "expense", debitMinor: amountMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.affPending(affiliateId), accountType: "liability", debitMinor: 0, creditMinor: amountMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

export function buildPendingAdjustmentLines(affiliateId: string, reductionMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.affPending(affiliateId), accountType: "liability", debitMinor: reductionMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.expensePending(), accountType: "expense", debitMinor: 0, creditMinor: reductionMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

export function buildMaturationLines(affiliateId: string, amountMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.affPending(affiliateId), accountType: "liability", debitMinor: amountMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.expensePending(), accountType: "expense", debitMinor: 0, creditMinor: amountMinor },
    { accountCode: ACCOUNTS.expenseApproved(), accountType: "expense", debitMinor: amountMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.affPayable(affiliateId), accountType: "liability", debitMinor: 0, creditMinor: amountMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

export function buildPayoutLockLines(affiliateId: string, amountMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.affPayable(affiliateId), accountType: "liability", debitMinor: amountMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.affLocked(affiliateId), accountType: "liability", debitMinor: 0, creditMinor: amountMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

export function buildPayoutUnlockLines(affiliateId: string, amountMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.affLocked(affiliateId), accountType: "liability", debitMinor: amountMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.affPayable(affiliateId), accountType: "liability", debitMinor: 0, creditMinor: amountMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

export function buildPayoutSettleLines(
  affiliateId: string,
  amountMinor: number,
  taxWithheldMinor = 0,
): JournalLine[] {
  const cappedWithheld = Math.max(0, Math.min(amountMinor, Math.round(taxWithheldMinor)));
  const netDisbursed = amountMinor - cappedWithheld;
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.affLocked(affiliateId), accountType: "liability", debitMinor: amountMinor, creditMinor: 0 },
  ];
  if (netDisbursed > 0) {
    lines.push({
      accountCode: ACCOUNTS.payoutClearing(),
      accountType: "clearing",
      debitMinor: 0,
      creditMinor: netDisbursed,
    });
  }
  if (cappedWithheld > 0) {
    lines.push({
      accountCode: ACCOUNTS.taxWithholdingPayable(),
      accountType: "liability",
      debitMinor: 0,
      creditMinor: cappedWithheld,
    });
  }
  verifyBalancedLines(lines);
  return lines;
}

/**
 * Clawback after maturation or after payout (can drive AFF_PAYABLE negative for automatic carryover offset!).
 */
export function buildClawbackLines(affiliateId: string, clawbackMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.affPayable(affiliateId), accountType: "liability", debitMinor: clawbackMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.expenseApproved(), accountType: "expense", debitMinor: 0, creditMinor: clawbackMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

/**
 * Closes an unrecoverable negative carryover balance after 90+ days cleanly for ERP accounting.
 */
export function buildBadDebtWriteOffLines(affiliateId: string, writeOffMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.badDebtClawback(), accountType: "expense", debitMinor: writeOffMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.affPayable(affiliateId), accountType: "liability", debitMinor: 0, creditMinor: writeOffMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

/**
 * Reinstates a previously clawed-back commission when a payment dispute/chargeback is WON by the merchant
 * (`charge.dispute.closed` with `status === "won"` or Paddle `chargeback_reverse`).
 */
export function buildClawbackReversalLines(affiliateId: string, reinstateMinor: number): JournalLine[] {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.expenseApproved(), accountType: "expense", debitMinor: reinstateMinor, creditMinor: 0 },
    { accountCode: ACCOUNTS.affPayable(affiliateId), accountType: "liability", debitMinor: 0, creditMinor: reinstateMinor },
  ];
  verifyBalancedLines(lines);
  return lines;
}

/**
 * Reinstates a clawed-back commission when part or all of the negative carryover was previously written off
 * to `BAD_DEBT_CLAWBACK_EXPENSE` (prevents crediting `AFF_PAYABLE` a second time on already-settled cash payouts!).
 */
export function buildClawbackReversalWithWriteOffOffsetLines(
  affiliateId: string,
  reinstateMinor: number,
  writeOffOffsetMinor: number,
): JournalLine[] {
  const cappedOffset = Math.max(0, Math.min(reinstateMinor, Math.round(writeOffOffsetMinor)));
  const payableCredit = reinstateMinor - cappedOffset;
  const lines: JournalLine[] = [
    { accountCode: ACCOUNTS.expenseApproved(), accountType: "expense", debitMinor: reinstateMinor, creditMinor: 0 },
  ];
  if (cappedOffset > 0) {
    lines.push({
      accountCode: ACCOUNTS.badDebtClawback(),
      accountType: "expense",
      debitMinor: 0,
      creditMinor: cappedOffset,
    });
  }
  if (payableCredit > 0) {
    lines.push({
      accountCode: ACCOUNTS.affPayable(affiliateId),
      accountType: "liability",
      debitMinor: 0,
      creditMinor: payableCredit,
    });
  }
  verifyBalancedLines(lines);
  return lines;
}

/**
 * Reverses a settled payout back into `AFF_PAYABLE` when an async bank/ACH/Wise/PayPal return arrives
 * after the transfer was initially marked `settled`.
 * Also handles optional IRS backup withholding reversal and bad-debt write-off recoupment so returning
 * a bounced transfer after a post-payout refund write-off never mints free cash.
 */
export function buildPayoutReturnLines(
  affiliateId: string,
  returnMinor: number,
  writeOffOffsetMinor?: number,
  taxWithheldMinor?: number,
): JournalLine[];
export function buildPayoutReturnLines(
  affiliateId: string,
  returnMinor: number,
  options?: { taxWithheldMinor?: number; writeOffOffsetMinor?: number },
): JournalLine[];
export function buildPayoutReturnLines(
  affiliateId: string,
  returnMinor: number,
  writeOffOffsetOrOptions: number | { taxWithheldMinor?: number; writeOffOffsetMinor?: number } = 0,
  taxWithheldMinor = 0,
): JournalLine[] {
  const rawWriteOff =
    typeof writeOffOffsetOrOptions === "number"
      ? writeOffOffsetOrOptions
      : (writeOffOffsetOrOptions?.writeOffOffsetMinor ?? 0);
  const rawWithheld =
    typeof writeOffOffsetOrOptions === "object" && writeOffOffsetOrOptions !== null
      ? (writeOffOffsetOrOptions.taxWithheldMinor ?? taxWithheldMinor)
      : taxWithheldMinor;

  const clampedWh = Math.max(0, Math.min(returnMinor, Math.round(rawWithheld)));
  const netCashReturned = returnMinor - clampedWh;
  const clampedWriteOff = Math.max(0, Math.min(returnMinor, Math.round(rawWriteOff)));
  const payableCredit = returnMinor - clampedWriteOff;

  const lines: JournalLine[] = [];
  if (netCashReturned > 0) {
    lines.push({
      accountCode: ACCOUNTS.payoutClearing(),
      accountType: "clearing",
      debitMinor: netCashReturned,
      creditMinor: 0,
    });
  }
  if (clampedWh > 0) {
    lines.push({
      accountCode: ACCOUNTS.taxWithholdingPayable(),
      accountType: "liability",
      debitMinor: clampedWh,
      creditMinor: 0,
    });
  }
  if (clampedWriteOff > 0) {
    lines.push({
      accountCode: ACCOUNTS.badDebtClawback(),
      accountType: "expense",
      debitMinor: 0,
      creditMinor: clampedWriteOff,
    });
  }
  if (payableCredit > 0) {
    lines.push({
      accountCode: ACCOUNTS.affPayable(affiliateId),
      accountType: "liability",
      debitMinor: 0,
      creditMinor: payableCredit,
    });
  }
  verifyBalancedLines(lines);
  return lines;
}
