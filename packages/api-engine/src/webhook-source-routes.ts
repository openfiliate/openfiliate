import { billingEventOutcome, billingEventReason } from "./billing-event-routes.js";
import type { Hono } from "hono";
import { createId, decryptStoredField, encryptField } from "@openfiliate/core";
import {
  applyFieldMapping,
  completeMapping,
  findWebhookSourcePreset,
  guessEventMeaning,
  readFirst,
  suggestFieldMapping,
  validateFieldMapping,
  validateSignatureScheme,
  verifyMappedSignature,
  WEBHOOK_SOURCE_PRESETS,
  type FieldMapping,
  type SignatureScheme,
} from "@openfiliate/integrations";
import { readBoundedRequestText, requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import { tenantContextForOrg } from "./tenant-context.js";

/**
 * "Any payment provider" webhook sources (no code on the merchant side):
 *   1. POST   /v1/webhook-sources                 create from a preset → receiving address
 *   2. POST   /v1/ingest/source/:token            the provider posts here; the first deliveries are captured
 *   3. GET    /v1/webhook-sources/:id/suggestion  mapping suggested from a captured delivery
 *   4. POST   /v1/webhook-sources/:id/preview     dry run of a mapping against a captured delivery
 *   5. PATCH  /v1/webhook-sources/:id             save the mapping and switch it on
 *   6. GET    /v1/webhook-sources/:id/deliveries  delivery log; POST …/replay re-runs a failed one
 */

type SourceRow = {
  id: string;
  org_id: string;
  program_id: string;
  name: string;
  preset: string;
  env_mode: "live" | "test";
  inbound_token: string;
  secret_enc: string;
  signature_json: string;
  delivery_id_header: string | null;
  mapping_json: string | null;
  status: "awaiting_sample" | "active" | "paused";
  last_event_at: number | null;
  created_at: number;
  updated_at: number;
};

const MAX_BODY = 524_288;
const FAILED_SIGNATURE_LOG_INTERVAL_MS = 5_000;
const MAX_STORED_PAYLOAD = 65_536;
const SAMPLE_RETENTION_MS = 7 * 86_400_000;

const parseJson = <T>(raw: string | null | undefined, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `src_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The saved mapping, completed with what the provider's preset covers today (older sources lack its newer fields). */
function sourceMapping(row: SourceRow): FieldMapping | null {
  const saved = parseJson<FieldMapping | null>(row.mapping_json, null);
  return saved ? completeMapping(saved, row.preset) : null;
}

function describeSource(row: SourceRow, origin: string) {
  return {
    id: row.id,
    programId: row.program_id,
    name: row.name,
    preset: row.preset,
    envMode: row.env_mode,
    status: row.status,
    ingestUrl: `${origin}/v1/ingest/source/${row.inbound_token}`,
    hasSecret: Boolean(row.secret_enc),
    signature: parseJson<SignatureScheme>(row.signature_json, { kind: "none" }),
    deliveryIdHeader: row.delivery_id_header,
    mapping: sourceMapping(row),
    lastEventAt: row.last_event_at,
    createdAt: row.created_at,
  };
}

const REPLAYABLE_OUTCOMES: ReadonlySet<string> = new Set(["captured", "not_valid", "not_credited"]);

export function registerWebhookSourceRoutes(app: Hono, helpers: Pick<ExtendedRouteHelpers, "initRequest">): void {
  const { initRequest } = helpers;

  type SourceCtx = { orgId: string; restrictedProgramId?: string | null; actorType?: string; envMode?: string };

  /** An API key works in its own mode only (a sandbox key never sees or sets up live sources); console sessions see both. */
  const keyEnvMode = (ctx: SourceCtx): "live" | "test" | "" => (ctx.actorType === "api_key" ? (ctx.envMode === "test" ? "test" : "live") : "");

  const envModeMismatch = (mode: string) => ({
    error: {
      code: "env_mode_mismatch",
      message: `This API key works in ${mode} mode, so it can only manage ${mode} webhook sources. Use a ${mode === "test" ? "live" : "test"} key or the console for the other mode.`,
    },
  });

  /** A source of the caller's workspace, and of its program when the credential is program-restricted. */
  async function loadOwnedSource(db: D1Database, ctx: SourceCtx, id: string) {
    const rp = ctx.restrictedProgramId ?? "";
    const env = keyEnvMode(ctx);
    return db
      .prepare("SELECT * FROM webhook_sources WHERE id = ? AND org_id = ? AND (? = '' OR program_id = ?) AND (? = '' OR env_mode = ?)")
      .bind(id, ctx.orgId, rp, rp, env, env)
      .first<SourceRow>();
  }

  async function logDelivery(
    db: D1Database,
    src: SourceRow,
    d: { signatureOk: boolean; eventName?: string | null; outcome: string; detail?: string | null; payload?: string | null; strength?: string | null },
  ) {
    const now = Date.now();
    // Failed signatures come from misconfiguration or from someone probing a leaked address. One entry
    // every few seconds is enough to debug a wrong secret and keeps a flood from turning into DB writes.
    if (!d.signatureOk) {
      const recent = await db
        .prepare("SELECT 1 AS hit FROM webhook_source_deliveries WHERE source_id = ? AND signature_ok = 0 AND received_at > ? LIMIT 1")
        .bind(src.id, now - FAILED_SIGNATURE_LOG_INTERVAL_MS)
        .first()
        .catch(() => null);
      if (recent) return;
    }
    await db
      .prepare(
        `INSERT INTO webhook_source_deliveries (id, org_id, source_id, received_at, signature_ok, event_name, outcome, detail, payload_json, signature_strength)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        createId("wsd", now),
        src.org_id,
        src.id,
        now,
        d.signatureOk ? 1 : 0,
        d.eventName ? d.eventName.slice(0, 120) : null,
        d.outcome,
        d.detail ? d.detail.slice(0, 500) : null,
        d.payload && d.payload.length <= MAX_STORED_PAYLOAD ? d.payload : null,
        d.strength ?? null,
      )
      .run()
      .catch(() => {});
    // Payloads can hold customer data: keep them only briefly, and keep the log itself bounded.
    // Housekeeping runs on about one write in ten (the log may briefly exceed 200 rows).
    if (Math.random() >= 0.1) return;
    await db
      .prepare("UPDATE webhook_source_deliveries SET payload_json = NULL WHERE source_id = ? AND received_at < ? AND payload_json IS NOT NULL")
      .bind(src.id, now - SAMPLE_RETENTION_MS)
      .run()
      .catch(() => {});
    await db
      .prepare(
        `DELETE FROM webhook_source_deliveries WHERE source_id = ? AND id NOT IN
         (SELECT id FROM webhook_source_deliveries WHERE source_id = ? ORDER BY received_at DESC LIMIT 200)`,
      )
      .bind(src.id, src.id)
      .run()
      .catch(() => {});
  }

  /** Runs a verified, parsed delivery through the mapping and books it. Shared by live ingest and replay. */
  async function processDelivery(
    c: { req: { raw: Request } },
    src: SourceRow,
    payload: unknown,
    meta: { webhookId: string; strength: "signed" | "shared_secret" | "unsigned" },
  ): Promise<{ outcome: string; detail?: string; eventName?: string; keepPayload: boolean; body: Record<string, unknown> }> {
    const mapping = sourceMapping(src);
    const presetEventPath = findWebhookSourcePreset(src.preset)?.mapping.eventType ?? "type";
    const sniffedEvent = String(readFirst(payload, mapping?.eventType ?? presetEventPath) ?? "") || null;
    if (!mapping || src.status === "awaiting_sample") {
      return { outcome: "captured", eventName: sniffedEvent ?? undefined, keepPayload: true, body: { received: true, captured: true } };
    }
    const mapped = applyFieldMapping(payload, mapping, { webhookId: meta.webhookId });
    if (mapped.ok && "ignored" in mapped) {
      return { outcome: "ignored", eventName: mapped.eventName, keepPayload: false, body: { received: true, ignored: true } };
    }
    if (!mapped.ok) {
      // A mapping problem is the merchant's to fix: acknowledge (so the provider doesn't disable the
      // webhook), keep the payload so it can be replayed after the mapping is corrected.
      return {
        outcome: "not_valid",
        detail: `${mapped.field}: ${mapped.message}`,
        eventName: sniffedEvent ?? undefined,
        keepPayload: true,
        body: { received: true, accepted: false, field: mapped.field },
      };
    }
    const event = mapped.event as Record<string, unknown> & { envMode?: "live" | "test" };
    if (src.env_mode === "live" && event.envMode === "test") {
      return { outcome: "ignored", detail: "test event on a live source", eventName: sniffedEvent ?? undefined, keepPayload: false, body: { received: true, ignored: "test_event_on_live_source" } };
    }
    event.envMode = src.env_mode;
    // Without a provider signature anyone who learns the address could post events. Sales are held for
    // a person to approve; refunds and cancellations (which take commission back) aren't applied at all:
    // the brand applies them from Orders after checking the provider.
    if (meta.strength !== "signed" && event.kind !== "payment_succeeded") {
      return {
        outcome: "needs_review",
        detail: `${src.name}: the provider doesn't sign its webhooks, so refunds and cancellations aren't applied automatically. Apply it from Orders if it's genuine.`,
        eventName: sniffedEvent ?? undefined,
        keepPayload: true,
        body: { received: true, accepted: false, needsReview: true },
      };
    }
    if (meta.strength !== "signed" && event.kind === "payment_succeeded") {
      event.holdForReview = {
        ruleCode: meta.strength === "unsigned" ? "unsigned_webhook_source" : "shared_secret_webhook_source",
        detail: `${src.name}: the provider doesn't sign its webhooks, so a person approves each credit.`,
      };
    }
    const { ctx, db, ports, service } = await initRequest(c.req.raw);
    const srcCtx = await tenantContextForOrg(ports, c.req.raw, ctx, src.org_id);
    const result = (await service.ingestBillingEvent(db, srcCtx, src.program_id, event as never)) as {
      attributed?: boolean;
      duplicate?: boolean;
      reason?: string;
      kind?: string;
    };
    await db.prepare("UPDATE webhook_sources SET last_event_at = ? WHERE id = ?").bind(Date.now(), src.id).run().catch(() => {});
    const judged = billingEventOutcome(event as never, result);
    return {
      // A refused sale is listed as not credited, with the reason; refunds, disputes and status changes as applied.
      outcome: judged.outcome === "refused" ? "not_credited" : judged.outcome,
      detail: billingEventReason(event as never, result) ?? undefined,
      eventName: sniffedEvent ?? undefined,
      // Refused (plan or program paused) or named a partner nobody matched: it can be processed again.
      keepPayload: judged.keepEvent,
      body: { received: true, attributed: Boolean(result.attributed), duplicate: Boolean(result.duplicate) },
    };
  }

  // ---------------------------------------------------------------- public receiving address
  app.post("/v1/ingest/source/:token", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const src = await db
      .prepare("SELECT * FROM webhook_sources WHERE inbound_token = ? AND status != 'paused'")
      .bind(c.req.param("token"))
      .first<SourceRow>();
    if (!src) return c.json({ error: { code: "source_not_found", message: "Unknown or paused webhook source" } }, 404);
    const bodyRead = await readBoundedRequestText(c.req.raw, MAX_BODY);
    if (!bodyRead.ok) return c.json({ error: { code: "payload_too_large", message: "Webhook payload exceeds 512 KB" } }, 413);
    const rawBody = bodyRead.text;

    const scheme = parseJson<SignatureScheme>(src.signature_json, { kind: "none" });
    let secret = "";
    if (src.secret_enc) {
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
      secret =
        (await decryptStoredField(
          db,
          { table: "webhook_sources", column: "secret_enc", id: src.id, orgId: src.org_id },
          src.secret_enc,
          secretRes.secret,
        )) ?? "";
    }
    if (scheme.kind !== "none" && !secret) {
      await logDelivery(db, src, { signatureOk: false, outcome: "invalid_signature", detail: "No signing secret saved for this source" });
      return c.json({ error: { code: "invalid_signature", message: "This source has no signing secret saved" } }, 401);
    }
    const check = await verifyMappedSignature(scheme, rawBody, c.req.raw.headers, secret);
    if (!check.ok) {
      await logDelivery(db, src, { signatureOk: false, outcome: "invalid_signature", detail: check.reason });
      return c.json({ error: { code: "invalid_signature", message: check.reason } }, 401);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      await logDelivery(db, src, { signatureOk: true, outcome: "invalid_json", detail: "Body is not JSON" });
      return c.json({ error: { code: "invalid_json", message: "Webhook payload must be JSON" } }, 400);
    }
    const headerIdName = src.delivery_id_header || (scheme.kind === "standard_webhooks" ? "webhook-id" : "");
    const webhookId = (headerIdName ? c.req.header(headerIdName) : "") ?? "";
    const res = await processDelivery(c, src, payload, { webhookId, strength: check.strength });
    await logDelivery(db, src, {
      signatureOk: true,
      eventName: res.eventName,
      outcome: res.outcome,
      detail: res.detail,
      payload: res.keepPayload ? rawBody : null,
      strength: check.strength,
    });
    return c.json(res.body);
  });

  // ---------------------------------------------------------------- management
  app.get("/v1/webhook-sources/presets", (c) =>
    c.json({
      data: WEBHOOK_SOURCE_PRESETS.map((p) => ({
        id: p.id,
        name: p.name,
        docsUrl: p.docsUrl ?? null,
        signature: p.signature,
        deliveryIdHeader: p.deliveryIdHeader ?? null,
        eventMap: p.mapping.eventMap,
        checkoutHint: p.checkoutHint,
        metadataKey: p.metadataKey,
      })),
    }),
  );

  app.get("/v1/webhook-sources", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const rp = ctx.restrictedProgramId ?? "";
    const requested = c.req.query("programId") ?? "";
    if (rp && requested && requested !== rp) {
      return c.json({ error: { code: "forbidden_program_scope", message: "Credential is restricted to another program" } }, 403);
    }
    const programId = rp || requested;
    const env = keyEnvMode(ctx);
    const rows = (
      await db
        .prepare("SELECT * FROM webhook_sources WHERE org_id = ? AND (? = '' OR program_id = ?) AND (? = '' OR env_mode = ?) ORDER BY created_at ASC LIMIT 50")
        .bind(ctx.orgId, programId, programId, env, env)
        .all<SourceRow>()
    ).results;
    const origin = new URL(c.req.url).origin;
    return c.json({ data: rows.map((r) => describeSource(r, origin)) });
  });

  app.post("/v1/webhook-sources", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => ({}))) as {
      programId?: string;
      name?: string;
      preset?: string;
      envMode?: "live" | "test";
      secret?: string;
      signature?: SignatureScheme;
    };
    const programId = String(body.programId ?? ctx.restrictedProgramId ?? "");
    if (ctx.restrictedProgramId && programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "Credential is restricted to another program" } }, 403);
    }
    const keyEnv = keyEnvMode(ctx);
    if (keyEnv && body.envMode !== undefined && body.envMode !== keyEnv) return c.json(envModeMismatch(keyEnv), 403);
    const prog = await db.prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?").bind(programId, ctx.orgId).first();
    if (!prog) return c.json({ error: { code: "program_not_found", message: "Program not found in this workspace" } }, 404);
    const preset = findWebhookSourcePreset(body.preset) ?? findWebhookSourcePreset("other")!;
    const signature = body.signature ?? preset.signature;
    const sigErr = validateSignatureScheme(signature);
    if (sigErr) return c.json({ error: { code: "invalid_signature_scheme", message: sigErr } }, 400);
    const count = await db.prepare("SELECT COUNT(*) AS n FROM webhook_sources WHERE org_id = ?").bind(ctx.orgId).first<{ n: number }>();
    if ((count?.n ?? 0) >= 20) return c.json({ error: { code: "limit_reached", message: "A workspace can have up to 20 webhook sources" } }, 409);

    let secretEnc = "";
    if (typeof body.secret === "string" && body.secret.trim()) {
      const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
      if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
      secretEnc = await encryptField(body.secret.trim().slice(0, 512), secretRes.secret, { orgId: ctx.orgId, purpose: "webhook_sources.secret_enc" });
    }
    const now = Date.now();
    const row: SourceRow = {
      id: createId("whs", now),
      org_id: ctx.orgId,
      program_id: programId,
      name: (body.name ?? preset.name).toString().trim().slice(0, 80) || preset.name,
      preset: preset.id,
      env_mode: keyEnv || (body.envMode === "test" ? "test" : "live"),
      inbound_token: randomToken(),
      secret_enc: secretEnc,
      signature_json: JSON.stringify(signature),
      delivery_id_header: preset.deliveryIdHeader ?? null,
      mapping_json: null,
      status: "awaiting_sample",
      last_event_at: null,
      created_at: now,
      updated_at: now,
    };
    await db
      .prepare(
        `INSERT INTO webhook_sources (id, org_id, program_id, name, preset, env_mode, inbound_token, secret_enc, signature_json,
           delivery_id_header, mapping_json, status, last_event_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        row.id, row.org_id, row.program_id, row.name, row.preset, row.env_mode, row.inbound_token, row.secret_enc,
        row.signature_json, row.delivery_id_header, row.mapping_json, row.status, row.last_event_at, row.created_at, row.updated_at,
      )
      .run();
    return c.json({ data: { ...describeSource(row, new URL(c.req.url).origin), checkoutHint: preset.checkoutHint } }, 201);
  });

  app.patch("/v1/webhook-sources/:id", async (c) => {
    const { ctx, db, bindings } = await initRequest(c.req.raw);
    const src = await loadOwnedSource(db, ctx, c.req.param("id"));
    if (!src) return c.json({ error: { code: "not_found", message: "Webhook source not found" } }, 404);
    const body = (await c.req.json().catch(() => ({}))) as {
      name?: string;
      secret?: string;
      signature?: SignatureScheme;
      deliveryIdHeader?: string | null;
      mapping?: FieldMapping;
      status?: "active" | "paused" | "awaiting_sample";
      envMode?: "live" | "test";
    };
    const keyEnv = keyEnvMode(ctx);
    if (keyEnv && body.envMode !== undefined && body.envMode !== keyEnv) return c.json(envModeMismatch(keyEnv), 403);
    // A source's mode is fixed when it's created: switching would turn test deliveries (and their
    // replays) into live commissions. Create a new source for the other mode instead.
    if (body.envMode !== undefined && body.envMode !== (src.env_mode || "live")) {
      return c.json(
        { error: { code: "env_mode_locked", message: "A webhook source's mode can't be changed after it's created. Create a new source for the other mode." } },
        409,
      );
    }
    const next = { ...src };
    if (typeof body.name === "string" && body.name.trim()) next.name = body.name.trim().slice(0, 80);
    if (body.signature !== undefined) {
      const err = validateSignatureScheme(body.signature);
      if (err) return c.json({ error: { code: "invalid_signature_scheme", message: err } }, 400);
      next.signature_json = JSON.stringify(body.signature);
    }
    if (body.deliveryIdHeader !== undefined) {
      const h = (body.deliveryIdHeader ?? "").trim();
      if (h && !/^[A-Za-z0-9-]{1,64}$/.test(h)) return c.json({ error: { code: "invalid_input", message: "deliveryIdHeader must be a header name" } }, 400);
      next.delivery_id_header = h || null;
    }
    if (typeof body.secret === "string") {
      if (body.secret.trim()) {
        const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
        if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
        next.secret_enc = await encryptField(body.secret.trim().slice(0, 512), secretRes.secret, { orgId: src.org_id, purpose: "webhook_sources.secret_enc" });
      } else {
        next.secret_enc = "";
      }
    }
    if (body.mapping !== undefined) {
      const err = validateFieldMapping(body.mapping);
      if (err) return c.json({ error: { code: "invalid_mapping", message: err } }, 400);
      next.mapping_json = JSON.stringify(body.mapping);
    }
    if (body.status) {
      if (body.status === "active" && !next.mapping_json) {
        return c.json({ error: { code: "mapping_required", message: "Save a field mapping before switching the source on" } }, 409);
      }
      next.status = body.status;
    }
    if (parseJson<SignatureScheme>(next.signature_json, { kind: "none" }).kind !== "none" && !next.secret_enc && next.status === "active") {
      return c.json({ error: { code: "secret_required", message: "Paste the provider's webhook signing secret first" } }, 409);
    }
    next.updated_at = Date.now();
    await db
      .prepare(
        `UPDATE webhook_sources SET name = ?, env_mode = ?, signature_json = ?, delivery_id_header = ?, secret_enc = ?, mapping_json = ?,
           status = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
      )
      .bind(next.name, next.env_mode, next.signature_json, next.delivery_id_header, next.secret_enc, next.mapping_json, next.status, next.updated_at, src.id, ctx.orgId)
      .run();
    return c.json({ data: describeSource(next, new URL(c.req.url).origin) });
  });

  app.delete("/v1/webhook-sources/:id", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const src = await loadOwnedSource(db, ctx, c.req.param("id"));
    if (!src) return c.json({ error: { code: "not_found", message: "Webhook source not found" } }, 404);
    await db.prepare("DELETE FROM webhook_source_deliveries WHERE source_id = ? AND +org_id = ?").bind(src.id, ctx.orgId).run();
    await db.prepare("DELETE FROM webhook_sources WHERE id = ? AND org_id = ?").bind(src.id, ctx.orgId).run();
    return c.json({ deleted: true });
  });

  app.get("/v1/webhook-sources/:id/deliveries", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const src = await loadOwnedSource(db, ctx, c.req.param("id"));
    if (!src) return c.json({ error: { code: "not_found", message: "Webhook source not found" } }, 404);
    const limit = Math.min(100, Math.max(1, Number(c.req.query("limit") ?? 30) || 30));
    const rows = (
      await db
        .prepare(
          `SELECT id, received_at, signature_ok, event_name, outcome, detail, payload_json FROM webhook_source_deliveries
           WHERE source_id = ? AND org_id = ? ORDER BY received_at DESC LIMIT ?`,
        )
        .bind(src.id, ctx.orgId, limit)
        .all<{ id: string; received_at: number; signature_ok: number; event_name: string | null; outcome: string; detail: string | null; payload_json: string | null }>()
    ).results;
    return c.json({
      data: rows.map((r) => ({
        id: r.id,
        receivedAt: r.received_at,
        signatureOk: r.signature_ok === 1,
        eventName: r.event_name,
        outcome: r.outcome,
        detail: r.detail,
        payload: parseJson<unknown>(r.payload_json, null),
        canReplay: Boolean(r.payload_json) && REPLAYABLE_OUTCOMES.has(r.outcome),
      })),
    });
  });

  async function latestSample(db: D1Database, src: SourceRow, deliveryId?: string | null) {
    const row = deliveryId
      ? await db
          .prepare("SELECT payload_json FROM webhook_source_deliveries WHERE id = ? AND source_id = ? AND payload_json IS NOT NULL")
          .bind(deliveryId, src.id)
          .first<{ payload_json: string }>()
      : await db
          .prepare("SELECT payload_json FROM webhook_source_deliveries WHERE source_id = ? AND payload_json IS NOT NULL ORDER BY received_at DESC LIMIT 1")
          .bind(src.id)
          .first<{ payload_json: string }>();
    return row ? parseJson<unknown>(row.payload_json, null) : null;
  }

  app.get("/v1/webhook-sources/:id/suggestion", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const src = await loadOwnedSource(db, ctx, c.req.param("id"));
    if (!src) return c.json({ error: { code: "not_found", message: "Webhook source not found" } }, 404);
    const sample = await latestSample(db, src, c.req.query("deliveryId"));
    if (!sample) return c.json({ error: { code: "no_sample", message: "No delivery captured yet. Send a test webhook from your provider." } }, 404);
    const preset = findWebhookSourcePreset(src.preset);
    const guess = suggestFieldMapping(sample);
    const eventsSeen = (
      await db
        .prepare("SELECT DISTINCT event_name FROM webhook_source_deliveries WHERE source_id = ? AND event_name IS NOT NULL LIMIT 30")
        .bind(src.id)
        .all<{ event_name: string }>()
    ).results.map((r) => r.event_name);
    const eventType = preset?.mapping.eventType ?? guess.eventType ?? "type";
    const eventMap: Record<string, string> = { ...(preset?.mapping.eventMap ?? {}) };
    for (const name of eventsSeen) if (!(name in eventMap)) eventMap[name] = guessEventMeaning(name);
    const suggestion = { ...guess, ...preset?.mapping, eventType, eventMap, amountUnit: preset?.mapping.amountUnit ?? guess.amountUnit ?? "minor" };
    return c.json({ data: { suggestion, sample, eventsSeen } });
  });

  app.post("/v1/webhook-sources/:id/preview", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const src = await loadOwnedSource(db, ctx, c.req.param("id"));
    if (!src) return c.json({ error: { code: "not_found", message: "Webhook source not found" } }, 404);
    const body = (await c.req.json().catch(() => ({}))) as { mapping?: FieldMapping; deliveryId?: string };
    const mapping = body.mapping ?? sourceMapping(src);
    if (!mapping) return c.json({ error: { code: "mapping_required", message: "Send a mapping to preview" } }, 400);
    const err = validateFieldMapping(mapping);
    if (err) return c.json({ error: { code: "invalid_mapping", message: err } }, 400);
    const sample = await latestSample(db, src, body.deliveryId);
    if (!sample) return c.json({ error: { code: "no_sample", message: "No delivery captured yet" } }, 404);
    const r = applyFieldMapping(sample, mapping, { webhookId: "preview" });
    if (r.ok && "ignored" in r) return c.json({ data: { valid: true, ignored: true, eventName: r.eventName } });
    if (!r.ok) return c.json({ data: { valid: false, field: r.field, message: r.message } });
    const ev = r.event as Record<string, unknown>;
    return c.json({
      data: {
        valid: true,
        kind: ev.kind,
        envMode: src.env_mode,
        orderId: ev.externalOrderId ?? null,
        customerId: ev.customerExternalId ?? null,
        email: ev.buyerEmail ?? null,
        amountMinor: ev.grossAmountMinor ?? ev.refundAmountMinor ?? null,
        currency: ev.currency ?? ev.refundCurrency ?? null,
        clickId: ev.clickId ?? null,
        couponCode: ev.couponCode ?? null,
        referralHandle: ev.referralHandle ?? null,
      },
    });
  });

  app.post("/v1/webhook-sources/:id/replay", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const src = await loadOwnedSource(db, ctx, c.req.param("id"));
    if (!src) return c.json({ error: { code: "not_found", message: "Webhook source not found" } }, 404);
    if (src.status !== "active") return c.json({ error: { code: "source_not_active", message: "Switch the source on before replaying" } }, 409);
    const body = (await c.req.json().catch(() => ({}))) as { deliveryId?: string };
    const d = await db
      .prepare("SELECT id, signature_ok, payload_json, outcome, signature_strength FROM webhook_source_deliveries WHERE id = ? AND source_id = ? AND org_id = ?")
      .bind(String(body.deliveryId ?? ""), src.id, ctx.orgId)
      .first<{ id: string; signature_ok: number; payload_json: string | null; outcome: string; signature_strength: string | null }>();
    if (!d || !d.payload_json || !REPLAYABLE_OUTCOMES.has(d.outcome)) {
      return c.json({ error: { code: "not_replayable", message: "Only captured, not-valid or uncredited deliveries with a stored payload can be replayed" } }, 409);
    }
    const scheme = parseJson<SignatureScheme>(src.signature_json, { kind: "none" });
    // The signature was checked when the delivery arrived; its strength decides review, as for live events.
    const current = scheme.kind === "none" ? "unsigned" : scheme.kind === "shared_secret_header" ? "shared_secret" : "signed";
    // A delivery is only as trustworthy as the check it passed when it arrived (adding a secret later
    // doesn't make an old unsigned delivery signed); older rows without a record count as unsigned.
    const rank = { unsigned: 0, shared_secret: 1, signed: 2 } as const;
    const stored = (d.signature_strength ?? "unsigned") as keyof typeof rank;
    const strength = rank[stored] < rank[current] ? stored : current;
    if (strength === "signed" && d.signature_ok !== 1) return c.json({ error: { code: "not_replayable", message: "That delivery failed signature checks" } }, 409);
    const res = await processDelivery(c, src, parseJson<unknown>(d.payload_json, null), { webhookId: `replay_${d.id}`, strength });
    await db
      .prepare("UPDATE webhook_source_deliveries SET outcome = ?, detail = ?, payload_json = CASE WHEN ? = 1 THEN payload_json ELSE NULL END WHERE id = ?")
      .bind(res.outcome, res.detail ?? null, res.keepPayload ? 1 : 0, d.id)
      .run();
    return c.json({ data: { outcome: res.outcome, detail: res.detail ?? null } });
  });
}
