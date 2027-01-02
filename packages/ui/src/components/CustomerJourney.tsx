import React, { useEffect, useMemo, useRef, useState } from "react";
import { ColumnChart, Legend, SegmentedBar, intlLocale } from "./Charts.js";
import { humanizeStatusLabel } from "./ConsolePrimitives.js";
import { HistoryLimitNotice, type HistoryLimit } from "./AnalyticsPanels.js";

/**
 * Conversion paths in the brand console (self-hosted and Cloud): the Customers page (search, then a
 * customer's journey: every partner click, code, sign-up, milestone, sale and refund in order) and the
 * Conversion paths report (touches and time to the first sale, common partner sequences, partner roles).
 * Data: GET /v1/customers, /v1/customers/:id/journey and /v1/analytics/conversion-paths.
 */

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
type Money = (minor: number, currency?: string) => string;
const valueOf = (e: { target: unknown }): string => String((e.target as { value?: unknown }).value ?? "");

interface JourneyEvent {
  type: "click" | "coupon" | "signup" | "trial_started" | "event" | "sale" | "refund" | "churned";
  at: number;
  id: string;
  affiliateId?: string | null;
  affiliateName?: string | null;
  credited?: boolean;
  label?: string | null;
  amountMinor?: number | null;
  currency?: string | null;
  details?: Record<string, string | number | boolean | null>;
}

interface Journey {
  customer: { id: string; programId: string; externalId: string; status: string | null; affiliateId: string | null; attributionMethod: string | null; createdAt: number; redacted: boolean };
  summary: {
    touches: number;
    partners: number;
    firstTouchAt: number | null;
    firstTouchAffiliateId: string | null;
    lastTouchAffiliateId: string | null;
    creditedAffiliateId: string | null;
    signedUpAt: number | null;
    firstSaleAt: number | null;
    timeToConvertMs: number | null;
    touchesToConvert: number | null;
    revenueMinor: number;
    refundedMinor: number;
  };
  events: JourneyEvent[];
  omittedClicks: number;
  attributionModel: string | null;
}

interface CustomerRow {
  id: string;
  program_id: string;
  external_id: string;
  affiliate_id: string | null;
  subscription_status: string | null;
  attribution_method: string | null;
  created_at: number;
  gdpr_redacted_at?: number | null;
}

const STYLE = `
.ofj{--ofj-line:var(--border,#e5e5de)}
.ofj-toolbar{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.ofj-toolbar .of-input{flex:1 1 220px;min-width:0;width:auto}
.ofj-toolbar .of-select{flex:0 0 auto;width:auto;min-width:160px}
.ofj [data-ofj-heading]:focus{outline:none}
.ofj-split{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
@media(min-width:1100px){.ofj-split.has-detail{grid-template-columns:minmax(0,5fr) minmax(0,7fr)}}
.ofj-list{list-style:none;margin:0;padding:0;border:1px solid var(--ofj-line);border-radius:var(--radius,12px);overflow:hidden}
.ofj-list li+li{border-top:1px solid var(--ofj-line)}
.ofj-rowbtn{all:unset;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 12px;width:100%;padding:10px 14px;cursor:pointer}
.ofj-rowbtn:hover,.ofj-rowbtn[aria-current=true]{background:var(--brand-tint,#f2f5e6)}
.ofj-rowbtn:focus-visible{outline:2px solid var(--brand,#5b6f00);outline-offset:-2px}
.ofj-rowmeta{grid-column:1/-1;font-size:12.5px;color:var(--muted,#6b6b66);display:flex;gap:10px;flex-wrap:wrap}
.ofj-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px}
.ofj-kpi{border:1px solid var(--ofj-line);border-radius:var(--radius-sm,8px);padding:10px 12px;background:var(--surface,#fff)}
.ofj-kpi b{display:block;font-size:18px;line-height:1.25;font-variant-numeric:tabular-nums}
.ofj-kpi span{font-size:12px;color:var(--muted,#6b6b66)}
.ofj-tl{list-style:none;margin:0;padding:0;position:relative}
.ofj-tl:before{content:"";position:absolute;inset-inline-start:13px;top:6px;bottom:6px;width:2px;background:var(--ofj-line)}
.ofj-step{position:relative;display:grid;grid-template-columns:28px minmax(0,1fr);gap:10px;padding:6px 0}
.ofj-dot{width:28px;height:28px;border-radius:999px;display:flex;align-items:center;justify-content:center;font-size:13px;background:var(--surface,#fff);border:2px solid var(--ofj-line);position:relative;z-index:1}
.ofj-step[data-type=sale] .ofj-dot{border-color:var(--ok,#1a7f37);color:var(--ok,#1a7f37)}
.ofj-step[data-type=refund] .ofj-dot,.ofj-step[data-type=churned] .ofj-dot{border-color:var(--err,#b42318);color:var(--err,#b42318)}
.ofj-step[data-credited=true] .ofj-dot{border-color:var(--brand,#5b6f00);background:var(--brand,#5b6f00);color:#fff}
.ofj-head{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.ofj-time{font-size:12px;color:var(--muted,#6b6b66);font-variant-numeric:tabular-nums}
.ofj-gap{font-size:11.5px;color:var(--muted,#6b6b66);padding:2px 0 2px 38px}
.ofj-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}
.ofj-chip{font-size:11.5px;padding:1px 8px;border-radius:999px;border:1px solid var(--ofj-line);color:var(--text-secondary,#4a4a45);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ofj-bars{display:grid;gap:6px}
.ofj-bar{display:grid;grid-template-columns:110px minmax(0,1fr) 48px;gap:8px;align-items:center;font-size:12.5px}
.ofj-bar i{display:block;height:10px;border-radius:999px;background:var(--brand,#5b6f00);min-width:2px}
.ofj-bar em{font-style:normal;text-align:end;font-variant-numeric:tabular-nums}
.ofj-path{display:flex;gap:4px;align-items:center;flex-wrap:wrap}
.ofj-path .ofj-chip{background:var(--surface,#fff)}
.ofj-tablewrap{overflow-x:auto}
.ofj-table{width:100%;border-collapse:collapse;font-size:13px}
.ofj-table th,.ofj-table td{padding:8px 10px;border-bottom:1px solid var(--ofj-line);text-align:start;white-space:nowrap}
.ofj-table td.num,.ofj-table th.num{text-align:end;font-variant-numeric:tabular-nums}
.ofj-two{display:grid;grid-template-columns:minmax(0,1fr);gap:16px}
@media(min-width:900px){.ofj-two{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}}
`;

function Styles() {
  return <style>{STYLE}</style>;
}

const DAY = 86_400_000;

/**
 * A number with its unit in the viewer's language ("3 days", "٣ أيام", "3日"): Intl.NumberFormat's
 * unit style applies each language's plural rules, which a single translated string can't.
 */
function formatUnit(n: number, unit: "minute" | "hour" | "day" | "week", locale?: string): string | null {
  try {
    return new Intl.NumberFormat(intlLocale(locale), { style: "unit", unit, unitDisplay: "long", maximumFractionDigits: 0 }).format(n);
  } catch {
    return null;
  }
}

/** "4 minutes", "3 hours", "2 days", "5 weeks": the gap between two steps or the time to a first sale. */
export function formatJourneyDuration(ms: number, t: T, locale?: string): string {
  if (ms < 60_000) return t("journey.durSeconds", undefined, "under a minute");
  const [n, unit, key, fb] =
    ms < 3_600_000
      ? ([Math.round(ms / 60_000), "minute", "journey.durMinutes", "{{n}} min"] as const)
      : ms < DAY
        ? ([Math.round(ms / 3_600_000), "hour", "journey.durHours", "{{n}} h"] as const)
        : ms < 14 * DAY
          ? ([Math.round(ms / DAY), "day", "journey.durDays", "{{n}} days"] as const)
          : ([Math.round(ms / (7 * DAY)), "week", "journey.durWeeks", "{{n}} weeks"] as const);
  return formatUnit(n, unit, locale) ?? t(key, { n }, fb);
}

const MISSING = "\u0000";

/**
 * A message that depends on a count, chosen by the language's CLDR plural category: keys
 * `<key>_zero|_one|_two|_few|_many|_other` (Arabic uses all six, Japanese only `_other`).
 * `{{n}}` is the count formatted for the locale.
 */
export function pluralT(t: T, locale: string | undefined, key: string, n: number, vars: Record<string, string | number> = {}, fallbackOther = ""): string {
  let cat = "other";
  try {
    cat = new Intl.PluralRules(locale).select(n);
  } catch {
    cat = n === 1 ? "one" : "other";
  }
  let shown: string = String(n);
  try {
    shown = new Intl.NumberFormat(intlLocale(locale)).format(n);
  } catch {
    shown = String(n);
  }
  const all: Record<string, string | number> = { ...vars, n: shown };
  const exact = t(`${key}_${cat}`, all, MISSING);
  return exact !== MISSING ? exact : t(`${key}_other`, all, fallbackOther.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(all[k] ?? "")));
}

/**
 * A whole translated sentence with React elements in it ("Commission goes to {{partner}} through
 * {{how}}."): translators see and reorder the full sentence instead of fragments joined in code.
 */
export function richT(t: T, key: string, nodes: Record<string, React.ReactNode>, vars: Record<string, string | number> = {}, fallback = ""): React.ReactNode[] {
  const marks: Record<string, string> = {};
  for (const name of Object.keys(nodes)) marks[name] = `\u0001${name}\u0001`;
  const text = t(key, { ...vars, ...marks }, fallback);
  return text.split(/\u0001(\w+)\u0001/).map((part, i) => (i % 2 === 1 ? <React.Fragment key={i}>{nodes[part] ?? part}</React.Fragment> : part));
}

const fmtTime = (ms: number, locale?: string) => {
  try {
    return new Date(ms).toLocaleString(intlLocale(locale), { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  }
};

const ICON: Record<JourneyEvent["type"], string> = {
  click: "↗",
  coupon: "%",
  signup: "+",
  trial_started: "◷",
  event: "★",
  sale: "$",
  refund: "↺",
  churned: "×",
};

/** The sale named the partner itself (`referralHandle`): the server stores that as a click nobody made. */
const isNamedReferral = (e: JourneyEvent) => e.type === "click" && e.details?.sub1 === "referral_handle";

const CHANNEL: Record<string, string> = { web: "Web", ios: "iOS", android: "Android", api: "API" };

/** Where a sale was made, as people write it. */
export const saleChannelLabel = (channel: string): string => CHANNEL[channel] ?? channel.replace(/_/g, " ");

/** What a sale was: first payment, renewal, one-time purchase. */

export function saleKindLabel(kind: string, t: T): string {
  if (kind === "initial") return t("journey.kindInitial", undefined, "first payment");
  if (kind === "renewal") return t("journey.kindRenewal", undefined, "renewal");
  if (kind === "one_time") return t("journey.kindOneTime", undefined, "one-time purchase");
  return kind.replace(/_/g, " ");
}

function eventTitle(e: JourneyEvent, t: T, money: Money): string {
  const who = e.affiliateName || e.affiliateId || "";
  switch (e.type) {
    case "click":
      if (who && isNamedReferral(e)) return t("journey.evReferred", { partner: who }, "Referred by {{partner}}");
      return who ? t("journey.evClick", { partner: who }, "Clicked {{partner}}'s link") : t("journey.evClickNoPartner", undefined, "Clicked a partner link");
    case "coupon":
      return t("journey.evCoupon", { code: e.label ?? "", partner: who }, "Used code {{code}} ({{partner}})");
    case "signup":
      return e.label ? t("journey.evSignupNamed", { name: e.label }, "{{name}}") : t("journey.evSignup", undefined, "Signed up");
    case "trial_started":
      return t("journey.evTrial", undefined, "Started a trial");
    case "event":
      return e.label ?? t("journey.evMilestone", undefined, "Milestone");
    case "sale":
      return t("journey.evSale", { amount: money(e.amountMinor ?? 0, e.currency ?? undefined) }, "Paid {{amount}}");
    case "refund":
      return t("journey.evRefund", { amount: money(e.amountMinor ?? 0, e.currency ?? undefined) }, "Refunded {{amount}}");
    case "churned":
      return t("journey.evChurned", undefined, "Cancelled");
  }
}

function Chips({ e, t }: { e: JourneyEvent; t: T }) {
  const d = e.details ?? {};
  const chips: Array<[string, string]> = [];
  const add = (label: string, v: unknown) => {
    if (v != null && v !== "" && v !== false) chips.push([label, String(v)]);
  };
  if (isNamedReferral(e)) return null;
  if (e.type === "click") {
    add(t("journey.chipLanding", undefined, "Landing"), d.landingPage);
    add(t("journey.chipFrom", undefined, "From"), d.referrer);
    const utm = [d.utmSource, d.utmMedium, d.utmCampaign].filter(Boolean).join(" / ");
    add("UTM", utm);
    add(t("journey.chipDevice", undefined, "Device"), [d.device, d.os && d.os !== "Other" ? d.os : null].filter(Boolean).join(" · "));
    add(t("journey.chipCountry", undefined, "Country"), d.country);
    add("sub1", d.sub1);
    add(t("journey.chipVia", undefined, "Via"), e.label === "link" ? t("journey.viaShortLink", undefined, "short link") : t("journey.viaSite", undefined, "your site"));
  } else if (e.type === "sale") {
    add(t("journey.chipStatus", undefined, "Status"), d.status ? humanizeStatusLabel(String(d.status)) : null);
    add(t("journey.chipKind", undefined, "Kind"), d.kind ? saleKindLabel(String(d.kind), t) : null);
    if (e.label) add(t("journey.chipVia", undefined, "Via"), saleChannelLabel(e.label));
  } else if (e.type !== "refund") {
    for (const [k, v] of Object.entries(d)) if (k !== "source") add(k, v);
  }
  if (!chips.length) return null;
  return (
    <div className="ofj-chips">
      {chips.map(([k, v]) => (
        <span key={k} className="ofj-chip" title={`${k}: ${v}`}>
          {k}: {v}
        </span>
      ))}
    </div>
  );
}

/** One customer's journey: summary tiles, how the sale was credited, and the timeline. */
export function CustomerJourneyView({
  t,
  apiFetch,
  customerId,
  formatMoney,
  locale,
  onOpenPartner,
  onClose,
}: {
  t: T;
  apiFetch: ApiFetch;
  customerId: string;
  formatMoney: Money;
  locale?: string;
  onOpenPartner?: (affiliateId: string) => void;
  onClose?: () => void;
}) {
  const [journey, setJourney] = useState<Journey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let live = true;
    setJourney(null);
    setError(null);
    apiFetch<{ data: Journey }>(`/v1/customers/${encodeURIComponent(customerId)}/journey`)
      .then((r) => live && (setJourney(r.data), requestAnimationFrame(() => (headingRef.current as { focus?: () => void } | null)?.focus?.())))
      .catch((err) => live && setError(err instanceof Error && err.message ? err.message : t("journey.loadFailed", undefined, "Couldn't load this customer's journey.")));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  if (error) {
    return (
      <section className="of-card of-stack ofj" data-testid="customer-journey-error">
        <Styles />
        <p role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      </section>
    );
  }
  if (!journey) {
    return (
      <section className="of-card ofj" aria-busy="true" data-testid="customer-journey-loading">
        <Styles />
        <p className="of-muted" style={{ margin: 0 }}>
          {t("journey.loading", undefined, "Loading journey…")}
        </p>
      </section>
    );
  }
  const s = journey.summary;
  const partnerName = (id: string | null) => (id ? journey.events.find((e) => e.affiliateId === id && e.affiliateName)?.affiliateName ?? id : null);
  const credited = partnerName(s.creditedAffiliateId);
  // One whole sentence per way of crediting (translators see the full sentence, never fragments).
  const method = journey.customer.attributionMethod ?? "";
  const lastClick = journey.attributionModel !== "first_touch";
  const sentence =
    method === "web_coupon" || method === "mobile_coupon"
      ? (["journey.creditedSentence_coupon", "Commission goes to {{partner}} through their promo code."] as const)
      : method === "apple_offer_code"
        ? (["journey.creditedSentence_offerCode", "Commission goes to {{partner}} through their App Store offer code."] as const)
        : method === "manual_api"
          ? (["journey.creditedSentence_manual", "Commission goes to {{partner}}, assigned by hand or through the API."] as const)
          : method === "deal_registration"
            ? (["journey.creditedSentence_deal", "Commission goes to {{partner}} through a deal they registered."] as const)
            : lastClick
              ? (["journey.creditedSentence_lastClick", "Commission goes to {{partner}} through their link (last click)."] as const)
              : (["journey.creditedSentence_firstClick", "Commission goes to {{partner}} through their link (first click)."] as const);
  return (
    <section className="of-card of-stack ofj" style={{ gap: 14 }} aria-labelledby="ofj-journey-title" data-testid="customer-journey">
      <Styles />
      <div className="of-row" style={{ justifyContent: "space-between", alignItems: "flex-start", gap: 8, flexWrap: "wrap" }}>
        <div className="of-stack" style={{ gap: 2, minWidth: 0 }}>
          <h3 id="ofj-journey-title" ref={headingRef} tabIndex={-1} data-ofj-heading="" className="of-card-title" style={{ margin: 0, overflowWrap: "anywhere" }}>
            {journey.customer.redacted ? t("journey.redactedCustomer", undefined, "Erased customer") : journey.customer.externalId}
          </h3>
          <span className="of-muted" style={{ fontSize: 12.5 }}>
            {journey.customer.status ? `${humanizeStatusLabel(journey.customer.status)} · ` : ""}
            <span className="of-mono">{journey.customer.id}</span>
          </span>
        </div>
        {onClose ? (
          <button type="button" className="of-btn of-btn-sm of-btn-ghost" onClick={onClose} data-testid="customer-journey-close">
            {t("journey.close", undefined, "Close")}
          </button>
        ) : null}
      </div>

      <div className="ofj-kpis">
        <div className="ofj-kpi">
          <b>{s.timeToConvertMs == null ? "—" : formatJourneyDuration(s.timeToConvertMs, t, locale)}</b>
          <span>{t("journey.kpiTimeToSale", undefined, "First touch to first sale")}</span>
        </div>
        <div className="ofj-kpi">
          <b>{s.touchesToConvert ?? s.touches}</b>
          <span>{s.firstSaleAt ? t("journey.kpiTouchesBeforeSale", undefined, "Touches before the sale") : t("journey.kpiTouches", undefined, "Touches so far")}</span>
        </div>
        <div className="ofj-kpi">
          <b>{s.partners}</b>
          <span>{t("journey.kpiPartners", undefined, "Partners involved")}</span>
        </div>
        <div className="ofj-kpi">
          <b>{journey.events.find((e) => e.type === "sale") ? formatMoney(s.revenueMinor - s.refundedMinor, journey.events.find((e) => e.type === "sale")?.currency ?? undefined) : "—"}</b>
          <span>{t("journey.kpiNetRevenue", undefined, "Revenue after refunds")}</span>
        </div>
      </div>

      <p style={{ margin: 0, fontSize: 13.5 }} data-testid="customer-journey-credit">
        {credited ? (
          <>
            {richT(
              t,
              sentence[0],
              {
                partner: (
                  <bdi>
                    {onOpenPartner && s.creditedAffiliateId ? (
                      <button type="button" className="of-btn of-btn-sm of-btn-ghost" style={{ padding: "0 4px" }} onClick={() => onOpenPartner(s.creditedAffiliateId!)}>
                        {credited}
                      </button>
                    ) : (
                      <strong>{credited}</strong>
                    )}
                  </bdi>
                ),
              },
              {},
              sentence[1],
            )}
            {s.partners > 1 ? ` ${t("journey.otherPartnersNote", undefined, "Other partners in the path are shown for context; they don't earn on this customer.")}` : ""}
          </>
        ) : (
          t("journey.notCredited", undefined, "No partner is credited for this customer.")
        )}
      </p>

      <ol className="ofj-tl" aria-label={t("journey.timelineLabel", undefined, "Journey, oldest first")}>
        {journey.omittedClicks > 0 ? (
          <li className="ofj-gap" style={{ paddingInlineStart: 38 }} data-testid="customer-journey-omitted">
            {pluralT(t, locale, "journey.omitted", journey.omittedClicks, {}, "{{n}} earlier clicks are not shown.")}
          </li>
        ) : null}
        {journey.events.map((e, i) => {
          const prev = journey.events[i - 1];
          const gap = prev ? e.at - prev.at : 0;
          return (
            <React.Fragment key={`${e.type}:${e.id}`}>
              {prev && gap >= 60_000 ? (
                <li className="ofj-gap" aria-hidden="true">
                  {t("journey.later", { d: formatJourneyDuration(gap, t, locale) }, "{{d}} later")}
                </li>
              ) : null}
              <li className="ofj-step" data-type={e.type} data-credited={e.credited && e.type !== "sale" ? "true" : "false"} data-testid={`journey-step-${e.type}`}>
                <span className="ofj-dot" aria-hidden="true">
                  {ICON[e.type]}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div className="ofj-head">
                    <strong style={{ fontSize: 13.5 }}>{eventTitle(e, t, formatMoney)}</strong>
                    {e.credited && e.type !== "sale" ? <span className="of-badge of-badge-brand">{t("journey.creditedBadge", undefined, "Credited")}</span> : null}
                    <time className="ofj-time" dateTime={new Date(e.at).toISOString()}>
                      {fmtTime(e.at, locale)}
                    </time>
                  </div>
                  <Chips e={e} t={t} />
                </div>
              </li>
            </React.Fragment>
          );
        })}
      </ol>
      <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
        {t(
          "journey.privacyNote",
          undefined,
          "Clicks show a partner, campaign tags, country and device type, never an IP address. Clicks from other browsers or devices join the journey when the customer signs in there.",
        )}
      </p>
    </section>
  );
}

/** The Customers page: search customers, then read one customer's journey. */
export function CustomersPanel({
  t,
  apiFetch,
  programId,
  formatMoney,
  locale,
  partnerName,
  selectedCustomerId,
  onSelectCustomer,
  onOpenPartner,
  canEditRetention,
  onProgramChanged,
  notify,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId?: string | null;
  formatMoney: Money;
  locale?: string;
  /** Display name for a partner id (the console already has the partner list). */
  partnerName?: (affiliateId: string) => string | null | undefined;
  selectedCustomerId?: string | null;
  onSelectCustomer: (customerId: string | null) => void;
  onOpenPartner?: (affiliateId: string) => void;
  /** Show the program's click retention setting (editable when true). */
  canEditRetention?: boolean;
  /** A setting other pages read from the program changed. */
  onProgramChanged?: () => void;
  notify?: (msg: string, kind?: "info" | "error") => void;
}) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [rows, setRows] = useState<CustomerRow[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = useMemo(() => {
    const p = new URLSearchParams({ limit: "50" });
    if (programId) p.set("programId", programId);
    if (q.trim()) p.set("q", q.trim());
    if (status) p.set("status", status);
    return p;
  }, [programId, q, status]);
  const load = async (after?: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const p = new URLSearchParams(query);
      if (after) p.set("cursor", after);
      const r = await apiFetch<{ data: CustomerRow[]; hasMore?: boolean; nextCursor?: string | null }>(`/v1/customers?${p}`);
      setRows((prev) => (after && prev ? [...prev, ...r.data] : r.data));
      setCursor(r.hasMore ? (r.nextCursor ?? null) : null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t("journey.listFailed", undefined, "Couldn't load customers."));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    const h = setTimeout(() => void load(null), q ? 250 : 0);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  // Partner names for the list (the journey itself carries them).
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (partnerName) return;
    let live = true;
    const p = new URLSearchParams({ limit: "500" });
    if (programId) p.set("programId", programId);
    apiFetch<{ data: Array<{ id: string; display_name?: string | null }> }>(`/v1/affiliates?${p}`)
      .then((r) => live && setNames(Object.fromEntries(r.data.filter((a) => a.display_name).map((a) => [a.id, a.display_name as string]))))
      .catch(() => {});
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  const nameOf = (id: string) => partnerName?.(id) ?? names[id] ?? id;
  const statuses = ["lead", "trialing", "active", "past_due", "canceled", "refunded"];
  return (
    <div className="of-stack ofj" style={{ gap: 12 }} data-testid="customers-panel">
      <Styles />
      <div className="ofj-toolbar" role="search">
        <label className="of-sr-only" htmlFor="ofj-q">
          {t("journey.searchLabel", undefined, "Search by customer id")}
        </label>
        <input
          id="ofj-q"
          className="of-input"
          type="search"
          value={q}
          placeholder={t("journey.searchPlaceholder", undefined, "Search by customer id (start of it)")}
          onChange={(e) => setQ(valueOf(e))}
          data-testid="customers-search"
        />
        <label className="of-sr-only" htmlFor="ofj-status">
          {t("journey.statusFilter", undefined, "Status")}
        </label>
        <select id="ofj-status" className="of-select" value={status} onChange={(e) => setStatus(valueOf(e))} data-testid="customers-status">
          <option value="">{t("journey.allStatuses", undefined, "All statuses")}</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {humanizeStatusLabel(s)}
            </option>
          ))}
        </select>
      </div>
      <div className={`ofj-split${selectedCustomerId ? " has-detail" : ""}`}>
        <div className="of-stack" style={{ gap: 8, minWidth: 0 }}>
          {error ? (
            <p role="alert" style={{ margin: 0 }}>
              {error}
            </p>
          ) : null}
          {rows && rows.length === 0 && !loading ? (
            <div className="of-card of-stack" style={{ gap: 6 }} data-testid="customers-empty">
              <strong>{q || status ? t("journey.noMatches", undefined, "No customers match.") : t("journey.emptyTitle", undefined, "No customers yet")}</strong>
              {!q && !status ? (
                <span className="of-muted" style={{ fontSize: 13 }}>
                  {t(
                    "journey.emptyBody",
                    undefined,
                    "Customers appear when your site identifies a sign-up (of('identify', userId)) or your server records one (POST /v1/customers), and when a payment provider reports a sale.",
                  )}
                </span>
              ) : null}
            </div>
          ) : null}
          {rows && rows.length > 0 ? (
            <ul className="ofj-list" aria-label={t("journey.listLabel", undefined, "Customers")}>
              {rows.map((r) => {
                const partner = r.affiliate_id ? nameOf(r.affiliate_id) : null;
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      className="ofj-rowbtn"
                      aria-current={selectedCustomerId === r.id}
                      onClick={() => onSelectCustomer(r.id)}
                      data-testid={`customer-row-${r.id}`}
                    >
                      <strong style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.gdpr_redacted_at ? t("journey.redactedCustomer", undefined, "Erased customer") : r.external_id}
                      </strong>
                      <span className="of-badge">{humanizeStatusLabel(r.subscription_status)}</span>
                      <span className="ofj-rowmeta">
                        <span>{partner ? t("journey.rowPartner", { partner }, "via {{partner}}") : t("journey.rowNoPartner", undefined, "no partner")}</span>
                        <time dateTime={new Date(r.created_at).toISOString()}>{fmtTime(r.created_at, locale)}</time>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {loading ? (
            <p className="of-muted" aria-live="polite" style={{ margin: 0 }}>
              {t("journey.loadingList", undefined, "Loading customers…")}
            </p>
          ) : null}
          {cursor && !loading ? (
            <button type="button" className="of-btn of-btn-sm" onClick={() => void load(cursor)} data-testid="customers-more">
              {t("journey.loadMore", undefined, "Load more")}
            </button>
          ) : null}
        </div>
        {selectedCustomerId ? (
          <CustomerJourneyView
            t={t}
            apiFetch={apiFetch}
            customerId={selectedCustomerId}
            formatMoney={formatMoney}
            locale={locale}
            onOpenPartner={onOpenPartner}
            onClose={() => onSelectCustomer(null)}
          />
        ) : null}
      </div>
      {programId ? <ClickRetentionCard t={t} apiFetch={apiFetch} programId={programId} canWrite={Boolean(canEditRetention)} notify={notify} locale={locale} onProgramChanged={onProgramChanged} /> : null}
    </div>
  );
}

interface PathsReport {
  customers: number;
  multiTouchCustomers: number;
  multiPartnerCustomers: number;
  touchesToConvert: Array<{ bucket: string; customers: number }>;
  timeToConvert: Array<{ bucket: string; customers: number }>;
  medianTimeToConvertMs: number | null;
  topPaths: Array<{ path: string[]; customers: number; revenueMinor: number }>;
  partners: Array<{
    affiliateId: string;
    credited: number;
    creditedRevenueMinor: number;
    solo: number;
    introducer: number;
    influencer: number;
    closer: number;
    assists: number;
    models?: Record<"first" | "last" | "linear" | "position", { sales: number; revenueMinor: number }>;
  }>;
  partnerNames: Record<string, string>;
  sampled: boolean;
}

/** Reports → Conversion paths. */
export function ConversionPathsReport({
  t,
  apiFetch,
  programId,
  fromMs,
  toMs,
  formatMoney,
  currency,
  locale,
  upgradeHref,
  onOpenPartner,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId?: string | null;
  fromMs?: number | null;
  toMs?: number | null;
  formatMoney: Money;
  currency?: string;
  locale?: string;
  /** Where the plan's history notice links (Cloud billing). */
  upgradeHref?: string;
  onOpenPartner?: (affiliateId: string) => void;
}) {
  const [data, setData] = useState<PathsReport | null>(null);
  const [limit, setLimit] = useState<HistoryLimit | null>(null);
  const [minPaths, setMinPaths] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const p = new URLSearchParams();
    if (programId) p.set("programId", programId);
    if (fromMs != null) p.set("fromMs", String(fromMs));
    if (toMs != null) p.set("toMs", String(toMs));
    setData(null);
    setError(null);
    apiFetch<{ data: PathsReport; historyLimit?: HistoryLimit | null }>(`/v1/analytics/conversion-paths?${p}`)
      .then((r) => live && (setData(r.data), setLimit(r.historyLimit ?? null)))
      .catch((err) => live && setError(err instanceof Error && err.message ? err.message : t("journey.reportFailed", undefined, "Couldn't load conversion paths.")));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId, fromMs, toMs]);

  const name = (id: string) => data?.partnerNames[id] ?? id;
  const roleNames = [
    t("journey.colSolo", undefined, "Solo"),
    t("journey.colIntroducer", undefined, "Introduced"),
    t("journey.colInfluencer", undefined, "Influenced"),
    t("journey.colCloser", undefined, "Closed"),
  ];
  const fmtShare = (v: number) => {
    try {
      return new Intl.NumberFormat(intlLocale(locale), { maximumFractionDigits: 1 }).format(v);
    } catch {
      return String(Math.round(v * 10) / 10);
    }
  };
  // Impact-style guard: roles of a partner seen in very few paths say little.
  const visiblePartners = (data?.partners ?? []).filter((p) => !minPaths || p.solo + p.introducer + p.influencer + p.closer + p.assists >= 10);
  const pct = (n: number) => (data && data.customers ? `${Math.round((n / data.customers) * 100)}%` : "—");
  const touchLabel = (b: string) =>
    b === "0" ? t("journey.bucketNoTouch", undefined, "No tracked touch") : b === "4+" ? t("journey.bucket4", undefined, "4 or more") : b;
  const timeLabel = (b: string) =>
    ({
      same_day: t("journey.tSameDay", undefined, "Same day"),
      "1_7_days": t("journey.t1to7", undefined, "1–7 days"),
      "8_30_days": t("journey.t8to30", undefined, "8–30 days"),
      "31_90_days": t("journey.t31to90", undefined, "31–90 days"),
      over_90_days: t("journey.t90plus", undefined, "Over 90 days"),
      unknown: t("journey.tUnknown", undefined, "No tracked touch"),
    })[b] ?? b;

  return (
    <section className="of-card of-stack ofj" style={{ gap: 14 }} aria-labelledby="ofj-paths-title" data-testid="conversion-paths-report">
      <Styles />
      <div className="of-stack" style={{ gap: 4 }}>
        <h3 id="ofj-paths-title" className="of-card-title" style={{ margin: 0 }}>
          {t("journey.reportTitle", undefined, "Conversion paths")}
        </h3>
        <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
          {t(
            "journey.reportIntro",
            undefined,
            "How customers reached their first sale in this period: how many partner touches it took, how long, which partners work together, and who introduces versus closes. Roles are for insight only; commissions follow your program's attribution rule.",
          )}
        </p>
      </div>
      <HistoryLimitNotice limit={limit} t={t} upgradeHref={upgradeHref} locale={locale} />
      {error ? (
        <p role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      ) : !data ? (
        <p className="of-muted" aria-busy="true" style={{ margin: 0 }}>
          {t("journey.loadingReport", undefined, "Loading…")}
        </p>
      ) : data.customers === 0 ? (
        <p className="of-muted" style={{ margin: 0 }} data-testid="conversion-paths-empty">
          {t("journey.reportEmpty", undefined, "No first sales in this period yet. Paths appear once customers who came through partners buy.")}
        </p>
      ) : (
        <>
          <div className="ofj-kpis">
            <div className="ofj-kpi">
              <b>{data.customers}</b>
              <span>{t("journey.kpiFirstSales", undefined, "Customers with a first sale")}</span>
            </div>
            <div className="ofj-kpi">
              <b>{data.medianTimeToConvertMs == null ? "—" : formatJourneyDuration(data.medianTimeToConvertMs, t, locale)}</b>
              <span>{t("journey.kpiMedianTime", undefined, "Median first touch to sale")}</span>
            </div>
            <div className="ofj-kpi">
              <b>{pct(data.multiTouchCustomers)}</b>
              <span>{t("journey.kpiMultiTouch", undefined, "Needed more than one touch")}</span>
            </div>
            <div className="ofj-kpi">
              <b>{pct(data.multiPartnerCustomers)}</b>
              <span>{t("journey.kpiMultiPartner", undefined, "Touched by several partners")}</span>
            </div>
          </div>
          {data.sampled ? (
            <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
              {t("journey.sampled", undefined, "Based on the 2,000 most recent first sales in this period.")}
            </p>
          ) : null}
          <div className="ofj-two">
            <ColumnChart
              t={t}
              title={t("journey.touchesTitle", undefined, "Touches before the first sale")}
              summary={t(
                "journey.touchesSummary",
                { pct: pct(data.multiTouchCustomers) },
                "Column chart: {{pct}} of customers needed more than one partner touch before their first sale.",
              )}
              valueHeader={t("journey.colCustomers", undefined, "Customers")}
              rows={data.touchesToConvert.map((b) => ({ key: b.bucket, label: touchLabel(b.bucket), value: b.customers, display: String(b.customers) }))}
              testId="conversion-paths-touches"
            />
            <ColumnChart
              t={t}
              title={t("journey.timeTitle", undefined, "Time from first touch to sale")}
              summary={t(
                "journey.timeSummary",
                { d: data.medianTimeToConvertMs == null ? "—" : formatJourneyDuration(data.medianTimeToConvertMs, t, locale) },
                "Column chart: half of customers bought within {{d}} of their first partner touch.",
              )}
              valueHeader={t("journey.colCustomers", undefined, "Customers")}
              rows={data.timeToConvert
                .filter((b) => b.customers > 0 || b.bucket !== "unknown")
                .map((b) => ({ key: b.bucket, label: timeLabel(b.bucket), value: b.customers, display: String(b.customers) }))}
              testId="conversion-paths-time"
            />
          </div>
          <div className="of-stack" style={{ gap: 6 }}>
            <strong style={{ fontSize: 13 }}>{t("journey.topPathsTitle", undefined, "Most common paths")}</strong>
            <ol className="of-stack" style={{ gap: 6, margin: 0, paddingInlineStart: 18 }} data-testid="conversion-paths-top">
              {data.topPaths.map((p) => (
                <li key={p.path.join(">")}>
                  <div className="of-row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <span className="ofj-path">
                      {p.path.map((step, i) => {
                        const [aff, kind] = step.split(":");
                        return (
                          <React.Fragment key={`${step}-${i}`}>
                            {i > 0 ? <span aria-hidden="true">→</span> : null}
                            <span className="ofj-chip">
                              {aff === "…" || aff === "(none)" ? aff : `${name(aff!)} · ${kind === "code" ? t("journey.kindCode", undefined, "code") : t("journey.kindLink", undefined, "link")}`}
                            </span>
                          </React.Fragment>
                        );
                      })}
                    </span>
                    <span className="of-muted" style={{ fontSize: 12.5 }}>
                      {pluralT(t, locale, "journey.pathCustomers", p.customers, { revenue: formatMoney(p.revenueMinor, currency) }, "{{n}} customers · {{revenue}}")}
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          </div>
          <div className="of-stack" style={{ gap: 6 }}>
            <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <strong style={{ fontSize: 13 }}>{t("journey.rolesTitle", undefined, "Partner roles")}</strong>
              <label style={{ fontSize: 12.5, display: "inline-flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" checked={minPaths} onChange={() => setMinPaths((v) => !v)} data-testid="conversion-paths-min" />
                {t("journey.minPaths", undefined, "Only partners in 10 or more paths")}
              </label>
            </div>
            <Legend items={roleNames} />
            <div className="ofj-tablewrap">
              <table className="ofj-table" data-testid="conversion-paths-partners">
                <thead>
                  <tr>
                    <th scope="col">{t("journey.colPartner", undefined, "Partner")}</th>
                    <th scope="col">{t("journey.colRoleMix", undefined, "Role mix")}</th>
                    <th scope="col" className="num">{t("journey.colCredited", undefined, "Credited sales")}</th>
                    <th scope="col" className="num">{t("journey.colRevenue", undefined, "Credited revenue")}</th>
                    <th scope="col" className="num" title={t("journey.soloHint", undefined, "The only partner in the path")}>{t("journey.colSolo", undefined, "Solo")}</th>
                    <th scope="col" className="num" title={t("journey.introducerHint", undefined, "First of several partners")}>{t("journey.colIntroducer", undefined, "Introduced")}</th>
                    <th scope="col" className="num" title={t("journey.influencerHint", undefined, "Between the first and the last partner")}>{t("journey.colInfluencer", undefined, "Influenced")}</th>
                    <th scope="col" className="num" title={t("journey.closerHint", undefined, "Last of several partners")}>{t("journey.colCloser", undefined, "Closed")}</th>
                    <th scope="col" className="num" title={t("journey.assistHint", undefined, "In the path, but another partner was credited")}>{t("journey.colAssists", undefined, "Assists")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visiblePartners.slice(0, 50).map((p) => (
                    <tr key={p.affiliateId}>
                      <td>
                        {onOpenPartner ? (
                          <button type="button" className="of-btn of-btn-sm of-btn-ghost" style={{ padding: "0 4px" }} onClick={() => onOpenPartner(p.affiliateId)}>
                            {name(p.affiliateId)}
                          </button>
                        ) : (
                          name(p.affiliateId)
                        )}
                      </td>
                      <td style={{ minWidth: 90 }}>
                        <SegmentedBar
                          label={name(p.affiliateId)}
                          parts={[
                            { key: "solo", label: roleNames[0]!, value: p.solo },
                            { key: "introducer", label: roleNames[1]!, value: p.introducer },
                            { key: "influencer", label: roleNames[2]!, value: p.influencer },
                            { key: "closer", label: roleNames[3]!, value: p.closer },
                          ]}
                        />
                      </td>
                      <td className="num">{p.credited}</td>
                      <td className="num">{formatMoney(p.creditedRevenueMinor, currency)}</td>
                      <td className="num">{p.solo}</td>
                      <td className="num">{p.introducer}</td>
                      <td className="num">{p.influencer}</td>
                      <td className="num">{p.closer}</td>
                      <td className="num">{p.assists}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {minPaths && visiblePartners.length === 0 ? (
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t("journey.minPathsEmpty", undefined, "No partner is in 10 or more paths in this period yet.")}
              </p>
            ) : null}
          </div>
          {data.partners.some((p) => p.models) ? (
            <div className="of-stack" style={{ gap: 6 }}>
              <strong style={{ fontSize: 13 }}>{t("journey.modelsTitle", undefined, "If credit followed a different rule")}</strong>
              <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
                {t(
                  "journey.modelsIntro",
                  undefined,
                  "What-if only: first sales each partner would be credited with under other attribution rules, next to what they're credited with today. Commissions don't change.",
                )}
              </p>
              <div className="ofj-tablewrap">
                <table className="ofj-table" data-testid="conversion-paths-models">
                  <thead>
                    <tr>
                      <th scope="col">{t("journey.colPartner", undefined, "Partner")}</th>
                      <th scope="col" className="num">{t("journey.modelCurrent", undefined, "Today")}</th>
                      <th scope="col" className="num" title={t("journey.modelFirstHint", undefined, "All credit to the first partner touch")}>{t("journey.modelFirstCol", undefined, "First touch")}</th>
                      <th scope="col" className="num" title={t("journey.modelLastHint", undefined, "All credit to the last partner touch")}>{t("journey.modelLastCol", undefined, "Last touch")}</th>
                      <th scope="col" className="num" title={t("journey.modelLinearHint", undefined, "Equal shares for every partner touch")}>{t("journey.modelLinearCol", undefined, "Equal split")}</th>
                      <th scope="col" className="num" title={t("journey.modelPositionHint", undefined, "40% first, 40% last, 20% shared by the touches in between")}>{t("journey.modelPositionCol", undefined, "First & last weighted")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visiblePartners.slice(0, 50).map((p) => (
                      <tr key={p.affiliateId}>
                        <td>{name(p.affiliateId)}</td>
                        <td className="num">{fmtShare(p.credited)}</td>
                        {(["first", "last", "linear", "position"] as const).map((m) => {
                          const v = p.models?.[m]?.sales ?? 0;
                          const delta = v - p.credited;
                          return (
                            <td key={m} className="num">
                              {fmtShare(v)}
                              {Math.abs(delta) >= 0.05 ? (
                                <span style={{ display: "block", fontSize: 11, color: "var(--muted, #6b6b66)" }}>
                                  {delta > 0 ? "▲ +" : "▼ −"}
                                  {fmtShare(Math.abs(delta))}
                                </span>
                              ) : null}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

const RETENTION_CHOICES = [3, 6, 12, 13, 18, 24, 25] as const;

/**
 * Program setting: how long raw clicks nobody bought through are kept (GDPR storage limitation).
 * PUT /v1/programs/:id/guardrails { clickRetentionMonths }.
 */
const formatMonths = (n: number, t: T, locale?: string) => {
  try {
    return new Intl.NumberFormat(intlLocale(locale), { style: "unit", unit: "month", unitDisplay: "long" }).format(n);
  } catch {
    return t("journey.retentionMonths", { n }, "{{n}} months");
  }
};

export function ClickRetentionCard({
  t,
  apiFetch,
  programId,
  canWrite,
  notify,
  locale,
  onProgramChanged,
}: {
  t: T;
  apiFetch: ApiFetch;
  programId: string;
  canWrite: boolean;
  locale?: string;
  /** A setting other pages read from the program changed. */
  onProgramChanged?: () => void;
  notify?: (msg: string, kind?: "info" | "error") => void;
}) {
  const [value, setValue] = useState<string | null>(null);
  const [consent, setConsent] = useState<"auto" | "site">("site");
  const [siteLinks, setSiteLinks] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    apiFetch<{ data: { click_retention_months?: number | null; consent_policy?: string; site_links_only?: number } }>(`/v1/programs/${encodeURIComponent(programId)}/guardrails`)
      .then((r) => {
        if (!live) return;
        setValue(r.data.click_retention_months == null ? "" : String(r.data.click_retention_months));
        setConsent(r.data.consent_policy === "auto" ? "auto" : "site");
        setSiteLinks(r.data.site_links_only === 1);
      })
      .catch(() => live && setValue(""));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  const save = async (next: string) => {
    if (busy || !canWrite) return;
    setBusy(true);
    const prev = value;
    setValue(next);
    try {
      await apiFetch(`/v1/programs/${encodeURIComponent(programId)}/guardrails`, {
        method: "PUT",
        body: JSON.stringify({ clickRetentionMonths: next === "" ? null : Number(next) }),
      });
      notify?.(t("journey.retentionSaved", undefined, "Click retention saved."));
    } catch (err) {
      setValue(prev);
      notify?.(err instanceof Error && err.message ? err.message : t("journey.retentionFailed", undefined, "Couldn't save click retention."), "error");
    } finally {
      setBusy(false);
    }
  };
  const saveConsent = async (next: "auto" | "site") => {
    if (busy || !canWrite) return;
    setBusy(true);
    const prev = consent;
    setConsent(next);
    try {
      await apiFetch(`/v1/programs/${encodeURIComponent(programId)}/guardrails`, { method: "PUT", body: JSON.stringify({ consentPolicy: next }) });
      notify?.(t("journey.consentSaved", undefined, "Consent setting saved."));
    } catch (err) {
      setConsent(prev);
      notify?.(err instanceof Error && err.message ? err.message : t("journey.consentFailed", undefined, "Couldn't save the consent setting."), "error");
    } finally {
      setBusy(false);
    }
  };
  const saveSiteLinks = async (next: boolean) => {
    if (busy || !canWrite) return;
    const ask = (globalThis as { confirm?: (msg: string) => boolean }).confirm;
    if (next && ask && !ask(t("journey.siteLinksConfirm", undefined, "Turn off short links? Short links your partners have already shared stop working until you turn them on again."))) return;
    setBusy(true);
    setSiteLinks(next);
    try {
      await apiFetch(`/v1/programs/${encodeURIComponent(programId)}/guardrails`, { method: "PUT", body: JSON.stringify({ siteLinksOnly: next }) });
      onProgramChanged?.();
      notify?.(t("journey.siteLinksSaved", undefined, "Link setting saved."));
    } catch (err) {
      setSiteLinks(!next);
      notify?.(err instanceof Error && err.message ? err.message : t("journey.siteLinksFailed", undefined, "Couldn't save the link setting."), "error");
    } finally {
      setBusy(false);
    }
  };
  if (value == null) return null;
  return (
    <section className="of-card of-stack" style={{ gap: 8 }} aria-labelledby="ofj-retention-title" data-testid="click-retention">
      <h3 id="ofj-retention-title" className="of-card-title" style={{ margin: 0, fontSize: 15 }}>
        {t("journey.privacyTitle", undefined, "Privacy & data")}
      </h3>
      <label style={{ display: "grid", gridTemplateColumns: "18px minmax(0, 1fr)", gap: 8, alignItems: "start", fontSize: 13, cursor: canWrite ? "pointer" : undefined }}>
        <input
          type="checkbox"
          checked={consent === "auto"}
          disabled={!canWrite || busy}
          onChange={(e) => void saveConsent((e.target as { checked?: boolean }).checked ? "auto" : "site")}
          data-testid="consent-policy"
          style={{ marginTop: 3 }}
        />
        <span>
          <strong>{t("journey.consentLabel", undefined, "Ask EU and UK visitors first")}</strong>
          <span className="of-muted" style={{ display: "block", fontSize: 12.5 }}>
            {t(
              "journey.consentHelp",
              undefined,
              "Visitors from the EU, EEA, UK and Switzerland get nothing stored in their browser until your consent banner says yes (call of('consent', 'granted'), or use data-consent=\"gcm\" or \"tcf\"). Regulators there treat affiliate tracking cookies as needing consent. Until then, a visit through a partner's short link is only counted and not credited to the partner. A sale with the partner's promo code is credited either way.",
            )}
          </span>
        </span>
      </label>
      <label style={{ display: "grid", gridTemplateColumns: "18px minmax(0, 1fr)", gap: 8, alignItems: "start", fontSize: 13, cursor: canWrite ? "pointer" : undefined }}>
        <input
          type="checkbox"
          checked={siteLinks}
          disabled={!canWrite || busy}
          onChange={(e) => void saveSiteLinks(Boolean((e.target as { checked?: boolean }).checked))}
          data-testid="site-links-only"
          style={{ marginTop: 3 }}
        />
        <span>
          <strong>{t("journey.siteLinksLabel", undefined, "Site links only")}</strong>
          <span className="of-muted" style={{ display: "block", fontSize: 12.5 }}>
            {t(
              "journey.siteLinksHelp",
              undefined,
              "Partners share only links to your own site (?via=their-handle), so your site can ask visitors first and load the tracking script only after a yes. Short links can't be created, and short links already shared show \"not found\".",
            )}
          </span>
        </span>
      </label>
      <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
        {t(
          "journey.retentionIntro",
          undefined,
          "Clicks nobody bought through are deleted after this period, never before the program's attribution window plus 30 days. Clicks behind a sale are kept until 540 days after the customer's last sale or refund, and each sale keeps a short record of its click. Link totals and daily counts are always kept.",
        )}
      </p>
      <label className="of-row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap", fontSize: 13 }}>
        <span>{t("journey.retentionLabel", undefined, "Keep raw clicks for")}</span>
        <select className="of-select" style={{ width: "auto" }} value={value} disabled={!canWrite || busy} onChange={(e) => void save(valueOf(e))} data-testid="click-retention-select">
          <option value="">{t("journey.retentionDefault", { months: formatMonths(13, t, locale) }, "{{months}} (default)")}</option>
          {RETENTION_CHOICES.filter((m) => m !== 13).map((m) => (
            <option key={m} value={String(m)}>
              {formatMonths(m, t, locale)}
            </option>
          ))}
        </select>
      </label>
    </section>
  );
}
