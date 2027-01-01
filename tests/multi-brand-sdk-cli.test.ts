/** The `openfiliate` CLI in a workspace with several brands: it says which program it acts on and asks instead of guessing. HTTP is mocked. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { run } from "../cli/openfiliate/src/cli.mjs";

const API = "https://app.openfiliate.com";
const SK = "of_sk_test_clitestsecretkey000000000001";
const KEYS: Record<string, string> = { prg_a: "of_pk_test_alpha0000000000000000000001", prg_b: "of_pk_test_beta00000000000000000000001" };
const PROGRAMS = [
  { id: "prg_a", name: "Alpha", slug: "alpha", status: "active", currency: "USD" },
  { id: "prg_b", name: "Beta", slug: "beta", status: "active", currency: "EUR" },
];

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "of-cli-brands-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function cli(args: string[], opts: { files?: Record<string, string>; defaultProgram?: string; env?: Record<string, string>; answers?: string[]; whoami?: Record<string, unknown> } = {}) {
  const config = path.join(tmp, "config");
  fs.mkdirSync(config, { recursive: true });
  const profile = { apiUrl: API, mode: "test", auth: { type: "api_key", key: SK }, ...(opts.defaultProgram ? { programId: opts.defaultProgram } : {}) };
  fs.writeFileSync(path.join(config, "config.json"), JSON.stringify({ version: 1, currentProfile: "default", profiles: { default: profile } }), { mode: 0o600 });
  const cwd = fs.mkdtempSync(path.join(tmp, "project-"));
  for (const [f, text] of Object.entries(opts.files ?? {})) fs.writeFileSync(path.join(cwd, f), text);
  const out = { stdout: "", stderr: "" };
  const calls: Array<{ method: string; path: string; query: URLSearchParams; body: any }> = [];
  const tty = Boolean(opts.answers);
  const io = {
    env: { OPENFILIATE_CONFIG_DIR: config, NO_COLOR: "1", ...opts.env } as Record<string, string>,
    stdout: { isTTY: tty, write: (s: string) => ((out.stdout += s), true) },
    stderr: { isTTY: tty, write: (s: string) => ((out.stderr += s), true) },
    stdin: { isTTY: tty },
    readStdin: async () => "",
    cwd,
    homedir: path.join(tmp, "home"),
    platform: process.platform,
    now: () => Date.now(),
    sleep: async () => {},
    aborted: () => false,
    prompt: async () => opts.answers?.shift() ?? "",
    openBrowser: async () => false,
    fetch: async (input: string | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = (init.method ?? "GET").toUpperCase();
      calls.push({ method, path: url.pathname, query: url.searchParams, body: typeof init.body === "string" && init.body ? JSON.parse(init.body) : null });
      if (url.pathname === "/v1/programs") return json({ data: PROGRAMS });
      if (url.pathname === "/v1/publishable-key") {
        const id = url.searchParams.get("programId");
        return id ? json({ data: KEYS[id] ? { publishableKey: KEYS[id], programId: id, envMode: "test" } : null }) : json({ error: { code: "program_required", message: "This workspace runs several programs." } }, 400);
      }
      if (url.pathname === "/v1/whoami") return json({ object: "whoami", org: { id: "org_1" }, mode: "test", credential: { type: "secret_key", programId: null }, programs: PROGRAMS, defaultProgramId: null, publishableKey: null, ...opts.whoami });
      if (url.pathname === "/v1/webhooks") return method === "POST" ? json({ data: { id: "whk_1", url: "https://x.example/hook" } }, 201) : json({ data: [] });
      if (url.pathname === "/v1/setup-status") return json({ data: { steps: [] } });
      throw new Error(`unexpected fetch ${method} ${url}`);
    },
  };
  const code = await run(args, io as never);
  return { code, calls, cwd, ...out, text: out.stdout + out.stderr };
}
const html = { "index.html": "<html></html>" };
const express = { "package.json": JSON.stringify({ dependencies: { express: "5" } }) };
const INIT = ["init", "--json", "--no-agents-md", "--no-create-key"];

describe("init", () => {
  it("lists the programs when none is chosen, and never fetches a key for one of them", async () => {
    const r = await cli(INIT, { files: html });
    expect(r.code).toBe(2);
    expect(r.text).toContain("--program prg_a");
    expect(r.text).toContain("Beta");
    expect(r.text).not.toContain("of_pk_");
    expect(r.calls.some((c) => c.path === "/v1/publishable-key")).toBe(false);
  });

  it("names the program it used, and refuses one the workspace doesn't have", async () => {
    const r = await cli([...INIT, "--program", "prg_b"], { files: html, defaultProgram: "prg_a" });
    expect(r.code).toBe(0);
    const plan = JSON.parse(r.stdout);
    expect(plan).toMatchObject({ programId: "prg_b", program: { id: "prg_b", name: "Beta" } });
    expect(plan.files[0].code).toContain(KEYS.prg_b);
    // The profile's default is another brand, so the commands it suggests name this one.
    expect(plan.nextSteps.join("\n")).toContain("openfiliate test conversion --program prg_b");

    const unknown = await cli([...INIT, "--program", "prg_typo"], { files: html });
    expect(unknown.code).toBe(2);
    expect(unknown.text).toContain("prg_typo");
  });

  it("the project's own env file goes before the profile's default", async () => {
    const r = await cli(INIT, { files: { ...express, ".env": "OPENFILIATE_PROGRAM_ID=prg_b\n" }, defaultProgram: "prg_a" });
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).program.id).toBe("prg_b");
    expect(r.calls.find((c) => c.path === "/v1/publishable-key")!.query.get("programId")).toBe("prg_b");

    const moved = await cli([...INIT, "--program", "prg_a"], { files: { ...express, ".env": "OPENFILIATE_PROGRAM_ID=prg_b\n" } });
    expect(moved.stderr).toContain("is set up for program prg_b");
  });

  it("asks on a terminal", async () => {
    const r = await cli(["init", "--no-agents-md", "--no-create-key"], { files: html, answers: ["2", "n"] });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Program: Beta (prg_b)");
  });
});

describe("other commands", () => {
  it("whoami names the chosen program with its own key, and no program when none is chosen", async () => {
    const chosen = JSON.parse((await cli(["whoami", "--json"], { defaultProgram: "prg_b" })).stdout);
    expect(chosen).toMatchObject({ programId: "prg_b", programName: "Beta", publishableKey: KEYS.prg_b, programCount: 2 });
    // An older server still answers with its oldest program and that program's key.
    const none = JSON.parse((await cli(["whoami", "--json"], { whoami: { defaultProgramId: "prg_a", publishableKey: KEYS.prg_a } })).stdout);
    expect(none).toMatchObject({ programId: null, publishableKey: null });
    expect((await cli(["whoami"])).stdout).toContain("none chosen");
  });

  it("webhooks create says whose events the endpoint gets", async () => {
    const url = ["--url", "https://x.example/hook"];
    const one = await cli(["webhooks", "create", ...url], { defaultProgram: "prg_b" });
    expect(one.calls.find((c) => c.method === "POST")!.body.programId).toBe("prg_b");
    expect(one.text).toContain("events of program prg_b");
    const all = await cli(["webhooks", "create", "--all-programs", ...url], { defaultProgram: "prg_b" });
    expect(all.calls.find((c) => c.method === "POST")!.body).not.toHaveProperty("programId");
    expect(all.text).toContain("events of all programs");
  });

  it("test conversion and doctor stop or warn instead of using another brand", async () => {
    const wrong = await cli(["test", "conversion", "--program", "prg_typo"]);
    expect(wrong.code).toBe(2);
    expect(wrong.text).toContain("prg_typo was not found");
    expect(wrong.calls.some((c) => c.method === "POST")).toBe(false);
    const none = await cli(["test", "conversion"]);
    expect(none.text).toContain("--program prg_b");

    const doctor = await cli(["doctor", "--json"], { files: { ...express, ".env": "OPENFILIATE_PROGRAM_ID=prg_b\n" }, defaultProgram: "prg_a" });
    const checks = JSON.parse(doctor.stdout).checks as Array<{ name: string; status: string; detail: string }>;
    expect(checks.find((c) => c.name === "Program")!.detail).toContain("Alpha");
    expect(checks.find((c) => c.name === "Project program")).toMatchObject({ status: "warn", detail: expect.stringContaining("Beta (prg_b)") });
    const unsure = await cli(["doctor", "--json"], { files: html });
    expect(unsure.calls.some((c) => c.path === "/v1/publishable-key")).toBe(false);
  });
});
