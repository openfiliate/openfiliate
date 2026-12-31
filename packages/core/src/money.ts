export type CommissionBasis = "net_proceeds" | "net_excl_tax" | "gross";

export const CURRENCY_EXPONENTS: Record<string, number> = {
  // Standard 2-decimal ISO-4217 currencies
  USD: 2,
  EUR: 2,
  GBP: 2,
  CAD: 2,
  AUD: 2,
  NZD: 2,
  CHF: 2,
  CNY: 2,
  HKD: 2,
  TWD: 2,
  SGD: 2,
  BRL: 2,
  INR: 2,
  MXN: 2,
  SEK: 2,
  NOK: 2,
  DKK: 2,
  PLN: 2,
  CZK: 2,
  HUF: 2,
  RON: 2,
  TRY: 2,
  ZAR: 2,
  IDR: 2,
  THB: 2,
  PHP: 2,
  MYR: 2,
  AED: 2,
  SAR: 2,
  ILS: 2,
  COP: 2,
  ARS: 2,
  PEN: 2,
  NGN: 2,
  PKR: 2,
  EGP: 2,
  UAH: 2,
  USDC: 2,
  // Zero-decimal ISO-4217 currencies
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  MGA: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  // Three-decimal ISO-4217 currencies
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
};

/**
 * Approximate FX rates into USD (`1_000_000` = 1.0 USD per 1 major unit of currency): the last resort when
 * the provider sent no rate and no daily rates were ever fetched (`fx-rates.ts` in `@openfiliate/db`).
 * They drift by tens of percent for some currencies, so never use this table directly.
 */
export const DEFAULT_TO_USD_FX_MICROS: Record<string, number> = {
  USD: 1_000_000,
  USDC: 1_000_000,
  EUR: 1_080_000,
  GBP: 1_270_000,
  CAD: 730_000,
  AUD: 660_000,
  NZD: 600_000,
  CHF: 1_130_000,
  SGD: 745_000,
  HKD: 128_000,
  TWD: 31_000,
  CNY: 138_000,
  BRL: 180_000,
  INR: 12_000,
  MXN: 52_000,
  SEK: 95_000,
  NOK: 92_000,
  DKK: 145_000,
  PLN: 250_000,
  CZK: 43_000,
  HUF: 2_700,
  RON: 217_000,
  TRY: 29_000,
  ZAR: 55_000,
  IDR: 63,
  THB: 29_000,
  PHP: 17_500,
  MYR: 225_000,
  AED: 272_294,
  SAR: 266_667,
  ILS: 275_000,
  CLP: 1_050,
  COP: 240,
  ARS: 1_000,
  PEN: 268_000,
  NGN: 650,
  PKR: 3_600,
  EGP: 20_500,
  UAH: 24_000,
  ISK: 7_200,
  JPY: 6_700,
  KRW: 730,
  VND: 40,
  BHD: 2_650_000,
  KWD: 3_250_000,
  JOD: 1_410_000,
  OMR: 2_597_000,
  TND: 320_000,
  IQD: 760,
  LYD: 205_000,
  XAF: 1_650,
  XOF: 1_650,
  XPF: 9_000,
  PYG: 130,
  UGX: 270,
  RWF: 740,
  BIF: 345,
  DJF: 5_620,
  GNF: 116,
  KMF: 2_200,
  MGA: 220,
  VUV: 8_300,
};

/** The daily rates in use in this isolate (they belong to no workspace), or null before any were fetched. */
let liveToUsdFxMicros: Readonly<Record<string, number>> | null = null;

export function setLiveToUsdFxMicros(rates: Readonly<Record<string, number>> | null): void {
  liveToUsdFxMicros = rates;
}

/** Order of preference: the rate the provider used, today's published rate, the built-in approximation. */
export function resolveFxRateMicros(originalCurrency: string, baseCurrency: string, explicitFxRateMicros?: number | null): number {
  if (explicitFxRateMicros != null && explicitFxRateMicros > 0) {
    return Math.round(explicitFxRateMicros);
  }
  const fromCode = originalCurrency.trim().toUpperCase();
  const toCode = baseCurrency.trim().toUpperCase();
  if (fromCode === toCode) return 1_000_000;
  const fromUsd = liveToUsdFxMicros?.[fromCode] ?? DEFAULT_TO_USD_FX_MICROS[fromCode];
  const toUsd = liveToUsdFxMicros?.[toCode] ?? DEFAULT_TO_USD_FX_MICROS[toCode];
  if (fromUsd && toUsd && fromUsd > 0 && toUsd > 0) {
    return Math.max(1, Math.round((fromUsd / toUsd) * 1_000_000));
  }
  throw new FxRateUnavailableError(fromCode, toCode);
}

/** No exchange rate is known for a currency pair and none was supplied with the request. */
export class FxRateUnavailableError extends Error {
  readonly code = "unsupported_currency";
  constructor(
    readonly fromCurrency: string,
    readonly toCurrency: string,
  ) {
    super(
      `No exchange rate is available for ${fromCurrency} -> ${toCurrency}. Send fxRateMicros (the ${fromCurrency}->${toCurrency} rate x 1,000,000) with the conversion, or use a supported currency.`,
    );
    this.name = "FxRateUnavailableError";
  }
}

/**
 * Stripe and Polar represent ISK and UGX as 2-decimal integer amounts (`500` = 5.00 ISK)
 * even though ISO-4217 defines ISK and UGX as 0-decimal currencies.
 * Normalizes processor-reported integer amounts into canonical ISO-4217 minor units.
 */
const PROCESSOR_TWO_DECIMAL_CURRENCIES = new Set(["ISK", "UGX"]);

export function normalizeProcessorMinorToIsoMinor(
  processorAmount: number,
  currency: string,
  processor: "stripe" | "polar" | "iso" = "iso",
): number {
  assertSafeMinor(processorAmount, "processorAmount");
  if (processor === "stripe" || processor === "polar") {
    const code = currency.trim().toUpperCase();
    if (PROCESSOR_TWO_DECIMAL_CURRENCIES.has(code)) {
      return divRoundHalfEven(processorAmount, 100);
    }
  }
  return processorAmount;
}

/**
 * Inverse of `normalizeProcessorMinorToIsoMinor`: scales canonical ISO-4217 minor units
 * into outbound processor integer amounts (`ISK` and `UGX` * 100 for Stripe and Polar).
 */
export function denormalizeIsoMinorToProcessorMinor(
  isoAmountMinor: number,
  currency: string,
  processor: "stripe" | "polar" | "iso" = "iso",
): number {
  if (!Number.isFinite(isoAmountMinor)) {
    throw new Error(`Invalid minor monetary integer for isoAmountMinor: ${String(isoAmountMinor)}`);
  }
  const rounded = Math.round(isoAmountMinor);
  assertSafeMinor(rounded, "isoAmountMinor");
  if (processor === "stripe" || processor === "polar") {
    const code = currency.trim().toUpperCase();
    if (PROCESSOR_TWO_DECIMAL_CURRENCIES.has(code)) {
      const scaled = rounded * 100;
      assertSafeMinor(scaled, "processorAmount");
      return scaled;
    }
  }
  return rounded;
}

/**
 * Returns the US Federal IRS Form 1099-NEC reporting threshold in USD minor units (cents).
 * Per the One Big Beautiful Bill Act (OBBBA, P.L. 119-21), the §6041A threshold increased
 * from $600 (`60_000`) for tax years <= 2025 to $2,000 (`200_000`) starting in tax year 2026.
 */
export function getFederal1099NecThresholdUsdMinor(taxYear: number): number {
  return taxYear >= 2026 ? 200_000 : 60_000;
}

export function getCurrencyMinorExponent(currency: string): number {
  return CURRENCY_EXPONENTS[currency.trim().toUpperCase()] ?? 2;
}

export function majorToMinorUnits(majorAmount: number, currency: string): number {
  if (!Number.isFinite(majorAmount)) {
    throw new Error(`Invalid major monetary amount: ${String(majorAmount)}`);
  }
  const exp = getCurrencyMinorExponent(currency);
  return Math.round(majorAmount * 10 ** exp);
}

/**
 * Largest money amount accepted from any external input (public API, webhooks, imports, MCP):
 * 1,000,000,000,000 minor units — $10,000,000,000.00 in a 2-decimal currency, ¥1,000,000,000,000,
 * ~US$40M in VND/IDR. Far above any single real sale, refund, bonus or payout, while sums of many
 * capped amounts (and amount × bps, done in BigInt) stay well inside Number.MAX_SAFE_INTEGER.
 */
export const MAX_MONEY_AMOUNT_MINOR = 1_000_000_000_000;

/**
 * Checks one money amount from an external input. Returns a plain-English problem that names the
 * field, or null when the value is a whole number of minor units in 0…MAX_MONEY_AMOUNT_MINOR
 * (1…MAX when `positive`).
 */
export function moneyAmountInputError(value: unknown, field: string, opts?: { positive?: boolean }): string | null {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    return `${field} must be a whole number of minor units (for example 1999 for 19.99).`;
  }
  if (opts?.positive ? value < 1 : value < 0) {
    return opts?.positive ? `${field} must be greater than zero.` : `${field} can't be negative.`;
  }
  if (value > MAX_MONEY_AMOUNT_MINOR) {
    return `${field} is too large: the maximum is ${MAX_MONEY_AMOUNT_MINOR} minor units.`;
  }
  return null;
}

export function assertSafeMinor(amount: number, label = "amount"): void {
  if (!Number.isSafeInteger(amount)) {
    throw new Error(`Invalid minor monetary integer for ${label}: ${String(amount)}`);
  }
}

function divRoundHalfEvenBigInt(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) throw new Error("Denominator must be positive");
  const sign = numerator < 0n ? -1n : 1n;
  const absNum = numerator < 0n ? -numerator : numerator;
  const quotient = absNum / denominator;
  const remainder = absNum % denominator;
  const doubledRem = remainder * 2n;
  let rounded: bigint;
  if (doubledRem > denominator) {
    rounded = sign * (quotient + 1n);
  } else if (doubledRem < denominator) {
    rounded = sign * quotient;
  } else {
    rounded = sign * (quotient % 2n === 0n ? quotient : quotient + 1n);
  }
  const numResult = Number(rounded);
  assertSafeMinor(numResult, "roundedMinorResult");
  return numResult;
}

/**
 * Deterministic Half-Even (Banker's) rounding for integer division `numerator / denominator`.
 * Uses arbitrary-precision BigInt internally so intermediate products never overflow 53-bit IEEE floats.
 */
export function divRoundHalfEven(numerator: number, denominator: number): number {
  assertSafeMinor(numerator, "numerator");
  assertSafeMinor(denominator, "denominator");
  if (denominator <= 0) throw new Error("Denominator must be positive");
  return divRoundHalfEvenBigInt(BigInt(numerator), BigInt(denominator));
}

/**
 * Multiply integer minor units by basis points (`10000` = 100.00%) using BigInt Half-Even rounding.
 */
export function mulBps(amountMinor: number, bps: number): number {
  assertSafeMinor(amountMinor, "amountMinor");
  assertSafeMinor(bps, "bps");
  return divRoundHalfEvenBigInt(BigInt(amountMinor) * BigInt(bps), 10_000n);
}

/**
 * Convert minor units from original currency into base currency using fxRateMicros (`1_000_000` = 1.0).
 * Uses BigInt intermediate scaling so high-unit currencies (IDR, VND, KRW, JPY) never overflow MAX_SAFE_INTEGER.
 */
export function convertCurrencyMinor(
  originalMinor: number,
  originalCurrency: string,
  baseCurrency: string,
  fxRateMicros: number,
): number {
  assertSafeMinor(originalMinor, "originalMinor");
  assertSafeMinor(fxRateMicros, "fxRateMicros");
  if (fxRateMicros <= 0) {
    throw new Error(`Invalid fxRateMicros: ${String(fxRateMicros)}`);
  }
  const origCode = originalCurrency.trim().toUpperCase();
  const baseCode = baseCurrency.trim().toUpperCase();
  if (origCode === baseCode) {
    return originalMinor;
  }
  const origExp = getCurrencyMinorExponent(origCode);
  const baseExp = getCurrencyMinorExponent(baseCode);
  const expDiff = baseExp - origExp;
  const scaleFactor = 10n ** BigInt(Math.abs(expDiff));
  const scaledNum =
    expDiff >= 0
      ? BigInt(originalMinor) * BigInt(fxRateMicros) * scaleFactor
      : BigInt(originalMinor) * BigInt(fxRateMicros);
  const scaledDen = expDiff >= 0 ? 1_000_000n : 1_000_000n * scaleFactor;
  return divRoundHalfEvenBigInt(scaledNum, scaledDen);
}

/**
 * Computes the exact commissionable revenue basis after VAT/Tax and Apple/Google/MoR store fees.
 */
export function computeCommissionBasis(input: {
  grossMinor: number;
  taxMinor?: number;
  storeFeeMinor?: number;
  basis: CommissionBasis;
}): number {
  const gross = Math.max(0, input.grossMinor);
  const tax = Math.max(0, input.taxMinor ?? 0);
  const storeFee = Math.max(0, input.storeFeeMinor ?? 0);
  assertSafeMinor(gross, "grossMinor");
  assertSafeMinor(tax, "taxMinor");
  assertSafeMinor(storeFee, "storeFeeMinor");

  switch (input.basis) {
    case "gross":
      return gross;
    case "net_excl_tax":
      return Math.max(0, gross - tax);
    case "net_proceeds":
      return Math.max(0, gross - tax - storeFee);
  }
}

/**
 * Computes proportional commission clawback/reduction on a partial or full refund or credit note.
 */
export function computeProportionalRefundCommissionDelta(input: {
  originalOrderBasisMinor: number;
  cumulativeRefundedMinor: number;
  originalCommissionMinor: number;
  currentCommissionMinor: number;
}): { newEffectiveCommissionMinor: number; deltaReductionMinor: number } {
  const { originalOrderBasisMinor, cumulativeRefundedMinor, originalCommissionMinor, currentCommissionMinor } = input;
  assertSafeMinor(originalOrderBasisMinor, "originalOrderBasisMinor");
  assertSafeMinor(cumulativeRefundedMinor, "cumulativeRefundedMinor");
  assertSafeMinor(originalCommissionMinor, "originalCommissionMinor");
  assertSafeMinor(currentCommissionMinor, "currentCommissionMinor");

  if (originalOrderBasisMinor <= 0 || cumulativeRefundedMinor >= originalOrderBasisMinor) {
    return {
      newEffectiveCommissionMinor: 0,
      deltaReductionMinor: Math.max(0, currentCommissionMinor),
    };
  }
  const remainingBasis = Math.max(0, originalOrderBasisMinor - cumulativeRefundedMinor);
  const targetEffective = divRoundHalfEvenBigInt(
    BigInt(originalCommissionMinor) * BigInt(remainingBasis),
    BigInt(originalOrderBasisMinor),
  );
  const clampedTarget = Math.min(currentCommissionMinor, Math.max(0, targetEffective));
  return {
    newEffectiveCommissionMinor: clampedTarget,
    deltaReductionMinor: currentCommissionMinor - clampedTarget,
  };
}

export function formatMinorToMajorDecimal(amountMinor: number, currency: string): string {
  if (!Number.isFinite(amountMinor)) return "0";
  const exp = getCurrencyMinorExponent(currency);
  const rounded = Math.round(amountMinor);
  const sign = rounded < 0 ? "-" : "";
  const abs = Math.abs(rounded);
  if (exp === 0) {
    return `${sign}${abs}`;
  }
  const factor = 10 ** exp;
  const whole = Math.trunc(abs / factor);
  const frac = String(abs % factor).padStart(exp, "0");
  return `${sign}${whole}.${frac}`;
}

const PAYPAL_ZERO_DECIMAL_TWO_DEC_ISO_CURRENCIES = new Set(["HUF", "TWD"]);

/**
 * Formats an OpenFiliate ISO-4217 minor-unit amount into a PayPal REST Payouts `amount.value` string.
 * PayPal treats `HUF` and `TWD` (alongside `JPY`) as zero-decimal currencies and rejects `.00` strings.
 */
export function formatPayPalPayoutValue(amountMinor: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  if (PAYPAL_ZERO_DECIMAL_TWO_DEC_ISO_CURRENCIES.has(code)) {
    return String(Math.trunc(Math.round(amountMinor) / 100));
  }
  return formatMinorToMajorDecimal(amountMinor, code);
}

export function getCurrencyInputStep(currency: string): string {
  const exp = getCurrencyMinorExponent(currency);
  if (exp === 0) return "1";
  if (exp === 3) return "0.001";
  return "0.01";
}

export const currencyInputStep = getCurrencyInputStep;

export function minorToMajorInputString(amountMinor: number, currency: string): string {
  return formatMinorToMajorDecimal(amountMinor, currency);
}

export function majorInputToMinorUnits(rawMajor: string | number, currency: string): number {
  if (typeof rawMajor === "number") {
    return Number.isFinite(rawMajor) ? majorToMinorUnits(rawMajor, currency) : 0;
  }
  const cleaned = String(rawMajor ?? "")
    .trim()
    .replace(/,/g, "");
  if (!cleaned || cleaned === "-" || cleaned === "+" || cleaned === ".") {
    return 0;
  }
  const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(cleaned);
  if (match) {
    const exp = getCurrencyMinorExponent(currency);
    const sign = match[1] === "-" ? -1 : 1;
    const wholeStr = match[2] || "0";
    const fracRaw = match[3] || "";
    const paddedFrac = fracRaw.slice(0, exp).padEnd(exp, "0");
    const nextDigit = fracRaw.length > exp ? Number(fracRaw[exp]) : 0;
    let minorMag = Number(wholeStr) * 10 ** exp + (exp > 0 ? Number(paddedFrac) : 0);
    if (nextDigit >= 5) minorMag += 1;
    const result = sign * minorMag;
    if (Number.isSafeInteger(result)) {
      return result;
    }
  }
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? majorToMinorUnits(parsed, currency) : 0;
}

export function formatMinorCurrency(amountMinor: number, currency: string): string {
  const code = currency.trim().toUpperCase();
  const exp = getCurrencyMinorExponent(code);
  const value = amountMinor / 10 ** exp;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code === "USDC" ? "USD" : code,
      minimumFractionDigits: exp,
      maximumFractionDigits: exp,
    }).format(value);
  } catch {
    return `${value.toFixed(exp)} ${code}`;
  }
}
