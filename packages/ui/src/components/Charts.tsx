import React, { useId, useState } from "react";

/**
 * Small inline-SVG chart primitives for the console (no chart library). Each chart is a <figure>
 * with a title, a one-sentence summary (also the SVG's accessible name), a hover/focus readout per
 * mark, and a "Show as table" toggle that renders the same numbers as a real <table>.
 *
 * Marks follow one spec: bars at most 16px thick with a 4px rounded data end and a square baseline,
 * a 2px surface gap between touching segments, hairline solid gridlines, text in text colors (never
 * the series color). Single-series charts use the brand color; the partner-role palette is a validated
 * categorical set (fixed order: blue, orange, aqua, amber; CVD ΔE ≥ 9 between neighbours on the card
 * surface). Its lighter hues sit under 3:1 contrast, so role charts always ship a legend and a visible
 * table of the same numbers.
 */

export const CHART_SERIES = "var(--brand, #5b6f00)";
export const ROLE_COLORS = ["#2a78d6", "#eb6834", "#1baf7a", "#eda100"] as const;

const STYLE = `
.ofc-fig{margin:0;display:grid;gap:8px;min-width:0}
.ofc-head{display:flex;justify-content:space-between;gap:8px;align-items:baseline;flex-wrap:wrap}
.ofc-title{font-size:13px;font-weight:600;margin:0}
.ofc-sum{font-size:12px;color:var(--muted,#6b6b66);margin:0}
.ofc-toggle{all:unset;cursor:pointer;font-size:12px;color:var(--text-secondary,#4a4a45);text-decoration:underline;text-underline-offset:2px}
.ofc-toggle:focus-visible{outline:2px solid var(--brand,#5b6f00);outline-offset:2px;border-radius:2px}
.ofc-rows{display:grid;gap:6px}
.ofc-row{display:grid;grid-template-columns:minmax(72px,30%) minmax(0,1fr) auto;gap:8px;align-items:center;font-size:12.5px;position:relative;border-radius:6px}
.ofc-row:focus-visible{outline:2px solid var(--brand,#5b6f00);outline-offset:2px}
.ofc-row:hover .ofc-bar,.ofc-row:focus-visible .ofc-bar{filter:brightness(1.15)}
.ofc-lab{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text,#292929)}
.ofc-val{font-variant-numeric:tabular-nums;text-align:end;color:var(--text,#292929);white-space:nowrap}
.ofc-note{display:block;font-size:11px;color:var(--muted,#6b6b66)}
.ofc-track{height:16px;display:flex;align-items:center}
.ofc-hbar{display:block;height:16px;border-start-end-radius:4px;border-end-end-radius:4px;min-width:2px}
.ofc-tip{position:absolute;z-index:5;pointer-events:none;background:var(--bg,#fff);border:1px solid var(--border,#e5e5de);border-radius:8px;padding:6px 8px;font-size:12px;box-shadow:0 6px 18px -8px rgba(0,0,0,.25);white-space:nowrap}
.ofc-tip b{display:block;font-size:13px;font-variant-numeric:tabular-nums}
.ofc-cols{position:relative}
.ofc-cols svg{display:block;width:100%;height:auto;overflow:visible}
.ofc-table{width:100%;border-collapse:collapse;font-size:12.5px}
.ofc-table th,.ofc-table td{padding:5px 8px;border-bottom:1px solid var(--border,#e5e5de);text-align:start}
.ofc-table td.num,.ofc-table th.num{text-align:end;font-variant-numeric:tabular-nums}
.ofc-legend{display:flex;gap:12px;flex-wrap:wrap;font-size:12px;color:var(--text-secondary,#4a4a45);margin:0;padding:0;list-style:none}
.ofc-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-inline-end:6px;vertical-align:-1px}
.ofc-seg{display:flex;gap:2px;height:8px;border-radius:999px;overflow:hidden;min-width:60px}
.ofc-seg span{display:block;height:100%}
.ofc-small{color:var(--muted,#6b6b66)}
@media (prefers-reduced-motion:no-preference){.ofc-bar{transition:filter .12s}}
@media (forced-colors:active){.ofc-bar,.ofc-seg span{forced-color-adjust:none}}
`;

export function ChartStyles() {
  return <style>{STYLE}</style>;
}

type T = (key: string, vars?: Record<string, string | number>, fallback?: string) => string;

/**
 * The locale for Intl number and date formatting. Arabic uses Western digits (1, 2, 3), as Microsoft's
 * Arabic style guide recommends and most Arab markets use; browsers otherwise disagree on the default.
 */
export function intlLocale(locale?: string): string | undefined {
  if (!locale) return locale;
  return /^ar(-|$)/i.test(locale) && !/-u-.*nu-/.test(locale) ? `${locale}-u-nu-latn` : locale;
}

/** 95% Wilson score interval for a rate (successes / trials). */
export function wilsonInterval(successes: number, trials: number): [number, number] | null {
  if (trials <= 0) return null;
  const z = 1.96;
  const p = successes / trials;
  const den = 1 + (z * z) / trials;
  const centre = (p + (z * z) / (2 * trials)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + (z * z) / (4 * trials * trials))) / den;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Rates on too little data aren't shown as a percentage: under 30 trials or 5 successes they read "3 / 12 · small sample". */
export const SMALL_SAMPLE = { minTrials: 30, minSuccesses: 5 };

export function formatRate(successes: number, trials: number, t: T, locale?: string): { text: string; small: boolean; title: string } {
  const pct = (v: number) => {
    try {
      return new Intl.NumberFormat(intlLocale(locale), { style: "percent", maximumFractionDigits: v < 0.1 ? 1 : 0 }).format(v);
    } catch {
      return `${Math.round(v * 100)}%`;
    }
  };
  if (trials <= 0) return { text: "—", small: false, title: "" };
  const ci = wilsonInterval(successes, trials);
  const range = ci ? t("charts.ciRange", { low: pct(ci[0]), high: pct(ci[1]) }, "95% range {{low}}–{{high}}") : "";
  if (trials < SMALL_SAMPLE.minTrials || successes < SMALL_SAMPLE.minSuccesses) {
    return { text: t("charts.smallSample", { n: successes, d: trials }, "{{n}} / {{d}} · small sample"), small: true, title: range };
  }
  return { text: pct(successes / trials), small: false, title: range };
}

export interface ChartRow {
  key: string;
  label: string;
  value: number;
  /** The value as shown (formatted money, count…). */
  display: string;
  /** A second line under the label or value (e.g. "32% of clicks"). */
  note?: string;
}

function Figure({
  title,
  summary,
  table,
  children,
  t,
  testId,
}: {
  title: string;
  summary: string;
  table: { columns: string[]; rows: Array<Array<string>> };
  children: React.ReactNode;
  t: T;
  testId?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  const id = useId();
  return (
    <figure className="ofc-fig" aria-labelledby={`${id}-t`} data-testid={testId}>
      <ChartStyles />
      <div className="ofc-head">
        <p id={`${id}-t`} className="ofc-title">
          {title}
        </p>
        <button type="button" className="ofc-toggle" aria-pressed={asTable} onClick={() => setAsTable((v) => !v)}>
          {asTable ? t("charts.showChart", undefined, "Show as chart") : t("charts.showTable", undefined, "Show as table")}
        </button>
      </div>
      {asTable ? (
        <table className="ofc-table">
          <caption className="of-sr-only">{title}</caption>
          <thead>
            <tr>
              {table.columns.map((c, i) => (
                <th key={c} scope="col" className={i > 0 ? "num" : undefined}>
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r) => (
              <tr key={r.join("|")}>
                {r.map((cell, i) =>
                  i === 0 ? (
                    <th key={i} scope="row" style={{ fontWeight: 400 }}>
                      {cell}
                    </th>
                  ) : (
                    <td key={i} className="num">
                      {cell}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        children
      )}
      <figcaption className="ofc-sum">{summary}</figcaption>
    </figure>
  );
}

/** Horizontal bars, one series, sorted by the caller: funnels, breakdowns, ranked lists. */
export function BarList({
  title,
  summary,
  rows,
  t,
  valueHeader,
  max,
  testId,
}: {
  title: string;
  summary: string;
  rows: ChartRow[];
  t: T;
  valueHeader: string;
  /** Scale maximum (defaults to the largest value). */
  max?: number;
  testId?: string;
}) {
  const top = Math.max(1e-9, max ?? Math.max(0, ...rows.map((r) => r.value)));
  const [tip, setTip] = useState<string | null>(null);
  return (
    <Figure title={title} summary={summary} t={t} testId={testId} table={{ columns: ["", valueHeader], rows: rows.map((r) => [r.label, r.note ? `${r.display} (${r.note})` : r.display]) }}>
      <div className="ofc-rows" role="list" aria-label={summary}>
        {rows.map((r) => {
          const w = Math.max(0, Math.min(1, r.value / top));
          return (
            <div
              key={r.key}
              className="ofc-row"
              role="listitem"
              tabIndex={0}
              aria-label={`${r.label}: ${r.display}${r.note ? `, ${r.note}` : ""}`}
              onPointerEnter={() => setTip(r.key)}
              onPointerLeave={() => setTip(null)}
              onFocus={() => setTip(r.key)}
              onBlur={() => setTip(null)}
            >
              <span className="ofc-lab" title={r.label}>
                {r.label}
              </span>
              <span className="ofc-track" aria-hidden="true">
                {w > 0 ? <span className="ofc-bar ofc-hbar" style={{ width: `${Math.max(0.5, w * 100)}%`, background: CHART_SERIES }} /> : null}
              </span>
              <span className="ofc-val">
                {r.display}
                {r.note ? <span className="ofc-note">{r.note}</span> : null}
              </span>
              {tip === r.key ? (
                <span className="ofc-tip" role="presentation" style={{ insetInlineStart: "30%", top: -34 }}>
                  <b>{r.display}</b>
                  {r.label}
                  {r.note ? ` · ${r.note}` : ""}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </Figure>
  );
}

/** Vertical columns, one series: distributions such as time to convert. */
export function ColumnChart({
  title,
  summary,
  rows,
  t,
  valueHeader,
  testId,
}: {
  title: string;
  summary: string;
  rows: ChartRow[];
  t: T;
  valueHeader: string;
  testId?: string;
}) {
  const W = 600;
  const H = 160;
  const pad = { top: 18, bottom: 30, side: 4 };
  const top = Math.max(1, ...rows.map((r) => r.value));
  const band = (W - pad.side * 2) / Math.max(1, rows.length);
  const bw = Math.min(40, band * 0.62);
  const [tip, setTip] = useState<number | null>(null);
  return (
    <Figure title={title} summary={summary} t={t} testId={testId} table={{ columns: ["", valueHeader], rows: rows.map((r) => [r.label, r.display]) }}>
      <div className="ofc-cols">
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary}>
          <line x1={0} x2={W} y1={H - pad.bottom} y2={H - pad.bottom} stroke="var(--border,#e5e5de)" strokeWidth={1} />
          {rows.map((r, i) => {
            const h = ((H - pad.top - pad.bottom) * r.value) / top;
            const x = pad.side + band * i + (band - bw) / 2;
            const y = H - pad.bottom - h;
            const rr = Math.min(4, h);
            return (
              <g
                key={r.key}
                tabIndex={0}
                role="graphics-symbol"
                aria-label={`${r.label}: ${r.display}`}
                onPointerEnter={() => setTip(i)}
                onPointerLeave={() => setTip(null)}
                onFocus={() => setTip(i)}
                onBlur={() => setTip(null)}
                style={{ outline: "none" }}
              >
                <rect x={pad.side + band * i} y={pad.top - 14} width={band} height={H - pad.top - pad.bottom + 14} fill="transparent" />
                {h > 0 ? (
                  <path
                    className="ofc-bar"
                    d={`M${x},${H - pad.bottom} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + bw - rr} Q${x + bw},${y} ${x + bw},${y + rr} V${H - pad.bottom} Z`}
                    fill={CHART_SERIES}
                    opacity={tip === null || tip === i ? 1 : 0.55}
                  />
                ) : null}
                <text x={x + bw / 2} y={y - 5} textAnchor="middle" fontSize={11} fill="var(--text,#292929)" style={{ fontVariantNumeric: "tabular-nums" }}>
                  {r.value > 0 ? r.display : ""}
                </text>
                <text x={pad.side + band * i + band / 2} y={H - pad.bottom + 16} textAnchor="middle" fontSize={11} fill="var(--muted,#6b6b66)">
                  {r.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </Figure>
  );
}

/** One whole split into parts (thin segmented bar), e.g. a partner's roles. Colors in ROLE_COLORS order. */
export function SegmentedBar({ parts, label }: { parts: Array<{ key: string; label: string; value: number }>; label: string }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (total <= 0) return <span className="ofc-small">—</span>;
  return (
    <span className="ofc-seg" role="img" aria-label={`${label}: ${parts.map((p) => `${p.label} ${p.value}`).join(", ")}`} title={parts.map((p) => `${p.label}: ${p.value}`).join(" · ")}>
      {parts.map((p, i) => (p.value > 0 ? <span key={p.key} style={{ flexGrow: p.value, flexBasis: 0, background: ROLE_COLORS[i % ROLE_COLORS.length] }} /> : null))}
    </span>
  );
}

export function Legend({ items }: { items: string[] }) {
  return (
    <ul className="ofc-legend">
      <ChartStyles />
      {items.map((label, i) => (
        <li key={label}>
          <i style={{ background: ROLE_COLORS[i % ROLE_COLORS.length] }} aria-hidden="true" />
          {label}
        </li>
      ))}
    </ul>
  );
}
