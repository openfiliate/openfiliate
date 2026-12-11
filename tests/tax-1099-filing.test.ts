/**
 * 1099-NEC e-filing (gap 6): brands file 1099-NEC for their US partners through the e-file provider
 * (TaxBandits sandbox, mocked here) instead of exporting a CSV.
 * - rules: $2,000 threshold from tax year 2026, cash basis by payment date in the payer's time zone,
 *   currencies converted to USD, PayPal/Stripe Connect (1099-K) excluded, W-8 / corporations / missing
 *   W-9 flagged; TINs masked everywhere; provider statuses mapped.
 * - provider client: OAuth JWS, create + transmit, status, error redaction.
 * - routes: permission + attestation, idempotent submission, status refresh, corrections, test-mode
 *   guard, feature hidden without credentials, partner e-delivery consent and copy download.
 */
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => {
  class Base {
    ctx: unknown;
    env: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  }
  return { DurableObject: Base, WorkflowEntrypoint: Base, WorkerEntrypoint: Base };
});

import {
  aggregate1099PaymentsUsd,
  classify1099Recipient,
  form1099NecDueDate,
  get1099NecFilingThresholdUsdMinor,
  isPlausibleUsTin,
  maskTinLast4,
  normalizeProviderFilingStatus,
  parseUsAddressLine,
  redactTins,
  signPayloadToken,
  splitIndividualName,
  tax1099FilingKey,
  verifyBalancedLines,
  type JournalLine,
} from "../packages/core/src/index.js";
import { CouponCoordinatorDO } from "../packages/durable-objects/src/index.js";
import { applyDataPlaneSchema } from "../packages/db/src/index.js";
import {
  buildTaxBanditsJws,
  resetTax1099ProviderTokensForTests,
  resolveTax1099Provider,
  Tax1099ProviderError,
} from "../packages/api-engine/src/tax-1099-providers.js";

const PARTNER_TIN = "521446781";
const PAYER_EIN = "274567891";

// ---------------------------------------------------------------------------------------------
// Mocked TaxBandits sandbox
// ---------------------------------------------------------------------------------------------

type Captured = { url: string; method: string; headers: Record<string, string>; body: any };

function mockTaxBandits() {
  const calls: Captured[] = [];
  const records = new Map<string, { status: string }>();
  let n = 0;
  const state = { failCreate: false, statusOverride: null as string | null, loseTransmitReply: false };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method: init?.method ?? "GET", headers, body });
    const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    if (url.startsWith("https://testoauth.expressauth.net/v2/tbsauth") || url.startsWith("https://oauth.expressauth.net/v2/tbsauth")) {
      return json(200, { StatusCode: 200, AccessToken: "tb_access_token", TokenType: "Bearer", ExpiresIn: 3600 });
    }
    if (url.includes("/v2.0.0/Form1099NEC/Create") || url.includes("/v2.0.0/Form1099NECCorrection/Create")) {
      if (state.failCreate) return json(400, { Errors: [{ Name: "TIN", Message: `Recipient TIN ${PARTNER_TIN.slice(0, 3)}-${PARTNER_TIN.slice(3, 5)}-${PARTNER_TIN.slice(5)} is invalid` }] });
      const sub = `sub_${++n}`;
      return json(200, {
        SubmissionId: sub,
        BusinessId: "biz_1",
        Form1099Records: {
          SuccessRecords: body.ReturnData.map((r: any) => {
            const recordId = `rec_${r.SequenceId}`;
            records.set(recordId, { status: "CREATED" });
            return { SequenceId: r.SequenceId, RecordId: recordId, Federal: { Status: "CREATED", Errors: null } };
          }),
          ErrorRecords: null,
        },
      });
    }
    if (url.includes("/v2.0.0/Form1099/transmit")) {
      // The provider sends the forms, but its reply never arrives.
      if (state.loseTransmitReply) {
        for (const id of body.RecordIds) records.set(id, { status: "TRANSMITTED" });
        return json(504, { Errors: [{ Message: "Gateway timeout" }] });
      }
      return json(200, {
        Form1099Records: body.RecordIds.map((id: string) => {
          records.set(id, { status: "TRANSMITTED" });
          return { RecordId: id, FederalStatus: { Status: "TRANSMITTED" } };
        }),
      });
    }
    if (url.includes("/v2.0.0/Form1099/status")) {
      const ids = new URL(url).searchParams.get("recordIds")!.split(",");
      return json(200, { Form1099Records: ids.map((id) => ({ RecordId: id, FederalStatus: { Status: state.statusOverride ?? records.get(id)?.status ?? "TRANSMITTED", Errors: null } })) });
    }
    if (url.includes("/v2.0.0/Form1099/requestpdfurls")) {
      const id = new URL(url).searchParams.get("RecordId");
      return json(200, { Form1099Records: [{ RecordId: id, Status: "SUCCESS", CopyB: { MaskedPath: `https://files.taxbandits.test/${id}-b.pdf` }, CopyC: { MaskedPath: `https://files.taxbandits.test/${id}-c.pdf` } }] });
    }
    if (url.startsWith("https://files.taxbandits.test/")) {
      return new Response(new TextEncoder().encode("%PDF-1.7 fake"), { status: 200, headers: { "content-type": "application/pdf" } });
    }
    return json(404, { Errors: [{ Message: "unexpected call" }] });
  });
  return { fetchMock, calls, records, state };
}

// ---------------------------------------------------------------------------------------------
// App harness (self-host app, in-memory D1)
// ---------------------------------------------------------------------------------------------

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
      batch: async (stmts: Array<{ run: () => Promise<unknown> }>) => Promise.all(stmts.map((s) => s.run())),
    } as unknown as D1Database,
  };
}

function createDoSqlCtx() {
  const sq = new DatabaseSync(":memory:");
  const empty = { toArray: () => [], one: () => ({}), [Symbol.iterator]: () => [][Symbol.iterator]() };
  return {
    storage: {
      sql: {
        exec: (query: string, ...bindings: unknown[]) => {
          const trimmed = query.trim();
          const isSelect = /^(SELECT|PRAGMA|WITH)\b/i.test(trimmed) || /\bRETURNING\b/i.test(trimmed);
          const norm = bindings.map((b) => (b === undefined ? null : b)) as never[];
          if (!isSelect && norm.length === 0 && trimmed.includes(";")) {
            sq.exec(trimmed);
            return empty;
          }
          const stmt = sq.prepare(trimmed);
          if (isSelect) {
            const rows = stmt.all(...norm) as Array<Record<string, unknown>>;
            return { toArray: () => rows, one: () => rows[0], [Symbol.iterator]: () => rows[Symbol.iterator]() };
          }
          stmt.run(...norm);
          return empty;
        },
      },
      transactionSync: <T>(fn: () => T): T => fn(),
    },
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
    waitUntil: () => {},
  };
}

const SIGNING = "tax_1099_filing_test_secret_32_bytes!!";

async function setupApp(envExtra: Record<string, string> = {}) {
  const selfHostMod = await import("../apps/self-host/src/index.ts");
  const { db, sq } = createMemoryD1();
  await applyDataPlaneSchema(db);
  const ledgerStub = {
    postTransaction: async (_o: string, _p: string, tx: { txId: string; lines: JournalLine[] }) => {
      verifyBalancedLines(tx.lines);
      return { seq: 1, txId: tx.txId, duplicate: false };
    },
    flushOutboxToD1: async () => 1,
    getAffiliateBalance: async (_a: string, currency: string) => ({ currency, pendingMinor: 0, payableMinor: 0, lockedMinor: 0, lifetimePaidMinor: 0, lastSeq: 1 }),
    auditLedgerIntegrity: async () => ({ balanced: true, totalDebitsMinor: 0, totalCreditsMinor: 0, transactionCount: 1 }),
    listEligiblePayables: async () => [],
  };
  const wrapDo = (stub: unknown) => ({ idFromName: (n: string) => ({ toString: () => n }), get: () => stub, getByName: () => stub }) as never;
  const env = {
    DB: db,
    LEDGER_DO: wrapDo(ledgerStub),
    COUPON_DO: wrapDo(new CouponCoordinatorDO(createDoSqlCtx() as never, {} as never)),
    LIVE_DO: wrapDo({ broadcastEvent: async () => {} }),
    SIGNING_SECRET: SIGNING,
    ...envExtra,
  };
  const execCtx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;
  const call = (path: string, init: RequestInit = {}) => selfHostMod.default.fetch(new Request(`https://aff.acme.io${path}`, init), env as never, execCtx);
  const now = Date.now();
  const tokens: Record<string, string> = {};
  for (const role of ["owner", "admin", "finance", "viewer"]) {
    const id = `adm_t99_${role}`;
    await db
      .prepare("INSERT INTO admin_users (id, org_id, email, password_hash, full_name, role, session_version, created_at) VALUES (?, 'org_default', ?, 'hash', 'X', ?, 1, ?)")
      .bind(id, `${id}@acme.io`, role, now)
      .run();
    tokens[role] = await signPayloadToken({ sub: id, orgId: "org_default", role, scope: "merchant_session", ver: 1, iat: now, exp: now + 3600_000 }, SIGNING);
  }
  // Brand calls default to live mode; `useEnv("test")` switches them to test mode (sandbox filing).
  let envMode: "live" | "test" = "live";
  const useEnv = (m: "live" | "test") => {
    envMode = m;
  };
  const H = (role = "owner", extra: Record<string, string> = {}) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${tokens[role]}`,
    ...(envMode === "test" ? { "X-OpenFiliate-Env": "test" } : {}),
    ...extra,
  });
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = H()) => {
    const res = await call(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json: Record<string, any> = {};
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    return { status: res.status, text, json, headers: res.headers };
  };
  return { db, sq, call, send, H, useEnv };
}

type App = Awaited<ReturnType<typeof setupApp>>;

async function seedProgram(t: App, opts: { payEnv?: "live" | "test" } = {}) {
  const payEnv = opts.payEnv ?? "live";
  const prog = await t.send("POST", "/v1/programs", { name: "Acme Tax", slug: "acme-tax", primaryLandingUrl: "https://acme.io", holdWindowDays: 0 });
  expect(prog.status).toBe(201);
  const programId = prog.json.data.id as string;
  const mk = async (handle: string, email: string) => {
    const a = await t.send("POST", "/v1/affiliates", { programId, email, displayName: handle, referralHandle: handle, status: "active" });
    expect(a.status).toBe(201);
    return a.json.data.id as string;
  };
  const ids = {
    maya: await mk("maya", "maya@creator.io"), // US W-9, paid $2,500 by bank: eligible
    low: await mk("lowpaid", "low@creator.io"), // US W-9, paid $1,999.99: below threshold
    pp: await mk("ppuser", "pp@creator.io"), // US W-9, paid only via PayPal: 1099-K
    nokw9: await mk("now9", "now9@creator.io"), // paid, no W-9
    intl: await mk("intl", "intl@creator.io"), // W-8BEN
    corp: await mk("corp", "corp@creator.io"), // C corporation
    eur: await mk("eurpaid", "eur@creator.io"), // paid in EUR, over the threshold once converted
  };
  const portal = async (affiliateId: string) => ({
    "Content-Type": "application/json",
    Authorization: `Bearer ${await signPayloadToken({ sub: affiliateId, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 3600_000 }, SIGNING)}`,
  });
  const w9 = async (affiliateId: string, extra: Record<string, unknown> = {}) => {
    const r = await t.send(
      "PUT",
      "/portal/api/tax-profile",
      { legalName: "Maya Q Lopez", entityType: "individual", countryCode: "US", taxFormType: "W9", fullTin: PARTNER_TIN, addressLine: "12 Main St, Apt 4, Austin, TX 78701", electronicSignature: "Maya Q Lopez", ...extra },
      await portal(affiliateId),
    );
    expect(r.status).toBe(200);
  };
  await w9(ids.maya);
  await w9(ids.low, { legalName: "Low Paid" });
  await w9(ids.pp, { legalName: "Pay Pal User" });
  await w9(ids.corp, { legalName: "Corp Inc", entityType: "c_corporation" });
  await w9(ids.eur, { legalName: "Euro Paid" });
  const w8 = await t.send(
    "PUT",
    "/portal/api/tax-profile",
    { legalName: "Intl Person", entityType: "individual", countryCode: "DE", taxFormType: "W8BEN", fullTin: "DE12345678", electronicSignature: "Intl Person" },
    await portal(ids.intl),
  );
  expect(w8.status).toBe(200);

  // Payments (settled payout items). The tax year follows the payment date in New York time.
  let seq = 0;
  const pay = async (affiliateId: string, amountMinor: number, settledAtIso: string, rail = "ach", currency = "USD", withheld = 0, env: string = payEnv) => {
    const batch = `pb_t99_${++seq}`;
    await t.db
      .prepare("INSERT INTO payout_batches (id, org_id, program_id, env_mode, currency, execution_mode, status, affiliate_count, total_amount_minor, created_at) VALUES (?, 'org_default', ?, ?, ?, 'manual_export', 'completed', 1, ?, ?)")
      .bind(batch, programId, env, currency, amountMinor, Date.parse(settledAtIso))
      .run();
    await t.db
      .prepare("INSERT INTO payout_items (id, org_id, batch_id, affiliate_id, currency, amount_minor, tax_withheld_minor, payout_rail, status, created_at, settled_at) VALUES (?, 'org_default', ?, ?, ?, ?, ?, ?, 'settled', ?, ?)")
      .bind(`pi_t99_${seq}`, batch, affiliateId, currency, amountMinor, withheld, rail, Date.parse(settledAtIso), Date.parse(settledAtIso))
      .run();
  };
  await pay(ids.maya, 150_000, "2026-03-10T15:00:00Z");
  // Dec 31, 2026 at 10 pm in New York is still 2026 although it is Jan 1 in UTC.
  await pay(ids.maya, 100_000, "2027-01-01T03:00:00Z");
  // Dec 31, 2025 at 10 pm in New York: tax year 2025, not counted.
  await pay(ids.maya, 999_000, "2026-01-01T03:00:00Z");
  await pay(ids.low, 199_999, "2026-05-01T12:00:00Z");
  await pay(ids.pp, 900_000, "2026-05-01T12:00:00Z", "paypal");
  await pay(ids.nokw9, 300_000, "2026-05-01T12:00:00Z");
  await pay(ids.intl, 500_000, "2026-05-01T12:00:00Z");
  await pay(ids.corp, 500_000, "2026-05-01T12:00:00Z");
  await pay(ids.eur, 200_000, "2026-06-01T12:00:00Z", "wise", "EUR");
  // A payout in the other mode never counts (a test-mode payout never counts in live mode).
  await pay(ids.low, 900_000, "2026-05-02T12:00:00Z", "ach", "USD", 0, payEnv === "live" ? "test" : "live");
  return { programId, ids, portal };
}

const ATTEST = { accepted: true, signerName: "Ana Owner", signerTitle: "CEO" };
const SANDBOX = { TAXBANDITS_CLIENT_ID: "tb_client", TAXBANDITS_CLIENT_SECRET: "tb_secret_value", TAXBANDITS_USER_TOKEN: "tb_user_token", TAXBANDITS_ENV: "sandbox" };

let realFetch: typeof fetch;
beforeEach(() => {
  realFetch = globalThis.fetch;
  resetTax1099ProviderTokensForTests();
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

// ---------------------------------------------------------------------------------------------

describe("1099-NEC rules", () => {
  it("uses $2,000 from tax year 2026 and $600 before, due Jan 31 (next business day)", () => {
    expect(get1099NecFilingThresholdUsdMinor(2025)).toBe(60_000);
    expect(get1099NecFilingThresholdUsdMinor(2026)).toBe(200_000);
    expect(form1099NecDueDate(2026)).toBe("2027-02-01"); // Jan 31, 2027 is a Sunday
    expect(form1099NecDueDate(2025)).toBe("2026-02-02"); // Jan 31, 2026 is a Saturday
    expect(form1099NecDueDate(2027)).toBe("2028-01-31");
  });

  it("aggregates per currency into USD, separating PayPal / Stripe Connect (1099-K) and withholding", () => {
    const agg = aggregate1099PaymentsUsd([
      { currency: "USD", amountMinor: 100_000, taxWithheldMinor: 24_000, rail: "ach" },
      { currency: "usd", amountMinor: 50_000, taxWithheldMinor: 0, rail: "wise" },
      { currency: "USD", amountMinor: 70_000, taxWithheldMinor: 0, rail: "paypal" },
      { currency: "USD", amountMinor: 30_000, taxWithheldMinor: 0, rail: "stripe_connect" },
      { currency: "EUR", amountMinor: 100_000, taxWithheldMinor: 0, rail: "wise" },
      { currency: "XXX", amountMinor: 100_000, taxWithheldMinor: 0, rail: "wise" },
    ]);
    expect(agg.tpsoUsdMinor).toBe(100_000);
    expect(agg.box4UsdMinor).toBe(24_000);
    expect(agg.box1UsdMinor).toBeGreaterThan(150_000 + 100_000); // EUR is worth more than USD
    expect(agg.currencies).toEqual(["EUR", "USD", "XXX"]);
    expect(agg.unconvertibleCurrencies).toEqual(["XXX"]);
  });

  it("classifies: eligible, below threshold, 1099-K only, foreign, corporation, missing W-9 / TIN / address, withholding", () => {
    const base = {
      box1UsdMinor: 250_000,
      box4UsdMinor: 0,
      tpsoUsdMinor: 0,
      thresholdUsdMinor: 200_000,
      taxFormType: "W9",
      taxStatus: "verified",
      countryCode: "US",
      entityType: "individual",
      llcTaxClassification: null,
      hasFullTin: true,
      addressComplete: true,
    };
    expect(classify1099Recipient(base)).toMatchObject({ status: "eligible", reportable: true, fileable: true });
    expect(classify1099Recipient({ ...base, box1UsdMinor: 199_999 }).status).toBe("below_threshold");
    // Workspace-wide payments to the same payee count toward the threshold.
    expect(classify1099Recipient({ ...base, box1UsdMinor: 150_000, payerWideBox1UsdMinor: 210_000 }).status).toBe("eligible");
    expect(classify1099Recipient({ ...base, box1UsdMinor: 0, tpsoUsdMinor: 900_000 })).toMatchObject({ status: "tpso_only", reportable: false });
    expect(classify1099Recipient({ ...base, tpsoUsdMinor: 10 }).flags).toContain("tpso_payments_excluded");
    expect(classify1099Recipient({ ...base, taxFormType: "W8BEN", countryCode: "DE" }).status).toBe("foreign_not_reportable");
    expect(classify1099Recipient({ ...base, entityType: "llc", llcTaxClassification: "S" }).status).toBe("exempt_corporation");
    expect(classify1099Recipient({ ...base, entityType: "llc", llcTaxClassification: "P" }).status).toBe("eligible");
    expect(classify1099Recipient({ ...base, taxFormType: null, countryCode: null })).toMatchObject({ status: "missing_w9", reportable: true, fileable: false });
    expect(classify1099Recipient({ ...base, taxStatus: "pending_review" }).status).toBe("w9_not_verified");
    expect(classify1099Recipient({ ...base, hasFullTin: false }).status).toBe("missing_tin");
    expect(classify1099Recipient({ ...base, addressComplete: false }).status).toBe("incomplete_address");
    // Any backup withholding needs a form, whatever the amount.
    expect(classify1099Recipient({ ...base, box1UsdMinor: 10_000, box4UsdMinor: 2_400 })).toMatchObject({ status: "eligible", flags: ["backup_withholding"] });
    expect(classify1099Recipient({ ...base, excludedByBrand: true }).status).toBe("excluded_by_brand");
  });

  it("masks and validates TINs, and redacts them from provider text", () => {
    expect(maskTinLast4("6781")).toBe("***-**-6781");
    expect(maskTinLast4(PARTNER_TIN)).toBe("***-**-6781");
    expect(maskTinLast4("12")).toBeNull();
    expect(isPlausibleUsTin(PARTNER_TIN, "SSN")).toBe(true);
    expect(isPlausibleUsTin("000123456", "SSN")).toBe(false);
    expect(isPlausibleUsTin("666123456", "SSN")).toBe(false);
    expect(isPlausibleUsTin("123456789", "SSN")).toBe(false);
    expect(isPlausibleUsTin(PAYER_EIN, "EIN")).toBe(true);
    expect(isPlausibleUsTin("071234567", "EIN")).toBe(false);
    expect(redactTins("TIN 521-44-6781 and EIN 12-3456789 and 521446781 bad")).toBe("TIN ***-**-6781 and EIN ***-**-6789 and ***-**-6781 bad");
  });

  it("parses W-9 address lines and names; keys are deterministic; provider statuses map", () => {
    expect(parseUsAddressLine("12 Main St, Apt 4, Austin, TX 78701")).toEqual({ address1: "12 Main St", address2: "Apt 4", city: "Austin", state: "TX", zip: "78701" });
    expect(parseUsAddressLine("1 Main St, Austin TX")).toBeNull();
    expect(parseUsAddressLine("1 Rue X, Paris, ZZ 75001")).toBeNull();
    expect(splitIndividualName("Maria J. Garcia Jr.")).toEqual({ first: "Maria", middle: "J.", last: "Garcia", suffix: "Jr" });
    const k = { programId: "prg_1", taxYear: 2026, affiliateId: "aff_1", envMode: "live", kind: "original" as const, attempt: 0 };
    expect(tax1099FilingKey(k)).toBe(tax1099FilingKey({ ...k }));
    expect(tax1099FilingKey(k)).not.toBe(tax1099FilingKey({ ...k, attempt: 1 }));
    expect(normalizeProviderFilingStatus("ACCEPTED", "transmitted")).toBe("accepted");
    expect(normalizeProviderFilingStatus("accepted_with_errors", "transmitted")).toBe("accepted_with_errors");
    expect(normalizeProviderFilingStatus("YET_TO_RETRANSMIT", "transmitted")).toBe("rejected");
    expect(normalizeProviderFilingStatus("SOMETHING_NEW", "sent_to_agency")).toBe("sent_to_agency");
  });
});

describe("TaxBandits client (mocked sandbox)", () => {
  it("signs in with an HS256 JWS, creates, transmits and reads statuses; full TINs only go in the request body", async () => {
    const tb = mockTaxBandits();
    const provider = resolveTax1099Provider(SANDBOX, tb.fetchMock as unknown as typeof fetch)!;
    expect(provider.mode).toBe("sandbox");
    const payer = { legalName: "Acme Inc", ein: PAYER_EIN, address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" }, contactName: "Ana Owner", phone: "4155550100", email: "tax@acme.io", providerBusinessId: null };
    const form = { sequenceId: "t99_a", payeeRef: "aff_1", tinType: "SSN" as const, tin: PARTNER_TIN, isBusiness: false, name: "Maya Q Lopez", address: { address1: "12 Main St", city: "Austin", state: "TX", zip: "78701" }, email: "maya@creator.io", box1UsdMinor: 250_000, box4UsdMinor: 0, distribution: "online" as const };
    const created = await provider.createReturns(2026, payer, [form]);
    expect(created).toMatchObject({ submissionId: "sub_1", businessId: "biz_1", records: [{ sequenceId: "t99_a", recordId: "rec_t99_a", status: "CREATED" }] });
    const auth = tb.calls[0]!;
    expect(auth.url).toBe("https://testoauth.expressauth.net/v2/tbsauth");
    const [h, p] = auth.headers.Authentication!.split(".");
    expect(JSON.parse(Buffer.from(h!, "base64url").toString())).toEqual({ alg: "HS256", typ: "JWT" });
    expect(JSON.parse(Buffer.from(p!, "base64url").toString())).toMatchObject({ iss: "tb_client", sub: "tb_client", aud: "tb_user_token" });
    expect((await buildTaxBanditsJws("a", "b", "c", 1_000_000)).split(".")).toHaveLength(3);
    const create = tb.calls[1]!;
    expect(create.url).toBe("https://testapi.taxbandits.com/v2.0.0/Form1099NEC/Create");
    expect(create.headers.Authorization).toBe("Bearer tb_access_token");
    expect(create.body.SubmissionManifest).toMatchObject({ TaxYear: "2026", IsFederal: true });
    expect(create.body.ReturnHeader.Business.TINDetails).toEqual({ Format: "PLAIN_TIN", TINType: "EIN", TIN: "27-4567891" });
    const rd = create.body.ReturnData[0];
    expect(rd.Recipient.TINDetails.TIN).toBe("521-44-6781");
    expect(rd.Recipient.IndividualNm).toMatchObject({ FirstNm: "Maya", MiddleNm: "Q", LastNm: "Lopez" });
    expect(rd.NECFormData).toMatchObject({ NEC: 2500, FedTaxWH: 0 });
    expect(rd.ReturnManifest.DistributionDetails.DistributionType).toBe("ONLINE_ONLY");

    const transmitted = await provider.transmit("sub_1", ["rec_t99_a"]);
    expect(transmitted).toEqual([{ recordId: "rec_t99_a", status: "TRANSMITTED", message: null }]);
    tb.state.statusOverride = "ACCEPTED";
    expect((await provider.getStatus("sub_1", ["rec_t99_a"]))[0]!.status).toBe("ACCEPTED");
    // The token is reused within its lifetime.
    expect(tb.calls.filter((c) => c.url.includes("tbsauth"))).toHaveLength(1);
  });

  it("redacts TINs from provider errors and is off without credentials", async () => {
    const tb = mockTaxBandits();
    tb.state.failCreate = true;
    const provider = resolveTax1099Provider(SANDBOX, tb.fetchMock as unknown as typeof fetch)!;
    const err = await provider
      .createReturns(2026, { legalName: "Acme", ein: PAYER_EIN, address: { address1: "1 Market St", city: "SF", state: "CA", zip: "94105" }, contactName: null, phone: null, email: null, providerBusinessId: null }, [])
      .catch((e) => e);
    expect(err).toBeInstanceOf(Tax1099ProviderError);
    expect(err.message).toContain("***-**-6781");
    expect(err.message).not.toContain("521-44-6781");
    expect(resolveTax1099Provider({})).toBeNull();
    expect(resolveTax1099Provider({ ...SANDBOX, TAXBANDITS_ENV: "live" })!.mode).toBe("live");
  });
});

describe("1099-NEC filing routes", () => {
  it("hides filing when no provider is configured", async () => {
    const t = await setupApp();
    const { programId } = await seedProgram(t);
    const res = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
    expect(res.status).toBe(200);
    expect(res.json.data.provider).toEqual({ available: false });
    const filed = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, attestation: ATTEST });
    expect(filed.status).toBe(404);
    expect(filed.json.error.code).toBe("tax_filing_unavailable");
  });

  it("review list: totals by payment date, statuses, masked TINs only", async () => {
    const t = await setupApp(SANDBOX);
    const { programId, ids } = await seedProgram(t);
    const res = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
    expect(res.status).toBe(200);
    const d = res.json.data;
    expect(d).toMatchObject({ taxYear: 2026, thresholdUsdMinor: 200_000, dueDate: "2027-02-01", provider: { available: true, id: "taxbandits", mode: "sandbox" } });
    expect(d.pricing.chargedUsdMinor).toBe(0);
    const by = (id: string) => d.recipients.find((r: any) => r.affiliateId === id);
    expect(by(ids.maya)).toMatchObject({ status: "eligible", box1UsdMinor: 250_000, tinMasked: "***-**-6781", canFile: true, addressSource: "w9" });
    expect(by(ids.maya).address).toEqual({ address1: "12 Main St", address2: "Apt 4", city: "Austin", state: "TX", zip: "78701" });
    expect(by(ids.low)).toMatchObject({ status: "below_threshold", box1UsdMinor: 199_999 });
    expect(by(ids.pp)).toMatchObject({ status: "tpso_only", tpsoUsdMinor: 900_000, box1UsdMinor: 0 });
    expect(by(ids.nokw9)).toMatchObject({ status: "missing_w9", reportable: true, canFile: false });
    expect(by(ids.intl)).toMatchObject({ status: "foreign_not_reportable", reportable: false });
    expect(by(ids.corp).status).toBe("exempt_corporation");
    expect(by(ids.eur)).toMatchObject({ status: "eligible", currencies: ["EUR"] });
    expect(by(ids.eur).box1UsdMinor).toBeGreaterThan(200_000);
    expect(d.summary).toMatchObject({ readyToFile: 2, missingW9: 1, foreign: 1, tpsoOnly: 1, belowThreshold: 1, exempt: 1 });
    expect(res.text).not.toContain(PARTNER_TIN);
    expect(res.text).not.toContain("tin_encrypted");
    // A viewer (no payouts:execute) can't read it.
    expect((await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`, undefined, t.H("viewer"))).status).toBe(403);
  });

  it("payer EIN is stored encrypted and only shown as the last 4", async () => {
    const t = await setupApp(SANDBOX);
    const { programId } = await seedProgram(t);
    const bad = await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, { legalName: "Acme Inc", ein: "07-1234567", address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" } });
    expect(bad.status).toBe(400);
    const saved = await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, {
      legalName: "Acme Inc",
      ein: "27-4567891",
      address: { address1: "1 Market St", city: "San Francisco", state: "ca", zip: "94105" },
      contactName: "Ana Owner",
      phone: "415-555-0100",
      email: "tax@acme.io",
    });
    expect(saved.status).toBe(200);
    expect(saved.json.data).toMatchObject({ legalName: "Acme Inc", einMasked: "**-***7891", complete: true, address: { state: "CA" } });
    expect(saved.text).not.toContain(PAYER_EIN);
    const row = t.sq.prepare("SELECT ein_enc, ein_last4 FROM tax_payer_profiles WHERE program_id = ?").get(programId) as { ein_enc: string; ein_last4: string };
    expect(row.ein_last4).toBe("7891");
    expect(row.ein_enc.startsWith("v2.")).toBe(true);
    expect(row.ein_enc).not.toContain(PAYER_EIN);
    // Keeping the saved EIN when it is left out.
    const again = await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, { legalName: "Acme Inc.", address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" } });
    expect(again.json.data.einMasked).toBe("**-***7891");
    const audit = JSON.stringify(t.sq.prepare("SELECT * FROM audit_logs WHERE action LIKE 'tax_%'").all());
    expect(audit).toContain("tax_payer.updated");
    expect(audit).not.toContain(PAYER_EIN);
  });

  it("filing needs owner/admin, an attestation and a complete payer; files once (idempotent), then tracks status, corrects and serves PDFs", async () => {
    const tb = mockTaxBandits();
    globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
    const t = await setupApp(SANDBOX);
    // A sandbox provider files test-mode data only.
    const { programId, ids, portal } = await seedProgram(t, { payEnv: "test" });
    t.useEnv("test");
    const url = `/v1/programs/${programId}/tax-1099/file`;

    // Permission: viewer has no payouts:execute; finance has it but can't sign a federal filing.
    expect((await t.send("POST", url, { year: 2026, attestation: ATTEST }, t.H("viewer"))).status).toBe(403);
    const fin = await t.send("POST", url, { year: 2026, attestation: ATTEST }, t.H("finance"));
    expect(fin.status).toBe(403);
    expect(fin.json.error.code).toBe("forbidden_insufficient_role");
    // Attestation is required.
    const noAttest = await t.send("POST", url, { year: 2026 });
    expect(noAttest.status).toBe(400);
    expect(noAttest.json.error.code).toBe("attestation_required");
    expect((await t.send("POST", url, { year: 2026, attestation: { ...ATTEST, accepted: "yes" } })).json.error.code).toBe("attestation_required");
    // Payer details first.
    const noPayer = await t.send("POST", url, { year: 2026, attestation: ATTEST });
    expect(noPayer.status).toBe(409);
    expect(noPayer.json.error.code).toBe("payer_incomplete");
    expect(tb.calls).toHaveLength(0);

    await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, { legalName: "Acme Inc", ein: PAYER_EIN, address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" } });
    // The partner agrees to electronic delivery before filing.
    const consent = await t.send("PUT", "/portal/api/tax-1099/consent", { electronic: true }, await portal(ids.maya));
    expect(consent.status).toBe(200);
    // The brand corrects the other partner's name before filing (never the TIN).
    expect((await t.send("PUT", `/v1/programs/${programId}/tax-1099/filing/recipients`, { year: 2026, affiliateId: ids.eur, tin: "111223333" })).status).toBe(400);
    const edited = await t.send("PUT", `/v1/programs/${programId}/tax-1099/filing/recipients`, { year: 2026, affiliateId: ids.eur, legalName: "Euro Paid LLC Owner", note: "name per W-9 line 1" });
    expect(edited.status).toBe(200);
    expect(edited.json.data).toMatchObject({ legalName: "Euro Paid LLC Owner", edited: true });

    // Dry run: lists, sends nothing, needs no attestation.
    const dry = await t.send("POST", url, { year: 2026, dryRun: true });
    expect(dry.status).toBe(200);
    expect(dry.json.data.wouldFile.map((x: any) => x.affiliateId).sort()).toEqual([ids.maya, ids.eur].sort());
    expect(dry.json.data.skipped).toContainEqual({ affiliateId: ids.nokw9, reason: "missing_w9" });
    expect(tb.calls).toHaveLength(0);

    const filed = await t.send("POST", url, { year: 2026, attestation: ATTEST }, t.H("admin"));
    expect(filed.status).toBe(201);
    expect(filed.json.data.provider).toEqual({ id: "taxbandits", mode: "sandbox" });
    expect(filed.json.data.filed.map((x: any) => x.status)).toEqual(["transmitted", "transmitted"]);
    expect(filed.text).not.toContain(PARTNER_TIN);
    const creates = tb.calls.filter((c) => c.url.endsWith("/Form1099NEC/Create"));
    expect(creates).toHaveLength(1);
    const sentTins = creates[0]!.body.ReturnData.map((r: any) => r.Recipient.TINDetails.TIN);
    expect(sentTins).toEqual(["521-44-6781", "521-44-6781"]);
    const mayaReturn = creates[0]!.body.ReturnData.find((r: any) => r.Recipient.PayeeRef === ids.maya);
    expect(mayaReturn.ReturnManifest.DistributionDetails.DistributionType).toBe("ONLINE_ONLY");
    expect(creates[0]!.body.ReturnData.find((r: any) => r.Recipient.PayeeRef === ids.eur).ReturnManifest.DistributionDetails.DistributionType).toBe("POSTAL_ONLY");

    // Stored rows and the audit log hold the last 4 only.
    const rows = t.sq.prepare("SELECT * FROM tax_1099_filings WHERE program_id = ?").all(programId) as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.tin_last4 === "6781" && r.status === "transmitted" && r.provider_mode === "sandbox")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(PARTNER_TIN);
    const audit = t.sq.prepare("SELECT diff_json FROM audit_logs WHERE action = 'tax_1099.filed'").get() as { diff_json: string };
    expect(JSON.parse(audit.diff_json)).toMatchObject({ taxYear: 2026, provider: "taxbandits", attestation: { signerName: "Ana Owner", signerTitle: "CEO" } });
    expect(JSON.stringify(t.sq.prepare("SELECT * FROM audit_logs").all())).not.toContain(PARTNER_TIN);

    // Idempotent: filing again sends nothing new.
    const again = await t.send("POST", url, { year: 2026, attestation: ATTEST });
    expect(again.status).toBe(409);
    expect(again.json.error.code).toBe("nothing_to_file");
    expect(tb.calls.filter((c) => c.url.endsWith("/Form1099NEC/Create"))).toHaveLength(1);
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM tax_1099_filings").get()).toEqual({ n: 2 });

    // Status updates from the provider.
    tb.state.statusOverride = "ACCEPTED";
    // Checked a moment ago (at transmit): a refresh within a minute skips them unless forced.
    expect((await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/refresh`, { year: 2026 })).json.data.checked).toBe(0);
    const refreshed = await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/refresh`, { year: 2026, force: true });
    expect(refreshed.json.data).toMatchObject({ checked: 2, updated: 2, providerErrors: 0 });
    const review = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
    const maya = review.json.data.recipients.find((r: any) => r.affiliateId === ids.maya);
    expect(maya).toMatchObject({ canFile: false, canCorrect: true, filing: { status: "accepted", pdfAvailable: true, distribution: "online" } });
    expect(review.json.data.summary.filed).toBe(2);

    // Payer PDF.
    const pdf = await t.call(`/v1/programs/${programId}/tax-1099/filing/pdf?filingId=${maya.filing.id}`, { headers: t.H() });
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(await pdf.text()).toContain("%PDF");
    expect(tb.calls.some((c) => c.url.includes("TINMaskType=MASKED"))).toBe(true);
    // The provider's access token never goes to the PDF storage host.
    expect(tb.calls.filter((c) => c.url.startsWith("https://files.taxbandits.test/")).every((c) => !c.headers.Authorization)).toBe(true);

    // Correction: Box 1 changed after acceptance.
    await t.send("PUT", `/v1/programs/${programId}/tax-1099/filing/recipients`, { year: 2026, affiliateId: ids.maya, box1UsdMinor: 260_000 });
    expect((await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/correct`, { year: 2026, affiliateId: ids.maya, correctionType: "amount" })).json.error.code).toBe("attestation_required");
    const corrected = await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/correct`, { year: 2026, affiliateId: ids.maya, correctionType: "amount", attestation: ATTEST });
    expect(corrected.status).toBe(201);
    expect(corrected.json.data).toMatchObject({ previousFilingId: maya.filing.id, status: "transmitted" });
    const corrCall = tb.calls.find((c) => c.url.endsWith("/Form1099NECCorrection/Create"))!;
    expect(corrCall.body.ReturnData[0].ReturnManifest.CorrectionDetails).toMatchObject({ FederalCorrectionType: "AMOUNT", PrevReportedRecordId: `rec_${maya.filing.id}` });
    expect(corrCall.body.ReturnData[0].NECFormData.NEC).toBe(2600);
    // Only one correction in progress at a time.
    const second = await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/correct`, { year: 2026, affiliateId: ids.maya, correctionType: "amount", attestation: ATTEST });
    expect(second.status).toBe(409);

    // Partner portal: sees the form and downloads Copy B (consented).
    const list = await t.send("GET", "/portal/api/tax-1099", undefined, await portal(ids.maya));
    expect(list.status).toBe(200);
    expect(list.json.data).toMatchObject({ eligible: true, electronicConsent: true });
    expect(list.json.data.forms[0]).toMatchObject({ taxYear: 2026, tinMasked: "***-**-6781" });
    expect(list.text).not.toContain(PARTNER_TIN);
    const accepted = list.json.data.forms.find((f: any) => f.status === "accepted");
    const copyB = await t.call(`/portal/api/tax-1099?filingId=${accepted.id}`, { headers: await portal(ids.maya) });
    expect(copyB.status).toBe(200);
    expect(copyB.headers.get("content-type")).toBe("application/pdf");
    // Another partner can't fetch it; withdrawing consent stops downloads.
    expect((await t.call(`/portal/api/tax-1099?filingId=${accepted.id}`, { headers: await portal(ids.eur) })).status).toBe(404);
    await t.send("PUT", "/portal/api/tax-1099/consent", { electronic: false }, await portal(ids.maya));
    const blocked = await t.send("GET", `/portal/api/tax-1099?filingId=${accepted.id}`, undefined, await portal(ids.maya));
    expect(blocked.status).toBe(403);
    expect(blocked.json.error.code).toBe("e_delivery_consent_required");
    // A non-US partner can't opt in to 1099 delivery.
    expect((await t.send("PUT", "/portal/api/tax-1099/consent", { electronic: true }, await portal(ids.intl))).status).toBe(409);
  });

  it("a failed provider call leaves the forms retryable without double filing", async () => {
    const tb = mockTaxBandits();
    globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
    const t = await setupApp(SANDBOX);
    const { programId } = await seedProgram(t, { payEnv: "test" });
    t.useEnv("test");
    await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, { legalName: "Acme Inc", ein: PAYER_EIN, address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" } });
    tb.state.failCreate = true;
    const first = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, attestation: ATTEST });
    expect(first.status).toBe(201);
    expect(first.json.data.filed.every((x: any) => x.status === "failed")).toBe(true);
    expect(JSON.stringify(first.json)).not.toContain("521-44-6781");
    expect(first.json.data.filed[0].detail).toContain("***-**-6781");
    tb.state.failCreate = false;
    const retry = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, attestation: ATTEST });
    expect(retry.status).toBe(201);
    expect(retry.json.data.filed.every((x: any) => x.status === "transmitted")).toBe(true);
    const keys = (t.sq.prepare("SELECT idempotency_key FROM tax_1099_filings ORDER BY created_at").all() as Array<{ idempotency_key: string }>).map((r) => r.idempotency_key);
    expect(new Set(keys).size).toBe(4);
    expect(keys.filter((k) => k.endsWith(":1"))).toHaveLength(2);
  });

  it("test mode never files with a live provider; a live provider only files finished years", async () => {
    const tb = mockTaxBandits();
    globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
    const t = await setupApp({ ...SANDBOX, TAXBANDITS_ENV: "live" });
    const { programId } = await seedProgram(t);
    await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, { legalName: "Acme Inc", ein: PAYER_EIN, address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" } });
    const testMode = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2025, attestation: ATTEST }, t.H("owner", { "X-OpenFiliate-Env": "test" }));
    expect(testMode.status).toBe(409);
    expect(testMode.json.error.code).toBe("tax_filing_test_mode");
    const year = new Date().getUTCFullYear();
    const open = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year, attestation: ATTEST });
    expect(open.status).toBe(409);
    expect(open.json.error.code).toBe("tax_year_open");
    expect(tb.calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Security audit follow-up: provider modes, retryable corrections, team members, e-delivery
// consent, lost transmit replies, payer role.
// ---------------------------------------------------------------------------------------------

const PAYER_BODY = { legalName: "Acme Inc", ein: PAYER_EIN, address: { address1: "1 Market St", city: "San Francisco", state: "CA", zip: "94105" } };

describe("1099-NEC filing: audit follow-up", () => {
  it("sandbox filings never block or stand in for real ones; live-mode data can't be filed with a sandbox provider", async () => {
    // A sandbox provider in live mode: the review is readable, filing is refused.
    {
      const t = await setupApp(SANDBOX);
      const { programId } = await seedProgram(t);
      await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY);
      const review = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
      expect(review.json.data.provider).toMatchObject({ mode: "sandbox", sandboxBlocked: true });
      const filed = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, attestation: ATTEST });
      expect(filed.status).toBe(409);
      expect(filed.json.error.code).toBe("tax_filing_sandbox_provider");
      // Test mode files with the sandbox.
      t.useEnv("test");
      expect((await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`)).json.data.provider.sandboxBlocked).toBe(false);
    }

    // The provider was switched to live after sandbox forms were sent in live mode (before this guard).
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-02-15T12:00:00Z"));
    try {
      const tb = mockTaxBandits();
      globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
      const t = await setupApp({ ...SANDBOX, TAXBANDITS_ENV: "live" });
      const { programId, ids, portal } = await seedProgram(t);
      await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY);
      const now = Date.now();
      t.sq
        .prepare(
          `INSERT INTO tax_1099_filings (id, org_id, program_id, tax_year, affiliate_id, env_mode, provider, provider_mode, kind, idempotency_key, submission_id, record_id, status,
             box1_minor, recipient_name, tin_type, tin_last4, distribution, attested_by, created_at, updated_at)
           VALUES ('t99_sandbox', 'org_default', ?, 2026, ?, 'live', 'taxbandits', 'sandbox', 'original', ?, 'sub_sb', 'rec_sb', 'accepted', 250000, 'Maya Q Lopez', 'SSN', '6781', 'online', 'adm', ?, ?)`,
        )
        .run(programId, ids.maya, `t1099:original:live:${programId}:2026:${ids.maya}:0`, now, now);
      const review = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
      const maya = review.json.data.recipients.find((r: any) => r.affiliateId === ids.maya);
      expect(maya).toMatchObject({ filing: null, canFile: true, canCorrect: false });
      expect(review.json.data.summary.filed).toBe(0);
      // Nothing to correct with the live provider.
      const corr = await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/correct`, { year: 2026, affiliateId: ids.maya, correctionType: "amount", attestation: ATTEST });
      expect(corr.status).toBe(409);
      expect(corr.json.error.code).toBe("correction_not_allowed");
      // The real form is filed (a new idempotency key: the sandbox attempt still counts).
      const filed = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, affiliateIds: [ids.maya], attestation: ATTEST });
      expect(filed.status).toBe(201);
      expect(filed.json.data.provider).toEqual({ id: "taxbandits", mode: "live" });
      expect(filed.json.data.filed).toEqual([expect.objectContaining({ affiliateId: ids.maya, status: "transmitted" })]);
      expect(tb.calls.some((c) => c.url.startsWith("https://api.taxbandits.com/"))).toBe(true);
      // The partner sees only the live form; the sandbox one can't be downloaded.
      await t.send("PUT", "/portal/api/tax-1099/consent", { electronic: true }, await portal(ids.maya));
      const list = await t.send("GET", "/portal/api/tax-1099", undefined, await portal(ids.maya));
      expect(list.json.data.forms.map((f: any) => f.providerMode)).toEqual(["live"]);
      expect(list.json.data.forms.map((f: any) => f.id)).not.toContain("t99_sandbox");
      expect((await t.send("GET", "/portal/api/tax-1099?filingId=t99_sandbox", undefined, await portal(ids.maya))).status).toBe(404);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed or rejected correction doesn't block the next one", async () => {
    const tb = mockTaxBandits();
    globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
    const t = await setupApp(SANDBOX);
    const { programId, ids } = await seedProgram(t, { payEnv: "test" });
    t.useEnv("test");
    await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY);
    expect((await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, affiliateIds: [ids.maya], attestation: ATTEST })).status).toBe(201);
    tb.state.statusOverride = "ACCEPTED";
    await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/refresh`, { year: 2026, force: true });
    tb.state.statusOverride = null;
    const correct = () => t.send("POST", `/v1/programs/${programId}/tax-1099/filing/correct`, { year: 2026, affiliateId: ids.maya, correctionType: "amount", attestation: ATTEST });
    tb.state.failCreate = true;
    const failed = await correct();
    expect(failed.status).toBe(201);
    expect(failed.json.data.status).toBe("failed");
    const review = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
    const maya = review.json.data.recipients.find((r: any) => r.affiliateId === ids.maya);
    expect(maya).toMatchObject({ canCorrect: true, filing: { status: "accepted" }, corrections: [{ status: "failed" }] });
    tb.state.failCreate = false;
    const retried = await correct();
    expect(retried.status).toBe(201);
    expect(retried.json.data).toMatchObject({ status: "transmitted", previousFilingId: maya.filing.id });
    // A rejected correction is retryable too; the history keeps every attempt.
    t.sq.prepare("UPDATE tax_1099_filings SET status = 'rejected' WHERE id = ?").run(retried.json.data.filingId);
    const again = await t.send("GET", `/v1/programs/${programId}/tax-1099/filing?year=2026`);
    const row = again.json.data.recipients.find((r: any) => r.affiliateId === ids.maya);
    expect(row.canCorrect).toBe(true);
    expect(row.corrections.map((x: any) => x.status)).toEqual(["failed", "rejected"]);
    // While one is in progress, no second one.
    expect((await correct()).status).toBe(201);
    expect((await correct()).status).toBe(409);
  });

  it("a partner's team member can't list or download the partner's 1099-NEC", async () => {
    const tb = mockTaxBandits();
    globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
    const t = await setupApp(SANDBOX);
    const { programId, ids, portal } = await seedProgram(t, { payEnv: "test" });
    t.useEnv("test");
    await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY);
    await t.send("PUT", "/portal/api/tax-1099/consent", { electronic: true }, await portal(ids.maya));
    await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, affiliateIds: [ids.maya], attestation: ATTEST });
    const filingId = (t.sq.prepare("SELECT id FROM tax_1099_filings WHERE affiliate_id = ?").get(ids.maya) as { id: string }).id;
    t.sq.prepare("INSERT INTO partner_team_members (id, org_id, affiliate_id, email, status, invited_at, accepted_at) VALUES ('ptm_1', 'org_default', ?, 'va@helper.io', 'active', ?, ?)").run(ids.maya, Date.now(), Date.now());
    const member = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${await signPayloadToken({ sub: ids.maya, orgId: "org_default", programId, scope: "portal_session", teamMemberId: "ptm_1", iat: Date.now(), exp: Date.now() + 3600_000 }, SIGNING)}`,
    };
    const list = await t.send("GET", "/portal/api/tax-1099", undefined, member);
    expect(list.status).toBe(403);
    expect(list.json.error.code).toBe("team_member_forbidden");
    expect((await t.send("GET", `/portal/api/tax-1099?filingId=${filingId}`, undefined, member)).status).toBe(403);
    expect((await t.send("PUT", "/portal/api/tax-1099/consent", { electronic: false }, member)).status).toBe(403);
    // Day-to-day work still works for the team member; the partner still sees the form.
    expect((await t.send("GET", "/portal/api/links", undefined, member)).status).not.toBe(403);
    expect((await t.send("GET", "/portal/api/tax-1099", undefined, await portal(ids.maya))).json.data.forms).toHaveLength(1);
  });

  it("e-delivery consent: only the partner's own session, also when paused or gone; history with the disclosure version", async () => {
    const t = await setupApp(SANDBOX);
    const { programId, ids, portal } = await seedProgram(t);
    const token = (extra: Record<string, unknown>) =>
      signPayloadToken({ sub: ids.maya, orgId: "org_default", programId, scope: "portal_session", iat: Date.now(), exp: Date.now() + 3600_000, ...extra }, SIGNING).then((tk) => ({
        "Content-Type": "application/json",
        Authorization: `Bearer ${tk}`,
      }));
    const put = async (electronic: boolean, headers: Record<string, string>, extra: Record<string, unknown> = {}) => t.send("PUT", "/portal/api/tax-1099/consent", { electronic, ...extra }, headers);
    // The brand's single sign-on, a connected app with portal:write and a brand preview can't consent.
    const sso = await put(true, await token({ mintedBy: "brand_server" }));
    expect(sso.status).toBe(403);
    expect(sso.json.error.code).toBe("sso_session_forbidden");
    const app = await put(true, await token({ oauthScopes: ["portal:read", "portal:write"], jti: "grant_1" }));
    expect(app.status).toBe(403);
    expect(app.json.error.code).toBe("connected_app_forbidden");
    expect((await put(true, await token({ impersonatedBy: "adm_t99_owner" }))).status).toBe(403);
    expect(t.sq.prepare("SELECT e_delivery_consent_at FROM affiliate_tax_profiles WHERE affiliate_id = ?").get(ids.maya)).toEqual({ e_delivery_consent_at: null });

    // The partner themselves.
    const consented = await put(true, await portal(ids.maya));
    expect(consented.status).toBe(200);
    expect(consented.json.data).toMatchObject({ electronicConsent: true, disclosureVersion: expect.any(String) });
    // An outdated disclosure is refused.
    expect((await put(true, await portal(ids.maya), { disclosureVersion: "2001-01" })).json.error.code).toBe("disclosure_outdated");

    // Paused by the brand, or left the program: can still withdraw (and consent again).
    t.sq.prepare("UPDATE affiliates SET status = 'paused', left_program_at = ? WHERE id = ?").run(Date.now(), ids.maya);
    const withdrawn = await put(false, await portal(ids.maya));
    expect(withdrawn.status).toBe(200);
    const afterWithdraw = t.sq.prepare("SELECT e_delivery_consent_at AS c, e_delivery_withdrawn_at AS w FROM affiliate_tax_profiles WHERE affiliate_id = ?").get(ids.maya) as { c: number; w: number };
    expect(afterWithdraw.w).toBeGreaterThanOrEqual(afterWithdraw.c);
    const reconsent = await put(true, await portal(ids.maya));
    expect(reconsent.status).toBe(200);
    // Re-consenting keeps the withdrawal time.
    const afterReconsent = t.sq.prepare("SELECT e_delivery_consent_at AS c, e_delivery_withdrawn_at AS w FROM affiliate_tax_profiles WHERE affiliate_id = ?").get(ids.maya) as { c: number; w: number };
    expect(afterReconsent.w).toBe(afterWithdraw.w);
    expect(afterReconsent.c).toBeGreaterThan(afterReconsent.w);
    const list = await t.send("GET", "/portal/api/tax-1099", undefined, await portal(ids.maya));
    expect(list.json.data.electronicConsent).toBe(true);

    // Append-only history, each with the disclosure version.
    const history = t.sq.prepare("SELECT org_id, program_id, action, disclosure_version FROM tax_1099_e_delivery_consents WHERE affiliate_id = ? ORDER BY created_at, rowid").all(ids.maya) as Array<Record<string, string>>;
    expect(history.map((h) => h.action)).toEqual(["consented", "withdrawn", "consented"]);
    expect(history.every((h) => h.org_id === "org_default" && h.program_id === programId && h.disclosure_version === consented.json.data.disclosureVersion)).toBe(true);
  });

  it("a lost transmit reply: refresh asks the provider first and never sends a form twice", async () => {
    const tb = mockTaxBandits();
    globalThis.fetch = tb.fetchMock as unknown as typeof fetch;
    const t = await setupApp(SANDBOX);
    const { programId, ids } = await seedProgram(t, { payEnv: "test" });
    t.useEnv("test");
    await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY);
    tb.state.loseTransmitReply = true;
    const filed = await t.send("POST", `/v1/programs/${programId}/tax-1099/file`, { year: 2026, affiliateIds: [ids.maya], attestation: ATTEST });
    expect(filed.json.data.filed).toEqual([expect.objectContaining({ status: "created" })]);
    tb.state.loseTransmitReply = false;
    const transmits = () => tb.calls.filter((c) => c.url.includes("/Form1099/transmit")).length;
    expect(transmits()).toBe(1);
    const refreshed = await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/refresh`, { year: 2026, force: true });
    expect(refreshed.json.data).toMatchObject({ checked: 1, updated: 1, providerErrors: 0 });
    expect(transmits()).toBe(1);
    expect(t.sq.prepare("SELECT status, transmitted_at IS NOT NULL AS sent FROM tax_1099_filings WHERE affiliate_id = ?").get(ids.maya)).toEqual({ status: "transmitted", sent: 1 });

    // A form the provider never sent is still sent on refresh.
    t.sq.prepare("UPDATE tax_1099_filings SET status = 'created', transmitted_at = NULL WHERE affiliate_id = ?").run(ids.maya);
    tb.records.set(`rec_${(t.sq.prepare("SELECT id FROM tax_1099_filings WHERE affiliate_id = ?").get(ids.maya) as { id: string }).id}`, { status: "CREATED" });
    await t.send("POST", `/v1/programs/${programId}/tax-1099/filing/refresh`, { year: 2026, force: true });
    expect(transmits()).toBe(2);
    expect((t.sq.prepare("SELECT status FROM tax_1099_filings WHERE affiliate_id = ?").get(ids.maya) as { status: string }).status).toBe("transmitted");
  });

  it("payer details (the EIN on every form) need an owner or admin, like filing", async () => {
    const t = await setupApp(SANDBOX);
    const { programId } = await seedProgram(t);
    const fin = await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY, t.H("finance"));
    expect(fin.status).toBe(403);
    expect(fin.json.error.code).toBe("forbidden_insufficient_role");
    expect(t.sq.prepare("SELECT COUNT(*) AS n FROM tax_payer_profiles").get()).toEqual({ n: 0 });
    expect((await t.send("PUT", `/v1/programs/${programId}/tax-1099/payer`, PAYER_BODY, t.H("admin"))).status).toBe(200);
  });
});
