import {
  getCurrencyMinorExponent,
  hmacSha256Hex,
  sha256Hex,
  timingSafeEqualString,
} from "@openfiliate/core";
import type { NormalizedBillingEvent } from "./types.js";

/** Official Apple Root CA - G3 DER SHA-256 fingerprint (Apple App Store Server Notifications V2 trust anchor). */
export const APPLE_ROOT_CA_G3_SHA256 = "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179";
/** Apple App Store Receipt / JWS Leaf Certificate Extension OID: 1.2.840.113635.100.6.11.1 */
const APPLE_RECEIPT_LEAF_OID_BYTES = [0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x06, 0x0b, 0x01] as const;
/** Apple Worldwide Developer Relations (WWDR) Intermediate OID: 1.2.840.113635.100.6.2.1 */
const APPLE_WWDR_INTERMEDIATE_OID_BYTES = [0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x06, 0x02, 0x01] as const;

function decodeBase64UrlBytes(segment: string): Uint8Array<ArrayBuffer> {
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((segment.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeBase64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(decodeBase64UrlBytes(segment))) as Record<string, unknown>;
}

function readDerTlv(buf: Uint8Array, offset: number): {
  tag: number;
  headerLen: number;
  valueOffset: number;
  valueLen: number;
  totalLen: number;
} | null {
  if (offset >= buf.length) return null;
  const tag = buf[offset]!;
  if (offset + 1 >= buf.length) return null;
  const lenByte = buf[offset + 1]!;
  if ((lenByte & 0x80) === 0) {
    const valueLen = lenByte;
    const totalLen = 2 + valueLen;
    if (offset + totalLen > buf.length) return null;
    return { tag, headerLen: 2, valueOffset: offset + 2, valueLen, totalLen };
  }
  const numBytes = lenByte & 0x7f;
  if (numBytes === 0 || numBytes > 4 || offset + 2 + numBytes > buf.length) return null;
  let valueLen = 0;
  for (let i = 0; i < numBytes; i++) {
    valueLen = (valueLen << 8) | buf[offset + 2 + i]!;
  }
  const headerLen = 2 + numBytes;
  const totalLen = headerLen + valueLen;
  if (offset + totalLen > buf.length) return null;
  return { tag, headerLen, valueOffset: offset + headerLen, valueLen, totalLen };
}

function containsSubsequence(haystack: Uint8Array, needle: readonly number[]): number {
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let ok = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return i;
  }
  return -1;
}

function derEcdsaSigToP1363(derSig: Uint8Array, coordBytes: number): Uint8Array<ArrayBuffer> | null {
  const seq = readDerTlv(derSig, 0);
  if (!seq || seq.tag !== 0x30) return null;
  const rTlv = readDerTlv(derSig, seq.valueOffset);
  if (!rTlv || rTlv.tag !== 0x02) return null;
  const sTlv = readDerTlv(derSig, seq.valueOffset + rTlv.totalLen);
  if (!sTlv || sTlv.tag !== 0x02) return null;

  const toFixedCoord = (raw: Uint8Array): Uint8Array | null => {
    let start = 0;
    while (start < raw.length - 1 && raw[start] === 0x00) start++;
    const trimmed = raw.subarray(start);
    if (trimmed.length > coordBytes) return null;
    const out = new Uint8Array(coordBytes);
    out.set(trimmed, coordBytes - trimmed.length);
    return out;
  };

  const rFixed = toFixedCoord(derSig.subarray(rTlv.valueOffset, rTlv.valueOffset + rTlv.valueLen));
  const sFixed = toFixedCoord(derSig.subarray(sTlv.valueOffset, sTlv.valueOffset + sTlv.valueLen));
  if (!rFixed || !sFixed) return null;
  const joined = new Uint8Array(new ArrayBuffer(coordBytes * 2));
  joined.set(rFixed, 0);
  joined.set(sFixed, coordBytes);
  return joined;
}

function parseAsn1TimeEpochMs(tag: number, bytes: Uint8Array): number | null {
  const s = new TextDecoder().decode(bytes).trim();
  if (tag === 0x17) {
    // UTCTime: YYMMDDHHMM[SS]Z (RFC 5280 §4.1.2.5.1: YY >= 50 => 19YY, YY < 50 => 20YY)
    const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?Z$/.exec(s);
    if (!m) return null;
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0"));
  }
  if (tag === 0x18) {
    // GeneralizedTime: YYYYMMDDHHMM[SS[.fff]]Z
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?(?:\.\d+)?Z$/.exec(s);
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? "0"));
  }
  return null;
}

function parseX509TbsMetadata(tbsDer: Uint8Array): {
  spkiDer: Uint8Array | null;
  notBeforeMs: number | null;
  notAfterMs: number | null;
  hasExtensions: boolean;
  isCa: boolean | null;
  hasAppleLeafOid: boolean;
  hasAppleWwdrOid: boolean;
} {
  const tbsSeq = readDerTlv(tbsDer, 0);
  if (!tbsSeq || tbsSeq.tag !== 0x30) {
    return {
      spkiDer: null,
      notBeforeMs: null,
      notAfterMs: null,
      hasExtensions: false,
      isCa: null,
      hasAppleLeafOid: false,
      hasAppleWwdrOid: false,
    };
  }
  // id-ecPublicKey = 1.2.840.10045.2.1 (06 07 2a 86 48 ce 3d 02 01)
  const ecPubOidBytes = [0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01];
  // id-ce-basicConstraints = 2.5.29.19 (06 03 55 1d 13)
  const basicConstraintsOid = [0x06, 0x03, 0x55, 0x1d, 0x13];

  let spkiDer: Uint8Array | null = null;
  let notBeforeMs: number | null = null;
  let notAfterMs: number | null = null;
  let hasExtensions = false;
  let isCa: boolean | null = null;
  let hasAppleLeafOid = false;
  let hasAppleWwdrOid = false;

  let cursor = tbsSeq.valueOffset;
  const end = tbsSeq.valueOffset + tbsSeq.valueLen;
  while (cursor < end) {
    const child = readDerTlv(tbsDer, cursor);
    if (!child) break;
    const childSlice = tbsDer.subarray(cursor, cursor + child.totalLen);
    const childVal = tbsDer.subarray(child.valueOffset, child.valueOffset + child.valueLen);

    if (child.tag === 0x30) {
      // Check if this SEQUENCE is Validity { Time, Time }
      const t1 = readDerTlv(tbsDer, child.valueOffset);
      const t2 = t1 ? readDerTlv(tbsDer, child.valueOffset + t1.totalLen) : null;
      if (
        t1 &&
        t2 &&
        (t1.tag === 0x17 || t1.tag === 0x18) &&
        (t2.tag === 0x17 || t2.tag === 0x18) &&
        t1.totalLen + t2.totalLen === child.valueLen
      ) {
        notBeforeMs = parseAsn1TimeEpochMs(t1.tag, tbsDer.subarray(t1.valueOffset, t1.valueOffset + t1.valueLen));
        notAfterMs = parseAsn1TimeEpochMs(t2.tag, tbsDer.subarray(t2.valueOffset, t2.valueOffset + t2.valueLen));
      } else if (!spkiDer) {
        const algSeq = readDerTlv(tbsDer, child.valueOffset);
        const pubBit = algSeq ? readDerTlv(tbsDer, child.valueOffset + algSeq.totalLen) : null;
        if (
          algSeq &&
          algSeq.tag === 0x30 &&
          pubBit &&
          pubBit.tag === 0x03 &&
          algSeq.totalLen + pubBit.totalLen === child.valueLen &&
          containsSubsequence(childVal, ecPubOidBytes) >= 0
        ) {
          spkiDer = childSlice;
        }
      }
    } else if (child.tag === 0xa3) {
      // X.509 v3 extensions [3] EXPLICIT SEQUENCE OF Extension
      hasExtensions = true;
      isCa = false;
      const extSeq = readDerTlv(tbsDer, child.valueOffset);
      if (extSeq && extSeq.tag === 0x30) {
        let extCursor = extSeq.valueOffset;
        const extEnd = extSeq.valueOffset + extSeq.valueLen;
        while (extCursor < extEnd) {
          const ext = readDerTlv(tbsDer, extCursor);
          if (!ext) break;
          if (ext.tag === 0x30) {
            const extBody = tbsDer.subarray(ext.valueOffset, ext.valueOffset + ext.valueLen);
            if (containsSubsequence(extBody, APPLE_RECEIPT_LEAF_OID_BYTES) >= 0) {
              hasAppleLeafOid = true;
            }
            if (containsSubsequence(extBody, APPLE_WWDR_INTERMEDIATE_OID_BYTES) >= 0) {
              hasAppleWwdrOid = true;
            }
            if (containsSubsequence(extBody, basicConstraintsOid) >= 0) {
              // BasicConstraints ::= SEQUENCE { cA BOOLEAN DEFAULT FALSE, pathLenConstraint INTEGER OPTIONAL }
              let innerPos = ext.valueOffset;
              const innerEnd = ext.valueOffset + ext.valueLen;
              while (innerPos < innerEnd) {
                const part = readDerTlv(tbsDer, innerPos);
                if (!part) break;
                if (part.tag === 0x04) {
                  const bcSeq = readDerTlv(tbsDer, part.valueOffset);
                  if (bcSeq && bcSeq.tag === 0x30 && bcSeq.valueLen >= 3) {
                    const caBool = readDerTlv(tbsDer, bcSeq.valueOffset);
                    if (caBool && caBool.tag === 0x01 && caBool.valueLen === 1 && tbsDer[caBool.valueOffset] !== 0x00) {
                      isCa = true;
                    }
                  }
                }
                innerPos += part.totalLen;
              }
            }
          }
          extCursor += ext.totalLen;
        }
      }
    }
    cursor += child.totalLen;
  }
  return { spkiDer, notBeforeMs, notAfterMs, hasExtensions, isCa, hasAppleLeafOid, hasAppleWwdrOid };
}

async function extractEcPublicKeyFromCertDer(
  der: Uint8Array,
): Promise<{ key: CryptoKey; coordBytes: number } | null> {
  const outer = readDerTlv(der, 0);
  const tbs = outer && outer.tag === 0x30 ? readDerTlv(der, outer.valueOffset) : null;
  const meta = tbs ? parseX509TbsMetadata(der.subarray(outer!.valueOffset, outer!.valueOffset + tbs.totalLen)) : null;
  const target = meta?.spkiDer ?? der;

  // P-256 OID (1.2.840.10045.3.1.7) + BIT STRING 03 42 00 04 <64-byte XY>
  const p256Pattern = [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00, 0x04];
  const p256Idx = containsSubsequence(target, p256Pattern);
  if (p256Idx >= 0 && p256Idx + p256Pattern.length - 1 + 65 <= target.length) {
    const rawPoint = new Uint8Array(new ArrayBuffer(65));
    rawPoint.set(target.subarray(p256Idx + p256Pattern.length - 1, p256Idx + p256Pattern.length - 1 + 65));
    const key = await crypto.subtle
      .importKey("raw", rawPoint, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
      .catch(() => null);
    if (key) return { key, coordBytes: 32 };
  }
  // P-384 OID (1.3.132.0.34 -> 06 05 2b 81 04 00 22) + BIT STRING 03 62 00 04 <96-byte XY>
  const p384Pattern = [0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00, 0x04];
  const p384Idx = containsSubsequence(target, p384Pattern);
  if (p384Idx >= 0 && p384Idx + p384Pattern.length - 1 + 97 <= target.length) {
    const rawPoint = new Uint8Array(new ArrayBuffer(97));
    rawPoint.set(target.subarray(p384Idx + p384Pattern.length - 1, p384Idx + p384Pattern.length - 1 + 97));
    const key = await crypto.subtle
      .importKey("raw", rawPoint, { name: "ECDSA", namedCurve: "P-384" }, false, ["verify"])
      .catch(() => null);
    if (key) return { key, coordBytes: 48 };
  }
  return null;
}

function parseX509CertificateParts(der: Uint8Array): {
  tbsBytes: Uint8Array<ArrayBuffer>;
  hashAlg: "SHA-256" | "SHA-384";
  derSignature: Uint8Array;
} | null {
  const outer = readDerTlv(der, 0);
  if (!outer || outer.tag !== 0x30) return null;
  const tbs = readDerTlv(der, outer.valueOffset);
  if (!tbs || tbs.tag !== 0x30) return null;
  const sigAlg = readDerTlv(der, outer.valueOffset + tbs.totalLen);
  if (!sigAlg || sigAlg.tag !== 0x30) return null;
  const sigBitStr = readDerTlv(der, outer.valueOffset + tbs.totalLen + sigAlg.totalLen);
  if (!sigBitStr || sigBitStr.tag !== 0x03 || sigBitStr.valueLen < 2) return null;
  if (der[sigBitStr.valueOffset] !== 0x00) return null;

  const algBytes = der.subarray(sigAlg.valueOffset, sigAlg.valueOffset + sigAlg.valueLen);
  // ecdsa-with-SHA384 = 1.2.840.10045.4.3.3 (06 08 2a 86 48 ce 3d 04 03 03)
  const isSha384 = containsSubsequence(algBytes, [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x03]) >= 0;
  // ecdsa-with-SHA256 = 1.2.840.10045.4.3.2 (06 08 2a 86 48 ce 3d 04 03 02)
  const isSha256 = containsSubsequence(algBytes, [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]) >= 0;
  if (!isSha384 && !isSha256) return null;

  const tbsCopy = new Uint8Array(new ArrayBuffer(tbs.totalLen));
  tbsCopy.set(der.subarray(outer.valueOffset, outer.valueOffset + tbs.totalLen));
  const derSignature = der.subarray(sigBitStr.valueOffset + 1, sigBitStr.valueOffset + sigBitStr.valueLen);
  return {
    tbsBytes: tbsCopy,
    hashAlg: isSha384 ? "SHA-384" : "SHA-256",
    derSignature,
  };
}

/**
 * Verifies an Apple App Store Server Notifications V2 `signedPayload` ES256 JWS:
 * - Validates 3-part JWS (`alg === "ES256"`)
 * - Rejects untrusted `header.jwk` in production (only permitted when `options.allowTestJwk === true` in isolated unit tests)
 * - Cryptographically verifies the full X.509 `header.x5c` certificate chain up to pinned Apple Root CA - G3 (`APPLE_ROOT_CA_G3_SHA256`)
 * - Enforces `expectedBundleId` against `payload.data.bundleId` when configured.
 */
export interface VerifyAppleNotificationV2Options {
  allowTestJwk?: boolean;
  trustedRootSha256Hex?: string;
  enforceAppleOids?: boolean;
  requireBundleId?: boolean;
  nowMs?: number;
}

export async function verifyAppleSignedPayloadJws(
  signedPayload: string,
  expectedBundleId?: string | null,
  options?: VerifyAppleNotificationV2Options,
): Promise<{ valid: boolean; reason?: string; payload?: Record<string, unknown> }> {
  const trimmedExpectedBundle = typeof expectedBundleId === "string" ? expectedBundleId.trim() : "";
  if (options?.requireBundleId && !trimmedExpectedBundle) {
    throw new Error("Apple bundleId configuration is required for ASSN V2 verification");
  }

  const parts = signedPayload.split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed_jws" };
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(parts[0]!);
    payload = decodeBase64UrlJson(parts[1]!);
  } catch {
    return { valid: false, reason: "malformed_jws_json" };
  }
  if (header.alg !== "ES256") {
    return { valid: false, reason: "unsupported_jws_alg" };
  }
  if (trimmedExpectedBundle) {
    const dataObj = (payload.data ?? {}) as Record<string, unknown>;
    const actualBundle = String(dataObj.bundleId ?? payload.bundleId ?? "").trim();
    if (!actualBundle || actualBundle !== trimmedExpectedBundle) {
      return { valid: false, reason: "bundle_id_mismatch" };
    }
  }

  let cryptoKey: CryptoKey | null = null;
  if (header.jwk && typeof header.jwk === "object") {
    if (!options?.allowTestJwk) {
      return { valid: false, reason: "untrusted_jwk_header" };
    }
    cryptoKey = await crypto.subtle
      .importKey("jwk", header.jwk as JsonWebKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"])
      .catch(() => null);
  } else if (Array.isArray(header.x5c) && header.x5c.length >= 2) {
    try {
      const certDers: Uint8Array<ArrayBuffer>[] = [];
      for (const b64 of header.x5c) {
        if (typeof b64 !== "string" || !b64.trim()) {
          return { valid: false, reason: "invalid_x5c_entry" };
        }
        certDers.push(decodeBase64Bytes(b64));
      }
      const rootDer = certDers[certDers.length - 1]!;
      const rootDigest = await crypto.subtle.digest("SHA-256", rootDer);
      const rootShaHex = Array.from(new Uint8Array(rootDigest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const pinnedRootHex = (options?.trustedRootSha256Hex ?? APPLE_ROOT_CA_G3_SHA256).toLowerCase();
      if (!timingSafeEqualString(rootShaHex, pinnedRootHex)) {
        return { valid: false, reason: "untrusted_x5c_root" };
      }

      const enforceAppleOids = options?.enforceAppleOids ?? !options?.trustedRootSha256Hex;
      if (enforceAppleOids && certDers.length < 3) {
        return { valid: false, reason: "incomplete_apple_x5c_chain" };
      }

      // Verify X.509 Validity windows, BasicConstraints CA, & Apple App Store Leaf/WWDR OIDs across the chain
      const checkNowMs = options?.nowMs ?? Date.now();
      for (let i = 0; i < certDers.length; i++) {
        const parsedCert = parseX509CertificateParts(certDers[i]!);
        if (!parsedCert) {
          return { valid: false, reason: "invalid_x5c_chain_encoding" };
        }
        const tbsMeta = parseX509TbsMetadata(parsedCert.tbsBytes);
        // Fail closed: a certificate whose validity period cannot be read is not trusted.
        if (tbsMeta.notBeforeMs === null || tbsMeta.notAfterMs === null) {
          return { valid: false, reason: "x5c_certificate_validity_unreadable" };
        }
        if (tbsMeta.notBeforeMs !== null && checkNowMs + 60_000 < tbsMeta.notBeforeMs) {
          return { valid: false, reason: "x5c_certificate_not_yet_valid" };
        }
        if (tbsMeta.notAfterMs !== null && checkNowMs - 60_000 > tbsMeta.notAfterMs) {
          return { valid: false, reason: "x5c_certificate_expired" };
        }
        if (i >= 1 && (enforceAppleOids || tbsMeta.hasExtensions) && tbsMeta.isCa !== true) {
          return { valid: false, reason: "x5c_non_ca_signer" };
        }
        if (enforceAppleOids && i === 0 && !tbsMeta.hasAppleLeafOid) {
          return { valid: false, reason: "missing_apple_leaf_oid" };
        }
        if (enforceAppleOids && i === 1 && !tbsMeta.hasAppleWwdrOid) {
          return { valid: false, reason: "missing_apple_wwdr_oid" };
        }
      }

      // Verify every certificate signature up the chain: cert[i] signed by cert[i + 1]
      for (let i = 0; i < certDers.length - 1; i++) {
        const subjectParsed = parseX509CertificateParts(certDers[i]!);
        const issuerKeyInfo = await extractEcPublicKeyFromCertDer(certDers[i + 1]!);
        if (!subjectParsed || !issuerKeyInfo) {
          return { valid: false, reason: "invalid_x5c_chain_encoding" };
        }
        const p1363Sig = derEcdsaSigToP1363(subjectParsed.derSignature, issuerKeyInfo.coordBytes);
        if (!p1363Sig) {
          return { valid: false, reason: "invalid_x5c_signature_encoding" };
        }
        const chainLinkOk = await crypto.subtle
          .verify(
            { name: "ECDSA", hash: subjectParsed.hashAlg },
            issuerKeyInfo.key,
            p1363Sig,
            subjectParsed.tbsBytes,
          )
          .catch(() => false);
        if (!chainLinkOk) {
          return { valid: false, reason: "invalid_x5c_chain_signature" };
        }
      }

      const leafKeyInfo = await extractEcPublicKeyFromCertDer(certDers[0]!);
      if (!leafKeyInfo || leafKeyInfo.coordBytes !== 32) {
        return { valid: false, reason: "invalid_leaf_public_key" };
      }
      cryptoKey = leafKeyInfo.key;
    } catch {
      return { valid: false, reason: "invalid_x5c_chain" };
    }
  } else if (Array.isArray(header.x5c)) {
    return { valid: false, reason: "incomplete_x5c_chain" };
  }
  if (!cryptoKey) {
    return { valid: false, reason: "missing_signing_key" };
  }

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sigBytes = decodeBase64UrlBytes(parts[2]!);
  const ok = await crypto.subtle
    .verify({ name: "ECDSA", hash: "SHA-256" }, cryptoKey, sigBytes, signingInput)
    .catch(() => false);
  if (!ok) {
    return { valid: false, reason: "invalid_jws_signature" };
  }

  // Also cryptographically verify nested `data.signedTransactionInfo` and `data.signedRenewalInfo` JWS payloads when present.
  // NOTE: Per Apple's App Store Server Notifications V2 specification, `JWSRenewalInfoDecodedPayload` (`signedRenewalInfo`)
  // does NOT include `bundleId` — only outer `data` and `JWSTransactionDecodedPayload` (`signedTransactionInfo`) do!
  const nestedData = (payload.data ?? {}) as Record<string, unknown>;
  let decodedTxOrigId: string | null = null;
  let decodedRenewalOrigId: string | null = null;
  for (const nestedField of ["signedTransactionInfo", "signedRenewalInfo"] as const) {
    const innerJws = nestedData[nestedField];
    if (typeof innerJws === "string" && innerJws.trim()) {
      const innerExpectedBundle = nestedField === "signedRenewalInfo" ? null : trimmedExpectedBundle || null;
      const innerOptions =
        nestedField === "signedRenewalInfo" && options?.requireBundleId
          ? { ...options, requireBundleId: false }
          : options;
      const innerCheck = await verifyAppleSignedPayloadJws(innerJws, innerExpectedBundle, innerOptions);
      if (!innerCheck.valid) {
        return { valid: false, reason: `invalid_${nestedField}:${innerCheck.reason ?? "failed"}` };
      }
      if (nestedField === "signedTransactionInfo" && typeof innerCheck.payload?.originalTransactionId === "string") {
        decodedTxOrigId = innerCheck.payload.originalTransactionId;
      }
      if (nestedField === "signedRenewalInfo" && typeof innerCheck.payload?.originalTransactionId === "string") {
        decodedRenewalOrigId = innerCheck.payload.originalTransactionId;
      }
    }
  }
  if (decodedTxOrigId && decodedRenewalOrigId && decodedTxOrigId !== decodedRenewalOrigId) {
    return { valid: false, reason: "mismatched_nested_original_transaction_id" };
  }

  return { valid: true, payload };
}

export async function verifyAndDecodeAppleNotificationV2(
  signedPayload: string,
  expectedBundleId?: string | null,
  options?: VerifyAppleNotificationV2Options,
): Promise<{ valid: boolean; reason?: string; payload?: Record<string, unknown> }> {
  return verifyAppleSignedPayloadJws(signedPayload, expectedBundleId, options);
}

const MAX_GOOGLE_PLAY_TOKEN_CACHE_ENTRIES = 128;
const cachedGooglePlayAccessTokens = new Map<string, { token: string; expiresAtMs: number }>();

async function getGooglePlayAccessToken(opts: {
  serviceAccountEmail: string;
  serviceAccountPrivateKeyPem: string;
  tokenEndpoint?: string;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const endpoint = (opts.tokenEndpoint ?? "https://oauth2.googleapis.com/token").trim();
  const cacheKey = await sha256Hex(
    `${opts.serviceAccountEmail.trim().toLowerCase()}\0${opts.serviceAccountPrivateKeyPem.trim()}\0${endpoint}`,
  );
  const nowMs = Date.now();
  const cached = cachedGooglePlayAccessTokens.get(cacheKey);
  if (cached && cached.expiresAtMs > nowMs + 60_000) {
    cachedGooglePlayAccessTokens.delete(cacheKey);
    cachedGooglePlayAccessTokens.set(cacheKey, cached);
    return cached.token;
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const pemBody = opts.serviceAccountPrivateKeyPem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(pemBody);
  const pkcs8 = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) pkcs8[i] = bin.charCodeAt(i);
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const b64u = (bytes: Uint8Array) => {
    let binStr = "";
    for (let i = 0; i < bytes.length; i++) binStr += String.fromCharCode(bytes[i]!);
    return btoa(binStr).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const nowSec = Math.floor(nowMs / 1000);
  const hdr = b64u(new TextEncoder().encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
  const clm = b64u(
    new TextEncoder().encode(
      JSON.stringify({
        iss: opts.serviceAccountEmail,
        scope: "https://www.googleapis.com/auth/androidpublisher",
        aud: endpoint,
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    ),
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${hdr}.${clm}`)));
  const assertion = `${hdr}.${clm}.${b64u(sig)}`;
  const tokRes = await doFetch(endpoint, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }).toString(),
  });
  if (!tokRes.ok) {
    throw new Error(`Google OAuth2 token exchange failed (HTTP ${tokRes.status})`);
  }
  const tokJson = (await tokRes.json()) as { access_token?: string; expires_in?: number };
  if (!tokJson.access_token) {
    throw new Error("Google OAuth2 response missing access_token");
  }
  const ttlMs = Math.max(60_000, Number(tokJson.expires_in ?? 3600) * 1000);
  if (cachedGooglePlayAccessTokens.size >= MAX_GOOGLE_PLAY_TOKEN_CACHE_ENTRIES) {
    for (const [k, v] of cachedGooglePlayAccessTokens) {
      if (v.expiresAtMs <= nowMs) {
        cachedGooglePlayAccessTokens.delete(k);
      }
    }
    while (cachedGooglePlayAccessTokens.size >= MAX_GOOGLE_PLAY_TOKEN_CACHE_ENTRIES) {
      const oldestKey = cachedGooglePlayAccessTokens.keys().next().value;
      if (oldestKey === undefined) break;
      cachedGooglePlayAccessTokens.delete(oldestKey);
    }
  }
  cachedGooglePlayAccessTokens.set(cacheKey, { token: tokJson.access_token, expiresAtMs: nowMs + ttlMs });
  return tokJson.access_token;
}

/** Google's `Money`: whole units as a string, the rest in billionths. */
type GoogleMoney = { currencyCode?: string; units?: string; nanos?: number };
const moneyMicros = (m: GoogleMoney): number => Math.round(Number(m.units ?? 0) * 1_000_000 + Number(m.nanos ?? 0) / 1_000);

/** What the lookup of a Google Play purchase tells {@link parseGooglePlayRtdnWebhook}. */
export interface GooglePlayPurchaseDetails {
  obfuscatedAccountId?: string;
  obfuscatedExternalAccountId?: string;
  obfuscatedExternalProfileId?: string;
  orderId?: string;
  productId?: string;
  offerId?: string;
  /** The custom promo code the buyer typed in Google Play. */
  promotionCode?: string;
  /** The purchase this one replaced (an upgrade, or subscribing again). */
  linkedPurchaseToken?: string;
  priceAmountMicros?: number;
  taxAmountMicros?: number;
  /** Google's share, when the order says what the developer gets. */
  storeFeeMicros?: number;
  /** Paid, but Google didn't say how much. */
  amountUnknown?: boolean;
  currency?: string;
  priceCurrencyCode?: string;
  storeFeeBps?: number;
  isTest?: boolean;
  isFreeTrial?: boolean;
  purchaseType?: number;
  testPurchase?: unknown;
}

/**
 * What the buyer really paid (`orders.get`): the purchase itself only carries the list price, without
 * discounts or tax, and one-time purchases carry none. Undefined when the service account may not read
 * orders, so the purchase is still recorded from what is known.
 */
async function fetchGooglePlayOrderAmounts(opts: {
  packageName: string;
  orderId: string;
  productId?: string;
  accessToken: string;
  doFetch: typeof fetch;
  throwOnTransientError?: boolean;
}): Promise<Pick<GooglePlayPurchaseDetails, "priceAmountMicros" | "taxAmountMicros" | "storeFeeMicros" | "priceCurrencyCode"> | undefined> {
  const res = await opts.doFetch(
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(opts.packageName)}/orders/${encodeURIComponent(opts.orderId)}`,
    { redirect: "manual", headers: { Authorization: `Bearer ${opts.accessToken}` } },
  );
  if (!res.ok) {
    if (opts.throwOnTransientError && (res.status >= 500 || res.status === 429)) throw new Error(`Google Play orders.get failed (HTTP ${res.status})`);
    return undefined;
  }
  const order = (await res.json().catch(() => null)) as {
    state?: string;
    total?: GoogleMoney;
    tax?: GoogleMoney;
    developerRevenueInBuyerCurrency?: GoogleMoney;
    lineItems?: Array<{ productId?: string; total?: GoogleMoney; tax?: GoogleMoney }>;
  } | null;
  const items = order?.lineItems ?? [];
  // Several products in one order arrive as one notification each.
  const own = items.length > 1 && opts.productId ? items.find((i) => i.productId === opts.productId) : undefined;
  const total = own?.total ?? order?.total;
  if (!total?.currencyCode) return undefined;
  const priceAmountMicros = moneyMicros(total);
  const tax = own ? own.tax : order?.tax;
  const taxAmountMicros = tax ? moneyMicros(tax) : 0;
  const revenue = !own && order?.state === "PROCESSED" ? order.developerRevenueInBuyerCurrency : undefined;
  const storeFeeMicros = revenue && revenue.currencyCode === total.currencyCode ? priceAmountMicros - taxAmountMicros - moneyMicros(revenue) : -1;
  return {
    priceAmountMicros,
    taxAmountMicros,
    priceCurrencyCode: total.currencyCode,
    ...(storeFeeMicros >= 0 ? { storeFeeMicros } : {}),
  };
}

/**
 * Exchanges a Google Service Account JSON key for an OAuth2 token via Web Crypto RS256 and fetches
 * `purchases.subscriptionsv2.get` from Google Play Developer API so live RTDN notifications carry price, orderId & obfuscatedExternalAccountId.
 * The amounts come from the order when it can be read.
 */
export async function fetchGooglePlaySubscriptionV2(opts: {
  packageName: string;
  purchaseToken: string;
  serviceAccountEmail: string;
  serviceAccountPrivateKeyPem: string;
  fetchImpl?: typeof fetch;
  throwOnTransientError?: boolean;
}): Promise<GooglePlayPurchaseDetails | undefined> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const accessToken = await getGooglePlayAccessToken(opts);
    const subRes = await doFetch(
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(opts.packageName)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(opts.purchaseToken)}`,
      { redirect: "manual", headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!subRes.ok) {
      if (opts.throwOnTransientError && (subRes.status >= 500 || subRes.status === 429 || subRes.status === 401 || subRes.status === 403)) {
        throw new Error(`Google Play subscriptionsv2.get failed (HTTP ${subRes.status})`);
      }
      return undefined;
    }
    const subJson = (await subRes.json()) as {
      latestOrderId?: string;
      linkedPurchaseToken?: string;
      testPurchase?: unknown;
      externalAccountIdentifiers?: {
        obfuscatedExternalAccountId?: string;
        obfuscatedExternalProfileId?: string;
      };
      lineItems?: Array<{
        productId?: string;
        latestSuccessfulOrderId?: string;
        autoRenewingPlan?: { recurringPrice?: GoogleMoney };
        prepaidPlan?: { price?: GoogleMoney };
        offerDetails?: { offerId?: string; basePlanId?: string; offerTags?: string[] };
        /** One of these is set. */
        offerPhase?: { freeTrial?: unknown; introductoryPrice?: unknown; basePrice?: unknown; prorationPeriod?: unknown };
        signupPromotion?: { vanityCode?: { promotionCode?: string }; oneTimeCode?: unknown };
      }>;
    };
    const items = subJson.lineItems ?? [];
    const firstItem = items[0];
    const offerDetails = firstItem?.offerDetails;
    const orderId = subJson.latestOrderId ?? firstItem?.latestSuccessfulOrderId;
    const isInitialOrder = !orderId || !orderId.includes("..");
    const phase = firstItem?.offerPhase;
    const isFreeTrial = phase
      ? phase.freeTrial !== undefined
      : isInitialOrder && Boolean(offerDetails?.offerTags?.some((t) => t.toLowerCase() === "free-trial" || t.toLowerCase() === "freetrial"));
    const order = orderId
      ? await fetchGooglePlayOrderAmounts({ packageName: opts.packageName, orderId, accessToken, doFetch, throwOnTransientError: opts.throwOnTransientError })
      : undefined;
    const listPrice = firstItem?.autoRenewingPlan?.recurringPrice ?? firstItem?.prepaidPlan?.price;
    // Without the order, a discounted or partly charged period would be taken for a full one.
    const amountUnknown = !order && !isFreeTrial && (phase?.introductoryPrice !== undefined || phase?.prorationPeriod !== undefined);
    const subProfileId = subJson.externalAccountIdentifiers?.obfuscatedExternalProfileId;
    return {
      orderId,
      productId: firstItem?.productId,
      ...(order ?? {
        priceAmountMicros: isFreeTrial || !listPrice ? 0 : moneyMicros(listPrice),
        priceCurrencyCode: listPrice?.currencyCode ?? "USD",
      }),
      ...(amountUnknown ? { amountUnknown: true } : {}),
      obfuscatedExternalAccountId:
        subJson.externalAccountIdentifiers?.obfuscatedExternalAccountId ??
        (isGooglePlayClickProfileId(subProfileId) ? undefined : subProfileId),
      obfuscatedExternalProfileId: subProfileId,
      offerId: offerDetails?.offerId,
      promotionCode: items.map((i) => i.signupPromotion?.vanityCode?.promotionCode).find(Boolean),
      linkedPurchaseToken: subJson.linkedPurchaseToken,
      purchaseType: subJson.testPurchase != null ? 0 : undefined,
      isFreeTrial,
    };
  } catch (err) {
    if (opts.throwOnTransientError) throw err;
    return undefined;
  }
}

/**
 * Enriches Google Play `oneTimeProductNotification` via `purchases.products.get`.
 */
export async function fetchGooglePlayProductPurchase(opts: {
  packageName: string;
  productId: string;
  purchaseToken: string;
  serviceAccountEmail: string;
  serviceAccountPrivateKeyPem: string;
  fetchImpl?: typeof fetch;
  throwOnTransientError?: boolean;
}): Promise<GooglePlayPurchaseDetails | undefined> {
  const doFetch = opts.fetchImpl ?? fetch;
  try {
    const accessToken = await getGooglePlayAccessToken(opts);
    const prodRes = await doFetch(
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(opts.packageName)}/purchases/products/${encodeURIComponent(opts.productId)}/tokens/${encodeURIComponent(opts.purchaseToken)}`,
      { redirect: "manual", headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!prodRes.ok) {
      if (opts.throwOnTransientError && (prodRes.status >= 500 || prodRes.status === 429 || prodRes.status === 401 || prodRes.status === 403)) {
        throw new Error(`Google Play products.get failed (HTTP ${prodRes.status})`);
      }
      return undefined;
    }
    const prodJson = (await prodRes.json()) as {
      orderId?: string;
      purchaseType?: number;
      obfuscatedExternalAccountId?: string;
      obfuscatedExternalProfileId?: string;
      priceAmountMicros?: string | number;
      priceCurrencyCode?: string;
    };
    // 1 = bought with a one-time promo code, 2 = a reward: nothing was paid.
    const isFree = prodJson.purchaseType === 1 || prodJson.purchaseType === 2;
    const order =
      prodJson.orderId && !isFree
        ? await fetchGooglePlayOrderAmounts({ packageName: opts.packageName, orderId: prodJson.orderId, productId: opts.productId, accessToken, doFetch, throwOnTransientError: opts.throwOnTransientError })
        : undefined;
    return {
      orderId: prodJson.orderId,
      productId: opts.productId,
      ...(order ?? {
        priceAmountMicros: prodJson.priceAmountMicros != null ? Number(prodJson.priceAmountMicros) : 0,
        priceCurrencyCode: prodJson.priceCurrencyCode ?? "USD",
      }),
      ...(!order && !isFree && prodJson.priceAmountMicros == null ? { amountUnknown: true } : {}),
      obfuscatedExternalAccountId:
        prodJson.obfuscatedExternalAccountId ??
        (isGooglePlayClickProfileId(prodJson.obfuscatedExternalProfileId) ? undefined : prodJson.obfuscatedExternalProfileId),
      obfuscatedExternalProfileId: prodJson.obfuscatedExternalProfileId,
      purchaseType: prodJson.purchaseType,
    };
  } catch (err) {
    if (opts.throwOnTransientError) throw err;
    return undefined;
  }
}

/**
 * Verifies inbound Apple App Store V2 / Google Play RTDN webhook authorization:
 * - Supports shared secret via `Authorization: Bearer <secret>` or `X-OpenFiliate-Webhook-Secret` / `X-Signature` HMAC
 * - For Apple `signedPayload` JWS, also verifies well-formed 3-part ES256 JWS header (`alg === "ES256"`) when a leaf JWK/x5c is present.
 */
let cachedGoogleJwks: { fetchedAtMs: number; keys: Array<JsonWebKey & { kid?: string }> } | null = null;

/**
 * Verifies a Google Cloud Pub/Sub OIDC RS256 Bearer JWT against Google's public JWKS
 * (`https://www.googleapis.com/oauth2/v3/certs`), enforcing `iss`, `exp`, `email_verified`,
 * and optional `expectedAudience` / `expectedServiceAccountEmail`.
 */
export async function verifyGooglePlayOidcJwt(opts: {
  bearerToken: string;
  expectedAudience?: string | null;
  expectedServiceAccountEmail?: string | null;
  fetchImpl?: typeof fetch;
  nowSec?: number;
}): Promise<boolean> {
  const parts = opts.bearerToken.split(".");
  if (parts.length !== 3) return false;
  let header: Record<string, unknown>;
  let claims: Record<string, unknown>;
  try {
    header = decodeBase64UrlJson(parts[0]!);
    claims = decodeBase64UrlJson(parts[1]!);
  } catch {
    return false;
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
    return false;
  }
  const iss = String(claims.iss ?? "");
  if (iss !== "https://accounts.google.com" && iss !== "accounts.google.com") {
    return false;
  }
  const nowSec = opts.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = Number(claims.exp ?? 0);
  const nbf = claims.nbf != null ? Number(claims.nbf) : null;
  if (!Number.isFinite(exp) || exp <= nowSec - 30) return false;
  if (nbf != null && Number.isFinite(nbf) && nbf > nowSec + 60) return false;
  if (claims.email_verified === false) return false;
  if (opts.expectedAudience) {
    const aud = claims.aud;
    const audMatch = Array.isArray(aud)
      ? aud.includes(opts.expectedAudience)
      : aud === opts.expectedAudience;
    if (!audMatch) return false;
  }
  if (
    opts.expectedServiceAccountEmail &&
    String(claims.email ?? "").toLowerCase() !== opts.expectedServiceAccountEmail.trim().toLowerCase()
  ) {
    return false;
  }

  const doFetch = opts.fetchImpl ?? fetch;
  const nowMs = Date.now();
  const refreshJwks = async (): Promise<boolean> => {
    try {
      const res = await doFetch("https://www.googleapis.com/oauth2/v3/certs", {
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) return false;
      const body = (await res.json()) as { keys?: Array<JsonWebKey & { kid?: string }> };
      if (!Array.isArray(body.keys) || body.keys.length === 0) return false;
      cachedGoogleJwks = { fetchedAtMs: Date.now(), keys: body.keys };
      return true;
    } catch {
      return false;
    }
  };
  if (!cachedGoogleJwks || nowMs - cachedGoogleJwks.fetchedAtMs > 3_600_000) {
    if (!(await refreshJwks())) return false;
  }
  let jwk = cachedGoogleJwks?.keys.find((k) => k.kid === header.kid);
  if (!jwk && cachedGoogleJwks && nowMs - cachedGoogleJwks.fetchedAtMs > 60_000) {
    if (await refreshJwks()) {
      jwk = cachedGoogleJwks?.keys.find((k) => k.kid === header.kid);
    }
  }
  if (!jwk) return false;
  const pubKey = await crypto.subtle
    .importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"])
    .catch(() => null);
  if (!pubKey) return false;
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const sigBytes = decodeBase64UrlBytes(parts[2]!);
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", pubKey, sigBytes, signingInput).catch(() => false);
}

/**
 * Verifies inbound Apple App Store V2 / Google Play RTDN webhook authorization:
 * - Supports shared secret via `Authorization: Bearer <secret>` or `X-OpenFiliate-Webhook-Secret` / `X-Signature` HMAC
 * - Supports Google Cloud Pub/Sub OIDC RS256 Bearer JWT verification (`oidc:<serviceAccountEmail>` or `expectedServiceAccountEmail`)
 */
export async function verifyMobileStoreWebhookAuth(opts: {
  rawBody: string;
  headers: Headers;
  configuredSecret: string;
  expectedAudience?: string | null;
  expectedServiceAccountEmail?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const secret = opts.configuredSecret.trim();
  const auth = opts.headers.get("Authorization");
  const oidcSaEmail =
    opts.expectedServiceAccountEmail ??
    (secret.toLowerCase().startsWith("oidc:") ? secret.slice(5).trim() : null);

  // When OIDC (`oidc:<serviceAccountEmail>` or `expectedServiceAccountEmail`) is configured,
  // strictly enforce RS256 Google OIDC JWT verification and NEVER fall through to static string matching!
  if (oidcSaEmail) {
    if (!auth || !/^Bearer\s+eyJ[A-Za-z0-9_-]+\./i.test(auth)) return false;
    const jwt = auth.replace(/^Bearer\s+/i, "").trim();
    return verifyGooglePlayOidcJwt({
      bearerToken: jwt,
      expectedAudience: opts.expectedAudience,
      expectedServiceAccountEmail: oidcSaEmail,
      fetchImpl: opts.fetchImpl,
    });
  }

  // A Google-signed OIDC token on its own proves nothing: ANY Google Cloud service account can mint
  // one for any audience. Pub/Sub push tokens are only trusted when the expected push service
  // account email is configured (branch above), per Google's push-authentication guidance.
  if (!secret) return false;
  if (auth) {
    const bearer = auth.replace(/^Bearer\s+/i, "").trim();
    if (timingSafeEqualString(bearer, secret)) return true;
  }
  const customTok = opts.headers.get("X-OpenFiliate-Webhook-Secret") ?? opts.headers.get("X-Webhook-Token");
  if (customTok && timingSafeEqualString(customTok.trim(), secret)) {
    return true;
  }
  const sig = opts.headers.get("X-Signature") ?? opts.headers.get("OpenFiliate-Signature");
  if (sig) {
    const expected = await hmacSha256Hex(secret, opts.rawBody);
    const cleaned = sig.replace(/^sha256=/i, "").trim().toLowerCase();
    if (timingSafeEqualString(expected, cleaned)) return true;
  }
  return false;
}

/**
 * Parses Apple App Store Server Notifications V2 (`signedPayload` JWS or pre-decoded JSON).
 * Supports direct StoreKit 2 `appAccountToken` attribution AND Apple Custom Offer Codes (`offerType === 3`).
 */
export function parseAppleAppStoreV2Webhook(
  body: Record<string, unknown>,
  defaultStoreFeeBps = 1500, // 15% Small Business Program default (configurable to 3000 for 30%)
): NormalizedBillingEvent {
  let notification: Record<string, unknown> = body;
  if (typeof body.signedPayload === "string") {
    const parts = body.signedPayload.split(".");
    if (parts.length !== 3) {
      return { kind: "noop", provider: "apple_app_store", reason: "malformed_jws" };
    }
    try {
      notification = decodeBase64UrlJson(parts[1]!);
    } catch {
      return { kind: "noop", provider: "apple_app_store", reason: "malformed_jws_payload" };
    }
  }

  const notifType = String(notification.notificationType ?? "");
  const subtype = String(notification.subtype ?? "");
  const eventId = String(notification.notificationUUID ?? "");
  const data = (notification.data ?? {}) as Record<string, unknown>;

  let txInfo: Record<string, unknown> =
    ((data.transactionInfo ?? data.decodedTransactionInfo) as Record<string, unknown>) ?? {};
  if (typeof data.signedTransactionInfo === "string") {
    const txParts = data.signedTransactionInfo.split(".");
    if (txParts.length === 3) {
      try {
        txInfo = decodeBase64UrlJson(txParts[1]!);
      } catch {
        // fallback
      }
    }
  }

  // Exclude Apple Family Sharing seats (zero incremental revenue to merchant)
  if (String(txInfo.inAppOwnershipType ?? "").toUpperCase() === "FAMILY_SHARED") {
    return { kind: "noop", provider: "apple_app_store", reason: "family_shared_excluded" };
  }

  const envRaw = String(data.environment ?? txInfo.environment ?? "Production").toLowerCase();
  const envMode = envRaw === "production" ? "live" : "test";
  // What happened to a purchase later (refund, expiry, failed renewal) is dated by the notification.
  const occurredAtMs = typeof notification.signedDate === "number" && Number.isFinite(notification.signedDate) ? notification.signedDate : Date.now();
  const timestampMs =
    typeof txInfo.purchaseDate === "number" && Number.isFinite(txInfo.purchaseDate)
      ? txInfo.purchaseDate
      : occurredAtMs;

  const originalTxId = typeof txInfo.originalTransactionId === "string" ? txInfo.originalTransactionId : null;
  const txId = String(txInfo.transactionId ?? originalTxId ?? eventId);
  const appAccountToken = typeof txInfo.appAccountToken === "string" ? txInfo.appAccountToken : null;
  const offerType = Number(txInfo.offerType ?? 0);
  // Support Promotional Offers (2), Offer Codes (3), and iOS 18+ Win-Back Offers (4)
  const offerIdentifier =
    (offerType === 2 || offerType === 3 || offerType === 4) && typeof txInfo.offerIdentifier === "string"
      ? txInfo.offerIdentifier
      : null;
  const skuCode = typeof txInfo.productId === "string" ? txInfo.productId : null;
  const currency = String(txInfo.currency ?? "USD").toUpperCase();
  const minorFactor = 10 ** getCurrencyMinorExponent(currency);
  // Apple V2 price is in milliunits (1000 = 1.00 major currency unit)
  const priceMilliunits = Number(txInfo.price ?? 0);
  const grossMinor = Math.round((priceMilliunits / 1000) * minorFactor);
  const storefront = typeof txInfo.storefront === "string" ? txInfo.storefront.trim().toUpperCase() : "";
  const APPLE_STOREFRONT_VAT_BPS: Record<string, number> = {
    GBR: 2000, DEU: 1900, FRA: 2000, ITA: 2200, ESP: 2100, NLD: 2100, BEL: 2100, AUT: 2000,
    SWE: 2500, DNK: 2500, NOR: 2500, FIN: 2550, IRL: 2300, PRT: 2300, POL: 2300, AUS: 1000,
    NZL: 1500, JPN: 1000, KOR: 1000, SGP: 900, CHE: 810, IND: 1800,
  };
  const vatBps = storefront ? (APPLE_STOREFRONT_VAT_BPS[storefront] ?? 0) : 0;
  // Apple deducts VAT from tax-inclusive consumer price FIRST, then applies 15%/30% store fee to post-tax revenue
  const estimatedTaxMinor = vatBps > 0 ? Math.round((grossMinor * vatBps) / (10_000 + vatBps)) : 0;
  const storeFeeMinor = Math.round(((grossMinor - estimatedTaxMinor) * defaultStoreFeeBps) / 10_000);

  // An upgrade starts, and is charged, right away; a downgrade waits for the next renewal (`DID_RENEW`).
  const isImmediateUpgrade = notifType === "DID_CHANGE_RENEWAL_PREF" && subtype === "UPGRADE";
  if (
    isImmediateUpgrade ||
    notifType === "SUBSCRIBED" ||
    notifType === "DID_RENEW" ||
    notifType === "OFFER_REDEEMED" ||
    notifType === "ONE_TIME_CHARGE"
  ) {
    if (grossMinor <= 0) {
      return {
        kind: "trial_started",
        provider: "apple_app_store",
        envMode,
        externalEventId: eventId,
        channel: "ios",
        customerExternalId: appAccountToken ?? originalTxId ?? txId,
        appleOriginalTransactionId: originalTxId,
        appleAppAccountToken: appAccountToken,
        appleOfferIdentifier: offerIdentifier,
        storeOfferCode: offerType === 3 ? offerIdentifier : null,
        skuCode,
        timestampMs,
      };
    }

    return {
      kind: "payment_succeeded",
      provider: "apple_app_store",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      channel: "ios",
      eventKind:
        notifType === "ONE_TIME_CHARGE"
          ? "one_time"
          : notifType === "DID_RENEW"
            ? "renewal"
            : subtype === "UPGRADE"
              ? "upgrade"
              : subtype === "DOWNGRADE"
                ? "downgrade"
                : "initial",
      customerExternalId: appAccountToken ?? originalTxId ?? txId,
      appleOriginalTransactionId: originalTxId,
      appleAppAccountToken: appAccountToken,
      appleOfferIdentifier: offerIdentifier,
      storeOfferCode: offerType === 3 ? offerIdentifier : null,
      skuCode,
      currency,
      grossAmountMinor: grossMinor,
      taxAmountMinor: estimatedTaxMinor,
      storeFeeAmountMinor: storeFeeMinor,
      timestampMs,
    };
  }

  if (notifType === "REFUND" || notifType === "REVOKE") {
    // Apple can refund only the unused part: `revocationPercentage` is then its share (100% = 100000).
    const share = Number(txInfo.revocationPercentage);
    const isProrated = txInfo.revocationType === "REFUND_PRORATED" && share > 0 && share < 100_000 && grossMinor > 0;
    return {
      kind: "refund_or_dispute",
      provider: "apple_app_store",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      refundAmountMinor: isProrated ? Math.round((grossMinor * share) / 100_000) : grossMinor,
      refundCurrency: currency,
      fullRefund: !isProrated,
      reason: `apple_${notifType.toLowerCase()}`,
      timestampMs: occurredAtMs,
    };
  }

  if (notifType === "REFUND_REVERSED") {
    return {
      kind: "dispute_won",
      provider: "apple_app_store",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      reason: "apple_refund_reversed",
      timestampMs: occurredAtMs,
    };
  }

  if (notifType === "DID_CHANGE_RENEWAL_STATUS") {
    if (subtype === "AUTO_RENEW_DISABLED") {
      return {
        kind: "subscription_canceled",
        provider: "apple_app_store",
        envMode,
        externalEventId: eventId,
        customerExternalId: appAccountToken ?? originalTxId,
        appleOriginalTransactionId: originalTxId,
        isAutoRenewDisabledOnly: true,
        timestampMs: occurredAtMs,
      };
    }
    return { kind: "noop", provider: "apple_app_store", reason: `renewal_status:${subtype || "enabled"}` };
  }

  if (notifType === "EXPIRED" || notifType === "GRACE_PERIOD_EXPIRED") {
    return {
      kind: "subscription_canceled",
      provider: "apple_app_store",
      envMode,
      externalEventId: eventId,
      customerExternalId: appAccountToken ?? originalTxId,
      appleOriginalTransactionId: originalTxId,
      timestampMs: occurredAtMs,
    };
  }

  if (notifType === "DID_FAIL_TO_RENEW") {
    return {
      kind: "payment_failed",
      provider: "apple_app_store",
      envMode,
      externalEventId: eventId,
      customerExternalId: appAccountToken ?? originalTxId,
      appleOriginalTransactionId: originalTxId,
      timestampMs: occurredAtMs,
    };
  }

  if (notifType === "CONSUMPTION_REQUEST") {
    const reqObj = (data.consumptionRequestReason ?? notification.consumptionRequestReason) as unknown;
    return {
      kind: "consumption_request",
      provider: "apple_app_store",
      envMode,
      externalEventId: eventId,
      externalOrderId: txId,
      customerExternalId: appAccountToken ?? originalTxId ?? txId,
      appleOriginalTransactionId: originalTxId,
      appleAppAccountToken: appAccountToken,
      skuCode,
      consumptionRequestReason: typeof reqObj === "string" ? reqObj : null,
      currency,
      grossAmountMinor: grossMinor,
      timestampMs,
    };
  }

  if (notifType === "REFUND_DECLINED") {
    return { kind: "noop", provider: "apple_app_store", reason: "apple_refund_declined" };
  }

  return { kind: "noop", provider: "apple_app_store", reason: `unhandled:${notifType}` };
}

/**
 * Builds a StoreKit App Store Server API `ConsumptionRequest` payload (`PUT /inApps/v1/transactions/consumption/{transactionId}`)
 * for Apple V2 12-hour refund-defense automation.
 */
export function buildAppleConsumptionResponsePayload(input: {
  accountTenureDays: number;
  lifetimePurchasedUsdMinor: number;
  lifetimeRefundedUsdMinor: number;
  appleAppAccountToken?: string | null;
  customerConsented?: boolean;
  accountActive?: boolean;
  refundPreference?: "prefer_decline" | "prefer_grant" | "no_preference";
  sampleContentProvided?: boolean;
}): Record<string, unknown> {
  const bucketDollars = (usdMinor: number): number => {
    const usd = usdMinor / 100;
    if (usd <= 0) return 1; // 0 USD
    if (usd < 50) return 2; // 0.01 - 49.99
    if (usd < 100) return 3; // 50 - 99.99
    if (usd < 500) return 4; // 100 - 499.99
    if (usd < 1000) return 5; // 500 - 999.99
    if (usd < 2000) return 6; // 1000 - 1999.99
    return 7; // >= 2000 USD
  };
  const bucketTenure = (days: number): number => {
    if (days < 3) return 1;
    if (days <= 10) return 2;
    if (days <= 30) return 3;
    if (days <= 90) return 4;
    if (days <= 180) return 5;
    if (days <= 365) return 6;
    return 7;
  };
  const isValidUuid =
    typeof input.appleAppAccountToken === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.appleAppAccountToken);
  const payload: Record<string, unknown> = {
    accountTenure: bucketTenure(Math.max(0, input.accountTenureDays)),
    consumptionStatus: input.lifetimePurchasedUsdMinor > 0 ? 3 : 1, // 3 = Fully consumed
    customerConsented: input.customerConsented ?? true,
    deliveryStatus: 0, // 0 = Delivered and working properly
    lifetimeDollarsPurchased: bucketDollars(Math.max(0, input.lifetimePurchasedUsdMinor)),
    lifetimeDollarsRefunded: bucketDollars(Math.max(0, input.lifetimeRefundedUsdMinor)),
    platform: 1, // 1 = Apple
    playTime: 0, // 0 = Undeclared
    refundPreference:
      input.refundPreference === "prefer_decline"
        ? 2
        : input.refundPreference === "prefer_grant"
          ? 1
          : 0,
    sampleContentProvided: input.sampleContentProvided ?? true,
    userStatus: input.accountActive === false ? 2 : 1, // 1 = Active account
  };
  if (isValidUuid && input.appleAppAccountToken) {
    payload.appAccountToken = input.appleAppAccountToken;
  }
  return payload;
}

/**
 * Signs an Apple App Store Server API ES256 JWT with a merchant's `.p8` PKCS#8 key and sends
 * `PUT /inApps/v1/transactions/consumption/{transactionId}` for live 12-hour refund defense.
 */
export async function sendAppleConsumptionInformation(opts: {
  transactionId: string;
  environment: "live" | "test";
  issuerId: string;
  keyId: string;
  bundleId: string;
  privateKeyPem: string;
  consumptionPayload: Record<string, unknown>;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; status: number }> {
  const doFetch = opts.fetchImpl ?? fetch;
  const pemBody = opts.privateKeyPem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(pemBody);
  const pkcs8 = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) pkcs8[i] = bin.charCodeAt(i);
  const ecKey = await crypto.subtle.importKey(
    "pkcs8",
    pkcs8,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const b64u = (bytes: Uint8Array) => {
    let s = "";
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = b64u(new TextEncoder().encode(JSON.stringify({ alg: "ES256", kid: opts.keyId, typ: "JWT" })));
  const clm = b64u(
    new TextEncoder().encode(
      JSON.stringify({
        iss: opts.issuerId,
        iat: nowSec,
        exp: nowSec + 900,
        aud: "appstoreconnect-v1",
        bid: opts.bundleId,
      }),
    ),
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, ecKey, new TextEncoder().encode(`${hdr}.${clm}`)),
  );
  const jwt = `${hdr}.${clm}.${b64u(sig)}`;
  const host =
    opts.environment === "test"
      ? "https://api.storekit-sandbox.itunes.apple.com"
      : "https://api.storekit.itunes.apple.com";
  const res = await doFetch(`${host}/inApps/v1/transactions/consumption/${encodeURIComponent(opts.transactionId)}`, {
    method: "PUT",
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${jwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(opts.consumptionPayload),
  });
  return { ok: res.ok, status: res.status };
}

/**
 * An app may pass the OpenFiliate click id as Play Billing's `setObfuscatedProfileId("clk_...")`
 * (64-char limit); it comes back as `obfuscatedExternalProfileId` on the purchase lookup.
 */
function isGooglePlayClickProfileId(raw: unknown): raw is string {
  return typeof raw === "string" && /^(?:of_)?clk_[\w-]{4,60}$/.test(raw.trim());
}

/**
 * Parses Google Play Real-time Developer Notifications (Pub/Sub push JSON).
 */
export function parseGooglePlayRtdnWebhook(
  body: Record<string, unknown>,
  enrichedPurchase?: GooglePlayPurchaseDetails,
): NormalizedBillingEvent {
  const message = (body.message ?? body) as Record<string, unknown>;
  let rtdn: Record<string, unknown> = body;
  if (typeof message.data === "string") {
    try {
      rtdn = JSON.parse(atob(message.data)) as Record<string, unknown>;
    } catch {
      return { kind: "noop", provider: "google_play", reason: "malformed_pubsub_base64" };
    }
  }

  const resolvedIsTest = Boolean(
    enrichedPurchase?.isTest === true ||
      enrichedPurchase?.purchaseType === 0 ||
      enrichedPurchase?.testPurchase != null ||
      rtdn.testNotification != null,
  );
  const resolvedAccountId =
    enrichedPurchase?.obfuscatedAccountId ?? enrichedPurchase?.obfuscatedExternalAccountId;
  const rawProfileId = enrichedPurchase?.obfuscatedExternalProfileId;
  const gpClickId = isGooglePlayClickProfileId(rawProfileId) ? rawProfileId.trim().replace(/^of_(?=clk_)/, "") : null;
  const resolvedCurrency = String(
    enrichedPurchase?.currency ?? enrichedPurchase?.priceCurrencyCode ?? "USD",
  ).toUpperCase();

  const storeFeeOf = (grossMinor: number, taxMinor: number, factor: number): number =>
    enrichedPurchase?.storeFeeMicros != null
      ? Math.min(grossMinor - taxMinor, Math.round((enrichedPurchase.storeFeeMicros / 1_000_000) * factor))
      : Math.round(((grossMinor - taxMinor) * (enrichedPurchase?.storeFeeBps ?? 1500)) / 10_000);
  // The code the buyer typed in Google Play, else the offer's own id.
  const gpOfferId = enrichedPurchase?.offerId?.trim() || null;
  const storeOffer = { storeOfferCode: enrichedPurchase?.promotionCode?.trim() || gpOfferId, googlePlayOfferId: gpOfferId };
  const ownToken = ((rtdn.subscriptionNotification ?? {}) as Record<string, unknown>).purchaseToken;
  const evidence = enrichedPurchase?.linkedPurchaseToken
    ? { knownCustomerIds: [enrichedPurchase.linkedPurchaseToken], anonymousCustomerIds: [enrichedPurchase.linkedPurchaseToken, ...(typeof ownToken === "string" ? [ownToken] : [])] }
    : {};

  if (rtdn.testNotification != null) {
    return { kind: "noop", provider: "google_play", reason: "google_play_test_notification" };
  }

  const eventId = String(message.messageId ?? rtdn.eventTimeMillis ?? "gp_evt");
  const parsedTs = Number(rtdn.eventTimeMillis ?? Date.now());
  const timestampMs = Number.isFinite(parsedTs) ? parsedTs : Date.now();
  const voidedNotif = (rtdn.voidedPurchaseNotification ?? null) as Record<string, unknown> | null;
  if (voidedNotif) {
    // refundType: 1 = REFUND_TYPE_FULL_REFUND, 2 = REFUND_TYPE_QUANTITY_BASED_PARTIAL_REFUND
    const refundType = Number(voidedNotif.refundType ?? 1);
    return {
      kind: "refund_or_dispute",
      provider: "google_play",
      envMode: resolvedIsTest ? "test" : "live",
      externalEventId: eventId,
      externalOrderId: String(voidedNotif.orderId ?? enrichedPurchase?.orderId ?? voidedNotif.purchaseToken ?? eventId),
      refundAmountMinor: 0,
      // Google says some units were refunded, not which amount.
      fullRefund: refundType !== 2,
      ...(refundType === 2 ? { amountUnknown: true } : {}),
      reason: "google_play_voided_purchase",
      timestampMs,
    };
  }

  const oneTimeNotif = (rtdn.oneTimeProductNotification ?? null) as Record<string, unknown> | null;
  if (oneTimeNotif) {
    const otpType = Number(oneTimeNotif.notificationType ?? 0);
    const envModeOtp = resolvedIsTest ? "test" : "live";
    const otpCurrency = resolvedCurrency;
    const otpFactor = 10 ** getCurrencyMinorExponent(otpCurrency);
    const otpGrossMinor = enrichedPurchase?.priceAmountMicros
      ? Math.round((enrichedPurchase.priceAmountMicros / 1_000_000) * otpFactor)
      : 0;
    const otpTaxMinor = Math.min(otpGrossMinor, Math.round(((enrichedPurchase?.taxAmountMicros ?? 0) / 1_000_000) * otpFactor));
    const otpOrderId = enrichedPurchase?.orderId ?? String(oneTimeNotif.purchaseToken ?? eventId);
    const otpCustomerId = resolvedAccountId ?? String(oneTimeNotif.purchaseToken ?? eventId);
    // 1 = ONE_TIME_PRODUCT_PURCHASED, 2 = ONE_TIME_PRODUCT_CANCELED
    if (otpType === 1 && !enrichedPurchase) return { kind: "noop", provider: "google_play", reason: "purchase_lookup_unavailable" };
    const otpSku = typeof oneTimeNotif.sku === "string" ? oneTimeNotif.sku : (enrichedPurchase?.productId ?? null);
    if (otpType === 1 && enrichedPurchase?.amountUnknown) {
      return {
        kind: "trial_started",
        provider: "google_play",
        envMode: envModeOtp,
        externalEventId: eventId,
        channel: "android",
        customerExternalId: otpCustomerId,
        googleObfuscatedAccountId: resolvedAccountId ?? null,
        clickId: gpClickId,
        skuCode: otpSku,
        isSessionBindOnly: true,
        amountUnknown: true,
        timestampMs,
      };
    }
    if (otpType === 1 && otpGrossMinor > 0) {
      return {
        kind: "payment_succeeded",
        provider: "google_play",
        envMode: envModeOtp,
        externalEventId: eventId,
        externalOrderId: otpOrderId,
        channel: "android",
        eventKind: "one_time",
        customerExternalId: otpCustomerId,
        googleObfuscatedAccountId: resolvedAccountId ?? null,
        clickId: gpClickId,
        skuCode: otpSku,
        currency: otpCurrency,
        grossAmountMinor: otpGrossMinor,
        taxAmountMinor: otpTaxMinor,
        storeFeeAmountMinor: storeFeeOf(otpGrossMinor, otpTaxMinor, otpFactor),
        timestampMs,
      };
    }
    if (otpType === 2) {
      return {
        kind: "refund_or_dispute",
        provider: "google_play",
        envMode: envModeOtp,
        externalEventId: eventId,
        externalOrderId: otpOrderId,
        refundAmountMinor: otpGrossMinor,
        refundCurrency: otpCurrency,
        fullRefund: true,
        reason: "google_play_one_time_canceled",
        timestampMs,
      };
    }
    return { kind: "noop", provider: "google_play", reason: `unhandled_one_time:${otpType}` };
  }

  const subNotif = (rtdn.subscriptionNotification ?? null) as Record<string, unknown> | null;
  if (!subNotif) {
    return { kind: "noop", provider: "google_play", reason: "no_subscription_notification" };
  }

  const notifType = Number(subNotif.notificationType ?? 0);
  const envMode = resolvedIsTest ? "test" : "live";
  const gpCurrency = resolvedCurrency;
  const gpFactor = 10 ** getCurrencyMinorExponent(gpCurrency);
  const grossMinor = enrichedPurchase?.priceAmountMicros
    ? Math.round((enrichedPurchase.priceAmountMicros / 1_000_000) * gpFactor)
    : 0;
  const taxMinor = Math.min(grossMinor, Math.round(((enrichedPurchase?.taxAmountMicros ?? 0) / 1_000_000) * gpFactor));
  const storeFeeMinor = storeFeeOf(grossMinor, taxMinor, gpFactor);
  const gpSku = typeof subNotif.subscriptionId === "string" ? subNotif.subscriptionId : (enrichedPurchase?.productId ?? null);
  const orderId = enrichedPurchase?.orderId ?? String(subNotif.purchaseToken ?? eventId);
  const customerExternalId = resolvedAccountId ?? String(subNotif.purchaseToken ?? eventId);

  // 4 = SUBSCRIPTION_PURCHASED, 2 = SUBSCRIPTION_RENEWED, 1 = SUBSCRIPTION_RECOVERED, 7 = SUBSCRIPTION_RESTARTED
  if (notifType === 4 || notifType === 2 || notifType === 1 || notifType === 7) {
    // Google's message carries no price: without the lookup a paid purchase would look like a free trial.
    if (!enrichedPurchase) return { kind: "noop", provider: "google_play", reason: "purchase_lookup_unavailable" };
    const amountUnknown = enrichedPurchase.amountUnknown === true;
    if (grossMinor <= 0 || amountUnknown) {
      return {
        kind: "trial_started",
        provider: "google_play",
        envMode,
        externalEventId: eventId,
        channel: "android",
        customerExternalId,
        googleObfuscatedAccountId: resolvedAccountId ?? null,
        clickId: gpClickId,
        ...storeOffer,
        ...evidence,
        skuCode: gpSku,
        ...(amountUnknown ? { isSessionBindOnly: true, amountUnknown: true } : {}),
        timestampMs,
      };
    }
    return {
      kind: "payment_succeeded",
      provider: "google_play",
      envMode,
      externalEventId: eventId,
      externalOrderId: orderId,
      channel: "android",
      eventKind: notifType === 4 ? "initial" : "renewal",
      customerExternalId,
      googleObfuscatedAccountId: resolvedAccountId ?? null,
      clickId: gpClickId,
      ...storeOffer,
      ...evidence,
      skuCode: gpSku,
      currency: gpCurrency,
      grossAmountMinor: grossMinor,
      taxAmountMinor: taxMinor,
      storeFeeAmountMinor: storeFeeMinor,
      timestampMs,
    };
  }

  // 12 = SUBSCRIPTION_REVOKED -> Refund / Clawback
  if (notifType === 12) {
    return {
      kind: "refund_or_dispute",
      provider: "google_play",
      envMode,
      externalEventId: eventId,
      externalOrderId: orderId,
      refundAmountMinor: grossMinor,
      refundCurrency: gpCurrency,
      fullRefund: true,
      reason: "google_play_revoked",
      timestampMs,
    };
  }

  // 5 = ON_HOLD, 6 = IN_GRACE_PERIOD
  if (notifType === 5 || notifType === 6) {
    return {
      kind: "payment_failed",
      provider: "google_play",
      envMode,
      externalEventId: eventId,
      customerExternalId,
      googleObfuscatedAccountId: resolvedAccountId ?? null,
      timestampMs,
    };
  }

  // 3 = CANCELED (auto-renew turned off), 10 = PAUSED, 13 = EXPIRED (entitlement ended)
  if (notifType === 3 || notifType === 10 || notifType === 13) {
    return {
      kind: "subscription_canceled",
      provider: "google_play",
      envMode,
      externalEventId: eventId,
      customerExternalId,
      googleObfuscatedAccountId: resolvedAccountId ?? null,
      isAutoRenewDisabledOnly: notifType === 3 || notifType === 10,
      timestampMs,
    };
  }

  return { kind: "noop", provider: "google_play", reason: `unhandled_type:${notifType}` };
}
