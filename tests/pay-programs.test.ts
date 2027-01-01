/** Paying several programs in one go: one run each, exactly the partners shown, never twice. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { checkProgramRun, payPrograms, totalsByCurrency, type PostPayoutBatch, type ProgramRunPreview, type ProgramRunResult } from "../packages/ui/src/components/pay-programs.js";
import { boot, gate, type J } from "./helpers/overlap-engine.js";

const ORG = "org_default";
const now = Date.now();
let e: Awaited<ReturnType<typeof boot>>;
let a: string;
let b: string;
let post: PostPayoutBatch;

async function partner(program: string, id: string, minor: number, extra: J = {}) {
  e.insert("affiliates", { id, org_id: ORG, program_id: program, env_mode: "live", referral_handle: id, email: `${id}@p.example.org`, normalized_email: `${id}@p.example.org`, display_name: id, status: "active", email_verified_at: 1, payout_method_type: "manual", created_at: now, ...extra });
  const res = await e.call("/v1/commissions/manual", { headers: { Authorization: `Bearer ${await e.key({ keyType: "secret", name: id })}` }, body: { programId: program, affiliateId: id, amountMinor: minor, reason: "Agreed fee" } });
  expect(res.status).toBeLessThan(300);
}

beforeEach(async () => {
  gate.fail = null;
  e = await boot();
  a = (await e.mkProgram("Brand A")) as string;
  b = (await e.mkProgram("Brand B")) as string;
  e.sq.prepare("UPDATE programs SET min_payout_minor = 1000, hold_window_days = 0").run();
  e.sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, auto_settle_threshold_minor, require_verified_tax_form, updated_at) SELECT id, org_id, 'manual_export', 1000, 0, 1 FROM programs WHERE id IN (?, ?)").run(a, b);
  const secret = { Authorization: `Bearer ${await e.key({ keyType: "secret", name: "s" })}` };
  post = async (body, key) => {
    const res = await e.call("/v1/payout-batches", { headers: { ...secret, ...(key ? { "Idempotency-Key": key } : {}) }, body });
    if (res.status >= 300) throw Object.assign(new Error(res.json.error.message), { code: res.json.error.code });
    return res.json;
  };
  await partner(a, "aff_a1", 5_000);
  await partner(a, "aff_a2", 200);
  await partner(b, "aff_b1", 7_000);
  await partner(b, "aff_b2", 3_000);
});

const ready = async (id: string): Promise<ProgramRunPreview> => {
  const c = await checkProgramRun(id, post, "x");
  if (c.state !== "ready") throw new Error(JSON.stringify(c));
  return c.preview;
};
const batches = () => e.rows("SELECT program_id p, affiliate_count n, total_amount_minor t FROM payout_batches ORDER BY total_amount_minor") as J[];

describe("paying several programs", () => {
  it("creates one run per program for exactly the partners shown", async () => {
    const previews = [await ready(a), await ready(b)];
    expect(previews.map((p) => [p.affiliateIds.slice().sort(), p.totalMinor, p.waiting])).toEqual([[["aff_a1"], 5_000, 0], [["aff_b1", "aff_b2"], 10_000, 0]]);
    const out: Record<string, ProgramRunResult> = {};
    await payPrograms(previews, "run1", post, (id, r) => (out[id] = r), "x");
    expect(out[a]).toMatchObject({ state: "created", count: 1, totalMinor: 5_000 });
    expect(out[b]).toMatchObject({ state: "created", count: 2, totalMinor: 10_000 });
    expect(batches()).toEqual([{ p: a, n: 1, t: 5_000 }, { p: b, n: 2, t: 10_000 }]);
    expect(await checkProgramRun(b, post, "x")).toEqual({ state: "nobody" });
  });

  it("goes on after a program fails, and trying again pays nobody twice", async () => {
    const previews = [await ready(a), await ready(b)];
    const out: Record<string, ProgramRunResult> = {};
    const flaky: PostPayoutBatch = (body, key) => (body.programId === a ? Promise.reject(new Error("No connection")) : post(body, key));
    await payPrograms(previews, "run2", flaky, (id, r) => (out[id] = r), "x");
    expect(out[a]).toEqual({ state: "failed", message: "No connection" });
    expect(out[b]).toMatchObject({ state: "created" });
    // The answer got lost on the way, but the run exists: the same key returns it.
    const first = (out[b] as { batchId: string }).batchId;
    await payPrograms(previews, "run2", post, (id, r) => (out[id] = r), "x");
    expect(out[a]).toMatchObject({ state: "created", totalMinor: 5_000 });
    expect(out[b]).toMatchObject({ state: "created", batchId: first });
    expect(batches()).toHaveLength(2);
  });

  it("leaves a partner out who was paid or blocked after the check", async () => {
    const preview = await ready(b);
    e.sq.prepare("UPDATE affiliates SET status = 'banned_fraud' WHERE id = 'aff_b2'").run();
    const out: Record<string, ProgramRunResult> = {};
    await payPrograms([preview], "run3", post, (id, r) => (out[id] = r), "x");
    expect(out[b]).toMatchObject({ state: "created", count: 1, totalMinor: 7_000 });
  });

  it("never adds up different currencies", () => {
    expect(totalsByCurrency([{ currency: "EUR", totalMinor: 5 }, { currency: "USD", totalMinor: 10 }, { currency: "EUR", totalMinor: 7 }])).toEqual([
      { currency: "EUR", totalMinor: 12 },
      { currency: "USD", totalMinor: 10 },
    ]);
  });
});
