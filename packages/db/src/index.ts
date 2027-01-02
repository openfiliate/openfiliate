import { decryptFieldDetailed, isEncryptedV2, summarizePayoutDestination, nullIfMissingSchema } from "@openfiliate/core";
import { DATA_PLANE_DDL_STATEMENTS, applyDataPlaneSchema } from "./schema.js";
export { DATA_PLANE_LOOKUP_INDEXES, applyIndexStatements, schemaIsCurrent, schemaVersion } from "./schema.js";
export * from "./types.js";
export { couponRewardPayload } from "./coupon-reward.js";
export { loadFxRates, refreshFxRates } from "./fx-rates.js";
export { ledgerIntent, postLedgerIntent, postLedgerIntentOrLater, recordLedgerIntent, resumeLedgerIntents, type LedgerIntent, type LedgerPoster } from "./ledger-intents.js";
export { couponCodeInOtherProgram, generatedCouponCode, otherProgramCodeMessage, type CouponCodeScope } from "./coupon-codes.js";
export { pickProgram, programForSite, programPickProblem, siteHost, type PickedProgram, type ProgramPick } from "./program-pick.js";
export { PARTNER_COMMISSION_TOTAL_SQL, partnerCommissionTotal } from "./partner-commission-total.js";
export {
  SHARE_SLUG_SQL,
  insertDefaultReferralLink,
  isReservedPartnerHandle,
  isShortSlugUnavailable,
  partnerDefaultSlug,
  pickAvailableShortSlug,
  partnerLinker,
  SHORT_LINK_ON_SQL,
  SHORT_LINKS_OFF,
  shortLinksOff,
} from "./short-slugs.js";
export { DATA_PLANE_DDL_STATEMENTS, applyDataPlaneSchema };

export type D1Queryable = Pick<D1Database, "prepare" | "batch">;

/** Payout batches whose single item is locked in the ledger under its withdrawal request. */
export const REQUEST_BACKED_PAYOUT_BATCH_CREATORS = ["slack_bot"] as const;

/**
 * The ledger reference a payout item's lock was posted under, which its settle / unlock must use so
 * the ledger's one-close-per-lock guard holds. A withdrawal approved from Slack is locked under the
 * request (`payout_request/<request id>`, so a re-approval can find and release an earlier lock);
 * every other item under `payout_item/<item id>`. A failed lookup throws: posting under the wrong
 * reference would let the same lock be closed twice.
 */
export async function resolvePayoutItemLedgerReference(
  db: Pick<D1Database, "prepare">,
  orgId: string,
  itemId: string,
): Promise<{ referenceType: "payout_request" | "payout_item"; referenceId: string }> {
  const row = await db
    .prepare(
      `SELECT pr.id FROM payout_requests pr
       JOIN payout_items pi ON pi.id = pr.payout_item_id AND pi.org_id = pr.org_id
       JOIN payout_batches pb ON pb.id = pi.batch_id AND pb.org_id = pi.org_id
       WHERE pi.id = ? AND pi.org_id = ? AND pb.created_by_user_id IN (${REQUEST_BACKED_PAYOUT_BATCH_CREATORS.map(() => "?").join(", ")})
       LIMIT 1`,
    )
    .bind(itemId, orgId, ...REQUEST_BACKED_PAYOUT_BATCH_CREATORS)
    .first<{ id: string }>();
  return row ? { referenceType: "payout_request", referenceId: row.id } : { referenceType: "payout_item", referenceId: itemId };
}

/**
 * Acquires a D1 read-replication-aware session when `withSession` is supported by the runtime.
 * Falls back cleanly to the raw D1Database in older local mocks.
 */
export function openReadSession(
  db: D1Database,
  bookmark?: string | null,
): { queryable: D1Queryable; getBookmark: () => string | null } {
  const withSessionFn = (db as D1Database & {
    withSession?: (constraint?: string) => D1DatabaseSession;
  }).withSession;

  if (typeof withSessionFn === "function") {
    const session = withSessionFn.call(db, bookmark || "first-unconstrained");
    return {
      queryable: session,
      getBookmark: () => session.getBookmark() ?? null,
    };
  }
  return {
    queryable: db,
    getBookmark: () => null,
  };
}

function mintCryptographicHexToken(prefix = ""): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return prefix ? `${prefix}${hex}` : hex;
}

const SENSITIVE_SECRET_COLUMNS = new Set<string>([
  "signing_secret_enc",
  "previous_signing_secret_enc",
  "credentials_enc",
  "payout_details_encrypted",
  "tin_encrypted",
  "password_hash",
  "stripe_secret_key_enc",
  "wise_api_token_enc",
  "paypal_client_secret_enc",
  "stripe_webhook_secret_enc",
  "wise_webhook_secret_enc",
  "paypal_webhook_secret_enc",
  "usdc_api_key_enc",
]);

function redactTriggerActionConfigJson(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return rawJson;
    const copy: Record<string, unknown> = { ...parsed };
    if (copy.signingSecret !== undefined && copy.signingSecret !== null && copy.signingSecret !== "") {
      copy.signingSecret = "[REDACTED]";
    }
    if (copy.signingSecretEnc !== undefined && copy.signingSecretEnc !== null && copy.signingSecretEnc !== "") {
      copy.signingSecretEnc = "[REDACTED]";
    }
    if (copy.slackWebhookUrl !== undefined && copy.slackWebhookUrl !== null && copy.slackWebhookUrl !== "") {
      copy.slackWebhookUrl = "[REDACTED]";
    }
    if (typeof copy.webhookUrl === "string" && copy.webhookUrl.trim() !== "") {
      copy.webhookUrl = "[REDACTED]";
    }
    return JSON.stringify(copy);
  } catch {
    return rawJson;
  }
}

export interface ImportOrgDataBundleOptions {
  stripCreatorPassportIds?: boolean;
  /**
   * This deployment's signing secret (the data-encryption handle). An imported `*_enc` /
   * `*_encrypted` value is kept only when it is a v2 ciphertext that opens for the target org and
   * that column; anything else (plaintext, v1, another org's or deployment's ciphertext) is dropped.
   * Without it every imported encrypted value is dropped.
   */
  signingSecret?: string;
}

const ENCRYPTED_COLUMN_NAME = /_enc$|_encrypted$/;
/** NOT NULL encrypted columns: a dropped value becomes the "nothing stored" marker the app already handles. */
const DROPPED_SECRET_PLACEHOLDER: Record<string, string> = {
  "webhook_endpoints.signing_secret_enc": "[REDACTED]",
  "billing_connectors.credentials_enc": "{}",
};

async function importedCiphertextIsValid(value: unknown, table: string, column: string, targetOrgId: string, signingSecret: string | undefined): Promise<boolean> {
  if (typeof value !== "string" || !isEncryptedV2(value) || !signingSecret) return false;
  const out = await decryptFieldDetailed(value, signingSecret, { orgId: targetOrgId, purpose: `${table}.${column}` });
  return out.status === "current" || out.status === "stale_key";
}

/**
 * Exports all rows for a single `orgId` into a portable JSON snapshot (for OSS -> Cloud migration!).
 * By default redacts secret material (`password_hash`, `tin_encrypted`, API/webhook secrets) so exported
 * bundles cannot leak credentials if exfiltrated; pass `includeSecrets: true` only when explicitly requested.
 */
export async function exportOrgDataBundle(
  db: D1Database,
  orgId: string,
  options?: { includeSecrets?: boolean },
): Promise<Record<string, unknown[]>> {
  const includeSecrets = options?.includeSecrets === true;
  const tables = [
    "programs",
    "affiliate_groups",
    "commission_rules",
    "milestone_bonuses",
    "affiliates",
    "partner_contracts",
    "partner_contract_acceptances",
    "referral_links",
    "coupons",
    "attributed_clicks",
    "customers",
    "customer_aliases",
    "conversions",
    "order_aliases",
    "commissions",
    "affiliate_balances_projection",
    "ledger_entries_projection",
    "payout_batches",
    "payout_items",
    "creative_assets",
    "webhook_endpoints",
    "automation_triggers",
    "billing_connectors",
    "fraud_flags",
    "partner_announcements",
    "click_daily_rollups",
    "milestone_bonus_awards",
    "email_deliveries",
    "program_guardrails",
    "affiliate_invitations",
    "creator_campaigns",
    "creator_deliverables",
    "payout_requests",
    "payout_rail_configs",
    "affiliate_tax_profiles",
    "payout_provider_webhooks",
    "payout_webhook_events",
    "refund_events",
    "creator_campaign_applications",
    "deal_registrations",
  ];
  const bundle: Record<string, unknown[]> = {};
  for (const table of tables) {
    const res = await db
      .prepare(`SELECT * FROM ${table} WHERE org_id = ?`)
      .bind(orgId)
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] }));
    bundle[table] = (res.results ?? []).map((r) => {
      const copy = { ...r };
      // Payout destinations leave the workspace only as masked summaries, secrets included or not.
      if (table === "payout_requests" && typeof copy.destination_summary === "string") {
        copy.destination_summary = summarizePayoutDestination(
          typeof copy.payout_rail === "string" ? copy.payout_rail : null,
          copy.destination_summary,
        );
      }
      if (table === "billing_connectors") {
        if (!includeSecrets) {
          copy.credentials_enc = "{}";
          copy.inbound_webhook_token = "[REDACTED]";
        }
        if (typeof copy.config_json === "string") {
          try {
            const parsed = JSON.parse(copy.config_json) as Record<string, unknown>;
            delete parsed.stripeApiKey;
            delete parsed.serviceAccountPrivateKeyPem;
            delete parsed.appStorePrivateKeyPem;
            delete parsed.applePrivateKeyPem;
            copy.config_json = JSON.stringify(parsed);
          } catch {
            // ignore malformed JSON
          }
        }
      } else if (!includeSecrets) {
        if (table === "webhook_endpoints") {
          copy.signing_secret_enc = "[REDACTED]";
          copy.previous_signing_secret_enc = null;
        } else if (table === "automation_triggers" && typeof copy.action_config_json === "string") {
          copy.action_config_json = redactTriggerActionConfigJson(copy.action_config_json);
        } else if (table === "email_deliveries") {
          copy.html_body = "[REDACTED]";
          copy.text_body = "[REDACTED]";
        } else if (table === "payout_rail_configs") {
          copy.stripe_secret_key_enc = null;
          copy.wise_api_token_enc = null;
          copy.paypal_client_secret_enc = null;
        } else if (table === "payout_provider_webhooks") {
          copy.webhook_token = "[REDACTED]";
          copy.stripe_webhook_secret_enc = null;
          copy.wise_webhook_secret_enc = null;
          copy.paypal_webhook_secret_enc = null;
          copy.usdc_api_key_enc = null;
          copy.usdc_webhook_secret_enc = null;
        } else if (table === "affiliates") {
          copy.password_hash = null;
          copy.payout_details_encrypted = null;
          // Two-factor material is a sign-in secret; without it 2FA must read as off.
          copy.totp_secret_enc = null;
          copy.totp_pending_secret_enc = null;
          copy.totp_recovery_json = null;
          copy.totp_enabled_at = null;
          copy.totp_last_step = null;
        } else if (table === "affiliate_tax_profiles") {
          copy.tin_encrypted = null;
        } else if (table === "affiliate_invitations" && typeof copy.id === "string") {
          copy.invite_token = "[REDACTED]";
        }
      }
      return copy;
    });
  }
  return bundle;
}

/**
 * Imports a portable OSS snapshot into a target Cell D1 while rewriting `org_id` seamlessly!
 */
/** An import that would touch another workspace's records. Nothing is written when this is thrown. */
export class ImportRejectedError extends Error {
  readonly code = "import_conflict";
  constructor(message: string) {
    super(message);
    this.name = "ImportRejectedError";
  }
}

/** Uploaded creatives are stored under their workspace's own prefix; any other key is someone else's file. */
export function isOwnCreativeFileKey(key: unknown, orgId: string): key is string {
  return typeof key === "string" && Boolean(orgId) && key.startsWith(`creatives/${orgId}/`);
}

export async function importOrgDataBundle(
  db: D1Database,
  targetOrgId: string,
  bundle: Record<string, Record<string, unknown>[]>,
  options?: ImportOrgDataBundleOptions,
): Promise<Record<string, number>> {
  const orderedTables = [
    "programs",
    "affiliate_groups",
    "commission_rules",
    "milestone_bonuses",
    "affiliates",
    "partner_contracts",
    "partner_contract_acceptances",
    "referral_links",
    "coupons",
    "attributed_clicks",
    "customers",
    "customer_aliases",
    "conversions",
    "order_aliases",
    "payout_batches",
    "payout_items",
    "commissions",
    "affiliate_balances_projection",
    "ledger_entries_projection",
    "creative_assets",
    "webhook_endpoints",
    "automation_triggers",
    "billing_connectors",
    "fraud_flags",
    "partner_announcements",
    "click_daily_rollups",
    "milestone_bonus_awards",
    "email_deliveries",
    "program_guardrails",
    "affiliate_invitations",
    "creator_campaigns",
    "creator_deliverables",
    "payout_requests",
    "payout_rail_configs",
    "affiliate_tax_profiles",
    "payout_provider_webhooks",
    "payout_webhook_events",
    "refund_events",
    "creator_campaign_applications",
    "deal_registrations",
  ];

  // Detect whether payout_webhook_events uses tenant-scoped composite PK (org_id, provider, event_id) or legacy (event_id)
  const pweMaster = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'payout_webhook_events'")
    .first<{ sql?: string }>()
    .catch(() => null);
  const pweUsesCompositePk =
    !pweMaster?.sql || /PRIMARY\s+KEY\s*\(\s*org_id\s*,\s*provider\s*,\s*event_id\s*\)/i.test(pweMaster.sql);

  // Explicit indexed conflict targets required by SQLite `ON CONFLICT (...) DO UPDATE SET ...`
  const conflictTargets: Record<string, { target: string; pkCols: string[]; singleOwnerCol?: string }> = {
    affiliate_balances_projection: { target: "(affiliate_id, env_mode)", pkCols: ["affiliate_id", "env_mode"] },
    ledger_entries_projection: { target: "(id)", pkCols: ["id"], singleOwnerCol: "id" },
    order_aliases: { target: "(org_id, program_id, env_mode, alias_id)", pkCols: ["org_id", "program_id", "env_mode", "alias_id"] },
    customer_aliases: { target: "(org_id, program_id, env_mode, external_id)", pkCols: ["org_id", "program_id", "env_mode", "external_id"] },
    click_daily_rollups: { target: "(org_id, program_id, env_mode, day_utc, affiliate_id)", pkCols: ["org_id", "program_id", "env_mode", "day_utc", "affiliate_id"] },
    milestone_bonus_awards: { target: "(id)", pkCols: ["id"], singleOwnerCol: "id" },
    program_guardrails: { target: "(program_id)", pkCols: ["program_id"], singleOwnerCol: "program_id" },
    payout_rail_configs: { target: "(program_id)", pkCols: ["program_id"], singleOwnerCol: "program_id" },
    affiliate_tax_profiles: { target: "(affiliate_id)", pkCols: ["affiliate_id"], singleOwnerCol: "affiliate_id" },
    payout_provider_webhooks: { target: "(program_id)", pkCols: ["program_id"], singleOwnerCol: "program_id" },
    payout_webhook_events: pweUsesCompositePk
      ? { target: "(org_id, provider, event_id)", pkCols: ["org_id", "provider", "event_id"] }
      : { target: "(event_id)", pkCols: ["event_id"], singleOwnerCol: "event_id" },
    refund_events: { target: "(idempotency_key)", pkCols: ["idempotency_key"], singleOwnerCol: "idempotency_key" },
    partner_contract_acceptances: { target: "(id)", pkCols: ["id"], singleOwnerCol: "id" },
  };

  // Security: Build verified owned-ID sets so maliciously crafted import bundles can NEVER
  // attach child rows (`affiliates`, `coupons`, `conversions`, `commissions`, etc.) to another workspace's parent IDs.
  const ownedSets: Record<string, Set<string>> = {
    programs: new Set<string>(),
    affiliate_groups: new Set<string>(),
    affiliates: new Set<string>(),
    partner_contracts: new Set<string>(),
    referral_links: new Set<string>(),
    coupons: new Set<string>(),
    attributed_clicks: new Set<string>(),
    customers: new Set<string>(),
    conversions: new Set<string>(),
    commissions: new Set<string>(),
    payout_batches: new Set<string>(),
    payout_items: new Set<string>(),
    payout_requests: new Set<string>(),
    webhook_endpoints: new Set<string>(),
    milestone_bonuses: new Set<string>(),
    creator_campaigns: new Set<string>(),
  };
  for (const parentTable of Object.keys(ownedSets)) {
    const existingOwned = await db
      .prepare(`SELECT id FROM ${parentTable} WHERE org_id = ?`)
      .bind(targetOrgId)
      .all<{ id: string }>()
      .catch(() => ({ results: [] as Array<{ id: string }> }));
    for (const r of existingOwned.results ?? []) {
      if (r.id) ownedSets[parentTable]!.add(r.id);
    }
    for (const r of bundle[parentTable] ?? []) {
      if (typeof r.id === "string" && r.id.trim()) {
        ownedSets[parentTable]!.add(r.id.trim());
      }
    }
  }

  const fkGuards: Array<{ col: string; parent: keyof typeof ownedSets }> = [
    { col: "program_id", parent: "programs" },
    { col: "group_id", parent: "affiliate_groups" },
    { col: "affiliate_id", parent: "affiliates" },
    { col: "parent_affiliate_id", parent: "affiliates" },
    { col: "secondary_affiliate_id", parent: "affiliates" },
    { col: "accepted_affiliate_id", parent: "affiliates" },
    { col: "contract_id", parent: "partner_contracts" },
    { col: "link_id", parent: "referral_links" },
    { col: "coupon_id", parent: "coupons" },
    { col: "parent_coupon_id", parent: "coupons" },
    { col: "click_id", parent: "attributed_clicks" },
    { col: "customer_id", parent: "customers" },
    { col: "converted_customer_id", parent: "customers" },
    { col: "conversion_id", parent: "conversions" },
    { col: "commission_id", parent: "commissions" },
    { col: "bounty_commission_id", parent: "commissions" },
    { col: "batch_id", parent: "payout_batches" },
    { col: "payout_item_id", parent: "payout_items" },
    { col: "payout_request_id", parent: "payout_requests" },
    { col: "endpoint_id", parent: "webhook_endpoints" },
    { col: "bonus_id", parent: "milestone_bonuses" },
    { col: "campaign_id", parent: "creator_campaigns" },
  ];

  const uniqueTokenTableSpec: Record<string, { col: string; prefix: string }> = {
    billing_connectors: { col: "inbound_webhook_token", prefix: "whk_" },
    payout_provider_webhooks: { col: "webhook_token", prefix: "pwh_" },
    affiliate_invitations: { col: "invite_token", prefix: "inv_" },
  };

  // Preflight: validate EVERY table before writing anything, so a rejected import never leaves a
  // half-imported workspace behind (the checks used to run table by table, between writes).
  for (const table of orderedTables) {
    const rows = bundle[table] ?? [];
    if (rows.length === 0) continue;
    // All foreign keys on every row must belong to the target workspace or to this bundle.
    for (const row of rows) {
      for (const fk of fkGuards) {
        const val = row[fk.col];
        if (typeof val === "string" && val.trim() !== "" && !ownedSets[fk.parent]!.has(val.trim())) {
          throw new ImportRejectedError(`Import rejected: foreign key '${fk.col}=${val}' in '${table}' does not belong to target workspace`);
        }
      }
    }
    // No row may already belong to another workspace (chunked <= 80 ids for D1's bound-parameter limit).
    const spec = conflictTargets[table];
    const ownerCheckCol = spec ? spec.singleOwnerCol : "id";
    if (!ownerCheckCol) continue;
    const candidateIds = rows
      .map((r) => (typeof r[ownerCheckCol] === "string" ? String(r[ownerCheckCol]).trim() : ""))
      .filter(Boolean);
    for (let i = 0; i < candidateIds.length; i += 80) {
      const idChunk = candidateIds.slice(i, i + 80);
      const inPlaceholders = idChunk.map(() => "?").join(", ");
      const foreignOwner = await db
        .prepare(`SELECT ${ownerCheckCol} as pk, org_id FROM ${table} WHERE ${ownerCheckCol} IN (${inPlaceholders}) AND org_id != ? LIMIT 1`)
        .bind(...idChunk, targetOrgId)
        .first<{ pk: string; org_id: string }>(); // a failed read stops the import: who owns the row is unknown then
      if (foreignOwner) {
        throw new ImportRejectedError(`Import rejected: row '${foreignOwner.pk}' in '${table}' belongs to another workspace`);
      }
    }
  }

  const counts: Record<string, number> = {};
  let droppedSecrets = 0;
  for (const table of orderedTables) {
    const rows = bundle[table] ?? [];
    counts[table] = 0;
    if (rows.length === 0) continue;

    // Intersect incoming row keys with actual PRAGMA table_info column names so legacy/extra columns never crash db.batch
    const tableInfo = await db
      .prepare(`PRAGMA table_info(${table})`)
      .all<{ name: string }>()
      .catch(() => ({ results: [] as Array<{ name: string }> }));
    const validTableCols = new Set((tableInfo.results ?? []).map((c) => c.name));

    // Topologically sort multi-level parent_affiliate_id chains so parents always insert before children
    const sortedRows =
      table === "affiliates"
        ? topologicallySortAffiliates(rows)
        : rows;

    const compositeSpec = conflictTargets[table];

    // Pre-check cross-org global UNIQUE token collisions (inbound_webhook_token, webhook_token, invite_token)
    const tokenSpec = uniqueTokenTableSpec[table];
    const foreignCollidingTokens = new Set<string>();
    if (tokenSpec) {
      const candidateTokens = sortedRows
        .map((r) => (typeof r[tokenSpec.col] === "string" ? String(r[tokenSpec.col]).trim() : ""))
        .filter((t) => Boolean(t) && t !== "[REDACTED]" && !t.startsWith("redacted_"));
      for (let i = 0; i < candidateTokens.length; i += 80) {
        const tokChunk = candidateTokens.slice(i, i + 80);
        const inPlaceholders = tokChunk.map(() => "?").join(", ");
        const colliding = await db
          .prepare(`SELECT ${tokenSpec.col} as tok FROM ${table} WHERE ${tokenSpec.col} IN (${inPlaceholders}) AND org_id != ?`)
          .bind(...tokChunk, targetOrgId)
          .all<{ tok: string }>()
          .catch(() => ({ results: [] as Array<{ tok: string }> }));
        for (const c of colliding.results ?? []) {
          if (c.tok) foreignCollidingTokens.add(c.tok);
        }
      }
    }

    // For affiliate_tax_profiles, identify existing D1 rows that already possess a verified encrypted TIN
    const existingVerifiedTinAffIds = new Set<string>();
    if (table === "affiliate_tax_profiles") {
      const existingTaxRows = await db
        .prepare("SELECT affiliate_id, status, tin_encrypted FROM affiliate_tax_profiles WHERE org_id = ?")
        .bind(targetOrgId)
        .all<{ affiliate_id: string; status: string; tin_encrypted: string | null }>()
        .catch(() => ({ results: [] as Array<{ affiliate_id: string; status: string; tin_encrypted: string | null }> }));
      for (const tr of existingTaxRows.results ?? []) {
        if (
          tr.affiliate_id &&
          tr.status === "verified" &&
          typeof tr.tin_encrypted === "string" &&
          tr.tin_encrypted.trim() !== "" &&
          tr.tin_encrypted !== "[REDACTED]" &&
          tr.tin_encrypted !== "{}"
        ) {
          existingVerifiedTinAffIds.add(tr.affiliate_id);
        }
      }
    }

    const seenBatchTokens = new Set<string>();
    const stmts: D1PreparedStatement[] = [];
    for (const row of sortedRows) {
      const rewritten: Record<string, unknown> = { ...row, org_id: targetOrgId };

      // Made with this server's own secret; it is filled in again after the import.
      if (table === "affiliates") delete rewritten.payout_dest_key;
      if (table === "affiliates" && options?.stripCreatorPassportIds === true) {
        rewritten.creator_passport_id = null;
      }

      // File keys name objects in storage every workspace shares. A bundle may only point at the target
      // workspace's own files, or it could read (and delete) someone else's.
      if (table === "creative_assets" && "r2_object_key" in rewritten && !isOwnCreativeFileKey(rewritten.r2_object_key, targetOrgId)) {
        rewritten.r2_object_key = null;
      }
      if (table === "payout_batches" && "export_csv_r2_key" in rewritten && rewritten.export_csv_r2_key !== `exports/payouts/${String(rewritten.id)}.csv`) {
        rewritten.export_csv_r2_key = null;
      }

      let tokenWasRedactedOrEmpty = false;
      if (tokenSpec) {
        const rawTok = typeof rewritten[tokenSpec.col] === "string" ? String(rewritten[tokenSpec.col]).trim() : "";
        const isRedacted = !rawTok || rawTok === "[REDACTED]" || rawTok.startsWith("redacted_");
        if (isRedacted || foreignCollidingTokens.has(rawTok) || seenBatchTokens.has(rawTok)) {
          tokenWasRedactedOrEmpty = isRedacted;
          const freshTok = mintCryptographicHexToken(tokenSpec.prefix);
          rewritten[tokenSpec.col] = freshTok;
          seenBatchTokens.add(freshTok);
        } else {
          seenBatchTokens.add(rawTok);
        }
      }

      // Stored secrets: only a v2 ciphertext that opens for the target org and column is imported.
      // Plaintext would otherwise be turned into a secret by the re-encryption sweep, and anything
      // else is unreadable here. Derived companions go with a dropped value.
      let totpDropped = false;
      for (const c of Object.keys(rewritten)) {
        if (!ENCRYPTED_COLUMN_NAME.test(c)) continue;
        const v = rewritten[c];
        const placeholder = DROPPED_SECRET_PLACEHOLDER[`${table}.${c}`];
        if (v === null || v === undefined || v === "" || (placeholder !== undefined && v === placeholder)) continue;
        if (await importedCiphertextIsValid(v, table, c, targetOrgId, options?.signingSecret)) continue;
        rewritten[c] = placeholder ?? null;
        droppedSecrets++;
        if (table === "affiliates" && c === "totp_secret_enc") totpDropped = true;
      }
      // No usable two-factor secret in the bundle (exports never carry it, or it was dropped above):
      // a new row starts without two-factor, and an existing row keeps its own secret AND settings.
      // Otherwise re-importing a normal export would switch two-factor off for every partner.
      if (table === "affiliates") {
        const incomingTotp = rewritten.totp_secret_enc;
        const totpPlaceholder = DROPPED_SECRET_PLACEHOLDER["affiliates.totp_secret_enc"];
        if (
          incomingTotp === null ||
          incomingTotp === undefined ||
          incomingTotp === "" ||
          (totpPlaceholder !== undefined && incomingTotp === totpPlaceholder)
        ) {
          totpDropped = true;
        }
      }
      if (totpDropped) {
        rewritten.totp_enabled_at = null;
        rewritten.totp_recovery_json = null;
        rewritten.totp_last_step = null;
      }
      // Which kind of Stripe key is saved is recomputed from the stored key when it is next read.
      if (table === "payout_rail_configs" && "stripe_key_kind" in rewritten) rewritten.stripe_key_kind = null;

      if (table === "affiliate_tax_profiles") {
        const formType = String(rewritten.tax_form_type ?? rewritten.form_type ?? "").trim().toUpperCase();
        if (rewritten.tax_form_type === undefined && typeof rewritten.form_type === "string") {
          rewritten.tax_form_type = rewritten.form_type;
        }
        const rawTin = rewritten.tin_encrypted;
        const tinMissing =
          rawTin === null ||
          rawTin === undefined ||
          rawTin === "" ||
          rawTin === "[REDACTED]" ||
          rawTin === "{}";
        const affId = typeof rewritten.affiliate_id === "string" ? rewritten.affiliate_id.trim() : "";
        if (formType === "W9" && tinMissing && rewritten.status === "verified" && !existingVerifiedTinAffIds.has(affId)) {
          rewritten.status = "unsubmitted";
          rewritten.verified_at = null;
        }
      }

      const cols = Object.keys(rewritten).filter(
        (c) => /^[a-z_][a-z0-9_]*$/i.test(c) && (validTableCols.size === 0 || validTableCols.has(c)),
      );
      if (cols.length === 0) continue;
      const placeholders = cols.map(() => "?").join(", ");
      const values = cols.map((c) => rewritten[c] ?? null);
      const conflictTarget = compositeSpec?.target ?? "(id)";
      const pkSet = new Set(compositeSpec?.pkCols ?? ["id"]);
      const updateCols = cols.filter((c) => !pkSet.has(c));
      const buildUpdateAssignment = (c: string): string => {
        if (SENSITIVE_SECRET_COLUMNS.has(c) || ENCRYPTED_COLUMN_NAME.test(c)) {
          return `${c} = CASE WHEN excluded.${c} IS NULL OR excluded.${c} IN ('', '[REDACTED]', '{}') THEN ${table}.${c} ELSE excluded.${c} END`;
        }
        if (totpDropped && (c === "totp_enabled_at" || c === "totp_recovery_json" || c === "totp_last_step")) {
          // The existing row keeps its own two-factor secret, so it keeps its own settings too.
          return `${c} = ${table}.${c}`;
        }
        if (tokenSpec && c === tokenSpec.col && tokenWasRedactedOrEmpty) {
          return `${c} = CASE WHEN ${table}.${c} IS NOT NULL AND ${table}.${c} NOT IN ('', '[REDACTED]') AND ${table}.${c} NOT LIKE 'redacted_%' THEN ${table}.${c} ELSE excluded.${c} END`;
        }
        if (table === "email_deliveries" && (c === "html_body" || c === "text_body")) {
          return `${c} = CASE WHEN excluded.${c} = '[REDACTED]' THEN ${table}.${c} ELSE excluded.${c} END`;
        }
        if (table === "automation_triggers" && c === "action_config_json") {
          return `${c} = CASE WHEN excluded.${c} LIKE '%[REDACTED]%' THEN ${table}.${c} ELSE excluded.${c} END`;
        }
        return `${c} = excluded.${c}`;
      };
      const sql =
        updateCols.length > 0
          ? `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ON CONFLICT ${conflictTarget} DO UPDATE SET ${updateCols
              .map(buildUpdateAssignment)
              .join(", ")} WHERE ${table}.org_id = excluded.org_id`
          : `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${placeholders}) ON CONFLICT ${conflictTarget} DO NOTHING`;
      stmts.push(db.prepare(sql).bind(...values));
      counts[table]! += 1;
    }
    // Chunk D1 batches safely to avoid max statement limits
    for (let i = 0; i < stmts.length; i += 50) {
      await db.batch(stmts.slice(i, i + 50));
    }
  }
  // Imported emails can take row numbers the clean-up of one-time links has already passed: it starts over.
  if (counts.email_deliveries) {
    await db.prepare("DELETE FROM maintenance_cursors WHERE name = 'email_bodies_withheld'").run().catch(nullIfMissingSchema);
  }
  if (droppedSecrets > 0) {
    console.log(JSON.stringify({ level: "info", message: "import_encrypted_values_dropped", orgId: targetOrgId, count: droppedSecrets }));
  }
  return counts;
}

function topologicallySortAffiliates(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    if (typeof r.id === "string") byId.set(r.id, r);
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const ordered: Record<string, unknown>[] = [];

  const visit = (row: Record<string, unknown>) => {
    const id = typeof row.id === "string" ? row.id : "";
    if (!id || visited.has(id)) return;
    if (visiting.has(id)) return; // Break any malformed legacy cycle safely
    visiting.add(id);
    const parentId = typeof row.parent_affiliate_id === "string" ? row.parent_affiliate_id : null;
    if (parentId && byId.has(parentId)) {
      visit(byId.get(parentId)!);
    }
    visiting.delete(id);
    visited.add(id);
    ordered.push(row);
  };

  for (const r of rows) visit(r);
  return ordered;
}
export { storeCreditTaxHold } from "./store-credit-tax.js";
