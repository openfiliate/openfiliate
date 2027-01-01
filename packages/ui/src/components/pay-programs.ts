/** Paying the partners of several programs in one go: one payout run per program, each with its own result. */

/** One entry of `GET /v1/payout-readiness`. */
export interface ProgramReadyToPay {
  programId: string;
  name: string;
  status: string;
  currency: string;
  brandingJson?: string;
  executionMode: string;
  minPayoutMinor: number;
  /** false: the workspace's plan doesn't send payouts this way. */
  planAllowsPayouts: boolean;
  payableCount: number;
  payableMinor: number;
  blockedCount: number;
  blockedMinor: number;
  reasons: Partial<Record<string, number>>;
}

/** What a run pays, checked just before the confirmation: exactly these partners. */
export interface ProgramRunPreview {
  programId: string;
  currency: string;
  affiliateIds: string[];
  totalMinor: number;
  /** Partners who can be paid but don't fit in one run. */
  waiting: number;
}

export type ProgramRunCheck = { state: "checking" } | { state: "ready"; preview: ProgramRunPreview } | { state: "nobody" } | { state: "error"; message: string };

export type ProgramRunResult =
  | { state: "waiting" }
  | { state: "paying" }
  | {
      state: "created";
      batchId: string;
      count: number;
      totalMinor: number;
      status: string;
      awaitingFunding: boolean;
    }
  | { state: "failed"; message: string };

/** `POST /v1/payout-batches` with this body (and idempotency key). */
export type PostPayoutBatch = (body: Record<string, unknown>, idempotencyKey?: string) => Promise<Record<string, unknown>>;

const errorCode = (err: unknown): string | undefined => {
  const e = err as { code?: unknown; body?: { error?: { code?: unknown } } } | null;
  const code = e?.code ?? e?.body?.error?.code;
  return typeof code === "string" ? code : undefined;
};
const errorText = (err: unknown, fallback: string): string => (err instanceof Error && err.message ? err.message : fallback);

/** Totals per currency, biggest first. Amounts of different currencies are never added up. */
export function totalsByCurrency(rows: ReadonlyArray<{ currency: string; totalMinor: number }>): Array<{ currency: string; totalMinor: number }> {
  const sums = new Map<string, number>();
  for (const r of rows) sums.set(r.currency, (sums.get(r.currency) ?? 0) + r.totalMinor);
  return [...sums].map(([currency, totalMinor]) => ({ currency, totalMinor })).sort((a, b) => b.totalMinor - a.totalMinor || a.currency.localeCompare(b.currency));
}

/** Asks the server what a run for this program would pay now. Nothing is written. */
export async function checkProgramRun(programId: string, post: PostPayoutBatch, fallback: string): Promise<ProgramRunCheck> {
  try {
    const res = (await post({ programId, dryRun: true })) as {
      currency: string;
      affiliateCount: number;
      partners: Array<{ affiliateId: string; payableMinor: number }>;
    };
    if (!res.partners?.length) return { state: "nobody" };
    return {
      state: "ready",
      preview: {
        programId,
        currency: res.currency,
        affiliateIds: res.partners.map((p) => p.affiliateId),
        totalMinor: res.partners.reduce((sum, p) => sum + p.payableMinor, 0),
        waiting: Math.max(0, res.affiliateCount - res.partners.length),
      },
    };
  } catch (err) {
    return errorCode(err) === "no_eligible_payables" ? { state: "nobody" } : { state: "error", message: errorText(err, fallback) };
  }
}

/**
 * Creates the runs one after the other. A program that fails doesn't stop the rest. Every program has a key of its own
 * made from `runKey`: trying again with the same `runKey` returns a run that was already created instead of paying twice.
 */
export async function payPrograms(
  previews: readonly ProgramRunPreview[],
  runKey: string,
  post: PostPayoutBatch,
  onResult: (programId: string, result: ProgramRunResult) => void,
  fallback: string,
): Promise<void> {
  for (const p of previews) {
    onResult(p.programId, { state: "paying" });
    try {
      const res = await post({ programId: p.programId, affiliateIds: p.affiliateIds }, `${runKey}:${p.programId}`);
      onResult(p.programId, {
        state: "created",
        batchId: String(res.batchId),
        count: Number(res.affiliateCount) || 0,
        totalMinor: Number(res.totalAmountMinor) || 0,
        status: String(res.status ?? "processing"),
        awaitingFunding: Boolean(res.awaitingFunding),
      });
    } catch (err) {
      onResult(p.programId, { state: "failed", message: errorText(err, fallback) });
    }
  }
}
