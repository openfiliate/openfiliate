import type { Context, Hono } from "hono";
import { createId, encryptField, escapeCsvCell } from "@openfiliate/core";
import { hasActorPermission, requireSigningSecret, type AuthenticatedActor } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import {
  enqueuePlatformImportStep,
  firstPhase,
  packCredentials,
  PLATFORM_IMPORT_KEY_PURPOSE,
  previewPlatformImport,
  runPlatformImportStep,
  serializePlatformImportJob,
  type PlatformImportError,
  type PlatformImportJobRow,
  type PlatformImportOptions,
} from "./platform-import.js";
import { isPlatformImportSource, PLATFORM_IMPORT_CONNECTORS, PLATFORM_IMPORT_SOURCES, SourceApiError } from "./platform-import-sources.js";
import { validationErrorBody } from "./validation.js";

/**
 * Import a program from another affiliate platform with its API key.
 *
 *   POST /v1/imports                {source, apiKey, accountId?, programId, options?, dryRun?}
 *                                   dryRun: true -> preview (counts, sample rows, status mapping); nothing stored
 *                                   otherwise -> 202 with the background job
 *   GET  /v1/imports?programId=     recent imports (newest first)
 *   GET  /v1/imports/:id            progress, counts and the error / conflict report (?format=csv downloads it)
 *   POST /v1/imports/:id/cancel     stops the job and deletes the stored key
 *
 * Permissions follow the CSV import (`affiliates:write`; reading progress needs `affiliates:read`).
 * Making unpaid approved commissions payable commits money, so it also needs `payouts:execute`.
 * The key is kept encrypted only while the job runs and is never returned, logged or audited.
 */
export function registerPlatformImportRoutes(
  app: Hono,
  helpers: Pick<ExtendedRouteHelpers, "initRequest" | "getAuthenticatedActor">,
): void {
  const { initRequest } = helpers;

  const sourceErrorResponse = (c: Context, err: unknown) => {
    if (err instanceof SourceApiError) {
      if (err.kind === "auth") return c.json({ error: { code: "source_auth_failed", message: err.message } }, 400);
      if (err.kind === "rate_limited") {
        return c.json({ error: { code: "source_rate_limited", message: "The other platform asked us to slow down. Try the preview again in a minute." } }, 429);
      }
      return c.json({ error: { code: "source_unavailable", message: err.message } }, 502);
    }
    return c.json({ error: { code: "source_unavailable", message: "Could not read from the other platform. Try again in a moment." } }, 502);
  };

  app.post("/v1/imports", async (c) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const body = (await c.req.json().catch(() => null)) as {
      source?: unknown;
      apiKey?: unknown;
      accountId?: unknown;
      programId?: unknown;
      dryRun?: unknown;
      options?: { sourceProgramId?: unknown; unpaidApprovedAs?: unknown; notifyPartners?: unknown } | null;
    } | null;
    const errors: Array<{ field: string; message: string }> = [];
    const source = body?.source;
    if (!isPlatformImportSource(source)) errors.push({ field: "source", message: `Choose the platform to import from: ${PLATFORM_IMPORT_SOURCES.join(", ")}.` });
    const apiKey = typeof body?.apiKey === "string" ? body.apiKey.trim() : "";
    if (apiKey.length < 8 || apiKey.length > 512 || !/^[\x21-\x7e]+$/.test(apiKey)) errors.push({ field: "apiKey", message: "Paste the API key from the other platform (8–512 characters, no spaces)." });
    const programId = (typeof body?.programId === "string" ? body.programId.trim() : "") || ctx.restrictedProgramId || "";
    if (!programId) errors.push({ field: "programId", message: "Choose the program to import into." });
    const accountId = typeof body?.accountId === "string" ? body.accountId.trim() : "";
    if (isPlatformImportSource(source) && PLATFORM_IMPORT_CONNECTORS[source].needsAccountId && !/^[A-Za-z0-9_-]{1,64}$/.test(accountId)) {
      errors.push({ field: "accountId", message: `${PLATFORM_IMPORT_CONNECTORS[source].label} also needs your Account ID (shown next to the API key).` });
    }
    const rawOpts = body?.options && typeof body.options === "object" ? body.options : {};
    const sourceProgramId = typeof rawOpts.sourceProgramId === "string" ? rawOpts.sourceProgramId.trim() : "";
    if (sourceProgramId && !/^[A-Za-z0-9_.:-]{1,80}$/.test(sourceProgramId)) {
      errors.push({ field: "options.sourceProgramId", message: "That campaign / program id doesn't look right." });
    }
    if (rawOpts.unpaidApprovedAs !== undefined && rawOpts.unpaidApprovedAs !== "history" && rawOpts.unpaidApprovedAs !== "payable") {
      errors.push({ field: "options.unpaidApprovedAs", message: 'Use "history" (default) or "payable".' });
    }
    if (errors.length > 0 || !isPlatformImportSource(source)) return c.json(validationErrorBody(errors), 400);
    if (ctx.restrictedProgramId && programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const program = await db
      .prepare("SELECT id, currency FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, ctx.orgId)
      .first<{ id: string; currency: string }>();
    if (!program) return c.json({ error: { code: "program_not_found", message: "Program not found" } }, 404);

    const options: PlatformImportOptions = {
      sourceProgramId: sourceProgramId || null,
      unpaidApprovedAs: rawOpts.unpaidApprovedAs === "payable" ? "payable" : "history",
      notifyPartners: rawOpts.notifyPartners === true,
      mlmAllowed: false,
    };
    const actor: AuthenticatedActor | undefined = helpers.getAuthenticatedActor?.(c.req.raw);
    if (options.unpaidApprovedAs === "payable" && actor && !hasActorPermission(actor, "payouts:execute")) {
      return c.json(
        { error: { code: "forbidden_insufficient_role", message: "Making imported commissions payable requires payouts:execute. Import them as history, or ask an owner or finance member." } },
        403,
      );
    }
    const creds = { apiKey, accountId: accountId || null };

    if (body?.dryRun === true) {
      try {
        const preview = await previewPlatformImport(db, {
          source,
          creds,
          orgId: ctx.orgId,
          programId,
          envMode: ctx.envMode,
          programCurrency: program.currency,
          options,
        });
        return c.json(preview);
      } catch (err) {
        return sourceErrorResponse(c, err);
      }
    }

    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json({ error: { code: secretRes.code, message: secretRes.message } }, secretRes.status);
    const active = await db
      .prepare("SELECT id FROM platform_import_jobs WHERE org_id = ? AND program_id = ? AND env_mode = ? AND status IN ('queued', 'running') LIMIT 1")
      .bind(ctx.orgId, programId, ctx.envMode)
      .first<{ id: string }>();
    if (active) {
      return c.json({ error: { code: "import_in_progress", message: `An import into this program is already running (${active.id}). Wait for it or cancel it first.` } }, 409);
    }
    options.mlmAllowed = (await ports.quota.check(ctx, "enable_mlm").catch(() => ({ allowed: false }))).allowed;
    const now = Date.now();
    const id = createId("imp", now);
    const keyEnc = await encryptField(packCredentials(creds), secretRes.secret, { orgId: ctx.orgId, purpose: PLATFORM_IMPORT_KEY_PURPOSE });
    const connector = PLATFORM_IMPORT_CONNECTORS[source];
    await db
      .prepare(
        `INSERT INTO platform_import_jobs (id, org_id, program_id, env_mode, source, status, options_json, api_key_enc, phase, cursor, counts_json, errors_json, error_count, attempts, created_by_actor_type, created_by_actor_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, NULL, '{}', '[]', 0, 0, ?, ?, ?, ?)`,
      )
      .bind(id, ctx.orgId, programId, ctx.envMode, source, JSON.stringify(options), keyEnc, firstPhase(connector), ctx.actorType ?? null, ctx.actorId ?? null, now, now)
      .run();
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "platform_import.started", "platform_import", id, {
        source,
        programId,
        envMode: ctx.envMode,
        options,
      })
      .catch(() => {});
    const row = (await db.prepare("SELECT * FROM platform_import_jobs WHERE id = ?").bind(id).first<PlatformImportJobRow>())!;
    const queued = await enqueuePlatformImportStep(bindings.EVENTS_QUEUE, row, 0, now);
    if (!queued) {
      // No events queue on this host: run the first step after the response; the scheduled
      // handler resumes the rest.
      const work = runPlatformImportStep(
        { db, service, signingSecret: secretRes.secret, queue: null, portalOrigin: bindings.OF_PUBLIC_ORIGIN },
        id,
        { orgId: ctx.orgId },
      ).catch(() => null);
      try {
        c.executionCtx.waitUntil(work);
      } catch {
        // no execution context (tests): the scheduled handler or the caller drives the job
      }
    }
    return c.json({ data: serializePlatformImportJob(row) }, 202);
  });

  app.get("/v1/imports", async (c) => {
    const { ctx, db } = await initRequest(c.req.raw);
    const programId = c.req.query("programId")?.trim() || ctx.restrictedProgramId || null;
    if (ctx.restrictedProgramId && programId !== ctx.restrictedProgramId) {
      return c.json({ error: { code: "forbidden_program_scope", message: "API key is restricted to another program" } }, 403);
    }
    const rows = (
      await db
        .prepare(
          `SELECT * FROM platform_import_jobs WHERE org_id = ? AND env_mode = ? AND (? IS NULL OR program_id = ?)
           ORDER BY created_at DESC LIMIT 20`,
        )
        .bind(ctx.orgId, ctx.envMode, programId, programId)
        .all<PlatformImportJobRow>()
    ).results;
    return c.json({ data: rows.map((r) => serializePlatformImportJob(r)) });
  });

  const loadOwned = async (c: Context) => {
    const { ctx, db, service } = await initRequest(c.req.raw);
    const row = await db
      .prepare("SELECT * FROM platform_import_jobs WHERE id = ? AND org_id = ? AND env_mode = ?")
      .bind(c.req.param("id"), ctx.orgId, ctx.envMode)
      .first<PlatformImportJobRow>();
    if (!row || (ctx.restrictedProgramId && row.program_id !== ctx.restrictedProgramId)) return { ctx, db, service, row: null };
    return { ctx, db, service, row };
  };
  const notFound = { error: { code: "import_not_found", message: "No import with this id in this workspace." } };

  app.get("/v1/imports/:id", async (c) => {
    const { row } = await loadOwned(c);
    if (!row) return c.json(notFound, 404);
    if ((c.req.query("format") ?? "").toLowerCase() === "csv") {
      const errors = JSON.parse(row.errors_json || "[]") as PlatformImportError[];
      const lines = ["entity,source_id,kind,message", ...errors.map((e) => [e.entity, e.sourceId ?? "", e.kind, e.message].map(escapeCsvCell).join(","))];
      return new Response(lines.join("\n") + "\n", {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="openfiliate-import-${row.id.replace(/[^A-Za-z0-9_-]/g, "")}-report.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }
    return c.json({ data: serializePlatformImportJob(row, { includeErrors: true }) });
  });

  app.post("/v1/imports/:id/cancel", async (c) => {
    const { ctx, db, service, row } = await loadOwned(c);
    if (!row) return c.json(notFound, 404);
    const now = Date.now();
    const res = await db
      .prepare(
        `UPDATE platform_import_jobs SET status = 'cancelled', api_key_enc = NULL, lease_until = NULL, next_run_at = NULL, completed_at = ?, updated_at = ?
         WHERE id = ? AND org_id = ? AND status IN ('queued', 'running')`,
      )
      .bind(now, now, row.id, ctx.orgId)
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      return c.json({ error: { code: "import_not_running", message: `This import already ${row.status === "cancelled" ? "was cancelled" : `finished (${row.status})`}.` } }, 409);
    }
    await service
      .writeAuditLog(db, ctx.orgId, ctx.actorType ?? "merchant_user", ctx.actorId ?? "admin", "platform_import.cancelled", "platform_import", row.id, {
        source: row.source,
        programId: row.program_id,
      })
      .catch(() => {});
    const updated = (await db.prepare("SELECT * FROM platform_import_jobs WHERE id = ?").bind(row.id).first<PlatformImportJobRow>())!;
    return c.json({ data: serializePlatformImportJob(updated, { includeErrors: true }) });
  });
}
