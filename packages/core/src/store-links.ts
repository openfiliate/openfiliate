/**
 * Partner links for programs whose landing page is an app store page.
 *
 * `?via=<handle>` on a website is read by of.js. An app store ignores it: such a link counts no click
 * and credits no partner. There the partner's short link has to be shared instead, and it opens a page
 * with the partner's promo code to copy before the store (`web_to_app_bridge`), because the code is
 * what carries the credit into the app.
 */
export type AppStore = "ios" | "android";

/** Which app store a URL belongs to, or null for an ordinary website. */
export function appStoreOf(url: string | null | undefined): AppStore | null {
  let host: string;
  try {
    const parsed = new URL(String(url ?? "").trim());
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    host = parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
  if (host === "apps.apple.com" || host === "itunes.apple.com") return "ios";
  if (host === "play.google.com") return "android";
  return null;
}

/** Link mode for a link nobody chose a mode for: a page with the code for app stores, else a plain redirect. */
export function defaultLinkMode(destinationUrl: string | null | undefined): "direct" | "web_to_app_bridge" {
  return appStoreOf(destinationUrl) ? "web_to_app_bridge" : "direct";
}

/** The landing page with `?via=<handle>`; existing parameters and the fragment stay. Null when it isn't a URL. */
export function landingUrlWithPartner(landingUrl: string | null | undefined, handle: string): string | null {
  try {
    const u = new URL(String(landingUrl ?? "").trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    u.searchParams.set("via", handle);
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * The link a partner should share: the landing page with `?via=<handle>`, or their short link when the
 * landing page is an app store page. Falls back to the `?via=` form when there is no short link.
 */
export function partnerShareUrl(input: {
  landingUrl: string | null | undefined;
  handle: string;
  shortUrl?: string | null;
}): string | null {
  if (appStoreOf(input.landingUrl) && input.shortUrl) return input.shortUrl;
  return landingUrlWithPartner(input.landingUrl, input.handle);
}

/** Adds the partner's own labels to a short link (they are recorded with the click). */
export function withLinkLabels(url: string, labels: { sub1?: string; sub2?: string; utmCampaign?: string }): string {
  try {
    const u = new URL(url);
    if (labels.sub1) u.searchParams.set("sub1", labels.sub1);
    if (labels.sub2) u.searchParams.set("sub2", labels.sub2);
    if (labels.utmCampaign) u.searchParams.set("utm_campaign", labels.utmCampaign);
    return u.toString();
  } catch {
    return url;
  }
}
