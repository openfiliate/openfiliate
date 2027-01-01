import { pickProgram, programPickProblem } from "@openfiliate/db";

/**
 * Program references in URLs and API inputs.
 *
 * The program ID (`prg_…`) is the canonical identifier: it is opaque, never changes and is unique
 * across every workspace, so links and API calls should carry it (`?program=prg_…`, `programId`).
 * A program's slug is only a legacy alias kept so links shared before IDs were used keep working.
 * Slugs are unique per workspace only (`UNIQUE (org_id, slug)`) and are fixed when the program is
 * created (renaming a program changes its name, never its slug), so an old slug link always reaches
 * the same program. A slug is therefore resolved strictly inside one workspace and never across
 * workspaces: two workspaces may both have a program called `acme`.
 */

export type ProgramRefMatch = "id" | "slug";

export interface ResolvedProgramRef {
  id: string;
  orgId: string;
  slug: string;
  /** How the reference matched: callers echo the canonical `id` back so clients can switch to it. */
  matchedBy: ProgramRefMatch;
}

export { portalJoinUrl, withLinkParams, withPortalProgram } from "@openfiliate/core";

const MAX_REF_LENGTH = 200;

function cleanRef(ref: unknown): string {
  if (typeof ref !== "string") return "";
  const trimmed = ref.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_REF_LENGTH ? trimmed : "";
}

/** The reference a request body names: `programId` wins; `programSlug` is the deprecated alias. */
export function programRefFromInput(input: { programId?: unknown; programSlug?: unknown } | null | undefined): string {
  return cleanRef(input?.programId) || cleanRef(input?.programSlug);
}

/**
 * Resolve a program reference (ID, or a legacy slug) to its program.
 *
 * - `orgId` set: the ID or the slug must belong to that workspace; the ID is tried first, so a slug
 *   can never shadow another program's ID.
 * - `orgId` null (a request that names no workspace, e.g. the shared partner portal): only an exact
 *   program ID resolves. A bare slug is ambiguous across workspaces and resolves to nothing.
 */
export async function resolveProgramRef(
  db: D1Database,
  ref: unknown,
  opts: { orgId: string | null; activeOnly?: boolean },
): Promise<ResolvedProgramRef | null> {
  const value = cleanRef(ref);
  if (!value) return null;
  const statusSql = opts.activeOnly ? " AND status = 'active'" : "";
  type Row = { id: string; org_id: string; slug: string };
  const toResult = (row: Row | null, matchedBy: ProgramRefMatch): ResolvedProgramRef | null =>
    row ? { id: row.id, orgId: row.org_id, slug: row.slug, matchedBy } : null;

  if (opts.orgId === null) {
    const row = await db
      .prepare(`SELECT id, org_id, slug FROM programs WHERE id = ?${statusSql} LIMIT 1`)
      .bind(value)
      .first<Row>();
    return toResult(row, "id");
  }

  const byId = await db
    .prepare(`SELECT id, org_id, slug FROM programs WHERE org_id = ? AND id = ?${statusSql} LIMIT 1`)
    .bind(opts.orgId, value)
    .first<Row>();
  if (byId) return toResult(byId, "id");
  const bySlug = await db
    .prepare(`SELECT id, org_id, slug FROM programs WHERE org_id = ? AND slug = ?${statusSql} LIMIT 1`)
    .bind(opts.orgId, value)
    .first<Row>();
  return toResult(bySlug, "slug");
}

/**
 * A key or token limited to one program always means that one. For calls where the program is required:
 * everybody else has to name it, so that adding a second program can't change where their data goes.
 */
export function fillProgramFromKey(ctx: { restrictedProgramId?: string | null }, body: unknown): void {
  const b = body as { programId?: unknown } | null | undefined;
  if (b && typeof b === "object" && ctx.restrictedProgramId && !cleanRef(b.programId)) b.programId = ctx.restrictedProgramId;
}

/**
 * The program of a write that doesn't name one: the key's own program, or the workspace's only one. Sets
 * `body.programId` and returns null, or returns what to answer when none or several fit.
 */
export async function fillBodyProgram(
  db: D1Database,
  ctx: { orgId: string; restrictedProgramId?: string | null },
  body: { programId?: string },
): Promise<ReturnType<typeof programPickProblem> | null> {
  if (cleanRef(body.programId)) return null;
  if (ctx.restrictedProgramId) {
    body.programId = ctx.restrictedProgramId;
    return null;
  }
  const pick = await pickProgram(db, ctx.orgId);
  if (!pick.program) return programPickProblem(pick, { listChoices: true });
  body.programId = pick.program.id;
  return null;
}

/**
 * Partner-portal form of {@link resolveProgramRef}: the request's workspace first (ID or slug);
 * when the request names no workspace (`hasScopedOrg` false, the shared default org), a program ID
 * from any workspace still resolves, but a slug never leaves the request's own workspace.
 */
export async function resolvePortalProgramRef(
  db: D1Database,
  ref: unknown,
  opts: { orgId: string; hasScopedOrg: boolean; activeOnly?: boolean },
): Promise<ResolvedProgramRef | null> {
  const inOrg = await resolveProgramRef(db, ref, { orgId: opts.orgId, activeOnly: opts.activeOnly });
  if (inOrg || opts.hasScopedOrg) return inOrg;
  return resolveProgramRef(db, ref, { orgId: null, activeOnly: opts.activeOnly });
}
