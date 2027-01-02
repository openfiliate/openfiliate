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

  it("active again: the same calls are accepted", async () => {
    w.sq.prepare("UPDATE programs SET status = 'active' WHERE id = ?").run(w.alpha);
    for (const i of [0, 2]) {
      const [path, body] = calls(w.alpha)[i]!;
      expect((await w.call("POST", path, body, key)).status).toBeLessThan(300);
    }
  });
});
