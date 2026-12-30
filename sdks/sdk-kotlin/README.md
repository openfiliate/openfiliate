# OpenFiliate Android SDK

Let people enter a partner's promo code in your Android app, and link Google Play purchases to that partner. No advertising ID.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```kotlin
implementation("com.openfiliate:sdk-android:1.1.1")
```

## Use

```kotlin
import com.openfiliate.android.OpenFiliateAndroid

val of = OpenFiliateAndroid(publishableKey = "of_pk_live_...")
val redemption = of.redeemCode("MAYA20", appUserId = currentUserId)

val params = BillingFlowParams.newBuilder()
    .setProductDetailsParamsList(productDetailsParamsList)
    .setObfuscatedAccountId(OpenFiliateAndroid.deriveGoogleObfuscatedAccountId(currentUserId))
    .build()
billingClient.launchBillingFlow(activity, params)
```

## Good to know

- Use only a publishable key (`of_pk_...`) in an app. The SDK refuses secret keys, because anyone can unpack an app and read them.
- If your program requires signed identify, compute `identitySignature` on your server and pass it along.
- Self-hosting? Set the endpoint to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-kotlin)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
