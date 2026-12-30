# OpenFiliate PHP SDK

Record sales and refunds, read tracking cookies and verify webhooks. PHP 8.1+, no dependencies.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
composer require openfiliate/openfiliate-php
```

## Use

```php
use OpenFiliate\OpenFiliateClient;

$of = new OpenFiliateClient(getenv('OPENFILIATE_SECRET_KEY'));
$attr = OpenFiliateClient::readAttributionCookies($_COOKIE);

$conv = $of->recordConversion([
    'programId' => 'prg_...', 'idempotencyKey' => 'order_1001', 'externalOrderId' => 'order_1001',
    'customerExternalId' => 'user_42', 'amountMinor' => 4900, 'currency' => 'USD',
    'clickId' => $attr['clickId'], 'couponCode' => $attr['couponCode'],
]);

// In your webhook route
$event = OpenFiliateClient::verifyAndParseWebhook(
    file_get_contents('php://input'),
    $_SERVER['HTTP_OPENFILIATE_SIGNATURE'] ?? '',
    getenv('OPENFILIATE_WEBHOOK_SECRET'),
);
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-php)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
