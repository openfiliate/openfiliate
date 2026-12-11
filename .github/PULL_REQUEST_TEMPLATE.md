## What and why

<!-- What does this change, and why? Link the issue if there is one. -->

## How it was tested

<!-- Commands you ran and anything you checked by hand. -->

## Checklist

- [ ] `pnpm typecheck` and `pnpm test` pass.
- [ ] New behaviour has a test; a bug fix has a regression test.
- [ ] Money stays in integer minor units (no floating point); ledger postings balance and no balance goes negative.
- [ ] Webhook signatures are verified on the raw body with a constant-time comparison, before parsing.
- [ ] Outbound URLs go through `isSafePublicHttpUrl`.
- [ ] New routes are classified in `tests/fixtures/oss-route-access.json` and documented in OpenAPI.
- [ ] Schema changes have both a numbered migration in `packages/db/migrations/` and the idempotent change in `packages/db/src/schema.ts`.
- [ ] New UI strings exist in all 10 locales.
- [ ] No secrets, personal data or hosting-specific configuration in code, tests or logs.
- [ ] Docs updated if commands, configuration or behaviour changed.

See [AGENTS.md](https://github.com/openfiliate/openfiliate/blob/main/AGENTS.md) and [CONTRIBUTING.md](https://github.com/openfiliate/openfiliate/blob/main/CONTRIBUTING.md) for details. Security issues go to security@openfiliate.com, not a pull request.
