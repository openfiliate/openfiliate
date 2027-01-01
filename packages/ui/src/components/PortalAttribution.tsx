import React, { useEffect, useState } from "react";
import { StatusBadge } from "./ConsolePrimitives.js";

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;
type ApiFetch = <R = unknown>(path: string, init?: RequestInit) => Promise<R>;
type FormatMoney = (minor: number, currency: string) => string;
type FormatDate = (ms: number | null | undefined) => string;

const errMessage = (err: unknown, fallback: string) => (err instanceof Error && err.message ? err.message : fallback);

/** Money that was taken back or never became due (shown neutral and struck through, never as "+$X"). */
export function isReversedEarningStatus(status: string | null | undefined): boolean {
  const s = String(status ?? "").toLowerCase();
  return s === "voided" || s === "clawed_back" || s === "rejected";
}

/** The plain word for a commission or order status, for badges and CSV exports (never a raw code). */
export function portalEarningStatusText(status: string | null | undefined, t: T): string {
  switch (String(status ?? "").toLowerCase()) {
    case "pending":
      return t("portal.statusPending", undefined, "Pending");
    case "flagged_hold":
      return t("portal.statusHeldForReview", undefined, "Held for review");
    case "approved":
    case "payable":
      return t("portal.statusAvailable", undefined, "Available");
    case "locked_in_batch":
    case "locked":
      return t("portal.statusInPayout", undefined, "In a payout");
    case "paid":
    case "settled":
      return t("portal.statusPaid", undefined, "Paid");
    case "partially_refunded":
      return t("portal.statusPartlyRefunded", undefined, "Partly refunded");
    case "voided":
      return t("portal.statusVoided", undefined, "Voided");
    case "clawed_back":
      return t("portal.statusClawedBack", undefined, "Clawed back");
    case "rejected":
      return t("portal.statusRejected", undefined, "Not credited");
    default:
      return String(status ?? "").replace(/_/g, " ");
  }
}

/** Why a commission was taken back or reduced, from `reversal_code`; older ones have none. */
export interface EarningReversal {
  code?: string | null;
  /** What the brand wrote about it. */
  note?: string | null;
  /** It's less than it was, or nothing. */
  reduced?: boolean;
}

/** One sentence saying why a commission was taken back or reduced. */
export function portalReversalText(code: string | null | undefined, status: string, t: T): string {
  const gone = isReversedEarningStatus(status);
  switch (code) {
    case "refund":
      return gone
        ? status.toLowerCase() === "clawed_back"
          ? t("portal.reasonClawedBack", undefined, "Clawed back because the order was refunded after the commission became available.")
          : t("portal.reasonVoided", undefined, "Voided because the order was refunded or canceled before it became available.")
        : t("portal.reasonPartlyRefunded", undefined, "Part of the order was refunded, so the commission was reduced.");
    case "chargeback":
      return t("portal.reasonChargeback", undefined, "Taken back because the customer disputed the payment.");
    case "rejected":
      return t("portal.reasonRejected", undefined, "Not credited by the brand (for example a self-referral, a duplicate or a test order).");
    case "bonus_lost":
      return t("portal.reasonBonusLost", undefined, "Taken back because refunds brought you below the bonus target.");
    case "reassigned":
      return t("portal.reasonReassigned", undefined, "The brand credited this order to another partner.");
    default:
      return gone
        ? t("portal.reasonNotPaid", undefined, "Not paid: the order was refunded, canceled or not approved.")
        : t("portal.reasonPartlyRefunded", undefined, "Part of the order was refunded, so the commission was reduced.");
  }
}

/** One sentence saying why a commission or order has its status. */
export function portalEarningStatusReason(
  status: string | null | undefined,
  t: T,
  opts: { maturesAt?: number | null; fmtDate?: FormatDate; reversal?: EarningReversal } = {},
): string | null {
  const s = String(status ?? "").toLowerCase();
  if (opts.reversal && (opts.reversal.code || isReversedEarningStatus(s)) && (opts.reversal.reduced || isReversedEarningStatus(s))) {
    return portalReversalText(opts.reversal.code, s, t);
  }
  const date = opts.maturesAt && opts.fmtDate ? opts.fmtDate(opts.maturesAt) : null;
  switch (s) {
    case "pending":
      return date && (opts.maturesAt ?? 0) > Date.now()
        ? t("portal.reasonPendingUntil", { date }, "On hold until {{date}} in case the order is refunded.")
        : t("portal.reasonPending", undefined, "On hold for the refund window; it becomes available after that.");
    case "flagged_hold":
      return t("portal.reasonHeldForReview", undefined, "Held for review: the brand is checking this sale before it counts.");
    case "approved":
    case "payable":
      return t("portal.reasonAvailable", undefined, "Ready to be paid in your next payout.");
    case "locked_in_batch":
    case "locked":
      return t("portal.reasonInPayout", undefined, "Included in a payout that's on its way.");
    case "partially_refunded":
      return t("portal.reasonPartlyRefunded", undefined, "Part of the order was refunded, so the commission was reduced.");
    case "voided":
      return t("portal.reasonVoided", undefined, "Voided because the order was refunded or canceled before it became available.");
    case "clawed_back":
      return t("portal.reasonClawedBack", undefined, "Clawed back because the order was refunded after the commission became available.");
    case "rejected":
      return t("portal.reasonRejected", undefined, "Not credited by the brand (for example a self-referral, a duplicate or a test order).");
    default:
      return null;
  }
}

/** A status badge with its plain reason underneath. */
export function PortalEarningStatus({
  status,
  t,
  maturesAt,
  fmtDate,
  reversal,
}: {
  status: string;
  t: T;
  maturesAt?: number | null;
  fmtDate?: FormatDate;
  reversal?: EarningReversal;
}) {
  const reason = portalEarningStatusReason(status, t, { maturesAt, fmtDate, reversal });
  const note = reversal?.note && (reversal.reduced || isReversedEarningStatus(status)) ? reversal.note : null;
  return (
    <span className="of-stack" style={{ gap: 2, display: "inline-flex", alignItems: "flex-start" }}>
      <StatusBadge status={status} label={portalEarningStatusText(status, t)} />
      {reason && (
        <span className="of-muted" style={{ fontSize: 11.5, maxWidth: 260, whiteSpace: "normal" }}>
          {reason}
        </span>
      )}
      {note && (
        <span style={{ fontSize: 11.5, maxWidth: 260, whiteSpace: "normal" }}>
          {t("portal.brandNote", undefined, "From the brand:")} {note}
        </span>
      )}
    </span>
  );
}

/** "+$12.00" for money earned; struck through and neutral when it was voided or taken back. */
export function PortalEarningAmount({
  amountMinor,
  originalMinor,
  currency,
  status,
  formatMoney,
  t,
}: {
  amountMinor: number;
  /** What it was before it was taken back: a reversed commission itself is 0. */
  originalMinor?: number | null;
  currency: string;
  status: string;
  formatMoney: FormatMoney;
  t: T;
}) {
  const reversed = isReversedEarningStatus(status);
  const text = formatMoney(reversed && originalMinor ? originalMinor : amountMinor, currency);
  if (reversed) {
    return (
      <span style={{ color: "var(--muted)" }}>
        <s>{text}</s>
        <span className="of-sr-only"> {t("portal.amountNotPaid", undefined, "(not paid)")}</span>
      </span>
    );
  }
  return <strong style={{ color: "var(--brand)" }}>+{text}</strong>;
}

export interface PortalAttributionRulesData {
  cookieWindowDays?: number | null;
  attributionModel?: string | null;
  couponVsClickPriority?: string | null;
  holdWindowDays?: number | null;
  oneTimePurchasePolicy?: string | null;
  firstPurchaseWindowDays?: number | null;
  refundClawbackPolicy?: string | null;
  refundClawbackDays?: number | null;
  commissionReview?: string | null;
  selfReferralBlocked?: boolean;
  couponsNewCustomersOnly?: boolean;
}

/** Loads the program's real crediting rules once (null while loading or when unavailable). */
export function usePortalAttributionRules(apiFetch: ApiFetch): PortalAttributionRulesData | null {
  const [rules, setRules] = useState<PortalAttributionRulesData | null>(null);
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ data: PortalAttributionRulesData }>("/portal/api/attribution-rules")
      .then((r) => {
        if (!cancelled) setRules(r.data ?? null);
      })
      .catch(() => {
        if (!cancelled) setRules(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return rules;
}

/** The rules as plain sentences, built only from values the program really has. */
export function describeAttributionRules(rules: PortalAttributionRulesData, t: T): string[] {
  const out: string[] = [];
  if (typeof rules.cookieWindowDays === "number" && rules.cookieWindowDays > 0) {
    out.push(
      t(
        "portal.ruleCookieWindow",
        { days: rules.cookieWindowDays },
        "A sale counts when the buyer clicks your link and buys within {{days}} days, in the same browser.",
      ),
    );
  }
  if (rules.attributionModel === "first_touch") {
    out.push(t("portal.ruleFirstTouch", undefined, "If a buyer clicked several partners' links, the first partner they came from gets the sale."));
  } else if (rules.attributionModel) {
    out.push(t("portal.ruleLastTouch", undefined, "If a buyer clicked several partners' links, the last link they clicked gets the sale."));
  }
  if (rules.couponVsClickPriority === "click_wins") {
    out.push(t("portal.ruleClickWins", undefined, "Links come before promo codes: the partner whose link was clicked gets the sale, even if another partner's code is used."));
  } else if (rules.couponVsClickPriority === "split_50_50") {
    out.push(t("portal.ruleSplit", undefined, "When one partner's link and another partner's promo code are both used, the commission is split 50/50."));
  } else if (rules.couponVsClickPriority) {
    out.push(t("portal.ruleCouponWins", undefined, "Promo codes come before links: if the buyer enters another partner's code at checkout, that partner gets the sale."));
  }
  if (typeof rules.firstPurchaseWindowDays === "number" && rules.firstPurchaseWindowDays > 0) {
    out.push(
      t(
        "portal.ruleFirstPurchaseWindow",
        { days: rules.firstPurchaseWindowDays },
        "A customer you refer must make their first payment within {{days}} days of signing up for it to count.",
      ),
    );
  }
  if (rules.oneTimePurchasePolicy === "exclude") {
    out.push(t("portal.ruleOneTimeExclude", undefined, "One-time purchases, such as credit packs or add-ons, don't earn commission; subscription payments do."));
  } else if (rules.oneTimePurchasePolicy === "first_purchase_only") {
    out.push(
      t("portal.ruleOneTimeFirstOnly", undefined, "One-time purchases, such as credit packs or add-ons, earn commission only as the customer's first purchase."),
    );
  }
  if (rules.commissionReview === "all") {
    out.push(t("portal.ruleReviewAll", undefined, "The brand approves every sale before its commission counts."));
  } else if (rules.commissionReview === "first_sale") {
    out.push(t("portal.ruleReviewFirstSale", undefined, "The brand approves each new customer's first sale before its commission counts."));
  }
  if (rules.couponsNewCustomersOnly) {
    out.push(t("portal.ruleNewCustomersOnly", undefined, "Your promo codes only count for new customers."));
  }
  if (rules.selfReferralBlocked !== false) {
    out.push(t("portal.ruleSelfReferral", undefined, "Your own purchases don't count: orders with your email, payment details or network are blocked as self-referrals."));
  }
  const refundPolicy = rules.refundClawbackPolicy ?? "always";
  const refundDays = typeof rules.refundClawbackDays === "number" && rules.refundClawbackDays > 0 ? rules.refundClawbackDays : null;
  if (typeof rules.holdWindowDays === "number") {
    // With a refund deadline shorter than the hold, a refund late in the hold no longer voids anything.
    const holdVoidsRefunds = !(refundPolicy === "within_days" && refundDays != null && refundDays < rules.holdWindowDays);
    out.push(
      rules.holdWindowDays > 0
        ? holdVoidsRefunds
          ? t(
              "portal.ruleRefundHold",
              { days: rules.holdWindowDays },
              "Commissions wait {{days}} days before they become available. If the order is refunded in that time, the commission is voided.",
            )
          : t("portal.ruleHoldOnly", { days: rules.holdWindowDays }, "Commissions wait {{days}} days before they become available.")
        : t("portal.ruleNoHold", undefined, "Commissions become available right away; if an order is refunded later, the commission is taken back."),
    );
  }
  if (rules.refundClawbackPolicy !== undefined || rules.holdWindowDays !== undefined) {
    if (refundPolicy === "until_paid") {
      out.push(t("portal.ruleRefundUntilPaid", undefined, "Once a commission is paid to you, a later refund doesn't take it back."));
    } else if (refundPolicy === "within_days" && refundDays != null) {
      out.push(
        t(
          "portal.ruleRefundWithinDays",
          { days: refundDays },
          "Only refunds within {{days}} days of the sale take back the commission; a later refund doesn't.",
        ),
      );
    } else if (typeof rules.holdWindowDays === "number" && rules.holdWindowDays > 0) {
      out.push(
        t("portal.ruleRefundAfterPaid", undefined, "If an order is refunded after its commission was paid, the amount is taken from your next payouts."),
      );
    }
    if (refundPolicy !== "always") {
      out.push(t("portal.ruleChargeback", undefined, "Chargebacks (payments the buyer disputes with their bank) always take the commission back."));
    }
  }
  return out;
}

/** Links page: how long a click counts and what wins when a link and a promo code are both used. */
export function PortalAttributionRulesCard({ rules, t }: { rules: PortalAttributionRulesData | null; t: T }) {
  if (!rules) return null;
  const lines = describeAttributionRules(
    {
      ...rules,
      selfReferralBlocked: false,
      holdWindowDays: undefined,
      refundClawbackPolicy: undefined,
      refundClawbackDays: null,
      oneTimePurchasePolicy: null,
      firstPurchaseWindowDays: null,
      commissionReview: null,
      couponsNewCustomersOnly: false,
    },
    t,
  );
  if (lines.length === 0) return null;
  return (
    <section className="of-card of-stack" style={{ gap: 6 }} aria-labelledby="portal-attribution-rules-title">
      <h3 id="portal-attribution-rules-title" className="of-card-title" style={{ margin: 0 }}>
        {t("portal.attributionRulesTitle", undefined, "How your sales are credited")}
      </h3>
      <ul style={{ margin: 0, paddingInlineStart: 18, fontSize: 12.5, lineHeight: 1.6 }}>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

/** "Why wasn't my sale credited?": the program's real rules plus a way to ask the brand. */
export function PortalCreditHelpPanel({
  rules,
  t,
  onMessageBrand,
}: {
  rules: PortalAttributionRulesData | null;
  t: T;
  onMessageBrand?: () => void;
}) {
  const lines = describeAttributionRules(rules ?? { selfReferralBlocked: true }, t);
  return (
    <details className="of-card" data-testid="portal-credit-help">
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        {t("portal.creditHelpTitle", undefined, "Why wasn't my sale credited?")}
      </summary>
      <div className="of-stack" style={{ gap: 8, marginTop: 8 }}>
        <p className="of-muted" style={{ margin: 0, fontSize: 12.5 }}>
          {t("portal.creditHelpIntro", undefined, "A sale is credited to you only when it follows this program's rules:")}
        </p>
        <ul style={{ margin: 0, paddingInlineStart: 18, fontSize: 12.5, lineHeight: 1.6 }}>
          {lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
          <li>
            {t(
              "portal.ruleTracking",
              undefined,
              "Ad blockers, private browsing or switching devices can stop a click from being tracked. Promo codes still work in those cases.",
            )}
          </li>
        </ul>
        {onMessageBrand && (
          <div>
            <button type="button" className="of-btn of-btn-sm" onClick={onMessageBrand}>
              {t("portal.creditHelpMessage", undefined, "Still missing a sale? Message the brand")}
            </button>
          </div>
        )}
      </div>
    </details>
  );
}

type StatsBucket = { clicks: number; leads: number; sales: number; earningsMinor: number };
interface LinkStatsResponse {
  range: { from: number; to: number; days: number };
  currency: string;
  links: Array<StatsBucket & { linkId: string; shortSlug: string; destinationUrl: string }>;
  referralLink: StatsBucket;
  coupons: StatsBucket;
  deals: StatsBucket;
  other: StatsBucket;
  totals: StatsBucket;
  subIds: Array<StatsBucket & { sub1: string }>;
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** Per-link clicks, leads, sales and earnings for the last 7, 30 or 90 days, with a sub-ID breakdown. */
export function PortalLinkStatsCard({
  t,
  apiFetch,
  formatMoney,
  shortUrl,
  referralHandle,
}: {
  t: T;
  apiFetch: ApiFetch;
  formatMoney: FormatMoney;
  /** Turns a short-link slug into the URL the partner shares. */
  shortUrl?: (slug: string) => string;
  referralHandle: string;
}) {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const [data, setData] = useState<LinkStatsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const to = Date.now();
    const from = to - (days - 1) * 86_400_000;
    apiFetch<LinkStatsResponse>(`/portal/api/links/stats?from=${isoDay(from)}&to=${isoDay(to)}`)
      .then((r) => {
        if (!cancelled) setData(r);
      })
      .catch((err) => {
        if (!cancelled) setError(errMessage(err, t("portal.linkStatsFailed", undefined, "Couldn't load your link stats. Try again.")));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const money = (minor: number) => formatMoney(minor, data?.currency ?? "USD");
  const hasActivity = (b: StatsBucket) => b.clicks + b.leads + b.sales + b.earningsMinor > 0;
  // Every short link is listed; the other sources only when they have activity in the range.
  const rows: Array<{ key: string; label: string } & StatsBucket> = data
    ? [
        ...data.links.map((l) => ({ key: l.linkId, label: shortUrl ? shortUrl(l.shortSlug) : l.shortSlug, ...l })),
        ...[
          { key: "via", label: t("portal.statsReferralLink", { handle: referralHandle }, "Referral link (?via={{handle}})"), ...data.referralLink },
          { key: "coupons", label: t("portal.statsPromoCodes", undefined, "Promo codes"), ...data.coupons },
          { key: "deals", label: t("portal.statsDeals", undefined, "Registered deals"), ...data.deals },
          { key: "other", label: t("portal.statsOther", undefined, "Other"), ...data.other },
        ].filter(hasActivity),
      ]
    : [];
  const headers = [
    t("portal.statsColSource", undefined, "Link or source"),
    t("portal.statsColClicks", undefined, "Clicks"),
    t("portal.statsColLeads", undefined, "Leads"),
    t("portal.statsColSales", undefined, "Sales"),
    t("portal.statsColEarnings", undefined, "Earnings"),
  ];
  const ranges: Array<7 | 30 | 90> = [7, 30, 90];
  return (
    <section className="of-card of-stack" style={{ gap: 10 }} aria-labelledby="portal-link-stats-title" data-testid="portal-link-stats">
      <div className="of-row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
        <h3 id="portal-link-stats-title" className="of-card-title" style={{ margin: 0 }}>
          {t("portal.linkStatsTitle", undefined, "Link performance")}
        </h3>
        <div className="of-row" role="group" aria-label={t("portal.statsRangeAria", undefined, "Date range")} style={{ gap: 4 }}>
          {ranges.map((d) => (
            <button
              key={d}
              type="button"
              className={`of-btn of-btn-sm ${days === d ? "of-btn-primary" : ""}`}
              aria-pressed={days === d}
              onClick={() => setDays(d)}
            >
              {t("portal.statsLastDays", { days: d }, "Last {{days}} days")}
            </button>
          ))}
        </div>
      </div>
      {error ? (
        <p role="alert" className="of-muted" style={{ margin: 0 }}>
          {error}
        </p>
      ) : !data ? (
        <p role="status" className="of-muted" style={{ margin: 0 }}>
          {t("portal.linkStatsLoading", undefined, "Loading your link stats…")}
        </p>
      ) : (
        <>
          <div style={{ overflowX: "auto" }} aria-busy={loading}>
            <table className="of-table" style={{ width: "100%", fontSize: 12.5 }}>
              <thead>
                <tr>
                  {headers.map((h, i) => (
                    <th key={h} scope="col" style={{ textAlign: i === 0 ? "start" : "end" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <th scope="row" style={{ textAlign: "start", fontWeight: 500, wordBreak: "break-all" }}>
                      {r.label}
                    </th>
                    <td style={{ textAlign: "end" }}>{r.clicks}</td>
                    <td style={{ textAlign: "end" }}>{r.leads}</td>
                    <td style={{ textAlign: "end" }}>{r.sales}</td>
                    <td style={{ textAlign: "end" }}>{money(r.earningsMinor)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row" style={{ textAlign: "start" }}>
                    {t("portal.statsTotal", undefined, "Total")}
                  </th>
                  <td style={{ textAlign: "end" }}>{data.totals.clicks}</td>
                  <td style={{ textAlign: "end" }}>{data.totals.leads}</td>
                  <td style={{ textAlign: "end" }}>{data.totals.sales}</td>
                  <td style={{ textAlign: "end" }}>{money(data.totals.earningsMinor)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="of-muted" style={{ margin: 0, fontSize: 11.5 }}>
            {t(
              "portal.linkStatsNote",
              undefined,
              "Earnings leave out refunded and clawed-back commissions. Sales are counted on the day the commission was created.",
            )}
          </p>
          {data.subIds.length > 0 && (
            <div className="of-stack" style={{ gap: 6 }}>
              <h4 style={{ margin: 0, fontSize: 13 }}>{t("portal.subIdStatsTitle", undefined, "By sub-ID (sub1)")}</h4>
              <div style={{ overflowX: "auto" }}>
                <table className="of-table" style={{ width: "100%", fontSize: 12.5 }}>
                  <thead>
                    <tr>
                      <th scope="col" style={{ textAlign: "start" }}>
                        {t("portal.statsColSubId", undefined, "Sub-ID")}
                      </th>
                      {headers.slice(1).map((h) => (
                        <th key={h} scope="col" style={{ textAlign: "end" }}>
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.subIds.map((s) => (
                      <tr key={s.sub1}>
                        <th scope="row" className="of-mono" style={{ textAlign: "start", fontWeight: 500 }}>
                          {s.sub1}
                        </th>
                        <td style={{ textAlign: "end" }}>{s.clicks}</td>
                        <td style={{ textAlign: "end" }}>{s.leads}</td>
                        <td style={{ textAlign: "end" }}>{s.sales}</td>
                        <td style={{ textAlign: "end" }}>{money(s.earningsMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Keyboard support for a WAI-ARIA tab list: arrow keys, Home and End move between tabs and select them. */
export function handlePortalTabListKeyDown<Id extends string>(
  event: React.KeyboardEvent<HTMLElement>,
  ids: readonly Id[],
  current: Id,
  select: (id: Id) => void,
): void {
  const idx = ids.indexOf(current);
  if (idx < 0 || ids.length === 0) return;
  // Browser-only code in a package compiled without DOM types: narrow to just what is used.
  type Closest = { closest?: (selector: string) => unknown };
  const rtl = (event.currentTarget as unknown as Closest | null)?.closest?.("[dir='rtl']") != null;
  let next = idx;
  switch (event.key) {
    case "ArrowRight":
      next = rtl ? idx - 1 : idx + 1;
      break;
    case "ArrowLeft":
      next = rtl ? idx + 1 : idx - 1;
      break;
    case "Home":
      next = 0;
      break;
    case "End":
      next = ids.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  const target = ids[(next + ids.length) % ids.length]!;
  select(target);
  const doc = (globalThis as { document?: { getElementById(id: string): { focus(): void } | null } }).document;
  setTimeout(() => doc?.getElementById(portalTabDomId(target))?.focus(), 0);
}

/** DOM id of a portal tab button. */
export const portalTabDomId = (id: string) => `portal-tab-${id}`;
/** DOM id of the panel that shows the selected portal tab. */
export const PORTAL_TABPANEL_ID = "portal-tabpanel";
