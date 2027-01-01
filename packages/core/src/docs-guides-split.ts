/**
 * One article per payment provider and per SDK language. Generated content kept as data; see docs-catalog.ts
 * for the shared types. Keep every call here in step with the integrations and SDK sources.
 */
import type { DocGuideEntry } from "./docs-catalog.js";
import { sdkPageCallouts } from "./docs-callouts.js";
export { PROVIDER_GUIDE_IDS, SDK_GUIDE_IDS, SIGNUP_GUIDE_IDS } from "./docs-ids.js";


export const PROVIDER_GUIDES = [
  {
    "id": "polar",
    "aliases": [
      "polar.sh",
      "polar-sh"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Polar",
    "shortTitle": "Polar",
    "summary": "Credit Polar checkouts, subscriptions and discount codes to partners, with refunds taken back automatically.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Polar",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Polar**: say whether it's your live or sandbox account, and copy the receiving address.",
          "In Polar (Settings → Webhooks), add a webhook with that address, the format **Raw** and the events `order.paid`, `order.refunded`, `dispute.created`, `dispute.updated`, `subscription.past_due`, `subscription.canceled` and `subscription.revoked`. Paste its secret into the console. Polar signs with Standard Webhooks (`webhook-id`, `webhook-timestamp`, `webhook-signature`); requests that fail the check get 401.",
          "Switch the console to **test mode**, connect the provider's sandbox or test mode there, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out. When you go live, open the same connection, choose **Live account**, and paste the live account's secret. A program has one connection per provider, so this replaces the sandbox one."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "With `of.js` on your site, Polar checkout links (`polar.sh` and links with `data-of-checkout`) get `metadata[of_click_id]` added automatically. If your server creates the checkout through Polar's API, put `of_click_id` (read it with `OpenFiliate.getClickId()` in the browser, or `readAttributionCookies(request)` on the server) in the checkout `metadata`.",
          "Partner discount codes work without a click: the code the buyer used at checkout credits that partner. Create the discount in Polar with the same code you gave the partner in OpenFiliate."
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Refunds and chargebacks (`order.refunded`) take the commission back automatically: in full, or pro rata for a partial refund.",
          "A refund that arrives before the sale is held for 35 days and applied as soon as the sale is recorded.",
          "Polar is a merchant of record: the tax it collects is excluded before the commission is calculated."
        ],
        "table": {
          "headers": [
            "Polar event",
            "Recorded as"
          ],
          "rows": [
            [
              "`order.paid` (`order.created` when paid)",
              "Sale; later subscription cycles are renewals for the same partner"
            ],
            [
              "`order.refunded`",
              "Refund (commission taken back)"
            ],
            [
              "`dispute.created`, `dispute.updated`",
              "Chargeback (commission taken back, and given back if you win)"
            ],
            [
              "`subscription.canceled`, `subscription.revoked`",
              "Cancellation (no more renewal commissions)"
            ],
            [
              "`subscription.past_due`",
              "Payment failed (the customer shows as past due)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "paddle",
    "aliases": [
      "paddle-billing"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Paddle",
    "shortTitle": "Paddle",
    "summary": "Credit Paddle Billing transactions and renewals to partners using Paddle custom data, with adjustments clawed back.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Paddle",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Paddle** → copy the receiving address.",
          "In Paddle → Developer tools → Notifications, add a destination with that address and the events `transaction.completed`, `transaction.payment_failed`, `adjustment.created`, `adjustment.updated` and `subscription.canceled`. Copy the destination's secret key and paste it into the console.",
          "OpenFiliate checks the `Paddle-Signature` header (`ts=…;h1=…`, HMAC-SHA256 of `ts:body`) on every request.",
          "Switch the console to **test mode**, connect the provider's sandbox or test mode there, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out. When you go live, open the same connection, choose **Live account**, and paste the live account's secret. A program has one connection per provider, so this replaces the sandbox one. A Paddle sandbox notification destination has its own secret: connect it while the console is in test mode."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "With `of.js` on the page, Paddle.js buttons (`[data-paddle-product]`, `.paddle_button`) get `of_click_id` (and the partner's code as `of_coupon_code`) added to their custom data automatically. If you open checkout in code, pass it yourself:"
        ],
        "codeTabs": [
          {
            "lang": "javascript",
            "label": "Paddle.js",
            "filename": "checkout.js",
            "code": "Paddle.Checkout.open({\n  items: [{ priceId: \"pri_…\", quantity: 1 }],\n  customData: { of_click_id: OpenFiliate.getClickId() ?? \"\" },\n});"
          }
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Refunds and chargebacks (approved `adjustment.*`) take the commission back automatically: in full, or pro rata for a partial refund.",
          "A refund that arrives before the sale is held for 35 days and applied as soon as the sale is recorded.",
          "Paddle is a merchant of record: the tax it collects is excluded before the commission is calculated."
        ],
        "table": {
          "headers": [
            "Paddle event",
            "Recorded as"
          ],
          "rows": [
            [
              "`transaction.completed` (first payment)",
              "Sale"
            ],
            [
              "`transaction.completed` (`origin: subscription_recurring`)",
              "Renewal for the same partner"
            ],
            [
              "`adjustment.created` / `adjustment.updated` (refund or chargeback, approved)",
              "Refund or chargeback (commission taken back)"
            ],
            [
              "`subscription.canceled`",
              "Cancellation"
            ],
            [
              "`transaction.payment_failed`",
              "Payment failed (the customer shows as past due)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "lemonsqueezy",
    "aliases": [
      "lemon-squeezy",
      "lemon"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Lemon Squeezy",
    "shortTitle": "Lemon Squeezy",
    "summary": "Credit Lemon Squeezy orders and subscription payments to partners through checkout custom data.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Lemon Squeezy",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Lemon Squeezy** → copy the receiving address.",
          "In Lemon Squeezy → Settings → Webhooks, add it with a signing secret of your choice and the events `order_created`, `order_refunded`, `subscription_payment_success`, `subscription_payment_refunded`, `subscription_payment_failed`, `dispute_created`, `dispute_resolved`, `subscription_cancelled` and `subscription_expired`. Paste the same secret into the console.",
          "OpenFiliate checks the `X-Signature` header (HMAC-SHA256 of the raw body, hex). One connection covers both modes: events with `meta.test_mode: true` are recorded as test sales and never paid out. Use the same signing secret for your test and live webhooks.",
          "In Lemon Squeezy, turn on test mode, add the same webhook address there with the same signing secret, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "With `of.js` on your site, `lemonsqueezy.com/checkout/buy/…` links get `checkout[custom][of_click_id]` (and the partner code as `checkout[discount_code]`) added automatically. When your server creates a checkout through the API, add `of_click_id` to `checkout_data.custom`; it comes back in the webhook as `meta.custom_data`."
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Refunds and chargebacks (`order_refunded`, `subscription_payment_refunded`) take the commission back automatically: in full, or pro rata for a partial refund.",
          "A refund that arrives before the sale is held for 35 days and applied as soon as the sale is recorded."
        ],
        "table": {
          "headers": [
            "Lemon Squeezy event",
            "Recorded as"
          ],
          "rows": [
            [
              "`order_created`",
              "Sale"
            ],
            [
              "`subscription_payment_success`",
              "Renewal for the same partner"
            ],
            [
              "`order_refunded`, `subscription_payment_refunded`",
              "Refund (commission taken back)"
            ],
            [
              "`dispute_created`, `dispute_resolved`",
              "Chargeback (commission taken back, and given back if you win)"
            ],
            [
              "`subscription_cancelled`, `subscription_expired`",
              "Cancellation"
            ],
            [
              "`subscription_payment_failed`",
              "Payment failed (the customer shows as past due)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "chargebee",
    "aliases": [
      "chargebee-billing"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Chargebee",
    "shortTitle": "Chargebee",
    "summary": "Credit Chargebee subscriptions, renewals and invoices to partners; refunds and credit notes take the commission back once.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Chargebee",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Chargebee** → choose your live site or your test site → **Connect Chargebee**. Copy the webhook address, the username and the password (the password is shown once; **Create a new password** replaces it).",
          "In Chargebee → Settings → Configure Chargebee → Webhooks → **Add webhook**, paste the address, turn on **Protect webhook URL with basic authentication**, enter the username and password, and send the events `payment_succeeded`, `invoice_generated`, `subscription_created`, `payment_refunded`, `credit_note_created`, `subscription_cancelled` and `payment_failed`.",
          "Chargebee doesn't sign webhooks, so every request must carry that username and password (HTTP basic authentication); anything else is refused. Over the API, `POST /v1/connectors` with `\"provider\": \"chargebee\"` returns `basicAuth` once.",
          "Chargebee events don't say whether they come from a test site. Connect your test site (its address ends in `-test`) with the console in **test mode**, or with `config.envMode: \"test\"`: its sales are recorded as test sales and never paid out. A program has one Chargebee connection, so when you go live, open it again, choose your live site and update the webhook there.",
          "Recommended: add a read-only API key. In Chargebee → Settings → Configure Chargebee → API Keys → **Add API Key** → **Read-Only Key**; then in the console enter your site name (`acme` for `acme.chargebee.com`, `acme-test` for a test site) and the key, and choose **Save key** (over the API: `chargebeeApiKey` with `config.chargebeeSite`). Every event is then read back from Chargebee by its event id and only Chargebee's copy is recorded, so the webhook password alone can't create a sale; if Chargebee can't be reached, the delivery gets an error and Chargebee sends it again. The key is stored encrypted and never shown again; the console only shows whether it is set. Without a key, deliveries are checked with the username and password alone."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "Save the visitor's click id on the Chargebee customer or subscription when you create it: in `meta_data` as `of_click_id`, or in a custom field named `cf_of_click_id`. A partner's code works the same way with `of_coupon_code` (`cf_of_coupon_code`), and a referral handle with `of_referral_handle`. Coupons used on the subscription or invoice are matched to partner codes too, and later invoices of a customer who is already linked to a partner are credited without any of these. Only these documented custom fields are read (`cf_of_click_id`, `cf_of_coupon_code`, `cf_of_referral_handle`); other custom fields are ignored."
        ],
        "codeTabs": [
          {
            "lang": "javascript",
            "label": "Node.js",
            "filename": "subscribe.js",
            "code": "// Server side, when the customer subscribes (Chargebee Node.js SDK v3).\nawait chargebee.subscription.createWithItems(customerId, {\n  subscription_items: [{ item_price_id: \"pro-USD-monthly\" }],\n  meta_data: { of_click_id: req.body.of_click_id ?? \"\" }, // from OpenFiliate.getClickId() in the browser\n});"
          }
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Every event is processed once: Chargebee's event id stops retried deliveries from counting twice, and the invoice id stops `invoice_generated` and `payment_succeeded` from crediting the same invoice twice.",
          "A credit note and the refund paid from it take the commission back once (in full, or pro rata for part of the invoice), whichever arrives first. A refund that arrives before the sale is held for 35 days and applied as soon as the sale is recorded.",
          "Tax on the invoice is excluded before the commission is calculated."
        ],
        "table": {
          "headers": [
            "Chargebee event",
            "Recorded as"
          ],
          "rows": [
            [
              "`payment_succeeded` (first invoice)",
              "Sale"
            ],
            [
              "`payment_succeeded` (recurring invoice)",
              "Renewal for the same partner"
            ],
            [
              "`invoice_generated` (already paid)",
              "Sale (the same invoice is never counted twice)"
            ],
            [
              "`subscription_created`",
              "Links the customer to the partner (trial or sign-up)"
            ],
            [
              "`payment_refunded` / `credit_note_created`",
              "Refund (commission taken back)"
            ],
            [
              "`subscription_cancelled`",
              "Cancellation"
            ],
            [
              "`payment_failed`",
              "Failed payment"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "woocommerce",
    "aliases": [
      "wordpress",
      "woo"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "WordPress & WooCommerce",
    "shortTitle": "WooCommerce",
    "summary": "The OpenFiliate WordPress plugin credits WooCommerce orders and subscription renewals to partners and adds a partner portal to your site.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Install and connect",
        "paragraphs": [
          "The **OpenFiliate** WordPress plugin (slug `openfiliate`) sends paid orders from WooCommerce, Easy Digital Downloads and MemberPress to OpenFiliate so the right partner earns a commission, and sends refunds so commissions are reduced. It works with WooCommerce High-Performance Order Storage (HPOS), the Cart and Checkout blocks, the classic checkout and WooCommerce Subscriptions renewals.",
          "The plugin is free in the [WordPress.org plugin directory](https://wordpress.org/plugins/openfiliate/). Install it from **Plugins** → **Add New** by searching for \"OpenFiliate\", or download it from its WordPress.org page and upload the file."
        ],
        "steps": [
          "Install and activate the plugin: search for \"OpenFiliate\" under **Plugins** → **Add New**, or upload the downloaded file under **Plugins** → **Add New** → **Upload Plugin**, then install and activate it.",
          "Go to **Settings** → **OpenFiliate** and click **Connect with OpenFiliate**. Sign in to OpenFiliate and approve access; you are sent back to WordPress. Connecting uses OAuth 2.0 with PKCE, so there are no API keys to copy.",
          "Optional: click **Link WooCommerce** so OpenFiliate can create your partners' promo codes as WooCommerce coupons.",
          "If you haven't yet, set your program's commission under **Programs** → program settings → **Reward**. A sale that no commission rule covers earns nothing.",
          "Check it: place and pay for an order through a partner's link. It appears under **Orders** with the partner's commission, and in the WooCommerce orders list under **Referred by**. If it was only a test, cancel the commission in the order's OpenFiliate box or refund the order.",
          "Without the plugin (for example on a self-hosted instance): in WooCommerce → **Settings** → **Advanced** → **Webhooks**, add webhooks for **Order created** and **Order updated** pointing to the receiving address from **Integrations** → WooCommerce, and paste the webhook secret into the console. OpenFiliate checks `X-WC-Webhook-Signature` (HMAC-SHA256 of the raw body, base64). The referral then comes from the order's coupon code or from WooCommerce's order attribution (the page the shopper landed on)."
        ]
      },
      {
        "id": "referral",
        "heading": "How the referral reaches the order",
        "paragraphs": [
          "The plugin adds the OpenFiliate tracking script to your site. At checkout it saves the visitor's click and promo code on the order, in the block and classic checkout and on HPOS stores. A shopper who arrives with `?promo=CODE` gets that partner's code applied to the cart. An optional checkout field, \"Referred by a creator or friend?\", lets shoppers say who sent them.",
          "After you click **Link WooCommerce**, promo codes you create for partners in OpenFiliate are created as WooCommerce coupons. Orders are matched to partners by the coupon's text. In WordPress you can also give individual products a different commission, or none.",
          "Blocks and shortcodes: a promo code box (`[openfiliate_coupon_widget]`), a partner sign-up form (`[openfiliate_affiliate_registration]`) and the partner portal (`[openfiliate_partner_portal]`). Partners also get a **Partner Rewards** page in WooCommerce **My Account**, where they can turn their earnings into store credit. The plugin's translations come from translate.wordpress.org."
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [
          "Only paid orders are reported: a pending, on-hold or failed order, or a subscription renewal whose payment failed, is not a sale. The plugin sends paid orders in the background with WooCommerce's Action Scheduler, so checkout never waits for OpenFiliate, and tries again later if OpenFiliate can't be reached.",
          "No rule, no commission: an order that no commission rule covers credits nothing. There is no hidden default rate, so set your program's default rate under **Programs** → program settings → **Reward**."
        ],
        "bullets": [
          "A new commission is pending for your program's hold period (the refund wait), then becomes payable. A refund or cancellation during the hold reduces or cancels the pending commission. After the hold, the amount is taken back from the partner's balance, which can go negative and is recovered from later earnings. See [Payouts](guide:payouts).",
          "A refund reduces the commission: in full, or pro rata for a partial refund. Cancelling a paid order cancels its commission. Refunds in Easy Digital Downloads and MemberPress reduce the commission too.",
          "In the WooCommerce orders list, the **Referred by** column shows the partner. Each order has an OpenFiliate box where store managers can see, change, approve or cancel the partner commission.",
          "A refund that arrives before the sale is held for 35 days and applied as soon as the sale is recorded."
        ],
        "table": {
          "headers": [
            "What happens",
            "Recorded as"
          ],
          "rows": [
            [
              "A WooCommerce order is paid (processing or completed)",
              "Sale (once per order)"
            ],
            [
              "A WooCommerce Subscriptions renewal order is paid",
              "Renewal for the same partner"
            ],
            [
              "A referred Easy Digital Downloads purchase or MemberPress payment",
              "Sale (MemberPress renewals as renewals)"
            ],
            [
              "An order is refunded, fully or partly",
              "Refund (commission reduced)"
            ],
            [
              "A paid order is cancelled",
              "Commission cancelled"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "creem",
    "aliases": [
      "creem.io"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Creem",
    "shortTitle": "Creem",
    "summary": "Connect Creem with no code: paste one webhook address, send a test, and checkouts, renewals and refunds are credited to partners.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Creem (no code)",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Custom / other provider** → **Connect a provider** → **Creem**. You get a receiving address.",
          "In Creem, add a webhook endpoint with that address (Developers → Webhooks), turn on the payment, renewal and refund events, and paste its signing secret into the console.",
          "Send a test webhook from Creem (or make a test purchase). OpenFiliate captures it, suggests where the order, amount, currency, customer and referral are, and shows a preview such as “Sale · $29.00 · order 1001 · code MAYA20”. Check it and **Switch on**.",
          "Switch the console to **test mode**, connect the provider's sandbox or test mode there, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out. Switch back to live mode and connect the live account the same way."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "When your server creates a Creem checkout, add `metadata: { of_click_id: <click id> }`. Read the id in the browser with `OpenFiliate.getClickId()`, or add `data-of-track` to your checkout form and read the hidden `of_click_id` field.",
          "Partner promo codes work too: map the discount code field in the mapping step."
        ]
      },
      {
        "id": "events",
        "heading": "Signature and events",
        "paragraphs": [],
        "bullets": [
          "A delivery with a bad signature gets 401 and shows as “Signature failed” in **Recent webhooks**.",
          "The same order is never credited twice, even when the provider retries or sends several events for it.",
          "Deliveries that don't match your mapping are kept for 7 days and can be processed again after you fix it."
        ],
        "table": {
          "headers": [
            "",
            ""
          ],
          "rows": [
            [
              "Signature",
              "`creem-signature` header: HMAC-SHA256 of the raw body, hex"
            ],
            [
              "`checkout.completed`, `subscription.paid`",
              "Payment (first payment, or renewal for the same partner)"
            ],
            [
              "`refund.created`",
              "Refund"
            ],
            [
              "`dispute.created`",
              "Chargeback"
            ],
            [
              "`subscription.canceled`, `subscription.expired`",
              "Cancellation"
            ],
            [
              "`subscription.past_due`, `subscription.unpaid`",
              "Payment failed (the customer shows as past due)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "dodo-payments",
    "aliases": [
      "dodo",
      "dodopayments"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Dodo Payments",
    "shortTitle": "Dodo Payments",
    "summary": "Connect Dodo Payments with no code: its Standard Webhooks signature is verified, and payments, refunds and disputes are credited to partners.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Dodo Payments (no code)",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Custom / other provider** → **Connect a provider** → **Dodo Payments**. You get a receiving address.",
          "In Dodo Payments, add a webhook endpoint with that address (Developer → Webhooks), turn on the payment, renewal and refund events, and paste its signing secret into the console.",
          "Send a test webhook from Dodo Payments (or make a test purchase). OpenFiliate captures it, suggests where the order, amount, currency, customer and referral are, and shows a preview such as “Sale · $29.00 · order 1001 · code MAYA20”. Check it and **Switch on**.",
          "Switch the console to **test mode**, connect the provider's sandbox or test mode there, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out. Switch back to live mode and connect the live account the same way."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "When you create a Dodo payment or subscription, add `metadata: { of_click_id: <click id> }` (from `OpenFiliate.getClickId()` in the browser).",
          "Partner promo codes work too: map the discount code field in the mapping step."
        ]
      },
      {
        "id": "events",
        "heading": "Signature and events",
        "paragraphs": [],
        "bullets": [
          "A delivery with a bad signature gets 401 and shows as “Signature failed” in **Recent webhooks**.",
          "The same order is never credited twice, even when the provider retries or sends several events for it.",
          "Deliveries that don't match your mapping are kept for 7 days and can be processed again after you fix it."
        ],
        "table": {
          "headers": [
            "",
            ""
          ],
          "rows": [
            [
              "Signature",
              "Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature` (HMAC-SHA256 of `id.timestamp.body`, base64)"
            ],
            [
              "`payment.succeeded`",
              "Payment"
            ],
            [
              "`refund.succeeded`",
              "Refund"
            ],
            [
              "`dispute.opened`, `dispute.lost`",
              "Chargeback"
            ],
            [
              "`dispute.won`, `dispute.cancelled`",
              "Dispute won (commission given back)"
            ],
            [
              "`subscription.cancelled`",
              "Cancellation"
            ],
            [
              "`subscription.on_hold`, `subscription.past_due`",
              "Payment failed (the customer shows as past due)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "razorpay",
    "aliases": [
      "razor-pay"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Razorpay",
    "shortTitle": "Razorpay",
    "summary": "Connect Razorpay with no code: captured payments, subscription charges, refunds and disputes are credited to partners.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Razorpay (no code)",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Custom / other provider** → **Connect a provider** → **Razorpay**. You get a receiving address.",
          "In Razorpay, add a webhook endpoint with that address (Settings → Webhooks), turn on the payment, renewal and refund events, and paste its signing secret into the console.",
          "Send a test webhook from Razorpay (or make a test purchase). OpenFiliate captures it, suggests where the order, amount, currency, customer and referral are, and shows a preview such as “Sale · $29.00 · order 1001 · code MAYA20”. Check it and **Switch on**.",
          "Razorpay's `x-razorpay-event-id` header is used to ignore repeated deliveries.",
          "Switch the console to **test mode**, connect the provider's sandbox or test mode there, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out. Switch back to live mode and connect the live account the same way."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "Add `notes: { of_click_id: <click id> }` to the Razorpay order or subscription (from `OpenFiliate.getClickId()`). Amounts arrive in paise or the smallest unit of the currency, which the preset already expects.",
          "Partner promo codes work too: map the discount code field in the mapping step."
        ]
      },
      {
        "id": "events",
        "heading": "Signature and events",
        "paragraphs": [],
        "bullets": [
          "A delivery with a bad signature gets 401 and shows as “Signature failed” in **Recent webhooks**.",
          "The same order is never credited twice, even when the provider retries or sends several events for it.",
          "Deliveries that don't match your mapping are kept for 7 days and can be processed again after you fix it."
        ],
        "table": {
          "headers": [
            "",
            ""
          ],
          "rows": [
            [
              "Signature",
              "`X-Razorpay-Signature` header: HMAC-SHA256 of the raw body, hex (the webhook secret, not your API key secret)"
            ],
            [
              "`payment.captured`, `subscription.charged`",
              "Payment (first payment, or renewal for the same partner)"
            ],
            [
              "`refund.processed`",
              "Refund"
            ],
            [
              "`payment.dispute.created`",
              "Chargeback"
            ],
            [
              "`payment.dispute.won`, `payment.dispute.closed`",
              "Dispute won (commission given back)"
            ],
            [
              "`subscription.cancelled`",
              "Cancellation"
            ],
            [
              "`subscription.pending`, `subscription.halted`",
              "Payment failed (the customer shows as past due)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "any-provider",
    "aliases": [
      "clink",
      "no-code-provider",
      "webhook-source",
      "custom-provider",
      "other-provider"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Any Other Provider (No Code)",
    "shortTitle": "Any provider (no code)",
    "summary": "Clink, regional gateways or your own billing: if it sends webhooks, connect it with no code. OpenFiliate verifies its signature and maps its fields from a real delivery.",
    "readingMinutes": 6,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect a provider",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Custom / other provider** → **Connect a provider** → **Other provider**, and choose how the provider signs its webhooks (see its webhook docs): HMAC-SHA256 of the body in a header (hex or base64), Standard Webhooks, a Stripe-style `t=…,v1=…` header, a fixed secret header, or not signed at all.",
          "Copy the receiving address (`{{API_ORIGIN}}/v1/ingest/source/<token>`) into the provider's webhook settings, turn on its payment, renewal and refund events, and paste its signing secret into the console.",
          "Send a test event (or make a test purchase). The first deliveries are captured, not booked. Check the suggested fields (event name, order id, amount and unit, currency, customer, email, click id, discount code) and what each event means (payment, renewal, refund, chargeback, dispute won, cancellation, failed payment, ignore), with a live preview. If a value is in different places in different events, list them with `|` between: the first one found is used.",
          "**Switch on**. Captured samples, and deliveries that didn't match the mapping, can be processed again from **Recent webhooks**.",
          "Switch the console to **test mode**, connect the provider's sandbox or test mode there, and make a test purchase through a partner link. It appears under Orders as a test sale and is never paid out. Switch back to live mode and connect the live account the same way."
        ]
      },
      {
        "id": "referral",
        "heading": "Pass the referral into checkout",
        "paragraphs": [
          "Put `of_click_id` (`OpenFiliate.getClickId()`) in whatever the provider calls metadata, custom fields, notes or reference, so it comes back in the webhook. For a hosted checkout link, add `data-of-checkout` to the link and `of.js` appends `metadata[of_click_id]` and `of_click_id`. A partner's promo code works too when the webhook includes it."
        ]
      },
      {
        "id": "safety",
        "heading": "How it stays safe and correct",
        "paragraphs": [
          "Every delivery is verified on the raw body before it is read. Amounts are converted to minor units per currency (zero-decimal currencies such as JPY and three-decimal ones such as KWD included). Test-mode sources only create test sales, and a live source ignores events the provider marks as test.",
          "The same order is never credited twice. A refund claws the commission back. An event a provider fires for both first and repeat charges can be mapped to “payment”: a returning customer stays with their original partner.",
          "A provider that doesn't sign its webhooks, or only sends a fixed secret header, can still be connected. Each sale from it waits for your approval under Orders → Needs review, and its refunds and cancellations are not applied automatically: apply them yourself from Orders. Captured payloads may contain customer data: only owners, admins and developers can see them, and they are deleted after 7 days."
        ]
      },
      {
        "id": "api",
        "heading": "Set it up through the API",
        "paragraphs": [
          "Agents and scripts can do the same: `POST /v1/webhook-sources` `{ programId, preset, envMode, secret }` → paste `ingestUrl` into the provider → `GET /v1/webhook-sources/:id/suggestion` → `POST /v1/webhook-sources/:id/preview` with a mapping → `PATCH /v1/webhook-sources/:id` `{ mapping, status: \"active\" }`. See the API reference for every field."
        ]
      }
    ]
  },
  {
    "id": "server-events",
    "aliases": [
      "custom-connector",
      "custom-webhook",
      "trackSale",
      "server-api",
      "gumroad",
      "paypal",
      "braintree"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Report Sales From Your Server",
    "shortTitle": "From your server",
    "summary": "For providers whose webhooks you already handle (Gumroad, PayPal, Braintree, in-house billing): report sales, renewals and refunds with the API or signed events.",
    "readingMinutes": 6,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "carry",
        "heading": "1. Carry the referral to your server",
        "paragraphs": [],
        "steps": [
          "Browser: load `of.js`. After a partner link or promo code, `of(\"getClickId\")` returns the click id and `of(\"getCoupon\")` the code (also in the first-party cookies `_of_clk` and `_of_cpn`). Forms with `data-of-track` get hidden `of_click_id` / `of_coupon_code` fields.",
          "Checkout: pass them in your provider's pass-through field so they come back in its webhook: PayPal `purchase_units[].custom_id`, Chargebee `pass_thru_content` or a `cf_` field, Braintree `customFields`, Gumroad URL parameters (returned as `url_params`), or store them on your own order."
        ]
      },
      {
        "id": "api",
        "heading": "2a. Report with the API",
        "paragraphs": [
          "From your server, with a secret key (`of_sk_…`, never in the browser; see the [Node.js](guide:sdk-node), [Python](guide:sdk-python), [Go](guide:sdk-go), [PHP](guide:sdk-php) or [Ruby](guide:sdk-ruby) SDK): `trackSale()` (`POST /v1/conversions`, idempotent on the event id, default the order id) and `trackRefund()` (`POST /v1/refunds` by your order id; partial amounts claw back pro rata). Every server SDK has the same calls."
        ],
        "codeTabs": [
          {
            "lang": "typescript",
            "label": "@openfiliate/sdk-server",
            "filename": "billing.ts",
            "code": "const of = new OpenFiliateServer({ secretKey: \"{{SECRET_KEY}}\" });\nconst { clickId, couponCode } = of.readAttributionCookies(request); // or the values saved with the order\n\nawait of.trackSale({ programId: \"prg_…\", orderId: \"order_1001\", customerId: \"cus_42\",\n  amountMinor: 4900, currency: \"USD\", clickId, couponCode });\nawait of.trackSale({ programId: \"prg_…\", orderId: \"order_1002\", customerId: \"cus_42\",\n  amountMinor: 4900, currency: \"USD\", kind: \"renewal\" });\nawait of.trackRefund({ programId: \"prg_…\", orderId: \"order_1001\", refundId: \"re_77\", fullRefund: true });"
          }
        ]
      },
      {
        "id": "signed",
        "heading": "2b. Or send signed events",
        "paragraphs": [
          "Console → Integrations → **Custom / other provider** → **Developer option**. You get an address `{{API_ORIGIN}}/v1/ingest/custom/<token>` and a signing secret (`whsec_…`, shown once). Sign each request the Standard Webhooks way: `webhook-signature: v1,<base64 HMAC-SHA256 of \"<webhook-id>.<webhook-timestamp>.<raw body>\">`, keyed with the base64-decoded part of the secret after `whsec_`. A bad signature or a timestamp more than 5 minutes off gets 401; a repeated `webhook-id` is never credited twice; an invalid field gets 422 with its name. **Send test event** (or `\"dryRun\": true`) checks everything without recording."
        ],
        "table": {
          "headers": [
            "Field",
            "Meaning"
          ],
          "rows": [
            [
              "type",
              "`sale`, `renewal`, `refund`, `chargeback`, `chargeback_won`, `payment_failed` or `cancel`"
            ],
            [
              "id",
              "Unique event id (defaults to the `webhook-id` header)"
            ],
            [
              "orderId",
              "Your order id; for a refund, the original sale's order id"
            ],
            [
              "customerId",
              "Your stable customer id (renewals keep paying the same partner)"
            ],
            [
              "amountMinor / taxMinor / currency",
              "Integer minor units (4900 = $49.00) and an ISO 4217 code"
            ],
            [
              "clickId / couponCode",
              "From `of.js`; either one credits the partner"
            ],
            [
              "email, productId, occurredAt, test",
              "Optional; `test: true` records a test sale"
            ]
          ]
        },
        "codeTabs": [
          {
            "lang": "javascript",
            "label": "Node.js sender",
            "filename": "report-sale.mjs",
            "code": "import crypto from \"node:crypto\";\n\nconst secret = process.env.OPENFILIATE_WEBHOOK_SECRET; // whsec_...\nconst body = JSON.stringify({ type: \"sale\", id: \"evt_1001\", orderId: \"order_1001\", customerId: \"cus_42\",\n  amountMinor: 4900, currency: \"USD\", clickId: req.body.of_click_id, couponCode: req.body.of_coupon_code });\nconst id = \"msg_\" + crypto.randomUUID();\nconst ts = Math.floor(Date.now() / 1000).toString();\nconst key = Buffer.from(secret.replace(/^whsec_/, \"\"), \"base64\");\nconst sig = crypto.createHmac(\"sha256\", key).update(id + \".\" + ts + \".\" + body).digest(\"base64\");\n\nawait fetch(\"{{API_ORIGIN}}/v1/ingest/custom/<token>\", {\n  method: \"POST\",\n  headers: { \"Content-Type\": \"application/json\", \"webhook-id\": id, \"webhook-timestamp\": ts, \"webhook-signature\": \"v1,\" + sig },\n  body,\n});"
          }
        ]
      }
    ]
  },
  {
    "id": "app-store",
    "aliases": [
      "apple",
      "apple-app-store",
      "storekit",
      "app-store-server-notifications"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Apple App Store",
    "shortTitle": "Apple App Store",
    "summary": "Credit iOS in-app purchases and subscriptions to partners from App Store Server Notifications V2, with Apple's fee and refunds handled.",
    "readingMinutes": 5,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect the App Store",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Apple App Store**, enter your app's **bundle id**, and copy the receiving address. Notifications for other bundle ids are refused.",
          "In App Store Connect → your app → App Information → App Store Server Notifications, choose **Version 2** and paste the address as both the Production and the Sandbox Server URL. Sandbox purchases appear in test mode.",
          "OpenFiliate verifies each `signedPayload` JWS against Apple's certificate chain, and the nested transaction and renewal info."
        ]
      },
      {
        "id": "referral",
        "heading": "Link the buyer to the partner",
        "paragraphs": [
          "Partners give out codes. In your paywall, redeem the code with the mobile SDK; it returns an `appAccountToken`. Pass that token to StoreKit 2 with the purchase, and Apple returns it in every notification, so the purchase and all renewals are credited to the partner. No IDFA, no ATT prompt, no fingerprinting. See the [Swift](guide:sdk-swift), [React Native](guide:sdk-react-native) and [Flutter](guide:sdk-flutter) SDK articles.",
          "For the discount, one App Store offer for all partners is enough: see [Set up the discount once](guide:mobile). Apple reports the offer's reference name, never the custom code a buyer typed in the App Store."
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Apple and Google keep 15% or 30% of each payment; OpenFiliate subtracts the store fee before calculating the commission, so partners are paid on what you actually receive. This is the default. Under **Pay commission on** in the program's settings you can choose the order amount minus tax instead (store fees then stay in), or the full order amount.",
          "Family Sharing purchases are not credited."
        ],
        "table": {
          "headers": [
            "Notification",
            "Recorded as"
          ],
          "rows": [
            [
              "`SUBSCRIBED`, `OFFER_REDEEMED`, `ONE_TIME_CHARGE`",
              "Sale"
            ],
            [
              "`DID_RENEW`",
              "Renewal for the same partner"
            ],
            [
              "`REFUND`, `REVOKE`",
              "Refund (commission taken back)"
            ],
            [
              "`REFUND_REVERSED`",
              "Commission reinstated"
            ],
            [
              "`EXPIRED`, `DID_CHANGE_RENEWAL_STATUS` (auto-renew off)",
              "Cancellation"
            ],
            [
              "`CONSUMPTION_REQUEST`",
              "OpenFiliate can answer Apple with usage data (with an App Store Connect API key configured)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "google-play",
    "aliases": [
      "play",
      "play-billing",
      "rtdn"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Google Play",
    "shortTitle": "Google Play",
    "summary": "Credit Android in-app purchases and subscriptions to partners from Google Play real-time developer notifications.",
    "readingMinutes": 5,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Google Play",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Google Play**: copy the receiving address, and set the secret to `oidc:<service account email>` of the Pub/Sub push subscription below.",
          "In Google Cloud, create a Pub/Sub topic and a **push** subscription to the receiving address with authentication enabled (that service account). In Play Console → Monetization setup, set the topic for real-time developer notifications.",
          "Each push is verified as a Google-signed token from that service account, for that address. Required: Google's messages carry no price, so OpenFiliate must look up each purchase. Create a service account with Play Developer API access and save it with `POST /v1/connectors`: `{ \"programId\": \"prg_…\", \"provider\": \"google_play\", \"webhookSecret\": \"\", \"config\": { \"packageName\": \"com.yourcompany.app\", \"serviceAccountEmail\": \"…\", \"serviceAccountPrivateKeyPem\": \"…\" } }` (an empty `webhookSecret` keeps the saved one). Without it, no sale or renewal is recorded.",
          "In Play Console → Users and permissions, give that service account **View financial data, orders, and cancellation survey responses**. OpenFiliate then reads each order's exact amount, tax and Google fee. Without it, purchases at an introductory or prorated price have no known amount: the customer is linked to the partner, and you add the sale yourself."
        ]
      },
      {
        "id": "referral",
        "heading": "Link the buyer to the partner",
        "paragraphs": [
          "Redeem the partner's code with the Android, React Native or Flutter SDK, then set `obfuscatedAccountId` on the Play Billing flow (`OpenFiliateAndroid.deriveGoogleObfuscatedAccountId(userId)`). Google returns it with every notification, so renewals stay with the partner."
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Apple and Google keep 15% or 30% of each payment; OpenFiliate subtracts the store fee before calculating the commission, so partners are paid on what you actually receive. This is the default. Under **Pay commission on** in the program's settings you can choose the order amount minus tax instead (store fees then stay in), or the full order amount.",
          "Test notifications from Play Console are acknowledged and ignored."
        ],
        "table": {
          "headers": [
            "Notification",
            "Recorded as"
          ],
          "rows": [
            [
              "`SUBSCRIPTION_PURCHASED`, `ONE_TIME_PRODUCT_PURCHASED`",
              "Sale"
            ],
            [
              "`SUBSCRIPTION_RENEWED`, `SUBSCRIPTION_RECOVERED`, `SUBSCRIPTION_RESTARTED`",
              "Renewal for the same partner"
            ],
            [
              "`SUBSCRIPTION_REVOKED`, `ONE_TIME_PRODUCT_CANCELED`, voided purchases",
              "Refund (commission taken back)"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "revenuecat",
    "aliases": [
      "revenue-cat"
    ],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "RevenueCat",
    "shortTitle": "RevenueCat",
    "summary": "Credit App Store, Google Play and Amazon purchases to partners from RevenueCat webhooks, using subscriber attributes.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect RevenueCat",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **RevenueCat**: copy the receiving address and choose an authorization value.",
          "In RevenueCat → Project → Integrations → Webhooks, add the address and set the **Authorization header** to the same value. Requests without it are refused.",
          "One connection covers both environments: `SANDBOX` purchases appear in test mode and `PRODUCTION` purchases in live mode. Partners and promo codes are separate in each mode, so create the live ones before you launch.",
          "Make a sandbox purchase, then check **Recent events** on the same page: it shows what happened to each event and why a sale wasn't credited. After fixing the cause, choose **Process again**; RevenueCat won't resend an event it delivered."
        ]
      },
      {
        "id": "referral",
        "heading": "Link the buyer to the partner",
        "paragraphs": [
          "Redeem the partner's code with the mobile SDK; it returns `rewardPayload.subscriberAttributes` (`openfiliate_code`, `openfiliate_cid`, `openfiliate_pid`, `openfiliate_partner_id`). Set them on the RevenueCat customer before purchase, and they arrive with every webhook:",
          "Buyers are matched by every ID RevenueCat sends (`app_user_id`, `original_app_user_id` and `aliases`), so a purchase made before the person signed in still finds its partner."
        ],
        "codeTabs": [
          {
            "lang": "typescript",
            "label": "React Native",
            "filename": "paywall.ts",
            "code": "const res = await ofMobile.redeemCoupon({ code, appUserId, platform: Platform.OS === \"android\" ? \"android\" : \"ios\" });\nif (res.valid && res.rewardPayload?.subscriberAttributes) {\n  await Purchases.setAttributes(res.rewardPayload.subscriberAttributes);\n}"
          }
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Apple and Google keep 15% or 30% of each payment; OpenFiliate subtracts the store fee before calculating the commission, so partners are paid on what you actually receive. RevenueCat's own fee figure (`commission_percentage`, or `takehome_percentage`) is used when present. This is the default. Under **Pay commission on** in the program's settings you can choose the order amount minus tax instead (store fees then stay in), or the full order amount.",
          "Trials (`period_type: TRIAL`) bind the customer to the partner; the commission comes when they pay."
        ],
        "table": {
          "headers": [
            "RevenueCat event",
            "Recorded as"
          ],
          "rows": [
            [
              "`INITIAL_PURCHASE`, `NON_RENEWING_PURCHASE`",
              "Sale"
            ],
            [
              "`RENEWAL`",
              "Renewal for the same partner (`PRODUCT_CHANGE` only records the new plan; its charge arrives as `RENEWAL`)"
            ],
            [
              "`REFUND`, or `CANCELLATION` with reason `CUSTOMER_SUPPORT`",
              "Refund (commission taken back)"
            ],
            [
              "`REFUND_REVERSED`",
              "Commission reinstated"
            ],
            [
              "`CANCELLATION`, `EXPIRATION`",
              "Cancellation"
            ],
            [
              "`TRANSFER`",
              "The partner moves with the transferred purchases"
            ]
          ]
        }
      }
    ]
  },
  {
    "id": "adapty",
    "aliases": [],
    "category": "commerce",
    "categoryLabel": "Payment Providers",
    "title": "Adapty",
    "shortTitle": "Adapty",
    "summary": "Credit purchases tracked by Adapty to partners from Adapty webhooks, using profile attributes.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect Adapty",
        "paragraphs": [],
        "steps": [
          "Console → Integrations → **Adapty**: copy the receiving address and choose an authorization value.",
          "In Adapty → Integrations → Webhooks, add the address and set the **Authorization header** to the same value. Adapty's verification ping is answered automatically."
        ]
      },
      {
        "id": "referral",
        "heading": "Link the buyer to the partner",
        "paragraphs": [
          "Redeem the partner's code with the mobile SDK and set the returned `rewardPayload.subscriberAttributes` as custom attributes on the Adapty profile before purchase."
        ]
      },
      {
        "id": "events",
        "heading": "What OpenFiliate records",
        "paragraphs": [],
        "bullets": [
          "Apple and Google keep 15% or 30% of each payment; OpenFiliate subtracts the store fee before calculating the commission, so partners are paid on what you actually receive. This is the default. Under **Pay commission on** in the program's settings you can choose the order amount minus tax instead (store fees then stay in), or the full order amount."
        ],
        "table": {
          "headers": [
            "Adapty event",
            "Recorded as"
          ],
          "rows": [
            [
              "`subscription_started`, `subscription_initial_purchase`, `trial_converted`, `non_subscription_purchase`",
              "Sale"
            ],
            [
              "`subscription_renewed`",
              "Renewal for the same partner"
            ],
            [
              "`subscription_refunded`, `non_subscription_purchase_refunded`",
              "Refund (commission taken back)"
            ],
            [
              "`subscription_renewal_cancelled`, `subscription_expired`",
              "Cancellation"
            ],
            [
              "`trial_started`",
              "The customer is linked to the partner; the commission comes when they pay"
            ]
          ]
        }
      }
    ]
  }
] as unknown as ReadonlyArray<DocGuideEntry>;

export const SIGNUP_GUIDES = [
  {
    "id": "clerk-auth0",
    "aliases": [
      "clerk",
      "auth0",
      "signup-attribution"
    ],
    "category": "attribution",
    "categoryLabel": "Web & Mobile Attribution",
    "title": "Sign-Ups With Clerk & Auth0",
    "shortTitle": "Clerk & Auth0",
    "summary": "Link every new sign-up to the partner who sent them, before they pay, when your sign-in runs on Clerk or Auth0.",
    "readingMinutes": 3,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "connect",
        "heading": "Connect",
        "paragraphs": [],
        "steps": [
          "Right after sign-up, call `of(\"identify\", user.id, { email, eventName: \"Sign up\" })` in the browser, or `POST /v1/customers` from your server (for example in your own Clerk or Auth0 `user.created` webhook).",
          "Use the same user id when you report sales or create the checkout, so later payments are credited to the same partner."
        ]
      },
      {
        "id": "why",
        "heading": "Why link at sign-up",
        "paragraphs": [
          "Free and trial users often pay weeks later, from another device, after the referral cookie is gone. Linking the account at sign-up means the eventual payment, from any payment provider that sends the same customer id, is credited to the right partner."
        ]
      }
    ]
  }
] as unknown as ReadonlyArray<DocGuideEntry>;

// An SDK's page says so while its package is not published yet (docs-callouts.ts).
export const SDK_GUIDES = ([
  {
    "id": "sdk-web",
    "aliases": [
      "react",
      "nextjs",
      "vue"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Web SDK (React, Next.js, Vue)",
    "shortTitle": "Web (React, Next.js)",
    "summary": "Typed browser attribution for single-page apps: capture partner links and codes, consent mode, and checkout link decoration.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "npm",
            "filename": "terminal",
            "code": "npm install @openfiliate/sdk-web"
          }
        ]
      },
      {
        "id": "setup",
        "heading": "Set up",
        "paragraphs": [
          "Most sites only need the `of.js` script tag. Use this package when you want typed calls in a single-page app.",
          "For programs that ask EU and UK visitors first, nothing is stored for those visitors until you call `setConsent(true)` when they accept. Set `consentMode=\"opt-in\"` to wait for every visitor."
        ],
        "codeTabs": [
          {
            "lang": "tsx",
            "label": "Next.js (App Router)",
            "filename": "app/layout.tsx",
            "code": "import { OpenFiliateAnalytics } from \"@openfiliate/sdk-web/next\";\n\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html><body>\n      <OpenFiliateAnalytics publishableKey=\"{{PUBLISHABLE_KEY}}\" />\n      {children}\n    </body></html>\n  );\n}"
          },
          {
            "lang": "tsx",
            "label": "React",
            "filename": "App.tsx",
            "code": "import { OpenFiliateProvider, useOpenFiliate } from \"@openfiliate/sdk-web/react\";\n\n<OpenFiliateProvider publishableKey=\"{{PUBLISHABLE_KEY}}\">\n  <App />\n</OpenFiliateProvider>;\n\n// anywhere below:\nconst of = useOpenFiliate();\nconst clickId = of.getClickId();"
          }
        ]
      },
      {
        "id": "calls",
        "heading": "Main calls",
        "paragraphs": [],
        "bullets": [
          "`getClickId()` / `getCoupon()`: the partner click and promo code for this visitor, to pass into checkout.",
          "`validateCoupon(code)` / `applyCoupon(code)`: check a code typed by the buyer and remember it.",
          "`identifyCustomer({ externalId, email })`: link the signed-up user to the partner before they pay.",
          "`setConsent(true)` / `setConsent(false)`: the visitor's answer. Nothing is stored before `setConsent(true)` with `consentMode: \"opt-in\"`, or for EU and UK visitors when the program asks them first; `setConsent(false)` removes what was stored.",
          "`decorateOutboundUrl(url)`: returns the checkout URL with the referral added (it knows Stripe, Lemon Squeezy, Polar and Shopify). It doesn't change the links on your page; the `of.js` script does that."
        ]
      }
    ]
  },
  {
    "id": "sdk-node",
    "aliases": [
      "sdk-server",
      "node",
      "nodejs",
      "typescript",
      "workers",
      "bun",
      "deno"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Node.js & TypeScript SDK",
    "shortTitle": "Node.js",
    "summary": "Server SDK for Node.js, Cloudflare Workers, Bun and Deno: record sales and refunds, read referral cookies, verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "npm",
            "filename": "terminal",
            "code": "npm install @openfiliate/sdk-server"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record sales and refunds",
        "paragraphs": [
          "Use a secret key (`of_sk_…`) on the server only."
        ],
        "codeTabs": [
          {
            "lang": "typescript",
            "label": "TypeScript",
            "filename": "billing.ts",
            "code": "import { OpenFiliateServer } from \"@openfiliate/sdk-server\";\n\nconst of = new OpenFiliateServer({ secretKey: \"{{SECRET_KEY}}\" });\n\nconst { clickId, couponCode } = of.readAttributionCookies(request);\nawait of.trackSale({ programId: \"prg_…\", orderId: \"order_1001\", customerId: \"user_42\",\n  amountMinor: 4900, currency: \"USD\", clickId, couponCode });\nawait of.trackRefund({ programId: \"prg_…\", orderId: \"order_1001\", refundId: \"re_1\", fullRefund: true });"
          },
          {
            "lang": "javascript",
            "label": "Express",
            "filename": "server.mjs",
            "code": "import express from \"express\";\nimport { OpenFiliateServer } from \"@openfiliate/sdk-server\";\n\nconst app = express();\nconst of = new OpenFiliateServer({ secretKey: process.env.OPENFILIATE_SECRET_KEY });\n\napp.post(\"/checkout\", express.json(), async (req, res) => {\n  // Express keeps headers in a plain object, so wrap the cookie for the SDK.\n  const { clickId, couponCode } = of.readAttributionCookies({ headers: new Headers({ cookie: req.headers.cookie ?? \"\" }) });\n  // …take the payment, then:\n  const sale = await of.trackSale({ programId: process.env.OPENFILIATE_PROGRAM_ID, orderId: \"order_1001\", customerId: \"user_42\",\n    amountMinor: 4900, currency: \"USD\", clickId, couponCode });\n  if (sale.warnings) console.warn(sale.warnings); // for example a missing amount\n  res.json({ ok: true });\n});\n\napp.listen(3000);"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`withTrackingCookie(request, handler, options)`: sets the referral cookie from your own domain (survives Safari's 7-day limit on script cookies). Pass `visitorCountry` and `consentGiven` so visitors in the EU, UK and Switzerland get no cookie before they accept; see [Recipes](guide:recipes).",
          "`customers.upsert({ programId, externalId, email, clickId })`: link a sign-up to the partner.",
          "`coupons.create / validate / rotate`: manage partner promo codes.",
          "`webhooks.verifyAndParse(rawBody, signatureHeader, secret)`: Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-python",
    "aliases": [
      "python",
      "django",
      "fastapi",
      "flask"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Python SDK",
    "shortTitle": "Python",
    "summary": "Python 3.9+ client for Django, FastAPI and Flask: record sales and refunds, read referral cookies, verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "pip",
            "filename": "terminal",
            "code": "pip install openfiliate"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record sales and refunds",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "python",
            "label": "Python",
            "filename": "billing.py",
            "code": "from openfiliate import OpenFiliateClient, read_attribution_cookies, verify_and_parse_webhook\n\nof_client = OpenFiliateClient(secret_key=\"{{SECRET_KEY}}\")\n\nattr = read_attribution_cookies(request.headers.get(\"cookie\"))\nconv = of_client.conversions.create(\n    program_id=\"prg_…\", idempotency_key=\"order_1001\", external_order_id=\"order_1001\",\n    customer_external_id=\"user_42\", amount_minor=4900, currency=\"USD\",\n    click_id=attr.click_id, coupon_code=attr.coupon_code,\n)\n# The response is {\"attributed\": ..., \"conversion\": {...}}; no conversion exists when attributed is false.\nif conv[\"attributed\"]:\n    of_client.conversions.refund(\n        conv[\"conversion\"][\"id\"], refund_amount_minor=4900, full_refund=True,\n        reason=\"Customer asked for a refund\",  # required, 3-500 characters; the partner sees it\n    )\n\n# Outgoing OpenFiliate webhooks:\nevent = verify_and_parse_webhook(raw_body, request.headers.get(\"OpenFiliate-Signature\"), WEBHOOK_SECRET)"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`of_client.customers.upsert(program_id=…, external_id=…, email=…, click_id=…)`: link a sign-up to the partner.",
          "`of_client.coupons.create(…)`: create partner promo codes.",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-go",
    "aliases": [
      "go",
      "golang"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Go SDK",
    "shortTitle": "Go",
    "summary": "Go 1.21+ client for net/http, Gin and Chi: record sales and refunds, read referral cookies, verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "go get",
            "filename": "terminal",
            "code": "go get github.com/openfiliate/openfiliate-go"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record sales and refunds",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "go",
            "label": "Go",
            "filename": "billing.go",
            "code": "client := openfiliate.NewClient(\"{{SECRET_KEY}}\")\n\nattr := openfiliate.ReadAttributionCookies(r)\nvar conv map[string]any\nerr := client.RecordConversion(ctx, openfiliate.ConversionInput{\n\tProgramID: \"prg_…\", IdempotencyKey: \"order_1001\", ExternalOrderID: \"order_1001\",\n\tCustomerExternalID: \"user_42\", AmountMinor: 4900, Currency: \"USD\",\n\tClickID: attr.ClickID, CouponCode: attr.CouponCode,\n}, &conv)\n\nif err != nil {\n\treturn err\n}\n\n// conv is {\"attributed\": ..., \"conversion\": {\"id\": ...}}; there is no conversion when no partner is credited.\nif conv[\"attributed\"] == true {\n\tconversionID := conv[\"conversion\"].(map[string]any)[\"id\"].(string)\n\t// Reason is required (3-500 characters).\n\terr = client.RefundConversion(ctx, conversionID, openfiliate.RefundInput{RefundAmountMinor: 4900, FullRefund: true, Reason: \"Customer asked for a refund\"}, nil)\n}\n\n// Outgoing OpenFiliate webhooks:\nvar event map[string]any\nerr = openfiliate.VerifyAndParseWebhook(rawBody, r.Header.Get(\"OpenFiliate-Signature\"), webhookSecret, &event)"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`client.UpsertCustomer(ctx, openfiliate.LeadUpsertInput{…}, &out)`: link a sign-up to the partner.",
          "`openfiliate.WithBaseURL(…)` for self-hosted installs, `openfiliate.WithHTTPClient(…)` for your own transport.",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-php",
    "aliases": [
      "php",
      "laravel",
      "symfony"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "PHP SDK",
    "shortTitle": "PHP",
    "summary": "PHP 8.1+ client for Laravel and Symfony: record sales and refunds, read referral cookies, verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "Composer",
            "filename": "terminal",
            "code": "composer require openfiliate/openfiliate-php"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record sales and refunds",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "php",
            "label": "PHP",
            "filename": "Billing.php",
            "code": "<?php\nuse OpenFiliate\\OpenFiliateClient;\n\n$of = new OpenFiliateClient('{{SECRET_KEY}}');\n$attr = OpenFiliateClient::readAttributionCookies($_COOKIE);\n\n$conv = $of->recordConversion([\n    'programId' => 'prg_…', 'idempotencyKey' => 'order_1001', 'externalOrderId' => 'order_1001',\n    'customerExternalId' => 'user_42', 'amountMinor' => 4900, 'currency' => 'USD',\n    'clickId' => $attr['clickId'], 'couponCode' => $attr['couponCode'],\n]);\n// $conv is ['attributed' => ..., 'conversion' => [...]]; 'reason' is required (3-500 characters).\nif ($conv['attributed']) {\n    $of->refundConversion($conv['conversion']['id'], ['refundAmountMinor' => 4900, 'fullRefund' => true, 'reason' => 'Customer asked for a refund']);\n}\n\n// Outgoing OpenFiliate webhooks:\n$event = OpenFiliateClient::verifyAndParseWebhook(file_get_contents('php://input'), $_SERVER['HTTP_OPENFILIATE_SIGNATURE'] ?? '', $webhookSecret);"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`$of->upsertCustomer([...])`: link a sign-up to the partner.",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-ruby",
    "aliases": [
      "ruby",
      "rails"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Ruby SDK",
    "shortTitle": "Ruby",
    "summary": "Ruby 3.0+ client for Rails and Sinatra: record sales and refunds, read referral cookies, verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "Bundler",
            "filename": "terminal",
            "code": "bundle add openfiliate"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record sales and refunds",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "ruby",
            "label": "Ruby",
            "filename": "billing.rb",
            "code": "client = OpenFiliate::Client.new(secret_key: \"{{SECRET_KEY}}\")\nattr = OpenFiliate::Client.read_attribution_cookies(cookies.to_h)\n\nconv = client.record_conversion(\n  program_id: \"prg_…\", idempotency_key: \"order_1001\", external_order_id: \"order_1001\",\n  customer_external_id: current_user.id.to_s, amount_minor: 4900, currency: \"USD\",\n  click_id: attr[:click_id], coupon_code: attr[:coupon_code]\n)\n# conv is { \"attributed\" => ..., \"conversion\" => {...} }; reason is required (3-500 characters).\nif conv[\"attributed\"]\n  client.refund_conversion(conv[\"conversion\"][\"id\"], refund_amount_minor: 4900, full_refund: true, reason: \"Customer asked for a refund\")\nend\n\n# Outgoing OpenFiliate webhooks:\nevent = OpenFiliate::Webhook.verify_and_parse(request.raw_post, request.headers[\"OpenFiliate-Signature\"], ENV[\"OPENFILIATE_WEBHOOK_SECRET\"])"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`client.upsert_customer(program_id:, external_id:, email:, click_id:)`: link a sign-up to the partner.",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-java",
    "aliases": [
      "java",
      "spring",
      "quarkus",
      "maven"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Java SDK",
    "shortTitle": "Java",
    "summary": "Java 17+ client for Spring Boot and Quarkus: send conversions and refunds, verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "xml",
            "label": "Maven",
            "filename": "pom.xml",
            "code": "<dependency>\n  <groupId>com.openfiliate</groupId>\n  <artifactId>openfiliate-java</artifactId>\n  <version>1.1.1</version>\n</dependency>"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record sales and refunds",
        "paragraphs": [
          "The Java client sends JSON bodies as-is (the same fields as `POST /v1/conversions` in the API reference)."
        ],
        "codeTabs": [
          {
            "lang": "java",
            "label": "Java",
            "filename": "Billing.java",
            "code": "OpenFiliateClient of = new OpenFiliateClient(\"{{SECRET_KEY}}\");\n\nString conv = of.postJson(\"/v1/conversions\", \"\"\"\n  {\"programId\":\"prg_…\",\"externalOrderId\":\"order_1001\",\"customerExternalId\":\"user_42\",\n   \"amountMinor\":4900,\"currency\":\"USD\",\"clickId\":\"%s\"}\"\"\".formatted(clickId), \"order_1001\");\n\n// conversionId is conversion.id from the response above; \"reason\" is required (3-500 characters).\nof.refundConversion(conversionId, \"{\\\"refundAmountMinor\\\":4900,\\\"fullRefund\\\":true,\\\"reason\\\":\\\"Customer asked for a refund\\\"}\", \"refund_order_1001\");\n\n// Outgoing OpenFiliate webhooks:\nboolean ok = OpenFiliateClient.verifyWebhookSignature(rawBody, signatureHeader, webhookSecret, 300);"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Notes",
        "paragraphs": [],
        "bullets": [
          "Read the referral from the `_of_clk` / `_of_cpn` cookies (or the hidden `of_click_id` form field) in your controller.",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-dotnet",
    "aliases": [
      "dotnet",
      "csharp",
      "aspnet",
      "nuget"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": ".NET SDK (C#)",
    "shortTitle": ".NET",
    "summary": ".NET 8+ client for ASP.NET Core: record conversions and verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": ".NET CLI",
            "filename": "terminal",
            "code": "dotnet add package OpenFiliate.Sdk"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record a sale and verify webhooks",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "csharp",
            "label": "C#",
            "filename": "Billing.cs",
            "code": "using OpenFiliate.Sdk;\n\nvar of = new OpenFiliateClient(\"{{SECRET_KEY}}\");\nvar conv = await of.RecordConversionAsync(new {\n    programId = \"prg_…\", externalOrderId = \"order_1001\", customerExternalId = \"user_42\",\n    amountMinor = 4900, currency = \"USD\", clickId = Request.Cookies[\"_of_clk\"],\n}, idempotencyKey: \"order_1001\");\n\n// Outgoing OpenFiliate webhooks:\nbool ok = OpenFiliateClient.VerifyWebhookSignature(rawBodyBytes, Request.Headers[\"OpenFiliate-Signature\"], webhookSecret);"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Notes",
        "paragraphs": [],
        "bullets": [
          "Refunds: `POST /v1/refunds` by your order id (see the API reference) until a typed helper ships.",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-rust",
    "aliases": [
      "rust",
      "axum",
      "actix",
      "cargo"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Rust SDK",
    "shortTitle": "Rust",
    "summary": "Async Rust client for Axum and Actix: record conversions and verify webhooks.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "Cargo",
            "filename": "terminal",
            "code": "cargo add openfiliate"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Record a sale and verify webhooks",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "rust",
            "label": "Rust",
            "filename": "billing.rs",
            "code": "use openfiliate::{OpenFiliateClient, ConversionRequest, verify_webhook_signature};\n\nlet of = OpenFiliateClient::new(\"{{SECRET_KEY}}\", None);\nlet conv = of.record_conversion(&ConversionRequest {\n    program_id: \"prg_…\", idempotency_key: \"order_1001\", external_order_id: \"order_1001\",\n    customer_external_id: \"user_42\", amount_minor: 4900, currency: \"USD\",\n    click_id: click_id.as_deref(), coupon_code: None,\n}).await?;\n\n// Outgoing OpenFiliate webhooks:\nlet ok = verify_webhook_signature(&raw_body, signature_header, &webhook_secret, 300);"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Notes",
        "paragraphs": [],
        "bullets": [
          "Refunds: `POST /v1/refunds` by your order id (see the API reference).",
          "Verify outgoing OpenFiliate webhooks (the `OpenFiliate-Signature` header) on the raw request body, before parsing it."
        ]
      }
    ]
  },
  {
    "id": "sdk-swift",
    "aliases": [
      "swift",
      "openfiliatekit"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Swift SDK (iOS & macOS)",
    "shortTitle": "Swift (iOS)",
    "summary": "OpenFiliateKit for iOS 15+ and macOS 13+: redeem partner codes and pass the StoreKit 2 appAccountToken, with no IDFA.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "swift",
            "label": "Swift Package Manager",
            "filename": "Package.swift",
            "code": "// In Xcode: File > Add Package Dependencies, then paste the URL below\n.package(url: \"https://github.com/openfiliate/openfiliate-swift\", from: \"1.1.1\")\n\n// In your target's dependencies\n.product(name: \"OpenFiliateKit\", package: \"openfiliate-swift\")"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Redeem a code and buy",
        "paragraphs": [
          "Mobile SDKs use the **publishable key** (`of_pk_…`), safe to ship in an app. Sales are reported by the store or your billing service (App Store, Google Play, RevenueCat, Adapty), not by the app."
        ],
        "codeTabs": [
          {
            "lang": "swift",
            "label": "Swift",
            "filename": "Paywall.swift",
            "code": "import OpenFiliateKit\nimport StoreKit\n\nlet of = OpenFiliateMobileClient(publishableKey: \"{{PUBLISHABLE_KEY}}\")\nlet res = try await of.redeemCode(\"MAYA20\", appUserId: currentUserId)\n\nvar options: Set<Product.PurchaseOption> = []\nif let token = res.appleAppAccountTokenUuid.flatMap(UUID.init(uuidString:)) {\n    options.insert(.appAccountToken(token))\n}\nlet result = try await product.purchase(options: options)"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`identifyCustomer(appUserId:email:)`: get the store tokens of a user who is already linked to a partner (by a redeemed code or by your server). To link a partner click, send its `clickId` from your server with `POST /v1/customers`.",
          "`OpenFiliateMobileClient.deriveStoreKitAppAccountToken(appUserId:)`: a token made on the device, without a network call. It differs from `appleAppAccountTokenUuid`, but OpenFiliate accepts both for a user who redeemed a code.",
          "Then connect the [Apple App Store](guide:app-store) (or [RevenueCat](guide:revenuecat) / [Adapty](guide:adapty)) so purchases are recorded."
        ]
      }
    ]
  },
  {
    "id": "sdk-kotlin",
    "aliases": [
      "kotlin",
      "android-sdk"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Kotlin SDK (Android)",
    "shortTitle": "Kotlin (Android)",
    "summary": "Android client: redeem partner codes and set the Play Billing obfuscatedAccountId so purchases and renewals are credited.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "kotlin",
            "label": "Gradle",
            "filename": "build.gradle.kts",
            "code": "implementation(\"com.openfiliate:sdk-android:1.1.1\")"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Redeem a code and buy",
        "paragraphs": [
          "Mobile SDKs use the **publishable key** (`of_pk_…`), safe to ship in an app. Sales are reported by the store or your billing service (App Store, Google Play, RevenueCat, Adapty), not by the app."
        ],
        "codeTabs": [
          {
            "lang": "kotlin",
            "label": "Kotlin",
            "filename": "Billing.kt",
            "code": "val of = OpenFiliateAndroid(publishableKey = \"{{PUBLISHABLE_KEY}}\")\n\n// redeemCode is a suspend function: call it from a coroutine\nlifecycleScope.launch {\n    val redemption = of.redeemCode(\"MAYA20\", appUserId = currentUserId)\n\n    val params = BillingFlowParams.newBuilder()\n        .setProductDetailsParamsList(productDetailsParamsList)\n        .setObfuscatedAccountId(OpenFiliateAndroid.deriveGoogleObfuscatedAccountId(currentUserId))\n        .build()\n    billingClient.launchBillingFlow(activity, params)\n}"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`identifyCustomer(appUserId, email)`: get the store tokens of a user who is already linked to a partner (by a redeemed code or by your server). To link a partner click, send its `clickId` from your server with `POST /v1/customers`.",
          "Then connect [Google Play](guide:google-play) (or [RevenueCat](guide:revenuecat) / [Adapty](guide:adapty)) so purchases are recorded."
        ]
      }
    ]
  },
  {
    "id": "sdk-react-native",
    "aliases": [
      "react-native",
      "expo",
      "sdk-mobile"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "React Native & Expo SDK",
    "shortTitle": "React Native",
    "summary": "Redeem partner codes in React Native and Expo apps, unlock offers, and pass attribution to RevenueCat.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "bash",
            "label": "npm",
            "filename": "terminal",
            "code": "npm install @openfiliate/sdk-mobile"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Redeem a code",
        "paragraphs": [
          "Mobile SDKs use the **publishable key** (`of_pk_…`), safe to ship in an app. Sales are reported by the store or your billing service (App Store, Google Play, RevenueCat, Adapty), not by the app."
        ],
        "codeTabs": [
          {
            "lang": "typescript",
            "label": "React Native",
            "filename": "Paywall.tsx",
            "code": "import { Platform } from \"react-native\";\nimport { OpenFiliateMobile } from \"@openfiliate/sdk-mobile\";\n\nconst of = new OpenFiliateMobile({ publishableKey: \"{{PUBLISHABLE_KEY}}\" });\n\nconst res = await of.redeemCoupon({ code, appUserId, platform: Platform.OS === \"android\" ? \"android\" : \"ios\" });\nif (!res.valid) throw new Error(res.reason ?? \"Invalid code\");\nif (res.rewardPayload?.subscriberAttributes) {\n  await Purchases.setAttributes(res.rewardPayload.subscriberAttributes); // RevenueCat\n}"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`trackClick({ handle })` and `handlePlayInstallReferrer(referrer)`: credit installs from partner links.",
          "`identifyCustomer({ externalId, email })`: link the signed-up user to the partner.",
          "Then connect [RevenueCat](guide:revenuecat), [Adapty](guide:adapty), the [App Store](guide:app-store) or [Google Play](guide:google-play) so purchases are recorded."
        ]
      }
    ]
  },
  {
    "id": "sdk-flutter",
    "aliases": [
      "flutter",
      "dart"
    ],
    "category": "sdks",
    "categoryLabel": "SDKs",
    "title": "Flutter SDK",
    "shortTitle": "Flutter",
    "summary": "Redeem partner codes in Flutter apps on iOS, Android and web, and unlock the partner's offer.",
    "readingMinutes": 4,
    "surfaces": [
      "cloud",
      "oss"
    ],
    "sections": [
      {
        "id": "install",
        "heading": "Install",
        "paragraphs": [],
        "codeTabs": [
          {
            "lang": "yaml",
            "label": "pubspec.yaml",
            "filename": "pubspec.yaml",
            "code": "dependencies:\n  openfiliate_flutter: ^1.1.1"
          }
        ]
      },
      {
        "id": "usage",
        "heading": "Redeem a code",
        "paragraphs": [
          "Mobile SDKs use the **publishable key** (`of_pk_…`), safe to ship in an app. Sales are reported by the store or your billing service (App Store, Google Play, RevenueCat, Adapty), not by the app."
        ],
        "codeTabs": [
          {
            "lang": "dart",
            "label": "Dart",
            "filename": "paywall.dart",
            "code": "import 'package:openfiliate_flutter/openfiliate_flutter.dart';\n\nfinal of = OpenFiliateFlutter(publishableKey: '{{PUBLISHABLE_KEY}}');\nfinal res = await of.redeemCode(code: 'MAYA20', appUserId: currentUserId);\nif (res.valid) {\n  // Unlock the partner's offer, then buy through StoreKit / Play Billing or RevenueCat.\n}"
          }
        ]
      },
      {
        "id": "more",
        "heading": "Also included",
        "paragraphs": [],
        "bullets": [
          "`identifyCustomer(...)`: link the user to the partner.",
          "Then connect the store or your billing service so purchases are recorded."
        ]
      }
    ]
  }
] as unknown as DocGuideEntry[]).map((g) => ({ ...g, callouts: [...(g.callouts ?? []), ...sdkPageCallouts(g.id)] })) as ReadonlyArray<DocGuideEntry>;
