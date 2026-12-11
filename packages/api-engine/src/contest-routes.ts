import type { Context, Hono } from "hono";
import { createId, type TenantContext } from "@openfiliate/core";
import { requireSigningSecret } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import type { authenticatePortalAffiliate as AuthenticatePortalAffiliate } from "./routes.js";
import type { OpenFiliateService } from "./service.js";

/**
 * Partner contests: a time-boxed race with prizes, ranked by sales, revenue or commission earned in
 * the window (live sales only; voided, rejected, clawed-back and held sales don't count).
 *
 *   Brand (affiliates:read / affiliates:write):
 *     GET    /v1/programs/:id/contests          list
 *     POST   /v1/programs/:id/contests          create
 *     PATCH  /v1/programs/:id/contests/:cid     edit (title, dates, prizes, names shown)
 *     DELETE /v1/programs/:id/contests/:cid     delete
 *     GET    /v1/programs/:id/contests/:cid/standings
 *   Partner (portal session):
 *     GET    /portal/api/contests               running and recently ended contests, top 10 and own place
 *
 * Prizes are paid by the brand with a normal bonus (ledger-safe), from the standings view.
 * Other partners appear as "Partner #N" unless the brand chose to show names.
 */

export const CONTEST_METRICS = ["sales", "revenue", "commission"] as const;
export type ContestMetric = (typeof CONTEST_METRICS)[number];
const MAX_ACTIVE_CONTESTS = 10;
const MAX_DAYS = 366;

type ContestRow = {
  id: string;
  org_id: string;
  program_id: string;
  title: string;
  description: string | null;
  metric: ContestMetric;
  starts_at: number;
  ends_at: number;
  prizes_json: string;
  show_names: number;
  created_at: number;
};
export type Prize = { rank: number; label: string };

const parsePrizes = (raw: unknown): Prize[] | null => {
  if (!Array.isArray(raw) || raw.length > 10) return null;
  const out: Prize[] = [];
  for (const p of raw) {
    const rank = Number((p as { rank?: unknown })?.rank);
    const label = String((p as { label?: unknown })?.label ?? "").trim();
    if (!Number.isInteger(rank) || rank < 1 || rank > 100 || !label || label.length > 120) return null;
    out.push({ rank, label });
  }
  return out.sort((a, b) => a.rank - b.rank);
};

const toApi = (c: ContestRow, now: number) => ({
  id: c.id,
  programId: c.program_id,
  title: c.title,
  description: c.description,
  metric: c.metric,
  startsAt: c.starts_at,
  endsAt: c.ends_at,
  prizes: (() => {
    try {
      return JSON.parse(c.prizes_json) as Prize[];
    } catch {
      return [];
    }
  })(),
  showNames: c.show_names === 1,
  status: now < c.starts_at ? "scheduled" : now <= c.ends_at ? "running" : "ended",
});

/** Every partner with a result in the contest window, best first (ties: who got there first). */
export async function contestStandings(db: D1Database, c: ContestRow): Promise<Array<{ affiliateId: string; displayName: string; value: number }>> {
  const end = Math.min(c.ends_at, Date.now());
  const sql =
    c.metric === "commission"
      ? `SELECT m.affiliate_id, a.display_name, SUM(m.amount_minor) AS value, MIN(m.created_at) AS first_at
         FROM commissions m JOIN affiliates a ON a.id = m.affiliate_id
         WHERE m.org_id = ? AND m.program_id = ? AND m.env_mode = 'live' AND m.created_at BETWEEN ? AND ?
           AND m.status NOT IN ('voided', 'clawed_back', 'flagged_hold') AND a.status NOT IN ('banned_fraud', 'rejected')
         GROUP BY m.affiliate_id, a.display_name HAVING value > 0`
      : `SELECT v.affiliate_id, a.display_name, ${c.metric === "sales" ? "COUNT(*)" : "SUM(v.net_basis_amount_minor - COALESCE(v.refunded_amount_minor, 0))"} AS value, MIN(v.created_at) AS first_at
         FROM conversions v JOIN affiliates a ON a.id = v.affiliate_id
         WHERE v.org_id = ? AND v.program_id = ? AND v.env_mode = 'live' AND v.created_at BETWEEN ? AND ? AND v.event_kind != 'lead'
           AND v.status NOT IN ('voided', 'rejected', 'clawed_back', 'flagged_hold') AND a.status NOT IN ('banned_fraud', 'rejected')
         GROUP BY v.affiliate_id, a.display_name HAVING value > 0`;
  const rows = (
    await db
      .prepare(`${sql} ORDER BY value DESC, first_at ASC LIMIT 500`)
      .bind(c.org_id, c.program_id, c.starts_at, end)
      .all<{ affiliate_id: string; display_name: string; value: number }>()
  ).results;
  return rows.map((r) => ({ affiliateId: r.affiliate_id, displayName: r.display_name, value: Number(r.value) }));
}

/** Validates a contest create/edit body against the current values (all fields required on create). */
export function validateContestInput(b: Record<string, unknown>, current?: ContestRow) {
  const errors: Array<{ field: string; message: string }> = [];
  const title = b.title !== undefined ? String(b.title).trim() : current?.title ?? "";
  if (!title || title.length > 120) errors.push({ field: "title", message: "Give the contest a `title` (1–120 characters)." });
  const description = b.description !== undefined ? (String(b.description ?? "").trim() || null) : current?.description ?? null;
  if (description && description.length > 2000) errors.push({ field: "description", message: "Keep the description under 2,000 characters." });
  const metric = (b.metric !== undefined ? b.metric : current?.metric) as ContestMetric;
  if (!CONTEST_METRICS.includes(metric)) errors.push({ field: "metric", message: "Set `metric` to \"sales\", \"revenue\" or \"commission\" (what partners are ranked by)." });
  const startsAt = b.startsAt !== undefined ? Number(b.startsAt) : current?.starts_at ?? NaN;
  const endsAt = b.endsAt !== undefined ? Number(b.endsAt) : current?.ends_at ?? NaN;
  if (!Number.isSafeInteger(startsAt) || !Number.isSafeInteger(endsAt)) {
    errors.push({ field: !Number.isSafeInteger(startsAt) ? "startsAt" : "endsAt", message: "Send `startsAt` and `endsAt` as millisecond timestamps (e.g. Date.parse(\"2027-01-01T00:00:00Z\"))." });
  } else if (endsAt <= startsAt) {
    errors.push({ field: "endsAt", message: "The contest must end after it starts: `endsAt` must be later than `startsAt`." });
  } else if (endsAt - startsAt > MAX_DAYS * 86_400_000) {
    errors.push({ field: "endsAt", message: `A contest can run for at most ${MAX_DAYS} days.` });
  }
  const prizes = b.prizes !== undefined ? parsePrizes(b.prizes) : current ? (JSON.parse(current.prizes_json) as Prize[]) : [];
  if (!prizes) errors.push({ field: "prizes", message: "`prizes` is a list of up to 10 `{ rank, label }` items: rank 1–100 and a label of up to 120 characters (e.g. { \"rank\": 1, \"label\": \"$500 bonus\" })." });
  const showNames = b.showNames !== undefined ? b.showNames === true : current?.show_names === 1;
  return { errors, value: { title, description, metric, startsAt, endsAt, prizes: prizes ?? [], showNames } };
}

type CreateContestResult =
  | { ok: true; data: ReturnType<typeof toApi> }
  | { ok: false; status: 400 | 409; error: { code: string; message: string; field?: string; errors?: Array<{ field: string; message: string }> } };

/** Creates a contest in a program the caller already owns. Shared by the REST route and MCP. */
export async function createContest(
  db: D1Database,
  service: Pick<OpenFiliateService, "writeAuditLog">,
  args: { orgId: string; programId: string; input: Record<string, unknown>; actorType?: TenantContext["actorType"] | null; actorId?: string | null },
): Promise<CreateContestResult> {
  const { errors, value } = validateContestInput(args.input);
  if (errors.length) return { ok: false, status: 400, error: { code: "validation_failed", message: errors[0]!.message, field: errors[0]!.field, errors } };
  const open = await db
    .prepare("SELECT COUNT(*) AS n FROM partner_contests WHERE org_id = ? AND program_id = ? AND ends_at > ?")
    .bind(args.orgId, args.programId, Date.now())
    .first<{ n: number }>();
  if ((open?.n ?? 0) >= MAX_ACTIVE_CONTESTS) {
    return {
      ok: false,
      status: 409,
      error: { code: "too_many_contests", message: `A program can have up to ${MAX_ACTIVE_CONTESTS} contests that haven't ended. Delete or shorten one first.` },
    };
  }
  const now = Date.now();
  const id = createId("ctst", now);
  await db
    .prepare(
      "INSERT INTO partner_contests (id, org_id, program_id, title, description, metric, starts_at, ends_at, prizes_json, show_names, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id, args.orgId, args.programId, value.title, value.description, value.metric, value.startsAt, value.endsAt, JSON.stringify(value.prizes), value.showNames ? 1 : 0, now)
    .run();
  await service.writeAuditLog(db, args.orgId, args.actorType ?? "merchant_user", args.actorId ?? "console", "contest.created", "program", args.programId, { contestId: id }).catch(() => {});
  const row = (await db.prepare("SELECT * FROM partner_contests WHERE id = ?").bind(id).first<ContestRow>())!;
  return { ok: true, data: toApi(row, now) };
}

export function registerContestRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest"> & { authenticatePortalAffiliate: typeof AuthenticatePortalAffiliate },
): void {
  const { initRequest, authenticatePortalAffiliate } = helpers;

  const scopedProgram = async (c: Context) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id")!;
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) {
      return { error: c.json({ error: { code: "forbidden_program_scope", message: `This key or token is limited to program ${ctx.restrictedProgramId}; use that program's id in the path.` } }, 403) };
    }
    const program = await db.prepare("SELECT id, currency FROM programs WHERE id = ? AND org_id = ?").bind(programId, ctx.orgId).first<{ id: string; currency: string }>();
    if (!program) return { error: c.json({ error: { code: "not_found", message: "No program with this id in this workspace. Get program ids from GET /v1/programs." } }, 404) };
    return { ctx, db, service, program };
  };

  /** Validates a create/edit body against the current values (all fields required on create). */
  const readBody = async (c: Context, current?: ContestRow) => validateContestInput((await c.req.json().catch(() => ({}))) as Record<string, unknown>, current);

  app.get("/v1/programs/:id/contests", async (c) => {
    const r = await scopedProgram(c);
    if ("error" in r) return r.error;
    const rows = (
      await r.db.prepare("SELECT * FROM partner_contests WHERE org_id = ? AND program_id = ? ORDER BY starts_at DESC LIMIT 100").bind(r.ctx.orgId, r.program.id).all<ContestRow>()
    ).results;
    const now = Date.now();
    return c.json({ data: rows.map((x) => toApi(x, now)), currency: r.program.currency });
  });

  app.post("/v1/programs/:id/contests", async (c) => {
    const r = await scopedProgram(c);
    if ("error" in r) return r.error;
    const out = await createContest(r.db, r.service, {
      orgId: r.ctx.orgId,
      programId: r.program.id,
      input: (await c.req.json().catch(() => ({}))) as Record<string, unknown>,
      actorType: r.ctx.actorType,
      actorId: r.ctx.actorId,
    });
    if (!out.ok) return c.json({ error: out.error }, out.status);
    return c.json({ data: out.data }, 201);
  });

  const loadContest = async (c: Context) => {
    const r = await scopedProgram(c);
    if ("error" in r) return { error: r.error };
    const row = await r.db
      .prepare("SELECT * FROM partner_contests WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(c.req.param("cid"), r.ctx.orgId, r.program.id)
      .first<ContestRow>();
    if (!row) return { error: c.json({ error: { code: "not_found", message: "No contest with this id in this program. List them with GET /v1/programs/{id}/contests." } }, 404) };
    return { ...r, row };
  };

  app.patch("/v1/programs/:id/contests/:cid", async (c) => {
    const r = await loadContest(c);
    if ("error" in r) return r.error;
    const { errors, value } = await readBody(c, r.row);
    if (errors.length) return c.json({ error: { code: "validation_failed", message: errors[0]!.message, field: errors[0]!.field, errors } }, 400);
    await r.db
      .prepare("UPDATE partner_contests SET title = ?, description = ?, metric = ?, starts_at = ?, ends_at = ?, prizes_json = ?, show_names = ? WHERE id = ?")
      .bind(value.title, value.description, value.metric, value.startsAt, value.endsAt, JSON.stringify(value.prizes), value.showNames ? 1 : 0, r.row.id)
      .run();
    await r.service.writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "contest.updated", "program", r.program.id, { contestId: r.row.id }).catch(() => {});
    const row = (await r.db.prepare("SELECT * FROM partner_contests WHERE id = ?").bind(r.row.id).first<ContestRow>())!;
    return c.json({ data: toApi(row, Date.now()) });
  });

  app.delete("/v1/programs/:id/contests/:cid", async (c) => {
    const r = await loadContest(c);
    if ("error" in r) return r.error;
    await r.db.prepare("DELETE FROM partner_contests WHERE id = ?").bind(r.row.id).run();
    await r.service.writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "contest.deleted", "program", r.program.id, { contestId: r.row.id }).catch(() => {});
    return c.json({ ok: true });
  });

  app.get("/v1/programs/:id/contests/:cid/standings", async (c) => {
    const r = await loadContest(c);
    if ("error" in r) return r.error;
    const standings = await contestStandings(r.db, r.row);
    return c.json({ data: { contest: toApi(r.row, Date.now()), standings: standings.map((s, i) => ({ rank: i + 1, ...s })), currency: r.program.currency } });
  });

  // ---------------------------------------------------------------- partner side
  app.get("/portal/api/contests", async (c) => {
    const { db, bindings } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, { allowPausedRead: true });
    if (!auth.ok) return c.json({ error: { code: auth.code, message: auth.message } }, auth.status);
    const aff = auth.affiliate;
    if (aff.status !== "active" || aff.env_mode === "test") return c.json({ data: [] });
    const now = Date.now();
    const rows = (
      await db
        .prepare(
          "SELECT * FROM partner_contests WHERE org_id = ? AND program_id = ? AND starts_at <= ? AND ends_at >= ? ORDER BY ends_at ASC LIMIT 10",
        )
        .bind(aff.org_id, aff.program_id, now + 7 * 86_400_000, now - 14 * 86_400_000)
        .all<ContestRow>()
    ).results;
    const program = await db.prepare("SELECT currency FROM programs WHERE id = ?").bind(aff.program_id).first<{ currency: string }>();
    const data = [];
    for (const row of rows) {
      const contest = toApi(row, now);
      const standings = contest.status === "scheduled" ? [] : await contestStandings(db, row);
      const mineAt = standings.findIndex((s) => s.affiliateId === aff.id);
      data.push({
        ...contest,
        currency: program?.currency ?? "USD",
        participants: standings.length,
        // Other partners are anonymous unless the brand chose to show names.
        top: standings.slice(0, 10).map((s, i) => ({
          rank: i + 1,
          name: s.affiliateId === aff.id ? null : row.show_names === 1 ? s.displayName : null,
          isYou: s.affiliateId === aff.id,
          value: s.value,
        })),
        you: mineAt >= 0 ? { rank: mineAt + 1, value: standings[mineAt]!.value } : null,
      });
    }
    return c.json({ data });
  });
}
