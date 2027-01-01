/**
 * Tracking that stopped working, per program: cheap enough for the console's Home, which a brand opens more often than
 * its reports. It compares a program with its own past, so a quiet program never raises an alarm.
 */
export type TrackingIssue =
  | { programId: string; kind: "clicks_silent" | "sales_silent"; /** Start of the last UTC day something arrived. */ lastAt: number }
  | { programId: string; kind: "sales_not_recorded"; count: number; lastAt: number; /** Set when one provider sent them all. */ provider: string | null }
  /** Webhooks to an "any payment provider" address that couldn't be read, checked or recorded. */
  | { programId: string; kind: "webhooks_not_processed"; count: number; lastAt: number };

const DAY = 86_400_000;
const LOOK_BACK_DAYS = 60;
/** Fewer than this in the last active month is too little to call a pause a problem. */
const MIN_EVENTS = 5;
const MIN_QUIET_DAYS = 3;
/** With events arriving at random, a pause of five times the usual gap happens by chance less than once in a hundred. */
const USUAL_GAPS = 5;

/** The last day with events when the silence since then is longer than chance explains, else null. Days count from 1970. */
export function silentSince(days: ReadonlyArray<{ day: number; n: number }>, now: number): number | null {
  const active = days.filter((d) => d.n > 0);
  if (active.length === 0) return null;
  const last = Math.max(...active.map((d) => d.day));
  const inLastMonth = active.reduce((sum, d) => sum + (d.day > last - 30 ? d.n : 0), 0);
  if (inLastMonth < MIN_EVENTS) return null;
  const quietDays = now / DAY - (last + 1);
  return quietDays > Math.max(MIN_QUIET_DAYS, (USUAL_GAPS * 30) / inLastMonth) ? last * DAY : null;
}

/** Problems of the running programs of a workspace (or of one), most basic first. */
export async function loadTrackingIssues(
  db: Pick<D1Database, "prepare">,
  scope: { orgId: string; envMode: string; programId?: string | null },
  now = Date.now(),
): Promise<TrackingIssue[]> {
  const only = scope.programId ?? null;
  const since = now - LOOK_BACK_DAYS * DAY;
  const args = [scope.orgId, scope.envMode, only, only] as const;
  const [programs, clicks, sales, lost, unread] = await Promise.all([
    db
      .prepare("SELECT id FROM programs WHERE org_id = ? AND status = 'active' AND (? IS NULL OR id = ?)")
      .bind(scope.orgId, only, only)
      .all<{ id: string }>(),
    db
      .prepare(
        "SELECT program_id, day_utc, SUM(clicks_total) AS n FROM click_daily_rollups WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND day_utc >= ? GROUP BY program_id, day_utc",
      )
      .bind(...args, new Date(since).toISOString().slice(0, 10))
      .all<{ program_id: string; day_utc: string; n: number }>(),
    db
      .prepare(
        `SELECT program_id, created_at / ${DAY} AS day, COUNT(*) AS n FROM conversions
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND created_at >= ? AND event_kind != 'lead' GROUP BY program_id, day`,
      )
      .bind(...args, since)
      .all<{ program_id: string; day: number; n: number }>(),
    db
      .prepare(
        `SELECT program_id, COUNT(*) AS n, MAX(received_at) AS at, CASE WHEN MIN(provider) = MAX(provider) THEN MIN(provider) END AS provider FROM billing_events
         WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?) AND received_at >= ? AND outcome IN ('refused', 'error') GROUP BY program_id`,
      )
      .bind(...args, now - 30 * DAY)
      .all<{ program_id: string; n: number; at: number; provider: string | null }>(),
    db
      .prepare(
        `SELECT s.program_id, COUNT(*) AS n, MAX(d.received_at) AS at FROM webhook_source_deliveries d JOIN webhook_sources s ON s.id = d.source_id
         WHERE d.org_id = ? AND s.env_mode = ? AND s.status = 'active' AND (? IS NULL OR s.program_id = ?) AND d.received_at >= ?
           AND d.outcome IN ('refused', 'not_valid', 'invalid_signature') GROUP BY s.program_id`,
      )
      .bind(...args, now - 30 * DAY)
      .all<{ program_id: string; n: number; at: number }>(),
  ]);
  return programs.results.flatMap(({ id: programId }): TrackingIssue[] => {
    const clicksStopped = silentSince(
      clicks.results.filter((r) => r.program_id === programId).map((r) => ({ day: Date.parse(r.day_utc) / DAY, n: Number(r.n) })),
      now,
    );
    const salesStopped = silentSince(
      sales.results.filter((r) => r.program_id === programId).map((r) => ({ day: Math.floor(Number(r.day)), n: Number(r.n) })),
      now,
    );
    const refused = lost.results.find((r) => r.program_id === programId);
    const unprocessed = unread.results.find((r) => r.program_id === programId);
    return [
      ...(clicksStopped != null ? [{ programId, kind: "clicks_silent" as const, lastAt: clicksStopped }] : []),
      ...(salesStopped != null ? [{ programId, kind: "sales_silent" as const, lastAt: salesStopped }] : []),
      ...(refused && refused.n > 0 ? [{ programId, kind: "sales_not_recorded" as const, count: Number(refused.n), lastAt: Number(refused.at), provider: refused.provider }] : []),
      ...(unprocessed ? [{ programId, kind: "webhooks_not_processed" as const, count: Number(unprocessed.n), lastAt: Number(unprocessed.at) }] : []),
    ];
  });
}
