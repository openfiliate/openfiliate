/** An automation that can't do its job says so, and every automation the event belongs to runs. */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { createSingleTenantPorts } from "../apps/self-host/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { twoBrands } from "./helpers/two-brands.js";

const ctx = { orgId: "org_default", envMode: "live" } as never;

async function shop() {
  const w = await twoBrands();
  const service = new OpenFiliateService(w.env as never, createSingleTenantPorts(w.env as never));
  const rule = (id: string, event: string, action: string, config: Record<string, unknown>, program = w.alpha) =>
    w.sq
      .prepare("INSERT INTO automation_triggers (id, org_id, program_id, name, event_type, filter_expression_json, action_type, action_config_json, active, created_at) VALUES (?, 'org_default', ?, ?, ?, '{}', ?, ?, 1, ?)")
      .run(id, program, id, event, action, JSON.stringify(config), Date.now());
  const listed = async (id: string) => ((await w.call("GET", `/v1/triggers?programId=${w.alpha}`)).json.data as any[]).find((t) => t.id === id);
  return { ...w, service, rule, listed };
}
afterEach(() => vi.unstubAllGlobals());

describe("what an automation's last run did", () => {
  it("names an address that answers with an error, and clears it once it works", async () => {
    const w = await shop();
    w.rule("trg_slack", "commission.matured", "slack_notify", { webhookUrl: "https://hooks.slack.com/services/T/B/x" });
    expect(await w.listed("trg_slack")).toMatchObject({ last_run_at: null, last_problem: null, runnable: true });
    let status = 404;
    vi.stubGlobal("fetch", async () => new Response("", { status }));
    expect(await w.service.executeMatchingTriggers(w.db, ctx, w.alpha, "commission.matured", {})).toBe(0);
    expect((await w.listed("trg_slack")).last_problem).toBe("http_404");
    status = 200;
    expect(await w.service.executeMatchingTriggers(w.db, ctx, w.alpha, "commission.matured", {})).toBe(1);
    expect((await w.listed("trg_slack")).last_problem).toBeNull();
  });

  it("one that fails doesn't keep the next one from running", async () => {
    const w = await shop();
    const ann = await w.partner(w.alpha, "ann");
    w.rule("trg_group", "affiliate.approved", "move_group", { targetGroupId: "grp_gone" });
    w.rule("trg_code", "affiliate.approved", "provision_coupon", { template: "{HANDLE}10" });
    await w.service.executeMatchingTriggers(w.db, ctx, w.alpha, "affiliate.approved", { affiliateId: ann });
    expect((await w.listed("trg_group")).last_problem).toBe("group_missing");
    expect((await w.listed("trg_code")).last_problem).toBeNull();
    expect(w.sq.prepare("SELECT code FROM coupons WHERE affiliate_id = ?").all(ann).map((r: any) => r.code)).toContain("ANN10");
  });

  it("a code another partner has is a problem; the partner's own from before isn't", async () => {
    const w = await shop();
    const [ann, bob] = [await w.partner(w.alpha, "ann"), await w.partner(w.alpha, "bob")];
    w.rule("trg_code", "affiliate.approved", "provision_coupon", { template: "SAME10" });
    const run = async (affiliateId: string) => {
      await w.service.executeMatchingTriggers(w.db, ctx, w.alpha, "affiliate.approved", { affiliateId });
      return (await w.listed("trg_code")).last_problem;
    };
    expect(await run(ann)).toBeNull();
    expect(await run(ann)).toBeNull();
    expect(await run(bob)).toBe("code_failed");
  });
});

describe("a partner who moves up a group", () => {
  it("runs the automation on the sale that did it", async () => {
    const w = await shop();
    const ann = await w.partner(w.alpha, "ann");
    w.sq.prepare("INSERT INTO affiliate_groups (id, org_id, program_id, name, is_default, auto_upgrade_min_conversions, created_at) VALUES ('grp_vip', 'org_default', ?, 'VIP', 0, 1, ?)").run(w.alpha, Date.now());
    w.rule("trg_vip", "affiliate.tier_upgraded", "provision_coupon", { template: "{HANDLE}VIP" });
    await w.service.processConversion(w.db, ctx, { programId: w.alpha, externalEventId: "evt_1", externalOrderId: "ord_1", customerExternalId: "cus_1", channel: "api", eventKind: "one_time", currency: "USD", grossAmountMinor: 10_000, referralHandle: "ann" } as never);
    await new Promise((r) => setTimeout(r, 50));
    expect(w.sq.prepare("SELECT group_id FROM affiliates WHERE id = ?").get(ann).group_id).toBe("grp_vip");
    expect(w.sq.prepare("SELECT code FROM coupons WHERE affiliate_id = ?").all(ann).map((r: any) => r.code)).toContain("ANNVIP");
    expect((await w.listed("trg_vip")).last_run_at).toBeGreaterThan(0);
  });
});
