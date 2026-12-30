---
title: "Self-Hosted Architecture"
edition: "open-source-self-hosted"
category: "Open-Source & Architecture"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/architecture"
markdown_url: "https://docs.openfiliate.com/oss/architecture.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Self-Hosted Architecture

> **What this covers:** how the monorepo is split into packages, why money goes through a Durable Object, and what belongs in the open-source code versus a hosted edition.

## Packages

The repository is a pnpm TypeScript monorepo. Pure money and attribution logic never depends on HTTP or database bindings.

| Package | Responsibility |
| --- | --- |
| `@openfiliate/core` (`packages/core`) | Pure domain logic, no I/O: integer money math with half-even rounding and FX rates in integer micros, attribution rules, fraud scoring, AES-256-GCM / HMAC helpers, SSRF guard, 10-locale i18n, OpenAPI 3.1 spec and the docs catalogs. |
| `@openfiliate/db` (`packages/db`) | D1 schema (`applyDataPlaneSchema`, idempotent), numbered SQL migrations and row types. |
| `@openfiliate/durable-objects` (`packages/durable-objects`) | `ProgramLedgerDO` (serialized double-entry ledger with an outbox to D1), `CouponCoordinatorDO` (atomic redemption limits) and `LiveStreamDO` (live activity feed). |
| `@openfiliate/integrations` (`packages/integrations`) | Webhook signature verifiers and normalizers for Stripe, Shopify, Apple App Store (signed JWS), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy, WooCommerce and Chargebee, plus payout provider clients. |
| `@openfiliate/auth` (`packages/auth`) | Sessions (Better Auth, PBKDF2-SHA256 password hashing), scoped API keys (`of_pk_` / `of_sk_`) and six workspace roles: `owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`. |
| `@openfiliate/api-engine` (`packages/api-engine`) | Hono HTTP routes, the payout executor for your own provider keys (`executeMerchantByokBatch`) and the Streamable HTTP MCP server (`/v1/mcp`, 28 tools). |
| `@openfiliate/ui`, `@openfiliate/web-app` | React 19 + TanStack Router: merchant console (`/app`), partner portal (`/portal`) and docs (`/docs`). |
| `apps/self-host` | The single-tenant Cloudflare Worker. Binds D1, R2, KV, a Queue, Workers AI, 3 Durable Objects and 4 Workflows. |
| `sdks/*`, `cli/*` | Client SDKs, the tracking script, the `openfiliate` developer CLI and the `create-openfiliate` bootstrap CLI. |

## What is open source and what is hosted-only

The open-source packages contain everything one deployment needs to run an affiliate program end to end: attribution, commissions, the ledger, fraud rules, payouts with your own provider keys, the partner portal, webhooks, the MCP server and the console.

Hosting-specific concerns are reached only through the ports in `packages/core/src/ports.ts` (tenant resolution, domain provisioning, email delivery, telemetry, payout dispatch and similar). A hosted edition supplies its own adapters. The open-source code never contains hosted-only configuration such as another deployment's trusted origins, cell routing, plan entitlements, internal service-to-service signing, abuse-prevention thresholds or an OAuth authorization server.

When you add a feature, put deployment-agnostic logic in these packages and anything tied to a particular hosting setup behind a port. Work the platform does on its own (maturation sweeps, provider webhooks) uses `systemTenantContext(orgId, envMode)` rather than an invented tenant.

## Why money goes through a Durable Object

Affiliate systems on a shared SQL database often race: two requests read the same balance (`SELECT SUM(...)`) and both pay out.

Here every financial change for a program goes through one `ProgramLedgerDO` instance keyed by program ID. A Durable Object is single-threaded, so inside its embedded SQLite storage the ledger can enforce, atomically:

- every posting balances (`SUM(debits) === SUM(credits)`);
- a payout never takes more than the available balance. A refund after the hold can make `payable` negative; later earnings pay it back.

Each posting also writes an outbox record that is copied idempotently to D1 (`DB`), where reports across partners run as ordinary SQL.

## Request flow

1. A click, promo code or sale reaches the Worker (tracking script, SDK, or a provider webhook at `/v1/ingest/<provider>/<token>`).
2. Webhooks are verified on the raw body, then normalized into one event type (`NormalizedBillingEvent`).
3. Attribution picks the partner; commission is calculated in integer minor units.
4. The ledger Durable Object posts the commission as `pending`.
5. The hourly job and Workflows move matured commissions to `payable`, run payouts and deliver outbound webhooks.

## Next

- [Deploy to Cloudflare](./04-cloudflare-deploy.md)
- [Ledger, payouts and tax](./07-ledger-byok-payouts.md)
