import type { EnvMode, JournalTransactionInput } from "@openfiliate/core";
import type { LedgerPostIntentRow } from "./types.js";

/**
 * Money changes move a commission row in D1 first (a compare-and-set, so only one request does it) and post
 * to the program's ledger second. If the Worker disappears in between, nobody else posts: a retry sees the
 * row already moved. So the claim also writes down what it is about to post, in the same database batch:
 *
 * 1. `db.batch([claim, recordLedgerIntent(db, intent)])`: the intent exists only when the claim applied.
 * 2. `postLedgerIntent(…)`: posts, then removes the intent. On an error it gives the rows back.
 * 3. `resumeLedgerIntents(…)`, every hour: posts what was left behind, under the original keys, so an entry
 *    the ledger already holds is not booked again.
 */
export interface LedgerIntent {
  orgId: string;
  programId: string;
  envMode: EnvMode;
  /** Posted in this order. The last key names the intent. */
  transactions: JournalTransactionInput[];
  /** The time the ledger entries carry. */
  atMs: number;
  createdAtMs: number;
}

export interface LedgerPoster {
  postTransaction(orgId: string, programId: string, input: JournalTransactionInput, nowMs?: number, envMode?: EnvMode): Promise<{ duplicate?: boolean }>;
}

/** Whoever moves `taken_at` (the hourly run, or a request giving its rows back) decides alone for this long. */
const LEASE_MS = 10 * 60_000;
/** A request still at work posts its own intent; the hourly run only takes older ones. */
const RESUME_AFTER_MS = 2 * 60_000;
const STALE_AFTER_MS = 86_400_000;

export function ledgerIntent(input: Omit<LedgerIntent, "createdAtMs">): LedgerIntent {
  return { ...input, createdAtMs: Date.now() };
}

const intentKey = (i: LedgerIntent) => i.transactions[i.transactions.length - 1]!.idempotencyKey;

/** Goes directly after the claiming UPDATE in one `db.batch`: written only if that update changed a row. */
export function recordLedgerIntent(db: Pick<D1Database, "prepare">, intent: LedgerIntent): D1PreparedStatement {
  return db
    .prepare(
      `INSERT OR REPLACE INTO ledger_post_intents (idempotency_key, org_id, program_id, env_mode, posts_json, created_at, taken_at)
       SELECT ?, ?, ?, ?, ?, ?, 0 WHERE changes() > 0`,
    )
    .bind(
      intentKey(intent),
      intent.orgId,
      intent.programId,
      intent.envMode,
      JSON.stringify({ atMs: intent.atMs, transactions: intent.transactions }),
      intent.createdAtMs,
    );
}

const BY_ID = "org_id = ? AND program_id = ? AND env_mode = ? AND idempotency_key = ? AND created_at = ?";
type IntentId = [orgId: string, programId: string, envMode: string, key: string, createdAt: number];
const idOf = (i: LedgerIntent): IntentId => [i.orgId, i.programId, i.envMode, intentKey(i), i.createdAtMs];

async function takeIntent(db: Pick<D1Database, "prepare">, id: IntentId, now: number): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE ledger_post_intents SET taken_at = ? WHERE ${BY_ID} AND taken_at < ?`)
    .bind(now, ...id, now - LEASE_MS)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

const removeIntent = (db: Pick<D1Database, "prepare">, id: IntentId): D1PreparedStatement =>
  db.prepare(`DELETE FROM ledger_post_intents WHERE ${BY_ID}`).bind(...id);

/**
 * Posts a recorded intent. If the ledger fails, `handBack(posted)` returns the statements that undo the claim
 * (`posted`: how many of the transactions went through); they run together with removing the intent, and only
 * if the hourly run has not taken it: rows that were given back are never posted. Then the error is thrown.
 */
export async function postLedgerIntent(
  db: Pick<D1Database, "prepare" | "batch">,
  ledger: LedgerPoster,
  intent: LedgerIntent,
  handBack: (posted: number) => D1PreparedStatement[],
): Promise<Array<{ duplicate?: boolean }>> {
  const results: Array<{ duplicate?: boolean }> = [];
  try {
    for (const tx of intent.transactions) {
      results.push(await ledger.postTransaction(intent.orgId, intent.programId, tx, intent.atMs, intent.envMode));
    }
  } catch (err) {
    try {
      if (await takeIntent(db, idOf(intent), Date.now())) await db.batch([...handBack(results.length), removeIntent(db, idOf(intent))]);
    } catch (undoErr) {
      // The rows stay claimed and the intent stays: the hourly run posts it.
      console.error(JSON.stringify({ message: "ledger_intent_hand_back_failed", error: undoErr instanceof Error ? undoErr.message : String(undoErr) }));
    }
    throw err;
  }
  // Left behind, it would only be posted again as a duplicate.
  await removeIntent(db, idOf(intent)).run().catch(() => {});
  return results;
}

/**
 * Posts a recorded intent whose change stands whatever the ledger answers: on an error the intent stays, and
 * the hourly run posts the rest under the same keys. True when everything is posted now.
 */
export async function postLedgerIntentOrLater(db: Pick<D1Database, "prepare">, ledger: LedgerPoster, intent: LedgerIntent): Promise<boolean> {
  try {
    for (const tx of intent.transactions) await ledger.postTransaction(intent.orgId, intent.programId, tx, intent.atMs, intent.envMode);
  } catch (err) {
    console.error(
      JSON.stringify({ message: "ledger_intent_left_for_hourly_run", key: intentKey(intent), programId: intent.programId, error: err instanceof Error ? err.message : String(err) }),
    );
    return false;
  }
  await removeIntent(db, idOf(intent)).run().catch(() => {});
  return true;
}

/**
 * Posts intents whose request never finished. Safe when two runs overlap: each intent is taken with a
 * compare-and-set first. One that keeps failing goes to the back of the queue and is reported once it is a
 * day old (`stale`).
 */
export async function resumeLedgerIntents(
  db: Pick<D1Database, "prepare">,
  ledgerFor: (orgId: string, programId: string, envMode: EnvMode) => LedgerPoster & { flushOutboxToD1(): Promise<unknown> },
  now: number,
  limit = 100,
): Promise<{ posted: number; failed: number; stale: number; oldestAgeHours: number }> {
  const waiting = (
    await db
      .prepare(
        `SELECT idempotency_key, org_id, program_id, env_mode, posts_json, created_at FROM ledger_post_intents
         WHERE taken_at < ? AND created_at < ? ORDER BY taken_at, created_at LIMIT ?`,
      )
      .bind(now - LEASE_MS, now - RESUME_AFTER_MS, limit)
      .all<Omit<LedgerPostIntentRow, "taken_at">>()
  ).results;
  const out = { posted: 0, failed: 0, stale: 0, oldestAgeHours: 0 };
  for (const row of waiting) {
    const id: IntentId = [row.org_id, row.program_id, row.env_mode, row.idempotency_key, row.created_at];
    const envMode: EnvMode = row.env_mode === "test" ? "test" : "live";
    try {
      if (!(await takeIntent(db, id, now))) continue;
      const { atMs, transactions } = JSON.parse(row.posts_json) as Pick<LedgerIntent, "atMs" | "transactions">;
      const ledger = ledgerFor(row.org_id, row.program_id, envMode);
      for (const tx of transactions) await ledger.postTransaction(row.org_id, row.program_id, tx, atMs, envMode);
      await removeIntent(db, id).run();
      out.posted += 1;
      await ledger.flushOutboxToD1().catch(() => {});
    } catch (err) {
      out.failed += 1;
      const ageMs = now - row.created_at;
      if (ageMs > STALE_AFTER_MS) {
        out.stale += 1;
        out.oldestAgeHours = Math.max(out.oldestAgeHours, Math.floor(ageMs / 3_600_000));
      }
      console.error(
        JSON.stringify({ message: "ledger_intent_post_failed", key: row.idempotency_key, programId: row.program_id, error: err instanceof Error ? err.message : String(err) }),
      );
    }
  }
  return out;
}
