import type { Hono } from "hono";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import { parseKeywords } from "./trademark-monitor.js";

/**
 * Trademark-bidding monitoring settings and findings (see trademark-monitor.ts).
 *   GET /v1/programs/:id/trademark-monitoring   { enabled, keywords, available, planAllows }
 *   PUT /v1/programs/:id/trademark-monitoring   { enabled, keywords: string[] (1–5, each 2–80 chars) }
 * Starting it needs a plan that includes brand-bidding alerts. A program that already has it on keeps it, and can
 * change its keywords: nothing a brand relies on stops by itself.
 *   GET /v1/programs/:id/trademark-findings     latest findings with the partner
 */
/** Latest ads found bidding on the program's brand keywords, with the partner they lead to (newest first). */
export async function listTrademarkFindings(db: D1Database, orgId: string, programId: string, limit = 100) {
  const rows = (
    await db
      .prepare(
        `SELECT f.id, f.affiliate_id, a.display_name, a.referral_handle, f.keyword, f.ad_title, f.ad_url, f.displayed_url, f.found_at
         FROM trademark_ad_findings f LEFT JOIN affiliates a ON a.id = f.affiliate_id
         WHERE f.org_id = ? AND f.program_id = ? ORDER BY f.found_at DESC LIMIT ?`,
      )
      .bind(orgId, programId, Math.max(1, Math.min(100, Math.round(limit))))
      .all<{ id: string; affiliate_id: string; display_name: string | null; referral_handle: string | null; keyword: string; ad_title: string; ad_url: string; displayed_url: string | null; found_at: number }>()
  ).results;
  return rows.map((x) => ({
    id: x.id,
    affiliateId: x.affiliate_id,
    partnerName: x.display_name,
    handle: x.referral_handle,
    keyword: x.keyword,
    adTitle: x.ad_title,
    adUrl: x.ad_url,
    displayedUrl: x.displayed_url,
    foundAt: x.found_at,
  }));
}

export function registerTrademarkRoutes(app: Hono, helpers: Pick<ExtendedRouteHelpers, "initRequest">): void {
  const { initRequest } = helpers;
  const load = async (req: Request, programId: string) => {
    const { ctx, db, service, ports } = await initRequest(req);
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) return null;
    const prog = await db.prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?").bind(programId, ctx.orgId).first<{ id: string }>();
    if (!prog) return null;
    await db.prepare("INSERT OR IGNORE INTO program_guardrails (program_id, org_id, updated_at) VALUES (?, ?, ?)").bind(programId, ctx.orgId, Date.now()).run().catch(() => {});
    return { ctx, db, service, ports };
  };
  const notFound = { error: { code: "not_found", message: "No program with this id in this workspace (or your key is limited to another program). Get program ids from GET /v1/programs." } };

  app.get("/v1/programs/:id/trademark-monitoring", async (c) => {
    const r = await load(c.req.raw, c.req.param("id"));
    if (!r) return c.json(notFound, 404);
    const g = await r.db
      .prepare("SELECT trademark_monitoring, trademark_keywords_json FROM program_guardrails WHERE program_id = ?")
      .bind(c.req.param("id"))
      .first<{ trademark_monitoring: number | null; trademark_keywords_json: string | null }>();
    const plan = await r.ports.quota.check(r.ctx, "brand_bid_shield");
    return c.json({
      data: {
        enabled: g?.trademark_monitoring === 1,
        keywords: parseKeywords(g?.trademark_keywords_json),
        available: r.service.trademarkMonitoringAvailable(),
        planAllows: plan.allowed,
      },
    });
  });

  app.put("/v1/programs/:id/trademark-monitoring", async (c) => {
    const r = await load(c.req.raw, c.req.param("id"));
    if (!r) return c.json(notFound, 404);
    const body = (await c.req.json().catch(() => ({}))) as { enabled?: unknown; keywords?: unknown };
    const keywords = Array.isArray(body.keywords) ? [...new Set(body.keywords.map((k) => String(k).trim()).filter(Boolean))] : [];
    if (keywords.length > 5 || keywords.some((k) => k.length < 2 || k.length > 80)) {
      return c.json({ error: { code: "validation_failed", field: "keywords", message: "Send `keywords` as a list of up to 5 brand terms, each 2–80 characters (e.g. [\"acme\", \"acme app\"])." } }, 400);
    }
    if (body.enabled === true && keywords.length === 0) {
      return c.json({ error: { code: "validation_failed", field: "keywords", message: "Add at least one brand keyword to `keywords` before setting `enabled: true`." } }, 400);
    }
    const plan = await r.ports.quota.check(r.ctx, "brand_bid_shield");
    if (body.enabled === true && !plan.allowed) {
      const saved = await r.db
        .prepare("SELECT trademark_monitoring FROM program_guardrails WHERE program_id = ?")
        .bind(c.req.param("id"))
        .first<{ trademark_monitoring: number | null }>();
      if (saved?.trademark_monitoring !== 1) {
        return c.json(
          { error: { code: "plan_upgrade_required", message: plan.reason ?? "Brand-bidding alerts need the Scale plan or higher", upgradeTier: plan.upgradeTier ?? "scale" } },
          403,
        );
      }
    }
    await r.db
      .prepare("UPDATE program_guardrails SET trademark_monitoring = ?, trademark_keywords_json = ?, updated_at = ? WHERE program_id = ? AND org_id = ?")
      .bind(body.enabled === true ? 1 : 0, JSON.stringify(keywords), Date.now(), c.req.param("id"), r.ctx.orgId)
      .run();
    await r.service.writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "program.trademark_monitoring_saved", "program", c.req.param("id"), { enabled: body.enabled === true, keywords }).catch(() => {});
    return c.json({ data: { enabled: body.enabled === true, keywords, available: r.service.trademarkMonitoringAvailable(), planAllows: plan.allowed } });
  });

  app.get("/v1/programs/:id/trademark-findings", async (c) => {
    const r = await load(c.req.raw, c.req.param("id"));
    if (!r) return c.json(notFound, 404);
    return c.json({ data: await listTrademarkFindings(r.db, r.ctx.orgId, c.req.param("id")) });
  });
}
