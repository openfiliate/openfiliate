import type { Context, Hono } from "hono";
import { createId, normalizeLocale, renderPartnerMessageEmail, partnerSenderName, type EnvMode, type TenantContext } from "@openfiliate/core";
import { requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import type { authenticatePortalAffiliate as AuthenticatePortalAffiliate } from "./routes.js";
import type { OpenFiliateService } from "./service.js";

/**
 * Two-way messages between a brand and each partner (one thread per partner membership).
 *
 *   Brand (console / API, `affiliates:read` to read, `affiliates:write` to send):
 *     GET  /v1/affiliates/:id/messages        the thread
 *     POST /v1/affiliates/:id/messages        send { body }
 *     POST /v1/affiliates/:id/messages/read   mark the partner's messages read
 *     GET  /v1/messages/unread                partners with unread messages (?programId=)
 *   Partner (portal session, own thread only):
 *     GET  /portal/api/messages               the thread
 *     POST /portal/api/messages               send { body }
 *     POST /portal/api/messages/read          mark the brand's messages read
 *
 * The other side gets an email (partner: "messages" category, switchable; brand: at most one per
 * thread every 10 minutes).
 */

const MAX_BODY = 4000;
const THREAD_LIMIT = 200;

type MessageRow = { id: string; sender: "brand" | "partner"; body: string; created_at: number; read_at: number | null; member_email?: string | null };

const cleanBody = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const body = raw.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return body && body.length <= MAX_BODY ? body : null;
};

const toApi = (m: MessageRow) => ({
  id: m.id,
  sender: m.sender,
  body: m.body,
  createdAt: m.created_at,
  readAt: m.read_at,
  // Written by one of the partner's team members rather than the partner.
  ...(m.member_email ? { teamMemberEmail: m.member_email } : {}),
});

async function loadThread(db: D1Database, orgId: string, affiliateId: string) {
  const rows = (
    await db
      .prepare(
        `SELECT m.id, m.sender, m.body, m.created_at, m.read_at, t.email AS member_email
         FROM partner_messages m
         LEFT JOIN partner_team_members t ON m.sender = 'partner' AND t.id = m.sender_user_id
         WHERE m.org_id = ? AND m.affiliate_id = ? ORDER BY m.created_at DESC LIMIT ?`,
      )
      .bind(orgId, affiliateId, THREAD_LIMIT)
      .all<MessageRow>()
  ).results;
  return rows.reverse().map(toApi);
}

/** Partners whose messages the brand hasn't read yet (newest first, at most 100 partners). */
export async function listUnreadPartnerMessages(db: D1Database, orgId: string, programId: string | null | undefined, envMode: EnvMode) {
  const pid = programId ?? "";
  const rows = (
    await db
      .prepare(
        `SELECT m.affiliate_id, a.display_name, a.referral_handle, COUNT(*) AS unread, MAX(m.created_at) AS last_at
         FROM partner_messages m JOIN affiliates a ON a.id = m.affiliate_id
         WHERE m.org_id = ? AND (? = '' OR m.program_id = ?) AND m.sender = 'partner' AND m.read_at IS NULL
           AND COALESCE(a.env_mode, 'live') = ?
         GROUP BY m.affiliate_id, a.display_name, a.referral_handle ORDER BY last_at DESC LIMIT 100`,
      )
      .bind(orgId, pid, pid, envMode)
      .all<{ affiliate_id: string; display_name: string; referral_handle: string; unread: number; last_at: number }>()
  ).results;
  return {
    data: rows.map((x) => ({ affiliateId: x.affiliate_id, displayName: x.display_name, referralHandle: x.referral_handle, unread: Number(x.unread), lastAt: x.last_at })),
    totalUnread: rows.reduce((n, x) => n + Number(x.unread), 0),
  };
}

/** The unread messages a partner sent the brand (oldest first). Reading them does not mark them read. */
export async function unreadMessagesFromPartner(db: D1Database, orgId: string, affiliateId: string, limit = 10) {
  const rows = (
    await db
      .prepare(
        `SELECT id, body, created_at FROM partner_messages
         WHERE org_id = ? AND affiliate_id = ? AND sender = 'partner' AND read_at IS NULL ORDER BY created_at DESC LIMIT ?`,
      )
      .bind(orgId, affiliateId, limit)
      .all<{ id: string; body: string; created_at: number }>()
  ).results;
  return rows.reverse().map((m) => ({ id: m.id, body: m.body, createdAt: m.created_at }));
}

export type MessagePartner = {
  id: string;
  org_id: string;
  program_id: string;
  email: string;
  display_name: string;
  preferred_locale: string | null;
  status: string;
  env_mode?: string | null;
  program_name: string;
  custom_domain: string | null;
};

/** Loads a partner of this workspace (and program scope) to message, with what the email needs. */
export async function loadMessagePartner(db: D1Database, orgId: string, affiliateId: string, restrictedProgramId?: string | null): Promise<MessagePartner | null> {
  const aff = await db
    .prepare(
      `SELECT a.id, a.org_id, a.program_id, a.email, a.display_name, a.preferred_locale, a.status, a.env_mode, p.name AS program_name, p.custom_domain
       FROM affiliates a JOIN programs p ON p.id = a.program_id
       WHERE a.id = ? AND a.org_id = ?`,
    )
    .bind(affiliateId, orgId)
    .first<MessagePartner>();
  if (!aff || (restrictedProgramId && aff.program_id !== restrictedProgramId)) return null;
  return aff;
}

type SendResult =
  | { ok: true; data: { id: string; sender: "brand"; body: string; createdAt: number; readAt: null } }
  | { ok: false; status: 400 | 409 | 429; error: { code: string; message: string; field?: string } };

/**
 * Sends a brand message to a partner: stores it, marks the partner's earlier messages read, emails
 * the partner (their portal link) and writes the audit log. Shared by the REST route and MCP.
 */
export async function sendBrandMessage(
  db: D1Database,
  service: Pick<OpenFiliateService, "dispatchAndLogEmail" | "writeAuditLog" | "partnerPortalUrl">,
  checkRateLimit: (db: D1Database, key: string, limit: number, windowMs: number) => Promise<boolean>,
  input: { aff: MessagePartner; rawBody: unknown; actorType?: TenantContext["actorType"] | null; actorId?: string | null; requestOrigin: string },
): Promise<SendResult> {
  const { aff } = input;
  const body = cleanBody(input.rawBody);
  if (!body) {
    return { ok: false, status: 400, error: { code: "validation_failed", field: "body", message: `Send the message text as \`body\`: 1–${MAX_BODY} characters of plain text.` } };
  }
  if (aff.status === "banned_fraud") {
    return { ok: false, status: 409, error: { code: "partner_unavailable", message: "This partner is blocked for fraud and can't receive messages." } };
  }
  if (!(await checkRateLimit(db, `msg_brand:${aff.org_id}`, 300, 3_600_000))) {
    return { ok: false, status: 429, error: { code: "rate_limited", message: "This workspace sent 300 messages in the last hour. Wait a few minutes, then send again." } };
  }
  const now = Date.now();
  const id = createId("pmsg", now);
  await db
    .prepare(
      "INSERT INTO partner_messages (id, org_id, program_id, affiliate_id, sender, sender_user_id, body, created_at) VALUES (?, ?, ?, ?, 'brand', ?, ?, ?)",
    )
    .bind(id, aff.org_id, aff.program_id, aff.id, input.actorId ?? null, body, now)
    .run();
  // The brand's own unread view: replying means the partner's earlier messages were seen.
  await db
    .prepare("UPDATE partner_messages SET read_at = ? WHERE org_id = ? AND affiliate_id = ? AND sender = 'partner' AND read_at IS NULL")
    .bind(now, aff.org_id, aff.id)
    .run();
  // The partner's own portal: the host's verified portal or a valid program domain, else this deployment.
  // Never a raw brand-typed domain.
  const portalUrl = (
    await service
      .partnerPortalUrl(aff.org_id, { id: aff.program_id, custom_domain: aff.custom_domain }, { fallbackOrigin: input.requestOrigin })
      .catch(() => `${input.requestOrigin.replace(/\/+$/, "")}/portal`)
  ).replace(/\/+$/, "");
  const mail = renderPartnerMessageEmail(
    { brandName: aff.program_name, portalUrl, locale: normalizeLocale(aff.preferred_locale) },
    { programName: aff.program_name, preview: body, replyUrl: `${portalUrl}#messages` },
  );
  await service
    .dispatchAndLogEmail(db, {
      orgId: aff.org_id,
      programId: aff.program_id,
      template: "partner.message_received",
      to: aff.email,
      fromName: partnerSenderName(aff.program_name),
      ...mail,
    })
    .catch(() => {});
  await service.writeAuditLog(db, aff.org_id, input.actorType ?? "merchant_user", input.actorId ?? "console", "partner.message_sent", "affiliate", aff.id, {}).catch(() => {});
  return { ok: true, data: { id, sender: "brand", body, createdAt: now, readAt: null } };
}

export function registerPartnerMessageRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest"> & {
    authenticatePortalAffiliate: typeof AuthenticatePortalAffiliate;
    checkRateLimit: (db: D1Database, key: string, limit: number, windowMs: number) => Promise<boolean>;
  },
): void {
  const { initRequest, authenticatePortalAffiliate, checkRateLimit } = helpers;

  /** The partner membership the brand is talking to, inside this workspace (and program scope). */
  const loadOwnedPartner = async (c: Context) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const aff = await loadMessagePartner(db, ctx.orgId, c.req.param("id") ?? "", ctx.restrictedProgramId);
    if (!aff) {
      return { error: c.json({ error: { code: "not_found", message: "No partner with this id in this workspace. Get partner ids from GET /v1/affiliates." } }, 404) };
    }
    return { ctx, db, service, aff };
  };

  app.get("/v1/affiliates/:id/messages", async (c) => {
    const r = await loadOwnedPartner(c);
    if ("error" in r) return r.error;
    return c.json({ data: await loadThread(r.db, r.aff.org_id, r.aff.id) });
  });

  app.post("/v1/affiliates/:id/messages", async (c) => {
    const r = await loadOwnedPartner(c);
    if ("error" in r) return r.error;
    const out = await sendBrandMessage(r.db, r.service, checkRateLimit, {
      aff: r.aff,
      rawBody: ((await c.req.json().catch(() => ({}))) as { body?: unknown }).body,
      actorType: r.ctx.actorType,
      actorId: r.ctx.actorId,
      requestOrigin: new URL(c.req.url).origin,
    });
    if (!out.ok) return c.json({ error: out.error }, out.status);
    return c.json({ data: out.data }, 201);
  });

  app.post("/v1/affiliates/:id/messages/read", async (c) => {
    const r = await loadOwnedPartner(c);
    if ("error" in r) return r.error;
    await r.db
      .prepare("UPDATE partner_messages SET read_at = ? WHERE org_id = ? AND affiliate_id = ? AND sender = 'partner' AND read_at IS NULL")
      .bind(Date.now(), r.aff.org_id, r.aff.id)
      .run();
    return c.json({ ok: true });
  });

  app.get("/v1/messages/unread", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const requested = c.req.query("programId") ?? "";
    const programId = ctx.restrictedProgramId ?? requested;
    if (ctx.restrictedProgramId && requested && requested !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: `This key or token is limited to program ${ctx.restrictedProgramId}. Leave out programId or pass that program's id.` } }, 403);
    }
    return c.json(await listUnreadPartnerMessages(db, ctx.orgId, programId, ctx.envMode));
  });

  // ---------------------------------------------------------------- partner side
  const portalPartner = async (c: Context) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return { error: c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status) };
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!auth.ok) return { error: c.json({ error: { code: auth.code, message: auth.message } }, auth.status) };
    return { db, service, aff: auth.affiliate, claims: auth.claims };
  };

  app.get("/portal/api/messages", async (c) => {
    const r = await portalPartner(c);
    if ("error" in r) return r.error;
    const data = await loadThread(r.db, r.aff.org_id, r.aff.id);
    return c.json({ data, unread: data.filter((m) => m.sender === "brand" && !m.readAt).length });
  });

  app.post("/portal/api/messages", async (c) => {
    const r = await portalPartner(c);
    if ("error" in r) return r.error;
    if (r.claims.impersonatedBy) {
      return c.json({ error: { code: "impersonated_session_forbidden", message: "Team previews can read but not send messages as the partner." } }, 403);
    }
    // A paused partner is told to message the brand about it, so they can.
    if (r.aff.status !== "active" && r.aff.status !== "pending" && r.aff.status !== "paused") {
      return c.json({ error: { code: "account_inactive", message: "Messages are available while your partnership is active." } }, 403);
    }
    // Applicants write once they've confirmed their email, so throwaway sign-ups can't flood the brand.
    if (r.aff.status === "pending" && !(r.aff as { email_verified_at?: number | null }).email_verified_at) {
      return c.json({ error: { code: "email_verification_required", message: "Confirm your email address first; then you can message the brand." } }, 403);
    }
    const body = cleanBody(((await c.req.json().catch(() => ({}))) as { body?: unknown }).body);
    if (!body) {
      return c.json({ error: { code: "validation_failed", field: "body", message: `Write a message of 1–${MAX_BODY} characters.` } }, 400);
    }
    if (!(await checkRateLimit(r.db, `msg_partner:${r.aff.id}`, 30, 3_600_000))) {
      return c.json({ error: { code: "rate_limited", message: "You can send up to 30 messages an hour. Please try again a little later." } }, 429);
    }
    const now = Date.now();
    const id = createId("pmsg", now);
    await r.db
      .prepare(
        "INSERT INTO partner_messages (id, org_id, program_id, affiliate_id, sender, sender_user_id, body, created_at) VALUES (?, ?, ?, ?, 'partner', ?, ?, ?)",
      )
      .bind(id, r.aff.org_id, r.aff.program_id, r.aff.id, r.claims.teamMemberId ?? null, body, now)
      .run();
    await r.db
      .prepare("UPDATE partner_messages SET read_at = ? WHERE org_id = ? AND affiliate_id = ? AND sender = 'brand' AND read_at IS NULL")
      .bind(now, r.aff.org_id, r.aff.id)
      .run();
    const prog = await r.db.prepare("SELECT name FROM programs WHERE id = ?").bind(r.aff.program_id).first<{ name: string }>();
    await r.service
      .notifyMerchantOfPartnerMessage(r.db, {
        orgId: r.aff.org_id,
        programId: r.aff.program_id,
        affiliateId: r.aff.id,
        partnerName: r.aff.display_name,
        programName: prog?.name ?? "",
        preview: body,
        reviewOrigin: new URL(c.req.url).origin,
      })
      .catch(() => {});
    return c.json({ data: { id, sender: "partner", body, createdAt: now, readAt: null } }, 201);
  });

  app.post("/portal/api/messages/read", async (c) => {
    const r = await portalPartner(c);
    if ("error" in r) return r.error;
    if (!r.claims.impersonatedBy) {
      await r.db
        .prepare("UPDATE partner_messages SET read_at = ? WHERE org_id = ? AND affiliate_id = ? AND sender = 'brand' AND read_at IS NULL")
        .bind(Date.now(), r.aff.org_id, r.aff.id)
        .run();
    }
    return c.json({ ok: true });
  });
}
