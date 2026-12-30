# OpenFiliate Java SDK

Record sales and refunds and verify webhooks. Java 17+, no dependencies.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```kotlin
implementation("com.openfiliate:openfiliate-java:1.1.1")
```

## Use

```java
import com.openfiliate.sdk.OpenFiliateClient;

OpenFiliateClient of = new OpenFiliateClient(System.getenv("OPENFILIATE_SECRET_KEY"));

String conv = of.postJson("/v1/conversions", """
  {"programId":"prg_...","externalOrderId":"order_1001","customerExternalId":"user_42",
   "amountMinor":4900,"currency":"USD"}""", "order_1001");

// In your webhook handler
boolean ok = OpenFiliateClient.verifyWebhookSignature(rawBody, signatureHeader, webhookSecret, 300);
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-java)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
