import { AR_OSS_DOCS_PACK } from "./oss-docs-locales/ar.js";
import { DE_OSS_DOCS_PACK } from "./oss-docs-locales/de.js";
import { ES_OSS_DOCS_PACK } from "./oss-docs-locales/es.js";
import { FR_OSS_DOCS_PACK } from "./oss-docs-locales/fr.js";
import { JA_OSS_DOCS_PACK } from "./oss-docs-locales/ja.js";
import { KO_OSS_DOCS_PACK } from "./oss-docs-locales/ko.js";
import { PT_BR_OSS_DOCS_PACK } from "./oss-docs-locales/pt-BR.js";
import { ZH_CN_OSS_DOCS_PACK } from "./oss-docs-locales/zh-CN.js";
import { ZH_TW_OSS_DOCS_PACK } from "./oss-docs-locales/zh-TW.js";
import { OSS_DOCS_SUPPLEMENTS } from "./oss-docs-locales/supplements.js";
import { docsTermWeights, parseDocsQuery, withCoverage } from "./docs-search.js";
import {
  interpolateDocTokens,
  type DocCallout,
  type DocCodeTab,
  type DocInterpolationContext,
  type DocSearchHit,
  type DocSection,
  type DocTable,
} from "./docs-catalog.js";
import { normalizeLocale, type SupportedLocaleCode } from "./i18n.js";

export type DocsEdition = "cloud" | "oss";

export type OssDocCategoryId =
  | "oss-overview"
  | "oss-deploy"
  | "oss-operations"
  | "oss-community";

export const OSS_DOC_GUIDE_IDS = [
  "oss-quickstart",
  "oss-edition-comparison",
  "oss-architecture",
  "oss-cloudflare-deploy",
  "oss-env-security",
  "oss-webhooks-sdks",
  "oss-ledger-byok-payouts",
  "oss-mcp-ai",
  "oss-backups-upgrades",
  "oss-local-dev-testing",
  "oss-contributing-security",
  "oss-cloud-migration",
] as const;

export type OssDocGuideId = (typeof OSS_DOC_GUIDE_IDS)[number];

export interface OssDocGuideEntry {
  id: OssDocGuideId;
  slug: string;
  aliases: string[];
  category: OssDocCategoryId;
  categoryLabel: string;
  title: string;
  shortTitle: string;
  summary: string;
  readingMinutes: number;
  callouts?: DocCallout[];
  sections: DocSection[];
}

export const OSS_DOC_CATEGORIES: ReadonlyArray<{ id: OssDocCategoryId; label: string }> = [
  { id: "oss-overview", label: "Self-Hosting & Architecture" },
  { id: "oss-deploy", label: "Deployment & Hardening" },
  { id: "oss-operations", label: "Day-2 Ops, Payouts & AI" },
  { id: "oss-community", label: "Development, Security & Migration" },
];

export const OSS_DOC_GUIDES_CATALOG: ReadonlyArray<OssDocGuideEntry> = [
  // =========================================================================
  // 1. 5-MINUTE SELF-HOST QUICKSTART
  // =========================================================================
  {
    id: "oss-quickstart",
    slug: "quickstart",
    aliases: ["index", "oss", "self-host", "getting-started", "install", "cli"],
    category: "oss-overview",
    categoryLabel: "Self-Hosting & Architecture",
    title: "Self-Host Quickstart on Cloudflare",
    shortTitle: "Self-Host Quickstart",
    summary:
      "Deploy your own single-tenant OpenFiliate on Cloudflare Workers: install, create the D1 database, set the secrets, deploy and create the first owner account.",
    readingMinutes: 6,
    callouts: [
      {
        kind: "info",
        title: "Install from the GitHub repository",
        body: "Self-hosting runs from a clone of the public GitHub repository, [openfiliate/openfiliate](https://github.com/openfiliate/openfiliate). The `create-openfiliate` and `@openfiliate/self-host` packages aren't published to npm, so follow the repository steps below. The developer CLI for connecting apps is on npm as `@openfiliate/cli`.",
      },
    ],
    sections: [
      {
        id: "requirements",
        heading: "1. What you need",
        paragraphs: [
          "Node.js 22.18 or newer, the pnpm version named in `package.json`, and a Cloudflare account on the Workers Paid plan (Durable Objects, Queues and Workflows need it). Everything runs in your Cloudflare account: a Worker, a D1 database, three Durable Objects, an R2 bucket, a KV namespace, a queue and Workers AI. There is no server or database to run yourself.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Get the code and run it locally",
            filename: "terminal",
            code: `git clone https://github.com/openfiliate/openfiliate.git
cd openfiliate
pnpm install
pnpm dev:self-host      # http://localhost:5173/app with a built-in development secret`,
          },
        ],
      },
      {
        id: "deploy-cloudflare",
        heading: "2. Deploy to Cloudflare",
        paragraphs: [
          "Sign in once with `npx wrangler login`. Then create the resources, put their IDs into `wrangler.jsonc` at the repository root, set the secrets and deploy. Resource names below match `wrangler.jsonc`; if you change a name, change it in both places.",
        ],
        steps: [
          "Create the database: `npx wrangler d1 create openfiliate-db`, and paste the printed `database_id` into `d1_databases[0].database_id` in `wrangler.jsonc`.",
          "Create the cache: `npx wrangler kv namespace create CACHE_KV`, and paste the printed `id` into `kv_namespaces[0].id`.",
          "Create the bucket and queues: `npx wrangler r2 bucket create openfiliate-assets`, `npx wrangler queues create openfiliate-selfhost-events` and `npx wrangler queues create openfiliate-selfhost-events-dlq`.",
          "Set the signing secret (32+ random characters; it also encrypts tax IDs and payout credentials, so keep a copy in your password manager): `openssl rand -hex 32`, then `npx wrangler secret put SIGNING_SECRET` and paste it.",
          "Set a setup token, which protects the first sign-up: `npx wrangler secret put SETUP_TOKEN` and enter a long random value of your own.",
          "Add your public address to `vars` in `wrangler.jsonc`, next to `BRAND_NAME`: `\"OF_PUBLIC_ORIGIN\": \"https://partners.example.com\"`. Emails use it for their links; without it the getting-started emails to partners are not sent and reminder emails have no buttons. See [Environment variables]({{DOCS_ORIGIN}}/oss/env-security).",
          "Deploy: `pnpm run deploy:button`. It builds the app, applies the database migrations and runs `wrangler deploy`. (The database tables are also created on first start.)",
        ],
      },
      {
        id: "first-owner",
        heading: "3. Create the owner account",
        paragraphs: [
          "Open `https://<your-worker>.workers.dev/auth/signup` (or your custom domain), enter the setup token from step 2, and create the owner account. Then follow [Start here]({{DOCS_ORIGIN}}/quickstart): create a program, copy the tracking code from **Settings** → **Developers**, and record a test sale.",
          "Didn't set `SETUP_TOKEN`? The token is then derived from your signing secret: `SIGNING_SECRET='<your secret>' node -e 'console.log(require(\"crypto\").createHmac(\"sha256\", process.env.SIGNING_SECRET).update(\"openfiliate:first-owner-setup:v1\").digest(\"hex\").slice(0, 32))'`. On `localhost` no token is asked for. The token has no effect once an owner exists.",
          "Prefer Cloudflare's `cf` CLI? `apps/self-host/cloudflare.config.ts` declares the same resources: put `SIGNING_SECRET=…` and `SETUP_TOKEN=…` in a git-ignored `apps/self-host/.env.production`, then run `cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production` (set `OF_PUBLIC_ORIGIN` in your shell first). See [Cloudflare deployment]({{DOCS_ORIGIN}}/oss/cloudflare-deploy).",
        ],
      },
      {
        id: "package-path",
        heading: "Bootstrap CLI in the repository",
        paragraphs: [
          "The repository includes a bootstrap CLI that isn't published to npm. Run it from your clone with `node cli/create-openfiliate/src/cli.mjs <command>`: `doctor` checks your Node.js version and whether a Cloudflare CLI (`cf` or `wrangler`) is available, and `export` / `import-cloud` move your data (see [Backups and upgrades]({{DOCS_ORIGIN}}/oss/backups-upgrades)). Its `init` command scaffolds a standalone project that depends on the `@openfiliate/self-host` package, which isn't published yet, so deploy from the repository as described above.",
        ],
      },
    ],
  },

  // =========================================================================
  // 2. EDITION COMPARISON & OPEN-CORE LICENSING
  // =========================================================================
  {
    id: "oss-edition-comparison",
    slug: "edition-comparison",
    aliases: ["comparison", "cloud-vs-oss", "license", "elv2", "open-core", "features"],
    category: "oss-overview",
    categoryLabel: "Self-Hosting & Architecture",
    title: "Self-Hosted vs. Cloud: Features and License",
    shortTitle: "Edition Matrix & License",
    summary:
      "What is included in OpenFiliate Self-Hosted and in OpenFiliate Cloud, and how the ELv2 server license and the MIT SDK license work.",
    readingMinutes: 5,
    callouts: [
      {
        kind: "info",
        title: "When to Self-Host vs. Use OpenFiliate Cloud",
        body: "Choose Self-Hosted when strict data-residency mandates require every D1 row and Durable Object ledger to live inside your own Cloudflare account. Choose OpenFiliate Cloud when you want the Stripe and Shopify apps, Consolidated single-invoice payouts, Cloudflare for SaaS custom domains, and zero Day-2 maintenance.",
      },
    ],
    sections: [
      {
        id: "feature-parity-matrix",
        heading: "Side-by-Side Capability Matrix",
        paragraphs: [
          "OpenFiliate never cripples core attribution, fraud protection, or double-entry accounting in the self-hosted edition. Differences reflect single-tenant self-operation versus multi-tenant managed network infrastructure:",
        ],
        table: {
          headers: ["Capability", "Self-Hosted (`openfiliate`, ELv2)", "OpenFiliate Cloud (`openfiliate.com`)"],
          rows: [
            ["First-Party Web Tracking (`of.js` < 5 KB) & Safari ITP Middleware", "✅ Included (unlimited clicks)", "✅ Included ($0 click overages)"],
            ["Web & Mobile Creator Promo Codes (`StoreKit 2`, `Play Billing`, `RevenueCat`)", "✅ Included (15%/30% net store-fee math)", "✅ Included"],
            ["Serialized Double-Entry Ledger (`ProgramLedgerDO`) & Atomic Coupon Caps", "✅ Included", "✅ Included (isolated tenant cells)"],
            ["13 Official SDKs + Tracking Script (TS, React Native, Python, Go, PHP, Ruby, Java, C#, Rust, Swift, Kotlin, Flutter)", "✅ MIT-licensed (identical `baseUrl` override)", "✅ MIT-licensed"],
            ["Remote MCP (`/v1/mcp`), OpenAPI 3.1 & `llms.txt`", "✅ Included on your own domain", "✅ Included + Hosted OAuth 2.1 DCR"],
            ["W-9 / W-8BEN / DAC7 AES-256-GCM Tax Vault & 1099-NEC Exports", "✅ Included", "✅ Included + Cross-Brand Reuse"],
            ["Partner Payouts", "BYOK Direct APIs (Stripe/Wise/PayPal/USDC) + Mass-Pay CSVs", "BYOK Direct ($0 fee) + Consolidated Single-Invoice Payouts"],
            ["Billing & RevOps Integrations", "Signed Webhooks (`whsec_...`) & API Keys", "Also the Stripe app, the Shopify app and the WordPress plugin, connected from the Cloud console (the WordPress plugin is on WordPress.org; the Stripe and Shopify store listings are in review)"],
            ["Custom Domains & White-Label SSL", "Configure on your own Cloudflare Zone / Worker Routes", "Automated Cloudflare for SaaS CNAME + Custom SPF/DKIM Sender Domains"],
            ["Creator Passport & Public Partner Marketplace", "Single-brand `/portal` per deployment", "Cross-brand Creator Passport (`/passport`) & Verified EPC Marketplace"],
            ["Backups, Upgrades & SLA", "Self-managed via Wrangler D1 Time-Travel", "Managed zero-downtime upgrades; 99.99% uptime guaranteed in the Enterprise contract only"],
          ],
        },
      },
      {
        id: "licensing-elv2-and-mit",
        heading: "ELv2 Server License & MIT SDK License",
        paragraphs: [
          "The OpenFiliate server engine (`packages/*`, `apps/self-host` and everything else outside `sdks/` and `cli/openfiliate/`) is licensed under the standard, unmodified **Elastic License 2.0 (ELv2)**:",
        ],
        bullets: [
          "**Permitted (royalty-free)**: Using, copying, modifying, distributing and self-hosting OpenFiliate freely.",
          "**Not Permitted**: Providing OpenFiliate to others as a hosted or managed service that gives them access to a substantial set of its features; circumventing its license-key functionality; removing its licensing or copyright notices.",
          "**MIT License for `sdks/*`**: Everything under `sdks/`, the 13 SDKs and the tracking script (`@openfiliate/tracking-script`, `@openfiliate/sdk-web`, `@openfiliate/sdk-server`, `@openfiliate/sdk-mobile`, Python, Go, PHP, Ruby, Java, .NET, Rust, Swift, Kotlin, and Flutter), is **MIT-licensed** (`sdks/LICENSE`), so you can bundle and ship them inside any app, including proprietary commercial ones.",
        ],
      },
    ],
  },

  // =========================================================================
  // 3. MONOREPO & EDGE ARCHITECTURE
  // =========================================================================
  {
    id: "oss-architecture",
    slug: "architecture",
    aliases: ["topology", "monorepo", "packages", "internals", "durable-objects-design"],
    category: "oss-overview",
    categoryLabel: "Self-Hosting & Architecture",
    title: "How a Self-Hosted Instance Works",
    shortTitle: "System Architecture",
    summary:
      "How OpenFiliate eliminates race conditions and container sprawl using Cloudflare Workers, D1 relational storage, single-threaded SQLite Durable Objects, and durable Workflows.",
    readingMinutes: 7,
    sections: [
      {
        id: "package-layering",
        heading: "How the packages fit together",
        paragraphs: [
          "The `openfiliate` repository is structured as a strict dependency-inverted TypeScript monorepo so pure financial and attribution math never depends on HTTP or database globals:",
        ],
        table: {
          headers: ["Workspace Package", "Responsibility"],
          rows: [
            ["`@openfiliate/core`", "Zero-IO domain kernel: Banker's rounding, FX micros, 10-rule attribution matrix, fraud heuristics, OKLCH contrast tokens, AES-256-GCM / HMAC crypto, 10-locale i18n, and OpenAPI 3.1."],
            ["`@openfiliate/db`", "Idempotent D1 SQLite schema migrations (`applyDataPlaneSchema`) and typed row models."],
            ["`@openfiliate/durable-objects`", "`ProgramLedgerDO` (serialized double-entry ledger + transactional outbox), `CouponCoordinatorDO` (atomic `max_redemptions` gate), and `LiveStreamDO` (WebSocket real-time events)."],
            ["`@openfiliate/integrations`", "Cryptographic webhook verifiers and normalizers for Stripe, Shopify, Apple V2 JWS (`x5c`), Google Play RTDN, RevenueCat, Adapty, Paddle, Polar, Lemon Squeezy, Chargebee, and WooCommerce."],
            ["`@openfiliate/auth`", "PBKDF2-SHA256 / Better Auth session management, scoped `of_pk_` / `of_sk_` API keys, and 6-role RBAC (`owner`, `admin`, `partner_manager`, `finance`, `developer`, `viewer`)."],
            ["`@openfiliate/api-engine`", "Hono HTTP router, BYOK payout batch executor (`executeMerchantByokBatch`), and Streamable HTTP Remote MCP server."],
            ["`@openfiliate/ui` & `@openfiliate/web-app`", "Shared React 19 + TanStack Router Merchant Console (`/app`), Partner Portal (`/portal`), and Docs Hub (`/docs`) + SSR fallbacks."],
            ["`apps/self-host`", "Single-tenant Cloudflare Worker entrypoint binding D1, R2, KV, Queues, 3 Durable Objects, and 4 Cloudflare Workflows."],
          ],
        },
      },
      {
        id: "state-and-consistency-model",
        heading: "Why SQLite Durable Objects Guarantee Zero Negative-Balance Races",
        paragraphs: [
          "Traditional self-hosted affiliate apps running on Postgres/MySQL suffer from classic `SELECT SUM(...) -> INSERT payout` race conditions when concurrent webhooks, refunds, and withdrawal requests collide.",
          "In OpenFiliate, every financial mutation for a program routes through a single-threaded **`ProgramLedgerDO`** instance keyed by `programId`. Inside the Durable Object's embedded SQLite storage, OpenFiliate enforces `SUM(debits) === SUM(credits)` atomically and never lets a payout take more than the available balance (a refund after the hold can make `payable` negative; later earnings pay it back), writing an outbox record that flushes idempotently to D1 (`DB`) for fast multi-partner SQL reporting.",
        ],
      },
    ],
  },

  // =========================================================================
  // 4. CLOUDFLARE PRODUCTION DEPLOYMENT
  // =========================================================================
  {
    id: "oss-cloudflare-deploy",
    slug: "cloudflare-deploy",
    aliases: ["deploy", "wrangler", "cf-cli", "d1", "r2", "queues", "custom-domain"],
    category: "oss-deploy",
    categoryLabel: "Deployment & Hardening",
    title: "Deploy to Production on Cloudflare",
    shortTitle: "Cloudflare Deployment",
    summary:
      "Step-by-step production deployment using either `cloudflare.config.ts` (`cf deploy`) or `wrangler.jsonc` (`wrangler deploy`), including D1, R2, Queues, Workflows, and custom domains.",
    readingMinutes: 6,
    sections: [
      {
        id: "bindings",
        heading: "Required & Optional Cloudflare Bindings",
        paragraphs: [
          "OpenFiliate `SelfHostEnv` (`apps/self-host/src/index.ts`) supports progressive enhancement: core attribution, portal, console, and ledger work with just `DB`, `COUPON_DO`, `LEDGER_DO`, `LIVE_DO`, and `SIGNING_SECRET`, while Queues, Workflows, KV, and R2 unlock background automation and creative asset hosting:",
        ],
        table: {
          headers: ["Binding", "Type", "Required?", "Purpose"],
          rows: [
            ["`DB`", "D1 Database", "Required", "Primary relational store for programs, affiliates, clicks, conversions, tax profiles, and ledger projections."],
            ["`LEDGER_DO` / `COUPON_DO` / `LIVE_DO`", "SQLite Durable Objects", "Required", "Serialized double-entry accounting, atomic coupon quota caps, and live SSE/WebSocket broadcasts."],
            ["`ASSETS`", "Workers Static Assets", "Recommended", "Serves the compiled React 19 SPA (`/app`, `/portal`, `/docs`); falls back cleanly to SSR HTML if unbound."],
            ["`MATURATION_WF` / `PAYOUT_WF` / `PARTNER_WF` / `WEBHOOK_WF`", "Cloudflare Workflows", "Recommended", "Durable multi-step execution for hold-window maturation, payout exports, partner onboarding, and webhook retries."],
            ["`EVENTS_QUEUE`", "Cloudflare Queue", "Optional", "Runs platform imports in the background and records events in the activity log, with a dead-letter queue (`*-dlq`)."],
            ["`ASSETS_R2` & `CACHE_KV`", "R2 Bucket & KV", "Optional", "R2 stores media kit files. The KV namespace is reserved for caching and not used yet."],
            ["`AI`", "Workers AI", "Optional", "AI fit check for partner applications and the recruiting-page draft. Without it those features return `501 ai_unavailable`; everything else works."],
          ],
        },
      },
      {
        id: "deploy-and-domain",
        heading: "Deploy and add a custom domain",
        paragraphs: [
          "Both config files declare the same resources: `wrangler.jsonc` at the repository root (for `wrangler`) and `apps/self-host/cloudflare.config.ts` (for Cloudflare's `cf` CLI, which creates missing resources by name). Use one of them.",
          "Then serve the Worker on a subdomain of your own site (for example `partners.yourdomain.com`): in the Cloudflare dashboard open the Worker → **Settings** → **Domains & Routes** → **Add** → **Custom domain**. A first-party domain keeps referral cookies longer in Safari and avoids ad blockers. Set `OF_PUBLIC_ORIGIN` to that address.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Wrangler",
            filename: "deploy-wrangler.sh",
            code: `pnpm install
npx wrangler login

# Create resources, then paste the printed IDs into wrangler.jsonc (database_id, kv id)
npx wrangler d1 create openfiliate-db
npx wrangler kv namespace create CACHE_KV
npx wrangler r2 bucket create openfiliate-assets
npx wrangler queues create openfiliate-selfhost-events
npx wrangler queues create openfiliate-selfhost-events-dlq

# Secrets (prompted, never typed on the command line)
npx wrangler secret put SIGNING_SECRET
npx wrangler secret put SETUP_TOKEN

# Build, apply D1 migrations and deploy
pnpm run deploy:button`,
          },
          {
            lang: "bash",
            label: "cf CLI",
            filename: "deploy-cf.sh",
            code: `pnpm install
cd apps/self-host
# Secrets in a git-ignored file (never typed on the command line)
printf 'SIGNING_SECRET=of_sec_%s\nSETUP_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" > .env.production
export OF_PUBLIC_ORIGIN=https://partners.yourdomain.com
cd ../.. && pnpm build && cd apps/self-host
npx cf deploy --mode production --secrets-file .env.production`,
          },
        ],
      },
    ],
  },

  // =========================================================================
  // 5. ENVIRONMENT VARIABLES & SECURITY HARDENING
  // =========================================================================
  {
    id: "oss-env-security",
    slug: "env-security",
    aliases: ["security", "secrets", "hardening", "env-vars", "configuration", "rbac"],
    category: "oss-deploy",
    categoryLabel: "Deployment & Hardening",
    title: "Environment Variables, Secrets and Security",
    shortTitle: "Secrets & Hardening",
    summary:
      "Complete reference for SelfHostEnv variables and mandatory production security checks before exposing your self-hosted instance to public internet traffic.",
    readingMinutes: 6,
    callouts: [
      {
        kind: "security",
        title: "Never Deploy with Placeholder SIGNING_SECRET",
        body: "SIGNING_SECRET signs merchant/partner JWTs, client conversion tokens, and derives AES-256-GCM keys for encrypted W-9/W-8BEN TINs and BYOK payout credentials. OpenFiliate's production runtime rejects weak or default placeholder secrets on public origins.",
      },
    ],
    sections: [
      {
        id: "env-reference",
        heading: "Complete `SelfHostEnv` Secret & Variable Reference",
        paragraphs: [
          "Keep secrets out of config files: with Wrangler use `npx wrangler secret put NAME`; with `cf`, list them in a git-ignored `.env.production` and pass it with `cf deploy --secrets-file .env.production`. Plain settings (`OF_PUBLIC_ORIGIN`, `BRAND_NAME`, `EMAIL_FROM`) go in `vars` in `wrangler.jsonc`. With `cf`, set `OF_PUBLIC_ORIGIN` in your shell, put `EMAIL_FROM` in `.env.production`, and change `BRAND_NAME` in `cloudflare.config.ts`. Never put secrets in `vars`:",
        ],
        table: {
          headers: ["Variable / binding", "Required?", "What it does"],
          rows: [
            ["`SIGNING_SECRET`", "Required (secret)", "32+ random characters (`openssl rand -hex 32`). Signs sessions and tokens and encrypts tax IDs and payout credentials. Changing it signs everyone out and makes saved payout credentials unreadable, so keep a copy. Requests fail with `503 server_misconfigured_signing_secret` without it."],
            ["`DATA_ENCRYPTION_KEY` / `DATA_ENCRYPTION_KEY_PREVIOUS`", "Recommended (secret)", "32+ random bytes, base64 (`openssl rand -base64 32`). Encrypts stored secrets (payout keys, webhook secrets, tax IDs, partner payout details) with a separate key per workspace, kept apart from `SIGNING_SECRET`. If unset, a key is derived from `SIGNING_SECRET` and a warning is logged. Keep a copy: values encrypted with it cannot be read without it. To rotate, move the old value to `DATA_ENCRYPTION_KEY_PREVIOUS` and set a new one; the hourly job re-encrypts stored values, then remove the old one."],
            ["`OF_PUBLIC_ORIGIN`", "Strongly recommended (text)", "Your public `https://` address, e.g. `https://partners.yourdomain.com`. Emails use it for links: without it partners' getting-started emails are not sent and daily reminder emails (applications waiting, sales held for review) have no buttons."],
            ["`SETUP_TOKEN`", "Recommended (secret)", "Required to create the first owner on a public hostname. If unset, it is derived from `SIGNING_SECRET` (see the quickstart). No effect once an owner exists."],
            ["`OF_LOCAL_DEV`", "Never in production", "`1` lets the built-in development signing secret work under `cf dev`. Setting it on a public deployment would let anyone who knows that public value forge sessions."],
            ["`BRAND_NAME`", "Optional (text)", "Workspace and portal name (default `OpenFiliate Self-Hosted`)."],
            ["`RESEND_API_KEY`", "Optional (secret)", "Key for Resend (or a Resend-compatible API) to send email. Without it no email is sent."],
            ["`EMAIL_FROM`", "Required with `RESEND_API_KEY` (text)", "A sender on a domain you verified with your email provider, e.g. `Acme Partners <partners@yourdomain.com>`."],
            ["`EMAIL_API_BASE`", "Optional (text)", "A Resend-compatible endpoint (default `https://api.resend.com`)."],
            ["`AI` (binding)", "Optional (Workers AI)", "Turns on the AI fit check for applications and the recruiting-page draft. Already declared in `wrangler.jsonc` and `cloudflare.config.ts`; uses Workers AI credits."],
            ["`OF_AI_SCREENING_MODEL`", "Optional (text)", "Workers AI model for the fit check (default `@cf/meta/llama-3.3-70b-instruct-fp8-fast`)."],
            ["`DATAFORSEO_LOGIN` / `DATAFORSEO_PASSWORD`", "Optional (secret)", "DataForSEO credentials for the brand-bidding monitor (preferred source)."],
            ["`DATAFORSEO_LOCATION_CODE`", "Optional (text)", "Country of the brand-bidding searches (default `2840`, United States)."],
            ["`SERPAPI_API_KEY`", "Optional (secret)", "SerpAPI key, used for the brand-bidding monitor when DataForSEO isn't set."],
            ["`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`", "Optional (secret)", "Google OAuth client for \"Sign in with Google\" in the console and partner portal. Both are needed."],
            ["`STRIPE_PLATFORM_KEY`", "Optional (secret)", "A Stripe secret key for the whole instance, used for Stripe payouts and partners' Stripe Connect onboarding when a program hasn't saved its own key (`STRIPE_API_KEY` is accepted too)."],
            ["`OF_HSTS_PRELOAD`", "Optional (text)", "`1` or `true` adds `preload` to the `Strict-Transport-Security` header. Only turn it on if you mean to submit your domain to the browsers' preload list; it is hard to undo."],
            ["`OF_CSP_CONNECT_SRC`", "Optional (text)", "Extra `https://`/`wss://` origins the console may connect to, separated by spaces or commas."],
            ["`STRIPE_API_BASE` / `WISE_API_BASE` / `PAYPAL_API_BASE`", "Testing only (text)", "Point payout calls at a mock server. Leave unset in production."],
          ],
        },
      },
      {
        id: "production-hardening-checklist",
        heading: "Mandatory 6-Point Production Hardening Checklist",
        paragraphs: [
          "Verify all six controls before inviting external affiliates:",
        ],
        steps: [
          "Rotate `SIGNING_SECRET` to at least 256 bits of cryptographic entropy (`of_sec_` + 64 hex chars) and keep an offline backup in your team password manager (rotating it later invalidates active sessions and requires re-saving encrypted BYOK keys).",
          "Serve exclusively over HTTPS behind Cloudflare TLS 1.2+ so `Secure; HttpOnly; SameSite=Lax` session cookies and HSTS are enforced. Never set `OF_LOCAL_DEV` outside local development.",
          "Enable Cloudflare WAF rate limiting on `/api/auth/*`, `/portal/api/auth/*`, and `/v1/sdk/coupons/redeem` (e.g. 60 requests/min per IP) to complement built-in application-level throttling.",
          "Issue least-privilege `of_sk_live_...` API keys scoped to specific RBAC permissions (`conversions:write` for checkout backends; `programs:read` + `conversions:read` for read-only BI/MCP clients) — never use wildcard `*` keys in application servers.",
          "Configure `oidc:<service-account-email>` on Google Play RTDN endpoints and verify `whsec_...` secrets on every Stripe, Shopify, Paddle, and Polar webhook route.",
          "Keep `apps/self-host/src/index.ts` ingress header stripping intact — it strips untrusted `X-OpenFiliate-Edge-Verified` and `X-OpenFiliate-Restricted-Program` headers on external requests.",
        ],
      },
    ],
  },

  // =========================================================================
  // 6. CONNECTING SDKS, MOBILE IAP & BILLING WEBHOOKS (SELF-HOSTED)
  // =========================================================================
  {
    id: "oss-webhooks-sdks",
    slug: "webhooks-sdks",
    aliases: ["sdks", "stripe-self-host", "mobile-self-host", "integrations-self-host"],
    category: "oss-deploy",
    categoryLabel: "Deployment & Hardening",
    title: "Connect SDKs and Webhooks to Your Instance",
    shortTitle: "SDKs & Webhooks Setup",
    summary:
      "Point the tracking script, server code and provider webhooks at your own instance by changing one address.",
    readingMinutes: 6,
    sections: [
      {
        id: "sdk-baseurl-override",
        heading: "Point the SDKs at your instance",
        paragraphs: [
          "Your application code stays identical between OpenFiliate Self-Hosted and OpenFiliate Cloud — only the endpoint origin (`{{API_ORIGIN}}`) changes:",
        ],
        codeTabs: [
          {
            lang: "html",
            label: "Web Snippet (of.js)",
            filename: "index.html",
            code: `<script
  async
  src="{{TRACKING_ORIGIN}}/of.js"
  data-key="{{PUBLISHABLE_KEY}}"
  data-endpoint="{{API_ORIGIN}}"
  data-welcome-banner="true"
  data-stripe-auto="true"
></script>`,
          },
          {
            lang: "typescript",
            label: "Node / TypeScript",
            filename: "openfiliate.ts",
            code: `import { OpenFiliateServer } from "@openfiliate/sdk-server";

export const ofServer = new OpenFiliateServer({
  baseUrl: "{{API_ORIGIN}}", // Your self-hosted Worker URL
  secretKey: process.env.OPENFILIATE_SECRET_KEY!,
});`,
          },
          {
            lang: "python",
            label: "Python / Go / PHP / Ruby",
            filename: "polyglot_self_host.py",
            code: `import os

from openfiliate import OpenFiliateClient

client = OpenFiliateClient(
    os.environ["OPENFILIATE_SECRET_KEY"],
    base_url="{{API_ORIGIN}}",  # Points directly to your self-hosted Worker!
)`,
          },
          {
            lang: "swift",
            label: "iOS Swift / Android Kotlin",
            filename: "AppBootstrap.swift",
            code: `import OpenFiliateKit

let ofKit = OpenFiliateMobileClient(
    publishableKey: "{{PUBLISHABLE_KEY}}",
    endpoint: URL(string: "{{API_ORIGIN}}")!
)`,
          },
        ],
      },
      {
        id: "inbound-webhook-routes",
        heading: "Self-Hosted Inbound Billing & Store Webhook Endpoints",
        paragraphs: [
          "Register your self-hosted webhook URLs inside each billing or app-store dashboard and save the matching signing secret in the console under **Settings** → **Developers** (where a provider guide says **Integrations**, use this page):",
        ],
        table: {
          headers: ["Provider", "Self-Hosted Webhook URL", "Signature Verification"],
          rows: [
            ["Stripe Billing", "`{{API_ORIGIN}}/v1/ingest/stripe/:token`", "`Stripe-Signature` (`t=...,v1=...` raw-byte HMAC-SHA256)"],
            ["Shopify", "`{{API_ORIGIN}}/v1/ingest/shopify/:token`", "`X-Shopify-Hmac-Sha256` (base64 HMAC-SHA256; excludes `gift_card: true` items)"],
            ["Paddle Billing v2", "`{{API_ORIGIN}}/v1/ingest/paddle/:token`", "`Paddle-Signature` (`ts=...;h1=...` HMAC-SHA256)"],
            ["Polar.sh / Lemon Squeezy", "`{{API_ORIGIN}}/v1/ingest/polar/:token` / `.../lemonsqueezy/:token`", "Standard Webhooks / `X-Signature` HMAC-SHA256"],
            ["Chargebee", "`{{API_ORIGIN}}/v1/ingest/chargebee/:token`", "Username and password (basic authentication)"],
            ["Apple App Store V2", "`{{API_ORIGIN}}/v1/ingest/apple_app_store/:token`", "Apple Root G3 X.509 `x5c` chain + ES256 JWS (`signedPayload`)"],
            ["Google Play RTDN", "`{{API_ORIGIN}}/v1/ingest/google_play/:token`", "Google Cloud Pub/Sub RS256 OIDC JWT (`oidc:<service-account>`)"],
            ["RevenueCat / Adapty", "`{{API_ORIGIN}}/v1/ingest/revenuecat/:token` / `.../adapty/:token`", "Constant-time `Authorization: Bearer <secret>` + `SANDBOX` isolation"],
          ],
        },
      },
      {
        id: "outbound-webhooks-self-host",
        heading: "Receiving OpenFiliate webhooks from your instance",
        paragraphs: [
          "Your instance signs outbound webhooks exactly like OpenFiliate Cloud: `OpenFiliate-Signature: t=<unix seconds>,v1=<hex>` is the HMAC-SHA256 of `<t>.<raw body>` with the endpoint's signing secret, and endpoints set to the Standard Webhooks format also get `webhook-id`, `webhook-timestamp` and `webhook-signature`. Verify the raw body before parsing it, reject timestamps older than 300 seconds, and ignore repeated event `id`s.",
          "Register an endpoint with `npx @openfiliate/cli@latest webhooks create --url <your endpoint>` (or `POST {{API_ORIGIN}}/v1/webhooks`), keep the signing secret in your server's environment, then send a signed test event with `npx @openfiliate/cli@latest webhooks trigger` (or `POST {{API_ORIGIN}}/v1/webhooks/:id/test`). The delivery log is at `GET {{API_ORIGIN}}/v1/webhooks/deliveries`.",
        ],
      },
    ],
  },

  // =========================================================================
  // 7. LEDGER OPS, BYOK PAYOUTS & TAX COMPLIANCE
  // =========================================================================
  {
    id: "oss-ledger-byok-payouts",
    slug: "ledger-byok-payouts",
    aliases: ["payouts", "ledger", "byok", "csv-export", "tax", "1099"],
    category: "oss-operations",
    categoryLabel: "Day-2 Ops, Payouts & AI",
    title: "Ledger, Payouts and Tax Forms",
    shortTitle: "Ledger, BYOK & Tax Ops",
    summary:
      "Manage hold-window maturation crons, execute direct BYOK payouts via Stripe Connect, Wise, PayPal, or USDC, export Mass-Pay CSVs, and verify W-9/W-8BEN/DAC7 forms.",
    readingMinutes: 6,
    sections: [
      {
        id: "maturation-and-workflows",
        heading: "Hourly Maturation Cron & Durable Workflows",
        paragraphs: [
          "Your self-hosted Worker's hourly cron trigger (`0 * * * *`) scans pending commissions whose refund hold window (`holdWindowDays`, default 30 days) has elapsed, re-checks fraud status, transitions funds from `pending -> payable` inside `ProgramLedgerDO`, and evaluates automatic VIP tier upgrades.",
          "You can also trigger any workflow on demand via authenticated REST calls:",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Trigger Maturation & Payout Workflows",
            filename: "ops.sh",
            code: `# Trigger CommissionMaturationWorkflow on demand
curl -X POST "{{API_ORIGIN}}/v1/workflows/mature" \\
  -H "Authorization: Bearer {{SECRET_KEY}}" \\
  -H "Content-Type: application/json" \\
  -d '{"programId":"{{PROGRAM_ID}}"}'

# Save a report of payable balances to R2 (pays nobody)
curl -X POST "{{API_ORIGIN}}/v1/workflows/payout-export" \\
  -H "Authorization: Bearer {{SECRET_KEY}}" \\
  -H "Content-Type: application/json" \\
  -d '{"programId":"{{PROGRAM_ID}}"}'

# Download one payout batch as CSV
curl "{{API_ORIGIN}}/v1/payout-batches/pbt_01/export.csv" \\
  -H "Authorization: Bearer {{SECRET_KEY}}" -o payout-batch.csv`,
          },
        ],
      },
      {
        id: "byok-and-csv-settlement",
        heading: "BYOK Direct Rails vs. Mass-Pay CSV Settlement",
        paragraphs: [
          "Self-hosted deployments support two 0%-platform-fee disbursement workflows:",
        ],
        bullets: [
          "**Automated BYOK Direct APIs (`executeMerchantByokBatch`)**: Store your own Stripe restricted key (`rk_live_...`; Connect Accounts, Account Links and Transfers write, Balance read), Wise API token + RSA webhook key, PayPal Payouts OAuth client/secret, Circle USDC key, or custom signed treasury webhook inside the AES-256-GCM encrypted provider vault. Every transfer sends a deterministic `Idempotency-Key` so network retries never double-pay.",
          "**Mass-Pay CSV Export & Manual Reconciliation**: Generate Wise Batch CSV, PayPal MassPay CSV, or Generic Accounting CSV files from Console -> Payouts, upload to your bank/payment portal, and mark the batch settled to transition `locked -> paid` in `ProgramLedgerDO`.",
          "**Tax Gate & 24% Backup Withholding**: Require verified W-9 / W-8BEN / EU DAC7 profiles before payout release, withhold tax at the rate you set on a partner's tax profile (for example 24%) into a dedicated ledger account, and export year-end 1099-NEC ($2,000 OBBBA 2026+ threshold) and DAC7 schedules.",
        ],
      },
    ],
  },

  // =========================================================================
  // 8. SELF-HOSTED REMOTE MCP, OPENAPI & AIR-GAPPED AI DOCS
  // =========================================================================
  {
    id: "oss-mcp-ai",
    slug: "mcp-ai",
    aliases: ["mcp", "ai", "openapi", "llms-txt", "agent-skills"],
    category: "oss-operations",
    categoryLabel: "Day-2 Ops, Payouts & AI",
    title: "AI Assistants and MCP on Your Instance",
    shortTitle: "Self-Hosted MCP & AI",
    summary:
      "Every self-hosted OpenFiliate Worker ships with the full MCP server (`2026-07-28` and earlier versions), OpenAPI 3.1 spec, and localized `llms.txt` / `.md` endpoints on your own origin.",
    readingMinutes: 5,
    sections: [
      {
        id: "connect-mcp-to-self-host",
        heading: "Connecting Claude Code, Cursor & Antigravity to Your Self-Hosted Worker",
        paragraphs: [
          "Unlike SaaS tools that lock AI/MCP gateways behind enterprise cloud plans, `@openfiliate/api-engine` embeds the complete 28-tool Streamable HTTP MCP server (`POST /v1/mcp` & `/mcp`), `skill://` Skills-over-MCP resources, and SEP-1865 Program Pulse UI directly inside your self-hosted Worker.",
          "Self-hosted instances have no OAuth sign-in, so the assistant sends a secret key in the `Authorization` header. Create a dedicated key under **Settings** → **Developers** with only the scopes it needs (for example `programs:read`, `affiliates:read`, `conversions:read`, `ledger:read`), start with a test key, and keep it out of shared config files:",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Claude Code (key from the environment)",
            filename: "terminal",
            code: `# A scoped key (start with a test key), kept in your shell or secret manager, not in a config file
export OPENFILIATE_MCP_KEY="{{TEST_SECRET_KEY}}"
claude mcp add --transport http openfiliate-selfhost {{API_ORIGIN}}/v1/mcp \\
  --header "Authorization: Bearer $OPENFILIATE_MCP_KEY"`,
          },
          {
            lang: "bash",
            label: "Machine Specs on Your Own Origin",
            filename: "inspect-specs.sh",
            code: `# OpenAPI 3.1 JSON tailored to your self-hosted origin
curl -s {{API_ORIGIN}}/openapi.json | jq .info

# LLM documentation index & raw Markdown guides served directly from your Worker
curl -s {{API_ORIGIN}}/docs/llms.txt
curl -s {{API_ORIGIN}}/docs/llms-full.txt`,
          },
        ],
      },
      {
        id: "developer-quickstart-self-host",
        heading: "Developer quickstart on your instance: CLI, agent skills and AGENTS.md",
        paragraphs: [
          "The `openfiliate` CLI works with your instance as well as with OpenFiliate Cloud: add `--url` with your instance's address when you sign in, and every later command uses it. Your instance has no OAuth sign-in, so sign in with a secret key (`--api-key -`); create a **test** key with only the scopes you need. The CLI stores it on your computer, outside the project.",
          "Your instance also serves the agent skills at `{{API_ORIGIN}}/.well-known/agent-skills/index.json`, so coding agents can install them straight from it. In CI, set `OPENFILIATE_API_URL` and `OPENFILIATE_API_KEY` from your secret store instead of signing in.",
        ],
        steps: [
          "Sign in: `npx @openfiliate/cli@latest login --url {{API_ORIGIN}} --api-key -` and paste the test key when asked (it is read from standard input, not typed into your shell history).",
          "Set up the project: `npx @openfiliate/cli@latest init` writes test keys to your env file and an OpenFiliate block to `AGENTS.md`.",
          "Check it: `npx @openfiliate/cli@latest doctor`, then record a test sale and send a signed test event with `npx @openfiliate/cli@latest webhooks trigger`.",
          "Connect assistants and agents: `npx @openfiliate/cli@latest mcp install` adds `{{API_ORIGIN}}/v1/mcp` through a local bridge (`openfiliate mcp stdio`) that uses your stored sign-in, so no key is written into a config file; `npx @openfiliate/cli@latest skills install` adds the agent skills.",
          "Go live only when the test sale works: move live keys into your production secret store, never into the repository.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "CLI against your instance",
            filename: "terminal",
            code: `npx @openfiliate/cli@latest login --url {{API_ORIGIN}} --api-key -   # reads the test key from stdin
npx @openfiliate/cli@latest init
npx @openfiliate/cli@latest doctor
npx @openfiliate/cli@latest webhooks trigger
npx @openfiliate/cli@latest mcp install
npx @openfiliate/cli@latest skills install   # or: npx skills add {{API_ORIGIN}}`,
          },
        ],
      },
    ],
  },

  // =========================================================================
  // 9. BACKUPS, D1 TIME-TRAVEL, MONITORING & UPGRADES
  // =========================================================================
  {
    id: "oss-backups-upgrades",
    slug: "backups-upgrades",
    aliases: ["backups", "upgrades", "migrations", "d1-time-travel", "monitoring", "day-2"],
    category: "oss-operations",
    categoryLabel: "Day-2 Ops, Payouts & AI",
    title: "Backups and Upgrades",
    shortTitle: "Backups & Upgrades",
    summary:
      "Back up the D1 database and the ledger (D1 backups don't include it), restore with D1 Time Travel, and upgrade a repository or package install.",
    readingMinutes: 6,
    sections: [
      {
        id: "backups-db-and-ledger",
        heading: "Back up the database and the ledger",
        paragraphs: [
          "Your data lives in two places: the D1 database (programs, partners, clicks, sales, settings) and one Durable Object per program and mode that holds the ledger (balances and journal entries). D1 Time Travel and `wrangler d1 export` cover only the D1 database, **not** the ledger Durable Objects. Back up both.",
          "The export bundle (`GET /v1/export-bundle`) contains the D1 data plus every program's full ledger state, live and test. It needs a workspace-wide secret key with `developers:write`, `ledger:read`, `payouts:execute`; keep the file somewhere private, as it holds personal data. Run both exports on a schedule (for example a daily CI job) and before every upgrade. D1 Time Travel can restore the database to any minute in the last 30 days. The export bundle can be imported into OpenFiliate Cloud. A self-hosted instance has no import, so it can't restore a ledger from this file. The bundle leaves out passwords, tax IDs, payout details, provider keys and webhook secrets.",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Ledger and data (export bundle)",
            filename: "backup-bundle.sh",
            code: `# Includes every program's ledger (Durable Object) state, which D1 backups don't
curl -fsS "{{API_ORIGIN}}/v1/export-bundle" \\
  -H "Authorization: Bearer $OPENFILIATE_BACKUP_KEY" \\
  -o "./backups/openfiliate-bundle-$(date +%F).json"`,
          },
          {
            lang: "bash",
            label: "D1 database",
            filename: "backup-d1.sh",
            code: `# SQL dump of the D1 database (does not include the ledger Durable Objects)
npx wrangler d1 export openfiliate-db --remote --output="./backups/openfiliate-d1-$(date +%F).sql"

# Point-in-time restore of the D1 database (last 30 days)
npx wrangler d1 time-travel info openfiliate-db --timestamp="2026-12-01T00:00:00Z"
npx wrangler d1 time-travel restore openfiliate-db --timestamp="2026-12-01T00:00:00Z"`,
          },
        ],
      },
      {
        id: "upgrade-steps",
        heading: "Upgrade to a new version",
        paragraphs: [
          "Database changes are additive and applied automatically on start, and Durable Objects keep their data across deployments. Read the release notes first, then follow the steps for how you installed.",
        ],
        steps: [
          "Back up first: the export bundle and a D1 export (see above).",
          "Repository install: update your clone with `git pull` (or `git fetch --tags && git checkout vX.Y.Z` for a release), keeping your `wrangler.jsonc` IDs and `vars`, then `pnpm install` and `pnpm run deploy:button` (or `pnpm run deploy` with `cf`).",
          "Scaffolded project (once the packages are published): `pnpm up @openfiliate/self-host`, then `pnpm run deploy`.",
          "Never delete or rename the existing `migrations` entries for the Durable Object classes in `wrangler.jsonc`; add a new migration tag only when a release note tells you to.",
          "After deploying, check the ledger: `GET /v1/programs/{id}/ledger/audit` (or the MCP tool `audit_program_ledger`) should report `balanced: true` for each program.",
        ],
      },
    ],
  },

  // =========================================================================
  // 10. LOCAL DEVELOPMENT, FUZZING SUITE & CUSTOMIZATION
  // =========================================================================
  {
    id: "oss-local-dev-testing",
    slug: "local-dev-testing",
    aliases: ["local-dev", "testing", "fuzzing", "customization", "custom-connectors"],
    category: "oss-community",
    categoryLabel: "Development, Security & Migration",
    title: "Local Development and Testing",
    shortTitle: "Local Dev & Extending",
    summary:
      "Run the full OpenFiliate monorepo offline with Node.js SQLite & Vitest, write custom billing webhook parsers, and customize OKLCH themes and 10-language dictionaries.",
    readingMinutes: 6,
    sections: [
      {
        id: "running-tests-and-dev",
        heading: "Running the Monorepo & Property-Based Ledger Fuzz Tests",
        paragraphs: [
          "OpenFiliate's test suite takes about a minute and has zero external network dependencies using Node's native `node:sqlite` (`DatabaseSync(\":memory:\")`) to emulate D1 alongside real `ProgramLedgerDO` and `CouponCoordinatorDO` execution:",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Workspace Commands",
            filename: "dev.sh",
            code: `# Typecheck every workspace package (core, db, DOs, auth, integrations, api-engine, ui, web-app, SDKs)
pnpm typecheck

# Run full E2E + 500-lifecycle double-entry ledger fuzzing suite
pnpm test

# Start local Vite + Cloudflare Workers self-host runtime
pnpm dev:self-host`,
          },
        ],
      },
      {
        id: "extending-openfiliate",
        heading: "Adding Custom Billing Parsers & Localization Overrides",
        paragraphs: [
          "Because `@openfiliate/integrations` normalizes every payment processor into a single discriminated union (`NormalizedBillingEvent`, for example `payment_succeeded`, `refund_or_dispute` or `noop`), adding an internal billing system takes ~30 lines of pure TypeScript without touching ledger or commission math. For UI localization, upload custom per-locale JSON overrides in Console -> Program Settings -> Localization (`i18n_overrides_json`) without rebuilding the frontend.",
        ],
      },
    ],
  },

  // =========================================================================
  // 11. CONTRIBUTING & SECURITY DISCLOSURE POLICY
  // =========================================================================
  {
    id: "oss-contributing-security",
    slug: "contributing-security",
    aliases: ["contributing", "security-policy", "vulnerability", "governance", "pr-guide"],
    category: "oss-community",
    categoryLabel: "Development, Security & Migration",
    title: "Contributing and Reporting Security Issues",
    shortTitle: "Contributing & Security",
    summary:
      "Engineering standards for pull requests, non-negotiable financial and cryptographic invariants, and responsible vulnerability disclosure.",
    readingMinutes: 5,
    callouts: [
      {
        kind: "warning",
        title: "Responsible Security Disclosure",
        body: "Never open public GitHub Issues for authentication, SSRF, webhook-forgery, or ledger-accounting vulnerabilities. Report security findings privately to security@openfiliate.com (acknowledged within 24 hours).",
      },
    ],
    sections: [
      {
        id: "pr-and-financial-invariants",
        heading: "Non-Negotiable Financial & Security Invariants for Contributors",
        paragraphs: [
          "Every pull request touching `@openfiliate/core`, `@openfiliate/durable-objects`, `@openfiliate/integrations`, or `@openfiliate/api-engine` must preserve five invariants verified in CI:",
        ],
        bullets: [
          "**Integer Minor Units Only**: Never use IEEE-754 floating-point math for currency; use `divRoundHalfEven` Banker's rounding and `fxRateMicros` integer scaling.",
          "**Balanced Double-Entry Postings**: Every `ProgramLedgerDO` transaction must satisfy `SUM(debits) === SUM(credits)`. A payout can never take more than the available balance. A refund after the hold can make a partner's `payable` balance negative; later earnings pay it back.",
          "**Raw-Byte Constant-Time Webhook Verification**: Always verify HMAC/RSA/ECDSA signatures over exact `request.arrayBuffer()` bytes using constant-time digest comparison before parsing JSON.",
          "**RFC 6890 SSRF Protection**: Outbound webhook deliveries must validate URLs through `isSafePublicHttpUrl` (blocking loopback, RFC 1918, link-local `169.254.169.254`, IPv4-mapped IPv6, NAT64 `64:ff9b::/96`, and Teredo).",
          "**10-Locale Key Parity**: Any UI string added to `en.json` must be added across all 10 locale catalogs (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`, `pt-BR`, `ar`).",
        ],
      },
    ],
  },

  // =========================================================================
  // 12. LOSSLESS OSS <-> CLOUD MIGRATION
  // =========================================================================
  {
    id: "oss-cloud-migration",
    slug: "cloud-migration",
    aliases: ["migrate-cloud", "export-import", "portability"],
    category: "oss-community",
    categoryLabel: "Development, Security & Migration",
    title: "Moving Between Self-Hosted and OpenFiliate Cloud",
    shortTitle: "OSS ↔ Cloud Portability",
    summary:
      "Export a self-hosted workspace with its ledger balances and import it into OpenFiliate Cloud, keeping every partner link and promo code.",
    readingMinutes: 4,
    sections: [
      {
        id: "export-and-import",
        heading: "Move a self-hosted workspace to OpenFiliate Cloud",
        paragraphs: [
          "Partner handles and promo codes stay the same, so links and codes already shared keep working. Imported partner records never carry passwords: partners sign in again with an emailed link.",
        ],
        steps: [
          "On your instance, create a live, workspace-wide secret key with `developers:write`, `ledger:read` and `payouts:execute` under **Settings** → **Developers**.",
          "Export: `GET /v1/export-bundle` returns programs, partners, links, promo codes, sales and every program's ledger balances, with a checksum.",
          "Create your OpenFiliate Cloud workspace and an owner key there, then import the file with `POST /control/orgs/{orgId}/import-oss`. The import checks the checksum. The file can be up to 2 MB, and your Cloud plan must allow the number of programs and automations in it. Repeating it does not create duplicates. It is refused if Cloud already has newer sales or payouts.",
          "Check the imported workspace (partners, balances, a test sale in test mode), then point your tracking or short-link domain at OpenFiliate Cloud (see [Custom domains]({{DOCS_ORIGIN}}/domains)).",
        ],
        codeTabs: [
          {
            lang: "bash",
            label: "Export and import (REST)",
            filename: "migrate-to-cloud.sh",
            code: `# 1. Export from your self-hosted instance
curl -fsS "https://affiliates.yourdomain.com/v1/export-bundle" \\
  -H "Authorization: Bearer $SELF_HOSTED_SECRET_KEY" \\
  -o openfiliate-snapshot.json

# 2. Import into OpenFiliate Cloud
curl -fsS -X POST "https://app.openfiliate.com/control/orgs/$ORG_ID/import-oss" \\
  -H "Authorization: Bearer $CLOUD_OWNER_KEY" \\
  -H "Content-Type: application/json" \\
  --data-binary @openfiliate-snapshot.json`,
          },
          {
            lang: "bash",
            label: "Bootstrap CLI (from a repository clone)",
            filename: "migrate-cli.sh",
            code: `# Run from a clone of the repository; keys are read from the environment
OPENFILIATE_TOKEN="$SELF_HOSTED_SECRET_KEY" node cli/create-openfiliate/src/cli.mjs export \\
  --url https://affiliates.yourdomain.com --out ./openfiliate-snapshot.json
OPENFILIATE_CLOUD_TOKEN="$CLOUD_OWNER_KEY" node cli/create-openfiliate/src/cli.mjs import-cloud \\
  --url https://app.openfiliate.com --org "$ORG_ID" --in ./openfiliate-snapshot.json`,
          },
        ],
      },
    ],
  },
];

const OSS_SLUG_TO_ID: Record<string, OssDocGuideId> = (() => {
  const map: Record<string, OssDocGuideId> = {};
  for (const g of OSS_DOC_GUIDES_CATALOG) {
    map[g.id.toLowerCase()] = g.id;
    map[g.slug.toLowerCase()] = g.id;
    for (const alias of g.aliases) {
      map[alias.toLowerCase()] = g.id;
    }
  }
  return map;
})();

export function resolveOssDocGuideSlug(raw?: string | null): OssDocGuideId | null {
  if (!raw) return null;
  const clean = raw.trim().replace(/^\/+|\/+$/g, "").replace(/^oss\/+/i, "").toLowerCase();
  if (!clean) return "oss-quickstart";
  return OSS_SLUG_TO_ID[clean] ?? null;
}

export interface OssLocalizedSectionOverlay {
  heading: string;
  paragraphs: string[];
  steps?: string[];
  bullets?: string[];
  table?: DocTable;
}

export interface OssLocalizedGuideOverlay {
  title: string;
  shortTitle: string;
  summary: string;
  callouts?: Array<Pick<DocCallout, "title" | "body">>;
  sections: Record<string, OssLocalizedSectionOverlay>;
}

export interface OssEditionUiLabels {
  editionCloudLabel: string;
  editionOssLabel: string;
  ossHeroBadge: string;
  ossHeroHeading: string;
  ossHeroBody: string;
  ossAiPromptTitle: string;
  ossAiPromptSubtitle: string;
  ossDeployTargetLabel: string;
  ossRepoLinkLabel: string;
}

export interface LocalizedOssDocsPack {
  editionUi: OssEditionUiLabels;
  categories: Record<OssDocCategoryId, string>;
  guides: Record<OssDocGuideId, OssLocalizedGuideOverlay>;
}

export const EN_OSS_EDITION_UI_LABELS: OssEditionUiLabels = {
  editionCloudLabel: "Cloud Platform",
  editionOssLabel: "Self-hosted (source-available)",
  ossHeroBadge: "Source-available · ELv2 + MIT SDKs",
  ossHeroHeading: "Self-host OpenFiliate on your own Cloudflare edge.",
  ossHeroBody:
    "Architecture, Wrangler / cf deployment, Day-1 security hardening, BYOK payouts, D1 Time-Travel backups, and AI assistant setup for single-brand self-hosting.",
  ossAiPromptTitle: "Prompt for Your AI Coding Assistant",
  ossAiPromptSubtitle:
    "Generate a complete infrastructure & security-hardening prompt so Claude Code, Cursor, or Antigravity provisions and deploys your self-hosted OpenFiliate Worker end-to-end.",
  ossDeployTargetLabel: "Self-Host Deployment Workflow",
  ossRepoLinkLabel: "GitHub Repository & MIT SDKs",
};

// Imported directly (not registered as an import side effect), so bundlers can leave all of the
// self-hosting docs out of pages that never use them.
const REGISTERED_OSS_PACKS: Partial<Record<SupportedLocaleCode, LocalizedOssDocsPack>> = {
  "zh-CN": ZH_CN_OSS_DOCS_PACK,
  "zh-TW": ZH_TW_OSS_DOCS_PACK,
  ja: JA_OSS_DOCS_PACK,
  ko: KO_OSS_DOCS_PACK,
  es: ES_OSS_DOCS_PACK,
  fr: FR_OSS_DOCS_PACK,
  de: DE_OSS_DOCS_PACK,
  "pt-BR": PT_BR_OSS_DOCS_PACK,
  ar: AR_OSS_DOCS_PACK,
};

export function registerLocalizedOssDocsPacks(
  packs: Partial<Record<SupportedLocaleCode, LocalizedOssDocsPack>>,
): void {
  Object.assign(REGISTERED_OSS_PACKS, packs);
}

export function getOssEditionUiLabels(locale?: string | null): OssEditionUiLabels {
  const loc = normalizeLocale(locale);
  return REGISTERED_OSS_PACKS[loc]?.editionUi ?? EN_OSS_EDITION_UI_LABELS;
}

export function getOssDocCategories(
  locale?: string | null,
): ReadonlyArray<{ id: OssDocCategoryId; label: string }> {
  const loc = normalizeLocale(locale);
  const pack = REGISTERED_OSS_PACKS[loc];
  if (!pack) return OSS_DOC_CATEGORIES;
  return OSS_DOC_CATEGORIES.map((c) => ({
    id: c.id,
    label: pack.categories[c.id] ?? c.label,
  }));
}

export function localizeOssDocGuideEntry(
  base: OssDocGuideEntry,
  locale?: string | null,
): OssDocGuideEntry {
  const loc = normalizeLocale(locale);
  const pack = REGISTERED_OSS_PACKS[loc];
  const packOverlay = pack?.guides[base.id];
  // Newer translations (rewritten guides) layer over the pack: same shape, sections merged by id.
  const supplement = OSS_DOCS_SUPPLEMENTS[loc]?.[base.id];
  const overlay = packOverlay
    ? supplement
      ? { ...packOverlay, ...supplement, sections: { ...packOverlay.sections, ...(supplement.sections ?? {}) } }
      : packOverlay
    : undefined;
  if (!pack || !overlay) return base;
  return {
    ...base,
    categoryLabel: pack.categories[base.category] ?? base.categoryLabel,
    title: overlay.title,
    shortTitle: overlay.shortTitle,
    summary: overlay.summary,
    callouts: base.callouts?.map((c, idx) => ({
      kind: c.kind,
      title: overlay.callouts?.[idx]?.title ?? c.title,
      body: overlay.callouts?.[idx]?.body ?? c.body,
    })),
    sections: base.sections.map((sec) => {
      const sOv = overlay.sections[sec.id];
      if (!sOv) return sec;
      return {
        ...sec,
        heading: sOv.heading,
        paragraphs: sOv.paragraphs,
        steps: sOv.steps ?? sec.steps,
        bullets: sOv.bullets ?? sec.bullets,
        table: sOv.table ?? sec.table,
      };
    }),
  };
}

export function getLocalizedOssDocsCatalog(
  locale?: string | null,
): ReadonlyArray<OssDocGuideEntry> {
  const loc = normalizeLocale(locale);
  if (loc === "en") return OSS_DOC_GUIDES_CATALOG;
  return OSS_DOC_GUIDES_CATALOG.map((g) => localizeOssDocGuideEntry(g, loc));
}

export function getOssDocGuideById(
  id?: string | null,
  locale?: string | null,
): OssDocGuideEntry {
  const resolved = resolveOssDocGuideSlug(id) ?? "oss-quickstart";
  const base = OSS_DOC_GUIDES_CATALOG.find((g) => g.id === resolved) ?? OSS_DOC_GUIDES_CATALOG[0]!;
  return localizeOssDocGuideEntry(base, locale);
}

export function searchOssDocCatalog(
  query: string,
  limit = 12,
  locale?: string | null,
): DocSearchHit[] {
  const parsed = parseDocsQuery(query);
  if (!parsed) return [];
  const { phrase, terms, matchers } = parsed;
  const catalog = getLocalizedOssDocsCatalog(locale);
  const hits: DocSearchHit[] = [];
  const weights = docsTermWeights(
    parsed,
    catalog.map((g, i) => {
      const b = OSS_DOC_GUIDES_CATALOG[i] ?? g;
      return [g.title, b.title, g.summary, b.summary, ...g.sections.flatMap((x) => [x.heading, ...x.paragraphs, ...(x.steps ?? []), ...(x.bullets ?? [])]), ...b.sections.flatMap((x) => [x.heading, ...x.paragraphs])]
        .join(" ")
        .toLowerCase();
    }),
  );

  for (let i = 0; i < catalog.length; i++) {
    const guide = catalog[i]!;
    const enBase = OSS_DOC_GUIDES_CATALOG[i]!;
    for (let sIdx = 0; sIdx < guide.sections.length; sIdx++) {
      const sec = guide.sections[sIdx]!;
      const enSec = enBase.sections[sIdx]!;
      const haystack = [
        guide.title,
        enBase.title,
        guide.shortTitle,
        guide.categoryLabel,
        guide.summary,
        enBase.summary,
        sec.heading,
        enSec?.heading ?? "",
        ...sec.paragraphs,
        ...(enSec?.paragraphs ?? []),
        ...(sec.steps ?? []),
        ...(sec.bullets ?? []),
        ...(sec.codeTabs?.map((t) => `${t.label} ${t.code}`) ?? []),
      ]
        .join(" ")
        .toLowerCase();

      let raw = 0;
      let matched = 0;
      const headingLower = `${guide.title} ${enBase.title} ${sec.heading} ${enSec?.heading ?? ""}`.toLowerCase();
      terms.forEach((_t, ti) => {
        const m = matchers[ti]!;
        const inHeading = m(headingLower);
        const inBody = inHeading > 0 ? 0 : m(haystack);
        raw += 6 * weights[ti]! * inHeading + 2 * weights[ti]! * inBody;
        matched += Math.max(inHeading, inBody);
      });
      if (terms.length > 1 && haystack.includes(phrase)) raw += 8;
      const score = withCoverage(raw, matched, terms.length);
      if (score > 0) {
        const rawSnippet = sec.paragraphs[0] ?? guide.summary;
        hits.push({
          guideId: guide.id as never,
          guideTitle: guide.shortTitle,
          categoryLabel: guide.categoryLabel,
          sectionId: sec.id,
          sectionHeading: sec.heading,
          snippet: rawSnippet.length > 150 ? `${rawSnippet.slice(0, 147)}…` : rawSnippet,
          score,
        });
      }
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit);
}

export function renderOssDocGuideMarkdown(
  guideId: OssDocGuideId | string,
  baseCtx?: DocInterpolationContext,
  locale?: string | null,
  /** `indexPointer: false` leaves out the line pointing at llms.txt (llms-full.txt joins every page). */
  opts?: { indexPointer?: boolean },
): string {
  const loc = normalizeLocale(locale);
  const ctx: DocInterpolationContext = { ...baseCtx, locale: loc };
  const locPrefix = loc === "en" ? "" : `/${loc}`;
  const guide = getOssDocGuideById(guideId, loc);
  const docsOrigin = (ctx?.docsOrigin ?? "https://docs.openfiliate.com").replace(/\/$/, "");
  const ossPrefix = docsOrigin.endsWith("/docs") ? "" : "/oss";
  const lines: string[] = [
    "---",
    `title: "${guide.title.replace(/"/g, '\\"')}"`,
    `edition: "open-source-self-hosted"`,
    `category: "${guide.categoryLabel}"`,
    `lang: "${loc}"`,
    `canonical_url: "${docsOrigin}${locPrefix}${ossPrefix}/${guide.slug}"`,
    `markdown_url: "${docsOrigin}${locPrefix}${ossPrefix}/${guide.slug}.md"`,
    `license: "ELv2 (Server) / MIT (SDKs)"`,
    "---",
    "",
    ...(opts?.indexPointer === false ? [] : [`> Documentation index: ${docsOrigin}${locPrefix}${ossPrefix}/llms.txt (every self-hosting page, with a one-line summary each)`, ""]),
    `# ${guide.title}`,
    "",
    `> ${interpolateDocTokens(guide.summary, ctx)}`,
    "",
  ];

  if (guide.callouts?.length) {
    for (const c of guide.callouts) {
      lines.push(`> **${c.kind.toUpperCase()} — ${c.title}:** ${interpolateDocTokens(c.body, ctx)}`, "");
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
      lines.push(`| ${sec.table.headers.map((h) => String(h).replace(/\|/g, "\\|")).join(" | ")} |`);
      lines.push(`| ${sec.table.headers.map(() => "---").join(" | ")} |`);
      for (const row of sec.table.rows) {
        lines.push(`| ${row.map((cell) => String(interpolateDocTokens(cell, ctx)).replace(/\|/g, "\\|")).join(" | ")} |`);
      }
      lines.push("");
    }
    if (sec.codeTabs?.length) {
      for (const tab of sec.codeTabs) {
        lines.push(`### ${tab.label}${tab.filename ? ` (\`${tab.filename}\`)` : ""}`, "");
        lines.push(`\`\`\`${tab.lang}`, interpolateDocTokens(tab.code, ctx), "```", "");
      }
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderOssLlmsTxt(ctx?: DocInterpolationContext, locale?: string | null): string {
  const loc = normalizeLocale(locale);
  const locPrefix = loc === "en" ? "" : `/${loc}`;
  const docsOrigin = (ctx?.docsOrigin ?? "https://docs.openfiliate.com").replace(/\/$/, "");
  const apiOrigin = (ctx?.apiOrigin ?? "https://affiliates.yourdomain.com").replace(/\/$/, "");
  const ossPrefix = docsOrigin.endsWith("/docs") ? "" : "/oss";
  const categories = getOssDocCategories(loc);
  const catalog = getLocalizedOssDocsCatalog(loc);

  const lines: string[] = [
    "# OpenFiliate Self-Hosted Edition (source-available, ELv2) Documentation",
    "",
    "> Self-hosted single-brand Web Affiliate Link, Mobile Creator Promo Code (iOS StoreKit 2, Android Play Billing, RevenueCat), Double-Entry Ledger (`ProgramLedgerDO`), and BYOK Global Payout engine running natively on Cloudflare Workers, D1, SQLite Durable Objects, and Workflows (`ELv2` server + `MIT` SDKs).",
    "",
    `- Full Self-Host Corpus: ${docsOrigin}${locPrefix}${ossPrefix}/llms-full.txt`,
    `- Cloud Platform Docs: ${docsOrigin}${locPrefix || "/"}`,
    `- Self-Hosted OpenAPI 3.1 Spec: ${apiOrigin}/openapi.json`,
    `- Self-Hosted Remote MCP Endpoint: ${apiOrigin}/v1/mcp`,
    `- Partner MCP server (affiliates and creators, acting as the partner): ${apiOrigin}/portal/mcp. Partners create a 30-day token in the partner portal (**Account** → **Connect your AI assistant**) and send it as \`Authorization: Bearer\`; brand keys are refused there.`,
    `- Agent skills on your instance: ${apiOrigin}/.well-known/agent-skills/index.json (install with \`npx skills add ${apiOrigin}\`; skills: openfiliate-quickstart, openfiliate-cli, openfiliate-integrate, openfiliate-mobile-iap, openfiliate-webhooks-s2s, openfiliate-revops-mcp)`,
    `- CLI: \`npx @openfiliate/cli@latest login --url ${apiOrigin} --api-key -\` (test key from stdin), then \`init\`, \`doctor\`, \`webhooks trigger\`, \`mcp install\`. In CI set \`OPENFILIATE_API_URL\` and \`OPENFILIATE_API_KEY\` (a scoped test key). Self-hosted MCP has no OAuth sign-in: \`mcp install\` writes the local stdio bridge (\`openfiliate mcp stdio\`) so no key lands in a config file; the fallback is \`Authorization: Bearer <scoped test key>\` from an environment variable.`,
    "",
  ];

  for (const cat of categories) {
    lines.push(`## ${cat.label}`, "");
    for (const guide of catalog.filter((g) => g.category === cat.id)) {
      lines.push(
        `- [${guide.title}](${docsOrigin}${locPrefix}${ossPrefix}/${guide.slug}.md): ${interpolateDocTokens(guide.summary, ctx)}`,
      );
    }
    lines.push("");
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderOssLlmsFullTxt(ctx?: DocInterpolationContext, locale?: string | null): string {
  const loc = normalizeLocale(locale);
  const header = renderOssLlmsTxt(ctx, loc);
  const body = OSS_DOC_GUIDES_CATALOG.map((g) => renderOssDocGuideMarkdown(g.id, ctx, loc, { indexPointer: false })).join(
    "\n\n---\n\n",
  );
  return `${header}\n---\n\n${body}`;
}

export type OssDeployWorkflowPresetId =
  | "cli-wrangler"
  | "cf-cli-monorepo"
  | "github-actions-ci"
  | "custom-domain-hardening";

export const OSS_DEPLOY_WORKFLOW_PRESETS: ReadonlyArray<{
  id: OssDeployWorkflowPresetId;
  label: string;
  commandHint: string;
}> = [
  {
    id: "cli-wrangler",
    label: "Repository Clone — Wrangler v4",
    commandHint:
      "git clone https://github.com/openfiliate/openfiliate.git && cd openfiliate && pnpm install && node cli/create-openfiliate/src/cli.mjs doctor",
  },
  {
    id: "cf-cli-monorepo",
    label: "Repository Clone — Cloudflare cf CLI (create .env.production with SIGNING_SECRET first)",
    commandHint: "git clone https://github.com/openfiliate/openfiliate.git && cd openfiliate && pnpm install && pnpm build && cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production",
  },
  {
    id: "github-actions-ci",
    label: "Deploy from GitHub Actions",
    commandHint: "pnpm install && pnpm typecheck && pnpm test && pnpm run deploy:button",
  },
  {
    id: "custom-domain-hardening",
    label: "Day-1 Production Security Hardening + First-Party Custom Domain",
    commandHint: "cd apps/self-host && npx cf deploy --mode production --secrets-file .env.production",
  },
];

export function buildOssSelfHostAgentPrompt(opts?: {
  workflowId?: OssDeployWorkflowPresetId | string | null;
  selfHostOrigin?: string;
  docsOrigin?: string;
}): string {
  const preset =
    OSS_DEPLOY_WORKFLOW_PRESETS.find((p) => p.id === opts?.workflowId) ??
    OSS_DEPLOY_WORKFLOW_PRESETS[0]!;
  const selfHostOrigin = (opts?.selfHostOrigin ?? "https://affiliates.yourdomain.com").replace(/\/$/, "");
  const docsOrigin = (opts?.docsOrigin ?? "https://docs.openfiliate.com").replace(/\/$/, "");

  return [
    `You are deploying and hardening a self-hosted OpenFiliate instance (ELv2 single-brand open-core server + MIT SDKs) on Cloudflare Workers, D1, SQLite Durable Objects, Queues, and Workflows.`,
    ``,
    `## Target Self-Host Workflow`,
    `- Deployment Mode: ${preset.label}`,
    `- Bootstrap Command: \`${preset.commandHint}\``,
    `- Target Self-Hosted Origin: \`${selfHostOrigin}\``,
    `- Self-Host Reference Corpus: ${docsOrigin}/oss/llms.txt (full guides: ${docsOrigin}/oss/llms-full.txt)`,
    ``,
    `## Step-by-Step Implementation & Hardening Tasks`,
    `1. **Verify Runtime & Build**: From a clone of https://github.com/openfiliate/openfiliate (after \`pnpm install\`), run \`node cli/create-openfiliate/src/cli.mjs doctor\` (requires Node.js >= 22.18). Build the self-hosted Worker with \`ProgramLedgerDO\`, \`CouponCoordinatorDO\`, and \`LiveStreamDO\` SQLite Durable Objects plus the \`DB\` D1 database.`,
    `2. **Provision Cloudflare Bindings**: Create the D1 database, R2 creative bucket (\`ASSETS_R2\`), Queue (\`EVENTS_QUEUE\` + DLQ), and the 4 Cloudflare Workflows (\`MATURATION_WF\`, \`PAYOUT_WF\`, \`PARTNER_WF\`, \`WEBHOOK_WF\`).`,
    `3. **Secrets & Day-1 Hardening**: Generate a 32+ byte cryptographic \`SIGNING_SECRET\` (\`openssl rand -hex 32\`) and keep it in a git-ignored \`.env.production\` passed with \`cf deploy --secrets-file .env.production\` (or \`wrangler secret put SIGNING_SECRET\`); never place secrets in plaintext \`cloudflare.config.ts\` or \`wrangler.jsonc\` \`vars\`. Optionally set \`RESEND_API_KEY\` and \`EMAIL_FROM\` for transactional partner emails.`,
    `4. **First-Party Custom Domain & Web/Mobile SDKs**: Bind \`${selfHostOrigin}\` as a Custom Domain on your Cloudflare Zone, embed \`${selfHostOrigin}/of.js\` on your storefront, and pass \`baseUrl: "${selfHostOrigin}"\` to your backend/mobile OpenFiliate SDK.`,
    `5. **Verify Health, Ledger & Remote MCP**: Confirm \`GET ${selfHostOrigin}/openapi.json\` returns OpenAPI 3.1, create the initial \`owner\` account at \`${selfHostOrigin}/auth/signup\`, mint scoped \`of_sk_live_...\` RBAC keys, and run \`audit_program_ledger\` via \`${selfHostOrigin}/v1/mcp\` to verify \`balanced: true\`.`,
  ].join("\n");
}
