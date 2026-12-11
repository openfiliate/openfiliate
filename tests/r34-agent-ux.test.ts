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
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({
      results: sq.prepare(sql).all(...(bound as never[])) as T[],
      success: true,
    }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async (opts?: { columnNames?: boolean }) => {
      const rows = sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>;
      const vals = rows.map((r) => Object.values(r));
      if (opts?.columnNames && rows.length > 0) {
        return [Object.keys(rows[0]!), ...vals];
      }
      return vals;
    },
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  return {
    storage: {
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return {
              toArray: () => [],
              one: () => ({}),
              [Symbol.iterator]: () => [][Symbol.iterator](),
            };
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
          return {
            toArray: () => [],
            one: () => ({}),
            [Symbol.iterator]: () => [][Symbol.iterator](),
          };
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}


describe("Round 34: agent-friendly API and MCP behaviour (end to end through the self-host app)", () => {
  it("rejects bad agent input clearly, replays idempotent creates, filters lists and protects money moves", async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const { db } = createMemoryD1();
    const balances = new Map<string, number>();
    const ledgerStub = {
      postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
      flushOutboxToD1: async () => 1,
      getAffiliateBalance: async (affId: string, currency: string) => ({
        currency,
        pendingMinor: 0,
        payableMinor: balances.get(affId) ?? 0,
        lockedMinor: 0,
        lifetimePaidMinor: 0,
        lastSeq: 1,
      }),
      auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
      listEligiblePayables: async () => [],
    };
    const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
    const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
    const signingSecret = "r34_agent_ux_secret_with_32_bytes_min!";
    const env = {
      DB: db,
      LEDGER_DO: wrapDo(ledgerStub),
      COUPON_DO: wrapDo(couponDo),
      LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
      SIGNING_SECRET: signingSecret,
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const call = (path: string, init: RequestInit = {}) =>
      selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
    await applyDataPlaneSchema(db);
    const now = Date.now();
    await db
      .prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_34', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
      )
      .bind(now)
      .run();
    const ownerJwt = await signPayloadToken(
      { sub: "adm_34", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };

    // Idempotent create: same key + same body replays; same key + different body is refused.
    const progBody = JSON.stringify({ name: "R34 Program", primaryLandingUrl: "https://acme.io", currency: "USD" });
    const p1 = await call("/v1/programs", { method: "POST", headers: { ...H, "Idempotency-Key": "r34-prog-1" }, body: progBody });
    expect(p1.status).toBe(201);
    const p1Json = (await p1.json()) as { data?: { id: string }; id?: string };
    const programId = p1Json.data?.id ?? p1Json.id ?? "";
    expect(programId).toBeTruthy();
    const p2 = await call("/v1/programs", { method: "POST", headers: { ...H, "Idempotency-Key": "r34-prog-1" }, body: progBody });
    expect(p2.status).toBe(201);
    expect(p2.headers.get("Idempotent-Replayed")).toBe("true");
    const p2Json = (await p2.json()) as { data?: { id: string }; id?: string };
    expect(p2Json.data?.id ?? p2Json.id).toBe(programId);
    const p3 = await call("/v1/programs", {
      method: "POST",
      headers: { ...H, "Idempotency-Key": "r34-prog-1" },
      body: JSON.stringify({ name: "Different", primaryLandingUrl: "https://acme.io" }),
    });
    expect(p3.status).toBe(422);
    expect(((await p3.json()) as { error: { code: string } }).error.code).toBe("idempotency_key_reused");

    // Partners + list filters.
    const mk = async (handle: string) =>
      call("/v1/affiliates", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ programId, email: `${handle}@acme.io`, displayName: handle, referralHandle: handle, status: "active" }),
      });
    const a1 = (await (await mk("maya_lin")).json()) as { data: { id: string; status: string } };
    await mk("sam");
    const filtered = (await (await call(`/v1/affiliates?programId=${programId}&status=active&limit=1`, { headers: H })).json()) as {
      data: Array<{ status: string }>;
      hasMore: boolean;
    };
    expect(filtered.data.length).toBe(1);
    expect(filtered.data.every((r) => r.status === "active")).toBe(true);
    expect(filtered.hasMore).toBe(true);
    const badFilter = await call(`/v1/affiliates?status=bogus`, { headers: H });
    expect(badFilter.status).toBe(400);
    expect(((await badFilter.json()) as { error: { errors: Array<{ field: string }> } }).error.errors[0]?.field).toBe("status");

    // MCP: strict arguments, real program ids, approve-only-pending, structured errors.
    let rpcId = 0;
    const mcp = async (name: string, args: Record<string, unknown>) => {
      const r = await call("/v1/mcp", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params: { name, arguments: args } }),
      });
      return (await r.json()) as {
        result?: { isError?: boolean; structuredContent?: Record<string, unknown> & { error?: { code: string; retryable: boolean } } };
        error?: { code: number };
      };
    };
    const typo = await mcp("search_partners", { program_id: programId });
    expect(typo.result?.isError).toBe(true);
    expect(typo.result?.structuredContent?.error?.code).toBe("invalid_arguments");
    const wrongProg = await mcp("get_program_metrics", { programId: "prg_does_not_exist" });
    expect(wrongProg.result?.structuredContent?.error?.code).toBe("not_found");
    const reapprove = await mcp("approve_affiliate_application", { affiliateId: a1.data.id });
    expect(reapprove.result?.isError).toBe(true);
    const underscore = await mcp("search_partners", { programId, query: "maya_lin" });
    // "maya_lin" contains a LIKE wildcard; it must still match exactly that partner.
    expect(((underscore.result?.structuredContent as { partners?: unknown[] }).partners ?? []).length).toBe(1);
    const unknownTool = await mcp("no_such_tool", {});
    expect(unknownTool.error?.code).toBe(-32602);

    // Bonus confirmation token: issued by preview, cannot be forged or altered.
    const bonusArgs = { programId, affiliateId: a1.data.id, amountMinor: 5000, reason: "launch", idempotencyKey: "r34-bonus-1" };
    const preview = await mcp("grant_manual_bonus", { ...bonusArgs, dryRun: true });
    const token = String((preview.result?.structuredContent as { confirmToken?: string }).confirmToken ?? "");
    expect(token).toMatch(/^\d+\.[0-9a-f]{32}$/);
    const forged = await mcp("grant_manual_bonus", { ...bonusArgs, dryRun: false, confirmToken: `${Date.now() + 600_000}.${"0".repeat(32)}` });
    expect(forged.result?.structuredContent?.error?.code).toBe("confirmation_required");
    const tampered = await mcp("grant_manual_bonus", { ...bonusArgs, amountMinor: 999_999, dryRun: false, confirmToken: token });
    expect(tampered.result?.isError).toBe(true);

    // Setup status: one call, every step computed from real data.
    const setup = (await (await call(`/v1/setup-status?programId=${programId}`, { headers: H })).json()) as {
      data: { steps: Array<{ id: string; done: boolean; next: string | null }>; doneCount: number; totalSteps: number };
    };
    expect(setup.data.totalSteps).toBe(5);
    const stepOf = (id: string) => setup.data.steps.find((s) => s.id === id)!;
    expect(stepOf("create_program").done).toBe(true);
    expect(stepOf("first_partner").done).toBe(true);
    expect(stepOf("install_tracking").done).toBe(false);
    expect(stepOf("billing_and_payouts").next).toBeTruthy();

    // Bulk status: per-row results, same rules as the single-partner update.
    const a2 = (await (await call(`/v1/affiliates?programId=${programId}&status=active`, { headers: H })).json()) as {
      data: Array<{ id: string }>;
    };
    const bulk = (await (
      await call("/v1/affiliates/bulk-status", {
        method: "POST",
        headers: H,
        body: JSON.stringify({ affiliateIds: [...a2.data.map((r) => r.id), "aff_missing"], status: "paused" }),
      })
    ).json()) as { updated: number; failed: number; results: Array<{ affiliateId: string; ok: boolean }> };
    expect(bulk.updated).toBe(a2.data.length);
    expect(bulk.failed).toBe(1);
    expect(bulk.results.find((r) => r.affiliateId === "aff_missing")?.ok).toBe(false);

    // Streamable HTTP: no GET event stream.
    // API request log: secret-key calls are recorded; session calls are not; a key sees only itself.
    const mkKey = async (label: string) => {
      const r = await call("/v1/api-keys", { method: "POST", headers: H, body: JSON.stringify({ keyType: "secret", label, envMode: "live" }) });
      expect(r.status, `create ${label}`).toBeLessThan(300);
      return (await r.json()) as { keyId: string; key: string };
    };
    const keyA = await mkKey("agent A");
    const keyB = await mkKey("agent B");
    const viaA = await call("/v1/programs", { headers: { Authorization: `Bearer ${keyA.key}` } });
    expect(viaA.status).toBe(200);
    await call("/v1/affiliates/does-not-exist", { headers: { Authorization: `Bearer ${keyA.key}` } });
    await new Promise((r) => setTimeout(r, 50));
    const ownerLogs = (await (await call("/v1/request-logs", { headers: H })).json()) as {
      data: Array<{ actor_id: string; path: string; status: number; credential_kind: string; method: string }>;
      hasMore: boolean;
    };
    const aRows = ownerLogs.data.filter((r) => r.actor_id === keyA.keyId);
    expect(aRows.map((r) => r.path).sort()).toEqual(["/v1/affiliates/does-not-exist", "/v1/programs"]);
    expect(aRows.every((r) => r.credential_kind === "api_key")).toBe(true);
    expect(ownerLogs.data.some((r) => r.path === "/v1/api-keys")).toBe(false);
    const errorsOnly = (await (await call("/v1/request-logs?status=4xx", { headers: H })).json()) as { data: Array<{ status: number }> };
    expect(errorsOnly.data.length).toBeGreaterThan(0);
    expect(errorsOnly.data.every((r) => r.status >= 400 && r.status < 500)).toBe(true);
    const badLogFilter = await call("/v1/request-logs?status=oops", { headers: H });
    expect(badLogFilter.status).toBe(400);
    const bSees = (await (await call("/v1/request-logs", { headers: { Authorization: `Bearer ${keyB.key}` } })).json()) as {
      data: Array<{ actor_id: string }>;
    };
    expect(bSees.data.every((r) => r.actor_id === keyB.keyId)).toBe(true);

    // Review decisions fail closed: a typo never voids commissions.
    const typoReview = await call("/v1/conversions/conv_missing/review", { method: "POST", headers: H, body: JSON.stringify({ decision: "aprove" }) });
    expect(typoReview.status).toBe(400);
    const missingReview = await call("/v1/conversions/conv_missing/review", { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) });
    expect(missingReview.status).toBe(404);
    const badDeliverable = await call("/v1/deliverables/dlv_missing/review", { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) });
    expect(badDeliverable.status).toBe(400);
    const missingDeliverable = await call("/v1/deliverables/dlv_missing/review", { method: "POST", headers: H, body: JSON.stringify({ decision: "approved" }) });
    expect(missingDeliverable.status).toBe(404);

    // Group hold override through the API: validated, audited, and reported back.
    const groups = (await (await call(`/v1/programs/${programId}/groups`, { headers: H })).json()) as { data: Array<{ id: string }> };
    expect(groups.data.length).toBeGreaterThan(0);
    const gid = groups.data[0].id;
    const patchGroup = (body: unknown) =>
      call(`/v1/programs/${programId}/groups/${gid}`, { method: "PATCH", headers: H, body: JSON.stringify(body) });
    const okPatch = await patchGroup({ holdWindowDays: 14 });
    expect(okPatch.status).toBe(200);
    expect(((await okPatch.json()) as { data: { hold_window_days: number } }).data.hold_window_days).toBe(14);
    expect((await patchGroup({ holdWindowDays: -3 })).status).toBe(400);
    expect((await patchGroup({ holdWindowDays: 7, color: "red" })).status).toBe(400);
    expect((await patchGroup({ holdWindowDays: null })).status).toBe(200);
    expect((await call(`/v1/programs/${programId}/groups/grp_missing`, { method: "PATCH", headers: H, body: "{}" })).status).toBe(404);

    const sse = await call("/v1/mcp", { headers: { Authorization: `Bearer ${ownerJwt}`, Accept: "text/event-stream" } });
    expect(sse.status).toBe(405);
  });
});

describe("Round 35: webhook endpoint pause and resume rules", () => {
  it("pauses on 410 Gone or after 20 failures in a row, emails once, and only resumes auto-paused endpoints", async () => {
    const { OpenFiliateService, WEBHOOK_PAUSE_AFTER_FAILURES } = await import("../packages/api-engine/src/service.js");
    const { db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    const sent: Array<{ template: string; subject: string }> = [];
    const service = new OpenFiliateService({} as never, {
      email: { send: async (m: { template: string; subject: string }) => (sent.push(m), { delivered: true, messageId: "m1" }) },
    } as never);
    await db
      .prepare("INSERT INTO admin_users (id, org_id, email, full_name, password_hash, role, created_at) VALUES ('adm_1', 'org_w', 'owner@example.com', 'Owner', 'x', 'owner', 1)")
      .run();
    const add = (id: string, status = "active") =>
      db
        .prepare(
          "INSERT INTO webhook_endpoints (id, org_id, url, signing_secret_enc, subscribed_events_json, status, created_at) VALUES (?, 'org_w', ?, 'enc', '[]', ?, 1)",
        )
        .bind(id, `https://hooks.example.com/${id}`, status)
        .run();
    const statusOf = async (id: string) =>
      (await db.prepare("SELECT status, consecutive_failures FROM webhook_endpoints WHERE id = ?").bind(id).first<{ status: string; consecutive_failures: number }>())!;

    await add("we_gone");
    expect((await service.recordWebhookOutcome(db, "org_w", "we_gone", { ok: false, httpStatus: 410 })).paused).toBe(true);
    expect((await statusOf("we_gone")).status).toBe("paused_failing");

    await add("we_flaky");
    for (let i = 1; i < WEBHOOK_PAUSE_AFTER_FAILURES; i++) {
      await service.recordWebhookOutcome(db, "org_w", "we_flaky", { ok: false, httpStatus: 503 });
    }
    expect((await statusOf("we_flaky")).status).toBe("active");
    await service.recordWebhookOutcome(db, "org_w", "we_flaky", { ok: false, httpStatus: 503 });
    expect(await statusOf("we_flaky")).toEqual({ status: "paused_failing", consecutive_failures: WEBHOOK_PAUSE_AFTER_FAILURES });
    // Further failures while paused do not send more emails.
    await service.recordWebhookOutcome(db, "org_w", "we_flaky", { ok: false, httpStatus: 503 });
    await service.recordWebhookOutcome(db, "org_w", "we_flaky", { ok: true, httpStatus: 200 });
    expect(await statusOf("we_flaky")).toEqual({ status: "active", consecutive_failures: 0 });

    await add("we_off", "disabled");
    await service.recordWebhookOutcome(db, "org_w", "we_off", { ok: true, httpStatus: 200 });
    expect((await statusOf("we_off")).status).toBe("disabled");

    const pausedMails = sent.filter((m) => m.template === "merchant.webhook_paused");
    expect(pausedMails.length).toBe(2);
    expect(pausedMails[0].subject).toContain("hooks.example.com/we_gone");
  });
});

describe("Round 35: per-group hold windows", () => {
  it("uses the group's hold when set, the program's otherwise, and validates input", async () => {
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const { groupHoldDaysError } = await import("../packages/api-engine/src/extended-routes.js");
    const { db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    await db
      .prepare(
        "INSERT INTO programs (id, org_id, slug, name, primary_landing_url, hold_window_days, created_at, updated_at) VALUES ('prg_h', 'org_h', 'h', 'H', 'https://h.example', 30, 1, 1)",
      )
      .run();
    await db.batch([
      db.prepare("INSERT INTO affiliate_groups (id, org_id, program_id, name, is_default, hold_window_days, created_at) VALUES ('grp_fast', 'org_h', 'prg_h', 'Trusted', 0, 7, 1)"),
      db.prepare("INSERT INTO affiliate_groups (id, org_id, program_id, name, is_default, hold_window_days, created_at) VALUES ('grp_std', 'org_h', 'prg_h', 'Standard', 1, NULL, 1)"),
    ]);
    const addAff = (id: string, group: string | null) =>
      db
        .prepare(
          "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, group_id, created_at) VALUES (?, 'org_h', 'prg_h', ?, ?, ?, ?, ?, 1)",
        )
        .bind(id, id, `${id}@x.test`, `${id}@x.test`, id, group)
        .run();
    await addAff("aff_fast", "grp_fast");
    await addAff("aff_std", "grp_std");
    await addAff("aff_none", null);
    const service = new OpenFiliateService({} as never, {} as never);
    expect(await service.holdDaysFor(db, "org_h", 30, "aff_fast")).toBe(7);
    expect(await service.holdDaysFor(db, "org_h", 30, "aff_std")).toBe(30);
    expect(await service.holdDaysFor(db, "org_h", 30, "aff_none")).toBe(30);
    // Another workspace's group never applies.
    expect(await service.holdDaysFor(db, "org_other", 30, "aff_fast")).toBe(30);

    expect(groupHoldDaysError(null)).toBeNull();
    expect(groupHoldDaysError(0)).toBeNull();
    expect(groupHoldDaysError(365)).toBeNull();
    for (const bad of [-1, 366, 1.5, "7"]) expect(groupHoldDaysError(bad)).not.toBeNull();
  });
});
