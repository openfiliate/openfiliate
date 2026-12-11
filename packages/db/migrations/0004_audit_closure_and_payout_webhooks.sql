-- 0004_audit_closure_and_payout_webhooks.sql
-- Adds payout webhook configuration & event ledger tables plus partner/tax/bonus lifecycle columns.

CREATE TABLE IF NOT EXISTS payout_provider_webhooks (
  program_id TEXT PRIMARY KEY REFERENCES programs(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  webhook_token TEXT NOT NULL UNIQUE,
  usdc_api_key_enc TEXT,
  usdc_network TEXT NOT NULL DEFAULT 'base' CHECK (usdc_network IN ('base', 'polygon', 'arbitrum', 'solana')),
  usdc_api_base TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payout_webhook_events (
  event_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT,
  provider TEXT NOT NULL,
  payout_item_id TEXT,
  event_type TEXT NOT NULL,
  status_applied TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  processed_at INTEGER NOT NULL
);

ALTER TABLE affiliates ADD COLUMN rejection_reason TEXT;
ALTER TABLE affiliates ADD COLUMN password_updated_at INTEGER;
ALTER TABLE affiliate_tax_profiles ADD COLUMN review_note TEXT;
ALTER TABLE affiliate_tax_profiles ADD COLUMN expires_at INTEGER;
ALTER TABLE milestone_bonus_awards ADD COLUMN award_period_key TEXT NOT NULL DEFAULT 'lifetime';
