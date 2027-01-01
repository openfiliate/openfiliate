/**
 * App programs with partner codes, end to end: the code is typed in the app (or in the store), the store or
 * RevenueCat/Adapty reports the purchase, and the right partner is credited, once, at the right rate.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { createSingleTenantPorts } from "../apps/self-host/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/service.js";
import { encryptField, signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { fetchGooglePlayProductPurchase, fetchGooglePlaySubscriptionV2, parseAdaptyWebhook, parseAppleAppStoreV2Webhook, parseGooglePlayRtdnWebhook } from "../packages/integrations/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const DAY = 86_400_000;
const RC_AUTH = "rc-shared-authorization-value";
const ANON = "$RCAnonymousID:8069238d6049ce87cc529853916d624c";
afterEach(() => void vi.useRealTimers());

async function setup() {
  const selfHost = (await import("../apps/self-host/src/index.js")).default;
  const { db, sq } = createMemoryD1() as ReturnType<typeof createMemoryD1> & { sq: any };
  await applyDataPlaneSchema(db);
  const ns = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const secret = "app_codes_secret_32_bytes_minimum!!!!";
  const env = {
    DB: db,
    LEDGER_DO: ns(new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never)),
    COUPON_DO: ns(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: ns({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const now = Date.now();
  sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_a', 'org_default', 'o@acme.test', 'h', 'O', 'owner', 1, ?)").run(now);
  const jwt = await signPayloadToken({ sub: "adm_a", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 400 * DAY }, secret);
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = async (method: string, path: string, body?: unknown, auth = `Bearer ${jwt}`, headers: Record<string, string> = {}) => {
    const r = await selfHost.fetch(
      new Request(`https://aff.acme.test${path}`, { method, headers: { "Content-Type": "application/json", Authorization: auth, ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
      env as never,
      ctx,
    );
    const text = await r.text();
    let json: J = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* a page */
    }
    return { status: r.status, json, text, headers: r.headers };
  };
  const prog = await call("POST", "/v1/programs", { name: "App", primaryLandingUrl: "https://acme.test" });
  const pid = prog.json.data.id as string;
  const pk = `Bearer ${JSON.stringify(prog.json.keys ?? {}).match(/of_pk_[A-Za-z0-9_]+/)![0]}`;
  const partner = async (handle: string) => (await call("POST", "/v1/affiliates", { programId: pid, email: `${handle}@creator.test`, displayName: handle, referralHandle: handle })).json.data.id as string;
  const amy = await partner("amy");
  const bob = await partner("bob");
  const code = async (affiliateId: string, name: string, extra: J = {}) => {
    const r = await call("POST", "/v1/coupons", { programId: pid, affiliateId, code: name, ...extra });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.data as J;
  };
  sq.prepare("INSERT INTO billing_connectors (id, org_id, program_id, provider, credentials_enc, inbound_webhook_token, config_json, status, created_at) VALUES ('con_a', 'org_default', ?, 'revenuecat', ?, 'tok_a', '{}', 'active', ?)").run(
    pid,
    await encryptField(RC_AUTH, secret, { orgId: "org_default", purpose: "billing_connectors.credentials_enc" }),
    now,
  );
  let n = 0;
  const rc = (type: string, extra: J = {}) => {
    const id = `evt_${++n}`;
    const at = Date.now();
    return call(
      "POST",
      "/v1/ingest/revenuecat/tok_a",
      { event: { id, type, environment: "PRODUCTION", app_user_id: "user_1", original_app_user_id: extra.app_user_id ?? "user_1", aliases: [extra.app_user_id ?? "user_1"], product_id: "vip", transaction_id: `tx_${n}`, original_transaction_id: "tx_first", store: "APP_STORE", period_type: "NORMAL", price: 10, price_in_purchased_currency: 10, currency: "USD", commission_percentage: 0.15, tax_percentage: 0, purchased_at_ms: at, event_timestamp_ms: at, ...extra } },
      `Bearer ${RC_AUTH}`,
    );
  };
  const redeem = (name: string, user = "user_1", extra: J = {}, headers: Record<string, string> = {}) => call("POST", "/v1/sdk/coupons/redeem", { code: name, customerExternalId: user, platform: "ios", ...extra }, pk, headers);
  const service = new OpenFiliateService(env as never, createSingleTenantPorts(env as never));
  const svcCtx = { orgId: "org_default", envMode: "live" as const, actorType: "system", actorId: "test" };
  const ingest = (event: unknown) => service.ingestBillingEvent(db, svcCtx as never, pid, event as never) as Promise<J>;
  const sales = () => sq.prepare("SELECT cv.external_order_id AS o, cv.event_kind AS kind, cm.affiliate_id AS aff, cm.amount_minor AS amount FROM conversions cv LEFT JOIN commissions cm ON cm.conversion_id = cv.id ORDER BY cv.created_at, cv.id").all() as J[];
  return { call, sq, db, pid, pk, amy, bob, code, rc, redeem, service, ingest, sales };
}

describe("store offers shared by several partners", () => {
  it("credits the partner whose code was typed, not the first one with the same store offer", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20", { appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20" });
    await t.code(t.bob, "BOB20", { appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20" });
    expect((await t.redeem("BOB20")).json).toMatchObject({ valid: true, appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20" });
    expect((await t.rc("INITIAL_PURCHASE", { offer_code: "creators_20" })).json).toMatchObject({ attributed: true });
    expect(t.sales().map((s) => s.aff)).toEqual([t.bob]);
  });

  it("credits nobody when only a shared offer is known, and the one partner when the offer is theirs alone", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20", { appleOfferIdentifier: "creators_20" });
    await t.code(t.bob, "BOB20", { appleOfferIdentifier: "creators_20" });
    await t.code(t.amy, "AMYOWN", { appleOfferIdentifier: "amy_only" });
    await t.code(t.amy, "AMYOWN2", { appleOfferIdentifier: "amy_only" });
    expect((await t.rc("INITIAL_PURCHASE", { offer_code: "creators_20" })).json).toMatchObject({ attributed: false, reason: "store_offer_shared" });
    expect((await t.rc("INITIAL_PURCHASE", { app_user_id: "user_2", original_transaction_id: "tx_b", offer_code: "amy_only" })).json).toMatchObject({ attributed: true });
    expect(t.sales().map((s) => s.aff)).toEqual([t.amy]);
  });

  it("doesn't take a store offer's name for one of the brand's own sale codes, unless the brand listed it", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.call("PUT", `/v1/programs/${t.pid}/guardrails`, { allowHousePromoStacking: false, housePromoCodes: ["BLACKFRIDAY"] });
    await t.redeem("AMY20");
    await t.redeem("AMY20", "user_2");
    expect((await t.rc("INITIAL_PURCHASE", { offer_code: "intro_offer" })).json).toMatchObject({ attributed: true });
    expect((await t.rc("INITIAL_PURCHASE", { app_user_id: "user_2", original_transaction_id: "tx_b", offer_code: "BLACKFRIDAY" })).json).toMatchObject({ attributed: false, reason: "house_promo_excluded:BLACKFRIDAY" });
  });
});

describe("the same person under several ids", () => {
  it("finds the code typed before signing in, and keeps the ids together from then on", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.redeem("AMY20", ANON);
    expect((await t.rc("INITIAL_PURCHASE", { original_app_user_id: ANON, aliases: ["user_1", ANON] })).json).toMatchObject({ attributed: true });
    expect(t.sq.prepare("SELECT external_id, paid_invoice_count AS paid FROM customers").all()).toEqual([{ external_id: "user_1", paid: 1 }]);
    expect(t.sq.prepare("SELECT external_id FROM customer_aliases").all()).toEqual([{ external_id: ANON }]);
    expect((await t.rc("RENEWAL")).json).toMatchObject({ attributed: true });
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM customers").get()).toEqual({ n: 1 });
  });

  it("starts a trial under the signed-in id for a code typed anonymously", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.redeem("AMY20", ANON);
    expect((await t.rc("INITIAL_PURCHASE", { period_type: "TRIAL", price: 0, price_in_purchased_currency: 0, aliases: ["user_1", ANON] })).json).toMatchObject({ kind: "trial_started", attributed: true });
    expect(t.sq.prepare("SELECT external_id, subscription_status AS s FROM customers").all()).toEqual([{ external_id: "user_1", s: "trialing" }]);
  });

  it("never renames an id the brand chose: the anonymous one is added to it", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.redeem("AMY20", "user_1");
    await t.rc("INITIAL_PURCHASE", { app_user_id: ANON, original_app_user_id: ANON, aliases: [ANON, "user_1"] });
    expect(t.sq.prepare("SELECT external_id, paid_invoice_count AS paid FROM customers").all()).toEqual([{ external_id: "user_1", paid: 1 }]);
    expect(t.sq.prepare("SELECT external_id FROM customer_aliases").all()).toEqual([{ external_id: ANON }]);
  });

  it("the id that paid wins over another alias, and the latest code over an older one", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) });
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.code(t.bob, "BOB20");
    await t.redeem("AMY20", `${ANON}1`);
    vi.setSystemTime(Date.now() + DAY);
    await t.redeem("BOB20", `${ANON}2`);
    vi.setSystemTime(Date.now() + 60_000);
    await t.rc("INITIAL_PURCHASE", { aliases: ["user_1", `${ANON}1`, `${ANON}2`] });
    expect(t.sales().map((s) => s.aff)).toEqual([t.bob]);
  });

  it("finds the customer by the OpenFiliate id set as a subscriber attribute when the app used another user id", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    const res = (await t.redeem("AMY20", "app_user_77")).json;
    const attrs = Object.fromEntries(Object.entries(res.rewardPayload.subscriberAttributes as Record<string, string>).map(([k, value]) => [k, { value, updated_at_ms: Date.now() }]));
    expect(attrs.openfiliate_cid!.value).toMatch(/^cus_/);
    await t.rc("INITIAL_PURCHASE", { app_user_id: "rc_user_9", aliases: ["rc_user_9"], subscriber_attributes: attrs });
    expect(t.sq.prepare("SELECT external_id, paid_invoice_count AS paid FROM customers").all()).toEqual([{ external_id: "app_user_77", paid: 1 }]);
    await t.rc("RENEWAL", { app_user_id: "rc_user_9", aliases: ["rc_user_9"] });
    expect(t.sq.prepare("SELECT COUNT(*) AS n, MAX(paid_invoice_count) AS paid FROM customers").get()).toEqual({ n: 1, paid: 2 });
  });

  it("does not join a stranger to a customer who already paid because of a copied attribute", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    const cid = (await t.redeem("AMY20")).json.customer.id as string;
    await t.rc("INITIAL_PURCHASE");
    await t.rc("INITIAL_PURCHASE", { app_user_id: "stranger", aliases: ["stranger"], original_transaction_id: "tx_s", subscriber_attributes: { openfiliate_cid: { value: cid }, openfiliate_code: { value: "AMY20" } } });
    expect(t.sq.prepare("SELECT external_id, paid_invoice_count AS paid FROM customers ORDER BY external_id").all()).toEqual([
      { external_id: "stranger", paid: 1 },
      { external_id: "user_1", paid: 1 },
    ]);
  });

  it("credits by the partner id attribute alone", async () => {
    const t = await setup();
    expect((await t.rc("INITIAL_PURCHASE", { subscriber_attributes: { openfiliate_partner_id: { value: t.bob } } })).json).toMatchObject({ attributed: true });
    expect(t.sales().map((s) => s.aff)).toEqual([t.bob]);
  });

  it("Adapty: a code typed under the profile id is found once the user signed in", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.redeem("AMY20", "profile-1");
    const event = parseAdaptyWebhook({ event_type: "subscription_started", event_datetime: new Date().toISOString(), profile_id: "profile-1", customer_user_id: "user_1", event_properties: { environment: "Production", store: "app_store", currency: "USD", price_local: 10, price_usd: 10, proceeds_local: 8.5, vendor_transaction_id: "ad_1", vendor_original_transaction_id: "ad_1", vendor_product_id: "vip" } });
    expect(await t.ingest(event)).toMatchObject({ attributed: true });
    expect(t.sales().map((s) => s.aff)).toEqual([t.amy]);
  });
});

describe("free trials, then the first payment", () => {
  it("Apple: the first paid period after a trial is the first sale, later ones are renewals", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) });
    const t = await setup();
    t.sq.prepare("UPDATE commission_rules SET initial_rate_bps = 5000, renewal_rate_bps = 1000, recurrence_mode = 'recurring_lifetime' WHERE program_id = ?").run(t.pid);
    await t.code(t.amy, "AMY20");
    const token = (await t.redeem("AMY20")).json.appleAppAccountTokenUuid as string;
    const apple = (id: string, type: string, price: number) =>
      t.ingest(parseAppleAppStoreV2Webhook({ notificationType: type, notificationUUID: id, data: { environment: "Production", transactionInfo: { transactionId: id, originalTransactionId: "a1", appAccountToken: token, productId: "vip", currency: "USD", price, purchaseDate: Date.now(), ...(price === 0 ? { offerType: 1 } : {}) } } }));
    expect(await apple("a1", "SUBSCRIBED", 0)).toMatchObject({ kind: "trial_started", attributed: true });
    vi.setSystemTime(Date.now() + 7 * DAY);
    await apple("a2", "DID_RENEW", 10_000);
    vi.setSystemTime(Date.now() + 30 * DAY);
    await apple("a3", "DID_RENEW", 10_000);
    expect(t.sales().map((s) => [s.o, s.kind, s.amount])).toEqual([
      ["a2", "initial", 425],
      ["a3", "renewal", 85],
    ]);
  });
});

describe("Google Play", () => {
  const rtdn = (id: string, type: number, extra: J = {}) => ({ message: { messageId: id, data: btoa(JSON.stringify({ packageName: "com.acme", eventTimeMillis: String(Date.now()), subscriptionNotification: { notificationType: type, purchaseToken: "gtok", subscriptionId: "vip" }, ...extra })) } });

  it("credits the partner whose custom code the buyer typed in Google Play", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    const event = parseGooglePlayRtdnWebhook(rtdn("g1", 4), { orderId: "GPA.1", priceAmountMicros: 0, priceCurrencyCode: "USD", promotionCode: "amy20", offerId: "trial-30" } as never);
    expect(await t.ingest(event)).toMatchObject({ kind: "trial_started", attributed: true });
    expect(t.sq.prepare("SELECT affiliate_id FROM customers").all()).toEqual([{ affiliate_id: t.amy }]);
  });

  it("keeps the customer when a new purchase replaces the old one", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.ingest(parseGooglePlayRtdnWebhook(rtdn("g1", 4), { orderId: "GPA.1", priceAmountMicros: 10_000_000, priceCurrencyCode: "USD", promotionCode: "AMY20" } as never));
    const upgraded = { message: { messageId: "g2", data: btoa(JSON.stringify({ eventTimeMillis: String(Date.now()), subscriptionNotification: { notificationType: 4, purchaseToken: "gtok2", subscriptionId: "pro" } })) } };
    expect(await t.ingest(parseGooglePlayRtdnWebhook(upgraded, { orderId: "GPA.2", priceAmountMicros: 20_000_000, priceCurrencyCode: "USD", linkedPurchaseToken: "gtok" } as never))).toMatchObject({ attributed: true });
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM customers").get()).toEqual({ n: 1 });
  });
});

describe("what Google Play says was paid", () => {
  const b64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  const usd = (units: number, nanos = 0) => ({ currencyCode: "USD", units: String(units), nanos });
  /** The two lookups, answered with what Google's API would send. */
  async function lookup(purchase: J, order: J | number, kind: "subscription" | "product" = "subscription") {
    const key = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const pem = `-----BEGIN PRIVATE KEY-----\n${b64((await crypto.subtle.exportKey("pkcs8", key.privateKey)) as ArrayBuffer)}\n-----END PRIVATE KEY-----`;
    const urls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (new URL(url).pathname === "/token") return Response.json({ access_token: "t", expires_in: 3600 });
      if (url.includes("/orders/")) return typeof order === "number" ? new Response("no", { status: order }) : Response.json(order);
      return Response.json(purchase);
    }) as typeof fetch;
    const opts = { packageName: "com.acme", purchaseToken: `tok_${Math.random()}`, serviceAccountEmail: `sa${Math.random()}@acme.test`, serviceAccountPrivateKeyPem: pem, fetchImpl, throwOnTransientError: true };
    return { found: kind === "product" ? await fetchGooglePlayProductPurchase({ ...opts, productId: "credits" }) : await fetchGooglePlaySubscriptionV2(opts), urls };
  }
  const sub = (type: number) => ({ message: { messageId: "m1", data: btoa(JSON.stringify({ eventTimeMillis: "1790000000000", subscriptionNotification: { notificationType: type, purchaseToken: "gtok" } })) } });
  const item = (extra: J) => ({ latestOrderId: "GPA.1", lineItems: [{ productId: "vip", autoRenewingPlan: { recurringPrice: usd(10) }, ...extra }] });

  it("books the amount after the discount, with its tax and Google's own fee", async () => {
    const { found, urls } = await lookup(item({ offerPhase: { introductoryPrice: {} }, signupPromotion: { vanityCode: { promotionCode: "AMY20" } } }), { orderId: "GPA.1", state: "PROCESSED", total: usd(9, 600_000_000), tax: usd(1, 600_000_000), developerRevenueInBuyerCurrency: usd(6, 800_000_000) });
    expect(urls.at(-1)).toContain("/applications/com.acme/orders/GPA.1");
    expect(parseGooglePlayRtdnWebhook(sub(4), found)).toMatchObject({ kind: "payment_succeeded", eventKind: "initial", externalOrderId: "GPA.1", grossAmountMinor: 960, taxAmountMinor: 160, storeFeeAmountMinor: 120, skuCode: "vip", storeOfferCode: "AMY20" });
  });

  it("knows a free trial, and doesn't guess a discounted price when the order can't be read", async () => {
    const trial = await lookup(item({ offerPhase: { freeTrial: {} } }), { total: usd(0), tax: usd(0), state: "PROCESSED" });
    expect(parseGooglePlayRtdnWebhook(sub(4), trial.found)).toMatchObject({ kind: "trial_started" });
    expect(parseGooglePlayRtdnWebhook(sub(4), (await lookup(item({ offerPhase: { freeTrial: {} } }), 403)).found)).toMatchObject({ kind: "trial_started" });
    expect(parseGooglePlayRtdnWebhook(sub(4), (await lookup(item({ offerPhase: { introductoryPrice: {} } }), 403)).found)).toMatchObject({ amountUnknown: true });
    expect(parseGooglePlayRtdnWebhook(sub(2), (await lookup(item({ offerPhase: { basePrice: {} } }), 403)).found)).toMatchObject({ kind: "payment_succeeded", grossAmountMinor: 1000, taxAmountMinor: 0 });
    // Google is down: the notification is sent again instead of being booked wrong.
    await expect(lookup(item({ offerPhase: { basePrice: {} } }), 503)).rejects.toThrow("orders.get");
  });

  it("records one-time purchases, which carry no price of their own", async () => {
    const buy = { message: { messageId: "m2", data: btoa(JSON.stringify({ eventTimeMillis: "1790000000000", oneTimeProductNotification: { notificationType: 1, purchaseToken: "otok", sku: "credits" } })) } };
    const order = { state: "PENDING", total: usd(15), tax: usd(0), lineItems: [{ productId: "credits", total: usd(5), tax: usd(0) }, { productId: "other", total: usd(10) }] };
    expect(parseGooglePlayRtdnWebhook(buy, (await lookup({ orderId: "GPA.7" }, order, "product")).found)).toMatchObject({ kind: "payment_succeeded", eventKind: "one_time", externalOrderId: "GPA.7", grossAmountMinor: 500, storeFeeAmountMinor: 75, skuCode: "credits" });
    expect(parseGooglePlayRtdnWebhook(buy, (await lookup({ orderId: "GPA.7" }, 403, "product")).found)).toMatchObject({ amountUnknown: true });
    // Redeemed with a one-time promo code: nothing was paid, nothing is unclear.
    expect(parseGooglePlayRtdnWebhook(buy, (await lookup({ orderId: "GPA.8", purchaseType: 1 }, 403, "product")).found)).toMatchObject({ kind: "noop" });
  });
});

describe("store offers on codes and programs", () => {
  it("can be set, changed and cleared on a code, and a replacement code keeps them", async () => {
    const t = await setup();
    const c = await t.code(t.amy, "AMY20", { mobileOfferingKey: "creators", appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20" });
    expect(c).toMatchObject({ mobile_offering_key: "creators", apple_offer_identifier: "creators_20", google_play_offer_id: "creators-20" });
    const rotated = (await t.call("POST", `/v1/coupons/${c.id}/rotate`, { reason: "leaked" })).json.data as J;
    const next = (rotated.newCoupon ?? rotated.coupon ?? rotated) as J;
    expect(t.sq.prepare("SELECT mobile_offering_key AS m, apple_offer_identifier AS a, google_play_offer_id AS g FROM coupons WHERE status = 'active'").all()).toEqual([{ m: "creators", a: "creators_20", g: "creators-20" }]);
    const patched = await t.call("PATCH", `/v1/coupons/${next.id}`, { appleOfferIdentifier: "spring", googlePlayOfferId: null });
    expect(patched.status, JSON.stringify(patched.json)).toBe(200);
    expect(t.sq.prepare("SELECT mobile_offering_key AS m, apple_offer_identifier AS a, google_play_offer_id AS g FROM coupons WHERE status = 'active'").all()).toEqual([{ m: "creators", a: "spring", g: null }]);
  });

  it("one offer set on the program is given to every partner's code, and a code's own offer comes first", async () => {
    const t = await setup();
    const saved = await t.call("PATCH", `/v1/programs/${t.pid}`, { mobileOfferingKey: "creators", appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20" });
    expect(saved.status, JSON.stringify(saved.json)).toBe(200);
    await t.code(t.amy, "AMY20");
    await t.code(t.bob, "BOB50", { mobileOfferingKey: "vip_offer" });
    for (const extra of [{}, { dryRun: true }]) {
      const a = (await t.redeem("AMY20", "user_1", extra)).json;
      expect(a).toMatchObject({ valid: true, mobileOfferingKey: "creators", appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20", rewardPayload: { mobileOfferingKey: "creators", appleOfferIdentifier: "creators_20", googlePlayOfferId: "creators-20" } });
      expect((await t.redeem("BOB50", "user_2", extra)).json).toMatchObject({ mobileOfferingKey: "vip_offer", appleOfferIdentifier: "creators_20" });
    }
    const v = (await t.call("POST", "/v1/sdk/coupons/validate", { code: "AMY20" }, t.pk)).json;
    expect(v).toMatchObject({ valid: true, rewardPayload: { mobileOfferingKey: "creators" } });
    // The program's offer is everybody's: it never decides who is credited.
    expect((await t.rc("INITIAL_PURCHASE", { app_user_id: "nobody", aliases: ["nobody"], offer_code: "creators_20" })).json).toMatchObject({ attributed: false });
  });

  it("no longer promises an offer the brand never set up", async () => {
    const t = await setup();
    const aff = (await t.call("POST", "/v1/affiliates", { programId: t.pid, email: "cleo@creator.test", displayName: "Cleo", referralHandle: "cleo" })).json.data;
    t.sq.prepare("UPDATE affiliates SET status = 'pending' WHERE id = ?").run(aff.id);
    t.sq.prepare("DELETE FROM coupons WHERE affiliate_id = ?").run(aff.id);
    t.sq.prepare("UPDATE programs SET auto_coupon_template = '{HANDLE}20' WHERE id = ?").run(t.pid);
    t.sq.prepare("UPDATE program_guardrails SET auto_issue_coupon_on_approve = 1 WHERE program_id = ?").run(t.pid);
    await t.service.approveAffiliate(t.db, { orgId: "org_default", envMode: "live", actorType: "system", actorId: "test" } as never, aff.id, "https://aff.acme.test");
    const auto = t.sq.prepare("SELECT code, mobile_offering_key AS m FROM coupons WHERE affiliate_id = ?").all(aff.id) as J[];
    expect(auto).toEqual([{ code: "CLEO20", m: null }]);
    // Codes issued before with the placeholder follow the program's offer once there is one.
    t.sq.prepare("UPDATE coupons SET mobile_offering_key = 'creator_default_offer' WHERE code = 'CLEO20'").run();
    expect((await t.redeem("CLEO20")).json.mobileOfferingKey).toBe("creator_default_offer");
    await t.call("PATCH", `/v1/programs/${t.pid}`, { mobileOfferingKey: "creators" });
    expect((await t.redeem("CLEO20")).json.mobileOfferingKey).toBe("creators");
  });
});

describe("links and code pages of an app program", () => {
  const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36";
  it("carry the partner and the code through Google Play to the installed app", async () => {
    const t = await setup();
    await t.call("PATCH", `/v1/programs/${t.pid}`, { primaryLandingUrl: "https://apps.apple.com/app/id123", androidPlayStoreUrl: "https://play.google.com/store/apps/details?id=com.acme&hl=en" });
    await t.code(t.amy, "AMY20");
    const page = await t.call("GET", "/c/AMY20", undefined, "", { "User-Agent": ANDROID });
    expect(page.status).toBe(200);
    const store = new URL(page.text.match(/https:\/\/play\.google\.com\/store[^"']+/)![0].replaceAll("&amp;", "&"));
    expect(store.searchParams.get("id")).toBe("com.acme");
    const ref = new URLSearchParams(store.searchParams.get("referrer") ?? "");
    expect(ref.get("promo")).toBe("AMY20");
    expect(ref.get("via")).toBe("amy");
  });
});

describe("the page with the code", () => {
  it("offers both stores on a computer and only the right one on a phone, never one that isn't a web address", async () => {
    const t = await setup();
    await t.call("PATCH", `/v1/programs/${t.pid}`, { primaryLandingUrl: "https://apps.apple.com/app/id123", androidPlayStoreUrl: "https://play.google.com/store/apps/details?id=com.acme&referrer=utm_source%3Dsite" });
    await t.code(t.amy, "AMY20");
    const hrefs = async (ua: string, path = "/c/AMY20", headers: J = {}) => [...(await t.call("GET", path, undefined, "", { "User-Agent": ua, ...headers })).text.matchAll(/class="btn" href="([^"]+)"/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));
    const desktop = await hrefs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15");
    expect(desktop.map((u) => new URL(u).hostname)).toEqual(["apps.apple.com", "play.google.com"]);
    expect(Object.fromEntries(new URLSearchParams(new URL(desktop[1]!).searchParams.get("referrer")!))).toEqual({ utm_source: "site", via: "amy", promo: "AMY20" });
    expect((await hrefs("Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X)")).map((u) => new URL(u).hostname)).toEqual(["apps.apple.com"]);

    // A short link also passes its click, except for visitors who must be asked first.
    const slug = (t.sq.prepare("SELECT short_slug FROM referral_links WHERE affiliate_id = ?").get(t.amy) as J)?.short_slug ?? (await t.call("POST", "/v1/links", { programId: t.pid, affiliateId: t.amy, destinationUrl: "https://apps.apple.com/app/id123" })).json.data.short_slug;
    t.sq.prepare("UPDATE referral_links SET link_mode = 'web_to_app_bridge' WHERE affiliate_id = ?").run(t.amy);
    const ref = async (country: string) => Object.fromEntries(new URLSearchParams(new URL((await hrefs("Mozilla/5.0 (Linux; Android 15)", `/r/${slug}?sub1=video7`, { "cf-ipcountry": country }))[0]!).searchParams.get("referrer")!));
    expect(await ref("US")).toMatchObject({ via: "amy", promo: "AMY20", sub1: "video7", of_cid: expect.stringMatching(/^clk_/) });
    expect(await ref("DE")).not.toHaveProperty("of_cid");
    // A used-up code isn't shown any more.
    t.sq.prepare("UPDATE coupons SET max_redemptions = 1, redeemed_count = 1 WHERE code = 'AMY20'").run();
    expect(await ref("US")).not.toHaveProperty("promo");
  });
});

describe("after the first sale", () => {
  it("a refund and a cancellation under the old anonymous id still reach the sale and the customer", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.redeem("AMY20", ANON);
    await t.rc("INITIAL_PURCHASE", { transaction_id: "tx_sale", original_app_user_id: ANON, aliases: ["user_1", ANON] });
    await t.rc("EXPIRATION", { app_user_id: ANON, aliases: [ANON, "user_1"] });
    expect(t.sq.prepare("SELECT subscription_status AS s FROM customers").all()).toEqual([{ s: "canceled" }]);
    await t.rc("CANCELLATION", { app_user_id: ANON, aliases: [ANON, "user_1"], cancel_reason: "CUSTOMER_SUPPORT", transaction_id: "tx_sale", price: -10, price_in_purchased_currency: -10 });
    expect(t.sq.prepare("SELECT status FROM commissions").all()).toEqual([{ status: "voided" }]);
  });

  it("starts a trial for the partner a handle names", async () => {
    const t = await setup();
    expect((await t.rc("INITIAL_PURCHASE", { period_type: "TRIAL", price: 0, price_in_purchased_currency: 0, subscriber_attributes: { openfiliate_partner_id: { value: t.bob } } })).json).toMatchObject({ kind: "trial_started", attributed: true });
    expect(t.sq.prepare("SELECT affiliate_id AS a, click_id AS c FROM customers").all()).toEqual([{ a: t.bob, c: null }]);
  });

  it("a sale that waited for a code is forgotten after an hour, and can't be replayed by hand", async () => {
    const t = await setup();
    await t.rc("INITIAL_PURCHASE");
    expect((await t.call("GET", "/v1/billing-events")).json.data).toMatchObject([{ outcome: "not_credited", canReplay: false }]);
    expect(t.sq.prepare("SELECT waiting_customer_id AS w FROM billing_events").all()).toEqual([{ w: "user_1" }]);
    await t.service.runDataRetentionSweep(t.db, { now: Date.now() + 3_700_000 });
    expect(t.sq.prepare("SELECT waiting_customer_id AS w, event_json AS e FROM billing_events").all()).toEqual([{ w: null, e: null }]);
  });
});

describe("codes typed wrong, and codes typed by many people at once", () => {
  it("lets many buyers behind one mobile network redeem, while one person can't keep guessing", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    const ip = { "cf-connecting-ip": "100.64.7.9" };
    for (let i = 0; i < 40; i++) expect((await t.redeem("AMY20", `u${i}`, {}, ip)).json.valid, `buyer ${i}`).toBe(true);
    for (let i = 0; i < 12; i++) await t.redeem(`WRONG${i}`, `typo${i}`, {}, ip);
    expect((await t.redeem("AMY20", "late", {}, ip)).json.valid).toBe(true);
    for (let i = 0; i < 10; i++) await t.redeem(`GUESS${i}`, "guesser", {}, ip);
    expect((await t.redeem("AMY20", "guesser", {}, ip)).status).toBe(429);
  });
});

describe("why a purchase wasn't credited", () => {
  it("says the code was typed in the other mode", async () => {
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.redeem("AMY20");
    expect((await t.rc("INITIAL_PURCHASE", { environment: "SANDBOX" })).json).toMatchObject({ attributed: false, reason: "customer_in_live_mode" });
    expect((await t.rc("INITIAL_PURCHASE", { environment: "SANDBOX", app_user_id: "new", aliases: ["new"], subscriber_attributes: { openfiliate_code: { value: "AMY20" } } })).json).toMatchObject({ attributed: false, reason: "code_in_live_mode" });
    expect((await t.rc("INITIAL_PURCHASE", { environment: "SANDBOX", app_user_id: "new2", aliases: ["new2"] })).json).toMatchObject({ attributed: false, reason: "no_valid_attribution_touchpoint" });
  });

  it("credits a purchase that arrived just before its code, not one from long ago", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) });
    const t = await setup();
    await t.code(t.amy, "AMY20");
    await t.rc("INITIAL_PURCHASE", { app_user_id: "old", aliases: ["old"], original_transaction_id: "tx_old" });
    vi.setSystemTime(Date.now() + 2 * DAY);
    await t.rc("INITIAL_PURCHASE");
    expect(t.sales()).toEqual([]);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    await t.redeem("AMY20", "old");
    await t.redeem("AMY20", "user_1");
    await vi.waitFor(() => expect(t.sales().map((s) => s.aff)).toEqual([t.amy]));
    expect(t.sq.prepare("SELECT outcome, COUNT(*) AS n FROM billing_events GROUP BY 1 ORDER BY 1").all()).toEqual([
      { outcome: "credited", n: 1 },
      { outcome: "not_credited", n: 1 },
    ]);
  });
});
