---
name: openfiliate-mobile-iap
description: Implement OpenFiliate creator promo codes in iOS and Android apps (StoreKit 2, Google Play Billing, RevenueCat, Adapty, React Native, Flutter) with server-verified store webhooks and automatic 15%/30% store-fee deduction. Use when adding creator, influencer or affiliate attribution to a mobile app or paywall.
license: ELv2
compatibility: iOS 15+ (StoreKit 2), Android BillingClient v6+, RevenueCat, Adapty, React Native, Flutter
metadata:
  author: openfiliate
  version: "1.4.0"
  docs: "https://docs.openfiliate.com/mobile.md"
---

# Implement Post-ATT iOS & Android Creator Promo Codes

Mobile creators on TikTok, Reels, and YouTube Shorts drive conversions via **spoken promo codes** (e.g., `MAYA20`), while Apple restricts custom App Store offer codes and ATT blocks cross-app device fingerprinting. OpenFiliate pairs instant in-app code redemption with server-verified IAP renewal & refund webhooks.

## 1. Architecture Flow (Zero Fingerprinting, Zero Store-Fee Overpayment)

1. **In-App Code Entry**: User enters creator code `MAYA20` on your onboarding or paywall screen.
2. **Atomic Validation & Binding**: App calls `POST https://t.openfiliate.com/v1/sdk/coupons/redeem` with `{ code, appUserId, platform }`.
   - Checks that the code is active and within its limits, and links `appUserId` to the creator for this purchase and every renewal.
   - Returns the offer to show: `mobileOfferingKey` (RevenueCat offering or Adapty placement), `appleOfferIdentifier` (App Store offer) and `googlePlayOfferId` (Google Play offer). The code's own offer wins; otherwise it is the program's. All are `null` when the brand gives no in-app discount: show the normal paywall.
3. **Server-Verified IAP Settlement**:
   - Connect RevenueCat, Adapty, Apple App Store Server Notifications V2 (JWS) or Google Play RTDN under Console → **Integrations**. Each connector gets its own webhook URL (`https://app.openfiliate.com/v1/ingest/<provider>/<token>`); paste it into the store or RevenueCat settings.
   - OpenFiliate deducts **15%** (Small Business Program) or **30%** (standard store fee) + VAT before computing creator commission (when the program's `commissionBasis` is `net_proceeds`, the default; `net_excl_tax` and `gross` keep the store fee in), credits renewals, skips free trials until the paid conversion, and claws back refunds.

## Ground rules (read first)

- **Sign in with the CLI, not pasted keys**: `npx @openfiliate/cli@latest login` opens a browser and signs in to OpenFiliate Cloud with OAuth; nothing is copied into code or chat. Where no browser can open (SSH, containers, a remote agent sandbox) it switches to device sign-in by itself (or pass `--device`): it prints a page and a code, plus one JSON line on stderr (`"status":"action_required"`) — show the user that page and code, and wait while they approve. No account yet? `npx @openfiliate/cli@latest sandbox create` makes a test-only workspace with no sign-up: build against it and give the user the claim link it prints so they can keep it (unclaimed sandboxes are erased after 7 days). `npx @openfiliate/cli@latest doctor` checks the setup. No CLI available? Ask the user to create a **test** secret key under **Settings** → **Developers** and put it in the server's environment as `OPENFILIATE_SECRET_KEY`. Never ask them to paste a key into the conversation.
- **Test mode first**: test keys (`of_pk_test_…`, `of_sk_test_…`) keep data apart from live data and never pay anyone. Switch to live keys only when the user asks.
- **Secret keys stay on the server**: browser and mobile code may use only a publishable key (`of_pk_…`). Never put `of_sk_…` in client code, `NEXT_PUBLIC_*`/`VITE_*` variables, the repo, or logs.
- **Money is integer minor units** (`4900` = $49.00). **Every sale carries an `Idempotency-Key`** (the upstream order or invoice id) so retries never count twice.
- **Verify webhook signatures** on the raw request body before trusting an event (skill `openfiliate-webhooks-s2s`).
- Errors are `{ "error": { "code", "message", "retryable", "next_step", "doc_url", "request_id" } }`: do what `next_step` says (more at `doc_url`), retry unchanged only when `retryable` is true, and quote `request_id` when reporting a problem. Every code: `https://docs.openfiliate.com/errors.md`. Scopes per route: `https://docs.openfiliate.com/scopes.md`. `GET https://app.openfiliate.com/v1/whoami` shows which workspace, mode and scopes a credential has.
- OAuth tokens (CLI, MCP) can reach live data: send `X-OpenFiliate-Env: test` with API calls made under one until the user goes live. Test keys are always test mode.

## 2. Client Redemption Implementation

### Swift / iOS (StoreKit 2 + RevenueCat)
```swift
import Foundation

struct RedeemResponse: Decodable {
  let valid: Bool
  let code: String?        // absent when valid == false
  let reason: String?      // why redemption failed, when valid == false
  let buyerDiscountLabel: String?
  let mobileOfferingKey: String?
  let appleOfferIdentifier: String?
  let appleAppAccountTokenUuid: String? // pass to StoreKit 2 as .appAccountToken
}

func redeemCreatorCode(_ rawCode: String, appUserId: String) async throws -> RedeemResponse {
  var req = URLRequest(url: URL(string: "https://t.openfiliate.com/v1/sdk/coupons/redeem")!)
  req.httpMethod = "POST"
  req.setValue("application/json", forHTTPHeaderField: "Content-Type")
  req.setValue("of_pk_test_YOUR_TEST_PUBLISHABLE_KEY", forHTTPHeaderField: "X-OpenFiliate-Publishable-Key") // live key only at release
  let body: [String: Any] = [
    "code": rawCode.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
    "appUserId": appUserId,
    "platform": "ios"
  ]
  req.httpBody = try JSONSerialization.data(withJSONObject: body)
  let (data, _) = try await URLSession.shared.data(for: req)
  return try JSONDecoder().decode(RedeemResponse.self, from: data)
}
```

### React Native / Expo / TypeScript (`@openfiliate/sdk-mobile`)
```ts
import { OpenFiliateMobile } from "@openfiliate/sdk-mobile";
import { Platform } from "react-native";
import Purchases from "react-native-purchases";

const ofMobile = new OpenFiliateMobile({
  publishableKey: "of_pk_test_YOUR_TEST_PUBLISHABLE_KEY", // live key only at release
  endpoint: "https://t.openfiliate.com",
});

export async function applyCreatorPromoCode(code: string, appUserId: string) {
  const res = await ofMobile.redeemCode({ code, appUserId, platform: Platform.OS === "android" ? "android" : "ios" });
  if (!res.valid) throw new Error(res.reason ?? "Invalid or expired creator code");

  // RevenueCat sends these with every webhook, so the sale finds the creator:
  if (res.rewardPayload?.subscriberAttributes) {
    await Purchases.setAttributes(res.rewardPayload.subscriberAttributes);
  }

  const offerings = await Purchases.getOfferings();
  const key = res.mobileOfferingKey; // null when the brand gives no in-app discount
  return (key ? offerings.all[key] : null) ?? offerings.current;
}
```

## 3. Critical Guardrails

- **One offer for all creators**: Create ONE store offer and set it on the program (console → program settings → **Mobile app**, or `PATCH https://app.openfiliate.com/v1/programs/{programId}` with `mobileOfferingKey`, `appleOfferIdentifier`, `googlePlayOfferId`). The typed code decides who is credited. Never create one store offer code per creator: Apple allows only a few active offers per subscription and reports the offer's name, not the code.
- **Where to ask**: a "creator code" field in onboarding before the paywall, on the paywall, and in settings. A purchase made up to one hour before the code was typed is credited too.
- **Refused codes**: `valid: false` comes with `reason`: `not_found`, `inactive`, `rotated`, `expired`, `max_redemptions_reached`, `customer_not_eligible`, `program_inactive` or `rate_limited` (429). Show a message for each and let people continue without a code.
- **Consistent `appUserId`**: Pass the exact same `appUserId` to `redeemCode()` and to RevenueCat / StoreKit `appAccountToken` (UUID) / Play `obfuscatedAccountId`.
- **Signed Identify**: If the program requires signed identify (`GET https://app.openfiliate.com/v1/programs/{programId}/identify-settings` returns `required: true`), add `identitySignature` (hex HMAC-SHA256 of `appUserId` with the identify secret, fetched from your backend) to real redemptions, or they fail with `401 identity_verification_failed`. `dryRun: true` checks need no signature.
- **Store Fees**: Send the store's cut with each conversion as `storeFeeAmountMinor` (15% under the Small Business Program, otherwise 30%) — or let the Apple/Google ingest webhooks compute it — so commissions use net proceeds after Apple/Google's share.
- **Verify in test mode**: redeem a test partner's code with the test publishable key, make a sandbox purchase (Apple sandbox / Play test track / RevenueCat sandbox), and confirm it with `GET https://app.openfiliate.com/v1/conversions`. Sandbox store events land in test mode only. Then run `npx @openfiliate/cli@latest doctor`.
- **Full Reference**: Read `https://docs.openfiliate.com/mobile.md`, `https://docs.openfiliate.com/app-store.md`, `https://docs.openfiliate.com/google-play.md` and `https://docs.openfiliate.com/revenuecat.md` for Apple JWS verification and Google Play RTDN setup.
