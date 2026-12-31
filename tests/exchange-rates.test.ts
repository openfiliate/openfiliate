/**
 * Exchange rates used to be a table in the code that nobody updated (the Argentine peso was 63% off). They now
 * come from the European Central Bank and a public-domain list twice a day, and a provider's own rate wins.
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TO_USD_FX_MICROS, resolveFxRateMicros, setLiveToUsdFxMicros } from "../packages/core/src/index.js";
import { applyDataPlaneSchema, loadFxRates, refreshFxRates } from "../packages/db/src/index.js";
import { mergeFxRates, parseEcbRates, parseWorldRates } from "../packages/db/src/fx-rates.js";
import { parseAdaptyWebhook } from "../packages/integrations/src/adapty.js";
import { parseRevenueCatWebhook } from "../packages/integrations/src/revenuecat.js";
import { usdRateFromPrices } from "../packages/integrations/src/types.js";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 31, 8);

function memDb() {
  const sq = new DatabaseSync(":memory:");
  let reads = 0;
  const stmt = (sql: string, bound: unknown[] = []): any => ({
    bind: (...args: unknown[]) => stmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async () => {
      if (sql.includes("maintenance_cursors")) reads++;
      return sq.prepare(sql).get(...(bound as never[])) ?? null;
    },
    all: async () => ({ results: sq.prepare(sql).all(...(bound as never[])), success: true }),
    run: async () => ({ success: true, meta: { changes: Number(sq.prepare(sql).run(...(bound as never[])).changes) } }),
  });
  const db = {
    prepare: (sql: string) => stmt(sql),
    exec: async (sql: string) => (sq.exec(sql), { count: 1, duration: 0 }),
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
  } as any;
  return { db, sq, reads: () => reads };
}

const ecb = (rates: Record<string, number>) =>
  `<Cube><Cube time='2026-12-30'>${Object.entries(rates).map(([c, r]) => `<Cube currency='${c}' rate='${r}'/>`).join("")}</Cube></Cube>`;
const net = (opts: { ecb?: Record<string, number> | null; world?: Record<string, number> | null }) =>
  vi.fn(async (url: any) => {
    const data = String(url).includes("ecb.europa.eu") ? opts.ecb : opts.world;
    if (!data) return new Response("down", { status: 503 });
    return String(url).includes("ecb.europa.eu") ? new Response(ecb(data)) : Response.json({ date: "2026-12-30", usd: data });
  }) as any;

afterEach(() => setLiveToUsdFxMicros(null));

describe("sources", () => {
  it("reads the ECB's euro rates and the world list as US dollars per unit", () => {
    const e = parseEcbRates(ecb({ USD: 1.2, JPY: 180, GBP: 0.8 }));
    expect(e.EUR).toBeCloseTo(1_200_000);
    expect(e.JPY).toBeCloseTo((1.2 / 180) * 1e6);
    expect(e.GBP).toBeCloseTo(1_500_000);
    expect(parseWorldRates({ usd: { vnd: 26_000, bad: "x", zero: 0 } })).toEqual({ VND: 1e6 / 26_000 });
    expect(parseEcbRates("<html>maintenance</html>")).toEqual({});
    expect(parseWorldRates(null)).toEqual({});
  });
});

describe("refresh", () => {
  it("stores both sources (the ECB first), uses them at once and asks again only after 12 hours", async () => {
    const { db } = memDb();
    await applyDataPlaneSchema(db);
    const fetchImpl = net({ ecb: { USD: 1.2, JPY: 180 }, world: { jpy: 999, ars: 1400, eur: 0.5 } });
    expect(await refreshFxRates(db, { now: T0, fetchImpl })).toBe(true);
    expect(resolveFxRateMicros("EUR", "USD")).toBe(1_200_000);
    expect(resolveFxRateMicros("ARS", "USD")).toBe(Math.round(1e6 / 1400));
    expect(await refreshFxRates(db, { now: T0 + 11 * HOUR, fetchImpl })).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(await refreshFxRates(db, { now: T0 + 13 * HOUR, fetchImpl })).toBe(true);
  });

  it("keeps the last rates when a source is down, and changes nothing when both are", async () => {
    const { db } = memDb();
    await applyDataPlaneSchema(db);
    await refreshFxRates(db, { now: T0, fetchImpl: net({ ecb: { USD: 1.2 }, world: { ars: 1400 } }) });
    await refreshFxRates(db, { now: T0 + 13 * HOUR, fetchImpl: net({ ecb: { USD: 1.21 }, world: null }) });
    expect(resolveFxRateMicros("EUR", "USD")).toBe(1_210_000);
    expect(resolveFxRateMicros("ARS", "USD")).toBe(Math.round(1e6 / 1400));
    expect(await refreshFxRates(db, { now: T0 + 30 * HOUR, fetchImpl: net({ ecb: null, world: null }) })).toBe(false);
    expect(resolveFxRateMicros("EUR", "USD")).toBe(1_210_000);
  });

  it("holds an implausible jump until a later day confirms it", () => {
    const first = mergeFxRates(null, { EUR: 1_200_000 }, T0);
    const jump = mergeFxRates(first, { EUR: 2_400_000 }, T0 + 12 * HOUR);
    expect(jump.rates.EUR).toBe(1_200_000);
    const sameDay = mergeFxRates(jump, { EUR: 2_400_000 }, T0 + 24 * HOUR);
    expect(sameDay.rates.EUR).toBe(1_200_000);
    expect(mergeFxRates(sameDay, { EUR: 2_420_000 }, T0 + 36 * HOUR).rates.EUR).toBe(2_420_000);
    // A glitch that went away leaves nothing behind.
    expect(mergeFxRates(jump, { EUR: 1_210_000 }, T0 + 24 * HOUR)).toMatchObject({ rates: { EUR: 1_210_000 }, held: {} });
    // The very first rate is compared with the rough built-in one.
    expect(mergeFxRates(null, { EUR: 12 }, T0).rates.EUR).toBeUndefined();
  });
});

describe("use", () => {
  it("every request's database set-up loads the stored rates, at most once an hour", async () => {
    const { db, reads } = memDb();
    await applyDataPlaneSchema(db);
    await refreshFxRates(db, { now: Date.now(), fetchImpl: net({ ecb: { USD: 1.3 }, world: null }) });
    setLiveToUsdFxMicros(null);
    const other = { ...db };
    await loadFxRates(other, T0);
    expect(resolveFxRateMicros("EUR", "USD")).toBe(1_300_000);
    const before = reads();
    await loadFxRates(other, T0 + 10 * 60_000);
    expect(reads()).toBe(before);
    await loadFxRates(other, T0 + 61 * 60_000);
    expect(reads()).toBe(before + 1);
  });

  it("falls back to the built-in table, and a rate sent with the order always wins", () => {
    expect(resolveFxRateMicros("EUR", "USD")).toBe(DEFAULT_TO_USD_FX_MICROS.EUR);
    setLiveToUsdFxMicros({ EUR: 1_170_000, GBP: 1_345_000 });
    expect(resolveFxRateMicros("EUR", "USD", 1_111_000)).toBe(1_111_000);
    expect(resolveFxRateMicros("EUR", "GBP")).toBe(Math.round((1_170_000 / 1_345_000) * 1e6));
  });

  it("app-store sales use the exact dollar price the provider sent", () => {
    expect(usdRateFromPrices("JPY", 600, 3.99)).toEqual({ fxRateMicros: 6650, fxTargetCurrency: "USD" });
    expect(usdRateFromPrices("USD", 3.99, 3.99)).toBeNull();
    expect(usdRateFromPrices("JPY", 600, null as never)).toBeNull();
    expect(usdRateFromPrices("JPY", 0, 3.99)).toBeNull();
  });

  it("RevenueCat and Adapty sales carry that exact rate", () => {
    const rc = (extra: object) =>
      parseRevenueCatWebhook({
        event: { type: "INITIAL_PURCHASE", id: "e1", app_user_id: "u1", store: "APP_STORE", environment: "PRODUCTION", transaction_id: "t1", product_id: "pro", period_type: "NORMAL", event_timestamp_ms: 1, ...extra },
      }) as any;
    expect(rc({ currency: "ARS", price_in_purchased_currency: 5600, price: 3.99 })).toMatchObject({
      kind: "payment_succeeded",
      currency: "ARS",
      fxTargetCurrency: "USD",
      fxRateMicros: Math.round((3.99 / 5600) * 1e6),
    });
    expect(rc({ currency: "USD", price_in_purchased_currency: 3.99, price: 3.99 })).not.toHaveProperty("fxRateMicros");
    expect(rc({ currency: "ARS", price_in_purchased_currency: 5600 })).not.toHaveProperty("fxRateMicros");
    const ad = parseAdaptyWebhook({
      event_type: "subscription_started",
      profile_id: "p1",
      customer_user_id: "u1",
      event_properties: { store: "app_store", environment: "Production", transaction_id: "t2", currency: "TRY", price_local: 170, price_usd: 3.99, vendor_product_id: "pro" },
    }) as any;
    expect(ad).toMatchObject({ kind: "payment_succeeded", currency: "TRY", fxTargetCurrency: "USD", fxRateMicros: Math.round((3.99 / 170) * 1e6) });
  });
});
