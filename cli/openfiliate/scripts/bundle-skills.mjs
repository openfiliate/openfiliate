#!/usr/bin/env node
// Copies the repository's agent skills (openfiliate/skills/*, generated from
// packages/core/src/agent-skills.ts) and the AGENTS.md block template (cli/templates) into the
// package so `skills install` and `init` work offline from the published tarball. Runs on `prepack`.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const pkgRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.resolve(pkgRoot, "..", "..", "skills");
const target = path.join(pkgRoot, "skills");

if (!existsSync(source)) {
  process.stderr.write(`skills source not found at ${source}; nothing bundled\n`);
  process.exit(0);
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
let count = 0;
for (const name of readdirSync(source)) {
  const dir = path.join(source, name);
  if (!statSync(dir).isDirectory() || !existsSync(path.join(dir, "SKILL.md"))) continue;
  cpSync(dir, path.join(target, name), { recursive: true });
  count++;
}
process.stdout.write(`bundled ${count} skill(s) into ${path.relative(process.cwd(), target) || target}\n`);

const templatesSource = path.resolve(pkgRoot, "..", "templates");
const templatesTarget = path.join(pkgRoot, "templates");
if (existsSync(templatesSource)) {
  rmSync(templatesTarget, { recursive: true, force: true });
  cpSync(templatesSource, templatesTarget, { recursive: true });
  process.stdout.write(`bundled templates from ${templatesSource}\n`);
} else {
  process.stderr.write(`templates not found at ${templatesSource}\n`);
  process.exit(1);
}
