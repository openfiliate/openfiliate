/**
 * Program references in partner-portal URLs.
 *
 * Links carry the program ID (`?program=prg_…`): it is opaque and never changes, so a shared link
 * keeps working whatever happens to the program's name. Older links may carry the program's slug
 * (`?program=acme`, `?slug=acme`) or `?programId=`; once the portal knows which program that is,
 * it rewrites the address bar to the one canonical form so copies of the page share the ID.
 */

/** Query parameters that may name a program, in the order the portal reads them. */
export const PROGRAM_QUERY_PARAMS = ["programId", "program", "slug"] as const;

/**
 * The canonical form of a portal URL's query string for a resolved program: `program=<id>` replaces
 * every legacy reference. Returns `null` when the URL names no program or already uses the ID only
 * (nothing to rewrite). Other parameters keep their order.
 */
export function canonicalProgramSearch(search: string, programId: string): string | null {
  const id = programId.trim();
  if (!id) return null;
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const named = PROGRAM_QUERY_PARAMS.filter((k) => params.has(k));
  if (named.length === 0) return null;
  if (named.length === 1 && named[0] === "program" && params.get("program") === id) return null;
  const next = new URLSearchParams();
  let placed = false;
  const entries: Array<[string, string]> = [];
  params.forEach((v, k) => entries.push([k, v]));
  for (const [k, v] of entries) {
    if ((PROGRAM_QUERY_PARAMS as readonly string[]).includes(k)) {
      if (!placed) next.append("program", id);
      placed = true;
      continue;
    }
    next.append(k, v);
  }
  const out = next.toString();
  return out ? `?${out}` : "";
}

