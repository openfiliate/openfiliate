---
title: "Contributing: Invariants and Security Disclosure"
edition: "open-source-self-hosted"
category: "Development, Security & Migration"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/contributing-security"
markdown_url: "https://docs.openfiliate.com/oss/contributing-security.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Contributing: Invariants and Security Disclosure

> **What this covers:** the rules every change must keep, and how to report a vulnerability. Setup and the PR checklist are in [CONTRIBUTING.md](../CONTRIBUTING.md); agents should also read [AGENTS.md](../AGENTS.md).

> **Report vulnerabilities privately.** Never open a public issue for authentication, SSRF, webhook forgery or ledger problems. Email [security@openfiliate.com](mailto:security@openfiliate.com). Details and response times: [SECURITY.md](../SECURITY.md).

## Invariants

Changes to `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations` or `@openfiliate/api-engine` must keep all of these. The test suite checks them and CI runs it on every push and pull request.

1. **Money is integer minor units.** Never use floating-point math for amounts (`4900` means $49.00). Use the helpers in `packages/core/src/money.ts`: `divRoundHalfEven` (banker's rounding), `mulBps` for rates in basis points, and FX rates as integer micros (`resolveFxRateMicros`, `convertCurrencyMinor`).
2. **Ledger postings balance.** Every `ProgramLedgerDO` posting satisfies `SUM(debits) === SUM(credits)` and a payout never takes more than the available balance (a refund after the hold can make `payable` negative).
3. **Webhooks are verified on raw bytes.** Check HMAC / RSA / ECDSA signatures over the exact request body with a constant-time comparison before parsing JSON.
4. **Outbound URLs pass the SSRF guard.** Validate every outbound webhook or callback URL with `isSafePublicHttpUrl` (`packages/core/src/crypto.ts`). It blocks loopback, private (RFC 1918), link-local (including `169.254.169.254`), IPv4-mapped IPv6, NAT64 (`64:ff9b::/96`), Teredo and documentation ranges.
5. **All 10 locales stay in sync.** A UI string added to `en.json` is added to all 10 locale files (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).

## Next

- [Local development and testing](./10-local-dev-testing.md)
- [Architecture](./03-architecture.md#what-is-open-source-and-what-is-hosted-only): where hosting-specific code goes.
