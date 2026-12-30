# OpenFiliate React Native SDK

Let people enter a partner's promo code in your React Native or Expo app, and link their purchases to that partner. No native modules and no advertising ID.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
npm install @openfiliate/sdk-mobile
```

## Use

```ts
import { OpenFiliateMobile } from "@openfiliate/sdk-mobile";

const of = new OpenFiliateMobile({ publishableKey: "of_pk_live_..." });

const res = await of.redeemCoupon({ code: "MAYA20", appUserId, platform: "ios" });
if (!res.valid) throw new Error(res.reason ?? "Invalid code");
if (res.rewardPayload?.subscriberAttributes) {
  await Purchases.setAttributes(res.rewardPayload.subscriberAttributes); // RevenueCat
}
```

## Good to know

- Use only a publishable key (`of_pk_...`) in an app. The SDK refuses secret keys, because anyone can unpack an app and read them.
- If your program requires signed identify, compute `identitySignature` on your server and pass it along.
- Self-hosting? Set the endpoint to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-react-native)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
