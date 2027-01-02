---
title: "Environment Variables and Production Security"
edition: "open-source-self-hosted"
category: "Deployment & Hardening"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/env-security"
markdown_url: "https://docs.openfiliate.com/oss/env-security.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Environment Variables and Production Security

> **What you'll do:** set the secrets and variables your instance reads, then go through the checklist before inviting partners.
> **You need:** a deployed instance ([Deploy to Cloudflare](./04-cloudflare-deploy.md)).

> **Never deploy with a placeholder `SIGNING_SECRET`.** It signs sessions and client conversion tokens, and (unless you set `DATA_ENCRYPTION_KEY`) the key for stored secrets is derived from it. Off `localhost`, the Worker refuses a secret that is missing, shorter than 16 characters, or a known development value.

## Where to put secrets

- **`cf` CLI:** list them in a git-ignored `apps/self-host/.env.production` and deploy with `--secrets-file .env.production`.
- **Wrangler:** `npx wrangler secret put <NAME>`.
- Never put secrets in `cloudflare.config.ts` or in `vars` in `wrangler.jsonc`.

## Variables

These come from `SelfHostEnv` in `apps/self-host/src/index.ts`.

| Name | Kind | Required? | What it does |
| --- | --- | --- | --- |
| `SIGNING_SECRET` | Secret | Required | Signs sessions and tokens. Use 32+ random bytes, e.g. `of_sec_$(openssl rand -hex 32)`. |
| `DATA_ENCRYPTION_KEY` | Secret | Recommended | 32+ random bytes, base64 (`openssl rand -base64 32`). Encrypts stored secrets (payout keys, webhook secrets, tax IDs, partner payout details) with a separate key per workspace. If unset, a key is derived from `SIGNING_SECRET` and a warning is logged. Keep a copy: data encrypted with it cannot be read without it. |
| `DATA_ENCRYPTION_KEY_PREVIOUS` | Secret | While rotating | To rotate, move the old key here and set a new `DATA_ENCRYPTION_KEY`. The hourly job re-encrypts stored values; then remove this one. |
| `SETUP_TOKEN` | Secret | Optional | Token needed to create the first `owner` on a public hostname. If unset it is derived from `SIGNING_SECRET` (see the [quickstart](./01-quickstart.md#4-create-the-first-owner)). No effect once an owner exists. |
| `OF_PUBLIC_ORIGIN` | Text | Strongly recommended | Your public address with no path, e.g. `https://partners.example.com`. Without it, partners' getting-started emails are not sent and reminder emails have no buttons. With `cf`, set it in your shell when you run `cf deploy`. |
| `BRAND_NAME` | Text | Optional | Default workspace and portal name. Both deploy configs set `"OpenFiliate Self-Hosted"`. |
| `RESEND_API_KEY` | Secret | Optional | Key for Resend (or a Resend-compatible HTTP API) to send partner emails. |
| `EMAIL_FROM` | Text | Required with `RESEND_API_KEY` | A sender on a domain you verified with your email provider, e.g. `Acme Partners <partners@example.com>`. |
| `EMAIL_API_BASE` | Text | Optional | Resend-compatible endpoint. Defaults to `https://api.resend.com`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Secret | Optional | Google OAuth client for "Sign in with Google" in the console and partner portal. Both are needed. |
| `STRIPE_PLATFORM_KEY` | Secret | Optional | A Stripe key for the whole instance, used for Stripe payouts when a program hasn't saved its own key. |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | Secret | Optional | DataForSEO credentials for the brand-bidding monitor. |
| `DATAFORSEO_LOCATION_CODE` | Text | Optional | Country of the brand-bidding searches (default `2840`, United States). |
| `SERPAPI_API_KEY` | Secret | Optional | SerpAPI key for the brand-bidding monitor when DataForSEO isn't set. |
| `OF_AI_SCREENING_MODEL` | Text | Optional | Workers AI model for the application fit check. |
| `OF_CSP_CONNECT_SRC` | Text | Optional | Extra `https://` / `wss://` origins the console may connect to (space or comma separated). |
| `OF_HSTS_PRELOAD` | Text | Optional | `1` or `true` adds `preload` to `Strict-Transport-Security`. Off by default because preloading is hard to undo. |
| `STRIPE_API_BASE`, `WISE_API_BASE`, `PAYPAL_API_BASE` | Text | Testing only | Point payout calls at a local or sandbox mock server. |
| `OF_LOCAL_DEV` | Text | Never in production | Set to `1` only by `cf dev`. It lets the built-in development secret work; on a public deployment anyone who knows that value could forge sessions. |

## Production checklist

Check all of these before inviting partners:

1. **Strong signing secret.** `SIGNING_SECRET` has at least 256 bits of entropy (`of_sec_` + 64 hex characters) and a copy is in your team's password manager. Changing it later signs everyone out and, if `DATA_ENCRYPTION_KEY` is not set, makes stored provider keys unreadable until they are saved again.
2. **Separate encryption key.** `DATA_ENCRYPTION_KEY` is set and backed up.
3. **HTTPS only.** Serve the Worker over Cloudflare TLS so secure cookies and HSTS apply. Never set `OF_LOCAL_DEV`.
4. **Rate limits.** The Worker limits each network address by itself through the `RL_*` rate limit bindings in `cloudflare.config.ts`; keep them when you change that file, and keep the numbers equal to `SHARED_REQUEST_LIMITS` in `packages/core/src/request-limits.ts`. For stricter limits, add Cloudflare WAF rate-limiting rules on `/api/auth/*`, `/portal/api/auth/*` and `/v1/sdk/coupons/redeem` (for example 60 requests per minute per IP).
5. **Least-privilege API keys.** Give each `of_sk_live_...` key only the permissions it needs, for example `conversions:write` for a checkout backend, or `programs:read` + `conversions:read` for a reporting or MCP client. Don't use wildcard keys in application servers.
6. **Verified inbound webhooks.** Every billing connector has its provider's signing secret saved. For Google Play RTDN, set the secret to `oidc:<service-account-email>` so Pub/Sub's OIDC token is checked.
7. **Header stripping intact.** If you change `apps/self-host/src/index.ts`, keep the ingress filter that drops every `X-OpenFiliate-*` request header not on its allowlist. Internal headers such as `X-OpenFiliate-Restricted-Program` must never come from outside.

## Next

- [SDKs and webhooks](./06-webhooks-sdks.md)
- [Backups and upgrades](./09-backups-upgrades.md)
- [SECURITY.md](../SECURITY.md) for reporting vulnerabilities and data retention.
