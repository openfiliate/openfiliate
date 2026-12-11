import type { Context, Hono } from "hono";
import type { ExtendedRouteHelpers } from "./extended-routes.js";

/**
 * Advisory AI fit score for partner applications (see `OpenFiliateService.screenApplication`).
 *   GET  /v1/affiliates/:id/screening   the score, if any, and whether screening is available/configured (affiliates:read)
 *   POST /v1/affiliates/:id/screening   score again now (affiliates:write; 30 per hour per workspace)
 */
export function registerScreeningRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest"> & { checkRateLimit: (db: D1Database, key: string, limit: number, windowMs: number) => Promise<boolean> },
): void {
  const { initRequest, checkRateLimit } = helpers;
  const load = async (c: Context) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const aff = await db
      .prepare(
        "SELECT a.id, a.org_id, a.program_id, a.status, g.ai_screening_criteria FROM affiliates a LEFT JOIN program_guardrails g ON g.program_id = a.program_id WHERE a.id = ? AND a.org_id = ?",
      )
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string; org_id: string; program_id: string; status: string; ai_screening_criteria: string | null }>();
    if (!aff || (ctx.restrictedProgramId && aff.program_id !== ctx.restrictedProgramId)) {
      return { error: c.json({ error: { code: "not_found", message: "No partner with this id in this workspace. Get partner ids from GET /v1/affiliates." } }, 404) };
    }
    return { ctx, db, service, aff };
  };
  const view = async (db: D1Database, affId: string) =>
    db
      .prepare("SELECT score, fit, reason, created_at FROM partner_application_screenings WHERE affiliate_id = ?")
      .bind(affId)
      .first<{ score: number; fit: string; reason: string; created_at: number }>()
      .then((r) => (r ? { score: r.score, fit: r.fit, reason: r.reason, createdAt: r.created_at } : null))
      .catch(() => null);

  app.get("/v1/affiliates/:id/screening", async (c) => {
    const r = await load(c);
    if ("error" in r) return r.error;
    return c.json({
      data: await view(r.db, r.aff.id),
      available: r.service.aiScreeningAvailable(),
      criteriaSet: Boolean(r.aff.ai_screening_criteria?.trim()),
    });
  });

  app.post("/v1/affiliates/:id/screening", async (c) => {
    const r = await load(c);
    if ("error" in r) return r.error;
    if (!r.service.aiScreeningAvailable()) {
      return c.json({ error: { code: "ai_unavailable", message: "AI screening isn't available on this deployment (it needs a Workers AI binding named AI)." } }, 501);
    }
    if (!r.aff.ai_screening_criteria?.trim()) {
      return c.json({ error: { code: "criteria_missing", message: "Describe your ideal partner first: set `aiScreeningCriteria` with PUT /v1/programs/{programId}/guardrails (or in the program's application settings)." } }, 409);
    }
    if (r.aff.status !== "pending") {
      return c.json({ error: { code: "not_pending", message: "Only applications waiting for review (status `pending`) are scored; this partner has already been reviewed." } }, 409);
    }
    if (!(await checkRateLimit(r.db, `ai_screen:${r.aff.org_id}`, 30, 3_600_000))) {
      return c.json({ error: { code: "rate_limited", message: "This workspace ran 30 AI checks in the last hour. Try again later." } }, 429);
    }
    const out = await r.service.screenApplication(r.db, r.aff.id, { force: true });
    if (out.status === "failed") return c.json({ error: { code: "ai_failed", message: "The AI check didn't work this time. Try again in a moment." } }, 502);
    return c.json({ data: await view(r.db, r.aff.id) });
  });
}
