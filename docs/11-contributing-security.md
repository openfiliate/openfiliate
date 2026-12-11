---
title: "Contributing Guide, Ledger Invariants & Security Disclosure (`SECURITY.md`)"
edition: "open-source-self-hosted"
category: "Development, Security & Migration"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/contributing-security"
markdown_url: "https://docs.openfiliate.com/oss/contributing-security.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Contributing Guide, Ledger Invariants & Security Disclosure (`SECURITY.md`)

> Engineering standards for pull requests, non-negotiable financial and cryptographic invariants, and responsible vulnerability disclosure.

> **WARNING — Responsible Security Disclosure:** Never open public GitHub Issues for authentication, SSRF, webhook-forgery, or ledger-accounting vulnerabilities. Report security findings privately to security@openfiliate.com (acknowledged within 24 hours).

## Non-Negotiable Financial & Security Invariants for Contributors

Every pull request touching `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations`, or `@openfiliate/api-engine` must preserve five invariants verified in CI:

- **Integer Minor Units Only**: Never use IEEE-754 floating-point math for currency; use `roundHalfToEven` Banker's rounding and `fxRateMicros` integer scaling.
- **Balanced Double-Entry Postings**: Every `ProgramLedgerDO` transaction must satisfy `SUM(debits) === SUM(credits)` and never drive `pending`, `payable`, or `locked` sub-balances below zero.
- **Raw-Byte Constant-Time Webhook Verification**: Always verify HMAC/RSA/ECDSA signatures over exact `request.arrayBuffer()` bytes using constant-time digest comparison before parsing JSON.
- **RFC 6890 SSRF Protection**: Outbound webhook deliveries must validate URLs through `isSafePublicHttpUrl` (blocking loopback, RFC 1918, link-local `169.254.169.254`, IPv4-mapped IPv6, NAT64 `64:ff9b::/96`, and Teredo).
- **10-Locale Key Parity**: Any UI string added to `en.json` must be added across all 10 locale catalogs (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).
