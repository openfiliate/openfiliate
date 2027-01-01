#!/usr/bin/env node
/**
 * openfiliate — the OpenFiliate developer CLI (npm package @openfiliate/cli).
 *
 * `run(argv, io)` is the whole program: every side effect (stdout/stderr, env, fetch, files under
 * the config dir, the browser, prompts, time) goes through `io`, so tests can drive it directly.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { parseArgs } from "./args.mjs";
import { api } from "./commands/api.mjs";
import { login, logout, mode, profiles, whoami, workspaces } from "./commands/auth.mjs";
import { docs } from "./commands/docs.mjs";
import { doctor, testCommand } from "./commands/doctor.mjs";
import { init } from "./commands/init.mjs";
import { mcp } from "./commands/mcp.mjs";
import { completion, open, update } from "./commands/misc.mjs";
import { findResource, logs, resourceCommand } from "./commands/resources.mjs";
import { sandbox } from "./commands/sandbox.mjs";
import { skills } from "./commands/skills.mjs";
import { webhooks } from "./commands/webhooks.mjs";
import { commandHelp, helpJson, MAIN_HELP } from "./help.mjs";
import { EXIT, makeOutput, reportError, usageError } from "./output.mjs";
import { VERSION } from "./version.mjs";

export const COMMANDS = {
  login,
  logout,
  whoami,
  profiles,
  profile: profiles,
  workspaces,
  workspace: workspaces,
  mode,
  init,
  sandbox,
  api,
  test: testCommand,
  doctor,
  mcp,
  skills,
  skill: skills,
  webhooks,
  webhook: webhooks,
  logs,
  log: logs,
  docs,
  open,
  completion,
  update,
};

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

function suggest(name) {
  const all = [...Object.keys(COMMANDS), "programs", "partners", "links", "conversions", "commissions", "payouts", "coupons", "customers", "keys"];
  let best = null;
  for (const n of all) {
    const d = levenshtein(name, n);
    if (d <= Math.max(1, Math.floor(name.length / 3)) && (!best || d < best.d)) best = { n, d };
  }
  return best ? best.n : null;
}

/** Default I/O bound to the real process. */
export function processIo() {
  let aborted = false;
  let loopAware = false;
  let wake = null;
  let activePrompt = null;
  // Long-running commands (listen, tail) stop cleanly on the first Ctrl+C: loops check aborted(),
  // and open requests (the live event stream) are cancelled through abortSignal().
  const abortController = new AbortController();
  process.on("SIGINT", () => {
    if (loopAware && !aborted) {
      aborted = true;
      abortController.abort();
      if (wake) wake();
      return;
    }
    process.stderr.write("\n");
    process.exit(EXIT.CANCELLED);
  });
  return {
    argv: process.argv.slice(2),
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    stdin: process.stdin,
    cwd: process.cwd(),
    homedir: os.homedir(),
    platform: process.platform,
    fetch: (...a) => globalThis.fetch(...a),
    now: () => Date.now(),
    aborted: () => {
      loopAware = true;
      return aborted;
    },
    abortSignal: () => {
      loopAware = true;
      return abortController.signal;
    },
    sleep: (ms) =>
      new Promise((resolve) => {
        const t = setTimeout(() => {
          wake = null;
          resolve();
        }, ms);
        wake = () => {
          clearTimeout(t);
          wake = null;
          resolve();
        };
      }),
    prompt: (question) =>
      new Promise((resolve) => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stderr, terminal: true });
        activePrompt = rl;
        let answered = false;
        rl.question(question, (answer) => {
          answered = true;
          rl.close();
          activePrompt = null;
          resolve(answer);
        });
        rl.on("close", () => {
          if (!answered) resolve("");
        });
      }),
    cancelPrompt: () => {
      if (activePrompt) {
        activePrompt.close();
        activePrompt = null;
      }
    },
    openBrowser: (url) =>
      new Promise((resolve) => {
        if (!/^https?:\/\//i.test(url)) return resolve(false);
        let cmd;
        let args;
        if (process.platform === "darwin") [cmd, args] = ["open", [url]];
        else if (process.platform === "win32") [cmd, args] = ["rundll32", ["url.dll,FileProtocolHandler", url]];
        else {
          if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY && !process.env.BROWSER) return resolve(false);
          [cmd, args] = [process.env.BROWSER || "xdg-open", [url]];
        }
        try {
          const child = spawn(cmd, args, { stdio: "ignore", detached: true });
          child.once("error", () => resolve(false));
          child.once("spawn", () => {
            child.unref();
            resolve(true);
          });
        } catch {
          resolve(false);
        }
      }),
  };
}

/**
 * Runs one CLI invocation and returns the exit code.
 * @param {string[]} argv
 * @param {Partial<ReturnType<typeof processIo>>} io
 */
export async function run(argv, io) {
  let args;
  let json = argv.includes("--json");
  try {
    args = parseArgs(argv);
  } catch (err) {
    return reportError(io, err, { json });
  }
  const { flags } = args;
  json = Boolean(flags.json);
  if (flags.debug) io.env = { ...io.env, OPENFILIATE_DEBUG: "1" };
  const out = makeOutput(io, { json, quiet: flags.quiet });
  const name = args._[0];

  if (flags.version && !name) {
    if (json) out.printJson({ version: VERSION });
    else out.data(VERSION);
    return EXIT.OK;
  }
  if (!name || name === "help") {
    const topic = name === "help" ? args._[1] : null;
    if (json) {
      const data = helpJson(topic ? findResource(topic)?.key || topic : null, VERSION);
      if (!data) return reportError(io, usageError(`No help for "${topic}"`, "Run `openfiliate --help --json`."), { json });
      out.printJson(data);
      return EXIT.OK;
    }
    const text = topic ? commandHelp(findResource(topic)?.key || topic) : MAIN_HELP;
    if (!text) return reportError(io, usageError(`No help for "${topic}"`, "Run `openfiliate --help`."), { json });
    out.data(text);
    return EXIT.OK;
  }
  if (name === "version") {
    if (json) out.printJson({ version: VERSION });
    else out.data(VERSION);
    return EXIT.OK;
  }
  const resource = findResource(name);
  const key = resource ? resource.key : name;
  if (flags.help) {
    if (json && helpJson(key, VERSION)) {
      out.printJson(helpJson(key, VERSION));
      return EXIT.OK;
    }
    const text = commandHelp(key);
    if (text) {
      out.data(text);
      return EXIT.OK;
    }
  }
  const handler = resource ? (c) => resourceCommand(c, resource.key) : COMMANDS[name];
  if (!handler) {
    const s = suggest(name);
    return reportError(io, usageError(`Unknown command "${name}"`, s ? `Did you mean \`openfiliate ${s}\`? Run \`openfiliate --help\` for all commands.` : "Run `openfiliate --help` for all commands."), { json });
  }
  const c = { io, args, flags, out };
  try {
    const code = await handler(c);
    return typeof code === "number" ? code : EXIT.OK;
  } catch (err) {
    return reportError(io, err, { json });
  }
}

function isMain() {
  try {
    return process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (maj < 18 || (maj === 18 && min < 17)) {
    process.stderr.write(`openfiliate needs Node.js 18.17 or newer (you have ${process.version}).\n`);
    process.exit(EXIT.ERROR);
  }
  const io = processIo();
  run(io.argv, io).then(
    (code) => {
      process.exitCode = code;
      // Let stdout drain, then exit even if a keep-alive socket is still open.
      process.stdout.write("", () => process.exit(code));
    },
    (err) => {
      process.stderr.write(`${err && err.stack ? err.stack : err}\n`);
      process.exit(EXIT.ERROR);
    },
  );
}
