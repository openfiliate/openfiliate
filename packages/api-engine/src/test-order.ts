import { createId, normalizeEmail, type TenantContext } from "@openfiliate/core";
import type { OpenFiliateService } from "./service.js";

/** The partner a test order is credited to when the workspace has no test partner yet. */
const TEST_PARTNER = { handle: "test-partner", email: "test-partner@example.com", name: "Test Partner" };

export type TestOrderResult =
  | {
      ok: true;
      programId: string;
      partner: { id: string; handle: string; created: boolean };
      order: { conversionId: string; externalOrderId: string; amountMinor: number; currency: string; status: string };
      commission: { amountMinor: number; currency: string; status: string } | null;
    }
  | { ok: false; code: "not_found" | "forbidden" | "not_credited"; message: string };

/**
 * Records one order in TEST mode, credited to a test partner, through the same pipeline as a real sale.
 * It is always test mode, whatever mode the caller's credential is in, so a client that can only speak MCP
 * (ChatGPT, Claude, an app builder) can prove a program works without touching live data. It credits the
 * partner by handle: it checks the program and its commission rules, not the tracking script on the site.
 */
export async function runTestOrder(
  db: D1Database,
  service: OpenFiliateService,
  ctx: TenantContext,
  input: { programId: string; amountMinor?: number; referralHandle?: string | null; origin: string; canCreatePartner: boolean },
): Promise<TestOrderResult> {
  const testCtx: TenantContext = { ...ctx, envMode: "test" };
  const program = await db
    .prepare("SELECT id, currency FROM programs WHERE id = ? AND org_id = ? LIMIT 1")
    .bind(input.programId, ctx.orgId)
    .first<{ id: string; currency: string }>();
  if (!program) return { ok: false, code: "not_found", message: `Program '${input.programId}' was not found in this workspace.` };

  const wanted = input.referralHandle?.trim().replace(/^@/, "").toLowerCase() || null;
  let partner = await db
    .prepare(
      `SELECT id, referral_handle FROM affiliates
       WHERE org_id = ? AND program_id = ? AND env_mode = 'test' AND status = 'active' AND (? IS NULL OR referral_handle = ?)
       ORDER BY created_at ASC LIMIT 1`,
    )
    .bind(ctx.orgId, program.id, wanted, wanted)
    .first<{ id: string; referral_handle: string }>();
  let created = false;
  if (!partner) {
    if (wanted) return { ok: false, code: "not_found", message: `No active test partner has the handle '${wanted}'. Leave referralHandle out to use (or create) a test partner.` };
    if (!input.canCreatePartner) {
      return { ok: false, code: "forbidden", message: "There is no test partner yet, and this connection can't add one (it needs affiliates:write). Add a partner in the console in Test mode, then call this again." };
    }
    const now = Date.now();
    const id = createId("aff", now);
    const taken = await db
      .prepare(
        `SELECT 1 AS ok FROM affiliates WHERE +org_id = ? AND +program_id = ? AND +env_mode = 'test' AND LOWER(referral_handle) = ?
         UNION ALL SELECT 1 FROM affiliates WHERE +org_id = ? AND +program_id = ? AND +env_mode = 'test' AND normalized_email = ? LIMIT 1`,
      )
      .bind(ctx.orgId, program.id, TEST_PARTNER.handle, ctx.orgId, program.id, normalizeEmail(TEST_PARTNER.email))
      .first<{ ok: number }>();
    // The usual test partner exists but was paused or removed: leave it as the brand set it and add another.
    const suffix = taken ? `-${crypto.randomUUID().slice(0, 6)}` : "";
    const handle = `${TEST_PARTNER.handle}${suffix}`;
    const email = TEST_PARTNER.email.replace("@", `${suffix}@`);
    const group = await db
      .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
      .bind(ctx.orgId, program.id)
      .first<{ id: string }>();
    await db
      .prepare(
        `INSERT INTO affiliates (id, org_id, program_id, env_mode, group_id, referral_handle, email, normalized_email, display_name, status, payout_method_type, created_at)
         VALUES (?, ?, ?, 'test', ?, ?, ?, ?, ?, 'pending', 'manual', ?)`,
      )
      .bind(id, ctx.orgId, program.id, group?.id ?? null, handle, email, normalizeEmail(email), TEST_PARTNER.name, now)
      .run();
    await service.approveAffiliate(db, testCtx, id, input.origin, { skipStripeSync: true, suppressWelcomeEmail: true });
    partner = { id, referral_handle: handle };
    created = true;
  }

  const ref = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const externalOrderId = `test_order_${ref}`;
  const amountMinor = input.amountMinor ?? 4900;
  const res = await service.processConversion(db, testCtx, {
    programId: program.id,
    externalEventId: externalOrderId,
    externalOrderId,
    customerExternalId: `test_customer_${ref}`,
    channel: "api",
    eventKind: "initial",
    currency: program.currency,
    grossAmountMinor: amountMinor,
    referralHandle: partner.referral_handle,
  });
  const conversion = res.conversion;
  if (!conversion || conversion.affiliate_id !== partner.id) {
    return { ok: false, code: "not_credited", message: `The test order was not credited to ${partner.referral_handle}${res.reason ? ` (${res.reason})` : ""}. Check the program is active and its rules allow this partner.` };
  }
  if (conversion.status === "rejected") {
    return { ok: false, code: "not_credited", message: "The test order was recorded, but the program's fraud checks rejected it. Open it under Orders (Test mode) to see why." };
  }
  const commission = res.commissions?.find((c) => c.affiliate_id === partner.id) ?? null;
  return {
    ok: true,
    programId: program.id,
    partner: { id: partner.id, handle: partner.referral_handle, created },
    order: { conversionId: conversion.id, externalOrderId, amountMinor, currency: program.currency, status: conversion.status },
    commission: commission ? { amountMinor: commission.amount_minor, currency: program.currency, status: commission.status } : null,
  };
}
