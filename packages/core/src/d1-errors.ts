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
