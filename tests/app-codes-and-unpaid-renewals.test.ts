/**
 * An app with promo codes and a first-order-only commission: the code typed in the app is the customer's first
 * step, and a renewal that earns the partner nothing says so and doesn't stay "Pending" for good.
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

import { OpenFiliateService } from "../packages/api-engine/src/service.js";
import { encryptField, signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;
const DAY = 86_400_000;
const RC_AUTH = "rc-shared-authorization-value";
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
  const call = async (method: string, path: string, body?: unknown, auth = `Bearer ${jwt}`) => {
    const r = await selfHost.fetch(
      new Request(`https://aff.acme.test${path}`, { method, headers: { "Content-Type": "application/json", Authorization: auth }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
      env as never,
      ctx,
    );
    return { status: r.status, json: ((await r.json().catch(() => null)) ?? {}) as J };
  };
  const prog = await call("POST", "/v1/programs", { name: "App", primaryLandingUrl: "https://acme.test" });
  const pid = prog.json.data.id as string;
  const pk = `Bearer ${JSON.stringify(prog.json.keys ?? {}).match(/of_pk_[A-Za-z0-9_]+/)![0]}`;
  sq.prepare("UPDATE commission_rules SET recurrence_mode = 'one_time' WHERE program_id = ?").run(pid);
  const amy = (await call("POST", "/v1/affiliates", { programId: pid, email: "amy@creator.test", displayName: "Amy", referralHandle: "amy" })).json.data.id as string;
  sq.prepare("INSERT INTO coupons (id, org_id, program_id, env_mode, affiliate_id, code, status, buyer_discount_label, created_at, updated_at) VALUES ('cpn_amy', 'org_default', ?, 'live', ?, 'AMYVIP', 'active', '', ?, ?)").run(pid, amy, now, now);
  sq.prepare("INSERT INTO billing_connectors (id, org_id, program_id, provider, credentials_enc, inbound_webhook_token, config_json, status, created_at) VALUES ('con_a', 'org_default', ?, 'revenuecat', ?, 'tok_a', '{}', 'active', ?)").run(
    pid,
    await encryptField(RC_AUTH, secret, { orgId: "org_default", purpose: "billing_connectors.credentials_enc" }),
    now,
  );
  const purchase = (id: string, type: string) =>
    call(
      "POST",
      "/v1/ingest/revenuecat/tok_a",
      { event: { id, type, environment: "PRODUCTION", app_user_id: "user_1", original_app_user_id: "user_1", product_id: "vip", transaction_id: id, original_transaction_id: "tx_1", store: "APP_STORE", price: 10, price_in_purchased_currency: 10, currency: "USD", purchased_at_ms: Date.now(), event_timestamp_ms: Date.now() } },
      `Bearer ${RC_AUTH}`,
    );
  const redeem = (extra: J = {}) => call("POST", "/v1/sdk/coupons/redeem", { code: "AMYVIP", customerExternalId: "user_1", platform: "ios", ...extra }, pk);
  const service = new OpenFiliateService(env as never, {} as never);
  return { call, sq, db, pid, amy, purchase, redeem, service };
}

describe("a promo code typed in an app, then a purchase and a renewal", () => {
  it("records the code as the customer's first step, once, and measures the time to purchase from it", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) });
    const t = await setup();
    const typedAt = Date.now();
    expect((await t.redeem({ dryRun: true })).json.valid).toBe(true);
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM customer_events").get()).toEqual({ n: 0 });
    const res = await t.redeem();
    expect(res.json.valid).toBe(true);
    expect(t.sq.prepare("SELECT event_type, affiliate_id, coupon_id, source, occurred_at FROM customer_events").all()).toEqual([
      { event_type: "coupon", affiliate_id: t.amy, coupon_id: "cpn_amy", source: "browser", occurred_at: typedAt },
    ]);
    vi.setSystemTime(typedAt + 4 * DAY);
    await t.redeem();
    expect((await t.purchase("tx_1", "INITIAL_PURCHASE")).json).toMatchObject({ attributed: true });
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM customer_events WHERE event_type = 'coupon'").get()).toEqual({ n: 1 });
    const journey = (await t.call("GET", `/v1/customers/${res.json.customer.id}/journey`)).json.data;
    expect(journey.events.map((e: J) => e.type)).toEqual(["coupon", "signup", "sale"]);
    expect(journey.summary.timeToConvertMs).toBe(4 * DAY);
    expect(t.sq.prepare("SELECT first_touch_at FROM customer_paths").get()).toEqual({ first_touch_at: typedAt });
  });

  it("says why a renewal earned nothing, and approves it once its hold is over; a later refund still works", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 10, 1) });
    const t = await setup();
    await t.redeem();
    await t.purchase("tx_1", "INITIAL_PURCHASE");
    vi.setSystemTime(Date.now() + 1000);
    expect((await t.purchase("tx_2", "RENEWAL")).json).toMatchObject({ attributed: true });
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM commissions").get()).toEqual({ n: 1 });
    const events = (await t.call("GET", `/v1/billing-events?programId=${t.pid}`)).json.data as J[];
    expect(events.map((e) => [e.orderId, e.outcome, e.reason])).toEqual([
      ["tx_2", "credited", "no_commission_due"],
      ["tx_1", "credited", null],
    ]);

    const status = (id: string) => t.sq.prepare("SELECT status FROM conversions WHERE external_order_id = ?").get(id).status;
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    expect(await t.service.approveOrdersWithoutCommission(t.db)).toBe(0); // still on hold
    vi.setSystemTime(Date.now() + 100 * DAY);
    expect(await t.service.approveOrdersWithoutCommission(t.db)).toBe(1);
    // The order with a commission waits for that commission, as before.
    expect([status("tx_1"), status("tx_2")]).toEqual(["pending", "approved"]);
    await t.service.maturePendingCommissions(t.db, "org_default", t.pid);
    expect(status("tx_1")).toBe("approved");

    const conv = t.sq.prepare("SELECT id FROM conversions WHERE external_order_id = 'tx_2'").get() as { id: string };
    const refund = await t.call("POST", `/v1/conversions/${conv.id}/refund`, { fullRefund: true, reason: "customer_request" });
    expect(refund.status, JSON.stringify(refund.json)).toBeLessThan(300);
    expect(t.sq.prepare("SELECT refunded_amount_minor AS r FROM conversions WHERE id = ?").get(conv.id)).toEqual({ r: 850 }); // net of the 15% store fee
    expect(status("tx_2")).not.toBe("approved");
  });
});
