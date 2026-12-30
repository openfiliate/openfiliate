---
title: "Moving Between Self-Hosted and Cloud"
edition: "open-source-self-hosted"
category: "Development, Security & Migration"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/cloud-migration"
markdown_url: "https://docs.openfiliate.com/oss/cloud-migration.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Moving Between Self-Hosted and Cloud

> **What you'll do:** export your self-hosted program into a checksummed bundle and import it into an OpenFiliate Cloud workspace, keeping every partner's referral handle and promo code.
> **You need:** a clone of this repository, an owner secret key for your instance, a Cloud workspace ID (`org_...`) and an owner key for it.

## What carries over

- Programs, partners, referral slugs, coupon codes and ledger opening balances are imported. Importing the same bundle again doesn't duplicate them.
- Cloud verifies the bundle's SHA-256 `checksum` and refuses a bundle that was changed, is larger than 2 MB, or is older than the sales and payouts already in Cloud.
- Partner password hashes are not imported, so an imported record can't take over an existing account; partners sign in again on Cloud.

## Steps

Run the commands from your clone. Keys are read from environment variables so they don't end up in shell history or the process list (`--token` also works but is visible there).

1. Export from your instance:

   ```bash
   export OPENFILIATE_TOKEN=of_sk_live_your_selfhost_owner_key
   node cli/create-openfiliate/src/cli.mjs export \
     --url https://affiliates.example.com \
     --out ./openfiliate-oss-snapshot.json
   ```

2. Import into Cloud. Only `OPENFILIATE_CLOUD_TOKEN` is sent to the Cloud address; your self-hosted key never is.

   ```bash
   export OPENFILIATE_CLOUD_TOKEN=of_sk_live_your_cloud_owner_key
   node cli/create-openfiliate/src/cli.mjs import-cloud \
     --url https://app.openfiliate.com \
     --org org_your_cloud_workspace \
     --in ./openfiliate-oss-snapshot.json
   ```

3. Check the imported workspace in test mode, then live mode.
4. Move your tracking domain: point the CNAME of your tracking or short-link host (for example `affiliates.example.com`) at `cname.openfiliate.com`, and add the domain in the Cloud console. Existing partner links keep working once DNS updates.
5. Update SDK base URLs and billing-provider webhook URLs to the addresses the Cloud console shows.

The snapshot holds partners' personal data and balances, but not full payout details, tax IDs or secrets. Delete it once the import is verified.

## Leaving Cloud

To move a Cloud workspace to a self-hosted instance, contact [support@openfiliate.com](mailto:support@openfiliate.com).

## Next

- [Self-hosted vs Cloud](./02-edition-comparison.md)
- [Backups and upgrades](./09-backups-upgrades.md)
