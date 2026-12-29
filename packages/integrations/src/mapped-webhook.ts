import { parseCustomWebhook, type CustomWebhookParseResult } from "./custom.js";

/**
 * "Any payment provider" webhook sources.
 *
 * A merchant whose payment provider has no native OpenFiliate integration (Creem, Clink, Dodo, Razorpay,
 * an in-house billing system, …) pastes a source's receiving address into that provider's webhook
 * settings. Each delivery is:
 *   1. verified with the provider's own signature scheme (`SignatureScheme`),
 *   2. reshaped with a field mapping (`FieldMapping`) into OpenFiliate's custom event,
 *   3. validated by `parseCustomWebhook`, so it follows exactly the same rules as signed custom events.
 *
 * No code is needed on the merchant side; the mapping is suggested from a captured sample delivery.
 */

export type MappedEventType =
  | "sale"
  | "renewal"
  | "refund"
  | "chargeback"
  /** The seller won the dispute (or it was withdrawn): the commission taken back for it is restored. */
  | "chargeback_won"
  | "cancel"
  /** A renewal charge failed: the customer shows as past due until they pay or cancel. */
  | "payment_failed"
  | "ignore";

const MAPPED_EVENT_TYPES: readonly MappedEventType[] = [
  "sale", "renewal", "refund", "chargeback", "chargeback_won", "cancel", "payment_failed", "ignore",
];

export type SignatureScheme =
  /** standardwebhooks.com: webhook-id / webhook-timestamp / webhook-signature "v1,<b64>" (Dodo, Polar, Svix senders). */
  | { kind: "standard_webhooks" }
  /** HMAC of the raw body (or `timestamp.body`) in one header, hex or base64, optional prefix such as "sha256=". */
  | {
      kind: "hmac";
      header: string;
      algorithm: "sha256" | "sha1" | "sha512";
      encoding: "hex" | "base64";
      prefix?: string;
      signedPayload?: "body" | "timestamp.body";
      timestampHeader?: string;
      toleranceSec?: number;
    }
  /** Stripe-style "t=<ts>,v1=<hex>" header over `${t}.${body}`. */
  | { kind: "stripe_style"; header: string; toleranceSec?: number }
  /** The provider sends a fixed secret in a header (some small gateways). Weaker; held for review. */
  | { kind: "shared_secret_header"; header: string }
  /** The provider does not sign. Only the secret address protects it; every credit is held for review. */
  | { kind: "none" };

/**
 * Where each value is in the provider's payload. Every path may list alternatives, tried in order:
 * `object.order.id | object.last_transaction_id` (providers shape a first payment, a renewal and a refund
 * differently, and one mapping covers them all).
 */
export interface FieldMapping {
  /** Path to the event name, e.g. "eventType" or "event". */
  eventType: string;
  /** Provider event name → what it means. Unlisted names are ignored. */
  eventMap: Record<string, MappedEventType>;
  eventId?: string;
  orderId: string;
  /** For refunds: the ORIGINAL sale's order id when it differs from `orderId`. */
  refundOrderId?: string;
  /** Refunds and chargebacks: the amount given back, when it isn't at `amount` (which is often the original payment). */
  refundAmount?: string;
  refundCurrency?: string;
  /** Refunds without an amount: `true` at this path means only part was refunded (reported, never guessed as full). */
  partialRefundFlag?: string;
  /** Id of the dispute, so several events about one chargeback take the commission back once. */
  disputeId?: string;
  /** Chargebacks always take back the whole order (the provider's dispute amount can't be relied on). */
  fullChargebacks?: boolean;
  customerId?: string;
  email?: string;
  amount: string;
  /** "minor" = integer cents; "major" = decimal units (19.99). */
  amountUnit: "minor" | "major";
  currency?: string;
  /** Used when the payload has no currency. */
  defaultCurrency?: string;
  tax?: string;
  clickId?: string;
  couponCode?: string;
  referralHandle?: string;
  productId?: string;
  occurredAt?: string;
  /** Path that marks a test event: `true`, or a mode name such as "test" or "sandbox" (`testWhenFalse` for "livemode"). */
  testFlag?: string;
  testWhenFalse?: boolean;
}

const MAX_PATH = 200;
const MAX_PATHS = 600;
const TEST_MODES: ReadonlySet<string> = new Set(["true", "1", "test", "testing", "sandbox", "local", "test_mode"]);
const ZERO_DECIMAL = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);
const THREE_DECIMAL = new Set(["BHD", "JOD", "KWD", "OMR", "TND"]);

/** Reads `a.b[0].c` (also `$.a.b`, `a.0.c`, and keys containing dots via `a["x.y"]`). Never throws. */
export function readPath(obj: unknown, path: string | undefined): unknown {
  if (!path || path.length > MAX_PATH) return undefined;
  const p = path.trim().replace(/^\$\.?/, "");
  if (!p) return obj;
  const parts: string[] = [];
  const re = /([^.[\]]+)|\[(\d+)\]|\["([^"]+)"\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p))) parts.push(m[1] ?? m[2] ?? m[3] ?? "");
  let cur: unknown = obj;
  for (const key of parts) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") return undefined;
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

/** The values found at alternative paths (`a.b | c.d`), in order. */
function readAll(obj: unknown, paths: string | undefined): unknown[] {
  if (!paths) return [];
  return paths
    .split("|")
    .map((path) => (path.trim() ? readPath(obj, path) : undefined))
    .filter((v) => v !== undefined && v !== null && v !== "");
}

/** Reads the first of several alternative paths (`a.b | c.d`) that holds a value. */
export function readFirst(obj: unknown, paths: string | undefined): unknown {
  return readAll(obj, paths)[0];
}

const asString = (v: unknown): string | undefined =>
  typeof v === "string" ? v.trim() || undefined : typeof v === "number" && Number.isFinite(v) ? String(v) : undefined;

/** Converts an amount to integer minor units for the currency. */
export function toMinorUnits(raw: unknown, unit: "minor" | "major", currency: string): number | null {
  const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw.trim()) : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  if (unit === "minor") return Number.isInteger(n) ? n : Math.round(n);
  const cur = currency.toUpperCase();
  const factor = ZERO_DECIMAL.has(cur) ? 1 : THREE_DECIMAL.has(cur) ? 1000 : 100;
  return Math.round(n * factor);
}

export type MappedParseResult =
  | CustomWebhookParseResult
  | { ok: true; ignored: true; eventName: string };

/**
 * Applies a mapping to a provider payload and validates the result as an OpenFiliate custom event.
 * `webhookId` is the delivery id from the request headers, used when the mapping has no event id.
 */
export function applyFieldMapping(
  payload: unknown,
  mapping: FieldMapping,
  opts: { webhookId?: string; nowMs?: number } = {},
): MappedParseResult {
  if (!payload || typeof payload !== "object") return { ok: false, field: "body", message: "Payload must be a JSON object" };
  const at = (paths: string | undefined) => readFirst(payload, paths);
  const eventName = asString(at(mapping.eventType)) ?? "";
  const meaning = mapping.eventMap[eventName] ?? mapping.eventMap[eventName.toLowerCase()];
  if (!meaning || meaning === "ignore") return { ok: true, ignored: true, eventName };

  const isReversal = meaning === "refund" || meaning === "chargeback";
  const aboutOriginalSale = isReversal || meaning === "chargeback_won";
  const wholeOrder = meaning === "chargeback" && mapping.fullChargebacks === true;
  const currency = (
    (isReversal ? asString(at(mapping.refundCurrency)) : undefined) ??
    asString(at(mapping.currency)) ??
    mapping.defaultCurrency ??
    ""
  ).toUpperCase();
  const amountPath = isReversal && mapping.refundAmount ? mapping.refundAmount : mapping.amount;
  const amountMinor = wholeOrder ? null : toMinorUnits(at(amountPath), mapping.amountUnit, currency || "USD");
  // Nothing was charged (a free trial): some providers still state the plan's usual tax.
  const taxMinor = !isReversal && mapping.tax && amountMinor !== 0 ? toMinorUnits(at(mapping.tax), mapping.amountUnit, currency || "USD") : 0;
  // A refund can name its sale in several ways; an older sale may be recorded under a later one.
  const originalIds = aboutOriginalSale
    ? [...new Set(readAll(payload, mapping.refundOrderId).map(asString).filter((id): id is string => Boolean(id)))]
    : [];
  const orderId = originalIds[0] ?? asString(at(mapping.orderId));
  const testRaw = at(mapping.testFlag);
  const isTest = mapping.testFlag
    ? mapping.testWhenFalse
      ? testRaw === false || testRaw === "false"
      : testRaw === true || testRaw === 1 || (typeof testRaw === "string" && TEST_MODES.has(testRaw.trim().toLowerCase()))
    : false;
  const disputeId = meaning === "chargeback" ? asString(at(mapping.disputeId)) : undefined;
  const eventId = disputeId ? `dispute_${disputeId}` : asString(at(mapping.eventId)) ?? (opts.webhookId ? opts.webhookId : undefined);

  const canonical: Record<string, unknown> = {
    type: meaning,
    id: eventId ?? (orderId ? `${meaning}_${orderId}` : undefined),
    orderId,
    customerId: asString(at(mapping.customerId)),
    email: asString(at(mapping.email)),
    amountMinor: amountMinor ?? undefined,
    taxMinor: taxMinor ?? 0,
    currency: currency || undefined,
    clickId: asString(at(mapping.clickId)),
    couponCode: asString(at(mapping.couponCode)),
    referralHandle: asString(at(mapping.referralHandle)),
    productId: asString(at(mapping.productId)),
    occurredAt: at(mapping.occurredAt) as string | number | undefined,
    test: isTest,
  };
  if (isReversal && amountMinor === null) {
    // A refund whose amount we were told where to find, but isn't there, may be a partial one: say so
    // instead of taking the whole commission back.
    const partial = at(mapping.partialRefundFlag);
    if (!wholeOrder && (partial === true || partial === "true" || (mapping.refundAmount && partial !== false && partial !== "false"))) {
      return { ok: false, field: "refundAmount", message: "The refunded amount isn't at this path, so the refund wasn't applied" };
    }
    canonical.fullRefund = true;
  }
  const parsed = parseCustomWebhook(canonical, { webhookId: opts.webhookId ?? "", nowMs: opts.nowMs });
  if (parsed.ok && originalIds.length > 1 && (parsed.event.kind === "refund_or_dispute" || parsed.event.kind === "dispute_won")) {
    parsed.event.additionalOrderIds = originalIds.slice(1);
  }
  return parsed;
}

/* --------------------------------- signatures --------------------------------- */

const enc = new TextEncoder();
const timingSafeEqual = (a: string, b: string): boolean => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
const toB64 = (buf: ArrayBuffer) => {
  let s = "";
  for (const x of new Uint8Array(buf)) s += String.fromCharCode(x);
  return btoa(s);
};
const b64ToBytes = (b64: string): Uint8Array | null => {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};
async function hmac(alg: "sha256" | "sha1" | "sha512", key: Uint8Array, msg: string): Promise<ArrayBuffer> {
  const name = alg === "sha1" ? "SHA-1" : alg === "sha512" ? "SHA-512" : "SHA-256";
  const k = await crypto.subtle.importKey("raw", key as BufferSource, { name: "HMAC", hash: name }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}

export type SignatureCheck = { ok: true; strength: "signed" | "shared_secret" | "unsigned" } | { ok: false; reason: string };

/** Verifies a delivery against the source's scheme. `secret` is the provider's signing secret. */
export async function verifyMappedSignature(
  scheme: SignatureScheme,
  rawBody: string,
  headers: Headers,
  secret: string,
  nowMs: number = Date.now(),
): Promise<SignatureCheck> {
  const within = (tsSec: number, tol = 300) => Number.isFinite(tsSec) && Math.abs(nowMs / 1000 - tsSec) <= tol;
  switch (scheme.kind) {
    case "none":
      return { ok: true, strength: "unsigned" };
    case "shared_secret_header": {
      const got = headers.get(scheme.header) ?? "";
      return secret && got && timingSafeEqual(got.trim(), secret.trim())
        ? { ok: true, strength: "shared_secret" }
        : { ok: false, reason: `Header ${scheme.header} does not match the saved secret` };
    }
    case "standard_webhooks": {
      const id = headers.get("webhook-id"), ts = headers.get("webhook-timestamp"), sig = headers.get("webhook-signature");
      if (!id || !ts || !sig) return { ok: false, reason: "webhook-id, webhook-timestamp and webhook-signature headers are required" };
      if (!within(Number(ts))) return { ok: false, reason: "webhook-timestamp is more than 5 minutes off" };
      const keyB64 = secret.startsWith("whsec_") ? secret.slice(6) : secret;
      const key = b64ToBytes(keyB64) ?? enc.encode(secret);
      const expected = toB64(await hmac("sha256", key, `${id}.${ts}.${rawBody}`));
      const match = sig.split(" ").some((part) => {
        const [ver, val] = part.split(",");
        return ver === "v1" && typeof val === "string" && timingSafeEqual(val, expected);
      });
      return match ? { ok: true, strength: "signed" } : { ok: false, reason: "Signature does not match" };
    }
    case "stripe_style": {
      const header = headers.get(scheme.header) ?? "";
      const parts = Object.fromEntries(
        header.split(",").map((kv) => {
          const i = kv.indexOf("=");
          return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
        }),
      );
      const t = Number(parts.t);
      if (!parts.t || !parts.v1) return { ok: false, reason: `Header ${scheme.header} must look like t=…,v1=…` };
      if (!within(t, scheme.toleranceSec ?? 300)) return { ok: false, reason: "Signature timestamp is too old or in the future" };
      const expected = toHex(await hmac("sha256", enc.encode(secret), `${parts.t}.${rawBody}`));
      const sigs = header.split(",").filter((kv) => kv.trim().startsWith("v1=")).map((kv) => kv.trim().slice(3));
      return sigs.some((s) => timingSafeEqual(s, expected)) ? { ok: true, strength: "signed" } : { ok: false, reason: "Signature does not match" };
    }
    case "hmac": {
      let got = (headers.get(scheme.header) ?? "").trim();
      if (!got) return { ok: false, reason: `Missing ${scheme.header} header` };
      if (scheme.prefix && got.toLowerCase().startsWith(scheme.prefix.toLowerCase())) got = got.slice(scheme.prefix.length);
      let msg = rawBody;
      if (scheme.signedPayload === "timestamp.body") {
        const ts = headers.get(scheme.timestampHeader ?? "") ?? "";
        if (!ts) return { ok: false, reason: `Missing ${scheme.timestampHeader} header` };
        const tsNum = Number(ts) > 1e12 ? Number(ts) / 1000 : Number(ts);
        if (!within(tsNum, scheme.toleranceSec ?? 300)) return { ok: false, reason: "Signature timestamp is too old or in the future" };
        msg = `${ts}.${rawBody}`;
      }
      const mac = await hmac(scheme.algorithm, enc.encode(secret), msg);
      const expected = scheme.encoding === "hex" ? toHex(mac) : toB64(mac);
      const ok = scheme.encoding === "hex" ? timingSafeEqual(got.toLowerCase(), expected) : timingSafeEqual(got, expected);
      return ok ? { ok: true, strength: "signed" } : { ok: false, reason: "Signature does not match" };
    }
    default:
      return { ok: false, reason: "Unknown signature scheme" };
  }
}

/** Validates a scheme object coming from the console/API. Returns an error message or null. */
export function validateSignatureScheme(s: unknown): string | null {
  if (!s || typeof s !== "object") return "signature is required";
  const o = s as Record<string, unknown>;
  const header = typeof o.header === "string" ? o.header.trim() : "";
  const headerOk = /^[A-Za-z0-9-]{1,64}$/.test(header);
  switch (o.kind) {
    case "none":
    case "standard_webhooks":
      return null;
    case "shared_secret_header":
    case "stripe_style":
      return headerOk ? null : "signature.header must be a header name";
    case "hmac":
      if (!headerOk) return "signature.header must be a header name";
      if (!["sha256", "sha1", "sha512"].includes(String(o.algorithm))) return "signature.algorithm must be sha256, sha1 or sha512";
      if (!["hex", "base64"].includes(String(o.encoding))) return "signature.encoding must be hex or base64";
      if (o.signedPayload === "timestamp.body" && !/^[A-Za-z0-9-]{1,64}$/.test(String(o.timestampHeader ?? "")))
        return "signature.timestampHeader is required when the timestamp is signed";
      return null;
    default:
      return "signature.kind must be standard_webhooks, hmac, stripe_style, shared_secret_header or none";
  }
}

/** Validates a field mapping from the console/API. Returns an error message or null. */
export function validateFieldMapping(m: unknown): string | null {
  if (!m || typeof m !== "object") return "mapping is required";
  const o = m as Record<string, unknown>;
  for (const k of ["eventType", "orderId", "amount"] as const) {
    if (typeof o[k] !== "string" || !(o[k] as string).trim()) return `mapping.${k} is required`;
  }
  if (o.amountUnit !== "minor" && o.amountUnit !== "major") return "mapping.amountUnit must be minor or major";
  if (!o.eventMap || typeof o.eventMap !== "object") return "mapping.eventMap is required";
  const vals = Object.values(o.eventMap as Record<string, unknown>);
  if (!vals.some((v) => v === "sale" || v === "renewal")) return "mapping.eventMap needs at least one event that means a sale";
  if (vals.some((v) => !(MAPPED_EVENT_TYPES as readonly string[]).includes(String(v)))) {
    return `mapping.eventMap values must be one of: ${MAPPED_EVENT_TYPES.join(", ")}`;
  }
  for (const [k, v] of Object.entries(o)) {
    if (typeof v !== "string") continue;
    if (v.length > MAX_PATHS || v.split("|").some((p) => p.trim().length > MAX_PATH)) return `mapping.${k} is too long`;
  }
  return null;
}

/* ------------------------------ mapping suggestions ------------------------------ */

type Found = { path: string; value: unknown };
function walk(obj: unknown, base: string, out: Found[], depth = 0): void {
  if (depth > 6 || obj === null || typeof obj !== "object" || out.length > 2000) return;
  if (Array.isArray(obj)) {
    if (obj.length) walk(obj[0], `${base}[0]`, out, depth + 1);
    return;
  }
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const p = base ? `${base}.${k}` : k;
    out.push({ path: p, value: v });
    if (v && typeof v === "object") walk(v, p, out, depth + 1);
  }
}

const leaf = (p: string) => p.split(".").pop()!.replace(/\[\d+\]$/, "").toLowerCase();
function pick(found: Found[], names: string[], pred: (v: unknown) => boolean = () => true): string | undefined {
  for (const n of names) {
    const hit = found
      .filter((f) => leaf(f.path) === n && pred(f.value))
      .sort((a, b) => a.path.split(".").length - b.path.split(".").length)[0];
    if (hit) return hit.path;
  }
  return undefined;
}

/**
 * Suggests a mapping from one captured sample delivery. The merchant reviews it in the console;
 * nothing is applied automatically.
 */
export function suggestFieldMapping(sample: unknown): Partial<FieldMapping> & { sampleEventName?: string } {
  const found: Found[] = [];
  walk(sample, "", found);
  const isStr = (v: unknown) => typeof v === "string" && v.length > 0;
  const isNum = (v: unknown) => typeof v === "number" || (typeof v === "string" && /^\d+(\.\d+)?$/.test(v));
  const eventType = pick(found, ["eventtype", "event_type", "event", "type", "topic", "name"], isStr);
  const amount = pick(
    found,
    ["amount_total", "total_amount", "amount_paid", "grand_total", "total", "amount", "price", "payment_amount", "subtotal"],
    isNum,
  );
  const amountVal = amount ? readPath(sample, amount) : undefined;
  const amountUnit: "minor" | "major" =
    typeof amountVal === "string" && amountVal.includes(".") ? "major" : typeof amountVal === "number" && !Number.isInteger(amountVal) ? "major" : "minor";
  const metaRef = found.find((f) => /(^|\.)(metadata|custom_data|custom_fields|notes|meta|extra)\./i.test(f.path) && /of_?(click|cid|clk)|click_?id|clickid/i.test(leaf(f.path)));
  const metaCode =
    found.find((f) => /(coupon|discount|promo)_?code$/i.test(leaf(f.path)) && isStr(f.value)) ??
    found.find((f) => /^(code|name)$/.test(leaf(f.path)) && /(coupon|discount|promo)s?(\[\d+\])?$/i.test(f.path.split(".").slice(-2, -1)[0] ?? "") && isStr(f.value)) ??
    found.find((f) => /^(coupon|discount|promo)$/i.test(leaf(f.path)) && isStr(f.value));
  const metaHandle = found.find((f) => /(^|\.)(metadata|custom_data|notes|meta)\./i.test(f.path) && /^(of_)?(ref|via|affiliate|referral|partner)$/i.test(leaf(f.path)));
  const sampleEventName = eventType ? asString(readPath(sample, eventType)) : undefined;
  const refundAmount = pick(found, ["refund_amount", "amount_refunded", "refunded_amount"], isNum) ??
    found.find((f) => leaf(f.path) === "amount" && /(^|\.)refunds?(\[\d+\])?\./i.test(f.path) && isNum(f.value))?.path;
  const parentOf = (path: string) => (path.split(".").slice(-2, -1)[0] ?? "").replace(/\[\d+\]$/, "").toLowerCase();
  const idUnder = (re: RegExp) =>
    found
      .filter((f) => leaf(f.path) === "id" && re.test(parentOf(f.path)) && isStr(f.value))
      .sort((x, y) => x.path.split(".").length - y.path.split(".").length)[0]?.path;
  const eventIdPath = pick(found, ["event_id", "webhook_id"], isStr) ?? (found.some((f) => f.path === "id") ? "id" : undefined);
  const orderId =
    pick(found, ["order_id", "orderid", "payment_id", "transaction_id", "invoice_id", "checkout_id"], isStr) ??
    idUnder(/^(order|payment|transaction|invoice|charge|sale|purchase)s?$/) ??
    idUnder(/^(checkout|object|data|entity)$/) ??
    found.find((f) => leaf(f.path) === "id" && f.path !== eventIdPath && isStr(f.value))?.path;
  const customerId =
    pick(found, ["customer_id", "customerid", "user_id", "buyer_id"], isStr) ??
    idUnder(/^(customer|buyer|user|payer)$/) ??
    pick(found, ["customer"], isStr);
  const testFlag = pick(found, ["livemode", "test", "test_mode", "is_test", "sandbox"], (v) => typeof v === "boolean");
  return {
    eventType,
    sampleEventName,
    eventId: eventIdPath,
    orderId,
    customerId,
    email: pick(found, ["email", "customer_email", "buyer_email", "payer_email"], (v) => isStr(v) && String(v).includes("@")),
    amount,
    amountUnit,
    refundAmount,
    currency: pick(found, ["currency", "currency_code", "currencycode"], (v) => isStr(v) && /^[A-Za-z]{3}$/.test(String(v))),
    tax: pick(found, ["tax", "tax_amount", "total_tax"], isNum),
    clickId: metaRef?.path,
    couponCode: metaCode?.path,
    referralHandle: metaHandle?.path,
    productId: pick(found, ["product_id", "productid", "plan_id", "sku", "price_id"], isStr),
    occurredAt: pick(found, ["created_at", "occurred_at", "timestamp", "created"], (v) => isStr(v) || typeof v === "number"),
    testFlag,
    ...(testFlag && leaf(testFlag) === "livemode" ? { testWhenFalse: true } : {}),
  };
}

/** A first guess at what a provider's event name means, for events no preset lists. The merchant reviews it. */
export function guessEventMeaning(name: string): MappedEventType {
  const n = name.toLowerCase();
  if (/dispute|chargeback/.test(n)) {
    return /won|cancel|withdrawn|revers/.test(n) ? "chargeback_won" : /open|creat|lost|accept/.test(n) ? "chargeback" : "ignore";
  }
  if (/fail|pending|expired|void|declin/.test(n)) return "ignore";
  if (/refund/.test(n)) return "refund";
  return /(paid|succeed|complete|captur|charge|order)/.test(n) && !/cancel/.test(n) ? "sale" : "ignore";
}
