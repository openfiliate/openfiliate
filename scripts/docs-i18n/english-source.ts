// The English docs text the 9 translations are made from, in the shape of scripts/docs-i18n/work/<set>-en.json.
// Shared by export-en.mts and tests/docs-i18n-sync.test.ts so both see exactly the same English.
import { isSdkCallout } from "../../packages/core/src/docs-callouts.js";
import { DOC_GUIDES_CATALOG } from "../../packages/core/src/docs-catalog.js";
import { PROVIDER_GUIDES, SDK_GUIDES, SIGNUP_GUIDES } from "../../packages/core/src/docs-guides-split.js";

export type DocsI18nSet = "split" | "core";

/** split: provider, SDK and sign-up articles (body text). core: all other articles (title, summary, callouts, body text). */
export function exportEnglishDocs(set: DocsI18nSet): Record<string, any> {
  const splitGuides = [...PROVIDER_GUIDES, ...SDK_GUIDES, ...SIGNUP_GUIDES] as any[];
  const splitIds = new Set(splitGuides.map((g) => g.id));
  const guides = set === "split" ? splitGuides : (DOC_GUIDES_CATALOG as any[]).filter((g) => !splitIds.has(g.id));
  const out: Record<string, any> = {};
  for (const g of guides) {
    const sections: Record<string, unknown> = {};
    for (const s of g.sections) {
      sections[s.id] = {
        heading: s.heading,
        paragraphs: s.paragraphs,
        ...(s.steps ? { steps: s.steps } : {}),
        ...(s.bullets ? { bullets: s.bullets } : {}),
        ...(s.table ? { table: { headers: s.table.headers, rows: s.table.rows } } : {}), // anchorColumn is not translated
      };
    }
    // The SDK release note has its translations in docs-callouts.ts.
    const callouts = (g.callouts ?? []).filter((c: any) => !isSdkCallout(c));
    out[g.id] = {
      ...(set === "core" ? { title: g.title, shortTitle: g.shortTitle, summary: g.summary } : {}),
      ...(callouts.length ? { callouts: callouts.map((c: any) => ({ title: c.title, body: c.body })) } : {}),
      sections,
    };
  }
  // Same value as JSON.parse(JSON.stringify(out)): drops undefined fields such as a missing shortTitle.
  return JSON.parse(JSON.stringify(out));
}
