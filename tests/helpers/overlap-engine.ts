/**
 * A self-hosted engine in memory for tests about requests that overlap: every database call and every
 * Durable Object call gives other requests a turn before and after it, as a network call does.
 * `gate.fail` makes chosen statements fail like an unreachable database.
 */
import { DatabaseSync } from "node:sqlite";
import { signPayloadToken } from "../../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../../packages/db/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../../packages/durable-objects/src/index.js";

export const tick = () => new Promise<void>((r) => setImmediate(r));
/**
 * Waits until `done()` holds, by the clock. Counting ticks instead is flaky: requests hash and sign on background
 * threads, and while a busy machine keeps those waiting, thousands of empty ticks pass in a few milliseconds.
 */
export const until = async (done: () => unknown, ms = 4000) => { const end = performance.now() + ms; while (!done() && performance.now() < end) await tick(); };
export const gate = { fail: null as null | ((sql: string) => boolean), log: null as null | string[] };
/** In-memory D1 whose every call yields a macrotask before AND after it runs, as a network call does. */
export function memD1(interleave = true) {
  const sq = new DatabaseSync(":memory:");
  const isRead = (s: string) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(s) || /\bRETURNING\b/i.test(s);
  const chk = (sql: string) => { gate.log?.push(sql.replace(/\s+/g, " ").slice(0, 160)); if (gate.fail?.(sql)) throw new Error("D1_ERROR: Network connection lost."); };
  const y = async () => { if (interleave) await tick(); };
  const stmt = (sql: string, b: unknown[] = []): any => ({
    __sync: () => { const r = isRead(sql) ? { results: sq.prepare(sql).all(...(b as never[])), success: true, meta: { changes: 0 } } : { results: [], success: true, meta: { changes: Number(sq.prepare(sql).run(...(b as never[])).changes) } }; return r; },
    __sql: sql,
    bind: (...a: unknown[]) => stmt(sql, a.map((x) => (x === undefined ? null : typeof x === "boolean" ? (x ? 1 : 0) : x))),
    first: async (col?: string) => { await y(); chk(sql); const r = sq.prepare(sql).get(...(b as never[])) as any; await y(); return r ? (col ? r[col] : r) : null; },
    all: async () => { await y(); chk(sql); const r = stmt(sql, b).__sync(); await y(); return r; },
    run: async () => { await y(); chk(sql); const r = stmt(sql, b).__sync(); await y(); return r; },
    raw: async () => [],
  });
  const db: any = {
    prepare: (s: string) => stmt(s),
    exec: async (s: string) => { sq.exec(s); return { count: 1, duration: 0 }; },
    // D1 batch: one transaction, nothing interleaves inside it.
    batch: async (ss: any[]) => { await y(); for (const s of ss) chk(s.__sql); sq.exec("SAVEPOINT b"); try { const o = ss.map((s) => s.__sync()); sq.exec("RELEASE b"); await y(); return o; } catch (e) { sq.exec("ROLLBACK TO b"); sq.exec("RELEASE b"); throw e; } },
    withSession: () => db,
    getBookmark: () => "",
  };
  const insert = (t: string, row: Record<string, unknown>) => {
    const cols = sq.prepare("PRAGMA table_info(" + t + ")").all() as any[]; const full: any = { ...row };
    for (const c of cols) if (!(c.name in full) && c.notnull && c.dflt_value === null) full[c.name] = /INT|REAL/i.test(c.type) ? 0 : "x_" + c.name;
    const k = Object.keys(full); sq.prepare("INSERT INTO " + t + " (" + k.join(",") + ") VALUES (" + k.map(() => "?").join(",") + ")").run(...(k.map((x) => full[x]) as never[]));
  };
  const rows = (sql: string, ...a: unknown[]) => sq.prepare(sql).all(...(a as never[])).map((r) => ({ ...(r as object) })) as any[];
  return { sq, db: db as D1Database, insert, rows };
}
export function doCtx() {
  const sq = new DatabaseSync(":memory:"); const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return { __sq: sq, storage: { setAlarm: async () => {}, sql: { exec: (q: string, ...bs: unknown[]) => {
      const t = q.trim(); const sel = /^(SELECT|PRAGMA|WITH)\b/i.test(t) || /\bRETURNING\b/i.test(t); const n = bs.map((x) => (x === undefined ? null : x)) as never[];
      if (!sel && n.length === 0 && t.includes(";")) { sq.exec(t); return empty; }
      const st = sq.prepare(t); if (sel) { const rs = st.all(...n) as any[]; return { toArray: () => rs, one: () => rs[0], [Symbol.iterator]: () => rs[Symbol.iterator]() }; }
      st.run(...n); return empty; } },
      transactionSync: (fn: any) => { sq.exec("SAVEPOINT tx"); try { const o = fn(); sq.exec("RELEASE tx"); return o; } catch (e) { sq.exec("ROLLBACK TO tx"); sq.exec("RELEASE tx"); throw e; } } },
    blockConcurrencyWhile: async (fn: any) => fn(), waitUntil: () => {} };
}
/** DO namespace: one instance per name; every RPC yields a macrotask before and after, like a real stub. */
export function ns(make: (name: string) => any) {
  const m = new Map<string, any>(); const raw = new Map<string, any>();
  const get = (n: string) => { if (!m.has(n)) { const o = make(n); raw.set(n, o); m.set(n, new Proxy(o, { get: (t, k) => { const v = t[k as string]; return typeof v !== "function" ? v : async (...a: any[]) => { await tick(); const r = await v.apply(t, a); await tick(); return r; }; } })); } return m.get(n); };
  return { raw, ns: { idFromName: (n: string) => ({ toString: () => n, name: n }), get: (id: any) => get(typeof id === "string" ? id : id.toString()), getByName: get } as any };
}
export type J = Record<string, any>;
export const SECRET = "overlap_tests_secret_32_bytes_long!!"; export const HOST = "https://aff.overlap.test";
export const json = (t: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${t}` });
export async function boot() {
  const selfHost = await import("../../apps/self-host/src/index.js");
  const mem = memD1(); await applyDataPlaneSchema(mem.db);
  const led = ns(() => new ProgramLedgerDO(doCtx() as never, { DB: mem.db } as never)), cpn = ns(() => new CouponCoordinatorDO(doCtx() as never, {} as never));
  const live = ns(() => new LiveStreamDO({ ...doCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never));
  const env: any = { DB: mem.db, LEDGER_DO: led.ns, COUPON_DO: cpn.ns, LIVE_DO: live.ns, SIGNING_SECRET: SECRET, ASSETS: { fetch: async () => new Response("", { status: 404 }) } };
  globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
  const bg: Promise<unknown>[] = []; const ctx: any = { waitUntil: (p: Promise<unknown>) => { bg.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException: () => {} };
  const call = async (path: string, init: { method?: string; headers?: any; body?: unknown } = {}) => {
    const res = await selfHost.default.fetch(new Request(`${HOST}${path}`, { method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.8", ...(init.headers ?? {}) }, body: init.body !== undefined ? JSON.stringify(init.body) : undefined }), env, ctx);
    return { status: res.status, headers: res.headers, json: (await res.json().catch(() => ({}))) as J };
  };
  const now = Date.now();
  mem.insert("admin_users", { id: "adm_s2", org_id: "org_default", email: "o@brand.co", password_hash: "h", full_name: "O", role: "owner", session_version: 1, created_at: now });
  const owner = json(await signPayloadToken({ sub: "adm_s2", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 }, SECRET));
  const mkProgram = async (name: string, extra: J = {}) => (await call("/v1/programs", { headers: owner, body: { name, primaryLandingUrl: "https://shop.brand.co", minPayoutMinor: 100, holdWindowDays: 30, ...extra } })).json.data.id as string;
  const key = async (body: J) => (await call("/v1/api-keys", { headers: owner, body })).json.key as string;
  const partner = async (program: string, handle: string, extra: J = {}) => { const r = await call("/v1/affiliates", { headers: owner, body: { programId: program, email: `${handle}@mail-${handle}.io`, displayName: handle, referralHandle: handle, autoApprove: true, ...extra } }); if (r.status !== 201) throw new Error(JSON.stringify(r.json)); return r.json.data.id as string; };
  const portal = async (affId: string, program: string) => json(await signPayloadToken({ sub: affId, orgId: "org_default", programId: program, iat: Date.now(), scope: "portal_session", exp: Date.now() + 3_600_000 }, SECRET));
  const bal = (prg: string, aff: string) => led.ns.getByName(`org_default:${prg}`).getAffiliateBalance(aff, "USD");
  const settle = async () => { while (bg.length) await bg.shift(); };
  return { ...mem, env, call, owner, mkProgram, key, partner, portal, bal, led, settle };
}
export const stagger = async <T>(n: number, gap: number, fn: (i: number) => Promise<T>) => Promise.all(Array.from({ length: n }, async (_, i) => { for (let k = 0; k < i * gap; k++) await tick(); return fn(i); }));
