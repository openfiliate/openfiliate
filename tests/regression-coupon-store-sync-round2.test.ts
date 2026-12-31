/**
 * A created promo code, and a changed buyer discount, ask the hosting layer to update the connected store
 * (review of 2026-12-31: codes made after a store was connected never reached it).
 */
import { expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {}
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { signPayloadToken } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

it("creating a code and changing its discount are sent to the store, other edits and test codes are not", async () => {
  const worker = (await import("../apps/self-host/src/index.ts")).default;
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const now = Date.now();
  const secret = "coupon_store_sync_test_secret_32_bytes!";
  const sent: J[] = [];
  const stub = { getByName: () => ({ upsertCouponQuota: async () => ({}), broadcastEvent: async () => {} }) };
  const env = { DB: db, LEDGER_DO: stub, COUPON_DO: stub, LIVE_DO: stub, SIGNING_SECRET: secret, EVENTS_QUEUE: { send: async (m: J) => void sent.push(m) } };
  await db.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_1', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)").bind(now).run();
  const jwt = await signPayloadToken({ sub: "adm_1", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 }, secret);
  const call = async (path: string, method: string, body: J) => {
    const res = await worker.fetch(
      new Request(`https://aff.acme.io${path}`, { method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` }, body: JSON.stringify(body) }),
      env as never,
      { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext,
    );
    const json = (await res.json()) as J;
    expect(res.status, JSON.stringify(json)).toBeLessThan(300);
    return (json.data ?? json) as J;
  };
  const syncs = () => sent.splice(0).filter((m) => m.eventType === "internal.coupon_store_sync").map((m) => ({ orgId: m.orgId, programId: m.programId, envMode: m.envMode, ...m.data }));

  const programId = (await call("/v1/programs", "POST", { name: "Program A", primaryLandingUrl: "https://acme.io", currency: "USD" })).id as string;
  await db
    .prepare("INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES ('aff_1', 'org_default', ?, 'maya', 'm@x.io', 'm@x.io', 'Maya', 'active', ?)")
    .bind(programId, now)
    .run();
  sent.length = 0;
  const scope = { orgId: "org_default", programId, envMode: "live" };

  const coupon = await call("/v1/coupons", "POST", { programId, affiliateId: "aff_1", code: "MAYA10", buyerDiscountLabel: "10% OFF" });
  expect(syncs()).toEqual([{ ...scope, reason: "coupon.created", couponId: coupon.id }]);
  await call(`/v1/coupons/${coupon.id}`, "PATCH", { buyerDiscountLabel: "20% OFF" });
  expect(syncs()).toEqual([{ ...scope, reason: "coupon.discount_changed", couponId: coupon.id }]);
  await call(`/v1/coupons/${coupon.id}`, "PATCH", { buyerDiscountLabel: "20% OFF", maxRedemptions: 50 });
  expect(syncs()).toEqual([]);
  await call(`/v1/coupons/${coupon.id}`, "PATCH", { status: "paused" });
  expect(syncs()).toEqual([{ ...scope, reason: "coupon.updated", couponId: coupon.id }]);
  await db.prepare("UPDATE coupons SET env_mode = 'test' WHERE id = ?").bind(coupon.id).run();
  await call(`/v1/coupons/${coupon.id}`, "PATCH", { buyerDiscountLabel: "25% OFF" });
  expect(syncs()).toEqual([]);
});
