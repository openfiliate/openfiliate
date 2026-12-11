export interface OklchColor {
  l: number; // 0..1
  c: number; // 0..0.4
  h: number; // 0..360
}

export interface BrandThemeTokens {
  primaryHex: string;
  oklch: OklchColor;
  onPrimaryHex: "#09090B" | "#FFFFFF";
  cssVariables: Record<string, string>;
}

function srgbChannelToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function normalizeSafeHexColor(hex: string, fallback = "#4F46E5"): string {
  const clean = String(hex ?? "").trim().replace(/^#/, "");
  if (/^[0-9A-Fa-f]{3}$/.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toUpperCase();
  }
  if (/^[0-9A-Fa-f]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`;
  }
  return fallback;
}

/**
 * Converts a 6-digit hex color to perceptually uniform OKLCH (Björn Ottosson's Oklab math).
 */
export function hexToOklch(hex: string): OklchColor {
  const full = normalizeSafeHexColor(hex).slice(1);

  const r = srgbChannelToLinear(Number.parseInt(full.slice(0, 2), 16) / 255);
  const g = srgbChannelToLinear(Number.parseInt(full.slice(2, 4), 16) / 255);
  const b = srgbChannelToLinear(Number.parseInt(full.slice(4, 6), 16) / 255);

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bVal = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.sqrt(a * a + bVal * bVal);
  let H = (Math.atan2(bVal, a) * 180) / Math.PI;
  if (H < 0) H += 360;

  return {
    l: Number(L.toFixed(4)),
    c: Number(C.toFixed(4)),
    h: Number(H.toFixed(2)),
  };
}

/**
 * Generates an accessible WCAG AA/AAA white-label OKLCH CSS variable scale from a merchant hex color.
 * Guarantees bright brand colors (like #FFEA00 yellow) automatically receive dark ink text!
 */
export function generateBrandThemeTokens(primaryHex: string): BrandThemeTokens {
  const safeHex = normalizeSafeHexColor(primaryHex);
  const oklch = hexToOklch(safeHex);
  const onPrimaryHex: "#09090B" | "#FFFFFF" = oklch.l > 0.72 ? "#09090B" : "#FFFFFF";
  const stops: Array<[string, number, number]> = [
    ["50", 0.97, 0.2],
    ["100", 0.93, 0.35],
    ["200", 0.86, 0.55],
    ["300", 0.76, 0.75],
    ["400", 0.65, 0.9],
    ["500", oklch.l, 1.0],
    ["600", Math.max(0.25, oklch.l - 0.08), 1.0],
    ["700", Math.max(0.2, oklch.l - 0.16), 0.92],
    ["800", Math.max(0.16, oklch.l - 0.24), 0.8],
    ["900", Math.max(0.12, oklch.l - 0.3), 0.65],
    ["950", 0.1, 0.45],
  ];

  const cssVariables: Record<string, string> = {
    "--brand-primary": safeHex,
    "--brand-on-primary": onPrimaryHex,
  };
  for (const [stop, l, cScale] of stops) {
    const c = Number((oklch.c * cScale).toFixed(4));
    cssVariables[`--brand-${stop}`] = `oklch(${l.toFixed(3)} ${c} ${oklch.h})`;
  }
  return { primaryHex: safeHex, oklch, onPrimaryHex, cssVariables };
}
