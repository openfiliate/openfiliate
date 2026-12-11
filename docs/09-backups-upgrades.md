---
title: "Day-2 Operations: D1 Time-Travel Backups, Ledger Audits & Safe Upgrades"
edition: "open-source-self-hosted"
category: "Day-2 Ops, Payouts & AI"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/backups-upgrades"
markdown_url: "https://docs.openfiliate.com/oss/backups-upgrades.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Day-2 Operations: D1 Time-Travel Backups, Ledger Audits & Safe Upgrades

> Point-in-time recovery with Cloudflare D1 Time Travel, cryptographic JSON bundle snapshots, ledger invariant audits, and zero-downtime Worker upgrades.

## Automated D1 Time Travel & Portable Checksum Snapshots

Financial attribution data requires two complementary backup layers: infrastructure-level SQLite point-in-time recovery and portable application-level snapshots:

### D1 SQL Dump & Time Travel (`backup-d1.sh`)

```bash
# Export full SQLite SQL dump of your self-hosted D1 database
npx wrangler d1 export openfiliate-db --remote --output=./backups/openfiliate-$(date +%F).sql

# Inspect or restore to any minute within the last 30 days via D1 Time Travel
npx wrangler d1 time-travel info openfiliate-db --timestamp="2026-12-01T00:00:00Z"
```

### Portable SHA-256 JSON Bundle (`snapshot-cli.sh`)

```bash
# Export verified JSON bundle (programs, affiliates, coupons, conversions & balances)
npx create-@openfiliate/cli@latest export \
  --url https://affiliates.yourdomain.com \
  --token of_sk_live_your_key \
  --out ./backups/snapshot-$(date +%F).json
```

## Zero-Downtime Upgrade Checklist

OpenFiliate database migrations in `@openfiliate/db` are strictly additive and idempotent (`CREATE TABLE IF NOT EXISTS` + column existence checks), and Durable Object classes preserve their embedded SQLite state across Worker code deployments:

1. Take a portable snapshot (`create-openfiliate export`) and SQL dump (`wrangler d1 export`) before upgrading major/minor versions.
2. Pull the latest release tag (`git fetch --tags && git checkout vX.Y.Z`), then run `pnpm install && pnpm typecheck && pnpm test`.
3. Never delete or rename existing `migrations[].new_sqlite_classes` entries in `wrangler.jsonc` — append a new migration `tag` only if a release note explicitly introduces a new Durable Object class.
4. Deploy via `npx cf deploy --mode production` or `npx wrangler deploy`, then run the MCP `audit_program_ledger` tool (or `GET /v1/programs/:id/ledger/audit`) to confirm `balanced: true` across all programs.
