// Writes the English docs text that the 9 translations are made from.
//   npx tsx scripts/docs-i18n/export-en.mts split scripts/docs-i18n/work/en.json       (provider, SDK and sign-up articles: body text)
//   npx tsx scripts/docs-i18n/export-en.mts core  scripts/docs-i18n/work/core-en.json  (all other articles: title, summary, callouts, body text)
import { writeFileSync } from "node:fs";
import { exportEnglishDocs } from "./english-source.ts";
const [set, outPath] = process.argv.slice(2);
if ((set !== "split" && set !== "core") || !outPath) throw new Error("usage: export-en.mts <split|core> <out.json>");
const out = exportEnglishDocs(set);
writeFileSync(outPath, JSON.stringify(out, null, 2));
console.log(Object.keys(out).length);
