/**
 * Masked, display-only summaries of partner payout destinations.
 *
 * The full destination lives only in `affiliates.payout_details_encrypted` (decrypted inside the
 * step that sends money). Anything stored next to a payout request, returned by an API, exported,
 * logged or put in an event carries one of these summaries instead, e.g. "PayPal j•••@gmail.com",
 * "Bank •••• 1234" or "USDC 0x12…ab34 (base)".
 */

const MASK_CHARS = /[•…]/;

/** True when a value is already a masked summary (or the GDPR redaction marker). */
export function isMaskedPayoutDestination(value: string | null | undefined): boolean {
  if (!value) return false;
  return MASK_CHARS.test(value) || value === "[Redacted]";
}

function maskEmail(email: string): string {
  const at = email.indexOf("@");
  const local = email.slice(0, at);
  return `${local.slice(0, 1)}•••${email.slice(at)}`;
}

function lastDigits(value: string, n = 4): string {
  const digits = value.replace(/\D/g, "");
  if (digits.length >= n) return digits.slice(-n);
  const compact = value.replace(/\s+/g, "");
  return compact.slice(-Math.min(n, Math.max(1, compact.length - 1)));
}

function maskTail(value: string, n = 4): string {
  const compact = value.replace(/\s+/g, "");
  const keep = compact.length > n + 2 ? n : Math.max(1, Math.floor(compact.length / 3));
  return `•••• ${compact.slice(-keep)}`;
}

const RAIL_LABELS: Record<string, string> = {
  paypal: "PayPal",
  wise: "Wise",
  ach: "Bank",
  wire: "Bank",
  stripe_connect: "Stripe",
  stripe_customer_credit: "Stripe credit",
  crypto_usdc: "USDC",
  store_credit: "Store credit",
  manual: "Manual",
};

/**
 * Builds the masked summary of a destination. `rawDest` is the stored (decrypted) value, which may
 * carry a `usdc:`, `usdc:<network>:`, `ach:` or `stripe_credit:` prefix. Already-masked values are
 * returned unchanged, so this is safe to apply more than once.
 */
export function summarizePayoutDestination(rail: string | null | undefined, rawDest: string | null | undefined): string | null {
  if (rawDest == null) return null;
  const raw = String(rawDest).trim();
  if (!raw) return null;
  if (isMaskedPayoutDestination(raw)) return raw;

  const usdc = /^usdc:(?:([a-z0-9_-]+):)?(.+)$/i.exec(raw);
  if (usdc || rail === "crypto_usdc") {
    const network = usdc?.[1]?.toLowerCase() ?? null;
    const wallet = (usdc?.[2] ?? raw).trim();
    const short = wallet.length > 10 ? `${wallet.slice(0, 4)}…${wallet.slice(-4)}` : maskTail(wallet, 2);
    return `USDC ${short}${network ? ` (${network})` : ""}`;
  }
  if (/^ach:/i.test(raw) || rail === "ach" || rail === "wire") {
    return `Bank •••• ${lastDigits(raw.replace(/^ach:/i, ""))}`;
  }
  if (/^stripe_credit:/i.test(raw) || rail === "stripe_customer_credit") {
    return `Stripe credit ${maskTail(raw.replace(/^stripe_credit:/i, ""))}`;
  }
  if (/^acct_/i.test(raw)) {
    return `Stripe ${maskTail(raw)}`;
  }
  if (/^[^\s@]+@[^\s@]+$/.test(raw)) {
    const emailLabel = rail === "paypal" || rail === "wise" ? RAIL_LABELS[rail] : "Email";
    return `${emailLabel} ${maskEmail(raw)}`;
  }
  return `${RAIL_LABELS[rail ?? ""] ?? "Account"} ${maskTail(raw)}`;
}
