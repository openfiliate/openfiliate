/**
 * A program's public recruiting page (shown above the partner sign-up form): a hero, about text,
 * features, an earnings calculator and FAQs. Rewards come from the program's real commission terms,
 * never from this content. Everything is plain text (rendered as text, never as HTML).
 */
export interface ProgramLandingPage {
  enabled: boolean;
  hero: { label: string; title: string; intro: string };
  about: string;
  features: string[];
  faqs: Array<{ q: string; a: string }>;
  calculator: { enabled: boolean; averageSaleMinor: number };
}

export const EMPTY_LANDING_PAGE: ProgramLandingPage = {
  enabled: false,
  hero: { label: "", title: "", intro: "" },
  about: "",
  features: [],
  faqs: [],
  calculator: { enabled: false, averageSaleMinor: 0 },
};

const text = (v: unknown, max: number): string =>
  typeof v === "string"
    ? v
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
        .replace(/\r\n/g, "\n")
        .trim()
        .slice(0, max)
    : "";

/**
 * Cleans untrusted input (a brand's edit or an AI draft) into a valid page: unknown fields dropped,
 * text trimmed and length-limited, at most 12 features and 15 FAQs.
 */
export function sanitizeLandingPage(raw: unknown): ProgramLandingPage {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const hero = o.hero && typeof o.hero === "object" ? (o.hero as Record<string, unknown>) : {};
  const calc = o.calculator && typeof o.calculator === "object" ? (o.calculator as Record<string, unknown>) : {};
  const avg = Math.round(Number(calc.averageSaleMinor));
  return {
    enabled: o.enabled === true,
    hero: { label: text(hero.label, 40), title: text(hero.title, 120), intro: text(hero.intro, 600) },
    about: text(o.about, 2000),
    features: (Array.isArray(o.features) ? o.features : [])
      .map((f) => text(f, 200))
      .filter(Boolean)
      .slice(0, 12),
    faqs: (Array.isArray(o.faqs) ? o.faqs : [])
      .map((f) => {
        const r = f && typeof f === "object" ? (f as Record<string, unknown>) : {};
        return { q: text(r.q, 200), a: text(r.a, 1200) };
      })
      .filter((f) => f.q && f.a)
      .slice(0, 15),
    calculator: {
      enabled: calc.enabled === true,
      averageSaleMinor: Number.isSafeInteger(avg) && avg > 0 && avg <= 100_000_000 ? avg : 0,
    },
  };
}

/** Parses the stored JSON; anything unreadable is an empty, disabled page. */
export function parseLandingPage(stored: string | null | undefined): ProgramLandingPage {
  if (!stored) return EMPTY_LANDING_PAGE;
  try {
    return sanitizeLandingPage(JSON.parse(stored));
  } catch {
    return EMPTY_LANDING_PAGE;
  }
}

/** Text of a web page for an AI draft: scripts, styles and tags removed, whitespace collapsed. */
export function extractReadableText(html: string, max = 6000): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}
