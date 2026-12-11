/**
 * Partner-chosen referral handles and short-link slugs appear in public URLs
 * (`/r/{slug}`, `?via={handle}`). Self-service partners must not be able to claim names that
 * impersonate the merchant or the platform ("official", "support", the brand itself), which is
 * how slug squatting is used to mislead customers and to divert brand traffic.
 *
 * Merchant staff can still assign any slug; this policy applies to partner self-service only.
 */
const RESERVED_SLUGS = new Set([
  "admin", "administrator", "api", "app", "billing", "blog", "brand", "careers", "checkout", "contact",
  "coupon", "coupons", "deal", "deals", "discount", "discounts", "docs", "help", "home", "info", "jobs",
  "legal", "login", "logout", "mail", "news", "offer", "offers", "official", "partner", "partners",
  "portal", "press", "pricing", "privacy", "promo", "promos", "register", "root", "sale", "security",
  "settings", "shop", "signin", "signup", "staff", "status", "store", "support", "team", "terms",
  "verify", "verified", "www",
]);

/**
 * Folds common look-alike spellings so "0fficial", "supp0rt" or "acm3" are compared as
 * "official", "support" and "acme". Slugs are already limited to [a-z0-9_-], so Unicode
 * homoglyphs cannot occur; digit-for-letter swaps are the remaining trick.
 */
export function foldLookalikes(v: string): string {
  return v
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/0/g, "o")
    .replace(/1/g, "l")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/8/g, "b")
    .replace(/vv/g, "w")
    .replace(/rn/g, "m");
}

/** Distinctive words of a brand: program name words and the landing domain's main label. */
export function brandTermsFor(programName: string | null | undefined, landingUrl: string | null | undefined): string[] {
  const terms = new Set<string>();
  for (const w of (programName ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length >= 4 && !["program", "partner", "partners", "affiliate", "affiliates", "referral"].includes(w)) terms.add(w);
  }
  try {
    const host = new URL(landingUrl ?? "").hostname.toLowerCase().replace(/^www\./, "");
    const label = host.split(".")[0] ?? "";
    if (label.length >= 4) terms.add(label.replace(/[^a-z0-9]/g, ""));
  } catch {
    // no landing URL: program name words only
  }
  return [...terms].filter(Boolean);
}

/** Returns a user-facing reason when a partner may not use this slug, otherwise null. */
export function partnerSlugPolicyError(
  slug: string,
  brandTerms: string[] = [],
  opts: { protectedTerms?: string[] } = {},
): string | null {
  const s = slug.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!s) return "Choose a name with letters or numbers.";
  const folded = foldLookalikes(slug);
  const foldedReserved = (w: string) => RESERVED_SLUGS.has(w) || [...RESERVED_SLUGS].some((r) => foldLookalikes(r) === w);
  if (RESERVED_SLUGS.has(s) || RESERVED_SLUGS.has(slug.toLowerCase()) || foldedReserved(folded)) {
    return `"${slug}" is reserved. Please choose a more personal name, e.g. your channel or handle.`;
  }
  for (const term of brandTerms) {
    const t = foldLookalikes(term);
    if (t.length >= 4 && (folded === t || folded.startsWith(`${t}official`) || folded === `official${t}` || folded === `${t}support`)) {
      return `"${slug}" looks like the brand's own name. Please use your own name or handle so customers know who referred them.`;
    }
  }
  // Terms the merchant protects (trademarks, product or competitor names) may not appear anywhere.
  for (const term of opts.protectedTerms ?? []) {
    const t = foldLookalikes(term);
    if (t.length >= 2 && folded.includes(t)) {
      return `"${slug}" contains a protected name ("${term}"). Please choose a different name.`;
    }
  }
  return null;
}

/** Parses a program's stored protected terms (JSON array) safely. */
export function parseProtectedSlugTerms(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 50) : [];
  } catch {
    return [];
  }
}
