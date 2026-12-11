/**
 * OpenFiliate Brand & Geometric Mark System ("The Interlocking Orbit-Ledger Mark")
 *
 * Constructed on a 64x64 master grid with exact C2 (180-degree) rotational symmetry
 * around (32, 32):
 *   - Upper-left sheared hook: Web Referral Links (Warm Ivory `#fcfcf8` / Ink `#212121`)
 *   - Lower-right sheared hook: Mobile Creator Codes (Electric Chartreuse `#d1e043` / Olive `#5b6f00`)
 *   - Central 45-deg rounded diamond: Atomic Double-Entry Ledger Settlement Core
 *
 * Uses 100% pure transform-free `<path>` & `<rect>` primitives so it renders identically
 * across browsers, adaptive `prefers-color-scheme` SVG favicons, SSR HTML, emails,
 * Raycast, Chrome MV3, and strict SVG sanitizers (such as Stripe Dashboard UI Extensions).
 */

export const OPENFILIATE_BRAND_TOKENS = {
  oliveBright: "#617700",
  oliveMid: "#4b5c00",
  oliveDeep: "#313d00",
  brandPrimary: "#5b6f00",
  chartreuse: "#d1e043",
  ivory: "#fcfcf8",
  ink: "#212121",
  darkSurface: "#191c12",
} as const;

export type OpenFiliateMarkVariant =
  | "badge"
  | "full-bleed"
  | "bare-light"
  | "bare-dark"
  | "monochrome"
  | "adaptive-favicon";

export const OPENFILIATE_BADGE_PATHS = {
  upperLeftArc: "M 16.929 38.699 A 14 14 0 0 1 38.993 21.46",
  lowerRightArc: "M 47.071 25.301 A 14 14 0 0 1 25.007 42.54",
  centerDiamond:
    "M 30.232 27.262 Q 32 25.495 33.768 27.262 L 36.738 30.232 Q 38.505 32 36.738 33.768 L 33.768 36.738 Q 32 38.505 30.232 36.738 L 27.262 33.768 Q 25.495 32 27.262 30.232 Z",
  strokeWidth: 7.6,
} as const;

export const OPENFILIATE_BARE_PATHS = {
  upperLeftArc: "M 13.679 40.223 A 17.2 17.2 0 0 1 40.786 19.044",
  lowerRightArc: "M 50.321 23.777 A 17.2 17.2 0 0 1 23.214 44.956",
  centerDiamond:
    "M 29.879 26.343 Q 32 24.222 34.121 26.343 L 37.657 29.879 Q 39.778 32 37.657 34.121 L 34.121 37.657 Q 32 39.778 29.879 37.657 L 26.343 34.121 Q 24.222 32 26.343 29.879 Z",
  strokeWidth: 8.8,
} as const;

export const OPENFILIATE_WEB_MANIFEST = {
  name: "OpenFiliate — Affiliate Links, Creator Codes & Global Payouts",
  short_name: "OpenFiliate",
  description:
    "Unified web affiliate links, iOS & Android creator promo codes, sponsorship briefs, and $0 BYOK global payouts.",
  start_url: "/",
  display: "standalone",
  background_color: "#fcfcf8",
  theme_color: "#5b6f00",
  icons: [
    { src: "/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any maskable" },
    { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any maskable" },
    { src: "/favicon.svg", sizes: "any", type: "image/svg+xml" },
  ],
} as const;

export function renderOpenFiliateMarkSvg(opts?: {
  variant?: OpenFiliateMarkVariant;
  size?: number;
  gradientId?: string;
  title?: string;
}): string {
  const variant = opts?.variant ?? "badge";
  const sizeAttr = opts?.size ? ` width="${opts.size}" height="${opts.size}"` : "";
  const gradId = (opts?.gradientId ?? "ofBgGrad").replace(/[^a-zA-Z0-9_-]/g, "");
  const titleTag = opts?.title
    ? `<title>${opts.title.replace(/[<>&"]/g, "")}</title>`
    : "";

  if (variant === "adaptive-favicon") {
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 64 64" fill="none">${titleTag}<style>.bg{fill:#4b5c00}.rim{stroke:#d1e043;stroke-opacity:.3}.arc1{stroke:#fcfcf8}.arc2{stroke:#d1e043}.core{fill:#fcfcf8}@media (prefers-color-scheme:dark){.bg{fill:#263000}.rim{stroke:#d1e043;stroke-opacity:.52}.arc1{stroke:#fcfcf8}.arc2{stroke:#d1e043}.core{fill:#d1e043}}</style><rect class="bg" width="64" height="64" rx="15.5"/><rect class="rim" x="1" y="1" width="62" height="62" rx="14.5" stroke-width="2"/><path class="arc1" d="${OPENFILIATE_BADGE_PATHS.upperLeftArc}" stroke-width="8.2" stroke-linecap="round"/><path class="arc2" d="${OPENFILIATE_BADGE_PATHS.lowerRightArc}" stroke-width="8.2" stroke-linecap="round"/><path class="core" d="${OPENFILIATE_BADGE_PATHS.centerDiamond}"/></svg>`;
  }

  if (variant === "bare-light") {
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 64 64" fill="none">${titleTag}<path d="${OPENFILIATE_BARE_PATHS.upperLeftArc}" stroke="${OPENFILIATE_BRAND_TOKENS.ink}" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.lowerRightArc}" stroke="${OPENFILIATE_BRAND_TOKENS.brandPrimary}" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.centerDiamond}" fill="${OPENFILIATE_BRAND_TOKENS.brandPrimary}"/></svg>`;
  }

  if (variant === "bare-dark") {
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 64 64" fill="none">${titleTag}<path d="${OPENFILIATE_BARE_PATHS.upperLeftArc}" stroke="${OPENFILIATE_BRAND_TOKENS.ivory}" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.lowerRightArc}" stroke="${OPENFILIATE_BRAND_TOKENS.chartreuse}" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.centerDiamond}" fill="${OPENFILIATE_BRAND_TOKENS.chartreuse}"/></svg>`;
  }

  if (variant === "monochrome") {
    return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 64 64" fill="none">${titleTag}<path d="${OPENFILIATE_BARE_PATHS.upperLeftArc}" stroke="currentColor" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.lowerRightArc}" stroke="currentColor" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.centerDiamond}" fill="currentColor"/></svg>`;
  }

  const rx = variant === "full-bleed" ? 0 : 16;
  const rim =
    variant === "full-bleed"
      ? ""
      : `<rect x="0.85" y="0.85" width="62.3" height="62.3" rx="15.15" stroke="${OPENFILIATE_BRAND_TOKENS.chartreuse}" stroke-opacity="0.28" stroke-width="1.7"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg"${sizeAttr} viewBox="0 0 64 64" fill="none">${titleTag}<defs><linearGradient id="${gradId}" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="${OPENFILIATE_BRAND_TOKENS.oliveBright}"/><stop offset="55%" stop-color="${OPENFILIATE_BRAND_TOKENS.oliveMid}"/><stop offset="100%" stop-color="${OPENFILIATE_BRAND_TOKENS.oliveDeep}"/></linearGradient></defs><rect width="64" height="64"${rx ? ` rx="${rx}"` : ""} fill="url(#${gradId})"/>${rim}<path d="${OPENFILIATE_BADGE_PATHS.upperLeftArc}" stroke="${OPENFILIATE_BRAND_TOKENS.ivory}" stroke-width="${OPENFILIATE_BADGE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BADGE_PATHS.lowerRightArc}" stroke="${OPENFILIATE_BRAND_TOKENS.chartreuse}" stroke-width="${OPENFILIATE_BADGE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BADGE_PATHS.centerDiamond}" fill="${OPENFILIATE_BRAND_TOKENS.ivory}"/></svg>`;
}

export function renderOpenFiliateWordmarkSvg(opts?: {
  theme?: "light" | "dark";
  markVariant?: "badge" | "bare";
}): string {
  const theme = opts?.theme ?? "light";
  const isDark = theme === "dark";
  const textColor = isDark ? OPENFILIATE_BRAND_TOKENS.ivory : OPENFILIATE_BRAND_TOKENS.ink;
  const useBare = opts?.markVariant === "bare";

  const markGroup = useBare
    ? `<g transform="translate(0, 0)"><path d="${OPENFILIATE_BARE_PATHS.upperLeftArc}" stroke="${isDark ? OPENFILIATE_BRAND_TOKENS.ivory : OPENFILIATE_BRAND_TOKENS.ink}" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.lowerRightArc}" stroke="${isDark ? OPENFILIATE_BRAND_TOKENS.chartreuse : OPENFILIATE_BRAND_TOKENS.brandPrimary}" stroke-width="${OPENFILIATE_BARE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BARE_PATHS.centerDiamond}" fill="${isDark ? OPENFILIATE_BRAND_TOKENS.chartreuse : OPENFILIATE_BRAND_TOKENS.brandPrimary}"/></g>`
    : `<defs><linearGradient id="ofLockGrad" x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="${OPENFILIATE_BRAND_TOKENS.oliveBright}"/><stop offset="55%" stop-color="${OPENFILIATE_BRAND_TOKENS.oliveMid}"/><stop offset="100%" stop-color="${OPENFILIATE_BRAND_TOKENS.oliveDeep}"/></linearGradient></defs><g transform="translate(0, 0)"><rect width="64" height="64" rx="16" fill="url(#ofLockGrad)"/><rect x="0.85" y="0.85" width="62.3" height="62.3" rx="15.15" stroke="${OPENFILIATE_BRAND_TOKENS.chartreuse}" stroke-opacity="0.28" stroke-width="1.7"/><path d="${OPENFILIATE_BADGE_PATHS.upperLeftArc}" stroke="${OPENFILIATE_BRAND_TOKENS.ivory}" stroke-width="${OPENFILIATE_BADGE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BADGE_PATHS.lowerRightArc}" stroke="${OPENFILIATE_BRAND_TOKENS.chartreuse}" stroke-width="${OPENFILIATE_BADGE_PATHS.strokeWidth}" stroke-linecap="round"/><path d="${OPENFILIATE_BADGE_PATHS.centerDiamond}" fill="${OPENFILIATE_BRAND_TOKENS.ivory}"/></g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 348 64" width="348" height="64" fill="none"><title>OpenFiliate</title>${markGroup}<text x="82" y="44" fill="${textColor}" font-family="'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-size="38" font-weight="700" letter-spacing="-1.2">OpenFiliate</text></svg>`;
}

export function renderOpenFiliateFaviconDataUri(): string {
  return `data:image/svg+xml,${encodeURIComponent(renderOpenFiliateMarkSvg({ variant: "adaptive-favicon" }))}`;
}
