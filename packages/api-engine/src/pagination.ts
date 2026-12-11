/**
 * Keyset (cursor) pagination for newest-first lists ordered by `(created_at DESC, id DESC)`.
 *
 * - `limit`: page size, clamped to [1, max].
 * - `cursor`: opaque token from the previous page's `nextCursor`.
 * Keyset pages stay correct while rows are inserted (unlike OFFSET) and cost the same at any depth.
 */
export interface PageRequest {
  limit: number;
  /** created_at / id of the last row of the previous page, or null for the first page. */
  after: { createdAt: number; id: string } | null;
}

export function parsePageRequest(
  query: (name: string) => string | undefined,
  opts: { defaultLimit: number; maxLimit: number },
): PageRequest | { error: string; field: "limit" | "cursor" } {
  const rawLimit = query("limit");
  let limit = opts.defaultLimit;
  if (rawLimit !== undefined && rawLimit !== "") {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1) return { error: `limit must be an integer between 1 and ${opts.maxLimit}`, field: "limit" };
    limit = Math.min(n, opts.maxLimit);
  }
  const rawCursor = query("cursor");
  if (!rawCursor) return { limit, after: null };
  const decoded = decodeCursor(rawCursor);
  if (!decoded) return { error: "cursor is invalid or expired; restart from the first page", field: "cursor" };
  return { limit, after: decoded };
}

export function encodeCursor(createdAt: number, id: string): string {
  return btoa(`${createdAt}:${id}`).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(cursor: string): { createdAt: number; id: string } | null {
  try {
    const raw = atob(cursor.replace(/-/g, "+").replace(/_/g, "/"));
    const sep = raw.indexOf(":");
    if (sep <= 0) return null;
    const createdAt = Number(raw.slice(0, sep));
    const id = raw.slice(sep + 1);
    if (!Number.isSafeInteger(createdAt) || !id || id.length > 128) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

/** SQL fragment (with its bind values) restricting rows to those after the cursor. */
export function keysetClause(page: PageRequest, alias = ""): { sql: string; binds: Array<number | string> } {
  if (!page.after) return { sql: "", binds: [] };
  const p = alias ? `${alias}.` : "";
  return {
    sql: ` AND (${p}created_at < ? OR (${p}created_at = ? AND ${p}id < ?))`,
    binds: [page.after.createdAt, page.after.createdAt, page.after.id],
  };
}

/** Fetch `limit + 1` rows, then call this to trim and build the page envelope. */
export function buildPage<T extends { created_at?: unknown; id?: unknown }>(
  rows: T[],
  limit: number,
): { data: T[]; hasMore: boolean; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  const nextCursor =
    hasMore && last && typeof last.created_at === "number" && typeof last.id === "string"
      ? encodeCursor(last.created_at, last.id)
      : null;
  return { data, hasMore, nextCursor };
}

/**
 * Optional list filters: `status`, `affiliateId`, `createdAfter` / `createdBefore` (ms epoch or
 * ISO-8601). Returns a SQL fragment plus binds, or a field error.
 */
export function parseListFilters(
  query: (name: string) => string | undefined,
  opts: { statuses?: readonly string[]; affiliate?: boolean; alias?: string; statusColumn?: string },
): { sql: string; binds: Array<string | number> } | { error: string; field: string } {
  const p = opts.alias ? `${opts.alias}.` : "";
  let sql = "";
  const binds: Array<string | number> = [];
  const status = query("status");
  if (status !== undefined && status !== "") {
    if (!opts.statuses || !opts.statuses.includes(status)) {
      return { error: `status must be one of: ${(opts.statuses ?? []).join(", ")}`, field: "status" };
    }
    sql += ` AND ${p}${opts.statusColumn ?? "status"} = ?`;
    binds.push(status);
  }
  const affiliateId = query("affiliateId");
  if (opts.affiliate && affiliateId) {
    sql += ` AND ${p}affiliate_id = ?`;
    binds.push(affiliateId);
  }
  for (const [name, op] of [
    ["createdAfter", ">="],
    ["createdBefore", "<"],
  ] as const) {
    const raw = query(name);
    if (raw === undefined || raw === "") continue;
    const ms = /^\d+$/.test(raw) ? Number(raw) : Date.parse(raw);
    if (!Number.isFinite(ms)) return { error: `${name} must be a millisecond timestamp or ISO-8601 date`, field: name };
    sql += ` AND ${p}created_at ${op} ?`;
    binds.push(ms);
  }
  return { sql, binds };
}
