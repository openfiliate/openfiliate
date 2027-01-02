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

> **Every SDK can be installed from its registry:** `@openfiliate/sdk-web`, `@openfiliate/sdk-server` and `@openfiliate/sdk-mobile` (npm), `openfiliate` (PyPI, RubyGems and crates.io), `openfiliate/openfiliate-php` (Packagist), `OpenFiliate.Sdk` (NuGet), `com.openfiliate:openfiliate-java` and `com.openfiliate:sdk-android` (Maven Central), `github.com/openfiliate/openfiliate-go` (Go), `github.com/openfiliate/openfiliate-swift` (Swift) and `openfiliate_flutter` (pub.dev). Without an SDK, use the script tag served by your instance (first example) and call your instance's REST API directly. Request bodies are the same as on OpenFiliate Cloud.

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
same-day unique visitors and fraud checks is dropped 90 days after the click. When a visitor clicks a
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
- Erasing a customer (`DELETE /v1/customers/{id}/gdpr-erase`) removes their milestones, their saved path and the click
  record on their sales, and strips landing pages, campaign tags, country and device from their clicks; the clicks
  stay as counts in partner reports.
- Erasing one click (`POST` or `DELETE /v1/clicks/{id}/gdpr-erase` with a secret key, for a visitor who never became a
  customer) does the same for that click and for every copy of its details on sales, customers and fraud flags. It is
  safe to repeat, and limited to the key's program and mode.

### Traffic channels, funnel and tracking health

Each click gets a traffic channel from its UTM tags and referrer, following Google Analytics 4's default channel
group order: paid search, paid social, paid video, paid shopping, display, other paid, then search, social, video,
shopping, AI assistants (ChatGPT, Perplexity, Gemini, Claude…), email, SMS, websites (referral) and no referrer
(direct). The rules live in `packages/core/src/channels.ts`; each click stores the rules version, and older clicks are
reclassified by the hourly job.

- **Reports → Funnel** (`GET /v1/analytics/funnel`): partner clicks, sign-ups credited to partners and first sales in
  the period, with the median and slowest-10% time between steps, broken down by partner, channel, country or device.
  Rates on fewer than 30 visitors or 5 conversions show the counts instead (hover for the 95% range).
- **Reports → Tracking health** (`GET /v1/analytics/tracking-health`): whether clicks are arriving, sign-ups are
  identified, sign-ups carry a click, how many clicks come without a referrer or as bots, how sales were credited and
  which milestones arrive.
- **Reports → Conversion paths** also compares attribution rules (first touch, last touch, equal split, 40/20/40)
  per partner. It is a what-if: commissions always follow the program's rule.
- MCP: `get_program_metrics` returns the funnel (`funnelBy`) and, with `includeTrackingHealth`, the checks.

### What is kept, and for how long

| Data | Kept |
| --- | --- |
| Network-address hash on a click (same-day unique visitors, fraud checks) | 90 days after the click |
| Clicks nobody bought through | 13 months by default; per program 3–25 months (`clickRetentionMonths` on `PUT /v1/programs/{id}/guardrails`, or Customers → Privacy & data), never before the attribution window plus 30 days |
| Clicks behind a sale | until 540 days (the longest card-dispute window) after the customer's last sale or refund |
| The sale's record of its click (time, partner, link, landing page, campaign, country, device; no network hash) | with the sale |
| Each customer's path to their first sale, journey events | until the customer is erased |
| Daily click counts per partner, link click totals | kept (counts only) |

Deleted clicks are counted on their link first, so link totals never change. The rules are in
`runDataRetentionSweep` / `pruneOldClicks` (`packages/api-engine/src/service.ts`).

**Consent (EU, EEA, UK, Switzerland):** France's CNIL (FAQ question 13, April 2026) and the EDPB (Guidelines 2/2023)
treat affiliate tracking, including tracking links, as needing the visitor's prior consent. New programs use the
consent policy `auto`: visitors from those countries (or an unknown country) get nothing stored in the browser until
consent, and a visit through a short link (`/r/<slug>`) is only counted, without anything about the visitor, until the
script reports it after a yes. A visit through a site link (`?via=`) is reported when the script loads. To send nothing
before a yes, turn on "Site links only" (`siteLinksOnly`: no short links for the program, `/r/` answers 404) and load the
script after the yes. Give consent from your banner with
`of("consent", "granted")`, or load the script with `data-consent="gcm"` (Google Consent Mode) or `"tcf"`. Programs
created earlier keep `site` (the script tag decides) until switched (Customers → Privacy & data, or
`consentPolicy` on `PUT /v1/programs/{id}/guardrails`); Reports → Tracking health warns when EU/UK clicks are stored
without consent. See [sdks/README.md](../sdks/README.md#tracking-script-privacy-options). You remain responsible for
your consent banner and privacy notice; this is not legal advice.

## SDKs

**Which pieces for which setup:** the [Recipes](https://docs.openfiliate.com/recipes) guide (also at `/docs/recipes`
on your instance) combines the browser side (script tag, web or mobile SDK) and the server side (REST or a server SDK)
for hosted checkouts, SaaS sign-ups, your own billing, single-page apps and Next.js, several domains, Safari,
promo codes without links, mobile apps, server-only and B2B sales, EU consent, journeys and webhooks, with code you can
copy. Point every example at your instance's address instead of `app.openfiliate.com`.

Sales and clicks your server sends never take the server's own country: a sale has the country of `countryCode`, else of
its click, and a click the one of `visitorCountry`. Commission rules for countries go by it.

The server SDK's `withTrackingCookie` middleware takes `visitorCountry` (read from Cloudflare's `request.cf` on
Workers) and `consentGiven`: for programs that ask EU and UK visitors first, it sets no cookie for those visitors until
they accept, nor while `of_c=1` (added by partner links for those visitors) is in the address. With the middleware in place, load the script with `data-param="none"` so the visit isn't recorded twice.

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
