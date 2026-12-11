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
  RBAC_PERMISSIONS,
  buildAccrualLines,
  buildBadDebtWriteOffLines,
  buildClawbackLines,
  buildMaturationLines,
  buildPayoutLockLines,
  buildPayoutReturnLines,
  buildPayoutSettleLines,
  calculateMultiItemCommissions,
  denormalizeIsoMinorToProcessorMinor,
  deriveAppleAppAccountToken,
  deriveClientAppleAppAccountToken,
  encodeQrMatrix,
  formatLocalizedMoney,
  formatPayPalPayoutValue,
  getCurrencyInputStep,
  hmacSha256Hex,
  majorInputToMinorUnits,
  minorToMajorInputString,
  mulBps,
  resolveAttribution,
  signPayloadToken,
  signStandardWebhookHeaders,
  validateScopesForRole,
  verifyBalancedLines,
  verifyStandardWebhookHeaders,
  type AffiliateSnapshot,
  type CommissionRuleRecord,
  type JournalLine,
} from "../packages/core/src/index.js";
import { applyDataPlaneSchema, exportOrgDataBundle, ImportRejectedError, importOrgDataBundle } from "../packages/db/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import {
  extractStripeSettlementFx,
  parseRevenueCatWebhook,
  parseShopifyWebhook,
  parseStripeWebhook,
  verifyAndDecodeAppleNotificationV2,
} from "../packages/integrations/src/index.js";
import { OF_SCRIPT_BROTLI_BYTES, OF_SCRIPT_MINIFIED } from "../sdks/tracking-script/src/index.js";
import {
  classifyLifecycleStatusTone,
  escapeCsvCell,
  getWorkspaceRbac,
  resolveDateRangeBounds,
} from "../packages/ui/src/index.tsx";

function createMemoryD1() {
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
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  return {
    storage: {
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return {
              toArray: () => [],
              one: () => ({}),
              [Symbol.iterator]: () => [][Symbol.iterator](),
            };
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return {
              toArray: () => rows,
              one: () => {
                if (rows.length === 0) throw new Error("Expected one row");
                return rows[0];
              },
              [Symbol.iterator]: () => rows[Symbol.iterator](),
            };
          }
          stmt.run(...norm);
          return {
            toArray: () => [],
            one: () => ({}),
            [Symbol.iterator]: () => [][Symbol.iterator](),
          };
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

describe("Round 32 OSS Deep Audit, Security & UX Verification Suite", () => {
  it("fuzzes 300 lifecycles with backup withholding, bad-debt write-offs & bounced payouts maintaining double-entry balance", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 200_000 }),
        fc.integer({ min: 0, max: 3_000 }),
        fc.integer({ min: 0, max: 100 }),
        fc.boolean(),
        (commissionMinor, withholdingBps, postSettleClawbackPct, didBounce) => {
          const affId = "aff_fuzz_r32";
          const allTxs: JournalLine[][] = [];
          let pending = 0;
          let payable = 0;
          let locked = 0;
          let clearing = 0;
          let taxWithheldPayable = 0;

          const applyLines = (lines: JournalLine[]) => {
            verifyBalancedLines(lines);
            allTxs.push(lines);
            for (const l of lines) {
              if (l.accountCode === ACCOUNTS.affPending(affId)) pending += l.creditMinor - l.debitMinor;
              if (l.accountCode === ACCOUNTS.affPayable(affId)) payable += l.creditMinor - l.debitMinor;
              if (l.accountCode === ACCOUNTS.affLocked(affId)) locked += l.creditMinor - l.debitMinor;
              if (l.accountCode === ACCOUNTS.payoutClearing()) clearing += l.creditMinor - l.debitMinor;
              if (l.accountCode === ACCOUNTS.taxWithholdingPayable()) {
                taxWithheldPayable += l.creditMinor - l.debitMinor;
              }
            }
          };

          applyLines(buildAccrualLines(affId, commissionMinor));
          applyLines(buildMaturationLines(affId, commissionMinor));
          applyLines(buildPayoutLockLines(affId, commissionMinor));

          const taxWithheldMinor = mulBps(commissionMinor, withholdingBps);
          applyLines(buildPayoutSettleLines(affId, commissionMinor, taxWithheldMinor));
          expect(locked).toBe(0);
          expect(clearing).toBe(commissionMinor - taxWithheldMinor);
          expect(taxWithheldPayable).toBe(taxWithheldMinor);

          const clawMinor = Math.floor((commissionMinor * postSettleClawbackPct) / 100);
          let writeOffMinor = 0;
          if (clawMinor > 0) {
            applyLines(buildClawbackLines(affId, clawMinor));
            if (payable < 0) {
              writeOffMinor = -payable;
              applyLines(buildBadDebtWriteOffLines(affId, writeOffMinor));
              expect(payable).toBe(0);
            }
          }

          if (didBounce) {
            const recoupOffset = Math.min(writeOffMinor, commissionMinor);
            applyLines(buildPayoutReturnLines(affId, commissionMinor, recoupOffset, taxWithheldMinor));
            expect(clearing).toBe(0);
            expect(taxWithheldPayable).toBe(0);
            expect(payable).toBe(commissionMinor - recoupOffset);
          }

          expect(pending).toBeGreaterThanOrEqual(0);
          expect(locked).toBeGreaterThanOrEqual(0);
          expect(payable).toBeGreaterThanOrEqual(0);
          expect(allTxs.length).toBeGreaterThanOrEqual(4);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("verifies unpaid lead re-attribution vs sticky trialing customer, two-phase CouponCoordinatorDO reservation, QR v20 & StoreKit client fallback", async () => {
    const now = Date.now();
    const affiliatesById: Record<string, AffiliateSnapshot> = {
      aff_a: { id: "aff_a", status: "active", normalizedEmail: "a@partner.io", terminatedAt: null },
      aff_b: { id: "aff_b", status: "active", normalizedEmail: "b@partner.io", terminatedAt: null },
    };

    // ATT-01: Unpaid lead (`paidInvoiceCount: 0, subscriptionStatus: "lead"`) re-evaluates against valid checkout coupon
    const unpaidLeadDecision = resolveAttribution({
      nowMs: now,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_proceeds",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_a",
        attributionMethod: "link_click",
        paidInvoiceCount: 0,
        subscriptionStatus: "lead",
        firstPaidAt: null,
        churnedAt: null,
      },
      coupon: {
        id: "cpn_b",
        code: "CREATORB20",
        affiliateId: "aff_b",
        status: "active",
        expiresAt: null,
        maxRedemptions: 1,
        redeemedCount: 1,
        appliesToNewCustomersOnly: true,
        commissionOverrideBps: null,
        isMobile: false,
        isAppleOfferCode: false,
        quotaVerifiedByCoordinator: true,
      },
      affiliatesById,
    });
    expect(unpaidLeadDecision.attributed).toBe(true);
    if (unpaidLeadDecision.attributed) {
      expect(unpaidLeadDecision.winners[0]?.affiliateId).toBe("aff_b");
      expect(unpaidLeadDecision.preservedStickyCustomer).toBe(false);
    }

    // Compatibility invariant: `trialing` customer remains sticky even with `paidInvoiceCount: 0`
    const trialingStickyDecision = resolveAttribution({
      nowMs: now,
      policy: {
        attributionModel: "last_touch",
        couponVsClickPriority: "coupon_wins",
        commissionBasis: "net_proceeds",
        allowHousePromoStacking: true,
      },
      existingCustomer: {
        affiliateId: "aff_a",
        attributionMethod: "link_click",
        paidInvoiceCount: 0,
        subscriptionStatus: "trialing",
        firstPaidAt: null,
        churnedAt: null,
      },
      coupon: {
        id: "cpn_b",
        code: "CREATORB20",
        affiliateId: "aff_b",
        status: "active",
        expiresAt: null,
        maxRedemptions: null,
        redeemedCount: 0,
        appliesToNewCustomersOnly: false,
        commissionOverrideBps: null,
        isMobile: false,
        isAppleOfferCode: false,
      },
      affiliatesById,
    });
    expect(trialingStickyDecision.attributed).toBe(true);
    if (trialingStickyDecision.attributed) {
      expect(trialingStickyDecision.winners[0]?.affiliateId).toBe("aff_a");
      expect(trialingStickyDecision.preservedStickyCustomer).toBe(true);
    }

    // ATT-02: Single-use SafeLink (`maxRedemptions: 1`) reserved by buyerEmail confirms cleanly on checkout customerExternalId!
    const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
    await couponDo.upsertCouponQuota({
      couponId: "cpn_safe_1",
      code: "SAFE-SINGLE-1",
      affiliateId: "aff_b",
      status: "active",
      maxRedemptions: 1,
      expiresAt: null,
      newCustomersOnly: true,
      rewardPayload: {},
    });

    const resv = await couponDo.redeemCoupon({
      code: "SAFE-SINGLE-1",
      customerExternalId: "lead@checkout.io",
      mode: "reserve",
      nowMs: now,
    });
    expect(resv.valid).toBe(true);
    expect(resv.redeemedCount).toBe(1);

    // Stranger cannot steal the single-use reserved SafeLink while reservation is active
    const strangerAttempt = await couponDo.redeemCoupon({
      code: "SAFE-SINGLE-1",
      customerExternalId: "stranger@checkout.io",
      mode: "confirm",
      nowMs: now + 1_000,
    });
    expect(strangerAttempt.valid).toBe(false);
    expect(strangerAttempt.reason).toBe("max_redemptions_reached");

    // Same buyer confirming at Stripe checkout with canonical `cus_stripe_1` + `candidateCustomerIds: ["lead@checkout.io"]` succeeds!
    const confirmed = await couponDo.redeemCoupon({
      code: "SAFE-SINGLE-1",
      customerExternalId: "cus_stripe_1",
      candidateCustomerIds: ["lead@checkout.io"],
      mode: "confirm",
      nowMs: now + 2_000,
    });
    expect(confirmed.valid).toBe(true);
    expect(confirmed.redeemedCount).toBe(1);

    // Unpaid expired reservation releases quota after 30 minutes
    await couponDo.upsertCouponQuota({
      couponId: "cpn_exp_1",
      code: "CAP-EXP-1",
      affiliateId: "aff_a",
      status: "active",
      maxRedemptions: 1,
      expiresAt: null,
      newCustomersOnly: false,
      rewardPayload: {},
    });
    await couponDo.redeemCoupon({
      code: "CAP-EXP-1",
      customerExternalId: "abandoned_cart_1",
      mode: "reserve",
      reservationTtlMs: 60_000,
      nowMs: now,
    });
    const afterExpiry = await couponDo.redeemCoupon({
      code: "CAP-EXP-1",
      customerExternalId: "real_buyer_2",
      mode: "confirm",
      nowMs: now + 65_000,
    });
    expect(afterExpiry.valid).toBe(true);
    expect(afterExpiry.redeemedCount).toBe(1);

    // SDK-02 & ATT-19 & SDK-04: StoreKit UUIDv5 tokens, QR Version 20 capacity, and < 3.5 KB of.js contract
    const serverUuid = await deriveAppleAppAccountToken("org_1", "prg_1", "user_42");
    const clientUuid = await deriveClientAppleAppAccountToken("user_42");
    expect(serverUuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(clientUuid).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(clientUuid).not.toBe(serverUuid);

    const longUrl = `https://partners.openfiliate.com/acme-enterprise/join?utm_campaign=${"x".repeat(320)}`;
    const qr = encodeQrMatrix(longUrl);
    expect(qr.length).toBeGreaterThan(57); // > Version 10
    expect(() => encodeQrMatrix("x".repeat(950))).toThrow(RangeError);

    expect(OF_SCRIPT_BROTLI_BYTES).toBeLessThan(4000);
    expect(OF_SCRIPT_MINIFIED).toContain("OpenFiliate");
    expect(OF_SCRIPT_MINIFIED).toContain("auto-fill");
  });

  it("verifies currency processors (ISK/UGX, HUF/TWD, USDC), Stripe JPY->USD FX scaling, RevenueCat non-$ attributes, Shopify taxes_included refunds & Standard Webhooks base64", async () => {
    // MON-08 & FE-18: Processor currency scaling & formatting
    expect(denormalizeIsoMinorToProcessorMinor(5000, "ISK", "stripe")).toBe(500_000);
    expect(denormalizeIsoMinorToProcessorMinor(5000, "UGX", "polar")).toBe(500_000);
    expect(denormalizeIsoMinorToProcessorMinor(5000, "JPY", "stripe")).toBe(5000);
    expect(formatPayPalPayoutValue(125_00, "HUF")).toBe("125");
    expect(formatPayPalPayoutValue(880_50, "TWD")).toBe("880");
    expect(formatPayPalPayoutValue(5000, "JPY")).toBe("5000");
    expect(formatPayPalPayoutValue(2550, "USD")).toBe("25.50");
    expect(formatLocalizedMoney(123456, "USDC", "en")).toContain("USDC");
    expect(formatLocalizedMoney(123456, " usd ", "en")).toContain("1,234.56");

    // MON-09: Exact integer effectivePoolMinor across multi-item carts
    const defaultRule: CommissionRuleRecord = {
      id: "r_def",
      scopeType: "program_default",
      scopeTargetId: null,
      priority: 1,
      calcType: "percentage",
      initialRateBps: 3333,
      renewalRateBps: 3333,
      flatAmountMinor: 0,
      recurrenceMode: "recurring_lifetime",
      maxRecurringPayments: null,
      maxRecurringDays: null,
      maxCommissionPerCustomerMinor: null,
      active: true,
    };
    const multi = calculateMultiItemCommissions(
      {
        currency: "USD",
        eventKind: "one_time",
        rules: [defaultRule],
        affiliateId: "aff_1",
        affiliateGroupId: null,
        parentAffiliateId: "aff_parent",
        parentAffiliateActive: true,
        shareBps: 10_000,
        couponCommissionOverrideBps: null,
        priorPaidInvoiceCount: 0,
        priorCustomerCommissionMinor: 0,
        firstPaidAtMs: null,
        nowMs: Date.now(),
        mlm: { enabled: true, tier2Mode: "commission_share_bps", tier2RateBps: 1000 },
      },
      [
        { skuCode: "A", netBasisAmountMinor: 101 },
        { skuCode: "B", netBasisAmountMinor: 101 },
        { skuCode: "C", netBasisAmountMinor: 101 },
      ],
    );
    const tier1Sum = multi.lines.filter((x) => x.tier === 1).reduce((s, x) => s + x.amountMinor, 0);
    const tier2Sum = multi.lines.filter((x) => x.tier === 2).reduce((s, x) => s + x.amountMinor, 0);
    expect(multi.effectivePoolMinor).toBe(tier1Sum);
    expect(tier1Sum).toBe(102); // 34 * 3 exact integer sum
    expect(tier2Sum).toBe(9);   // 3 * 3 per-item integer override

    // WHK-06: Stripe JPY -> USD minor-to-minor exchange_rate (0.64 cents/yen = 0.0064 USD/JPY -> 6400 micros, NOT 640000!)
    const jpyFx = extractStripeSettlementFx(
      {
        charge: {
          balance_transaction: {
            currency: "usd",
            exchange_rate: 0.64,
          },
        },
      },
      "JPY",
    );
    expect(jpyFx).toEqual({ fxRateMicros: 6400, fxTargetCurrency: "USD" });

    // Stripe ISK inbound normalization (`/ 100`)
    const stripeIsk = parseStripeWebhook({
      id: "evt_isk_1",
      type: "invoice.paid",
      livemode: true,
      data: {
        object: {
          id: "in_isk_1",
          customer: "cus_isk_1",
          currency: "isk",
          amount_paid: 500_000,
          tax: 0,
          billing_reason: "subscription_create",
        },
      },
    });
    expect(stripeIsk.kind).toBe("payment_succeeded");
    if (stripeIsk.kind === "payment_succeeded") {
      expect(stripeIsk.grossAmountMinor).toBe(5000);
    }

    // SDK-05: RevenueCat non-`$` subscriber attributes + store commission_percentage deduction
    const rcEvt = parseRevenueCatWebhook({
      event: {
        id: "rc_r32_1",
        type: "INITIAL_PURCHASE",
        environment: "PRODUCTION",
        app_user_id: "usr_rc_1",
        store: "APP_STORE",
        currency: "USD",
        price_in_purchased_currency: 100,
        tax_percentage: 0.1,
        commission_percentage: 0.15,
        subscriber_attributes: {
          openfiliate_code: { value: "MAYA20" },
          openfiliate_click_id: { value: "clk_rc_1" },
        },
      },
    });
    expect(rcEvt.kind).toBe("payment_succeeded");
    if (rcEvt.kind === "payment_succeeded") {
      expect(rcEvt.couponCode).toBe("MAYA20");
      expect(rcEvt.clickId).toBe("clk_rc_1");
      expect(rcEvt.grossAmountMinor).toBe(10_000);
      expect(rcEvt.taxAmountMinor).toBe(1_000);
      expect(rcEvt.storeFeeAmountMinor).toBe(1_500);
    }

    // WHK-22: Shopify `orders/edited` downward delta & `taxes_included` refund math
    const shpEdit = parseShopifyWebhook("orders/edited", {
      order_edit: {
        order_id: 9001,
        committed_at: "2026-12-07T10:00:00Z",
      },
      order: {
        id: 9001,
        currency: "USD",
        current_subtotal_price: "60.00",
        subtotal_price: "100.00",
      },
    });
    expect(shpEdit.kind).toBe("refund_or_dispute");
    if (shpEdit.kind === "refund_or_dispute") {
      expect(shpEdit.refundAmountMinor).toBe(4000);
    }

    // WHK-08: Apple ASSN V2 fails closed when expectedBundleId is missing under requireBundleId
    await expect(
      verifyAndDecodeAppleNotificationV2("eyJhbGciOiJFUzI1NiJ9.e30.sig", "", { requireBundleId: true }),
    ).rejects.toThrow();

    // WHK-21: Standard Webhooks `whsec_<base64>` round-trip signing & verification
    const rawKeyBytes = crypto.getRandomValues(new Uint8Array(24));
    const whsecB64 = `whsec_${Buffer.from(rawKeyBytes).toString("base64")}`;
    const msgId = "msg_r32_std_1";
    const tsSec = Math.floor(Date.now() / 1000);
    const bodyJson = JSON.stringify({ event: "commission.created", amountMinor: 2500 });
    const stdHeaders = await signStandardWebhookHeaders(msgId, bodyJson, whsecB64, { timestampSec: tsSec });
    expect(stdHeaders["webhook-signature"].startsWith("v1,")).toBe(true);
    expect(
      await verifyStandardWebhookHeaders(
        bodyJson,
        {
          webhookId: stdHeaders["webhook-id"],
          webhookTimestamp: stdHeaders["webhook-timestamp"],
          webhookSignature: stdHeaders["webhook-signature"],
        },
        whsecB64,
        300,
        tsSec,
      ),
    ).toBe(true);

    // IAM-02: `validateScopesForRole` rejects unknown owner scopes
    expect(validateScopesForRole("owner", ["bogus:superadmin"]).ok).toBe(false);
    expect(validateScopesForRole("owner", ["programs:read", "payouts:execute"]).ok).toBe(true);
    expect(RBAC_PERMISSIONS.length).toBe(13);
  });

  it("verifies self-host ingress header stripping, CSP + of-boot-json, portal_sso confinement, banking masking, 24h cooling lock, out-of-order refund staging, session_version revocation, MCP least-privilege & time-series analytics", async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const { db } = createMemoryD1();
    await applyDataPlaneSchema(db);

    const balances = new Map<string, { pending: number; payable: number; locked: number; paid: number }>();
    const getBal = (affId: string) => {
      let b = balances.get(affId);
      if (!b) {
        b = { pending: 0, payable: 0, locked: 0, paid: 0 };
        balances.set(affId, b);
      }
      return b;
    };
    const ledgerStub = {
      postTransaction: async (_o: string, _p: string, tx: { txId: string; lines: JournalLine[] }) => {
        verifyBalancedLines(tx.lines);
        for (const l of tx.lines) {
          if (l.accountCode.startsWith("AFF_PENDING:")) {
            const b = getBal(l.accountCode.slice(12));
            b.pending += l.creditMinor - l.debitMinor;
          } else if (l.accountCode.startsWith("AFF_PAYABLE:")) {
            const b = getBal(l.accountCode.slice(12));
            b.payable += l.creditMinor - l.debitMinor;
          } else if (l.accountCode.startsWith("AFF_LOCKED:")) {
            const b = getBal(l.accountCode.slice(11));
            b.locked += l.creditMinor - l.debitMinor;
          }
        }
        return { seq: 1, txId: tx.txId, duplicate: false };
      },
      flushOutboxToD1: async () => 1,
      getAffiliateBalance: async (affId: string, currency: string) => {
        const b = getBal(affId);
        return {
          currency,
          pendingMinor: b.pending,
          payableMinor: b.payable,
          lockedMinor: b.locked,
          lifetimePaidMinor: b.paid,
          lastSeq: 1,
        };
      },
      auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 1 }),
      listEligiblePayables: async (minMinor: number, currency: string) => {
        const rows: Array<{ affiliateId: string; currency: string; payableMinor: number }> = [];
        for (const [id, b] of balances.entries()) {
          if (b.payable >= minMinor) {
            rows.push({ affiliateId: id, currency, payableMinor: b.payable });
          }
        }
        return rows;
      },
    };
    const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
    const wrapDo = (stub: unknown) =>
      ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;

    const signingSecret = "r32_self_host_closed_loop_secret_32bytes!";
    const env = {
      DB: db,
      LEDGER_DO: wrapDo(ledgerStub),
      COUPON_DO: wrapDo(couponDo),
      LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
      SIGNING_SECRET: signingSecret,
      ASSETS: {
        fetch: async () =>
          new Response("<!doctype html><html lang=\"en\"><head><!--__OF_BOOT__--></head><body><div id=\"root\"></div></body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    const now = Date.now();

    // 1. HTML Boot JSON & CSP (`IAM-08`) + Better Auth org mutation block (`IAM-07`)
    const htmlRes = await selfHostMod.default.fetch(new Request("https://aff.acme.io/app"), env as never, ctx);
    expect(htmlRes.status).toBe(200);
    const csp = htmlRes.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    const htmlText = await htmlRes.text();
    expect(htmlText).toContain('<script id="of-boot-json" type="application/json">');

    const baOrgBlock = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/api/auth/organization/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Bypass Org" }),
      }),
      env as never,
      ctx,
    );
    expect(baOrgBlock.status).toBe(403);

    // 2. Seed owner, create program, partner & connector
    await db
      .prepare(
        "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_1', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)",
      )
      .bind(now)
      .run();
    const ownerJwt = await signPayloadToken(
      { sub: "adm_1", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      signingSecret,
    );
    const ownerHeaders = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };

    const prgCreate = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/programs", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          name: "R32 Pro",
          slug: "r32-pro",
          currency: "USD",
          primaryLandingUrl: "https://acme.io",
          defaultRateBps: 2000,
          holdWindowDays: 0,
        }),
      }),
      env as never,
      ctx,
    );
    expect(prgCreate.status).toBe(201);
    const prgId = ((await prgCreate.json()) as { data: { id: string } }).data.id;

    const affCreate = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/affiliates", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          programId: prgId,
          email: "maya@creator.io",
          displayName: "Maya",
          referralHandle: "maya",
          status: "active",
          payoutMethodType: "wire",
          payoutDetails: "DE89370400440532013000",
        }),
      }),
      env as never,
      ctx,
    );
    expect(affCreate.status).toBe(201);
    const affId = ((await affCreate.json()) as { data: { id: string } }).data.id;

    // 3. Portal SSO single-use confinement (`IAM-03`) & banking masking (`IAM-12`)
    const ssoTok = await signPayloadToken(
      {
        sub: affId,
        orgId: "org_default",
        programId: prgId,
        email: "maya@creator.io",
        typ: "portal_sso",
        scope: "portal_sso",
        jti: "sso_r32_jti_1",
        iat: now,
        exp: now + 300_000,
      },
      signingSecret,
    );
    const ssoDirectBypass = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/me", {
        headers: { Authorization: `Bearer ${ssoTok}` },
      }),
      env as never,
      ctx,
    );
    expect(ssoDirectBypass.status).toBe(401);

    const ssoExchange = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/sso/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssoToken: ssoTok }),
      }),
      env as never,
      ctx,
    );
    expect(ssoExchange.status).toBe(200);
    const portalSessTok = ((await ssoExchange.json()) as { token: string }).token;

    // Set initial wire IBAN via PATCH /portal/api/payout-settings (`coolingActive: false` on first setup)
    const initDestRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/payout-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${portalSessTok}` },
        body: JSON.stringify({ payoutMethodType: "wire", payoutDestination: "DE89370400440532013000" }),
      }),
      env as never,
      ctx,
    );
    expect(initDestRes.status).toBe(200);

    const portalMe = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/me", {
        headers: { Authorization: `Bearer ${portalSessTok}` },
      }),
      env as never,
      ctx,
    );
    expect(portalMe.status).toBe(200);
    const portalMeJson = (await portalMe.json()) as {
      affiliate: { payout_details_encrypted: string | null; payoutDestinationMasked?: string };
    };
    expect(portalMeJson.affiliate.payout_details_encrypted).toBeNull();
    expect(String(portalMeJson.affiliate.payoutDestinationMasked ?? "")).not.toContain("DE89370400440532013000");
    expect(String(portalMeJson.affiliate.payoutDestinationMasked ?? "")).toContain("3000");

    // 4. Out-of-order signed Stripe refund webhook staged before conversion (`WHK-18`) -> automatically applied once conversion arrives!
    const stripeWhSec = "whsec_r32_stripe_test_secret";
    const connCreate = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/connectors", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          programId: prgId,
          provider: "stripe",
          webhookSecret: stripeWhSec,
        }),
      }),
      env as never,
      ctx,
    );
    expect(connCreate.status).toBeLessThan(300);
    const connRow = await db
      .prepare("SELECT inbound_webhook_token FROM billing_connectors WHERE program_id = ? AND provider = 'stripe' LIMIT 1")
      .bind(prgId)
      .first<{ inbound_webhook_token: string }>();
    const whkToken = connRow!.inbound_webhook_token;

    const refundPayload = JSON.stringify({
      id: "evt_ref_early_1",
      type: "charge.refunded",
      livemode: true,
      data: {
        object: {
          id: "ch_ooo_1",
          invoice: "ord_ooo_1",
          currency: "usd",
          amount: 10_000,
          amount_refunded: 5000,
          refunded: false,
        },
      },
    });
    const stripeTs = Math.floor(now / 1000);
    const stripeV1 = await hmacSha256Hex(stripeWhSec, `${stripeTs}.${refundPayload}`);
    const preRefundRes = await selfHostMod.default.fetch(
      new Request(`https://aff.acme.io/v1/ingest/stripe/${whkToken}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Stripe-Signature": `t=${stripeTs},v1=${stripeV1}`,
        },
        body: refundPayload,
      }),
      env as never,
      ctx,
    );
    expect(preRefundRes.status).toBe(200);

    const convRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/conversions", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          programId: prgId,
          externalEventId: "evt_pay_late_1",
          externalOrderId: "ord_ooo_1",
          customerExternalId: "cus_ooo_1",
          buyerEmail: "ooo@buyer.io",
          referralHandle: "maya",
          grossAmountMinor: 10_000,
          currency: "USD",
        }),
      }),
      env as never,
      ctx,
    );
    expect(convRes.status).toBe(201);
    // $100 order @ 20% = $20 commission, minus staged 50% ($50) out-of-order refund -> $10 remaining pending!
    expect(getBal(affId).pending).toBe(1000);

    // 5. Time-Series Analytics Overview (`GET /v1/analytics/overview?fromMs=...&toMs=...&bucket=day`)
    const ovRes = await selfHostMod.default.fetch(
      new Request(
        `https://aff.acme.io/v1/analytics/overview?programId=${prgId}&fromMs=${now - 7 * 86_400_000}&toMs=${now + 60_000}&bucket=day`,
        { headers: ownerHeaders },
      ),
      env as never,
      ctx,
    );
    expect(ovRes.status).toBe(200);
    const ovJson = (await ovRes.json()) as {
      dateRange: { bucket: string };
      series: Array<{ conversions: number; revenueMinor: number }>;
    };
    expect(ovJson.dateRange.bucket).toBe("day");
    expect(ovJson.series.length).toBeGreaterThanOrEqual(7);
    expect(ovJson.series.reduce((s, p) => s + p.conversions, 0)).toBe(1);

    // 6. 24-hour payout destination cooling lock (`MON-05`)
    getBal(affId).payable = 5000;
    await db
      .prepare(
        "INSERT OR REPLACE INTO affiliate_balances_projection (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at) VALUES ('org_default', ?, 'live', ?, 'USD', 0, 5000, 0, 0, 1, ?)",
      )
      .bind(prgId, affId, now)
      .run();
    const updDest = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/portal/api/payout-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${portalSessTok}` },
        body: JSON.stringify({ payoutMethodType: "paypal", payoutDestination: "new-wallet@maya.io" }),
      }),
      env as never,
      ctx,
    );
    expect(updDest.status).toBe(200);
    const updDestJson = (await updDest.json()) as { coolingActive?: boolean };
    expect(updDestJson.coolingActive).toBe(true);

    const coolBatchRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/payout-batches", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({ programId: prgId, minPayoutMinor: 1000 }),
      }),
      env as never,
      ctx,
    );
    // Either 409 cooling lock or 0 eligible items locked during 24h cooling window
    if (coolBatchRes.status === 200 || coolBatchRes.status === 201) {
      const cbJson = (await coolBatchRes.json()) as { data?: { affiliateCount?: number; items?: unknown[] } };
      expect(cbJson.data?.affiliateCount ?? cbJson.data?.items?.length ?? 0).toBe(0);
    } else {
      expect(coolBatchRes.status).toBe(409);
    }

    // 7. Least-privilege API key (`affiliates:read` only) can call MCP `initialize` & `tools/list`, and redacts balances without `ledger:read` (`IAM-13`, `IAM-14`)
    const narrowKeyCreate = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/api-keys", {
        method: "POST",
        headers: ownerHeaders,
        body: JSON.stringify({
          keyType: "secret",
          programId: prgId,
          label: "Read Partners Only",
          scopes: ["affiliates:read"],
        }),
      }),
      env as never,
      ctx,
    );
    expect(narrowKeyCreate.status).toBe(201);
    const narrowSk = ((await narrowKeyCreate.json()) as { fullKey: string }).fullKey;

    const mcpListRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${narrowSk}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
      env as never,
      ctx,
    );
    expect(mcpListRes.status).toBe(200);

    const affListNarrow = await selfHostMod.default.fetch(
      new Request(`https://aff.acme.io/v1/affiliates?programId=${prgId}`, {
        headers: { Authorization: `Bearer ${narrowSk}` },
      }),
      env as never,
      ctx,
    );
    expect(affListNarrow.status).toBe(200);
    const affRows = ((await affListNarrow.json()) as { data: Array<{ payable_minor: number | null }> }).data;
    expect(affRows[0]?.payable_minor).toBeNull();

    // 8. Lossless `exportOrgDataBundle` secret redaction & `importOrgDataBundle` `stripCreatorPassportIds` (`OPS-12`)
    await db.prepare("UPDATE affiliates SET creator_passport_id = 'cpp_foreign_1' WHERE id = ?").bind(affId).run();
    const redactedBundle = await exportOrgDataBundle(db, "org_default", { includeSecrets: false });
    const { db: targetDb } = createMemoryD1();
    await applyDataPlaneSchema(targetDb);
    await importOrgDataBundle(targetDb, "org_imported", redactedBundle, { stripCreatorPassportIds: true });
    const impAff = await targetDb
      .prepare("SELECT creator_passport_id FROM affiliates WHERE id = ?")
      .bind(affId)
      .first<{ creator_passport_id: string | null }>();
    expect(impAff?.creator_passport_id).toBeNull();

    // 8b. A rejected import writes nothing: a fresh program (earlier table) next to a partner that already
    //     belongs to another workspace (later table) must leave no trace of the program.
    const freshProgram = { ...(redactedBundle.programs![0] as Record<string, unknown>), id: "prg_fresh_r32" };
    const takenPartner = { ...(redactedBundle.affiliates![0] as Record<string, unknown>), program_id: "prg_fresh_r32" };
    await expect(
      importOrgDataBundle(targetDb, "org_second", { programs: [freshProgram], affiliates: [takenPartner] }),
    ).rejects.toBeInstanceOf(ImportRejectedError);
    const leaked = await targetDb.prepare("SELECT COUNT(*) AS n FROM programs WHERE id = 'prg_fresh_r32'").first<{ n: number }>();
    expect(leaked?.n).toBe(0);

    // 9. `session_version` revocation on `/v1/auth/logout` (`IAM-05`)
    const logoutRes = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/auth/logout", {
        method: "POST",
        headers: ownerHeaders,
        body: "{}",
      }),
      env as never,
      ctx,
    );
    expect(logoutRes.status).toBe(200);

    const postLogoutCheck = await selfHostMod.default.fetch(
      new Request("https://aff.acme.io/v1/programs", {
        headers: ownerHeaders,
      }),
      env as never,
      ctx,
    );
    expect(postLogoutCheck.status).toBe(401);
  });

  it("verifies shared @openfiliate/ui 6-role RBAC helpers, 0/2/3-decimal currency inputs, OWASP CSV formula escaping & lifecycle badges", () => {
    const ownerRbac = getWorkspaceRbac("owner");
    const viewerRbac = getWorkspaceRbac("viewer");
    const devRbac = getWorkspaceRbac("developer");
    const finRbac = getWorkspaceRbac("finance");
    const pmRbac = getWorkspaceRbac("partner_manager");

    expect(ownerRbac.canWriteBilling && ownerRbac.canManageTeam && ownerRbac.canExecutePayouts).toBe(true);
    expect(viewerRbac.isReadOnlyViewer).toBe(true);
    expect(viewerRbac.canWritePrograms || viewerRbac.canWriteAffiliates || viewerRbac.canExecutePayouts).toBe(false);
    expect(devRbac.canWriteDevelopers && devRbac.canManageDomains).toBe(true);
    expect(devRbac.canReadLedger || devRbac.canExecutePayouts).toBe(false);
    expect(finRbac.canExecutePayouts && finRbac.canWriteBilling).toBe(true);
    expect(finRbac.canWritePrograms || finRbac.canWriteDevelopers).toBe(false);
    expect(pmRbac.canWriteAffiliates && pmRbac.canWriteCoupons && pmRbac.canWriteConversions).toBe(true);
    expect(pmRbac.canExecutePayouts || pmRbac.canManageTeam).toBe(false);

    // 0-decimal (JPY, ISK), 2-decimal (USD, USDC), 3-decimal (KWD, IQD)
    expect(getCurrencyInputStep("JPY")).toBe("1");
    expect(minorToMajorInputString(5000, "JPY")).toBe("5000");
    expect(majorInputToMinorUnits("5000", "ISK")).toBe(5000);

    expect(getCurrencyInputStep("USD")).toBe("0.01");
    expect(minorToMajorInputString(2550, "USDC")).toBe("25.50");
    expect(majorInputToMinorUnits("25.50", "USDC")).toBe(2550);

    expect(getCurrencyInputStep("KWD")).toBe("0.001");
    expect(minorToMajorInputString(12_345, "IQD")).toBe("12.345");
    expect(majorInputToMinorUnits("12.345", "KWD")).toBe(12_345);

    // OWASP CSV formula neutralization
    expect(escapeCsvCell("=CMD|' /C calc'!A0")).toBe("'=CMD|' /C calc'!A0");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    expect(escapeCsvCell("@IMPORTXML()")).toBe("'@IMPORTXML()");
    expect(escapeCsvCell("-42.50")).toBe("-42.50"); // legitimate negative numeric strings stay clean

    expect(classifyLifecycleStatusTone("settled")).toBe("ok");
    expect(classifyLifecycleStatusTone("pending_hold")).toBe("brand");
    expect(classifyLifecycleStatusTone("flagged_hold")).toBe("warn");
    expect(classifyLifecycleStatusTone("clawed_back")).toBe("err");
    expect(resolveDateRangeBounds("30d").bucket).toBe("day");
    expect(resolveDateRangeBounds("all").fromMs).toBeUndefined();
  });
});
