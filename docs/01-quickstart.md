---
title: "5-Minute Self-Host Quickstart (CLI & Cloudflare Workers)"
edition: "open-source-self-hosted"
category: "Open-Source & Architecture"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/quickstart"
markdown_url: "https://docs.openfiliate.com/oss/quickstart.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# 5-Minute Self-Host Quickstart (CLI & Cloudflare Workers)

> Bootstrap, verify, and deploy your own single-tenant OpenFiliate instance on Cloudflare Workers, D1, SQLite Durable Objects, and Workflows in under five minutes.

> **TIP — Zero Artificial Feature Gates in Self-Hosted Mode:** OpenFiliate Self-Hosted runs on your own Cloudflare account with zero conversion caps, zero partner limits, and 0% platform payout fees for your own brand's products and storefronts.

## 1. Prerequisites & Environment Doctor

OpenFiliate Self-Hosted runs natively on the Cloudflare Developer Platform with zero Docker containers, zero Postgres servers, and zero Redis clusters to babysit. Before deploying, ensure you have **Node.js >= 22.18**, **pnpm >= 10**, and a Cloudflare account with Workers Paid enabled ($5/month base plan for SQLite Durable Objects and Queues).

Run the built-in environment doctor from `create-openfiliate` to verify your local Node.js runtime and Cloudflare CLI (`cf` or `wrangler`) credentials:

### create-openfiliate CLI (`terminal`)

```bash
# 1. Verify Node >= 22.18 and Cloudflare CLI readiness
npx create-@openfiliate/cli@latest doctor

# 2. Scaffold a standalone self-hosted project with generated 48-byte SIGNING_SECRET
npx create-@openfiliate/cli@latest init my-affiliates --name my-affiliates
cd my-affiliates
pnpm install
```

### Clone Full Monorepo (`terminal`)

```bash
git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
cp .dev.vars.example .dev.vars
# Generate a cryptographic 48-byte signing secret
node -e 'console.log("SIGNING_SECRET=of_sec_" + require("crypto").randomBytes(24).toString("hex"))' > .dev.vars

# Start local self-hosted dev server (http://localhost:8787)
pnpm dev:self-host
```

## 2. Provision D1, Set Secrets & Deploy to Edge

OpenFiliate automatically initializes all relational tables in D1 on first boot (`autoInitSchema: true`) and provisions SQLite-backed `ProgramLedgerDO`, `CouponCoordinatorDO`, and `LiveStreamDO` Durable Objects via your Worker migration tag.

1. Create your D1 database (`npx wrangler d1 create my-affiliates-db`), R2 bucket (`my-affiliates-assets`), and Queue (`my-affiliates-events`), then paste the `database_id` into `wrangler.jsonc` (or let `cloudflare.config.ts` with `cf deploy` bind resources automatically).
2. Set a high-entropy production `SIGNING_SECRET` (>= 32 characters). With `cf`: put `SIGNING_SECRET=...` in `apps/self-host/.env.production` (git-ignored); step 3 passes it with `--secrets-file`, so it never appears in your shell history. With Wrangler: `npx wrangler secret put SIGNING_SECRET` (it prompts for the value).
   Optional: set `OF_PUBLIC_ORIGIN=https://partners.example.com` in the environment when deploying, so daily reminder emails (applications waiting, sales held for review) include a button.
3. Deploy with `pnpm run deploy` (or `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production`). Note: plain `pnpm deploy` is a pnpm built-in, not this script.
4. Get your **setup token**. Until the first owner exists the signup endpoint is unauthenticated, so on a public hostname it requires a token only you can know. Either set your own (`npx wrangler secret put SETUP_TOKEN`) or derive it from the signing secret:

   ```bash
   SIGNING_SECRET='<the value you uploaded>' node -e 'console.log(require("crypto").createHmac("sha256", process.env.SIGNING_SECRET).update("openfiliate:first-owner-setup:v1").digest("hex").slice(0, 32))'
   ```

5. Open `https://your-worker.workers.dev/auth/signup`, paste the setup token, and create the initial `owner` administrator account. Then create your first Program (`prg_...`) and mint your `of_pk_live_...` and `of_sk_live_...` keys. (On `localhost` no setup token is asked for.)
