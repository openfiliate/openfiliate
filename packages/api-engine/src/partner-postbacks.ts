import { createId } from "@openfiliate/core";
import { isSafeOutboundWebhookUrl } from "./service.js";

/**
 * Partner postbacks: each partner can give one URL that we call (server to server, GET) when they
 * earn on a live sale or lead, and when one of their sales is refunded or reversed. Used by media
 * buyers and sub-networks to feed their own tracker (Voluum, RedTrack, Binom, Everflow…).
 *
 * - Macros in `{braces}` are replaced, URL-encoded: see `PARTNER_POSTBACK_MACROS`.
 * - Each call carries `X-OpenFiliate-Timestamp` and `X-OpenFiliate-Signature: v1=<hex>` where the
 *   signature is HMAC-SHA256(secret, `${timestamp}.${url}`), so a partner can reject forged calls.
 * - Only public https URLs (no private, loopback or metadata addresses); redirects are not followed.
 * - Failed calls are retried after 5 minutes, 30 minutes and 2 hours, then marked failed.
 */

export const PARTNER_POSTBACK_MACROS = [
  "event",
  "click_id",
  "sub1",
  "sub2",
  "sub3",
  "sub4",
  "sub5",
  "conversion_id",
  "order_id",
  "amount",
  "amount_minor",
  "commission",
  "commission_minor",
  "currency",
  "status",
  "test",
  "timestamp",
] as const;
export type PartnerPostbackMacro = (typeof PARTNER_POSTBACK_MACROS)[number];
export type PartnerPostbackEvent = "sale" | "lead" | "reversal" | "test";

const RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000, 2 * 3_600_000];
export const PARTNER_POSTBACK_MAX_URL = 1024;

const MACRO_RE = /\{([a-zA-Z0-9_]+)\}/g;

/** Macros in a template that we don't know (likely typos), so the partner can fix them before saving. */
export function unknownPostbackMacros(template: string): string[] {
  const known = new Set<string>(PARTNER_POSTBACK_MACROS);
  const out = new Set<string>();
  for (const m of template.matchAll(MACRO_RE)) if (!known.has(m[1]!.toLowerCase())) out.add(m[1]!);
  return [...out];
}

export function renderPostbackUrl(template: string, macros: Partial<Record<PartnerPostbackMacro, string>>): string {
  return template.trim().replace(MACRO_RE, (_, k: string) => encodeURIComponent(macros[k.toLowerCase() as PartnerPostbackMacro] ?? ""));
}

/** Checks a template with sample values: a public https URL once filled in. */
export function validatePostbackTemplate(template: string): { ok: true } | { ok: false; reason: string } {
  const t = template.trim();
  if (!t) return { ok: false, reason: "Enter a URL." };
  if (t.length > PARTNER_POSTBACK_MAX_URL) return { ok: false, reason: `Use at most ${PARTNER_POSTBACK_MAX_URL} characters.` };
  const unknown = unknownPostbackMacros(t);
  if (unknown.length) return { ok: false, reason: `Unknown macro: ${unknown.map((u) => `{${u}}`).join(", ")}.` };
  // A macro in the host would let a click's sub-ID choose where we send requests.
  // Fill the macros two different ways: if the parsed host (or port/userinfo) changes, a macro sits in
  // the address itself (this also catches forms like "https:/{sub1}/x" that a text check would miss).
  const hostOf = (fill: string) => {
    try {
      const u = new URL(renderPostbackUrl(t, Object.fromEntries(PARTNER_POSTBACK_MACROS.map((m) => [m, fill]))));
      return `${u.protocol}//${u.username}:${u.password}@${u.host}`;
    } catch {
      return null;
    }
  };
  const hostA = hostOf("a1");
  if (!hostA || hostA !== hostOf("b2")) return { ok: false, reason: "Macros can't be used in the domain name." };
  const probe = renderPostbackUrl(t, Object.fromEntries(PARTNER_POSTBACK_MACROS.map((m) => [m, "x"])));
  const safe = isSafeOutboundWebhookUrl(probe);
  return safe.ok ? { ok: true } : { ok: false, reason: safe.reason };
}

export function generatePostbackSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return `pbsec_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export async function signPostback(secret: string, timestampSec: number, url: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret) as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestampSec}.${url}`) as BufferSource));
  return Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Minor units as a plain decimal string in the currency's own precision (JPY 0, USD 2, KWD 3). */
export function minorToDecimalString(minor: number, currency: string): string {
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  const neg = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  if (digits === 0) return `${neg ? "-" : ""}${abs}`;
  const s = String(abs).padStart(digits + 1, "0");
  return `${neg ? "-" : ""}${s.slice(0, -digits)}.${s.slice(-digits)}`;
}

type DeliveryOutcome = { ok: boolean; httpStatus: number | null; error: string | null };

async function callPostback(url: string, secret: string): Promise<DeliveryOutcome> {
  const safe = isSafeOutboundWebhookUrl(url);
  if (!safe.ok) return { ok: false, httpStatus: null, error: `Blocked: ${safe.reason}` };
  if (!secret) return { ok: false, httpStatus: null, error: "The signing secret could not be read. Rotate it to resume postbacks." };
  const ts = Math.floor(Date.now() / 1000);
  try {
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(6_000),
      headers: {
        "User-Agent": "OpenFiliate-Postback/1.0",
        "X-OpenFiliate-Timestamp": String(ts),
        "X-OpenFiliate-Signature": `v1=${await signPostback(secret, ts, url)}`,
      },
    });
    await res.body?.cancel().catch(() => {});
    const ok = res.status >= 200 && res.status < 300;
    return { ok, httpStatus: res.status, error: ok ? null : res.status >= 300 && res.status < 400 ? "Redirects aren't followed; use the final URL." : `HTTP ${res.status}` };
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    return { ok: false, httpStatus: null, error: name === "TimeoutError" || name === "AbortError" ? "Timed out after 6 seconds" : "Couldn't connect" };
  }
}

/** Sends one postback now and logs it; a failure is queued for retry (except test sends). */
export async function deliverPartnerPostback(
  db: D1Database,
  input: { orgId: string; affiliateId: string; event: PartnerPostbackEvent; conversionId: string | null; url: string; secret: string },
): Promise<DeliveryOutcome & { id: string }> {
  const id = createId("ppbd");
  const now = Date.now();
  const out = await callPostback(input.url, input.secret);
  const retry = !out.ok && input.event !== "test" && !out.error?.startsWith("Blocked");
  await db
    .prepare(
      `INSERT INTO partner_postback_deliveries (id, org_id, affiliate_id, event, conversion_id, url, attempt, status, http_status, error, next_retry_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.orgId,
      input.affiliateId,
      input.event,
      input.conversionId,
      input.url,
      out.ok ? "delivered" : retry ? "retrying" : "failed",
      out.httpStatus,
      out.error,
      retry ? now + RETRY_DELAYS_MS[0]! : null,
      now,
      now,
    )
    .run()
    .catch(() => {});
  return { id, ...out };
}

/** Retries due postbacks (called by the same scheduled job that retries webhooks). */
export async function retryDuePartnerPostbacks(
  db: D1Database,
  decryptSecret: (enc: string, orgId: string) => Promise<string | null>,
  nowMs = Date.now(),
): Promise<number> {
  type DueRow = { id: string; url: string; attempt: number; secret_enc: string; org_id: string };
  const due = (
    await db
      .prepare(
        `SELECT d.id, d.url, d.attempt, p.secret_enc, p.org_id
         FROM partner_postback_deliveries d JOIN partner_postbacks p ON p.affiliate_id = d.affiliate_id
         WHERE d.status = 'retrying' AND d.next_retry_at <= ? ORDER BY d.next_retry_at ASC LIMIT 25`,
      )
      .bind(nowMs)
      .all<DueRow>()
      .catch(() => ({ results: [] as DueRow[] }))
  ).results;
  let n = 0;
  for (const d of due) {
    // Claim it first so two overlapping runs never send the same retry twice.
    const claim = await db
      .prepare("UPDATE partner_postback_deliveries SET next_retry_at = NULL WHERE id = ? AND status = 'retrying' AND next_retry_at IS NOT NULL")
      .bind(d.id)
      .run();
    if (!claim.meta?.changes) continue;
    const secret = (await decryptSecret(d.secret_enc, d.org_id)) ?? "";
    const out = await callPostback(d.url, secret);
    const attempt = d.attempt + 1;
    const delay = RETRY_DELAYS_MS[attempt - 1];
    const status = out.ok ? "delivered" : delay ? "retrying" : "failed";
    await db
      .prepare("UPDATE partner_postback_deliveries SET attempt = ?, status = ?, http_status = ?, error = ?, next_retry_at = ?, updated_at = ? WHERE id = ?")
      .bind(attempt, status, out.httpStatus, out.error, status === "retrying" ? nowMs + delay! : null, nowMs, d.id)
      .run();
    n++;
  }
  // Postbacks queued for a partner who has since removed their URL stop retrying.
  await db
    .prepare(
      "UPDATE partner_postback_deliveries SET status = 'failed', error = 'Postback removed', next_retry_at = NULL WHERE status = 'retrying' AND affiliate_id NOT IN (SELECT affiliate_id FROM partner_postbacks)",
    )
    .run()
    .catch(() => {});
  return n;
}
