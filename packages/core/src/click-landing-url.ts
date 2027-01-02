/** Campaign tags and ad click ids: what reports and the ad checks in `fraud.ts` read from a landing address. */
const CAMPAIGN_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term",
  "gclid", "gbraid", "wbraid", "msclkid", "gad_source",
  "ttclid", "twclid", "li_fat_id", "rdt_cid", "sccid", "epik",
]);
/** Words typed into a search engine; the brand-bidding check reads them on paid search clicks only. */
const SEARCH_PARAMS = new Set(["q", "query", "keyword", "kwd", "p", "hsa_kw"]);
const PAID_SEARCH_CLICK_IDS = new Set(["gclid", "gbraid", "wbraid", "msclkid", "gad_source"]);
const PAID_SEARCH_MEDIUMS = new Set(["cpc", "ppc", "sem", "paidsearch", "paid_search"]);
const MAX_CHARS = 2048;

/**
 * The landing address as it is stored with a click: the page plus its campaign tags and ad click ids. Everything
 * else is dropped, since a page's own address can carry an email, a sign-in token or an order key that nobody
 * meant to share with us. Names match in any case and repeated tags stay, so an ad click can't hide by
 * repeating or respelling one. Null when there is no address.
 */
export function clickLandingUrl(raw: string | null | undefined): string | null {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return null;
  const cut = value.split("#", 1)[0]!;
  const at = cut.indexOf("?");
  // `https://name:password@site/`: the sign-in part is never stored.
  const page = (at < 0 ? cut : cut.slice(0, at)).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, "$1");
  if (at < 0) return page.slice(0, MAX_CHARS);
  const params: Array<{ name: string; key: string; v: string }> = [];
  new URLSearchParams(cut.slice(at + 1)).forEach((v, name) => params.push({ name, key: name.trim().toLowerCase(), v }));
  const paidSearch = params.some(
    ({ key, v }) => PAID_SEARCH_CLICK_IDS.has(key) || (key === "utm_medium" && PAID_SEARCH_MEDIUMS.has(v.trim().toLowerCase())),
  );
  const kept = new URLSearchParams();
  for (const { name, key, v } of params) {
    if (CAMPAIGN_PARAMS.has(key) || (paidSearch && SEARCH_PARAMS.has(key))) kept.append(name, v);
  }
  const query = kept.toString();
  return (query ? `${page}?${query}` : page).slice(0, MAX_CHARS);
}

/** What a short link's redirect wrote into the landing address, next to the partner's handle. */
export interface LinkMarks {
  /** `of_c`: this visitor must agree before the visit is stored. */
  askFirst: boolean;
  /** `of_l`: the short link, so that a visit reported after a yes still counts for it. */
  linkId: string | null;
  /** Sub ids and the old platform's parameter, for reports that leave them to the address. */
  params: URLSearchParams;
}

export function readLinkMarks(landingUrl: string | null | undefined): LinkMarks {
  const raw = typeof landingUrl === "string" ? landingUrl.split("#", 1)[0]! : "";
  const at = raw.indexOf("?");
  const params = new URLSearchParams(at < 0 ? "" : raw.slice(at + 1));
  const linkId = params.get("of_l") ?? "";
  return { askFirst: Boolean(params.get("of_c")), linkId: /^[\w-]{4,64}$/.test(linkId) ? linkId : null, params };
}
