# Mobile IAP Store Webhook & Net-Proceeds Reference

## Store Fee Basis Points (`store_fee_bps`)
- **Apple App Store Small Business Program / Year 2+ Subscriptions**: `1500` bps (`15%`)
- **Standard Apple App Store / Google Play Year 1**: `3000` bps (`30%`)
- **Google Play Subscriptions / Reduced Tier**: `1500` bps (`15%`)

## Server-to-Server Mobile Webhook Receivers
Connect each source under Console → **Integrations**; the console shows its webhook URL
`https://app.openfiliate.com/v1/ingest/<provider>/<token>` (self-hosted: your instance origin).

1. **RevenueCat** (`revenuecat`):
   - Set the `Authorization` header value shown in the console in RevenueCat's webhook settings.
   - Events handled: `INITIAL_PURCHASE` (skips the `TRIAL` period until the paid `NORMAL` conversion), `RENEWAL`, `NON_RENEWING_PURCHASE`, `CANCELLATION`, `EXPIRATION`, `UNCANCELLATION`, `BILLING_ISSUE`. Sandbox events stay in test mode.
2. **Apple App Store Server Notifications V2** (`apple_app_store`):
   - Verifies Apple's `signedPayload` JWS certificate chain (`x5c`) rooted at Apple Root CA - G3.
   - Matches the `appAccountToken` UUID or the redeemed promo-code binding.
3. **Google Play Real-Time Developer Notifications** (`google_play`):
   - Matches `obfuscatedExternalAccountId` or the `appUserId` bound during `POST /v1/sdk/coupons/redeem`.
4. **Adapty** (`adapty`):
   - Verifies the shared webhook secret and maps `profile_id` / customer user id to redeemed creator codes.

Paywall SDKs without a connector (for example Superwall): use `mobileOfferingKey` from the redemption to pick the
offer, and let the store, RevenueCat or Adapty connector record the purchase.
