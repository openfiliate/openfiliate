---
title: "Local Development and Testing"
edition: "open-source-self-hosted"
category: "Development, Security & Migration"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/local-dev-testing"
markdown_url: "https://docs.openfiliate.com/oss/local-dev-testing.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Local Development and Testing

> **What you'll do:** run the monorepo and its tests on your machine, add a billing provider, and change translations.
> **You need:** Node.js 22.18 or newer and pnpm (`corepack enable`). No database or network services: tests use Node's built-in `node:sqlite`.

## Commands

Run these from the repository root.

| Command | What it does |
| --- | --- |
| `pnpm install` | Install all workspace packages. |
| `pnpm dev:self-host` | Start the Worker locally with Vite and `cf dev` at <http://localhost:5173> (console at `/app`, portal at `/portal`). |
| `pnpm typecheck` | Type-check every workspace package (`pnpm -r typecheck`). |
| `pnpm test` | Run the whole Vitest suite once (`vitest run`). |
| `pnpm test:watch` | Vitest in watch mode. |
| `pnpm build` | Build every package, including the self-host Worker and its assets. |
| `npx vitest run tests/<file>.test.ts` | Run one test file. |

The suite emulates D1 with `DatabaseSync(":memory:")` and runs the real `ProgramLedgerDO` and `CouponCoordinatorDO` code. It takes about a minute on a laptop. It includes a property-based test (fast-check) that runs 500 random financial lifecycles and checks that debits always equal credits and that no balance goes negative.

Some SDKs have their own tests:

```bash
python3 sdks/sdk-python/tests/test_sdk.py
ruby sdks/sdk-ruby/test/test_openfiliate.rb
```

## Add a billing provider

`@openfiliate/integrations` turns every provider's webhook into one discriminated union, `NormalizedBillingEvent` (`packages/integrations/src/types.ts`). Its kinds include `payment_succeeded`, `refund_or_dispute`, `dispute_won`, `trial_started`, `subscription_canceled`, `payment_failed`, `customer_alias`, `consumption_request` and `noop`.

To add a provider:

1. Write a verifier that checks the signature over the raw request bytes with a constant-time comparison, before parsing JSON.
2. Write a normalizer that maps the provider's events to `NormalizedBillingEvent`. Amounts are integer minor units.
3. Add the provider to `BillingProvider` and wire it into the `/v1/ingest/:provider/:token` route.
4. Add tests with real-shaped payloads, including a bad signature and a refund.

The ledger and commission code don't change. For a one-off source you can also use the no-code mapped webhook sources (`/v1/ingest/source/:token`) or the `custom` provider instead of writing a parser.

## Translations

The console and portal ship in 10 languages: `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`.

- UI strings live in `packages/web-app/src/locales/<code>.json` and `packages/core/src/locales/<code>.json`. Add every new key to all 10 files; a test checks the key sets match.
- Docs articles are translated through a pipeline; never edit the generated files by hand. See [`scripts/docs-i18n/README.md`](../scripts/docs-i18n/README.md).
- Operators can override strings per program without rebuilding: the program's localization settings store per-locale JSON overrides (`i18n_overrides_json`).

## Next

- [Contributing and security rules](./11-contributing-security.md)
- [CONTRIBUTING.md](../CONTRIBUTING.md)
