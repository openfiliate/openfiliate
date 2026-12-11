---
title: "Production Deployment on Cloudflare (`cf` CLI & `wrangler.jsonc`)"
edition: "open-source-self-hosted"
category: "Deployment & Hardening"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/cloudflare-deploy"
markdown_url: "https://docs.openfiliate.com/oss/cloudflare-deploy.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Production Deployment on Cloudflare (`cf` CLI & `wrangler.jsonc`)

> Step-by-step production deployment using either `cloudflare.config.ts` (`cf deploy`) or `wrangler.jsonc` (`wrangler deploy`), including D1, R2, Queues, Workflows, and custom domains.

## Required & Optional Cloudflare Bindings

OpenFiliate `SelfHostEnv` (`apps/self-host/src/index.ts`) supports progressive enhancement: core attribution, portal, console, and ledger work with just `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO`, and `SIGNING_SECRET`, while Queues, Workflows, KV, and R2 unlock background automation and creative asset hosting:

| Binding | Type | Required? | Purpose |
| --- | --- | --- | --- |
| `DB` | D1 Database | Required | Primary relational store for programs, affiliates, clicks, conversions, tax profiles, and ledger projections. |
| `LEDGER_DO` / `COUPON_DO` / `LIVE_DO` | SQLite Durable Objects | Required | Serialized double-entry accounting, atomic coupon quota caps, and live SSE/WebSocket broadcasts. |
| `ASSETS` | Workers Static Assets | Recommended | Serves the compiled React 19 SPA (`/app`, `/portal`, `/docs`); falls back cleanly to SSR HTML if unbound. |
| `MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF` | Cloudflare Workflows | Recommended | Durable multi-step execution for hold-window maturation, payout exports, partner onboarding, and webhook retries. |
| `EVENTS_QUEUE` | Cloudflare Queue | Optional | Asynchronous click/webhook ingestion buffer with dead-letter queue (`*-dlq`) protection. |
| `ASSETS_R2` & `CACHE_KV` | R2 Bucket & KV | Optional | Media kit creative storage and low-latency short-link / config edge caching. |

## Deploying & Attaching a First-Party Custom Domain

To maximize Safari ITP / Firefox ETP cookie longevity and prevent ad-blocker interference, bind your self-hosted Worker to a subdomain on your own primary zone (for example, `affiliates.yourdomain.com` or `partners.yourdomain.com`):

### Option A: Official cf CLI (`deploy-cf.sh`)

```bash
# Build workspace packages & SPA assets
pnpm install && pnpm build

# Deploy apps/self-host using cloudflare.config.ts (auto-provisions D1, R2, KV, Queue & Workflows!)
cd apps/self-host
# Keep the secret in a git-ignored file (never typed on the command line)
echo "SIGNING_SECRET=of_sec_$(openssl rand -hex 32)" > .env.production
npx cf deploy --mode production --secrets-file .env.production
```

### Option B: Wrangler v4 (`deploy-wrangler.sh`)

```bash
# 1. Provision D1, R2, KV & Queues
npx wrangler d1 create openfiliate-db
npx wrangler r2 bucket create openfiliate-assets
npx wrangler queues create openfiliate-selfhost-events
npx wrangler queues create openfiliate-selfhost-events-dlq

# 2. Update database_id & kv id in wrangler.jsonc, set secret, and deploy
npx wrangler secret put SIGNING_SECRET
pnpm build && npx wrangler deploy
```
