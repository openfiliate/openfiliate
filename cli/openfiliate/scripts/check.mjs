#!/usr/bin/env node
// Syntax-checks every module of the CLI (the package ships plain ESM, no build step) and makes
// sure the entry point loads and prints its version.
import { spawnSync } from "node:child_process";
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "skills") continue;
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (name.endsWith(".mjs")) out.push(p);
  }
  return out;
}

let failed = 0;
const files = [...walk(path.join(root, "src")), ...walk(path.join(root, "scripts"))];
for (const file of files) {
  const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  if (r.status !== 0) {
    failed++;
    process.stderr.write(`${path.relative(root, file)}\n${r.stderr}\n`);
  }
}
const v = spawnSync(process.execPath, [path.join(root, "src", "cli.mjs"), "--version"], {
  encoding: "utf8",
  env: { ...process.env, NO_COLOR: "1", OPENFILIATE_CONFIG_DIR: path.join(root, ".check-config-unused") },
});
if (v.status !== 0 || !/^\d+\.\d+\.\d+/.test(v.stdout.trim())) {
  failed++;
  process.stderr.write(`cli.mjs --version failed (${v.status}): ${v.stderr}\n`);
}
if (failed) {
  process.stderr.write(`${failed} problem(s) found\n`);
  process.exit(1);
}
process.stdout.write(`openfiliate CLI: ${files.length} modules OK\n`);
