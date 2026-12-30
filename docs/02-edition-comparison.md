---
title: "Self-Hosted vs Cloud: Features and Licensing"
edition: "open-source-self-hosted"
category: "Open-Source & Architecture"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/edition-comparison"
markdown_url: "https://docs.openfiliate.com/oss/edition-comparison.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Self-Hosted vs Cloud: Features and Licensing

> **What this covers:** what the self-hosted edition includes compared with OpenFiliate Cloud, and what the licenses allow.

**Choose self-hosted** when every database row and ledger entry must live in your own Cloudflare account. **Choose [OpenFiliate Cloud](https://openfiliate.com)** when you want the Stripe and Shopify apps, single-invoice payouts, managed custom domains and no maintenance.

## Feature comparison

Attribution, fraud protection and the double-entry ledger are the same in both editions. The differences come from running one workspace yourself versus a managed multi-tenant service.

| Capability | Self-hosted (this repo) | OpenFiliate Cloud |
| --- | --- | --- |
| First-party web tracking (`of.js`) and Safari ITP cookie middleware | Included, unlimited clicks | Included, no click fees |
| Web and mobile promo codes (StoreKit 2, Play Billing, RevenueCat) | Included | Included |
| Double-entry ledger (`ProgramLedgerDO`) and atomic coupon limits | Included | Included |
| Client SDKs (`sdks/`) | Same SDKs; set `baseUrl` to your instance | Same SDKs |
| MCP server (`/v1/mcp`), OpenAPI 3.1, `llms.txt` | Included on your own domain; API-key auth | Included, plus OAuth sign-in |
| Tax forms (W-9, W-8BEN, DAC7) and 1099-NEC export | Included | Included on Growth and above |
| Partner payouts | Your own Stripe Connect / Wise / PayPal / USDC keys, or CSV export | Same at no fee, plus optional single-invoice payouts on paid plans |
| Billing and app integrations | Signed webhooks and API keys | Also the Stripe app, the Shopify app and the WordPress plugin, connected from the console (the WordPress plugin is on WordPress.org; the Stripe and Shopify store listings are in review) |
| Custom domains | Configure routes on your own Cloudflare zone | Managed CNAME setup and custom email sender domains (plan-dependent) |
| Partner marketplace | One partner portal (`/portal`) per deployment | Cross-brand creator profile and public marketplace |
| Backups, upgrades, uptime | You run them (D1 Time Travel, redeploys) | Managed, with an uptime target |

Cloud plan limits and fees are listed at <https://openfiliate.com/pricing>.

## Licensing

The authoritative texts are [LICENSE](../LICENSE) and [sdks/LICENSE](../sdks/LICENSE). In summary:

**Server code** (`packages/*`, `apps/self-host` and everything else outside `sdks/` and `cli/openfiliate/`) is under the standard, unmodified Elastic License 2.0 (ELv2). You may use, copy, modify, distribute and self-host it freely; you may not provide it to others as a hosted or managed service that gives them access to a substantial set of its features, circumvent its license-key functionality, or remove its licensing or copyright notices.

**SDKs** (everything in `sdks/`): the MIT License. That covers the 13 SDKs and the tracking script; each package directory includes a copy of the license, so you can bundle them in any web, mobile or backend app.

**Trademarks:** neither license grants rights to the OpenFiliate name or logos.
