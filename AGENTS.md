# AGENTS.md

Guidance for AI coding agents (and humans) changing this repository. For what the product does, read [README.md](./README.md); for deploying it, [docs/](./docs/README.md).

OpenFiliate self-hosted is an affiliate, referral and creator promo-code platform that runs as one Cloudflare Worker (D1, SQLite Durable Objects, Queues, Workflows). It handles real money and tax data, so correctness and security rules below are not optional.

## Repository map

| Path | What it is |
| --- | --- |
| `apps/self-host/` | The single-tenant Worker: `src/index.ts` (entry, `SelfHostEnv`, Workflows, cron, ingress header filter), `cloudflare.config.ts` (`cf` deploy config), Vite config, `public/` assets. |
| `packages/core/` | Pure TypeScript domain logic, no I/O: money (`money.ts`), ledger rules, attribution, fraud, crypto and SSRF guard (`crypto.ts`), RBAC (`rbac.ts`), i18n and `locales/`, OpenAPI (`openapi-*.ts`), docs catalogs (`docs-*.ts`, `oss-docs-catalog.ts`), agent skills source (`agent-skills.ts`), hosting ports (`ports.ts`). |
| `packages/db/` | D1 schema (`src/schema.ts`, `applyDataPlaneSchema`), numbered SQL migrations (`migrations/`), row types. |
| `packages/durable-objects/` | `ProgramLedgerDO`, `CouponCoordinatorDO`, `LiveStreamDO`. |
| `packages/integrations/` | Billing and app-store webhook verifiers and normalizers (`NormalizedBillingEvent`), payout provider clients. |
| `packages/auth/` | Sessions, API keys, roles. |
| `packages/api-engine/` | Hono routes (`routes.ts`, `extended-routes.ts`, `*-routes.ts`), service layer (`service.ts`), MCP servers (`mcp.ts` brand, `partner-mcp.ts` partner; `mcp-protocol.ts` serves the stateless 2026-07-28 revision next to the `initialize`-based ones). |
| `packages/ui/`, `packages/web-app/` | React 19 + TanStack Router console (`/app`), partner portal (`/portal`), docs UI. Web-app strings in `packages/web-app/src/locales/`. |
| `sdks/` | Client SDKs (TypeScript, React Native, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, Flutter) and the tracking script. See [sdks/README.md](./sdks/README.md). |
| `cli/openfiliate/` | Developer CLI, npm `@openfiliate/cli`, command `openfiliate`. Plain ESM, no build step. |
| `cli/create-openfiliate/` | Bootstrap CLI (`doctor`, `init`, `export`, `import-cloud`). Not published to npm; run it with `node cli/create-openfiliate/src/cli.mjs`. |
| `cli/templates/` | The `AGENTS.md` block that `openfiliate init` writes into user projects. |
| `skills/` | Agent skills (generated, see below). Also shipped by the Claude Code plugin in `.claude-plugin/`. |
| `tests/` | Vitest suite for everything above (`tests/fixtures/`, `tests/helpers/`). |
| `scripts/` | `sql-schema-check.ts` (static SQL check used by tests), `docs-i18n/` (docs translation pipeline). |
| `docs/` | Self-hosting guides (Markdown). |

## Commands

Node.js 22.18+ (CI uses Node 26) and pnpm (version pinned in `package.json` `packageManager`; run `corepack enable`). Run from the repository root.

```bash
pnpm install                         # install the workspace
pnpm typecheck                       # type-check every package
pnpm test                            # full Vitest suite (about a minute; no network or database needed)
npx vitest run tests/<file>.test.ts  # one test file
pnpm build                           # build every package and the Worker
pnpm dev:self-host                   # local Worker at http://localhost:5173 (console /app, portal /portal)
python3 sdks/sdk-python/tests/test_sdk.py
ruby sdks/sdk-ruby/test/test_openfiliate.rb
```

CI (`.github/workflows/ci.yml`) runs `pnpm install --frozen-lockfile`, `pnpm typecheck` and `pnpm test`. Judge a test run by the Vitest summary line (`Test Files ... passed`), not by the word "failed" appearing in logs.

Don't deploy from an agent session. Deploys use real Cloudflare accounts and secrets.

## Non-negotiable invariants

1. **Money is integer minor units.** No floating point for amounts. Use `packages/core/src/money.ts` (`divRoundHalfEven`, `mulBps`, `convertCurrencyMinor`, FX rates as integer micros).
2. **Ledger postings balance.** Every `ProgramLedgerDO` posting has `SUM(debits) === SUM(credits)`; `pending`, `payable` and `locked` never go negative. All financial changes for a program go through its ledger Durable Object.
3. **Webhooks are verified on raw bytes.** Verify signatures over the exact request body with a constant-time comparison before parsing JSON. Fail closed when a secret is missing.
4. **Outbound URLs pass `isSafePublicHttpUrl`.** Every user-supplied URL the server calls (webhooks, postbacks, callbacks).
5. **10-locale parity.** Every new UI key goes into all 10 locale files: `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`.
6. **No hosted-only code here.** Anything specific to a hosting setup (tenant routing, plan entitlements, internal service signing, OAuth authorization server) goes behind a port in `packages/core/src/ports.ts`. `packages/core` never imports Cloudflare runtime or database bindings.
7. **Secrets stay secret.** Never log, return or commit secret keys (`of_sk_...`), webhook secrets (`whsec_...`), `SIGNING_SECRET`, `DATA_ENCRYPTION_KEY` or payout credentials. Stored secrets are encrypted (`packages/core/src/data-encryption.ts`). Browser and mobile code accept only publishable keys (`of_pk_...`).
8. **Tenant isolation.** Every query is scoped by `org_id` (and program where relevant). The access-matrix test calls every route as other workspaces and roles.

## How to

**Add an HTTP route**

1. Add it to the right file in `packages/api-engine/src/` (self-host-only routes go in `apps/self-host/src/index.ts`). Check permissions with the existing RBAC helpers; permission names are in `packages/core/src/rbac.ts`.
2. Classify it in `tests/fixtures/oss-route-access.json` (`public`, `merchant` or `partner`, with a reason). `tests/r41-access-matrix.test.ts` fails on unclassified routes.
3. Document `/v1/*` routes in `packages/core/src/openapi-operations.ts` and `/portal/api/*` routes in `openapi-portal-operations.ts` (or list them in `UNDOCUMENTED_ROUTES` with a reason). `tests/agent-surface.test.ts` checks this both ways. Response schemas: after adding a route or changing what one returns, run `pnpm openapi:responses` (regenerates `openapi-inferred-responses.ts` from real responses; see [scripts/openapi-responses](./scripts/openapi-responses/README.md)), and add a call to `tests/openapi-response-coverage.test.ts` if no other test reaches the route with a 2xx. Required fields must fail with `400 validation_failed` naming them, never a 500 (`tests/openapi-response-schemas.test.ts` fuzzes every route).
4. If an MCP tool mirrors it, give the tool the same permission in `MCP_TOOL_REQUIRED_PERMISSION` (`packages/api-engine/src/mcp.ts`). Tool rules: a `title` and all four annotation hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), an `outputSchema`, failures as `isError` results with `structuredContent.error = { code, message, retryable, nextStep }`, and descriptions that say what the tool does without telling the model to call other tools (cross-tool guidance goes in `MCP_SERVER_INSTRUCTIONS`). `tests/mcp-modern-protocol.test.ts` covers both protocol eras.

**Change the database schema**

1. Add a numbered file to `packages/db/migrations/` (next number after the last one), used by `wrangler d1 migrations apply`.
2. Make the same change in `packages/db/src/schema.ts`: `CREATE TABLE IF NOT EXISTS` for new tables, or the idempotent `ALTER TABLE ... ADD COLUMN` list for new columns. This runs on startup and must be safe to run repeatedly. Update `packages/db/src/types.ts`.
3. Changes are additive only: no dropping or renaming columns used by a released version.
4. `tests/sql-against-schema.test.ts` prepares every SQL statement in the sources against the real schema, so a typo in a table or column name fails there.
5. Raise `DATA_PLANE_SCHEMA_REVISION` when you change `applyDataPlaneSchema`: a deployed database skips the upgrade otherwise. `tests/d1-efficiency.test.ts` fails until you do.

**Write a query**

D1 bills every row a query looks at and runs one query at a time per database. `tests/no-full-table-scans.test.ts` fails when a statement reads a whole table, or reads a whole workspace although it names one id, email or code.

- Indexes are in `DATA_PLANE_LOOKUP_INDEXES`, most specific column first, `org_id` second. Every index adds a billed write per changed row: extend an existing one where you can. A changed index needs a new name, with the old one in `DATA_PLANE_RETIRED_INDEXES`.
- Always filter by `org_id`. Next to a specific id, write it `+org_id = ?`: it still filters, and SQLite uses the id's index.
- Bind every value with `?`; never build one into the SQL text. Search typed text with `sqlContains` / `sqlStartsWith` (`packages/core/src/sql-text.ts`), not `LIKE ?`: D1 refuses patterns over 50 bytes. `scripts/sql-text-guard.ts` checks both in the tests.
- D1 takes at most 100 bound values per statement. For a list that can be longer, bind one JSON array: `id IN (SELECT value FROM json_each(?))`. Tests run with D1's limits (`tests/setup/d1-limits.ts`).
- Optional dates: `created_at >= COALESCE(?, ?, 0)`, not `(? IS NULL OR created_at >= ?)`. No functions around an indexed column, no `LIKE '%…'`.
- Don't run `ANALYZE` or `PRAGMA optimize`: statistics taken while one workspace holds most rows make SQLite read whole tables for all the others, and the test would no longer see the plans production uses.

**Add or change UI text**

Add the key to all 10 files in `packages/web-app/src/locales/` (and `packages/core/src/locales/` for strings rendered by core). Parity is tested in `tests/core-and-integrations.test.ts`.

**Change docs**

- `docs/*.md`: the Markdown guides in this repo. Keep file names; other pages link to them.
- The hosted docs (`docs.openfiliate.com`, and `/docs` on every instance) come from `packages/core/src/docs-catalog.ts`, `docs-guides-*.ts` and `oss-docs-catalog.ts`. After changing their English text, follow [scripts/docs-i18n/README.md](./scripts/docs-i18n/README.md); never hand-edit generated translation files. `tests/docs-i18n-sync.test.ts` enforces this.

**Change agent skills**

`skills/*/SKILL.md` is generated from `packages/core/src/agent-skills.ts` and must match it exactly (`tests/agent-surface.test.ts`). Edit the source, then regenerate:

```bash
npx tsx -e "import { OPENFILIATE_AGENT_SKILLS as S } from './packages/core/src/agent-skills.ts'; import { writeFileSync } from 'node:fs'; for (const s of S) writeFileSync('skills/' + s.name + '/SKILL.md', s.renderSkillMarkdown());"
```

**Add a billing provider**

See [docs/10-local-dev-testing.md](./docs/10-local-dev-testing.md#add-a-billing-provider).

## Pull request checklist

- [ ] `pnpm typecheck` and `pnpm test` pass.
- [ ] New behaviour has a test; a bug fix has a regression test.
- [ ] Money stays in integer minor units; ledger postings balance.
- [ ] Webhook verification happens on the raw body, before parsing.
- [ ] Outbound URLs go through `isSafePublicHttpUrl`.
- [ ] New routes are classified in `tests/fixtures/oss-route-access.json` and documented in OpenAPI.
- [ ] Schema changes have both a migration file and the idempotent `schema.ts` change.
- [ ] New UI strings exist in all 10 locales.
- [ ] No secrets, personal data or hosted-only configuration in code, tests or logs.
- [ ] Docs updated if behaviour, commands or configuration changed.

## Security

Report vulnerabilities to security@openfiliate.com, never in a public issue. See [SECURITY.md](./SECURITY.md).

## License

Server code (everything outside `sdks/` and `cli/openfiliate/`): [Elastic License 2.0](./LICENSE), unmodified. You may use, copy, modify, distribute and self-host it freely; you may not provide it to others as a hosted or managed service that gives them access to a substantial set of its features, circumvent its license-key functionality, or remove its licensing or copyright notices. SDKs under `sdks/` and the developer CLI in `cli/openfiliate/` (npm `@openfiliate/cli`): [MIT](./sdks/LICENSE), with a copy of the license in each package directory. Contributions are accepted under the same licenses.
