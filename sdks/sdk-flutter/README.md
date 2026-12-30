# OpenFiliate Flutter SDK

Let people enter a partner's promo code in your Flutter app, and link their purchases to that partner. Works on iOS, Android and web.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
flutter pub add openfiliate_flutter
```

## Use

```dart
import 'package:openfiliate_flutter/openfiliate_flutter.dart';

final of = OpenFiliateFlutter(publishableKey: 'of_pk_live_...');
final res = await of.redeemCode(code: 'MAYA20', appUserId: currentUserId, platform: 'ios');
if (res.valid) {
  // Unlock the partner's offer, then buy through StoreKit, Play Billing or RevenueCat.
}
```

## Good to know

- Use only a publishable key (`of_pk_...`) in an app. The SDK refuses secret keys, because anyone can unpack an app and read them.
- If your program requires signed identify, compute `identitySignature` on your server and pass it along.
- Self-hosting? Set the endpoint to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-flutter)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
