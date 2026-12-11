# OpenFiliate Self-Hosted Docs

How to run, operate and extend the self-hosted edition of OpenFiliate on Cloudflare. New here? Start with the [Quickstart](./01-quickstart.md).

The same guides are published at <https://docs.openfiliate.com/oss> (machine-readable index: <https://docs.openfiliate.com/oss/llms.txt>). The hosted pages and the `/docs/oss/*` pages on your own instance are generated from `packages/core/src/oss-docs-catalog.ts`, not from these Markdown files, so the two can differ slightly.

## Get started

| Guide | What you'll learn |
| --- | --- |
| [01. Quickstart](./01-quickstart.md) | Run locally, deploy, create the first owner. |
| [02. Self-hosted vs Cloud](./02-edition-comparison.md) | Feature differences and what the licenses allow. |
| [03. Architecture](./03-architecture.md) | Packages, the ledger Durable Object, the open-source boundary. |

## Deploy and secure

| Guide | What you'll learn |
| --- | --- |
| [04. Deploy to Cloudflare](./04-cloudflare-deploy.md) | `cf` CLI or Wrangler, bindings, custom domain. |
| [05. Environment and security](./05-env-security.md) | Every secret and variable, plus the production checklist. |
| [06. SDKs and webhooks](./06-webhooks-sdks.md) | Point the tracking script, SDKs and provider webhooks at your instance. |

## Operate

| Guide | What you'll learn |
| --- | --- |
| [07. Ledger, payouts and tax](./07-ledger-byok-payouts.md) | Commission maturation, payouts with your own keys or CSV, 1099 and DAC7. |
| [08. MCP and AI tools](./08-mcp-ai.md) | MCP server, OpenAPI, `llms.txt`, the `openfiliate` CLI on your instance. |
| [09. Backups and upgrades](./09-backups-upgrades.md) | D1 Time Travel, JSON snapshots, safe upgrades, ledger audit. |

## Develop and migrate

| Guide | What you'll learn |
| --- | --- |
| [10. Local development and testing](./10-local-dev-testing.md) | Commands, the test suite, adding a billing provider, translations. |
| [11. Contributing rules](./11-contributing-security.md) | Invariants every change must keep; reporting vulnerabilities. |
| [12. Moving between self-hosted and Cloud](./12-cloud-migration.md) | Export and import bundles without breaking partner links. |

## Elsewhere in the repo

- [SDKs and tracking script](../sdks/README.md)
- [Developer CLI](../cli/openfiliate/README.md)
- [AGENTS.md](../AGENTS.md) for AI coding agents
- [CONTRIBUTING.md](../CONTRIBUTING.md) and [SECURITY.md](../SECURITY.md)
