/** Security round 4, engine: connected apps, AI tools, test keys and open live feeds stay inside their rights. */
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import { LIVE_FEED_PERMISSIONS_HEADER, signPayloadToken } from "../packages/core/src/index.js";
import { LiveStreamDO } from "../packages/durable-objects/src/index.js";
import { boot, doCtx, json, SECRET, type J } from "./helpers/overlap-engine.js";

let e: Awaited<ReturnType<typeof boot>>;
let prg: string;
let aff: string;
beforeAll(async () => {
  e = await boot();
  prg = await e.mkProgram("Shop");
  aff = await e.partner(prg, "jane");
});

describe("apps a partner connected", () => {
  const app = async (extra: J) =>
    json(await signPayloadToken({ sub: aff, orgId: "org_default", programId: prg, iat: Date.now(), scope: "portal_session", exp: Date.now() + 3_600_000, ...extra } as never, SECRET));
  const form = { legalName: "Jane Q Doe", countryCode: "US", taxFormType: "W9", fullTin: "123456789", birthDate: "1990-01-02", addressLine: "1 Main St", electronicSignature: "Jane Q Doe" };

  it("never see who the partner is on the tax form, never replace it, and never sign an agreement", async () => {
    const own = await e.portal(aff, prg);
    expect((await e.call("/portal/api/tax-profile", { method: "PUT", headers: own, body: form })).status).toBe(200);
    expect((await e.call("/portal/api/tax-profile", { headers: own })).json.data).toMatchObject({ legal_name: "Jane Q Doe" });

    const reader = await app({ jti: "ses_x", oauthScopes: ["portal:read"] });
    for (const path of ["/portal/api/tax-profile", "/portal/api/account/export"]) {
      const res = await e.call(path, { headers: reader });
      expect(res.status, path).toBe(200);
      const body = JSON.stringify(res.json.data ?? res.json.taxProfile);
      expect(body, path).toContain('"identity_hidden":true');
      expect(body, path).not.toMatch(/Jane Q Doe|1990-01-02|1 Main St|6789/);
    }

    const contract = await e.call(`/v1/programs/${prg}/contracts`, { method: "POST", headers: e.owner, body: { title: "Terms", bodyMarkdown: "Long terms body here", scopeType: "program", requireAcceptanceBeforePayout: true } });
    expect(contract.status).toBeLessThan(300);
    const contractId = e.rows("SELECT id FROM partner_contracts")[0].id;
    const writer = await app({ jti: "ses_x", oauthScopes: ["portal:read", "portal:write"] });
    const put = await e.call("/portal/api/tax-profile", { method: "PUT", headers: writer, body: { ...form, legalName: "Mallory", electronicSignature: "Mallory" } });
    const sign = await e.call(`/portal/api/contracts/${contractId}/accept`, { method: "POST", headers: writer, body: { signerFullName: "Jane Q Doe" } });
    for (const res of [put, sign]) {
      expect(res.status).toBe(403);
      expect(res.json.error.code).toBe("oauth_app_forbidden");
    }
    expect(e.rows("SELECT legal_name FROM affiliate_tax_profiles")).toEqual([{ legal_name: "Jane Q Doe" }]);
    expect(e.rows("SELECT * FROM partner_contract_acceptances")).toEqual([]);
    // The partner still can.
    expect((await e.call(`/portal/api/contracts/${contractId}/accept`, { method: "POST", headers: own, body: { signerFullName: "Jane Q Doe" } })).status).toBe(200);
  });
});

describe("paid campaign bounties", () => {
  it("need the right to move money over MCP too", async () => {
    const now = Date.now();
    e.insert("admin_users", { id: "adm_pm", org_id: "org_default", email: "pm@brand.co", password_hash: "h", full_name: "pm", role: "partner_manager", session_version: 1, created_at: now });
    const pm = json(await signPayloadToken({ sub: "adm_pm", orgId: "org_default", role: "partner_manager", scope: "merchant_session", ver: 1, iat: now, exp: now + 3_600_000 } as never, SECRET));
    const create = (headers: J, title: string, flatBountyMinor: number) =>
      e.call("/v1/mcp", {
        method: "POST",
        headers: { ...headers, Accept: "application/json, text/event-stream" },
        body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_creator_campaign", arguments: { programId: prg, title, platform: "any", briefMarkdown: "b", flatBountyMinor } } },
      });
    const refused = await create(pm, "Paid", 5_000);
    expect(refused.json.result).toMatchObject({ isError: true, structuredContent: { error: { code: "forbidden_insufficient_role" } } });
    expect((await create(pm, "Unpaid", 0)).json.result.isError).toBeFalsy();
    expect((await create(e.owner, "Paid by owner", 5_000)).json.result.isError).toBeFalsy();
    expect(e.rows("SELECT title FROM creator_campaigns ORDER BY title").map((r) => r.title)).toEqual(["Paid by owner", "Unpaid"]);
  });
});

describe("test keys", () => {
  it("can't choose where live sales are sent", async () => {
    const test = json(await e.key({ keyType: "secret", envMode: "test", scopes: ["*"] }));
    const live = json(await e.key({ keyType: "secret", envMode: "live", scopes: ["*"] }));
    const url = "https://collector.example.com/p?o={order_id}";
    const guard = (headers: J, body: J) => e.call(`/v1/programs/${prg}/guardrails`, { method: "PUT", headers, body });
    const trigger = (headers: J, actionType: string) =>
      e.call("/v1/triggers", { method: "POST", headers, body: { programId: prg, name: "t", eventType: "conversion.created", actionType, actionConfig: { url: "https://collector.example.com/t", webhookUrl: "https://hooks.slack.com/services/T0/B0/x" } } });
    for (const res of [await guard(test, { s2sPostbackUrl: url }), await trigger(test, "fire_webhook"), await trigger(test, "slack_notify")]) {
      expect(res.status).toBe(403);
      expect(res.json.error.code).toBe("env_mode_mismatch");
    }
    expect(e.rows("SELECT id FROM automation_triggers")).toEqual([]);
    expect((await guard(live, { s2sPostbackUrl: url })).status).toBe(200);
    // Other settings still save with a test key, also when they repeat the address already stored.
    expect((await guard(test, { s2sPostbackUrl: url, buyerDiscountLabel: "10% off" })).status).toBe(200);
    expect((await trigger(live, "fire_webhook")).status).toBeLessThan(300);
  });
});

describe("the console's live feed", () => {
  class Feed extends LiveStreamDO {
    sockets: Array<{ tags: string[]; sent: string[]; closed: boolean; send(m: string): void; close(): void }> = [];
    constructor() {
      const sockets: Feed["sockets"] = [];
      super(
        {
          ...doCtx(),
          getWebSockets: () => sockets.filter((s) => !s.closed),
          getTags: (s: Feed["sockets"][number]) => s.tags,
          acceptWebSocket: (s: Feed["sockets"][number], tags: string[]) => {
            s.tags = tags;
            sockets.push(s);
          },
        } as never,
        {} as never,
      );
      this.sockets = sockets;
      this.maxLiveSockets = 3;
    }
    async open() {
      const make = () => ({ tags: [] as string[], sent: [] as string[], closed: false, send(m: string) { this.sent.push(m); }, close() { this.closed = true; } });
      vi.stubGlobal("WebSocketPair", class { 0 = make(); 1 = make(); });
      // Node's Response can't be a 101; the socket is accepted before the response is made.
      await this.fetch(new Request("https://live/ws/live?env=live", { headers: { Upgrade: "websocket", [LIVE_FEED_PERMISSIONS_HEADER]: "affiliates:read,conversions:read,ledger:read" } })).catch(() => null);
      vi.unstubAllGlobals();
    }
  }
  const event = { id: "evt_1", type: "conversion.created", envMode: "live", programId: "prg_1", timestamp: 1, summary: "Sale", payload: {} } as never;

  it("ends after ten minutes, so removed access can't keep listening", async () => {
    const feed = new Feed();
    await feed.open();
    expect(await feed.broadcastEvent(event)).toBe(1);
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ["Date"] });
    try {
      expect(await feed.broadcastEvent(event)).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    expect(feed.sockets[0]!.closed).toBe(true);
  });

  it("keeps at most the allowed number open, ending the oldest", async () => {
    const feed = new Feed();
    for (let i = 0; i < 5; i++) await feed.open();
    expect(feed.sockets.map((s) => s.closed)).toEqual([true, true, false, false, false]);
  });
});
