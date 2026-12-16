const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type IdPrefix =
  | "org"
  | "cev"
  | "usr"
  | "dom"
  | "emd"
  | "key"
  | "cpp"
  | "prg"
  | "grp"
  | "rul"
  | "bns"
  | "aff"
  | "lnk"
  | "cpn"
  | "clk"
  | "rdm"
  | "cus"
  | "cnv"
  | "com"
  | "jtx"
  | "pbt"
  | "pit"
  | "ast"
  | "whk"
  | "wdl"
  | "trg"
  | "bcn"
  | "frd"
  | "ann"
  | "imp"
  | "aud"
  | "evt"
  | "req"
  | "ses"
  | "inv"
  | "ofinv"
  | "whd"
  | "whs"
  | "wsd"
  | "pmsg"
  | "ppbd"
  | "ptm"
  | "ctst"
  | "rtnr"
  | "tmf"
  | "wfr"
  | "bam"
  | "cmp"
  | "dlv"
  | "prq"
  | "prc"
  | "pwh"
  | "pwe"
  | "sub"
  | "cks"
  | "pfi"
  | "cca"
  | "rfd"
  | "del"
  | "sfl"
  | "shf"
  | "cal"
  | "ctr"
  | "csg"
  | "jti";

/**
 * Generates a cryptographically random, lexicographically sortable prefixed ULID.
 * Never uses Math.random().
 */
export function createId(prefix: IdPrefix, nowMs: number = Date.now()): string {
  // 48-bit timestamp -> 10 Crockford Base32 chars
  let time = Math.max(0, Math.floor(nowMs));
  const timeChars = new Array<string>(10);
  for (let i = 9; i >= 0; i--) {
    timeChars[i] = CROCKFORD[time % 32]!;
    time = Math.floor(time / 32);
  }

  // 80-bit cryptographic randomness -> 16 Crockford Base32 chars
  const randBytes = new Uint8Array(10);
  crypto.getRandomValues(randBytes);
  const randChars = new Array<string>(16);
  let bitBuf = 0;
  let bitsInBuf = 0;
  let outIdx = 0;
  for (const byte of randBytes) {
    bitBuf = (bitBuf << 8) | byte;
    bitsInBuf += 8;
    while (bitsInBuf >= 5 && outIdx < 16) {
      bitsInBuf -= 5;
      randChars[outIdx++] = CROCKFORD[(bitBuf >>> bitsInBuf) & 31]!;
    }
  }

  return `${prefix}_${timeChars.join("")}${randChars.join("")}`;
}

export function createApiKey(kind: "pk" | "sk", envMode: "live" | "test"): {
  fullKey: string;
  prefix: string;
} {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const fullKey = `of_${kind}_${envMode}_${hex}`;
  const prefix = fullKey.slice(0, 20);
  return { fullKey, prefix };
}

/**
 * Deterministic RFC 4122 UUIDv5-style identifier for iOS StoreKit 2 `appAccountToken`.
 * Allows direct Apple App Store Server Notifications V2 attribution without RevenueCat.
 */
export async function deriveAppleAppAccountToken(
  orgId: string,
  programId: string,
  customerExternalId: string,
): Promise<string> {
  const input = new TextEncoder().encode(`openfiliate:storekit2:${orgId}:${programId}:${customerExternalId}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  // Use first 16 bytes, set version = 5 (0101) and variant = RFC 4122 (10xx)
  const b = digest.slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/**
 * Derives the client-only RFC 4122 UUIDv5 fallback StoreKit 2 `appAccountToken` over
 * `"openfiliate:apple:" + customerExternalId.trim()`, enabling ASSN V2 matching when a client SDK
 * derived the token offline without `(orgId, programId)`.
 */
export async function deriveLegacyClientAppleAppAccountToken(customerExternalId: string): Promise<string> {
  const input = new TextEncoder().encode(`openfiliate:apple:${customerExternalId.trim()}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
  const b = digest.slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export const deriveClientAppleAppAccountToken = deriveLegacyClientAppleAppAccountToken;

/**
 * Deterministically derives a Crockford Base32 prefixed ID (`<prefix>_<26-char>`) from a canonical seed.
 * Used for idempotent commission IDs (`com_...`) so DO + D1 retries never mint duplicate rows.
 */
export async function deriveDeterministicId(prefix: IdPrefix, seed: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`openfiliate:id:${prefix}:${seed}`)));
  const chars = new Array<string>(26);
  let bitBuf = 0;
  let bitsInBuf = 0;
  let outIdx = 0;
  for (const byte of digest) {
    bitBuf = (bitBuf << 8) | byte;
    bitsInBuf += 8;
    while (bitsInBuf >= 5 && outIdx < 26) {
      bitsInBuf -= 5;
      chars[outIdx++] = CROCKFORD[(bitBuf >>> bitsInBuf) & 31]!;
    }
  }
  return `${prefix}_${chars.join("")}`;
}

/**
 * Derives a privacy-safe <=64-char identifier for Google Play Billing `setObfuscatedAccountId(...)`,
 * matching `@openfiliate/sdk-mobile` and native Android `OpenFiliate.kt` byte-for-byte.
 */
export async function deriveGoogleObfuscatedAccountId(customerExternalId: string): Promise<string> {
  const clean = customerExternalId.trim();
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(clean) && !clean.includes("@")) {
    return clean;
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`openfiliate:gplay:${clean}`));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
