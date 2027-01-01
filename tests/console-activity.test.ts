/** "Recent activity" on the console's Home: one translated sentence per event, leading to what it is about. */
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { activityTime, describeActivity } from "../packages/ui/src/components/activity.js";
import { trendBucketLabel } from "../packages/ui/src/components/ConsolePrimitives.js";
import { twoBrands } from "./helpers/two-brands.js";

const LOCALES = new URL("../packages/web-app/src/locales/", import.meta.url);
const catalog = (lang: string) => JSON.parse(readFileSync(new URL(`${lang}.json`, LOCALES), "utf8")) as Record<string, Record<string, string>>;
const translator = (lang: string) => (key: string, vars: Record<string, unknown> = {}, _fallback?: string) => {
  const [ns, name] = key.split(".") as [string, string];
  const text = catalog(lang)[ns]?.[name];
  if (text === undefined) throw new Error(`${lang}: ${key} is missing`);
  return text
    .replace(/\{\{(\w+)\|([^|}]*)\|([^}]*)\}\}/g, (_, n: string, one: string, many: string) => (Number(vars[n]) === 1 ? one : many))
    .replace(/\{\{(\w+)\}\}/g, (_, n: string) => String(vars[n]));
};
const money = (minor: number, currency: string) => `${(minor / 100).toFixed(2)} ${currency}`;
const say = (e: { type: string; summary: string; payload?: any }, lang = "en") => describeActivity(e, translator(lang) as never, money);

type World = Awaited<ReturnType<typeof twoBrands>>;
let w: World;
const since = (n: number) => w.feed.slice(n);
beforeAll(async () => {
  w = await twoBrands();
});

describe("what the feed is told", () => {
  it("a partner who joins, their sale and its refund, each with what the sentence needs", async () => {
    let n = w.feed.length;
    await w.partner(w.alpha, "ada");
    expect(since(n).map((e) => e.type)).toEqual(["affiliate.joined"]);
    expect(say(since(n)[0] as never)).toEqual({ text: "ada joined as a partner", to: { section: "partners", search: { q: "ada" } }, attention: false });

    n = w.feed.length;
    const sale = await w.call("POST", "/v1/conversions", { programId: w.alpha, externalOrderId: "O-77", customerExternalId: "buyer-1", referralHandle: "ada", amountMinor: 12_000, currency: "USD" });
    w.ok(sale, "sale");
    const [sold] = since(n).filter((e) => e.type.startsWith("conversion."));
    const order = sold!.payload.conversionId as string;
    expect(say({ ...sold, type: "conversion.created" } as never)).toEqual({ text: "Sale of 120.00 USD through @ada", to: { section: "conversions", search: { order } }, attention: false });

    n = w.feed.length;
    const refund = await w.call("POST", `/v1/conversions/${order}/refund`, { refundAmountMinor: 2_000, reason: "customer", externalRefundId: "re_1" });
    w.ok(refund, "refund");
    const refunds = since(n).filter((e) => e.type === "conversion.refunded");
    expect(refunds).toHaveLength(1);
    expect(say(refunds[0] as never).text).toBe("20.00 USD refunded on order O-77");
    expect(refunds[0]!.programId).toBe(w.alpha);
  });

  it("says once that someone joined, not again when they are approved a second time", async () => {
    const id = await w.partner(w.beta, "bo");
    const n = w.feed.length;
    await w.call("POST", `/v1/affiliates/${id}/approve`, {});
    expect(since(n).filter((e) => e.type === "affiliate.joined")).toEqual([]);
  });
});

describe("how it reads", () => {
  const events = [
    { type: "click.recorded", payload: { referralHandle: "ada" } },
    { type: "click.recorded", payload: { referralHandle: "ada", couponCode: "ADA10" } },
    { type: "coupon.redeemed", payload: { code: "ADA10" } },
    { type: "customer.trial_started", payload: { displayName: "Ada" } },
    { type: "conversion.created", payload: { conversionId: "c", referralHandle: "ada", amountMinor: 100, currency: "EUR" } },
    { type: "conversion.flagged", payload: { conversionId: "c", referralHandle: "ada", amountMinor: 100, currency: "EUR" } },
    { type: "conversion.refunded", payload: { conversionId: "c", orderId: "O", amountMinor: 100, currency: "EUR" } },
    { type: "conversion.reinstated", payload: { conversionId: "c", orderId: "O", amountMinor: 100, currency: "EUR" } },
    { type: "commission.manual_granted", payload: { referralHandle: "ada", amountMinor: 100, currency: "EUR" } },
    { type: "affiliate.applied", payload: { displayName: "Ada", referralHandle: "ada" } },
    { type: "affiliate.joined", payload: { displayName: "Ada", referralHandle: "ada" } },
    { type: "affiliate.left", payload: { referralHandle: "ada" } },
    { type: "affiliate.left", payload: { referralHandle: null } },
    { type: "campaign.application_resubmitted", payload: { referralHandle: "ada" } },
    { type: "creator.deliverable_approved", payload: { referralHandle: "ada" } },
    { type: "creator.deliverable_rejected", payload: { referralHandle: "ada" } },
    { type: "creator.deliverable_revision_requested", payload: { referralHandle: "ada" } },
    { type: "deal.registered", payload: { referralHandle: "ada", companyName: "Acme" } },
    { type: "payout.withdrawal_requested", payload: { referralHandle: "ada", amountMinor: 100, currency: "EUR" } },
    { type: "payout.completed", payload: { affiliateCount: 2 } },
    { type: "payout.item_failed", payload: { amountMinor: 100, currency: "EUR" } },
  ];
  const languages = readdirSync(LOCALES).filter((f) => f.endsWith(".json") && f !== "config.json").map((f) => f.slice(0, -5));

  it.each(languages)("every event in %s, with nothing left unfilled", (lang) => {
    for (const e of events) {
      const { text } = say({ ...e, summary: "SERVER TEXT" }, lang);
      expect(text, e.type).not.toMatch(/SERVER TEXT|\{\{|undefined|null/);
      if (lang !== "en") expect(text, `${e.type} isn't translated`).not.toBe(say({ ...e, summary: "x" }).text);
    }
  });

  it("falls back to the stored line for an event without its facts, or of an unknown kind", () => {
    expect(say({ type: "conversion.created", summary: "WEB initial $95.00 (@maya)", payload: { conversionId: "c" } }).text).toBe("WEB initial $95.00 (@maya)");
    expect(say({ type: "domain.active", summary: "go.acme.io is live" })).toEqual({ text: "go.acme.io is live", to: null, attention: false });
  });

  it("shows the date only for an event from another day", () => {
    const now = new Date(2027, 0, 2, 9, 0).getTime();
    expect(activityTime(new Date(2027, 0, 2, 8, 5).getTime(), "en-GB", now)).toBe("08:05");
    expect(activityTime(new Date(2027, 0, 1, 23, 59).getTime(), "en-GB", now)).toMatch(/1 Jan.*23:59/);
  });
});

describe("dates on the trend chart", () => {
  const point = (iso: string, label = iso) => ({ bucketStartMs: Date.parse(`${iso.length === 7 ? `${iso}-01` : iso}T00:00:00Z`), label, clicks: 0, conversions: 0, revenueMinor: 0, commissionsMinor: 0 });
  it("are written in the reader's language, a week with both ends", () => {
    const days = [point("2026-12-02"), point("2026-12-03")];
    expect(trendBucketLabel(days, 0, "de")).toBe("2. Dez.");
    expect(trendBucketLabel(days, 1, "en", true)).toBe("Dec 3, 2026");
    const weeks = [point("2026-12-21"), point("2026-12-28")];
    expect(trendBucketLabel(weeks, 1, "en", true)).toBe("Dec 28, 2026 – Jan 3, 2027");
    expect(trendBucketLabel([point("2026-12"), point("2027-01")], 1, "en")).toBe("Jan 2027");
  });
});
