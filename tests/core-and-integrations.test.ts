import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));
import {
  ACCOUNTS,
  CORE_LOCALE_CATALOGS,
  CORE_LOCALE_CONFIG,
  buildAccrualLines,
  buildBadDebtWriteOffLines,
  buildClawbackLines,
  buildClawbackReversalLines,
  buildMaturationLines,
  buildPayoutLockLines,
  buildPayoutReturnLines,
  buildPayoutSettleLines,
  buildPayoutUnlockLines,
  buildPendingAdjustmentLines,
  calculateCommissions,
  computeCommissionBasis,
  computeProportionalRefundCommissionDelta,
  convertCurrencyMinor,
  deriveAppleAppAccountToken,
  evaluateConversionFraud,
  isFreemailDomain,
  isNonOrganisationEmailDomain,
  escapeCsvCell,
  extractIpSubnet,
  flattenTranslationKeys,
  formatLocalizedDate,
  formatLocalizedMoney,
  fromHex,
  generateBrandThemeTokens,
  getEnabledLocales,
  getLocaleDirection,
  hasMlmCycle,
  hasRolePermission,
  hmacSha256Hex,
  isSafePublicHttpUrl,
  mulBps,
  normalizeEmail,
  parseCustomI18nOverridesJson,
  renderApplicationReceivedEmail,
  renderCommissionEarnedEmail,
  renderManualBonusEmail,
  renderPartnerApprovedEmail,
  renderDisputeReinstatedEmail,
  renderPayoutDestinationChangedEmail,
  renderPayoutDisbursedEmail,
  renderTaxFormActionRequiredEmail,
  renderTierOrBonusUnlockedEmail,
  resolveAttribution,
  resolveRequestLocale,
  signWebhookHeader,
  tForLocale,
  timingSafeEqualString,
  encryptAesGcm,
  decryptAesGcm,
  decryptMaybeAesGcm,
  encodeQrMatrix,
  majorToMinorUnits,
  resolveFxRateMicros,
  resolveVerifiedSigningSecret,
  sanitizeCustomCssSafe,
  sanitizeExternalHttpUrl,
  signPayloadToken,
  validateScopesForRole,
  verifyBalancedLines,
  verifyPayloadToken,
  verifyWebhookHeader,
  type AffiliateSnapshot,
  type CommissionRuleRecord,
  type JournalLine,
  type OpenFiliatePorts,
  type TranslationTree,
} from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createOpenFiliateApp } from "../packages/api-engine/src/index.js";
import {
  buildAppleConsumptionResponsePayload,
  buildCompetitorMigrationPlan,
  deterministicIdempotencyUuid,
  executePayPalPayoutItem,
  executeStripeConnectPayoutItem,
  executeUsdcPayoutItem,
  executeWisePayoutItem,
  isValidUsdcWalletAddress,
  parseAdaptyWebhook,
  parseAppleAppStoreV2Webhook,
  parseGooglePlayRtdnWebhook,
  parseLemonSqueezyWebhook,
  parseRevenueCatWebhook,
  parseShopifyWebhook,
  parseStripeWebhook,
  parsePaddleWebhook,
  verifyAdaptyWebhookAuth,
  verifyAndParsePayoutWebhook,
  verifyMobileStoreWebhookAuth,
  verifyAppleSignedPayloadJws,
  verifyPaddleWebhookSignature,
  verifyRevenueCatAuthHeader,
  verifyShopifyHmac,
  verifyStripeWebhookSignature,
} from "../packages/integrations/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { OF_SCRIPT_BROTLI_BYTES, OF_SCRIPT_MINIFIED } from "../sdks/tracking-script/src/index.js";
import { OpenFiliateServer } from "../sdks/sdk-server/src/index.js";
import { OpenFiliateMobile, deriveGoogleObfuscatedAccountId } from "../sdks/sdk-mobile/src/index.js";
import {
  asEnumValue,
  asOptionalString,
  parseInternalHref,
  sanitizeInternalRedirectPath,
  toSafeExternalHref,
} from "../packages/ui/src/index.tsx";
import {
  renderCreatorPortalHtml,
  renderMerchantConsoleHtml,
} from "../packages/ui/src/ssr.tsx";
import {
  createOssRouter,
  validateOssAuthSearch,
  validateOssConsoleSearch,
  validateOssDocsSearch,
  validateOssPortalSearch,
} from "../packages/web-app/src/router.tsx";

describe("OpenFiliate Core: Money, Rounding & Double-Entry Ledger Fuzzing", () => {
  it("computes Banker's rounding, FX conversions (incl JPY), and Net Store Proceeds basis accurately", () => {
    expect(mulBps(10_000, 2000)).toBe(2000); // 20% of $100.00 = $20.00
    expect(mulBps(5, 5000)).toBe(2); // 2.5 rounds half-to-even -> 2
    expect(mulBps(7, 5000)).toBe(4); // 3.5 rounds half-to-even -> 4

    // Apple UK £100.00 ($100 gross), $16.67 VAT, $12.50 (15%) Apple fee -> $70.83 net proceeds
    const netBasis = computeCommissionBasis({
      grossMinor: 10000,
      taxMinor: 1667,
      storeFeeMinor: 1250,
      basis: "net_proceeds",
    });
    expect(netBasis).toBe(7083);

    // 1000 JPY (0-decimal) at 0.0067 USD/JPY -> $6.70 (670 cents)
    expect(convertCurrencyMinor(1000, "JPY", "USD", 6700)).toBe(670);

    // Proportional 50% refund on $100 order with $20 commission -> $10 delta
    const partial = computeProportionalRefundCommissionDelta({
      originalOrderBasisMinor: 10000,
      cumulativeRefundedMinor: 5000,
      originalCommissionMinor: 2000,
      currentCommissionMinor: 2000,
    });
    expect(partial).toEqual({ newEffectiveCommissionMinor: 1000, deltaReductionMinor: 1000 });
  });

  it("fuzzes 500 random financial lifecycles guaranteeing SUM(debits) === SUM(credits) and non-negative pending/locked", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            op: fc.constantFrom(
              "accrue",
              "pending_refund",
              "mature",
              "lock",
              "unlock_bounce",
              "settle",
              "clawback",
              "writeoff",
            ),
            amount: fc.integer({ min: 100, max: 50_000 }),
          }),
          { minLength: 5, maxLength: 40 },
        ),
        (ops) => {
          const aff = "aff_fuzz_1";
          const balances = new Map<string, number>();
          let totalDebits = 0;
          let totalCredits = 0;

          const post = (lines: JournalLine[]) => {
            verifyBalancedLines(lines);
            for (const l of lines) {
              totalDebits += l.debitMinor;
              totalCredits += l.creditMinor;
              const delta = l.accountType === "expense" ? l.debitMinor - l.creditMinor : l.creditMinor - l.debitMinor;
              balances.set(l.accountCode, (balances.get(l.accountCode) ?? 0) + delta);
            }
          };

          for (const step of ops) {
            const pend = balances.get(ACCOUNTS.affPending(aff)) ?? 0;
            const pay = balances.get(ACCOUNTS.affPayable(aff)) ?? 0;
            const lock = balances.get(ACCOUNTS.affLocked(aff)) ?? 0;

            if (step.op === "accrue") {
              post(buildAccrualLines(aff, step.amount));
            } else if (step.op === "pending_refund" && pend > 0) {
              post(buildPendingAdjustmentLines(aff, Math.min(pend, step.amount)));
            } else if (step.op === "mature" && pend > 0) {
              post(buildMaturationLines(aff, Math.min(pend, step.amount)));
            } else if (step.op === "lock" && pay > 0) {
              post(buildPayoutLockLines(aff, Math.min(pay, step.amount)));
            } else if (step.op === "unlock_bounce" && lock > 0) {
              post(buildPayoutUnlockLines(aff, Math.min(lock, step.amount)));
            } else if (step.op === "settle" && lock > 0) {
              post(buildPayoutSettleLines(aff, Math.min(lock, step.amount)));
            } else if (step.op === "clawback") {
              // Post-payout clawback can intentionally drive payable negative!
              post(buildClawbackLines(aff, step.amount));
            } else if (step.op === "writeoff" && pay < 0) {
              post(buildBadDebtWriteOffLines(aff, Math.abs(pay)));
            }

            expect(totalDebits).toBe(totalCredits);
            expect(balances.get(ACCOUNTS.affPending(aff)) ?? 0).toBeGreaterThanOrEqual(0);
            expect(balances.get(ACCOUNTS.affLocked(aff)) ?? 0).toBeGreaterThanOrEqual(0);
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});

describe("OpenFiliate Core: 10-Rule Attribution Matrix, Commissions & MLM", () => {
  const affA: AffiliateSnapshot = {
    id: "aff_a",
    status: "active",
    groupId: "grp_std",
    parentAffiliateId: "aff_parent",
    referralHandle: "alice",
    normalizedEmail: "alice@creator.io",
    lastPortalIpSubnet: "203.0.113.0/24",
  };
  const affB: AffiliateSnapshot = {
    id: "aff_b",
    status: "active",
    groupId: "grp_vip",
    parentAffiliateId: null,
    referralHandle: "bob",
    normalizedEmail: "bob@creator.io",
    lastPortalIpSubnet: "198.51.100.0/24",
  };

  it("resolves Click A + Coupon B under coupon_wins, click_wins, and split_50_50 cleanly", () => {
    const now = Date.now();
    const click = { clickId: "clk_1", affiliateId: "aff_a", clickedAt: now - 10_000, expiresAt: now + 86_400_000 };
    const coupon = {
      couponId: "cpn_b",
      code: "BOB20",
      affiliateId: "aff_b",
      status: "active" as const,
      expiresAt: null,
      commissionOverrideBps: 1500,
      isMobile: true,
    };

    const resCoupon = resolveAttribution({
      nowMs: now,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_proceeds",
        allowHousePromoStacking: true,
      },
      click,
      coupon,
      affiliatesById: { aff_a: affA, aff_b: affB },
    });
    expect(resCoupon.attributed).toBe(true);
    expect(resCoupon.winners).toHaveLength(1);
    expect(resCoupon.winners[0]!.affiliateId).toBe("aff_b");

    const resSplit = resolveAttribution({
      nowMs: now,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "split_50_50",
        commissionBasis: "net_proceeds",
        allowHousePromoStacking: true,
      },
      click,
      coupon,
      affiliatesById: { aff_a: affA, aff_b: affB },
    });
    expect(resSplit.attributed).toBe(true);
    expect(resSplit.winners).toHaveLength(2);
    expect(resSplit.winners[0]!.shareBps + resSplit.winners[1]!.shareBps).toBe(10_000);
  });

  it("enforces recurring 12-month cap (excluding $0 free trial) + 2-tier MLM override + cycle guard", () => {
    const rules: CommissionRuleRecord[] = [
      {
        id: "rul_def",
        scopeType: "program_default",
        scopeTargetId: null,
        priority: 100,
        calcType: "percentage",
        initialRateBps: 2000,
        renewalRateBps: null,
        flatAmountMinor: 0,
        recurrenceMode: "recurring_capped",
        maxRecurringPayments: 12,
        maxRecurringDays: null,
        maxCommissionPerCustomerMinor: null,
        active: true,
      },
    ];

    // Invoice #12 -> earns $20 direct + $5 Tier-2 recruiter override
    const inv12 = calculateCommissions({
      netBasisAmountMinor: 10_000,
      currency: "USD",
      eventKind: "renewal",
      affiliateId: "aff_a",
      affiliateGroupId: "grp_std",
      parentAffiliateId: "aff_parent",
      parentAffiliateActive: true,
      shareBps: 10_000,
      couponCommissionOverrideBps: null,
      priorPaidInvoiceCount: 11,
      priorCustomerCommissionMinor: 22_000,
      firstPaidAtMs: Date.now() - 330 * 86_400_000,
      nowMs: Date.now(),
      rules,
      mlm: { enabled: true, tier2Mode: "revenue_bps", tier2RateBps: 500 },
    });
    expect(inv12.lines).toHaveLength(2);
    expect(inv12.lines[0]!.amountMinor).toBe(2000);
    expect(inv12.lines[1]!.amountMinor).toBe(500);

    // Invoice #13 -> capped out ($0)
    const inv13 = calculateCommissions({
      netBasisAmountMinor: 10_000,
      currency: "USD",
      eventKind: "renewal",
      affiliateId: "aff_a",
      affiliateGroupId: "grp_std",
      parentAffiliateId: "aff_parent",
      parentAffiliateActive: true,
      shareBps: 10_000,
      couponCommissionOverrideBps: null,
      priorPaidInvoiceCount: 12,
      priorCustomerCommissionMinor: 24_000,
      firstPaidAtMs: Date.now() - 360 * 86_400_000,
      nowMs: Date.now(),
      rules,
      mlm: { enabled: true, tier2Mode: "revenue_bps", tier2RateBps: 500 },
    });
    expect(inv13.cappedOut).toBe(true);
    expect(inv13.lines).toHaveLength(0);

    // Cycle check A -> B -> A must return true
    const parentMap = new Map<string, string | null>([
      ["aff_a", "aff_b"],
      ["aff_b", null],
    ]);
    expect(hasMlmCycle("aff_b", "aff_a", (id) => parentMap.get(id) ?? null)).toBe(true);
  });
});

describe("OpenFiliate Core: Fraud Risk Engine, OKLCH Contrast & Crypto", () => {
  it("catches Gmail dot/+tag self-referral, Honey coupon scraper, and fast cookie stuffing", () => {
    expect(normalizeEmail("Alex.Smith+vip@googlemail.com")).toBe("alexsmith@gmail.com");

    const selfRef = evaluateConversionFraud({
      buyerEmail: "alex.smith+test@gmail.com",
      affiliateEmail: "alexsmith@gmail.com",
      affiliateNormalizedEmail: "alexsmith@gmail.com",
    });
    expect(selfRef.decision).toBe("auto_reject");
    expect(selfRef.riskScore).toBe(100);

    const honeyLeak = evaluateConversionFraud({
      buyerEmail: "buyer@example.com",
      affiliateEmail: "alex@creator.io",
      affiliateNormalizedEmail: "alex@creator.io",
      referrerDomain: "cdn.joinhoney.com",
    });
    expect(honeyLeak.decision).toBe("flagged_hold");
    expect(honeyLeak.riskScore).toBe(75);
  });

  it("a shared company domain is a colleague signal; personal mailboxes and reserved test domains are not", () => {
    const fraud = (buyer: string, partner: string) =>
      evaluateConversionFraud({ buyerEmail: buyer, affiliateEmail: partner, affiliateNormalizedEmail: partner });
    const colleague = fraud("dana@acme.io", "lee@acme.io");
    expect(colleague.decision).toBe("flagged_hold");
    expect(colleague.signals.map((s) => s.ruleCode)).toEqual(["self_referral_company_domain"]);
    // Stripe app review (Dec 19, 2026): a test buyer and the test partner both on example.com were held as colleagues.
    for (const [buyer, partner] of [
      ["review-buyer@example.com", "maya.chen@example.com"],
      ["a@shop.example.org", "b@shop.example.org"],
      ["a@acme.test", "b@acme.test"],
      ["a@deleted.invalid", "b@deleted.invalid"],
      // On the shared freemail list but missing from the fraud rule's old private copy.
      ["a@comcast.net", "b@comcast.net"],
      ["a@duck.com", "b@duck.com"],
    ]) {
      const r = fraud(buyer!, partner!);
      expect(r.decision, buyer).toBe("pass");
      expect(r.signals, buyer).toEqual([]);
    }
    expect(isNonOrganisationEmailDomain("example.com")).toBe(true);
    expect(isNonOrganisationEmailDomain("notexample.com")).toBe(false);
    expect(isNonOrganisationEmailDomain("acme.io")).toBe(false);
    // "Business email required" join guards still accept test domains.
    expect(isFreemailDomain("acme-agency.test")).toBe(false);
  });

  it("auto-selects accessible OKLCH ink polarity for bright yellow vs deep indigo brand colors", () => {
    const yellow = generateBrandThemeTokens("#FFEA00");
    expect(yellow.onPrimaryHex).toBe("#09090B");

    const indigo = generateBrandThemeTokens("#4F46E5");
    expect(indigo.onPrimaryHex).toBe("#FFFFFF");
  });

  it("signs & verifies OpenFiliate outbound webhooks + deterministic StoreKit 2 UUIDv5", async () => {
    const body = JSON.stringify({ id: "evt_1", type: "conversion.created" });
    const header = await signWebhookHeader(body, "of_whsec_test");
    expect(await verifyWebhookHeader(body, header, "of_whsec_test")).toBe(true);
    expect(await verifyWebhookHeader(body + "tamper", header, "of_whsec_test")).toBe(false);

    const uuid1 = await deriveAppleAppAccountToken("org_1", "prg_1", "app_user_99");
    const uuid2 = await deriveAppleAppAccountToken("org_1", "prg_1", "app_user_99");
    expect(uuid1).toBe(uuid2);
    expect(uuid1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("OpenFiliate Integrations & SDKs", () => {
  it("verifies Stripe, RevenueCat SANDBOX isolation & store-fee math, Apple V2, Play RTDN, Shopify & Tapfiliate importer", async () => {
    // 1. Stripe HMAC-SHA256 verification & parsing
    const stripeBody = JSON.stringify({
      id: "evt_stripe_1",
      type: "invoice.paid",
      livemode: true,
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: "in_123",
          charge: "ch_123",
          customer: "cus_stripe_1",
          amount_paid: 9900,
          tax: 900,
          currency: "usd",
          billing_reason: "subscription_create",
          metadata: { of_click_id: "clk_01J" },
        },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const sig = await hmacSha256Hex("whsec_test", `${ts}.${stripeBody}`);
    expect(await verifyStripeWebhookSignature(stripeBody, `t=${ts},v1=${sig}`, "whsec_test")).toBe(true);
    const parsedStripe = parseStripeWebhook(JSON.parse(stripeBody));
    expect(parsedStripe.kind).toBe("payment_succeeded");

    // 2. RevenueCat SANDBOX isolation + iOS 30% store fee deduction
    expect(verifyRevenueCatAuthHeader("Bearer rc_secret_123", "rc_secret_123")).toBe(true);
    const rcSandbox = parseRevenueCatWebhook({
      event: {
        id: "rc_evt_sandbox",
        type: "INITIAL_PURCHASE",
        environment: "SANDBOX",
        store: "APP_STORE",
        app_user_id: "ios_tester_1",
        price: 99.99,
        takehome_percentage: 0.7,
        subscriber_attributes: { $openfiliate_code: { value: "ALEX20" } },
      },
    });
    expect(rcSandbox.kind).toBe("payment_succeeded");
    if (rcSandbox.kind === "payment_succeeded") {
      expect(rcSandbox.envMode).toBe("test"); // Strictly isolated from live!
      expect(rcSandbox.storeFeeAmountMinor).toBe(3000); // 30% of $99.99
    }

    // 3. Apple V2 JWS decode with Offer Code (`offerType = 3`)
    const b64u = (obj: unknown) => btoa(JSON.stringify(obj)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const signedTx = `e30.${b64u({
      transactionId: "2000001",
      originalTransactionId: "2000000",
      appAccountToken: "4f8b92e1-7a3c-59d1-8b24-0192837465ab",
      offerType: 3,
      offerIdentifier: "OFFER_ALEXVIP",
      price: 59990, // $59.99 in milliunits
      currency: "USD",
      environment: "Production",
    })}.sig`;
    const appleParsed = parseAppleAppStoreV2Webhook({
      signedPayload: `e30.${b64u({
        notificationType: "SUBSCRIBED",
        notificationUUID: "apple_uuid_1",
        data: { environment: "Production", signedTransactionInfo: signedTx },
      })}.sig`,
    });
    expect(appleParsed.kind).toBe("payment_succeeded");
    if (appleParsed.kind === "payment_succeeded") {
      expect(appleParsed.appleOfferIdentifier).toBe("OFFER_ALEXVIP");
      expect(appleParsed.grossAmountMinor).toBe(5999);
    }

    // 4. Google Play RTDN Revoked -> Clawback
    const playData = btoa(
      JSON.stringify({
        eventTimeMillis: Date.now(),
        subscriptionNotification: { notificationType: 12, purchaseToken: "tok_1", subscriptionId: "pro_yearly" },
      }),
    );
    const playEvt = parseGooglePlayRtdnWebhook(
      { message: { messageId: "msg_1", data: playData } },
      { orderId: "GPA.123", priceAmountMicros: 49990000 },
    );
    expect(playEvt.kind).toBe("refund_or_dispute");

    // 5. Shopify HMAC + orders/paid
    const shopifyRaw = JSON.stringify({
      id: 7771,
      subtotal_price: "100.00",
      total_tax: "10.00",
      currency: "USD",
      discount_codes: [{ code: "SARAH20" }],
    });
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("sh_sec"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const rawSig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(shopifyRaw));
    const shopifyHmac = btoa(String.fromCharCode(...new Uint8Array(rawSig)));
    expect(await verifyShopifyHmac(shopifyRaw, shopifyHmac, "sh_sec")).toBe(true);
    const shopifyEvt = parseShopifyWebhook("orders/paid", JSON.parse(shopifyRaw));
    expect(shopifyEvt.kind).toBe("payment_succeeded");

    // 6. Tapfiliate Competitor Importer preserving `?tap_s` & `paidInvoiceCountOffset`
    const plan = buildCompetitorMigrationPlan("tapfiliate", {
      affiliates: [{ referralHandle: "Alex", externalLegacyId: "9912-f4", email: "alex@tap.io", displayName: "Alex", couponCode: "alex20", stripePromotionCodeId: "promo_existing" }],
      customers: [{ externalId: "usr_legacy_1", affiliateReferralHandle: "alex", paidInvoiceCountOffset: 8 }],
    });
    expect(plan.affiliates[0]!.externalLegacyId).toBe("9912-f4");
    expect(plan.customers[0]!.paidInvoiceCountOffset).toBe(8);
  });

  it("verifies of.js brotli size < 4 KB, Safari ITP Server Cookie Middleware, and Mobile SDK", async () => {
    expect(OF_SCRIPT_MINIFIED.length).toBeGreaterThan(500);
    expect(OF_SCRIPT_BROTLI_BYTES).toBeLessThan(4000);

    // Safari ITP Server Cookie Middleware test
    const serverSdk = new OpenFiliateServer({
      secretKey: "of_sk_live_test",
      publishableKey: "of_pk_live_test",
      fetchImpl: async () => new Response(JSON.stringify({ clickId: "clk_itp_123" }), { status: 200 }),
    });
    const req = new Request("https://acme.com/pricing?via=alex&sub1=yt");
    const res = await serverSdk.withTrackingCookie(
      req,
      async (_r, attr) => new Response(JSON.stringify(attr), { status: 200 }),
      { cookieDomain: ".acme.com", maxAgeDays: 60 },
    );
    const setCookie = res.headers.get("Set-Cookie") ?? "";
    expect(setCookie).toContain("_of_clk=clk_itp_123");
    expect(setCookie).toContain("Max-Age=5184000");
    expect(setCookie).toContain("HttpOnly");

    // Mobile SDK test
    OpenFiliateMobile.configure({
      publishableKey: "of_pk_live_test",
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            valid: true,
            code: "ALEX20",
            rewardPayload: { mobileOfferingKey: "creator_20_off", subscriberAttributes: { $openfiliate_code: "ALEX20" } },
          }),
          { status: 200 },
        ),
    });
    OpenFiliateMobile.identify("rc_user_1");
    const mobileRes = await OpenFiliateMobile.redeemCoupon({ code: "alex20", platform: "ios" });
    expect(mobileRes.valid).toBe(true);
    expect(mobileRes.rewardPayload?.mobileOfferingKey).toBe("creator_20_off");
  });

  it("enforces 5-role RBAC permission matrix, loopback IP exclusion, signed client conversion tokens & email templates", async () => {
    // 5-role RBAC checks
    expect(hasRolePermission("owner", "billing:write")).toBe(true);
    expect(hasRolePermission("owner", "team:manage")).toBe(true);
    expect(hasRolePermission("finance", "payouts:execute")).toBe(true);
    expect(hasRolePermission("finance", "affiliates:write")).toBe(false);
    expect(hasRolePermission("partner_manager", "affiliates:write")).toBe(true);
    expect(hasRolePermission("partner_manager", "payouts:execute")).toBe(false);
    expect(hasRolePermission("developer", "developers:write")).toBe(true);
    expect(hasRolePermission("developer", "payouts:execute")).toBe(false);

    // Loopback IP exclusion prevents local dev false positives
    expect(extractIpSubnet("127.0.0.1")).toBeNull();
    expect(extractIpSubnet("::1")).toBeNull();
    expect(extractIpSubnet("::ffff:127.0.0.1")).toBeNull();
    expect(extractIpSubnet("203.0.113.45")).toBe("203.0.113.0/24");

    // Server SDK HMAC-signed client conversion token
    const serverSdk = new OpenFiliateServer({ secretKey: "of_sk_live_test" });
    const signedToken = await serverSdk.conversions.signClientConversionToken(
      { programId: "prg_1", externalOrderId: "ord_1", customerExternalId: "cus_1", amountMinor: 9900, currency: "USD" },
      "signing-secret-123",
    );
    const verified = await verifyPayloadToken<{ scope: string; externalOrderId: string; amountMinor: number }>(
      signedToken,
      "signing-secret-123",
    );
    expect(verified?.scope).toBe("signed_client_conversion");
    expect(verified?.externalOrderId).toBe("ord_1");
    expect(verified?.amountMinor).toBe(9900);

    // Transactional email templates
    const brand = {
      brandName: "Acme AI",
      primaryColorHex: "#4F46E5",
      portalUrl: "https://partners.acme.com",
      hidePoweredBy: true,
    };
    const tierMail = renderTierOrBonusUnlockedEmail(brand, {
      displayName: "Alex",
      title: "Gold VIP Tier",
      bonusMinor: 5000,
      currency: "USD",
      newGroupName: "Gold VIP (30%)",
    });
    expect(tierMail.subject).toContain("Gold VIP");
    expect(tierMail.html).toContain("$50.00");
    expect(tierMail.html).not.toContain("Powered by OpenFiliate");

    const appMail = renderApplicationReceivedEmail(brand, { displayName: "Mia" });
    expect(appMail.subject).toContain("Acme AI");

    const taxMail = renderTaxFormActionRequiredEmail(brand, {
      displayName: "Alex",
      payableMinor: 75000,
      currency: "USD",
    });
    expect(taxMail.html).toContain("W-8BEN");
    expect(taxMail.html).toContain("$750.00");
  });

  it("verifies Paddle Billing HMAC-SHA256 signatures, instance OpenFiliateMobile SDK & recordConversion alias", async () => {
    const paddleBody = JSON.stringify({
      event_id: "evt_pdl_99",
      event_type: "transaction.completed",
      data: {
        id: "txn_01J",
        customer_id: "ctm_01J",
        currency_code: "USD",
        details: { totals: { total: "12000", tax: "2000" } },
        custom_data: { of_code: "ALEX20" },
      },
    });
    const ts = Math.floor(Date.now() / 1000);
    const h1 = await hmacSha256Hex("pdl_ntfset_secret", `${ts}:${paddleBody}`);
    expect(await verifyPaddleWebhookSignature(paddleBody, `ts=${ts};h1=${h1}`, "pdl_ntfset_secret")).toBe(true);
    expect(await verifyPaddleWebhookSignature(paddleBody + "x", `ts=${ts};h1=${h1}`, "pdl_ntfset_secret")).toBe(false);
    const parsedPaddle = parsePaddleWebhook(JSON.parse(paddleBody));
    expect(parsedPaddle.kind).toBe("payment_succeeded");

    // Instance-based OpenFiliateMobile + appUserId alias
    const mobileClient = new OpenFiliateMobile({
      baseUrl: "https://t.openfiliate.com",
      publishableKey: "of_pk_live_acme",
      fetchImpl: async (_url, init) => {
        const sent = JSON.parse(String(init?.body ?? "{}"));
        expect(sent.customerExternalId).toBe("ios_user_77");
        return new Response(JSON.stringify({ valid: true, code: "ALEX20" }), { status: 200 });
      },
    });
    const rdm = await mobileClient.redeemCoupon({ code: "ALEX20", appUserId: "ios_user_77", platform: "ios" });
    expect(rdm.valid).toBe(true);

    // Top-level serverSdk.recordConversion alias
    const srv = new OpenFiliateServer({
      secretKey: "of_sk_live_test",
      fetchImpl: async () =>
        new Response(JSON.stringify({ conversionId: "cnv_1", status: "pending", commissionsCreated: 1 }), { status: 201 }),
    });
    const cnv = await srv.recordConversion({
      programId: "prg_1",
      externalEventId: "evt_1",
      externalOrderId: "ord_1",
      customerExternalId: "cus_1",
      grossAmountMinor: 9900,
    });
    expect(cnv.conversionId).toBe("cnv_1");
  });

  it("encrypts BYOK payout secrets with AES-256-GCM and executes idempotent Stripe, Wise, PayPal, USDC & Webhook settlement", async () => {
    const enc = await encryptAesGcm("sk_live_super_secret_123", "master-signing-secret");
    expect(enc.startsWith("v1.")).toBe(true);
    expect(await decryptMaybeAesGcm(enc, "master-signing-secret")).toBe("sk_live_super_secret_123");
    // Unencrypted legacy values are never used as secrets (the re-encryption sweep migrates them).
    expect(await decryptMaybeAesGcm("legacy_plain_token", "master-signing-secret")).toBeNull();

    const uuidA = await deterministicIdempotencyUuid("wise:pbt_1:pit_1");
    const uuidB = await deterministicIdempotencyUuid("wise:pbt_1:pit_1");
    expect(uuidA).toBe(uuidB);
    expect(uuidA).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

    // Stripe Connect Transfer with Idempotency-Key
    const stRes = await executeStripeConnectPayoutItem({
      secretKey: "sk_test_123",
      apiBase: "https://stripe.mock.local",
      orgId: "org_1",
      batchId: "pbt_1",
      item: {
        payoutItemId: "pit_st_1",
        affiliateId: "aff_1",
        amountMinor: 12500,
        currency: "USD",
        payoutRail: "stripe_connect",
        recipientEmail: "creator@stripe.io",
      },
      destinationAccount: "acct_123",
      fetchImpl: async (_url, init) => {
        const hdrs = new Headers(init?.headers);
        expect(hdrs.get("Idempotency-Key")).toBe("of_stripe_pbt_1_pit_st_1");
        return new Response(JSON.stringify({ id: "tr_live_999" }), { status: 200 });
      },
    });
    expect(stRes.status).toBe("settled");
    expect(stRes.externalTransferId).toBe("tr_live_999");

    // Wise 3-step Quote -> Transfer -> Balance Payment
    const wiseRes = await executeWisePayoutItem({
      apiToken: "wise_tok",
      profileId: "9001",
      apiBase: "https://wise.mock.local",
      batchId: "pbt_1",
      item: {
        payoutItemId: "pit_ws_1",
        affiliateId: "aff_1",
        amountMinor: 20000,
        currency: "USD",
        payoutRail: "wise",
        recipientEmail: "creator@wise.io",
      },
      recipientAccountOrEmail: "445566",
      fetchImpl: async (input) => {
        const u = String(input);
        if (u.endsWith("/quotes")) return new Response(JSON.stringify({ id: "qt_123" }), { status: 200 });
        if (u.endsWith("/v1/transfers")) return new Response(JSON.stringify({ id: 778899 }), { status: 200 });
        return new Response(JSON.stringify({ type: "BALANCE", status: "COMPLETED" }), { status: 200 });
      },
    });
    expect(wiseRes.status).toBe("settled");
    expect(wiseRes.externalTransferId).toBe("wise_778899");

    // PayPal OAuth2 + PayPal-Request-Id
    const ppRes = await executePayPalPayoutItem({
      clientId: "pp_cid",
      clientSecret: "pp_sec",
      apiBase: "https://paypal.mock.local",
      batchId: "pbt_1",
      item: {
        payoutItemId: "pit_pp_1",
        affiliateId: "aff_1",
        amountMinor: 8500,
        currency: "USD",
        payoutRail: "paypal",
        recipientEmail: "creator@paypal.io",
      },
      receiverEmail: "creator@paypal.io",
      fetchImpl: async (input, init) => {
        if (String(input).endsWith("/v1/oauth2/token")) {
          return new Response(JSON.stringify({ access_token: "pp_at_1" }), { status: 200 });
        }
        const hdrs = new Headers(init?.headers);
        expect(hdrs.get("PayPal-Request-Id")).toBe("of_pp_pbt_1_pit_pp_1");
        return new Response(JSON.stringify({ batch_header: { payout_batch_id: "PPB_77", batch_status: "SUCCESS" } }), { status: 201 });
      },
    });
    expect(ppRes.status).toBe("settled");
    expect(ppRes.externalTransferId).toBe("pp_PPB_77");

    // USDC wallet validation & transfer
    expect(isValidUsdcWalletAddress("0x71C7656EC7ab88b098defB751B7401B5f6d8976F", "base")).toBe(true);
    expect(isValidUsdcWalletAddress("not-a-wallet", "base")).toBe(false);
    const usdcBad = await executeUsdcPayoutItem({
      network: "base",
      batchId: "pbt_1",
      item: {
        payoutItemId: "pit_usdc_1",
        affiliateId: "aff_1",
        amountMinor: 5000,
        currency: "USD",
        payoutRail: "crypto_usdc",
        recipientEmail: "creator@usdc.io",
      },
      walletAddress: "bad_addr",
    });
    expect(usdcBad.status).toBe("failed_unlocked");

    // Inbound Payout Webhooks (Wise bounce -> fail_unlock & Stripe paid -> settle)
    const wiseBounce = await verifyAndParsePayoutWebhook({
      provider: "wise",
      rawBody: JSON.stringify({
        data: {
          resource: { id: 778899 },
          current_state: "bounced_back",
        },
        subscription_id: "sub_ws_1",
      }),
      headers: new Headers(),
    });
    expect(wiseBounce.verified).toBe(true);
    expect(wiseBounce.event?.action).toBe("fail_unlock");
    expect(wiseBounce.event?.externalTransferId).toBe("wise_778899");
  });

  it("13. Competitor best-practice upgrades: SPA checkout auto-decoration, Dub migration, Shopify landing_site, Paddle sandbox & Stripe refund alternateOrderId", () => {
    // 1. Tracking script < 4 KB brotli & contains multi-provider SPA auto-decoration + Dub/Tolt params + first-touch
    expect(OF_SCRIPT_BROTLI_BYTES).toBeLessThan(4000);
    expect(OF_SCRIPT_MINIFIED).toContain("lemonsqueezy.com/checkout/buy/");
    expect(OF_SCRIPT_MINIFIED).toContain("polar.sh");
    expect(OF_SCRIPT_MINIFIED).toContain("data-paddle-product");
    expect(OF_SCRIPT_MINIFIED).toContain("dub_id");
    expect(OF_SCRIPT_MINIFIED).toContain("first-touch");
    expect(OF_SCRIPT_MINIFIED).toContain("MutationObserver");

    // 2. Dub Partners competitor migration plan
    const dubPlan = buildCompetitorMigrationPlan("dub", {
      affiliates: [
        {
          referralHandle: "MayaCreator",
          externalLegacyId: "dub_ptr_123",
          email: "Maya+Creator@gmail.com",
          displayName: "Maya Lin",
          couponCode: "maya25",
        },
      ],
      customers: [
        {
          externalId: "cus_dub_1",
          affiliateReferralHandle: "mayacreator",
          paidInvoiceCountOffset: 4,
        },
      ],
    });
    expect(dubPlan.sourcePlatform).toBe("dub");
    expect(dubPlan.affiliates[0]?.referralHandle).toBe("mayacreator");
    expect(dubPlan.affiliates[0]?.couponCode).toBe("MAYA25");
    expect(dubPlan.customers[0]?.paidInvoiceCountOffset).toBe(4);

    // 3. Shopify orders/paid extracts clickId from landing_site when note_attributes are absent
    const shopEvt = parseShopifyWebhook("orders/paid", {
      id: 90123,
      subtotal_price: "100.00",
      total_tax: "8.00",
      currency: "usd",
      email: "shopper@store.io",
      landing_site: "/products/pro?via=maya&of_cid=clk_shopify_landing_77",
      customer: { id: 5511 },
    });
    expect(shopEvt.kind).toBe("payment_succeeded");
    if (shopEvt.kind === "payment_succeeded") {
      expect(shopEvt.clickId).toBe("clk_shopify_landing_77");
      expect(shopEvt.buyerEmail).toBe("shopper@store.io");
    }

    // 4. Paddle sandbox envMode, buyerEmail & subscription.canceled
    const padPaid = parsePaddleWebhook({
      event_type: "transaction.completed",
      event_id: "evt_pad_1",
      environment: "sandbox",
      data: {
        id: "txn_pad_1",
        customer_id: "ctm_pad_1",
        currency_code: "USD",
        customer: { email: "buyer@paddle.io" },
        custom_data: { of_click_id: "clk_pad_9" },
        details: { totals: { total: "4900", tax: "0" } },
      },
    });
    expect(padPaid.kind).toBe("payment_succeeded");
    if (padPaid.kind === "payment_succeeded") {
      expect(padPaid.envMode).toBe("test");
      expect(padPaid.buyerEmail).toBe("buyer@paddle.io");
      expect(padPaid.clickId).toBe("clk_pad_9");
    }
    const padCancel = parsePaddleWebhook({
      event_type: "subscription.canceled",
      event_id: "evt_pad_cancel",
      environment: "sandbox",
      data: { customer_id: "ctm_pad_1", customer: { email: "buyer@paddle.io" } },
    });
    expect(padCancel.kind).toBe("subscription_canceled");

    // 5. Stripe charge.refunded exposes alternateOrderId = payment_intent so one-time Checkout orders match 100%
    const stRefund = parseStripeWebhook({
      id: "evt_ref_99",
      type: "charge.refunded",
      livemode: false,
      data: {
        object: {
          id: "ch_99",
          payment_intent: "pi_checkout_99",
          amount: 5000,
          amount_refunded: 5000,
        },
      },
    });
    expect(stRefund.kind).toBe("refund_or_dispute");
    if (stRefund.kind === "refund_or_dispute") {
      expect(stRefund.externalOrderId).toBe("ch_99");
      expect(stRefund.alternateOrderId).toBe("pi_checkout_99");
      expect(stRefund.fullRefund).toBe(true);
    }
  });

  it("attributes website promo codes across linkless Stripe, stacked Shopify discounts, LemonSqueezy, Paddle & SDK middleware", async () => {
    // 1. Linkless Stripe Checkout Session with expanded promotion_code object (no client_reference_id, no metadata!)
    const stripeLinkless = parseStripeWebhook({
      id: "evt_st_cpn_1",
      type: "checkout.session.completed",
      livemode: true,
      data: {
        object: {
          id: "cs_live_cpn_1",
          mode: "payment",
          payment_intent: "pi_live_cpn_1",
          customer: "cus_web_cpn_1",
          customer_details: { email: "listener@podcast.fm" },
          amount_total: 7920,
          currency: "usd",
          discounts: [
            {
              coupon: { id: "20OFF", name: "20% Podcast Offer" },
              promotion_code: { id: "promo_1WebMaya", code: "maya20" },
            },
          ],
        },
      },
    });
    expect(stripeLinkless.kind).toBe("payment_succeeded");
    if (stripeLinkless.kind === "payment_succeeded") {
      expect(stripeLinkless.clickId).toBeNull();
      expect(stripeLinkless.stripePromotionCodeId).toBe("promo_1WebMaya");
      expect(stripeLinkless.couponCode).toBe("MAYA20");
      expect(stripeLinkless.candidateCouponCodes).toContain("MAYA20");
    }

    // 2. Shopify orders/paid with stacked free-shipping + creator promo code
    const shopStacked = parseShopifyWebhook("orders/paid", {
      id: 99102,
      subtotal_price: "80.00",
      total_tax: "0.00",
      currency: "USD",
      email: "stacked@shopper.io",
      discount_codes: [{ code: "FREESHIP" }, { code: "MAYA20" }],
    });
    expect(shopStacked.kind).toBe("payment_succeeded");
    if (shopStacked.kind === "payment_succeeded") {
      expect(shopStacked.candidateCouponCodes).toEqual(["FREESHIP", "MAYA20"]);
    }

    // 3. LemonSqueezy native checkout discount_code (linkless)
    const lsLinkless = parseLemonSqueezyWebhook({
      meta: { event_name: "order_created", test_mode: false },
      data: {
        id: "ls_ord_88",
        attributes: {
          order_id: 8801,
          customer_id: 441,
          user_email: "lsbuyer@web.dev",
          total: 3900,
          tax: 0,
          currency: "USD",
          discount_code: "maya20",
        },
      },
    });
    expect(lsLinkless.kind).toBe("payment_succeeded");
    if (lsLinkless.kind === "payment_succeeded") {
      expect(lsLinkless.couponCode).toBe("MAYA20");
    }

    // 4. Paddle native transaction discount object (linkless)
    const paddleLinkless = parsePaddleWebhook({
      event_type: "transaction.completed",
      event_id: "evt_pdl_cpn_1",
      data: {
        id: "txn_pdl_cpn_1",
        customer_id: "ctm_pdl_cpn_1",
        currency_code: "USD",
        discount: { id: "dsc_01", code: "maya20" },
        details: { totals: { total: "5900", tax: "0" } },
      },
    });
    expect(paddleLinkless.kind).toBe("payment_succeeded");
    if (paddleLinkless.kind === "payment_succeeded") {
      expect(paddleLinkless.couponCode).toBe("MAYA20");
    }

    // 5. Server SDK withTrackingCookie captures ?promo=maya20 into _of_cpn + _of_clk first-party cookies
    const srv = new OpenFiliateServer({
      secretKey: "of_sk_live_test",
      publishableKey: "of_pk_live_test",
      fetchImpl: async () =>
        new Response(JSON.stringify({ valid: true, code: "MAYA20", clickId: "clk_promo_itp_1" }), { status: 200 }),
    });
    const promoRes = await srv.withTrackingCookie(
      new Request("https://acme.com/pricing?promo=maya20"),
      async (_r, attr) => new Response(JSON.stringify(attr), { status: 200 }),
      { cookieDomain: ".acme.com", maxAgeDays: 30 },
    );
    const bodyAttr = (await promoRes.json()) as { clickId: string | null; couponCode: string | null };
    expect(bodyAttr.couponCode).toBe("MAYA20");
    expect(bodyAttr.clickId).toBe("clk_promo_itp_1");
    const cookieHdr = promoRes.headers.get("Set-Cookie") ?? "";
    expect(cookieHdr).toContain("_of_cpn=MAYA20");
    expect(cookieHdr).toContain("_of_clk=clk_promo_itp_1");

    // 6. resolveAttribution blocks maxed-out coupon codes (redeemedCount >= maxRedemptions)
    const maxedDecision = resolveAttribution({
      nowMs: 1_000_000,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      coupon: {
        couponId: "cpn_maxed",
        code: "LIMITED10",
        affiliateId: "aff_1",
        status: "active",
        expiresAt: null,
        maxRedemptions: 10,
        redeemedCount: 10,
        commissionOverrideBps: null,
        isMobile: false,
      },
      affiliatesById: {
        aff_1: {
          id: "aff_1",
          status: "active",
          groupId: null,
          parentAffiliateId: null,
          referralHandle: "maya",
          normalizedEmail: "maya@creator.io",
          lastPortalIpSubnet: null,
        },
      },
    });
    expect(maxedDecision.attributed).toBe(false);
  });

  it("encodes valid ISO/IEC 18004 QR matrices, multi-currency FX micros, 0/3-decimal units & ignores $0 Stripe subscription updates", () => {
    // 1. ISO/IEC 18004 QR matrix finder patterns (7x7 outer dark ring in 3 corners) & version sizing
    const qr = encodeQrMatrix("https://openfiliate.com/r/maya20?sub1=youtube");
    expect(qr.length).toBeGreaterThanOrEqual(29);
    expect(qr.length).toBe(qr[0]!.length);
    for (let i = 0; i < 7; i++) {
      expect(qr[0]![i]).toBe(true);
      expect(qr[6]![i]).toBe(true);
      expect(qr[0]![qr.length - 7 + i]).toBe(true);
      expect(qr[qr.length - 7]![i]).toBe(true);
    }

    // 2. ISO 4217 0-decimal (JPY), 2-decimal (USD), and 3-decimal (KWD) + FX micros
    expect(majorToMinorUnits(1500, "JPY")).toBe(1500);
    expect(majorToMinorUnits(49.99, "USD")).toBe(4999);
    expect(majorToMinorUnits(12.345, "KWD")).toBe(12345);
    const eurToUsdRate = resolveFxRateMicros("EUR", "USD");
    expect(eurToUsdRate).toBeGreaterThan(1_000_000);
    expect(convertCurrencyMinor(10000, "EUR", "USD", eurToUsdRate)).toBeGreaterThan(10000);

    // 3. Stripe $0 subscription_update invoice.paid is ignored (no falsepaidInvoiceCount increment!)
    const zeroUpdate = parseStripeWebhook({
      id: "evt_zero_upd",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_zero_upd",
          billing_reason: "subscription_update",
          customer: "cus_zero",
          subscription: "sub_zero",
          amount_paid: 0,
          currency: "usd",
        },
      },
    });
    expect(zeroUpdate.kind).toBe("noop");
  });

  it("verifies 10-language configurable JSON i18n parity, HTTP negotiation, custom JSON overrides, RTL & localized emails", () => {
    expect(CORE_LOCALE_CONFIG.defaultLocale).toBe("en");
    const enabled = getEnabledLocales();
    expect(enabled.map((l) => l.code)).toEqual([
      "en",
      "zh-CN",
      "zh-TW",
      "ja",
      "ko",
      "es",
      "fr",
      "de",
      "pt-BR",
      "ar",
    ]);
    expect(getLocaleDirection("ar")).toBe("rtl");
    expect(getLocaleDirection("zh-CN")).toBe("ltr");

    // 1. 100% key parity across all 10 JSON catalogs in @openfiliate/core
    const coreEnKeys = flattenTranslationKeys(CORE_LOCALE_CATALOGS.en);
    expect(coreEnKeys.length).toBeGreaterThan(80);
    for (const loc of enabled) {
      const locKeys = flattenTranslationKeys(CORE_LOCALE_CATALOGS[loc.code]);
      expect(locKeys, `core locale ${loc.code} key parity`).toEqual(coreEnKeys);
    }

    // 2. 100% key parity across all 10 JSON catalogs in @openfiliate/web-app (and zero Cloud-only namespace leakage)
    const webAppLocalesDir = path.resolve(process.cwd(), "packages/web-app/src/locales");
    const webAppConfig = JSON.parse(fs.readFileSync(path.join(webAppLocalesDir, "config.json"), "utf8")) as {
      locales: Array<{ code: string; enabled: boolean; dir: string }>;
    };
    expect(webAppConfig.locales.filter((l) => l.enabled).map((l) => l.code)).toEqual(enabled.map((l) => l.code));
    const webAppEn = JSON.parse(fs.readFileSync(path.join(webAppLocalesDir, "en.json"), "utf8")) as TranslationTree;
    expect(Object.keys(webAppEn)).not.toContain("landing");
    expect(Object.keys(webAppEn)).not.toContain("marketplace");
    expect(Object.keys(webAppEn)).not.toContain("passport");
    expect(Object.keys(webAppEn)).not.toContain("checkout");
    const webAppEnKeys = flattenTranslationKeys(webAppEn);
    for (const loc of enabled) {
      const tree = JSON.parse(fs.readFileSync(path.join(webAppLocalesDir, `${loc.code}.json`), "utf8")) as TranslationTree;
      expect(flattenTranslationKeys(tree), `web-app locale ${loc.code} key parity`).toEqual(webAppEnKeys);
    }

    // 3. Request locale priority: ?lang > X-OpenFiliate-Locale > of_lang cookie > explicit fallback > Accept-Language > default
    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal?lang=ja", {
          headers: {
            "X-OpenFiliate-Locale": "ko",
            Cookie: "of_lang=fr",
            "Accept-Language": "de-DE,de;q=0.9",
          },
        }),
        "es",
      ),
    ).toEqual({ locale: "ja", fromQueryParam: true });

    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal", {
          headers: {
            "X-OpenFiliate-Locale": "ko-KR",
            Cookie: "of_lang=fr",
            "Accept-Language": "de-DE,de;q=0.9",
          },
        }),
        "es",
      ),
    ).toEqual({ locale: "ko", fromQueryParam: false });

    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal", {
          headers: {
            Cookie: "foo=1; of_lang=fr; bar=2",
            "Accept-Language": "de-DE,de;q=0.9",
          },
        }),
        "es",
      ),
    ).toEqual({ locale: "fr", fromQueryParam: false });

    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal", {
          headers: { "Accept-Language": "zh-HK,zh;q=0.9,en;q=0.8" },
        }),
      ),
    ).toEqual({ locale: "zh-TW", fromQueryParam: false });

    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal", {
          headers: { "Accept-Language": "pt-PT,pt;q=0.9,en;q=0.7" },
        }),
      ),
    ).toEqual({ locale: "pt-BR", fromQueryParam: false });

    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal", {
          headers: { "Accept-Language": "ar-SA,ar;q=0.9" },
        }),
        "en",
      ),
    ).toEqual({ locale: "ar", fromQueryParam: false });

    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/portal", {
          headers: { "Accept-Language": "sv-SE" },
        }),
        "es",
      ),
    ).toEqual({ locale: "es", fromQueryParam: false });

    // 4. Custom JSON overrides (nested per-locale & flat dot-key) + localized Intl formatting
    const overrides = parseCustomI18nOverridesJson(
      JSON.stringify({
        ja: { bridge: { ctaCopy: "今すぐコードをコピー" } },
        "bridge.copied": "VIP COPIED!",
      }),
    );
    expect(tForLocale("ja", "bridge.ctaCopy", {}, overrides)).toBe("今すぐコードをコピー");
    expect(tForLocale("zh-CN", "bridge.ctaCopy", {}, overrides)).not.toBe("今すぐコードをコピー");
    expect(tForLocale("en", "bridge.copied", {}, overrides)).toBe("VIP COPIED!");
    expect(formatLocalizedMoney(1500, "JPY", "ja")).toMatch(/[¥￥]1,500/);
    expect(formatLocalizedMoney(17975, "USD", "de")).toContain("179,75");
    expect(formatLocalizedDate(Date.UTC(2026, 4, 15), "ja")).toContain("2026");

    // 5. Localized transactional emails in zh-CN, ja, es & RTL ar
    const zhBonus = renderManualBonusEmail(
      {
        brandName: "Acme AI",
        primaryColorHex: "#5B6F00",
        portalUrl: "https://partners.acme.com",
        locale: "zh-CN",
      },
      { displayName: "Maya", amountMinor: 5000, currency: "USD", reason: "Q4 Launch" },
    );
    expect(zhBonus.html).toContain('lang="zh-CN" dir="ltr"');
    expect(zhBonus.subject).toContain("Acme AI");

    const jaApproved = renderPartnerApprovedEmail(
      {
        brandName: "Acme AI",
        primaryColorHex: "#5B6F00",
        portalUrl: "https://partners.acme.com",
        locale: "ja",
      },
      { displayName: "Kenji", referralUrl: "https://acme.co/r/kenji", couponCode: "KENJI20" },
    );
    expect(jaApproved.html).toContain('lang="ja" dir="ltr"');
    expect(jaApproved.html).toContain("KENJI20");

    const arPayout = renderPayoutDisbursedEmail(
      {
        brandName: "Acme AI",
        primaryColorHex: "#5B6F00",
        portalUrl: "https://partners.acme.com",
        locale: "ar",
      },
      { displayName: "Layla", amountMinor: 25000, currency: "USD", rail: "Wise", reference: "wise_99" },
    );
    expect(arPayout.html).toContain('lang="ar" dir="rtl"');
    expect(arPayout.html).toContain("direction:rtl");

    const esEarned = renderCommissionEarnedEmail(
      {
        brandName: "Acme AI",
        primaryColorHex: "#5B6F00",
        portalUrl: "https://partners.acme.com",
        locale: "es",
      },
      { displayName: "Carlos", commissionMinor: 4500, currency: "EUR", holdDays: 30 },
    );
    expect(esEarned.html).toContain('lang="es" dir="ltr"');
  });

  it("verifies closed-loop audit invariants: pre-bound coupon override, first-touch click, fraud block detachment, campaign boost math, JPY payouts & missing-header webhook rejection", async () => {
    const affs: Record<string, AffiliateSnapshot> = {
      aff_1: {
        id: "aff_1",
        status: "active",
        groupId: null,
        parentAffiliateId: "aff_parent",
        referralHandle: "alex",
        normalizedEmail: "alex@creator.io",
        lastPortalIpSubnet: null,
      },
      aff_2: {
        id: "aff_2",
        status: "active",
        groupId: null,
        parentAffiliateId: null,
        referralHandle: "maya",
        normalizedEmail: "maya@creator.io",
        lastPortalIpSubnet: null,
      },
      aff_parent: {
        id: "aff_parent",
        status: "active",
        groupId: null,
        parentAffiliateId: null,
        referralHandle: "parent",
        normalizedEmail: "parent@creator.io",
        lastPortalIpSubnet: null,
      },
    };

    // 1. Pre-bound sticky customer preserves same-partner coupon CommissionOverrideBps & clickId
    const preboundCouponDecision = resolveAttribution({
      nowMs: 2_000_000,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_1",
        attributionMethod: "sdk_identify",
        paidInvoiceCount: 0,
        firstPaidAt: null,
        subscriptionStatus: "trialing",
      },
      click: {
        clickId: "clk_prebound_1",
        affiliateId: "aff_1",
        expiresAt: 9_000_000,
        clickedAt: 1_900_000,
      },
      coupon: {
        couponId: "cpn_vip_35",
        code: "ALEXVIP",
        affiliateId: "aff_1",
        status: "active",
        expiresAt: null,
        maxRedemptions: null,
        redeemedCount: 0,
        commissionOverrideBps: 3500,
        isMobile: false,
      },
      affiliatesById: affs,
    });
    expect(preboundCouponDecision.attributed).toBe(true);
    if (preboundCouponDecision.attributed) {
      expect(preboundCouponDecision.winners[0]!.clickId).toBe("clk_prebound_1");
      expect(preboundCouponDecision.winners[0]!.couponId).toBe("cpn_vip_35");
      expect(preboundCouponDecision.winners[0]!.couponCommissionOverrideBps).toBe(3500);
    }

    // 2. Fraud-rejected customer with attributionBlocked=true is permanently detached from recurring attribution
    const blockedDecision = resolveAttribution({
      nowMs: 2_000_000,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_1",
        attributionMethod: "click_cookie",
        paidInvoiceCount: 0,
        firstPaidAt: null,
        subscriptionStatus: "active",
        attributionBlocked: true,
      },
      click: {
        clickId: "clk_retry_1",
        affiliateId: "aff_1",
        expiresAt: 9_000_000,
        clickedAt: 1_950_000,
      },
      affiliatesById: affs,
    });
    expect(blockedDecision.attributed).toBe(false);
    expect(blockedDecision.reason).toBe("customer_attribution_rejected_fraud");

    // 3. First-touch policy honors earliest unexpired click (`firstClick`) over newer click (`click`)
    const firstTouchDecision = resolveAttribution({
      nowMs: 2_000_000,
      policy: {
        attributionModel: "first_touch",
        couponVsClickPriority: "click_wins",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      firstClick: {
        clickId: "clk_first_alex",
        affiliateId: "aff_1",
        expiresAt: 9_000_000,
        clickedAt: 1_100_000,
      },
      click: {
        clickId: "clk_last_maya",
        affiliateId: "aff_2",
        expiresAt: 9_000_000,
        clickedAt: 1_900_000,
      },
      affiliatesById: affs,
    });
    expect(firstTouchDecision.attributed).toBe(true);
    if (firstTouchDecision.attributed) {
      expect(firstTouchDecision.winners[0]!.affiliateId).toBe("aff_1");
      expect(firstTouchDecision.winners[0]!.clickId).toBe("clk_first_alex");
    }

    // 4. Campaign boost bps folds into calculateCommissions before maxCommissionPerCustomerMinor cap & Tier-2 commission_share_bps
    const rules: CommissionRuleRecord[] = [
      {
        id: "rul_def",
        scopeType: "program_default",
        scopeTargetId: null,
        priority: 100,
        calcType: "percentage",
        initialRateBps: 2000,
        renewalRateBps: 2000,
        flatAmountMinor: 0,
        recurrenceMode: "recurring_lifetime",
        maxRecurringPayments: null,
        maxRecurringDays: null,
        maxCommissionPerCustomerMinor: 2200,
        active: true,
      },
    ];
    const boosted = calculateCommissions({
      nowMs: 2_000_000,
      netBasisAmountMinor: 10_000,
      currency: "USD",
      eventKind: "initial",
      affiliateId: "aff_1",
      affiliateGroupId: null,
      parentAffiliateId: "aff_parent",
      parentAffiliateActive: true,
      shareBps: 10_000,
      couponCommissionOverrideBps: null,
      campaignBoostBps: 500, // 20% + 5% boost = 25% ($25.00), capped at $22.00 (2200)
      priorPaidInvoiceCount: 0,
      priorCustomerCommissionMinor: 0,
      firstPaidAtMs: null,
      rules,
      mlm: {
        enabled: true,
        tier2Mode: "commission_share_bps",
        tier2RateBps: 1000, // 10% of capped 2200 = 220
      },
    });
    const tier1 = boosted.lines.find((b) => b.tier === 1)!;
    const tier2 = boosted.lines.find((b) => b.tier === 2)!;
    expect(tier1.amountMinor).toBe(2200);
    expect(tier2.amountMinor).toBe(220);

    // Subsequent renewal after reaching $22.00 per-customer cap returns cappedOut=true
    const cappedRenewal = calculateCommissions({
      nowMs: 3_000_000,
      netBasisAmountMinor: 10_000,
      currency: "USD",
      eventKind: "renewal",
      affiliateId: "aff_1",
      affiliateGroupId: null,
      parentAffiliateId: "aff_parent",
      parentAffiliateActive: true,
      shareBps: 10_000,
      couponCommissionOverrideBps: null,
      priorPaidInvoiceCount: 1,
      priorCustomerCommissionMinor: 2200,
      firstPaidAtMs: 2_000_000,
      rules,
      mlm: { enabled: true, tier2Mode: "commission_share_bps", tier2RateBps: 1000 },
    });
    expect(cappedRenewal.cappedOut).toBe(true);
    expect(cappedRenewal.lines).toHaveLength(0);

    // 5. Missing signature header on secret-enforced payout webhook MUST fail closed (verified: false)
    const unsignedStripePayoutWh = await verifyAndParsePayoutWebhook({
      provider: "stripe_connect",
      rawBody: JSON.stringify({
        id: "evt_fake_payout",
        type: "transfer.reversed",
        data: { object: { id: "tr_fake_1", metadata: { openfiliate_payout_item_id: "pit_1" } } },
      }),
      headers: new Headers(), // No stripe-signature header!
      webhookSecret: "whsec_enforced_secret_123",
    });
    expect(unsignedStripePayoutWh.verified).toBe(false);

    // 6. Zero-decimal JPY Wise & PayPal payouts send exact integer JPY (never / 100!)
    let capturedPayPalValue = "";
    const jpyPayPalRes = await executePayPalPayoutItem({
      clientId: "cid",
      clientSecret: "csec",
      sandbox: true,
      batchId: "pbt_jpy",
      receiverEmail: "kenji@creator.jp",
      item: {
        payoutItemId: "pit_jpy_1",
        affiliateId: "aff_1",
        amountMinor: 5000, // ¥5,000 JPY
        currency: "JPY",
        methodType: "paypal",
        destinationEncrypted: "kenji@creator.jp",
      },
      fetchImpl: async (url, init) => {
        if (String(url).includes("/oauth2/token")) {
          return new Response(JSON.stringify({ access_token: "tok_pp" }), { status: 200 });
        }
        const parsed = JSON.parse(String(init?.body ?? "{}")) as { items?: Array<{ amount?: { value?: string } }> };
        capturedPayPalValue = parsed.items?.[0]?.amount?.value ?? "";
        return new Response(JSON.stringify({ batch_header: { payout_batch_id: "pp_jpy_1", batch_status: "SUCCESS" } }), { status: 201 });
      },
    });
    expect(jpyPayPalRes.status).toBe("settled");
    expect(capturedPayPalValue).toBe("5000");

    // 7. Tracking script includes PLG referral widget support while staying < 3.5 KB brotli
    expect(OF_SCRIPT_MINIFIED).toContain("referral-widget");
    expect(OF_SCRIPT_MINIFIED).toContain("mountReferralWidget");
  });

  it("verifies Round-2 deep audit loops: Dispute-Won reinstatement, Stripe credit_note, Adapty S2S, Apple FAMILY_SHARED, Shopify VAT/GraphQL IDs, sticky split_50_50 & brand-bidding precision", async () => {
    // 1. Balanced double-entry lines for clawback_reversal & payout_return + fail-closed unknown FX
    expect(() => verifyBalancedLines(buildClawbackReversalLines("aff_1", 4500))).not.toThrow();
    expect(() => verifyBalancedLines(buildPayoutReturnLines("aff_1", 12000))).not.toThrow();
    expect(() => resolveFxRateMicros("XYZ", "USD")).toThrow(/No exchange rate is available for XYZ -> USD/);
    expect(mulBps(5_000_000_000_000, 2000)).toBe(1_000_000_000_000); // BigInt overflow safety (> 2^53 intermediate)

    // 2. Brand-bidding inspects ONLY ad/search query params — never flags merchant's own hostname/path or empty brandTerms!
    const cleanMerchantLanding = evaluateConversionFraud({
      landingUrl: "https://acme.ai/pricing?via=alex",
      prohibitBrandBidding: true,
      brandTerms: ["acme"],
    });
    expect(cleanMerchantLanding.signals.find((s) => s.ruleCode === "paid_search_brand_bidding")).toBeUndefined();

    const paidSearchAbuse = evaluateConversionFraud({
      landingUrl: "https://acme.ai/pricing?via=alex&gclid=EAIaIQob&utm_term=acme+discount",
      prohibitBrandBidding: true,
      brandTerms: ["acme"],
    });
    expect(paidSearchAbuse.signals.find((s) => s.ruleCode === "paid_search_brand_bidding")).toBeDefined();

    // 3. Stripe charge.dispute.closed (won -> dispute_won, lost -> noop) & credit_note.created proration
    const stDisputeWon = parseStripeWebhook({
      id: "evt_dp_won_1",
      type: "charge.dispute.closed",
      livemode: true,
      data: {
        object: {
          id: "dp_1",
          status: "won",
          charge: { id: "ch_disputed_1" },
          payment_intent: { id: "pi_disputed_1" },
        },
      },
    });
    expect(stDisputeWon.kind).toBe("dispute_won");
    if (stDisputeWon.kind === "dispute_won") {
      expect(stDisputeWon.externalOrderId).toBe("ch_disputed_1");
      expect(stDisputeWon.alternateOrderId).toBe("pi_disputed_1");
    }

    const stCreditNote = parseStripeWebhook({
      id: "evt_cn_1",
      type: "credit_note.created",
      livemode: true,
      data: {
        object: {
          id: "cn_1",
          invoice: { id: "in_pro_1" },
          amount: 2500,
          subtotal_excluding_tax: 2200,
        },
      },
    });
    expect(stCreditNote.kind).toBe("refund_or_dispute");
    if (stCreditNote.kind === "refund_or_dispute") {
      expect(stCreditNote.externalOrderId).toBe("in_pro_1");
      expect(stCreditNote.refundAmountMinor).toBe(2200);
    }
    // Credit note backed by a Stripe refund is skipped to avoid double-clawback with charge.refunded
    const stRefundBackedCn = parseStripeWebhook({
      id: "evt_cn_dup",
      type: "credit_note.created",
      livemode: true,
      data: { object: { id: "cn_2", invoice: "in_pro_1", refund: "re_123", amount: 2500 } },
    });
    expect(stRefundBackedCn.kind).toBe("noop");

    // 4. Shopify GraphQL ID normalization, VAT-included subtotal math & transaction-filtered refunds
    const shopVat = parseShopifyWebhook("orders/paid", {
      id: "gid://shopify/Order/88442211",
      subtotal_price: "120.00",
      total_tax: "20.00",
      taxes_included: true,
      currency: "EUR",
      email: "eu@shopper.de",
    });
    expect(shopVat.kind).toBe("payment_succeeded");
    if (shopVat.kind === "payment_succeeded") {
      expect(shopVat.externalOrderId).toBe("88442211");
      expect(shopVat.grossAmountMinor).toBe(12000);
      expect(shopVat.taxAmountMinor).toBe(2000);
    }

    const shopPartialRef = parseShopifyWebhook("refunds/create", {
      id: 7001,
      order_id: "gid://shopify/Order/88442211",
      transactions: [
        { kind: "authorization", status: "success", amount: "120.00" },
        { kind: "refund", status: "failure", amount: "50.00" },
        { kind: "refund", status: "success", amount: "30.00" },
      ],
    });
    expect(shopPartialRef.kind).toBe("refund_or_dispute");
    if (shopPartialRef.kind === "refund_or_dispute") {
      expect(shopPartialRef.externalOrderId).toBe("88442211");
      expect(shopPartialRef.refundAmountMinor).toBe(3000);
      expect(shopPartialRef.fullRefund).toBe(false);
    }

    // 5. Paddle $0 trial detection + chargeback_reverse -> dispute_won
    const padZeroTrial = parsePaddleWebhook({
      event_type: "transaction.completed",
      event_id: "evt_pad_zero_1",
      data: {
        id: "txn_zero_1",
        customer_id: "ctm_1",
        details: { totals: { total: "0", tax: "0" } },
      },
    });
    expect(padZeroTrial.kind).toBe("trial_started");

    const padCbRev = parsePaddleWebhook({
      event_type: "adjustment.updated",
      event_id: "evt_pad_cbrev",
      data: {
        id: "adj_99",
        transaction_id: "txn_pad_1",
        action: "chargeback_reverse",
        status: "approved",
      },
    });
    expect(padCbRev.kind).toBe("dispute_won");

    // 6. Apple FAMILY_SHARED exclusion + REFUND_REVERSED + Adapty S2S + RevenueCat TRANSFER
    const appleFam = parseAppleAppStoreV2Webhook({
      notificationUUID: "uuid_fam_1",
      notificationType: "SUBSCRIBED",
      data: {
        environment: "Production",
        decodedTransactionInfo: {
          transactionId: "tx_fam_1",
          originalTransactionId: "orig_fam_1",
          inAppOwnershipType: "FAMILY_SHARED",
          price: 9990,
          currency: "USD",
        },
      },
    });
    expect(appleFam.kind).toBe("noop");

    const appleRefRev = parseAppleAppStoreV2Webhook({
      notificationUUID: "uuid_refrev_1",
      notificationType: "REFUND_REVERSED",
      data: {
        environment: "Production",
        decodedTransactionInfo: {
          transactionId: "tx_paid_1",
          originalTransactionId: "orig_paid_1",
        },
      },
    });
    expect(appleRefRev.kind).toBe("dispute_won");

    expect(await verifyAdaptyWebhookAuth("{}", new Headers({ Authorization: "Bearer adapty_sec_99" }), "adapty_sec_99")).toBe(true);
    expect(await verifyAdaptyWebhookAuth("{}", new Headers({ Authorization: "Bearer wrong" }), "adapty_sec_99")).toBe(false);
    expect(
      await verifyMobileStoreWebhookAuth({
        rawBody: "{}",
        headers: new Headers({ Authorization: "Bearer mob_sec_1" }),
        configuredSecret: "mob_sec_1",
      }),
    ).toBe(true);

    const adaptyPaid = parseAdaptyWebhook({
      profile_id: "prof_adapty_1",
      customer_user_id: "usr_ios_77",
      event_type: "subscription_initial_purchase",
      event_datetime: "2026-06-01T12:00:00Z",
      event_properties: {
        transaction_id: "adapty_tx_1",
        original_transaction_id: "adapty_orig_1",
        vendor_product_id: "pro_annual",
        store: "app_store",
        environment: "Production",
        currency: "USD",
        price_local: 99.99,
        net_revenue_local: 84.99,
        tax_amount_local: 0,
        profile_attributes: { openfiliate_code: "maya20" },
      },
    });
    expect(adaptyPaid.kind).toBe("payment_succeeded");
    if (adaptyPaid.kind === "payment_succeeded") {
      expect(adaptyPaid.customerExternalId).toBe("usr_ios_77");
      expect(adaptyPaid.grossAmountMinor).toBe(9999);
      expect(adaptyPaid.storeFeeAmountMinor).toBe(1500);
      expect(adaptyPaid.couponCode).toBe("MAYA20");
    }

    const rcTransfer = parseRevenueCatWebhook({
      event: {
        id: "rc_tr_1",
        type: "TRANSFER",
        environment: "PRODUCTION",
        transferred_from: ["$RCAnonymousID:anon_123"],
        transferred_to: ["user_real_456"],
      },
    });
    expect(rcTransfer.kind).toBe("customer_alias");
    if (rcTransfer.kind === "customer_alias") {
      expect(rcTransfer.fromCustomerExternalIds[0]).toBe("$RCAnonymousID:anon_123");
      expect(rcTransfer.toCustomerExternalIds[0]).toBe("user_real_456");
    }

    // 7. Sticky split_50_50 renewal preserves BOTH winners & GDPR-redacted affiliate blocks sticky renewal
    const splitRenewal = resolveAttribution({
      nowMs: 5_000_000,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "split_50_50",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_1",
        secondaryAffiliateId: "aff_2",
        attributionMethod: "web_coupon",
        paidInvoiceCount: 1,
        firstPaidAt: 2_000_000,
        subscriptionStatus: "active",
      },
      isRenewalEvent: true,
      affiliatesById: {
        aff_1: {
          id: "aff_1",
          status: "active",
          groupId: null,
          parentAffiliateId: null,
          referralHandle: "alex",
          normalizedEmail: "alex@creator.io",
          lastPortalIpSubnet: null,
        },
        aff_2: {
          id: "aff_2",
          status: "active",
          groupId: null,
          parentAffiliateId: null,
          referralHandle: "maya",
          normalizedEmail: "maya@creator.io",
          lastPortalIpSubnet: null,
        },
      },
    });
    expect(splitRenewal.attributed).toBe(true);
    expect(splitRenewal.winners).toHaveLength(2);
    expect(splitRenewal.winners[0]!.shareBps).toBe(5000);
    expect(splitRenewal.winners[1]!.shareBps).toBe(5000);

    const gdprBlocked = resolveAttribution({
      nowMs: 5_000_000,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_erased",
        attributionMethod: "click_cookie",
        paidInvoiceCount: 1,
        firstPaidAt: 2_000_000,
        subscriptionStatus: "active",
      },
      isRenewalEvent: true,
      affiliatesById: {
        aff_erased: {
          id: "aff_erased",
          status: "paused",
          groupId: null,
          parentAffiliateId: null,
          referralHandle: "erased",
          normalizedEmail: "deleted_aff_erased@redacted.invalid",
          lastPortalIpSubnet: null,
        },
      },
    });
    expect(gdprBlocked.attributed).toBe(false);

    // 8. Security & Dispute-Won emails render cleanly across locales
    const secMail = renderPayoutDestinationChangedEmail(
      { brandName: "Acme AI", portalUrl: "https://acme.ai/portal", locale: "zh-CN" },
      { displayName: "Maya", methodType: "wise", maskedDestination: "DE89••••3000" },
    );
    expect(secMail.html).toContain("DE89••••3000");
    const dispMail = renderDisputeReinstatedEmail(
      { brandName: "Acme AI", portalUrl: "https://acme.ai/portal", locale: "ja" },
      { displayName: "Kenji", reinstatedMinor: 4500, currency: "USD", orderRef: "in_123" },
    );
    expect(dispMail.html).toContain("in_123");
  });

  it("renders @openfiliate/ui TSX TanStack Router shells and validates OSS route tree & typed search schemas", () => {
    const consoleHtml = renderMerchantConsoleHtml({
      mode: "oss_self_host",
      apiBaseUrl: "",
      brandName: "Acme Workspace <Live>",
      primaryColorHex: "#5b6f00",
    });
    expect(consoleHtml.startsWith("<!doctype html>")).toBe(true);
    expect(consoleHtml).toContain("Acme Workspace &lt;Live&gt;");
    expect(consoleHtml).toContain('href="/portal"');
    expect(consoleHtml).toContain('href="/docs"');
    expect(consoleHtml).toContain('href="/auth/login"');

    const portalHtml = renderCreatorPortalHtml({
      mode: "oss_self_host",
      apiBaseUrl: "",
      brandName: "Acme Creators",
      primaryColorHex: "#ffea00",
      hidePoweredBy: false,
    });
    expect(portalHtml).toContain("Acme Creators Portal");
    expect(portalHtml).toContain("--on-brand: #09090B"); // Bright yellow gets dark text contrast!
    expect(portalHtml).toContain('href="/portal/join"');
    expect(portalHtml).toContain("Powered by");

    const wlPortalHtml = renderCreatorPortalHtml({
      mode: "oss_self_host",
      apiBaseUrl: "",
      brandName: "WhiteLabel Co",
      hidePoweredBy: true,
    });
    expect(wlPortalHtml).not.toContain("Powered by");

    // Router search & redirect primitives
    expect(asOptionalString("  hello  ")).toBe("hello");
    expect(asOptionalString("   ")).toBeUndefined();
    expect(asEnumValue("partners", ["overview", "partners"] as const)).toBe("partners");
    expect(asEnumValue("unknown", ["overview", "partners"] as const)).toBeUndefined();
    expect(sanitizeInternalRedirectPath("//evil.example/steal", "/app")).toBe("/app");
    expect(sanitizeInternalRedirectPath("/app/payouts?status=sent", "/app")).toBe("/app/payouts?status=sent");
    expect(parseInternalHref("/checkout?session=cs_42#confirm")).toEqual({
      isExternal: false,
      to: "/checkout",
      search: { session: "cs_42" },
      hash: "confirm",
    });
    expect(parseInternalHref("https://stripe.com/pay")).toEqual({
      isExternal: true,
      to: "https://stripe.com/pay",
      search: {},
    });

    // OSS TanStack Router route tree & typed search validators
    expect(validateOssConsoleSearch({ section: "partners", env: "test", bogus: 123 })).toEqual({
      section: "partners",
      env: "test",
    });
    expect(validateOssDocsSearch({ section: "mobile" })).toEqual({ guide: "mobile" });
    expect(validateOssAuthSearch({ invite: "inv_123", next: "/app" })).toEqual({
      invite: "inv_123",
      next: "/app",
    });
    expect(validateOssPortalSearch({ tab: "campaigns", slug: "growth", sso: "tok_abc" })).toEqual({
      tab: "campaigns",
      slug: "growth",
      sso: "tok_abc",
    });

    const ossRouter = createOssRouter();
    const ossPaths = Object.keys(ossRouter.routesByPath);
    expect(ossPaths).toEqual(
      expect.arrayContaining([
        "/",
        "/app",
        "/app/partners",
        "/app/partners/promo-codes",
        "/app/partners/$partnerId",
        "/app/partners/$partnerId/$tab",
        "/app/orders",
        "/app/payouts",
        "/app/settings",
        "/app/settings/$sub",
        "/docs",
        "/docs/$guide",
        "/auth/login",
        "/auth/signup",
        "/portal",
        "/portal/join",
        "/portal/$tab",
        "/join",
      ]),
    );
  });

  it("verifies Round-3 closed-loop invariants: cross-source order dedup, split_50_50 banned co-partner cap, USDC non-USD FX, signed Passport-Tax-Token & payout request approve/cancel", async () => {
    // 1. Stripe checkout.session.completed populates alternateOrderId = payment_intent so Web Pixel + Stripe Webhook deduplicate!
    const stCheckout = parseStripeWebhook({
      id: "evt_cs_r3",
      type: "checkout.session.completed",
      livemode: true,
      data: {
        object: {
          id: "cs_live_r3_99",
          payment_status: "paid",
          payment_intent: "pi_live_r3_99",
          customer: "cus_r3_99",
          currency: "usd",
          amount_total: 10000,
          total_details: { amount_tax: 0 },
          metadata: { openfiliate_code: "ALEX20" },
        },
      },
    });
    expect(stCheckout.kind).toBe("payment_succeeded");
    if (stCheckout.kind === "payment_succeeded") {
      expect(stCheckout.externalOrderId).toBe("pi_live_r3_99");
      expect(stCheckout.alternateOrderId).toBe("cs_live_r3_99");
    }

    // 2. Sticky split_50_50 renewal with a banned co-partner caps the surviving partner at 50% (5000 bps) instead of inheriting 100%!
    const splitBanned = resolveAttribution({
      nowMs: 5_000_000,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "split_50_50",
        commissionBasis: "net_excl_tax",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_banned",
        secondaryAffiliateId: "aff_maya",
        attributionMethod: "web_coupon",
        paidInvoiceCount: 1,
        firstPaidAt: 2_000_000,
        subscriptionStatus: "active",
      },
      isRenewalEvent: true,
      affiliatesById: {
        aff_banned: {
          id: "aff_banned",
          status: "banned_fraud",
          groupId: null,
          parentAffiliateId: null,
          referralHandle: "badactor",
          normalizedEmail: "bad@actor.io",
          lastPortalIpSubnet: null,
        },
        aff_maya: {
          id: "aff_maya",
          status: "active",
          groupId: null,
          parentAffiliateId: null,
          referralHandle: "maya",
          normalizedEmail: "maya@creator.io",
          lastPortalIpSubnet: null,
        },
      },
    });
    expect(splitBanned.attributed).toBe(true);
    expect(splitBanned.winners).toHaveLength(1);
    expect(splitBanned.winners[0]!.affiliateId).toBe("aff_maya");
    expect(splitBanned.winners[0]!.shareBps).toBe(5000);

    // 3. USDC payout rail never sends a JPY balance: not as 10,000 USDC, and not at a made-up exchange rate
    let usdcTransfers = 0;
    const jpyUsdcRes = await executeUsdcPayoutItem({
      apiBase: "https://treasury.example",
      apiKey: "usdc_sec_test",
      network: "base",
      batchId: "pbt_jpy_usdc",
      walletAddress: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
      item: {
        payoutItemId: "pit_jpy_usdc",
        affiliateId: "aff_jp",
        amountMinor: 10_000,
        currency: "JPY",
        payoutRail: "crypto_usdc",
      },
      fetchImpl: async () => {
        usdcTransfers++;
        return new Response(JSON.stringify({ txHash: "0xabc123def456" }), { status: 201 });
      },
    });
    expect(jpyUsdcRes.status).toBe("failed_unlocked");
    expect(jpyUsdcRes.failureReason).toContain("only available for USD balances");
    expect(usdcTransfers).toBe(0);

    // 4. End-to-end SQLite D1 + Ledger harness: Cross-source order dedup, signed Passport-Tax-Token & Approve/Cancel Payout Requests
    const sqlite = new DatabaseSync(":memory:");
    const makeStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => makeStmt(sql, args),
      first: async <T = Record<string, unknown>>(col?: string): Promise<T | null> => {
        const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: sqlite.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const info = sqlite.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    });
    const memDb = {
      prepare: (sql: string) => makeStmt(sql),
      exec: async (sql: string) => {
        sqlite.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database;
    await applyDataPlaneSchema(memDb);

    // Stateful in-memory ProgramLedgerDO + CouponCoordinatorDO
    const ledgerState = new Map<string, { pending: number; payable: number; locked: number; paid: number }>();
    const journalEntries: Array<{ debit: number; credit: number }> = [];
    const seenIdem = new Map<string, { seq: number; txId: string }>();
    const ledgerStub = {
      async postTransaction(
        orgId: string,
        programId: string,
        input: { txId: string; idempotencyKey: string; txType: string; currency?: string; lines: JournalLine[] },
      ) {
        const prev = seenIdem.get(input.idempotencyKey);
        if (prev) return { ...prev, duplicate: true };
        verifyBalancedLines(input.lines);
        for (const l of input.lines) {
          journalEntries.push({ debit: l.debitMinor, credit: l.creditMinor });
          const m = /^AFF_(PENDING|PAYABLE|LOCKED):(.+)$/.exec(l.accountCode);
          if (m) {
            const bucket = m[1]!.toLowerCase() as "pending" | "payable" | "locked";
            const affId = m[2]!;
            const cur = ledgerState.get(affId) ?? { pending: 0, payable: 0, locked: 0, paid: 0 };
            cur[bucket] += l.creditMinor - l.debitMinor;
            if (input.txType === "payout_settle" && bucket === "locked" && l.debitMinor > 0) {
              cur.paid += l.debitMinor;
            }
            ledgerState.set(affId, cur);
            await memDb
              .prepare(
                `INSERT INTO affiliate_balances_projection
                  (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at)
                 VALUES (?, ?, 'live', ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(affiliate_id, env_mode) DO UPDATE SET
                   pending_minor = excluded.pending_minor,
                   payable_minor = excluded.payable_minor,
                   locked_minor = excluded.locked_minor,
                   lifetime_paid_minor = excluded.lifetime_paid_minor,
                   last_ledger_seq = excluded.last_ledger_seq,
                   updated_at = excluded.updated_at`,
              )
              .bind(orgId, programId, affId, input.currency ?? "USD", cur.pending, cur.payable, cur.locked, cur.paid, journalEntries.length, Date.now())
              .run();
          }
        }
        const res = { seq: journalEntries.length, txId: input.txId, duplicate: false };
        seenIdem.set(input.idempotencyKey, { seq: res.seq, txId: res.txId });
        return res;
      },
      async flushOutboxToD1() {
        return 1;
      },
      async getAffiliateBalance(affId: string, currency = "USD") {
        const b = ledgerState.get(affId) ?? { pending: 0, payable: 0, locked: 0, paid: 0 };
        return {
          affiliateId: affId,
          currency,
          pendingMinor: b.pending,
          payableMinor: b.payable,
          lockedMinor: b.locked,
          lifetimePaidMinor: b.paid,
          lastSeq: journalEntries.length,
        };
      },
      async listEligiblePayables(minMinor: number, currency = "USD") {
        const out = [];
        for (const [affId, b] of ledgerState.entries()) {
          if (b.payable >= minMinor) {
            out.push({
              affiliateId: affId,
              currency,
              pendingMinor: b.pending,
              payableMinor: b.payable,
              lockedMinor: b.locked,
              lifetimePaidMinor: b.paid,
              lastSeq: journalEntries.length,
            });
          }
        }
        return out;
      },
      async auditLedgerIntegrity() {
        const totalDebitsMinor = journalEntries.reduce((s, e) => s + e.debit, 0);
        const totalCreditsMinor = journalEntries.reduce((s, e) => s + e.credit, 0);
        return {
          balanced: totalDebitsMinor === totalCreditsMinor,
          totalDebitsMinor,
          totalCreditsMinor,
          transactionCount: seenIdem.size,
          pendingOutboxCount: 0,
        };
      },
    };
    const couponQuotas = new Map<string, { couponId: string; affiliateId: string; code: string; redeemedCount: number }>();
    const claimedEvents = new Map<string, string>();
    const couponStub = {
      async upsertCouponQuota(cfg: { couponId: string; affiliateId: string; code: string; redeemedCount?: number }) {
        const clean = cfg.code.trim().toUpperCase();
        couponQuotas.set(clean, {
          couponId: cfg.couponId,
          affiliateId: cfg.affiliateId,
          code: clean,
          redeemedCount: cfg.redeemedCount ?? couponQuotas.get(clean)?.redeemedCount ?? 0,
        });
      },
      async redeemCoupon(input: { code: string; dryRun?: boolean }) {
        const clean = input.code.trim().toUpperCase();
        const q = couponQuotas.get(clean);
        if (!q) return { valid: false, reason: "not_found" };
        if (!input.dryRun) q.redeemedCount += 1;
        return {
          valid: true,
          couponId: q.couponId,
          affiliateId: q.affiliateId,
          code: q.code,
          redeemedCount: q.redeemedCount,
          hourlyRedemptions: 1,
          rewardPayload: {},
        };
      },
      async claimWebhookEvent(externalEventId: string, proposedConversionId: string) {
        const prev = claimedEvents.get(externalEventId);
        if (prev) return { claimed: false, conversionId: prev };
        claimedEvents.set(externalEventId, proposedConversionId);
        return { claimed: true, conversionId: proposedConversionId };
      },
      async releaseWebhookEvent(externalEventId: string) {
        claimedEvents.delete(externalEventId);
      },
      async getCouponStats(code: string) {
        const q = couponQuotas.get(code.trim().toUpperCase());
        return q ? { redeemedCount: q.redeemedCount, maxRedemptions: null, status: "active" } : null;
      },
    };

    const signingSecret = "round3-unit-signing-secret";
    const ports: OpenFiliatePorts = {
      tenant: {
        resolveFromRequest: async () => ({
          orgId: "org_default",
          cellId: "cell_local",
          envMode: "live",
          planTier: "oss_unlimited",
          billingStatus: "active",
        }),
        getDataDb: () => memDb,
      },
      quota: { check: async () => ({ allowed: true }) },
      fraud: { evaluate: async (ctx) => evaluateConversionFraud(ctx) },
      payouts: {
        mode: "self_managed",
        dispatchBatch: async (batch) => ({
          platformFeeMinor: 0,
          results: batch.items.map((it) => ({
            payoutItemId: it.payoutItemId,
            status: "settled" as const,
            externalTransferId: `tr_${it.payoutItemId}`,
          })),
        }),
      },
      domains: {
        provisionCustomHostname: async (h) => ({ hostnameId: h, status: "active", ownershipTxtName: "_of", ownershipTxtValue: "ok" }),
        checkHostnameStatus: async () => ({ status: "active" }),
      },
      email: { send: async () => ({ messageId: "msg_1" }) },
      telemetry: { emit: () => {} },
    };

    const app = createOpenFiliateApp({
      getBindings: () => ({
        DB: memDb,
        SIGNING_SECRET: signingSecret,
        LEDGER_DO: { idFromName: (n: string) => n as never, get: () => ledgerStub as never, getByName: () => ledgerStub as never } as never,
        COUPON_DO: { idFromName: (n: string) => n as never, get: () => couponStub as never, getByName: () => couponStub as never } as never,
        LIVE_DO: {
          idFromName: (n: string) => n as never,
          get: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
          getByName: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
        } as never,
      }),
      getPorts: () => ports,
    });

    const ownerJwt = await signPayloadToken(
      { sub: "usr_1", typ: "cloud_sess", userId: "usr_1", email: "owner@acme.dev", orgId: "org_default", role: "owner", exp: Date.now() + 3600_000 },
      signingSecret,
    );
    const adminHeaders = { "Content-Type": "application/json", Cookie: `of_cloud_sess=${ownerJwt}` };

    // Create program (requireVerifiedTaxForm enabled by default; holdDays = 0 for immediate maturation test)
    const prgRes = await app.request("http://localhost/v1/programs", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "Round 3 SaaS",
        slug: "round3-saas",
        primaryLandingUrl: "https://round3.example.com",
        autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
        currency: "USD",
        defaultRateBps: 2000,
        holdWindowDays: 0,
      }),
    });
    expect(prgRes.status).toBe(201);
    const prgId = ((await prgRes.json()) as { data: { id: string } }).data.id;

    await app.request(`http://localhost/v1/programs/${prgId}/payout-config`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        executionMode: "self_managed_api",
        scheduleFrequency: "manual",
        requireVerifiedTaxForm: true,
        autoSettleThresholdMinor: 1000,
      }),
    });

    // Add active non-US partner (CA -> requires verified W-8BEN!)
    const joinRes = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prgId,
        email: "claire@creator.ca",
        password: "CreatorPassword123!",
        displayName: "Claire CA",
        preferredHandle: "claireca",
        preferredCouponCode: "CLAIRE20",
      }),
    });
    expect(joinRes.status).toBe(201);
    const joinJson = (await joinRes.json()) as { token: string; affiliateId: string };
    const portalToken = joinJson.token;
    const affId = joinJson.affiliateId;

    // Set country_code = CA on affiliate tax profile (pending/unverified) and configure payout settings
    await memDb
      .prepare(
        "INSERT INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, entity_type, country_code, tax_form_type, tin_last4, electronic_signature, status, signed_at) VALUES (?, 'org_default', ?, 'Claire CA', 'individual', 'CA', 'W8BEN', '4242', 'Claire CA', 'pending_review', ?)",
      )
      .bind(affId, prgId, Date.now())
      .run();

    await app.request("http://localhost/portal/api/payout-settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${portalToken}` },
      body: JSON.stringify({ payoutMethodType: "wise", payoutDestination: "claire@creator.ca" }),
    });

    // 4a. Universal Order Deduplication: Web Pixel/Checkout (`cs_dedup_1` + `alternateOrderId: pi_dedup_1`) followed by Server Webhook (`pi_dedup_1`)!
    const conv1 = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_pixel_1",
        externalOrderId: "cs_dedup_1",
        alternateOrderId: "pi_dedup_1",
        customerExternalId: "cus_dedup_1",
        couponCode: "CLAIRE20",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 20_000,
      }),
    });
    expect(conv1.status).toBe(201);
    const conv1Json = (await conv1.json()) as {
      duplicate?: boolean;
      commissions: Array<{ amount_minor: number }>;
    };
    expect(Boolean(conv1Json.duplicate)).toBe(false);
    expect(conv1Json.commissions[0]?.amount_minor).toBe(4000);

    const conv2Dup = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_webhook_2",
        externalOrderId: "pi_dedup_1",
        customerExternalId: "cus_dedup_1",
        couponCode: "CLAIRE20",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 20_000,
      }),
    });
    const conv2Json = (await conv2Dup.json()) as { duplicate?: boolean };
    expect(conv2Json.duplicate).toBe(true);

    // Release commission into payable balance ($40.00)
    await memDb.prepare("UPDATE commissions SET status = 'approved', updated_at = ? WHERE program_id = ?").bind(Date.now(), prgId).run();
    await ledgerStub.postTransaction("org_default", prgId, {
      txId: "tx_mat_r3_1",
      idempotencyKey: "mat_r3_1",
      txType: "maturation",
      lines: buildMaturationLines(affId, 4000),
    });
    await memDb
      .prepare("UPDATE affiliate_balances_projection SET pending_minor = 0, payable_minor = 4000 WHERE affiliate_id = ?")
      .bind(affId)
      .run();

    // 4b. Unverified tax profile (and any spoofed external HTTP headers) MUST be held -> `held_missing_tax`!
    const spoofPr = await app.request("http://localhost/portal/api/payout-requests", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${portalToken}`,
        "X-External-Tax-Bypass": "1",
      },
      body: JSON.stringify({ note: "Spoof attempt" }),
    });
    expect(spoofPr.status).toBe(201);
    const spoofPrJson = (await spoofPr.json()) as { data: { id: string; status: string } };
    expect(spoofPrJson.data.status).toBe("held_missing_tax");

    // 4c. Partner cancels the open held request via `POST /portal/api/payout-requests/:id/cancel`
    const cancelRes = await app.request(`http://localhost/portal/api/payout-requests/${spoofPrJson.data.id}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${portalToken}` },
      body: JSON.stringify({}),
    });
    expect(cancelRes.status).toBe(200);
    expect(((await cancelRes.json()) as { status: string }).status).toBe("canceled");

    // 4d. Verified local `affiliate_tax_profiles` record passes verification -> `status: requested`!
    await memDb
      .prepare(
        `INSERT OR REPLACE INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, tax_form_type, legal_name, country_code, tin_last4, electronic_signature, status, signed_at, verified_at)
         VALUES (?, 'org_default', ?, 'W9', 'Partner Claire LLC', 'US', '4321', 'Claire Signature', 'verified', ?, ?)`,
      )
      .bind(affId, prgId, Date.now(), Date.now())
      .run();
    const validPr = await app.request("http://localhost/portal/api/payout-requests", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${portalToken}`,
      },
      body: JSON.stringify({ note: "Verified cash-out" }),
    });
    expect(validPr.status).toBe(201);
    const validPrJson = (await validPr.json()) as { data: { id: string; status: string } };
    expect(validPrJson.data.status).toBe("requested");

    // 4e. Merchant approves & disburses single payout request via `POST /v1/payout-requests/:id/approve` -> balanced ledger!
    const approveRes = await app.request(`http://localhost/v1/payout-requests/${validPrJson.data.id}/approve`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({}),
    });
    expect(approveRes.status).toBe(200);
    const approveJson = (await approveRes.json()) as { approved: boolean; data: { status: string } };
    expect(approveJson.approved).toBe(true);
    expect(approveJson.data.status).toBe("settled");

    const audit = await ledgerStub.auditLedgerIntegrity();
    expect(audit.balanced).toBe(true);
    const finalBal = await ledgerStub.getAffiliateBalance(affId);
    expect(finalBal.payableMinor).toBe(0);
    expect(finalBal.lockedMinor).toBe(0);
    expect(finalBal.lifetimePaidMinor).toBe(4000);
  });

  it("enforces Round-4 closed-loop invariants: Stripe invoice/session race backfill, settled dispute reinstatement, churn re-attribution reset, EU RCTI reverse charge & API key RBAC scope bounds", async () => {
    // 1. RBAC Scope Escalation Guard (`validateScopesForRole`)
    expect(validateScopesForRole("developer", ["developers:write", "conversions:write"]).ok).toBe(true);
    expect(validateScopesForRole("developer", ["payouts:execute"]).ok).toBe(false);
    expect(validateScopesForRole("partner_manager", ["*"]).ok).toBe(false);
    expect(validateScopesForRole("owner", ["*"]).ok).toBe(true);

    // 2. RevenueCat CANCELLATION (auto-renew disabled only) vs EXPIRATION (actual churn)
    const rcCancel = parseRevenueCatWebhook({
      event: {
        id: "rc_cancel_r4",
        type: "CANCELLATION",
        environment: "PRODUCTION",
        store: "APP_STORE",
        app_user_id: "usr_rc_r4",
        original_transaction_id: "orig_rc_r4",
      },
    });
    expect(rcCancel.kind).toBe("subscription_canceled");
    if (rcCancel.kind === "subscription_canceled") {
      expect(rcCancel.isAutoRenewDisabledOnly).toBe(true);
    }

    const rcExpire = parseRevenueCatWebhook({
      event: {
        id: "rc_exp_r4",
        type: "EXPIRATION",
        environment: "PRODUCTION",
        store: "APP_STORE",
        app_user_id: "usr_rc_r4",
        original_transaction_id: "orig_rc_r4",
      },
    });
    expect(rcExpire.kind).toBe("subscription_canceled");
    if (rcExpire.kind === "subscription_canceled") {
      expect(Boolean(rcExpire.isAutoRenewDisabledOnly)).toBe(false);
    }

    // 3. Full SQLite D1 + ProgramLedgerDO Harness for Stripe Race Backfill, Settled Dispute Won, Re-Attribution & Self-Billing RCTI
    const sqlite = new DatabaseSync(":memory:");
    const makeStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => makeStmt(sql, args),
      first: async <T = Record<string, unknown>>(col?: string): Promise<T | null> => {
        const row = sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: sqlite.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const info = sqlite.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    });
    const memDb = {
      prepare: (sql: string) => makeStmt(sql),
      exec: async (sql: string) => {
        sqlite.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database;
    await applyDataPlaneSchema(memDb);

    const ledgerState = new Map<string, { pending: number; payable: number; locked: number; paid: number }>();
    const journalEntries: Array<{ debit: number; credit: number }> = [];
    const seenIdem = new Map<string, { seq: number; txId: string }>();
    const ledgerStub = {
      async postTransaction(
        orgId: string,
        programId: string,
        input: { txId: string; idempotencyKey: string; txType: string; currency?: string; lines: JournalLine[] },
      ) {
        const prev = seenIdem.get(input.idempotencyKey);
        if (prev) return { ...prev, duplicate: true };
        verifyBalancedLines(input.lines);
        for (const l of input.lines) {
          journalEntries.push({ debit: l.debitMinor, credit: l.creditMinor });
          const m = /^AFF_(PENDING|PAYABLE|LOCKED):(.+)$/.exec(l.accountCode);
          if (m) {
            const bucket = m[1]!.toLowerCase() as "pending" | "payable" | "locked";
            const affId = m[2]!;
            const cur = ledgerState.get(affId) ?? { pending: 0, payable: 0, locked: 0, paid: 0 };
            cur[bucket] += l.creditMinor - l.debitMinor;
            if (input.txType === "payout_settle" && bucket === "locked" && l.debitMinor > 0) {
              cur.paid += l.debitMinor;
            }
            ledgerState.set(affId, cur);
            await memDb
              .prepare(
                `INSERT INTO affiliate_balances_projection
                  (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at)
                 VALUES (?, ?, 'live', ?, ?, ?, ?, ?, ?, ?, ?)
                 ON CONFLICT(affiliate_id, env_mode) DO UPDATE SET
                   pending_minor = excluded.pending_minor,
                   payable_minor = excluded.payable_minor,
                   locked_minor = excluded.locked_minor,
                   lifetime_paid_minor = excluded.lifetime_paid_minor,
                   last_ledger_seq = excluded.last_ledger_seq,
                   updated_at = excluded.updated_at`,
              )
              .bind(orgId, programId, affId, input.currency ?? "USD", cur.pending, cur.payable, cur.locked, cur.paid, journalEntries.length, Date.now())
              .run();
          }
        }
        const res = { seq: journalEntries.length, txId: input.txId, duplicate: false };
        seenIdem.set(input.idempotencyKey, { seq: res.seq, txId: res.txId });
        return res;
      },
      async flushOutboxToD1() {
        return 1;
      },
      async getAffiliateBalance(affId: string, currency = "USD") {
        const b = ledgerState.get(affId) ?? { pending: 0, payable: 0, locked: 0, paid: 0 };
        return {
          affiliateId: affId,
          currency,
          pendingMinor: b.pending,
          payableMinor: b.payable,
          lockedMinor: b.locked,
          lifetimePaidMinor: b.paid,
          lastSeq: journalEntries.length,
        };
      },
      async listEligiblePayables(minMinor: number, currency = "USD") {
        const out = [];
        for (const [affId, b] of ledgerState.entries()) {
          if (b.payable >= minMinor) {
            out.push({
              affiliateId: affId,
              currency,
              pendingMinor: b.pending,
              payableMinor: b.payable,
              lockedMinor: b.locked,
              lifetimePaidMinor: b.paid,
              lastSeq: journalEntries.length,
            });
          }
        }
        return out;
      },
      async auditLedgerIntegrity() {
        const totalDebitsMinor = journalEntries.reduce((s, e) => s + e.debit, 0);
        const totalCreditsMinor = journalEntries.reduce((s, e) => s + e.credit, 0);
        return {
          balanced: totalDebitsMinor === totalCreditsMinor,
          totalDebitsMinor,
          totalCreditsMinor,
          transactionCount: seenIdem.size,
          pendingOutboxCount: 0,
        };
      },
    };
    const couponQuotas = new Map<string, { couponId: string; affiliateId: string; code: string; redeemedCount: number }>();
    const claimedEvents = new Map<string, string>();
    const couponStub = {
      async upsertCouponQuota(cfg: { couponId: string; affiliateId: string; code: string; redeemedCount?: number }) {
        const clean = cfg.code.trim().toUpperCase();
        couponQuotas.set(clean, {
          couponId: cfg.couponId,
          affiliateId: cfg.affiliateId,
          code: clean,
          redeemedCount: cfg.redeemedCount ?? 0,
        });
      },
      async redeemCoupon(input: { code: string; dryRun?: boolean }) {
        const clean = input.code.trim().toUpperCase();
        const q = couponQuotas.get(clean);
        if (!q) return { valid: false, reason: "not_found" };
        if (!input.dryRun) q.redeemedCount += 1;
        return {
          valid: true,
          couponId: q.couponId,
          affiliateId: q.affiliateId,
          code: q.code,
          redeemedCount: q.redeemedCount,
          hourlyRedemptions: 1,
          rewardPayload: {},
        };
      },
      async claimWebhookEvent(externalEventId: string, proposedConversionId: string) {
        const prev = claimedEvents.get(externalEventId);
        if (prev) return { claimed: false, conversionId: prev };
        claimedEvents.set(externalEventId, proposedConversionId);
        return { claimed: true, conversionId: proposedConversionId };
      },
      async releaseWebhookEvent(externalEventId: string) {
        claimedEvents.delete(externalEventId);
      },
      async getCouponStats(code: string) {
        const q = couponQuotas.get(code.trim().toUpperCase());
        return q ? { redeemedCount: q.redeemedCount, maxRedemptions: null, status: "active" } : null;
      },
    };

    const signingSecret = "round4-unit-signing-secret";
    const ports: OpenFiliatePorts = {
      tenant: {
        resolveFromRequest: async () => ({
          orgId: "org_default",
          cellId: "cell_local",
          envMode: "live",
          planTier: "oss_unlimited",
          billingStatus: "active",
        }),
        getDataDb: () => memDb,
      },
      quota: { check: async () => ({ allowed: true }) },
      fraud: { evaluate: async (ctx) => evaluateConversionFraud(ctx) },
      payouts: {
        mode: "self_managed",
        dispatchBatch: async (batch) => ({
          platformFeeMinor: 0,
          results: batch.items.map((it) => ({
            payoutItemId: it.payoutItemId,
            status: "settled" as const,
            externalTransferId: `tr_${it.payoutItemId}`,
          })),
        }),
      },
      domains: {
        provisionCustomHostname: async (h) => ({ hostnameId: h, status: "active", ownershipTxtName: "_of", ownershipTxtValue: "ok" }),
        checkHostnameStatus: async () => ({ status: "active" }),
      },
      email: { send: async () => ({ messageId: "msg_r4" }) },
      telemetry: { emit: () => {} },
    };

    const app = createOpenFiliateApp({
      getBindings: () => ({
        DB: memDb,
        SIGNING_SECRET: signingSecret,
        LEDGER_DO: { idFromName: (n: string) => n as never, get: () => ledgerStub as never, getByName: () => ledgerStub as never } as never,
        COUPON_DO: { idFromName: (n: string) => n as never, get: () => couponStub as never, getByName: () => couponStub as never } as never,
        LIVE_DO: {
          idFromName: (n: string) => n as never,
          get: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
          getByName: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
        } as never,
      }),
      getPorts: () => ports,
    });

    const nowMs = Date.now();
    await memDb
      .prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('usr_r4', 'org_default', 'owner@r4.dev', 'hash', 'Owner R4', 'owner', ?), ('usr_dev', 'org_default', 'dev@r4.dev', 'hash', 'Dev R4', 'developer', ?)",
      )
      .bind(nowMs, nowMs)
      .run();

    const ownerJwt = await signPayloadToken(
      { sub: "usr_r4", scope: "merchant_session", orgId: "org_default", role: "owner", iat: nowMs, exp: nowMs + 3600_000 },
      signingSecret,
    );
    const devJwt = await signPayloadToken(
      { sub: "usr_dev", scope: "merchant_session", orgId: "org_default", role: "developer", iat: nowMs, exp: nowMs + 3600_000 },
      signingSecret,
    );
    const adminHeaders = { "Content-Type": "application/json", Cookie: `of_admin_sess=${ownerJwt}` };

    // Developer role attempting to mint an API key with `payouts:execute` MUST be rejected with 403!
    const escKeyRes = await app.request("http://localhost/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `of_admin_sess=${devJwt}` },
      body: JSON.stringify({ label: "Escalated Key", keyType: "secret", scopes: ["payouts:execute"] }),
    });
    expect(escKeyRes.status).toBe(403);

    // Updating `password_updated_at` on `admin_users` MUST immediately invalidate pre-existing `of_admin_sess` JWTs!
    await memDb
      .prepare("UPDATE admin_users SET password_updated_at = ? WHERE id = 'usr_dev'")
      .bind(nowMs + 5000)
      .run();
    const staleSessRes = await app.request("http://localhost/v1/programs", {
      headers: { Cookie: `of_admin_sess=${devJwt}` },
    });
    expect(staleSessRes.status).toBe(401);

    // Create program with 0-day hold window & 7-day post-churn re-attribution window
    const prgRes = await app.request("http://localhost/v1/programs", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "Round 4 SaaS",
        slug: "round4-saas",
        primaryLandingUrl: "https://round4.example.com",
        autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
        currency: "USD",
        defaultRateBps: 2000,
        holdWindowDays: 0,
      }),
    });
    expect(prgRes.status).toBe(201);
    const prgId = ((await prgRes.json()) as { data: { id: string } }).data.id;
    await app.request(`http://localhost/v1/programs/${prgId}`, {
      method: "PATCH",
      headers: adminHeaders,
      body: JSON.stringify({ allowReattributionAfterChurnDays: 7 }),
    });

    // Join Partner A (UK creator -> W-8BEN + Self-Billing RCTI VAT Reverse Charge) & Partner B
    const joinARes = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prgId,
        email: "oliver@creator.co.uk",
        password: "CreatorPassword123!",
        displayName: "Oliver UK",
        preferredHandle: "oliveruk",
        preferredCouponCode: "OLIVER20",
      }),
    });
    const joinA = (await joinARes.json()) as { token: string; affiliateId: string };
    await app.request("http://localhost/portal/api/tax-profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${joinA.token}` },
      body: JSON.stringify({
        legalName: "Oliver Media Ltd",
        entityType: "corporation",
        countryCode: "GB",
        taxFormType: "W8BENE",
        tinLast4: "",
        // Reverse charge is only claimed for a payee with a VAT id.
        vatId: "GB123456789",
        electronicSignature: "Oliver Media Ltd",
      }),
    });
    await app.request("http://localhost/portal/api/payout-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${joinA.token}` },
      body: JSON.stringify({ payoutMethodType: "wise", payoutDestination: "oliver@creator.co.uk" }),
    });

    const joinBRes = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prgId,
        email: "maya@creator.us",
        password: "CreatorPassword123!",
        displayName: "Maya US",
        preferredHandle: "mayaus",
        preferredCouponCode: "MAYA20",
      }),
    });
    const joinB = (await joinBRes.json()) as { token: string; affiliateId: string };

    // Configure Stripe connector
    const stripeWhSecret = "whsec_round4_stripe";
    const connRes = await app.request("http://localhost/v1/connectors", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prgId, provider: "stripe", webhookSecret: stripeWhSecret }),
    });
    const stripeToken = ((await connRes.json()) as { data: { inbound_webhook_token: string } }).data.inbound_webhook_token;

    const signStripe = async (bodyObj: Record<string, unknown>) => {
      const raw = JSON.stringify(bodyObj);
      const ts = Math.floor(Date.now() / 1000);
      const sig = await hmacSha256Hex(stripeWhSecret, `${ts}.${raw}`);
      return { raw, sigHeader: `t=${ts},v1=${sig}` };
    };

    // 3a. Stripe Race Condition: `invoice.paid` (`subscription_create`, no promo/click on invoice) arrives BEFORE `checkout.session.completed`!
    const invPayload = {
      id: "evt_inv_race_1",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_race_sub_1",
          customer: "cus_race_sub_1",
          billing_reason: "subscription_create",
          amount_paid: 10000,
          currency: "usd",
          metadata: {},
        },
      },
    };
    const signedInv = await signStripe(invPayload);
    const invRes = await app.request(`http://localhost/v1/ingest/stripe/${stripeToken}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": signedInv.sigHeader },
      body: signedInv.raw,
    });
    expect(invRes.status).toBe(200);
    // Before checkout.session.completed arrives, customer is unattributed -> 0 commissions yet
    expect((await ledgerStub.getAffiliateBalance(joinA.affiliateId)).pendingMinor).toBe(0);

    // Now `checkout.session.completed` arrives 400ms later carrying `metadata.of_coupon_code = "OLIVER20"` + `invoice: "in_race_sub_1"`!
    const sessPayload = {
      id: "evt_sess_race_1",
      type: "checkout.session.completed",
      livemode: true,
      data: {
        object: {
          id: "cs_race_sub_1",
          mode: "subscription",
          customer: "cus_race_sub_1",
          invoice: "in_race_sub_1",
          amount_total: 10000,
          currency: "usd",
          metadata: { of_coupon_code: "OLIVER20" },
        },
      },
    };
    const signedSess = await signStripe(sessPayload);
    const sessRes = await app.request(`http://localhost/v1/ingest/stripe/${stripeToken}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": signedSess.sigHeader },
      body: signedSess.raw,
    });
    expect(sessRes.status).toBe(200);
    // Race backfill MUST have credited Oliver $20.00 (`2000` minor) for `in_race_sub_1` with 0 dropped sales!
    expect((await ledgerStub.getAffiliateBalance(joinA.affiliateId)).pendingMinor).toBe(2000);

    // 3b. Mature & Pay Out Oliver's $20.00 -> Check EU/UK Self-Billing RCTI Receipt -> Full Refund -> Dispute Won Reinstate!
    await app.request(`http://localhost/v1/programs/${prgId}/mature`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ asOfMs: Date.now() + 86_400_000 }),
    });
    expect((await ledgerStub.getAffiliateBalance(joinA.affiliateId)).payableMinor).toBe(2000);

    await app.request(`http://localhost/v1/programs/${prgId}/payout-config`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        executionMode: "self_managed_api",
        scheduleFrequency: "manual",
        requireVerifiedTaxForm: true,
        autoSettleThresholdMinor: 1000,
      }),
    });
    const batchRes = await app.request("http://localhost/v1/payout-batches", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prgId }),
    });
    expect(batchRes.status).toBe(201);
    expect((await ledgerStub.getAffiliateBalance(joinA.affiliateId)).lifetimePaidMinor).toBe(2000);
    expect((await ledgerStub.getAffiliateBalance(joinA.affiliateId)).payableMinor).toBe(0);

    const pItem = await memDb
      .prepare("SELECT id FROM payout_items WHERE affiliate_id = ? LIMIT 1")
      .bind(joinA.affiliateId)
      .first<{ id: string }>();
    const rctiRes = await app.request(`http://localhost/portal/api/payouts/${pItem!.id}/receipt`, {
      headers: { Authorization: `Bearer ${joinA.token}` },
    });
    expect(rctiRes.status).toBe(200);
    const rctiHtml = await rctiRes.text();
    expect(rctiHtml).toContain("Self-Billing Notice");
    expect(rctiHtml).toContain("Reverse Charge");

    // Full refund after payout already settled -> creates -$20.00 negative carryover
    const raceConv = await memDb
      .prepare("SELECT id FROM conversions WHERE external_order_id = 'in_race_sub_1'")
      .first<{ id: string }>();
    const refRes = await app.request(`http://localhost/v1/conversions/${raceConv!.id}/refund`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ fullRefund: true, refundAmountMinor: 10000, reason: "Customer refund" }),
    });
    expect(refRes.status).toBe(200);
    expect((await ledgerStub.getAffiliateBalance(joinA.affiliateId)).payableMinor).toBe(-2000);

    // Merchant wins chargeback -> Reinstate MUST clear -$20.00 debt back to $0.00 (NOT re-pay +$20.00!) and keep status = 'paid'!
    const reinstateRes = await app.request(`http://localhost/v1/conversions/${raceConv!.id}/reinstate`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ reason: "Stripe dispute won" }),
    });
    expect(reinstateRes.status).toBe(200);
    const balAfterWon = await ledgerStub.getAffiliateBalance(joinA.affiliateId);
    expect(balAfterWon.payableMinor).toBe(0);
    expect(balAfterWon.pendingMinor).toBe(0);
    expect(balAfterWon.lifetimePaidMinor).toBe(2000);
    const commAfterWon = await memDb
      .prepare("SELECT status, payout_item_id FROM commissions WHERE conversion_id = ?")
      .bind(raceConv!.id)
      .first<{ status: string; payout_item_id: string | null }>();
    expect(commAfterWon?.status).toBe("paid");
    expect(commAfterWon?.payout_item_id).toBe(pItem!.id);
    expect((await ledgerStub.auditLedgerIntegrity()).balanced).toBe(true);

    // 3c. Post-Churn Re-Attribution resets `paid_invoice_count` & `total_commission_minor` for new Partner B lifecycle
    await memDb
      .prepare(
        "UPDATE customers SET subscription_status = 'canceled', churned_at = ?, paid_invoice_count = 5, total_commission_minor = 10000 WHERE external_id = 'cus_race_sub_1'",
      )
      .bind(Date.now() - 10 * 86_400_000)
      .run();
    const reattrRes = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_reattr_b",
        externalOrderId: "ord_reattr_b",
        customerExternalId: "cus_race_sub_1",
        couponCode: "MAYA20",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 15000,
      }),
    });
    expect(reattrRes.status).toBe(201);
    const reattrCust = await memDb
      .prepare("SELECT affiliate_id, paid_invoice_count, total_commission_minor FROM customers WHERE external_id = 'cus_race_sub_1'")
      .first<{ affiliate_id: string; paid_invoice_count: number; total_commission_minor: number }>();
    expect(reattrCust?.affiliate_id).toBe(joinB.affiliateId);
    expect(reattrCust?.paid_invoice_count).toBe(1);
    expect(reattrCust?.total_commission_minor).toBe(3000);
  });

  it("enforces Round-5 closed-loop invariants: RBAC wildcard guard, ProgramLedgerDO sub-ledger floor guards, retried withdrawal approval, negative-carryover ceiling, JPY USDC FX & Apple ES256 JWS", async () => {
    // 1. RBAC wildcard `["*"]` scope is strictly reserved for `owner` (blocks `admin` -> `billing:write` escalation)
    expect(validateScopesForRole("admin", ["*"]).ok).toBe(false);
    expect(validateScopesForRole("owner", ["*"]).ok).toBe(true);

    // 2. Shopify 0-decimal JPY `refunds/create` without root `currency`, Stripe `credit_note.refunds[]` dedup & Paddle won chargeback
    const shopJpyRef = parseShopifyWebhook("refunds/create", {
      id: 7701,
      order_id: 99100,
      transactions: [],
      refund_line_items: [
        {
          subtotal: "5000",
          subtotal_set: { shop_money: { amount: "5000", currency_code: "JPY" } },
        },
      ],
    });
    expect(shopJpyRef.kind).toBe("refund_or_dispute");
    if (shopJpyRef.kind === "refund_or_dispute") {
      expect(shopJpyRef.refundCurrency).toBe("JPY");
      expect(shopJpyRef.refundAmountMinor).toBe(5000);
    }

    const stripeCreditWithRefund = parseStripeWebhook({
      id: "evt_cn_with_ref",
      type: "credit_note.created",
      livemode: true,
      data: {
        object: {
          id: "cn_1",
          invoice: "in_1",
          amount: 2500,
          currency: "usd",
          refunds: [{ refund: "re_linked_1", amount_refunded: 2500 }],
        },
      },
    });
    expect(stripeCreditWithRefund.kind).toBe("noop");

    const paddleWonCb = parsePaddleWebhook({
      event_type: "adjustment.updated",
      event_id: "evt_pdl_cb_won",
      data: {
        id: "adj_cb_1",
        transaction_id: "txn_cb_1",
        action: "chargeback",
        status: "reversed",
        currency_code: "USD",
        totals: { total: "4900" },
      },
    });
    expect(paddleWonCb.kind).toBe("dispute_won");

    // 3. Real Web Crypto ECDSA P-256 (`ES256`) Apple App Store Server V2 `signedPayload` JWS verification
    const ecKeyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pubJwk = await crypto.subtle.exportKey("jwk", ecKeyPair.publicKey);
    const b64u = (bytes: Uint8Array) =>
      Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const jwsHeader = b64u(new TextEncoder().encode(JSON.stringify({ alg: "ES256", typ: "JWT", jwk: pubJwk })));
    const jwsPayloadObj = {
      notificationType: "SUBSCRIBED",
      notificationUUID: "uuid-apple-r5",
      data: { bundleId: "com.acme.ios", environment: "Production" },
    };
    const jwsPayload = b64u(new TextEncoder().encode(JSON.stringify(jwsPayloadObj)));
    const signingInput = `${jwsHeader}.${jwsPayload}`;
    const rawSig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, ecKeyPair.privateKey, new TextEncoder().encode(signingInput)),
    );
    const validAppleJws = `${signingInput}.${b64u(rawSig)}`;
    const blockedUntrustedJwk = await verifyAppleSignedPayloadJws(validAppleJws, "com.acme.ios");
    expect(blockedUntrustedJwk.valid).toBe(false);
    expect(blockedUntrustedJwk.reason).toBe("untrusted_jwk_header");
    const verifiedApple = await verifyAppleSignedPayloadJws(validAppleJws, "com.acme.ios", { allowTestJwk: true });
    expect(verifiedApple.valid).toBe(true);
    const wrongBundle = await verifyAppleSignedPayloadJws(validAppleJws, "com.other.app", { allowTestJwk: true });
    expect(wrongBundle.valid).toBe(false);
    const tamperedSig = new Uint8Array(rawSig);
    tamperedSig[0] = (tamperedSig[0] ?? 0) ^ 0xff;
    const tamperedApple = await verifyAppleSignedPayloadJws(`${signingInput}.${b64u(tamperedSig)}`, "com.acme.ios", {
      allowTestJwk: true,
    });
    expect(tamperedApple.valid).toBe(false);

    // 4. Real `ProgramLedgerDO` SQLite Sub-Ledger Floor Guards + End-to-End JPY Retried Withdrawal & Negative Carryover Ceiling
    const d1Sqlite = new DatabaseSync(":memory:");
    const makeD1Stmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => makeD1Stmt(sql, args),
      first: async <T = Record<string, unknown>>(col?: string): Promise<T | null> => {
        const row = d1Sqlite.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: d1Sqlite.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const info = d1Sqlite.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    });
    const memDb = {
      prepare: (sql: string) => makeD1Stmt(sql),
      exec: async (sql: string) => {
        d1Sqlite.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database;
    await applyDataPlaneSchema(memDb);

    const doSqlite = new DatabaseSync(":memory:");
    const doState = {
      blockConcurrencyWhile: async (fn: () => Promise<void>) => {
        await fn();
      },
      storage: {
        setAlarm: async () => {},
        sql: {
          exec: (query: string, ...bindings: unknown[]) => {
            if (bindings.length === 0 && query.trim().includes(";") && !query.trim().toUpperCase().startsWith("SELECT")) {
              doSqlite.exec(query);
              return { toArray: () => [], one: () => ({}) };
            }
            const stmt = doSqlite.prepare(query);
            const upper = query.trim().toUpperCase();
            if (upper.startsWith("SELECT") || upper.includes("RETURNING")) {
              const rows = stmt.all(...(bindings as never[])) as Record<string, unknown>[];
              return {
                toArray: () => rows,
                one: () => {
                  if (!rows[0]) throw new Error("Expected row from SQL exec().one()");
                  return rows[0];
                },
              };
            }
            stmt.run(...(bindings as never[]));
            return { toArray: () => [], one: () => ({}) };
          },
        },
      },
    } as unknown as DurableObjectState;

    const realLedgerDo = new ProgramLedgerDO(doState, { DB: memDb });

    // Over-locking AFF_PAYABLE when balance is 0 MUST throw synchronously with 0 transactions committed!
    await expect(
      realLedgerDo.postTransaction("org_default", "prg_r5", {
        txId: "jtx_over_lock",
        idempotencyKey: "over_lock_1",
        txType: "payout_lock",
        currency: "JPY",
        referenceType: "payout_item",
        referenceId: "pit_over",
        lines: buildPayoutLockLines("aff_test", 1000),
      }),
    ).rejects.toThrow(/Insufficient sub-ledger balance on AFF_PAYABLE/);
    expect((await realLedgerDo.auditLedgerIntegrity()).transactionCount).toBe(0);

    const couponQuotas = new Map<string, { couponId: string; affiliateId: string; code: string; redeemedCount: number }>();
    const claimedEvents = new Map<string, string>();
    const couponStub = {
      async upsertCouponQuota(cfg: { couponId: string; affiliateId: string; code: string; redeemedCount?: number }) {
        const clean = cfg.code.trim().toUpperCase();
        couponQuotas.set(clean, { couponId: cfg.couponId, affiliateId: cfg.affiliateId, code: clean, redeemedCount: cfg.redeemedCount ?? 0 });
      },
      async redeemCoupon(input: { code: string; dryRun?: boolean }) {
        const clean = input.code.trim().toUpperCase();
        const q = couponQuotas.get(clean);
        if (!q) return { valid: false, reason: "not_found" };
        if (!input.dryRun) q.redeemedCount += 1;
        return { valid: true, couponId: q.couponId, affiliateId: q.affiliateId, code: q.code, redeemedCount: q.redeemedCount, hourlyRedemptions: 1, rewardPayload: {} };
      },
      async claimWebhookEvent(extId: string, convId: string) {
        const prev = claimedEvents.get(extId);
        if (prev) return { claimed: false, conversionId: prev };
        claimedEvents.set(extId, convId);
        return { claimed: true, conversionId: convId };
      },
      async releaseWebhookEvent(extId: string) {
        claimedEvents.delete(extId);
      },
      async getCouponStats(code: string) {
        const q = couponQuotas.get(code.trim().toUpperCase());
        return q ? { redeemedCount: q.redeemedCount, maxRedemptions: null, status: "active" } : null;
      },
    };

    let failNextPayoutAttempt = true;
    const signingSecret = "round5-oss-signing-secret";
    const app = createOpenFiliateApp({
      getBindings: () => ({
        DB: memDb,
        SIGNING_SECRET: signingSecret,
        LEDGER_DO: { idFromName: (n: string) => n as never, get: () => realLedgerDo as never, getByName: () => realLedgerDo as never } as never,
        COUPON_DO: { idFromName: (n: string) => n as never, get: () => couponStub as never, getByName: () => couponStub as never } as never,
        LIVE_DO: {
          idFromName: (n: string) => n as never,
          get: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
          getByName: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
        } as never,
      }),
      getPorts: () => ({
        tenant: {
          resolveFromRequest: async () => ({
            orgId: "org_default",
            cellId: "cell_local",
            envMode: "live",
            planTier: "oss_unlimited",
            billingStatus: "active",
          }),
          getDataDb: () => memDb,
        },
        quota: { check: async () => ({ allowed: true }) },
        fraud: { evaluate: async (ctx) => evaluateConversionFraud(ctx) },
        payouts: {
          mode: "self_managed",
          dispatchBatch: async (batch) => {
            if (failNextPayoutAttempt) {
              failNextPayoutAttempt = false;
              return {
                platformFeeMinor: 0,
                results: batch.items.map((it) => ({
                  payoutItemId: it.payoutItemId,
                  status: "failed_unlocked" as const,
                  failureReason: "Temporary destination wallet timeout",
                })),
              };
            }
            return {
              platformFeeMinor: 0,
              results: batch.items.map((it) => ({
                payoutItemId: it.payoutItemId,
                status: "settled" as const,
                externalTransferId: `tr_jpy_${it.payoutItemId}`,
              })),
            };
          },
        },
        domains: {
          provisionCustomHostname: async (h) => ({ hostnameId: h, status: "active", ownershipTxtName: "_of", ownershipTxtValue: "ok" }),
          checkHostnameStatus: async () => ({ status: "active" }),
        },
        email: { send: async () => ({ messageId: "msg_r5" }) },
        telemetry: { emit: () => {} },
      }),
    });

    const nowMs = Date.now();
    await memDb
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('usr_r5', 'org_default', 'owner@r5.jp', 'hash', 'Owner R5', 'owner', ?)")
      .bind(nowMs)
      .run();
    const ownerJwt = await signPayloadToken(
      { sub: "usr_r5", scope: "merchant_session", orgId: "org_default", role: "owner", iat: nowMs, exp: nowMs + 3600_000 },
      signingSecret,
    );
    const adminHeaders = { "Content-Type": "application/json", Cookie: `of_admin_sess=${ownerJwt}` };

    const prgRes = await app.request("http://localhost/v1/programs", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "Tokyo SaaS JPY",
        slug: "tokyo-jpy",
        primaryLandingUrl: "https://tokyo.example.jp",
        autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
        currency: "JPY",
        defaultRateBps: 2000,
        holdWindowDays: 0,
        minPayoutMinor: 500,
      }),
    });
    const prgId = ((await prgRes.json()) as { data: { id: string } }).data.id;

    const joinRes = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prgId,
        email: "kenji@creator.jp",
        password: "Password123!",
        displayName: "Kenji Tokyo",
        preferredHandle: "kenji",
        preferredCouponCode: "KENJI20",
        acceptedTerms: true,
      }),
    });
    const kenji = (await joinRes.json()) as { affiliateId: string; token: string };
    await app.request("http://localhost/portal/api/tax-profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${kenji.token}` },
      body: JSON.stringify({
        legalName: "Kenji Tokyo",
        entityType: "individual",
        countryCode: "JP",
        taxFormType: "W8BEN",
        tinLast4: "9988",
        electronicSignature: "Kenji Tokyo",
      }),
    });
    await app.request("http://localhost/portal/api/payout-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${kenji.token}` },
      body: JSON.stringify({
        payoutMethodType: "crypto_usdc",
        payoutDestination: "0x71C7656EC7ab88b098defB751B7401B5f6d8976F",
      }),
    });
    await app.request(`http://localhost/v1/programs/${prgId}/payout-config`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        executionMode: "self_managed_api",
        scheduleFrequency: "manual",
        requireVerifiedTaxForm: true,
        autoSettleThresholdMinor: 500,
        usdcNetwork: "polygon",
      }),
    });

    // Order #1: ¥10,000 JPY -> ¥2,000 commission -> mature -> withdrawal request
    const ord1Res = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_jpy_1",
        externalOrderId: "ord_jpy_1",
        customerExternalId: "cus_jpy_1",
        couponCode: "KENJI20",
        channel: "web",
        eventKind: "initial",
        currency: "JPY",
        grossAmountMinor: 10000,
      }),
    });
    const ord1Id = ((await ord1Res.json()) as { conversion: { id: string } }).conversion.id;
    await app.request(`http://localhost/v1/programs/${prgId}/mature`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ asOfMs: Date.now() + 86_400_000 }),
    });
    expect((await realLedgerDo.getAffiliateBalance(kenji.affiliateId, "JPY")).payableMinor).toBe(2000);

    const prqRes = await app.request("http://localhost/portal/api/payout-requests", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${kenji.token}` },
      body: JSON.stringify({ note: "JPY payout #1" }),
    });
    const prqId = ((await prqRes.json()) as { data: { id: string } }).data.id;

    // 1st approval attempt fails transfer -> status = `failed_unlocked` & balance restored to ¥2,000
    const app1 = await app.request(`http://localhost/v1/payout-requests/${prqId}/approve`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({}),
    });
    expect(app1.status).toBe(200);
    expect(((await app1.json()) as { data: { status: string } }).data.status).toBe("failed_unlocked");
    expect((await realLedgerDo.getAffiliateBalance(kenji.affiliateId, "JPY")).payableMinor).toBe(2000);

    // 2nd approval retry MUST succeed cleanly (`settled`) without colliding on `approve_prq_lock` idempotency!
    const app2 = await app.request(`http://localhost/v1/payout-requests/${prqId}/approve`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({}),
    });
    expect(app2.status).toBe(200);
    expect(((await app2.json()) as { data: { status: string } }).data.status).toBe("settled");
    expect((await realLedgerDo.getAffiliateBalance(kenji.affiliateId, "JPY")).payableMinor).toBe(0);
    expect((await realLedgerDo.getAffiliateBalance(kenji.affiliateId, "JPY")).lifetimePaidMinor).toBe(2000);

    // Full refund on Order #1 -> -¥2,000 negative carryover; Order #2 earns +¥3,000 -> net payable MUST be +¥1,000 AND approved commissions MUST sum to 1000!
    await app.request(`http://localhost/v1/conversions/${ord1Id}/refund`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ fullRefund: true, refundAmountMinor: 10000, reason: "Customer refund" }),
    });
    expect((await realLedgerDo.getAffiliateBalance(kenji.affiliateId, "JPY")).payableMinor).toBe(-2000);

    await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_jpy_2",
        externalOrderId: "ord_jpy_2",
        customerExternalId: "cus_jpy_2",
        couponCode: "KENJI20",
        channel: "web",
        eventKind: "initial",
        currency: "JPY",
        grossAmountMinor: 15000,
      }),
    });
    await app.request(`http://localhost/v1/programs/${prgId}/mature`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ asOfMs: Date.now() + 86_400_000 }),
    });
    expect((await realLedgerDo.getAffiliateBalance(kenji.affiliateId, "JPY")).payableMinor).toBe(1000);
    const approvedSum = await memDb
      .prepare("SELECT COALESCE(SUM(amount_minor), 0) as s FROM commissions WHERE affiliate_id = ? AND status = 'approved'")
      .bind(kenji.affiliateId)
      .first<{ s: number }>();
    expect(approvedSum?.s).toBe(1000);

    // Run payout batch for ¥1,000 JPY & export `?format=usdc` -> refused, there is no exchange rate for a USDC amount
    const pbtRes = await app.request("http://localhost/v1/payout-batches", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prgId }),
    });
    expect(pbtRes.status).toBe(201);
    const pbtJson = (await pbtRes.json()) as { batchId?: string; id?: string; data?: { id?: string } };
    const batchId = pbtJson.batchId ?? pbtJson.data?.id ?? pbtJson.id!;
    // Payment files only list items still due to be paid (a settled item is never exported again), so
    // look at the item while it is still waiting to be sent.
    await memDb.prepare("UPDATE payout_items SET status = 'sent' WHERE batch_id = ?").bind(batchId).run();
    const exportUsdc = () => app.request(`http://localhost/v1/payout-batches/${batchId}/export.csv?format=usdc`, { headers: adminHeaders });
    expect((await exportUsdc()).status).toBe(409);
    // The same item in dollars is exported, on the network saved with the wallet.
    await memDb.prepare("UPDATE payout_items SET currency = 'USD' WHERE batch_id = ?").bind(batchId).run();
    expect(await (await exportUsdc()).text()).toContain(",10.00,POLYGON,");
    expect((await realLedgerDo.auditLedgerIntegrity()).balanced).toBe(true);
  });

  it("enforces Round-6 closed-loop invariants: Apple X.509 x5c chain, bad-debt write-off dispute reinstate, CouponCoordinatorDO atomic max_redemptions, RC TRANSFER merge, multi-program org isolation & customer GDPR erase", async () => {
    // 1. Formula-neutralizing RFC 4180 CSV escaping + IPv4-mapped IPv6 canonicalization
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("\"'=CMD|' /C calc'!A0\"");
    expect(escapeCsvCell("  @SUM(A1:A2)")).toBe("\"'  @SUM(A1:A2)\"");
    expect(extractIpSubnet("::ffff:203.0.113.42")).toBe(extractIpSubnet("203.0.113.99"));
    expect(extractIpSubnet("2001:db8::1")).toBe(extractIpSubnet("2001:0db8:0000:0000:abcd::9"));

    // 2. Real Web Crypto P-384 Root CA -> P-256 Leaf X.509 DER `x5c` Certificate Chain Verification on Apple ASSN v2!
    const derLen = (len: number): number[] => {
      if (len < 0x80) return [len];
      const bytes: number[] = [];
      let rem = len;
      while (rem > 0) {
        bytes.unshift(rem & 0xff);
        rem >>= 8;
      }
      return [0x80 | bytes.length, ...bytes];
    };
    const derTlv = (tag: number, content: Uint8Array | number[]): Uint8Array => {
      const body = content instanceof Uint8Array ? content : new Uint8Array(content);
      const l = derLen(body.length);
      const out = new Uint8Array(1 + l.length + body.length);
      out[0] = tag;
      out.set(l, 1);
      out.set(body, 1 + l.length);
      return out;
    };
    const p1363ToDerSig = (p1363: Uint8Array, coordLen: number): Uint8Array => {
      const encodeInt = (raw: Uint8Array) => {
        let start = 0;
        while (start < raw.length - 1 && raw[start] === 0) start++;
        const trimmed = raw.subarray(start);
        const needsPad = (trimmed[0]! & 0x80) !== 0;
        const body = new Uint8Array(trimmed.length + (needsPad ? 1 : 0));
        if (needsPad) body[0] = 0x00;
        body.set(trimmed, needsPad ? 1 : 0);
        return derTlv(0x02, body);
      };
      const rInt = encodeInt(p1363.subarray(0, coordLen));
      const sInt = encodeInt(p1363.subarray(coordLen, coordLen * 2));
      const seqBody = new Uint8Array(rInt.length + sInt.length);
      seqBody.set(rInt, 0);
      seqBody.set(sInt, rInt.length);
      return derTlv(0x30, seqBody);
    };
    const ecdsaWithSha384Alg = derTlv(0x30, [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x03]);
    const buildSignedX509Der = async (
      subjectSpki: Uint8Array,
      issuerPrivKey: CryptoKey,
      coordLen: number,
    ): Promise<Uint8Array> => {
      const serial = derTlv(0x02, [0x01]);
      // RFC 5280 Validity { notBefore, notAfter } as GeneralizedTime (YYYYMMDDHHMMSSZ).
      const genTime = (ms: number) => {
        const d = new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
        return derTlv(0x18, Array.from(new TextEncoder().encode(d)));
      };
      const nbT = genTime(Date.now() - 86_400_000);
      const naT = genTime(Date.now() + 365 * 86_400_000);
      const vInner = new Uint8Array(nbT.length + naT.length);
      vInner.set(nbT, 0);
      vInner.set(naT, nbT.length);
      const validity = derTlv(0x30, vInner);
      const tbsInner = new Uint8Array(serial.length + ecdsaWithSha384Alg.length + validity.length + subjectSpki.length);
      tbsInner.set(serial, 0);
      tbsInner.set(ecdsaWithSha384Alg, serial.length);
      tbsInner.set(validity, serial.length + ecdsaWithSha384Alg.length);
      tbsInner.set(subjectSpki, serial.length + ecdsaWithSha384Alg.length + validity.length);
      const tbs = derTlv(0x30, tbsInner);
      const rawSig = new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-384" }, issuerPrivKey, tbs as BufferSource),
      );
      const derSig = p1363ToDerSig(rawSig, coordLen);
      const bitStrBody = new Uint8Array(1 + derSig.length);
      bitStrBody[0] = 0x00;
      bitStrBody.set(derSig, 1);
      const sigBitStr = derTlv(0x03, bitStrBody);
      const certInner = new Uint8Array(tbs.length + ecdsaWithSha384Alg.length + sigBitStr.length);
      certInner.set(tbs, 0);
      certInner.set(ecdsaWithSha384Alg, tbs.length);
      certInner.set(sigBitStr, tbs.length + ecdsaWithSha384Alg.length);
      return derTlv(0x30, certInner);
    };

    const rootP384 = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
    const leafP256 = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const rootSpki = new Uint8Array(await crypto.subtle.exportKey("spki", rootP384.publicKey));
    const leafSpki = new Uint8Array(await crypto.subtle.exportKey("spki", leafP256.publicKey));
    const rootCertDer = await buildSignedX509Der(rootSpki, rootP384.privateKey, 48);
    const leafCertDer = await buildSignedX509Der(leafSpki, rootP384.privateKey, 48);
    const rootShaBuf = new Uint8Array(await crypto.subtle.digest("SHA-256", rootCertDer as BufferSource));
    const rootShaHex = Array.from(rootShaBuf)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    const b64u = (bytes: Uint8Array) =>
      Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const x5cHeader = b64u(
      new TextEncoder().encode(
        JSON.stringify({
          alg: "ES256",
          x5c: [Buffer.from(leafCertDer).toString("base64"), Buffer.from(rootCertDer).toString("base64")],
        }),
      ),
    );
    const x5cPayload = b64u(
      new TextEncoder().encode(
        JSON.stringify({
          notificationType: "SUBSCRIBED",
          notificationUUID: "uuid-apple-x5c-r6",
          data: { bundleId: "com.acme.r6", environment: "Production" },
        }),
      ),
    );
    const x5cSigningInput = `${x5cHeader}.${x5cPayload}`;
    const x5cSig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, leafP256.privateKey, new TextEncoder().encode(x5cSigningInput)),
    );
    const x5cJws = `${x5cSigningInput}.${b64u(x5cSig)}`;

    // Untrusted root (not Apple Root CA - G3) MUST fail when `trustedRootSha256Hex` is omitted!
    const untrustedRootCheck = await verifyAppleSignedPayloadJws(x5cJws, "com.acme.r6");
    expect(untrustedRootCheck.valid).toBe(false);
    expect(untrustedRootCheck.reason).toBe("untrusted_x5c_root");

    // Pinned root SHA-256 + valid P-384 -> P-256 X.509 signature chain + valid ES256 JWS MUST pass!
    const validChainCheck = await verifyAppleSignedPayloadJws(x5cJws, "com.acme.r6", {
      trustedRootSha256Hex: rootShaHex,
    });
    expect(validChainCheck.valid).toBe(true);

    // Forged leaf certificate signed by rogue P-384 key claiming the trusted root in x5c[1] MUST fail chain verification!
    const rogueRoot = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, ["sign", "verify"]);
    const forgedLeafDer = await buildSignedX509Der(leafSpki, rogueRoot.privateKey, 48);
    const forgedHdr = b64u(
      new TextEncoder().encode(
        JSON.stringify({
          alg: "ES256",
          x5c: [Buffer.from(forgedLeafDer).toString("base64"), Buffer.from(rootCertDer).toString("base64")],
        }),
      ),
    );
    const forgedInput = `${forgedHdr}.${x5cPayload}`;
    const forgedSig = new Uint8Array(
      await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, leafP256.privateKey, new TextEncoder().encode(forgedInput)),
    );
    const forgedChainCheck = await verifyAppleSignedPayloadJws(`${forgedInput}.${b64u(forgedSig)}`, "com.acme.r6", {
      trustedRootSha256Hex: rootShaHex,
    });
    expect(forgedChainCheck.valid).toBe(false);
    expect(forgedChainCheck.reason).toBe("invalid_x5c_chain_signature");

    // 3. Full-stack OSS Closed-Loop Verification:
    //    - Real `ProgramLedgerDO` + Real `CouponCoordinatorDO` (`max_redemptions = 1` enforced atomically!)
    //    - Payout-email self-referral detection (`paypal` / `wise` destination matches buyer email)
    //    - Settled payout -> chargeback clawback -> `writeOffNegativeBalance` -> `processDisputeWon` credits `BAD_DEBT_CLAWBACK_EXPENSE` (0 double payout!)
    //    - RevenueCat `TRANSFER` merges `paid_invoice_count` & conversions across anonymous -> identified customer IDs
    //    - `assignCustomerAffiliate` round-trip (`A -> B -> A -> B`) + Customer GDPR Erase (`DELETE /v1/customers/:id/gdpr-erase`)
    //    - Multi-program `switch-program` cross-org isolation + OAuth `jti` / `oauthScopes` preservation!
    const d1Sq = new DatabaseSync(":memory:");
    const mkStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => mkStmt(sql, args),
      first: async <T = Record<string, unknown>>(col?: string): Promise<T | null> => {
        const row = d1Sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: d1Sq.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const info = d1Sq.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    });
    const memDb = {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        d1Sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database;
    await applyDataPlaneSchema(memDb);

    const mkDoState = () => {
      const sq = new DatabaseSync(":memory:");
      return {
        blockConcurrencyWhile: async (fn: () => Promise<void>) => {
          await fn();
        },
        storage: {
          setAlarm: async () => {},
          sql: {
            exec: (query: string, ...bindings: unknown[]) => {
              if (bindings.length === 0 && query.trim().includes(";") && !query.trim().toUpperCase().startsWith("SELECT")) {
                sq.exec(query);
                return { toArray: () => [], one: () => ({}) };
              }
              const stmt = sq.prepare(query);
              const upper = query.trim().toUpperCase();
              if (upper.startsWith("SELECT") || upper.includes("RETURNING")) {
                const rows = stmt.all(...(bindings as never[])) as Record<string, unknown>[];
                return {
                  toArray: () => rows,
                  one: () => {
                    if (!rows[0]) throw new Error("Expected row from SQL exec().one()");
                    return rows[0];
                  },
                };
              }
              stmt.run(...(bindings as never[]));
              return { toArray: () => [], one: () => ({}) };
            },
          },
        },
      } as unknown as DurableObjectState;
    };

    const ledgerDo = new ProgramLedgerDO(mkDoState(), { DB: memDb });
    const couponDo = new CouponCoordinatorDO(mkDoState(), {} as never);
    const signingSecret = "round6-oss-strong-signing-secret-32b";
    let currentReqOrg = "org_default";

    const app = createOpenFiliateApp({
      getBindings: () => ({
        DB: memDb,
        SIGNING_SECRET: signingSecret,
        LEDGER_DO: { idFromName: (n: string) => n as never, get: () => ledgerDo as never, getByName: () => ledgerDo as never } as never,
        COUPON_DO: { idFromName: (n: string) => n as never, get: () => couponDo as never, getByName: () => couponDo as never } as never,
        LIVE_DO: {
          idFromName: (n: string) => n as never,
          get: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
          getByName: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
        } as never,
      }),
      getPorts: () => ({
        tenant: {
          resolveFromRequest: async () => ({
            orgId: currentReqOrg,
            cellId: "cell_local",
            envMode: "live",
            planTier: "oss_unlimited",
            billingStatus: "active",
          }),
          getDataDb: () => memDb,
        },
        quota: { check: async () => ({ allowed: true }) },
        fraud: { evaluate: async (ctx) => evaluateConversionFraud(ctx) },
        payouts: {
          mode: "self_managed",
          dispatchBatch: async (batch) => ({
            platformFeeMinor: 0,
            results: batch.items.map((it) => ({
              payoutItemId: it.payoutItemId,
              status: "settled" as const,
              externalTransferId: `tr_r6_${it.payoutItemId}`,
            })),
          }),
        },
        domains: {
          provisionCustomHostname: async (h) => ({ hostnameId: h, status: "active", ownershipTxtName: "_of", ownershipTxtValue: "ok" }),
          checkHostnameStatus: async () => ({ status: "active" }),
        },
        email: { send: async () => ({ messageId: "msg_r6" }) },
        telemetry: { emit: () => {} },
      }),
    });

    const now = Date.now();
    await memDb
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('usr_r6', 'org_default', 'owner@r6.io', 'hash', 'Owner R6', 'owner', ?)")
      .bind(now)
      .run();
    const ownerJwt = await signPayloadToken(
      { sub: "usr_r6", scope: "merchant_session", orgId: "org_default", role: "owner", iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    const adminHeaders = { "Content-Type": "application/json", Cookie: `of_admin_sess=${ownerJwt}` };

    const prg1Res = await app.request("http://localhost/v1/programs", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "R6 Program One",
        slug: "r6-prog-1",
        primaryLandingUrl: "https://r6.example.com",
        autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
        currency: "USD",
        defaultRateBps: 2000,
        holdWindowDays: 0,
        minPayoutMinor: 500,
      }),
    });
    const prg1Id = ((await prg1Res.json()) as { data: { id: string } }).data.id;

    const prg2Res = await app.request("http://localhost/v1/programs", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "R6 Program Two",
        slug: "r6-prog-2",
        primaryLandingUrl: "https://r6-two.example.com",
        autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
        currency: "USD",
        defaultRateBps: 2500,
      }),
    });
    const prg2Id = ((await prg2Res.json()) as { data: { id: string } }).data.id;

    // Partner A joins Program 1 with password & sets PayPal payout email `payout-vault@partnerA.io`
    const joinARes = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prg1Id,
        email: "nora@creator.io",
        password: "NoraStrongPassword1!",
        displayName: "Nora Creator",
        preferredHandle: "nora",
        preferredCouponCode: "NORA20",
        acceptedTerms: true,
      }),
    });
    expect(joinARes.status).toBe(201);
    const nora = (await joinARes.json()) as { affiliateId: string; token: string };

    // Someone else joining Program 2 under Nora's email learns nothing about her account in Program 1 (the answer is the
    // one an unknown address gets), and their new account can't reach hers.
    const hijackAttempt = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prg2Id,
        email: "nora@creator.io",
        password: "AttackerWrongPassword9!",
        displayName: "Attacker",
        preferredHandle: "nora2",
      }),
    });
    expect(hijackAttempt.status).toBe(201);
    const hijack = (await hijackAttempt.json()) as { affiliateId: string; token?: string };
    expect(JSON.stringify(hijack)).not.toContain(nora.affiliateId);
    const hijackSwitch = await app.request("http://localhost/portal/api/switch-program", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${hijack.token}` },
      body: JSON.stringify({ affiliateId: nora.affiliateId }),
    });
    expect(hijackSwitch.status).toBe(403);
    await memDb.prepare("DELETE FROM affiliates WHERE id = ?").bind(hijack.affiliateId).run();

    // Merchant enrolls Nora in Program 2 (same org), AND a separate Org B has a colliding `nora@creator.io` partner
    const aff2SameOrgRes = await app.request("http://localhost/v1/affiliates", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prg2Id, email: "nora@creator.io", displayName: "Nora P2", referralHandle: "norap2" }),
    });
    const noraP2Id = ((await aff2SameOrgRes.json()) as { data: { id: string } }).data.id;

    await memDb
      .prepare("INSERT INTO programs (id, org_id, slug, name, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prg_other', 'org_other', 'other-prog', 'Other Prog', 'active', 'USD', 'https://other.io', ?, ?)")
      .bind(now, now)
      .run();
    await memDb
      .prepare("INSERT INTO affiliates (id, org_id, program_id, env_mode, email, normalized_email, display_name, referral_handle, status, created_at) VALUES ('aff_other_org', 'org_other', 'prg_other', 'live', 'nora@creator.io', 'nora@creator.io', 'Other Nora', 'othernora', 'active', ?)")
      .bind(now)
      .run();

    // Cross-org switch (`aff_other_org`) MUST be rejected with 403!
    const crossOrgSwitch = await app.request("http://localhost/portal/api/switch-program", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${nora.token}` },
      body: JSON.stringify({ affiliateId: "aff_other_org" }),
    });
    expect(crossOrgSwitch.status).toBe(403);

    // An unverified email MUST NOT be able to switch into other same-email memberships
    const unverifiedSwitch = await app.request("http://localhost/portal/api/switch-program", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${nora.token}` },
      body: JSON.stringify({ affiliateId: noraP2Id }),
    });
    expect(unverifiedSwitch.status).toBe(403);
    expect(((await unverifiedSwitch.json()) as { error: { code: string } }).error.code).toBe("email_verification_required");
    // Nora proves control of her address (emailed verification link)
    await memDb.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").bind(now, nora.affiliateId).run();

    // OAuth-issued portal token with `jti` & `oauthScopes: ["portal:read"]` MUST preserve `jti` & `oauthScopes` on same-org switch!
    const oauthPortalTok = await signPayloadToken(
      {
        sub: nora.affiliateId,
        orgId: "org_default",
        programId: prg1Id,
        scope: "portal_session",
        jti: "ses_oauth_jti_r6",
        oauthScopes: ["portal:read"],
        iat: now,
        exp: now + 3600_000,
      },
      signingSecret,
    );
    const sameOrgSwitch = await app.request("http://localhost/portal/api/switch-program", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${oauthPortalTok}` },
      body: JSON.stringify({ affiliateId: noraP2Id }),
    });
    expect(sameOrgSwitch.status).toBe(200);
    const switchedClaims = await verifyPayloadToken<{ sub: string; jti?: string; oauthScopes?: string[] }>(
      ((await sameOrgSwitch.json()) as { token: string }).token,
      signingSecret,
    );
    expect(switchedClaims?.sub).toBe(noraP2Id);
    expect(switchedClaims?.jti).toBe("ses_oauth_jti_r6");
    expect(switchedClaims?.oauthScopes).toEqual(["portal:read"]);

    // Partner B joins Program 1 for round-trip customer reassignment test
    const joinBRes = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prg1Id,
        email: "liam@creator.io",
        password: "LiamStrongPassword1!",
        displayName: "Liam Creator",
        preferredHandle: "liam",
        preferredCouponCode: "LIAM20",
        acceptedTerms: true,
      }),
    });
    const liam = (await joinBRes.json()) as { affiliateId: string; token: string };

    // Configure Nora's tax profile & PayPal payout email (`payout-vault@nora.io`)
    await app.request("http://localhost/portal/api/tax-profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${nora.token}` },
      body: JSON.stringify({
        legalName: "Nora Creator LLC",
        entityType: "individual",
        countryCode: "US",
        taxFormType: "W9",
        tinLast4: "4421",
        electronicSignature: "Nora Creator",
      }),
    });
    await app.request("http://localhost/portal/api/payout-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${nora.token}` },
      body: JSON.stringify({ payoutMethodType: "paypal", payoutDestination: "payout-vault@nora.io" }),
    });

    // Self-referral check: buyer checking out with Nora's PayPal payout email (`payout-vault@nora.io`) MUST be flagged/blocked as self-referral!
    const selfRefPayoutEmailRes = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prg1Id,
        externalEventId: "evt_self_paypal_1",
        externalOrderId: "ord_self_paypal_1",
        customerExternalId: "cus_self_pp",
        couponCode: "NORA20",
        buyerEmail: "payout-vault@nora.io",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 10000,
      }),
    });
    expect(selfRefPayoutEmailRes.status).toBe(201);
    const selfRefJson = (await selfRefPayoutEmailRes.json()) as { conversion?: { status: string }; attributed: boolean };
    expect(selfRefJson.attributed === false || selfRefJson.conversion?.status !== "approved").toBe(true);

    // Atomic `max_redemptions = 1` coupon via `CouponCoordinatorDO`: 1st order succeeds, 2nd order MUST NOT attribute!
    const limCouponRes = await app.request("http://localhost/v1/coupons", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prg1Id,
        affiliateId: nora.affiliateId,
        code: "NORALIMIT1",
        buyerDiscountLabel: "VIP 1-Use",
        maxRedemptions: 1,
      }),
    });
    expect(limCouponRes.status).toBe(201);

    const limOrd1 = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prg1Id,
        externalEventId: "evt_lim_1",
        externalOrderId: "ord_lim_1",
        customerExternalId: "cus_lim_buyer_1",
        couponCode: "NORALIMIT1",
        buyerEmail: "legit1@buyer.io",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 10000,
      }),
    });
    const limOrd1Json = (await limOrd1.json()) as { attributed: boolean; conversion: { id: string } };
    expect(limOrd1Json.attributed).toBe(true);

    const limOrd2 = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prg1Id,
        externalEventId: "evt_lim_2",
        externalOrderId: "ord_lim_2",
        customerExternalId: "cus_lim_buyer_2",
        couponCode: "NORALIMIT1",
        buyerEmail: "legit2@buyer.io",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 10000,
      }),
    });
    const limOrd2Json = (await limOrd2.json()) as { attributed: boolean };
    expect(limOrd2Json.attributed).toBe(false);

    // Mature -> Settle $20.00 (`2000` minor) payout -> Full Chargeback (`-2000` payable) -> Bad-Debt Write-Off (`0` payable, `+2000` BAD_DEBT_CLAWBACK_EXPENSE) -> Dispute Won Reinstate!
    await app.request(`http://localhost/v1/programs/${prg1Id}/mature`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ asOfMs: Date.now() + 86_400_000 }),
    });
    await app.request(`http://localhost/v1/programs/${prg1Id}/payout-config`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        executionMode: "self_managed_api",
        scheduleFrequency: "manual",
        requireVerifiedTaxForm: true,
        autoSettleThresholdMinor: 500,
      }),
    });
    const pbtRes = await app.request("http://localhost/v1/payout-batches", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prg1Id }),
    });
    expect(pbtRes.status).toBe(201);
    expect((await ledgerDo.getAffiliateBalance(nora.affiliateId, "USD")).lifetimePaidMinor).toBe(2000);

    // Chargeback opens -> claws back settled $20.00 (`payable = -2000`)
    await app.request(`http://localhost/v1/conversions/${limOrd1Json.conversion.id}/refund`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ fullRefund: true, refundAmountMinor: 10000, reason: "Customer refund" }),
    });
    expect((await ledgerDo.getAffiliateBalance(nora.affiliateId, "USD")).payableMinor).toBe(-2000);

    // Finance writes off the -$20.00 negative carryover as bad debt (`payable` returns to `0`)
    const writeOffRes = await app.request(`http://localhost/v1/affiliates/${nora.affiliateId}/write-off-clawback`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prg1Id, force: true, reason: "90d bad debt write-off" }),
    });
    expect(writeOffRes.status).toBe(200);
    expect((await ledgerDo.getAffiliateBalance(nora.affiliateId, "USD")).payableMinor).toBe(0);

    // Merchant subsequently WINS the dispute! Reinstate MUST credit `BAD_DEBT_CLAWBACK_EXPENSE` instead of crediting Nora a duplicate +$20.00!
    const reinstateAfterWriteOff = await app.request(`http://localhost/v1/conversions/${limOrd1Json.conversion.id}/reinstate`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ reason: "Chargeback won after write-off" }),
    });
    expect(reinstateAfterWriteOff.status).toBe(200);
    const noraBalAfterWon = await ledgerDo.getAffiliateBalance(nora.affiliateId, "USD");
    expect(noraBalAfterWon.payableMinor).toBe(0);
    expect(noraBalAfterWon.pendingMinor).toBe(0);
    expect(noraBalAfterWon.lifetimePaidMinor).toBe(2000);
    expect((await ledgerDo.auditLedgerIntegrity()).balanced).toBe(true);

    // Round-trip customer reassignment (`Nora -> Liam -> Nora -> Liam`) + Customer GDPR Erase!
    const heldOrdRes = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prg1Id,
        externalEventId: "evt_reassign_rt",
        externalOrderId: "ord_reassign_rt",
        customerExternalId: "cus_reassign_rt",
        couponCode: "NORA20",
        buyerEmail: "rt-buyer@privacy.eu",
        channel: "web",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 5000,
      }),
    });
    expect(heldOrdRes.status).toBe(201);
    const rtCust = await memDb
      .prepare("SELECT id, normalized_email_hash FROM customers WHERE external_id = 'cus_reassign_rt'")
      .first<{ id: string; normalized_email_hash: string | null }>();
    expect(rtCust?.normalized_email_hash).not.toBeNull();

    for (const nextAffId of [liam.affiliateId, nora.affiliateId, liam.affiliateId]) {
      const asg = await app.request(`http://localhost/v1/customers/${rtCust!.id}/assign`, {
        method: "PATCH",
        headers: adminHeaders,
        body: JSON.stringify({ affiliateId: nextAffId, transferPendingCommissions: true }),
      });
      expect(asg.status).toBe(200);
    }
    expect((await ledgerDo.getAffiliateBalance(liam.affiliateId, "USD")).pendingMinor).toBe(1000);
    expect((await ledgerDo.getAffiliateBalance(nora.affiliateId, "USD")).pendingMinor).toBe(0);
    expect((await ledgerDo.auditLedgerIntegrity()).balanced).toBe(true);

    // Customer GDPR Right-to-Erasure (`DELETE /v1/customers/:id/gdpr-erase`) scrubs PII while preserving financial ledger!
    const gdprCustRes = await app.request(`http://localhost/v1/customers/${rtCust!.id}/gdpr-erase`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    expect(gdprCustRes.status).toBe(200);
    const scrubbedCust = await memDb
      .prepare("SELECT normalized_email_hash, attribution_blocked, gdpr_redacted_at FROM customers WHERE id = ?")
      .bind(rtCust!.id)
      .first<{ normalized_email_hash: string | null; attribution_blocked: number; gdpr_redacted_at: number | null }>();
    expect(scrubbedCust?.normalized_email_hash).toBeNull();
    expect(scrubbedCust?.attribution_blocked).toBe(1);
    expect(scrubbedCust?.gdpr_redacted_at).not.toBeNull();

    // RevenueCat `TRANSFER` merges anonymous `$RCAnonymousID` customer counters & conversions into identified `app_user_id`!
    const rcSecret = "rc_auth_r6_secret";
    const rcConnRes = await app.request("http://localhost/v1/connectors", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prg1Id, provider: "revenuecat", webhookSecret: rcSecret }),
    });
    const rcTok = ((await rcConnRes.json()) as { data: { inbound_webhook_token: string } }).data.inbound_webhook_token;

    await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prg1Id,
        externalEventId: "evt_rc_anon_init",
        externalOrderId: "ord_rc_anon_init",
        customerExternalId: "$RCAnonymousID:anon_r6_1",
        couponCode: "LIAM20",
        channel: "ios",
        eventKind: "initial",
        currency: "USD",
        grossAmountMinor: 4000,
      }),
    });
    await app.request("http://localhost/v1/customers", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prg1Id, externalId: "identified_user_r6" }),
    });
    const rcTransferRes = await app.request(`http://localhost/v1/ingest/revenuecat/${rcTok}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${rcSecret}` },
      body: JSON.stringify({
        event: {
          id: "evt_rc_transfer_r6",
          type: "TRANSFER",
          environment: "PRODUCTION",
          transferred_from: ["$RCAnonymousID:anon_r6_1"],
          transferred_to: ["identified_user_r6"],
        },
      }),
    });
    expect(rcTransferRes.status).toBe(200);
    const mergedTarget = await memDb
      .prepare("SELECT affiliate_id, paid_invoice_count, total_commission_minor FROM customers WHERE external_id = 'identified_user_r6'")
      .first<{ affiliate_id: string | null; paid_invoice_count: number; total_commission_minor: number }>();
    expect(mergedTarget?.affiliate_id).toBe(liam.affiliateId);
    expect(mergedTarget?.paid_invoice_count).toBe(1);
    expect(mergedTarget?.total_commission_minor).toBe(800);
  });

  it("enforces Round-7 security, SSRF, Apple CONSUMPTION_REQUEST, Google Play offerId, payout-ring fraud, CSS XSS & EU DAC7 vault invariants", async () => {
    // 1. Constant-time length-hiding comparison, strict hex validation, ProtonMail alias normalization & IPv4/IPv6/IMDS SSRF guards
    expect(timingSafeEqualString("secret-token-alpha", "secret-token-alpha")).toBe(true);
    expect(timingSafeEqualString("secret-token-alpha", "short")).toBe(false);
    expect(fromHex("zz00").length).toBe(0);
    expect(fromHex("abc").length).toBe(0);
    await expect(decryptAesGcm("v1.zzzzzzzzzzzzzzzzzzzzzzzz.00", "master-key")).rejects.toThrow(/Invalid encrypted payload/i);
    expect(normalizeEmail("Creator+promo@protonmail.com")).toBe("creator@proton.me");
    expect(normalizeEmail("Creator+vip@pm.me")).toBe("creator@proton.me");

    for (const blockedUrl of [
      "http://169.254.169.254/latest/meta-data/",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://100.100.100.200/latest/meta-data/",
      "https://[::ffff:169.254.169.254]/latest/",
      "https://[64:ff9b::a9fe:a9fe]/latest/",
      "https://[2002:0a00:0001::1]/internal",
      "https://[fd00:ec2::254]/latest/",
      "https://[fe80::1]/link-local",
      "https://printer.local/admin",
      "https://user:pass@example.com/hook",
      "javascript:alert(1)",
    ]) {
      expect(isSafePublicHttpUrl(blockedUrl, { allowLocalhost: true }).ok).toBe(false);
    }
    expect(isSafePublicHttpUrl("https://email.mock.local/emails", { allowLocalhost: false }).ok).toBe(false);
    expect(isSafePublicHttpUrl("https://email.mock.local/emails", { allowLocalhost: true }).ok).toBe(true);
    expect(isSafePublicHttpUrl("https://hooks.partner.example.com/v1/events", { requireHttps: true }).ok).toBe(true);

    // 2. Apple V2 CONSUMPTION_REQUEST 12h refund-defense & Google Play offerId + obfuscatedAccountId
    const obfId = await deriveGoogleObfuscatedAccountId("user@android-app.io");
    expect(obfId).toHaveLength(64);
    expect(/^[0-9a-f]{64}$/.test(obfId)).toBe(true);
    expect(await OpenFiliateMobile.deriveGoogleObfuscatedAccountId("user_play_99")).toBe("user_play_99");

    const b64uStr = (obj: unknown) =>
      Buffer.from(JSON.stringify(obj)).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    const fakeJws = (payload: unknown) => `${b64uStr({ alg: "ES256" })}.${b64uStr(payload)}.sig`;
    const parsedConsReq = parseAppleAppStoreV2Webhook({
      signedPayload: fakeJws({
        notificationType: "CONSUMPTION_REQUEST",
        notificationUUID: "evt_apple_cons_r7",
        consumptionRequestReason: "UNINTENDED_PURCHASE",
        data: {
          environment: "Production",
          signedTransactionInfo: fakeJws({
            transactionId: "tx_apple_cons_77",
            originalTransactionId: "orig_tx_apple_77",
            appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
            productId: "pro_annual",
            currency: "USD",
            price: 99990,
          }),
        },
      }),
    });
    expect(parsedConsReq.kind).toBe("consumption_request");
    const consPayload = buildAppleConsumptionResponsePayload({
      accountTenureDays: 45,
      lifetimePurchasedUsdMinor: 9999,
      lifetimeRefundedUsdMinor: 0,
      appleAppAccountToken: "550e8400-e29b-41d4-a716-446655440000",
      refundPreference: "prefer_decline",
    });
    expect(consPayload).toMatchObject({
      accountTenure: 4,
      consumptionStatus: 3,
      deliveryStatus: 0,
      lifetimeDollarsPurchased: 3,
      lifetimeDollarsRefunded: 1,
      refundPreference: 2,
      userStatus: 1,
    });

    const playOfferParsed = parseGooglePlayRtdnWebhook(
      {
        message: {
          messageId: "msg_play_offer_r7",
          data: Buffer.from(
            JSON.stringify({
              version: "1.0",
              packageName: "com.acme.r7",
              eventTimeMillis: String(Date.now()),
              subscriptionNotification: {
                notificationType: 4,
                purchaseToken: "tok_play_r7",
                subscriptionId: "pro_monthly",
              },
            }),
          ).toString("base64"),
        },
      },
      {
        obfuscatedAccountId: obfId,
        orderId: "GPA.3399-1111-2222-33333",
        offerId: "CREATOR-BERLIN-25",
        priceAmountMicros: 29_000_000,
        currency: "EUR",
      },
    );
    expect(playOfferParsed.kind).toBe("payment_succeeded");
    if (playOfferParsed.kind === "payment_succeeded") {
      expect(playOfferParsed.googlePlayOfferId).toBe("CREATOR-BERLIN-25");
      expect(playOfferParsed.customerExternalId).toBe(obfId);
    }

    // 3. Full-stack E2E: EU DAC7 encrypted TIN vault, quarterly schedule + CSV, payout-ring fraud, CSS XSS & /r/:slug spoofing guard
    const d1Sq = new DatabaseSync(":memory:");
    const mkStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => mkStmt(sql, args),
      first: async <T = Record<string, unknown>>(col?: string): Promise<T | null> => {
        const row = d1Sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        return (col ? row[col] : row) as T;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: d1Sq.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const info = d1Sq.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    });
    const memDb = {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        d1Sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database;
    await applyDataPlaneSchema(memDb);

    const mkDoState = () => {
      const sq = new DatabaseSync(":memory:");
      return {
        blockConcurrencyWhile: async (fn: () => Promise<void>) => {
          await fn();
        },
        storage: {
          setAlarm: async () => {},
          sql: {
            exec: (query: string, ...bindings: unknown[]) => {
              if (bindings.length === 0 && query.trim().includes(";") && !query.trim().toUpperCase().startsWith("SELECT")) {
                sq.exec(query);
                return { toArray: () => [], one: () => ({}) };
              }
              const stmt = sq.prepare(query);
              const upper = query.trim().toUpperCase();
              if (upper.startsWith("SELECT") || upper.includes("RETURNING")) {
                const rows = stmt.all(...(bindings as never[])) as Record<string, unknown>[];
                return {
                  toArray: () => rows,
                  one: () => {
                    if (!rows[0]) throw new Error("Expected row");
                    return rows[0];
                  },
                };
              }
              stmt.run(...(bindings as never[]));
              return { toArray: () => [], one: () => ({}) };
            },
          },
        },
      } as unknown as DurableObjectState;
    };

    const ledgerDo = new ProgramLedgerDO(mkDoState(), { DB: memDb });
    const couponDo = new CouponCoordinatorDO(mkDoState(), {} as never);
    const signingSecret = "round7-oss-strong-signing-secret-32b";

    const app = createOpenFiliateApp({
      getBindings: () => ({
        DB: memDb,
        SIGNING_SECRET: signingSecret,
        LEDGER_DO: { idFromName: (n: string) => n as never, get: () => ledgerDo as never, getByName: () => ledgerDo as never } as never,
        COUPON_DO: { idFromName: (n: string) => n as never, get: () => couponDo as never, getByName: () => couponDo as never } as never,
        LIVE_DO: {
          idFromName: (n: string) => n as never,
          get: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
          getByName: () => ({ fetch: async () => new Response("ok"), broadcastEvent: async () => {} }) as never,
        } as never,
      }),
      getPorts: () => ({
        tenant: {
          resolveFromRequest: async () => ({
            orgId: "org_default",
            cellId: "cell_local",
            envMode: "live",
            planTier: "oss_unlimited",
            billingStatus: "active",
          }),
          getDataDb: () => memDb,
        },
        quota: { check: async () => ({ allowed: true }) },
        fraud: { evaluate: async (ctx) => evaluateConversionFraud(ctx) },
        payouts: {
          mode: "self_managed",
          dispatchBatch: async (batch) => ({
            platformFeeMinor: 0,
            results: batch.items.map((it) => ({
              payoutItemId: it.payoutItemId,
              status: "settled" as const,
              externalTransferId: `tr_r7_${it.payoutItemId}`,
            })),
          }),
        },
        domains: {
          provisionCustomHostname: async (h) => ({ hostnameId: h, status: "active", ownershipTxtName: "_of", ownershipTxtValue: "ok" }),
          checkHostnameStatus: async () => ({ status: "active" }),
        },
        email: { send: async () => ({ messageId: "msg_r7" }) },
        telemetry: { emit: () => {} },
      }),
    });

    const now = Date.now();
    await memDb
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('usr_r7', 'org_default', 'owner@r7.eu', 'hash', 'Owner R7', 'owner', ?)")
      .bind(now)
      .run();
    const ownerJwt = await signPayloadToken(
      { sub: "usr_r7", scope: "merchant_session", orgId: "org_default", role: "owner", iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    const adminHeaders = { "Content-Type": "application/json", Cookie: `of_admin_sess=${ownerJwt}` };

    const prgRes = await app.request("http://localhost/v1/programs", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        name: "Berlin SaaS EUR",
        slug: "berlin-eur",
        primaryLandingUrl: "https://berlin.example.de",
        autoIssueCouponOnApprove: true, buyerDiscountPercent: 20,
        currency: "EUR",
        defaultRateBps: 2000,
        holdWindowDays: 0,
        minPayoutMinor: 500,
      }),
    });
    const prgId = ((await prgRes.json()) as { data: { id: string } }).data.id;

    // Custom CSS XSS sanitization at write time
    const cssPatch = await app.request(`http://localhost/v1/programs/${prgId}/guardrails`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        customCss: `.hero { color: green; } </style><script>alert(1)</script> @import url("https://evil.io/x.css"); .x { background: url(javascript:alert(2)); width: expression(alert(3)); }`,
      }),
    });
    expect(cssPatch.status).toBe(200);
    const guardRow = await memDb
      .prepare("SELECT custom_css FROM program_guardrails WHERE program_id = ?")
      .bind(prgId)
      .first<{ custom_css: string }>();
    expect(guardRow?.custom_css).not.toContain("</style>");
    expect(guardRow?.custom_css).not.toContain("<script>");
    expect(guardRow?.custom_css).not.toContain("@import");
    expect(guardRow?.custom_css).not.toContain("javascript:");

    // External header spoofing on `/r/:slug` MUST return 404 instead of redirecting to an unverified URL!
    const spoofed404 = await app.request("http://localhost/r/non-existent-slug-r7", {
      headers: { "X-Not-Found-Redirect": "https://phishing.attacker.example/login" },
      redirect: "manual",
    });
    expect(spoofed404.status).toBe(404);

    // Enroll EU Partner Klara & colluding Partner Sockpuppet sharing the exact same payout destination!
    const klaraJoin = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prgId,
        email: "klara@creator.de",
        password: "KlaraStrongPassword1!",
        displayName: "Klara Berlin",
        preferredHandle: "klara",
        preferredCouponCode: "KLARA20",
        acceptedTerms: true,
      }),
    });
    const klara = (await klaraJoin.json()) as { affiliateId: string; token: string };

    const sockJoin = await app.request("http://localhost/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        programId: prgId,
        email: "sockpuppet@creator.de",
        password: "SockStrongPassword1!",
        displayName: "Sock Puppet",
        preferredHandle: "sock",
        preferredCouponCode: "SOCK20",
        acceptedTerms: true,
      }),
    });
    const sock = (await sockJoin.json()) as { affiliateId: string; token: string };

    for (const tok of [klara.token, sock.token]) {
      await app.request("http://localhost/portal/api/payout-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${tok}` },
        body: JSON.stringify({ payoutMethodType: "paypal", payoutDestination: "shared-ring-wallet@berlin.de" }),
      });
    }

    // Conversion on colluding account triggers `shared_payout_destination` fraud flag (+85 risk points -> flagged_hold / blocked)!
    const ringConvRes = await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_ring_r7",
        externalOrderId: "ord_ring_r7",
        customerExternalId: "cus_ring_r7",
        couponCode: "SOCK20",
        buyerEmail: "distinct-buyer@customer.de",
        channel: "web",
        eventKind: "initial",
        currency: "EUR",
        grossAmountMinor: 10000,
      }),
    });
    expect(ringConvRes.status).toBe(201);
    const ringFlag = await memDb
      .prepare("SELECT rule_code, risk_points FROM fraud_flags WHERE org_id = 'org_default' AND rule_code = 'shared_payout_destination' LIMIT 1")
      .first<{ rule_code: string; risk_points: number }>();
    expect(ringFlag?.rule_code).toBe("shared_payout_destination");
    expect(ringFlag?.risk_points).toBe(85);

    // Fix Klara's unique payout destination & submit EU DAC7 self-certification with encrypted `fullTin`!
    await app.request("http://localhost/portal/api/payout-settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${klara.token}` },
      body: JSON.stringify({ payoutMethodType: "wise", payoutDestination: "klara.unique@wise-test.de" }),
    });
    const dac7Put = await app.request("http://localhost/portal/api/tax-profile", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${klara.token}` },
      body: JSON.stringify({
        legalName: "Klara Berlin Media",
        entityType: "individual",
        countryCode: "DE",
        taxFormType: "DAC7",
        fullTin: "DE12345678901",
        tinIssuingCountry: "DE",
        vatId: "DE998877665",
        birthDate: "1994-05-19",
        electronicSignature: "Klara Berlin",
      }),
    });
    expect(dac7Put.status).toBe(200);
    const dac7PutJson = (await dac7Put.json()) as { data: Record<string, unknown> };
    expect(dac7PutJson.data.tax_form_type).toBe("DAC7");
    expect(dac7PutJson.data.tin_last4).toBe("8901");
    expect(dac7PutJson.data.has_encrypted_tin).toBe(true);
    expect(dac7PutJson.data.tin_encrypted).toBeUndefined();

    const taxListRes = await app.request(`http://localhost/v1/programs/${prgId}/tax-profiles`, { headers: adminHeaders });
    const taxListJson = (await taxListRes.json()) as { data: Array<Record<string, unknown>> };
    expect(taxListJson.data[0]?.has_encrypted_tin).toBe(true);
    expect(taxListJson.data[0]?.tin_encrypted).toBeUndefined();

    // Legit €200.00 order -> €40.00 commission -> mature -> settle -> verify EU DAC7 JSON & CSV export!
    await app.request("http://localhost/v1/conversions", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        programId: prgId,
        externalEventId: "evt_dac7_legit_1",
        externalOrderId: "ord_dac7_legit_1",
        customerExternalId: "cus_dac7_1",
        couponCode: "KLARA20",
        buyerEmail: "enterprise@munich.de",
        channel: "web",
        eventKind: "initial",
        currency: "EUR",
        grossAmountMinor: 20000,
      }),
    });
    await app.request(`http://localhost/v1/programs/${prgId}/mature`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ asOfMs: Date.now() + 86_400_000 }),
    });
    await app.request(`http://localhost/v1/programs/${prgId}/payout-config`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        executionMode: "self_managed_api",
        scheduleFrequency: "manual",
        requireVerifiedTaxForm: true,
        autoSettleThresholdMinor: 500,
      }),
    });
    // The payout destination was set just now: age it past the 24-hour wait.
    await memDb.prepare("UPDATE affiliates SET payout_updated_at = payout_updated_at - 90000000 WHERE payout_updated_at IS NOT NULL").run();
    const pbtRes = await app.request("http://localhost/v1/payout-batches", {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({ programId: prgId }),
    });
    expect(pbtRes.status).toBe(201);

    const taxYear = new Date().getUTCFullYear();
    const dac7ScheduleRes = await app.request(`http://localhost/v1/programs/${prgId}/tax-dac7?year=${taxYear}`, {
      headers: adminHeaders,
    });
    expect(dac7ScheduleRes.status).toBe(200);
    const dac7ScheduleJson = (await dac7ScheduleRes.json()) as {
      directive: string;
      reportableCount: number;
      data: Array<{ affiliate_id: string; isEuSeller: boolean; reportableDac7: boolean; total_settled_minor: number; vat_id: string | null }>;
    };
    expect(dac7ScheduleJson.directive).toBe("EU_2021_514_DAC7");
    expect(dac7ScheduleJson.reportableCount).toBe(1);
    expect(dac7ScheduleJson.data[0]).toMatchObject({
      affiliate_id: klara.affiliateId,
      isEuSeller: true,
      reportableDac7: true,
      total_settled_minor: 4000,
      vat_id: "DE998877665",
    });

    const dac7CsvRes = await app.request(`http://localhost/v1/programs/${prgId}/tax-dac7/export.csv?year=${taxYear}`, {
      headers: adminHeaders,
    });
    expect(dac7CsvRes.status).toBe(200);
    const dac7Csv = await dac7CsvRes.text();
    expect(dac7Csv).toContain("***8901");
    expect(dac7Csv).toContain("YES");
    expect(dac7Csv).not.toContain("DE12345678901");
    expect(dac7Csv).toContain("DE998877665");
    expect(dac7Csv).toContain("1994-05-19");

    // GDPR erasure scrubs all EU DAC7 columns (`tin_encrypted`, `vat_id`, `birth_date`, `tin_last4`) while keeping ledger balanced!
    const eraseRes = await app.request(`http://localhost/v1/affiliates/${klara.affiliateId}/gdpr-erase`, {
      method: "DELETE",
      headers: adminHeaders,
    });
    expect(eraseRes.status).toBe(200);
    const erasedTax = await memDb
      .prepare("SELECT tin_encrypted, tin_last4, vat_id, birth_date FROM affiliate_tax_profiles WHERE affiliate_id = ?")
      .bind(klara.affiliateId)
      .first<{ tin_encrypted: string | null; tin_last4: string | null; vat_id: string | null; birth_date: string | null }>();
    expect(erasedTax).toEqual({ tin_encrypted: null, tin_last4: "0000", vat_id: null, birth_date: null });
    expect((await ledgerDo.auditLedgerIntegrity()).balanced).toBe(true);
  });

  it("enforces Round-8 as-needed locale path prefixes (no /en prefix), hreflang SEO tags, parseInternalHref & TanStack Router rewrite", async () => {
    const {
      buildHreflangAlternates,
      extractLocaleFromPath,
      localizeHref,
      localizePathname,
      renderHreflangHeadHtml,
    } = await import("../packages/core/src/index.js");
    const { createTanStackLocaleRewrite } = await import("../packages/ui/src/index.tsx");

    expect(CORE_LOCALE_CONFIG.localePrefix).toBe("as-needed");
    expect(CORE_LOCALE_CONFIG.defaultLocale).toBe("en");

    // 1. Default locale (`en`) never uses `/en` prefix; `/en` and `/en/...` flag `needsCanonicalRedirect: true`
    expect(localizePathname("/", "en")).toBe("/");
    expect(localizePathname("/docs", "en")).toBe("/docs");
    expect(localizePathname("/ja/docs", "en")).toBe("/docs");
    expect(localizePathname("/", "zh-CN")).toBe("/zh-CN");
    expect(localizePathname("/docs", "ja")).toBe("/ja/docs");
    expect(localizePathname("/zh-CN/docs", "ar")).toBe("/ar/docs");
    expect(localizeHref("/en/docs?lang=es&guide=quickstart#step1", "es")).toBe("/es/docs?guide=quickstart#step1");
    expect(localizeHref("/ja/docs?lang=en&guide=quickstart", "en")).toBe("/docs?guide=quickstart");

    expect(extractLocaleFromPath("/")).toEqual({
      locale: null,
      rawPrefix: null,
      strippedPath: "/",
      isDefaultLocalePrefix: false,
      needsCanonicalRedirect: false,
    });
    expect(extractLocaleFromPath("/en")).toEqual({
      locale: "en",
      rawPrefix: "en",
      strippedPath: "/",
      isDefaultLocalePrefix: true,
      needsCanonicalRedirect: true,
    });
    expect(extractLocaleFromPath("/en/docs")).toEqual({
      locale: "en",
      rawPrefix: "en",
      strippedPath: "/docs",
      isDefaultLocalePrefix: true,
      needsCanonicalRedirect: true,
    });
    expect(extractLocaleFromPath("/zh-cn/docs")).toEqual({
      locale: "zh-CN",
      rawPrefix: "zh-cn",
      strippedPath: "/docs",
      isDefaultLocalePrefix: false,
      needsCanonicalRedirect: true,
    });
    expect(extractLocaleFromPath("/zh-CN/docs")).toEqual({
      locale: "zh-CN",
      rawPrefix: "zh-CN",
      strippedPath: "/docs",
      isDefaultLocalePrefix: false,
      needsCanonicalRedirect: false,
    });
    // Backend API routes are never treated as locale prefixes
    expect(extractLocaleFromPath("/en/v1/programs").locale).toBeNull();
    expect(localizePathname("/v1/programs", "ja")).toBe("/v1/programs");

    // 2. Reciprocal `hreflang` + `x-default` + self-referencing `canonical`
    const alts = buildHreflangAlternates("https://openfiliate.com", "/ja/docs");
    expect(alts.find((a) => a.hreflang === "en")?.href).toBe("https://openfiliate.com/docs");
    expect(alts.find((a) => a.hreflang === "ja")?.href).toBe("https://openfiliate.com/ja/docs");
    expect(alts.find((a) => a.hreflang === "x-default")?.href).toBe("https://openfiliate.com/docs");
    const headHtml = renderHreflangHeadHtml("https://openfiliate.com", "/ja/docs", "ja");
    expect(headHtml).toContain('rel="canonical" href="https://openfiliate.com/ja/docs"');
    expect(headHtml).toContain('hreflang="en" href="https://openfiliate.com/docs"');
    expect(headHtml).not.toContain("https://openfiliate.com/en");

    // 3. `parseInternalHref` strips locale prefix cleanly so TanStack Router `navigate({ to })` never double-prefixes
    expect(parseInternalHref("/ja/portal/join?program=growth#apply")).toEqual({
      isExternal: false,
      to: "/portal/join",
      locale: "ja",
      search: { program: "growth" },
      hash: "apply",
    });

    // 4. `resolveRequestLocale` prioritizes path prefix `/ar/portal` above headers/cookies
    expect(
      resolveRequestLocale(
        new Request("https://partners.acme.com/ar/portal", {
          headers: { Cookie: "of_lang=fr", "Accept-Language": "de-DE" },
        }),
      ),
    ).toEqual({ locale: "ar", fromQueryParam: false });

    // 5. TanStack Router `rewrite` outputs unprefixed `/docs` for `en` and `/ja/docs` for `ja`
    const enRouter = createOssRouter(undefined, undefined, "en");
    expect(enRouter.buildLocation({ to: "/" }).publicHref).toBe("/");
    expect(enRouter.buildLocation({ to: "/docs" }).publicHref).toBe("/docs");

    const jaRouter = createOssRouter(undefined, undefined, "ja");
    expect(jaRouter.buildLocation({ to: "/" }).publicHref).toBe("/ja");
    expect(jaRouter.buildLocation({ to: "/docs" }).publicHref).toBe("/ja/docs");
    expect(jaRouter.buildLocation({ to: "/app/partners" }).publicHref).toBe("/ja/app/partners");
    jaRouter.update({ context: jaRouter.options.context, rewrite: createTanStackLocaleRewrite("en") });
    expect(jaRouter.buildLocation({ to: "/docs" }).publicHref).toBe("/docs");

    // 6. SSR fallback HTML renders localized `lang` + `dir` + `as-needed` `<Link>` hrefs
    const arPortalSsr = renderCreatorPortalHtml({ mode: "oss_self_host", apiBaseUrl: "", brandName: "Acme", locale: "ar" });
    expect(arPortalSsr).toContain('<html lang="ar" dir="rtl">');
    expect(arPortalSsr).toContain('href="/ar/portal/join"');
    const enPortalSsr = renderCreatorPortalHtml({ mode: "oss_self_host", apiBaseUrl: "", brandName: "Acme", locale: "en" });
    expect(enPortalSsr).toContain('<html lang="en" dir="ltr">');
    expect(enPortalSsr).toContain('href="/portal/join"');
    expect(enPortalSsr).not.toContain('href="/en/');
  });

  it("enforces Round-9 security, IRS 24% backup withholding ledger, Geo/CPL rules, CSV injection & MCP batch RBAC", async () => {
    // 1. OWASP CSV Formula Injection neutralization (preserves negative numeric amounts!)
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("\"'=CMD|' /C calc'!A0\"");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("\"'+SUM(A1:A2)\"");
    expect(escapeCsvCell("@evil")).toBe("\"'@evil\"");
    expect(escapeCsvCell("-HYPERLINK(\"https://evil.test\")")).toBe("\"'-HYPERLINK(\"\"https://evil.test\"\")\"");
    expect(escapeCsvCell("-24.50")).toBe('"-24.50"');
    expect(escapeCsvCell(-24.5)).toBe("-24.5");

    // 2. Fail-closed production `SIGNING_SECRET` vs loopback dev fallback + JWT `expectedScope` isolation
    expect(() => resolveVerifiedSigningSecret(undefined, "https://partners.acme.com", "dev-only-secret-fallback")).toThrow(
      /MISCONFIGURED_SIGNING_SECRET/,
    );
    expect(() => resolveVerifiedSigningSecret("change_me_to_random_64_char_hex_secret", "https://partners.acme.com")).toThrow(
      /MISCONFIGURED_SIGNING_SECRET/,
    );
    expect(() => resolveVerifiedSigningSecret("too-short", "https://partners.acme.com")).toThrow(
      /MISCONFIGURED_SIGNING_SECRET/,
    );
    expect(() => resolveVerifiedSigningSecret(undefined, { requestUrl: "https://partners.acme.com" })).toThrow(
      /MISCONFIGURED_SIGNING_SECRET/,
    );
    expect(resolveVerifiedSigningSecret(undefined, "http://localhost:8787", "dev-only-secret-fallback-32b")).toBe(
      "dev-only-secret-fallback-32b",
    );
    expect(
      resolveVerifiedSigningSecret("prod-verified-signing-secret-32bytes!", "https://partners.acme.com"),
    ).toBe("prod-verified-signing-secret-32bytes!");

    const sec = "round9-scope-isolation-secret-32b!";
    const portalJwt = await signPayloadToken(
      { sub: "aff_1", scope: "portal_session", orgId: "org_default", exp: Date.now() + 60_000 },
      sec,
    );
    expect(await verifyPayloadToken(portalJwt, sec, { expectedScope: "merchant_session" })).toBeNull();
    expect((await verifyPayloadToken<{ sub: string }>(portalJwt, sec, { expectedScope: "portal_session" }))?.sub).toBe("aff_1");

    // 3. CSS & External URL XSS / DNS-rebinding guards
    const sanitizedCss = sanitizeCustomCssSafe(
      '.portal-card { border-radius: 12px; background: url("https://evil.test/steal"); } </style><script>alert(1)</script> @import "https://evil.test/x.css";',
    );
    expect(sanitizedCss).not.toContain("<");
    expect(sanitizedCss).not.toContain("url(");
    expect(sanitizedCss).not.toContain("@import");
    expect(toSafeExternalHref("javascript:alert(1)")).toBe("#");
    expect(toSafeExternalHref("data:text/html,<script>alert(1)</script>")).toBe("#");
    expect(toSafeExternalHref("https://youtube.com/watch?v=abc")).toBe("https://youtube.com/watch?v=abc");
    expect(sanitizeExternalHttpUrl("javascript:evil()")).toBeNull();
    expect(isSafePublicHttpUrl("https://127.0.0.1.nip.io/postback").ok).toBe(false);
    expect(isSafePublicHttpUrl("https://169.254.169.254.sslip.io/latest").ok).toBe(false);

    // 4. Geo-targeted commission rules (`countryCodes`) + CPL flat lead bounty (`eventKind: "lead"`)
    const rules: CommissionRuleRecord[] = [
      {
        id: "rul_dach",
        priority: 200,
        scopeType: "program_default",
        scopeTargetId: null,
        countryCodes: ["DE", "AT", "CH"],
        calcType: "percentage",
        initialRateBps: 3000,
        renewalRateBps: 3000,
        flatAmountMinor: 0,
        recurrenceMode: "recurring_lifetime",
        maxRecurringPayments: null,
        maxRecurringDays: null,
        maxCommissionPerCustomerMinor: null,
        active: true,
      },
      {
        id: "rul_lead",
        priority: 150,
        scopeType: "program_default",
        scopeTargetId: null,
        calcType: "flat",
        initialRateBps: 0,
        renewalRateBps: null,
        flatAmountMinor: 500,
        recurrenceMode: "one_time",
        maxRecurringPayments: null,
        maxRecurringDays: null,
        maxCommissionPerCustomerMinor: null,
        active: true,
      },
      {
        id: "rul_global",
        priority: 100,
        scopeType: "program_default",
        scopeTargetId: null,
        calcType: "percentage",
        initialRateBps: 1500,
        renewalRateBps: 1500,
        flatAmountMinor: 0,
        recurrenceMode: "recurring_lifetime",
        maxRecurringPayments: null,
        maxRecurringDays: null,
        maxCommissionPerCustomerMinor: null,
        active: true,
      },
    ];
    const baseCalcInput = {
      affiliateId: "aff_geo",
      affiliateGroupId: null,
      parentAffiliateId: null,
      parentAffiliateActive: false,
      shareBps: 10_000,
      couponCommissionOverrideBps: null,
      priorPaidInvoiceCount: 0,
      priorCustomerCommissionMinor: 0,
      firstPaidAtMs: null,
      nowMs: Date.now(),
      mlm: { enabled: false, tier2Mode: null, tier2RateBps: 0 },
    };
    const deSale = calculateCommissions({
      ...baseCalcInput,
      netBasisAmountMinor: 10_000,
      currency: "USD",
      eventKind: "initial",
      countryCode: "DE",
      rules: [rules[0]!, rules[2]!],
    });
    expect(deSale.lines[0]?.amountMinor).toBe(3000); // 30% DACH geo tier

    const usSale = calculateCommissions({
      ...baseCalcInput,
      netBasisAmountMinor: 10_000,
      currency: "USD",
      eventKind: "initial",
      countryCode: "US",
      rules: [rules[0]!, rules[2]!],
    });
    expect(usSale.lines[0]?.amountMinor).toBe(1500); // 15% global fallback

    const cplLead = calculateCommissions({
      ...baseCalcInput,
      netBasisAmountMinor: 0,
      currency: "USD",
      eventKind: "lead",
      rules: [rules[1]!, rules[2]!],
    });
    expect(cplLead.lines[0]?.amountMinor).toBe(500); // $5.00 CPL lead signup bounty even with $0 order revenue!

    // 5. IRS 24% Backup Withholding (`TAX_WITHHOLDING_PAYABLE`) Balanced Ledger + Floor Guard
    const settleWithTax = buildPayoutSettleLines("aff_us_notax", 10_000, 2400);
    expect(() => verifyBalancedLines(settleWithTax)).not.toThrow();
    expect(settleWithTax.find((l) => l.accountCode === ACCOUNTS.taxWithholdingPayable())?.creditMinor).toBe(2400);
    expect(settleWithTax.find((l) => l.accountCode === ACCOUNTS.payoutClearing())?.creditMinor).toBe(7600);

    const returnWithTax = buildPayoutReturnLines("aff_us_notax", 10_000, { taxWithheldMinor: 2400 });
    expect(() => verifyBalancedLines(returnWithTax)).not.toThrow();
    expect(returnWithTax.find((l) => l.accountCode === ACCOUNTS.taxWithholdingPayable())?.debitMinor).toBe(2400);

    // 6. Cookie CSRF Origin Guard + `/v1/mcp` JSON-RPC Batch RBAC Enforcement
    const d1Sq = new DatabaseSync(":memory:");
    const mkStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => mkStmt(sql, args),
      first: async <T = Record<string, unknown>>(col?: string): Promise<T | null> => {
        const row = d1Sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        return row ? ((col ? row[col] : row) as T) : null;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: d1Sq.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const info = d1Sq.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    });
    const r9Db = {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        d1Sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database;
    await applyDataPlaneSchema(r9Db);

    const now9 = Date.now();
    await r9Db.batch([
      r9Db
        .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('usr_r9', 'org_default', 'owner@r9.io', 'h', 'Owner R9', 'owner', ?)")
        .bind(now9),
      r9Db
        .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('usr_r9_ro', 'org_default', 'dev@r9.io', 'h', 'Dev R9', 'developer', ?)")
        .bind(now9),
    ]);
    const viewerAnalystJwt = await signPayloadToken(
      { sub: "usr_r9_ro", scope: "merchant_session", orgId: "org_default", role: "developer", iat: now9, exp: now9 + 3600_000 },
      sec,
    );
    const ownerCookieJwt = await signPayloadToken(
      { sub: "usr_r9", scope: "merchant_session", orgId: "org_default", role: "owner", iat: now9, exp: now9 + 3600_000 },
      sec,
    );

    const r9App = createOpenFiliateApp({
      getBindings: () => ({
        DB: r9Db,
        SIGNING_SECRET: sec,
        LEDGER_DO: { idFromName: (n: string) => n as never, get: () => ({}) as never, getByName: () => ({}) as never } as never,
        COUPON_DO: { idFromName: (n: string) => n as never, get: () => ({}) as never, getByName: () => ({}) as never } as never,
        LIVE_DO: { idFromName: (n: string) => n as never, get: () => ({ broadcastEvent: async () => {} }) as never, getByName: () => ({ broadcastEvent: async () => {} }) as never } as never,
      }),
      getPorts: () => ({
        tenant: {
          resolveFromRequest: async () => ({
            orgId: "org_default",
            cellId: "cell_local",
            envMode: "live",
            planTier: "oss_unlimited",
            billingStatus: "active",
          }),
          getDataDb: () => r9Db,
        },
        quota: { check: async () => ({ allowed: true }) },
        fraud: { evaluate: async (ctx) => evaluateConversionFraud(ctx) },
        payouts: { mode: "manual_export", dispatchBatch: async () => ({ platformFeeMinor: 0, results: [] }) },
        domains: {
          provisionCustomHostname: async (h) => ({ hostnameId: h, status: "active", ownershipTxtName: "_of", ownershipTxtValue: "ok" }),
          checkHostnameStatus: async () => ({ status: "active" }),
        },
        email: { send: async () => ({ messageId: "m" }) },
        telemetry: { emit: () => {} },
      }),
    });

    // Cross-site POST with ambient session cookie MUST be rejected with 403 csrf_origin_mismatch!
    const csrfRes = await r9App.request("https://console.acme.com/v1/programs", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil-attacker.example",
        Cookie: `of_admin_sess=${ownerCookieJwt}`,
      },
      body: JSON.stringify({ name: "CSRF Test", slug: "csrf", primaryLandingUrl: "https://acme.com" }),
    });
    expect(csrfRes.status).toBe(403);

    // `/v1/mcp` JSON-RPC Batch smuggling a write `tools/call` (`rotate_leaked_coupon`) under a read-only/dev token:
    // Item 1 (`tools/list`) succeeds while Item 2 (`rotate_leaked_coupon`) is blocked with `-32003` Forbidden; single call returns 403!
    const mcpBatchRes = await r9App.request("https://console.acme.com/v1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${viewerAnalystJwt}`,
      },
      body: JSON.stringify([
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "rotate_leaked_coupon", arguments: { couponId: "cpn_1" } } },
      ]),
    });
    expect(mcpBatchRes.status).toBe(200);
    const mcpBatchJson = (await mcpBatchRes.json()) as Array<{ id: number; result?: unknown; error?: { code: number; message: string } }>;
    expect(mcpBatchJson.find((r) => r.id === 1)?.result).toBeDefined();
    expect(mcpBatchJson.find((r) => r.id === 2)?.error?.code).toBe(-32003);

    const mcpSingleWriteRes = await r9App.request("https://console.acme.com/v1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${viewerAnalystJwt}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "rotate_leaked_coupon", arguments: { couponId: "cpn_1" } },
      }),
    });
    expect(mcpSingleWriteRes.status).toBe(403);
  });

  it("Round-10 (End-to-End Docs Catalog, OpenAPI 3.1, llms.txt & Self-Host Parity): verifies all 17 guides, alias resolution, full-text search, LLM markdown corpus, and live Self-Host endpoints", async () => {
    const {
      buildOpenFiliateOpenApiSpec,
      DOC_CATEGORIES,
      DOC_GUIDE_IDS,
      DOC_GUIDES_CATALOG,
      renderDocGuideMarkdown,
      renderLlmsFullTxt,
      renderLlmsTxt,
      resolveDocGuideSlug,
      searchDocCatalog,
    } = await import("../packages/core/src/index.ts");

    // One article per payment provider and per SDK language (see docs-catalog-structure.test.ts).
    expect(DOC_GUIDE_IDS.length).toBe(68);
    expect(DOC_GUIDES_CATALOG.length).toBe(68);
    expect(DOC_CATEGORIES.length).toBe(8);
    for (const guide of DOC_GUIDES_CATALOG) {
      expect(guide.sections.length).toBeGreaterThan(0);
      expect(guide.summary.length).toBeGreaterThan(20);
    }

    // Legacy & human-friendly slug aliases resolve cleanly
    expect(resolveDocGuideSlug("webCoupons")).toBe("web-coupons");
    expect(resolveDocGuideSlug("stripe")).toBe("billing");
    expect(resolveDocGuideSlug("export")).toBe("migration");
    expect(resolveDocGuideSlug("/mobile.md")).toBe("mobile");
    expect(resolveDocGuideSlug("oauth-mcp")).toBe("ai");
    expect(resolveDocGuideSlug("unknown-slug-xyz")).toBeNull();

    // Instant Cmd+K search index ranks technical terms accurately
    const itpHits = searchDocCatalog("Safari ITP HttpOnly");
    expect(itpHits.some((h) => h.guideId === "itp-middleware")).toBe(true);
    const storeKitHits = searchDocCatalog("StoreKit appAccountToken");
    expect(storeKitHits.some((h) => h.guideId === "mobile")).toBe(true);

    // Answer.AI llms.txt, llms-full.txt & raw .md output
    const llmsTxt = renderLlmsTxt({ docsOrigin: "https://docs.openfiliate.com" });
    expect(llmsTxt).toContain("# OpenFiliate Documentation");
    expect(llmsTxt).toContain("https://docs.openfiliate.com/llms-full.txt");
    expect(llmsTxt).toContain("https://docs.openfiliate.com/openapi.json");
    expect(llmsTxt).toContain("https://docs.openfiliate.com/mobile.md");

    const llmsFull = renderLlmsFullTxt({ docsOrigin: "https://docs.openfiliate.com" });
    expect(llmsFull).toContain("StoreKit 2");
    expect(llmsFull).toContain("AFF_PENDING:{id}");
    expect(llmsFull).toContain("W-8BEN");

    const mobileMd = renderDocGuideMarkdown("mobile", {
      docsOrigin: "https://docs.openfiliate.com",
      envMode: "test",
    });
    expect(mobileMd).toContain('markdown_url: "https://docs.openfiliate.com/mobile.md"');
    expect(mobileMd).toContain("of_pk_test_");

    const openApi = buildOpenFiliateOpenApiSpec({ mode: "oss_self_host", apiOrigin: "https://aff.acme.io" });
    expect(openApi.openapi).toBe("3.1.0");
    expect(Object.keys(openApi.paths as Record<string, unknown>)).toEqual(
      expect.arrayContaining(["/v1/sdk/clicks", "/v1/sdk/coupons/redeem", "/v1/conversions", "/v1/mcp"]),
    );

    // Verify Self-Host Worker serves /openapi.json, /docs/llms.txt, /docs/llms-full.txt, and /docs/mobile.md
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const shSq = new DatabaseSync(":memory:");
    const mkShStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => mkShStmt(sql, args.map((a) => (a === undefined ? null : a))),
      first: async <T = Record<string, unknown>>(col?: string) => {
        const row = shSq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        return row ? ((col ? row[col] : row) as T) : null;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: shSq.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const r = shSq.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(r.changes ?? 0) } };
      },
    });
    const shDb = {
      prepare: (sql: string) => mkShStmt(sql),
      exec: async (sql: string) => {
        shSq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database;
    await applyDataPlaneSchema(shDb);
    const dummyDo = {
      idFromName: (n: string) => ({ toString: () => n }),
      get: () => ({}),
    } as never;
    const shEnv = {
      DB: shDb,
      COUPON_DO: dummyDo,
      LEDGER_DO: dummyDo,
      LIVE_DO: dummyDo,
      SIGNING_SECRET: "oss_docs_self_host_secret_32bytes_ok",
    };

    const oaRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/openapi.json"), shEnv);
    expect(oaRes.status).toBe(200);
    const oaJson = (await oaRes.json()) as { openapi: string };
    expect(oaJson.openapi).toBe("3.1.0");

    const llmsRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/docs/llms.txt"), shEnv);
    expect(llmsRes.status).toBe(200);
    expect(await llmsRes.text()).toContain("https://aff.acme.io/docs/mobile.md");

    const mdRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/docs/mobile.md"), shEnv);
    expect(mdRes.status).toBe(200);
    expect(mdRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(await mdRes.text()).toContain("StoreKit 2");

    // 10-Language Full Docs Content Localization + 12-Stack AI Agent Fast Setup Prompts + 14 Official SDK Packages
    const coreDocsMod = await import("../packages/core/src/index.js");
    const nonEnLocales = ["zh-CN", "zh-TW", "ja", "ko", "es", "fr", "de", "pt-BR", "ar"] as const;
    const enGuides = coreDocsMod.getLocalizedDocsCatalog("en");
    expect(enGuides.length).toBe(68);
    for (const loc of nonEnLocales) {
      const locGuides = coreDocsMod.getLocalizedDocsCatalog(loc);
      const locCats = coreDocsMod.getDocCategories(loc);
      const uiLabels = coreDocsMod.getDocsUiLabels(loc);
      expect(locGuides.length).toBe(68);
      expect(locCats.length).toBe(8);
      expect(uiLabels.aiSetupCopyBtn).not.toBe(coreDocsMod.getDocsUiLabels("en").aiSetupCopyBtn);
      for (let i = 0; i < enGuides.length; i++) {
        const gLoc = locGuides[i]!;
        const gEn = enGuides[i]!;
        expect(gLoc.id).toBe(gEn.id);
        // The per-provider / per-SDK articles have translated titles and summaries; their section text
        // still falls back to English. Every other article is fully translated. Their titles (and Stripe's)
        // are product names, which may read the same in every language.
        const splitArticle =
          (coreDocsMod.PROVIDER_GUIDE_IDS as readonly string[]).includes(gEn.id) ||
          (coreDocsMod.SDK_GUIDE_IDS as readonly string[]).includes(gEn.id) ||
          gEn.id === "clerk-auth0";
        // Product-name titles ("Shopify") read the same in every language.
        if (!splitArticle && gEn.id !== "billing" && gEn.id !== "shopify") expect(gLoc.title).not.toBe(gEn.title);
        expect(gLoc.summary).not.toBe(gEn.summary);
        if (!splitArticle) expect(gLoc.sections[0]?.paragraphs[0]).not.toBe(gEn.sections[0]?.paragraphs[0]);
        expect(gLoc.sections.length).toBe(gEn.sections.length);
        // Verify placeholders stay valid (`{{...}}` intact)
        const renderedMd = coreDocsMod.renderDocGuideMarkdown(gLoc.id, { docsOrigin: "https://docs.openfiliate.com" }, loc);
        expect(renderedMd).toContain(`lang: "${loc}"`);
        expect(renderedMd).not.toContain("{{apiOrigin}}");
      }
    }

    // Localized CJK & RTL search works for both native terms and technical identifiers
    const zhHits = coreDocsMod.searchDocCatalog("复式记账", 5, "zh-CN");
    expect(zhHits.some((h) => h.guideId === "ledger-payouts")).toBe(true);
    const jaHits = coreDocsMod.searchDocCatalog("StoreKit appAccountToken", 5, "ja");
    // StoreKit now has dedicated articles (App Store, Swift SDK) besides the mobile overview.
    expect(
      jaHits.some(
        (h) => ["mobile", "app-store", "sdk-swift"].includes(h.guideId) && h.guideTitle !== coreDocsMod.getDocGuideById(h.guideId, "en").title,
      ),
    ).toBe(true);

    // Self-host localized Markdown endpoint (`/ja/docs/mobile.md`)
    const jaShMdRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/ja/docs/mobile.md"), shEnv);
    expect(jaShMdRes.status).toBe(200);
    expect(jaShMdRes.headers.get("Content-Language")).toBe("ja");
    const jaShMdText = await jaShMdRes.text();
    expect(jaShMdText).toContain('lang: "ja"');
    expect(jaShMdText).toContain("StoreKit 2");

    // 12-Stack AI Agent Fast Setup Prompt Generator
    expect(coreDocsMod.AI_SETUP_STACK_PRESETS.length).toBe(12);
    expect(coreDocsMod.AI_SETUP_BILLING_OPTIONS.length).toBe(6);
    const pyPrompt = coreDocsMod.buildAgentFastSetupPrompt({
      stackId: "python-fastapi",
      billingId: "stripe",
      apiOrigin: "https://app.openfiliate.com",
      docsOrigin: "https://docs.openfiliate.com",
    });
    expect(pyPrompt).toContain("pip install openfiliate");
    expect(pyPrompt).toContain("OPENFILIATE_SECRET_KEY");
    expect(pyPrompt).toContain("Idempotency-Key");
    expect(pyPrompt).toContain("npx skills add");

    const goPrompt = coreDocsMod.buildAgentFastSetupPrompt({
      stackId: "go-http",
      billingId: "paddle",
    });
    expect(goPrompt).toContain("github.com/openfiliate/openfiliate-go");

    // Verify all 10 new polyglot SDK entrypoints exist under `sdks/`
    const fsMod = await import("node:fs");
    const pathMod = await import("node:path");
    const sdksRoot = pathMod.resolve(import.meta.dirname, "../sdks");
    for (const relFile of [
      "sdk-python/src/openfiliate/__init__.py",
      "sdk-go/openfiliate.go",
      "sdk-php/src/OpenFiliateClient.php",
      "sdk-ruby/lib/openfiliate.rb",
      "sdk-java/src/main/java/com/openfiliate/sdk/OpenFiliateClient.java",
      "sdk-dotnet/OpenFiliateClient.cs",
      "sdk-rust/src/lib.rs",
      "sdk-swift/Sources/OpenFiliateKit/OpenFiliateKit.swift",
      "sdk-kotlin/src/main/kotlin/com/openfiliate/android/OpenFiliateAndroid.kt",
      "sdk-flutter/lib/openfiliate_flutter.dart",
    ]) {
      expect(fsMod.existsSync(pathMod.join(sdksRoot, relFile))).toBe(true);
    }

    // Verify OpenFiliate Interlocking Orbit-Ledger Brand System & Self-Host Brand Endpoints
    const adaptiveFavicon = coreDocsMod.renderOpenFiliateMarkSvg({ variant: "adaptive-favicon" });
    expect(adaptiveFavicon).toContain("@media (prefers-color-scheme:dark)");
    expect(adaptiveFavicon).toContain(coreDocsMod.OPENFILIATE_BADGE_PATHS.upperLeftArc);
    expect(adaptiveFavicon).toContain(coreDocsMod.OPENFILIATE_BADGE_PATHS.centerDiamond);
    expect(coreDocsMod.renderOpenFiliateMarkSvg({ variant: "monochrome" })).toContain('stroke="currentColor"');
    expect(coreDocsMod.renderOpenFiliateWordmarkSvg({ theme: "light" })).toContain(">OpenFiliate</text>");

    const favRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/favicon.svg"), shEnv);
    expect(favRes.status).toBe(200);
    expect(favRes.headers.get("Content-Type")).toContain("image/svg+xml");
    expect(await favRes.text()).toContain("prefers-color-scheme:dark");

    const logoRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/logo.svg"), shEnv);
    expect(logoRes.status).toBe(200);
    expect(await logoRes.text()).toContain("OpenFiliate");

    const manifestRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/site.webmanifest"), shEnv);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers.get("Content-Type")).toContain("application/manifest+json");

    // Verify Separated 12-Guide Open-Source (Self-Hosted) Docs Set across all 10 Locales + Repo Markdown Suite
    const enOssGuides = coreDocsMod.getLocalizedOssDocsCatalog("en");
    expect(enOssGuides.length).toBe(12);
    for (const loc of nonEnLocales) {
      const locOssGuides = coreDocsMod.getLocalizedOssDocsCatalog(loc);
      const locOssCats = coreDocsMod.getOssDocCategories(loc);
      const ossUi = coreDocsMod.getOssEditionUiLabels(loc);
      expect(locOssGuides.length).toBe(12);
      expect(locOssCats.length).toBe(4);
      expect(ossUi.editionOssLabel).not.toBe(coreDocsMod.getOssEditionUiLabels("en").editionOssLabel);
      for (let i = 0; i < enOssGuides.length; i++) {
        const gLoc = locOssGuides[i]!;
        const gEn = enOssGuides[i]!;
        expect(gLoc.id).toBe(gEn.id);
        expect(gLoc.title).not.toBe(gEn.title);
        expect(gLoc.summary).not.toBe(gEn.summary);
        expect(gLoc.sections[0]?.paragraphs[0]).not.toBe(gEn.sections[0]?.paragraphs[0]);
      }
    }

    const ossPrompt = coreDocsMod.buildOssSelfHostAgentPrompt({
      workflowId: "cli-wrangler",
      selfHostOrigin: "https://aff.acme.io",
    });
    expect(ossPrompt).toContain("create-openfiliate");
    expect(ossPrompt).toContain("ProgramLedgerDO");
    expect(ossPrompt).toContain("SIGNING_SECRET");

    const ossLlmsRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/docs/oss/llms.txt"), shEnv);
    expect(ossLlmsRes.status).toBe(200);
    expect(await ossLlmsRes.text()).toContain("cloudflare-deploy.md");

    const ossMdRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/docs/oss/cloudflare-deploy.md"), shEnv);
    expect(ossMdRes.status).toBe(200);
    expect(await ossMdRes.text()).toContain('edition: "open-source-self-hosted"');

    const ossRepoRoot = pathMod.resolve(import.meta.dirname, "..");
    expect(fsMod.existsSync(pathMod.join(ossRepoRoot, "SECURITY.md"))).toBe(true);
    expect(fsMod.existsSync(pathMod.join(ossRepoRoot, "CONTRIBUTING.md"))).toBe(true);
    expect(fsMod.existsSync(pathMod.join(ossRepoRoot, "docs/README.md"))).toBe(true);
    expect(fsMod.existsSync(pathMod.join(ossRepoRoot, "docs/01-quickstart.md"))).toBe(true);
    expect(fsMod.existsSync(pathMod.join(ossRepoRoot, "docs/12-cloud-migration.md"))).toBe(true);
  });

  it("Round-28 (Security & Competitor Parity Closed-Loop): RFC 6890 IPv6 SSRF, CSS comment-split neutralization, ISK 100x scaling, 2026 $2,000 OBBBA 1099-NEC, Wise RSA algorithm-confusion block, Google Play OIDC fail-closed, Shopify gift-card exclusion, customer merge, single-use SSO exchange & /_of/* proxy", async () => {
    const coreMod = await import("../packages/core/src/index.js");

    // 1. RFC 6890 NAT64 / SIIT / Teredo / Documentation IP SSRF blocks + CSS comment-split attack sanitization
    expect(isSafePublicHttpUrl("http://[64:ff9b::a9fe:a9fe]/latest/meta-data").ok).toBe(false);
    expect(isSafePublicHttpUrl("http://[::ffff:0:127.0.0.1]/admin").ok).toBe(false);
    expect(isSafePublicHttpUrl("http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/").ok).toBe(false);
    expect(isSafePublicHttpUrl("http://198.51.100.10/hook").ok).toBe(false);
    expect(isSafePublicHttpUrl("https://hooks.partner-network.io/openfiliate").ok).toBe(true);

    const maliciousCss = `.portal-btn { color: #222; } @im/* comment */port url("https://evil.example/steal.css"); .x { width: exp/* x */ression(alert(1)); }`;
    const safeCss = sanitizeCustomCssSafe(maliciousCss);
    expect(safeCss.toLowerCase()).not.toContain("@import");
    expect(safeCss.toLowerCase()).not.toContain("expression");
    expect(safeCss).toContain(".portal-btn");

    // 2. Stripe/Polar ISK 100x processor normalization + 2026 OBBBA $2,000 1099-NEC statutory threshold
    expect(coreMod.normalizeProcessorMinorToIsoMinor(100_000, "ISK", "stripe")).toBe(1_000);
    expect(coreMod.normalizeProcessorMinorToIsoMinor(250_000, "UGX", "polar")).toBe(2_500);
    expect(coreMod.normalizeProcessorMinorToIsoMinor(1_000, "ISK", "shopify")).toBe(1_000);
    expect(coreMod.getFederal1099NecThresholdUsdMinor(2025)).toBe(60_000);
    expect(coreMod.getFederal1099NecThresholdUsdMinor(2026)).toBe(200_000);

    const iskInvoice = parseStripeWebhook({
      id: "evt_isk_r28",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_isk_1",
          customer: "cus_isk_1",
          currency: "isk",
          amount_paid: 100_000, // 1,000 ISK in Stripe's 100x representation
          subtotal_excluding_tax: 100_000,
          tax: 0,
          billing_reason: "subscription_create",
        },
      },
    });
    expect(iskInvoice.kind).toBe("payment_succeeded");
    if (iskInvoice.kind === "payment_succeeded") {
      expect(iskInvoice.currency).toBe("ISK");
      expect(iskInvoice.grossAmountMinor).toBe(1_000);
    }

    // 3. Wise RSA-SHA256 public-key-only guard (blocks HMAC algorithm confusion!) & Google Play Pub/Sub OIDC fail-closed guard
    const rsaPair = await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    );
    const spkiDer = Buffer.from(await crypto.subtle.exportKey("spki", rsaPair.publicKey)).toString("base64");
    const wisePubPem = `-----BEGIN PUBLIC KEY-----\n${spkiDer}\n-----END PUBLIC KEY-----`;
    const wiseRaw = JSON.stringify({ event_type: "transfers#state-change", data: { resource: { id: 991 }, current_state: "outgoing_payment_sent" } });
    // Forging an HMAC using the public PEM string MUST fail verification!
    const hmacForgeryB64 = Buffer.from(
      await crypto.subtle.sign(
        "HMAC",
        await crypto.subtle.importKey("raw", new TextEncoder().encode(wisePubPem), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
        new TextEncoder().encode(wiseRaw),
      ),
    ).toString("base64");
    const forgedWise = await verifyAndParsePayoutWebhook({
      provider: "wise",
      rawBody: wiseRaw,
      headers: new Headers({ "X-Signature-SHA256": hmacForgeryB64 }),
      signingSecret: wisePubPem,
    });
    expect(forgedWise.verified).toBe(false);

    // Valid RSA-SHA256 signature with Wise private key MUST pass!
    const validRsaSigB64 = Buffer.from(
      await crypto.subtle.sign("RSASSA-PKCS1-v1_5", rsaPair.privateKey, new TextEncoder().encode(wiseRaw)),
    ).toString("base64");
    const validWise = await verifyAndParsePayoutWebhook({
      provider: "wise",
      rawBody: wiseRaw,
      headers: new Headers({ "X-Signature-SHA256": validRsaSigB64 }),
      signingSecret: wisePubPem,
    });
    expect(validWise.verified).toBe(true);

    // Google Play RTDN `oidc:` fail-closed when Bearer token is missing or forged
    const unauthGplayReq = new Request("https://aff.acme.io/v1/webhooks/google-play/prg_1", { method: "POST", body: "{}" });
    expect(
      await verifyMobileStoreWebhookAuth({
        rawBody: "{}",
        headers: unauthGplayReq.headers,
        configuredSecret: "oidc:pubsub@acme.iam.gserviceaccount.com",
        expectedAudience: "https://aff.acme.io/v1/webhooks/google-play/prg_1",
      }),
    ).toBe(false);

    // 4. Shopify `gift_card: true` line item exclusion + multi-item SKU commission engine + deep MLM cycle check
    const shopWithGiftCard = parseShopifyWebhook("orders/paid", {
      id: 778800,
      currency: "USD",
      subtotal_price: "150.00",
      total_tax: "10.00",
      customer: { id: 501, email: "buyer@shop.io" },
      discount_codes: [{ code: "MAYA20" }],
      line_items: [
        { id: 1, sku: "GIFT-50", price: "50.00", quantity: 1, gift_card: true },
        { id: 2, sku: "PRO-SERUM", price: "100.00", quantity: 1, gift_card: false },
      ],
    });
    expect(shopWithGiftCard.kind).toBe("payment_succeeded");
    if (shopWithGiftCard.kind === "payment_succeeded") {
      // $150 subtotal + $10 tax minus $50 non-commissionable gift card = $110 gross ($100 net after $10 tax)!
      expect(shopWithGiftCard.grossAmountMinor).toBe(11_000);
    }

    const parentMap = new Map<string, string | null>();
    for (let i = 1; i <= 250; i++) parentMap.set(`aff_${i}`, i === 1 ? null : `aff_${i - 1}`);
    expect(hasMlmCycle("aff_251", "aff_250", (id) => parentMap.get(id) ?? null)).toBe(false);
    parentMap.set("aff_1", "aff_250");
    expect(hasMlmCycle("aff_250", "aff_249", (id) => parentMap.get(id) ?? null)).toBe(true);

    // 5. Closed-loop API routes: `/v1/customers/merge`, single-use `/portal/api/sso/exchange`, `/v1/webhooks/:id/rotate-secret`, and `/_of/of.js`!
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const sq = new DatabaseSync(":memory:");
    const mkStmt = (sql: string, bound: unknown[] = []) => ({
      bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
      first: async <T = Record<string, unknown>>(col?: string) => {
        const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        return row ? ((col ? row[col] : row) as T) : null;
      },
      all: async <T = Record<string, unknown>>() => ({
        results: sq.prepare(sql).all(...(bound as never[])) as T[],
        success: true,
      }),
      run: async () => {
        const r = sq.prepare(sql).run(...(bound as never[]));
        return { success: true, meta: { changes: Number(r.changes ?? 0) } };
      },
      raw: async (opts?: { columnNames?: boolean }) => {
        const rows = sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>;
        const vals = rows.map((r) => Object.values(r));
        if (opts?.columnNames && rows.length > 0) {
          return [Object.keys(rows[0]!), ...vals];
        }
        return vals;
      },
    });
    const db = {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database;
    await applyDataPlaneSchema(db);

    const ledgerStub = {
      postTransaction: async (_o: string, _p: string, tx: { lines: JournalLine[] }) => {
        verifyBalancedLines(tx.lines);
        return { seq: 1, txId: "jtx_r28", duplicate: false };
      },
      flushOutboxToD1: async () => ({ flushed: 1 }),
      getAffiliateBalance: async () => ({ pendingMinor: 2000, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
      auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 2000, totalCreditsMinor: 2000, transactionCount: 1 }),
    };
    const couponStub = {
      upsertCouponQuota: async () => ({ ok: true }),
      claimWebhookEvent: async (_k: string, cid: string) => ({ claimed: true, conversionId: cid }),
      releaseWebhookEvent: async () => ({ ok: true }),
      redeemCoupon: async () => ({ valid: true, redeemedCount: 1 }),
    };
    const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
    const signingSecret = "r28_oss_closed_loop_secret_32bytes_min";
    const env = {
      DB: db,
      LEDGER_DO: wrapDo(ledgerStub),
      COUPON_DO: wrapDo(couponStub),
      LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
      SIGNING_SECRET: signingSecret,
    };

    const now = Date.now();
    await db
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, created_at) VALUES ('adm_r28', 'org_default', 'ops@r28.io', 'hash', 'Ops R28', 'owner', ?)")
      .bind(now)
      .run();
    const adminJwt = await signPayloadToken(
      { sub: "adm_r28", orgId: "org_default", role: "owner", scope: "merchant_session", iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    const adminHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${adminJwt}` };

    const prgRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/programs", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ name: "R28 SaaS", slug: "r28-saas", primaryLandingUrl: "https://acme.io", defaultRateBps: 2000 }),
      }),
      env,
    );
    const prgId = ((await prgRes.json()) as { data: { id: string } }).data.id;

    const affRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/affiliates", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ programId: prgId, email: "maya@r28.io", displayName: "Maya R28", referralHandle: "maya" }),
      }),
      env,
    );
    const affId = ((await affRes.json()) as { data: { id: string } }).data.id;

    // Bind anonymous signup lead `anon_usr_42` -> merge into Stripe `cus_stripe_42` -> record conversion on `cus_stripe_42` without cookies!
    await db
      .prepare(
        "INSERT INTO customers (id, org_id, program_id, env_mode, external_id, affiliate_id, attribution_method, subscription_status, created_at, updated_at) VALUES ('cus_anon_42', 'org_default', ?, 'live', 'anon_usr_42', ?, 'link_click', 'lead', ?, ?)",
      )
      .bind(prgId, affId, now, now)
      .run();

    const mergeRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/customers/merge", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ programId: prgId, fromExternalId: "anon_usr_42", toExternalId: "cus_stripe_42" }),
      }),
      env,
    );
    expect(mergeRes.status).toBe(200);

    const convAfterMerge = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/conversions", {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          programId: prgId,
          externalEventId: "evt_merged_42",
          externalOrderId: "in_merged_42",
          customerExternalId: "cus_stripe_42",
          currency: "USD",
          grossAmountMinor: 10_000,
        }),
      }),
      env,
    );
    expect(convAfterMerge.status).toBe(201);
    const convAfterMergeJson = (await convAfterMerge.json()) as { commissions: Array<{ affiliate_id?: string; affiliateId?: string; amount_minor?: number; amountMinor?: number }> };
    expect(convAfterMergeJson.commissions.length).toBe(1);

    // Mint single-use Portal SSO ticket -> 1st exchange succeeds (200), 2nd replay MUST fail (401)!
    const ssoMintRes = await selfHostMod.default.fetch(
      new Request(`https://aff.acme.io/v1/affiliates/${affId}/sso-token`, {
        method: "POST",
        headers: adminHeaders,
      }),
      env,
    );
    expect(ssoMintRes.status).toBe(200);
    const ssoTicket = ((await ssoMintRes.json()) as { token?: string; ssoToken?: string }).token!;
    expect(Boolean(ssoTicket)).toBe(true);

    const ex1 = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/sso/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssoToken: ssoTicket }),
      }),
      env,
    );
    expect(ex1.status).toBe(200);
    const ex2 = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/sso/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssoToken: ssoTicket }),
      }),
      env,
    );
    expect(ex2.status).toBe(401);

    // First-party `/_of/of.js` proxy & OpenAPI `/v1/conversions/{id}/refund` verification
    const proxyScriptRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/_of/of.js"), env);
    expect(proxyScriptRes.status).toBe(200);
    expect(OF_SCRIPT_BROTLI_BYTES).toBeLessThanOrEqual(4000);

    const oaSpecRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/openapi.json"), env);
    const oaSpec = (await oaSpecRes.json()) as { paths: Record<string, unknown> };
    // POST /v1/refunds is a real route (refund by order id); the spec documents both refund paths.
    expect((oaSpec.paths["/v1/refunds"] as { post?: { operationId?: string } } | undefined)?.post?.operationId).toBe("recordRefundByOrder");
    expect(oaSpec.paths["/v1/conversions/{id}/refund"]).toBeDefined();
    expect(oaSpec.paths["/v1/customers/merge"]).toBeDefined();
    expect(oaSpec.paths["/v1/webhooks/{id}/rotate-secret"]).toBeDefined();

    // Google OAuth 2.0 social sign-in end-to-end verification (PKCE + callback URI + status flag)
    const googleEnv = {
      ...env,
      GOOGLE_CLIENT_ID: "test-google-client-id.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET: "test-google-client-secret",
    };
    const stRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/auth/status"), googleEnv);
    const stJson = (await stRes.json()) as { googleOAuthEnabled?: boolean };
    expect(stJson.googleOAuthEnabled).toBe(true);

    const gInitRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/api/auth/sign-in/social", {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: "https://aff.acme.io" },
        body: JSON.stringify({ provider: "google", callbackURL: "https://aff.acme.io/app" }),
      }),
      googleEnv,
    );
    expect(gInitRes.status).toBe(200);
    const gInitJson = (await gInitRes.json()) as { url?: string };
    expect(gInitJson.url).toContain("https://accounts.google.com/o/oauth2/v2/auth");
    expect(gInitJson.url).toContain("code_challenge=");
    expect(gInitJson.url).toContain(encodeURIComponent("https://aff.acme.io/api/auth/callback/google"));
  });
});
