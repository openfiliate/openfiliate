import { DEFAULT_TO_USD_FX_MICROS, setLiveToUsdFxMicros } from "@openfiliate/core";
import type { D1Database } from "@cloudflare/workers-types";

/**
 * Daily exchange rates for orders in another currency than the program's, when the payment provider did
 * not send the rate it used. The hourly job fetches them, `applyDataPlaneSchema` (which every request,
 * queue batch, job and workflow goes through) loads them, and `resolveFxRateMicros` uses them. The table
 * built into `@openfiliate/core` is only for a database that has never fetched any.
 *
 * Kept as one row of `maintenance_cursors`: they belong to no workspace.
 */
const ROW = "fx_rates";
const RELOAD_MS = 60 * 60_000;
const REFRESH_MS = 12 * 60 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
/** A bigger move than this in one step is held until a later fetch confirms it: a commission can't be un-paid. */
const MAX_STEP = 1.25;
const CONFIRM_AFTER_MS = 20 * 60 * 60_000;
const CONFIRM_WITHIN = 1.1;
/** With no earlier rate, only the rough built-in one can be compared. */
const MAX_FIRST_STEP = 3;

/** The European Central Bank's reference rates (about 30 currencies, each working day). */
const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
/** Currencies the ECB doesn't publish: a public-domain (CC0) daily list. */
const WORLD_URL = "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.min.json";

interface StoredFxRates {
  fetchedAt: number;
  /** US dollar micros per 1 major unit, with decimals (1 VND is 38.4). */
  rates: Record<string, number>;
  /** Unusually large moves waiting for confirmation. */
  held?: Record<string, { rate: number; since: number }>;
}

const loadedAt = new WeakMap<object, number>();

const isRate = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const withinFactor = (a: number, b: number, factor: number) => a / b <= factor && b / a <= factor;

function parseStored(value: string | null | undefined): StoredFxRates | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as StoredFxRates | null;
    if (!v || typeof v !== "object" || !v.rates || typeof v.rates !== "object") return null;
    return { fetchedAt: Number(v.fetchedAt) || 0, rates: Object.fromEntries(Object.entries(v.rates).filter(([, r]) => isRate(r))), held: v.held ?? {} };
  } catch {
    return null;
  }
}

const readStored = async (db: D1Database): Promise<StoredFxRates | null> =>
  parseStored((await db.prepare("SELECT value FROM maintenance_cursors WHERE name = ?").bind(ROW).first<{ value: string | null }>())?.value);

/** Makes the stored rates the ones `resolveFxRateMicros` uses; reads the database at most once an hour. */
export async function loadFxRates(db: D1Database, now = Date.now()): Promise<void> {
  if (!db || typeof db !== "object") return;
  const last = loadedAt.get(db);
  if (last !== undefined && now - last < RELOAD_MS) return;
  // Requests that arrive meanwhile keep using the previous rates.
  if (last !== undefined) loadedAt.set(db, now);
  try {
    const stored = await readStored(db);
    setLiveToUsdFxMicros(stored?.rates ?? null);
    loadedAt.set(db, now);
  } catch (err) {
    // An order is never refused for this: the previous (or built-in) rates stay in use.
    console.warn(JSON.stringify({ message: "fx_rates_load_failed", error: err instanceof Error ? err.message : String(err) }));
  }
}

/** ECB: units of each currency per 1 euro. */
export function parseEcbRates(xml: string): Record<string, number> {
  const perEuro: Record<string, number> = { EUR: 1 };
  for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) {
    const rate = Number(m[2]);
    if (isRate(rate)) perEuro[m[1]!] = rate;
  }
  const usd = perEuro.USD;
  if (!usd) return {};
  return Object.fromEntries(Object.entries(perEuro).map(([ccy, rate]) => [ccy, (usd / rate) * 1_000_000]));
}

/** World list: units of each currency per 1 US dollar. */
export function parseWorldRates(body: unknown): Record<string, number> {
  const usd = (body as { usd?: Record<string, unknown> } | null)?.usd;
  if (!usd || typeof usd !== "object") return {};
  const out: Record<string, number> = {};
  for (const [ccy, rate] of Object.entries(usd)) if (isRate(rate)) out[ccy.toUpperCase()] = 1_000_000 / rate;
  return out;
}

/** The next rates to use: only known currencies, and no implausible jump without a second look. */
export function mergeFxRates(previous: StoredFxRates | null, fetched: Record<string, number>, now: number): StoredFxRates {
  const rates: Record<string, number> = { ...previous?.rates };
  const held: NonNullable<StoredFxRates["held"]> = {};
  for (const ccy of Object.keys(DEFAULT_TO_USD_FX_MICROS)) {
    if (ccy === "USD" || ccy === "USDC") continue;
    const waiting = previous?.held?.[ccy];
    const next = fetched[ccy];
    if (!isRate(next)) {
      if (waiting) held[ccy] = waiting;
      continue;
    }
    const known = previous?.rates[ccy];
    const plausible = known ? withinFactor(next, known, MAX_STEP) : withinFactor(next, DEFAULT_TO_USD_FX_MICROS[ccy]!, MAX_FIRST_STEP);
    const sameAsHeld = Boolean(waiting && withinFactor(next, waiting.rate, CONFIRM_WITHIN));
    if (plausible || (sameAsHeld && now - waiting!.since >= CONFIRM_AFTER_MS)) rates[ccy] = next;
    else held[ccy] = sameAsHeld ? waiting! : { rate: next, since: now };
  }
  return { fetchedAt: now, rates, held };
}

/** For the scheduled job: fetches new rates twice a day. Returns false when nothing was due or available. */
export async function refreshFxRates(db: D1Database, opts: { now?: number; fetchImpl?: typeof fetch } = {}): Promise<boolean> {
  const now = opts.now ?? Date.now();
  const fetchImpl = opts.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const previous = await readStored(db);
  if (previous && now - previous.fetchedAt < REFRESH_MS) return false;
  const get = async (url: string) => {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${new URL(url).hostname} answered ${res.status}`);
    return res;
  };
  const [ecb, world] = await Promise.allSettled([
    get(ECB_URL).then(async (r) => parseEcbRates(await r.text())),
    get(WORLD_URL).then(async (r) => parseWorldRates(await r.json())),
  ]);
  for (const r of [ecb, world]) {
    if (r.status === "rejected") {
      console.warn(JSON.stringify({ message: "fx_rates_fetch_failed", error: r.reason instanceof Error ? r.reason.message : String(r.reason) }));
    }
  }
  const fetched = { ...(world.status === "fulfilled" ? world.value : {}), ...(ecb.status === "fulfilled" ? ecb.value : {}) };
  if (!Object.keys(fetched).length) return false;
  const next = mergeFxRates(previous, fetched, now);
  const heldNow = Object.keys(next.held ?? {});
  if (heldNow.length) console.warn(JSON.stringify({ message: "fx_rates_held_for_confirmation", currencies: heldNow }));
  await db
    .prepare("INSERT INTO maintenance_cursors (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(ROW, JSON.stringify(next), now)
    .run();
  setLiveToUsdFxMicros(next.rates);
  loadedAt.set(db, now);
  return true;
}
