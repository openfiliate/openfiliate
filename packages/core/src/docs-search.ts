/**
 * Shared relevance helpers for the docs search (Cloud and self-hosted editions).
 *
 * - Rare words count more than common ones (inverse document frequency), so "StoreKit" outweighs "2"
 *   and "paypal" outweighs "pay".
 * - Results that match every word of the query beat results that match only some of them.
 * - Very short Latin words ("2", "id", "pay") match only at the start of a word, never inside one
 *   ("pay" no longer matches "repayment"; it still matches "payout").
 */

export interface DocsQuery {
  phrase: string;
  terms: string[];
  /** Match strength per term: 1 = found, 0 = not found, in between = part of a CJK word found. */
  matchers: Array<(text: string) => number>;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function parseDocsQuery(query: string): DocsQuery | null {
  const phrase = query.trim().toLowerCase().replace(/\s+/g, " ");
  if (!phrase) return null;
  // Drop punctuation-only tokens; keep the whole phrase as one term for CJK queries without spaces.
  const terms = [...new Set(phrase.split(" ").filter((t) => /[\p{L}\p{N}]/u.test(t)))];
  if (terms.length === 0) return null;
  const matchers = terms.map((term) => {
    // Chinese, Japanese and Korean have no spaces between words, so match on overlapping character
    // pairs: "复式记账" also finds "复式账本" text when most of its pairs appear.
    const cjk = term.replace(/[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, "");
    if (cjk.length >= 3 && cjk.length === term.length) {
      const pairs = [...new Set(Array.from({ length: cjk.length - 1 }, (_v, i) => cjk.slice(i, i + 2)))];
      return (text: string) => {
        if (text.includes(term)) return 1;
        const share = pairs.filter((p) => text.includes(p)).length / pairs.length;
        return share >= 0.3 ? share : 0;
      };
    }
    if (/^[a-z0-9]{1,3}$/.test(term)) {
      const rx = new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}`);
      return (text: string) => (rx.test(text) ? 1 : 0);
    }
    return (text: string) => (text.includes(term) ? 1 : 0);
  });
  return { phrase, terms, matchers };
}

/** Weight per term from how many of the documents contain it (1 = in every document). */
export function docsTermWeights(q: DocsQuery, documents: ReadonlyArray<string>): number[] {
  const n = Math.max(1, documents.length);
  return q.matchers.map((m) => {
    const df = documents.reduce((acc, d) => acc + m(d), 0);
    return 1 + Math.log((n + 1) / (df + 1));
  });
}

/** Scales a raw score by the share of the query's words that matched (squared, so partial matches drop fast). */
export function withCoverage(rawScore: number, matchedTerms: number, totalTerms: number): number {
  // matchedTerms may be fractional (partly matched CJK words).
  if (rawScore <= 0 || matchedTerms <= 0) return 0;
  const coverage = matchedTerms / Math.max(1, totalTerms);
  return Math.round(rawScore * coverage * coverage * 10) / 10;
}
