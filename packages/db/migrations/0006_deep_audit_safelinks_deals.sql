-- 0006_deep_audit_safelinks_deals.sql
-- Adds SafeLinks dynamic single-use coupon fields, B2B Partner Deal Registrations,
-- co-affiliate sticky split_50_50 support, and hot-path composite D1 indexes.

ALTER TABLE coupons ADD COLUMN is_safelink INTEGER NOT NULL DEFAULT 0;
ALTER TABLE coupons ADD COLUMN parent_coupon_id TEXT;
ALTER TABLE customers ADD COLUMN secondary_affiliate_id TEXT;

CREATE INDEX IF NOT EXISTS idx_clicks_program_aff_time
  ON attributed_clicks(org_id, program_id, env_mode, affiliate_id, clicked_at DESC);
CREATE INDEX IF NOT EXISTS idx_clicks_link
  ON attributed_clicks(link_id) WHERE link_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_email_hash
  ON customers(org_id, program_id, env_mode, normalized_email_hash) WHERE normalized_email_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_conversions_env_order
  ON conversions(org_id, program_id, env_mode, external_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_requests_one_open
  ON payout_requests(org_id, program_id, affiliate_id) WHERE status IN ('requested', 'locked_in_batch');

CREATE TABLE IF NOT EXISTS deal_registrations (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  prospect_email TEXT NOT NULL,
  normalized_prospect_email TEXT NOT NULL,
  prospect_domain TEXT,
  company_name TEXT NOT NULL,
  contact_name TEXT,
  estimated_value_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'converted', 'expired')),
  reviewer_note TEXT,
  converted_customer_id TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_deal_regs_prog
  ON deal_registrations(org_id, program_id, env_mode, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deal_regs_email
  ON deal_registrations(org_id, program_id, env_mode, normalized_prospect_email);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_regs_active_prospect
  ON deal_registrations(org_id, program_id, env_mode, normalized_prospect_email)
  WHERE status IN ('pending', 'approved');
