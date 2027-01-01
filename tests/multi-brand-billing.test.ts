/** One payment account for two brands: which brand a payment, refund or cancellation belongs to. */
import { describe, expect, it, vi } from "vitest";
import type { NormalizedBillingEvent } from "../packages/integrations/src/index.js";
import { twoBrands } from "./helpers/two-brands.js";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: class {},
}));

const setup = async () => {
  const { programsForBillingEvent } = await import("../packages/api-engine/src/billing-program.js");
  const t = await twoBrands();
  const ana = await t.partner(t.alpha, "ana");
  const ben = await t.partner(t.beta, "ben");
  const click = (id: string, program: string, affiliate: string) =>
    t.sq
      .prepare("INSERT INTO attributed_clicks (id, org_id, program_id, env_mode, affiliate_id, clicked_at, expires_at) VALUES (?, 'org_default', ?, 'live', ?, ?, ?)")
      .run(id, program, affiliate, Date.now(), Date.now() + 86_400_000);
  click("clk_a", t.alpha, ana);
  click("clk_b", t.beta, ben);
  await t.oldCoupon(t.alpha, ana, "ANA10");
  await t.oldCoupon(t.beta, ben, "BEN10");
  // Beta already has this sale and its customer.
  t.ok(
    await t.call("POST", "/v1/conversions", { programId: t.beta, externalOrderId: "in_beta", customerExternalId: "user_beta", buyerEmail: "buyer@shop.example", amountMinor: 5000, currency: "USD", referralHandle: "ben" }),
    "sale",
  );
  const names: Record<string, string> = { [t.alpha]: "alpha", [t.beta]: "beta" };
  /** Alpha is first in the list, so "beta" is never the answer by accident. */
  const where = async (event: Record<string, unknown>, org = "org_default") =>
    (await programsForBillingEvent(t.db, org, [t.alpha, t.beta], { envMode: "live", ...event } as unknown as NormalizedBillingEvent)).map((id) => names[id]);
  return { ...t, where };
};
const sale = (more: Record<string, unknown>) => ({ kind: "payment_succeeded", externalOrderId: "in_new", customerExternalId: "user_new", ...more });

describe("a payment from an account two brands share", () => {
  it("goes by the click, then the code, then the customer", async () => {
    const { where } = await setup();
    expect(await where(sale({ clickId: "clk_b" }))).toEqual(["beta"]);
    expect(await where(sale({ clickId: "clk_a" }))).toEqual(["alpha"]);
    expect(await where(sale({ candidateCouponCodes: ["ben10"] }))).toEqual(["beta"]);
    expect(await where(sale({ customerExternalId: "user_beta" }))).toEqual(["beta"]);
    expect(await where(sale({ buyerEmail: " Buyer@Shop.example " }))).toEqual(["beta"]);
  });

  it("believes the click over a code or a customer of the other brand", async () => {
    const { where } = await setup();
    expect(await where(sale({ clickId: "clk_a", couponCode: "BEN10", customerExternalId: "user_beta" }))).toEqual(["alpha"]);
    expect(await where(sale({ couponCode: "ANA10", customerExternalId: "user_beta" }))).toEqual(["alpha"]);
  });

  it("a refund follows its sale, and waits in both brands while the sale is unknown", async () => {
    const { where } = await setup();
    expect(await where({ kind: "refund_or_dispute", externalOrderId: "ch_1", additionalOrderIds: ["in_beta"] })).toEqual(["beta"]);
    expect(await where({ kind: "refund_or_dispute", externalOrderId: "in_unknown" })).toEqual(["alpha", "beta"]);
  });

  it("uses nothing from another workspace or from test data", async () => {
    const { where } = await setup();
    expect(await where(sale({ clickId: "clk_b", couponCode: "BEN10" }), "org_elsewhere")).toEqual(["alpha", "beta"]);
    expect(await where({ ...sale({ couponCode: "BEN10", customerExternalId: "user_beta" }), envMode: "test" })).toEqual(["alpha", "beta"]);
  });
});
