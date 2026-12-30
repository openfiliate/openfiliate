---
name: openfiliate-integrate
description: Wire OpenFiliate affiliate, referral-link and promo-code attribution into a web app, SaaS billing flow or storefront - the of.js tracking script, Stripe, Shopify, Paddle, Lemon Squeezy, Polar, Clerk or Auth0 connectors, any other payment provider through a signed webhook, and server-side conversions with idempotency. Use when adding affiliate or creator tracking to a Next.js, React or plain HTML site, or connecting a payment provider to OpenFiliate.
license: ELv2
compatibility: Web, Node.js >= 18, Cloudflare Workers, Next.js, Stripe, Shopify
metadata:
  author: openfiliate
  version: "1.3.0"
  docs: "https://docs.openfiliate.com/quickstart.md"
---

# Integrate OpenFiliate Web, SaaS & E-Commerce Attribution

Follow this decision map to wire click, promo-code and conversion attribution without double-counting or leaking secret keys. Starting from zero? Use `openfiliate-quickstart` first.

> SDK packages ready to install: Web, Node.js, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, React Native, Flutter. Without an SDK, use the `of.js` script tag in the browser and call the REST API over HTTPS from your server (`POST https://app.openfiliate.com/v1/conversions` with `Authorization: Bearer $OPENFILIATE_SECRET_KEY`).

## Ground rules (read first)

- **Sign in with the CLI, not pasted keys**: `npx @openfiliate/cli@latest login` opens a browser and signs in to OpenFiliate Cloud with OAuth; nothing is copied into code or chat. Where no browser can open (SSH, containers, a remote agent sandbox) it switches to device sign-in by itself (or pass `--device`): it prints a page and a code, plus one JSON line on stderr (`"status":"action_required"`) — show the user that page and code, and wait while they approve. No account yet? `npx @openfiliate/cli@latest sandbox create` makes a test-only workspace with no sign-up: build against it and give the user the claim link it prints so they can keep it (unclaimed sandboxes are erased after 7 days). `npx @openfiliate/cli@latest doctor` checks the setup. No CLI available? Ask the user to create a **test** secret key under **Settings** → **Developers** and put it in the server's environment as `OPENFILIATE_SECRET_KEY`. Never ask them to paste a key into the conversation.
- **Test mode first**: test keys (`of_pk_test_…`, `of_sk_test_…`) keep data apart from live data and never pay anyone. Switch to live keys only when the user asks.
- **Secret keys stay on the server**: browser and mobile code may use only a publishable key (`of_pk_…`). Never put `of_sk_…` in client code, `NEXT_PUBLIC_*`/`VITE_*` variables, the repo, or logs.
- **Money is integer minor units** (`4900` = $49.00). **Every sale carries an `Idempotency-Key`** (the upstream order or invoice id) so retries never count twice.
- **Verify webhook signatures** on the raw request body before trusting an event (skill `openfiliate-webhooks-s2s`).
- Errors are `{ "error": { "code", "message", "retryable", "next_step", "doc_url", "request_id" } }`: do what `next_step` says (more at `doc_url`), retry unchanged only when `retryable` is true, and quote `request_id` when reporting a problem. Every code: `https://docs.openfiliate.com/errors.md`. Scopes per route: `https://docs.openfiliate.com/scopes.md`. `GET https://app.openfiliate.com/v1/whoami` shows which workspace, mode and scopes a credential has.
- OAuth tokens (CLI, MCP) can reach live data: send `X-OpenFiliate-Env: test` with API calls made under one until the user goes live. Test keys are always test mode.

## 1. Choose the Right Integration Path

| Stack / Billing Provider | Recommended Integration | Key Attribution Bridge | Deep-Dive Reference |
| --- | --- | --- | --- |
| **Next.js / React + Stripe** | `of.js` tracker + Stripe Checkout `metadata.of_click_id` / `metadata.of_coupon_code` + Stripe connector (Console → Integrations) | Passes `window.OpenFiliate.getClickId()` & promo code into the Checkout Session; the connector credits renewals & claws back refunds | `https://docs.openfiliate.com/billing.md` |
| **Shopify Storefront & POS** | Official OpenFiliate Shopify App (Web Pixel + partner codes created as native Shopify discount codes + Admin Order Block + POS Tile) | Web Pixel captures `?via=` & `?promo=` without theme edits; order, refund and cancellation webhooks post net-of-tax/shipping conversions | `https://docs.openfiliate.com/shopify.md` |
| **Paddle / Lemon Squeezy / Polar** | `of.js` tracker + custom checkout data (`of_click_id`, `of_coupon_code`) + provider connector | The provider webhook is verified and deduplicated by event id; the partner is found by click id, promo code, or a linked customer | `https://docs.openfiliate.com/paddle.md`, `https://docs.openfiliate.com/lemonsqueezy.md`, `https://docs.openfiliate.com/polar.md` |
| **Sign-up Before Checkout (Clerk / Auth0 / Custom Auth)** | Clerk & Auth0 connector (save `of_cid` in user metadata), or call `POST https://app.openfiliate.com/v1/leads` `{ programId, externalId, email, clickId }` from your server on sign-up | Links the user to the referring partner before the paid conversion days later | `https://docs.openfiliate.com/clerk-auth0.md` |
| **Custom Server-to-Server Billing** | `POST https://app.openfiliate.com/v1/conversions` with an `Idempotency-Key` (the order or invoice id) | Server-side only, with a `of_sk_*` key or OAuth token | `https://docs.openfiliate.com/server-events.md`, `https://docs.openfiliate.com/sdk-node.md` |
| **Provider without a built-in connector that sends webhooks (Creem, Razorpay, Dodo, Clink, regional gateways)** | No code: Console → Integrations → Custom / other provider → **Connect a provider**, or `POST /v1/webhook-sources` `{ programId, preset, envMode, secret }`. Paste the returned `ingestUrl` (`/v1/ingest/source/<token>`) into the provider's webhook settings, have it send one event, then `GET /v1/webhook-sources/:id/suggestion` → `POST …/preview` → `PATCH …` `{ mapping, status: "active" }`. Put `of_click_id` (`OpenFiliate.getClickId()`) in the checkout metadata, or add `data-of-checkout` to hosted checkout links | The provider's own signature is verified (unsigned providers: credits held for review); the same attribution, renewal, refund and clawback pipeline as built-in providers | `https://docs.openfiliate.com/any-provider.md`, `https://docs.openfiliate.com/creem.md`, `https://docs.openfiliate.com/dodo-payments.md`, `https://docs.openfiliate.com/razorpay.md` |
| **Any Other Provider From Your Server (Gumroad, PayPal, Chargebee, Braintree, in-house billing)** | Read `of("getClickId")` / `of("getCoupon")` in the browser, pass them through checkout metadata, then either `sdk-server` `trackSale()` / `trackRefund()` or a signed **Custom connector** webhook (`POST https://app.openfiliate.com/v1/ingest/custom/<token>`, Standard Webhooks HMAC) | One normalized event (`type` sale/renewal/refund/cancel, `orderId`, `customerId`, `amountMinor`, `currency`, `clickId`, `couponCode`) runs the same attribution, renewal and clawback pipeline as built-in providers | `https://docs.openfiliate.com/server-events.md` |

## 2. Core Implementation Rules (Never Skip)

1. **Public vs. Secret Keys**:
   - Browser / mobile client code may ONLY use a publishable key (`of_pk_live_*` or `of_pk_test_*`).
   - Conversion ingestion (`POST /v1/conversions`), lead binding, and payouts MUST run server-side with `of_sk_*` or an OAuth token.
2. **Minor Integer Currency Units**:
   - Pass all monetary fields (`amountMinor`, `taxAmountMinor`, `storeFeeAmountMinor`) as **integer minor units** (e.g., `4900` for `$49.00` USD; `500` for `¥500` JPY). Never pass floating-point dollars.
3. **Deterministic Idempotency**:
   - Send the upstream order, invoice or event id as the `Idempotency-Key` header (or `externalEventId`), e.g. `in_1Pq...`, so retries never create duplicate commissions. Never build it from the current time.
4. **First-Party CNAME Tracking (Ad-Blocker & ITP Resilience)**:
   - In production, point a first-party subdomain (e.g., `t.yourdomain.com -> cname.openfiliate.com`) so Safari ITP does not cap attribution cookies to 7 days.
5. **Signed Identify When the Browser Binds Customers**:
   - If signup or checkout calls identify from the browser (publishable key), anyone could claim a customer id. Turn on signed identify: `POST https://app.openfiliate.com/v1/programs/{programId}/identify-secret` (needs `developers:write`; the `ofid_*` secret is shown once, keep it server-side), compute `identitySignature` = hex HMAC-SHA256(secret, customer id) on your server, pass it to the page, then `PUT https://app.openfiliate.com/v1/programs/{programId}/identify-settings` `{ "required": true }`.
   - From then on `POST /v1/sdk/customers/identify`, `POST /v1/sdk/leads` and real `POST /v1/sdk/coupons/redeem` calls with a publishable key must include `identitySignature`, or get `401 identity_verification_failed`. Calls made from your server with `of_sk_*` need no signature.

## 3. Minimal End-to-End Wiring Checklist

### Step A — Install the Browser Tracker
```html
<script async src="https://t.openfiliate.com/of.js" data-key="of_pk_test_YOUR_TEST_PUBLISHABLE_KEY"></script>
```

### Step B — Forward Attribution Metadata Into Checkout or Signup
```ts
// Browser: read the saved click id / promo code and send them with the checkout request.
const clickId = typeof window !== "undefined" ? window.OpenFiliate?.getClickId?.() : undefined;
const promoCode = typeof window !== "undefined" ? window.OpenFiliate?.getPromoCode?.() : undefined;

// Server: attach them when creating the Stripe Checkout Session.
const session = await stripe.checkout.sessions.create({
  mode: "subscription",
  line_items: [{ price: priceId, quantity: 1 }],
  metadata: {
    of_click_id: clickId ?? "",
    of_coupon_code: promoCode ?? "",
  },
  success_url: "https://yourdomain.com/welcome",
  cancel_url: "https://yourdomain.com/pricing",
});
```

### Step C — Sign Browser Identify Calls (when signed identify is on)
```ts
// Server (Node): never send the identify secret to the browser.
import crypto from "node:crypto";
const identitySignature = crypto.createHmac("sha256", process.env.OPENFILIATE_IDENTIFY_SECRET!).update(user.id).digest("hex");

// Browser:
of("identify", user.id, { identitySignature });
// or: POST https://t.openfiliate.com/v1/sdk/customers/identify { externalId: user.id, clickId, identitySignature }
```

### Step D — Verify Attribution End-to-End
1. Run in test mode (`of_pk_test_*` / `of_sk_test_*` keys) with a test partner.
2. Visit `https://yourdomain.com/?via=testpartner` and verify the `_of_clk` cookie is set.
3. Trigger a test conversion or a Stripe test-mode checkout and confirm via `GET https://app.openfiliate.com/v1/conversions` (or MCP `search_conversions`) that it is attributed with the right net amount, and the ledger still balances (`audit_program_ledger`).
4. Run `npx @openfiliate/cli@latest doctor` and fix anything it reports before calling the work done.
5. Open the customer's journey (`GET https://app.openfiliate.com/v1/customers/{customerId}/journey`, MCP `get_customer_journey`, or Customers in the console): the click, the sign-up and the sale should appear in order, with the credited step marked.

### Step E — Conversion Paths (optional)
- Name the sign-up step: `of("identify", user.id, { eventName: "Sign up" })` (or `eventName` on `POST /v1/customers`).
- Milestones that matter before a sale (`Onboarding completed`, `Demo booked`): `POST https://app.openfiliate.com/v1/events { customerExternalId, eventName, eventId }` from the server. Use a stable `eventId` so retries count once; never put personal data in names or properties. Milestones never create commissions.
- Keep the tracking script on every page that partners link to: it chains a visitor's clicks (`previousClickId`), so the journey shows every partner who helped, not only the one credited.
- EU, EEA, UK and Swiss visitors: affiliate tracking needs their consent. New programs ask them by default (consent policy `auto`); wire the site's consent banner to `of("consent", "granted")` (or load the script with `data-consent="gcm"` / `"tcf"`). Don't remove or bypass this; check Reports → Tracking health for the EU/UK consent check.

Which browser and server pieces fit the project (hosted checkout, SaaS sign-up, own billing, Next.js, several domains, Safari, promo codes, mobile, B2B, EU consent): `https://docs.openfiliate.com/recipes.md`.

Provider webhook paths and checkout fields: [references/provider-payloads.md](references/provider-payloads.md) (bundled copy) or `https://docs.openfiliate.com/ecommerce-mor.md`.
