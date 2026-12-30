---
title: "Self-Host Quickstart"
edition: "open-source-self-hosted"
category: "Open-Source & Architecture"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/quickstart"
markdown_url: "https://docs.openfiliate.com/oss/quickstart.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Self-Host Quickstart

> **What you'll do:** run OpenFiliate on your computer, deploy it to your Cloudflare account, and create the first owner account.
> **You need:** Node.js 22.18 or newer, pnpm (`corepack enable` uses the version pinned in `package.json`), and a Cloudflare account. Check Cloudflare's current plan limits for D1, Durable Objects, Queues and Workflows; larger programs may need the Workers Paid plan.

There are no conversion caps or partner limits in the self-hosted edition. It runs on Cloudflare Workers, D1, SQLite-backed Durable Objects, Queues and Workflows, so there is no container, Postgres or Redis to operate.

## 1. Check your machine (optional)

From a clone of this repository, the bootstrap CLI checks your Node.js version and whether a Cloudflare CLI (`cf` or `wrangler`) is available:

```bash
node cli/create-openfiliate/src/cli.mjs doctor
```

It prints JSON with `"ready": true` when both are fine.

## 2. Run it locally

```bash
git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
pnpm dev:self-host
```

Open <http://localhost:5173/app>. Local development uses a built-in development signing secret (set in `apps/self-host/cloudflare.config.ts`), so no secret is needed, and no setup token is asked for on `localhost`.

## 3. Deploy to Cloudflare

Pick one route. Both are described in detail in [Deploy to Cloudflare](./04-cloudflare-deploy.md).

**With the `cf` CLI** (reads `apps/self-host/cloudflare.config.ts`):

```bash
pnpm build
cd apps/self-host
echo "SIGNING_SECRET=of_sec_$(openssl rand -hex 32)" > .env.production   # git-ignored; keep a copy in your password manager
npx cf deploy --mode production --secrets-file .env.production
```

The secret is passed from the file, so it never appears in your shell history.

**With Wrangler** (reads the root `wrangler.jsonc`): create the D1 database, KV namespace, R2 bucket and queues, paste the IDs into `wrangler.jsonc`, run `npx wrangler secret put SIGNING_SECRET`, then `pnpm run deploy:button`. The exact commands are in [Deploy to Cloudflare](./04-cloudflare-deploy.md#option-b-wrangler).

**With the Deploy button:** use the button in the [README](../README.md#option-1-deploy-button).

Strongly recommended: set `OF_PUBLIC_ORIGIN=https://partners.example.com` (no path) in your shell when you run `cf deploy`. Without it, partners' getting-started emails are not sent and the daily reminder emails have no button to your instance.

The database tables are created on first request, and the Durable Objects (`ProgramLedgerDO`, `CouponCoordinatorDO`, `LiveStreamDO`) are created by the `v1` migration in the deploy config.

## 4. Create the first owner

Until the first owner exists, the signup page is open. On a public hostname it therefore asks for a **setup token** that only you can know.

1. Get the token. Either set your own with `npx wrangler secret put SETUP_TOKEN`, or derive it from your signing secret:

   ```bash
   SIGNING_SECRET='<the value you uploaded>' node -e 'console.log(require("crypto").createHmac("sha256", process.env.SIGNING_SECRET).update("openfiliate:first-owner-setup:v1").digest("hex").slice(0, 32))'
   ```

2. Open `https://<your-worker>.workers.dev/auth/signup`, paste the token and create the `owner` account.
3. Create your first program and your API keys (`of_pk_...` publishable, `of_sk_...` secret).

## Next

- [Environment and security](./05-env-security.md): set `DATA_ENCRYPTION_KEY` and go through the production checklist before inviting partners.
- [SDKs and webhooks](./06-webhooks-sdks.md): connect your site, app and billing provider.
- [MCP and AI tools](./08-mcp-ai.md): use the `openfiliate` CLI and AI assistants with your instance.

**Troubleshooting:** a `server_misconfigured_signing_secret` error means `SIGNING_SECRET` is missing, shorter than 16 characters, or a known development value. Set a long random value and redeploy.
