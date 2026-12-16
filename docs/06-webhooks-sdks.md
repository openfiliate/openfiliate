---
title: "Connect SDKs and Webhooks to Your Instance"
edition: "open-source-self-hosted"
category: "Deployment & Hardening"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/webhooks-sdks"
markdown_url: "https://docs.openfiliate.com/oss/webhooks-sdks.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Connect SDKs and Webhooks to Your Instance

> **What you'll do:** point the tracking script, SDKs and billing-provider webhooks at your instance, and receive signed webhooks from it.
> **You need:** a deployed instance, its address (below, `https://affiliates.example.com`) and API keys from the console.

> **SDK packages are not published to package registries yet.** Until they are, use the script tag served by your instance (first example) and call your instance's REST API directly, or vendor an SDK from [`sdks/`](../sdks/README.md). Request bodies are the same as on OpenFiliate Cloud.

Your application code is the same for self-hosted and Cloud. Only the address changes.

## Tracking script

Your instance serves the script at `/of.js`:

```html
<script
  async
  src="https://affiliates.example.com/of.js"
  data-key="of_pk_live_your_publishable_key"
  data-endpoint="https://affiliates.example.com"
  data-stripe-auto="true"
></script>
```

Consent and Global Privacy Control options are in [`sdks/README.md`](../sdks/README.md#tracking-script-privacy-options).

### Conversion paths

Every click records its partner, campaign tags (`utm_*`, read on the server), country and a coarse device type
(mobile, tablet, desktop and the OS). It never records an IP address or the user agent; the network hash used for
same-day unique visitors and fraud checks is dropped 90 days after the click's window ends. When a visitor clicks a
second partner's link, the script reports the click it already had, so the server can chain them. At sign-up
(`of("identify", userId, { eventName: "Sign up" })` or `POST /v1/customers`) the whole chain becomes that
customer's, and each sale records the click it was credited to.

- **Console → Customers** shows each customer's journey: clicks, promo codes, sign-up, trial, milestones, sales and
  refunds in order, with the step that earned the commission marked and the time from first touch to first sale.
- **Console → Reports → Conversion paths** shows touches and time to the first sale, the most common partner
  sequences, and each partner's role (solo, introduced, influenced, closed, assists). Roles never change who is paid.
- API: `GET /v1/customers/{id}/journey`, `GET /v1/analytics/conversion-paths`, and `POST /v1/events` for milestones
  such as "Onboarding completed" (send an `eventId` so retries count once; milestones never create commissions).
  MCP: `get_customer_journey`, `get_conversion_paths`.
- Erasing a customer (`DELETE /v1/customers/{id}/gdpr-erase`) removes their milestones and strips landing pages,
  campaign tags, country and device from their clicks; the clicks stay as counts in partner reports.

## SDKs

Server SDKs take a secret key and a base URL:

```typescript
import { OpenFiliateServer } from "@openfiliate/sdk-server";

export const openfiliate = new OpenFiliateServer({
  baseUrl: "https://affiliates.example.com",
  secretKey: process.env.OPENFILIATE_SECRET_KEY!,
});
```

```python
import os
from openfiliate import OpenFiliateClient

client = OpenFiliateClient(
    os.environ["OPENFILIATE_SECRET_KEY"],
    base_url="https://affiliates.example.com",
)
```

Browser and mobile SDKs take a publishable key and an endpoint:

```swift
import OpenFiliateKit

let openfiliate = OpenFiliateMobileClient(
    publishableKey: "of_pk_live_your_publishable_key",
    endpoint: URL(string: "https://affiliates.example.com")!
)
```

The other SDKs follow the same pattern (`createOpenFiliateClient({ publishableKey, endpoint })` in `sdk-web`, `OpenFiliateAndroid(publishableKey, endpoint)` in Kotlin, `NewClient(key, WithBaseURL(...))` in Go). See [`sdks/README.md`](../sdks/README.md) for the full list.

## Inbound webhooks from billing providers

Add the provider on the console's integrations page. It shows the webhook URL, which has the form `https://affiliates.example.com/v1/ingest/<provider>/<token>`. Register that URL in the provider's dashboard and save the provider's signing secret on the connector.

| Provider | `<provider>` | Signature checked |
| --- | --- | --- |
| Stripe | `stripe` | `Stripe-Signature` (HMAC-SHA256 over the raw body) |
| Shopify | `shopify` | `X-Shopify-Hmac-Sha256` (base64 HMAC-SHA256); gift-card line items are excluded |
| Paddle Billing | `paddle` | `Paddle-Signature` (`ts=...;h1=...`) |
| Polar | `polar` | Standard Webhooks (`webhook-signature`) |
| Lemon Squeezy | `lemonsqueezy` | `X-Signature` (HMAC-SHA256 hex) |
| WooCommerce | `woocommerce` | `X-WC-Webhook-Signature` (base64 HMAC-SHA256) |
| Chargebee | `chargebee` | HTTP basic auth (Chargebee does not sign bodies; the console generates the password) |
| Apple App Store Server Notifications V2 | `apple_app_store` | Signed JWS checked against Apple's certificate chain |
| Google Play RTDN | `google_play` | Pub/Sub OIDC token (secret `oidc:<service-account-email>`) |
| RevenueCat | `revenuecat` | `Authorization: Bearer <secret>` (constant-time compare) |
| Adapty | `adapty` | `Authorization` secret or `X-Adapty-Signature` HMAC |

Sandbox events (for example RevenueCat `SANDBOX`) are recorded in test mode, not live.

## Outbound webhooks from your instance

Your instance signs webhooks the same way as OpenFiliate Cloud:

- `OpenFiliate-Signature: t=<unix seconds>,v1=<hex>` is the HMAC-SHA256 of `<t>.<raw body>` with the endpoint's signing secret.
- Endpoints set to the Standard Webhooks format also get `webhook-id`, `webhook-timestamp` and `webhook-signature`.

On your receiving server: verify the raw body before parsing it, reject timestamps older than 300 seconds, and ignore event `id`s you have already processed.

Steps (with the CLI signed in to your instance, see [MCP and AI tools](./08-mcp-ai.md)):

1. Register an endpoint: `npx @openfiliate/cli@latest webhooks create --url <your endpoint>` (or `POST /v1/webhooks`).
2. Store the signing secret in your server's environment.
3. Send a test event: `npx @openfiliate/cli@latest webhooks test <id>` (or `POST /v1/webhooks/:id/test`). To try your handler locally without the server, `webhooks trigger <event> --forward-to <url>` signs a sample event on your machine.
4. Check deliveries: `npx @openfiliate/cli@latest webhooks deliveries` (or `GET /v1/webhooks/deliveries`).

## Next

- [Ledger, payouts and tax](./07-ledger-byok-payouts.md)
- [MCP and AI tools](./08-mcp-ai.md)
