import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  applyFieldMapping,
  readPath,
  suggestFieldMapping,
  toMinorUnits,
  validateFieldMapping,
  validateSignatureScheme,
  verifyMappedSignature,
  type FieldMapping,
} from "../packages/integrations/src/index.js";

const NOW = Date.parse("2026-12-08T10:00:00Z");

// A payload shaped like a typical small gateway (decimal amounts, metadata carried through checkout).
const sample = {
  id: "evt_9001",
  eventType: "checkout.completed",
  created_at: "2026-12-08T09:59:00Z",
  object: {
    id: "ch_123",
    order: { id: "ord_555", amount: "49.90", currency: "eur" },
    customer: { id: "cust_77", email: "buyer@example.com" },
    metadata: { of_click: "clk_ABC", discount_code: "maya20" },
    mode: "test",
  },
  livemode: false,
};

const mapping: FieldMapping = {
  eventType: "eventType",
  eventMap: { "checkout.completed": "sale", "subscription.paid": "renewal", "refund.created": "refund" },
  eventId: "id",
  orderId: "object.order.id",
  customerId: "object.customer.id",
  email: "object.customer.email",
  amount: "object.order.amount",
  amountUnit: "major",
  currency: "object.order.currency",
  clickId: "object.metadata.of_click",
  couponCode: "object.metadata.discount_code",
  testFlag: "livemode",
  testWhenFalse: true,
};

describe("any-provider webhook sources: field mapping", () => {
  it("reads nested paths safely", () => {
    expect(readPath(sample, "object.order.id")).toBe("ord_555");
    expect(readPath({ a: [{ b: 2 }] }, "a[0].b")).toBe(2);
    expect(readPath(sample, "$.object.customer.email")).toBe("buyer@example.com");
    expect(readPath(sample, "object.__proto__.x")).toBeUndefined();
    expect(readPath(sample, "missing.path")).toBeUndefined();
  });

  it("converts amounts to minor units per currency", () => {
    expect(toMinorUnits("49.90", "major", "EUR")).toBe(4990);
    expect(toMinorUnits(1500, "major", "JPY")).toBe(1500);
    expect(toMinorUnits("1.234", "major", "KWD")).toBe(1234);
    expect(toMinorUnits(4990, "minor", "USD")).toBe(4990);
    expect(toMinorUnits("-1", "major", "USD")).toBeNull();
  });

  it("turns a provider's sale into a credited test-mode sale with the click and code", () => {
    const r = applyFieldMapping(sample, mapping, { nowMs: NOW });
    expect(r.ok).toBe(true);
    if (!r.ok || "ignored" in r) throw new Error("expected an event");
    const ev = r.event as Record<string, unknown>;
    expect(ev.kind).toBe("payment_succeeded");
    expect(ev.envMode).toBe("test");
    expect(ev.externalOrderId).toBe("ord_555");
    expect(ev.grossAmountMinor).toBe(4990);
    expect(ev.currency).toBe("EUR");
    expect(ev.clickId).toBe("clk_ABC");
    expect(ev.couponCode).toBe("MAYA20");
  });

  it("ignores events the merchant didn't map, and maps refunds to the original order", () => {
    expect(applyFieldMapping({ ...sample, eventType: "customer.updated" }, mapping, { nowMs: NOW })).toEqual({
      ok: true,
      ignored: true,
      eventName: "customer.updated",
    });
    const refund = applyFieldMapping(
      { ...sample, eventType: "refund.created", object: { ...sample.object, order: { id: "ord_555", amount: "10.00", currency: "EUR" } } },
      mapping,
      { nowMs: NOW },
    );
    if (!refund.ok || "ignored" in refund) throw new Error("expected a refund");
    expect((refund.event as Record<string, unknown>).kind).toBe("refund_or_dispute");
    expect((refund.event as Record<string, unknown>).refundAmountMinor).toBe(1000);
  });

  it("reports which field is missing instead of crediting a broken sale", () => {
    const r = applyFieldMapping({ ...sample, object: { ...sample.object, order: { id: "ord_1" } } }, mapping, { nowMs: NOW });
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error();
    expect(["amountMinor", "currency"]).toContain(r.field);
  });

  it("suggests a usable mapping from one sample delivery", () => {
    const s = suggestFieldMapping(sample);
    expect(s.eventType).toBe("eventType");
    expect(s.sampleEventName).toBe("checkout.completed");
    expect(s.amount).toBe("object.order.amount");
    expect(s.amountUnit).toBe("major");
    expect(s.currency).toBe("object.order.currency");
    expect(s.email).toBe("object.customer.email");
    expect(s.clickId).toBe("object.metadata.of_click");
    expect(s.couponCode).toBe("object.metadata.discount_code");
    expect(s.testFlag).toBe("livemode");
    expect(s.testWhenFalse).toBe(true);
  });

  it("validates mappings and schemes from the console", () => {
    expect(validateFieldMapping(mapping)).toBeNull();
    expect(validateFieldMapping({ ...mapping, eventMap: { x: "refund" } })).toMatch(/sale/);
    expect(validateFieldMapping({ ...mapping, amountUnit: "cents" })).toMatch(/amountUnit/);
    expect(validateSignatureScheme({ kind: "hmac", header: "creem-signature", algorithm: "sha256", encoding: "hex" })).toBeNull();
    expect(validateSignatureScheme({ kind: "hmac", header: "bad header!", algorithm: "sha256", encoding: "hex" })).toMatch(/header/);
    expect(validateSignatureScheme({ kind: "mystery" })).toMatch(/kind/);
  });
});

describe("any-provider webhook sources: signature verification", () => {
  const body = JSON.stringify(sample);
  const secret = "whsec_test_secret_value";

  it("checks a plain body HMAC (hex, optional prefix) and rejects tampering", async () => {
    const sig = createHmac("sha256", secret).update(body).digest("hex");
    const scheme = { kind: "hmac" as const, header: "X-Signature", algorithm: "sha256" as const, encoding: "hex" as const, prefix: "sha256=" };
    expect((await verifyMappedSignature(scheme, body, new Headers({ "X-Signature": `sha256=${sig}` }), secret, NOW)).ok).toBe(true);
    expect((await verifyMappedSignature(scheme, body + " ", new Headers({ "X-Signature": sig }), secret, NOW)).ok).toBe(false);
    expect((await verifyMappedSignature(scheme, body, new Headers({}), secret, NOW)).ok).toBe(false);
  });

  it("checks base64 HMACs and signed timestamps, refusing stale ones", async () => {
    const ts = String(Math.floor(NOW / 1000));
    const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("base64");
    const scheme = {
      kind: "hmac" as const,
      header: "X-Sig",
      algorithm: "sha256" as const,
      encoding: "base64" as const,
      signedPayload: "timestamp.body" as const,
      timestampHeader: "X-Timestamp",
    };
    expect((await verifyMappedSignature(scheme, body, new Headers({ "X-Sig": sig, "X-Timestamp": ts }), secret, NOW)).ok).toBe(true);
    expect((await verifyMappedSignature(scheme, body, new Headers({ "X-Sig": sig, "X-Timestamp": ts }), secret, NOW + 3600_000)).ok).toBe(false);
  });

  it("checks Standard Webhooks and Stripe-style signatures", async () => {
    const id = "msg_1", ts = String(Math.floor(NOW / 1000));
    const key = Buffer.from("c2VjcmV0LWtleS1ieXRlcw==", "base64");
    const sw = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
    const swHeaders = new Headers({ "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sw}` });
    expect((await verifyMappedSignature({ kind: "standard_webhooks" }, body, swHeaders, "whsec_c2VjcmV0LWtleS1ieXRlcw==", NOW)).ok).toBe(true);

    const st = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    const stScheme = { kind: "stripe_style" as const, header: "X-Pay-Signature" };
    expect((await verifyMappedSignature(stScheme, body, new Headers({ "X-Pay-Signature": `t=${ts},v1=${st}` }), secret, NOW)).ok).toBe(true);
    expect((await verifyMappedSignature(stScheme, body, new Headers({ "X-Pay-Signature": `t=${ts},v1=00` }), secret, NOW)).ok).toBe(false);
  });

  it("labels weaker schemes so their credits can be held for review", async () => {
    const shared = await verifyMappedSignature({ kind: "shared_secret_header", header: "X-Token" }, body, new Headers({ "X-Token": secret }), secret, NOW);
    expect(shared).toEqual({ ok: true, strength: "shared_secret" });
    expect(await verifyMappedSignature({ kind: "none" }, body, new Headers(), "", NOW)).toEqual({ ok: true, strength: "unsigned" });
  });
});
