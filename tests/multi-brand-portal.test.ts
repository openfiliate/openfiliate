/**
 * One workspace, two brands, seen by their partners. A partner of Beta sees Beta: on its domain, in its emails
 * and after signing in. Joining or resetting a password at one brand tells nothing about the other.
 */
import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { EMAIL_UNSUBSCRIBE_TOKEN_SCOPE, hashPassword, portalJoinUrl, readProgramBranding, signPayloadToken, withLinkParams, withPortalProgram } from "../packages/core/src/index.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { API, BETA_LINKS as BETA, twoBrands, type J } from "./helpers/two-brands.js";

type Env = Awaited<ReturnType<typeof twoBrands>>;
const SECRET = "two_brands_secret_with_32_bytes_min!!";
const EMAIL = "maya@creator.test";

let e: Env;
let mails: J[];
let ip = 0;
const send = OpenFiliateService.prototype.dispatchAndLogEmail;

beforeEach(async () => {
  vi.restoreAllMocks();
  e = await twoBrands();
  mails = [];
  vi.spyOn(OpenFiliateService.prototype, "dispatchAndLogEmail").mockImplementation(async function (this: OpenFiliateService, db, msg) {
    const out = await send.call(this, db, msg);
    mails.push({ ...msg, out });
    return out;
  });
});

/** A portal call from a visitor's browser: no owner session, its own network. */
const portal = (pathOrUrl: string, body?: unknown, token?: string) =>
  e.call(body === undefined ? "GET" : "POST", pathOrUrl, body, {
    "cf-connecting-ip": `10.1.${(++ip >> 8) & 255}.${ip & 255}`,
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  });

/** The same person, a partner of both brands, each account with its own password. */
async function mayaInBoth(opts: { verified?: boolean } = {}) {
  const a = await e.partner(e.alpha, "maya_a", EMAIL);
  const b = await e.partner(e.beta, "maya_b", EMAIL);
  for (const [id, pw] of [[a, "alpha-password-1"], [b, "beta-password-1"]] as const)
    e.sq
      .prepare("UPDATE affiliates SET password_hash = ?, status = 'active', email_verified_at = ? WHERE id = ?")
      .run(await hashPassword(pw), opts.verified === false ? null : Date.now(), id);
  return { a, b };
}

describe("a domain that belongs to one brand", () => {
  it("shows, signs in and signs up for that brand only", async () => {
    await mayaInBoth();
    expect((await portal(`${BETA}/portal/api/public-program`)).json.data).toMatchObject({ id: e.beta, name: "Beta" });
    expect((await portal(`${BETA}/portal/api/public-program?programId=${e.alpha}`)).json).toEqual({ data: null });
    // Alpha's password doesn't open anything here, also when the request names Alpha.
    expect((await portal(`${BETA}/portal/api/login`, { email: EMAIL, password: "alpha-password-1" })).status).toBe(401);
    expect((await portal(`${BETA}/portal/api/login`, { email: EMAIL, password: "alpha-password-1", programId: e.alpha })).status).toBe(401);
    expect((await portal(`${BETA}/portal/api/login`, { email: EMAIL, password: "beta-password-1" })).status).toBe(200);
    const join = await portal(`${BETA}/portal/api/join`, { programId: e.alpha, email: "new@creator.test", password: "long-password-1", displayName: "New" });
    expect(join.status).toBe(404);
    expect(e.sq.prepare("SELECT COUNT(*) AS n FROM affiliates WHERE email = 'new@creator.test'").get().n).toBe(0);
  });

  it("neither lists the partner's other brands nor switches to them, and drops another brand's session", async () => {
    const { a, b } = await mayaInBoth();
    const beta = (await portal(`${BETA}/portal/api/login`, { email: EMAIL, password: "beta-password-1" })).json.token as string;
    const me = await portal(`${BETA}/portal/api/me`, undefined, beta);
    expect(me.status).toBe(200);
    expect(JSON.stringify(me.json)).not.toContain(e.alpha);
    expect(JSON.stringify(me.json)).not.toContain("Alpha");
    expect((await portal(`${BETA}/portal/api/switch-program`, { affiliateId: a }, beta)).status).toBeGreaterThanOrEqual(400);

    const alpha = (await portal("/portal/api/login", { email: EMAIL, password: "alpha-password-1", programId: e.alpha })).json.token as string;
    expect((await portal(`${BETA}/portal/api/me`, undefined, alpha)).status).toBe(401);
    // On the address both brands share, the two accounts of one proven person stay connected.
    expect((await portal("/portal/api/me", undefined, alpha)).status).toBe(200);
    expect((await portal("/portal/api/switch-program", { affiliateId: b }, alpha)).status).toBe(200);
  });
});

describe("an address several brands share", () => {
  it("asks which brand instead of showing the newest one", async () => {
    const open = await portal("/portal/api/public-program");
    expect(open.json.data).toBeNull();
    expect((open.json.programs as J[]).map((p) => p.name).sort()).toEqual(["Alpha", "Beta"]);
    const join = await portal("/portal/api/join", { email: "new@creator.test", password: "long-password-1", displayName: "New" });
    expect(join.status).toBe(400);
    expect(join.json.error.code).toBe("program_required");
    expect((await portal(`/portal/api/public-program?programId=${e.alpha}`)).json.data.name).toBe("Alpha");
  });

  it("still opens the only program without asking", async () => {
    e.sq.prepare("UPDATE programs SET status = 'archived' WHERE id = ?").run(e.beta);
    expect((await portal("/portal/api/public-program")).json.data.name).toBe("Alpha");
  });
});

describe("joining a second brand", () => {
  const joinBeta = (email: string, password = "other-password-1") =>
    portal("/portal/api/join", { programId: e.beta, email, password, displayName: "Maya" });

  it("answers the same whether or not the address is a partner of another brand", async () => {
    const a = await e.partner(e.alpha, "maya_a", EMAIL);
    e.sq.prepare("UPDATE affiliates SET password_hash = ?, email_verified_at = ? WHERE id = ?").run(await hashPassword("alpha-password-1"), Date.now(), a);
    const known = await joinBeta(EMAIL);
    const unknown = await joinBeta("nobody@creator.test");
    expect(known.status).toBe(unknown.status);
    expect(Object.keys(known.json).sort()).toEqual(Object.keys(unknown.json).sort());
    expect(JSON.stringify(known.json)).not.toMatch(/Alpha|maya_a|another program|existing/i);
    expect(JSON.stringify(known.json)).not.toContain(e.alpha);
  });

  it("gives nobody the other account: opening the emailed link without the session clears the password set before", async () => {
    const a = await e.partner(e.alpha, "maya_a", EMAIL);
    e.sq.prepare("UPDATE affiliates SET password_hash = ?, email_verified_at = ?, status = 'active' WHERE id = ?").run(await hashPassword("alpha-password-1"), Date.now(), a);
    // Someone else signs up at Beta with Maya's address and a password of their own.
    const joined = await joinBeta(EMAIL, "attacker-password-1");
    const b = joined.json.affiliateId as string;
    e.sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(b);
    const login = await portal("/portal/api/login", { email: EMAIL, password: "attacker-password-1", programId: e.beta });
    expect(login.status).toBe(200);
    expect((await portal("/portal/api/switch-program", { affiliateId: a }, login.json.token)).status).toBe(403);
    // Maya opens the verification link in her own browser.
    const token = await signPayloadToken({ sub: b, orgId: "org_default", email: EMAIL, scope: "portal_email_verify", exp: Date.now() + 60_000 }, SECRET);
    const confirm = await portal("/portal/api/verify-email/confirm", { token });
    expect(confirm.json).toMatchObject({ verified: true, signInAgain: true });
    expect((await portal("/portal/api/login", { email: EMAIL, password: "attacker-password-1", programId: e.beta })).status).toBe(401);
    expect((await portal("/portal/api/switch-program", { affiliateId: a }, login.json.token)).status).toBe(401);
  });

  it("a partner who confirms in the browser they signed up with keeps their password", async () => {
    const a = await e.partner(e.alpha, "maya_a", EMAIL);
    e.sq.prepare("UPDATE affiliates SET email_verified_at = ? WHERE id = ?").run(Date.now(), a);
    const b = (await joinBeta(EMAIL)).json.affiliateId as string;
    e.sq.prepare("UPDATE affiliates SET status = 'active' WHERE id = ?").run(b);
    const session = (await portal("/portal/api/login", { email: EMAIL, password: "other-password-1", programId: e.beta })).json.token as string;
    const token = await signPayloadToken({ sub: b, orgId: "org_default", email: EMAIL, scope: "portal_email_verify", exp: Date.now() + 60_000 }, SECRET);
    expect((await portal("/portal/api/verify-email/confirm", { token }, session)).json.signInAgain).toBeUndefined();
    expect((await portal("/portal/api/login", { email: EMAIL, password: "other-password-1", programId: e.beta })).status).toBe(200);
  });
});

describe("password reset", () => {
  const resetLink = (mail: J) => new URL(/https?:\/\/[^\s"<]+reset=[^\s"<]+/.exec(String(mail.text))![0].replaceAll("&amp;", "&"));

  it("with a program named: one mail from that brand, and only that brand's password changes", async () => {
    await mayaInBoth();
    const neutral = (await portal("/portal/api/forgot-password", { email: "nobody@creator.test", programId: e.beta })).json;
    mails.length = 0;
    expect((await portal("/portal/api/forgot-password", { email: EMAIL, programId: e.beta })).json).toEqual(neutral);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ template: "partner.password_reset", programId: e.beta });
    expect(mails[0]!.fromName).toContain("Beta");
    expect(mails[0]!.text).not.toContain("Alpha");
    const link = resetLink(mails[0]!);
    expect(link.searchParams.get("program")).toBe(e.beta);

    expect((await portal("/portal/api/reset-password", { token: link.searchParams.get("reset"), newPassword: "brand-new-password" })).status).toBe(200);
    const login = (programId: string, password: string) => portal("/portal/api/login", { email: EMAIL, password, programId });
    expect((await login(e.beta, "brand-new-password")).status).toBe(200);
    expect((await login(e.alpha, "brand-new-password")).status).toBe(401);
    expect((await login(e.alpha, "alpha-password-1")).status).toBe(200);
  });

  it("an account at another brand only: the neutral answer and no mail", async () => {
    await e.partner(e.alpha, "maya_a", EMAIL);
    mails.length = 0;
    const named = await portal("/portal/api/forgot-password", { email: EMAIL, programId: e.beta });
    const onDomain = await portal(`${BETA}/portal/api/forgot-password`, { email: EMAIL });
    expect(named.status).toBe(200);
    expect(onDomain.json).toEqual(named.json);
    expect(mails).toHaveLength(0);
  });
});

describe("stopping emails", () => {
  const link = (claims: J) => signPayloadToken({ scope: EMAIL_UNSUBSCRIBE_TOKEN_SCOPE, orgId: "org_default", email: EMAIL, category: "announcements", exp: Date.now() + 60_000, ...claims }, SECRET);
  const unsubscribe = async (claims: J, form: Record<string, string> = {}) =>
    e.raw(`/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(await link(claims))}`, { method: "POST", body: new URLSearchParams(form) });
  const mail = (programId: string) =>
    OpenFiliateService.prototype.dispatchAndLogEmail.call(service(), e.db, {
      orgId: "org_default",
      programId,
      template: "partner.announcement",
      to: EMAIL,
      fromName: "x",
      subject: "News",
      html: "<p>News</p>",
      text: "News",
    });
  const service = () => new OpenFiliateService({ DB: e.db, SIGNING_SECRET: SECRET } as never, { email: { sendTransactional: async () => ({ delivered: true }), send: async () => ({ delivered: true, messageId: "m" }) } } as never);
  const held = async (programId: string) => (await mail(programId)).suppressed === true;

  it("stops one brand, and the page names it", async () => {
    await mayaInBoth();
    const page = await e.raw(`/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(await link({ programId: e.beta }))}`);
    const html = await page.text();
    expect(html).toContain("Beta");
    expect(html).not.toContain("Alpha");
    expect((await unsubscribe({ programId: e.beta })).status).toBe(200);
    expect(await held(e.beta)).toBe(true);
    expect(await held(e.alpha)).toBe(false);
  });

  it("stops every program of the sender when asked to, and with a link from before brands were told apart", async () => {
    await mayaInBoth();
    expect((await unsubscribe({ programId: e.beta }, { scope: "all" })).status).toBe(200);
    expect([await held(e.alpha), await held(e.beta)]).toEqual([true, true]);
    e.sq.exec("DELETE FROM email_optouts; UPDATE affiliates SET email_prefs_json = NULL");
    expect([await held(e.alpha), await held(e.beta)]).toEqual([false, false]);
    expect((await unsubscribe({})).status).toBe(200);
    expect([await held(e.alpha), await held(e.beta)]).toEqual([true, true]);
  });

  it("erasing the partner keeps the opt-out", async () => {
    const { b } = await mayaInBoth();
    await unsubscribe({ programId: e.beta });
    expect((await e.call("POST", `/v1/affiliates/${b}/gdpr-erase`, {})).status).toBeLessThan(300);
    expect(e.sq.prepare("SELECT program_id, opted_out FROM email_program_optouts").all()).toEqual([{ program_id: e.beta, opted_out: 1 }]);
  });

  it("the page speaks the partner's language", async () => {
    const { b } = await mayaInBoth();
    e.sq.prepare("UPDATE affiliates SET preferred_locale = 'de' WHERE id = ?").run(b);
    const html = await (await e.raw(`/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(await link({ programId: e.beta }))}`)).text();
    expect(html).toContain('lang="de"');
  });
});

describe("links and branding", () => {
  it("a portal link names its program once, before the anchor", () => {
    expect(withPortalProgram("https://p.example/portal#messages", "prg_1")).toBe("https://p.example/portal?program=prg_1#messages");
    expect(withPortalProgram("https://p.example/portal?program=prg_2", "prg_1")).toBe("https://p.example/portal?program=prg_2");
    expect(withLinkParams(withPortalProgram("https://p.example/portal", "prg_1"), { tab: "earnings", sso: null })).toBe("https://p.example/portal?program=prg_1&tab=earnings");
    expect(portalJoinUrl("https://partners.openfiliate.com/acme/portal?program=prg_1")).toBe("https://partners.openfiliate.com/acme/join?program=prg_1");
    expect(portalJoinUrl("https://p.example/portal")).toBe("https://p.example/portal/join");
  });

  it("a program can carry its own logo and support address; unsafe ones are refused and never shown", async () => {
    const save = (branding: J) => e.call("PATCH", `/v1/programs/${e.beta}`, { branding });
    expect((await save({ logoUrl: "https://beta.example/logo.png", supportEmail: "help@beta.example" })).status).toBe(200);
    const shown = (await portal(`/portal/api/public-program?programId=${e.beta}`)).json.data.branding_json as string;
    expect(readProgramBranding(shown)).toMatchObject({ logoUrl: "https://beta.example/logo.png", supportEmail: "help@beta.example" });
    expect((await save({ logoUrl: "javascript:alert(1)" })).status).toBe(400);
    expect((await save({ supportEmail: "a@b.co?bcc=x@y.co" })).status).toBe(400);
    expect(readProgramBranding('{"logoUrl":"http://x.example/a.png","supportEmail":"no"}')).toEqual({ primaryColor: null, logoUrl: null, supportEmail: null });
    expect(readProgramBranding("not json").primaryColor).toBeNull();
  });

  it("every partner email says which program it is from", () => {
    const dir = path.resolve(__dirname, "../packages/api-engine/src");
    const missing: string[] = [];
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = fs.readFileSync(path.join(dir, file), "utf8");
      for (const m of src.matchAll(/dispatchAndLogEmail\((?:[^,()]+), \{/g)) {
        const call = src.slice(m.index, m.index + 700).split(/\n\s*\}\)/)[0]!;
        if (/template: [^\n]*"(partner|creator)\./.test(call) && !/\bprogramId\b/.test(call)) missing.push(`${file}:${src.slice(0, m.index).split("\n").length}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
