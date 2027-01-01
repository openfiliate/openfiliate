/** One business, several programs (brands): tax limits, payout settings and provider events across them. */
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

import { ACCOUNTS, encryptField, evaluateConversionFraud, hmacSha256Hex, loadPayeeTaxStanding } from "../packages/core/src/index.js";
import { storeCreditTaxHold } from "../packages/db/src/index.js";
import { executeMerchantByokBatch } from "../packages/integrations/src/index.js";
import { boot, gate, SECRET, type J } from "./helpers/overlap-engine.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  gate.fail = null;
});

const ORG = "org_default";
const now = Date.now();

/** Two brands of one business with the same person as partner of both. */
async function twoBrands() {
  const e = await boot();
  const a = (await e.mkProgram("Brand A")) as string;
  const b = (await e.mkProgram("Brand B")) as string;
  const jane = (program: string, id: string, extra: J = {}) =>
    e.insert("affiliates", { id, org_id: ORG, program_id: program, env_mode: "live", referral_handle: id, email: "jane@creator.io", normalized_email: "jane@creator.io", display_name: "Jane", status: "active", email_verified_at: 1, created_at: now, ...extra });
  jane(a, "aff_a");
  jane(b, "aff_b");
  const paid = (program: string, aff: string, minor: number, extra: J = {}) => {
    const n = e.rows("SELECT COUNT(*) n FROM payout_batches")[0].n;
    e.insert("payout_batches", { id: `pbt_${n}`, org_id: ORG, program_id: program, env_mode: "live", currency: "USD", execution_mode: "self_managed_api", status: "processing", affiliate_count: 1, total_amount_minor: minor, created_at: now });
    e.insert("payout_items", { id: `pit_${n}`, org_id: ORG, batch_id: `pbt_${n}`, affiliate_id: aff, currency: "USD", amount_minor: minor, payout_rail: "wise", status: "settled", created_at: now, settled_at: now, ...extra });
    return { batch: `pbt_${n}`, item: `pit_${n}` };
  };
  const form = (program: string, aff: string, extra: J = {}) =>
    e.insert("affiliate_tax_profiles", { affiliate_id: aff, org_id: ORG, program_id: program, legal_name: "Jane", country_code: "US", tax_form_type: "W9", tin_last4: "1234", electronic_signature: "Jane", status: "verified", signed_at: 100, ...extra });
  const pay = async (program: string, aff: string, minor: number) => {
    const { batch, item } = paid(program, aff, minor, { status: "locked", settled_at: null });
    const calls: string[] = [];
    const out = await executeMerchantByokBatch({
      db: e.db,
      signingSecret: SECRET,
      orgId: ORG,
      programId: program,
      batchId: batch,
      requireVerifiedTaxForm: true,
      items: [{ payoutItemId: item, affiliateId: aff, recipientEmail: "jane@creator.io", amountMinor: minor, currency: "USD", payoutRail: "manual", payoutDestination: "bank" }] as never,
      fetchImpl: (async (u: string) => (calls.push(String(u)), new Response("{}"))) as never,
    });
    return { ...out.results[0]!, calls };
  };
  return { e, a, b, jane, paid, form, pay };
}

describe("one payee across the brands of a business", () => {
  it("adds up what every brand paid the person, and nobody else's payments", async () => {
    const { e, a, b, jane, paid } = await twoBrands();
    paid(a, "aff_a", 120_000);
    paid(b, "aff_b", 50_000, { payout_rail: "store_credit" });
    paid(b, "aff_b", 7_000, { status: "locked", settled_at: null });
    paid(a, "aff_a", 99_000, { payout_rail: "paypal" }); // PayPal reports these itself
    jane(a, "aff_other", { email: "other@creator.io", normalized_email: "other@creator.io" });
    paid(a, "aff_other", 800_000);
    e.insert("programs", { id: "prg_x", org_id: "org_x", slug: "x", name: "X", status: "active", currency: "USD" });
    jane("prg_x", "aff_x", { org_id: "org_x" });
    e.insert("payout_batches", { id: "pbt_x", org_id: "org_x", program_id: "prg_x", env_mode: "live", currency: "USD", execution_mode: "manual_export", status: "completed", created_at: now });
    e.insert("payout_items", { id: "pit_x", org_id: "org_x", batch_id: "pbt_x", affiliate_id: "aff_x", currency: "USD", amount_minor: 900_000, payout_rail: "wise", status: "settled", created_at: now, settled_at: now });
    const m = await loadPayeeTaxStanding(e.db, { orgId: ORG, affiliateIds: ["aff_a", "aff_b"] });
    for (const id of ["aff_a", "aff_b"]) {
      expect(m.get(id)).toEqual({ paidUsdMinor: 120_000, lockedUsdMinor: 7_000, storeCreditUsdMinor: 50_000, formRejected: false, backupWithholdingBps: 0 });
    }
    // Without a workspace the partner's own one is used, never another.
    expect((await loadPayeeTaxStanding(e.db, { affiliateIds: ["aff_x"] })).get("aff_x")!.paidUsdMinor).toBe(900_000);
  });

  it("throws when the payments can't be read", async () => {
    const { e } = await twoBrands();
    gate.fail = (sql) => /payout_items/.test(sql);
    await expect(loadPayeeTaxStanding(e.db, { orgId: ORG, affiliateIds: ["aff_a"] })).rejects.toThrow(/lost/);
    await expect(storeCreditTaxHold(e.db, { orgId: ORG, affiliateId: "aff_a", amountMinor: 100, currency: "USD" } as never)).rejects.toThrow(/lost/);
  });

  it("a turned-down form and backup withholding hold in every brand until a newer form is accepted", async () => {
    const { e, a, b, form } = await twoBrands();
    form(a, "aff_a", { status: "rejected", signed_at: 200, backup_withholding_bps: 2400 });
    form(b, "aff_b", { signed_at: 100 });
    const read = async () => (await loadPayeeTaxStanding(e.db, { orgId: ORG, affiliateIds: ["aff_b"] })).get("aff_b")!;
    expect(await read()).toMatchObject({ formRejected: true, backupWithholdingBps: 2400 });
    e.sq.prepare("UPDATE affiliate_tax_profiles SET signed_at = 300 WHERE affiliate_id = 'aff_b'").run();
    expect((await read()).formRejected).toBe(false);
  });

  it("an unproven sign-up with someone's address can't stop that person's payouts", async () => {
    const { e, a, b, form } = await twoBrands();
    form(a, "aff_a", { status: "rejected", signed_at: 200, backup_withholding_bps: 2400 });
    form(b, "aff_b");
    e.sq.prepare("UPDATE affiliates SET email_verified_at = NULL WHERE id = 'aff_a'").run();
    expect((await loadPayeeTaxStanding(e.db, { orgId: ORG, affiliateIds: ["aff_b"] })).get("aff_b")).toMatchObject({ formRejected: false, backupWithholdingBps: 0 });
  });

  it("holds an own-key payout that passes the yearly limit only together with another brand", async () => {
    const { e, a, b, paid, form, pay } = await twoBrands();
    form(b, "aff_b", { status: "pending_review" });
    expect((await pay(b, "aff_b", 50_000)).status).not.toBe("held_missing_tax");
    paid(a, "aff_a", 190_000);
    expect((await pay(b, "aff_b", 50_000)).status).toBe("held_missing_tax");
    gate.fail = (sql) => /SUM\(pi\.amount_minor\)/.test(sql);
    expect(await pay(b, "aff_b", 100)).toMatchObject({ status: "failed_unlocked", calls: [] });
    gate.fail = null;
    void e;
  });

  it("holds a payout on a form another brand turned down, and withholds at the highest rate set", async () => {
    const { e, a, b, form, pay } = await twoBrands();
    form(b, "aff_b", { signed_at: 100 });
    form(a, "aff_a", { status: "rejected", signed_at: 200, backup_withholding_bps: 2400 });
    const held = await pay(b, "aff_b", 10_000);
    expect(held.status).toBe("held_missing_tax");
    expect(held.failureReason).toMatch(/rejected in another program/);
    e.sq.prepare("UPDATE affiliate_tax_profiles SET status = 'verified' WHERE affiliate_id = 'aff_a'").run();
    expect(await pay(b, "aff_b", 10_000)).toMatchObject({ taxWithheldMinor: 2_400 });
  });

  it("store credit counts the other brand's payouts too", async () => {
    const { e, a, paid } = await twoBrands();
    const hold = () => storeCreditTaxHold(e.db, { orgId: ORG, affiliateId: "aff_b", amountMinor: 50_000, currency: "USD" } as never);
    expect(await hold()).toBeNull();
    paid(a, "aff_a", 190_000);
    expect(await hold()).toMatchObject({ code: "tax_form_required" });
  });

  it("signing the form again in another brand doesn't skip the review", async () => {
    const { e, a, b, form } = await twoBrands();
    form(a, "aff_a", { status: "rejected", signed_at: now - 1000 });
    const body = { legalName: "Jane Doe", countryCode: "US", taxFormType: "W9", fullTin: "123456789", birthDate: "1990-01-02", addressLine: "1 Main St", electronicSignature: "Jane Doe" };
    const r = await e.call("/portal/api/tax-profile", { method: "PUT", headers: await e.portal("aff_b", b), body });
    expect(r.status).toBe(200);
    expect(e.rows("SELECT status FROM affiliate_tax_profiles WHERE affiliate_id = 'aff_b'")).toEqual([{ status: "pending_review" }]);
  });
});

describe("payout settings of several brands", () => {
  const config = (e: J, id: string) => e.rows("SELECT * FROM payout_rail_configs WHERE program_id = ?", id)[0];

  it("saving one field keeps the others", async () => {
    const e = await boot();
    const prg = (await e.mkProgram("Shop", { minPayoutMinor: 2_500 })) as string;
    const put = async (body: J) => expect((await e.call(`/v1/programs/${prg}/payout-config`, { method: "PUT", headers: e.owner, body })).status).toBe(200);
    await put({ wiseProfileId: "1" });
    expect(config(e, prg)).toMatchObject({ auto_settle_threshold_minor: 2_500, require_verified_tax_form: 1 });
    await put({ scheduleFrequency: "weekly", requireVerifiedTaxForm: false, autoSettleThresholdMinor: 7_700, paypalSandbox: true, usdcNetwork: "polygon" });
    await put({ paypalClientId: "pp-client" });
    expect(config(e, prg)).toMatchObject({ schedule_frequency: "weekly", require_verified_tax_form: 0, auto_settle_threshold_minor: 7_700, paypal_sandbox: 1, paypal_client_id: "pp-client" });
    expect(e.rows("SELECT usdc_network n FROM payout_provider_webhooks WHERE program_id = ?", prg)).toEqual([{ n: "polygon" }]);
    await put({ requireVerifiedTaxForm: true, paypalSandbox: false });
    expect(config(e, prg)).toMatchObject({ require_verified_tax_form: 1, paypal_sandbox: 0 });
  });

  it("a new program can start with another one's payout setup", async () => {
    const e = await boot();
    const src = (await e.mkProgram("Brand A")) as string;
    await e.call(`/v1/programs/${src}/payout-config`, {
      method: "PUT",
      headers: e.owner,
      body: { executionMode: "self_managed_api", scheduleFrequency: "monthly_1st", scheduleDayOfMonth: 15, requireVerifiedTaxForm: false, autoSettleThresholdMinor: 12_300, wiseApiToken: "wise-token", wiseProfileId: "77", stripeWebhookSecret: "whsec_a" },
    });
    const create = (body: J, headers = e.owner) => e.call("/v1/programs", { headers, body: { primaryLandingUrl: "https://b.brand.co", ...body } });
    const made = await create({ name: "Brand B", copyPayoutSetupFrom: src });
    expect(made.status).toBe(201);
    expect(made.json.payoutSettings).toEqual({ executionMode: "self_managed_api", scheduleFrequency: "monthly_1st", copiedFrom: src });
    const id = made.json.data.id as string;
    const { program_id: _a, updated_at: _b, ...from } = config(e, src);
    expect(config(e, id)).toMatchObject(from);
    expect(from).toMatchObject({ schedule_day_of_month: 15, wise_profile_id: "77", auto_settle_threshold_minor: 12_300 });
    expect(made.json.data.min_payout_minor).toBe(12_300);
    const hooks = e.rows("SELECT webhook_token t, stripe_webhook_secret_enc s FROM payout_provider_webhooks WHERE program_id IN (?, ?)", src, id);
    expect(new Set(hooks.map((h: J) => h.t)).size).toBe(2);
    expect(new Set(hooks.map((h: J) => h.s)).size).toBe(1);
    expect(JSON.stringify(made.json)).not.toMatch(/_enc|wise-token|whsec_a/);

    // Fields in the request win; an amount is not carried into another currency.
    const other = await create({ name: "Brand C", currency: "JPY", payoutScheduleFrequency: "weekly", copyPayoutSetupFrom: src });
    expect(config(e, other.json.data.id)).toMatchObject({ schedule_frequency: "weekly", wise_profile_id: "77", auto_settle_threshold_minor: 5_000 });
  });

  it("refuses another workspace's program and a caller without payout rights, and creates nothing", async () => {
    const e = await boot();
    const src = (await e.mkProgram("Brand A")) as string;
    e.insert("programs", { id: "prg_x", org_id: "org_x", slug: "x", name: "X", status: "active", currency: "USD" });
    e.insert("payout_rail_configs", { program_id: "prg_x", org_id: "org_x", execution_mode: "self_managed_api", schedule_frequency: "weekly", wise_api_token_enc: "cipher", updated_at: 1 });
    const before = e.rows("SELECT COUNT(*) n FROM programs");
    for (const from of ["prg_x", "prg_missing", 7]) {
      const r = await e.call("/v1/programs", { headers: e.owner, body: { name: "New", primaryLandingUrl: "https://n.brand.co", copyPayoutSetupFrom: from } });
      expect(r.status, String(from)).toBe(400);
      expect(JSON.stringify(r.json)).toContain("copyPayoutSetupFrom");
    }
    const limited = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "p", scopes: ["programs:read", "programs:write"] })}` };
    const r = await e.call("/v1/programs", { headers: limited, body: { name: "New", primaryLandingUrl: "https://n.brand.co", copyPayoutSetupFrom: src } });
    expect([r.status, r.json.error?.code]).toEqual([403, "forbidden_insufficient_role"]);
    expect(e.rows("SELECT COUNT(*) n FROM programs")).toEqual(before);
  });
});

describe("provider events for several brands", () => {
  /** Brand B's payout, and a signed Stripe event arriving at brand A's address. */
  async function crossEvent(opts: { secretB: string; storedTransfer: string; org?: string }) {
    const { e, a, b, paid } = await twoBrands();
    const put = (id: string, secret: string) => e.call(`/v1/programs/${id}/payout-config`, { method: "PUT", headers: e.owner, body: { stripeWebhookSecret: secret } });
    await put(a, "whsec_shared_a");
    await put(b, opts.secretB);
    const { item } = paid(b, "aff_b", 5_000, { payout_rail: "stripe_connect", status: "sent", settled_at: null, external_transfer_id: opts.storedTransfer });
    // The brand's ledger really holds the locked amount, so releasing it can be booked.
    await e.led.ns.getByName(`${ORG}:${b}`).postTransaction(ORG, b, {
      txId: "jtx_locked", idempotencyKey: "t_locked", txType: "manual_adjustment", currency: "USD", referenceType: "payout_item", referenceId: item, memo: "test",
      lines: [
        { accountCode: "MERCHANT_EXPENSE", accountType: "expense", debitMinor: 5_000, creditMinor: 0 },
        { accountCode: ACCOUNTS.affLocked("aff_b"), accountType: "liability", debitMinor: 0, creditMinor: 5_000 },
      ],
    }, Date.now());
    if (opts.org) e.sq.prepare("UPDATE payout_items SET org_id = ? WHERE id = ?").run(opts.org, item);
    const token = e.rows("SELECT webhook_token t FROM payout_provider_webhooks WHERE program_id = ?", a)[0].t;
    const body = { id: "evt_1", type: "transfer.reversed", data: { object: { id: "tr_real", object: "transfer", reversed: true, amount: 5000, amount_reversed: 5000, metadata: { payout_item_id: item } } } };
    const t = Math.floor(Date.now() / 1000);
    const sig = `t=${t},v1=${await hmacSha256Hex("whsec_shared_a", `${t}.${JSON.stringify(body)}`)}`;
    const r = await e.call(`/v1/webhooks/payouts/stripe/${token}`, { headers: { "Stripe-Signature": sig }, body });
    return { r, status: e.rows("SELECT status s FROM payout_items WHERE id = ?", item)[0].s };
  }

  it("match another brand's payout by the transfer that paid it, or by the shared secret", async () => {
    expect(await crossEvent({ secretB: "whsec_own_b", storedTransfer: "tr_real" })).toMatchObject({ r: { status: 200, json: { statusApplied: "failed_unlocked" } }, status: "failed_unlocked" });
    expect(await crossEvent({ secretB: "whsec_shared_a", storedTransfer: "pending_of_stripe_x" })).toMatchObject({ r: { status: 200 }, status: "failed_unlocked" });
  });

  it("can't touch another brand's payout with only this brand's secret, nor another workspace's", async () => {
    expect(await crossEvent({ secretB: "whsec_own_b", storedTransfer: "pending_of_stripe_x" })).toMatchObject({ r: { status: 404 }, status: "sent" });
    expect(await crossEvent({ secretB: "whsec_shared_a", storedTransfer: "tr_real", org: "org_x" })).toMatchObject({ r: { status: 404 }, status: "sent" });
  });
});

describe("payout account shared between brands", () => {
  async function saleWithPeer(peer: J) {
    const { e, a, b, jane } = await twoBrands();
    const enc = await encryptField("same@pay.example", SECRET, { orgId: ORG, purpose: "affiliates.payout_details_encrypted" });
    e.sq.prepare("DELETE FROM affiliates WHERE id = 'aff_b'").run();
    e.sq.prepare("UPDATE affiliates SET payout_method_type = 'paypal', payout_details_encrypted = ? WHERE id = 'aff_a'").run(enc);
    jane(b, "aff_peer", { payout_method_type: "paypal", payout_details_encrypted: enc, ...peer });
    e.insert("attributed_clicks", { id: "clk_a", org_id: ORG, program_id: a, env_mode: "live", affiliate_id: "aff_a", clicked_at: now - 600_000, expires_at: now + 86_400_000 });
    const secret = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "s" })}` };
    await e.call("/v1/conversions", { headers: secret, body: { programId: a, externalOrderId: "o1", customerExternalId: "c1", clickId: "clk_a", amountMinor: 10_000, currency: "USD", eventKind: "initial" } });
    return { status: e.rows("SELECT status s FROM conversions")[0]?.s, rules: e.rows("SELECT rule_code r FROM fraud_flags").map((x: J) => x.r) };
  }
  const someoneElse = { email: "ring@creator.io", normalized_email: "ring@creator.io" };

  it("is fine for the same person, held for someone else, rejected for a partner banned there", async () => {
    expect((await saleWithPeer({})).rules).toEqual([]);
    const held = await saleWithPeer(someoneElse);
    expect(held.rules).toEqual(["shared_payout_destination"]);
    expect(held.status).not.toBe("rejected");
    const banned = await saleWithPeer({ ...someoneElse, status: "banned_fraud" });
    expect(banned.rules).toEqual(["shared_payout_destination"]);
    expect(banned.status).toBe("rejected");
  });

  it("keeps the full score inside one program", () => {
    const input = { affiliateEmail: "a@x.io", affiliateNormalizedEmail: "a@x.io", sharedPayoutAffiliateIds: ["aff_2"] };
    expect(evaluateConversionFraud(input).decision).toBe("auto_reject");
    expect(evaluateConversionFraud({ ...input, sharedPayoutOnlyInOtherPrograms: true }).decision).toBe("flagged_hold");
  });
});

describe("when a partner's next money is available", () => {
  it("counts every pending commission, not only the newest ones listed", async () => {
    const { e, a } = await twoBrands();
    const com = (id: string, maturesAt: number, createdAt: number, status = "pending") =>
      e.insert("commissions", { id, org_id: ORG, program_id: a, env_mode: "live", affiliate_id: "aff_a", commission_tier: 1, currency: "USD", amount_minor: 100, original_amount_minor: 100, ledger_tx_id: `jtx_${id}`, status, matures_at: maturesAt, created_at: createdAt, updated_at: createdAt });
    const day = 86_400_000;
    com("com_first", now + 2 * day, now - 28 * day);
    com("com_paid", now + day, now - 29 * day, "paid");
    com("com_past", now - day, now - 31 * day);
    for (let i = 0; i < 35; i++) com(`com_${i}`, now + 30 * day, now - i);
    const me = (await e.call("/portal/api/me", { method: "GET", headers: await e.portal("aff_a", a) })).json as J;
    expect(me.recentCommissions.some((c: J) => c.id === "com_first")).toBe(false);
    expect(me.nextReleaseAt).toBe(now + 2 * day);
  });
});
