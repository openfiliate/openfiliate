import { buildOperation, OPENAPI_OPERATIONS, OPERATION_COMPONENT_SCHEMAS } from "./openapi-operations.js";
import { withResourceResponseSchemas } from "./openapi-resources.js";
import { PORTAL_COMPONENT_SCHEMAS, PORTAL_OPERATIONS } from "./openapi-portal-operations.js";

/**
 * Canonical OpenAPI 3.1.0 Specification & Interactive Playground Presets
 * Served at `https://docs.openfiliate.com/openapi.json`, `https://app.openfiliate.com/openapi.json`,
 * and `/openapi.json` on OSS self-hosted instances.
 */

export interface OpenApiSpecOptions {
  /** Leave out the response schemas inferred from recorded responses (used when regenerating them). */
  skipInferredResponses?: boolean;
  apiOrigin?: string;
  trackingOrigin?: string;
  docsOrigin?: string;
  mode?: "cloud_saas" | "oss_self_host";
  /**
   * OAuth 2.1 authorization server endpoints, supplied by a host that runs one. Without it the
   * spec documents API-key auth only and omits OAuth flows and discovery metadata.
   */
  oauth?: { authorizationUrl: string; tokenUrl: string; refreshUrl?: string };
}

export interface PlaygroundEndpointPreset {
  id: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  originKind: "tracking" | "api";
  authKind: "publishable" | "secret" | "oauth_or_none";
  summary: string;
  tag: string;
  requiredScope?: string;
  sampleQuery?: Record<string, string>;
  sampleBody?: Record<string, unknown>;
  simulatedResponse: {
    status: number;
    body: Record<string, unknown>;
  };
}

export const PLAYGROUND_ENDPOINT_PRESETS: ReadonlyArray<PlaygroundEndpointPreset> = [
  {
    id: "sdk-click-ingest",
    method: "POST",
    path: "/v1/sdk/clicks",
    originKind: "tracking",
    authKind: "publishable",
    summary: "Ingest first-party referral click (?via=handle)",
    tag: "Public Attribution SDK",
    sampleBody: {
      handle: "maya",
      landingUrl: "https://yourbrand.com/pricing?via=maya&sub1=youtube_q4",
      referrer: "https://www.youtube.com/",
      sub1: "youtube_q4",
    },
    simulatedResponse: {
      status: 200,
      body: {
        clickId: "clk_01JEY9P8K2W3X4Y5Z6A7B8C9D0",
        cookieWindowDays: 60,
        attributionModel: "last_touch",
        banner: {
          enabled: true,
          affiliateName: "Maya Lin",
          discountLabel: "20% OFF",
          couponCode: "MAYA20",
        },
      },
    },
  },
  {
    id: "sdk-coupon-validate",
    method: "POST",
    path: "/v1/sdk/coupons/validate",
    originKind: "tracking",
    authKind: "publishable",
    summary: "Validate website promo code & prefill checkout",
    tag: "Public Attribution SDK",
    sampleBody: {
      code: "MAYA20",
      landingUrl: "https://yourbrand.com/checkout",
    },
    simulatedResponse: {
      status: 200,
      body: {
        valid: true,
        code: "MAYA20",
        discountLabel: "20% OFF first 3 months",
        cookieWindowDays: 30,
        clickId: "clk_01JEY9Q2M4N5P6R7S8T9V0W1X2",
        affiliate: {
          displayName: "Maya Lin",
          referralHandle: "maya",
        },
        rewardPayload: {
          stripePromotionCodeId: "promo_1PxyzABC123",
          mobileOfferingKey: "pro_annual_creator_20",
        },
      },
    },
  },
  {
    id: "sdk-coupon-redeem-mobile",
    method: "POST",
    path: "/v1/sdk/coupons/redeem",
    originKind: "tracking",
    authKind: "publishable",
    summary: "Redeem iOS / Android in-app creator code (Post-ATT)",
    tag: "Public Attribution SDK",
    sampleBody: {
      code: "MAYA20",
      customerExternalId: "usr_ios_94821",
      platform: "ios",
      appBundleId: "com.yourbrand.ios",
    },
    simulatedResponse: {
      status: 200,
      body: {
        valid: true,
        redemptionId: "rdm_01JEY9R7K9L0M1N2P3Q4R5S6T7",
        code: "MAYA20",
        discountLabel: "20% OFF Annual Plan",
        customer: {
          id: "cus_01JEY9R7H2",
          externalId: "usr_ios_94821",
          appleAppAccountTokenUuid: "7e57d004-2b97-5e7a-b45f-5387367791cd",
          googleObfuscatedAccountId: "9f86d081884c7d659a2feaa0c55ad015",
        },
        rewardPayload: {
          mobileOfferingKey: "pro_annual_creator_20",
          appleOfferIdentifier: "ios_creator_20_intro",
          googlePlayOfferId: "android-creator-20",
          subscriberAttributes: {
            of_coupon_code: "MAYA20",
            of_affiliate_handle: "maya",
          },
        },
      },
    },
  },
  {
    id: "merchant-record-conversion",
    method: "POST",
    path: "/v1/conversions",
    originKind: "api",
    authKind: "secret",
    summary: "Record idempotent conversion & compute net commission",
    tag: "Conversions & Refunds",
    requiredScope: "conversions:write",
    sampleBody: {
      programId: "prg_flagship",
      externalEventId: "evt_stripe_in_1092",
      externalOrderId: "in_1092",
      customerExternalId: "cus_stripe_8841",
      couponCode: "MAYA20",
      grossAmountMinor: 9900,
      taxAmountMinor: 900,
      storeFeeAmountMinor: 1350,
      currency: "USD",
      eventKind: "renewal",
    },
    simulatedResponse: {
      status: 201,
      body: {
        duplicate: false,
        conversion: {
          id: "cnv_01JEY9T1A2B3C4D5E6F7G8H9J0",
          externalOrderId: "in_1092",
          grossAmountMinor: 9900,
          netBasisMinor: 7650,
          attributionMethod: "coupon_wins",
          currency: "USD",
        },
        commissions: [
          {
            id: "com_01JEY9T1K5L6M7N8P9Q0R1S2T3",
            affiliateId: "aff_maya",
            amountMinor: 1530,
            currency: "USD",
            status: "pending",
            holdUntilMs: 1767744000000,
          },
        ],
      },
    },
  },
  {
    id: "merchant-record-refund",
    method: "POST",
    path: "/v1/conversions/cnv_01JEY9T1A2B3C4D5E6F7G8H9J0/refund",
    originKind: "api",
    authKind: "secret",
    summary: "Process partial/full refund with proportional ledger clawback",
    tag: "Conversions & Refunds",
    requiredScope: "conversions:write",
    sampleBody: {
      refundAmountMinor: 4950,
      fullRefund: false,
      reason: "requested_by_customer",
    },
    simulatedResponse: {
      status: 200,
      body: {
        duplicate: false,
        refundRatioBps: 5000,
        clawedBackMinor: 765,
        ledgerBalanced: true,
      },
    },
  },
  {
    id: "merchant-create-affiliate",
    method: "POST",
    path: "/v1/affiliates",
    originKind: "api",
    authKind: "secret",
    summary: "Enroll partner & mint referral link + 2-way promo code",
    tag: "Affiliates & Coupons",
    requiredScope: "affiliates:write",
    sampleBody: {
      programId: "prg_flagship",
      email: "maya@creatorstudio.io",
      displayName: "Maya Lin",
      referralHandle: "maya",
    },
    simulatedResponse: {
      status: 201,
      body: {
        data: {
          id: "aff_maya",
          email: "maya@creatorstudio.io",
          display_name: "Maya Lin",
          referral_handle: "maya",
          status: "active",
        },
        autoCoupon: { id: "cpn_maya20", code: "MAYA20", status: "active" },
        defaultLinkSlug: "maya",
      },
    },
  },
  {
    id: "merchant-rotate-coupon",
    method: "POST",
    path: "/v1/coupons/cpn_maya20/rotate",
    originKind: "api",
    authKind: "secret",
    summary: "1-Click leaked coupon rotation (scraper defense)",
    tag: "Affiliates & Coupons",
    requiredScope: "coupons:write",
    sampleBody: {
      replacementCode: "MAYA20VIP",
      reason: "leaked_on_aggregator",
    },
    simulatedResponse: {
      status: 200,
      body: {
        data: {
          oldCoupon: { id: "cpn_maya20", code: "MAYA20", status: "rotated_leaked" },
          newCoupon: { id: "cpn_maya20vip", code: "MAYA20VIP", status: "active" },
        },
      },
    },
  },
  {
    id: "mcp-tools-list",
    method: "POST",
    path: "/v1/mcp",
    originKind: "api",
    authKind: "secret",
    summary: "List all 26 Remote MCP tools (JSON-RPC 2.0)",
    tag: "OAuth 2.1 & Remote MCP",
    requiredScope: "programs:read",
    sampleBody: {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    },
    simulatedResponse: {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: 1,
        result: {
          toolsCount: 29,
          tools: [
            { name: "list_programs", description: "List partner programs in workspace" },
            { name: "get_program_metrics", description: "Query attributed revenue, CVR, clicks, and Web vs iOS/Android split" },
            { name: "search_partners", description: "Paginated search across partner handles, emails, coupons, and status" },
            { name: "search_conversions", description: "Paginated search across conversions and flagged fraud holds" },
            { name: "audit_program_ledger", description: "Run double-entry trial balance integrity check on ProgramLedgerDO" },
            { name: "mint_creator_coupon", description: "Create & 2-way sync a partner promo code" },
            { name: "rotate_leaked_coupon", description: "Atomically retire leaked code & mint replacement" },
            { name: "draft_payout_batch_preview", description: "Preview eligible payable balances & pending withdrawal requests" },
            { name: "list_unread_partner_messages", description: "Partners with unread messages, and the messages" },
            { name: "send_partner_message", description: "Message a partner (portal thread + email)" },
          ],
        },
      },
    },
  },
];

export function buildOpenFiliateOpenApiSpec(opts?: OpenApiSpecOptions): Record<string, unknown> {
  const mode = opts?.mode ?? "cloud_saas";
  const apiOrigin = (opts?.apiOrigin ?? "https://app.openfiliate.com").replace(/\/$/, "");
  const trackingOrigin = (opts?.trackingOrigin ?? "https://t.openfiliate.com").replace(/\/$/, "");
  const docsOrigin = (opts?.docsOrigin ?? "https://docs.openfiliate.com").replace(/\/$/, "");

  const servers =
    mode === "cloud_saas"
      ? [
          {
            url: apiOrigin,
            description: "OpenFiliate Cloud — Merchant API, OAuth 2.1 & Remote MCP",
          },
          {
            url: trackingOrigin,
            description: "OpenFiliate Edge Tracker — Low-latency Public SDK & Click Ingestion",
          },
          {
            url: "https://{host}",
            description: "Self-hosted OpenFiliate (same API on your own Cloudflare Worker)",
            variables: { host: { default: "affiliates.example.com", description: "Your instance's hostname" } },
          },
        ]
      : [
          {
            url: apiOrigin,
            description: "OpenFiliate Self-Hosted Worker — Unified API, SDK & MCP",
          },
        ];

  const spec: Record<string, unknown> = {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://spec.openapis.org/oas/3.1/dialect/base",
    info: {
      title: "OpenFiliate Developer API & Attribution SDK",
      version: "1.5.0",
      summary:
        "Unified web affiliate links, post-ATT iOS & Android promo codes, double-entry commission ledger, global payouts, and Remote MCP server.",
      description: `Complete OpenAPI 3.1 specification for OpenFiliate. Full guides and LLM context files are available at ${docsOrigin}/llms.txt and ${docsOrigin}/llms-full.txt.

Conventions: authenticate with \`Authorization: Bearer <of_sk_* key or OAuth token>\`; \`GET /v1/whoami\` shows what a credential is. Test and live data are separate: \`of_sk_test_\` keys only see test data. Money is integer minor units. Every response carries \`X-Request-Id\`; every \`/v1\` error is \`{ "error": { "code", "message", "doc_url", "request_id", "retryable", "next_step" } }\`. Create endpoints accept \`Idempotency-Key\` (a retry with the same key returns the first result for 24 hours). A \`429\` always says when to retry (\`Retry-After\`, \`RateLimit-*\`).`,
      contact: {
        name: "OpenFiliate Engineering",
        url: docsOrigin,
      },
      license: {
        name: "Elastic License 2.0 (ELv2)",
        url: "https://www.elastic.co/licensing/elastic-license",
      },
    },
    externalDocs: {
      description: "OpenFiliate Documentation & Integration Guides",
      url: docsOrigin,
    },
    servers,
    tags: [
      {
        name: "Public Attribution SDK",
        description:
          "Browser, edge-middleware, and post-ATT mobile endpoints authenticated with a publishable key (of_pk_live_* or of_pk_test_*).",
      },
      {
        name: "Programs",
        description: "Configure commission models, attribution priority, hold windows, and fraud guardrails.",
      },
      {
        name: "Affiliates & Coupons",
        description:
          "Manage partners, branded short links, 2-way synced promo codes, Safelinks, and 1-click leaked code rotation.",
      },
      {
        name: "Conversions & Refunds",
        description:
          "Idempotent server-to-server conversion ingestion, CPL leads, renewals, partial refunds, and dispute clawbacks.",
      },
      {
        name: "Ledger & Payouts",
        description:
          "Immutable 6-account double-entry journal inspection, commission maturation, and global payout batch execution.",
      },
      {
        name: "Webhooks & S2S Postbacks",
        description: "HMAC-SHA256 outbound webhook subscriptions and Everflow/Impact-compatible S2S postbacks.",
      },
      {
        name: "Partner Engagement",
        description: "Messages with partners, contests, retainers, campaigns, content review, deals, creatives, announcements and invitations.",
      },
      {
        name: "Brand Protection",
        description: "Trademark-bidding monitoring: paid-search ads on your brand keywords that lead to one of your partners.",
      },
      {
        name: "Tax & Compliance",
        description: "Tax forms, 1099-NEC and DAC7 totals, and GDPR erasure.",
      },
      {
        name: "Developers",
        description: "API keys, request logs, audit logs, sent emails and other tools for checking what keys, tokens and agents did.",
      },
      {
        name: "Workspace & Team",
        description: "Workspace members and their roles.",
      },
      {
        name: "Partner Portal",
        description:
          "Endpoints the partner portal uses, authenticated with a partner session (`Authorization: Bearer <portal session token>`, or in browsers the `of_portal_sess` cookie that sign-in sets; `__Host-of_portal_sess` is also read). Sign-in routes (POST /portal/api/login, magic link, invitations, join) return the token in the body and set the cookie; with two-factor sign-in on, finish with POST /portal/api/2fa/verify. A partner only ever sees their own data.",
      },
      {
        name: "OAuth 2.1 & Remote MCP",
        description:
          "RFC 8414 / 9728 / 7591 OAuth 2.1 + PKCE S256, RFC 8693 Keyless OIDC Token Exchange, and Streamable HTTP MCP.",
      },
    ],
    components: {
      securitySchemes: {
        PublishableKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "of_pk_*",
          description: "Publishable SDK key (`of_pk_live_...` or `of_pk_test_...`) safe for client/mobile apps.",
        },
        SecretApiKey: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "of_sk_*",
          description:
            "Scoped secret API key (`of_sk_live_...` or `of_sk_test_...`) or OAuth 2.1 access token (`of_oat_...`). Never expose in client bundles.",
        },
        PortalSession: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "portal_session",
          description:
            "Partner portal session token (the `token` from POST /portal/api/login, POST /portal/api/2fa/verify, a magic link, or POST /portal/api/sso/exchange). Browsers send it as the `of_portal_sess` cookie instead (same-origin requests only).",
        },
        OAuth2PKCE: {
          type: "oauth2",
          description: "OAuth 2.1 Authorization Code + mandatory S256 PKCE.",
          flows: {
            authorizationCode: {
              authorizationUrl: opts?.oauth?.authorizationUrl ?? "",
              tokenUrl: opts?.oauth?.tokenUrl ?? "",
              refreshUrl: opts?.oauth?.refreshUrl ?? opts?.oauth?.tokenUrl ?? "",
              scopes: {
                "programs:read": "Read programs, KPIs, and guardrails",
                "programs:write": "Create and update programs and rules",
                "affiliates:read": "List and inspect partners",
                "affiliates:write": "Enroll, approve, suspend, or erase partners",
                "coupons:write": "Mint, cap, and rotate promo codes",
                "conversions:read": "Inspect conversions, clicks, and customers",
                "conversions:write": "Ingest conversions, leads, and refunds",
                "ledger:read": "Read double-entry ledger journals and balances",
                "payouts:execute": "Approve commissions and execute payout batches",
                "domains:write": "Provision and manage custom tracking, short-link, and portal domains",
                "developers:write": "Manage API keys, webhooks, and migrations",
                "billing:write": "Manage workspace billing plans and payout funding",
                "team:manage": "Invite, update roles for, and remove workspace team members",
              },
            },
          },
        },
      },
      schemas: {
        ErrorEnvelope: {
          type: "object",
          required: ["error"],
          properties: {
            error: {
              type: "object",
              required: ["code", "message"],
              properties: {
                code: {
                  type: "string",
                  description: "Stable machine-readable code; branch on this, not on the message.",
                  examples: ["validation_failed", "insufficient_scope", "forbidden_program_scope", "conflict", "idempotency_in_progress", "unsupported_currency", "rate_limited"],
                },
                message: { type: "string", description: "Human-readable explanation of what to fix." },
                doc_url: {
                  type: "string",
                  format: "uri",
                  description: "Documentation for this code and how to fix it (`https://docs.openfiliate.com/errors#<code>`). Present on every `/v1` error.",
                },
                request_id: {
                  type: "string",
                  description: "Same value as the `X-Request-Id` response header. Quote it to support. Present on every `/v1` error.",
                },
                retryable: {
                  type: "boolean",
                  description: "True when sending the same request again (same `Idempotency-Key`) may work. False means change the request first. Present on every `/v1` error.",
                },
                retry_after: { type: "integer", description: "Seconds to wait before retrying; same as the `Retry-After` header. Only on retryable errors that say when." },
                next_step: { type: "string", description: "What to do about this error, in one or two sentences. Present on every `/v1` error." },
                field: { type: "string", description: "The input field at fault, when there is one." },
                errors: {
                  type: "array",
                  description: "All field problems at once (validation_failed).",
                  items: { type: "object", required: ["field", "message"], properties: { field: { type: "string" }, message: { type: "string" } } },
                },
              },
            },
          },
        },
        ClickIngestRequest: {
          type: "object",
          required: ["handle"],
          properties: {
            handle: { type: "string", description: "Affiliate referral handle or legacy Tapfiliate ref" },
            landingUrl: { type: "string", format: "uri", description: "Stored without its query, except campaign tags (`utm_*`) and ad click ids." },
            referrer: { type: ["string", "null"] },
            sub1: { type: "string", maxLength: 128 },
            sub2: { type: "string", maxLength: 128 },
            sub3: { type: "string", maxLength: 128 },
            sub4: { type: "string", maxLength: 128 },
            sub5: { type: "string", maxLength: 128 },
            isLegacyTap: { type: "boolean", default: false },
            previousClickId: { type: ["string", "null"], description: "The click this browser had before (of.js sends it): links the visitor's clicks into one conversion path. Never changes which click is credited." },
            userAgent: { type: ["string", "null"], description: "Clicks sent by a server (secret key): the visitor's user agent, reduced to a device class and OS (never stored). With a secret key the request's own `User-Agent` header is ignored." },
            consent: { type: "boolean", description: "`true`: the visitor agreed to tracking. Needed when `landingUrl` has `of_c=1` (a partner's short link opened by a visitor who must be asked first): without it nothing is stored and `clickId` is null." },
            visitorCountry: { type: ["string", "null"], examples: ["DE"], description: "Clicks sent by a server (secret key): the visitor's country, ISO 3166-1 alpha-2. Stored as the click's country, and decides `consentRequired`. Without it the click has no country: your server's own is never used. Ignored with a publishable key." },
          },
        },
        CouponValidateRequest: {
          type: "object",
          required: ["code"],
          properties: {
            code: { type: "string", examples: ["MAYA20"] },
            landingUrl: { type: "string", format: "uri", description: "Stored without its query, except campaign tags (`utm_*`) and ad click ids." },
            referrer: { type: ["string", "null"] },
            consent: { type: "boolean", description: "`true`: the visitor agreed to tracking. Without it, a code checked on a page with `of_c=1` in `landingUrl` records no click." },
            visitorCountry: { type: ["string", "null"], examples: ["DE"], description: "Codes checked by a server (secret key): the visitor's country, ISO 3166-1 alpha-2. Stored on the click this records, and decides `consentRequired`. Ignored with a publishable key." },
          },
        },
        CouponRedeemRequest: {
          type: "object",
          required: ["code"],
          description: "Send `customerExternalId` or its alias `appUserId` (one is required, 1–256 characters).",
          properties: {
            code: { type: "string", examples: ["MAYA20"] },
            customerExternalId: { type: "string", maxLength: 256, description: "App user ID or billing customer ID" },
            appUserId: { type: "string", maxLength: 256, description: "Alias for customerExternalId (mobile app user ID or RevenueCat app_user_id)" },
            programId: { type: "string" },
            platform: { type: "string", enum: ["ios", "android", "web"], description: "Left out, it is read from the request's User-Agent." },
            appBundleId: { type: "string", examples: ["com.yourbrand.ios"] },
            dryRun: { type: "boolean", default: false, description: "Check without redeeming (no signature needed)." },
            identitySignature: {
              type: "string",
              description:
                "Required on browser/app calls (publishable key) when the program requires signed identify: hex HMAC-SHA256(identify secret, customer id), computed on your server.",
            },
            metadata: { type: "object", additionalProperties: true },
          },
        },
        IdentifyRequest: {
          type: "object",
          description: "Send `externalId` (or `customerExternalId`) plus a `clickId` or `couponCode` to bind the customer to the referring partner.",
          properties: {
            externalId: { type: "string", description: "Your user or customer id." },
            customerExternalId: { type: "string", description: "Alias for externalId." },
            email: { type: "string", format: "email", description: "Stored only as a SHA-256 hash." },
            clickId: { type: ["string", "null"], description: "From `OpenFiliate.getClickId()`." },
            couponCode: { type: ["string", "null"] },
            programId: { type: "string" },
            subscriptionStatus: { type: "string", enum: ["lead", "trialing", "active"], description: "Browser calls may set lead or trialing only." },
            eventName: { type: "string", maxLength: 80, description: "Name of this step on the customer's journey (\"Sign up\", \"Demo booked\")." },
            sub1: { type: ["string", "null"] },
            sub2: { type: ["string", "null"] },
            sub3: { type: ["string", "null"] },
            sub4: { type: ["string", "null"] },
            sub5: { type: ["string", "null"] },
            identitySignature: {
              type: "string",
              description:
                "Required on browser calls (publishable key) when the program requires signed identify: hex HMAC-SHA256(identify secret, externalId), computed on your server. Not needed with a secret key.",
              examples: ["5f2b0c4e9a…"],
            },
            emailSignature: {
              type: "string",
              description:
                "Browser calls (publishable key) to a program that requires signed identify: hex HMAC-SHA256(identify secret, lowercase email), computed on your server. Without it the email is not stored, unless the email is the customer id itself.",
            },
          },
        },
        IdentifyResponse: {
          type: "object",
          required: ["attributed", "customerId"],
          properties: {
            attributed: { type: "boolean" },
            customerId: { type: ["string", "null"] },
            affiliateId: { type: "string" },
            appleAppAccountTokenUuid: { type: "string", description: "Pass to StoreKit 2 as appAccountToken." },
            clientAppleTokenUuid: { type: "string" },
            googleObfuscatedAccountId: { type: "string", description: "Pass to Play Billing as obfuscatedAccountId." },
          },
        },
        ConversionIngestRequest: {
          type: "object",
          required: [
            "programId",
            "externalOrderId",
            "customerExternalId",
            "amountMinor",
          ],
          description: "A partner is credited from `clickId` or `couponCode` (the program's settings decide when both are sent), else from `referralHandle`. A returning customer keeps their partner.",
          properties: {
            programId: { type: "string", examples: ["prg_01JEY..."] },
            externalOrderId: { type: "string", description: "Your order or invoice id. One order is recorded once." },
            externalEventId: { type: "string", description: "Billing event id used to recognise retries. Defaults to `idempotencyKey`, then the `Idempotency-Key` header, then the order id." },
            idempotencyKey: { type: "string", description: "Used when there is no `externalEventId`." },
            customerExternalId: { type: "string", description: "Your id for the buyer, so renewals and refunds find the same customer." },
            clickId: { type: ["string", "null"], description: "The `_of_clk` cookie, or `OpenFiliate.getClickId()`." },
            firstClickId: { type: ["string", "null"], description: "The `_of_fclk` cookie, for first-click programs." },
            couponCode: { type: ["string", "null"], description: "The partner's promo code the buyer used." },
            referralHandle: { type: ["string", "null"], description: "The partner's handle, when there is no click or code." },
            amountMinor: { type: "integer", minimum: 0, description: "What the buyer paid, tax included, in minor units (4900 = $49.00). Without it the order is recorded as 0 and the answer carries a warning." },
            grossAmountMinor: { type: "integer", minimum: 0, description: "Another name for `amountMinor`." },
            taxAmountMinor: { type: "integer", minimum: 0, default: 0 },
            storeFeeAmountMinor: {
              type: "integer",
              minimum: 0,
              default: 0,
              description: "Apple App Store / Google Play 15%–30% fee deducted prior to commission calculation",
            },
            currency: { type: "string", minLength: 3, maxLength: 3, default: "USD", examples: ["USD", "EUR", "JPY"] },
            countryCode: { type: "string", minLength: 2, maxLength: 2, examples: ["US", "DE", "JP"], description: "The buyer's country, for commission rules by country. Without it the country of the credited click counts; if that is unknown too, no country rule applies. The country your server calls from is never used." },
            eventKind: { type: "string", enum: ["initial", "renewal", "upgrade", "downgrade", "one_time", "lead"] },
            paidAt: {
              type: ["integer", "string", "null"],
              description:
                "When the buyer paid, if you report the sale later: Unix milliseconds or an ISO 8601 date, in the past and at most 365 days ago. The click window, the code's expiry and a commission limit in days are checked against this time. The refund wait still starts when the sale is recorded. Secret keys only.",
            },
          },
        },
        ConversionResult: {
          type: "object",
          properties: {
            attributed: { type: "boolean", description: "True when a partner was credited." },
            duplicate: { type: "boolean" },
            reason: { type: "string", description: "Why no partner was credited." },
            conversion: { type: ["object", "null"], description: "The recorded order. `status: rejected` means the fraud checks refused it and no commission exists." },
            commissions: { type: "array", items: { type: "object" } },
            warnings: {
              type: "array",
              description: "The order was accepted, but probably not the way you meant.",
              items: {
                type: "object",
                required: ["code", "message"],
                properties: {
                  code: { type: "string", enum: ["amount_missing", "duplicate_with_different_amount", "unknown_referral_handle", "conversion_rejected"] },
                  message: { type: "string" },
                },
              },
            },
          },
        },
        RefundIngestRequest: {
          type: "object",
          required: ["reason"],
          description: "Send `refundAmountMinor` (net of tax) or `refundGrossAmountMinor`, or `fullRefund: true`.",
          properties: {
            refundAmountMinor: { type: "integer", minimum: 1, description: "Refunded amount net of tax, minor units." },
            refundGrossAmountMinor: { type: "integer", minimum: 1, description: "Refunded amount including tax, minor units." },
            currency: { type: "string", description: "Refund currency when it differs from the conversion's." },
            fullRefund: { type: "boolean", default: false },
            reason: { type: "string", minLength: 3, maxLength: 500, description: "Shown to the partner on their adjustment notice." },
            externalRefundId: { type: "string", description: "Your refund id, used as the idempotency key." },
          },
        },
      },
    },
    paths: {
      "/v1/sdk/clicks": {
        post: {
          tags: ["Public Attribution SDK"],
          operationId: "ingestSdkClick",
          summary: "Record a first-party referral click",
          security: [{ PublishableKey: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ClickIngestRequest" } } },
          },
          responses: {
            "200": { description: "Click recorded and cookie window returned. `consentRequired: true`: ask the visitor before storing anything in the browser. `clickId` is null when `landingUrl` has `of_c=1` and `consent` isn't `true`: nothing was stored, send the click again after a yes." },
            "400": { description: "`program_required`: several programs have this handle and neither `programId` nor the page's site says which one", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "401": {
              description: "Invalid publishable key",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
            },
          },
        },
      },
      "/v1/sdk/coupons/validate": {
        post: {
          tags: ["Public Attribution SDK"],
          operationId: "validateSdkCoupon",
          summary: "Validate a promo code and return checkout reward identifiers",
          security: [{ PublishableKey: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/CouponValidateRequest" } } },
          },
          responses: {
            "200": { description: "Validation status and Stripe / mobile offering reward identifiers" },
            "400": { description: "`validation_failed` (no `code`)", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          },
        },
      },
      "/v1/sdk/coupons/redeem": {
        post: {
          tags: ["Public Attribution SDK"],
          operationId: "redeemSdkCoupon",
          summary: "Atomically redeem a promo code via CouponCoordinatorDO (iOS, Android, or Web)",
          security: [{ PublishableKey: [] }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/CouponRedeemRequest" } } },
          },
          responses: {
            "200": {
              description:
                "`valid: true` with the offer to show (`mobileOfferingKey`, `appleOfferIdentifier`, `googlePlayOfferId`: the code's own, else the program's), the StoreKit 2 `appleAppAccountTokenUuid` and Play `googleObfuscatedAccountId` to pass to the purchase, and `rewardPayload.subscriberAttributes` to set in RevenueCat or Adapty. Or `valid: false` with `reason`: `not_found`, `inactive`, `rotated`, `expired`, `max_redemptions_reached`, `customer_not_eligible` (already a paying customer, or another partner's), `program_inactive`. A purchase made up to an hour before the code was typed is credited too.",
            },
            "400": { description: "`validation_failed` (missing `code` or customer id) / `reserved_customer_id` (a publishable key sent an id a store connection makes, such as `wc_cus_5`)", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "401": {
              description: "`identity_verification_failed`: the program requires `identitySignature` on app/browser redemptions",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
            },
            "429": { description: "`rate_limited`: too many codes tried (10 wrong codes in 10 minutes per customer). Ask the person to try again later." },
          },
        },
      },
      "/v1/sdk/customers/identify": {
        post: {
          tags: ["Public Attribution SDK"],
          operationId: "identifySdkCustomer",
          summary: "Bind a signup or lead to an active clickId or couponCode",
          description:
            "When the program requires signed identify (`PUT /v1/programs/{id}/identify-settings`), browser calls with a publishable key must send `identitySignature`; the check covers the given program and the click's and coupon's programs. Calls with a secret key are trusted.",
          security: [{ PublishableKey: [] }, { SecretApiKey: [] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/IdentifyRequest" },
                example: { externalId: "usr_8841", email: "buyer@example.com", clickId: "clk_01JEY9P8K2W3X4Y5Z6A7B8C9D0", identitySignature: "<hex HMAC-SHA256(identify secret, \"usr_8841\")>" },
              },
            },
          },
          responses: {
            "200": { description: "Attribution result (`attributed: false` when nothing to credit)", content: { "application/json": { schema: { $ref: "#/components/schemas/IdentifyResponse" } } } },
            "400": { description: "`missing_external_id` / `reserved_customer_id` (a publishable key sent an id a store connection makes, such as `wc_cus_5`)", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "401": {
              description: "`identity_verification_failed`: send `identitySignature` = hex HMAC-SHA256(identify secret, externalId) from your server",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
            },
            "403": { description: "`program_inactive`", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          },
        },
      },
      "/v1/sdk/safelinks/mint": {
        post: {
          tags: ["Public Attribution SDK"],
          operationId: "mintSafelinkCode",
          summary: "Mint a short-lived single-use Safelink discount code (blocks coupon-scraper extensions)",
          security: [{ PublishableKey: [] }],
          responses: {
            "201": { description: "Ephemeral single-use code minted" },
            "400": { description: "`program_required`: several programs have this handle; send `programId`" },
            "403": { description: "Blocked coupon-aggregator referrer domain or bot User-Agent" },
          },
        },
      },
      "/_of/of.js": {
        get: {
          tags: ["Public Attribution SDK"],
          operationId: "serveFirstPartyProxyScript",
          summary: "First-party subpath proxy for `of.js` (bypasses third-party ad-block filter lists)",
          responses: {
            "200": { description: "Minified sub-5 KB Brotli `of.js` script" },
          },
        },
      },
      "/v1/programs": {
        get: {
          tags: ["Programs"],
          operationId: "listPrograms",
          summary: "List partner programs in the workspace",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:read"] }],
          responses: { "200": { description: "Array of partner programs" } },
        },
        post: {
          tags: ["Programs"],
          operationId: "createProgram",
          summary: "Create a new partner program with commission & attribution rules",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["name", "primaryLandingUrl"],
                  properties: {
                    name: { type: "string", maxLength: 120 },
                    slug: { type: "string", description: "Defaults to the name, lowercased with dashes. Fixed once created (renaming the program keeps it). Links, the API and agents identify the program by its `id` (`prg_…`), not the slug." },
                    primaryLandingUrl: { type: "string", format: "uri", description: "Full http(s):// URL of your site." },
                    currency: { type: "string", minLength: 3, maxLength: 3, default: "USD" },
                    cookieWindowDays: { type: "integer" },
                    holdWindowDays: { type: "integer" },
                    minPayoutMinor: { type: "integer" },
                    oneTimePurchasePolicy: { type: "string", enum: ["as_payment", "first_purchase_only", "exclude"], description: "One-time purchases (credit packs, add-ons): earn like any payment (default), only as the first purchase, or never" },
                    firstPurchaseWindowDays: { type: "integer", minimum: 1, maximum: 3650, description: "Days from referral to the first payment for it to earn commission (omit = no limit)" },
                    refundClawbackPolicy: { type: "string", enum: ["always", "until_paid", "within_days"], description: "Refunds take back commission always (default), only before it is paid, or only within refundClawbackDays. Chargebacks always do." },
                    refundClawbackDays: { type: "integer", minimum: 1, maximum: 3650 },
                    commissionReview: { type: "string", enum: ["auto", "first_sale", "all"], description: "Which sales wait for your approval: none (default), each new customer's first sale, or every sale" },
                    defaultRateBps: { type: "integer", description: "Default commission in basis points (2000 = 20%)." },
                    recurrenceMode: { type: "string", enum: ["one_time", "recurring_capped", "recurring_lifetime"] },
                    attributionModel: { type: "string", enum: ["last_touch", "first_touch"] },
                    couponVsClickPriority: { type: "string", enum: ["coupon_wins", "click_wins", "split_50_50"] },
                    commissionBasis: { type: "string", enum: ["net_proceeds", "net_excl_tax", "gross"] },
                    autoApproveAffiliates: { type: "boolean" },
                    templateId: {
                      type: "string",
                      enum: ["saas_recurring", "saas_one_time", "ecommerce_per_order", "creator_coupon", "b2b_bounty", "two_sided_referral"],
                      description: "Start from a template (`GET /v1/program-templates`). Fields sent in the request win over the template's.",
                    },
                    defaultCalcType: { type: "string", enum: ["percentage", "flat"], description: "Default commission: a percentage of the sale (default) or a flat amount per sale." },
                    defaultFlatAmountMinor: { type: "integer", description: "Flat default commission in minor units of the program currency." },
                    maxRecurringDays: {
                      type: ["integer", "null"],
                      minimum: 1,
                      maximum: 3650,
                      description:
                        "With `recurring_capped`: how many days after the customer's first payment commission is paid, whatever the billing period. 12 months = 350 (the twelfth monthly payment counts, a second yearly one doesn't).",
                    },
                    maxRecurringPayments: { type: ["integer", "null"], minimum: 1, maximum: 1200, description: "With `recurring_capped`: how many payments earn commission. Send this, `maxRecurringDays`, or both (whichever comes first)." },
                    payoutScheduleFrequency: { type: "string", enum: ["manual", "weekly", "monthly_1st", "instant_on_request"], description: "Every value except `manual` needs `payouts:execute`." },
                    copyPayoutSetupFrom: {
                      type: "string",
                      description:
                        "Id of another program of this workspace (`prg_…`) to copy the payout setup from: payout mode, saved provider accounts, schedule, tax form rule and, in the same currency, the payout threshold. Fields sent in the request win. Needs `payouts:execute`.",
                    },
                    autoIssueCouponOnApprove: { type: "boolean", default: false, description: "Give each approved partner their own promo code." },
                    autoCouponTemplate: { type: "string", description: "Promo code pattern, `{HANDLE}` = partner handle." },
                    doubleSidedEnabled: { type: "boolean", default: false, description: "Give referred customers a welcome discount. On when a buyer discount is sent." },
                    buyerDiscountPercent: { type: "integer", minimum: 0, maximum: 100 },
                    buyerDiscountLabel: { type: "string", maxLength: 80 },
                    iosAppStoreUrl: { type: ["string", "null"], format: "uri", description: "Your app in the App Store: where iPhone visitors of a code page go." },
                    androidPlayStoreUrl: { type: ["string", "null"], format: "uri", description: "Your app on Google Play." },
                    mobileOfferingKey: { type: ["string", "null"], maxLength: 128, description: "The one in-app offer all partner codes unlock: the RevenueCat offering or Adapty placement your app shows. It never decides who is credited; a code's own offer comes first." },
                    appleOfferIdentifier: { type: ["string", "null"], maxLength: 128, description: "The App Store offer all partner codes unlock: its reference name in App Store Connect." },
                    googlePlayOfferId: { type: ["string", "null"], maxLength: 128, description: "The Google Play offer all partner codes unlock: the offer ID in the Play Console." },
                    onboarding: {
                      type: "object",
                      description: "Draft of the partner recruiting page, saved unpublished. `{{brand}}` becomes the program name.",
                      properties: { heroTitle: { type: "string" }, heroIntro: { type: "string" }, features: { type: "array", items: { type: "string" } } },
                    },
                  },
                },
                example: { name: "Acme Partners", primaryLandingUrl: "https://acme.com", currency: "USD", templateId: "saas_recurring", defaultRateBps: 2500 },
              },
            },
          },
          parameters: [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string" }, description: "Repeat-safe creation; the same key with a different body is refused (422 `idempotency_key_reused`)." }],
          responses: {
            "201": { description: "Program created. `features` names what is switched on: a buyer discount, automatic promo codes, a second partner level. Each is off unless the request or its template asks for it." },
            "400": { description: "`validation_failed` / `invalid_request` (missing name or landing URL)", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "403": { description: "`forbidden_program_scope` (program-scoped key) / `plan_quota_exceeded` / `mlm_not_in_plan` / `insufficient_api_key_scope` (a payout schedule needs `payouts:execute`)" },
            "409": { description: "`slug_taken`" },
          },
        },
      },
      "/v1/affiliates": {
        get: {
          tags: ["Affiliates & Coupons"],
          operationId: "listAffiliates",
          summary: "List affiliates with status, referral handle, and lifetime KPIs",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["pending", "active", "paused", "rejected", "banned_fraud"] } },
            { name: "createdAfter", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (inclusive)." },
            { name: "createdBefore", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (exclusive)." },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1 }, description: "Page size (clamped to the endpoint maximum)." },
            { name: "cursor", in: "query", required: false, schema: { type: "string" }, description: "`nextCursor` from the previous page." },
          ],
          responses: {
            "200": { description: "Affiliates newest first: `{ data, hasMore, nextCursor }` (default 1000, max 1000 per page). Balances are null without `ledger:read`." },
            "400": { description: "`validation_failed` (bad filter, limit or cursor)" },
            "403": { description: "`forbidden_program_scope`" },
          },
        },
        post: {
          tags: ["Affiliates & Coupons"],
          operationId: "createAffiliate",
          summary: "Enroll an affiliate and optionally auto-mint a promo code & short link",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["programId", "email", "displayName"],
                  properties: {
                    programId: { type: "string" },
                    email: { type: "string", format: "email" },
                    displayName: { type: "string" },
                    referralHandle: { type: "string", description: "Lowercase letters, digits, - and _ (generated when empty)." },
                    parentAffiliateId: { type: ["string", "null"], description: "Recruiting partner (two-tier programs)." },
                    externalLegacyId: { type: ["string", "null"] },
                    payoutMethodType: { type: "string", enum: ["stripe_connect", "wise", "paypal", "wire", "manual"] },
                    autoApprove: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "Affiliate created" },
            "400": { description: "`invalid_parent_affiliate` / `mlm_cycle_detected`" },
            "403": { description: "`forbidden_program_scope` / `mlm_not_in_plan`" },
            "404": { description: "`program_not_found`" },
            "409": { description: "`handle_taken`" },
          },
        },
      },
      "/v1/setup-status": {
        get: {
          tags: ["Programs"],
          operationId: "getSetupStatus",
          summary: "How far program setup has got, with the next action for each unfinished step",
          description: "Steps: create_program, install_tracking, test_conversion, first_partner, billing_and_payouts, first_live_sale. Each has `done` and a plain-language `next`. Partners and sales count in live mode only; a connected app store or subscription service, or a live sale, also completes install_tracking.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:read"] }],
          parameters: [{ name: "programId", in: "query", required: false, schema: { type: "string" } }],
          responses: {
            "200": { description: "`{ data: { programId, steps[], doneCount, totalSteps } }`" },
            "400": { description: "`program_required`: the workspace runs several programs; `programs` lists them" },
            "404": { description: "`program_not_found`" },
          },
        },
      },
      "/v1/programs/{id}/groups/{groupId}": {
        patch: {
          tags: ["Programs"],
          operationId: "updatePartnerGroup",
          summary: "Rename a partner group, or set its own hold window and commission policies",
          description:
            "`holdWindowDays` (0–365, or null for the program's hold window) sets how many days new commissions for partners in this group wait before they can be paid. Applies to commissions created after the change. The group can also override the program's `oneTimePurchasePolicy`, `firstPurchaseWindowDays` (0 = no limit for this group), `refundClawbackPolicy` and `refundClawbackDays`; null uses the program's setting. Unknown fields are rejected.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:write"] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "groupId", in: "path", required: true, schema: { type: "string" } },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  additionalProperties: false,
                  properties: {
                    name: { type: "string", maxLength: 80 },
                    holdWindowDays: { type: ["integer", "null"], minimum: 0, maximum: 365 },
                    oneTimePurchasePolicy: { type: ["string", "null"], enum: ["as_payment", "first_purchase_only", "exclude", null] },
                    firstPurchaseWindowDays: { type: ["integer", "null"], minimum: 0, maximum: 3650 },
                    refundClawbackPolicy: { type: ["string", "null"], enum: ["always", "until_paid", "within_days", null] },
                    refundClawbackDays: { type: ["integer", "null"], minimum: 1, maximum: 3650 },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "`{ data: group }`" },
            "400": { description: "Invalid field", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "404": { description: "Group not found" },
          },
        },
      },
      "/v1/request-logs": {
        get: {
          tags: ["Developers"],
          operationId: "listRequestLogs",
          summary: "What API keys and OAuth tokens did (newest first, kept 30 days)",
          description:
            "One row per API call made with a secret key (`of_sk_*`) or OAuth token: method, path, status, duration and which credential made it. Browser sessions and publishable keys are not logged, and no IP addresses or request bodies are stored. An API key sees only its own requests.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:read"] }],
          parameters: [
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
            { name: "cursor", in: "query", required: false, schema: { type: "string" } },
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["2xx", "3xx", "4xx", "5xx"] } },
            { name: "credentialId", in: "query", required: false, schema: { type: "string" }, description: "Only this API key or token (team members only)." },
          ],
          responses: {
            "200": { description: "`{ data: [{ id, credential_kind, actor_id, method, path, status, duration_ms, user_agent, created_at }], hasMore, nextCursor }`" },
            "400": { description: "Invalid filter", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
          },
        },
      },
      "/v1/affiliates/bulk-status": {
        post: {
          tags: ["Affiliates & Coupons"],
          operationId: "bulkUpdateAffiliateStatus",
          summary: "Change the status of up to 200 partners, with a result per partner",
          description: "Each partner goes through the same rules as PATCH /v1/affiliates/{id} (status rules, unban reason, audit log). One failure never stops the rest.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["affiliateIds", "status"],
                  properties: {
                    affiliateIds: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 200 },
                    status: { type: "string", enum: ["pending", "active", "paused", "rejected", "banned_fraud"] },
                    unban: { type: "boolean" },
                    rejectionReason: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { "200": { description: "`{ updated, failed, results: [{ affiliateId, ok, status, error? }] }`" } },
        },
      },
      "/v1/affiliates/{id}": {
        patch: {
          tags: ["Affiliates & Coupons"],
          operationId: "updateAffiliate",
          summary: "Change a partner's status, group or profile",
          description:
            "Status moves follow a state machine: `pending` → `active` | `rejected`; `active` ↔ `paused`; any → `banned_fraud`. Lifting a fraud ban requires `{ \"status\": \"active\", \"unban\": true, \"rejectionReason\": \"why\" }` and is written to the audit log. Rejecting or banning a partner pauses their promo codes.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", enum: ["pending", "active", "paused", "rejected", "banned_fraud"] },
                    unban: { type: "boolean" },
                    rejectionReason: { type: "string", maxLength: 1000 },
                    groupId: { type: "string" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Partner updated" },
            "409": { description: "`invalid_transition` (moving a reviewed partner back to `pending`)" },
            "4XX": { description: "`unban_confirmation_required` (lifting a fraud ban without `unban: true` and a reason)" },
          },
        },
      },
      "/v1/coupons": {
        get: {
          tags: ["Affiliates & Coupons"],
          operationId: "listCoupons",
          summary: "List active and rotated partner promo codes",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "affiliateId", in: "query", required: false, schema: { type: "string" }, description: "Only this partner's codes." },
            { name: "includeSafelinks", in: "query", required: false, schema: { type: "string", enum: ["1"] }, description: "`1` also returns single-use Safelink codes." },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1 }, description: "Page size (clamped to the endpoint maximum)." },
            { name: "cursor", in: "query", required: false, schema: { type: "string" }, description: "`nextCursor` from the previous page." },
          ],
          responses: { "200": { description: "Coupons newest first: `{ data, hasMore, nextCursor }` (default 500, max 1000 per page)" } },
        },
        post: {
          tags: ["Affiliates & Coupons"],
          operationId: "createCoupon",
          summary: "Mint a partner promo code and 2-way sync with Stripe / Shopify / Polar / WooCommerce",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["coupons:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["affiliateId", "code"],
                  properties: {
                    programId: { type: "string", description: "Required when the workspace runs several programs; a key limited to one program can leave it out." },
                    affiliateId: { type: "string" },
                    code: { type: "string", examples: ["MAYA20"] },
                    buyerDiscountLabel: { type: "string", description: "Display text only; the discount itself comes from the program or the synced provider code." },
                    commissionOverrideBps: { type: "integer" },
                    maxRedemptions: { type: "integer" },
                    newCustomersOnly: { type: "boolean" },
                    expiresAt: { type: "integer", description: "Milliseconds since the epoch." },
                    stripePromotionCodeId: { type: "string" },
                    mobileOfferingKey: { type: ["string", "null"], maxLength: 128, description: "In-app offer for this code, when it differs from the program's: the RevenueCat offering or Adapty placement your app shows." },
                    appleOfferIdentifier: { type: ["string", "null"], maxLength: 128, description: "App Store offer for this code: its reference name in App Store Connect." },
                    googlePlayOfferId: { type: ["string", "null"], maxLength: 128, description: "Google Play offer for this code: the offer ID in the Play Console." },
                  },
                },
              },
            },
          },
          responses: { "201": { description: "Coupon minted and synced" }, "403": { description: "`forbidden_program_scope`" }, "404": { description: "`program_not_found`" } },
        },
      },
      "/v1/coupons/{id}/rotate": {
        post: {
          tags: ["Affiliates & Coupons"],
          operationId: "rotateLeakedCoupon",
          summary: "Atomically retire a leaked promo code and issue a fresh replacement code",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["coupons:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    replacementCode: { type: "string", description: "New code (generated from the old one when empty)." },
                    reason: { type: "string", examples: ["leaked_on_aggregator"] },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "`{ data: { oldCoupon, newCoupon } }`: old code retired in CouponCoordinatorDO and new code activated" },
            "403": { description: "`forbidden_program_scope` / `env_mode_mismatch`" },
            "404": { description: "`not_found`" },
            "409": { description: "`coupon_not_rotatable` / `partner_not_active`" },
          },
        },
      },
      "/v1/conversions": {
        get: {
          tags: ["Conversions & Refunds"],
          operationId: "listConversions",
          summary: "List attributed conversions",
          description: "Newest first. Returns `{ data, hasMore, nextCursor }`; pass `nextCursor` as `cursor` for the next page. Each row names its partner (`partner_name`, `partner_handle`).",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "status", in: "query", required: false, schema: { type: "string" }, description: "One or more of `pending`, `flagged_hold`, `approved`, `partially_refunded`, `voided`, `clawed_back`, `rejected`, separated by commas." },
            { name: "q", in: "query", required: false, schema: { type: "string", maxLength: 100 }, description: "Orders whose order number starts with this text (with or without `#`), or whose partner's name, handle or email does." },
            { name: "affiliateId", in: "query", required: false, schema: { type: "string" } },
            { name: "createdAfter", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (inclusive)." },
            { name: "createdBefore", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (exclusive)." },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } },
            { name: "cursor", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "A page of results" }, "400": { description: "`validation_failed` (bad filter, limit or cursor)" } },
        },
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "recordConversion",
          summary: "Record an idempotent conversion, subscription renewal, or CPL lead",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:write"] }],
          parameters: [
            {
              name: "Idempotency-Key",
              in: "header",
              required: false,
              schema: { type: "string" },
              description: "Optional idempotency key in addition to `externalEventId`",
            },
          ],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { $ref: "#/components/schemas/ConversionIngestRequest" } } },
          },
          responses: {
            "201": {
              description: "Recorded. `attributed` says whether a partner was credited. `warnings` lists anything that probably isn't what you meant.",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ConversionResult" } } },
            },
            "200": {
              description: "This order was already recorded: the first result, with `duplicate: true`.",
              content: { "application/json": { schema: { $ref: "#/components/schemas/ConversionResult" } } },
            },
            "400": { description: "`validation_failed` (e.g. `currency` is not a 3-letter ISO 4217 code)" },
            "422": { description: "`unsupported_currency`: send `fxRateMicros` or use a supported currency" },
          },
        },
      },
      "/v1/webhook-sources": {
        get: {
          tags: ["Conversions & Refunds"],
          operationId: "listWebhookSources",
          summary: "List \"any payment provider\" webhook sources",
          description:
            "Sources receive a payment provider's own webhooks (Creem, Razorpay, Dodo, Clink, …) with no code: each has a receiving address, the provider's signature scheme and a field mapping. A program-restricted key sees only its program's sources. The receiving address is a credential, so every webhook-source route needs `developers:write`.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "programId", in: "query", required: false, schema: { type: "string" } }],
          responses: { "200": { description: "`{ data: Source[] }` with `ingestUrl`, `signature`, `mapping`, `status` (`awaiting_sample` | `active` | `paused`)" } },
        },
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "createWebhookSource",
          summary: "Create a webhook source from a preset",
          description:
            "Body: `{ programId, preset: \"creem\" | \"dodo_payments\" | \"razorpay\" | \"standard_webhooks\" | \"other\", envMode?: \"live\" | \"test\", secret?, signature? }`. `signature` (for `other`): `{ kind: \"hmac\", header, algorithm: \"sha256\" | \"sha1\" | \"sha512\", encoding: \"hex\" | \"base64\", prefix?, signedPayload?: \"body\" | \"timestamp.body\", timestampHeader? }`, `{ kind: \"standard_webhooks\" }`, `{ kind: \"stripe_style\", header }`, `{ kind: \"shared_secret_header\", header }` or `{ kind: \"none\" }` (unsigned sources hold every credit for review). The first deliveries are captured until a mapping is saved.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          responses: { "201": { description: "Source with its `ingestUrl` and the preset's `checkoutHint`" }, "404": { description: "`program_not_found`" }, "409": { description: "`limit_reached` (20 per workspace)" } },
        },
      },
      "/v1/webhook-sources/{id}": {
        patch: {
          tags: ["Conversions & Refunds"],
          operationId: "updateWebhookSource",
          summary: "Save the secret, signature scheme or field mapping, or switch a source on/off",
          description:
            "Body (all optional): `{ name, secret, signature, deliveryIdHeader, envMode, status: \"active\" | \"paused\", mapping }`. `mapping`: `{ eventType, eventMap: { \"<provider event>\": \"sale\" | \"renewal\" | \"refund\" | \"chargeback\" | \"chargeback_won\" | \"cancel\" | \"payment_failed\" | \"ignore\" }, orderId, amount, amountUnit: \"minor\" | \"major\", currency?, defaultCurrency?, customerId?, email?, clickId?, couponCode?, referralHandle?, refundOrderId?, refundAmount?, refundCurrency?, partialRefundFlag?, disputeId?, tax?, eventId?, testFlag?, testWhenFalse? }`; values are dot paths such as `object.order.id` or `items[0].price`, or several with `|` between them (the first one present is used). A refund whose mapped amount is missing is refused instead of being taken as a full refund. Switching on needs a mapping and, for signed schemes, a saved secret.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Updated source" }, "400": { description: "`invalid_mapping` / `invalid_signature_scheme`" }, "404": { description: "Not in this workspace or program" }, "409": { description: "`mapping_required` / `secret_required`" } },
        },
        delete: {
          tags: ["Conversions & Refunds"],
          operationId: "deleteWebhookSource",
          summary: "Delete a webhook source (its address stops working)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "`{ deleted: true }`" }, "404": { description: "Not found" } },
        },
      },
      "/v1/webhook-sources/{id}/suggestion": {
        get: {
          tags: ["Conversions & Refunds"],
          operationId: "suggestWebhookSourceMapping",
          summary: "Suggest a field mapping from the latest captured delivery",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "deliveryId", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "`{ data: { suggestion, sample, eventsSeen } }`" }, "404": { description: "`no_sample` until the provider has sent a webhook" } },
        },
      },
      "/v1/webhook-sources/{id}/preview": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "previewWebhookSourceMapping",
          summary: "Dry-run a mapping against a captured delivery (nothing is recorded)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "`{ data: { valid, kind, amountMinor, currency, orderId, clickId, couponCode } }` or `{ valid: false, field, message }`" } },
        },
      },
      "/v1/webhook-sources/{id}/deliveries": {
        get: {
          tags: ["Conversions & Refunds"],
          operationId: "listWebhookSourceDeliveries",
          summary: "Recent deliveries with their outcome (credited, not credited, duplicate, ignored, not valid, invalid signature)",
          description: "Captured and not-valid payloads are included for 7 days so they can be inspected and replayed.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100 } },
          ],
          responses: { "200": { description: "`{ data: Delivery[] }`" } },
        },
      },
      "/v1/webhook-sources/{id}/replay": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "replayWebhookSourceDelivery",
          summary: "Process a captured or not-valid delivery again with the current mapping",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "`{ data: { outcome } }`" }, "409": { description: "`source_not_active` / `not_replayable`" } },
        },
      },
      "/v1/billing-events": {
        get: {
          tags: ["Conversions & Refunds"],
          operationId: "listBillingEvents",
          summary: "What happened to each event a connected billing provider sent",
          description:
            "Newest first, one row per provider event, kept for 30 days. Use it to find out why a sale wasn't credited. `outcome` is `credited`, `not_credited` (no active partner link or code), `refused` (the workspace's billing or the program is paused), `applied` (refund, cancellation…), `no_match` (a refund for a sale no partner was credited for), `duplicate` or `error`; `reason` says why (a `credited` sale the partner earns nothing on, such as a renewal under a first-order-only rule, has `no_commission_due`). `canReplay` is true while the sale can be processed again. Holds no customer details. Covers providers connected with a webhook secret; for custom webhook sources see `GET /v1/webhook-sources/{id}/deliveries`.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "provider", in: "query", required: false, schema: { type: "string" }, description: "For example `revenuecat` or `stripe`." },
            { name: "outcome", in: "query", required: false, schema: { type: "string" }, description: "One or more outcomes, separated by commas, for example `not_credited,refused,error`." },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 30 } },
          ],
          responses: {
            "200": {
              description: "`{ data: BillingEvent[] }`",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: {
                      data: {
                        type: "array",
                        items: {
                          type: "object",
                          required: ["id", "programId", "provider", "kind", "eventId", "orderId", "outcome", "reason", "attempts", "receivedAt", "updatedAt", "canReplay"],
                          properties: {
                            id: { type: "string" },
                            programId: { type: "string" },
                            provider: { type: "string" },
                            kind: { type: "string", description: "`payment_succeeded`, `trial_started`, `refund_or_dispute`, `dispute_won`, `subscription_canceled`, `payment_failed`, `customer_alias` or `consumption_request`" },
                            eventId: { type: "string", description: "The provider's event id" },
                            orderId: { type: ["string", "null"] },
                            outcome: { type: "string", enum: ["credited", "not_credited", "refused", "applied", "no_match", "duplicate", "error"] },
                            reason: { type: ["string", "null"] },
                            attempts: { type: "integer", description: "How often the event was received or processed again" },
                            receivedAt: { type: "integer", description: "Unix ms" },
                            updatedAt: { type: "integer", description: "Unix ms" },
                            canReplay: { type: "boolean" },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/v1/billing-events/replay": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "replayBillingEvents",
          summary: "Process every sale that wasn't credited again",
          description:
            "Oldest first, up to 20 per call: repeat with the returned `nextCursor` until it is null. For example after a paused plan or program is active again. Safe to repeat: a sale is never credited twice.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:write"] }],
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { programId: { type: "string" }, provider: { type: "string" }, cursor: { type: "string", description: "`nextCursor` of the previous call" } } },
              },
            },
          },
          responses: {
            "200": {
              description: "`{ data: { processed, credited, nextCursor } }`",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: {
                      data: {
                        type: "object",
                        required: ["processed", "credited", "nextCursor"],
                        properties: { processed: { type: "integer" }, credited: { type: "integer" }, nextCursor: { type: ["string", "null"] } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/v1/billing-events/{id}/replay": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "replayBillingEvent",
          summary: "Process a sale again after fixing why it wasn't credited",
          description:
            "The provider counts the event as delivered and won't send it again. The sale is judged as of its own time (link and code validity, attribution window), and a refund that arrived in the meantime is applied to it. Safe to repeat: a sale is never credited twice.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "200": {
              description: "`{ data: { outcome, reason } }`",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["data"],
                    properties: { data: { type: "object", required: ["outcome", "reason"], properties: { outcome: { type: "string" }, reason: { type: ["string", "null"] } } } },
                  },
                },
              },
            },
            "404": { description: "`not_found`" },
            "409": { description: "`not_replayable`" },
          },
        },
      },
      "/v1/ingest/source/{token}": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "receiveWebhookSourceDelivery",
          summary: "Receiving address for a payment provider's own webhooks",
          description:
            "Paste this address into the provider's webhook settings. The provider's signature is verified on the raw body (401 on failure); the JSON body is then captured (no mapping yet) or mapped and booked. Mapping problems are acknowledged with `accepted: false` and kept for replay, so the provider doesn't disable the webhook.",
          security: [],
          parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "`{ received: true, captured | attributed | duplicate | ignored | accepted }`" }, "401": { description: "`invalid_signature`" }, "404": { description: "`source_not_found`" }, "413": { description: "Body over 512 KB" } },
        },
      },
      "/v1/commissions": {
        get: {
          tags: ["Ledger & Payouts"],
          operationId: "listCommissions",
          summary: "List commissions",
          description: "Newest first. Returns `{ data, hasMore, nextCursor }`; pass `nextCursor` as `cursor` for the next page. Each row names its partner (`partner_name`, `partner_handle`) and its order (`external_order_id`).",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["ledger:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "status", in: "query", required: false, schema: { type: "string" }, description: "One or more of `pending`, `flagged_hold`, `approved`, `locked_in_batch`, `paid`, `voided`, `clawed_back`, separated by commas." },
            { name: "conversionId", in: "query", required: false, schema: { type: "string" }, description: "Only the commissions of this order." },
            { name: "q", in: "query", required: false, schema: { type: "string", maxLength: 100 }, description: "Commissions whose order number starts with this text (with or without `#`), or whose partner's name, handle or email does." },
            { name: "affiliateId", in: "query", required: false, schema: { type: "string" } },
            { name: "createdAfter", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (inclusive)." },
            { name: "createdBefore", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (exclusive)." },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } },
            { name: "cursor", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "A page of results" }, "400": { description: "`validation_failed` (bad filter, limit or cursor)" } },
        },
      },
      "/v1/customers": {
        get: {
          tags: ["Conversions & Refunds"],
          operationId: "listCustomers",
          summary: "List customers and their attributed partner",
          description: "Newest first. Returns `{ data, hasMore, nextCursor }`; pass `nextCursor` as `cursor` for the next page.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "status", in: "query", required: false, schema: { type: "string", enum: ["lead", "trialing", "active", "past_due", "canceled", "refunded"] } },
            { name: "affiliateId", in: "query", required: false, schema: { type: "string" } },
            { name: "q", in: "query", required: false, schema: { type: "string", maxLength: 100 }, description: "Customers whose external id starts with this text (case-insensitive)." },
            { name: "createdAfter", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (inclusive)." },
            { name: "createdBefore", in: "query", required: false, schema: { type: "string" }, description: "Millisecond timestamp or ISO-8601 date (exclusive)." },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500 } },
            { name: "cursor", in: "query", required: false, schema: { type: "string" } },
          ],
          responses: { "200": { description: "A page of results" }, "400": { description: "`validation_failed` (bad filter, limit or cursor)" } },
        },
      },
      "/v1/conversions/{id}/refund": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "recordRefund",
          summary: "Process a partial or full refund with proportional pending/payable clawback",
          description:
            "Manual reversal. `reason` (3–500 characters) is required: it is stored in the ledger memo and audit log and shown to the partner on their adjustment notice. A partial refund also needs a refund id (`Idempotency-Key` header, `externalRefundId` or `idempotencyKey`) so a retry is applied once; full refunds don't. Billing-provider refunds arrive through connectors or `/v1/refunds` instead.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:write"] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string" }, description: "Repeat-safe refund (falls back to `externalRefundId`)." },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/RefundIngestRequest" },
                example: { refundAmountMinor: 4950, reason: "Customer refunded half of the order", externalRefundId: "re_3Pq…" },
              },
            },
          },
          responses: {
            "200": { description: "Proportional clawback posted to ProgramLedgerDO" },
            "400": { description: "`validation_failed` (`reason` must be 3–500 characters)", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "403": { description: "`forbidden_program_scope`" },
            "404": { description: "`not_found`" },
          },
        },
      },
      "/v1/customers/merge": {
        post: {
          tags: ["Conversions & Refunds"],
          operationId: "mergeCustomerIdentities",
          summary: "Merge anonymous lead/trial identity into canonical billing customer ID via `customer_aliases`",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["conversions:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["programId", "fromExternalId", "toExternalId"],
                  properties: {
                    programId: { type: "string" },
                    fromExternalId: { type: "string", description: "The id used at signup (e.g. your auth user id)." },
                    toExternalId: { type: "string", description: "The billing customer id that pays (e.g. Stripe cus_…)." },
                    stripeCustomerId: { type: ["string", "null"] },
                    buyerEmail: { type: ["string", "null"] },
                  },
                },
                example: { programId: "prg_flagship", fromExternalId: "usr_8841", toExternalId: "cus_stripe_8841" },
              },
            },
          },
          responses: {
            "200": { description: "`{ merged: true, canonicalCustomerId }`: alias linked and historical attribution preserved" },
            "400": { description: "`validation_failed` / `invalid_merge_ids` (the two ids must differ)", content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } } },
            "404": { description: "`program_not_found` / `customer_not_found` (neither id is known in this program)" },
          },
        },
      },
      "/v1/ledger/entries": {
        get: {
          tags: ["Ledger & Payouts"],
          operationId: "listLedgerEntries",
          summary: "Inspect immutable double-entry ledger journal lines (`SUM(debits) === SUM(credits)`)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["ledger:read"] }],
          parameters: [
            { name: "programId", in: "query", required: false, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 1000, default: 200 } },
          ],
          responses: { "200": { description: "Newest journal lines first: `{ data, hasMore }`" } },
        },
      },
      "/v1/payout-batches": {
        post: {
          tags: ["Ledger & Payouts"],
          operationId: "executePayoutBatch",
          summary: "Settle payable balances (applying 24% IRS backup withholding when W-9/W-8BEN is unverified)",
          description:
            "Send `{ \"programId\": \"...\", \"dryRun\": true }` first to preview the partner count and total without locking or sending anything, then repeat without `dryRun` (with an `Idempotency-Key` header) to execute. Agents should show the preview to a person before executing.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["payouts:execute"] }],
          parameters: [{ name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 128 } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["programId"],
                  properties: {
                    programId: { type: "string" },
                    dryRun: { type: "boolean", description: "Preview only: nothing is locked, written or sent." },
                    affiliateIds: {
                      type: "array",
                      items: { type: "string" },
                      maxItems: 1000,
                      description: "Optional: pay only these partners (1–1000 ids). Everyone else keeps their balance for a later run.",
                    },
                    excludeAffiliateIds: {
                      type: "array",
                      items: { type: "string" },
                      maxItems: 1000,
                      description: "Optional: pay everyone eligible except these partners (they keep their balance for a later run). Not combinable with affiliateIds.",
                    },
                    requireUpfrontFunding: { type: "boolean" },
                  },
                },
              },
            },
          },
          responses: {
            "200": {
              description:
                "Dry-run preview: `{ dryRun, programId, currency, affiliateCount, totalAmountMinor, minPayoutMinor, partners: [{ affiliateId, payableMinor }], heldCount, heldAmountMinor, held: [{ affiliateId, payableMinor, reasons }] }`. `partners` are the ones this run would pay (send them back as `affiliateIds` to pay exactly these); `held` have a balance but can't be paid yet, with the reasons",
            },
            "201": { description: "Payout batch settled or queued for consolidated rail funding" },
            "400": { description: "`no_eligible_payables` or `validation_failed`" },
            "409": { description: "A request with the same Idempotency-Key is still in progress" },
          },
        },
      },
      "/v1/webhooks": {
        get: {
          tags: ["Webhooks & S2S Postbacks"],
          operationId: "listWebhooks",
          summary: "List outbound HMAC-signed webhook endpoints",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:read"] }],
          responses: { "200": { description: "Subscribed webhook endpoints" } },
        },
        post: {
          tags: ["Webhooks & S2S Postbacks"],
          operationId: "createWebhook",
          summary: "Register an HTTPS webhook endpoint (validated against SSRF & private IP ranges)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["url"],
                  properties: {
                    url: { type: "string", format: "uri", description: "Public https URL." },
                    programId: { type: "string", description: "Only this program's events (all programs when omitted)." },
                    subscribedEvents: { type: "array", items: { type: "string" }, default: ["*"], examples: [["conversion.created", "commission.approved"]] },
                    signatureFormat: { type: "string", enum: ["openfiliate_v1", "standard_webhooks"], default: "openfiliate_v1" },
                  },
                },
              },
            },
          },
          responses: {
            "201": { description: "`{ id, url, signingSecret, signatureFormat, subscribedEvents }` (the `of_whsec_...` secret, or `whsec_...` for the Standard Webhooks format, is shown once)" },
            "400": { description: "`unsafe_webhook_url`" },
            "403": { description: "`forbidden_program_scope`" },
            "404": { description: "`program_not_found`" },
          },
        },
      },
      "/v1/webhooks/{id}/rotate-secret": {
        post: {
          tags: ["Webhooks & S2S Postbacks"],
          operationId: "rotateWebhookSecret",
          summary: "Zero-downtime dual-secret webhook rotation (with a configurable grace window)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            required: false,
            content: {
              "application/json": {
                schema: { type: "object", properties: { gracePeriodHours: { type: "integer", minimum: 0, maximum: 168, default: 24, description: "How long the old secret keeps working." } } },
              },
            },
          },
          responses: {
            "200": { description: "New primary secret issued while previous secret stays active during grace period" },
            "403": { description: "`forbidden_program_scope` / `env_mode_mismatch`" },
            "404": { description: "`not_found`" },
          },
        },
      },
      "/v1/webhooks/{id}/resume": {
        post: {
          tags: ["Webhooks & S2S Postbacks"],
          operationId: "resumeWebhook",
          summary: "Turn an endpoint paused after repeated failures (`paused_failing`) back on; the failure count restarts",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Endpoint active again" }, "404": { description: "Unknown endpoint in this environment" } },
        },
      },
      "/v1/imports/competitor": {
        post: {
          tags: ["Programs"],
          operationId: "importFromCompetitor",
          summary:
            "Import partners (and optionally customers) from Rewardful, Tolt, FirstPromoter, Dub, Tapfiliate or CSV. `dryRun: true` previews what would be created or skipped; re-running never duplicates partners",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          responses: {
            "200": { description: "Dry-run preview (`willCreate`, `alreadyImported`, `skippedRows`, `couponConflicts`, `warnings`)" },
            "201": { description: "Imported (`importedAffiliates`, `alreadyImported`, `importedCoupons`, `importedCustomers`, `warnings`)" },
            "400": { description: "Missing program or partner list" },
          },
        },
      },
      "/v1/imports": {
        get: {
          tags: ["Programs"],
          operationId: "listPlatformImports",
          summary: "Recent imports from another affiliate platform (newest first, up to 20)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:read"] }],
          parameters: [{ name: "programId", in: "query", required: false, schema: { type: "string" } }],
          responses: { "200": { description: "`{ data: PlatformImport[] }` (status, phase, counts; never the key)" } },
        },
        post: {
          tags: ["Programs"],
          operationId: "startPlatformImport",
          summary:
            "Import partners, referral codes, promo codes, referred customers and commission history from Rewardful, Tolt, FirstPromoter, PartnerStack, Dub, Tapfiliate or Partnero with that platform's API key. `dryRun: true` previews counts, sample rows and the status mapping without storing anything; otherwise a resumable background job starts",
          description:
            "The key is used only to read, kept encrypted while the job runs and deleted when it completes, fails or is cancelled. Re-running never duplicates anything (every row is keyed by its source id). Partners are matched by email; referral and promo codes are kept when free, otherwise reported as conflicts. Paid commissions are recorded as history and never paid again; `options.unpaidApprovedAs: \"payable\"` (needs `payouts:execute`) makes unpaid approved ones payable, only when the source states their currency and it is the program's, and only in one program of the workspace; the rest stay history and `counts.commissions.historyReasons` says why (the dry run's `commissionTreatment` shows it first). No partner email is sent unless `options.notifyPartners: true`; invitations count against the workspace's daily automation email limit and stop there (`counts.invitesNotSent`).",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["source", "apiKey", "programId"],
                  properties: {
                    source: { type: "string", enum: ["rewardful", "tolt", "firstpromoter", "partnerstack", "dub", "tapfiliate", "partnero"] },
                    apiKey: { type: "string", description: "Read-only key where the platform offers one. PartnerStack: `public_key:secret_key`." },
                    accountId: { type: "string", description: "FirstPromoter only: the Account-ID shown next to the key" },
                    programId: { type: "string" },
                    dryRun: { type: "boolean" },
                    options: {
                      type: "object",
                      properties: {
                        sourceProgramId: { type: "string", description: "Import only this campaign / program of the other platform" },
                        unpaidApprovedAs: { type: "string", enum: ["history", "payable"], default: "history" },
                        notifyPartners: { type: "boolean", default: false, description: "Email newly created partners an invitation when the import finishes" },
                      },
                    },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Dry-run preview (`entities`, `samples`, `mapping`, `sourcePrograms`, `warnings`)" },
            "202": { description: "`{ data: PlatformImport }` the queued job" },
            "400": { description: "`validation_failed` (field errors) / `source_auth_failed` (the platform rejected the key)" },
            "403": { description: "`forbidden_insufficient_role` (payable needs payouts:execute) / `forbidden_program_scope`" },
            "404": { description: "`program_not_found`" },
            "409": { description: "`import_in_progress` (one import per program at a time)" },
            "429": { description: "`source_rate_limited` (preview only; jobs wait automatically)" },
            "502": { description: "`source_unavailable`" },
          },
        },
      },
      "/v1/imports/{id}": {
        get: {
          tags: ["Programs"],
          operationId: "getPlatformImport",
          summary: "Import progress, counts and the error / conflict report (`?format=csv` downloads the report)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:read"] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["json", "csv"] } },
          ],
          responses: { "200": { description: "`{ data: PlatformImport }` with `errors` (CSV with `format=csv`)" }, "404": { description: "`import_not_found`" } },
        },
      },
      "/v1/imports/{id}/cancel": {
        post: {
          tags: ["Programs"],
          operationId: "cancelPlatformImport",
          summary: "Stop an import and delete its stored key (rows already imported stay)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "`{ data: PlatformImport }` with `status: \"cancelled\"`" }, "404": { description: "`import_not_found`" }, "409": { description: "`import_not_running`" } },
        },
      },
      "/portal/api/auth/magic-link/request": {
        post: {
          tags: ["Partner Portal"],
          operationId: "requestPortalMagicLink",
          security: [],
          summary: "Email a partner a single-use 15-minute sign-in link (always answers the same way, so it never reveals whether an account exists)",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["email"],
                  properties: {
                    email: { type: "string", format: "email" },
                    programId: { type: "string", description: "Program ID (`prg_…`), the canonical identifier" },
                    programSlug: { type: "string", deprecated: true, description: "Deprecated: send `programId`. Resolved inside this workspace only" },
                    returnTo: { type: "string", description: "Same-origin path to open after sign-in" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Neutral confirmation (`If an account exists for that email, we sent a sign-in link.`)" },
            "400": { description: "Not a valid email address" },
            "415": { description: "Content-Type must be application/json" },
            "429": { description: "Too many requests from this network" },
          },
        },
      },
      "/portal/api/auth/magic-link/consume": {
        post: {
          tags: ["Partner Portal"],
          operationId: "consumePortalMagicLink",
          security: [],
          summary: "Use a sign-in link token (from the link's URL fragment) once; sets the same partner session as a password sign-in",
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["token"], properties: { token: { type: "string" } } } } },
          },
          responses: {
            "200": { description: "Signed in; portal session cookie set. `passwordRemoved: true` when the account had a password that somebody set before this address was ever confirmed: it no longer works" },
            "400": { description: "Link invalid, expired or already used" },
            "415": { description: "Content-Type must be application/json" },
            "429": { description: "Too many sign-in attempts" },
          },
        },
      },
      "/portal/api/sso/exchange": {
        post: {
          tags: ["Partner Portal"],
          operationId: "exchangePortalSsoTicket",
          security: [],
          summary: "Exchange a single-use 5-minute embedded Portal SSO ticket for a 7-day `portal_session` token",
          responses: { "200": { description: "Single-use ticket consumed and `portal_session` JWT returned" } },
        },
      },
      "/v1/programs/{id}/contracts": {
        get: {
          tags: ["Programs"],
          operationId: "listProgramContracts",
          summary: "List custom partner contracts and versioned e-signature counts for a program",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:read"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Versioned custom partner agreements" } },
        },
        post: {
          tags: ["Programs"],
          operationId: "publishProgramContract",
          summary: "Publish or version a custom partner contract scoped to program, VIP group, or individual affiliate (Enterprise / Self-Hosted)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
          responses: {
            "201": { description: "Partner contract created with SHA-256 content digest" },
            "403": { description: "Plan upgrade required (`enterprise`)" },
          },
        },
      },
      "/v1/programs/{id}/contracts/{contractId}": {
        delete: {
          tags: ["Programs"],
          operationId: "archiveProgramContract",
          summary: "Archive an active custom partner contract",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["affiliates:write"] }],
          parameters: [
            { name: "id", in: "path", required: true, schema: { type: "string" } },
            { name: "contractId", in: "path", required: true, schema: { type: "string" } },
          ],
          responses: { "200": { description: "Contract archived" } },
        },
      },
      "/v1/audit-logs/export": {
        get: {
          tags: ["Ledger & Payouts"],
          operationId: "exportSecurityAuditLogs",
          summary: "Export tamper-evident SHA-256 + HMAC signed security audit logs in CSV, SIEM NDJSON, or JSON (Enterprise / Self-Hosted)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["developers:write"] }],
          parameters: [
            { name: "format", in: "query", required: false, schema: { type: "string", enum: ["csv", "ndjson", "json"] } },
            { name: "actorType", in: "query", required: false, schema: { type: "string" } },
            { name: "action", in: "query", required: false, schema: { type: "string" } },
            { name: "limit", in: "query", required: false, schema: { type: "integer", maximum: 5000 } },
          ],
          responses: {
            "200": { description: "Signed audit stream with `X-OpenFiliate-Audit-SHA256` and `X-OpenFiliate-Audit-Signature` headers" },
            "403": { description: "Plan upgrade required (`enterprise`)" },
          },
        },
      },
      "/portal/api/contracts": {
        get: {
          tags: ["Partner Portal"],
          operationId: "listPortalPartnerContracts",
          security: [{ PortalSession: [] }],
          summary: "List active partner contracts applicable to the authenticated affiliate",
          responses: { "200": { description: "Active agreements and partner acceptance timestamps" } },
        },
      },
      "/portal/api/contracts/{contractId}/accept": {
        post: {
          tags: ["Partner Portal"],
          operationId: "acceptPortalPartnerContract",
          security: [{ PortalSession: [] }],
          summary: "E-sign and accept an active partner contract with SHA-256 digest & IP-hash audit trail",
          parameters: [{ name: "contractId", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Contract e-signature recorded" } },
        },
      },
      "/v1/mcp": {
        post: {
          tags: ["OAuth 2.1 & Remote MCP"],
          operationId: "invokeMcpJsonRpc",
          summary: "Streamable HTTP Model Context Protocol (MCP) JSON-RPC 2.0 endpoint (29 tools)",
          description:
            "Speaks MCP 2026-07-28 (stateless: every request carries `params._meta[\"io.modelcontextprotocol/protocolVersion\"]` and `clientCapabilities`, with matching `MCP-Protocol-Version`, `Mcp-Method` and `Mcp-Name` headers; start with `server/discover`) and, after an `initialize` handshake, 2025-11-25 / 2025-06-18 / 2025-03-26 / 2024-11-05. Each JSON-RPC item is checked on its own: `tools/list` shows only the tools the credential may call, and a `tools/call` needs that tool's permission (e.g. `send_partner_message` needs `affiliates:write`). A tool that runs and fails returns `isError: true` with `structuredContent.error = { code, message, retryable, nextStep }`. A missing permission is answered with 403 and `WWW-Authenticate: Bearer error=\"insufficient_scope\", scope=\"<permission>\"` so OAuth clients can ask for it.",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: ["programs:read"] }],
          responses: {
            "200": { description: "JSON-RPC 2.0 response with strict per-tool RBAC enforcement (2026-07-28 results add `resultType`, `_meta[\"io.modelcontextprotocol/serverInfo\"]` and, on list/read results, `ttlMs` + `cacheScope`)" },
            "400": { description: "2026-07-28 request rejected before it ran: `-32020` headers don't match the body, `-32022` unsupported version (`error.data.supported` lists the versions), `-32602` missing `_meta` fields" },
            "403": { description: "The credential lacks the permission this call needs: JSON-RPC error -32003 (2026-07-28: -31003) with `error.data.requiredScope`, plus a step-up `WWW-Authenticate` challenge" },
            "404": { description: "2026-07-28: the method does not exist in that revision (`-32601`), e.g. `ping`" },
          },
        },
        get: {
          tags: ["OAuth 2.1 & Remote MCP"],
          operationId: "openMcpEventStream",
          summary: "Open the server-to-client event stream of the Streamable HTTP transport (`Accept: text/event-stream`)",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: [] }],
          responses: { "200": { description: "`text/event-stream`" }, "401": { description: "Missing or invalid key/token (with a `WWW-Authenticate` challenge)" } },
        },
        delete: {
          tags: ["OAuth 2.1 & Remote MCP"],
          operationId: "closeMcpSession",
          summary: "End the MCP session named in `Mcp-Session-Id`",
          security: [{ SecretApiKey: [] }, { OAuth2PKCE: [] }],
          responses: { "200": { description: "`{ terminated: true, sessionId }`" }, "401": { description: "Missing or invalid key/token" } },
        },
      },
      "/v1": {
        get: {
          tags: ["Developers"],
          operationId: "getApiRoot",
          summary: "API root: where the OpenAPI document, docs, MCP servers and auth metadata are",
          description: "Public. The same links are in RFC 8631 `Link` headers (`service-desc`, `service-doc`, `describedby`, `status`, `api-catalog`).",
          security: [],
          responses: {
            "200": {
              description: "Links",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: { object: { type: "string", const: "api_root" }, name: { type: "string" }, version: { type: "string" }, authentication: { type: "string" }, conventions: { type: "string" }, links: { type: "object", additionalProperties: { type: "string" } } },
                    required: ["object", "links"],
                  },
                },
              },
            },
          },
        },
      },
      "/v1/mcp/server-card": {
        get: {
          tags: ["OAuth 2.1 & Remote MCP"],
          operationId: "getMcpServerCard",
          summary: "MCP Server Card (SEP-2127) for the brand MCP server: identity, transport and protocol versions",
          description:
            "Public, `application/mcp-server-card+json`. Lists no tools (they are listed at runtime). The partner server's card is at `/portal/mcp/server-card`; `/.well-known/ai-catalog.json` lists both.",
          security: [],
          responses: { "200": { description: "Server card" } },
        },
      },
      "/portal/mcp": {
        post: {
          tags: ["Partner Portal"],
          operationId: "invokePartnerMcpJsonRpc",
          summary: "Partner MCP server (Streamable HTTP JSON-RPC 2.0): an AI assistant acting as the partner (13 tools)",
          description:
            "For affiliates and creators, never the brand: only partner sessions are accepted (OAuth grants with `portal:read` / `portal:write`, or a token from POST /portal/api/mcp-token on self-hosted installs); brand API keys and brand tokens get 401. Tools: get_my_earnings, list_my_programs, list_my_links, get_link_stats, list_my_commissions, list_my_payouts, list_resources, list_briefs, list_messages (read); create_link, apply_to_brief, reply_to_message, request_payout (write, `confirm: true` for payouts). Each tool runs the matching `/portal/api/*` route with the same rules, so a connected assistant can never change payout details, tax, two-factor sign-in, the team or the account. A read-only grant calling a write tool gets 403 with `WWW-Authenticate: Bearer error=\"insufficient_scope\"`. Discovery: `/.well-known/oauth-protected-resource/portal/mcp`.",
          security: [{ PortalSession: [] }],
          responses: {
            "200": { description: "JSON-RPC 2.0 response; failed tools return `isError: true` with `structuredContent.error = { code, message, retryable, nextStep }`" },
            "401": { description: "Missing, invalid or brand credential (with a `WWW-Authenticate` challenge naming the partner resource)" },
            "403": { description: "Brand preview session, or a read-only grant calling a write tool (`insufficient_scope`)" },
          },
        },
      },
      ...(opts?.oauth
        ? {
            "/.well-known/oauth-authorization-server": {
              get: {
                tags: ["OAuth 2.1 & Remote MCP"],
                operationId: "getOAuthMetadata",
                summary: "RFC 8414 OAuth 2.1 Authorization Server Metadata",
                responses: { "200": { description: "OAuth 2.1 + PKCE S256 metadata" } },
              },
            },
          }
        : {}),
    },
  };
  mergeOperations(spec);
  withRateLimitResponses(spec);
  withResourceResponseSchemas(spec, { inferred: !opts?.skipInferredResponses });
  return opts?.oauth ? spec : withoutOAuth(spec);
}

/** Adds the compact operation definitions (hand-written entries above win) and their schemas. */
function mergeOperations(spec: Record<string, unknown>): void {
  const paths = spec.paths as Record<string, Record<string, unknown>>;
  for (const def of [...OPENAPI_OPERATIONS, ...PORTAL_OPERATIONS]) {
    const item = (paths[def.path] ??= {});
    if (!item[def.method]) item[def.method] = buildOperation(def);
  }
  const components = spec.components as { schemas: Record<string, unknown> };
  components.schemas = { ...OPERATION_COMPONENT_SCHEMAS, ...PORTAL_COMPONENT_SCHEMAS, ...components.schemas };
}

/**
 * Every operation can be rate limited. Document the 429 reply once and the headers agents use to
 * pace themselves (IETF RateLimit fields + Retry-After), then reference it from each operation.
 */
function withRateLimitResponses(spec: Record<string, unknown>): void {
  const components = (spec.components ??= {}) as Record<string, Record<string, unknown>>;
  components.headers = {
    ...(components.headers ?? {}),
    RateLimitPolicy: {
      description: 'Quota policy for this request, e.g. `"api_mutation";q=180;w=60` (requests per 60-second window).',
      schema: { type: "string" },
    },
    RateLimit: {
      description: 'Available quota (`a`) and the seconds it applies for (`w`), e.g. `"api_mutation";a=12;w=31` (draft-ietf-httpapi-ratelimit-headers-12; `r`/`t` repeat them for older clients).',
      schema: { type: "string" },
    },
    RetryAfter: { description: "Seconds to wait before retrying.", schema: { type: "integer", minimum: 0 } },
  };
  components.responses = {
    ...(components.responses ?? {}),
    TooManyRequests: {
      description: "Rate limited. Wait for `Retry-After` seconds, then retry the same request.",
      headers: {
        "RateLimit-Policy": { $ref: "#/components/headers/RateLimitPolicy" },
        RateLimit: { $ref: "#/components/headers/RateLimit" },
        "Retry-After": { $ref: "#/components/headers/RetryAfter" },
      },
      content: { "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } } },
    },
  };
  const methods = new Set(["get", "post", "put", "patch", "delete"]);
  for (const pathItem of Object.values((spec.paths ?? {}) as Record<string, Record<string, { responses?: Record<string, unknown> }>>)) {
    for (const [method, op] of Object.entries(pathItem)) {
      if (!methods.has(method) || !op?.responses || op.responses["429"]) continue;
      op.responses["429"] = { $ref: "#/components/responses/TooManyRequests" };
    }
  }
}

/** Drops the OAuth scheme and every `{ OAuth2PKCE: [...] }` requirement for hosts without OAuth. */
function withoutOAuth(spec: Record<string, unknown>): Record<string, unknown> {
  const components = spec.components as { securitySchemes?: Record<string, unknown> } | undefined;
  if (components?.securitySchemes) delete components.securitySchemes.OAuth2PKCE;
  for (const pathItem of Object.values((spec.paths ?? {}) as Record<string, Record<string, { security?: unknown[] }>>)) {
    for (const op of Object.values(pathItem)) {
      if (Array.isArray(op?.security)) {
        op.security = op.security.filter((req) => !(req && typeof req === "object" && "OAuth2PKCE" in req));
      }
    }
  }
  return spec;
}
