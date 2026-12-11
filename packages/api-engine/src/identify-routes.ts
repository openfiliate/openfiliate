import type { Hono } from "hono";
import { encryptField } from "@openfiliate/core";
import { requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";

/**
 * Signed identify (opt-in per program), like identity verification in support widgets:
 *   GET  /v1/programs/:id/identify-settings   { required, hasSecret }
 *   POST /v1/programs/:id/identify-secret     create or replace the secret; returned once
 *   PUT  /v1/programs/:id/identify-settings   { required: boolean } (needs a secret first)
 * When required, browser identify calls (publishable key) must send
 * identitySignature = hex HMAC-SHA256(secret, externalId), computed on the brand's server.
 */
export function registerIdentifyRoutes(app: Hono, helpers: Pick<ExtendedRouteHelpers, "initRequest">): void {
  const { initRequest } = helpers;
  const load = async (req: Request, programId: string) => {
    const { ctx, db, bindings, service } = await initRequest(req);
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) return null;
    const prog = await db.prepare("SELECT id FROM programs WHERE id = ? AND org_id = ?").bind(programId, ctx.orgId).first<{ id: string }>();
    if (!prog) return null;
    await db
      .prepare("INSERT OR IGNORE INTO program_guardrails (program_id, org_id, updated_at) VALUES (?, ?, ?)")
      .bind(programId, ctx.orgId, Date.now())
      .run()
      .catch(() => {});
    return { ctx, db, bindings, service };
  };
  const notFound = { error: { code: "not_found", message: "No program with this id in this workspace (or your key is limited to another program). Get program ids from GET /v1/programs." } };

  app.get("/v1/programs/:id/identify-settings", async (c) => {
    const r = await load(c.req.raw, c.req.param("id"));
    if (!r) return c.json(notFound, 404);
    const g = await r.db
      .prepare("SELECT identify_secret_enc, require_signed_identify FROM program_guardrails WHERE program_id = ?")
      .bind(c.req.param("id"))
      .first<{ identify_secret_enc: string | null; require_signed_identify: number | null }>();
    return c.json({ data: { required: g?.require_signed_identify === 1, hasSecret: Boolean(g?.identify_secret_enc) } });
  });

  app.post("/v1/programs/:id/identify-secret", async (c) => {
    const r = await load(c.req.raw, c.req.param("id"));
    if (!r) return c.json(notFound, 404);
    const secretRes = requireSigningSecret(r.bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const secret = `ofid_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    await r.db
      .prepare("UPDATE program_guardrails SET identify_secret_enc = ?, updated_at = ? WHERE program_id = ? AND org_id = ?")
      .bind(
        await encryptField(secret, secretRes.secret, { orgId: r.ctx.orgId, purpose: "program_guardrails.identify_secret_enc" }),
        Date.now(),
        c.req.param("id"),
        r.ctx.orgId,
      )
      .run();
    await r.service.writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "program.identify_secret_rotated", "program", c.req.param("id"), {}).catch(() => {});
    c.header("Cache-Control", "no-store");
    return c.json({ data: { secret } }, 201);
  });

  app.put("/v1/programs/:id/identify-settings", async (c) => {
    const r = await load(c.req.raw, c.req.param("id"));
    if (!r) return c.json(notFound, 404);
    const body = (await c.req.json().catch(() => ({}))) as { required?: unknown };
    if (typeof body.required !== "boolean") {
      return c.json({ error: { code: "validation_failed", field: "required", message: "Send `required` as true or false." } }, 400);
    }
    const g = await r.db.prepare("SELECT identify_secret_enc FROM program_guardrails WHERE program_id = ?").bind(c.req.param("id")).first<{ identify_secret_enc: string | null }>();
    if (body.required && !g?.identify_secret_enc) {
      return c.json({ error: { code: "secret_missing", message: "Create an identify secret first (POST /v1/programs/{id}/identify-secret), sign identify calls with it on your server, then turn this on." } }, 409);
    }
    await r.db
      .prepare("UPDATE program_guardrails SET require_signed_identify = ?, updated_at = ? WHERE program_id = ? AND org_id = ?")
      .bind(body.required ? 1 : 0, Date.now(), c.req.param("id"), r.ctx.orgId)
      .run();
    await r.service.writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "program.signed_identify_changed", "program", c.req.param("id"), { required: body.required }).catch(() => {});
    return c.json({ data: { required: body.required, hasSecret: true } });
  });
}
