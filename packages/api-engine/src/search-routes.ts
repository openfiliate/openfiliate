import type { D1Database } from "@cloudflare/workers-types";
import type { Hono } from "hono";
import { searchText, sqlContains } from "@openfiliate/core";
import { hasActorPermission } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";

interface SearchScope {
  orgId: string;
  envMode: string;
  /** null = every program of the workspace. */
  programIds: string[] | null;
}

const PER_KIND = 6;

/** Partners by name, handle, email or promo code. */
async function findPartners(db: D1Database, scope: SearchScope, q: string) {
  const text = searchText(q.replace(/^@/, ""));
  const code = q.toUpperCase();
  const programs = scope.programIds ? JSON.stringify(scope.programIds) : null;
  const { results } = await db
    .prepare(
      `SELECT a.id, a.display_name, a.referral_handle, a.email, a.status, a.program_id, p.name AS program_name
       FROM affiliates a JOIN programs p ON p.id = a.program_id
       WHERE a.org_id = ? AND a.env_mode = ? AND a.gdpr_redacted_at IS NULL
         AND (? IS NULL OR a.program_id IN (SELECT value FROM json_each(?)))
         AND (${sqlContains("a.display_name")} OR ${sqlContains("a.referral_handle")} OR ${sqlContains("a.email")}
              OR a.id IN (SELECT c.affiliate_id FROM coupons c WHERE UPPER(c.code) >= ? AND UPPER(c.code) < ? AND c.org_id = ? AND c.is_safelink = 0))
       ORDER BY LOWER(a.referral_handle) = ? DESC, a.created_at DESC LIMIT ?`,
    )
    .bind(scope.orgId, scope.envMode, programs, programs, text, text, text, code, `${code}\uffff`, scope.orgId, q.replace(/^@/, "").toLowerCase(), PER_KIND)
    .all<{ id: string; display_name: string; referral_handle: string; email: string; status: string; program_id: string; program_name: string }>();
  return results.map((r) => ({
    id: r.id,
    name: r.display_name,
    handle: r.referral_handle,
    email: r.email,
    status: r.status,
    programId: r.program_id,
    programName: r.program_name,
  }));
}

/**
 * Orders by the start of their number, as typed, in capitals and after a "#". Goes through the workspace's orders
 * once, newest first, and stops when the list is full. Not through the order-number index: it holds every
 * workspace's orders, and payment ids all start alike.
 */
async function findOrders(db: D1Database, scope: SearchScope, q: string) {
  const starts = [...new Set([q, q.toUpperCase(), q.toLowerCase(), `#${q}`])];
  const programs = scope.programIds ? JSON.stringify(scope.programIds) : null;
  const { results } = await db
    .prepare(
      `SELECT v.id, v.external_order_id, v.status, v.gross_amount_minor, v.base_currency, v.created_at, v.program_id, p.name AS program_name, a.display_name AS partner_name
       FROM conversions v
       CROSS JOIN programs p ON p.id = v.program_id
       LEFT JOIN affiliates a ON a.id = v.affiliate_id
       WHERE v.org_id = ? AND v.env_mode = ? AND (${starts.map(() => "(+v.external_order_id >= ? AND +v.external_order_id < ? || char(65535))").join(" OR ")})
         AND (? IS NULL OR v.program_id IN (SELECT value FROM json_each(?)))
       ORDER BY v.created_at DESC LIMIT ?`,
    )
    .bind(scope.orgId, scope.envMode, ...starts.flatMap((s) => [s, s]), programs, programs, PER_KIND)
    .all<{
      id: string;
      external_order_id: string;
      status: string;
      gross_amount_minor: number;
      base_currency: string;
      created_at: number;
      program_id: string;
      program_name: string;
      partner_name: string | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    orderId: r.external_order_id,
    status: r.status,
    amountMinor: r.gross_amount_minor,
    currency: r.base_currency,
    createdAt: r.created_at,
    partnerName: r.partner_name,
    programId: r.program_id,
    programName: r.program_name,
  }));
}

/**
 * One search box for a workspace with several brands: partners and orders of every program the caller may see,
 * each with its program, so nobody has to guess which brand to switch to first.
 */
export function registerSearchRoutes(app: Hono, helpers: Pick<ExtendedRouteHelpers, "initRequest" | "getAuthenticatedActor">): void {
  app.get("/v1/search", async (c) => {
    const { ctx, db } = await helpers.initRequest(c.req.raw);
    const q = (c.req.query("q") ?? "").trim().slice(0, 100);
    const actor = helpers.getAuthenticatedActor?.(c.req.raw);
    const scope: SearchScope = {
      orgId: ctx.orgId,
      envMode: ctx.envMode,
      // Someone with several programs, but not all, searches the ones they have, not only the open one.
      programIds: actor?.programIds ?? (ctx.restrictedProgramId ? [ctx.restrictedProgramId] : null),
    };
    // One letter would match nearly everyone.
    if (q.replace(/^[@#]/, "").length < 2) return c.json({ partners: [], orders: [] });
    const may = (permission: "affiliates:read" | "conversions:read") => !actor || hasActorPermission(actor, permission);
    const [partners, orders] = await Promise.all([
      may("affiliates:read") ? findPartners(db, scope, q) : [],
      may("conversions:read") ? findOrders(db, scope, q) : [],
    ]);
    return c.json({ partners, orders });
  });
}
