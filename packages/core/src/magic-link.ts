import { sha256Hex } from "./crypto.js";

/**
 * Passwordless "email me a sign-in link" primitives shared by the partner portal (data plane) and
 * the Cloud control plane (workspace members, Creator Passport).
 *
 * - The emailed token is 256 bits from the platform CSPRNG and is only ever stored as a SHA-256 digest.
 * - A link is valid for 15 minutes, works once, and is bound to one purpose + email (+ membership).
 * - The emailed URL carries the token in the fragment (`#magic_token=`), which browsers and mail
 *   scanners never send to a server; the page that opens only shows a "Sign in" button, and the
 *   token is spent by that button's POST, never by a GET (Microsoft Safe Links / Defender and
 *   similar scanners prefetch links in email).
 */
export const MAGIC_LINK_TTL_MS = 15 * 60_000;
/** Seconds the sign-in forms wait before offering "Resend link". */
export const MAGIC_LINK_RESEND_COOLDOWN_SEC = 60;
/** URL fragment parameter that carries the emailed token. */
export const MAGIC_LINK_FRAGMENT_PARAM = "magic_token";

export type MagicLinkPurpose = "portal_membership" | "portal_team_member" | "merchant" | "creator_passport";

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** 32 random bytes (256 bits), base64url without padding (43 chars). */
export function generateMagicLinkToken(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

/** Storage digest of an emailed token. Purpose is mixed in so a digest can never match another purpose. */
export async function hashMagicLinkToken(token: string, purpose: MagicLinkPurpose): Promise<string> {
  return sha256Hex(`of_magic_link:${purpose}:${token}`);
}

/** A well-formed emailed token (rejects junk before any database work). */
export function isWellFormedMagicLinkToken(raw: unknown): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{40,128}$/.test(raw);
}

/**
 * Validates a post-sign-in return path: a same-origin relative path only. Anything absolute,
 * protocol-relative (`//evil`), backslash-smuggled (`/\evil`), or containing control characters
 * falls back. The result is re-serialised from the parsed URL so encoded tricks cannot change origin.
 */
export function sanitizeMagicLinkReturnTo(raw: unknown, fallback: string | null = null): string | null {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 512 ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f\s]/.test(trimmed)
  ) {
    return fallback;
  }
  try {
    const base = "https://return-to.invalid";
    const parsed = new URL(trimmed, base);
    if (parsed.origin !== base) return fallback;
    const out = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    return out.startsWith("/") && !out.startsWith("//") ? out : fallback;
  } catch {
    return fallback;
  }
}

/** Appends the token as a URL fragment (never a query parameter) to an absolute link base. */
export function buildMagicLinkUrl(linkBase: string, token: string): string {
  const clean = linkBase.split("#")[0] ?? linkBase;
  return `${clean}#${MAGIC_LINK_FRAGMENT_PARAM}=${encodeURIComponent(token)}`;
}

/** Emails as typed are compared case-insensitively and trimmed. */
export function normalizeMagicLinkEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase().slice(0, 320) : "";
}

export function isPlausibleEmail(raw: string): boolean {
  return /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(raw);
}
