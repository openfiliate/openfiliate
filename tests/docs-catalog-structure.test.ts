import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { DOC_GUIDE_IDS, DOC_GUIDES_CATALOG, docTableRowAnchors, getDocGuideById, interpolateDocTokens, renderDocGuideMarkdown, searchDocCatalog } from "../packages/core/src/docs-catalog.js";
import { searchOssDocCatalog } from "../packages/core/src/oss-docs-catalog.js";
import { parseDocsQuery } from "../packages/core/src/docs-search.js";
import { DOC_GUIDE_SLUG_MAP } from "../packages/core/src/docs-ids.js";
import { SPLIT_SECTION_OVERLAYS } from "../packages/core/src/docs-locales/split-section-overlays.js";
import { PROVIDER_GUIDES, SDK_GUIDES, SIGNUP_GUIDES } from "../packages/core/src/docs-guides-split.js";
import { PROVIDER_GUIDE_IDS, SDK_GUIDE_IDS } from "../packages/core/src/docs-guides-split.js";
import { LOCALIZED_DOCS_PACKS } from "../packages/core/src/docs-locales/index.js";

const allText = (g: (typeof DOC_GUIDES_CATALOG)[number]) =>
  [
    g.summary,
    ...(g.callouts ?? []).map((c) => c.body),
    ...g.sections.flatMap((s) => [...s.paragraphs, ...(s.steps ?? []), ...(s.bullets ?? []), ...(s.table?.rows.flat() ?? [])]),
  ].join("\n");

describe("docs catalog structure", () => {
  it("has exactly one article for every guide id", () => {
    const ids = DOC_GUIDES_CATALOG.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...DOC_GUIDE_IDS].sort());
  });

  it("gives each payment provider and each SDK language its own article in the right category", () => {
    for (const id of PROVIDER_GUIDE_IDS) expect(DOC_GUIDES_CATALOG.find((g) => g.id === id)?.category).toBe("commerce");
    for (const id of SDK_GUIDE_IDS) expect(DOC_GUIDES_CATALOG.find((g) => g.id === id)?.category).toBe("sdks");
    // The overview opens the payment-provider category.
    expect(DOC_GUIDES_CATALOG.filter((g) => g.category === "commerce")[0]?.id).toBe("ecommerce-mor");
  });

  it("translates every article title and summary, and every category, in all languages", () => {
    for (const [loc, pack] of Object.entries(LOCALIZED_DOCS_PACKS)) {
      for (const id of DOC_GUIDE_IDS) {
        const o = pack?.guides[id];
        expect(o?.title, `${loc} ${id} title`).toBeTruthy();
        expect(o?.summary, `${loc} ${id} summary`).toBeTruthy();
      }
      for (const cat of ["getting-started", "attribution", "sdks", "commerce", "finance-tax", "platform-ai", "api-ops"] as const) {
        expect(pack?.categories[cat], `${loc} category ${cat}`).toBeTruthy();
      }
    }
  });

  it("only cross-links to articles that exist, and renders them as docs URLs", () => {
    for (const g of DOC_GUIDES_CATALOG) {
      for (const m of allText(g).matchAll(/\]\(guide:([a-z0-9-]+)\)/g)) {
        expect(DOC_GUIDE_IDS as readonly string[], `${g.id} links to ${m[1]}`).toContain(m[1]);
      }
    }
    expect(interpolateDocTokens("[Stripe](guide:billing)", { docsOrigin: "https://docs.example.com" })).toBe("[Stripe](https://docs.example.com/billing)");
    expect(renderDocGuideMarkdown("ecommerce-mor")).toContain("[Creem](https://docs.openfiliate.com/creem)");
  });

  it("agent skills only point at articles that exist", () => {
    const skillFiles = readdirSync(new URL("../skills/", import.meta.url), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => readFileSync(new URL(`../skills/${d.name}/SKILL.md`, import.meta.url), "utf8"));
    skillFiles.push(readFileSync(new URL("../packages/core/src/agent-skills.ts", import.meta.url), "utf8"));
    for (const text of skillFiles) {
      for (const m of text.matchAll(/(?:docs\.openfiliate\.com|\$\{c\.docsOrigin\})\/([a-z0-9-]+)\.md/g)) {
        expect(DOC_GUIDE_IDS as readonly string[], `skill links to ${m[1]}.md`).toContain(m[1]);
      }
    }
  });

  it("resolves every alias to exactly one article", () => {
    const ids = new Set(DOC_GUIDES_CATALOG.map((g) => g.id as string));
    const seen = new Map<string, string>();
    for (const g of DOC_GUIDES_CATALOG) {
      for (const raw of g.aliases) {
        const a = raw.toLowerCase();
        expect(ids.has(a) && a !== g.id, `alias ${a} on ${g.id} is another article's id`).toBe(false);
        expect(seen.get(a), `alias ${a} on both ${seen.get(a)} and ${g.id}`).toBeUndefined();
        seen.set(a, g.id);
      }
    }
  });

  it("search ranks the article that matches every word, weighting rare words over common ones", () => {
    expect(searchDocCatalog("StoreKit 2", 1)[0]?.guideId).toBe("app-store");
    expect(searchDocCatalog("refund clawback", 1)[0]?.guideId).toBe("billing");
    expect(searchDocCatalog("python sdk", 1)[0]?.guideId).toBe("sdk-python");
    expect(searchDocCatalog("creem", 1)[0]?.guideId).toBe("creem");
    expect(searchDocCatalog("custom domain", 1)[0]?.guideId).toBe("domains");
    expect(searchDocCatalog("   ", 5)).toHaveLength(5);
    expect(searchDocCatalog("!!", 5)).toEqual([]);
    // Short words match at word starts only.
    const pay = parseDocsQuery("pay")!.matchers[0]!;
    expect(pay("payout schedule")).toBe(1);
    expect(pay("repayment")).toBe(0);
    expect(searchOssDocCatalog("SETUP_TOKEN", 1)[0]?.guideId).toBe("oss-quickstart");
  });

  it("every docs article section is translated into all 9 languages (run scripts/docs-i18n after editing)", () => {
    const langs = ["de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"];
    for (const lang of langs) {
      const pack = SPLIT_SECTION_OVERLAYS[lang];
      expect(pack, lang).toBeDefined();
      for (const g of DOC_GUIDES_CATALOG) {
        const tr = pack![g.id]?.sections ?? {};
        expect(Object.keys(tr).sort(), `${lang}/${g.id}`).toEqual(g.sections.map((x) => x.id).sort());
        for (const sec of g.sections) {
          expect(tr[sec.id]!.paragraphs.length, `${lang}/${g.id}#${sec.id} paragraphs`).toBe(sec.paragraphs.length);
          expect(tr[sec.id]!.steps?.length ?? 0, `${lang}/${g.id}#${sec.id} steps`).toBe(sec.steps?.length ?? 0);
        }
      }
    }
  });

  it("gives every error code a unique link target (the API's doc_url is /errors#<code>) in all 10 languages", () => {
    const anchorsFor = (loc: string) =>
      getDocGuideById("errors", loc).sections.flatMap((s) => (s.table ? s.table.rows.flatMap((r) => docTableRowAnchors(s.table!, r)) : []));
    const en = anchorsFor("en");
    expect(new Set(en).size).toBe(en.length);
    for (const code of ["invalid_api_key", "validation_failed", "idempotency_key_reused", "invalid_signature", "rate_limited", "internal_error"]) {
      expect(en, code).toContain(code);
    }
    for (const loc of ["de", "fr", "es", "pt-BR", "ja", "ko", "zh-CN", "zh-TW", "ar"]) expect(anchorsFor(loc), loc).toEqual(en);
    // The Markdown copy stays plain: no HTML anchors.
    expect(renderDocGuideMarkdown("errors")).not.toMatch(/<span|<a id=/);
  });

  it("the lightweight slug map (loaded on every page) matches the catalog's ids and aliases", () => {
    const expected: Record<string, string> = {};
    for (const g of DOC_GUIDES_CATALOG) {
      expected[g.id.toLowerCase()] = g.id;
      for (const a of g.aliases) expected[a.toLowerCase()] = g.id;
    }
    // If this fails after editing aliases, copy `expected` into DOC_GUIDE_SLUG_MAP in docs-ids.ts.
    expect(DOC_GUIDE_SLUG_MAP).toEqual(expected);
  });
});
