# Where the OpenFiliate pieces go, per stack

Three pieces: the tracking script (every page), a server-side sale (only without a provider connector), and a
webhook receiver (only if the app reacts to OpenFiliate events). Keys come from env vars written by
`npx @openfiliate/cli@latest init`; the publishable key may be public, the secret key never is.

| Stack | Tracking script | Server-side sale | Webhook receiver (raw body!) |
| --- | --- | --- | --- |
| Next.js (App Router) | `<Script src=".../of.js" data-key={process.env.NEXT_PUBLIC_OPENFILIATE_KEY} strategy="afterInteractive" />` in `app/layout.tsx` | Route handler or server action; read `_of_clk`/`_of_cpn` with `cookies()` | `app/api/openfiliate/webhook/route.ts`, `await request.text()` |
| Next.js (Pages Router) | `pages/_document.tsx` `<Head>` | `pages/api/*` | `export const config = { api: { bodyParser: false } }` and read the raw stream |
| React / Vite SPA | `index.html` before `</head>` | Your backend (never the SPA) | Your backend |
| Remix / React Router | `root.tsx` `<head>` | `action` functions | resource route `action`, `await request.text()` |
| Plain HTML / static | Every page before `</head>` | Your backend or the provider connector | Your backend |
| Express | (frontend) | Route handler; `req.cookies._of_clk` with `cookie-parser` | `express.raw({ type: "application/json" })` on that route only |
| Cloudflare Workers / Hono | (frontend) | `fetch` handler | `await c.req.text()` |
| Django / Flask / FastAPI | base template `<head>` | view; `request.COOKIES` / `request.cookies` | `request.body` / `request.get_data()` / `await request.body()` |
| Rails | `app/views/layouts/application.html.erb` | controller; `cookies[:_of_clk]` | `request.raw_post` |
| Laravel | `resources/views/layouts/app.blade.php` | controller; `$request->cookie('_of_clk')` | `$request->getContent()` |

Notes
- Env names `openfiliate init` writes: the publishable key under the framework's public name
  (`NEXT_PUBLIC_OPENFILIATE_KEY`, `VITE_OPENFILIATE_KEY`, `PUBLIC_OPENFILIATE_KEY`, `NUXT_PUBLIC_OPENFILIATE_KEY`,
  `REACT_APP_OPENFILIATE_KEY`, or `OPENFILIATE_PUBLISHABLE_KEY` for server-rendered templates), plus server-only
  `OPENFILIATE_SECRET_KEY`, `OPENFILIATE_PROGRAM_ID`, `OPENFILIATE_WEBHOOK_SECRET` and, self-hosted, `OPENFILIATE_API_URL`.
  Never give the secret key or webhook secret a public prefix.
- The tracking script must load on pricing and checkout pages too, or checkout links are not decorated.
- Payment providers with a connector (Stripe, Paddle, Lemon Squeezy, Polar, Shopify, WooCommerce, RevenueCat,
  Adapty, App Store, Google Play) record sales themselves: do not also send the same sale from your server.
- Server sale body: `programId`, `externalOrderId`, `customerExternalId`, `amountMinor` (integer), `currency`,
  optional `clickId`, `couponCode`, `taxAmountMinor`; header `Idempotency-Key: <order id>`.
