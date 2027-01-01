import { DurableObject } from "cloudflare:workers";
import {
  EVENT_STREAM_DO_PATH,
  EVENT_STREAM_LIMITS,
  eventStreamAllows,
  eventTypeMatches,
  formatSseFrame,
  LIVE_FEED_PERMISSIONS_HEADER,
  normalizeLastEventId,
  parseEventStreamPermissions,
  parseEventTypeFilter,
  type EventStreamReadPermission,
  type StreamEventRecord,
} from "@openfiliate/core";
import { type StoragePurgeResult, wipeDurableObjectStorage } from "./storage-purge.js";

interface StreamSubscriber {
  id: string;
  orgId: string;
  envMode: "live" | "test";
  /** null: every program (an org-wide credential that did not ask for one). */
  programId: string | null;
  patterns: string[] | null;
  /** Read permissions of the credential, computed once at connect (decides which event types it gets). */
  perms: EventStreamReadPermission[];
  /** The credential behind the stream (API key id, OAuth token id or signed-in user id). */
  credentialId: string;
  writer: WritableStreamDefaultWriter<Uint8Array>;
  keepAlive: ReturnType<typeof setInterval> | null;
  deadline: ReturnType<typeof setTimeout> | null;
  /** Writes queued and not yet taken by the reader, and since when the queue has not drained. */
  pendingWrites: number;
  pendingSince: number | null;
  closed: boolean;
}

type EventStreamLimits = { -readonly [K in keyof typeof EVENT_STREAM_LIMITS]: number };

export interface LiveFeedEvent {
  id: string;
  type:
    | "click.recorded"
    | "coupon.redeemed"
    | "customer.trial_started"
    | "conversion.created"
    | "conversion.flagged"
    | "conversion.refunded"
    | "conversion.reinstated"
    | "commission.approved"
    | "commission.manual_granted"
    | "affiliate.applied"
    | "affiliate.joined"
    | "affiliate.left"
    | "deal.registered"
    | "creator.deliverable_approved"
    | "creator.deliverable_rejected"
    | "creator.deliverable_revision_requested"
    | "payout.withdrawal_requested"
    | "campaign.application_resubmitted"
    | "payout.completed"
    | "payout.item_failed"
    | "domain.active";
  envMode: "live" | "test";
  programId?: string;
  timestamp: number;
  summary: string;
  payload: Record<string, string | number | boolean | null>;
}

/**
 * WebSocket Hibernation Durable Object powering:
 * 1. The 5-Minute Onboarding Wizard "Listening for your first test click/coupon/conversion..." verifier
 * 2. Real-time Merchant Overview conversion celebration stream
 * Consumes 0ms compute while idle between events!
 */
export class LiveStreamDO<TEnv = Record<string, unknown>> extends DurableObject<TEnv> {
  /**
   * Open `GET /v1/events/stream` connections (Server-Sent Events). SSE responses cannot hibernate
   * like the WebSockets above, so the object stays in memory while a stream is open; streams end
   * after `maxDurationMs` and the client reconnects with Last-Event-ID.
   */
  private readonly streams = new Map<string, StreamSubscriber>();
  /** Overridable in tests. */
  protected streamLimits: EventStreamLimits = { ...EVENT_STREAM_LIMITS };
  private readonly encoder = new TextEncoder();
  /**
   * When an event stream was last open. Event bodies are only kept for replay while a stream was
   * open within the replay window, and never longer than the window (an alarm purges them), so the
   * object does not hold partner data for workspaces nobody is listening to.
   */
  private lastSubscriberSeenAt = 0;
  private purgeAlarmArmed = false;
  private purgeAlarmAt = 0;
  /** Set once `purgeOrg()` wiped the storage (workspace deleted). */
  private purged = false;
  /**
   * How long the console feed's recent events (partner names, amounts) are kept: at most a day,
   * purged by the alarm even when no new event arrives. Overridable in tests.
   */
  protected recentEventsMaxAgeMs = 24 * 60 * 60 * 1000;
  /**
   * A console feed socket ends after this long; the console reconnects and its access is checked again.
   * So someone who was removed, signed out or lost a role doesn't keep an open feed. Overridable in tests.
   */
  protected liveSocketMaxAgeMs = 10 * 60 * 1000;
  /** Open console feeds per workspace; the oldest ends when one more opens. Overridable in tests. */
  protected maxLiveSockets = 100;

  constructor(ctx: DurableObjectState, env: TEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS recent_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_json TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
      `);
      // Outbound webhook envelopes kept briefly so a reconnecting event stream can resume.
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS stream_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          event_id TEXT NOT NULL,
          org_id TEXT NOT NULL,
          env_mode TEXT NOT NULL,
          program_id TEXT NOT NULL,
          event_type TEXT NOT NULL,
          body TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_stream_events_event_id ON stream_events (event_id);
        CREATE TABLE IF NOT EXISTS stream_meta (
          key TEXT PRIMARY KEY,
          value INTEGER NOT NULL
        );
      `);
      const seen = this.ctx.storage.sql
        .exec<{ value: number }>("SELECT value FROM stream_meta WHERE key = 'last_subscriber_seen_at'")
        .toArray()[0];
      this.lastSubscriberSeenAt = Number(seen?.value ?? 0) || 0;
    });
  }

  private markSubscriberSeen(now = Date.now()): void {
    this.lastSubscriberSeenAt = now;
    try {
      this.ctx.storage.sql.exec(
        "INSERT INTO stream_meta (key, value) VALUES ('last_subscriber_seen_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        now,
      );
    } catch {
      // Best effort: the in-memory value still applies while the object is loaded.
    }
  }

  /** Deletes buffered event bodies older than the replay window (all of them with `all`). */
  purgeStreamEvents(all = false): void {
    if (all) {
      this.ctx.storage.sql.exec("DELETE FROM stream_events");
      return;
    }
    this.ctx.storage.sql.exec("DELETE FROM stream_events WHERE created_at < ?", Date.now() - this.streamLimits.replayWindowMs);
  }

  /**
   * Deletes every stored event body (the replay buffer and the console feed's recent events).
   * Called when a partner or customer is erased, and when the workspace is deleted; with
   * `closeStreams` (workspace deletion) it also ends every open stream and WebSocket and stops
   * buffering until someone connects again. Returns how many rows were deleted and streams closed.
   */
  purgeStoredEvents(opts: { closeStreams?: boolean; reason?: string } = {}): { purgedEvents: number; closedStreams: number } {
    let closedStreams = 0;
    if (opts.closeStreams) {
      const reason = String(opts.reason ?? "workspace_deleted").slice(0, 60);
      for (const sub of Array.from(this.streams.values())) {
        this.writeFrame(sub, formatSseFrame({ event: "revoked", data: JSON.stringify({ reason }) }));
        this.closeStream(sub, false);
        closedStreams++;
      }
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.close(1000, reason);
        } catch {
          // already closed
        }
      }
    }
    // Static statements so the schema checker can verify them.
    const count = (sql: string) => Number(this.ctx.storage.sql.exec<{ n: number }>(sql).toArray()[0]?.n ?? 0);
    const purgedEvents =
      count("SELECT COUNT(*) AS n FROM stream_events") + count("SELECT COUNT(*) AS n FROM recent_events");
    this.ctx.storage.sql.exec("DELETE FROM stream_events");
    this.ctx.storage.sql.exec("DELETE FROM recent_events");
    if (opts.closeStreams) {
      // Nobody is listening any more: nothing is buffered until a new stream opens.
      this.lastSubscriberSeenAt = 0;
      this.ctx.storage.sql.exec("DELETE FROM stream_meta WHERE key = 'last_subscriber_seen_at'");
    }
    return { purgedEvents, closedStreams };
  }

  /**
   * Workspace deletion: ends every open stream and WebSocket, then deletes this object's whole storage
   * and its alarm, and reports how many tables are left (0 = verified empty). Safe to repeat.
   */
  async purgeOrg(opts: { reason?: string } = {}): Promise<StoragePurgeResult & { closedStreams: number }> {
    let closedStreams = 0;
    try {
      closedStreams = this.purgeStoredEvents({ closeStreams: true, reason: opts.reason ?? "workspace_deleted" }).closedStreams;
    } catch {
      // Tables already wiped by an earlier call: the streams were closed then.
    }
    this.purged = true;
    this.purgeAlarmArmed = false;
    this.purgeAlarmAt = 0;
    this.lastSubscriberSeenAt = 0;
    return { ...(await wipeDurableObjectStorage(this.ctx.storage)), closedStreams };
  }

  /** Deletes console-feed events older than `recentEventsMaxAgeMs`. */
  purgeExpiredRecentEvents(now = Date.now()): void {
    this.ctx.storage.sql.exec("DELETE FROM recent_events WHERE created_at < ?", now - this.recentEventsMaxAgeMs);
  }

  override async alarm(): Promise<void> {
    this.purgeAlarmArmed = false;
    this.purgeAlarmAt = 0;
    // Wiped for a deleted workspace: nothing left to expire.
    if (this.purged) return;
    const now = Date.now();
    this.purgeStreamEvents();
    this.purgeExpiredRecentEvents(now);
    const left = this.ctx.storage.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM stream_events").toArray()[0];
    if (Number(left?.n ?? 0) > 0) await this.armPurgeAlarm();
    // Console-feed events are kept at most a day: wake again when the oldest one expires.
    const oldest = this.ctx.storage.sql.exec<{ t: number | null }>("SELECT MIN(created_at) AS t FROM recent_events").toArray()[0];
    const oldestAt = Number(oldest?.t ?? 0);
    if (oldestAt > 0) await this.armPurgeAlarm(Math.max(1_000, oldestAt + this.recentEventsMaxAgeMs - now + 1_000));
  }

  /** Arms the purge alarm `delayMs` from now unless one is already set to fire sooner. */
  private async armPurgeAlarm(delayMs = this.streamLimits.replayWindowMs + 1_000): Promise<void> {
    const at = Date.now() + delayMs;
    if (this.purgeAlarmArmed && this.purgeAlarmAt > 0 && this.purgeAlarmAt <= at) return;
    this.purgeAlarmArmed = true;
    try {
      const existing = await this.ctx.storage.getAlarm();
      if (existing != null && existing <= at) {
        this.purgeAlarmAt = existing;
        return;
      }
      await this.ctx.storage.setAlarm(at);
      this.purgeAlarmAt = at;
    } catch {
      this.purgeAlarmArmed = false;
      this.purgeAlarmAt = 0;
    }
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === EVENT_STREAM_DO_PATH) return this.openEventStream(url);
    const restrictedProgramId = request.headers.get("X-OpenFiliate-Restricted-Program")?.trim() || null;
    const requestedProgramId = url.searchParams.get("programId")?.trim() || null;
    const programId = restrictedProgramId ?? requestedProgramId ?? "all";
    const envFilter = url.searchParams.get("env");
    const envMode = envFilter === "test" || envFilter === "live" ? envFilter : undefined;
    // The credential's read permissions, set by the API from the authenticated caller. Missing
    // means none: each event type is only sent to a feed that may read it (like the event stream).
    const perms = parseEventStreamPermissions(request.headers.get(LIVE_FEED_PERMISSIONS_HEADER));

    const upgradeHeader = request.headers.get("Upgrade");
    if (!upgradeHeader || upgradeHeader.toLowerCase() !== "websocket") {
      // Allow HTTP polling fallback for environments without WS
      const recent = await this.getRecentEvents(25, programId, envMode, perms);
      return Response.json({ events: recent });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];

    const now = Date.now();
    const open = this.ctx.getWebSockets().map((ws) => ({ ws, until: this.liveSocketUntil(ws) }));
    for (const s of open) if (s.until <= now) this.endLiveSocket(s.ws);
    const current = open.filter((s) => s.until > now).sort((a, b) => a.until - b.until);
    for (const s of current.slice(0, Math.max(0, current.length - this.maxLiveSockets + 1))) this.endLiveSocket(s.ws);

    const tags = [programId, ...(envMode ? [`env:${envMode}`] : []), `perms:${perms.join(",")}`, `until:${now + this.liveSocketMaxAgeMs}`];
    this.ctx.acceptWebSocket(server, tags);
    // Push last 10 matching recent events immediately upon connect
    const recent = await this.getRecentEvents(10, programId, envMode, perms);
    server.send(JSON.stringify({ kind: "snapshot", events: recent }));

    return new Response(null, { status: 101, webSocket: client });
  }

  /** When a console feed socket must end (0 for one opened before this limit existed). */
  private liveSocketUntil(ws: WebSocket): number {
    const tag = this.ctx.getTags(ws).find((t) => t.startsWith("until:"));
    return Number(tag?.slice("until:".length)) || 0;
  }

  private endLiveSocket(ws: WebSocket): void {
    try {
      ws.close(1000, "reconnect");
    } catch {
      // already closed
    }
  }

  /**
   * Records one outbound webhook envelope and pushes it to every open event stream of the same
   * workspace, mode and program whose type filter matches. Returns how many streams received it.
   */
  async publishStreamEvent(event: StreamEventRecord): Promise<number> {
    if (!event || typeof event.id !== "string" || typeof event.body !== "string" || typeof event.orgId !== "string") return 0;
    if (event.envMode !== "live" && event.envMode !== "test") return 0;
    const now = Date.now();
    const programId = typeof event.programId === "string" ? event.programId : "";
    // Only buffer for replay while someone is (or was, within the window) listening.
    const listening = this.streams.size > 0;
    if (listening) this.lastSubscriberSeenAt = now;
    if (listening || now - this.lastSubscriberSeenAt <= this.streamLimits.replayWindowMs) {
      this.ctx.storage.sql.exec(
        "INSERT INTO stream_events (event_id, org_id, env_mode, program_id, event_type, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        event.id,
        event.orgId,
        event.envMode,
        programId,
        String(event.type),
        event.body,
        now,
      );
      this.ctx.storage.sql.exec(
        "DELETE FROM stream_events WHERE created_at < ? OR seq NOT IN (SELECT seq FROM stream_events ORDER BY seq DESC LIMIT ?)",
        now - this.streamLimits.replayWindowMs,
        this.streamLimits.replayMaxEvents,
      );
      void this.armPurgeAlarm();
    }
    let delivered = 0;
    const record = { ...event, programId };
    for (const sub of this.streams.values()) {
      if (!this.streamAccepts(sub, record)) continue;
      if (this.writeFrame(sub, formatSseFrame({ id: event.id, data: event.body }))) delivered++;
    }
    return delivered;
  }

  /** Number of open event streams (for tests and diagnostics). */
  openStreamCount(): number {
    return this.streams.size;
  }

  /**
   * Ends open streams: one stream by id, or every stream of a credential (when the API finds the
   * credential revoked). Returns how many were closed.
   */
  closeEventStreams(opts: { streamId?: string; credentialId?: string; reason?: string }): number {
    let closed = 0;
    for (const sub of Array.from(this.streams.values())) {
      if (opts.streamId ? sub.id !== opts.streamId : !opts.credentialId || sub.credentialId !== opts.credentialId) continue;
      this.writeFrame(sub, formatSseFrame({ event: "revoked", data: JSON.stringify({ reason: opts.reason ?? "credential_revoked" }) }));
      this.closeStream(sub, false);
      closed++;
    }
    return closed;
  }

  private streamAccepts(sub: StreamSubscriber, ev: { orgId: string; envMode: string; programId: string; type: string }): boolean {
    if (sub.closed) return false;
    // The object is already one per workspace; the org check is a second, independent guard.
    if (ev.orgId !== sub.orgId) return false;
    if (ev.envMode !== sub.envMode) return false;
    if (sub.programId !== null && ev.programId !== sub.programId) return false;
    // Event bodies hold partner, sale and payout details: only the families the credential may read.
    if (!eventStreamAllows(ev.type, sub.perms)) return false;
    return eventTypeMatches(ev.type, sub.patterns);
  }

  /** True when the reader has not taken queued frames for longer than the stall timeout. */
  private isStalled(sub: StreamSubscriber, now = Date.now()): boolean {
    return sub.pendingSince !== null && now - sub.pendingSince > this.streamLimits.stallTimeoutMs;
  }

  /** Queues one frame; drops the stream if the client went away, fell too far behind or stalled. */
  private writeFrame(sub: StreamSubscriber, frame: string): boolean {
    if (sub.closed) return false;
    const backlog = sub.writer.desiredSize;
    if ((backlog !== null && backlog < -this.streamLimits.maxBacklogFrames) || this.isStalled(sub)) {
      this.closeStream(sub, true);
      return false;
    }
    if (sub.pendingWrites === 0) sub.pendingSince = Date.now();
    sub.pendingWrites++;
    sub.writer.write(this.encoder.encode(frame)).then(
      () => {
        sub.pendingWrites = Math.max(0, sub.pendingWrites - 1);
        // Progress: the reader took a frame, so the stall clock restarts (or stops when drained).
        sub.pendingSince = sub.pendingWrites > 0 ? Date.now() : null;
      },
      () => this.closeStream(sub, false),
    );
    return true;
  }

  private closeStream(sub: StreamSubscriber, abort: boolean): void {
    if (sub.closed) return;
    sub.closed = true;
    if (sub.keepAlive) clearInterval(sub.keepAlive);
    if (sub.deadline) clearTimeout(sub.deadline);
    this.streams.delete(sub.id);
    this.markSubscriberSeen();
    const done = abort ? sub.writer.abort("stream_closed") : sub.writer.close();
    done.catch(() => {});
  }

  /**
   * Opens a Server-Sent Events stream. Only the API reaches this (through the Durable Object
   * binding, after authenticating the caller); the query carries the caller's resolved scope:
   * `org`, `env`, optional `program` (always set for a program-restricted credential), optional
   * `types` and `lastEventId`.
   */
  private openEventStream(url: URL): Response {
    const sp = url.searchParams;
    const orgId = sp.get("org")?.trim() || "";
    const env = sp.get("env");
    const programId = sp.get("program")?.trim() || null;
    const filter = parseEventTypeFilter(sp.get("types"));
    // Missing permissions mean none: only the API builds this request, from the credential.
    const perms = parseEventStreamPermissions(sp.get("perms"));
    const credentialId = sp.get("cred")?.trim().slice(0, 200) || "";
    const jsonError = (status: number, code: string, message: string, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify({ error: { code, message } }), {
        status,
        headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
      });
    if (!orgId || (env !== "live" && env !== "test")) {
      return jsonError(400, "invalid_stream_request", "The event stream request is missing its workspace or mode.");
    }
    if (!filter.ok) return jsonError(400, "validation_failed", filter.message);
    // Stalled readers do not hold a slot.
    const now = Date.now();
    for (const s of Array.from(this.streams.values())) if (this.isStalled(s, now)) this.closeStream(s, true);
    const openStreams = Array.from(this.streams.values()).filter((s) => !s.closed);
    if (openStreams.length >= this.streamLimits.maxConnectionsPerOrg) {
      return jsonError(
        429,
        "too_many_streams",
        `This workspace already has ${this.streamLimits.maxConnectionsPerOrg} open event streams. Close one (or wait for it to end) and try again.`,
        { "Retry-After": "30" },
      );
    }
    if (openStreams.filter((s) => s.envMode === env).length >= this.streamLimits.maxConnectionsPerMode) {
      return jsonError(
        429,
        "too_many_streams",
        `This workspace already has ${this.streamLimits.maxConnectionsPerMode} open ${env}-mode event streams. Close one (or wait for it to end) and try again.`,
        { "Retry-After": "30" },
      );
    }
    if (openStreams.filter((s) => s.credentialId === credentialId).length >= this.streamLimits.maxConnectionsPerCredential) {
      return jsonError(
        429,
        "too_many_streams",
        `This credential already has ${this.streamLimits.maxConnectionsPerCredential} open event streams. Close one (or wait for it to end) and try again.`,
        { "Retry-After": "30" },
      );
    }

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
    const sub: StreamSubscriber = {
      id: `sse_${crypto.randomUUID().replace(/-/g, "")}`,
      orgId,
      envMode: env,
      programId,
      patterns: filter.patterns,
      perms,
      credentialId,
      writer: writable.getWriter(),
      keepAlive: null,
      deadline: null,
      pendingWrites: 0,
      pendingSince: null,
      closed: false,
    };
    this.streams.set(sub.id, sub);
    this.markSubscriberSeen(now);

    // Resume: replay what this stream missed, if the given event is still in the buffer.
    const lastEventId = normalizeLastEventId(sp.get("lastEventId"));
    let replay: StreamEventRecord[] = [];
    let resumed = false;
    if (lastEventId) {
      const anchor = this.ctx.storage.sql
        .exec<{ seq: number }>("SELECT seq FROM stream_events WHERE event_id = ? AND org_id = ? ORDER BY seq DESC LIMIT 1", lastEventId, orgId)
        .toArray()[0];
      if (anchor) {
        resumed = true;
        const cutoff = Date.now() - this.streamLimits.replayWindowMs;
        replay = this.ctx.storage.sql
          .exec<{ event_id: string; org_id: string; env_mode: string; program_id: string; event_type: string; body: string; created_at: number }>(
            "SELECT event_id, org_id, env_mode, program_id, event_type, body, created_at FROM stream_events WHERE seq > ? AND org_id = ? AND created_at >= ? ORDER BY seq ASC LIMIT ?",
            anchor.seq,
            orgId,
            cutoff,
            this.streamLimits.replayMaxEvents,
          )
          .toArray()
          .map((r): StreamEventRecord => ({
            id: r.event_id,
            type: r.event_type,
            orgId: r.org_id,
            envMode: r.env_mode === "test" ? "test" : "live",
            programId: r.program_id,
            createdAt: r.created_at,
            body: r.body,
          }))
          .filter((r) => this.streamAccepts(sub, r));
      }
    }

    const maxDurationMs = this.streamLimits.maxDurationMs;
    this.writeFrame(
      sub,
      formatSseFrame({
        retry: this.streamLimits.retryMs,
        event: "ready",
        data: JSON.stringify({
          streamId: sub.id,
          envMode: env,
          programId,
          types: filter.patterns ?? ["*"],
          // Event families this credential may receive (others are left out of the stream).
          permissions: perms,
          resumed,
          // A Last-Event-ID that is no longer buffered: events in between may have been missed.
          ...(lastEventId && !resumed ? { replayUnavailable: true } : {}),
          replayed: replay.length,
          keepAliveSeconds: Math.round(this.streamLimits.keepAliveMs / 1000),
          maxDurationSeconds: Math.round(maxDurationMs / 1000),
        }),
      }),
    );
    for (const ev of replay) this.writeFrame(sub, formatSseFrame({ id: ev.id, data: ev.body }));

    sub.keepAlive = setInterval(() => {
      // Also the stall check: a reader that has not drained for the stall timeout is dropped here.
      this.writeFrame(sub, formatSseFrame({ comment: "keep-alive" }));
    }, Math.min(this.streamLimits.keepAliveMs, Math.max(1, this.streamLimits.stallTimeoutMs)));
    sub.deadline = setTimeout(() => {
      this.writeFrame(
        sub,
        formatSseFrame({ event: "reconnect", data: JSON.stringify({ reason: "max_duration", retryMs: this.streamLimits.retryMs }) }),
      );
      this.closeStream(sub, false);
    }, maxDurationMs);

    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
        "X-OpenFiliate-Stream-Id": sub.id,
      },
    });
  }

  async broadcastEvent(event: LiveFeedEvent): Promise<number> {
    const json = JSON.stringify(event);
    // Stored with the time it arrived (not the caller's timestamp), so the age limit can't be dodged.
    const storedAt = Date.now();
    this.ctx.storage.sql.exec(
      "INSERT INTO recent_events (event_json, created_at) VALUES (?, ?)",
      json,
      storedAt,
    );
    // Keep ring buffer bounded to last 100 events, none older than a day.
    this.ctx.storage.sql.exec(
      "DELETE FROM recent_events WHERE seq NOT IN (SELECT seq FROM recent_events ORDER BY seq DESC LIMIT 100)",
    );
    this.purgeExpiredRecentEvents(storedAt);
    await this.armPurgeAlarm(this.recentEventsMaxAgeMs + 1_000);

    const sockets = this.ctx.getWebSockets();
    const msg = JSON.stringify({ kind: "event", event });
    let delivered = 0;
    for (const ws of sockets) {
      const tags = this.ctx.getTags(ws);
      if (this.liveSocketUntil(ws) <= storedAt) {
        this.endLiveSocket(ws);
        continue;
      }
      const programMatch = tags.includes("all") || (Boolean(event.programId) && tags.includes(event.programId!));
      const envTag = tags.find((t) => t.startsWith("env:"));
      const envMatch = !envTag || envTag === `env:${event.envMode}`;
      // A socket without a permissions tag (opened before tags existed) gets nothing it can't prove access to.
      const permsTag = tags.find((t) => t.startsWith("perms:"));
      const permsMatch = eventStreamAllows(event.type, parseEventStreamPermissions(permsTag ? permsTag.slice("perms:".length) : ""));
      if (programMatch && envMatch && permsMatch) {
        try {
          ws.send(msg);
          delivered++;
        } catch {
          // Hibernated dead socket will be cleaned up automatically
        }
      }
    }
    return delivered;
  }

  async getRecentEvents(
    limit = 25,
    programId?: string,
    envMode?: "live" | "test",
    /** Read permissions of the viewer; omitted (internal callers) means no filter. */
    perms?: readonly string[],
  ): Promise<LiveFeedEvent[]> {
    const rows = this.ctx.storage.sql
      .exec<{ event_json: string }>(
        "SELECT event_json FROM recent_events WHERE created_at >= ? ORDER BY seq DESC LIMIT 100",
        Date.now() - this.recentEventsMaxAgeMs,
      )
      .toArray();
    const parsed = rows.map((r) => JSON.parse(r.event_json) as LiveFeedEvent);
    const filtered = parsed.filter((evt) => {
      if (programId && programId !== "all" && evt.programId !== programId) return false;
      if (envMode && evt.envMode !== envMode) return false;
      if (perms && !eventStreamAllows(evt.type, perms)) return false;
      return true;
    });
    return filtered.slice(0, Math.min(100, Math.max(1, limit)));
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (message === "ping") {
      ws.send("pong");
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const safeCode =
      code >= 1000 && code <= 4999 && code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015
        ? code
        : 1000;
    try {
      ws.close(safeCode, (reason ?? "").slice(0, 120));
    } catch {
      // ignore already-closed or abnormal-closure socket
    }
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    try {
      ws.close(1011, "websocket_error");
    } catch {
      // ignore already-closed socket
    }
  }
}
