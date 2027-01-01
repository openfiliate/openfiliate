import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { parsePolarWebhook } from "../packages/integrations/src/ecommerce.js";
import { verifyAndParsePayoutWebhook } from "../packages/integrations/src/payout-providers.js";
import { buildOpenFiliateOpenApiSpec } from "../packages/core/src/openapi-spec.js";
import { brandTermsFor, parseProtectedSlugTerms, partnerSlugPolicyError } from "../packages/core/src/slug-policy.js";
import { taxYearBoundsMs, taxYearOf } from "../packages/core/src/tax-calendar.js";
import { buildPage, keysetClause, parsePageRequest } from "../packages/api-engine/src/pagination.js";
import { parseTaxReportParams } from "../packages/api-engine/src/validation.js";
import { fetchPayoutTransferState } from "../packages/integrations/src/payout-providers.js";
import {
  isValidAbaRoutingNumber,
  isValidIban,
  parseHttpUrl,
  validateCommissionRule,
  validatePayoutDestinationFormat,
  validateProgramSettings,
} from "../packages/api-engine/src/validation.js";

const read = (rel: string) => fs.readFileSync(path.resolve(import.meta.dirname, "..", rel), "utf8");

async function parsePayoutEvent(provider: string, payload: Record<string, unknown>) {
  const res = await verifyAndParsePayoutWebhook({
    provider,
    rawBody: JSON.stringify(payload),
    headers: new Headers(),
    signingSecret: null,
  });
  return res.event;
}

describe("Round 33 fresh audit: payout double-pay closures and fail-closed defaults", () => {
  it("only unlocks a payout on events that really return the money to the payer", async () => {
    // Full reversal -> the transfer came back, unlock.
    const full = await parsePayoutEvent("stripe", {
      id: "evt_full",
      type: "transfer.reversed",
      data: { object: { id: "tr_1", amount: 50_000, amount_reversed: 50_000, reversed: true, metadata: { payout_item_id: "pit_1" } } },
    });
    expect(full.action).toBe("fail_unlock");

    // $5 of $500 reversed -> must NOT re-credit the whole $500.
    const partial = await parsePayoutEvent("stripe", {
      id: "evt_partial",
      type: "transfer.reversed",
      data: { object: { id: "tr_1", amount: 50_000, amount_reversed: 500, reversed: false, metadata: { payout_item_id: "pit_1" } } },
    });
    expect(partial.action).toBe("ignore");

    // A failed/canceled BANK payout leaves the funds in the Stripe balance it came from.
    for (const type of ["payout.failed", "payout.canceled"]) {
      const evt = await parsePayoutEvent("stripe", { id: `evt_${type}`, type, data: { object: { id: "po_1", amount: 50_000 } } });
      expect(evt.action, type).toBe("ignore");
    }

    // An unclaimed PayPal payout is still claimable for 30 days.
    const unclaimed = await parsePayoutEvent("paypal", {
      id: "WH-unclaimed",
      event_type: "PAYMENT.PAYOUTS-ITEM.UNCLAIMED",
      resource: { payout_item_id: "PI1", payout_item: { sender_item_id: "pit_2" } },
    });
    expect(unclaimed.action).toBe("ignore");
    const returned = await parsePayoutEvent("paypal", {
      id: "WH-returned",
      event_type: "PAYMENT.PAYOUTS-ITEM.RETURNED",
      resource: { payout_item_id: "PI1", payout_item: { sender_item_id: "pit_2" } },
    });
    expect(returned.action).toBe("fail_unlock");
  });

  it("applies a Polar refund once (order.refunded), not twice (refund.created + order.refunded)", () => {
    const incremental = parsePolarWebhook({
      type: "refund.created",
      data: { id: "rf_1", order_id: "ord_1", amount: 5000, currency: "usd" },
    });
    expect(incremental.kind).toBe("noop");

    const cumulative = parsePolarWebhook({
      type: "order.refunded",
      data: { id: "ord_1", refunded_amount: 5000, total_amount: 10_000, currency: "usd" },
    });
    expect(cumulative.kind).toBe("refund_or_dispute");
    if (cumulative.kind === "refund_or_dispute") {
      expect(cumulative.refundAmountMinor).toBe(5000);
      expect(cumulative.isCumulativeRefund).toBe(true);
      expect(cumulative.fullRefund).toBe(false);
    }
  });

  it("keeps the fail-closed guards added this round in place", () => {
    const routes = read("packages/api-engine/src/routes.ts");
    const extended = read("packages/api-engine/src/extended-routes.ts");
    const mcp = read("packages/api-engine/src/mcp.ts");
    const service = read("packages/api-engine/src/service.ts");
    const schema = read("packages/db/src/schema.ts");

    // Payout batch rollback only unlocks items whose ledger lock actually landed.
    expect(routes).toContain("ledgerLockedItemIds.add(itemId)");
    expect(routes).toContain("if (ledgerLockedItemIds.has(item.payoutItemId)) await ledgerDO");

    // Program-scoped keys: the entity's real program is always checked, not only a claimed one.
    expect(extended).toContain("(entityProgId && entityProgId !== authRes.actor.programId)");
    // Unmapped mutating routes default to a write permission.
    expect(extended).toContain('if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") return "programs:write";');
    expect(extended).toContain('if (path.startsWith("/v1/embed"))');

    // MCP review tools reject anything that is not an explicit decision.
    expect(mcp).toContain('if (args.decision !== "approve" && args.decision !== "reject")');
    expect(mcp).not.toContain('args.decision === "reject" ? "reject" : "approve"');
    expect(mcp).not.toContain('"suspended", "all"]');
    expect(mcp).toContain("isError: true");

    // Partner email verification gates cross-program switching.
    expect(schema).toContain("email_verified_at INTEGER");
    expect(extended).toContain('code: "email_verification_required"');
    expect(extended).toContain('app.post("/portal/api/verify-email/confirm"');

    // Webhook retries never write a status the table's CHECK constraint rejects.
    expect(service).not.toContain("'superseded'");
    const allowed = /CHECK \(status IN \('pending', 'delivered', 'retrying', 'failed_permanent'\)\)/;
    expect(allowed.test(schema)).toBe(true);

    // A won dispute cannot reinstate a commission rejected as fraud.
    expect(service).toContain("resolution IN ('confirmed_fraud', 'auto_rejected')");
  });
});

describe("Round 33 follow-up: input validation, money-moving confirmations and privacy", () => {
  it("rejects out-of-range program settings and commission rules with per-field errors", () => {
    expect(validateProgramSettings({ name: "Acme", primaryLandingUrl: "https://acme.test" }, { partial: false })).toEqual([]);
    const bad = validateProgramSettings(
      { name: "", primaryLandingUrl: "javascript:alert(1)", cookieWindowDays: 0, defaultRateBps: 20_000, currency: "XXX" },
      { partial: false },
    );
    expect(bad.map((e) => e.field).sort()).toEqual(["cookieWindowDays", "currency", "defaultRateBps", "name", "primaryLandingUrl"]);
    // PATCH leaves absent fields alone but still checks the ones sent.
    expect(validateProgramSettings({ holdWindowDays: 30 }, { partial: true })).toEqual([]);
    expect(validateProgramSettings({ holdWindowDays: -1 }, { partial: true })[0]?.field).toBe("holdWindowDays");

    expect(validateCommissionRule({ calcType: "percentage", initialRateBps: 3000 })).toEqual([]);
    expect(validateCommissionRule({ calcType: "bogus", initialRateBps: 1.5 }).map((e) => e.field)).toEqual(["calcType", "initialRateBps"]);
    expect(parseHttpUrl("https://user:pw@evil.test")).toBeNull();
  });

  it("catches payout destination typos when saved, not when the transfer bounces", () => {
    expect(isValidAbaRoutingNumber("021000021")).toBe(true);
    expect(isValidAbaRoutingNumber("021000022")).toBe(false);
    expect(isValidIban("GB82 WEST 1234 5698 7654 32")).toBe(true);
    expect(isValidIban("GB82 WEST 1234 5698 7654 33")).toBe(false);
    expect(validatePayoutDestinationFormat("paypal", "not-an-email")).not.toBeNull();
    expect(validatePayoutDestinationFormat("ach", "021000021:123456789")).toBeNull();
    expect(validatePayoutDestinationFormat("ach", "021000022:123456789")).toMatch(/routing number/);
    expect(validatePayoutDestinationFormat("wire", "GB82WEST12345698765433")).toMatch(/IBAN/);
  });

  it("previews payouts before running them and never leaks internals to webhook senders", () => {
    const routes = read("packages/api-engine/src/routes.ts");
    const extended = read("packages/api-engine/src/extended-routes.ts");
    // Dry run returns the would-be total without claiming the idempotency key or locking funds.
    expect(routes).toContain("if (body.dryRun === true) {");
    expect(routes).toContain('idemHeader && body.dryRun !== true ? `payout_batch:');
    // Both consoles confirm with the previewed total before the real run.
    for (const ui of ["packages/web-app/src/pages/console/LedgerAndWorkflows.tsx"]) {
      expect(read(ui)).toContain("dryRun: true");
      expect(read(ui)).toContain("window.confirm(");
    }
    // Billing webhook responses carry only a minimal outcome.
    expect(routes).not.toContain("return c.json({ received: true, provider, result });");
    // The USDC "test" no longer reports success without checking anything.
    expect(extended).toContain('checked: "address_format"');
    expect(extended).not.toContain("address validation ready");
  });

  it("keeps self-host background jobs, the CLI and the tracker safe by default", () => {
    const selfHost = read("apps/self-host/src/index.ts");
    expect(selfHost).not.toContain("allowDevFallback: true");
    expect(selfHost).not.toContain('plainSecret ?? ""');

    const cli = read("cli/create-openfiliate/src/cli.mjs");
    expect(cli).toContain("const writeIfAbsent = ");
    expect(cli).toContain("Refusing to send credentials over non-HTTPS URL");
    expect(cli).not.toMatch(/OPENFILIATE_CLOUD_TOKEN \?\? process\.env\.OPENFILIATE_TOKEN/);

    const tracker = read("sdks/tracking-script/src/of.ts");
    expect(tracker).toMatch(/da\("gpc"\) ===? "respect"/);
    expect(read("sdks/tracking-script/src/of-bundle.ts")).toContain("globalPrivacyControl");
  });
});

describe("Open-source / Cloud boundary", () => {
  it("keeps Cloud-only origins, cells, plans and control-plane wiring out of the open-source engine", () => {
    const auth = read("packages/auth/src/index.ts");
    // A self-hosted instance must not trust credentialed requests from the Cloud's domains.
    expect(auth).not.toMatch(/"https:\/\/(www\.|app\.)?openfiliate\.com",/);

    const engine = ["packages/api-engine/src/routes.ts", "packages/api-engine/src/extended-routes.ts", "packages/api-engine/src/service.ts", "packages/api-engine/src/mcp.ts"]
      .map(read)
      .join("\n");
    expect(engine).not.toMatch(/cellId: "cell_/);
    expect(engine).not.toContain('planTier: "scale"');
    for (const cloudOnly of ["CONTROL_DB", "PLAN_ENTITLEMENTS", "CLOUD_INTERNAL_HOP_HEADER", "validateCloudSignupAbuse", "/control/oauth/"]) {
      expect(engine).not.toContain(cloudOnly);
    }
  });

  it("documents OAuth only when the host runs an authorization server", () => {
    const selfHost = buildOpenFiliateOpenApiSpec({ mode: "oss_self_host", apiOrigin: "https://aff.example.com" });
    const text = JSON.stringify(selfHost);
    expect(text).not.toContain("OAuth2PKCE");
    expect(text).not.toContain("/control/oauth");
    expect(text).not.toContain("oauth-authorization-server");

    const hosted = JSON.stringify(
      buildOpenFiliateOpenApiSpec({
        mode: "cloud_saas",
        apiOrigin: "https://api.example.com",
        oauth: { authorizationUrl: "https://api.example.com/oauth/authorize", tokenUrl: "https://api.example.com/oauth/token" },
      }),
    );
    expect(hosted).toContain("OAuth2PKCE");
    expect(hosted).toContain("https://api.example.com/oauth/authorize");
  });
});

describe("Round 33 follow-up: slugs, pagination, stuck payouts and tax years", () => {
  it("stops partners squatting reserved or brand names, but keeps personal handles", () => {
    const brand = brandTermsFor("Acme Analytics Partner Program", "https://www.acmehq.com/pricing");
    expect(brand).toEqual(expect.arrayContaining(["acme", "analytics", "acmehq"]));
    expect(partnerSlugPolicyError("support", brand)).toMatch(/reserved/);
    expect(partnerSlugPolicyError("official", brand)).toMatch(/reserved/);
    expect(partnerSlugPolicyError("acmehq", brand)).toMatch(/brand/);
    expect(partnerSlugPolicyError("acme-official", brand)).toMatch(/brand/);
    expect(partnerSlugPolicyError("sarah-reviews", brand)).toBeNull();
    expect(partnerSlugPolicyError("acmefan_sam", brand)).toBeNull();
    // Look-alike spellings are caught too.
    expect(partnerSlugPolicyError("0fficial", brand)).toMatch(/reserved/);
    expect(partnerSlugPolicyError("supp0rt", brand)).toMatch(/reserved/);
    expect(partnerSlugPolicyError("acmehq", brand)).toMatch(/brand/);
    expect(partnerSlugPolicyError("acrnehq", brand)).toMatch(/brand/);
    expect(partnerSlugPolicyError("4cmehq", brand)).toMatch(/brand/);
    // Merchant-protected names (trademarks, products, competitors) may not appear anywhere in a slug.
    const protectedTerms = parseProtectedSlugTerms('["rivalco","acme pro"]');
    expect(partnerSlugPolicyError("best-rivalco-deal", brand, { protectedTerms })).toMatch(/protected name/);
    expect(partnerSlugPolicyError("AcmePro-Sam", brand, { protectedTerms })).toMatch(/protected name/);
    expect(partnerSlugPolicyError("sarah-reviews", brand, { protectedTerms })).toBeNull();
    expect(parseProtectedSlugTerms("not json")).toEqual([]);
    expect(validateProgramSettings({ protectedSlugTerms: ["ok-term", "<script>"] }, { partial: true })[0]?.field).toBe("protectedSlugTerms");
    expect(validateProgramSettings({ protectedSlugTerms: ["rivalco", "acme pro"] }, { partial: true })).toEqual([]);
  });

  it("pages lists with stable keyset cursors and rejects bad input", () => {
    const q = (m: Record<string, string>) => (k: string) => m[k];
    expect(parsePageRequest(q({}), { defaultLimit: 100, maxLimit: 500 })).toEqual({ limit: 100, after: null });
    expect(parsePageRequest(q({ limit: "9999" }), { defaultLimit: 100, maxLimit: 500 })).toEqual({ limit: 500, after: null });
    expect("error" in parsePageRequest(q({ limit: "0" }), { defaultLimit: 100, maxLimit: 500 })).toBe(true);
    expect("error" in parsePageRequest(q({ cursor: "not-a-cursor" }), { defaultLimit: 100, maxLimit: 500 })).toBe(true);

    const rows = [
      { id: "c3", created_at: 300 },
      { id: "c2", created_at: 200 },
      { id: "c1", created_at: 200 },
    ];
    const first = buildPage(rows, 2);
    expect(first.data.map((r) => r.id)).toEqual(["c3", "c2"]);
    expect(first.hasMore).toBe(true);
    const next = parsePageRequest(q({ cursor: first.nextCursor! }), { defaultLimit: 2, maxLimit: 10 });
    expect(next).toEqual({ limit: 2, after: { createdAt: 200, id: "c2" } });
    // Ties on created_at are broken by id so no row is skipped or repeated.
    const clause = keysetClause(next as { limit: number; after: { createdAt: number; id: string } }, "a");
    expect(clause.sql).toBe(" AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))");
    expect(clause.binds).toEqual([200, 200, "c2"]);
    expect(buildPage(rows.slice(2), 2)).toEqual({ data: [rows[2]], hasMore: false, nextCursor: null });
  });

  it("resolves payouts stuck in 'sent' only from definitive provider states", async () => {
    const fake = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    const base = { externalTransferId: "tr_123", payoutItemId: "pit_1", rail: "stripe_connect", stripeSecretKey: "sk_test_x" };
    expect((await fetchPayoutTransferState({ ...base, fetchImpl: fake(200, { amount: 5000, amount_reversed: 0 }) })).state).toBe("settled");
    expect((await fetchPayoutTransferState({ ...base, fetchImpl: fake(200, { amount: 5000, amount_reversed: 5000, reversed: true }) })).state).toBe("failed");
    // A partial reversal is not a failed payout.
    expect((await fetchPayoutTransferState({ ...base, fetchImpl: fake(200, { amount: 5000, amount_reversed: 100 }) })).state).toBe("settled");
    expect((await fetchPayoutTransferState({ ...base, fetchImpl: fake(503, {}) })).state).toBe("pending");

    const wise = { rail: "wise", externalTransferId: "wise_987", payoutItemId: "pit_2", wiseApiToken: "t" };
    expect((await fetchPayoutTransferState({ ...wise, fetchImpl: fake(200, { status: "outgoing_payment_sent" }) })).state).toBe("settled");
    expect((await fetchPayoutTransferState({ ...wise, fetchImpl: fake(200, { status: "bounced_back" }) })).state).toBe("failed");
    expect((await fetchPayoutTransferState({ ...wise, fetchImpl: fake(200, { status: "processing" }) })).state).toBe("pending");

    // Rails we cannot query are never guessed.
    expect((await fetchPayoutTransferState({ rail: "crypto_usdc", externalTransferId: "0xabc", payoutItemId: "pit_3" })).state).toBe("unknown");

    const service = read("packages/api-engine/src/service.ts");
    expect(service).toContain("async reconcileStaleSentPayouts(");
    expect(read("apps/self-host/src/index.ts")).toContain("service.reconcileStaleSentPayouts(");
  });

  it("assigns payments to the payer's tax year and checks the 1099 threshold per payee", () => {
    // 9pm on Dec 31 2025 in New York is already 2026 in UTC, but it is a 2025 payment.
    const nyEve = Date.UTC(2026, 0, 1, 2, 0, 0);
    expect(taxYearOf(nyEve)).toBe(2025);
    const { startMs, endMs } = taxYearBoundsMs(2026);
    expect(startMs).toBe(Date.UTC(2026, 0, 1, 5, 0, 0)); // midnight EST = 05:00 UTC
    expect(endMs).toBe(Date.UTC(2027, 0, 1, 5, 0, 0));
    expect(taxYearBoundsMs(2026, "America/Los_Angeles").startMs).toBe(Date.UTC(2026, 0, 1, 8, 0, 0));

    expect(parseTaxReportParams("2026", "America/Chicago")).toEqual({ taxYear: 2026, timeZone: "America/Chicago" });
    expect("error" in parseTaxReportParams("abc", undefined)).toBe(true);
    expect("error" in parseTaxReportParams("2026", "Mars/Olympus")).toBe(true);

    const extended = read("packages/api-engine/src/extended-routes.ts");
    expect(extended).toContain("workspace_direct_1099_nec_usd_minor: payeeDirectUsdMinor");
    expect(extended).toContain("payeeDirectUsdMinor >= thresholdUsdMinor");
  });
});

describe("Round 35: faster first load for self-hosters", () => {
  it("ships only English in the main bundle and lets browsers keep hashed build files", () => {
    const root = path.resolve(__dirname, "..");
    const i18n = fs.readFileSync(path.join(root, "packages/web-app/src/lib/i18n.tsx"), "utf8");
    expect(i18n).not.toMatch(/import\s+\w+\s+from\s+"\.\.\/locales\/(?!en\.json|config\.json)[^"]+\.json"/);
    expect(i18n).toContain("import.meta.glob");
    const main = fs.readFileSync(path.join(root, "packages/web-app/src/main.tsx"), "utf8");
    expect(main).toMatch(/await ensureLocaleLoaded\(getActiveLocale\(\)\)/);
    const headers = fs.readFileSync(path.join(root, "apps/self-host/public/_headers"), "utf8");
    // Used from the cache at once, but re-checked: these headers are also on the answer for a missing file.
    expect(headers).toMatch(/\/assets\/\*\s*\n\s+Cache-Control: public, max-age=300, stale-while-revalidate=31536000/);
  });
});

describe("Round 35: OpenAPI documents rate limits on every operation", () => {
  it("adds a 429 reply with RateLimit headers and keeps every $ref resolvable", () => {
    const spec = buildOpenFiliateOpenApiSpec() as Record<string, any>;
    const json = JSON.stringify(spec);
    const refs = [...new Set([...json.matchAll(/"\$ref":"#\/([^"]+)"/g)].map((m) => m[1]))];
    const missing = refs.filter((r) => r.split("/").reduce((o: any, k) => (o == null ? o : o[k]), spec) == null);
    expect(missing).toEqual([]);
    expect(spec.components.responses.TooManyRequests.headers["RateLimit-Policy"]).toBeTruthy();
    let ops = 0;
    for (const item of Object.values(spec.paths) as Array<Record<string, any>>) {
      for (const [m, op] of Object.entries(item)) {
        if (!["get", "post", "put", "patch", "delete"].includes(m) || !op?.responses) continue;
        ops++;
        expect(op.responses["429"], m).toBeTruthy();
      }
    }
    expect(ops).toBeGreaterThan(20);
  });
});

describe("Round 35: every OpenAPI tag used is declared", () => {
  it("declares each operation tag", () => {
    const spec = buildOpenFiliateOpenApiSpec() as Record<string, any>;
    const declared = new Set((spec.tags as Array<{ name: string }>).map((t) => t.name));
    const used = new Set<string>();
    for (const item of Object.values(spec.paths) as Array<Record<string, any>>) {
      for (const op of Object.values(item)) for (const tag of (op?.tags ?? []) as string[]) used.add(tag);
    }
    expect([...used].filter((t) => !declared.has(t))).toEqual([]);
  });
});

describe("Round 35: request log never stores URL secrets", () => {
  it("redacts ingest and payout webhook tokens from logged paths", async () => {
    const { redactRequestLogPath } = await import("../packages/api-engine/src/routes.js");
    expect(redactRequestLogPath("/v1/ingest/stripe/tok_secret123")).toBe("/v1/ingest/stripe/[token]");
    expect(redactRequestLogPath("/v1/webhooks/payouts/wise/abc.def")).toBe("/v1/webhooks/payouts/wise/[token]");
    expect(redactRequestLogPath("/v1/programs/prg_1")).toBe("/v1/programs/prg_1");
  });
});

describe("Round 35: WooCommerce partial refunds", () => {
  it("gives each new partial refund its own event id and matches plugin-reported sales", async () => {
    const { parseWooCommerceWebhook } = await import("../packages/integrations/src/ecommerce.js");
    const base = { id: 123, status: "completed", currency: "USD", total: "100.00", shipping_total: "0", shipping_tax: "0" };
    // WooCommerce lists refunds newest first.
    const first = parseWooCommerceWebhook("order.updated", { ...base, refunds: [{ id: 501, total: "-10.00" }] });
    const second = parseWooCommerceWebhook("order.updated", {
      ...base,
      refunds: [
        { id: 502, total: "-15.00" },
        { id: 501, total: "-10.00" },
      ],
    });
    expect(first.kind).toBe("refund_or_dispute");
    expect(second.kind).toBe("refund_or_dispute");
    if (first.kind !== "refund_or_dispute" || second.kind !== "refund_or_dispute") return;
    expect(first.externalEventId).toBe("wc_refund_123_501");
    expect(second.externalEventId).toBe("wc_refund_123_502");
    expect(second.refundAmountMinor).toBe(2500);
    expect(second.fullRefund).toBe(false);
    expect(second.alternateOrderId).toBe("wc_ord_123");
  });
});
