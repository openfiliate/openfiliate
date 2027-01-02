import type { DocGuideEntry } from "./docs-catalog.js";
import { SDK_CALLOUTS } from "./docs-callouts.js";

/**
 * Recipes: which browser and server pieces to combine for each kind of setup, with copy-paste code.
 * Every call here is checked against its source: the tracking script (sdks/tracking-script/src/of.ts),
 * the SDKs (sdks/sdk-server, sdks/sdk-python, sdks/sdk-mobile) and the API routes (packages/api-engine).
 * Translations come from scripts/docs-i18n (core set), like every other article.
 */
export const RECIPES_GUIDE = {
  id: "recipes",
  aliases: ["use-cases", "cookbook", "integration-recipes", "tracking-recipes", "client-server"],
  category: "sdks",
  categoryLabel: "SDKs",
  title: "Recipes: Client and Server Tracking by Use Case",
  shortTitle: "Recipes by use case",
  summary:
    "Which browser pieces (script tag, web or mobile SDK) and server pieces (REST API or a server SDK) to combine for your setup, with copy-paste code for hosted checkouts, SaaS sign-ups, your own billing, single-page apps, several domains, Safari, promo codes, mobile apps, B2B sales and EU consent.",
  readingMinutes: 12,
  surfaces: ["cloud", "oss"],
  callouts: [
    ...SDK_CALLOUTS,
    {
      kind: "security",
      title: "Two kinds of keys",
      body: "The publishable key (`of_pk_…`) goes in web pages and apps. The secret key (`of_sk_…`) stays on your server, in an environment variable such as `OPENFILIATE_SECRET_KEY`; never put it in browser code or in a variable your framework sends to the browser (such as `NEXT_PUBLIC_…`). Use test keys (`of_pk_test_…`, `of_sk_test_…`) until everything works.",
    },
  ],
  sections: [
    {
      id: "choose",
      heading: "Pick your recipe",
      paragraphs: [
        "Most setups need one browser piece, which remembers the partner link or promo code, and at most one server piece, which tells OpenFiliate about sign-ups and sales that no connected provider reports. Find your setup below, then follow its recipe. Several can apply at once: for example a Next.js SaaS app with Stripe and visitors in the EU uses the sign-up, Next.js and consent recipes together.",
        "Every recipe starts with what works today: the script tag and plain REST calls (`curl` or `fetch`). SDK examples do the same with typed calls. In the examples, replace `{{PROGRAM_ID}}` with your program's ID (`prg_…`, from `GET /v1/programs`). Amounts are in minor units: `4900` is $49.00.",
      ],
      table: {
        headers: ["Your setup", "Browser", "Server", "Guide"],
        rows: [
          ["Hosted checkout: Stripe Payment Links or Checkout, Lemon Squeezy, Polar, Paddle, Shopify", "Script tag", "Nothing: the connected provider reports sales", "[Stripe](guide:billing), [Payment providers](guide:ecommerce-mor)"],
          ["SaaS: people sign up first and pay later through a connected provider", "Script tag and `of(\"identify\")` at sign-up", "Or `POST /v1/customers` at sign-up", "[Website tracking](guide:web), [Clerk & Auth0](guide:clerk-auth0)"],
          ["Your own checkout or billing", "Script tag (or a `data-of-track` form)", "`POST /v1/conversions` and `POST /v1/refunds`", "[Report sales from your server](guide:server-events)"],
          ["Single-page app or Next.js", "Script tag in the root layout", "Route handler or server action that calls the API", "[Web SDK](guide:sdk-web), [Node.js SDK](guide:sdk-node)"],
          ["Marketing site and app on different domains", "Script tag on both; `of_cid` on links between domains", "As in your billing recipe", "[Website tracking](guide:web)"],
          ["Safari, or a server-rendered site", "Script tag", "`withTrackingCookie` middleware or a tracking subdomain", "[Safari ITP](guide:itp-middleware), [Custom domains](guide:domains)"],
          ["Promo codes without links (podcasts, videos)", "Promo box or `of(\"coupon\", code)`", "`couponCode` on the sale, if your server reports sales", "[Website promo codes](guide:web-coupons)"],
          ["Mobile app", "Code field and `POST /v1/sdk/coupons/redeem`", "Store, RevenueCat or Adapty webhooks", "[Mobile apps](guide:mobile)"],
          ["Server-only or B2B (invoices, sales-led deals)", "None", "`POST /v1/customers` with `affiliateId`, then `POST /v1/conversions`", "[Deals](guide:deals), [API reference](guide:api-reference)"],
          ["Visitors in the EU, EEA, UK or Switzerland", "`of(\"consent\", \"granted\")` or `data-consent`", "Nothing", "[Website tracking](guide:web)"],
          ["Journeys, milestones and webhooks", "`eventName` on identify", "`POST /v1/events`; a webhook endpoint", "[Webhooks](guide:webhooks)"],
        ],
      },
    },
    {
      id: "hosted-checkout",
      heading: "Hosted checkout (Stripe, Lemon Squeezy, Polar, Paddle, Shopify)",
      paragraphs: [
        "Use this when customers pay on a checkout page hosted by your payment provider, and that provider is connected to OpenFiliate. You don't write server code: the provider's webhooks report sales, renewals and refunds.",
        "**Check:** open your site with `?via=` and a test partner's handle, pay in the provider's test mode, and the sale appears under **Orders** in test mode. Provider details: [Stripe](guide:billing), [Shopify](guide:shopify), [Paddle](guide:paddle), [Lemon Squeezy](guide:lemonsqueezy), [Polar](guide:polar).",
      ],
      steps: [
        "Paste the script tag just before `</head>` on every page, including pricing and checkout pages.",
        "Connect the provider under **Integrations** (self-hosted: **Settings** → **Developers**).",
        "Links and buttons need nothing else. The script adds the click id and promo code to Stripe Payment Links (`client_reference_id`, `prefilled_promo_code`) and `<stripe-pricing-table>`, Lemon Squeezy `checkout/buy` links, Polar links (and any link with `data-of-checkout`), Paddle.js buttons (`[data-paddle-product]`, `.paddle_button`) and Shopify checkout links (`.myshopify.com`, or any link with `data-of-shopify-checkout`).",
        "If your server creates the checkout, pass the values yourself. Stripe Checkout Sessions: put the `_of_clk` and `_of_cpn` cookie values in `metadata` and `subscription_data.metadata` as `of_click_id` and `of_coupon_code`, plus your user id as `customer_external_id`. Paddle.js in code: `customData.of_click_id`. Lemon Squeezy API: `checkout_data.custom.of_click_id`. Polar API: `of_click_id` in the checkout `metadata`.",
      ],
      codeTabs: [
        {
          lang: "html",
          label: "Script tag",
          filename: "index.html",
          code: `<script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}"></script>`,
        },
        {
          lang: "typescript",
          label: "Stripe Checkout Session (Node.js)",
          filename: "create-checkout.ts",
          code: `import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

function readCookie(request: Request, name: string): string {
  const match = (request.headers.get("cookie") ?? "").match(new RegExp(\`(?:^|; )\${name}=([^;]*)\`));
  return match ? decodeURIComponent(match[1]!) : "";
}

export async function createCheckout(request: Request, userId: string) {
  const ofMetadata = {
    of_click_id: readCookie(request, "_of_clk"),
    of_coupon_code: readCookie(request, "_of_cpn"),
    customer_external_id: userId,
  };
  return stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: "price_pro_monthly", quantity: 1 }],
    allow_promotion_codes: true,
    metadata: ofMetadata,
    subscription_data: { metadata: ofMetadata },
    success_url: "https://yourbrand.com/app?checkout=success",
    cancel_url: "https://yourbrand.com/pricing",
  });
}`,
        },
        {
          lang: "javascript",
          label: "Paddle.js opened in code",
          filename: "pricing.js",
          code: `Paddle.Checkout.open({
  items: [{ priceId: "pri_…", quantity: 1 }],
  customData: { of_click_id: window.OpenFiliate?.getClickId() ?? "" },
});`,
        },
      ],
    },
    {
      id: "saas-signup",
      heading: "SaaS: sign up first, pay later through a connected provider",
      paragraphs: [
        "Use this when people create an account (free plan or trial) and pay days or weeks later, maybe on another device, through Stripe, Paddle, Lemon Squeezy, Polar or another connected provider. Linking the account at sign-up keeps the partner's credit after the cookie is gone; the connector then reports the first payment, renewals and refunds.",
        "Using Clerk or Auth0? See [Clerk & Auth0](guide:clerk-auth0). If you turned on signed identify (**Settings** → **Developers** → **Signed identify**), browser calls also need `identitySignature`, the hex HMAC-SHA256 of the user id made on your server (see [Website tracking](guide:web)); server calls with the secret key don't.",
        "**Check:** in test mode, sign up through a `?via=` link: the new customer appears under **Customers** with the partner, and `of(\"identify\")` or `POST /v1/customers` answers `\"attributed\": true`.",
      ],
      steps: [
        "Paste the script tag on every page, including the sign-up page.",
        "When the account is created, link it to the partner with your own stable user id: in the browser with `of(\"identify\", user.id, { email, eventName: \"Sign up\" })`, or from your server with `POST /v1/customers`, sending the `_of_clk` and `_of_cpn` cookie values as `clickId` and `couponCode`. `eventName` names the step on the customer's journey.",
        "Give your billing the same user id so its payments find the customer: for Stripe Checkout Sessions, `metadata.customer_external_id` (see the hosted checkout recipe above). If you create the Stripe customer at sign-up, you can also send `stripeCustomerId` on `POST /v1/customers`.",
        "Don't send the sales yourself: the connector records them.",
      ],
      codeTabs: [
        {
          lang: "javascript",
          label: "Browser (script tag)",
          filename: "signup.js",
          code: `// After your sign-up succeeds (the script tag is on the page):
of("identify", user.id, { email: user.email, eventName: "Sign up" });
// With signed identify turned on, add the signature your server made:
// of("identify", user.id, { email: user.email, eventName: "Sign up", identitySignature });`,
        },
        {
          lang: "bash",
          label: "Server (cURL)",
          filename: "signup.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/customers" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "externalId": "user_42",
    "email": "ana@example.com",
    "clickId": "<value of the _of_clk cookie>",
    "couponCode": "<value of the _of_cpn cookie>",
    "eventName": "Sign up"
  }'`,
        },
        {
          lang: "typescript",
          label: "Server (Node.js fetch)",
          filename: "on-signup.ts",
          code: `function readCookie(request: Request, name: string): string | null {
  const match = (request.headers.get("cookie") ?? "").match(new RegExp(\`(?:^|; )\${name}=([^;]*)\`));
  return match ? decodeURIComponent(match[1]!) : null;
}

export async function onSignup(request: Request, user: { id: string; email: string }) {
  const res = await fetch("{{API_ORIGIN}}/v1/customers", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.OPENFILIATE_SECRET_KEY}\`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      programId: process.env.OPENFILIATE_PROGRAM_ID,
      externalId: user.id,
      email: user.email,
      clickId: readCookie(request, "_of_clk") ?? readCookie(request, "_of_clk_js"),
      couponCode: readCookie(request, "_of_cpn"),
      eventName: "Sign up",
    }),
  });
  return res.json(); // { attributed: true, customer: {...} } or { attributed: false, customer: null }
}`,
        },
        {
          lang: "typescript",
          label: "Node.js SDK",
          filename: "on-signup.ts",
          code: `import { OpenFiliateServer } from "@openfiliate/sdk-server";

const of = new OpenFiliateServer({ baseUrl: "{{API_ORIGIN}}", secretKey: process.env.OPENFILIATE_SECRET_KEY! });

const { clickId, couponCode } = of.readAttributionCookies(request);
await of.customers.upsert({
  programId: "{{PROGRAM_ID}}",
  externalId: user.id,
  email: user.email,
  clickId,
  couponCode,
  eventName: "Sign up",
});`,
        },
        {
          lang: "python",
          label: "Python (requests)",
          filename: "on_signup.py",
          code: `import os
import requests

def on_signup(request, user):
    res = requests.post(
        "{{API_ORIGIN}}/v1/customers",
        headers={"Authorization": f"Bearer {os.environ['OPENFILIATE_SECRET_KEY']}"},
        json={
            "programId": os.environ["OPENFILIATE_PROGRAM_ID"],
            "externalId": user.id,
            "email": user.email,
            "clickId": request.cookies.get("_of_clk") or request.cookies.get("_of_clk_js"),
            "couponCode": request.cookies.get("_of_cpn"),
            "eventName": "Sign up",
        },
        timeout=10,
    )
    return res.json()`,
        },
      ],
    },
    {
      id: "own-checkout",
      heading: "Your own checkout or billing (sales recorded by your server)",
      paragraphs: [
        "Use this when you take payments yourself or through a provider OpenFiliate has no connection for, so nothing else reports your sales. Your server sends each paid order, and each refund.",
        "Send each sale from one place only: if a connected provider already records it, don't also send it from your server.",
        "**Check:** run `npx @openfiliate/cli@latest test conversion`, or send a sale with your test secret key: the answer has `\"attributed\": true` and the order appears under **Orders** in test mode. `\"attributed\": false` comes with a `reason` (see [Start here](guide:quickstart) and [Error codes](guide:errors)).",
      ],
      steps: [
        "Paste the script tag on every page. Carry the referral to your server: read the `_of_clk` and `_of_cpn` cookies there (and `_of_fclk` as `firstClickId` if your program credits the first click), or add `data-of-track` to your checkout `<form>` to get hidden `of_click_id` and `of_coupon_code` fields. Save them on the order if it is paid later.",
        "When the order is paid, send `POST /v1/conversions` with your secret key and an `Idempotency-Key` header set to the order id, so a retry never counts twice. Send the amount without tax (or the tax as `taxAmountMinor`).",
        "For later payments of a subscription, send the same `customerExternalId` with `\"eventKind\": \"renewal\"`. No cookie is needed: the customer stays with the partner who referred them.",
        "If you report a sale later than it was paid (a nightly job, or after an outage), add `paidAt` with the time of the payment. The click window and a commission limit in months are then checked against that time, not the time of the request. It can be up to 365 days ago; the refund wait still starts when you report the sale.",
        "For a refund, send `POST /v1/refunds` with your order id and a `refundId` (or an `Idempotency-Key`), plus `amountMinor` for a partial refund or `\"fullRefund\": true`. The commission is taken back in proportion. The same `refundId` counts once, and refunds of one order never take back more than the sale. If the order isn't recorded yet, the answer has `\"attributed\": false` and `\"reason\": \"order_not_attributed\"`: the refund is kept for 35 days and applied as soon as the sale is recorded.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Sale (cURL)",
          filename: "sale.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/conversions" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order_1001" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "externalOrderId": "order_1001",
    "customerExternalId": "user_42",
    "amountMinor": 4900,
    "currency": "USD",
    "clickId": "<value of the _of_clk cookie>",
    "couponCode": "<value of the _of_cpn cookie>"
  }'`,
        },
        {
          lang: "bash",
          label: "Refund (cURL)",
          filename: "refund.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/refunds" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "orderId": "order_1001",
    "refundId": "re_77",
    "amountMinor": 2000,
    "currency": "USD"
  }'`,
        },
        {
          lang: "typescript",
          label: "Node.js (fetch)",
          filename: "order-paid.ts",
          code: `export async function recordSale(order: { id: string; userId: string; totalMinor: number; currency: string; clickId?: string | null; couponCode?: string | null }) {
  const res = await fetch("{{API_ORIGIN}}/v1/conversions", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.OPENFILIATE_SECRET_KEY}\`,
      "Content-Type": "application/json",
      "Idempotency-Key": order.id,
    },
    body: JSON.stringify({
      programId: process.env.OPENFILIATE_PROGRAM_ID,
      externalOrderId: order.id,
      customerExternalId: order.userId,
      amountMinor: order.totalMinor,
      currency: order.currency,
      clickId: order.clickId ?? null, // saved from the _of_clk cookie at checkout
      couponCode: order.couponCode ?? null, // saved from the _of_cpn cookie
    }),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(result.error.code);
  return result; // { attributed, reason?, duplicate?, conversion, commissions }
}`,
        },
        {
          lang: "typescript",
          label: "Node.js SDK",
          filename: "order-paid.ts",
          code: `import { OpenFiliateServer } from "@openfiliate/sdk-server";

const of = new OpenFiliateServer({ baseUrl: "{{API_ORIGIN}}", secretKey: process.env.OPENFILIATE_SECRET_KEY! });

const { clickId, couponCode } = of.readAttributionCookies(request); // or the values saved on the order
await of.trackSale({ programId: "{{PROGRAM_ID}}", orderId: "order_1001", customerId: "user_42",
  amountMinor: 4900, currency: "USD", clickId, couponCode });
await of.trackSale({ programId: "{{PROGRAM_ID}}", orderId: "order_1002", customerId: "user_42",
  amountMinor: 4900, currency: "USD", kind: "renewal" });
await of.trackRefund({ programId: "{{PROGRAM_ID}}", orderId: "order_1001", refundId: "re_77", fullRefund: true });`,
        },
        {
          lang: "python",
          label: "Python SDK",
          filename: "order_paid.py",
          code: `import os
from openfiliate import OpenFiliateClient, read_attribution_cookies

of_client = OpenFiliateClient(os.environ["OPENFILIATE_SECRET_KEY"], base_url="{{API_ORIGIN}}")

attr = read_attribution_cookies(request.headers.get("cookie"))
result = of_client.conversions.create(
    program_id=os.environ["OPENFILIATE_PROGRAM_ID"],
    idempotency_key="order_1001",
    external_order_id="order_1001",
    customer_external_id="user_42",
    amount_minor=4900,
    currency="USD",
    click_id=attr.click_id,
    coupon_code=attr.coupon_code,
)
print(result["attributed"], result.get("reason"))`,
        },
      ],
    },
    {
      id: "spa-nextjs",
      heading: "Single-page apps and Next.js",
      paragraphs: [
        "Use this for React, Vue or Next.js apps where the page doesn't reload between screens, and for Next.js apps with server components, route handlers and server actions.",
        "Prefer typed calls? The web SDK (`@openfiliate/sdk-web`, with a Next.js component and a React provider) does the same in the browser; see [Web SDK](guide:sdk-web). For the server side see [Node.js SDK](guide:sdk-node).",
        "**Check:** open the app with `?via=` and a test partner's handle, sign up, and look for the `_of_clk` cookie in the browser and the customer under **Customers** in test mode.",
      ],
      steps: [
        "Load the script tag once, in the root layout (in Next.js, `next/script` in `app/layout.tsx`), not in each page. It reads the partner link from the address the visitor lands on. If your router adds `?via=` or `?promo=` to the address without a page load, call `window.OpenFiliate.track()` afterwards.",
        "Call `of()` through a small helper that queues calls made before the script has loaded; the script runs them when it starts.",
        "After sign-up or sign-in, identify the user from a client component, or from a server action or route handler with `POST /v1/customers` (the SaaS recipe above).",
        "In server code, read the `_of_clk` and `_of_cpn` cookies with `cookies()` from `next/headers` and call the API with the secret key from `process.env.OPENFILIATE_SECRET_KEY`. Never import the secret key into a client component.",
      ],
      codeTabs: [
        {
          lang: "tsx",
          label: "app/layout.tsx",
          filename: "app/layout.tsx",
          code: `import Script from "next/script";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}" strategy="afterInteractive" />
      </body>
    </html>
  );
}`,
        },
        {
          lang: "typescript",
          label: "lib/of.ts (client helper)",
          filename: "lib/of.ts",
          code: `// Calls made before of.js has loaded are queued; the script runs them when it starts.
export function of(...args: unknown[]): unknown {
  const w = window as any;
  w.of = w.of || function () { (w.of.q = w.of.q || []).push(arguments); };
  return w.of(...args);
}`,
        },
        {
          lang: "tsx",
          label: "Identify (client component)",
          filename: "app/welcome/identify.tsx",
          code: `"use client";
import { useEffect } from "react";
import { of } from "@/lib/of";

export function IdentifyAfterSignup({ userId, email }: { userId: string; email: string }) {
  useEffect(() => {
    of("identify", userId, { email, eventName: "Sign up" });
  }, [userId, email]);
  return null;
}`,
        },
        {
          lang: "typescript",
          label: "Server action",
          filename: "app/signup/actions.ts",
          code: `"use server";
import { cookies } from "next/headers";

export async function linkReferral(user: { id: string; email: string }) {
  const jar = await cookies();
  await fetch("{{API_ORIGIN}}/v1/customers", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.OPENFILIATE_SECRET_KEY}\`, // server only, never NEXT_PUBLIC_
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      programId: process.env.OPENFILIATE_PROGRAM_ID,
      externalId: user.id,
      email: user.email,
      clickId: jar.get("_of_clk")?.value ?? jar.get("_of_clk_js")?.value ?? null,
      couponCode: jar.get("_of_cpn")?.value ?? null,
      eventName: "Sign up",
    }),
  });
}`,
        },
      ],
    },
    {
      id: "cross-domain",
      heading: "Marketing site and app on different domains or subdomains",
      paragraphs: [
        "Use this when partners link to one site (for example `yourbrand.com`) and people sign up or pay on another (`app.yourbrand.com`, or `yourbrand.app`).",
        "**Subdomains:** the script stores its cookies on your main domain (`.yourbrand.com`) by default, so `www.` and `app.` already share them. If your domain ends in a suffix the script doesn't recognize as one name, set it yourself with `data-cookie-domain=\".yourbrand.com\"`. Server-set cookies take the same value as the `cookieDomain` option of `withTrackingCookie`.",
        "**Different domains:** browsers never share cookies between domains, so carry the referral in the link. Load the script on both sites. On the marketing site, add the click id as `of_cid` (and the promo code as `promo`) to links that go to the app; the script on the app reads them and stores them for the cookie window. The server checks every click id before crediting it.",
        "**Check:** follow a `?via=` link on the marketing site, click through to the app, and the `_of_clk` cookie on the app domain has the same value as on the marketing site (`window.OpenFiliate.getClickId()` in the console of each).",
      ],
      codeTabs: [
        {
          lang: "html",
          label: "Subdomains",
          filename: "index.html",
          code: `<script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}" data-cookie-domain=".yourbrand.com"></script>`,
        },
        {
          lang: "javascript",
          label: "Different domains (marketing site)",
          filename: "carry-referral.js",
          code: `// Adds the referral to links that go to the app on another domain.
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[href^="https://yourbrand.app"]');
  const clickId = window.OpenFiliate?.getClickId();
  const promo = window.OpenFiliate?.getPromoCode();
  if (!a || (!clickId && !promo)) return;
  const url = new URL(a.href);
  if (clickId) url.searchParams.set("of_cid", clickId);
  if (promo) url.searchParams.set("promo", promo);
  a.href = url.toString();
}, true);`,
        },
      ],
    },
    {
      id: "strict-browsers",
      heading: "Safari and other strict browsers, and server-rendered sites",
      paragraphs: [
        "Use this when many visitors use Safari and your customers often buy more than 7 days after the click (trials, long sales cycles). Safari deletes cookies set by scripts after 7 days, sometimes after 24 hours; cookies set by your own server last the whole attribution window.",
        "Two ways to get server-set cookies: the `withTrackingCookie` middleware from `@openfiliate/sdk-server` (Next.js middleware, Cloudflare Workers, Hono, Remix, Astro), or a tracking subdomain such as `t.yourbrand.com` (see [Custom domains](guide:domains)), which needs no package. Keep the script tag on the page either way: it fills in checkout links from the readable `_of_clk_js` cookie the middleware also sets.",
        "Consent: pass the visitor's country as `visitorCountry` (on Cloudflare Workers it is read automatically; on Vercel use the `x-vercel-ip-country` header) and `consentGiven` from your consent banner's cookie. For programs that ask EU and UK visitors first, the middleware then sets no cookie for those visitors until they accept; the referral still reaches your handler for that request. Partner links add `of_c=1` to the address for those visitors, and the middleware sets no cookie while it is there. Keep that parameter if your site removes unknown ones, and add it to links you build yourself with `of_cid`.",
        "With the middleware handling `?via=` on the server, add `data-param=\"none\"` to the script tag so the browser doesn't record the same visit again; the script still reads the click from the middleware's cookie and fills in checkout links. If you ask EU and UK visitors first, leave `data-param` out: the script then keeps the referral in memory and stores it if they accept on that page. The same visit is still counted once.",
        "**Check:** open a page with `?via=` and a test partner's handle; the response has a `Set-Cookie: _of_clk=…; HttpOnly` header. Details in [Safari ITP](guide:itp-middleware).",
      ],
      codeTabs: [
        {
          lang: "typescript",
          label: "Next.js middleware",
          filename: "middleware.ts",
          code: `import { NextResponse, type NextRequest } from "next/server";
import { OpenFiliateServer } from "@openfiliate/sdk-server";

const ofServer = new OpenFiliateServer({
  baseUrl: "{{API_ORIGIN}}",
  publishableKey: "{{PUBLISHABLE_KEY}}",
  secretKey: process.env.OPENFILIATE_SECRET_KEY!,
});

export async function middleware(request: NextRequest) {
  return ofServer.withTrackingCookie(request, async () => NextResponse.next(), {
    cookieDomain: ".yourbrand.com",
    visitorCountry: request.headers.get("x-vercel-ip-country"), // set by Vercel's edge
    consentGiven: request.cookies.get("marketing_consent")?.value === "yes", // your banner's cookie
  });
}`,
        },
        {
          lang: "html",
          label: "Script tag with the middleware",
          filename: "index.html",
          code: `<script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}" data-param="none"></script>`,
        },
      ],
    },
    {
      id: "promo-codes",
      heading: "Promo codes without links (podcasts, videos)",
      paragraphs: [
        "Use this when creators say a code out loud (\"use code MAYA20\") and buyers type it in without clicking any link. The code itself credits the creator, and renewals keep paying them.",
        "**Check:** in test mode, give a test partner a code, enter it at checkout, and the sale appears under **Orders** credited to that partner. More in [Website promo codes](guide:web-coupons).",
      ],
      steps: [
        "Create one code per partner under **Partners** → **Promo codes** (or `POST /v1/coupons`). If you saved a Stripe secret key and a shared Stripe coupon in the Stripe connection, the matching Stripe promotion code is created for you. Otherwise create a promotion code with the same text in Stripe.",
        "If buyers type the code into the provider's checkout (Stripe with `allow_promotion_codes: true`, Shopify, Paddle, Lemon Squeezy, Polar), nothing else is needed: the provider's webhook carries the code.",
        "If you have your own promo box, check the code with the script: `<form data-of-coupon-widget>` needs no JavaScript, or call `await of(\"coupon\", code)`. A valid code is remembered (`_of_cpn` cookie) and added to checkout links and `data-of-track` forms. To check a code from your server, call `POST {{TRACKING_ORIGIN}}/v1/sdk/coupons/validate` with the publishable key.",
        "If your server reports the sale, send the code as `couponCode` on `POST /v1/conversions` (the own-checkout recipe above).",
        "Give creators their vanity link `{{SHORT_ORIGIN}}/c/{{PROGRAM_ID}}/MAYA20` for descriptions and bios: it opens your site with `?promo=MAYA20`, so the code is filled in for them.",
      ],
      codeTabs: [
        {
          lang: "html",
          label: "Promo box (no JavaScript)",
          filename: "checkout.html",
          code: `<form data-of-coupon-widget>
  <input placeholder="Creator code" data-of-coupon-input />
  <button type="submit">Apply</button>
  <span data-of-coupon-status aria-live="polite"></span>
</form>`,
        },
        {
          lang: "javascript",
          label: "Your own promo box",
          filename: "promo.js",
          code: `const res = await of("coupon", input.value);
if (res.valid) {
  showDiscount(res.discountLabel); // res.code, res.stripePromotionCodeId are also set
} else {
  showError(res.reason); // for example "expired" or "max_redemptions_reached"
}`,
        },
        {
          lang: "bash",
          label: "Check a code (cURL)",
          filename: "validate.sh",
          code: `curl -X POST "{{TRACKING_ORIGIN}}/v1/sdk/coupons/validate" \\
  -H "Authorization: Bearer {{PUBLISHABLE_KEY}}" \\
  -H "Content-Type: application/json" \\
  -d '{ "code": "MAYA20" }'`,
        },
      ],
    },
    {
      id: "mobile-apps",
      heading: "Mobile apps",
      paragraphs: [
        "Use this for iOS and Android apps that sell through the App Store or Google Play, directly or through RevenueCat or Adapty. Partners share codes; no IDFA and no tracking prompt are involved.",
        "**Check:** redeem a test partner's code in a debug build, buy with a sandbox account, and the purchase appears under **Orders** in test mode. Details and native code: [Mobile apps](guide:mobile), [Swift](guide:sdk-swift), [Kotlin](guide:sdk-kotlin), [React Native](guide:sdk-react-native), [Flutter](guide:sdk-flutter).",
      ],
      steps: [
        "Add an \"Enter creator code\" field to onboarding or the paywall. When it is submitted, call `POST {{TRACKING_ORIGIN}}/v1/sdk/coupons/redeem` with the publishable key, the code and your app's user id.",
        "Show the offer the answer names, such as `mobileOfferingKey`. Set that offer once for all partners in the program's settings → **Mobile app**.",
        "Use the same user id with your store or billing service: RevenueCat app user id, Adapty customer user id, StoreKit `appAccountToken` or Google Play `obfuscatedAccountId`.",
        "Connect the [App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat) or [Adapty](guide:adapty) under **Integrations**. Purchases, renewals and refunds come from there; the app sends no sales.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Redeem a code (REST)",
          filename: "redeem.sh",
          code: `curl -X POST "{{TRACKING_ORIGIN}}/v1/sdk/coupons/redeem" \\
  -H "Authorization: Bearer {{PUBLISHABLE_KEY}}" \\
  -H "Content-Type: application/json" \\
  -d '{ "code": "MAYA20", "customerExternalId": "user_42", "platform": "ios", "appBundleId": "com.yourbrand.app" }'`,
        },
        {
          lang: "typescript",
          label: "React Native SDK",
          filename: "creator-code.ts",
          code: `import { Platform } from "react-native";
import { OpenFiliateMobile } from "@openfiliate/sdk-mobile";

const ofMobile = new OpenFiliateMobile({ endpoint: "{{TRACKING_ORIGIN}}", publishableKey: "{{PUBLISHABLE_KEY}}" });

const res = await ofMobile.redeemCoupon({ code: "MAYA20", appUserId: currentUserId, platform: Platform.OS === "android" ? "android" : "ios" });
if (!res.valid) throw new Error(res.reason ?? "Invalid code");`,
        },
      ],
    },
    {
      id: "server-only",
      heading: "Server-only and B2B sales (invoices, sales-led deals)",
      paragraphs: [
        "Use this when there is no website visit to track: a partner introduces a company by email or in a meeting, and you bill by invoice. No browser code is involved.",
        "**Check:** in test mode, link a customer to a test partner, send a paid invoice for the same customer id, and the sale appears under **Orders** credited to that partner.",
      ],
      steps: [
        "When a partner brings a customer, link them from your server: `POST /v1/customers` with your customer id as `externalId`, the partner's id as `affiliateId` (`aff_…`, from **Partners** or `GET /v1/affiliates`) and a short `reason`. If you have the partner's promo code or a click id instead, send `couponCode` or `clickId`.",
        "When an invoice is paid, send `POST /v1/conversions` with the same id as `customerExternalId`: the sale goes to the linked partner, and so do later invoices (`\"eventKind\": \"renewal\"`). Without a linked customer, you can name the partner on the sale with `referralHandle`.",
        "Let partners register deals: they enter the prospect's email and company in their portal and you approve it (see [Deals](guide:deals)). Send the buyer's email as `buyerEmail` on the sale; a matching email, or the same company email domain, credits the partner who registered it.",
        "Refunds and credit notes: `POST /v1/refunds`, as in the own-checkout recipe.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Link the customer",
          filename: "assign.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/customers" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "externalId": "acct_acme",
    "email": "buyer@acme.com",
    "affiliateId": "aff_…",
    "reason": "Introduced by the partner on the March call"
  }'`,
        },
        {
          lang: "bash",
          label: "Invoice paid",
          filename: "invoice-paid.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/conversions" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: inv_2026_0042" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "externalOrderId": "inv_2026_0042",
    "customerExternalId": "acct_acme",
    "amountMinor": 1200000,
    "currency": "USD",
    "channel": "api",
    "buyerEmail": "buyer@acme.com"
  }'`,
        },
      ],
    },
    {
      id: "eu-consent",
      heading: "Visitors in the EU, EEA, UK and Switzerland (consent)",
      paragraphs: [
        "Use this when any of your visitors are in the EU, EEA, UK or Switzerland, where regulators treat affiliate tracking cookies as needing consent. This is a summary of how OpenFiliate works, not legal advice.",
        "New programs ask those visitors first (consent policy `auto`): the setting **Ask EU and UK visitors first** is under **Customers** → **Privacy & data** (over the API, `consentPolicy` on `PUT /v1/programs/{id}/guardrails`; `site` lets the script tag's `data-consent` decide instead). For those visitors nothing is stored in the browser until your consent banner says yes. A visit through a partner's short link is only counted until then, without anything about the visitor: the script reports it after the yes. A visit through a site link (`?via=`) is reported when the script loads, and its click id stays in memory on that page.",
        "To send nothing at all before a yes, turn on **Site links only** in the same place (over the API, `siteLinksOnly`) and load the script only after your banner says yes: partners then share only links to your site, short links can't be created and existing ones answer 404. Keep `?via=` in the address until the script has loaded.",
        "So wire your banner to the script: call `of(\"consent\", \"granted\")` when the visitor accepts and `of(\"consent\", \"denied\")` when they refuse or withdraw (this deletes the stored ids). If you use Google Consent Mode or an IAB TCF banner, add `data-consent=\"gcm\"` or `data-consent=\"tcf\"` to the tag instead and the script follows the banner both ways. `data-consent=\"opt-in\"` asks every visitor, wherever they are, and `data-gpc=\"respect\"` also waits when the browser sends Global Privacy Control.",
        "**Check:** **Reports** → **Tracking health** shows whether visitors from these countries are asked before anything is stored.",
      ],
      codeTabs: [
        {
          lang: "javascript",
          label: "Any consent banner",
          filename: "consent.js",
          code: `// Call these from your consent banner's accept and reject callbacks
// (the names depend on your banner; check its documentation).
function onMarketingConsentAccepted() {
  window.of?.("consent", "granted");
}
function onMarketingConsentRejected() {
  window.of?.("consent", "denied");
}`,
        },
        {
          lang: "html",
          label: "Google Consent Mode or TCF",
          filename: "index.html",
          code: `<!-- Google Consent Mode: waits for ad_storage (or analytics_storage) "granted" -->
<script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}" data-consent="gcm"></script>
<!-- IAB TCF banner: waits for purpose 1 -->
<!-- <script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}" data-consent="tcf"></script> -->`,
        },
      ],
    },
    {
      id: "journeys",
      heading: "Journeys and milestones",
      paragraphs: [
        "Use this when you want to see each referred customer's path (partner clicks, codes, sign-up, milestones, sales and refunds, in order) and where referred users drop off before paying.",
        "Milestones only appear for customers OpenFiliate already knows, that is, customers linked to a partner. For anyone else `POST /v1/events` answers `404 customer_not_found`, which you can ignore.",
        "**Check:** open the customer under **Customers**, or call `GET /v1/customers/{id}/journey` with the OpenFiliate customer id (`cus_…`, returned as `customer.id` by `POST /v1/customers` and as `customerId` by `POST /v1/events`).",
      ],
      steps: [
        "Name the sign-up step: `eventName` on `of(\"identify\")` or on `POST /v1/customers` (\"Sign up\", \"Trial started\").",
        "Send the steps that matter before a sale from your server with `POST /v1/events` (`customerExternalId`, `eventName`, and a stable `eventId` so retries count once). Milestones never create commissions. Don't put personal data in event names or properties.",
        "Read a journey with `GET /v1/customers/{id}/journey`.",
      ],
      codeTabs: [
        {
          lang: "bash",
          label: "Milestone (cURL)",
          filename: "milestone.sh",
          code: `curl -X POST "{{API_ORIGIN}}/v1/events" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "customerExternalId": "user_42",
    "eventName": "Onboarding completed",
    "eventId": "onboarding:user_42"
  }'`,
        },
        {
          lang: "bash",
          label: "Journey (cURL)",
          filename: "journey.sh",
          code: `curl "{{API_ORIGIN}}/v1/customers/cus_…/journey" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY"`,
        },
        {
          lang: "typescript",
          label: "Node.js SDK",
          filename: "milestone.ts",
          code: `import { OpenFiliateServer } from "@openfiliate/sdk-server";

const of = new OpenFiliateServer({ baseUrl: "{{API_ORIGIN}}", secretKey: process.env.OPENFILIATE_SECRET_KEY! });

const { data } = await of.events.track({
  programId: "{{PROGRAM_ID}}",
  customerExternalId: "user_42",
  eventName: "Onboarding completed",
  eventId: "onboarding:user_42",
});
const journey = await of.customers.journey(data.customerId);`,
        },
      ],
    },
    {
      id: "webhooks",
      heading: "Webhooks to your server",
      paragraphs: [
        "Use this when your own systems should react to OpenFiliate events, for example to update your CRM when a referred sale is recorded. Add an endpoint under **Settings** → **Developers** and choose its events; the [Webhooks](guide:webhooks) guide lists every event type and has receivers for more languages.",
        "Each delivery is signed with the `OpenFiliate-Signature` header (`t=<unix seconds>,v1=<hex>`, the HMAC-SHA256 of `<t>.<raw body>` with the endpoint's signing secret, the whole value: `of_whsec_…`, or `whsec_…` for the Standard Webhooks format); endpoints set to the Standard Webhooks format also get `webhook-id`, `webhook-timestamp` and `webhook-signature`. Verify the raw body before you parse it, ignore repeats by the event `id`, and answer `2xx` quickly.",
        "**Check:** `npx @openfiliate/cli@latest webhooks create --url <your endpoint> --write-env` registers the endpoint and saves its secret to your env file; `npx @openfiliate/cli@latest webhooks trigger` sends a signed test event.",
      ],
      codeTabs: [
        {
          lang: "typescript",
          label: "Node.js SDK",
          filename: "app/api/webhooks/openfiliate/route.ts",
          code: `import { OpenFiliateServer } from "@openfiliate/sdk-server";

const of = new OpenFiliateServer({ baseUrl: "{{API_ORIGIN}}", secretKey: process.env.OPENFILIATE_SECRET_KEY! });

export async function POST(request: Request) {
  const raw = await request.text(); // raw body first, JSON after
  try {
    const event = await of.webhooks.verifyAndParse(raw, request.headers.get("OpenFiliate-Signature"), process.env.OPENFILIATE_WEBHOOK_SECRET!);
    // Ignore repeats by event.id, queue the work, answer quickly.
    return Response.json({ received: true, id: event.id });
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }
}`,
        },
        {
          lang: "python",
          label: "Python SDK",
          filename: "webhooks.py",
          code: `import os
from openfiliate import OpenFiliateSignatureError, verify_and_parse_webhook

def openfiliate_webhook(raw_body: bytes, signature_header):
    try:
        event = verify_and_parse_webhook(raw_body, signature_header, os.environ["OPENFILIATE_WEBHOOK_SECRET"])
    except OpenFiliateSignatureError:
        return 400
    # Ignore repeats by event["id"], queue the work, answer quickly.
    return 200`,
        },
      ],
    },
    {
      id: "check",
      heading: "Check your integration",
      paragraphs: [
        "Run every recipe in [test mode](guide:test-mode) first: put the test publishable key in the script tag and the test secret key on your server. Test data is kept apart from live data and never pays anyone.",
      ],
      steps: [
        "Run `npx @openfiliate/cli@latest doctor`: it checks your sign-in, keys, tracking script and webhooks. Fix what it reports.",
        "Run `npx @openfiliate/cli@latest test conversion` for a click-to-sale round trip in test mode.",
        "Make one purchase through a test partner's link (and one with their code) the way a real customer would, and check **Orders** and **Customers** in test mode.",
        "Open **Reports** → **Tracking health** (or `GET /v1/analytics/tracking-health?programId=…`): it shows whether clicks, sign-ups and sales are arriving, whether sign-ups are identified, and whether visitors in the EU and UK are asked for consent.",
        "Switch the script tag and your server to the live keys, then make one small real purchase to confirm. The [Developer quickstart](guide:developer-quickstart) has the full go-live list.",
      ],
    },
  ],
} as unknown as DocGuideEntry;
