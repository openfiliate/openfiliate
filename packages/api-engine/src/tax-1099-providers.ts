/**
 * 1099-NEC e-file providers. OpenFiliate is the transmitter; the brand is the payer and filer.
 * Each provider implements `Tax1099Provider`; `resolveTax1099Provider` picks the one configured on
 * this deployment (platform secrets, optional: without them the feature is hidden).
 *
 * TaxBandits (https://developer.taxbandits.com, API v2.0.0, which files tax year 2026 through IRIS):
 *   TAXBANDITS_CLIENT_ID, TAXBANDITS_CLIENT_SECRET, TAXBANDITS_USER_TOKEN   (from the TaxBandits console)
 *   TAXBANDITS_ENV = "sandbox" (default) | "live"
 * Sandbox: https://testapi.taxbandits.com, token https://testoauth.expressauth.net/v2/tbsauth
 * Live:    https://api.taxbandits.com,     token https://oauth.expressauth.net/v2/tbsauth
 *
 * Full TINs and EINs are only ever in the request body sent to the provider: they are never logged,
 * stored in plain text, or put into an error message (provider messages go through `redactTins`).
 */
import { formatUsTin, redactTins, splitIndividualName, usdMinorToDollars, type UsPostalAddress } from "@openfiliate/core";

export type Tax1099ProviderMode = "sandbox" | "live";

export interface Tax1099ProviderBindings {
  TAXBANDITS_CLIENT_ID?: string;
  TAXBANDITS_CLIENT_SECRET?: string;
  TAXBANDITS_USER_TOKEN?: string;
  TAXBANDITS_ENV?: string;
  /** Provider cost per form in US cents, shown to brands (pricing note only; nothing is charged yet). */
  TAX_1099_FORM_PRICE_USD_MINOR?: string;
}

export interface Tax1099PayerData {
  legalName: string;
  /** 9 digits, decrypted only for this call. */
  ein: string;
  address: UsPostalAddress;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  providerBusinessId: string | null;
}

export interface Tax1099RecipientForm {
  /** Our filing id, echoed back by the provider as the sequence id. */
  sequenceId: string;
  payeeRef: string;
  tinType: "SSN" | "EIN";
  /** 9 digits, decrypted only for this call. */
  tin: string;
  /** Business payees are named by `name` as a business name, individuals are split into parts. */
  isBusiness: boolean;
  name: string;
  address: UsPostalAddress;
  email: string | null;
  box1UsdMinor: number;
  box4UsdMinor: number;
  distribution: "online" | "postal";
}

export interface Tax1099Correction {
  previousRecordId: string;
  /** Provider correction type: amounts only, recipient name/TIN, both, address only, or void. */
  type: "AMOUNT" | "RECIPIENT" | "RECIPIENT_AMOUNT" | "ADDRESS_ONLY" | "VOID";
}

export interface Tax1099RecordResult {
  sequenceId: string;
  recordId: string | null;
  /** Provider status word (e.g. CREATED, TRANSMITTED, ACCEPTED, REJECTED). */
  status: string | null;
  /** Short message with any TIN redacted. */
  message: string | null;
}

export interface Tax1099CreateResult {
  submissionId: string | null;
  businessId: string | null;
  records: Tax1099RecordResult[];
}

export interface Tax1099StatusResult {
  recordId: string;
  status: string | null;
  message: string | null;
}

export interface Tax1099Provider {
  readonly id: string;
  readonly label: string;
  readonly mode: Tax1099ProviderMode;
  /** Creates the forms at the provider (not yet sent to the IRS). */
  createReturns(taxYear: number, payer: Tax1099PayerData, forms: Tax1099RecipientForm[], correction?: Tax1099Correction): Promise<Tax1099CreateResult>;
  /** Sends created forms to the IRS (and mails / publishes recipient copies). */
  transmit(submissionId: string, recordIds: string[]): Promise<Tax1099StatusResult[]>;
  getStatus(submissionId: string, recordIds: string[]): Promise<Tax1099StatusResult[]>;
  /** The filed form as a PDF with the TIN masked: Copy B (recipient) or Copy C (payer). */
  getPdf(recordId: string, copy: "recipient" | "payer"): Promise<{ ok: true; pdf: ArrayBuffer } | { ok: false; reason: string }>;
}

export class Tax1099ProviderError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
  ) {
    super(redactTins(message));
    this.name = "Tax1099ProviderError";
  }
}

/** The provider configured on this deployment, or null when the feature is off. */
export function resolveTax1099Provider(bindings: Tax1099ProviderBindings, fetchImpl: typeof fetch = (...a) => fetch(...a)): Tax1099Provider | null {
  const id = bindings.TAXBANDITS_CLIENT_ID?.trim();
  const secret = bindings.TAXBANDITS_CLIENT_SECRET?.trim();
  const userToken = bindings.TAXBANDITS_USER_TOKEN?.trim();
  if (id && secret && userToken) {
    const mode: Tax1099ProviderMode = bindings.TAXBANDITS_ENV?.trim().toLowerCase() === "live" ? "live" : "sandbox";
    return new TaxBanditsProvider({ clientId: id, clientSecret: secret, userToken, mode }, fetchImpl);
  }
  return null;
}

/** Provider cost per form (US cents) for the pricing note, or null when not configured. */
export function tax1099FormPriceUsdMinor(bindings: Tax1099ProviderBindings): number | null {
  const n = Number(bindings.TAX_1099_FORM_PRICE_USD_MINOR);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

// ---------------------------------------------------------------------------------------------
// TaxBandits
// ---------------------------------------------------------------------------------------------

const TB_URLS = {
  sandbox: { api: "https://testapi.taxbandits.com", oauth: "https://testoauth.expressauth.net/v2/tbsauth" },
  live: { api: "https://api.taxbandits.com", oauth: "https://oauth.expressauth.net/v2/tbsauth" },
} as const;
const TB_VERSION = "v2.0.0";

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The JWS TaxBandits' OAuth endpoint expects: HS256 over {iss, sub, aud, iat} keyed with the client secret. */
export async function buildTaxBanditsJws(clientId: string, clientSecret: string, userToken: string, nowMs = Date.now()): Promise<string> {
  const enc = new TextEncoder();
  const header = b64url(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64url(enc.encode(JSON.stringify({ iss: clientId, sub: clientId, aud: userToken, iat: Math.floor(nowMs / 1000) })));
  const key = await crypto.subtle.importKey("raw", enc.encode(clientSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${payload}`)));
  return `${header}.${payload}.${b64url(sig)}`;
}

type TbError = { Id?: string; Name?: string; Message?: string };

function tbErrorText(errors: unknown): string | null {
  if (!Array.isArray(errors) || errors.length === 0) return null;
  return redactTins(
    (errors as TbError[])
      .map((e) => [e?.Name, e?.Message].filter(Boolean).join(": "))
      .filter(Boolean)
      .join("; ")
      .slice(0, 500),
  );
}

function tbAddress(a: UsPostalAddress) {
  return {
    Address1: a.address1,
    Address2: a.address2 || null,
    City: a.city,
    ProvinceOrState: a.state.toUpperCase(),
    ZipCd: a.zip,
    Country: "US",
  };
}

/**
 * Recipient copies: by email through the provider's secure online access when the partner agreed
 * to electronic delivery, otherwise by first-class mail. (Distribution type names per the v2.0.0
 * docs; ONLINE_ONLY to be confirmed against the sandbox.)
 */
function tbDistribution(d: "online" | "postal") {
  return d === "online"
    ? { DistributionType: "ONLINE_ONLY", PostalType: null }
    : { DistributionType: "POSTAL_ONLY", PostalType: "USPS_FIRST_CLASS" };
}

export class TaxBanditsProvider implements Tax1099Provider {
  readonly id = "taxbandits";
  readonly label = "TaxBandits";
  readonly mode: Tax1099ProviderMode;
  private readonly urls: { api: string; oauth: string };

  constructor(
    private readonly creds: { clientId: string; clientSecret: string; userToken: string; mode: Tax1099ProviderMode },
    private readonly fetchImpl: typeof fetch,
  ) {
    this.mode = creds.mode;
    this.urls = TB_URLS[creds.mode];
  }

  private async token(): Promise<string> {
    const cacheKey = `${this.mode}:${this.creds.clientId}`;
    const hit = tokenCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
    const jws = await buildTaxBanditsJws(this.creds.clientId, this.creds.clientSecret, this.creds.userToken);
    const res = await this.fetchImpl(this.urls.oauth, { method: "GET", headers: { Authentication: jws } });
    const body = (await res.json().catch(() => ({}))) as { AccessToken?: string; ExpiresIn?: number; Errors?: unknown };
    if (!res.ok || !body.AccessToken) {
      throw new Tax1099ProviderError(`TaxBandits sign-in failed (${res.status})${tbErrorText(body.Errors) ? `: ${tbErrorText(body.Errors)}` : ""}`, res.status || 502);
    }
    tokenCache.set(cacheKey, { token: body.AccessToken, expiresAt: Date.now() + Math.max(60, Number(body.ExpiresIn) || 3600) * 1000 });
    return body.AccessToken;
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; json: Record<string, any> }> {
    const token = await this.token();
    const res = await this.fetchImpl(`${this.urls.api}/${TB_VERSION}/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, any>;
    // 207 (some records failed) is handled per record by the caller.
    if (!res.ok && res.status !== 207) {
      throw new Tax1099ProviderError(`TaxBandits ${path} failed (${res.status})${tbErrorText(json.Errors) ? `: ${tbErrorText(json.Errors)}` : ""}`, res.status);
    }
    return { status: res.status, json };
  }

  async createReturns(taxYear: number, payer: Tax1099PayerData, forms: Tax1099RecipientForm[], correction?: Tax1099Correction): Promise<Tax1099CreateResult> {
    const returnData = forms.map((f) => {
      const ind = f.isBusiness ? null : splitIndividualName(f.name);
      const recipient = {
        TINDetails: { Format: "PLAIN_TIN", TINType: f.tinType, TIN: formatUsTin(f.tin, f.tinType) },
        BusinessNm: f.isBusiness ? f.name : null,
        IndividualNm: ind ? { FirstNm: ind.first, MiddleNm: ind.middle, LastNm: ind.last, Suffix: ind.suffix } : null,
        NameCtrl: null,
        DBADetails: null,
        Address: tbAddress(f.address),
        Email: f.email,
      };
      const formData = {
        NEC: usdMinorToDollars(f.box1UsdMinor),
        IsDirectSales: false,
        FedTaxWH: usdMinorToDollars(f.box4UsdMinor),
        Is2ndTINnot: false,
        AccountNum: f.payeeRef.slice(0, 20),
        States: null,
      };
      const manifest = { IsFederal: true, IsState: false, IsDistribution: true, DistributionDetails: tbDistribution(f.distribution) };
      if (correction) {
        const recipientChanges = correction.type === "RECIPIENT" || correction.type === "RECIPIENT_AMOUNT" || correction.type === "ADDRESS_ONLY";
        return {
          SequenceId: f.sequenceId,
          ReturnManifest: {
            ...manifest,
            CorrectionDetails: { FederalCorrectionType: correction.type, PrevReportedRecordId: correction.previousRecordId, OriginalFilingMethod: "IRIS", IRISUniqueIds: null },
          },
          CorrectRecipientData: recipientChanges ? { PayeeRef: f.payeeRef, ...recipient } : null,
          NECFormData: correction.type === "VOID" ? { ...formData, NEC: 0, FedTaxWH: 0 } : formData,
        };
      }
      return { SequenceId: f.sequenceId, ReturnManifest: { ...manifest, IsForced: false }, Recipient: { PayeeRef: f.payeeRef, ...recipient }, NECFormData: formData };
    });
    const body = {
      SubmissionManifest: { TaxYear: String(taxYear), IsFederal: true, IsState: false, IsDistribution: true, IsScheduleFiling: false, ScheduleFiling: null },
      ReturnHeader: {
        Business: {
          BusinessId: payer.providerBusinessId,
          TINDetails: { Format: "PLAIN_TIN", TINType: "EIN", TIN: formatUsTin(payer.ein, "EIN") },
          IndividualNm: null,
          BusinessNm: payer.legalName,
          NameCtrl: null,
          DBADetails: null,
          Address: tbAddress(payer.address),
          ContactDetails: payer.contactName || payer.phone || payer.email
            ? { ...splitContact(payer.contactName), Phone: payer.phone?.replace(/\D/g, "") || null, Email: payer.email }
            : null,
        },
      },
      ReturnData: returnData,
    };
    const { json } = await this.call("POST", correction ? "Form1099NECCorrection/Create" : "Form1099NEC/Create", body);
    const ok = (json.Form1099Records?.SuccessRecords ?? []) as Array<Record<string, any>>;
    const bad = (json.Form1099Records?.ErrorRecords ?? []) as Array<Record<string, any>>;
    return {
      submissionId: typeof json.SubmissionId === "string" ? json.SubmissionId : null,
      businessId: typeof json.BusinessId === "string" ? json.BusinessId : null,
      records: [
        ...ok.map((r) => ({
          sequenceId: String(r.SequenceId ?? ""),
          recordId: typeof r.RecordId === "string" ? r.RecordId : null,
          status: (r.Federal?.Status as string | undefined) ?? "CREATED",
          message: tbErrorText(r.Federal?.Errors),
        })),
        ...bad.map((r) => ({
          sequenceId: String(r.SequenceId ?? ""),
          recordId: null,
          status: "REJECTED_BY_PROVIDER",
          message: tbErrorText(r.Errors) ?? "The provider refused this form.",
        })),
      ],
    };
  }

  private parseStatuses(json: Record<string, any>): Tax1099StatusResult[] {
    const recs = (json.Form1099Records ?? json["1099Records"] ?? []) as Array<Record<string, any>>;
    return recs
      .filter((r) => typeof r.RecordId === "string")
      .map((r) => ({
        recordId: r.RecordId as string,
        status: (r.FederalStatus?.Status as string | undefined) ?? null,
        message: tbErrorText(r.FederalStatus?.Errors) ?? (typeof r.FederalStatus?.Message === "string" ? redactTins(r.FederalStatus.Message).slice(0, 500) : null),
      }));
  }

  async transmit(submissionId: string, recordIds: string[]): Promise<Tax1099StatusResult[]> {
    const { json } = await this.call("POST", "Form1099/transmit", { SubmissionId: submissionId, RecordIds: recordIds });
    return this.parseStatuses(json);
  }

  async getStatus(submissionId: string, recordIds: string[]): Promise<Tax1099StatusResult[]> {
    const q = new URLSearchParams({ submissionId, recordIds: recordIds.join(",") });
    const { json } = await this.call("GET", `Form1099/status?${q}`);
    return this.parseStatuses(json);
  }

  async getPdf(recordId: string, copy: "recipient" | "payer"): Promise<{ ok: true; pdf: ArrayBuffer } | { ok: false; reason: string }> {
    const q = new URLSearchParams({ RecordId: recordId, TINMaskType: "MASKED" });
    const { json } = await this.call("GET", `Form1099/requestpdfurls?${q}`);
    const recs = (json.Form1099Records ?? []) as Array<Record<string, any>>;
    const rec = recs.find((r) => r.RecordId === recordId) ?? recs[0];
    const path = (copy === "recipient" ? rec?.CopyB?.MaskedPath : rec?.CopyC?.MaskedPath) as string | undefined;
    if (!path || !/^https:\/\//i.test(path)) return { ok: false, reason: "pdf_not_ready" };
    // The PDF link is the provider's own storage URL; only https links it returned are fetched, and the
    // access token is sent only to the provider's API host (never to a storage or third-party host).
    const sameHost = new URL(path).host === new URL(this.urls.api).host;
    const res = await this.fetchImpl(path, sameHost ? { headers: { Authorization: `Bearer ${await this.token()}` } } : {});
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok || !/pdf|octet-stream/i.test(type)) return { ok: false, reason: "pdf_not_ready" };
    return { ok: true, pdf: await res.arrayBuffer() };
  }
}

function splitContact(name: string | null): { FirstNm: string | null; MiddleNm: null; LastNm: string | null; Suffix: null } {
  if (!name?.trim()) return { FirstNm: null, MiddleNm: null, LastNm: null, Suffix: null };
  const n = splitIndividualName(name);
  return { FirstNm: n.first, MiddleNm: null, LastNm: n.last, Suffix: null };
}

/** Test hook: forget cached provider tokens. */
export function resetTax1099ProviderTokensForTests(): void {
  tokenCache.clear();
}
