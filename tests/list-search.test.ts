/** Orders, commissions and customers are found by the server: far beyond the newest page, within one brand. */
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { twoBrands } from "./helpers/two-brands.js";

type World = Awaited<ReturnType<typeof twoBrands>>;
let w: World;
const insert = (table: string, row: Record<string, unknown>) => {
  const keys = Object.keys(row);
  w.sq.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
};
const get = async (path: string) => (await w.call("GET", path)).json;
const orders = async (q: string) => (await get(`/v1/conversions?programId=${w.alpha}&${q}`)).data.map((r: any) => r.external_order_id);

beforeAll(async () => {
  w = await twoBrands();
  for (const [id, prg, name] of [["aff_old", w.alpha, "Olivia Old"], ["aff_new", w.alpha, "Nora New"], ["aff_beta", w.beta, "Olivia Beta"]] as const)
    insert("affiliates", { id, org_id: "org_default", program_id: prg, env_mode: "live", status: "active", email: `${id}@p.example.org`, normalized_email: `${id}@p.example.org`, display_name: name, referral_handle: id, created_at: 1 });
  for (const prg of [w.alpha, w.beta]) insert("customers", { id: `cus_${prg}`, org_id: "org_default", program_id: prg, env_mode: "live", external_id: "c-1", affiliate_id: prg === w.beta ? "aff_beta" : "aff_old", attribution_method: "link_click", subscription_status: "active", created_at: 0, updated_at: 0 });
  const sale = (n: number, prg: string, aff: string, order: string, status = "approved") => {
    insert("conversions", { id: `cnv_${prg}_${n}`, org_id: "org_default", program_id: prg, env_mode: "live", affiliate_id: aff, customer_id: `cus_${prg}`, original_gross_minor: 1000, external_order_id: order, external_event_id: `k_${prg}_${n}`, event_kind: "one_time", channel: "web", original_currency: "USD", base_currency: "USD", gross_amount_minor: 1000, net_basis_amount_minor: 1000, status, matures_at: 1, created_at: n });
    insert("commissions", { id: `com_${prg}_${n}`, org_id: "org_default", program_id: prg, env_mode: "live", affiliate_id: aff, conversion_id: `cnv_${prg}_${n}`, commission_tier: 1, amount_minor: 100, original_amount_minor: 100, ledger_tx_id: `jtx_${prg}_${n}`, updated_at: n, currency: "USD", status: status === "flagged_hold" ? "flagged_hold" : "approved", matures_at: 1, created_at: n });
  };
  sale(1, w.alpha, "aff_old", "#1043");
  sale(2, w.alpha, "aff_old", "ORD-7", "flagged_hold");
  sale(3, w.alpha, "aff_old", "R-1", "voided");
  for (let i = 0; i < 140; i++) sale(100 + i, w.alpha, "aff_new", `N-${i}`);
  sale(1, w.beta, "aff_beta", "#1043");
});

describe("finding an order that isn't among the newest", () => {
  it("by its number, with or without #, in any case, in this brand only", async () => {
    expect((await orders("limit=100")).includes("#1043")).toBe(false);
    expect(await orders("q=1043")).toEqual(["#1043"]);
    expect(await orders("q=%231043")).toEqual(["#1043"]);
    expect(await orders("q=ord-7")).toEqual(["ORD-7"]);
    expect(await orders("q=100%25")).toEqual([]);
  });

  it("by the partner's name, handle or email", async () => {
    expect(await orders("q=olivia")).toEqual(["R-1", "ORD-7", "#1043"]);
    expect(await orders("q=%40aff_old")).toHaveLength(3);
    expect(await orders("q=aff_old%40p.example")).toHaveLength(3);
  });

  it("by one or more statuses, and refuses an unknown one", async () => {
    expect(await orders("status=flagged_hold")).toEqual(["ORD-7"]);
    expect(await orders("status=voided,flagged_hold")).toEqual(["R-1", "ORD-7"]);
    expect((await w.call("GET", `/v1/conversions?programId=${w.alpha}&status=voided,nope`)).status).toBe(400);
    expect((await w.call("GET", `/v1/conversions?programId=${w.alpha}&status=,`)).status).toBe(400);
  });
});

describe("rows say who and what they are about", () => {
  it("orders and commissions carry the partner's name; commissions their order number", async () => {
    const [cv] = (await get(`/v1/conversions?programId=${w.alpha}&q=1043`)).data;
    expect(cv).toMatchObject({ partner_name: "Olivia Old", partner_handle: "aff_old" });
    expect((await get(`/v1/conversions/${cv.id}`)).data).toMatchObject({ partner_name: "Olivia Old" });
    const ofOrder = (await get(`/v1/commissions?conversionId=${cv.id}`)).data;
    expect(ofOrder).toHaveLength(1);
    expect(ofOrder[0]).toMatchObject({ external_order_id: "#1043", partner_name: "Olivia Old" });
    expect((await get(`/v1/commissions?programId=${w.alpha}&q=1043`)).data).toHaveLength(1);
    expect((await get(`/v1/commissions?programId=${w.alpha}&affiliateId=aff_old`)).data).toHaveLength(3);
  });

  it("links and codes of one partner", async () => {
    for (const a of ["aff_old", "aff_new"]) insert("referral_links", { id: `lnk_${a}`, org_id: "org_default", program_id: w.alpha, affiliate_id: a, short_slug: a, destination_url: "https://alpha.example", created_at: 1 });
    expect((await get(`/v1/links?programId=${w.alpha}&affiliateId=aff_old`)).data.map((l: any) => l.id)).toEqual(["lnk_aff_old"]);
    expect((await w.call("GET", `/v1/coupons?programId=${w.alpha}&affiliateId=aff_old`)).status).toBe(200);
    expect((await w.call("GET", `/v1/programs/${w.alpha}/payout-requests?affiliateId=aff_old`)).status).toBe(200);
  });
});
