---
title: "Deploy to Cloudflare"
edition: "open-source-self-hosted"
category: "Deployment & Hardening"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/cloudflare-deploy"
markdown_url: "https://docs.openfiliate.com/oss/cloudflare-deploy.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Deploy to Cloudflare

> **What you'll do:** deploy the self-hosted Worker with the `cf` CLI or Wrangler and put it on your own domain.
> **You need:** a clone of this repository with `pnpm install` done, and a Cloudflare account you are signed in to (`npx cf` or `npx wrangler login`).

The repository has two deploy configs. Use one of them:

| Config | Tool | Notes |
| --- | --- | --- |
| `apps/self-host/cloudflare.config.ts` | `cf` CLI | Worker name `openfiliate-selfhost` in `--mode production`. Provisions the resources it declares. |
| `wrangler.jsonc` (repo root) | Wrangler | Used by the Deploy button. You create the resources and paste their IDs. |

## Bindings

Core tracking, the portal, the console and the ledger need only `DB`, the three Durable Objects and `SIGNING_SECRET`. The rest add background jobs and storage. These names come from `SelfHostEnv` in `apps/self-host/src/index.ts`.

| Binding | Type | Required? | Purpose |
| --- | --- | --- | --- |
| `DB` | D1 database | Required | Programs, partners, clicks, sales, tax profiles and ledger projections. |
| `LEDGER_DO`, `COUPON_DO`, `LIVE_DO` | Durable Objects (SQLite) | Required | Ledger, atomic coupon limits, live activity feed. |
| `ASSETS` | Workers Static Assets | Recommended | Serves the built console, portal and docs; server-rendered fallback pages are used without it. |
| `MATURATION_WF`, `PAYOUT_WF`, `PARTNER_WF`, `WEBHOOK_WF` | Workflows | Recommended | Commission maturation, payout export, partner lifecycle, outbound webhook delivery. Their trigger routes return `503 workflow_unbound` without them. |
| `EVENTS_QUEUE` | Queue (+ `-dlq` dead-letter queue) | Optional | Runs platform imports in the background and records events in the activity log. |
| `ASSETS_R2` | R2 bucket | Optional | Creative files and archived raw provider webhooks. |
| `CACHE_KV` | KV namespace | Optional | Reserved for caching; not used yet. |
| `AI` | Workers AI | Optional | Advisory scoring of partner applications when a program sets criteria. |

Secrets and text variables are listed in [Environment and security](./05-env-security.md).

## Option A: cf CLI

```bash
pnpm build
cd apps/self-host
echo "SIGNING_SECRET=of_sec_$(openssl rand -hex 32)" > .env.production   # git-ignored; keep a copy
npx cf deploy --mode production --secrets-file .env.production
```

Always pass `--mode production`. Other modes deploy `openfiliate-selfhost-dev`, which uses a built-in development secret and must never be public.

## Option B: Wrangler

Run these from the repository root.

1. Create the resources:

   ```bash
   npx wrangler d1 create openfiliate-db
   npx wrangler kv namespace create CACHE_KV
   npx wrangler r2 bucket create openfiliate-assets
   npx wrangler queues create openfiliate-selfhost-events
   npx wrangler queues create openfiliate-selfhost-events-dlq
   ```

2. Paste the printed D1 `database_id` and KV `id` into `wrangler.jsonc`.
3. Set the signing secret (Wrangler prompts for the value):

   ```bash
   npx wrangler secret put SIGNING_SECRET
   ```

4. Build, apply the D1 migrations and deploy:

   ```bash
   pnpm run deploy:button
   ```

   This runs `pnpm build && npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`.

## Use your own domain

Put the Worker on a subdomain of your main site (for example `affiliates.example.com`). First-party cookies last longer under Safari ITP and Firefox ETP, and ad blockers are less likely to interfere.

1. In the Cloudflare dashboard, open the Worker, then **Settings → Domains & Routes**, and add a custom domain on a zone you own. (With Wrangler you can instead add a `routes` entry with `"custom_domain": true` to `wrangler.jsonc`.)
2. Set `OF_PUBLIC_ORIGIN` to that address and redeploy, so emails link to it.
3. Point SDKs and webhooks at the new address ([SDKs and webhooks](./06-webhooks-sdks.md)).

## Next

- [Create the first owner](./01-quickstart.md#4-create-the-first-owner)
- [Environment and security](./05-env-security.md)
