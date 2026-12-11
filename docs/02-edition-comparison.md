---
title: "Open-Source vs. Cloud Feature Matrix & Licensing (ELv2 + MIT)"
edition: "open-source-self-hosted"
category: "Open-Source & Architecture"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/edition-comparison"
markdown_url: "https://docs.openfiliate.com/oss/edition-comparison.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Open-Source vs. Cloud Feature Matrix & Licensing (ELv2 + MIT)

> Radical transparency on what ships in OpenFiliate Self-Hosted versus OpenFiliate Cloud, plus how ELv2 server licensing and MIT SDK licensing work.

> **INFO — When to Self-Host vs. Use OpenFiliate Cloud:** Choose Self-Hosted when strict data-residency mandates require every D1 row and Durable Object ledger to live inside your own Cloudflare account. Choose OpenFiliate Cloud when you want 1-Click OAuth apps, Consolidated single-invoice payouts, Cloudflare for SaaS custom domains, and zero Day-2 maintenance.

## Side-by-Side Capability Matrix

OpenFiliate never cripples core attribution, fraud protection, or double-entry accounting in the self-hosted edition. Differences reflect single-tenant self-operation versus multi-tenant managed network infrastructure:

| Capability | Open-Source Self-Hosted (`openfiliate`) | OpenFiliate Cloud (`openfiliate.com`) |
| --- | --- | --- |
| First-Party Web Tracking (`of.js` < 4 KB) & Safari ITP Middleware | ✅ Included (unlimited clicks) | ✅ Included ($0 click overages) |
| Web & Mobile Creator Promo Codes (`StoreKit 2`, `Play Billing`, `RevenueCat`) | ✅ Included (15%/30% net store-fee math) | ✅ Included |
| Serialized Double-Entry Ledger (`ProgramLedgerDO`) & Atomic Coupon Caps | ✅ Included | ✅ Included (isolated tenant cells) |
| 14 Official Polyglot SDKs (TS, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter) | ✅ MIT-licensed (identical `baseUrl` override) | ✅ MIT-licensed |
| Remote MCP v2.2 (`/v1/mcp`), OpenAPI 3.1 & `llms.txt` | ✅ Included on your own domain | ✅ Included + Hosted OAuth 2.1 DCR |
| W-9 / W-8BEN / DAC7 AES-256-GCM Tax Vault & 1099-NEC Exports | ✅ Included | ✅ Growth plan and above + Cross-Brand Reuse |
| Partner Payouts | BYOK Direct APIs (Stripe/Wise/PayPal/USDC) + Mass-Pay CSVs | BYOK Direct ($0 fee on every plan) + Consolidated Single-Invoice Payouts on Growth, Scale and Enterprise (2.5% / 2% / 1.5% per payout, min $2.50, max $50) |
| Billing & RevOps Integrations | Signed Webhooks (`whsec_...`) & API Keys | 16 Official 1-Click OAuth Apps (Stripe App, Shopify, Slack, Discord, Raycast…) |
| Custom Domains & White-Label SSL | Configure on your own Cloudflare Zone / Worker Routes | Automated Cloudflare for SaaS CNAME (3 domains on Growth, unlimited on Scale and Enterprise) + Custom SPF/DKIM Sender Domains (Scale and Enterprise) |
| Creator Passport & Public Partner Marketplace | Single-brand `/portal` per deployment | Cross-brand Creator Passport (`/passport`) & Verified EPC Marketplace (listing on Growth and above) |
| Backups, Upgrades & SLA | Self-managed via Wrangler D1 Time-Travel | Managed zero-downtime upgrades; 99.9% uptime target (99.95% on Scale, 99.99% in Enterprise contracts) |

## ELv2 Server License & MIT Client SDK Exception

The OpenFiliate server engine (`packages/*` and `apps/self-host`) is licensed under the **Elastic License 2.0 (ELv2)**:

- **Permitted (100% Free Royalty-Free Use)**: Deploying, modifying, and running OpenFiliate internally to power affiliate, creator, and referral programs for **your own company's products, apps, and storefronts**.
- **Not Permitted**: Offering OpenFiliate (or a derivative fork) to third parties as a hosted SaaS, managed multi-tenant affiliate platform, or commercial affiliate network.
- **MIT Exception for All 14 SDKs (`sdks/*`)**: Every client and server integration SDK under `sdks/` (`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, and Flutter) is **MIT-licensed** so you can bundle and ship them inside proprietary commercial apps without restriction.
