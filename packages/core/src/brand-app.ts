import { generateBrandThemeTokens } from "./oklch.js";

/** How a brand's partner portal looks as an installed app and in a browser tab. */
export interface PortalAppBrand {
  name: string;
  primaryColorHex: string;
  /** `https` image, or null: the brand's initials are drawn instead. */
  logoUrl: string | null;
}

/** "Acme Partners" → "AP", "Acme" → "AC". */
export function brandInitials(name: string): string {
  const words = name.trim().split(/[\s_-]+/).filter(Boolean);
  const letters = words.length >= 2 ? [[...words[0]!][0], [...words[1]!][0]] : [...name.trim()].slice(0, 2);
  return letters.join("").toUpperCase();
}

const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The brand's initials on its color, filling the square so that phones can cut their own shape out of it. */
export function renderBrandIconSvg(brand: PortalAppBrand): string {
  const { primaryHex, onPrimaryHex } = generateBrandThemeTokens(brand.primaryColorHex);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><title>${attr(brand.name)}</title><rect width="64" height="64" fill="${primaryHex}"/>` +
    `<text x="32" y="33" text-anchor="middle" dominant-baseline="central" font-family="system-ui,-apple-system,'Segoe UI',Roboto,sans-serif" font-size="26" font-weight="700" fill="${onPrimaryHex}">${attr(brandInitials(brand.name))}</text></svg>`
  );
}

const ICON_SVG = "/favicon.svg";
const MANIFEST = "/site.webmanifest";
/** Files at fixed addresses that say whose app this is. */
const BRAND_FILES = new Set([MANIFEST, ICON_SVG, "/favicon.ico", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"]);

export const isBrandAppFile = (pathname: string): boolean => BRAND_FILES.has(pathname);

/**
 * `query` names the program (`?program=prg_…`) on an address several brands share; "" on a brand's own domain.
 */
export function brandWebManifest(brand: PortalAppBrand, query: string) {
  return {
    id: `/portal${query}`,
    name: brand.name,
    short_name: brand.name,
    start_url: `/portal${query}`,
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: generateBrandThemeTokens(brand.primaryColorHex).primaryHex,
    icons: [
      ...(brand.logoUrl ? [{ src: brand.logoUrl, sizes: "any", purpose: "any" }] : []),
      { src: `${ICON_SVG}${query}`, sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: `${ICON_SVG}${query}`, sizes: "any", type: "image/svg+xml", purpose: "maskable" },
    ],
  };
}

/** Answers one of the files of {@link isBrandAppFile} for a brand, never with the platform's own. */
export function brandAppFile(pathname: string, brand: PortalAppBrand, query: string): Response {
  const headers = { "Cache-Control": "public, max-age=3600", "X-Content-Type-Options": "nosniff" };
  if (pathname === MANIFEST) {
    return new Response(JSON.stringify(brandWebManifest(brand, query), null, 2), {
      headers: { ...headers, "Content-Type": "application/manifest+json; charset=utf-8" },
    });
  }
  if (pathname !== ICON_SVG && brand.logoUrl) return new Response(null, { status: 302, headers: { ...headers, Location: brand.logoUrl } });
  // iPhones take no SVG here. Without a file they draw the name's first letter themselves.
  if (pathname === "/apple-touch-icon.png") return new Response("Not found", { status: 404, headers: { ...headers, "Content-Type": "text/plain; charset=utf-8" } });
  return new Response(renderBrandIconSvg(brand), {
    headers: { ...headers, "Content-Type": "image/svg+xml; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'" },
  });
}

/** Points the page's icon, home-screen and color tags at the brand instead of the platform. */
export function brandHeadHtml(html: string, brand: PortalAppBrand, query: string): string {
  const svg = `<link rel="icon" type="image/svg+xml" href="${attr(ICON_SVG + query)}" />`;
  const logo = brand.logoUrl ? attr(brand.logoUrl) : "";
  return html
    .replace(/<meta name="theme-color"[^>]*>/i, () => `<meta name="theme-color" content="${generateBrandThemeTokens(brand.primaryColorHex).primaryHex}" /><meta name="apple-mobile-web-app-title" content="${attr(brand.name)}" />`)
    .replace(/\s*<link rel="alternate icon"[^>]*>/i, "")
    .replace(/<link rel="icon"[^>]*>/i, () => (logo ? `<link rel="icon" href="${logo}" />` : svg))
    .replace(/\s*<link rel="apple-touch-icon"[^>]*>/i, () => (logo ? `<link rel="apple-touch-icon" href="${logo}" />` : ""))
    .replace(/<link rel="manifest"[^>]*>/i, () => `<link rel="manifest" href="${attr(MANIFEST + query)}" />`);
}
