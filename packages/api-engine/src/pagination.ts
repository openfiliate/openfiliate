/**
 * Keyset (cursor) pagination for newest-first lists ordered by `(created_at DESC, id DESC)`.
 *
 * - `limit`: page size, clamped to [1, max].
 * - `cursor`: opaque token from the previous page's `nextCursor`.
 * Keyset pages stay correct while rows are inserted (unlike OFFSET) and cost the same at any depth.
 */
import { searchText, sqlStartsWith } from "@openfiliate/core";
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
 * Optional list filters: `status` (one, or several separated by commas), `affiliateId`, `createdAfter` / `createdBefore` (ms epoch or
 * ISO-8601). Returns a SQL fragment plus binds, or a field error. Write `${org}org_id = ?`: with one partner named,
 * the "+" makes SQLite go through the partner's rows instead of the whole workspace.
 */
export function parseListFilters(
  query: (name: string) => string | undefined,
  opts: { statuses?: readonly string[]; affiliate?: boolean; alias?: string; statusColumn?: string },
): { sql: string; binds: Array<string | number>; org: "+" | "" } | { error: string; field: string } {
  const p = opts.alias ? `${opts.alias}.` : "";
  let sql = "";
  const binds: Array<string | number> = [];
  const status = query("status");
  if (status !== undefined && status !== "") {
    const wanted = [...new Set(status.split(",").map((s) => s.trim()).filter(Boolean))];
    if (!opts.statuses || wanted.length === 0 || wanted.some((s) => !opts.statuses!.includes(s))) {
      return { error: `status must be one or more (comma-separated) of: ${(opts.statuses ?? []).join(", ")}`, field: "status" };
    }
    sql += ` AND ${p}${opts.statusColumn ?? "status"} IN (${wanted.map(() => "?").join(", ")})`;
    binds.push(...wanted);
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
  return { sql, binds, org: opts.affiliate && affiliateId ? "+" : "" };
}

/**
 * `q` on orders and commissions: the start of an order number, or of a partner's name, handle or email.
 * Order numbers are matched as typed, in upper and lower case and after a "#", each through the order-number index.
 */
export function orderSearchClause(
  raw: string | undefined,
  scope: { orgId: string; envMode: string },
  on: "conversions" | "commissions",
): { sql: string; binds: string[] } {
  const q = (raw ?? "").trim().slice(0, 100);
  if (!q) return { sql: "", binds: [] };
  const starts = [...new Set([q, q.toUpperCase(), q.toLowerCase(), `#${q}`])];
  const orders = starts.map(() => "(external_order_id >= ? AND external_order_id < ?)").join(" OR ");
  const orderBinds = starts.flatMap((s) => [s, `${s}\uffff`]);
  const partnerText = searchText(q.replace(/^@/, ""));
  const partners = `affiliate_id IN (SELECT id FROM affiliates WHERE org_id = ? AND env_mode = ? AND (${sqlStartsWith("referral_handle")} OR ${sqlStartsWith("display_name")} OR ${sqlStartsWith("normalized_email")}))`;
  const partnerBinds = [scope.orgId, scope.envMode, partnerText, partnerText, partnerText];
  return on === "conversions"
    ? { sql: ` AND (${orders} OR ${partners})`, binds: [...orderBinds, ...partnerBinds] }
    : {
        sql: ` AND (conversion_id IN (SELECT id FROM conversions WHERE org_id = ? AND env_mode = ? AND (${orders})) OR ${partners})`,
        binds: [scope.orgId, scope.envMode, ...orderBinds, ...partnerBinds],
      };
}

/** Adds how each order's customer was credited to the partner (`attribution_method`: a link, a code, by hand…), so a list can say why. */
export async function withCreditMethod<T extends object>(db: D1Database, orgId: string, rows: T[]): Promise<Array<T & { attribution_method: string | null }>> {
  const customerOf = (r: T) => (r as { customer_id?: unknown }).customer_id;
  const ids = JSON.stringify([...new Set(rows.map(customerOf).filter((v): v is string => typeof v === "string" && v !== ""))]);
  const customers =
    ids === "[]"
      ? []
      : (
          await db
            .prepare(`SELECT cu.id,
                      CASE WHEN cu.attribution_method = 'link_click' AND (SELECT ac.sub1 FROM attributed_clicks ac WHERE ac.id = cu.click_id) = 'referral_handle'
                           THEN 'partner_name' ELSE cu.attribution_method END AS attribution_method
               FROM customers cu WHERE cu.id IN (SELECT value FROM json_each(?)) AND +cu.org_id = ?`)
            .bind(ids, orgId)
            .all<{ id: string; attribution_method: string }>()
        ).results;
  const methodOf = new Map(customers.map((c) => [c.id, c.attribution_method]));
  return rows.map((r) => ({ ...r, attribution_method: methodOf.get(customerOf(r) as string) ?? null }));
}

/** Adds the partner's name and handle (and a commission's order number) to a page of rows, so a list never shows bare ids. */
export async function withPartnerNames<T extends { affiliate_id?: unknown; conversion_id?: unknown }>(
  db: D1Database,
  orgId: string,
  rows: T[],
): Promise<Array<T & { partner_name: string | null; partner_handle: string | null; external_order_id?: string | null }>> {
  const ids = (pick: (r: T) => unknown) => JSON.stringify([...new Set(rows.map(pick).filter((v): v is string => typeof v === "string" && v !== ""))]);
  const partnerIds = ids((r) => r.affiliate_id);
  const orderIds = ids((r) => r.conversion_id);
  const [partners, orders] = await Promise.all([
    partnerIds === "[]"
      ? []
      : db
          .prepare("SELECT id, display_name, referral_handle FROM affiliates WHERE id IN (SELECT value FROM json_each(?)) AND org_id = ?")
          .bind(partnerIds, orgId)
          .all<{ id: string; display_name: string | null; referral_handle: string | null }>()
          .then((r) => r.results),
    orderIds === "[]"
      ? []
      : db
          .prepare("SELECT id, external_order_id FROM conversions WHERE id IN (SELECT value FROM json_each(?)) AND org_id = ?")
          .bind(orderIds, orgId)
          .all<{ id: string; external_order_id: string | null }>()
          .then((r) => r.results),
  ]);
  const partnerById = new Map(partners.map((a) => [a.id, a]));
  const orderById = new Map(orders.map((o) => [o.id, o.external_order_id]));
  return rows.map((r) => {
    const a = partnerById.get(r.affiliate_id as string);
    return {
      ...r,
      partner_name: a?.display_name ?? null,
      partner_handle: a?.referral_handle ?? null,
      ...("conversion_id" in r ? { external_order_id: orderById.get(r.conversion_id as string) ?? null } : {}),
    };
  });
}
