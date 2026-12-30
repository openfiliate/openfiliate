# OpenFiliate Swift SDK

Let people enter a partner's promo code in your iOS or macOS app, and link StoreKit 2 purchases to that partner. iOS 15+, macOS 13+, no advertising ID.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

In Xcode: File → Add Package Dependencies, then `https://github.com/openfiliate/openfiliate-swift`. Or in `Package.swift`:

```swift
.package(url: "https://github.com/openfiliate/openfiliate-swift", from: "1.1.1")
```

Add the product `OpenFiliateKit` to your target.

## Use

```swift
import OpenFiliateKit
import StoreKit

let of = OpenFiliateMobileClient(publishableKey: "of_pk_live_...")
let res = try await of.redeemCode("MAYA20", appUserId: currentUserId)

var options: Set<Product.PurchaseOption> = []
if let token = res.appleAppAccountTokenUuid.flatMap(UUID.init(uuidString:)) {
    options.insert(.appAccountToken(token))
}
let result = try await product.purchase(options: options)
```

## Good to know

- Use only a publishable key (`of_pk_...`) in an app. The SDK refuses secret keys, because anyone can unpack an app and read them.
- If your program requires signed identify, compute `identitySignature` on your server and pass it along.
- Self-hosting? Set the endpoint to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-swift)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
