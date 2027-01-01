/** The same sales give the same totals on Home, in Reports, per program and to an AI assistant. */
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { periodBefore } from "../packages/api-engine/src/analytics-store.js";
import { percentChange } from "../packages/ui/src/components/PeriodChange.js";
import { twoBrands } from "./helpers/two-brands.js";

type World = Awaited<ReturnType<typeof twoBrands>>;
let w: World;
const insert = (table: string, row: Record<string, unknown>) => {
  const keys = Object.keys(row);
  w.sq.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
};
const get = async (path: string) => (await w.call("GET", path)).json;

beforeAll(async () => {
  w = await twoBrands();
  insert("affiliates", { id: "aff_1", org_id: "org_default", program_id: w.alpha, env_mode: "live", status: "active", email: "a@p.example.org", normalized_email: "a@p.example.org", display_name: "Ada", referral_handle: "ada", created_at: 1 });
  insert("customers", { id: "cus_1", org_id: "org_default", program_id: w.alpha, env_mode: "live", external_id: "c-1", affiliate_id: "aff_1", attribution_method: "link_click", subscription_status: "active", created_at: 1, updated_at: 1 });
  const at = Date.now() - 3_600_000;
  // gross, what commission is based on (tax and fees off), refunded, status
  const sales: Array<[number, number, number, string]> = [
    [12_000, 10_000, 0, "approved"],
    [6_000, 5_000, 2_000, "partially_refunded"],
    [9_000, 8_000, 8_000, "clawed_back"],
    [7_000, 7_000, 0, "voided"],
    [3_000, 3_000, 0, "rejected"],
  ];
  sales.forEach(([gross, net, refunded, status], n) =>
    insert("conversions", { id: `cnv_${n}`, org_id: "org_default", program_id: w.alpha, env_mode: "live", affiliate_id: "aff_1", customer_id: "cus_1", external_order_id: `O-${n}`, external_event_id: `e-${n}`, event_kind: "one_time", channel: "web", original_currency: "USD", base_currency: "USD", original_gross_minor: gross, gross_amount_minor: gross, net_basis_amount_minor: net, refunded_amount_minor: refunded, status, matures_at: 1, created_at: at + n }),
  );
});

describe("net sales: commission basis minus refunds, without orders taken back", () => {
  it("13,000 everywhere, for all time and for a period", async () => {
    const day = 86_400_000;
    const range = `fromMs=${Date.now() - 7 * day}&toMs=${Date.now() + day}`;
    for (const q of ["", `&${range}`]) {
      const overview = await get(`/v1/analytics/overview?programId=${w.alpha}${q}`);
      expect(overview).toMatchObject({ netRevenueMinor: 13_000, conversionsTotal: 2 });
      const reports = await get(`/v1/analytics/funnel?programId=${w.alpha}${q}`);
      const funnel = reports.data ?? reports;
      expect(funnel.revenueMinor ?? funnel.totals?.revenueMinor).toBe(13_000);
      const perProgram = (await get(`/v1/analytics/programs?x=1${q}`)).data.find((p: any) => (p.programId ?? p.id) === w.alpha);
      expect(perProgram.netRevenueMinor).toBe(13_000);
    }
    const call = await w.call("POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_program_metrics", arguments: { programId: w.alpha } } });
    const channels = JSON.stringify(call.json);
    expect(channels).toMatch(/net_minor[^0-9]+13000/);
  });
});

describe("the same length of time right before", () => {
  const day = 86_400_000;
  const insertSale = (id: string, program: string, at: number, net: number, status = "approved") => {
    insert("conversions", { id, org_id: "org_default", program_id: program, env_mode: "live", affiliate_id: "aff_1", customer_id: "cus_1", external_order_id: id, external_event_id: id, event_kind: "one_time", channel: "web", original_currency: "USD", base_currency: "USD", original_gross_minor: net, gross_amount_minor: net, net_basis_amount_minor: net, refunded_amount_minor: 0, status, matures_at: 1, created_at: at });
    insert("commissions", { id: `com_${id}`, org_id: "org_default", program_id: program, env_mode: "live", affiliate_id: "aff_1", conversion_id: id, amount_minor: net / 10, original_amount_minor: net / 10, currency: "USD", status: status === "voided" ? "voided" : "pending", ledger_tx_id: `tx_${id}`, matures_at: at, created_at: at, updated_at: at });
  };

  it("counts up to the millisecond the chosen period begins, without orders taken back", async () => {
    const to = Date.now() - 100 * day;
    const from = to - 30 * day;
    insertSale("now_1", w.alpha, from, 4_000);
    insertSale("then_1", w.alpha, from - 1, 1_000);
    insertSale("then_2", w.alpha, from - 30 * day, 2_000);
    insertSale("then_void", w.alpha, from - day, 9_000, "voided");
    insertSale("earlier", w.alpha, from - 30 * day - 1, 7_000);
    const q = `fromMs=${from}&toMs=${to}`;

    const overview = await get(`/v1/analytics/overview?programId=${w.alpha}&${q}&compare=previous_period`);
    expect(overview).toMatchObject({
      netRevenueMinor: 4_000,
      totalCommissionsMinor: 400,
      previous: { fromMs: from - 30 * day, toMs: from - 1, conversionsTotal: 2, netRevenueMinor: 3_000, totalCommissionsMinor: 300 },
    });

    const compared = await get(`/v1/analytics/programs?${q}&compare=previous_period`);
    expect(compared.previousRange).toEqual({ fromMs: from - 30 * day, toMs: from - 1 });
    expect(compared.data.find((p: any) => p.programId === w.alpha)).toMatchObject({ netRevenueMinor: 4_000, previous: { conversions: 2, netRevenueMinor: 3_000, commissionsMinor: 300 } });
    // The other brand sold nothing then: zeros, never the first brand's figures.
    expect(compared.data.find((p: any) => p.programId === w.beta).previous).toEqual({ conversions: 0, netRevenueMinor: 0, commissionsMinor: 0 });
  });

  it("is only there when asked for, and never for all time", async () => {
    expect(await get(`/v1/analytics/overview?programId=${w.alpha}&fromMs=1&toMs=${Date.now()}`)).not.toHaveProperty("previous");
    expect(await get(`/v1/analytics/overview?programId=${w.alpha}&compare=previous_period`)).not.toHaveProperty("previous");
    expect((await get("/v1/analytics/programs?compare=previous_period")).data[0]).not.toHaveProperty("previous");
  });

  it("is left out when the plan's history doesn't reach that far", () => {
    const now = Date.now();
    const range = { fromMs: now - 30 * day, toMs: now };
    expect(periodBefore(range, now - 90 * day)).toEqual({ fromMs: now - 60 * day, toMs: now - 30 * day - 1 });
    expect(periodBefore(range, now - 45 * day)).toBeNull();
  });

  it("shows a percentage only when there is something to compare with", () => {
    expect([percentChange(12, 10), percentChange(5, 10), percentChange(10, 10), percentChange(5, 0), percentChange(0, 0)]).toEqual([20, -50, 0, null, null]);
  });
});
