import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  configureDataEncryption,
  DATA_PLANE_ENCRYPTED_COLUMNS,
  dataEncryptionStatus,
  decryptAesGcm,
  decryptField,
  decryptFieldDetailed,
  decryptStoredField,
  encryptAesGcm,
  encryptField,
  isEncryptedV2,
  resetDataEncryptionForTests,
  sweepEncryptedColumns,
} from "../packages/core/src/index.js";
import { applyDataPlaneSchema, importOrgDataBundle } from "../packages/db/src/index.js";
import { executeMerchantByokBatch } from "../packages/integrations/src/index.js";

// Stored-secret encryption: a dedicated DATA_ENCRYPTION_KEY (or an HKDF-derived key, never the raw
// signing key), per-org keys, AAD bound to org + purpose, key ids for rotation, v1 -> v2 migration.

const SIGNING = "test-signing-secret-for-data-encryption-0123456789";
const DATA_KEY = Buffer.alloc(32, 7).toString("base64");
const DATA_KEY_2 = Buffer.alloc(32, 9).toString("base64");
const STRIPE = { orgId: "org_a", purpose: "payout_rail_configs.stripe_secret_key_enc" };

function createMemoryD1() {
  const sq = new DatabaseSync(":memory:");
  const mkStmt = (sql: string, bound: unknown[] = []) => ({
    bind: (...args: unknown[]) => mkStmt(sql, args.map((a) => (a === undefined ? null : a))),
    first: async <T = Record<string, unknown>>(col?: string) => {
      const row = sq.prepare(sql).get(...(bound as never[])) as Record<string, unknown> | undefined;
      return row ? ((col ? row[col] : row) as T) : null;
    },
    all: async <T = Record<string, unknown>>() => ({ results: sq.prepare(sql).all(...(bound as never[])) as T[], success: true }),
    run: async () => {
      const r = sq.prepare(sql).run(...(bound as never[]));
      return { success: true, meta: { changes: Number(r.changes ?? 0) } };
    },
    raw: async () => (sq.prepare(sql).all(...(bound as never[])) as Array<Record<string, unknown>>).map((r) => Object.values(r)),
  });
  return {
    sq,
    db: {
      prepare: (sql: string) => mkStmt(sql),
      exec: async (sql: string) => (sq.exec(sql), { count: 1, duration: 0 }),
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        return out;
      },
    } as unknown as D1Database,
  };
}

beforeEach(() => {
  resetDataEncryptionForTests();
});
afterEach(() => {
  resetDataEncryptionForTests();
  vi.restoreAllMocks();
});

describe("format and key separation", () => {
  it("writes v2.<kid>.<iv>.<ct> and round-trips for the same org and purpose", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const enc = await encryptField("rk_live_abc", SIGNING, STRIPE);
    expect(isEncryptedV2(enc)).toBe(true);
    expect(enc.split(".")).toHaveLength(4);
    expect(enc).not.toContain("rk_live_abc");
    expect(await decryptField(enc, SIGNING, STRIPE)).toBe("rk_live_abc");
    // Fresh IV every time.
    expect(await encryptField("rk_live_abc", SIGNING, STRIPE)).not.toBe(enc);
  });

  it("a ciphertext copied to another org or another field does not decrypt", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const enc = await encryptField("rk_live_victim", SIGNING, STRIPE);
    expect(await decryptField(enc, SIGNING, { ...STRIPE, orgId: "org_attacker" })).toBeNull();
    expect(await decryptField(enc, SIGNING, { ...STRIPE, purpose: "webhook_sources.secret_enc" })).toBeNull();
    expect((await decryptFieldDetailed(enc, SIGNING, { ...STRIPE, orgId: "org_attacker" })).status).toBe("failed");
    // Tampering is detected.
    const parts = enc.split(".");
    const flipped = parts[3]!.startsWith("A") ? `B${parts[3]!.slice(1)}` : `A${parts[3]!.slice(1)}`;
    expect(await decryptField(`${parts[0]}.${parts[1]}.${parts[2]}.${flipped}`, SIGNING, STRIPE)).toBeNull();
  });

  it("DATA_ENCRYPTION_KEY values are not readable with the signing secret alone", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const enc = await encryptField("wise_token", SIGNING, STRIPE);
    resetDataEncryptionForTests(); // a Worker that only knows SIGNING_SECRET
    expect(await decryptField(enc, SIGNING, STRIPE)).toBeNull();
    // and the old v1 scheme (SHA-256 of the signing secret) cannot open it either
    await expect(decryptAesGcm(enc, SIGNING)).rejects.toThrow();
  });

  it("without DATA_ENCRYPTION_KEY a key is derived from SIGNING_SECRET (not the raw v1 key) and a warning is logged once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const enc = await encryptField("sk_test_x", SIGNING, STRIPE);
    await encryptField("sk_test_y", SIGNING, { ...STRIPE, orgId: "org_b" });
    expect(isEncryptedV2(enc)).toBe(true);
    await expect(decryptAesGcm(`v1.${enc.split(".")[2]}.${enc.split(".")[3]}`, SIGNING)).rejects.toThrow();
    expect(await decryptField(enc, SIGNING, STRIPE)).toBe("sk_test_x");
    const warnings = warn.mock.calls.filter((c) => String(c[0]).includes("data_encryption_key_missing"));
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]![0])).not.toContain(SIGNING);
  });

  it("values written before DATA_ENCRYPTION_KEY was set stay readable after it is set", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const before = await encryptField("pp_secret", SIGNING, STRIPE);
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const out = await decryptFieldDetailed(before, SIGNING, STRIPE);
    expect(out).toEqual({ value: "pp_secret", status: "stale_key" });
    const after = await encryptField("pp_secret", SIGNING, STRIPE);
    expect(after.split(".")[1]).not.toBe(before.split(".")[1]);
    expect((await decryptFieldDetailed(after, SIGNING, STRIPE)).status).toBe("current");
  });

  it("refuses a DATA_ENCRYPTION_KEY shorter than 32 bytes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString("base64") });
    await expect(encryptField("x", SIGNING, STRIPE)).rejects.toThrow(/DATA_ENCRYPTION_KEY/);
    expect(await decryptField("v2.abc.def.ghi", SIGNING, STRIPE)).toBeNull();
  });

  it("requires an org and a purpose", async () => {
    await expect(encryptField("x", SIGNING, { orgId: "", purpose: "a.b" })).rejects.toThrow();
    await expect(encryptField("x", SIGNING, { orgId: "org", purpose: "" })).rejects.toThrow();
  });
});

describe("rotation with DATA_ENCRYPTION_KEY_PREVIOUS", () => {
  it("reads values under the previous key (stale) and writes under the new key id", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const old = await encryptField("tin_123456789", SIGNING, STRIPE);
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2, DATA_ENCRYPTION_KEY_PREVIOUS: DATA_KEY });
    expect(await decryptFieldDetailed(old, SIGNING, STRIPE)).toEqual({ value: "tin_123456789", status: "stale_key" });
    const fresh = await encryptField("tin_123456789", SIGNING, STRIPE);
    expect(fresh.split(".")[1]).not.toBe(old.split(".")[1]);
    // Once the previous key is removed, the old value no longer opens.
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2 });
    expect(await decryptField(old, SIGNING, STRIPE)).toBeNull();
    expect(await decryptField(fresh, SIGNING, STRIPE)).toBe("tin_123456789");
  });
});

describe("legacy v1 and plaintext", () => {
  it("v1 (SIGNING_SECRET-derived) values are still readable and flagged for re-encryption", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const v1 = await encryptAesGcm("sk_live_legacy", SIGNING);
    expect(await decryptFieldDetailed(v1, SIGNING, STRIPE)).toEqual({ value: "sk_live_legacy", status: "legacy_v1" });
  });

  it("a value without a version prefix is never returned as a secret", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    expect(await decryptFieldDetailed("sk_live_plain", SIGNING, STRIPE)).toEqual({ value: null, status: "plaintext" });
    expect(await decryptField("whsec_attacker_planted", SIGNING, STRIPE)).toBeNull();
    expect(await decryptField("", SIGNING, STRIPE)).toBeNull();
    expect(await decryptField(null, SIGNING, STRIPE)).toBeNull();
  });

  it("a v1 read re-encrypts the row to v2 in place, compare-and-set on the old value", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    sq.prepare("INSERT INTO programs (id, org_id, name, slug, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prog_1', 'org_a', 'P', 'p', 'active', 'USD', 'https://a.example', 1, 1)").run();
    const v1 = await encryptAesGcm("sk_live_rotate_me", SIGNING);
    sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, stripe_secret_key_enc, updated_at) VALUES ('prog_1', 'org_a', ?, 1)").run(v1);
    const ref = { table: "payout_rail_configs", column: "stripe_secret_key_enc", idColumn: "program_id", id: "prog_1", orgId: "org_a" };
    expect(await decryptStoredField(db, ref, v1, SIGNING)).toBe("sk_live_rotate_me");
    const stored = (sq.prepare("SELECT stripe_secret_key_enc AS v FROM payout_rail_configs WHERE program_id = 'prog_1'").get() as { v: string }).v;
    expect(isEncryptedV2(stored)).toBe(true);
    expect(await decryptField(stored, SIGNING, STRIPE)).toBe("sk_live_rotate_me");
    // A stale reader holding the old v1 value never overwrites the newer row.
    sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = 'prog_1'").run(await encryptField("rk_live_new", SIGNING, STRIPE));
    expect(await decryptStoredField(db, ref, v1, SIGNING)).toBe("sk_live_rotate_me");
    const after = (sq.prepare("SELECT stripe_secret_key_enc AS v FROM payout_rail_configs WHERE program_id = 'prog_1'").get() as { v: string }).v;
    expect(await decryptField(after, SIGNING, STRIPE)).toBe("rk_live_new");
    // Identifiers are fixed strings: anything else is refused.
    await expect(decryptStoredField(db, { ...ref, table: "x; DROP TABLE programs" }, v1, SIGNING)).rejects.toThrow();
  });
});

describe("scheduled re-encryption sweep", () => {
  it("every listed encrypted column (and its id / org column) exists in the data-plane schema", async () => {
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    for (const spec of DATA_PLANE_ENCRYPTED_COLUMNS) {
      const cols = new Set((sq.prepare(`PRAGMA table_info(${spec.table})`).all() as Array<{ name: string }>).map((r) => r.name));
      expect(cols.has(spec.column), `${spec.table}.${spec.column}`).toBe(true);
      expect(cols.has(spec.idColumn ?? "id"), `${spec.table}.${spec.idColumn ?? "id"}`).toBe(true);
      if (!spec.fixedScope) expect(cols.has(spec.orgColumn ?? "org_id"), `${spec.table} org column`).toBe(true);
    }
    // ...and every *_enc / *_encrypted column of the schema is listed.
    const tables = (sq.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_v2'").all() as Array<{ name: string }>).map((r) => r.name);
    const listed = new Set(DATA_PLANE_ENCRYPTED_COLUMNS.map((s) => `${s.table}.${s.column}`));
    for (const t of tables) {
      for (const { name } of sq.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>) {
        if (/_enc$|_encrypted$/.test(name)) expect(listed.has(`${t}.${name}`), `${t}.${name} missing from DATA_PLANE_ENCRYPTED_COLUMNS`).toBe(true);
      }
    }
  });

  it("moves v1, previous-key and legacy plaintext values to v2 bound to the row's org, in bounded batches", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    for (const [pid, org] of [["prog_1", "org_a"], ["prog_2", "org_b"], ["prog_3", "org_c"]] as const) {
      sq.prepare("INSERT INTO programs (id, org_id, name, slug, status, currency, primary_landing_url, created_at, updated_at) VALUES (?, ?, 'P', ?, 'active', 'USD', 'https://a.example', 1, 1)").run(pid, org, pid);
    }
    sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, stripe_secret_key_enc, wise_api_token_enc, updated_at) VALUES ('prog_1', 'org_a', ?, 'wise_plain_legacy', 1)").run(
      await encryptAesGcm("sk_live_a", SIGNING),
    );
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2, DATA_ENCRYPTION_KEY_PREVIOUS: DATA_KEY });
    sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, stripe_secret_key_enc, updated_at) VALUES ('prog_2', 'org_b', ?, 1)").run(
      await (async () => {
        configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
        const v = await encryptField("sk_live_b", SIGNING, { orgId: "org_b", purpose: "payout_rail_configs.stripe_secret_key_enc" });
        configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2, DATA_ENCRYPTION_KEY_PREVIOUS: DATA_KEY });
        return v;
      })(),
    );
    const current = await encryptField("sk_live_c", SIGNING, { orgId: "org_c", purpose: "payout_rail_configs.stripe_secret_key_enc" });
    sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, stripe_secret_key_enc, updated_at) VALUES ('prog_3', 'org_c', ?, 1)").run(current);

    const res = await sweepEncryptedColumns(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS, { batchSize: 1 });
    expect(res.upgraded).toBe(2);
    expect(res.plaintextEncrypted).toBe(1);
    expect(res.failed).toBe(0);

    const rows = sq.prepare("SELECT program_id, org_id, stripe_secret_key_enc, wise_api_token_enc FROM payout_rail_configs ORDER BY program_id").all() as Array<Record<string, string | null>>;
    const kid2 = current.split(".")[1];
    for (const r of rows) {
      expect(r.stripe_secret_key_enc!.split(".")[1]).toBe(kid2);
    }
    expect(rows[2]!.stripe_secret_key_enc).toBe(current); // already current: untouched
    expect(await decryptField(rows[0]!.stripe_secret_key_enc, SIGNING, STRIPE)).toBe("sk_live_a");
    expect(await decryptField(rows[0]!.wise_api_token_enc, SIGNING, { orgId: "org_a", purpose: "payout_rail_configs.wise_api_token_enc" })).toBe("wise_plain_legacy");
    expect(await decryptField(rows[1]!.stripe_secret_key_enc, SIGNING, { orgId: "org_b", purpose: "payout_rail_configs.stripe_secret_key_enc" })).toBe("sk_live_b");
    // Bound to the row's org: org_a's key does not open under org_b.
    expect(await decryptField(rows[0]!.stripe_secret_key_enc, SIGNING, { orgId: "org_b", purpose: "payout_rail_configs.stripe_secret_key_enc" })).toBeNull();

    // A second run has nothing left to do; the previous key can now be retired.
    const again = await sweepEncryptedColumns(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS);
    expect(again.upgraded + again.plaintextEncrypted).toBe(0);
  });

  it("stops at maxRowsPerColumn per run and never logs values", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    sq.exec("CREATE TABLE webhook_sources (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, secret_enc TEXT NOT NULL DEFAULT '')");
    for (let i = 0; i < 7; i++) sq.prepare("INSERT INTO webhook_sources (id, org_id, secret_enc) VALUES (?, 'org_a', ?)").run(`ws_${i}`, `whsec_plain_${i}`);
    const spec = [{ table: "webhook_sources", column: "secret_enc" }];
    const first = await sweepEncryptedColumns(db, SIGNING, spec, { batchSize: 2, maxRowsPerColumn: 4 });
    expect(first.plaintextEncrypted).toBe(4);
    const second = await sweepEncryptedColumns(db, SIGNING, spec, { batchSize: 2, maxRowsPerColumn: 4 });
    expect(second.plaintextEncrypted).toBe(3);
    const logged = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logged).not.toContain("whsec_plain_");
  });
});

describe("plaintext is a one-time migration, never a way to plant a secret", () => {
  const SPEC = [{ table: "webhook_sources", column: "secret_enc" }];
  const scopeOf = (orgId = "org_a") => ({ orgId, purpose: "webhook_sources.secret_enc" });
  const mkTable = (sq: DatabaseSync) =>
    sq.exec("CREATE TABLE webhook_sources (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, secret_enc TEXT NOT NULL DEFAULT '')");

  it("encrypts legacy plaintext until one complete pass has finished; a value planted afterwards is counted and left unusable", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    mkTable(sq);
    for (let i = 0; i < 3; i++) sq.prepare("INSERT INTO webhook_sources (id, org_id, secret_enc) VALUES (?, 'org_a', ?)").run(`ws_${i}`, `whsec_legacy_${i}`);
    const marker = () => sq.prepare("SELECT value FROM data_encryption_meta WHERE key = 'plaintext_migrated:webhook_sources.secret_enc'").get();

    // A partial pass (bounded run) does not finish the migration.
    expect((await sweepEncryptedColumns(db, SIGNING, SPEC, { batchSize: 2, maxRowsPerColumn: 2 })).plaintextEncrypted).toBe(2);
    expect(marker()).toBeUndefined();
    // The next run continues from the persisted cursor, reaches the end and records the migration.
    expect((await sweepEncryptedColumns(db, SIGNING, SPEC, { batchSize: 2, maxRowsPerColumn: 2 })).plaintextEncrypted).toBe(1);
    expect(marker()).toBeDefined();
    for (let i = 0; i < 3; i++) {
      const v = (sq.prepare("SELECT secret_enc AS v FROM webhook_sources WHERE id = ?").get(`ws_${i}`) as { v: string }).v;
      expect(await decryptField(v, SIGNING, scopeOf())).toBe(`whsec_legacy_${i}`);
    }

    // Attack: plaintext written later (e.g. through an import) is never turned into a secret.
    sq.prepare("INSERT INTO webhook_sources (id, org_id, secret_enc) VALUES ('ws_9', 'org_a', 'whsec_planted_by_attacker')").run();
    const after = await sweepEncryptedColumns(db, SIGNING, SPEC);
    expect(after.plaintextEncrypted).toBe(0);
    expect(after.plaintextIgnored).toBe(1);
    const planted = (sq.prepare("SELECT secret_enc AS v FROM webhook_sources WHERE id = 'ws_9'").get() as { v: string }).v;
    expect(planted).toBe("whsec_planted_by_attacker");
    expect(await decryptField(planted, SIGNING, scopeOf())).toBeNull();
    const warned = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(warned).toContain("data_encryption_plaintext_ignored");
    expect(warned).not.toContain("whsec_planted_by_attacker");
    const status = await dataEncryptionStatus(db, SIGNING, SPEC);
    expect(status.columns[0]).toMatchObject({ plaintext: 1, plaintextMigrated: true, v1: 0 });
  });

  it("a failing pass (or a missing metadata table) never records the migration", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    mkTable(sq);
    sq.prepare("INSERT INTO webhook_sources (id, org_id, secret_enc) VALUES ('ws_0', 'org_a', 'whsec_legacy')").run();
    // A column the sweep cannot read: no marker for it, and the other column still completes.
    const res = await sweepEncryptedColumns(db, SIGNING, [{ table: "missing_table", column: "secret_enc" }, ...SPEC]);
    expect(res.plaintextEncrypted).toBe(1);
    const keys = (sq.prepare("SELECT key FROM data_encryption_meta").all() as Array<{ key: string }>).map((r) => r.key);
    expect(keys).toContain("plaintext_migrated:webhook_sources.secret_enc");
    expect(keys.some((k) => k.includes("missing_table"))).toBe(false);
  });
});

describe("sweep progress: no starvation, undecryptable rows counted once", () => {
  it("with nothing to do, asks where it was once and looks at each column once", async () => {
    const { db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    await sweepEncryptedColumns(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS); // the first pass notes that plaintext is done
    const asked: string[] = [];
    const counting = new Proxy(db, { get: (t, k) => (k === "prepare" ? (sql: string) => (asked.push(sql), t.prepare(sql)) : Reflect.get(t, k)) });
    await sweepEncryptedColumns(counting, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS);
    expect(asked.filter((sql) => sql.includes("SELECT key, value FROM data_encryption_meta"))).toHaveLength(1);
    expect(asked.filter((sql) => sql.includes("AS row_id"))).toHaveLength(DATA_PLANE_ENCRYPTED_COLUMNS.length);
    expect(asked).toHaveLength(DATA_PLANE_ENCRYPTED_COLUMNS.length + 2);
  });

  it("skips ignore-list values in SQL, keeps a cursor between runs, and does not retry undecryptable rows until the keyring changes", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Another org's ciphertext under the signing-derived key (still readable once DATA_ENCRYPTION_KEY
    // is set, so the sweep fetches it), pasted into org_a's rows: it never opens there.
    const foreign = await encryptField("whsec_other_org", SIGNING, { orgId: "org_b", purpose: "webhook_endpoints.signing_secret_enc" });
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    sq.exec("CREATE TABLE webhook_endpoints (id TEXT PRIMARY KEY, org_id TEXT NOT NULL, signing_secret_enc TEXT NOT NULL)");
    const spec = [{ table: "webhook_endpoints", column: "signing_secret_enc", ignoreValues: ["[REDACTED]"] }];
    // Many "nothing stored" rows first: they used to fill every bounded batch.
    for (let i = 0; i < 6; i++) sq.prepare("INSERT INTO webhook_endpoints (id, org_id, signing_secret_enc) VALUES (?, 'org_a', '[REDACTED]')").run(`a_${i}`);
    for (let i = 0; i < 2; i++) sq.prepare("INSERT INTO webhook_endpoints (id, org_id, signing_secret_enc) VALUES (?, 'org_a', ?)").run(`b_${i}`, foreign);
    sq.prepare("INSERT INTO webhook_endpoints (id, org_id, signing_secret_enc) VALUES ('c_0', 'org_a', ?)").run(await encryptAesGcm("whsec_v1", SIGNING));
    const run = () => sweepEncryptedColumns(db, SIGNING, spec, { batchSize: 2, maxRowsPerColumn: 2 });

    const r1 = await run();
    expect(r1).toMatchObject({ scanned: 2, failed: 2, upgraded: 0 }); // b_0, b_1 (the [REDACTED] rows are never read)
    const r2 = await run();
    expect(r2).toMatchObject({ upgraded: 1 }); // the cursor moved on to c_0
    const cRow = (sq.prepare("SELECT signing_secret_enc AS v FROM webhook_endpoints WHERE id = 'c_0'").get() as { v: string }).v;
    expect(await decryptField(cRow, SIGNING, { orgId: "org_a", purpose: "webhook_endpoints.signing_secret_enc" })).toBe("whsec_v1");
    const r3 = await run(); // a new pass: the undecryptable rows are passed over, not decrypted again
    expect(r3).toMatchObject({ failed: 0, skippedUndecryptable: 2 });
    const status = await dataEncryptionStatus(db, SIGNING, spec);
    expect(status.columns[0]).toMatchObject({ undecryptable: 2, v1: 0, plaintext: 0, staleKey: 2 });

    // A keyring change (new key added) retries them once.
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2, DATA_ENCRYPTION_KEY_PREVIOUS: DATA_KEY });
    const r4 = await run();
    const r5 = await run();
    expect(r4.failed + r5.failed).toBe(2);
  });

  it("reports what is left per column and when DATA_ENCRYPTION_KEY_PREVIOUS can be retired", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    sq.prepare("INSERT INTO programs (id, org_id, name, slug, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prog_1', 'org_a', 'P', 'p', 'active', 'USD', 'https://a.example', 1, 1)").run();
    sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, stripe_secret_key_enc, wise_api_token_enc, paypal_client_secret_enc, updated_at) VALUES ('prog_1', 'org_a', ?, ?, 'v2.0123456789ab.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA', 1)").run(
      await encryptField("rk_live_a", SIGNING, STRIPE),
      await encryptAesGcm("wise_v1", SIGNING),
    );
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2, DATA_ENCRYPTION_KEY_PREVIOUS: DATA_KEY });
    const before = await dataEncryptionStatus(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS);
    expect(before.previousKid).not.toBeNull();
    expect(before.totals).toMatchObject({ previousKey: 1, staleKey: 1, v1: 1, unknownKey: 1 });
    expect(before.previousKeyRetirable).toBe(false);
    await sweepEncryptedColumns(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS);
    const after = await dataEncryptionStatus(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS);
    expect(after.totals).toMatchObject({ previousKey: 0, staleKey: 0, v1: 0, unknownKey: 1 });
    expect(after.previousKeyRetirable).toBe(true);
    // Without a previous key there is nothing to retire.
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY_2 });
    expect((await dataEncryptionStatus(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS)).previousKeyRetirable).toBeNull();
  });
});

describe("v1 legacy values and SIGNING_SECRET whitespace", () => {
  it("opens v1 values keyed by the untrimmed SIGNING_SECRET (trimmed tried first); other secrets still fail", async () => {
    const raw = `${SIGNING}\n`;
    configureDataEncryption({ SIGNING_SECRET: raw, DATA_ENCRYPTION_KEY: DATA_KEY });
    const untrimmed = await encryptAesGcm("sk_live_untrimmed", raw);
    const trimmed = await encryptAesGcm("sk_live_trimmed", SIGNING);
    expect(await decryptFieldDetailed(untrimmed, raw, STRIPE)).toEqual({ value: "sk_live_untrimmed", status: "legacy_v1" });
    expect(await decryptFieldDetailed(trimmed, raw, STRIPE)).toEqual({ value: "sk_live_trimmed", status: "legacy_v1" });
    // A caller holding the trimmed handle still finds the raw value the Worker registered.
    expect(await decryptField(untrimmed, SIGNING, STRIPE)).toBe("sk_live_untrimmed");
    // Only whitespace variants of this deployment's secret are tried.
    expect(await decryptField(await encryptAesGcm("x", "another-secret"), raw, STRIPE)).toBeNull();
  });
});

describe("imports keep only ciphertext that opens for the target org", () => {
  async function setup() {
    vi.spyOn(console, "log").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    const enc = (v: string, orgId: string, purpose: string) => encryptField(v, SIGNING, { orgId, purpose });
    const bundle = {
      programs: [{ id: "prog_t", name: "P", slug: "p", status: "active", currency: "USD", primary_landing_url: "https://a.example", created_at: 1, updated_at: 1 }],
      payout_rail_configs: [
        {
          program_id: "prog_t",
          stripe_secret_key_enc: "rk_live_attacker_plaintext",
          stripe_key_kind: "restricted",
          wise_api_token_enc: await enc("wise_ok", "org_t", "payout_rail_configs.wise_api_token_enc"),
          paypal_client_secret_enc: await enc("pp_other", "org_other", "payout_rail_configs.paypal_client_secret_enc"),
          updated_at: 1,
        },
      ],
      program_guardrails: [{ program_id: "prog_t", identify_secret_enc: await encryptAesGcm("idsec_v1", SIGNING), updated_at: 1 }],
      webhook_endpoints: [
        { id: "we_1", program_id: "prog_t", url: "https://hooks.example/x", signing_secret_enc: "whsec_plain", subscribed_events_json: "[]", created_at: 1 },
        {
          id: "we_2",
          program_id: "prog_t",
          url: "https://hooks.example/y",
          signing_secret_enc: await enc("whsec_ok", "org_t", "webhook_endpoints.signing_secret_enc"),
          subscribed_events_json: "[]",
          created_at: 1,
        },
      ],
    } as Record<string, Record<string, unknown>[]>;
    return { sq, db, bundle };
  }

  it("drops plaintext, v1 and another org's ciphertext (and the derived Stripe key kind); keeps valid v2 for the target", async () => {
    const { sq, db, bundle } = await setup();
    await importOrgDataBundle(db, "org_t", bundle, { signingSecret: SIGNING });
    const rail = sq.prepare("SELECT * FROM payout_rail_configs WHERE program_id = 'prog_t'").get() as Record<string, string | null>;
    expect(rail.stripe_secret_key_enc).toBeNull();
    expect(rail.stripe_key_kind).toBeNull();
    expect(rail.paypal_client_secret_enc).toBeNull();
    expect(await decryptField(rail.wise_api_token_enc, SIGNING, { orgId: "org_t", purpose: "payout_rail_configs.wise_api_token_enc" })).toBe("wise_ok");
    const guard = sq.prepare("SELECT identify_secret_enc AS v FROM program_guardrails WHERE program_id = 'prog_t'").get() as { v: string | null };
    expect(guard.v).toBeNull(); // v1: dropped
    const hooks = sq.prepare("SELECT id, signing_secret_enc AS v FROM webhook_endpoints ORDER BY id").all() as Array<{ id: string; v: string }>;
    expect(hooks[0]!.v).toBe("[REDACTED]");
    expect(await decryptField(hooks[1]!.v, SIGNING, { orgId: "org_t", purpose: "webhook_endpoints.signing_secret_enc" })).toBe("whsec_ok");

    // The sweep therefore has no planted plaintext to turn into a secret.
    const res = await sweepEncryptedColumns(db, SIGNING, DATA_PLANE_ENCRYPTED_COLUMNS);
    expect(res.plaintextEncrypted).toBe(0);
  });

  it("without the deployment's key every imported encrypted value is dropped", async () => {
    const { sq, db, bundle } = await setup();
    await importOrgDataBundle(db, "org_t", bundle);
    const rail = sq.prepare("SELECT wise_api_token_enc AS v FROM payout_rail_configs WHERE program_id = 'prog_t'").get() as { v: string | null };
    expect(rail.v).toBeNull();
  });

  it("a dropped value never overwrites the secret the target row already has", async () => {
    const { sq, db, bundle } = await setup();
    await importOrgDataBundle(db, "org_t", bundle, { signingSecret: SIGNING });
    const mine = await encryptField("rk_live_mine", SIGNING, { orgId: "org_t", purpose: "payout_rail_configs.stripe_secret_key_enc" });
    sq.prepare("UPDATE payout_rail_configs SET stripe_secret_key_enc = ? WHERE program_id = 'prog_t'").run(mine);
    await importOrgDataBundle(db, "org_t", bundle, { signingSecret: SIGNING });
    const rail = sq.prepare("SELECT stripe_secret_key_enc AS v FROM payout_rail_configs WHERE program_id = 'prog_t'").get() as { v: string };
    expect(rail.v).toBe(mine);
  });
});

describe("re-importing an export keeps partners' two-factor", () => {
  it("an export without two-factor secrets never switches two-factor off on existing partners; new partners start without it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    sq.prepare("INSERT INTO programs (id, org_id, name, slug, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prog_t', 'org_t', 'P', 'p', 'active', 'USD', 'https://a.example', 1, 1)").run();
    const secret = await encryptField("JBSWY3DPEHPK3PXP", SIGNING, { orgId: "org_t", purpose: "affiliates.totp_secret_enc" });
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, totp_secret_enc, totp_enabled_at, totp_recovery_json, totp_last_step, created_at) VALUES ('aff_2fa', 'org_t', 'prog_t', 'maya', 'maya@x.test', 'maya@x.test', 'Maya', 'active', ?, 111, '[\"h\"]', 7, 1)",
    ).run(secret);
    // What an export carries: no secret, and the two-factor settings blanked.
    const partner = (id: string, handle: string) => ({
      id, program_id: "prog_t", referral_handle: handle, email: `${handle}@x.test`, normalized_email: `${handle}@x.test`, display_name: handle, status: "active",
      totp_secret_enc: null, totp_enabled_at: null, totp_recovery_json: null, totp_last_step: null, created_at: 1,
    });
    await importOrgDataBundle(db, "org_t", { affiliates: [partner("aff_2fa", "maya"), partner("aff_new", "neo")] } as never, { signingSecret: SIGNING });
    const kept = sq.prepare("SELECT totp_secret_enc, totp_enabled_at, totp_recovery_json, totp_last_step FROM affiliates WHERE id = 'aff_2fa'").get() as Record<string, unknown>;
    expect(kept).toEqual({ totp_secret_enc: secret, totp_enabled_at: 111, totp_recovery_json: '["h"]', totp_last_step: 7 });
    const fresh = sq.prepare("SELECT totp_secret_enc, totp_enabled_at FROM affiliates WHERE id = 'aff_new'").get() as Record<string, unknown>;
    expect(fresh).toEqual({ totp_secret_enc: null, totp_enabled_at: null });
  });
});

describe("the sweep never skips a row whose update failed", () => {
  it("a write error leaves the cursor before that row, so the next run retries it and the plaintext migration isn't recorded early", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    sq.prepare("INSERT INTO programs (id, org_id, name, slug, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prog_t', 'org_t', 'P', 'p', 'active', 'USD', 'https://a.example', 1, 1)").run();
    sq.prepare("INSERT INTO webhook_endpoints (id, org_id, program_id, url, signing_secret_enc, subscribed_events_json, created_at) VALUES ('we_a', 'org_t', 'prog_t', 'https://h.example/a', 'whsec_plain_a', '[]', 1)").run();
    // One UPDATE fails (transient D1 error), the rest work.
    let failOnce = true;
    const flaky = {
      ...db,
      prepare: (sql: string) => {
        const st = db.prepare(sql);
        if (failOnce && /^UPDATE webhook_endpoints SET signing_secret_enc/.test(sql)) {
          failOnce = false;
          return { ...st, bind: (...a: unknown[]) => ({ ...st.bind(...a), run: async () => { throw new Error("D1_ERROR: transient"); } }) };
        }
        return st;
      },
    } as unknown as typeof db;
    const spec = DATA_PLANE_ENCRYPTED_COLUMNS.filter((c) => c.table === "webhook_endpoints" && c.column === "signing_secret_enc");
    await sweepEncryptedColumns(flaky, SIGNING, spec);
    expect((sq.prepare("SELECT signing_secret_enc AS v FROM webhook_endpoints").get() as { v: string }).v).toBe("whsec_plain_a");
    // Next run: the row is retried and encrypted.
    await sweepEncryptedColumns(db, SIGNING, spec);
    const v = (sq.prepare("SELECT signing_secret_enc AS v FROM webhook_endpoints").get() as { v: string }).v;
    expect(await decryptField(v, SIGNING, { orgId: "org_t", purpose: "webhook_endpoints.signing_secret_enc" })).toBe("whsec_plain_a");
  });
});

describe("merchant payout keys: decrypted only for a live batch, audited once per batch", () => {
  it("a live BYOK batch writes one payout_credentials.decrypted audit row (names only); a test batch writes none", async () => {
    configureDataEncryption({ SIGNING_SECRET: SIGNING, DATA_ENCRYPTION_KEY: DATA_KEY });
    const { sq, db } = createMemoryD1();
    await applyDataPlaneSchema(db);
    const org = "org_default";
    sq.prepare("INSERT INTO programs (id, org_id, name, slug, status, currency, primary_landing_url, created_at, updated_at) VALUES ('prog_1', ?, 'P', 'p', 'active', 'USD', 'https://a.example', 1, 1)").run(org);
    sq.prepare("INSERT INTO payout_rail_configs (program_id, org_id, execution_mode, require_verified_tax_form, stripe_secret_key_enc, updated_at) VALUES ('prog_1', ?, 'self_managed_api', 0, ?, 1)").run(
      org,
      await encryptField("rk_live_merchant_key", SIGNING, { orgId: org, purpose: "payout_rail_configs.stripe_secret_key_enc" }),
    );
    sq.prepare(
      "INSERT INTO affiliates (id, org_id, program_id, referral_handle, email, normalized_email, display_name, status, payout_method_type, payout_details_encrypted, created_at) VALUES ('aff_1', ?, 'prog_1', 'maya', 'maya@creator.test', 'maya@creator.test', 'Maya', 'active', 'stripe_connect', ?, 1)",
    ).run(org, await encryptField("acct_maya123", SIGNING, { orgId: org, purpose: "affiliates.payout_details_encrypted" }));
    const calls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL) => {
      calls.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ id: "tr_1" }), { status: 200 });
    }) as typeof fetch;
    const run = async (batchId: string, env: "live" | "test") => {
      sq.prepare(
        "INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, ?, 'prog_1', ?, 'USD', 'self_managed_api', 'processing', 2, 10000, 1)",
      ).run(batchId, org, env);
      return executeMerchantByokBatch({
        db: db as never,
        signingSecret: SIGNING,
        orgId: org,
        programId: "prog_1",
        batchId,
        items: [
          { payoutItemId: `${batchId}_a`, affiliateId: "aff_1", amountMinor: 5000, currency: "USD", payoutRail: "stripe_connect", recipientEmail: "maya@creator.test" },
          { payoutItemId: `${batchId}_b`, affiliateId: "aff_1", amountMinor: 5000, currency: "USD", payoutRail: "stripe_connect", recipientEmail: "maya@creator.test" },
        ],
        fetchImpl,
        requireVerifiedTaxForm: false,
      });
    };
    await run("pb_test", "test");
    expect(sq.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'payout_credentials.decrypted'").get()).toEqual({ n: 0 });
    await run("pb_live", "live");
    expect(calls.some((u) => u.includes("/v1/transfers"))).toBe(true);
    const rows = sq.prepare("SELECT target_id, diff_json FROM audit_logs WHERE action = 'payout_credentials.decrypted'").all() as Array<{ target_id: string; diff_json: string }>;
    expect(rows).toHaveLength(1); // one per batch, not per item
    expect(rows[0]!.target_id).toBe("pb_live");
    expect(rows[0]!.diff_json).toContain("stripe");
    expect(rows[0]!.diff_json).not.toContain("rk_live_merchant_key");
  });
});
