# OpenFiliate Official Multi-Language SDKs

OpenFiliate ships official, zero-bloat client, mobile, and server SDKs across **12 ecosystems** so every engineering stack can integrate referral links, linkless creator promo codes, and verified double-entry conversions in minutes.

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

## Tracking script privacy options

`of.js` stores the referral click in a first-party cookie. Two script-tag attributes control when it may do so:

| Attribute | Effect |
| --- | --- |
| `data-consent="opt-in"` | Nothing is stored until your consent banner calls `of("consent", "granted")`. The click is kept in memory until then. |
| `data-gpc="respect"` | If the visitor's browser sends a [Global Privacy Control](https://globalprivacycontrol.org/) signal, behave as `opt-in` for that visitor. |

```html
<script src="https://t.openfiliate.com/of.js" data-key="of_pk_live_..." data-consent="opt-in" data-gpc="respect" defer></script>
```

## Keys: publishable in browsers and apps, secret on servers

`sdk-web`, `sdk-mobile` (and its native iOS/Android code), `sdk-swift`, `sdk-kotlin` and `sdk-flutter` only accept a publishable key (`of_pk_...`). Given a secret key (`of_sk_...`) or OAuth token (`of_oat_...`) they throw. The API also refuses a secret key on `/v1/sdk/*` when the request comes from a browser (`400 secret_key_in_browser`); server-to-server calls are unaffected.

## Webhooks: verify the raw body

Every `verifyAndParse` / `verify_webhook_signature` helper needs the request body exactly as received, not JSON you parsed and re-serialized (that changes spacing and key order, so the signature no longer matches). For example `await request.text()` in Workers / Next.js / Hono, or `express.raw({ type: "application/json" })` in Express.

## Changelog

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
