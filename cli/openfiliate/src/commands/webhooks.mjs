/**
 * Webhook commands: endpoints (list/create/delete/rotate-secret/resume), server test pings,
 * deliveries/replay, and local development helpers:
 *
 * - `trigger <event> --forward-to URL` signs a sample event locally (same scheme as the engine)
 * - `listen --forward-to URL` streams events live from GET /v1/events/stream (Server-Sent Events)
 *   and re-sends each one signed with your secret (or a per-session secret); servers without the
 *   stream fall back to polling the deliveries API
 */
import fs from "node:fs";
import path from "node:path";
import { assertSecureUrl, resolveContext as resolveProfileContext } from "../config.mjs";
import { confirm, readJsonArg, requirePositional, sleep } from "../common.mjs";
import { apiError, authHeaders, buildUrl, isRedirect, redirectError, refreshAuth, request, requireAuth, rowsOf, userAgent } from "../http.mjs";
import { listFlag } from "../args.mjs";
import { parseEnvFile } from "../frameworks.mjs";
import { CliError, EXIT, maskSecret, usageError } from "../output.mjs";
import { buildEnvelope, deliveryHeaders, generateLocalSecret, WEBHOOK_EVENTS } from "../webhook-sign.mjs";
import { tableRows } from "./resources.mjs";

const enc = encodeURIComponent;

function readEnvSecret(cwd) {
  for (const name of [".env.local", ".env"]) {
    try {
      const vars = parseEnvFile(fs.readFileSync(path.join(cwd, name), "utf8"));
      if (vars.OPENFILIATE_WEBHOOK_SECRET && !/REPLACE_ME/.test(vars.OPENFILIATE_WEBHOOK_SECRET)) return { secret: vars.OPENFILIATE_WEBHOOK_SECRET, source: name };
    } catch {
      // not present
    }
  }
  return null;
}

/** --secret, then $OPENFILIATE_WEBHOOK_SECRET, then OPENFILIATE_WEBHOOK_SECRET in ./.env(.local). */
export function resolveWebhookSecret(c) {
  if (c.flags.secret) return { secret: String(c.flags.secret), source: "--secret" };
  if (c.io.env.OPENFILIATE_WEBHOOK_SECRET) return { secret: c.io.env.OPENFILIATE_WEBHOOK_SECRET, source: "OPENFILIATE_WEBHOOK_SECRET" };
  return readEnvSecret(c.io.cwd);
}

function formatFlag(c) {
  const f = String(c.flags.format || "openfiliate");
  if (f === "standard" || f === "standard_webhooks" || f === "standard-webhooks") return "standard_webhooks";
  if (f === "openfiliate") return "openfiliate";
  throw usageError(`Unknown --format "${f}"`, "Use openfiliate (default) or standard.");
}

function forwardUrl(c) {
  const raw = c.flags["forward-to"];
  if (!raw) return null;
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    throw usageError(`Invalid --forward-to URL: ${raw}`, "Example: --forward-to http://localhost:3000/api/openfiliate/webhook");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw usageError("--forward-to must be an http(s) URL");
  return u.toString();
}

/** POSTs one signed delivery and reports the result. */
export async function forwardEvent(c, url, { rawBody, secret, eventId, eventType, format }) {
  const headers = deliveryHeaders({ rawBody, secret, eventId, eventType, format, timestampSec: Math.floor(c.io.now() / 1000) });
  const t0 = c.io.now();
  let status = 0;
  let snippet = "";
  try {
    const res = await c.io.fetch(url, { method: "POST", headers, body: rawBody, redirect: "manual", signal: AbortSignal.timeout(10_000) });
    status = res.status;
    snippet = (await res.text()).slice(0, 300);
  } catch (err) {
    snippet = err && err.message ? err.message : "network error";
  }
  const ms = c.io.now() - t0;
  const ok = status >= 200 && status < 300;
  return { ok, status, ms, snippet, eventId, eventType, headers };
}

function printForward(c, r) {
  if (c.out.json) {
    c.out.data(JSON.stringify({ eventId: r.eventId, type: r.eventType, status: r.status, ok: r.ok, durationMs: r.ms, response: r.snippet }));
    return;
  }
  const p = c.out.paint;
  const s = r.ok ? p.green(r.status) : p.red(r.status || "ERR");
  c.out.data(`${s} ${r.eventType} ${p.dim(r.eventId)} ${p.dim(`${r.ms}ms`)}${r.ok ? "" : ` ${r.snippet}`}`);
}

async function trigger(c, ctx, eventArg) {
  const url = forwardUrl(c);
  if (!url) throw usageError("Missing --forward-to <url>", "Example: openfiliate webhooks trigger conversion.created --forward-to http://localhost:3000/api/openfiliate/webhook");
  const type = eventArg || "webhook.test";
  if (!WEBHOOK_EVENTS.includes(type) && !c.flags.force) {
    throw usageError(`Unknown event "${type}"`, "List them with `openfiliate webhooks events` (or pass --force to send it anyway).");
  }
  const resolved = resolveWebhookSecret(c);
  if (!resolved) {
    throw new CliError("No webhook signing secret to sign with", {
      exitCode: EXIT.USAGE,
      code: "missing_secret",
      hint: "Testing on this machine? Any secret works if your app uses the same one: set OPENFILIATE_WEBHOOK_SECRET=whsec_local_test in .env, restart your app and run this again. For a registered endpoint, pass --secret whsec_… (shown once when the endpoint was created; `openfiliate webhooks rotate-secret <id>` issues a new one), or set OPENFILIATE_WEBHOOK_SECRET in .env.",
    });
  }
  const data = await readJsonArg(c, c.flags.data);
  const envelope = buildEnvelope(type, { orgId: ctx && ctx.orgId, programId: (ctx && (c.flags.program || ctx.programId)) || undefined, envMode: ctx ? ctx.mode : "test", data, now: c.io.now() });
  const rawBody = JSON.stringify(envelope);
  const r = await forwardEvent(c, url, { rawBody, secret: resolved.secret, eventId: envelope.id, eventType: type, format: formatFlag(c) });
  if (!c.out.json) c.out.info(c.out.paintErr.dim(`Signed with the secret from ${resolved.source} → ${url}`));
  printForward(c, r);
  if (!r.ok) {
    throw new CliError(`Your endpoint answered ${r.status || "nothing"}`, {
      exitCode: EXIT.CHECK_FAILED,
      code: "forward_failed",
      hint:
        r.status === 401 || r.status === 400
          ? "Check that the endpoint verifies the raw request body with the same secret (OPENFILIATE_WEBHOOK_SECRET)."
          : r.status === 0
            ? "Is your server running and listening on that URL?"
            : "Check your server logs.",
    });
  }
  return EXIT.OK;
}

/** `--events a,b,commission.*` → patterns (null = every event). Exact names must be known events. */
function eventFilterFlag(c) {
  const parts = listFlag(c.flags, "events").flatMap((e) => String(e).split(",")).map((e) => e.trim()).filter(Boolean);
  if (!parts.length || parts.includes("*")) return null;
  for (const p of parts) {
    const prefix = p.endsWith(".*") ? p.slice(0, -1) : null;
    const known = prefix ? WEBHOOK_EVENTS.some((e) => e.startsWith(prefix)) : WEBHOOK_EVENTS.includes(p);
    if (!known && !c.flags.force) throw usageError(`Unknown event "${p}"`, "List them with `openfiliate webhooks events` (patterns like commission.* work too; --force sends the filter as is).");
  }
  return Array.from(new Set(parts));
}

export function eventMatches(type, patterns) {
  if (!patterns) return true;
  return patterns.some((p) => p === "*" || p === type || (p.endsWith(".*") && String(type).startsWith(p.slice(0, -1))));
}

/** Incremental Server-Sent Events parser: feed text chunks, get complete events back. */
export function createSseParser() {
  let buf = "";
  return (chunk) => {
    buf += chunk;
    const events = [];
    let m;
    while ((m = /\r?\n\r?\n/.exec(buf))) {
      const block = buf.slice(0, m.index);
      buf = buf.slice(m.index + m[0].length);
      const ev = { event: "message", data: [], id: undefined, comment: false };
      let hasField = false;
      for (const line of block.split(/\r?\n/)) {
        if (line.startsWith(":")) {
          ev.comment = true;
          continue;
        }
        const i = line.indexOf(":");
        const field = i === -1 ? line : line.slice(0, i);
        const value = i === -1 ? "" : line.slice(i + 1).replace(/^ /, "");
        hasField = true;
        if (field === "event") ev.event = value;
        else if (field === "data") ev.data.push(value);
        else if (field === "id") ev.id = value;
      }
      if (hasField) events.push({ event: ev.event, id: ev.id, data: ev.data.join("\n") });
    }
    return events;
  };
}

const STREAM_UNSUPPORTED = Symbol("stream_unsupported");

/** Opens GET /v1/events/stream. Returns the response, STREAM_UNSUPPORTED, or throws a CliError. */
async function openEventStream(c, ctx, { types, programId, lastEventId, signal, retried = false }) {
  requireAuth(ctx);
  const url = buildUrl(ctx, "/v1/events/stream", { types: types ? types.join(",") : undefined, programId });
  assertSecureUrl(url);
  if (ctx.auth.type === "oauth" && ctx.auth.expiresAt && ctx.auth.expiresAt - 60_000 < c.io.now()) await refreshAuth(c.io, ctx);
  const headers = { Accept: "text/event-stream", "Cache-Control": "no-cache", "User-Agent": userAgent(), ...authHeaders(ctx) };
  if (lastEventId) headers["Last-Event-ID"] = lastEventId;
  let res;
  try {
    res = await c.io.fetch(url, { method: "GET", headers, redirect: "manual", signal });
  } catch (err) {
    if (c.io.aborted?.()) return null;
    throw new CliError(`Could not reach ${new URL(url).host} (${err && err.message ? err.message : "network error"})`, { exitCode: EXIT.NETWORK, code: "network_error" });
  }
  if (res.status === 401 && ctx.auth.type === "oauth" && ctx.auth.refreshToken && !retried) {
    await res.body?.cancel().catch(() => {});
    await refreshAuth(c.io, ctx);
    return openEventStream(c, ctx, { types, programId, lastEventId, signal, retried: true });
  }
  if (isRedirect(res.status) || res.type === "opaqueredirect") throw redirectError(res, url);
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (res.ok && contentType.startsWith("text/event-stream")) return res;
  const text = await res.text().catch(() => "");
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // keep text
  }
  // Servers from before the stream existed answer 404 (no route) or something that is not a stream.
  if (res.status === 404 && !(body && body.error && body.error.code === "program_not_found")) return STREAM_UNSUPPORTED;
  if (res.ok || res.status === 405 || res.status === 501) return STREAM_UNSUPPORTED;
  throw apiError(res.status, body, "GET", "/v1/events/stream", res.headers);
}

/**
 * Streams events live from GET /v1/events/stream and forwards each one, signed with `secret`.
 * Reconnects with backoff (resuming with Last-Event-ID); returns STREAM_UNSUPPORTED when the
 * server has no stream, so the caller can fall back to polling.
 */
async function streamListen(c, ctx, { url, secret, secretSource, format, types, programId, maxEvents, printJson }) {
  const signal = c.io.abortSignal?.();
  const aborted = () => Boolean(c.io.aborted?.() || (signal && signal.aborted));
  let lastEventId = null;
  let attempt = 0;
  let connectedOnce = false;
  let forwarded = 0;
  while (!aborted() && forwarded < maxEvents) {
    let res;
    try {
      res = await openEventStream(c, ctx, { types, programId, lastEventId, signal });
    } catch (err) {
      const retryable = err instanceof CliError && (err.exitCode === EXIT.NETWORK || err.status === 429);
      if (!connectedOnce || !retryable) throw err;
      res = undefined;
    }
    if (res === null || aborted()) break;
    if (res === STREAM_UNSUPPORTED) {
      if (!connectedOnce) return STREAM_UNSUPPORTED;
      res = undefined;
    }
    if (res) {
      attempt = 0;
      let reconnectNow = false;
      const parse = createSseParser();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (!aborted() && forwarded < maxEvents && !reconnectNow) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const ev of parse(decoder.decode(value, { stream: true }))) {
            if (ev.event === "ready") {
              let info = {};
              try {
                info = JSON.parse(ev.data);
              } catch {
                info = {};
              }
              if (!connectedOnce) {
                const target = url ? ` → ${url}` : "";
                c.out.info(
                  `Ready! Streaming ${ctx.mode} events${types ? ` (${types.join(", ")})` : ""}${target}${url ? `, signed with ${secretSource}` : ""}. Ctrl+C to stop.`,
                );
              } else if (info.replayUnavailable) {
                c.out.warn("Reconnected, but events from the gap may have been missed; check `openfiliate webhooks deliveries`.");
              }
              connectedOnce = true;
              continue;
            }
            if (ev.event === "reconnect") {
              reconnectNow = true;
              break;
            }
            if (ev.event !== "message" || !ev.data) continue;
            if (ev.id) lastEventId = ev.id;
            let envelope = null;
            try {
              envelope = JSON.parse(ev.data);
            } catch {
              continue;
            }
            const eventType = (envelope && envelope.type) || "unknown";
            const eventId = (envelope && envelope.id) || ev.id || "unknown";
            if (!eventMatches(eventType, types)) continue;
            if (printJson) c.out.data(ev.data);
            if (url) {
              const r = await forwardEvent(c, url, { rawBody: ev.data, secret, eventId, eventType, format });
              if (printJson) {
                if (!r.ok) c.out.warn(`${r.status || "ERR"} ${eventType} ${eventId} ${r.snippet}`);
              } else printForward(c, r);
            } else if (!printJson) {
              c.out.data(`${eventType} ${eventId}`);
            }
            forwarded++;
            if (forwarded >= maxEvents) break;
          }
        }
      } catch (err) {
        if (!aborted()) c.out.warn(`Event stream interrupted (${err && err.message ? err.message : "connection lost"}); reconnecting.`);
      } finally {
        reader.cancel().catch(() => {});
      }
      if (reconnectNow) continue;
    }
    if (aborted() || forwarded >= maxEvents) break;
    const delay = Math.min(30_000, 1_000 * 2 ** attempt) + Math.floor(Math.random() * 250);
    attempt = Math.min(attempt + 1, 5);
    if (connectedOnce) c.out.warn(`Event stream disconnected; reconnecting in ${Math.round(delay / 1000)}s.`);
    await sleep(c.io, delay);
  }
  return EXIT.OK;
}

async function listen(c, ctx) {
  const url = forwardUrl(c);
  const printJson = Boolean(c.flags["print-json"]);
  if (!url && !printJson) {
    throw usageError("Missing --forward-to <url>", "Example: openfiliate webhooks listen --forward-to localhost:3000/api/openfiliate/webhook (or --print-json to only print events)");
  }
  let resolved = resolveWebhookSecret(c);
  if (!resolved && url) {
    resolved = { secret: generateLocalSecret(), source: "this session's secret" };
    c.out.warn(`Your webhook signing secret for this session (set it in your app while listening):\n  OPENFILIATE_WEBHOOK_SECRET=${resolved.secret}`);
  }
  const format = formatFlag(c);
  const types = eventFilterFlag(c);
  const programId = c.flags.program || ctx.programId || undefined;
  const maxEvents = Number(c.flags.limit) || Infinity;
  if (!c.flags.poll) {
    const r = await streamListen(c, ctx, { url, secret: resolved && resolved.secret, secretSource: resolved && resolved.source, format, types, programId, maxEvents, printJson });
    if (r !== STREAM_UNSUPPORTED) return r;
    c.out.warn("This server has no live event stream (GET /v1/events/stream); falling back to polling webhook deliveries.");
  }
  if (!url) throw usageError("Polling needs --forward-to <url>", "Example: openfiliate webhooks listen --poll --forward-to localhost:3000/api/openfiliate/webhook");
  return pollListen(c, ctx, { url, resolved, format, types, programId, maxEvents, printJson });
}

/** Older servers: polls the deliveries API and re-sends each new event (needs a registered endpoint). */
async function pollListen(c, ctx, { url, resolved, format, types, programId, maxEvents, printJson }) {
  const intervalMs = Math.max(1, Number(c.flags.interval) || 2) * 1000;
  const endpoints = rowsOf((await request(c.io, ctx, "GET", "/v1/webhooks")).body).filter((e) => e.status === "active" || !e.status);
  if (!endpoints.length) {
    c.out.warn(
      `No webhook endpoints are registered in ${ctx.mode} mode, so OpenFiliate records no deliveries to forward. Register your staging/tunnel URL first: openfiliate webhooks create --url https://<your-host>/api/openfiliate/webhook --${ctx.mode}`,
    );
  }
  const seen = new Set();
  const initial = rowsOf((await request(c.io, ctx, "GET", "/v1/webhooks/deliveries", { query: { programId, limit: 100 } })).body);
  for (const d of initial) seen.add(d.event_id || d.id);
  c.out.info(`Forwarding new ${ctx.mode} events to ${url} (polling every ${intervalMs / 1000}s, signed with ${resolved.source}). Ctrl+C to stop.`);
  let forwarded = 0;
  while (!c.io.aborted?.() && forwarded < maxEvents) {
    await sleep(c.io, intervalMs);
    if (c.io.aborted?.()) break;
    let rows;
    try {
      rows = rowsOf((await request(c.io, ctx, "GET", "/v1/webhooks/deliveries", { query: { programId, limit: 100 } })).body);
    } catch (err) {
      if (err instanceof CliError && err.exitCode === EXIT.NETWORK) {
        c.out.warn(`Polling failed (${err.message}); retrying.`);
        continue;
      }
      throw err;
    }
    for (const d of rows.slice().reverse()) {
      const key = d.event_id || d.id;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!eventMatches(d.event_type || "unknown", types)) continue;
      const rawBody = typeof d.payload_json === "string" ? d.payload_json : JSON.stringify(d.payload_json ?? d.payload ?? {});
      if (printJson) c.out.data(rawBody);
      const r = await forwardEvent(c, url, { rawBody, secret: resolved.secret, eventId: d.event_id || d.id, eventType: d.event_type || "unknown", format });
      if (printJson) {
        if (!r.ok) c.out.warn(`${r.status || "ERR"} ${r.eventType} ${r.eventId} ${r.snippet}`);
      } else printForward(c, r);
      forwarded++;
      if (forwarded >= maxEvents) break;
    }
  }
  return EXIT.OK;
}

/** Writes the secret to ./.env.local (or ./.env). Returns the file name written, or null. */
function writeSecretToEnv(c, secret, { replace = false } = {}) {
  const file = path.join(c.io.cwd, fs.existsSync(path.join(c.io.cwd, ".env.local")) ? ".env.local" : ".env");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    // new file
  }
  const vars = parseEnvFile(text);
  if (!replace && vars.OPENFILIATE_WEBHOOK_SECRET && !/REPLACE_ME/.test(vars.OPENFILIATE_WEBHOOK_SECRET)) {
    c.out.warn(`${path.basename(file)} already has OPENFILIATE_WEBHOOK_SECRET; left unchanged.`);
    return null;
  }
  const line = `OPENFILIATE_WEBHOOK_SECRET=${secret}`;
  const next = /^\s*(?:export\s+)?OPENFILIATE_WEBHOOK_SECRET\s*=.*$/m.test(text) && (replace || /OPENFILIATE_WEBHOOK_SECRET=.*REPLACE_ME.*/.test(text))
    ? text.replace(/^\s*(?:export\s+)?OPENFILIATE_WEBHOOK_SECRET\s*=.*$/m, line)
    : `${text}${text && !text.endsWith("\n") ? "\n" : ""}${line}\n`;
  fs.writeFileSync(file, next, { mode: 0o600 });
  c.out.success(`Signing secret saved to ${path.basename(file)} (OPENFILIATE_WEBHOOK_SECRET).`);
  return path.basename(file);
}

/** With --write-env (and confirmation), saves a new signing secret. Never throws after the API call succeeded. */
async function maybeWriteSecret(c, secret, opts) {
  if (!c.flags["write-env"]) return null;
  let ok = false;
  try {
    ok = await confirm(c, `Write OPENFILIATE_WEBHOOK_SECRET to .env in ${c.io.cwd}?`, { defaultYes: true });
  } catch (err) {
    c.out.warn(`${err.message}; the secret was not written.`);
    return null;
  }
  return ok ? writeSecretToEnv(c, secret, opts) : null;
}

/** JSON output masks the signing secret unless --show-secret is passed. */
function secretForJson(c, res, savedTo) {
  if (!res || typeof res !== "object") return res;
  const mask = (o) => {
    if (!o || typeof o !== "object" || Array.isArray(o)) return o;
    const copy = { ...o };
    for (const k of ["signingSecret", "secret"]) if (typeof copy[k] === "string" && copy[k]) copy[k] = maskSecret(copy[k]);
    return copy;
  };
  const out = c.flags["show-secret"] ? { ...res } : mask(res);
  if (!c.flags["show-secret"] && out.data && typeof out.data === "object") out.data = mask(out.data);
  if (savedTo) out.secretSavedTo = savedTo;
  else if (!c.flags["show-secret"]) c.out.warn("The signing secret is masked in JSON output and is shown only once. Use --write-env to save it, or --show-secret to print it.");
  return out;
}

/**
 * OpenFiliate itself sends a signed `webhook.test` to a registered endpoint (POST /v1/webhooks/{id}/test).
 * Without an id, the only active endpoint in the current mode is used.
 */
async function serverTest(c, ctx, endpointId, eventArg) {
  let id = endpointId;
  if (!id) {
    const endpoints = rowsOf((await request(c.io, ctx, "GET", "/v1/webhooks")).body).filter((e) => !e.status || e.status === "active" || e.status === "paused_failing");
    if (endpoints.length !== 1) {
      throw usageError(
        endpoints.length ? `There are ${endpoints.length} ${ctx.mode} webhook endpoints; say which one` : `No ${ctx.mode} webhook endpoint is registered`,
        endpoints.length
          ? `Pass --endpoint <id> (see \`openfiliate webhooks list\`), or --forward-to <url> to sign a sample locally.`
          : "Register one: openfiliate webhooks create --url https://<host>/api/openfiliate/webhook --write-env  (or test locally: --forward-to http://localhost:3000/…)",
      );
    }
    id = endpoints[0].id;
  }
  if (eventArg && eventArg !== "webhook.test" && !c.out.json) {
    c.out.info(c.out.paintErr.dim(`OpenFiliate's test delivery is always webhook.test; to send a sample ${eventArg}, add --forward-to <url>.`));
  }
  const res = (await request(c.io, ctx, "POST", `/v1/webhooks/${enc(id)}/test`, { body: {} })).body;
  const obj = res && res.data && !Array.isArray(res.data) ? res.data : res;
  const status = obj ? obj.httpStatus ?? obj.http_status ?? obj.responseStatus : undefined;
  const delivered = !obj || obj.status === undefined ? status === undefined || (status >= 200 && status < 300) : obj.status === "delivered" || obj.ok === true;
  if (c.out.json) c.out.printJson(res);
  else c.out[delivered ? "success" : "warn"](`OpenFiliate sent a signed webhook.test to ${id}${status !== undefined ? ` — your endpoint answered ${status}` : ""}.`);
  if (!delivered) {
    throw new CliError("Your endpoint did not accept the test event", {
      exitCode: EXIT.CHECK_FAILED,
      code: "webhook_test_failed",
      hint: "Check that it verifies OpenFiliate-Signature on the raw body with the endpoint's secret and answers 2xx. Details: openfiliate webhooks deliveries",
    });
  }
  return EXIT.OK;
}

export async function webhooks(c) {
  const sub = c.args._[1] || "list";
  if (sub === "events") {
    if (c.out.json) c.out.printJson({ data: WEBHOOK_EVENTS });
    else WEBHOOK_EVENTS.forEach((e) => c.out.data(e));
    return EXIT.OK;
  }
  // Here --url is the webhook endpoint URL, never the API base URL (use OPENFILIATE_API_URL or the
  // profile for that): otherwise `webhooks create --url https://your-app/hook` would send the
  // credential to the endpoint host.
  const resolveContext = (io, flags) => resolveProfileContext(io, { ...flags, url: undefined });
  if (sub === "trigger" && !c.flags["forward-to"]) return serverTest(c, resolveContext(c.io, c.flags), c.flags.endpoint, c.args._[2]);
  if (sub === "trigger" || (sub === "test" && c.flags["forward-to"])) {
    // Local signing needs no credentials; use the profile only for ids and mode when present.
    let ctx = null;
    try {
      ctx = resolveContext(c.io, c.flags);
    } catch {
      ctx = null;
    }
    return trigger(c, ctx, c.args._[2]);
  }
  const ctx = resolveContext(c.io, c.flags);
  switch (sub) {
    case "list":
    case "ls": {
      const query = { programId: c.flags["all-programs"] ? undefined : c.flags.program || undefined };
      const rows = rowsOf((await request(c.io, ctx, "GET", "/v1/webhooks", { query })).body);
      if (c.out.json) c.out.printJson({ data: rows });
      else {
        const t = tableRows(rows, ["id", "url", "status", "signature_format", "subscribed_events_json", "program_id", "created_at"]);
        c.out.table(t.rows, t.cols);
      }
      return EXIT.OK;
    }
    case "create":
    case "add": {
      const url = c.flags.url;
      if (!url) throw usageError("Missing --url", "Example: openfiliate webhooks create --url https://example.com/api/openfiliate/webhook --events conversion.created");
      const events = listFlag(c.flags, "events").flatMap((e) => String(e).split(",")).map((e) => e.trim()).filter(Boolean);
      for (const e of events) if (e !== "*" && !WEBHOOK_EVENTS.includes(e)) throw usageError(`Unknown event "${e}"`, "List them with `openfiliate webhooks events`.");
      const body = { url, subscribedEvents: events.length ? events : ["*"], signatureFormat: formatFlag(c) };
      const programId = c.flags["all-programs"] ? null : c.flags.program || ctx.programId;
      if (programId) body.programId = programId;
      if (ctx.mode === "live") c.out.warn("LIVE mode: this endpoint will receive real events.");
      const res = (await request(c.io, ctx, "POST", "/v1/webhooks", { body })).body;
      const obj = res && res.data && !Array.isArray(res.data) ? res.data : res;
      const savedTo = obj && obj.signingSecret ? await maybeWriteSecret(c, obj.signingSecret) : null;
      if (c.out.json) c.out.printJson(secretForJson(c, res, savedTo));
      else {
        c.out.success(`Created webhook endpoint ${obj.id} (${ctx.mode} mode, ${programId ? `events of program ${programId}` : "events of all programs"}) → ${obj.url || url}`);
        if (programId && !c.flags.program) c.out.info(`${programId} is your default program. For another one pass --program <id>, for every program --all-programs.`);
        if (obj.signingSecret && !savedTo) {
          c.out.warn("Signing secret (shown once). Store it as OPENFILIATE_WEBHOOK_SECRET:");
          c.out.data(obj.signingSecret);
        }
      }
      return EXIT.OK;
    }
    case "delete":
    case "rm": {
      const id = requirePositional(c.args, 2, "endpoint-id", "openfiliate webhooks delete whk_123");
      if (!(await confirm(c, `Delete webhook endpoint ${id}?`))) return EXIT.CANCELLED;
      const res = (await request(c.io, ctx, "DELETE", `/v1/webhooks/${enc(id)}`)).body;
      if (c.out.json) c.out.printJson(res ?? { deleted: true });
      else c.out.success(`Deleted ${id}.`);
      return EXIT.OK;
    }
    case "rotate-secret": {
      const id = requirePositional(c.args, 2, "endpoint-id", "openfiliate webhooks rotate-secret whk_123");
      if (!(await confirm(c, `Issue a new signing secret for ${id}? (the old one keeps working during the grace window)`))) return EXIT.CANCELLED;
      const res = (await request(c.io, ctx, "POST", `/v1/webhooks/${enc(id)}/rotate-secret`, { body: {} })).body;
      const obj = res && res.data && !Array.isArray(res.data) ? res.data : res;
      const secret = obj && (obj.signingSecret || obj.secret);
      const savedTo = secret ? await maybeWriteSecret(c, secret, { replace: true }) : null;
      if (c.out.json) c.out.printJson(secretForJson(c, res, savedTo));
      else {
        c.out.success(`Rotated the secret for ${id}.`);
        if (secret && !savedTo) {
          c.out.warn("New signing secret (shown once). Store it as OPENFILIATE_WEBHOOK_SECRET:");
          c.out.data(secret);
        }
      }
      return EXIT.OK;
    }
    case "resume": {
      const id = requirePositional(c.args, 2, "endpoint-id", "openfiliate webhooks resume whk_123");
      const res = (await request(c.io, ctx, "POST", `/v1/webhooks/${enc(id)}/resume`, { body: {} })).body;
      if (c.out.json) c.out.printJson(res);
      else c.out.success(`Resumed ${id}.`);
      return EXIT.OK;
    }
    case "test":
      return serverTest(c, ctx, c.args._[2] || c.flags.endpoint, null);
    case "deliveries": {
      const query = { programId: c.flags.program || ctx.programId || undefined, limit: c.flags.limit, cursor: c.flags.cursor };
      const body = (await request(c.io, ctx, "GET", "/v1/webhooks/deliveries", { query })).body;
      const rows = rowsOf(body);
      if (c.out.json) c.out.printJson(body);
      else {
        const t = tableRows(rows, ["id", "event_type", "status", "http_status", "attempt_number", "endpoint_id", "created_at"]);
        c.out.table(t.rows, t.cols);
      }
      return EXIT.OK;
    }
    case "replay": {
      const id = requirePositional(c.args, 2, "delivery-id", "openfiliate webhooks replay whd_123");
      const res = (await request(c.io, ctx, "POST", `/v1/webhooks/deliveries/${enc(id)}/replay`, { body: {} })).body;
      if (c.out.json) c.out.printJson(res);
      else c.out.success(`Replayed delivery ${id}.`);
      return EXIT.OK;
    }
    case "listen":
      return listen(c, ctx);
    default:
      throw usageError(`Unknown subcommand "webhooks ${sub}"`, "Use: list, create, delete, test, trigger, listen, deliveries, replay, rotate-secret, resume, events");
  }
}
