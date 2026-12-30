# Security Policy

OpenFiliate processes partner attribution, cryptographic webhook verification, tax identity vaults, and double-entry financial ledgers. We take security disclosures seriously and appreciate responsible reporting from researchers and self-hosted operators.

## Supported Versions

| Component | Supported version |
| --- | --- |
| Self-hosted engine (`packages/*`, `apps/self-host`) | The `main` branch (and the latest release, once releases are tagged) |
| Client and server SDKs (`sdks/*`) | The latest version in `main` |
| `@openfiliate/cli` | The latest version on npm |

Fixes land on `main`. Upgrade by following [docs/09-backups-upgrades.md](./docs/09-backups-upgrades.md).

## Reporting a Vulnerability (Private Disclosure Only)

**Please do NOT open public GitHub Issues or Discussions for suspected security vulnerabilities.**

Email **[security@openfiliate.com](mailto:security@openfiliate.com)** with:
1. Affected package or route (e.g., `@openfiliate/api-engine`, `ProgramLedgerDO`, webhook parser, or SDK).
2. Reproduction steps, proof-of-concept request/payload, and prerequisites (unauthenticated vs. scoped API key vs. merchant session).
3. Impact assessment (authentication bypass, SSRF, webhook signature forgery, SQL/XSS injection, or double-entry ledger imbalance).

### Response SLA
- **Initial acknowledgment**: Within **24 hours**.
- **Triage & severity confirmation**: Within **72 hours**.
- **Coordinated patch & advisory**: Critical financial or authentication issues are patched and released with migration notes prior to public disclosure.

## Mandatory Self-Hosted Security Hardening

If you operate OpenFiliate Self-Hosted in production, verify all controls in [docs/05-env-security.md](./docs/05-env-security.md):
- Set a unique 256-bit+ `SIGNING_SECRET` (`cf deploy --secrets-file` or `wrangler secret put SIGNING_SECRET`); never leave `.dev.vars.example` placeholders in production, and never set `OF_LOCAL_DEV` on a public deployment.
- Serve exclusively over HTTPS behind Cloudflare TLS 1.2+ with WAF rate limiting on `/api/auth/*`, `/portal/api/auth/*`, and `/v1/sdk/coupons/redeem`.
- Issue least-privilege `of_sk_live_...` RBAC keys (`conversions:write`, `ledger:read`, etc.) rather than wildcard tokens.
- Configure `whsec_...` secrets and `oidc:<service-account>` verification on all inbound billing and mobile store webhook endpoints.
- Set a separate `DATA_ENCRYPTION_KEY` (and keep a copy). To rotate it, move the old value to `DATA_ENCRYPTION_KEY_PREVIOUS` and set a new one; the hourly job re-encrypts stored values, then remove the old one.

## Incident Response (Project Maintainers)

When a vulnerability in this code is reported or found, the maintainers:
1. **Triage** it and assign a severity (critical: data, secrets or money exposed or at risk; high: exploitable without evidence of exposure; low: limited impact).
2. **Fix** it on `main` with a regression test and publish a patched release.
3. **Notify** operators through a GitHub security advisory with upgrade steps and, where relevant, which secrets to rotate.
4. **Review** the cause and record what changed to prevent a repeat.

Self-hosted operators run their own deployment and are responsible for their own incident response, backups and breach notifications to their users. Useful controls built into the engine: secret rotation (above), revoking API keys and OAuth grants from the console, pausing integrations and webhook endpoints, and per-workspace audit logs.

The hosted service, OpenFiliate Cloud, has its own incident response, data loss prevention and retention policy, summarized at <https://openfiliate.com/trust>.

## Data Retention Built Into the Engine

The scheduled (hourly) job in `apps/self-host/src/index.ts` deletes the following automatically:

| Data | Kept for | Where |
| --- | --- | --- |
| API request logs | 30 days | `packages/api-engine/src/service.ts` `pruneApiRequestLogs` |
| Sample payloads captured by no-code webhook sources | 7 days (body cleared; the delivery log keeps the latest 200 entries per source) | `packages/api-engine/src/webhook-source-routes.ts` `SAMPLE_RETENTION_MS`, `runDataRetentionSweep` in `service.ts` |
| Archived raw provider webhooks (only when an `ASSETS_R2` bucket is bound) | 30 days | `runDataRetentionSweep` in `service.ts` |
| Clicks nobody bought through | 13 months by default (3–25 per program) | `pruneOldClicks` in `service.ts` |
| Partner postback delivery log | 30 days | `runDataRetentionSweep` in `service.ts` |
| Live activity feed events | 24 hours (stream replay buffer: 5 minutes) | `packages/durable-objects/src/live-stream.do.ts`, `packages/core/src/event-stream.ts` |

Erasing a customer (`POST /v1/customers/:id/gdpr-erase` and the console) also redacts the customer's id in coupon redemptions and in ledger memos (the ledger Durable Object and its database projection); amounts are kept so the ledger stays balanced. The engine has no workspace-deletion endpoint. The Durable Objects (`ProgramLedgerDO`, `CouponCoordinatorDO`, `LiveStreamDO`) each expose a `purgeOrg()` RPC that wipes the object's whole storage and alarm (`packages/durable-objects/src/storage-purge.ts`), which is what OpenFiliate Cloud calls when a workspace is deleted.

Everything else (partners, customers, sales, commissions, payouts, email log, audit log) is kept until you delete it. Emails that carry a sign-in or other one-time link are logged without their body, and referral clicks store only a keyed hash of the visitor's network address. Backups depend on your own database setup (for Cloudflare D1, Time Travel point-in-time recovery).
