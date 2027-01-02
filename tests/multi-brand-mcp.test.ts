/** MCP with several brands: a tool never picks one by itself. It lists them, so the agent can ask or pass `programId`. */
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

import { twoBrands } from "./helpers/two-brands.js";

type Env = Awaited<ReturnType<typeof twoBrands>>;

describe("MCP tools without programId", () => {
  let e: Env;
  let sk: Record<string, string>;
  const tool = async (name: string, args: Record<string, unknown> = {}, headers = sk) =>
    (await e.call("POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, headers)).json.result;
  beforeEach(async () => {
    e = await twoBrands();
    sk = await e.key({});
  });

  it("list the programs and change nothing when there are several", async () => {
    for (const name of ["get_program_metrics", "list_top_affiliates", "inspect_fraud_queue", "get_integration_status", "search_partners", "search_conversions", "audit_program_ledger", "run_test_order"]) {
      const r = await tool(name);
      expect(r.isError, name).toBe(true);
      expect(r.structuredContent.error, name).toMatchObject({ code: "program_required", retryable: false });
      expect(r.structuredContent.error.message, name).toContain(`Alpha (${e.alpha}), Beta (${e.beta})`);
      expect(r.structuredContent.error.nextStep, name).toContain("programId");
    }
  });

  it("a code another brand has can't be minted here either", async () => {
    const a = await e.partner(e.alpha, "maya");
    const b = await e.partner(e.beta, "ben");
    expect((await tool("mint_creator_coupon", { programId: e.alpha, affiliateId: a, code: "SUMMER" })).isError).toBeFalsy();
    const taken = await tool("mint_creator_coupon", { programId: e.beta, affiliateId: b, code: "SUMMER" });
    expect(taken.isError).toBe(true);
    expect(taken.structuredContent.error.message).toContain("another program");
    const mine = await tool("mint_creator_coupon", { programId: e.beta, affiliateId: b, code: "WINTER" });
    const renamed = await tool("rotate_leaked_coupon", { couponId: mine.structuredContent.coupon.id ?? mine.structuredContent.coupon.couponId, replacementCode: "SUMMER", reason: "leak" });
    expect(renamed.isError).toBe(true);
    expect(e.sq.prepare("SELECT program_id FROM coupons WHERE code = 'SUMMER'").all()).toEqual([{ program_id: e.alpha }]);
  });

  it("use the one named, the key's own, or the only one left running", async () => {
    await e.partner(e.beta, "ben");
    expect((await tool("get_program_metrics", { programId: e.beta })).isError).toBeFalsy();
    const own = await tool("list_top_affiliates", {}, await e.key({ programId: e.beta }));
    expect(own.isError).toBeFalsy();
    expect(JSON.stringify(own.structuredContent)).toContain("ben");

    // An archived brand is never picked, and no longer counts as a choice.
    await e.db.prepare("UPDATE programs SET status = 'archived' WHERE id = ?").bind(e.alpha).run();
    const left = await tool("list_top_affiliates");
    expect(left.isError).toBeFalsy();
    expect(JSON.stringify(left.structuredContent)).toContain("ben");
  });

  it("the tracking prompt asks too", async () => {
    const prompt = (args: Record<string, unknown>) => e.call("POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "set-up-tracking", arguments: args } }, sk);
    expect((await prompt({})).json.error.message).toContain(`Beta (${e.beta})`);
    expect((await prompt({ programId: e.beta })).json.result.messages[0].content.text).toContain(e.beta);
  });

  it("the weekly brief counts each brand's own sales of the week, also none", async () => {
    await e.db.prepare("UPDATE programs SET status = 'active' WHERE id = ?").bind(e.alpha).run();
    await e.partner(e.beta, "weekly");
    for (const n of [1, 2])
      e.ok(await e.call("POST", "/v1/conversions", { programId: e.beta, referralHandle: "weekly", externalOrderId: `week_${n}`, customerExternalId: `w_${n}`, amountMinor: 1000, currency: "USD" }), "sale");
    const count = async (programId: string) => (await e.db.prepare("SELECT COUNT(*) AS n, SUM(net_basis_amount_minor) AS net FROM conversions WHERE program_id = ? AND env_mode = 'live' AND status NOT IN ('rejected','voided','clawed_back')").bind(programId).first<{ n: number; net: number | null }>())!;
    const brief = async (args: Record<string, unknown>) =>
      (await e.call("POST", "/v1/mcp", { jsonrpc: "2.0", id: 1, method: "prompts/get", params: { name: "weekly-partner-revops-brief", arguments: args } }, sk)).json.result.messages[0].content.text as string;
    const [alpha, beta] = [await count(e.alpha), await count(e.beta)];
    expect(beta.n).toBeGreaterThanOrEqual(2);
    const all = await brief({});
    expect(all).toContain(`(${e.beta}) ${beta.n} conversions, net basis ${beta.net} minor units`);
    expect(all).toContain(`(${e.alpha}) ${alpha.n} conversions, net basis ${alpha.net ?? 0} minor units`);
    expect(await brief({ programId: e.beta })).toContain(`attributed conversions: ${beta.n}, net basis minor: ${beta.net}`);
    await e.db.prepare("UPDATE conversions SET created_at = created_at - 8 * 86400000 WHERE external_order_id = 'week_1'").run();
    expect(await brief({ programId: e.beta })).toContain(`attributed conversions: ${beta.n - 1},`);
  });

  it("a customer id two brands share is asked about, not guessed", async () => {
    for (const [programId, handle] of [[e.alpha, "maya"], [e.beta, "ben"]])
      e.ok(await e.call("POST", "/v1/customers", { programId, externalId: "u_9", affiliateId: await e.partner(programId, handle) }), "customer");
    const r = await tool("get_customer_journey", { customerExternalId: "u_9" });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.code).toBe("program_required");
  });
});
