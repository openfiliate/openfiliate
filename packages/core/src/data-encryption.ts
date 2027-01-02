/**
 * Encryption of stored secrets and sensitive data (every `*_enc` column, payout destinations, tax ids,
 * integration tokens, identify secrets).
 *
 * Format `v2.<kid>.<iv>.<ct>` (base64url):
 * - the master key is `DATA_ENCRYPTION_KEY` (32+ random bytes, base64), never the token-signing key.
 *   Without it (self-host upgrades) a data master is derived from `SIGNING_SECRET` with HKDF under a
 *   distinct salt/info, so the raw signing key is never used for data, and a one-time warning is logged.
 * - `kid` is a short hash of the master key, so a rotation (`DATA_ENCRYPTION_KEY_PREVIOUS`) knows which
 *   master opens a value.
 * - each tenant gets its own AES-256-GCM key: HKDF(master, salt = orgId, info = "openfiliate:data:v2").
 * - the additional authenticated data binds the ciphertext to the org and the purpose (`table.column`),
 *   so a value copied to another org or another field does not decrypt.
 *
 * Reads still accept `v1.<iv>.<ct>` (AES-GCM keyed by SHA-256(SIGNING_SECRET)); callers re-encrypt
 * those to v2 in place, and the scheduled sweep (`sweepEncryptedColumns`) moves the rest. A value
 * without a version prefix is never returned as a secret: only the sweep's one-time migration
 * encrypts it in place.
 *
 * Call sites keep passing the deployment's signing secret as the key handle; each Worker registers
 * its data keys once with `configureDataEncryption(env)`.
 */
import type { D1Database } from "@cloudflare/workers-types";
import { decryptAesGcm } from "./crypto.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const V2_PREFIX = "v2";
const TENANT_INFO = "openfiliate:data:v2";
const FALLBACK_SALT = "openfiliate:data-encryption-key-from-signing-secret";
const FALLBACK_INFO = "openfiliate:data:master:v2";
const KID_LABEL = "openfiliate:data:kid:v2:";
const MIN_DATA_KEY_BYTES = 32;

export interface DataEncryptionEnv {
  SIGNING_SECRET?: string | null;
  DATA_ENCRYPTION_KEY?: string | null;
  DATA_ENCRYPTION_KEY_PREVIOUS?: string | null;
}

/** Where a value belongs: the tenant (org id, or e.g. `passport:<id>` / `platform`) and the field. */
export interface DataEncryptionScope {
  orgId: string;
  /** `table.column` (or `table.column.jsonKey` for a value kept inside a JSON column). */
  purpose: string;
}

type MasterKey = { kid: string; base: CryptoKey; source: "data_key" | "data_key_previous" | "signing_secret" };
type Keyring = { primary: MasterKey; byKid: Map<string, MasterKey>; legacySecret: string };

const configured = new Map<string, { dataKey: string; dataKeyPrevious: string }>();
/** Untrimmed SIGNING_SECRET values seen for a handle: v1 values may have been keyed by the raw value. */
const rawLegacySecrets = new Map<string, Set<string>>();
const keyrings = new Map<string, Promise<Keyring>>();
const tenantKeys = new Map<string, Promise<CryptoKey>>();
const TENANT_KEY_CACHE_MAX = 2000;
let warnedFallback = false;
let warnedMisconfigured = false;

function handleOf(signingSecret: string): string {
  return (signingSecret ?? "").trim();
}

function rememberRawLegacySecret(handle: string, raw: string | null | undefined): void {
  if (typeof raw !== "string" || raw === handle || raw.trim() !== handle) return;
  let set = rawLegacySecrets.get(handle);
  if (!set) {
    set = new Set();
    rawLegacySecrets.set(handle, set);
  }
  if (set.size < 4) set.add(raw);
}

/**
 * v1 reads only: the trimmed SIGNING_SECRET first, then the untrimmed value(s) the deployment was
 * configured with (v1 values were keyed by SHA-256 of the raw secret, whitespace included).
 */
async function decryptV1(stored: string, ring: Keyring, signingSecret: string): Promise<string> {
  const candidates = [ring.legacySecret];
  for (const raw of [signingSecret, ...(rawLegacySecrets.get(ring.legacySecret) ?? [])]) {
    if (typeof raw === "string" && raw.trim() === ring.legacySecret && !candidates.includes(raw)) candidates.push(raw);
  }
  let lastErr: unknown = null;
  for (const secret of candidates) {
    try {
      return await decryptAesGcm(stored, secret);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("Invalid encrypted payload");
}

/**
 * Registers this Worker's data keys for its signing secret (idempotent, cheap: call it from every
 * entry point that reads env). Values are trimmed; an empty DATA_ENCRYPTION_KEY means "not set".
 */
export function configureDataEncryption(env: DataEncryptionEnv | null | undefined, signingSecret?: string | null): void {
  const rawSecret = signingSecret ?? env?.SIGNING_SECRET ?? "";
  const handle = handleOf(rawSecret);
  if (!handle) return;
  rememberRawLegacySecret(handle, rawSecret);
  const dataKey = (env?.DATA_ENCRYPTION_KEY ?? "").trim();
  const dataKeyPrevious = (env?.DATA_ENCRYPTION_KEY_PREVIOUS ?? "").trim();
  const prev = configured.get(handle);
  if (prev && prev.dataKey === dataKey && prev.dataKeyPrevious === dataKeyPrevious) return;
  configured.set(handle, { dataKey, dataKeyPrevious });
  keyrings.delete(handle);
}

function base64ToBytes(raw: string): Uint8Array<ArrayBuffer> | null {
  const s = raw.trim().replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  if (!s || !/^[A-Za-z0-9+/]+$/.test(s) || s.length % 4 === 1) return null;
  try {
    const bin = atob(s + "===".slice((s.length + 3) % 4));
    const out = new Uint8Array(new ArrayBuffer(bin.length));
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function toB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64Url(s: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  return base64ToBytes(s);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function masterFromBytes(bytes: Uint8Array<ArrayBuffer>, source: MasterKey["source"]): Promise<MasterKey> {
  const kidInput = new Uint8Array(encoder.encode(KID_LABEL).length + bytes.length);
  kidInput.set(encoder.encode(KID_LABEL));
  kidInput.set(bytes, encoder.encode(KID_LABEL).length);
  const kid = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", kidInput))).slice(0, 12);
  const base = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveKey", "deriveBits"]);
  return { kid, base, source };
}

async function masterFromSigningSecret(signingSecret: string): Promise<MasterKey> {
  const ikm = await crypto.subtle.importKey("raw", encoder.encode(signingSecret), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode(FALLBACK_SALT), info: encoder.encode(FALLBACK_INFO) },
    ikm,
    256,
  );
  return masterFromBytes(new Uint8Array(bits), "signing_secret");
}

function parseDataKey(raw: string, name: string): Uint8Array<ArrayBuffer> {
  const bytes = base64ToBytes(raw);
  if (!bytes || bytes.length < MIN_DATA_KEY_BYTES) {
    throw new Error(
      `MISCONFIGURED_DATA_ENCRYPTION_KEY: ${name} must be at least ${MIN_DATA_KEY_BYTES} random bytes, base64-encoded (openssl rand -base64 32)`,
    );
  }
  return bytes;
}

async function buildKeyring(handle: string): Promise<Keyring> {
  const cfg = configured.get(handle) ?? { dataKey: "", dataKeyPrevious: "" };
  const fromSigning = await masterFromSigningSecret(handle);
  const byKid = new Map<string, MasterKey>();
  let primary: MasterKey;
  if (cfg.dataKey) {
    primary = await masterFromBytes(parseDataKey(cfg.dataKey, "DATA_ENCRYPTION_KEY"), "data_key");
  } else {
    primary = fromSigning;
    if (!warnedFallback) {
      warnedFallback = true;
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "data_encryption_key_missing",
          detail:
            "DATA_ENCRYPTION_KEY is not set: stored secrets are encrypted with a key derived from SIGNING_SECRET. Set DATA_ENCRYPTION_KEY (openssl rand -base64 32) to keep data encryption separate from token signing.",
        }),
      );
    }
  }
  byKid.set(primary.kid, primary);
  if (cfg.dataKeyPrevious) {
    const prev = await masterFromBytes(parseDataKey(cfg.dataKeyPrevious, "DATA_ENCRYPTION_KEY_PREVIOUS"), "data_key_previous");
    if (!byKid.has(prev.kid)) byKid.set(prev.kid, prev);
  }
  // Values written before DATA_ENCRYPTION_KEY was set (or by a Worker without it) stay readable.
  if (!byKid.has(fromSigning.kid)) byKid.set(fromSigning.kid, fromSigning);
  return { primary, byKid, legacySecret: handle };
}

function keyringFor(signingSecret: string): Promise<Keyring> {
  const handle = handleOf(signingSecret);
  if (!handle) return Promise.reject(new Error("MISCONFIGURED_SIGNING_SECRET: no key material for data encryption"));
  let ring = keyrings.get(handle);
  if (!ring) {
    ring = buildKeyring(handle);
    ring.catch(() => keyrings.delete(handle));
    keyrings.set(handle, ring);
  }
  return ring;
}

function tenantKey(master: MasterKey, orgId: string): Promise<CryptoKey> {
  const cacheKey = `${master.kid}\u0000${orgId}`;
  let key = tenantKeys.get(cacheKey);
  if (key) {
    // LRU touch
    tenantKeys.delete(cacheKey);
    tenantKeys.set(cacheKey, key);
    return key;
  }
  key = crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode(orgId), info: encoder.encode(TENANT_INFO) },
    master.base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
  tenantKeys.set(cacheKey, key);
  if (tenantKeys.size > TENANT_KEY_CACHE_MAX) {
    const oldest = tenantKeys.keys().next().value;
    if (oldest !== undefined) tenantKeys.delete(oldest);
  }
  return key;
}

function checkScope(scope: DataEncryptionScope): void {
  if (!scope || typeof scope.orgId !== "string" || !scope.orgId.trim() || typeof scope.purpose !== "string" || !scope.purpose.trim()) {
    throw new Error("Data encryption needs an org (or scope) id and a purpose");
  }
}

function aadFor(kid: string, scope: DataEncryptionScope): Uint8Array<ArrayBuffer> {
  const bytes = encoder.encode(`openfiliate:v2|${kid}|${scope.orgId}|${scope.purpose}`);
  const out = new Uint8Array(new ArrayBuffer(bytes.length));
  out.set(bytes);
  return out;
}

/** True for a value in the current `v2.<kid>.<iv>.<ct>` shape (any key id). */
export function isEncryptedV2(stored: string | null | undefined): boolean {
  return typeof stored === "string" && stored.startsWith(`${V2_PREFIX}.`) && stored.split(".").length === 4;
}

/** True for any encrypted shape this module can read (`v1` or `v2`). */
export function isEncryptedValue(stored: string | null | undefined): boolean {
  return isEncryptedV2(stored) || (typeof stored === "string" && stored.startsWith("v1.") && stored.split(".").length === 3);
}

/** Encrypts `plaintext` for storage, bound to `scope` (org + purpose), under the primary data key. */
export async function encryptField(plaintext: string, signingSecret: string, scope: DataEncryptionScope): Promise<string> {
  checkScope(scope);
  const ring = await keyringFor(signingSecret);
  const key = await tenantKey(ring.primary, scope.orgId);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aadFor(ring.primary.kid, scope) },
    key,
    encoder.encode(plaintext),
  );
  return `${V2_PREFIX}.${ring.primary.kid}.${toB64Url(iv)}.${toB64Url(new Uint8Array(ct))}`;
}

export type DecryptStatus =
  /** v2 under the primary key: nothing to do. */
  | "current"
  /** v2 under an older key (rotation): readable, should be re-encrypted. */
  | "stale_key"
  /** v1 (SIGNING_SECRET-derived): readable, should be re-encrypted. */
  | "legacy_v1"
  /** No version prefix: never returned as a secret. */
  | "plaintext"
  | "empty"
  /** Wrong key, wrong org/purpose, tampered or malformed. */
  | "failed";

export interface DecryptOutcome {
  value: string | null;
  status: DecryptStatus;
}

/** Like `decryptField`, with the status a migration needs. Never throws. */
export async function decryptFieldDetailed(
  stored: string | null | undefined,
  signingSecret: string,
  scope: DataEncryptionScope,
): Promise<DecryptOutcome> {
  if (stored === null || stored === undefined || stored === "") return { value: null, status: "empty" };
  if (typeof stored !== "string") return { value: null, status: "failed" };
  try {
    checkScope(scope);
    if (stored.startsWith(`${V2_PREFIX}.`)) {
      const parts = stored.split(".");
      if (parts.length !== 4) return { value: null, status: "failed" };
      const ring = await keyringFor(signingSecret);
      const master = ring.byKid.get(parts[1]!);
      if (!master) return { value: null, status: "failed" };
      const iv = fromB64Url(parts[2]!);
      const ct = fromB64Url(parts[3]!);
      if (!iv || iv.length !== 12 || !ct || ct.length < 16) return { value: null, status: "failed" };
      const key = await tenantKey(master, scope.orgId);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: aadFor(master.kid, scope) }, key, ct);
      return { value: decoder.decode(plain), status: master.kid === ring.primary.kid ? "current" : "stale_key" };
    }
    if (stored.startsWith("v1.")) {
      if (stored.split(".").length !== 3) return { value: null, status: "failed" };
      const ring = await keyringFor(signingSecret);
      return { value: await decryptV1(stored, ring, signingSecret), status: "legacy_v1" };
    }
    return { value: null, status: "plaintext" };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("MISCONFIGURED_") && !warnedMisconfigured) {
      warnedMisconfigured = true;
      console.error(JSON.stringify({ level: "error", message: "data_encryption_misconfigured", detail: err.message }));
    }
    return { value: null, status: "failed" };
  }
}

/**
 * Decrypts a stored value bound to `scope`. Returns null for an empty value, a value that does not
 * open with this deployment's keys for this org and purpose, and a value without a version prefix
 * (legacy plaintext is never used as a secret). Never throws.
 */
export async function decryptField(
  stored: string | null | undefined,
  signingSecret: string,
  scope: DataEncryptionScope,
): Promise<string | null> {
  return (await decryptFieldDetailed(stored, signingSecret, scope)).value;
}

const SQL_IDENT = /^[a-z_][a-z0-9_]*$/;

/** A stored column value and the row it lives in (identifiers are fixed strings from code, never input). */
export interface StoredFieldRef {
  table: string;
  column: string;
  /** Primary-key column (default `id`). */
  idColumn?: string;
  id: string | number;
  /** Tenant scope of the value (org id, `passport:<id>`, `platform`). */
  orgId: string;
}

function checkRef(ref: StoredFieldRef): void {
  if (!SQL_IDENT.test(ref.table) || !SQL_IDENT.test(ref.column) || !SQL_IDENT.test(ref.idColumn ?? "id")) {
    throw new Error("Invalid stored field reference");
  }
}

/**
 * Decrypts a column value and, when it is v1 or under a previous key, re-encrypts it to v2 in place
 * (best effort, compare-and-set on the old value so a concurrent write is never overwritten).
 * Purpose is `table.column`.
 */
export async function decryptStoredField(
  db: D1Database | null | undefined,
  ref: StoredFieldRef,
  stored: string | null | undefined,
  signingSecret: string,
): Promise<string | null> {
  checkRef(ref);
  const scope = { orgId: ref.orgId, purpose: `${ref.table}.${ref.column}` };
  const out = await decryptFieldDetailed(stored, signingSecret, scope);
  if (db && out.value !== null && (out.status === "legacy_v1" || out.status === "stale_key")) {
    try {
      const next = await encryptField(out.value, signingSecret, scope);
      await db
        .prepare(`UPDATE ${ref.table} SET ${ref.column} = ? WHERE ${ref.idColumn ?? "id"} = ? AND ${ref.column} = ?`)
        .bind(next, ref.id, stored)
        .run();
    } catch {
      // Best effort: the scheduled sweep retries.
    }
  }
  return out.value;
}

/** One encrypted column the sweep keeps on the current format. */
export interface EncryptedColumnSpec {
  table: string;
  column: string;
  /** Primary-key column (default `id`). */
  idColumn?: string;
  /** Column holding the tenant scope (default `org_id`), or a fixed scope (`platform`). */
  orgColumn?: string;
  fixedScope?: string;
  /** Prefix prepended to the org column's value (e.g. `passport:`). */
  scopePrefix?: string;
  /**
   * One-time migration: encrypt a value stored without a version prefix (default true). It runs
   * until one complete pass over the column has finished (recorded as `plaintext_migrated:<table.column>`
   * in `data_encryption_meta`); after that a plaintext value is only counted and logged, never
   * turned into a secret.
   */
  encryptPlaintext?: boolean;
  /** Values that mean "nothing stored" and are left alone (besides '' and NULL). */
  ignoreValues?: string[];
}

export interface SweepResult {
  scanned: number;
  upgraded: number;
  plaintextEncrypted: number;
  /** Plaintext values seen after the column's one-time migration finished: counted, left as they are. */
  plaintextIgnored: number;
  /** Values that did not open (recorded and not retried until the keyring changes). */
  failed: number;
  /** Rows passed over because they already failed under the current keyring. */
  skippedUndecryptable: number;
}

const META_KEY_MAX_SKIP_IDS = 2000;

/** Columns the sweep looks at side by side (a Worker has six connections). */
const COLUMNS_AT_ONCE = 5;

type ColumnMeta = { migrated: boolean; cursor: string; skipRing: string; skipIds: string[] };

function ringIdOf(ring: Keyring): string {
  return [...ring.byKid.keys()].sort().join(",");
}

function v2Prefix(kid: string): string {
  return `${V2_PREFIX}.${kid}.`;
}

/** `?, ?, ...` for a non-empty list (a sentinel that matches nothing keeps `IN (...)` valid when empty). */
function inList(values: readonly string[]): { sql: string; binds: string[] } {
  const binds = values.length > 0 ? [...values] : ["\u0000"];
  return { sql: binds.map(() => "?").join(", "), binds };
}

async function ensureEncryptionMeta(db: D1Database): Promise<void> {
  await db
    .prepare("CREATE TABLE IF NOT EXISTS data_encryption_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)")
    .run();
}

async function readColumnMeta(db: D1Database, purpose: string): Promise<ColumnMeta> {
  return columnMetaOf(await readMetaRows(db, [purpose]), purpose);
}

/** Where the sweep is for these columns, in one query. */
async function readMetaRows(db: D1Database, purposes: readonly string[]): Promise<Map<string, string>> {
  const keys = purposes.flatMap((p) => [`plaintext_migrated:${p}`, `cursor:${p}`, `undecryptable:${p}`]);
  const rows = (
    await db
      .prepare("SELECT key, value FROM data_encryption_meta WHERE key IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(keys))
      .all<{ key: string; value: string }>()
  ).results;
  return new Map((rows ?? []).map((r) => [r.key, r.value]));
}

function columnMetaOf(rows: Map<string, string>, purpose: string): ColumnMeta {
  const get = (k: string) => rows.get(`${k}:${purpose}`) ?? null;
  let skipRing = "";
  let skipIds: string[] = [];
  try {
    const parsed = JSON.parse(get("undecryptable") ?? "null") as { ring?: unknown; ids?: unknown } | null;
    if (parsed && typeof parsed.ring === "string" && Array.isArray(parsed.ids)) {
      skipRing = parsed.ring;
      skipIds = parsed.ids.filter((x): x is string => typeof x === "string");
    }
  } catch {
    // unreadable: start over
  }
  return { migrated: get("plaintext_migrated") !== null, cursor: get("cursor") ?? "", skipRing, skipIds };
}

async function writeMeta(db: D1Database, key: string, value: string, onlyIfMissing = false): Promise<void> {
  await db
    .prepare(
      onlyIfMissing
        ? "INSERT INTO data_encryption_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING"
        : "INSERT INTO data_encryption_meta (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    )
    .bind(key, value, Date.now())
    .run();
}

/**
 * Bounded re-encryption sweep for the scheduled handler: moves v1 values, values under a previous
 * key and (one-time) unprefixed plaintext to v2 under the primary key, compare-and-set per row.
 * Reads at most `maxRowsPerColumn` rows per column per run. Logs counts only, never values.
 */
export async function sweepEncryptedColumns(
  db: D1Database,
  signingSecret: string,
  specs: readonly EncryptedColumnSpec[],
  opts: { batchSize?: number; maxRowsPerColumn?: number; label?: string } = {},
): Promise<SweepResult> {
  const batchSize = Math.max(1, Math.min(opts.batchSize ?? 100, 500));
  const maxRows = Math.max(batchSize, opts.maxRowsPerColumn ?? 500);
  const total: SweepResult = { scanned: 0, upgraded: 0, plaintextEncrypted: 0, plaintextIgnored: 0, failed: 0, skippedUndecryptable: 0 };
  let ring: Keyring;
  let metaRows: Map<string, string>;
  try {
    ring = await keyringFor(signingSecret);
    await ensureEncryptionMeta(db);
    // Without the migration markers, plaintext would be encrypted again: nothing is swept then.
    metaRows = await readMetaRows(db, specs.map((s) => `${s.table}.${s.column}`));
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "data_encryption_sweep_skipped", detail: err instanceof Error ? err.message : String(err) }));
    return total;
  }
  const currentPrefix = v2Prefix(ring.primary.kid);
  const ringId = ringIdOf(ring);
  // v2 values under a key id this deployment does not hold never open: counted by
  // `dataEncryptionStatus`, never fetched here.
  const readable = inList([...ring.byKid.keys()].filter((k) => k !== ring.primary.kid).map(v2Prefix));
  const sweepColumn = async (spec: EncryptedColumnSpec): Promise<void> => {
    const idCol = spec.idColumn ?? "id";
    const orgCol = spec.orgColumn ?? "org_id";
    if (!SQL_IDENT.test(spec.table) || !SQL_IDENT.test(spec.column) || !SQL_IDENT.test(idCol) || (!spec.fixedScope && !SQL_IDENT.test(orgCol))) {
      return;
    }
    const purpose = `${spec.table}.${spec.column}`;
    const scopeExpr = spec.fixedScope ? "''" : orgCol;
    const ignore = inList(spec.ignoreValues ?? []);
    const logFailure = (err: unknown) =>
      console.error(
        JSON.stringify({
          level: "error",
          message: "data_encryption_sweep_failed",
          table: spec.table,
          column: spec.column,
          detail: err instanceof Error ? err.message : String(err),
        }),
      );
    const meta = columnMetaOf(metaRows, purpose);
    const plaintextAllowed = spec.encryptPlaintext !== false && !meta.migrated;
    // Values that did not open are not retried until the keyring changes (a key was added or rotated).
    const skip = new Set(meta.skipRing === ringId ? meta.skipIds : []);
    let skipChanged = meta.skipRing !== ringId && meta.skipIds.length > 0;
    let cursor = meta.cursor;
    let seen = 0;
    let reachedEnd = false;
    let plaintextIgnored = 0;
    try {
      while (seen < maxRows) {
        const rows = (
          await db
            .prepare(
              `SELECT ${idCol} AS row_id, ${scopeExpr} AS scope_id, ${spec.column} AS val
               FROM ${spec.table}
               WHERE ${spec.column} IS NOT NULL AND ${spec.column} != ''
                 AND ${spec.column} NOT IN (${ignore.sql})
                 AND substr(${spec.column}, 1, ?) != ?
                 AND (substr(${spec.column}, 1, 3) != 'v2.' OR substr(${spec.column}, 1, ?) IN (${readable.sql}))
                 AND ${idCol} > ?
               ORDER BY ${idCol}
               LIMIT ?`,
            )
            .bind(...ignore.binds, currentPrefix.length, currentPrefix, currentPrefix.length, ...readable.binds, cursor, batchSize)
            .all<{ row_id: string; scope_id: string | null; val: string }>()
        ).results ?? [];
        if (rows.length === 0) {
          reachedEnd = true;
          break;
        }
        for (const row of rows) {
          const rowId = String(row.row_id);
          // The cursor moves past a row only once that row is fully handled: if its UPDATE throws,
          // the next run starts at this row again instead of skipping it (and, for plaintext, never
          // marking the column migrated with this row left behind).
          await processRow(row, rowId);
          cursor = rowId;
        }
        async function processRow(row: { row_id: string; scope_id: string | null; val: string }, rowId: string): Promise<void> {
          seen++;
          total.scanned++;
          const skipKey = `${rowId}\u0000${await valueTag(row.val)}`;
          if (skip.has(skipKey)) {
            total.skippedUndecryptable++;
            return;
          }
          const markFailed = () => {
            total.failed++;
            if (skip.size < META_KEY_MAX_SKIP_IDS) {
              skip.add(skipKey);
              skipChanged = true;
            }
          };
          const scopeId = spec.fixedScope ?? (row.scope_id ? `${spec.scopePrefix ?? ""}${row.scope_id}` : "");
          if (!scopeId) {
            markFailed();
            return;
          }
          const scope = { orgId: scopeId, purpose };
          const out = await decryptFieldDetailed(row.val, signingSecret, scope);
          let plain: string | null = null;
          if ((out.status === "legacy_v1" || out.status === "stale_key") && out.value !== null) plain = out.value;
          else if (out.status === "plaintext") {
            if (!plaintextAllowed) {
              // After the one-time migration a plaintext value is not a secret anyone set: never encrypt it.
              plaintextIgnored++;
              return;
            }
            plain = row.val;
          }
          if (plain === null) {
            if (out.status !== "current") markFailed();
            return;
          }
          const next = await encryptField(plain, signingSecret, scope);
          const res = await db
            .prepare(`UPDATE ${spec.table} SET ${spec.column} = ? WHERE ${idCol} = ? AND ${spec.column} = ?`)
            .bind(next, row.row_id, row.val)
            .run();
          if ((res.meta?.changes ?? 0) > 0) {
            if (out.status === "plaintext") total.plaintextEncrypted++;
            else total.upgraded++;
          }
        }
        if (rows.length < batchSize) {
          reachedEnd = true;
          break;
        }
      }
    } catch (err) {
      logFailure(err);
    }
    // The next run continues where this one stopped; a finished pass starts over. The plaintext
    // migration is recorded only once a pass has covered the whole column.
    try {
      if (reachedEnd && plaintextAllowed) await writeMeta(db, `plaintext_migrated:${purpose}`, String(Date.now()), true);
      const nextCursor = reachedEnd ? "" : cursor;
      if (nextCursor !== meta.cursor) await writeMeta(db, `cursor:${purpose}`, nextCursor);
      if (skipChanged) await writeMeta(db, `undecryptable:${purpose}`, JSON.stringify({ ring: ringId, ids: [...skip] }));
    } catch (err) {
      logFailure(err);
    }
    if (plaintextIgnored > 0) {
      total.plaintextIgnored += plaintextIgnored;
      console.warn(
        JSON.stringify({ level: "warn", message: "data_encryption_plaintext_ignored", label: opts.label ?? "", table: spec.table, column: spec.column, count: plaintextIgnored }),
      );
    }
  };
  // On most runs every column has nothing to do: a few at a time, each costs only its own look at the table.
  const waiting = [...specs];
  await Promise.all(
    Array.from({ length: COLUMNS_AT_ONCE }, async () => {
      for (let spec = waiting.shift(); spec; spec = waiting.shift()) await sweepColumn(spec);
    }),
  );
  if (total.upgraded || total.plaintextEncrypted || total.failed || total.plaintextIgnored) {
    console.log(JSON.stringify({ level: "info", message: "data_encryption_sweep", label: opts.label ?? "", ...total }));
  }
  return total;
}

/** Short tag of a stored value, so a row whose value changes is tried again (never the value itself). */
async function valueTag(stored: string): Promise<string> {
  return toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(stored)))).slice(0, 16);
}

export interface EncryptedColumnStatus {
  table: string;
  column: string;
  /** Legacy v1 values (SIGNING_SECRET-derived), moved by the sweep. */
  v1: number;
  /** v2 values under an older key this deployment still holds (previous data key or signing-derived). */
  staleKey: number;
  /** v2 values under DATA_ENCRYPTION_KEY_PREVIOUS that the sweep can still move (excludes undecryptable ones). */
  previousKey: number;
  /** v2 values under a key id this deployment does not hold: unreadable. */
  unknownKey: number;
  /** Values without a version prefix (ignore-list values excluded). */
  plaintext: number;
  /** Values the sweep tried under the current keyring that did not open (not retried until it changes). */
  undecryptable: number;
  /** The one-time plaintext migration finished for this column. */
  plaintextMigrated: boolean;
  /** A sweep pass is part-way through this column. */
  passInProgress: boolean;
}

export interface DataEncryptionStatus {
  primaryKid: string;
  primaryKeySource: "data_key" | "signing_secret";
  previousKid: string | null;
  columns: EncryptedColumnStatus[];
  totals: { v1: number; staleKey: number; previousKey: number; unknownKey: number; plaintext: number; undecryptable: number };
  /**
   * True when nothing readable is left under DATA_ENCRYPTION_KEY_PREVIOUS, so it can be removed
   * (null when no previous key is set).
   */
  previousKeyRetirable: boolean | null;
}

/**
 * What the re-encryption sweep still has to do, per column (counts only, never values): for the
 * operator to see when DATA_ENCRYPTION_KEY_PREVIOUS can be retired and what will not migrate.
 */
export async function dataEncryptionStatus(
  db: D1Database,
  signingSecret: string,
  specs: readonly EncryptedColumnSpec[],
): Promise<DataEncryptionStatus> {
  const ring = await keyringFor(signingSecret);
  const ringId = ringIdOf(ring);
  const currentPrefix = v2Prefix(ring.primary.kid);
  const readable = inList([...ring.byKid.keys()].filter((k) => k !== ring.primary.kid).map(v2Prefix));
  const previous = [...ring.byKid.values()].find((m) => m.source === "data_key_previous") ?? null;
  const previousPrefix = previous ? v2Prefix(previous.kid) : "\u0000";
  await ensureEncryptionMeta(db).catch(() => {});
  const columns: EncryptedColumnStatus[] = [];
  for (const spec of specs) {
    const idCol = spec.idColumn ?? "id";
    if (!SQL_IDENT.test(spec.table) || !SQL_IDENT.test(spec.column) || !SQL_IDENT.test(idCol)) continue;
    const purpose = `${spec.table}.${spec.column}`;
    const ignore = inList(spec.ignoreValues ?? []);
    const c = spec.column;
    const counts = await db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN substr(${c}, 1, 3) = 'v1.' THEN 1 ELSE 0 END), 0) AS v1,
           COALESCE(SUM(CASE WHEN substr(${c}, 1, 3) = 'v2.' AND substr(${c}, 1, ?) IN (${readable.sql}) THEN 1 ELSE 0 END), 0) AS stale_key,
           COALESCE(SUM(CASE WHEN substr(${c}, 1, ?) = ? THEN 1 ELSE 0 END), 0) AS previous_key,
           COALESCE(SUM(CASE WHEN substr(${c}, 1, 3) = 'v2.' AND substr(${c}, 1, ?) != ? AND substr(${c}, 1, ?) NOT IN (${readable.sql}) THEN 1 ELSE 0 END), 0) AS unknown_key,
           COALESCE(SUM(CASE WHEN substr(${c}, 1, 3) NOT IN ('v1.', 'v2.') THEN 1 ELSE 0 END), 0) AS plaintext
         FROM ${spec.table}
         WHERE ${c} IS NOT NULL AND ${c} != '' AND ${c} NOT IN (${ignore.sql})`,
      )
      .bind(
        currentPrefix.length,
        ...readable.binds,
        previousPrefix.length,
        previousPrefix,
        currentPrefix.length,
        currentPrefix,
        currentPrefix.length,
        ...readable.binds,
        ...ignore.binds,
      )
      .first<{ v1: number; stale_key: number; previous_key: number; unknown_key: number; plaintext: number }>()
      .catch(() => null);
    const meta = await readColumnMeta(db, purpose).catch((): ColumnMeta => ({ migrated: false, cursor: "", skipRing: "", skipIds: [] }));
    const skip = new Set(meta.skipRing === ringId ? meta.skipIds : []);
    let previousKey = Number(counts?.previous_key ?? 0);
    if (previousKey > 0 && skip.size > 0) {
      // Values under the previous key that already failed (wrong org / purpose) never move: they do not block retiring it.
      const prevRows =
        (
          await db
            .prepare(`SELECT ${idCol} AS row_id, ${c} AS val FROM ${spec.table} WHERE substr(${c}, 1, ?) = ? LIMIT 5000`)
            .bind(previousPrefix.length, previousPrefix)
            .all<{ row_id: string; val: string }>()
            .catch(() => ({ results: [] as Array<{ row_id: string; val: string }> }))
        ).results ?? [];
      for (const r of prevRows) {
        if (skip.has(`${String(r.row_id)}\u0000${await valueTag(r.val)}`)) previousKey--;
      }
    }
    columns.push({
      table: spec.table,
      column: spec.column,
      v1: Number(counts?.v1 ?? 0),
      staleKey: Number(counts?.stale_key ?? 0),
      previousKey: Math.max(0, previousKey),
      unknownKey: Number(counts?.unknown_key ?? 0),
      plaintext: Number(counts?.plaintext ?? 0),
      undecryptable: skip.size,
      plaintextMigrated: spec.encryptPlaintext === false ? true : meta.migrated,
      passInProgress: meta.cursor !== "",
    });
  }
  const totals = { v1: 0, staleKey: 0, previousKey: 0, unknownKey: 0, plaintext: 0, undecryptable: 0 };
  for (const col of columns) {
    totals.v1 += col.v1;
    totals.staleKey += col.staleKey;
    totals.previousKey += col.previousKey;
    totals.unknownKey += col.unknownKey;
    totals.plaintext += col.plaintext;
    totals.undecryptable += col.undecryptable;
  }
  return {
    primaryKid: ring.primary.kid,
    primaryKeySource: ring.primary.source === "data_key" ? "data_key" : "signing_secret",
    previousKid: previous?.kid ?? null,
    columns,
    totals,
    previousKeyRetirable: previous ? totals.previousKey === 0 : null,
  };
}

/**
 * Every encrypted column of the data-plane schema (`packages/db/src/schema.ts`). Values are bound to
 * the row's `org_id` (brand 2FA secrets, which belong to a login and not an org, to `platform`).
 */
export const DATA_PLANE_ENCRYPTED_COLUMNS: readonly EncryptedColumnSpec[] = [
  { table: "affiliates", column: "payout_details_encrypted" },
  { table: "affiliates", column: "totp_secret_enc" },
  { table: "affiliates", column: "totp_pending_secret_enc" },
  { table: "webhook_endpoints", column: "signing_secret_enc", ignoreValues: ["[REDACTED]"] },
  { table: "webhook_endpoints", column: "previous_signing_secret_enc" },
  { table: "billing_connectors", column: "credentials_enc", ignoreValues: ["{}"] },
  { table: "webhook_sources", column: "secret_enc" },
  { table: "partner_postbacks", column: "secret_enc", idColumn: "affiliate_id" },
  { table: "brand_two_factor", column: "secret_enc", idColumn: "email", fixedScope: "platform" },
  { table: "brand_two_factor", column: "pending_secret_enc", idColumn: "email", fixedScope: "platform" },
  { table: "payout_rail_configs", column: "stripe_secret_key_enc", idColumn: "program_id" },
  { table: "payout_rail_configs", column: "wise_api_token_enc", idColumn: "program_id" },
  { table: "payout_rail_configs", column: "paypal_client_secret_enc", idColumn: "program_id" },
  { table: "affiliate_tax_profiles", column: "tin_encrypted", idColumn: "affiliate_id" },
  { table: "tax_payer_profiles", column: "ein_enc", idColumn: "program_id" },
  { table: "payout_provider_webhooks", column: "stripe_webhook_secret_enc", idColumn: "program_id" },
  { table: "payout_provider_webhooks", column: "wise_webhook_secret_enc", idColumn: "program_id" },
  { table: "payout_provider_webhooks", column: "paypal_webhook_secret_enc", idColumn: "program_id" },
  { table: "payout_provider_webhooks", column: "usdc_api_key_enc", idColumn: "program_id" },
  { table: "payout_provider_webhooks", column: "usdc_webhook_secret_enc", idColumn: "program_id" },
  { table: "program_guardrails", column: "identify_secret_enc", idColumn: "program_id" },
  // Another platform's API key, only while its import runs (NULL once it ends).
  { table: "platform_import_jobs", column: "api_key_enc" },
];

/** Test hook: forget registered keys and cached derivations. */
export function resetDataEncryptionForTests(): void {
  configured.clear();
  rawLegacySecrets.clear();
  keyrings.clear();
  tenantKeys.clear();
  warnedFallback = false;
  warnedMisconfigured = false;
}
