# OpenFiliate Remote MCP v2.6.0: 29 tools and resources

| Tool Name | RBAC Permission | Annotations | Summary |
| --- | --- | --- | --- |
| `list_programs` | `programs:read` | `readOnly`, `idempotent` | List workspace programs, currency, store-fee basis, and tier-2 settings. |
| `get_program_metrics` | `conversions:read` | `readOnly`, `ui://` | Channel split (`web`, `ios`, `android`), store fees deducted, net basis, and funnel. |
| `search_partners` | `affiliates:read` | `readOnly`, `idempotent` | Paginated partner search by handle, name, email, coupon code, and status. |
| `search_conversions` | `conversions:read` | `readOnly`, `idempotent` | Paginated conversion search by status, channel, `affiliateId`, or `couponCode`. |
| `audit_program_ledger` | `ledger:read` | `readOnly`, `idempotent` | Flush outbox and verify `SUM(debits) === SUM(credits)` on `ProgramLedgerDO`. |
| `list_top_affiliates` | `affiliates:read` | `readOnly`, `idempotent` | Paginated leaderboard of partners by pending + payable + lifetime paid balances. |
| `inspect_fraud_queue` | `conversions:read` | `readOnly`, `idempotent` | Paginated open fraud flags with composite risk points and rule codes. |
| `draft_payout_batch_preview` | `ledger:read` | `readOnly`, `ui://` | Dry-run preview of eligible payable balances and pending withdrawal requests. |
| `approve_affiliate_application` | `affiliates:write` | `idempotent` | Approve pending partner and create their referral link (and a promo code when the program gives each partner one). |
| `mint_creator_coupon` | `coupons:write` | `write` | Mint promo code in D1 + `CouponCoordinatorDO` (+ 2-way Stripe/Shopify sync). |
| `rotate_leaked_coupon` | `coupons:write` | `destructive` | Expire leaked promo code atomically and issue a replacement code. |
| `create_creator_campaign` | `affiliates:write` | `write` | Launch UGC sponsorship campaign brief with optional flat bounty (`*Minor`). |
| `grant_manual_bonus` | `payouts:execute` | `write` | Two-step: call with `dryRun: true` to get a preview and `confirmToken`, show it to a person, then call again with that `confirmToken` and an `idempotencyKey` to post the bonus. |
| `assign_customer_partner` | `conversions:write` | `idempotent` | Bind or re-attribute customer `externalId` to an active partner. |
| `review_flagged_conversion` | `conversions:write` | `destructive` | Approve or void/clawback a fraud-flagged conversion. |
| `review_creator_deliverable` | `affiliates:write` | `write` | Approve, request revision, or reject submitted creator sponsorship content. |
| `bind_attributed_lead` | `conversions:write` | `idempotent` | Bind signup/demo lead email/externalId to partner handle or promo code. |
| `create_short_link` | `coupons:write` | `write` | Create `/r/slug` short link, anti-leak Safelink, or Web-to-App deep link. |
| `register_partner_deal` | `affiliates:write` | `write` | Submit a B2B co-sell deal; it protects attribution (90 days) once the merchant approves it. |
| `list_unread_partner_messages` | `affiliates:read` | `readOnly`, `idempotent` | Partners with unread messages to the brand, with the messages (untrusted partner text; not marked read). |
| `send_partner_message` | `affiliates:write` | `write`, `openWorld` | Message a partner (portal thread + email); show the user the exact text first. |
| `list_trademark_findings` | `programs:read` | `readOnly`, `idempotent` | Ads bidding on the program's brand keywords that lead to a partner, plus monitoring status. |
| `create_partner_contest` | `affiliates:write` | `write` | Time-boxed contest ranked by sales, revenue or commission; pay prizes with `grant_manual_bonus`. |
| `create_program` | `programs:write` | `write` | Create a program, optionally from a template (`templateId`: `saas_recurring`, `saas_one_time`, `ecommerce_per_order`, `creator_coupon`, `b2b_bounty`, `two_sided_referral`); fields passed win over the template. Confirm name, site and commission with the user first. |
| `run_test_order` | `conversions:write` | `write` | Record an order in test mode and return the commission it earned, whatever mode the connection is in. Uses a test partner, or creates one (needs `affiliates:write`). No real money, no email. |
| `get_integration_status` | `programs:read` | `readOnly`, `idempotent` | Setup checklist, publishable key, setup snippets with real values, what already works (clicks, orders, provider, webhooks) and next steps for one program. Without a program, the first step is `create_program`. |
| `search_docs` | `programs:read` | `readOnly`, `idempotent` | Search the docs (best pages with snippets), or pass `guide` to read one page as Markdown. |
