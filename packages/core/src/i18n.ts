import localeConfigJson from "./locales/config.json" with { type: "json" };
import enJson from "./locales/en.json" with { type: "json" };
import zhCnJson from "./locales/zh-CN.json" with { type: "json" };
import zhTwJson from "./locales/zh-TW.json" with { type: "json" };
import jaJson from "./locales/ja.json" with { type: "json" };
import koJson from "./locales/ko.json" with { type: "json" };
import esJson from "./locales/es.json" with { type: "json" };
import frJson from "./locales/fr.json" with { type: "json" };
import deJson from "./locales/de.json" with { type: "json" };
import ptBrJson from "./locales/pt-BR.json" with { type: "json" };
import arJson from "./locales/ar.json" with { type: "json" };
import { getCurrencyMinorExponent } from "./money.js";

export type SupportedLocaleCode =
  | "en"
  | "zh-CN"
  | "zh-TW"
  | "ja"
  | "ko"
  | "es"
  | "fr"
  | "de"
  | "pt-BR"
  | "ar";

export interface LocaleDefinition {
  code: SupportedLocaleCode;
  label: string;
  nativeLabel: string;
  intlLocale: string;
  dir: "ltr" | "rtl";
  enabled: boolean;
}

export type LocalePrefixStrategy = "as-needed" | "always" | "never";

export interface I18nConfigFile {
  defaultLocale: SupportedLocaleCode;
  fallbackLocale: SupportedLocaleCode;
  localePrefix?: LocalePrefixStrategy;
  queryParam: string;
  cookieName: string;
  storageKey: string;
  headerName: string;
  locales: LocaleDefinition[];
}

export type TranslationTree = {
  [key: string]: string | TranslationTree;
};

export const CORE_LOCALE_CONFIG: I18nConfigFile = localeConfigJson as I18nConfigFile;

export const CORE_LOCALE_CATALOGS: Record<SupportedLocaleCode, TranslationTree> = {
  en: enJson as TranslationTree,
  "zh-CN": zhCnJson as TranslationTree,
  "zh-TW": zhTwJson as TranslationTree,
  ja: jaJson as TranslationTree,
  ko: koJson as TranslationTree,
  es: esJson as TranslationTree,
  fr: frJson as TranslationTree,
  de: deJson as TranslationTree,
  "pt-BR": ptBrJson as TranslationTree,
  ar: arJson as TranslationTree,
};

export function getEnabledLocales(config: I18nConfigFile = CORE_LOCALE_CONFIG): LocaleDefinition[] {
  return config.locales.filter((l) => l.enabled);
}

export function getLocaleDefinition(
  locale?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): LocaleDefinition {
  const normalized = normalizeLocale(locale, config);
  return (
    config.locales.find((l) => l.code === normalized) ??
    config.locales.find((l) => l.code === config.defaultLocale) ??
    config.locales[0]!
  );
}

export function getLocaleDirection(
  locale?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): "ltr" | "rtl" {
  return getLocaleDefinition(locale, config).dir;
}

/**
 * Normalizes BCP-47 tags (`zh`, `zh-Hans`, `zh-HK`, `pt`, `es-MX`, `ja-JP`, `ar-AE`, etc.)
 * to an enabled locale in `config.json`, falling back cleanly to `config.defaultLocale`.
 */
export function normalizeLocale(
  raw?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): SupportedLocaleCode {
  if (!raw || typeof raw !== "string") return config.defaultLocale;
  const enabled = getEnabledLocales(config);
  const enabledMap = new Map(enabled.map((l) => [l.code.toLowerCase(), l.code]));
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return config.defaultLocale;

  const lower = cleaned.toLowerCase();
  const exact = enabledMap.get(lower);
  if (exact) return exact;

  if (lower.startsWith("zh")) {
    if (
      lower.includes("tw") ||
      lower.includes("hk") ||
      lower.includes("mo") ||
      lower.includes("hant")
    ) {
      if (enabledMap.has("zh-tw")) return "zh-TW";
    }
    if (enabledMap.has("zh-cn")) return "zh-CN";
  }

  if (lower.startsWith("pt")) {
    if (enabledMap.has("pt-br")) return "pt-BR";
  }

  const primary = lower.split("-")[0] ?? "";
  const byPrimary = enabled.find((l) => l.code.toLowerCase() === primary || l.code.toLowerCase().startsWith(`${primary}-`));
  if (byPrimary) return byPrimary.code;

  return config.defaultLocale;
}

export function isExplicitlySupportedLocale(
  raw?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): boolean {
  if (!raw || typeof raw !== "string") return false;
  const cleaned = raw.trim().replace(/_/g, "-").toLowerCase();
  if (!cleaned) return false;
  const enabled = getEnabledLocales(config);
  const primary = cleaned.split("-")[0] ?? "";
  return enabled.some(
    (l) =>
      l.code.toLowerCase() === cleaned ||
      l.code.toLowerCase() === primary ||
      l.code.toLowerCase().startsWith(`${primary}-`),
  );
}

/**
 * Parses HTTP `Accept-Language` quality weights (e.g. `ja,en-US;q=0.9,en;q=0.8`).
 */
export function parseAcceptLanguageHeader(
  headerValue?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): SupportedLocaleCode | null {
  if (!headerValue) return null;
  const candidates = headerValue
    .split(",")
    .map((part, idx) => {
      const [tagRaw, ...params] = part.trim().split(";");
      const tag = (tagRaw ?? "").trim();
      let q = 1;
      for (const p of params) {
        const [k, v] = p.trim().split("=");
        if (k === "q" && v) {
          const parsed = Number.parseFloat(v);
          if (!Number.isNaN(parsed)) q = parsed;
        }
      }
      return { tag, q, idx };
    })
    .filter((c) => c.tag && c.tag !== "*" && c.q > 0)
    .sort((a, b) => (b.q !== a.q ? b.q - a.q : a.idx - b.idx));

  for (const c of candidates) {
    if (isExplicitlySupportedLocale(c.tag, config)) {
      return normalizeLocale(c.tag, config);
    }
  }
  return null;
}

export function readCookieValue(cookieHeader: string | null | undefined, cookieName: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === cookieName) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return part.slice(eq + 1).trim();
      }
    }
  }
  return null;
}

const PATH_LOCALE_ALIASES: Record<string, SupportedLocaleCode> = {
  en: "en",
  "en-us": "en",
  "en-gb": "en",
  "zh-cn": "zh-CN",
  "zh-hans": "zh-CN",
  zh: "zh-CN",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-TW",
  "zh-mo": "zh-TW",
  "zh-hant": "zh-TW",
  ja: "ja",
  "ja-jp": "ja",
  ko: "ko",
  "ko-kr": "ko",
  es: "es",
  "es-es": "es",
  "es-mx": "es",
  "es-419": "es",
  fr: "fr",
  "fr-fr": "fr",
  "fr-ca": "fr",
  de: "de",
  "de-de": "de",
  "de-at": "de",
  "de-ch": "de",
  "pt-br": "pt-BR",
  pt: "pt-BR",
  "pt-pt": "pt-BR",
  ar: "ar",
  "ar-sa": "ar",
  "ar-ae": "ar",
  "ar-eg": "ar",
};

export function isNonLocalizableBackendPath(pathname: string): boolean {
  const clean = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (clean === "/control/oauth/authorize") return false;
  return (
    clean.startsWith("/api/") ||
    clean === "/api" ||
    clean.startsWith("/control/") ||
    clean === "/control" ||
    clean.startsWith("/v1/") ||
    clean === "/v1" ||
    clean.startsWith("/portal/api/") ||
    clean.startsWith("/r/") ||
    clean.startsWith("/t/") ||
    clean.startsWith("/ws/") ||
    clean === "/mcp" ||
    clean.startsWith("/mcp/") ||
    clean === "/health" ||
    clean === "/of.js" ||
    clean === "/robots.txt" ||
    clean === "/sitemap.xml" ||
    clean === "/favicon.ico" ||
    clean === "/favicon.svg" ||
    clean === "/apple-touch-icon.png" ||
    clean === "/icon-192.png" ||
    clean === "/icon-512.png" ||
    clean === "/logo.svg" ||
    clean === "/logo-dark.svg" ||
    clean === "/mark.svg" ||
    clean === "/site.webmanifest" ||
    clean === "/og-card.png" ||
    clean.startsWith("/assets/") ||
    clean.startsWith("/skills/") ||
    clean.startsWith("/.well-known/")
  );
}

export interface ExtractedPathLocale {
  locale: SupportedLocaleCode | null;
  rawPrefix: string | null;
  strippedPath: string;
  isDefaultLocalePrefix: boolean;
  needsCanonicalRedirect: boolean;
}

/**
 * Parses URL path prefixes under the `as-needed` strategy (`defaultLocale = "en"` has no `/en` prefix;
 * secondary locales use `/{locale}` or `/{locale}/...`).
 */
export function extractLocaleFromPath(
  pathname: string,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): ExtractedPathLocale {
  const normalizedPath = singleSlashPath(pathname);
  if (normalizedPath === "/" || isNonLocalizableBackendPath(normalizedPath)) {
    return {
      locale: null,
      rawPrefix: null,
      strippedPath: normalizedPath,
      isDefaultLocalePrefix: false,
      needsCanonicalRedirect: false,
    };
  }

  const secondSlash = normalizedPath.indexOf("/", 1);
  const rawSeg = secondSlash === -1 ? normalizedPath.slice(1) : normalizedPath.slice(1, secondSlash);
  const remainder = secondSlash === -1 ? "/" : normalizedPath.slice(secondSlash) || "/";
  const aliasKey = rawSeg.trim().replace(/_/g, "-").toLowerCase();
  const matched = PATH_LOCALE_ALIASES[aliasKey];
  const enabledSet = new Set(getEnabledLocales(config).map((l) => l.code));

  if (!matched || !enabledSet.has(matched) || isNonLocalizableBackendPath(remainder)) {
    return {
      locale: null,
      rawPrefix: null,
      strippedPath: normalizedPath,
      isDefaultLocalePrefix: false,
      needsCanonicalRedirect: false,
    };
  }

  const strippedPath = remainder.length > 1 && remainder.endsWith("/") ? remainder.slice(0, -1) : remainder;
  const isDefaultLocalePrefix = (config.localePrefix ?? "as-needed") === "as-needed" && matched === config.defaultLocale;
  const canonicalPath = localizePathname(strippedPath, matched, config);
  const needsCanonicalRedirect = isDefaultLocalePrefix || normalizedPath !== canonicalPath;

  return {
    locale: matched,
    rawPrefix: rawSeg,
    strippedPath,
    isDefaultLocalePrefix,
    needsCanonicalRedirect,
  };
}

/**
 * Formats a pathname using `localePrefix: "as-needed"`:
 * - Default locale (`en`): `/docs` -> `/docs`, `/` -> `/` (never `/en` or `/en/docs`)
 * - Secondary locales (`zh-CN`, `ja`, `ar`, ...): `/docs` -> `/ja/docs`, `/` -> `/ja`
 */
/** A path with one leading slash and no empty segments: `/en//evil.example` must never become `//evil.example`, which browsers read as another site. */
function singleSlashPath(pathname: string | null | undefined): string {
  return `/${pathname ?? ""}`.replace(/\/{2,}/g, "/");
}

export function localizePathname(
  pathname: string,
  locale?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): string {
  const rawPath = singleSlashPath(pathname);
  if (isNonLocalizableBackendPath(rawPath)) return rawPath;

  // Strip any existing locale segment cleanly without recursing into localizePathname
  let base = rawPath;
  if (rawPath !== "/") {
    const secondSlash = rawPath.indexOf("/", 1);
    const seg = secondSlash === -1 ? rawPath.slice(1) : rawPath.slice(1, secondSlash);
    const rest = secondSlash === -1 ? "/" : rawPath.slice(secondSlash) || "/";
    const candidate = PATH_LOCALE_ALIASES[seg.trim().replace(/_/g, "-").toLowerCase()];
    if (candidate && !isNonLocalizableBackendPath(rest)) {
      base = rest;
    }
  }
  if (base.length > 1 && base.endsWith("/")) {
    base = base.slice(0, -1);
  }

  const strategy = config.localePrefix ?? "as-needed";
  if (strategy === "never") return base;

  const target = normalizeLocale(locale, config);
  if (strategy === "as-needed" && target === config.defaultLocale) {
    return base;
  }
  return base === "/" ? `/${target}` : `/${target}${base}`;
}

/**
 * Formats a full internal href (`/docs?guide=quickstart#step1`) for a target locale under `as-needed` prefixing,
 * removing redundant `?lang=` query parameters unless `keepLangQuery` is set.
 */
export function localizeHref(
  href: string,
  locale?: string | null,
  opts?: { keepLangQuery?: boolean; config?: I18nConfigFile },
): string {
  const cfg = opts?.config ?? CORE_LOCALE_CONFIG;
  const trimmed = (href || "/").trim();
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:")
  ) {
    return trimmed;
  }
  const u = new URL(trimmed.startsWith("/") ? trimmed : `/${trimmed}`, "https://openfiliate.local");
  if (!opts?.keepLangQuery) {
    u.searchParams.delete(cfg.queryParam);
  }
  const nextPath = localizePathname(u.pathname, locale, cfg);
  const qs = u.searchParams.toString();
  return `${nextPath}${qs ? `?${qs}` : ""}${u.hash}`;
}

export interface HreflangAlternateLink {
  hreflang: string;
  href: string;
}

/**
 * Generates reciprocal `hreflang` alternate URLs across all enabled locales plus `x-default`
 * pointing to the clean unprefixed default-locale URL.
 */
export function buildHreflangAlternates(
  origin: string,
  pathname: string,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): HreflangAlternateLink[] {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const { strippedPath } = extractLocaleFromPath(pathname, config);
  const links: HreflangAlternateLink[] = getEnabledLocales(config).map((loc) => ({
    hreflang: loc.code,
    href: `${cleanOrigin}${localizePathname(strippedPath, loc.code, config)}`,
  }));
  links.push({
    hreflang: "x-default",
    href: `${cleanOrigin}${localizePathname(strippedPath, config.defaultLocale, config)}`,
  });
  return links;
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Renders `<link rel="canonical" ...>` + reciprocal `<link rel="alternate" hreflang="..." ...>` tags for `<head>`.
 */
export function renderHreflangHeadHtml(
  origin: string,
  pathname: string,
  activeLocale?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const { strippedPath } = extractLocaleFromPath(pathname, config);
  if (isNonLocalizableBackendPath(strippedPath)) return "";
  const canonicalHref = `${cleanOrigin}${localizePathname(strippedPath, activeLocale, config)}`;
  const alternates = buildHreflangAlternates(cleanOrigin, strippedPath, config);
  return [
    `<link rel="canonical" href="${escapeAttr(canonicalHref)}" data-of-i18n-seo="1" />`,
    ...alternates.map(
      (alt) =>
        `<link rel="alternate" hreflang="${escapeAttr(alt.hreflang)}" href="${escapeAttr(alt.href)}" data-of-i18n-seo="1" />`,
    ),
  ].join("");
}

/**
 * Resolves the active locale for any incoming HTTP Request in priority order:
 * 1. Explicit URL path prefix (`/zh-CN/...`, `/ja/...`, `/ar/...`)
 * 2. `?lang=` URL query parameter
 * 3. `X-OpenFiliate-Locale` request header
 * 4. `of_lang` cookie
 * 5. `Accept-Language` HTTP header
 * 6. Explicit fallback (e.g. program's `default_locale` when no `Accept-Language` matches)
 * 7. `config.defaultLocale` (`"en"`)
 */
export function resolveRequestLocale(
  request: Request,
  explicitFallbackLocale?: string | null,
  config: I18nConfigFile = CORE_LOCALE_CONFIG,
): { locale: SupportedLocaleCode; fromQueryParam: boolean } {
  try {
    const url = new URL(request.url);
    const pathLoc = extractLocaleFromPath(url.pathname, config);
    if (pathLoc.locale) {
      return { locale: pathLoc.locale, fromQueryParam: false };
    }
    const qLang = url.searchParams.get(config.queryParam);
    if (qLang && isExplicitlySupportedLocale(qLang, config)) {
      return { locale: normalizeLocale(qLang, config), fromQueryParam: true };
    }
  } catch {
    // ignore malformed URL
  }

  const hdrLang = request.headers.get(config.headerName);
  if (hdrLang && isExplicitlySupportedLocale(hdrLang, config)) {
    return { locale: normalizeLocale(hdrLang, config), fromQueryParam: false };
  }

  const cookieLang = readCookieValue(request.headers.get("Cookie"), config.cookieName);
  if (cookieLang && isExplicitlySupportedLocale(cookieLang, config)) {
    return { locale: normalizeLocale(cookieLang, config), fromQueryParam: false };
  }

  const acceptLang = parseAcceptLanguageHeader(request.headers.get("Accept-Language"), config);
  if (acceptLang) {
    return { locale: acceptLang, fromQueryParam: false };
  }

  if (explicitFallbackLocale && isExplicitlySupportedLocale(explicitFallbackLocale, config)) {
    return { locale: normalizeLocale(explicitFallbackLocale, config), fromQueryParam: false };
  }

  return { locale: config.defaultLocale, fromQueryParam: false };
}

export function lookupTranslationPath(tree: TranslationTree | undefined, dotKey: string): string | undefined {
  if (!tree) return undefined;
  if (typeof tree[dotKey] === "string") return tree[dotKey] as string;
  const segments = dotKey.split(".");
  let current: string | TranslationTree | undefined = tree;
  for (const seg of segments) {
    if (!current || typeof current === "string") return undefined;
    current = current[seg];
  }
  return typeof current === "string" ? current : undefined;
}

export function interpolateTemplate(
  template: string,
  vars?: Record<string, string | number | null | undefined>,
): string {
  if (!vars) return template;
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = vars[key];
    return val === undefined || val === null ? "" : String(val);
  });
}

/**
 * Custom per-program / per-workspace JSON overrides can be structured either as:
 * - `{ "zh-CN": { "portal.joinCta": "..." }, "en": { ... } }` (per-locale map), OR
 * - `{ "portal.joinCta": "..." }` (flat dot-key map applied to the default/active locale)
 */
export type CustomI18nOverrides = Record<string, string | Record<string, string | TranslationTree>>;

function resolveCustomOverride(
  overrides: CustomI18nOverrides | null | undefined,
  locale: SupportedLocaleCode,
  key: string,
): string | undefined {
  if (!overrides || typeof overrides !== "object") return undefined;
  const localeBucket = overrides[locale];
  if (localeBucket && typeof localeBucket === "object") {
    const hit = lookupTranslationPath(localeBucket as TranslationTree, key);
    if (hit !== undefined) return hit;
  }
  const direct = overrides[key];
  if (typeof direct === "string") return direct;
  return lookupTranslationPath(overrides as unknown as TranslationTree, key);
}

export function translateKey(opts: {
  locale?: string | null;
  key: string;
  vars?: Record<string, string | number | null | undefined>;
  extraCatalogs?: Partial<Record<SupportedLocaleCode, TranslationTree>>;
  overrides?: CustomI18nOverrides | null;
  defaultText?: string;
  config?: I18nConfigFile;
}): string {
  const cfg = opts.config ?? CORE_LOCALE_CONFIG;
  const loc = normalizeLocale(opts.locale, cfg);
  const fallback = cfg.fallbackLocale;

  const raw =
    resolveCustomOverride(opts.overrides, loc, opts.key) ??
    lookupTranslationPath(opts.extraCatalogs?.[loc], opts.key) ??
    lookupTranslationPath(CORE_LOCALE_CATALOGS[loc], opts.key) ??
    lookupTranslationPath(opts.extraCatalogs?.[fallback], opts.key) ??
    lookupTranslationPath(CORE_LOCALE_CATALOGS[fallback], opts.key) ??
    opts.defaultText ??
    opts.key;

  return interpolateTemplate(raw, opts.vars);
}

export function tForLocale(
  locale: string | null | undefined,
  key: string,
  vars?: Record<string, string | number | null | undefined>,
  overrides?: CustomI18nOverrides | null,
): string {
  return translateKey({ locale, key, vars, overrides });
}

/**
 * JSON that is safe inside an inline `<script>`: a value containing `</script>` (program texts are
 * written by the brand) can't end the script element and start its own.
 */
export function jsonForInlineScript(value: unknown): string {
  return (JSON.stringify(value) ?? "null").replace(/[<>&\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export function parseCustomI18nOverridesJson(raw?: string | null): CustomI18nOverrides {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as CustomI18nOverrides;
    }
  } catch {
    // ignore invalid JSON
  }
  return {};
}

export function formatLocalizedMoney(
  minor: number | null | undefined,
  currency = "USD",
  locale?: string | null,
): string {
  const ccy = (currency || "USD").trim().toUpperCase() || "USD";
  const exp = getCurrencyMinorExponent(ccy);
  const val = (minor ?? 0) / 10 ** exp;
  const intlLoc = getLocaleDefinition(locale).intlLocale;
  try {
    if (ccy === "USDC") {
      return `${new Intl.NumberFormat(intlLoc, {
        style: "decimal",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(val)} USDC`;
    }
    return new Intl.NumberFormat(intlLoc, {
      style: "currency",
      currency: ccy,
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).format(val);
  } catch {
    return `${ccy} ${val.toFixed(exp)}`;
  }
}

export function formatLocalizedDate(
  epochMs: number | null | undefined,
  locale?: string | null,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (!epochMs) return "—";
  const intlLoc = getLocaleDefinition(locale).intlLocale;
  try {
    return new Intl.DateTimeFormat(
      intlLoc,
      options ?? { year: "numeric", month: "short", day: "numeric" },
    ).format(new Date(epochMs));
  } catch {
    return new Date(epochMs).toISOString().slice(0, 10);
  }
}

export function flattenTranslationKeys(tree: TranslationTree, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(tree)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      keys.push(full);
    } else if (v && typeof v === "object") {
      keys.push(...flattenTranslationKeys(v, full));
    }
  }
  return keys.sort();
}
