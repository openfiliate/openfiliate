import { DurableObject } from "cloudflare:workers";
import { normalizeCouponCode } from "@openfiliate/core";
import { type StoragePurgeResult, wipeDurableObjectStorage } from "./storage-purge.js";

export type JsonPrimitive = string | number | boolean | null;

export interface CouponQuotaConfig {
  code: string;
  couponId: string;
  affiliateId: string;
  status: "active" | "paused" | "rotated_leaked" | "expired";
  maxRedemptions: number | null;
  redeemedCount?: number;
  forceRedeemedCount?: boolean;
  newCustomersOnly: boolean;
  expiresAt: number | null;
  rewardPayload: Record<string, JsonPrimitive>;
  /**
   * A code another partner holds (active or paused) is never moved to a different partner unless
   * the caller passes this explicitly (an authoritative resync from the database). Retired codes
   * (expired, rotated) can be given to a new owner.
   */
  reassign?: boolean;
}

export interface CouponQuotaUpsertResult {
  ok: boolean;
  reason?: "code_owned_by_other_affiliate";
}

export interface CouponRedeemResult {
  valid: boolean;
  reason?:
    | "not_found"
    | "inactive"
    | "expired"
    | "max_redemptions_reached"
    | "already_redeemed_by_customer"
    | "customer_not_eligible"
    | "rate_limited";
  alreadyRedeemedByCustomer?: boolean;
  couponId?: string;
  affiliateId?: string;
  code?: string;
  /** Redemptions with a paid order, plus open reservations (what the cap is checked against). */
  redeemedCount?: number;
  /** Redemptions with a paid order only: the count to save outside this object. */
  confirmedCount?: number;
  hourlyRedemptions?: number;
  rewardPayload?: Record<string, JsonPrimitive>;
}

export interface CouponValidateInput {
  code: string;
  /** The visitor's network: a check has no customer id to count wrong guesses by. */
  networkKey?: string;
  /** The brand's own server asks (secret key): never held back. */
  trusted?: boolean;
  nowMs?: number;
}

/**
 * Strongly consistent per-program SQLite Durable Object handling:
 * 1. Zero-oversell atomic coupon caps across 300+ PoPs
 * 2. 1-redemption-per-customer atomic uniqueness
 * 3. Webhook idempotency deduplication (Stripe/RevenueCat retry storms)
 * 4. Sliding-window brute-force promo-code enumeration protection
 */
interface GuessedBy {
  person?: string | null;
  network?: string | null;
}

const guessKeys = (who: GuessedBy): Array<{ key: string; limit: number }> => [
  ...(who.person?.trim() ? [{ key: who.person.trim(), limit: 10 }] : []),
  ...(who.network?.trim() ? [{ key: `net:${who.network.trim()}`, limit: 60 }] : []),
];

function parseRewardPayload(rawJson: string): Record<string, JsonPrimitive> {
  try {
    const parsed = JSON.parse(rawJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, JsonPrimitive>;
    }
  } catch {
    // Fallback safely if stored payload JSON is malformed
  }
  return {};
}

export class CouponCoordinatorDO<TEnv = Record<string, unknown>> extends DurableObject<TEnv> {
  constructor(ctx: DurableObjectState, env: TEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS coupon_quotas (
          code TEXT PRIMARY KEY,
          coupon_id TEXT NOT NULL,
          affiliate_id TEXT NOT NULL,
          status TEXT NOT NULL,
          max_redemptions INTEGER,
          redeemed_count INTEGER NOT NULL DEFAULT 0,
          new_customers_only INTEGER NOT NULL DEFAULT 1,
          expires_at INTEGER,
          reward_payload_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS coupon_redemptions (
          code TEXT NOT NULL,
          customer_external_id TEXT NOT NULL,
          redeemed_at INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'confirmed',
          expires_at INTEGER,
          PRIMARY KEY (code, customer_external_id)
        );
        CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_time ON coupon_redemptions(code, redeemed_at);
        CREATE TABLE IF NOT EXISTS webhook_idempotency (
          external_event_id TEXT PRIMARY KEY,
          conversion_id TEXT NOT NULL,
          processed_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_webhook_idempotency_time ON webhook_idempotency(processed_at);
        CREATE TABLE IF NOT EXISTS order_claims (
          order_id TEXT PRIMARY KEY,
          conversion_id TEXT NOT NULL,
          claimed_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_order_claims_conv ON order_claims(conversion_id);
        CREATE INDEX IF NOT EXISTS idx_order_claims_time ON order_claims(claimed_at);
        CREATE TABLE IF NOT EXISTS failed_attempts (
          actor_key TEXT NOT NULL,
          attempted_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_failed_attempts_actor ON failed_attempts(actor_key, attempted_at);
        CREATE INDEX IF NOT EXISTS idx_failed_attempts_time ON failed_attempts(attempted_at);
      `);
      try {
        this.ctx.storage.sql.exec("ALTER TABLE coupon_redemptions ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'");
      } catch {
        // Already exists
      }
      try {
        this.ctx.storage.sql.exec("ALTER TABLE coupon_redemptions ADD COLUMN expires_at INTEGER");
      } catch {
        // Already exists
      }
      this.ctx.storage.sql.exec(
        "CREATE INDEX IF NOT EXISTS idx_coupon_redemptions_exp ON coupon_redemptions(code, status, expires_at)",
      );
    });
  }

  private upsertCouponQuotaSync(cfg: CouponQuotaConfig): CouponQuotaUpsertResult {
    const code = normalizeCouponCode(cfg.code);
    if (!code) return { ok: false };
    if (cfg.reassign !== true) {
      const owner = this.ctx.storage.sql
        .exec<{ affiliate_id: string; status: string }>("SELECT affiliate_id, status FROM coupon_quotas WHERE code = ?", code)
        .toArray()[0];
      if (owner && owner.affiliate_id !== cfg.affiliateId && (owner.status === "active" || owner.status === "paused")) {
        return { ok: false, reason: "code_owned_by_other_affiliate" };
      }
    }
    const forceCount = cfg.forceRedeemedCount === true ? 1 : 0;
    const hasExplicitCount = typeof cfg.redeemedCount === "number" ? 1 : 0;
    this.ctx.storage.sql.exec(
      `INSERT INTO coupon_quotas (
         code, coupon_id, affiliate_id, status, max_redemptions, redeemed_count,
         new_customers_only, expires_at, reward_payload_json
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(code) DO UPDATE SET
         coupon_id = excluded.coupon_id,
         affiliate_id = excluded.affiliate_id,
         status = excluded.status,
         max_redemptions = excluded.max_redemptions,
         redeemed_count = CASE
           WHEN ? = 1 THEN excluded.redeemed_count
           WHEN ? = 1 THEN MAX(coupon_quotas.redeemed_count, excluded.redeemed_count)
           ELSE coupon_quotas.redeemed_count
         END,
         new_customers_only = excluded.new_customers_only,
         expires_at = excluded.expires_at,
         reward_payload_json = excluded.reward_payload_json`,
      code,
      cfg.couponId,
      cfg.affiliateId,
      cfg.status,
      cfg.maxRedemptions,
      cfg.redeemedCount ?? 0,
      cfg.newCustomersOnly ? 1 : 0,
      cfg.expiresAt,
      JSON.stringify(cfg.rewardPayload),
      forceCount,
      hasExplicitCount,
    );
    return { ok: true };
  }

  async upsertCouponQuota(cfg: CouponQuotaConfig): Promise<CouponQuotaUpsertResult> {
    return this.upsertCouponQuotaSync(cfg);
  }

  async upsertCouponQuotaBatch(items: CouponQuotaConfig[]): Promise<{ upserted: number }> {
    if (!Array.isArray(items) || items.length === 0) {
      return { upserted: 0 };
    }
    let upserted = 0;
    this.ctx.storage.transactionSync(() => {
      for (const item of items) {
        if (!item || !item.code) continue;
        if (this.upsertCouponQuotaSync(item).ok) upserted++;
      }
    });
    return { upserted };
  }

  /**
   * Wrong codes in the last 10 minutes: 10 per person, 60 per network. Mobile carriers put thousands of phones
   * behind one address, so a few typos there must not lock out everyone else who typed the code right.
   */
  private tooManyWrongCodesSync(who: GuessedBy, nowMs: number): boolean {
    const windowStart = nowMs - 600_000;
    this.ctx.storage.sql.exec("DELETE FROM failed_attempts WHERE attempted_at < ?", windowStart);
    return guessKeys(who).some(
      ({ key, limit }) =>
        this.ctx.storage.sql
          .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM failed_attempts WHERE actor_key = ? AND attempted_at >= ?", key, windowStart)
          .one().cnt >= limit,
    );
  }

  private recordWrongCode(who: GuessedBy, nowMs: number): void {
    for (const { key } of guessKeys(who)) {
      this.ctx.storage.sql.exec("INSERT INTO failed_attempts (actor_key, attempted_at) VALUES (?, ?)", key, nowMs);
    }
  }

  /** The count without open reservations. */
  private confirmedCountSync(code: string, redeemedCount: number): number {
    const reserved = this.ctx.storage.sql
      .exec<{ cnt: number }>("SELECT COUNT(*) as cnt FROM coupon_redemptions WHERE code = ? AND status = 'reserved'", code)
      .one().cnt;
    return Math.max(0, redeemedCount - reserved);
  }

  private purgeExpiredReservationsSync(code: string, currentRedeemedCount: number, nowMs: number): number {
    const expiredRows = this.ctx.storage.sql
      .exec<{ customer_external_id: string }>(
        `DELETE FROM coupon_redemptions
         WHERE code = ? AND status = 'reserved' AND expires_at IS NOT NULL AND expires_at < ?
         RETURNING customer_external_id`,
        code,
        nowMs,
      )
      .toArray();
    if (expiredRows.length === 0) {
      return currentRedeemedCount;
    }
    const updated = this.ctx.storage.sql
      .exec<{ redeemed_count: number }>(
        `UPDATE coupon_quotas
         SET redeemed_count = MAX(0, redeemed_count - ?)
         WHERE code = ?
         RETURNING redeemed_count`,
        expiredRows.length,
        code,
      )
      .toArray()[0];
    return updated?.redeemed_count ?? Math.max(0, currentRedeemedCount - expiredRows.length);
  }

  async validateCoupon(input: CouponValidateInput): Promise<CouponRedeemResult> {
    const now = input.nowMs ?? Date.now();
    const who: GuessedBy = input.trusted ? {} : { network: input.networkKey?.trim() || "anon" };
    const code = normalizeCouponCode(input.code);

    if (this.tooManyWrongCodesSync(who, now)) {
      return { valid: false, reason: "rate_limited" };
    }
    if (!code) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "not_found" };
    }

    const coupon = this.ctx.storage.sql
      .exec<{
        code: string;
        coupon_id: string;
        affiliate_id: string;
        status: string;
        max_redemptions: number | null;
        redeemed_count: number;
        new_customers_only: number;
        expires_at: number | null;
        reward_payload_json: string;
      }>("SELECT * FROM coupon_quotas WHERE code = ?", code)
      .toArray()[0];

    if (!coupon) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "not_found" };
    }
    if (coupon.status !== "active") {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "inactive" };
    }
    if (coupon.expires_at !== null && now > coupon.expires_at) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "expired" };
    }

    const currentRedeemedCount = this.purgeExpiredReservationsSync(code, coupon.redeemed_count, now);
    if (coupon.max_redemptions !== null && currentRedeemedCount >= coupon.max_redemptions) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "max_redemptions_reached" };
    }

    return {
      valid: true,
      couponId: coupon.coupon_id,
      affiliateId: coupon.affiliate_id,
      code: coupon.code,
      redeemedCount: currentRedeemedCount,
      rewardPayload: parseRewardPayload(coupon.reward_payload_json),
    };
  }

  async redeemCoupon(input: {
    code: string;
    customerExternalId: string;
    candidateCustomerIds?: string[];
    /** Who typed the code, when it isn't `customerExternalId`. */
    actorKey?: string;
    networkKey?: string | null;
    nowMs?: number;
    isExistingPaidCustomer?: boolean;
    existingAffiliateId?: string | null;
    dryRun?: boolean;
    mode?: "reserve" | "confirm";
    reservationTtlMs?: number;
  }): Promise<CouponRedeemResult> {
    const now = input.nowMs ?? Date.now();
    const who: GuessedBy = { person: input.actorKey ?? input.customerExternalId, network: input.networkKey };
    const code = normalizeCouponCode(input.code);
    const mode: "reserve" | "confirm" = input.mode === "reserve" ? "reserve" : "confirm";
    const reservationTtlMs =
      typeof input.reservationTtlMs === "number" && Number.isFinite(input.reservationTtlMs) && input.reservationTtlMs > 0
        ? Math.round(input.reservationTtlMs)
        : 30 * 60_000;

    // 1. Prune expired failed attempts (>10 min) & check sliding-window brute-force limit (wrong codes per person and network)
    if (this.tooManyWrongCodesSync(who, now)) {
      return { valid: false, reason: "rate_limited" };
    }

    // 2. Lookup coupon quota
    const rows = this.ctx.storage.sql
      .exec<{
        code: string;
        coupon_id: string;
        affiliate_id: string;
        status: string;
        max_redemptions: number | null;
        redeemed_count: number;
        new_customers_only: number;
        expires_at: number | null;
        reward_payload_json: string;
      }>("SELECT * FROM coupon_quotas WHERE code = ?", code)
      .toArray();

    const coupon = rows[0];
    if (!coupon) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "not_found" };
    }

    if (coupon.status !== "active") {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "inactive" };
    }
    if (coupon.expires_at !== null && now > coupon.expires_at) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "expired" };
    }

    // 2a. Purge expired 'reserved' slots BEFORE checking customer match or max_redemptions
    const currentRedeemedCount = this.purgeExpiredReservationsSync(code, coupon.redeemed_count, now);

    // 2b. Enforce new_customers_only and cross-affiliate sticky eligibility BEFORE burning quota
    if (coupon.new_customers_only === 1 && input.isExistingPaidCustomer) {
      return { valid: false, reason: "customer_not_eligible" };
    }
    if (input.existingAffiliateId && input.existingAffiliateId !== coupon.affiliate_id) {
      return { valid: false, reason: "customer_not_eligible" };
    }

    // 3. Check duplicate / pre-reserved redemption by same customer or any stitched alias ID
    const candidateIds = Array.from(
      new Set(
        [input.customerExternalId, ...(input.candidateCustomerIds ?? [])]
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter((id) => Boolean(id) && id !== "[REDACTED]" && !id.startsWith("[REDACTED:")),
      ),
    );
    let prevRedemption:
      | { customer_external_id: string; redeemed_at: number; status: string; expires_at: number | null }
      | undefined;
    if (candidateIds.length > 0) {
      const placeholders = candidateIds.map(() => "?").join(", ");
      prevRedemption = this.ctx.storage.sql
        .exec<{ customer_external_id: string; redeemed_at: number; status: string; expires_at: number | null }>(
          `SELECT customer_external_id, redeemed_at, status, expires_at
           FROM coupon_redemptions
           WHERE code = ? AND customer_external_id IN (${placeholders})
           ORDER BY CASE WHEN status = 'confirmed' THEN 0 ELSE 1 END ASC, redeemed_at ASC
           LIMIT 1`,
          code,
          ...candidateIds,
        )
        .toArray()[0];
    }

    if (prevRedemption) {
      if (!input.dryRun) {
        if (mode === "confirm") {
          const canonicalId = input.customerExternalId.trim();
          if (canonicalId && canonicalId !== "[REDACTED]" && prevRedemption.customer_external_id !== canonicalId) {
            this.ctx.storage.sql.exec(
              "DELETE FROM coupon_redemptions WHERE code = ? AND customer_external_id = ?",
              code,
              prevRedemption.customer_external_id,
            );
            this.ctx.storage.sql.exec(
              `INSERT INTO coupon_redemptions (code, customer_external_id, redeemed_at, status, expires_at)
               VALUES (?, ?, ?, 'confirmed', NULL)
               ON CONFLICT(code, customer_external_id) DO UPDATE SET status = 'confirmed', expires_at = NULL`,
              code,
              canonicalId,
              prevRedemption.redeemed_at,
            );
          } else if (prevRedemption.status !== "confirmed" || prevRedemption.expires_at !== null) {
            this.ctx.storage.sql.exec(
              "UPDATE coupon_redemptions SET status = 'confirmed', expires_at = NULL WHERE code = ? AND customer_external_id = ?",
              code,
              prevRedemption.customer_external_id,
            );
          }
        } else if (mode === "reserve" && prevRedemption.status === "reserved") {
          this.ctx.storage.sql.exec(
            "UPDATE coupon_redemptions SET expires_at = ? WHERE code = ? AND customer_external_id = ?",
            now + reservationTtlMs,
            code,
            prevRedemption.customer_external_id,
          );
        }
      }
      return {
        valid: true,
        alreadyRedeemedByCustomer: true,
        couponId: coupon.coupon_id,
        affiliateId: coupon.affiliate_id,
        code: coupon.code,
        redeemedCount: currentRedeemedCount,
        confirmedCount: this.confirmedCountSync(code, currentRedeemedCount),
        rewardPayload: parseRewardPayload(coupon.reward_payload_json),
      };
    }

    // 4. Atomic cap check & increment (synchronous SQLite -> zero race condition!)
    if (coupon.max_redemptions !== null && currentRedeemedCount >= coupon.max_redemptions) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "max_redemptions_reached" };
    }

    if (input.dryRun) {
      return {
        valid: true,
        couponId: coupon.coupon_id,
        affiliateId: coupon.affiliate_id,
        code: coupon.code,
        redeemedCount: currentRedeemedCount,
        rewardPayload: parseRewardPayload(coupon.reward_payload_json),
      };
    }

    const updated = this.ctx.storage.sql
      .exec<{ redeemed_count: number }>(
        `UPDATE coupon_quotas
         SET redeemed_count = redeemed_count + 1
         WHERE code = ? AND (max_redemptions IS NULL OR redeemed_count < max_redemptions)
         RETURNING redeemed_count`,
        code,
      )
      .toArray()[0];

    if (!updated) {
      this.recordWrongCode(who, now);
      return { valid: false, reason: "max_redemptions_reached" };
    }

    const rowStatus = mode === "reserve" ? "reserved" : "confirmed";
    const rowExpiresAt = mode === "reserve" ? now + reservationTtlMs : null;
    this.ctx.storage.sql.exec(
      `INSERT INTO coupon_redemptions (code, customer_external_id, redeemed_at, status, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
      code,
      input.customerExternalId,
      now,
      rowStatus,
      rowExpiresAt,
    );

    const hourlyRedemptions = this.ctx.storage.sql
      .exec<{ cnt: number }>(
        "SELECT COUNT(*) as cnt FROM coupon_redemptions WHERE code = ? AND redeemed_at >= ?",
        code,
        now - 3_600_000,
      )
      .one().cnt;

    return {
      valid: true,
      couponId: coupon.coupon_id,
      affiliateId: coupon.affiliate_id,
      code: coupon.code,
      redeemedCount: updated.redeemed_count,
      confirmedCount: this.confirmedCountSync(code, updated.redeemed_count),
      hourlyRedemptions,
      rewardPayload: parseRewardPayload(coupon.reward_payload_json),
    };
  }

  /**
   * Synchronous atomic idempotency check for inbound Stripe / RevenueCat / Apple webhooks.
   */
  async claimWebhookEvent(
    externalEventId: string,
    proposedConversionId: string,
    nowMs: number = Date.now(),
  ): Promise<{ claimed: boolean; conversionId: string }> {
    // Opportunistically prune webhook idempotency keys older than 90 days to bound SQLite growth
    this.ctx.storage.sql.exec(
      "DELETE FROM webhook_idempotency WHERE processed_at < ?",
      nowMs - 90 * 86_400_000,
    );
    const existing = this.ctx.storage.sql
      .exec<{ conversion_id: string }>(
        "SELECT conversion_id FROM webhook_idempotency WHERE external_event_id = ?",
        externalEventId,
      )
      .toArray()[0];

    if (existing) {
      return { claimed: false, conversionId: existing.conversion_id };
    }

    this.ctx.storage.sql.exec(
      "INSERT INTO webhook_idempotency (external_event_id, conversion_id, processed_at) VALUES (?, ?, ?)",
      externalEventId,
      proposedConversionId,
      nowMs,
    );
    return { claimed: true, conversionId: proposedConversionId };
  }

  /**
   * Atomically claims every order identifier (order id, invoice id, charge id, payment intent…)
   * of an incoming purchase for one conversion. The same order often arrives twice through
   * different events (checkout completed + invoice paid, web pixel + server webhook) with
   * different event ids, so event-level idempotency alone let both create a commission. This DO
   * serialises all events of a program, so check-and-claim here cannot race.
   */
  async claimOrderIds(
    orderIds: string[],
    conversionId: string,
    nowMs: number = Date.now(),
  ): Promise<{ claimed: true } | { claimed: false; conversionId: string; claimedAt: number }> {
    const ids = [...new Set(orderIds.map((o) => o.trim()).filter((o) => o.length > 0))];
    if (ids.length === 0) return { claimed: true };
    this.ctx.storage.sql.exec("DELETE FROM order_claims WHERE claimed_at < ?", nowMs - 400 * 86_400_000);
    for (const id of ids) {
      const hit = this.ctx.storage.sql
        .exec<{ conversion_id: string; claimed_at: number }>(
          "SELECT conversion_id, claimed_at FROM order_claims WHERE order_id = ?",
          id,
        )
        .toArray()[0];
      if (hit && hit.conversion_id !== conversionId) {
        return { claimed: false, conversionId: hit.conversion_id, claimedAt: hit.claimed_at };
      }
    }
    for (const id of ids) {
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO order_claims (order_id, conversion_id, claimed_at) VALUES (?, ?, ?)",
        id,
        conversionId,
        nowMs,
      );
    }
    return { claimed: true };
  }

  /** Re-points stale claims (first attempt died before writing its conversion) to a new conversion. */
  async takeOverOrderClaims(fromConversionId: string, toConversionId: string, nowMs: number = Date.now()): Promise<void> {
    this.ctx.storage.sql.exec(
      "UPDATE order_claims SET conversion_id = ?, claimed_at = ? WHERE conversion_id = ?",
      toConversionId,
      nowMs,
      fromConversionId,
    );
  }

  async releaseOrderClaims(conversionId: string): Promise<void> {
    this.ctx.storage.sql.exec("DELETE FROM order_claims WHERE conversion_id = ?", conversionId);
  }

  /**
   * Takes over an idempotency claim whose first attempt evidently died before writing anything
   * (the caller has checked that no conversion exists) and that is older than `staleMs`. Without
   * this, an isolate eviction mid-request would leave the claim in place for 90 days and every
   * provider retry would be answered "duplicate" — the event, and its commission, silently lost.
   * The age guard keeps a genuinely in-flight first attempt from being raced.
   */
  async reclaimStaleWebhookEvent(
    externalEventId: string,
    nowMs: number = Date.now(),
    staleMs = 120_000,
  ): Promise<{ reclaimed: boolean }> {
    const existing = this.ctx.storage.sql
      .exec<{ processed_at: number }>(
        "SELECT processed_at FROM webhook_idempotency WHERE external_event_id = ?",
        externalEventId,
      )
      .toArray()[0];
    if (!existing || nowMs - existing.processed_at < staleMs) return { reclaimed: false };
    this.ctx.storage.sql.exec(
      "UPDATE webhook_idempotency SET processed_at = ? WHERE external_event_id = ?",
      nowMs,
      externalEventId,
    );
    return { reclaimed: true };
  }

  /**
   * Releases an uncommitted webhook idempotency claim when downstream D1/Ledger writes fail transiently,
   * ensuring provider webhook retries are never poison-pilled.
   */
  async releaseWebhookEvent(externalEventId: string): Promise<void> {
    this.ctx.storage.sql.exec(
      "DELETE FROM webhook_idempotency WHERE external_event_id = ?",
      externalEventId,
    );
  }

  async releaseCouponRedemption(
    code: string,
    customerExternalId: string,
    candidateCustomerIds?: string[],
  ): Promise<{ released: boolean; redeemedCount: number; confirmedCount: number }> {
    const cleanCode = normalizeCouponCode(code);
    const candidateIds = Array.from(
      new Set(
        [customerExternalId, ...(candidateCustomerIds ?? [])]
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter((id) => Boolean(id) && id !== "[REDACTED]" && !id.startsWith("[REDACTED:")),
      ),
    );
    if (candidateIds.length === 0) {
      const q = this.ctx.storage.sql
        .exec<{ redeemed_count: number }>("SELECT redeemed_count FROM coupon_quotas WHERE code = ?", cleanCode)
        .toArray()[0];
      return { released: false, redeemedCount: q?.redeemed_count ?? 0, confirmedCount: this.confirmedCountSync(cleanCode, q?.redeemed_count ?? 0) };
    }
    const placeholders = candidateIds.map(() => "?").join(", ");
    const deletedRows = this.ctx.storage.sql
      .exec<{ customer_external_id: string }>(
        `DELETE FROM coupon_redemptions
         WHERE code = ? AND customer_external_id IN (${placeholders})
         RETURNING customer_external_id`,
        cleanCode,
        ...candidateIds,
      )
      .toArray();
    if (deletedRows.length === 0) {
      const q = this.ctx.storage.sql
        .exec<{ redeemed_count: number }>("SELECT redeemed_count FROM coupon_quotas WHERE code = ?", cleanCode)
        .toArray()[0];
      return { released: false, redeemedCount: q?.redeemed_count ?? 0, confirmedCount: this.confirmedCountSync(cleanCode, q?.redeemed_count ?? 0) };
    }
    const updated = this.ctx.storage.sql
      .exec<{ redeemed_count: number }>(
        "UPDATE coupon_quotas SET redeemed_count = MAX(0, redeemed_count - ?) WHERE code = ? RETURNING redeemed_count",
        deletedRows.length,
        cleanCode,
      )
      .toArray()[0];
    return {
      released: true,
      redeemedCount: updated?.redeemed_count ?? 0,
      confirmedCount: this.confirmedCountSync(cleanCode, updated?.redeemed_count ?? 0),
    };
  }

  async getCouponStats(code: string, nowMs: number = Date.now()): Promise<{ redeemedCount: number; maxRedemptions: number | null; status: string } | null> {
    const cleanCode = normalizeCouponCode(code);
    const row = this.ctx.storage.sql
      .exec<{ redeemed_count: number; max_redemptions: number | null; status: string }>(
        "SELECT redeemed_count, max_redemptions, status FROM coupon_quotas WHERE code = ?",
        cleanCode,
      )
      .toArray()[0];
    if (!row) return null;
    const redeemedCount = this.purgeExpiredReservationsSync(cleanCode, row.redeemed_count, nowMs);
    return {
      redeemedCount,
      maxRedemptions: row.max_redemptions,
      status: row.status,
    };
  }

  /**
   * GDPR customer erasure RPC: redacts customer external IDs inside `coupon_redemptions`
   * without corrupting historical `redeemed_count` caps.
   */
  async purgeCustomerRedemptions(customerExternalIds: string[]): Promise<{ redacted: number }> {
    if (!Array.isArray(customerExternalIds) || customerExternalIds.length === 0) {
      return { redacted: 0 };
    }
    const cleanIds = Array.from(
      new Set(
        customerExternalIds
          .map((id) => (typeof id === "string" ? id.trim() : ""))
          .filter((id) => Boolean(id) && id !== "[REDACTED]" && !id.startsWith("[REDACTED:")),
      ),
    );
    if (cleanIds.length === 0) {
      return { redacted: 0 };
    }
    let redacted = 0;
    this.ctx.storage.transactionSync(() => {
      for (let i = 0; i < cleanIds.length; i += 80) {
        const chunk = cleanIds.slice(i, i + 80);
        const placeholders = chunk.map(() => "?").join(", ");
        const matched = this.ctx.storage.sql
          .exec<{ cnt: number }>(
            `SELECT COUNT(*) as cnt FROM coupon_redemptions WHERE customer_external_id IN (${placeholders})`,
            ...chunk,
          )
          .one().cnt;
        if (matched > 0) {
          this.ctx.storage.sql.exec(
            `UPDATE OR REPLACE coupon_redemptions
             SET customer_external_id = '[REDACTED]'
             WHERE customer_external_id IN (${placeholders})`,
            ...chunk,
          );
          redacted += matched;
        }
      }
    });
    return { redacted };
  }

  /**
   * Store erasure (Shopify `shop/redact`): redacts every redemption whose customer id starts with
   * `prefix` (e.g. `shp_`), keeping `redeemed_count` caps intact. Refuses a prefix shorter than 3.
   */
  async purgeCustomerRedemptionsByPrefix(prefix: string): Promise<{ redacted: number }> {
    const p = typeof prefix === "string" ? prefix.trim() : "";
    if (p.length < 3) return { redacted: 0 };
    let redacted = 0;
    this.ctx.storage.transactionSync(() => {
      redacted = Number(
        this.ctx.storage.sql
          .exec<{ cnt: number }>(
            "SELECT COUNT(*) as cnt FROM coupon_redemptions WHERE substr(customer_external_id, 1, length(?)) = ?",
            p,
            p,
          )
          .one().cnt ?? 0,
      );
      if (redacted > 0) {
        this.ctx.storage.sql.exec(
          "UPDATE OR REPLACE coupon_redemptions SET customer_external_id = '[REDACTED]' WHERE substr(customer_external_id, 1, length(?)) = ?",
          p,
          p,
        );
      }
    });
    return { redacted };
  }

  /**
   * Workspace deletion: deletes this object's whole storage (coupon quotas, redemptions, webhook
   * idempotency claims, order claims, rate-limit attempts) and any alarm, and reports how many tables
   * are left (0 = verified empty). Safe to repeat.
   */
  async purgeOrg(): Promise<StoragePurgeResult> {
    return wipeDurableObjectStorage(this.ctx.storage);
  }

  /**
   * Purges expired unredeemed ephemeral SafeLink coupon quotas so DO SQLite stays bounded.
   */
  async purgeExpiredUnredeemedQuotas(codes: string[]): Promise<number> {
    if (!codes || codes.length === 0) return 0;
    let deleted = 0;
    for (const raw of codes) {
      const code = normalizeCouponCode(raw);
      if (!code) continue;
      const res = this.ctx.storage.sql
        .exec<{ code: string }>(
          "DELETE FROM coupon_quotas WHERE code = ? AND redeemed_count = 0 RETURNING code",
          code,
        )
        .toArray();
      deleted += res.length;
    }
    return deleted;
  }
}
