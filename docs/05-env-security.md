---
title: "Environment Variables, Secrets & Day-1 Security Hardening"
edition: "open-source-self-hosted"
category: "Deployment & Hardening"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/env-security"
markdown_url: "https://docs.openfiliate.com/oss/env-security.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Environment Variables, Secrets & Day-1 Security Hardening

> Complete reference for SelfHostEnv variables and mandatory production security checks before exposing your self-hosted instance to public internet traffic.

> **SECURITY — Never Deploy with Placeholder SIGNING_SECRET:** SIGNING_SECRET signs merchant/partner JWTs, client conversion tokens, and derives AES-256-GCM keys for encrypted W-9/W-8BEN TINs and BYOK payout credentials. OpenFiliate's production runtime rejects weak or default placeholder secrets on public origins.

## Complete `SelfHostEnv` Secret & Variable Reference

Keep secrets out of config files: with `cf`, list them in a git-ignored `.env.production` and pass it with `cf deploy --secrets-file .env.production`; with Wrangler, use `wrangler secret put`. Never commit secrets into `cloudflare.config.ts` or `wrangler.jsonc` `vars`:

| Variable / Secret | Required? | Description |
| --- | --- | --- |
| `SIGNING_SECRET` | Required (Secret) | 32+ byte random secret (`openssl rand -hex 32`) used for HMAC session tokens and AES-256-GCM vault encryption. |
| `DATA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY_PREVIOUS` | Recommended (Secret) | 32+ random bytes, base64 (`openssl rand -base64 32`). Encrypts stored secrets (payout keys, webhook secrets, tax IDs, partner payout details) with a separate key per workspace, kept apart from `SIGNING_SECRET`. If unset, a key is derived from `SIGNING_SECRET` and a warning is logged. Keep a copy: values encrypted with it cannot be read without it. To rotate, move the old value to `DATA_ENCRYPTION_KEY_PREVIOUS` and set a new one; the hourly job re-encrypts stored values, then remove the old one. |
| `SETUP_TOKEN` | Optional (Secret) | One-time token required to create the first `owner` on a public hostname. If unset, the token is derived from `SIGNING_SECRET` (see the quickstart). Has no effect once an owner exists. |
| `OF_PUBLIC_ORIGIN` | Optional (Text) | Your public address, e.g. `https://partners.yourdomain.com`. Daily reminder emails (applications waiting, sales held for review) use it for their buttons. Set it in the environment when you run `cf deploy`. |
| `BRAND_NAME` | Optional (Text) | Default workspace & portal display title (defaults to `"OpenFiliate Self-Hosted"`). |
| `RESEND_API_KEY` | Optional (Secret) | Resend (or Resend-compatible HTTP API) bearer key for live partner approval, commission, and payout emails. |
| `EMAIL_FROM` | Optional (Text) | Verified sender address, e.g. `"Acme Partners <partners@yourdomain.com>"`. |
| `EMAIL_API_BASE` | Optional (Text) | Custom Resend-compatible endpoint (defaults to `https://api.resend.com`). |
| `STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE` | Optional (Text) | Override upstream payout API origins only when testing against local/sandbox mock servers. |

## Mandatory 6-Point Production Hardening Checklist

Verify all six controls before inviting external affiliates:

1. Rotate `SIGNING_SECRET` to at least 256 bits of cryptographic entropy (`of_sec_` + 64 hex chars) and keep an offline backup in your team password manager (rotating it later invalidates active sessions and requires re-saving encrypted BYOK keys).
2. Serve exclusively over HTTPS behind Cloudflare TLS 1.2+ so `Secure; HttpOnly; SameSite=Lax` session cookies and HSTS are enforced.
3. Enable Cloudflare WAF rate limiting on `/api/auth/*`, `/portal/api/auth/*`, and `/v1/sdk/coupons/redeem` (e.g. 60 requests/min per IP) to complement built-in application-level throttling.
4. Issue least-privilege `of_sk_live_...` API keys scoped to specific RBAC permissions (`conversions:write` for checkout backends; `programs:read` + `conversions:read` for read-only BI/MCP clients) — never use wildcard `*` keys in application servers.
5. Configure `oidc:<service-account-email>` on Google Play RTDN endpoints and verify `whsec_...` secrets on every Stripe, Shopify, Paddle, and Polar webhook route.
6. Keep `apps/self-host/src/index.ts` ingress header stripping intact — it strips untrusted `X-OpenFiliate-Edge-Verified` and `X-OpenFiliate-Restricted-Program` headers on external requests.
