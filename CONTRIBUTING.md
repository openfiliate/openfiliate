# Contributing to OpenFiliate (`CONTRIBUTING.md`)

Thank you for contributing to the OpenFiliate open-core repository! This guide covers local workspace setup, architectural boundaries, non-negotiable financial/security invariants, and pull request verification.

## 1. Local Prerequisites & Setup

- **Node.js**: `>= 22.18` (uses native `node:sqlite` in isolated tests — zero external database containers needed)
- **Package Manager**: `pnpm >= 10`

```bash
git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
cp .dev.vars.example .dev.vars
pnpm typecheck
pnpm test
```

To run the local self-hosted Cloudflare Worker + React 19 Console/Portal/Docs UI:

```bash
pnpm dev:self-host
```

## 2. Monorepo Package Boundaries

- `packages/core`: Zero-IO pure TypeScript domain logic (money math, attribution priority matrix, fraud scoring, OKLCH contrast, crypto/SSRF helpers, 10-locale i18n, OpenAPI 3.1, and docs catalogs). **Never import Cloudflare runtime or database bindings here.**
- `packages/db`: Idempotent D1 SQLite schema (`applyDataPlaneSchema`) and row types.
- `packages/durable-objects`: Single-threaded SQLite Durable Objects (`ProgramLedgerDO`, `CouponCoordinatorDO`, `LiveStreamDO`).
- `packages/integrations`: Inbound webhook signature verifiers and event normalizers (`NormalizedBillingEvent`).
- `packages/auth`: Sessions, scoped API keys (`of_pk_` / `of_sk_`), and 5-role RBAC.
- `packages/api-engine`: Hono HTTP routes, BYOK payout executor, and Remote MCP v2.2 server (`/v1/mcp`).
- `packages/ui` & `packages/web-app`: Shared React 19 + TanStack Router UI components and SPA pages.
- `apps/self-host`: Single-tenant Cloudflare Worker + Workflows entrypoint.
- `sdks/*`: 14 MIT-licensed official client/server/mobile SDKs (TypeScript, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, Flutter).

## 3. Non-Negotiable Financial & Security Invariants

Every pull request must preserve:
1. **Integer Minor Currency Units**: Never use floating-point numbers for money; use `roundHalfToEven` (Banker's rounding) and integer `fxRateMicros`.
2. **Double-Entry Ledger Balance**: Every `ProgramLedgerDO` posting must satisfy `SUM(debits) === SUM(credits)` and preserve non-negative `pending`, `payable`, and `locked` sub-ledgers.
3. **Raw-Byte Constant-Time Webhook Verification**: Verify HMAC/RSA/ECDSA signatures over exact `request.arrayBuffer()` bytes using constant-time comparison before JSON parsing.
4. **RFC 6890 SSRF Guard**: Validate all outbound webhook/callback URLs via `isSafePublicHttpUrl`.
5. **10-Locale Parity**: Keep translation keys synchronized across all 10 supported locales (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).

## 4. Pre-PR Verification Checklist

```bash
pnpm typecheck
pnpm test
python3 sdks/sdk-python/tests/test_sdk.py
ruby sdks/sdk-ruby/test/test_openfiliate.rb
```

## 5. License Note

Contributions to server packages are accepted under the repository's [Elastic License 2.0 (ELv2)](./LICENSE) terms, and contributions under `sdks/*` are licensed under MIT so downstream developers can freely embed the SDKs in any application.
