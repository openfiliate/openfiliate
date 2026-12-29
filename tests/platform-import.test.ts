/**
 * Importing a program from another affiliate platform's API (POST /v1/imports): dry-run preview,
 * resumable background job driven by the events queue, pagination per source, 429 back-off,
 * idempotent re-runs, paid history never re-paid, conflicts reported, the key deleted at the end,
 * and the usual tenant / permission / SSRF guarantees.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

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
import { PLATFORM_IMPORT_CONNECTORS, parseRetryAfterMs } from "../packages/api-engine/src/platform-import-sources.js";
import { resolveRequiredPermission } from "../packages/api-engine/src/extended-routes.js";
import { createDoSqlCtx, createMemoryD1, doNamespace } from "./helpers/access-matrix.js";

type Route = (url: URL, init: RequestInit) => Response | Promise<Response> | null;
const KEY = "sk_live_SECRETKEY_never_leak_123";
const jsonRes = (body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json", ...headers } });

async function harness() {
  const selfHost = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const queue: Array<{ body: any; delaySeconds?: number }> = [];
  const signingSecret = "platform_import_test_secret_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never)),
    COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: doNamespace(() => ({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") })),
    SIGNING_SECRET: signingSecret,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    EVENTS_QUEUE: {
      send: async (body: unknown, opts?: { delaySeconds?: number }) => {
        queue.push({ body, delaySeconds: opts?.delaySeconds });
      },
    },
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const calls: Array<{ url: URL; headers: Record<string, string> }> = [];
  let routes: Route[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const headers = Object.fromEntries(Object.entries((init.headers as Record<string, string>) ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    calls.push({ url, headers });
    for (const r of routes) {
      const out = await r(url, init);
      if (out) return out;
    }
    return new Response("{}", { status: 503 });
  }) as typeof fetch;

  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
    const res = await selfHost.default.fetch(
      new Request(`https://aff.shop.test${path}`, { method, headers: init.headers ?? {}, body: init.body !== undefined ? JSON.stringify(init.body) : undefined }),
      env as never,
      ctx,
    );
    const text = await res.text();
    let parsed: any = {};
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = {};
    }
    return { status: res.status, text, json: parsed, headers: res.headers };
  };
  const now = Date.now();
  const mkAdmin = async (org: string, id: string, role: string) => {
    sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, ?, ?, 'hash', ?, ?, 1, ?)").run(id, org, `${id}@${org}.test`, id, role, now);
    const jwt = await signPayloadToken({ sub: id, orgId: org, role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const owner = await mkAdmin("org_default", "adm_owner", "owner");
  const viewer = await mkAdmin("org_default", "adm_viewer", "viewer");
  const manager = await mkAdmin("org_default", "adm_pm", "partner_manager");
  const prog = await call("/v1/programs", { headers: owner, body: { name: "Acme", primaryLandingUrl: "https://acme.io", holdWindowDays: 0, minPayoutMinor: 100 } });
  const programId = String(prog.json.data?.id ?? prog.json.id);

  /** Processes queued import steps (each message is one step) like the queue consumer would. */
  const drain = async (max = 60) => {
    for (let i = 0; i < max && queue.length > 0; i++) {
      const m = queue.shift()!;
      await selfHost.default.queue({ messages: [{ body: m.body, ack: () => {}, retry: () => {} }] } as never, env as never);
    }
  };
  return {
    env,
    db,
    sq,
    call,
    owner,
    viewer,
    manager,
    programId,
    queue,
    calls,
    drain,
    setRoutes: (r: Route[]) => {
      routes = r;
    },
  };
}

// ---------------------------------------------------------------------------
// Rewardful fixture: 2 pages of affiliates, referrals, commissions in every state.
// ---------------------------------------------------------------------------
function rewardfulRoutes(opts: { rateLimitOnce?: "short" | "long"; unauthorized?: boolean } = {}): Route[] {
  let limited = false;
  return [
    (url, init) => {
      if (url.host !== "api.getrewardful.com") return null;
      const auth = (init.headers as Record<string, string>).Authorization;
      if (opts.unauthorized || auth !== `Basic ${btoa(`${KEY}:`)}`) return new Response(JSON.stringify({ error: "bad key" }), { status: 401 });
      const page = Number(url.searchParams.get("page") ?? "1");
      const pg = (next: number | null) => ({ current_page: page, next_page: next, total_count: 3, total_pages: 2, limit: 100 });
      if (url.pathname === "/v1/campaigns") return jsonRes({ data: [{ id: "camp_1", name: "Main" }], pagination: pg(null) });
      if (url.pathname === "/v1/affiliates") {
        if (opts.rateLimitOnce && !limited && page === 2) {
          limited = true;
          return new Response("{}", { status: 429, headers: { "Retry-After": opts.rateLimitOnce === "short" ? "0" : "120" } });
        }
        if (page === 1)
          return jsonRes({
            data: [
              { id: "rw_aff_1", email: "Maya@Creator.io", first_name: "Maya", last_name: "Lee", state: "active", links: [{ token: "maya" }], coupon: { token: "MAYA10" } },
              { id: "rw_aff_2", email: "bob@creator.io", first_name: "Bob", state: "active", links: [{ token: "taken" }], coupon: { token: "BOB20" } },
            ],
            pagination: pg(2),
          });
        return jsonRes({ data: [{ id: "rw_aff_3", email: "existing@creator.io", first_name: "Old", state: "active", links: [{ token: "olda" }] }], pagination: pg(null) });
      }
      if (url.pathname === "/v1/referrals")
        return jsonRes({
          data: [
            { id: "rw_ref_1", affiliate: { id: "rw_aff_1" }, customer: { email: "buyer@x.io" }, stripe_customer_id: "cus_A1", conversion_state: "conversion" },
            { id: "rw_ref_2", affiliate: { id: "rw_aff_2" }, customer: { email: "b2@x.io" }, stripe_customer_id: "cus_B2", conversion_state: "conversion" },
            { id: "rw_ref_9", affiliate: { id: "rw_aff_unknown" }, stripe_customer_id: "cus_Z9" },
          ],
          pagination: pg(null),
        });
      if (url.pathname === "/v1/commissions")
        return jsonRes({
          data: [
            { id: "rw_com_1", amount: 1000, currency: "USD", state: "pending", created_at: "2026-01-02T00:00:00Z", sale: { affiliate: { id: "rw_aff_1" }, referral: { id: "rw_ref_1" } } },
            { id: "rw_com_2", amount: 2000, currency: "USD", state: "due", created_at: "2026-02-02T00:00:00Z", sale: { affiliate: { id: "rw_aff_1" }, referral: { id: "rw_ref_1" } } },
            { id: "rw_com_3", amount: 3000, currency: "USD", state: "paid", paid_at: "2026-03-01T00:00:00Z", sale: { affiliate: { id: "rw_aff_2" }, referral: { id: "rw_ref_2" } } },
            { id: "rw_com_4", amount: 500, currency: "USD", state: "voided", sale: { affiliate: { id: "rw_aff_2" } } },
            { id: "rw_com_5", amount: 700, currency: "USD", state: "paid", sale: { affiliate: { id: "rw_aff_unknown" } } },
          ],
          pagination: pg(null),
        });
      return new Response("{}", { status: 404 });
    },
  ];
}

describe("POST /v1/imports from Rewardful", { timeout: 60_000 }, () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeEach(async () => {
    h = await harness();
    h.setRoutes(rewardfulRoutes());
    // Already in the program: a partner holding the "taken" code, one with the same email as rw_aff_3, and code BOB20.
    const a1 = await h.call("/v1/affiliates", { headers: h.owner, body: { programId: h.programId, email: "other@else.io", displayName: "Other", referralHandle: "taken", status: "active" } });
    await h.call("/v1/coupons", { headers: h.owner, body: { programId: h.programId, affiliateId: a1.json.data.id, code: "BOB20" } });
    await h.call("/v1/affiliates", { headers: h.owner, body: { programId: h.programId, email: "existing@creator.io", displayName: "Existing", referralHandle: "existing", status: "active" } });
  });

  it("previews without storing anything, then imports partners, codes, customers and history; the key is gone at the end", async () => {
    const preview = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } });
    expect(preview.status).toBe(200);
    expect(preview.json.entities.partners).toMatchObject({ available: true, firstPageCount: 2, total: 3, morePages: true });
    expect(preview.json.sourcePrograms).toEqual([{ id: "camp_1", name: "Main" }]);
    expect(preview.json.mapping.commissionStatus).toMatchObject({ due: "approved", paid: "paid", voided: "voided" });
    expect(preview.json.samples.partners.find((p: any) => p.sourceId === "rw_aff_2").conflicts.join(" ")).toMatch(/taken.*BOB20|BOB20/s);
    expect(preview.json.samples.commissions[1]).toMatchObject({ amountMinor: 2000, currency: "USD", status: "approved", treatment: "history" });
    expect(preview.text).not.toContain(KEY);
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM platform_import_jobs").get()).toMatchObject({ n: 0 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE org_id = 'org_default'").get()).toMatchObject({ n: 2 });

    const emailsBefore = (h.sq.prepare("SELECT COUNT(*) AS n FROM email_deliveries").get() as { n: number }).n;
    const started = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    expect(started.status).toBe(202);
    expect(started.text).not.toContain(KEY);
    const id = started.json.data.id as string;
    expect(started.json.data).toMatchObject({ status: "queued", keyStored: true, source: "rewardful" });
    const stored = h.sq.prepare("SELECT api_key_enc FROM platform_import_jobs WHERE id = ?").get(id) as { api_key_enc: string };
    expect(stored.api_key_enc.startsWith("v2.")).toBe(true);
    expect(stored.api_key_enc).not.toContain(KEY);
    expect(h.queue.filter((m) => m.body.eventType === "platform_import.step")).toHaveLength(1);

    // A second import into the same program while this one runs is refused.
    const dup = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    expect(dup.status).toBe(409);

    await h.drain();
    const done = await h.call(`/v1/imports/${id}`, { headers: h.owner });
    expect(done.json.data.status).toBe("completed");
    expect(done.json.data.keyStored).toBe(false);
    expect(h.sq.prepare("SELECT api_key_enc FROM platform_import_jobs WHERE id = ?").get(id)).toMatchObject({ api_key_enc: null });
    const c = done.json.data.counts;
    expect(c.partners).toMatchObject({ seen: 3, created: 2, matched: 1 });
    expect(c.coupons).toMatchObject({ created: 1, conflicts: 1 });
    expect(c.customers).toMatchObject({ created: 2, skipped: 1 });
    expect(c.commissions).toMatchObject({ seen: 5, history: 4, payable: 0, skipped: 1 });
    expect(c.commissions.paidHistoryMinor).toEqual({ USD: 3000 });

    // Referral code kept where free; the taken one gets a suffix and is reported as a conflict.
    const maya = h.sq.prepare("SELECT id, referral_handle, external_legacy_id, status FROM affiliates WHERE normalized_email = 'maya@creator.io'").get() as any;
    expect(maya).toMatchObject({ referral_handle: "maya", external_legacy_id: "rw_aff_1", status: "active" });
    const bob = h.sq.prepare("SELECT referral_handle FROM affiliates WHERE normalized_email = 'bob@creator.io'").get() as any;
    expect(bob.referral_handle).toBe("taken-2");
    const kinds = done.json.data.errors.map((e: any) => `${e.kind}:${e.message}`).join("\n");
    expect(kinds).toContain('conflict:Referral code "taken"');
    expect(kinds).toContain('conflict:Promo code "BOB20"');
    expect(h.sq.prepare("SELECT code FROM coupons WHERE affiliate_id = ?").all(maya.id)).toEqual([{ code: "MAYA10" }]);
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM referral_links WHERE affiliate_id = ?").get(maya.id)).toMatchObject({ n: 1 });
    // Deduped by email: the existing partner is untouched (no second partner, handle unchanged).
    expect(h.sq.prepare("SELECT referral_handle FROM affiliates WHERE normalized_email = 'existing@creator.io'").all()).toEqual([{ referral_handle: "existing" }]);

    // Customers are attributed so future Stripe renewals credit the right partner.
    const cust = h.sq.prepare("SELECT external_id, stripe_customer_id, affiliate_id, attribution_method, paid_invoice_count, normalized_email_hash FROM customers WHERE stripe_customer_id = 'cus_A1'").get() as any;
    expect(cust).toMatchObject({ external_id: "cus_A1", affiliate_id: maya.id, attribution_method: "manual_api", paid_invoice_count: 2 });
    expect(cust.normalized_email_hash).toMatch(/^[0-9a-f]{64}$/);

    // Paid history is never payable: no ledger commissions, nothing for a payout run to pay.
    expect(h.sq.prepare("SELECT status, payout_excluded FROM imported_commissions WHERE source_id = 'rw_com_3'").get()).toMatchObject({ status: "paid", payout_excluded: 1 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions WHERE org_id = 'org_default'").get()).toMatchObject({ n: 0 });
    const ledger = (h.env.LEDGER_DO as any).getByName(`org_default:${h.programId}`) as ProgramLedgerDO;
    expect(await ledger.listEligiblePayables(0, "USD")).toEqual([]);

    // CSV report download, audit entries without the key, and no invitations were sent.
    const csv = await h.call(`/v1/imports/${id}?format=csv`, { headers: h.owner });
    expect(csv.headers.get("content-type")).toContain("text/csv");
    expect(csv.text).toContain("conflict");
    const audits = h.sq.prepare("SELECT action, diff_json FROM audit_logs WHERE target_type = 'platform_import'").all() as Array<{ action: string; diff_json: string }>;
    expect(audits.map((a) => a.action)).toEqual(expect.arrayContaining(["platform_import.started", "platform_import.completed"]));
    expect(JSON.stringify(audits)).not.toContain(KEY);
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM email_deliveries").get()).toMatchObject({ n: emailsBefore });
    // Nothing ever went anywhere but the fixed Rewardful host.
    expect([...new Set(h.calls.filter((x) => x.headers.authorization?.startsWith("Basic")).map((x) => x.url.host))]).toEqual(["api.getrewardful.com"]);
  });

  it("re-running the same import never duplicates partners, customers or commissions", async () => {
    for (let i = 0; i < 2; i++) {
      const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
      expect(s.status).toBe(202);
      await h.drain();
    }
    const jobs = (await h.call(`/v1/imports?programId=${h.programId}`, { headers: h.owner })).json.data;
    expect(jobs).toHaveLength(2);
    expect(jobs[0].counts.partners).toMatchObject({ created: 0, alreadyImported: 3 });
    expect(jobs[0].counts.customers).toMatchObject({ created: 0, alreadyImported: 2 });
    expect(jobs[0].counts.commissions).toMatchObject({ history: 0, alreadyImported: 4 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE org_id = 'org_default'").get()).toMatchObject({ n: 4 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM imported_commissions").get()).toMatchObject({ n: 4 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM customers WHERE stripe_customer_id IN ('cus_A1', 'cus_B2')").get()).toMatchObject({ n: 2 });
  });

  it("makes only unpaid approved commissions payable when asked, once, and needs payouts:execute for it", async () => {
    const denied = await h.call("/v1/imports", { headers: h.manager, body: { source: "rewardful", apiKey: KEY, programId: h.programId, options: { unpaidApprovedAs: "payable" } } });
    expect(denied.status).toBe(403);
    expect(denied.json.error.code).toBe("forbidden_insufficient_role");
    // History-only import is fine for a partner manager (same right as the CSV import).
    expect((await h.call("/v1/imports", { headers: h.manager, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } })).status).toBe(200);

    for (let i = 0; i < 2; i++) {
      const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId, options: { unpaidApprovedAs: "payable" } } });
      expect(s.status).toBe(202);
      await h.drain();
    }
    const rows = h.sq.prepare("SELECT status, amount_minor FROM commissions WHERE org_id = 'org_default'").all();
    expect(rows).toEqual([{ status: "approved", amount_minor: 2000 }]);
    expect(h.sq.prepare("SELECT payout_excluded, payable_commission_id IS NOT NULL AS linked FROM imported_commissions WHERE source_id = 'rw_com_2'").get()).toMatchObject({ payout_excluded: 0, linked: 1 });
    expect(h.sq.prepare("SELECT payout_excluded FROM imported_commissions WHERE source_id = 'rw_com_3'").get()).toMatchObject({ payout_excluded: 1 });
    const ledger = (h.env.LEDGER_DO as any).getByName(`org_default:${h.programId}`) as ProgramLedgerDO;
    const payable = await ledger.listEligiblePayables(0, "USD");
    expect(payable.map((p) => p.payableMinor)).toEqual([2000]);
    // Imported history never emails partners.
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM email_deliveries WHERE template = 'partner.manual_bonus'").get()).toMatchObject({ n: 0 });
  });

  it("waits out a 429: short Retry-After inline, long ones by rescheduling the step", async () => {
    h.setRoutes(rewardfulRoutes({ rateLimitOnce: "long" }));
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    const id = s.json.data.id;
    h.queue.splice(0, h.queue.length - 1);
    const msg = h.queue.shift()!;
    expect(msg.body.eventType).toBe("platform_import.step");
    await (await import("../apps/self-host/src/index.ts")).default.queue({ messages: [{ body: msg.body, ack: () => {}, retry: () => {} }] } as never, h.env as never);
    const waiting = h.sq.prepare("SELECT status, phase, cursor, next_run_at, api_key_enc IS NOT NULL AS has_key FROM platform_import_jobs WHERE id = ?").get(id) as any;
    expect(waiting).toMatchObject({ status: "running", phase: "partners", cursor: "2", has_key: 1 });
    expect(waiting.next_run_at).toBeGreaterThan(Date.now() + 60_000);
    expect(h.queue.find((m) => m.body.eventType === "platform_import.step")!.delaySeconds).toBeGreaterThanOrEqual(100);
    // The rescheduled message arrives after the wait (simulated by clearing next_run_at).
    h.sq.prepare("UPDATE platform_import_jobs SET next_run_at = 0 WHERE id = ?").run(id);
    await h.drain();
    expect(h.sq.prepare("SELECT status FROM platform_import_jobs WHERE id = ?").get(id)).toMatchObject({ status: "completed" });
    // Page 1 was not imported twice.
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE normalized_email = 'maya@creator.io'").get()).toMatchObject({ n: 1 });

    h.setRoutes(rewardfulRoutes({ rateLimitOnce: "short" }));
    const s2 = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    await h.drain();
    expect(h.sq.prepare("SELECT status FROM platform_import_jobs WHERE id = ?").get(s2.json.data.id)).toMatchObject({ status: "completed" });
    expect(parseRetryAfterMs(new Headers({ "Retry-After": "7" }))).toBe(7000);
    expect(parseRetryAfterMs(new Headers({ "X-RateLimit-Reset": String(Math.floor(Date.now() / 1000) + 20) }))).toBeGreaterThan(15_000);
  });

  it("a rejected key fails the job with a clear message and deletes the key; cancel also deletes it", async () => {
    h.setRoutes(rewardfulRoutes({ unauthorized: true }));
    const bad = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } });
    expect(bad.status).toBe(400);
    expect(bad.json.error.code).toBe("source_auth_failed");
    expect(bad.text).not.toContain(KEY);
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    await h.drain();
    const failed = (await h.call(`/v1/imports/${s.json.data.id}`, { headers: h.owner })).json.data;
    expect(failed).toMatchObject({ status: "failed", keyStored: false });
    expect(failed.failureReason).toContain("Rewardful rejected the API key");
    expect(JSON.stringify(failed)).not.toContain(KEY);

    h.setRoutes(rewardfulRoutes());
    const s2 = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    expect((await h.call(`/v1/imports/${s2.json.data.id}/cancel`, { headers: h.viewer, body: {} })).status).toBe(403);
    const cancelled = await h.call(`/v1/imports/${s2.json.data.id}/cancel`, { headers: h.owner, body: {} });
    expect(cancelled.json.data).toMatchObject({ status: "cancelled", keyStored: false });
    await h.drain();
    expect(h.sq.prepare("SELECT status, api_key_enc FROM platform_import_jobs WHERE id = ?").get(s2.json.data.id)).toMatchObject({ status: "cancelled", api_key_enc: null });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM imported_commissions").get()).toMatchObject({ n: 0 });
    expect((await h.call(`/v1/imports/${s2.json.data.id}/cancel`, { headers: h.owner, body: {} })).status).toBe(409);
  });

  it("emails invitations only when the brand opted in, and only to partners it created", async () => {
    const before = (h.sq.prepare("SELECT COALESCE(MAX(rowid), 0) AS n FROM email_deliveries").get() as { n: number }).n;
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId, options: { notifyPartners: true } } });
    await h.drain();
    const job = (await h.call(`/v1/imports/${s.json.data.id}`, { headers: h.owner })).json.data;
    expect(job).toMatchObject({ status: "completed", options: { notifyPartners: true } });
    expect(job.counts.invitesSent).toBe(2);
    const sent = h.sq.prepare("SELECT to_email FROM email_deliveries WHERE template = 'partner.imported_welcome' AND rowid > ?").all(before) as Array<{ to_email: string }>;
    expect(sent.map((r) => r.to_email).sort()).toEqual(["Maya@Creator.io", "bob@creator.io"].sort());
  });

  it("the scheduled sweep resumes a stalled job without a queue and wipes keys of finished jobs", async () => {
    const { resumePlatformImports } = await import("../packages/api-engine/src/platform-import.js");
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    h.queue.length = 0; // the message was lost
    h.sq.prepare("INSERT INTO platform_import_jobs (id, org_id, program_id, env_mode, source, status, api_key_enc, created_at, updated_at) VALUES ('imp_old', 'org_default', ?, 'live', 'dub', 'completed', 'v2.x.y.z', 1, 1)").run(h.programId);
    const service = new OpenFiliateService(h.env as never, { quota: { check: async () => ({ allowed: true }) }, email: { send: async () => ({ ok: true }) } } as never);
    for (let i = 0; i < 5; i++) await resumePlatformImports({ db: h.db, service, signingSecret: "platform_import_test_secret_32_bytes!!", queue: null });
    expect(h.sq.prepare("SELECT status, api_key_enc FROM platform_import_jobs WHERE id = ?").get(s.json.data.id)).toMatchObject({ status: "completed", api_key_enc: null });
    expect(h.sq.prepare("SELECT api_key_enc FROM platform_import_jobs WHERE id = 'imp_old'").get()).toMatchObject({ api_key_enc: null });
  });

  it("is isolated per workspace and per role, and validates input", async () => {
    expect((await h.call("/v1/imports", { headers: h.viewer, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } })).status).toBe(403);
    expect((await h.call(`/v1/imports?programId=${h.programId}`, { headers: h.viewer })).status).toBe(200);
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId } });
    h.sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_b', 'org_b', 'b@b.test', 'hash', 'B', 'owner', 1, ?)").run(Date.now());
    const other = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signPayloadToken({ sub: "adm_b", orgId: "org_b", role: "owner", scope: "merchant_session", ver: 1, iat: Date.now(), exp: Date.now() + 3600_000 }, "platform_import_test_secret_32_bytes!!")}`,
    };
    const cross = await h.call(`/v1/imports/${s.json.data.id}`, { headers: other });
    expect([403, 404]).toContain(cross.status);
    expect((await h.call(`/v1/imports/${s.json.data.id}/cancel`, { headers: other, body: {} })).status).not.toBe(200);
    expect((await h.call("/v1/imports", { headers: other, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } })).status).not.toBe(200);
    const invalid = await h.call("/v1/imports", { headers: h.owner, body: { source: "evil.example.com", apiKey: "x", programId: "" } });
    expect(invalid.status).toBe(400);
    expect(invalid.json.error.errors.map((e: any) => e.field).sort()).toEqual(["apiKey", "programId", "source"]);
    const fp = await h.call("/v1/imports", { headers: h.owner, body: { source: "firstpromoter", apiKey: KEY, programId: h.programId, dryRun: true } });
    expect(fp.json.error.errors[0].field).toBe("accountId");
    expect(resolveRequiredPermission("POST", "/v1/imports")).toBe("affiliates:write");
    expect(resolveRequiredPermission("GET", "/v1/imports/imp_1")).toBe("affiliates:read");
    expect(resolveRequiredPermission("POST", "/v1/imports/imp_1/cancel")).toBe("affiliates:write");
  });

  it("caps response size and refuses redirects (SSRF-safe fixed hosts)", async () => {
    h.setRoutes([
      (url) => (url.pathname === "/v1/campaigns" ? jsonRes({ data: [] }) : null),
      (url) => (url.pathname === "/v1/affiliates" ? new Response("x".repeat(6 * 1024 * 1024), { status: 200 }) : null),
    ]);
    const big = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } });
    expect(big.status).toBe(502);
    expect(big.json.error.message).toContain("larger than we accept");
    h.setRoutes([(url) => (url.host === "api.getrewardful.com" ? new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/" } }) : null)]);
    const redir = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: h.programId, dryRun: true } });
    expect(redir.status).toBe(502);
    expect(h.calls.some((c) => c.url.host === "169.254.169.254")).toBe(false);
    for (const c of Object.values(PLATFORM_IMPORT_CONNECTORS)) expect(c.host).toMatch(/^[a-z0-9.-]+\.(com|co)$/);
  });
});

// ---------------------------------------------------------------------------
// Every other source: its pagination scheme, auth header and amount units.
// ---------------------------------------------------------------------------
describe("POST /v1/imports from each other source", { timeout: 60_000 }, () => {
  const run = async (source: string, routes: Route[], extra: Record<string, unknown> = {}) => {
    const h = await harness();
    h.setRoutes(routes);
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source, apiKey: KEY, programId: h.programId, ...extra } });
    expect(s.status).toBe(202);
    await h.drain(200);
    const job = (await h.call(`/v1/imports/${s.json.data.id}`, { headers: h.owner })).json.data;
    expect(job.status).toBe("completed");
    expect(job.keyStored).toBe(false);
    const hosts = new Set(h.calls.filter((c) => Object.values(c.headers).some((v) => String(v).includes(KEY) || String(v).includes(btoa(`${KEY}:`)))).map((c) => c.url.host));
    expect([...hosts]).toEqual([PLATFORM_IMPORT_CONNECTORS[source as keyof typeof PLATFORM_IMPORT_CONNECTORS].host]);
    return { h, job };
  };

  it("Tolt: cursor pages, separate links and promo codes, cents as strings", async () => {
    const { h, job } = await run("tolt", [
      (url, init) => {
        if (url.host !== "platform.tolt.com") return null;
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
        const after = url.searchParams.get("starting_after");
        if (url.pathname === "/v2/links") return jsonRes({ success: true, data: [{ id: "l1", value: "tolt-ann", partner_id: "part_1" }], has_more: false, next_cursor: null });
        if (url.pathname === "/v2/promotion-codes") return jsonRes({ success: true, data: [{ id: "pc1", code: "ANN15", partner_id: "part_1" }], has_more: false });
        if (url.pathname === "/v2/partners")
          return after
            ? jsonRes({ data: [{ id: "part_2", email: "two@t.io", first_name: "Two", status: "active" }, { id: "part_3", email: "three@t.io", status: "suspended" }], has_more: false })
            : jsonRes({ data: [{ id: "part_1", email: "ann@t.io", first_name: "Ann", status: "active" }], has_more: true, next_cursor: "part_1" });
        if (url.pathname === "/v2/customers") return jsonRes({ data: [{ id: "cust_1", customer_id: "user_42", email: "c@x.io", status: "active", partner_id: "part_1" }], has_more: false });
        if (url.pathname === "/v2/commissions")
          return jsonRes({
            data: [
              { id: "tc_1", amount: "4900", currency: "usd", status: "paid", partner_id: "part_1", customer_id: "cust_1" },
              { id: "tc_2", amount: "1500", currency: "USD", status: "rejected", partner_id: "part_2" },
            ],
            has_more: false,
          });
        return null;
      },
    ]);
    expect(job.counts.partners.created).toBe(3);
    expect(h.sq.prepare("SELECT referral_handle FROM affiliates WHERE normalized_email = 'ann@t.io'").get()).toMatchObject({ referral_handle: "tolt-ann" });
    expect(h.sq.prepare("SELECT status FROM affiliates WHERE normalized_email = 'three@t.io'").get()).toMatchObject({ status: "paused" });
    expect(h.sq.prepare("SELECT code FROM coupons WHERE code = 'ANN15'").get()).toBeTruthy();
    expect(h.sq.prepare("SELECT external_id FROM customers WHERE external_id = 'user_42'").get()).toBeTruthy();
    expect(h.sq.prepare("SELECT source_id, amount_minor, status FROM imported_commissions ORDER BY source_id").all()).toEqual([
      { source_id: "tc_1", amount_minor: 4900, status: "paid" },
      { source_id: "tc_2", amount_minor: 1500, status: "voided" },
    ]);
  });

  it("FirstPromoter: Account-ID header, short last page, cash commissions only", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({ id: i + 1, email: `p${i + 1}@fp.io`, name: `P${i + 1}`, promoter_campaigns: [{ campaign_id: 7, state: "accepted", ref_token: `fp${i + 1}` }] }));
    const { h, job } = await run(
      "firstpromoter",
      [
        (url, init) => {
          if (url.host !== "api.firstpromoter.com") return null;
          expect((init.headers as Record<string, string>)["Account-ID"]).toBe("acc_77");
          const page = Number(url.searchParams.get("page"));
          if (url.pathname === "/api/v2/company/promoters") return jsonRes(page === 1 ? { data: page1 } : { data: [{ id: 101, email: "last@fp.io", promoter_campaigns: [{ ref_token: "last", coupon: "LAST5" }] }] });
          if (url.pathname === "/api/v2/company/referrals") return jsonRes([{ id: 9, uid: "cus_FP9", email: "r@x.io", state: "active", promoter_campaign: { promoter_id: 1 } }]);
          if (url.pathname === "/api/v2/company/commissions")
            return jsonRes([
              { id: 1, status: "approved", is_paid: true, amount: 5000, unit: "cash", promoter_campaign: { promoter_id: 1 }, referral: { id: 9 } },
              { id: 2, status: "approved", is_paid: false, amount: 700, unit: "credits", promoter_campaign: { promoter_id: 1 } },
            ]);
          return null;
        },
      ],
      { accountId: "acc_77" },
    );
    expect(job.counts.partners.created).toBe(101);
    expect(h.sq.prepare("SELECT referral_handle FROM affiliates WHERE normalized_email = 'last@fp.io'").get()).toMatchObject({ referral_handle: "last" });
    expect(h.sq.prepare("SELECT stripe_customer_id FROM customers WHERE stripe_customer_id = 'cus_FP9'").get()).toBeTruthy();
    expect(h.sq.prepare("SELECT amount_minor, status, currency FROM imported_commissions").all()).toEqual([{ amount_minor: 5000, status: "paid", currency: "USD" }]);
  });

  it("PartnerStack: Basic public:secret, starting_after keys, has_more", async () => {
    const { h, job } = await run("partnerstack", [
      (url, init) => {
        if (url.host !== "api.partnerstack.com") return null;
        expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa(`${KEY}:`)}`);
        const after = url.searchParams.get("starting_after");
        if (url.pathname === "/api/v2/partnerships")
          return jsonRes({
            data: after
              ? { items: [{ key: "ps_2", email: "kid@ps.io", partner_key: "kid", parent_partnership_key: "ps_1", approved_status: "approved" }], has_more: false, total: 2 }
              : { items: [{ key: "ps_1", email: "mom@ps.io", partner_key: "mom", approved_status: "approved" }], has_more: true, total: 2 },
          });
        if (url.pathname === "/api/v2/customers") return jsonRes({ data: { items: [{ key: "c1", customer_key: "acct_1", provider_key: "cus_PS1", partnership_key: "ps_2" }], has_more: false } });
        if (url.pathname === "/api/v2/rewards")
          return jsonRes({ data: { items: [{ key: "r1", amount: 2500, currency: "USD", reward_status: "approved", partnership: { key: "ps_2" }, customer: { key: "c1" } }], has_more: false } });
        return null;
      },
    ]);
    expect(job.counts.partners.created).toBe(2);
    // 2-tier parent kept (self-host plans allow it).
    expect(job.counts.parents.linked).toBe(1);
    const kid = h.sq.prepare("SELECT parent_affiliate_id FROM affiliates WHERE normalized_email = 'kid@ps.io'").get() as any;
    expect(kid.parent_affiliate_id).toBe((h.sq.prepare("SELECT id FROM affiliates WHERE normalized_email = 'mom@ps.io'").get() as any).id);
    expect(h.sq.prepare("SELECT status FROM imported_commissions WHERE source_id = 'r1'").get()).toMatchObject({ status: "approved" });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions").get()).toMatchObject({ n: 0 });
  });

  it("Dub: bare arrays, stops on a short page, partner earnings in cents", async () => {
    const { h, job } = await run("dub", [
      (url, init) => {
        if (url.host !== "api.dub.co") return null;
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
        if (url.pathname === "/partners") return jsonRes([{ id: "pn_1", email: "d@dub.io", name: "Dee", status: "approved", links: [{ key: "dee" }] }]);
        if (url.pathname === "/customers") return jsonRes([{ id: "cus_d1", externalId: "u1", stripeCustomerId: "cus_D1", partner: { id: "pn_1" } }, { id: "cus_d2", externalId: "u2" }]);
        if (url.pathname === "/commissions")
          return jsonRes([
            { id: "cm_1", earnings: 1200, amount: 12000, currency: "usd", status: "paid", partner: { id: "pn_1" }, customer: { id: "cus_d1" } },
            { id: "cm_2", earnings: 300, currency: "usd", status: "fraud", partner: { id: "pn_1" } },
          ]);
        return null;
      },
    ]);
    expect(job.counts.customers.created).toBe(1);
    expect(h.sq.prepare("SELECT referral_handle FROM affiliates WHERE normalized_email = 'd@dub.io'").get()).toMatchObject({ referral_handle: "dee" });
    expect(h.sq.prepare("SELECT source_id, amount_minor, status FROM imported_commissions ORDER BY source_id").all()).toEqual([
      { source_id: "cm_1", amount_minor: 1200, status: "paid" },
      { source_id: "cm_2", amount_minor: 300, status: "voided" },
    ]);
    expect(h.calls.filter((c) => c.url.pathname === "/partners")).toHaveLength(1);
  });

  it("Tapfiliate: Link rel=next pages, decimal amounts converted to minor units", async () => {
    const { h } = await run("tapfiliate", [
      (url, init) => {
        if (url.host !== "api.tapfiliate.com") return null;
        expect((init.headers as Record<string, string>)["X-Api-Key"]).toBe(KEY);
        const page = Number(url.searchParams.get("page") ?? "1");
        if (url.pathname === "/1.6/affiliates/")
          return page === 1
            ? jsonRes([{ id: "janejameson", email: "jane@tap.io", firstname: "Jane" }], { Link: '<https://api.tapfiliate.com/1.6/affiliates/?page=2>; rel="next"' })
            : jsonRes([{ id: "joe", email: "joe@tap.io" }]);
        if (url.pathname === "/1.6/customers/") return jsonRes([{ id: "tc1", customer_id: "cus_T1", status: "paying", affiliate: { id: "joe" } }]);
        if (url.pathname === "/1.6/commissions/")
          return jsonRes([
            { id: 11, amount: 12.5, currency: "EUR", approved: true, payout: { id: "p1" }, affiliate: { id: "janejameson" } },
            { id: 12, amount: "3.10", currency: "USD", approved: null, affiliate: { id: "joe" } },
          ]);
        return null;
      },
    ]);
    expect(h.sq.prepare("SELECT referral_handle FROM affiliates WHERE normalized_email = 'joe@tap.io'").get()).toMatchObject({ referral_handle: "joe" });
    expect(h.sq.prepare("SELECT source_id, amount_minor, currency, status FROM imported_commissions ORDER BY source_id").all()).toEqual([
      { source_id: "11", amount_minor: 1250, currency: "EUR", status: "paid" },
      { source_id: "12", amount_minor: 310, currency: "USD", status: "pending" },
    ]);
  });

  it("Partnero: links.next pagination, decimal rewards, non-cash skipped", async () => {
    const { h, job } = await run("partnero", [
      (url, init) => {
        if (url.host !== "api.partnero.com") return null;
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
        const page = Number(url.searchParams.get("page") ?? "1");
        if (url.pathname === "/v1/partners")
          return jsonRes(
            page === 1
              ? { data: [{ id: "pk1", email: "a@pn.io", name: "A", status: "active" }], links: { next: "https://api.partnero.com/v1/partners?page=2" } }
              : { data: [{ id: "pk2", email: "b@pn.io", name: "B", status: "active" }], links: { next: null } },
          );
        if (url.pathname === "/v1/customers") return jsonRes({ data: [{ key: "cust_9", partner: "pk2", email: "z@x.io" }], links: { next: null } });
        if (url.pathname === "/v1/rewards")
          return jsonRes({
            data: [
              { id: "rw1", partner: "pk2", customer: "cust_9", amount: 20.0, amount_units: "usd", is_currency: true, payout_status: "available" },
              { id: "rw2", partner: "pk2", amount: 5, amount_units: "points", is_currency: false, payout_status: "paid" },
            ],
            links: { next: null },
          });
        return null;
      },
    ]);
    expect(job.counts.partners.created).toBe(2);
    expect(h.sq.prepare("SELECT amount_minor, status FROM imported_commissions").all()).toEqual([{ amount_minor: 2000, status: "approved" }]);
  });
});

// ---------------------------------------------------------------------------
// Security follow-up: what may become payable, retries, cross-program, invitation quota.
// ---------------------------------------------------------------------------
describe("platform import money and email safety", { timeout: 90_000 }, () => {
  const start = async (h: Awaited<ReturnType<typeof harness>>, source: string, programId: string, extra: Record<string, unknown> = {}) => {
    const s = await h.call("/v1/imports", { headers: h.owner, body: { source, apiKey: KEY, programId, ...extra } });
    expect(s.status).toBe(202);
    await h.drain(200);
    return (await h.call(`/v1/imports/${s.json.data.id}`, { headers: h.owner })).json.data;
  };
  const payable = { options: { unpaidApprovedAs: "payable" } };

  it("Dub 'processed' (already in a Dub payout) is paid history, never payable", async () => {
    const h = await harness();
    h.setRoutes([
      (url) => {
        if (url.host !== "api.dub.co") return null;
        if (url.pathname === "/partners") return jsonRes([{ id: "pn_1", email: "d@dub.io", name: "Dee", status: "approved", links: [{ key: "dee" }] }]);
        if (url.pathname === "/customers") return jsonRes([]);
        if (url.pathname === "/commissions")
          return jsonRes([
            { id: "cm_p", earnings: 4000, currency: "usd", status: "processed", partner: { id: "pn_1" } },
            { id: "cm_h", earnings: 500, currency: "usd", status: "hold", partner: { id: "pn_1" } },
          ]);
        return null;
      },
    ]);
    expect(PLATFORM_IMPORT_CONNECTORS.dub.statusMapping.processed).toBe("paid");
    const job = await start(h, "dub", h.programId, payable);
    expect(job.counts.commissions).toMatchObject({ history: 2, payable: 0 });
    expect(h.sq.prepare("SELECT status, payout_excluded FROM imported_commissions WHERE source_id = 'cm_p'").get()).toMatchObject({ status: "paid", payout_excluded: 1 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions").get()).toMatchObject({ n: 0 });
  });

  it("a commission with no stated currency stays history (reason counted, shown in the preview); decimals follow ISO 4217", async () => {
    // FirstPromoter never states a currency.
    const fp = await harness();
    fp.setRoutes([
      (url) => {
        if (url.host !== "api.firstpromoter.com") return null;
        if (url.pathname === "/api/v2/company/promoters") return jsonRes({ data: [{ id: 1, email: "p1@fp.io", name: "P1", promoter_campaigns: [{ state: "accepted", ref_token: "pone" }] }] });
        if (url.pathname === "/api/v2/company/referrals") return jsonRes([]);
        if (url.pathname === "/api/v2/company/commissions") return jsonRes([{ id: 5, status: "approved", is_paid: false, amount: 2500, unit: "cash", promoter_campaign: { promoter_id: 1 } }]);
        if (url.pathname === "/api/v2/company/campaigns") return jsonRes([]);
        return null;
      },
    ]);
    const preview = await fp.call("/v1/imports", { headers: fp.owner, body: { source: "firstpromoter", apiKey: KEY, accountId: "acc_1", programId: fp.programId, dryRun: true, ...payable } });
    expect(preview.status).toBe(200);
    expect(preview.json.commissionTreatment).toMatchObject({ checked: 1, payable: 0, history: 1, historyReasons: { currency_not_reported: 1 } });
    expect(preview.json.samples.commissions[0]).toMatchObject({ treatment: "history", historyReason: "currency_not_reported" });
    expect(preview.json.warnings.join(" ")).toMatch(/stay history only/);
    const job = await start(fp, "firstpromoter", fp.programId, { accountId: "acc_1", ...payable });
    expect(job.counts.commissions).toMatchObject({ history: 1, payable: 0, historyReasons: { currency_not_reported: 1 } });
    expect(job.errors.map((e: any) => e.message).join(" ")).toContain("does not say which currency");
    expect(fp.sq.prepare("SELECT COUNT(*) AS n FROM commissions").get()).toMatchObject({ n: 0 });

    // Tapfiliate into a JPY program: a stated JPY amount is payable with 0 decimals; one without a
    // currency stays history and is converted with the program currency's decimals (not USD's).
    const tap = await harness();
    const jpy = await tap.call("/v1/programs", { headers: tap.owner, body: { name: "Yen", primaryLandingUrl: "https://yen.example.jp", currency: "JPY", holdWindowDays: 0 } });
    const jpyId = String(jpy.json.data?.id ?? jpy.json.id);
    tap.setRoutes([
      (url) => {
        if (url.host !== "api.tapfiliate.com") return null;
        if (url.pathname === "/1.6/affiliates/") return jsonRes([{ id: "ken", email: "ken@tap.io", firstname: "Ken" }]);
        if (url.pathname === "/1.6/customers/") return jsonRes([]);
        if (url.pathname === "/1.6/commissions/")
          return jsonRes([
            { id: 21, amount: "1200", currency: "JPY", approved: true, payout: null, affiliate: { id: "ken" } },
            { id: 22, amount: 800, approved: true, payout: null, affiliate: { id: "ken" } },
            { id: 23, amount: 9.5, currency: "USD", approved: true, payout: null, affiliate: { id: "ken" } },
          ]);
        return null;
      },
    ]);
    const tj = await start(tap, "tapfiliate", jpyId, payable);
    expect(tj.counts.commissions).toMatchObject({ history: 3, payable: 1, historyReasons: { currency_not_reported: 1, currency_mismatch: 1 } });
    expect(tap.sq.prepare("SELECT source_id, amount_minor, currency, payout_excluded FROM imported_commissions ORDER BY source_id").all()).toEqual([
      { source_id: "21", amount_minor: 1200, currency: "JPY", payout_excluded: 0 },
      { source_id: "22", amount_minor: 800, currency: "JPY", payout_excluded: 1 },
      { source_id: "23", amount_minor: 950, currency: "USD", payout_excluded: 1 },
    ]);
    expect(tap.sq.prepare("SELECT amount_minor, currency FROM commissions").all()).toEqual([{ amount_minor: 1200, currency: "JPY" }]);
  });

  it("a payable commission whose grant failed is granted on the next run (not stuck as 'already imported')", async () => {
    const h = await harness();
    h.setRoutes(rewardfulRoutes());
    // Maya exists already but is paused, so the first grant fails after the history row is written.
    const maya = await h.call("/v1/affiliates", { headers: h.owner, body: { programId: h.programId, email: "maya@creator.io", displayName: "Maya", referralHandle: "maya", status: "active" } });
    h.sq.prepare("UPDATE affiliates SET status = 'paused', email_verified_at = 1 WHERE id = ?").run(maya.json.data.id);
    const first = await start(h, "rewardful", h.programId, payable);
    expect(first.counts.commissions).toMatchObject({ payable: 0, historyReasons: { grant_failed: 1 } });
    expect(h.sq.prepare("SELECT payout_excluded, payable_commission_id FROM imported_commissions WHERE source_id = 'rw_com_2'").get()).toMatchObject({ payout_excluded: 0, payable_commission_id: null });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions").get()).toMatchObject({ n: 0 });

    h.sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(maya.json.data.id);
    const second = await start(h, "rewardful", h.programId, payable);
    expect(second.counts.commissions).toMatchObject({ alreadyImported: 4, payable: 1 });
    expect(h.sq.prepare("SELECT payable_commission_id IS NOT NULL AS linked FROM imported_commissions WHERE source_id = 'rw_com_2'").get()).toMatchObject({ linked: 1 });
    // A third run changes nothing (idempotent grant, already linked).
    await start(h, "rewardful", h.programId, payable);
    expect(h.sq.prepare("SELECT status, amount_minor FROM commissions").all()).toEqual([{ status: "approved", amount_minor: 2000 }]);
  });

  it("money earned elsewhere waits until a partner who typed the email themselves has confirmed it", async () => {
    const h = await harness();
    h.setRoutes(rewardfulRoutes());
    const maya = await h.call("/v1/affiliates", { headers: h.owner, body: { programId: h.programId, email: "maya@creator.io", displayName: "Maya", referralHandle: "maya", status: "active" } });
    const first = await start(h, "rewardful", h.programId, payable);
    expect(first.counts.commissions).toMatchObject({ payable: 0, historyReasons: { partner_unverified: 1 } });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions").get()).toMatchObject({ n: 0 });
    h.sq.prepare("UPDATE affiliates SET email_verified_at = 1 WHERE id = ?").run(maya.json.data.id);
    expect((await start(h, "rewardful", h.programId, payable)).counts.commissions).toMatchObject({ payable: 1 });
  });

  it("the same source commission is payable in only one program of the workspace", async () => {
    const h = await harness();
    h.setRoutes(rewardfulRoutes());
    const p2 = await h.call("/v1/programs", { headers: h.owner, body: { name: "Acme Two", primaryLandingUrl: "https://two.acme.io", holdWindowDays: 0 } });
    const program2 = String(p2.json.data?.id ?? p2.json.id);
    const a = await start(h, "rewardful", h.programId, payable);
    expect(a.counts.commissions.payable).toBe(1);
    const preview = await h.call("/v1/imports", { headers: h.owner, body: { source: "rewardful", apiKey: KEY, programId: program2, dryRun: true, ...payable } });
    expect(preview.json.commissionTreatment.historyReasons).toMatchObject({ held_by_other_program: 1 });
    const b = await start(h, "rewardful", program2, payable);
    expect(b.counts.commissions).toMatchObject({ payable: 0, historyReasons: { held_by_other_program: 1 } });
    expect(b.errors.map((e: any) => e.message).join(" ")).toContain("another program in this workspace");
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM commissions WHERE org_id = 'org_default'").get()).toMatchObject({ n: 1 });
    // Its history is still imported into the second program.
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM imported_commissions WHERE program_id = ?").get(program2)).toMatchObject({ n: 4 });
  });

  it("invitations count against the workspace's daily automation email quota and stop at it", async () => {
    const h = await harness();
    h.setRoutes(rewardfulRoutes());
    const ins = h.sq.prepare(
      "INSERT INTO email_deliveries (id, org_id, template, to_email, from_name, subject, html_body, text_body, status, created_at) VALUES (?, 'org_default', 'trigger.t1', 'x@y.io', 'A', 's', 'h', 't', 'delivered', ?)",
    );
    for (let i = 0; i < 999; i++) ins.run(`evt_q${i}`, Date.now() - 1000);
    const job = await start(h, "rewardful", h.programId, { options: { notifyPartners: true } });
    expect(job.status).toBe("completed");
    expect(job.counts.invitesSent).toBe(1);
    expect(job.counts.invitesNotSent).toBe(2);
    expect(job.errors.map((e: any) => e.message).join(" ")).toContain("limit of 1000 automated emails a day");
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM email_deliveries WHERE template = 'partner.imported_welcome'").get()).toMatchObject({ n: 1 });
    expect(h.sq.prepare("SELECT COUNT(*) AS n FROM email_deliveries WHERE org_id = 'org_default' AND (template LIKE 'trigger.%' OR template = 'partner.imported_welcome') AND created_at > ?").get(Date.now() - 86_400_000)).toMatchObject({ n: 1000 });
  });

  it("Tolt refund entries are never payable; Tapfiliate partners awaiting approval import as pending", async () => {
    const t = await harness();
    t.setRoutes([
      (url) => {
        if (url.host !== "platform.tolt.com") return null;
        if (url.pathname === "/v2/links" || url.pathname === "/v2/promotion-codes" || url.pathname === "/v2/customers") return jsonRes({ data: [], has_more: false });
        if (url.pathname === "/v2/partners") return jsonRes({ data: [{ id: "part_1", email: "ann@t.io", first_name: "Ann", status: "active" }], has_more: false });
        if (url.pathname === "/v2/commissions")
          return jsonRes({
            data: [
              { id: "tc_ok", amount: "1000", currency: "USD", status: "approved", type: "sale", partner_id: "part_1" },
              { id: "tc_ref", amount: "1000", currency: "USD", status: "approved", type: "refund", partner_id: "part_1" },
              { id: "tc_neg", amount: "-700", currency: "USD", status: "approved", partner_id: "part_1" },
            ],
            has_more: false,
          });
        return null;
      },
    ]);
    const job = await start(t, "tolt", t.programId, payable);
    expect(job.counts.commissions).toMatchObject({ history: 3, payable: 1 });
    expect(t.sq.prepare("SELECT source_id, status, payout_excluded FROM imported_commissions ORDER BY source_id").all()).toEqual([
      { source_id: "tc_neg", status: "voided", payout_excluded: 1 },
      { source_id: "tc_ok", status: "approved", payout_excluded: 0 },
      { source_id: "tc_ref", status: "voided", payout_excluded: 1 },
    ]);
    expect(t.sq.prepare("SELECT amount_minor FROM commissions").all()).toEqual([{ amount_minor: 1000 }]);

    const tap = await harness();
    tap.setRoutes([
      (url) => {
        if (url.host !== "api.tapfiliate.com") return null;
        if (url.pathname === "/1.6/programs/") return jsonRes([{ id: "prog_1", title: "Main" }]);
        if (url.pathname === "/1.6/programs/prog_1/affiliates/")
          return jsonRes([
            { approved: null, affiliate: { id: "waiting", email: "wait@tap.io", firstname: "W" } },
            { approved: true, affiliate: { id: "okay", email: "ok@tap.io", firstname: "O" } },
            { approved: false, affiliate: { id: "nope", email: "no@tap.io", firstname: "N" } },
          ]);
        if (url.pathname === "/1.6/customers/" || url.pathname === "/1.6/commissions/") return jsonRes([]);
        return null;
      },
    ]);
    await start(tap, "tapfiliate", tap.programId, { options: { sourceProgramId: "prog_1", notifyPartners: true } });
    expect(tap.sq.prepare("SELECT normalized_email, status FROM affiliates WHERE normalized_email LIKE '%@tap.io' ORDER BY normalized_email").all()).toEqual([
      { normalized_email: "no@tap.io", status: "rejected" },
      { normalized_email: "ok@tap.io", status: "active" },
      { normalized_email: "wait@tap.io", status: "pending" },
    ]);
    // Only the approved one is invited.
    expect(tap.sq.prepare("SELECT to_email FROM email_deliveries WHERE template = 'partner.imported_welcome'").all()).toEqual([{ to_email: "ok@tap.io" }]);
  });

  it("approved commissions already in a payout or not yet final stay history (PartnerStack invoiced, Tapfiliate not final)", async () => {
    const ps = await harness();
    ps.setRoutes([
      (url) => {
        if (url.host !== "api.partnerstack.com") return null;
        if (url.pathname === "/api/v2/partnerships") return jsonRes({ data: { items: [{ key: "ps_1", email: "mom@ps.io", partner_key: "mom", approved_status: "approved" }], has_more: false } });
        if (url.pathname === "/api/v2/customers") return jsonRes({ data: { items: [], has_more: false } });
        if (url.pathname === "/api/v2/rewards")
          return jsonRes({
            data: {
              items: [
                { key: "r_free", amount: 1000, currency: "USD", reward_status: "approved", partnership: { key: "ps_1" } },
                { key: "r_inv", amount: 2000, currency: "USD", reward_status: "approved", partnership: { key: "ps_1" }, invoice: { key: "inv_1", status: "charge_pending" } },
              ],
              has_more: false,
            },
          });
        return null;
      },
    ]);
    const a = await start(ps, "partnerstack", ps.programId, payable);
    expect(a.counts.commissions).toMatchObject({ history: 2, payable: 1 });
    expect(ps.sq.prepare("SELECT status, source_status FROM imported_commissions WHERE source_id = 'r_inv'").get()).toMatchObject({ status: "pending", source_status: "approved (invoiced)" });
    expect(ps.sq.prepare("SELECT amount_minor FROM commissions").all()).toEqual([{ amount_minor: 1000 }]);

    const tap = await harness();
    tap.setRoutes([
      (url) => {
        if (url.host !== "api.tapfiliate.com") return null;
        if (url.pathname === "/1.6/affiliates/") return jsonRes([{ id: "joe", email: "joe@tap.io" }]);
        if (url.pathname === "/1.6/customers/") return jsonRes([]);
        if (url.pathname === "/1.6/commissions/")
          return jsonRes([
            { id: 31, amount: 5, currency: "USD", approved: true, final: false, payout: null, affiliate: { id: "joe" } },
            { id: 32, amount: 7, currency: "USD", approved: true, final: true, payout: null, affiliate: { id: "joe" } },
          ]);
        return null;
      },
    ]);
    const b = await start(tap, "tapfiliate", tap.programId, payable);
    expect(b.counts.commissions).toMatchObject({ history: 2, payable: 1 });
    expect(tap.sq.prepare("SELECT amount_minor FROM commissions").all()).toEqual([{ amount_minor: 700 }]);
  });
});
