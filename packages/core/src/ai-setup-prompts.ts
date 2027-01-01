import { interpolateDocTokens, type DocInterpolationContext } from "./docs-catalog.js";

export type AiSetupStackId =
  | "nextjs-typescript"
  | "python-fastapi"
  | "go-http"
  | "php-laravel"
  | "ruby-rails"
  | "java-spring"
  | "dotnet-aspnet"
  | "rust-axum"
  | "ios-swift"
  | "android-kotlin"
  | "flutter-dart"
  | "shopify-storefront";

export type AiSetupBillingId =
  | "stripe"
  | "revenuecat"
  | "shopify"
  | "paddle"
  | "polar"
  | "custom-s2s";

export interface AiSetupStackPreset {
  id: AiSetupStackId;
  label: string;
  ecosystem: "web-server" | "mobile" | "ecommerce";
  installCommand: string;
  sdkPackage: string;
  defaultBilling: AiSetupBillingId;
  rawBodyHint: string;
  sampleSnippet: string;
}

export const AI_SETUP_BILLING_OPTIONS: ReadonlyArray<{ id: AiSetupBillingId; label: string }> = [
  { id: "stripe", label: "Stripe Checkout & Subscriptions" },
  { id: "revenuecat", label: "RevenueCat / StoreKit 2 / Play Billing" },
  { id: "shopify", label: "Shopify Storefront & POS" },
  { id: "paddle", label: "Paddle Billing v2" },
  { id: "polar", label: "Polar.sh / Lemon Squeezy" },
  { id: "custom-s2s", label: "Custom Server-to-Server Billing" },
];

export const AI_SETUP_STACK_PRESETS: ReadonlyArray<AiSetupStackPreset> = [
  {
    id: "nextjs-typescript",
    label: "Next.js / TypeScript",
    ecosystem: "web-server",
    installCommand: "npm install @openfiliate/sdk-server @openfiliate/sdk-web",
    sdkPackage: "@openfiliate/sdk-server",
    defaultBilling: "stripe",
    rawBodyHint: "const rawBody = await request.text(); // BEFORE JSON.parse",
    sampleSnippet: `import { OpenFiliateServer } from "@openfiliate/sdk-server";
const ofServer = new OpenFiliateServer({ baseUrl: "{{API_ORIGIN}}", secretKey: process.env.OPENFILIATE_SECRET_KEY! });`,
  },
  {
    id: "python-fastapi",
    label: "Python (FastAPI / Django)",
    ecosystem: "web-server",
    installCommand: "pip install openfiliate",
    sdkPackage: "openfiliate (PyPI)",
    defaultBilling: "stripe",
    rawBodyHint: "raw_body = await request.body()  # FastAPI bytes or request.body in Django",
    sampleSnippet: `from openfiliate import OpenFiliateClient, read_attribution_cookies
of_client = OpenFiliateClient(os.environ["OPENFILIATE_SECRET_KEY"], base_url="{{API_ORIGIN}}")`,
  },
  {
    id: "go-http",
    label: "Go (net/http / Gin / Chi)",
    ecosystem: "web-server",
    installCommand: "go get github.com/openfiliate/openfiliate-go",
    sdkPackage: "github.com/openfiliate/openfiliate-go",
    defaultBilling: "stripe",
    rawBodyHint: "rawBody, err := io.ReadAll(r.Body)",
    sampleSnippet: `import openfiliate "github.com/openfiliate/openfiliate-go"
ofClient := openfiliate.NewClient(os.Getenv("OPENFILIATE_SECRET_KEY"), openfiliate.WithBaseURL("{{API_ORIGIN}}"))`,
  },
  {
    id: "php-laravel",
    label: "PHP 8.1+ (Laravel / Symfony)",
    ecosystem: "web-server",
    installCommand: "composer require openfiliate/openfiliate-php",
    sdkPackage: "openfiliate/openfiliate-php",
    defaultBilling: "stripe",
    rawBodyHint: "$rawBody = $request->getContent(); // or file_get_contents('php://input')",
    sampleSnippet: `use OpenFiliate\\OpenFiliateClient;
$ofClient = new OpenFiliateClient(env('OPENFILIATE_SECRET_KEY'), '{{API_ORIGIN}}');`,
  },
  {
    id: "ruby-rails",
    label: "Ruby on Rails",
    ecosystem: "web-server",
    installCommand: "bundle add openfiliate",
    sdkPackage: "openfiliate (RubyGems)",
    defaultBilling: "stripe",
    rawBodyHint: "raw_body = request.raw_post",
    sampleSnippet: `require "openfiliate"
of_client = OpenFiliate::Client.new(secret_key: ENV.fetch("OPENFILIATE_SECRET_KEY"), base_url: "{{API_ORIGIN}}")`,
  },
  {
    id: "java-spring",
    label: "Java 17+ (Spring Boot)",
    ecosystem: "web-server",
    installCommand: "mvn dependency:get -Dartifact=com.openfiliate:openfiliate-java:1.1.1",
    sdkPackage: "com.openfiliate:openfiliate-java",
    defaultBilling: "stripe",
    rawBodyHint: "@RequestBody byte[] rawBody // Read raw byte[] before Jackson deserialization",
    sampleSnippet: `import com.openfiliate.sdk.OpenFiliateClient;
var ofClient = new OpenFiliateClient(System.getenv("OPENFILIATE_SECRET_KEY"), "{{API_ORIGIN}}");`,
  },
  {
    id: "dotnet-aspnet",
    label: ".NET 8+ / C# (ASP.NET Core)",
    ecosystem: "web-server",
    installCommand: "dotnet add package OpenFiliate.Sdk",
    sdkPackage: "OpenFiliate.Sdk (NuGet)",
    defaultBilling: "stripe",
    rawBodyHint: "using var ms = new MemoryStream(); await context.Request.Body.CopyToAsync(ms);",
    sampleSnippet: `using OpenFiliate.Sdk;
var ofClient = new OpenFiliateClient(Environment.GetEnvironmentVariable("OPENFILIATE_SECRET_KEY")!, "{{API_ORIGIN}}");`,
  },
  {
    id: "rust-axum",
    label: "Rust (Axum / Actix)",
    ecosystem: "web-server",
    installCommand: "cargo add openfiliate",
    sdkPackage: "openfiliate (crates.io)",
    defaultBilling: "stripe",
    rawBodyHint: "body: axum::body::Bytes // Extract raw Bytes before Json<T>",
    sampleSnippet: `use openfiliate::OpenFiliateClient;
let of_client = OpenFiliateClient::new(std::env::var("OPENFILIATE_SECRET_KEY")?, Some("{{API_ORIGIN}}"));`,
  },
  {
    id: "ios-swift",
    label: "iOS Swift (StoreKit 2)",
    ecosystem: "mobile",
    installCommand: "swift package add https://github.com/openfiliate/openfiliate-swift.git",
    sdkPackage: "OpenFiliateKit (SwiftPM)",
    defaultBilling: "revenuecat",
    rawBodyHint: "Verify Apple signedPayload JWS server-side via POST {{API_ORIGIN}}/v1/ingest/apple/{connectorToken} (the URL shown when you add the Apple connector)",
    sampleSnippet: `import OpenFiliateKit
let ofMobile = OpenFiliateMobileClient(publishableKey: "{{PUBLISHABLE_KEY}}", endpoint: URL(string: "{{TRACKING_ORIGIN}}")!)`,
  },
  {
    id: "android-kotlin",
    label: "Android Kotlin (Play Billing)",
    ecosystem: "mobile",
    installCommand: "implementation(\"com.openfiliate:sdk-android:1.1.1\")",
    sdkPackage: "com.openfiliate:sdk-android",
    defaultBilling: "revenuecat",
    rawBodyHint: "Pass deriveGoogleObfuscatedAccountId(appUserId) into BillingFlowParams",
    sampleSnippet: `import com.openfiliate.android.OpenFiliateAndroid
val ofAndroid = OpenFiliateAndroid(publishableKey = "{{PUBLISHABLE_KEY}}", endpoint = "{{TRACKING_ORIGIN}}")`,
  },
  {
    id: "flutter-dart",
    label: "Flutter / Dart (iOS & Android)",
    ecosystem: "mobile",
    installCommand: "flutter pub add openfiliate_flutter",
    sdkPackage: "openfiliate_flutter (pub.dev)",
    defaultBilling: "revenuecat",
    rawBodyHint: "Forward redeemed coupon & redemptionId into Purchases.setAttributes",
    sampleSnippet: `import 'package:openfiliate_flutter/openfiliate_flutter.dart';
final ofFlutter = OpenFiliateFlutter(publishableKey: '{{PUBLISHABLE_KEY}}', endpoint: '{{TRACKING_ORIGIN}}');`,
  },
  {
    id: "shopify-storefront",
    label: "Shopify Storefront & POS",
    ecosystem: "ecommerce",
    installCommand: "Install Official OpenFiliate Shopify App (Console -> Integrations -> Shopify OAuth)",
    sdkPackage: "OpenFiliate Shopify App (Web Pixel + Function + POS)",
    defaultBilling: "shopify",
    rawBodyHint: "Shopify X-Shopify-Hmac-Sha256 raw-body verification is handled natively",
    sampleSnippet: `<!-- Optional headless Hydrogen / custom storefront script -->
<script async src="{{TRACKING_ORIGIN}}/of.js" data-key="{{PUBLISHABLE_KEY}}" data-welcome-banner="true"></script>`,
  },
];

export function getAiSetupStackPreset(stackId?: string | null): AiSetupStackPreset {
  return AI_SETUP_STACK_PRESETS.find((s) => s.id === stackId) ?? AI_SETUP_STACK_PRESETS[0]!;
}

export function buildAgentFastSetupPrompt(opts: {
  stackId: AiSetupStackId;
  billingId?: AiSetupBillingId;
  ctx?: DocInterpolationContext;
}): string {
  const stack = getAiSetupStackPreset(opts.stackId);
  const billingId = opts.billingId ?? stack.defaultBilling;
  const billingLabel =
    AI_SETUP_BILLING_OPTIONS.find((b) => b.id === billingId)?.label ?? "Stripe Checkout & Subscriptions";

  const rawPrompt = `You are integrating OpenFiliate (first-party web affiliate links, linkless web & mobile creator promo codes, and double-entry partner payouts) into our codebase.

## Target Tech Stack & Environment
- Stack / SDK: ${stack.label} (\`${stack.sdkPackage}\`)
- Billing / IAP Flow: ${billingLabel}
- Install Command: \`${stack.installCommand}\` (or, without an SDK: the \`of.js\` script tag in the browser and the REST API over HTTPS, e.g. \`POST {{API_ORIGIN}}/v1/conversions\`; see \`{{DOCS_ORIGIN}}/quickstart.md\`)
- Start in test mode with test keys (\`of_pk_test_…\` / \`of_sk_test_…\`); errors and fixes: \`{{DOCS_ORIGIN}}/errors.md\`
- Tracking Edge Origin: \`{{TRACKING_ORIGIN}}\` (Publishable Key: \`{{PUBLISHABLE_KEY}}\`)
- Server API Origin: \`{{API_ORIGIN}}\` (Secret Key env var: \`OPENFILIATE_SECRET_KEY\`)

## Authoritative Context & Agent Skills (Read First if Web/MCP Tools Are Available)
1. Agent Skills Bundle: \`npx skills add {{DOCS_ORIGIN}}\` (or read \`{{DOCS_ORIGIN}}/.well-known/agent-skills/index.json\`)
2. Curated LLM Docs Index: \`{{DOCS_ORIGIN}}/llms.txt\`
3. Markdown Guides: \`{{DOCS_ORIGIN}}/quickstart.md\`, \`{{DOCS_ORIGIN}}/${stack.ecosystem === "mobile" ? "mobile" : billingId === "shopify" ? "shopify" : "billing"}.md\`, and \`{{DOCS_ORIGIN}}/webhooks.md\`
4. Remote MCP Server (optional): \`{{API_ORIGIN}}/v1/mcp\`

## Initialization Reference
\`\`\`
${stack.sampleSnippet}
\`\`\`

## Mandatory Implementation Rules (Do Not Violate)
1. **Strict Key Isolation**: Only expose \`of_pk_*\` publishable keys in browser/mobile client code. Keep \`OPENFILIATE_SECRET_KEY\` (\`of_sk_*\`) and \`OPENFILIATE_WEBHOOK_SECRET\` (\`of_whsec_*\` or \`whsec_*\`) strictly in server environment variables.
2. **Integer Minor Currency Units**: Pass ALL monetary fields (\`amountMinor\`, \`grossAmountMinor\`, \`taxAmountMinor\`, \`storeFeeAmountMinor\`, \`refundAmountMinor\`) as integer minor units (e.g. \`4900\` = $49.00 USD; \`1500\` = ¥1,500 JPY). Never pass floating-point currency amounts.
3. **Deterministic Idempotency**: Always set \`idempotencyKey\` / \`Idempotency-Key\` to the upstream invoice, order, or event ID so retries never double-credit commissions.
4. **Raw-Body Webhook Verification**: Verify \`OpenFiliate-Signature: t=<unix_sec>,v1=<hex_hmac>\` in constant time against raw unparsed request bytes (\`${stack.rawBodyHint}\`) with a <= 300s replay window before parsing JSON.
${
  stack.ecosystem === "mobile"
    ? `5. **Post-ATT Zero-IDFA Mobile Attribution**: Add an in-app "Creator Code" input calling \`POST {{TRACKING_ORIGIN}}/v1/sdk/coupons/redeem\` with \`{ code, appUserId, platform }\`, show the returned offer (\`mobileOfferingKey\`, \`appleOfferIdentifier\` or \`googlePlayOfferId\`; all null = the normal paywall), and pass deterministic \`appAccountToken\` (StoreKit 2) or \`obfuscatedAccountId\` (Google Play) so renewals & 15%/30% store-fee deductions reconcile automatically.`
    : `5. **First-Party Web & Signup Attribution**: Load \`{{TRACKING_ORIGIN}}/of.js\` (with \`data-key="{{PUBLISHABLE_KEY}}"\`), extract \`_of_clk\` and \`_of_cpn\` cookies on signup/checkout, and forward them into ${billingLabel} metadata or \`POST {{API_ORIGIN}}/v1/conversions\`.`
}

## Deliverables & Verification
1. Inspect our existing auth, checkout, and webhook routes before editing files.
2. Implement client attribution capture + server conversion/lead binding + verified webhook handling cleanly using idiomatic ${stack.label} patterns.
3. Add an automated unit/integration test verifying cookie/code attribution, minor-unit payload serialization, \`Idempotency-Key\` forwarding, and valid/invalid \`OpenFiliate-Signature\` HMAC checks, then run our test suite to confirm zero regressions.`;

  return interpolateDocTokens(rawPrompt, opts.ctx);
}
