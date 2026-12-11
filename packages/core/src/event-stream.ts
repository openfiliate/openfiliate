/**
 * Live event stream (`GET /v1/events/stream`, Server-Sent Events): the same event envelopes that
 * webhook endpoints receive, pushed to a connected client (the CLI's `webhooks listen`) as they
 * happen. Shared by the API route (request validation) and the per-workspace live-stream Durable
 * Object (filtering, framing, limits).
 */

/** Path of the internal (binding-only) request the API sends the live-stream Durable Object to open a stream. */
export const EVENT_STREAM_DO_PATH = "/__of/events/stream";

/** Limits of the event stream. The Durable Object enforces them per workspace. */
export const EVENT_STREAM_LIMITS = {
  /** Open streams per workspace (all modes and programs together). */
  maxConnectionsPerOrg: 10,
  /** A comment line is sent this often so proxies and clients keep the connection open. */
  keepAliveMs: 25_000,
  /** A stream ends after this long with a `reconnect` event; clients reconnect with Last-Event-ID. */
  maxDurationMs: 30 * 60_000,
  /** Events are kept this long (and at most `replayMaxEvents`) so a reconnect can resume. */
  replayWindowMs: 5 * 60_000,
  replayMaxEvents: 500,
  /** Sent as the SSE `retry:` field: how long a client waits before reconnecting. */
  retryMs: 3_000,
  /** At most this many patterns in `?types=`. */
  maxTypePatterns: 30,
  /** A client this many frames behind is disconnected instead of buffering without bound. */
  maxBacklogFrames: 1_000,
  /** Open streams per credential (API key, OAuth token or signed-in user), inside the workspace cap. */
  maxConnectionsPerCredential: 3,
  /** Open streams per mode (live / test), inside the workspace cap, so one mode cannot use every slot. */
  maxConnectionsPerMode: 7,
  /** A stream whose queued writes have not drained for this long (a stalled reader) is dropped. */
  stallTimeoutMs: 60_000,
  /** The credential behind an open stream is checked again this often; the stream ends once it is revoked. */
  revalidateMs: 60_000,
} as const;

/** Read permissions that decide which event types a stream may carry (`programs:read` is needed to connect). */
export const EVENT_STREAM_READ_PERMISSIONS = ["affiliates:read", "conversions:read", "ledger:read"] as const;
export type EventStreamReadPermission = (typeof EVENT_STREAM_READ_PERMISSIONS)[number];

/**
 * The read permissions an event type needs on a stream (and to read a delivery's payload). Event
 * bodies carry partner emails (affiliate.*, deal prospects), sale and customer details
 * (conversion.*, commission.*) and amounts (payout.*), so each type needs every permission that
 * reading its body through the API needs: conversion.* bodies name the partner (email, display
 * name), so they need affiliates:read as well; coupon.redeemed names the customer; commission.*
 * is read through the ledger (GET /v1/commissions needs ledger:read) and can carry the sale.
 * A type not listed here needs every read permission (a workspace-level read).
 */
export function eventStreamPermissionsFor(type: string): readonly EventStreamReadPermission[] {
  const t = String(type);
  if (t === "coupon.redeemed") return ["affiliates:read", "conversions:read"];
  const family = t.split(".")[0] ?? "";
  switch (family) {
    case "affiliate":
    case "partner":
    case "deal":
    case "creator":
    case "campaign":
    case "coupon":
    // Console live feed only (never a webhook event): a click names the partner and link.
    case "click":
      return ["affiliates:read"];
    case "conversion":
      return ["affiliates:read", "conversions:read"];
    case "commission":
      return ["conversions:read", "ledger:read"];
    case "customer":
    case "refund":
      return ["conversions:read"];
    case "payout":
    case "balance":
      return ["ledger:read"];
    default:
      return EVENT_STREAM_READ_PERMISSIONS;
  }
}

/** True when a stream granted `granted` read permissions may carry an event of `type`. */
export function eventStreamAllows(type: string, granted: readonly string[]): boolean {
  return eventStreamPermissionsFor(type).every((p) => granted.includes(p));
}

/**
 * Header the API sets (overwriting anything the caller sent) on the console live feed's
 * (`/ws/live`) request to the Durable Object: the credential's read permissions, comma-separated.
 */
export const LIVE_FEED_PERMISSIONS_HEADER = "X-OpenFiliate-Live-Perms";

/** Parses the internal `perms` parameter (comma-separated read permissions); unknown entries are ignored. */
export function parseEventStreamPermissions(raw: string | null | undefined): EventStreamReadPermission[] {
  const set = new Set(String(raw ?? "").split(",").map((p) => p.trim()));
  return EVENT_STREAM_READ_PERMISSIONS.filter((p) => set.has(p));
}

const TYPE_PATTERN = /^[a-z0-9_]+(?:\.[a-z0-9_]+)*(?:\.\*)?$/;
const EVENT_ID_PATTERN = /^evt_[A-Za-z0-9_-]{1,64}$/;

/**
 * Parses `?types=conversion.created,commission.*`. Empty or `*` means every event (null).
 * Each pattern is an exact event type, `<prefix>.*` (every type under that prefix) or `*`.
 */
export function parseEventTypeFilter(raw: string | null | undefined): { ok: true; patterns: string[] | null } | { ok: false; message: string } {
  const parts = String(raw ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.includes("*")) return { ok: true, patterns: null };
  if (parts.length > EVENT_STREAM_LIMITS.maxTypePatterns) {
    return { ok: false, message: `types accepts at most ${EVENT_STREAM_LIMITS.maxTypePatterns} event types or patterns` };
  }
  for (const p of parts) {
    if (p.length > 100 || !TYPE_PATTERN.test(p)) {
      return { ok: false, message: `"${p.slice(0, 100)}" is not an event type or pattern; use names like conversion.created or commission.*` };
    }
  }
  return { ok: true, patterns: Array.from(new Set(parts)) };
}

/** True when `type` matches one of the patterns (null = every type). */
export function eventTypeMatches(type: string, patterns: readonly string[] | null | undefined): boolean {
  if (!patterns || patterns.length === 0) return true;
  for (const p of patterns) {
    if (p === "*" || p === type) return true;
    if (p.endsWith(".*") && type.startsWith(p.slice(0, -1))) return true;
  }
  return false;
}

/** A Last-Event-ID worth looking up (an event id this API issued), else null. */
export function normalizeLastEventId(raw: string | null | undefined): string | null {
  const v = String(raw ?? "").trim();
  return EVENT_ID_PATTERN.test(v) ? v : null;
}

/** One SSE frame. `data` must be a single line (JSON.stringify output is). */
export function formatSseFrame(frame: { id?: string; event?: string; data?: string; retry?: number; comment?: string }): string {
  let out = "";
  if (frame.comment !== undefined) out += `: ${frame.comment.replace(/[\r\n]+/g, " ")}\n`;
  if (frame.retry !== undefined) out += `retry: ${Math.max(0, Math.floor(frame.retry))}\n`;
  if (frame.id) out += `id: ${frame.id.replace(/[\r\n]+/g, "")}\n`;
  if (frame.event) out += `event: ${frame.event.replace(/[\r\n]+/g, "")}\n`;
  if (frame.data !== undefined) for (const line of frame.data.split(/\r?\n/)) out += `data: ${line}\n`;
  return `${out}\n`;
}

/** What the API publishes to the workspace's stream for each outbound event. */
export interface StreamEventRecord {
  id: string;
  type: string;
  orgId: string;
  envMode: "live" | "test";
  /** "" for workspace-level events. */
  programId: string;
  createdAt: number;
  /** The exact JSON body webhook endpoints receive. */
  body: string;
}
