# OpenFiliate Go SDK

Record sales and refunds, read tracking cookies and verify webhooks. Standard library only.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
go get github.com/openfiliate/openfiliate-go
```

## Use

```go
import openfiliate "github.com/openfiliate/openfiliate-go"

client := openfiliate.NewClient(os.Getenv("OPENFILIATE_SECRET_KEY"))

attr := openfiliate.ReadAttributionCookies(r)
var conv map[string]any
err := client.RecordConversion(ctx, openfiliate.ConversionInput{
	ProgramID: "prg_...", IdempotencyKey: "order_1001", ExternalOrderID: "order_1001",
	CustomerExternalID: "user_42", AmountMinor: 4900, Currency: "USD",
	ClickID: attr.ClickID, CouponCode: attr.CouponCode,
}, &conv)

// In your webhook handler
var event map[string]any
err = openfiliate.VerifyAndParseWebhook(rawBody, r.Header.Get("OpenFiliate-Signature"), webhookSecret, &event)
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-go)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
