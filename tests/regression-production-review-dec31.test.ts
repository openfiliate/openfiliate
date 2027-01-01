/**
 * Findings of the production review of 2026-12-31 (engine):
 * - a JSON body of `null` answered 500 on routes that read fields from it;
 * - programs whose landing page is an app store page sent partners `?via=` links, which stores ignore;
 * - default short links reused a slug another workspace already had on the shared short domain, so the
 *   partner's visitors landed on the other brand;
 * - audit entries named "console" instead of the person, and edits kept no previous values;
 * - templates promised a share of every order while only a customer's first order pays.
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";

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

import {
  PROGRAM_TEMPLATES,
  CORE_LOCALE_CONFIG,
  appStoreOf,
  commissionMonthsToDays,
  describeCommissionTerms,
  formatLocalizedMoney,
  type PartnerCommissionTerms,
  defaultLinkMode,
  partnerShareUrl,
  signPayloadToken,
  withLinkLabels,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO, ProgramLedgerDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema, insertDefaultReferralLink, isShortSlugUnavailable, partnerDefaultSlug } from "../packages/db/src/index.js";

type J = Record<string, any>;

/** In-memory D1: batches are one transaction (like D1), and the "worker" can die mid-run. */
function memD1() {
  const sq = new DatabaseSync(":memory:");
  const state = { dead: false };
  const guard = () => {
    if (state.dead) throw new Error("worker terminated");
  };
  const isRead = (sql: string) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const stmt = (sql: string, bound: unknown[] = []) => {
    const runSync = () => {
      guard();
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    };
    return {
      bind: (...args: unknown[]) => stmt(sql, args.map((a) => (a === undefined ? null : typeof a === "boolean" ? (a ? 1 : 0) : a))),
      first: async <T = Record<string, unknown>>(col?: string) => {
        guard();
        const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
        return row ? ((col ? row[col] : row) as T) : null;
      },
      all: async <T = Record<string, unknown>>() => {
        guard();
        if (!isRead(sql)) return { results: [] as T[], success: true, meta: runSync().meta };
        return { results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true };
      },
      run: async () => runSync(),
      raw: async () => {
        guard();
        return (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r));
      },
      __runSync: runSync,
    };
  };
  const db = {
    prepare: (sql: string) => stmt(sql),
    exec: async (sql: string) => {
      sq.exec(sql);
      return { count: 1, duration: 0 };
    },
    batch: async (stmts: Array<{ __runSync: () => unknown }>) => {
      guard();
      sq.exec("BEGIN");
      try {
        const out = stmts.map((s) => s.__runSync());
        sq.exec("COMMIT");
        return out;
      } catch (err) {
        sq.exec("ROLLBACK");
        throw err;
      }
    },
  };
  return { sq, db: db as unknown as D1Database, state };
}

/** Durable Object storage backed by its own SQLite database (exposed for assertions). */
function doCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    sq,
    ctx: {
      storage: {
        setAlarm: async () => {},
        sql: {
          exec: (query: string, ...bindings: unknown[]) => {
            const trimmed = query.trim();
            const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
            const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
            if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
              sq.exec(trimmed);
              return empty;
            }
            const st = sq.prepare(trimmed);
            if (isSelect) {
              const rows = st.all(...norm) as Array<Record<string, unknown>>;
              return {
                toArray: () => rows,
                one: () => {
                  if (rows.length === 0) throw new Error("Expected one row");
                  return rows[0];
                },
                [Symbol.iterator]: () => rows[Symbol.iterator](),
              };
            }
            st.run(...norm);
            return empty;
          },
        },
        transactionSync: <T>(fn: () => T): T => {
          sq.exec("SAVEPOINT tx");
          try {
            const out = fn();
            sq.exec("RELEASE tx");
            return out;
          } catch (err) {
            sq.exec("ROLLBACK TO tx");
            sq.exec("RELEASE tx");
            throw err;
          }
        },
      },
      blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
      waitUntil: () => {},
    },
  };
}

const SECRET = "regression_dec31_engine_secret_32_bytes!!";

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq, state } = memD1();
  await applyDataPlaneSchema(db);
  // One ledger per name (org:program for live, org:program:test for test), as in production.
  const ledgers = new Map<string, { obj: ProgramLedgerDO; sq: DatabaseSync }>();
  const ledgerFor = (n: string) => {
    if (!ledgers.has(n)) {
      const d = doCtx();
      ledgers.set(n, { obj: new ProgramLedgerDO(d.ctx as never, { DB: db } as never), sq: d.sq });
    }
    return ledgers.get(n)!;
  };
  const coupon = new CouponCoordinatorDO(doCtx().ctx as never, {} as never);
  const env = {
    DB: db,
    LEDGER_DO: {
      idFromName: (n: string) => ({ toString: () => n, name: n }),
      get: (id: { name?: string; toString: () => string }) => ledgerFor(id.name ?? id.toString()).obj,
      getByName: (n: string) => ledgerFor(n).obj,
    },
    COUPON_DO: { idFromName: (n: string) => ({ toString: () => n }), get: () => coupon, getByName: () => coupon },
    LIVE_DO: {
      idFromName: (n: string) => ({ toString: () => n }),
      get: () => ({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
      getByName: () => ({ broadcastEvent: async () => {}, fetch: async () => new Response("ok") }),
    },
    SIGNING_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    OF_PUBLIC_ORIGIN: "https://partners.example.test",
  };
  const ectx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  const sessionFor = async (org: string) => {
    sq.prepare(
      "INSERT OR IGNORE INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, ?, ?, 'hash', 'Owner', 'owner', 1, ?)",
    ).run(`adm_${org}`, org, `owner@${org}.test`, now);
    const jwt = await signPayloadToken(
      { sub: `adm_${org}`, orgId: org, role: "owner", scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 },
      SECRET,
    );
    return { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` };
  };
  const owner = await sessionFor("org_default");
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; rawBody?: string } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`https://aff.shop.test${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: init.headers ?? owner,
        body: init.rawBody ?? (init.body !== undefined ? JSON.stringify(init.body) : undefined),
        redirect: "manual",
      }),
      env as never,
      ectx,
    );
    const text = await res.text();
    let json: J = {};
    try {
      json = JSON.parse(text) as J;
    } catch {
      json = { raw: text };
    }
    return { status: res.status, json, headers: res.headers };
  };
  const mkProgram = async (name: string) => {
    const prg = await call("/v1/programs", { body: { name, primaryLandingUrl: `https://${name.toLowerCase()}.test` } });
    expect(prg.status).toBe(201);
    return { id: prg.json.data.id as string, pkLive: prg.json.keys.live as string };
  };
  const mkPartner = async (programId: string, handle: string, extra: Record<string, unknown> = {}) => {
    const r = await call("/v1/affiliates", { body: { programId, email: `${handle}@p.test`, displayName: handle, referralHandle: handle, ...extra } });
    expect(r.status).toBe(201);
    return r.json.data.id as string;
  };
  const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
  const service = new OpenFiliateService(env as never, {} as never);
  return { call, sq, db, state, env, now, owner, sessionFor, mkProgram, mkPartner, service, ledgerFor };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const APP_STORE = "https://apps.apple.com/us/app/example/id1234567890";

describe("a JSON body that isn't an object", () => {
  it.each(["null", "{", "12"])("`%s` never answers 500, on any route that takes a body", async (rawBody) => {
    const h = await harness();
    const { createOpenFiliateApp } = await import("../packages/api-engine/src/routes.js");
    const app = createOpenFiliateApp({ getBindings: () => h.env as never, getPorts: () => ({}) as never });
    const routes = new Map<string, { method: string; path: string }>();
    for (const r of app.routes) {
      if (!["POST", "PUT", "PATCH"].includes(r.method) || r.path.includes("*")) continue;
      routes.set(`${r.method} ${r.path}`, { method: r.method, path: r.path.replace(/:[A-Za-z]+(\{[^}]*\})?/g, "x1") });
    }
    expect(routes.size).toBeGreaterThan(150);
    const crashed: string[] = [];
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
    for (const [name, r] of routes) {
      const res = await h.call(r.path, { method: r.method, rawBody });
      if (res.status === 500) crashed.push(`${name}: ${JSON.stringify(res.json).slice(0, 160)}`);
    }
    vi.unstubAllGlobals();
    expect(crashed).toEqual([]);
  }, 60_000);

  it("the SDK click endpoint says what is missing", async () => {
    const h = await harness();
    const { pkLive } = await h.mkProgram("Clicks");
    const res = await h.call("/v1/sdk/clicks", { headers: { "Content-Type": "application/json", Authorization: `Bearer ${pkLive}` }, body: null });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(res.json.error.code).toBeTruthy();
  });
});

describe("programs whose landing page is an app store page", () => {
  it("recognizes store pages only by their host", () => {
    expect(appStoreOf(APP_STORE)).toBe("ios");
    expect(appStoreOf("https://play.google.com/store/apps/details?id=a.b")).toBe("android");
    for (const other of ["https://brand.example/apps.apple.com", "https://apps.apple.com.evil.example/x", "javascript:alert(1)", "", null, undefined]) {
      expect(appStoreOf(other)).toBeNull();
    }
    expect(defaultLinkMode(APP_STORE)).toBe("web_to_app_bridge");
    expect(defaultLinkMode("https://brand.example")).toBe("direct");
    expect(partnerShareUrl({ landingUrl: "https://brand.example/?a=1", handle: "maya", shortUrl: "https://go.example/maya" })).toBe("https://brand.example/?a=1&via=maya");
    expect(partnerShareUrl({ landingUrl: APP_STORE, handle: "maya", shortUrl: "https://go.example/maya" })).toBe("https://go.example/maya");
    expect(withLinkLabels("https://go.example/maya", { sub1: "bio", utmCampaign: "launch" })).toBe("https://go.example/maya?sub1=bio&utm_campaign=launch");
  });

  it("partners get their short link everywhere, and it shows their code before the store", async () => {
    const h = await harness();
    const { OpenFiliateService } = await import("../packages/api-engine/src/service.js");
    const events = vi.spyOn(OpenFiliateService.prototype, "emitOutboundEvent");
    const prg = await h.call("/v1/programs", { body: { name: "Appy", primaryLandingUrl: APP_STORE, autoIssueCouponOnApprove: true, buyerDiscountPercent: 20 } });
    expect(prg.status).toBe(201);
    const programId = prg.json.data.id as string;
    expect(prg.json.data.ios_app_store_url).toBe(APP_STORE);
    expect(prg.json.data.android_play_store_url).toBeNull();

    const aff = await h.mkPartner(programId, "maya", { autoApprove: true });
    expect(h.sq.prepare("SELECT short_slug, link_mode FROM referral_links WHERE affiliate_id = ?").get(aff)).toEqual({ short_slug: "maya", link_mode: "web_to_app_bridge" });
    const approved = events.mock.calls.find((call) => call[3] === "affiliate.approved")![4] as J;
    expect(approved.referralUrl).toMatch(/^https:\/\/[^/]+\/r\/maya$/);

    const list = await h.call(`/v1/affiliates?programId=${programId}`);
    expect(list.json.data[0].default_link_slug).toBe("maya");
    expect((await h.call(`/v1/affiliates/${aff}`)).json.data.default_link_slug).toBe("maya");

    const code = (h.sq.prepare("SELECT code FROM coupons WHERE affiliate_id = ?").get(aff) as J).code as string;
    const page = await h.call("/r/maya", { headers: { "User-Agent": "Mozilla/5.0 (iPhone)" } });
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(code).toBeTruthy();
    expect(page.json.raw).toContain(`data-code="${code}"`);
    expect(page.json.raw).toContain(`href="${APP_STORE}"`);
  });

  it("moving a program's landing page to a store fills in that store's address, never over one that is set", async () => {
    const h = await harness();
    const { id } = await h.mkProgram("Moved");
    const play = "https://play.google.com/store/apps/details?id=com.example.app";
    const moved = await h.call(`/v1/programs/${id}`, { method: "PATCH", body: { primaryLandingUrl: play } });
    expect(moved.status).toBe(200);
    const row = () => h.sq.prepare("SELECT ios_app_store_url, android_play_store_url FROM programs WHERE id = ?").get(id);
    expect(row()).toEqual({ ios_app_store_url: null, android_play_store_url: play });
    await h.call(`/v1/programs/${id}`, { method: "PATCH", body: { primaryLandingUrl: `${play}&hl=de` } });
    expect(row()).toEqual({ ios_app_store_url: null, android_play_store_url: play });
  });

  it("website programs keep the `?via=` link", async () => {
    const h = await harness();
    const { id } = await h.mkProgram("Webby");
    const aff = await h.mkPartner(id, "lena", { autoApprove: true });
    expect(await h.service.partnerReferralUrl(h.db, "org_default", { id, primary_landing_url: "https://webby.test/?x=1#top" }, { id: aff, referral_handle: "lena" }, "https://p.test/portal")).toBe(
      "https://webby.test/?x=1&via=lena#top",
    );
  });
});

describe("short links on the shared short domain", () => {
  const otherOrg = (h: Awaited<ReturnType<typeof harness>>, slug: string) => {
    h.sq
      .prepare("INSERT INTO programs (id, org_id, slug, name, primary_landing_url, status, created_at, updated_at) VALUES ('prg_o', 'org_other', 'o', 'Other', 'https://other.example', 'active', 1, 1)")
      .run();
    h.sq
      .prepare(
        "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, created_at) VALUES ('aff_o', 'org_other', 'prg_o', ?, 'o@x.test', 'o@x.test', 'O', 'active', 1)",
      )
      .run(slug);
    h.sq
      .prepare(
        "INSERT INTO referral_links (id, org_id, program_id, affiliate_id, short_slug, destination_url, link_mode, created_at) VALUES ('lnk_o', 'org_other', 'prg_o', 'aff_o', ?, 'https://other.example', 'direct', 1)",
      )
      .run(slug);
  };

  it("a partner whose handle another workspace uses gets a link of their own, which leads to their brand", async () => {
    const h = await harness();
    otherOrg(h, "maya");
    const { id } = await h.mkProgram("Mine");
    const aff = await h.mkPartner(id, "maya", { autoApprove: true });
    const slug = (await partnerDefaultSlug(h.db, "org_default", aff))!;
    expect(slug).toMatch(/^maya-[0-9a-f]{4}$/);
    const res = await h.call(`/r/${slug}`, { headers: {} });
    expect(new URL(res.headers.get("location")!).hostname).toBe("mine.test");
    // The portal and the console show that slug, not the handle.
    expect((await h.call(`/v1/affiliates/${aff}`)).json.data.default_link_slug).toBe(slug);
  });

  it("a chosen slug another workspace holds is refused instead of leading to the other brand", async () => {
    const h = await harness();
    otherOrg(h, "sale");
    const { id } = await h.mkProgram("Mine");
    const aff = await h.mkPartner(id, "tom", { autoApprove: true });
    const made = await h.call("/v1/links", { body: { programId: id, affiliateId: aff, shortSlug: "sale", destinationUrl: "https://mine.test/" } });
    expect([made.status, made.json.error?.code]).toEqual([409, "slug_taken"]);
    // Saving a link under the slug it already has is no conflict.
    const own = h.sq.prepare("SELECT id FROM referral_links WHERE affiliate_id = ?").get(aff) as J;
    expect((await h.call(`/v1/links/${own.id}`, { method: "PATCH", body: { shortSlug: "tom", destinationUrl: "https://mine.test/new" } })).status).toBe(200);
  });

  it("an expired reservation of a deleted workspace frees the slug; an own one never expires", async () => {
    const h = await harness();
    const retire = h.sq.prepare("INSERT INTO retired_short_slugs (org_id, short_slug, retired_at, link_created_at, expires_at) VALUES (?, ?, 1, 1, ?)");
    retire.run("org_gone", "old", h.now - 1000);
    retire.run("org_gone", "held", h.now + 86_400_000);
    retire.run("org_default", "mine", h.now - 1000);
    expect(await isShortSlugUnavailable(h.db, "org_default", "old")).toBe(false);
    expect(await isShortSlugUnavailable(h.db, "org_default", "held")).toBe(true);
    expect(await isShortSlugUnavailable(h.db, "org_default", "mine")).toBe(true);
    const { id } = await h.mkProgram("Held");
    const aff = await h.mkPartner(id, "someone");
    const slug = await insertDefaultReferralLink(h.db, { orgId: "org_default", programId: id, affiliateId: aff, slugBase: "Held", destinationUrl: APP_STORE, now: h.now });
    expect(slug).toMatch(/^held-/);
  });
});

describe("audit entries", () => {
  const entry = (h: Awaited<ReturnType<typeof harness>>, action: string) => {
    const row = h.sq.prepare("SELECT actor_id, diff_json FROM audit_logs WHERE action = ? ORDER BY created_at DESC, rowid DESC LIMIT 1").get(action) as J | undefined;
    return row ? { actor: row.actor_id as string, diff: JSON.parse(row.diff_json ?? "null") as J } : null;
  };

  it("name the person and keep what a reward or program setting was before", async () => {
    const h = await harness();
    const { id } = await h.mkProgram("Audit");
    const rule = h.sq.prepare("SELECT id, initial_rate_bps FROM commission_rules WHERE program_id = ?").get(id) as J;
    expect((await h.call(`/v1/programs/${id}/commission-rules/${rule.id}`, { method: "PATCH", body: { initialRateBps: 3000 } })).status).toBe(200);
    expect(entry(h, "commission_rule.updated")!.diff).toMatchObject({ initialRateBps: 3000, before: { initialRateBps: rule.initial_rate_bps } });

    await h.call(`/v1/programs/${id}`, { method: "PATCH", body: { cookieWindowDays: 45, name: "Audit 2" } });
    expect(entry(h, "program.updated")!.diff).toMatchObject({ cookieWindowDays: 45, before: { cookieWindowDays: 30, name: "Audit" } });

    const aff = await h.mkPartner(id, "gina");
    expect((await h.call(`/v1/affiliates/${aff}/gdpr-erase`, { method: "DELETE" })).status).toBeLessThan(300);
    expect((await h.call(`/v1/programs/${id}/guardrails`, { method: "PUT", body: { clickRetentionMonths: 12 } })).status).toBeLessThan(300);
    const removed = await h.call(`/v1/programs/${id}/commission-rules/${rule.id}`, { method: "DELETE" });
    expect(removed.json).toEqual({ deleted: true });
    expect(entry(h, "commission_rule.deleted")!.diff.before).toMatchObject({ id: rule.id, initial_rate_bps: 3000 });
    for (const action of ["commission_rule.updated", "commission_rule.deleted", "program.updated", "affiliate.gdpr_erased", "program.guardrails_updated"]) {
      expect([action, entry(h, action)?.actor]).toEqual([action, "adm_org_default"]);
    }
  });
});

describe("what partners are promised", () => {
  it("templates that pay a customer's first payment only never promise every order", () => {
    for (const tpl of PROGRAM_TEMPLATES.filter((x) => x.commission.recurrenceMode === "one_time")) {
      expect(JSON.stringify([tpl.name, tpl.description, tpl.onboarding])).not.toMatch(/every order|per (referred )?order|each (referred )?order/i);
    }
  });

  it("the reward sentence is in the reader's language, with its numbers, periods and plurals", () => {
    const terms = (over: Partial<PartnerCommissionTerms>): PartnerCommissionTerms => ({
      calcType: "percentage", initialRateBps: 2000, renewalRateBps: 2000, flatAmountMinor: 500, recurrenceMode: "recurring_lifetime", maxRecurringPayments: null, maxRecurringDays: null, ...over,
    });
    const say = (over: Partial<PartnerCommissionTerms>, locale?: string) =>
      describeCommissionTerms(terms(over), (m) => formatLocalizedMoney(m, "USD", locale), locale)!.replace(/[\u00a0\u202f]/g, " ");
    const year = { recurrenceMode: "recurring_capped", maxRecurringDays: commissionMonthsToDays(12) } as const;
    expect(say(year)).toBe("20% of each payment for 12 months");
    expect(say(year, "de")).toBe("20 % jeder Zahlung für 12 Monate");
    expect(say({ laterRateBps: 1050, laterRateAfterDays: 10 }, "de")).toBe("20 % jeder Zahlung, solange der Kunde bleibt, 10,5 % nach 10 Tagen");
    expect(say({ recurrenceMode: "one_time" }, "fr")).toBe("20 % du premier paiement");
    expect(say({ recurrenceMode: "one_time", calcType: "flat" }, "ja")).toBe("新規顧客1人につき$5.00");
    expect(say({ recurrenceMode: "recurring_capped", maxRecurringPayments: 1 })).toBe("20% of each payment for up to 1 payment");
    // Paid as: the fixed part once per customer, the percentage on each payment.
    expect(say({ calcType: "hybrid", recurrenceMode: "one_time" })).toBe("$5.00 per new customer + 20% of the first payment");
    expect(say({ calcType: "hybrid" })).toBe("$5.00 per new customer + 20% of each payment for as long as the customer stays");
    // Nothing English is left in any other language, whatever the terms.
    for (const { code } of CORE_LOCALE_CONFIG.locales.filter((l) => l.code !== "en")) {
      for (const over of [year, { ...year, maxRecurringPayments: 3 }, { renewalRateBps: 500, laterRateBps: 100, laterRateAfterDays: 90, minCustomerRevenueMinor: 100, maxCommissionPerPartnerMinor: 900 }, { calcType: "flat" as const }, { recurrenceMode: "one_time" as const, calcType: "hybrid" as const }]) {
        expect([code, say(over, code)]).not.toEqual([code, expect.stringMatching(/\b(payment|customer|sale|month|first|after)s?\b/i)]);
        expect(say(over, code)).not.toMatch(/undefined|NaN|\{\{/);
      }
    }
  });

  it("the partner's screens ask for it in their language", async () => {
    const h = await harness();
    const { id } = await h.mkProgram("Sprache");
    const de = { "X-OpenFiliate-Locale": "de" };
    const join = await h.call(`/portal/api/public-program?programId=${id}`, { headers: de });
    expect(join.json.data.commissionSummary).toMatch(/Zahlung/);
    const editor = await h.call(`/v1/programs/${id}/landing-page`, { headers: { ...h.owner, ...de } });
    expect(editor.json.commissionSummary).toBe(join.json.data.commissionSummary);
  });

  it("the recruiting page editor gets the reward the page will show", async () => {
    const h = await harness();
    const prg = await h.call("/v1/programs", { body: { name: "Store", primaryLandingUrl: "https://store.test", templateId: "ecommerce_per_order" } });
    const res = await h.call(`/v1/programs/${prg.json.data.id}/landing-page`);
    const shown = await h.call(`/portal/api/public-program?programId=${prg.json.data.id}`, { headers: {} });
    expect(res.json.commissionSummary).toContain("10%");
    expect(res.json.commissionSummary).toBe(shown.json.data.commissionSummary);
    expect(res.json.currency).toBe("USD");
  });
});
