---
title: "Operating Double-Entry Ledgers, BYOK Direct Payouts & Tax Vaults"
edition: "open-source-self-hosted"
category: "Day-2 Ops, Payouts & AI"
lang: "en"
canonical_url: "https://docs.openfiliate.com/oss/ledger-byok-payouts"
markdown_url: "https://docs.openfiliate.com/oss/ledger-byok-payouts.md"
license: "ELv2 (Server) / MIT (SDKs)"
---

# Operating Double-Entry Ledgers, BYOK Direct Payouts & Tax Vaults

> Manage hold-window maturation crons, execute direct BYOK payouts via Stripe Connect, Wise, PayPal, or USDC, export Mass-Pay CSVs, and verify W-9/W-8BEN/DAC7 forms.

## Hourly Maturation Cron & Durable Workflows

Your self-hosted Worker's hourly cron trigger (`0 * * * *`) scans pending commissions whose refund hold window (`holdDays`, default 30 days) has elapsed, re-checks fraud status, transitions funds from `pending -> payable` inside `ProgramLedgerDO`, and evaluates automatic VIP tier upgrades.

You can also trigger any workflow on demand via authenticated REST calls:

### Trigger Maturation & Payout Workflows (`ops.sh`)

```bash
# Trigger CommissionMaturationWorkflow on demand
curl -X POST "https://affiliates.yourdomain.com/v1/workflows/mature" \
  -H "Authorization: Bearer of_sk_live_your_key" \
  -H "Content-Type: application/json" \
  -d '{"programId":"prg_flagship"}'

# Trigger PayoutExportWorkflow for a batch
curl -X POST "https://affiliates.yourdomain.com/v1/workflows/payout-export" \
  -H "Authorization: Bearer of_sk_live_your_key" \
  -H "Content-Type: application/json" \
  -d '{"programId":"prg_flagship","batchId":"pbt_01"}'
```

## Payouts Stuck in "Sent"

A payout item moves from `sent` to `settled` (or back to the partner's balance) when the provider's webhook arrives. If a webhook is lost, the scheduled job asks the provider directly for any item still `sent` after 48 hours:

| Rail | What is checked | Result |
| --- | --- | --- |
| Stripe Connect | The transfer | Exists → settled; fully reversed → unlocked |
| Wise | Transfer status | `outgoing_payment_sent` → settled; cancelled / refunded / bounced → unlocked |
| PayPal | Payout item status | `SUCCESS` → settled; failed / returned / blocked → unlocked; unclaimed → keep waiting |

Anything ambiguous is left alone and checked again on the next run. Items on rails that can't be queried (for example USDC or manual exports) get one **`payout.needs_reconciliation`** audit entry after 7 days so someone can confirm them by hand.

## US 1099 Year Boundaries and Totals

- A payment belongs to the calendar year in which it was made in the payer's time zone (default `America/New_York`; pass `timeZone=` on the 1099 endpoints to change it), not in UTC.
- The 1099-NEC threshold is assessed per payee across the whole workspace, so a partner paid in several programs is reported when the combined amount reaches the threshold. Each row includes `workspace_direct_1099_nec_usd_minor`.

## BYOK Direct Rails vs. Mass-Pay CSV Settlement

Self-hosted deployments support two 0%-platform-fee disbursement workflows:

- **Automated BYOK Direct APIs (`executeMerchantByokBatch`)**: Store your own Stripe Connect (`sk_live_...`), Wise API token + RSA webhook key, PayPal Payouts OAuth client/secret, Circle USDC key, or custom signed treasury webhook inside the AES-256-GCM encrypted provider vault. Every transfer sends a deterministic `Idempotency-Key` so network retries never double-pay.
- **Mass-Pay CSV Export & Manual Reconciliation**: Generate Wise Batch CSV, PayPal MassPay CSV, or Generic Accounting CSV files from Console -> Payouts, upload to your bank/payment portal, and mark the batch settled to transition `locked -> paid` in `ProgramLedgerDO`.
- **Tax Gate & 24% Backup Withholding**: Require verified W-9 / W-8BEN / EU DAC7 profiles before payout release, automatically withhold 24% IRS §3406 federal backup withholding into `TAX_WITHHOLDING_PAYABLE` (Form 1099-NEC Box 4) when required, exclude TPSO Form 1099-K rails (`stripe_connect`, `paypal`, `stripe_customer_credit`) from Form 1099-NEC Box 1, and export year-end Form 1099-NEC (`$2,000` threshold for tax years 2026+, `$600` for `<= 2025`) and EU DAC7 schedules.
