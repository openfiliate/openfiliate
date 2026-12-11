import type { Hono } from "hono";
import {
  EVENT_STREAM_DO_PATH,
  EVENT_STREAM_LIMITS,
  EVENT_STREAM_READ_PERMISSIONS,
  eventStreamAllows,
  formatSseFrame,
  normalizeLastEventId,
  parseEventTypeFilter,
  type EventStreamReadPermission,
} from "@openfiliate/core";
import { hasActorPermission, type AuthenticatedActor } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import { validationErrorBody } from "./validation.js";

/**
 * Re-authenticates the request that opened a stream: the same credential, still valid (not
 * revoked, expired, removed or logged out). Returns the current actor, null when the credential no
 * longer authenticates, or throws on a transient failure (the stream then stays open).
 */
export type EventStreamRevalidator = (req: Request) => Promise<AuthenticatedActor | null>;

export interface EventStreamRouteHelpers extends Pick<ExtendedRouteHelpers, "initRequest" | "getAuthenticatedActor"> {
  revalidateCredential?: EventStreamRevalidator;
}

/** The read permissions (beyond programs:read) a credential holds, which decide the event families it gets. */
export function eventStreamPermissionsOf(actor: AuthenticatedActor | undefined): EventStreamReadPermission[] {
  if (!actor) return [];
  return EVENT_STREAM_READ_PERMISSIONS.filter((p) => hasActorPermission(actor, p));
}

/**
 * A stored webhook delivery as a credential may see it: the row (status, attempt, timing) always,
 * the event body and the receiver's reply only for event types the credential may read, the same
 * rule as the event stream.
 */
export function redactWebhookDeliveryRow<T extends { event_type?: unknown }>(
  row: T,
  perms: readonly string[],
): T & { payload_redacted?: true } {
  if (eventStreamAllows(String(row.event_type ?? ""), perms)) return row;
  return { ...row, payload_json: null, response_snippet: null, payload_redacted: true };
}

/**
 * GET /v1/events/stream — live outbound events as Server-Sent Events (what `openfiliate webhooks
 * listen` uses). Each event is the exact JSON body a webhook endpoint receives (same id, type and
 * shape), sent as `id: <event id>` + `data: <body>`. The `/v1/*` middleware has already
 * authenticated the caller (secret key, OAuth token or console session) and checked the same
 * permission as `GET /v1/webhooks/deliveries`, which returns the same payloads.
 *
 * Scope: the caller's workspace and mode only; a key limited to one program only ever gets that
 * program's events. `?programId=` narrows an org-wide credential to one program, `?types=` filters
 * by event type (`conversion.created,commission.*`). `Last-Event-ID` (header, or `?lastEventId=`)
 * resumes after a reconnect while the event is still buffered (5 minutes, 500 events).
 *
 * Connecting needs programs:read; each event family also needs its own read permission
 * (see eventStreamPermissionsFor: affiliate.* / deal.* / campaign events: affiliates:read,
 * conversion.*: affiliates:read + conversions:read, commission.*: conversions:read + ledger:read,
 * payout.*: ledger:read, anything else: all three), computed once at connect
 * from the credential. The credential is checked again every minute and the stream ends
 * (`event: revoked`) once it is revoked, expired or its member removed.
 */
export function registerEventStreamRoutes(app: Hono, helpers: EventStreamRouteHelpers): void {
  const { initRequest, getAuthenticatedActor, revalidateCredential } = helpers;

  app.get("/v1/events/stream", async (c) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const requestedProgramId = c.req.query("programId")?.trim() || null;
    if (ctx.restrictedProgramId && requestedProgramId && requestedProgramId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "This credential is limited to another program." } }, 403);
    }
    const programId = ctx.restrictedProgramId ?? requestedProgramId;
    if (programId) {
      const prog = await db
        .prepare("SELECT id FROM programs WHERE id = ? AND org_id = ? LIMIT 1")
        .bind(programId, ctx.orgId)
        .first<{ id: string }>()
        .catch(() => null);
      if (!prog) {
        return c.json({ error: { code: "program_not_found", message: "No program with this id in this workspace. Get program ids from GET /v1/programs." } }, 404);
      }
    }
    const filter = parseEventTypeFilter(c.req.query("types"));
    if (!filter.ok) return c.json(validationErrorBody([{ field: "types", message: filter.message }]), 400);
    const rawLastEventId = c.req.header("Last-Event-ID") ?? c.req.query("lastEventId") ?? "";
    const lastEventId = normalizeLastEventId(rawLastEventId);
    if (rawLastEventId.trim() && !lastEventId) {
      return c.json(validationErrorBody([{ field: "Last-Event-ID", message: "Last-Event-ID must be an event id (evt_…) from this stream" }]), 400);
    }

    // Only the API builds this request: the scope comes from the authenticated credential, never
    // from the caller's own headers.
    const actor = getAuthenticatedActor?.(c.req.raw);
    const perms = eventStreamPermissionsOf(actor);
    // OAuth tokens are grouped by who authorized which app (a refresh mints a new token id), so the
    // per-credential cap can't be bypassed by refreshing.
    const credentialId = actor ? actor.streamCredentialKey || `${actor.actorType}:${actor.actorId}` : "";
    const doUrl = new URL(`https://live-stream.internal${EVENT_STREAM_DO_PATH}`);
    doUrl.searchParams.set("org", ctx.orgId);
    doUrl.searchParams.set("env", ctx.envMode === "test" ? "test" : "live");
    if (programId) doUrl.searchParams.set("program", programId);
    if (filter.patterns) doUrl.searchParams.set("types", filter.patterns.join(","));
    if (lastEventId) doUrl.searchParams.set("lastEventId", lastEventId);
    doUrl.searchParams.set("perms", perms.join(","));
    if (credentialId) doUrl.searchParams.set("cred", credentialId);

    const liveDo = service.getLiveDO(ctx.orgId);
    let upstream: Response;
    try {
      upstream = await liveDo.fetch(new Request(doUrl.toString(), { method: "GET" }));
    } catch {
      return c.json({ error: { code: "stream_unavailable", message: "The event stream is not available right now. Retry shortly, or poll GET /v1/webhooks/deliveries." } }, 503);
    }
    // Re-wrap so later middleware can add headers (a binding's response headers are immutable),
    // without buffering the body.
    const headers = new Headers(upstream.headers);
    const isStream = (headers.get("Content-Type") ?? "").startsWith("text/event-stream");
    if (isStream) {
      headers.set("Cache-Control", "no-cache, no-transform");
      headers.set("X-Accel-Buffering", "no");
      headers.delete("Content-Length");
    }
    if (!isStream || !upstream.body || !actor || !revalidateCredential) {
      return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers });
    }

    // Pass the stream through, checking the credential again every minute: once it no longer
    // authenticates (or lost a read permission the stream relies on), the stream ends.
    const streamId = headers.get("X-OpenFiliate-Stream-Id") ?? "";
    const reader = upstream.body.getReader();
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const writer = writable.getWriter();
    const originalReq = c.req.raw;
    let finished = false;
    const finish = async (revokedReason: string | null) => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      if (revokedReason) {
        await writer
          .write(new TextEncoder().encode(formatSseFrame({ event: "revoked", data: JSON.stringify({ reason: revokedReason }) })))
          .catch(() => {});
        try {
          const stub = liveDo as unknown as { closeEventStreams?: (o: { streamId: string; reason: string }) => Promise<unknown> | unknown };
          if (streamId && typeof stub.closeEventStreams === "function") await stub.closeEventStreams({ streamId, reason: revokedReason });
        } catch {
          // The upstream read below is cancelled anyway, which frees the slot on the next write.
        }
      }
      await reader.cancel().catch(() => {});
      await writer.close().catch(() => {});
    };
    const timer = setInterval(() => {
      void (async () => {
        let current: AuthenticatedActor | null;
        try {
          current = await revalidateCredential(originalReq);
        } catch {
          return; // transient: check again next time
        }
        if (finished) return;
        if (!current || current.actorId !== actor.actorId || current.orgId !== actor.orgId) {
          await finish("credential_revoked");
          return;
        }
        const nowPerms = eventStreamPermissionsOf(current);
        if (perms.some((p) => !nowPerms.includes(p))) await finish("permissions_changed");
      })();
    }, EVENT_STREAM_LIMITS.revalidateMs);
    const pump = (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done || finished) break;
          await writer.write(value);
        }
      } catch {
        // client went away or upstream ended
      }
      await finish(null);
    })();
    try {
      c.executionCtx.waitUntil(pump);
    } catch {
      // No execution context (tests): the pump runs on its own.
    }
    return new Response(readable, { status: upstream.status, statusText: upstream.statusText, headers });
  });
}
