---
title: "Pointing All 14 SDKs, Stripe & Mobile IAP Webhooks at Your Instance"
edition: "open-source-self-hosted"
category: "Deployment & Hardening"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/webhooks-sdks"
markdown_url: "https://docs.openfiliate.com/oss/webhooks-sdks.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Pointing All 14 SDKs, Stripe & Mobile IAP Webhooks at Your Instance

> Point the tracking script, server code and provider webhooks at your own instance by changing one address.

> **INFO — Package publishing is in progress:** The SDK packages aren't published yet. Until they are, point the script tag at your instance (shown first below) and call your instance's REST API directly; the request bodies are the same as on OpenFiliate Cloud.

## Unified `baseUrl` Configuration Across Web, Backend & Mobile SDKs

Your application code stays identical between OpenFiliate Self-Hosted and OpenFiliate Cloud — only the endpoint origin (`https://affiliates.yourdomain.com`) changes:

### Web Snippet (of.js) (`index.html`)

```html
<script
  async
  src="https://affiliates.yourdomain.com/of.js"
  data-key="of_pk_live_your_publishable_key"
  data-endpoint="https://affiliates.yourdomain.com"
  data-welcome-banner="true"
  data-stripe-auto="true"
></script>
```

### Node / TypeScript (`openfiliate.ts`)

```typescript
import { OpenFiliateServer } from "@openfiliate/sdk-server";

export const ofServer = new OpenFiliateServer({
  baseUrl: "https://affiliates.yourdomain.com", // Your self-hosted Worker URL
  secretKey: process.env.OPENFILIATE_SECRET_KEY!,
});
```

### Python / Go / PHP / Ruby (`polyglot_self_host.py`)

```python
from openfiliate import OpenFiliateClient

client = OpenFiliateClient(
    os.environ["OPENFILIATE_SECRET_KEY"],
    base_url="https://affiliates.yourdomain.com",  # Points directly to your self-hosted Worker!
)
```

### iOS Swift / Android Kotlin (`AppBootstrap.swift`)

```swift
import OpenFiliateKit

let ofKit = OpenFiliateKit(
    publishableKey: "of_pk_live_your_publishable_key",
    endpoint: URL(string: "https://affiliates.yourdomain.com")!
)
```

## Self-Hosted Inbound Billing & Store Webhook Endpoints

Register your self-hosted webhook URLs inside each billing or app-store dashboard and save the matching signing secret on your Program settings in `/app`:

| Provider | Self-Hosted Webhook URL | Signature Verification |
| --- | --- | --- |
| Stripe Billing | `https://affiliates.yourdomain.com/v1/ingest/stripe/:token` | `Stripe-Signature` (`t=...,v1=...` raw-byte HMAC-SHA256) |
| Shopify | `https://affiliates.yourdomain.com/v1/ingest/shopify/:token` | `X-Shopify-Hmac-Sha256` (base64 HMAC-SHA256; excludes `gift_card: true` items) |
| Paddle Billing v2 | `https://affiliates.yourdomain.com/v1/ingest/paddle/:token` | `Paddle-Signature` (`ts=...;h1=...` HMAC-SHA256) |
| Polar.sh / Lemon Squeezy | `https://affiliates.yourdomain.com/v1/ingest/polar/:token` / `.../lemonsqueezy/:token` | Standard Webhooks / `X-Signature` HMAC-SHA256 |
| Apple App Store V2 | `https://affiliates.yourdomain.com/v1/ingest/apple_app_store/:token` | Apple Root G3 X.509 `x5c` chain + ES256 JWS (`signedPayload`) |
| Google Play RTDN | `https://affiliates.yourdomain.com/v1/ingest/google_play/:token` | Google Cloud Pub/Sub RS256 OIDC JWT (`oidc:<service-account>`) |
| RevenueCat / Adapty | `https://affiliates.yourdomain.com/v1/ingest/revenuecat/:token` / `.../adapty/:token` | Constant-time `Authorization: Bearer <secret>` + `SANDBOX` isolation |

## Receiving OpenFiliate webhooks from your instance

Your instance signs outbound webhooks exactly like OpenFiliate Cloud: `OpenFiliate-Signature: t=<unix seconds>,v1=<hex>` is the HMAC-SHA256 of `<t>.<raw body>` with the endpoint's signing secret, and endpoints set to the Standard Webhooks format also get `webhook-id`, `webhook-timestamp` and `webhook-signature`. Verify the raw body before parsing it, reject timestamps older than 300 seconds, and ignore repeated event `id`s.

Register an endpoint with `npx @openfiliate/cli@latest webhooks create --url <your endpoint>` (or `POST https://affiliates.yourdomain.com/v1/webhooks`), keep the signing secret in your server's environment, then send a signed test event with `npx @openfiliate/cli@latest webhooks trigger` (or `POST https://affiliates.yourdomain.com/v1/webhooks/:id/test`). The delivery log is at `GET https://affiliates.yourdomain.com/v1/webhooks/deliveries`.
