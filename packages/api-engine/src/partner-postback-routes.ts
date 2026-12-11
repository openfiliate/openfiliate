import type { Context, Hono } from "hono";
import { requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import {
  PARTNER_POSTBACK_MACROS,
  deliverPartnerPostback,
  generatePostbackSecret,
  renderPostbackUrl,
  validatePostbackTemplate,
} from "./partner-postbacks.js";
import type { authenticatePortalAffiliate as AuthenticatePortalAffiliate } from "./routes.js";

/**
 * Partner postback settings (portal session, the partner's own only):
 *   GET    /portal/api/postback               URL, signing secret, macros, last 20 deliveries
 *   PUT    /portal/api/postback               save { url } (creates the signing secret the first time)
 *   DELETE /portal/api/postback               remove it
 *   POST   /portal/api/postback/rotate-secret new signing secret
 *   POST   /portal/api/postback/test          send a test call now (event=test, test=1)
 * Brand (console / API):
 *   GET    /v1/affiliates/:id/postback        whether the partner uses one, its host and recent results
 */
export function registerPartnerPostbackRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest"> & {
    authenticatePortalAffiliate: typeof AuthenticatePortalAffiliate;
    checkRateLimit: (db: D1Database, key: string, limit: number, windowMs: number) => Promise<boolean>;
  },
): void {
  const { initRequest, authenticatePortalAffiliate, checkRateLimit } = helpers;

  const portalPartner = async (c: Context, opts: { write?: boolean } = {}) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return { error: c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status) };
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: !opts.write });
    if (!auth.ok) return { error: c.json({ error: { code: auth.code, message: auth.message } }, auth.status) };
    if (opts.write && auth.claims.impersonatedBy) {
      return { error: c.json({ error: { code: "impersonated_session_forbidden", message: "A team preview can't change the partner's postback." } }, 403) };
    }
    const claims = auth.claims;
    // Only the partner signed in themselves sees the full URL and the signing secret. A brand preview,
    // a session the brand's server signed in (single sign-on) and a connected OAuth app see the host only.
    const secretHidden = Boolean(claims.impersonatedBy || claims.mintedBy || Array.isArray(claims.oauthScopes) || claims.jti);
    return { db, service, aff: auth.affiliate, secretHidden };
  };

  const recentDeliveries = async (db: D1Database, orgId: string, affiliateId: string) =>
    (
      await db
        .prepare(
          `SELECT id, event, conversion_id, attempt, status, http_status, error, created_at, updated_at
           FROM partner_postback_deliveries WHERE org_id = ? AND affiliate_id = ? ORDER BY created_at DESC LIMIT 20`,
        )
        .bind(orgId, affiliateId)
        .all<{ id: string; event: string; conversion_id: string | null; attempt: number; status: string; http_status: number | null; error: string | null; created_at: number; updated_at: number }>()
        .catch(() => ({ results: [] as never[] }))
    ).results.map((d) => ({
      id: d.id,
      event: d.event,
      conversionId: d.conversion_id,
      attempt: d.attempt,
      status: d.status,
      httpStatus: d.http_status,
      error: d.error,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
    }));

  app.get("/portal/api/postback", async (c) => {
    const r = await portalPartner(c);
    if ("error" in r) return r.error;
    const row = await r.db
      .prepare("SELECT url_template, secret_enc, updated_at FROM partner_postbacks WHERE affiliate_id = ? AND org_id = ?")
      .bind(r.aff.id, r.aff.org_id)
      .first<{ url_template: string; secret_enc: string; updated_at: number }>();
    c.header("Cache-Control", "no-store");
    // A brand preview, brand-minted session or OAuth app sees that a postback exists, not where its
    // parameters go or its signing secret.
    let previewHost: string | null = null;
    try {
      previewHost = row && r.secretHidden ? new URL(row.url_template.replace(/\{[^}]*\}/g, "x")).host : null;
    } catch {
      previewHost = null;
    }
    return c.json({
      url: row ? (r.secretHidden ? `https://${previewHost ?? "?"}/…` : row.url_template) : null,
      secret: row && !r.secretHidden ? await r.service.decryptPartnerSecret(row.secret_enc, r.aff.org_id) : null,
      updatedAt: row?.updated_at ?? null,
      macros: PARTNER_POSTBACK_MACROS,
      deliveries: await recentDeliveries(r.db, r.aff.org_id, r.aff.id),
    });
  });

  app.put("/portal/api/postback", async (c) => {
    const r = await portalPartner(c, { write: true });
    if ("error" in r) return r.error;
    if (r.aff.status !== "active") {
      return c.json({ error: { code: "account_inactive", message: "Postbacks are available once your partnership is approved." } }, 403);
    }
    if (!(await checkRateLimit(r.db, `portal_postback:${r.aff.id}`, 20, 3_600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many changes; please wait a little." } }, 429);
    }
    const url = String(((await c.req.json().catch(() => ({}))) as { url?: unknown }).url ?? "").trim();
    const check = validatePostbackTemplate(url);
    if (!check.ok) return c.json({ error: { code: "invalid_postback_url", field: "url", message: check.reason } }, 400);
    const now = Date.now();
    const existing = await r.db
      .prepare("SELECT secret_enc FROM partner_postbacks WHERE affiliate_id = ? AND org_id = ?")
      .bind(r.aff.id, r.aff.org_id)
      .first<{ secret_enc: string }>();
    const secretEnc = existing?.secret_enc ?? (await r.service.encryptPartnerSecret(generatePostbackSecret(), r.aff.org_id));
    await r.db
      .prepare(
        `INSERT INTO partner_postbacks (affiliate_id, org_id, url_template, secret_enc, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(affiliate_id) DO UPDATE SET url_template = excluded.url_template, updated_at = excluded.updated_at`,
      )
      .bind(r.aff.id, r.aff.org_id, url, secretEnc, now, now)
      .run();
    await r.service.writeAuditLog(r.db, r.aff.org_id, "affiliate", r.aff.id, "partner.postback_saved", "affiliate", r.aff.id, { host: new URL(url.replace(/\{[^}]*\}/g, "x")).host }).catch(() => {});
    return c.json({ ok: true, url, secret: r.secretHidden ? null : await r.service.decryptPartnerSecret(secretEnc, r.aff.org_id) });
  });

  app.delete("/portal/api/postback", async (c) => {
    const r = await portalPartner(c, { write: true });
    if ("error" in r) return r.error;
    await r.db.prepare("DELETE FROM partner_postbacks WHERE affiliate_id = ? AND org_id = ?").bind(r.aff.id, r.aff.org_id).run();
    await r.service.writeAuditLog(r.db, r.aff.org_id, "affiliate", r.aff.id, "partner.postback_removed", "affiliate", r.aff.id, {}).catch(() => {});
    return c.json({ ok: true });
  });

  app.post("/portal/api/postback/rotate-secret", async (c) => {
    const r = await portalPartner(c, { write: true });
    if ("error" in r) return r.error;
    const secret = generatePostbackSecret();
    const res = await r.db
      .prepare("UPDATE partner_postbacks SET secret_enc = ?, updated_at = ? WHERE affiliate_id = ? AND org_id = ?")
      .bind(await r.service.encryptPartnerSecret(secret, r.aff.org_id), Date.now(), r.aff.id, r.aff.org_id)
      .run();
    if (!res.meta?.changes) return c.json({ error: { code: "not_found", message: "Save a postback URL first." } }, 404);
    return c.json({ ok: true, secret: r.secretHidden ? null : secret });
  });

  app.post("/portal/api/postback/test", async (c) => {
    const r = await portalPartner(c, { write: true });
    if ("error" in r) return r.error;
    if (!(await checkRateLimit(r.db, `portal_postback_test:${r.aff.id}`, 10, 600_000))) {
      return c.json({ error: { code: "rate_limited", message: "Too many test calls; try again in a few minutes." } }, 429);
    }
    const row = await r.db
      .prepare("SELECT url_template, secret_enc FROM partner_postbacks WHERE affiliate_id = ? AND org_id = ?")
      .bind(r.aff.id, r.aff.org_id)
      .first<{ url_template: string; secret_enc: string }>();
    if (!row) return c.json({ error: { code: "not_found", message: "Save a postback URL first." } }, 404);
    const now = Date.now();
    const url = renderPostbackUrl(row.url_template, {
      event: "test",
      click_id: "test_click",
      sub1: "test_sub1",
      sub2: "",
      sub3: "",
      sub4: "",
      sub5: "",
      conversion_id: "test_conversion",
      order_id: "test_order",
      amount: "49.00",
      amount_minor: "4900",
      commission: "9.80",
      commission_minor: "980",
      currency: "USD",
      status: "pending",
      test: "1",
      timestamp: String(Math.floor(now / 1000)),
    });
    const out = await deliverPartnerPostback(r.db, {
      orgId: r.aff.org_id,
      affiliateId: r.aff.id,
      event: "test",
      conversionId: null,
      url,
      secret: (await r.service.decryptPartnerSecret(row.secret_enc, r.aff.org_id)) ?? "",
    });
    return c.json({ ok: out.ok, httpStatus: out.httpStatus, error: out.error, url: r.secretHidden ? null : url });
  });

  // ---------------------------------------------------------------- brand side (read only)
  app.get("/v1/affiliates/:id/postback", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const aff = await db
      .prepare("SELECT id, org_id, program_id FROM affiliates WHERE id = ? AND org_id = ?")
      .bind(c.req.param("id"), ctx.orgId)
      .first<{ id: string; org_id: string; program_id: string }>();
    if (!aff || (ctx.restrictedProgramId && aff.program_id !== ctx.restrictedProgramId)) {
      return c.json({ error: { code: "not_found", message: "No partner with this id in this workspace. Get partner ids from GET /v1/affiliates." } }, 404);
    }
    const row = await db
      .prepare("SELECT url_template, updated_at FROM partner_postbacks WHERE affiliate_id = ? AND org_id = ?")
      .bind(aff.id, aff.org_id)
      .first<{ url_template: string; updated_at: number }>();
    let host: string | null = null;
    try {
      host = row ? new URL(row.url_template.replace(/\{[^}]*\}/g, "x")).host : null;
    } catch {
      host = null;
    }
    // The brand sees where postbacks go and whether they work, not the partner's full URL or secret.
    const deliveries = (await recentDeliveries(db, aff.org_id, aff.id)).map(({ id, event, status, httpStatus, error, createdAt }) => ({ id, event, status, httpStatus, error, createdAt }));
    return c.json({ data: { enabled: Boolean(row), host, updatedAt: row?.updated_at ?? null, deliveries } });
  });
}
