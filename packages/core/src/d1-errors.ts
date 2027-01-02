export const isMissingSchemaError = (err: unknown): boolean =>
  /no such (table|column)/i.test(err instanceof Error ? err.message : String(err));

/**
 * For a security check that reads a table or column an older database may not have yet: a missing
 * table or column reads as "no row", while every other failure (an overloaded or unreachable database)
 * is thrown. A guard that treats a failed read as "nothing found" is switched off by a busy database.
 *
 * Use as `.first().catch(nullIfMissingSchema)`.
 */
export function nullIfMissingSchema(err: unknown): null {
  if (isMissingSchemaError(err)) return null;
  throw err;
}

/**
 * The database (or a Durable Object) could not take the request right now: too many queued queries, a timeout,
 * a dropped connection. Nothing is wrong with the request itself, so the same one works a moment later.
 */
export const isDatabaseBusyError = (err: unknown): boolean =>
  /\b(D1|Durable Object)\b.{0,80}\b(overloaded|is busy|reset|timed out|timeout|exceeded)\b|too many requests queued|network connection lost|storage caused object to be reset/i.test(
    err instanceof Error ? err.message : String(err),
  );

/** What a busy database answers with: 503 and when to try again, never a 500 that reads like a bug. */
export const DATABASE_BUSY_RETRY_SECONDS = 5;
export const DATABASE_BUSY_ERROR = {
  code: "service_busy",
  message: "We're handling a lot of requests right now. Nothing is wrong with yours: send the same request again in a few seconds.",
  retryable: true,
  retryAfterSeconds: DATABASE_BUSY_RETRY_SECONDS,
} as const;
