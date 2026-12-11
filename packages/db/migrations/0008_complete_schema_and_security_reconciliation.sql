-- 0008_complete_schema_and_security_reconciliation.sql
-- Reconciles standalone D1 SQL migrations 100% with runtime applyDataPlaneSchema:
-- 1. Adds order_aliases (cross-event Stripe/Shopify/MoR subscription refund & dispute mapping)
-- 2. Adds system_locks (atomic setup bootstrap lock) & auth_rate_limits (login/reset brute-force guard)
-- 3. Adds team_invitations, geo-targeted commission_rules, backup withholding on payout_items,
--    refund_events.event_kind ('refund' vs 'dispute'), GDPR redaction timestamps, and S2S postback URLs
-- 4. Rebuilds legacy CHECK constraints safely with PRAGMA defer_foreign_keys = ON

ALTER TABLE commission_rules ADD COLUMN country_codes_json TEXT;
ALTER TABLE payout_items ADD COLUMN tax_withheld_minor INTEGER NOT NULL DEFAULT 0;
ALTER TABLE refund_events ADD COLUMN event_kind TEXT NOT NULL DEFAULT 'refund';
ALTER TABLE program_guardrails ADD COLUMN s2s_postback_url TEXT;
ALTER TABLE customers ADD COLUMN gdpr_redacted_at INTEGER;
ALTER TABLE deal_registrations ADD COLUMN gdpr_redacted_at INTEGER;

ALTER TABLE affiliate_tax_profiles ADD COLUMN tin_encrypted TEXT;
ALTER TABLE affiliate_tax_profiles ADD COLUMN tin_issuing_country TEXT;
ALTER TABLE affiliate_tax_profiles ADD COLUMN vat_id TEXT;
ALTER TABLE affiliate_tax_profiles ADD COLUMN birth_date TEXT;
ALTER TABLE affiliate_tax_profiles ADD COLUMN business_reg_number TEXT;
ALTER TABLE affiliate_tax_profiles ADD COLUMN permanent_establishment_countries_json TEXT DEFAULT '[]';
ALTER TABLE affiliate_tax_profiles ADD COLUMN backup_withholding_bps INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS order_aliases (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  alias_id TEXT NOT NULL,
  conversion_id TEXT NOT NULL REFERENCES conversions(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, program_id, env_mode, alias_id)
);
CREATE INDEX IF NOT EXISTS idx_order_aliases_conv ON order_aliases(org_id, conversion_id);

CREATE TABLE IF NOT EXISTS team_invitations (
  token_hash TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  revoked_at INTEGER
);

CREATE TABLE IF NOT EXISTS system_locks (
  lock_key TEXT PRIMARY KEY,
  owner_id TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_rate_limits (
  bucket_key TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_auth_rate_limits_bucket ON auth_rate_limits(bucket_key, attempted_at);

PRAGMA defer_foreign_keys = ON;

-- Rebuild deal_registrations to support 'submitted' status and normalized_email_hash without legacy normalized_prospect_email NOT NULL constraint
CREATE TABLE IF NOT EXISTS deal_registrations_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  prospect_email TEXT NOT NULL,
  normalized_email_hash TEXT NOT NULL,
  prospect_domain TEXT,
  company_name TEXT NOT NULL,
  contact_name TEXT,
  estimated_value_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'pending', 'approved', 'rejected', 'converted', 'expired')),
  reviewer_note TEXT,
  converted_customer_id TEXT,
  expires_at INTEGER NOT NULL,
  gdpr_redacted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  reviewed_at INTEGER
);
INSERT OR IGNORE INTO deal_registrations_v3 (
  id, org_id, program_id, env_mode, affiliate_id, prospect_email, normalized_email_hash,
  prospect_domain, company_name, contact_name, estimated_value_minor, currency, notes,
  status, reviewer_note, converted_customer_id, expires_at, gdpr_redacted_at, created_at, updated_at, reviewed_at
) SELECT
  id, org_id, program_id, COALESCE(env_mode, 'live'), affiliate_id, prospect_email,
  COALESCE(NULLIF(normalized_email_hash, ''), prospect_email),
  prospect_domain, company_name, contact_name, COALESCE(estimated_value_minor, 0), COALESCE(currency, 'USD'), COALESCE(notes, ''),
  status, reviewer_note, converted_customer_id, expires_at, gdpr_redacted_at, created_at, COALESCE(updated_at, created_at), reviewed_at
FROM deal_registrations;
DROP TABLE deal_registrations;
ALTER TABLE deal_registrations_v3 RENAME TO deal_registrations;
CREATE INDEX IF NOT EXISTS idx_deal_regs_prog ON deal_registrations(org_id, program_id, env_mode, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deal_regs_email ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_regs_active_prospect ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash) WHERE status IN ('submitted', 'pending', 'approved');

-- Rebuild affiliate_tax_profiles to allow 'DAC7'
CREATE TABLE IF NOT EXISTS affiliate_tax_profiles_v3 (
  affiliate_id TEXT PRIMARY KEY REFERENCES affiliates(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'individual' CHECK (entity_type IN ('individual', 'corporation', 'llc', 'partnership')),
  country_code TEXT NOT NULL DEFAULT 'US',
  tax_form_type TEXT NOT NULL CHECK (tax_form_type IN ('W9', 'W8BEN', 'W8BENE', 'DAC7')),
  tin_last4 TEXT NOT NULL,
  tin_encrypted TEXT,
  tin_issuing_country TEXT,
  vat_id TEXT,
  birth_date TEXT,
  business_reg_number TEXT,
  permanent_establishment_countries_json TEXT DEFAULT '[]',
  backup_withholding_bps INTEGER NOT NULL DEFAULT 0,
  address_line TEXT DEFAULT '',
  electronic_signature TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('unsubmitted', 'pending_review', 'verified', 'rejected')),
  review_note TEXT,
  expires_at INTEGER,
  signed_at INTEGER NOT NULL,
  verified_at INTEGER
);
INSERT OR IGNORE INTO affiliate_tax_profiles_v3 SELECT
  affiliate_id, org_id, program_id, legal_name, entity_type, country_code, tax_form_type,
  tin_last4, tin_encrypted, tin_issuing_country, vat_id, birth_date, business_reg_number,
  COALESCE(permanent_establishment_countries_json, '[]'), COALESCE(backup_withholding_bps, 0),
  address_line, electronic_signature, status, review_note, expires_at, signed_at, verified_at
FROM affiliate_tax_profiles;
DROP TABLE affiliate_tax_profiles;
ALTER TABLE affiliate_tax_profiles_v3 RENAME TO affiliate_tax_profiles;
CREATE INDEX IF NOT EXISTS idx_tax_profiles_prog_status ON affiliate_tax_profiles(org_id, program_id, status);

-- Rebuild billing_connectors to allow 'adapty', 'woocommerce', 'polar'
CREATE TABLE IF NOT EXISTS billing_connectors_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('stripe', 'revenuecat', 'adapty', 'apple_app_store', 'google_play', 'shopify', 'woocommerce', 'paddle', 'lemonsqueezy', 'polar')),
  inbound_webhook_token TEXT NOT NULL UNIQUE,
  credentials_enc TEXT NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error')),
  last_event_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, provider)
);
INSERT OR IGNORE INTO billing_connectors_v3 SELECT * FROM billing_connectors;
DROP TABLE billing_connectors;
ALTER TABLE billing_connectors_v3 RENAME TO billing_connectors;

-- Rebuild affiliates to allow 'crypto_usdc' and 'ach'
CREATE TABLE IF NOT EXISTS affiliates_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live' CHECK (env_mode IN ('live', 'test')),
  creator_passport_id TEXT,
  group_id TEXT REFERENCES affiliate_groups(id) ON DELETE SET NULL,
  parent_affiliate_id TEXT REFERENCES affiliates(id) ON DELETE SET NULL,
  referral_handle TEXT NOT NULL,
  external_legacy_id TEXT,
  email TEXT NOT NULL,
  normalized_email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'rejected', 'banned_fraud')),
  application_answers_json TEXT DEFAULT '{}',
  payout_method_type TEXT CHECK (payout_method_type IN ('stripe_connect', 'wise', 'paypal', 'crypto_usdc', 'ach', 'wire', 'manual')),
  payout_details_encrypted TEXT,
  last_portal_ip_subnet TEXT,
  accepted_terms_version INTEGER NOT NULL DEFAULT 1,
  preferred_locale TEXT DEFAULT 'en',
  preferred_coupon_code TEXT,
  rejection_reason TEXT,
  password_updated_at INTEGER,
  gdpr_redacted_at INTEGER,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  UNIQUE (org_id, program_id, env_mode, referral_handle),
  UNIQUE (org_id, program_id, env_mode, email)
);
INSERT OR IGNORE INTO affiliates_v3 (
  id, org_id, program_id, env_mode, creator_passport_id, group_id, parent_affiliate_id,
  referral_handle, external_legacy_id, email, normalized_email, display_name, password_hash,
  status, application_answers_json, payout_method_type, payout_details_encrypted,
  last_portal_ip_subnet, accepted_terms_version, preferred_locale, preferred_coupon_code,
  rejection_reason, password_updated_at, gdpr_redacted_at, created_at, approved_at
) SELECT
  id, org_id, program_id, env_mode, creator_passport_id, group_id, parent_affiliate_id,
  referral_handle, external_legacy_id, email, normalized_email, display_name, password_hash,
  status, application_answers_json, payout_method_type, payout_details_encrypted,
  last_portal_ip_subnet, accepted_terms_version, COALESCE(preferred_locale, 'en'), preferred_coupon_code,
  rejection_reason, password_updated_at, gdpr_redacted_at, created_at, approved_at
FROM affiliates;
DROP TABLE affiliates;
ALTER TABLE affiliates_v3 RENAME TO affiliates;
CREATE INDEX IF NOT EXISTS idx_affiliates_program_status ON affiliates(org_id, program_id, env_mode, status);
CREATE INDEX IF NOT EXISTS idx_affiliates_parent ON affiliates(org_id, parent_affiliate_id) WHERE parent_affiliate_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_norm_email ON affiliates(org_id, program_id, normalized_email);
CREATE INDEX IF NOT EXISTS idx_affiliates_legacy ON affiliates(org_id, program_id, external_legacy_id) WHERE external_legacy_id IS NOT NULL;

-- Rebuild referral_links to allow 'safelink'
CREATE TABLE IF NOT EXISTS referral_links_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  short_slug TEXT NOT NULL,
  destination_url TEXT NOT NULL,
  link_mode TEXT NOT NULL DEFAULT 'direct' CHECK (link_mode IN ('direct', 'web_to_app_bridge', 'safelink')),
  default_sub1 TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, short_slug)
);
INSERT OR IGNORE INTO referral_links_v3 SELECT * FROM referral_links;
DROP TABLE referral_links;
ALTER TABLE referral_links_v3 RENAME TO referral_links;

-- Rebuild customers to allow 'deal_registration'
CREATE TABLE IF NOT EXISTS customers_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  env_mode TEXT NOT NULL DEFAULT 'live',
  external_id TEXT NOT NULL,
  stripe_customer_id TEXT,
  apple_original_transaction_id TEXT,
  apple_app_account_token TEXT,
  google_purchase_token_hash TEXT,
  normalized_email_hash TEXT,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  secondary_affiliate_id TEXT REFERENCES affiliates(id),
  attribution_method TEXT NOT NULL CHECK (attribution_method IN ('link_click', 'web_coupon', 'mobile_coupon', 'apple_offer_code', 'manual_api', 'deal_registration')),
  click_id TEXT,
  coupon_id TEXT REFERENCES coupons(id),
  sub1 TEXT, sub2 TEXT, sub3 TEXT, sub4 TEXT, sub5 TEXT,
  subscription_status TEXT NOT NULL DEFAULT 'lead' CHECK (subscription_status IN ('lead', 'trialing', 'active', 'past_due', 'canceled', 'refunded')),
  paid_invoice_count INTEGER NOT NULL DEFAULT 0,
  total_net_revenue_minor INTEGER NOT NULL DEFAULT 0,
  total_commission_minor INTEGER NOT NULL DEFAULT 0,
  trial_started_at INTEGER,
  first_paid_at INTEGER,
  churned_at INTEGER,
  attribution_blocked INTEGER NOT NULL DEFAULT 0,
  gdpr_redacted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, env_mode, external_id)
);
INSERT OR IGNORE INTO customers_v3 (
  id, org_id, program_id, env_mode, external_id, stripe_customer_id,
  apple_original_transaction_id, apple_app_account_token, google_purchase_token_hash,
  normalized_email_hash, affiliate_id, secondary_affiliate_id, attribution_method,
  click_id, coupon_id, sub1, sub2, sub3, sub4, sub5, subscription_status,
  paid_invoice_count, total_net_revenue_minor, total_commission_minor,
  trial_started_at, first_paid_at, churned_at, attribution_blocked, gdpr_redacted_at, created_at, updated_at
) SELECT
  id, org_id, program_id, env_mode, external_id, stripe_customer_id,
  apple_original_transaction_id, apple_app_account_token, google_purchase_token_hash,
  normalized_email_hash, affiliate_id, secondary_affiliate_id, attribution_method,
  click_id, coupon_id, sub1, sub2, sub3, sub4, sub5, subscription_status,
  paid_invoice_count, total_net_revenue_minor, total_commission_minor,
  trial_started_at, first_paid_at, churned_at, COALESCE(attribution_blocked, 0), gdpr_redacted_at, created_at, updated_at
FROM customers;
DROP TABLE customers;
ALTER TABLE customers_v3 RENAME TO customers;
CREATE INDEX IF NOT EXISTS idx_customers_affiliate ON customers(org_id, affiliate_id, subscription_status);
CREATE INDEX IF NOT EXISTS idx_customers_stripe ON customers(org_id, program_id, stripe_customer_id) WHERE stripe_customer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_apple_tx ON customers(org_id, program_id, apple_original_transaction_id) WHERE apple_original_transaction_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_apple_token ON customers(org_id, program_id, apple_app_account_token) WHERE apple_app_account_token IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_email_hash ON customers(org_id, program_id, env_mode, normalized_email_hash) WHERE normalized_email_hash IS NOT NULL;

-- Rebuild conversions to allow 'lead' event_kind
CREATE TABLE IF NOT EXISTS conversions_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id),
  env_mode TEXT NOT NULL DEFAULT 'live',
  external_event_id TEXT NOT NULL,
  external_order_id TEXT NOT NULL,
  alternate_order_id TEXT,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id),
  coupon_id TEXT REFERENCES coupons(id),
  channel TEXT NOT NULL CHECK (channel IN ('web', 'ios', 'android', 'api')),
  event_kind TEXT NOT NULL CHECK (event_kind IN ('initial', 'renewal', 'one_time', 'upgrade', 'downgrade', 'lead')),
  sku_code TEXT,
  original_currency TEXT NOT NULL,
  original_gross_minor INTEGER NOT NULL,
  base_currency TEXT NOT NULL,
  fx_rate_micros INTEGER NOT NULL DEFAULT 1000000,
  gross_amount_minor INTEGER NOT NULL,
  tax_amount_minor INTEGER NOT NULL DEFAULT 0,
  store_fee_amount_minor INTEGER NOT NULL DEFAULT 0,
  net_basis_amount_minor INTEGER NOT NULL,
  refunded_amount_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'flagged_hold', 'approved', 'partially_refunded', 'voided', 'clawed_back', 'rejected')),
  risk_score INTEGER NOT NULL DEFAULT 0,
  risk_reasons_json TEXT DEFAULT '[]',
  matures_at INTEGER NOT NULL,
  approved_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (org_id, program_id, env_mode, external_event_id)
);
INSERT INTO conversions_v3 (
  id, org_id, program_id, env_mode, external_event_id, external_order_id, alternate_order_id,
  customer_id, affiliate_id, coupon_id, channel, event_kind, sku_code,
  original_currency, original_gross_minor, base_currency, fx_rate_micros,
  gross_amount_minor, tax_amount_minor, store_fee_amount_minor, net_basis_amount_minor,
  refunded_amount_minor, status, risk_score, risk_reasons_json,
  matures_at, approved_at, created_at
) SELECT
  id, org_id, program_id, COALESCE(env_mode, 'live'), external_event_id, external_order_id, alternate_order_id,
  customer_id, affiliate_id, coupon_id, channel, event_kind, sku_code,
  original_currency, original_gross_minor, base_currency, COALESCE(fx_rate_micros, 1000000),
  gross_amount_minor, COALESCE(tax_amount_minor, 0), COALESCE(store_fee_amount_minor, 0), net_basis_amount_minor,
  COALESCE(refunded_amount_minor, 0), status, COALESCE(risk_score, 0), COALESCE(risk_reasons_json, '[]'),
  matures_at, approved_at, created_at
FROM conversions;
DROP TABLE conversions;
ALTER TABLE conversions_v3 RENAME TO conversions;
CREATE INDEX IF NOT EXISTS idx_conversions_maturation ON conversions(org_id, program_id, env_mode, status, matures_at);
CREATE INDEX IF NOT EXISTS idx_conversions_affiliate ON conversions(org_id, affiliate_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversions_order ON conversions(org_id, program_id, external_order_id);
CREATE INDEX IF NOT EXISTS idx_conversions_env_order ON conversions(org_id, program_id, env_mode, external_order_id);
CREATE INDEX IF NOT EXISTS idx_conversions_alt_order ON conversions(org_id, program_id, env_mode, alternate_order_id) WHERE alternate_order_id IS NOT NULL;

-- Rebuild affiliate_balances_projection to composite PRIMARY KEY (affiliate_id, env_mode)
CREATE TABLE IF NOT EXISTS affiliate_balances_projection_v3 (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  affiliate_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  pending_minor INTEGER NOT NULL DEFAULT 0,
  payable_minor INTEGER NOT NULL DEFAULT 0,
  locked_minor INTEGER NOT NULL DEFAULT 0,
  lifetime_paid_minor INTEGER NOT NULL DEFAULT 0,
  last_ledger_seq INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (affiliate_id, env_mode)
);
INSERT OR IGNORE INTO affiliate_balances_projection_v3 (
  org_id, program_id, env_mode, affiliate_id, currency, pending_minor,
  payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at
) SELECT
  org_id, program_id, COALESCE(env_mode, 'live'), affiliate_id, currency, pending_minor,
  payable_minor, locked_minor, lifetime_paid_minor, last_ledger_seq, updated_at
FROM affiliate_balances_projection;
DROP TABLE affiliate_balances_projection;
ALTER TABLE affiliate_balances_projection_v3 RENAME TO affiliate_balances_projection;

-- Rebuild payout_requests to allow 'canceled'
CREATE TABLE IF NOT EXISTS payout_requests_v3 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  currency TEXT NOT NULL DEFAULT 'USD',
  requested_amount_minor INTEGER NOT NULL,
  payout_rail TEXT NOT NULL DEFAULT 'stripe_connect',
  destination_summary TEXT,
  tax_verified_snapshot INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'locked_in_batch', 'settled', 'held_missing_tax', 'failed_unlocked', 'rejected', 'canceled')),
  batch_id TEXT,
  payout_item_id TEXT,
  external_transfer_id TEXT,
  invoice_number TEXT NOT NULL,
  note TEXT,
  requested_at INTEGER NOT NULL,
  processed_at INTEGER
);
INSERT OR IGNORE INTO payout_requests_v3 SELECT * FROM payout_requests;
DROP TABLE payout_requests;
ALTER TABLE payout_requests_v3 RENAME TO payout_requests;
CREATE INDEX IF NOT EXISTS idx_payout_requests_prog ON payout_requests(org_id, program_id, status, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_payout_requests_aff ON payout_requests(affiliate_id, requested_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_requests_one_open ON payout_requests(org_id, program_id, affiliate_id) WHERE status IN ('requested', 'locked_in_batch');

PRAGMA defer_foreign_keys = OFF;
