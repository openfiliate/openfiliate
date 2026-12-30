/**
 * Minimal argument parser (zero dependencies). Flags may appear anywhere; `--` ends flag parsing.
 *
 * - `--name value`, `--name=value`, `-x value` for flags listed in VALUE_FLAGS
 * - repeatable flags (REPEATABLE) collect into arrays
 * - every other `--flag` is boolean; `--no-flag` sets it to false
 */
import { usageError } from "./output.mjs";

export const SHORT = Object.freeze({
  d: "data",
  F: "field",
  H: "header",
  X: "method",
  q: "query",
  p: "profile",
  y: "yes",
  h: "help",
  V: "version",
  n: "limit",
});

export const VALUE_FLAGS = new Set([
  "profile",
  "url",
  "site-url",
  "api-key",
  "program",
  "workspace",
  "scopes",
  "limit",
  "cursor",
  "max-pages",
  "data",
  "field",
  "header",
  "method",
  "query",
  "forward-to",
  "secret",
  "format",
  "events",
  "client",
  "dir",
  "shell",
  "status",
  "partner",
  "email",
  "name",
  "handle",
  "destination",
  "slug",
  "code",
  "amount",
  "currency",
  "order",
  "customer",
  "click",
  "coupon",
  "event-id",
  "label",
  "type",
  "interval",
  "timeout",
  "env-file",
  "framework",
  "mode",
  "reason",
  "landing-url",
  "endpoint",
  "key-type",
  "rate-bps",
  "cookie-days",
  "hold-days",
  "max-redemptions",
  "commission-bps",
]);

export const REPEATABLE = new Set(["field", "header", "query", "events"]);

/**
 * @param {string[]} argv arguments after the executable and script
 * @returns {{ _: string[], flags: Record<string, any> }}
 */
export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  const set = (name, value) => {
    if (REPEATABLE.has(name)) {
      const prev = out.flags[name];
      out.flags[name] = Array.isArray(prev) ? [...prev, value] : [value];
    } else {
      out.flags[name] = value;
    }
  };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith("--") && tok.length > 2) {
      const eq = tok.indexOf("=");
      let name = eq === -1 ? tok.slice(2) : tok.slice(2, eq);
      const inline = eq === -1 ? undefined : tok.slice(eq + 1);
      if (VALUE_FLAGS.has(name)) {
        let value = inline;
        if (value === undefined) {
          const next = argv[i + 1];
          if (next === undefined || (next.startsWith("--") && next.length > 2)) {
            throw usageError(`--${name} needs a value`, `Example: --${name} <value>`);
          }
          value = next;
          i++;
        }
        set(name, value);
        continue;
      }
      if (name.startsWith("no-") && !VALUE_FLAGS.has(name)) {
        const base = name.slice(3);
        if (inline !== undefined) throw usageError(`--${name} does not take a value`);
        out.flags[base] = false;
        // Keep the literal too: `--no-browser` / `--no-input` read naturally.
        out.flags[name] = true;
        continue;
      }
      if (inline !== undefined) {
        if (/^(true|1|yes)$/i.test(inline)) out.flags[name] = true;
        else if (/^(false|0|no)$/i.test(inline)) out.flags[name] = false;
        else throw usageError(`--${name} does not take a value`);
        continue;
      }
      name = name.trim();
      out.flags[name] = true;
      continue;
    }
    if (tok.startsWith("-") && tok.length === 2 && tok !== "-") {
      const name = SHORT[tok[1]];
      if (!name) throw usageError(`Unknown option ${tok}`, "Run with --help to see the options.");
      if (VALUE_FLAGS.has(name)) {
        const next = argv[i + 1];
        if (next === undefined) throw usageError(`${tok} needs a value`);
        set(name, next);
        i++;
      } else {
        out.flags[name] = true;
      }
      continue;
    }
    out._.push(tok);
  }
  return out;
}

/** Returns the flag's value as an array (repeatable flags) or [] when absent. */
export function listFlag(flags, name) {
  const v = flags[name];
  if (v === undefined || v === false) return [];
  return Array.isArray(v) ? v : [v];
}

export function intFlag(flags, name, { min, max } = {}) {
  const v = flags[name];
  if (v === undefined) return undefined;
  if (!/^-?\d+$/.test(String(v))) throw usageError(`--${name} must be a whole number`);
  const n = Number.parseInt(String(v), 10);
  if (min !== undefined && n < min) throw usageError(`--${name} must be at least ${min}`);
  if (max !== undefined && n > max) throw usageError(`--${name} must be at most ${max}`);
  return n;
}

/**
 * Parses `key=value` pairs (gh-style `-F`) into an object. Values become numbers, booleans or
 * null when they look like one; `key:=json` takes a raw JSON value; dotted keys nest.
 */
export function parseFields(pairs) {
  const obj = {};
  for (const pair of pairs) {
    const rawJson = pair.indexOf(":=");
    const eq = pair.indexOf("=");
    if (eq <= 0) throw usageError(`Field "${pair}" must look like key=value`);
    let key;
    let value;
    if (rawJson > 0 && rawJson < eq) {
      key = pair.slice(0, rawJson);
      const raw = pair.slice(rawJson + 2);
      try {
        value = JSON.parse(raw);
      } catch {
        throw usageError(`Field "${key}" has invalid JSON: ${raw}`);
      }
    } else {
      key = pair.slice(0, eq);
      const raw = pair.slice(eq + 1);
      if (/^-?\d+$/.test(raw) && raw.length < 16) value = Number(raw);
      else if (raw === "true") value = true;
      else if (raw === "false") value = false;
      else if (raw === "null") value = null;
      else value = raw;
    }
    const parts = key.split(".");
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof cur[parts[i]] !== "object" || cur[parts[i]] === null) cur[parts[i]] = {};
      cur = cur[parts[i]];
    }
    cur[parts[parts.length - 1]] = value;
  }
  return obj;
}
