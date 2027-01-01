import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { hmacSha256Hex } from "../packages/core/src/index.js";
import { boot, type J } from "./helpers/overlap-engine.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function shop(program: J = {}) {
  const e = await boot();
  const prg = await e.mkProgram("Shop", { autoIssueCouponOnApprove: true, buyerDiscountPercent: 20, ...program });
  const [honest, evil] = [await e.partner(prg, "honest"), await e.partner(prg, "evil")];
  const now = Date.now();
  for (const [id, aff] of [["clk_honest", honest], ["clk_evil", evil]] as const) {
    e.insert("attributed_clicks", { id, org_id: "org_default", program_id: prg, env_mode: "live", affiliate_id: aff, clicked_at: now - 1000, expires_at: now + 86_400_000 });
  }
  const pub = { Authorization: `Bearer ${await e.key({ keyType: "publishable", name: "p" })}` };
  const secret = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "s" })}` };
  const identify = (body: J, headers: J = pub) => e.call("/v1/sdk/customers/identify", { headers, body: { programId: prg, ...body } });
  const pay = (id: string, customer: string, extra: J = {}) =>
    e.call("/v1/conversions", { headers: secret, body: { programId: prg, externalOrderId: id, customerExternalId: customer, amountMinor: 10_000, currency: "USD", eventKind: "renewal", ...extra } });
  const creditedFor = (order: string) => {
    const r = e.rows("SELECT affiliate_id a FROM conversions WHERE external_order_id = ?", order)[0];
    return r ? (r.a === honest ? "honest" : "evil") : "nobody";
  };
  return { ...e, prg, honest, evil, pub, secret, identify, pay, creditedFor };
}

describe("whose customer a payment belongs to", () => {
  it("keeps a merged customer with their partner when someone registers the old id again", async () => {
    const e = await shop();
    await e.identify({ externalId: "guest_77", clickId: "clk_honest" });
    await e.pay("o1", "guest_77", { eventKind: "initial" });
    const merged = await e.call("/v1/customers/merge", { headers: e.secret, body: { programId: e.prg, fromExternalId: "guest_77", toExternalId: "acct_42" } });
    expect(merged.json.merged).toBe(true);
    await e.identify({ externalId: "guest_77", clickId: "clk_evil" });
    expect(e.rows("SELECT external_id x FROM customers")).toEqual([{ x: "acct_42" }]);
    await e.pay("o2", "guest_77");
    expect(e.creditedFor("o2")).toBe("honest");
  });

  it("credits the paying customer, not a sign-up made under their Stripe customer id", async () => {
    const e = await shop();
    await e.identify({ externalId: "user_7", clickId: "clk_honest" });
    await e.pay("o1", "user_7", { eventKind: "initial" });
    e.sq.prepare("UPDATE customers SET stripe_customer_id = 'cus_S1'").run();
    await e.identify({ externalId: "cus_S1", clickId: "clk_evil" });
    await e.identify({ externalId: "copycat", clickId: "clk_evil", email: "buyer@example.com" });
    const { customerIdentityBinds, FIND_CUSTOMER_SQL } = await import("../packages/api-engine/src/service.js");
    const find = async (ids: Parameters<typeof customerIdentityBinds>[3]) =>
      (await e.db.prepare(FIND_CUSTOMER_SQL).bind(...customerIdentityBinds("org_default", e.prg, "live", ids), "org_default").first<{ external_id: string }>())?.external_id;
    expect(await find({ externalId: "cus_S1", stripeCustomerId: "cus_S1" })).toBe("user_7");
    // An exact id is stronger than an email someone else attached first.
    const emailHash = e.rows("SELECT normalized_email_hash h FROM customers WHERE external_id = 'copycat'")[0].h;
    expect(await find({ externalId: "user_7", emailHash })).toBe("user_7");
  });

  it("lets one click attach emails to a few customers only, and never limits the brand's server", async () => {
    const e = await shop();
    for (let i = 0; i < 6; i++) await e.identify({ externalId: `lead_${i}`, email: `person${i}@example.com`, clickId: "clk_evil" });
    const withEmail = () => e.rows("SELECT COUNT(*) n FROM customers WHERE normalized_email_hash IS NOT NULL")[0].n;
    expect(e.rows("SELECT COUNT(*) n FROM customers")).toEqual([{ n: 6 }]);
    expect(withEmail()).toBe(3);
    await e.identify({ externalId: "lead_9", email: "person9@example.com", clickId: "clk_evil" }, e.secret);
    expect(withEmail()).toBe(4);
  });

  it("with signed identify, stores a browser's email only when the brand signed it", async () => {
    const e = await shop();
    const made = await e.call(`/v1/programs/${e.prg}/identify-secret`, { headers: e.owner, body: {} });
    const idSecret = made.json.data.secret as string;
    const put = await e.call(`/v1/programs/${e.prg}/identify-settings`, { method: "PUT", headers: e.owner, body: { required: true } });
    expect(put.status).toBe(200);
    const hashOf = (x: string) => e.rows("SELECT normalized_email_hash h FROM customers WHERE external_id = ?", x)[0]?.h ?? null;
    const signed = async (externalId: string, extra: J) => e.identify({ externalId, clickId: "clk_honest", identitySignature: await hmacSha256Hex(idSecret, externalId), ...extra });
    expect((await signed("u1", { email: "victim@example.com" })).status).toBe(200);
    expect(hashOf("u1")).toBeNull();
    await signed("u2", { email: "Buyer@example.com", emailSignature: await hmacSha256Hex(idSecret, "buyer@example.com") });
    expect(hashOf("u2")).toMatch(/^[0-9a-f]{64}$/);
    await signed("me@example.com", { email: "me@example.com" });
    expect(hashOf("me@example.com")).toMatch(/^[0-9a-f]{64}$/);
  });

  for (const [priority, expected] of [["click_wins", ["honest", null]], ["coupon_wins", ["evil", null]], ["split_50_50", ["honest", "evil"]]] as const) {
    it(`a code redeemed by a referred lead follows the program's rule (${priority})`, async () => {
      const e = await shop({ couponVsClickPriority: priority });
      expect(e.rows("SELECT affiliate_id a FROM coupons WHERE code = 'EVIL20'")).toEqual([{ a: e.evil }]); // made with the partner
      await e.identify({ externalId: "u1", clickId: "clk_honest" });
      const redeemed = await e.call("/v1/sdk/coupons/redeem", { headers: e.pub, body: { programId: e.prg, code: "EVIL20", customerExternalId: "u1", platform: "web" } });
      expect(redeemed.json.valid).toBe(true);
      const name = (id: string | null) => (id === null ? null : id === e.honest ? "honest" : "evil");
      const row = e.rows("SELECT affiliate_id a, secondary_affiliate_id b FROM customers")[0];
      expect([name(row.a), name(row.b)]).toEqual(expected);
    });
  }

  it("counts a body sent without a length while reading it", async () => {
    const e = await shop();
    const res = await e.call("/v1/sdk/customers/identify", { headers: e.pub, body: { programId: e.prg, externalId: "u1", eventName: "x".repeat(3 * 1024 * 1024) } });
    expect(res.status).toBe(413);
  });
});
