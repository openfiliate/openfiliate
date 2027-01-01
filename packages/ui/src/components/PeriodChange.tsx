/// <reference lib="dom" />
import React from "react";

type Translate = (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;

/** How far a figure moved, as a whole percentage with its sign; null when there is nothing to compare with. */
export function percentChange(now: number, before: number): number | null {
  if (!(before > 0) || !Number.isFinite(now)) return null;
  return Math.round(((now - before) / before) * 100);
}

/**
 * One line under a figure: "+12% from $1,200.00". The earlier figure is always there, because a percentage of a small
 * number says little. `goodWhenUp` colors it; leave it out for figures where more is neither good nor bad.
 */
export function PeriodChange({
  now,
  before,
  show,
  t,
  locale,
  goodWhenUp = false,
  short = false,
}: {
  now: number | undefined;
  before: number | null | undefined;
  /** Writes the earlier figure, such as an amount of money. */
  show: (value: number) => string;
  t: Translate;
  locale: string;
  goodWhenUp?: boolean;
  /** Only the percentage; the earlier figure goes into the tooltip and to screen readers. */
  short?: boolean;
}) {
  if (now === undefined || before === undefined || before === null || (now === 0 && before === 0)) return null;
  const change = percentChange(now, before);
  const percent = new Intl.NumberFormat(locale, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 0 }).format((change ?? 0) / 100);
  const full =
    change === null
      ? t("home.changeNew", undefined, "None in the period before")
      : now === before
        ? t("home.changeSame", undefined, "Same as the period before")
        : t("home.changeFrom", { change: percent, before: show(before) }, "{{change}} from {{before}}");
  const color = !goodWhenUp || change === null || change === 0 ? undefined : change > 0 ? "var(--ok)" : "var(--err)";
  if (short && (change === null || change === 0)) return null;
  return (
    <span className="of-period-change" style={color ? { color } : undefined} title={short ? full : undefined}>
      {short ? (
        <>
          <span aria-hidden="true">{percent}</span>
          <span className="of-sr-only">{full}</span>
        </>
      ) : (
        full
      )}
    </span>
  );
}
