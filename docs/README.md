# OpenFiliate Open-Source (Self-Hosted) Documentation

> Complete Docs-as-Code reference for self-hosting OpenFiliate (`ELv2` server + `MIT` SDKs) on Cloudflare Workers, D1, SQLite Durable Objects, Queues, and Workflows.

- **Live Hosted Docs**: [https://docs.openfiliate.com/oss](https://docs.openfiliate.com/oss)
- **LLM Index (`llms.txt`)**: [https://docs.openfiliate.com/oss/llms.txt](https://docs.openfiliate.com/oss/llms.txt)
- **14 MIT-Licensed SDKs**: [../sdks/README.md](../sdks/README.md)
- **Security Policy**: [../SECURITY.md](../SECURITY.md)
- **Contributing Guide**: [../CONTRIBUTING.md](../CONTRIBUTING.md)

## Open-Source & Architecture

- **[01. 5-Minute Self-Host Quickstart (CLI & Cloudflare Workers)](./01-quickstart.md)** — Bootstrap, verify, and deploy your own single-tenant OpenFiliate instance on Cloudflare Workers, D1, SQLite Durable Objects, and Workflows in under five minutes.
- **[02. Open-Source vs. Cloud Feature Matrix & Licensing (ELv2 + MIT)](./02-edition-comparison.md)** — Radical transparency on what ships in OpenFiliate Self-Hosted versus OpenFiliate Cloud, plus how ELv2 server licensing and MIT SDK licensing work.
- **[03. Self-Hosted Architecture: Workers, D1, SQLite Durable Objects & Workflows](./03-architecture.md)** — How OpenFiliate eliminates race conditions and container sprawl using Cloudflare Workers, D1 relational storage, single-threaded SQLite Durable Objects, and durable Workflows.

## Deployment & Hardening

- **[04. Production Deployment on Cloudflare (`cf` CLI & `wrangler.jsonc`)](./04-cloudflare-deploy.md)** — Step-by-step production deployment using either `cloudflare.config.ts` (`cf deploy`) or `wrangler.jsonc` (`wrangler deploy`), including D1, R2, Queues, Workflows, and custom domains.
- **[05. Environment Variables, Secrets & Day-1 Security Hardening](./05-env-security.md)** — Complete reference for SelfHostEnv variables and mandatory production security checks before exposing your self-hosted instance to public internet traffic.
- **[06. Pointing All 14 SDKs, Stripe & Mobile IAP Webhooks at Your Instance](./06-webhooks-sdks.md)** — Every OpenFiliate SDK and webhook parser is 100% host-agnostic — override a single baseUrl or data-endpoint attribute to route traffic to your self-hosted Worker. Also covers verifying and testing outbound webhooks from your instance.

## Day-2 Ops, Payouts & AI

- **[07. Operating Double-Entry Ledgers, BYOK Direct Payouts & Tax Vaults](./07-ledger-byok-payouts.md)** — Manage hold-window maturation crons, execute direct BYOK payouts via Stripe Connect, Wise, PayPal, or USDC, export Mass-Pay CSVs, and verify W-9/W-8BEN/DAC7 forms.
- **[08. Self-Hosted Remote MCP Server (`/v1/mcp`), OpenAPI 3.1 & Air-Gapped AI Docs](./08-mcp-ai.md)** — Every self-hosted OpenFiliate Worker ships with the full MCP v2.2 server (`2025-11-25`), OpenAPI 3.1 spec, and localized `llms.txt` / `.md` endpoints on your own origin. Includes the self-host developer quickstart: `openfiliate` CLI (`login --url`, `init`, `doctor`, `webhooks trigger`, `mcp install`), agent skills and `AGENTS.md`.
- **[09. Day-2 Operations: D1 Time-Travel Backups, Ledger Audits & Safe Upgrades](./09-backups-upgrades.md)** — Point-in-time recovery with Cloudflare D1 Time Travel, cryptographic JSON bundle snapshots, ledger invariant audits, and zero-downtime Worker upgrades.

## Development, Security & Migration

- **[10. Local Development, 500-Lifecycle Ledger Fuzzing & Custom Connectors](./10-local-dev-testing.md)** — Run the full OpenFiliate monorepo offline with Node.js SQLite & Vitest, write custom billing webhook parsers, and customize OKLCH themes and 10-language dictionaries.
- **[11. Contributing Guide, Ledger Invariants & Security Disclosure (`SECURITY.md`)](./11-contributing-security.md)** — Engineering standards for pull requests, non-negotiable financial and cryptographic invariants, and responsible vulnerability disclosure.
- **[12. Lossless Portability Between Self-Hosted OSS & OpenFiliate Cloud](./12-cloud-migration.md)** — Move from Self-Hosted OSS to OpenFiliate Cloud (or export out) in minutes using SHA-256 verified bundles with zero broken referral links or lost creator balances.
