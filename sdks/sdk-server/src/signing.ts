/**
 * The signing helpers this SDK needs, kept here so the published package has no dependencies.
 * Same algorithms as the server's packages/core/src/crypto.ts; tests/sdk-packages.test.ts checks
 * that the two agree.
 */
const encoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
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
function timingSafeEqualString(a: string, b: string): boolean {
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

export function normalizeCouponCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
}
