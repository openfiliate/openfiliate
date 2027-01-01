/**
 * Conversion paths, storage side: ties a visitor's clicks to the customer they became, records the
 * journey steps that have no table of their own (`customer_events`), and reads a customer's whole
 * journey or the paths report back. Every query is scoped by org and test/live mode.
 */
import {
  CHANNEL_RULES_VERSION,
  classifyTrafficChannel,
  buildJourney,
  createId,
  summarizeConversionPaths,
  type ConversionPathsReport,
  type JourneyEvent,
  type JourneySummary,
  type PathCustomer,
} from "@openfiliate/core";
import { loadReportPrograms, reportCurrency, type CurrencyRevenue, type ReportCurrency } from "./analytics-store.js";

type EnvMode = "live" | "test";
interface Scope {
  orgId: string;
  envMode: EnvMode;
}

/** How far back a browser's click chain is followed (each step is one earlier click). */
const MAX_CHAIN = 25;
/** Most journey steps returned for one customer; older clicks beyond it are counted, not listed. */
export const JOURNEY_MAX_CLICKS = 200;

/**
 * Marks the given clicks, and the clicks before them in the same browser (`previous_click_id`), as
 * this customer's. A click already tied to another customer is left alone (shared computer, or a
 * later sign-up in the same browser) and stops the walk. Two brands of one workspace on one domain share the
 * browser's click chain: another program's clicks are passed over, never made part of this customer's journey.
 */
export async function linkClicksToCustomer(db: D1Database, scope: Scope, customerId: string, clickIds: Array<string | null | undefined>): Promise<number> {
  const customer = await db
    .prepare("SELECT program_id FROM customers WHERE id = ? AND +org_id = ? LIMIT 1")
    .bind(customerId, scope.orgId)
    .first<{ program_id: string }>()
    .catch(() => null);
  if (!customer) return 0;
  const seen = new Set<string>();
  let linked = 0;
  for (const start of clickIds) {
    let id = typeof start === "string" && start ? start : null;
    for (let step = 0; id && step < MAX_CHAIN && !seen.has(id); step++) {
      seen.add(id);
      const row = await db
        .prepare("SELECT program_id, customer_id, previous_click_id FROM attributed_clicks WHERE id = ? AND org_id = ? AND env_mode = ? LIMIT 1")
        .bind(id, scope.orgId, scope.envMode)
        .first<{ program_id: string; customer_id: string | null; previous_click_id: string | null }>()
        .catch(() => null);
      if (!row) break;
      const sameProgram = row.program_id === customer.program_id;
      if (sameProgram && row.customer_id && row.customer_id !== customerId) break;
      if (sameProgram && !row.customer_id) {
        const r = await db
          .prepare("UPDATE attributed_clicks SET customer_id = ? WHERE id = ? AND org_id = ? AND env_mode = ? AND customer_id IS NULL")
          .bind(customerId, id, scope.orgId, scope.envMode)
          .run()
          .catch(() => null);
        linked += Number(r?.meta?.changes ?? 0);
      }
      id = row.previous_click_id;
    }
  }
  return linked;
}

export interface CustomerEventInput {
  programId: string;
  customerId: string;
  type: "signup" | "coupon" | "trial_started" | "churned" | "event";
  name?: string | null;
  affiliateId?: string | null;
  clickId?: string | null;
  couponId?: string | null;
  source?: "browser" | "server" | "connector";
  properties?: Record<string, unknown> | null;
  /** Same key = same event: a retry, or the browser and the server reporting one sign-up. */
  dedupeKey: string;
  occurredAt?: number;
}

const PROPERTIES_MAX_BYTES = 2048;

/** Keeps flat string/number/boolean properties only, at most 2 KB. */
export function cleanEventProperties(raw: unknown): Record<string, string | number | boolean> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 25)) {
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, 200);
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
  }
  if (!Object.keys(out).length) return null;
  while (JSON.stringify(out).length > PROPERTIES_MAX_BYTES) delete out[Object.keys(out).pop()!];
  return out;
}

/** Records one journey step. Returns false when an event with the same dedupe key already exists. */
export async function recordCustomerEvent(db: D1Database, scope: Scope, input: CustomerEventInput): Promise<{ recorded: boolean; id: string | null }> {
  const now = Date.now();
  const id = createId("cev", now);
  const props = cleanEventProperties(input.properties);
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO customer_events
         (id, org_id, program_id, env_mode, customer_id, event_type, event_name, affiliate_id, click_id, coupon_id, source, properties_json, dedupe_key, occurred_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      scope.orgId,
      input.programId,
      scope.envMode,
      input.customerId,
      input.type,
      input.name ? input.name.slice(0, 80) : null,
      input.affiliateId ?? null,
      input.clickId ?? null,
      input.couponId ?? null,
      input.source ?? "server",
      props ? JSON.stringify(props) : null,
      input.dedupeKey.slice(0, 200),
      Math.min(input.occurredAt ?? now, now + 300_000),
      now,
    )
    .run()
    .catch(() => null);
  const recorded = Number(r?.meta?.changes ?? 0) === 1;
  if (recorded) return { recorded, id };
  const existing = await db
    .prepare("SELECT id FROM customer_events WHERE org_id = ? AND env_mode = ? AND dedupe_key = ? LIMIT 1")
    .bind(scope.orgId, scope.envMode, input.dedupeKey.slice(0, 200))
    .first<{ id: string }>()
    .catch(() => null);
  return { recorded: false, id: existing?.id ?? null };
}

const hostOf = (url: string | null): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return `${u.hostname}${u.pathname === "/" ? "" : u.pathname}`.slice(0, 200);
  } catch {
    return null;
  }
};

export interface CustomerJourney {
  customer: {
    id: string;
    programId: string;
    externalId: string;
    status: string | null;
    affiliateId: string | null;
    attributionMethod: string | null;
    createdAt: number;
    redacted: boolean;
  };
  summary: JourneySummary;
  events: JourneyEvent[];
  /** Older clicks left out of `events` (the journey lists the newest JOURNEY_MAX_CLICKS). */
  omittedClicks: number;
  attributionModel: string | null;
}

/** A customer's whole path: clicks, codes, sign-up, trial, milestones, sales, refunds and churn. */
export async function loadCustomerJourney(db: D1Database, scope: Scope, customerId: string): Promise<CustomerJourney | null> {
  const cust = await db
    .prepare(
      `SELECT c.id, c.program_id, c.external_id, c.subscription_status, c.affiliate_id, c.attribution_method, c.click_id, c.coupon_id,
              c.created_at, c.trial_started_at, c.churned_at, c.gdpr_redacted_at, p.attribution_model
       FROM customers c LEFT JOIN programs p ON p.id = c.program_id
       WHERE c.id = ? AND c.org_id = ? AND c.env_mode = ? LIMIT 1`,
    )
    .bind(customerId, scope.orgId, scope.envMode)
    .first<{
      id: string;
      program_id: string;
      external_id: string;
      subscription_status: string | null;
      affiliate_id: string | null;
      attribution_method: string | null;
      click_id: string | null;
      coupon_id: string | null;
      created_at: number;
      trial_started_at: number | null;
      churned_at: number | null;
      gdpr_redacted_at: number | null;
      attribution_model: string | null;
    }>();
  if (!cust) return null;

  const [clickCount, clicks, events, conversions, refunds] = await Promise.all([
    db
      .prepare("SELECT COUNT(*) AS n FROM attributed_clicks WHERE +org_id = ? AND +env_mode = ? AND (customer_id = ? OR id = ?)")
      .bind(scope.orgId, scope.envMode, cust.id, cust.click_id ?? "")
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT k.id, k.affiliate_id, k.link_id, k.sub1, k.landing_url, k.referrer_domain, k.country_code, k.clicked_at,
                k.utm_source, k.utm_medium, k.utm_campaign, k.device_type, k.device_os, k.channel, a.display_name
         FROM attributed_clicks k LEFT JOIN affiliates a ON a.id = k.affiliate_id
         WHERE +k.org_id = ? AND +k.env_mode = ? AND (k.customer_id = ? OR k.id = ?)
         ORDER BY k.clicked_at DESC LIMIT ?`,
      )
      .bind(scope.orgId, scope.envMode, cust.id, cust.click_id ?? "", JOURNEY_MAX_CLICKS)
      .all<{
        id: string;
        affiliate_id: string;
        link_id: string | null;
        sub1: string | null;
        landing_url: string | null;
        referrer_domain: string | null;
        country_code: string | null;
        clicked_at: number;
        utm_source: string | null;
        utm_medium: string | null;
        utm_campaign: string | null;
        device_type: string | null;
        device_os: string | null;
        channel: string | null;
        display_name: string | null;
      }>(),
    db
      .prepare(
        `SELECT e.id, e.event_type, e.event_name, e.affiliate_id, e.click_id, e.coupon_id, e.source, e.properties_json, e.occurred_at, a.display_name, cp.code
         FROM customer_events e LEFT JOIN affiliates a ON a.id = e.affiliate_id LEFT JOIN coupons cp ON cp.id = e.coupon_id
         WHERE e.org_id = ? AND e.env_mode = ? AND e.customer_id = ? ORDER BY e.occurred_at ASC LIMIT 500`,
      )
      .bind(scope.orgId, scope.envMode, cust.id)
      .all<{
        id: string;
        event_type: "signup" | "coupon" | "trial_started" | "churned" | "event";
        event_name: string | null;
        affiliate_id: string | null;
        click_id: string | null;
        coupon_id: string | null;
        source: string;
        properties_json: string | null;
        occurred_at: number;
        display_name: string | null;
        code: string | null;
      }>(),
    db
      .prepare(
        `SELECT v.id, v.affiliate_id, v.coupon_id, v.click_id, v.click_evidence_json, v.event_kind, v.channel, v.gross_amount_minor, v.base_currency, v.status, v.created_at,
                a.display_name, cp.code
         FROM conversions v LEFT JOIN affiliates a ON a.id = v.affiliate_id LEFT JOIN coupons cp ON cp.id = v.coupon_id
         WHERE v.org_id = ? AND v.env_mode = ? AND v.customer_id = ? ORDER BY v.created_at ASC LIMIT 500`,
      )
      .bind(scope.orgId, scope.envMode, cust.id)
      .all<{
        id: string;
        affiliate_id: string | null;
        coupon_id: string | null;
        click_id: string | null;
        click_evidence_json: string | null;
        event_kind: string;
        channel: string | null;
        gross_amount_minor: number;
        base_currency: string;
        status: string;
        created_at: number;
        display_name: string | null;
        code: string | null;
      }>(),
    db
      .prepare(
        `SELECT r.idempotency_key, r.conversion_id, r.refund_amount_minor, r.event_kind, r.created_at, v.base_currency
         FROM refund_events r JOIN conversions v ON v.id = r.conversion_id AND v.org_id = r.org_id
         WHERE +r.org_id = ? AND +v.env_mode = ? AND v.customer_id = ? AND r.idempotency_key NOT LIKE 'intent:%' ORDER BY r.created_at ASC LIMIT 500`,
      )
      .bind(scope.orgId, scope.envMode, cust.id)
      .all<{ idempotency_key: string; conversion_id: string; refund_amount_minor: number; event_kind: string; created_at: number; base_currency: string }>(),
  ]);

  const creditedClickIds = new Set([cust.click_id, ...conversions.results.map((v) => v.click_id)].filter(Boolean) as string[]);
  const out: JourneyEvent[] = [];
  for (const k of clicks.results) {
    out.push({
      type: "click",
      at: Number(k.clicked_at),
      id: k.id,
      affiliateId: k.affiliate_id,
      affiliateName: k.display_name,
      credited: creditedClickIds.has(k.id),
      label: k.link_id ? "link" : "script",
      details: {
        landingPage: cust.gdpr_redacted_at ? null : hostOf(k.landing_url),
        referrer: k.referrer_domain,
        channel: k.channel,
        country: k.country_code,
        device: k.device_type,
        os: k.device_os,
        utmSource: k.utm_source,
        utmMedium: k.utm_medium,
        utmCampaign: k.utm_campaign,
        sub1: cust.gdpr_redacted_at ? null : k.sub1,
      },
    });
  }
  // A sale's click whose raw row was removed by click retention: rebuilt from the evidence kept on the sale.
  const shownClicks = new Set(clicks.results.map((k) => k.id));
  for (const v of conversions.results) {
    if (!v.click_evidence_json || (v.click_id && shownClicks.has(v.click_id))) continue;
    try {
      const ev = JSON.parse(v.click_evidence_json) as Record<string, string | number | null>;
      const id = String(ev.clickId ?? "");
      if (!id || shownClicks.has(id) || !ev.at) continue;
      shownClicks.add(id);
      out.push({
        type: "click",
        at: Number(ev.at),
        id,
        affiliateId: (ev.affiliateId as string) ?? v.affiliate_id,
        affiliateName: v.display_name,
        credited: true,
        label: ev.linkId ? "link" : "script",
        details: {
          landingPage: cust.gdpr_redacted_at ? null : (ev.landingPage as string | null),
          referrer: ev.referrer as string | null,
          channel: (ev.channel as string | null) ?? null,
          country: ev.country as string | null,
          device: ev.device as string | null,
          os: ev.os as string | null,
          utmSource: ev.utmSource as string | null,
          utmMedium: ev.utmMedium as string | null,
          utmCampaign: ev.utmCampaign as string | null,
          archived: true,
        },
      });
    } catch {
      /* malformed evidence: skip */
    }
  }
  const hasSignupEvent = events.results.some((e) => e.event_type === "signup");
  const hasTrialEvent = events.results.some((e) => e.event_type === "trial_started");
  const hasChurnEvent = events.results.some((e) => e.event_type === "churned");
  for (const e of events.results) {
    let props: Record<string, string | number | boolean | null> = {};
    try {
      props = e.properties_json ? (JSON.parse(e.properties_json) as typeof props) : {};
    } catch {
      props = {};
    }
    out.push({
      type: e.event_type === "event" ? "event" : e.event_type,
      at: Number(e.occurred_at),
      id: e.id,
      affiliateId: e.affiliate_id,
      affiliateName: e.display_name,
      credited: e.event_type === "coupon" && Boolean(e.coupon_id && e.coupon_id === cust.coupon_id),
      label: e.event_type === "coupon" ? e.code : e.event_name,
      details: { ...props, source: e.source },
    });
  }
  // Customers from before journeys were recorded (or created by a connector) still show their start.
  if (!hasSignupEvent) out.push({ type: "signup", at: Number(cust.created_at), id: `signup_${cust.id}`, affiliateId: cust.affiliate_id, label: null, details: { source: "record" } });
  if (!hasTrialEvent && cust.trial_started_at) out.push({ type: "trial_started", at: Number(cust.trial_started_at), id: `trial_${cust.id}`, label: null });
  if (!hasChurnEvent && cust.churned_at) out.push({ type: "churned", at: Number(cust.churned_at), id: `churn_${cust.id}`, label: null });
  for (const v of conversions.results) {
    if (v.event_kind === "lead") continue;
    out.push({
      type: "sale",
      at: Number(v.created_at),
      id: v.id,
      affiliateId: v.affiliate_id,
      affiliateName: v.display_name,
      credited: Boolean(v.affiliate_id),
      label: v.code ? `code ${v.code}` : v.channel,
      amountMinor: Number(v.gross_amount_minor),
      currency: v.base_currency,
      details: { status: v.status, kind: v.event_kind, clickId: v.click_id },
    });
  }
  for (const r of refunds.results) {
    out.push({
      type: "refund",
      at: Number(r.created_at),
      id: r.idempotency_key,
      label: r.event_kind,
      amountMinor: Number(r.refund_amount_minor),
      currency: r.base_currency,
      details: { conversionId: r.conversion_id },
    });
  }
  const journey = buildJourney(out, cust.affiliate_id);
  return {
    customer: {
      id: cust.id,
      programId: cust.program_id,
      externalId: cust.external_id,
      status: cust.subscription_status,
      affiliateId: cust.affiliate_id,
      attributionMethod: cust.attribution_method,
      createdAt: Number(cust.created_at),
      redacted: Boolean(cust.gdpr_redacted_at),
    },
    summary: journey.summary,
    events: journey.events,
    omittedClicks: Math.max(0, Number(clickCount?.n ?? 0) - clicks.results.length),
    attributionModel: cust.attribution_model,
  };
}

/**
 * The paths report: customers whose first sale falls in the range, with every click and code they
 * used before it. Capped at `limit` customers (newest first sales); `sampled` says when it was.
 */
export async function loadConversionPaths(
  db: D1Database,
  scope: Scope,
  opts: { programId: string | null; fromMs: number | null; toMs: number | null; limit?: number },
): Promise<ConversionPathsReport & ReportCurrency & { revenueByCurrency: CurrencyRevenue[]; sampled: boolean; partnerNames: Record<string, string> }> {
  const limit = Math.min(Math.max(opts.limit ?? 2000, 1), 5000);
  const programs = await loadReportPrograms(db, scope.orgId, opts.programId);
  const firstSales = await db
    .prepare(
      `SELECT v.customer_id, MIN(v.created_at) AS first_sale_at, SUM(v.gross_amount_minor) AS revenue, v.base_currency AS currency, c.affiliate_id, c.click_id, c.coupon_id
       FROM conversions v JOIN customers c ON c.id = v.customer_id AND c.org_id = v.org_id
       WHERE v.org_id = ? AND v.env_mode = ? AND v.event_kind != 'lead' AND (? IS NULL OR v.program_id = ?)
       GROUP BY v.customer_id
       HAVING (? IS NULL OR MIN(v.created_at) >= ?) AND (? IS NULL OR MIN(v.created_at) <= ?)
       ORDER BY first_sale_at DESC LIMIT ?`,
    )
    .bind(scope.orgId, scope.envMode, opts.programId, opts.programId, opts.fromMs, opts.fromMs, opts.toMs, opts.toMs, limit + 1)
    .all<{ customer_id: string; first_sale_at: number; revenue: number; currency: string; affiliate_id: string | null; click_id: string | null; coupon_id: string | null }>();
  const rows = firstSales.results.slice(0, limit);
  const sampled = firstSales.results.length > limit;
  // A customer belongs to one program, so each row is in one currency. Money in the paths and roles below covers
  // `currency` alone when programs with different currencies are reported together; `revenueByCurrency` has them all.
  const sales = new Map<string, number>();
  const earned = new Map<string, number>();
  for (const r of rows) {
    sales.set(r.currency, (sales.get(r.currency) ?? 0) + 1);
    earned.set(r.currency, (earned.get(r.currency) ?? 0) + Number(r.revenue ?? 0));
  }
  const { currency, mixedCurrencies } = reportCurrency(programs, sales);
  const revenueByCurrency = [...earned]
    .map(([cur, revenueMinor]) => ({ currency: cur, revenueMinor }))
    .sort((a, b) => Number(b.currency === currency) - Number(a.currency === currency) || a.currency.localeCompare(b.currency));
  const byCustomer = new Map<string, PathCustomer & { clickIds: Set<string> }>();
  for (const r of rows) {
    byCustomer.set(r.customer_id, {
      touches: [],
      firstTouchAt: null,
      firstSaleAt: Number(r.first_sale_at),
      revenueMinor: mixedCurrencies && r.currency !== currency ? 0 : Number(r.revenue ?? 0),
      creditedAffiliateId: r.affiliate_id,
      clickIds: new Set(r.click_id ? [r.click_id] : []),
    });
  }
  const ids = [...byCustomer.keys()];
  const touchesRaw: Array<{ customer_id: string; affiliate_id: string; at: number; kind: "link" | "code" }> = [];
  const snapshotted = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const ph = chunk.map(() => "?").join(",");
    // Paths saved at each first sale come first; they outlive the raw clicks.
    const snaps = await db
      .prepare(`SELECT customer_id, touches_json FROM customer_paths WHERE org_id = ? AND env_mode = ? AND customer_id IN (${ph})`)
      .bind(scope.orgId, scope.envMode, ...chunk)
      .all<{ customer_id: string; touches_json: string }>();
    for (const sn of snaps.results) {
      try {
        const list = JSON.parse(sn.touches_json) as Array<{ affiliateId: string; kind: "link" | "code"; at: number }>;
        snapshotted.add(sn.customer_id);
        for (const t of list) touchesRaw.push({ customer_id: sn.customer_id, affiliate_id: t.affiliateId, at: Number(t.at), kind: t.kind });
      } catch {
        /* recompute from clicks below */
      }
    }
    const [clicks, codes, legacy] = await Promise.all([
      db
        .prepare(`SELECT customer_id, affiliate_id, clicked_at AS at FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND customer_id IN (${ph})`)
        .bind(scope.orgId, scope.envMode, ...chunk)
        .all<{ customer_id: string; affiliate_id: string; at: number }>(),
      db
        .prepare(
          `SELECT customer_id, affiliate_id, occurred_at AS at FROM customer_events
           WHERE org_id = ? AND env_mode = ? AND event_type = 'coupon' AND affiliate_id IS NOT NULL AND customer_id IN (${ph})`,
        )
        .bind(scope.orgId, scope.envMode, ...chunk)
        .all<{ customer_id: string; affiliate_id: string; at: number }>(),
      // The credited click of customers from before clicks were linked to customers.
      db
        .prepare(
          `SELECT c.id AS customer_id, k.affiliate_id, k.clicked_at AS at FROM customers c JOIN attributed_clicks k ON k.id = c.click_id AND k.org_id = c.org_id
           WHERE c.org_id = ? AND c.env_mode = ? AND k.customer_id IS NULL AND c.id IN (${ph})`,
        )
        .bind(scope.orgId, scope.envMode, ...chunk)
        .all<{ customer_id: string; affiliate_id: string; at: number }>(),
    ]);
    for (const k of [...clicks.results, ...legacy.results]) if (!snapshotted.has(k.customer_id)) touchesRaw.push({ ...k, at: Number(k.at), kind: "link" });
    for (const k of codes.results) if (!snapshotted.has(k.customer_id)) touchesRaw.push({ ...k, at: Number(k.at), kind: "code" });
  }
  touchesRaw.sort((a, b) => a.at - b.at);
  for (const t of touchesRaw) {
    const c = byCustomer.get(t.customer_id);
    if (!c || t.at > c.firstSaleAt) continue;
    c.touches.push({ affiliateId: t.affiliate_id, kind: t.kind });
    c.firstTouchAt ??= t.at;
  }
  // A sale credited to a code with no recorded touch still shows that partner's code as the path.
  for (const r of rows) {
    const c = byCustomer.get(r.customer_id)!;
    if (!c.touches.length && r.affiliate_id && r.coupon_id) c.touches.push({ affiliateId: r.affiliate_id, kind: "code" });
  }
  const report = summarizeConversionPaths([...byCustomer.values()], { topN: 20 });
  const partnerIds = [...new Set(report.partners.map((p) => p.affiliateId))];
  const partnerNames: Record<string, string> = {};
  for (let i = 0; i < partnerIds.length; i += 90) {
    const chunk = partnerIds.slice(i, i + 90);
    const names = await db
      .prepare(`SELECT id, display_name FROM affiliates WHERE org_id = ? AND id IN (${chunk.map(() => "?").join(",")})`)
      .bind(scope.orgId, ...chunk)
      .all<{ id: string; display_name: string }>();
    for (const n of names.results) partnerNames[n.id] = n.display_name;
  }
  return { ...report, currency, mixedCurrencies, revenueByCurrency, sampled, partnerNames };
}

/**
 * The click behind a sale, copied onto the sale (conversions.click_evidence_json) so the attribution
 * evidence outlives the raw click: when, which partner and link, landing path, campaign, country and
 * device. Never the network hash.
 */
export function clickEvidenceJson(click: Record<string, unknown> | null | undefined): string | null {
  if (!click || typeof click.id !== "string") return null;
  const str = (k: string) => (typeof click[k] === "string" && click[k] ? (click[k] as string) : null);
  return JSON.stringify({
    clickId: click.id,
    at: Number(click.clicked_at) || null,
    affiliateId: str("affiliate_id"),
    linkId: str("link_id"),
    landingPage: hostOf(str("landing_url")),
    referrer: str("referrer_domain"),
    utmSource: str("utm_source"),
    utmMedium: str("utm_medium"),
    utmCampaign: str("utm_campaign"),
    country: str("country_code"),
    channel: str("channel"),
    device: str("device_type"),
    os: str("device_os"),
  });
}

/**
 * Saves the customer's path to their first sale (partner clicks and codes, in order) once, when that
 * sale arrives, so the paths report keeps working after click retention deletes the raw clicks.
 */
export async function saveCustomerPathAtFirstSale(db: D1Database, scope: Scope, input: { customerId: string; programId: string; saleAt: number }): Promise<void> {
  const sales = await db
    .prepare("SELECT COUNT(*) AS n FROM conversions WHERE org_id = ? AND env_mode = ? AND customer_id = ? AND event_kind != 'lead'")
    .bind(scope.orgId, scope.envMode, input.customerId)
    .first<{ n: number }>();
  if (Number(sales?.n ?? 0) !== 1) return;
  const [clicks, codes] = await Promise.all([
    db
      .prepare("SELECT affiliate_id, clicked_at AS at FROM attributed_clicks WHERE org_id = ? AND env_mode = ? AND customer_id = ? AND clicked_at <= ? ORDER BY clicked_at ASC LIMIT 200")
      .bind(scope.orgId, scope.envMode, input.customerId, input.saleAt)
      .all<{ affiliate_id: string; at: number }>(),
    db
      .prepare(
        "SELECT affiliate_id, occurred_at AS at FROM customer_events WHERE org_id = ? AND env_mode = ? AND customer_id = ? AND event_type = 'coupon' AND affiliate_id IS NOT NULL AND occurred_at <= ? LIMIT 50",
      )
      .bind(scope.orgId, scope.envMode, input.customerId, input.saleAt)
      .all<{ affiliate_id: string; at: number }>(),
  ]);
  const touches = [
    ...clicks.results.map((k) => ({ affiliateId: k.affiliate_id, kind: "link" as const, at: Number(k.at) })),
    ...codes.results.map((k) => ({ affiliateId: k.affiliate_id, kind: "code" as const, at: Number(k.at) })),
  ].sort((a, b) => a.at - b.at);
  await db
    .prepare(
      `INSERT OR IGNORE INTO customer_paths (customer_id, org_id, program_id, env_mode, first_touch_at, first_sale_at, touches_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(input.customerId, scope.orgId, input.programId, scope.envMode, touches[0]?.at ?? null, input.saleAt, JSON.stringify(touches), Date.now())
    .run();
}

/** What an erased click loses: everything about the person. Partner, program and time stay, so counts do too. */
const ERASED_CLICK_COLUMNS = `landing_url = NULL, referrer_domain = NULL, sub1 = NULL, sub2 = NULL, sub3 = NULL, sub4 = NULL, sub5 = NULL,
           ip_subnet_hash = NULL, utm_source = NULL, utm_medium = NULL, utm_campaign = NULL, utm_content = NULL, utm_term = NULL,
           country_code = NULL, device_type = NULL, device_os = NULL, previous_click_id = NULL`;

/** GDPR erase: the customer's clicks keep their counts but lose where the person came from. */
export async function redactCustomerJourney(db: D1Database, scope: { orgId: string }, customerId: string): Promise<void> {
  await db.batch([
    db
      .prepare(
        `UPDATE attributed_clicks SET ${ERASED_CLICK_COLUMNS}
         WHERE +org_id = ? AND (customer_id = ? OR id IN (SELECT click_id FROM customers WHERE id = ? AND org_id = ?))`,
      )
      .bind(scope.orgId, customerId, customerId, scope.orgId),
    db.prepare("DELETE FROM customer_events WHERE org_id = ? AND customer_id = ?").bind(scope.orgId, customerId),
    db.prepare("DELETE FROM customer_paths WHERE org_id = ? AND customer_id = ?").bind(scope.orgId, customerId),
    db.prepare("UPDATE conversions SET click_evidence_json = NULL WHERE org_id = ? AND customer_id = ?").bind(scope.orgId, customerId),
  ]);
}

/**
 * GDPR erase of one click: the click, and what was copied from it onto sales (the evidence), fraud flags (the
 * landing address) and customers (sub ids). Repeating it changes nothing, and it still finds the copies after
 * click retention deleted the click itself. Returns the click's program, or why nothing was erased.
 */
export async function redactClick(
  db: D1Database,
  scope: Scope & { programId: string | null },
  clickId: string,
): Promise<{ programId: string; copied: boolean } | "not_found" | "other_program"> {
  const where = "+org_id = ? AND env_mode = ?";
  const found = (sql: string) => db.prepare(sql).bind(clickId, scope.orgId, scope.envMode).first<{ program_id: string }>();
  const click = await found(`SELECT program_id FROM attributed_clicks WHERE id = ? AND ${where} LIMIT 1`);
  const copy =
    (await found(`SELECT program_id FROM conversions WHERE click_id = ? AND ${where} LIMIT 1`)) ??
    (await found(`SELECT program_id FROM customers WHERE click_id = ? AND ${where} LIMIT 1`));
  const programId = (click ?? copy)?.program_id;
  if (!programId) return "not_found";
  if (scope.programId && scope.programId !== programId) return "other_program";
  const erase = (sql: string) => db.prepare(sql).bind(clickId, scope.orgId, scope.envMode, programId);
  await db.batch([
    erase(`UPDATE attributed_clicks SET ${ERASED_CLICK_COLUMNS} WHERE id = ? AND ${where} AND +program_id = ?`),
    erase(
      `UPDATE fraud_flags SET evidence_json = json_remove(evidence_json, '$.landingUrl', '$.referrerDomain')
       WHERE conversion_id IN (SELECT id FROM conversions WHERE click_id = ? AND ${where} AND +program_id = ?) AND json_valid(evidence_json)`,
    ),
    erase(`UPDATE conversions SET click_evidence_json = NULL WHERE click_id = ? AND ${where} AND +program_id = ?`),
    erase(`UPDATE customers SET sub1 = NULL, sub2 = NULL, sub3 = NULL, sub4 = NULL, sub5 = NULL WHERE click_id = ? AND ${where} AND +program_id = ?`),
  ]);
  return { programId, copied: Boolean(copy) };
}

/**
 * Classifies clicks recorded before channels existed (or under an older rules version), a batch per
 * hourly run, so channel reports cover old clicks too.
 */
export async function backfillClickChannels(db: D1Database, batch = 2000): Promise<number> {
  type Row = { id: string; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; referrer_domain: string | null };
  const rows = (
    await db
      .prepare("SELECT id, utm_source, utm_medium, utm_campaign, referrer_domain FROM attributed_clicks WHERE channel IS NULL LIMIT ?")
      .bind(batch)
      .all<Row>()
  ).results;
  // Clicks classified under older rules: one walk through the table per rules version, in id order, a batch
  // per run. An empty cursor means the walk for this version is finished.
  const cursorName = `click_channel_rules:${CHANNEL_RULES_VERSION}`;
  const saved = await db.prepare("SELECT value FROM maintenance_cursors WHERE name = ?").bind(cursorName).first<{ value: string | null }>();
  let cursor: string | null | undefined;
  if (!saved || saved.value) {
    const page = (
      await db
        .prepare("SELECT id, channel_rules_version, utm_source, utm_medium, utm_campaign, referrer_domain FROM attributed_clicks WHERE id > ? ORDER BY id LIMIT ?")
        .bind(saved?.value ?? "", batch)
        .all<Row & { channel_rules_version: number | null }>()
    ).results;
    cursor = page.length < batch ? null : page[page.length - 1]!.id;
    const seen = new Set(rows.map((r) => r.id));
    rows.push(...page.filter((r) => (r.channel_rules_version ?? 0) < CHANNEL_RULES_VERSION && !seen.has(r.id)));
  }
  const stmts = rows.map((r) =>
    db
      .prepare("UPDATE attributed_clicks SET channel = ?, channel_rules_version = ? WHERE id = ?")
      .bind(
        classifyTrafficChannel({ utmSource: r.utm_source, utmMedium: r.utm_medium, utmCampaign: r.utm_campaign, referrerDomain: r.referrer_domain }),
        CHANNEL_RULES_VERSION,
        r.id,
      ),
  );
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  if (cursor !== undefined) {
    await db
      .prepare("INSERT INTO maintenance_cursors (name, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .bind(cursorName, cursor, Date.now())
      .run();
  }
  return rows.length;
}
