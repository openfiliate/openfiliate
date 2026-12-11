# OpenFiliate Python Server SDK (`openfiliate`)

Official Python 3.9+ Server SDK for OpenFiliate — first-party web affiliate links, linkless web & iOS/Android creator promo codes, raw-body `OpenFiliate-Signature` HMAC-SHA256 webhook verification, and double-entry ledger payouts.

## Installation

```bash
pip install openfiliate
```

## Quickstart (FastAPI / Django / Flask)

```python
import os
from openfiliate import OpenFiliateClient, read_attribution_cookies, verify_and_parse_webhook

client = OpenFiliateClient(os.environ["OPENFILIATE_SECRET_KEY"])

# 1. Read first-party _of_clk and _of_cpn cookies on checkout or signup:
cookies = read_attribution_cookies(request.headers.get("cookie"))

# 2. Record an idempotent conversion in minor currency units ($99.00 USD = 9900):
client.conversions.create(
    program_id="prg_flagship",
    idempotency_key="stripe_in_1Pq99",
    external_order_id="in_1Pq99",
    customer_external_id="cus_42",
    amount_minor=9900,
    tax_amount_minor=900,
    currency="USD",
    click_id=cookies.click_id,
    coupon_code=cookies.coupon_code,
)

# 3. Verify inbound OpenFiliate webhooks against raw unparsed request bytes:
event = verify_and_parse_webhook(
    raw_body_bytes,
    request.headers.get("OpenFiliate-Signature"),
    os.environ["OPENFILIATE_WEBHOOK_SECRET"],
)
```

## Errors, refunds and transport (1.1.1)

- Failed calls raise `OpenFiliateApiError` with `status`, `code`, `api_message`, `request_id` and `doc_url` (message text unchanged).
- `client.conversions.refund(...)` requires `reason` (3-500 characters) and raises `ValueError` before sending a request without one. Pass `external_refund_id=` (your provider's refund id) so a retried partial refund is applied once.
- `base_url` must be `https://` (plain `http://` is allowed only for localhost), and redirects are never followed.
- Pass the raw request body to `verify_and_parse_webhook`, not re-serialized JSON.
