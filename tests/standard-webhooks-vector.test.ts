/**
 * Standard Webhooks (standardwebhooks.com) interoperability: endpoints created with
 * `signatureFormat: "standard_webhooks"` must verify with the official libraries. Pinned to the
 * specification's published test vector (secret, message id, timestamp, payload → signature).
 */
import { describe, expect, it } from "vitest";
import { signStandardWebhookHeaders, verifyStandardWebhookHeaders } from "../packages/core/src/crypto.js";

const VECTOR = {
  secret: "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
  id: "msg_p5jXN8AQM9LWM0D4loKWxJek",
  timestamp: 1614265330,
  payload: '{"test": 2432232314}',
  signature: "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=",
};

describe("Standard Webhooks signatures", () => {
  it("match the specification's test vector (key = Base64-decoded part after whsec_)", async () => {
    const h = await signStandardWebhookHeaders(VECTOR.id, VECTOR.payload, VECTOR.secret, { timestampSec: VECTOR.timestamp });
    expect(h).toEqual({ "webhook-id": VECTOR.id, "webhook-timestamp": String(VECTOR.timestamp), "webhook-signature": VECTOR.signature });
  });

  it("verify within the tolerance, and refuse tampered bodies, other secrets and stale timestamps", async () => {
    const headers = { webhookId: VECTOR.id, webhookTimestamp: String(VECTOR.timestamp), webhookSignature: VECTOR.signature };
    expect(await verifyStandardWebhookHeaders(VECTOR.payload, headers, VECTOR.secret, 300, VECTOR.timestamp + 10)).toBe(true);
    expect(await verifyStandardWebhookHeaders('{"test": 1}', headers, VECTOR.secret, 300, VECTOR.timestamp)).toBe(false);
    expect(await verifyStandardWebhookHeaders(VECTOR.payload, headers, "whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", 300, VECTOR.timestamp)).toBe(false);
    expect(await verifyStandardWebhookHeaders(VECTOR.payload, headers, VECTOR.secret, 300, VECTOR.timestamp + 3600)).toBe(false);
  });

  it("sign with both secrets during a rotation (space-separated signatures)", async () => {
    const h = await signStandardWebhookHeaders(VECTOR.id, VECTOR.payload, "whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", {
      timestampSec: VECTOR.timestamp,
      previousSecret: VECTOR.secret,
    });
    expect(h["webhook-signature"].split(" ")).toHaveLength(2);
    expect(h["webhook-signature"].split(" ")[1]).toBe(VECTOR.signature);
  });
});
