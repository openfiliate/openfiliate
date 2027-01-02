/**
 * One search over every brand of a workspace, the payouts of one partner in one list, and the questions a new
 * program asks applicants: what an owner of several websites uses to find a person, an order or a payment.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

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

import { DEFAULT_SIGNUP_QUESTIONS } from "../packages/core/src/index.js";
import { signupQuestionLabel } from "../packages/ui/src/components/signup-question-label.js";
import { twoBrands, type J } from "./helpers/two-brands.js";

let e: Awaited<ReturnType<typeof twoBrands>>;
let ana: string;
let ben: string;
const find = async (q: string, headers = e.owner) => {
  const r = await e.call("GET", `/v1/search?q=${encodeURIComponent(q)}`, undefined, headers);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { partners: (r.json.partners as J[]).map((p) => p.handle), orders: (r.json.orders as J[]).map((o) => o.orderId), raw: r.json };
};
const order = async (programId: string, referralHandle: string, orderId: string) => {
  const r = await e.call("POST", "/v1/conversions", {
    programId, referralHandle, externalOrderId: orderId, customerExternalId: `c_${orderId}`, amountMinor: 5000, currency: "USD",
  });
  expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
};

beforeAll(async () => {
  e = await twoBrands();
  ana = await e.partner(e.alpha, "ana_coffee", "ana@mail.example");
  ben = await e.partner(e.beta, "ben_tea", "ben@mail.example");
  await e.oldCoupon(e.beta, ben, "STEEP20");
  await order(e.alpha, "ana_coffee", "#1001");
  await order(e.beta, "ben_tea", "TEA-77");
});

describe("GET /v1/search", () => {
  it("finds partners of every brand by name, email or promo code, and says which brand", async () => {
    expect((await find("mail.example")).partners.sort()).toEqual(["ana_coffee", "ben_tea"]);
    expect((await find("@ben_")).partners).toEqual(["ben_tea"]);
    const byCode = await find("steep");
    expect(byCode.partners).toEqual(["ben_tea"]);
    expect(byCode.raw.partners[0]).toMatchObject({ id: ben, programId: e.beta, programName: "Beta" });
  });

  it("finds an order by the start of its number, with or without the #, in any case", async () => {
    expect((await find("1001")).orders).toEqual(["#1001"]);
    expect((await find("#1001")).orders).toEqual(["#1001"]);
    const tea = await find("tea-7");
    expect(tea.raw.orders).toEqual([expect.objectContaining({ orderId: "TEA-77", programName: "Beta", amountMinor: 5000, currency: "USD", partnerName: "ben_tea" })]);
  });

  it("lists the newest orders first and stops at a full list", async () => {
    for (let n = 1; n <= 12; n++) await order(e.beta, "ben_tea", `LOT-${n}`);
    e.sq.prepare("UPDATE conversions SET created_at = created_at + CAST(substr(external_order_id, 5) AS INTEGER) * 1000 WHERE external_order_id LIKE 'LOT-%'").run();
    const { orders } = await find("lot-");
    expect(orders.slice(0, 3)).toEqual(["LOT-12", "LOT-11", "LOT-10"]);
    expect(orders.length).toBeLessThan(12);
  });

  it("asks for two letters, and treats % and _ as plain text", async () => {
    for (const q of ["", "a", "@a", "%%", "__"]) expect(await find(q)).toMatchObject({ partners: [], orders: [] });
  });

  it("holds a key to its program and to what it may read", async () => {
    const beta = await e.key({ programId: e.beta, scopes: ["programs:read", "affiliates:read", "conversions:read"] });
    expect((await find("mail.example", beta)).partners).toEqual(["ben_tea"]);
    expect((await find("1001", beta)).orders).toEqual([]);
    const noPeople = await e.key({ scopes: ["programs:read", "conversions:read"] });
    expect(await find("ana_coffee", noPeople)).toMatchObject({ partners: [] });
    expect((await find("1001", noPeople)).orders).toEqual(["#1001"]);
  });

  it("leaves out test data and erased partners", async () => {
    const test = { ...e.owner, "X-OpenFiliate-Env": "test" };
    expect(await find("mail.example", test)).toMatchObject({ partners: [], orders: [] });
    e.sq.prepare("UPDATE affiliates SET gdpr_redacted_at = 1 WHERE id = ?").run(ana);
    expect((await find("mail.example")).partners).toEqual(["ben_tea"]);
    e.sq.prepare("UPDATE affiliates SET gdpr_redacted_at = NULL WHERE id = ?").run(ana);
  });
});

describe("GET /v1/affiliates/:id/payouts", () => {
  const list = async (id: string, headers = e.owner) => e.call("GET", `/v1/affiliates/${id}/payouts`, undefined, headers);

  it("shows payouts with what went wrong, and requests that never became one", async () => {
    const at = Date.now();
    e.sq.prepare("INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES ('pb_1', 'org_default', ?, 'live', 'USD', 'cloud_auto_payout', 'awaiting_funding', 2, 9000, ?)").run(e.beta, at);
    const item = e.sq.prepare("INSERT INTO payout_items (id, batch_id, org_id, affiliate_id, amount_minor, currency, payout_rail, status, failure_reason, created_at) VALUES (?, 'pb_1', 'org_default', ?, ?, 'USD', 'paypal', ?, ?, ?)");
    item.run("pi_wait", ben, 4000, "locked", null, at);
    item.run("pi_fail", ben, 5000, "failed_unlocked", "PayPal account not found", at - 10);
    const request = e.sq.prepare("INSERT INTO payout_requests (id, org_id, program_id, affiliate_id, invoice_number, requested_amount_minor, currency, payout_rail, status, note, payout_item_id, requested_at) VALUES (?, 'org_default', ?, ?, ?, 3000, 'USD', 'paypal', ?, ?, ?, ?)");
    request.run("pr_no", e.beta, ben, "INV-1", "rejected", "Please add your tax form first", null, at - 20);
    request.run("pr_paid", e.beta, ben, "INV-2", "settled", null, "pi_fail", at - 30);
    const r = await list(ben);
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.data.map((p: J) => [p.id, p.kind, p.status, p.reason])).toEqual([
      ["pi_wait", "payout", "awaiting_funding", null],
      ["pi_fail", "payout", "failed_unlocked", "PayPal account not found"],
      ["pr_no", "request", "rejected", "Please add your tax form first"],
    ]);
    expect(r.json.hasMore).toBe(false);
  });

  it("is refused to a key of another brand or without the payouts right", async () => {
    expect((await list(ben, await e.key({ programId: e.alpha, scopes: ["ledger:read"] }))).json.error.code).toBe("forbidden_program_scope");
    expect((await list(ben, await e.key({ scopes: ["affiliates:read"] }))).status).toBe(403);
  });
});

describe("what a new program asks applicants", () => {
  it("asks for their site, reach and plan, none of it required", () => {
    const row = e.sq.prepare("SELECT custom_signup_fields_json FROM program_guardrails WHERE program_id = ?").get(e.alpha) as J;
    const asked = JSON.parse(row.custom_signup_fields_json) as J[];
    expect(asked.map((q) => q.key)).toEqual(["social_handle", "audience_size", "promotion_plan"]);
    expect(asked.some((q) => q.required)).toBe(false);
  });

  it("translates the standard questions, never one the merchant wrote", () => {
    const t = (key: string) => `[${key}]`;
    expect(DEFAULT_SIGNUP_QUESTIONS.map((q) => signupQuestionLabel(q, t))).toEqual(["[portal.signupQuestionChannel]", "[portal.signupQuestionReach]", "[portal.signupQuestionPlan]"]);
    expect(signupQuestionLabel({ key: "social_handle", label: "Primary Channel (YouTube / TikTok / Blog)" }, t)).toBe("[portal.signupQuestionChannel]");
    expect(signupQuestionLabel({ key: "social_handle", label: "Your Twitch name" }, t)).toBe("Your Twitch name");
  });
});
