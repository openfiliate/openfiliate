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
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    prepare: (sql: string) => mkStmt(sql),
    exec: async (sql: string) => {
      sq.exec(sql);
      return { count: 1, duration: 0 };
    },
    batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
  } as unknown as D1Database;
}

describe("Payouts: pay only the partners you picked", () => {
  it("previews and limits a payout run to `affiliateIds`, and rejects a malformed list", async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const db = createMemoryD1();
    await applyDataPlaneSchema(db);

    const ledgerStub = {
      flushOutboxToD1: async () => 1,
      auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
      listEligiblePayables: async (_minMinor: number, currency: string) => [
        { affiliateId: "aff_a", currency, payableMinor: 12_345 },
        { affiliateId: "aff_b", currency, payableMinor: 6_000 },
        { affiliateId: "aff_c", currency, payableMinor: 7_500 },
      ],
    };
    const wrapDo = (stub: unknown) =>
      ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
    const signingSecret = "r37_payout_selection_secret_32_bytes!!";
    const env = {
      DB: db,
      LEDGER_DO: wrapDo(ledgerStub),
      COUPON_DO: wrapDo({}),
      LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const now = Date.now();

    await db
      .prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_1', 'org_default', 'owner@shop.test', 'hash', 'Owner', 'owner', 1, ?)",
      )
      .bind(now)
      .run();
    const jwt = await signPayloadToken(
      { sub: "adm_1", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    const headers = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
    const call = (path: string, body: unknown) =>
      selfHostMod.default.fetch(
        new Request(`https://aff.shop.test${path}`, { method: "POST", headers, body: JSON.stringify(body) }),
        env as never,
        ctx,
      );

    const prg = await call("/v1/programs", {
      name: "Selection",
      slug: "selection",
      currency: "USD",
      primaryLandingUrl: "https://shop.test",
      defaultRateBps: 2000,
      holdWindowDays: 0,
    });
    expect(prg.status).toBe(201);
    const programId = ((await prg.json()) as { data: { id: string } }).data.id;

    // The preview reads the balances the ledger wrote out, and the program's own rules.
    await db
      .prepare(
        "INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, schedule_frequency, require_verified_tax_form, updated_at) VALUES (?, 'org_default', 'manual_export', 'manual', 0, ?)",
      )
      .bind(programId, now)
      .run();
    for (const [id, payable] of [["aff_a", 12_345], ["aff_b", 6_000], ["aff_c", 7_500]] as const) {
      await db
        .prepare(
          "INSERT INTO affiliates (id, org_id, program_id, email, normalized_email, display_name, referral_handle, status, created_at) VALUES (?, 'org_default', ?, ?, ?, ?, ?, 'active', ?)",
        )
        .bind(id, programId, `${id}@p.test`, `${id}@p.test`, id, id, now)
        .run();
      await db
        .prepare("INSERT INTO affiliate_balances_projection (org_id, program_id, affiliate_id, currency, payable_minor, updated_at) VALUES ('org_default', ?, ?, 'USD', ?, ?)")
        .bind(programId, id, payable, now)
        .run();
    }

    // Everyone eligible when no list is sent (unchanged behaviour).
    const all = await call("/v1/payout-batches", { programId, dryRun: true });
    expect(all.status).toBe(200);
    const allJson = (await all.json()) as { affiliateCount: number; totalAmountMinor: number };
    expect(allJson).toMatchObject({ affiliateCount: 3, totalAmountMinor: 25_845 });

    // Only the picked partners; ids that aren't eligible are ignored.
    const picked = await call("/v1/payout-batches", { programId, dryRun: true, affiliateIds: ["aff_a", "aff_c", "aff_not_eligible"] });
    expect(picked.status).toBe(200);
    const pickedJson = (await picked.json()) as {
      affiliateCount: number;
      totalAmountMinor: number;
      partners: Array<{ affiliateId: string; payableMinor: number }>;
    };
    expect(pickedJson.affiliateCount).toBe(2);
    expect(pickedJson.totalAmountMinor).toBe(19_845);
    expect(Number.isInteger(pickedJson.totalAmountMinor)).toBe(true);
    expect(pickedJson.partners.map((p) => p.affiliateId).sort()).toEqual(["aff_a", "aff_c"]);

    // Nobody in the list is eligible: nothing to pay.
    const none = await call("/v1/payout-batches", { programId, dryRun: true, affiliateIds: ["aff_zzz"] });
    expect(none.status).toBe(400);
    expect(((await none.json()) as { error: { code: string } }).error.code).toBe("no_eligible_payables");

    // Malformed lists are rejected before anything else happens.
    for (const bad of [[], "aff_a", [1, 2], [""]]) {
      const res = await call("/v1/payout-batches", { programId, dryRun: true, affiliateIds: bad });
      expect(res.status).toBe(400);
    }

    // Everyone except one partner (Dub-style "exclude from this batch"); an empty list pays everyone.
    const except = await call("/v1/payout-batches", { programId, dryRun: true, excludeAffiliateIds: ["aff_b"] });
    expect(except.status).toBe(200);
    const exceptJson = (await except.json()) as { affiliateCount: number; totalAmountMinor: number; partners: Array<{ affiliateId: string }> };
    expect(exceptJson.partners.map((p) => p.affiliateId).sort()).toEqual(["aff_a", "aff_c"]);
    expect(exceptJson.totalAmountMinor).toBe(19_845);
    const noneExcluded = (await (await call("/v1/payout-batches", { programId, dryRun: true, excludeAffiliateIds: [] })).json()) as { affiliateCount: number };
    expect(noneExcluded.affiliateCount).toBe(3);
    for (const bad of ["aff_a", [1], [""]]) {
      expect((await call("/v1/payout-batches", { programId, dryRun: true, excludeAffiliateIds: bad })).status).toBe(400);
    }
    expect((await call("/v1/payout-batches", { programId, dryRun: true, affiliateIds: ["aff_a"], excludeAffiliateIds: ["aff_b"] })).status).toBe(400);
  });
});
