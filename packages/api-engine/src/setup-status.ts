import type { TenantContext } from "@openfiliate/core";
import type { OpenFiliateService } from "./service.js";
import { describePayoutSetup } from "./routes.js";

export interface SetupStep {
  id: string;
  done: boolean;
  /** What to do next, in plain words; null once the step is done. */
  next: string | null | undefined;
  billingConnected?: boolean;
  payoutsConfigured?: boolean;
}

export interface SetupStatus {
  programId: string | null;
  steps: SetupStep[];
  doneCount: number;
  totalSteps: number;
}

/**
 * How far a program's setup has got, step by step. One implementation for `GET /v1/setup-status`, the
 * CLI's `doctor` and the MCP `get_integration_status` tool, so a person and an agent see the same answer.
 * `programId` is null only when the workspace has no program to describe: callers place a request that names
 * none with `pickProgram` and ask which one when several fit.
 */
export async function loadSetupStatus(
  db: D1Database,
  service: OpenFiliateService,
  ctx: TenantContext,
  programId: string | null,
): Promise<SetupStatus> {
  const program = programId
    ? await db
        .prepare("SELECT id, name, primary_landing_url FROM programs WHERE id = ? AND org_id = ? LIMIT 1")
        .bind(programId, ctx.orgId)
        .first<{ id: string; name: string; primary_landing_url: string | null }>()
    : null;
  if (!program) {
    return {
      programId: null,
      steps: [{ id: "create_program", done: false, next: "Create a program (name, landing page URL, commission rate)." }],
      doneCount: 0,
      totalSteps: 6,
    };
  }
  const pid = program.id;
  // Partners and sales count in live mode only: a test partner or a test order never finishes the launch.
  // A sale by promo code (apps, stores) needs no tracking script, so a recorded live sale proves tracking too.
  const row = await db
    .prepare(
      `SELECT
         EXISTS(SELECT 1 FROM click_daily_rollups WHERE org_id = ? AND program_id = ? AND clicks_total > 0) AS clicks,
         EXISTS(SELECT 1 FROM affiliates WHERE program_id = ? AND org_id = ? AND env_mode = 'live' AND status IN ('active', 'pending')) AS partners,
         EXISTS(SELECT 1 FROM conversions WHERE program_id = ? AND org_id = ? AND env_mode = 'test') AS test_conversions,
         EXISTS(SELECT 1 FROM conversions WHERE program_id = ? AND org_id = ? AND env_mode = 'live' AND status NOT IN ('rejected', 'voided')) AS live_sales,
         EXISTS(SELECT 1 FROM billing_connectors WHERE org_id = ? AND program_id = ? AND status = 'active') AS connectors,
         EXISTS(SELECT 1 FROM billing_connectors WHERE org_id = ? AND program_id = ? AND status = 'active'
                  AND provider IN ('revenuecat', 'adapty', 'apple_app_store', 'google_play')) AS app_connectors`,
    )
    .bind(ctx.orgId, pid, pid, ctx.orgId, pid, ctx.orgId, pid, ctx.orgId, ctx.orgId, pid, ctx.orgId, pid)
    .first<{ clicks: number; partners: number; test_conversions: number; live_sales: number; connectors: number; app_connectors: number }>();
  const liveSale = Boolean(row?.live_sales);
  const trackingDone = Boolean(row?.clicks) || Boolean(row?.app_connectors) || liveSale;
  const testDone = Boolean(row?.test_conversions) || liveSale;
  const setupStripeApp = await service.resolveProgramStripeApp(db, ctx.orgId, pid, ctx.envMode === "test" ? "test" : "live", false);
  const payouts = await describePayoutSetup(db, ctx.orgId, pid, { stripeApp: setupStripeApp?.status === "active" });
  const steps = [
    { id: "create_program", done: true, next: null },
    {
      id: "install_tracking",
      done: trackingDone,
      next: trackingDone ? null : "Add the tracking script to your site, then open your site through a partner link. Selling in a mobile app? Connect your app store or subscription service instead.",
    },
    {
      id: "test_conversion",
      done: testDone,
      next: testDone ? null : "Record a test sale in test mode to see a commission end to end.",
    },
    {
      id: "first_partner",
      done: Boolean(row?.partners),
      next: row?.partners
        ? null
        : ctx.visitorSurfacesDisabled
          ? "Open the claim link to keep this test workspace, then switch to live mode and add your first partner."
          : "Switch to live mode and invite or add your first partner.",
    },
    {
      id: "billing_and_payouts",
      done: (row?.connectors ?? 0) > 0 && payouts.configured,
      next:
        (row?.connectors ?? 0) === 0
          ? "Connect your billing provider so sales are tracked automatically."
          : !payouts.configured
            ? payouts.reason
            : null,
      billingConnected: (row?.connectors ?? 0) > 0,
      payoutsConfigured: payouts.configured,
    },
    {
      id: "first_live_sale",
      done: liveSale,
      next: liveSale
        ? null
        : "Ask a partner to share their link or promo code. The first real sale through it completes setup. If one already happened and is missing, check that your billing connection is in live mode.",
    },
  ];
  return { programId: pid, steps, doneCount: steps.filter((s) => s.done).length, totalSteps: steps.length };
}
