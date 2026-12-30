import { normalizeLocale, type SupportedLocaleCode } from "../i18n.js";
import { isSdkCallout, localizedSdkCallout } from "../docs-callouts.js";
import {
  DOC_CATEGORIES,
  DOC_GUIDES_CATALOG,
  type DocCategoryId,
  type DocGuideEntry,
} from "../docs-catalog.js";
import { AR_DOCS_PACK } from "./ar.js";
import { DE_DOCS_PACK } from "./de.js";
import { ES_DOCS_PACK } from "./es.js";
import { FR_DOCS_PACK } from "./fr.js";
import { JA_DOCS_PACK } from "./ja.js";
import { KO_DOCS_PACK } from "./ko.js";
import { PT_BR_DOCS_PACK } from "./pt-BR.js";
import { EN_DOCS_UI_LABELS, type DocsUiLabels, type LocalizedDocsPack, type LocalizedGuideOverlay } from "./types.js";
import { SPLIT_SECTION_OVERLAYS } from "./split-section-overlays.js";
import { ZH_CN_DOCS_PACK } from "./zh-CN.js";
import { ZH_TW_DOCS_PACK } from "./zh-TW.js";
import { SPLIT_DOC_OVERLAYS } from "./split-overlays.js";

export type { DocsUiLabels, LocalizedDocsPack, LocalizedGuideOverlay, LocalizedSectionOverlay } from "./types.js";
export { EN_DOCS_UI_LABELS } from "./types.js";

/** Adds the per-provider / per-SDK article translations (and retitled pages) over a language pack. */
function withSplitOverlays(loc: string, pack: LocalizedDocsPack): LocalizedDocsPack {
  const split = SPLIT_DOC_OVERLAYS[loc];
  if (!split) return pack;
  const guides: LocalizedDocsPack["guides"] = { ...pack.guides };
  // Generated translations (scripts/docs-i18n) win over the hand-written packs: they are made from the
  // current English, so they never carry stale facts.
  const bodies = SPLIT_SECTION_OVERLAYS[loc] ?? {};
  for (const id of new Set([...Object.keys(split.guides), ...Object.keys(bodies)])) {
    const prev = guides[id as keyof typeof guides];
    const o = split.guides[id];
    const body = bodies[id];
    guides[id as keyof typeof guides] = {
      ...prev,
      ...o,
      ...(body?.title ? { title: body.title } : {}),
      ...(body?.shortTitle ? { shortTitle: body.shortTitle } : {}),
      ...(body?.summary ? { summary: body.summary } : {}),
      sections: { ...prev?.sections, ...o?.sections, ...body?.sections },
      ...(body?.callouts ? { callouts: body.callouts } : {}),
    } as LocalizedGuideOverlay;
  }
  return { ...pack, categories: { ...pack.categories, ...split.categories }, guides };
}

const BASE_PACKS: Partial<Record<SupportedLocaleCode, LocalizedDocsPack>> = {
  "zh-CN": ZH_CN_DOCS_PACK,
  "zh-TW": ZH_TW_DOCS_PACK,
  ja: JA_DOCS_PACK,
  ko: KO_DOCS_PACK,
  es: ES_DOCS_PACK,
  fr: FR_DOCS_PACK,
  de: DE_DOCS_PACK,
  "pt-BR": PT_BR_DOCS_PACK,
  ar: AR_DOCS_PACK,
};

// Packs are built on first use and rebuilt when a language's translated text arrives later (the
// browser build loads only the reader's language; server code has every language from the start).
const PACK_CACHE = new Map<string, { bodies: unknown; pack: LocalizedDocsPack }>();
function packFor(loc: string): LocalizedDocsPack | undefined {
  const base = BASE_PACKS[loc as SupportedLocaleCode];
  if (!base) return undefined;
  const bodies = SPLIT_SECTION_OVERLAYS[loc];
  const hit = PACK_CACHE.get(loc);
  if (hit && hit.bodies === bodies) return hit.pack;
  const pack = withSplitOverlays(loc, base);
  PACK_CACHE.set(loc, { bodies, pack });
  return pack;
}

export const LOCALIZED_DOCS_PACKS: Partial<Record<SupportedLocaleCode, LocalizedDocsPack>> = Object.defineProperties(
  {},
  Object.fromEntries(
    Object.keys(BASE_PACKS).map((loc) => [loc, { enumerable: true, get: () => packFor(loc) }]),
  ),
);

export function getDocsUiLabels(locale?: string | null): DocsUiLabels {
  const loc = normalizeLocale(locale);
  if (loc === "en") return EN_DOCS_UI_LABELS;
  return LOCALIZED_DOCS_PACKS[loc]?.ui ?? EN_DOCS_UI_LABELS;
}

export function getDocCategories(locale?: string | null): ReadonlyArray<{ id: DocCategoryId; label: string }> {
  const loc = normalizeLocale(locale);
  if (loc === "en") return DOC_CATEGORIES;
  const pack = LOCALIZED_DOCS_PACKS[loc];
  if (!pack) return DOC_CATEGORIES;
  return DOC_CATEGORIES.map((c) => ({
    id: c.id,
    label: pack.categories[c.id] || c.label,
  }));
}

export function localizeDocGuideEntry(base: DocGuideEntry, locale?: string | null): DocGuideEntry {
  const loc = normalizeLocale(locale);
  if (loc === "en") return base;
  const pack = LOCALIZED_DOCS_PACKS[loc];
  const ov = pack?.guides[base.id];
  if (!pack || !ov) return base;

  // The SDK note is translated in docs-callouts.ts; the pack's callouts match the other ones in order.
  let next = 0;
  return {
    ...base,
    categoryLabel: pack.categories[base.category] || base.categoryLabel,
    title: ov.title || base.title,
    shortTitle: ov.shortTitle || base.shortTitle,
    summary: ov.summary || base.summary,
    callouts: base.callouts?.map((c) => {
      if (isSdkCallout(c)) return localizedSdkCallout(loc);
      const tr = ov.callouts?.[next++];
      return { kind: c.kind, title: tr?.title || c.title, body: tr?.body || c.body };
    }),
    sections: base.sections.map((sec) => {
      const secOv = ov.sections[sec.id];
      if (!secOv) return sec;
      return {
        ...sec,
        heading: secOv.heading || sec.heading,
        paragraphs: secOv.paragraphs?.length ? secOv.paragraphs : sec.paragraphs,
        steps: sec.steps ? (secOv.steps?.length ? secOv.steps : sec.steps) : undefined,
        bullets: sec.bullets ? (secOv.bullets?.length ? secOv.bullets : sec.bullets) : undefined,
        // Translated tables keep the English table's anchor column (code ids are the same in every language).
        table: sec.table
          ? secOv.table
            ? { ...secOv.table, ...(sec.table.anchorColumn !== undefined ? { anchorColumn: sec.table.anchorColumn } : {}) }
            : sec.table
          : undefined,
      };
    }),
  };
}

const CATALOG_CACHE = new Map<SupportedLocaleCode, { pack: LocalizedDocsPack | undefined; catalog: ReadonlyArray<DocGuideEntry> }>();

export function getLocalizedDocsCatalog(locale?: string | null): ReadonlyArray<DocGuideEntry> {
  const loc = normalizeLocale(locale);
  if (loc === "en") return DOC_GUIDES_CATALOG;
  const pack = LOCALIZED_DOCS_PACKS[loc];
  const cached = CATALOG_CACHE.get(loc);
  if (cached && cached.pack === pack) return cached.catalog;
  const catalog = DOC_GUIDES_CATALOG.map((g) => localizeDocGuideEntry(g, loc));
  CATALOG_CACHE.set(loc, { pack, catalog });
  return catalog;
}
