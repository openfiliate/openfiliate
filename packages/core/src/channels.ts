/**
 * Traffic channel of a partner click, from its campaign tags and referrer, following the rule order of
 * Google Analytics 4's default channel group (paid before organic; shopping, social, video, search;
 * then AI assistants, email, SMS, referral, direct). The source lists are a curated subset of the
 * largest sites in each category; `CHANNEL_RULES_VERSION` changes whenever a rule or list does, and
 * each click stores the version it was classified with. Pure function, no I/O.
 */

export const CHANNEL_RULES_VERSION = 1;

export type TrafficChannel =
  | "paid_search"
  | "paid_social"
  | "paid_video"
  | "paid_shopping"
  | "display"
  | "paid_other"
  | "organic_search"
  | "organic_social"
  | "organic_video"
  | "organic_shopping"
  | "ai_assistant"
  | "email"
  | "sms"
  | "referral"
  | "direct";

export const TRAFFIC_CHANNELS: readonly TrafficChannel[] = [
  "paid_search",
  "paid_social",
  "paid_video",
  "paid_shopping",
  "display",
  "paid_other",
  "organic_search",
  "organic_social",
  "organic_video",
  "organic_shopping",
  "ai_assistant",
  "email",
  "sms",
  "referral",
  "direct",
];

const SEARCH = [
  "google", "bing", "yahoo", "duckduckgo", "baidu", "yandex", "naver", "ecosia", "startpage", "search.brave.com", "seznam",
  "qwant", "sogou", "so.com", "daum", "yahoo.co.jp", "ask.com", "aol", "kagi.com",
];
const SOCIAL = [
  "facebook", "fb.com", "instagram", "x.com", "twitter", "t.co", "linkedin", "lnkd.in", "reddit", "pinterest", "tiktok",
  "threads.net", "threads.com", "bsky.app", "snapchat", "discord", "telegram", "t.me", "whatsapp", "wa.me", "weibo", "vk.com",
  "quora", "tumblr", "mastodon", "medium.com", "substack.com", "line.me", "kakao", "xiaohongshu", "douyin", "producthunt.com",
  "news.ycombinator.com", "lemon8-app",
];
const VIDEO = ["youtube", "youtu.be", "vimeo", "twitch", "dailymotion", "bilibili", "rumble", "kick.com", "wistia"];
const SHOPPING = ["amazon", "ebay", "etsy", "walmart", "aliexpress", "shopping.google", "temu", "shopee", "mercadolibre", "rakuten"];
const AI = [
  "chatgpt.com", "chat.openai.com", "openai.com", "perplexity.ai", "gemini.google.com", "bard.google.com", "claude.ai",
  "copilot.microsoft.com", "you.com", "phind.com", "deepseek.com", "chat.deepseek.com", "meta.ai", "grok.com", "poe.com",
  "chat.mistral.ai", "kimi.moonshot.cn", "kimi.com",
];
const WEBMAIL = ["mail.google.com", "outlook.live.com", "outlook.office.com", "mail.yahoo.com", "mail.proton.me", "mail.yandex", "mail.aol.com", "icloud.com"];

const norm = (v: string | null | undefined) => (v ?? "").trim().toLowerCase();

/** `foo` matches the bare word as a domain label (`google`, `google.co.uk`, `www.google.com`); dotted entries match the domain or a subdomain. */
function inList(source: string, list: readonly string[]): boolean {
  if (!source) return false;
  const host = source.replace(/^www\./, "");
  for (const entry of list) {
    if (entry.includes(".")) {
      if (host === entry || host.endsWith(`.${entry}`)) return true;
    } else if (host === entry || host.split(".").includes(entry)) return true;
  }
  return false;
}

const PAID_MEDIUM = /^(.*cp.*|ppc|retargeting|paid.*)$/;
const DISPLAY_MEDIUM = /^(display|banner|expandable|interstitial|cpm)$/;
const SOCIAL_MEDIUM = /^(social|social-network|social-media|sm|social network|social media)$/;
const EMAIL_RE = /^(email|e-mail|e_mail|e mail)$/;

/**
 * The channel of a click. `referrerDomain` is the visitor's referring host (null when the browser sent
 * none); `utmSource` / `utmMedium` are the link's campaign tags.
 */
export function classifyTrafficChannel(input: { utmSource?: string | null; utmMedium?: string | null; utmCampaign?: string | null; referrerDomain?: string | null }): TrafficChannel {
  const medium = norm(input.utmMedium);
  const campaign = norm(input.utmCampaign);
  const referrer = norm(input.referrerDomain);
  const source = norm(input.utmSource) || referrer;
  // Webmail hosts (mail.google.com) are email, never their parent site's search or social.
  const isWebmail = inList(referrer, WEBMAIL) && !norm(input.utmSource);
  const isSearch = !isWebmail && inList(source, SEARCH);
  const isSocial = !isWebmail && inList(source, SOCIAL);
  const isVideo = inList(source, VIDEO);
  const isShopping = inList(source, SHOPPING) || /^(.*(([^a-df-z]|^)shop|shopping).*)$/.test(campaign);

  if (!source && (!medium || medium === "(none)" || medium === "(not set)")) return "direct";
  if (PAID_MEDIUM.test(medium)) {
    if (isShopping) return "paid_shopping";
    if (isSearch) return "paid_search";
    if (isSocial) return "paid_social";
    if (isVideo) return "paid_video";
  }
  if (DISPLAY_MEDIUM.test(medium)) return "display";
  if (PAID_MEDIUM.test(medium)) return "paid_other";
  if (isShopping) return "organic_shopping";
  if (isSocial || SOCIAL_MEDIUM.test(medium)) return "organic_social";
  if (isVideo || medium.includes("video")) return "organic_video";
  if (isSearch || medium === "organic") return "organic_search";
  if (medium === "ai-assistant" || inList(source, AI)) return "ai_assistant";
  if (EMAIL_RE.test(source) || EMAIL_RE.test(medium) || isWebmail) return "email";
  if (medium === "sms" || source === "sms") return "sms";
  if (medium === "referral" || medium === "app" || medium === "link" || referrer) return "referral";
  return source ? "referral" : "direct";
}

/**
 * Countries where storing a partner click id in the visitor's browser needs consent (ePrivacy
 * Art. 5(3) and its national laws, GDPR): the EEA (EU 27, Iceland, Liechtenstein, Norway), the
 * United Kingdom and Switzerland. ISO 3166-1 alpha-2, as in the clicks' country_code.
 */
export const CONSENT_REQUIRED_COUNTRIES: readonly string[] = [
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL",
  "PT", "RO", "SK", "SI", "ES", "SE", "IS", "LI", "NO", "GB", "CH",
];

/** A country code someone sent us (ISO 3166-1 alpha-2, or the edge's `XX` / `T1`), in capitals; anything else is null. */
export function statedCountryCode(value: unknown): string | null {
  const c = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z][A-Z0-9]$/.test(c) ? c : null;
}

/**
 * Whether a visitor's click id may only be stored after consent, from the edge's country code
 * (Cloudflare `CF-IPCountry`). Unknown (`XX`) and Tor (`T1`) count as needing consent; a request with
 * no country header at all (local development, a proxy without geolocation) does not.
 */
export function visitorNeedsConsent(countryHeader: string | null | undefined): boolean {
  if (countryHeader == null) return false;
  const c = countryHeader.trim().toUpperCase();
  if (!c) return false;
  return c === "XX" || c === "T1" || CONSENT_REQUIRED_COUNTRIES.includes(c);
}
