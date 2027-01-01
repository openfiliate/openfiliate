import { isPlausibleEmail } from "./magic-link.js";

/** What a program's `branding` object says about its own look and contact. Anything unusable reads as null. */
export interface ProgramBranding {
  primaryColor: string | null;
  /** Shown in the partner portal instead of the initials. `https` only. */
  logoUrl: string | null;
  /** Where the program's partners can ask for help. */
  supportEmail: string | null;
}

function httpsUrl(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length <= 2048 && /^https:\/\//i.test(value) && URL.canParse(value) ? value : null;
}

function email(raw: unknown): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  return value.length <= 254 && isPlausibleEmail(value) && !/[?&<>"',;]/.test(value) ? value : null;
}

/** Reads a stored `branding_json`. */
export function readProgramBranding(json: string | null | undefined): ProgramBranding {
  let raw: Record<string, unknown> = {};
  try {
    raw = (JSON.parse(json || "{}") as Record<string, unknown> | null) ?? {};
  } catch {}
  return {
    primaryColor: typeof raw.primaryColor === "string" && raw.primaryColor ? raw.primaryColor : null,
    logoUrl: httpsUrl(raw.logoUrl),
    supportEmail: email(raw.supportEmail),
  };
}

/** What is wrong with the logo or support address of a `branding` object being saved; empty or null clears them. */
export function programBrandingErrors(branding: unknown): Array<{ field: string; message: string }> {
  if (!branding || typeof branding !== "object") return [];
  const { logoUrl, supportEmail } = branding as Record<string, unknown>;
  return [
    ...(logoUrl && !httpsUrl(logoUrl) ? [{ field: "branding.logoUrl", message: "branding.logoUrl must be an https:// address of an image" }] : []),
    ...(supportEmail && !email(supportEmail) ? [{ field: "branding.supportEmail", message: "branding.supportEmail must be an email address" }] : []),
  ];
}
