/**
 * Canonical OpenFiliate End-to-End Documentation Catalog, Search Engine & LLM Markdown Generators
 *
 * Powers:
 * 1. Dedicated Cloud Documentation Subdomain (`https://docs.openfiliate.com`)
 * 2. Self-Hosted OSS Documentation Surface (`/docs`)
 * 3. Machine-readable AI Agent endpoints (`/llms.txt`, `/llms-full.txt`, `/:guide.md`)
 */

import { docsTermWeights, parseDocsQuery, withCoverage } from "./docs-search.js";
import { normalizeLocale } from "./i18n.js";
import { getDocCategories, getLocalizedDocsCatalog, localizeDocGuideEntry } from "./docs-locales/index.js";
import {
  PROVIDER_GUIDE_IDS,
  PROVIDER_GUIDES,
  SDK_GUIDE_IDS,
  SDK_GUIDES,
  SIGNUP_GUIDE_IDS,
  SIGNUP_GUIDES,
} from "./docs-guides-split.js";
import { PARTNER_GUIDES } from "./docs-guides-partners.js";
import { BRANDS_GUIDE } from "./docs-guides-brands.js";
import { PAYOUTS_GUIDE, TEST_MODE_GUIDE } from "./docs-guides-operations.js";
import { DEVELOPER_QUICKSTART_GUIDE } from "./docs-guides-developers.js";
import { RECIPES_GUIDE } from "./docs-guides-recipes.js";
import { ERRORS_GUIDE, SCOPES_GUIDE } from "./docs-guides-reference.js";
import { WEBHOOK_EVENT_TYPES } from "./webhook-events.js";
import { PUBLISHED_SDK_NAMES, SDK_CALLOUTS, UNPUBLISHED_SDK_NAMES } from "./docs-callouts.js";
export { SDK_RELEASES } from "./docs-callouts.js";

export { DOC_GUIDE_IDS, resolveDocGuideSlug } from "./docs-ids.js";
import { resolveDocGuideSlug, type DocGuideId } from "./docs-ids.js";
export type { DocGuideId } from "./docs-ids.js";

export type DocCategoryId =
  | "getting-started"
  | "attribution"
  | "sdks"
  | "commerce"
  | "partners"
  | "finance-tax"
  | "platform-ai"
  | "api-ops";

export interface DocCodeTab {
  lang: string;
  label: string;
  filename?: string;
  code: string;
}

export interface DocCallout {
  kind: "tip" | "info" | "warning" | "security";
  title: string;
  body: string;
}

export interface DocTable {
  headers: string[];
  rows: string[][];
  /**
   * Column whose `code` values become link targets: each row gets `id="<first code>"` and every other code in
   * that cell gets its own anchor, so `/errors#invalid_api_key` scrolls to the row in every language.
   */
  anchorColumn?: number;
}

/** Anchor ids for one table row: the snake_case `code` values in its `anchorColumn` cell (none without one). */
export function docTableRowAnchors(table: Pick<DocTable, "anchorColumn">, row: ReadonlyArray<string>): string[] {
  if (table.anchorColumn === undefined) return [];
  const cell = row[table.anchorColumn] ?? "";
  return [...new Set([...cell.matchAll(/`([a-z][a-z0-9_]*)`/g)].map((m) => m[1]!))];
}

export interface DocSection {
  id: string;
  heading: string;
  paragraphs: string[];
  steps?: string[];
  bullets?: string[];
  table?: DocTable;
  codeTabs?: DocCodeTab[];
}

export interface DocGuideEntry {
  id: DocGuideId;
  aliases: string[];
  category: DocCategoryId;
  categoryLabel: string;
  title: string;
  shortTitle: string;
  summary: string;
  readingMinutes: number;
  surfaces: ReadonlyArray<"cloud" | "oss">;
  callouts?: DocCallout[];
  sections: DocSection[];
}

export interface DocInterpolationContext {
  envMode?: "live" | "test";
  publishableKey?: string;
  secretKey?: string;
  trackingOrigin?: string;
  apiOrigin?: string;
  shortOrigin?: string;
  docsOrigin?: string;
  /** Fills `{{PROGRAM_ID}}`; without it the placeholder is left for the reader to replace. */
  programId?: string;
  /** Fill `{{TEST_PUBLISHABLE_KEY}}` / `{{TEST_SECRET_KEY}}` (examples that must use test keys). */
  testPublishableKey?: string;
  testSecretKey?: string;
  /** Language of the page: links to other docs pages then stay in that language. */
  locale?: string | null;
}

/** Address of a docs page (`path` is "" or "/billing") in a language: `https://docs…/de/billing`. */
export function docsPageUrl(docsOrigin: string, path: string, locale?: string | null): string {
  const loc = normalizeLocale(locale);
  if (loc === "en") return `${docsOrigin}${path}`;
  // Docs served under `/docs` (self-hosted) have the language in front of it: `/de/docs/billing`.
  return docsOrigin.endsWith("/docs")
    ? `${docsOrigin.slice(0, -"/docs".length)}/${loc}/docs${path}`
    : `${docsOrigin}/${loc}${path}`;
}

/** Keeps links to other docs pages in the page's language. Files (`.md`, `.txt`, `.json`) keep their URL. */
function localizeDocsLinks(text: string, docsOrigin: string, locale: string | null | undefined): string {
  if (normalizeLocale(locale) === "en" || !text.includes(`](${docsOrigin}`)) return text;
  return text.replace(/\]\(([^)\s]+)\)/g, (whole, url: string) => {
    if (url !== docsOrigin && !url.startsWith(`${docsOrigin}/`)) return whole;
    const path = url.slice(docsOrigin.length);
    return /^\/\.well-known\/|\.[a-z]+(?:[?#]|$)/.test(path) ? whole : `](${docsPageUrl(docsOrigin, path, locale)})`;
  });
}


export const DOC_CATEGORIES: ReadonlyArray<{ id: DocCategoryId; label: string }> = [
  { id: "getting-started", label: "Getting Started" },
  { id: "attribution", label: "Web & Mobile Attribution" },
  { id: "sdks", label: "SDKs" },
  { id: "commerce", label: "Payment Providers" },
  { id: "partners", label: "Managing Partners" },
  { id: "finance-tax", label: "Ledger, Payouts & Tax" },
  { id: "platform-ai", label: "Domains, Apps & AI MCP" },
  { id: "api-ops", label: "Webhooks, API & Ops" },
];

export function interpolateDocTokens(text: string, ctx?: DocInterpolationContext): string {
  const mode = ctx?.envMode === "test" ? "test" : "live";
  const pk =
    ctx?.publishableKey?.trim() ||
    (mode === "test" ? "of_pk_test_demo_sandbox_9f8a" : "of_pk_live_your_publishable_key");
  const sk =
    ctx?.secretKey?.trim() ||
    (mode === "test" ? "of_sk_test_demo_sandbox_4c2e" : "of_sk_live_your_secret_key");
  const trackingOrigin = (ctx?.trackingOrigin?.trim() || "https://t.openfiliate.com").replace(/\/$/, "");
  const apiOrigin = (ctx?.apiOrigin?.trim() || "https://app.openfiliate.com").replace(/\/$/, "");
  const shortOrigin = (ctx?.shortOrigin?.trim() || "https://go.openfiliate.com").replace(/\/$/, "");
  const docsOrigin = (ctx?.docsOrigin?.trim() || "https://docs.openfiliate.com").replace(/\/$/, "");
  const testPk =
    ctx?.testPublishableKey?.trim() ||
    (mode === "test" && ctx?.publishableKey?.trim()) ||
    "of_pk_test_your_test_publishable_key";
  const testSk =
    ctx?.testSecretKey?.trim() || (mode === "test" && ctx?.secretKey?.trim()) || "of_sk_test_your_test_secret_key";
  const programId = ctx?.programId?.trim();

  const filled = text
    .replaceAll("{{TEST_PUBLISHABLE_KEY}}", testPk)
    .replaceAll("{{TEST_SECRET_KEY}}", testSk)
    .replaceAll("{{PUBLISHABLE_KEY}}", pk)
    .replaceAll("{{SECRET_KEY}}", sk)
    .replaceAll("{{PROGRAM_ID}}", programId || "{{PROGRAM_ID}}")
    .replaceAll("{{TRACKING_ORIGIN}}", trackingOrigin)
    .replaceAll("{{API_ORIGIN}}", apiOrigin)
    .replaceAll("{{SHORT_ORIGIN}}", shortOrigin)
    .replaceAll("{{DOCS_ORIGIN}}", docsOrigin)
    .replaceAll("{{ENV_MODE}}", mode)
    // Cross-links between articles: `[Stripe](guide:billing)` → the article's docs URL.
    .replace(/\]\(guide:([a-z0-9-]+)\)/g, (_m, id: string) => `](${docsOrigin}/${id})`);
  return localizeDocsLinks(filled, docsOrigin, ctx?.locale);
}

export const DOC_GUIDES_CATALOG: ReadonlyArray<DocGuideEntry> = [
  {
    id: "quickstart",
    aliases: ["getting-started", "start", "overview", "setup", "start-here"],
    category: "getting-started",
    categoryLabel: "Getting Started",
    title: "Start Here: Set Up Your Partner Program",
    shortTitle: "Start here",
    summary:
      "Five steps from a new workspace to a tracked test sale: create a program, install the tracking code, add a partner, record a test sale in test mode, then connect your billing.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    callouts: [...SDK_CALLOUTS],
    sections: [
      {
        id: "before-you-start",
        heading: "Before you start",
        paragraphs: [
          "The console's **Home** page has a similar checklist and ticks each step off when it is done. Its order is a little different. You need a workspace on OpenFiliate Cloud, or your own [self-hosted]({{DOCS_ORIGIN}}/oss) instance.",
          "Every workspace has two sets of keys, under **Settings** → **Developers**. Test keys (`of_pk_test_…`, `of_sk_test_…`) work in [test mode](guide:test-mode): its data is kept apart from live data and never pays anyone. Live keys (`of_pk_live_…`, `of_sk_live_…`) record real sales. Use test keys until step 4 works. The publishable key (`of_pk_…`) is safe in web pages and apps; the secret key (`of_sk_…`) belongs only on your server.",
          "In the examples, replace `{{PROGRAM_ID}}` with your program's ID (it starts with `prg_`; `GET /v1/programs` lists them). Amounts are in minor units: `4900` is $49.00.",
        ],
      },
      {
        id: "create-program",
        heading: "1. Create your program",
        paragraphs: [
          "Go to **Programs** → **New program**. Enter a name, the page partner links send visitors to (usually your home or pricing page), and what partners earn: a percentage of each sale, a flat amount, or both.",
          "Defaults you can change later on the program: partners are credited for 30 days after a click, commissions wait 30 days before they can be paid (set this to at least your refund window), and balances under $50 roll over. Partners are paid only when you click **Pay** until you choose a schedule (see [Payouts](guide:payouts)).",
        ],
      },
      {
        id: "program-templates",
        heading: "Start from a template",
        paragraphs: [
          "When you create a program, you can start from a template. It fills in the reward, how long commissions run, the click window, the refund wait, the payout schedule, promo codes and a draft of your recruiting page; you can change any of them before you save. Over the API, `GET /v1/program-templates` lists the templates with the exact fields they fill in, and `POST /v1/programs` with `templateId` creates a program from one (fields you send win over the template). AI assistants can use the `create_program` MCP tool.",
        ],
        table: {
          headers: ["Template (`templateId`)", "What it sets"],
          rows: [
            ["SaaS: 20% recurring for 12 months (`saas_recurring`)", "20% of each payment for 12 months from the first one, 60-day click window, 30-day refund wait, monthly payouts"],
            ["SaaS: 30% of the first payment (`saas_one_time`)", "30% of the first payment, 60-day click window, 30-day refund wait, monthly payouts"],
            ["E-commerce: 10% of the first order (`ecommerce_per_order`)", "10% of each new customer's first order before tax, 30-day click window, a promo code for every partner, 10% off for referred customers"],
            ["Creators & influencers: code first (`creator_coupon`)", "15% of each new customer's first order, codes win over links, 15% off for followers, applications reviewed"],
            ["B2B referrals: flat bounty (`b2b_bounty`)", "A fixed 500 per paying customer, 90-day click window, 60-day refund wait, the first referrer is credited, partners reviewed"],
            ["Customer referrals: give 20%, get a reward (`two_sided_referral`)", "A fixed 20 per new customer, 20% off for referred friends, anyone can join"],
          ],
        },
      },
      {
        id: "install-tracking",
        heading: "2. Install the tracking code",
        paragraphs: [
          "Copy your tracking code from **Settings** → **Developers** and paste it just before `</head>` on every page of your website, including pricing and checkout pages. It remembers partner links (`?via=maya`) and promo-code links (`?promo=MAYA20`) in a first-party cookie and passes them to Stripe Payment Links, pricing tables, Shopify, Paddle, Lemon Squeezy and Polar checkouts.",
          "The step is done when the first visit from a partner link is recorded: after step 3, open your site with `?via=` and the partner's handle. Shopify stores and mobile apps don't need this code; follow their guides below.",
        ],
        codeTabs: [
          {
            lang: "html",
            label: "HTML",
            filename: "index.html",
            code: `<!-- Test key while you set up; switch to your live key (of_pk_live_…) when you go live -->
<script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{TEST_PUBLISHABLE_KEY}}"></script>`,
          },
        ],
      },
      {
        id: "add-partner",
        heading: "3. Add a partner",
        paragraphs: [
          "Go to **Partners** and choose **Add partner**, or share your signup link so partners can apply. Each partner gets a referral handle (their link is your landing page with `?via=<handle>`) and can get a promo code.",
          "Test mode has its own partners. To try step 4, switch to **Test** in the top bar and add a test partner there as well.",
        ],
      },
      {
        id: "record-test-sale",
        heading: "4. Record a test sale in test mode",
        paragraphs: [
          "To check your own server code, send a sale to the API with your **test** secret key. Use the test partner's handle, or the `clickId` and `couponCode` the tracking code saved (the `_of_clk` and `_of_cpn` cookies, or the hidden `of_click_id` and `of_coupon_code` fields it adds to `<form data-of-track>`). Send the same `Idempotency-Key` on retries so a sale is never counted twice.",
          "`\"attributed\": true` means a partner was credited and a commission was created. `\"attributed\": false` comes with a `reason`: the sale was accepted, but no partner was credited and no commission exists. The usual reason is `no_valid_attribution_touchpoint` (no click, code or handle matched: check the spelling, and that the partner and the key are in the same mode). Others: `program_inactive`, `excluded_sku`, `house_promo_excluded:<CODE>`, `sticky_affiliate_banned_or_inactive` and `customer_attribution_rejected_fraud`. Sending an order again returns `\"duplicate\": true` instead of a second sale. Errors are listed in [Error codes](guide:errors).",
          "Read `warnings` in the answer too. It appears when a sale was accepted but probably not the way you meant: no amount was sent, no partner has that handle, the order was already recorded with another amount, or the fraud checks rejected the sale (then there is no commission, even with `\"attributed\": true`).",
        ],
        steps: [
          "Switch the console to **Test** in the top bar.",
          "On **Orders**, choose **Record a test order**, pick your test partner or their promo code, and enter an amount.",
          "The order appears in the table with the partner's commission. Nobody is charged or paid.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "cURL",
            filename: "test-sale.sh",
            code: `curl -X POST "{{API_ORIGIN}}/v1/conversions" \\
  -H "Authorization: Bearer {{TEST_SECRET_KEY}}" \\
  -H "Content-Type: application/json" \\
  -H "Idempotency-Key: order_1001" \\
  -d '{
    "programId": "{{PROGRAM_ID}}",
    "externalOrderId": "order_1001",
    "customerExternalId": "user_42",
    "amountMinor": 4900,
    "currency": "USD",
    "referralHandle": "maya"
  }'`,
          },
          {
            lang: "javascript",
            label: "Node.js (fetch)",
            filename: "test-sale.mjs",
            code: `const res = await fetch("{{API_ORIGIN}}/v1/conversions", {
  method: "POST",
  headers: {
    Authorization: \`Bearer \${process.env.OPENFILIATE_SECRET_KEY}\`, // {{TEST_SECRET_KEY}} while testing
    "Content-Type": "application/json",
    "Idempotency-Key": "order_1001",
  },
  body: JSON.stringify({
    programId: "{{PROGRAM_ID}}",
    externalOrderId: "order_1001",
    customerExternalId: "user_42",
    amountMinor: 4900,
    currency: "USD",
    clickId: clickIdFromCookie, // _of_clk cookie, or null
    couponCode: couponFromCookie, // _of_cpn cookie, or null
  }),
});
const result = await res.json();
if (!res.ok) throw new Error(result.error.code); // see {{DOCS_ORIGIN}}/errors
console.log(result.attributed, result.reason);`,
          },
          {
            lang: "python",
            label: "Python (requests)",
            filename: "test_sale.py",
            code: `import os
import requests

res = requests.post(
    "{{API_ORIGIN}}/v1/conversions",
    headers={
        "Authorization": f"Bearer {os.environ['OPENFILIATE_SECRET_KEY']}",  # {{TEST_SECRET_KEY}} while testing
        "Idempotency-Key": "order_1001",
    },
    json={
        "programId": "{{PROGRAM_ID}}",
        "externalOrderId": "order_1001",
        "customerExternalId": "user_42",
        "amountMinor": 4900,
        "currency": "USD",
        "clickId": request.cookies.get("_of_clk"),
        "couponCode": request.cookies.get("_of_cpn"),
    },
    timeout=10,
)
res.raise_for_status()
result = res.json()
print(result["attributed"], result.get("reason"))`,
          },
          {
            lang: "json",
            label: "Response",
            filename: "201.json",
            code: `{
  "attributed": true,
  "conversion": { "id": "…", "status": "pending", "external_order_id": "order_1001" },
  "commissions": [{ "affiliate_id": "…", "amount_minor": 980 }],
  "riskScore": 0
}`,
          },
        ],
      },
      {
        id: "connect-billing",
        heading: "5. Connect billing and set up payouts",
        paragraphs: [
          "Real sales should come from your billing system, so renewals and refunds are handled for you. On OpenFiliate Cloud open **Integrations**; on a self-hosted instance go to **Settings** → **Developers**. Connect Stripe, Shopify, Paddle, Polar, an app store or any other provider (see [Payment providers](guide:ecommerce-mor)). Then choose how partners get paid on **Payouts** (see [Payouts](guide:payouts)).",
          "When everything works in test mode, switch the tracking code and your server to the live keys and go through the checklist at the end of this page.",
        ],
      },
      {
        id: "stack-html",
        heading: "Your stack: HTML site with your own checkout",
        paragraphs: [],
        steps: [
          "Paste the tracking code before `</head>` on every page (step 2).",
          "Add `data-of-track` to your sign-up or checkout `<form>`. The tracking code adds hidden `of_click_id` and `of_coupon_code` fields to it.",
          "When the order is paid, send `POST /v1/conversions` from your server with those two values as `clickId` and `couponCode` (step 4).",
          "Open your site with `?via=<handle>` of a test partner and place an order. You should see the sale under **Orders** (in test mode).",
        ],
        codeTabs: [
          {
            lang: "html",
            label: "Checkout form",
            filename: "checkout.html",
            code: `<form action="/checkout" method="post" data-of-track>
  <input name="email" type="email" required />
  <!-- of.js adds: <input type="hidden" name="of_click_id"> and <input type="hidden" name="of_coupon_code"> -->
  <button type="submit">Buy</button>
</form>`,
          },
        ],
      },
      {
        id: "stack-nextjs",
        heading: "Your stack: Next.js",
        paragraphs: [],
        steps: [
          "Load the tracking code in `app/layout.tsx` with `next/script`.",
          "In the server code that runs when an order is paid, read the `_of_clk` and `_of_cpn` cookies and send `POST /v1/conversions` with your secret key (or put them in Stripe Checkout metadata, see [Stripe](guide:billing)).",
          "Keep the secret key in an environment variable (`OPENFILIATE_SECRET_KEY`), never in client components.",
          "Open your site with `?via=<handle>` of a test partner and place an order. You should see the sale under **Orders** (in test mode).",
        ],
        codeTabs: [
          {
            lang: "typescript",
            label: "app/layout.tsx",
            filename: "app/layout.tsx",
            code: `import Script from "next/script";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        <Script src="{{TRACKING_ORIGIN}}/of.js" data-key="{{TEST_PUBLISHABLE_KEY}}" strategy="afterInteractive" />
      </body>
    </html>
  );
}`,
          },
          {
            lang: "typescript",
            label: "Record the sale",
            filename: "app/api/order-paid/route.ts",
            code: `import { cookies } from "next/headers";

export async function POST(request: Request) {
  const order = await request.json(); // your own order data
  const jar = await cookies();
  const res = await fetch("{{API_ORIGIN}}/v1/conversions", {
    method: "POST",
    headers: {
      Authorization: \`Bearer \${process.env.OPENFILIATE_SECRET_KEY}\`,
      "Content-Type": "application/json",
      "Idempotency-Key": order.id,
    },
    body: JSON.stringify({
      programId: "{{PROGRAM_ID}}",
      externalOrderId: order.id,
      customerExternalId: order.userId,
      amountMinor: order.totalMinor,
      currency: order.currency,
      clickId: jar.get("_of_clk")?.value ?? null,
      couponCode: jar.get("_of_cpn")?.value ?? null,
    }),
  });
  return Response.json(await res.json(), { status: res.status });
}`,
          },
        ],
      },
      {
        id: "stack-stripe",
        heading: "Your stack: Stripe",
        paragraphs: [],
        steps: [
          "Paste the tracking code on your site. It adds the referral to Stripe Payment Links and pricing tables by itself.",
          "Connect Stripe: **Integrations** → Stripe → **Connect with Stripe**, then sign in to Stripe and approve access (self-hosted: add the webhook address and its signing secret, see [Stripe](guide:billing)).",
          "If your server creates Checkout Sessions, put the `_of_clk` and `_of_cpn` cookie values in `metadata.of_click_id` and `metadata.of_coupon_code`.",
          "Pay with a Stripe test card while Stripe is in test mode: Stripe test payments are recorded in OpenFiliate test mode. You should see the sale under **Orders** (in test mode).",
        ],
      },
      {
        id: "stack-shopify",
        heading: "Your stack: Shopify",
        paragraphs: [],
        steps: [
          "**Integrations** → Shopify: enter your store address (`yourstore.myshopify.com`), choose **Connect** and approve the app in Shopify. The order, refund and cancellation webhooks and the tracking pixel are set up for you; no code is needed.",
          "Open your store with `?via=<handle>` of your test partner and pay with Shopify's test gateway. Test-gateway orders are recorded in test mode.",
          "To try a promo code instead, create a discount code with the same text in Shopify. Live partner codes are created in Shopify for you; test-mode codes are not.",
          "You should see the sale under **Orders** (in test mode). Details: [Shopify](guide:shopify).",
        ],
      },
      {
        id: "stack-mobile",
        heading: "Your stack: Mobile app",
        paragraphs: [],
        steps: [
          "Add an \"Enter creator code\" field to your onboarding or paywall. When it is submitted, call `POST {{TRACKING_ORIGIN}}/v1/sdk/coupons/redeem` with your publishable key and your own user ID (see [Mobile apps](guide:mobile)).",
          "Use the same user ID with your store or billing service (RevenueCat app user ID, StoreKit `appAccountToken`, Google Play `obfuscatedAccountId`).",
          "Connect the App Store, Google Play, RevenueCat or Adapty under **Integrations**.",
          "Buy with a sandbox account: sandbox purchases are recorded in test mode. You should see the sale under **Orders** (in test mode).",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Redeem a code (REST)",
            filename: "redeem.sh",
            code: `curl -X POST "{{TRACKING_ORIGIN}}/v1/sdk/coupons/redeem" \\
  -H "Authorization: Bearer {{TEST_PUBLISHABLE_KEY}}" \\
  -H "Content-Type: application/json" \\
  -d '{ "code": "MAYA20", "customerExternalId": "user_42", "platform": "ios", "appBundleId": "com.yourbrand.app" }'`,
          },
        ],
      },
      {
        id: "production-readiness-checklist",
        heading: "Before you go live",
        paragraphs: [
          "Check each item before you switch to live keys:",
        ],
        table: {
          headers: ["Check", "Why", "Where"],
          rows: [
            ["Live keys on your site and server", "Test keys only record test data.", "**Settings** → **Developers**"],
            ["Hold at least as long as your refund window", "Commissions stay pending until refunds are no longer likely.", "**Programs** → your program"],
            ["Webhook signatures checked on the raw body", "Parsing JSON first changes the bytes and the signature no longer matches.", "Your webhook receiver ([Webhooks](guide:webhooks))"],
            ["Tracking on your own subdomain (optional)", "Keeps referrals for the whole window in Safari and avoids ad blockers.", "[Custom domains](guide:domains), [Safari ITP](guide:itp-middleware)"],
            ["Tax forms required before payment", "Partners without a checked W-9 or W-8BEN aren't paid.", "**Payouts** → payout settings ([Tax](guide:tax-compliance))"],
            ["Payout schedule chosen", "Until you choose one, partners are paid only when you click **Pay**.", "**Payouts** ([Payouts](guide:payouts))"],
          ],
        },
      },
    ],
  },
  DEVELOPER_QUICKSTART_GUIDE,
  TEST_MODE_GUIDE,
  BRANDS_GUIDE,
  {
    id: "architecture",
    aliases: ["concepts", "priority-matrix", "attribution-model"],
    category: "getting-started",
    categoryLabel: "Getting Started",
    title: "Core Concepts & Attribution Priority Matrix",
    shortTitle: "Core Concepts & Matrix",
    summary:
      "Understand OpenFiliate's domain hierarchy, deterministic click-vs-coupon resolution, recurring commission caps, and churn re-attribution.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "entity-lifecycle",
        heading: "Domain Hierarchy & Money Representation",
        paragraphs: [
          "All monetary figures in the API, webhooks and the ledger are integer minor currency units (e.g. `9900` = `$99.00 USD`, `1500` = `¥1,500 JPY` for zero-decimal currencies, and 3-decimal dinar support for `BHD`/`KWD`/`OMR`). Floating-point math is never used for commissions or ledger balances.",
          "Every event flows deterministically through seven immutable stages: `Organization -> Program -> Affiliate -> Click / Coupon Redemption -> Customer -> Conversion -> Commission & Double-Entry Ledger`.",
        ],
        bullets: [
          "`Customer` acts as the sticky lifetime anchor: once `cus_42` is attributed on signup or first invoice, future renewals (`invoice.paid`, Apple DID_RENEW, Google RTDN) automatically credit the originating partner without requiring cookies.",
          "`Order Aliases` (`order_aliases` table) correlate Stripe `ch_*`, `pi_*`, and `in_*` IDs (or Shopify Order IDs vs Checkout tokens) so asynchronous refunds and disputes always locate the original conversion.",
        ],
      },
      {
        id: "attribution-priority-matrix",
        heading: "Click vs. Promo Code Attribution Priority",
        paragraphs: [
          "When Creator A shares a blog link (`?via=alex`) and the buyer later enters Creator B's podcast code (`MAYA20`) at checkout, OpenFiliate resolves attribution deterministically according to your program's `couponVsClickPriority` setting:",
        ],
        table: {
          headers: ["Policy", "Winner When Click != Coupon", "Commission Allocation", "Recommended Use Case"],
          rows: [
            [
              "`coupon_wins` (Default)",
              "Coupon Owner (Creator B)",
              "100% to Creator B",
              "Consumer SaaS, mobile apps, YouTube/TikTok/podcast sponsorships where checkout intent wins.",
            ],
            [
              "`click_wins`",
              "Link Referrer (Creator A)",
              "100% to Creator A",
              "SEO review publishers & content affiliates where coupon aggregators must not hijack discovery clicks.",
            ],
            [
              "`split_50_50`",
              "Co-Attributed (A + B)",
              "50% Discovery + 50% Closer (penny-exact remainder to discovery)",
              "High-AOV B2B SaaS and multi-creator funnels rewarding both top-of-funnel education and checkout conversion.",
            ],
          ],
        },
      },
      {
        id: "recurring-caps-and-churn-reset",
        heading: "First/Last Touch, Recurring Caps & Churn Reset",
        paragraphs: [
          "Within link clicks, choose `last_touch` (most recent valid click inside `cookieWindowDays`) or `first_touch` (locks original referrer until window expiry).",
          "For subscription programs, set `recurrenceMode` to `one_time` (first invoice only), `recurring_capped` (for a number of days from the first payment, `maxRecurringDays`, or a number of payments counting the first one, `maxRecurringPayments`), or `recurring_lifetime` (for as long as the subscription stays active). Optional `allowReattributionAfterChurnDays` (e.g. 180 days after cancellation) allows a genuinely churned buyer who returns months later via a new creator to be freshly re-attributed. The default cookie window (`cookieWindowDays`) is 30 days.",
          "One-time purchases (credit packs, add-ons, top-ups, lifetime deals; `eventKind: \"one_time\"`) follow the program's `oneTimePurchasePolicy`: `as_payment` (default) treats them like any other payment within the rule's duration, `first_purchase_only` pays only when it is the customer's first purchase, and `exclude` never pays them. `firstPurchaseWindowDays` (for example 90) requires a referred customer's first payment within that many days of being linked to the partner; leave it empty for no limit. Set both under **Programs** → program settings → **Rules**, or with `PATCH /v1/programs/{id}`.",
        ],
      },
    ],
  },
  {
    id: "web",
    aliases: ["web-tracking", "of-js"],
    category: "attribution",
    categoryLabel: "Web & Mobile Attribution",
    title: "Website Tracking (`of.js` & `@openfiliate/sdk-web`)",
    shortTitle: "Website Tracking (of.js)",
    summary:
      "Add one script tag (under 5 KB) or the typed web SDK to capture partner links, promo codes, sub-IDs and leads, and pass them into checkout automatically.",
    readingMinutes: 7,
    surfaces: ["cloud", "oss"],
    callouts: [
      {
        kind: "info",
        title: "A small script that drops sensitive URL parameters",
        body: "`of.js` compiles to under 4,000 bytes Brotli with zero third-party dependencies, and automatically strips OAuth/session parameters (`code`, `state`, `token`, `access_token`, `id_token`, `reset`, `sso`, `invite`) from recorded landing URLs.",
      },
      ...SDK_CALLOUTS,
    ],
    sections: [
      {
        id: "auto-capture-and-checkout-decoration",
        heading: "Automatic Parameter Capture & Checkout Decoration",
        paragraphs: [
          "Out of the box, `of.js` recognizes `?via=`, `?ref=`, `?aff=`, `?fpr=`, `?dub_id=`, `?am_id=`, and legacy Tapfiliate `?tap_s=` links alongside `?promo=`, `?coupon=`, and `?discount=` codes, plus campaign SubIDs (`sub1`..`sub5` / `tm_subid1`).",
          "It automatically decorates outbound links and embedded widgets for Stripe Payment Links (`client_reference_id` + `prefilled_promo_code`), `<stripe-pricing-table>`, Polar.sh, Paddle Billing, Lemon Squeezy, and Shopify (`/discount/CODE`), and injects hidden `of_click_id` / `of_coupon_code` inputs into `<form data-of-track>` forms (plus supports ad-blocker-proof first-party `/_of/*` subpath proxying).",
        ],
        codeTabs: [
          {
            lang: "html",
            label: "Script Tag & Co-Branded Banner",
            filename: "pricing.html",
            code: `<script
  async
  src="{{TRACKING_ORIGIN}}/of.js"
  data-key="{{PUBLISHABLE_KEY}}"
  data-cookie-domain=".yourbrand.com"
  data-welcome-banner="true"
  data-stripe-auto="true"
></script>`,
          },
          {
            lang: "typescript",
            label: "@openfiliate/sdk-web (SPA / React)",
            filename: "attribution.ts",
            code: `import { initOpenFiliateWeb } from "@openfiliate/sdk-web/react";

// Reads ?via= and ?promo= from the page address:
export const ofWeb = initOpenFiliateWeb({
  publishableKey: "{{PUBLISHABLE_KEY}}",
  endpoint: "{{TRACKING_ORIGIN}}",
  cookieDomain: ".yourbrand.com",
  consentMode: "opt-in", // keep ids in memory until the visitor accepts
});

// Call this from your consent banner's "accept" button:
export const onConsentAccepted = () => ofWeb.setConsent(true);

// Call this after sign-up. It links the user to the partner and pays nothing by itself:
export const onSignUp = (userId: string, email: string) =>
  ofWeb.identifyCustomer({ externalId: userId, email, subscriptionStatus: "trialing" });`,
          },
        ],
      },
      {
        id: "cpl-leads-and-geo-rules",
        heading: "CPL Lead Bounties & Geo-Targeted Commission Rules",
        paragraphs: [
          "For B2B demo funnels, free-trial signups, or newsletter referrals, configure a rule with `eventKind: \"lead\"` and a flat bounty (e.g. `$5.00` per verified signup). You can also restrict specific commission tiers by ISO-3166 country codes (`countryCodes: [\"US\", \"CA\", \"GB\", \"DE\"]`) so high-LTV regions earn premium payouts while lower-ARPU regions earn localized rates. The country is the sale's `countryCode`, else the one of the click it is credited to. A server that calls the API with a secret key is never taken for the buyer: without either, the sale has no country and rules for countries don't apply.",
          "Pay the bounty only for qualified leads (after a trial, a demo or an approval): link the customer to the partner at sign-up with `POST /v1/leads` (`{ programId, externalId, email, clickId }`), which records the referral but pays nothing. When the lead qualifies, send `POST /v1/conversions` with `eventKind: \"lead\"`, `amountMinor: 0`, the same `customerExternalId` and an `externalOrderId` of your choice (for example `lead_<customer id>`): the lead bounty is paid then, at most once per customer, and later payments from that customer earn the normal commission for the same partner. On a hybrid rule (flat + percentage) the flat amount is the bounty, so it is not paid a second time on the first payment.",
        ],
      },
      {
        id: "signed-identify",
        heading: "Signed identify (stop customer pre-binding)",
        paragraphs: [
          "`of(\"identify\", customerId)` ties a customer to the partner whose link they clicked. Because it runs in the browser with a public key, anyone could call it for guessable customer ids (such as emails) to claim them first. Signed identify closes that: your server signs each customer id and the browser passes the signature along.",
          "In the console go to **Settings** → **Developers** → **Signed identify**, choose **Create secret** (it is shown once) and store it on your server. Compute `identitySignature` as the hex HMAC-SHA256 of the customer id with that secret, send it to the page, call `of(\"identify\", customerId, { identitySignature })` (or `identifyCustomer({ externalId, identitySignature })` in the web SDK), and then turn on **Require a signature on browser identify calls**. From then on unsigned or wrongly signed browser calls get `401 identity_verification_failed`; calls from your server with a secret key don't need a signature. Over the API: `GET`/`PUT /v1/programs/{id}/identify-settings` and `POST /v1/programs/{id}/identify-secret`.",
          "The email is checked too, because later orders can be matched to a customer by email. If you pass `email` from the browser, also pass `emailSignature`: the hex HMAC-SHA256 of the lowercase email with the same secret. Without it the customer is still linked, but the email is not stored (not needed when the customer id is that email).",
        ],
        codeTabs: [
          {
            lang: "javascript",
            label: "Node.js",
            filename: "identify-signature.js",
            code: `import crypto from "node:crypto";

// On your server, for the signed-in user:
const identitySignature = crypto.createHmac("sha256", process.env.OPENFILIATE_IDENTIFY_SECRET).update(user.id).digest("hex");
// In the page: of("identify", user.id, { identitySignature });`,
          },
        ],
      },
      {
        id: "script-attributes-and-consent",
        heading: "Script attributes, consent and Content Security Policy",
        paragraphs: [
          "Every option is a `data-*` attribute on the script tag; only `data-key` is required.",
          "Consent: with `data-consent=\"opt-in\"` the click id and promo code stay in memory (checkout links are still filled in) until you call `of(\"consent\", \"granted\")`. `data-consent=\"gcm\"` waits for Google Consent Mode (`ad_storage`, or `analytics_storage` when `ad_storage` is not set, granted in the `dataLayer`) and `data-consent=\"tcf\"` waits for TCF purpose 1 from your consent banner (`__tcfapi`). Consent Mode defaults for single regions are not told apart: if one region is denied by default, the script waits for everyone until your banner sends an `update`. `of(\"consent\", \"denied\")` deletes the stored click ids, promo code and cookies. With `data-gpc=\"respect\"`, a browser Global Privacy Control signal also holds storage until consent. The Shopify app's theme embed uses `data-consent=\"opt-in\"` and grants consent when Shopify's Customer Privacy API says the shopper allowed marketing.",
          "Short links (`/r/…`) add the click id (`of_cid`) and the program's cookie window in days (`of_w`, kept between 1 and 365) to the landing page URL. The script always stores the latest click and also keeps the first click in the `_of_fclk` cookie (never replaced while it is valid); both are sent with `of(\"identify\")` and `of(\"conversion\")`, and the server credits the one your program's attribution model picks. Checkout links that carry a single id use the latest click unless you set `data-attribution=\"first-touch\"` on the tag.",
          "When a visitor who must be asked first opens a short link (see [EU consent](guide:recipes)), the landing page URL has `of_c=1` and `of_l` (the link's id) instead of a click id, because no click exists yet. The script reports the visit once the visitor agrees and gets the click id then. If your site removes unknown parameters, keep `via`, `of_c` and `of_l`.",
          "Recorded landing URLs never include the `#fragment` or sensitive parameters (`code`, `state`, `token`, `access_token`, `id_token`, `email`, `e`, `password`, `pw`, `auth`, `key`, `secret`, `sig`, `signature`, `session`, `sid`, `sso`, `reset`, `invite`), and the server keeps at most 2 KB of each landing URL and of `sub1`–`sub5`.",
          "Events: `openfiliate:attributed` (`detail: { clickId, couponCode }`) fires on `window` when a partner click is stored, and `openfiliate:coupon` when a promo code is applied.",
          "Content Security Policy: allow the script's address for both scripts and requests: `script-src {{TRACKING_ORIGIN}}; connect-src {{TRACKING_ORIGIN}}`. If you load the script from your own subdomain or `/_of/` path, use that address. If you set `data-endpoint`, allow that address in `connect-src` too. The script URL has no version number: browsers cache it for an hour and the CDN for up to a day, so updates reach your site without changing the tag.",
        ],
        table: {
          headers: ["Attribute", "What it does"],
          rows: [
            ["`data-key`", "Your publishable key (`of_pk_…`). Required."],
            ["`data-endpoint`", "API address, when it differs from where `of.js` loads."],
            ["`data-param`, `data-coupon-param`", "Query parameter names for partner links and promo codes (comma-separated)."],
            ["`data-cookie-domain`", "Cookie domain, for example `.yourbrand.com` to share across subdomains."],
            ["`data-attribution`", "`first-touch` puts the first click on checkout links; `last-touch` stops sending the first click. The program's own model still decides who is credited."],
            ["`data-consent`", "`opt-in`, `gcm` or `tcf` (see above). If you leave it out, the script stores right away, except for EEA, UK and Swiss visitors when the program asks them first (the default for new programs)."],
            ["`data-gpc`", "`respect` honors the browser's Global Privacy Control signal."],
            ["`data-welcome-banner`", "`true` shows the partner and discount banner."],
            ["`data-clean-url`", "`true` removes tracking parameters from the address bar."],
            ["`data-stripe-auto`", "`false` stops adding the click id and code to checkout links and widgets."],
          ],
        },
      },
    ],
  },
  {
    id: "itp-middleware",
    aliases: ["safari-itp", "first-party-cookies", "cname-tracking"],
    category: "attribution",
    categoryLabel: "Web & Mobile Attribution",
    title: "Safari ITP: Keep Referrals Beyond 7 Days",
    shortTitle: "Safari ITP & first-party cookies",
    summary:
      "Safari deletes script-set cookies after 7 days (24 hours for some links). Set the referral cookie from your own server or tracking subdomain so partners keep credit for the whole attribution window.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    callouts: [
      {
        kind: "warning",
        title: "Why script-set cookies expire early in Safari",
        body: "Safari ITP caps `document.cookie` and `localStorage` written via JavaScript to 7 days — and shrinks that cap to 24 hours when URLs carry query parameters from known cross-site trackers. Anyone signing up for a 14-day trial on Safari loses attribution before their trial converts unless your origin server sets an HTTP `Set-Cookie` header.",
      },
      ...SDK_CALLOUTS,
    ],
    sections: [
      {
        id: "origin-server-middleware",
        heading: "Origin Server `Set-Cookie` Middleware (`withTrackingCookie`)",
        paragraphs: [
          "`@openfiliate/sdk-server` ships a Web-standard `Request -> Response` middleware (`withTrackingCookie`) that runs in Cloudflare Workers, Next.js Edge Middleware, Remix, Astro, and Hono.",
          "Whenever a visitor lands with `?via=`, `?ref=`, `?of_cid=`, or `?promo=`, the middleware resolves the click/coupon at the edge with a 2.5s fail-open timeout and appends real `HttpOnly; Secure; SameSite=Lax` origin cookies that last the whole attribution window (30 days unless you changed it).",
          "No SDK? Put tracking on your own subdomain instead (next section): the cookie is then set by a server response on your domain, which Safari keeps for the whole window.",
        ],
        codeTabs: [
          {
            lang: "typescript",
            label: "Next.js Middleware",
            filename: "middleware.ts",
            code: `import { NextResponse, type NextRequest } from "next/server";
import { OpenFiliateServer } from "@openfiliate/sdk-server";

const ofServer = new OpenFiliateServer({
  baseUrl: "{{API_ORIGIN}}",
  publishableKey: "{{PUBLISHABLE_KEY}}",
  secretKey: process.env.OPENFILIATE_SECRET_KEY!,
});

export async function middleware(request: NextRequest) {
  return ofServer.withTrackingCookie(
    request,
    async (_req, attribution) => {
      const res = NextResponse.next();
      if (attribution.clickId) res.headers.set("x-of-click-id", attribution.clickId);
      return res;
    },
    {
      cookieDomain: ".yourbrand.com",
      visitorCountry: request.headers.get("x-vercel-ip-country"), // set by Vercel
      consentGiven: request.cookies.get("marketing_consent")?.value === "yes", // your banner's cookie
    },
  );
}`,
          },
          {
            lang: "typescript",
            label: "Cloudflare Workers / Hono",
            filename: "src/index.ts",
            code: `import { Hono } from "hono";
import { OpenFiliateServer } from "@openfiliate/sdk-server";

const app = new Hono<{ Bindings: { OPENFILIATE_SECRET_KEY: string } }>();

app.use("*", async (c, next) => {
  const ofServer = new OpenFiliateServer({
    baseUrl: "{{API_ORIGIN}}",
    publishableKey: "{{PUBLISHABLE_KEY}}",
    secretKey: c.env.OPENFILIATE_SECRET_KEY,
  });
  const res = await ofServer.withTrackingCookie(
    c.req.raw,
    async () => {
      await next();
      return c.res;
    },
    { consentGiven: /(?:^|;\\s*)marketing_consent=yes/.test(c.req.header("Cookie") ?? "") }, // your banner's cookie
  );
  c.res = undefined; // Hono ignores a returned response after next(), so set it here
  c.res = res;
});`,
          },
        ],
      },
      {
        id: "first-party-tracking-cname",
        heading: "First-Party CNAME (`t.yourbrand.com` & `go.yourbrand.com`)",
        paragraphs: [
          "Pair origin middleware with a custom `tracking_cname` (`t.yourbrand.com -> cname.openfiliate.com`) or a first-party `/_of/*` Next.js/Cloudflare rewrite so browser script loads (`https://t.yourbrand.com/of.js` or `/_of/of.js`) and SDK calls never touch third-party domains or ad-block filter lists.",
        ],
      },
    ],
  },
  {
    id: "web-coupons",
    aliases: ["webCoupons", "coupons", "promo-codes", "safelinks"],
    category: "attribution",
    categoryLabel: "Web & Mobile Attribution",
    title: "Website Promo Codes, Safelinks & Leak Defense",
    shortTitle: "Website Promo Codes",
    summary:
      "Let creators share codes they can say out loud, with no link needed: drop-in promo boxes, redemption limits, and automatic rotation when a code leaks to coupon sites.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "three-web-coupon-flows",
        heading: "Linkless Checkouts, Auto-Apply Links & Custom Promo Widgets",
        paragraphs: [
          "Spoken creator codes on YouTube, podcasts, and TikTok rarely involve link clicks. OpenFiliate supports three complementary web promo flows simultaneously:",
        ],
        steps: [
          "Linkless Native Checkout: Buyers type `MAYA20` directly inside Stripe Checkout (`allow_promotion_codes: true`), Shopify, Polar, Lemon Squeezy, or Paddle — incoming webhooks credit initial and recurring revenue automatically.",
          "Auto-Apply Promo URLs: Share `https://yourbrand.com/pricing?promo=MAYA20` — `of.js` validates `MAYA20`, stores it for the program's cookie window (30 days by default), shows the discount banner if you set `data-welcome-banner=\"true\"`, and prefills checkout.",
          "Custom Web Checkout Widget: Drop `<form data-of-coupon-widget>` into any page or call `await window.of(\"coupon\", \"MAYA20\")` in React/Vue.",
        ],
        codeTabs: [
          {
            lang: "html",
            label: "Promo box (no extra JavaScript)",
            filename: "checkout.html",
            code: `<form data-of-coupon-widget>
  <input placeholder="Enter creator code (e.g. MAYA20)" data-of-coupon-input />
  <button type="submit">Apply Discount</button>
  <span data-of-coupon-status aria-live="polite"></span>
</form>`,
          },
          {
            lang: "typescript",
            label: "Programmatic Validation",
            filename: "PromoBox.tsx",
            code: `const res = await window.of("coupon", "MAYA20");
if (res.valid) {
  console.log("Applied:", res.discountLabel, res.stripePromotionCodeId);
}`,
          },
        ],
      },
      {
        id: "safelinks-and-leak-rotation",
        heading: "Dynamic Single-Use Safelinks & 1-Click Leaked Code Rotation",
        paragraphs: [
          "Browser coupon-scraper extensions (`joinhoney.com`, `capitaloneshopping.com`, `retailmenot.com`) scrape static creator codes and inject them on organic checkouts, cannibalizing margin.",
          "Enable **Safelinks** (`/v1/sdk/safelinks/mint`) to mint short-lived, single-use checkout codes on genuine partner clicks while rejecting requests from `blockedReferrers`. If a static podcast code ever leaks onto an aggregator site, trigger `POST /v1/coupons/:id/rotate` (or, on OpenFiliate Cloud, choose **Replace code (it leaked)** in the code's menu under **Partners** → **Promo codes**, or ask an AI assistant to use the `rotate_leaked_coupon` MCP tool) to retire the old code at once, deactivate it upstream in Stripe/Shopify, and notify the creator of their fresh code.",
        ],
      },
      {
        id: "web-only-creator-codes-step-by-step",
        heading: "Creator Codes for Web-Only Products, Step by Step",
        paragraphs: [
          "Use this when a creator says \"use code MAYA20\" in a video or podcast and viewers buy on your website without clicking any link. No link click is needed: the code itself credits the creator, and every renewal of that subscription keeps paying them.",
        ],
        steps: [
          "Connect your checkout once: Stripe (add your Stripe secret key and the ID of ONE shared coupon, e.g. 20% off, to the Stripe connector), Shopify, Paddle, Lemon Squeezy, Polar, WooCommerce, or any other provider through the Custom connector.",
          "Create one code per creator in Console → Partners → Promo codes (or `POST /v1/coupons`). Codes are case-insensitive (`maya20` = `MAYA20`), 3-24 letters/digits, and each code belongs to exactly one partner. If you saved a Stripe secret key and a shared Stripe coupon in the Stripe connection, OpenFiliate creates the matching Stripe promotion code for you (limited to first-time customers by default); codes you created yourself in Stripe or Shopify are matched by their text.",
          "Turn on codes at checkout: Stripe Checkout `allow_promotion_codes: true` (Payment Links: \"Allow promotion codes\"), Shopify discount codes, or your own promo box with `of.js` (`<form data-of-coupon-widget>` or `await of(\"coupon\", code)`).",
          "Give the creator their code and their vanity link `{{SHORT_ORIGIN}}/c/{{PROGRAM_ID}}/MAYA20` for the bio or description. It opens your site with `?promo=MAYA20`, so the discount is pre-filled and remembered even if the buyer never retypes it.",
          "Buyer pays: the provider webhook (`checkout.session.completed` / `invoice.paid` with `discounts[].promotion_code`, Shopify `discount_codes`, Paddle/Lemon Squeezy/Polar/WooCommerce discount fields) or your server call (`POST /v1/conversions` with `couponCode`) records the sale for the creator. Refunds and chargebacks claw the commission back automatically.",
        ],
      },
      {
        id: "vanity-promo-links",
        heading: "Vanity Promo Links (`/c/PROGRAM_ID/CODE` and `?promo=CODE`)",
        paragraphs: [
          "`{{SHORT_ORIGIN}}/c/{{PROGRAM_ID}}/MAYA20` redirects to the program's landing URL with `?promo=MAYA20` (campaign tags like `utm_source` and `sub1` are kept). It only works for an active, unexpired code of an active partner in your workspace and never takes a destination from the URL, so it cannot be abused as an open redirect. Unknown or retired codes return 404 (or your domain's not-found URL). On your own short link domain you can leave out the program ID: `https://go.yourbrand.com/c/MAYA20`. Test-mode codes don't work in these links.",
          "You can also share `https://yourbrand.com/pricing?promo=MAYA20` directly. On that page `of.js` validates the code, stores it for the cookie window, shows the optional discount banner, fills `<input data-of-coupon-input>` fields, adds `prefilled_promo_code` to Stripe Payment Links, `/discount/CODE` to Shopify checkout links and the discount field to Paddle, Lemon Squeezy and Polar checkouts. Change the query parameter names with `data-coupon-param` on the script tag.",
        ],
      },
      {
        id: "code-vs-link-precedence",
        heading: "Which Partner Wins When Both a Link and a Code Exist",
        paragraphs: [
          "Default rule (`coupon_vs_click_priority = coupon_wins`, the same choice most creator platforms make): the code the buyer actually used beats a referral cookie from a different partner, because it is the stronger signal of who drove the purchase. If the click and the code belong to the same partner, it is one sale for that partner. You can switch a program to `click_wins` or `split_50_50`.",
          "An existing paying customer stays with the partner who first referred them (renewals keep paying that partner); a code from someone else does not steal them unless you allow re-attribution after churn. Codes marked new-customers-only are ignored for existing customers.",
        ],
        table: {
          headers: ["Situation", "Result"],
          rows: [
            ["Code only (no click)", "Code owner is credited"],
            ["Click from A + code of A", "A is credited once"],
            ["Click from A + code of B", "B (coupon_wins, default); A with click_wins; 50/50 with split_50_50"],
            ["House code only (e.g. BLACKFRIDAY, not a partner code)", "Nobody is credited"],
            ["House code stacked with a partner code or click", "Credited unless the program disallows house-promo stacking or lists that code as non-commissionable"],
            ["Paused, expired, used-up or rotated (leaked) code", "Rejected: `of.js`/validate returns `inactive`, `expired`, `max_redemptions_reached` or `rotated`; webhooks do not credit it"],
          ],
        },
      },
      {
        id: "creator-disclosure",
        heading: "Disclosure Tip for Creators (FTC / ASA)",
        paragraphs: [
          "A personal discount code is a paid relationship. Ask creators to say it clearly where viewers will see it: \"#ad\" or \"Paid partnership with Brand\" in the video itself and at the top of the description, before the \"more\" cut-off. Vague tags such as \"#sp\" or \"#ambassador\" are not enough under the US FTC Endorsement Guides, and the UK ASA treats posts with affiliate codes or links as ads that need an upfront \"Ad\" label.",
        ],
      },
    ],
  },
  ...SIGNUP_GUIDES,
  {
    id: "mobile",
    aliases: ["mobile-sdks", "ios", "android", "mobile-apps"],
    category: "attribution",
    categoryLabel: "Web & Mobile Attribution",
    title: "Mobile Apps: Partner Codes Without IDFA",
    shortTitle: "Mobile apps",
    summary:
      "Let partners promote your iOS and Android app with codes and links, with no IDFA and no ATT prompt; purchases are then recorded from the App Store, Google Play, RevenueCat or Adapty.",
    readingMinutes: 8,
    surfaces: ["cloud", "oss"],
    callouts: [
      {
        kind: "security",
        title: "No IDFA, no ATT prompt, no fingerprinting",
        body: "OpenFiliate never collects IDFA, never triggers an ATT prompt, and never uses probabilistic IP/device fingerprinting. Attribution binds deterministically via creator promo codes, Universal Links / App Links, StoreKit 2 `appAccountToken` (UUIDv5), and Google Play `obfuscatedAccountId`.",
      },
      ...SDK_CALLOUTS,
    ],
    sections: [
      {
        id: "react-native-and-native-sdks",
        heading: "Redeem In-App Creator Codes & Present Discounted Offerings",
        paragraphs: [
          "Add an \"Enter creator code\" field to your app. Redeeming a code (`POST /v1/sdk/coupons/redeem` with your publishable key, or `redeemCoupon` in the SDKs) checks the code, links the user to the partner for this purchase and every renewal, and returns the offer your paywall should show: `mobileOfferingKey` (RevenueCat or Adapty), `appleOfferIdentifier` and `googlePlayOfferId`.",
          "When a program's landing page is an App Store or Google Play page, partners share their short link instead of a `?via=` link, because the stores ignore `via`. The short link counts the click and shows a page with the partner's promo code to copy, then opens the store. On a computer the page links to both stores. The sale is credited when the buyer redeems the code in your app. On Android the store link also carries the code to your app (Play Install Referrer), so you can fill it in for the buyer.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "REST (any platform)",
            filename: "redeem.sh",
            code: `curl -X POST "{{TRACKING_ORIGIN}}/v1/sdk/coupons/redeem" \\
  -H "Authorization: Bearer {{PUBLISHABLE_KEY}}" \\
  -H "Content-Type: application/json" \\
  -d '{ "code": "MAYA20", "customerExternalId": "user_42", "platform": "ios", "appBundleId": "com.yourbrand.app" }'

# Response (abridged): { "valid": true, "mobileOfferingKey": "creators", "appleOfferIdentifier": "creators_20",
#   "googlePlayOfferId": "creators-20", "appleAppAccountTokenUuid": "…", "googleObfuscatedAccountId": "…" }`,
          },
          {
            lang: "typescript",
            label: "React Native / Expo",
            filename: "PaywallScreen.tsx",
            code: `import { OpenFiliateMobile } from "@openfiliate/sdk-mobile";
import { Platform } from "react-native";
import Purchases from "react-native-purchases";

const ofMobile = new OpenFiliateMobile({
  endpoint: "{{TRACKING_ORIGIN}}",
  publishableKey: "{{PUBLISHABLE_KEY}}",
});

export async function applyCreatorCode(code: string, appUserId: string) {
  const res = await ofMobile.redeemCoupon({
    code,
    appUserId,
    platform: Platform.OS === "android" ? "android" : "ios",
  });
  if (!res.valid) throw new Error(res.reason ?? "Invalid code");

  // Forward attribution attributes to RevenueCat & unlock creator offering:
  if (res.rewardPayload?.subscriberAttributes) {
    await Purchases.setAttributes(res.rewardPayload.subscriberAttributes);
  }
  const offerings = await Purchases.getOfferings();
  const key = res.mobileOfferingKey; // null when the program has no in-app offer
  return (key ? offerings.all[key] : null) ?? offerings.current;
}`,
          },
          {
            lang: "swift",
            label: "Swift (OpenFiliateKit + StoreKit 2)",
            filename: "PaywallViewModel.swift",
            code: `import OpenFiliateKit
import StoreKit

let ofMobile = OpenFiliateMobileClient(
    publishableKey: "{{PUBLISHABLE_KEY}}",
    endpoint: URL(string: "{{TRACKING_ORIGIN}}")!
)

let res = try await ofMobile.redeemCode("MAYA20", appUserId: currentUserId)
var options: Set<Product.PurchaseOption> = []
if let tokenStr = res.appleAppAccountTokenUuid, let appAccountToken = UUID(uuidString: tokenStr) {
    options.insert(.appAccountToken(appAccountToken))
}
let result = try await product.purchase(options: options)`,
          },
          {
            lang: "kotlin",
            label: "Kotlin (Play Billing)",
            filename: "BillingManager.kt",
            code: `import com.openfiliate.android.OpenFiliateAndroid

val ofAndroid = OpenFiliateAndroid(publishableKey = "{{PUBLISHABLE_KEY}}", endpoint = "{{TRACKING_ORIGIN}}")

// redeemCode is a suspend function: call it from a coroutine
lifecycleScope.launch {
    val redemption = ofAndroid.redeemCode("MAYA20", appUserId = currentUserId)

    val billingFlowParams = BillingFlowParams.newBuilder()
        .setProductDetailsParamsList(productDetailsParamsList)
        .setObfuscatedAccountId(OpenFiliateAndroid.deriveGoogleObfuscatedAccountId(currentUserId))
        .build()
    billingClient.launchBillingFlow(activity, billingFlowParams)
}`,
          },
          {
            lang: "dart",
            label: "Flutter (Dart)",
            filename: "paywall_service.dart",
            code: `import 'package:openfiliate_flutter/openfiliate_flutter.dart';

final ofFlutter = OpenFiliateFlutter(
  publishableKey: '{{PUBLISHABLE_KEY}}',
  endpoint: '{{TRACKING_ORIGIN}}',
);

final res = await ofFlutter.redeemCode(code: 'MAYA20', appUserId: currentUserId);
if (res.valid) {
  // Show the offer: res.mobileOfferingKey, res.appleOfferIdentifier or res.googlePlayOfferId
}`,
          },
        ],
      },
      {
        id: "one-offer",
        heading: "Set Up the Discount Once",
        paragraphs: [
          "All partners can share one store offer. The code typed in your app says who gets the credit, so you never create anything in the stores for a new partner.",
          "Avoid one store offer code per partner. Apple allows only a few active offers per subscription, and its notifications name the offer, not the code the buyer typed. A purchase made with a store code, without a code typed in your app, is credited only when that offer belongs to one partner.",
        ],
        steps: [
          "Create one offer, for example 20% off the first year, in App Store Connect and the Play Console. With RevenueCat or Adapty, create an offering or placement that shows it.",
          "Open your program's settings → **Mobile app**. Add your store links and the names of that offer.",
          "Give each partner a code under **Partners** → **Promo codes**. Every code unlocks the program's offer. If one partner's customers get a different discount, set it on that code under **Advanced**.",
        ],
        bullets: [
          "Without an offer, codes still credit the partner; they just give no discount.",
        ],
      },
      {
        id: "ask-for-the-code",
        heading: "Ask for the Code at the Right Moment",
        paragraphs: [
          "When a code is refused, `valid` is `false` and `reason` says why. Show a short message for each:",
        ],
        bullets: [
          "Ask during onboarding, before the paywall, and keep the field on the paywall and in the settings.",
          "Use the same user ID for the code and the purchase. If people can buy before they sign in, call RevenueCat's `logIn` or Adapty's `identify` afterwards: OpenFiliate joins the anonymous ID with the user's.",
          "A purchase made up to one hour before the code was typed is credited as well.",
        ],
        table: {
          headers: ["`reason`", "What to tell the buyer"],
          rows: [
            ["`not_found`", "This code doesn't exist. Check the spelling."],
            ["`inactive`, `rotated`, `program_inactive`", "This code is no longer active."],
            ["`expired`", "This code has expired."],
            ["`max_redemptions_reached`", "This code has been used up."],
            ["`customer_not_eligible`", "This code is for new customers only."],
            ["`rate_limited`", "Too many tries. Please wait ten minutes."],
          ],
        },
      },
      {
        id: "record-purchases",
        heading: "Record the Purchases",
        paragraphs: [
          "The app only links the buyer to the partner. Purchases, renewals and refunds are reported by the store or your billing service; connect whichever you use: [Apple App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat) or [Adapty](guide:adapty) (each article lists the events it records). Apple's and Google's 15% or 30% fee is subtracted before the commission is calculated. This is the default. Under **Pay commission on** in the program's settings you can choose the order amount minus tax instead (store fees then stay in), or the full order amount.",
          "Language-specific details: [Swift](guide:sdk-swift), [Kotlin](guide:sdk-kotlin), [React Native](guide:sdk-react-native) and [Flutter](guide:sdk-flutter).",
        ],
      },
      {
        id: "test-app-codes",
        heading: "Test the Whole Path",
        paragraphs: [
          "If the sale isn't credited, open the connection under **Integrations** → **Recent events**. It shows each event and the reason:",
        ],
        steps: [
          "Switch to test mode, add a test partner and give them a code.",
          "Put the test publishable key (`of_pk_test_…`) in your debug build. Redeem the code, then buy with a sandbox account.",
          "The sale appears under **Orders** in test mode. Before the release, put the live key in the app and create the codes in live mode.",
        ],
        table: {
          headers: ["Reason", "What to do"],
          rows: [
            ["No partner code was found", "The purchase has another user ID than the code, or nobody typed a code. Compare the two IDs."],
            ["The code was typed in the other mode", "A debug build has the live key, or the released app has the test key."],
            ["The store offer is shared", "The buyer redeemed a store code. Ask for the partner's code in your app."],
            ["The store didn't send the price", "For Google Play, check the service account and its permissions. The customer stays linked to the partner."],
          ],
        },
      },
    ],
  },
  RECIPES_GUIDE,
  ...SDK_GUIDES,
  {
    id: "ecommerce-mor",
    aliases: ["payment-providers", "providers", "billing-providers", "any-payment-provider"],
    category: "commerce",
    categoryLabel: "Payment Providers",
    title: "Payment Providers: Pick Your Setup",
    shortTitle: "Overview",
    summary:
      "Which article to follow for your payment provider: native connections, no-code webhook sources for any provider, mobile stores, or reporting from your own server.",
    readingMinutes: 3,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "choose",
        heading: "Choose Your Provider",
        paragraphs: [
          "Every setup ends the same way: partner links and promo codes are credited, renewals keep paying the partner who brought the customer, refunds and chargebacks take the commission back, and test mode never pays out. Pick the article for how you take payments:",
        ],
        table: {
          headers: ["You take payments with", "How to connect"],
          rows: [
            ["[Stripe](guide:billing)", "Connect with Stripe (self-hosted: paste a webhook secret)"],
            ["[Shopify](guide:shopify)", "Install the Shopify app"],
            ["[WordPress & WooCommerce](guide:woocommerce)", "Install the WordPress plugin"],
            ["[Polar](guide:polar)", "Paste a webhook secret"],
            ["[Paddle](guide:paddle)", "Paste a webhook secret"],
            ["[Lemon Squeezy](guide:lemonsqueezy)", "Paste a webhook secret"],
            ["[Chargebee](guide:chargebee)", "Paste one webhook address, a username and a password"],
            ["[Creem](guide:creem)", "No code: paste one webhook address"],
            ["[Dodo Payments](guide:dodo-payments)", "No code: paste one webhook address"],
            ["[Razorpay](guide:razorpay)", "No code: paste one webhook address"],
            ["[Clink, a regional gateway, or any provider with webhooks](guide:any-provider)", "No code: map its fields from a test delivery"],
            ["[Gumroad, PayPal, Braintree or your own billing](guide:server-events)", "API call or signed event"],
            ["[App Store](guide:app-store), [Google Play](guide:google-play), [RevenueCat](guide:revenuecat), [Adapty](guide:adapty)", "Store or billing-service webhooks"],
          ],
        },
      },
      {
        id: "mor-tax-and-fees",
        heading: "Taxes, Fees and Merchants of Record",
        paragraphs: [
          "Commissions are calculated on what you actually keep. Tax is excluded; merchants of record (Polar, Paddle, Lemon Squeezy, Creem) collect and remit sales tax and VAT, and that tax is never commissioned. App stores' 15% or 30% fee is subtracted too. Gift-card tender on Shopify orders is not commissioned. This is the default. Under **Pay commission on** in the program's settings you can choose the order amount minus tax instead (store fees then stay in), or the full order amount.",
          "Amounts in other currencies are converted to your program's currency at the rate on the day of the sale, and refunds use the same rate, so a refund never takes back more than was paid.",
        ],
      },
    ],
  },
  {
    id: "billing",
    aliases: ["stripe", "subscriptions", "renewals-refunds"],
    category: "commerce",
    categoryLabel: "Payment Providers",
    title: "Stripe",
    shortTitle: "Stripe",
    summary:
      "Connect Stripe from the console: checkouts, subscription renewals and promotion codes are credited to partners, and refunds, credit notes and disputes take the commission back.",
    readingMinutes: 7,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "stripe-checkout-and-webhooks",
        heading: "Connect Stripe and pass the referral",
        paragraphs: [
          "On OpenFiliate Cloud, go to **Integrations** → Stripe → **Connect with Stripe**, sign in to Stripe and approve access. There is no webhook to set up. On a self-hosted instance, add the webhook address and paste its signing secret `whsec_…` under **Settings** → **Developers**. Also save a restricted Stripe API key that can read invoices, with `POST /v1/connectors` (`{ \"programId\": \"prg_…\", \"provider\": \"stripe\", \"webhookSecret\": \"\", \"stripeApiKey\": \"rk_live_…\" }`). Without it, on Stripe API versions from 2025-03-31, refunds and disputes of subscription payments don't take the commission back. OpenFiliate reads Stripe's payment events, including `checkout.session.completed`, `invoice.paid`, `charge.refunded`, `credit_note.created` and `charge.dispute.closed`.",
          "If you use Stripe Payment Links or `<stripe-pricing-table>`, `of.js` injects `client_reference_id` automatically. If you create Checkout Sessions on your server, read the `_of_clk` (click ID) and `_of_cpn` (promo code) cookies and pass them as `of_click_id` and `of_coupon_code` in `metadata` and `subscription_data.metadata`. No OpenFiliate package is needed:",
        ],
        codeTabs: [
          {
            lang: "typescript",
            label: "Node.js",
            filename: "create-checkout.ts",
            code: `import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);

// Reads one cookie from the request (set by the OpenFiliate tracking code on your domain).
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
            lang: "python",
            label: "Python",
            filename: "create_checkout.py",
            code: `import stripe

def create_checkout(request, user_id: str):
    of_metadata = {
        "of_click_id": request.cookies.get("_of_clk", ""),
        "of_coupon_code": request.cookies.get("_of_cpn", ""),
        "customer_external_id": user_id,
    }
    return stripe.checkout.Session.create(
        mode="subscription",
        line_items=[{"price": "price_pro_monthly", "quantity": 1}],
        allow_promotion_codes=True,
        metadata=of_metadata,
        subscription_data={"metadata": of_metadata},
        success_url="https://yourbrand.com/app?checkout=success",
        cancel_url="https://yourbrand.com/pricing",
    )`,
          },
          {
            lang: "go",
            label: "Go (stripe-go)",
            filename: "checkout.go",
            code: `cookie := func(name string) string {
	if c, err := r.Cookie(name); err == nil {
		return c.Value
	}
	return ""
}
meta := map[string]string{
	"of_click_id":          cookie("_of_clk"),
	"of_coupon_code":       cookie("_of_cpn"),
	"customer_external_id": userID,
}
params := &stripe.CheckoutSessionParams{
	Mode:                stripe.String(string(stripe.CheckoutSessionModeSubscription)),
	AllowPromotionCodes: stripe.Bool(true),
	SubscriptionData:    &stripe.CheckoutSessionSubscriptionDataParams{Metadata: meta},
	SuccessURL:          stripe.String("https://yourbrand.com/app?checkout=success"),
	CancelURL:           stripe.String("https://yourbrand.com/pricing"),
}
for k, v := range meta {
	params.AddMetadata(k, v)
}`,
          },
          {
            lang: "php",
            label: "PHP (stripe-php)",
            filename: "CheckoutController.php",
            code: `<?php
use Stripe\\StripeClient;

$ofMetadata = [
    'of_click_id' => $_COOKIE['_of_clk'] ?? '',
    'of_coupon_code' => $_COOKIE['_of_cpn'] ?? '',
    'customer_external_id' => $userId,
];
$stripe = new StripeClient(getenv('STRIPE_SECRET_KEY'));
$session = $stripe->checkout->sessions->create([
    'mode' => 'subscription',
    'line_items' => [['price' => 'price_pro_monthly', 'quantity' => 1]],
    'allow_promotion_codes' => true,
    'metadata' => $ofMetadata,
    'subscription_data' => ['metadata' => $ofMetadata],
    'success_url' => 'https://yourbrand.com/app?checkout=success',
    'cancel_url' => 'https://yourbrand.com/pricing',
]);`,
          },
          {
            lang: "ruby",
            label: "Ruby (Rails / stripe)",
            filename: "checkouts_controller.rb",
            code: `of_metadata = {
  of_click_id: cookies[:_of_clk].to_s,
  of_coupon_code: cookies[:_of_cpn].to_s,
  customer_external_id: current_user.id
}
session = Stripe::Checkout::Session.create(
  mode: "subscription",
  line_items: [{ price: "price_pro_monthly", quantity: 1 }],
  allow_promotion_codes: true,
  metadata: of_metadata,
  subscription_data: { metadata: of_metadata },
  success_url: "https://yourbrand.com/app?checkout=success",
  cancel_url: "https://yourbrand.com/pricing"
)`,
          },
        ],
      },
      {
        id: "refunds-credit-notes-disputes",
        heading: "Commissions, refunds, credit notes and disputes",
        paragraphs: [
          "No rule, no commission: a payment that no commission rule covers credits nothing. There is no hidden default rate, so set your program's default rate under **Programs** → program settings → **Reward**.",
          "Commissions are calculated without tax (`total_tax_amounts` is left out). A new commission is pending for your program's hold period (the refund wait), then becomes payable. Stripe test-mode payments are recorded in test mode and never pay out.",
          "When a `charge.refunded` or `credit_note.created` event arrives, for example a 40% partial refund, OpenFiliate takes back the same share of the commission (a refund clawback). During the hold this reduces or cancels the pending commission. After the hold it is taken from the partner's balance, which can go negative and is recovered from later earnings. See [Payouts](guide:payouts). A credit note counts only for money you paid back outside Stripe: one issued before the invoice was paid, or added to the customer's balance, already makes a payment smaller.",
          "A dispute (`charge.dispute.created`) takes the commission back like a refund. If the dispute closes in your favor (`charge.dispute.closed` with `status: \"won\"`), the commission is restored, without counting it twice. An inquiry (a dispute whose status starts with `warning_`) moves no money, so it leaves the commission alone unless it becomes a chargeback.",
          "Your program's refund policy can narrow this: `until_paid` lets partners keep commission that has already been paid, and `within_days` takes commission back only for refunds within `refundClawbackDays` of the sale (`refundClawbackPolicy` on `PATCH /v1/programs/{id}`, or **Programs** → program settings → **Rules** → **When a sale is refunded**). Chargebacks always take the commission back. Partners see the policy in their portal.",
        ],
      },
      {
        id: "stripe-dashboard-app",
        heading: "The OpenFiliate app in your Stripe Dashboard",
        paragraphs: [
          "On OpenFiliate Cloud, the OpenFiliate app for the Stripe Dashboard (`com.openfiliate.partner-attribution`) shows partners and commissions next to your Stripe data. When the app is available in the Stripe App Marketplace, install it from there on the Stripe account you connected to OpenFiliate. It is optional: connecting Stripe is what records sales.",
          "Version 1.6.0 also lets OpenFiliate pay partners from your Stripe balance (see [Payouts](guide:payouts)). You always start payouts from the OpenFiliate console, never from the Stripe app.",
        ],
        table: {
          headers: ["Stripe page", "What you see and can do"],
          rows: [
            ["Home", "An overview of your program: revenue from referrals in the last 30 days, active partners, commissions on hold and commissions ready to pay. A review queue lets you approve or reject commissions, or approve the oldest 10 at once with **Approve oldest 10**."],
            ["Customer", "The referring partner, with their link and promo codes. Assign or remove the partner, give the partner a bonus, create a Stripe promo code for the partner, or add credit to the customer's balance."],
            ["Invoice", "The invoice's commission. Approve or reject it, or credit this invoice and future renewals to a partner."],
            ["Subscription", "The commission on renewals and how many renewals were counted. Give a renewal bonus or assign a partner."],
            ["Payment", "The payment's commission. Approve or reject it, change the amount, or credit the payment to a partner."],
          ],
        },
      },
    ],
  },
  {
    id: "shopify",
    aliases: ["shopify-app", "shopify-pos", "web-pixel"],
    category: "commerce",
    categoryLabel: "Payment Providers",
    title: "Shopify",
    shortTitle: "Shopify & POS",
    summary:
      "Connect your Shopify store to credit orders from partner links and codes, take back commissions on refunds, and add OpenFiliate to checkout, the thank-you page, customer accounts and POS.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "install-and-connect",
        heading: "Install and connect",
        paragraphs: [
          "The OpenFiliate Shopify app (**OpenFiliate Affiliate Program**) credits orders from partner links and promo codes to your partners, takes commissions back on refunds and cancellations, and adds optional blocks to your store. You don't add any code to your theme.",
          "On OpenFiliate Cloud, connect your store from the console with the steps below. When the app is listed in the Shopify App Store, you can also install it from there: Shopify installs it and opens it inside your Shopify admin, and your OpenFiliate plan (Free, Growth, Scale or Enterprise) is billed through Shopify. Self-hosted instances connect Shopify through a webhook instead (see [Pointing webhooks at your instance]({{DOCS_ORIGIN}}/oss/webhooks-sdks)).",
        ],
        steps: [
          "In the console, go to **Integrations** → Shopify, enter your store address (`yourstore.myshopify.com`) and choose **Connect**.",
          "Shopify opens: review the permissions and install the app. You return to the console with the store connected. The app reads your orders but never edits them, so it doesn't ask for permission to change them (no `write_orders` scope).",
          "Connecting sets up the order (`orders/paid`), refund (`refunds/create`), cancellation (`orders/cancelled`) and privacy webhooks and the **OpenFiliate referral tracking** web pixel for you. Your partners' live promo codes are created in Shopify as discount codes.",
          "If you haven't yet, set your program's commission under **Programs** → program settings → **Reward**. A sale that no commission rule covers earns nothing.",
        ],
      },
      {
        id: "orders-and-codes",
        heading: "How orders and codes are credited",
        paragraphs: [
          "The **OpenFiliate referral tracking** web pixel records partner clicks (`?via=<handle>`) and codes (`?promo=CODE`) by itself, without theme edits. It runs only for shoppers who allowed analytics and marketing tracking. The **OpenFiliate tracking** theme app embed is optional: it shows a welcome banner and copies the click and code into the cart. Turn it on in Shopify under **Online Store** → **Themes** → **Customize** → **App embeds**.",
          "Partner discounts are ordinary Shopify discount codes. Promo codes you create for partners in OpenFiliate (**Partners** → **Promo codes**) are created in Shopify for you, and shoppers enter them at checkout as usual. Orders are matched to partners by the code's text. If your store already has its own discount with the same code, choose another code: OpenFiliate never takes over or changes discounts you made yourself. Test-mode codes are never created in Shopify.",
          "Commissions are calculated on the order subtotal after discounts, without tax, shipping or gift-card tender. No rule, no commission: a sale that no commission rule covers credits nothing. There is no hidden default rate, so set your program's default rate under **Programs** → program settings → **Reward**.",
        ],
      },
      {
        id: "refunds-and-holds",
        heading: "Refunds, cancellations and pending commissions",
        paragraphs: [
          "A new commission is pending for your program's hold period (the refund wait), then becomes payable. A refund or cancellation in Shopify during the hold reduces or cancels the pending commission. After the hold, the amount is taken back from the partner's balance, which can go negative and is recovered from later earnings. See [Payouts](guide:payouts).",
          "Orders paid through Shopify's test gateway are recorded in test mode and never pay out.",
        ],
      },
      {
        id: "verify",
        heading: "Check that it works",
        steps: [
          "Switch the console to **Test** and add a test partner (see [Test mode](guide:test-mode)).",
          "Open your store with `?via=<handle>` of that partner. To try a code instead, create a discount code with the same text in Shopify, because test-mode codes are not created there for you.",
          "Pay with Shopify's test gateway (in a development store, or with test mode turned on in Shopify payments). Orders paid through the test gateway are recorded in OpenFiliate test mode.",
          "The order appears under **Orders** with the partner's commission. Refund or cancel it in Shopify and the commission is reduced or cancelled.",
        ],
        paragraphs: [],
      },
      {
        id: "shopify-eight-surfaces",
        heading: "What the app adds to Shopify (8 extensions)",
        paragraphs: [
          "The app (OpenFiliate Cloud) has eight extensions. The web pixel works as soon as you connect; add the other blocks you want in Shopify's editors.",
        ],
        table: {
          headers: ["Extension", "Where", "What it does"],
          rows: [
            ["OpenFiliate referral tracking", "Web pixel", "Records partner clicks and codes through checkout, without theme edits, for shoppers who allowed analytics and marketing tracking."],
            ["OpenFiliate storefront", "Theme app embed and block", "The optional **OpenFiliate tracking** embed (welcome banner; copies the click and code into the cart) and a creator storefront block."],
            ["OpenFiliate creator code at checkout", "Checkout block", "Lets shoppers enter or confirm a creator code at checkout."],
            ["OpenFiliate refer a friend", "Thank-you and order-status pages", "Invites buyers to join your program and share their own link. It can also ask shoppers who referred them."],
            ["OpenFiliate referral rewards", "Customer accounts", "A referral card on the customer's Orders page; partners can turn their earnings into store credit."],
            ["OpenFiliate order referral", "Admin order details", "Shows the referring partner, code and commission on the order."],
            ["OpenFiliate creator code", "Shopify POS", "Lets staff credit an in-store sale to a partner's code."],
            ["Shopify Flow", "Flow triggers and action", "Triggers \"Partner joined\" and \"Referred order paid\"; action \"Give an OpenFiliate partner a bonus\"."],
          ],
        },
      },
    ],
  },
  ...PROVIDER_GUIDES,
  ...PARTNER_GUIDES,
  PAYOUTS_GUIDE,
  {
    id: "ledger-payouts",
    aliases: ["ledger", "double-entry", "wise", "usdc", "payout-rails"],
    category: "finance-tax",
    categoryLabel: "Ledger, Payouts & Tax",
    title: "Ledger and Payout Options",
    shortTitle: "Ledger & Global Payouts",
    summary:
      "Every commission is recorded in a balanced double-entry ledger. Pay partners in one batch through Stripe Connect, Wise, PayPal or USDC, or export a file and pay them yourself.",
    readingMinutes: 8,
    surfaces: ["cloud", "oss"],
    callouts: [
      {
        kind: "security",
        title: "Every entry balances",
        body: "Each accrual, hold release, refund, payout and returned payment is written as one ledger transaction whose debits equal its credits, and it is refused otherwise. Changes for a program are applied one at a time, so two events can never pay the same money twice.",
      },
    ],
    sections: [
      {
        id: "six-account-chart",
        heading: "Ledger accounts and the commission lifecycle",
        paragraphs: [
          "Each program has its own ledger (one for live, one for test). Partner balances live in three accounts per partner: `AFF_PENDING:{id}` (in the hold period), `AFF_PAYABLE:{id}` (can be paid) and `AFF_LOCKED:{id}` (in a payout run). Your side uses `MERCHANT_EXPENSE_PENDING`, `MERCHANT_EXPENSE_APPROVED`, `PAYOUT_CLEARING`, `TAX_WITHHOLDING_PAYABLE` and `BAD_DEBT_CLAWBACK_EXPENSE`. Read the entries with `GET /v1/ledger/entries` (`ledger:read`). For holds, schedules and failed payments, see [Payouts](guide:payouts).",
        ],
        table: {
          headers: ["Event", "Debit", "Credit"],
          rows: [
            ["Commission earned (`accrual`)", "`MERCHANT_EXPENSE_PENDING`", "`AFF_PENDING:{id}`"],
            ["Refund during the hold (`pending_adjustment`)", "`AFF_PENDING:{id}`", "`MERCHANT_EXPENSE_PENDING`"],
            ["Hold ends (`maturation`)", "`AFF_PENDING:{id}` + `MERCHANT_EXPENSE_APPROVED`", "`MERCHANT_EXPENSE_PENDING` + `AFF_PAYABLE:{id}`"],
            ["Refund after the hold (`clawback`)", "`AFF_PAYABLE:{id}` (may go negative and is recovered from later earnings)", "`MERCHANT_EXPENSE_APPROVED`"],
            ["Chargeback won, commission restored", "`MERCHANT_EXPENSE_APPROVED`", "`AFF_PAYABLE:{id}`"],
            ["Added to a payout run (`payout_lock`)", "`AFF_PAYABLE:{id}`", "`AFF_LOCKED:{id}`"],
            ["Paid (`payout_settle`)", "`AFF_LOCKED:{id}`", "`PAYOUT_CLEARING` (+ `TAX_WITHHOLDING_PAYABLE` for any backup withholding)"],
            ["Payment failed or returned (`payout_unlock`)", "`AFF_LOCKED:{id}`", "`AFF_PAYABLE:{id}`"],
            ["Negative balance written off", "`BAD_DEBT_CLAWBACK_EXPENSE`", "`AFF_PAYABLE:{id}`"],
          ],
        },
      },
      {
        id: "consolidated-vs-byok-rails",
        heading: "One-Invoice Cloud Payouts vs. Paying From Your Own Accounts",
        paragraphs: [
          "On **OpenFiliate Cloud** paid plans, we can **pay partners through Stripe for you on one invoice** (2.5% per payout on Growth, 2% on Scale, 1.5% on Enterprise; min $2.50, max $50 per payout): you pay one funding invoice for each payout run by card or bank debit, and OpenFiliate pays partners who have a Stripe payout account through **Stripe Connect**. Pay partners who use Wise, PayPal or USDC from your own account. A run is paid only once its funding invoice is paid. This option isn't available when your plan is billed through Shopify.",
          "Prefer to **pay partners from your own Stripe, Wise, PayPal or USDC account**? It is free on **every Cloud plan, including Free**, and on **Self-Hosted OSS**: connect a Stripe restricted key (`rk_…`), Wise API token, PayPal credentials, or Circle API key directly with **no OpenFiliate fee**, or export ready-to-upload Wise / PayPal / Stripe / USDC CSV payout files.",
          "**Choose who is paid in a run.** Preview first with `POST /v1/payout-batches` and `dryRun: true` (nothing is locked or sent). Then pay everyone eligible, only some partners (`affiliateIds: [...]`, the console's **Pay selected…**), or everyone except a few (`excludeAffiliateIds: [...]`, for example while you look into one partner's sales). Partners left out keep their balance for the next run; partners missing a required tax form are held automatically.",
        ],
      },
    ],
  },
  {
    id: "tax-compliance",
    aliases: ["tax", "w9", "w8ben", "1099-nec", "dac7", "vat-rcti"],
    category: "finance-tax",
    categoryLabel: "Ledger, Payouts & Tax",
    title: "Tax Forms and Year-End Reports",
    shortTitle: "Tax, 1099-NEC & DAC7",
    summary:
      "Collect W-9 and W-8BEN forms securely, apply backup withholding when required, and produce 1099-NEC, EU DAC7 and self-billed VAT invoices at year end.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "tax-vault-and-withholding",
        heading: "AES-256-GCM Tax Vault & IRS §3406 24% Backup Withholding",
        paragraphs: [
          "Creators submit electronic **IRS Form W-9** (US persons), **W-8BEN** (non-US individuals, with optional income tax treaty article/rate claims), or **W-8BEN-E** (non-US entities) in the partner portal. On OpenFiliate Cloud, a form saved in their **Creator Passport** can be reused for other brands.",
          "Taxpayer Identification Numbers (SSN / EIN / Foreign TIN) are encrypted at rest with **AES-256-GCM** and never returned in full in API responses (only the last 4 digits are shown). By default a partner is paid only once their tax form is checked (see [Payouts](guide:payouts)). When you set a backup-withholding rate on a partner's tax profile (24% under IRS §3406 for a US person with a missing or wrong TIN), that share of each payment is kept in `TAX_WITHHOLDING_PAYABLE` instead of being sent.",
        ],
      },
      {
        id: "annual-reporting-and-rcti",
        heading: "US 1099-NEC ($2,000+ OBBBA 2026+), EU DAC7 & Self-Billed VAT RCTI Invoices",
        paragraphs: [
          "Export calendar-year **US 1099-NEC** schedules (flagging US persons & non-exempt LLCs paid `>= $2,000.00` for tax years 2026+ under P.L. 119-21 OBBBA, or `>= $600.00` for tax years `<= 2025`, excluding PayPal/card 1099-K rails and C/S-Corp LLCs), **EU Council Directive 2021/514 (DAC7)** seller schedules, and **Recipient-Created Tax Invoices (RCTI)** with automatic EU VAT Reverse Charge (`Article 44 & 196 Directive 2006/112/EC`) notations.",
        ],
      },
      {
        id: "e-file-1099-nec",
        heading: "Export 1099-NEC data for your filer",
        paragraphs: [
          "OpenFiliate does not file 1099 forms for you. Open **Payouts → Tax**, choose the year and download the 1099-NEC list as a CSV. Give it to your accountant or filing service. Over the API: `GET /v1/programs/{id}/tax-1099/export.csv?year=2026` (`payouts:execute`). On OpenFiliate Cloud, 1099-NEC and DAC7 exports need the Growth plan or higher.",
          "**Who needs a form.** US partners with a W-9 you paid **$2,000 or more** in the calendar year (payments made after December 31, 2025; $600 before), counted by payment date in your time zone and converted to USD, and anyone with backup withholding (Box 4). Payments through PayPal or Stripe Connect are reported by them on Form 1099-K and are left out; corporations are exempt; partners with a W-8BEN or W-8BEN-E don't get a 1099-NEC (Form 1042-S is not covered).",
        ],
      },
    ],
  },
  {
    id: "domains",
    aliases: ["domains-whitelabel", "whitelabel", "custom-domains", "i18n"],
    category: "platform-ai",
    categoryLabel: "Domains, Apps & AI MCP",
    title: "Custom Domains, Branding and Languages",
    shortTitle: "Custom Domains & i18n",
    summary:
      "Put the partner portal, short links and tracking on your own domains, send email from your own address, match your brand colours, and serve partners in 10 languages.",
    readingMinutes: 6,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "custom-domain-roles",
        heading: "Three Dedicated Custom Domain Roles & DNS Setup",
        paragraphs: [
          "Each domain needs two DNS records: a CNAME to `cname.openfiliate.com`, and a TXT record that proves you own it. Add the domain under **Settings** → **Domains & email** and copy both from there: the TXT name is `_cf-custom-hostname.` followed by your domain, and its value is different for every domain. The domain goes live by itself once both records are visible and its certificate is issued; OpenFiliate checks a new domain every five minutes, and **Check DNS** looks right away. Live domains are checked once a day; if one stops leading here, owners and admins get an email. Custom domains need a paid plan (3 on Growth, unlimited on Scale and Enterprise). Self-hosted: add the domain to your Worker in the Cloudflare dashboard instead.",
          "To add several domains at once, separate them with spaces or commas (up to 50); each one gets its own two records. **Check all** looks right away at every domain that isn't live yet.",
          "Partners who work with several brands: each brand's portal (on its own domain or `partners.openfiliate.com/<workspace>`) shows only that brand's links, codes, earnings and payouts, and each brand approves its own applicants. On OpenFiliate Cloud, creators can apply with one **Creator Passport** instead of a new password per brand: the join page links to it (except on white-label portals), and their profile, tax form and payout details carry over once the brand approves them. B2B programs can accept work emails only (Program → Applications); partners you invite are not affected.",
        ],
        codeTabs: [
          {
            lang: "dns",
            label: "DNS Records",
            filename: "zonefile.txt",
            code: `; 1. White-Label Partner Portal (serves /portal, /join, and Localized /{locale}/join)
partners.yourbrand.com.                 300 IN CNAME cname.openfiliate.com.
_cf-custom-hostname.partners.yourbrand.com. 300 IN TXT   "<value shown in the console>"

; 2. Branded Short-Link Domain (go.yourbrand.com/maya -> 302 with SubID & QR support)
go.yourbrand.com.                       300 IN CNAME cname.openfiliate.com.
_cf-custom-hostname.go.yourbrand.com.   300 IN TXT   "<value shown in the console>"

; 3. First-Party Edge Tracking CNAME (serves https://t.yourbrand.com/of.js & /v1/sdk/*)
t.yourbrand.com.                        300 IN CNAME cname.openfiliate.com.
_cf-custom-hostname.t.yourbrand.com.    300 IN TXT   "<value shown in the console>"`,
          },
        ],
      },
      {
        id: "oklch-and-ten-locales",
        heading: "OKLCH Contrast Engine, Safe Custom CSS & 10-Locale `as-needed` i18n",
        paragraphs: [
          "Pick any brand hex color and OpenFiliate's perceptual **OKLCH Contrast Engine** derives accessible foreground/tint tokens meeting WCAG AA contrast automatically. Growth and higher workspaces can remove the \"Powered by OpenFiliate\" badge, and Scale workspaces can also inject custom CSS (cleaned of `@import`, `javascript:` and selectors that could leak data).",
          "In the partner portal, the browser tab and the home-screen icon show the program's own logo, name and color. Without a logo, the icon is the program's initials on its color, and iPhones draw a letter icon of their own.",
          "All web, portal, Creator Shelf (`/s/:handle`), and documentation surfaces ship natively in **10 locales**: `en` (unprefixed default), `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, and full RTL `ar` — with reciprocal `<link rel=\"alternate\" hreflang=\"...\">` tags and per-program JSON copy overrides.",
        ],
      },
    ],
  },
  {
    id: "extensions",
    aliases: ["apps", "chrome", "raycast", "slack", "discord", "github", "webflow"],
    category: "platform-ai",
    categoryLabel: "Domains, Apps & AI MCP",
    title: "Ecosystem Apps: Chrome, Raycast, Slack, Discord & GitHub",
    shortTitle: "Official Apps & Extensions",
    summary:
      "Shopify, Stripe and WordPress connect from the console today. Apps for Slack, Discord, GitHub, Webflow and others are not available yet.",
    readingMinutes: 7,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "creator-and-operator-extensions",
        heading: "Creator Productivity, ChatOps, No-Code & Analytics Connectors",
        paragraphs: [
          "These apps are not available yet. They appear under **Integrations** when they are ready:",
        ],
        table: {
          headers: ["Extension", "Audience", "Key Capabilities"],
          rows: [
            [
              "Chrome Creator Companion + Shoppable Shelf (`/s/:handle`)",
              "Creators",
              "1-Click deep-link & QR generator on any product tab + public ShopMy/LTK-style curated creator storefront (`/s/maya`).",
            ],
            [
              "Raycast Command & AI Extension",
              "Merchants & Creators",
              "Menu-bar live revenue ticker, instant partner lookup, 1-click promo minting, and leaked code rotation.",
            ],
            [
              "Slack RevOps App & Discord Community Bot",
              "RevOps & Communities",
              "Signed conversion/fraud alerts, interactive Approve/Reject partner buttons (`team_id` & `guild_id` verified), and automatic Discord VIP tier role sync.",
            ],
            [
              "GitHub Bounty App & GitHub Action",
              "OSS & DevTools",
              "`/bounty $250`, `/tip`, `/split` PR merge ledger payouts + keyless `id-token: write` OIDC CI/CD tracking verification.",
            ],
            [
              "Webflow Designer & Framer Plugins",
              "Marketing Teams",
              "1-Click `of.js` site-header injection via Webflow Data API v2 + live Partner Directory CMS collection sync.",
            ],
            [
              "HubSpot, PostHog, Segment & Zapier",
              "Growth & RevOps",
              "B2B deal co-sell sync, PostHog `$affiliate_conversion` cohort enrichment, Segment events, and 6,000+ Zapier/Make/n8n workflows.",
            ],
          ],
        },
      },
    ],
  },
  {
    id: "ai",
    aliases: ["oauth-mcp", "mcp", "oauth", "claude", "cursor", "skills", "agent-skills"],
    category: "platform-ai",
    categoryLabel: "Domains, Apps & AI MCP",
    title: "AI Assistants: Remote MCP Server, Agent Skills and llms.txt",
    shortTitle: "AI assistants & MCP",
    summary:
      "Connect Claude, Cursor, VS Code, ChatGPT or Codex to your program through the remote MCP server (29 tools, each limited by role), install the agent skills, and point coding agents at the Markdown docs.",
    readingMinutes: 7,
    surfaces: ["cloud", "oss"],
    callouts: [
      {
        kind: "tip",
        title: "Docs for agents",
        body: "Start agents at `{{DOCS_ORIGIN}}/llms.txt` (instructions and an index of every page). Add `.md` to any page URL for Markdown (for example `{{DOCS_ORIGIN}}/mobile.md`), or request a page with `Accept: text/markdown`. Error codes: `{{DOCS_ORIGIN}}/errors.md`. Install the skills with `npx skills add {{DOCS_ORIGIN}}`.",
      },
    ],
    sections: [
      {
        id: "connect-remote-mcp",
        heading: "Connect an assistant (OAuth sign-in)",
        paragraphs: [
          "The MCP server is at `{{API_ORIGIN}}/v1/mcp` (Streamable HTTP). On OpenFiliate Cloud, assistants sign in with OAuth: add the URL, a browser window opens, you sign in to OpenFiliate and approve the access the assistant asks for. No key is copied into a config file, and the assistant can never do more than your role allows. Revoke access any time under **Settings** → **Developers** → **Apps with access to your workspace**.",
          "Assistants that discover OAuth find it through `{{API_ORIGIN}}/.well-known/oauth-protected-resource`. Sign-in uses PKCE (`S256`) with a client ID metadata document or dynamic client registration, so there is no client secret to manage. If a tool needs more access than the assistant was given, the server answers 403 with `WWW-Authenticate: Bearer error=\"insufficient_scope\"` and the scope to ask for.",
          "The server speaks MCP `2026-07-28` (stateless: clients start with `server/discover`) and, after `initialize`, the earlier `2025-11-25`, `2025-06-18` and `2025-03-26` revisions. Directories and clients can read its server card at `{{API_ORIGIN}}/v1/mcp/server-card` before connecting; `{{API_ORIGIN}}/.well-known/ai-catalog.json` lists it with the partner server.",
        ],
        steps: [
          "**Claude Desktop / claude.ai:** **Settings** → **Connectors** → **Add custom connector**, paste `{{API_ORIGIN}}/v1/mcp`, then **Connect** and sign in.",
          "**Claude Code:** run `claude mcp add --transport http openfiliate {{API_ORIGIN}}/v1/mcp`, then `/mcp` in Claude Code to sign in.",
          "**Cursor:** add the server below to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), then choose **Connect** under **Settings** → **MCP**.",
          "**VS Code:** add the server below to `.mcp.json` in your project. VS Code asks you to trust it, then to sign in.",
          "**Any other agent** (Copilot CLI, Antigravity, Devin, OpenCode, Cline, Kiro, Zed, Goose, ChatGPT, Lovable, Replit, v0): copy its command, link or settings from [openfiliate.com/agents](https://openfiliate.com/agents).",
        ],
        codeTabs: [
          {
            lang: "json",
            label: "Cursor (mcp.json)",
            filename: "~/.cursor/mcp.json",
            code: `{
  "mcpServers": {
    "openfiliate": { "url": "{{API_ORIGIN}}/v1/mcp" }
  }
}`,
          },
          {
            lang: "json",
            label: "VS Code (.mcp.json)",
            filename: ".mcp.json",
            code: `{
  "mcpServers": {
    "openfiliate": { "type": "http", "url": "{{API_ORIGIN}}/v1/mcp" }
  }
}`,
          },
          {
            lang: "bash",
            label: "Claude Code",
            filename: "terminal",
            code: `claude mcp add --transport http openfiliate {{API_ORIGIN}}/v1/mcp`,
          },
        ],
      },
      {
        id: "cli-skills-plugin",
        heading: "Set it up with the CLI, agent skills or the Claude Code plugin",
        paragraphs: [
          "`npx @openfiliate/cli@latest mcp install` writes the server into Claude Code, Cursor, VS Code, Devin or Codex for you, and `npx @openfiliate/cli@latest skills install` adds the six agent skills (`openfiliate-quickstart`, `openfiliate-cli`, `openfiliate-integrate`, `openfiliate-mobile-iap`, `openfiliate-webhooks-s2s`, `openfiliate-revops-mcp`) to your project. The skills are also listed at `{{DOCS_ORIGIN}}/.well-known/agent-skills/index.json` for any tool that reads that index.",
          "In Claude Code, the OpenFiliate plugin installs the skills and the MCP server together. The step-by-step path, with manual settings for each assistant, is in the [Developer quickstart](guide:developer-quickstart).",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "CLI",
            filename: "terminal",
            code: `npx @openfiliate/cli@latest mcp install
npx @openfiliate/cli@latest skills install`,
          },
          {
            lang: "bash",
            label: "Claude Code plugin",
            filename: "terminal",
            code: `claude plugin marketplace add openfiliate/openfiliate
claude plugin install openfiliate@openfiliate`,
          },
        ],
      },
      {
        id: "headless-token",
        heading: "Headless use: a key in a header",
        paragraphs: [
          "For scripts, CI jobs and self-hosted instances (which have no OAuth sign-in), send a secret key in the `Authorization` header instead. Create a dedicated key under **Settings** → **Developers** with only the scopes the agent needs (for reports: `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`), start with a **test** key, and read it from an environment variable. Never paste a live key into a shared config file.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Claude Code (header)",
            filename: "terminal",
            code: `export OPENFILIATE_MCP_KEY="{{TEST_SECRET_KEY}}"   # a scoped key, kept out of config files
claude mcp add --transport http openfiliate {{API_ORIGIN}}/v1/mcp \\
  --header "Authorization: Bearer $OPENFILIATE_MCP_KEY"`,
          },
          {
            lang: "bash",
            label: "Install agent skills",
            filename: "terminal",
            code: `npx skills add {{DOCS_ORIGIN}}`,
          },
        ],
      },
      {
        id: "scopes-and-example",
        heading: "Scopes and an example call",
        paragraphs: [
          "OAuth sign-in offers the scopes `workspace:read`, `workspace:write`, `mcp:read`, `mcp:write`, `programs:read`, `programs:write`, `affiliates:read`, `affiliates:write`, `coupons:write`, `conversions:read`, `conversions:write`, `ledger:read`, `payouts:execute`, `domains:write`, `developers:write`, `billing:write` and `team:manage`, plus `openid`, `profile` and `email`. An assistant that asks for none gets `programs:read affiliates:read conversions:read ledger:read`. Each tool needs the scope in the table below; see [Scopes](guide:scopes) for what each one allows.",
          "Results come back as JSON text and as `structuredContent`. Money is in minor units. A failed tool call returns `isError: true` with `structuredContent.error = { code, message, retryable }` (see [Error codes](guide:errors)). Tools that change data ask the assistant to confirm with you first, and `grant_manual_bonus` always previews before it pays.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Request",
            filename: "mcp-call.sh",
            code: `curl -X POST "{{API_ORIGIN}}/v1/mcp" \\
  -H "Authorization: Bearer $OPENFILIATE_MCP_KEY" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "get_program_metrics",
      "arguments": { "programId": "{{PROGRAM_ID}}", "from": "2026-11-01", "to": "2026-12-01" }
    }
  }'`,
          },
          {
            lang: "json",
            label: "Response",
            filename: "response.json",
            code: `{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "content": [{ "type": "text", "text": "{ …the same JSON as structuredContent… }" }],
    "structuredContent": {
      "programId": "prg_…",
      "envMode": "test",
      "period": { "from": 1793491200000, "to": 1796083200000, "allTime": false },
      "channels": [
        { "channel": "web", "conversions": 12, "gross_minor": 118800, "store_fee_minor": 0, "net_minor": 108000 }
      ],
      "customerFunnel": [{ "subscription_status": "active", "cnt": 9 }]
    }
  }
}`,
          },
        ],
      },
      {
        id: "all-17-mcp-tools",
        heading: "The 29 MCP tools",
        paragraphs: [
          "Assistants also get read-only resources (`openfiliate://programs`, agent skills at `skill://index.json`) and a program summary card in clients that show MCP apps. Each tool needs one scope:",
        ],
        table: {
          headers: ["Tools", "Scope", "What they do"],
          rows: [
            ["`list_programs`", "`programs:read`", "List programs (call first to get a `programId`)."],
            ["`get_program_metrics`", "`conversions:read`", "Revenue, store fees, commission basis and sales by channel, for a period or all time."],
            ["`search_partners` / `list_top_affiliates`", "`affiliates:read`", "Find partners by handle, name, email or code; rank top partners."],
            ["`search_conversions` / `inspect_fraud_queue`", "`conversions:read`", "Search sales; summarize orders held for review."],
            ["`audit_program_ledger` / `draft_payout_batch_preview`", "`ledger:read`", "Check that the ledger balances; preview who would be paid."],
            ["`approve_affiliate_application`", "`affiliates:write`", "Approve a pending application."],
            ["`mint_creator_coupon` / `rotate_leaked_coupon` / `create_short_link`", "`coupons:write`", "Create a promo code, replace a leaked one, create a tracked short link."],
            ["`create_creator_campaign` / `review_creator_deliverable`", "`affiliates:write`", "Publish a creator brief; approve or reject a submitted post."],
            ["`review_flagged_conversion` / `assign_customer_partner` / `bind_attributed_lead`", "`conversions:write`", "Approve or reject a held order; move a customer to another partner; link a sign-up to a partner."],
            ["`grant_manual_bonus`", "`payouts:execute`", "Give a partner a bonus (preview first, then confirm)."],
            ["`register_partner_deal`", "`affiliates:write`", "Register a B2B deal for a partner."],
            ["`list_unread_partner_messages` / `send_partner_message`", "`affiliates:read` / `affiliates:write`", "Read unanswered partner messages and reply (the partner also gets the reply by email)."],
            ["`create_partner_contest` / `list_trademark_findings`", "`affiliates:write` / `programs:read`", "Start a sales contest; review ads that bid on your brand name."],
            ["`get_customer_journey`", "`conversions:read`", "One customer's path: clicks, codes, sign-up, sales and refunds."],
            ["`get_conversion_paths`", "`programs:read`", "How customers reach their first sale."],
            ["`get_integration_status` / `search_docs`", "`programs:read`", "Show setup status, snippets and next steps; search these docs."],
            ["`create_program`", "`programs:write`", "Create a program, optionally from a template (`templateId`: SaaS recurring, SaaS one-time, e-commerce, creator codes, B2B bounty, give/get referrals)."],
            ["`run_test_order`", "`conversions:write`", "Record an order in test mode and show the commission it earned."],
          ],
        },
      },
      {
        id: "partner-mcp",
        heading: "Partner MCP server (for affiliates and creators)",
        paragraphs: [
          "Partners get their own MCP server at `{{API_ORIGIN}}/portal/mcp`. It acts as the partner, never the brand: brand API keys and brand sign-ins are refused there, and the partner only ever sees their own data. Partners find the URL and one-click installs in the partner portal under **Account** → **Connect your AI assistant**.",
          "On OpenFiliate Cloud the assistant signs in with the partner's account (OAuth, scopes `portal:read` and `portal:write`, discovered through `{{API_ORIGIN}}/.well-known/oauth-protected-resource/portal/mcp`). On a self-hosted install the partner creates a 30-day token on that page (read only, or read and act) and the install links send it as `Authorization: Bearer`; changing the password revokes it.",
          "Assistants can never change where the partner is paid, tax details, two-factor sign-in, the team or the account. Payout requests go only to the payout method already saved, need `confirm: true`, and follow the program's minimum, agreement and tax-form rules.",
        ],
        table: {
          headers: ["Tool", "Access", "What it does"],
          rows: [
            ["`get_my_earnings`", "Read", "Pending, payable, in-payout and paid balances with currency, per program; payout minimum and next payout."],
            ["`list_my_programs`", "Read", "Joined programs, commission terms, landing page, cookie window, accepted payout methods."],
            ["`list_my_links` / `get_link_stats`", "Read", "Links with clicks, new customers, sales and earnings for a date range; sub-ID breakdown."],
            ["`list_my_commissions`", "Read", "Commissions by status, newest first, with cursor pagination."],
            ["`list_my_payouts`", "Read", "Payouts (gross, tax withheld, net, state) and the partner's withdrawal requests."],
            ["`list_resources` / `list_briefs` / `list_messages`", "Read", "Creatives and announcements, open briefs with the partner's application, the message thread."],
            ["`create_link`", "Write", "Create a short link to a page on the brand's site (slug rules and retired slugs apply)."],
            ["`apply_to_brief` / `reply_to_message`", "Write", "Apply to a brief with a pitch; message the brand (shown to the partner before sending)."],
            ["`request_payout`", "Write (confirm)", "Request a payout of the payable balance to the saved payout method."],
          ],
        },
        codeTabs: [
          {
            lang: "bash",
            label: "Claude Code",
            filename: "terminal",
            code: `claude mcp add --transport http openfiliate-partner {{API_ORIGIN}}/portal/mcp`,
          },
          {
            lang: "json",
            label: "Cursor (mcp.json)",
            filename: "~/.cursor/mcp.json",
            code: `{
  "mcpServers": {
    "openfiliate-partner": { "url": "{{API_ORIGIN}}/portal/mcp" }
  }
}`,
          },
        ],
      },
    ],
  },
  {
    id: "webhooks",
    aliases: ["webhooks-s2s", "s2s", "postbacks", "webhook-security"],
    category: "api-ops",
    categoryLabel: "Webhooks, API & Ops",
    title: "Outbound Webhooks, HMAC Security & S2S Postbacks",
    shortTitle: "Webhooks & S2S Postbacks",
    summary:
      "Receive signed webhooks for every partner, sale and payout event, verify them in a few lines, retry safely, and send postbacks to networks such as Everflow and Impact.",
    readingMinutes: 7,
    surfaces: ["cloud", "oss"],
    callouts: [
      {
        kind: "security",
        title: "Verify the signature on the raw request body",
        body: "Always read `await request.text()` (or `express.raw({ type: 'application/json' })`) BEFORE `JSON.parse`. Re-serializing a parsed object alters whitespace/key order and invalidates `OpenFiliate-Signature: t=<unix_sec>,v1=<hex_hmac>`. Reject timestamps older than 300 seconds to block replay attacks.",
      },
      ...SDK_CALLOUTS,
    ],
    sections: [
      {
        id: "verify-webhook-signatures",
        heading: "Receive and verify webhooks",
        paragraphs: [
          "Add an endpoint under **Settings** → **Developers** (or `POST /v1/webhooks`) and choose the events it receives. Each delivery is a `POST` with a JSON body `{ id, apiVersion, type, createdAt, envMode, orgId, programId, data }` and the headers `OpenFiliate-Signature: t=<unix seconds>,v1=<hex>`, `OpenFiliate-Event-Id` and `OpenFiliate-Event-Type`. The signature is the HMAC-SHA256 of `<t>.<raw body>` with the endpoint's signing secret (`of_whsec_…`, or `whsec_…` for the Standard Webhooks format; use the whole value as the key for `OpenFiliate-Signature`). Endpoints set to the Standard Webhooks format also get `webhook-id`, `webhook-timestamp` and `webhook-signature`. Use `id` to ignore repeats, and return a `2xx` quickly. Test events have the type `webhook.test`. Every event type is listed below.",
          "Failed deliveries (any reply other than `2xx`, or a timeout) are retried with increasing delays, up to 8 attempts over about 28 hours. Rotate a secret without downtime with `POST /v1/webhooks/:id/rotate-secret` (the old secret keeps working for 24 hours; during that time the header carries one `v1=` signature per secret). Replay any delivery from the log under **Settings** → **Developers**.",
          "After 20 failed deliveries in a row (or one `410 Gone`) the endpoint is paused (`status: paused_failing`) and the workspace owner gets an email. Fix the receiver, then send a test event (a successful test turns it back on) or call `POST /v1/webhooks/:id/resume`; we also try it again about once an hour and turn it back on when a delivery succeeds (not after a `410`). Events from the first 7 days of the pause are kept and sent once it's back on; you can also replay any of them from the delivery log.",
        ],
        codeTabs: [
          {
            lang: "typescript",
            label: "Node.js / Workers (no package)",
            filename: "app/api/webhooks/openfiliate/route.ts",
            code: `import crypto from "node:crypto";

// True when the OpenFiliate-Signature header matches the raw body (any v1= value, for secret rotation).
function verifyOpenFiliateSignature(rawBody: string, header: string, secret: string, toleranceSec = 300): boolean {
  const parts = header.split(",").map((p) => p.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2);
  if (!t || Math.abs(Date.now() / 1000 - Number(t)) > toleranceSec) return false;
  const expected = crypto.createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest("hex");
  return parts
    .filter((p) => p.startsWith("v1="))
    .some((p) => p.length - 3 === expected.length && crypto.timingSafeEqual(Buffer.from(p.slice(3)), Buffer.from(expected)));
}

export async function POST(request: Request) {
  const rawBody = await request.text(); // raw bytes first, JSON.parse after
  const ok = verifyOpenFiliateSignature(rawBody, request.headers.get("OpenFiliate-Signature") ?? "", process.env.OPENFILIATE_WEBHOOK_SECRET!);
  if (!ok) return new Response("Invalid signature", { status: 400 });
  const event = JSON.parse(rawBody);
  // Ignore repeats by event.id, queue the work, and answer quickly:
  return Response.json({ received: true, eventId: event.id });
}`,
          },
          {
            lang: "python",
            label: "Python (no package)",
            filename: "webhooks.py",
            code: `import hashlib, hmac, json, os, time

def verify_openfiliate_signature(raw_body: bytes, header: str, secret: str, tolerance: int = 300) -> bool:
    parts = [p.strip() for p in (header or "").split(",")]
    t = next((p[2:] for p in parts if p.startswith("t=")), None)
    if not t or abs(time.time() - int(t)) > tolerance:
        return False
    expected = hmac.new(secret.encode(), f"{t}.".encode() + raw_body, hashlib.sha256).hexdigest()
    return any(hmac.compare_digest(p[3:], expected) for p in parts if p.startswith("v1="))

# FastAPI example
@app.post("/webhooks/openfiliate")
async def receive_webhook(request: Request):
    raw_body = await request.body()  # raw bytes first, JSON after
    if not verify_openfiliate_signature(raw_body, request.headers.get("OpenFiliate-Signature", ""), os.environ["OPENFILIATE_WEBHOOK_SECRET"]):
        raise HTTPException(status_code=400, detail="Invalid signature")
    event = json.loads(raw_body)
    return {"received": True, "eventId": event["id"]}`,
          },
          {
            lang: "go",
            label: "Go (net/http)",
            filename: "webhook_handler.go",
            code: `package main

import (
	"io"
	"net/http"
	"os"

	openfiliate "github.com/openfiliate/openfiliate-go"
)

func handleOpenFiliateWebhook(w http.ResponseWriter, r *http.Request) {
	rawBody, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, "invalid body", http.StatusBadRequest)
		return
	}
	var event map[string]any
	if err := openfiliate.VerifyAndParseWebhook(
		rawBody,
		r.Header.Get("OpenFiliate-Signature"),
		os.Getenv("OPENFILIATE_WEBHOOK_SECRET"),
		&event,
	); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusOK)
}`,
          },
          {
            lang: "php",
            label: "PHP (Laravel / Native)",
            filename: "WebhookController.php",
            code: `<?php
use OpenFiliate\\OpenFiliateClient;

$rawBody = file_get_contents('php://input') ?: '';
$sigHeader = $_SERVER['HTTP_OPENFILIATE_SIGNATURE'] ?? null;

$event = OpenFiliateClient::verifyAndParseWebhook(
    $rawBody,
    $sigHeader,
    getenv('OPENFILIATE_WEBHOOK_SECRET') ?: ''
);
http_response_code(200);`,
          },
          {
            lang: "ruby",
            label: "Ruby (Rails)",
            filename: "openfiliate_webhooks_controller.rb",
            code: `class OpenfiliateWebhooksController < ActionController::API
  def create
    event = OpenFiliate::Webhook.verify_and_parse(
      request.raw_post,
      request.headers["OpenFiliate-Signature"],
      ENV.fetch("OPENFILIATE_WEBHOOK_SECRET")
    )
    render json: { received: true, eventId: event["id"] }
  rescue OpenFiliate::SignatureError => e
    render json: { error: e.message }, status: :bad_request
  end
end`,
          },
          {
            lang: "java",
            label: "Java (Spring Boot)",
            filename: "OpenFiliateWebhookController.java",
            code: `import com.openfiliate.sdk.OpenFiliateClient;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
public class OpenFiliateWebhookController {
  @PostMapping("/webhooks/openfiliate")
  public ResponseEntity<String> handle(
      @RequestBody byte[] rawBody,
      @RequestHeader(value = "OpenFiliate-Signature", required = false) String sigHeader
  ) {
    boolean ok = OpenFiliateClient.verifyWebhookSignature(
        rawBody, sigHeader, System.getenv("OPENFILIATE_WEBHOOK_SECRET"), 300);
    return ok ? ResponseEntity.ok("{\\"received\\":true}") : ResponseEntity.badRequest().body("invalid signature");
  }
}`,
          },
          {
            lang: "csharp",
            label: "C# (ASP.NET Core)",
            filename: "WebhookEndpoints.cs",
            code: `using OpenFiliate.Sdk;

app.MapPost("/webhooks/openfiliate", async (HttpContext ctx) => {
    using var ms = new MemoryStream();
    await ctx.Request.Body.CopyToAsync(ms);
    var ok = OpenFiliateClient.VerifyWebhookSignature(
        ms.ToArray(),
        ctx.Request.Headers["OpenFiliate-Signature"].FirstOrDefault(),
        Environment.GetEnvironmentVariable("OPENFILIATE_WEBHOOK_SECRET")!
    );
    return ok ? Results.Ok(new { received = true }) : Results.BadRequest();
});`,
          },
          {
            lang: "rust",
            label: "Rust (Axum)",
            filename: "webhooks.rs",
            code: `use axum::{body::Bytes, http::{HeaderMap, StatusCode}};
use openfiliate::verify_webhook_signature;

pub async fn openfiliate_webhook(headers: HeaderMap, raw_body: Bytes) -> StatusCode {
    let sig = headers.get("OpenFiliate-Signature").and_then(|v| v.to_str().ok()).unwrap_or("");
    let secret = std::env::var("OPENFILIATE_WEBHOOK_SECRET").unwrap_or_default();
    if verify_webhook_signature(&raw_body, sig, &secret, 300) {
        StatusCode::OK
    } else {
        StatusCode::BAD_REQUEST
    }
}`,
          },
        ],
      },
      {
        id: "test-your-endpoint",
        heading: "Test your endpoint",
        paragraphs: [
          "Test events are signed exactly like real ones, so they prove your verification code works. Use a test-mode endpoint while you build, and keep its signing secret in your server's environment (for example `OPENFILIATE_WEBHOOK_SECRET`), never in the repository.",
        ],
        steps: [
          "Run `npx @openfiliate/cli@latest webhooks trigger` to send a signed test event to your endpoint, or call `POST /v1/webhooks/:id/test`.",
          "Check the result in the delivery log under **Settings** → **Developers**, or with `GET /v1/webhooks/deliveries`.",
          "Change one character of a captured body and send it to your endpoint: it must refuse it (the examples above answer `400`). Do the same with a timestamp older than 300 seconds.",
          "Replay a delivery with `POST /v1/webhooks/deliveries/:id/replay`: your endpoint must recognize the repeated `id` and not run the work twice.",
        ],
      },
      {
        id: "listen-locally",
        heading: "Receive live events on your computer",
        paragraphs: [
          "While you build, `npx @openfiliate/cli@latest webhooks listen --forward-to localhost:3000/api/openfiliate/webhook` sends real events from your workspace to a server on your own computer as they happen. No endpoint needs to be registered and no tunnel is needed. Each event is the exact JSON body a webhook endpoint receives, signed the same way.",
          "Without `--secret`, the CLI makes a signing secret for this session and prints it once: set it as `OPENFILIATE_WEBHOOK_SECRET` in your app while you listen. Pass `--secret of_whsec_…` to sign with your endpoint's secret instead. `--events conversion.created,commission.*` limits the event types, and `--print-json` prints each event as one line of JSON (then `--forward-to` is optional). The CLI reconnects on its own and picks up where it left off; press Ctrl+C to stop.",
          "Only events of the key's workspace and mode are sent (test mode by default), and a key limited to one program only gets that program's events. Under the hood the CLI reads `GET /v1/events/stream`, a Server-Sent Events stream you can also read yourself with a secret key: it sends a keep-alive every 25 seconds and ends after 30 minutes (reconnect with the `Last-Event-ID` header to resume). Events are kept for replay for at most 5 minutes, and are deleted sooner when a partner's or customer's data is erased or the workspace is deleted.",
          "Connecting needs the `programs:read` permission, and each event type is sent only if the key can also read it: affiliate, deal, coupon and campaign events need `affiliates:read`; conversion events and `coupon.redeemed` need `affiliates:read` and `conversions:read`; customer events need `conversions:read`; commission events need `conversions:read` and `ledger:read`; payout events need `ledger:read`. `GET /v1/webhooks/deliveries` follows the same rule: it lists every delivery, but returns the event body only for types the key can read. Each key can have 3 streams open at once (10 per workspace). A revoked key is disconnected within 60 seconds.",
        ],
      },
      {
        id: "event-types",
        heading: "Event types",
        paragraphs: [
          "Subscribe an endpoint to `*` for every event, or to the types you need. Test-mode events go only to test-mode endpoints.",
        ],
        table: {
          headers: ["Event", "When it is sent"],
          rows: WEBHOOK_EVENT_TYPES.map((e) => [`\`${e.type}\``, e.summary]),
        },
      },
      {
        id: "s2s-publisher-postbacks",
        heading: "Network Postback (One per Program) and Partner Postbacks",
        paragraphs: [
          "To report each new sale to an ad network or a tracker of your own, set one postback URL on the program with `s2sPostbackUrl` on `PUT /v1/programs/{id}/guardrails`. It is called with `GET` when a sale is recorded and not held for review, with the same macros as partner postbacks plus `{affiliate_id}`, for example `https://postback.network.example/conv?cid={click_id}&sub1={sub1}&payout={commission}&currency={currency}`.",
          "Only public `https` addresses are accepted (private, loopback and cloud-metadata addresses are refused) and redirects are not followed. This call is not signed or retried: for signed, retried delivery of every event, add a webhook endpoint instead. Each partner can also set a signed postback of their own for their own sales: see [Partner postbacks](guide:partner-postbacks).",
        ],
      },
    ],
  },
  {
    id: "api-reference",
    aliases: ["api", "rest-api", "openapi", "playground"],
    category: "api-ops",
    categoryLabel: "Webhooks, API & Ops",
    title: "REST API Reference, Scopes & Interactive Playground",
    shortTitle: "REST API & Playground",
    summary:
      "Authentication, permissions, idempotency, rate limits and error codes for the REST API, with the OpenAPI 3.1 spec and a live playground.",
    readingMinutes: 8,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "authentication-and-scopes",
        heading: "Authentication, Idempotency & Rate Limits",
        paragraphs: [
          "Authenticate Public SDK endpoints (`/v1/sdk/*` on `{{TRACKING_ORIGIN}}`) using your Publishable Key (`Authorization: Bearer {{PUBLISHABLE_KEY}}`). Authenticate Merchant REST endpoints (`/v1/*` on `{{API_ORIGIN}}`) using a scoped Secret Key (`{{SECRET_KEY}}`) or OAuth 2.1 token (`of_oat_...`).",
          "Send an `Idempotency-Key` header on `POST` requests so a retried request never acts twice. Creates of programs, affiliates, coupons, links, leads, customers, creatives, announcements and milestone bonuses replay the original response with `Idempotent-Replayed: true` for 24 hours; conversions, refunds, payout batches and retainers use the key to skip repeats too. Reusing a key with a different body returns `422 idempotency_key_reused`; a request still running under the same key returns `409 idempotency_in_progress` with `Retry-After`. Conversions are also deduplicated on `externalEventId` and on the order ID.",
          "Every error is `{ \"error\": { \"code\", \"message\" } }`. The most common ones are below; the full list with fixes is in [Error codes](guide:errors), and the scope each route needs is in [Scopes](guide:scopes). Requests are limited per network address (`429` with `Retry-After`): with a secret key, 600 changes and 1,500 reads a minute on `/v1`; sign-in, partner-portal and public browser endpoints have lower limits. A key that is refused again and again is paused for a minute.",
        ],
        table: {
          headers: ["HTTP Status", "Error Code", "Meaning & Resolution"],
          rows: [
            ["`400`", "`validation_failed` / `invalid_json`", "Fix the fields listed in `error.errors[]` (`{ field, message }`)."],
            ["`401`", "`unauthorized` / `invalid_api_key`", "No key was sent, or the secret key is unknown or revoked."],
            ["`403`", "`insufficient_api_key_scope` / `forbidden_insufficient_role`", "The key lacks the scope (e.g. `payouts:execute`), or the teammate who created it no longer has that permission."],
            ["`403`", "`csrf_origin_rejected`", "A cookie-signed-in browser request came from another site; call from your server with a Bearer key."],
            ["`409`", "`conflict` / `idempotency_in_progress`", "The record already exists, or the same request is still running (wait for `Retry-After`)."],
            ["`422`", "`unsupported_currency` / `idempotency_key_reused`", "Send `fxRateMicros` or a supported ISO 4217 currency; use a new key for a different request."],
            ["`429`", "`rate_limited`", "Too many requests; wait `Retry-After` seconds and retry with backoff."],
          ],
        },
      },
      {
        id: "core-rest-endpoints-summary",
        heading: "Endpoint Quick Reference (OpenAPI 3.1.0)",
        paragraphs: [
          "Download the full machine-readable OpenAPI 3.1.0 specification at `{{DOCS_ORIGIN}}/openapi.json` to generate typed clients or import directly into Postman, Bruno, Scalar, or Insomnia. Use the **Interactive API Playground** below to test endpoints right in your browser.",
        ],
        table: {
          headers: ["Method & Path", "Auth / Scope", "Description"],
          rows: [
            ["`POST /v1/sdk/clicks`", "`of_pk_*`", "Record referral click (`?via=handle`) and return click ID + welcome banner."],
            ["`POST /v1/sdk/coupons/validate`", "`of_pk_*`", "Validate web promo code and return Stripe / mobile reward IDs."],
            ["`POST /v1/sdk/coupons/redeem`", "`of_pk_*`", "Atomically redeem mobile/web promo code and derive StoreKit 2 / Play tokens."],
            ["`POST /v1/sdk/customers/identify`", "`of_pk_*`", "Link authenticated user/lead to active click or promo code."],
            ["`GET / POST /v1/programs`", "`programs:read` / `write`", "List or create partner programs and commission rules."],
            ["`GET / POST /v1/affiliates`", "`affiliates:read` / `write`", "List or enroll partners with referral links and promo codes."],
            ["`POST /v1/coupons/:id/rotate`", "`coupons:write`", "Atomically retire leaked code and issue replacement code."],
            ["`POST /v1/conversions`", "`conversions:write`", "Ingest idempotent conversion, renewal, or CPL lead."],
            ["`POST /v1/conversions/:id/refund`", "`conversions:write`", "Process full/partial refund with proportional ledger clawback."],
            ["`POST /v1/customers/merge`", "`conversions:write`", "Merge anonymous lead/trial identity into canonical billing customer ID."],
            ["`POST /v1/webhooks/:id/rotate-secret`", "`developers:write`", "Rotate a webhook signing secret; the old one keeps working for 24 hours."],
            ["`GET /v1/ledger/entries`", "`ledger:read`", "Inspect immutable double-entry ledger journal lines."],
            ["`POST /v1/payout-batches`", "`payouts:execute`", "Run a payout batch (`dryRun: true` previews it); partners missing a required tax form are held."],
            ["`POST /v1/mcp`", "`OAuth 2.1 / of_sk_*`", "Streamable HTTP MCP JSON-RPC 2.0 server (29 tools, including `search_partners` & `search_conversions`)."],
          ],
        },
      },
    ],
  },
  SCOPES_GUIDE,
  ERRORS_GUIDE,
  {
    id: "migration",
    aliases: ["export", "self-hosting", "self-host", "competitor-migration", "dub", "rewardful", "tolt"],
    category: "api-ops",
    categoryLabel: "Webhooks, API & Ops",
    title: "Self-Hosting, Moving to Cloud & Switching From Other Tools",
    shortTitle: "Self-Host & Migrations",
    summary:
      "Run OpenFiliate on your own Cloudflare account, move to OpenFiliate Cloud later, or switch from Dub, Rewardful, Tolt, Tapfiliate or FirstPromoter without losing partners or history.",
    readingMinutes: 7,
    surfaces: ["cloud", "oss"],
    sections: [
      {
        id: "self-host-cloudflare-deploy",
        heading: "Self-host on Cloudflare, or move between self-hosted and Cloud",
        paragraphs: [
          "To run OpenFiliate on your own Cloudflare account, follow the [self-host quickstart]({{DOCS_ORIGIN}}/oss): it covers the install, the D1 database, the secrets, the first owner account and upgrades. The source code is on GitHub at [openfiliate/openfiliate](https://github.com/openfiliate/openfiliate).",
          "To move a self-hosted workspace to OpenFiliate Cloud, export it from your instance with a live, workspace-wide secret key that has `developers:write`, `ledger:read` and `payouts:execute`. The export holds programs, partners, links, promo codes, sales and each program's ledger balances. Then import it into your Cloud workspace; partner handles and codes stay the same, so links already shared keep working. Point your tracking or short-link domain at Cloud only after you have checked the imported workspace. Details: [Moving between self-hosted and Cloud]({{DOCS_ORIGIN}}/oss/cloud-migration).",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Export and import (REST)",
            filename: "migrate-to-cloud.sh",
            code: `# 1. Export from your self-hosted instance (live, workspace-wide key with developers:write, ledger:read and payouts:execute)
curl -fsS "https://affiliates.yourdomain.com/v1/export-bundle" \\
  -H "Authorization: Bearer $SELF_HOSTED_SECRET_KEY" \\
  -o openfiliate-snapshot.json

# 2. Import into your OpenFiliate Cloud workspace (owner key of that workspace)
curl -fsS -X POST "{{API_ORIGIN}}/control/orgs/$ORG_ID/import-oss" \\
  -H "Authorization: Bearer $CLOUD_OWNER_KEY" \\
  -H "Content-Type: application/json" \\
  --data-binary @openfiliate-snapshot.json`,
          },
        ],
      },
      {
        id: "competitor-migrations",
        heading: "Moving from Dub, Rewardful, Tolt, Tapfiliate or FirstPromoter",
        paragraphs: [
          "Migrating an active affiliate program must never break links already embedded in YouTube descriptions, blog posts, or newsletters, and must never double-pay or drop active Stripe recurring subscriptions:",
        ],
        bullets: [
          "**Legacy Query Parameter Compatibility**: `of.js` and `withTrackingCookie` natively ingest `?via=` (Rewardful/Tolt), `?ref=` & `?fpr=` (FirstPromoter), `?dub_id=` (Dub), and `?tap_s=` (Tapfiliate) with zero URL changes required from creators.",
          "**Active Subscriber Renewal Continuity**: Import existing attributed Stripe Customer IDs (`stripeCustomerId: \"cus_...\"`) along with the number of invoices already paid (`paidInvoiceCountOffset` in `POST /v1/imports/competitor`) so a 12-month capped commission on invoice #8 seamlessly pays only the remaining 4 renewals.",
          "**Move your short-link domain**: Add `go.yourbrand.com` in OpenFiliate, import the partner short links (`/maya`, `/alex`) and add the TXT record. Then change the CNAME at a quiet time. The certificate is issued after the CNAME points to us, so links on that domain may not open for a short time.",
        ],
      },
      {
        id: "platform-api-import",
        heading: "Import from another platform with an API key",
        paragraphs: [
          "Switching from Rewardful, Tolt, FirstPromoter, PartnerStack, Dub, Tapfiliate or Partnero? In **Settings** → **Import & backups**, choose **Import from another platform**, paste an API key from that platform and pick the program to import into. The import brings over partners, their referral and promo codes, referred customers and commission history.",
          "Run the preview first: it reads the first page of each list and shows the counts, sample rows, code conflicts and how their commission statuses map to ours (`pending`, `approved`, `paid`, `voided`). Nothing is stored. The import itself runs in the background, so you can leave the page and come back to its progress and report.",
        ],
        bullets: [
          "**Your key**: we only read with it. It is stored encrypted while the import runs and deleted as soon as it finishes, fails or is cancelled. Create a read-only key where the platform offers one (FirstPromoter, Dub); you can rotate the others afterwards.",
          "**Partners** are matched by email, so nobody is added twice. Their referral code becomes their handle when it is free, so old links keep working. A code already used by another partner gets a suffix, and a promo code that already exists is skipped; both are listed in the report.",
          "**Customers** are attributed to their partner with their Stripe customer id (or your own customer id), so future renewals through your billing connection credit the right partner.",
          "**Commissions** are imported as history, in their currency and minor units. Paid commissions are never paid again. Unpaid approved ones stay history unless you choose to make them payable; your next payout run then pays them (this needs payout permission).",
          "**Running it again** never duplicates anything: every row is matched by its id on the other platform. No email goes to partners unless you tick the invitation option.",
        ],
        table: {
          headers: ["Platform", "Where to find the key", "Notes"],
          rows: [
            ["Rewardful", "Company settings → API Secret", "No read-only keys. Amounts are in cents."],
            ["Tolt", "Settings → Integrations → Tolt API", "Referral links and promo codes are listed separately; both are kept."],
            ["FirstPromoter", "Settings → Integrations → Manage API keys", "Choose Read-only and also paste your Account ID. Only cash commissions are imported."],
            ["PartnerStack", "Settings → Integrations → PartnerStack API keys", "Paste `public_key:secret_key`. Sub-partner links are kept when your plan has 2-tier commissions."],
            ["Dub", "Workspace settings → API keys", "Choose Read only. Partner earnings are imported."],
            ["Tapfiliate", "Profile settings → API key", "Pick their program in the preview to keep referral links and coupons."],
            ["Partnero", "Program → Integration → API", "One key per program. Non-cash rewards are skipped."],
          ],
        },
        codeTabs: [
          {
            lang: "bash",
            label: "Preview, start and follow (REST)",
            filename: "import-from-rewardful.sh",
            code: `# 1. Preview (nothing is stored): counts, sample rows, status mapping
curl -fsS -X POST "{{API_ORIGIN}}/v1/imports" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" -H "Content-Type: application/json" \\
  -d '{"source":"rewardful","apiKey":"'"$REWARDFUL_API_SECRET"'","programId":"prg_...","dryRun":true}'

# 2. Start the background import (unpaid approved commissions stay history by default)
curl -fsS -X POST "{{API_ORIGIN}}/v1/imports" \\
  -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY" -H "Content-Type: application/json" \\
  -d '{"source":"rewardful","apiKey":"'"$REWARDFUL_API_SECRET"'","programId":"prg_...","options":{"unpaidApprovedAs":"history"}}'

# 3. Progress and report (add ?format=csv for the conflict report); cancel with POST /v1/imports/imp_.../cancel
curl -fsS "{{API_ORIGIN}}/v1/imports/imp_..." -H "Authorization: Bearer $OPENFILIATE_SECRET_KEY"`,
          },
        ],
      },
    ],
  },
];

export function getDocGuideById(id: string | null | undefined, locale?: string | null): DocGuideEntry {
  const resolved = resolveDocGuideSlug(id) ?? "quickstart";
  const base = DOC_GUIDES_CATALOG.find((g) => g.id === resolved) ?? DOC_GUIDES_CATALOG[0]!;
  return localizeDocGuideEntry(base, locale);
}

export interface DocSearchHit {
  guideId: DocGuideId;
  guideTitle: string;
  categoryLabel: string;
  sectionId?: string;
  sectionHeading?: string;
  snippet: string;
  score: number;
}

export function searchDocCatalog(query: string, limit = 12, locale?: string | null): DocSearchHit[] {
  const catalog = getLocalizedDocsCatalog(locale);
  const q = query.trim().toLowerCase();
  if (!q) {
    return catalog.slice(0, limit).map((g) => ({
      guideId: g.id,
      guideTitle: g.title,
      categoryLabel: g.categoryLabel,
      snippet: g.summary,
      score: 1,
    }));
  }

  const parsed = parseDocsQuery(query);
  if (!parsed) return [];
  const { phrase, terms, matchers } = parsed;
  const hits: DocSearchHit[] = [];

  const sectionText = (sec: DocSection) =>
    [
      ...sec.paragraphs,
      ...(sec.steps ?? []),
      ...(sec.bullets ?? []),
      ...(sec.table ? sec.table.rows.map((r) => r.join(" ")) : []),
    ].join(" ");
  // One lowercase document per guide (localized + English), for the rarity weights.
  const docs = catalog.map((g, i) => {
    const b = DOC_GUIDES_CATALOG[i] ?? g;
    return [g.title, b.title, g.summary, b.summary, g.id, ...g.aliases, ...g.sections.map((x) => `${x.heading} ${sectionText(x)}`), ...b.sections.map((x) => `${x.heading} ${sectionText(x)}`)]
      .join(" ")
      .toLowerCase();
  });
  const weights = docsTermWeights(parsed, docs);

  for (let i = 0; i < catalog.length; i++) {
    const guide = catalog[i]!;
    const baseGuide = DOC_GUIDES_CATALOG[i] ?? guide;
    const titleLower = `${guide.title} ${baseGuide.title}`.toLowerCase();
    const summaryLower = `${guide.summary} ${baseGuide.summary}`.toLowerCase();
    const idAndAliases = [guide.id, ...guide.aliases].map((a) => a.toLowerCase()).join(" ");
    let guideRaw = 0;
    let guideMatched = 0;
    // A guide "matches" a word when the word appears anywhere in it; title, aliases and summary score it.
    terms.forEach((_t, ti) => {
      const m = matchers[ti]!;
      const w = weights[ti]!;
      let inc = 0;
      inc += 14 * w * m(idAndAliases);
      inc += 12 * w * m(titleLower);
      inc += 6 * w * m(summaryLower);
      guideMatched += Math.max(m(titleLower), m(summaryLower), m(idAndAliases), m(docs[i]!));
      guideRaw += inc;
    });
    if (terms.length > 1 && titleLower.includes(phrase)) guideRaw += 20;
    const guideScore = withCoverage(guideRaw, guideMatched, terms.length);
    if (guideScore > 0) {
      hits.push({
        guideId: guide.id,
        guideTitle: guide.title,
        categoryLabel: guide.categoryLabel,
        snippet: guide.summary,
        score: guideScore,
      });
    }

    for (let sIdx = 0; sIdx < guide.sections.length; sIdx++) {
      const sec = guide.sections[sIdx]!;
      const baseSec = baseGuide.sections[sIdx] ?? sec;
      const headingLower = `${sec.heading} ${baseSec.heading}`.toLowerCase();
      const localizedJoined = sectionText(sec);
      const bodyLower = [
        localizedJoined,
        ...baseSec.paragraphs,
        ...(baseSec.steps ?? []),
        ...(baseSec.bullets ?? []),
        ...(sec.codeTabs ? sec.codeTabs.map((c) => `${c.label} ${c.code}`) : []),
      ]
        .join(" ")
        .toLowerCase();

      let secRaw = 0;
      let secMatched = 0;
      terms.forEach((_t, ti) => {
        const m = matchers[ti]!;
        const w = weights[ti]!;
        const inHeading = m(headingLower);
        const inBody = m(bodyLower);
        secRaw += 10 * w * inHeading + 4 * w * inBody;
        secMatched += Math.max(inHeading, inBody, m(titleLower));
      });
      if (terms.length > 1 && (headingLower.includes(phrase) || bodyLower.includes(phrase))) secRaw += 12;
      const secScore = withCoverage(secRaw, secMatched, terms.length);
      if (secScore > 0) {
        const locLower = localizedJoined.toLowerCase();
        const firstLocIdx = locLower.indexOf(terms[0]!);
        let rawSnippet: string;
        let snippetStart = 0;
        if (firstLocIdx >= 0) {
          snippetStart = Math.max(0, firstLocIdx - 36);
          rawSnippet = localizedJoined.slice(snippetStart, snippetStart + 140).replace(/\s+/g, " ").trim();
        } else {
          rawSnippet = (sec.paragraphs[0] ?? guide.summary).slice(0, 140).trim();
        }
        hits.push({
          guideId: guide.id,
          guideTitle: guide.title,
          categoryLabel: guide.categoryLabel,
          sectionId: sec.id,
          sectionHeading: sec.heading,
          snippet: snippetStart > 0 ? `…${rawSnippet}…` : rawSnippet,
          score: secScore,
        });
      }
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * Renders a single guide as clean, zero-HTML-noise Markdown with YAML frontmatter
 * for `GET /:guide.md`, `GET /:locale/:guide.md`, and the "Copy Page as Markdown for LLM" button.
 */
export function renderDocGuideMarkdown(
  guideId: DocGuideId,
  baseCtx?: DocInterpolationContext,
  locale?: string | null,
  /** `indexPointer: false` leaves out the line pointing at llms.txt (llms-full.txt joins every page). */
  opts?: { indexPointer?: boolean },
): string {
  const loc = normalizeLocale(locale);
  const ctx: DocInterpolationContext = { ...baseCtx, locale: loc };
  const guide = getDocGuideById(guideId, loc);
  const docsOrigin = (ctx?.docsOrigin?.trim() || "https://docs.openfiliate.com").replace(/\/$/, "");
  const locPrefix = loc === "en" ? "" : `/${loc}`;
  const pageUrl = guide.id === "quickstart" ? `${docsOrigin}${locPrefix || ""}` : `${docsOrigin}${locPrefix}/${guide.id}`;
  const mdUrl = `${docsOrigin}${locPrefix}/${guide.id}.md`;

  const lines: string[] = [
    "---",
    `title: "${guide.title.replace(/"/g, '\\"')}"`,
    `description: "${guide.summary.replace(/"/g, '\\"')}"`,
    `category: "${guide.categoryLabel}"`,
    `lang: "${loc}"`,
    `url: "${pageUrl}"`,
    `markdown_url: "${mdUrl}"`,
    "---",
    "",
    // Agents that land on one page learn where the rest is (the same pointer Mintlify-style docs use).
    ...(opts?.indexPointer === false ? [] : [`> Documentation index: ${docsOrigin}/llms.txt (every page, with a one-line summary each)`, ""]),
    `# ${guide.title}`,
    "",
    `> ${interpolateDocTokens(guide.summary, ctx)}`,
    "",
  ];

  if (guide.callouts?.length) {
    for (const c of guide.callouts) {
      lines.push(`> **[${c.kind.toUpperCase()}] ${c.title}**: ${interpolateDocTokens(c.body, ctx)}`, "");
    }
  }

  for (const sec of guide.sections) {
    lines.push(`## ${sec.heading}`, "");
    for (const p of sec.paragraphs) {
      lines.push(interpolateDocTokens(p, ctx), "");
    }
    if (sec.steps?.length) {
      sec.steps.forEach((step, idx) => {
        lines.push(`${idx + 1}. ${interpolateDocTokens(step, ctx)}`);
      });
      lines.push("");
    }
    if (sec.bullets?.length) {
      for (const b of sec.bullets) {
        lines.push(`- ${interpolateDocTokens(b, ctx)}`);
      }
      lines.push("");
    }
    if (sec.table) {
      lines.push(`| ${sec.table.headers.join(" | ")} |`);
      lines.push(`| ${sec.table.headers.map(() => "---").join(" | ")} |`);
      for (const row of sec.table.rows) {
        lines.push(`| ${row.map((cell) => interpolateDocTokens(cell, ctx).replace(/\|/g, "\\|")).join(" | ")} |`);
      }
      lines.push("");
    }
    if (sec.codeTabs?.length) {
      for (const tab of sec.codeTabs) {
        const headerComment = tab.filename ? `### ${tab.label} (\`${tab.filename}\`)` : `### ${tab.label}`;
        lines.push(headerComment, "", `\`\`\`${tab.lang}`, interpolateDocTokens(tab.code, ctx), "```", "");
      }
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Generates the Answer.AI standard `/llms.txt` index file (curated links + technical summaries).
 */
export function renderLlmsTxt(ctx?: DocInterpolationContext, locale?: string | null): string {
  const loc = normalizeLocale(locale);
  const docsOrigin = (ctx?.docsOrigin?.trim() || "https://docs.openfiliate.com").replace(/\/$/, "");
  const apiOrigin = (ctx?.apiOrigin?.trim() || "https://app.openfiliate.com").replace(/\/$/, "");
  const trackingOrigin = (ctx?.trackingOrigin?.trim() || "https://t.openfiliate.com").replace(/\/$/, "");
  const locPrefix = loc === "en" ? "" : `/${loc}`;
  const localizedCategories = getDocCategories(loc);
  const localizedCatalog = getLocalizedDocsCatalog(loc);

  const lines: string[] = [
    "# OpenFiliate Documentation",
    "",
    "> OpenFiliate is an affiliate, creator and promo-code platform for web and mobile apps: partner links and codes, commissions in a double-entry ledger, partner payouts and tax forms. It runs as OpenFiliate Cloud or self-hosted on Cloudflare.",
    "",
    "## Instructions for AI agents",
    "",
    "- Work in test mode first: use test keys (`of_pk_test_…` in the browser or app, `of_sk_test_…` on the server). Test data is separate from live data and never pays anyone. Switch to live keys only when the user asks.",
    `- SDK packages ready to install: ${PUBLISHED_SDK_NAMES}.${UNPUBLISHED_SDK_NAMES ? ` Not published yet, so don't install them: ${UNPUBLISHED_SDK_NAMES}.` : ""} Without an SDK, use the script tag in the browser (\`<script async src="${trackingOrigin}/of.js" data-key="of_pk_test_…"></script>\`) and call the REST API over HTTPS on servers (\`POST ${apiOrigin}/v1/conversions\` with \`Authorization: Bearer of_sk_…\`).`,
    "- Never put a secret key (`of_sk_…`) in browser or mobile code. Amounts are integer minor units (`4900` = $49.00). Send an `Idempotency-Key` with every sale so retries are not counted twice.",
    `- Errors are \`{ "error": { "code", "message", "retryable", "next_step" } }\`: do what \`next_step\` says, and repeat a request unchanged only when \`retryable\` is true (RFC 9457 problem details with \`Accept: application/problem+json\`); every code with its fix: ${docsOrigin}${locPrefix}/errors.md. Scopes each route needs: ${docsOrigin}${locPrefix}/scopes.md. \`GET ${apiOrigin}/v1\` lists where the OpenAPI document, MCP servers and auth metadata are.`,
    `- Remote MCP server: ${apiOrigin}/v1/mcp (OAuth sign-in on OpenFiliate Cloud; see ${docsOrigin}${locPrefix}/ai.md). It speaks MCP 2026-07-28 (stateless; start with \`server/discover\`) and, after \`initialize\`, 2025-11-25 and earlier. A missing permission returns 403 with \`WWW-Authenticate: Bearer error="insufficient_scope", scope="…"\`.`,
    `- Partner MCP server (for affiliates and creators, acting as the partner, never the brand): ${apiOrigin}/portal/mcp. Partners sign in with their partner account (scopes \`portal:read\` / \`portal:write\`); brand keys are refused there. See ${docsOrigin}${locPrefix}/ai.md#partner-mcp.`,
    `- Developers and coding agents: follow ${docsOrigin}${locPrefix}/developer-quickstart.md. Otherwise start with ${docsOrigin}${locPrefix}/quickstart.md. Add \`.md\` to any page URL, or send \`Accept: text/markdown\`, to get Markdown.`,
    "",
    "## CLI and MCP setup",
    "",
    "- `npx @openfiliate/cli@latest login`: sign in with OAuth in the browser (no key to paste). No browser on this machine (SSH, containers, an agent's remote sandbox)? `login --device` prints a page and a code; the person opens the page on any device, enters the code and approves. Agents get it as one JSON line on stderr (`\"status\":\"action_required\"`) to show the user. Never ask the user to paste a key into the chat.",
    "- No account yet? `npx @openfiliate/cli@latest sandbox create` (OpenFiliate Cloud) makes a test-only workspace with test keys and no sign-up (or `POST https://app.openfiliate.com/control/sandboxes`). Give the person the claim link it prints (also one `\"reason\":\"claim_sandbox\"` JSON line on stderr) so they can keep it; unclaimed it sends no email, serves no public links and is erased after 7 days. Claiming revokes the sandbox key: run `login` afterwards.",
    `- Conversion paths: \`GET ${apiOrigin}/v1/customers/{id}/journey\` returns one customer's partner clicks, codes, sign-up, milestones, sales and refunds in order (credited step marked); \`GET ${apiOrigin}/v1/analytics/conversion-paths\` summarizes touches and time to the first sale, each partner's introducer / closer / assist roles and a what-if comparison of attribution rules; \`GET ${apiOrigin}/v1/analytics/funnel\` (clicks → sign-ups → first sales by partner, traffic channel, country or device) and \`GET ${apiOrigin}/v1/analytics/tracking-health\` check the data; \`POST ${apiOrigin}/v1/events\` records a milestone (never a commission). MCP: \`get_customer_journey\`, \`get_conversion_paths\`, \`get_program_metrics\` (funnel, tracking health). Raw clicks nobody bought through are deleted after 13 months by default.`,
    "- `npx @openfiliate/cli@latest <command> --json`: one JSON document on stdout; errors as JSON on stderr with `code`, `hint`, `request_id`. Exit codes: 0 ok, 2 usage, 3 auth, 4 API refused, 5 network, 6 a check failed, 130 cancelled. It never prompts without a terminal.",
    "- `npx @openfiliate/cli@latest init`: detect the stack, pick a program, write test keys to the env file and an OpenFiliate block to AGENTS.md (and an `@AGENTS.md` import into an existing CLAUDE.md, which Claude Code needs to read it).",
    "- `npx @openfiliate/cli@latest doctor`: check keys, tracking script, webhooks and test mode; run it before calling an integration done.",
    "- `npx @openfiliate/cli@latest webhooks trigger`: send a signed test event to your webhook endpoint.",
    `- \`npx @openfiliate/cli@latest mcp install\`: add ${apiOrigin}/v1/mcp to Claude Code, Cursor, VS Code, Devin or Codex. By hand in Claude Code: \`claude mcp add --transport http openfiliate ${apiOrigin}/v1/mcp\`, then \`/mcp\` to sign in.`,
    `- \`npx @openfiliate/cli@latest skills install\` (or \`npx skills add ${docsOrigin}\`): install the agent skills below.`,
    "- Claude Code plugin (skills + MCP server): `claude plugin marketplace add openfiliate/openfiliate`, then `claude plugin install openfiliate@openfiliate`.",
    "- Over MCP, the `set-up-tracking` prompt and the `openfiliate://integration-status` resource return a program's publishable key, the snippets to add and what is still missing.",
    `- \`GET ${apiOrigin}/v1/whoami\` shows the workspace, mode and scopes of a credential. OAuth tokens: send \`X-OpenFiliate-Env: test\` until going live. Error bodies carry \`doc_url\` and \`request_id\`.`,
    "",
    `- Complete docs in one file: [llms-full.txt](${docsOrigin}${locPrefix}/llms-full.txt)`,
    `- Self-hosted (Cloudflare) docs: [oss/llms.txt](${docsOrigin}${locPrefix}/oss/llms.txt)`,
    "- Self-hosted edition source code (server: Elastic License 2.0; SDKs and CLI: MIT): [github.com/openfiliate/openfiliate](https://github.com/openfiliate/openfiliate)",
    "- Self-hosted vs Cloud and the license in plain words: [openfiliate.com/open-source](https://openfiliate.com/open-source)",
    `- OpenAPI 3.1 specification: [openapi.json](${docsOrigin}/openapi.json)`,
    `- Agent skills index: [/.well-known/agent-skills/index.json](${docsOrigin}/.well-known/agent-skills/index.json)`,
    `- MCP server cards (SEP-2127): [brand server](${apiOrigin}/v1/mcp/server-card), [partner server](${apiOrigin}/portal/mcp/server-card); both listed in [/.well-known/ai-catalog.json](${apiOrigin}/.well-known/ai-catalog.json). API catalog (RFC 9727): [/.well-known/api-catalog](${apiOrigin}/.well-known/api-catalog)`,
    `- Tracking script: ${trackingOrigin}/of.js`,
    "",
    "## Agent Skills (SKILL.md)",
    "",
    `- [openfiliate-quickstart](${docsOrigin}/.well-known/agent-skills/openfiliate-quickstart/SKILL.md): Add OpenFiliate to a project end to end: CLI sign-in, stack detection, tracking, server sales, webhook verification, test mode, go-live.`,
    `- [openfiliate-cli](${docsOrigin}/.well-known/agent-skills/openfiliate-cli/SKILL.md): Command reference for the openfiliate CLI (login, init, doctor, mcp install, skills install, webhooks trigger).`,
    `- [openfiliate-integrate](${docsOrigin}/.well-known/agent-skills/openfiliate-integrate/SKILL.md): Wire web, Stripe, Shopify, Paddle, Polar, Clerk & Auth0 attribution, or any payment provider via a signed custom webhook or the REST API.`,
    `- [openfiliate-mobile-iap](${docsOrigin}/.well-known/agent-skills/openfiliate-mobile-iap/SKILL.md): Implement StoreKit 2, Play Billing & RevenueCat creator promo codes with 15%/30% store-fee math.`,
    `- [openfiliate-webhooks-s2s](${docsOrigin}/.well-known/agent-skills/openfiliate-webhooks-s2s/SKILL.md): Verify raw-body OpenFiliate-Signature HMAC-SHA256 webhooks & S2S postbacks.`,
    `- [openfiliate-revops-mcp](${docsOrigin}/.well-known/agent-skills/openfiliate-revops-mcp/SKILL.md): Operate partner RevOps, fraud triage, ledger audits & payouts over MCP (/v1/mcp).`,
    "",
  ];

  for (const cat of localizedCategories) {
    const guides = localizedCatalog.filter((g) => g.category === cat.id);
    if (!guides.length) continue;
    lines.push(`## ${cat.label}`, "");
    for (const g of guides) {
      lines.push(`- [${g.title}](${docsOrigin}${locPrefix}/${g.id}.md): ${interpolateDocTokens(g.summary, ctx)}`);
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd() + "\n";
}

/**
 * Generates `/llms-full.txt` aggregating every documentation guide into one clean Markdown corpus
 * for one-shot ingestion by AI coding agents (Cursor, Claude Code, Antigravity, Devin).
 */
export function renderLlmsFullTxt(ctx?: DocInterpolationContext, locale?: string | null): string {
  const loc = normalizeLocale(locale);
  const docsOrigin = (ctx?.docsOrigin?.trim() || "https://docs.openfiliate.com").replace(/\/$/, "");
  const header = [
    "# OpenFiliate — Complete Developer Documentation Corpus (llms-full.txt)",
    "",
    `Canonical Docs Subdomain: ${docsOrigin}`,
    `Language: ${loc}`,
    `OpenAPI 3.1 Spec: ${docsOrigin}/openapi.json`,
    "",
    "---",
    "",
  ].join("\n");

  const body = DOC_GUIDES_CATALOG.map((g) => renderDocGuideMarkdown(g.id, ctx, loc, { indexPointer: false })).join("\n\n---\n\n");
  return `${header}${body}`;
}
