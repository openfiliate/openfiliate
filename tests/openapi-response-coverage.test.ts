/**
 * Calls the REST operations no other test reaches with a successful request, and checks each one
 * succeeds. Besides smoke-testing them, this gives `pnpm openapi:responses` (scripts/openapi-responses)
 * a real response for every operation, so the published OpenAPI document can describe what each returns.
 */
import { expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

it("succeeds on every operation the rest of the suite doesn't call", async () => {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
    listEligiblePayables: async () => [],
  };
  const secret = "openapi_coverage_secret_32_bytes_min!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: secret,
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_cov', 'org_default', 'o@acme.io', 'h', 'O', 'owner', 1, ?), ('adm_cov2', 'org_default', 'm@acme.io', 'h', 'M', 'viewer', 1, ?)",
    )
    .bind(now, now)
    .run();
  const jwt = await signPayloadToken({ sub: "adm_cov", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, secret);
  const H: Record<string, string> = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const failures: string[] = [];
  const call = async (method: string, path: string, body?: unknown, headers = H): Promise<J> => {
    const r = await selfHostMod.default.fetch(
      new Request(`https://aff.acme.io${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
      env as never,
      ctx,
    );
    const j = ((await r.json().catch(() => null)) ?? {}) as J;
    if (r.status >= 300) failures.push(`${r.status} ${method} ${path} ${JSON.stringify(j).slice(0, 200)}`);
    return j;
  };

  const prog = await call("POST", "/v1/programs", { name: "Coverage", primaryLandingUrl: "https://acme.io" });
  const pid = prog.data.id as string;
  const pk = JSON.stringify(prog.keys ?? {}).match(/of_pk_[A-Za-z0-9_]+/)?.[0] ?? "";
  const aid = (await call("POST", "/v1/affiliates", { programId: pid, email: "x@creator.io", displayName: "X", referralHandle: "xx" })).data.id as string;
  const aid2 = (await call("POST", "/v1/affiliates", { programId: pid, email: "y@creator.io", displayName: "Y", referralHandle: "yy" })).data.id as string;

  const grp = await call("POST", `/v1/programs/${pid}/groups`, { name: "VIP", rateBps: 3000 });
  await call("DELETE", `/v1/programs/${pid}/groups/${grp.data?.id ?? grp.id}`);
  const rules = await call("GET", `/v1/programs/${pid}/commission-rules`);
  await call("PATCH", `/v1/programs/${pid}/commission-rules/${rules.data[0].id}`, { initialRateBps: 2500 });
  const contract = await call("POST", `/v1/programs/${pid}/contracts`, { title: "Partner terms", bodyMarkdown: "Be nice." });
  await call("DELETE", `/v1/programs/${pid}/contracts/${contract.data?.id ?? contract.id}`);
  const source = await call("POST", "/v1/webhook-sources", { programId: pid, name: "Creem", provider: "custom" });
  await call("DELETE", `/v1/webhook-sources/${source.data?.id ?? source.id}`);
  await call("POST", `/v1/affiliates/${aid}/bonuses`, { amountMinor: 1000, reason: "launch" });

  await call("POST", "/v1/customers", { programId: pid, externalId: "c1", affiliateId: aid });
  const cid = (await call("GET", `/v1/customers?programId=${pid}`)).data[0].id as string;
  await call("PATCH", `/v1/customers/${cid}/assign`, { affiliateId: aid2, reason: "manual" });
  const sale = await call("POST", "/v1/conversions", { programId: pid, referralHandle: "xx", externalOrderId: "o1", customerExternalId: "c2", amountMinor: 5000, currency: "USD" });
  await call("POST", `/v1/conversions/${sale.conversion?.id}/review`, { decision: "approve" });

  const campaign = await call("POST", `/v1/programs/${pid}/campaigns`, { title: "Launch video", platform: "youtube", flatBountyMinor: 10000 });
  const campaignId = campaign.data?.id ?? campaign.id;
  await call("PATCH", `/v1/campaigns/${campaignId}`, { title: "Launch video 2" });
  await call("DELETE", `/v1/campaigns/${campaignId}`);

  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  const creative = await call("POST", "/v1/creatives/upload", { programId: pid, title: "Banner", fileName: "b.png", mimeType: "image/png", base64Data: png, assetType: "banner_image" });
  await call("DELETE", `/v1/creatives/${creative.data?.id ?? creative.id}`);
  await call("POST", "/v1/embed/referrals-token", { programId: pid, customerEmail: "buyer@b.io" });

  const key = await call("POST", "/v1/api-keys", { keyType: "secret", label: "tmp", envMode: "live" });
  await call("DELETE", `/v1/api-keys/${key.keyId ?? key.data?.keyId ?? key.id}`);
  const hook = await call("POST", "/v1/webhooks", { url: "https://hooks.acme.io/x", events: ["*"] });
  await call("POST", `/v1/webhooks/${hook.id}/rotate-secret`, {});
  await call("POST", `/v1/webhooks/${hook.id}/test`, {});
  await call("DELETE", `/v1/webhooks/${hook.id}`);
  const trigger = await call("POST", "/v1/triggers", { programId: pid, name: "Notify", eventType: "conversion.created", actionType: "fire_webhook", actionConfig: { url: "https://hooks.acme.io/t" } });
  await call("DELETE", `/v1/triggers/${trigger.data?.id ?? trigger.id}`);
  const connector = await call("POST", "/v1/connectors", { programId: pid, provider: "paddle", webhookSecret: "pdl_ntfset_secret_value_123" });
  await call("DELETE", `/v1/connectors/${connector.data?.id ?? connector.id}`);

  await call("PATCH", "/v1/team/adm_cov2", { role: "admin" });
  await call("DELETE", "/v1/team/adm_cov2");
  await call("DELETE", `/v1/affiliates/${aid2}/gdpr-erase`);
  await call("DELETE", `/v1/customers/${cid}/gdpr-erase`);
  await call("GET", `/v1/programs/${pid}/payout-config/stripe-app/link-account?affiliateId=${aid}`);

  const PK = { "Content-Type": "application/json", "X-OpenFiliate-Publishable-Key": pk };
  await call("GET", `/v1/sdk/coupons/validate?code=XX20&programId=${pid}`, undefined, PK);
  const code = (await call("GET", `/v1/coupons?programId=${pid}`)).data[0].code as string;
  await call("POST", "/v1/sdk/safelinks/mint", { programId: pid, couponCode: code }, PK);

  expect(failures).toEqual([]);
}, 60_000);
