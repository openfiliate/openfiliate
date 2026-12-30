# OpenFiliate .NET SDK

Record sales and verify webhooks. .NET 8+, no dependencies.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
dotnet add package OpenFiliate.Sdk
```

## Use

```csharp
using OpenFiliate.Sdk;

var of = new OpenFiliateClient(Environment.GetEnvironmentVariable("OPENFILIATE_SECRET_KEY")!);
var conv = await of.RecordConversionAsync(new {
    programId = "prg_...", externalOrderId = "order_1001", customerExternalId = "user_42",
    amountMinor = 4900, currency = "USD", clickId = Request.Cookies["_of_clk"],
}, idempotencyKey: "order_1001");

// In your webhook endpoint
bool ok = OpenFiliateClient.VerifyWebhookSignature(rawBodyBytes, Request.Headers["OpenFiliate-Signature"], webhookSecret);
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-dotnet)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
