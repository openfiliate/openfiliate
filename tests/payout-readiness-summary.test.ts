import { describe, expect, it } from "vitest";

import { summarizePayoutReadiness } from "../packages/ui/src/components/PayoutDisplay.js";

describe("Payouts Ready to pay summary uses the same partners as the table", () => {
  it("counts every partner with a balance and splits them into payable now and needs action", () => {
    const s = summarizePayoutReadiness([
      { payableMinor: 12_000, reasons: [] },
      { payableMinor: 3_000, reasons: [] },
      { payableMinor: 9_000, reasons: ["no_method"] },
      { payableMinor: 5_800, reasons: ["no_method", "tax"] },
      { payableMinor: 1_000, reasons: ["under_min"] },
    ]);
    expect(s).toEqual({
      balanceMinor: 30_800,
      partnerCount: 5,
      payableNowMinor: 15_000,
      payableNowCount: 2,
      blockedMinor: 15_800,
      blockedCount: 3,
    });
    // The two halves always add back up to the headline numbers.
    expect(s.payableNowMinor + s.blockedMinor).toBe(s.balanceMinor);
    expect(s.payableNowCount + s.blockedCount).toBe(s.partnerCount);
  });

  it("reports the balance of partners who all need action instead of $0.00 / 0 partners", () => {
    const rows = [5_800, 7_200, 9_900, 12_000, 15_500, 18_000].map((payableMinor) => ({ payableMinor, reasons: ["no_method", "tax"] }));
    const s = summarizePayoutReadiness(rows);
    expect(s.balanceMinor).toBe(68_400);
    expect(s.partnerCount).toBe(6);
    expect(s.payableNowMinor).toBe(0);
    expect(s.payableNowCount).toBe(0);
    expect(s.blockedCount).toBe(6);
  });

  it("ignores zero, negative and non-numeric balances and is empty for no rows", () => {
    expect(summarizePayoutReadiness([])).toEqual({
      balanceMinor: 0,
      partnerCount: 0,
      payableNowMinor: 0,
      payableNowCount: 0,
      blockedMinor: 0,
      blockedCount: 0,
    });
    const s = summarizePayoutReadiness([
      { payableMinor: 0, reasons: [] },
      { payableMinor: -500, reasons: ["no_method"] },
      { payableMinor: Number.NaN, reasons: [] },
      { payableMinor: 2_500, reasons: [] },
    ]);
    expect(s.partnerCount).toBe(1);
    expect(s.balanceMinor).toBe(2_500);
    expect(s.blockedCount).toBe(0);
  });
});
