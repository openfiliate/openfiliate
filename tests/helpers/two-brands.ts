/**
 * One workspace with two brands, each with its own site, currency and partners: what an owner of several
 * websites has. Runs the real engine on an in-memory D1. Test files must mock `cloudflare:workers` first.
 */
import { signPayloadToken } from "../../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./access-matrix.js";

export type J = Record<string, any>;
export interface Answer {
  status: number;
  headers: Headers;
  json: J;
}

export const API = "https://aff.acme.io";
/** A domain the owner gave to Beta alone. */
export const BETA_LINKS = "https://go.beta.example";

export async function twoBrands(opts: { betaCurrency?: string; single?: boolean; /** The workspace keeps its programs separate. */ separate?: boolean; /** Real ledgers, one per program, instead of an empty stand-in. */ realLedger?: boolean } = {}) {
  const { createOpenFiliateApp } = await import("../../packages/api-engine/src/index.js");
  const { createSingleTenantPorts } = await import("../../apps/self-host/src/index.js");
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const ledgers = new Map<string, unknown>();
  const ledgerOf = (name: string) => {
    if (!ledgers.has(name)) ledgers.set(name, new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never));
    return ledgers.get(name);
  };
  /** What the console's "Recent activity" was told, oldest first. */
  const feed: J[] = [];
  const secret = "two_brands_secret_with_32_bytes_min!!";
  const env = {
    DB: db,
    LEDGER_DO: opts.realLedger ? ({ idFromName: (n: string) => n, get: ledgerOf, getByName: ledgerOf } as never) : wrapDo({
      postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
      flushOutboxToD1: async () => 1,
      getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
      auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
      listEligiblePayables: async () => [],
    }),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async (event: J) => void feed.push(event) }),
    SIGNING_SECRET: secret,
  };
  const ids = { alpha: "", beta: "" };
  const app = createOpenFiliateApp({
    getBindings: () => env as never,
    getPorts: () => createSingleTenantPorts(env as never),
    autoInitSchema: false,
    programsKeptSeparate: async () => opts.separate === true,
    resolveGatewayDomainContext: async (req: Request) => (req.url.startsWith(BETA_LINKS) ? { domainProgramId: ids.beta } : null),
  } as never);
  // Work left for after the answer is finished before `call` returns, so what it wrote can be checked.
  const later: Promise<unknown>[] = [];
  const ctx = { waitUntil: (work: Promise<unknown>) => void later.push(work), passThroughOnException: () => {} } as unknown as ExecutionContext;
  const raw = (path: string, init: RequestInit = {}) => app.fetch(new Request(/^https?:/.test(path) ? path : `${API}${path}`, init), env as never, ctx) as Promise<Response>;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = owner): Promise<Answer> => {
    const res = await raw(path, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const json = ((await res.json().catch(() => null)) ?? {}) as J;
    await Promise.all(later.splice(0));
    return { status: res.status, headers: res.headers, json };
  };

  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_two', 'org_default', 'owner@acme.io', 'h', 'Owner', 'owner', 1, ?)")
    .bind(now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_two", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const owner: Record<string, string> = { Authorization: `Bearer ${jwt}` };
  const ok = (r: Answer, what: string): J => {
    if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const program = async (name: string, site: string, currency: string) =>
    ok(await call("POST", "/v1/programs", { name, primaryLandingUrl: site, currency }), `program ${name}`).data.id as string;
  ids.alpha = await program("Alpha", "https://alpha.example", "USD");
  if (!opts.single) ids.beta = await program("Beta", "https://beta.example", opts.betaCurrency ?? "USD");
  // Lists go by age: both can be made within the same millisecond, so say which one is older.
  sq.prepare("UPDATE programs SET created_at = created_at - 1000 WHERE id = ?").run(ids.alpha);

  const partner = async (programId: string, handle: string, email = `${handle}@${programId}.example`) => {
    const r = ok(await call("POST", "/v1/affiliates", { programId, email, displayName: handle, referralHandle: handle, autoApprove: true }), `partner ${handle}`);
    return (r.data ?? r.affiliate ?? r).id as string;
  };
  const key = async (body: J): Promise<Record<string, string>> => {
    const r = ok(await call("POST", "/v1/api-keys", { label: "k", envMode: "live", keyType: "secret", ...body }), "key");
    return { Authorization: `Bearer ${r.fullKey as string}` };
  };
  /** A code written straight to the table: the API refuses one that another brand has, older data may hold it. */
  const oldCoupon = (programId: string, affiliateId: string, code: string) =>
    db
      .prepare("INSERT INTO coupons (id, org_id, program_id, affiliate_id, code, status, new_customers_only, created_at, updated_at) VALUES (?, 'org_default', ?, ?, ?, 'active', 0, ?, ?)")
      .bind(`cpn_${programId.slice(-6)}_${code}`, programId, affiliateId, code, now, now)
      .run();
  return { ...ids, feed, env, db, sq, app, raw, call, owner, partner, key, oldCoupon, ok };
}
