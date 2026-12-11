#!/usr/bin/env node
/**
 * Deterministic CLI helper to compute or verify an `OpenFiliate-Signature: t=<sec>,v1=<hex>` header
 * against raw unparsed payload bytes.
 *
 * Usage:
 *   node verify-signature.mjs --secret whsec_test --payload '{"id":"evt_1"}' --header "t=1700000000,v1=..."
 *   node verify-signature.mjs --secret whsec_test --payload '{"id":"evt_1"}' --sign
 */
import crypto from "node:crypto";

const args = process.argv.slice(2);
const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : "";
};

const secret = getArg("--secret");
const payload = getArg("--payload");
const header = getArg("--header");
const shouldSign = args.includes("--sign");

if (!secret || !payload) {
  console.error("Usage: node verify-signature.mjs --secret <whsec> --payload <rawJson> [--sign | --header <sigHeader>]");
  process.exit(2);
}

if (shouldSign) {
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHmac("sha256", secret).update(`${ts}.${payload}`).digest("hex");
  console.log(`OpenFiliate-Signature: t=${ts},v1=${sig}`);
  process.exit(0);
}

const parts = header.split(",").map((p) => p.trim());
const tPart = parts.find((p) => p.startsWith("t="));
const v1List = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
if (!tPart || v1List.length === 0) {
  console.error("INVALID: Missing t= or v1= in signature header");
  process.exit(1);
}
const ts = Number(tPart.slice(2));
const expected = Buffer.from(crypto.createHmac("sha256", secret).update(`${ts}.${payload}`).digest("hex"), "utf8");
const matched = v1List.some((cand) => {
  const buf = Buffer.from(cand, "utf8");
  return buf.length === expected.length && crypto.timingSafeEqual(buf, expected);
});
if (!matched) {
  console.error("INVALID: HMAC-SHA256 mismatch (ensure raw unparsed request body was used)");
  process.exit(1);
}
console.log(JSON.stringify({ valid: true, timestamp: ts, ageSeconds: Math.floor(Date.now() / 1000) - ts }));
