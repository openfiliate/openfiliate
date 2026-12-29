import {
  getCurrencyMinorExponent,
  hmacSha256Hex,
  normalizeCouponCode,
  normalizeProcessorMinorToIsoMinor,
  timingSafeEqualString,
} from "@openfiliate/core";
import type { NormalizedBillingEvent } from "./types.js";

function toSafeStripeRawMinor(raw: unknown): number {
  const n = Number(raw ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

function normalizeStripeMinor(raw: unknown, currency: string): number {
  const safeRaw = toSafeStripeRawMinor(raw);
  const norm = normalizeProcessorMinorToIsoMinor(safeRaw, currency, "stripe");
  return Number.isFinite(norm) ? Math.round(norm) : 0;
}

function getStripeMinorExponent(currency: string): number {
  const upper = currency.trim().toUpperCase();
  // Stripe represents ISK and UGX as 2-decimal integers (100x ISO 0-decimal minor units)
  if (upper === "ISK" || upper === "UGX") return 2;
  return getCurrencyMinorExponent(upper);
}

function extractStripeId(raw: unknown): string | null {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const id = (raw as Record<string, unknown>).id;
    if (typeof id === "string" && id.trim()) return id.trim();
  }
  return null;
}

/** Click id from metadata (`of_click_id` / `_of_clk` / `of_cid`), dropping an `of_` prefix (`of_clk_...`). */
function readStripeClickId(...bags: Array<Record<string, string | undefined>>): string | null {
  for (const bag of bags) {
    for (const k of ["of_click_id", "_of_clk", "of_cid"]) {
      const v = bag[k];
      if (typeof v === "string" && v.trim()) {
        const s = v.trim();
        return s.startsWith("of_clk_") ? s.slice(3) : s;
      }
    }
  }
  return null;
}

/** Partner referral handle from metadata (`of_referral_handle` / `via` / `ref`). */
function readStripeReferralHandle(...bags: Array<Record<string, string | undefined>>): string | null {
  for (const bag of bags) {
    for (const k of ["of_referral_handle", "of_via", "via", "ref"]) {
      const v = bag[k];
      if (typeof v !== "string") continue;
      const s = v.trim().replace(/^@/, "").toLowerCase();
      if (/^[a-z0-9_-]{1,64}$/.test(s)) return s;
    }
  }
  return null;
}

function extractStripeCardFingerprint(dataObj: Record<string, unknown>, metadata: Record<string, string | undefined>): string | null {
  if (metadata.card_fingerprint) return metadata.card_fingerprint;
  const chargeObj = dataObj.charge && typeof dataObj.charge === "object" ? (dataObj.charge as Record<string, unknown>) : dataObj;
  const pmDetails = (chargeObj.payment_method_details ?? {}) as Record<string, unknown>;
  const card = (pmDetails.card ?? {}) as Record<string, unknown>;
  if (typeof card.fingerprint === "string" && card.fingerprint.trim()) return card.fingerprint.trim();
  return null;
}

export function extractStripeSettlementFx(
  dataObj: Record<string, unknown>,
  sourceCurrency: string,
): { fxRateMicros: number; fxTargetCurrency: string } | null {
  const chargeObj =
    dataObj.charge && typeof dataObj.charge === "object" ? (dataObj.charge as Record<string, unknown>) : dataObj;
  const bt =
    chargeObj.balance_transaction && typeof chargeObj.balance_transaction === "object"
      ? (chargeObj.balance_transaction as Record<string, unknown>)
      : null;
  if (!bt) return null;
  const btCurr = typeof bt.currency === "string" ? bt.currency.trim().toUpperCase() : "";
  const rate = typeof bt.exchange_rate === "number" ? bt.exchange_rate : null;
  if (!btCurr || rate === null || !Number.isFinite(rate) || rate <= 0) return null;

  // Stripe's balance_transaction.exchange_rate converts Stripe-minor(source) -> Stripe-minor(bt.currency).
  // Convert to major-unit fxRateMicros expected by convertCurrencyMinor.
  const srcStripeExp = getStripeMinorExponent(sourceCurrency);
  const dstStripeExp = getStripeMinorExponent(btCurr);
  const majorRate = rate * Math.pow(10, srcStripeExp - dstStripeExp);
  const fxRateMicros = Math.round(majorRate * 1_000_000);
  if (!Number.isFinite(fxRateMicros) || fxRateMicros <= 0) return null;
  return { fxRateMicros, fxTargetCurrency: btCurr };
}

/**
 * Verifies Stripe's `Stripe-Signature: t=...,v1=...` header with 5-minute replay protection.
 */
export async function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  webhookSecret: string,
  toleranceSec = 300,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!signatureHeader || !webhookSecret) return false;
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of signatureHeader.split(",")) {
    const [k, v] = part.split("=");
    if (k?.trim() === "t") timestamp = Number(v?.trim());
    if (k?.trim() === "v1" && v) signatures.push(v.trim());
  }
  if (!timestamp || !Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(nowSec - timestamp) > toleranceSec) return false;

  const expected = await hmacSha256Hex(webhookSecret, `${timestamp}.${rawBody}`);
  return signatures.some((sig) => timingSafeEqualString(expected, sig));
}

function extractStripeDiscountDetails(
  dataObj: Record<string, unknown>,
  metadata: Record<string, string | undefined>,
  subMeta: Record<string, string | undefined> = {},
): {
  promoId: string | null;
  candidatePromoIds: string[];
  couponCode: string | null;
  candidateCouponCodes: string[];
} {
  let promoId: string | null = metadata.stripe_promotion_code_id ?? subMeta.stripe_promotion_code_id ?? null;
  const candidates: string[] = [];
  const pushCode = (raw: unknown) => {
    if (typeof raw === "string" && raw.trim()) {
      const norm = normalizeCouponCode(raw);
      if (norm && !candidates.includes(norm)) candidates.push(norm);
    }
  };

  pushCode(metadata.of_coupon_code);
  pushCode(subMeta.of_coupon_code);
  pushCode(metadata.coupon_code);
  pushCode(metadata.promo_code);
  pushCode(subMeta.coupon_code);

  const candidatePromoIds: string[] = [];
  const pushPromoId = (val: unknown) => {
    if (typeof val !== "string") return;
    const trimmed = val.trim();
    if (trimmed && !candidatePromoIds.includes(trimmed)) {
      candidatePromoIds.push(trimmed);
    }
  };
  if (promoId) pushPromoId(promoId);

  const inspectDiscountItem = (rawItem: unknown) => {
    if (!rawItem || typeof rawItem !== "object") return;
    const item = rawItem as Record<string, unknown>;
    const nested = (item.discount && typeof item.discount === "object"
      ? (item.discount as Record<string, unknown>)
      : item) as Record<string, unknown>;

    const pc = nested.promotion_code;
    if (typeof pc === "string" && pc.trim()) {
      if (!promoId) promoId = pc.trim();
      pushPromoId(pc);
    } else if (pc && typeof pc === "object") {
      const pcObj = pc as Record<string, unknown>;
      if (!promoId && typeof pcObj.id === "string" && pcObj.id.trim()) promoId = pcObj.id.trim();
      pushPromoId(pcObj.id);
      pushCode(pcObj.code);
    }

    pushCode(nested.promotion_code_code);
    // When the buyer redeemed a promotion code, the coupon is only the shared discount behind it
    // (one coupon backs every creator's code). Its id/name is not a code the buyer typed, so it
    // must not be reported as a separate "house" code (which would block attribution when house
    // promo stacking is disallowed). A coupon applied directly (no promotion code) still counts.
    // API 2025-03-31.basil+ moved `discount.coupon` to `discount.source.coupon`.
    if (pc) return;
    const src = nested.source && typeof nested.source === "object" ? (nested.source as Record<string, unknown>) : {};
    const cpn = nested.coupon ?? src.coupon;
    if (typeof cpn === "string" && cpn.trim()) {
      pushCode(cpn);
    } else if (cpn && typeof cpn === "object") {
      const cpnObj = cpn as Record<string, unknown>;
      pushCode(cpnObj.name);
      pushCode(cpnObj.id);
    }
  };

  const discounts = Array.isArray(dataObj.discounts) ? dataObj.discounts : [];
  for (const d of discounts) inspectDiscountItem(d);

  if (dataObj.discount) inspectDiscountItem(dataObj.discount);

  const totalDetails = (dataObj.total_details ?? {}) as Record<string, unknown>;
  const breakdown = (totalDetails.breakdown ?? {}) as Record<string, unknown>;
  if (Array.isArray(breakdown.discounts)) {
    for (const bd of breakdown.discounts) inspectDiscountItem(bd);
  }

  return {
    promoId,
    candidatePromoIds,
    couponCode: candidates[0] ?? null,
    candidateCouponCodes: candidates,
  };
}

export function parseStripeWebhook(payload: Record<string, unknown>): NormalizedBillingEvent {
  const type = String(payload.type ?? "");
  const eventId = String(payload.id ?? "");
  const livemode = payload.livemode !== false;
  const envMode = livemode ? "live" : "test";
  const createdMs = typeof payload.created === "number" ? payload.created * 1000 : Date.now();
  const dataObj = ((payload.data as Record<string, unknown> | undefined)?.object ?? {}) as Record<
    string,
    unknown
  >;
  const metadata = (dataObj.metadata ?? {}) as Record<string, string | undefined>;

  if (
    type === "checkout.session.completed" ||
    type === "checkout.session.async_payment_succeeded" ||
    type === "checkout.session.async_payment_failed"
  ) {
    const clientRef = typeof dataObj.client_reference_id === "string" ? dataObj.client_reference_id.trim() : null;
    const isClickClientRef = Boolean(clientRef && (clientRef.startsWith("of_clk_") || clientRef.startsWith("clk_")));
    // Tracking script: `client_reference_id=of_<clickId>` (Payment Links / pricing tables) or metadata.
    const clickId =
      readStripeClickId(metadata) ??
      (clientRef?.startsWith("of_clk_") ? clientRef.slice(3) : clientRef?.startsWith("clk_") ? clientRef : null);
    const referralHandle = readStripeReferralHandle(metadata);
    const currency = String(dataObj.currency ?? "usd").trim().toUpperCase();
    const amountTotal = normalizeStripeMinor(dataObj.amount_total, currency);
    const totalDetails = (dataObj.total_details ?? {}) as Record<string, unknown>;
    const taxAmount = normalizeStripeMinor(totalDetails.amount_tax, currency);
    const stripeCustomerId = extractStripeId(dataObj.customer);
    const sessionId = extractStripeId(dataObj) ?? "";
    const customerExternalId =
      metadata.customer_external_id ??
      (!isClickClientRef && clientRef ? clientRef : null) ??
      stripeCustomerId ??
      sessionId;
    const buyerEmail =
      ((dataObj.customer_details as Record<string, unknown> | undefined)?.email as string | undefined) ??
      (dataObj.customer_email as string | undefined) ??
      null;
    const { promoId, candidatePromoIds, couponCode, candidateCouponCodes } = extractStripeDiscountDetails(dataObj, metadata);

    if (type === "checkout.session.async_payment_failed") {
      return {
        kind: "payment_failed",
        provider: "stripe",
        envMode,
        externalEventId: eventId,
        stripeCustomerId,
        customerExternalId,
        buyerEmail,
        timestampMs: createdMs,
      };
    }

    // $0 checkout (e.g. trial setup) -> trial_started!
    if (amountTotal <= 0) {
      return {
        kind: "trial_started",
        provider: "stripe",
        envMode,
        externalEventId: eventId,
        channel: "web",
        customerExternalId,
        stripeCustomerId,
        buyerEmail,
        clickId,
        couponCode,
        referralHandle,
        candidateCouponCodes,
        stripePromotionCodeId: promoId,
        candidateStripePromotionCodeIds: candidatePromoIds,
        timestampMs: createdMs,
      };
    }

    // Async payment methods (SEPA Debit, ACH, Boleto, Konbini, Bank Transfer) fire `checkout.session.completed`
    // with `payment_status: "unpaid"` BEFORE funds clear — bind attribution only, wait for `async_payment_succeeded`!
    const paymentStatus = typeof dataObj.payment_status === "string" ? dataObj.payment_status.toLowerCase() : "paid";
    if (type === "checkout.session.completed" && dataObj.mode !== "subscription" && paymentStatus !== "paid" && paymentStatus !== "no_payment_required") {
      return {
        kind: "trial_started",
        provider: "stripe",
        envMode,
        externalEventId: `${eventId}:async_pending_bind`,
        channel: "web",
        customerExternalId,
        stripeCustomerId,
        buyerEmail,
        clickId,
        couponCode,
        referralHandle,
        candidateCouponCodes,
        stripePromotionCodeId: promoId,
        candidateStripePromotionCodeIds: candidatePromoIds,
        isSessionBindOnly: true,
        currency: String(dataObj.currency ?? "usd").toUpperCase(),
        timestampMs: createdMs,
      };
    }

    // For subscription mode, invoice.paid handles actual billing; pass sessionInvoiceId + amounts so if invoice.paid arrived BEFORE checkout.session.completed, we backfill initial commission deterministically!
    if (dataObj.mode === "subscription" && type === "checkout.session.completed") {
      return {
        kind: "trial_started",
        provider: "stripe",
        envMode,
        externalEventId: `${eventId}:session_bind`,
        channel: "web",
        customerExternalId,
        stripeCustomerId,
        buyerEmail,
        clickId,
        couponCode,
        referralHandle,
        candidateCouponCodes,
        stripePromotionCodeId: promoId,
        candidateStripePromotionCodeIds: candidatePromoIds,
        isSessionBindOnly: paymentStatus === "paid" && amountTotal > 0,
        sessionInvoiceId: extractStripeId(dataObj.invoice),
        sessionGrossMinor: Math.round(amountTotal),
        sessionTaxMinor: Math.round(taxAmount),
        currency: String(dataObj.currency ?? "usd").toUpperCase(),
        timestampMs: createdMs,
      };
    }

    const piId = extractStripeId(dataObj.payment_intent);
    const sessionInvoiceId = extractStripeId(dataObj.invoice);
    const sessionLineItems =
      ((dataObj.line_items as Record<string, unknown> | undefined)?.data as Array<Record<string, unknown>>) ?? [];
    const firstSessionPrice = (sessionLineItems[0]?.price as Record<string, unknown> | undefined) ?? {};
    const checkoutSkuCode = metadata.sku_code ?? extractStripeId(firstSessionPrice) ?? null;
    const normalizedSessionLines =
      sessionLineItems.length > 1
        ? sessionLineItems
            .map((li) => {
              const liPrice = (li.price as Record<string, unknown> | undefined) ?? {};
              const liAmt = normalizeStripeMinor(li.amount_total ?? li.amount_subtotal, currency);
              const liTax = normalizeStripeMinor(li.amount_tax, currency);
              return {
                skuCode: extractStripeId(liPrice) ?? extractStripeId(li.price),
                grossAmountMinor: liAmt,
                taxAmountMinor: liTax,
              };
            })
            .filter((li) => li.grossAmountMinor > 0)
        : undefined;
    const settlementFx = extractStripeSettlementFx(dataObj, currency);
    return {
      kind: "payment_succeeded",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      externalOrderId: piId ?? sessionId,
      alternateOrderId: sessionInvoiceId ?? (sessionId || null),
      additionalOrderIds: [piId, sessionInvoiceId, sessionId].filter((v): v is string => Boolean(v)),
      channel: "web",
      eventKind: "one_time",
      customerExternalId,
      stripeCustomerId,
      buyerEmail,
      buyerCardFingerprint: extractStripeCardFingerprint(dataObj, metadata),
      clickId,
      couponCode,
      referralHandle,
      candidateCouponCodes,
      stripePromotionCodeId: promoId,
      candidateStripePromotionCodeIds: candidatePromoIds,
      skuCode: checkoutSkuCode,
      lineItems: normalizedSessionLines,
      currency,
      fxRateMicros: settlementFx?.fxRateMicros ?? null,
      ...(settlementFx ? { fxTargetCurrency: settlementFx.fxTargetCurrency } : {}),
      grossAmountMinor: amountTotal,
      taxAmountMinor: taxAmount,
      storeFeeAmountMinor: 0,
      timestampMs: createdMs,
    };
  }

  if (type === "invoice.paid") {
    const currency = String(dataObj.currency ?? "usd").trim().toUpperCase();
    const amountPaid = normalizeStripeMinor(dataObj.amount_paid, currency);
    // Tax: legacy `tax` / `total_tax_amounts[]`, or (API 2025-03-31.basil+) `total_taxes[]`.
    // Only exclusive tax is added on top of the price; inclusive tax is already inside it and is
    // still subtracted because commission is computed on the net amount.
    const sumTaxArray = (arr: unknown): number =>
      Array.isArray(arr)
        ? (arr as Array<{ amount?: number }>).reduce((sum, t) => sum + toSafeStripeRawMinor(t?.amount), 0)
        : 0;
    const legacyTaxRaw = dataObj.tax != null ? toSafeStripeRawMinor(dataObj.tax) : sumTaxArray(dataObj.total_tax_amounts);
    const basilTaxRaw = sumTaxArray(dataObj.total_taxes);
    const taxAmount = normalizeStripeMinor(
      dataObj.tax != null || Array.isArray(dataObj.total_tax_amounts) ? legacyTaxRaw : basilTaxRaw,
      currency,
    );
    const stripeCustomerId = extractStripeId(dataObj.customer);
    const parentObj = (dataObj.parent as Record<string, unknown> | undefined) ?? {};
    const subDetails =
      (dataObj.subscription_details as Record<string, unknown> | undefined) ??
      (parentObj.subscription_details as Record<string, unknown> | undefined) ??
      {};
    const subMeta = (subDetails.metadata ?? {}) as Record<string, string | undefined>;
    const clickId = readStripeClickId(metadata, subMeta);
    const referralHandle = readStripeReferralHandle(metadata, subMeta);
    const { promoId, candidatePromoIds, couponCode, candidateCouponCodes } = extractStripeDiscountDetails(dataObj, metadata, subMeta);
    const invoiceId = extractStripeId(dataObj) ?? eventId;
    const customerExternalId =
      metadata.customer_external_id ?? subMeta.customer_external_id ?? stripeCustomerId ?? invoiceId;
    const billingReason = String(dataObj.billing_reason ?? "");
    const lines = ((dataObj.lines as Record<string, unknown> | undefined)?.data as Array<Record<string, unknown>>) ?? [];
    const primaryLine =
      [...lines].filter((l) => Number(l.amount ?? 0) > 0).sort((a, b) => Number(b.amount ?? 0) - Number(a.amount ?? 0))[0] ??
      lines[0];
    // Line price: legacy `line.price`, or (basil+) `line.pricing.price_details.price` (an id string).
    const linePriceId = (l: Record<string, unknown> | undefined): string | null => {
      if (!l) return null;
      const legacy = extractStripeId(l.price as Record<string, unknown> | string | undefined);
      if (legacy) return legacy;
      const pricing = (l.pricing as Record<string, unknown> | undefined) ?? {};
      const details = (pricing.price_details as Record<string, unknown> | undefined) ?? {};
      return extractStripeId(details.price as Record<string, unknown> | string | undefined) ?? null;
    };
    const skuCode = linePriceId(primaryLine) ?? null;

    if (amountPaid <= 0) {
      if (billingReason === "subscription_update" || billingReason === "subscription_cycle") {
        return {
          kind: "noop",
          provider: "stripe",
          reason: `zero_due_${billingReason}`,
        };
      }
      return {
        kind: "trial_started",
        provider: "stripe",
        envMode,
        externalEventId: eventId,
        channel: "web",
        customerExternalId,
        stripeCustomerId,
        buyerEmail: (dataObj.customer_email as string | undefined) ?? null,
        clickId,
        couponCode,
        referralHandle,
        candidateCouponCodes,
        stripePromotionCodeId: promoId,
        candidateStripePromotionCodeIds: candidatePromoIds,
        skuCode,
        timestampMs: createdMs,
      };
    }

    // Every mid-cycle change credits the unused time of the old plan as a negative line. A change that
    // still costs money is an upgrade; a downgrade leaves nothing to pay (handled above).
    const hasNegativeProration = lines.some((l) => Number(l.amount ?? 0) < 0);
    const isDowngradeUpdate =
      billingReason === "subscription_update" &&
      (metadata.change_type === "downgrade" || subMeta.change_type === "downgrade");

    // Payment references: legacy `invoice.charge` / `invoice.payment_intent`, or (basil+) the
    // `invoice.payments.data[].payment` list (present when the event payload includes it). Every
    // reference is recorded as an order alias so later `charge.refunded` / dispute events — which
    // carry only `ch_` / `pi_` ids on newer API versions — still find this conversion.
    const basilPayments = (((dataObj.payments as Record<string, unknown> | undefined)?.data as Array<Record<string, unknown>>) ?? [])
      .map((p) => (p?.payment as Record<string, unknown> | undefined) ?? {});
    const chargeId =
      extractStripeId(dataObj.charge) ??
      basilPayments.map((p) => extractStripeId(p.charge as Record<string, unknown> | string | undefined)).find(Boolean) ??
      null;
    const piId =
      extractStripeId(dataObj.payment_intent) ??
      basilPayments.map((p) => extractStripeId(p.payment_intent as Record<string, unknown> | string | undefined)).find(Boolean) ??
      null;
    const invoiceTotal = normalizeStripeMinor(dataObj.total ?? dataObj.amount_paid, currency);
    const rawEffectiveTax =
      invoiceTotal > 0 && amountPaid < invoiceTotal
        ? taxAmount * (amountPaid / invoiceTotal)
        : taxAmount;
    const effectiveTaxMinor = Number.isFinite(rawEffectiveTax) ? Math.round(rawEffectiveTax) : 0;

    const customerAddr = (dataObj.customer_address as Record<string, unknown> | undefined) ?? {};
    const countryCode =
      typeof customerAddr.country === "string" && customerAddr.country.length === 2
        ? customerAddr.country.toUpperCase()
        : typeof dataObj.account_country === "string" && dataObj.account_country.length === 2
          ? dataObj.account_country.toUpperCase()
          : null;

    const normalizedInvoiceLines: Array<{ skuCode: string | null; grossAmountMinor: number }> | undefined =
      lines.length > 1 && !hasNegativeProration
        ? lines
            .map((l) => {
              // A line's amount is stated before its discounts.
              const discounts = Array.isArray(l.discount_amounts) ? (l.discount_amounts as Array<{ amount?: unknown }>) : [];
              const lAmt = normalizeStripeMinor(l.amount, currency) - discounts.reduce((s, d) => s + normalizeStripeMinor(d?.amount, currency), 0);
              return {
                skuCode: linePriceId(l) ?? null,
                grossAmountMinor: lAmt,
              };
            })
            .filter((l) => l.grossAmountMinor > 0)
        : undefined;
    // An event lists an invoice's first lines only; what the others were paid is still part of the sale.
    if (normalizedInvoiceLines && (dataObj.lines as { has_more?: unknown } | undefined)?.has_more === true) {
      const listed = normalizedInvoiceLines.reduce((s, l) => s + l.grossAmountMinor, 0);
      const rest = amountPaid - effectiveTaxMinor - listed;
      if (rest > 0) normalizedInvoiceLines.push({ skuCode: null, grossAmountMinor: rest });
    }

    const settlementFx = extractStripeSettlementFx(dataObj, currency);
    return {
      kind: "payment_succeeded",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      externalOrderId: chargeId ?? piId ?? invoiceId,
      alternateOrderId: invoiceId,
      additionalOrderIds: [chargeId, piId, invoiceId].filter((v): v is string => Boolean(v)),
      countryCode,
      channel: "web",
      eventKind:
        billingReason === "subscription_cycle"
          ? "renewal"
          : billingReason === "subscription_update"
            ? isDowngradeUpdate
              ? "downgrade"
              : "upgrade"
            : "initial",
      customerExternalId,
      stripeCustomerId,
      buyerEmail: (dataObj.customer_email as string | undefined) ?? null,
      buyerCardFingerprint: extractStripeCardFingerprint(dataObj, metadata),
      clickId,
      couponCode,
      referralHandle,
      candidateCouponCodes,
      stripePromotionCodeId: promoId,
      candidateStripePromotionCodeIds: candidatePromoIds,
      skuCode,
      lineItems: normalizedInvoiceLines,
      currency,
      fxRateMicros: settlementFx?.fxRateMicros ?? null,
      ...(settlementFx ? { fxTargetCurrency: settlementFx.fxTargetCurrency } : {}),
      grossAmountMinor: amountPaid,
      taxAmountMinor: effectiveTaxMinor,
      storeFeeAmountMinor: 0,
      timestampMs: createdMs,
    };
  }

  // With manual capture, `charge.succeeded` only reserves the money (nothing captured, so nothing is
  // credited) and `charge.captured` is when it's taken.
  if (type === "charge.succeeded" || type === "charge.captured") {
    const status = typeof dataObj.status === "string" ? dataObj.status.toLowerCase() : "succeeded";
    if (dataObj.paid === false || status !== "succeeded") {
      return { kind: "noop", provider: "stripe", reason: `charge_not_succeeded:${status}` };
    }
    const currency = String(dataObj.currency ?? "usd").trim().toUpperCase();
    const rawCharged = dataObj.amount_captured != null ? dataObj.amount_captured : dataObj.amount;
    const grossAmount = normalizeStripeMinor(rawCharged, currency);
    if (grossAmount <= 0) {
      return { kind: "noop", provider: "stripe", reason: "zero_charge_amount" };
    }
    const taxAmount =
      metadata.tax_amount_minor != null ? normalizeStripeMinor(metadata.tax_amount_minor, currency) : 0;
    const chargeId = extractStripeId(dataObj) ?? eventId;
    const piId = extractStripeId(dataObj.payment_intent);
    const invoiceId = extractStripeId(dataObj.invoice);
    // API 2025-03-31.basil removed `charge.invoice`. A charge that pays a subscription invoice is
    // already handled by `invoice.paid`; counting it here too would pay a second commission.
    // Stripe labels those charges "Subscription creation/update/cycle", and the charge of a one-off
    // invoice "Payment for Invoice": with no shared id, both would otherwise be credited.
    if (
      !invoiceId &&
      typeof dataObj.description === "string" &&
      /^(subscription (creation|update|cycle)|payment for invoice)/i.test(dataObj.description.trim())
    ) {
      return { kind: "noop", provider: "stripe", reason: "subscription_charge_handled_by_invoice_paid" };
    }
    const stripeCustomerId = extractStripeId(dataObj.customer);
    const customerExternalId = metadata.customer_external_id ?? stripeCustomerId ?? chargeId;
    const billingDetails = (dataObj.billing_details as Record<string, unknown> | undefined) ?? {};
    const buyerEmail =
      (typeof billingDetails.email === "string" && billingDetails.email.trim() ? billingDetails.email.trim() : null) ??
      (typeof dataObj.receipt_email === "string" && dataObj.receipt_email.trim() ? dataObj.receipt_email.trim() : null);
    const billingAddr = (billingDetails.address as Record<string, unknown> | undefined) ?? {};
    const countryCode =
      typeof billingAddr.country === "string" && billingAddr.country.length === 2
        ? billingAddr.country.toUpperCase()
        : null;
    const clickId = readStripeClickId(metadata);
    const referralHandle = readStripeReferralHandle(metadata);
    const { promoId, candidatePromoIds, couponCode, candidateCouponCodes } = extractStripeDiscountDetails(dataObj, metadata);
    const settlementFx = extractStripeSettlementFx(dataObj, currency);

    return {
      kind: "payment_succeeded",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      externalOrderId: chargeId,
      alternateOrderId: piId ?? invoiceId,
      additionalOrderIds: [chargeId, piId, invoiceId].filter((v): v is string => Boolean(v)),
      countryCode,
      channel: "web",
      eventKind: invoiceId ? "initial" : "one_time",
      customerExternalId,
      stripeCustomerId,
      buyerEmail,
      buyerCardFingerprint: extractStripeCardFingerprint(dataObj, metadata),
      clickId,
      couponCode,
      referralHandle,
      candidateCouponCodes,
      stripePromotionCodeId: promoId,
      candidateStripePromotionCodeIds: candidatePromoIds,
      skuCode: metadata.sku_code ?? null,
      currency,
      fxRateMicros: settlementFx?.fxRateMicros ?? null,
      ...(settlementFx ? { fxTargetCurrency: settlementFx.fxTargetCurrency } : {}),
      grossAmountMinor: grossAmount,
      taxAmountMinor: taxAmount,
      storeFeeAmountMinor: 0,
      timestampMs: createdMs,
    };
  }

  if (type === "charge.refunded") {
    const refundCurrency = typeof dataObj.currency === "string" && dataObj.currency ? dataObj.currency.trim().toUpperCase() : "USD";
    // What was captured can be less than what was authorized.
    const captured = normalizeStripeMinor(dataObj.amount_captured, refundCurrency);
    const amount = captured > 0 ? captured : normalizeStripeMinor(dataObj.amount, refundCurrency);
    const amountRefunded = normalizeStripeMinor(dataObj.amount_refunded, refundCurrency);
    const chargeId = extractStripeId(dataObj);
    const piId = extractStripeId(dataObj.payment_intent);
    const invoiceId = extractStripeId(dataObj.invoice);
    return {
      kind: "refund_or_dispute",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      externalOrderId: chargeId ?? piId ?? invoiceId ?? eventId,
      alternateOrderId: piId ?? invoiceId,
      refundAmountMinor: amountRefunded,
      refundCurrency,
      isCumulativeRefund: true,
      fullRefund: amount > 0 && amountRefunded >= amount,
      reason: "stripe_charge_refunded",
      timestampMs: createdMs,
    };
  }

  if (type === "credit_note.created") {
    // Issued while the invoice was open: it lowers what the customer pays, so the sale is already smaller.
    if (dataObj.type === "pre_payment") {
      return { kind: "noop", provider: "stripe", reason: "credit_note_before_payment" };
    }
    const outOfBandRaw = toSafeStripeRawMinor(dataObj.out_of_band_amount);
    // If backed by a Stripe Refund (`refund` or modern `refunds[]`), `charge.refunded` handles the proportional clawback; avoid double-deducting!
    if (outOfBandRaw <= 0 && (extractStripeId(dataObj.refund) || (Array.isArray(dataObj.refunds) && dataObj.refunds.length > 0))) {
      return { kind: "noop", provider: "stripe", reason: "credit_note_backed_by_refund" };
    }
    // Credit on the customer's balance pays for later invoices, which then charge (and credit the partner)
    // less. Taking commission back here as well would count it twice.
    if (outOfBandRaw <= 0 && extractStripeId(dataObj.customer_balance_transaction)) {
      return { kind: "noop", provider: "stripe", reason: "credit_note_to_customer_balance" };
    }
    const refundCurrency = typeof dataObj.currency === "string" && dataObj.currency ? dataObj.currency.trim().toUpperCase() : "USD";
    // Prefer `total_excluding_tax` (post-discount net) over `subtotal_excluding_tax` (pre-discount)
    const creditNet = normalizeStripeMinor(
      dataObj.total_excluding_tax ?? dataObj.subtotal_excluding_tax ?? dataObj.amount ?? dataObj.total,
      refundCurrency,
    );
    // Only the part paid back outside Stripe counts here; refunds and balance credit are covered above.
    const creditTotalRaw = toSafeStripeRawMinor(dataObj.amount ?? dataObj.total);
    const outsideShare = outOfBandRaw > 0 && creditTotalRaw > 0 ? Math.min(1, outOfBandRaw / creditTotalRaw) : 1;
    const creditAmount = Math.round(creditNet * outsideShare);
    if (creditAmount <= 0) {
      return { kind: "noop", provider: "stripe", reason: "zero_credit_note" };
    }
    const invoiceId = extractStripeId(dataObj.invoice);
    const chargeId = extractStripeId(dataObj.charge);
    return {
      kind: "refund_or_dispute",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      externalOrderId: chargeId ?? invoiceId ?? String(dataObj.id ?? eventId),
      alternateOrderId: invoiceId,
      refundAmountMinor: creditAmount,
      refundCurrency,
      isCumulativeRefund: false,
      isNetOfTax: typeof dataObj.total_excluding_tax === "number" || typeof dataObj.subtotal_excluding_tax === "number",
      fullRefund: false,
      reason: "stripe_credit_note_created",
      timestampMs: createdMs,
    };
  }

  const disputeStatus = type.startsWith("charge.dispute.") ? String(dataObj.status ?? "").toLowerCase() : "";
  // `warning_*` is an inquiry: the bank asks a question and no money moves, so the commission stays. If it
  // becomes a chargeback, `funds_withdrawn` (or closing as lost) takes it back.
  if (type.startsWith("charge.dispute.") && disputeStatus.startsWith("warning_")) {
    return { kind: "noop", provider: "stripe", reason: `dispute_inquiry:${disputeStatus}` };
  }
  if (type === "charge.dispute.created" || type === "charge.dispute.funds_withdrawn" || (type === "charge.dispute.closed" && disputeStatus === "lost")) {
    const refundCurrency = typeof dataObj.currency === "string" && dataObj.currency ? dataObj.currency.trim().toUpperCase() : "USD";
    const amount = normalizeStripeMinor(dataObj.amount, refundCurrency);
    const chargeId = extractStripeId(dataObj.charge);
    const chargeObj = typeof dataObj.charge === "object" && dataObj.charge !== null
      ? (dataObj.charge as Record<string, unknown>)
      : null;
    const origChargeAmt = chargeObj
      ? normalizeStripeMinor(chargeObj.amount, refundCurrency)
      : 0;
    const piId = extractStripeId(dataObj.payment_intent);
    return {
      kind: "refund_or_dispute",
      provider: "stripe",
      envMode,
      // One dispute takes the commission back once, whichever of its events arrive.
      externalEventId: extractStripeId(dataObj) ? `stripe_dispute_${extractStripeId(dataObj)}` : eventId,
      externalOrderId: chargeId ?? piId ?? String(dataObj.id ?? eventId),
      alternateOrderId: piId,
      refundAmountMinor: amount,
      refundCurrency,
      isDispute: true,
      fullRefund: origChargeAmt > 0 ? amount >= origChargeAmt : amount <= 0,
      reason: `stripe_dispute:${String(dataObj.reason ?? "fraudulent")}`,
      timestampMs: createdMs,
    };
  }

  if (type === "charge.dispute.closed" || type === "charge.dispute.funds_reinstated") {
    const status = String(dataObj.status ?? "").toLowerCase();
    if (type === "charge.dispute.funds_reinstated" || status === "won") {
      const chargeId = extractStripeId(dataObj.charge);
      const piId = extractStripeId(dataObj.payment_intent);
      const disputeId = extractStripeId(dataObj);
      return {
        kind: "dispute_won",
        provider: "stripe",
        envMode,
        externalEventId: disputeId ? `stripe_dispute_won_${disputeId}` : eventId,
        externalOrderId: chargeId ?? piId ?? String(dataObj.id ?? eventId),
        alternateOrderId: piId,
        reason: "stripe_dispute_won",
        timestampMs: createdMs,
      };
    }
    return { kind: "noop", provider: "stripe", reason: `dispute_closed:${status || "unknown"}` };
  }

  if (type === "invoice.payment_failed" || type === "invoice.payment_action_required") {
    return {
      kind: "payment_failed",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      stripeCustomerId: extractStripeId(dataObj.customer),
      customerExternalId: metadata.customer_external_id ?? null,
      buyerEmail: (dataObj.customer_email as string | undefined) ?? null,
      timestampMs: createdMs,
    };
  }

  if (type === "customer.discount.created") {
    const stripeCustomerId = extractStripeId(dataObj.customer);
    const { promoId, candidatePromoIds, couponCode, candidateCouponCodes } = extractStripeDiscountDetails(
      { discount: dataObj },
      metadata,
    );
    if (stripeCustomerId && (promoId || couponCode)) {
      return {
        kind: "trial_started",
        provider: "stripe",
        envMode,
        externalEventId: `${eventId}:discount_bind`,
        channel: "web",
        customerExternalId: metadata.customer_external_id ?? stripeCustomerId,
        stripeCustomerId,
        couponCode,
        candidateCouponCodes,
        stripePromotionCodeId: promoId,
        candidateStripePromotionCodeIds: candidatePromoIds,
        isSessionBindOnly: true,
        timestampMs: createdMs,
      };
    }
    return { kind: "noop", provider: "stripe", reason: "discount_created_unbound" };
  }

  if (type === "customer.subscription.created") {
    const subStatus = String(dataObj.status ?? "").toLowerCase();
    const stripeCustomerId = extractStripeId(dataObj.customer);
    const clickId = readStripeClickId(metadata);
    const { promoId, candidatePromoIds, couponCode, candidateCouponCodes } = extractStripeDiscountDetails(dataObj, metadata);
    if (subStatus === "trialing" && (stripeCustomerId || metadata.customer_external_id)) {
      return {
        kind: "trial_started",
        provider: "stripe",
        envMode,
        externalEventId: eventId,
        channel: "web",
        customerExternalId: metadata.customer_external_id ?? stripeCustomerId ?? String(dataObj.id ?? eventId),
        stripeCustomerId,
        clickId,
        couponCode,
        candidateCouponCodes,
        stripePromotionCodeId: promoId,
        candidateStripePromotionCodeIds: candidatePromoIds,
        timestampMs: createdMs,
      };
    }
    return { kind: "noop", provider: "stripe", reason: `subscription_created:${subStatus}` };
  }

  if (type === "customer.subscription.updated" && dataObj.cancel_at_period_end === true) {
    return {
      kind: "subscription_canceled",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      stripeCustomerId: extractStripeId(dataObj.customer),
      customerExternalId: metadata.customer_external_id ?? null,
      isAutoRenewDisabledOnly: true,
      timestampMs: createdMs,
    };
  }

  if (type === "customer.subscription.deleted") {
    return {
      kind: "subscription_canceled",
      provider: "stripe",
      envMode,
      externalEventId: eventId,
      stripeCustomerId: extractStripeId(dataObj.customer),
      customerExternalId: metadata.customer_external_id ?? null,
      timestampMs: createdMs,
    };
  }

  return { kind: "noop", provider: "stripe", reason: `unhandled_event:${type}` };
}

/**
 * Bi-directional Stripe Promotion Code sync client using Web Fetch.
 */
export class StripePromoSyncClient {
  private readonly apiBase: string;

  constructor(
    private readonly stripeSecretKey: string,
    apiBase = "https://api.stripe.com",
  ) {
    const cleaned = apiBase.replace(/\/$/, "");
    let parsed: URL;
    try {
      parsed = new URL(cleaned);
    } catch {
      throw new Error("Invalid stripeApiBase URL");
    }
    const isLocalTest = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname.endsWith(".local") || parsed.hostname.endsWith(".test");
    if (!isLocalTest && (parsed.protocol !== "https:" || parsed.hostname !== "api.stripe.com")) {
      throw new Error("stripeApiBase must be https://api.stripe.com");
    }
    this.apiBase = cleaned;
  }

  async createPromotionCode(input: {
    stripeCouponId: string;
    code: string;
    maxRedemptions?: number | null;
    firstTimeTransaction?: boolean;
    expiresAtSec?: number | null;
    metadata?: Record<string, string>;
  }): Promise<{ promotionCodeId: string; code: string }> {
    const params = new URLSearchParams();
    const normCode = normalizeCouponCode(input.code);
    params.set("coupon", input.stripeCouponId);
    params.set("code", normCode);
    if (input.maxRedemptions != null) params.set("max_redemptions", String(input.maxRedemptions));
    if (input.expiresAtSec != null) params.set("expires_at", String(Math.floor(input.expiresAtSec)));
    if (input.firstTimeTransaction) params.set("restrictions[first_time_transaction]", "true");
    for (const [k, v] of Object.entries(input.metadata ?? {})) {
      params.set(`metadata[${k}]`, v);
    }

    const res = await fetch(`${this.apiBase}/v1/promotion_codes`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${this.stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": `of_promo_${input.stripeCouponId}_${normCode}`,
        // Newer API versions moved `coupon` under `promotion[coupon]`; pin the shape we send.
        "Stripe-Version": "2024-06-20",
      },
      body: params.toString(),
    });
    if (!res.ok) {
      throw new Error(`Stripe createPromotionCode failed (${res.status}): ${await res.text()}`);
    }
    const json = (await res.json()) as { id: string; code: string };
    return { promotionCodeId: json.id, code: json.code };
  }

  async retrievePromotionCode(promotionCodeId: string): Promise<{ promotionCodeId: string; code: string } | null> {
    const res = await fetch(`${this.apiBase}/v1/promotion_codes/${encodeURIComponent(promotionCodeId)}`, {
      method: "GET",
      redirect: "manual",
      headers: { Authorization: `Bearer ${this.stripeSecretKey}` },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { id?: string; code?: string };
    if (!json.id || !json.code) return null;
    return { promotionCodeId: json.id, code: normalizeCouponCode(json.code) };
  }

  async setPromotionCodeActive(promotionCodeId: string, active: boolean): Promise<void> {
    const params = new URLSearchParams({ active: active ? "true" : "false" });
    const res = await fetch(`${this.apiBase}/v1/promotion_codes/${encodeURIComponent(promotionCodeId)}`, {
      method: "POST",
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${this.stripeSecretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    if (!res.ok) {
      throw new Error(`Stripe setPromotionCodeActive failed (${res.status}): ${await res.text()}`);
    }
  }

  async deactivatePromotionCode(promotionCodeId: string): Promise<void> {
    return this.setPromotionCodeActive(promotionCodeId, false);
  }
}
