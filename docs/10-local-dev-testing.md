---
title: "Local Development, 500-Lifecycle Ledger Fuzzing & Custom Connectors"
edition: "open-source-self-hosted"
category: "Development, Security & Migration"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/local-dev-testing"
markdown_url: "https://docs.openfiliate.com/oss/local-dev-testing.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Local Development, 500-Lifecycle Ledger Fuzzing & Custom Connectors

> Run the full OpenFiliate monorepo offline with Node.js SQLite & Vitest, write custom billing webhook parsers, and customize OKLCH themes and 10-language dictionaries.

## Running the Monorepo & Property-Based Ledger Fuzz Tests

OpenFiliate's test suite runs in under 2 seconds with zero external network dependencies using Node's native `node:sqlite` (`DatabaseSync(":memory:")`) to emulate D1 alongside real `ProgramLedgerDO` and `CouponCoordinatorDO` execution:

### Workspace Commands (`dev.sh`)

```bash
# Typecheck all 13 workspace packages (core, db, DOs, auth, integrations, api-engine, ui, web-app, SDKs)
pnpm typecheck

# Run full E2E + 500-lifecycle double-entry ledger fuzzing suite
pnpm test

# Start local Vite + Cloudflare Workers self-host runtime
pnpm dev:self-host
```

## Adding Custom Billing Parsers & Localization Overrides

Because `@openfiliate/integrations` normalizes every payment processor into a single discriminated union (`NormalizedBillingEvent`: `payment_succeeded` | `refund_or_dispute` | `ignored`), adding an internal billing system takes ~30 lines of pure TypeScript without touching ledger or commission math. For UI localization, upload custom per-locale JSON overrides in Console -> Program Settings -> Localization (`i18n_overrides_json`) without rebuilding the frontend.
