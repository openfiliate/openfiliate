/**
 * Partner MCP server (`/portal/mcp`): authenticated as the partner (never the brand), tools run the
 * partner portal API with the same rules, read-only grants can't write, and the token minted on the
 * portal acts like a connected app.
 */
import { describe, expect, it, vi } from "vitest";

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

import { portalSessionOwnerProblem, signPayloadToken, verifyPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { PARTNER_MCP_TOOLS } from "../packages/api-engine/src/partner-mcp.js";
import { createDoSqlCtx, createMemoryD1 } from "./helpers/access-matrix.js";

type J = Record<string, any>;

async function setup() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const ledgerStub = {
    postTransaction: async () => ({ seq: 1, txId: "jtx", duplicate: false }),
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 0 }),
    listEligiblePayables: async () => [],
  };
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "partner_mcp_test_secret_32_bytes_min!!";
  const env = { DB: db, LEDGER_DO: wrapDo(ledgerStub), COUPON_DO: wrapDo(couponDo), LIVE_DO: wrapDo({ broadcastEvent: async () => {} }), SIGNING_SECRET: signingSecret };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, ctx);
  await applyDataPlaneSchema(db);
  const now = Date.now();
  await db
    .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_pm', 'org_default', 'owner@acme.io', 'hash', 'Owner', 'owner', 1, ?)")
    .bind(now)
    .run();
  const ownerJwt = await signPayloadToken({ sub: "adm_pm", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
  const H = { "Content-Type": "application/json", Authorization: `Bearer ${ownerJwt}` };
  const prog = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "PM Program", primaryLandingUrl: "https://acme.io", currency: "USD" }) })).json()) as J;
  const programId: string = prog.data?.id ?? prog.id;
  const join = async (email: string, name: string) => {
    const res = await call("/portal/api/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ programId, email, displayName: name, password: "correct-horse-battery" }),
    });
    const j = (await res.json()) as J;
    sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(j.affiliateId);
    return j as { affiliateId: string; token: string; referralHandle: string };
  };
  let rpcId = 0;
  const mcp = async (token: string | null, method: string, params?: unknown, extraHeaders: Record<string, string> = {}) => {
    const res = await call("/portal/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...extraHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) }),
    });
    return { res, body: (await res.json().catch(() => ({}))) as J };
  };
  const tool = async (token: string, name: string, args: J = {}) => mcp(token, "tools/call", { name, arguments: args });
  const sign = (claims: J) => signPayloadToken({ scope: "portal_session", iat: Date.now(), exp: Date.now() + 600_000, ...claims }, signingSecret);
  const decode = (token: string) => verifyPayloadToken<J>(token, signingSecret, { expectedScope: "portal_session" });
  return { call, db, sq, programId, join, mcp, tool, sign, decode, H, ownerJwt };
}

describe("partner MCP server (/portal/mcp)", () => {
  it("refuses brand credentials and missing tokens with an OAuth challenge naming the partner resource", async () => {
    const { mcp, ownerJwt } = await setup();
    for (const tok of [null, "of_sk_live_abcdefabcdefabcdef", "of_oat_whatever", ownerJwt]) {
      const { res, body } = await mcp(tok, "tools/list");
      expect(res.status).toBe(401);
      const www = res.headers.get("WWW-Authenticate") ?? "";
      expect(www).toContain('resource_metadata="https://aff.acme.io/.well-known/oauth-protected-resource/portal/mcp"');
      expect(www).toContain('scope="portal:read portal:write"');
      expect(body.error.code).toBe(-32001);
    }
    const brandKey = await mcp("of_sk_live_abcdefabcdefabcdef", "initialize");
    expect(brandKey.body.error.message).toContain("/v1/mcp");
  });

  it("refuses a brand's preview of a partner portal", async () => {
    const { join, mcp, sign, sq } = await setup();
    const a = await join("pia@creator.test", "Pia");
    const row = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    const preview = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, impersonatedBy: "usr_team" });
    const { res } = await mcp(preview, "tools/list");
    expect(res.status).toBe(403);
  });

  it("initializes and lists annotated tools with output schemas", async () => {
    const { join, mcp } = await setup();
    const a = await join("ivy@creator.test", "Ivy");
    const init = await mcp(a.token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(init.res.status).toBe(200);
    expect(init.body.result.protocolVersion).toBe("2025-11-25");
    expect(init.body.result.serverInfo.name).toBe("openfiliate-partner-mcp");
    const list = await mcp(a.token, "tools/list");
    const names = (list.body.result.tools as J[]).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["get_my_earnings", "list_my_commissions", "create_link", "request_payout"]));
    for (const t of list.body.result.tools as J[]) {
      expect(t.outputSchema?.type).toBe("object");
      expect(typeof t.annotations.readOnlyHint).toBe("boolean");
    }
    const payout = (list.body.result.tools as J[]).find((t) => t.name === "request_payout")!;
    expect(payout.annotations.destructiveHint).toBe(true);
    expect(PARTNER_MCP_TOOLS.find((t) => t.name === "list_my_links")!.annotations.readOnlyHint).toBe(true);
  });

  it("reads only the caller's own earnings and commissions, with status filter and cursor pagination", async () => {
    const { join, tool, sq, programId } = await setup();
    const a = await join("ana@creator.test", "Ana");
    const b = await join("ben@creator.test", "Ben");
    const now = Date.now();
    sq.prepare(
      "INSERT INTO affiliate_balances_projection (org_id, program_id, env_mode, affiliate_id, currency, pending_minor, payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at) VALUES ('org_default', ?, 'live', ?, 'USD', 1200, 3400, 0, 500, 1, ?)",
    ).run(programId, a.affiliateId, now);
    const ins = sq.prepare(
      "INSERT INTO commissions (id, org_id, program_id, env_mode, affiliate_id, commission_tier, currency, amount_minor, original_amount_minor, status, ledger_tx_id, matures_at, created_at, updated_at) VALUES (?, 'org_default', ?, 'live', ?, 1, 'USD', ?, ?, ?, 'tx', ?, ?, ?)",
    );
    for (let i = 0; i < 5; i++) ins.run(`cm_a${i}`, programId, a.affiliateId, 100 + i, 100 + i, i % 2 ? "approved" : "pending", now, now - i * 1000, now);
    ins.run("cm_b0", programId, b.affiliateId, 999, 999, "approved", now, now, now);

    const earn = await tool(a.token, "get_my_earnings");
    expect(earn.res.status).toBe(200);
    const sc = earn.body.result.structuredContent;
    expect(sc.currentProgram).toMatchObject({ currency: "USD", pendingMinor: 1200, payableMinor: 3400, lifetimePaidMinor: 500 });

    const p1 = await tool(a.token, "list_my_commissions", { limit: 2 });
    const page1 = p1.body.result.structuredContent;
    expect(page1.commissions.map((c: J) => c.id)).toEqual(["cm_a0", "cm_a1"]);
    expect(page1.pagination.hasMore).toBe(true);
    const p2 = await tool(a.token, "list_my_commissions", { limit: 10, cursor: page1.pagination.nextCursor });
    expect(p2.body.result.structuredContent.commissions.map((c: J) => c.id)).toEqual(["cm_a2", "cm_a3", "cm_a4"]);
    const approved = await tool(a.token, "list_my_commissions", { status: ["approved"] });
    expect(approved.body.result.structuredContent.commissions.every((c: J) => c.status === "approved")).toBe(true);
    // Never another partner's rows.
    expect(JSON.stringify([page1, p2.body, approved.body])).not.toContain("cm_b0");

    const bad = await tool(a.token, "list_my_commissions", { status: ["stolen"] });
    expect(bad.body.result.isError).toBe(true);
    expect(bad.body.result.structuredContent.error.code).toBe("invalid_arguments");
    const unknownArg = await tool(a.token, "get_my_earnings", { affiliateId: b.affiliateId });
    expect(unknownArg.body.result.isError).toBe(true);
  });

  it("creates links through the portal rules (slug taken, off-site destination) with next steps", async () => {
    const { join, tool } = await setup();
    const a = await join("cam@creator.test", "Cam");
    const ok = await tool(a.token, "create_link", { shortSlug: "cam-pricing", destinationUrl: "https://acme.io/pricing", sub1: "yt" });
    expect(ok.body.result.isError).toBeUndefined();
    expect(ok.body.result.structuredContent.link).toMatchObject({ shortSlug: "cam-pricing", shortPath: "/r/cam-pricing", sub1: "yt" });
    const dup = await tool(a.token, "create_link", { shortSlug: "cam-pricing", destinationUrl: "https://acme.io/" });
    expect(dup.body.result.structuredContent.error.code).toBe("slug_taken");
    expect(dup.body.result.structuredContent.error.nextStep).toContain("another shortSlug");
    const offsite = await tool(a.token, "create_link", { shortSlug: "cam-evil", destinationUrl: "https://evil.example/" });
    expect(offsite.body.result.isError).toBe(true);
    const links = await tool(a.token, "list_my_links");
    expect(links.body.result.structuredContent.links.some((l: J) => l.shortSlug === "cam-pricing")).toBe(true);
    const stats = await tool(a.token, "get_link_stats", { shortSlug: "cam-pricing" });
    expect(stats.body.result.structuredContent.link.shortSlug).toBe("cam-pricing");
  });

  it("read-only grants see no write tools and get an insufficient_scope step-up on writes", async () => {
    const { join, mcp, tool, sign, sq } = await setup();
    const a = await join("dee@creator.test", "Dee");
    const row = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    const ro = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, oauthScopes: ["portal:read"] });
    const list = await mcp(ro, "tools/list");
    const names = (list.body.result.tools as J[]).map((t) => t.name);
    expect(names).toContain("get_my_earnings");
    expect(names).not.toContain("create_link");
    const write = await tool(ro, "create_link", { shortSlug: "dee-x", destinationUrl: "https://acme.io/" });
    expect(write.res.status).toBe(403);
    expect(write.res.headers.get("WWW-Authenticate") ?? "").toContain('error="insufficient_scope"');
    expect(sq.prepare("SELECT COUNT(*) AS n FROM referral_links WHERE short_slug = 'dee-x'").get()).toMatchObject({ n: 0 });
  });

  it("payout requests need explicit confirmation, respect the minimum, and team members can't request", async () => {
    const { join, tool, sign, sq } = await setup();
    const a = await join("eli@creator.test", "Eli");
    const noConfirm = await tool(a.token, "request_payout", {});
    expect(noConfirm.body.result.isError).toBe(true);
    expect(noConfirm.body.result.structuredContent.error.code).toBe("invalid_arguments");
    const falseConfirm = await tool(a.token, "request_payout", { confirm: false });
    expect(falseConfirm.body.result.structuredContent.error.code).toBe("confirmation_required");
    const empty = await tool(a.token, "request_payout", { confirm: true });
    expect(empty.body.result.isError).toBe(true);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM payout_requests WHERE affiliate_id = ?").get(a.affiliateId)).toMatchObject({ n: 0 });

    const row = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    sq.prepare("INSERT INTO partner_team_members (id, org_id, affiliate_id, email, status, invited_at) VALUES ('ptm_1', ?, ?, 'helper@creator.test', 'active', ?)").run(row.org_id, a.affiliateId, Date.now());
    const member = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, teamMemberId: "ptm_1" });
    const memberPayout = await tool(member, "request_payout", { confirm: true });
    expect(memberPayout.body.result.structuredContent.error.code).toBe("team_member_forbidden");
    const memberPayouts = await tool(member, "list_my_payouts");
    expect(memberPayouts.body.result.structuredContent.withdrawalRequestsVisible).toBe(false);
  });

  it("messages: lists the thread and sends a reply as the partner", async () => {
    const { join, tool, sq } = await setup();
    const a = await join("fay@creator.test", "Fay");
    sq.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").run(Date.now(), a.affiliateId);
    const sent = await tool(a.token, "reply_to_message", { body: "Hi! Can I get a custom code?" });
    expect(sent.body.result.isError).toBeUndefined();
    const list = await tool(a.token, "list_messages");
    expect(list.body.result.structuredContent.messages[0].body).toBe("Hi! Can I get a custom code?");
    expect(list.body.result._meta["openfiliate/untrustedContent"]).toBe(true);
    const row = sq.prepare("SELECT sender FROM partner_messages WHERE affiliate_id = ?").get(a.affiliateId) as J;
    expect(row.sender).toBe("partner");
  });

  it("mints an assistant token only for the partner signed in directly; it can't change payout details", async () => {
    const { join, call, mcp, sign, sq } = await setup();
    const a = await join("gus@creator.test", "Gus");
    const minted = await call("/portal/api/mcp-token", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${a.token}` }, body: JSON.stringify({ access: "write" }) });
    expect(minted.status).toBe(201);
    const mj = ((await minted.json()) as J).data;
    expect(mj.scopes).toEqual(["portal:read", "portal:write"]);
    expect(mj.mcpUrl).toBe("https://aff.acme.io/portal/mcp");
    const list = await mcp(mj.token, "tools/list");
    expect(list.res.status).toBe(200);
    // The minted token acts like a connected app: no payout destination changes, no re-minting.
    const payoutChange = await call("/portal/api/payout-settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${mj.token}` },
      body: JSON.stringify({ payoutMethodType: "paypal", payoutDetails: "attacker@evil.example" }),
    });
    expect(payoutChange.status).toBe(403);
    expect(((await payoutChange.json()) as J).error.code).toBe("oauth_app_forbidden");
    const reMint = await call("/portal/api/mcp-token", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${mj.token}` }, body: "{}" });
    expect(reMint.status).toBe(403);
    const row = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    const preview = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, impersonatedBy: "usr_team" });
    const previewMint = await call("/portal/api/mcp-token", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${preview}` }, body: "{}" });
    expect(previewMint.status).toBe(403);
    // No session, no token.
    expect((await call("/portal/api/mcp-token", { method: "POST", body: "{}" })).status).toBe(401);
  });
});

describe("partner MCP: security review follow-ups", () => {
  const jsonHeaders = (token: string) => ({ "Content-Type": "application/json", Authorization: `Bearer ${token}` });
  const mint = async (call: (p: string, i?: RequestInit) => Promise<Response>, session: string, access: "read" | "write" = "write") => {
    const res = await call("/portal/api/mcp-token", { method: "POST", headers: jsonHeaders(session), body: JSON.stringify({ access }) });
    expect(res.status).toBe(201);
    return ((await res.json()) as J).data as { token: string; expiresAt: number };
  };

  it("a connected app's token never stands for the partner in person (consent, linking, email ownership)", () => {
    for (const extra of [{ jti: "ses_grant" }, { oauthScopes: ["portal:read"] }, { mcpToken: "ses_tok" }]) {
      expect(portalSessionOwnerProblem({ scope: "portal_session", ...extra }, null)?.code).toBe("connected_app_forbidden");
    }
    expect(portalSessionOwnerProblem({ scope: "portal_session", iat: Date.now() }, null)).toBeNull();
  });

  it("switching programs keeps an assistant token's expiry and id; a normal session still gets 7 days and a cookie", async () => {
    const { call, join, sq, H, decode, mcp } = await setup();
    const a = await join("sam@creator.test", "Sam");
    const prog2 = (await (await call("/v1/programs", { method: "POST", headers: H, body: JSON.stringify({ name: "PM Two", primaryLandingUrl: "https://acme.io", currency: "USD" }) })).json()) as J;
    const prog2Id: string = prog2.data?.id ?? prog2.id;
    const joined2 = (await (
      await call("/portal/api/join", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ programId: prog2Id, email: "sam@creator.test", displayName: "Sam", password: "correct-horse-battery" }),
      })
    ).json()) as J;
    const b2: string = joined2.affiliateId;
    expect(b2).toBeTruthy();
    sq.prepare("UPDATE affiliates SET status = 'active', email_verified_at = ? WHERE id IN (?, ?)").run(Date.now(), a.affiliateId, b2);

    const minted = await mint(call, a.token);
    const before = (await decode(minted.token))!;
    const sw = await call("/portal/api/switch-program", { method: "POST", headers: jsonHeaders(minted.token), body: JSON.stringify({ affiliateId: b2 }) });
    expect(sw.status).toBe(200);
    expect(sw.headers.get("Set-Cookie")).toBeNull();
    const switchedTok: string = ((await sw.json()) as J).token;
    const switched = (await decode(switchedTok))!;
    expect(switched.sub).toBe(b2);
    expect(switched.exp).toBe(before.exp);
    expect(switched.mcpToken).toBe(before.mcpToken);
    expect(switched.oauthScopes).toEqual(before.oauthScopes);
    // Switching back and forth never renews it.
    const sw2 = await call("/portal/api/switch-program", { method: "POST", headers: jsonHeaders(switchedTok), body: JSON.stringify({ affiliateId: a.affiliateId }) });
    expect(sw2.status).toBe(200);
    expect((await decode(((await sw2.json()) as J).token))!.exp).toBe(before.exp);

    const t0 = Date.now();
    const normal = await call("/portal/api/switch-program", { method: "POST", headers: jsonHeaders(a.token), body: JSON.stringify({ affiliateId: b2 }) });
    expect(normal.status).toBe(200);
    expect(normal.headers.get("Set-Cookie") ?? "").toContain("of_portal_sess=");
    const nClaims = (await decode(((await normal.json()) as J).token))!;
    expect(nClaims.exp).toBeGreaterThanOrEqual(t0 + 7 * 86_400_000 - 5_000);
    expect(nClaims.mcpToken).toBeUndefined();

    // The switched assistant token is still the same token: disconnecting it stops it too.
    expect((await mcp(switchedTok, "tools/list")).res.status).toBe(200);
    expect((await call("/portal/api/mcp-tokens", { method: "DELETE", headers: jsonHeaders(a.token) })).status).toBe(200);
    expect((await mcp(switchedTok, "tools/list")).res.status).toBe(401);
  });

  it("assistant tokens: listed without values, disconnected one by one or all at once, unknown ids refused", async () => {
    const { call, join, mcp, tool, sign, sq } = await setup();
    const a = await join("lea@creator.test", "Lea");
    const t1 = await mint(call, a.token, "write");
    const t2 = await mint(call, a.token, "read");
    const list = await call("/portal/api/mcp-tokens", { headers: jsonHeaders(a.token) });
    expect(list.status).toBe(200);
    const rows = ((await list.json()) as J).data as J[];
    expect(rows.map((r) => r.access).sort()).toEqual(["read", "write"]);
    expect(rows.find((r) => r.access === "read")).toMatchObject({ scopes: ["portal:read"], lastUsedAt: null });
    const listText = JSON.stringify(rows);
    for (const t of [t1.token, t2.token]) expect(listText).not.toContain(t);
    // Only a hash of the token id is stored.
    const stored = sq.prepare("SELECT token_id_hash FROM partner_mcp_tokens WHERE affiliate_id = ?").all(a.affiliateId) as J[];
    expect(stored).toHaveLength(2);

    expect((await tool(t1.token, "get_my_earnings")).res.status).toBe(200);
    expect((await tool(t2.token, "get_my_earnings")).res.status).toBe(200);
    // An assistant can't see or disconnect other assistants.
    expect((await call("/portal/api/mcp-tokens", { headers: jsonHeaders(t1.token) })).status).toBe(403);
    expect((await call("/portal/api/mcp-tokens", { method: "DELETE", headers: jsonHeaders(t1.token) })).status).toBe(403);

    // Disconnect one: it stops at once (tools/list, tool calls and the portal API), the other keeps working.
    const w = rows.find((r) => r.access === "write")!;
    expect((await call(`/portal/api/mcp-tokens/${w.id}`, { method: "DELETE", headers: jsonHeaders(a.token) })).status).toBe(200);
    expect((await call(`/portal/api/mcp-tokens/${w.id}`, { method: "DELETE", headers: jsonHeaders(a.token) })).status).toBe(404);
    const gone = await mcp(t1.token, "tools/list");
    expect(gone.res.status).toBe(401);
    expect(gone.body.error.data.code).toBe("assistant_token_revoked");
    expect((await tool(t1.token, "get_my_earnings")).res.status).toBe(401);
    const direct = await call("/portal/api/me", { headers: jsonHeaders(t1.token) });
    expect(direct.status).toBe(401);
    expect(((await direct.json()) as J).error.code).toBe("assistant_token_revoked");
    expect((await tool(t2.token, "get_my_earnings")).res.status).toBe(200);

    // Disconnect all.
    const all = await call("/portal/api/mcp-tokens", { method: "DELETE", headers: jsonHeaders(a.token) });
    expect(((await all.json()) as J).data.revoked).toBe(1);
    expect((await mcp(t2.token, "tools/list")).res.status).toBe(401);
    expect(((await (await call("/portal/api/mcp-tokens", { headers: jsonHeaders(a.token) })).json()) as J).data).toEqual([]);

    // A token id that was never recorded (signed elsewhere, or minted before this table) is refused.
    const row = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    const forged = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, oauthScopes: ["portal:read"], mcpToken: "ses_unknown" });
    expect((await mcp(forged, "tools/list")).res.status).toBe(401);
    // Another partner can't disconnect this partner's tokens.
    const t3 = await mint(call, a.token);
    const other = await join("max@creator.test", "Max");
    const mine = ((await (await call("/portal/api/mcp-tokens", { headers: jsonHeaders(a.token) })).json()) as J).data as J[];
    expect((await call(`/portal/api/mcp-tokens/${mine[0]!.id}`, { method: "DELETE", headers: jsonHeaders(other.token) })).status).toBe(404);
    expect((await tool(t3.token, "get_my_earnings")).res.status).toBe(200);
  });

  it("a token made before two-factor sign-in was turned on again says to reconnect (403, no retry loop)", async () => {
    const { call, join, tool, sign, sq } = await setup();
    const a = await join("ora@creator.test", "Ora");
    const row = sq.prepare("SELECT org_id, program_id FROM affiliates WHERE id = ?").get(a.affiliateId) as J;
    sq.prepare("UPDATE affiliates SET totp_enabled_at = ? WHERE id = ?").run(Date.now() - 60_000, a.affiliateId);
    const mfaSession = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, mfa: true });
    const minted = await mint(call, mfaSession);
    expect((await tool(minted.token, "get_my_earnings")).res.status).toBe(200);
    sq.prepare("UPDATE affiliates SET totp_enabled_at = ? WHERE id = ?").run(Date.now() + 1000, a.affiliateId);
    const res = await tool(minted.token, "get_my_earnings");
    expect(res.res.status).toBe(403);
    expect(res.res.headers.get("WWW-Authenticate")).toBeNull();
    expect(res.body.error.data.code).toBe("two_factor_required");
    expect(res.body.error.message).toContain("Reconnect");
    // A normal 2FA session is unaffected by the connected-app rule.
    const fresh = await sign({ sub: a.affiliateId, orgId: row.org_id, programId: row.program_id, mfa: true, iat: Date.now() + 2000 });
    expect((await call("/portal/api/me", { headers: jsonHeaders(fresh) })).status).toBe(200);
  });

  it("no credentials: the challenge carries no error code (RFC 6750 §3.1); a refused token gets invalid_token", async () => {
    const { mcp } = await setup();
    const none = await mcp(null, "tools/list");
    expect(none.res.status).toBe(401);
    const www = none.res.headers.get("WWW-Authenticate") ?? "";
    expect(www).toContain("resource_metadata=");
    expect(www).not.toContain("error=");
    const bad = await mcp("eyJub3QiOiJyZWFsIn0.sig", "tools/list");
    expect(bad.res.headers.get("WWW-Authenticate") ?? "").toContain('error="invalid_token"');
  });
});
