# Billing & Auth Provider Attribution Payload Reference

Connect each provider under Console → **Integrations**. The console shows that connector's webhook URL,
`https://app.openfiliate.com/v1/ingest/<provider>/<token>` (self-hosted: your instance origin). Paste it into the
provider's webhook settings; the token identifies the connector, so never share it.

| Provider | `<provider>` | Checkout / session field for the click id | Signature OpenFiliate verifies |
| --- | --- | --- | --- |
| **Stripe** | `stripe` | `metadata.of_click_id` + `metadata.of_coupon_code` (Payment Links / pricing tables: the tracking script sets `client_reference_id`) | `Stripe-Signature` (`whsec_...`) |
| **Shopify** | `shopify` | Automatic via the Web Pixel / cart attribute `of_click_id` | `X-Shopify-Hmac-Sha256` (base64 HMAC) |
| **WooCommerce** | `woocommerce` | Automatic from the landing URL (`?of_cid=` / `?via=`) or order meta `of_click_id` | `X-WC-Webhook-Signature` |
| **Paddle Billing** | `paddle` | `customData: { of_click_id, of_coupon_code }` | `Paddle-Signature` (`ts=...;h1=...`) |
| **Lemon Squeezy** | `lemonsqueezy` | `checkout[custom][of_click_id]` / `checkout[custom][of_coupon_code]` | `X-Signature` (HMAC-SHA256 hex) |
| **Polar** | `polar` | `metadata: { of_click_id, of_coupon_code }` | Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`) |
| **Any other provider (custom connector)** | `custom` | Your own normalized event with `clickId` / `couponCode` | Standard Webhooks HMAC with the connector secret |
| **Provider with its own webhook format** | — (`/v1/ingest/source/<token>`) | `metadata.of_click_id` | The provider's own signature (preset), see `any-provider.md` |
| **Clerk / Auth0** | — (console connector) | Clerk `unsafeMetadata.of_cid`, Auth0 user metadata `of_cid` | Registered for you on connect |

Read the click id in the browser with `window.OpenFiliate.getClickId()` and the promo code with
`window.OpenFiliate.getPromoCode()`. Docs: `https://docs.openfiliate.com/<provider>.md`.
