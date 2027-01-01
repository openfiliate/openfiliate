<!-- openfiliate:start (managed by `openfiliate init`; edit outside these markers, or re-run init to update) -->
## OpenFiliate (affiliate and referral tracking)

This project uses OpenFiliate for partner links, promo codes and commissions.
API: {{API_URL}} · Docs for agents: {{DOCS_URL}}/llms.txt · Developer quickstart: {{DOCS_URL}}/developer-quickstart.md

Rules for coding agents:
- Sign in with `npx @openfiliate/cli@latest login` (on a machine without a browser it shows a page and a code for the
  person to approve; relay them). Never ask the person to paste a key into the chat. No account yet:
  `npx @openfiliate/cli@latest sandbox create` gives a test workspace; relay its claim link so the person can keep it.
- Work in test mode. Use test keys (`of_pk_test_…`, `of_sk_test_…`); switch to live keys only when a person asks.
- Never put a secret key (`of_sk_…`) or webhook secret (`whsec_…`) in client code, public env vars
  (`NEXT_PUBLIC_*`, `VITE_*`, `PUBLIC_*`), the repository, logs or chat. Read them from the server environment:
  `OPENFILIATE_SECRET_KEY`, `OPENFILIATE_WEBHOOK_SECRET`, `OPENFILIATE_PROGRAM_ID`.
- Browser and mobile code use only the publishable key (`of_pk_…`).
- Amounts are integer minor units (`4900` = $49.00). Send every sale with an `Idempotency-Key` set to the order or
  invoice id; never derive it from the current time.
- If a payment-provider connector records sales (Stripe, Paddle, Lemon Squeezy, Polar, Shopify, WooCommerce,
  RevenueCat, Adapty, App Store, Google Play), do not also send the same sale from the server.
- Verify `OpenFiliate-Signature` on the raw request body (HMAC-SHA256 of `<t>.<body>`, 300-second window, constant-time
  compare) before parsing a webhook, and ignore repeated event `id`s.
- Errors are `{ "error": { "code", "message", "retryable", "next_step", "doc_url", "request_id" } }`: do what
  `next_step` says, and retry unchanged only when `retryable` is true (all codes: {{DOCS_URL}}/errors.md). Calls made with an OAuth token send `X-OpenFiliate-Env: test` until going live.

Check your work:
- `npx @openfiliate/cli@latest doctor` must pass, but it only finds the code; it can't tell that it works. Before you
  call the integration done, place a test order through the app itself and find its commission in `commissions list`.
- `npx @openfiliate/cli@latest webhooks trigger` sends a signed test event to the webhook endpoint.
- Agent skills: `npx @openfiliate/cli@latest skills install` (openfiliate-quickstart, openfiliate-integrate,
  openfiliate-webhooks-s2s, openfiliate-mobile-iap, openfiliate-revops-mcp, openfiliate-cli).
- MCP server for AI assistants: `npx @openfiliate/cli@latest mcp install` ({{API_URL}}/v1/mcp).
<!-- openfiliate:end -->
