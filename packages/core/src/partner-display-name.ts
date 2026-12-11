/**
 * Names partners type when they sign up are shown in emails (to the brand and in partner emails),
 * so they must not carry links: no URLs, no "www." and nothing that looks like a domain.
 */
export const PARTNER_DISPLAY_NAME_MAX_LENGTH = 80;

// Zero-width and invisible joiners someone could slip between "evil" and ".com".
// Every default-ignorable and format character (zero-width spaces, joiners, bidi controls, variation
// selectors, the combining grapheme joiner…), not a hand-picked list.
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;
// Dots NFKC leaves alone (ideographic full stops) and the obfuscated "[.]" / "(.)" / "[dot]" forms.
const DOT_VARIANTS = /\u3002|\u0589|\u06D4|\u0701|\u0702|\u1362|\u166E|\uA4FF|\uA60E|\uA6F3|\[\s*(?:\.|dot)\s*\]|\(\s*(?:\.|dot)\s*\)|\{\s*(?:\.|dot)\s*\}/gi;
const URL_LIKE = /(https?:|:\/\/|www\.)/i;
// "label.label...tld": letters/digits/hyphens before a dot and letters right after it, no space in between.
const DOMAIN_CANDIDATE = /([\p{L}\p{N}-]+)((?:\.[\p{L}\p{N}-]+)*)\.(\p{L}+)/gu;

/** Common top-level domains (gTLDs and frequently abused ones). Two-letter country codes are handled separately. */
const COMMON_TLDS = new Set([
  "com", "net", "org", "io", "co", "app", "dev", "xyz", "ru", "cn", "info", "biz", "me", "ly", "gg", "tk", "top",
  "shop", "site", "online", "link", "click", "ai", "uk", "de", "us", "eu", "tv", "cc", "ws", "to", "so", "sh",
  "store", "live", "pro", "club", "vip", "fun", "icu", "cfd", "sbs", "win", "bid", "buzz", "cam", "lol", "rest",
  "work", "website", "space", "tech", "page", "blog", "news", "email", "mobi", "name", "gov", "edu", "ml", "ga",
  "cf", "gq", "pw", "su", "money", "cash", "finance", "loan", "bank", "pay", "crypto", "art", "media", "social",
]);

/** The name as a mail client would show it: Unicode-normalized, invisible characters and dot tricks undone. */
function normalizeForCheck(name: string): string {
  return name.normalize("NFKC").replace(INVISIBLE, "").replace(DOT_VARIANTS, ".");
}

/** True when the text contains something a reader (or a mail client) would take for a web address. */
function containsWebAddress(text: string): boolean {
  if (URL_LIKE.test(text)) return true;
  for (const m of text.matchAll(DOMAIN_CANDIDATE)) {
    const label = m[1] ?? "";
    const middle = m[2] ?? "";
    const tld = m[3] ?? "";
    const tldLower = tld.toLowerCase();
    if (tld.length < 2) continue;
    // A known TLD in any case: evil.com, Evil.Com, paypa1.co/x, evil.co.uk.
    if (COMMON_TLDS.has(tldLower)) return true;
    // More than one dot, or digits / hyphens in the name part, look like a hostname ("J.R.Smith" doesn't).
    const domainishLabel = label.length >= 3 || /[\p{N}-]/u.test(label + middle);
    // A two-letter ending after a real-looking name is a country domain (acme.fr), but "B.Sc" is a degree.
    if (tld.length === 2 && domainishLabel) return true;
    // An all-lowercase ending (acme.shopping) is how domains are written; "Dr.Smith" or "Mr.Beast"
    // (a capitalized word, not a known TLD) is a name.
    const hasCase = tld !== tldLower || tld !== tld.toUpperCase();
    if (hasCase && tld === tldLower && (label.length >= 2 || middle !== "")) return true;
  }
  return false;
}

/**
 * The validation message for a partner-supplied display name, or null when it is fine.
 * An empty name is left to the caller (most flows fall back to the email's local part).
 */
export function partnerDisplayNameError(name: unknown): string | null {
  if (name === undefined || name === null) return null;
  if (typeof name !== "string") return "Your name must be text.";
  const clean = normalizeForCheck(name).trim();
  if (!clean) return null;
  if (clean.length > PARTNER_DISPLAY_NAME_MAX_LENGTH || name.trim().length > PARTNER_DISPLAY_NAME_MAX_LENGTH) {
    return `Your name can be at most ${PARTNER_DISPLAY_NAME_MAX_LENGTH} characters.`;
  }
  if (/[\r\n\u0000<>]/.test(clean) || containsWebAddress(clean)) {
    return "Your name can't contain a web address or a domain (like example.com). Use your name or your brand's name.";
  }
  return null;
}

/** Number of characters as a reader counts them (code points, so an emoji is one, never split). */
function charCount(text: string): number {
  return Array.from(text).length;
}

/**
 * The validation message for a partner name a merchant sets (console / public API), or null when it
 * is fine. Same length limit as partner-typed names (`PARTNER_DISPLAY_NAME_MAX_LENGTH`, counted after
 * Unicode normalization with invisible characters removed) and no line breaks / control characters;
 * the web-address rule is left to partner-typed names. An empty name is left to the caller.
 */
export function merchantPartnerDisplayNameError(name: unknown, field = "displayName"): string | null {
  if (name === undefined || name === null) return null;
  if (typeof name !== "string") return `${field} must be text.`;
  if (/[\u0000-\u001f\u007f]/.test(name)) return `${field} can't contain line breaks or control characters.`;
  if (charCount(name.normalize("NFKC").replace(INVISIBLE, "").trim()) > PARTNER_DISPLAY_NAME_MAX_LENGTH) {
    return `${field} can be at most ${PARTNER_DISPLAY_NAME_MAX_LENGTH} characters.`;
  }
  return null;
}

/**
 * A partner name from a source that can't be asked to retype it (imports, provider webhooks, store
 * plugins): control and invisible characters removed, whitespace collapsed, and cut to
 * `PARTNER_DISPLAY_NAME_MAX_LENGTH` characters (never in the middle of a character). Returns "" when
 * nothing is left, so the caller can fall back (for example to the email's local part).
 */
export function clampPartnerDisplayName(name: unknown): string {
  if (typeof name !== "string") return "";
  const clean = name
    .normalize("NFKC")
    .replace(INVISIBLE, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(clean).slice(0, PARTNER_DISPLAY_NAME_MAX_LENGTH).join("").trim();
}

/**
 * A safe display name from a name we did not ask the person to type (e.g. their Google profile, or a
 * name saved before the rule existed): web-address-looking words are dropped and it is cut to the
 * maximum length instead of refusing the sign-in. Returns "" when nothing usable is left, so the
 * caller can fall back (for example to the email's local part).
 */
export function sanitizePartnerDisplayName(name: unknown): string {
  if (typeof name !== "string") return "";
  const words = normalizeForCheck(name)
    .replace(/[\r\n\u0000<>]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !containsWebAddress(w));
  let out = "";
  for (const w of words) {
    const next = out ? `${out} ${w}` : w;
    if (next.length > PARTNER_DISPLAY_NAME_MAX_LENGTH) break;
    out = next;
  }
  if (!out && words[0]) out = words[0].slice(0, PARTNER_DISPLAY_NAME_MAX_LENGTH);
  out = out.trim();
  return partnerDisplayNameError(out) ? "" : out;
}
