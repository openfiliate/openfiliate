import { readIdempotencyKey } from "./idempotency-key.js";
import type { Context, Hono } from "hono";
import { createId, sha256Hex, systemTenantContext } from "@openfiliate/core";
import { requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import type { authenticatePortalAffiliate as AuthenticatePortalAffiliate } from "./routes.js";
import type { OpenFiliateService } from "./service.js";

/**
 * Retainers: a fixed payment to a partner every month (or every N months) for a set number of
 * payments, e.g. $500 a month for 3 months for a creator's ongoing content.
 *
 * Each payment is a normal manual commission (double-entry ledger, payouts, tax as usual), granted
 * with a deterministic idempotency key `retainer:<id>:<n>`, so a payment can never be made twice
 * even if two scheduled runs overlap. Payments are made only while the partner is active; a
 * paused partner's retainer waits (no catch-up of missed months). It ends when the partner is
 * blocked or rejected, leaves the program or erases their data.
 *
 *   Brand: GET  /v1/affiliates/:id/retainers            (affiliates:read)
 *          POST /v1/affiliates/:id/retainers            (payouts:execute) { amountMinor, payments, intervalMonths?, memo, startAt? }
 *          POST /v1/affiliates/:id/retainers/:rid/cancel (payouts:execute)
 *   Partner: GET /portal/api/retainers
 */

type RetainerRow = {
  id: string;
  org_id: string;
  program_id: string;
  affiliate_id: string;
  amount_minor: number;
  currency: string;
  interval_months: number;
  total_payments: number;
  payments_made: number;
  next_due_at: number;
  status: "active" | "ended" | "canceled";
  memo: string;
  created_at: number;
};

export function addMonthsUtc(ms: number, months: number): number {
  const d = new Date(ms);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.getTime();
}

const toApi = (r: RetainerRow) => ({
  id: r.id,
  amountMinor: r.amount_minor,
  currency: r.currency,
  intervalMonths: r.interval_months,
  totalPayments: r.total_payments,
  paymentsMade: r.payments_made,
  nextDueAt: r.status === "active" ? r.next_due_at : null,
  status: r.status,
  memo: r.memo,
  createdAt: r.created_at,
});

/** Most active retainers a workspace can have, and the largest single instalment (minor units). */
export const MAX_ACTIVE_RETAINERS_PER_ORG = 200;
export const MAX_RETAINER_AMOUNT_MINOR = 100_000_000;
/** A payment that fails is retried a day later, so it never holds up other workspaces' payments. */
const RETAINER_RETRY_DELAY_MS = 86_400_000;
/** A claimed instalment whose grant hasn't finished after this long is treated as interrupted. */
const RETAINER_GRANT_STALE_MS = 15 * 60_000;

/** The grant idempotency key of one instalment: fixed per retainer and instalment number. */
export const retainerGrantKey = (retainerId: string, n: number) => `retainer:${retainerId}:${n}`;
const grantMarkerKey = (retainerId: string, n: number) => `retainer_grant:${retainerId}:${n}`;

/**
 * Grants instalments that were claimed but never granted (the run stopped between the claim and the
 * grant). Each claim leaves a marker, written in the same transaction as the claim and removed once
 * the grant is done; a stale marker is granted again with the same idempotency key, so it is paid
 * exactly once.
 */
async function grantInterruptedRetainerInstalments(db: D1Database, service: OpenFiliateService, now: number): Promise<number> {
  const markers = (
    await db
      .prepare("SELECT scope_key, org_id, response_json FROM operation_idempotency WHERE scope_key >= 'retainer_grant:' AND scope_key < 'retainer_grant;' AND created_at <= ? ORDER BY created_at ASC LIMIT 50")
      .bind(now - RETAINER_GRANT_STALE_MS)
      .all<{ scope_key: string; org_id: string; response_json: string }>()
      .catch(() => ({ results: [] as Array<{ scope_key: string; org_id: string; response_json: string }> }))
  ).results;
  let granted = 0;
  for (const m of markers) {
    let info: { retainerId?: string; n?: number } = {};
    try {
      info = JSON.parse(m.response_json) as { retainerId?: string; n?: number };
    } catch {
      info = {};
    }
    const drop = () => db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ?").bind(m.scope_key).run().catch(() => null);
    const r = info.retainerId
      ? await db
          .prepare(
            `SELECT r.*, a.env_mode AS aff_env_mode, a.status AS aff_status, a.left_program_at AS aff_left_program_at FROM partner_retainers r
               JOIN affiliates a ON a.id = r.affiliate_id AND a.org_id = r.org_id
             WHERE r.id = ? AND r.org_id = ? LIMIT 1`,
          )
          .bind(info.retainerId, m.org_id)
          .first<RetainerRow & { aff_env_mode: string | null; aff_status: string; aff_left_program_at: number | null }>()
          .catch(() => null)
      : null;
    const n = Number(info.n);
    // Only an instalment the row really claimed (and a partner who can still be paid) is granted: not
    // once the partner left the program, was blocked, rejected or removed, nor when the brand
    // canceled the retainer after the claim. Those markers are dropped for good.
    if (
      !r ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > r.payments_made ||
      r.aff_status === "banned_fraud" ||
      r.aff_status === "rejected" ||
      r.aff_left_program_at != null ||
      r.status === "canceled"
    ) {
      await drop();
      continue;
    }
    // A paused (or not yet active) partner was still owed this claimed instalment: keep the marker
    // and look again tomorrow, so it is granted once the partner is active again.
    if (r.aff_status !== "active") {
      await db.prepare("UPDATE operation_idempotency SET created_at = ? WHERE scope_key = ?").bind(now + RETAINER_RETRY_DELAY_MS - RETAINER_GRANT_STALE_MS, m.scope_key).run().catch(() => null);
      continue;
    }
    try {
      await service.grantManualCommission(db, systemTenantContext(r.org_id, r.aff_env_mode === "test" ? "test" : "live", "retainer"), {
        programId: r.program_id,
        affiliateId: r.affiliate_id,
        amountMinor: r.amount_minor,
        reason: `Retainer ${n}/${r.total_payments}: ${r.memo}`,
        holdWindow: false,
        idempotencyKey: retainerGrantKey(r.id, n),
      });
      await drop();
      granted++;
    } catch (err) {
      console.error(JSON.stringify({ message: "retainer_recovery_failed", retainerId: r.id, n, error: err instanceof Error ? err.message.slice(0, 200) : "unknown" }));
      // Try again tomorrow without holding up the other markers.
      await db.prepare("UPDATE operation_idempotency SET created_at = ? WHERE scope_key = ?").bind(now + RETAINER_RETRY_DELAY_MS - RETAINER_GRANT_STALE_MS, m.scope_key).run().catch(() => null);
    }
  }
  return granted;
}

/** Pays every retainer instalment that is due. Safe to run concurrently and repeatedly. */
export async function runRetainerPayments(db: D1Database, service: OpenFiliateService, now = Date.now()): Promise<{ paid: number }> {
  // First finish instalments a previous run claimed but never granted.
  const recovered = await grantInterruptedRetainerInstalments(db, service, now).catch(() => 0);
  // End retainers whose partner was blocked, rejected, left the program or was removed (no partner row left).
  await db
    .prepare(
      `UPDATE partner_retainers SET status = 'ended' WHERE status = 'active' AND next_due_at <= ? AND NOT EXISTS
         (SELECT 1 FROM affiliates a WHERE a.id = partner_retainers.affiliate_id AND a.org_id = partner_retainers.org_id
            AND a.status NOT IN ('banned_fraud', 'rejected') AND a.left_program_at IS NULL)`,
    )
    .bind(now)
    .run()
    .catch(() => null);
  // Only retainers of active partners are picked up: a paused partner's retainer waits without
  // sitting at the head of the queue (no catch-up of missed months later).
  const due = (
    await db
      .prepare(
        `SELECT r.*, a.env_mode AS aff_env_mode FROM partner_retainers r
           JOIN affiliates a ON a.id = r.affiliate_id AND a.org_id = r.org_id
         WHERE r.status = 'active' AND r.next_due_at <= ? AND a.status = 'active' AND a.left_program_at IS NULL
         ORDER BY r.next_due_at ASC LIMIT 100`,
      )
      .bind(now)
      .all<RetainerRow & { aff_env_mode: string | null }>()
      .catch(() => ({ results: [] as Array<RetainerRow & { aff_env_mode: string | null }> }))
  ).results;
  let paid = recovered;
  for (const r of due) {
    const n = r.payments_made + 1;
    // Claim the instalment first (compare-and-set on the state we read, and only while the retainer
    // is still active): a retainer canceled after it was picked up is never paid.
    // Missed months are not paid twice later.
    let next = addMonthsUtc(r.next_due_at, r.interval_months);
    if (next <= now) next = addMonthsUtc(now, r.interval_months);
    const markerKey = grantMarkerKey(r.id, n);
    // The claim and its "grant pending" marker are one transaction: the marker is written only when
    // the claim matches, and it stays until the grant is done, so a run cut short between the claim
    // and the grant is finished by a later run instead of skipping the payment.
    const claimRes = await db
      .batch([
        db
          .prepare(
            `INSERT OR IGNORE INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at)
             SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM partner_retainers WHERE id = ? AND status = 'active' AND payments_made = ? AND next_due_at = ?)`,
          )
          .bind(markerKey, r.org_id, JSON.stringify({ retainerId: r.id, n }), now, now + 400 * 86_400_000, r.id, r.payments_made, r.next_due_at),
        db
          .prepare(
            `UPDATE partner_retainers SET payments_made = ?, next_due_at = ?, status = CASE WHEN ? >= total_payments THEN 'ended' ELSE status END
             WHERE id = ? AND status = 'active' AND payments_made = ? AND next_due_at = ?`,
          )
          .bind(n, next, n, r.id, r.payments_made, r.next_due_at),
      ])
      .catch(() => null);
    if (!claimRes?.[1]?.meta?.changes) continue;
    try {
      await service.grantManualCommission(db, systemTenantContext(r.org_id, r.aff_env_mode === "test" ? "test" : "live", "retainer"), {
        programId: r.program_id,
        affiliateId: r.affiliate_id,
        amountMinor: r.amount_minor,
        reason: `Retainer ${n}/${r.total_payments}: ${r.memo}`,
        holdWindow: false,
        idempotencyKey: retainerGrantKey(r.id, n),
      });
    } catch (err) {
      console.error(
        JSON.stringify({ message: "retainer_payment_failed", retainerId: r.id, n, retryAt: now + RETAINER_RETRY_DELAY_MS, error: err instanceof Error ? err.message.slice(0, 200) : "unknown" }),
      );
      // Give the claimed instalment back and retry tomorrow (same instalment, same idempotency key), so
      // this row doesn't block the queue. A retainer canceled meanwhile stays canceled.
      await db
        .batch([
          db
            .prepare(
              "UPDATE partner_retainers SET payments_made = ?, next_due_at = ?, status = 'active' WHERE id = ? AND status != 'canceled' AND payments_made = ? AND next_due_at = ?",
            )
            .bind(r.payments_made, now + RETAINER_RETRY_DELAY_MS, r.id, n, next),
          db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ?").bind(markerKey),
        ])
        .catch(() => null);
      continue;
    }
    await db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ?").bind(markerKey).run().catch(() => null);
    paid++;
  }
  return { paid };
}

export function registerRetainerRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest"> & { authenticatePortalAffiliate: typeof AuthenticatePortalAffiliate },
): void {
  const { initRequest, authenticatePortalAffiliate } = helpers;

  const loadPartner = async (c: Context) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const aff = await db
      .prepare("SELECT a.id, a.org_id, a.program_id, a.status, a.env_mode, p.currency FROM affiliates a JOIN programs p ON p.id = a.program_id WHERE a.id = ? AND a.org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string; org_id: string; program_id: string; status: string; env_mode: string; currency: string }>();
    if (!aff || (ctx.restrictedProgramId && aff.program_id !== ctx.restrictedProgramId)) {
      return { error: c.json({ error: { code: "not_found", message: "No partner with this id in this workspace. Get partner ids from GET /v1/affiliates." } }, 404) };
    }
    return { ctx, db, service, aff };
  };

  app.get("/v1/affiliates/:id/retainers", async (c) => {
    const r = await loadPartner(c);
    if ("error" in r) return r.error;
    const rows = (
      await r.db.prepare("SELECT * FROM partner_retainers WHERE affiliate_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 50").bind(r.aff.id, r.aff.org_id).all<RetainerRow>()
    ).results;
    return c.json({ data: rows.map(toApi) });
  });

  app.post("/v1/affiliates/:id/retainers", async (c) => {
    const r = await loadPartner(c);
    if ("error" in r) return r.error;
    const b = (await c.req.json().catch(() => ({}))) as { amountMinor?: unknown; payments?: unknown; intervalMonths?: unknown; memo?: unknown; startAt?: unknown };
    const amountMinor = Number(b.amountMinor);
    const payments = Number(b.payments);
    const intervalMonths = b.intervalMonths === undefined ? 1 : Number(b.intervalMonths);
    const memo = String(b.memo ?? "").trim();
    const now = Date.now();
    const startAt = b.startAt === undefined || b.startAt === null ? now : Number(b.startAt);
    const fail = (field: string, message: string) => c.json({ error: { code: "validation_failed", field, message } }, 400);
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) return fail("amountMinor", "Enter an amount above zero, in minor units (e.g. 50000 for $500.00).");
    if (amountMinor > MAX_RETAINER_AMOUNT_MINOR) return fail("amountMinor", "A retainer payment can be at most 100,000,000 in minor units (e.g. $1,000,000.00).");
    if (!Number.isInteger(payments) || payments < 1 || payments > 36) return fail("payments", "Choose 1 to 36 payments.");
    if (!Number.isInteger(intervalMonths) || intervalMonths < 1 || intervalMonths > 12) return fail("intervalMonths", "Pay every 1 to 12 months.");
    if (memo.length < 3 || memo.length > 200) return fail("memo", "Say what the retainer is for (3–200 characters); partners see it.");
    if (!Number.isSafeInteger(startAt) || startAt < now - 86_400_000 || startAt > now + 366 * 86_400_000) {
      return fail("startAt", "Send `startAt` as a millisecond timestamp from today up to 12 months ahead (or leave it out to start now).");
    }
    // Idempotency-Key: a retried request (same key, same workspace) returns the retainer it created
    // instead of setting up a second one (and paying a second first instalment).
    const idemKey = readIdempotencyKey(c.req.raw)?.trim() ?? "";
    if (idemKey.length > 255) return fail("Idempotency-Key", "Idempotency-Key must be at most 255 characters.");
    let scopeKey: string | null = null;
    let requestHash = "";
    if (idemKey) {
      scopeKey = `retainer:${r.aff.org_id}:${idemKey}`;
      requestHash = await sha256Hex(JSON.stringify([r.aff.id, amountMinor, payments, intervalMonths, memo, b.startAt ?? null]));
      await r.db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ? AND expires_at <= ?").bind(scopeKey, now).run().catch(() => {});
      const claimed = await r.db
        .prepare("INSERT OR IGNORE INTO operation_idempotency (scope_key, org_id, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
        .bind(scopeKey, r.aff.org_id, JSON.stringify({ __state: "in_progress", requestHash }), now, now + 24 * 3_600_000)
        .run();
      if (!claimed.meta?.changes) {
        const existing = await r.db
          .prepare("SELECT response_json FROM operation_idempotency WHERE scope_key = ? AND org_id = ?")
          .bind(scopeKey, r.aff.org_id)
          .first<{ response_json: string }>();
        type SavedClaim = { __state?: string; requestHash?: string; retainerId?: string };
        let saved: SavedClaim | null = null;
        try {
          saved = existing ? (JSON.parse(existing.response_json) as SavedClaim) : null;
        } catch {
          saved = null;
        }
        if (saved?.requestHash && saved.requestHash !== requestHash) {
          return c.json(
            { error: { code: "idempotency_key_reused", message: "This Idempotency-Key was already used for a different retainer. Use a new key for a different request." } },
            422,
          );
        }
        const original = saved?.retainerId
          ? await r.db.prepare("SELECT * FROM partner_retainers WHERE id = ? AND org_id = ?").bind(saved.retainerId, r.aff.org_id).first<RetainerRow>()
          : null;
        if (!original) {
          return c.json({ error: { code: "idempotency_in_progress", message: "A retainer with this Idempotency-Key is still being set up. Retry shortly." } }, 409);
        }
        c.header("Idempotent-Replayed", "true");
        return c.json({ data: toApi(original) }, 201);
      }
    }
    const releaseKey = async () => {
      if (scopeKey) await r.db.prepare("DELETE FROM operation_idempotency WHERE scope_key = ?").bind(scopeKey).run().catch(() => {});
    };
    if (r.aff.status !== "active") {
      await releaseKey();
      return c.json({ error: { code: "affiliate_not_active", message: "Retainers can be set up for active partners only. Approve or reactivate the partner first (PATCH /v1/affiliates/{id})." } }, 409);
    }

    const active = await r.db
      .prepare("SELECT COUNT(*) AS n FROM partner_retainers WHERE org_id = ? AND status = 'active'")
      .bind(r.aff.org_id)
      .first<{ n: number }>();
    if ((active?.n ?? 0) >= MAX_ACTIVE_RETAINERS_PER_ORG) {
      await releaseKey();
      return c.json(
        { error: { code: "limit_reached", message: `A workspace can have up to ${MAX_ACTIVE_RETAINERS_PER_ORG} active retainers. Cancel one that's no longer needed first.` } },
        409,
      );
    }
    const id = createId("rtnr", now);
    try {
      await r.db
        .prepare(
          `INSERT INTO partner_retainers (id, org_id, program_id, affiliate_id, amount_minor, currency, interval_months, total_payments, payments_made, next_due_at, status, memo, created_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'active', ?, ?, ?)`,
        )
        .bind(id, r.aff.org_id, r.aff.program_id, r.aff.id, amountMinor, r.aff.currency, intervalMonths, payments, startAt, memo, r.ctx.actorId ?? null, now)
        .run();
    } catch (err) {
      await releaseKey();
      throw err;
    }
    if (scopeKey) {
      await r.db
        .prepare("UPDATE operation_idempotency SET response_json = ? WHERE scope_key = ?")
        .bind(JSON.stringify({ __state: "done", requestHash, retainerId: id }), scopeKey)
        .run()
        .catch(() => {});
    }
    await r.service
      .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "retainer.created", "affiliate", r.aff.id, { retainerId: id, amountMinor, payments, intervalMonths })
      .catch(() => {});
    // A retainer that starts now pays its first instalment right away.
    if (startAt <= now) await runRetainerPayments(r.db, r.service, now).catch(() => null);
    const row = (await r.db.prepare("SELECT * FROM partner_retainers WHERE id = ?").bind(id).first<RetainerRow>())!;
    return c.json({ data: toApi(row) }, 201);
  });

  app.post("/v1/affiliates/:id/retainers/:rid/cancel", async (c) => {
    const r = await loadPartner(c);
    if ("error" in r) return r.error;
    const res = await r.db
      .prepare("UPDATE partner_retainers SET status = 'canceled' WHERE id = ? AND affiliate_id = ? AND org_id = ? AND status = 'active'")
      .bind(c.req.param("rid"), r.aff.id, r.aff.org_id)
      .run();
    if (!res.meta?.changes) return c.json({ error: { code: "not_found", message: "This partner has no active retainer with that id (it may have ended or been canceled). List them with GET /v1/affiliates/{id}/retainers." } }, 404);
    await r.service
      .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "retainer.canceled", "affiliate", r.aff.id, { retainerId: c.req.param("rid") })
      .catch(() => {});
    return c.json({ ok: true });
  });

  app.get("/portal/api/retainers", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const rows = (
      await db
        .prepare("SELECT * FROM partner_retainers WHERE affiliate_id = ? AND org_id = ? AND (status = 'active' OR created_at > ?) ORDER BY created_at DESC LIMIT 20")
        .bind(auth.affiliate.id, auth.affiliate.org_id, Date.now() - 400 * 86_400_000)
        .all<RetainerRow>()
    ).results;
    return c.json({ data: rows.map(toApi) });
  });
}
