<p align="center">
  <a href="https://openfiliate.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./apps/self-host/public/logo-dark.svg">
      <img src="./apps/self-host/public/logo.svg" alt="OpenFiliate" width="300">
    </picture>
  </a>
</p>

<p align="center">
  Run your own affiliate, referral and creator promo-code program on your Cloudflare account.
</p>

<p align="center">
  <a href="https://github.com/openfiliate/openfiliate/actions/workflows/ci.yml"><img src="https://github.com/openfiliate/openfiliate/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-ELv2%20%2B%20MIT%20SDKs-blue" alt="License: ELv2 server, MIT SDKs"></a>
  <a href="https://www.npmjs.com/package/@openfiliate/cli"><img src="https://img.shields.io/npm/v/@openfiliate/cli?label=%40openfiliate%2Fcli" alt="npm version of @openfiliate/cli"></a>
</p>

<p align="center">
  <a href="./docs/README.md">Docs</a> ·
  <a href="https://docs.openfiliate.com/oss">Hosted docs</a> ·
  <a href="#quickstart">Quickstart</a> ·
  <a href="./AGENTS.md">For AI agents</a> ·
  <a href="https://openfiliate.com">OpenFiliate Cloud</a>
</p>

---

OpenFiliate tracks who referred a sale (by link or promo code), works out the partner's commission, keeps the balances in a double-entry ledger and pays partners through your own payment accounts. This repository is the self-hosted edition: one Worker on Cloudflare (Workers, D1, Durable Objects, Queues, Workflows), with no servers, containers or separate database to run.

## What you can do

- **Track referrals on your website.** A small first-party script records clicks on partner links and `?promo=` codes; short links and QR codes are built in.
- **Credit creators in mobile apps.** Promo codes work with App Store (StoreKit 2), Google Play Billing, RevenueCat and Adapty purchases, with store fees taken out before commission by default.
- **Record sales automatically.** Signed webhooks from Stripe, Shopify, Paddle, Polar, Lemon Squeezy, WooCommerce and Chargebee, or send sales from your own server.
- **Calculate commissions you can audit.** Hold windows, refunds, disputes and bonuses all post to a ledger whose debits and credits always balance.
- **Run a partner portal.** Applications, links, codes, earnings, messages and payout requests for your partners, plus a console for your team in 10 languages.
- **Pay partners.** Use your own Stripe Connect, Wise, PayPal or USDC keys, or export payout CSVs. Collect W-9 / W-8BEN forms and export 1099-NEC and DAC7 data.
- **Catch fraud.** Suspicious sales are held for review before they can be paid.
- **Automate it.** REST API (OpenAPI 3.1), signed outbound webhooks, and an MCP server so AI assistants can query and run the program.
- **Move in from another tool.** Import partners, codes and commissions from Rewardful, Tolt, FirstPromoter, PartnerStack, Dub, Tapfiliate or Partnero.

## How it works

```mermaid
flowchart LR
  Site["Your site or app<br/>(tracking script, SDKs)"] -->|clicks, codes, sales| Worker
  Billing["Stripe, Shopify, App Store,<br/>Google Play, RevenueCat ..."] -->|signed webhooks| Worker
  subgraph CF["Your Cloudflare account"]
    Worker["OpenFiliate Worker<br/>API, console, partner portal, MCP"]
    Worker --> D1[("D1<br/>programs, partners, sales")]
    Worker --> Ledger["Ledger Durable Object<br/>one per program"]
    Worker --> WF["Workflows and hourly job<br/>maturation, payouts, webhooks"]
  end
  WF -->|your own keys| Pay["Stripe, Wise, PayPal, USDC"]
```

Each program's money moves through a single Durable Object, so concurrent sales, refunds and payouts cannot overdraw a balance. More in [Architecture](./docs/03-architecture.md).

## Quickstart

**Requirements:** Node.js 22.18 or newer, pnpm (`corepack enable` picks up the version pinned in `package.json`), and a Cloudflare account.

### Option 1: Deploy button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openfiliate/openfiliate)

Cloudflare copies the repository into your GitHub account and creates the resources in `wrangler.jsonc`. Then continue with [creating the first owner](./docs/01-quickstart.md#4-create-the-first-owner).

### Option 2: Run it locally, then deploy

```bash
git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
pnpm dev:self-host          # console at http://localhost:5173/app (built-in development secret)
```

Deploy to production with the `cf` CLI (it reads `apps/self-host/cloudflare.config.ts`):

```bash
pnpm build
cd apps/self-host
echo "SIGNING_SECRET=of_sec_$(openssl rand -hex 32)" > .env.production   # git-ignored; keep a copy
npx cf deploy --mode production --secrets-file .env.production
```

Prefer Wrangler? See [Deploy to Cloudflare](./docs/04-cloudflare-deploy.md). Either way, finish with the [first-owner setup](./docs/01-quickstart.md#4-create-the-first-owner).

### Connect your app

Use the developer CLI ([`@openfiliate/cli`](https://www.npmjs.com/package/@openfiliate/cli), command `openfiliate`) against your instance:

```bash
npx @openfiliate/cli@latest login --url https://affiliates.example.com --api-key -   # paste a test secret key
npx @openfiliate/cli@latest init      # detects your framework, writes test keys and an AGENTS.md block
npx @openfiliate/cli@latest doctor
```

## Documentation

| Guide | What it covers |
| --- | --- |
| [Quickstart](./docs/01-quickstart.md) | Run locally, deploy, create the first owner |
| [Self-hosted vs Cloud](./docs/02-edition-comparison.md) | Feature differences and licensing |
| [Architecture](./docs/03-architecture.md) | Packages, the ledger Durable Object, open-source boundary |
| [Deploy to Cloudflare](./docs/04-cloudflare-deploy.md) | `cf` or Wrangler, bindings, custom domain |
| [Environment and security](./docs/05-env-security.md) | Secrets, variables, production checklist |
| [SDKs and webhooks](./docs/06-webhooks-sdks.md) | Point SDKs and billing webhooks at your instance |
| [Ledger, payouts and tax](./docs/07-ledger-byok-payouts.md) | Maturation, payout rails, 1099 / DAC7 |
| [MCP and AI tools](./docs/08-mcp-ai.md) | MCP server, OpenAPI, `llms.txt`, CLI on your instance |
| [Backups and upgrades](./docs/09-backups-upgrades.md) | D1 Time Travel, snapshots, safe upgrades |
| [Local development and testing](./docs/10-local-dev-testing.md) | Tests, custom billing parsers, translations |
| [Contributing and security rules](./docs/11-contributing-security.md) | Invariants every change must keep |
| [Moving to or from Cloud](./docs/12-cloud-migration.md) | Export and import bundles |

Client SDKs (TypeScript, React Native, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, Flutter) and the tracking script live in [`sdks/`](./sdks/README.md).

## For AI agents

- [**AGENTS.md**](./AGENTS.md): repository map, commands and rules for coding agents working on this code.
- [**llms.txt**](./llms.txt): index of these docs for language models. The hosted version is at <https://docs.openfiliate.com/oss/llms.txt>, and every instance serves its own at `/docs/oss/llms.txt`.
- **MCP server:** every instance serves one at `/v1/mcp` (authenticate with a scoped secret key). See [MCP and AI tools](./docs/08-mcp-ai.md).
- **Agent skills:** [`skills/`](./skills) holds six skills for integrating OpenFiliate into an app. Install them with `npx @openfiliate/cli@latest skills install`.
- **Claude Code plugin:** bundles the skills and the OpenFiliate Cloud MCP server.

  ```text
  /plugin marketplace add openfiliate/openfiliate
  /plugin install openfiliate@openfiliate
  ```

  The plugin's MCP server points at OpenFiliate Cloud. For your own instance, add `/v1/mcp` as shown in [MCP and AI tools](./docs/08-mcp-ai.md).

## Self-hosted or Cloud

| | Self-hosted (this repo) | [OpenFiliate Cloud](https://openfiliate.com) |
| --- | --- | --- |
| Tracking, promo codes, ledger, fraud review, partner portal, MCP | Included | Included |
| Where data lives | Your Cloudflare account | Managed by OpenFiliate |
| Payouts | Your own Stripe / Wise / PayPal / USDC keys, or CSV export | Same, plus optional single-invoice payouts |
| Integrations | Signed webhooks and API keys | Also the Stripe app, the Shopify app and the WordPress plugin, connected from the console (the WordPress plugin is on WordPress.org; the Stripe and Shopify store listings are in review) |
| Operations | You run backups and upgrades | Managed |

Full comparison: [Self-hosted vs Cloud](./docs/02-edition-comparison.md). Cloud pricing: <https://openfiliate.com/pricing>.

## License

- **Server** (`packages/*`, `apps/self-host`, and other code outside `sdks/` and `cli/openfiliate/`): the [Elastic License 2.0](./LICENSE) (ELv2), unmodified. You may use, copy, modify, distribute and self-host it freely; you may not provide it to others as a hosted or managed service that gives them access to a substantial set of its features, circumvent its license-key functionality, or remove its licensing or copyright notices.
- **SDKs** (everything in `sdks/`) and the **developer CLI** (`cli/openfiliate/`, npm [`@openfiliate/cli`](https://www.npmjs.com/package/@openfiliate/cli)): the [MIT License](./sdks/LICENSE). Each package directory includes a copy, so you can ship the SDKs inside any app.

Read [LICENSE](./LICENSE) and [sdks/LICENSE](./sdks/LICENSE) for the exact terms. Neither license grants rights to the OpenFiliate name or logos.

## Contributing and security

- Contributions are welcome. Start with [CONTRIBUTING.md](./CONTRIBUTING.md) and the [rules every change must keep](./docs/11-contributing-security.md).
- Report vulnerabilities privately to [security@openfiliate.com](mailto:security@openfiliate.com), never in a public issue. See [SECURITY.md](./SECURITY.md).

## Support

- Bugs and feature requests: [GitHub issues](https://github.com/openfiliate/openfiliate/issues).
- Questions: [support@openfiliate.com](mailto:support@openfiliate.com).
- Product and Cloud: <https://openfiliate.com>.
