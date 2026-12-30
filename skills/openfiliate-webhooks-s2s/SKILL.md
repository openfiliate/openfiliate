---
name: openfiliate-webhooks-s2s
description: Receive and verify OpenFiliate webhooks (OpenFiliate-Signature raw-body HMAC-SHA256 or Standard Webhooks), enforce the 300-second replay window, deduplicate by event id, rotate secrets without downtime, send signed test events, and configure partner and network S2S postbacks. Use when building, testing or debugging an endpoint that receives OpenFiliate events, or a tracker that receives OpenFiliate postbacks.
license: ELv2
compatibility: Node.js >= 18, Cloudflare Workers, Deno, Bun, Python 3.10+, Go
metadata:
  author: openfiliate
  version: "1.3.0"
  docs: "https://docs.openfiliate.com/webhooks.md"
---

# Verify OpenFiliate HMAC Webhooks & S2S Postbacks

Three outbound channels: brand **webhooks** (a signed POST of every event, below), **partner postbacks** (each partner's own tracker URL, a signed GET; section 5) and one optional program-wide **network postback** (`s2sPostbackUrl`, an unsigned GET; section 5).

Create an endpoint with `POST https://app.openfiliate.com/v1/webhooks` `{ url, subscribedEvents, signatureFormat }` (or Console → **Settings** → **Developers** → **Webhooks**); the `signingSecret` (`of_whsec_…`, or `whsec_…` for the Standard Webhooks format) is returned once: store it in the receiver's secret store. Every delivery carries `OpenFiliate-Signature: t=<unix_sec>,v1=<hex_hmac>` (also sent as `X-OpenFiliate-Signature`), `OpenFiliate-Event-Id`, `OpenFiliate-Event-Type` and `X-OpenFiliate-Delivery`. Endpoints created with `signatureFormat: "standard_webhooks"` also get `webhook-id`, `webhook-timestamp` and `webhook-signature: v1,<base64>` (HMAC over `<id>.<timestamp>.<body>`), so Svix / Standard Webhooks libraries verify them. Failed deliveries retry with exponential backoff. After 20 failed deliveries in a row, or a `410 Gone` reply, the endpoint is paused and the workspace owner is emailed; a successful test event (`POST /v1/webhooks/{id}/test`) or replay (`POST /v1/webhooks/deliveries/{id}/replay`) resumes it. Rotating a secret (`POST /v1/webhooks/{id}/rotate-secret`) keeps the old one valid for `gracePeriodHours` (default 24).

## 1. Golden Security Rules

1. **Verify Against Raw Unparsed Bytes**:
   - Read `await request.text()` (or `express.raw({ type: "application/json" })`) **before** `JSON.parse`. Never `JSON.stringify(req.body)` — key reordering or whitespace changes will invalidate the HMAC!
2. **Signed Payload Format**:
   - Compute `HMAC-SHA256(secret, `${timestamp}.${rawBody}`)` where `timestamp` is the integer Unix seconds from `t=`.
3. **Enforce Replay Window (`<= 300s`) & Constant-Time Comparison**:
   - Reject deliveries if `Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300`.
   - Compare hex digests with `crypto.timingSafeEqual`.
4. **Support Dual-Secret Zero-Downtime Rotation**:
   - During `POST https://app.openfiliate.com/v1/webhooks/:id/rotate-secret`, `OpenFiliate-Signature` may include multiple `v1=<hex>` signatures (current + grace-window previous secret). Accept the request if **any** `v1` signature matches your active secret.
5. **Deduplicate by `event.id`**:
   - Store processed `event.id` in a unique database column or KV key before executing side effects; return `2xx` within `5s`.

## 2. Reference Verification (TypeScript / WebCrypto — Edge & Node)

```ts
export async function verifyOpenFiliateWebhook(
  rawBody: string,
  signatureHeader: string,
  webhookSecret: string,
  toleranceSeconds = 300,
): Promise<boolean> {
  const parts = signatureHeader.split(",").map((p) => p.trim());
  const tPart = parts.find((p) => p.startsWith("t="));
  const v1Sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  if (!tPart || v1Sigs.length === 0) return false;

  const ts = Number(tPart.slice(2));
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > toleranceSeconds) {
    return false;
  }

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(webhookSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const macBuf = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${rawBody}`));
  const expectedHex = Array.from(new Uint8Array(macBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  return v1Sigs.some((candidate) => {
    if (candidate.length !== expectedHex.length) return false;
    let diff = 0;
    for (let i = 0; i < expectedHex.length; i++) {
      diff |= candidate.charCodeAt(i) ^ expectedHex.charCodeAt(i);
    }
    return diff === 0;
  });
}

// Route (Next.js / Workers / any Fetch API runtime):
export async function POST(request: Request): Promise<Response> {
  const rawBody = await request.text(); // raw bytes first, parse later
  const ok = await verifyOpenFiliateWebhook(rawBody, request.headers.get("OpenFiliate-Signature") ?? "", process.env.OPENFILIATE_WEBHOOK_SECRET!);
  if (!ok) return new Response("invalid signature", { status: 401 });
  const event = JSON.parse(rawBody) as { id: string; type: string; data: unknown };
  // if (await alreadyProcessed(event.id)) return new Response("ok"); then do the work, idempotently
  return new Response("ok");
}
```

A Node.js CLI that signs and checks headers ships with this skill's repo bundle: `scripts/verify-signature.mjs`.

## 3. Test the Receiver (test mode)

1. `npx @openfiliate/cli@latest webhooks trigger` has OpenFiliate send a signed `webhook.test` to your endpoint (`--endpoint <id>` when there are several). Without the CLI: `POST https://app.openfiliate.com/v1/webhooks/{id}/test`. Locally: `npx @openfiliate/cli@latest webhooks trigger conversion.created --forward-to localhost:3000/api/openfiliate/webhook` signs a sample event with `OPENFILIATE_WEBHOOK_SECRET`.
2. Check the result in `GET https://app.openfiliate.com/v1/webhooks/deliveries`. Then prove rejection by hand: forward once with a wrong `--secret whsec_wrong`, or change one byte of a captured body (or use a timestamp older than 300 seconds) and resend it with curl; each must return `401`.
3. Replay a real delivery with `POST https://app.openfiliate.com/v1/webhooks/deliveries/{id}/replay`; the receiver must treat the repeated `event.id` as already processed.
4. Run `npx @openfiliate/cli@latest doctor` before calling the receiver done.

## 4. Outbound Event Catalog

- `affiliate.applied` — A partner applied to the program.
- `affiliate.approved` — A partner application was approved.
- `affiliate.rejected` — A partner application was rejected.
- `affiliate.paused` — A partner was paused.
- `affiliate.resumed` — A paused partner was reactivated.
- `affiliate.banned` — A partner was banned for fraud.
- `affiliate.left` — A partner left the program (or erased their data) from the partner portal.
- `affiliate.tier_changed` — A partner moved to a different tier or group.
- `affiliate.tier_upgraded` — A partner was promoted to a higher tier automatically.
- `customer.attributed` — A customer was attributed to a partner.
- `coupon.redeemed` — A partner promo code was redeemed.
- `coupon.rotated` — A leaked promo code was replaced with a new one.
- `conversion.created` — A sale was attributed and commission recorded.
- `conversion.flagged` — A sale was held for fraud review.
- `conversion.approved` — A held sale was approved after review.
- `conversion.rejected` — A held sale was rejected after review.
- `conversion.refunded` — A sale was refunded before its commission was paid.
- `conversion.reinstated` — A refunded or disputed sale was reinstated.
- `commission.matured` — Commissions passed the hold period and became payable.
- `commission.clawed_back` — An already-earned commission was reversed after a refund.
- `commission.manual_granted` — A manual bonus was credited to a partner.
- `payout.withdrawal_requested` — A partner requested a payout.
- `payout.item_settled` — A payment to one partner completed.
- `payout.item_failed` — A payment to one partner failed; the amount returned to their balance.
- `payout.completed` — A payout batch finished.
- `deal.registered` — A partner registered a B2B deal.
- `deal.approved` — A registered deal was approved.
- `deal.rejected` — A registered deal was rejected.
- `creator.deliverable_approved` — A creator's sponsored content was approved.
- `creator.deliverable_rejected` — A creator's sponsored content was rejected.
- `creator.deliverable_revision_requested` — Changes were requested on a creator's sponsored content.
- Full payloads & S2S postback macro tokens (`{click_id}`, `{commission}`, `{sub1}`): `https://docs.openfiliate.com/webhooks.md`

## 5. Partner Postbacks (Partners Who Run Their Own Tracker)

For media buyers and sub-networks using Voluum, RedTrack, Binom, Everflow and similar. Each partner sets one URL for their own sales:

1. **Set it** (partner session): `PUT https://app.openfiliate.com/portal/api/postback` `{ "url": "https://tracker.example.com/pb?cid={sub1}&payout={commission}&cur={currency}&event={event}" }`. Public `https` only, at most 1024 characters, no macros in the domain. The first save creates the signing secret (`pbsec_*`); `GET /portal/api/postback` shows the URL, secret, macros and the last 20 calls.
2. **Macros**: `{event}` (`sale`, `lead`, `reversal`, `test`), `{click_id}`, `{sub1}` to `{sub5}`, `{conversion_id}`, `{order_id}`, `{amount}`, `{amount_minor}`, `{commission}`, `{commission_minor}`, `{currency}`, `{status}`, `{test}`, `{timestamp}`. Put the tracker's click id on the partner link as `?sub1=...` and read it back with `{sub1}`.
3. **Verify**: each GET carries `X-OpenFiliate-Timestamp` and `X-OpenFiliate-Signature: v1=<hex>` = HMAC-SHA256(secret, `<timestamp>.<full URL called>`). Reject timestamps older than 300 seconds and compare in constant time.
4. **Test and rotate**: `POST /portal/api/postback/test` sends `event=test&test=1` with sample values and returns the HTTP result; `POST /portal/api/postback/rotate-secret` replaces the secret at once.
5. **Delivery**: live sales and leads only (never test mode); failures retry after 5 minutes, 30 minutes and 2 hours; redirects are not followed.
6. **Brand view**: `GET https://app.openfiliate.com/v1/affiliates/{affiliateId}/postback` (`affiliates:read`) shows whether the partner uses one, its host and recent results, never the full URL or secret.

Program-wide network postback: `PUT https://app.openfiliate.com/v1/programs/{programId}/guardrails` `{ "s2sPostbackUrl": "https://..." }` calls one URL for every recorded, non-held sale with the same macros plus `{affiliate_id}`. It is not signed or retried; use a webhook when you need either.
