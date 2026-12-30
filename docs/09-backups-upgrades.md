---
title: "Backups and Upgrades"
edition: "open-source-self-hosted"
category: "Day-2 Ops, Payouts & AI"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/backups-upgrades"
markdown_url: "https://docs.openfiliate.com/oss/backups-upgrades.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Backups and Upgrades

> **What you'll do:** back up your instance in two ways, upgrade it safely, and confirm the ledger still balances.
> **You need:** Wrangler signed in to your Cloudflare account, a clone of this repository, and an owner secret key.

The examples use the D1 database name `openfiliate-db` from the deploy configs. Replace it if you renamed it.

## Back up

Keep two kinds of backup: a database-level one for point-in-time recovery, and a portable application-level snapshot.

### D1 export and Time Travel

```bash
# Full SQL dump of the D1 database
npx wrangler d1 export openfiliate-db --remote --output=./backups/openfiliate-$(date +%F).sql

# Find the bookmark for a point in time (within D1 Time Travel's retention window)
npx wrangler d1 time-travel info openfiliate-db --timestamp="2026-12-01T00:00:00Z"

# Restore the database to that point
npx wrangler d1 time-travel restore openfiliate-db --timestamp="2026-12-01T00:00:00Z"
```

Check Cloudflare's D1 docs for the Time Travel retention period on your plan. Durable Object storage (the ledger) is not part of the D1 export; the ledger's postings are projected into D1, and the snapshot below includes balances.

### Portable JSON snapshot

The bootstrap CLI in `cli/create-openfiliate` exports programs, partners, coupons, sales and balances with a SHA-256 checksum. Run it from your clone; the key is read from the environment so it stays out of shell history and the process list:

```bash
export OPENFILIATE_TOKEN=of_sk_live_your_owner_key   # or load it from your secret manager
node cli/create-openfiliate/src/cli.mjs export \
  --url https://affiliates.example.com \
  --out ./backups/snapshot-$(date +%F).json
```

The file holds partners' personal data and balances, but not full payout details, tax IDs or secrets. It is written with owner-only permissions (`0600`), so store it like any other secret backup. It can be imported into OpenFiliate Cloud; a self-hosted instance has no import, so it can't restore a ledger from this file. The same file is used to [move to OpenFiliate Cloud](./12-cloud-migration.md).

## Upgrade

Schema changes in `@openfiliate/db` are additive and idempotent (`CREATE TABLE IF NOT EXISTS` plus guarded `ALTER TABLE ... ADD COLUMN`), and they run on startup. Durable Objects keep their SQLite state across deployments.

1. Take both backups above.
2. Update your clone and run the checks:

   ```bash
   git pull origin main
   pnpm install
   pnpm typecheck
   pnpm test
   ```

3. Don't delete or rename existing entries under `migrations` (`new_sqlite_classes`) in `wrangler.jsonc`. Add a new migration tag only when a change introduces a new Durable Object class.
4. Deploy the same way you did the first time: `npx cf deploy --mode production --secrets-file .env.production` from `apps/self-host`, or `pnpm run deploy:button` with Wrangler (which also applies the numbered SQL migrations in `packages/db/migrations`).
5. Audit the ledger of each program with `GET /v1/programs/<programId>/ledger/audit`, or the MCP tool `audit_program_ledger`.

## Next

- [Moving to or from Cloud](./12-cloud-migration.md)
- [SECURITY.md](../SECURITY.md#data-retention-built-into-the-engine): what the engine deletes automatically.
