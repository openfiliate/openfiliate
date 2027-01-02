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

/** Runs `before(sql)` ahead of each statement the app sends to the database. */
function watchDb(w: Awaited<ReturnType<typeof twoBrands>>, before: (sql: string) => Promise<void> | void) {
  const db = (w.env as J).DB;
  const prepare = db.prepare.bind(db);
  const wrap = (sql: string, s: J): J => ({
    ...s,
    bind: (...a: unknown[]) => wrap(sql, s.bind(...a)),
    first: async (...a: unknown[]) => (await before(sql), s.first(...a)),
    all: async () => (await before(sql), s.all()),
    run: async () => (await before(sql), s.run()),
  });
  db.prepare = (sql: string) => wrap(sql, prepare(sql));
  const batch = db.batch.bind(db);
  db.batch = (list: J[]) => batch(list);
}

it("the sale's webhook has gone out before bonuses are looked at", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  const order: string[] = [];
  (w.env as J).EVENTS_QUEUE = {
    send: async (m: J) => {
      await new Promise((r) => setTimeout(r, 30));
      order.push(m.eventType);
    },
  };
  watchDb(w, (sql) => void (/FROM milestone_bonuses/.test(sql) && order.push("bonuses")));
  expect((await sale(w, "o_1")).status).toBe(201);
  expect(order.slice(0, 2)).toEqual(["conversion.created", "bonuses"]);
});

it("a ledger that fails doesn't cut off the customer's journey, and the retry completes nothing twice", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  const env = w.env as J;
  const ledger = env.LEDGER_DO;
  const failing = (name: string) => new Proxy(ledger.getByName(name), { get: (t, k) => (k === "postTransaction" ? async () => { throw new Error("ledger unreachable"); } : Reflect.get(t, k)) });
  env.LEDGER_DO = { ...ledger, get: failing, getByName: failing };
  // The journey is the slower of the two: a Worker would drop it if nobody waited.
  watchDb(w, (sql) => (/INTO customer_paths/.test(sql) ? new Promise((r) => setTimeout(r, 60)) : undefined));
  expect((await sale(w, "o_1")).status).toBeGreaterThanOrEqual(500);
  expect(rows(w, "SELECT COUNT(*) n FROM customer_paths")[0]!.n).toBe(1);
  env.LEDGER_DO = ledger;
  const again = await sale(w, "o_1");
  expect(again.json.duplicate ?? again.json.data?.duplicate).toBe(true);
  expect([rows(w, "SELECT COUNT(*) n FROM commissions")[0]!.n, rows(w, "SELECT COUNT(*) n FROM conversions")[0]!.n]).toEqual([1, 1]);
});
