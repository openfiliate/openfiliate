/**
 * Program analytics beyond the classic reports: the funnel (clicks → sign-ups → first sales, with the
 * median and slow tail of the time between steps, broken down by partner, channel, country or device)
 * and tracking health (is data arriving, and is it complete). Every query is scoped by org and mode.
 * Clicks come from the daily rollups (kept indefinitely) for totals and partners, and from raw clicks
 * (kept for the click retention period) for channel, country and device.
 */

import { CONSENT_REQUIRED_COUNTRIES } from "@openfiliate/core";

type Scope = { orgId: string; envMode: "live" | "test" };

export type FunnelGroupBy = "partner" | "channel" | "country" | "device";
export const FUNNEL_GROUPS: readonly FunnelGroupBy[] = ["partner", "channel", "country", "device"];

export interface FunnelStageTotals {
  clicks: number;
  botFiltered: number;
  signups: number;
  firstSales: number;
  revenueMinor: number;
}

export interface FunnelReport {
  totals: FunnelStageTotals & {
    medianClickToSignupMs: number | null;
    p90ClickToSignupMs: number | null;
    medianSignupToSaleMs: number | null;
    p90SignupToSaleMs: number | null;
  };
  groupBy: FunnelGroupBy | null;
  groups: Array<{ key: string; label: string | null; clicks: number; signups: number; firstSales: number; revenueMinor: number }>;
  /** Sign-ups after this time may still buy: their stage is "still maturing". */
  maturingSinceMs: number | null;
  /** Channel, country and device use click detail, which is kept for the click retention period. */
  usesClickDetail: boolean;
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
export async function loadFunnel(
  db: D1Database,
  scope: Scope,
  opts: { programId: string | null; fromMs: number | null; toMs: number | null; groupBy: FunnelGroupBy | null; now?: number },
): Promise<FunnelReport> {
  const { programId, fromMs, toMs, groupBy } = opts;
  const now = opts.now ?? Date.now();
  const P = [scope.orgId, scope.envMode, programId, programId] as const;
  const [clickTotals, signupRows, saleRows, revenue, windowRow] = await Promise.all([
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
           AND v.status NOT IN ('rejected', 'voided')
         GROUP BY v.customer_id
         HAVING (? IS NULL OR MIN(v.created_at) >= ?) AND (? IS NULL OR MIN(v.created_at) <= ?)
         LIMIT 20000`,
      )
      .bind(...P, fromMs, fromMs, toMs, toMs)
      .all<{ customer_id: string; first_sale_at: number; signup_at: number; affiliate_id: string | null }>(),
    db
      .prepare(
        `SELECT COALESCE(SUM(gross_amount_minor - COALESCE(refunded_amount_minor, 0)), 0) AS revenue FROM conversions
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND event_kind != 'lead' AND status NOT IN ('rejected', 'voided')
           AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991)`,
      )
      .bind(...P, fromMs, fromMs, toMs, toMs)
      .first<{ revenue: number }>(),
    db
      .prepare("SELECT MAX(cookie_window_days) AS days FROM programs WHERE org_id = ? AND (? IS NULL OR id = ?)")
      .bind(scope.orgId, programId, programId)
      .first<{ days: number | null }>(),
  ]);

  const toSignup = signupRows.results.filter((r) => r.first_touch_at != null && r.created_at >= Number(r.first_touch_at)).map((r) => r.created_at - Number(r.first_touch_at)).sort((a, b) => a - b);
  const toSale = saleRows.results.map((r) => Number(r.first_sale_at) - Number(r.signup_at)).filter((d) => d >= 0).sort((a, b) => a - b);

  const totals = {
    clicks: Number(clickTotals?.clicks ?? 0),
    botFiltered: Number(clickTotals?.bots ?? 0),
    signups: signupRows.results.length,
    firstSales: saleRows.results.length,
    revenueMinor: Number(revenue?.revenue ?? 0),
    medianClickToSignupMs: quantile(toSignup, 0.5),
    p90ClickToSignupMs: quantile(toSignup, 0.9),
    medianSignupToSaleMs: quantile(toSale, 0.5),
    p90SignupToSaleMs: quantile(toSale, 0.9),
  };

  const groups = new Map<string, { key: string; label: string | null; clicks: number; signups: number; firstSales: number; revenueMinor: number }>();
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
            "SELECT channel AS k, COUNT(*) AS n FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= COALESCE(?, ?, 0) AND clicked_at <= COALESCE(?, ?, 9007199254740991) GROUP BY channel",
          )
        : col === "country_code"
          ? db.prepare(
              "SELECT country_code AS k, COUNT(*) AS n FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= COALESCE(?, ?, 0) AND clicked_at <= COALESCE(?, ?, 9007199254740991) GROUP BY country_code",
            )
          : db.prepare(
              "SELECT device_type AS k, COUNT(*) AS n FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= COALESCE(?, ?, 0) AND clicked_at <= COALESCE(?, ?, 9007199254740991) GROUP BY device_type",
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
            `SELECT customer_id, COALESCE(SUM(gross_amount_minor - COALESCE(refunded_amount_minor, 0)), 0) AS revenue FROM conversions
             WHERE org_id = ? AND env_mode = ? AND event_kind != 'lead' AND status NOT IN ('rejected', 'voided')
               AND created_at >= COALESCE(?, ?, 0) AND created_at <= COALESCE(?, ?, 9007199254740991) AND customer_id IN (${chunk.map(() => "?").join(",")})
             GROUP BY customer_id`,
          )
          .bind(scope.orgId, scope.envMode, fromMs, fromMs, toMs, toMs, ...chunk)
          .all<{ customer_id: string; revenue: number }>();
        for (const r of rev.results) g(keyFor.get(r.customer_id)).revenueMinor += Number(r.revenue);
      }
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
}

/** Is tracking data arriving and complete? Last 30 days against the 30 before. */
export async function loadTrackingHealth(db: D1Database, scope: Scope, opts: { programId: string | null; now?: number }): Promise<{ checks: HealthCheck[]; windowDays: number }> {
  const now = opts.now ?? Date.now();
  const DAY = 86_400_000;
  const from = now - 30 * DAY;
  const prevFrom = now - 60 * DAY;
  const P = [scope.orgId, scope.envMode, opts.programId, opts.programId] as const;
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const [roll, rollPrev, rawClicks, custs, custsPrev, methods, last, events] = await Promise.all([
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
        "SELECT COUNT(*) AS n, SUM(CASE WHEN referrer_domain IS NULL OR referrer_domain = '' THEN 1 ELSE 0 END) AS no_ref FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND clicked_at >= ?",
      )
      .bind(...P, from)
      .first<{ n: number; no_ref: number | null }>(),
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
        `SELECT (SELECT MAX(clicked_at) FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)) AS click_at,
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
  const raw = Number(rawClicks?.n ?? 0);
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
      value: share(Number(rawClicks?.no_ref ?? 0), raw),
      status: "info",
      detail: { count: Number(rawClicks?.no_ref ?? 0) },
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
