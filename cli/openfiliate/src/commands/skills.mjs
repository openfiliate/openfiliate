/**
 * `skills install`: copies the OpenFiliate agent skills into `.claude/skills` (or `.agents/skills`,
 * or `--dir`). Source order: skills bundled in the package (copied at publish time from the
 * repository's `skills/`), the repository checkout itself, then the instance's
 * `/.well-known/agent-skills/index.json` (SKILL.md files only, digests checked).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveContext } from "../config.mjs";
import { canPrompt, confirm } from "../common.mjs";
import { CliError, EXIT, usageError } from "../output.mjs";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export function localSkillSources() {
  for (const dir of [path.join(pkgRoot, "skills"), path.resolve(pkgRoot, "..", "..", "skills")]) {
    try {
      const names = fs.readdirSync(dir).filter((n) => fs.existsSync(path.join(dir, n, "SKILL.md")));
      if (names.length) return { dir, names: names.sort() };
    } catch {
      // try next
    }
  }
  return null;
}

function describe(skillMd) {
  const m = /^---\n([\s\S]*?)\n---/.exec(skillMd);
  if (!m) return "";
  const d = /^description:\s*(.+)$/m.exec(m[1]);
  return d ? d[1].trim().replace(/^["']|["']$/g, "") : "";
}

function targetDir(c) {
  if (c.flags.dir) return path.resolve(c.io.cwd, c.flags.dir);
  const base = c.flags.global ? c.io.homedir : c.io.cwd;
  if (c.flags.agents) return path.join(base, ".agents", "skills");
  if (c.flags.claude) return path.join(base, ".claude", "skills");
  if (!fs.existsSync(path.join(base, ".claude")) && fs.existsSync(path.join(base, ".agents"))) return path.join(base, ".agents", "skills");
  return path.join(base, ".claude", "skills");
}

async function remoteSkills(c) {
  let apiUrl = "https://app.openfiliate.com";
  try {
    apiUrl = resolveContext(c.io, c.flags).apiUrl;
  } catch {
    // default
  }
  const indexUrl = `${apiUrl}/.well-known/agent-skills/index.json`;
  const res = await c.io.fetch(indexUrl, { headers: { Accept: "application/json" } }).catch(() => null);
  if (!res || !res.ok) throw new CliError(`Could not load ${indexUrl}`, { exitCode: EXIT.NETWORK, code: "skills_unavailable" });
  const idx = await res.json();
  const allowedHosts = new Set([new URL(apiUrl).host, "docs.openfiliate.com", "app.openfiliate.com"]);
  const out = [];
  for (const s of Array.isArray(idx.skills) ? idx.skills : []) {
    if (!s || !/^[a-z0-9-]+$/.test(s.name || "") || !s.url) continue;
    const u = new URL(s.url, apiUrl);
    if (u.protocol !== "https:" && !u.hostname.match(/^(localhost|127\.0\.0\.1)$/)) continue;
    if (!allowedHosts.has(u.host)) continue;
    const r = await c.io.fetch(u.toString()).catch(() => null);
    if (!r || !r.ok) continue;
    const md = await r.text();
    if (typeof s.digest === "string" && s.digest.startsWith("sha256:")) {
      const hex = crypto.createHash("sha256").update(md).digest("hex");
      if (hex !== s.digest.slice(7)) {
        c.out.warn(`Skipped ${s.name}: digest mismatch`);
        continue;
      }
    }
    out.push({ name: s.name, description: s.description || describe(md), files: { "SKILL.md": md } });
  }
  return out;
}

function readTree(dir) {
  const files = {};
  const walk = (d, rel) => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      const r = rel ? `${rel}/${n}` : n;
      if (fs.statSync(p).isDirectory()) walk(p, r);
      else files[r] = fs.readFileSync(p);
    }
  };
  walk(dir, "");
  return files;
}

async function loadSkills(c) {
  const local = !c.flags.remote && localSkillSources();
  if (local) {
    return {
      source: local.dir,
      skills: local.names.map((name) => {
        const files = readTree(path.join(local.dir, name));
        return { name, description: describe(String(files["SKILL.md"] || "")), files };
      }),
    };
  }
  return { source: "/.well-known/agent-skills", skills: await remoteSkills(c) };
}

export async function skills(c) {
  const sub = c.args._[1] || "list";
  const { source, skills: all } = await loadSkills(c);
  if (sub === "list" || sub === "ls") {
    if (c.out.json) c.out.printJson({ source, skills: all.map((s) => ({ name: s.name, description: s.description })) });
    else c.out.table(all.map((s) => ({ name: s.name, description: s.description })), ["name", "description"]);
    return EXIT.OK;
  }
  if (sub !== "install" && sub !== "add") throw usageError(`Unknown subcommand "skills ${sub}"`, "Use: skills list | skills install [name…] [--dir <dir>]");
  const wanted = c.args._.slice(2);
  const unknown = wanted.filter((w) => !all.some((s) => s.name === w));
  if (unknown.length) throw usageError(`Unknown skill(s): ${unknown.join(", ")}`, "See `openfiliate skills list`.");
  const chosen = wanted.length ? all.filter((s) => wanted.includes(s.name)) : all;
  if (!chosen.length) throw new CliError("No skills found to install", { code: "skills_unavailable" });
  const dest = targetDir(c);
  const installed = [];
  const skipped = [];
  for (const s of chosen) {
    const dir = path.join(dest, s.name);
    if (fs.existsSync(dir) && !c.flags.force) {
      const ok = canPrompt(c) ? await confirm(c, `${path.relative(c.io.cwd, dir) || dir} exists. Replace it?`) : false;
      if (!ok) {
        skipped.push(s.name);
        continue;
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [rel, content] of Object.entries(s.files)) {
      if (rel.split("/").some((part) => part === ".." || part === "")) continue;
      const p = path.join(dir, rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
    }
    installed.push(s.name);
  }
  if (c.out.json) c.out.printJson({ directory: dest, source, installed, skipped });
  else {
    if (installed.length) c.out.success(`Installed ${installed.join(", ")} into ${dest}`);
    if (skipped.length) c.out.warn(`Skipped (already there; use --force to replace): ${skipped.join(", ")}`);
  }
  return EXIT.OK;
}
