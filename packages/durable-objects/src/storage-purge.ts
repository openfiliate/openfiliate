/** Erasing everything a Durable Object stores, when its workspace is deleted. */

/** Outcome of wiping one Durable Object. `remainingTables` is 0 when the storage is verified empty. */
export interface StoragePurgeResult {
  remainingTables: number;
}

/**
 * Deletes everything a SQLite-backed Durable Object stores (SQL tables and key-value data) and its
 * pending alarm (`deleteAll()` leaves alarms in place), then counts the tables left so the caller can
 * verify the object is empty. Idempotent: wiping an empty object is a no-op.
 */
export async function wipeDurableObjectStorage(storage: DurableObjectStorage): Promise<StoragePurgeResult> {
  await storage.deleteAlarm();
  await storage.deleteAll();
  const left = storage.sql
    .exec<{ n: number }>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite~_%' ESCAPE '~' AND name NOT LIKE '~_cf~_%' ESCAPE '~'",
    )
    .toArray()[0];
  return { remainingTables: Number(left?.n ?? 0) };
}
