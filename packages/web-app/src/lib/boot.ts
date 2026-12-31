import { sanitizeCustomCssSafe } from "@openfiliate/ui";
import { extractLocaleFromPath, getActiveIntlLocale, type CustomI18nOverrides } from "./i18n";

export interface OpenFiliateBootConfig {
  mode: "oss_self_host";
  initialSurface: "console" | "portal" | "docs" | "auth";
  brandName: string;
  primaryColorHex: string;
  onPrimaryHex: string;
  hidePoweredBy: boolean;
  customCss?: string;
  orgId: string;
  appOrigin: string;
  trackingOrigin: string;
  shortLinkOrigin: string;
  locale?: string;
  dir?: "ltr" | "rtl";
  defaultLocale?: string;
  i18nOverrides?: CustomI18nOverrides;
}

declare global {
  interface Window {
    __OF_BOOT__?: Partial<OpenFiliateBootConfig>;
  }
}

function readRawBootObject(): Partial<OpenFiliateBootConfig> {
  if (typeof window !== "undefined" && window.__OF_BOOT__ && typeof window.__OF_BOOT__ === "object") {
    return window.__OF_BOOT__;
  }
  if (typeof document !== "undefined") {
    const el = document.getElementById("of-boot-json");
    const rawText = el?.textContent?.trim();
    if (rawText) {
      try {
        const parsed = JSON.parse(rawText) as Partial<OpenFiliateBootConfig>;
        if (parsed && typeof parsed === "object") {
          if (typeof window !== "undefined") {
            window.__OF_BOOT__ = parsed;
          }
          return parsed;
        }
      } catch {
        // Ignore malformed boot JSON
      }
    }
  }
  return {};
}

export function getBootConfig(): OpenFiliateBootConfig {
  const b = readRawBootObject();
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return {
    mode: "oss_self_host",
    initialSurface: b.initialSurface ?? "console",
    brandName: b.brandName ?? "OpenFiliate Self-Hosted",
    primaryColorHex: b.primaryColorHex ?? "#5b6f00",
    onPrimaryHex: b.onPrimaryHex ?? "#fcfcf8",
    hidePoweredBy: b.hidePoweredBy ?? false,
    customCss: b.customCss ?? "",
    orgId: "org_default",
    appOrigin: b.appOrigin ?? origin,
    trackingOrigin: b.trackingOrigin ?? origin,
    shortLinkOrigin: b.shortLinkOrigin ?? origin,
    locale: b.locale ?? "en",
    dir: b.dir ?? "ltr",
    defaultLocale: b.defaultLocale ?? "en",
    i18nOverrides: b.i18nOverrides ?? {},
  };
}

export function applyBootTheme(cfg: OpenFiliateBootConfig): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const safePrimary = /^#[0-9a-fA-F]{6}$/.test(cfg.primaryColorHex) ? cfg.primaryColorHex : "#5b6f00";
  const safeOnPrimary = /^#[0-9a-fA-F]{6}$/.test(cfg.onPrimaryHex) ? cfg.onPrimaryHex : "#fcfcf8";
  const rawPath = typeof window !== "undefined" ? window.location.pathname : "";
  const stripped = extractLocaleFromPath(rawPath).strippedPath || "/";
  const isPortalSurface =
    stripped === "/portal" ||
    stripped.startsWith("/portal/") ||
    stripped === "/join" ||
    (stripped === "/" && cfg.initialSurface === "portal");
  if (isPortalSurface) {
    root.style.setProperty("--brand", safePrimary);
    root.style.setProperty("--brand-on", safeOnPrimary);
  } else {
    root.style.setProperty("--brand", "#5b6f00");
    root.style.setProperty("--brand-on", "#fcfcf8");
  }
  const cleanCss = isPortalSurface && cfg.customCss ? sanitizeCustomCssSafe(cfg.customCss) : "";
  let el = document.getElementById("of-custom-css") as HTMLStyleElement | null;
  if (cleanCss) {
    if (!el) {
      el = document.createElement("style");
      el.id = "of-custom-css";
      document.head.appendChild(el);
    }
    el.textContent = cleanCss;
  } else if (el) {
    el.remove();
  }
}

const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "UGX",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const THREE_DECIMAL_CURRENCIES = new Set(["BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND"]);

export function formatMoney(minor: number | null | undefined, currency = "USD", explicitIntlLocale?: string): string {
  const ccy = (currency || "USD").trim().toUpperCase() || "USD";
  const exp = ZERO_DECIMAL_CURRENCIES.has(ccy) ? 0 : THREE_DECIMAL_CURRENCIES.has(ccy) ? 3 : 2;
  const val = (minor ?? 0) / 10 ** exp;
  const intlLoc = explicitIntlLocale ?? getActiveIntlLocale();
  if (ccy === "USDC") {
    try {
      const dec = new Intl.NumberFormat(intlLoc, {
        style: "decimal",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(val);
      return `${dec} USDC`;
    } catch {
      return `${val.toFixed(2)} USDC`;
    }
  }
  try {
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

export function getCurrencyMinorFactor(currency = "USD"): number {
  const ccy = (currency || "USD").trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(ccy)) return 1;
  if (THREE_DECIMAL_CURRENCIES.has(ccy)) return 1000;
  return 100;
}

export function minorToMajor(minor: number | null | undefined, currency = "USD"): number {
  const factor = getCurrencyMinorFactor(currency);
  return Number(((minor ?? 0) / factor).toFixed(factor === 1000 ? 3 : factor === 1 ? 0 : 2));
}

export function majorToMinor(major: number | string | null | undefined, currency = "USD"): number {
  const num = Number(major ?? 0);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * getCurrencyMinorFactor(currency));
}

/** A short link as partners share it. */
export function shortLinkUrl(slug: string): string {
  const boot = getBootConfig() as ReturnType<typeof getBootConfig> & { shortLinkCleanPaths?: boolean };
  const origin = boot.shortLinkOrigin || (typeof window !== "undefined" ? window.location.origin : "");
  return `${origin}${boot.shortLinkCleanPaths ? "" : "/r"}/${encodeURIComponent(slug)}`;
}
