# OpenFiliate (Open-Source Self-Hosted Edition)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openfiliate/openfiliate)

Self-hosted **Website Affiliate Link, Mobile Creator Promo Code (`StoreKit 2` / `Play Billing` / `RevenueCat`), Double-Entry Ledger (`ProgramLedgerDO`), and BYOK Global Payout System** running natively on Cloudflare Workers, D1, SQLite Durable Objects, Queues, and Workflows — with **zero Docker containers, zero Postgres servers, and zero Redis clusters** to maintain.

- **Self-Hosted Documentation (`docs.openfiliate.com/oss`)**: [https://docs.openfiliate.com/oss](https://docs.openfiliate.com/oss) · [Local Repo Docs (`./docs/README.md`)](./docs/README.md)
- **LLM Corpus (`llms.txt`)**: [https://docs.openfiliate.com/oss/llms.txt](https://docs.openfiliate.com/oss/llms.txt)
- **14 MIT-Licensed Polyglot SDKs (`./sdks`)**: [./sdks/README.md](./sdks/README.md) (TypeScript/Web, Node, React Native, Python, Go, PHP, Ruby, Java, .NET/C#, Rust, Swift, Kotlin, Flutter)
- **Governance**: [LICENSE (`ELv2` + `MIT` SDKs)](./LICENSE) · [SECURITY.md](./SECURITY.md) · [CONTRIBUTING.md](./CONTRIBUTING.md)
- **AI coding agents**: [agent skills (`./skills`)](./skills) · [Developer quickstart](https://docs.openfiliate.com/developer-quickstart) · Claude Code plugin (skills + OpenFiliate Cloud MCP server): `/plugin install openfiliate --marketplace openfiliate/openfiliate`, or `claude plugin marketplace add openfiliate/openfiliate` then `claude plugin install openfiliate@openfiliate`

> **License (`ELv2` Server + `MIT` SDKs):** Server packages (`packages/*`, `apps/self-host`) are licensed under the [Elastic License 2.0](./LICENSE) for internal self-hosted use on your own brand's products and storefronts (zero conversion caps or partner limits). Offering OpenFiliate to third parties as a hosted SaaS or multi-tenant network is not permitted. All 14 integration SDKs under [`sdks/`](./sdks/README.md) are **MIT-licensed**.
>
> Want 1-Click OAuth apps (Stripe App, Shopify, Slack, Discord, Raycast), Consolidated Single-Invoice Payouts, Cloudflare for SaaS custom domains, and zero Day-2 maintenance? Visit **[openfiliate.com](https://openfiliate.com)** ([Cloud Docs](https://docs.openfiliate.com)).

## 5-Minute Self-Host Quickstart

```bash
# Option A: Standalone CLI Scaffold
npx create-@openfiliate/cli@latest doctor
npx create-@openfiliate/cli@latest init my-affiliates --name my-affiliates
cd my-affiliates && pnpm install

# Option B: Full Monorepo Clone & Deploy
git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
pnpm typecheck && pnpm build && pnpm test
cd apps/self-host
# Keep the secret in a git-ignored file (never typed on the command line)
echo "SIGNING_SECRET=of_sec_$(openssl rand -hex 32)" > .env.production
npx cf deploy --mode production --secrets-file .env.production
```

## Documentation Index (`./docs`)

1. **[5-Minute Self-Host Quickstart](./docs/01-quickstart.md)** — `create-openfiliate` CLI, D1 provisioning, and initial owner setup.
2. **[Open-Source vs. Cloud Feature Matrix & Licensing](./docs/02-edition-comparison.md)** — Transparent side-by-side capability comparison and `ELv2` + `MIT` terms.
3. **[Self-Hosted Architecture](./docs/03-architecture.md)** — Hexagonal package boundaries and why `ProgramLedgerDO` eliminates negative-balance races.
4. **[Production Deployment on Cloudflare](./docs/04-cloudflare-deploy.md)** — `cloudflare.config.ts` (`cf` CLI) vs. `wrangler.jsonc`, bindings, and first-party custom domains.
5. **[Environment Variables & Day-1 Security Hardening](./docs/05-env-security.md)** — `SIGNING_SECRET` entropy, WAF rate limits, SSRF guards, and least-privilege RBAC keys.
6. **[Connecting All 14 SDKs & Billing/IAP Webhooks](./docs/06-webhooks-sdks.md)** — Single `baseUrl` override plus Stripe, Shopify, Apple V2, Play RTDN, and RevenueCat webhooks.
7. **[Double-Entry Ledger, BYOK Payouts & Tax Vaults](./docs/07-ledger-byok-payouts.md)** — Maturation crons, direct Stripe/Wise/PayPal/USDC APIs, Mass-Pay CSVs, and W-9/W-8BEN/DAC7.
8. **[Self-Hosted Remote MCP (`/v1/mcp`) & Air-Gapped AI Docs](./docs/08-mcp-ai.md)** — Connect Claude Code, Cursor, and Antigravity directly to your Worker.
9. **[Day-2 Operations: D1 Time-Travel Backups & Safe Upgrades](./docs/09-backups-upgrades.md)** — Point-in-time SQL recovery, SHA-256 JSON snapshots, and zero-downtime releases.
10. **[Local Development, 500-Lifecycle Ledger Fuzzing & Extending](./docs/10-local-dev-testing.md)** — Offline `node:sqlite` tests, custom billing parsers, and 10-locale overrides.
11. **[Contributing & Security Disclosure](./docs/11-contributing-security.md)** — Financial/cryptographic PR invariants and private vulnerability reporting.
12. **[Lossless Portability Between Self-Hosted & Cloud](./docs/12-cloud-migration.md)** — Verified `export` / `import-cloud` bundles with zero broken partner links.
