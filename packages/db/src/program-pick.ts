/**
 * Which program a request belongs to when it doesn't name one.
 *
 * One workspace can run a program per brand, so "the newest active program" is a guess that sends one brand's
 * sales to another the day a second brand is added. This uses evidence only, and otherwise says so:
 *
 * 1. the site the request came from, when it is the site of exactly one program;
 * 2. the only program there is (archived ones don't count, paused ones only when none is active);
 * 3. the connection it came through: one made without a program belongs to the program that was running then,
 *    however many are created later.
 */
export interface PickedProgram {
  id: string;
  name: string;
  status: string;
  currency: string;
  primary_landing_url: string;
  created_at: number;
  updated_at: number;
}

export type ProgramPick =
  | { program: PickedProgram; via: "site" | "connection" | "only" }
  /** `program_required`: several programs fit, and `choices` are those. */
  | { program: null; reason: "program_not_found" | "program_required"; choices: PickedProgram[] };

/** The host of a URL, origin or bare domain, lower case and without `www.`; "" when it isn't one. */
export function siteHost(raw: string | null | undefined): string {
  const value = (raw ?? "").trim();
  if (!value) return "";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  } catch {
    return "";
  }
}

/**
 * The program whose site this is: the exact host first, then the closest parent domain (`shop.brand.com` belongs
 * to `brand.com`, but to `shop.brand.com` if a program has that site). Null when none or several fit equally.
 */
export function programForSite<P extends { primary_landing_url: string | null }>(programs: readonly P[], site: string | null | undefined): P | null {
  const host = siteHost(site);
  if (!host) return null;
  let best: P[] = [];
  let bestLength = 0;
  for (const p of programs) {
    const own = siteHost(p.primary_landing_url);
    if (!own || (host !== own && !host.endsWith(`.${own}`))) continue;
    if (own.length > bestLength) {
      best = [p];
      bestLength = own.length;
    } else if (own.length === bestLength) best.push(p);
  }
  return best.length === 1 ? best[0]! : null;
}

/** See the file comment. `connectedAt` is when the connection without a program was made. */
export async function pickProgram(
  db: Pick<D1Database, "prepare">,
  orgId: string,
  evidence: { site?: string | null; connectedAt?: number | null } = {},
): Promise<ProgramPick> {
  const all = (
    await db
      .prepare("SELECT id, name, status, currency, primary_landing_url, created_at, updated_at FROM programs WHERE org_id = ? ORDER BY created_at ASC, id ASC LIMIT 1000")
      .bind(orgId)
      .all<PickedProgram>()
  ).results;
  const running = all.filter((p) => p.status !== "archived");
  const active = running.filter((p) => p.status === "active");

  // Two programs can share a site (one paused, its replacement active): the active one goes first.
  const bySite = programForSite(active, evidence.site) ?? programForSite(running, evidence.site);
  if (bySite) return { program: bySite, via: "site" };

  const candidates = active.length > 0 ? active : running;
  if (candidates.length === 1) return { program: candidates[0]!, via: "only" };
  if (candidates.length === 0) return { program: null, reason: "program_not_found", choices: [] };

  const at = evidence.connectedAt;
  if (at != null) {
    // Archiving updates the row, so a program archived after `at` was still running then.
    const then = all.filter((p) => p.created_at <= at && (p.status !== "archived" || p.updated_at > at));
    // Connected before the first program existed: that first program is what it was made for.
    const its = then.length === 1 ? then[0]! : all[0]!.created_at > at ? all[0]! : null;
    if (its && candidates.includes(its)) return { program: its, via: "connection" };
  }
  return { program: null, reason: "program_required", choices: candidates };
}

/**
 * What to answer when no program could be told. `listChoices` names the programs, for callers allowed to read
 * them (a signed-in person or a secret key, never a browser's publishable key).
 */
export function programPickProblem(
  pick: Extract<ProgramPick, { program: null }>,
  opts: { listChoices?: boolean } = {},
): { status: 400 | 404; error: { code: string; message: string; programs?: Array<{ id: string; name: string }> } } {
  if (pick.reason === "program_not_found") {
    return { status: 404, error: { code: "program_not_found", message: "This workspace has no active program." } };
  }
  return {
    status: 400,
    error: {
      code: "program_required",
      message: "This workspace runs several programs. Send programId to say which one.",
      ...(opts.listChoices ? { programs: pick.choices.slice(0, 50).map((p) => ({ id: p.id, name: p.name })) } : {}),
    },
  };
}
