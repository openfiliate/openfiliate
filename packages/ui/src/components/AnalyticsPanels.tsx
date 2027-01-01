import React, { useEffect, useMemo, useState } from "react";
import { BarList, ChartStyles, formatRate, type ChartRow, intlLocale } from "./Charts.js";
import { formatJourneyDuration, pluralT } from "./CustomerJourney.js";

/**
 * Reports → Funnel (clicks → sign-ups → first sales, by partner / channel / country / device) and
 * Tracking health (is data arriving and complete). Shared by the self-hosted and Cloud consoles.
 * Data: GET /v1/analytics/funnel and /v1/analytics/tracking-health.
 */

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
type Money = (minor: number, currency?: string) => string;

export interface HistoryLimit {
  days: number;
  earliestMs: number;
  clamped: boolean;
  upgradeTier: string | null;
}

const fmtInt = (n: number, locale?: string) => {
  try {
    return new Intl.NumberFormat(intlLocale(locale)).format(n);
  } catch {
    return String(n);
  }
};

/** The plan's report history: shown when it cut the requested range (a soft gate, never a blank chart). */
/** "90 days" / "90 Tage" / "٩٠ يومًا": the language's own plural form via Intl. */
function formatPeriod(days: number, locale?: string): string {
  try {
    return new Intl.NumberFormat(intlLocale(locale), { style: "unit", unit: "day", unitDisplay: "long" }).format(days);
  } catch {
    return `${days} days`;
  }
}

export function HistoryLimitNotice({ limit, t, upgradeHref, locale }: { limit: HistoryLimit | null | undefined; t: T; upgradeHref?: string; locale?: string }) {
  if (!limit || !limit.clamped) return null;
  const next = limit.upgradeTier === "pro" ? "Growth" : limit.upgradeTier === "scale" ? "Scale" : limit.upgradeTier === "enterprise" ? "Enterprise" : null;
  return (
    <p className="of-muted" role="note" style={{ margin: 0, fontSize: 12.5, padding: "8px 10px", border: "1px dashed var(--border, #e5e5de)", borderRadius: 8 }} data-testid="analytics-history-limit">
      {t("charts.historyLimited", { period: formatPeriod(limit.days, locale) }, "Showing the last {{period}}: the history your plan includes.")}{" "}
      {next ? (
        upgradeHref ? (
          <a href={upgradeHref}>{t("charts.historyUpgrade", { plan: next }, "{{plan}} includes more history.")}</a>
        ) : (
          t("charts.historyUpgrade", { plan: next }, "{{plan}} includes more history.")
        )
      ) : null}
    </p>
  );
}

interface FunnelData {
  totals: {
    clicks: number;
    botFiltered: number;
    signups: number;
    firstSales: number;
    revenueMinor: number;
    medianClickToSignupMs: number | null;
    p90ClickToSignupMs: number | null;
    medianSignupToSaleMs: number | null;
    p90SignupToSaleMs: number | null;
  };
  groupBy: string | null;
  groups: Array<{ key: string; label: string | null; clicks: number; signups: number; firstSales: number; revenueMinor: number }>;
  maturingSinceMs: number | null;
  usesClickDetail: boolean;
}

const CHANNEL_FALLBACK: Record<string, string> = {
  paid_search: "Paid search",
  paid_social: "Paid social",
  paid_video: "Paid video",
  paid_shopping: "Paid shopping",
  display: "Display ads",
  paid_other: "Other paid",
  organic_search: "Search",
  organic_social: "Social",
  organic_video: "Video",
  organic_shopping: "Shopping",
  ai_assistant: "AI assistants",
  email: "Email",
  sms: "SMS",
  referral: "Websites",
  direct: "No referrer",
};
const DEVICE_FALLBACK: Record<string, string> = { mobile: "Mobile", tablet: "Tablet", desktop: "Desktop", bot: "Bots" };

/** A readable name for a breakdown key (channel, device, country code, partner). */
export function dimensionLabel(groupBy: string | null, key: string, label: string | null, t: T, locale?: string): string {
  if (key === "unknown") return t("charts.unknown", undefined, "Unknown");
  if (groupBy === "channel") return t(`charts.channel_${key}`, undefined, CHANNEL_FALLBACK[key] ?? key);
  if (groupBy === "device") return t(`charts.device_${key}`, undefined, DEVICE_FALLBACK[key] ?? key);
  if (groupBy === "country") {
    try {
      return new Intl.DisplayNames(locale ? [intlLocale(locale)!] : undefined, { type: "region" }).of(key) ?? key;
    } catch {
      return key;
    }
  }
  return label ?? key;
}

export function FunnelReport({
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
  upgradeHref?: string;
  onOpenPartner?: (affiliateId: string) => void;
}) {
  const [groupBy, setGroupBy] = useState("");
  const [data, setData] = useState<FunnelData | null>(null);
  const [limit, setLimit] = useState<HistoryLimit | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  useEffect(() => {
    let live = true;
    const p = new URLSearchParams();
    if (programId) p.set("programId", programId);
    if (fromMs != null) p.set("fromMs", String(fromMs));
    if (toMs != null) p.set("toMs", String(toMs));
    if (groupBy) p.set("groupBy", groupBy);
    setStale(true);
    setError(null);
    apiFetch<{ data: FunnelData; historyLimit: HistoryLimit | null }>(`/v1/analytics/funnel?${p}`)
      .then((r) => live && (setData(r.data), setLimit(r.historyLimit), setStale(false)))
      .catch((err) => live && (setError(err instanceof Error && err.message ? err.message : t("charts.loadFailed", undefined, "Couldn't load this report.")), setStale(false)));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId, fromMs, toMs, groupBy]);

  const stages: ChartRow[] = useMemo(() => {
    if (!data) return [];
    const s = data.totals;
    const signupRate = formatRate(s.signups, s.clicks, t, locale);
    const saleRate = formatRate(s.firstSales, s.signups, t, locale);
    return [
      { key: "clicks", label: t("charts.stageClicks", undefined, "Partner clicks"), value: s.clicks, display: fmtInt(s.clicks, locale) },
      {
        key: "signups",
        label: t("charts.stageSignups", undefined, "Sign-ups"),
        value: s.signups,
        display: fmtInt(s.signups, locale),
        // Nothing to compare with: sign-ups by promo code or by name have no click.
        note: s.clicks > 0 ? t("charts.ofClicks", { rate: signupRate.text }, "{{rate}} of clicks") : undefined,
      },
      {
        key: "sales",
        label: t("charts.stageFirstSales", undefined, "First sales"),
        value: s.firstSales,
        display: fmtInt(s.firstSales, locale),
        note: t("charts.ofSignups", { rate: saleRate.text }, "{{rate}} of sign-ups"),
      },
    ];
  }, [data, t, locale]);

  const dur = (ms: number | null) => (ms == null ? "—" : formatJourneyDuration(ms, t, locale));
  const groups = data?.groups ?? [];
  const maxRevenue = Math.max(1, ...groups.map((g) => g.revenueMinor));
  return (
    <section className="of-card of-stack" style={{ gap: 14, opacity: stale && data ? 0.6 : 1, transition: "opacity .15s" }} aria-labelledby="ofa-funnel-title" aria-busy={stale} data-testid="funnel-report">
      <ChartStyles />
      <div className="of-row" style={{ justifyContent: "space-between", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div className="of-stack" style={{ gap: 4, minWidth: 0, flex: "1 1 320px" }}>
          <h3 id="ofa-funnel-title" className="of-card-title" style={{ margin: 0 }}>
            {t("charts.funnelTitle", undefined, "Funnel")}
          </h3>
          <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
            {t("charts.funnelIntro", undefined, "Partner clicks, the sign-ups credited to partners, and customers' first sales in this period, with how long each step takes.")}
          </p>
        </div>
        <label className="of-stack" style={{ gap: 2, fontSize: 12 }}>
          <span className="of-muted">{t("charts.breakDownBy", undefined, "Break down by")}</span>
          <select className="of-select" value={groupBy} onChange={(e) => setGroupBy(String((e.target as { value?: unknown }).value ?? ""))} data-testid="funnel-group-by" style={{ width: "auto" }}>
            <option value="">{t("charts.groupNone", undefined, "Nothing")}</option>
            <option value="partner">{t("charts.groupPartner", undefined, "Partner")}</option>
            <option value="channel">{t("charts.groupChannel", undefined, "Traffic channel")}</option>
            <option value="country">{t("charts.groupCountry", undefined, "Country")}</option>
            <option value="device">{t("charts.groupDevice", undefined, "Device")}</option>
          </select>
        </label>
      </div>
      <HistoryLimitNotice limit={limit} t={t} upgradeHref={upgradeHref} locale={locale} />
      {error ? (
        <p role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      ) : !data ? (
        <p className="of-muted" aria-busy="true" style={{ margin: 0 }}>
          {t("charts.loading", undefined, "Loading…")}
        </p>
      ) : (
        <>
          <BarList
            t={t}
            title={t("charts.funnelChartTitle", undefined, "Clicks to first sales")}
            summary={t(
              "charts.funnelSummary",
              { clicks: fmtInt(data.totals.clicks, locale), signups: fmtInt(data.totals.signups, locale), sales: fmtInt(data.totals.firstSales, locale) },
              "Partner clicks: {{clicks}}. Sign-ups: {{signups}}. Customers with a first sale: {{sales}}.",
            )}
            valueHeader={t("charts.colCount", undefined, "Count")}
            rows={stages}
            max={Math.max(1, data.totals.clicks, data.totals.signups, data.totals.firstSales)}
            testId="funnel-stages"
          />
          <div className="ofj-kpis" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8 }}>
            {[
              [dur(data.totals.medianClickToSignupMs), t("charts.kpiClickToSignup", undefined, "Median first click to sign-up"), t("charts.p90", { d: dur(data.totals.p90ClickToSignupMs) }, "Slowest 10%: {{d}} or more")],
              [dur(data.totals.medianSignupToSaleMs), t("charts.kpiSignupToSale", undefined, "Median sign-up to first sale"), t("charts.p90", { d: dur(data.totals.p90SignupToSaleMs) }, "Slowest 10%: {{d}} or more")],
              [formatMoney(data.totals.revenueMinor, currency), t("charts.kpiRevenue", undefined, "Net partner revenue"), ""],
              [fmtInt(data.totals.botFiltered, locale), t("charts.kpiBots", undefined, "Bot clicks filtered out"), ""],
            ].map(([value, label, sub]) => (
              <div key={label} style={{ border: "1px solid var(--border, #e5e5de)", borderRadius: 8, padding: "10px 12px", background: "var(--bg, #fff)" }}>
                <b style={{ display: "block", fontSize: 18 }}>{value}</b>
                <span style={{ fontSize: 12, color: "var(--muted, #6b6b66)" }}>{label}</span>
                {sub && !String(sub).includes("—") ? <span style={{ display: "block", fontSize: 11, color: "var(--muted, #6b6b66)" }}>{sub}</span> : null}
              </div>
            ))}
          </div>
          {data.maturingSinceMs ? (
            <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
              {t("charts.maturing", undefined, "Sign-ups from the last attribution window can still buy, so recent rates are still maturing.")}
            </p>
          ) : null}
          {data.groupBy && groups.length ? (
            <div className="of-stack" style={{ gap: 6 }}>
              <div style={{ overflowX: "auto" }}>
                <table className="ofc-table" data-testid="funnel-breakdown">
                  <caption className="of-sr-only">{t("charts.breakdownCaption", undefined, "Funnel breakdown")}</caption>
                  <thead>
                    <tr>
                      <th scope="col">
                        {data.groupBy === "partner"
                          ? t("charts.groupPartner", undefined, "Partner")
                          : data.groupBy === "channel"
                            ? t("charts.groupChannel", undefined, "Traffic channel")
                            : data.groupBy === "country"
                              ? t("charts.groupCountry", undefined, "Country")
                              : t("charts.groupDevice", undefined, "Device")}
                      </th>
                      <th scope="col" className="num">{t("charts.stageClicks", undefined, "Partner clicks")}</th>
                      <th scope="col" className="num">{t("charts.stageSignups", undefined, "Sign-ups")}</th>
                      <th scope="col" className="num">{t("charts.colSignupRate", undefined, "Sign-up rate")}</th>
                      <th scope="col" className="num">{t("charts.stageFirstSales", undefined, "First sales")}</th>
                      <th scope="col" className="num">{t("charts.colSaleRate", undefined, "Sale rate")}</th>
                      <th scope="col">{t("charts.kpiRevenue", undefined, "Net partner revenue")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {groups.map((g) => {
                      const sr = formatRate(g.signups, g.clicks, t, locale);
                      const pr = formatRate(g.firstSales, g.signups, t, locale);
                      const name = dimensionLabel(data.groupBy, g.key, g.label, t, locale);
                      return (
                        <tr key={g.key}>
                          <th scope="row" style={{ fontWeight: 400, maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {data.groupBy === "partner" && onOpenPartner && g.key !== "unknown" ? (
                              <button type="button" className="of-btn of-btn-sm of-btn-ghost" style={{ padding: "0 4px" }} onClick={() => onOpenPartner(g.key)}>
                                {name}
                              </button>
                            ) : (
                              name
                            )}
                          </th>
                          <td className="num">{fmtInt(g.clicks, locale)}</td>
                          <td className="num">{fmtInt(g.signups, locale)}</td>
                          <td className={`num${sr.small ? " ofc-small" : ""}`} title={sr.title}>
                            {sr.text}
                          </td>
                          <td className="num">{fmtInt(g.firstSales, locale)}</td>
                          <td className={`num${pr.small ? " ofc-small" : ""}`} title={pr.title}>
                            {pr.text}
                          </td>
                          <td style={{ minWidth: 160 }}>
                            <span style={{ display: "grid", gridTemplateColumns: "minmax(40px,1fr) auto", gap: 8, alignItems: "center" }}>
                              <span aria-hidden="true" style={{ display: "block", height: 8 }}>
                                <span className="ofc-hbar" style={{ height: 8, width: `${Math.max(1, (g.revenueMinor / maxRevenue) * 100)}%`, background: "var(--brand, #5b6f00)" }} />
                              </span>
                              <span style={{ fontVariantNumeric: "tabular-nums" }}>{formatMoney(g.revenueMinor, currency)}</span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="of-muted" style={{ margin: 0, fontSize: 12 }}>
                {data.usesClickDetail
                  ? t("charts.clickDetailNote", undefined, "Channel, country and device come from click details, which are kept for your click retention period. Small samples show counts instead of rates.")
                  : t("charts.smallSampleNote", undefined, "Rates based on fewer than 30 visitors or 5 conversions show the counts instead; hover for the likely range.")}
              </p>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

interface HealthCheck {
  id: string;
  status: "ok" | "warn" | "info";
  value: number | null;
  previous?: number | null;
  unit: "share" | "count" | "hours";
  detail?: Record<string, number | string | null>;
}

const HEALTH_TEXT: Record<string, { title: string; ok: string; warn: string; info?: string }> = {
  eu_consent: {
    title: "EU and UK visitors are asked for consent",
    ok: "{{value}} of clicks come from the EU, UK or Switzerland, and those visitors are asked for consent before anything is stored.",
    warn: "{{value}} of clicks come from the EU, UK or Switzerland, but click ids are stored without asking. Affiliate tracking cookies need consent there: turn on \"Ask EU and UK visitors first\" under Customers, or add data-consent to the script tag.",
    info: "{{value}} of clicks come from the EU, UK or Switzerland. Turn on \"Ask EU and UK visitors first\" under Customers if you have visitors there.",
  },
  clicks_arriving: {
    title: "Partner clicks are arriving",
    ok: "Last click {{value}} ago.",
    warn: "No partner clicks in the last 7 days. Check that partners' links point at a page with the tracking script.",
  },
  signups_identified: {
    title: "Sign-ups are identified",
    ok: "{{value}} of clicks led to an identified sign-up.",
    warn: "Clicks arrive but no sign-ups were identified. Call of('identify', userId) after sign-up or POST /v1/customers from your server.",
  },
  signups_without_click: {
    title: "Sign-ups matched to a click",
    ok: "{{value}} of credited sign-ups had no click (promo codes, manual or API).",
    warn: "Most credited sign-ups had no click. Pass the click id (OpenFiliate.getClickId()) at sign-up so journeys are complete.",
  },
  clicks_without_referrer: { title: "Clicks without a referrer", ok: "{{value}} of clicks came without a referring site (apps, email, privacy settings).", warn: "" },
  clicks_on_other_sites: {
    title: "Clicks land on this program's website",
    ok: "All clicks landed on this program's own website.",
    info: "{{value}} of clicks landed on a website that isn't set on any of your programs.",
    warn: "{{value}} of clicks landed on other websites, including another of your programs' sites. Check that each site uses its own program's tracking code.",
  },
  bot_filtered: {
    title: "Bot traffic",
    ok: "{{value}} of clicks were filtered out as bots or link previews.",
    warn: "More than 30% of clicks were bots or link previews. Check partners' links for automated traffic.",
  },
  sales_by_method: { title: "How sales were credited", ok: "{{value}} first sales and renewals in 30 days.", warn: "" },
  sales_not_recorded: {
    title: "Sales from your payment provider",
    ok: "No event from your payment provider was turned away.",
    info: "No events from a connected payment provider in the last 30 days.",
    warn: "Some events from your payment provider weren't recorded ({{value}}). Find them in the Recent events list where you connected the provider, fix the reason shown, then process them again.",
  },
  custom_events: { title: "Milestones received", ok: "{{value}} milestone events in 30 days.", warn: "" },
};

const STATUS_ICON = { ok: "✓", warn: "!", info: "i" } as const;

export function TrackingHealthCard({ t, apiFetch, programId, locale }: { t: T; apiFetch: ApiFetch; programId?: string | null; locale?: string }) {
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const p = new URLSearchParams();
    if (programId) p.set("programId", programId);
    apiFetch<{ data: { checks: HealthCheck[] } }>(`/v1/analytics/tracking-health?${p}`)
      .then((r) => live && setChecks(r.data.checks))
      .catch((err) => live && setError(err instanceof Error && err.message ? err.message : t("charts.loadFailed", undefined, "Couldn't load this report.")));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [programId]);
  const fmt = (c: HealthCheck) => {
    if (c.value == null) return "—";
    if (c.unit === "share") {
      try {
        return new Intl.NumberFormat(intlLocale(locale), { style: "percent", maximumFractionDigits: 1 }).format(c.value);
      } catch {
        return `${Math.round(c.value * 100)}%`;
      }
    }
    if (c.unit === "hours") return formatJourneyDuration(c.value * 3_600_000, t, locale);
    return fmtInt(c.value, locale);
  };
  const warn = checks?.filter((c) => c.status === "warn").length ?? 0;
  return (
    <section className="of-card of-stack" style={{ gap: 10 }} aria-labelledby="ofa-health-title" data-testid="tracking-health">
      <ChartStyles />
      <div className="of-stack" style={{ gap: 4 }}>
        <h3 id="ofa-health-title" className="of-card-title" style={{ margin: 0 }}>
          {t("charts.healthTitle", undefined, "Tracking health")}
        </h3>
        <p className="of-muted" style={{ margin: 0, fontSize: 13 }}>
          {checks
            ? warn
              ? pluralT(t, locale, "charts.healthWarn", warn, {}, "{{n}} checks need attention (last 30 days).")
              : !checks.some((c) => c.status === "ok")
              ? t("charts.healthNoData", undefined, "Nothing to check yet. This fills in once clicks, sign-ups and sales arrive.")
              : t("charts.healthOk", undefined, "Tracking data is arriving and complete (last 30 days).")
            : t("charts.healthIntro", undefined, "Whether clicks, sign-ups and sales are arriving and complete.")}
        </p>
      </div>
      {error ? (
        <p role="alert" style={{ margin: 0 }}>
          {error}
        </p>
      ) : !checks ? (
        <p className="of-muted" style={{ margin: 0 }}>
          {t("charts.loading", undefined, "Loading…")}
        </p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8 }}>
          {checks.map((c) => {
            const text = HEALTH_TEXT[c.id] ?? { title: c.id, ok: "{{value}}", warn: "" };
            const msg =
              c.status === "warn" && text.warn
                ? t(`charts.health_${c.id}_warn`, { value: fmt(c) }, text.warn)
                : c.status === "info" && c.value == null
                  ? t("charts.healthWaiting", undefined, "No data yet.")
                : c.status === "info" && text.info
                  ? t(`charts.health_${c.id}_info`, { value: fmt(c) }, text.info)
                  : t(`charts.health_${c.id}_ok`, { value: fmt(c) }, text.ok);
            const statusText = c.status === "warn" ? t("charts.statusWarn", undefined, "Needs attention") : c.status === "ok" ? t("charts.statusOk", undefined, "OK") : t("charts.statusInfo", undefined, "Info");
            return (
              <li key={c.id} style={{ display: "grid", gridTemplateColumns: "22px minmax(0,1fr)", gap: 10, alignItems: "start" }} data-testid={`health-${c.id}`}>
                <span
                  aria-hidden="true"
                  style={{
                    width: 22,
                    height: 22,
                    borderRadius: 999,
                    display: "inline-flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 12,
                    fontWeight: 700,
                    color: "#fff",
                    background: c.status === "warn" ? "#b54708" : c.status === "ok" ? "#1a7f37" : "#5f6b7a",
                  }}
                >
                  {STATUS_ICON[c.status]}
                </span>
                <span style={{ minWidth: 0 }}>
                  <strong style={{ fontSize: 13 }}>{t(`charts.health_${c.id}_title`, undefined, text.title)}</strong>{" "}
                  <span className="of-badge">{statusText}</span>
                  <span style={{ display: "block", fontSize: 12.5, color: "var(--text-secondary, #4a4a45)" }}>{msg}</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
