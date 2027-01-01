/** A brand whose clicks or sales stop is told so; a quiet or new one isn't alarmed for nothing. */
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => {
  class Base { ctx: unknown; env: unknown; constructor(ctx: unknown, env: unknown) { this.ctx = ctx; this.env = env; } }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});
import { silentSince } from "../packages/api-engine/src/tracking-issues.js";
import { twoBrands } from "./helpers/two-brands.js";

const DAY = 86_400_000;
const today = Math.floor(Date.now() / DAY);

describe("silentSince", () => {
  const now = today * DAY + DAY / 2;
  const every = (gap: number, until: number, n = 1) => Array.from({ length: 60 }, (_, i) => ({ day: today - i, n })).filter((d) => today - d.day >= until && (d.day - today) % gap === 0);
  it("compares a pause with the program's own pace", () => {
    expect(silentSince(every(1, 0), now)).toBeNull();
    expect(silentSince(every(1, 3), now)).toBeNull();
    expect(silentSince(every(1, 7), now)).toBe((today - 7) * DAY);
    expect(silentSince(every(7, 14), now)).toBeNull(); // about one a week: two quiet weeks are normal
    expect(silentSince([{ day: today - 40, n: 3 }], now)).toBeNull();
    expect(silentSince([], now)).toBeNull();
  });
});

describe("the to-do list", () => {
  let w: Awaited<ReturnType<typeof twoBrands>>;
  const insert = (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    w.sq.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
  };
  const clicks = (program: string, from: number, to: number, n: number) => {
    for (let d = from; d >= to; d--)
      insert("click_daily_rollups", { org_id: "org_default", program_id: program, env_mode: "live", day_utc: new Date((today - d) * DAY).toISOString().slice(0, 10), affiliate_id: "aff_x", clicks_total: n });
  };
  beforeEach(async () => { w = await twoBrands(); });

  it("names the silent brand only, and counts it for the program switcher", async () => {
    clicks(w.alpha, 40, 8, 12);
    clicks(w.beta, 40, 0, 12);
    const alpha = (await w.call("GET", `/v1/review-queue?programId=${w.alpha}`)).json;
    expect(alpha.trackingIssues).toEqual([{ programId: w.alpha, kind: "clicks_silent", lastAt: (today - 8) * DAY }]);
    expect(alpha.totalOpen).toBe(1);
    expect((await w.call("GET", `/v1/review-queue?programId=${w.beta}`)).json.trackingIssues).toEqual([]);
    const rows = (await w.call("GET", "/v1/analytics/programs")).json.data;
    expect(rows.find((p: any) => p.programId === w.alpha).toReview).toBe(1);
    expect(rows.find((p: any) => p.programId === w.beta).toReview).toBe(0);
  });

  it("says nothing about a paused program", async () => {
    clicks(w.alpha, 40, 8, 12);
    w.sq.prepare("UPDATE programs SET status = 'paused' WHERE id = ?").run(w.alpha);
    expect((await w.call("GET", `/v1/review-queue?programId=${w.alpha}`)).json.trackingIssues).toEqual([]);
  });
});
