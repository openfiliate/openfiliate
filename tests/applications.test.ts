/** Applying, inviting and adding partners: who is approved at once, who is a duplicate, and what an invitation offers. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { twoBrands, type J } from "./helpers/two-brands.js";

let w: Awaited<ReturnType<typeof twoBrands>>;
const apply = (email: string, ip: string, extra: J = {}) =>
  w.call(
    "POST",
    "/portal/api/join",
    { programId: w.alpha, email, password: "a-long-password-1", displayName: "Kai Ode", acceptedTerms: true, ...extra },
    { "cf-connecting-ip": ip, "X-Forwarded-For": ip },
  );
const row = (email: string) => w.sq.prepare("SELECT * FROM affiliates WHERE program_id = ? AND email = ?").get(w.alpha, email) as J;
const mails = (template: string) => w.sq.prepare("SELECT to_email, subject, html_body FROM email_deliveries WHERE template = ?").all(template) as J[];
beforeEach(async () => {
  w = await twoBrands();
  w.ok(await w.call("PATCH", `/v1/programs/${w.alpha}`, { autoApproveAffiliates: true }), "auto approve");
});

describe("automatic approval", () => {
  it("approves a new applicant at once: they are not their own neighbour", async () => {
    const r = await apply("kai@site.example", "203.0.113.7");
    expect([r.status, r.json.status], JSON.stringify(r.json)).toEqual([201, "active"]);
    expect(row("kai@site.example").risk_flags_json).toBeNull();
  });

  it("holds the second applicant from the same network for a person", async () => {
    await apply("kai@site.example", "203.0.113.7");
    const r = await apply("lee@other.example", "203.0.113.9", { displayName: "Lee" });
    expect([r.status, r.json.status]).toEqual([201, "pending"]);
    expect(JSON.parse(row("lee@other.example").risk_flags_json)).toEqual(["shared_network"]);
    expect(mails("merchant.application_received")).toHaveLength(1);
    expect(mails("partner.application_received").map((m) => m.to_email)).toEqual(["lee@other.example"]);
  });
});

describe("the same person under another spelling", () => {
  it("is told they already have an account, wherever they come in", async () => {
    expect((await apply("kai.ode@gmail.com", "203.0.113.7")).status).toBe(201);
    const again = await apply("kaiode+deals@gmail.com", "203.0.113.8");
    expect([again.status, again.json.error.code]).toEqual([409, "already_registered"]);
    const invited = await w.call("POST", `/v1/programs/${w.alpha}/invitations`, { email: "kaiode@gmail.com" });
    expect([invited.status, invited.json.error.code]).toEqual([409, "already_partner"]);
    const added = await w.call("POST", "/v1/affiliates", { programId: w.alpha, email: "kaiode@gmail.com", displayName: "Kai", referralHandle: "kai2" });
    expect([added.status, added.json.error.code, added.json.error.affiliateId]).toEqual([409, "already_partner", row("kai.ode@gmail.com").id]);
    expect((await w.call("POST", `/v1/programs/${w.beta}/invitations`, { email: "kaiode@gmail.com" })).status).toBe(201);
  });
});

describe("applying again after a decline", () => {
  it("tells both sides, like the first time", async () => {
    w.ok(await w.call("PATCH", `/v1/programs/${w.alpha}`, { autoApproveAffiliates: false }), "manual");
    w.ok(await w.call("PUT", `/v1/programs/${w.alpha}/guardrails`, { reapplyCooldownDays: 0 }), "cooldown");
    await apply("kai@site.example", "203.0.113.7");
    const id = row("kai@site.example").id as string;
    w.ok(await w.call("PATCH", `/v1/affiliates/${id}`, { status: "rejected", rejectionReason: "Not now" }), "reject");
    const r = await apply("kai@site.example", "203.0.113.7");
    expect([r.status, r.json.reapplied, r.json.status], JSON.stringify(r.json)).toEqual([201, true, "pending"]);
    expect(row("kai@site.example").risk_flags_json).toBeNull();
    expect(mails("partner.application_received")).toHaveLength(2);
    expect(mails("merchant.application_received")).toHaveLength(2);
  });
});

describe("inviting someone again", () => {
  it("offers the new terms and keeps those it didn't name", async () => {
    const path = `/v1/programs/${w.alpha}/invitations`;
    const first = w.ok(await w.call("POST", path, { email: "ann@blog.example", displayName: "Ann", customRateBps: 2500 }), "first");
    const second = w.ok(await w.call("POST", path, { email: "ann@blog.example", customRateBps: 4000 }), "second");
    expect(second).toMatchObject({ resent: true, inviteUrl: first.inviteUrl, data: { id: first.data.id, custom_rate_bps: 4000, display_name: "Ann" } });
    const third = w.ok(await w.call("POST", path, { email: "ann@blog.example" }), "third");
    expect(third.data.custom_rate_bps).toBe(4000);
  });
});

describe("turning off the tax form rule", () => {
  it("lets the withdrawals that waited for a form go on, in that program only", async () => {
    const wait = async (programId: string, id: string) => {
      const aff = await w.partner(programId, id);
      w.sq
        .prepare(
          "INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, currency, requested_amount_minor, payout_rail, status, invoice_number, note, requested_at) VALUES (?, 'org_default', ?, ?, 'USD', 5000, 'paypal', 'held_missing_tax', ?, 'Tax form required', ?)",
        )
        .run(`prq_${id}`, programId, aff, `INV-${id}`, Date.now());
    };
    await wait(w.alpha, "ann");
    await wait(w.beta, "bea");
    w.ok(await w.call("PUT", `/v1/programs/${w.alpha}/payout-config`, { scheduleFrequency: "monthly_1st" }), "other setting");
    const state = () => (w.sq.prepare("SELECT id, status FROM payout_requests ORDER BY id").all() as J[]).map((r) => r.status);
    expect(state()).toEqual(["held_missing_tax", "held_missing_tax"]);
    w.ok(await w.call("PUT", `/v1/programs/${w.alpha}/payout-config`, { requireVerifiedTaxForm: false }), "rule off");
    expect(state()).toEqual(["requested", "held_missing_tax"]);
  });
});
