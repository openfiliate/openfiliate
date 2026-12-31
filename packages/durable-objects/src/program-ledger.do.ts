import { DurableObject } from "cloudflare:workers";
import {
  ACCOUNTS,
  buildBadDebtWriteOffLines,
  createId,
  redactCustomerMentions,
  verifyBalancedLines,
  type JournalLine,
  type JournalTransactionInput,
} from "@openfiliate/core";
import { type StoragePurgeResult, wipeDurableObjectStorage } from "./storage-purge.js";

export interface AffiliateLedgerBalance {
  affiliateId: string;
  currency: string;
  pendingMinor: number;
  payableMinor: number; // Can be negative (<0) during post-payout clawback carryover!
  lockedMinor: number;
  lifetimePaidMinor: number;
  lastSeq: number;
}

export interface LedgerPostResult {
  seq: number;
  txId: string;
  duplicate: boolean;
}

export interface LedgerExportSnapshot {
  accounts: Array<{ account_code: string; account_type: string; currency: string; balance_minor: number; updated_seq: number }>;
  transactions: Array<{ seq: number; tx_id: string; idempotency_key: string; tx_type: string; currency: string; reference_type: string; reference_id: string; memo: string | null; created_at: number }>;
  postings: Array<{ tx_seq: number; account_code: string; debit_minor: number; credit_minor: number }>;
  lifetimePaid: Array<{ affiliate_id: string; total_paid_minor: number }>;
}

export interface LedgerAuditCheck {
  balanced: boolean;
  totalDebitsMinor: number;
  totalCreditsMinor: number;
  transactionCount: number;
  pendingOutboxCount: number;
  subledgerPendingMinor?: number;
  subledgerPayableMinor?: number;
  subledgerLockedMinor?: number;
}

interface OutboxPayload {
  orgId: string;
  programId: string;
  envMode?: "live" | "test";
  seq: number;
  txId: string;
  txType: string;
  currency: string;
  referenceType: string;
  referenceId: string;
  memo: string | null;
  createdAt: number;
  lines: JournalLine[];
  affectedBalances: AffiliateLedgerBalance[];
}

export interface ProgramLedgerEnv {
  DB?: D1Database;
}

/**
 * Authoritative per-program SQLite Double-Entry Sub-Ledger Durable Object (Doc 04 & Doc 09).
 * - Synchronous SQLite writes (zero `await` across postings -> atomic coalesced transaction).
 * - Guarantees SUM(debits) === SUM(credits) on every write.
 * - Replicates journal entries & balances to D1 read projections via alarm() outbox.
 */
export class ProgramLedgerDO<TEnv extends ProgramLedgerEnv = ProgramLedgerEnv> extends DurableObject<TEnv> {
  private flushingPromise: Promise<number> | null = null;
  /** Set once `purgeOrg()` wiped the storage (workspace deleted). */
  private purged = false;

  constructor(ctx: DurableObjectState, env: TEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS ledger_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ledger_accounts (
          account_code TEXT PRIMARY KEY,
          account_type TEXT NOT NULL,
          currency TEXT NOT NULL,
          balance_minor INTEGER NOT NULL DEFAULT 0,
          updated_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS journal_transactions (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          tx_id TEXT NOT NULL UNIQUE,
          idempotency_key TEXT NOT NULL UNIQUE,
          tx_type TEXT NOT NULL,
          currency TEXT NOT NULL,
          reference_type TEXT NOT NULL,
          reference_id TEXT NOT NULL,
          memo TEXT,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_journal_tx_reference
          ON journal_transactions (reference_id, reference_type, tx_type);
        CREATE TABLE IF NOT EXISTS journal_postings (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tx_seq INTEGER NOT NULL REFERENCES journal_transactions(seq),
          account_code TEXT NOT NULL REFERENCES ledger_accounts(account_code),
          debit_minor INTEGER NOT NULL DEFAULT 0 CHECK (debit_minor >= 0),
          credit_minor INTEGER NOT NULL DEFAULT 0 CHECK (credit_minor >= 0),
          CHECK ((debit_minor > 0 AND credit_minor = 0) OR (credit_minor > 0 AND debit_minor = 0))
        );
        CREATE TABLE IF NOT EXISTS affiliate_lifetime_paid (
          affiliate_id TEXT PRIMARY KEY,
          total_paid_minor INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS d1_outbox (
          tx_seq INTEGER PRIMARY KEY,
          payload_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
    });
  }

  async postTransaction(
    orgId: string,
    programId: string,
    input: JournalTransactionInput,
    nowMs: number = Date.now(),
    envMode: "live" | "test" = "live",
  ): Promise<LedgerPostResult> {
    // 1. Idempotency check
    const existing = this.ctx.storage.sql
      .exec<{ seq: number; tx_id: string }>(
        "SELECT seq, tx_id FROM journal_transactions WHERE idempotency_key = ?",
        input.idempotencyKey,
      )
      .toArray()[0];
    if (existing) {
      return { seq: existing.seq, txId: existing.tx_id, duplicate: true };
    }

    // 1a. The canonical commission accrual (`accrual:<commission id>`, also re-posted as a self-heal
    // at maturation) must not double-book a commission whose accrual already landed under another
    // key. Integrations once booked their order commissions under their own keys, so the heal at
    // maturation added the same amount to pending a second time. Only the canonical key is guarded:
    // deliberate extra accruals on one commission (e.g. a dispute-won restoration) use other keys.
    if (
      input.txType === "accrual" &&
      input.referenceType === "commission" &&
      input.idempotencyKey === `accrual:${input.referenceId}`
    ) {
      const prior = this.ctx.storage.sql
        .exec<{ seq: number; tx_id: string }>(
          "SELECT seq, tx_id FROM journal_transactions WHERE tx_type = 'accrual' AND reference_type = 'commission' AND reference_id = ? ORDER BY seq ASC LIMIT 1",
          input.referenceId,
        )
        .toArray()[0];
      if (prior) {
        return { seq: prior.seq, txId: prior.tx_id, duplicate: true };
      }
    }

    // 1b. One terminal outcome per payout lock. Settling and unlocking are mutually exclusive ends
    // of the same lock, but different code paths (provider webhook, manual mark-paid, batch
    // rollback, workflow) use different idempotency keys, so the key check above cannot see that a
    // lock was already closed. Without this, a webhook racing a manual action could settle one
    // item twice — or settle AND unlock it — against the affiliate's aggregate locked balance,
    // consuming funds that belong to another in-flight payout.
    if (input.txType === "payout_settle" || input.txType === "payout_unlock") {
      const priorLocks = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM journal_transactions WHERE reference_type = ? AND reference_id = ? AND tx_type = 'payout_lock'",
          input.referenceType,
          input.referenceId,
        )
        .one().cnt;
      if (input.requireOpenEntry && priorLocks === 0) {
        throw new Error(`Payout ${input.referenceType} ${input.referenceId} has no recorded lock to close`);
      }
      const priorTerminals = this.ctx.storage.sql
        .exec<{ seq: number; tx_id: string; tx_type: string }>(
          "SELECT seq, tx_id, tx_type FROM journal_transactions WHERE reference_type = ? AND reference_id = ? AND tx_type IN ('payout_settle', 'payout_unlock') ORDER BY seq DESC",
          input.referenceType,
          input.referenceId,
        )
        .toArray();
      // A reference may be locked again after an unlock (retry), so allow as many terminals as locks;
      // references with no recorded lock (legacy postings) get exactly one.
      if (priorTerminals.length >= Math.max(priorLocks, 1)) {
        const last = priorTerminals[0]!;
        if (last.tx_type !== input.txType) {
          throw new Error(
            `Payout ${input.referenceType} ${input.referenceId} was already closed by ${last.tx_type}; refusing conflicting ${input.txType}`,
          );
        }
        return { seq: last.seq, txId: last.tx_id, duplicate: true };
      }
    }

    // 1c. A settled payout comes back at most once. The provider webhook, a person and Cloud's own webhook
    // post the return under different keys, so without this the partner would be credited twice.
    if (input.txType === "payout_return") {
      const settles = this.ctx.storage.sql
        .exec<{ cnt: number }>(
          "SELECT COUNT(*) as cnt FROM journal_transactions WHERE reference_type = ? AND reference_id = ? AND tx_type = 'payout_settle'",
          input.referenceType,
          input.referenceId,
        )
        .one().cnt;
      if (input.requireOpenEntry && settles === 0) {
        throw new Error(`Payout ${input.referenceType} ${input.referenceId} has no recorded settlement to return`);
      }
      const priorReturns = this.ctx.storage.sql
        .exec<{ seq: number; tx_id: string }>(
          "SELECT seq, tx_id FROM journal_transactions WHERE reference_type = ? AND reference_id = ? AND tx_type = 'payout_return' ORDER BY seq DESC",
          input.referenceType,
          input.referenceId,
        )
        .toArray();
      if (priorReturns.length >= Math.max(settles, 1)) {
        return { seq: priorReturns[0]!.seq, txId: priorReturns[0]!.tx_id, duplicate: true };
      }
    }

    // 2. Verify Double-Entry Zero-Sum Invariant BEFORE any write
    verifyBalancedLines(input.lines);

    // 2b. Enforce Sub-Ledger Program-Wide Metadata, Currency, Account-Type & Floor Invariants synchronously BEFORE writing journal rows
    const txCountRow = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM journal_transactions")
      .one();
    if (txCountRow.cnt > 0) {
      const metaProgRow = this.ctx.storage.sql
        .exec<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'program_id'")
        .toArray()[0];
      const metaEnvRow = this.ctx.storage.sql
        .exec<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'env_mode'")
        .toArray()[0];
      if (metaProgRow?.value && metaProgRow.value !== programId) {
        throw new Error(
          `Program ledger metadata mismatch: expected program_id=${metaProgRow.value}, got ${programId}`,
        );
      }
      if (metaEnvRow?.value && metaEnvRow.value !== envMode) {
        throw new Error(
          `Program ledger env_mode mismatch: expected env_mode=${metaEnvRow.value}, got ${envMode}`,
        );
      }
    }

    const normalizedCurrency = input.currency.trim().toUpperCase();
    const metaCurrencyRow = this.ctx.storage.sql
      .exec<{ value: string }>("SELECT value FROM ledger_meta WHERE key = 'currency'")
      .toArray()[0];
    if (metaCurrencyRow?.value && metaCurrencyRow.value.toUpperCase() !== normalizedCurrency) {
      throw new Error(
        `Program ledger currency mismatch: programCurrency=${metaCurrencyRow.value}, txCurrency=${normalizedCurrency}`,
      );
    }
    for (const line of input.lines) {
      const existingAcc = this.ctx.storage.sql
        .exec<{ balance_minor: number; currency: string; account_type: string }>(
          "SELECT balance_minor, currency, account_type FROM ledger_accounts WHERE account_code = ?",
          line.accountCode,
        )
        .toArray()[0];

      if (existingAcc) {
        if (existingAcc.currency.toUpperCase() !== normalizedCurrency) {
          throw new Error(
            `Currency mismatch on ledger account ${line.accountCode}: accountCurrency=${existingAcc.currency}, txCurrency=${normalizedCurrency}`,
          );
        }
        if (existingAcc.account_type !== line.accountType) {
          throw new Error(
            `Account type mismatch on ${line.accountCode}: existing=${existingAcc.account_type}, requested=${line.accountType}`,
          );
        }
      }

      if (line.debitMinor <= 0) continue;
      const mustEnforceFloor =
        (input.txType === "payout_lock" && line.accountCode.startsWith("AFF_PAYABLE:")) ||
        ((input.txType === "payout_settle" || input.txType === "payout_unlock") && line.accountCode.startsWith("AFF_LOCKED:")) ||
        ((input.txType === "maturation" || input.txType === "pending_adjustment") && line.accountCode.startsWith("AFF_PENDING:")) ||
        (input.txType === "payout_return" && line.accountCode === ACCOUNTS.taxWithholdingPayable());
      if (mustEnforceFloor) {
        const avail = existingAcc?.balance_minor ?? 0;
        if (avail < line.debitMinor) {
          throw new Error(
            `Insufficient sub-ledger balance on ${line.accountCode} for ${input.txType}: available=${avail}, requestedDebit=${line.debitMinor}`,
          );
        }
      }
    }

    // 3. Synchronous atomic write block (NO awaits inside!)
    this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('org_id', ?), ('program_id', ?), ('env_mode', ?), ('currency', ?)",
      orgId,
      programId,
      envMode,
      normalizedCurrency,
    );

    const txRow = this.ctx.storage.sql
      .exec<{ seq: number }>(
        `INSERT INTO journal_transactions
         (tx_id, idempotency_key, tx_type, currency, reference_type, reference_id, memo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
        input.txId,
        input.idempotencyKey,
        input.txType,
        normalizedCurrency,
        input.referenceType,
        input.referenceId,
        input.memo ?? null,
        nowMs,
      )
      .one();

    const affectedAffiliateIds = new Set<string>();
    if (input.affiliateId) {
      affectedAffiliateIds.add(input.affiliateId);
    }

    for (const line of input.lines) {
      // Credit-normal for liabilities & clearing; Debit-normal for expenses
      const signedDelta =
        line.accountType === "expense"
          ? line.debitMinor - line.creditMinor
          : line.creditMinor - line.debitMinor;

      this.ctx.storage.sql.exec(
        `INSERT INTO ledger_accounts (account_code, account_type, currency, balance_minor, updated_seq)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(account_code) DO UPDATE SET
           balance_minor = balance_minor + excluded.balance_minor,
           updated_seq = excluded.updated_seq`,
        line.accountCode,
        line.accountType,
        normalizedCurrency,
        signedDelta,
        txRow.seq,
      );

      this.ctx.storage.sql.exec(
        `INSERT INTO journal_postings (tx_seq, account_code, debit_minor, credit_minor)
         VALUES (?, ?, ?, ?)`,
        txRow.seq,
        line.accountCode,
        line.debitMinor,
        line.creditMinor,
      );

      const affId = extractAffiliateIdFromAccount(line.accountCode);
      if (affId) {
        affectedAffiliateIds.add(affId);
        if (input.txType === "payout_settle" && line.accountCode.startsWith("AFF_LOCKED:") && line.debitMinor > 0) {
          this.ctx.storage.sql.exec(
            `INSERT INTO affiliate_lifetime_paid (affiliate_id, total_paid_minor)
             VALUES (?, ?)
             ON CONFLICT(affiliate_id) DO UPDATE SET total_paid_minor = total_paid_minor + excluded.total_paid_minor`,
            affId,
            line.debitMinor,
          );
        }
      }
    }

    if (input.txType === "payout_return") {
      const returnAffId = input.affiliateId ?? Array.from(affectedAffiliateIds)[0] ?? null;
      const grossReturnedMinor = input.lines
        .filter(
          (l) =>
            l.accountCode === ACCOUNTS.payoutClearing() ||
            l.accountCode === ACCOUNTS.taxWithholdingPayable(),
        )
        .reduce((sum, l) => sum + l.debitMinor, 0);
      if (returnAffId && grossReturnedMinor > 0) {
        affectedAffiliateIds.add(returnAffId);
        this.ctx.storage.sql.exec(
          `UPDATE affiliate_lifetime_paid
           SET total_paid_minor = MAX(0, total_paid_minor - ?)
           WHERE affiliate_id = ?`,
          grossReturnedMinor,
          returnAffId,
        );
      }
    }

    const affectedBalances: AffiliateLedgerBalance[] = [];
    for (const affId of affectedAffiliateIds) {
      affectedBalances.push(this.readAffiliateBalanceSync(affId, normalizedCurrency, txRow.seq));
    }

    const outboxPayload: OutboxPayload = {
      orgId,
      programId,
      envMode,
      seq: txRow.seq,
      txId: input.txId,
      txType: input.txType,
      currency: normalizedCurrency,
      referenceType: input.referenceType,
      referenceId: input.referenceId,
      memo: input.memo ?? null,
      createdAt: nowMs,
      lines: input.lines,
      affectedBalances,
    };

    this.ctx.storage.sql.exec(
      "INSERT INTO d1_outbox (tx_seq, payload_json, created_at) VALUES (?, ?, ?)",
      txRow.seq,
      JSON.stringify(outboxPayload),
      nowMs,
    );

    // 4. Schedule reliable D1 replication flush
    await this.ctx.storage.setAlarm(Date.now() + 150);

    return { seq: txRow.seq, txId: input.txId, duplicate: false };
  }

  private readAffiliateBalanceSync(affiliateId: string, currency: string, minSeq = 0): AffiliateLedgerBalance {
    const getBal = (code: string) =>
      this.ctx.storage.sql
        .exec<{ balance_minor: number; updated_seq: number }>(
          "SELECT balance_minor, updated_seq FROM ledger_accounts WHERE account_code = ?",
          code,
        )
        .toArray()[0];

    const pend = getBal(ACCOUNTS.affPending(affiliateId));
    const pay = getBal(ACCOUNTS.affPayable(affiliateId));
    const lock = getBal(ACCOUNTS.affLocked(affiliateId));
    const paid = this.ctx.storage.sql
      .exec<{ total_paid_minor: number }>(
        "SELECT total_paid_minor FROM affiliate_lifetime_paid WHERE affiliate_id = ?",
        affiliateId,
      )
      .toArray()[0];

    return {
      affiliateId,
      currency,
      pendingMinor: pend?.balance_minor ?? 0,
      payableMinor: pay?.balance_minor ?? 0,
      lockedMinor: lock?.balance_minor ?? 0,
      lifetimePaidMinor: paid?.total_paid_minor ?? 0,
      lastSeq: Math.max(pend?.updated_seq ?? 0, pay?.updated_seq ?? 0, lock?.updated_seq ?? 0, minSeq),
    };
  }

  async getAffiliateBalance(affiliateId: string, currency = "USD"): Promise<AffiliateLedgerBalance> {
    return this.readAffiliateBalanceSync(affiliateId, currency);
  }

  /** Which of these idempotency keys the journal already holds (read-only; at most 100 keys). */
  async findTransactionsByIdempotencyKeys(keys: string[]): Promise<Array<{ idempotencyKey: string; txType: string; referenceType: string; referenceId: string }>> {
    const list = Array.from(new Set(keys.filter((k) => typeof k === "string" && k.length > 0))).slice(0, 100);
    if (list.length === 0) return [];
    return this.ctx.storage.sql
      .exec<{ idempotency_key: string; tx_type: string; reference_type: string; reference_id: string }>(
        `SELECT idempotency_key, tx_type, reference_type, reference_id FROM journal_transactions WHERE idempotency_key IN (${list.map(() => "?").join(", ")})`,
        ...list,
      )
      .toArray()
      .map((r) => ({ idempotencyKey: r.idempotency_key, txType: r.tx_type, referenceType: r.reference_type, referenceId: r.reference_id }));
  }

  /** The amount of one booked transaction (its debits); null when the ledger doesn't have it. Reads the postings, so only for rare questions. */
  async getTransactionAmount(idempotencyKey: string): Promise<number | null> {
    const tx = this.ctx.storage.sql
      .exec<{ seq: number }>("SELECT seq FROM journal_transactions WHERE idempotency_key = ?", idempotencyKey)
      .toArray()[0];
    if (!tx) return null;
    const row = this.ctx.storage.sql
      .exec<{ amount_minor: number }>("SELECT COALESCE(SUM(debit_minor), 0) AS amount_minor FROM journal_postings WHERE tx_seq = ?", tx.seq)
      .toArray()[0];
    return Number(row?.amount_minor ?? 0);
  }

  /**
   * Atomically reads `AFF_PAYABLE:<affiliateId>` and writes off any negative carryover balance (`< 0`)
   * inside a single serialized Durable Object turn — preventing concurrent double-writeoffs from crediting cash.
   */
  async writeOffNegativePayable(
    orgId: string,
    programId: string,
    affiliateId: string,
    currency: string,
    idempotencyKey: string,
    memo?: string,
    nowMs: number = Date.now(),
    envMode: "live" | "test" = "live",
  ): Promise<{ writtenOffMinor: number; txId: string | null; newPayableMinor: number; duplicate: boolean }> {
    const existing = this.ctx.storage.sql
      .exec<{ tx_id: string }>(
        "SELECT tx_id FROM journal_transactions WHERE idempotency_key = ?",
        idempotencyKey,
      )
      .toArray()[0];
    if (existing) {
      const bal = this.readAffiliateBalanceSync(affiliateId, currency);
      return { writtenOffMinor: 0, txId: existing.tx_id, newPayableMinor: bal.payableMinor, duplicate: true };
    }

    const currentBal = this.readAffiliateBalanceSync(affiliateId, currency);
    if (currentBal.payableMinor >= 0) {
      return { writtenOffMinor: 0, txId: null, newPayableMinor: currentBal.payableMinor, duplicate: false };
    }

    const writeOffMinor = Math.abs(currentBal.payableMinor);
    const txId = createId("jtx", nowMs);
    await this.postTransaction(
      orgId,
      programId,
      {
        txId,
        idempotencyKey,
        txType: "bad_debt_writeoff",
        currency,
        referenceType: "affiliate_writeoff",
        referenceId: affiliateId,
        memo: memo ?? "Unrecoverable negative balance write-off",
        lines: buildBadDebtWriteOffLines(affiliateId, writeOffMinor),
      },
      nowMs,
      envMode,
    );
    const updatedBal = this.readAffiliateBalanceSync(affiliateId, currency);
    return { writtenOffMinor: writeOffMinor, txId, newPayableMinor: updatedBal.payableMinor, duplicate: false };
  }

  async listEligiblePayables(minPayoutMinor: number, currency = "USD"): Promise<AffiliateLedgerBalance[]> {
    const rows = this.ctx.storage.sql
      .exec<{ account_code: string }>(
        "SELECT account_code FROM ledger_accounts WHERE account_code >= 'AFF_PAYABLE:' AND account_code < 'AFF_PAYABLE;' AND balance_minor >= ?",
        minPayoutMinor,
      )
      .toArray();
    return rows
      .map((r) => extractAffiliateIdFromAccount(r.account_code))
      .filter((id): id is string => Boolean(id))
      .map((id) => this.readAffiliateBalanceSync(id, currency));
  }

  async auditLedgerIntegrity(): Promise<LedgerAuditCheck> {
    const totals = this.ctx.storage.sql
      .exec<{ debits: number | null; credits: number | null }>(
        "SELECT SUM(debit_minor) as debits, SUM(credit_minor) as credits FROM journal_postings",
      )
      .one();
    const txCount = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM journal_transactions")
      .one().cnt;
    const outboxCount = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM d1_outbox")
      .one().cnt;
    const debits = totals.debits ?? 0;
    const credits = totals.credits ?? 0;
    const subPending =
      this.ctx.storage.sql
        .exec<{ s: number | null }>("SELECT SUM(balance_minor) as s FROM ledger_accounts WHERE account_code >= 'AFF_PENDING:' AND account_code < 'AFF_PENDING;'")
        .one().s ?? 0;
    const subPayable =
      this.ctx.storage.sql
        .exec<{ s: number | null }>("SELECT SUM(balance_minor) as s FROM ledger_accounts WHERE account_code >= 'AFF_PAYABLE:' AND account_code < 'AFF_PAYABLE;'")
        .one().s ?? 0;
    const subLocked =
      this.ctx.storage.sql
        .exec<{ s: number | null }>("SELECT SUM(balance_minor) as s FROM ledger_accounts WHERE account_code >= 'AFF_LOCKED:' AND account_code < 'AFF_LOCKED;'")
        .one().s ?? 0;
    const accountDrift = this.ctx.storage.sql
      .exec<{ cnt: number }>(
        `SELECT COUNT(*) as cnt
         FROM ledger_accounts a
         LEFT JOIN (
           SELECT account_code, SUM(debit_minor) as d, SUM(credit_minor) as c
           FROM journal_postings
           GROUP BY account_code
         ) p ON p.account_code = a.account_code
         WHERE a.balance_minor != CASE
           WHEN a.account_type = 'expense' THEN COALESCE(p.d, 0) - COALESCE(p.c, 0)
           ELSE COALESCE(p.c, 0) - COALESCE(p.d, 0)
         END`,
      )
      .one().cnt;
    return {
      balanced: debits === credits && accountDrift === 0,
      totalDebitsMinor: debits,
      totalCreditsMinor: credits,
      transactionCount: txCount,
      pendingOutboxCount: outboxCount,
      subledgerPendingMinor: subPending,
      subledgerPayableMinor: subPayable,
      subledgerLockedMinor: subLocked,
    };
  }

  /**
   * Exports authoritative SQLite Double-Entry Ledger state for lossless OSS -> Cloud migration!
   */
  async exportFullState(): Promise<{
    accounts: Array<{ account_code: string; account_type: string; currency: string; balance_minor: number; updated_seq: number }>;
    transactions: Array<{ seq: number; tx_id: string; idempotency_key: string; tx_type: string; currency: string; reference_type: string; reference_id: string; memo: string | null; created_at: number }>;
    postings: Array<{ tx_seq: number; account_code: string; debit_minor: number; credit_minor: number }>;
    lifetimePaid: Array<{ affiliate_id: string; total_paid_minor: number }>;
  }> {
    return {
      accounts: this.ctx.storage.sql
        .exec<{ account_code: string; account_type: string; currency: string; balance_minor: number; updated_seq: number }>(
          "SELECT account_code, account_type, currency, balance_minor, updated_seq FROM ledger_accounts",
        )
        .toArray(),
      transactions: this.ctx.storage.sql
        .exec<{ seq: number; tx_id: string; idempotency_key: string; tx_type: string; currency: string; reference_type: string; reference_id: string; memo: string | null; created_at: number }>(
          "SELECT seq, tx_id, idempotency_key, tx_type, currency, reference_type, reference_id, memo, created_at FROM journal_transactions ORDER BY seq ASC",
        )
        .toArray(),
      postings: this.ctx.storage.sql
        .exec<{ tx_seq: number; account_code: string; debit_minor: number; credit_minor: number }>(
          "SELECT tx_seq, account_code, debit_minor, credit_minor FROM journal_postings ORDER BY id ASC",
        )
        .toArray(),
      lifetimePaid: this.ctx.storage.sql
        .exec<{ affiliate_id: string; total_paid_minor: number }>(
          "SELECT affiliate_id, total_paid_minor FROM affiliate_lifetime_paid",
        )
        .toArray(),
    };
  }

  /**
   * Re-hydrates ProgramLedgerDO SQLite state from an OSS export snapshot atomically!
   */
  /**
   * How many of this ledger's entries a snapshot does not contain. Restoring a snapshot replaces the whole
   * ledger, so anything above zero would erase later sales and payouts, and make paid balances payable again.
   */
  async countEntriesMissingFromSnapshot(snapshot: { transactions: Array<{ tx_id: string }> }): Promise<number> {
    const known = new Set((snapshot.transactions ?? []).map((t) => t.tx_id));
    let missing = 0;
    for (const row of this.ctx.storage.sql.exec<{ tx_id: string }>("SELECT tx_id FROM journal_transactions")) {
      if (!known.has(row.tx_id)) missing++;
    }
    return missing;
  }

  async hydrateFromExport(
    orgId: string,
    programId: string,
    snapshot: {
      accounts: Array<{ account_code: string; account_type: string; currency: string; balance_minor: number; updated_seq: number }>;
      transactions: Array<{ seq: number; tx_id: string; idempotency_key: string; tx_type: string; currency: string; reference_type: string; reference_id: string; memo: string | null; created_at: number }>;
      postings: Array<{ tx_seq: number; account_code: string; debit_minor: number; credit_minor: number }>;
      lifetimePaid: Array<{ affiliate_id: string; total_paid_minor: number }>;
    },
    envMode: "live" | "test" = "live",
  ): Promise<{ hydratedTransactions: number; balanced: boolean; audit: LedgerAuditCheck }> {
    // 1. Pre-validate every imported transaction's double-entry postings BEFORE mutating SQLite
    const accountTypeByCode = new Map<string, JournalLine["accountType"]>();
    for (const acc of snapshot.accounts) {
      accountTypeByCode.set(acc.account_code, acc.account_type as JournalLine["accountType"]);
    }
    const knownTxSeqs = new Set<number>(snapshot.transactions.map((t) => t.seq));
    const postingsByTxSeq = new Map<number, Array<{ tx_seq: number; account_code: string; debit_minor: number; credit_minor: number }>>();
    for (const p of snapshot.postings) {
      if (!knownTxSeqs.has(p.tx_seq)) {
        throw new Error(`Invalid ledger snapshot: orphaned posting references unknown tx_seq=${p.tx_seq}`);
      }
      const list = postingsByTxSeq.get(p.tx_seq);
      if (list) {
        list.push(p);
      } else {
        postingsByTxSeq.set(p.tx_seq, [p]);
      }
    }
    for (const tx of snapshot.transactions) {
      const txPostings = postingsByTxSeq.get(tx.seq) ?? [];
      const lines: JournalLine[] = txPostings.map((p) => ({
        accountCode: p.account_code,
        accountType: accountTypeByCode.get(p.account_code) ?? "liability",
        debitMinor: p.debit_minor,
        creditMinor: p.credit_minor,
      }));
      verifyBalancedLines(lines);
    }

    // A snapshot comes from a file the caller controls. A partner of another workspace named in it would
    // take over that partner's balance row, so the import stops before anything changes.
    const snapshotAffIds = new Set<string>();
    for (const code of [...snapshot.accounts.map((a) => a.account_code), ...snapshot.postings.map((p) => p.account_code)]) {
      const affId = extractAffiliateIdFromAccount(code);
      if (affId) snapshotAffIds.add(affId);
    }
    for (const lp of snapshot.lifetimePaid) if (lp.affiliate_id) snapshotAffIds.add(lp.affiliate_id);
    if (this.env.DB) {
      const ids = [...snapshotAffIds];
      for (let i = 0; i < ids.length; i += 80) {
        const chunk = ids.slice(i, i + 80);
        const foreign = await this.env.DB.prepare(
          `SELECT id FROM affiliates WHERE id IN (${chunk.map(() => "?").join(", ")}) AND org_id != ? LIMIT 1`,
        )
          .bind(...chunk, orgId)
          .first<{ id: string }>();
        if (foreign) throw new Error(`Invalid ledger snapshot: partner '${foreign.id}' belongs to another workspace`);
      }
    }

    const missing = await this.countEntriesMissingFromSnapshot(snapshot);
    if (missing > 0) {
      throw new Error(`Ledger snapshot is older than this ledger: ${missing} later entries would be lost, so nothing was restored`);
    }

    const resolvedCurrency = (snapshot.accounts[0]?.currency ?? snapshot.transactions[0]?.currency ?? "USD")
      .trim()
      .toUpperCase();

    // 2. Synchronous atomic replay of snapshot
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM d1_outbox");
      this.ctx.storage.sql.exec("DELETE FROM journal_postings");
      this.ctx.storage.sql.exec("DELETE FROM journal_transactions");
      this.ctx.storage.sql.exec("DELETE FROM ledger_accounts");
      this.ctx.storage.sql.exec("DELETE FROM affiliate_lifetime_paid");
      this.ctx.storage.sql.exec(
        "INSERT OR REPLACE INTO ledger_meta (key, value) VALUES ('org_id', ?), ('program_id', ?), ('env_mode', ?), ('currency', ?)",
        orgId,
        programId,
        envMode,
        resolvedCurrency,
      );

      for (const acc of snapshot.accounts) {
        this.ctx.storage.sql.exec(
          "INSERT INTO ledger_accounts (account_code, account_type, currency, balance_minor, updated_seq) VALUES (?, ?, ?, ?, ?)",
          acc.account_code,
          acc.account_type,
          acc.currency,
          acc.balance_minor,
          acc.updated_seq,
        );
      }
      for (const tx of snapshot.transactions) {
        this.ctx.storage.sql.exec(
          `INSERT INTO journal_transactions (seq, tx_id, idempotency_key, tx_type, currency, reference_type, reference_id, memo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          tx.seq,
          tx.tx_id,
          tx.idempotency_key,
          tx.tx_type,
          tx.currency,
          tx.reference_type,
          tx.reference_id,
          tx.memo,
          tx.created_at,
        );
      }
      for (const p of snapshot.postings) {
        this.ctx.storage.sql.exec(
          "INSERT INTO journal_postings (tx_seq, account_code, debit_minor, credit_minor) VALUES (?, ?, ?, ?)",
          p.tx_seq,
          p.account_code,
          p.debit_minor,
          p.credit_minor,
        );
      }
      for (const lp of snapshot.lifetimePaid) {
        this.ctx.storage.sql.exec(
          "INSERT INTO affiliate_lifetime_paid (affiliate_id, total_paid_minor) VALUES (?, ?)",
          lp.affiliate_id,
          lp.total_paid_minor,
        );
      }
    });

    const audit = await this.auditLedgerIntegrity();
    if (!audit.balanced) {
      throw new Error(`Hydrated ledger failed double-entry balance invariant: debits=${audit.totalDebitsMinor} credits=${audit.totalCreditsMinor}`);
    }

    // Re-project affiliate balances and journal entries into D1 when bound so D1 read projections match hydrated DO state
    if (this.env.DB) {
      // Clear stale D1 projections for (orgId, programId, envMode) before inserting hydrated projections
      await this.env.DB.batch([
        this.env.DB.prepare(
          "DELETE FROM ledger_entries_projection WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ?",
        ).bind(orgId, programId, envMode),
        this.env.DB.prepare(
          "DELETE FROM affiliate_balances_projection WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ?",
        ).bind(orgId, programId, envMode),
      ]);

      const affIds = new Set<string>();
      for (const acc of snapshot.accounts) {
        const affId = extractAffiliateIdFromAccount(acc.account_code);
        if (affId) affIds.add(affId);
      }
      for (const lp of snapshot.lifetimePaid) {
        if (lp.affiliate_id) affIds.add(lp.affiliate_id);
      }
      const currency = resolvedCurrency;
      const now = Date.now();
      const maxSnapshotSeq = snapshot.transactions.reduce((mx, t) => Math.max(mx, t.seq), 0);
      const projStmts: D1PreparedStatement[] = [];
      const txMap = new Map(snapshot.transactions.map((t) => [t.seq, t]));
      const lineCounters = new Map<number, number>();
      for (const p of snapshot.postings) {
        const tx = txMap.get(p.tx_seq);
        if (!tx) continue;
        const idx = lineCounters.get(p.tx_seq) ?? 0;
        lineCounters.set(p.tx_seq, idx + 1);
        const projId =
          envMode === "test"
            ? `${programId}:test:${p.tx_seq}:${idx}`
            : `${programId}:${p.tx_seq}:${idx}`;
        projStmts.push(
          this.env.DB.prepare(
            `INSERT OR IGNORE INTO ledger_entries_projection (
               id, org_id, program_id, env_mode, tx_seq, tx_id, tx_type, affiliate_id,
               account_code, currency, debit_minor, credit_minor, reference_type,
               reference_id, memo, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            projId,
            orgId,
            programId,
            envMode,
            p.tx_seq,
            tx.tx_id,
            tx.tx_type,
            extractAffiliateIdFromAccount(p.account_code),
            p.account_code,
            tx.currency,
            p.debit_minor,
            p.credit_minor,
            tx.reference_type,
            tx.reference_id,
            tx.memo,
            tx.created_at,
          ),
        );
      }
      for (const affId of affIds) {
        const bal = this.readAffiliateBalanceSync(affId, currency, maxSnapshotSeq);
        projStmts.push(
          this.env.DB.prepare(
            `INSERT INTO affiliate_balances_projection (
               org_id, program_id, env_mode, affiliate_id, currency, pending_minor,
               payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(affiliate_id, env_mode) DO UPDATE SET
               org_id = excluded.org_id,
               program_id = excluded.program_id,
               currency = excluded.currency,
               pending_minor = excluded.pending_minor,
               payable_minor = excluded.payable_minor,
               locked_minor = excluded.locked_minor,
               lifetime_paid_minor = excluded.lifetime_paid_minor,
               last_ledger_seq = excluded.last_ledger_seq,
               updated_at = excluded.updated_at
             WHERE affiliate_balances_projection.org_id = excluded.org_id`,
          ).bind(
            orgId,
            programId,
            envMode,
            affId,
            bal.currency,
            bal.pendingMinor,
            bal.payableMinor,
            bal.lockedMinor,
            bal.lifetimePaidMinor,
            bal.lastSeq,
            now,
          ),
        );
      }
      for (let i = 0; i < projStmts.length; i += 40) {
        await this.env.DB.batch(projStmts.slice(i, i + 40));
      }
    }

    return { hydratedTransactions: snapshot.transactions.length, balanced: audit.balanced, audit };
  }

  /**
   * Flushes pending ledger entries & affiliate balance projections into D1.
   * Serialized with an in-memory singleflight mutex so concurrent alarm() and RPC flushes
   * never race out-of-order across D1 batches.
   */
  async flushOutboxToD1(): Promise<number> {
    if (this.flushingPromise) {
      return this.flushingPromise;
    }
    this.flushingPromise = this.runFlushOutboxToD1().finally(() => {
      this.flushingPromise = null;
    });
    return this.flushingPromise;
  }

  private async runFlushOutboxToD1(): Promise<number> {
    const db = this.env.DB;
    if (!db) return 0;

    let totalFlushed = 0;
    const CHUNK_TX_COUNT = 10;
    const MAX_PASSES = 10;

    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const outboxRows = this.ctx.storage.sql
        .exec<{ tx_seq: number; payload_json: string }>(
          "SELECT tx_seq, payload_json FROM d1_outbox ORDER BY tx_seq ASC LIMIT 50",
        )
        .toArray();
      if (outboxRows.length === 0) break;

      for (let offset = 0; offset < outboxRows.length; offset += CHUNK_TX_COUNT) {
        const chunk = outboxRows.slice(offset, offset + CHUNK_TX_COUNT);
        const stmts: D1PreparedStatement[] = [];
        const flushedSeqs: number[] = [];

        for (const row of chunk) {
          const payload = JSON.parse(row.payload_json) as OutboxPayload;
          const envMode = payload.envMode === "test" ? "test" : "live";
          payload.lines.forEach((line, idx) => {
            const affId = extractAffiliateIdFromAccount(line.accountCode);
            const projId =
              envMode === "test"
                ? `${payload.programId}:test:${payload.seq}:${idx}`
                : `${payload.programId}:${payload.seq}:${idx}`;
            stmts.push(
              db
                .prepare(
                  `INSERT OR IGNORE INTO ledger_entries_projection (
                     id, org_id, program_id, env_mode, tx_seq, tx_id, tx_type, affiliate_id,
                     account_code, currency, debit_minor, credit_minor, reference_type,
                     reference_id, memo, created_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                )
                .bind(
                  projId,
                  payload.orgId,
                  payload.programId,
                  envMode,
                  payload.seq,
                  payload.txId,
                  payload.txType,
                  affId,
                  line.accountCode,
                  payload.currency,
                  line.debitMinor,
                  line.creditMinor,
                  payload.referenceType,
                  payload.referenceId,
                  payload.memo,
                  payload.createdAt,
                ),
            );
          });

          for (const bal of payload.affectedBalances) {
            stmts.push(
              db
                .prepare(
                  `INSERT INTO affiliate_balances_projection (
                     org_id, program_id, env_mode, affiliate_id, currency, pending_minor,
                     payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at
                   ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(affiliate_id, env_mode) DO UPDATE SET
                     pending_minor = excluded.pending_minor,
                     payable_minor = excluded.payable_minor,
                     locked_minor = excluded.locked_minor,
                     lifetime_paid_minor = excluded.lifetime_paid_minor,
                     last_ledger_seq = excluded.last_ledger_seq,
                     updated_at = excluded.updated_at
                   WHERE affiliate_balances_projection.last_ledger_seq <= excluded.last_ledger_seq`,
                )
                .bind(
                  payload.orgId,
                  payload.programId,
                  envMode,
                  bal.affiliateId,
                  bal.currency,
                  bal.pendingMinor,
                  bal.payableMinor,
                  bal.lockedMinor,
                  bal.lifetimePaidMinor,
                  bal.lastSeq,
                  payload.createdAt,
                ),
            );
          }

          flushedSeqs.push(row.tx_seq);
        }

        if (stmts.length > 0) {
          await db.batch(stmts);
        }
        for (const seq of flushedSeqs) {
          this.ctx.storage.sql.exec("DELETE FROM d1_outbox WHERE tx_seq = ?", seq);
        }
        totalFlushed += flushedSeqs.length;
      }
    }

    const remaining = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM d1_outbox")
      .one().cnt;
    if (remaining > 0) {
      await this.ctx.storage.setAlarm(Date.now() + 250);
    }
    return totalFlushed;
  }

  /**
   * Workspace deletion: deletes this program ledger's whole storage (accounts, journal, outbox) and
   * its pending alarm, and reports how many tables are left (0 = verified empty). Safe to repeat.
   */
  async purgeOrg(): Promise<StoragePurgeResult> {
    this.purged = true;
    return wipeDurableObjectStorage(this.ctx.storage);
  }

  /**
   * Customer erasure: replaces `customer <id>` mentions in journal memos (and in rows still waiting
   * in the D1 outbox) for these customer ids, or for every id starting with `idPrefix` (a whole
   * store's customers). Amounts and postings are untouched. Returns how many memos changed.
   */
  async redactCustomerReferences(opts: { customerIds?: string[]; idPrefix?: string }): Promise<{ redacted: number }> {
    const customerIds = (Array.isArray(opts?.customerIds) ? opts.customerIds : [])
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .slice(0, 100);
    const idPrefix = typeof opts?.idPrefix === "string" ? opts.idPrefix.trim() : "";
    if (customerIds.length === 0 && !idPrefix) return { redacted: 0 };
    const match = { customerIds, idPrefix };
    let redacted = 0;
    this.ctx.storage.transactionSync(() => {
      const txRows = this.ctx.storage.sql
        .exec<{ seq: number; memo: string }>("SELECT seq, memo FROM journal_transactions WHERE instr(memo, 'customer ') > 0")
        .toArray();
      for (const r of txRows) {
        const next = redactCustomerMentions(r.memo, match);
        if (next !== r.memo) {
          this.ctx.storage.sql.exec("UPDATE journal_transactions SET memo = ? WHERE seq = ?", next, r.seq);
          redacted++;
        }
      }
      const outboxRows = this.ctx.storage.sql
        .exec<{ tx_seq: number; payload_json: string }>("SELECT tx_seq, payload_json FROM d1_outbox WHERE instr(payload_json, 'customer ') > 0")
        .toArray();
      for (const r of outboxRows) {
        try {
          const payload = JSON.parse(r.payload_json) as { memo?: string | null };
          if (typeof payload.memo !== "string") continue;
          const next = redactCustomerMentions(payload.memo, match);
          if (next !== payload.memo) {
            payload.memo = next;
            this.ctx.storage.sql.exec("UPDATE d1_outbox SET payload_json = ? WHERE tx_seq = ?", JSON.stringify(payload), r.tx_seq);
          }
        } catch {
          // Malformed outbox row: left for the flush to report.
        }
      }
    });
    return { redacted };
  }

  override async alarm(): Promise<void> {
    // Wiped for a deleted workspace: nothing to flush, and the tables are gone.
    if (this.purged) return;
    try {
      await this.flushOutboxToD1();
    } catch (err) {
      console.error(
        JSON.stringify({
          message: "ProgramLedgerDO outbox flush retry scheduled",
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      await this.ctx.storage.setAlarm(Date.now() + 5_000);
    }
  }
}

function extractAffiliateIdFromAccount(accountCode: string): string | null {
  const idx = accountCode.indexOf(":");
  return idx > 0 ? accountCode.slice(idx + 1) : null;
}
