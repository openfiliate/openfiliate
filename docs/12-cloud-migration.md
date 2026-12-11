---
title: "Lossless Portability Between Self-Hosted OSS & OpenFiliate Cloud"
edition: "open-source-self-hosted"
category: "Development, Security & Migration"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/cloud-migration"
markdown_url: "https://docs.openfiliate.com/oss/cloud-migration.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Lossless Portability Between Self-Hosted OSS & OpenFiliate Cloud

> Move from Self-Hosted OSS to OpenFiliate Cloud (or export out) in minutes using SHA-256 verified bundles with zero broken referral links or lost creator balances.

## 2-Command Verified Migration via `create-openfiliate`

If your team starts on Self-Hosted OSS and later wants Consolidated Single-Invoice Payouts, 1-Click OAuth apps, or the Creator Marketplace, migrate losslessly without changing a single creator's `referral_handle` or promo `code`:

- **Security Boundary Preserved on Import**: OpenFiliate Cloud verifies the bundle's `checksum`, imports programs, affiliates, referral slugs, coupon codes, and ledger opening balances idempotently, and intentionally strips raw `password_hash` fields so imported affiliate records can never hijack global Creator Passports.
- **Zero Link Downtime**: Point your custom tracking/short-link CNAME (`affiliates.yourdomain.com` -> `cname.openfiliate.com`) after verifying the imported workspace in Sandbox/Live mode.

### Export Self-Hosted -> Import Cloud (`migrate-to-cloud.sh`)

```bash
# 1. Export signed snapshot (SHA-256 checksum verified) from your self-hosted Worker
npx create-@openfiliate/cli@latest export \
  --url https://affiliates.yourdomain.com \
  --token of_sk_live_your_selfhost_owner_key \
  --out ./openfiliate-oss-snapshot.json

# 2. Import idempotently into your OpenFiliate Cloud workspace
npx create-@openfiliate/cli@latest import-cloud \
  --url https://app.openfiliate.com \
  --org org_your_cloud_workspace \
  --token of_sk_live_your_cloud_owner_key \
  --in ./openfiliate-oss-snapshot.json
```
