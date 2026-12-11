-- USDC payout webhooks are verified with their own signing secret (or Circle's signature), never with
-- the USDC API key that moves money.
ALTER TABLE payout_provider_webhooks ADD COLUMN usdc_webhook_secret_enc TEXT;
