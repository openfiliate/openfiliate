/**
 * Conversion paths: what each click records about where it came from (campaign tags, a coarse
 * device), and how a customer's clicks, sign-up, purchases and refunds are put in order. Pure
 * functions, no I/O. Nothing here identifies a person: no raw IP, no full user agent, no fingerprint.
 */

export interface ClickCampaign {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
}

const UTM_MAX = 120;

const cleanTag = (v: string | null | undefined): string | null => {
  const t = (v ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return t ? t.slice(0, UTM_MAX) : null;
};

/** `utm_*` tags from a landing URL (or any URL / query string). Unknown or unparsable input gives nulls. */
export function extractUtmTags(...sources: Array<string | URLSearchParams | null | undefined>): ClickCampaign {
  const out: ClickCampaign = { utmSource: null, utmMedium: null, utmCampaign: null, utmContent: null, utmTerm: null };
  for (const src of sources) {
    if (!src) continue;
    let params: URLSearchParams | null = null;
    if (src instanceof URLSearchParams) params = src;
    else {
      try {
        params = new URL(src).searchParams;
      } catch {
        try {
          params = new URLSearchParams(src.includes("?") ? src.slice(src.indexOf("?") + 1) : src);
        } catch {
          params = null;
        }
      }
    }
    if (!params) continue;
    out.utmSource ??= cleanTag(params.get("utm_source"));
    out.utmMedium ??= cleanTag(params.get("utm_medium"));
    out.utmCampaign ??= cleanTag(params.get("utm_campaign"));
    out.utmContent ??= cleanTag(params.get("utm_content"));
    out.utmTerm ??= cleanTag(params.get("utm_term"));
  }
  return out;
}

export type DeviceType = "mobile" | "tablet" | "desktop" | "bot";
export type DeviceOs = "iOS" | "Android" | "macOS" | "Windows" | "Linux" | "ChromeOS" | "Other";

const BOT_RE = /bot\b|crawler|spider|slurp|facebookexternalhit|embedly|preview|headless|lighthouse|curl\/|wget\/|python-requests|httpclient/i;

/**
 * A coarse device class and OS for reports ("mobile / iOS"). Prefers User-Agent Client Hints
 * (`Sec-CH-UA-Mobile`, `Sec-CH-UA-Platform`) when the browser sends them. Never stores the user agent.
 */
export function classifyDevice(userAgent: string | null | undefined, hints?: { mobile?: string | null; platform?: string | null }): { type: DeviceType | null; os: DeviceOs } {
  const ua = userAgent ?? "";
  const platform = (hints?.platform ?? "").replace(/"/g, "").trim().toLowerCase();
  let os: DeviceOs = "Other";
  if (platform) {
    os =
      platform === "ios"
        ? "iOS"
        : platform === "android"
          ? "Android"
          : platform === "macos"
            ? "macOS"
            : platform === "windows"
              ? "Windows"
              : platform === "chrome os" || platform === "chromeos"
                ? "ChromeOS"
                : platform === "linux"
                  ? "Linux"
                  : "Other";
  }
  if (os === "Other") {
    os = /iPhone|iPad|iPod|iOS/i.test(ua)
      ? "iOS"
      : /Android/i.test(ua)
        ? "Android"
        : /CrOS/i.test(ua)
          ? "ChromeOS"
          : /Macintosh|Mac OS X/i.test(ua)
            ? "macOS"
            : /Windows/i.test(ua)
              ? "Windows"
              : /Linux/i.test(ua)
                ? "Linux"
                : "Other";
  }
  if (!ua && !platform) return { type: null, os };
  if (BOT_RE.test(ua)) return { type: "bot", os };
  const mobileHint = (hints?.mobile ?? "").trim();
  if (mobileHint === "?1") return { type: "mobile", os };
  if (/iPad|Tablet|PlayBook|Silk|Kindle/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return { type: "tablet", os };
  if (/Mobi|iPhone|iPod|Android.*Mobile|Windows Phone/i.test(ua)) return { type: "mobile", os };
  return { type: "desktop", os };
}

// ---------------------------------------------------------------------------------------------
// Customer journey

export type JourneyEventType =
  | "click"
  | "coupon"
  | "signup"
  | "trial_started"
  | "event"
  | "sale"
  | "refund"
  | "churned";

export interface JourneyEvent {
  type: JourneyEventType;
  at: number;
  /** Stable id of the underlying record (click, conversion, refund or customer event). */
  id: string;
  affiliateId?: string | null;
  affiliateName?: string | null;
  /** The click or code this step credits, when it does. */
  credited?: boolean;
  label?: string | null;
  amountMinor?: number | null;
  currency?: string | null;
  details?: Record<string, string | number | boolean | null>;
}

export interface JourneySummary {
  touches: number;
  partners: number;
  firstTouchAt: number | null;
  firstTouchAffiliateId: string | null;
  lastTouchAffiliateId: string | null;
  creditedAffiliateId: string | null;
  signedUpAt: number | null;
  firstSaleAt: number | null;
  /** Milliseconds from the first touch to the first sale (null until both exist). */
  timeToConvertMs: number | null;
  /** Touches (clicks and codes) before the first sale. */
  touchesToConvert: number | null;
  revenueMinor: number;
  refundedMinor: number;
}

const ORDER: Record<JourneyEventType, number> = { click: 0, coupon: 1, signup: 2, trial_started: 3, event: 4, sale: 5, refund: 6, churned: 7 };

/** Orders events by time (ties: click before code before sign-up before sale…) and summarizes the path. */
export function buildJourney(events: JourneyEvent[], creditedAffiliateId: string | null): { events: JourneyEvent[]; summary: JourneySummary } {
  const sorted = [...events].sort((a, b) => a.at - b.at || ORDER[a.type] - ORDER[b.type] || a.id.localeCompare(b.id));
  const touches = sorted.filter((e) => e.type === "click" || e.type === "coupon");
  const firstSale = sorted.find((e) => e.type === "sale");
  const signup = sorted.find((e) => e.type === "signup");
  const partners = new Set(touches.map((t) => t.affiliateId).filter(Boolean));
  const firstTouch = touches[0] ?? null;
  const lastTouchBeforeSale = firstSale ? [...touches].reverse().find((t) => t.at <= firstSale.at) ?? null : touches[touches.length - 1] ?? null;
  return {
    events: sorted,
    summary: {
      touches: touches.length,
      partners: partners.size,
      firstTouchAt: firstTouch?.at ?? null,
      firstTouchAffiliateId: firstTouch?.affiliateId ?? null,
      lastTouchAffiliateId: lastTouchBeforeSale?.affiliateId ?? null,
      creditedAffiliateId,
      signedUpAt: signup?.at ?? null,
      firstSaleAt: firstSale?.at ?? null,
      timeToConvertMs: firstTouch && firstSale ? Math.max(0, firstSale.at - firstTouch.at) : null,
      touchesToConvert: firstSale ? touches.filter((t) => t.at <= firstSale.at).length : null,
      revenueMinor: sorted.filter((e) => e.type === "sale").reduce((s, e) => s + (e.amountMinor ?? 0), 0),
      refundedMinor: sorted.filter((e) => e.type === "refund").reduce((s, e) => s + (e.amountMinor ?? 0), 0),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Conversion paths report

export interface PathCustomer {
  /** Touches in time order before the first sale: `{ affiliateId, kind }`. */
  touches: Array<{ affiliateId: string; kind: "link" | "code" }>;
  firstTouchAt: number | null;
  firstSaleAt: number;
  revenueMinor: number;
  creditedAffiliateId: string | null;
}

/** Credit a partner would get under one attribution model: fractional first sales and revenue. */
export interface ModelCredit {
  sales: number;
  revenueMinor: number;
}

/**
 * What-if attribution: the same paths credited by other models. Never changes commissions.
 * first/last: all credit to the first/last touch; linear: equal shares per touch; position: 40% first,
 * 40% last, 20% shared by the touches in between (50/50 for two touches).
 */
export type AttributionModelName = "first" | "last" | "linear" | "position";

export interface PartnerPathRoles {
  affiliateId: string;
  credited: number;
  creditedRevenueMinor: number;
  models: Record<AttributionModelName, ModelCredit>;
  solo: number;
  introducer: number;
  influencer: number;
  closer: number;
  assists: number;
}

export interface ConversionPathsReport {
  customers: number;
  multiTouchCustomers: number;
  multiPartnerCustomers: number;
  touchesToConvert: Array<{ bucket: string; customers: number }>;
  timeToConvert: Array<{ bucket: string; customers: number }>;
  medianTimeToConvertMs: number | null;
  topPaths: Array<{ path: string[]; customers: number; revenueMinor: number }>;
  /**
   * Per partner, over customers whose path reached a first sale: sales credited to them, and their role
   * in each path. Roles are labels only; commissions follow the program's attribution model.
   * solo: the only partner; introducer: first of several; closer: last of several; influencer: in
   * between; assists: touched the path but someone else was credited.
   */
  partners: Array<PartnerPathRoles>;
}

const TIME_BUCKETS: Array<[string, number]> = [
  ["same_day", 86_400_000],
  ["1_7_days", 7 * 86_400_000],
  ["8_30_days", 30 * 86_400_000],
  ["31_90_days", 90 * 86_400_000],
];

/**
 * Aggregates customers' paths to their first sale: how many touches and how long it took, the most
 * common sequences of partners (`<affiliateId>:<link|code>` steps; repeats collapsed; long paths
 * keep their first steps and the last), and each partner's roles next to the sales they were credited with.
 */
export function summarizeConversionPaths(customers: PathCustomer[], opts: { topN?: number; maxPathLength?: number } = {}): ConversionPathsReport {
  const topN = opts.topN ?? 10;
  const maxLen = opts.maxPathLength ?? 5;
  const touchBuckets = new Map<string, number>([["0", 0], ["1", 0], ["2", 0], ["3", 0], ["4+", 0]]);
  const timeBuckets = new Map<string, number>([...TIME_BUCKETS.map(([b]) => [b, 0] as [string, number]), ["over_90_days", 0], ["unknown", 0]]);
  const paths = new Map<string, { path: string[]; customers: number; revenueMinor: number }>();
  const partners = new Map<string, PartnerPathRoles>();
  const p = (id: string) => {
    let r = partners.get(id);
    if (!r)
      partners.set(
        id,
        (r = {
          affiliateId: id,
          credited: 0,
          creditedRevenueMinor: 0,
          models: { first: { sales: 0, revenueMinor: 0 }, last: { sales: 0, revenueMinor: 0 }, linear: { sales: 0, revenueMinor: 0 }, position: { sales: 0, revenueMinor: 0 } },
          solo: 0,
          introducer: 0,
          influencer: 0,
          closer: 0,
          assists: 0,
        }),
      );
    return r;
  };
  const durations: number[] = [];
  let multiTouch = 0;
  let multiPartner = 0;
  for (const c of customers) {
    const n = c.touches.length;
    touchBuckets.set(n >= 4 ? "4+" : String(n), (touchBuckets.get(n >= 4 ? "4+" : String(n)) ?? 0) + 1);
    if (n > 1) multiTouch++;
    const ids = [...new Set(c.touches.map((t) => t.affiliateId))];
    if (ids.length > 1) multiPartner++;
    if (c.firstTouchAt != null) {
      const ms = Math.max(0, c.firstSaleAt - c.firstTouchAt);
      durations.push(ms);
      const b = TIME_BUCKETS.find(([, lim]) => ms < lim)?.[0] ?? "over_90_days";
      timeBuckets.set(b, (timeBuckets.get(b) ?? 0) + 1);
    } else timeBuckets.set("unknown", (timeBuckets.get("unknown") ?? 0) + 1);
    // Consecutive touches by the same partner through the same channel count once in a path.
    const steps: string[] = [];
    for (const t of c.touches) {
      const step = `${t.affiliateId}:${t.kind}`;
      if (steps[steps.length - 1] !== step) steps.push(step);
    }
    const shown = steps.length > maxLen ? [...steps.slice(0, maxLen - 1), "…", steps[steps.length - 1]!] : steps;
    const key = shown.join(">") || "(none)";
    const row = paths.get(key) ?? { path: shown.length ? shown : ["(none)"], customers: 0, revenueMinor: 0 };
    row.customers++;
    row.revenueMinor += c.revenueMinor;
    paths.set(key, row);
    if (n) {
      const give = (model: AttributionModelName, id: string, share: number) => {
        const m = p(id).models[model];
        m.sales += share;
        m.revenueMinor += share * c.revenueMinor;
      };
      give("first", c.touches[0]!.affiliateId, 1);
      give("last", c.touches[n - 1]!.affiliateId, 1);
      for (const t of c.touches) give("linear", t.affiliateId, 1 / n);
      if (n === 1) give("position", c.touches[0]!.affiliateId, 1);
      else if (n === 2) {
        give("position", c.touches[0]!.affiliateId, 0.5);
        give("position", c.touches[1]!.affiliateId, 0.5);
      } else {
        give("position", c.touches[0]!.affiliateId, 0.4);
        give("position", c.touches[n - 1]!.affiliateId, 0.4);
        for (const t of c.touches.slice(1, -1)) give("position", t.affiliateId, 0.2 / (n - 2));
      }
    }
    if (ids.length === 1) p(ids[0]!).solo++;
    else if (ids.length > 1) {
      const first = c.touches[0]!.affiliateId;
      const last = c.touches[n - 1]!.affiliateId;
      p(first).introducer++;
      if (last !== first) p(last).closer++;
      for (const id of ids) if (id !== first && id !== last) p(id).influencer++;
    }
    if (c.creditedAffiliateId) {
      const r = p(c.creditedAffiliateId);
      r.credited++;
      r.creditedRevenueMinor += c.revenueMinor;
    }
    for (const id of ids) if (id !== c.creditedAffiliateId) p(id).assists++;
  }
  durations.sort((a, b) => a - b);
  const median =
    durations.length === 0
      ? null
      : durations.length % 2
        ? durations[(durations.length - 1) / 2]!
        : Math.round((durations[durations.length / 2 - 1]! + durations[durations.length / 2]!) / 2);
  return {
    customers: customers.length,
    multiTouchCustomers: multiTouch,
    multiPartnerCustomers: multiPartner,
    touchesToConvert: [...touchBuckets].map(([bucket, n]) => ({ bucket, customers: n })),
    timeToConvert: [...timeBuckets].map(([bucket, n]) => ({ bucket, customers: n })),
    medianTimeToConvertMs: median,
    topPaths: [...paths.values()].sort((a, b) => b.customers - a.customers || b.revenueMinor - a.revenueMinor).slice(0, topN),
    partners: [...partners.values()].map((r) => ({
      ...r,
      models: Object.fromEntries(
        (Object.entries(r.models) as Array<[AttributionModelName, ModelCredit]>).map(([k, v]) => [k, { sales: Math.round(v.sales * 100) / 100, revenueMinor: Math.round(v.revenueMinor) }]),
      ) as Record<AttributionModelName, ModelCredit>,
    })).sort((a, b) => b.credited - a.credited || b.assists - a.assists || a.affiliateId.localeCompare(b.affiliateId)),
  };
}
