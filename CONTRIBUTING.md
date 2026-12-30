# Contributing to OpenFiliate

Thanks for helping. This guide covers setup, where code goes, the rules every change must keep, and what to check before opening a pull request. [AGENTS.md](./AGENTS.md) has the same rules in more detail, including how to add routes, migrations and translations.

Found a security issue? Don't open an issue or PR. Email [security@openfiliate.com](mailto:security@openfiliate.com) ([SECURITY.md](./SECURITY.md)).

## 1. Set up

You need Node.js 22.18 or newer and pnpm (the version is pinned in `package.json`; `corepack enable` picks it up). Tests use Node's built-in `node:sqlite`, so no database or containers are needed.

```bash
git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
pnpm typecheck
pnpm test
```

Run the Worker with the console, partner portal and docs locally (<http://localhost:5173>):

```bash
pnpm dev:self-host
```

## 2. Where code goes

| Path | Contents |
| --- | --- |
| `packages/core` | Pure domain logic: money math, attribution, fraud scoring, crypto and SSRF helpers, i18n, OpenAPI, docs catalogs. Never import Cloudflare runtime or database bindings here. |
| `packages/db` | D1 schema (`applyDataPlaneSchema`), SQL migrations and row types. |
| `packages/durable-objects` | `ProgramLedgerDO`, `CouponCoordinatorDO`, `LiveStreamDO`. |
| `packages/integrations` | Inbound webhook verifiers and normalizers (`NormalizedBillingEvent`), payout provider clients. |
| `packages/auth` | Sessions, scoped API keys (`of_pk_` / `of_sk_`), six workspace roles. |
| `packages/api-engine` | Hono HTTP routes, payout executor, MCP server (`/v1/mcp`). |
| `packages/ui`, `packages/web-app` | React 19 + TanStack Router console and partner portal. |
| `apps/self-host` | The single-tenant Cloudflare Worker and its Workflows. |
| `sdks/*` | Client SDKs and the tracking script. |
| `cli/*` | The `openfiliate` developer CLI and the `create-openfiliate` bootstrap CLI. |

## 3. Rules every change must keep

1. **Integer minor units.** No floating point for money. Use the helpers in `packages/core/src/money.ts` (`divRoundHalfEven` for banker's rounding, FX rates as integer micros).
2. **Balanced ledger.** Every `ProgramLedgerDO` posting satisfies `SUM(debits) === SUM(credits)` and keeps `pending`, `payable` and `locked` non-negative.
3. **Raw-byte webhook verification.** Verify HMAC / RSA / ECDSA signatures over the exact request body with a constant-time comparison, before parsing JSON.
4. **SSRF guard.** Validate every outbound webhook or callback URL with `isSafePublicHttpUrl`.
5. **10-locale parity.** Keep translation keys in sync across `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR` and `ar`.

More context: [docs/11-contributing-security.md](./docs/11-contributing-security.md).

## 4. Before you open a pull request

```bash
pnpm typecheck
pnpm test
python3 sdks/sdk-python/tests/test_sdk.py    # if you changed the Python SDK
ruby sdks/sdk-ruby/test/test_openfiliate.rb  # if you changed the Ruby SDK
```

- Add a test for new behaviour and a regression test for every bug fix.
- New HTTP routes must be classified in `tests/fixtures/oss-route-access.json` and documented in OpenAPI; the tests tell you if one is missing.
- Update the docs when commands, configuration or behaviour change.
- The pull request template lists the full checklist.

## 5. License

You contribute under the same licenses the project uses. Changes outside `sdks/` and `cli/openfiliate/` are licensed under the Elastic License 2.0 in [LICENSE](./LICENSE). Changes under `sdks/` and `cli/openfiliate/` are licensed under the MIT License ([sdks/LICENSE](./sdks/LICENSE), [cli/openfiliate/LICENSE](./cli/openfiliate/LICENSE)), so developers can embed the SDKs in any application.
