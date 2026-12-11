/**
 * Time-based one-time passwords (RFC 6238, the codes authenticator apps show) and recovery codes,
 * for two-factor sign-in. WebCrypto only, so it runs in Workers, Node and the browser alike.
 */

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s=-]/g, "");
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error("Invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new 160-bit secret, base32-encoded (what authenticator apps expect). */
export function generateTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

export const TOTP_PERIOD_SECONDS = 30;

/** The 6-digit code for one 30-second step. */
export async function totpCodeAt(secretBase32: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", base32Decode(secretBase32) as BufferSource, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = new Uint8Array(8);
  let n = step;
  for (let i = 7; i >= 0; i--) {
    counter[i] = n & 255;
    n = Math.floor(n / 256);
  }
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter as BufferSource));
  const offset = mac[mac.length - 1]! & 15;
  const bin = ((mac[offset]! & 127) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 1_000_000).padStart(6, "0");
}

export function totpStep(nowMs: number): number {
  return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
}

/**
 * Checks a code against the current step and one step either side (clock drift). Returns the matched
 * step so callers can refuse a code that was already used (`step <= lastUsedStep`), or null.
 */
export async function verifyTotp(secretBase32: string, code: string, nowMs: number, lastUsedStep?: number | null): Promise<number | null> {
  const clean = String(code ?? "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const now = totpStep(nowMs);
  for (const step of [now - 1, now, now + 1]) {
    if (lastUsedStep != null && step <= lastUsedStep) continue;
    const expected = await totpCodeAt(secretBase32, step);
    let diff = 0;
    for (let i = 0; i < 6; i++) diff |= expected.charCodeAt(i) ^ clean.charCodeAt(i);
    if (diff === 0) return step;
  }
  return null;
}

/** The `otpauth://` link authenticator apps import (usually from a QR code). */
export function totpAuthUri(secretBase32: string, accountLabel: string, issuer: string): string {
  const label = `${issuer}:${accountLabel}`;
  return `otpauth://totp/${encodeURIComponent(label)}?secret=${secretBase32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${TOTP_PERIOD_SECONDS}`;
}

/** Ten single-use recovery codes like `7KQ4-M9ZD-2XRT`, for when the phone is lost. */
export function generateRecoveryCodes(count = 10): string[] {
  const alphabet = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
  return Array.from({ length: count }, () => {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
    return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;
  });
}

/** Normalizes a typed recovery code (case, spaces, dashes) before hashing or comparing. */
export function normalizeRecoveryCode(code: string): string {
  return String(code ?? "").toUpperCase().replace(/[^0-9A-Z]/g, "");
}
