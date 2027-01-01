/** Adds query parameters to a link, before its `#anchor`; a parameter the link already has is left as it is. */
export function withLinkParams(url: string, params: Record<string, string | null | undefined>): string {
  if (!url) return url;
  const hashAt = url.indexOf("#");
  const hash = hashAt === -1 ? "" : url.slice(hashAt);
  let head = hashAt === -1 ? url : url.slice(0, hashAt);
  for (const [key, value] of Object.entries(params)) {
    if (!value || new RegExp(`[?&]${key}=`).test(head)) continue;
    head += `${head.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(value)}`;
  }
  return `${head}${hash}`;
}

/**
 * A partner-portal link that names its program. One workspace can run several brands on one portal
 * address, so a link without the program would open whichever brand the page picks.
 */
export function withPortalProgram(url: string, programId: string | null | undefined): string {
  return /[?&]programId=/.test(url) ? url : withLinkParams(url, { program: programId });
}

/** The sign-up page next to a portal address: `/portal` → `/portal/join`, `/<org>/portal` → `/<org>/join`. */
export function portalJoinUrl(portalUrl: string): string {
  const at = portalUrl.search(/[?#]/);
  const base = (at === -1 ? portalUrl : portalUrl.slice(0, at)).replace(/\/+$/, "");
  const rest = at === -1 ? "" : portalUrl.slice(at);
  const orgPortal = /^(https?:\/\/[^/]+\/[^/]+)\/portal$/.exec(base);
  return `${orgPortal ? `${orgPortal[1]}/join` : `${base}/join`}${rest}`;
}
