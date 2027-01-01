/**
 * A workspace can run one program per brand. A request that names none is placed by evidence (its site, the
 * connection it came through, or there being only one program) and never by which program is the newest.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { applyDataPlaneSchema, pickProgram, programForSite, programPickProblem, siteHost } from "../packages/db/src/index.js";
import { createMemoryD1 } from "./helpers/access-matrix.js";

let db: D1Database;
const add = (id: string, o: { org?: string; site?: string; status?: string; created?: number; updated?: number } = {}) =>
  db
    .prepare("INSERT INTO programs (id, org_id, name, slug, currency, primary_landing_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'USD', ?, ?, ?, ?)")
    .bind(id, o.org ?? "org", `Brand ${id}`, id, o.site ?? `https://${id}.com`, o.status ?? "active", o.created ?? 100, o.updated ?? o.created ?? 100)
    .run();
const picked = async (evidence?: Parameters<typeof pickProgram>[2], org = "org") => {
  const r = await pickProgram(db, org, evidence);
  return r.program ? `${r.program.id}:${r.via}` : r.reason;
};

beforeEach(async () => {
  db = createMemoryD1().db;
  await applyDataPlaneSchema(db);
});

describe("pickProgram", () => {
  it("uses the only program, and says so when there is none", async () => {
    expect(await picked()).toBe("program_not_found");
    await add("a");
    await add("other", { org: "org2" });
    expect(await picked()).toBe("a:only");
    expect(await picked({ site: "https://other.com" })).toBe("a:only");
  });

  it("asks for a program instead of taking the newest one", async () => {
    await add("a", { created: 100 });
    await add("b", { created: 200 });
    expect(await picked()).toBe("program_required");
    expect(await picked({ site: "https://elsewhere.com" })).toBe("program_required");
  });

  it("goes by the site the request came from", async () => {
    await add("a", { site: "https://www.acme.com/" });
    await add("b", { site: "https://shop.acme.com/welcome" });
    await add("c", { site: "https://beta.io" });
    expect(await picked({ site: "https://acme.com/pricing?ref=x" })).toBe("a:site");
    expect(await picked({ site: "https://shop.acme.com" })).toBe("b:site");
    expect(await picked({ site: "blog.acme.com" })).toBe("a:site");
    expect(await picked({ site: "https://notacme.com" })).toBe("program_required");
  });

  it("two programs on one site can't be told apart by it, unless one is paused", async () => {
    await add("a", { site: "https://acme.com/us" });
    await add("b", { site: "https://acme.com/eu" });
    await add("c");
    expect(await picked({ site: "https://acme.com" })).toBe("program_required");
    await db.prepare("UPDATE programs SET status = 'paused' WHERE id = 'a'").run();
    expect(await picked({ site: "https://acme.com" })).toBe("b:site");
  });

  it("a connection made without a program keeps the program it was made for when a second brand is added", async () => {
    await add("a", { created: 100 });
    await add("b", { created: 300 });
    expect(await picked({ connectedAt: 200 })).toBe("a:connection");
    expect(await picked({ connectedAt: 50 })).toBe("a:connection"); // connected during onboarding, before the first program
    expect(await picked({ connectedAt: 400 })).toBe("program_required"); // both were running
  });

  it("a replaced program doesn't hold on to its connections", async () => {
    await add("old", { created: 100, updated: 500, status: "archived" });
    await add("new", { created: 300 });
    expect(await picked({ connectedAt: 200 })).toBe("new:only");
    await add("second", { created: 600 });
    expect(await picked({ connectedAt: 200 })).toBe("program_required");
    expect(await picked({ connectedAt: 550 })).toBe("new:connection"); // `old` was archived by then
  });

  it("names the programs only to callers who may read them", async () => {
    await add("a");
    await add("b");
    const pick = await pickProgram(db, "org");
    if (pick.program) throw new Error("expected no program");
    expect(programPickProblem(pick)).toEqual({ status: 400, error: { code: "program_required", message: expect.stringContaining("programId") } });
    expect(programPickProblem(pick, { listChoices: true }).error.programs).toEqual([{ id: "a", name: "Brand a" }, { id: "b", name: "Brand b" }]);
  });
});

describe("site matching", () => {
  it("reads hosts from URLs, origins and bare domains", () => {
    expect(["https://www.Acme.com/x", "acme.com", "http://acme.com:8080", "", null, "not a url at all"].map(siteHost)).toEqual(["acme.com", "acme.com", "acme.com", "", "", ""]);
  });
  it("never matches a program without a site", () => {
    expect(programForSite([{ primary_landing_url: "" }, { primary_landing_url: null }], "https://acme.com")).toBeNull();
  });
});
