import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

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

import { signPayloadToken } from "../packages/core/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/service.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  return {
    storage: {
      setAlarm: async () => {},
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return {
              toArray: () => rows,
              one: () => {
                if (rows.length === 0) throw new Error("Expected one row");
                return rows[0];
              },
              [Symbol.iterator]: () => rows[Symbol.iterator](),
            };
          }
          stmt.run(...norm);
          return { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerDo = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "r39_platform_flows_secret_32_bytes!!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerDo),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET: signingSecret,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  const mkAdmin = async (id: string, role: string) => {
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', ?, ?, 1, ?)",
    ).run(id, `${id}@shop.test`, id, role, now);
    const jwt = await signPayloadToken(
      { sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const owner = await mkAdmin("adm_owner", "owner");
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: init.headers ?? owner,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
      env as never,
      ctx,
    );
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: res.status, json: json as Record<string, any> };
  };
  const runCron = async () => {
    const pending: Promise<unknown>[] = [];
    const cronCtx = { waitUntil: (p: Promise<unknown>) => pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
    await selfHostMod.default.scheduled!({ cron: "0 * * * *", scheduledTime: Date.now(), noRetry: () => {} } as never, env as never, cronCtx);
    await Promise.all(pending);
  };
  return { call, sq, db, mkAdmin, owner, signingSecret, runCron };
}


describe("Platform flows (self-host): competitor import, partner email settings, webhook resume", () => {
  it("previews an import without writing, imports once and re-runs without duplicates", async () => {
    const { call, sq } = await harness();
    const prg = await call("/v1/programs", { body: { name: "Movers", primaryLandingUrl: "https://shop.test" } });
    const programId = prg.json.data.id as string;
    const rows = [
      { displayName: "Ann", email: "ann@x.test" }, // no referral name: taken from the email
      { displayName: "Bee", email: "bee@x.test", referralHandle: "bee", couponCode: "BEE10" },
      { displayName: "Broken", email: "not-an-email" },
    ];
    // Bad input is a clear 400, never a crash.
    expect((await call("/v1/imports/competitor", { body: { programId, sourcePlatform: "csv" } })).status).toBe(400);
    expect((await call("/v1/imports/competitor", { body: { sourcePlatform: "csv", affiliates: rows } })).status).toBe(400);

    const preview = await call("/v1/imports/competitor", { body: { programId, sourcePlatform: "rewardful", affiliates: rows, dryRun: true } });
    expect(preview.status).toBe(200);
    expect(preview.json).toMatchObject({ dryRun: true, totalRows: 3, willCreate: 2, alreadyImported: 0, skippedRows: 1 });
    expect((sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE program_id = ?").get(programId) as { n: number }).n).toBe(0);

    const first = await call("/v1/imports/competitor", { body: { programId, sourcePlatform: "rewardful", affiliates: rows } });
    expect(first.status).toBe(201);
    expect(first.json).toMatchObject({ importedAffiliates: 2, alreadyImported: 0, skippedRows: 1, importedCoupons: 1 });
    const ann = sq.prepare("SELECT referral_handle, display_name FROM affiliates WHERE email = 'ann@x.test'").get() as Record<string, string>;
    expect(ann).toEqual({ referral_handle: "ann", display_name: "Ann" });

    const again = await call("/v1/imports/competitor", { body: { programId, sourcePlatform: "rewardful", affiliates: rows } });
    expect(again.json).toMatchObject({ importedAffiliates: 0, alreadyImported: 2 });
    expect((sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE program_id = ?").get(programId) as { n: number }).n).toBe(2);
    const rePreview = await call("/v1/imports/competitor", { body: { programId, sourcePlatform: "rewardful", affiliates: rows, dryRun: true } });
    expect(rePreview.json).toMatchObject({ willCreate: 0, alreadyImported: 2 });
  });

  it("lets partners switch off optional emails, honors it when sending, and keeps security emails on", async () => {
    const { call, sq, db, signingSecret } = await harness();
    const prg = await call("/v1/programs", { body: { name: "Prefs", primaryLandingUrl: "https://shop.test" } });
    const programId = prg.json.data.id as string;
    await call("/v1/imports/competitor", { body: { programId, sourcePlatform: "csv", affiliates: [{ displayName: "Pat", email: "pat@x.test" }] } });
    const aff = sq.prepare("SELECT id, org_id FROM affiliates WHERE email = 'pat@x.test'").get() as { id: string; org_id: string };
    const now = Date.now();
    const token = await signPayloadToken({ sub: aff.id, orgId: aff.org_id, programId, scope: "portal_session", iat: now, exp: now + 600_000 }, signingSecret);
    const P = { "Content-Type": "application/json", Authorization: `Bearer ${token}` };

    const before = await call("/portal/api/email-preferences", { headers: P });
    expect(before.status).toBe(200);
    expect(before.json.preferences).toEqual({ decisions: true, earnings: true, payouts: true, announcements: true, messages: true, tips: true });
    const put = await call("/portal/api/email-preferences", { method: "PUT", headers: P, body: { preferences: { earnings: false, bogus: false, payouts: "no" } } });
    expect(put.json.preferences).toEqual({ decisions: true, earnings: false, payouts: true, announcements: true, messages: true, tips: true });
    expect((await call("/portal/api/email-preferences", { headers: { "Content-Type": "application/json" } })).status).toBe(401);

    // Minimum commission for "new commission" emails (minor units): saved, returned, validated.
    const minPut = await call("/portal/api/email-preferences", { method: "PUT", headers: P, body: { earningsMinMinor: 2500 } });
    expect(minPut.json).toMatchObject({ earningsMinMinor: 2500, preferences: { earnings: false } });
    expect((await call("/portal/api/email-preferences", { headers: P })).json.earningsMinMinor).toBe(2500);
    for (const bad of [-1, 1.5, "25", 1e12]) {
      expect((await call("/portal/api/email-preferences", { method: "PUT", headers: P, body: { earningsMinMinor: bad } })).status).toBe(400);
    }
    // Switching a category keeps the minimum.
    await call("/portal/api/email-preferences", { method: "PUT", headers: P, body: { preferences: { announcements: false } } });
    expect((await call("/portal/api/email-preferences", { headers: P })).json.earningsMinMinor).toBe(2500);

    const sent: Array<{ template: string; headers?: Record<string, string>; html: string }> = [];
    const service = new OpenFiliateService({ SIGNING_SECRET: signingSecret } as never, {
      email: {
        send: async (m: { template: string; headers?: Record<string, string>; html: string }) => {
          sent.push(m);
          return { delivered: true, messageId: "m" };
        },
        merchantConsoleOrigin: "https://app.shop.test",
      },
    } as never);
    const mail = (template: string) =>
      service.dispatchAndLogEmail(db, { orgId: aff.org_id, template, to: "PAT@x.test", fromName: "Prefs", subject: "s", html: "<p>hi</p>", text: "hi" });

    expect(await mail("partner.commission_earned")).toMatchObject({ delivered: false, suppressed: true });
    expect(sent).toHaveLength(0);
    await mail("partner.payout_disbursed");
    expect(sent[0]!.template).toBe("partner.payout_disbursed");
    expect(sent[0]!.html).toContain("Stop these emails");
    const unsub = sent[0]!.headers?.["List-Unsubscribe"] ?? "";
    expect(sent[0]!.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    await mail("partner.password_reset");
    expect(sent[1]!.headers).toBeUndefined();
    expect(sent[1]!.html).not.toContain("Stop these emails");

    // One-click unsubscribe: GET only asks, POST applies.
    const url = new URL(unsub.replace(/^<|>$/g, ""));
    expect(url.pathname).toBe("/portal/api/email-preferences/unsubscribe");
    const ask = await call(`${url.pathname}${url.search}`, { headers: {} });
    expect(ask.status).toBe(200);
    expect(String(ask.json.raw)).toContain("Stop these emails");
    expect((sq.prepare("SELECT email_prefs_json FROM affiliates WHERE id = ?").get(aff.id) as { email_prefs_json: string }).email_prefs_json).not.toContain('"payouts":false');
    const done = await call(`${url.pathname}${url.search}`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    expect(done.status).toBe(200);
    expect((sq.prepare("SELECT email_prefs_json FROM affiliates WHERE id = ?").get(aff.id) as { email_prefs_json: string }).email_prefs_json).toContain('"payouts":false');
    expect(await mail("partner.payout_disbursed")).toMatchObject({ suppressed: true });
    // The one-click unsubscribe rewrote the settings without losing the minimum.
    expect((await call("/portal/api/email-preferences", { headers: P })).json.earningsMinMinor).toBe(2500);
    // A tampered link changes nothing.
    const bad = await call(`${url.pathname}?token=${encodeURIComponent("x.y")}`, { method: "POST", headers: {} });
    expect(bad.status).toBe(400);
  });

  it("a webhook endpoint can be down for a day, or paused, without missing an event", async () => {
    const { call, sq, db, signingSecret } = await harness();
    const { OpenFiliateService, WEBHOOK_MAX_ATTEMPTS, WEBHOOK_HOLD_MS } = await import("../packages/api-engine/src/index.ts");
    const service = new OpenFiliateService({ SIGNING_SECRET: signingSecret } as never, { email: { sendEmail: async () => ({ ok: true }) } } as never);
    const ctx = { orgId: "org_default", envMode: "live" } as never;
    const add = async (host: string) => String((await call("/v1/webhooks", { body: { url: `https://${host}.example.com/of`, subscribedEvents: ["*"] } })).json.id);
    const [down, fine] = [await add("down"), await add("fine")];
    let reply = 503;
    const got: Record<string, string[]> = { down: [], fine: [] };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const host = new URL(String(input)).hostname.split(".")[0]!;
      const status = host === "down" ? reply : 200;
      if (status === 200) got[host]?.push(String((JSON.parse(String(init?.body)) as { data: { n: number } }).data.n));
      return new Response("", { status });
    });
    const emit = (n: number) => service.emitOutboundEvent(db, ctx, "", "conversion.created", { n });
    const nextDue = () => (sq.prepare("SELECT MIN(next_retry_at) AS t FROM webhook_deliveries WHERE next_retry_at IS NOT NULL").get() as { t: number | null }).t;
    const endpoint = (id: string) => sq.prepare("SELECT status, consecutive_failures AS f FROM webhook_endpoints WHERE id = ?").get(id) as { status: string; f: number };
    try {
      // Down for good: attempts are spread over more than a day, then it stops.
      await emit(1);
      let waited = 0;
      let attempts = 1;
      for (let due = nextDue(); due; due = nextDue()) {
        waited += due - Date.now();
        await service.retryDueWebhooks(db, due);
        attempts++;
      }
      expect(attempts).toBe(WEBHOOK_MAX_ATTEMPTS);
      expect(waited / 3_600_000).toBeGreaterThan(24);
      expect(sq.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'failed_permanent'").get(down)).toEqual({ n: 1 });

      // Paused after repeated failures: new events wait in the log and nothing is sent yet.
      while (endpoint(down).status === "active") await service.recordWebhookOutcome(db, "org_default", down, { ok: false, httpStatus: 503 });
      expect(endpoint(down).status).toBe("paused_failing");
      for (const n of [2, 3, 4]) await emit(n);
      expect(sq.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ? AND status = 'retrying' AND http_status IS NULL").get(down)).toEqual({ n: 3 });
      // Each sweep tries a single waiting event.
      expect(await service.retryDueWebhooks(db, Date.now() + 1)).toEqual({ retried: 1, delivered: 0 });
      // It works again: the first success turns it back on, the next sweep sends the rest.
      reply = 200;
      expect(await service.retryDueWebhooks(db, Date.now() + 1)).toEqual({ retried: 1, delivered: 1 });
      expect(endpoint(down)).toEqual({ status: "active", f: 0 });
      await service.retryDueWebhooks(db, Date.now() + 3_600_000);
      expect([...got.down!].sort()).toEqual(["2", "3", "4"]);
      expect(got.fine).toEqual(["1", "2", "3", "4"]);

      // 410 Gone: kept, but never tried by itself; after 7 days it is closed (replay by hand still works).
      reply = 410;
      await emit(5);
      expect(endpoint(down).status).toBe("paused_failing");
      await emit(6);
      // Deliveries of the same millisecond: the one written last is the endpoint's latest reply.
      sq.prepare("UPDATE webhook_deliveries SET created_at = (SELECT MAX(created_at) FROM webhook_deliveries) WHERE endpoint_id = ? AND http_status IS NOT NULL").run(down);
      expect(await service.retryDueWebhooks(db, Date.now() + 3_600_000)).toEqual({ retried: 0, delivered: 0 });
      await service.retryDueWebhooks(db, Date.now() + WEBHOOK_HOLD_MS + 3_600_000);
      expect(nextDue()).toBeNull();
      // Paused for longer than events are kept: no more are stored.
      sq.prepare("UPDATE webhook_endpoints SET paused_at = 1 WHERE id = ?").run(down);
      await emit(7);
      expect(sq.prepare("SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ? AND payload_json LIKE '%\"n\":7%'").get(down)).toEqual({ n: 0 });
      expect(got.fine).toHaveLength(7);
      expect(endpoint(fine).status).toBe("active");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("turns a webhook paused after failures back on", async () => {
    const { call, sq } = await harness();
    const wh = await call("/v1/webhooks", { body: { url: "https://hooks.example.com/of", subscribedEvents: ["*"] } });
    expect(wh.status).toBe(201);
    sq.prepare("UPDATE webhook_endpoints SET status = 'paused_failing', consecutive_failures = 20 WHERE id = ?").run(wh.json.id);
    const listed = await call("/v1/webhooks");
    expect(listed.json.data[0]).toMatchObject({ status: "paused_failing", consecutive_failures: 20 });
    const res = await call(`/v1/webhooks/${wh.json.id}/resume`, { method: "POST", body: {} });
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ status: "active", previousStatus: "paused_failing" });
    expect(sq.prepare("SELECT status, consecutive_failures FROM webhook_endpoints WHERE id = ?").get(wh.json.id)).toEqual({ status: "active", consecutive_failures: 0 });
    expect((await call("/v1/webhooks/whk_missing/resume", { method: "POST", body: {} })).status).toBe(404);
  });
});
