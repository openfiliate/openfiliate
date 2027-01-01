import type { D1Database } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { createId, type TenantContext } from "@openfiliate/core";
import type { NormalizedBillingEvent } from "@openfiliate/integrations";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import type { OpenFiliateService } from "./service.js";

/**
 * What happened to each event a connected billing provider sent (Stripe, RevenueCat, Paddle…), so a sale that
 * wasn't credited is visible in the console with its reason instead of only in the provider's own log. The
 * provider got a 200 for it and won't send it again, so the ones that can still be credited can be processed
 * again from here:
 *   GET  /v1/billing-events             newest first, one row per provider event
 *   POST /v1/billing-events/:id/replay  process a sale again after fixing its cause
 *   POST /v1/billing-events/replay      the same for every one still waiting, in batches
 *
 * The event itself (it can hold customer details) is stored only while it can be replayed, for 30 days at most.
 */
export const BILLING_EVENT_RETENTION_MS = 30 * 86_400_000;

/**
 * An app sale that named no partner is kept this long in case the code follows: the store reports a purchase
 * within seconds, while the app may send the code late (offline, a slow start, or typed right after paying).
 */
export const WAITING_SALE_MS = 3_600_000;

export type BillingEventOutcome = "credited" | "not_credited" | "refused" | "applied" | "no_match" | "duplicate" | "error";

type Connector = { id: string; org_id: string; program_id: string };
type IngestResult = { attributed?: boolean; duplicate?: boolean; reason?: string; commissions?: unknown[]; kind?: string; reinstated?: boolean; refusedReason?: string };

const hasReferral = (e: Record<string, unknown>) =>
  Boolean(
    e.clickId ||
      e.couponCode ||
      e.referralHandle ||
      e.appleOfferIdentifier ||
      e.googlePlayOfferId ||
      e.storeOfferCode ||
      e.stripePromotionCodeId ||
      (Array.isArray(e.candidateCouponCodes) && e.candidateCouponCodes.length > 0),
  );

/** The store left out the amount, so only a person can enter the sale or refund. */
const amountUnknown = (e: NormalizedBillingEvent) => (e as { amountUnknown?: boolean }).amountUnknown === true;

/** The buyer to wait for when a first app purchase or trial had nobody to credit. */
function waitingCustomerOf(event: NormalizedBillingEvent, result: IngestResult | null, now: number): string | null {
  if (event.kind !== "payment_succeeded" && event.kind !== "trial_started") return null;
  if (event.channel !== "ios" && event.channel !== "android") return null;
  if (result?.attributed || result?.duplicate || result?.reason !== "no_valid_attribution_touchpoint" || amountUnknown(event)) return null;
  // A renewal says the person was a customer before the code.
  if (event.kind === "payment_succeeded" && event.eventKind !== "initial" && event.eventKind !== "one_time") return null;
  return event.timestampMs >= now - WAITING_SALE_MS ? event.customerExternalId : null;
}

/** Reasons that come from the workspace or program being switched off rather than from the sale. */
const isRefusal = (reason: string | undefined) => Boolean(reason && (/^org_billing_/.test(reason) || reason === "quota_blocked" || reason === "program_inactive"));

export function billingEventOutcome(event: NormalizedBillingEvent, result: IngestResult | null): { outcome: BillingEventOutcome; keepEvent: boolean } {
  if (!result) return { outcome: "error", keepEvent: true };
  if (result.duplicate) return { outcome: "duplicate", keepEvent: false };
  if (result.reason === "test_event_on_live_connector") return { outcome: "not_credited", keepEvent: false };
  if (amountUnknown(event)) return { outcome: "refused", keepEvent: false };
  if (event.kind === "payment_succeeded" || event.kind === "trial_started") {
    if (result.attributed) return { outcome: "credited", keepEvent: false };
    if (isRefusal(result.reason)) return { outcome: "refused", keepEvent: true };
    // Most sales have no partner behind them; only one that named a partner, code or click is worth another try.
    return { outcome: "not_credited", keepEvent: hasReferral(event as unknown as Record<string, unknown>) };
  }
  if (event.kind === "refund_or_dispute" && !result.attributed) return { outcome: "no_match", keepEvent: false };
  if (event.kind === "dispute_won" && !result.reinstated && !result.refusedReason) return { outcome: "no_match", keepEvent: false };
  return { outcome: "applied", keepEvent: false };
}

/** Why the event ended the way it did. A sale can be credited to a partner and still earn them nothing. */
export function billingEventReason(event: NormalizedBillingEvent, result: IngestResult): string | null {
  if (amountUnknown(event)) return event.kind === "refund_or_dispute" ? "refund_amount_unknown" : "price_unknown";
  if (result.reason) return result.reason;
  const unpaid = event.kind === "payment_succeeded" && result.attributed && !result.duplicate && result.commissions?.length === 0;
  return unpaid ? "no_commission_due" : null;
}

/** Never throws: the log must not change how a provider's event is answered. */
export async function recordBillingEvent(
  db: D1Database,
  provider: string,
  connector: Connector,
  event: NormalizedBillingEvent,
  result: IngestResult | null,
  error?: unknown,
): Promise<void> {
  if (event.kind === "noop") return;
  const e = event as unknown as { envMode?: string; externalEventId?: string; externalOrderId?: string };
  const now = Date.now();
  const { outcome, keepEvent } = billingEventOutcome(event, result);
  const waitingCustomer = keepEvent ? null : waitingCustomerOf(event, result, now);
  const reason = result ? billingEventReason(event, result) : error instanceof Error ? error.message : error ? String(error) : null;
  await db
    .prepare(
      `INSERT INTO billing_events (id, org_id, program_id, connector_id, env_mode, provider, kind, external_event_id, external_order_id, outcome, reason, event_json, waiting_customer_id, attempts, received_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (connector_id, env_mode, kind, external_event_id) DO UPDATE SET
         attempts = attempts + 1,
         updated_at = excluded.updated_at,
         reason = CASE WHEN excluded.outcome = 'duplicate' THEN reason ELSE excluded.reason END,
         event_json = CASE WHEN excluded.outcome = 'duplicate' THEN event_json ELSE excluded.event_json END,
         waiting_customer_id = CASE WHEN excluded.outcome = 'duplicate' THEN waiting_customer_id ELSE excluded.waiting_customer_id END,
         outcome = CASE WHEN excluded.outcome = 'duplicate' THEN outcome ELSE excluded.outcome END`,
    )
    .bind(
      createId("evt", now),
      connector.org_id,
      connector.program_id,
      connector.id,
      e.envMode === "test" ? "test" : "live",
      provider,
      event.kind,
      e.externalEventId || createId("evt", now),
      e.externalOrderId ?? null,
      outcome,
      reason ? String(reason).slice(0, 300) : null,
      keepEvent || waitingCustomer ? JSON.stringify(event) : null,
      waitingCustomer,
      now,
      now,
    )
    .run()
    .catch((err: unknown) => {
      console.error(JSON.stringify({ event: "billing_event_log_failed", error: err instanceof Error ? err.message : String(err) }));
    });
  if (outcome === "credited" && e.externalOrderId) {
    // Stores send several events for one order: the ones still waiting for this sale have nothing left to do.
    await db
      .prepare(
        `UPDATE billing_events SET outcome = 'duplicate', reason = NULL, event_json = NULL, waiting_customer_id = NULL
         WHERE +org_id = ? AND +program_id = ? AND +env_mode = ? AND kind = ? AND external_order_id = ? AND event_json IS NOT NULL`,
      )
      .bind(connector.org_id, connector.program_id, e.envMode === "test" ? "test" : "live", event.kind, e.externalOrderId)
      .run()
      .catch(() => null);
  }
}

type Row = {
  id: string;
  program_id: string;
  connector_id: string;
  env_mode: "live" | "test";
  provider: string;
  kind: string;
  external_event_id: string;
  external_order_id: string | null;
  outcome: BillingEventOutcome;
  reason: string | null;
  event_json: string | null;
  waiting_customer_id: string | null;
  attempts: number;
  received_at: number;
  updated_at: number;
};

const REPLAY_BATCH = 20;

async function replayRow(db: D1Database, service: OpenFiliateService, ctx: TenantContext, row: Row): Promise<{ outcome: BillingEventOutcome; reason: string | null }> {
  const event = JSON.parse(row.event_json!) as NormalizedBillingEvent;
  const connector = { id: row.connector_id, org_id: ctx.orgId, program_id: row.program_id };
  let result: IngestResult;
  try {
    result = (await service.ingestBillingEvent(db, ctx, row.program_id, event)) as IngestResult;
  } catch (err) {
    await recordBillingEvent(db, row.provider, connector, event, null, err);
    throw err;
  }
  await recordBillingEvent(db, row.provider, connector, event, result);
  const { outcome } = billingEventOutcome(event, result);
  if (outcome === "duplicate") {
    // The sale was recorded some other way (the provider's retry, or by hand): nothing left to replay.
    await db.prepare("UPDATE billing_events SET outcome = 'duplicate', reason = NULL, event_json = NULL, waiting_customer_id = NULL WHERE id = ? AND org_id = ?").bind(row.id, ctx.orgId).run();
  }
  return { outcome, reason: billingEventReason(event, result) };
}

/**
 * Credits app purchases that came in shortly before their buyer's code (see {@link WAITING_SALE_MS}). The code is
 * redeemed either way, so a failure is only logged.
 */
export async function creditWaitingSales(db: D1Database, service: OpenFiliateService, ctx: TenantContext, customerIds: readonly string[]): Promise<void> {
  try {
    const rows = (
      await db
        .prepare(
          `SELECT * FROM billing_events
           WHERE org_id = ? AND env_mode = ? AND waiting_customer_id IN (SELECT value FROM json_each(?)) AND waiting_customer_id IS NOT NULL AND received_at >= ?
           ORDER BY received_at LIMIT 5`,
        )
        .bind(ctx.orgId, ctx.envMode, JSON.stringify(customerIds), Date.now() - WAITING_SALE_MS)
        .all<Row>()
    ).results;
    for (const row of rows) if (row.event_json) await replayRow(db, service, ctx, row);
  } catch (err) {
    console.error(JSON.stringify({ event: "waiting_sale_failed", error: err instanceof Error ? err.message : String(err) }));
  }
}

export function registerBillingEventRoutes(app: Hono, helpers: Pick<ExtendedRouteHelpers, "initRequest">): void {
  const { initRequest } = helpers;

  app.get("/v1/billing-events", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const restricted = ctx.restrictedProgramId ?? "";
    const requested = c.req.query("programId") ?? "";
    if (restricted && requested && requested !== restricted) {
      return c.json({ error: { code: "forbidden_program_scope", message: "Credential is restricted to another program" } }, 403);
    }
    const programId = restricted || requested;
    const provider = c.req.query("provider") ?? "";
    // One or several, separated by commas.
    const outcome = (c.req.query("outcome") ?? "").replace(/\s+/g, "");
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(c.req.query("limit") ?? 30)) || 30));
    const rows = (
      await db
        .prepare(
          `SELECT * FROM billing_events
           WHERE org_id = ? AND env_mode = ? AND (? = '' OR program_id = ?) AND (? = '' OR provider = ?) AND (? = '' OR INSTR(',' || ? || ',', ',' || outcome || ',') > 0)
           ORDER BY received_at DESC, id DESC LIMIT ?`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId, provider, provider, outcome, outcome, limit)
        .all<Row>()
    ).results;
    return c.json({
      data: rows.map((r) => ({
        id: r.id,
        programId: r.program_id,
        provider: r.provider,
        kind: r.kind,
        eventId: r.external_event_id,
        orderId: r.external_order_id,
        outcome: r.outcome,
        reason: r.reason,
        attempts: r.attempts,
        receivedAt: r.received_at,
        updatedAt: r.updated_at,
        // A sale that only waits for a late code has nothing to replay for.
        canReplay: Boolean(r.event_json) && !r.waiting_customer_id,
      })),
    });
  });

  app.post("/v1/billing-events/:id/replay", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const restricted = ctx.restrictedProgramId ?? "";
    const row = await db
      .prepare("SELECT * FROM billing_events WHERE id = ? AND org_id = ? AND env_mode = ? AND (? = '' OR program_id = ?)")
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode, restricted, restricted)
      .first<Row>();
    if (!row) return c.json({ error: { code: "not_found", message: "Event not found" } }, 404);
    if (!row.event_json || row.waiting_customer_id) {
      return c.json({ error: { code: "not_replayable", message: "This event was already handled, or there is nothing to credit it to" } }, 409);
    }
    return c.json({ data: await replayRow(db, service, ctx, row) });
  });

  // Oldest first, a batch at a time: a sale comes before its renewals. Call again with `nextCursor` until it is null.
  app.post("/v1/billing-events/replay", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as { programId?: unknown; provider?: unknown; cursor?: unknown };
    const requested = typeof body.programId === "string" ? body.programId : "";
    const restricted = ctx.restrictedProgramId ?? "";
    if (restricted && requested && requested !== restricted) {
      return c.json({ error: { code: "forbidden_program_scope", message: "Credential is restricted to another program" } }, 403);
    }
    const programId = restricted || requested;
    const provider = typeof body.provider === "string" ? body.provider : "";
    const [afterAt, afterId] = typeof body.cursor === "string" && /^\d+:\w+$/.test(body.cursor) ? body.cursor.split(":") : ["0", ""];
    const rows = (
      await db
        .prepare(
          `SELECT * FROM billing_events
           WHERE org_id = ? AND env_mode = ? AND (? = '' OR program_id = ?) AND (? = '' OR provider = ?) AND event_json IS NOT NULL AND waiting_customer_id IS NULL
             AND (received_at > ? OR (received_at = ? AND id > ?))
           ORDER BY received_at, id LIMIT ?`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId, provider, provider, Number(afterAt), Number(afterAt), afterId!, REPLAY_BATCH)
        .all<Row>()
    ).results;
    let credited = 0;
    for (const row of rows) {
      // An earlier one in this batch may have settled this order already.
      const open = await db.prepare("SELECT event_json FROM billing_events WHERE id = ? AND org_id = ?").bind(row.id, ctx.orgId).first<{ event_json: string | null }>();
      if (!open?.event_json) continue;
      // One event that fails is logged with its error and doesn't stop the others.
      const res = await replayRow(db, service, ctx, row).catch(() => null);
      if (res?.outcome === "credited") credited += 1;
    }
    const last = rows[rows.length - 1];
    return c.json({ data: { processed: rows.length, credited, nextCursor: last && rows.length === REPLAY_BATCH ? `${last.received_at}:${last.id}` : null } });
  });
}
