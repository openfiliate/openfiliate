---
title: "Self-Hosted Architecture: Workers, D1, SQLite Durable Objects & Workflows"
edition: "open-source-self-hosted"
category: "Open-Source & Architecture"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/architecture"
markdown_url: "https://docs.openfiliate.com/oss/architecture.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Self-Hosted Architecture: Workers, D1, SQLite Durable Objects & Workflows

> How OpenFiliate eliminates race conditions and container sprawl using Cloudflare Workers, D1 relational storage, single-threaded SQLite Durable Objects, and durable Workflows.

## Clean Hexagonal Package Layering (`openfiliate/`)

The `openfiliate` repository is structured as a strict dependency-inverted TypeScript monorepo so pure financial and attribution math never depends on HTTP or database globals:

| Workspace Package | Responsibility |
| --- | --- |
| `@openfiliate/core` | Zero-IO domain kernel: Banker's rounding, FX micros, 10-rule attribution matrix, fraud heuristics, OKLCH contrast tokens, AES-256-GCM / HMAC crypto, 10-locale i18n, and OpenAPI 3.1. |
| `@openfiliate/db` | Idempotent D1 SQLite schema migrations (`applyDataPlaneSchema`) and typed row models. |
| `@openfiliate/durable-objects` | `ProgramLedgerDO` (serialized double-entry ledger + transactional outbox), `CouponCoordinatorDO` (atomic `max_redemptions` gate), and `LiveStreamDO` (WebSocket real-time events). |
| `@openfiliate/integrations` | Cryptographic webhook verifiers and normalizers for Stripe, Shopify, Apple V2 JWS (`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy, and WooCommerce. |
| `@openfiliate/auth` | PBKDF2-SHA256 / Better Auth session management, scoped `of_pk_` / `of_sk_` API keys, and 6-role workspace RBAC (`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`). |
| `@openfiliate/api-engine` | Hono HTTP router, BYOK payout batch executor (`executeMerchantByokBatch`), and 19-tool Streamable HTTP Remote MCP v2.2 server (`/v1/mcp`). |
| `@openfiliate/ui` & `@openfiliate/web-app` | Shared React 19 + TanStack Router Merchant Console (`/app`), Partner Portal (`/portal`), and Docs Hub (`/docs`) + SSR fallbacks. |
| `apps/self-host` | Single-tenant Cloudflare Worker entrypoint binding D1, R2, KV, Queues, 3 Durable Objects, and 4 Cloudflare Workflows. |

## What Is Open Source and What Is Hosted-Only

The open-source packages contain everything a single deployment needs to run an affiliate program end to end: attribution, commissions, the double-entry ledger, fraud rules, payouts with your own provider keys, the partner portal, webhooks, the MCP server and the console.

Hosting-specific concerns are reached only through the ports in `packages/core/src/ports.ts` (tenant resolution, domains, email, telemetry, payout execution, fraud evaluation, plan quotas). A hosted edition supplies its own adapters for them; the open-source code never contains hosted-only configuration such as trusted origins of another deployment, cell routing, plan entitlements, internal service-to-service signing, abuse-prevention thresholds, or an OAuth authorization server. When you add a feature, put deployment-agnostic logic in these packages and anything tied to a particular hosting setup behind a port.

Work the platform does on its own (maturation sweeps, provider webhooks) uses `systemTenantContext(orgId, envMode)` rather than an invented tenant.

## Why SQLite Durable Objects Guarantee Zero Negative-Balance Races

Traditional self-hosted affiliate apps running on Postgres/MySQL suffer from classic `SELECT SUM(...) -> INSERT payout` race conditions when concurrent webhooks, refunds, and withdrawal requests collide.

In OpenFiliate, every financial mutation for a program routes through a single-threaded **`ProgramLedgerDO`** instance keyed by `programId`. Inside the Durable Object's embedded SQLite storage, OpenFiliate enforces `SUM(debits) === SUM(credits)` and non-negative sub-ledger floor guards (`pending`, `payable`, `locked`) atomically, writing an outbox record that flushes idempotently to D1 (`DB`) for fast multi-partner SQL reporting.
