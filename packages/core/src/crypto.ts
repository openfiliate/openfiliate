const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function fromHex(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return new Uint8Array(new ArrayBuffer(0));
  }
  const out = new Uint8Array(new ArrayBuffer(hex.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return toHex(new Uint8Array(hash));
}

export async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return toHex(new Uint8Array(sig));
}

/**
 * Constant-time comparison safe for Cloudflare Workers & Node Web Crypto.
 * Pads both inputs to a uniform length (>= 64 bytes) so comparison time never leaks secret length.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const len = Math.max(aBytes.length, bBytes.length, 64);
  const bufA = new Uint8Array(len);
  const bufB = new Uint8Array(len);
  bufA.set(aBytes);
  bufB.set(bBytes);

  const subtleAny = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (x: ArrayBufferView, y: ArrayBufferView) => boolean;
  };
  let bytesMatch: boolean;
  if (typeof subtleAny.timingSafeEqual === "function") {
    bytesMatch = subtleAny.timingSafeEqual(bufA, bufB);
  } else {
    let diff = 0;
    for (let i = 0; i < len; i++) {
      diff |= bufA[i]! ^ bufB[i]!;
    }
    bytesMatch = diff === 0;
  }
  const lengthsMatch = (aBytes.length ^ bBytes.length) === 0;
  return bytesMatch && lengthsMatch;
}

/**
 * Signs an outbound OpenFiliate webhook payload with replay timestamp:
 * `t=<unix_sec>,v1=<hmac_sha256_hex>` (or `t=<unix_sec>,v1=<new_hex>,v1=<prev_hex>` during rolling rotation).
 */
export async function signWebhookHeader(
  rawBody: string,
  secret: string,
  timestampOrOptions: number | { timestampSec?: number; previousSecret?: string | null } = Math.floor(Date.now() / 1000),
): Promise<string> {
  const timestampSec =
    typeof timestampOrOptions === "number"
      ? timestampOrOptions
      : (timestampOrOptions.timestampSec ?? Math.floor(Date.now() / 1000));
  const previousSecret =
    typeof timestampOrOptions === "object" && timestampOrOptions !== null
      ? timestampOrOptions.previousSecret
      : null;
  const signedPayload = `${timestampSec}.${rawBody}`;
  const digest = await hmacSha256Hex(secret, signedPayload);
  if (previousSecret && previousSecret.trim() && previousSecret !== secret) {
    const prevDigest = await hmacSha256Hex(previousSecret, signedPayload);
    return `t=${timestampSec},v1=${digest},v1=${prevDigest}`;
  }
  return `t=${timestampSec},v1=${digest}`;
}

export async function verifyWebhookHeader(
  rawBody: string,
  header: string | null | undefined,
  secret: string,
  toleranceSec = 300,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!header || !secret) return false;
  let ts = NaN;
  const v1Candidates: string[] = [];
  for (const kv of header.split(",")) {
    const idx = kv.indexOf("=");
    if (idx === -1) continue;
    const key = kv.slice(0, idx).trim();
    const val = kv.slice(idx + 1).trim();
    if (key === "t" && Number.isNaN(ts)) {
      ts = Number(val);
    } else if (key === "v1" && val) {
      v1Candidates.push(val);
    }
  }
  if (!Number.isFinite(ts) || v1Candidates.length === 0) return false;
  if (Math.abs(nowSec - ts) > toleranceSec) return false;
  const expected = await hmacSha256Hex(secret, `${ts}.${rawBody}`);
  let matched = false;
  for (const cand of v1Candidates) {
    if (timingSafeEqualString(expected, cand)) {
      matched = true;
    }
  }
  return matched;
}

function resolveStandardWebhookSecretBytes(secret: string): Uint8Array<ArrayBuffer> {
  const trimmed = secret.trim();
  if (trimmed.startsWith("whsec_")) {
    const rawB64 = trimmed.slice(6);
    if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(rawB64)) {
      try {
        const normalized = rawB64.replace(/-/g, "+").replace(/_/g, "/");
        const mod = normalized.length % 4;
        if (mod !== 1) {
          const padded = mod === 0 ? normalized : normalized + "=".repeat(4 - mod);
          const bin = atob(padded);
          // Official Standard Webhooks secrets decode to >= 16 bytes (24-64 bytes); short test strings like "whsec_test" fall back to UTF-8
          if (bin.length >= 16) {
            const bytes = new Uint8Array(new ArrayBuffer(bin.length));
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return bytes;
          }
        }
      } catch {
        // Fall back to UTF-8 encoding if non-base64 secret string follows whsec_
      }
    }
  }
  const utf8 = encoder.encode(trimmed);
  const out = new Uint8Array(new ArrayBuffer(utf8.length));
  out.set(utf8);
  return out;
}

async function hmacSha256Base64(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    resolveStandardWebhookSecretBytes(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload)));
  let binary = "";
  for (let i = 0; i < sig.length; i++) binary += String.fromCharCode(sig[i]!);
  return btoa(binary);
}

/**
 * Standard Webhooks (Svix / Polar compatible) outbound signing headers:
 * `webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<base64> [v1,<prev_base64>]`
 */
export async function signStandardWebhookHeaders(
  webhookId: string,
  rawBody: string,
  secret: string,
  options: { timestampSec?: number; previousSecret?: string | null } = {},
): Promise<{ "webhook-id": string; "webhook-timestamp": string; "webhook-signature": string }> {
  const ts = options.timestampSec ?? Math.floor(Date.now() / 1000);
  const toSign = `${webhookId}.${ts}.${rawBody}`;
  const sigs = [`v1,${await hmacSha256Base64(secret, toSign)}`];
  if (options.previousSecret && options.previousSecret.trim() && options.previousSecret !== secret) {
    sigs.push(`v1,${await hmacSha256Base64(options.previousSecret, toSign)}`);
  }
  return {
    "webhook-id": webhookId,
    "webhook-timestamp": String(ts),
    "webhook-signature": sigs.join(" "),
  };
}

export async function verifyStandardWebhookHeaders(
  rawBody: string,
  headers: {
    webhookId: string | null | undefined;
    webhookTimestamp: string | null | undefined;
    webhookSignature: string | null | undefined;
  },
  secret: string,
  toleranceSec = 300,
  nowSec: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const id = headers.webhookId?.trim();
  const tsStr = headers.webhookTimestamp?.trim();
  const sigHeader = headers.webhookSignature?.trim();
  if (!id || !tsStr || !sigHeader || !secret) return false;
  const ts = Number(tsStr);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > toleranceSec) return false;
  const candidates = sigHeader
    .split(/\s+/)
    .filter((tok) => tok.startsWith("v1,"))
    .map((tok) => tok.slice(3).trim())
    .filter(Boolean);
  if (candidates.length === 0) return false;
  const expected = await hmacSha256Base64(secret, `${id}.${ts}.${rawBody}`);
  let matched = false;
  for (const cand of candidates) {
    if (timingSafeEqualString(expected, cand)) matched = true;
  }
  return matched;
}

const KNOWN_INSECURE_DEV_SECRETS = new Set([
  "openfiliate-dev-signing-secret",
  "openfiliate-dev-secret",
  "openfiliate-dev-only-loopback-signing-secret-32b",
  "openfiliate-local-dev-secret-change-in-prod",
  "openfiliate-cloud-local-secret",
  "change_me_to_random_64_char_hex_secret",
  "changeme",
  "secret",
  "development",
]);

export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  return (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h === "127.0.0.1" ||
    h === "::1" ||
    h.endsWith(".test") ||
    h.endsWith(".example") ||
    h.endsWith(".local")
  );
}

/**
 * Whether a request came in through Cloudflare's edge, so checks that are relaxed for local tooling must apply.
 * `request.cf` alone isn't enough: it is lost when a request is rebuilt (`new Request(url, request)` after an
 * own-property copy), which would silently turn those checks off. Cloudflare sets `CF-Ray` on every request it
 * forwards, callers can't remove it, and headers survive rebuilding.
 */
export function isEdgeRequest(request: Request): boolean {
  return (request as Request & { cf?: unknown }).cf !== undefined || request.headers.has("CF-Ray");
}

/**
 * Resolves and validates `SIGNING_SECRET`, failing closed on production origins if missing,
 * shorter than 32 chars, or left at a known local development placeholder.
 */
export function resolveVerifiedSigningSecret(
  configuredSecret: string | undefined | null,
  optionsOrUrl: { requestUrl?: string | null; allowDevFallback?: boolean } | string | null = {},
  devFallbackSecret?: string,
): string {
  const opts =
    typeof optionsOrUrl === "string" || optionsOrUrl === null
      ? { requestUrl: optionsOrUrl }
      : (optionsOrUrl ?? {});
  const trimmed = (configuredSecret ?? "").trim();
  const isDevOrigin = (() => {
    if (opts.allowDevFallback === true) return true;
    if (opts.allowDevFallback === false) return false;
    if (!opts.requestUrl) return false;
    try {
      return isLoopbackHostname(new URL(opts.requestUrl).hostname);
    } catch {
      return false;
    }
  })();

  if (!trimmed) {
    if (isDevOrigin) {
      return devFallbackSecret || "openfiliate-dev-only-loopback-signing-secret-32b";
    }
    throw new Error("MISCONFIGURED_SIGNING_SECRET: SIGNING_SECRET must be configured in production");
  }
  const isInsecureDefault =
    KNOWN_INSECURE_DEV_SECRETS.has(trimmed) ||
    /^(change[-_]?me|replace[-_]?me)/i.test(trimmed) ||
    Boolean(devFallbackSecret && trimmed === devFallbackSecret);
  if (!isDevOrigin && (trimmed.length < 16 || isInsecureDefault)) {
    throw new Error(
      "MISCONFIGURED_SIGNING_SECRET: SIGNING_SECRET must be at least 16 characters and not a default development value",
    );
  }
  return trimmed;
}

/**
 * Signs a short-lived HMAC token (used for SSO embeds, signed client conversions, and click tokens).
 */
export async function signPayloadToken<T extends Record<string, unknown>>(
  payload: T,
  secret: string,
): Promise<string> {
  const json = JSON.stringify(payload);
  const b64 = toBase64Url(encoder.encode(json));
  const sig = await hmacSha256Hex(secret, b64);
  return `${b64}.${sig}`;
}

export async function verifyPayloadToken<T extends Record<string, unknown>>(
  token: string,
  secret: string,
  options?: { expectedScope?: string | readonly string[] },
): Promise<T | null> {
  if (!token || !secret) return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  const b64 = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expected = await hmacSha256Hex(secret, b64);
  if (!timingSafeEqualString(expected, sig)) return null;
  try {
    const json = decoder.decode(fromBase64Url(b64));
    const parsed = JSON.parse(json) as T & { exp?: number; scope?: unknown; typ?: unknown };
    if (typeof parsed.exp === "number" && Date.now() > parsed.exp) {
      return null;
    }
    if (options?.expectedScope !== undefined) {
      const allowed = Array.isArray(options.expectedScope)
        ? options.expectedScope
        : [options.expectedScope];
      const tokenScope =
        typeof parsed.scope === "string"
          ? parsed.scope
          : typeof parsed.typ === "string"
            ? parsed.typ
            : "";
      if (!tokenScope || !allowed.includes(tokenScope)) {
        return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * PBKDF2-SHA256 password hashing (100,000 iterations — Cloudflare Workers Web Crypto native).
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const baseKey = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: 100_000 },
    baseKey,
    256,
  );
  return `pbkdf2_sha256$100000$${toHex(salt)}$${toHex(new Uint8Array(derived))}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iterations = Number(parts[1]);
  const salt = fromHex(parts[2]!);
  const expectedHex = parts[3]!;
  if (!Number.isFinite(iterations) || salt.length === 0) return false;
  const baseKey = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    baseKey,
    256,
  );
  return timingSafeEqualString(toHex(new Uint8Array(derived)), expectedHex);
}

/**
 * Legacy v1 AES-256-GCM (key = SHA-256 of the given secret, no AAD). Kept so v1 values stay readable.
 * @deprecated New stored values use `encryptField` (data-encryption.ts): DATA_ENCRYPTION_KEY, per-org
 * keys, AAD bound to org + purpose, key ids for rotation.
 */
export async function encryptAesGcm(plaintext: string, masterKeyString: string): Promise<string> {
  const keyBytes = await crypto.subtle.digest("SHA-256", encoder.encode(masterKeyString));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(plaintext));
  return `v1.${toHex(iv)}.${toHex(new Uint8Array(cipher))}`;
}

export async function decryptAesGcm(ciphertext: string, masterKeyString: string): Promise<string> {
  const parts = ciphertext.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted payload format");
  }
  const keyBytes = await crypto.subtle.digest("SHA-256", encoder.encode(masterKeyString));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-GCM" }, false, ["decrypt"]);
  const iv = fromHex(parts[1]!);
  const data = fromHex(parts[2]!);
  if (iv.length !== 12 || data.length === 0) {
    throw new Error("Invalid encrypted payload format");
  }
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return decoder.decode(plain);
}

/**
 * Decrypts a legacy AES-256-GCM `v1.<iv>.<cipher>` value; anything else (including unencrypted
 * legacy plaintext) is null, never returned as a secret.
 * @deprecated Stored values use `decryptField` / `decryptStoredField` (data-encryption.ts), which
 * read v1 and v2 and bind each value to its org and purpose.
 */
export async function decryptMaybeAesGcm(
  stored: string | null | undefined,
  masterKeyString: string,
): Promise<string | null> {
  if (!stored) return null;
  if (stored.startsWith("v1.") && stored.split(".").length === 3) {
    try {
      return await decryptAesGcm(stored, masterKeyString);
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Normalizes emails for accurate self-referral detection (handles Gmail dots & +alias tags).
 */
export function normalizeEmail(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  if (domain === "protonmail.com" || domain === "pm.me") domain = "proton.me";
  const plus = local.indexOf("+");
  if (plus !== -1) local = local.slice(0, plus);
  if (domain === "gmail.com") {
    local = local.replace(/\./g, "");
  }
  return `${local}@${domain}`;
}

export function normalizeCouponCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}

/**
 * Extracts coarse IP subnet (/24 IPv4 or /48 IPv6) for privacy-safe self-referral comparison.
 * Normalizes IPv4-mapped IPv6 (`::ffff:a.b.c.d`) and compressed IPv6 (`::`) to canonical prefixes.
 */
export function extractIpSubnet(ip: string | null | undefined): string | null {
  if (!ip) return null;
  let trimmed = ip.trim().toLowerCase();
  if (trimmed.startsWith("::ffff:") && trimmed.slice(7).includes(".")) {
    trimmed = trimmed.slice(7);
  }
  if (
    trimmed === "::1" ||
    trimmed === "0:0:0:0:0:0:0:1" ||
    trimmed === "localhost" ||
    trimmed.startsWith("127.")
  ) {
    return null;
  }
  if (trimmed.includes(".") && !trimmed.includes(":")) {
    const octets = trimmed.split(".");
    if (octets.length === 4) return `${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }
  if (trimmed.includes(":")) {
    const zoneIdx = trimmed.indexOf("%");
    const cleanV6 = zoneIdx !== -1 ? trimmed.slice(0, zoneIdx) : trimmed;
    const dblIdx = cleanV6.indexOf("::");
    let hextets: string[];
    if (dblIdx !== -1) {
      const left = cleanV6.slice(0, dblIdx) ? cleanV6.slice(0, dblIdx).split(":") : [];
      const right = cleanV6.slice(dblIdx + 2) ? cleanV6.slice(dblIdx + 2).split(":") : [];
      const fillCount = Math.max(0, 8 - left.length - right.length);
      hextets = [...left, ...Array.from({ length: fillCount }, () => "0"), ...right];
    } else {
      hextets = cleanV6.split(":");
    }
    const norm = hextets.slice(0, 3).map((h) => (h || "0").padStart(4, "0"));
    while (norm.length < 3) norm.push("0000");
    return `${norm[0]}:${norm[1]}:${norm[2]}::/48`;
  }
  return trimmed;
}

/**
 * RFC 4180 CSV cell serializer with OWASP spreadsheet formula-injection neutralization
 * (`=`, `+`, `-`, `@`, `|`, `\t`, `\r`, `\n`, including multiline embedded formulas).
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '""';
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : '""';
  if (typeof value === "boolean") return String(value);
  const normalized = String(value).replace(/\r\n|\r|\n/g, " ");
  return `"${neutralizeCsvFormula(normalized).replace(/"/g, '""')}"`;
}

/**
 * The one OWASP spreadsheet formula-injection guard every CSV export uses (server exports through
 * `escapeCsvCell`, browser downloads through `@openfiliate/ui`'s cell writer): a cell whose text
 * starts — optionally after whitespace — with `=`, `+`, `-`, `@`, `|`, tab, CR or LF is prefixed with
 * `'` so spreadsheet apps show it as text. Plain signed numbers ("-24.50") are left as they are.
 */
export function neutralizeCsvFormula(text: string): string {
  if (/^\s*[-+]?\d+(?:\.\d+)?\s*$/.test(text)) return text;
  return /^\s*[=+\-@|\t\r\n]/.test(text) ? `'${text}` : text;
}

/**
 * Validates and normalizes an external user-facing HTTP(S) URL (blocks `javascript:`, `data:`,
 * `vbscript:`, control chars, and embedded credentials).
 */
export function sanitizeExternalHttpUrl(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001F\u007F]/.test(trimmed)) {
    return null;
  }
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Reads the claims of a signed token WITHOUT checking its signature (browser-side display and
 * comparison only; the server always verifies). Null for anything that isn't `<b64url json>.<sig>`.
 */
export function peekPayloadTokenClaims(token: string | null | undefined): Record<string, unknown> | null {
  if (!token || typeof token !== "string") return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  try {
    const parsed = JSON.parse(decoder.decode(fromBase64Url(token.slice(0, dot)))) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Whether a stored sign-in ran out so long ago (a day or more) that not even a wrong clock explains it. Asking the
 * server about it would only keep the visitor on a loading screen before the page they came for.
 */
export function signInLongExpired(token: string | null | undefined, now = Date.now()): boolean {
  const exp = peekPayloadTokenClaims(token)?.exp;
  return typeof exp === "number" && exp < now - 86_400_000;
}

/**
 * Login-CSRF guard for portal `?sso=` links: true when a partner portal session already exists and
 * the link would sign this browser in as someone else (another partner, workspace or team member),
 * so the portal must ask before replacing the session. False with no session, or for the same account.
 */
export function portalSsoSwitchesAccount(existingSessionToken: string | null | undefined, ssoToken: string | null | undefined): boolean {
  if (!existingSessionToken) return false;
  const current = peekPayloadTokenClaims(existingSessionToken);
  const incoming = peekPayloadTokenClaims(ssoToken);
  if (!current || !incoming) return true;
  const id = (c: Record<string, unknown>) => [c.sub, c.orgId, c.teamMemberId ?? null].map((v) => (v == null ? "" : String(v))).join("|");
  return id(current) !== id(incoming);
}

/**
 * Sanitizes merchant-configured Portal CSS, stripping CSS comments BEFORE backslash escapes (`@\69mport`),
 * HTML tag breakouts, `@import`, `@charset`, `@namespace`, legacy IE expressions, and external `url(...)`/`image-set(...)` beacons.
 */
/** Functions that can make the browser fetch something (closed or not: CSS closes `url(` at end of input). */
const CSS_RESOURCE_FN = /(?:url|image|image-set|cross-fade|src|expression|element|paint)\s*\(/gi;

/**
 * Drops the whole declaration around every resource function, in linear time: find the function,
 * then widen to the nearest `;`, `{` or `}` on each side (a regex like `[^;{}]*url\(` restarts its
 * prefix at every position and goes quadratic on a long run without separators).
 */
function dropCssResourceDeclarations(s: string): string {
  let out = "";
  let pos = 0;
  CSS_RESOURCE_FN.lastIndex = 0;
  for (let m = CSS_RESOURCE_FN.exec(s); m; m = CSS_RESOURCE_FN.exec(s)) {
    const start = Math.max(s.lastIndexOf(";", m.index), s.lastIndexOf("{", m.index), s.lastIndexOf("}", m.index)) + 1;
    const after = m.index + m[0].length;
    const stops = [s.indexOf(";", after), s.indexOf("{", after), s.indexOf("}", after)].filter((i) => i >= 0);
    let end = stops.length ? Math.min(...stops) : s.length;
    if (s[end] === ";") end += 1;
    if (start > pos) out += s.slice(pos, start);
    pos = Math.max(pos, end);
    CSS_RESOURCE_FN.lastIndex = Math.max(pos, after);
  }
  return out + s.slice(pos);
}

export function sanitizeCustomCssSafe(rawCss: string | null | undefined, maxLen = 16_384): string {
  if (!rawCss || typeof rawCss !== "string") return "";
  // Bound the work before any pass: nothing past this length can survive into the output anyway.
  let cleaned = rawCss.slice(0, maxLen * 4).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  // Run every pass to a fixpoint: removing one piece (a comment, a backslash, a dropped declaration) can
  // join its neighbours into a new token (`@im@import a;port b;`, `ur;x:url(a);l(`), so one pass is not enough.
  // CSS escapes are decoded (`\75 rl(` is `url(` to the browser) and any backslash left is removed, so
  // the output has no escapes and what we check is exactly what the browser reads.
  const unescapeCss = (s: string) =>
    s.replace(/\\(?:([0-9a-fA-F]{1,6})[ \t\n\r\f]?|([\s\S]))/g, (_m, hex: string | undefined, ch: string | undefined) => {
      if (hex) {
        const cp = parseInt(hex, 16);
        return cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? "�" : String.fromCodePoint(cp);
      }
      return ch === "\n" || ch === "\r" || ch === "\f" ? "" : (ch ?? "");
    });
  let prev = "";
  for (let i = 0; i < 64 && cleaned !== prev; i++) {
    prev = cleaned;
    cleaned = unescapeCss(cleaned.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, ""))
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .replace(/\\/g, "")
      .replace(/[<>]/g, "")
      .replace(/@(?:import|charset|namespace)\b[^;{}]*;?/gi, "")
      // Drop the whole declaration around any function that can fetch a resource, closed or not: CSS
      // closes an unterminated `url(` at end of input, so `background:url(https://x` still loads.
      .replace(/(?:-moz-binding|behavior)\s*:[^;{}]*/gi, "");
    cleaned = dropCssResourceDeclarations(cleaned);
  }
  if (cleaned !== prev) return ""; // never converged: refuse rather than emit something half-cleaned
  return cleaned.slice(0, maxLen).trim();
}

function isPrivateOrReservedIpv4Octets(o1: number, o2: number, o3 = 0): boolean {
  if (o1 === 0 || o1 === 10 || o1 === 127) return true;
  if (o1 === 169 && o2 === 254) return true; // Link-local & AWS/GCP/Azure IMDS
  if (o1 === 172 && o2 >= 16 && o2 <= 31) return true;
  if (o1 === 192 && o2 === 168) return true;
  if (o1 === 192 && o2 === 0 && (o3 === 0 || o3 === 2)) return true; // RFC 6890 IETF Protocol Assignments (192.0.0.0/24) & TEST-NET-1 (192.0.2.0/24)
  if (o1 === 192 && o2 === 88 && o3 === 99) return true; // RFC 7526 Deprecated 6to4 Relay Anycast (192.88.99.0/24)
  if (o1 === 198 && o2 === 51 && o3 === 100) return true; // RFC 5737 TEST-NET-2 (198.51.100.0/24)
  if (o1 === 203 && o2 === 0 && o3 === 113) return true; // RFC 5737 TEST-NET-3 (203.0.113.0/24)
  if (o1 === 100 && o2 >= 64 && o2 <= 127) return true; // RFC 6598 CGNAT & Alibaba metadata (100.100.100.200)
  if (o1 === 198 && (o2 === 18 || o2 === 19)) return true; // Benchmarking
  if (o1 >= 224) return true; // Multicast & Reserved
  return false;
}

function expandIpv6Hextets(rawV6: string): number[] | null {
  const zoneIdx = rawV6.indexOf("%");
  let v6 = (zoneIdx !== -1 ? rawV6.slice(0, zoneIdx) : rawV6).toLowerCase();
  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) into 2 hex words
  const lastColon = v6.lastIndexOf(":");
  if (lastColon !== -1 && v6.slice(lastColon + 1).includes(".")) {
    const v4Parts = v6.slice(lastColon + 1).split(".");
    if (v4Parts.length !== 4) return null;
    const nums = v4Parts.map((p) => (/^\d+$/.test(p) ? Number(p) : NaN));
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    const hi = ((nums[0]! << 8) | nums[1]!).toString(16);
    const lo = ((nums[2]! << 8) | nums[3]!).toString(16);
    v6 = `${v6.slice(0, lastColon)}:${hi}:${lo}`;
  }
  const dblIdx = v6.indexOf("::");
  let parts: string[];
  if (dblIdx !== -1) {
    if (v6.indexOf("::", dblIdx + 2) !== -1) return null;
    const left = v6.slice(0, dblIdx) ? v6.slice(0, dblIdx).split(":") : [];
    const right = v6.slice(dblIdx + 2) ? v6.slice(dblIdx + 2).split(":") : [];
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    parts = [...left, ...Array.from({ length: missing }, () => "0"), ...right];
  } else {
    parts = v6.split(":");
    if (parts.length !== 8) return null;
  }
  const words = parts.map((p) => (/^[0-9a-f]{1,4}$/.test(p) ? Number.parseInt(p, 16) : NaN));
  if (words.some((w) => Number.isNaN(w))) return null;
  return words;
}

/**
 * Validates that an outbound webhook or redirect URL uses safe HTTP(S) without credentials,
 * control characters, cloud IMDS hostnames, RFC1918/CGNAT, IPv6 ULA/link-local, or IPv4-mapped IPv6 bypasses.
 */
export function isSafePublicHttpUrl(
  rawUrl: string,
  options: { requireHttps?: boolean; allowLocalhost?: boolean } = {},
): { ok: true; url: URL } | { ok: false; reason: string } {
  if (!rawUrl || typeof rawUrl !== "string" || rawUrl.length > 2048) {
    return { ok: false, reason: "URL is empty or exceeds maximum length" };
  }
  if (/[\u0000-\u001F\u007F]/.test(rawUrl)) {
    return { ok: false, reason: "URL must not contain control characters" };
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: "Malformed URL" };
  }
  const isHttp = parsed.protocol === "http:";
  const isHttps = parsed.protocol === "https:";
  if (!isHttp && !isHttps) {
    return { ok: false, reason: "Only http:// and https:// URLs are permitted" };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: "URL must not embed Basic credentials" };
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!rawHost) {
    return { ok: false, reason: "URL hostname is empty" };
  }

  const isLocalhostName =
    rawHost === "localhost" ||
    rawHost.endsWith(".localhost") ||
    rawHost.endsWith(".test") ||
    rawHost.endsWith(".mock.local") ||
    rawHost === "127.0.0.1" ||
    rawHost === "[::1]";
  if (isLocalhostName) {
    return options.allowLocalhost
      ? { ok: true, url: parsed }
      : { ok: false, reason: "Loopback/localhost targets are disallowed" };
  }
  if (options.requireHttps && !isHttps) {
    return { ok: false, reason: "HTTPS is required for non-localhost endpoints" };
  }

  if (
    rawHost === "metadata.google.internal" ||
    rawHost === "metadata.goog" ||
    rawHost === "instance-data" ||
    rawHost === "localtest.me" ||
    rawHost === "lvh.me" ||
    rawHost === "vcap.me" ||
    rawHost === "traefik.me" ||
    rawHost.endsWith(".internal") ||
    rawHost.endsWith(".local") ||
    rawHost.endsWith(".nip.io") ||
    rawHost.endsWith(".sslip.io") ||
    rawHost.endsWith(".xip.io") ||
    rawHost.endsWith(".localtest.me") ||
    rawHost.endsWith(".lvh.me") ||
    rawHost.endsWith(".vcap.me") ||
    rawHost.endsWith(".traefik.me")
  ) {
    return { ok: false, reason: "Internal, cloud metadata, or wildcard DNS-rebinding hostnames are disallowed" };
  }

  // IPv6 literal (WHATWG URL keeps brackets on parsed.hostname)
  if (rawHost.startsWith("[") && rawHost.endsWith("]")) {
    const words = expandIpv6Hextets(rawHost.slice(1, -1));
    if (!words) return { ok: false, reason: "Malformed IPv6 literal" };
    const allZeroPrefix6 = words.slice(0, 6).every((w) => w === 0);
    const allZeroPrefix5 = words.slice(0, 5).every((w) => w === 0);
    // Unspecified :: or Loopback ::1
    if (allZeroPrefix6 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) {
      return { ok: false, reason: "Loopback or unspecified IPv6 literal is disallowed" };
    }
    // IPv4-mapped ::ffff:a.b.c.d or IPv4-compatible ::a.b.c.d
    if (allZeroPrefix5 && (words[5] === 0xffff || words[5] === 0)) {
      const o1 = (words[6]! >> 8) & 0xff;
      const o2 = words[6]! & 0xff;
      const o3 = (words[7]! >> 8) & 0xff;
      if (isPrivateOrReservedIpv4Octets(o1, o2, o3)) {
        return { ok: false, reason: "IPv4-mapped private/reserved IPv6 literal is disallowed" };
      }
    }
    // RFC 2765 SIIT IPv4-translated ::ffff:0:a.b.c.d (::ffff:0:0/96)
    if (words.slice(0, 4).every((w) => w === 0) && words[4] === 0xffff && words[5] === 0) {
      const o1 = (words[6]! >> 8) & 0xff;
      const o2 = words[6]! & 0xff;
      const o3 = (words[7]! >> 8) & 0xff;
      if (isPrivateOrReservedIpv4Octets(o1, o2, o3)) {
        return { ok: false, reason: "IPv4-translated private/reserved IPv6 literal is disallowed" };
      }
    }
    // NAT64 well-known prefix 64:ff9b::/96 & RFC 8215 local-use NAT64 64:ff9b:1::/48
    if (words[0] === 0x0064 && words[1] === 0xff9b) {
      if (words[2] === 1) {
        return { ok: false, reason: "Local-use NAT64 IPv6 literal is disallowed" };
      }
      if (words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) {
        const o1 = (words[6]! >> 8) & 0xff;
        const o2 = words[6]! & 0xff;
        const o3 = (words[7]! >> 8) & 0xff;
        if (isPrivateOrReservedIpv4Octets(o1, o2, o3)) {
          return { ok: false, reason: "NAT64 private/reserved IPv6 literal is disallowed" };
        }
      }
    }
    // Teredo 2001:0000::/32 & RFC 3849 Documentation 2001:0db8::/32
    if (words[0] === 0x2001 && (words[1] === 0x0000 || words[1] === 0x0db8)) {
      return { ok: false, reason: "Teredo or documentation IPv6 literal is disallowed" };
    }
    // 6to4 2002::/16 embedding private IPv4
    if (words[0] === 0x2002) {
      const o1 = (words[1]! >> 8) & 0xff;
      const o2 = words[1]! & 0xff;
      const o3 = (words[2]! >> 8) & 0xff;
      if (isPrivateOrReservedIpv4Octets(o1, o2, o3)) {
        return { ok: false, reason: "6to4 private/reserved IPv6 literal is disallowed" };
      }
    }
    // Unique Local fc00::/7 (fc00..fdff) including AWS IMDSv2 fd00:ec2::254
    if ((words[0]! & 0xfe00) === 0xfc00) {
      return { ok: false, reason: "Unique-local IPv6 literal is disallowed" };
    }
    // Link-Local fe80::/10 (fe80..febf) & Multicast ff00::/8
    if ((words[0]! & 0xffc0) === 0xfe80 || (words[0]! & 0xff00) === 0xff00) {
      return { ok: false, reason: "Link-local or multicast IPv6 literal is disallowed" };
    }
    return { ok: true, url: parsed };
  }

  // Canonical IPv4 (WHATWG URL normalizes decimal/octal/hex IPv4 literals to dotted-quad)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rawHost)) {
    const octets = rawHost.split(".").map(Number);
    if (octets.some((o) => o < 0 || o > 255)) {
      return { ok: false, reason: "Invalid IPv4 literal" };
    }
    if (isPrivateOrReservedIpv4Octets(octets[0]!, octets[1]!, octets[2]!)) {
      return { ok: false, reason: "Private, loopback, or metadata IPv4 address is disallowed" };
    }
    return { ok: true, url: parsed };
  }

  // Reject single-label hostnames (no public TLD dot)
  if (!rawHost.includes(".")) {
    return { ok: false, reason: "Single-label internal hostnames are disallowed" };
  }
  return { ok: true, url: parsed };
}
