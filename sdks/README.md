# OpenFiliate SDKs

Official client, mobile and server SDKs (13 packages) plus the browser tracking script, for recording referral clicks, promo-code redemptions and sales from your own code. They work with OpenFiliate Cloud and with self-hosted instances: set the base URL or endpoint to your instance ([docs/06-webhooks-sdks.md](../docs/06-webhooks-sdks.md)).

> **Every SDK can be installed from its own registry.** The table below has the package names. How releases work: [RELEASING.md](RELEASING.md).

**License:** everything in this directory, every SDK and the tracking script, is under the [MIT License](./LICENSE). Each package directory includes a copy of it and declares MIT in its manifest where the registry has a license field. The server code outside `sdks/` is under the Elastic License 2.0 ([../LICENSE](../LICENSE)).

| Directory | Package / Coordinate | Target Stack | Key Capabilities |
| --- | --- | --- | --- |
| `tracking-script` | `of.js` (`< 4 KB` Brotli) | Any Browser / Storefront | First-party click & `?promo=` capture, co-branded banners, Stripe/Paddle/Polar/Shopify auto-decoration. |
| `sdk-web` | `@openfiliate/sdk-web` | React, Next.js, Vue, Svelte | Typed SPA attribution, GDPR opt-in consent mode, signup customer identification. |
| `sdk-server` | `@openfiliate/sdk-server` | Node.js, Cloudflare Workers, Bun, Deno | Safari ITP `HttpOnly` `withTrackingCookie` middleware, idempotent conversions, HMAC webhook verification. |
| `sdk-mobile` | `@openfiliate/sdk-mobile` | React Native & Expo | Post-ATT promo-code redemption + RevenueCat / Superwall bridge. |
| `sdk-python` | `openfiliate` (PyPI) | Python 3.9+ (FastAPI, Django, Flask) | Zero-dep thread-safe client, `read_attribution_cookies`, constant-time dual-secret `verify_and_parse_webhook`. |
| `sdk-go` | `github.com/openfiliate/openfiliate-go` | Go 1.21+ (`net/http`, Gin, Chi) | Context-aware client, `ReadAttributionCookies`, `hmac.Equal` webhook verification. |
| `sdk-php` | `openfiliate/openfiliate-php` | PHP 8.1+ (Laravel, Symfony, WooCommerce) | FPM/Swoole-safe client, `hash_equals` raw-body webhook verifier, `Idempotency-Key` support. |
| `sdk-ruby` | `openfiliate` (RubyGems) | Ruby 3.0+ (Rails, Sinatra, Sidekiq) | Puma-safe instance client, `fixed_length_secure_compare` webhook verifier, cookie helper. |
| `sdk-java` | `com.openfiliate:openfiliate-java` | Java 17+ (Spring Boot, Quarkus) | `java.net.http.HttpClient` transport + `MessageDigest.isEqual` HMAC-SHA256 verifier. |
| `sdk-dotnet` | `OpenFiliate.Sdk` (NuGet) | .NET 8+ / C# (ASP.NET Core) | Async `HttpClient` + `CryptographicOperations.FixedTimeEquals` span-based HMAC verifier. |
| `sdk-rust` | `openfiliate` (Cargo) | Rust 2021 (Axum, Actix, Tokio) | Async `reqwest` + `rustls` client & constant-time `hmac` + `sha2` webhook verifier. |
| `sdk-swift` | `OpenFiliateKit` (SwiftPM) | iOS 15+ / macOS 13+ (StoreKit 2) | Swift concurrency `actor` client + deterministic StoreKit 2 `appAccountToken` UUIDv5 derivation. |
| `sdk-kotlin` | `com.openfiliate:sdk-android` | Android / Kotlin (Play Billing) | Coroutines client + Google Play `obfuscatedExternalAccountId` SHA-256 derivation. |
| `sdk-flutter` | `openfiliate_flutter` (pub.dev) | Flutter / Dart 3+ (iOS, Android, Web) | Cross-platform creator promo-code redemption & offering unlock client. |

## Which SDK for which setup

The hosted [Recipes](https://docs.openfiliate.com/recipes) guide shows which browser and server pieces to combine for
each kind of setup (hosted checkout, SaaS sign-up, your own billing, Next.js, several domains, Safari, promo codes,
mobile, B2B, EU consent, journeys, webhooks), leading with the script tag and plain REST calls.

## Tracking script privacy options

`of.js` stores the referral click in a first-party cookie. Two script-tag attributes control when it may do so:

| Attribute | Effect |
| --- | --- |
| `data-consent="opt-in"` | Nothing is stored until your consent banner calls `of("consent", "granted")`. The click is kept in memory until then. |
| `data-consent="gcm"` | Waits for Google Consent Mode (`ad_storage`, else `analytics_storage`, granted in the `dataLayer`); "denied" clears the stored ids. The script doesn't know which region a default is for: one region denied by default counts as denied for everyone until an `update`. |
| `data-consent="tcf"` | Waits for IAB TCF purpose 1 consent (`__tcfapi`). |
| `data-gpc="respect"` | If the visitor's browser sends a [Global Privacy Control](https://globalprivacycontrol.org/) signal, behave as `opt-in` for that visitor. |

**EU, EEA, UK and Switzerland, by default.** Data protection authorities there (for example France's CNIL, FAQ
question 13, April 2026, and the EDPB's Guidelines 2/2023, which cover tracking links used for affiliate
marketing) treat affiliate tracking as needing the visitor's prior consent. Programs created from December 2026
have the consent policy `auto`: for visitors whose country (from the network edge) is in the EEA, the UK or
Switzerland, or unknown, the server tells the script (`of_c=1` on short-link redirects, `consentRequired` on
recorded clicks) and the script stores nothing until consent is given as above. A visit through a short link is only
counted until then, with nothing about the visitor; the script reports it after the yes. A visit through a site link
(`?via=`) is reported when the script loads, and its click id stays in memory on that page. Promo codes follow the same
rule. To send nothing before a yes, turn on "Site links only" (`siteLinksOnly`, same place) and load the script after the
yes. Older programs keep `site` (the script tag decides) until you switch them in
Console → Customers → Privacy & data or with `PUT /v1/programs/{id}/guardrails { "consentPolicy": "auto" }`;
Reports → Tracking health warns when EU/UK traffic is stored without consent. You remain responsible for your
consent banner and privacy notice; this is not legal advice.

```html
<script src="https://t.openfiliate.com/of.js" data-key="of_pk_live_..." data-consent="opt-in" data-gpc="respect" defer></script>
```

**`of_c=1` in the address** means "ask this visitor first". Short links add it for the visitors above, with `via` and
`of_l` (the link's id) instead of a click id (`of_cid`): no click exists yet. The script, `sdk-web` and `sdk-server`'s `withTrackingCookie` store nothing while it is there, until the
visitor agrees (`of("consent", "granted")`, `setConsent(true)`, `consentGiven: true`). Keep it if your site or CDN removes
unknown parameters, and add it to links you build yourself with `of_cid`: a click id alone doesn't say where the visitor
is, so it is stored. The other server SDKs read the cookies and never set any.

**A page that belongs to a partner:** `data-partner="their-handle"` on the script tag credits visitors of that page to
the partner, like a `?via=` link, when no other partner brought them before.

## Keys: publishable in browsers and apps, secret on servers

`sdk-web`, `sdk-mobile` (and its native iOS/Android code), `sdk-swift`, `sdk-kotlin` and `sdk-flutter` only accept a publishable key (`of_pk_...`). Given a secret key (`of_sk_...`) or OAuth token (`of_oat_...`) they throw. The API also refuses a secret key on `/v1/sdk/*` when the request comes from a browser (`400 secret_key_in_browser`); server-to-server calls are unaffected.

## Webhooks: verify the raw body

Every `verifyAndParse` / `verify_webhook_signature` helper needs the request body exactly as received, not JSON you parsed and re-serialized (that changes spacing and key order, so the signature no longer matches). For example `await request.text()` in Workers / Next.js / Hono, or `express.raw({ type: "application/json" })` in Express.

## Changelog

### Unreleased

- **API: a server's country is never taken for the buyer's.** A sale sent with a secret key takes its country from
  `countryCode`, else from the click it is credited to, else it has none. A click or promo code sent with a secret key
  takes it from `visitorCountry`. Before, the country of the server that called the API was used when nothing was sent. If
  your commission rules depend on the country, send `countryCode` with your sales.
- `sdk-server`: `withTrackingCookie` sets no cookie while `of_c=1` is in the address, or when the answer for a promo code
  asks for consent, unless `consentGiven` is set. It sends the visitor's browser (`userAgent`) with clicks, so their device
  shows in reports.
- `sdk-web`: clicks and promo codes of visitors who must be asked first are kept in memory until `setConsent(true)`, and
  then stored for the program's window. `setConsent(false)` removes the stored ids.
- **A short link opened by a visitor who must be asked first records nothing about them.** The link's count goes up by
  one; the script, `sdk-web` and `withTrackingCookie` report the click after a yes (`consent: true` on
  `POST /v1/sdk/clicks`). Before a yes `trackClick` in `sdk-web` and `sdk-mobile` can answer `clickId: null`.
- The script treats promo codes like clicks before consent, and removes stored ids when the page starts with consent
  denied.

### First registry release

- `sdk-server` has no dependencies any more, and needs Node.js 20 or later.
- `sdk-web/react` and `sdk-web/next` are marked `"use client"`, so `<OpenFiliateAnalytics>` works in a Next.js root layout. Without it, it ran only on the server and recorded nothing.
- `sdk-mobile` no longer needs `crypto.subtle`, which React Native doesn't have. Deriving the Google Play account id from an email address failed there.
- `sdk-java` and `sdk-kotlin` build with Gradle.

### Patch release (web/mobile/server 1.0.1; Python, Ruby, Go, Rust, .NET, Java, Flutter 1.1.1; create-openfiliate 1.0.1)

- Browser and app SDKs refuse secret keys (see above).
- `identitySignature` (HMAC-SHA256 of the customer id with the program's identify secret, made on your server) can be passed to coupon redeem and identify in `sdk-mobile`, `sdk-swift`, `sdk-kotlin`, `sdk-flutter`, the native iOS/Android code, and `sdk-web`'s `validateCoupon(code, customerId, { redeem, identitySignature })`.
- Server SDKs raise a typed API error (`OpenFiliateApiError` in TypeScript/Python/PHP/Java/.NET, `OpenFiliate::ApiError` in Ruby, `*APIError` in Go, `ApiError` via `try_record_conversion` in Rust) carrying `status`, `code`, the API message, `request_id` and `doc_url`. The error message text is unchanged.
- Refunds (Python, Ruby, Go, PHP, `sdk-server`) require a `reason` of 3–500 characters and refuse before sending a request without one. Pass your provider's refund id (`external_refund_id` / `externalRefundId`) and it is sent as the `Idempotency-Key`, so a retried partial refund is applied once.
- `sdk-server`: 10 s default request timeout (`timeoutMs`); `withTrackingCookie` no longer forwards a client-supplied `X-Forwarded-For`. Pass `clientIp` (your framework's trusted-proxy IP), otherwise only Cloudflare's `CF-Connecting-IP` is used, and only when running on Cloudflare (`request.cf` present). `workflows.triggerPayout` is Cloud-only, accepts `{ idempotencyKey }`, and no longer silently retries `payout-export` on a 404 (that ignored `dryRun`); self-hosted instances use `workflows.triggerPayoutExport`.
- Python: `base_url` must be `https://` (plain `http://` only for localhost), and redirects are never followed (they would re-send the secret key).
- Rust: `verify_webhook_signature` returns false for an empty secret or header; requests time out after 10 s (`OpenFiliateClient::with_timeout` to change it).
- .NET: a caller-supplied `HttpClient`'s default headers are no longer modified; the key is set on each request.
- Swift / Flutter: 10 s default request timeout (`timeout:` parameter).
- `create-openfiliate`: `.dev.vars` and export files are set to `0600` even when overwritten; prefer `OPENFILIATE_TOKEN` / `OPENFILIATE_CLOUD_TOKEN` over `--token`.
