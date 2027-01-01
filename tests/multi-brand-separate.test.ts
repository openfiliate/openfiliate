/** "Keep programs separate": nothing a partner sees says that two programs belong to one workspace. */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
  WorkflowEntrypoint: class {},
}));

import { EMAIL_UNSUBSCRIBE_TOKEN_SCOPE, hashPassword, signPayloadToken } from "../packages/core/src/index.js";
import { API, twoBrands } from "./helpers/two-brands.js";

const SECRET = "two_brands_secret_with_32_bytes_min!!";
const email = "maya@creator.test";
const password = "correct horse battery";
let e: Awaited<ReturnType<typeof twoBrands>>;
let a = "";
let b = "";

beforeEach(async () => {
  e = await twoBrands({ separate: true });
  a = await e.partner(e.alpha, "maya_a", email);
  b = await e.partner(e.beta, "maya_b", email);
  e.sq.prepare("UPDATE affiliates SET password_hash = ?, status = 'active', email_verified_at = 1 WHERE email = ?").run(await hashPassword(password), email);
});

const says = (json: unknown) => /Alpha/.test(JSON.stringify(json)) || JSON.stringify(json).includes(e.alpha);

describe("programs kept separate", () => {
  it("the shared address names no program and doesn't say there are several", async () => {
    for (const path of ["/portal/api/public-program", "/portal/api/public-default"]) {
      const r = await e.call("GET", path, undefined, {});
      expect([path, r.json.programs, r.json.error?.programs, says(r.json), /several/.test(JSON.stringify(r.json))]).toEqual([path, undefined, undefined, false, false]);
    }
    const join = await e.call("POST", "/portal/api/join", { email: "new@creator.test", password: "long-password-1", displayName: "New" }, {});
    expect([join.status, join.json.error.code]).toEqual([404, "program_not_found"]);
    expect((await e.call("GET", `/portal/api/public-program?programId=${e.beta}`, undefined, {})).json.data.name).toBe("Beta");
  });

  it("signing in needs the program's link, and then shows that program only", async () => {
    const unsure = await e.call("POST", "/portal/api/login", { email, password }, {});
    expect([unsure.status, unsure.json.error.code, unsure.json.error.programs, says(unsure.json)]).toEqual([400, "program_link_required", undefined, false]);

    const beta = await e.call("POST", "/portal/api/login", { email, password, programId: e.beta }, {});
    expect(beta.status).toBe(200);
    const session = { Authorization: `Bearer ${beta.json.token as string}` };
    const me = await e.call("GET", "/portal/api/me", undefined, session);
    expect([me.status, says(me.json), JSON.stringify(me.json).includes(a)]).toEqual([200, false, false]);
    expect((await e.call("POST", "/portal/api/switch-program", { affiliateId: a }, session)).status).toBe(403);
    // The account that is open can still be "switched" to by nobody else, and keeps working.
    expect((await e.call("GET", "/portal/api/me", undefined, session)).status).toBe(200);
  });

  it("the page that stops emails covers its own program and offers no 'all programs'", async () => {
    const token = (programId?: string) =>
      signPayloadToken({ orgId: "org_default", ...(programId ? { programId } : {}), email, category: "announcements", scope: EMAIL_UNSUBSCRIBE_TOKEN_SCOPE, exp: Date.now() + 60_000 }, SECRET);
    const url = (t: string) => `${API}/portal/api/email-preferences/unsubscribe?token=${encodeURIComponent(t)}`;
    const own = await (await e.raw(url(await token(e.beta)))).text();
    expect([own.includes("Beta"), own.includes("Alpha"), own.includes('value="all"')]).toEqual([true, false, false]);
    // An old link names no program: the page doesn't list them.
    expect(await (await e.raw(url(await token()))).text()).not.toMatch(/Alpha|Beta/);
    // Asked for all anyway: only this program stops.
    await e.raw(url(await token(e.beta)), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "scope=all" });
    const prefs = (id: string) => String(e.sq.prepare("SELECT email_prefs_json FROM affiliates WHERE id = ?").get(id).email_prefs_json ?? "");
    expect([prefs(a), prefs(b)].map((p) => p.includes("false"))).toEqual([false, true]);
  });
});
