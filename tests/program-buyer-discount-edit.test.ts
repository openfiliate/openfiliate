/**
 * A program's buyer discount is stored as a label and a percentage. Editing one used to leave the other
 * behind, so stores that read the percentage kept the previous discount.
 */
import { describe, expect, it } from "vitest";
import { effectiveBuyerDiscountLabel, percentOffFromDiscountLabel, resolveBuyerDiscountEdit } from "../packages/core/src/index.js";

const row = (label: string | null, percent: number | null) => ({ buyer_discount_label: label, buyer_discount_percent: percent });

describe("resolveBuyerDiscountEdit", () => {
  it("the one that wasn't sent follows the other", () => {
    expect(resolveBuyerDiscountEdit(row("20% OFF", 20), { buyerDiscountLabel: "25% off your first order" })).toEqual({ label: "25% off your first order", percent: 25 });
    expect(resolveBuyerDiscountEdit(row("20% off your first order", 20), { buyerDiscountPercent: 30 })).toEqual({ label: "30% off your first order", percent: 30 });
    expect(resolveBuyerDiscountEdit(row("20% OFF", 20), { buyerDiscountPercent: 0 })).toEqual({ label: "", percent: 0 });
    expect(resolveBuyerDiscountEdit(row("20% OFF", 20), { buyerDiscountLabel: "" })).toEqual({ label: "", percent: 0 });
    expect(resolveBuyerDiscountEdit(row("20% OFF", 20), { buyerDiscountLabel: "Free gift" })).toEqual({ label: "Free gift", percent: 0 });
  });

  it("repairs a percentage left behind earlier, and keeps what wasn't edited", () => {
    expect(resolveBuyerDiscountEdit(row("10% OFF", 20), { buyerDiscountLabel: "10% OFF" })).toEqual({ label: "10% OFF", percent: 10 });
    expect(resolveBuyerDiscountEdit(row("Free gift", 15), { buyerDiscountLabel: "Free gift" })).toEqual({ label: "Free gift", percent: 15 });
    expect(resolveBuyerDiscountEdit(row("10% OFF", 20), {})).toEqual({ label: "10% OFF", percent: 20 });
    expect(resolveBuyerDiscountEdit(row("Free gift", 10), { buyerDiscountPercent: 12 })).toEqual({ label: "Free gift", percent: 12 });
    expect(resolveBuyerDiscountEdit(row("20% OFF", 20), { buyerDiscountLabel: "Spring sale", buyerDiscountPercent: 5 })).toEqual({ label: "Spring sale", percent: 5 });
    expect(resolveBuyerDiscountEdit(null, {})).toEqual({ label: "20% OFF", percent: 20 });
  });

  it("states the discount new codes get", () => {
    expect(effectiveBuyerDiscountLabel({ label: " 15% OFF ", percent: 20 })).toBe("15% OFF");
    expect(effectiveBuyerDiscountLabel({ label: "", percent: 12 })).toBe("12% OFF");
    expect(effectiveBuyerDiscountLabel({ label: "", percent: 0 })).toBe("");
    expect(percentOffFromDiscountLabel("12.5% off")).toBe(12.5);
    expect(percentOffFromDiscountLabel("150% better")).toBeNull();
  });
});
