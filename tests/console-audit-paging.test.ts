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
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";

// Console audit follow-up: the ledger and payout-request lists page with a cursor (so the console can
// say "Showing the latest N — Load more" and export every row), and program-scoped keys stay in scope.

type J = Record<string, any>;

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
      exec: async (sql: string) => (sq.exec(sql), { count: 1, duration: 0 }),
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
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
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
            return empty;
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
          }
          stmt.run(...norm);
          return empty;
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

const SIGNING_SECRET = "console_audit_paging_secret_32_bytes!!";

async function setup() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never)),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  sq.prepare(
    "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_owner', 'org_default', 'o@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
  ).run(now);
  const jwt = await signPayloadToken({ sub: "adm_owner", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING_SECRET);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const send = async (method: string, path: string, body: unknown, headers: Record<string, string> = H) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.acme.io${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
      env as never,
      execCtx,
    );
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {}
    return { status: res.status, json };
  };
  const mkProgram = async (slug: string) => {
    const r = await send("POST", "/v1/programs", { name: slug, slug, currency: "USD", primaryLandingUrl: "https://acme.io", defaultRateBps: 2000 });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  return { sq, send, mkProgram, H };
}

/** Follows `nextCursor` until the list ends; returns every row id and the number of pages. */
async function pageAll(send: Awaited<ReturnType<typeof setup>>["send"], path: string, headers?: Record<string, string>) {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const sep = path.includes("?") ? "&" : "?";
    const r = await send("GET", cursor ? `${path}${sep}cursor=${encodeURIComponent(cursor)}` : path, undefined, headers);
    expect(r.status).toBe(200);
    pages++;
    ids.push(...(r.json.data as J[]).map((row) => row.id as string));
    expect(Boolean(r.json.nextCursor)).toBe(Boolean(r.json.hasMore));
    cursor = r.json.nextCursor ?? null;
  } while (cursor && pages < 50);
  return { ids, pages };
}

describe("Console lists page with a cursor instead of stopping at the page size", () => {
  it("ledger entries: every posting is reachable, once, even when a transaction spans a page edge", async () => {
    const { sq, send, mkProgram } = await setup();
    const programId = await mkProgram("ledger-paging");
    const ins = sq.prepare(
      `INSERT INTO ledger_entries_projection (id, org_id, program_id, tx_seq, tx_id, tx_type, account_code, currency, debit_minor, credit_minor, reference_type, reference_id, created_at)
       VALUES (?, 'org_default', ?, ?, ?, 'accrual', ?, 'USD', ?, ?, 'conversion', 'cv', ?)`,
    );
    // 7 transactions x 2 balanced postings = 14 rows; pages of 3 split transactions across pages.
    for (let seq = 1; seq <= 7; seq++) {
      ins.run(`le_${seq}_a`, programId, seq, `tx_${seq}`, "expense", 100, 0, seq);
      ins.run(`le_${seq}_b`, programId, seq, `tx_${seq}`, "liability", 0, 100, seq);
    }
    const first = await send("GET", `/v1/ledger/entries?programId=${programId}&limit=3`, undefined);
    expect(first.json.data).toHaveLength(3);
    expect(first.json.hasMore).toBe(true);
    expect(first.json.data[0].tx_seq).toBe(7);

    const { ids, pages } = await pageAll(send, `/v1/ledger/entries?programId=${programId}&limit=3`);
    expect(pages).toBe(5);
    expect(ids).toHaveLength(14);
    expect(new Set(ids).size).toBe(14);

    // The default page (no cursor) still works as before.
    const all = await send("GET", `/v1/ledger/entries?programId=${programId}`, undefined);
    expect(all.json.data).toHaveLength(14);
    expect(all.json.hasMore).toBe(false);
    expect(all.json.nextCursor).toBeNull();

    // A tampered cursor is refused, not silently treated as "first page".
    const bad = await send("GET", `/v1/ledger/entries?programId=${programId}&cursor=%%%`, undefined);
    expect(bad.status).toBe(400);
  });

  it("payout requests: paging keeps the superseded flag and reaches every request", async () => {
    const { sq, send, mkProgram } = await setup();
    const programId = await mkProgram("requests-paging");
    const aff = await send("POST", "/v1/affiliates", { programId, email: "maya@creator.io", displayName: "Maya", referralHandle: "maya", autoApprove: true });
    expect(aff.status).toBe(201);
    const affId = aff.json.data.id as string;
    const ins = sq.prepare(
      "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, invoice_number, requested_at) VALUES (?, 'org_default', ?, ?, 'USD', 1000, 'wise', ?, ?, ?)",
    );
    ins.run("preq_old_failed", programId, affId, "failed_unlocked", "INV-1", 1000);
    for (let i = 2; i <= 6; i++) ins.run(`preq_${i}`, programId, affId, "rejected", `INV-${i}`, 1000 * i);

    const { ids, pages } = await pageAll(send, `/v1/programs/${programId}/payout-requests?limit=2`);
    expect(pages).toBe(3);
    expect(ids).toEqual(["preq_6", "preq_5", "preq_4", "preq_3", "preq_2", "preq_old_failed"]);
    const last = await send("GET", `/v1/programs/${programId}/payout-requests?limit=5`, undefined);
    const lastPage = await send("GET", `/v1/programs/${programId}/payout-requests?limit=5&cursor=${encodeURIComponent(last.json.nextCursor)}`, undefined);
    expect(lastPage.json.data).toHaveLength(1);
    expect(lastPage.json.data[0]).toMatchObject({ id: "preq_old_failed", superseded: 1 });
  });

  it("a key limited to one program can't read another program's ledger or payout requests", async () => {
    const { send, mkProgram } = await setup();
    const a = await mkProgram("scope-a");
    const b = await mkProgram("scope-b");
    const scoped = await send("POST", "/v1/api-keys", { keyType: "secret", label: "A only", envMode: "live", programId: a });
    expect(scoped.status).toBeLessThan(300);
    const KH = { "Content-Type": "application/json", Authorization: `Bearer ${scoped.json.key}` };
    expect((await send("GET", `/v1/ledger/entries?programId=${b}`, undefined, KH)).json.error?.code).toBe("forbidden_program_scope");
    expect((await send("GET", `/v1/programs/${b}/payout-requests`, undefined, KH)).json.error?.code).toBe("forbidden_program_scope");
    // Its own program still works.
    expect((await send("GET", `/v1/ledger/entries?programId=${a}`, undefined, KH)).status).toBe(200);
    expect((await send("GET", `/v1/programs/${a}/payout-requests`, undefined, KH)).status).toBe(200);
  });
});
