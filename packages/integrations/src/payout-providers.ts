import {
  taxYearBoundsMs,
  taxYearOf,
  convertCurrencyMinor,
  createId,
  decryptField,
  escapeCsvCell,
  getCurrencyMinorExponent,
  getFederal1099NecThresholdUsdMinor,
  hmacSha256Hex,
  isSafePublicHttpUrl,
  mulBps,
  resolveFxRateMicros,
  sha256Hex,
  timingSafeEqualString,
  verifyWebhookHeader,
  type PayoutDispatchItem,
  type PayoutDispatchResult,
  type StripeAppPayoutCredential,
} from "@openfiliate/core";
import { verifyStripeWebhookSignature } from "./stripe.js";

function minorToMajorString(amountMinor: number, currency: string): string {
  const exp = getCurrencyMinorExponent(currency);
  const divisor = 10 ** exp;
  return (amountMinor / divisor).toFixed(exp);
}

function minorToMajorNumber(amountMinor: number, currency: string): number {
  return Number(minorToMajorString(amountMinor, currency));
}

function majorToMinorInt(majorValue: number, currency: string): number {
  const exp = getCurrencyMinorExponent(currency);
  return Math.round(majorValue * 10 ** exp);
}

function toStripeProcessorMinor(isoAmountMinor: number, currency: string): number {
  if (!Number.isFinite(isoAmountMinor)) return 0;
  const c = currency.trim().toUpperCase();
  return c === "ISK" || c === "UGX" ? Math.round(isoAmountMinor) * 100 : Math.round(isoAmountMinor);
}

function formatPayPalPayoutValue(amountMinor: number, currency: string): string {
  const upper = currency.trim().toUpperCase();
  if (upper === "HUF" || upper === "TWD") {
    return String(Math.trunc(Math.round(amountMinor) / 100));
  }
  return minorToMajorString(amountMinor, upper);
}

/**
 * True when a refused provider call may still have moved money: server errors, timeouts and conflicts
 * (a request with the same key is being, or was already, processed). Such an item stays `sent` until
 * the provider or a person confirms; unlocking it would pay the partner twice.
 */
async function providerOutcomeUnknown(res: Response): Promise<boolean> {
  if (res.status >= 500 || res.status === 408 || res.status === 409 || res.status === 425) return true;
  const body = await res.text().catch(() => "");
  return /DUPLICATE_REQUEST_ID|already (?:been )?(?:used|processed)|idempotency_key_in_use|idempotency_error/i.test(body);
}

export type SupportedPayoutProvider =
  | "stripe_connect"
  | "stripe_customer_credit"
  | "wise"
  | "paypal"
  | "crypto_usdc"
  | "wire"
  | "ach";

export interface ProviderTestResult {
  ok: boolean;
  provider: SupportedPayoutProvider;
  livemode?: boolean;
  discoveredProfileId?: string;
  balances?: Array<{ currency: string; amountMinor: number }>;
  message: string;
}

export interface PayoutWebhookResolution {
  eventId: string;
  provider: string;
  eventType: string;
  action: "settle" | "fail_unlock" | "ignore" | "account_updated";
  payoutItemId?: string | null;
  externalTransferId?: string | null;
  failureReason?: string;
  /** `account_updated` (Stripe Connect `account.updated`): the connected account and its readiness. */
  stripeAccountId?: string | null;
  payoutsEnabled?: boolean;
}

/**
 * Whether a Stripe Connect account can actually receive payouts (`payouts_enabled`). Returns null
 * when it can't be determined (no key, network error), so callers never treat "unknown" as ready.
 */
export async function fetchStripeAccountPayoutsEnabled(opts: {
  secretKey: string | null | undefined;
  accountId: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean | null> {
  if (!opts.secretKey || !opts.accountId.startsWith("acct_")) return null;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${base}/v1/accounts/${encodeURIComponent(opts.accountId)}`, {
      headers: { Authorization: `Bearer ${opts.secretKey}` },
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { payouts_enabled?: boolean };
    return typeof json.payouts_enabled === "boolean" ? json.payouts_enabled : null;
  } catch {
    return null;
  }
}

/**
 * Generates a deterministic RFC-4122 v5-style UUID from an internal idempotency seed.
 * Ensures retries after network timeouts never double-pay a creator across Wise, Stripe, PayPal, or USDC.
 */
export async function deterministicIdempotencyUuid(seed: string): Promise<string> {
  const hex = await sha256Hex(`openfiliate-idempotency:${seed}`);
  const p1 = hex.slice(0, 8);
  const p2 = hex.slice(8, 12);
  const p3 = `5${hex.slice(13, 16)}`;
  const vByte = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  const p4 = `${vByte}${hex.slice(18, 20)}`;
  const p5 = hex.slice(20, 32);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

// =========================================================================
// 1. STRIPE CONNECT EXPRESS (Onboarding, Connection Test & Transfers)
// =========================================================================

export async function testStripePayoutProvider(opts: {
  secretKey: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<ProviderTestResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  try {
    const res = await fetchFn(`${base}/v1/balance`, {
      method: "GET",
      headers: { Authorization: `Bearer ${opts.secretKey}` },
    });
    if (!res.ok) {
      return {
        ok: false,
        provider: "stripe_connect",
        message: `Stripe balance check failed (HTTP ${res.status}). Check your restricted key (rk_live_ or rk_test_): it needs Connect Accounts (write), Account Links (write), Transfers (write) and Balance (read).`,
      };
    }
    const data = (await res.json()) as {
      livemode?: boolean;
      available?: Array<{ amount: number; currency: string }>;
    };
    const balances = (data.available ?? []).map((b) => ({
      currency: b.currency.toUpperCase(),
      amountMinor: b.amount,
    }));
    return {
      ok: true,
      provider: "stripe_connect",
      livemode: Boolean(data.livemode),
      balances,
      message: `Connected to Stripe (${data.livemode ? "Live" : "Test"} mode${balances[0] ? ` • Available: ${minorToMajorString(balances[0].amountMinor, balances[0].currency)} ${balances[0].currency}` : ""}).`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: "stripe_connect",
      message: err instanceof Error ? err.message : "Unable to reach Stripe API",
    };
  }
}

export class StripeConnectCountryRequiredError extends Error {
  readonly code = "country_required";
  constructor() {
    super("Choose the country your bank account is in before connecting Stripe.");
  }
}

/** The Stripe App token can't create connected accounts: the partner's existing account must be linked first. */
export class StripeAppAccountCreationUnsupportedError extends Error {
  readonly code = "stripe_account_link_required";
  constructor() {
    super(
      "This brand pays through its Stripe App, which can't create Stripe accounts. Ask the brand to link your existing Stripe account, or choose another payout method.",
    );
  }
}

/**
 * Checks that `accountId` is a connected account of the platform the credential acts for
 * (`GET /v1/accounts/{id}` only returns the platform's own connected accounts, with
 * `connected_account_read` for a Stripe App token). Never the platform's own account.
 */
export async function verifyStripeConnectedAccount(opts: {
  secretKey: string;
  accountId: string;
  /** The platform's own account id, when known: linking it as a partner destination is refused. */
  platformAccountId?: string | null;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  | { ok: true; accountId: string; payoutsEnabled: boolean | null; transfersCapability: string | null }
  | { ok: false; code: "invalid_account_id" | "account_not_connected" | "stripe_unreachable"; message: string }
> {
  const accountId = opts.accountId.trim();
  if (!/^acct_[A-Za-z0-9]{6,64}$/.test(accountId)) {
    return { ok: false, code: "invalid_account_id", message: "Enter a Stripe account ID that starts with acct_." };
  }
  if (opts.platformAccountId && accountId === opts.platformAccountId) {
    return { ok: false, code: "account_not_connected", message: "That's your own Stripe account. Enter the partner's connected account ID." };
  }
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  let res: Response;
  try {
    res = await (opts.fetchImpl ?? fetch)(`${base}/v1/accounts/${encodeURIComponent(accountId)}`, {
      headers: { Authorization: `Bearer ${opts.secretKey}` },
      redirect: "manual",
    });
  } catch {
    return { ok: false, code: "stripe_unreachable", message: "Couldn't reach Stripe. Try again in a minute." };
  }
  if (res.status >= 500) return { ok: false, code: "stripe_unreachable", message: "Stripe didn't answer. Try again in a minute." };
  if (!res.ok) {
    return {
      ok: false,
      code: "account_not_connected",
      message: "Stripe doesn't list that account as connected to your Stripe account. Check the ID under Connected accounts in Stripe.",
    };
  }
  const json = (await res.json().catch(() => ({}))) as {
    id?: string;
    payouts_enabled?: boolean;
    capabilities?: { transfers?: string };
  };
  if (json.id !== accountId) {
    return {
      ok: false,
      code: "account_not_connected",
      message: "Stripe doesn't list that account as connected to your Stripe account. Check the ID under Connected accounts in Stripe.",
    };
  }
  return {
    ok: true,
    accountId,
    payoutsEnabled: typeof json.payouts_enabled === "boolean" ? json.payouts_enabled : null,
    transfersCapability: typeof json.capabilities?.transfers === "string" ? json.capabilities.transfers : null,
  };
}

export async function createStripeConnectOnboardingSession(opts: {
  secretKey?: string | null;
  /**
   * False for a Stripe App token: it can make account links but can't create accounts, and any
   * Stripe error is returned as an error (never the built-in sandbox).
   */
  allowAccountCreation?: boolean;
  email: string;
  /** The partner the account is created for: keys the Stripe idempotency key and the account metadata. */
  affiliateId: string;
  countryCode?: string;
  existingAccountId?: string | null;
  returnUrl: string;
  refreshUrl: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  accountId: string;
  onboardingUrl: string;
  mode: "live_api" | "instant_sandbox";
}> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  const cleanCountry = (opts.countryCode || "").trim().toUpperCase().slice(0, 2);

  const canCreateAccounts = opts.allowAccountCreation !== false;
  if (!canCreateAccounts && !opts.existingAccountId?.startsWith("acct_")) {
    throw new StripeAppAccountCreationUnsupportedError();
  }
  if (opts.secretKey) {
    try {
      let accountId = opts.existingAccountId?.startsWith("acct_") ? opts.existingAccountId : "";
      if (!accountId) {
        // The account's country can't be changed later: it must come from the partner, never a guess.
        if (!/^[A-Z]{2}$/.test(cleanCountry)) {
          throw new StripeConnectCountryRequiredError();
        }
        const acctForm = new URLSearchParams();
        acctForm.set("type", "express");
        acctForm.set("country", cleanCountry);
        acctForm.set("email", opts.email);
        acctForm.set("capabilities[transfers][requested]", "true");
        acctForm.set("metadata[openfiliate_affiliate_id]", opts.affiliateId);
        const acctRes = await fetchFn(`${base}/v1/accounts`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${opts.secretKey}`,
            "Content-Type": "application/x-www-form-urlencoded",
            // Keyed by the partner, never by email: two partners (or programs) sharing an address
            // must never be handed the same Express account.
            "Idempotency-Key": `of_acct_${opts.affiliateId}_${cleanCountry}`,
          },
          body: acctForm.toString(),
        });
        if (!acctRes.ok) {
          const errText = await acctRes.text().catch(() => "");
          throw new Error(`Stripe Express account creation failed (HTTP ${acctRes.status}): ${errText.slice(0, 140)}`);
        }
        const acctJson = (await acctRes.json()) as { id: string };
        accountId = acctJson.id;
      }

      const linkForm = new URLSearchParams();
      linkForm.set("account", accountId);
      linkForm.set("type", "account_onboarding");
      linkForm.set("return_url", opts.returnUrl);
      linkForm.set("refresh_url", opts.refreshUrl);
      const linkRes = await fetchFn(`${base}/v1/account_links`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${opts.secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: linkForm.toString(),
      });
      if (!linkRes.ok) {
        const errText = await linkRes.text().catch(() => "");
        throw new Error(`Stripe onboarding link failed (HTTP ${linkRes.status}): ${errText.slice(0, 140)}`);
      }
      const linkJson = (await linkRes.json()) as { url: string };
      return { accountId, onboardingUrl: linkJson.url, mode: "live_api" };
    } catch (err) {
      if (err instanceof StripeConnectCountryRequiredError) throw err;
      if (!canCreateAccounts || opts.secretKey.startsWith("sk_live_") || opts.secretKey.startsWith("rk_live_")) {
        throw err;
      }
      // Sandbox / placeholder test keys gracefully fall back to deterministic sandbox Express account
    }
  }

  // Deterministic Express account provisioning when running without live Stripe Connect platform keys
  const hash = (await sha256Hex(opts.affiliateId)).slice(0, 12);
  const accountId = opts.existingAccountId?.startsWith("acct_") ? opts.existingAccountId : `acct_exp_${hash}`;
  const sep = opts.returnUrl.includes("?") ? "&" : "?";
  return {
    accountId,
    onboardingUrl: `${opts.returnUrl}${sep}stripe_connected=${encodeURIComponent(accountId)}`,
    mode: "instant_sandbox",
  };
}

export async function executeStripeConnectPayoutItem(opts: {
  secretKey: string;
  apiBase?: string;
  orgId: string;
  batchId: string;
  item: PayoutDispatchItem;
  destinationAccount: string;
  fetchImpl?: typeof fetch;
}): Promise<PayoutDispatchResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  if (!opts.destinationAccount || !opts.destinationAccount.startsWith("acct_")) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "failed_unlocked",
      failureReason: "Missing Stripe Express account ID (acct_...) — funds unlocked back to partner balance",
    };
  }
  const form = new URLSearchParams();
  form.set("amount", String(toStripeProcessorMinor(opts.item.amountMinor, opts.item.currency)));
  form.set("currency", opts.item.currency.toLowerCase());
  form.set("destination", opts.destinationAccount);
  form.set("transfer_group", opts.batchId);
  form.set("metadata[org_id]", opts.orgId);
  form.set("metadata[batch_id]", opts.batchId);
  form.set("metadata[payout_item_id]", opts.item.payoutItemId);

  try {
    const res = await fetchFn(`${base}/v1/transfers`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${opts.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": `of_stripe_${opts.batchId}_${opts.item.payoutItemId}`,
      },
      body: form.toString(),
    });
    if (!res.ok) {
      if (await providerOutcomeUnknown(res)) {
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "sent",
          externalTransferId: `pending_of_stripe_${opts.batchId}_${opts.item.payoutItemId}`,
          failureReason: `Stripe Connect HTTP ${res.status} — held locked pending webhook/reconciliation`,
        };
      }
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: `Stripe Connect transfer rejected (HTTP ${res.status}) — funds unlocked to payable`,
      };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    if (!json.id) {
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "sent",
        externalTransferId: `pending_of_stripe_${opts.batchId}_${opts.item.payoutItemId}`,
        failureReason: "Stripe answered without a transfer id — held locked pending reconciliation",
      };
    }
    return { payoutItemId: opts.item.payoutItemId, status: "settled", externalTransferId: json.id };
  } catch (err) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "sent",
      externalTransferId: `pending_of_stripe_${opts.batchId}_${opts.item.payoutItemId}`,
      failureReason: `Stripe network timeout (${err instanceof Error ? err.message : "timeout"}) — held locked pending reconciliation`,
    };
  }
}

/**
 * Credits a SaaS customer's own Stripe billing balance (`POST /v1/customers/:id/balance_transactions` with negative `amount`)
 * for dual-sided or in-app customer referral programs ("Give $20, Get $20" next-invoice credit).
 */
export async function executeStripeCustomerCreditItem(opts: {
  secretKey: string;
  apiBase?: string;
  orgId: string;
  batchId: string;
  item: PayoutDispatchItem;
  stripeCustomerId: string;
  fetchImpl?: typeof fetch;
}): Promise<PayoutDispatchResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  const cleanCusId = opts.stripeCustomerId.replace(/^stripe_credit:/i, "").trim();
  if (!cleanCusId.startsWith("cus_")) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "failed_unlocked",
      failureReason: "Missing Stripe Customer ID (cus_...) for billing credit — funds unlocked to payable",
    };
  }
  const form = new URLSearchParams();
  // Negative amount on Stripe Customer Balance = credit applied automatically against future invoices!
  form.set("amount", String(-toStripeProcessorMinor(Math.abs(opts.item.amountMinor), opts.item.currency)));
  form.set("currency", opts.item.currency.toLowerCase());
  form.set("description", `Partner referral credit (${opts.batchId})`);
  form.set("metadata[org_id]", opts.orgId);
  form.set("metadata[batch_id]", opts.batchId);
  form.set("metadata[payout_item_id]", opts.item.payoutItemId);

  try {
    const res = await fetchFn(`${base}/v1/customers/${encodeURIComponent(cleanCusId)}/balance_transactions`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${opts.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": `of_stcredit_${opts.batchId}_${opts.item.payoutItemId}`,
      },
      body: form.toString(),
    });
    if (!res.ok) {
      if (await providerOutcomeUnknown(res)) {
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "sent",
          failureReason: `Stripe Customer Balance HTTP ${res.status} — held locked pending reconciliation`,
        };
      }
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: `Stripe Customer Balance credit rejected (HTTP ${res.status}) — funds unlocked to payable`,
      };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    if (!json.id) {
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "sent",
        failureReason: "Stripe answered without a credit id — held locked pending reconciliation",
      };
    }
    return { payoutItemId: opts.item.payoutItemId, status: "settled", externalTransferId: json.id };
  } catch (err) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "sent",
      failureReason: `Stripe network timeout (${err instanceof Error ? err.message : "timeout"}) — held locked pending reconciliation`,
    };
  }
}

/**
 * Reverses a settled Stripe Connect transfer (`POST /v1/transfers/:id/reversals`) for post-payout clawback recovery.
 */
export async function reverseStripeConnectTransfer(opts: {
  secretKey: string;
  transferId: string;
  amountMinor?: number;
  idempotencyKey: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: boolean; reversalId?: string; status: number }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.stripe.com").replace(/\/$/, "");
  const form = new URLSearchParams();
  if (opts.amountMinor != null && opts.amountMinor > 0) {
    form.set("amount", String(Math.round(opts.amountMinor)));
  }
  const res = await fetchFn(`${base}/v1/transfers/${encodeURIComponent(opts.transferId)}/reversals`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${opts.secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Idempotency-Key": opts.idempotencyKey,
    },
    body: form.toString(),
  });
  const json = (await res.json().catch(() => ({}))) as { id?: string };
  return { ok: res.ok, reversalId: json.id, status: res.status };
}

// =========================================================================
// 2. WISE BUSINESS MULTI-CURRENCY API (Profiles, Quotes, Transfers & Fund)
// =========================================================================

export async function testWisePayoutProvider(opts: {
  apiToken: string;
  profileId?: string | null;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<ProviderTestResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.wise.com").replace(/\/$/, "");
  try {
    const profRes = await fetchFn(`${base}/v2/profiles`, {
      method: "GET",
      headers: { Authorization: `Bearer ${opts.apiToken}` },
    });
    if (!profRes.ok) {
      return {
        ok: false,
        provider: "wise",
        message: `Wise token verification failed (HTTP ${profRes.status}). Check your Wise Business API token.`,
      };
    }
    const profiles = (await profRes.json().catch(() => [])) as Array<{ id: number | string; type?: string }>;
    const bizProfile = profiles.find((p) => p.type?.toUpperCase() === "BUSINESS") ?? profiles[0];
    const resolvedProfileId = opts.profileId?.trim() || (bizProfile ? String(bizProfile.id) : "");

    let balances: Array<{ currency: string; amountMinor: number }> = [];
    if (resolvedProfileId) {
      const balRes = await fetchFn(`${base}/v4/profiles/${resolvedProfileId}/balances?types=STANDARD`, {
        method: "GET",
        headers: { Authorization: `Bearer ${opts.apiToken}` },
      });
      if (balRes.ok) {
        const balJson = (await balRes.json().catch(() => [])) as Array<{
          currency: string;
          amount?: { value?: number };
        }>;
        balances = balJson.map((b) => ({
          currency: b.currency.toUpperCase(),
          amountMinor: majorToMinorInt(b.amount?.value ?? 0, b.currency),
        }));
      }
    }

    return {
      ok: true,
      provider: "wise",
      discoveredProfileId: resolvedProfileId || undefined,
      balances,
      message: `Connected to Wise Business${resolvedProfileId ? ` (Profile #${resolvedProfileId})` : ""}.`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: "wise",
      message: err instanceof Error ? err.message : "Unable to reach Wise API",
    };
  }
}

export async function executeWisePayoutItem(opts: {
  apiToken?: string | null;
  profileId?: string | null;
  apiBase?: string;
  batchId: string;
  item: PayoutDispatchItem;
  recipientAccountOrEmail: string;
  fetchImpl?: typeof fetch;
}): Promise<PayoutDispatchResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? "https://api.wise.com").replace(/\/$/, "");
  const customerTransactionId = await deterministicIdempotencyUuid(`wise:${opts.batchId}:${opts.item.payoutItemId}`);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(opts.apiToken ? { Authorization: `Bearer ${opts.apiToken}` } : {}),
  };

  try {
    let quoteUuid: string | undefined;
    let resolvedTargetAccount: number | string = /^\d+$/.test(opts.recipientAccountOrEmail.trim())
      ? Number(opts.recipientAccountOrEmail.trim())
      : opts.recipientAccountOrEmail.trim();

    if (opts.profileId) {
      // If recipient is an email rather than a numeric Wise Recipient Account ID, resolve/provision via `/v1/accounts`
      if (typeof resolvedTargetAccount === "string" && resolvedTargetAccount.includes("@")) {
        const acctRes = await fetchFn(`${base}/v1/accounts`, {
          method: "POST",
          redirect: "manual",
          headers,
          body: JSON.stringify({
            profile: /^\d+$/.test(opts.profileId) ? Number(opts.profileId) : opts.profileId,
            accountHolderName: resolvedTargetAccount.split("@")[0] || "Partner",
            currency: opts.item.currency,
            type: "email",
            details: { email: resolvedTargetAccount },
          }),
        }).catch(() => null);
        if (acctRes?.ok) {
          const acctJson = (await acctRes.json().catch(() => ({}))) as { id?: number | string };
          if (acctJson.id != null) {
            resolvedTargetAccount = /^\d+$/.test(String(acctJson.id)) ? Number(acctJson.id) : String(acctJson.id);
          }
        }
      }

      const quoteRes = await fetchFn(`${base}/v3/profiles/${opts.profileId}/quotes`, {
        method: "POST",
        redirect: "manual",
        headers,
        body: JSON.stringify({
          sourceCurrency: opts.item.currency,
          targetCurrency: opts.item.currency,
          sourceAmount: minorToMajorNumber(opts.item.amountMinor, opts.item.currency),
        }),
      }).catch(() => null);
      if (quoteRes?.ok) {
        const qJson = (await quoteRes.json().catch(() => ({}))) as { id?: string };
        quoteUuid = qJson.id;
      }
    }

    const transferRes = await fetchFn(`${base}/v1/transfers`, {
      method: "POST",
      redirect: "manual",
      headers,
      body: JSON.stringify({
        targetAccount: resolvedTargetAccount,
        ...(quoteUuid ? { quoteUuid } : {}),
        customerTransactionId,
        sourceAmount: minorToMajorNumber(opts.item.amountMinor, opts.item.currency),
        currency: opts.item.currency,
        reference: `OpenFiliate ${opts.batchId.slice(-10)}`,
        details: { reference: `OF ${opts.batchId.slice(-10)}`, payout_item_id: opts.item.payoutItemId },
      }),
    });
    if (!transferRes.ok) {
      if (await providerOutcomeUnknown(transferRes)) {
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "sent",
          failureReason: `Wise HTTP ${transferRes.status} — held locked pending webhook/reconciliation`,
        };
      }
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: `Wise transfer rejected (HTTP ${transferRes.status}) — funds unlocked to payable`,
      };
    }
    const wiseData = (await transferRes.json().catch(() => ({}))) as { id?: string | number };
    const transferId = wiseData.id ? String(wiseData.id) : customerTransactionId.slice(0, 12);

    // Step 3: Fund Wise transfer from Wise Multi-Currency Balance when profileId is configured
    if (opts.profileId && wiseData.id) {
      const payRes = await fetchFn(`${base}/v3/profiles/${opts.profileId}/transfers/${wiseData.id}/payments`, {
        method: "POST",
        headers,
        body: JSON.stringify({ type: "BALANCE" }),
      });
      if (!payRes.ok) {
        // 404 (wrong profile id / transfer not visible yet) is NOT a success: nothing was funded.
        if (payRes.status === 404 || (await providerOutcomeUnknown(payRes))) {
          return {
            payoutItemId: opts.item.payoutItemId,
            status: "sent",
            externalTransferId: transferId.startsWith("wise_") ? transferId : `wise_${transferId}`,
            failureReason: `Wise balance funding HTTP ${payRes.status} — held locked pending reconciliation`,
          };
        }
        // Deterministic 4xx funding rejection (e.g. insufficient Wise balance): cancel the unfunded transfer before unlocking!
        await fetchFn(`${base}/v1/transfers/${wiseData.id}/cancel`, { method: "PUT", headers }).catch(() => null);
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "failed_unlocked",
          failureReason: `Wise balance funding rejected (HTTP ${payRes.status}) — top up Wise balance and retry`,
        };
      }
      // Wise answers 200 even when the funding itself is refused (e.g. insufficient balance):
      // the outcome is in the body. Only `COMPLETED` means money actually left the balance.
      const payJson = (await payRes.json().catch(() => ({}))) as { status?: string; errorCode?: string | null };
      const fundingStatus = String(payJson.status ?? "").toUpperCase();
      if (fundingStatus === "COMPLETED") {
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "settled",
          externalTransferId: transferId.startsWith("wise_") ? transferId : `wise_${transferId}`,
        };
      }
      if (fundingStatus === "REJECTED") {
        await fetchFn(`${base}/v1/transfers/${wiseData.id}/cancel`, { method: "PUT", headers }).catch(() => null);
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "failed_unlocked",
          failureReason: `Wise balance funding rejected (${payJson.errorCode ?? "REJECTED"}) — top up Wise balance and retry`,
        };
      }
    }

    // Transfer created but funding is unconfirmed (no profile id, no transfer id, or an
    // inconclusive funding response). Keep the funds locked as `sent`; the Wise
    // `outgoing_payment_sent` webhook or a manual mark-paid settles it.
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "sent",
      externalTransferId: transferId.startsWith("wise_") ? transferId : `wise_${transferId}`,
      failureReason: "Wise transfer created — awaiting funding confirmation",
    };
  } catch (err) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "sent",
      failureReason: `Wise network timeout (${err instanceof Error ? err.message : "timeout"}) — held locked pending reconciliation`,
    };
  }
}

// =========================================================================
// 3. PAYPAL PAYOUTS REST v1 (OAuth2 + Idempotent PayPal-Request-Id)
// =========================================================================

export async function testPayPalPayoutProvider(opts: {
  clientId: string;
  clientSecret: string;
  sandbox?: boolean;
  apiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<ProviderTestResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? (opts.sandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com")).replace(/\/$/, "");
  try {
    const basic = btoa(`${opts.clientId}:${opts.clientSecret}`);
    const tokRes = await fetchFn(`${base}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!tokRes.ok) {
      return {
        ok: false,
        provider: "paypal",
        livemode: !opts.sandbox,
        message: `PayPal OAuth2 authentication failed (HTTP ${tokRes.status}). Verify Client ID, Secret, and Sandbox toggle.`,
      };
    }
    const tokJson = (await tokRes.json().catch(() => ({}))) as { scope?: string; app_id?: string };
    const hasPayoutScope = !tokJson.scope || tokJson.scope.includes("payouts");
    return {
      ok: true,
      provider: "paypal",
      livemode: !opts.sandbox,
      message: `Connected to PayPal Payouts (${opts.sandbox ? "Sandbox" : "Live"}${tokJson.app_id ? ` • App ${tokJson.app_id}` : ""}${hasPayoutScope ? "" : " • Enable Payouts permission in PayPal Developer Dashboard"}).`,
    };
  } catch (err) {
    return {
      ok: false,
      provider: "paypal",
      message: err instanceof Error ? err.message : "Unable to reach PayPal API",
    };
  }
}

export async function executePayPalPayoutItem(opts: {
  clientId: string;
  clientSecret: string;
  sandbox?: boolean;
  apiBase?: string;
  batchId: string;
  item: PayoutDispatchItem;
  receiverEmail: string;
  fetchImpl?: typeof fetch;
}): Promise<PayoutDispatchResult> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? (opts.sandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com")).replace(/\/$/, "");
  try {
    const basic = btoa(`${opts.clientId}:${opts.clientSecret}`);
    const tokRes = await fetchFn(`${base}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!tokRes.ok) {
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: `PayPal OAuth2 failed (HTTP ${tokRes.status}) — funds unlocked to payable`,
      };
    }
    const tokJson = (await tokRes.json().catch(() => ({}))) as { access_token?: string };
    const requestId = `of_pp_${opts.batchId}_${opts.item.payoutItemId}`;
    const ppRes = await fetchFn(`${base}/v1/payments/payouts`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokJson.access_token ?? ""}`,
        "Content-Type": "application/json",
        "PayPal-Request-Id": requestId,
      },
      body: JSON.stringify({
        sender_batch_header: {
          sender_batch_id: `${opts.batchId}_${opts.item.payoutItemId}`,
          email_subject: "You have a partner payout!",
        },
        items: [
          {
            recipient_type: "EMAIL",
            amount: { value: formatPayPalPayoutValue(opts.item.amountMinor, opts.item.currency), currency: opts.item.currency },
            receiver: opts.receiverEmail,
            sender_item_id: opts.item.payoutItemId,
            note: `Partner payout ${opts.batchId}`,
          },
        ],
      }),
    });
    if (!ppRes.ok) {
      if (await providerOutcomeUnknown(ppRes)) {
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "sent",
          failureReason: `PayPal Payouts HTTP ${ppRes.status} — held locked pending webhook/reconciliation`,
        };
      }
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: `PayPal Payouts rejected (HTTP ${ppRes.status}) — funds unlocked to payable`,
      };
    }
    const ppData = (await ppRes.json().catch(() => ({}))) as {
      batch_header?: { payout_batch_id?: string; batch_status?: string };
    };
    const batchStatus = (ppData.batch_header?.batch_status ?? "").toUpperCase();
    if (batchStatus === "DENIED" || batchStatus === "CANCELED") {
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: `PayPal Payouts batch ${batchStatus.toLowerCase()} — funds unlocked to payable`,
      };
    }
    const ppId = ppData.batch_header?.payout_batch_id ?? opts.item.payoutItemId.slice(-10);
    return {
      payoutItemId: opts.item.payoutItemId,
      // Only an explicit success counts as paid; anything else waits for PayPal's webhook.
      status: batchStatus === "SUCCESS" ? "settled" : "sent",
      externalTransferId: ppId.startsWith("pp_") ? ppId : `pp_${ppId}`,
    };
  } catch (err) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "sent",
      failureReason: `PayPal network timeout (${err instanceof Error ? err.message : "timeout"}) — held locked pending reconciliation`,
    };
  }
}

/**
 * Executes a multi-item PayPal Payouts batch using a single OAuth2 token and chunked `/v1/payments/payouts` calls
 * (up to 500 items per request), preventing Cloudflare Workers subrequest exhaustion on large payout runs!
 */
export async function executePayPalPayoutBatch(opts: {
  clientId: string;
  clientSecret: string;
  sandbox?: boolean;
  apiBase?: string;
  batchId: string;
  entries: Array<{ item: PayoutDispatchItem; receiverEmail: string; taxWithheldMinor: number }>;
  fetchImpl?: typeof fetch;
}): Promise<PayoutDispatchResult[]> {
  if (opts.entries.length === 0) return [];
  const fetchFn = opts.fetchImpl ?? fetch;
  const base = (opts.apiBase ?? (opts.sandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com")).replace(/\/$/, "");
  const out: PayoutDispatchResult[] = [];
  let sendingStarted = false;
  try {
    const basic = btoa(`${opts.clientId}:${opts.clientSecret}`);
    const tokRes = await fetchFn(`${base}/v1/oauth2/token`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Basic ${basic}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    if (!tokRes.ok) {
      return opts.entries.map(({ item, taxWithheldMinor }) => ({
        payoutItemId: item.payoutItemId,
        status: "failed_unlocked" as const,
        failureReason: `PayPal OAuth2 failed (HTTP ${tokRes.status}) — funds unlocked to payable`,
        ...(taxWithheldMinor > 0 ? { taxWithheldMinor } : {}),
      }));
    }
    const tokJson = (await tokRes.json().catch(() => ({}))) as { access_token?: string };

    for (let cIdx = 0; cIdx < opts.entries.length; cIdx += 500) {
      const chunk = opts.entries.slice(cIdx, cIdx + 500);
      const chunkKey = chunk.length === 1 ? `${opts.batchId}_${chunk[0]!.item.payoutItemId}` : `${opts.batchId}_c${cIdx}`;
      sendingStarted = true;
      const ppRes = await fetchFn(`${base}/v1/payments/payouts`, {
        method: "POST",
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${tokJson.access_token ?? ""}`,
          "Content-Type": "application/json",
          "PayPal-Request-Id": `of_pp_${chunkKey}`,
        },
        body: JSON.stringify({
          sender_batch_header: {
            sender_batch_id: chunkKey,
            email_subject: "You have a partner payout!",
          },
          items: chunk.map(({ item, receiverEmail }) => ({
            recipient_type: "EMAIL",
            amount: { value: formatPayPalPayoutValue(item.amountMinor, item.currency), currency: item.currency },
            receiver: receiverEmail,
            sender_item_id: item.payoutItemId,
            note: `Partner payout ${opts.batchId}`,
          })),
        }),
      });

      if (!ppRes.ok) {
        const unknownOutcome = await providerOutcomeUnknown(ppRes);
        for (const { item, taxWithheldMinor } of chunk) {
          out.push({
            payoutItemId: item.payoutItemId,
            status: unknownOutcome ? "sent" : "failed_unlocked",
            failureReason: unknownOutcome
              ? `PayPal Payouts HTTP ${ppRes.status} — held locked pending webhook/reconciliation`
              : `PayPal Payouts rejected (HTTP ${ppRes.status}) — funds unlocked to payable`,
            ...(taxWithheldMinor > 0 ? { taxWithheldMinor } : {}),
          });
        }
        continue;
      }

      const ppData = (await ppRes.json().catch(() => ({}))) as {
        batch_header?: { payout_batch_id?: string; batch_status?: string };
      };
      const batchStatus = (ppData.batch_header?.batch_status ?? "").toUpperCase();
      const ppId = ppData.batch_header?.payout_batch_id ?? opts.batchId.slice(-10);
      for (const { item, taxWithheldMinor } of chunk) {
        if (batchStatus === "DENIED" || batchStatus === "CANCELED") {
          out.push({
            payoutItemId: item.payoutItemId,
            status: "failed_unlocked",
            failureReason: `PayPal Payouts batch ${batchStatus.toLowerCase()} — funds unlocked to payable`,
            ...(taxWithheldMinor > 0 ? { taxWithheldMinor } : {}),
          });
        } else {
          out.push({
            payoutItemId: item.payoutItemId,
            status: batchStatus === "SUCCESS" ? "settled" : "sent",
            externalTransferId: ppId.startsWith("pp_") ? ppId : `pp_${ppId}`,
            ...(taxWithheldMinor > 0 ? { taxWithheldMinor } : {}),
          });
        }
      }
    }
    return out;
  } catch (err) {
    const why = err instanceof Error ? err.message : "timeout";
    // Answers already received stay as they are. The group being sent is unknown; later groups were never sent.
    const interrupted = new Set(sendingStarted ? opts.entries.slice(out.length, out.length + 500).map((e) => e.item.payoutItemId) : []);
    return [
      ...out,
      ...opts.entries.slice(out.length).map(({ item, taxWithheldMinor }) => ({
        payoutItemId: item.payoutItemId,
        status: interrupted.has(item.payoutItemId) ? ("sent" as const) : ("failed_unlocked" as const),
        failureReason: interrupted.has(item.payoutItemId)
          ? `PayPal network timeout (${why}) — held locked pending reconciliation`
          : `PayPal couldn't be reached (${why}) — not sent, funds unlocked to payable`,
        ...(taxWithheldMinor > 0 ? { taxWithheldMinor } : {}),
      })),
    ];
  }
}

// =========================================================================
// 4. USDC STABLECOIN PAYOUTS (Base / Polygon / Arbitrum / Solana)
// =========================================================================

export function isValidUsdcWalletAddress(address: string, network = "base"): boolean {
  const clean = address.trim();
  if (network === "solana") {
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean);
  }
  return /^0x[a-fA-F0-9]{40}$/.test(clean);
}

export async function executeUsdcPayoutItem(opts: {
  apiKey?: string | null;
  network?: string;
  apiBase?: string | null;
  batchId: string;
  item: PayoutDispatchItem;
  walletAddress: string;
  fetchImpl?: typeof fetch;
}): Promise<PayoutDispatchResult> {
  const network = opts.network ?? "base";
  const itemCcy = (opts.item.currency || "USD").trim().toUpperCase();
  if (itemCcy !== "USD" && itemCcy !== "USDC") {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "failed_unlocked",
      failureReason: `USDC payouts are only available for USD balances (this balance is in ${itemCcy}; no FX rate source is configured) — funds unlocked to payable`,
    };
  }
  if (!isValidUsdcWalletAddress(opts.walletAddress, network)) {
    return {
      payoutItemId: opts.item.payoutItemId,
      status: "failed_unlocked",
      failureReason: `Invalid ${network.toUpperCase()} USDC wallet address — funds unlocked to payable`,
    };
  }
  const idempotencyKey = await deterministicIdempotencyUuid(`usdc:${opts.batchId}:${opts.item.payoutItemId}`);

  if (opts.apiKey && opts.apiBase) {
    const fetchFn = opts.fetchImpl ?? fetch;
    const base = opts.apiBase.replace(/\/$/, "");
    const allowLoopbackBase =
      /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(base);
    if (!isSafePublicHttpUrl(base, { requireHttps: !allowLoopbackBase, allowLocalhost: allowLoopbackBase }).ok) {
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "failed_unlocked",
        failureReason: "Rejected unsafe or non-HTTPS USDC gateway API base URL — funds unlocked to payable",
      };
    }
    try {
      const res = await fetchFn(`${base}/v1/transfers`, {
        method: "POST",
        redirect: "manual",
        signal: AbortSignal.timeout(15_000),
        headers: {
          Authorization: `Bearer ${opts.apiKey}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          idempotencyKey,
          destinationAddress: opts.walletAddress.trim(),
          blockchain: network.toUpperCase(),
          amount: minorToMajorString(opts.item.amountMinor, "USDC"),
          currency: "USDC",
          metadata: {
            batchId: opts.batchId,
            payoutItemId: opts.item.payoutItemId,
            originalCurrency: itemCcy,
            originalAmountMinor: opts.item.amountMinor,
          },
        }),
      });
      if (!res.ok) {
        if (res.status >= 300 && res.status < 400) {
          return {
            payoutItemId: opts.item.payoutItemId,
            status: "failed_unlocked",
            failureReason: `USDC gateway redirect blocked (HTTP ${res.status}) — funds unlocked to payable`,
          };
        }
        if (await providerOutcomeUnknown(res)) {
          return {
            payoutItemId: opts.item.payoutItemId,
            status: "sent",
            failureReason: `USDC gateway HTTP ${res.status} — held locked pending reconciliation`,
          };
        }
        return {
          payoutItemId: opts.item.payoutItemId,
          status: "failed_unlocked",
          failureReason: `USDC gateway rejected transfer (HTTP ${res.status}) — funds unlocked to payable`,
        };
      }
      const data = (await res.json().catch(() => ({}))) as { id?: string; txHash?: string; status?: string };
      const state = String(data.status ?? "").toLowerCase();
      return {
        payoutItemId: opts.item.payoutItemId,
        // A transaction hash or an explicit success is a payment; an accepted request is not yet one.
        status:
          ["complete", "completed", "confirmed", "settled", "success", "succeeded", "paid"].includes(state) || (data.txHash && !state)
            ? "settled"
            : "sent",
        externalTransferId: data.txHash ?? data.id ?? `usdc_${network}_${idempotencyKey.slice(0, 10)}`,
      };
    } catch (err) {
      return {
        payoutItemId: opts.item.payoutItemId,
        status: "sent",
        failureReason: `USDC gateway timeout (${err instanceof Error ? err.message : "timeout"}) — held locked pending reconciliation`,
      };
    }
  }

  return {
    payoutItemId: opts.item.payoutItemId,
    status: "sent",
    externalTransferId: `usdc_${network}_queued_${idempotencyKey.slice(0, 10)}`,
  };
}

// =========================================================================
// 5. UNIFIED ASYNC PAYOUT WEBHOOK PARSER (Stripe, Wise, PayPal & USDC)
// =========================================================================

/** Provider names the payout webhook receiver accepts for USDC (Circle) events. */
export const USDC_WEBHOOK_PROVIDERS = ["usdc", "crypto_usdc", "circle"] as const;

function b64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64.replace(/-/g, "+").replace(/_/g, "/").replace(/\s+/g, ""));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** DER-encoded ECDSA signature (SEQUENCE of two INTEGERs) to the raw r||s form WebCrypto verifies. */
function ecdsaDerToRaw(der: Uint8Array<ArrayBuffer>, size = 32): Uint8Array<ArrayBuffer> | null {
  if (der.length === size * 2) return der;
  if (der.length < 8 || der[0] !== 0x30) return null;
  let off = 2;
  if (der[1]! & 0x80) off = 2 + (der[1]! & 0x7f);
  const readInt = (): Uint8Array | null => {
    if (der[off] !== 0x02) return null;
    const len = der[off + 1]!;
    let v = der.slice(off + 2, off + 2 + len);
    off += 2 + len;
    while (v.length > size && v[0] === 0) v = v.slice(1);
    if (v.length > size) return null;
    const padded = new Uint8Array(size);
    padded.set(v, size - v.length);
    return padded;
  };
  const r = readInt();
  const s = readInt();
  if (!r || !s) return null;
  const raw = new Uint8Array(new ArrayBuffer(size * 2));
  raw.set(r, 0);
  raw.set(s, size);
  return raw;
}

const circlePublicKeyCache = new Map<string, string>();

/**
 * Circle's webhook signature: `X-Circle-Signature` is a base64 ECDSA (P-256, SHA-256) signature over the
 * raw body, made with the key named by `X-Circle-Key-Id`. The public key is fetched from Circle
 * (`GET /v2/notifications/publicKey/{keyId}`) with the program's saved API key, or a pinned key is used.
 * The API key only authenticates that outbound lookup; it is never accepted from an inbound request.
 */
export async function verifyCircleWebhookSignature(opts: {
  rawBody: string;
  headers: Headers;
  apiKey?: string | null;
  apiBase?: string | null;
  pinnedPublicKey?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  const sigB64 = (opts.headers.get("X-Circle-Signature") ?? "").trim();
  const keyId = (opts.headers.get("X-Circle-Key-Id") ?? "").trim();
  if (!sigB64) return false;
  let keyText = (opts.pinnedPublicKey ?? "").trim();
  if (!keyText) {
    if (!opts.apiKey || !/^[0-9a-f-]{8,64}$/i.test(keyId)) return false;
    const base = (opts.apiBase || "https://api.circle.com").replace(/\/$/, "");
    if (!isSafePublicHttpUrl(base, { allowLocalhost: true }).ok) return false;
    const cacheKey = `${base}|${keyId}`;
    keyText = circlePublicKeyCache.get(cacheKey) ?? "";
    if (!keyText) {
      const res = await (opts.fetchImpl ?? fetch)(`${base}/v2/notifications/publicKey/${encodeURIComponent(keyId)}`, {
        method: "GET",
        redirect: "manual",
        headers: { Authorization: `Bearer ${opts.apiKey}`, Accept: "application/json" },
      }).catch(() => null);
      const json = res?.ok ? ((await res.json().catch(() => null)) as { data?: { publicKey?: string } } | null) : null;
      keyText = (json?.data?.publicKey ?? "").trim();
      if (!keyText) return false;
      circlePublicKeyCache.set(cacheKey, keyText);
    }
  }
  try {
    const der = b64ToBytes(keyText.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, ""));
    const pubKey = await crypto.subtle.importKey("spki", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const rawSig = ecdsaDerToRaw(b64ToBytes(sigB64));
    if (!rawSig) return false;
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pubKey, rawSig, new TextEncoder().encode(opts.rawBody));
  } catch {
    return false;
  }
}

export async function verifyAndParsePayoutWebhook(opts: {
  provider: string;
  rawBody: string;
  headers: Headers;
  signingSecret?: string | null;
  webhookSecret?: string | null;
  paypalClientId?: string | null;
  paypalClientSecret?: string | null;
  paypalSandbox?: boolean;
  paypalApiBase?: string;
  /** USDC (Circle): API key used only to fetch Circle's public key for `X-Circle-Signature`. */
  circleApiKey?: string | null;
  circleApiBase?: string | null;
  circlePublicKey?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<{ verified: boolean; event: PayoutWebhookResolution }> {
  const provider = opts.provider.toLowerCase();
  const effectiveSecret = opts.signingSecret ?? opts.webhookSecret ?? null;
  const hasEnforcedSecret = Boolean(effectiveSecret && effectiveSecret !== "dev_skip_sig");
  const isUsdcProvider = (USDC_WEBHOOK_PROVIDERS as readonly string[]).includes(provider);

  // Circle signs its notifications itself: when the signature header is present it is the only check.
  let circleVerified = false;
  if (isUsdcProvider && opts.headers.get("X-Circle-Signature")) {
    circleVerified = await verifyCircleWebhookSignature({
      rawBody: opts.rawBody,
      headers: opts.headers,
      apiKey: opts.circleApiKey,
      apiBase: opts.circleApiBase,
      pinnedPublicKey: opts.circlePublicKey,
      fetchImpl: opts.fetchImpl,
    });
    if (!circleVerified) {
      return {
        verified: false,
        event: { eventId: createId("pwe"), provider, eventType: "invalid_signature", action: "ignore" },
      };
    }
  }

  if (hasEnforcedSecret && effectiveSecret && !circleVerified) {
    if (provider === "stripe" || provider === "stripe_connect") {
      const sig = opts.headers.get("Stripe-Signature");
      if (!sig || !(await verifyStripeWebhookSignature(opts.rawBody, sig, effectiveSecret))) {
        return {
          verified: false,
          event: { eventId: createId("pwe"), provider, eventType: "invalid_signature", action: "ignore" },
        };
      }
    } else {
      const wiseRsaSig = opts.headers.get("X-Signature-SHA256");
      const ppTransmissionSig = opts.headers.get("PAYPAL-TRANSMISSION-SIG");
      const ofTimestampSig = opts.headers.get("OpenFiliate-Signature");
      const sigHeader = opts.headers.get("X-Signature");
      const authHeader = opts.headers.get("Authorization");
      let sigOk = false;

      // CRITICAL SECURITY GUARD (F-03): When `effectiveSecret` is an asymmetric RSA PUBLIC KEY (`BEGIN PUBLIC KEY`),
      // EXCLUSIVELY verify `X-Signature-SHA256` with RSASSA-PKCS1-v1_5 and NEVER fall through to HMAC or Bearer matching!
      if (effectiveSecret.includes("BEGIN PUBLIC KEY")) {
        if (wiseRsaSig) {
          try {
            const pemBody = effectiveSecret
              .replace(/-----BEGIN PUBLIC KEY-----/g, "")
              .replace(/-----END PUBLIC KEY-----/g, "")
              .replace(/\s+/g, "");
            const derBin = atob(pemBody);
            const spki = new Uint8Array(new ArrayBuffer(derBin.length));
            for (let i = 0; i < derBin.length; i++) spki[i] = derBin.charCodeAt(i);
            const pubKey = await crypto.subtle.importKey(
              "spki",
              spki,
              { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
              false,
              ["verify"],
            );
            const sigBin = atob(wiseRsaSig.trim());
            const sigBytes = new Uint8Array(new ArrayBuffer(sigBin.length));
            for (let i = 0; i < sigBin.length; i++) sigBytes[i] = sigBin.charCodeAt(i);
            sigOk = await crypto.subtle.verify(
              "RSASSA-PKCS1-v1_5",
              pubKey,
              sigBytes,
              new TextEncoder().encode(opts.rawBody),
            );
          } catch {
            sigOk = false;
          }
        }
      } else if (
        provider === "paypal" &&
        ppTransmissionSig &&
        opts.paypalClientId &&
        opts.paypalClientSecret
      ) {
        // Official PayPal REST `/v1/notifications/verify-webhook-signature` (`effectiveSecret` = PayPal Webhook ID)
        const doFetch = opts.fetchImpl ?? fetch;
        const base = (
          opts.paypalApiBase ?? (opts.paypalSandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com")
        ).replace(/\/$/, "");
        try {
          const tokRes = await doFetch(`${base}/v1/oauth2/token`, {
            method: "POST",
            redirect: "manual",
            headers: {
              Authorization: `Basic ${btoa(`${opts.paypalClientId}:${opts.paypalClientSecret}`)}`,
              "Content-Type": "application/x-www-form-urlencoded",
            },
            body: "grant_type=client_credentials",
          });
          if (tokRes.ok) {
            const tokJson = (await tokRes.json()) as { access_token?: string };
            const verRes = await doFetch(`${base}/v1/notifications/verify-webhook-signature`, {
              method: "POST",
              redirect: "manual",
              headers: {
                Authorization: `Bearer ${tokJson.access_token ?? ""}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                auth_algo: opts.headers.get("PAYPAL-AUTH-ALGO") ?? "SHA256withRSA",
                cert_url: opts.headers.get("PAYPAL-CERT-URL") ?? "",
                transmission_id: opts.headers.get("PAYPAL-TRANSMISSION-ID") ?? "",
                transmission_sig: ppTransmissionSig,
                transmission_time: opts.headers.get("PAYPAL-TRANSMISSION-TIME") ?? "",
                webhook_id: effectiveSecret,
                webhook_event: JSON.parse(opts.rawBody || "{}"),
              }),
            });
            if (verRes.ok) {
              const verJson = (await verRes.json()) as { verification_status?: string };
              sigOk = verJson.verification_status === "SUCCESS";
            }
          }
        } catch {
          sigOk = false;
        }
      } else if (ofTimestampSig && ofTimestampSig.includes("t=") && ofTimestampSig.includes("v1=")) {
        sigOk = await verifyWebhookHeader(opts.rawBody, ofTimestampSig, effectiveSecret);
      } else if (sigHeader || ofTimestampSig) {
        const rawSig = (sigHeader ?? ofTimestampSig ?? "").replace(/^sha256=/i, "").trim().toLowerCase();
        const expectedHex = await hmacSha256Hex(effectiveSecret, opts.rawBody);
        sigOk = timingSafeEqualString(expectedHex, rawSig);
      } else if (authHeader && !isUsdcProvider) {
        // A bare bearer value proves only that the sender knows a secret; USDC webhooks must be signed
        // (Circle's signature, or an HMAC with the separate USDC webhook secret).
        const tok = authHeader.replace(/^Bearer\s+/i, "").trim();
        sigOk = timingSafeEqualString(effectiveSecret, tok);
      }
      // PayPal events are trusted only when PayPal's own API confirms the signature: the Webhook ID used
      // by the fallbacks above is an identifier, not a secret, so it can't prove an event came from PayPal.
      if (provider === "paypal" && !(ppTransmissionSig && opts.paypalClientId && opts.paypalClientSecret)) {
        sigOk = false;
      }
      // Enforce fail-closed verification whenever an enforced signing secret is configured!
      if (!sigOk) {
        return {
          verified: false,
          event: { eventId: createId("pwe"), provider, eventType: "invalid_signature", action: "ignore" },
        };
      }
    }
  }

  const bodyDigestId = (await sha256Hex(opts.rawBody)).slice(0, 24);

  let json: Record<string, unknown>;
  try {
    json = JSON.parse(opts.rawBody || "{}") as Record<string, unknown>;
  } catch {
    return {
      verified: false,
      event: { eventId: createId("pwe"), provider, eventType: "invalid_json", action: "ignore" },
    };
  }

  if (provider === "stripe" || provider === "stripe_connect") {
    const eventId = String(json.id ?? createId("evt"));
    const eventType = String(json.type ?? "unknown");
    const obj = ((json.data as Record<string, unknown> | undefined)?.object ?? {}) as Record<string, unknown>;
    const meta = (obj.metadata ?? {}) as Record<string, unknown>;
    const payoutItemId = meta.payout_item_id ? String(meta.payout_item_id) : null;
    const externalTransferId = obj.id ? String(obj.id) : null;

    // An event from a connected account describes that account's own transfers and metadata, which its
    // holder controls: it never settles or returns one of our payouts.
    if (json.account && eventType !== "account.updated") {
      return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
    }
    if (eventType === "transfer.created" || eventType === "payout.paid") {
      return {
        verified: true,
        event: { eventId, provider, eventType, action: "settle", payoutItemId, externalTransferId },
      };
    }
    // Connect readiness: a partner's Express account finished (or lost) its payout setup.
    if (eventType === "account.updated" && typeof obj.id === "string" && obj.id.startsWith("acct_")) {
      return {
        verified: true,
        event: { eventId, provider, eventType, action: "account_updated", stripeAccountId: obj.id, payoutsEnabled: obj.payouts_enabled === true },
      };
    }
    // Only a FULL transfer reversal returns the money to the platform balance. A partial reversal
    // (e.g. $5 of $500) must not re-credit the whole item, and `payout.failed` / `payout.canceled`
    // describe a bank payout from a Stripe balance: the funds stay in that Stripe account (for a
    // connected account, with the partner), so unlocking would pay the partner a second time.
    if (eventType === "payout.failed" || eventType === "payout.canceled") {
      return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
    }
    if (eventType === "transfer.reversed") {
      const amountTotal = Number(obj.amount ?? 0);
      const amountReversed = Number(obj.amount_reversed ?? 0);
      const fullyReversed = obj.reversed === true || (amountTotal > 0 && amountReversed >= amountTotal);
      if (!fullyReversed) {
        return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
      }
      const failureReason = String(obj.failure_message ?? `Stripe ${eventType} — returned to available balance`);
      return {
        verified: true,
        event: { eventId, provider, eventType, action: "fail_unlock", payoutItemId, externalTransferId, failureReason },
      };
    }
    return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
  }

  if (provider === "wise") {
    const data = (json.data ?? {}) as Record<string, unknown>;
    const resource = (data.resource ?? {}) as Record<string, unknown>;
    const state = String(data.current_state ?? json.current_state ?? "");
    const wiseId = resource.id ?? data.transfer_id ?? json.transferId;
    const externalTransferId = wiseId ? `wise_${wiseId}` : null;
    const payoutItemId = resource.payout_item_id
      ? String(resource.payout_item_id)
      : data.payout_item_id
        ? String(data.payout_item_id)
        : json.payoutItemId
          ? String(json.payoutItemId)
          : null;
    const eventId =
      opts.headers.get("X-Delivery-Id") ??
      String(json.event_id ?? (wiseId ? `wise_${wiseId}_${state}` : `wise_${bodyDigestId}`));
    const eventType = String(json.event_type ?? `transfers#${state || "update"}`);

    if (state === "outgoing_payment_sent" || state === "funds_converted_completed") {
      return {
        verified: true,
        event: { eventId, provider, eventType, action: "settle", payoutItemId, externalTransferId },
      };
    }
    if (state === "bounced_back" || state === "cancelled" || state === "funds_refunded") {
      return {
        verified: true,
        event: {
          eventId,
          provider,
          eventType,
          action: "fail_unlock",
          payoutItemId,
          externalTransferId,
          failureReason: `Wise transfer ${state.replace(/_/g, " ")} — unlocked to partner balance`,
        },
      };
    }
    return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
  }

  if (provider === "paypal") {
    const eventId = String(json.id ?? `pp_${bodyDigestId}`);
    const eventType = String(json.event_type ?? "unknown");
    const resource = (json.resource ?? {}) as Record<string, unknown>;
    const itemObj = (resource.payout_item ?? resource) as Record<string, unknown>;
    const payoutItemId = itemObj.sender_item_id ? String(itemObj.sender_item_id) : null;
    const externalTransferId = resource.payout_batch_id
      ? `pp_${resource.payout_batch_id}`
      : resource.payout_item_id
        ? `pp_${resource.payout_item_id}`
        : null;

    if (eventType === "PAYMENT.PAYOUTS-ITEM.SUCCEEDED") {
      return {
        verified: true,
        event: { eventId, provider, eventType, action: "settle", payoutItemId, externalTransferId },
      };
    }
    if (
      eventType === "PAYMENT.PAYOUTS-ITEM.FAILED" ||
      eventType === "PAYMENT.PAYOUTS-ITEM.RETURNED" ||
      // NOTE: `UNCLAIMED` is deliberately absent. An unclaimed PayPal payout stays claimable for 30
      // days; unlocking here would pay again next cycle while the first payout can still be claimed.
      // PayPal sends `RETURNED` when the claim window actually lapses.
      eventType === "PAYMENT.PAYOUTS-ITEM.BLOCKED" ||
      eventType === "PAYMENT.PAYOUTS-ITEM.REFUNDED" ||
      eventType === "PAYMENT.PAYOUTS-ITEM.CANCELED"
    ) {
      const errors = (resource.errors ?? {}) as Record<string, unknown>;
      return {
        verified: true,
        event: {
          eventId,
          provider,
          eventType,
          action: "fail_unlock",
          payoutItemId,
          externalTransferId,
          failureReason: String(errors.message ?? `PayPal payout ${eventType.split(".").pop()?.toLowerCase()} — unlocked to balance`),
        },
      };
    }
    return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
  }

  // Generic / USDC Stablecoin webhook
  const eventId = String(json.id ?? json.eventId ?? `usdc_${bodyDigestId}`);
  const eventType = String(json.type ?? json.eventType ?? "transfer.update");
  const meta = ((json.metadata ?? json.data) ?? {}) as Record<string, unknown>;
  const payoutItemId = String(json.payoutItemId ?? meta.payoutItemId ?? "") || null;
  const externalTransferId = String(json.txHash ?? json.externalTransferId ?? meta.txHash ?? "") || null;
  if (eventType === "transfer.complete" || eventType === "payment.confirmed" || eventType === "payout.settled") {
    return {
      verified: true,
      event: { eventId, provider, eventType, action: "settle", payoutItemId, externalTransferId },
    };
  }
  if (eventType === "transfer.failed" || eventType === "payment.failed" || eventType === "payout.failed") {
    return {
      verified: true,
      event: {
        eventId,
        provider,
        eventType,
        action: "fail_unlock",
        payoutItemId,
        externalTransferId,
        failureReason: String(json.failureReason ?? "Provider reported transfer failure — unlocked to balance"),
      },
    };
  }
  return { verified: true, event: { eventId, provider, eventType, action: "ignore" } };
}

// =========================================================================
// 5b. EFFECTIVE PAYOUT SETTINGS (one resolver for console, portal, cron and executor)
// =========================================================================

export type PayoutExecutionMode = "cloud_auto_payout" | "self_managed_api" | "manual_export";
export type PayoutScheduleFrequency = "manual" | "weekly" | "monthly_1st" | "instant_on_request";

/**
 * What applies while a program has no saved payout setup. Every surface (console settings page,
 * partner portal, scheduled batch run and the payout executor) reads these through
 * `resolveEffectivePayoutSettings`, so they can never disagree. Nothing runs on a schedule until
 * the merchant picks one; a verified tax form is required by default.
 */
export const DEFAULT_PAYOUT_SETTINGS = {
  scheduleFrequency: "manual" as PayoutScheduleFrequency,
  requireVerifiedTaxForm: true,
  minPayoutMinor: 5000,
} as const;

export interface EffectivePayoutSettings {
  /** True when the merchant saved a payout setup for this program. */
  saved: boolean;
  executionMode: PayoutExecutionMode;
  scheduleFrequency: PayoutScheduleFrequency;
  /** Day of the month monthly payouts run (1-28). */
  scheduleDayOfMonth: number;
  requireVerifiedTaxForm: boolean;
  minPayoutMinor: number;
}

export async function resolveEffectivePayoutSettings(
  db: D1Database,
  orgId: string,
  programId: string,
  opts: { defaultExecutionMode?: PayoutExecutionMode; programMinPayoutMinor?: number | null } = {},
): Promise<EffectivePayoutSettings> {
  const cfg = await db
    .prepare(
      "SELECT execution_mode, schedule_frequency, schedule_day_of_month, require_verified_tax_form, auto_settle_threshold_minor FROM payout_rail_configs WHERE program_id = ? AND org_id = ?",
    )
    .bind(programId, orgId)
    .first<{
      execution_mode: string | null;
      schedule_frequency: string | null;
      schedule_day_of_month?: number | null;
      require_verified_tax_form: number | null;
      auto_settle_threshold_minor: number | null;
    }>()
    .catch(() => null);
  let programMin = opts.programMinPayoutMinor;
  if (programMin === undefined) {
    const prog = await db
      .prepare("SELECT min_payout_minor FROM programs WHERE id = ? AND org_id = ?")
      .bind(programId, orgId)
      .first<{ min_payout_minor: number | null }>()
      .catch(() => null);
    programMin = prog?.min_payout_minor ?? null;
  }
  const modes: PayoutExecutionMode[] = ["cloud_auto_payout", "self_managed_api", "manual_export"];
  const schedules: PayoutScheduleFrequency[] = ["manual", "weekly", "monthly_1st", "instant_on_request"];
  const savedMode = modes.find((m) => m === cfg?.execution_mode);
  const savedSchedule = schedules.find((f) => f === cfg?.schedule_frequency);
  return {
    saved: Boolean(cfg),
    executionMode: savedMode ?? opts.defaultExecutionMode ?? "manual_export",
    scheduleFrequency: savedSchedule ?? DEFAULT_PAYOUT_SETTINGS.scheduleFrequency,
    scheduleDayOfMonth:
      typeof cfg?.schedule_day_of_month === "number" && cfg.schedule_day_of_month >= 1 && cfg.schedule_day_of_month <= 28
        ? cfg.schedule_day_of_month
        : 1,
    requireVerifiedTaxForm:
      cfg && cfg.require_verified_tax_form != null ? cfg.require_verified_tax_form === 1 : DEFAULT_PAYOUT_SETTINGS.requireVerifiedTaxForm,
    minPayoutMinor: Math.max(0, cfg?.auto_settle_threshold_minor ?? programMin ?? DEFAULT_PAYOUT_SETTINGS.minPayoutMinor),
  };
}

// =========================================================================
// 5c. PARTNER-FACING PAYOUT FAILURE WORDING
// =========================================================================

const RAIL_DISPLAY_NAMES: Record<string, string> = {
  stripe_connect: "Stripe",
  stripe_customer_credit: "account credit",
  wise: "Wise",
  paypal: "PayPal",
  crypto_usdc: "USDC",
  ach: "bank transfer (ACH)",
  wire: "bank wire",
  manual: "manual payment",
};

/** Plain display name for a payout method (never the internal rail id). */
export function payoutMethodDisplayName(rail: string | null | undefined): string {
  if (!rail) return "your payout method";
  return RAIL_DISPLAY_NAMES[rail] ?? rail.replace(/_/g, " ");
}

/**
 * Turns an internal payout failure reason (provider status codes, "funds unlocked to payable", ...)
 * into one plain sentence a partner can act on. Raw provider text never reaches partners.
 */
export function partnerFacingPayoutFailure(raw: string | null | undefined, rail?: string | null): string | null {
  if (!raw || !raw.trim()) return null;
  const r = raw.toLowerCase();
  const inferredRail =
    rail ??
    (r.includes("wise")
      ? "wise"
      : r.includes("paypal")
        ? "paypal"
        : r.includes("usdc")
          ? "crypto_usdc"
          : r.includes("stripe customer") || r.includes("customer id")
            ? "stripe_customer_credit"
            : r.includes("stripe")
              ? "stripe_connect"
              : null);
  const method = inferredRail ? payoutMethodDisplayName(inferredRail) : "this payout method";
  const back = "Your money is back in your available balance";
  if (r.includes("expired")) {
    return "Your tax form has expired. Submit a new one in the portal — your money is waiting in your available balance.";
  }
  if (r.includes("tax form") || r.includes("w-9") || r.includes("w-8") || r.includes("dac7")) {
    return "The brand needs a verified tax form before paying you. Submit it in the portal — your money is waiting in your available balance.";
  }
  if (r.includes("only available for usd balances")) {
    return `USDC payouts only work for earnings in US dollars. ${back} — choose another payout method.`;
  }
  if (r.includes("wallet address")) {
    return `Your USDC wallet address doesn't look right. ${back} — check the address in your payout settings.`;
  }
  if (r.includes("express account") || r.includes("acct_") || r.includes("onboarding") || r.includes("payouts_enabled")) {
    return `Your Stripe account isn't ready to receive payouts yet. ${back} — finish Stripe setup or choose another payout method.`;
  }
  if (r.includes("customer id")) {
    return `Your account-credit details are missing. ${back} — choose another payout method or contact the brand.`;
  }
  if (
    r.includes("unconfigured") ||
    r.includes("not configured") ||
    r.includes("oauth") ||
    r.includes("credential") ||
    r.includes("api token") ||
    r.includes("api key") ||
    r.includes("unsafe") ||
    r.includes("redirect")
  ) {
    return `The brand can't pay by ${method} right now. ${back} — choose another payout method or contact the brand.`;
  }
  if (r.includes("top up") || r.includes("awaiting funding") || r.includes("funding")) {
    return "The brand is still funding this payout. It will be sent as soon as the money arrives.";
  }
  if (r.includes("held locked") || r.includes("pending") || r.includes("timeout") || r.includes("reconcil") || r.includes("awaiting")) {
    return `Your payout is being processed. We're waiting for ${method} to confirm it.`;
  }
  if (r.includes("bank") || r.includes("bounce") || r.includes("returned") || r.includes("rejected") || r.includes("refused") || r.includes("cancel")) {
    return `${method === "this payout method" ? "Your payout account" : method} didn't accept the payment. ${back} — check your payout details or choose another method.`;
  }
  return `Your payout couldn't be completed. ${back} — check your payout details or contact the brand.`;
}

// =========================================================================
// 6. MERCHANT BYOK DIRECT PAYOUT ENGINE (Shared by Self-Hosted & Cloud BYOK)
// =========================================================================

export async function executeMerchantByokBatch(opts: {
  db: D1Database;
  signingSecret: string;
  orgId: string;
  programId: string;
  batchId: string;
  items: PayoutDispatchItem[];
  stripeApiBase?: string;
  wiseApiBase?: string;
  paypalApiBase?: string;
  fetchImpl?: typeof fetch;
  /** The batch's effective setting (from `resolveEffectivePayoutSettings`); wins over the saved row. */
  requireVerifiedTaxForm?: boolean;
  /** The batch's environment from the caller; "test" (here or on the stored batch) never reaches a provider. */
  envMode?: "live" | "test";
  /**
   * The brand's Stripe App credential (OpenFiliate Cloud), resolved for this batch's environment.
   * When `active`, its OAuth token pays Stripe items and the pasted restricted key is not used; otherwise
   * the restricted key is the fallback. Without either, Stripe items fail with the next step to take.
   */
  stripeApp?: StripeAppPayoutCredential | null;
}): Promise<{
  executionMode: "manual_export" | "self_managed_api";
  exportCsv: string;
  results: PayoutDispatchResult[];
}> {
  const cfg = await opts.db
    .prepare("SELECT * FROM payout_rail_configs WHERE program_id = ? AND org_id = ?")
    .bind(opts.programId, opts.orgId)
    .first<{
      execution_mode: "cloud_auto_payout" | "self_managed_api" | "manual_export";
      require_verified_tax_form: number;
      stripe_secret_key_enc: string | null;
      wise_api_token_enc: string | null;
      wise_profile_id: string | null;
      paypal_client_id: string | null;
      paypal_client_secret_enc: string | null;
      paypal_sandbox: number;
    }>()
    .catch(() => null);

  const whCfg = await opts.db
    .prepare("SELECT usdc_api_key_enc, usdc_network, usdc_api_base FROM payout_provider_webhooks WHERE program_id = ? AND org_id = ?")
    .bind(opts.programId, opts.orgId)
    .first<{ usdc_api_key_enc: string | null; usdc_network: string; usdc_api_base: string | null }>()
    .catch(() => null);

  const credScope = (purpose: string) => ({ orgId: opts.orgId, purpose });
  // Stripe credential order: the brand's Stripe App token (granted, same mode) → the pasted restricted
  // key → none. With the app active the pasted key is never decrypted, so it can't be sent.
  const stripeAppToken =
    opts.stripeApp?.status === "active" && opts.stripeApp.accessToken && !(opts.stripeApp.livemode === false && opts.envMode !== "test")
      ? opts.stripeApp.accessToken
      : null;
  const pastedStripeKey = stripeAppToken
    ? null
    : await decryptField(cfg?.stripe_secret_key_enc, opts.signingSecret, credScope("payout_rail_configs.stripe_secret_key_enc"));
  const stripeSecretKey = stripeAppToken ?? pastedStripeKey;
  const stripeCredentialType: "stripe_app_oauth" | "restricted_key" | null = stripeAppToken ? "stripe_app_oauth" : pastedStripeKey ? "restricted_key" : null;
  // The app is installed but can't be used right now (permissions, mode, refresh) and there is no key
  // to fall back to: Stripe items fail with the next step instead of waiting as "sent" forever.
  const stripeAppBlockedReason =
    !stripeSecretKey && opts.stripeApp && opts.stripeApp.status !== "active" && opts.stripeApp.status !== "not_installed"
      ? `Payout not sent: ${opts.stripeApp.message ?? "the OpenFiliate Stripe App can't pay partners yet"} Or save a Stripe restricted key in payout settings. Funds returned to available balance.`
      : null;
  const wiseApiToken = await decryptField(cfg?.wise_api_token_enc, opts.signingSecret, credScope("payout_rail_configs.wise_api_token_enc"));
  const paypalClientSecret = await decryptField(cfg?.paypal_client_secret_enc, opts.signingSecret, credScope("payout_rail_configs.paypal_client_secret_enc"));
  const usdcApiKey = await decryptField(whCfg?.usdc_api_key_enc, opts.signingSecret, credScope("payout_provider_webhooks.usdc_api_key_enc"));

  const isManualOnly = !cfg || cfg.execution_mode === "manual_export";
  // A test-mode batch never reaches a payout provider: the saved Stripe/Wise/PayPal/USDC credentials are
  // the program's real ones, and a test partner may have entered a real payout address.
  // Fails closed: if the batch's environment can't be read, nothing is sent to a provider.
  let batchEnvLookupFailed = false;
  const batchEnv = await opts.db
    .prepare("SELECT env_mode FROM payout_batches WHERE id = ? AND org_id = ?")
    .bind(opts.batchId, opts.orgId)
    .first<{ env_mode: string | null }>()
    .catch(() => {
      batchEnvLookupFailed = true;
      return null;
    });
  const isTestBatch = opts.envMode === "test" || batchEnv?.env_mode === "test";
  // A Stripe credential that can only ever move test money: the Stripe App's test-mode install token
  // or a pasted test-mode key. A test batch pays Stripe Connect partners with it for real (Stripe test
  // transfers), so a brand (or a Stripe app reviewer) sees the whole flow. Every other credential is a
  // real one, and test batches keep settling as marked simulations.
  // Only when the stored batch itself is a test batch: a caller and a stored batch that disagree stay
  // a simulation.
  const stripeCredentialIsTestOnly =
    batchEnv?.env_mode === "test" &&
    opts.envMode !== "live" &&
    ((stripeAppToken !== null && opts.stripeApp?.livemode === false) || /^(sk|rk)_test_/.test(pastedStripeKey ?? ""));
  // One audit entry per live batch that uses the merchant's saved payout credentials (names only,
  // never values); the id is derived from the batch so a retried run records it once.
  const decryptedCredentialNames = [
    pastedStripeKey ? "stripe_secret_key" : null,
    wiseApiToken ? "wise_api_token" : null,
    paypalClientSecret ? "paypal_client_secret" : null,
    usdcApiKey ? "usdc_api_key" : null,
  ].filter((n): n is string => n !== null);
  if (!isManualOnly && !isTestBatch && !batchEnvLookupFailed && decryptedCredentialNames.length > 0) {
    await opts.db
      .prepare(
        `INSERT OR IGNORE INTO audit_logs (id, org_id, actor_type, actor_id, action, target_type, target_id, diff_json, created_at)
         VALUES (?, ?, 'system_workflow', 'payout_executor', 'payout_credentials.decrypted', 'payout_batch', ?, ?, ?)`,
      )
      .bind(
        `aud_pcd_${(await sha256Hex(`${opts.orgId}:${opts.batchId}`)).slice(0, 24)}`,
        opts.orgId,
        opts.batchId,
        JSON.stringify({ programId: opts.programId, credentials: decryptedCredentialNames }),
        Date.now(),
      )
      .run()
      .catch(() => {});
  }
  /** Records which Stripe credential this live batch paid with (the type, never the value), once per batch. */
  const auditStripeCredentialUsed = async () => {
    if (!stripeCredentialType) return;
    await opts.db
      .prepare(
        `INSERT OR IGNORE INTO audit_logs (id, org_id, actor_type, actor_id, action, target_type, target_id, diff_json, created_at)
         VALUES (?, ?, 'system_workflow', 'payout_executor', 'payout_credentials.used', 'payout_batch', ?, ?, ?)`,
      )
      .bind(
        `aud_pcu_${(await sha256Hex(`${opts.orgId}:${opts.batchId}:stripe`)).slice(0, 24)}`,
        opts.orgId,
        opts.batchId,
        JSON.stringify({ programId: opts.programId, provider: "stripe", credentialType: stripeCredentialType }),
        Date.now(),
      )
      .run()
      .catch(() => {});
  };
  let stripeCredentialUsed = false;
  const requireTax =
    opts.requireVerifiedTaxForm ?? (cfg ? cfg.require_verified_tax_form === 1 : DEFAULT_PAYOUT_SETTINGS.requireVerifiedTaxForm);
  const now = Date.now();

  // Pre-fetch affiliate payout profiles, tax profiles, and current-year non-TPSO 1099-NEC YTD totals in bulk chunks
  const uniqueAffIds = [...new Set(opts.items.map((it) => it.affiliateId).filter(Boolean))];
  const affById = new Map<
    string,
    {
      payout_method_type: string | null;
      payout_details_encrypted: string | null;
      email: string;
      application_answers_json?: string | null;
    }
  >();
  const taxByAffId = new Map<
    string,
    {
      status: string;
      expires_at: number | null;
      backup_withholding_bps?: number;
      country_code?: string | null;
      tax_form_type?: string | null;
    }
  >();
  const ytdNonTpsoUsdByAffId = new Map<string, number>();
  const curTaxYear = taxYearOf(Date.now());
  const { startMs: yearStartMs, endMs: yearEndMs } = taxYearBoundsMs(curTaxYear);
  const us1099NecThresholdUsdMinor = getFederal1099NecThresholdUsdMinor(curTaxYear);
  const TPSO_1099K_RAILS = new Set<string>(["stripe_connect", "paypal", "stripe_customer_credit"]);

  for (let i = 0; i < uniqueAffIds.length; i += 80) {
    const idChunk = uniqueAffIds.slice(i, i + 80);
    const placeholders = idChunk.map(() => "?").join(", ");
    const affRows = await opts.db
      .prepare(
        `SELECT id, payout_method_type, payout_details_encrypted, email, application_answers_json
         FROM affiliates WHERE org_id = ? AND id IN (${placeholders})`,
      )
      .bind(opts.orgId, ...idChunk)
      .all<{
        id: string;
        payout_method_type: string | null;
        payout_details_encrypted: string | null;
        email: string;
        application_answers_json?: string | null;
      }>()
      .catch(() => ({ results: [] }));
    for (const r of affRows.results ?? []) affById.set(r.id, r);

    const taxRows = await opts.db
      .prepare(
        `SELECT affiliate_id, status, expires_at, backup_withholding_bps, country_code, tax_form_type
         FROM affiliate_tax_profiles WHERE org_id = ? AND affiliate_id IN (${placeholders})`,
      )
      .bind(opts.orgId, ...idChunk)
      .all<{
        affiliate_id: string;
        status: string;
        expires_at: number | null;
        backup_withholding_bps?: number;
        country_code?: string | null;
        tax_form_type?: string | null;
      }>()
      .catch(() => ({ results: [] }));
    for (const t of taxRows.results ?? []) taxByAffId.set(t.affiliate_id, t);

    if (requireTax) {
      const ytdRows = await opts.db
        .prepare(
          `SELECT pi.affiliate_id, pi.currency, pi.amount_minor
           FROM payout_items pi
           JOIN payout_batches pb ON pb.id = pi.batch_id
           WHERE pi.org_id = ?
             AND pi.affiliate_id IN (${placeholders})
             AND pi.status IN ('settled', 'sent')
             AND COALESCE(pb.env_mode, 'live') = 'live'
             AND pi.payout_rail NOT IN ('stripe_connect', 'paypal', 'stripe_customer_credit')
             AND COALESCE(pi.settled_at, pi.created_at) >= ?
             AND COALESCE(pi.settled_at, pi.created_at) < ?`,
        )
        .bind(opts.orgId, ...idChunk, yearStartMs, yearEndMs)
        .all<{ affiliate_id: string; currency: string; amount_minor: number }>()
        .catch(() => ({ results: [] }));
      for (const yr of ytdRows.results ?? []) {
        const ccy = (yr.currency || "USD").trim().toUpperCase();
        const usdMinor =
          ccy === "USD"
            ? yr.amount_minor
            : convertCurrencyMinor(yr.amount_minor, ccy, "USD", resolveFxRateMicros(ccy, "USD"));
        ytdNonTpsoUsdByAffId.set(yr.affiliate_id, (ytdNonTpsoUsdByAffId.get(yr.affiliate_id) ?? 0) + usdMinor);
      }
    }
  }

  const results: PayoutDispatchResult[] = [];
  const netMinorByItemId = new Map<string, number>();
  const batchNonTpsoUsdByAffId = new Map<string, number>();
  const pendingPayPalEntries: Array<{ item: PayoutDispatchItem; receiverEmail: string; taxWithheldMinor: number }> = [];

  // Money that already left is never sent again, whoever asks: providers forget their idempotency keys
  // after a day or so. An unreadable state stops the batch before anything is sent.
  type StoredItemState = { id: string; status: string; external_transfer_id: string | null; tax_withheld_minor: number | null };
  const alreadyOut = new Map<string, StoredItemState>();
  const storedItemIds = new Set<string>();
  for (let i = 0; i < opts.items.length; i += 80) {
    const ids = opts.items.slice(i, i + 80).map((it) => it.payoutItemId);
    const prior = await opts.db
      .prepare(
        `SELECT id, status, external_transfer_id, tax_withheld_minor FROM payout_items
         WHERE org_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
      )
      .bind(opts.orgId, ...ids)
      .all<StoredItemState>();
    for (const p of prior.results ?? []) {
      storedItemIds.add(p.id);
      if (p.status === "sent" || p.status === "settled") alreadyOut.set(p.id, p);
    }
  }

  /**
   * Marks a stored item `sent` just before its provider call, so a crash after the money left can never
   * leave it looking unpaid. Returns null when the call may go ahead, else the outcome to report.
   */
  const claimForSend = async (itemId: string): Promise<PayoutDispatchResult | null> => {
    if (!storedItemIds.has(itemId)) return null;
    let claimed = 0;
    try {
      const res = await opts.db
        .prepare("UPDATE payout_items SET status = 'sent' WHERE id = ? AND org_id = ? AND status = 'locked'")
        .bind(itemId, opts.orgId)
        .run();
      claimed = res.meta?.changes ?? 0;
    } catch {
      // The write may still have landed; the read below decides. Nothing has been sent at this point.
    }
    if (claimed > 0) return null;
    const cur = await opts.db
      .prepare("SELECT id, status, external_transfer_id, tax_withheld_minor FROM payout_items WHERE id = ? AND org_id = ?")
      .bind(itemId, opts.orgId)
      .first<StoredItemState>()
      .catch(() => undefined);
    if (cur && cur.status !== "sent" && cur.status !== "settled") {
      return { payoutItemId: itemId, status: "failed_unlocked", failureReason: "Payout not sent: it was changed while this run was in progress — funds returned to available balance" };
    }
    // Sent by another run, or unreadable: never send and never release.
    return {
      payoutItemId: itemId,
      status: cur?.status === "settled" ? "settled" : "sent",
      ...(cur?.external_transfer_id ? { externalTransferId: cur.external_transfer_id } : {}),
      ...(cur?.tax_withheld_minor ? { taxWithheldMinor: cur.tax_withheld_minor } : {}),
    };
  };
  /** Writes a provider's answer to the item at once: outcomes held only in memory are lost when a later step fails. */
  const saveOutcome = async (r: PayoutDispatchResult): Promise<void> => {
    if (!storedItemIds.has(r.payoutItemId)) return;
    const moneyMayHaveMoved = r.status === "sent" || r.status === "settled";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        await opts.db
          .prepare(
            `UPDATE payout_items
             SET status = CASE WHEN ? = 1 THEN 'sent' ELSE 'locked' END,
                 external_transfer_id = COALESCE(?, external_transfer_id),
                 failure_reason = COALESCE(?, failure_reason),
                 tax_withheld_minor = CASE WHEN ? = 1 THEN ? ELSE tax_withheld_minor END
             WHERE id = ? AND org_id = ? AND status = 'sent'`,
          )
          .bind(
            moneyMayHaveMoved ? 1 : 0,
            r.externalTransferId ?? null,
            r.failureReason ?? null,
            moneyMayHaveMoved ? 1 : 0,
            Math.max(0, Math.round(r.taxWithheldMinor ?? 0)),
            r.payoutItemId,
            opts.orgId,
          )
          .run();
        return;
      } catch (err) {
        if (attempt === 1) {
          console.error(JSON.stringify({ message: "payout_outcome_not_saved", payoutItemId: r.payoutItemId, status: r.status, error: err instanceof Error ? err.message : "error" }));
        }
      }
    }
  };

  for (const item of opts.items) {
    const prior = alreadyOut.get(item.payoutItemId);
    if (prior) {
      netMinorByItemId.set(item.payoutItemId, Math.max(0, item.amountMinor - (prior.tax_withheld_minor ?? 0)));
      results.push({
        payoutItemId: item.payoutItemId,
        status: prior.status === "settled" ? "settled" : "sent",
        ...(prior.external_transfer_id ? { externalTransferId: prior.external_transfer_id } : {}),
        ...(prior.tax_withheld_minor ? { taxWithheldMinor: prior.tax_withheld_minor } : {}),
      });
      continue;
    }
    const aff = affById.get(item.affiliateId) ?? null;
    const tax = taxByAffId.get(item.affiliateId) ?? null;
    const decryptedAffDest = aff?.payout_details_encrypted
      ? await decryptField(aff.payout_details_encrypted, opts.signingSecret, { orgId: opts.orgId, purpose: "affiliates.payout_details_encrypted" })
      : null;
    const effectiveRail =
      decryptedAffDest?.toLowerCase().startsWith("stripe_credit:")
        ? "stripe_customer_credit"
        : item.payoutRail || aff?.payout_method_type || "stripe_connect";

    if (requireTax) {
      if (tax && tax.status === "verified" && tax.expires_at != null && tax.expires_at < now) {
        netMinorByItemId.set(item.payoutItemId, item.amountMinor);
        results.push({
          payoutItemId: item.payoutItemId,
          status: "held_missing_tax",
          failureReason: "W-8BEN / tax form expired — partner must re-certify before payout",
        });
        continue;
      }
      if (!tax || tax.status !== "verified") {
        let affCountry = (tax?.country_code ?? "").trim().toUpperCase();
        if (!affCountry && typeof aff?.application_answers_json === "string" && aff.application_answers_json.trim()) {
          try {
            const parsedAns = JSON.parse(aff.application_answers_json) as Record<string, unknown>;
            const candidateCtry = parsedAns.country_code ?? parsedAns.countryCode ?? parsedAns.country;
            if (typeof candidateCtry === "string" && candidateCtry.trim()) {
              affCountry = candidateCtry.trim().toUpperCase();
            }
          } catch {
            // ignore malformed JSON
          }
        }
        const itemCcy = (item.currency || "USD").trim().toUpperCase();
        const itemUsdMinor =
          itemCcy === "USD"
            ? item.amountMinor
            : convertCurrencyMinor(item.amountMinor, itemCcy, "USD", resolveFxRateMicros(itemCcy, "USD"));
        const isTpsoRail = TPSO_1099K_RAILS.has(effectiveRail);
        const priorNecUsd =
          (ytdNonTpsoUsdByAffId.get(item.affiliateId) ?? 0) + (batchNonTpsoUsdByAffId.get(item.affiliateId) ?? 0);
        const projectedNecUsd = priorNecUsd + itemUsdMinor;
        const isUsExemptBelowThreshold =
          affCountry === "US" &&
          tax?.status !== "rejected" &&
          projectedNecUsd < us1099NecThresholdUsdMinor;

        if (!isUsExemptBelowThreshold) {
          netMinorByItemId.set(item.payoutItemId, item.amountMinor);
          results.push({
            payoutItemId: item.payoutItemId,
            status: "held_missing_tax",
            failureReason: "Missing verified W-9 / W-8BEN / DAC7 tax form — funds returned to available balance",
          });
          continue;
        }
        if (!isTpsoRail) {
          batchNonTpsoUsdByAffId.set(
            item.affiliateId,
            (batchNonTpsoUsdByAffId.get(item.affiliateId) ?? 0) + itemUsdMinor,
          );
        }
      }
    }

    const trimmedRecipient = item.recipientEmail.trim();
    const isExplicitBounceTest =
      item.payoutRail === "wire_bounce_test" ||
      /^bounce@(?:creator-|.*\.(?:test|invalid|example|localhost)$)/i.test(trimmedRecipient);
    if (isExplicitBounceTest) {
      netMinorByItemId.set(item.payoutItemId, item.amountMinor);
      results.push({
        payoutItemId: item.payoutItemId,
        status: "failed_unlocked",
        failureReason: "Destination bank rejected transfer — funds returned to available balance",
      });
      continue;
    }

    // Apply IRS 24% B-Notice Backup Withholding (or configured `backup_withholding_bps`) before external disbursement
    const withholdingBps = Math.max(0, Math.min(10_000, Math.round(tax?.backup_withholding_bps ?? 0)));
    const taxWithheldMinor = withholdingBps > 0 ? mulBps(item.amountMinor, withholdingBps) : 0;
    const netDisburseItem: PayoutDispatchItem =
      taxWithheldMinor > 0
        ? { ...item, amountMinor: Math.max(0, item.amountMinor - taxWithheldMinor) }
        : item;
    netMinorByItemId.set(item.payoutItemId, netDisburseItem.amountMinor);

    if (isManualOnly) {
      results.push({ payoutItemId: item.payoutItemId, status: "sent", taxWithheldMinor });
      continue;
    }

    if (isTestBatch && !(effectiveRail === "stripe_connect" && stripeCredentialIsTestOnly && !batchEnvLookupFailed)) {
      results.push({
        payoutItemId: item.payoutItemId,
        status: "settled",
        externalTransferId: `test_simulated_${item.payoutItemId}`,
        taxWithheldMinor,
      });
      continue;
    }

    if (batchEnvLookupFailed) {
      netMinorByItemId.set(item.payoutItemId, item.amountMinor);
      results.push({
        payoutItemId: item.payoutItemId,
        status: "failed_unlocked",
        failureReason: "Payout not sent: could not confirm whether this run is live or test — funds returned to available balance",
      });
      continue;
    }

    if (netDisburseItem.amountMinor <= 0) {
      results.push({
        payoutItemId: item.payoutItemId,
        status: "settled",
        externalTransferId: `withheld_100pct_${item.payoutItemId}`,
        taxWithheldMinor,
      });
      continue;
    }

    const rail = effectiveRail;
    const cleanAffDest = decryptedAffDest ? decryptedAffDest.replace(/^(usdc|ach|stripe_credit):/i, "") : null;
    const dest = item.destinationAccount ?? cleanAffDest ?? item.recipientEmail;

    let itemResult: PayoutDispatchResult;
    const callsProvider =
      (stripeSecretKey &&
        (rail === "stripe_connect" || rail === "stripe_customer_credit" || decryptedAffDest?.toLowerCase().startsWith("stripe_credit:"))) ||
      (rail === "wise" && wiseApiToken) ||
      (rail === "paypal" && cfg?.paypal_client_id && paypalClientSecret) ||
      (rail === "crypto_usdc" && usdcApiKey && whCfg?.usdc_api_base);
    if (callsProvider) {
      const notClaimed = await claimForSend(item.payoutItemId);
      if (notClaimed) {
        results.push(notClaimed);
        continue;
      }
    }
    if ((rail === "stripe_customer_credit" || decryptedAffDest?.toLowerCase().startsWith("stripe_credit:")) && stripeSecretKey) {
      stripeCredentialUsed = true;
      itemResult = await executeStripeCustomerCreditItem({
        secretKey: stripeSecretKey,
        apiBase: opts.stripeApiBase,
        orgId: opts.orgId,
        batchId: opts.batchId,
        item: netDisburseItem,
        stripeCustomerId: dest,
        fetchImpl: opts.fetchImpl,
      });
    } else if ((rail === "stripe_connect" || rail === "stripe_customer_credit") && stripeAppBlockedReason) {
      netMinorByItemId.set(item.payoutItemId, item.amountMinor);
      results.push({ payoutItemId: item.payoutItemId, status: "failed_unlocked", failureReason: stripeAppBlockedReason });
      continue;
    } else if (rail === "stripe_connect" && stripeSecretKey) {
      stripeCredentialUsed = true;
      itemResult = await executeStripeConnectPayoutItem({
        secretKey: stripeSecretKey,
        apiBase: opts.stripeApiBase,
        orgId: opts.orgId,
        batchId: opts.batchId,
        item: netDisburseItem,
        destinationAccount: dest,
        fetchImpl: opts.fetchImpl,
      });
    } else if (rail === "wise" && wiseApiToken) {
      itemResult = await executeWisePayoutItem({
        apiToken: wiseApiToken,
        profileId: cfg?.wise_profile_id,
        apiBase: opts.wiseApiBase,
        batchId: opts.batchId,
        item: netDisburseItem,
        recipientAccountOrEmail: dest,
        fetchImpl: opts.fetchImpl,
      });
    } else if (rail === "paypal" && cfg?.paypal_client_id && paypalClientSecret) {
      pendingPayPalEntries.push({
        item: netDisburseItem,
        receiverEmail: dest.includes("@") ? dest : item.recipientEmail,
        taxWithheldMinor,
      });
      continue;
    } else if (rail === "crypto_usdc") {
      itemResult = await executeUsdcPayoutItem({
        apiKey: usdcApiKey,
        network: whCfg?.usdc_network ?? "base",
        apiBase: whCfg?.usdc_api_base,
        batchId: opts.batchId,
        item: netDisburseItem,
        walletAddress: dest,
        fetchImpl: opts.fetchImpl,
      });
    } else {
      // No live API credentials configured for this rail -> queue as 'sent' for CSV export / manual settlement
      itemResult = { payoutItemId: item.payoutItemId, status: "sent" };
    }
    const finalResult = taxWithheldMinor > 0 ? { ...itemResult, taxWithheldMinor } : itemResult;
    if (callsProvider) await saveOutcome(finalResult);
    results.push(finalResult);
  }

  if (stripeCredentialUsed) await auditStripeCredentialUsed();

  if (pendingPayPalEntries.length > 0 && cfg?.paypal_client_id && paypalClientSecret) {
    const ppResults = await executePayPalPayoutBatch({
      clientId: cfg.paypal_client_id,
      clientSecret: paypalClientSecret,
      sandbox: cfg.paypal_sandbox === 1,
      apiBase: opts.paypalApiBase,
      batchId: opts.batchId,
      entries: pendingPayPalEntries,
      fetchImpl: opts.fetchImpl,
    });
    for (const r of ppResults) await saveOutcome(r);
    results.push(...ppResults);
  }

  const safeCsvCell = (raw: string) => escapeCsvCell(raw);

  const csvLines = [
    "payout_item_id,affiliate_id,recipient_email,amount_minor,tax_withheld_minor,currency,rail,status,external_transfer_id,failure_reason",
    ...opts.items.map((item) => {
      const outcome = results.find((r) => r.payoutItemId === item.payoutItemId);
      const netMinor = netMinorByItemId.get(item.payoutItemId) ?? item.amountMinor;
      const withheldMinor = outcome?.taxWithheldMinor ?? 0;
      return [
        safeCsvCell(item.payoutItemId),
        safeCsvCell(item.affiliateId),
        safeCsvCell(item.recipientEmail),
        netMinor,
        withheldMinor,
        safeCsvCell(item.currency),
        safeCsvCell(item.payoutRail),
        safeCsvCell(outcome?.status ?? "sent"),
        safeCsvCell(outcome?.externalTransferId ?? ""),
        safeCsvCell(outcome?.failureReason ?? ""),
      ].join(",");
    }),
  ];

  return {
    executionMode: isManualOnly ? "manual_export" : "self_managed_api",
    exportCsv: csvLines.join("\n") + "\n",
    results,
  };
}

export type ProviderTransferState = "settled" | "failed" | "pending" | "unknown";

/**
 * Asks the payout provider what actually happened to a transfer we marked `sent`, for when the
 * provider's webhook never arrived. Only definitive provider states map to settled/failed;
 * anything ambiguous is `pending` (check again later) or `unknown` (needs a person).
 */
/**
 * A stored reference that is NOT a provider id: written when a provider call's outcome was never
 * received (`pending_<idempotencyKey>`, legacy `tr_pending_…`). A lookup by it means nothing — a
 * 404 must never be read as "the transfer failed", because the money may well have moved.
 */
export function isPendingPayoutReference(ref: string | null | undefined): boolean {
  return Boolean(ref && (ref.startsWith("pending_") || ref.startsWith("tr_pending_")));
}

export async function fetchPayoutTransferState(opts: {
  rail: string;
  externalTransferId: string;
  payoutItemId: string;
  /** The payout batch (Stripe `transfer_group`), used to find a transfer whose response was lost. */
  batchId?: string | null;
  stripeApiBase?: string;
  stripeSecretKey?: string | null;
  wiseApiToken?: string | null;
  wiseApiBase?: string;
  paypalClientId?: string | null;
  paypalClientSecret?: string | null;
  paypalSandbox?: boolean;
  paypalApiBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  state: ProviderTransferState;
  detail: string;
  /** The real provider id, when it was found by searching (the stored reference was a placeholder). */
  externalTransferId?: string;
  /** True when the outcome of the original provider call is still unknown: leave it and ask a person. */
  outcomeUnknown?: boolean;
}> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const ext = opts.externalTransferId;
  try {
    if (isPendingPayoutReference(ext)) {
      // Stripe: find the transfer by the metadata we always send (payout_item_id), within the
      // batch's transfer_group. Never decide "failed" from the placeholder itself.
      if (opts.rail === "stripe_connect" && opts.stripeSecretKey && opts.batchId) {
        const base = (opts.stripeApiBase ?? "https://api.stripe.com").replace(/\/$/, "");
        const res = await fetchFn(`${base}/v1/transfers?transfer_group=${encodeURIComponent(opts.batchId)}&limit=100`, {
          headers: { Authorization: `Bearer ${opts.stripeSecretKey}` },
        });
        if (!res.ok) return { state: "pending", detail: `Stripe returned HTTP ${res.status}`, outcomeUnknown: true };
        const list = (await res.json().catch(() => ({}))) as {
          data?: Array<{ id?: string; amount?: number; amount_reversed?: number; reversed?: boolean; metadata?: Record<string, string> }>;
        };
        const found = list.data?.find((t) => t.metadata?.payout_item_id === opts.payoutItemId);
        if (found?.id) {
          if (found.reversed === true || ((found.amount ?? 0) > 0 && (found.amount_reversed ?? 0) >= (found.amount ?? 0))) {
            return { state: "failed", detail: "Transfer was fully reversed", externalTransferId: found.id };
          }
          return { state: "settled", detail: "Transfer found in Stripe", externalTransferId: found.id };
        }
        return { state: "unknown", detail: "No Stripe transfer was found for this payout; its original request never got a reply", outcomeUnknown: true };
      }
      return {
        state: "unknown",
        detail: "The provider never confirmed this payout; check it in the provider's dashboard",
        outcomeUnknown: true,
      };
    }
    if (opts.rail === "stripe_connect" && ext.startsWith("tr_") && opts.stripeSecretKey) {
      const res = await fetchFn(`https://api.stripe.com/v1/transfers/${encodeURIComponent(ext)}`, {
        headers: { Authorization: `Bearer ${opts.stripeSecretKey}` },
      });
      if (res.status === 404) return { state: "failed", detail: "Stripe has no record of this transfer" };
      if (!res.ok) return { state: "pending", detail: `Stripe returned HTTP ${res.status}` };
      const t = (await res.json()) as { amount?: number; amount_reversed?: number; reversed?: boolean };
      // A Connect transfer moves funds when it is created; only a FULL reversal returns them.
      if (t.reversed === true || (t.amount ?? 0) > 0 && (t.amount_reversed ?? 0) >= (t.amount ?? 0)) {
        return { state: "failed", detail: "Transfer was fully reversed" };
      }
      return { state: "settled", detail: "Transfer exists in Stripe" };
    }
    if (opts.rail === "wise" && ext.startsWith("wise_") && opts.wiseApiToken) {
      const base = (opts.wiseApiBase ?? "https://api.wise.com").replace(/\/$/, "");
      const res = await fetchFn(`${base}/v1/transfers/${encodeURIComponent(ext.slice(5))}`, {
        headers: { Authorization: `Bearer ${opts.wiseApiToken}` },
      });
      if (!res.ok) return { state: "pending", detail: `Wise returned HTTP ${res.status}` };
      const t = (await res.json()) as { status?: string };
      const st = (t.status ?? "").toLowerCase();
      if (st === "outgoing_payment_sent") return { state: "settled", detail: "Wise: outgoing payment sent" };
      if (["cancelled", "funds_refunded", "bounced_back", "charged_back"].includes(st)) {
        return { state: "failed", detail: `Wise: ${st}` };
      }
      return { state: "pending", detail: `Wise: ${st || "unknown status"}` };
    }
    if (opts.rail === "paypal" && ext.startsWith("pp_") && opts.paypalClientId && opts.paypalClientSecret) {
      const base = (opts.paypalApiBase ?? (opts.paypalSandbox ? "https://api-m.sandbox.paypal.com" : "https://api-m.paypal.com")).replace(/\/$/, "");
      const tokRes = await fetchFn(`${base}/v1/oauth2/token`, {
        method: "POST",
        headers: {
          Authorization: `Basic ${btoa(`${opts.paypalClientId}:${opts.paypalClientSecret}`)}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: "grant_type=client_credentials",
      });
      if (!tokRes.ok) return { state: "pending", detail: `PayPal auth returned HTTP ${tokRes.status}` };
      const { access_token } = (await tokRes.json()) as { access_token?: string };
      const res = await fetchFn(`${base}/v1/payments/payouts/${encodeURIComponent(ext.slice(3))}`, {
        headers: { Authorization: `Bearer ${access_token ?? ""}` },
      });
      if (!res.ok) return { state: "pending", detail: `PayPal returned HTTP ${res.status}` };
      const batch = (await res.json()) as {
        items?: Array<{ transaction_status?: string; payout_item?: { sender_item_id?: string } }>;
      };
      const item =
        batch.items?.find((i) => i.payout_item?.sender_item_id === opts.payoutItemId) ??
        (batch.items?.length === 1 ? batch.items[0] : undefined);
      const st = (item?.transaction_status ?? "").toUpperCase();
      if (st === "SUCCESS") return { state: "settled", detail: "PayPal: SUCCESS" };
      // UNCLAIMED stays pending: PayPal returns unclaimed funds after 30 days (then RETURNED).
      if (["FAILED", "RETURNED", "BLOCKED", "REFUNDED", "REVERSED", "DENIED"].includes(st)) {
        return { state: "failed", detail: `PayPal: ${st}` };
      }
      return { state: "pending", detail: `PayPal: ${st || "item not found yet"}` };
    }
  } catch (err) {
    return { state: "pending", detail: err instanceof Error ? err.message.slice(0, 200) : "provider lookup failed" };
  }
  return { state: "unknown", detail: "This payout method can't be checked automatically" };
}
