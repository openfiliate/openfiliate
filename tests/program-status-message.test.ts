/** A refused call names the program's real status: a draft isn't "paused or archived" (openfiliate-cloud#52). */
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { twoBrands } from "./helpers/two-brands.js";

let w: Awaited<ReturnType<typeof twoBrands>>;
let key: Record<string, string>;

beforeAll(async () => {
  w = await twoBrands({ single: true });
  const aff = await w.partner(w.alpha, "ana");
  await w.oldCoupon(w.alpha, aff, "ANA10");
  key = await w.key({});
  w.sq.prepare("INSERT INTO customers (id, org_id, program_id, env_mode, external_id, affiliate_id, attribution_method, subscription_status, created_at, updated_at) VALUES ('cus_1', 'org_default', ?, 'live', 'c-1', ?, 'link_click', 'active', 1, 1)").run(w.alpha, aff);
});

const calls = (programId: string): Array<[string, object]> => [
  ["/v1/sdk/clicks", { programId, handle: "ana", landingUrl: "https://alpha.example/?via=ana" }],
  ["/v1/sdk/clicks", { programId, handle: "nobody", landingUrl: "https://alpha.example/?via=nobody" }],
  ["/v1/sdk/coupons/validate", { programId, code: "ANA10" }],
  ["/v1/sdk/coupons/validate", { programId, code: "NOPE" }],
];

describe("a program that isn't active", () => {
  for (const [status, words] of [["draft", /still a draft\. Activate it/], ["paused", /is paused\. Activate it again/], ["archived", /is archived/]] as const)
    it(`${status}: the refusal says so`, async () => {
      w.sq.prepare("UPDATE programs SET status = ? WHERE id = ?").run(status, w.alpha);
      for (const [path, body] of calls(w.alpha)) {
        const r = await w.call("POST", path, body, key);
        expect([path, r.status, r.json.error?.code]).toEqual([path, 403, "program_inactive"]);
        expect(r.json.error.message).toMatch(words);
      }
    });

  it("opening a draft tells no partner that it is open again; reopening a paused one does", async () => {
    const sent = () => (w.sq.prepare("SELECT COUNT(*) AS n FROM email_deliveries WHERE template LIKE 'partner.program_%'").get() as { n: number }).n;
    const to = async (status: string) => {
      expect((await w.call("PATCH", `/v1/programs/${w.alpha}`, { status })).status).toBe(200);
      await new Promise((r) => setTimeout(r, 20));
    };
    w.sq.prepare("UPDATE programs SET status = 'draft' WHERE id = ?").run(w.alpha);
    await to("active");
    expect(sent()).toBe(0);
    await to("paused");
    await to("active");
    expect(sent()).toBe(2);
  });

  it("active again: the same calls are accepted", async () => {
    w.sq.prepare("UPDATE programs SET status = 'active' WHERE id = ?").run(w.alpha);
    for (const i of [0, 2]) {
      const [path, body] = calls(w.alpha)[i]!;
      expect((await w.call("POST", path, body, key)).status).toBeLessThan(300);
    }
  });
});

describe("the settings form of a draft", () => {
  it("keeps the draft when another setting is saved", async () => {
    const { programPatchFor, programToForm } = await import("../packages/web-app/src/pages/console/OverviewAndPrograms.js");
    for (const status of ["draft", "active", "paused", "archived"]) {
      const form = programToForm({ id: "prg_1", name: "Alpha", status } as never);
      expect(programPatchFor({ ...form, attribution: "first_click" } as never, ["advanced"])).toMatchObject({ status });
    }
  });
});
