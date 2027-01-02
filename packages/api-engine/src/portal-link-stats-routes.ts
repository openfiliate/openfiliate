import type { Hono } from "hono";
import { resolveCommissionPolicy, type CommissionPolicyColumns } from "@openfiliate/core";
import { requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import type { authenticatePortalAffiliate as AuthenticatePortalAffiliate } from "./routes.js";

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 366;

/** Accepts epoch milliseconds or a YYYY-MM-DD day (UTC). `endOfDay` turns a day into the start of the next one. */
export function parseStatsBound(raw: string | undefined, endOfDay: boolean): number | null | "invalid" {
  if (raw == null || raw.trim() === "") return null;
  const v = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const ms = Date.parse(`${v}T00:00:00Z`);
    if (!Number.isFinite(ms)) return "invalid";
    return endOfDay ? ms + DAY_MS : ms;
  }
  if (/^\d{10,14}$/.test(v)) return Number(v);
  return "invalid";
}

type Bucket = { clicks: number; leads: number; sales: number; earningsMinor: number };
const emptyBucket = (): Bucket => ({ clicks: 0, leads: 0, sales: 0, earningsMinor: 0 });

/** How a customer was credited, folded into the buckets the portal shows. */
function sourceKind(method: string | null | undefined): "link" | "coupon" | "deal" | "other" {
  if (method === "link_click") return "link";
  if (method === "web_coupon" || method === "mobile_coupon" || method === "apple_offer_code") return "coupon";
  if (method === "deal_registration") return "deal";
  return "other";
}

/**
 * Per-link performance for the signed-in partner (their own data only):
 *   GET /portal/api/links/stats?from=YYYY-MM-DD|ms&to=YYYY-MM-DD|ms   (default: the last 30 days)
 * Returns clicks, leads (new customers), sales and earnings per short link, plus the partner's
 * plain referral link (`?via=`), promo codes and registered deals, and a sub-ID (sub1) breakdown.
 * Every query is bound to the session's own org + affiliate id; nothing is read from the caller.
 */
export function registerPortalLinkStatsRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest"> & { authenticatePortalAffiliate: typeof AuthenticatePortalAffiliate },
): void {
  const { initRequest, authenticatePortalAffiliate } = helpers;

  /**
   * The program's real crediting rules, for the partner's "Why wasn't my sale credited?" help:
   *   GET /portal/api/attribution-rules
   */
  app.get("/portal/api/attribution-rules", async (c) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const aff = auth.affiliate;
    const prog = await db
      .prepare(
        `SELECT cookie_window_days, attribution_model, coupon_vs_click_priority, hold_window_days, commission_review,
                one_time_purchase_policy, first_purchase_window_days, refund_clawback_policy, refund_clawback_days
         FROM programs WHERE id = ? AND org_id = ?`,
      )
      .bind(aff.program_id, aff.org_id)
      .first<{
        cookie_window_days: number | null;
        attribution_model: string | null;
        coupon_vs_click_priority: string | null;
        hold_window_days: number | null;
        commission_review: string | null;
        one_time_purchase_policy: string | null;
        first_purchase_window_days: number | null;
        refund_clawback_policy: string | null;
        refund_clawback_days: number | null;
      }>();
    const newCustomersOnly = await db
      .prepare("SELECT COUNT(*) AS n FROM coupons WHERE org_id = ? AND affiliate_id = ? AND status = 'active' AND new_customers_only = 1 AND COALESCE(is_safelink, 0) = 0")
      .bind(aff.org_id, aff.id)
      .first<{ n: number }>()
      .catch(() => null);
    // The partner's tier can override the program's commission policies.
    const tierId = (aff as { group_id?: string | null }).group_id ?? null;
    const tierPolicy = tierId
      ? await db
          .prepare(
            "SELECT one_time_purchase_policy, first_purchase_window_days, refund_clawback_policy, refund_clawback_days FROM affiliate_groups WHERE id = ? AND org_id = ?",
          )
          .bind(tierId, aff.org_id)
          .first<CommissionPolicyColumns>()
          .catch(() => null)
      : null;
    const policy = resolveCommissionPolicy(prog, tierPolicy);
    return c.json({
      data: {
        cookieWindowDays: prog?.cookie_window_days ?? null,
        attributionModel: prog?.attribution_model ?? "last_touch",
        couponVsClickPriority: prog?.coupon_vs_click_priority ?? "coupon_wins",
        // The partner's own hold (their tier can change it), as shown with their earnings.
        holdWindowDays: prog?.hold_window_days == null ? null : await service.holdDaysFor(db, aff.org_id, prog.hold_window_days, aff.id),
        oneTimePurchasePolicy: policy.oneTimePurchases,
        firstPurchaseWindowDays: policy.firstPurchaseWindowDays,
        refundClawbackPolicy: policy.refundClawbackPolicy,
        refundClawbackDays: policy.refundClawbackDays,
        commissionReview: prog?.commission_review === "all" || prog?.commission_review === "first_sale" ? prog.commission_review : "auto",
        /** Purchases by the partner themselves are always blocked. */
        selfReferralBlocked: true,
        couponsNewCustomersOnly: Number(newCustomersOnly?.n ?? 0) > 0,
      },
    });
  });

  app.get("/portal/api/links/stats", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const aff = auth.affiliate;
    const orgId = aff.org_id;
    const envMode = (aff as { env_mode?: string | null }).env_mode === "test" ? "test" : "live";

    const now = Date.now();
    const toRaw = parseStatsBound(c.req.query("to"), true);
    const fromRaw = parseStatsBound(c.req.query("from"), false);
    if (toRaw === "invalid" || fromRaw === "invalid") {
      return c.json({ error: { code: "invalid_range", message: "Use dates like 2026-01-31 for from and to." } }, 400);
    }
    const to = Math.min(toRaw ?? now, now + DAY_MS);
    const from = fromRaw ?? to - 30 * DAY_MS;
    if (from >= to) {
      return c.json({ error: { code: "invalid_range", message: "The start date must be before the end date." } }, 400);
    }
    if (to - from > MAX_RANGE_DAYS * DAY_MS) {
      return c.json({ error: { code: "invalid_range", message: `Choose a range of at most ${MAX_RANGE_DAYS} days.` } }, 400);
    }

    const links = (
      await db
        .prepare("SELECT id, short_slug, destination_url, created_at FROM referral_links WHERE org_id = ? AND affiliate_id = ? AND NOT EXISTS (SELECT 1 FROM programs sp WHERE sp.id = referral_links.program_id AND sp.site_links_only = 1) ORDER BY created_at DESC")
        .bind(orgId, aff.id)
        .all<{ id: string; short_slug: string; destination_url: string; created_at: number }>()
    ).results;
    const linkIds = new Set(links.map((l) => l.id));

    const byLink = new Map<string, Bucket>(links.map((l) => [l.id, emptyBucket()]));
    // Clicks on the plain referral link (`?via=handle`) carry no short-link id.
    const viaLink = emptyBucket();
    const coupon = emptyBucket();
    const deal = emptyBucket();
    const other = emptyBucket();
    const bucketFor = (linkId: string | null, kind: "link" | "coupon" | "deal" | "other"): Bucket => {
      if (kind === "coupon") return coupon;
      if (kind === "deal") return deal;
      if (kind === "link") return linkId && linkIds.has(linkId) ? byLink.get(linkId)! : viaLink;
      return other;
    };

    const clickRows = (
      await db
        .prepare(
          `SELECT link_id, COUNT(*) AS n FROM attributed_clicks
           WHERE org_id = ? AND affiliate_id = ? AND env_mode = ? AND clicked_at >= ? AND clicked_at < ? AND (sub1 IS NULL OR sub1 != 'referral_handle')
           GROUP BY link_id`,
        )
        .bind(orgId, aff.id, envMode, from, to)
        .all<{ link_id: string | null; n: number }>()
    ).results;
    for (const r of clickRows) bucketFor(r.link_id, "link").clicks += Number(r.n);

    // Leads: customers credited to this partner in the range, by the link they clicked (their own clicks only).
    const leadRows = (
      await db
        .prepare(
          `SELECT CASE WHEN ac.affiliate_id = cu.affiliate_id THEN ac.link_id END AS link_id, cu.attribution_method AS method, COUNT(*) AS n
           FROM customers cu
           LEFT JOIN attributed_clicks ac ON ac.id = cu.click_id AND ac.org_id = cu.org_id
           WHERE cu.org_id = ? AND cu.affiliate_id = ? AND cu.env_mode = ? AND cu.created_at >= ? AND cu.created_at < ?
           GROUP BY 1, 2`,
        )
        .bind(orgId, aff.id, envMode, from, to)
        .all<{ link_id: string | null; method: string | null; n: number }>()
    ).results;
    for (const r of leadRows) bucketFor(r.link_id, sourceKind(r.method)).leads += Number(r.n);

    // Sales and earnings: the partner's own direct commissions in the range. Refunded (voided) and
    // clawed-back commissions don't count as earnings, and their orders don't count as sales.
    const saleRows = (
      await db
        .prepare(
          `SELECT CASE WHEN ac.affiliate_id = cm.affiliate_id THEN ac.link_id END AS link_id, cu.attribution_method AS method,
                  COUNT(DISTINCT CASE WHEN cm.status NOT IN ('voided', 'clawed_back') AND cv.status NOT IN ('voided', 'clawed_back', 'rejected') THEN cv.id END) AS sales,
                  COALESCE(SUM(CASE WHEN cm.status NOT IN ('voided', 'clawed_back') THEN cm.amount_minor ELSE 0 END), 0) AS earnings
           FROM commissions cm
           JOIN conversions cv ON cv.id = cm.conversion_id AND cv.org_id = cm.org_id
           JOIN customers cu ON cu.id = cv.customer_id AND cu.org_id = cv.org_id
           LEFT JOIN attributed_clicks ac ON ac.id = cu.click_id AND ac.org_id = cu.org_id
           WHERE cm.org_id = ? AND cm.affiliate_id = ? AND cm.env_mode = ? AND cm.commission_tier = 1
             AND cm.created_at >= ? AND cm.created_at < ?
           GROUP BY 1, 2`,
        )
        .bind(orgId, aff.id, envMode, from, to)
        .all<{ link_id: string | null; method: string | null; sales: number; earnings: number }>()
    ).results;
    for (const r of saleRows) {
      const b = bucketFor(r.link_id, sourceKind(r.method));
      b.sales += Number(r.sales);
      b.earningsMinor += Number(r.earnings);
    }

    // Sub-ID breakdown (sub1), only when the partner tagged their links.
    const subMap = new Map<string, Bucket>();
    const subBucket = (key: string) => {
      let b = subMap.get(key);
      if (!b) subMap.set(key, (b = emptyBucket()));
      return b;
    };
    const subClicks = (
      await db
        .prepare(
          `SELECT sub1, COUNT(*) AS n FROM attributed_clicks
           WHERE org_id = ? AND affiliate_id = ? AND env_mode = ? AND clicked_at >= ? AND clicked_at < ? AND sub1 NOT IN ('', 'referral_handle')
           GROUP BY sub1 ORDER BY n DESC LIMIT 50`,
        )
        .bind(orgId, aff.id, envMode, from, to)
        .all<{ sub1: string; n: number }>()
    ).results;
    for (const r of subClicks) subBucket(r.sub1).clicks += Number(r.n);
    const subLeads = (
      await db
        .prepare(
          `SELECT sub1, COUNT(*) AS n FROM customers
           WHERE org_id = ? AND affiliate_id = ? AND env_mode = ? AND created_at >= ? AND created_at < ? AND sub1 NOT IN ('', 'referral_handle')
           GROUP BY sub1 ORDER BY n DESC LIMIT 50`,
        )
        .bind(orgId, aff.id, envMode, from, to)
        .all<{ sub1: string; n: number }>()
    ).results;
    for (const r of subLeads) subBucket(r.sub1).leads += Number(r.n);
    const subSales = (
      await db
        .prepare(
          `SELECT cu.sub1 AS sub1,
                  COUNT(DISTINCT CASE WHEN cm.status NOT IN ('voided', 'clawed_back') AND cv.status NOT IN ('voided', 'clawed_back', 'rejected') THEN cv.id END) AS sales,
                  COALESCE(SUM(CASE WHEN cm.status NOT IN ('voided', 'clawed_back') THEN cm.amount_minor ELSE 0 END), 0) AS earnings
           FROM commissions cm
           JOIN conversions cv ON cv.id = cm.conversion_id AND cv.org_id = cm.org_id
           JOIN customers cu ON cu.id = cv.customer_id AND cu.org_id = cv.org_id
           WHERE cm.org_id = ? AND cm.affiliate_id = ? AND cm.env_mode = ? AND cm.commission_tier = 1
             AND cm.created_at >= ? AND cm.created_at < ? AND cu.sub1 NOT IN ('', 'referral_handle')
           GROUP BY cu.sub1 ORDER BY earnings DESC LIMIT 50`,
        )
        .bind(orgId, aff.id, envMode, from, to)
        .all<{ sub1: string; sales: number; earnings: number }>()
    ).results;
    for (const r of subSales) {
      const b = subBucket(r.sub1);
      b.sales += Number(r.sales);
      b.earningsMinor += Number(r.earnings);
    }

    const currencyRow = await db
      .prepare("SELECT currency FROM programs WHERE id = ? AND org_id = ?")
      .bind(aff.program_id, orgId)
      .first<{ currency: string | null }>()
      .catch(() => null);
    const sum = (rows: Bucket[]) =>
      rows.reduce<Bucket>(
        (acc, b) => ({ clicks: acc.clicks + b.clicks, leads: acc.leads + b.leads, sales: acc.sales + b.sales, earningsMinor: acc.earningsMinor + b.earningsMinor }),
        emptyBucket(),
      );
    const linkRows = links.map((l) => ({ linkId: l.id, shortSlug: l.short_slug, destinationUrl: l.destination_url, ...byLink.get(l.id)! }));
    return c.json({
      range: { from, to, days: Math.round((to - from) / DAY_MS) },
      currency: currencyRow?.currency ?? "USD",
      links: linkRows,
      /** Clicks and sales through the plain `?via=` referral link (no short link). */
      referralLink: viaLink,
      coupons: coupon,
      deals: deal,
      other,
      totals: sum([...linkRows, viaLink, coupon, deal, other]),
      subIds: [...subMap.entries()]
        .map(([sub1, b]) => ({ sub1, ...b }))
        .sort((a, b) => b.clicks - a.clicks || b.earningsMinor - a.earningsMinor)
        .slice(0, 25),
    });
  });
}
