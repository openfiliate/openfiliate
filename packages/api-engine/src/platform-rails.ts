import type { PayoutExecutionPort } from "@openfiliate/core";

/**
 * Whether the host can't send live money by this payout method for a program it pays out itself
 * ("We pay everyone for you"). Always false when the brand pays from its own account or by hand, in test
 * mode, and on hosts that don't limit their methods.
 */
export function platformCannotPay(
  payouts: Pick<PayoutExecutionPort, "platformRails">,
  input: { executionMode: string; envMode: string; rail: string | null | undefined },
): boolean {
  if (input.executionMode !== "cloud_auto_payout" || input.envMode === "test" || !payouts.platformRails) return false;
  return !payouts.platformRails.includes(input.rail ?? "manual");
}

/** The same answer for people: what the brand or partner should do about it. */
export const PLATFORM_CANNOT_PAY_ERROR = {
  code: "payout_method_not_supported",
  message:
    "OpenFiliate can't pay by this partner's payout method for this program. The partner can choose a supported method in their portal, or the brand can pay from its own account or by CSV.",
} as const;
