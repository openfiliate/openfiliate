---
name: openfiliate-quickstart
description: Set up OpenFiliate affiliate, referral-link and promo-code tracking in a project from zero - sign in with the openfiliate CLI, detect the stack, add the tracking script, record sales on the server or connect the payment provider, verify webhook signatures, and prove it works in test mode before going live. Use when the user asks to integrate or add OpenFiliate, set up affiliate or referral tracking, or start a partner program in their app.
license: ELv2
compatibility: Any web or mobile stack; Node.js >= 18 for the openfiliate CLI (optional)
metadata:
  author: openfiliate
  version: "1.0.0"
  docs: "https://docs.openfiliate.com/developer-quickstart.md"
---

# Add OpenFiliate to a Project End to End

Five steps: sign in, initialize, track visits, record sales, verify in test mode. Use the `openfiliate` CLI when Node.js is available; every step also has a plain-HTTP fallback. Full walkthrough: `https://docs.openfiliate.com/developer-quickstart.md`.

## Ground rules (read first)

- **Sign in with the CLI, not pasted keys**: `npx @openfiliate/cli@latest login` opens a browser and signs in to OpenFiliate Cloud with OAuth; nothing is copied into code or chat. Where no browser can open (SSH, containers, a remote agent sandbox) it switches to device sign-in by itself (or pass `--device`): it prints a page and a code, plus one JSON line on stderr (`"status":"action_required"`) — show the user that page and code, and wait while they approve. No account yet? `npx @openfiliate/cli@latest sandbox create` makes a test-only workspace with no sign-up: build against it and give the user the claim link it prints so they can keep it (unclaimed sandboxes are erased after 7 days). `npx @openfiliate/cli@latest doctor` checks the setup. No CLI available? Ask the user to create a **test** secret key under **Settings** → **Developers** and put it in the server's environment as `OPENFILIATE_SECRET_KEY`. Never ask them to paste a key into the conversation.
- **Test mode first**: test keys (`of_pk_test_…`, `of_sk_test_…`) keep data apart from live data and never pay anyone. Switch to live keys only when the user asks.
- **Secret keys stay on the server**: browser and mobile code may use only a publishable key (`of_pk_…`). Never put `of_sk_…` in client code, `NEXT_PUBLIC_*`/`VITE_*` variables, the repo, or logs.
- **Money is integer minor units** (`4900` = $49.00). **Every sale carries an `Idempotency-Key`** (the upstream order or invoice id) so retries never count twice.
- **Verify webhook signatures** on the raw request body before trusting an event (skill `openfiliate-webhooks-s2s`).
- Errors are `{ "error": { "code", "message", "retryable", "next_step", "doc_url", "request_id" } }`: do what `next_step` says (more at `doc_url`), retry unchanged only when `retryable` is true, and quote `request_id` when reporting a problem. Every code: `https://docs.openfiliate.com/errors.md`. Scopes per route: `https://docs.openfiliate.com/scopes.md`. `GET https://app.openfiliate.com/v1/whoami` shows which workspace, mode and scopes a credential has.
- OAuth tokens (CLI, MCP) can reach live data: send `X-OpenFiliate-Env: test` with API calls made under one until the user goes live. Test keys are always test mode.

## 1. Sign in and initialize

```bash
npx @openfiliate/cli@latest login     # browser sign-in (OAuth); --device on machines without a browser; credentials stay on this machine, not in the repo
npx @openfiliate/cli@latest init      # web/server framework + payment provider; shows snippets, writes test keys and AGENTS.md notes on approval
npx @openfiliate/cli@latest doctor    # checks credential, mode, program, keys, tracking script and webhooks; exit code 6 = a check failed
```

- `init` detects web and server frameworks and payment providers, not mobile apps: for iOS/Android/React Native/Flutter follow `openfiliate-mobile-iap`. `init --yes --write` also creates helper files; existing env values are never changed.
- `init` must not commit secrets: confirm the env file it wrote (`.env`, `.env.local`) is in `.gitignore`.
- Connected through MCP instead? The `set-up-tracking` prompt / `openfiliate://integration-status` resource returns the program's publishable key, snippets and what is still missing.
- Without the CLI: `GET https://app.openfiliate.com/v1/programs` with `Authorization: Bearer $OPENFILIATE_SECRET_KEY` (test key) lists programs; use the `id` (`prg_…`) as `programId`.

## 2. Detect the stack and pick the path

| Found in the project | Do this | Skill / doc |
| --- | --- | --- |
| Stripe, Paddle, Lemon Squeezy, Polar, Shopify, WooCommerce | Connect the provider in the console (**Integrations**); no server sale code. Pass the click id into checkout metadata | `openfiliate-integrate`, `https://docs.openfiliate.com/billing.md` |
| Any other billing, or your own | Send each sale from the server (step 4) | `https://docs.openfiliate.com/server-events.md` |
| iOS / Android / React Native / Flutter app | Promo codes redeemed in the app + store or RevenueCat webhooks | `openfiliate-mobile-iap` |
| Clerk / Auth0 sign-up before payment | Link the user at sign-up | `https://docs.openfiliate.com/clerk-auth0.md` |
| Code that must react to OpenFiliate events | Signed webhook receiver | `openfiliate-webhooks-s2s` |

## 3. Track visits (web)

Paste before `</head>` on every page, including pricing and checkout (React/Next.js: in the root layout). It saves `?via=<handle>` and `?promo=<CODE>` in first-party cookies (`_of_clk`, `_of_cpn`).

```html
<script async src="https://t.openfiliate.com/of.js" data-key="of_pk_test_YOUR_TEST_PUBLISHABLE_KEY"></script>
```

Read the values in the browser with `window.OpenFiliate.getClickId()` and `window.OpenFiliate.getPromoCode()` and carry them into checkout metadata (`of_click_id`, `of_coupon_code`) or send them to your server.

## 4. Record sales on the server (only when no provider connector does it)

```ts
// Server only. OPENFILIATE_SECRET_KEY is a test key (of_sk_test_…) until the user goes live.
const res = await fetch("https://app.openfiliate.com/v1/conversions", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.OPENFILIATE_SECRET_KEY}`,
    "Content-Type": "application/json",
    "Idempotency-Key": order.id, // same key on every retry
  },
  body: JSON.stringify({
    programId: process.env.OPENFILIATE_PROGRAM_ID,
    externalOrderId: order.id,
    customerExternalId: user.id,
    amountMinor: order.totalMinor, // integer minor units
    currency: "USD",
    clickId: cookies.get("_of_clk") ?? null,
    couponCode: cookies.get("_of_cpn") ?? null,
  }),
});
const result = await res.json();
if (!res.ok) throw new Error(`OpenFiliate ${result.error.code}: ${result.error.message}`);
// result.attributed === false comes with result.reason (for example no_valid_attribution_touchpoint)
```

Refunds: `POST https://app.openfiliate.com/v1/conversions/{id}/refund` (or the provider connector claws back automatically).

## 5. Verify in test mode, then go live

1. `npx @openfiliate/cli@latest doctor` passes.
2. Create a test partner (console in **Test** mode), open the site with `?via=<handle>`, and confirm the `_of_clk` cookie is set.
3. `npx @openfiliate/cli@latest test conversion` runs a click → conversion round trip in test mode and checks the partner was credited. Then make one test purchase through the real checkout (or run step 4 once): `GET https://app.openfiliate.com/v1/conversions` shows it with `attributed: true`; sending it again returns `duplicate: true`.
4. If the project receives OpenFiliate webhooks: `npx @openfiliate/cli@latest webhooks create --url <endpoint> --write-env` registers it and saves the secret, `npx @openfiliate/cli@latest webhooks trigger` has OpenFiliate send a signed test event, and `npx @openfiliate/cli@latest webhooks trigger conversion.created --forward-to localhost:3000/api/openfiliate/webhook` signs a sample locally. To prove bad signatures are refused, forward once with a wrong `--secret whsec_wrong` (or change one byte of a captured body and resend it with curl): the receiver must answer `401`.
5. Go live only when the user asks: swap to live keys in the server's secret store (never in the repo), keep test keys out of production, and add a first-party tracking domain (`https://docs.openfiliate.com/domains.md`).

Report to the user what was added, which files changed, and the `doctor` result.

Per-framework placement (Next.js, React/Vite, Express, Workers, Django/Flask, Rails, Laravel): [references/stacks.md](references/stacks.md) in the bundled skill, or `https://docs.openfiliate.com/web.md` and `https://docs.openfiliate.com/server-events.md`.
