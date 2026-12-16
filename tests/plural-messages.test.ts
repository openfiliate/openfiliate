/**
 * Count-bearing messages follow CLDR plural rules: every `<key>_<category>` message exists in all six
 * categories in every language (Arabic uses zero, one, two, few, many, other), and the forms that stand
 * for open-ended numbers keep {{n}}. English messages that put a count before a noun must be plural keys
 * (or "label: value" text), so no language has to agree a noun with a number it can't see.
 */
import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

const CATS = ["zero", "one", "two", "few", "many", "other"];
const NAMESPACES = ["journey", "charts"];

export function checkPluralMessages(dir: URL) {
  const problems: string[] = [];
  const langs = readdirSync(dir).filter((f) => /^[a-z]{2}(-[A-Z]{2})?\.json$/.test(f));
  for (const file of langs) {
    const d = JSON.parse(readFileSync(new URL(file, dir), "utf8")) as Record<string, Record<string, string>>;
    for (const ns of NAMESPACES) {
      const msgs = d[ns] ?? {};
      // A plural message has at least `_one` / `_other` siblings (so `channel_paid_other` isn't one).
      const counts = new Map<string, number>();
      for (const k of Object.keys(msgs)) {
        const m = /^(.*)_(zero|one|two|few|many|other)$/.exec(k);
        if (m) counts.set(m[1]!, (counts.get(m[1]!) ?? 0) + 1);
      }
      const bases = new Set([...counts].filter(([, n]) => n >= 2).map(([b]) => b));
      for (const b of bases) {
        for (const c of CATS) if (!(`${b}_${c}` in msgs)) problems.push(`${file} ${ns}.${b}_${c} missing`);
        for (const c of ["few", "many", "other"]) if (msgs[`${b}_${c}`] && !msgs[`${b}_${c}`]!.includes("{{n}}")) problems.push(`${file} ${ns}.${b}_${c} lacks {{n}}`);
      }
      if (file === "en.json") {
        for (const [k, v] of Object.entries(msgs)) {
          if ([...bases].some((b) => k.startsWith(`${b}_`)) || /^dur[A-Z]/.test(k) || k === "retentionMonths") continue;
          // "{{n}} things" / "{{clicks}} partner clicks": a count directly before a word.
          if (/\{\{(n|count|clicks|signups|sales|days)\}\} [A-Za-z]/.test(v)) problems.push(`en ${ns}.${k} puts a count before a noun: use plural keys or "label: value"`);
        }
      }
    }
  }
  return problems;
}

it("plural messages are complete and counts never sit before nouns outside plural keys", () => {
  expect(checkPluralMessages(new URL("../packages/web-app/src/locales/", import.meta.url))).toEqual([]);
});
