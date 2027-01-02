/** A sale is answered once it is safely recorded: the partner's email and the console's live feed come after. */
import { expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { twoBrands, type J } from "./helpers/two-brands.js";

const sale = (w: Awaited<ReturnType<typeof twoBrands>>, order: string) =>
  w.call("POST", "/v1/conversions", { programId: w.alpha, externalOrderId: order, customerExternalId: `cus_${order}`, referralHandle: "ann", currency: "USD", amountMinor: 10_000 });
const rows = (w: Awaited<ReturnType<typeof twoBrands>>, sql: string) => w.sq.prepare(sql).all() as J[];

it("a live feed that never answers doesn't hold the sale up, and one that fails doesn't undo it", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  let release!: () => void;
  const stuck = new Promise<void>((r) => (release = r));
  const live = (w.env as J).LIVE_DO;
  live.getByName = () => ({ broadcastEvent: () => stuck, publishStreamEvent: async () => {} });
  const path = `https://aff.acme.io/v1/conversions`;
  const answered = w.raw(path, { method: "POST", headers: { "Content-Type": "application/json", ...w.owner }, body: JSON.stringify({ programId: w.alpha, externalOrderId: "o_1", customerExternalId: "c_1", referralHandle: "ann", currency: "USD", amountMinor: 10_000 }) });
  const res = await Promise.race([answered, new Promise<null>((r) => setTimeout(() => r(null), 3000))]);
  expect(res?.status).toBe(201);
  // What the merchant relies on is there already: the order, the commission and its ledger entry.
  expect(rows(w, "SELECT status FROM commissions")).toHaveLength(1);
  expect(rows(w, "SELECT COUNT(*) n FROM ledger_entries_projection")[0]!.n).toBe(2);
  release();

  live.getByName = () => ({ broadcastEvent: async () => { throw new Error("unreachable"); }, publishStreamEvent: async () => {} });
  const second = await sale(w, "o_2");
  expect([second.status, second.json.attributed]).toEqual([201, true]);
});

it("the partner still gets one email per sale, and only the first is a first sale", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  await sale(w, "o_1");
  await sale(w, "o_2");
  const mails = rows(w, "SELECT subject FROM email_deliveries WHERE template = 'partner.commission_earned' ORDER BY created_at, rowid");
  expect(mails).toHaveLength(2);
  expect(mails[0]!.subject).not.toBe(mails[1]!.subject);
});
