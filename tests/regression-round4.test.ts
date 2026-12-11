/**
 * Regression review, round 4 (OSS engine).
 *
 * Event stream (GET /v1/events/stream and the LiveStreamDO behind it):
 *  1. Each event family needs its own read permission inside the stream (live and on Last-Event-ID replay).
 *  2. Per-credential and per-mode caps inside the workspace cap; a stalled reader is dropped.
 *  3. A revoked credential's open stream ends at the next re-validation.
 *  4. Event bodies are only buffered while a stream was open within the replay window, and purged after it.
 *  5. /ws/live: an API key only ever gets its own mode.
 * Money:
 *  6. A Slack-approved (request-backed) item is settled / unlocked under the same ledger reference
 *     its lock used (payout_request/<request>), so the ledger's one-close-per-lock guard holds.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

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
  buildAccrualLines,
  buildMaturationLines,
  buildPayoutLockLines,
  buildPayoutUnlockLines,
  EVENT_STREAM_DO_PATH,
  EVENT_STREAM_LIMITS,
  eventStreamAllows,
  signPayloadToken,
  type StreamEventRecord,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema, resolvePayoutItemLedgerReference } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

class TestLiveStreamDO extends LiveStreamDO {
  constructor(limits: Partial<Record<keyof typeof EVENT_STREAM_LIMITS, number>> = {}) {
    super({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never);
    this.streamLimits = { ...this.streamLimits, keepAliveMs: 60_000, maxDurationMs: 120_000, ...limits };
  }
  storedCount(): number {
    return Number(
      (this as unknown as { ctx: { storage: { sql: { exec: (q: string) => { toArray: () => Array<{ n: number }> } } } } }).ctx.storage.sql
        .exec("SELECT COUNT(*) AS n FROM stream_events")
        .toArray()[0]?.n ?? 0,
    );
  }
}

interface StreamState {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  text: string;
  done: boolean;
}
const dec = new TextDecoder();
const streamOf = (res: Response): StreamState => {
  expect(res.headers.get("Content-Type")).toMatch(/^text\/event-stream/);
  return { reader: res.body!.getReader(), text: "", done: false };
};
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
const frameIds = (text: string) => [...text.matchAll(/^id: (\S+)$/gm)].map((m) => m[1]);
const readyOf = (text: string) => JSON.parse(/event: ready\ndata: (.*)\n/.exec(text)![1]!) as Record<string, any>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const record = (over: Partial<StreamEventRecord> & { id: string }): StreamEventRecord => {
  const base = { type: "conversion.created", orgId: "org_a", envMode: "live" as const, programId: "prg_1", createdAt: Date.now(), ...over };
  return { ...base, body: JSON.stringify({ id: base.id, type: base.type, envMode: base.envMode, orgId: base.orgId, programId: base.programId, data: { email: "partner@example.com" } }) };
};
const openDirect = (d: LiveStreamDO, params: Record<string, string>) => {
  const u = new URL(`https://live-stream.internal${EVENT_STREAM_DO_PATH}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return d.fetch(new Request(u.toString()));
};
const ALL = "affiliates:read,conversions:read,ledger:read";

afterEach(() => {
  vi.useRealTimers();
});

describe("1. event families are filtered by the credential's read permissions", () => {
  it("maps families to permissions; unknown types need every read permission", () => {
    expect(eventStreamAllows("affiliate.applied", ["affiliates:read"])).toBe(true);
    expect(eventStreamAllows("deal.registered", ["conversions:read"])).toBe(false);
    // Sale bodies name the partner, so they also need affiliates:read (round 5).
    expect(eventStreamAllows("conversion.created", ["conversions:read"])).toBe(false);
    expect(eventStreamAllows("conversion.created", ["affiliates:read", "conversions:read"])).toBe(true);
    expect(eventStreamAllows("customer.attributed", ["conversions:read"])).toBe(true);
    expect(eventStreamAllows("commission.matured", ["affiliates:read"])).toBe(false);
    expect(eventStreamAllows("payout.completed", ["ledger:read"])).toBe(true);
    expect(eventStreamAllows("payout.completed", ["affiliates:read", "conversions:read"])).toBe(false);
    expect(eventStreamAllows("domain.active", ["affiliates:read", "conversions:read"])).toBe(false);
    expect(eventStreamAllows("domain.active", ["affiliates:read", "conversions:read", "ledger:read"])).toBe(true);
  });

  it("a conversions-only stream gets sales but no partner, payout or unknown events (live and on replay)", async () => {
    const d = new TestLiveStreamDO();
    const s = streamOf(await openDirect(d, { org: "org_a", env: "live", perms: "conversions:read", cred: "api_key:k1" }));
    await readUntil(s, (t) => t.includes("event: ready"));
    expect(readyOf(s.text).permissions).toEqual(["conversions:read"]);
    for (const [id, type] of [
      ["evt_aff", "affiliate.applied"],
      ["evt_deal", "deal.registered"],
      ["evt_pay", "payout.completed"],
      ["evt_unknown", "domain.active"],
      ["evt_conv", "customer.attributed"],
    ] as const) {
      await d.publishStreamEvent(record({ id, type }));
    }
    await readUntil(s, (t) => t.includes("evt_conv"));
    expect(frameIds(s.text)).toEqual(["evt_conv"]);
    expect(s.text).not.toContain("partner@example.com\"}},\"type\":\"affiliate");

    // Replay after evt_aff: the same filter applies.
    const replay = streamOf(await openDirect(d, { org: "org_a", env: "live", perms: "affiliates:read", lastEventId: "evt_aff", cred: "api_key:k2" }));
    await readUntil(replay, (t) => t.includes("evt_deal"));
    expect(readyOf(replay.text)).toMatchObject({ resumed: true, replayed: 1 });
    expect(frameIds(replay.text)).toEqual(["evt_deal"]);
    // No permissions at all (an internal request without them): nothing but the ready frame.
    const none = streamOf(await openDirect(d, { org: "org_a", env: "live", lastEventId: "evt_aff", cred: "api_key:k3" }));
    await readUntil(none, (t) => t.includes("event: ready"));
    expect(readyOf(none.text)).toMatchObject({ permissions: [], replayed: 0 });
    // Legit: a full-read stream gets everything.
    const full = streamOf(await openDirect(d, { org: "org_a", env: "live", perms: ALL, lastEventId: "evt_aff", cred: "api_key:k4" }));
    await readUntil(full, (t) => t.includes("evt_conv"));
    expect(frameIds(full.text)).toEqual(["evt_deal", "evt_pay", "evt_unknown", "evt_conv"]);
    for (const x of [s, replay, none, full]) await x.reader.cancel();
  });
});

describe("2. stream caps and stalled readers", () => {
  it("caps streams per credential (3) and per mode inside the workspace cap", async () => {
    const d = new TestLiveStreamDO({ maxConnectionsPerMode: 4, maxConnectionsPerOrg: 6 });
    const open = (cred: string, env = "live") => openDirect(d, { org: "org_a", env, perms: ALL, cred });
    const mine = [await open("api_key:k1"), await open("api_key:k1"), await open("api_key:k1")];
    expect(mine.every((r) => r.status === 200)).toBe(true);
    const fourth = await open("api_key:k1");
    expect(fourth.status).toBe(429);
    expect(((await fourth.json()) as any).error).toMatchObject({ code: "too_many_streams" });
    // Another credential still connects, until the live-mode cap; the other mode keeps its slots.
    expect((await open("api_key:k2")).status).toBe(200);
    const liveFull = await open("api_key:k3");
    expect(liveFull.status).toBe(429);
    expect(((await liveFull.json()) as any).error.message).toContain("live-mode");
    expect((await open("api_key:k3", "test")).status).toBe(200);
    expect(d.openStreamCount()).toBe(5);
    expect(d.closeEventStreams({ credentialId: "api_key:k1" })).toBe(3);
    expect((await open("api_key:k1")).status).toBe(200);
  });

  it("drops a reader that stops reading; an active reader stays connected", async () => {
    const d = new TestLiveStreamDO({ stallTimeoutMs: 60, keepAliveMs: 15 });
    const stalled = await openDirect(d, { org: "org_a", env: "live", perms: ALL, cred: "api_key:stalled" });
    expect(stalled.status).toBe(200); // never read
    const active = streamOf(await openDirect(d, { org: "org_a", env: "live", perms: ALL, cred: "api_key:active" }));
    let reading = true;
    const loop = (async () => {
      while (reading) {
        const r = await active.reader.read();
        if (r.done) {
          active.done = true;
          break;
        }
        active.text += dec.decode(r.value, { stream: true });
      }
    })();
    for (let i = 0; i < 40 && d.openStreamCount() > 1; i++) await sleep(15);
    expect(d.openStreamCount()).toBe(1);
    expect(active.done).toBe(false);
    expect(active.text).toContain(": keep-alive");
    reading = false;
    await active.reader.cancel();
    await loop;
  });
});

describe("4. bodies are buffered only while someone listens, and never past the window", () => {
  it("nothing is stored without a recent stream; stored events are purged after the window", async () => {
    const d = new TestLiveStreamDO({ replayWindowMs: 300 });
    await d.publishStreamEvent(record({ id: "evt_nobody" }));
    expect(d.storedCount()).toBe(0);
    const s = streamOf(await openDirect(d, { org: "org_a", env: "live", perms: ALL, cred: "api_key:k1" }));
    await readUntil(s, (t) => t.includes("event: ready"));
    await d.publishStreamEvent(record({ id: "evt_listening" }));
    await readUntil(s, (t) => t.includes("evt_listening"));
    d.closeEventStreams({ credentialId: "api_key:k1" });
    await s.reader.cancel();
    expect(d.openStreamCount()).toBe(0);
    // Just closed: a reconnect within the window can still resume.
    await d.publishStreamEvent(record({ id: "evt_after_close" }));
    expect(d.storedCount()).toBe(2);
    await sleep(350);
    await d.alarm();
    expect(d.storedCount()).toBe(0);
    // Nobody listened within the window: not stored.
    await d.publishStreamEvent(record({ id: "evt_late" }));
    expect(d.storedCount()).toBe(0);
  });
});

describe("through the API", () => {
  const signingSecret = "regression_round4_secret_32_bytes!!!!";
  const host = "https://aff.r4.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let sq: import("node:sqlite").DatabaseSync;
  let liveNs: { getByName: (n: string) => TestLiveStreamDO };
  let ledgerNs: { getByName: (n: string) => ProgramLedgerDO };
  const liveUrls: string[] = [];
  const realFetch = globalThis.fetch;
  const keys: Record<string, Headers> = {};
  const keyIds: Record<string, string> = {};
  let owner: Headers;
  let program = "";

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    // Like D1, a batch is one transaction.
    const seqBatch = mem.db.batch.bind(mem.db);
    (mem.db as unknown as { batch: (s: unknown[]) => Promise<unknown> }).batch = async (stmts: unknown[]) => {
      mem.sq.exec("BEGIN");
      try {
        const out = await seqBatch(stmts as never);
        mem.sq.exec("COMMIT");
        return out;
      } catch (err) {
        mem.sq.exec("ROLLBACK");
        throw err;
      }
    };
    await applyDataPlaneSchema(mem.db);
    liveNs = doNamespace(() => {
      const d = new TestLiveStreamDO();
      const orig = d.fetch.bind(d);
      (d as unknown as { fetch: (r: Request) => Promise<Response> }).fetch = (r: Request) => {
        liveUrls.push(r.url);
        return orig(r);
      };
      return d;
    }) as never;
    ledgerNs = doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)) as never;
    const env = {
      DB: mem.db,
      LEDGER_DO: ledgerNs,
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: liveNs,
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    call = (path, init = {}) =>
      selfHostMod.default.fetch(
        new Request(`${host}${path}`, {
          method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
          headers: init.headers ?? {},
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_r4', 'org_default', 'o@r4.test', 'hash', 'O', 'owner', 1, ?)",
    ).run(now);
    owner = json(await signPayloadToken({ sub: "adm_r4", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret));
    const must = async (path: string, body: unknown) => {
      const res = await call(path, { headers: owner, body });
      const j = (await res.json()) as Record<string, any>;
      if (res.status >= 300) throw new Error(`${path}: ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
      return j;
    };
    program = (await must("/v1/programs", { name: "R4", primaryLandingUrl: "https://r4.example.com" })).data.id;
    for (const [name, scopes, envMode] of [
      ["convOnly", ["programs:read", "conversions:read"], "live"],
      ["readOnly", ["programs:read"], "live"],
      ["revocable", ["programs:read", "conversions:read"], "live"],
      ["test", ["programs:read"], "test"],
    ] as const) {
      const j = await must("/v1/api-keys", { keyType: "secret", name, scopes, envMode });
      keys[name] = json(String(j.data?.key ?? j.key ?? j.data?.secret ?? ""));
      keyIds[name] = String(j.data?.id ?? j.data?.keyId ?? j.id ?? "");
    }
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const publish = (ev: Partial<StreamEventRecord> & { id: string }) =>
    liveNs.getByName("live:org_default").publishStreamEvent(record({ orgId: "org_default", programId: program, ...ev }));

  it("1. the stream carries only the families the key may read (programs:read is still enough to connect)", async () => {
    const conv = streamOf(await call("/v1/events/stream", { headers: keys.convOnly }));
    const read = streamOf(await call("/v1/events/stream", { headers: keys.readOnly }));
    const own = streamOf(await call("/v1/events/stream", { headers: owner }));
    for (const s of [conv, read, own]) await readUntil(s, (t) => t.includes("event: ready"));
    expect(readyOf(conv.text).permissions).toEqual(["conversions:read"]);
    expect(readyOf(read.text).permissions).toEqual([]);
    expect(readyOf(own.text).permissions).toEqual(["affiliates:read", "conversions:read", "ledger:read"]);
    await publish({ id: "evt_api_aff", type: "affiliate.applied" });
    await publish({ id: "evt_api_pay", type: "payout.completed" });
    await publish({ id: "evt_api_conv", type: "customer.attributed" });
    await readUntil(conv, (t) => t.includes("evt_api_conv"));
    await readUntil(own, (t) => t.includes("evt_api_conv"));
    expect(frameIds(conv.text)).toEqual(["evt_api_conv"]);
    expect(frameIds(own.text)).toEqual(["evt_api_aff", "evt_api_pay", "evt_api_conv"]);
    await sleep(20);
    expect(frameIds(read.text)).toEqual([]);
    for (const s of [conv, read, own]) await s.reader.cancel();
  });

  it("3. a revoked key's stream ends at the next re-validation; a valid key's stream keeps going", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const revocable = streamOf(await call("/v1/events/stream", { headers: keys.revocable }));
    const valid = streamOf(await call("/v1/events/stream", { headers: keys.convOnly }));
    for (const s of [revocable, valid]) await readUntil(s, (t) => t.includes("event: ready"));
    const prefix = String(keys.revocable!.Authorization).slice(7, 27);
    sq.prepare("UPDATE local_api_keys SET revoked_at = ? WHERE key_prefix = ?").run(Date.now(), prefix);
    await vi.advanceTimersByTimeAsync(EVENT_STREAM_LIMITS.revalidateMs + 10);
    await readUntil(revocable, (t) => t.includes("event: revoked"));
    expect(revocable.text).toContain('"reason":"credential_revoked"');
    while (!revocable.done) await readUntil(revocable, () => false).catch(() => undefined);
    expect(revocable.done).toBe(true);
    await publish({ id: "evt_after_revoke", type: "customer.attributed" });
    await readUntil(valid, (t) => t.includes("evt_after_revoke"));
    expect(valid.text).not.toContain("event: revoked");
    await valid.reader.cancel();
  });

  it("5. /ws/live: an API key's mode wins over ?env=; a signed-in user's ?env= is kept", async () => {
    liveUrls.length = 0;
    const res = await call("/ws/live?env=live", { headers: keys.test });
    expect(res.status).toBe(200);
    expect(new URL(liveUrls.at(-1)!).searchParams.get("env")).toBe("test");
    const ownerRes = await call("/ws/live?env=live", { headers: owner });
    expect(ownerRes.status).toBe(200);
    expect(new URL(liveUrls.at(-1)!).searchParams.get("env")).toBe("live");
  });

  it("6. a Slack-approved item is settled under its request's reference, so its lock can't be closed twice", async () => {
    const now = Date.now();
    const aff = "aff_r4_slack";
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, approved_at, created_at) VALUES (?, 'org_default', ?, 'live', 's@r4.test', 's@r4.test', 'S', 'rfourslack', 'active', ?, ?)",
    ).run(aff, program, now, now);
    const ledger = ledgerNs.getByName(`org_default:${program}`);
    const post = (key: string, txType: string, lines: unknown, ref: [string, string]) =>
      ledger.postTransaction("org_default", program, { txId: `jtx_${key}`, idempotencyKey: key, txType, currency: "USD", referenceType: ref[0], referenceId: ref[1], lines } as never, now, "live");
    await post("r4_accrue", "accrual", buildAccrualLines(aff, 4000), ["conversion", "cv_r4"]);
    await post("r4_mature", "maturation", buildMaturationLines(aff, 4000), ["conversion", "cv_r4"]);
    // What Slack's approve does: lock under the withdrawal request.
    await post("slack_prq_lock:prq_r4", "payout_lock", buildPayoutLockLines(aff, 4000), ["payout_request", "prq_r4"]);
    sq.prepare(
      "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_by_user_id, created_at) VALUES ('pbt_r4', 'org_default', ?, 'live', 'USD', 'cloud_auto_payout', 'processing', 1, 4000, 'slack_bot', ?)",
    ).run(program, now);
    sq.prepare(
      "INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, created_at) VALUES ('pit_r4', 'org_default', 'pbt_r4', ?, 'USD', 4000, 'wise', 'locked', ?)",
    ).run(aff, now);
    sq.prepare(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, batch_id, payout_item_id, invoice_number, requested_at) VALUES ('prq_r4', 'org_default', ?, ?, 'USD', 4000, 'wise', 'locked_in_batch', 'pbt_r4', 'pit_r4', 'INV-R4', ?)",
    ).run(program, aff, now);
    expect(await resolvePayoutItemLedgerReference(createMemoryD1().db, "org_default", "pit_none").catch(() => "throws")).toBe("throws");

    const settled = await call("/v1/payout-items/pit_r4/settle", { headers: owner, body: { externalTransferId: "tr_r4" } });
    expect(settled.status, await settled.clone().text()).toBe(200);
    const bal = await ledger.getAffiliateBalance(aff, "USD");
    expect(bal).toMatchObject({ lockedMinor: 0, payableMinor: 0, lifetimePaidMinor: 4000 });
    // The lock is closed: Slack's release of an "earlier lock" cannot unlock it a second time.
    await expect(post("slack_prq_unlock:prq_r4", "payout_unlock", buildPayoutUnlockLines(aff, 4000), ["payout_request", "prq_r4"])).rejects.toThrow(
      /already closed by payout_settle/,
    );
    expect((await ledger.getAffiliateBalance(aff, "USD")).payableMinor).toBe(0);
  });
});
