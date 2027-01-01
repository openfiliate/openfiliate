/** What a partner reads about an order is about their own money: on hold, available, in a payout, paid or taken back. */
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { signPayloadToken } from "../packages/core/src/index.js";
import { taxCountryOptions, taxFormContradictsCountry, taxFormForCountry } from "../packages/ui/src/components/tax-country.js";
import { twoBrands } from "./helpers/two-brands.js";

type World = Awaited<ReturnType<typeof twoBrands>>;
let w: World;
let ada = "";
const portal = async (path: string) => {
  const now = Date.now();
  const token = await signPayloadToken({ sub: ada, orgId: "org_default", programId: w.alpha, iat: now, scope: "portal_session", exp: now + 3_600_000 }, w.env.PORTAL_JWT_SECRET ?? w.env.SIGNING_SECRET);
  return w.ok(await w.call("GET", path, undefined, { Authorization: `Bearer ${token}` }), path);
};
const order = (n: string, set: string, orderStatus = "approved") => {
  w.sq.prepare(`UPDATE commissions SET ${set} WHERE conversion_id = (SELECT id FROM conversions WHERE external_order_id = ?)`).run(n);
  w.sq.prepare("UPDATE conversions SET status = ? WHERE external_order_id = ?").run(orderStatus, n);
};

describe("the partner's own status of an order", () => {
  beforeAll(async () => {
    w = await twoBrands();
    ada = await w.partner(w.alpha, "ada");
    for (const n of ["hold", "ready", "payout", "paid", "gone", "refunded"]) {
      w.ok(await w.call("POST", "/v1/conversions", { programId: w.alpha, externalOrderId: n, customerExternalId: `c-${n}`, amountMinor: 10_000, currency: "USD", referralHandle: "ada" }), n);
    }
    order("hold", "status = 'pending', matures_at = 4102444800000");
    order("ready", "status = 'approved'");
    order("payout", "status = 'locked_in_batch'");
    order("paid", "status = 'paid'");
    order("gone", "status = 'voided', reversal_code = 'reassigned'");
    order("refunded", "status = 'approved'", "partially_refunded");
  });

  it("follows the commission, not the order's approval", async () => {
    const me = await portal("/portal/api/me");
    const of = Object.fromEntries(me.conversions.map((c: any) => [c.external_order_id, [c.your_status, c.your_status_matures_at, c.your_status_reversal_code]]));
    expect(of).toEqual({
      hold: ["pending", 4102444800000, null],
      ready: ["approved", null, null],
      payout: ["locked_in_batch", null, null],
      paid: ["paid", null, null],
      gone: ["voided", null, "reassigned"],
      refunded: ["partially_refunded", null, null],
    });
  });

  it("doesn't count sales sent with the partner's name as clicks", async () => {
    expect((await portal("/portal/api/me")).topSources).toEqual([]);
    const stats = await portal("/portal/api/links/stats");
    expect(JSON.stringify(stats)).toContain("clicks");
    expect(JSON.stringify(stats)).not.toContain("referral_handle");
    expect(JSON.stringify(stats)).not.toMatch(/"clicks":[1-9]/);
  });
});

describe("the tax form for a partner's country", () => {
  it("is suggested, never guessed from nothing, and keeps a choice that can be right", () => {
    expect(taxFormForCountry("US", "DAC7", "individual")).toBe("W9");
    expect(taxFormForCountry("DE", "W9", "individual")).toBe("DAC7");
    expect(taxFormForCountry("DE", "W8BEN", "individual")).toBe("W8BEN");
    expect(taxFormForCountry("JP", "W9", "individual")).toBe("W8BEN");
    expect(taxFormForCountry("JP", "DAC7", "corporation")).toBe("W8BENE");
    expect(taxFormContradictsCountry("W9", "")).toBe(false);
    expect(taxFormContradictsCountry("W9", "DE")).toBe(true);
    expect(taxFormContradictsCountry("W8BEN", "US")).toBe(true);
  });
  it("offers every country by name, sorted in the partner's language", () => {
    const de = taxCountryOptions("de");
    expect(de).toHaveLength(249);
    expect(de.find((c) => c.code === "AT")?.name).toBe("Österreich");
    expect(de.every((c) => c.name !== c.code)).toBe(true);
    expect(new Set(de.map((c) => c.code)).size).toBe(249);
  });
});
