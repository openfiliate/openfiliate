import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { createSingleTenantPorts } from "../apps/self-host/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import type { OpenFiliatePorts, TenantContext } from "../packages/core/src/index.js";
import { boot, type J } from "./helpers/overlap-engine.js";

/**
 * Security review, round 4 (2026-12-29): features of a higher plan stop where they take effect once the
 * host's quota port says the plan no longer has them. Self-hosted, whose port allows everything, is unchanged.
 */
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Check = OpenFiliatePorts["quota"]["check"];
const ctx = { orgId: "org_default", cellId: "cell_self_host", envMode: "live", planTier: "self_hosted", billingStatus: "active" } as TenantContext;

/** A program with a recruiter, a VIP group, a milestone bonus and seven automation rules. */
async function shop(check?: Check) {
  const e = await boot();
  const ports = createSingleTenantPorts(e.env);
  const service = new OpenFiliateService(e.env, check ? { ...ports, quota: { check } } : ports);
  const now = Date.now();
  e.sq.exec("PRAGMA foreign_keys = OFF");
  e.insert("programs", { id: "prg_1", org_id: "org_default", slug: "p", name: "P", status: "active", currency: "USD", primary_landing_url: "https://b.io", mlm_enabled: 1, mlm_tier2_mode: "revenue_bps", mlm_tier2_rate_bps: 500, created_at: now, updated_at: now });
  e.insert("affiliate_groups", { id: "grp_std", org_id: "org_default", program_id: "prg_1", name: "Standard", is_default: 1, created_at: now });
  e.insert("affiliate_groups", { id: "grp_vip", org_id: "org_default", program_id: "prg_1", name: "VIP", is_default: 0, auto_upgrade_min_conversions: 1, created_at: now });
  e.insert("commission_rules", { id: "rul_1", org_id: "org_default", program_id: "prg_1", scope_type: "program_default", calc_type: "percentage", initial_rate_bps: 2000, recurrence_mode: "recurring_lifetime", active: 1, created_at: now });
  e.insert("milestone_bonuses", { id: "bon_1", org_id: "org_default", program_id: "prg_1", name: "First sale", metric: "conversions_count", threshold_value: 1, window_type: "lifetime", bonus_amount_minor: 1000, active: 1, created_at: now });
  for (const [id, parent] of [["up", null], ["ann", "aff_up"], ["bob", "aff_up"]] as const)
    e.insert("affiliates", { id: `aff_${id}`, org_id: "org_default", program_id: "prg_1", email: `${id}@c.test`, normalized_email: `${id}@c.test`, referral_handle: id, display_name: id, status: "active", env_mode: "live", group_id: "grp_std", parent_affiliate_id: parent, created_at: now });
  for (let i = 0; i < 7; i++)
    e.insert("automation_triggers", { id: `trg_${i}`, org_id: "org_default", program_id: "prg_1", name: `r${i}`, event_type: "commission.matured", filter_expression_json: "{}", action_type: "slack_notify", action_config_json: JSON.stringify({ webhookUrl: "https://hooks.slack.com/services/T/B/x" }), active: 1, created_at: now - i * 1000 });
  const sale = async () => {
    const res = await service.processConversion(e.db, ctx, { programId: "prg_1", externalEventId: "evt_1", externalOrderId: "ord_1", customerExternalId: "cus_1", channel: "api", eventKind: "one_time", currency: "USD", grossAmountMinor: 10_000, referralHandle: "ann" });
    expect(res.attributed).toBe(true);
    await e.settle();
  };
  const commissions = () => e.rows("SELECT affiliate_id, commission_tier, amount_minor FROM commissions WHERE status != 'voided' ORDER BY amount_minor DESC").map((r) => [r.affiliate_id, r.commission_tier, r.amount_minor]);
  const group = () => e.rows("SELECT group_id FROM affiliates WHERE id = 'aff_ann'")[0]!.group_id;
  return { ...e, service, sale, commissions, group };
}

const without =
  (...gone: string[]): Check =>
  async (_ctx, feature, count) => ({ allowed: !gone.includes(feature) && !(feature === "create_automation_trigger" && (count ?? 0) >= 2) });

describe("features the plan no longer has", () => {
  it("self-hosted: bonus, VIP promotion, second tier and every rule keep running", async () => {
    const e = await shop();
    await e.sale();
    expect(e.commissions()).toEqual([["aff_ann", 1, 2000], ["aff_ann", 1, 1000], ["aff_up", 2, 500]]);
    expect(e.group()).toBe("grp_vip");
    await e.service.executeMatchingTriggers(e.db, ctx, "prg_1", "commission.matured", {});
    expect(e.rows("SELECT DISTINCT target_id FROM audit_logs WHERE action LIKE 'trigger.executed%'")).toHaveLength(7);
  });

  it("the partner's own commission stays when the rest stops", async () => {
    const e = await shop(without("vip_auto_tiers", "enable_mlm"));
    await e.sale();
    expect(e.commissions()).toEqual([["aff_ann", 1, 2000]]);
    expect(e.group()).toBe("grp_std");
  });

  it("only the oldest rules run, up to the number the plan has", async () => {
    const e = await shop(without());
    await e.service.executeMatchingTriggers(e.db, ctx, "prg_1", "commission.matured", {});
    expect(e.rows("SELECT DISTINCT target_id FROM audit_logs WHERE action LIKE 'trigger.executed%' ORDER BY target_id").map((r) => r.target_id)).toEqual(["trg_5", "trg_6"]);
  });
});
