import { majorToMinorUnits } from "@openfiliate/core";

/**
 * Read-only API connectors for importing a program from another affiliate platform
 * (POST /v1/imports). Each connector talks to ONE fixed host over HTTPS: the brand only supplies a
 * key, never a URL, so an import can't be pointed at an internal address (SSRF). Requests time
 * out, responses are size-capped, redirects are refused, and the key never appears in an error
 * message, log line or audit entry.
 *
 * Sources and their documented APIs:
 *   rewardful     https://api.getrewardful.com/v1            Basic (API secret as username)
 *   tolt          https://platform.tolt.com/v2               Bearer
 *   firstpromoter https://api.firstpromoter.com/api/v2/company Bearer + Account-ID header
 *   partnerstack  https://api.partnerstack.com/api/v2        Basic (public key : secret key)
 *   dub           https://api.dub.co                         Bearer (workspace key; read-only scope available)
 *   tapfiliate    https://api.tapfiliate.com/1.6             X-Api-Key
 *   partnero      https://api.partnero.com/v1                Bearer (one key per program)
 */

export const PLATFORM_IMPORT_SOURCES = ["rewardful", "tolt", "firstpromoter", "partnerstack", "dub", "tapfiliate", "partnero"] as const;
export type PlatformImportSource = (typeof PLATFORM_IMPORT_SOURCES)[number];

/** Import phases, in order. A connector skips the ones it has no endpoint for. */
export const PLATFORM_IMPORT_PHASES = ["codes", "partners", "customers", "commissions", "finalize"] as const;
export type PlatformImportPhase = (typeof PLATFORM_IMPORT_PHASES)[number];
export type FetchPhase = Exclude<PlatformImportPhase, "finalize">;

export type ImportedCommissionStatus = "pending" | "approved" | "paid" | "voided";

export interface SourcePartner {
  sourceId: string;
  email: string;
  name: string;
  /** Their referral code / token (what `?via=` / `?ref=` carries); becomes our handle when free. */
  referralCode: string | null;
  couponCodes: string[];
  parentSourceId: string | null;
  /** Our partner status for them: banned/suspended partners keep their history but stay paused. */
  status: "active" | "pending" | "paused" | "rejected";
  createdAt: number | null;
}

/** A referral code or promo code listed separately from the partner (Tolt). */
export interface SourceCode {
  sourceId: string;
  partnerSourceId: string;
  kind: "link" | "coupon";
  value: string;
}

export interface SourceCustomer {
  sourceId: string;
  partnerSourceId: string | null;
  email: string | null;
  /** The brand's own customer id when the source stores it. */
  externalId: string | null;
  stripeCustomerId: string | null;
  status: "lead" | "trialing" | "active" | "canceled" | "refunded" | null;
  createdAt: number | null;
}

export interface SourceCommission {
  sourceId: string;
  partnerSourceId: string | null;
  customerSourceId: string | null;
  amountMinor: number;
  /**
   * The source's decimal (major-unit) amount, for sources that send decimals: the importer converts
   * it with the ISO 4217 exponent of the currency it settles on (JPY 0, KWD 3, ...).
   */
  amountMajor?: number | null;
  /**
   * ISO 4217 as the source states it; null when it does not say. Shown in the program currency, but
   * a commission without a stated currency is never made payable.
   */
  currency: string | null;
  status: ImportedCommissionStatus;
  sourceStatus: string;
  earnedAt: number | null;
  paidAt: number | null;
}

export type SourceItem<P extends FetchPhase> = P extends "codes"
  ? SourceCode
  : P extends "partners"
    ? SourcePartner
    : P extends "customers"
      ? SourceCustomer
      : SourceCommission;

export interface SourcePage<T> {
  items: T[];
  /** Opaque cursor for the next page; null when this was the last page. */
  next: string | null;
  /** Total rows when the source reports it (used for the preview). */
  total?: number | null;
}

export interface SourceCredentials {
  apiKey: string;
  /** FirstPromoter's Account-ID header. */
  accountId?: string | null;
}

export interface SourceOptions {
  /** Their campaign / program id, when the brand imports only one of several. */
  sourceProgramId?: string | null;
}

export interface SourceProgram {
  id: string;
  name: string;
}

/** A failure talking to the source. `message` is safe to show and store: it never holds the key. */
export class SourceApiError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "rate_limited" | "not_found" | "upstream" | "invalid_response" | "network",
    readonly status: number | null = null,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = "SourceApiError";
  }
  get retryable(): boolean {
    return this.kind === "rate_limited" || this.kind === "upstream" || this.kind === "network";
  }
}

export interface SourceHttpOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
  /** Waits up to this long in-process on a 429 before giving up the step (default 5s). */
  maxInlineWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

interface SourceHttpResponse {
  json: unknown;
  headers: Headers;
}

export interface SourceHttp {
  get(path: string, query?: Record<string, string | number | null | undefined | Array<string>>): Promise<SourceHttpResponse>;
}

export interface SourceConnector {
  source: PlatformImportSource;
  label: string;
  /** The only host this connector ever calls. */
  host: string;
  basePath: string;
  /** Where the brand finds the key (shown in the wizard). */
  keyHelpUrl: string;
  readOnlyKeyAvailable: boolean;
  needsAccountId?: boolean;
  /** Minimum gap between requests to stay under the documented rate limit. */
  minIntervalMs: number;
  phases: FetchPhase[];
  /** Their status -> ours, shown in the dry-run mapping table. */
  statusMapping: Record<string, ImportedCommissionStatus>;
  /** Amount note shown in the preview (cents vs decimal). */
  amountNote: string;
  headers(creds: SourceCredentials): Record<string, string>;
  fetchPage<P extends FetchPhase>(http: SourceHttp, phase: P, cursor: string | null, opts: SourceOptions): Promise<SourcePage<SourceItem<P>>>;
  listPrograms?(http: SourceHttp): Promise<SourceProgram[]>;
}

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Retry-After (seconds or HTTP date), then X-RateLimit-Reset (epoch seconds or seconds), else 30s. */
export function parseRetryAfterMs(headers: Headers, now = Date.now()): number {
  const ra = headers.get("retry-after");
  if (ra) {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs >= 0) return Math.min(15 * 60_000, Math.round(secs * 1000));
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.min(15 * 60_000, Math.max(0, at - now));
  }
  const reset = headers.get("x-ratelimit-reset") ?? headers.get("ratelimit-reset");
  if (reset) {
    const n = Number(reset);
    if (Number.isFinite(n) && n > 0) {
      const ms = n > 1_000_000_000 ? n * 1000 - now : n * 1000;
      return Math.min(15 * 60_000, Math.max(1000, Math.round(ms)));
    }
  }
  return 30_000;
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new SourceApiError("The other platform sent a response larger than we accept.", "invalid_response", res.status);
  }
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new SourceApiError("The other platform sent a response larger than we accept.", "invalid_response", res.status);
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(merged);
}

/** HTTP client bound to one connector's fixed host and the brand's key. */
export function createSourceHttp(connector: SourceConnector, creds: SourceCredentials, options: SourceHttpOptions = {}): SourceHttp {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.maxResponseBytes ?? DEFAULT_MAX_BYTES;
  const maxInlineWaitMs = options.maxInlineWaitMs ?? 5_000;
  const sleep = options.sleep ?? defaultSleep;
  const authHeaders = connector.headers(creds);
  let lastRequestAt = 0;

  const buildUrl = (path: string, query?: Record<string, string | number | null | undefined | Array<string>>): URL => {
    // Paths come from connector code; ids from the source are path-encoded by the caller.
    if (!path.startsWith("/") || path.includes("..") || path.includes("//") || /[?#\\]/.test(path)) {
      throw new SourceApiError("Invalid source path.", "invalid_response");
    }
    const url = new URL(`https://${connector.host}${connector.basePath}${path}`);
    if (url.protocol !== "https:" || url.host !== connector.host) throw new SourceApiError("Invalid source host.", "invalid_response");
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === null || v === undefined || v === "") continue;
      if (Array.isArray(v)) for (const item of v) url.searchParams.append(k, item);
      else url.searchParams.set(k, String(v));
    }
    return url;
  };

  return {
    async get(path, query) {
      const url = buildUrl(path, query);
      const where = `${connector.label} (${url.pathname})`;
      for (let attempt = 0; ; attempt++) {
        const gap = lastRequestAt + connector.minIntervalMs - Date.now();
        if (gap > 0) await sleep(gap);
        lastRequestAt = Date.now();
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), timeoutMs);
        let res: Response;
        try {
          res = await fetchImpl(url.toString(), {
            method: "GET",
            headers: { Accept: "application/json", "User-Agent": "OpenFiliate-Importer/1.0", ...authHeaders },
            redirect: "manual",
            signal: ac.signal,
          });
        } catch {
          clearTimeout(timer);
          if (attempt < 2) {
            await sleep(1000 * (attempt + 1));
            continue;
          }
          throw new SourceApiError(`${where} did not answer in time.`, "network");
        }
        try {
          if (res.status === 429) {
            await res.body?.cancel().catch(() => {});
            const wait = parseRetryAfterMs(res.headers);
            if (wait <= maxInlineWaitMs && attempt < 3) {
              await sleep(wait);
              continue;
            }
            throw new SourceApiError(`${where} asked us to slow down; the import continues automatically.`, "rate_limited", 429, wait);
          }
          if (res.status === 401 || res.status === 403) {
            await res.body?.cancel().catch(() => {});
            throw new SourceApiError(
              `${connector.label} rejected the API key (HTTP ${res.status}). Check that you copied the whole key and that it can read partners, customers and commissions.`,
              "auth",
              res.status,
            );
          }
          if (res.status >= 300 && res.status < 400) {
            await res.body?.cancel().catch(() => {});
            throw new SourceApiError(`${where} answered with a redirect, which we don't follow.`, "invalid_response", res.status);
          }
          if (res.status === 404) {
            await res.body?.cancel().catch(() => {});
            throw new SourceApiError(`${where} was not found (HTTP 404).`, "not_found", 404);
          }
          if (res.status >= 500) {
            await res.body?.cancel().catch(() => {});
            if (attempt < 2) {
              await sleep(1000 * 2 ** attempt);
              continue;
            }
            throw new SourceApiError(`${where} had a server error (HTTP ${res.status}); the import retries automatically.`, "upstream", res.status);
          }
          if (res.status >= 400) {
            await res.body?.cancel().catch(() => {});
            throw new SourceApiError(`${where} refused the request (HTTP ${res.status}).`, "invalid_response", res.status);
          }
          const text = await readCapped(res, maxBytes);
          let json: unknown;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            throw new SourceApiError(`${where} did not return JSON.`, "invalid_response", res.status);
          }
          return { json, headers: res.headers };
        } finally {
          clearTimeout(timer);
        }
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Field helpers
// ---------------------------------------------------------------------------

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
};
const time = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e12 ? Math.round(v) : Math.round(v * 1000);
  if (typeof v === "string" && v.trim()) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
  }
  return null;
};
const fullName = (...parts: unknown[]) =>
  parts
    .map((p) => str(p))
    .filter(Boolean)
    .join(" ")
    .trim();
/** Integer minor units from a value already in cents (number or numeric string). */
const cents = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v.trim()) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? Math.round(n) : null;
};
/** A decimal major-unit amount (number or numeric string), or null. */
const major = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v.trim()) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
/**
 * Integer minor units from a decimal major-unit amount (e.g. 12.5 USD -> 1250, 1200 JPY -> 1200).
 * With no stated currency this is provisional: the importer re-converts `amountMajor` in the
 * currency it settles on.
 */
const decimal = (v: unknown, currency: string | null): number | null => {
  const n = major(v);
  return n === null ? null : majorToMinorUnits(n, currency ?? "USD");
};
const cur = (v: unknown): string | null => {
  const s = str(v);
  return s && /^[A-Za-z]{3}$/.test(s) ? s.toUpperCase() : null;
};
const enc = encodeURIComponent;
/** Bare-array pages: the last page is shorter than the page size. */
const nextPageNumber = (cursor: string | null, count: number, size: number): string | null => (count >= size ? String((Number(cursor) || 1) + 1) : null);
const pageOf = (cursor: string | null) => Math.max(1, Number(cursor) || 1);

function partnerStatus(raw: unknown): SourcePartner["status"] {
  if (raw === true) return "active";
  if (raw === false) return "rejected";
  if (raw === null || raw === undefined) return "active";
  switch (String(raw).trim().toLowerCase()) {
    case "":
    case "active":
    case "approved":
    case "accepted":
      return "active";
    case "pending":
    case "invited":
    case "in_review":
    case "applied":
      return "pending";
    case "rejected":
    case "declined":
    case "denied":
      return "rejected";
    default:
      // disabled, suspicious, suspended, banned, deactivated, archived, blocked, deleted
      return "paused";
  }
}

function customerStatus(raw: string | null): SourceCustomer["status"] {
  switch ((raw ?? "").toLowerCase()) {
    case "active":
    case "paying":
    case "won":
    case "subscribed":
    case "conversion":
      return "active";
    case "trial":
    case "trialing":
      return "trialing";
    case "canceled":
    case "cancelled":
    case "lost":
    case "stopped":
    case "suspended":
      return "canceled";
    case "refunded":
      return "refunded";
    case "lead":
    case "new":
    case "signup":
    case "pending":
    case "visitor":
      return "lead";
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Connectors
// ---------------------------------------------------------------------------

const rewardful: SourceConnector = {
  source: "rewardful",
  label: "Rewardful",
  host: "api.getrewardful.com",
  basePath: "/v1",
  keyHelpUrl: "https://app.getrewardful.com/company/edit",
  readOnlyKeyAvailable: false,
  minIntervalMs: 700,
  phases: ["partners", "customers", "commissions"],
  statusMapping: { pending: "pending", due: "approved", paid: "paid", voided: "voided" },
  amountNote: "Amounts are in cents.",
  headers: (c) => ({ Authorization: `Basic ${btoa(`${c.apiKey}:`)}` }),
  async listPrograms(http) {
    const { json } = await http.get("/campaigns", { limit: 100 });
    return arr(obj(json).data).map((c) => ({ id: str(obj(c).id) ?? "", name: str(obj(c).name) ?? "" })).filter((c) => c.id);
  },
  async fetchPage(http, phase, cursor, opts) {
    const page = pageOf(cursor);
    const paged = (json: unknown) => {
      const p = obj(obj(json).pagination);
      return { next: p.next_page ? String(p.next_page) : null, total: typeof p.total_count === "number" ? p.total_count : null };
    };
    if (phase === "partners") {
      const { json } = await http.get("/affiliates", { page, limit: 100, campaign_id: opts.sourceProgramId, "expand[]": ["links"] });
      const items = arr(obj(json).data).map((raw): SourcePartner => {
        const a = obj(raw);
        const coupon = obj(a.coupon);
        return {
          sourceId: str(a.id) ?? "",
          email: str(a.email) ?? "",
          name: fullName(a.first_name, a.last_name),
          referralCode: str(obj(arr(a.links)[0]).token),
          couponCodes: [str(coupon.token) ?? str(coupon.code)].filter((x): x is string => Boolean(x)),
          parentSourceId: null,
          status: partnerStatus(a.state),
          createdAt: time(a.created_at),
        };
      });
      return { items, ...paged(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json } = await http.get("/referrals", { page, limit: 100, conversion_state: "conversion" });
      const items = arr(obj(json).data).map((raw): SourceCustomer => {
        const r = obj(raw);
        const customer = obj(r.customer);
        const stripeId = str(r.stripe_customer_id) ?? (str(customer.platform) === "stripe" ? str(customer.id) : null);
        return {
          sourceId: str(r.id) ?? "",
          partnerSourceId: str(obj(r.affiliate).id),
          email: str(customer.email),
          externalId: null,
          stripeCustomerId: stripeId,
          status: "active",
          createdAt: time(r.became_conversion_at) ?? time(r.created_at),
        };
      });
      return { items, ...paged(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json } = await http.get("/commissions", { page, limit: 100, "expand[]": ["sale"] });
      const items = arr(obj(json).data).map((raw): SourceCommission => {
        const c = obj(raw);
        const sale = obj(c.sale);
        const state = (str(c.state) ?? "pending").toLowerCase();
        return {
          sourceId: str(c.id) ?? "",
          partnerSourceId: str(obj(sale.affiliate).id) ?? str(obj(c.affiliate).id),
          customerSourceId: str(obj(sale.referral).id),
          amountMinor: cents(c.amount) ?? 0,
          currency: cur(c.currency),
          status: rewardful.statusMapping[state] ?? "pending",
          sourceStatus: state,
          earnedAt: time(c.created_at),
          paidAt: time(c.paid_at),
        };
      });
      return { items, ...paged(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

const tolt: SourceConnector = {
  source: "tolt",
  label: "Tolt",
  host: "platform.tolt.com",
  basePath: "/v2",
  keyHelpUrl: "https://app.tolt.com/settings/integrations",
  readOnlyKeyAvailable: false,
  minIntervalMs: 60,
  phases: ["codes", "partners", "customers", "commissions"],
  statusMapping: { pending: "pending", approved: "approved", paid: "paid", rejected: "voided", refunded: "voided" },
  amountNote: "Amounts are in cents.",
  headers: (c) => ({ Authorization: `Bearer ${c.apiKey}` }),
  async listPrograms(http) {
    const { json } = await http.get("/programs", { limit: 100 });
    return arr(obj(json).data).map((p) => ({ id: str(obj(p).id) ?? "", name: str(obj(p).name) ?? "" })).filter((p) => p.id);
  },
  async fetchPage(http, phase, cursor, opts) {
    const cursorPage = (json: unknown) => {
      const j = obj(json);
      return { next: j.has_more === true && str(j.next_cursor) ? str(j.next_cursor) : null, total: null };
    };
    if (phase === "codes") {
      // Two lists in one phase: referral links first ("l:<cursor>"), then promotion codes ("c:<cursor>").
      const isCoupons = (cursor ?? "").startsWith("c:");
      const inner = cursor ? cursor.slice(2) || null : null;
      const { json } = await http.get(isCoupons ? "/promotion-codes" : "/links", { limit: 100, starting_after: inner, program_id: opts.sourceProgramId });
      const items = arr(obj(json).data)
        .map((raw): SourceCode => {
          const x = obj(raw);
          return {
            sourceId: `${isCoupons ? "c" : "l"}_${str(x.id) ?? ""}`,
            partnerSourceId: str(x.partner_id) ?? "",
            kind: isCoupons ? "coupon" : "link",
            value: (isCoupons ? str(x.code) : str(x.value)) ?? "",
          };
        })
        .filter((x) => x.partnerSourceId && x.value);
      const { next } = cursorPage(json);
      return {
        items,
        next: next ? `${isCoupons ? "c" : "l"}:${next}` : isCoupons ? null : "c:",
      } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "partners") {
      const { json } = await http.get("/partners", { limit: 100, starting_after: cursor, program_id: opts.sourceProgramId });
      const items = arr(obj(json).data).map((raw): SourcePartner => {
        const p = obj(raw);
        return {
          sourceId: str(p.id) ?? "",
          email: str(p.email) ?? "",
          name: fullName(p.first_name, p.last_name) || (str(p.company_name) ?? ""),
          referralCode: null,
          couponCodes: [],
          parentSourceId: null,
          status: partnerStatus(p.status),
          createdAt: time(p.created_at),
        };
      });
      return { items, ...cursorPage(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json } = await http.get("/customers", { limit: 100, starting_after: cursor, program_id: opts.sourceProgramId });
      const items = arr(obj(json).data).map((raw): SourceCustomer => {
        const c = obj(raw);
        return {
          sourceId: str(c.id) ?? "",
          partnerSourceId: str(c.partner_id),
          email: str(c.email),
          externalId: str(c.customer_id),
          stripeCustomerId: null,
          status: customerStatus(str(c.status)),
          createdAt: time(c.created_at),
        };
      });
      return { items, ...cursorPage(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json } = await http.get("/commissions", { limit: 100, starting_after: cursor, program_id: opts.sourceProgramId });
      const items = arr(obj(json).data).map((raw): SourceCommission => {
        const c = obj(raw);
        const status = (str(c.status) ?? "pending").toLowerCase();
        const amount = cents(c.amount) ?? 0;
        // A refund / clawback entry (its own type, or a negative amount) is never a commission owed,
        // whatever its status: history only (voided), never payable.
        const reversal = (str(c.type) ?? "").toLowerCase() === "refund" || amount < 0;
        return {
          sourceId: str(c.id) ?? "",
          partnerSourceId: str(c.partner_id),
          customerSourceId: str(c.customer_id),
          amountMinor: amount,
          currency: cur(c.currency),
          status: reversal ? "voided" : (tolt.statusMapping[status] ?? "pending"),
          sourceStatus: reversal ? `${status} (refund)` : status,
          earnedAt: time(c.created_at),
          paidAt: status === "paid" ? time(c.updated_at) ?? time(c.created_at) : null,
        };
      });
      return { items, ...cursorPage(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

const firstpromoter: SourceConnector = {
  source: "firstpromoter",
  label: "FirstPromoter",
  host: "api.firstpromoter.com",
  basePath: "/api/v2/company",
  keyHelpUrl: "https://app.firstpromoter.com/settings/integrations",
  readOnlyKeyAvailable: true,
  needsAccountId: true,
  minIntervalMs: 160,
  phases: ["partners", "customers", "commissions"],
  statusMapping: { pending: "pending", approved: "approved", "approved + paid": "paid", denied: "voided" },
  amountNote:
    "Amounts are read as cents; only cash commissions are imported. FirstPromoter does not say which currency a commission is in, so its commissions are shown in your program currency and stay history only.",
  headers: (c) => ({ Authorization: `Bearer ${c.apiKey}`, "Account-ID": c.accountId ?? "" }),
  async listPrograms(http) {
    const { json } = await http.get("/campaigns", { per_page: 50 });
    const rows = Array.isArray(json) ? json : arr(obj(json).data);
    return rows.map((c) => ({ id: str(obj(c).id) ?? "", name: str(obj(c).name) ?? "" })).filter((c) => c.id);
  },
  async fetchPage(http, phase, cursor, opts) {
    const page = pageOf(cursor);
    const rowsOf = (json: unknown) => (Array.isArray(json) ? json : arr(obj(json).data));
    if (phase === "partners") {
      const { json } = await http.get("/promoters", { page, per_page: 100, campaign_id: opts.sourceProgramId });
      const rows = rowsOf(json);
      const items = rows.map((raw): SourcePartner => {
        const p = obj(raw);
        const pcs = arr(p.promoter_campaigns).map(obj);
        const pc = pcs.find((x) => !opts.sourceProgramId || str(x.campaign_id) === opts.sourceProgramId) ?? pcs[0] ?? {};
        const promo = arr(pc.promo_codes)
          .map((x) => str(obj(x).code) ?? str(x))
          .filter((x): x is string => Boolean(x));
        return {
          sourceId: str(p.id) ?? "",
          email: str(p.email) ?? "",
          name: str(p.name) ?? "",
          referralCode: str(pc.ref_token),
          couponCodes: [str(pc.coupon), ...promo].filter((x): x is string => Boolean(x)),
          parentSourceId: str(obj(p.parent_promoter).id) ?? str(p.parent_promoter_id),
          status: partnerStatus(pc.state),
          createdAt: time(p.joined_at) ?? time(p.created_at),
        };
      });
      return { items, next: nextPageNumber(cursor, rows.length, 100) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json } = await http.get("/referrals", { page, per_page: 100 });
      const rows = rowsOf(json);
      const items = rows
        .map(obj)
        .filter((r) => !["denied", "moved"].includes((str(r.state) ?? "").toLowerCase()))
        .map((r): SourceCustomer => {
          const uid = str(r.uid);
          return {
            sourceId: str(r.id) ?? "",
            partnerSourceId: str(obj(r.promoter_campaign).promoter_id),
            email: str(r.email),
            externalId: uid && !uid.startsWith("cus_") ? uid : null,
            stripeCustomerId: uid && uid.startsWith("cus_") ? uid : null,
            status: customerStatus(str(r.state)),
            createdAt: time(r.customer_since) ?? time(r.created_at),
          };
        });
      return { items, next: nextPageNumber(cursor, rows.length, 100) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json } = await http.get("/commissions", { page, per_page: 100 });
      const rows = rowsOf(json);
      const items = rows
        .map(obj)
        .filter((c) => {
          const unit = (str(c.unit) ?? "cash").toLowerCase();
          return unit === "cash";
        })
        .map((c): SourceCommission => {
          const status = (str(c.status) ?? "pending").toLowerCase();
          const paid = c.is_paid === true;
          // Approved but already attached to a payout (pending / processing there): history, never payable.
          const inPayout = !paid && Boolean(str(c.payout_id) ?? str(obj(c.payout).id));
          const mapped: ImportedCommissionStatus =
            status === "denied" ? "voided" : paid ? "paid" : status === "approved" && !inPayout && c.refunded !== true ? "approved" : "pending";
          const pc = obj(c.promoter_campaign);
          return {
            sourceId: str(c.id) ?? "",
            partnerSourceId: str(pc.promoter_id) ?? str(obj(pc.promoter).id),
            customerSourceId: str(obj(c.referral).id),
            amountMinor: cents(c.amount) ?? 0,
            currency: null,
            status: mapped,
            sourceStatus: paid ? `${status} + paid` : inPayout ? `${status} (in payout)` : status,
            earnedAt: time(c.created_at),
            paidAt: null,
          };
        });
      return { items, next: nextPageNumber(cursor, rows.length, 100) } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

const partnerstack: SourceConnector = {
  source: "partnerstack",
  label: "PartnerStack",
  host: "api.partnerstack.com",
  basePath: "/api/v2",
  keyHelpUrl: "https://app.partnerstack.com/settings/integrations",
  readOnlyKeyAvailable: false,
  minIntervalMs: 50,
  phases: ["partners", "customers", "commissions"],
  statusMapping: { hold: "pending", pending: "pending", approved: "approved", paid: "paid", declined: "voided" },
  amountNote: "Amounts are in cents.",
  // The brand pastes "public_key:secret_key" (PartnerStack issues the pair together).
  headers: (c) => ({ Authorization: `Basic ${btoa(c.apiKey.includes(":") ? c.apiKey : `${c.apiKey}:`)}` }),
  async fetchPage(http, phase, cursor) {
    const env = (json: unknown) => {
      const d = obj(obj(json).data);
      const items = arr(d.items).map(obj);
      const last = items.length ? str(items[items.length - 1]!.key) : null;
      return { rows: items, next: d.has_more === true && last ? last : null, total: typeof d.total === "number" ? d.total : null };
    };
    if (phase === "partners") {
      const { json } = await http.get("/partnerships", { limit: 250, starting_after: cursor });
      const { rows, next, total } = env(json);
      const items = rows.map(
        (p): SourcePartner => ({
          sourceId: str(p.key) ?? "",
          email: str(p.email) ?? "",
          name: fullName(p.first_name, p.last_name),
          referralCode: str(p.partner_key),
          couponCodes: [],
          parentSourceId: str(p.parent_partnership_key),
          status: partnerStatus(p.approved_status),
          createdAt: time(p.created_at),
        }),
      );
      return { items, next, total } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json } = await http.get("/customers", { limit: 250, starting_after: cursor });
      const { rows, next, total } = env(json);
      const items = rows.map((c): SourceCustomer => {
        const provider = str(c.provider_key);
        return {
          sourceId: str(c.key) ?? "",
          partnerSourceId: str(c.partnership_key),
          email: str(c.email),
          externalId: str(c.customer_key),
          stripeCustomerId: provider && provider.startsWith("cus_") ? provider : null,
          status: "active",
          createdAt: time(c.created_at),
        };
      });
      return { items, next, total } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json } = await http.get("/rewards", { limit: 250, starting_after: cursor });
      const { rows, next, total } = env(json);
      const items = rows.map((r): SourceCommission => {
        const status = (str(r.reward_status) ?? "pending").toLowerCase();
        // An approved reward with a payment line / invoice is already being paid by PartnerStack
        // (only rewards without one are "invoiceable"): history, never payable here.
        const invoiced = status !== "paid" && (Object.keys(obj(r.invoice)).length > 0 || Object.keys(obj(r.line)).length > 0);
        const mapped = partnerstack.statusMapping[status] ?? "pending";
        return {
          sourceId: str(r.key) ?? "",
          partnerSourceId: str(obj(r.partnership).key),
          customerSourceId: str(obj(r.customer).key),
          amountMinor: cents(r.amount) ?? 0,
          currency: cur(r.currency),
          status: invoiced && mapped === "approved" ? "pending" : mapped,
          sourceStatus: invoiced ? `${status} (invoiced)` : status,
          earnedAt: time(r.created_at),
          paidAt: status === "paid" ? time(obj(r.invoice).payment_date) : null,
        };
      });
      return { items, next, total } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

const dub: SourceConnector = {
  source: "dub",
  label: "Dub",
  host: "api.dub.co",
  basePath: "",
  keyHelpUrl: "https://app.dub.co/settings/tokens",
  readOnlyKeyAvailable: true,
  minIntervalMs: 1000,
  phases: ["partners", "customers", "commissions"],
  statusMapping: {
    pending: "pending",
    hold: "pending",
    // "processed" = already in a payout Dub is processing: it will be paid there, never by us.
    processed: "paid",
    paid: "paid",
    refunded: "voided",
    fraud: "voided",
    canceled: "voided",
    duplicate: "voided",
  },
  amountNote: "Partner earnings, in cents.",
  headers: (c) => ({ Authorization: `Bearer ${c.apiKey}` }),
  async fetchPage(http, phase, cursor) {
    const rowsOf = (json: unknown) => (Array.isArray(json) ? json.map(obj) : arr(obj(json).data).map(obj));
    const afterLast = (rows: J[]) => (rows.length >= 100 && str(rows[rows.length - 1]!.id) ? str(rows[rows.length - 1]!.id) : null);
    if (phase === "partners") {
      const { json } = await http.get("/partners", { page: pageOf(cursor), pageSize: 100 });
      const rows = rowsOf(json);
      const items = rows.map(
        (p): SourcePartner => ({
          sourceId: str(p.id) ?? str(p.partnerId) ?? "",
          email: str(p.email) ?? "",
          name: str(p.name) ?? "",
          referralCode: str(obj(arr(p.links)[0]).key),
          couponCodes: [],
          parentSourceId: null,
          status: partnerStatus(p.status),
          createdAt: time(p.createdAt),
        }),
      );
      return { items, next: nextPageNumber(cursor, rows.length, 100) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json } = await http.get("/customers", { pageSize: 100, startingAfter: cursor, includeExpandedFields: "true" });
      const rows = rowsOf(json);
      const items = rows
        .filter((c) => str(obj(c.partner).id))
        .map(
          (c): SourceCustomer => ({
            sourceId: str(c.id) ?? "",
            partnerSourceId: str(obj(c.partner).id),
            email: str(c.email),
            externalId: str(c.externalId),
            stripeCustomerId: str(c.stripeCustomerId),
            status: "active",
            createdAt: time(c.firstSaleAt) ?? time(c.createdAt),
          }),
        );
      return { items, next: afterLast(rows) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json } = await http.get("/commissions", { pageSize: 100, startingAfter: cursor });
      const rows = rowsOf(json);
      const items = rows.map((c): SourceCommission => {
        const status = (str(c.status) ?? "pending").toLowerCase();
        return {
          sourceId: str(c.id) ?? "",
          partnerSourceId: str(obj(c.partner).id),
          customerSourceId: str(obj(c.customer).id),
          amountMinor: cents(c.earnings) ?? 0,
          currency: cur(c.currency),
          status: dub.statusMapping[status] ?? "pending",
          sourceStatus: status,
          earnedAt: time(c.createdAt),
          paidAt: time(c.paidAt),
        };
      });
      return { items, next: afterLast(rows) } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

const tapfiliate: SourceConnector = {
  source: "tapfiliate",
  label: "Tapfiliate",
  host: "api.tapfiliate.com",
  basePath: "/1.6",
  keyHelpUrl: "https://app.tapfiliate.com/a/profile/",
  readOnlyKeyAvailable: false,
  minIntervalMs: 220,
  phases: ["partners", "customers", "commissions"],
  statusMapping: { "approved: null": "pending", "approved: true": "approved", "approved: false": "voided", "with payout": "paid" },
  amountNote: "Amounts are decimals in the commission currency; converted to minor units.",
  headers: (c) => ({ "X-Api-Key": c.apiKey }),
  async listPrograms(http) {
    const { json } = await http.get("/programs/");
    return arr(json).map((p) => ({ id: str(obj(p).id) ?? "", name: str(obj(p).title) ?? str(obj(p).name) ?? "" })).filter((p) => p.id);
  },
  async fetchPage(http, phase, cursor, opts) {
    const page = pageOf(cursor);
    const nextFromLink = (headers: Headers) => (/rel="?next"?/i.test(headers.get("link") ?? "") ? String(page + 1) : null);
    if (phase === "partners") {
      const path = opts.sourceProgramId ? `/programs/${enc(opts.sourceProgramId)}/affiliates/` : "/affiliates/";
      const { json, headers } = await http.get(path, { page });
      const items = arr(json).map((raw): SourcePartner => {
        const row = obj(raw);
        const a = Object.keys(obj(row.affiliate)).length ? obj(row.affiliate) : row;
        const coupon = str(row.coupon) ?? str(obj(row.coupon).code);
        return {
          sourceId: str(a.id) ?? "",
          email: str(a.email) ?? "",
          name: fullName(a.firstname, a.lastname),
          referralCode: str(a.referral_code) ?? str(a.id),
          couponCodes: coupon ? [coupon] : [],
          parentSourceId: str(obj(a.parent).id) ?? str(a.parent_id),
          // Program affiliates carry `approved`: true, false, or null while the brand hasn't decided
          // yet; those import as pending (the brand approves them here). Rows without the field
          // (the account-wide affiliate list) have no approval state.
          status: "approved" in row && row.approved === null ? "pending" : partnerStatus(row.approved),
          createdAt: time(a.created_at),
        };
      });
      return { items, next: nextFromLink(headers) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json, headers } = await http.get("/customers/", { page, program_id: opts.sourceProgramId });
      const items = arr(json).map((raw): SourceCustomer => {
        const c = obj(raw);
        const ext = str(c.customer_id);
        return {
          sourceId: str(c.id) ?? "",
          partnerSourceId: str(obj(c.affiliate).id),
          email: null,
          externalId: ext && !ext.startsWith("cus_") ? ext : null,
          stripeCustomerId: ext && ext.startsWith("cus_") ? ext : null,
          status: customerStatus(str(c.status)),
          createdAt: time(c.created_at),
        };
      });
      return { items, next: nextFromLink(headers) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json, headers } = await http.get("/commissions/", { page, program_id: opts.sourceProgramId });
      const items = arr(json).map((raw): SourceCommission => {
        const c = obj(raw);
        const currency = cur(c.currency);
        const paid = c.payout !== null && c.payout !== undefined && c.payout !== false;
        // Approved but still awaiting finalization (`final: false`) is not payable yet in Tapfiliate either.
        const notFinal = c.final === false;
        const status: ImportedCommissionStatus = paid ? "paid" : c.approved === true && !notFinal ? "approved" : c.approved === false ? "voided" : "pending";
        return {
          sourceId: str(c.id) ?? "",
          partnerSourceId: str(obj(c.affiliate).id),
          customerSourceId: str(obj(c.customer).id),
          amountMinor: decimal(c.amount, currency) ?? 0,
          amountMajor: major(c.amount),
          currency,
          status,
          sourceStatus: paid ? "with payout" : `approved: ${c.approved === true ? "true" : c.approved === false ? "false" : "null"}${notFinal && c.approved === true ? " (not final)" : ""}`,
          earnedAt: time(c.created_at),
          paidAt: null,
        };
      });
      return { items, next: nextFromLink(headers) } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

const partnero: SourceConnector = {
  source: "partnero",
  label: "Partnero",
  host: "api.partnero.com",
  basePath: "/v1",
  keyHelpUrl: "https://app.partnero.com/",
  readOnlyKeyAvailable: false,
  minIntervalMs: 1000,
  phases: ["partners", "customers", "commissions"],
  statusMapping: {
    in_review: "pending",
    available: "approved",
    paid: "paid",
    declined: "voided",
    rejected: "voided",
    fraudulent: "voided",
    expired: "voided",
  },
  amountNote: "Amounts are decimals; converted to minor units. Non-cash rewards are skipped.",
  headers: (c) => ({ Authorization: `Bearer ${c.apiKey}` }),
  async fetchPage(http, phase, cursor) {
    const page = pageOf(cursor);
    const paged = (json: unknown) => (str(obj(obj(json).links).next) ? String(page + 1) : null);
    if (phase === "partners") {
      const { json } = await http.get("/partners", { page, limit: 100 });
      const items = arr(obj(json).data).map((raw): SourcePartner => {
        const p = obj(raw);
        const key = str(p.key) ?? str(p.id);
        return {
          sourceId: key ?? "",
          email: str(p.email) ?? "",
          name: fullName(p.name, p.surname),
          referralCode: str(p.referral_key) ?? key,
          couponCodes: [],
          parentSourceId: null,
          status: partnerStatus(p.status),
          createdAt: time(p.created_at),
        };
      });
      return { items, next: paged(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "customers") {
      const { json } = await http.get("/customers", { page, limit: 100 });
      const items = arr(obj(json).data)
        .map(obj)
        .filter((c) => c.deleted !== true)
        .map((c): SourceCustomer => {
          const key = str(c.key);
          return {
            sourceId: key ?? "",
            partnerSourceId: str(obj(c.partner).key) ?? str(c.partner),
            email: str(c.email),
            externalId: key && !key.startsWith("cus_") ? key : null,
            stripeCustomerId: key && key.startsWith("cus_") ? key : null,
            status: "active",
            createdAt: time(c.created_at),
          };
        });
      return { items, next: paged(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    if (phase === "commissions") {
      const { json } = await http.get("/rewards", { page, limit: 100 });
      const items = arr(obj(json).data)
        .map(obj)
        .filter((r) => r.is_currency !== false)
        .map((r): SourceCommission => {
          const payoutStatus = (str(r.payout_status) ?? str(r.status) ?? "in_review").toLowerCase();
          const currency = cur(r.amount_units);
          const status: ImportedCommissionStatus = r.paid === true ? "paid" : (partnero.statusMapping[payoutStatus] ?? "pending");
          return {
            sourceId: str(r.id) ?? "",
            partnerSourceId: str(obj(r.partner).key) ?? str(r.partner),
            customerSourceId: str(obj(r.customer).key) ?? str(r.customer),
            amountMinor: decimal(r.amount, currency) ?? 0,
            amountMajor: major(r.amount),
            currency,
            status,
            sourceStatus: payoutStatus,
            earnedAt: time(r.created_at),
            paidAt: null,
          };
        });
      return { items, next: paged(json) } as SourcePage<SourceItem<typeof phase>>;
    }
    return { items: [], next: null };
  },
};

export const PLATFORM_IMPORT_CONNECTORS: Record<PlatformImportSource, SourceConnector> = {
  rewardful,
  tolt,
  firstpromoter,
  partnerstack,
  dub,
  tapfiliate,
  partnero,
};

export function isPlatformImportSource(v: unknown): v is PlatformImportSource {
  return typeof v === "string" && (PLATFORM_IMPORT_SOURCES as readonly string[]).includes(v);
}
