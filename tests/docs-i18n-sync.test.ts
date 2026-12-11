import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SPLIT_SECTION_OVERLAYS } from "../packages/core/src/docs-locales/split-section-overlays.js";
import { exportEnglishDocs } from "../scripts/docs-i18n/english-source.js";

// The docs translation pipeline (scripts/docs-i18n/README.md): export English -> translate work/<lang>.json -> merge.py.
// merge.py writes the generated bodies and scripts/docs-i18n/manifest.json; these checks need no Python.
const LOCALES = ["de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"] as const;
const manifest = JSON.parse(readFileSync(new URL("../scripts/docs-i18n/manifest.json", import.meta.url), "utf8")) as {
  english: Record<string, string>;
  bodies: Record<string, string>;
  stale: Record<string, Record<string, string>>;
};
const english: Record<string, any> = { ...exportEnglishDocs("core"), ...exportEnglishDocs("split") };
const FIX = "update scripts/docs-i18n/work and run the pipeline in scripts/docs-i18n/README.md; never edit the generated bodies";

/** Same as merge.py's digest(): sha256 of JSON with sorted keys and no spaces, first 16 hex characters. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}
const digest = (v: unknown) => createHash("sha256").update(canonical(v), "utf8").digest("hex").slice(0, 16);

/** "<article>" (title, summary, callouts) and "<article>#<section>", as in merge.py. */
function units(guides: Record<string, any>): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [id, g] of Object.entries(guides)) {
    const { sections, ...meta } = g;
    if (Object.keys(meta).length) out.set(id, meta);
    for (const [sid, sec] of Object.entries(sections ?? {})) out.set(`${id}#${sid}`, sec);
  }
  return out;
}

const CODE = /`[^`]+`/g;
const TOKEN = /\{\{[a-zA-Z_]+\}\}/g;
const GUIDE = /\]\(guide:[a-z0-9-]+\)/g;
const sorted = (s: string, rx: RegExp) => (s.match(rx) ?? []).sort();

/** Same shape as the English (lists, keys) with code, {{tokens}} and guide links unchanged; returns the problems. */
function shapeProblems(en: unknown, tr: unknown, where: string, out: string[]): string[] {
  if (typeof en === "string") {
    if (typeof tr !== "string" || (en.trim() !== "" && tr.trim() === "")) out.push(`${where}: missing`);
    else for (const rx of [CODE, TOKEN, GUIDE]) if (sorted(en, rx).join("\n") !== sorted(tr, rx).join("\n")) out.push(`${where}: ${rx.source} differs`);
  } else if (Array.isArray(en)) {
    if (!Array.isArray(tr) || tr.length !== en.length) out.push(`${where}: expected ${en.length} items`);
    else en.forEach((x, i) => shapeProblems(x, tr[i], `${where}[${i}]`, out));
  } else if (en && typeof en === "object") {
    if (!tr || typeof tr !== "object") out.push(`${where}: missing`);
    else for (const [k, v] of Object.entries(en)) shapeProblems(v, (tr as Record<string, unknown>)[k], `${where}.${k}`, out);
  }
  return out;
}

describe("docs translations stay in sync with the English docs", () => {
  const enUnits = units(english);

  it.each(LOCALES)("%s has every English article part, with the same structure, code and links", (loc) => {
    const bodies = SPLIT_SECTION_OVERLAYS[loc];
    expect(bodies, `${loc}: no generated bodies; ${FIX}`).toBeDefined();
    const trUnits = units(bodies as Record<string, any>);
    const missing = [...enUnits.keys()].filter((k) => !trUnits.has(k));
    expect(missing, `${loc} is missing translations; ${FIX}`).toEqual([]);
    const problems: string[] = [];
    for (const [key, en] of enUnits) shapeProblems(en, trUnits.get(key), `${loc} ${key}`, problems);
    expect(problems.slice(0, 20), `${loc} translations differ in structure from the English; ${FIX}`).toEqual([]);
  });

  it.each(LOCALES)("%s generated bodies are exactly what merge.py produced from the work files", (loc) => {
    expect(digest(SPLIT_SECTION_OVERLAYS[loc]), `bodies/${loc}.ts was edited by hand or merge.py was not run; ${FIX}`).toBe(manifest.bodies[loc]);
  });

  it("the English docs have not changed since the translations were last merged", () => {
    const changed = [...enUnits].filter(([key, en]) => manifest.english[key] !== digest(en)).map(([key]) => key);
    const removed = Object.keys(manifest.english).filter((key) => !enUnits.has(key));
    expect({ changed, removed }, `English docs text changed after the last merge; ${FIX}`).toEqual({ changed: [], removed: [] });
  });

  it("no translation is stale (made from an older English text)", () => {
    const stale = Object.fromEntries(Object.entries(manifest.stale).filter(([, keys]) => Object.keys(keys).length));
    expect(stale, `translations not updated after an English change; ${FIX}`).toEqual({});
  });

  it("hashes the same way as merge.py", () => {
    // Pinned against Python: json.dumps(v, ensure_ascii=False, sort_keys=True, separators=(",", ":")) -> sha256.
    expect(canonical({ b: ["ü", 'a"\n'], a: { d: 1, c: null } })).toBe('{"a":{"c":null,"d":1},"b":["ü","a\\"\\n"]}');
  });
});
