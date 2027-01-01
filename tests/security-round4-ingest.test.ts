import { createHmac } from "node:crypto";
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

import { boot, type J } from "./helpers/overlap-engine.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function shop() {
  const e = await boot();
  const prg = await e.mkProgram("Shop", { autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 });
  const [honest, evil] = [await e.partner(prg, "honest"), await e.partner(prg, "evil")];
  const now = Date.now();
  e.insert("attributed_clicks", { id: "clk_evil", org_id: "org_default", program_id: prg, env_mode: "live", affiliate_id: evil, clicked_at: now - 1000, expires_at: now + 86_400_000 });
  const pub = { Authorization: `Bearer ${await e.key({ keyType: "publishable", name: "p" })}` };
  const secret = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "s" })}` };
  const woo = await e.call("/v1/connectors", { headers: e.owner, body: { programId: prg, provider: "woocommerce", webhookSecret: "wc_round4" } });
  const order = async (id: number, extra: J = {}) => {
    const body = { id, status: "completed", currency: "USD", total: "100.00", total_tax: "0.00", customer_id: 0, billing: { email: "Buyer@example.com" }, date_created_gmt: new Date().toISOString().slice(0, 19), ...extra };
    const res = await e.call(`/v1/ingest/woocommerce/${woo.json.data.inbound_webhook_token}`, {
      headers: { "X-WC-Webhook-Topic": "order.updated", "X-WC-Webhook-Signature": createHmac("sha256", "wc_round4").update(JSON.stringify(body)).digest("base64") },
      body,
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json;
  };
  const credited = (id: number) => {
    const r = e.rows("SELECT affiliate_id a FROM conversions WHERE external_order_id = ?", String(id))[0];
    return r ? (r.a === honest ? "honest" : "evil") : "nobody";
  };
  return { ...e, prg, honest, evil, pub, secret, order, credited };
}

const CONNECTOR_IDS = [
  "wc_cus_aaaaaaaaaa_9", "wc_cus_9", "wc_guest_aaaaaaaaaa_500", "wc_guest_buyer@example.com", "wc_ord_12", "wc_12", "wc_aaaaaaaaaa_12", "wp_usr_4", "edd_guest_0cc175b9",
  "mepr_cus_8", "shp_cus_77", "shp_ord_77", "shp_chk_77", "wf_cus_0cc1", "wf_lead_0cc1", "wf_ord_cus_7",
  "gh_acct_583231", "gh_sponsor_583231", "hs_contact_jane@mail.io", "hs_deal_cus_9", "polar_cus_1", "crm_lead_0cc1",
];

describe("customer ids that a store connection makes", () => {
  it("can't be registered with the public key, by a click or by a code", async () => {
    const e = await shop();
    for (const externalId of CONNECTOR_IDS) {
      const res = await e.call("/v1/sdk/customers/identify", { headers: e.pub, body: { programId: e.prg, externalId, clickId: "clk_evil" } });
      expect([externalId, res.status, res.json.error?.code]).toEqual([externalId, 400, "reserved_customer_id"]);
    }
    const lead = await e.call("/v1/sdk/leads", { headers: e.pub, body: { programId: e.prg, customerExternalId: " wc_cus_9 ", clickId: "clk_evil" } });
    expect(lead.status).toBe(400);
    const redeemed = await e.call("/v1/sdk/coupons/redeem", { headers: e.pub, body: { programId: e.prg, code: "EVIL20", customerExternalId: "wc_cus_9", platform: "web" } });
    expect([redeemed.status, redeemed.json.valid, redeemed.json.error?.code]).toEqual([400, false, "reserved_customer_id"]);
    expect(e.rows("SELECT external_id FROM customers")).toEqual([]);
  });

  it("still work from the brand's server, and a brand's own ids are never mistaken for them", async () => {
    const e = await shop();
    const identify = async (headers: J, externalId: string) => (await e.call("/v1/sdk/customers/identify", { headers, body: { programId: e.prg, externalId, clickId: "clk_evil" } })).status;
    expect(await identify(e.secret, "wc_cus_9")).toBe(200);
    for (const own of ["wf_8841", "wc_admin", "shp_8841", "user_wc_cus_9", "42"]) expect([own, await identify(e.pub, own)]).toEqual([own, 200]);
  });
});

describe("WooCommerce orders from guests", () => {
  it("are not tied to an id made from the buyer's email, which anyone who knows it could have registered", async () => {
    const e = await shop();
    // Registered before public keys were refused: only the id, no proven email.
    e.insert("customers", { id: "cus_claim", org_id: "org_default", program_id: e.prg, env_mode: "live", external_id: "wc_guest_buyer@example.com", affiliate_id: e.evil, subscription_status: "lead", attribution_method: "link_click", click_id: "clk_evil", created_at: 1, updated_at: 1 });
    await e.order(600);
    expect(e.credited(600)).toBe("nobody");
  });

  it("a guest recorded under the older id keeps their partner, and their old orders still refund", async () => {
    const e = await shop();
    await e.order(5501, { coupon_lines: [{ code: "HONEST20" }] });
    expect(e.credited(5501)).toBe("honest");
    e.sq.prepare("UPDATE customers SET external_id = 'wc_guest_buyer@example.com'").run();
    await e.settle();

    await e.order(5501, { coupon_lines: [{ code: "HONEST20" }] }); // the same order again
    await e.order(5502); // the same guest comes back, without a code
    expect(e.credited(5502)).toBe("honest");
    expect(e.rows("SELECT external_id x FROM customers")).toEqual([{ x: "wc_guest_buyer@example.com" }]);
    expect(e.rows("SELECT COUNT(*) n FROM conversions")).toEqual([{ n: 2 }]);

    await e.order(5501, { status: "refunded", refunds: [{ id: 9, total: "-100.00" }] });
    const refunded = (id: number) => e.rows("SELECT refunded_amount_minor r FROM conversions WHERE external_order_id = ?", String(id))[0].r;
    expect([refunded(5501), refunded(5502)]).toEqual([10_000, 0]);
  });
});

describe("the landing address kept with a click", () => {
  const PRIVATE = "email=a%40b.co&token=s3cret&order_key=wc_order_x&via=evil";

  it("keeps the page, campaign tags and ad click ids, and nothing else the page's address carried", async () => {
    const e = await shop();
    const stored = () => e.rows("SELECT landing_url u FROM attributed_clicks WHERE id != 'clk_evil' ORDER BY rowid DESC LIMIT 1")[0].u;
    await e.call("/v1/sdk/clicks", { headers: e.pub, body: { programId: e.prg, handle: "evil", landingUrl: `https://shop.brand.co/reset?${PRIVATE}&utm_source=yt&utm_medium=video#access_token=abc` } });
    expect(stored()).toBe("https://shop.brand.co/reset?utm_source=yt&utm_medium=video");
    expect(e.rows("SELECT utm_source s, utm_medium m FROM attributed_clicks WHERE id != 'clk_evil'")).toEqual([{ s: "yt", m: "video" }]);

    await e.call("/v1/sdk/coupons/validate", { headers: e.pub, body: { programId: e.prg, code: "EVIL20", landingUrl: `https://shop.brand.co/cart?${PRIVATE}` } });
    expect(stored()).toBe("https://shop.brand.co/cart");

    await e.call("/v1/links", { headers: e.owner, body: { programId: e.prg, affiliateId: e.evil, shortSlug: "evil-r4", destinationUrl: "https://shop.brand.co/pricing" } });
    await e.call(`/r/evil-r4?${PRIVATE}&gclid=abc`, { method: "GET" });
    expect(stored()).toBe("https://shop.brand.co/pricing?gclid=abc");
  });

  it("still shows the ad checks everything they read", async () => {
    const { clickLandingUrl, detectPaidSocialAdClick } = await import("../packages/core/src/index.js");
    expect(clickLandingUrl("https://x.co/?q=acme+shoes&gclid=1&keyword=acme")).toBe("https://x.co/?q=acme+shoes&gclid=1&keyword=acme");
    expect(clickLandingUrl("https://x.co/?q=my+illness&p=2")).toBe("https://x.co/");
    expect(clickLandingUrl("https://x.co/?UTM_Medium=CPC&hsa_kw=acme")).toBe("https://x.co/?UTM_Medium=CPC&hsa_kw=acme");
    for (const u of ["https://x.co/?ttclid=&ttclid=abc", "https://x.co/?ScCid=1", "https://x.co/?utm_medium=organic&utm_medium=paid_social&a=1"]) {
      expect(detectPaidSocialAdClick(u)).not.toBeNull();
      expect(detectPaidSocialAdClick(clickLandingUrl(u)!)).toEqual(detectPaidSocialAdClick(u));
    }
    expect(clickLandingUrl("https://me:pw@x.co/a?b=1")).toBe("https://x.co/a");
    expect([clickLandingUrl(null), clickLandingUrl("  ")]).toEqual([null, null]);
  });
});
