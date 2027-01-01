/** A payout run that waits for the brand is on every to-do list until it is paid. */
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { createSingleTenantPorts } from "../apps/self-host/src/index.js";
import { recordSinglePayoutWaiting } from "../packages/api-engine/src/payout-readiness.js";
import { OpenFiliateService } from "../packages/api-engine/src/service.js";
import { twoBrands } from "./helpers/two-brands.js";

type World = Awaited<ReturnType<typeof twoBrands>>;
let w: World;
const get = async (path: string, headers?: Record<string, string>) => w.ok(await w.call("GET", path, undefined, headers), path);
const run = async (id: string, program: string, partners: Array<[string, number, string]>, over: Record<string, unknown> = {}) => {
  const row = { id, org_id: "org_default", program_id: program, env_mode: "live", currency: "USD", execution_mode: "manual_export", status: "draft", affiliate_count: partners.length, total_amount_minor: 999_999, created_at: 1_000, ...over };
  const put = (table: string, r: Record<string, unknown>) =>
    w.sq.prepare(`INSERT INTO ${table} (${Object.keys(r).join(",")}) VALUES (${Object.keys(r).map(() => "?").join(",")})`).run(...(Object.values(r) as never[]));
  put("payout_batches", row);
  partners.forEach(([affiliate, amount, status], n) => put("payout_items", { id: `${id}_${n}`, org_id: "org_default", batch_id: id, affiliate_id: affiliate, currency: "USD", amount_minor: amount, payout_rail: "manual", status, created_at: 1_000 }));
};

describe("payout runs waiting for the brand", () => {
  beforeAll(async () => {
    w = await twoBrands();
    const ada = await w.partner(w.alpha, "ada");
    const ben = await w.partner(w.alpha, "ben");
    const bea = await w.partner(w.beta, "bea");
    await run("run_hand", w.alpha, [[ada, 7_000, "sent"], [ben, 3_000, "settled"]]);
    await run("run_invoice", w.beta, [[bea, 5_000, "locked"]], { status: "awaiting_funding", execution_mode: "cloud_auto_payout" });
    await run("run_done", w.alpha, [[ada, 1_000, "settled"]], { status: "completed" });
    await run("run_sending", w.alpha, [[ada, 1_000, "sent"]], { status: "processing", execution_mode: "self_managed_api" });
    await run("run_test", w.alpha, [[ada, 1_000, "locked"]], { env_mode: "test" });
  });

  it("counts what is still unpaid, in the program it belongs to", async () => {
    const queue = await get(`/v1/review-queue?programId=${w.alpha}`);
    expect(queue.openPayoutRuns).toEqual([{ batchId: "run_hand", programId: w.alpha, status: "draft", executionMode: "manual_export", partnerCount: 1, amountMinor: 7_000, currency: "USD", createdAt: 1_000 }]);
    expect(queue.totalOpen).toBe(1);
    expect((await get(`/v1/programs/${w.beta}/payout-readiness`)).openPayoutRuns.map((r: any) => r.batchId)).toEqual(["run_invoice"]);
  });

  it("shows in the badge of every program, so a run in another brand isn't forgotten", async () => {
    const rows = (await get("/v1/analytics/programs")).data;
    expect(Object.fromEntries(rows.map((p: any) => [p.programId, p.toReview]))).toEqual({ [w.alpha]: 1, [w.beta]: 1 });
  });

  it("isn't told to someone who may not see money", async () => {
    const key = await w.key({ programId: w.alpha, scopes: ["affiliates:read"] });
    const queue = await get("/v1/review-queue", key);
    expect(queue.openPayoutRuns).toEqual([]);
  });

  it("a single withdrawal waits for its invoice like a full run does, and never moves a run that is further on", async () => {
    const waiting = { awaitingFunding: true, merchantStripeInvoiceId: "inv_1", results: [{ status: "awaiting_funding" }] };
    const record = (batchId: string, executionMode: string, dispatch: typeof waiting | { results: Array<{ status: string }> }) => recordSinglePayoutWaiting(w.db, { orgId: "org_default", batchId, executionMode, dispatch });
    await run("run_single", w.beta, [], { status: "processing", execution_mode: "cloud_auto_payout" });
    expect(await record("run_single", "cloud_auto_payout", waiting)).toBe("awaiting_funding");
    expect(w.sq.prepare("SELECT merchant_stripe_invoice_id AS i FROM payout_batches WHERE id = 'run_single'").get()).toEqual({ i: "inv_1" });
    expect(await record("run_done", "cloud_auto_payout", waiting)).toBe("completed");
    expect(await record("run_sending", "self_managed_api", { results: [{ status: "sent" }] })).toBe("processing");
  });

  it("emails the team once when partners wait for money, again for something new, and every three days", async () => {
    const service = new OpenFiliateService(w.env as never, createSingleTenantPorts(w.env as never));
    const mails = () => w.sq.prepare("SELECT subject, text_body FROM email_deliveries WHERE template = 'merchant.payouts_waiting' ORDER BY created_at, rowid").all() as Array<Record<string, string>>;
    const sweep = (now: number) => service.runApplicationReviewSweep(w.db, { now, reviewOrigin: "https://aff.acme.io" });
    const hour = 3_600_000;
    const t0 = Date.now();
    await sweep(t0);
    await sweep(t0 + hour);
    // Alpha's run to pay by hand; Beta's invoice has its own email, the test run nobody has to pay.
    expect(mails().map((m) => m.subject)).toEqual(["Payouts are waiting for you in Alpha"]);
    expect(mails()[0]!.text_body).toContain("1 payout run to pay ($70.00). Send the money, then mark the run as paid");
    expect(mails()[0]!.text_body).toContain(`/app/payouts?org=org_default&program=${w.alpha}`);

    // A run a teammate just made is theirs to pay; one the schedule made is news after an hour.
    const cid = await w.partner(w.alpha, "cid");
    await run("run_own", w.alpha, [[cid, 2_000, "sent"]], { created_at: t0 + hour, created_by_user_id: "adm_two" });
    await sweep(t0 + 4 * hour);
    expect(mails()).toHaveLength(1);
    await run("run_monthly", w.alpha, [[cid, 2_500, "sent"]], { created_at: t0 + 4 * hour, created_by_user_id: "cron_scheduler" });
    await sweep(t0 + 6 * hour);
    expect(mails()).toHaveLength(2);
    expect(mails()[1]!.text_body).toContain("2 payout runs to pay ($95.00)");
  });

  it("a sale sent with a partner's name says so, and isn't proof that the tracking script works", async () => {
    await w.partner(w.beta, "dee");
    w.ok(await w.call("POST", "/v1/conversions", { programId: w.beta, externalOrderId: "o-named", customerExternalId: "c-named", amountMinor: 5_000, currency: "USD", referralHandle: "dee" }), "sale");
    const orders = (await get(`/v1/conversions?programId=${w.beta}`)).data;
    expect(orders.find((o: any) => o.external_order_id === "o-named").attribution_method).toBe("partner_name");
    const clicks = (await get(`/v1/analytics/tracking-health?programId=${w.beta}`)).data.checks.find((h: any) => h.id === "clicks_arriving");
    expect(clicks.value).toBeNull();
    expect(clicks.status).not.toBe("ok");
  });
});

describe("emails the workspace sent, by brand", () => {
  it("lists a brand's own emails and the workspace's, and only the brand's for someone limited to it", async () => {
    const put = (id: string, program: string | null, at: number) =>
      w.sq.prepare("INSERT INTO email_deliveries (id, org_id, template, to_email, from_name, subject, html_body, text_body, status, created_at, program_id) VALUES (?, 'org_default', 'partner.welcome', 'x@y.test', 'B', ?, '', '', 'delivered', ?, ?)").run(id, id, at, program);
    put("mail_alpha", w.alpha, 9_000_000_000_003);
    put("mail_beta", w.beta, 9_000_000_000_002);
    put("mail_old", null, 9_000_000_000_001);
    const ids = (rows: any) => rows.data.map((r: any) => r.id).filter((id: string) => id.startsWith("mail_"));
    expect(ids(await get("/v1/emails"))).toEqual(["mail_alpha", "mail_beta", "mail_old"]);
    expect(ids(await get(`/v1/emails?programId=${w.alpha}`))).toEqual(["mail_alpha", "mail_old"]);
    const key = await w.key({ programId: w.alpha, scopes: ["affiliates:read"] });
    expect(ids(await get("/v1/emails", key))).toEqual(["mail_alpha"]);
    expect((await w.call("GET", `/v1/emails?programId=${w.beta}`, undefined, key)).status).toBe(403);
  });

  it("knows the brand of an email from the moment it is sent", async () => {
    const service = new OpenFiliateService(w.env as never, createSingleTenantPorts(w.env as never));
    await service.dispatchAndLogEmail(w.db, { orgId: "org_default", programId: w.beta, template: "partner.test", to: "bea@y.test", fromName: "Beta", subject: "For Beta", html: "", text: "" } as never);
    expect(w.sq.prepare("SELECT program_id AS p FROM email_deliveries WHERE subject = 'For Beta'").get()).toEqual({ p: w.beta });
  });
});

describe("the smallest payout of a program", () => {
  const minimums = async (program: string) => ({
    payouts: (await get(`/v1/programs/${program}/payout-readiness`)).minPayoutMinor,
    copy: (w.sq.prepare("SELECT auto_settle_threshold_minor AS m FROM payout_rail_configs WHERE program_id = ?").get(program) as any)?.m,
    signUp: (w.sq.prepare("SELECT min_payout_minor AS m FROM programs WHERE id = ?").get(program) as any).m,
  });

  it("is the same everywhere, wherever it was changed last", async () => {
    const made = await w.ok(await w.call("POST", "/v1/programs", { name: "Gamma", slug: "gamma", currency: "USD", primaryLandingUrl: "https://gamma.test", minPayoutMinor: 4_000 }), "create");
    const id = made.id ?? made.data?.id ?? made.program?.id;
    await w.ok(await w.call("PUT", `/v1/programs/${id}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "manual", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 3_000 }), "payout settings");
    expect(await minimums(id)).toEqual({ payouts: 3_000, copy: 3_000, signUp: 3_000 });
    await w.ok(await w.call("PATCH", `/v1/programs/${id}`, { minPayoutMinor: 1_000 }), "program settings");
    expect(await minimums(id)).toEqual({ payouts: 1_000, copy: 1_000, signUp: 1_000 });
  });

  it("follows the program where the two already differ from before", async () => {
    w.sq.prepare("UPDATE programs SET min_payout_minor = 2500 WHERE id = ?").run(w.alpha);
    w.sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, auto_settle_threshold_minor, updated_at) VALUES (?, 'org_default', 9000, 1) ON CONFLICT(program_id) DO UPDATE SET auto_settle_threshold_minor = 9000").run(w.alpha);
    expect((await minimums(w.alpha)).payouts).toBe(2_500);
  });
});
