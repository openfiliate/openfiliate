/** Everyone can see why a commission was credited, reduced or taken back; what a brand keeps private stays private. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { signPayloadToken } from "../packages/core/src/index.js";
import { reasonForPartner } from "../packages/api-engine/src/service.js";
import { twoBrands, type J } from "./helpers/two-brands.js";

let w: Awaited<ReturnType<typeof twoBrands>>;
let ann: string;
const sale = async (order: string, extra: J = {}) =>
  w.ok(
    await w.call("POST", "/v1/conversions", { programId: w.alpha, externalEventId: `evt_${order}`, externalOrderId: order, customerExternalId: `cus_${order}`, referralHandle: "ann", channel: "web", eventKind: "one_time", currency: "USD", grossAmountMinor: 10_000, ...extra }),
    order,
  ).conversion.id as string;
const asPartner = async (path: string, id = ann) => {
  const token = await signPayloadToken({ sub: id, affiliateId: id, orgId: "org_default", programId: w.alpha, scope: "portal_session", iat: Date.now(), exp: Date.now() + 3600_000 }, w.env.SIGNING_SECRET);
  return w.call("GET", path, undefined, { Authorization: `Bearer ${token}` });
};
beforeEach(async () => {
  w = await twoBrands({ realLedger: true });
  w.ok(await w.call("PATCH", `/v1/programs/${w.alpha}`, { defaultCommissionBps: 2000 }), "rate");
  ann = await w.partner(w.alpha, "ann");
});

describe("reasonForPartner", () => {
  it("passes on what a person wrote, never a provider's code", () => {
    expect(reasonForPartner("Customer refunded within 14 days")).toBe("Customer refunded within 14 days");
    expect(reasonForPartner("退款")).toBe("退款");
    for (const code of ["stripe_charge_refunded", "chargebee_credit_note:waiver", "chargeback", "  ", "", null, undefined]) expect(reasonForPartner(code), String(code)).toBeNull();
  });
});

describe("a commission that changed", () => {
  it("keeps its amount, the reason and the brand's note for the partner and the brand", async () => {
    const [full, part] = [await sale("o_full"), await sale("o_part")];
    w.ok(await w.call("POST", `/v1/conversions/${full}/refund`, { fullRefund: true, reason: "Customer sent it back" }), "full refund");
    w.ok(await w.call("POST", `/v1/conversions/${part}/refund`, { refundAmountMinor: 5000, externalRefundId: "re_1", reason: "Half of it was missing" }), "partial refund");
    const list = (await asPartner("/portal/api/commissions")).json.data as J[];
    const of = (order: string) => list.find((c) => c.orderReference === order)!;
    expect(of("o_full")).toMatchObject({ status: "voided", amountMinor: 0, originalAmountMinor: 2000, reversalReason: "refund", reversalNote: "Customer sent it back" });
    expect(of("o_part")).toMatchObject({ status: "pending", amountMinor: 1000, originalAmountMinor: 2000, reversalReason: "refund", reversalNote: "Half of it was missing" });
    const merchant = (await w.call("GET", `/v1/commissions?conversionId=${full}`)).json.data[0];
    expect(merchant).toMatchObject({ reversal_code: "refund", reversal_note: "Customer sent it back", original_amount_minor: 2000 });
  });

  it("an untouched one names no reason", async () => {
    await sale("o_ok");
    const [row] = (await asPartner("/portal/api/commissions")).json.data as J[];
    expect(row).not.toHaveProperty("reversalReason");
  });

  it("a held order that is rejected says so", async () => {
    const id = await sale("o_held");
    w.sq.prepare("UPDATE conversions SET status = 'flagged_hold' WHERE id = ?").run(id);
    w.sq.prepare("UPDATE commissions SET status = 'flagged_hold' WHERE conversion_id = ?").run(id);
    w.ok(await w.call("POST", `/v1/conversions/${id}/review`, { decision: "reject", reason: "This was your own order" }), "reject");
    expect((await asPartner("/portal/api/commissions")).json.data[0]).toMatchObject({ status: "voided", reversalReason: "rejected", reversalNote: "This was your own order" });
  });
});

describe("an order", () => {
  it("says how its customer was credited", async () => {
    await sale("o_handle");
    w.oldCoupon(w.alpha, ann, "ANNSAVE");
    await new Promise((r) => setTimeout(r, 5));
    await sale("o_code", { referralHandle: undefined, couponCode: "ANNSAVE" });
    const rows = (await w.call("GET", `/v1/conversions?programId=${w.alpha}`)).json.data as J[];
    const methodOf = (order: string) => rows.find((r) => r.external_order_id === order)?.attribution_method;
    expect(methodOf("o_code")).toBe("web_coupon");
    expect(methodOf("o_handle")).toBeTruthy();
    const one = (await w.call("GET", `/v1/conversions/${rows[0]!.id}`)).json.data;
    expect(one.attribution_method).toBe(rows[0]!.attribution_method);
  });
});

describe("banning a partner", () => {
  it("doesn't send the partner the brand's private reason", async () => {
    w.ok(await w.call("PATCH", `/v1/affiliates/${ann}`, { status: "banned_fraud", rejectionReason: "Suspected stolen cards, see case 12" }), "ban");
    const mails = w.sq.prepare("SELECT template, html_body, text_body FROM email_deliveries WHERE template = 'partner.status_banned'").all() as J[];
    expect(mails).toHaveLength(1);
    expect(JSON.stringify(mails)).not.toContain("stolen cards");
    expect(JSON.stringify(w.sq.prepare("SELECT * FROM audit_logs WHERE action = 'affiliate.banned_fraud'").all())).toContain("stolen cards");
  });
});
