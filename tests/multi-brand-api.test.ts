/**
 * Which program a REST call belongs to when it doesn't say: a key limited to one program means that one on
 * every call, and everybody else has to name it where the program is required. Plus the short names the API
 * makes for brands whose names aren't plain English.
 */
import { describe, expect, it, vi } from "vitest";
import { twoBrands } from "./helpers/two-brands.js";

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

describe("a secret key limited to one program", () => {
  it("doesn't need programId on any call that creates something", async () => {
    const t = await twoBrands();
    const beta = await t.key({ programId: t.beta });
    const made = await t.call("POST", "/v1/affiliates", { email: "p@beta.example", displayName: "Pia", referralHandle: "pia", autoApprove: true }, beta);
    expect([made.status, made.json.data?.program_id ?? made.json.program_id]).toEqual([201, t.beta]);
    const sale = await t.call("POST", "/v1/conversions", { externalOrderId: "o-1", customerExternalId: "c-1", amountMinor: 5000, currency: "USD", referralHandle: "pia" }, beta);
    expect([sale.status, sale.json.conversion?.program_id]).toEqual([201, t.beta]);
    const creative = await t.call("POST", "/v1/creatives", { assetType: "swipe_copy", title: "Copy", contentTemplate: "Hi" }, beta);
    expect(creative.status).toBeLessThan(300);
    const news = await t.call("POST", "/v1/announcements", { title: "News", bodyMarkdown: "Hello" }, beta);
    expect(news.status).toBeLessThan(300);
    for (const table of ["creative_assets", "partner_announcements"]) {
      const rows = await t.db.prepare(`SELECT DISTINCT program_id FROM ${table}`).all<{ program_id: string }>();
      expect([table, rows.results.map((r) => r.program_id)]).toEqual([table, [t.beta]]);
    }
    const other = await t.call("POST", "/v1/conversions", { programId: t.alpha, externalOrderId: "o-2", customerExternalId: "c-2", amountMinor: 5000, currency: "USD" }, beta);
    expect([other.status, other.json.error?.code]).toEqual([403, "forbidden_program_scope"]);
  });

  it("is the only kind of key that may leave it out", async () => {
    const t = await twoBrands({ single: true });
    const wide = await t.key({});
    const sale = await t.call("POST", "/v1/conversions", { externalOrderId: "o-1", customerExternalId: "c-1", amountMinor: 5000, currency: "USD" }, wide);
    expect([sale.status, sale.json.error?.errors?.map((e: { field: string }) => e.field)]).toEqual([400, ["programId"]]);
  });
});

describe("the short name of a new program", () => {
  it("keeps the letters of names with accents and copes with other alphabets", async () => {
    const t = await twoBrands({ single: true });
    const slug = async (name: string, more = {}) => {
      const r = await t.call("POST", "/v1/programs", { name, primaryLandingUrl: "https://x.example", currency: "USD", ...more });
      return r.json.data?.slug ?? `${r.status} ${r.json.error?.code}`;
    };
    expect(await slug("Südwind Bücher & Straßenkaffee")).toBe("sudwind-bucher-strassenkaffee");
    expect(await slug("北风茶")).toBe("program");
    expect(await slug("南风咖啡")).toMatch(/^program-[0-9a-f]{6}$/);
    // The same name again is a retry, and a short name somebody chose is never changed.
    expect(await slug("北风茶")).toBe("409 slug_taken");
    expect(await slug("Another", { slug: "program" })).toBe("409 slug_taken");
  });
});
