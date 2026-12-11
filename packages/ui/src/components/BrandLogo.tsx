import React, { useId } from "react";
import {
  generateBrandThemeTokens,
  OPENFILIATE_BADGE_PATHS,
  OPENFILIATE_BARE_PATHS,
  OPENFILIATE_BRAND_TOKENS,
  type OpenFiliateMarkVariant,
} from "@openfiliate/core";

export interface OpenFiliateMarkProps {
  size?: number;
  variant?: Exclude<OpenFiliateMarkVariant, "adaptive-favicon">;
  className?: string;
  style?: React.CSSProperties;
  title?: string;
}

/**
 * Precision-engineered OpenFiliate Interlocking Orbit-Ledger Mark.
 * Uses `useId()` so multiple marks on the same page never share duplicate SVG `<linearGradient>` IDs.
 */
export function OpenFiliateMark({
  size = 30,
  variant = "badge",
  className,
  style,
  title,
}: OpenFiliateMarkProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const gradId = `ofMarkGrad_${reactId}`;
  const ariaProps = title
    ? ({ role: "img", "aria-label": title } as const)
    : ({ "aria-hidden": true } as const);

  if (variant === "bare-light") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        className={className}
        style={{ flexShrink: 0, display: "block", ...style }}
        {...ariaProps}
      >
        {title ? <title>{title}</title> : null}
        <path
          d={OPENFILIATE_BARE_PATHS.upperLeftArc}
          stroke={OPENFILIATE_BRAND_TOKENS.ink}
          strokeWidth={OPENFILIATE_BARE_PATHS.strokeWidth}
          strokeLinecap="round"
        />
        <path
          d={OPENFILIATE_BARE_PATHS.lowerRightArc}
          stroke={OPENFILIATE_BRAND_TOKENS.brandPrimary}
          strokeWidth={OPENFILIATE_BARE_PATHS.strokeWidth}
          strokeLinecap="round"
        />
        <path d={OPENFILIATE_BARE_PATHS.centerDiamond} fill={OPENFILIATE_BRAND_TOKENS.brandPrimary} />
      </svg>
    );
  }

  if (variant === "bare-dark") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        className={className}
        style={{ flexShrink: 0, display: "block", ...style }}
        {...ariaProps}
      >
        {title ? <title>{title}</title> : null}
        <path
          d={OPENFILIATE_BARE_PATHS.upperLeftArc}
          stroke={OPENFILIATE_BRAND_TOKENS.ivory}
          strokeWidth={OPENFILIATE_BARE_PATHS.strokeWidth}
          strokeLinecap="round"
        />
        <path
          d={OPENFILIATE_BARE_PATHS.lowerRightArc}
          stroke={OPENFILIATE_BRAND_TOKENS.chartreuse}
          strokeWidth={OPENFILIATE_BARE_PATHS.strokeWidth}
          strokeLinecap="round"
        />
        <path d={OPENFILIATE_BARE_PATHS.centerDiamond} fill={OPENFILIATE_BRAND_TOKENS.chartreuse} />
      </svg>
    );
  }

  if (variant === "monochrome") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        className={className}
        style={{ flexShrink: 0, display: "block", ...style }}
        {...ariaProps}
      >
        {title ? <title>{title}</title> : null}
        <path
          d={OPENFILIATE_BARE_PATHS.upperLeftArc}
          stroke="currentColor"
          strokeWidth={OPENFILIATE_BARE_PATHS.strokeWidth}
          strokeLinecap="round"
        />
        <path
          d={OPENFILIATE_BARE_PATHS.lowerRightArc}
          stroke="currentColor"
          strokeWidth={OPENFILIATE_BARE_PATHS.strokeWidth}
          strokeLinecap="round"
        />
        <path d={OPENFILIATE_BARE_PATHS.centerDiamond} fill="currentColor" />
      </svg>
    );
  }

  const rx = variant === "full-bleed" ? 0 : 16;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      style={{ flexShrink: 0, display: "block", ...style }}
      {...ariaProps}
    >
      {title ? <title>{title}</title> : null}
      <defs>
        <linearGradient id={gradId} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={OPENFILIATE_BRAND_TOKENS.oliveBright} />
          <stop offset="55%" stopColor={OPENFILIATE_BRAND_TOKENS.oliveMid} />
          <stop offset="100%" stopColor={OPENFILIATE_BRAND_TOKENS.oliveDeep} />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx={rx || undefined} fill={`url(#${gradId})`} />
      {variant !== "full-bleed" && (
        <rect
          x="0.85"
          y="0.85"
          width="62.3"
          height="62.3"
          rx="15.15"
          stroke={OPENFILIATE_BRAND_TOKENS.chartreuse}
          strokeOpacity="0.28"
          strokeWidth="1.7"
        />
      )}
      <path
        d={OPENFILIATE_BADGE_PATHS.upperLeftArc}
        stroke={OPENFILIATE_BRAND_TOKENS.ivory}
        strokeWidth={OPENFILIATE_BADGE_PATHS.strokeWidth}
        strokeLinecap="round"
      />
      <path
        d={OPENFILIATE_BADGE_PATHS.lowerRightArc}
        stroke={OPENFILIATE_BRAND_TOKENS.chartreuse}
        strokeWidth={OPENFILIATE_BADGE_PATHS.strokeWidth}
        strokeLinecap="round"
      />
      <path d={OPENFILIATE_BADGE_PATHS.centerDiamond} fill={OPENFILIATE_BRAND_TOKENS.ivory} />
    </svg>
  );
}

/**
 * Smart brand mark for White-Label Partner Portals:
 * - Renders `<OpenFiliateMark />` when the brand is OpenFiliate itself.
 * - Renders the merchant's uploaded logo image if `logoUrl` is configured.
 * - Otherwise renders an accessible, OKLCH-contrasted squircle monogram badge matching the merchant's primary color.
 */
export function TenantProgramMark({
  brandName,
  primaryColorHex,
  logoUrl,
  size = 32,
}: {
  brandName?: string | null;
  primaryColorHex?: string | null;
  logoUrl?: string | null;
  size?: number;
}) {
  const cleanName = (brandName ?? "OpenFiliate").trim();
  const isOpenFiliateBrand = /^openfiliate(\b|\s|$)/i.test(cleanName);

  if (logoUrl && /^https?:\/\//i.test(logoUrl)) {
    return (
      <img
        src={logoUrl}
        alt={cleanName}
        width={size}
        height={size}
        style={{
          width: size,
          height: size,
          borderRadius: Math.round(size * 0.25),
          objectFit: "cover",
          flexShrink: 0,
          display: "block",
        }}
      />
    );
  }

  if (isOpenFiliateBrand) {
    return <OpenFiliateMark size={size} variant="badge" />;
  }

  const tokens = generateBrandThemeTokens(primaryColorHex ?? "#5b6f00");
  const words = cleanName.split(/[\s_-]+/).filter(Boolean);
  const initials =
    words.length >= 2
      ? `${words[0]![0] ?? ""}${words[1]![0] ?? ""}`.toUpperCase()
      : cleanName.slice(0, 2).toUpperCase();

  return (
    <span
      className="of-brand-dot"
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.26),
        background: tokens.primaryHex,
        color: tokens.onPrimaryHex,
        fontSize: Math.max(11, Math.round(size * 0.38)),
      }}
      aria-hidden="true"
    >
      {initials}
    </span>
  );
}
