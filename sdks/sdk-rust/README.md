# OpenFiliate Rust SDK

Record sales and verify webhooks. Async, built on reqwest with rustls.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
cargo add openfiliate
```

## Use

```rust,ignore
use openfiliate::{verify_webhook_signature, ConversionRequest, OpenFiliateClient};

let of = OpenFiliateClient::new(std::env::var("OPENFILIATE_SECRET_KEY")?, None);
let conv = of.try_record_conversion(&ConversionRequest {
    program_id: "prg_...", idempotency_key: "order_1001", external_order_id: "order_1001",
    customer_external_id: "user_42", amount_minor: 4900, currency: "USD",
    click_id: click_id.as_deref(), coupon_code: None,
}).await?;

// In your webhook handler
let ok = verify_webhook_signature(&raw_body, signature_header, &webhook_secret, 300);
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-rust)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
