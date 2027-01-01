/**
 * Program analytics beyond the classic reports: the funnel (clicks → sign-ups → first sales, with the
 * median and slow tail of the time between steps, broken down by partner, channel, country or device)
 * and tracking health (is data arriving, and is it complete). Every query is scoped by org and mode.
 * Clicks come from the daily rollups (kept indefinitely) for totals and partners, and from raw clicks
 * (kept for the click retention period) for channel, country and device.
 */

import { CONSENT_REQUIRED_COUNTRIES } from "@openfiliate/core";
import { programForSite, siteHost } from "@openfiliate/db";
import { loadFailedPayouts, loadOpenPayoutRuns } from "./payout-readiness.js";
import { loadTrackingIssues } from "./tracking-issues.js";

type Scope = { orgId: string; envMode: "live" | "test" };

export interface ReportProgram {
  id: string;
  name: string;
  currency: string;
  status: string;
  primary_landing_url: string | null;
}

/** The programs a report covers, running ones first, oldest first. Empty when `programId` isn't one of the workspace's. */
export async function loadReportPrograms(db: Pick<D1Database, "prepare">, orgId: string, programId: string | null): Promise<ReportProgram[]> {
  const stmt = programId
    ? db.prepare("SELECT id, name, currency, status, primary_landing_url FROM programs WHERE id = ? AND org_id = ? LIMIT 1").bind(programId, orgId)
    : db
        .prepare(
          "SELECT id, name, currency, status, primary_landing_url FROM programs WHERE org_id = ? ORDER BY (status = 'archived') ASC, created_at ASC, id ASC LIMIT 1000",
        )
        .bind(orgId);
  return (await stmt.all<ReportProgram>()).results;
}

export interface ReportCurrency {
  /** The currency of the report's single money totals. */
  currency: string;
  /** Amounts in other currencies were left out of the single totals; the per-currency list has them. */
  mixedCurrencies: boolean;
}

/**
 * Each program has one currency for good, so a report on one program has one currency. A report on a whole workspace
 * can meet several, and 100 yen plus 100 dollars is not 200 of anything: the single totals then cover the currency
 * with the most sales, and the other currencies stand next to it. `seen` counts sales per currency found.
 */
export function reportCurrency(programs: readonly ReportProgram[], seen: ReadonlyMap<string, number>): ReportCurrency {
  const own = [...new Set(programs.map((p) => p.currency))];
  const currency = own[0] ?? "USD";
  if (own.length <= 1 || seen.size === 0) return { currency, mixedCurrencies: false };
  const rank = (c: string) => (own.includes(c) ? own.indexOf(c) : own.length);
  const [most] = [...seen].sort(([a, x], [b, y]) => y - x || rank(a) - rank(b) || a.localeCompare(b));
  return { currency: most![0], mixedCurrencies: seen.size > 1 };
}

export interface ProgramFigures {
  programId: string;
  name: string;
  status: string;
  /** The program's own currency: amounts of two programs are only comparable when it is the same. */
  currency: string;
  website: string | null;
  activePartners: number;
  clicks: number;
  conversions: number;
  netRevenueMinor: number;
  commissionsMinor: number;
  /** The period of the same length right before, when asked for and within the plan's history. */
  previous?: PeriodTotals;
  /** Open to-dos, whatever the range: applications, held orders, deliverables, deals and payout requests the caller may see. */
  toReview: number;
}

/** What is waiting for a decision in each program, by the same rules as `GET /v1/review-queue`. */
async function countToReview(
  db: Pick<D1Database, "prepare">,
  scope: Scope,
  only: string | null,
  sees: { partners: boolean; conversions: boolean; ledger: boolean },
): Promise<Map<string, number>> {
  type Row = { program_id: string; n: number };
  const args = [scope.orgId, scope.envMode, only] as const;
  const none = Promise.resolve({ results: [] as Row[] });
  const oneEach = (items: ReadonlyArray<{ programId: string }>) => ({ results: items.map((i): Row => ({ program_id: i.programId, n: 1 })) });
  const results = await Promise.all([
    sees.partners
      ? db
          .prepare("SELECT program_id, COUNT(*) AS n FROM affiliates WHERE org_id = ?1 AND env_mode = ?2 AND status = 'pending' AND (?3 IS NULL OR program_id = ?3) GROUP BY program_id")
          .bind(...args)
          .all<Row>()
      : none,
    sees.conversions
      ? db
          .prepare("SELECT program_id, COUNT(*) AS n FROM conversions WHERE org_id = ?1 AND env_mode = ?2 AND status = 'flagged_hold' AND (?3 IS NULL OR program_id = ?3) GROUP BY program_id")
          .bind(...args)
          .all<Row>()
      : none,
    sees.partners
      ? db
          .prepare(
            `SELECT d.program_id, COUNT(*) AS n FROM creator_deliverables d JOIN affiliates a ON a.id = d.affiliate_id
             WHERE d.org_id = ?1 AND COALESCE(a.env_mode, 'live') = ?2 AND d.status = 'submitted' AND (?3 IS NULL OR d.program_id = ?3) GROUP BY d.program_id`,
          )
          .bind(...args)
          .all<Row>()
      : none,
    sees.partners
      ? db
          .prepare(
            "SELECT program_id, COUNT(*) AS n FROM deal_registrations WHERE org_id = ?1 AND env_mode = ?2 AND status IN ('submitted', 'pending') AND (?3 IS NULL OR program_id = ?3) GROUP BY program_id",
          )
          .bind(...args)
          .all<Row>()
      : none,
    sees.ledger
      ? db
          .prepare(
            `SELECT pr.program_id, COUNT(*) AS n FROM payout_requests pr JOIN affiliates a ON a.id = pr.affiliate_id
             WHERE pr.org_id = ?1 AND COALESCE(a.env_mode, 'live') = ?2 AND pr.status IN ('requested', 'held_missing_tax') AND (?3 IS NULL OR pr.program_id = ?3) GROUP BY pr.program_id`,
          )
          .bind(...args)
          .all<Row>()
      : none,
    // Partners whose payment failed and who are still owed the money, and tracking that stopped.
    sees.ledger ? loadFailedPayouts(db, { ...scope, programId: only }).then(oneEach) : none,
    sees.ledger ? loadOpenPayoutRuns(db, { ...scope, programId: only }).then(oneEach) : none,
    sees.conversions && scope.envMode === "live" ? loadTrackingIssues(db, { ...scope, programId: only }).then(oneEach) : none,
  ]);
  const counts = new Map<string, number>();
  for (const r of results) for (const row of r.results) counts.set(row.program_id, (counts.get(row.program_id) ?? 0) + row.n);
  return counts;
}

/**
 * What was sold in a period, money in one currency, without rejected and taken-back orders. Exact to the millisecond,
 * so two periods can be compared. Clicks are left out: they are counted per day, and today isn't a whole day yet.
 */
export interface PeriodTotals {
  conversions: number;
  netRevenueMinor: number;
  commissionsMinor: number;
}

/** The period of the same length that ended when this one began, or null when there is none or the plan doesn't reach that far back. */
export function periodBefore(range: { fromMs: number | null; toMs: number | null }, earliestMs?: number | null): { fromMs: number; toMs: number } | null {
  if (range.fromMs == null || range.toMs == null || range.toMs <= range.fromMs) return null;
  const fromMs = range.fromMs - (range.toMs - range.fromMs);
  // A minute of slack: "the last 45 days" of a 90-day history asks for day 90 a moment after it was counted.
  if (fromMs < 0 || (earliestMs != null && fromMs < earliestMs - 60_000)) return null;
  return { fromMs, toMs: range.fromMs - 1 };
}

/** One period's totals, by program and currency. `of` adds up one program, or all of them, in one currency. */
export async function loadPeriodTotals(
  db: Pick<D1Database, "prepare">,
  scope: Scope,
  opts: { programId?: string | null; fromMs: number | null; toMs: number | null },
): Promise<{ of: (currency: string, programId?: string) => PeriodTotals }> {
  const only = opts.programId ?? null;
  const from = opts.fromMs ?? 0;
  const to = opts.toMs ?? Number.MAX_SAFE_INTEGER;
  const [sales, commissions] = await Promise.all([
    db
      .prepare(
        `SELECT program_id, base_currency AS currency, COUNT(*) AS n,
                COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) AS net_minor
         FROM conversions
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
           AND status NOT IN ('rejected', 'voided', 'clawed_back') AND created_at >= ? AND created_at <= ?
         GROUP BY program_id, base_currency`,
      )
      .bind(scope.orgId, scope.envMode, only, only, from, to)
      .all<{ program_id: string; currency: string; n: number; net_minor: number }>(),
    db
      .prepare(
        `SELECT program_id, currency, COALESCE(SUM(amount_minor), 0) AS minor
         FROM commissions
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
           AND status NOT IN ('flagged_hold', 'voided', 'clawed_back') AND created_at >= ? AND created_at <= ?
         GROUP BY program_id, currency`,
      )
      .bind(scope.orgId, scope.envMode, only, only, from, to)
      .all<{ program_id: string; currency: string; minor: number }>(),
  ]);
  return {
    of: (currency, programId) => {
      const sum = <R extends { program_id: string; currency?: string }>(rows: R[], value: (r: R) => number, money = false) =>
        rows.reduce((total, r) => ((programId && r.program_id !== programId) || (money && r.currency !== currency) ? total : total + Number(value(r))), 0);
      return {
        conversions: sum(sales.results, (r) => r.n),
        netRevenueMinor: sum(sales.results, (r) => r.net_minor, true),
        commissionsMinor: sum(commissions.results, (r) => r.minor, true),
      };
    },
  };
}

/** The same few figures for every program of a workspace, side by side. A fixed number of grouped reads, however many programs there are. */
export async function loadProgramComparison(
  db: Pick<D1Database, "prepare">,
  scope: Scope,
  opts: {
    programId?: string | null;
    fromMs: number | null;
    toMs: number | null;
    /** Also add up this earlier period, as `previous`. */
    before?: { fromMs: number; toMs: number } | null;
    sees: { partners: boolean; conversions: boolean; ledger: boolean };
  },
): Promise<ProgramFigures[]> {
  const only = opts.programId ?? null;
  const programs = await loadReportPrograms(db, scope.orgId, only);
  if (programs.length === 0) return [];
  const [toReview, partners, clicks, now, before] = await Promise.all([
    countToReview(db, scope, only, opts.sees),
    db
      .prepare("SELECT program_id, COUNT(*) AS n FROM affiliates WHERE org_id = ? AND env_mode = ? AND status = 'active' AND (? IS NULL OR program_id = ?) GROUP BY program_id")
      .bind(scope.orgId, scope.envMode, only, only)
      .all<{ program_id: string; n: number }>(),
    db
      .prepare(
        `SELECT program_id, COALESCE(SUM(clicks_total), 0) AS n FROM click_daily_rollups
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= ? AND day_utc <= ? GROUP BY program_id`,
      )
      .bind(scope.orgId, scope.envMode, only, only, dayOf(opts.fromMs) ?? "0000-01-01", dayOf(opts.toMs) ?? "9999-12-31")
      .all<{ program_id: string; n: number }>(),
    loadPeriodTotals(db, scope, { programId: only, fromMs: opts.fromMs, toMs: opts.toMs }),
    opts.before ? loadPeriodTotals(db, scope, { programId: only, ...opts.before }) : null,
  ]);
  return programs.map((p) => ({
    programId: p.id,
    name: p.name,
    status: p.status,
    currency: p.currency,
    website: p.primary_landing_url || null,
    activePartners: partners.results.find((r) => r.program_id === p.id)?.n ?? 0,
    clicks: clicks.results.find((r) => r.program_id === p.id)?.n ?? 0,
    ...now.of(p.currency, p.id),
    ...(before ? { previous: before.of(p.currency, p.id) } : {}),
    toReview: toReview.get(p.id) ?? 0,
  }));
}

export type FunnelGroupBy = "partner" | "channel" | "country" | "device";
export const FUNNEL_GROUPS: readonly FunnelGroupBy[] = ["partner", "channel", "country", "device"];

export interface FunnelStageTotals {
  clicks: number;
  botFiltered: number;
  signups: number;
  firstSales: number;
  revenueMinor: number;
}

export interface CurrencyRevenue {
  currency: string;
  revenueMinor: number;
}

export interface FunnelReport extends ReportCurrency {
  /** Revenue in every currency, `currency` first. `revenueMinor` fields cover `currency` alone. */
  revenueByCurrency: CurrencyRevenue[];
  totals: FunnelStageTotals & {
    medianClickToSignupMs: number | null;
    p90ClickToSignupMs: number | null;
    medianSignupToSaleMs: number | null;
    p90SignupToSaleMs: number | null;
  };
  groupBy: FunnelGroupBy | null;
  groups: FunnelGroup[];
  /** Sign-ups after this time may still buy: their stage is "still maturing". */
  maturingSinceMs: number | null;
  /** Channel, country and device use click detail, which is kept for the click retention period. */
  usesClickDetail: boolean;
}

export interface FunnelGroup {
  key: string;
  label: string | null;
  clicks: number;
  signups: number;
  firstSales: number;
  revenueMinor: number;
  /** Only when the report has several currencies. */
  revenueByCurrency?: CurrencyRevenue[];
}

const quantile = (sorted: number[], q: number): number | null => {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return Math.round(sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo));
};

const dayOf = (ms: number | null) => (ms == null ? null : new Date(ms).toISOString().slice(0, 10));

/** Clicks → sign-ups → first sales in the range (each stage counted by when it happened). */
/** Revenue and orders count as on Home: what commission is based on, minus refunds, without orders refunded in full. */
export async function loadFunnel(
  db: D1Database,
  scope: Scope,
  opts: { programId: string | null; fromMs: number | null; toMs: number | null; groupBy: FunnelGroupBy | null; now?: number },
): Promise<FunnelReport> {
  const { programId, fromMs, toMs, groupBy } = opts;
  const now = opts.now ?? Date.now();
  const P = [scope.orgId, scope.envMode, programId, programId] as const;
  const [programs, clickTotals, signupRows, saleRows, revenue, windowRow] = await Promise.all([
    loadReportPrograms(db, scope.orgId, programId),
    db
      .prepare(
        `SELECT COALESCE(SUM(clicks_total), 0) AS clicks, COALESCE(SUM(bot_filtered), 0) AS bots FROM click_daily_rollups
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= COALESCE(?, ?, '') AND day_utc <= COALESCE(?, ?, '9999-12-31')`,
      )
      .bind(...P, dayOf(fromMs), dayOf(fromMs), dayOf(toMs), dayOf(toMs))
      .first<{ clicks: number; bots: number }>(),
    // Sign-ups credited to a partner, with when their first partner touch happened.
    db
      .prepare(
        `SELECT c.id, c.created_at, c.affiliate_id,
                COALESCE((SELECT MIN(k.clicked_at) FROM attributed_clicks k WHERE k.org_id = c.org_id AND k.customer_id = c.id),
                         (SELECT k2.clicked_at FROM attributed_clicks k2 WHERE k2.id = c.click_id AND k2.org_id = c.org_id),
                         (SELECT cp.first_touch_at FROM customer_paths cp WHERE cp.customer_id = c.id AND cp.org_id = c.org_id)) AS first_touch_at
         FROM customers c
         WHERE c.org_id = ? AND c.env_mode = ? AND (? IS NULL OR c.program_id = ?) AND c.affiliate_id IS NOT NULL
           AND c.created_at >= COALESCE(?, ?, 0) AND c.created_at <= COALESCE(?, ?, 9007199254740991)
         LIMIT 20000`,
      )
      .bind(...P, fromMs, fromMs, toMs, toMs)
      .all<{ id: string; created_at: number; affiliate_id: string; first_touch_at: number | null }>(),
    // Customers whose first sale is in the range.
    db
      .prepare(
        `SELECT v.customer_id, MIN(v.created_at) AS first_sale_at, c.created_at AS signup_at, c.affiliate_id
         FROM conversions v JOIN customers c ON c.id = v.customer_id AND c.org_id = v.org_id
         WHERE v.org_id = ? AND v.env_mode = ? AND (? IS NULL OR v.program_id = ?) AND v.event_kind != 'lead'
           AND v.status NOT IN ('rejected', 'voided', 'clawed_back')
         GROUP BY v.customer_id
         HAVING (? IS NULL OR MIN(v.created_at) >= ?) AND (? IS NULL OR MIN(v.created_at) <= ?)
         LIMIT 20000`,
      )
      .bind(...P, fromMs, fromMs, toMs, toMs)
      .all<{ customer_id: string; first_sale_at: number; signup_at: number; affiliate_id: string | null }>(),
    db
      .prepare(
        `SELECT base_currency AS currency, COUNT(*) AS n, COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) AS revenue FROM conversions
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND event_kind != 'lead' AND status NOT IN ('rejected', 'voided', 'clawed_back')
           AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)
         GROUP BY base_currency`,
      )
      .bind(...P, fromMs, fromMs, toMs, toMs)
      .all<{ currency: string; n: number; revenue: number }>(),
    db
      .prepare("SELECT MAX(cookie_window_days) AS days FROM programs WHERE org_id = ? AND (? IS NULL OR id = ?)")
      .bind(scope.orgId, programId, programId)
      .first<{ days: number | null }>(),
  ]);

  const toSignup = signupRows.results.filter((r) => r.first_touch_at != null && r.created_at >= Number(r.first_touch_at)).map((r) => r.created_at - Number(r.first_touch_at)).sort((a, b) => a - b);
  const toSale = saleRows.results.map((r) => Number(r.first_sale_at) - Number(r.signup_at)).filter((d) => d >= 0).sort((a, b) => a - b);

  const { currency, mixedCurrencies } = reportCurrency(programs, new Map(revenue.results.map((r) => [r.currency, Number(r.n)])));
  const counted = (c: string) => !mixedCurrencies || c === currency;
  const currencyFirst = (a: CurrencyRevenue, b: CurrencyRevenue) =>
    Number(b.currency === currency) - Number(a.currency === currency) || a.currency.localeCompare(b.currency);
  const revenueByCurrency = revenue.results.map((r) => ({ currency: r.currency, revenueMinor: Number(r.revenue) })).sort(currencyFirst);

  const totals = {
    clicks: Number(clickTotals?.clicks ?? 0),
    botFiltered: Number(clickTotals?.bots ?? 0),
    signups: signupRows.results.length,
    firstSales: saleRows.results.length,
    revenueMinor: revenueByCurrency.reduce((sum, r) => sum + (counted(r.currency) ? r.revenueMinor : 0), 0),
    medianClickToSignupMs: quantile(toSignup, 0.5),
    p90ClickToSignupMs: quantile(toSignup, 0.9),
    medianSignupToSaleMs: quantile(toSale, 0.5),
    p90SignupToSaleMs: quantile(toSale, 0.9),
  };

  const groups = new Map<string, FunnelGroup>();
  const g = (key: string | null | undefined) => {
    const k = key || "unknown";
    let row = groups.get(k);
    if (!row) groups.set(k, (row = { key: k, label: null, clicks: 0, signups: 0, firstSales: 0, revenueMinor: 0 }));
    return row;
  };

  if (groupBy === "partner") {
    const clicksBy = await db
      .prepare(
        `SELECT affiliate_id AS k, COALESCE(SUM(clicks_total), 0) AS n FROM click_daily_rollups
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= COALESCE(?, ?, '') AND day_utc <= COALESCE(?, ?, '9999-12-31')
         GROUP BY affiliate_id`,
      )
      .bind(...P, dayOf(fromMs), dayOf(fromMs), dayOf(toMs), dayOf(toMs))
      .all<{ k: string; n: number }>();
    for (const r of clicksBy.results) g(r.k).clicks += Number(r.n);
    for (const r of signupRows.results) g(r.affiliate_id).signups++;
    for (const r of saleRows.results) g(r.affiliate_id).firstSales++;
  } else if (groupBy) {
    const col = groupBy === "channel" ? "channel" : groupBy === "country" ? "country_code" : "device_type";
    // One literal statement per column so the schema checker can verify each.
    const clickStmt =
      col === "channel"
        ? db.prepare(
            "SELECT channel AS k, COUNT(*) AS n FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= COALESCE(?, ?, 0) AND clicked_at <= COALESCE(?, ?, 9007199254740991) AND (sub1 IS NULL OR sub1 != 'referral_handle') GROUP BY channel",
          )
        : col === "country_code"
          ? db.prepare(
              "SELECT country_code AS k, COUNT(*) AS n FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= COALESCE(?, ?, 0) AND clicked_at <= COALESCE(?, ?, 9007199254740991) AND (sub1 IS NULL OR sub1 != 'referral_handle') GROUP BY country_code",
            )
          : db.prepare(
              "SELECT device_type AS k, COUNT(*) AS n FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= COALESCE(?, ?, 0) AND clicked_at <= COALESCE(?, ?, 9007199254740991) AND (sub1 IS NULL OR sub1 != 'referral_handle') GROUP BY device_type",
            );
    const custStmt =
      col === "channel"
        ? db.prepare(
            "SELECT c.id, k.channel AS k FROM customers c LEFT JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id WHERE c.org_id = ? AND c.env_mode = ? AND (? IS NULL OR c.program_id = ?) AND c.affiliate_id IS NOT NULL LIMIT 50000",
          )
        : col === "country_code"
          ? db.prepare(
              "SELECT c.id, k.country_code AS k FROM customers c LEFT JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id WHERE c.org_id = ? AND c.env_mode = ? AND (? IS NULL OR c.program_id = ?) AND c.affiliate_id IS NOT NULL LIMIT 50000",
            )
          : db.prepare(
              "SELECT c.id, k.device_type AS k FROM customers c LEFT JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id WHERE c.org_id = ? AND c.env_mode = ? AND (? IS NULL OR c.program_id = ?) AND c.affiliate_id IS NOT NULL LIMIT 50000",
            );
    const [clicksBy, custKeys] = await Promise.all([
      clickStmt.bind(...P, fromMs, fromMs, toMs, toMs).all<{ k: string | null; n: number }>(),
      custStmt.bind(...P).all<{ id: string; k: string | null }>(),
    ]);
    const keyOf = new Map(custKeys.results.map((r) => [r.id, r.k]));
    for (const r of clicksBy.results) g(r.k).clicks += Number(r.n);
    for (const r of signupRows.results) g(keyOf.get(r.id)).signups++;
    for (const r of saleRows.results) g(keyOf.get(r.customer_id)).firstSales++;
  }

  if (groupBy) {
    // Revenue per group: first-sale customers' sales in the range.
    const saleCustomers = new Map(saleRows.results.map((r) => [r.customer_id, r]));
    if (saleCustomers.size) {
      const ids = [...saleCustomers.keys()];
      const keyFor = new Map<string, string>();
      if (groupBy === "partner") for (const r of saleRows.results) keyFor.set(r.customer_id, r.affiliate_id || "unknown");
      else {
        const col = groupBy === "channel" ? "channel" : groupBy === "country" ? "country_code" : "device_type";
        for (let i = 0; i < ids.length; i += 90) {
          const chunk = ids.slice(i, i + 90);
          const ph = chunk.map(() => "?").join(",");
          const rows = await (col === "channel"
            ? db.prepare(`SELECT c.id, k.channel AS k FROM customers c LEFT JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id WHERE c.org_id = ? AND c.id IN (${ph})`)
            : col === "country_code"
              ? db.prepare(`SELECT c.id, k.country_code AS k FROM customers c LEFT JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id WHERE c.org_id = ? AND c.id IN (${ph})`)
              : db.prepare(`SELECT c.id, k.device_type AS k FROM customers c LEFT JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id WHERE c.org_id = ? AND c.id IN (${ph})`)
          )
            .bind(scope.orgId, ...chunk)
            .all<{ id: string; k: string | null }>();
          for (const r of rows.results) keyFor.set(r.id, r.k || "unknown");
        }
      }
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const rev = await db
          .prepare(
            `SELECT customer_id, base_currency AS currency, COALESCE(SUM(MAX(0, net_basis_amount_minor - COALESCE(refunded_amount_minor, 0))), 0) AS revenue FROM conversions
             WHERE org_id = ? AND env_mode = ? AND event_kind != 'lead' AND status NOT IN ('rejected', 'voided', 'clawed_back')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991) AND customer_id IN (${chunk.map(() => "?").join(",")})
             GROUP BY customer_id, base_currency`,
          )
          .bind(scope.orgId, scope.envMode, fromMs, fromMs, toMs, toMs, ...chunk)
          .all<{ customer_id: string; currency: string; revenue: number }>();
        for (const r of rev.results) {
          const group = g(keyFor.get(r.customer_id));
          if (counted(r.currency)) group.revenueMinor += Number(r.revenue);
          if (!mixedCurrencies) continue;
          const list = (group.revenueByCurrency ??= []);
          const same = list.find((x) => x.currency === r.currency);
          if (same) same.revenueMinor += Number(r.revenue);
          else list.push({ currency: r.currency, revenueMinor: Number(r.revenue) });
        }
      }
      for (const group of groups.values()) group.revenueByCurrency?.sort(currencyFirst);
    }
    if (groupBy === "partner" && groups.size) {
      const ids = [...groups.keys()].filter((k) => k !== "unknown");
      for (let i = 0; i < ids.length; i += 90) {
        const chunk = ids.slice(i, i + 90);
        const names = await db
          .prepare(`SELECT id, display_name FROM affiliates WHERE org_id = ? AND id IN (${chunk.map(() => "?").join(",")})`)
          .bind(scope.orgId, ...chunk)
          .all<{ id: string; display_name: string }>();
        for (const n of names.results) groups.get(n.id)!.label = n.display_name;
      }
    }
  }

  const windowDays = Number(windowRow?.days ?? 30) || 30;
  return {
    currency,
    mixedCurrencies,
    revenueByCurrency,
    totals,
    groupBy,
    groups: [...groups.values()].sort((a, b) => b.revenueMinor - a.revenueMinor || b.firstSales - a.firstSales || b.clicks - a.clicks).slice(0, 200),
    maturingSinceMs: toMs == null || toMs > now - windowDays * 86_400_000 ? now - windowDays * 86_400_000 : null,
    usesClickDetail: groupBy != null && groupBy !== "partner",
  };
}

export type HealthStatus = "ok" | "warn" | "info";
export interface HealthCheck {
  id: string;
  status: HealthStatus;
  value: number | null;
  /** The same measure over the 30 days before, for comparison. */
  previous?: number | null;
  /** Unit of `value`: a share (0–1), a count, or hours. */
  unit: "share" | "count" | "hours";
  detail?: Record<string, number | string | null>;
  /** `clicks_on_other_sites`: where those clicks landed, most clicks first (at most 10). */
  sites?: ClickSite[];
}

export interface ClickSite {
  host: string;
  clicks: number;
  /** The program the clicks were credited to. */
  programId: string;
  /** `other_program`: the site of another program of the workspace; `unknown`: no program has this site. */
  kind: "other_program" | "unknown";
  /** The program whose site it is, for callers that may see the workspace's other programs. */
  siteProgramId: string | null;
  siteProgramName: string | null;
}

const LOCAL_HOST = /^(localhost|127\.|10\.|192\.168\.|\[|0\.0\.0\.0$)|\.(localhost|local|test)$/;

/**
 * Clicks that landed on a site that isn't their program's: usually one brand's key or script on another brand's
 * site, which credits that brand's partners for the wrong sales. Subdomains, the parent domain and the program's
 * app store pages are its own.
 */
export function clicksOnOtherSites(
  programs: ReadonlyArray<ReportProgram & { ios_app_store_url?: string | null; android_play_store_url?: string | null }>,
  landed: ReadonlyArray<{ program_id: string; host: string | null; n: number }>,
): { total: number; sites: ClickSite[] } {
  const running = programs.filter((p) => p.status !== "archived");
  const byKey = new Map<string, ClickSite>();
  let total = 0;
  for (const row of landed) {
    const host = siteHost(row.host);
    const program = programs.find((p) => p.id === row.program_id);
    if (!host || !program || LOCAL_HOST.test(host)) continue;
    const clicks = Number(row.n);
    total += clicks;
    const own = siteHost(program.primary_landing_url);
    if (host === own || [program.ios_app_store_url, program.android_play_store_url].some((u) => siteHost(u) === host)) continue;
    const best = programForSite(running, host);
    const other = best && best.id !== program.id ? best : null;
    if (!other && (!own || host.endsWith(`.${own}`) || own.endsWith(`.${host}`))) continue;
    const key = `${program.id} ${host}`;
    const site = byKey.get(key);
    if (site) site.clicks += clicks;
    else
      byKey.set(key, {
        host,
        clicks,
        programId: program.id,
        kind: other ? "other_program" : "unknown",
        siteProgramId: other?.id ?? null,
        siteProgramName: other?.name ?? null,
      });
  }
  return { total, sites: [...byKey.values()].sort((a, b) => b.clicks - a.clicks || a.host.localeCompare(b.host)) };
}

/** A sale sent with a partner's name makes a click row of its own; nobody clicked, so it says nothing about the script. */
const REAL_CLICK = "(sub1 IS NULL OR sub1 != 'referral_handle')";

/**
 * Is tracking data arriving and complete? Last 30 days against the 30 before. `nameOtherPrograms` is false for a
 * caller limited to one program: it learns that clicks land elsewhere, not which of the workspace's programs that is.
 */
export async function loadTrackingHealth(
  db: D1Database,
  scope: Scope,
  opts: { programId: string | null; nameOtherPrograms?: boolean; now?: number },
): Promise<{ checks: HealthCheck[]; windowDays: number }> {
  const now = opts.now ?? Date.now();
  const DAY = 86_400_000;
  const from = now - 30 * DAY;
  const prevFrom = now - 60 * DAY;
  const P = [scope.orgId, scope.envMode, opts.programId, opts.programId] as const;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const [programs, roll, rollPrev, landed, custs, custsPrev, methods, last, events] = await Promise.all([
    db
      .prepare(
        "SELECT id, name, currency, status, primary_landing_url, ios_app_store_url, android_play_store_url FROM programs WHERE org_id = ? ORDER BY created_at ASC, id ASC LIMIT 1000",
      )
      .bind(scope.orgId)
      .all<ReportProgram & { ios_app_store_url: string | null; android_play_store_url: string | null }>(),
    db
      .prepare("SELECT COALESCE(SUM(clicks_total), 0) AS clicks, COALESCE(SUM(bot_filtered), 0) AS bots FROM click_daily_rollups WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= ?")
      .bind(...P, day(from))
      .first<{ clicks: number; bots: number }>(),
    db
      .prepare("SELECT COALESCE(SUM(clicks_total), 0) AS clicks FROM click_daily_rollups WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= ? AND day_utc < ?")
      .bind(...P, day(prevFrom), day(from))
      .first<{ clicks: number }>(),
    db
      .prepare(
        // Totals over every click, and the sites with the most clicks: one pass over the same rows.
        `SELECT program_id, host, COUNT(*) AS n, SUM(COUNT(*)) OVER () AS total, SUM(SUM(no_ref)) OVER () AS no_ref
         FROM (
           SELECT program_id, no_ref, LOWER(SUBSTR(rest, 1, INSTR(REPLACE(rest, '?', '/') || '/', '/') - 1)) AS host
           FROM (
             SELECT program_id,
                    CASE WHEN referrer_domain IS NULL OR referrer_domain = '' THEN 1 ELSE 0 END AS no_ref,
                    CASE WHEN INSTR(landing_url, '://') > 0 THEN SUBSTR(landing_url, INSTR(landing_url, '://') + 3) ELSE COALESCE(landing_url, '') END AS rest
             FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= ? AND ${REAL_CLICK}
           )
         )
         GROUP BY program_id, host ORDER BY n DESC LIMIT 200`,
      )
      .bind(...P, from)
      .all<{ program_id: string; host: string | null; n: number; total: number; no_ref: number | null }>(),
    db
      .prepare("SELECT COUNT(*) AS n, SUM(CASE WHEN click_id IS NULL THEN 1 ELSE 0 END) AS no_click FROM customers WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND affiliate_id IS NOT NULL AND created_at >= ?")
      .bind(...P, from)
      .first<{ n: number; no_click: number | null }>(),
    db
      .prepare("SELECT COUNT(*) AS n FROM customers WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND affiliate_id IS NOT NULL AND created_at >= ? AND created_at < ?")
      .bind(...P, prevFrom, from)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COALESCE(c.attribution_method, 'unknown') AS method, COUNT(DISTINCT v.customer_id) AS n
         FROM conversions v JOIN customers c ON c.id = v.customer_id AND c.org_id = v.org_id
         WHERE v.org_id = ? AND v.env_mode = ? AND (? IS NULL OR v.program_id = ?) AND v.event_kind != 'lead' AND v.created_at >= ?
         GROUP BY COALESCE(c.attribution_method, 'unknown')`,
      )
      .bind(...P, from)
      .all<{ method: string; n: number }>(),
    db
      .prepare(
        `SELECT (SELECT clicked_at FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND ${REAL_CLICK} ORDER BY clicked_at DESC LIMIT 1) AS click_at,
                (SELECT MAX(created_at) FROM customers WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)) AS signup_at,
                (SELECT MAX(created_at) FROM conversions WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND event_kind != 'lead') AS sale_at`,
      )
      .bind(...P, ...P, ...P)
      .first<{ click_at: number | null; signup_at: number | null; sale_at: number | null }>(),
    db
      .prepare(
        "SELECT event_name, COUNT(*) AS n FROM customer_events WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND event_type = 'event' AND occurred_at >= ? GROUP BY event_name ORDER BY n DESC LIMIT 12",
      )
      .bind(...P, from)
      .all<{ event_name: string | null; n: number }>(),
  ]);
  // EU/UK consent: share of clicks from countries where storing a click id needs consent, against
  // the consent mode the program's tracking script last reported.
  const euPh = CONSENT_REQUIRED_COUNTRIES.map(() => "?").join(",");
  const [euRow, modeRows] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS n, SUM(CASE WHEN country_code IN (${euPh}) THEN 1 ELSE 0 END) AS eu FROM attributed_clicks
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= ? AND country_code IS NOT NULL`,
      )
      .bind(...CONSENT_REQUIRED_COUNTRIES, ...P, from)
      .first<{ n: number; eu: number | null }>(),
    db
      .prepare("SELECT observed_consent_mode AS mode, observed_consent_at AS at, consent_policy AS policy, created_at FROM programs WHERE org_id = ? AND (? IS NULL OR id = ?)")
      .bind(scope.orgId, opts.programId, opts.programId)
      .all<{ mode: string | null; at: number | null; policy: string | null; created_at: number }>(),
  ]);
  const lost = await db
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN outcome IN ('refused', 'error') THEN 1 ELSE 0 END) AS n FROM billing_events WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND received_at >= ?")
    .bind(...P, from)
    .first<{ total: number; n: number | null }>();
  const clicks = Number(roll?.clicks ?? 0);
  const prevClicks = Number(rollPrev?.clicks ?? 0);
  const bots = Number(roll?.bots ?? 0);
  const raw = Number(landed.results[0]?.total ?? 0);
  const noReferrer = Number(landed.results[0]?.no_ref ?? 0);
  const elsewhere = clicksOnOtherSites(programs.results, landed.results);
  const clicksElsewhere = (kind: ClickSite["kind"]) => elsewhere.sites.reduce((sum, s) => sum + (s.kind === kind ? s.clicks : 0), 0);
  const onOtherPrograms = clicksElsewhere("other_program");
  const onUnknownSites = clicksElsewhere("unknown");
  const signups = Number(custs?.n ?? 0);
  const share = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 1000 : null);
  const hoursSince = (ms: number | null | undefined) => (ms ? Math.round(((now - Number(ms)) / 3_600_000) * 10) / 10 : null);
  const methodCounts = Object.fromEntries(methods.results.map((m) => [m.method, Number(m.n)]));
  const sales = methods.results.reduce((s, m) => s + Number(m.n), 0);
  // A program from this week with no click yet is new, not broken.
  const isNew = modeRows.results.every((p) => now - Number(p.created_at) < 7 * DAY);
  // "ok" is only said about data that exists; with nothing to judge a check is "info" and its value null.
  const checks: HealthCheck[] = [
    {
      id: "clicks_arriving",
      unit: "hours",
      value: hoursSince(last?.click_at),
      status: last?.click_at == null ? (isNew ? "info" : "warn") : now - Number(last.click_at) > 7 * DAY ? "warn" : "ok",
      detail: { clicks30d: clicks, clicksPrev30d: prevClicks },
    },
    {
      id: "signups_identified",
      unit: "share",
      value: share(signups, clicks),
      previous: share(Number(custsPrev?.n ?? 0), prevClicks),
      // Clicks but no identified sign-ups for 30 days usually means identify isn't wired up.
      status: clicks >= 100 && signups === 0 ? "warn" : clicks > 0 ? "ok" : "info",
      detail: { signups30d: signups, hoursSinceLastSignup: hoursSince(last?.signup_at) },
    },
    {
      id: "signups_without_click",
      unit: "share",
      value: share(Number(custs?.no_click ?? 0), signups),
      status: signups >= 20 && Number(custs?.no_click ?? 0) / signups > 0.5 ? "warn" : signups > 0 ? "ok" : "info",
      detail: { count: Number(custs?.no_click ?? 0) },
    },
    {
      id: "clicks_without_referrer",
      unit: "share",
      value: share(noReferrer, raw),
      status: "info",
      detail: { count: noReferrer },
    },
    {
      // Another brand's site is a wrong key or script there; a site no program has may be fine (a second domain), so it
      // is shown without an alarm. A stray click or two, such as the owner's own test, isn't a problem either.
      id: "clicks_on_other_sites",
      unit: "share",
      value: share(onOtherPrograms + onUnknownSites, elsewhere.total),
      status:
        onOtherPrograms >= 5 || (elsewhere.total > 0 && onOtherPrograms / elsewhere.total >= 0.05)
          ? "warn"
          : elsewhere.total > 0 && onUnknownSites === 0
            ? "ok"
            : "info",
      detail: { count: onOtherPrograms + onUnknownSites, onOtherPrograms, onUnknownSites },
      sites: elsewhere.sites
        .slice(0, 10)
        .map((s) => (opts.nameOtherPrograms === false ? { ...s, siteProgramId: null, siteProgramName: null } : s)),
    },
    {
      id: "bot_filtered",
      unit: "share",
      value: share(bots, clicks + bots),
      status: clicks + bots >= 100 && bots / (clicks + bots) > 0.3 ? "warn" : clicks + bots > 0 ? "ok" : "info",
      detail: { count: bots },
    },
    (() => {
      const withCountry = Number(euRow?.n ?? 0);
      const eu = Number(euRow?.eu ?? 0);
      const euShare = withCountry > 0 ? Math.round((eu / withCountry) * 1000) / 1000 : null;
      const modes = [...new Set(modeRows.results.map((m) => m.mode).filter((m): m is string => Boolean(m)))];
      const allAuto = modeRows.results.length > 0 && modeRows.results.every((r) => r.policy === "auto");
      // Protected when every program asks EEA/UK/Swiss visitors for consent ("auto"), or every site's script
      // runs a consent mode.
      const asksConsent = allAuto || (modes.length > 0 && modes.every((m) => m !== "none"));
      const storesWithout = !allAuto && (modes.includes("none") || modes.length === 0);
      // Warn when EU/UK visitors are a real share of traffic and nothing asks them for consent.
      const status: HealthStatus = eu >= 20 && (euShare ?? 0) >= 0.05 && storesWithout ? "warn" : eu > 0 && asksConsent ? "ok" : "info";
      return {
        id: "eu_consent",
        unit: "share" as const,
        value: euShare,
        status,
        detail: { euClicks: eu, consentMode: modes.length ? modes.join(",") : "unknown", consentPolicy: allAuto ? "auto" : "site" },
      };
    })(),
    {
      id: "sales_by_method",
      unit: "count",
      value: sales,
      status: "info",
      detail: { ...methodCounts, hoursSinceLastSale: hoursSince(last?.sale_at) },
    },
    {
      // Sales a connected provider sent that were turned away or failed; they can be processed again.
      id: "sales_not_recorded",
      unit: "count",
      value: Number(lost?.n ?? 0),
      status: Number(lost?.n ?? 0) > 0 ? "warn" : Number(lost?.total ?? 0) > 0 ? "ok" : "info",
    },
    {
      id: "custom_events",
      unit: "count",
      value: events.results.reduce((s, e) => s + Number(e.n), 0),
      status: "info",
      detail: Object.fromEntries(events.results.map((e) => [e.event_name ?? "(unnamed)", Number(e.n)])),
    },
  ];
  return { checks, windowDays: 30 };
}
