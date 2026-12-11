/** Default payer time zone for US information returns when a workspace has not set one. */
export const DEFAULT_TAX_TIME_ZONE = "America/New_York";

/** The UTC instant of local midnight on January 1 of `year` in `timeZone` (DST-safe). */
export function zonedMidnightUtcMs(year: number, timeZone: string): number {
  const guess = Date.UTC(year, 0, 1);
  const offsetAt = (ms: number) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(ms);
    const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
    return asUtc - ms;
  };
  // Two passes handle a zone whose offset differs at the guess and at the result.
  let ts = guess - offsetAt(guess);
  ts = guess - offsetAt(ts);
  return ts;
}

/** [start, end) of a tax year in the payer's time zone, as UTC milliseconds. */
export function taxYearBoundsMs(year: number, timeZone = DEFAULT_TAX_TIME_ZONE): { startMs: number; endMs: number } {
  return { startMs: zonedMidnightUtcMs(year, timeZone), endMs: zonedMidnightUtcMs(year + 1, timeZone) };
}

/** The tax year an instant falls in, in the payer's time zone. */
export function taxYearOf(ms: number, timeZone = DEFAULT_TAX_TIME_ZONE): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric" }).format(ms));
}
