/**
 * Frontend-facing security follow-ups:
 *  1. Portal custom CSS: no resource-loading function survives sanitizing, closed or not, escaped or
 *     split by comments / removed pieces (`background:url(https://x` with no `)` still loads in CSS).
 *  2. `?sso=` login CSRF: the portal can tell when a link would replace an existing session with
 *     another partner account (it then asks), and stays silent for no session or the same account.
 *  3. `/ws/live`: the console opens the feed with a one-minute, single-use ticket
 *     (POST /v1/live/ticket) instead of its bearer token in the URL; `?token=` is no longer accepted.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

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

import { portalSsoSwitchesAccount, sanitizeCustomCssSafe, signInLongExpired, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, LiveStreamDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { createDoSqlCtx, createMemoryD1, doNamespace, json, type Headers } from "./helpers/access-matrix.js";

const RESOURCE_FN = /(?:url|image|image-set|cross-fade|src|expression|element|paint)\s*\(/i;

describe("1. portal custom CSS sanitizer", () => {
  it("stays linear on hostile input (no quadratic regex): 2 MB without separators cleans in well under a second", () => {
    for (const hostile of ["a".repeat(2_000_000), "url(".repeat(500_000), "/*".repeat(1_000_000), "@".repeat(2_000_000), "b:".repeat(1_000_000)]) {
      const t = Date.now();
      sanitizeCustomCssSafe(hostile);
      expect(Date.now() - t).toBeLessThan(500);
    }
  });

  const attacks = [
    "a{background:url(https://evil.example/beacon", // unclosed: CSS closes it at end of input
    "a{background:url( 'https://evil.example/q?x=1' }",
    "a{background:\\75 rl(https://evil.example/esc)}",
    "a{background:\\000075rl(https://evil.example/esc6)}",
    "a{background:u\\rl(https://evil.example/esc2)}",
    "a{background:URL(https://evil.example/upper)}",
    "a{background:u/**/rl(https://evil.example/comment)}",
    "a{background:image(https://evil.example/i.png)}",
    "a{background:image-set('https://evil.example/s.png' 1x)}",
    "a{background:-webkit-image-set(url(https://evil.example/w.png) 1x)}",
    "a{background:cross-fade(url(https://evil.example/c.png), red 50%)}",
    "a{background:src('https://evil.example/src.png')}",
    "a{background:url(\"https://evil.example/a;b\")}",
    "@font-face{font-family:x;src:url(https://evil.example/font.woff)}",
    "@font-face{font-family:x;src:url(https://evil.example/font-unclosed.woff",
    "a{x:ur;y:url(https://evil.example/join);l(x)}",
    "a{background:\\55\\52\\4c(https://evil.example/allhex)}",
    "@im@import 'https://evil.example/a.css';port 'https://evil.example/b.css';",
    "@import 'https://evil.example/unclosed.css'",
    "a{width:expression(alert(1)",
  ];
  for (const css of attacks) {
    it(`neutralizes ${JSON.stringify(css).slice(0, 70)}`, () => {
      const out = sanitizeCustomCssSafe(css);
      expect(out).not.toMatch(RESOURCE_FN);
      expect(out.toLowerCase()).not.toContain("@import");
      expect(out).not.toContain("evil.example");
      expect(out).not.toContain("\\");
    });
  }

  it("an escaped backslash can't build a second escape", () => {
    // `\5c 75rl(` is a literal backslash followed by `75rl(` (never `url(`); either way no backslash survives.
    const out = sanitizeCustomCssSafe("a{background:\\5c 75rl(https://evil.example/double)}");
    expect(out).not.toMatch(RESOURCE_FN);
    expect(out).not.toContain("\\");
  });

  it("keeps ordinary portal CSS", () => {
    const css = ".portal-card { border-radius: 12px; color: #222; } .of-btn { background: linear-gradient(90deg, #111, #333); padding: 4px 8px; }";
    expect(sanitizeCustomCssSafe(css)).toBe(css);
    // Only the declaration that loads something is dropped; its neighbours stay.
    const mixed = sanitizeCustomCssSafe(".hero { color: red; background: url(https://evil.example/x.png); padding: 2px; }");
    expect(mixed).toContain("color: red;");
    expect(mixed).toContain("padding: 2px;");
    expect(mixed).not.toMatch(RESOURCE_FN);
  });
});

describe("2. ?sso= account switch detection", () => {
  const secret = "frontend_security_sso_secret_32_bytes!!";
  const tok = (claims: Record<string, unknown>) => signPayloadToken({ iat: Date.now(), exp: Date.now() + 60_000, ...claims }, secret);

  it("asks before a link replaces a session of another partner, workspace or team member", async () => {
    const session = await tok({ sub: "aff_victim", orgId: "org_a", scope: "portal_session" });
    expect(portalSsoSwitchesAccount(session, await tok({ sub: "aff_attacker", orgId: "org_a", scope: "portal_sso" }))).toBe(true);
    expect(portalSsoSwitchesAccount(session, await tok({ sub: "aff_victim", orgId: "org_b", scope: "portal_sso" }))).toBe(true);
    const member = await tok({ sub: "aff_victim", orgId: "org_a", teamMemberId: "ptm_1", scope: "portal_session" });
    expect(portalSsoSwitchesAccount(member, await tok({ sub: "aff_victim", orgId: "org_a", scope: "portal_sso" }))).toBe(true);
    // A link it can't read is never applied silently over a session.
    expect(portalSsoSwitchesAccount(session, "garbage")).toBe(true);
  });

  it("no question without a session or for the same account", async () => {
    const sso = await tok({ sub: "aff_me", orgId: "org_a", programId: "prg_1", scope: "portal_sso" });
    expect(portalSsoSwitchesAccount("", sso)).toBe(false);
    expect(portalSsoSwitchesAccount(null, sso)).toBe(false);
    const session = await tok({ sub: "aff_me", orgId: "org_a", scope: "portal_session" });
    expect(portalSsoSwitchesAccount(session, sso)).toBe(false);
  });
});

describe("a stored sign-in that ran out", () => {
  const now = Date.now();
  const day = 86_400_000;
  const tok = (exp?: number) => signPayloadToken({ sub: "aff_me", iat: now - 60 * day, ...(exp ? { exp } : {}) }, "frontend_security_sso_secret_32_bytes!!");

  it("is dropped after a day, so a program's page doesn't wait for the server to refuse it", async () => {
    expect(signInLongExpired(await tok(now - 2 * day), now)).toBe(true);
    // A clock that is hours off signs nobody out, and what can't be read is left to the server.
    for (const kept of [await tok(now - day / 2), await tok(now + day), await tok(), "garbage", "", null]) expect(signInLongExpired(kept, now)).toBe(false);
  });
});

describe("3. /ws/live tickets", () => {
  const signingSecret = "frontend_security_ws_ticket_secret_32b!";
  const host = "https://aff.fs.test";
  let call: (path: string, init?: { method?: string; headers?: Headers; body?: unknown }) => Promise<Response>;
  let sq: import("node:sqlite").DatabaseSync;
  let liveNs: { getByName: (n: string) => LiveStreamDO };
  const liveReqs: Request[] = [];
  const realFetch = globalThis.fetch;
  let owner: Headers;
  let ownerToken = "";
  let readOnly: Headers;
  let program = "";

  beforeAll(async () => {
    const selfHostMod = await import("../apps/self-host/src/index.ts");
    const mem = createMemoryD1();
    sq = mem.sq;
    await applyDataPlaneSchema(mem.db);
    liveNs = doNamespace(() => {
      const d = new LiveStreamDO({ ...createDoSqlCtx(), getWebSockets: () => [], getTags: () => [], acceptWebSocket: () => {} } as never, {} as never);
      const orig = d.fetch.bind(d);
      (d as unknown as { fetch: (r: Request) => Promise<Response> }).fetch = (r: Request) => {
        liveReqs.push(r);
        return orig(r);
      };
      return d;
    }) as never;
    const env = {
      DB: mem.db,
      LEDGER_DO: doNamespace(() => new ProgramLedgerDO(createDoSqlCtx() as never, { DB: mem.db } as never)),
      COUPON_DO: doNamespace(() => new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
      LIVE_DO: liveNs,
      SIGNING_SECRET: signingSecret,
      ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    };
    const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
    globalThis.fetch = (async () => new Response("{}", { status: 503 })) as typeof fetch;
    call = (path, init = {}) =>
      selfHostMod.default.fetch(
        new Request(`${host}${path}`, {
          method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
          headers: init.headers ?? {},
          body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        }),
        env as never,
        ctx,
      );
    const now = Date.now();
    sq.prepare(
      "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_fs', 'org_default', 'o@fs.test', 'hash', 'O', 'owner', 1, ?)",
    ).run(now);
    ownerToken = await signPayloadToken({ sub: "adm_fs", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, signingSecret);
    owner = json(ownerToken);
    const must = async (path: string, body: unknown) => {
      const res = await call(path, { headers: owner, body });
      const j = (await res.json()) as Record<string, any>;
      if (res.status >= 300) throw new Error(`${path}: ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
      return j;
    };
    program = (await must("/v1/programs", { name: "FS", primaryLandingUrl: "https://fs.example.com" })).data.id;
    const k = await must("/v1/api-keys", { keyType: "secret", name: "ro", scopes: ["programs:read"], envMode: "test" });
    readOnly = json(String(k.data?.key ?? k.key ?? k.data?.secret ?? ""));
    const feed = liveNs.getByName("live:org_default");
    const base = { envMode: "live" as const, programId: program, timestamp: Date.now(), summary: "s" };
    await feed.broadcastEvent({ ...base, id: "evt_fs_click", type: "click.recorded", payload: { slug: "x" } });
    await feed.broadcastEvent({ ...base, id: "evt_fs_pay", type: "payout.completed", payload: { amountMinor: 100 } });
  }, 60_000);

  afterAll(() => {
    globalThis.fetch = realFetch;
  });

  const mint = async (h: Headers) => {
    const res = await call("/v1/live/ticket", { method: "POST", headers: h, body: {} });
    expect(res.status, await res.clone().text()).toBe(201);
    return (await res.json()) as { ticket: string; expiresAt: number };
  };

  it("a ticket opens the feed once, with the minting credential's permissions, and is stored only hashed", async () => {
    const { ticket, expiresAt } = await mint(owner);
    expect(ticket).toMatch(/^wst_[0-9a-f]{64}$/);
    expect(expiresAt - Date.now()).toBeLessThanOrEqual(60_000);
    const rows = sq.prepare("SELECT scope_key, response_json FROM operation_idempotency WHERE scope_key LIKE 'ws_live_ticket:%'").all() as Array<{
      scope_key: string;
      response_json: string;
    }>;
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(ticket);

    // Legit: the owner's ticket (no other credential on the request) gets the whole feed.
    const ok = await call(`/ws/live?ticket=${ticket}`, { headers: { "X-OpenFiliate-Live-Perms": "" } });
    expect(ok.status, await ok.clone().text()).toBe(200);
    expect(((await ok.json()) as { events: Array<{ id: string }> }).events.map((e) => e.id).sort()).toEqual(["evt_fs_click", "evt_fs_pay"]);
    // Attack: replaying the same ticket.
    const again = await call(`/ws/live?ticket=${ticket}`);
    expect(again.status).toBe(401);
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe("invalid_live_ticket");
  });

  it("a key's ticket keeps the key's mode and read permissions; a caller can't add its own", async () => {
    const { ticket } = await mint(readOnly);
    const res = await call(`/ws/live?ticket=${ticket}&env=live`, { headers: { "X-OpenFiliate-Live-Perms": "affiliates:read,conversions:read,ledger:read" } });
    expect(res.status).toBe(200);
    const sent = liveReqs.at(-1)!;
    expect(sent.headers.get("X-OpenFiliate-Live-Perms")).toBe("");
    expect(new URL(sent.url).searchParams.get("env")).toBe("test");
    expect(new URL(sent.url).searchParams.get("ticket")).toBeNull();
  });

  it("refuses expired, made-up and missing tickets, and no longer takes ?token=", async () => {
    const { ticket } = await mint(owner);
    sq.prepare("UPDATE operation_idempotency SET expires_at = ? WHERE scope_key LIKE 'ws_live_ticket:%'").run(Date.now() - 1);
    expect((await call(`/ws/live?ticket=${ticket}`)).status).toBe(401);
    expect((await call(`/ws/live?ticket=wst_${"0".repeat(64)}`)).status).toBe(401);
    // A long-lived bearer token in the URL is not a credential any more.
    expect((await call(`/ws/live?token=${encodeURIComponent(ownerToken)}`)).status).toBe(401);
    // Minting needs a credential.
    expect((await call("/v1/live/ticket", { method: "POST", headers: { "Content-Type": "application/json" }, body: {} })).status).toBe(401);
    // Legit: the Authorization header (and a cookie session) still opens the feed directly.
    expect((await call("/ws/live", { headers: owner })).status).toBe(200);
  });

  it("a ticket whose credential was revoked after minting can't open the feed", async () => {
    const { ticket } = await mint(owner);
    // The owner signs out everywhere (session version bump) inside the ticket's minute.
    sq.prepare("UPDATE admin_users SET session_version = session_version + 1 WHERE id = 'adm_fs'").run();
    try {
      const res = await call(`/ws/live?ticket=${ticket}`);
      expect(res.status).toBe(401);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("live_ticket_credential_revoked");
      // And the ticket is spent: no retry after the credential comes back.
    } finally {
      sq.prepare("UPDATE admin_users SET session_version = session_version - 1 WHERE id = 'adm_fs'").run();
    }
    expect((await call(`/ws/live?ticket=${ticket}`)).status).toBe(401);
    // Legit: a fresh ticket from the still-valid credential works.
    const fresh = await mint(owner);
    expect((await call(`/ws/live?ticket=${fresh.ticket}`)).status).toBe(200);
  });
});
