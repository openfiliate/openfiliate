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

it("a bonus check that fails doesn't cost the partner their email or the merchant their automations", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  let automations = 0;
  watchDb(w, async (sql) => {
    if (/FROM milestone_bonuses/.test(sql)) throw new Error("D1_ERROR: D1 DB is overloaded.");
    if (/FROM automation|FROM .*triggers/i.test(sql)) automations++;
    // The email is the slower of the two: a Worker would drop it if nobody waited.
    if (/INTO email_deliveries/.test(sql)) await new Promise((r) => setTimeout(r, 60));
  });
  expect((await sale(w, "o_1")).status).toBe(201);
  expect(rows(w, "SELECT COUNT(*) n FROM email_deliveries WHERE template = 'partner.commission_earned'")[0]!.n).toBe(1);
  expect(automations).toBeGreaterThan(0);
});

it("a webhook list that can't be read doesn't turn a saved sale into an error", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  watchDb(w, (sql) => { if (/FROM webhook_endpoints/.test(sql)) throw new Error("D1_ERROR: D1 DB is overloaded."); });
  expect((await sale(w, "o_1")).status).toBe(201);
  expect(rows(w, "SELECT COUNT(*) n FROM email_deliveries WHERE template = 'partner.commission_earned'")[0]!.n).toBe(1);
});

it("announcements and bonuses: nothing that fails after saving asks for a repeat, and a repeated key acts once", async () => {
  const w = await twoBrands({ realLedger: true });
  await w.partner(w.alpha, "ann");
  const post = (path: string, body: J, key?: string) =>
    w.raw(`https://aff.acme.io${path}`, { method: "POST", headers: { "Content-Type": "application/json", ...w.owner, ...(key ? { "Idempotency-Key": key } : {}) }, body: JSON.stringify(body) });
  const news = { programId: w.alpha, title: "News", bodyMarkdown: "Hello", sendEmailCopy: true };
  const bonus = { name: "Ten sales", metric: "conversions_count", thresholdValue: 10, bonusAmountMinor: 5000 };
  const count = (t: string) => rows(w, `SELECT COUNT(*) n FROM ${t}`)[0]!.n;
  let saved = false;
  watchDb(w, (sql) => {
    if (/INTO (partner_announcements|milestone_bonuses)/.test(sql)) saved = true;
    else if (saved && /audit_logs|FROM (partner_announcements|milestone_bonuses|affiliates)\b/.test(sql)) throw new Error("D1_ERROR: D1 DB is overloaded.");
  });
  expect((await post("/v1/announcements", news)).status).toBe(201);
  saved = false;
  const made = await post(`/v1/programs/${w.alpha}/bonuses`, bonus);
  expect([made.status, ((await made.json()) as J).data.name]).toEqual([201, "Ten sales"]);
  watchDb(w, () => void (saved = false));
  expect([count("partner_announcements"), count("milestone_bonuses")]).toEqual([1, 1]);

  for (const [path, body, table] of [["/v1/announcements", news, "partner_announcements"], [`/v1/programs/${w.alpha}/bonuses`, bonus, "milestone_bonuses"]] as const) {
    saved = false;
    expect((await post(path, body, "k1")).status).toBe(201);
    saved = false;
    const again = await post(path, body, "k1");
    expect([again.status, again.headers.get("Idempotent-Replayed"), count(table)]).toEqual([201, "true", 2]);
  }
});

it("a busy database tells a request that creates something how to repeat it safely", async () => {
  const w = await twoBrands({ realLedger: true });
  watchDb(w, (sql) => { if (/FROM programs WHERE id = \? AND org_id/.test(sql)) throw new Error("D1_ERROR: D1 DB is overloaded."); });
  const res = await w.raw(`https://aff.acme.io/v1/programs/${w.alpha}/bonuses`, { method: "POST", headers: { "Content-Type": "application/json", ...w.owner }, body: "{}" });
  const { error } = (await res.json()) as J;
  expect([res.status, error.code, error.retryable]).toEqual([503, "service_busy", true]);
  expect(error.message).toContain("same Idempotency-Key");
});
