/** Helpers shared by commands: prompting rules, stdin, JSON bodies, program resolution. */
import fs from "node:fs";
import { CliError, EXIT, usageError } from "./output.mjs";

/** Prompts are allowed only on a real terminal, never in CI or with --no-input / --yes. */
export function canPrompt(c) {
  const { io, flags } = c;
  if (flags["no-input"] || flags.input === false) return false;
  if (io.env.CI && io.env.CI !== "0" && io.env.CI !== "false") return false;
  return Boolean(io.stdin.isTTY && io.stderr.isTTY);
}

/** Yes/no question; returns `defaultYes` when --yes is set, throws when prompting is not possible. */
export async function confirm(c, question, { defaultYes = false, flagHint = "--yes" } = {}) {
  if (c.flags.yes) return true;
  if (!canPrompt(c)) {
    throw new CliError(`Confirmation needed: ${question}`, {
      exitCode: EXIT.USAGE,
      code: "confirmation_required",
      hint: `Re-run with ${flagHint} to proceed without a prompt.`,
    });
  }
  const answer = (await c.io.prompt(`${question} ${defaultYes ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
  if (!answer) return defaultYes;
  return answer === "y" || answer === "yes";
}

/** Numbered choice on a TTY. Returns the chosen item, or null when prompting is impossible. */
export async function choose(c, question, items, label) {
  if (!items.length) return null;
  if (items.length === 1) return items[0];
  if (!canPrompt(c)) return null;
  c.io.stderr.write(`${question}\n`);
  items.forEach((it, i) => c.io.stderr.write(`  ${i + 1}) ${label(it)}\n`));
  for (let attempt = 0; attempt < 3; attempt++) {
    const raw = (await c.io.prompt(`Choose 1-${items.length}: `)).trim();
    const n = Number.parseInt(raw, 10);
    if (n >= 1 && n <= items.length) return items[n - 1];
  }
  return null;
}

export async function readStdin(io) {
  if (io.readStdin) return io.readStdin();
  const chunks = [];
  for await (const chunk of io.stdin) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/** `-d '{"a":1}'`, `-d @body.json`, or `-d -` (stdin) → parsed JSON. */
export async function readJsonArg(c, raw) {
  if (raw === undefined) return undefined;
  let text = String(raw);
  if (text === "-") text = await readStdin(c.io);
  else if (text.startsWith("@")) {
    try {
      text = fs.readFileSync(text.slice(1), "utf8");
    } catch (err) {
      throw usageError(`Could not read ${text.slice(1)}: ${err.message}`);
    }
  }
  try {
    return JSON.parse(text);
  } catch {
    throw usageError("The request body is not valid JSON", "Example: -d '{\"name\":\"Spring launch\"}' or -d @body.json");
  }
}

export function requireProgram(ctx, flags, what = "this command") {
  const id = flags.program || ctx.programId;
  if (!id) {
    throw usageError(`${what} needs a program`, "Pass --program <id>, or pick a default with `openfiliate programs use <id>` (list them with `openfiliate programs list`).");
  }
  return id;
}

export function requirePositional(args, index, name, example) {
  const v = args._[index];
  if (!v) throw usageError(`Missing <${name}>`, example ? `Example: ${example}` : undefined);
  return v;
}

export const sleep = (io, ms) => (io.sleep ? io.sleep(ms) : new Promise((r) => setTimeout(r, ms)));

export function randomSuffix() {
  return Math.random().toString(36).slice(2, 10);
}
