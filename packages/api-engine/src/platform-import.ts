import {
  clampPartnerDisplayName,
  createId,
  decryptField,
  deriveDeterministicId,
  hasMlmCycle,
  majorToMinorUnits,
  MAX_MONEY_AMOUNT_MINOR,
  normalizeCouponCode,
  normalizeEmail,
  normalizeLocale,
  parseCustomI18nOverridesJson,
  partnerSenderName,
  renderPartnerApprovedEmail,
  sha256Hex,
  systemTenantContext,
  type EnvMode,
  type TenantContext,
} from "@openfiliate/core";
import {
  createSourceHttp,
  PLATFORM_IMPORT_CONNECTORS,
  PLATFORM_IMPORT_PHASES,
  SourceApiError,
  type FetchPhase,
  type PlatformImportPhase,
  type PlatformImportSource,
  type SourceCode,
  type SourceCommission,
  type SourceConnector,
  type SourceCredentials,
  type SourceCustomer,
  type SourceHttp,
  type SourceHttpOptions,
  type SourceOptions,
  type SourcePartner,
} from "./platform-import-sources.js";
import { AUTOMATION_EMAILS_PER_WORKSPACE_PER_DAY, type OpenFiliateQueueEvent, type OpenFiliateService } from "./service.js";
import { insertDefaultReferralLink } from "./short-slugs.js";

/**
 * Background import of a whole program from another affiliate platform (POST /v1/imports).
 *
 * The job is a row in `platform_import_jobs`; each run of `runPlatformImportStep` claims a short
 * lease, fetches pages until its time budget is used up and checkpoints (phase + cursor + counts)
 * after every page, so a crash, deploy or rate limit only repeats at most one page, and repeating a
 * page is harmless: every partner, customer and commission is keyed by its source id.
 * Hosts drive it through their events queue (`platform_import.step` messages) and resume stalled
 * jobs from their scheduled handler.
 *
 * Money rules: imported commissions are history (`imported_commissions`), never posted to the
 * ledger, so payout runs (which pay ledger balances) can't pay them again. Only when the brand
 * chose `unpaidApprovedAs: "payable"` does an unpaid approved commission become a normal
 * ledger-backed commission (deterministic idempotency key per source id), and only when the source
 * states its currency and it is the program's currency. One source commission is payable in at most
 * one program of the workspace (claimed atomically when its history row is written), and a claimed
 * row whose grant didn't land (crash, transient error) is granted again on the next run.
 */

/** Email template of import invitations; counted against the workspace's daily automation email quota. */
export const PLATFORM_IMPORT_INVITE_TEMPLATE = "partner.imported_welcome";

/** Why an unpaid approved commission stayed history although the brand asked for payable. */
export type PayableHoldReason = "currency_not_reported" | "currency_mismatch" | "held_by_other_program" | "partner_unverified" | "grant_failed";

const HOLD_REASON_TEXT: Record<PayableHoldReason, string> = {
  currency_not_reported: "the other platform does not say which currency it is in",
  currency_mismatch: "it is in another currency than the program",
  held_by_other_program: "another program in this workspace already made the same commission payable",
  partner_unverified:
    "a partner with this email had already joined and hasn't confirmed the address yet; ask them to sign in with an email link, then run the import again",
  grant_failed: "it could not be added to the partner's balance",
};

/** Currency rule for making an imported commission payable: stated by the source and equal to the program's. */
export function currencyHoldReason(stated: string | null | undefined, programCurrency: string): PayableHoldReason | null {
  if (!stated) return "currency_not_reported";
  return stated.toUpperCase() === programCurrency.toUpperCase() ? null : "currency_mismatch";
}

/** Currency and integer minor units of a source commission (decimal amounts use the currency's ISO 4217 exponent). */
export function resolveCommissionMoney(c: Pick<SourceCommission, "currency" | "amountMinor" | "amountMajor">, programCurrency: string): { currency: string; amountMinor: number } {
  const currency = (c.currency ?? programCurrency).toUpperCase();
  if (typeof c.amountMajor === "number" && Number.isFinite(c.amountMajor)) return { currency, amountMinor: majorToMinorUnits(c.amountMajor, currency) };
  return { currency, amountMinor: c.amountMinor };
}

export const PLATFORM_IMPORT_EVENT = "platform_import.step";
/** Encryption scope purpose of the stored key (must equal `<table>.<column>` for the re-encryption sweep). */
export const PLATFORM_IMPORT_KEY_PURPOSE = "platform_import_jobs.api_key_enc";
const LEASE_MS = 90_000;
const DEFAULT_STEP_BUDGET_MS = 25_000;
const MAX_STORED_ERRORS = 500;
/** Consecutive failed steps (network / server errors) before the job gives up and deletes the key. */
const MAX_FAILED_STEPS = 8;
/** A job that hasn't finished after this long is stopped and its key deleted. */
export const PLATFORM_IMPORT_MAX_AGE_MS = 7 * 86_400_000;
/** Per-job caps (same spirit as the CSV import's per-request caps). */
export const PLATFORM_IMPORT_LIMITS = { partners: 50_000, customers: 250_000, commissions: 500_000 } as const;

export interface PlatformImportOptions {
  /** Their campaign / program id, when importing only one of several. */
  sourceProgramId?: string | null;
  /** Unpaid approved commissions: kept as history (default) or made payable by us. */
  unpaidApprovedAs: "history" | "payable";
  /** Email newly created partners an invitation when the import finishes (default false). */
  notifyPartners: boolean;
  /** Plan allows 2-tier parent links (evaluated when the job was created). */
  mlmAllowed: boolean;
}

export interface PlatformImportCounts {
  partners: { seen: number; created: number; matched: number; alreadyImported: number; skipped: number };
  links: { created: number; conflicts: number };
  coupons: { created: number; conflicts: number };
  customers: { seen: number; created: number; existing: number; alreadyImported: number; skipped: number };
  commissions: {
    seen: number;
    history: number;
    payable: number;
    alreadyImported: number;
    skipped: number;
    paidHistoryMinor: Record<string, number>;
    /** Unpaid approved commissions kept as history although "payable" was chosen, by reason. */
    historyReasons: Partial<Record<PayableHoldReason, number>>;
  };
  parents: { linked: number };
  invitesSent: number;
  /** Invitations not sent because the workspace's daily email limit was reached. */
  invitesNotSent: number;
}

export interface PlatformImportError {
  entity: "partner" | "code" | "customer" | "commission" | "job";
  sourceId: string | null;
  kind: "conflict" | "skipped" | "error";
  message: string;
}

export interface PlatformImportJobRow {
  id: string;
  org_id: string;
  program_id: string;
  env_mode: string;
  source: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  options_json: string;
  api_key_enc: string | null;
  phase: string;
  cursor: string | null;
  counts_json: string;
  errors_json: string;
  error_count: number;
  failure_reason: string | null;
  lease_until: number | null;
  next_run_at: number | null;
  attempts: number;
  created_by_actor_type: string | null;
  created_by_actor_id: string | null;
  created_at: number;
  updated_at: number;
  completed_at: number | null;
}

export interface PlatformImportDeps {
  db: D1Database;
  service: OpenFiliateService;
  /** Verified signing secret (data-key handle) used to decrypt the stored key. */
  signingSecret: string;
  queue?: Queue<OpenFiliateQueueEvent> | null;
  http?: Pick<SourceHttpOptions, "fetchImpl" | "sleep" | "maxInlineWaitMs" | "timeoutMs" | "maxResponseBytes">;
  now?: () => number;
  /** Portal origin for invitation links (self-host public origin). */
  portalOrigin?: string;
}

export function emptyCounts(): PlatformImportCounts {
  return {
    partners: { seen: 0, created: 0, matched: 0, alreadyImported: 0, skipped: 0 },
    links: { created: 0, conflicts: 0 },
    coupons: { created: 0, conflicts: 0 },
    customers: { seen: 0, created: 0, existing: 0, alreadyImported: 0, skipped: 0 },
    commissions: { seen: 0, history: 0, payable: 0, alreadyImported: 0, skipped: 0, paidHistoryMinor: {}, historyReasons: {} },
    parents: { linked: 0 },
    invitesSent: 0,
    invitesNotSent: 0,
  };
}

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  try {
    const v = raw ? JSON.parse(raw) : null;
    return (v ?? fallback) as T;
  } catch {
    return fallback;
  }
}

export function parseImportOptions(raw: string | null | undefined): PlatformImportOptions {
  const o = parseJson<Record<string, unknown>>(raw, {});
  return {
    sourceProgramId: typeof o.sourceProgramId === "string" && o.sourceProgramId ? o.sourceProgramId : null,
    unpaidApprovedAs: o.unpaidApprovedAs === "payable" ? "payable" : "history",
    notifyPartners: o.notifyPartners === true,
    mlmAllowed: o.mlmAllowed === true,
  };
}

function mergeCounts(raw: string | null | undefined): PlatformImportCounts {
  const base = emptyCounts();
  const got = parseJson<Partial<PlatformImportCounts>>(raw, {});
  for (const k of Object.keys(base) as Array<keyof PlatformImportCounts>) {
    const v = got[k];
    if (v === undefined) continue;
    if (typeof base[k] === "number") (base as unknown as Record<string, unknown>)[k] = typeof v === "number" ? v : 0;
    else (base as unknown as Record<string, unknown>)[k] = { ...(base[k] as object), ...(v as object) };
  }
  return base;
}

/** The job as the API returns it (never the key, only whether one is still held). */
export function serializePlatformImportJob(row: PlatformImportJobRow, opts: { includeErrors?: boolean } = {}) {
  const errors = parseJson<PlatformImportError[]>(row.errors_json, []);
  return {
    id: row.id,
    object: "platform_import",
    source: row.source,
    programId: row.program_id,
    envMode: row.env_mode === "test" ? "test" : "live",
    status: row.status,
    phase: row.phase,
    options: parseImportOptions(row.options_json),
    counts: mergeCounts(row.counts_json),
    errorCount: row.error_count,
    ...(opts.includeErrors ? { errors, errorsTruncated: row.error_count > errors.length } : {}),
    failureReason: row.failure_reason,
    keyStored: Boolean(row.api_key_enc),
    nextRunAt: row.next_run_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at,
  };
}

/** Credentials as stored (encrypted JSON) for the job's lifetime. */
export function packCredentials(creds: SourceCredentials): string {
  return JSON.stringify({ k: creds.apiKey, a: creds.accountId ?? null });
}
function unpackCredentials(raw: string | null): SourceCredentials | null {
  const o = parseJson<{ k?: unknown; a?: unknown }>(raw, {});
  if (typeof o.k !== "string" || !o.k) return null;
  return { apiKey: o.k, accountId: typeof o.a === "string" ? o.a : null };
}

export function sanitizeHandle(raw: string | null | undefined): string {
  return (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 40);
}

// ---------------------------------------------------------------------------
// Queue driver
// ---------------------------------------------------------------------------

export async function enqueuePlatformImportStep(
  queue: Queue<OpenFiliateQueueEvent> | null | undefined,
  job: Pick<PlatformImportJobRow, "id" | "org_id" | "program_id" | "env_mode">,
  delayMs = 0,
  now = Date.now(),
): Promise<boolean> {
  if (!queue) return false;
  try {
    await queue.send(
      {
        eventId: `${job.id}:${now}`,
        eventType: PLATFORM_IMPORT_EVENT,
        orgId: job.org_id,
        programId: job.program_id,
        envMode: job.env_mode === "test" ? "test" : "live",
        createdAt: now,
        data: { importId: job.id },
      },
      delayMs > 0 ? { delaySeconds: Math.min(43_200, Math.ceil(delayMs / 1000)) } : undefined,
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Queue consumer hook: returns true when the event was an import step (the host then acks it).
 * Runs one step and schedules the next one while work remains.
 */
export async function processPlatformImportQueueEvent(deps: PlatformImportDeps, evt: OpenFiliateQueueEvent): Promise<boolean> {
  if (evt.eventType !== PLATFORM_IMPORT_EVENT) return false;
  const importId = typeof evt.data?.importId === "string" ? evt.data.importId : "";
  if (!importId) return true;
  const out = await runPlatformImportStep(deps, importId, { orgId: evt.orgId });
  if (out.state === "continue" || out.state === "waiting") {
    const row = await loadJob(deps.db, importId, evt.orgId);
    if (row) await enqueuePlatformImportStep(deps.queue, row, out.delayMs ?? 0, (deps.now ?? Date.now)());
  }
  return true;
}

/**
 * Scheduled sweep: resumes jobs whose lease ran out (a lost queue message, a crash), stops jobs
 * older than PLATFORM_IMPORT_MAX_AGE_MS, and makes sure no finished job still holds a key.
 */
export async function resumePlatformImports(deps: PlatformImportDeps, opts: { inlineBudgetMs?: number; limit?: number } = {}): Promise<number> {
  const now = (deps.now ?? Date.now)();
  const { db } = deps;
  await db
    .prepare("UPDATE platform_import_jobs SET api_key_enc = NULL, updated_at = ? WHERE status IN ('completed', 'failed', 'cancelled') AND api_key_enc IS NOT NULL")
    .bind(now)
    .run()
    .catch(() => {});
  const stale = (
    await db
      .prepare("SELECT id, org_id FROM platform_import_jobs WHERE status IN ('queued', 'running') AND created_at < ? LIMIT 50")
      .bind(now - PLATFORM_IMPORT_MAX_AGE_MS)
      .all<{ id: string; org_id: string }>()
      .catch(() => ({ results: [] as Array<{ id: string; org_id: string }> }))
  ).results;
  for (const s of stale) {
    await finishJob(deps, s.id, s.org_id, "failed", "The import ran for more than 7 days and was stopped. Start it again to continue; nothing is imported twice.", now);
  }
  const due = (
    await db
      .prepare(
        `SELECT id, org_id, program_id, env_mode FROM platform_import_jobs
         WHERE status IN ('queued', 'running') AND (lease_until IS NULL OR lease_until < ?) AND (next_run_at IS NULL OR next_run_at <= ?)
         ORDER BY updated_at LIMIT ?`,
      )
      .bind(now, now, Math.max(1, Math.min(50, opts.limit ?? 10)))
      .all<Pick<PlatformImportJobRow, "id" | "org_id" | "program_id" | "env_mode">>()
      .catch(() => ({ results: [] as Array<Pick<PlatformImportJobRow, "id" | "org_id" | "program_id" | "env_mode">> }))
  ).results;
  let resumed = 0;
  for (const j of due) {
    if (await enqueuePlatformImportStep(deps.queue, j, 0, now)) {
      resumed++;
      continue;
    }
    await runPlatformImportStep(deps, j.id, { orgId: j.org_id, budgetMs: opts.inlineBudgetMs ?? DEFAULT_STEP_BUDGET_MS }).catch(() => null);
    resumed++;
  }
  return resumed;
}

async function loadJob(db: D1Database, id: string, orgId?: string): Promise<PlatformImportJobRow | null> {
  return orgId
    ? db.prepare("SELECT * FROM platform_import_jobs WHERE id = ? AND org_id = ?").bind(id, orgId).first<PlatformImportJobRow>()
    : db.prepare("SELECT * FROM platform_import_jobs WHERE id = ?").bind(id).first<PlatformImportJobRow>();
}

/** Ends a job (completed / failed / cancelled) and deletes its key in the same statement. */
async function finishJob(
  deps: PlatformImportDeps,
  id: string,
  orgId: string,
  status: "completed" | "failed" | "cancelled",
  reason: string | null,
  now: number,
  extra?: { counts?: PlatformImportCounts; errors?: PlatformImportError[]; errorCount?: number; phase?: string },
): Promise<boolean> {
  const res = await deps.db
    .prepare(
      `UPDATE platform_import_jobs SET status = ?, api_key_enc = NULL, lease_until = NULL, next_run_at = NULL, failure_reason = ?, completed_at = ?, updated_at = ?,
         counts_json = COALESCE(?, counts_json), errors_json = COALESCE(?, errors_json), error_count = COALESCE(?, error_count),
         phase = COALESCE(?, phase), cursor = CASE WHEN ? IS NULL THEN cursor ELSE NULL END
       WHERE id = ? AND org_id = ? AND status IN ('queued', 'running')`,
    )
    .bind(
      status,
      reason,
      now,
      now,
      extra?.counts ? JSON.stringify(extra.counts) : null,
      extra?.errors ? JSON.stringify(extra.errors.slice(0, MAX_STORED_ERRORS)) : null,
      extra?.errors ? (extra.errorCount ?? extra.errors.length) : null,
      extra?.phase ?? null,
      extra?.phase ?? null,
      id,
      orgId,
    )
    .run();
  const changed = (res.meta?.changes ?? 0) > 0;
  if (changed) {
    const row = await loadJob(deps.db, id, orgId);
    await deps.service
      .writeAuditLog(deps.db, orgId, "system_workflow", "platform_import", `platform_import.${status}`, "platform_import", id, {
        source: row?.source,
        programId: row?.program_id,
        counts: row ? mergeCounts(row.counts_json) : undefined,
        errorCount: row?.error_count,
        reason,
      })
      .catch(() => {});
  }
  return changed;
}

// ---------------------------------------------------------------------------
// Step runner
// ---------------------------------------------------------------------------

export type StepOutcome =
  | { state: "done"; status: PlatformImportJobRow["status"] }
  | { state: "continue"; delayMs?: number }
  | { state: "waiting"; delayMs: number }
  | { state: "busy" };

interface RunState {
  job: PlatformImportJobRow;
  options: PlatformImportOptions;
  counts: PlatformImportCounts;
  errors: PlatformImportError[];
  errorCount: number;
  ctx: TenantContext;
  envMode: EnvMode;
  program: { id: string; name: string; currency: string; primary_landing_url: string; custom_domain: string | null };
  defaultGroupId: string | null;
  source: PlatformImportSource;
  now: () => number;
}

function addError(st: RunState, e: PlatformImportError) {
  st.errorCount++;
  if (st.errors.length < MAX_STORED_ERRORS) st.errors.push({ ...e, message: e.message.slice(0, 300), sourceId: e.sourceId ? e.sourceId.slice(0, 120) : null });
}

function nextPhase(connector: SourceConnector, phase: PlatformImportPhase): PlatformImportPhase {
  let i = PLATFORM_IMPORT_PHASES.indexOf(phase) + 1;
  while (i < PLATFORM_IMPORT_PHASES.length) {
    const p = PLATFORM_IMPORT_PHASES[i]!;
    if (p === "finalize" || connector.phases.includes(p as FetchPhase)) return p;
    i++;
  }
  return "finalize";
}

export function firstPhase(connector: SourceConnector): PlatformImportPhase {
  return (PLATFORM_IMPORT_PHASES.find((p) => p !== "finalize" && connector.phases.includes(p as FetchPhase)) ?? "finalize") as PlatformImportPhase;
}

export async function runPlatformImportStep(
  deps: PlatformImportDeps,
  importId: string,
  opts: { orgId?: string; budgetMs?: number } = {},
): Promise<StepOutcome> {
  const clock = deps.now ?? Date.now;
  const started = clock();
  const budget = opts.budgetMs ?? DEFAULT_STEP_BUDGET_MS;
  const { db } = deps;

  // Claim: one runner at a time per job, and not before a rate-limit wait is over.
  const claim = await db
    .prepare(
      `UPDATE platform_import_jobs SET status = 'running', lease_until = ?, updated_at = ?
       WHERE id = ? AND status IN ('queued', 'running') AND (lease_until IS NULL OR lease_until < ?) AND (next_run_at IS NULL OR next_run_at <= ?)
         AND (? IS NULL OR org_id = ?)`,
    )
    .bind(started + LEASE_MS, started, importId, started, started, opts.orgId ?? null, opts.orgId ?? null)
    .run();
  if ((claim.meta?.changes ?? 0) === 0) {
    const row = await loadJob(db, importId, opts.orgId);
    if (!row || row.status === "completed" || row.status === "failed" || row.status === "cancelled") return { state: "done", status: row?.status ?? "failed" };
    if (row.next_run_at && row.next_run_at > started) return { state: "waiting", delayMs: row.next_run_at - started };
    return { state: "busy" };
  }
  const job = (await loadJob(db, importId, opts.orgId))!;
  const connector = PLATFORM_IMPORT_CONNECTORS[job.source as PlatformImportSource];
  if (!connector) {
    await finishJob(deps, job.id, job.org_id, "failed", "Unknown source platform.", clock());
    return { state: "done", status: "failed" };
  }
  const creds = unpackCredentials(await decryptField(job.api_key_enc, deps.signingSecret, { orgId: job.org_id, purpose: PLATFORM_IMPORT_KEY_PURPOSE }));
  const phaseNow = job.phase as PlatformImportPhase;
  if (!creds && phaseNow !== "finalize") {
    await finishJob(deps, job.id, job.org_id, "failed", "The saved API key could not be read. Start the import again with your key; nothing is imported twice.", clock());
    return { state: "done", status: "failed" };
  }
  const program = await db
    .prepare("SELECT id, name, currency, primary_landing_url, custom_domain FROM programs WHERE id = ? AND org_id = ?")
    .bind(job.program_id, job.org_id)
    .first<RunState["program"]>();
  if (!program) {
    await finishJob(deps, job.id, job.org_id, "failed", "The program no longer exists.", clock());
    return { state: "done", status: "failed" };
  }
  const envMode: EnvMode = job.env_mode === "test" ? "test" : "live";
  const defaultGroup = await db
    .prepare("SELECT id FROM affiliate_groups WHERE org_id = ? AND program_id = ? AND is_default = 1 LIMIT 1")
    .bind(job.org_id, job.program_id)
    .first<{ id: string }>()
    .catch(() => null);
  const st: RunState = {
    job,
    options: parseImportOptions(job.options_json),
    counts: mergeCounts(job.counts_json),
    errors: parseJson<PlatformImportError[]>(job.errors_json, []),
    errorCount: job.error_count,
    ctx: { ...systemTenantContext(job.org_id, envMode, "platform_import"), restrictedProgramId: job.program_id },
    envMode,
    program,
    defaultGroupId: defaultGroup?.id ?? null,
    source: connector.source,
    now: clock,
  };
  const http: SourceHttp | null = creds ? createSourceHttp(connector, creds, deps.http ?? {}) : null;
  const sourceOpts: SourceOptions = { sourceProgramId: st.options.sourceProgramId };

  let phase = phaseNow;
  let cursor = job.cursor;
  const checkpoint = async (): Promise<boolean> => {
    const t = clock();
    const res = await db
      .prepare(
        `UPDATE platform_import_jobs SET phase = ?, cursor = ?, counts_json = ?, errors_json = ?, error_count = ?, attempts = 0, lease_until = ?, updated_at = ?
         WHERE id = ? AND org_id = ? AND status = 'running'`,
      )
      .bind(phase, cursor, JSON.stringify(st.counts), JSON.stringify(st.errors), st.errorCount, t + LEASE_MS, t, job.id, job.org_id)
      .run();
    return (res.meta?.changes ?? 0) > 0;
  };

  try {
    while (clock() - started < budget) {
      if (phase === "finalize") {
        const more = await finalizeStep(deps, st, cursor);
        cursor = more;
        if (more) {
          if (!(await checkpoint())) return { state: "done", status: "cancelled" };
          continue;
        }
        await finishJob(deps, job.id, job.org_id, "completed", null, clock(), {
          counts: st.counts,
          errors: st.errors,
          errorCount: st.errorCount,
          phase: "finalize",
        });
        return { state: "done", status: "completed" };
      }
      const fetchPhase = phase as FetchPhase;
      if (limitReached(st, fetchPhase)) {
        addError(st, {
          entity: "job",
          sourceId: null,
          kind: "skipped",
          message: `Stopped reading ${fetchPhase} at the per-import limit of ${PLATFORM_IMPORT_LIMITS[fetchPhase as keyof typeof PLATFORM_IMPORT_LIMITS]}. Contact support to import more.`,
        });
        phase = nextPhase(connector, phase);
        cursor = null;
        if (!(await checkpoint())) return { state: "done", status: "cancelled" };
        continue;
      }
      let page: Awaited<ReturnType<SourceConnector["fetchPage"]>>;
      try {
        page = await connector.fetchPage(http!, fetchPhase, cursor, sourceOpts);
      } catch (err) {
        // A list this account doesn't have (404): note it and move on to the next one.
        if (!(err instanceof SourceApiError && err.kind === "not_found")) throw err;
        addError(st, { entity: "job", sourceId: null, kind: "skipped", message: `${connector.label} has no ${fetchPhase} list for this account; skipped.` });
        phase = nextPhase(connector, phase);
        cursor = null;
        if (!(await checkpoint())) return { state: "done", status: "cancelled" };
        continue;
      }
      // Cancelled while we were waiting on the source? Don't write anything more.
      const live = await db.prepare("SELECT status FROM platform_import_jobs WHERE id = ? AND org_id = ?").bind(job.id, job.org_id).first<{ status: string }>();
      if (live?.status !== "running") return { state: "done", status: (live?.status as PlatformImportJobRow["status"]) ?? "cancelled" };
      if (fetchPhase === "codes") await importCodes(deps, st, page.items as SourceCode[]);
      else if (fetchPhase === "partners") await importPartners(deps, st, page.items as SourcePartner[]);
      else if (fetchPhase === "customers") await importCustomers(deps, st, page.items as SourceCustomer[]);
      else await importCommissions(deps, st, page.items as SourceCommission[]);
      if (page.next && page.next !== cursor && page.items.length > 0) {
        cursor = page.next;
      } else {
        phase = nextPhase(connector, phase);
        cursor = null;
      }
      if (!(await checkpoint())) return { state: "done", status: "cancelled" };
    }
    await db.prepare("UPDATE platform_import_jobs SET lease_until = NULL WHERE id = ? AND status = 'running'").bind(job.id).run();
    return { state: "continue" };
  } catch (err) {
    const t = clock();
    if (err instanceof SourceApiError && !err.retryable) {
      await finishJob(deps, job.id, job.org_id, "failed", err.message, t, { counts: st.counts, errors: st.errors, errorCount: st.errorCount });
      return { state: "done", status: "failed" };
    }
    const message = err instanceof SourceApiError ? err.message : "The import hit an unexpected error; it retries automatically.";
    if (!(err instanceof SourceApiError)) console.error(JSON.stringify({ message: "platform_import_step_failed", importId: job.id, error: err instanceof Error ? err.name : "error" }));
    const rateLimited = err instanceof SourceApiError && err.kind === "rate_limited";
    const attempts = rateLimited ? job.attempts : job.attempts + 1;
    if (attempts >= MAX_FAILED_STEPS) {
      await finishJob(deps, job.id, job.org_id, "failed", `${message} Gave up after ${MAX_FAILED_STEPS} attempts; start the import again to continue (nothing is imported twice).`, t, {
        counts: st.counts,
        errors: st.errors,
        errorCount: st.errorCount,
      });
      return { state: "done", status: "failed" };
    }
    const delayMs = rateLimited ? Math.max(1000, (err as SourceApiError).retryAfterMs ?? 30_000) : Math.min(15 * 60_000, 30_000 * 2 ** (attempts - 1));
    // Keep what this step already did (phase/cursor reached so far) and wait before the next step.
    await db
      .prepare(
        `UPDATE platform_import_jobs SET phase = ?, cursor = ?, counts_json = ?, errors_json = ?, error_count = ?, attempts = ?, lease_until = NULL, next_run_at = ?, failure_reason = ?, updated_at = ?
         WHERE id = ? AND org_id = ? AND status = 'running'`,
      )
      .bind(phase, cursor, JSON.stringify(st.counts), JSON.stringify(st.errors), st.errorCount, attempts, t + delayMs, rateLimited ? null : message, t, job.id, job.org_id)
      .run();
    return { state: "waiting", delayMs };
  }
}

function limitReached(st: RunState, phase: FetchPhase): boolean {
  if (phase === "partners") return st.counts.partners.seen >= PLATFORM_IMPORT_LIMITS.partners;
  if (phase === "customers") return st.counts.customers.seen >= PLATFORM_IMPORT_LIMITS.customers;
  if (phase === "commissions") return st.counts.commissions.seen >= PLATFORM_IMPORT_LIMITS.commissions;
  return false;
}

// ---------------------------------------------------------------------------
// Entity import (each one idempotent by source id)
// ---------------------------------------------------------------------------

async function recordFor(db: D1Database, st: RunState, entity: "partner" | "customer", sourceId: string): Promise<{ local_id: string; created_local: number } | null> {
  return db
    .prepare("SELECT local_id, created_local FROM platform_import_records WHERE org_id = ? AND program_id = ? AND env_mode = ? AND source = ? AND entity = ? AND source_id = ?")
    .bind(st.job.org_id, st.job.program_id, st.envMode, st.source, entity, sourceId)
    .first<{ local_id: string; created_local: number }>();
}

async function putRecord(
  db: D1Database,
  st: RunState,
  r: { entity: "partner" | "customer" | "link" | "coupon"; sourceId: string; localId: string; parentSourceId?: string | null; value?: string | null; createdLocal?: boolean },
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO platform_import_records (org_id, program_id, env_mode, source, entity, source_id, local_id, parent_source_id, value, import_id, created_local, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(st.job.org_id, st.job.program_id, st.envMode, st.source, r.entity, r.sourceId, r.localId, r.parentSourceId ?? null, r.value ?? null, st.job.id, r.createdLocal ? 1 : 0, st.now())
    .run();
}

async function importCodes(deps: PlatformImportDeps, st: RunState, items: SourceCode[]): Promise<void> {
  for (const c of items) {
    if (!c.sourceId || !c.partnerSourceId || !c.value) continue;
    await putRecord(deps.db, st, { entity: c.kind, sourceId: c.sourceId, localId: "", parentSourceId: c.partnerSourceId, value: c.value.slice(0, 80) });
  }
}

async function handleTaken(db: D1Database, st: RunState, handle: string): Promise<boolean> {
  return Boolean(
    await db
      .prepare("SELECT 1 AS t FROM affiliates WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ? AND referral_handle = ? LIMIT 1")
      .bind(st.job.org_id, st.job.program_id, st.envMode, handle)
      .first(),
  );
}

async function freeHandle(db: D1Database, st: RunState, base: string): Promise<string> {
  for (let i = 2; i <= 9; i++) {
    const h = `${base.slice(0, 36)}-${i}`;
    if (!(await handleTaken(db, st, h))) return h;
  }
  return `${base.slice(0, 30)}-${createId("aff").slice(-6).toLowerCase()}`;
}

async function importPartners(deps: PlatformImportDeps, st: RunState, items: SourcePartner[]): Promise<void> {
  const { db } = deps;
  for (const p of items) {
    st.counts.partners.seen++;
    const email = (p.email ?? "").trim();
    if (!p.sourceId || !email.includes("@") || email.length > 254) {
      st.counts.partners.skipped++;
      addError(st, { entity: "partner", sourceId: p.sourceId || null, kind: "skipped", message: "Skipped: no valid email address." });
      continue;
    }
    const known = await recordFor(db, st, "partner", p.sourceId);
    if (known) {
      st.counts.partners.alreadyImported++;
      continue;
    }
    const normalizedEmail = normalizeEmail(email);
    const existing = await db
      .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ? AND normalized_email = ? LIMIT 1")
      .bind(st.job.org_id, st.job.program_id, st.envMode, normalizedEmail)
      .first<{ id: string }>();
    if (existing) {
      // Same person already here (dedupe by email): link the source id to them, change nothing.
      await putRecord(db, st, { entity: "partner", sourceId: p.sourceId, localId: existing.id, parentSourceId: p.parentSourceId, createdLocal: false });
      st.counts.partners.matched++;
      continue;
    }

    // Referral code: from the partner itself, else from a separately listed link (Tolt).
    const codeRows = st.job.source === "tolt"
      ? (
          await db
            .prepare(
              "SELECT entity, value FROM platform_import_records WHERE org_id = ? AND program_id = ? AND env_mode = ? AND source = ? AND entity IN ('link', 'coupon') AND parent_source_id = ? ORDER BY created_at, source_id LIMIT 20",
            )
            .bind(st.job.org_id, st.job.program_id, st.envMode, st.source, p.sourceId)
            .all<{ entity: string; value: string | null }>()
        ).results
      : [];
    const sourceCode = p.referralCode ?? codeRows.find((r) => r.entity === "link")?.value ?? null;
    const couponCodes = [...p.couponCodes, ...codeRows.filter((r) => r.entity === "coupon").map((r) => r.value ?? "")].filter(Boolean);

    let handle = sanitizeHandle(sourceCode) || sanitizeHandle(email.split("@")[0]);
    if (handle.length < 2) handle = `partner-${createId("aff").slice(-6).toLowerCase()}`;
    if (await handleTaken(db, st, handle)) {
      const replacement = await freeHandle(db, st, handle);
      st.counts.links.conflicts++;
      addError(st, {
        entity: "partner",
        sourceId: p.sourceId,
        kind: "conflict",
        message: `Referral code "${handle}" is already used by another partner in this program; imported as "${replacement}". Links with the old code still credit the other partner.`,
      });
      handle = replacement;
    }
    const now = st.now();
    const affId = createId("aff", now);
    const status = p.status;
    try {
      await db
        .prepare(
          `INSERT INTO affiliates (
             id, org_id, program_id, env_mode, group_id, referral_handle, external_legacy_id,
             email, normalized_email, display_name, status, created_at, approved_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          affId,
          st.job.org_id,
          st.job.program_id,
          st.envMode,
          st.defaultGroupId,
          handle,
          p.sourceId.slice(0, 120),
          email,
          normalizedEmail,
          clampPartnerDisplayName(p.name) || handle,
          status,
          p.createdAt ?? now,
          status === "active" ? now : null,
        )
        .run();
    } catch {
      // Lost a race with a concurrent signup of the same email or handle: treat as already here.
      const again = await db
        .prepare("SELECT id FROM affiliates WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ? AND normalized_email = ? LIMIT 1")
        .bind(st.job.org_id, st.job.program_id, st.envMode, normalizedEmail)
        .first<{ id: string }>();
      if (again) {
        await putRecord(db, st, { entity: "partner", sourceId: p.sourceId, localId: again.id, parentSourceId: p.parentSourceId, createdLocal: false });
        st.counts.partners.matched++;
      } else {
        st.counts.partners.skipped++;
        addError(st, { entity: "partner", sourceId: p.sourceId, kind: "error", message: "Could not create this partner." });
      }
      continue;
    }
    await putRecord(db, st, { entity: "partner", sourceId: p.sourceId, localId: affId, parentSourceId: p.parentSourceId, value: handle, createdLocal: true });
    st.counts.partners.created++;

    const slug = await insertDefaultReferralLink(db, {
      orgId: st.job.org_id,
      programId: st.job.program_id,
      affiliateId: affId,
      slugBase: handle,
      destinationUrl: st.program.primary_landing_url,
      now,
    });
    if (slug) st.counts.links.created++;

    for (const raw of [...new Set(couponCodes.map((c) => normalizeCouponCode(c)))]) {
      if (raw.length < 3 || raw.length > 24) {
        st.counts.coupons.conflicts++;
        addError(st, { entity: "partner", sourceId: p.sourceId, kind: "skipped", message: `Promo code "${raw.slice(0, 30)}" skipped: codes must be 3–24 letters or digits.` });
        continue;
      }
      const taken = await db
        .prepare("SELECT affiliate_id FROM coupons WHERE org_id = ? AND UPPER(code) = ? LIMIT 1")
        .bind(st.job.org_id, raw)
        .first<{ affiliate_id: string }>();
      if (taken) {
        if (taken.affiliate_id === affId) continue;
        st.counts.coupons.conflicts++;
        addError(st, { entity: "partner", sourceId: p.sourceId, kind: "conflict", message: `Promo code "${raw}" already belongs to another partner in this workspace; not imported for @${handle}.` });
        continue;
      }
      try {
        await deps.service.createAndSyncCoupon(db, st.ctx, { programId: st.job.program_id, affiliateId: affId, code: raw, skipStripeSync: true });
        st.counts.coupons.created++;
      } catch {
        st.counts.coupons.conflicts++;
        addError(st, { entity: "partner", sourceId: p.sourceId, kind: "conflict", message: `Promo code "${raw}" could not be added for @${handle}.` });
      }
    }
  }
}

async function importCustomers(deps: PlatformImportDeps, st: RunState, items: SourceCustomer[]): Promise<void> {
  const { db } = deps;
  for (const c of items) {
    st.counts.customers.seen++;
    if (!c.sourceId) {
      st.counts.customers.skipped++;
      continue;
    }
    if (await recordFor(db, st, "customer", c.sourceId)) {
      st.counts.customers.alreadyImported++;
      continue;
    }
    const partner = c.partnerSourceId ? await recordFor(db, st, "partner", c.partnerSourceId) : null;
    if (!partner) {
      st.counts.customers.skipped++;
      if (!st.options.sourceProgramId) {
        addError(st, { entity: "customer", sourceId: c.sourceId, kind: "skipped", message: "Skipped: their partner was not imported." });
      }
      continue;
    }
    // The id our billing connectors will see on renewals: the Stripe customer id when known
    // (Stripe renewals match it), else the brand's own id, else a stable source-scoped id.
    const externalId = (c.stripeCustomerId ?? c.externalId ?? `${st.source}_${c.sourceId}`).slice(0, 200);
    const emailHash = c.email && c.email.includes("@") ? await sha256Hex(normalizeEmail(c.email)) : null;
    const existing = await db
      .prepare(
        `SELECT id FROM customers WHERE org_id = ? AND program_id = ? AND env_mode = ?
           AND (external_id = ? OR (? IS NOT NULL AND stripe_customer_id = ?)) LIMIT 1`,
      )
      .bind(st.job.org_id, st.job.program_id, st.envMode, externalId, c.stripeCustomerId, c.stripeCustomerId)
      .first<{ id: string }>();
    if (existing) {
      // Already tracked here (maybe already attributed): never re-attribute an existing customer.
      await putRecord(db, st, { entity: "customer", sourceId: c.sourceId, localId: existing.id, parentSourceId: c.partnerSourceId, createdLocal: false });
      st.counts.customers.existing++;
      continue;
    }
    const now = st.now();
    const cusId = createId("cus", now);
    const ins = await db
      .prepare(
        `INSERT OR IGNORE INTO customers (
           id, org_id, program_id, env_mode, external_id, stripe_customer_id, normalized_email_hash,
           affiliate_id, attribution_method, subscription_status, paid_invoice_count, first_paid_at, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual_api', ?, 0, ?, ?, ?)`,
      )
      .bind(
        cusId,
        st.job.org_id,
        st.job.program_id,
        st.envMode,
        externalId,
        c.stripeCustomerId,
        emailHash,
        partner.local_id,
        c.status ?? "active",
        c.status === "active" || c.status === "canceled" || c.status === "refunded" ? c.createdAt : null,
        c.createdAt ?? now,
        now,
      )
      .run();
    if ((ins.meta?.changes ?? 0) > 0) {
      await putRecord(db, st, { entity: "customer", sourceId: c.sourceId, localId: cusId, parentSourceId: c.partnerSourceId, createdLocal: true });
      st.counts.customers.created++;
    } else {
      st.counts.customers.skipped++;
      addError(st, { entity: "customer", sourceId: c.sourceId, kind: "conflict", message: "A customer with the same id already exists in this program; left unchanged." });
    }
  }
}

function holdAsHistory(st: RunState, sourceId: string, reason: PayableHoldReason, detail?: string): void {
  st.counts.commissions.historyReasons[reason] = (st.counts.commissions.historyReasons[reason] ?? 0) + 1;
  addError(st, { entity: "commission", sourceId, kind: reason === "grant_failed" ? "error" : "skipped", message: `Kept as history only: ${detail ?? HOLD_REASON_TEXT[reason]}.` });
}

/**
 * Grants the ledger commission for a history row already claimed as payable (payout_excluded = 0,
 * no payable_commission_id yet). Safe to repeat: the grant's idempotency key is deterministic, so a
 * retry after a crash returns the commission that may already exist and just links it.
 */
async function grantClaimedCommission(
  deps: PlatformImportDeps,
  st: RunState,
  row: { id: string; sourceId: string; affiliateId: string; amountMinor: number },
): Promise<void> {
  // Anyone can join a program with someone else's email. Money earned elsewhere goes only to a partner this
  // import created (they sign in through their inbox) or one who proved the address. The claim stays, so
  // running the import again pays it once they have.
  const owner = await deps.db
    .prepare(
      `SELECT a.email_verified_at,
              EXISTS (SELECT 1 FROM platform_import_records r WHERE r.org_id = a.org_id AND r.program_id = a.program_id
                        AND r.entity = 'partner' AND r.local_id = a.id AND r.created_local = 1) AS created_by_import
       FROM affiliates a WHERE a.id = ? AND a.org_id = ?`,
    )
    .bind(row.affiliateId, st.job.org_id)
    .first<{ email_verified_at: number | null; created_by_import: number }>();
  if (!owner?.email_verified_at && owner?.created_by_import !== 1) {
    holdAsHistory(st, row.sourceId, "partner_unverified");
    return;
  }
  try {
    const granted = await deps.service.grantManualCommission(deps.db, st.ctx, {
      programId: st.job.program_id,
      affiliateId: row.affiliateId,
      amountMinor: row.amountMinor,
      reason: `Imported from ${PLATFORM_IMPORT_CONNECTORS[st.source].label} (unpaid approved commission ${row.sourceId.slice(0, 60)})`,
      idempotencyKey: `platform_import:${st.source}:${row.sourceId}`,
      silent: true,
      nowMs: st.now(),
    });
    await deps.db
      .prepare("UPDATE imported_commissions SET payout_excluded = 0, payable_commission_id = ? WHERE id = ? AND org_id = ? AND payable_commission_id IS NULL")
      .bind(granted.commission.id, row.id, st.job.org_id)
      .run();
    st.counts.commissions.payable++;
  } catch (err) {
    // The claim stays (payout_excluded = 0, no grant id), so the next run of this import retries it.
    holdAsHistory(st, row.sourceId, "grant_failed", `could not make it payable yet (${err instanceof Error ? err.message.slice(0, 160) : "error"}); running the import again retries it`);
  }
}

async function importCommissions(deps: PlatformImportDeps, st: RunState, items: SourceCommission[]): Promise<void> {
  const { db } = deps;
  for (const c0 of items) {
    st.counts.commissions.seen++;
    const money = c0.sourceId ? resolveCommissionMoney(c0, st.program.currency) : null;
    const c = money ? { ...c0, amountMinor: money.amountMinor } : c0;
    if (!c.sourceId || !Number.isSafeInteger(c.amountMinor)) {
      st.counts.commissions.skipped++;
      addError(st, { entity: "commission", sourceId: c.sourceId || null, kind: "skipped", message: "Skipped: missing id or amount." });
      continue;
    }
    // Same bound as every other money input (history rows may be negative adjustments).
    if (Math.abs(c.amountMinor) > MAX_MONEY_AMOUNT_MINOR) {
      st.counts.commissions.skipped++;
      addError(st, { entity: "commission", sourceId: c.sourceId, kind: "skipped", message: `Skipped: amount is larger than ${MAX_MONEY_AMOUNT_MINOR} minor units.` });
      continue;
    }
    const partner = c.partnerSourceId ? await recordFor(db, st, "partner", c.partnerSourceId) : null;
    if (!partner) {
      st.counts.commissions.skipped++;
      if (!st.options.sourceProgramId) addError(st, { entity: "commission", sourceId: c.sourceId, kind: "skipped", message: "Skipped: its partner was not imported." });
      continue;
    }
    const customer = c.customerSourceId ? await recordFor(db, st, "customer", c.customerSourceId) : null;
    const currency = money!.currency;
    const sourceId = c.sourceId.slice(0, 120);
    const now = st.now();
    const id = await deriveDeterministicId("imp", `ic:${st.job.org_id}:${st.job.program_id}:${st.envMode}:${st.source}:${c.sourceId}`);
    const wantsPayable = st.options.unpaidApprovedAs === "payable" && c.status === "approved" && c.amountMinor > 0;
    const currencyHold = wantsPayable ? currencyHoldReason(c.currency, st.program.currency) : null;
    // The payable claim is taken in the same statement that writes the history row: payout_excluded = 0
    // only when no other program of this workspace already claimed the same source commission.
    const ins = await db
      .prepare(
        `INSERT OR IGNORE INTO imported_commissions (
           id, org_id, program_id, env_mode, import_id, source, source_id, affiliate_id, customer_id,
           currency, amount_minor, status, source_status, payout_excluded, earned_at, paid_at, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
           CASE WHEN ? = 1 AND NOT EXISTS (
             SELECT 1 FROM imported_commissions o
             WHERE o.org_id = ? AND o.env_mode = ? AND o.source = ? AND o.source_id = ? AND o.program_id <> ?
               AND (o.payout_excluded = 0 OR o.payable_commission_id IS NOT NULL)
           ) THEN 0 ELSE 1 END,
           ?, ?, ?)`,
      )
      .bind(
        id,
        st.job.org_id,
        st.job.program_id,
        st.envMode,
        st.job.id,
        st.source,
        sourceId,
        partner.local_id,
        customer?.local_id ?? null,
        currency,
        c.amountMinor,
        c.status,
        c.sourceStatus.slice(0, 60),
        wantsPayable && !currencyHold ? 1 : 0,
        st.job.org_id,
        st.envMode,
        st.source,
        sourceId,
        st.job.program_id,
        c.earnedAt,
        c.paidAt,
        now,
      )
      .run();
    if ((ins.meta?.changes ?? 0) === 0) {
      st.counts.commissions.alreadyImported++;
      // Claimed as payable by an earlier run whose grant never landed (crash or error): retry it.
      // Only while the source still reports it unpaid and approved.
      if (wantsPayable && !currencyHold) {
        const prev = await db
          .prepare("SELECT id, affiliate_id, amount_minor, currency, status FROM imported_commissions WHERE id = ? AND org_id = ? AND payout_excluded = 0 AND payable_commission_id IS NULL")
          .bind(id, st.job.org_id)
          .first<{ id: string; affiliate_id: string; amount_minor: number; currency: string; status: string }>();
        if (prev && prev.status === "approved" && prev.currency === currency && prev.amount_minor === c.amountMinor) {
          await grantClaimedCommission(deps, st, { id: prev.id, sourceId: c.sourceId, affiliateId: prev.affiliate_id, amountMinor: prev.amount_minor });
        }
      }
      continue;
    }
    st.counts.commissions.history++;
    if (c.status === "paid") st.counts.commissions.paidHistoryMinor[currency] = (st.counts.commissions.paidHistoryMinor[currency] ?? 0) + c.amountMinor;
    // Paid renewals already counted elsewhere: a capped recurring commission (e.g. 12 months)
    // continues from where it was, for customers this import created.
    if (customer?.created_local === 1 && c.status !== "voided" && c.amountMinor > 0) {
      await db
        .prepare("UPDATE customers SET paid_invoice_count = paid_invoice_count + 1, total_commission_minor = total_commission_minor + ?, updated_at = ? WHERE id = ? AND org_id = ?")
        .bind(c.amountMinor, now, customer.local_id, st.job.org_id)
        .run()
        .catch(() => {});
    }
    if (!wantsPayable) continue;
    if (currencyHold) {
      holdAsHistory(
        st,
        c.sourceId,
        currencyHold,
        currencyHold === "currency_mismatch"
          ? `it is in ${currency}, the program pays in ${st.program.currency.toUpperCase()}`
          : `${PLATFORM_IMPORT_CONNECTORS[st.source].label} does not say which currency it is in`,
      );
      continue;
    }
    const claimed = await db
      .prepare("SELECT payout_excluded FROM imported_commissions WHERE id = ? AND org_id = ?")
      .bind(id, st.job.org_id)
      .first<{ payout_excluded: number }>();
    if (claimed?.payout_excluded !== 0) {
      holdAsHistory(st, c.sourceId, "held_by_other_program");
      continue;
    }
    await grantClaimedCommission(deps, st, { id, sourceId: c.sourceId, affiliateId: partner.local_id, amountMinor: c.amountMinor });
  }
}

/**
 * Last phase, in small resumable chunks: 2-tier parent links (plan permitting), then invitation
 * emails to newly created partners when the brand opted in. Cursor: "parents" / "invite:<last id>".
 */
async function finalizeStep(deps: PlatformImportDeps, st: RunState, cursor: string | null): Promise<string | null> {
  const { db } = deps;
  if (!cursor || cursor === "parents") {
    const rows = (
      await db
        .prepare(
          `SELECT r.local_id AS child_id, p.local_id AS parent_id
           FROM platform_import_records r
           JOIN platform_import_records p ON p.org_id = r.org_id AND p.program_id = r.program_id AND p.env_mode = r.env_mode
             AND p.source = r.source AND p.entity = 'partner' AND p.source_id = r.parent_source_id
           WHERE r.org_id = ? AND r.import_id = ? AND r.entity = 'partner' AND r.created_local = 1 AND r.parent_source_id IS NOT NULL
           LIMIT 5000`,
        )
        .bind(st.job.org_id, st.job.id)
        .all<{ child_id: string; parent_id: string }>()
    ).results;
    if (rows.length > 0 && !st.options.mlmAllowed) {
      addError(st, { entity: "job", sourceId: null, kind: "skipped", message: "Sub-partner (2-tier) links were not imported: your plan does not include 2-tier commissions." });
    } else if (rows.length > 0) {
      const parents = new Map<string, string | null>();
      const all = (
        await db
          .prepare("SELECT id, parent_affiliate_id FROM affiliates WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ?")
          .bind(st.job.org_id, st.job.program_id, st.envMode)
          .all<{ id: string; parent_affiliate_id: string | null }>()
      ).results;
      for (const a of all) parents.set(a.id, a.parent_affiliate_id);
      for (const r of rows) {
        if (r.child_id === r.parent_id || hasMlmCycle(r.child_id, r.parent_id, (x) => parents.get(x) ?? null)) continue;
        const res = await db
          .prepare("UPDATE affiliates SET parent_affiliate_id = ? WHERE id = ? AND org_id = ? AND parent_affiliate_id IS NULL")
          .bind(r.parent_id, r.child_id, st.job.org_id)
          .run();
        if ((res.meta?.changes ?? 0) > 0) {
          parents.set(r.child_id, r.parent_id);
          st.counts.parents.linked++;
        }
      }
    }
    return st.options.notifyPartners ? "invite:" : null;
  }
  if (cursor.startsWith("invite:")) {
    const after = cursor.slice("invite:".length);
    const batch = (
      await db
        .prepare(
          `SELECT a.id, a.email, a.display_name, a.referral_handle, a.preferred_locale
           FROM platform_import_records r JOIN affiliates a ON a.id = r.local_id AND a.org_id = r.org_id
           WHERE r.org_id = ? AND r.import_id = ? AND r.entity = 'partner' AND r.created_local = 1 AND a.status = 'active' AND a.id > ?
           ORDER BY a.id LIMIT 25`,
        )
        .bind(st.job.org_id, st.job.id, after)
        .all<{ id: string; email: string; display_name: string; referral_handle: string; preferred_locale: string | null }>()
    ).results;
    if (batch.length === 0) return null;
    const guard = await db
      .prepare("SELECT default_locale, i18n_overrides_json FROM program_guardrails WHERE program_id = ? AND org_id = ?")
      .bind(st.job.program_id, st.job.org_id)
      .first<{ default_locale: string | null; i18n_overrides_json: string | null }>()
      .catch(() => null);
    const portalUrl = await deps.service.partnerPortalUrl(st.job.org_id, st.program, { portalOrigin: deps.portalOrigin });
    for (const a of batch) {
      // Invitations share the workspace's daily automation email quota (rows are stamped with the
      // real clock by dispatchAndLogEmail). Checked before every email so the cap is never exceeded.
      const sentToday = await db
        .prepare("SELECT COUNT(*) AS cnt FROM email_deliveries WHERE org_id = ? AND (template LIKE 'trigger.%' OR template = ?) AND created_at > ?")
        .bind(st.job.org_id, PLATFORM_IMPORT_INVITE_TEMPLATE, Date.now() - 86_400_000)
        .first<{ cnt: number }>();
      if ((sentToday?.cnt ?? 0) >= AUTOMATION_EMAILS_PER_WORKSPACE_PER_DAY) {
        const left = await db
          .prepare(
            `SELECT COUNT(*) AS n FROM platform_import_records r JOIN affiliates a ON a.id = r.local_id AND a.org_id = r.org_id
             WHERE r.org_id = ? AND r.import_id = ? AND r.entity = 'partner' AND r.created_local = 1 AND a.status = 'active' AND a.id >= ?`,
          )
          .bind(st.job.org_id, st.job.id, a.id)
          .first<{ n: number }>();
        st.counts.invitesNotSent += left?.n ?? 0;
        addError(st, {
          entity: "job",
          sourceId: null,
          kind: "skipped",
          message: `Invitation emails stopped at the workspace limit of ${AUTOMATION_EMAILS_PER_WORKSPACE_PER_DAY} automated emails a day: ${left?.n ?? 0} imported partner(s) were not emailed. Share the partner portal link with them yourself.`,
        });
        return null;
      }
      const landing = st.program.primary_landing_url;
      const referralUrl = `${landing}${landing.includes("?") ? "&" : "?"}via=${a.referral_handle}`;
      const mail = renderPartnerApprovedEmail(
        {
          brandName: st.program.name,
          portalUrl,
          locale: normalizeLocale(a.preferred_locale ?? guard?.default_locale),
          i18nOverrides: parseCustomI18nOverridesJson(guard?.i18n_overrides_json),
        },
        { displayName: a.display_name, referralUrl },
      );
      try {
        // dispatchAndLogEmail honours the partner's opt-outs and email settings; the email adapter skips
        // addresses that bounced or complained.
        const sent = await deps.service.dispatchAndLogEmail(db, { orgId: st.job.org_id, template: PLATFORM_IMPORT_INVITE_TEMPLATE, to: a.email, fromName: partnerSenderName(st.program.name), ...mail });
        if (!sent.suppressed) st.counts.invitesSent++;
      } catch {
        addError(st, { entity: "partner", sourceId: null, kind: "error", message: `Could not email the invitation to @${a.referral_handle}.` });
      }
    }
    return `invite:${batch[batch.length - 1]!.id}`;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dry run
// ---------------------------------------------------------------------------

export interface PlatformImportPreview {
  dryRun: true;
  source: PlatformImportSource;
  sourceLabel: string;
  readOnlyKeyAvailable: boolean;
  sourcePrograms: Array<{ id: string; name: string }>;
  entities: Record<FetchPhase, { available: boolean; firstPageCount: number; total: number | null; morePages: boolean }>;
  samples: {
    partners: Array<{ sourceId: string; email: string; name: string; referralCode: string | null; couponCodes: string[]; action: "create" | "match_existing" | "already_imported"; conflicts: string[] }>;
    customers: Array<{ sourceId: string; partnerSourceId: string | null; externalId: string; status: string | null }>;
    commissions: Array<{
      sourceId: string;
      partnerSourceId: string | null;
      amountMinor: number;
      currency: string;
      sourceStatus: string;
      status: string;
      earnedAt: number | null;
      paidAt: number | null;
      treatment: "history" | "payable";
      /** Set when an unpaid approved commission stays history although "payable" was chosen. */
      historyReason?: PayableHoldReason;
    }>;
  };
  /** First page of commissions: how many would become payable, how many stay history and why. */
  commissionTreatment: { checked: number; payable: number; history: number; historyReasons: Partial<Record<PayableHoldReason, number>> };
  mapping: {
    commissionStatus: Record<string, string>;
    amounts: string;
    paidCommissions: string;
    unpaidApproved: string;
  };
  warnings: string[];
}

/** Reads the first page of each list with the brand's key (nothing is written or stored). */
export async function previewPlatformImport(
  db: D1Database,
  input: {
    source: PlatformImportSource;
    creds: SourceCredentials;
    orgId: string;
    programId: string;
    envMode: EnvMode;
    programCurrency: string;
    options: PlatformImportOptions;
    http?: PlatformImportDeps["http"];
  },
): Promise<PlatformImportPreview> {
  const connector = PLATFORM_IMPORT_CONNECTORS[input.source];
  const http = createSourceHttp(connector, input.creds, input.http ?? {});
  const opts: SourceOptions = { sourceProgramId: input.options.sourceProgramId };
  const warnings: string[] = [];
  const entities = {} as PlatformImportPreview["entities"];
  const samples: PlatformImportPreview["samples"] = { partners: [], customers: [], commissions: [] };
  const commissionTreatment: PlatformImportPreview["commissionTreatment"] = { checked: 0, payable: 0, history: 0, historyReasons: {} };
  let sourcePrograms: Array<{ id: string; name: string }> = [];
  if (connector.listPrograms) {
    try {
      sourcePrograms = (await connector.listPrograms(http)).slice(0, 100);
    } catch (err) {
      if (err instanceof SourceApiError && err.kind === "auth") throw err;
    }
  }
  for (const phase of ["codes", "partners", "customers", "commissions"] as FetchPhase[]) {
    if (!connector.phases.includes(phase)) {
      entities[phase] = { available: false, firstPageCount: 0, total: null, morePages: false };
      continue;
    }
    let page: Awaited<ReturnType<SourceConnector["fetchPage"]>>;
    try {
      page = await connector.fetchPage(http, phase, null, opts);
    } catch (err) {
      if (!(err instanceof SourceApiError && err.kind === "not_found")) throw err;
      entities[phase] = { available: false, firstPageCount: 0, total: null, morePages: false };
      continue;
    }
    entities[phase] = { available: true, firstPageCount: page.items.length, total: page.total ?? null, morePages: Boolean(page.next) };
    if (phase === "partners") {
      for (const p of (page.items as SourcePartner[]).slice(0, 10)) {
        const conflicts: string[] = [];
        const known = await db
          .prepare("SELECT 1 AS t FROM platform_import_records WHERE org_id = ? AND program_id = ? AND env_mode = ? AND source = ? AND entity = 'partner' AND source_id = ?")
          .bind(input.orgId, input.programId, input.envMode, input.source, p.sourceId)
          .first();
        const byEmail = p.email.includes("@")
          ? await db
              .prepare("SELECT 1 AS t FROM affiliates WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ? AND normalized_email = ? LIMIT 1")
              .bind(input.orgId, input.programId, input.envMode, normalizeEmail(p.email))
              .first()
          : null;
        const handle = sanitizeHandle(p.referralCode) || sanitizeHandle(p.email.split("@")[0]);
        if (!known && !byEmail && handle) {
          const taken = await db
            .prepare("SELECT 1 AS t FROM affiliates WHERE org_id = ? AND program_id = ? AND COALESCE(env_mode, 'live') = ? AND referral_handle = ? LIMIT 1")
            .bind(input.orgId, input.programId, input.envMode, handle)
            .first();
          if (taken) conflicts.push(`Referral code "${handle}" is taken in this program; a suffix will be added.`);
        }
        for (const code of p.couponCodes.map((c) => normalizeCouponCode(c)).filter(Boolean)) {
          const t = await db.prepare("SELECT 1 AS t FROM coupons WHERE org_id = ? AND UPPER(code) = ? LIMIT 1").bind(input.orgId, code).first();
          if (t && !known) conflicts.push(`Promo code "${code}" already exists in this workspace.`);
        }
        samples.partners.push({
          sourceId: p.sourceId,
          email: p.email,
          name: p.name,
          referralCode: p.referralCode,
          couponCodes: p.couponCodes,
          action: known ? "already_imported" : byEmail ? "match_existing" : "create",
          conflicts,
        });
      }
    } else if (phase === "customers") {
      samples.customers = (page.items as SourceCustomer[]).slice(0, 10).map((c) => ({
        sourceId: c.sourceId,
        partnerSourceId: c.partnerSourceId,
        externalId: c.stripeCustomerId ?? c.externalId ?? `${input.source}_${c.sourceId}`,
        status: c.status,
      }));
    } else if (phase === "commissions") {
      const items = page.items as SourceCommission[];
      if (items.some((c) => !c.currency)) {
        warnings.push(`${connector.label} doesn't report a currency per commission; amounts are shown in your program currency (${input.programCurrency}) and those commissions stay history only.`);
      }
      const payableOpt = input.options.unpaidApprovedAs === "payable";
      // Source commissions another program of this workspace already made payable.
      const heldElsewhere = new Set<string>();
      const candidates = payableOpt ? items.filter((c) => c.status === "approved" && c.sourceId).map((c) => c.sourceId.slice(0, 120)) : [];
      for (let i = 0; i < candidates.length; i += 80) {
        const chunk = candidates.slice(i, i + 80);
        const rows = (
          await db
            .prepare(
              `SELECT source_id FROM imported_commissions WHERE org_id = ? AND env_mode = ? AND source = ? AND program_id <> ?
                 AND (payout_excluded = 0 OR payable_commission_id IS NOT NULL) AND source_id IN (${chunk.map(() => "?").join(", ")})`,
            )
            .bind(input.orgId, input.envMode, input.source, input.programId, ...chunk)
            .all<{ source_id: string }>()
        ).results;
        for (const r of rows) heldElsewhere.add(r.source_id);
      }
      const treat = (c: SourceCommission) => {
        const money = resolveCommissionMoney(c, input.programCurrency);
        if (!payableOpt || c.status !== "approved" || !(money.amountMinor > 0)) return { money, treatment: "history" as const, reason: undefined };
        const reason = currencyHoldReason(c.currency, input.programCurrency) ?? (heldElsewhere.has(c.sourceId.slice(0, 120)) ? "held_by_other_program" : null);
        return reason ? { money, treatment: "history" as const, reason } : { money, treatment: "payable" as const, reason: undefined };
      };
      const treated = items.map((c) => ({ c, ...treat(c) }));
      for (const t of treated) {
        commissionTreatment.checked++;
        if (t.treatment === "payable") commissionTreatment.payable++;
        else commissionTreatment.history++;
        if (t.reason) commissionTreatment.historyReasons[t.reason] = (commissionTreatment.historyReasons[t.reason] ?? 0) + 1;
      }
      for (const [reason, n] of Object.entries(commissionTreatment.historyReasons) as Array<[PayableHoldReason, number]>) {
        warnings.push(`${n} unpaid approved commission(s) on the first page will stay history only: ${HOLD_REASON_TEXT[reason]}.`);
      }
      samples.commissions = treated.slice(0, 10).map(({ c, money, treatment, reason }) => ({
        sourceId: c.sourceId,
        partnerSourceId: c.partnerSourceId,
        amountMinor: money.amountMinor,
        currency: money.currency,
        sourceStatus: c.sourceStatus,
        status: c.status,
        earnedAt: c.earnedAt,
        paidAt: c.paidAt,
        treatment,
        ...(reason ? { historyReason: reason } : {}),
      }));
    }
  }
  if (!connector.readOnlyKeyAvailable) {
    warnings.push(`${connector.label} has no read-only keys. We only ever read with it, and delete it when the import ends; you can also rotate it in ${connector.label} afterwards.`);
  }
  return {
    dryRun: true,
    source: input.source,
    sourceLabel: connector.label,
    readOnlyKeyAvailable: connector.readOnlyKeyAvailable,
    sourcePrograms,
    entities,
    samples,
    commissionTreatment,
    mapping: {
      commissionStatus: connector.statusMapping,
      amounts: connector.amountNote,
      paidCommissions: "Paid commissions are recorded as history only: they were paid on the other platform and are never paid again by payout runs.",
      unpaidApproved:
        input.options.unpaidApprovedAs === "payable"
          ? "Unpaid approved commissions the other platform states in your program currency become payable balances here and are paid by your next payout run. Ones with no stated currency, in another currency, or already made payable in another program of this workspace stay history only."
          : "Unpaid approved commissions are recorded as history only (pay them on the other platform, or re-run with unpaidApprovedAs: \"payable\").",
    },
    warnings,
  };
}
