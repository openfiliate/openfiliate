/**
 * `openfiliate init`: detect the framework (and payment provider), pick the program, show the exact
 * snippets and env vars, then (with `--yes` or after confirmation) write test keys to the env file
 * and the OpenFiliate block to AGENTS.md; `--write` adds helper files. Never overwrites a file or an
 * existing env value without asking.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DOCS_URL, loadConfig, resolveContext, trackingUrl, updateProfile } from "../config.mjs";
import { canPrompt, confirm } from "../common.mjs";
import { request, rowsOf } from "../http.mjs";
import {
  clientSnippet,
  detectFrameworks,
  detectPaymentProviders,
  envPlan,
  FRAMEWORKS,
  parseEnvFile,
  readAgentsTemplate,
  renderAgentsBlock,
  envLoadingHint,
  saleFunction,
  serverFiles,
  serverRenderedSnippet,
  upsertAgentsBlock,
  claudeMdImportsAgents,
  addAgentsImport,
  webhookPath,
} from "../frameworks.mjs";
import { EXIT, maskSecret, usageError } from "../output.mjs";
import { pickProgram, programChoices } from "./auth.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const PENDING_KEY = "(a new test secret key, created when the file is written)";

/** One .gitignore line as a RegExp over a slash-separated relative path (simple glob subset). */
function gitignoreLineRegex(line) {
  let p = line.replace(/^\*\*\//, ""); // `**/x` matches x at any depth
  const anchored = p.startsWith("/") || p.slice(0, -1).includes("/");
  p = p.replace(/^\//, "");
  if (p.endsWith("/")) return null; // directory-only pattern
  const body = p
    .split("")
    .map((ch) => (ch === "*" ? "[^/]*" : ch === "?" ? "[^/]" : /[\\^$.|+(){}[\]]/.test(ch) ? `\\${ch}` : ch))
    .join("")
    .replace(/\[\^\/\]\*\[\^\/\]\*/g, ".*"); // `**`
  return new RegExp(anchored ? `^${body}$` : `(^|/)${body}$`);
}

/**
 * Whether `envFile` (relative to `dir`) is git-ignored: `git check-ignore` when the directory is a
 * git work tree, otherwise the project's .gitignore patterns. A missing .gitignore is not covered.
 */
export function gitignoreCovers(dir, envFile) {
  const rel = envFile.split(path.sep).join("/").replace(/^\.\//, "");
  try {
    const r = spawnSync("git", ["check-ignore", "-q", "--", rel], { cwd: dir, stdio: "ignore", timeout: 5000 });
    if (r.status === 0) return true;
    if (r.status === 1) return false;
  } catch {
    // git not available: fall back to the pattern check
  }
  let text;
  try {
    text = fs.readFileSync(path.join(dir, ".gitignore"), "utf8");
  } catch {
    return false;
  }
  let ignored = false;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (!l || l.startsWith("#")) continue;
    const negate = l.startsWith("!");
    const re = gitignoreLineRegex(negate ? l.slice(1) : l);
    if (re && re.test(rel)) ignored = !negate;
  }
  return ignored;
}

function addToGitignore(dir, envFile) {
  const file = path.join(dir, ".gitignore");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    text = "";
  }
  const entry = `/${envFile.split(path.sep).join("/").replace(/^\.\//, "")}`;
  fs.writeFileSync(file, `${text}${text && !text.endsWith("\n") ? "\n" : ""}${entry}\n`);
}

const isReal = (v) => typeof v === "string" && v.trim() !== "" && !/REPLACE_ME/.test(v);

export async function init(c) {
  const { io, flags, out } = c;
  const dir = path.resolve(io.cwd, flags.dir || ".");
  if (!fs.existsSync(dir)) throw usageError(`Directory not found: ${dir}`);
  const detected = detectFrameworks(dir);
  const primaryId = flags.framework ? String(flags.framework) : detected[0] && detected[0].id;
  if (flags.framework && !FRAMEWORKS[primaryId]) {
    throw usageError(`Unknown framework "${primaryId}"`, `Use one of: ${Object.keys(FRAMEWORKS).join(", ")}`);
  }
  if (!primaryId) {
    throw usageError(`Could not detect a framework in ${dir}`, `Pass --framework <${Object.keys(FRAMEWORKS).join("|")}>`);
  }
  const clientFw = FRAMEWORKS[primaryId].client ? primaryId : (detected.find((d) => FRAMEWORKS[d.id].client) || {}).id;
  const serverFw = FRAMEWORKS[primaryId].lang ? primaryId : (detected.find((d) => FRAMEWORKS[d.id].lang) || {}).id;
  const providers = detectPaymentProviders(dir);

  // Account details (optional): program and publishable key from the signed-in profile.
  let ctx = null;
  try {
    ctx = resolveContext(io, flags);
  } catch {
    ctx = null;
  }
  const signedIn = Boolean(ctx && ctx.auth);
  const apiUrl = ctx ? ctx.apiUrl : "https://app.openfiliate.com";
  const isCloud = ctx ? ctx.isCloud : true;

  const envFw = serverFw || clientFw || primaryId;
  const envFileName = flags["env-file"] || FRAMEWORKS[envFw].envFile || ".env";
  const envPath = path.resolve(dir, envFileName);
  let existingEnv = {};
  try {
    existingEnv = parseEnvFile(fs.readFileSync(envPath, "utf8"));
  } catch {
    existingEnv = {};
  }

  // One workspace can run a program per website. This project's own file says which is its own, so it goes before
  // the profile's default, which may be another website's.
  const projectProgram = isReal(existingEnv.OPENFILIATE_PROGRAM_ID) ? existingEnv.OPENFILIATE_PROGRAM_ID.trim() : null;
  const asked = flags.program || (io.env.OPENFILIATE_PROGRAM_ID || "").trim() || null;
  let programId = asked || projectProgram || (ctx && ctx.programId) || null;
  let program = null;
  let publishableKey = null;
  if (signedIn) {
    let programs = null; // null: they could not be read
    try {
      programs = rowsOf((await request(io, ctx, "GET", "/v1/programs")).body);
    } catch {
      programs = null;
    }
    if (programId) {
      program = (programs || []).find((p) => p.id === programId || p.slug === programId) || null;
      if (programs && programs.length && !program) {
        throw usageError(
          `Program ${programId}${asked ? "" : projectProgram ? ` (from ${envFileName})` : " (the profile's default)"} is not in the workspace you are signed in to`,
          `${programChoices(programs.filter((p) => p.status !== "archived"))}\nOr sign in to its workspace: openfiliate workspaces`,
        );
      }
      if (program) programId = program.id;
    } else {
      const active = (programs || []).filter((p) => p.status !== "archived");
      program = active.length > 1 && !canPrompt(c) ? null : await pickProgram(c, ctx, { known: programs });
      // Never another website's key: say which programs there are.
      if (!program && active.length > 1) throw usageError("Which program is this project for?", programChoices(active));
      if (program) {
        programId = program.id;
        if (ctx.stored) updateProfile(io, ctx.profile, { programId });
      }
    }
    if (projectProgram && programId !== projectProgram) {
      out.warn(`${envFileName} is set up for program ${projectProgram}, and existing values are kept. To move this project to ${programId}, remove its OPENFILIATE lines there and run init again.`);
    }
  }
  if (signedIn) {
    try {
      const pk = (await request(io, ctx, "GET", "/v1/publishable-key", { query: { programId } })).body;
      publishableKey = pk && pk.data && pk.data.publishableKey ? pk.data.publishableKey : null;
      if (!publishableKey && ctx.stored && ctx.stored.publishableKey) publishableKey = ctx.stored.publishableKey; // a sandbox's key
      if (!publishableKey) out.warn(`No ${ctx.mode} publishable key yet. Create one: openfiliate keys create --key-type publishable${programId ? ` --program ${programId}` : ""}`);
    } catch (err) {
      out.warn(`Could not read your publishable key (${err.message}). Placeholders are used.`);
    }
  } else if (ctx && ctx.authBlockedBy) {
    out.warn(`This profile is signed in to ${ctx.authBlockedBy}, not ${new URL(apiUrl).origin}: placeholders are shown. Run \`openfiliate login --url ${new URL(apiUrl).origin}\` (or set OPENFILIATE_API_KEY) to use another server.`);
  } else if (!out.json) {
    out.info(out.paintErr.dim("Not signed in: placeholders are shown. Run `openfiliate login` first to fill in your real keys."));
  }

  // A test secret key is created for the project when the env file has none (test mode, or --create-key).
  const wantKey =
    signedIn &&
    serverFw &&
    !isReal(existingEnv.OPENFILIATE_SECRET_KEY) &&
    flags["create-key"] !== false &&
    (flags["create-key"] === true || ctx.mode === "test");

  const opts = { apiUrl, isCloud, trackingUrl: trackingUrl(apiUrl), publishableKey, programId };
  const envVars = envPlan(envFw, { publishableKey, secretKey: wantKey ? PENDING_KEY : null, programId, apiUrl, isCloud });
  if (clientFw && serverFw && clientFw !== serverFw && FRAMEWORKS[clientFw].publicEnv && !envVars.some((v) => v.name === FRAMEWORKS[clientFw].publicEnv)) {
    envVars.unshift({ name: FRAMEWORKS[clientFw].publicEnv, value: publishableKey || "of_pk_test_REPLACE_ME", public: true, note: "Publishable key (safe in the browser)" });
  }
  const client = clientFw ? clientSnippet(clientFw, opts) : serverRenderedSnippet(opts);
  const server = serverFw ? serverFiles(serverFw, dir, opts) : [];
  // Existing values are kept; placeholders left by an earlier run may be filled in.
  const toAdd = envVars.filter((v) => existingEnv[v.name] === undefined || (!isReal(existingEnv[v.name]) && isReal(v.value)));

  const template = readAgentsTemplate(pkgRoot);
  const agentsPath = path.join(dir, "AGENTS.md");
  let agentsExisting = "";
  try {
    agentsExisting = fs.readFileSync(agentsPath, "utf8");
  } catch {
    agentsExisting = "";
  }
  const agentsNext = template && flags["agents-md"] !== false ? upsertAgentsBlock(agentsExisting, renderAgentsBlock(template, { apiUrl, docsUrl: DOCS_URL })) : null;
  const agentsAction = agentsNext === null ? "skipped" : agentsNext === agentsExisting ? "unchanged" : agentsExisting ? "update" : "create";
  // Claude Code skips AGENTS.md when the project has a CLAUDE.md, unless that file imports it.
  let claudeFile = null;
  let claudeExisting = "";
  for (const rel of ["CLAUDE.md", path.join(".claude", "CLAUDE.md")]) {
    try {
      claudeExisting = fs.readFileSync(path.join(dir, rel), "utf8");
      claudeFile = rel;
      break;
    } catch {
      // not there
    }
  }
  const claudeAction = agentsNext === null || !claudeFile ? "skipped" : claudeMdImportsAgents(claudeExisting) ? "unchanged" : "import";

  const plan = {
    directory: dir,
    detected,
    framework: primaryId,
    clientFramework: clientFw || null,
    serverFramework: serverFw || null,
    paymentProviders: providers,
    programId: programId || null,
    program: programId ? { id: programId, name: (program && program.name) || null } : null,
    mode: ctx ? ctx.mode : "test",
    envFile: envFileName,
    env: envVars.map((v) => ({
      name: v.name,
      value: v.public || v.name === "OPENFILIATE_PROGRAM_ID" || v.name === "OPENFILIATE_API_URL" || v.value === PENDING_KEY || !isReal(v.value) ? v.value : maskSecret(v.value),
      alreadySet: existingEnv[v.name] !== undefined && !toAdd.includes(v),
      note: v.note,
    })),
    agentsMd: { file: "AGENTS.md", action: agentsAction },
    claudeMd: { file: claudeFile, action: claudeAction },
    files: [...(client ? [client] : []), ...server].map((f) => ({ title: f.title, file: f.file, code: f.code })),
    written: { env: [], files: [], agentsMd: false, claudeMd: false, createdKey: null },
  };

  if (!out.json) {
    const p = out.paint;
    out.data(`${p.bold("OpenFiliate setup for")} ${FRAMEWORKS[primaryId].name} ${p.dim(`(${dir})`)}`);
    if (programId) out.data(`${p.bold("Program:")} ${program && program.name ? `${program.name} ${p.dim(`(${programId})`)}` : programId}`);
    if (detected.length > 1) out.data(p.dim(`Also detected: ${detected.slice(1).map((d) => d.name).join(", ")}`));
    if (providers.length) out.data(p.dim(`Payment provider: ${providers.map((x) => x.name).join(", ")}`));
    out.data("");
    out.data(p.bold(`1. Environment (${envFileName})`));
    for (const v of plan.env) out.data(`   ${v.name}=${v.value}${v.alreadySet ? p.dim("   (already set — kept)") : ""}  ${p.dim(`# ${v.note}`)}`);
    let step = 2;
    if (agentsAction !== "skipped") {
      out.data("");
      out.data(p.bold(`${step++}. AGENTS.md`) + p.dim(` — ${agentsAction === "unchanged" ? "OpenFiliate block is up to date" : `${agentsAction === "create" ? "create it with" : "add/refresh"} the OpenFiliate block for coding agents`}`));
    }
    if (claudeAction === "import") {
      out.data("");
      out.data(p.bold(`${step++}. ${claudeFile}`) + p.dim(" — add `@AGENTS.md` so Claude Code reads the block (it skips AGENTS.md when a CLAUDE.md exists)"));
    }
    for (const f of plan.files) {
      out.data("");
      out.data(p.bold(`${step++}. ${f.title}${f.file ? ` → ${f.file}` : ""}`));
      out.data(f.code.trimEnd());
    }
    out.data("");
  }

  // Env file (and the project's test secret key)
  const needsWrite = toAdd.length > 0 || agentsAction === "create" || agentsAction === "update" || claudeAction === "import";
  const approved = !needsWrite
    ? false
    : flags.yes
      ? true
      : canPrompt(c) && !out.json
        ? await confirm(
            c,
            `Write ${[
              toAdd.length ? `${toAdd.length} env entr${toAdd.length === 1 ? "y" : "ies"} to ${envFileName}` : "",
              agentsAction === "create" || agentsAction === "update" ? "the AGENTS.md block" : "",
              claudeAction === "import" ? `the @AGENTS.md import in ${claudeFile}` : "",
            ]
              .filter(Boolean)
              .join(" and ")}?`,
            { defaultYes: true },
          )
        : false;
  if (approved && toAdd.length) {
    if (wantKey && toAdd.some((v) => v.name === "OPENFILIATE_SECRET_KEY")) {
      try {
        const res = (
          await request(io, ctx, "POST", "/v1/api-keys", {
            body: { keyType: "secret", envMode: ctx.mode, label: `${path.basename(dir)} (openfiliate init)`, ...(programId ? { programId } : {}) },
          })
        ).body;
        const key = (res && (res.key || res.fullKey)) || null;
        if (key) {
          toAdd.find((v) => v.name === "OPENFILIATE_SECRET_KEY").value = key;
          plan.written.createdKey = { keyId: res.keyId || null, mode: ctx.mode, credential: maskSecret(key) };
          out.success(`Created a ${ctx.mode} secret key ${maskSecret(key)} for this project (written to ${envFileName}, not shown).`);
        }
      } catch (err) {
        out.warn(`Could not create a secret key (${err.message}). Create one in the console (Developers → API keys) and set OPENFILIATE_SECRET_KEY.`);
      }
      const pending = toAdd.find((v) => v.name === "OPENFILIATE_SECRET_KEY");
      if (pending && pending.value === PENDING_KEY) pending.value = "of_sk_test_REPLACE_ME";
    }
    let text = "";
    try {
      text = fs.readFileSync(envPath, "utf8");
    } catch {
      text = "";
    }
    const replaced = new Set();
    for (const v of toAdd) {
      const re = new RegExp(`^(\\s*(?:export\\s+)?)${v.name}\\s*=.*$`, "m");
      if (existingEnv[v.name] !== undefined && re.test(text)) {
        text = text.replace(re, `$1${v.name}=${v.value}`);
        replaced.add(v.name);
      }
    }
    const fresh = toAdd.filter((v) => !replaced.has(v.name));
    if (fresh.length) {
      text += `${text && !text.endsWith("\n") ? "\n" : ""}${text ? "\n" : ""}# OpenFiliate (added by \`openfiliate init\`)\n${fresh.map((v) => `${v.name}=${v.value}`).join("\n")}\n`;
    }
    fs.writeFileSync(envPath, text, { mode: 0o600 });
    plan.written.env = toAdd.map((v) => v.name);
    out.success(`Wrote ${toAdd.map((v) => v.name).join(", ")} to ${envFileName}.`);
    if (!gitignoreCovers(dir, envFileName)) {
      const add = flags.yes || (canPrompt(c) && !out.json && (await confirm(c, `${envFileName} is not git-ignored. Add it to .gitignore?`, { defaultYes: true })));
      if (add) {
        addToGitignore(dir, envFileName);
        plan.written.gitignore = true;
        out.success(`Added ${envFileName} to .gitignore.`);
      } else {
        out.warn(`${envFileName} is not in .gitignore. Add it so secret keys are never committed.`);
      }
    }
  } else if (toAdd.length && !out.json && !approved) {
    out.info(out.paintErr.dim(`${envFileName} not changed. Re-run with --yes to write it.`));
  }

  // AGENTS.md
  if (approved && (agentsAction === "create" || agentsAction === "update")) {
    fs.writeFileSync(agentsPath, agentsNext);
    plan.written.agentsMd = true;
    out.success(`${agentsAction === "create" ? "Created" : "Updated the OpenFiliate block in"} AGENTS.md.`);
  }
  if (approved && claudeAction === "import") {
    fs.writeFileSync(path.join(dir, claudeFile), addAgentsImport(claudeExisting));
    plan.written.claudeMd = true;
    out.success(`Added @AGENTS.md to ${claudeFile} so Claude Code reads the OpenFiliate block.`);
  }

  // Helper files
  if (flags.write) {
    for (const f of plan.files) {
      if (!f.file) continue;
      const target = path.resolve(dir, f.file);
      if (fs.existsSync(target)) {
        const overwrite = flags.force || (canPrompt(c) && (await confirm(c, `${f.file} exists. Overwrite it?`)));
        if (!overwrite) {
          out.warn(`Skipped ${f.file} (already exists).`);
          continue;
        }
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.code);
      plan.written.files.push(f.file);
      out.success(`Wrote ${f.file}`);
    }
  } else if (!out.json && plan.files.some((f) => f.file)) {
    out.info(out.paintErr.dim("Add --write to create these files (existing files are never overwritten without asking)."));
  }

  const hookPath = webhookPath(serverFw);
  // Other commands use the profile's default program, which may be another website's.
  const defaultProgram = ctx ? (loadConfig(io).profiles[ctx.profile] || {}).programId || null : null;
  const forProgram = signedIn && programId && programId !== defaultProgram ? ` --program ${programId}` : "";
  const envHint = serverFw ? envLoadingHint(serverFw, envFileName) : null;
  const next = [
    ...(signedIn && !programId
      ? ['First, create or choose a program: the files hold the placeholder prg_REPLACE_ME until then. openfiliate programs create --name "My program" --site-url https://example.com, then run init again (or openfiliate programs use <id>).']
      : []),
    ...(clientFw === "nextjs" ? ["Render <OpenFiliateScript /> in app/layout.tsx."] : ["Add the tracker tag to every page (if the website is another project, add it there). It holds your test key: replace it with the live one when you go live."]),
    ...providers.map(
      (pr) => `${pr.name} detected: connect it in the console (Integrations → ${pr.name}) so OpenFiliate records sales, renewals and refunds for you — then do not also send those sales from your server.`,
    ),
    ...(serverFw && !providers.length
      ? [`Read the click id (cookie _of_clk) and promo code (_of_cpn) when checkout starts, save them on the order, then call ${saleFunction(serverFw)} once it is paid.`]
      : []),
    ...(envHint ? [envHint] : []),
    `Only if you want events sent to your server: openfiliate webhooks create --url https://<your-host>${hookPath} --write-env${forProgram}`,
    `Test it locally: openfiliate webhooks trigger conversion.created --forward-to http://localhost:3000${hookPath}`,
    `Check the whole flow: openfiliate test conversion${forProgram}  ·  openfiliate doctor${forProgram}`,
  ];
  plan.nextSteps = next;
  if (out.json) out.printJson(plan);
  else {
    out.data(out.paint.bold("Next steps"));
    next.forEach((s) => out.data(`  • ${s}`));
  }
  return EXIT.OK;
}
