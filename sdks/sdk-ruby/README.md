# OpenFiliate Ruby SDK

Record sales and refunds, read tracking cookies and verify webhooks. Ruby 3.0+, no dependencies.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
bundle add openfiliate
```

## Use

```ruby
client = OpenFiliate::Client.new(secret_key: ENV["OPENFILIATE_SECRET_KEY"])
attr = OpenFiliate::Client.read_attribution_cookies(cookies.to_h)

conv = client.record_conversion(
  program_id: "prg_...", idempotency_key: "order_1001", external_order_id: "order_1001",
  customer_external_id: current_user.id.to_s, amount_minor: 4900, currency: "USD",
  click_id: attr[:click_id], coupon_code: attr[:coupon_code]
)

# In your webhook controller
event = OpenFiliate::Webhook.verify_and_parse(
  request.raw_post, request.headers["OpenFiliate-Signature"], ENV["OPENFILIATE_WEBHOOK_SECRET"]
)
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-ruby)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
