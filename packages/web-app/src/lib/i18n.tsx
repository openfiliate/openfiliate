import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  buildHreflangAlternates,
  extractLocaleFromPath,
  interpolateTemplate,
  isNonLocalizableBackendPath,
  localizeHref,
  localizePathname,
  syncDocumentHreflangTags,
} from "@openfiliate/ui";
import localeConfigJson from "../locales/config.json";
import enJson from "../locales/en.json";

export {
  buildHreflangAlternates,
  extractLocaleFromPath,
  isNonLocalizableBackendPath,
  localizeHref,
  localizePathname,
  syncDocumentHreflangTags,
};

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

export interface LocaleItem {
  code: SupportedLocaleCode;
  label: string;
  nativeLabel: string;
  intlLocale: string;
  dir: "ltr" | "rtl";
  enabled: boolean;
}

export interface LocaleConfigFile {
  defaultLocale: SupportedLocaleCode;
  fallbackLocale: SupportedLocaleCode;
  localePrefix?: "as-needed" | "always" | "never";
  queryParam: string;
  cookieName: string;
  storageKey: string;
  headerName: string;
  locales: LocaleItem[];
}

type TranslationTree = { [key: string]: string | TranslationTree };
export type CustomI18nOverrides = Record<string, string | Record<string, string | TranslationTree>>;

export const LOCALE_CONFIG: LocaleConfigFile = localeConfigJson as LocaleConfigFile;

/**
 * English ships in the main bundle (it is also the fallback). Every other language is a separate
 * file fetched only when that language is used, so visitors don't download all ten.
 */
export const LOCALE_CATALOGS: Partial<Record<SupportedLocaleCode, TranslationTree>> = {
  en: enJson as TranslationTree,
};

const LAZY_LOCALE_LOADERS = import.meta.glob<{ default: TranslationTree }>([
  "../locales/*.json",
  "!../locales/en.json",
  "!../locales/config.json",
]);
const pendingLocaleLoads = new Map<SupportedLocaleCode, Promise<void>>();

/** Loads a language's strings (no-op for English or when already loaded). Never rejects. */
export function ensureLocaleLoaded(code: SupportedLocaleCode): Promise<void> {
  if (LOCALE_CATALOGS[code]) return Promise.resolve();
  const existing = pendingLocaleLoads.get(code);
  if (existing) return existing;
  const loader = LAZY_LOCALE_LOADERS[`../locales/${code}.json`];
  if (!loader) return Promise.resolve();
  const p = loader()
    .then((mod) => {
      LOCALE_CATALOGS[code] = (mod.default ?? mod) as TranslationTree;
    })
    .catch(() => {
      // Network hiccup: keep English and allow a later retry.
      pendingLocaleLoads.delete(code);
    });
  pendingLocaleLoads.set(code, p);
  return p;
}

export function getEnabledLocales(): LocaleItem[] {
  return LOCALE_CONFIG.locales.filter((l) => l.enabled);
}

export function normalizeLocaleCode(raw?: string | null): SupportedLocaleCode {
  if (!raw || typeof raw !== "string") return LOCALE_CONFIG.defaultLocale;
  const enabled = getEnabledLocales();
  const map = new Map(enabled.map((l) => [l.code.toLowerCase(), l.code]));
  const cleaned = raw.trim().replace(/_/g, "-");
  if (!cleaned) return LOCALE_CONFIG.defaultLocale;
  const lower = cleaned.toLowerCase();
  if (map.has(lower)) return map.get(lower)!;
  if (lower.startsWith("zh")) {
    if (lower.includes("tw") || lower.includes("hk") || lower.includes("hant")) {
      if (map.has("zh-tw")) return "zh-TW";
    }
    if (map.has("zh-cn")) return "zh-CN";
  }
  if (lower.startsWith("pt") && map.has("pt-br")) return "pt-BR";
  const primary = lower.split("-")[0] ?? "";
  const match = enabled.find((l) => l.code.toLowerCase() === primary || l.code.toLowerCase().startsWith(`${primary}-`));
  return match ? match.code : LOCALE_CONFIG.defaultLocale;
}

export function getLocaleMeta(code?: string | null): LocaleItem {
  const norm = normalizeLocaleCode(code);
  return (
    LOCALE_CONFIG.locales.find((l) => l.code === norm) ??
    LOCALE_CONFIG.locales.find((l) => l.code === LOCALE_CONFIG.defaultLocale) ??
    LOCALE_CONFIG.locales[0]!
  );
}

function persistLocalePreference(locale: SupportedLocaleCode): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(LOCALE_CONFIG.storageKey, locale);
    const secure = window.location.protocol === "https:" ? "; Secure" : "";
    document.cookie = `${LOCALE_CONFIG.cookieName}=${encodeURIComponent(locale)}; Path=/; SameSite=Lax; Max-Age=31536000${secure}`;
  } catch {}
}

export function resolveCurrentBrowserLocale(canonicalizeHistory = false, firstLoad = false): SupportedLocaleCode {
  if (typeof window === "undefined") return LOCALE_CONFIG.defaultLocale;

  const rawHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const sp = new URLSearchParams(window.location.search);
  const isEmbed = sp.get("embed") === "1";

  const pathLoc = extractLocaleFromPath(window.location.pathname);
  if (pathLoc.locale) {
    persistLocalePreference(pathLoc.locale);
    if (canonicalizeHistory && pathLoc.needsCanonicalRedirect && !isEmbed) {
      const canonicalHref = localizeHref(rawHref, pathLoc.locale);
      if (canonicalHref !== rawHref) {
        window.history.replaceState(window.history.state, "", canonicalHref);
      }
    }
    return pathLoc.locale;
  }

  const qLang = sp.get(LOCALE_CONFIG.queryParam);
  if (qLang) {
    const norm = normalizeLocaleCode(qLang);
    persistLocalePreference(norm);
    if (canonicalizeHistory && !isEmbed) {
      const canonicalHref = localizeHref(rawHref, norm);
      if (canonicalHref !== rawHref) {
        window.history.replaceState(window.history.state, "", canonicalHref);
      }
    }
    return norm;
  }

  const boot = (window as Window & { __OF_BOOT__?: { locale?: string; defaultLocale?: string } }).__OF_BOOT__;
  if (isEmbed && boot?.locale) {
    return normalizeLocaleCode(boot.locale);
  }
  if (boot?.defaultLocale) {
    const bootDefault = normalizeLocaleCode(boot.defaultLocale);
    if (bootDefault !== LOCALE_CONFIG.defaultLocale) {
      let hasExplicitUserChoice = false;
      try {
        hasExplicitUserChoice = Boolean(localStorage.getItem(LOCALE_CONFIG.storageKey));
      } catch {}
      if (!hasExplicitUserChoice) {
        if (canonicalizeHistory && !isEmbed) {
          const canonicalHref = localizeHref(rawHref, bootDefault);
          if (canonicalHref !== rawHref) {
            window.history.replaceState(window.history.state, "", canonicalHref);
          }
        }
        return bootDefault;
      }
    }
  }

  // First load of an unprefixed URL: the server answered in the visitor's language (language cookie,
  // then `Accept-Language`) and says which in `<html lang>`. Stay in it, at that language's own URL;
  // falling through to English here replaced the German page with an English one a second later.
  if (firstLoad && !isEmbed) {
    const served = normalizeLocaleCode(document.documentElement.lang);
    if (served !== LOCALE_CONFIG.defaultLocale) {
      window.history.replaceState(window.history.state, "", localizeHref(rawHref, served));
      return served;
    }
  }

  // Later moves: with `localePrefix: "as-needed"`, an unprefixed URL (`/`, `/docs`, `/app`, ...) is the default language's.
  return LOCALE_CONFIG.defaultLocale;
}

function detectInitialOverrides(): CustomI18nOverrides {
  if (typeof window === "undefined") return {};
  const boot = (window as Window & { __OF_BOOT__?: { i18nOverrides?: CustomI18nOverrides } }).__OF_BOOT__;
  return boot?.i18nOverrides && typeof boot.i18nOverrides === "object" ? boot.i18nOverrides : {};
}

let currentActiveLocale: SupportedLocaleCode = resolveCurrentBrowserLocale(true, true);

type LocaleRouterSyncHandler = (
  locale: SupportedLocaleCode,
  opts?: { updateUrl?: boolean; replace?: boolean },
) => void;

let registeredRouterSync: LocaleRouterSyncHandler | null = null;

export function registerLocaleRouterSync(handler: LocaleRouterSyncHandler | null): void {
  registeredRouterSync = handler;
}

export function getActiveLocale(): SupportedLocaleCode {
  return currentActiveLocale;
}

export function getActiveIntlLocale(): string {
  return getLocaleMeta(currentActiveLocale).intlLocale;
}

export function syncDomLocale(locale: SupportedLocaleCode): void {
  currentActiveLocale = locale;
  if (typeof document !== "undefined") {
    const meta = getLocaleMeta(locale);
    document.documentElement.lang = meta.code;
    document.documentElement.dir = meta.dir;
    syncDocumentHreflangTags(meta.code);
  }
}

function lookupPath(tree: TranslationTree | undefined, key: string): string | undefined {
  if (!tree) return undefined;
  if (typeof tree[key] === "string") return tree[key] as string;
  const parts = key.split(".");
  let cur: string | TranslationTree | undefined = tree;
  for (let i = 0; i < parts.length; i++) {
    if (!cur || typeof cur === "string") return undefined;
    // A namespace may also hold the rest of the key flat ("partnerFlows" → "drawer.linksTitle").
    if (i > 0) {
      const flat = cur[parts.slice(i).join(".")];
      if (typeof flat === "string") return flat;
    }
    cur = cur[parts[i] as string];
  }
  return typeof cur === "string" ? cur : undefined;
}

function resolveOverride(overrides: CustomI18nOverrides, loc: SupportedLocaleCode, key: string): string | undefined {
  const bucket = overrides[loc];
  if (bucket && typeof bucket === "object") {
    const hit = lookupPath(bucket as TranslationTree, key);
    if (hit !== undefined) return hit;
  }
  const direct = overrides[key];
  if (typeof direct === "string") return direct;
  return lookupPath(overrides as unknown as TranslationTree, key);
}

export interface SetLocaleOptions {
  updateUrl?: boolean;
  replace?: boolean;
}

export interface I18nContextValue {
  locale: SupportedLocaleCode;
  dir: "ltr" | "rtl";
  locales: LocaleItem[];
  overrides: CustomI18nOverrides;
  setLocale: (next: string, opts?: SetLocaleOptions) => SupportedLocaleCode;
  localizePath: (pathname: string, targetLocale?: string) => string;
  setCustomOverrides: (next: CustomI18nOverrides) => void;
  t: (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string) => string;
  formatDate: (epochMs: number | null | undefined) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<SupportedLocaleCode>(() => resolveCurrentBrowserLocale(true));
  const [overrides, setOverridesState] = useState<CustomI18nOverrides>(() => detectInitialOverrides());
  // Bumps when a language file finishes loading so translations re-render.
  const [catalogVersion, setCatalogVersion] = useState(0);
  const localeRef = useRef<SupportedLocaleCode>(locale);
  localeRef.current = locale;

  useEffect(() => {
    if (LOCALE_CATALOGS[locale]) return;
    let cancelled = false;
    void ensureLocaleLoaded(locale).then(() => {
      if (!cancelled) setCatalogVersion((v) => v + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [locale]);

  useEffect(() => {
    syncDomLocale(locale);
  }, [locale]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const urlLocale = resolveCurrentBrowserLocale(true);
      if (urlLocale !== localeRef.current) {
        localeRef.current = urlLocale;
        setLocaleState(urlLocale);
        syncDomLocale(urlLocale);
        registeredRouterSync?.(urlLocale, { updateUrl: false });
      } else {
        syncDocumentHreflangTags(urlLocale);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const setLocale = useCallback((nextRaw: string, opts?: SetLocaleOptions): SupportedLocaleCode => {
    const norm = normalizeLocaleCode(nextRaw);
    localeRef.current = norm;
    setLocaleState(norm);
    syncDomLocale(norm);
    persistLocalePreference(norm);

    if (registeredRouterSync) {
      registeredRouterSync(norm, opts);
    } else if (opts?.updateUrl !== false && typeof window !== "undefined") {
      const sp = new URLSearchParams(window.location.search);
      if (sp.get("embed") === "1") {
        sp.set(LOCALE_CONFIG.queryParam, norm);
        window.history.replaceState(
          window.history.state,
          "",
          `${localizePathname(window.location.pathname, LOCALE_CONFIG.defaultLocale)}?${sp.toString()}${window.location.hash}`,
        );
      } else {
        const nextHref = localizeHref(
          `${window.location.pathname}${window.location.search}${window.location.hash}`,
          norm,
        );
        const curHref = `${window.location.pathname}${window.location.search}${window.location.hash}`;
        if (nextHref !== curHref) {
          if (opts?.replace) {
            window.history.replaceState(window.history.state, "", nextHref);
          } else {
            window.history.pushState(window.history.state, "", nextHref);
          }
        }
      }
      syncDocumentHreflangTags(norm);
    }
    return norm;
  }, []);

  const localizePathFn = useCallback(
    (pathname: string, targetLocale?: string) => localizePathname(pathname, targetLocale ?? locale),
    [locale],
  );

  const setCustomOverrides = useCallback((next: CustomI18nOverrides) => {
    setOverridesState(next && typeof next === "object" ? next : {});
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number | null | undefined>, fallback?: string): string => {
      const fbLoc = LOCALE_CONFIG.fallbackLocale;
      const raw =
        resolveOverride(overrides, locale, key) ??
        lookupPath(LOCALE_CATALOGS[locale], key) ??
        lookupPath(LOCALE_CATALOGS[fbLoc], key) ??
        fallback ??
        key;
      return interpolateTemplate(raw, vars, locale);
    },
    // catalogVersion: re-create t once a lazily loaded language arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locale, overrides, catalogVersion],
  );

  const formatDate = useCallback(
    (epochMs: number | null | undefined): string => {
      if (!epochMs) return "—";
      const intl = getLocaleMeta(locale).intlLocale;
      try {
        return new Intl.DateTimeFormat(intl, { year: "numeric", month: "short", day: "numeric" }).format(
          new Date(epochMs),
        );
      } catch {
        return new Date(epochMs).toISOString().slice(0, 10);
      }
    },
    [locale],
  );

  const value = useMemo<I18nContextValue>(
    () => ({
      locale,
      dir: getLocaleMeta(locale).dir,
      locales: getEnabledLocales(),
      overrides,
      setLocale,
      localizePath: localizePathFn,
      setCustomOverrides,
      t,
      formatDate,
    }),
    [locale, overrides, setLocale, localizePathFn, setCustomOverrides, t, formatDate],
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      locale: currentActiveLocale,
      dir: getLocaleMeta(currentActiveLocale).dir,
      locales: getEnabledLocales(),
      overrides: {},
      setLocale: (n: string) => {
        const norm = normalizeLocaleCode(n);
        syncDomLocale(norm);
        return norm;
      },
      localizePath: (pathname: string, targetLocale?: string) =>
        localizePathname(pathname, targetLocale ?? currentActiveLocale),
      setCustomOverrides: () => {},
      t: (key, vars, fallback) =>
        interpolateTemplate(
          lookupPath(LOCALE_CATALOGS[currentActiveLocale], key) ??
            lookupPath(LOCALE_CATALOGS.en, key) ??
            fallback ??
            key,
          vars,
          currentActiveLocale,
        ),
      formatDate: (ms) => (ms ? new Date(ms).toLocaleDateString() : "—"),
    };
  }
  return ctx;
}
