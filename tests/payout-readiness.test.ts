import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
  WorkerEntrypoint: class {},
  WorkflowEntrypoint: class {},
}));

import { loadFailedPayouts } from "../packages/api-engine/src/payout-readiness.js";
import { twoBrands } from "./helpers/two-brands.js";

const DAY = 86_400_000;

/** Two brands whose partners have money ready, in every state that decides whether they can be paid. */
async function setup() {
  const e = await twoBrands({ betaCurrency: "EUR", realLedger: true });
  const rules = (programId: string, minimum: number, tax: number, mode = "self_managed_api") => {
    e.sq.prepare("UPDATE programs SET min_payout_minor = ? WHERE id = ?").run(minimum, programId);
    e.sq
      .prepare(
        `INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, schedule_frequency, require_verified_tax_form, auto_settle_threshold_minor, updated_at)
         VALUES (?, 'org_default', ?, 'manual', ?, ?, 0)
         ON CONFLICT(program_id) DO UPDATE SET execution_mode = excluded.execution_mode, require_verified_tax_form = excluded.require_verified_tax_form, auto_settle_threshold_minor = excluded.auto_settle_threshold_minor`,
      )
      .run(programId, mode, tax, minimum);
  };
  /** A partner with `major` units sold at the program's rate, released at once. */
  const earned = async (programId: string, handle: string, amountMinor: number) => {
    const id = await e.partner(programId, handle);
    e.ok(
      await e.call("POST", "/v1/conversions", {
        programId, externalOrderId: `o_${handle}`, customerExternalId: `c_${handle}`, amountMinor, currency: programId === e.beta ? "EUR" : "USD", referralHandle: handle, eventKind: "one_time",
      }),
      `sale of ${handle}`,
    );
    e.sq.prepare("UPDATE affiliates SET payout_method_type = 'paypal', payout_details_encrypted = 'x', payout_updated_at = ? WHERE id = ?").run(Date.now() - 2 * DAY, id);
    return id;
  };
  const release = async (programId: string) => {
    e.sq.prepare("UPDATE commissions SET matures_at = 0 WHERE program_id = ? AND status = 'pending'").run(programId);
    e.ok(await e.call("POST", `/v1/programs/${programId}/mature`, {}), "release");
  };
  const form = (affiliateId: string, programId: string, status: string, type = "W8BEN", country = "DE") =>
    e.sq
      .prepare(
        `INSERT OR REPLACE INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, country_code, tax_form_type, tin_last4, electronic_signature, status, signed_at)
         VALUES (?, 'org_default', ?, 'N', ?, ?, '1234', 'N', ?, 1)`,
      )
      .run(affiliateId, programId, country, type, status);
  return { ...e, rules, earned, release, form };
}

afterEach(() => vi.useRealTimers());

describe("Who can be paid, and what holds the others back", () => {
  it("names every reason once, and the list, the preview and the totals agree", async () => {
    const e = await setup();
    e.rules(e.alpha, 5000, 1);
    const ok = await e.earned(e.alpha, "ada", 100_000);
    const small = await e.earned(e.alpha, "ben", 1_000);
    const noForm = await e.earned(e.alpha, "cleo", 100_000);
    const inReview = await e.earned(e.alpha, "dan", 100_000);
    const noMethod = await e.earned(e.alpha, "eva", 100_000);
    const changed = await e.earned(e.alpha, "finn", 100_000);
    const banned = await e.earned(e.alpha, "gus", 100_000);
    const usSmall = await e.earned(e.alpha, "hal", 100_000);
    await e.release(e.alpha);
    for (const id of [ok, small, noMethod, changed, banned]) e.form(id, e.alpha, "verified");
    e.form(inReview, e.alpha, "pending_review");
    // Under the yearly 1099 threshold a US partner can be paid before the form is approved, as the payout does.
    e.form(usSmall, e.alpha, "pending_review", "W9", "US");
    e.sq.prepare("UPDATE affiliates SET payout_method_type = NULL, payout_details_encrypted = NULL WHERE id = ?").run(noMethod);
    e.sq.prepare("UPDATE affiliates SET payout_updated_at = ? WHERE id = ?").run(Date.now() - 3600_000, changed);
    e.sq.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = ?").run(banned);

    const list = await e.call("GET", `/v1/programs/${e.alpha}/payout-readiness`);
    expect(list.status).toBe(200);
    const reasons = Object.fromEntries(list.json.data.map((r: any) => [r.affiliateId, r.reasons]));
    expect(reasons).toEqual({
      [ok]: [],
      [small]: ["under_min"],
      [noForm]: ["tax"],
      [inReview]: ["tax_review"],
      [noMethod]: ["no_method"],
      [changed]: ["cooling_period"],
      [banned]: ["inactive"],
      [usSmall]: [],
    });
    const row = list.json.data.find((r: any) => r.affiliateId === changed);
    expect(row.payableFrom).toBeGreaterThan(Date.now());

    const preview = await e.call("POST", "/v1/payout-batches", { programId: e.alpha, dryRun: true });
    expect(preview.json.partners.map((p: any) => p.affiliateId).sort()).toEqual([ok, usSmall].sort());
    expect(preview.json.affiliateCount).toBe(list.json.summary.payableCount);
    expect(preview.json.totalAmountMinor).toBe(list.json.summary.payableMinor);
    expect(preview.json.heldCount).toBe(6);
    expect(list.json.summary.reasons).toEqual({ under_min: 1, tax: 1, tax_review: 1, no_method: 1, cooling_period: 1, inactive: 1 });
  });

  it("someone who asked to be paid isn't held by a minimum raised afterwards, in the preview and in the run", async () => {
    const e = await setup();
    e.rules(e.alpha, 100, 0, "manual_export");
    const asked = await e.earned(e.alpha, "ada", 10_000);
    const quiet = await e.earned(e.alpha, "ben", 10_000);
    await e.release(e.alpha);
    const payable = (await e.call("GET", `/v1/programs/${e.alpha}/payout-readiness`)).json.data[0].payableMinor as number;
    e.sq
      .prepare(
        `INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, requested_amount_minor, currency, payout_rail, status, invoice_number, requested_at)
         VALUES ('pr_1', 'org_default', ?, ?, ?, 'USD', 'paypal', 'requested', 'INV-1', 1)`,
      )
      .run(e.alpha, asked, payable);
    e.rules(e.alpha, 1_000_000, 0, "manual_export");

    const preview = await e.call("POST", "/v1/payout-batches", { programId: e.alpha, dryRun: true });
    expect(preview.json.partners).toEqual([{ affiliateId: asked, payableMinor: payable }]);
    expect(preview.json.held).toEqual([{ affiliateId: quiet, payableMinor: payable, reasons: ["under_min"] }]);
    const run = await e.call("POST", "/v1/payout-batches", { programId: e.alpha });
    expect(run.status).toBe(201);
    expect(run.json).toMatchObject({ affiliateCount: 1, totalAmountMinor: payable });
    expect(e.sq.prepare("SELECT status FROM payout_requests WHERE id = 'pr_1'").get()).toMatchObject({ status: "locked_in_batch" });
  });

  it("lists every program with its own currency and rules, and only the programs a key may see", async () => {
    const e = await setup();
    e.rules(e.alpha, 100, 0);
    e.rules(e.beta, 100, 0, "manual_export");
    await e.earned(e.alpha, "ada", 10_000);
    await e.earned(e.beta, "ben", 20_000);
    await e.earned(e.beta, "held", 20_000);
    await e.release(e.alpha);
    e.sq.prepare("UPDATE commissions SET matures_at = 0 WHERE affiliate_id = (SELECT id FROM affiliates WHERE referral_handle = 'ben')").run();
    e.ok(await e.call("POST", `/v1/programs/${e.beta}/mature`, {}), "release");

    const all = await e.call("GET", "/v1/payout-readiness");
    expect(all.json.data.map((p: any) => [p.name, p.currency, p.executionMode, p.payableCount, p.planAllowsPayouts])).toEqual([
      ["Alpha", "USD", "self_managed_api", 1, true],
      ["Beta", "EUR", "manual_export", 1, true],
    ]);
    const beta = all.json.data[1];
    expect(beta.heldMinor).toBeGreaterThan(0);
    expect(beta.nextReleaseAt).toBe((e.sq.prepare("SELECT MIN(matures_at) m FROM commissions WHERE program_id = ? AND status = 'pending'").get(e.beta) as { m: number }).m);

    const limited = await e.key({ programId: e.beta, scopes: ["ledger:read"] });
    expect((await e.call("GET", "/v1/payout-readiness", undefined, limited)).json.data.map((p: any) => p.name)).toEqual(["Beta"]);
    expect((await e.call("GET", `/v1/programs/${e.alpha}/payout-readiness`, undefined, limited)).status).toBe(403);
    expect((await e.call("GET", "/v1/programs/prg_nobody/payout-readiness")).status).toBe(404);
  });
});

describe("Failed payments stay a to-do until the partner is paid", () => {
  it("shows a partner whose payment failed inside a run that worked for others, and stops once a retry goes out", async () => {
    const e = await setup();
    const a = await e.earned(e.alpha, "ada", 10_000);
    const b = await e.earned(e.alpha, "ben", 10_000);
    const c = await e.earned(e.beta, "cleo", 10_000);
    await e.release(e.alpha);
    await e.release(e.beta);
    const batch = (id: string, programId: string, status: string) =>
      e.sq
        .prepare("INSERT INTO payout_batches (id, org_id, program_id, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, 'org_default', ?, 'USD', 'self_managed_api', ?, 1, 1, 1)")
        .run(id, programId, status);
    const item = (id: string, batchId: string, affiliateId: string, status: string, at: number) =>
      e.sq
        .prepare("INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, payout_rail, status, failure_reason, created_at) VALUES (?, 'org_default', ?, ?, 'USD', 500, 'paypal', ?, 'PayPal: receiver is unregistered', ?)")
        .run(id, batchId, affiliateId, status, at);
    batch("pbt_1", e.alpha, "completed");
    item("pit_a", "pbt_1", a, "failed_unlocked", 10);
    item("pit_b", "pbt_1", b, "settled", 10);
    batch("pbt_2", e.beta, "failed");
    item("pit_c", "pbt_2", c, "failed_unlocked", 10);

    const queue = (programId?: string) => e.call("GET", `/v1/review-queue${programId ? `?programId=${programId}` : ""}`);
    const alpha = (await queue(e.alpha)).json;
    expect(alpha.failedPayouts).toEqual([expect.objectContaining({ affiliateId: a, batchId: "pbt_1", failureReason: "PayPal: receiver is unregistered", amountMinor: 500 })]);
    expect((await queue()).json.failedPayouts.map((f: any) => f.affiliateId).sort()).toEqual([a, c].sort());

    // A retry on its way, or paid, ends the to-do; one that fails again brings it back with the new reason.
    batch("pbt_3", e.alpha, "processing");
    item("pit_a2", "pbt_3", a, "sent", 20);
    expect((await queue(e.alpha)).json.failedPayouts).toEqual([]);
    e.sq.prepare("UPDATE payout_items SET status = 'failed_unlocked', failure_reason = 'again' WHERE id = 'pit_a2'").run();
    expect((await queue(e.alpha)).json.failedPayouts).toEqual([expect.objectContaining({ payoutItemId: "pit_a2", failureReason: "again" })]);

    // Nothing owed any more (refunded since), or another workspace: nothing to do.
    e.sq.prepare("UPDATE affiliate_balances_projection SET payable_minor = 0 WHERE affiliate_id = ?").run(a);
    expect((await queue(e.alpha)).json.failedPayouts).toEqual([]);
    expect(await loadFailedPayouts(e.db, { orgId: "org_other", envMode: "live", programId: null })).toEqual([]);
  });
});
