/** Reports over several brands: no money added across currencies, no empty report for a mistyped program, and a check for clicks that land on another brand's site. */
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { clicksOnOtherSites } from "../packages/api-engine/src/analytics-store.js";
import { twoBrands } from "./helpers/two-brands.js";

type Env = Awaited<ReturnType<typeof twoBrands>>;
const UA = { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15" };

/** Alpha sells twice (USD 100 + 50), Beta once (80 of its own currency). */
async function withSales(betaCurrency: string) {
  const e = await twoBrands({ betaCurrency });
  const partners = { [e.alpha]: await e.partner(e.alpha, "maya"), [e.beta]: await e.partner(e.beta, "ben") };
  const sale = async (programId: string, order: string, amountMinor: number, currency: string) => {
    e.ok(await e.call("POST", "/v1/customers", { programId, externalId: `c_${order}`, affiliateId: partners[programId] }), "customer");
    e.ok(await e.call("POST", "/v1/conversions", { programId, externalOrderId: order, customerExternalId: `c_${order}`, amountMinor, currency }), "sale");
  };
  await sale(e.alpha, "a1", 10_000, "USD");
  await sale(e.alpha, "a2", 5_000, "USD");
  await sale(e.beta, "b1", 8_000, betaCurrency);
  return e;
}
const sum = (rows: Array<Record<string, any>>, k: string) => rows.reduce((n, r) => n + Number(r[k] ?? 0), 0);

describe("money over several programs", () => {
  it("puts the programs side by side, each in its own currency, and shows a program-limited key its own only", async () => {
    const e = await withSales("EUR");
    const r = await e.call("GET", "/v1/analytics/programs");
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject([
      { programId: e.alpha, name: "Alpha", currency: "USD", website: "https://alpha.example", activePartners: 1, conversions: 2, netRevenueMinor: 15_000 },
      { programId: e.beta, name: "Beta", currency: "EUR", website: "https://beta.example", activePartners: 1, conversions: 1, netRevenueMinor: 8_000 },
    ]);
    const limited = await e.key({ programId: e.beta, scopes: ["programs:read"] });
    const own = await e.call("GET", "/v1/analytics/programs", undefined, limited);
    expect(own.json.data.map((p: { programId: string }) => p.programId)).toEqual([e.beta]);
    // To-dos per program, by the review queue's rules. A key that can't read partners gets no count of them.
    e.ok(await e.call("POST", "/v1/affiliates", { programId: e.beta, email: "new@partner.example", displayName: "New", referralHandle: "newcomer", autoApprove: false }), "applicant");
    await e.db.prepare("UPDATE affiliates SET status = 'pending' WHERE program_id = ? AND referral_handle = 'newcomer'").bind(e.beta).run();
    expect((await e.call("GET", "/v1/analytics/programs")).json.data.map((p: { toReview: number }) => p.toReview)).toEqual([0, 1]);
    expect((await e.call("GET", `/v1/review-queue?programId=${e.beta}`)).json.totalOpen).toBe(1);
    expect((await e.call("GET", "/v1/analytics/programs", undefined, limited)).json.data[0].toReview).toBe(0);
    // An earlier range has no sales, but still lists every program.
    const before = (await e.call("GET", "/v1/analytics/programs?fromMs=1000&toMs=2000")).json.data;
    expect(before).toMatchObject([{ conversions: 0, netRevenueMinor: 0, commissionsMinor: 0 }, { conversions: 0, netRevenueMinor: 0, commissionsMinor: 0 }]);
  });

  it("adds it up while the currency is the same", async () => {
    const e = await withSales("USD");
    const o = (await e.call("GET", "/v1/analytics/overview")).json;
    expect(o).toMatchObject({ mixedCurrencies: false });
    expect(o.totalsByCurrency).toMatchObject([{ currency: "USD", conversionsTotal: 3, grossRevenueMinor: 23_000 }]);
    const f = (await e.call("GET", "/v1/analytics/funnel")).json.data;
    expect(f).toMatchObject({ currency: "USD", mixedCurrencies: false, revenueByCurrency: [{ currency: "USD", revenueMinor: 23_000 }] });
    expect(f.totals.revenueMinor).toBe(23_000);
  });

  it("never adds dollars to euros: totals are in the currency with the most sales, and every currency has its own", async () => {
    const e = await withSales("EUR");
    for (const [programId, currency, pending] of [[e.alpha, "USD", 3_000], [e.beta, "EUR", 1_600]])
      await e.db
        .prepare(
          "INSERT OR REPLACE INTO affiliate_balances_projection (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, updated_at) SELECT org_id, program_id, 'live', id, ?, ?, 1 FROM affiliates WHERE program_id = ?",
        )
        .bind(currency, pending, programId)
        .run();
    const o = (await e.call("GET", "/v1/analytics/overview")).json;
    expect(o.mixedCurrencies).toBe(true);
    const by = Object.fromEntries(o.totalsByCurrency.map((t: any) => [t.currency, t]));
    expect(by.USD).toMatchObject({ conversionsTotal: 2, grossRevenueMinor: 15_000 });
    expect(by.EUR).toMatchObject({ conversionsTotal: 1, grossRevenueMinor: 8_000 });
    expect(by.EUR.balances).toMatchObject({ pending_minor: 1_600, payable_minor: 0 });
    expect(o.balances).toMatchObject({ pending_minor: 3_000 });
    // Money owed to partners is only for those who may read the ledger.
    const reader = (await e.call("GET", "/v1/analytics/overview", undefined, await e.key({ scopes: ["programs:read"] }))).json;
    expect(reader.totalsByCurrency.map((t: any) => t.balances)).toEqual([null, null]);
    expect(JSON.stringify(o)).not.toContain("23000");

    const f = (await e.call("GET", "/v1/analytics/funnel")).json.data;
    expect(f).toMatchObject({ currency: "USD", mixedCurrencies: true });
    expect(f.totals).toMatchObject({ firstSales: 3, revenueMinor: 15_000 });
    expect(f.revenueByCurrency).toEqual(expect.arrayContaining([{ currency: "USD", revenueMinor: 15_000 }, { currency: "EUR", revenueMinor: 8_000 }]));

    const p = (await e.call("GET", "/v1/analytics/conversion-paths")).json.data;
    expect(p).toMatchObject({ customers: 3, currency: "USD", mixedCurrencies: true });
    expect(sum(p.partners, "creditedRevenueMinor")).toBe(15_000);

    // One program has one currency: its own numbers, without the workspace's extra fields getting in the way.
    const beta = (await e.call("GET", `/v1/analytics/funnel?programId=${e.beta}`)).json.data;
    expect(beta).toMatchObject({ currency: "EUR", mixedCurrencies: false });
    expect(beta.totals.revenueMinor).toBe(8_000);

    const partners = (await e.call("GET", "/v1/analytics/reports/partners")).json.data as Array<Record<string, any>>;
    expect(new Set(partners.map((r) => r.currency))).toEqual(new Set(["USD", "EUR"]));
    const one = (await e.call("GET", `/v1/analytics/reports/partners?programId=${e.beta}`)).json.data as Array<Record<string, any>>;
    expect(one.length).toBeGreaterThan(0);
    for (const r of one) expect(r).not.toHaveProperty("currency");
  });

  it("answers 404 for a program that isn't in the workspace, not a page of zeros", async () => {
    const e = await twoBrands();
    for (const path of ["overview", "funnel", "conversion-paths", "tracking-health", "reports/partners", "reports/partners/export.csv"]) {
      const r = await e.call("GET", `/v1/analytics/${path}?programId=prg_nope`);
      expect(r.status, path).toBe(404);
      expect(r.json.error.code, path).toBe("program_not_found");
    }
  });
});

describe("tracking health: clicks on another brand's site", () => {
  const check = (r: { json: Record<string, any> }) => r.json.data.checks.find((c: any) => c.id === "clicks_on_other_sites");
  const visit = async (e: Env, n: number, programId: string, handle: string, landingUrl: string) => {
    const pk = { ...UA, ...(await e.key({ keyType: "publishable", programId })) };
    for (let i = 0; i < n; i++) e.ok(await e.call("POST", "/v1/sdk/clicks", { handle, landingUrl }, { ...pk, "cf-connecting-ip": `203.0.${i}.7` }), "click");
  };

  it("names the site and the brand it belongs to", async () => {
    const e = await twoBrands();
    await e.partner(e.alpha, "maya");
    await visit(e, 3, e.alpha, "maya", "https://www.alpha.example/?via=maya");
    expect(check(await e.call("GET", "/v1/analytics/tracking-health"))).toMatchObject({ status: "ok", value: 0, sites: [] });

    // Alpha's key pasted into Beta's site.
    await visit(e, 5, e.alpha, "maya", "https://beta.example/pricing?via=maya");
    await visit(e, 1, e.alpha, "maya", "https://somewhere.example/?via=maya");
    const c = check(await e.call("GET", `/v1/analytics/tracking-health?programId=${e.alpha}`));
    expect(c).toMatchObject({ unit: "share", status: "warn", detail: { count: 6, onOtherPrograms: 5, onUnknownSites: 1 } });
    expect(c.sites).toEqual([
      { host: "beta.example", clicks: 5, programId: e.alpha, kind: "other_program", siteProgramId: e.beta, siteProgramName: "Beta" },
      { host: "somewhere.example", clicks: 1, programId: e.alpha, kind: "unknown", siteProgramId: null, siteProgramName: null },
    ]);
    // A key limited to Alpha learns that something is wrong, not what else the workspace runs.
    const limited = await e.call("GET", "/v1/analytics/tracking-health", undefined, await e.key({ programId: e.alpha }));
    expect(check(limited).status).toBe("warn");
    expect(JSON.stringify(limited.json)).not.toContain(e.beta);
    expect(JSON.stringify(limited.json)).not.toContain("Beta");
  });

  it("counts a brand's subdomains, app store pages and local hosts as its own", () => {
    const p = (id: string, site: string, extra = {}) => ({ id, name: id, currency: "USD", status: "active", primary_landing_url: site, ...extra }) as never;
    const programs = [p("a", "https://alpha.example", { ios_app_store_url: "https://apps.apple.com/app/id1" }), p("b", "https://shop.alpha.example")];
    const r = clicksOnOtherSites(programs, [
      { program_id: "a", host: "app.alpha.example", n: 4 },
      { program_id: "a", host: "apps.apple.com", n: 2 },
      { program_id: "a", host: "localhost:3000", n: 9 },
      { program_id: "a", host: "shop.alpha.example", n: 1 },
      { program_id: "b", host: "alpha.example", n: 3 },
    ]);
    // Two brands under one domain: each page belongs to the closest one.
    expect(r.sites.map((s) => [s.programId, s.host, s.kind])).toEqual([
      ["b", "alpha.example", "other_program"],
      ["a", "shop.alpha.example", "other_program"],
    ]);
    expect(r.total).toBe(10);
  });
});
