import type { FieldError } from "./validation.js";

/**
 * What an app shows a buyer who typed a partner's code: the paywall offering, the App Store offer and the Google
 * Play offer. Apple allows a handful of active offers per subscription, so most brands have one discount for all
 * partners: it is set once on the program, and a code only needs its own when that partner gives something else.
 */
export interface AppOffers {
  mobileOfferingKey: string | null;
  appleOfferIdentifier: string | null;
  googlePlayOfferId: string | null;
}

interface OfferColumns {
  mobile_offering_key?: string | null;
  apple_offer_identifier?: string | null;
  google_play_offer_id?: string | null;
}

/**
 * Names codes were once issued with although nobody had set up such an offering. Apps may have created one under
 * that name since, so it is still sent, until the program says what its offer is.
 */
const PLACEHOLDER_OFFERING_KEYS = new Set(["creator_default_offer", "creator_mcp_offer", "creator_welcome_offer"]);

/** The offers for one code: its own, else the program's. */
export function appOffersOf(coupon: OfferColumns, program?: OfferColumns | null): AppOffers {
  const ownKey = coupon.mobile_offering_key ?? null;
  const programKey = program?.mobile_offering_key ?? null;
  return {
    mobileOfferingKey: ownKey && !(programKey && PLACEHOLDER_OFFERING_KEYS.has(ownKey)) ? ownKey : programKey,
    appleOfferIdentifier: coupon.apple_offer_identifier ?? program?.apple_offer_identifier ?? null,
    googlePlayOfferId: coupon.google_play_offer_id ?? program?.google_play_offer_id ?? null,
  };
}

const OFFER_FIELDS = ["mobileOfferingKey", "appleOfferIdentifier", "googlePlayOfferId"] as const;

/** The offer fields a request names: an empty text or null removes one, a field left out stays as it is. */
export function readAppOffers(body: Partial<Record<(typeof OFFER_FIELDS)[number], unknown>>): { offers: Partial<AppOffers>; errors: FieldError[] } {
  const offers: Partial<AppOffers> = {};
  const errors: FieldError[] = [];
  for (const field of OFFER_FIELDS) {
    const raw = body[field];
    if (raw === undefined) continue;
    const value = typeof raw === "string" ? raw.trim() : raw;
    if (value === null || value === "") offers[field] = null;
    // Names from RevenueCat, App Store Connect and the Play Console: free text there, one line here.
    // eslint-disable-next-line no-control-regex
    else if (typeof value === "string" && value.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value)) offers[field] = value;
    else errors.push({ field, message: `${field} must be a text of up to 128 characters, or null to remove it` });
  }
  return { offers, errors };
}
