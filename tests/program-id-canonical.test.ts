/**
 * The program ID (`prg_…`) is the canonical program identifier in links and API calls. A slug is a
 * deprecated alias kept for old links: it resolves only inside the request's workspace (slugs are
 * unique per workspace, never globally) and is fixed once the program is created.
 */
import { DatabaseSync } from "node:sqlite";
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

import { canonicalProgramSearch, signPayloadToken } from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { programRefFromInput, resolvePortalProgramRef, resolveProgramRef } from "../packages/api-engine/src/program-ref.js";
import { createDoSqlCtx } from "./helpers/access-matrix.js";

function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => {
        sq.exec(sql);
        return { count: 1, duration: 0 };
      },
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database,
  };
}

const insertProgram = (sq: DatabaseSync, id: string, orgId: string, slug: string, name: string) => {
  const now = Date.now();
  sq.prepare(
    "INSERT INTO programs (id, org_id, slug, name, status, currency, primary_landing_url, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', 'USD', 'https://other.example', ?, ?)",
  ).run(id, orgId, slug, name, now, now);
};

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerDo = new ProgramLedgerDO(createDoSqlCtx() as never, { DB: db } as never);
  const couponDo = new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never);
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const signingSecret = "program_id_canonical_secret_32_bytes!!";
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerDo),
    COUPON_DO: wrapDo(couponDo),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    SIGNING_SECRET: signingSecret,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    OF_PUBLIC_ORIGIN: "https://partners.example.test",
  };
  const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  sq.prepare(
    "INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_owner', 'org_default', 'owner@shop.test', 'hash', 'Owner', 'owner', 1, ?)",
  ).run(now);
  const jwt = await signPayloadToken(
    { sub: "adm_owner", orgId: "org_default", role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
    signingSecret,
  );
  const owner = { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: init.headers ?? owner,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
      env as never,
      ctx,
    );
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text) as Record<string, any>;
    } catch {
      json = { raw: text.slice(0, 200) };
    }
    return { status: res.status, json };
  };
  return { call, sq, db };
}

const PUBLIC = { "Content-Type": "application/json" };

describe("program links use the program ID", () => {
  it("the console's signup link carries the program ID, not the slug", async () => {
    const { buildSignupLink } = await import("../packages/web-app/src/pages/console/ConsoleShared.tsx");
    expect(buildSignupLink("prg_01ABC")).toBe("/portal/join?program=prg_01ABC");
    const { readFileSync } = await import("node:fs");
    for (const f of ["OverviewAndPrograms.tsx", "PartnersAndConversions.tsx", "ConsolePage.tsx"]) {
      const src = readFileSync(new URL(`../packages/web-app/src/pages/console/${f}`, import.meta.url), "utf8");
      expect([f, /buildSignupLink\([^)]*\.slug\)/.test(src), /program=\$\{[^}]*\.slug/.test(src)]).toEqual([f, false, false]);
    }
    // The settings card shows the ID so people and agents can find it.
    const settings = readFileSync(new URL("../packages/web-app/src/pages/console/OverviewAndPrograms.tsx", import.meta.url), "utf8");
    expect(settings).toContain('data-testid="program-id"');
    for (const loc of ["en", "de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"]) {
      const d = JSON.parse(readFileSync(new URL(`../packages/web-app/src/locales/${loc}.json`, import.meta.url), "utf8"));
      expect([loc, typeof d.programsPage?.sumProgramId, typeof d.programsPage?.programIdHint]).toEqual([loc, "string", "string"]);
    }
  });

  it("old slug URLs are rewritten to ?program=<id>, keeping other parameters", () => {
    expect(canonicalProgramSearch("?program=acme&recruiter=ana", "prg_1")).toBe("?program=prg_1&recruiter=ana");
    expect(canonicalProgramSearch("?slug=acme", "prg_1")).toBe("?program=prg_1");
    expect(canonicalProgramSearch("?programId=prg_1&program=acme&tab=links", "prg_1")).toBe("?program=prg_1&tab=links");
    expect(canonicalProgramSearch("?program=prg_1&recruiter=ana", "prg_1")).toBeNull();
    expect(canonicalProgramSearch("?recruiter=ana", "prg_1")).toBeNull();
  });
});

describe("program references resolve inside one workspace", () => {
  it("a slug resolves only in its own workspace; an ID resolves first and across workspaces only when no workspace is named", async () => {
    const { db, sq } = createMemoryD1();
    await applyDataPlaneSchema(db);
    insertProgram(sq, "prg_a", "org_a", "acme", "Acme A");
    insertProgram(sq, "prg_b", "org_b", "acme", "Acme B");
    // A slug that looks like another program's ID never shadows that ID.
    insertProgram(sq, "prg_c", "org_a", "prg_a2", "Tricky");
    insertProgram(sq, "prg_a2", "org_a", "real", "Real");

    expect((await resolveProgramRef(db, "acme", { orgId: "org_a" }))?.id).toBe("prg_a");
    expect((await resolveProgramRef(db, "acme", { orgId: "org_b" }))?.id).toBe("prg_b");
    expect(await resolveProgramRef(db, "acme", { orgId: "org_c" })).toBeNull();
    expect(await resolveProgramRef(db, "prg_b", { orgId: "org_a" })).toBeNull();
    expect(await resolveProgramRef(db, "acme", { orgId: null })).toBeNull();
    expect((await resolveProgramRef(db, "prg_b", { orgId: null }))?.orgId).toBe("org_b");
    expect(await resolveProgramRef(db, "prg_a2", { orgId: "org_a" })).toMatchObject({ id: "prg_a2", matchedBy: "id" });
    expect(await resolveProgramRef(db, "acme", { orgId: "org_a" })).toMatchObject({ matchedBy: "slug" });

    // Portal form: a scoped request never leaves its workspace; an unscoped one takes another workspace's ID, not its slug.
    expect(await resolvePortalProgramRef(db, "prg_b", { orgId: "org_a", hasScopedOrg: true })).toBeNull();
    expect(await resolvePortalProgramRef(db, "acme", { orgId: "org_default", hasScopedOrg: false })).toBeNull();
    expect((await resolvePortalProgramRef(db, "prg_b", { orgId: "org_default", hasScopedOrg: false }))?.id).toBe("prg_b");

    expect(programRefFromInput({ programId: " prg_a ", programSlug: "acme" })).toBe("prg_a");
    expect(programRefFromInput({ programSlug: "acme" })).toBe("acme");
    expect(programRefFromInput({})).toBe("");
  });
});

describe("portal API: programId canonical, programSlug a deprecated in-workspace alias", () => {
  it("public program, join and login accept the ID and the old slug, and answer with the ID; another workspace's slug never resolves", async () => {
    const { call, sq } = await harness();
    const created = await call("/v1/programs", { body: { name: "Acme", primaryLandingUrl: "https://acme.test" } });
    expect(created.status).toBe(201);
    const programId = created.json.data.id as string;
    const slug = created.json.data.slug as string;
    expect(programId).toMatch(/^prg_/);
    // Another workspace in the same database with its own program.
    insertProgram(sq, "prg_foreign", "org_other", "foreign-brand", "Foreign Brand");

    const byId = await call(`/portal/api/public-program?program=${programId}`, { headers: PUBLIC });
    expect(byId.json.data?.id).toBe(programId);
    const bySlug = await call(`/portal/api/public-program?program=${slug}`, { headers: PUBLIC });
    expect(bySlug.json.data?.id).toBe(programId);
    // Before: the shared default workspace looked slugs up in every workspace.
    const foreign = await call("/portal/api/public-program?program=foreign-brand", { headers: PUBLIC });
    expect(foreign.json.data).toBeNull();
    expect((await call("/portal/api/public/foreign-brand", { headers: PUBLIC })).status).toBe(404);
    expect((await call(`/portal/api/public/${slug}`, { headers: PUBLIC })).json.program?.id).toBe(programId);

    const password = "correct-horse-battery-1";
    const viaSlug = await call("/portal/api/join", { headers: PUBLIC, body: { programSlug: slug, displayName: "Ana", email: "ana@creator.test", password } });
    expect(viaSlug.status).toBe(201);
    expect(viaSlug.json.programId).toBe(programId);
    const viaId = await call("/portal/api/join", { headers: PUBLIC, body: { programId, displayName: "Bo", email: "bo@creator.test", password } });
    expect([viaId.status, viaId.json.programId]).toEqual([201, programId]);

    // Another workspace's slug never enrolls anyone there.
    const cross = await call("/portal/api/join", { headers: PUBLIC, body: { programSlug: "foreign-brand", displayName: "Cy", email: "cy@creator.test", password } });
    expect(cross.json.programId).not.toBe("prg_foreign");
    expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE org_id = 'org_other'").get()).toEqual({ n: 0 });

    const login = await call("/portal/api/login", { headers: PUBLIC, body: { email: "ana@creator.test", password, programSlug: slug } });
    expect([login.status, login.json.programId]).toEqual([200, programId]);
  });

  it("renaming a program keeps its slug, so old slug links still resolve; the slug itself can't be changed", async () => {
    const { call } = await harness();
    const created = await call("/v1/programs", { body: { name: "Glow", primaryLandingUrl: "https://glow.test" } });
    const programId = created.json.data.id as string;
    const slug = created.json.data.slug as string;

    expect((await call(`/v1/programs/${programId}`, { method: "PATCH", body: { name: "Glow Rebranded" } })).status).toBe(200);
    const after = await call(`/v1/programs/${programId}`);
    expect(after.json.data).toMatchObject({ name: "Glow Rebranded", slug });
    expect((await call(`/portal/api/public-program?program=${slug}`, { headers: PUBLIC })).json.data?.id).toBe(programId);

    const change = await call(`/v1/programs/${programId}`, { method: "PATCH", body: { slug: "glow-new" } });
    expect(change.status).toBe(400);
    expect(JSON.stringify(change.json)).toContain("slug");
    expect((await call(`/v1/programs/${programId}`)).json.data.slug).toBe(slug);
    // Sending the unchanged slug is fine.
    expect((await call(`/v1/programs/${programId}`, { method: "PATCH", body: { slug, name: "Glow" } })).status).toBe(200);
  });
});

describe("a partner sign-up never lands in a program the partner didn't name", () => {
  it("a named program that doesn't resolve is refused instead of falling back to another workspace's newest program", async () => {
    const { call, sq } = await harness();
    // The shared default workspace has no programs; another workspace has just created one.
    insertProgram(sq, "prg_attacker", "org_attacker", "fresh", "Fresh Program");
    const password = "correct-horse-battery-1";
    // An old link (`/portal/join?program=acme`) whose slug no longer resolves.
    const oldLink = await call("/portal/api/join", { headers: PUBLIC, body: { programSlug: "acme", displayName: "Ana", email: "ana@creator.test", password } });
    expect([oldLink.status, oldLink.json.error?.code]).toEqual([404, "program_not_found"]);
    expect(oldLink.json.error?.message).toMatch(/isn't valid|isn't accepting/);
    const unknownId = await call("/portal/api/join", { headers: PUBLIC, body: { programId: "prg_gone", displayName: "Bo", email: "bo@creator.test", password } });
    expect([unknownId.status, unknownId.json.error?.code]).toEqual([404, "program_not_found"]);
    // No program named: never another workspace's program either.
    const noProgram = await call("/portal/api/join", { headers: PUBLIC, body: { displayName: "Cy", email: "cy@creator.test", password } });
    expect(noProgram.status).toBe(404);
    expect((await call("/portal/api/public-default", { headers: PUBLIC })).status).toBe(404);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates").get()).toEqual({ n: 0 });
    // The program's own ID still works from the shared portal.
    const byId = await call("/portal/api/join", { headers: PUBLIC, body: { programId: "prg_attacker", displayName: "Di", email: "di@creator.test", password } });
    expect([byId.status, byId.json.programId]).toEqual([201, "prg_attacker"]);
  });

  it("self-host: with no program named, the join form uses the instance's newest active program", async () => {
    const { call } = await harness();
    const created = await call("/v1/programs", { body: { name: "Solo", primaryLandingUrl: "https://solo.test" } });
    const programId = created.json.data.id as string;
    const joined = await call("/portal/api/join", { headers: PUBLIC, body: { displayName: "Ana", email: "ana@solo.test", password: "correct-horse-battery-1" } });
    expect([joined.status, joined.json.programId]).toEqual([201, programId]);
    expect((await call("/portal/api/public-default", { headers: PUBLIC })).json.program?.id).toBe(programId);
  });

  it("multi-tenant host: a request naming no workspace and no program never lands in a default program", async () => {
    const { createOpenFiliateApp } = await import("../packages/api-engine/src/routes.js");
    const { createSingleTenantPorts } = await import("../apps/self-host/src/index.ts");
    const { db, sq } = createMemoryD1();
    await applyDataPlaneSchema(db);
    insertProgram(sq, "prg_shared", "org_default", "shared", "Shared");
    const env = { DB: db, SIGNING_SECRET: "program_id_canonical_secret_32_bytes!!", OF_PUBLIC_ORIGIN: "https://partners.example.test" };
    const mk = (multiTenant: boolean) =>
      createOpenFiliateApp({ getBindings: () => env as never, getPorts: () => createSingleTenantPorts(env as never), multiTenant });
    const join = (app: ReturnType<typeof mk>) =>
      app.fetch(
        new Request("https://partners.example.test/portal/api/join", {
          method: "POST",
          headers: PUBLIC,
          body: JSON.stringify({ displayName: "Ana", email: `ana${Math.random()}@creator.test`, password: "correct-horse-battery-1" }),
        }),
        env as never,
        { waitUntil: () => {}, passThroughOnException: () => {} } as never,
      );
    const cloud = await join(mk(true));
    expect(cloud.status).toBe(404);
    expect(sq.prepare("SELECT COUNT(*) AS n FROM affiliates").get()).toEqual({ n: 0 });
    // The same request on a single-tenant host still joins the instance's program.
    expect((await join(mk(false))).status).toBe(201);
  });
});
