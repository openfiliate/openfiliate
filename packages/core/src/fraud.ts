import { normalizeEmail } from "./crypto.js";

export const DEFAULT_COUPON_SCRAPER_DOMAINS = [
  "joinhoney.com",
  "honey.io",
  "retailmenot.com",
  "capitaloneshopping.com",
  "coupert.com",
  "promocodes.com",
  "slickdeals.net",
  "groupon.com",
  "wethrift.com",
  "simplycodes.com",
  "rakuten.com",
  "topcashback.com",
  "befrugal.com",
  "dontpayfull.com",
  "couponfollow.com",
  "dealspotr.com",
] as const;

export const COMMON_FREEMAIL_DOMAINS = new Set<string>([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.uk",
  "yahoo.co.jp",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "pm.me",
  "aol.com",
  "gmx.com",
  "gmx.de",
  "web.de",
  "mail.com",
  "yandex.com",
  "yandex.ru",
  "mail.ru",
  "qq.com",
  "163.com",
  "126.com",
  "naver.com",
  "daum.net",
  "zoho.com",
  "fastmail.com",
  "hey.com",
  "tuta.com",
  "tutanota.com",
]);

export interface FraudEvaluationInput {
  buyerEmail?: string | null;
  buyerExternalId?: string | null;
  buyerIpSubnet?: string | null;
  buyerCardFingerprint?: string | null;
  affiliateEmail: string;
  affiliateNormalizedEmail: string;
  affiliatePayoutEmail?: string | null;
  affiliatePayoutNormalizedEmail?: string | null;
  affiliateExternalId?: string | null;
  affiliateLastIpSubnet?: string | null;
  affiliateKnownCardFingerprints?: string[];
  sharedPayoutAffiliateIds?: string[];
  affiliateIsApprovedAgency?: boolean;
  referrerDomain?: string | null;
  landingUrl?: string | null;
  clickToConversionMs?: number | null;
  couponHourlyRedemptions?: number;
  couponHourlyClicks?: number;
  prohibitBrandBidding?: boolean;
  brandTerms?: string[];
  /** The program forbids partners from running paid social ads with their links (review only, never auto-rejected). */
  prohibitPaidSocialAds?: boolean;
  customBlockedReferrers?: string[];
  holdThreshold?: number; // Default 40
  autoRejectThreshold?: number; // Default 85
}

export interface FraudSignal {
  ruleCode: string;
  points: number;
  evidence: Record<string, unknown>;
}

export interface FraudEvaluationResult {
  riskScore: number; // Clamped 0..100
  decision: "pass" | "flagged_hold" | "auto_reject";
  signals: FraudSignal[];
}

export function evaluateConversionFraud(input: FraudEvaluationInput): FraudEvaluationResult {
  const signals: FraudSignal[] = [];

  // 1. Direct Self-Referral: Email Match (partner login email OR payout destination email, normalized dots + +tags)
  if (input.buyerEmail) {
    const buyerNorm = normalizeEmail(input.buyerEmail);
    const payoutNorm = input.affiliatePayoutNormalizedEmail
      ? input.affiliatePayoutNormalizedEmail
      : input.affiliatePayoutEmail && input.affiliatePayoutEmail.includes("@")
        ? normalizeEmail(input.affiliatePayoutEmail)
        : null;
    if (
      buyerNorm === input.affiliateNormalizedEmail ||
      buyerNorm === normalizeEmail(input.affiliateEmail) ||
      (payoutNorm !== null && buyerNorm === payoutNorm)
    ) {
      signals.push({
        ruleCode: "self_referral_email",
        points: 100,
        evidence: {
          matchedNormalizedEmail: buyerNorm,
          matchedVia: payoutNorm !== null && buyerNorm === payoutNorm && buyerNorm !== input.affiliateNormalizedEmail ? "payout_email" : "account_email",
        },
      });
    } else if (!input.affiliateIsApprovedAgency) {
      // 1b. B2B Corporate Email Domain Self-Referral (colleague buying via coworker's affiliate link)
      const buyerAt = buyerNorm.lastIndexOf("@");
      const affNorm = input.affiliateNormalizedEmail || normalizeEmail(input.affiliateEmail);
      const affAt = affNorm.lastIndexOf("@");
      if (buyerAt > 0 && affAt > 0) {
        const buyerDomain = buyerNorm.slice(buyerAt + 1);
        const affDomain = affNorm.slice(affAt + 1);
        if (
          buyerDomain &&
          buyerDomain === affDomain &&
          !COMMON_FREEMAIL_DOMAINS.has(buyerDomain) &&
          !buyerDomain.endsWith(".invalid")
        ) {
          signals.push({
            ruleCode: "self_referral_company_domain",
            points: 70,
            evidence: { matchedCompanyDomain: buyerDomain },
          });
        }
      }
    }
  }

  // 2. Direct Self-Referral: External ID or Stripe Card Fingerprint
  if (input.buyerExternalId && input.affiliateExternalId && input.buyerExternalId === input.affiliateExternalId) {
    signals.push({
      ruleCode: "self_referral_customer_id",
      points: 100,
      evidence: { externalId: input.buyerExternalId },
    });
  }
  if (
    input.buyerCardFingerprint &&
    input.affiliateKnownCardFingerprints?.includes(input.buyerCardFingerprint)
  ) {
    signals.push({
      ruleCode: "self_referral_card_fingerprint",
      points: 100,
      evidence: { cardFingerprint: input.buyerCardFingerprint },
    });
  }

  // 3. Household / Office Network IP Subnet Match (+65 -> FlaggedHold)
  if (input.buyerIpSubnet && input.affiliateLastIpSubnet && input.buyerIpSubnet === input.affiliateLastIpSubnet) {
    signals.push({
      ruleCode: "self_referral_ip_subnet",
      points: 65,
      evidence: { matchedSubnet: input.buyerIpSubnet },
    });
  }

  // 4. Coupon Scraper / Browser Extension Leakage (+75)
  const blockedReferrers = new Set<string>([
    ...DEFAULT_COUPON_SCRAPER_DOMAINS,
    ...(input.customBlockedReferrers ?? []).map((d) => d.toLowerCase()),
  ]);
  if (input.referrerDomain) {
    const ref = input.referrerDomain.toLowerCase();
    for (const blocked of blockedReferrers) {
      if (ref === blocked || ref.endsWith(`.${blocked}`)) {
        signals.push({
          ruleCode: "coupon_scraper_referrer",
          points: 75,
          evidence: { referrerDomain: ref, matchedRule: blocked },
        });
        break;
      }
    }
  }

  // 5. Zero-Click Coupon Redemption Velocity Spike (+75)
  if (
    (input.couponHourlyRedemptions ?? 0) >= 25 &&
    (input.couponHourlyClicks ?? 0) < 2
  ) {
    signals.push({
      ruleCode: "coupon_velocity_leak_spike",
      points: 75,
      evidence: {
        hourlyRedemptions: input.couponHourlyRedemptions,
        hourlyClicks: input.couponHourlyClicks ?? 0,
      },
    });
  }

  // 6. Cookie-Stuffing / Instant Bot Conversion (< 2s) (+85)
  if (input.clickToConversionMs != null && input.clickToConversionMs >= 0 && input.clickToConversionMs < 2000) {
    signals.push({
      ruleCode: "click_to_conversion_too_fast",
      points: 85,
      evidence: { clickToConversionMs: input.clickToConversionMs },
    });
  }

  // 7. Paid-Search Brand Bidding (TM+ Abuse) (+70)
  // Inspect ONLY ad/search query parameters (never the merchant's own hostname/path!)
  if (input.prohibitBrandBidding && input.landingUrl && input.brandTerms && input.brandTerms.length > 0) {
    try {
      const parsedUrl = new URL(input.landingUrl, "https://landing.local");
      const sp = parsedUrl.searchParams;
      const medium = (sp.get("utm_medium") ?? "").toLowerCase();
      const isPaidSearch =
        medium === "cpc" ||
        medium === "ppc" ||
        medium === "sem" ||
        medium === "paidsearch" ||
        medium === "paid_search" ||
        sp.has("gclid") ||
        sp.has("gbraid") ||
        sp.has("wbraid") ||
        sp.has("msclkid") ||
        sp.has("gad_source");
      if (isPaidSearch) {
        const searchCandidateValues = [
          sp.get("utm_term"),
          sp.get("utm_campaign"),
          sp.get("utm_content"),
          sp.get("q"),
          sp.get("query"),
          sp.get("keyword"),
          sp.get("kwd"),
          sp.get("p"),
          sp.get("hsa_kw"),
        ]
          .filter((v): v is string => Boolean(v && v.trim()))
          .map((v) => v.replace(/\+/g, " ").toLowerCase());
        const nonEmptyBrandTerms = input.brandTerms
          .map((t) => t.trim().toLowerCase())
          .filter(Boolean);
        const matchedTerm = nonEmptyBrandTerms.find((term) =>
          searchCandidateValues.some((val) => val.includes(term)),
        );
        if (matchedTerm) {
          signals.push({
            ruleCode: "paid_search_brand_bidding",
            points: 70,
            evidence: { landingUrl: input.landingUrl, matchedTerm },
          });
        }
      }
    } catch {
      // Ignore malformed landingUrl
    }
  }

  // 7b. Paid-social ad click on a program that forbids paid ads (+60, review only).
  if (input.prohibitPaidSocialAds && input.landingUrl) {
    const hit = detectPaidSocialAdClick(input.landingUrl);
    if (hit) {
      signals.push({
        ruleCode: PAID_SOCIAL_AD_RULE,
        points: 60,
        evidence: { platform: hit.platform, matchedParam: hit.matchedParam, landingUrl: input.landingUrl.slice(0, 512) },
      });
    }
  }

  // 8. Multi-Account Payout Destination Ring (+85)
  // Flags affiliates sharing an identical payout account/email with another affiliate in the workspace
  if (input.sharedPayoutAffiliateIds && input.sharedPayoutAffiliateIds.length > 0) {
    signals.push({
      ruleCode: "shared_payout_destination",
      points: 85,
      evidence: {
        sharedAffiliateIds: input.sharedPayoutAffiliateIds.slice(0, 10),
        sharedCount: input.sharedPayoutAffiliateIds.length,
      },
    });
  }

  return scoreFraudSignals(signals, input);
}

/**
 * Risk score (0..100) and decision for a set of signals. Policy signals (paid ads against the program's
 * terms) only ever send an order to review: when the other signals alone would not reject it, a person
 * decides.
 */
export function scoreFraudSignals(
  signals: FraudSignal[],
  thresholds: { holdThreshold?: number; autoRejectThreshold?: number } = {},
): FraudEvaluationResult {
  const riskScore = Math.min(100, signals.reduce((acc, s) => acc + s.points, 0));
  const holdThreshold = thresholds.holdThreshold ?? 40;
  const autoRejectThreshold = thresholds.autoRejectThreshold ?? 85;
  let decision: FraudEvaluationResult["decision"] =
    riskScore >= autoRejectThreshold ? "auto_reject" : riskScore >= holdThreshold ? "flagged_hold" : "pass";
  if (decision === "auto_reject") {
    const withoutReviewOnly = signals.filter((s) => !REVIEW_ONLY_RULES.has(s.ruleCode)).reduce((acc, s) => acc + s.points, 0);
    if (withoutReviewOnly < autoRejectThreshold) decision = "flagged_hold";
  }
  return { riskScore, decision, signals };
}

export const PAID_SOCIAL_AD_RULE = "paid_social_ad_click";
const REVIEW_ONLY_RULES = new Set<string>([PAID_SOCIAL_AD_RULE]);

/**
 * Click ids the ad networks append only to clicks on their paid ads (lower-cased parameter name →
 * platform). `fbclid` is deliberately absent: Facebook and Instagram add it to organic link clicks too.
 * Google/Microsoft search ids (`gclid`, `gbraid`, `wbraid`, `msclkid`) are the brand-bidding rule's.
 */
export const PAID_SOCIAL_CLICK_ID_PARAMS: Readonly<Record<string, string>> = {
  ttclid: "tiktok",
  twclid: "x",
  li_fat_id: "linkedin",
  rdt_cid: "reddit",
  sccid: "snapchat",
  epik: "pinterest",
};

const SOCIAL_UTM_SOURCES: Readonly<Record<string, string>> = {
  facebook: "meta",
  fb: "meta",
  "facebook.com": "meta",
  instagram: "meta",
  ig: "meta",
  "instagram.com": "meta",
  meta: "meta",
  messenger: "meta",
  threads: "meta",
  tiktok: "tiktok",
  "tiktok.com": "tiktok",
  x: "x",
  twitter: "x",
  "twitter.com": "x",
  "x.com": "x",
  linkedin: "linkedin",
  "linkedin.com": "linkedin",
  reddit: "reddit",
  "reddit.com": "reddit",
  snapchat: "snapchat",
  snap: "snapchat",
  pinterest: "pinterest",
  "pinterest.com": "pinterest",
};

/** utm_medium values that mean "a paid ad" (normalized: lower case, spaces and dashes as underscores). */
const PAID_UTM_MEDIUMS = new Set<string>([
  "paid",
  "paid_social",
  "paidsocial",
  "social_paid",
  "socialpaid",
  "paid_media",
  "cpc",
  "ppc",
  "cpm",
  "cpv",
  "cpa",
  "ads",
  "ad",
  "paid_ads",
  "sponsored",
]);

/**
 * Whether a landing URL came from a click on a paid social ad: an ad-only click id (`ttclid`, `twclid`,
 * `li_fat_id`, `rdt_cid`, `ScCid`, `epik`), or a paid `utm_medium` with a social `utm_source`
 * (`utm_medium=paid_social` counts on its own). Only query parameters are read, never the host or path.
 */
export function detectPaidSocialAdClick(landingUrl: string): { platform: string; matchedParam: string } | null {
  let sp: URLSearchParams;
  try {
    sp = new URL(landingUrl, "https://landing.local").searchParams;
  } catch {
    return null;
  }
  // Every value of every parameter (case-insensitive name): a repeated parameter such as
  // `?ttclid=&ttclid=abc` or `?utm_medium=organic&utm_medium=paid_social` must not hide the ad click.
  const params = new Map<string, string[]>();
  sp.forEach((v, k) => {
    const key = k.trim().toLowerCase();
    const list = params.get(key) ?? [];
    list.push(v.trim());
    params.set(key, list);
  });
  const valuesOf = (key: string) => params.get(key) ?? [];
  for (const [param, platform] of Object.entries(PAID_SOCIAL_CLICK_ID_PARAMS)) {
    if (valuesOf(param).some((v) => v)) return { platform, matchedParam: param };
  }
  const norm = (v: string) => v.toLowerCase().replace(/[\s-]+/g, "_");
  const mediums = [...new Set(valuesOf("utm_medium").map(norm))].filter((m) => m && PAID_UTM_MEDIUMS.has(m));
  if (mediums.length === 0) return null;
  const sources = [...new Set(valuesOf("utm_source").map((v) => norm(v).replace(/^www\./, "")))];
  for (const medium of mediums) {
    for (const source of sources) {
      const platform = SOCIAL_UTM_SOURCES[source] ?? null;
      if (platform) return { platform, matchedParam: `utm_medium=${medium}&utm_source=${source}` };
    }
  }
  const socialMedium = mediums.find((m) => m === "paid_social" || m === "paidsocial" || m === "social_paid" || m === "socialpaid");
  if (socialMedium) return { platform: sources.find((s) => s) || "unknown", matchedParam: `utm_medium=${socialMedium}` };
  return null;
}
