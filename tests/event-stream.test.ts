/**
 * Live event stream: GET /v1/events/stream (Server-Sent Events) backed by the per-workspace
 * LiveStreamDO. Streams carry the exact webhook envelope, only for the caller's workspace, mode and
 * (for a program-restricted key) program, with type filters, keep-alives, Last-Event-ID resume, a
 * per-workspace connection cap and a maximum duration.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import {
  EVENT_STREAM_DO_PATH,
  EVENT_STREAM_LIMITS,
  eventTypeMatches,
  formatSseFrame,
  normalizeLastEventId,
  parseEventTypeFilter,
  signPayloadToken,
  type StreamEventRecord,
} from "../packages/core/src/index.js";
import { buildOpenFiliateOpenApiSpec } from "../packages/core/src/openapi-spec.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { resolveRequiredPermission } from "../packages/api-engine/src/extended-routes.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

/** A LiveStreamDO with short timers so the tests can watch keep-alives and the duration limit. */
class TestLiveStreamDO extends LiveStreamDO {
  constructor(limits: Partial<Record<keyof typeof EVENT_STREAM_LIMITS, number>> = {}) {
    // The console feed (broadcastEvent) uses hibernating WebSockets; none are open here.
    super({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never);
    this.streamLimits = { ...this.streamLimits, keepAliveMs: 60_000, maxDurationMs: 60_000, ...limits };
  }
}

type Reader = ReadableStreamDefaultReader<Uint8Array>;
interface StreamState {
  reader: Reader;
  text: string;
  done: boolean;
}

function streamOf(res: Response): StreamState {
  expect(res.headers.get("Content-Type")).toMatch(/^text\/event-stream/);
  return { reader: res.body!.getReader(), text: "", done: false };
}

const dec = new TextDecoder();
async function readUntil(s: StreamState, pred: (text: string) => boolean, timeoutMs = 3000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (!pred(s.text)) {
    if (s.done) throw new Error(`stream ended before the expected frame:\n${s.text}`);
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(`timed out waiting for frame:\n${s.text}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([
      s.reader.read(),
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), left);
      }),
    ]);
    clearTimeout(timer);
    if (r === "timeout") throw new Error(`timed out waiting for frame:\n${s.text}`);
    if (r.done) s.done = true;
    else s.text += dec.decode(r.value, { stream: true });
  }
  return s.text;
}

/** Data frames (`id:` + `data:`) received so far. */
function dataFrames(text: string): Array<{ id: string; data: string }> {
  return text
    .split("\n\n")
    .map((block) => {
      const id = /^id: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      return id && data && !/^event: /m.test(block) ? { id, data } : null;
    })
    .filter((f): f is { id: string; data: string } => Boolean(f));
}

const record = (over: Partial<StreamEventRecord> & { id: string }): StreamEventRecord => {
  const base = { type: "conversion.created", orgId: "org_a", envMode: "live" as const, programId: "prg_1", createdAt: Date.now(), ...over };
  return { ...base, body: JSON.stringify({ id: base.id, apiVersion: "2026-12-01", type: base.type, createdAt: base.createdAt, envMode: base.envMode, orgId: base.orgId, programId: base.programId, data: {} }) } as StreamEventRecord;
};

const openDirect = (d: LiveStreamDO, params: Record<string, string>) => {
  const u = new URL(`https://live-stream.internal${EVENT_STREAM_DO_PATH}`);
  // The API always sends the credential's read permissions; these direct tests use a full-read credential.
  for (const [k, v] of Object.entries({ perms: "affiliates:read,conversions:read,ledger:read", ...params })) u.searchParams.set(k, v);
  return d.fetch(new Request(u.toString()));
};

describe("event stream helpers", () => {
  it("parses type filters and matches prefixes", () => {
    expect(parseEventTypeFilter("")).toEqual({ ok: true, patterns: null });
    expect(parseEventTypeFilter("conversion.created,*")).toEqual({ ok: true, patterns: null });
    expect(parseEventTypeFilter(" conversion.created , commission.* ")).toEqual({ ok: true, patterns: ["conversion.created", "commission.*"] });
    expect(parseEventTypeFilter("conversion.created\nevil").ok).toBe(false);
    expect(parseEventTypeFilter("Conversion.Created").ok).toBe(false);
    expect(parseEventTypeFilter(Array.from({ length: 31 }, (_, i) => `t${i}.x`).join(",")).ok).toBe(false);
    expect(eventTypeMatches("commission.matured", ["commission.*"])).toBe(true);
    expect(eventTypeMatches("commissionx.matured", ["commission.*"])).toBe(false);
    expect(eventTypeMatches("conversion.created", ["conversion.created"])).toBe(true);
    expect(eventTypeMatches("conversion.refunded", ["conversion.created"])).toBe(false);
    expect(eventTypeMatches("anything", null)).toBe(true);
    expect(normalizeLastEventId("evt_abc123")).toBe("evt_abc123");
    expect(normalizeLastEventId("evt_abc\r\nid: x")).toBeNull();
    // A frame can never be split by injected newlines in id / event.
    expect(formatSseFrame({ id: "evt_1\nevent: x", event: "a\nb", data: "{}" })).toBe("id: evt_1event: x\nevent: ab\ndata: {}\n\n");
  });
});

describe("LiveStreamDO event streams", () => {
  it("delivers only the subscriber's workspace, mode, program and types", async () => {
    const d = new TestLiveStreamDO();
    const s = streamOf(await openDirect(d, { org: "org_a", env: "live", program: "prg_1", types: "conversion.*" }));
    await readUntil(s, (t) => t.includes("event: ready"));
    expect(s.text).toMatch(/^retry: 3000\n/);
    await d.publishStreamEvent(record({ id: "evt_otherorg", orgId: "org_b" }));
    await d.publishStreamEvent(record({ id: "evt_testmode", envMode: "test" }));
    await d.publishStreamEvent(record({ id: "evt_otherprog", programId: "prg_2" }));
    await d.publishStreamEvent(record({ id: "evt_orglevel", programId: "" }));
    await d.publishStreamEvent(record({ id: "evt_wrongtype", type: "commission.matured" }));
    const sentinel = record({ id: "evt_match" });
    await d.publishStreamEvent(sentinel);
    await readUntil(s, (t) => t.includes("evt_match"));
    expect(dataFrames(s.text)).toEqual([{ id: "evt_match", data: sentinel.body }]);
    await s.reader.cancel();
  });

  it("an org-wide subscriber gets every program (and workspace-level events) of its mode", async () => {
    const d = new TestLiveStreamDO();
    const s = streamOf(await openDirect(d, { org: "org_a", env: "test" }));
    for (const ev of [record({ id: "evt_p1", envMode: "test" }), record({ id: "evt_p2", envMode: "test", programId: "prg_2" }), record({ id: "evt_org", envMode: "test", programId: "" })]) {
      await d.publishStreamEvent(ev);
    }
    await d.publishStreamEvent(record({ id: "evt_live" }));
    await d.publishStreamEvent(record({ id: "evt_done", envMode: "test" }));
    await readUntil(s, (t) => t.includes("evt_done"));
    expect(dataFrames(s.text).map((f) => f.id)).toEqual(["evt_p1", "evt_p2", "evt_org", "evt_done"]);
    await s.reader.cancel();
  });

  it("resumes after Last-Event-ID within the buffer, filtered by the new stream's scope", async () => {
    const d = new TestLiveStreamDO();
    // Bodies are only buffered while a stream was open within the replay window.
    const earlier = streamOf(await openDirect(d, { org: "org_a", env: "live" }));
    await earlier.reader.cancel();
    for (const id of ["evt_r1", "evt_r2", "evt_r3"]) await d.publishStreamEvent(record({ id }));
    await d.publishStreamEvent(record({ id: "evt_rtest", envMode: "test" }));
    await d.publishStreamEvent(record({ id: "evt_rorgb", orgId: "org_b" }));
    await d.publishStreamEvent(record({ id: "evt_r4" }));
    const s = streamOf(await openDirect(d, { org: "org_a", env: "live", lastEventId: "evt_r2" }));
    await readUntil(s, (t) => t.includes("evt_r4"));
    const ready = JSON.parse(/event: ready\ndata: (.*)\n/.exec(s.text)![1]!);
    expect(ready).toMatchObject({ resumed: true, replayed: 2 });
    expect(dataFrames(s.text).map((f) => f.id)).toEqual(["evt_r3", "evt_r4"]);
    await s.reader.cancel();

    // An id that is not (or no longer) buffered: nothing replayed, and the client is told so.
    const s2 = streamOf(await openDirect(d, { org: "org_a", env: "live", lastEventId: "evt_unknown" }));
    await readUntil(s2, (t) => t.includes("event: ready"));
    expect(JSON.parse(/event: ready\ndata: (.*)\n/.exec(s2.text)![1]!)).toMatchObject({ resumed: false, replayUnavailable: true, replayed: 0 });
    // Another workspace's event id is never an anchor.
    const s3 = streamOf(await openDirect(d, { org: "org_a", env: "live", lastEventId: "evt_rorgb" }));
    await readUntil(s3, (t) => t.includes("event: ready"));
    expect(dataFrames(s3.text)).toEqual([]);
    await s2.reader.cancel();
    await s3.reader.cancel();
  });

  it("sends keep-alive comments and ends at the maximum duration with a reconnect event", async () => {
    const d = new TestLiveStreamDO({ keepAliveMs: 20, maxDurationMs: 120 });
    const s = streamOf(await openDirect(d, { org: "org_a", env: "live" }));
    await readUntil(s, (t) => t.includes(": keep-alive\n\n"));
    await readUntil(s, (t) => t.includes("event: reconnect"));
    while (!s.done) {
      const r = await s.reader.read();
      if (r.done) s.done = true;
    }
    expect(s.text).toContain('"reason":"max_duration"');
    expect(d.openStreamCount()).toBe(0);
  });

  it("caps open streams per workspace and frees a slot when a client disconnects", async () => {
    const d = new TestLiveStreamDO({ maxConnectionsPerOrg: 2, keepAliveMs: 10 });
    const a = streamOf(await openDirect(d, { org: "org_a", env: "live" }));
    const b = streamOf(await openDirect(d, { org: "org_a", env: "test" }));
    const refused = await openDirect(d, { org: "org_a", env: "live" });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).toBe("30");
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("too_many_streams");
    await a.reader.cancel();
    // The next keep-alive write fails for the closed client and releases its slot.
    for (let i = 0; i < 50 && d.openStreamCount() > 1; i++) await new Promise((r) => setTimeout(r, 10));
    expect(d.openStreamCount()).toBe(1);
    const c = await openDirect(d, { org: "org_a", env: "live" });
    expect(c.status).toBe(200);
    await b.reader.cancel();
    await c.body!.cancel();
  });

  it("purgeStoredEvents drops stored bodies; with closeStreams it also ends open streams", async () => {
    const d = new TestLiveStreamDO();
    const s = streamOf(await openDirect(d, { org: "org_a", env: "live" }));
    await readUntil(s, (t) => t.includes("event: ready"));
    await d.publishStreamEvent(record({ id: "evt_p_1" }));
    await d.publishStreamEvent(record({ id: "evt_p_2" }));
    await readUntil(s, (t) => t.includes("evt_p_2"));
    // Erasure: the stored bodies go, the open stream stays.
    expect(d.purgeStoredEvents()).toEqual({ purgedEvents: 2, closedStreams: 0 });
    expect(d.openStreamCount()).toBe(1);
    const resumed = streamOf(await openDirect(d, { org: "org_a", env: "live", lastEventId: "evt_p_1" }));
    await readUntil(resumed, (t) => t.includes("event: ready"));
    expect(JSON.parse(/event: ready\ndata: (.*)\n/.exec(resumed.text)![1]!)).toMatchObject({ resumed: false, replayUnavailable: true, replayed: 0 });
    expect(dataFrames(resumed.text)).toEqual([]);
    // Still live after the purge: new events are delivered (and stored) as before.
    await d.publishStreamEvent(record({ id: "evt_p_3" }));
    await readUntil(s, (t) => t.includes("evt_p_3"));

    // Workspace deletion: every stream is told and closed, nothing stays stored or buffered.
    expect(d.purgeStoredEvents({ closeStreams: true, reason: "workspace_deleted" })).toEqual({ purgedEvents: 1, closedStreams: 2 });
    await readUntil(s, (t) => t.includes("event: revoked"));
    expect(s.text).toContain('"reason":"workspace_deleted"');
    expect(d.openStreamCount()).toBe(0);
    await d.publishStreamEvent(record({ id: "evt_after_delete" }));
    expect(d.purgeStoredEvents()).toEqual({ purgedEvents: 0, closedStreams: 0 });
  });

  it("refuses an incomplete internal request", async () => {
    const d = new TestLiveStreamDO();
    expect((await openDirect(d, { env: "live" })).status).toBe(400);
    expect((await openDirect(d, { org: "org_a", env: "staging" })).status).toBe(400);
    expect((await openDirect(d, { org: "org_a", env: "live", types: "bad type" })).status).toBe(400);
  });
});

describe("GET /v1/events/stream through the API", () => {
  const signingSecret = "event_stream_test_secret_32_bytes!!!";
  const host = "https://aff.shop.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let callJson: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<{ status: number; json: Record<string, any> }>;
  let sq: import("node:sqlite").DatabaseSync;
  const realFetch = globalThis.fetch;
  const ids: Record<string, string> = {};
  const keys: Record<string, Headers> = {};
  let ownerA: Headers;
  let ownerB: Headers;
  let viewerA: Headers;
  let liveNs: { getByName: (n: string) => LiveStreamDO };

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    const env = {
      DB: mem.db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)),
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: (liveNs = doNamespace(() => new TestLiveStreamDO())),
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    call = (path, init = {}) => {
      const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
      return selfHostMod.default.fetch(
        new Request(`${host}${path}`, { method, headers: init.headers ?? {}, body: init.body !== undefined ? JSON.stringify(init.body) : undefined }),
        env as never,
        ctx,
      );
    };
    callJson = async (path, init) => {
      const res = await call(path, init);
      const text = await res.text();
      let parsed: Record<string, any> = {};
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = {};
      }
      return { status: res.status, json: parsed };
    };
    const now = Date.now();
    const mkAdmin = async (org: string, id: string, role: string) => {
      sq.prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, ?, ?, 'hash', ?, ?, 1, ?)",
      ).run(id, org, `${id}@${org}.test`, id, role, now);
      return json(await signPayloadToken({ sub: id, orgId: org, role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    };
    ownerA = await mkAdmin("org_default", "adm_es_owner", "owner");
    viewerA = await mkAdmin("org_default", "adm_es_viewer", "viewer");
    ownerB = await mkAdmin("org_zzb", "adm_esb_owner", "owner");
    const must = async (label: string, path: string, body: unknown, headers = ownerA) => {
      const r = await callJson(path, { headers, body });
      if (r.status >= 300) throw new Error(`${label}: ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`);
      return r.json;
    };
    ids.program = (await must("program", "/v1/programs", { name: "ES Main", primaryLandingUrl: "https://es.example.com", holdWindowDays: 0 })).data.id;
    ids.program2 = (await must("program2", "/v1/programs", { name: "ES Second", primaryLandingUrl: "https://es2.example.com" })).data.id;
    ids.programB = (await must("programB", "/v1/programs", { name: "ESB", primaryLandingUrl: "https://esb.example.com" }, ownerB)).data.id;
    for (const [k, prg, handle] of [["aff1", ids.program, "esone"], ["aff2", ids.program2, "estwo"]] as const) {
      await must(k, "/v1/affiliates", { programId: prg, email: `${handle}@es.test`, displayName: handle, referralHandle: handle, status: "active" });
    }
    await must("affB", "/v1/affiliates", { programId: ids.programB, email: "esb@es.test", displayName: "esb", referralHandle: "esbee", status: "active" }, ownerB);
    await must("webhook", "/v1/webhooks", { url: "https://hooks.example.com/es", subscribedEvents: ["*"] });
    const keyOf = (j: Record<string, any>) => json(String(j.data?.key ?? j.key ?? j.data?.secret ?? ""));
    keys.full = keyOf(await must("fullKey", "/v1/api-keys", { keyType: "secret", name: "full" }));
    keys.restricted = keyOf(await must("restrictedKey", "/v1/api-keys", { keyType: "secret", name: "p1", programId: ids.program }));
    keys.test = keyOf(await must("testKey", "/v1/api-keys", { keyType: "secret", name: "test", envMode: "test" }));
    keys.noRead = keyOf(await must("noReadKey", "/v1/api-keys", { keyType: "secret", name: "conv", scopes: ["conversions:write"] }));
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const convert = (programId: string, handle: string, order: string, headers = ownerA) =>
    callJson("/v1/conversions", {
      headers,
      body: { programId, externalOrderId: order, customerExternalId: `cust-${order}`, amountMinor: 10_000, currency: "USD", referralHandle: handle, eventKind: "one_time" },
    });

  it("is mapped to the same permission as webhook deliveries and documented in OpenAPI", () => {
    expect(resolveRequiredPermission("GET", "/v1/events/stream")).toBe(resolveRequiredPermission("GET", "/v1/webhooks/deliveries"));
    const op = (buildOpenFiliateOpenApiSpec() as any).paths["/v1/events/stream"].get;
    expect(op.operationId).toBe("streamEvents");
    expect(Object.keys(op.responses["200"].content)).toEqual(["text/event-stream"]);
    expect(op["x-required-scope"]).toBe("programs:read");
  });

  it("refuses missing credentials, a key without read permission, bad filters and foreign programs", async () => {
    expect((await callJson("/v1/events/stream")).status).toBe(401);
    expect((await callJson("/v1/events/stream", { headers: keys.noRead })).status).toBe(403);
    const bad = await callJson("/v1/events/stream?types=not a type", { headers: keys.full });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("validation_failed");
    expect((await callJson("/v1/events/stream", { headers: { ...keys.full, "Last-Event-ID": "not-an-event-id" } })).status).toBe(400);
    // A key limited to program 1 cannot ask for program 2; another workspace's program is not found.
    expect((await callJson(`/v1/events/stream?programId=${ids.program2}`, { headers: keys.restricted })).status).toBe(403);
    expect((await callJson(`/v1/events/stream?programId=${ids.programB}`, { headers: keys.full })).status).toBe(404);
  });

  it("streams the exact webhook body, scoped to workspace, mode and the key's program", async () => {
    const full = streamOf(await call("/v1/events/stream", { headers: keys.full }));
    const restricted = streamOf(await call("/v1/events/stream", { headers: keys.restricted }));
    const testMode = streamOf(await call("/v1/events/stream", { headers: keys.test }));
    const otherOrg = streamOf(await call("/v1/events/stream", { headers: ownerB }));
    const filtered = streamOf(await call("/v1/events/stream?types=commission.*", { headers: viewerA }));
    for (const s of [full, restricted, testMode, otherOrg, filtered]) await readUntil(s, (t) => t.includes("event: ready"));
    expect(JSON.parse(/event: ready\ndata: (.*)\n/.exec(restricted.text)![1]!)).toMatchObject({ programId: ids.program, envMode: "live" });

    const c1 = await convert(ids.program, "esone", "es-1");
    expect(c1.status, JSON.stringify(c1.json)).toBeLessThan(300);
    expect((await convert(ids.program2, "estwo", "es-2")).status).toBeLessThan(300);
    await readUntil(full, (t) => dataFrames(t).filter((f) => f.data.includes('"conversion.created"')).length >= 2);
    await readUntil(restricted, (t) => t.includes("es-1"));

    const fullFrames = dataFrames(full.text).filter((f) => JSON.parse(f.data).type === "conversion.created");
    const delivered = sq.prepare("SELECT event_id, payload_json FROM webhook_deliveries WHERE event_type = 'conversion.created' ORDER BY created_at").all() as Array<{ event_id: string; payload_json: string }>;
    expect(delivered.length).toBeGreaterThanOrEqual(2);
    for (const d of delivered) {
      const f = fullFrames.find((x) => x.id === d.event_id);
      expect(f?.data, `stream frame for ${d.event_id}`).toBe(d.payload_json);
    }
    // The program-restricted key never sees program 2.
    expect(restricted.text).not.toContain(ids.program2);
    // B and the test-mode key never see A's live events; the commission.* stream gets no conversions.
    await convert(ids.programB, "esbee", "esb-1", ownerB);
    await readUntil(otherOrg, (t) => t.includes("esb-1"));
    expect(otherOrg.text).not.toContain("es-1");
    expect(otherOrg.text).not.toContain(ids.program);
    expect(full.text).not.toContain("esb-1");
    expect(dataFrames(testMode.text)).toEqual([]);
    expect(dataFrames(filtered.text)).toEqual([]);
    // No signing secrets or credentials in the stream.
    expect(full.text).not.toMatch(/whsec_|of_sk_|signing_secret/);
    for (const s of [full, restricted, testMode, otherOrg, filtered]) await s.reader.cancel();
  });

  it("resumes with the Last-Event-ID header after a reconnect", async () => {
    const first = streamOf(await call("/v1/events/stream?types=conversion.created", { headers: keys.full }));
    await readUntil(first, (t) => t.includes("event: ready"));
    await convert(ids.program, "esone", "es-r1");
    await readUntil(first, (t) => t.includes("es-r1"));
    const lastId = dataFrames(first.text).at(-1)!.id;
    await first.reader.cancel();
    await convert(ids.program, "esone", "es-r2");
    const second = streamOf(await call("/v1/events/stream?types=conversion.created", { headers: { ...keys.full, "Last-Event-ID": lastId } }));
    await readUntil(second, (t) => t.includes("es-r2"));
    expect(second.text).not.toContain("es-r1");
    expect(JSON.parse(/event: ready\ndata: (.*)\n/.exec(second.text)![1]!)).toMatchObject({ resumed: true, replayed: 1 });
    await second.reader.cancel();
  });

  it("a GDPR erasure (partner or customer) deletes the workspace's stored stream events", async () => {
    const liveDo = liveNs.getByName("live:org_default");
    // Streams cancelled by earlier tests give their slot back on the next write to them.
    const freeSlots = async () => {
      await liveDo.publishStreamEvent({ id: `evt_ping_${Math.random().toString(36).slice(2)}`, type: "conversion.created", orgId: "org_default", envMode: "live", programId: "", createdAt: Date.now(), body: "{}" });
      for (let i = 0; i < 20 && liveDo.openStreamCount() > 0; i++) await new Promise((r) => setTimeout(r, 5));
    };
    const resumeAfter = async (lastId: string) => {
      await freeSlots();
      const s = streamOf(await call("/v1/events/stream?types=conversion.created", { headers: { ...keys.full, "Last-Event-ID": lastId } }));
      await readUntil(s, (t) => t.includes("event: ready"));
      const ready = JSON.parse(/event: ready\ndata: (.*)\n/.exec(s.text)![1]!);
      await s.reader.cancel();
      return ready;
    };
    for (const [label, erase] of [
      [
        "partner",
        () => {
          const aff = sq.prepare("SELECT id FROM affiliates WHERE email = 'esone@es.test' AND org_id = 'org_default'").get() as { id: string };
          return callJson(`/v1/affiliates/${aff.id}/gdpr-erase`, { method: "POST", headers: ownerA, body: {} });
        },
      ],
      [
        "customer",
        () => {
          const cust = sq.prepare("SELECT id FROM customers WHERE external_id = 'cust-es-g2' AND org_id = 'org_default'").get() as { id: string };
          return callJson(`/v1/customers/${cust.id}/gdpr-erase`, { method: "POST", headers: ownerA, body: {} });
        },
      ],
    ] as const) {
      await freeSlots();
      const first = streamOf(await call("/v1/events/stream?types=conversion.created", { headers: keys.full }));
      await readUntil(first, (t) => t.includes("event: ready"));
      const order = label === "partner" ? "es-g1" : "es-g2";
      await convert(ids.program2, "estwo", `${order}-anchor`);
      await readUntil(first, (t) => t.includes(`${order}-anchor`));
      const anchor = dataFrames(first.text).at(-1)!.id;
      await convert(ids.program2, "estwo", order);
      await readUntil(first, (t) => dataFrames(t).length >= 2);
      await first.reader.cancel();
      // Before the erasure, a reconnect replays what it missed.
      expect(await resumeAfter(anchor), label).toMatchObject({ resumed: true });
      const erased = await erase();
      expect(erased.status, `${label} ${JSON.stringify(erased.json)}`).toBe(200);
      // After it, nothing stored is left to replay.
      expect(await resumeAfter(anchor), label).toMatchObject({ resumed: false, replayUnavailable: true, replayed: 0 });
    }
    // A failing purge never blocks the erasure.
    const orig = liveDo.purgeStoredEvents;
    liveDo.purgeStoredEvents = () => {
      throw new Error("do unavailable");
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const aff2 = sq.prepare("SELECT id FROM affiliates WHERE email = 'estwo@es.test' AND org_id = 'org_default'").get() as { id: string };
      const r = await callJson(`/v1/affiliates/${aff2.id}/gdpr-erase`, { method: "POST", headers: ownerA, body: {} });
      expect(r.status).toBe(200);
      expect(warn).toHaveBeenCalled();
    } finally {
      liveDo.purgeStoredEvents = orig;
      warn.mockRestore();
    }
  });
});
