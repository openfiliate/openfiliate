# OpenFiliate Server SDK

Record sales and refunds, set first-party tracking cookies and verify webhooks. Runs on Node.js 20+, Cloudflare Workers, Bun and Deno, with no dependencies.

[OpenFiliate](https://openfiliate.com) runs affiliate, referral and creator programs. Use it hosted or [self-host it](https://github.com/openfiliate/openfiliate).

## Install

```bash
npm install @openfiliate/sdk-server
```

## Use

```ts
import { OpenFiliateServer } from "@openfiliate/sdk-server";

const of = new OpenFiliateServer({ secretKey: process.env.OPENFILIATE_SECRET_KEY! });

const { clickId, couponCode } = of.readAttributionCookies(request);
await of.trackSale({
  programId: "prg_...", orderId: "order_1001", customerId: "user_42",
  amountMinor: 4900, currency: "USD", clickId, couponCode,
});

// In your webhook route
const event = await of.webhooks.verifyAndParse(
  await request.text(),
  request.headers.get("OpenFiliate-Signature"),
  process.env.OPENFILIATE_WEBHOOK_SECRET!,
);
```

## Good to know

- Use a secret key (`of_sk_...`) only on your server. Keys starting with `of_sk_test_` record test data.
- Amounts are in minor units: `4900` is $49.00.
- Send the same idempotency key again to retry safely: the sale is recorded once.
- Country commission rules use `countryCode` on the sale, else the country of its click. Your server's own country is never used.
- `withTrackingCookie` sets no cookie for visitors who must be asked first (`of_c=1` in the address, or the API says so) until you pass `consentGiven: true`.
- Verify webhooks against the raw request body, before any JSON parsing.
- Self-hosting? Set the base URL to your own instance.

## Links

- [Guide](https://docs.openfiliate.com/sdk-node)
- [Source and issues](https://github.com/openfiliate/openfiliate)

MIT License
