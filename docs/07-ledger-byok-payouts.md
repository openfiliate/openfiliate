---
title: "Ledger, Payouts and Tax Forms"
edition: "open-source-self-hosted"
category: "Day-2 Ops, Payouts & AI"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/ledger-byok-payouts"
markdown_url: "https://docs.openfiliate.com/oss/ledger-byok-payouts.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Ledger, Payouts and Tax Forms

> **What this covers:** how commissions mature, how to pay partners with your own provider accounts or CSV files, and how tax forms and 1099 reporting work.
> **You need:** a deployed instance with the Workflow bindings ([Deploy to Cloudflare](./04-cloudflare-deploy.md#bindings)) and a secret API key.

## How commissions mature

Every hour (cron `0 * * * *`) the Worker looks for `pending` commissions whose refund hold window has passed (`hold_window_days`, default 30; in-app purchases wait at least 30 days). It re-checks fraud status, moves the amount from `pending` to `payable` in `ProgramLedgerDO`, and applies automatic tier upgrades.

You can also start the Workflows yourself:

```bash
# Run commission maturation now (CommissionMaturationWorkflow)
curl -X POST "https://affiliates.example.com/v1/workflows/mature" \
  -H "Authorization: Bearer of_sk_live_your_key" \
  -H "Content-Type: application/json" \
  -d '{"programId":"prg_flagship"}'

# Save a report of payable balances to R2; pays nobody (PayoutExportWorkflow)
curl -X POST "https://affiliates.example.com/v1/workflows/payout-export" \
  -H "Authorization: Bearer of_sk_live_your_key" \
  -H "Content-Type: application/json" \
  -d ''{"programId":"prg_flagship"}'
```

Both return `202` with a Workflow `instanceId`; check progress with `GET /v1/workflows/mature/<instanceId>` or `GET /v1/workflows/payout-export/<instanceId>`. To download a payout batch as CSV, use `GET /v1/payout-batches/{id}/export.csv`.

## Paying partners

The self-hosted edition charges no platform fee. Choose either way per payout run:

- **Your own provider keys (direct payouts).** Save your Stripe Connect, Wise, PayPal Payouts or Circle USDC credentials (or a signed treasury webhook) in the console. They are stored encrypted. Every transfer sends a deterministic `Idempotency-Key`, so a retried request never pays twice. The executor is `executeMerchantByokBatch`.
- **CSV export.** Download a CSV for your bank, PayPal or Wise from the payouts page, pay it there, then mark the run as paid. The ledger moves the amounts from `locked` to `paid`.

### Payouts stuck in "sent"

A payout item moves from `sent` to `settled` (or back to the partner's balance) when the provider's webhook arrives. If a webhook is lost, the scheduled job asks the provider directly about any item still `sent` after 48 hours:

| Rail | What is checked | Result |
| --- | --- | --- |
| Stripe Connect | The transfer | Exists: settled. Fully reversed: unlocked |
| Wise | Transfer status | `outgoing_payment_sent`: settled. Cancelled, refunded or bounced: unlocked |
| PayPal | Payout item status | `SUCCESS`: settled. Failed, returned or blocked: unlocked. Unclaimed: keep waiting |

Anything ambiguous is left alone and checked again on the next run. Items on rails that can't be queried (for example USDC or CSV exports) get one `payout.needs_reconciliation` audit entry after 7 days so someone can confirm them by hand.

## Tax forms and 1099 reporting

- **Tax gate.** You can require a verified W-9, W-8BEN or EU DAC7 profile before a partner is paid.
- **Backup withholding.** When you verify a tax profile you can set a backup withholding rate (for example 24% under IRS §3406). Withheld amounts post to `TAX_WITHHOLDING_PAYABLE` and are reported in Form 1099-NEC box 4.
- **1099-K rails.** Payments through `stripe_connect`, `paypal` and `stripe_customer_credit` are reported by the payment network on Form 1099-K, so they are left out of 1099-NEC box 1.
- **Threshold.** The 1099-NEC threshold is $600 for tax years up to 2025 and $2,000 from tax year 2026.
- **Year boundaries.** A payment belongs to the calendar year in which it was made in the payer's time zone (default `America/New_York`; pass `timeZone=` on the 1099 endpoints to change it), not UTC.
- **Totals.** The threshold is assessed per payee across the whole workspace, so a partner paid in several programs is reported when the combined amount reaches it. Each row includes `workspace_direct_1099_nec_usd_minor`.

## Next

- [Backups and upgrades](./09-backups-upgrades.md): audit the ledger after upgrades.
- [Architecture](./03-architecture.md#why-money-goes-through-a-durable-object): why the ledger lives in a Durable Object.
