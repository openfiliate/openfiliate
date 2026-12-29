/**
 * The way to a first real sale: partner emails in the partner's language that say what they'd earn, a setup
 * status that isn't finished in test mode, partners who need a nudge, and an email about sign-ins from new devices.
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

import { describeInviteOffer, hashPassword, renderNewSignInEmail, renderPartnerInvitationEmail, type EmailBrandConfig } from "../packages/core/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import { recordBrandSignInDevice } from "../packages/auth/src/index.js";

/** In-memory D1 good enough for Drizzle (Better Auth) too. */
function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const norm = (a: unknown) => (a === undefined ? null : typeof a === "boolean" ? (a ? 1 : 0) : a instanceof Date ? a.getTime() : a);
  const isRead = (sql: string) => /^\s*(SELECT|WITH|PRAGMA)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const stmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => stmt(sql, args.map(norm)),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => {
      if (!isRead(sql)) {
        const r = sq.prepare(sql).run(...(bound as never[]));
        return { results: [] as T[], success: true, meta: { changes: Number(r.changes ?? 0) } };
      }
      return { results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true, meta: { changes: 0 } };
    },
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => {
      if (!isRead(sql)) {
        sq.prepare(sql).run(...(bound as never[]));
        return [];
      }
      const p = sq.prepare(sql);
      p.setReturnArrays?.(true);
      return (p.all(...(bound as never[])) as unknown[]).map((r) => (Array.isArray(r) ? r : Object.values(r as Record<string, unknown>)));
    },
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => stmt(sql),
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

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const ORIGIN = "https://aff.shop.test";
const SECRET = "launch_and_alerts_secret_32_bytes_long!";
type J = Record<string, any>;
const MAC_CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Chrome/130.0 Safari/537.36";
const WINDOWS_FIREFOX = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Gecko/20100101 Firefox/132.0";

async function harness() {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const stub = { idFromName: (n: string) => ({ toString: () => n }), get: () => ({}), getByName: () => ({}) } as never;
  const env = {
    DB: db,
    LEDGER_DO: stub,
    COUPON_DO: stub,
    LIVE_DO: stub,
    SIGNING_SECRET: SECRET,
    ASSETS: { fetch: async () => new Response("", { status: 404 }) },
    OF_PUBLIC_ORIGIN: ORIGIN,
    RESEND_API_KEY: "re_test",
  };
  // What really leaves the server (the delivery log keeps no one-time links).
  const outbox: Array<{ to: string; subject: string; html: string; text: string }> = [];
  globalThis.fetch = (async (_input: unknown, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body)) as { to: string[]; subject: string; html: string; text: string };
    outbox.push({ to: b.to[0]!, subject: b.subject, html: b.html, text: b.text });
    return Response.json({ id: `em_${outbox.length}` });
  }) as typeof fetch;
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext;
  const now = Date.now();
  sq.prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES ('adm_1', 'org_default', 'owner@shop.test', ?, 'Owner', 'owner', 1, ?)").run(
    await hashPassword("correct-horse-battery"),
    now,
  );
  const call = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
    const res = await selfHostMod.default.fetch(
      new Request(`${ORIGIN}${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers: { "Content-Type": "application/json", Origin: ORIGIN, ...(init.headers ?? {}) },
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      }),
      env as never,
      ctx,
    );
    await Promise.all(pending.splice(0));
    return { status: res.status, json: (await res.clone().json().catch(() => ({}))) as J, cookies: res.headers.getSetCookie() };
  };
  const signIn = (headers: Record<string, string>) => call("/auth/login", { body: { email: "owner@shop.test", password: "correct-horse-battery" }, headers });
  const mails = (template: string) =>
    sq.prepare("SELECT to_email, from_name, subject, html_body, text_body FROM email_deliveries WHERE template = ? ORDER BY rowid").all(template) as Array<Record<string, string>>;
  return { call, signIn, mails, outbox, sq, now };
}

/** A signed-in owner with one program whose emails are German by default. */
async function withProgram() {
  const h = await harness();
  const token = (await h.signIn({ "User-Agent": MAC_CHROME })).json.token as string;
  const auth = { Authorization: `Bearer ${token}` };
  const prg = await h.call("/v1/programs", { headers: auth, body: { name: "Fernweh", primaryLandingUrl: "https://shop.test", commissionRateBps: 2000 } });
  expect(prg.status).toBe(201);
  const programId = prg.json.data.id as string;
  h.sq
    .prepare("INSERT INTO program_guardrails (program_id, org_id, default_locale, updated_at) VALUES (?, 'org_default', 'de', ?) ON CONFLICT(program_id) DO UPDATE SET default_locale = 'de'")
    .run(programId, h.now);
  const addPartner = (id: string, opts: { env?: string; locale?: string | null; verified?: boolean; status?: string } = {}) =>
    h.sq
      .prepare(
        `INSERT INTO affiliates (id, org_id, program_id, env_mode, referral_handle, email, normalized_email, display_name, status, preferred_locale, email_verified_at, created_at)
         VALUES (?, 'org_default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, programId, opts.env ?? "live", id, `${id}@p.test`, `${id}@p.test`, id, opts.status ?? "active", opts.locale ?? null, opts.verified ? h.now : null, h.now);
  const insert = (table: string, row: Record<string, string | number>) =>
    h.sq.prepare(`INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  const base = { org_id: "org_default", program_id: programId, created_at: h.now };
  const addSale = (id: string, affiliateId: string, env: string, status = "approved") => {
    insert("customers", { ...base, id: `cus_${id}`, env_mode: env, external_id: `cus_${id}`, affiliate_id: affiliateId, attribution_method: "web_coupon", updated_at: h.now });
    insert("conversions", {
      ...base, id, env_mode: env, affiliate_id: affiliateId, customer_id: `cus_${id}`, status,
      external_event_id: id, external_order_id: id, channel: "web", event_kind: "initial", original_currency: "USD", original_gross_minor: 1000,
      base_currency: "USD", gross_amount_minor: 1000, net_basis_amount_minor: 1000, matures_at: h.now,
    });
  };
  return { ...h, auth, programId, addPartner, addSale, insert };
}

describe("Partner emails", () => {
  it("invite in the program's language and say what the partner would earn", async () => {
    const { call, auth, programId, outbox } = await withProgram();
    const invite = (body: J) => call(`/v1/programs/${programId}/invitations`, { headers: auth, body });
    expect((await invite({ email: "a@p.test", displayName: "Mia", personalMessage: "Tolle <b>Videos</b>" })).status).toBe(201);
    expect((await invite({ email: "b@p.test", customRateBps: 3250 })).status).toBe(201);
    const [first, custom] = outbox;
    expect(first!.subject).toBe("Einladung zum Partnerprogramm von Fernweh");
    expect(first!.text).toMatch(/Du verdienst 20\s?% von jeder Zahlung/);
    expect(first!.html).toContain("Tolle &lt;b&gt;Videos&lt;/b&gt;");
    expect(first!.html).not.toContain("<b>Videos");
    expect(custom!.text).toMatch(/32,5\s?%/);
    // Sent again, the invitation still promises its own rate.
    expect((await invite({ email: "b@p.test" })).json.resent).toBe(true);
    expect(outbox.at(-1)!.text).toMatch(/32,5\s?%/);
  });

  it("say nothing about pay when one sentence can't tell it fairly", () => {
    const brand: EmailBrandConfig = { brandName: "Acme", portalUrl: "https://acme.test/portal", locale: "en" };
    const terms = { calcType: "percentage" as const, initialRateBps: 2000, renewalRateBps: 2000, flatAmountMinor: 0, recurrenceMode: "recurring_lifetime" as const, maxRecurringPayments: null, maxRecurringDays: null };
    const offer = (over: Partial<Parameters<typeof describeInviteOffer>[1] & object>) => describeInviteOffer(brand, { ...terms, ...over } as never, "USD");
    expect(offer({})).toBe("You earn 20% of each payment from customers you refer.");
    expect(offer({ renewalRateBps: 500 })).toBe("You earn 20% of the first payment from customers you refer, then 5% of later ones.");
    expect(offer({ recurrenceMode: "one_time" })).toBe("You earn 20% of the first payment from each customer you refer.");
    expect(offer({ recurrenceMode: "recurring_capped", maxRecurringDays: 350 })).toContain("for a limited time");
    expect(offer({ calcType: "flat", flatAmountMinor: 5000, recurrenceMode: "one_time" })).toBe("You earn $50.00 for each new customer you refer.");
    for (const none of [{ renewalRateBps: 0 }, { initialRateBps: 0 }, { calcType: "hybrid" as const, flatAmountMinor: 100 }, { recurrenceMode: "recurring_capped" as const, renewalRateBps: 500 }]) {
      expect(offer(none)).toBeNull();
    }
    expect(describeInviteOffer(brand, null, "USD")).toBeNull();
    const mail = renderPartnerInvitationEmail(brand, { displayName: "", acceptUrl: "https://acme.test/portal/join?invite=x", offer: null });
    expect(mail.text).toContain("You're invited to partner with Acme");
    expect(mail.text).not.toMatch(/\{\{|null|You earn/);
  });

  it("announce in each partner's language, with the brand's own text only for proven addresses", async () => {
    const { call, auth, programId, mails, addPartner } = await withProgram();
    addPartner("aff_proven", { verified: true, locale: "fr" });
    addPartner("aff_unproven", { locale: "ja" });
    const res = await call("/v1/announcements", { headers: auth, body: { programId, title: "Summer sale", bodyMarkdown: "Codes go live Monday.", sendEmailCopy: true } });
    expect(res.status).toBe(201);
    const by = Object.fromEntries(mails("partner.announcement").map((m) => [m.to_email, m]));
    expect(by["aff_proven@p.test"]).toMatchObject({ subject: "Summer sale" });
    expect(by["aff_proven@p.test"]!.text_body).toContain("Codes go live Monday.");
    expect(by["aff_unproven@p.test"]!.subject).toBe("Fernweh からの新しいお知らせ");
    expect(by["aff_unproven@p.test"]!.html_body).not.toMatch(/Summer sale|Codes go live/);
  });
});

describe("Setup status", () => {
  it("isn't finished by test partners and test orders, and ends with a real sale", async () => {
    const { call, auth, programId, addPartner, addSale, insert, now } = await withProgram();
    const steps = async () => {
      const d = (await call(`/v1/setup-status?programId=${programId}`, { headers: auth })).json.data;
      expect(d.totalSteps).toBe(6);
      return Object.fromEntries(d.steps.map((s: J) => [s.id, s.done])) as Record<string, boolean>;
    };
    addPartner("aff_t", { env: "test" });
    addSale("cnv_t", "aff_t", "test");
    expect(await steps()).toMatchObject({ test_conversion: true, first_partner: false, install_tracking: false, first_live_sale: false });
    // An app that sells through RevenueCat has no website to put a script on.
    insert("billing_connectors", { id: "con_1", org_id: "org_default", program_id: programId, provider: "revenuecat", inbound_webhook_token: "t", credentials_enc: "x", created_at: now });
    addPartner("aff_l");
    addSale("cnv_void", "aff_l", "live", "voided");
    expect(await steps()).toMatchObject({ first_partner: true, install_tracking: true, first_live_sale: false });
    addSale("cnv_l", "aff_l", "live");
    expect(await steps()).toMatchObject({ first_live_sale: true });
  });

  it("tells partners without clicks from partners without sales", async () => {
    const { call, auth, programId, addPartner, addSale, sq } = await withProgram();
    for (const id of ["aff_none", "aff_bots", "aff_clicks", "aff_code"]) addPartner(id);
    const click = sq.prepare("INSERT INTO click_daily_rollups (org_id, program_id, env_mode, day_utc, affiliate_id, clicks_total, bot_filtered) VALUES ('org_default', ?, 'live', '2026-12-01', ?, ?, ?)");
    click.run(programId, "aff_bots", 0, 3);
    click.run(programId, "aff_clicks", 4, 0);
    addSale("cnv_c", "aff_code", "live");
    const list = (await call(`/v1/affiliates?programId=${programId}`, { headers: auth })).json.data as J[];
    expect(Object.fromEntries(list.map((a) => [a.id, a.activity]))).toEqual({ aff_none: "none", aff_bots: "none", aff_clicks: "clicks", aff_code: "sales" });
    expect((await call("/v1/affiliates/aff_clicks", { headers: auth })).json.data.activity).toBe("clicks");
  });
});

describe("Sign-in from a new device", () => {
  const device = (cookies: string[]) => cookies.find((c) => c.startsWith("of_brand_device="))?.split(";")[0] ?? "";

  it("emails the owner once per new device, never for the first or a known one", async () => {
    const { signIn, mails } = await harness();
    const first = await signIn({ "User-Agent": MAC_CHROME, "cf-connecting-ip": "203.0.113.10" });
    expect(first.status).toBe(200);
    expect(device(first.cookies)).toMatch(/^of_brand_device=[A-Za-z0-9]{32}$/);
    expect(first.cookies.find((c) => c.startsWith("of_brand_device="))).toMatch(/HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
    expect(mails("admin.new_sign_in")).toHaveLength(0);
    // Same browser elsewhere (cookie), and the same browser and network with cookies cleared.
    await signIn({ "User-Agent": MAC_CHROME, "cf-connecting-ip": "198.51.100.9", Cookie: device(first.cookies) });
    await signIn({ "User-Agent": MAC_CHROME, "cf-connecting-ip": "198.51.100.9" });
    expect(mails("admin.new_sign_in")).toHaveLength(0);
    const other = { "User-Agent": WINDOWS_FIREFOX, "cf-connecting-ip": "192.0.2.77", "cf-ipcountry": "BR", "Accept-Language": "de" };
    const second = await signIn(other);
    await signIn({ ...other, Cookie: device(second.cookies) });
    const sent = mails("admin.new_sign_in");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to_email: "owner@shop.test", subject: "Neue Anmeldung bei deinem OpenFiliate-Konto" });
    expect(sent[0]!.text_body).toMatch(/Firefox, Windows[\s\S]*Brasilien[\s\S]*\/app\/account\/security/);
    expect(sent[0]!.html_body).not.toContain("192.0.2.77");
  });

  it("sends nothing for a wrong password, and counts signed-out devices as new again", async () => {
    const { call, signIn, mails, sq } = await harness();
    const mine = await signIn({ "User-Agent": MAC_CHROME, "cf-connecting-ip": "203.0.113.10" });
    const other = { "User-Agent": WINDOWS_FIREFOX, "cf-connecting-ip": "192.0.2.77" };
    expect((await call("/auth/login", { body: { email: "owner@shop.test", password: "wrong" }, headers: other })).status).toBe(401);
    expect(mails("admin.new_sign_in")).toHaveLength(0);
    const theirs = await signIn(other);
    const out = await call("/auth/account/sessions/revoke-others", {
      body: {},
      headers: { Cookie: `${device(mine.cookies)}; ${mine.cookies.find((c) => c.startsWith("of_admin_sess="))!.split(";")[0]}` },
    });
    expect(out.status).toBe(200);
    expect((sq.prepare("SELECT COUNT(*) AS n FROM brand_known_devices").get() as { n: number }).n).toBe(1);
    await signIn({ ...other, Cookie: device(theirs.cookies) });
    expect(mails("admin.new_sign_in")).toHaveLength(2);
  });

  it("stores hashes only and never blocks a sign-in when the table can't be read", async () => {
    const { db, sq } = createMemoryD1();
    const request = new Request(ORIGIN, { headers: { "User-Agent": MAC_CHROME, "cf-connecting-ip": "203.0.113.10" } });
    const opts = { db, signingSecret: SECRET, email: "Owner@Shop.test", request };
    expect(await recordBrandSignInDevice(opts)).toEqual({ setCookie: null, newDevice: null });
    await applyDataPlaneSchema(db);
    const { setCookie } = await recordBrandSignInDevice(opts);
    const row = JSON.stringify(sq.prepare("SELECT * FROM brand_known_devices").all());
    expect(row).not.toContain(setCookie!.split("=")[1]!.split(";")[0]);
    expect(row).not.toContain("203.0.113");
  });

  it("reads well without device or place", () => {
    const mail = renderNewSignInEmail({ brandName: "OpenFiliate", portalUrl: "https://x.test/app", locale: "en" }, { browser: null, os: null, country: null, atMs: 0, securityUrl: "https://x.test/app/account/security" });
    expect(mail.text).toContain("Device: Unknown device");
    expect(mail.text).not.toMatch(/Location|null|\{\{/);
    // Our own emails aren't from a partner program; a brand's are.
    expect(mail.html).toContain(">OpenFiliate</span>");
    expect(mail.html).not.toMatch(/OpenFiliate Partners|Powered by/);
    const invite = renderPartnerInvitationEmail({ brandName: "Acme", portalUrl: "https://acme.test/portal", locale: "en" }, { acceptUrl: "https://acme.test/i" });
    expect(invite.html).toContain("Acme Partners</span>");
  });
});
