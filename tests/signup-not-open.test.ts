/**
 * The sign-up page of a program that isn't open (draft, paused): it says so instead of showing a form and
 * "no terms". Only somebody the brand invited, and the brand through its preview link, see the real page.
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

import { joinGateState } from "../packages/ui/src/components/JoinGate.js";
import { API, BETA_LINKS as BETA, twoBrands } from "./helpers/two-brands.js";

type Env = Awaited<ReturnType<typeof twoBrands>>;
const TERMS = "Beta partners must disclose every paid post.";
let e: Env;

beforeEach(async () => {
  e = await twoBrands();
  e.sq.prepare("UPDATE programs SET status = 'draft', terms_markdown = ? WHERE id = ?").run(TERMS, e.beta);
});

const page = async (query = "", origin = BETA) => (await e.call("GET", `${origin}/portal/api/public-program${query}`, undefined, { "cf-connecting-ip": "10.9.0.1" })).json;

describe("the sign-up page of a program that isn't open", () => {
  it.each(["draft", "paused"])("says so for a %s program, without its terms or name", async (status) => {
    e.sq.prepare("UPDATE programs SET status = ? WHERE id = ?").run(status, e.beta);
    expect(await page()).toEqual({ data: null, notOpen: true });
    expect(await page(`?programId=${e.beta}`)).toEqual({ data: null, notOpen: true });
  });

  it("doesn't say it of an archived, unknown or other brand's program", async () => {
    expect(await page(`?programId=${e.alpha}`)).toEqual({ data: null });
    expect(await page("?programId=prg_unknown")).toEqual({ data: null });
    e.sq.prepare("UPDATE programs SET status = 'archived' WHERE id = ?").run(e.beta);
    expect(await page()).toEqual({ data: null });
  });

  it("shows the real terms through the brand's preview link, for that program only and for one hour", async () => {
    const made = await e.call("POST", `${API}/v1/programs/${e.beta}/signup-preview`, {});
    expect(made.status).toBe(200);
    const token = encodeURIComponent(made.json.token as string);
    expect(await page(`?preview=${token}`)).toMatchObject({ preview: true, data: { id: e.beta, terms_markdown: TERMS } });
    expect(await page(`?preview=${token}x`)).toEqual({ data: null, notOpen: true });
    e.sq.prepare("UPDATE programs SET status = 'draft' WHERE id = ?").run(e.alpha);
    expect(await page(`?programId=${e.alpha}&preview=${token}`, API)).toEqual({ data: null, notOpen: true });

    const join = await e.call("POST", `${BETA}/portal/api/join`, { email: "new@creator.test", password: "long-password-1", displayName: "New" }, { "cf-connecting-ip": "10.9.0.2" });
    expect(join.status).toBe(404);

    vi.useFakeTimers({ now: Date.now() + 3_601_000, toFake: ["Date"] });
    try {
      expect(await page(`?preview=${token}`)).toEqual({ data: null, notOpen: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows an invited person the terms they agree to", async () => {
    const now = Date.now();
    e.sq
      .prepare("INSERT INTO affiliate_invitations (id, org_id, program_id, email, invite_token, status, expires_at, created_at) SELECT 'inv_1', org_id, id, 'maya@creator.test', 'tok_1', 'pending', ?, ? FROM programs WHERE id = ?")
      .run(now + 86_400_000, now, e.beta);
    const answer = await page(`?programId=${e.beta}&invite=tok_1`);
    expect(answer.data).toMatchObject({ id: e.beta, terms_markdown: TERMS });
    expect(answer.preview).toBeUndefined();
    e.sq.prepare("UPDATE affiliate_invitations SET status = 'accepted' WHERE id = 'inv_1'").run();
    expect(await page(`?programId=${e.beta}&invite=tok_1`)).toEqual({ data: null, notOpen: true });
  });
});

describe("what stands in place of the form", () => {
  it("never treats a missing program as one without terms", () => {
    expect(joinGateState({ data: { data: { id: "prg_1" } }, isError: false })).toBeNull();
    expect(joinGateState({ data: { data: null, notOpen: true }, isError: false })).toBe("closed");
    expect(joinGateState({ data: { data: null }, isError: false })).toBe("invalid");
    expect(joinGateState({ isError: false })).toBe("loading");
    expect(joinGateState({ isError: true })).toBe("failed");
  });
});
