import type { Context, Hono } from "hono";
import {
  aggregate1099PaymentsUsd,
  classify1099Recipient,
  decryptField,
  defaultTinType,
  encryptField,
  form1099NecDueDate,
  get1099NecFilingThresholdUsdMinor,
  isCompleteUsAddress,
  isPlausibleUsTin,
  maskTinLast4,
  normalizeProviderFilingStatus,
  normalizeUsTin,
  parseUsAddressLine,
  portalSessionOwnerProblem,
  redactTins,
  TAX_1099_CORRECTABLE_STATUSES,
  TAX_1099_OPEN_STATUSES,
  TAX_1099_RETRYABLE_STATUSES,
  tax1099FilingKey,
  taxYearBoundsMs,
  type Tax1099FilingStatus,
  type Tax1099RecipientStatus,
  type TenantContext,
  type UsPostalAddress,
} from "@openfiliate/core";
import { requireSigningSecret, type AuthenticatedActor } from "./auth.js";
import type { ExtendedRouteHelpers } from "./extended-routes.js";
import type { authenticatePortalAffiliate as AuthenticatePortalAffiliate } from "./routes.js";
import {
  resolveTax1099Provider,
  tax1099FormPriceUsdMinor,
  Tax1099ProviderError,
  type Tax1099Correction,
  type Tax1099PayerData,
  type Tax1099Provider,
  type Tax1099ProviderBindings,
  type Tax1099RecipientForm,
} from "./tax-1099-providers.js";
import { parseTaxReportParams } from "./validation.js";

/**
 * 1099-NEC e-filing (the brand files; OpenFiliate transmits through the configured e-file provider).
 *
 *   Brand (payouts:execute; filing and corrections also need the owner or admin role and an attestation):
 *     GET  /v1/programs/:id/tax-1099/filing?year=         review list, payer details (EIN last 4), provider, deadline
 *     PUT  /v1/programs/:id/tax-1099/payer                payer legal name, EIN (stored encrypted), address, contact
 *     PUT  /v1/programs/:id/tax-1099/filing/recipients    correct one partner's form before filing (never the TIN)
 *     POST /v1/programs/:id/tax-1099/file                 file the eligible forms ({ year, dryRun?, affiliateIds?, attestation })
 *     POST /v1/programs/:id/tax-1099/filing/refresh       send forms still waiting and update statuses from the provider
 *     POST /v1/programs/:id/tax-1099/filing/correct       file a corrected (or void) form for an accepted one
 *     GET  /v1/programs/:id/tax-1099/filing/pdf?filingId= the filed form as a PDF (TIN masked)
 *   Partner (portal session):
 *     GET  /portal/api/tax-1099                           the partner's filed forms and e-delivery consent;
 *                                                         ?filingId= downloads that form's copy (Copy B), with electronic consent
 *     PUT  /portal/api/tax-1099/consent                   { electronic: boolean, disclosureVersion? } (the partner's own sign-in only)
 *
 * Every brand route takes `?timeZone=` (an IANA zone, default America/New_York): payments count toward
 * the tax year by their date in that zone. The console sends the browser's zone; send the same zone
 * to the review, file and correct calls so they agree. The payer details need owner/admin too.
 * Only forms sent in the provider's current mode (sandbox / live) count; live-mode data can't be filed
 * with a sandbox provider, and test-mode data can't be filed with a live one.
 *
 * Full TINs/EINs are decrypted only while a form is sent and never logged, stored in the filing rows,
 * audited or returned (only the last 4 digits). The feature is hidden when no provider is configured.
 */

type Bindings = Tax1099ProviderBindings & { SIGNING_SECRET?: string };

export interface Tax1099FilingRouteHelpers extends Pick<ExtendedRouteHelpers, "initRequest" | "getAuthenticatedActor"> {
  authenticatePortalAffiliate: typeof AuthenticatePortalAffiliate;
  /** Test hook: the provider's HTTP client. */
  fetchImpl?: typeof fetch;
}

const FILER_ROLES = new Set(["owner", "admin"]);
const PROVIDER_CHUNK = 100;
/** A form left "queued" this long without a provider record is treated as failed (safe to file again). */
const STALE_QUEUED_MS = 15 * 60_000;
const REFRESH_MIN_INTERVAL_MS = 60_000;
/**
 * The version of the electronic-delivery disclosure the partner portal shows (IRS Pub. 1179 / Treas.
 * Reg. 31.6051-1(j)). Bump it when that text changes; each consent records the version agreed to.
 */
export const TAX_1099_E_DELIVERY_DISCLOSURE_VERSION = "2026-12-1";

const err = (code: string, message: string, extra: Record<string, unknown> = {}) => ({ error: { code, message, ...extra } });

type ProfileRow = {
  affiliate_id: string;
  display_name: string;
  email: string;
  legal_name: string | null;
  entity_type: string | null;
  llc_tax_classification: string | null;
  tax_form_type: string | null;
  tin_last4: string | null;
  has_tin: number;
  country_code: string | null;
  tax_status: string | null;
  address_line: string | null;
  e_delivery_consent_at: number | null;
  e_delivery_withdrawn_at: number | null;
};

type EditRow = {
  affiliate_id: string;
  legal_name: string | null;
  tin_type: "SSN" | "EIN" | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  box1_override_minor: number | null;
  excluded: number;
  note: string | null;
  updated_at: number;
};

export type FilingRow = {
  id: string;
  org_id: string;
  program_id: string;
  tax_year: number;
  affiliate_id: string;
  env_mode: string;
  provider: string;
  provider_mode: "sandbox" | "live";
  kind: "original" | "correction";
  correction_type: string | null;
  previous_filing_id: string | null;
  idempotency_key: string;
  submission_id: string | null;
  record_id: string | null;
  status: Tax1099FilingStatus;
  status_detail: string | null;
  box1_minor: number;
  box4_minor: number;
  recipient_name: string;
  tin_type: string;
  tin_last4: string;
  address_json: string;
  distribution: "online" | "postal";
  attested_by: string;
  created_at: number;
  updated_at: number;
  transmitted_at: number | null;
  status_checked_at: number | null;
};

type PayerRow = {
  program_id: string;
  org_id: string;
  legal_name: string;
  ein_enc: string | null;
  ein_last4: string | null;
  address1: string;
  address2: string | null;
  city: string;
  state: string;
  zip: string;
  contact_name: string | null;
  phone: string | null;
  email: string | null;
  provider_business_id: string | null;
  updated_at: number;
};

export interface Tax1099ReviewRow {
  affiliateId: string;
  displayName: string;
  email: string;
  legalName: string;
  tinType: "SSN" | "EIN";
  tinMasked: string | null;
  taxFormType: string | null;
  taxStatus: string | null;
  entityType: string | null;
  countryCode: string | null;
  address: UsPostalAddress | null;
  addressSource: "edit" | "w9" | "missing";
  computedBox1UsdMinor: number;
  box1UsdMinor: number;
  box4UsdMinor: number;
  tpsoUsdMinor: number;
  payerWideBox1UsdMinor: number;
  currencies: string[];
  status: Tax1099RecipientStatus;
  reportable: boolean;
  fileable: boolean;
  flags: string[];
  edited: boolean;
  note: string | null;
  electronicDelivery: boolean;
  filing: ReturnType<typeof filingToApi> | null;
  corrections: Array<ReturnType<typeof filingToApi>>;
  /** True when a new original form can be filed (none yet, or the last one was rejected / failed). */
  canFile: boolean;
  /** True when a correction can be filed (the latest form was accepted and none is in progress). */
  canCorrect: boolean;
}

export function filingToApi(f: FilingRow) {
  return {
    id: f.id,
    kind: f.kind,
    correctionType: f.correction_type,
    status: f.status,
    statusDetail: f.status_detail,
    provider: f.provider,
    providerMode: f.provider_mode,
    box1UsdMinor: f.box1_minor,
    box4UsdMinor: f.box4_minor,
    recipientName: f.recipient_name,
    tinMasked: maskTinLast4(f.tin_last4),
    distribution: f.distribution,
    createdAt: f.created_at,
    updatedAt: f.updated_at,
    transmittedAt: f.transmitted_at,
    pdfAvailable: Boolean(f.record_id) && f.status !== "queued" && f.status !== "created" && f.status !== "failed",
  };
}

function maskEin(last4: string | null): string | null {
  return last4 && /^\d{4}$/.test(last4) ? `**-***${last4}` : null;
}

function payerToApi(p: PayerRow | null) {
  if (!p) return null;
  const address = { address1: p.address1, address2: p.address2, city: p.city, state: p.state, zip: p.zip };
  return {
    legalName: p.legal_name,
    einMasked: maskEin(p.ein_last4),
    hasEin: Boolean(p.ein_enc),
    address,
    contactName: p.contact_name,
    phone: p.phone,
    email: p.email,
    complete: Boolean(p.legal_name.trim() && p.ein_enc && isCompleteUsAddress(address)),
    updatedAt: p.updated_at,
  };
}

function hasConsent(p: { e_delivery_consent_at: number | null; e_delivery_withdrawn_at: number | null } | null | undefined): boolean {
  return Boolean(p?.e_delivery_consent_at && (!p.e_delivery_withdrawn_at || p.e_delivery_withdrawn_at < p.e_delivery_consent_at));
}

function newFilingId(): string {
  return `t99_${crypto.randomUUID().replace(/-/g, "")}`;
}

async function inChunks<T>(ids: string[], size: number, fn: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += size) out.push(...(await fn(ids.slice(i, i + size))));
  return out;
}

/**
 * The review list: every partner paid in the year (or with a filed form), their Box 1/Box 4 totals in
 * USD (cash basis, by payment date in the payer's time zone), and whether a 1099-NEC is needed and can
 * be filed. Reads only the TIN's last 4 and whether a full TIN is stored: nothing is decrypted here.
 * Only forms sent with the current provider mode count (`providerMode`): a sandbox form never reached
 * the IRS, so it neither blocks a real filing nor can be corrected once the provider is live.
 */
export async function buildTax1099FilingReview(
  db: D1Database,
  ctx: Pick<TenantContext, "orgId" | "envMode">,
  programId: string,
  taxYear: number,
  timeZone = "America/New_York",
  providerMode: "sandbox" | "live" = "live",
): Promise<{ thresholdUsdMinor: number; rows: Tax1099ReviewRow[] }> {
  const thresholdUsdMinor = get1099NecFilingThresholdUsdMinor(taxYear);
  const { startMs, endMs } = taxYearBoundsMs(taxYear, timeZone);
  const env = ctx.envMode === "test" ? "test" : "live";
  const payments = (
    await db
      .prepare(
        `SELECT pi.affiliate_id, pi.currency,
                CASE WHEN pi.payout_rail IN ('paypal', 'stripe_connect') THEN pi.payout_rail ELSE 'direct' END AS rail,
                SUM(pi.amount_minor) AS amount_minor, SUM(COALESCE(pi.tax_withheld_minor, 0)) AS withheld_minor
         FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id
         WHERE pi.org_id = ? AND pb.program_id = ? AND COALESCE(pb.env_mode, 'live') = ? AND pi.status = 'settled'
           AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?
         GROUP BY pi.affiliate_id, pi.currency, rail`,
      )
      .bind(ctx.orgId, programId, env, startMs, endMs)
      .all<{ affiliate_id: string; currency: string; rail: string; amount_minor: number; withheld_minor: number }>()
  ).results;
  // The threshold is per payee per payer: payments in the workspace's other programs count too.
  const payerWide = (
    await db
      .prepare(
        `SELECT LOWER(a.email) AS payee, pi.currency, SUM(pi.amount_minor) AS amount_minor
         FROM payout_items pi JOIN payout_batches pb ON pb.id = pi.batch_id JOIN affiliates a ON a.id = pi.affiliate_id
         WHERE pi.org_id = ? AND COALESCE(pb.env_mode, 'live') = ? AND pi.status = 'settled'
           AND pi.payout_rail NOT IN ('paypal', 'stripe_connect')
           AND COALESCE(pi.settled_at, pi.created_at) >= ? AND COALESCE(pi.settled_at, pi.created_at) < ?
         GROUP BY LOWER(a.email), pi.currency`,
      )
      .bind(ctx.orgId, env, startMs, endMs)
      .all<{ payee: string; currency: string; amount_minor: number }>()
  ).results;
  const payerWideByEmail = new Map<string, Array<{ currency: string; amountMinor: number; taxWithheldMinor: number; rail: string }>>();
  for (const p of payerWide) {
    const list = payerWideByEmail.get(p.payee) ?? [];
    list.push({ currency: p.currency, amountMinor: p.amount_minor, taxWithheldMinor: 0, rail: "direct" });
    payerWideByEmail.set(p.payee, list);
  }
  const filings = (
    await db
      .prepare(
        "SELECT * FROM tax_1099_filings WHERE org_id = ? AND program_id = ? AND tax_year = ? AND env_mode = ? AND provider_mode = ? ORDER BY created_at ASC, id ASC",
      )
      .bind(ctx.orgId, programId, taxYear, env, providerMode)
      .all<FilingRow>()
  ).results;
  const edits = (
    await db
      .prepare("SELECT * FROM tax_1099_recipient_edits WHERE org_id = ? AND program_id = ? AND tax_year = ?")
      .bind(ctx.orgId, programId, taxYear)
      .all<EditRow>()
  ).results;
  const paymentsByAff = new Map<string, Array<{ currency: string; amountMinor: number; taxWithheldMinor: number; rail: string }>>();
  for (const p of payments) {
    const list = paymentsByAff.get(p.affiliate_id) ?? [];
    list.push({ currency: p.currency, amountMinor: p.amount_minor, taxWithheldMinor: p.withheld_minor, rail: p.rail });
    paymentsByAff.set(p.affiliate_id, list);
  }
  const affIds = [...new Set([...paymentsByAff.keys(), ...filings.map((f) => f.affiliate_id)])];
  const profiles = await inChunks(affIds, 50, async (chunk) =>
    (
      await db
        .prepare(
          `SELECT a.id AS affiliate_id, a.display_name, a.email, tp.legal_name, tp.entity_type, tp.llc_tax_classification, tp.tax_form_type,
                  tp.tin_last4, (tp.tin_encrypted IS NOT NULL AND tp.tin_encrypted != '') AS has_tin, tp.country_code, tp.status AS tax_status,
                  tp.address_line, tp.e_delivery_consent_at, tp.e_delivery_withdrawn_at
           FROM affiliates a LEFT JOIN affiliate_tax_profiles tp ON tp.affiliate_id = a.id
           WHERE a.org_id = ? AND a.program_id = ? AND a.id IN (${chunk.map(() => "?").join(", ")})`,
        )
        .bind(ctx.orgId, programId, ...chunk)
        .all<ProfileRow>()
    ).results,
  );
  const editByAff = new Map(edits.map((e) => [e.affiliate_id, e]));
  const rows: Tax1099ReviewRow[] = profiles.map((p) => {
    const agg = aggregate1099PaymentsUsd(paymentsByAff.get(p.affiliate_id) ?? []);
    const wide = aggregate1099PaymentsUsd(payerWideByEmail.get(String(p.email ?? "").toLowerCase()) ?? []);
    const e = editByAff.get(p.affiliate_id);
    const editAddress =
      e && (e.address1 || e.city || e.state || e.zip)
        ? { address1: e.address1 ?? "", address2: e.address2, city: e.city ?? "", state: (e.state ?? "").toUpperCase(), zip: e.zip ?? "" }
        : null;
    const w9Address = parseUsAddressLine(p.address_line);
    const address = editAddress ?? w9Address;
    const box1 = e?.box1_override_minor != null ? e.box1_override_minor : agg.box1UsdMinor;
    // A corrected amount replaces this program's part only: what the workspace's other programs paid still counts.
    const payerWideBox1 = Math.max(box1, wide.box1UsdMinor - agg.box1UsdMinor + box1);
    const cls = classify1099Recipient({
      box1UsdMinor: box1,
      box4UsdMinor: agg.box4UsdMinor,
      tpsoUsdMinor: agg.tpsoUsdMinor,
      payerWideBox1UsdMinor: payerWideBox1,
      thresholdUsdMinor,
      unconvertibleCurrencies: agg.unconvertibleCurrencies,
      taxFormType: p.tax_form_type,
      taxStatus: p.tax_status,
      countryCode: p.country_code,
      entityType: p.entity_type,
      llcTaxClassification: p.llc_tax_classification,
      hasFullTin: Boolean(p.has_tin),
      addressComplete: isCompleteUsAddress(address),
      excludedByBrand: e?.excluded === 1,
    });
    const mine = filings.filter((f) => f.affiliate_id === p.affiliate_id);
    const originals = mine.filter((f) => f.kind === "original");
    const corrections = mine.filter((f) => f.kind === "correction");
    const latestOriginal = originals[originals.length - 1] ?? null;
    // A correction that failed or was rejected changed nothing at the IRS: it stays in the history
    // but doesn't stop another correction.
    const standing = mine.filter((f) => !(f.kind === "correction" && isRetryable(f)));
    const latestStanding = standing[standing.length - 1] ?? null;
    const originalBlocks = latestOriginal != null && !isRetryable(latestOriginal);
    return {
      affiliateId: p.affiliate_id,
      displayName: p.display_name,
      email: p.email,
      legalName: (e?.legal_name || p.legal_name || p.display_name || "").trim(),
      tinType: e?.tin_type ?? defaultTinType(p.entity_type),
      tinMasked: maskTinLast4(p.tin_last4),
      taxFormType: p.tax_form_type,
      taxStatus: p.tax_status,
      entityType: p.entity_type,
      countryCode: p.country_code,
      address,
      addressSource: editAddress ? "edit" : w9Address ? "w9" : "missing",
      computedBox1UsdMinor: agg.box1UsdMinor,
      box1UsdMinor: box1,
      box4UsdMinor: agg.box4UsdMinor,
      tpsoUsdMinor: agg.tpsoUsdMinor,
      payerWideBox1UsdMinor: payerWideBox1,
      currencies: agg.currencies,
      status: cls.status,
      reportable: cls.reportable,
      fileable: cls.fileable,
      flags: cls.flags,
      edited: Boolean(e),
      note: e?.note ?? null,
      electronicDelivery: hasConsent(p),
      filing: latestOriginal ? filingToApi(latestOriginal) : null,
      corrections: corrections.map(filingToApi),
      canFile: cls.fileable && !originalBlocks,
      canCorrect:
        latestStanding != null &&
        TAX_1099_CORRECTABLE_STATUSES.has(latestStanding.status) &&
        !standing.some((f) => TAX_1099_OPEN_STATUSES.has(f.status) || f.status === "queued"),
    };
  });
  rows.sort((a, b) => Number(b.reportable) - Number(a.reportable) || b.box1UsdMinor - a.box1UsdMinor || a.affiliateId.localeCompare(b.affiliateId));
  return { thresholdUsdMinor, rows };
}

function isRetryable(f: FilingRow, now = Date.now()): boolean {
  if (TAX_1099_RETRYABLE_STATUSES.has(f.status)) return true;
  return f.status === "queued" && !f.record_id && now - f.updated_at > STALE_QUEUED_MS;
}

function summarize(rows: Tax1099ReviewRow[]) {
  const count = (s: Tax1099RecipientStatus) => rows.filter((r) => r.status === s).length;
  return {
    partners: rows.length,
    reportable: rows.filter((r) => r.reportable).length,
    readyToFile: rows.filter((r) => r.canFile).length,
    filed: rows.filter((r) => r.filing && !TAX_1099_RETRYABLE_STATUSES.has(r.filing.status)).length,
    belowThreshold: count("below_threshold"),
    missingW9: count("missing_w9") + count("w9_not_verified") + count("missing_tin") + count("invalid_tin"),
    incompleteAddress: count("incomplete_address"),
    foreign: count("foreign_not_reportable"),
    tpsoOnly: count("tpso_only"),
    exempt: count("exempt_corporation"),
    excluded: count("excluded_by_brand"),
  };
}

function cleanText(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return s ? s.slice(0, max) : null;
}

function parseAddressInput(v: unknown): { ok: true; value: UsPostalAddress } | { ok: false; message: string } {
  const a = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const value = {
    address1: cleanText(a.address1, 120) ?? "",
    address2: cleanText(a.address2, 120),
    city: cleanText(a.city, 60) ?? "",
    state: (cleanText(a.state, 2) ?? "").toUpperCase(),
    zip: cleanText(a.zip, 10) ?? "",
  };
  if (!isCompleteUsAddress(value)) {
    return { ok: false, message: "Send a US address: address1, city, a 2-letter state code (e.g. CA) and a 5-digit ZIP (or ZIP+4)." };
  }
  return { ok: true, value };
}

export function registerTax1099FilingRoutes(app: Hono, helpers: Tax1099FilingRouteHelpers): void {
  const { initRequest, authenticatePortalAffiliate } = helpers;

  const providerFor = (bindings: Bindings) => resolveTax1099Provider(bindings, helpers.fetchImpl);

  const scoped = async (c: Context) => {
    const { ctx, db, bindings, ports, service } = await initRequest(c.req.raw);
    const programId = c.req.param("id")!;
    if (ctx.restrictedProgramId && ctx.restrictedProgramId !== programId) {
      return { error: c.json(err("forbidden_program_scope", `This key or token is limited to program ${ctx.restrictedProgramId}; use that program's id in the path.`), 403) };
    }
    const program = await db.prepare("SELECT id, name FROM programs WHERE id = ? AND org_id = ?").bind(programId, ctx.orgId).first<{ id: string; name: string }>();
    if (!program) return { error: c.json(err("not_found", "No program with this id in this workspace. Get program ids from GET /v1/programs."), 404) };
    return { ctx, db, bindings: bindings as Bindings, ports, service, program };
  };
  type Scoped = Exclude<Awaited<ReturnType<typeof scoped>>, { error: Response }>;

  const planGate = async (c: Context, r: Scoped) => {
    const gate = await r.ports.quota.check(r.ctx, "tax_compliance_export");
    if (gate.allowed) return null;
    return c.json(err("plan_upgrade_required", "1099-NEC filing needs the Growth plan or higher.", { upgradeTier: gate.upgradeTier ?? "pro" }), 403);
  };

  /** Filing needs the owner/admin role (a federal filing is signed for the company) and an explicit attestation. */
  const filerRole = (c: Context, message = "Only a workspace owner or admin can file tax forms.") => {
    const actor: AuthenticatedActor | undefined = helpers.getAuthenticatedActor?.(c.req.raw);
    if (!actor || !FILER_ROLES.has(actor.role)) return { error: c.json(err("forbidden_insufficient_role", message), 403) };
    return { actor };
  };
  const filerCheck = (c: Context, r: Scoped, body: Record<string, unknown>) => {
    const role = filerRole(c);
    if (role.error) return { error: role.error };
    const { actor } = role;
    const a = (body.attestation && typeof body.attestation === "object" ? body.attestation : {}) as Record<string, unknown>;
    const signerName = cleanText(a.signerName, 120);
    const signerTitle = cleanText(a.signerTitle, 120);
    if (a.accepted !== true || !signerName || !signerTitle) {
      return {
        error: c.json(
          err(
            "attestation_required",
            "Confirm `attestation: { accepted: true, signerName, signerTitle }`: you file these forms as the payer, the information is correct to the best of your knowledge, and OpenFiliate only transmits them.",
          ),
          400,
        ),
      };
    }
    return { actor, attestation: { accepted: true, signerName, signerTitle, actorId: r.ctx.actorId ?? actor.actorId, at: Date.now() } };
  };

  const providerCheck = (c: Context, r: Scoped) => {
    const provider = providerFor(r.bindings);
    if (!provider) return { error: c.json(err("tax_filing_unavailable", "1099-NEC e-filing isn't set up on this server. Download the CSV instead."), 404) };
    // Test-mode data never reaches the IRS: test mode files only with a sandbox provider.
    if (r.ctx.envMode === "test" && provider.mode !== "sandbox") {
      return { error: c.json(err("tax_filing_test_mode", "Test mode can't file real tax forms. Switch to live mode to file."), 409) };
    }
    // ...and live-mode data is never "filed" with a sandbox provider: nothing would reach the IRS.
    if (r.ctx.envMode !== "test" && provider.mode === "sandbox") {
      return {
        error: c.json(
          err(
            "tax_filing_sandbox_provider",
            "The e-file provider is in sandbox mode, so these forms would not reach the IRS. Switch to test mode to try a sandbox filing; filing real forms needs the live provider.",
          ),
          409,
        ),
      };
    }
    return { provider };
  };

  const readYear = (c: Context, raw: unknown) => {
    const parsed = parseTaxReportParams(raw === undefined || raw === null ? undefined : String(raw), c.req.query("timeZone"));
    return parsed;
  };

  const loadPayer = (db: D1Database, orgId: string, programId: string) =>
    db.prepare("SELECT * FROM tax_payer_profiles WHERE program_id = ? AND org_id = ?").bind(programId, orgId).first<PayerRow>();

  const decryptPayer = async (r: Scoped, payer: PayerRow | null, signingSecret: string): Promise<Tax1099PayerData | null> => {
    if (!payer || !payer.legal_name.trim()) return null;
    const address = { address1: payer.address1, address2: payer.address2, city: payer.city, state: payer.state, zip: payer.zip };
    if (!isCompleteUsAddress(address)) return null;
    const ein = normalizeUsTin(await decryptField(payer.ein_enc, signingSecret, { orgId: r.ctx.orgId, purpose: "tax_payer_profiles.ein_enc" }));
    if (!ein) return null;
    return {
      legalName: payer.legal_name,
      ein,
      address,
      contactName: payer.contact_name,
      phone: payer.phone,
      email: payer.email,
      providerBusinessId: payer.provider_business_id,
    };
  };

  const loadFilings = (r: Scoped, taxYear: number) =>
    r.db
      .prepare("SELECT * FROM tax_1099_filings WHERE org_id = ? AND program_id = ? AND tax_year = ? AND env_mode = ? ORDER BY created_at ASC, id ASC")
      .bind(r.ctx.orgId, r.program.id, taxYear, r.ctx.envMode === "test" ? "test" : "live")
      .all<FilingRow>()
      .then((x) => x.results);

  const setStatus = async (db: D1Database, f: Pick<FilingRow, "id" | "status">, next: Tax1099FilingStatus, detail: string | null, extra: { transmitted?: boolean } = {}) => {
    const now = Date.now();
    await db
      .prepare(
        "UPDATE tax_1099_filings SET status = ?, status_detail = ?, updated_at = ?, status_checked_at = ?, transmitted_at = CASE WHEN ? = 1 THEN COALESCE(transmitted_at, ?) ELSE transmitted_at END WHERE id = ? AND status = ?",
      )
      .bind(next, detail ? redactTins(detail).slice(0, 500) : null, now, now, extra.transmitted ? 1 : 0, now, f.id, f.status)
      .run();
  };

  /**
   * Sends forms to the provider in two steps, saving the provider's record id between them: a crash
   * after `create` leaves only an unsent draft there; a crash after saving leaves a `created` row
   * that the next refresh transmits. A form is never transmitted twice.
   */
  const sendForms = async (
    r: Scoped,
    provider: Tax1099Provider,
    taxYear: number,
    payer: Tax1099PayerData,
    queued: Array<{ row: Pick<FilingRow, "id" | "status">; form: Tax1099RecipientForm }>,
    correction?: Tax1099Correction,
  ) => {
    const results: Array<{ filingId: string; status: Tax1099FilingStatus; detail: string | null }> = [];
    for (let i = 0; i < queued.length; i += PROVIDER_CHUNK) {
      const chunk = queued.slice(i, i + PROVIDER_CHUNK);
      let created;
      try {
        created = await provider.createReturns(taxYear, payer, chunk.map((q) => q.form), correction);
      } catch (e) {
        const msg = e instanceof Tax1099ProviderError ? e.message : "The e-file provider could not be reached.";
        for (const q of chunk) {
          await setStatus(r.db, q.row, "failed", msg);
          results.push({ filingId: q.row.id, status: "failed", detail: msg });
        }
        continue;
      }
      if (created.businessId && created.businessId !== payer.providerBusinessId) {
        await r.db
          .prepare("UPDATE tax_payer_profiles SET provider_business_id = ? WHERE program_id = ? AND org_id = ?")
          .bind(created.businessId, r.program.id, r.ctx.orgId)
          .run();
        payer.providerBusinessId = created.businessId;
      }
      const toTransmit: Array<{ id: string; recordId: string }> = [];
      for (const q of chunk) {
        const rec = created.records.find((x) => x.sequenceId === q.row.id);
        if (!rec?.recordId || !created.submissionId) {
          const msg = rec?.message ?? "The e-file provider did not accept this form.";
          await setStatus(r.db, q.row, "failed", msg);
          results.push({ filingId: q.row.id, status: "failed", detail: msg });
          continue;
        }
        await r.db
          .prepare("UPDATE tax_1099_filings SET submission_id = ?, record_id = ?, status = 'created', status_detail = NULL, updated_at = ? WHERE id = ? AND status = 'queued'")
          .bind(created.submissionId, rec.recordId, Date.now(), q.row.id)
          .run();
        toTransmit.push({ id: q.row.id, recordId: rec.recordId });
      }
      if (toTransmit.length === 0 || !created.submissionId) continue;
      let statuses: Awaited<ReturnType<Tax1099Provider["transmit"]>> = [];
      let transmitError: string | null = null;
      try {
        statuses = await provider.transmit(created.submissionId, toTransmit.map((t) => t.recordId));
      } catch (e) {
        transmitError = e instanceof Tax1099ProviderError ? e.message : "The e-file provider could not be reached.";
      }
      for (const t of toTransmit) {
        const st = statuses.find((s) => s.recordId === t.recordId);
        if (transmitError || !st) {
          const detail = transmitError ?? "Created at the provider; not sent yet. Refresh to send it.";
          await r.db.prepare("UPDATE tax_1099_filings SET status_detail = ?, updated_at = ? WHERE id = ?").bind(detail, Date.now(), t.id).run();
          results.push({ filingId: t.id, status: "created", detail });
          continue;
        }
        const next = normalizeProviderFilingStatus(st.status, "transmitted");
        await setStatus(r.db, { id: t.id, status: "created" }, next === "created" ? "transmitted" : next, st.message, { transmitted: true });
        results.push({ filingId: t.id, status: next === "created" ? "transmitted" : next, detail: st.message });
      }
    }
    return results;
  };

  /** Builds the provider form for one review row, decrypting the partner's TIN for this call only. */
  const buildForm = async (
    r: Scoped,
    row: Tax1099ReviewRow,
    filingId: string,
    signingSecret: string,
  ): Promise<{ ok: true; form: Tax1099RecipientForm; tinLast4: string } | { ok: false; reason: Tax1099RecipientStatus | "tin_unreadable" }> => {
    const tp = await r.db
      .prepare("SELECT tin_encrypted FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
      .bind(row.affiliateId, r.ctx.orgId)
      .first<{ tin_encrypted: string | null }>();
    const tin = normalizeUsTin(await decryptField(tp?.tin_encrypted, signingSecret, { orgId: r.ctx.orgId, purpose: "affiliate_tax_profiles.tin_encrypted" }));
    if (!tin) return { ok: false, reason: tp?.tin_encrypted ? "tin_unreadable" : "missing_tin" };
    if (!isPlausibleUsTin(tin, row.tinType)) return { ok: false, reason: "invalid_tin" };
    if (!row.address) return { ok: false, reason: "incomplete_address" };
    return {
      ok: true,
      tinLast4: tin.slice(-4),
      form: {
        sequenceId: filingId,
        payeeRef: row.affiliateId,
        tinType: row.tinType,
        tin,
        isBusiness: row.tinType === "EIN",
        name: row.legalName,
        address: row.address,
        email: row.email || null,
        box1UsdMinor: row.box1UsdMinor,
        box4UsdMinor: row.box4UsdMinor,
        distribution: row.electronicDelivery ? "online" : "postal",
      },
    };
  };

  const yearAllowed = (provider: Tax1099Provider, taxYear: number) => provider.mode === "sandbox" || taxYear < new Date().getUTCFullYear();

  // ---------------------------------------------------------------------------------------------
  // Brand routes
  // ---------------------------------------------------------------------------------------------

  app.get("/v1/programs/:id/tax-1099/filing", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const yr = readYear(c, c.req.query("year"));
    if ("error" in yr) return c.json(err("validation_failed", yr.error, { field: yr.field }), 400);
    const provider = providerFor(r.bindings);
    const gate = await r.ports.quota.check(r.ctx, "tax_compliance_export");
    const { thresholdUsdMinor, rows } = await buildTax1099FilingReview(r.db, r.ctx, r.program.id, yr.taxYear, yr.timeZone, provider?.mode ?? "live");
    const price = tax1099FormPriceUsdMinor(r.bindings);
    return c.json({
      data: {
        taxYear: yr.taxYear,
        timeZone: yr.timeZone,
        thresholdUsdMinor,
        dueDate: form1099NecDueDate(yr.taxYear),
        provider: provider
          ? {
              available: true,
              id: provider.id,
              label: provider.label,
              mode: provider.mode,
              testModeBlocked: r.ctx.envMode === "test" && provider.mode !== "sandbox",
              sandboxBlocked: r.ctx.envMode !== "test" && provider.mode === "sandbox",
              yearOpen: yearAllowed(provider, yr.taxYear),
            }
          : { available: false },
        planAllowed: gate.allowed,
        // TODO(owner): decide whether to charge brands per form; until then filing is free and the
        // provider's cost is shown for information only.
        pricing: { perFormUsdMinor: price, chargedUsdMinor: 0, note: "free_during_launch" },
        payer: payerToApi(await loadPayer(r.db, r.ctx.orgId, r.program.id)),
        summary: summarize(rows),
        recipients: rows,
      },
    });
  });

  app.put("/v1/programs/:id/tax-1099/payer", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const blocked = await planGate(c, r);
    if (blocked) return blocked;
    // The payer's EIN and legal name go on every federal form filed: the same roles as filing.
    const role = filerRole(c, "Only a workspace owner or admin can change the payer details.");
    if (role.error) return role.error;
    const secretRes = requireSigningSecret(r.bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json(err(secretRes.code, secretRes.message), secretRes.status);
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const legalName = cleanText(body.legalName, 120);
    if (!legalName || legalName.length < 2) return c.json(err("validation_failed", "Send `legalName`: the payer's legal business name as registered with the IRS.", { field: "legalName" }), 400);
    const addr = parseAddressInput(body.address);
    if (!addr.ok) return c.json(err("validation_failed", addr.message, { field: "address" }), 400);
    const existing = await loadPayer(r.db, r.ctx.orgId, r.program.id);
    let einEnc = existing?.ein_enc ?? null;
    let einLast4 = existing?.ein_last4 ?? null;
    const einChanged = body.ein !== undefined && body.ein !== null && body.ein !== "";
    if (einChanged) {
      const ein = normalizeUsTin(String(body.ein));
      if (!ein || !isPlausibleUsTin(ein, "EIN")) return c.json(err("validation_failed", "Send `ein` as the payer's 9-digit EIN (e.g. 12-3456789).", { field: "ein" }), 400);
      einEnc = await encryptField(ein, secretRes.secret, { orgId: r.ctx.orgId, purpose: "tax_payer_profiles.ein_enc" });
      einLast4 = ein.slice(-4);
    }
    if (!einEnc) return c.json(err("validation_failed", "Send `ein`: the payer's 9-digit EIN.", { field: "ein" }), 400);
    const email = cleanText(body.email, 254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return c.json(err("validation_failed", "`email` must be an email address.", { field: "email" }), 400);
    const phone = cleanText(body.phone, 20);
    if (phone && !/^[\d\s()+.-]{7,20}$/.test(phone)) return c.json(err("validation_failed", "`phone` must be a phone number.", { field: "phone" }), 400);
    const now = Date.now();
    await r.db
      .prepare(
        `INSERT INTO tax_payer_profiles (program_id, org_id, legal_name, ein_enc, ein_last4, address1, address2, city, state, zip, contact_name, phone, email, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET legal_name = excluded.legal_name, ein_enc = excluded.ein_enc, ein_last4 = excluded.ein_last4,
           address1 = excluded.address1, address2 = excluded.address2, city = excluded.city, state = excluded.state, zip = excluded.zip,
           contact_name = excluded.contact_name, phone = excluded.phone, email = excluded.email, updated_by = excluded.updated_by, updated_at = excluded.updated_at,
           provider_business_id = CASE WHEN tax_payer_profiles.ein_last4 IS excluded.ein_last4 THEN tax_payer_profiles.provider_business_id ELSE NULL END
         WHERE tax_payer_profiles.org_id = excluded.org_id`,
      )
      .bind(
        r.program.id,
        r.ctx.orgId,
        legalName,
        einEnc,
        einLast4,
        addr.value.address1,
        addr.value.address2 ?? null,
        addr.value.city,
        addr.value.state,
        addr.value.zip,
        cleanText(body.contactName, 120),
        phone,
        email,
        r.ctx.actorId ?? null,
        now,
      )
      .run();
    await r.service
      .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "tax_payer.updated", "program", r.program.id, {
        einChanged,
        einLast4,
      })
      .catch(() => {});
    return c.json({ data: payerToApi(await loadPayer(r.db, r.ctx.orgId, r.program.id)) });
  });

  app.put("/v1/programs/:id/tax-1099/filing/recipients", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const blocked = await planGate(c, r);
    if (blocked) return blocked;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const yr = readYear(c, body.year);
    if ("error" in yr) return c.json(err("validation_failed", yr.error, { field: "year" }), 400);
    const affiliateId = cleanText(body.affiliateId, 80);
    const aff = affiliateId
      ? await r.db.prepare("SELECT id FROM affiliates WHERE id = ? AND org_id = ? AND program_id = ?").bind(affiliateId, r.ctx.orgId, r.program.id).first<{ id: string }>()
      : null;
    if (!aff) return c.json(err("not_found", "No partner with this `affiliateId` in this program."), 404);
    if (body.tin !== undefined || body.fullTin !== undefined) {
      return c.json(err("validation_failed", "The TIN can't be edited here: ask the partner to sign a new W-9 in their portal.", { field: "tin" }), 400);
    }
    const tinType = body.tinType === undefined || body.tinType === null ? null : String(body.tinType).toUpperCase();
    if (tinType !== null && tinType !== "SSN" && tinType !== "EIN") return c.json(err("validation_failed", "`tinType` must be SSN or EIN.", { field: "tinType" }), 400);
    let address: UsPostalAddress | null = null;
    if (body.address !== undefined && body.address !== null) {
      const a = parseAddressInput(body.address);
      if (!a.ok) return c.json(err("validation_failed", a.message, { field: "address" }), 400);
      address = a.value;
    }
    let box1: number | null = null;
    if (body.box1UsdMinor !== undefined && body.box1UsdMinor !== null) {
      const n = Number(body.box1UsdMinor);
      if (!Number.isSafeInteger(n) || n < 0 || n > 100_000_000_00) return c.json(err("validation_failed", "`box1UsdMinor` must be a whole number of US cents (e.g. 250000 for $2,500.00), or null to use the computed total.", { field: "box1UsdMinor" }), 400);
      box1 = n;
    }
    if (body.excluded !== undefined && typeof body.excluded !== "boolean") return c.json(err("validation_failed", "`excluded` must be true or false.", { field: "excluded" }), 400);
    const legalName = cleanText(body.legalName, 120);
    const note = cleanText(body.note, 500);
    await r.db
      .prepare(
        `INSERT INTO tax_1099_recipient_edits (org_id, program_id, tax_year, affiliate_id, legal_name, tin_type, address1, address2, city, state, zip, box1_override_minor, excluded, note, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id, tax_year, affiliate_id) DO UPDATE SET legal_name = excluded.legal_name, tin_type = excluded.tin_type,
           address1 = excluded.address1, address2 = excluded.address2, city = excluded.city, state = excluded.state, zip = excluded.zip,
           box1_override_minor = excluded.box1_override_minor, excluded = excluded.excluded, note = excluded.note,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at
         WHERE tax_1099_recipient_edits.org_id = excluded.org_id`,
      )
      .bind(
        r.ctx.orgId,
        r.program.id,
        yr.taxYear,
        aff.id,
        legalName,
        tinType,
        address?.address1 ?? null,
        address?.address2 ?? null,
        address?.city ?? null,
        address?.state ?? null,
        address?.zip ?? null,
        box1,
        body.excluded === true ? 1 : 0,
        note,
        r.ctx.actorId ?? null,
        Date.now(),
      )
      .run();
    await r.service
      .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "tax_1099.recipient_edited", "affiliate", aff.id, {
        taxYear: yr.taxYear,
        fields: Object.keys(body).filter((k) => !["year", "affiliateId"].includes(k)),
        box1UsdMinor: box1,
        excluded: body.excluded === true,
      })
      .catch(() => {});
    const { rows } = await buildTax1099FilingReview(r.db, r.ctx, r.program.id, yr.taxYear, yr.timeZone, providerFor(r.bindings)?.mode ?? "live");
    return c.json({ data: rows.find((x) => x.affiliateId === aff.id) ?? null });
  });

  app.post("/v1/programs/:id/tax-1099/file", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const blocked = await planGate(c, r);
    if (blocked) return blocked;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const yr = readYear(c, body.year);
    if ("error" in yr) return c.json(err("validation_failed", yr.error, { field: "year" }), 400);
    const dryRun = body.dryRun === true;
    const pc = providerCheck(c, r);
    if ("error" in pc) return pc.error;
    const { provider } = pc;
    if (!yearAllowed(provider, yr.taxYear)) {
      return c.json(err("tax_year_open", `Tax year ${yr.taxYear} isn't over yet: file its 1099-NEC forms from January ${yr.taxYear + 1}.`), 409);
    }
    const onlyIds = Array.isArray(body.affiliateIds) ? new Set(body.affiliateIds.map((x) => String(x))) : null;
    const { rows } = await buildTax1099FilingReview(r.db, r.ctx, r.program.id, yr.taxYear, yr.timeZone, provider.mode);
    const candidates = rows.filter((x) => x.canFile && (!onlyIds || onlyIds.has(x.affiliateId)));
    const notReady = rows
      .filter((x) => (!onlyIds || onlyIds.has(x.affiliateId)) && x.reportable && !x.canFile)
      .map((x) => ({ affiliateId: x.affiliateId, reason: x.filing && !TAX_1099_RETRYABLE_STATUSES.has(x.filing.status) ? "already_filed" : x.status }));
    if (dryRun) {
      return c.json({
        data: {
          dryRun: true,
          provider: { id: provider.id, mode: provider.mode },
          wouldFile: candidates.map((x) => ({ affiliateId: x.affiliateId, legalName: x.legalName, tinMasked: x.tinMasked, box1UsdMinor: x.box1UsdMinor, box4UsdMinor: x.box4UsdMinor, distribution: x.electronicDelivery ? "online" : "postal" })),
          skipped: notReady,
          pricing: { perFormUsdMinor: tax1099FormPriceUsdMinor(r.bindings), chargedUsdMinor: 0 },
        },
      });
    }
    const filer = filerCheck(c, r, body);
    if ("error" in filer) return filer.error;
    if (candidates.length === 0) return c.json(err("nothing_to_file", "No partner is ready to file. Fix the flagged partners (W-9, address) first.", { skipped: notReady }), 409);
    const secretRes = requireSigningSecret(r.bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json(err(secretRes.code, secretRes.message), secretRes.status);
    const payer = await decryptPayer(r, await loadPayer(r.db, r.ctx.orgId, r.program.id), secretRes.secret);
    if (!payer) return c.json(err("payer_incomplete", "Add the payer's legal name, EIN and US address first (PUT /v1/programs/{id}/tax-1099/payer)."), 409);

    const env = r.ctx.envMode === "test" ? "test" : "live";
    const existing = await loadFilings(r, yr.taxYear);
    const now = Date.now();
    const queued: Array<{ row: Pick<FilingRow, "id" | "status">; form: Tax1099RecipientForm }> = [];
    const skipped = [...notReady] as Array<{ affiliateId: string; reason: string }>;
    for (const row of candidates) {
      // Every earlier attempt counts toward the idempotency key (in any provider mode), so a key is never reused.
      const prior = existing.filter((f) => f.affiliate_id === row.affiliateId && f.kind === "original");
      // A stale queued row with no provider record is closed first (compare-and-set) so it can be retried.
      for (const p of prior) {
        if (p.status === "queued" && isRetryable(p, now)) {
          await setStatus(r.db, p, "failed", "No answer from the e-file provider; filed again.");
        }
      }
      const id = newFilingId();
      const built = await buildForm(r, row, id, secretRes.secret);
      if (!built.ok) {
        skipped.push({ affiliateId: row.affiliateId, reason: built.reason });
        continue;
      }
      const key = tax1099FilingKey({ programId: r.program.id, taxYear: yr.taxYear, affiliateId: row.affiliateId, envMode: env, kind: "original", attempt: prior.length });
      const ins = await r.db
        .prepare(
          `INSERT OR IGNORE INTO tax_1099_filings (id, org_id, program_id, tax_year, affiliate_id, env_mode, provider, provider_mode, kind, idempotency_key, status,
             box1_minor, box4_minor, recipient_name, tin_type, tin_last4, address_json, distribution, attested_by, attestation_json, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'original', ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id,
          r.ctx.orgId,
          r.program.id,
          yr.taxYear,
          row.affiliateId,
          env,
          provider.id,
          provider.mode,
          key,
          row.box1UsdMinor,
          row.box4UsdMinor,
          row.legalName,
          row.tinType,
          built.tinLast4,
          JSON.stringify(row.address),
          built.form.distribution,
          filer.attestation.actorId,
          JSON.stringify(filer.attestation),
          now,
          now,
        )
        .run();
      if ((ins.meta?.changes ?? 0) === 0) {
        skipped.push({ affiliateId: row.affiliateId, reason: "in_progress" });
        continue;
      }
      queued.push({ row: { id, status: "queued" }, form: built.form });
    }
    const results = queued.length ? await sendForms(r, provider, yr.taxYear, payer, queued) : [];
    await r.service
      .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "tax_1099.filed", "program", r.program.id, {
        taxYear: yr.taxYear,
        provider: provider.id,
        providerMode: provider.mode,
        filingIds: results.map((x) => x.filingId),
        failed: results.filter((x) => x.status === "failed").length,
        skipped: skipped.length,
        attestation: { signerName: filer.attestation.signerName, signerTitle: filer.attestation.signerTitle },
      })
      .catch(() => {});
    const byId = new Map(queued.map((q) => [q.row.id, q.form.payeeRef]));
    return c.json(
      {
        data: {
          provider: { id: provider.id, mode: provider.mode },
          filed: results.map((x) => ({ filingId: x.filingId, affiliateId: byId.get(x.filingId), status: x.status, detail: x.detail })),
          skipped,
        },
      },
      results.length > 0 ? 201 : 200,
    );
  });

  app.post("/v1/programs/:id/tax-1099/filing/refresh", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const yr = readYear(c, body.year);
    if ("error" in yr) return c.json(err("validation_failed", yr.error, { field: "year" }), 400);
    const provider = providerFor(r.bindings);
    if (!provider) return c.json(err("tax_filing_unavailable", "1099-NEC e-filing isn't set up on this server."), 404);
    const now = Date.now();
    const open = (await loadFilings(r, yr.taxYear)).filter(
      (f) => f.submission_id && f.record_id && f.provider === provider.id && f.provider_mode === provider.mode && TAX_1099_OPEN_STATUSES.has(f.status) && (body.force === true || !f.status_checked_at || now - f.status_checked_at > REFRESH_MIN_INTERVAL_MS),
    );
    const bySubmission = new Map<string, FilingRow[]>();
    for (const f of open) bySubmission.set(f.submission_id!, [...(bySubmission.get(f.submission_id!) ?? []), f]);
    let updated = 0;
    let failedCalls = 0;
    for (const [submissionId, list] of bySubmission) {
      const unsent = list.filter((f) => f.status === "created");
      const sent = list.filter((f) => f.status !== "created");
      try {
        if (unsent.length) {
          // Created before, not marked sent (the send call failed, or its reply was lost). Ask the
          // provider first: a form it already transmitted only gets its status updated, never sent twice.
          const known = await provider.getStatus(submissionId, unsent.map((f) => f.record_id!));
          const toSend: FilingRow[] = [];
          for (const f of unsent) {
            const s = known.find((x) => x.recordId === f.record_id);
            const next = normalizeProviderFilingStatus(s?.status, "created");
            if (!s || next === "created") {
              toSend.push(f);
              continue;
            }
            await setStatus(r.db, f, next, s.message, { transmitted: true });
            updated++;
          }
          // The attestation given when the form was created covers sending it now.
          const st = toSend.length ? await provider.transmit(submissionId, toSend.map((f) => f.record_id!)) : [];
          for (const f of toSend) {
            const s = st.find((x) => x.recordId === f.record_id);
            if (!s) continue;
            const next = normalizeProviderFilingStatus(s.status, "transmitted");
            await setStatus(r.db, f, next === "created" ? "transmitted" : next, s.message, { transmitted: true });
            updated++;
          }
        }
        if (sent.length) {
          const st = await provider.getStatus(submissionId, sent.map((f) => f.record_id!));
          for (const f of sent) {
            const s = st.find((x) => x.recordId === f.record_id);
            const next = normalizeProviderFilingStatus(s?.status, f.status);
            if (s && (next !== f.status || (s.message ?? null) !== f.status_detail)) {
              await setStatus(r.db, f, next, s.message);
              updated++;
            } else {
              await r.db.prepare("UPDATE tax_1099_filings SET status_checked_at = ? WHERE id = ?").bind(now, f.id).run();
            }
          }
        }
      } catch {
        failedCalls++;
      }
    }
    return c.json({ data: { checked: open.length, updated, providerErrors: failedCalls } });
  });

  app.post("/v1/programs/:id/tax-1099/filing/correct", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const blocked = await planGate(c, r);
    if (blocked) return blocked;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const yr = readYear(c, body.year);
    if ("error" in yr) return c.json(err("validation_failed", yr.error, { field: "year" }), 400);
    const typeMap: Record<string, Tax1099Correction["type"]> = { amount: "AMOUNT", recipient: "RECIPIENT_AMOUNT", address: "ADDRESS_ONLY", void: "VOID" };
    const correctionType = typeMap[String(body.correctionType ?? "")];
    if (!correctionType) return c.json(err("validation_failed", "`correctionType` must be amount, recipient, address or void.", { field: "correctionType" }), 400);
    const pc = providerCheck(c, r);
    if ("error" in pc) return pc.error;
    const filer = filerCheck(c, r, body);
    if ("error" in filer) return filer.error;
    const affiliateId = cleanText(body.affiliateId, 80) ?? "";
    const { rows } = await buildTax1099FilingReview(r.db, r.ctx, r.program.id, yr.taxYear, yr.timeZone, pc.provider.mode);
    const row = rows.find((x) => x.affiliateId === affiliateId);
    if (!row) return c.json(err("not_found", "No 1099-NEC was filed for this partner and year."), 404);
    if (!row.canCorrect) return c.json(err("correction_not_allowed", "A correction can be filed once the IRS accepted the last form for this partner, and only one at a time."), 409);
    // All attempts count toward the idempotency key; only this provider mode's forms can be corrected.
    const mine = (await loadFilings(r, yr.taxYear)).filter((f) => f.affiliate_id === affiliateId);
    // A correction stuck "queued" with no provider record is closed first (compare-and-set) so it can be retried.
    for (const f of mine) {
      if (f.kind === "correction" && f.status === "queued" && isRetryable(f)) {
        await setStatus(r.db, f, "failed", "No answer from the e-file provider; filed again.");
      }
    }
    const previous = [...mine].reverse().find((f) => TAX_1099_CORRECTABLE_STATUSES.has(f.status) && f.record_id && f.provider === pc.provider.id && f.provider_mode === pc.provider.mode);
    if (!previous) return c.json(err("correction_not_allowed", "The accepted form was filed with another provider: correct it there."), 409);
    const secretRes = requireSigningSecret(r.bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return c.json(err(secretRes.code, secretRes.message), secretRes.status);
    const payer = await decryptPayer(r, await loadPayer(r.db, r.ctx.orgId, r.program.id), secretRes.secret);
    if (!payer) return c.json(err("payer_incomplete", "Add the payer's legal name, EIN and US address first."), 409);
    const id = newFilingId();
    const built = await buildForm(r, row, id, secretRes.secret);
    if (!built.ok) return c.json(err("recipient_incomplete", `This partner's form can't be built (${built.reason}).`), 409);
    const env = r.ctx.envMode === "test" ? "test" : "live";
    const key = tax1099FilingKey({ programId: r.program.id, taxYear: yr.taxYear, affiliateId, envMode: env, kind: "correction", attempt: mine.filter((f) => f.kind === "correction").length });
    const now = Date.now();
    const box1 = correctionType === "VOID" ? 0 : row.box1UsdMinor;
    const box4 = correctionType === "VOID" ? 0 : row.box4UsdMinor;
    const ins = await r.db
      .prepare(
        `INSERT OR IGNORE INTO tax_1099_filings (id, org_id, program_id, tax_year, affiliate_id, env_mode, provider, provider_mode, kind, correction_type, previous_filing_id, idempotency_key, status,
           box1_minor, box4_minor, recipient_name, tin_type, tin_last4, address_json, distribution, attested_by, attestation_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'correction', ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        r.ctx.orgId,
        r.program.id,
        yr.taxYear,
        affiliateId,
        env,
        pc.provider.id,
        pc.provider.mode,
        String(body.correctionType),
        previous.id,
        key,
        box1,
        box4,
        row.legalName,
        row.tinType,
        built.tinLast4,
        JSON.stringify(row.address),
        built.form.distribution,
        filer.attestation.actorId,
        JSON.stringify(filer.attestation),
        now,
        now,
      )
      .run();
    if ((ins.meta?.changes ?? 0) === 0) return c.json(err("correction_in_progress", "A correction for this partner is already being sent."), 409);
    const [result] = await sendForms(r, pc.provider, yr.taxYear, payer, [{ row: { id, status: "queued" }, form: { ...built.form, box1UsdMinor: box1, box4UsdMinor: box4 } }], {
      previousRecordId: previous.record_id!,
      type: correctionType,
    });
    await r.service
      .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "tax_1099.corrected", "affiliate", affiliateId, {
        taxYear: yr.taxYear,
        filingId: id,
        previousFilingId: previous.id,
        correctionType: String(body.correctionType),
        status: result?.status ?? null,
        attestation: { signerName: filer.attestation.signerName, signerTitle: filer.attestation.signerTitle },
      })
      .catch(() => {});
    return c.json({ data: { filingId: id, previousFilingId: previous.id, status: result?.status ?? "queued", detail: result?.detail ?? null } }, 201);
  });

  app.get("/v1/programs/:id/tax-1099/filing/pdf", async (c) => {
    const r = await scoped(c);
    if ("error" in r) return r.error;
    const filingId = c.req.query("filingId") ?? "";
    const copy = c.req.query("copy") === "recipient" ? "recipient" : "payer";
    const f = await r.db
      .prepare("SELECT * FROM tax_1099_filings WHERE id = ? AND org_id = ? AND program_id = ?")
      .bind(filingId, r.ctx.orgId, r.program.id)
      .first<FilingRow>();
    if (!f) return c.json(err("not_found", "No filed form with this `filingId` in this program."), 404);
    return pdfResponse(c, f, copy, providerFor(r.bindings), async () => {
      await r.service
        .writeAuditLog(r.db, r.ctx.orgId, r.ctx.actorType ?? "merchant_user", r.ctx.actorId ?? "console", "tax_1099.pdf_downloaded", "affiliate", f.affiliate_id, { filingId: f.id, copy })
        .catch(() => {});
    });
  });

  // ---------------------------------------------------------------------------------------------
  // Partner portal
  // ---------------------------------------------------------------------------------------------

  const portal = async (c: Context, opts?: { allowPausedRead?: boolean }) => {
    const { db, bindings, service } = await initRequest(c.req.raw);
    const secretRes = requireSigningSecret(bindings.SIGNING_SECRET, c.req.raw);
    if (!secretRes.ok) return { error: c.json(err(secretRes.code, secretRes.message), secretRes.status) };
    const auth = await authenticatePortalAffiliate(c, db, secretRes.secret, opts);
    if (!auth.ok) return { error: c.json(err(auth.code, auth.message), auth.status) };
    return { db, bindings: bindings as Bindings, service, claims: auth.claims, affiliate: auth.affiliate };
  };

  const PARTNER_VISIBLE = ["transmitted", "sent_to_agency", "accepted", "accepted_with_errors"];
  /** Partners see only forms sent in the server's current provider mode (never sandbox forms once live). */
  const partnerProviderMode = (bindings: Bindings) => providerFor(bindings)?.mode ?? "live";

  // `?filingId=` downloads that form's partner copy (Copy B) as a PDF; without it, the list.
  app.get("/portal/api/tax-1099", async (c) => {
    const p = await portal(c, { allowPausedRead: true });
    if ("error" in p) return p.error;
    const filingId = c.req.query("filingId");
    if (filingId !== undefined) {
      const f = await p.db
        .prepare("SELECT * FROM tax_1099_filings WHERE id = ? AND affiliate_id = ? AND org_id = ?")
        .bind(filingId, p.claims.sub, p.claims.orgId)
        .first<FilingRow>();
      if (!f || !PARTNER_VISIBLE.includes(f.status) || f.provider_mode !== partnerProviderMode(p.bindings)) {
        return c.json(err("not_found", "No filed 1099-NEC with this id."), 404);
      }
      const consentRow = await p.db
        .prepare("SELECT e_delivery_consent_at, e_delivery_withdrawn_at FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
        .bind(p.claims.sub, p.claims.orgId)
        .first<{ e_delivery_consent_at: number | null; e_delivery_withdrawn_at: number | null }>();
      if (!hasConsent(consentRow)) {
        return c.json(err("e_delivery_consent_required", "Agree to get your 1099-NEC electronically to download it here. Otherwise it's mailed to you."), 403);
      }
      return pdfResponse(c, f, "recipient", providerFor(p.bindings));
    }
    const tp = await p.db
      .prepare("SELECT tax_form_type, e_delivery_consent_at, e_delivery_withdrawn_at FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
      .bind(p.claims.sub, p.claims.orgId)
      .first<{ tax_form_type: string; e_delivery_consent_at: number | null; e_delivery_withdrawn_at: number | null }>();
    const forms = (
      await p.db
        .prepare(
          `SELECT * FROM tax_1099_filings WHERE affiliate_id = ? AND org_id = ? AND provider_mode = ? AND status IN (${PARTNER_VISIBLE.map(() => "?").join(", ")}) ORDER BY tax_year DESC, created_at DESC LIMIT 50`,
        )
        .bind(p.claims.sub, p.claims.orgId, partnerProviderMode(p.bindings), ...PARTNER_VISIBLE)
        .all<FilingRow>()
    ).results;
    const consent = hasConsent(tp);
    return c.json({
      data: {
        eligible: tp?.tax_form_type === "W9",
        electronicConsent: consent,
        consentedAt: consent ? tp!.e_delivery_consent_at : null,
        disclosureVersion: TAX_1099_E_DELIVERY_DISCLOSURE_VERSION,
        forms: forms.map((f) => ({ ...filingToApi(f), taxYear: f.tax_year, pdfAvailable: consent && filingToApi(f).pdfAvailable })),
      },
    });
  });

  /**
   * Consent to electronic delivery is the partner's own legal choice: only a session the partner signed
   * in to themselves may give or withdraw it (not the brand's single sign-on, a "view as" preview, a
   * connected app or a team member). A partner who left the program, or was paused, may still change it:
   * their form for money already earned still comes. Each change is kept (with the disclosure shown).
   */
  app.put("/portal/api/tax-1099/consent", async (c) => {
    const p = await portal(c, { allowPausedRead: true });
    if ("error" in p) return p.error;
    const ownerProblem = portalSessionOwnerProblem(p.claims, p.affiliate);
    if (ownerProblem) return c.json(err(ownerProblem.code, ownerProblem.message), 403);
    const body = (await c.req.json().catch(() => ({}))) as { electronic?: unknown; disclosureVersion?: unknown };
    if (typeof body.electronic !== "boolean") return c.json(err("validation_failed", "Send `electronic: true` to get your 1099-NEC electronically, or false to get it by mail.", { field: "electronic" }), 400);
    if (body.electronic && body.disclosureVersion !== undefined && body.disclosureVersion !== TAX_1099_E_DELIVERY_DISCLOSURE_VERSION) {
      return c.json(err("disclosure_outdated", "The electronic delivery terms changed. Reload the page, read them and agree again.", { disclosureVersion: TAX_1099_E_DELIVERY_DISCLOSURE_VERSION }), 409);
    }
    const tp = await p.db
      .prepare("SELECT tax_form_type FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
      .bind(p.claims.sub, p.claims.orgId)
      .first<{ tax_form_type: string }>();
    if (tp?.tax_form_type !== "W9") return c.json(err("w9_required", "Sign your W-9 first: only US partners get a 1099-NEC."), 409);
    const now = Date.now();
    const action = body.electronic ? "consented" : "withdrawn";
    // The other timestamp is kept (a re-consent doesn't erase the withdrawal); the later one wins.
    await p.db.batch([
      p.db
        .prepare(
          body.electronic
            ? "UPDATE affiliate_tax_profiles SET e_delivery_consent_at = MAX(?, COALESCE(e_delivery_withdrawn_at, 0) + 1) WHERE affiliate_id = ? AND org_id = ?"
            : "UPDATE affiliate_tax_profiles SET e_delivery_withdrawn_at = MAX(?, COALESCE(e_delivery_consent_at, 0)) WHERE affiliate_id = ? AND org_id = ?",
        )
        .bind(now, p.claims.sub, p.claims.orgId),
      p.db
        .prepare(
          `INSERT INTO tax_1099_e_delivery_consents (id, org_id, program_id, affiliate_id, action, disclosure_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(`t99c_${crypto.randomUUID().replace(/-/g, "")}`, p.claims.orgId, p.affiliate.program_id, p.claims.sub, action, TAX_1099_E_DELIVERY_DISCLOSURE_VERSION, now),
    ]);
    await p.service
      .writeAuditLog(p.db, p.claims.orgId, "affiliate", p.claims.sub, body.electronic ? "creator.tax_1099_e_delivery_consented" : "creator.tax_1099_e_delivery_withdrawn", "affiliate", p.claims.sub, {
        disclosureVersion: TAX_1099_E_DELIVERY_DISCLOSURE_VERSION,
      })
      .catch(() => {});
    const saved = await p.db
      .prepare("SELECT e_delivery_consent_at FROM affiliate_tax_profiles WHERE affiliate_id = ? AND org_id = ?")
      .bind(p.claims.sub, p.claims.orgId)
      .first<{ e_delivery_consent_at: number | null }>();
    return c.json({
      data: {
        electronicConsent: body.electronic,
        consentedAt: body.electronic ? (saved?.e_delivery_consent_at ?? now) : null,
        disclosureVersion: TAX_1099_E_DELIVERY_DISCLOSURE_VERSION,
      },
    });
  });

}

async function pdfResponse(c: Context, f: FilingRow, copy: "payer" | "recipient", provider: Tax1099Provider | null, onServed?: () => Promise<void>) {
  if (!f.record_id || f.status === "queued" || f.status === "created" || f.status === "failed") {
    return c.json(err("pdf_not_ready", "This form hasn't been sent yet, so there's no PDF."), 409);
  }
  if (!provider || provider.id !== f.provider || provider.mode !== f.provider_mode) {
    return c.json(err("tax_filing_unavailable", "The e-file provider this form was sent with isn't available on this server."), 404);
  }
  let out;
  try {
    out = await provider.getPdf(f.record_id, copy);
  } catch (e) {
    return c.json(err("provider_error", e instanceof Tax1099ProviderError ? e.message : "The e-file provider could not be reached."), 502);
  }
  if (!out.ok) return c.json(err("pdf_not_ready", "The PDF isn't ready at the provider yet. Try again in a few minutes."), 409);
  await onServed?.();
  return new Response(out.pdf, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="1099-nec-${f.tax_year}-${copy === "recipient" ? "copy-b" : "copy-c"}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}

