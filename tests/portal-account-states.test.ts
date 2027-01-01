/**
 * What a partner is told when something stands between them and their money: the account is paused, closed or left,
 * the tax form is being reviewed, a withdrawal was declined. Every message names the next step that really works.
 */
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

import { hashPassword, portalLinkOpensSignUp } from "../packages/core/src/index.js";
import { mergePortalPayoutHistory, normalizePayoutBlockReasons } from "../packages/ui/src/components/PayoutDisplay.js";
import { nextPayoutBlockTexts, portalAccountNotice, requestBlockTexts } from "../packages/ui/src/components/portal-account-state.js";
import { OpenFiliateService } from "../packages/api-engine/src/index.js";
import { twoBrands, type J } from "./helpers/two-brands.js";

const EMAIL = "maya@creator.test";
const PASSWORD = "maya-password-1";
/** The English text with its values filled in, like the portal without a translation. */
const t = (_key: string, vars?: Record<string, string | number | null | undefined>, fallback = "") =>
  fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(vars?.[name] ?? ""));

describe("the words a partner reads", () => {
  it("tells a partner who left apart from one the brand paused", () => {
    expect(portalAccountNotice({ status: "paused", leftProgram: true }, t)).toMatch(/You left this program.*cash out any amount/);
    expect(portalAccountNotice({ status: "paused" }, t)).toMatch(/The brand paused your partnership.*still paid/);
    expect(portalAccountNotice({ status: "pending" }, t)).toMatch(/being reviewed/);
  });

  it("doesn't hold whoever left to the minimum", () => {
    const ctx = { shortfall: "$40.00", minimum: "$50.00" };
    const kinds = normalizePayoutBlockReasons(["below_minimum", "tax_form_pending_review"]);
    const left = nextPayoutBlockTexts(kinds, { leftProgram: true, availableMinor: 1000 }, t, ctx);
    expect(left).toHaveLength(2);
    expect(left[0]).toMatch(/request a payout to take out the rest/);
    expect(left[1]).toMatch(/waiting for the brand's review/);
    expect(requestBlockTexts(kinds, { leftProgram: true, availableMinor: 1000 }, t, ctx, false)).toEqual([]);
    expect(nextPayoutBlockTexts(kinds, { availableMinor: 1000 }, t, ctx)[0]).toMatch(/\$40\.00 more/);
    expect(requestBlockTexts(kinds, { availableMinor: 1000 }, t, ctx, false)).toHaveLength(1);
    // Nothing left to take out: the minimum is the honest reason again.
    expect(nextPayoutBlockTexts(["below_minimum"], { leftProgram: true, availableMinor: 0 }, t, ctx)[0]).toMatch(/more to reach/);
  });

  it("shows why a withdrawal was declined, and no note on one that is simply waiting", () => {
    const request = (id: string, status: string, note: string | null) => ({
      id, invoice_number: id, requested_amount_minor: 5000, currency: "USD", payout_rail: "paypal", status, requested_at: 1, note,
    });
    const rows = mergePortalPayoutHistory([request("a", "rejected", "Please add your tax form first"), request("b", "requested", "internal")], []);
    expect(rows.find((r) => r.requestId === "a")!.failureReason).toBe("Please add your tax form first");
    expect(rows.find((r) => r.requestId === "b")!.failureReason).toBeNull();
  });

  it("opens sign-in from an email to a partner, and the form from an invitation or an old sign-up link", () => {
    expect(portalLinkOpensSignUp({ program: "prg_01ABC" })).toBe(false);
    expect(portalLinkOpensSignUp({})).toBe(false);
    expect(portalLinkOpensSignUp({ program: "acme" })).toBe(true);
    expect(portalLinkOpensSignUp({ slug: "acme" })).toBe(true);
    expect(portalLinkOpensSignUp({ program: "prg_01ABC", invite: "tok" })).toBe(true);
    expect(portalLinkOpensSignUp({ program: "prg_01ABC", recruiter: "ana" })).toBe(true);
  });
});

describe("the portal's answers", () => {
  let e: Awaited<ReturnType<typeof twoBrands>>;
  let ip = 0;
  const portal = (path: string, body?: unknown, token?: string) =>
    e.call(body === undefined ? "GET" : "POST", path, body, {
      "cf-connecting-ip": `10.2.0.${++ip & 255}`,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    });
  const signedIn = async (programId: string, handle: string, verified = true) => {
    const id = await e.partner(programId, handle, EMAIL);
    e.sq
      .prepare("UPDATE affiliates SET password_hash = ?, status = 'active', email_verified_at = ? WHERE id = ?")
      .run(await hashPassword(PASSWORD), verified ? Date.now() : null, id);
    const login = await portal("/portal/api/login", { email: EMAIL, password: PASSWORD, programId });
    expect(login.status).toBe(200);
    return { id, token: login.json.token as string };
  };

  const send = OpenFiliateService.prototype.dispatchAndLogEmail;
  let mails: J[];
  /** Asks for a sign-in link to one program and takes the token from the email. */
  const link = async (programId: string) => {
    mails = [];
    const res = await portal("/portal/api/auth/magic-link/request", { email: EMAIL, programId });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(mails).toHaveLength(1));
    return decodeURIComponent(/#magic_token=([A-Za-z0-9_%-]+)/.exec(mails[0]!.text)![1]!);
  };
  const consume = (token: string) => portal("/portal/api/auth/magic-link/consume", { token });

  beforeEach(async () => {
    vi.restoreAllMocks();
    mails = [];
    vi.spyOn(OpenFiliateService.prototype, "dispatchAndLogEmail").mockImplementation(async function (this: OpenFiliateService, db, msg) {
      mails.push(msg);
      return send.call(this, db, msg);
    });
    e = await twoBrands();
  });

  it("says the account is closed when the brand declines or bans a signed-in partner, without the ban's reason", async () => {
    const { id, token } = await signedIn(e.alpha, "maya_a");
    for (const status of ["rejected", "banned_fraud"]) {
      e.sq.prepare("UPDATE affiliates SET status = ?, rejection_reason = 'Self-referral ring' WHERE id = ?").run(status, id);
      const me = await portal("/portal/api/me", undefined, token);
      expect(me.status).toBe(403);
      expect(me.json.error.code).toBe("account_suspended");
      expect(JSON.stringify(me.json)).not.toContain("Self-referral");
    }
  });

  it("leaves closed memberships out of the brand switcher", async () => {
    const a = await signedIn(e.alpha, "maya_a");
    const b = await signedIn(e.beta, "maya_b");
    const names = async () => ((await portal("/portal/api/me", undefined, a.token)).json.joinedPrograms as J[]).map((p) => p.programId).sort();
    expect(await names()).toEqual([e.alpha, e.beta].sort());
    e.sq.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = ?").run(b.id);
    expect(await names()).toEqual([e.alpha]);
  });

  it("says a tax form is being reviewed or sent back instead of missing", async () => {
    const { id, token } = await signedIn(e.alpha, "maya_a");
    expect((await e.call("PUT", `/v1/programs/${e.alpha}/payout-config`, { executionMode: "manual_export", scheduleFrequency: "monthly_1st", requireVerifiedTaxForm: true })).status).toBeLessThan(300);
    const reasons = async () => {
      const me = (await portal("/portal/api/me", undefined, token)).json;
      return (me.nextPayoutBlockedBy ?? me.program.payoutSchedule.nextPayoutBlockedBy) as string[];
    };
    expect(await reasons()).toContain("tax_form_missing");
    e.sq
      .prepare(
        `INSERT INTO affiliate_tax_profiles (affiliate_id, org_id, program_id, legal_name, tax_form_type, tin_last4, electronic_signature, status, signed_at)
         VALUES (?, 'org_default', ?, 'Maya', 'W8BEN', '1234', 'Maya', 'pending_review', ?)`,
      )
      .run(id, e.alpha, Date.now());
    expect(await reasons()).toContain("tax_form_pending_review");
    e.sq.prepare("UPDATE affiliate_tax_profiles SET status = 'rejected' WHERE affiliate_id = ?").run(id);
    expect(await reasons()).toContain("tax_form_rejected");
    expect(await reasons()).not.toContain("tax_form_missing");
  });

  it("keeps the sign-in link of one brand after using another brand's, and ends older links to the same brand", async () => {
    await signedIn(e.alpha, "maya_a");
    await signedIn(e.beta, "maya_b");
    const [oldAlpha, alpha, beta] = [await link(e.alpha), await link(e.alpha), await link(e.beta)];
    expect((await consume(alpha)).status).toBe(200);
    expect((await consume(oldAlpha)).status).toBe(401);
    const second = await consume(beta);
    expect(second.status).toBe(200);
    expect(second.json.programId).toBe(e.beta);
    expect(second.json.passwordRemoved).toBeUndefined();
  });

  it("tells a partner whose password is removed by their first sign-in from an email", async () => {
    await signedIn(e.alpha, "maya_a", false);
    const first = await consume(await link(e.alpha));
    expect(first.status).toBe(200);
    expect(first.json.passwordRemoved).toBe(true);
    expect((await portal("/portal/api/login", { email: EMAIL, password: PASSWORD, programId: e.alpha })).status).toBe(401);
    expect((await consume(await link(e.alpha))).json.passwordRemoved).toBeUndefined();
  });
});
