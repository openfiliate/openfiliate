-- 0009_deep_audit_closure.sql
-- Reconciles all deep-round audit schema additions, indexes, idempotency locks, SSO replay protection,
-- customer alias merging, Google Play obfuscated account indexing, W-9 LLC classification, and viewer RBAC.

ALTER TABLE programs ADD COLUMN custom_domain TEXT;
ALTER TABLE programs ADD COLUMN post_termination_sunset_days INTEGER;

ALTER TABLE program_guardrails ADD COLUMN non_commissionable_promos_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE program_guardrails ADD COLUMN excluded_skus_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE program_guardrails ADD COLUMN auto_rotate_leaked_coupons INTEGER NOT NULL DEFAULT 0;

ALTER TABLE affiliates ADD COLUMN payout_updated_at INTEGER;
ALTER TABLE affiliates ADD COLUMN paused_at INTEGER;
ALTER TABLE affiliates ADD COLUMN is_approved_agency INTEGER NOT NULL DEFAULT 0;

ALTER TABLE customers ADD COLUMN google_obfuscated_account_id TEXT;

ALTER TABLE webhook_endpoints ADD COLUMN previous_signing_secret_enc TEXT;
ALTER TABLE webhook_endpoints ADD COLUMN previous_secret_expires_at INTEGER;
ALTER TABLE webhook_endpoints ADD COLUMN signature_format TEXT NOT NULL DEFAULT 'openfiliate_v1';

ALTER TABLE affiliate_tax_profiles ADD COLUMN llc_tax_classification TEXT;

CREATE TABLE IF NOT EXISTS customer_aliases (
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  external_id TEXT NOT NULL,
  customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, program_id, env_mode, external_id)
);
CREATE INDEX IF NOT EXISTS idx_customer_aliases_cus ON customer_aliases(org_id, customer_id);

CREATE TABLE IF NOT EXISTS portal_sso_jti_consumed (
  jti TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  affiliate_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_portal_sso_jti_exp ON portal_sso_jti_consumed(expires_at);

CREATE TABLE IF NOT EXISTS operation_idempotency (
  scope_key TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_operation_idempotency_exp ON operation_idempotency(expires_at);

-- Missing hot-path indexes from schema.ts & Audit 03 [DB-07, DB-08]
CREATE INDEX IF NOT EXISTS idx_payout_batches_prog_status ON payout_batches(org_id, program_id, env_mode, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payout_items_batch ON payout_items(org_id, batch_id);
CREATE INDEX IF NOT EXISTS idx_payout_items_aff ON payout_items(org_id, affiliate_id, status);
CREATE INDEX IF NOT EXISTS idx_payout_items_ext_transfer ON payout_items(external_transfer_id) WHERE external_transfer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_lookup ON webhook_endpoints(org_id, program_id, env_mode, status);
CREATE INDEX IF NOT EXISTS idx_commissions_payout_item ON commissions(org_id, payout_item_id) WHERE payout_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_coupons_google_offer ON coupons(org_id, program_id, env_mode, google_play_offer_id) WHERE google_play_offer_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_secondary_aff ON customers(org_id, secondary_affiliate_id) WHERE secondary_affiliate_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_customers_google_obf ON customers(org_id, program_id, google_obfuscated_account_id) WHERE google_obfuscated_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_org_email_lower ON affiliates(org_id, LOWER(email));
CREATE UNIQUE INDEX IF NOT EXISTS idx_affiliates_norm_email_unique ON affiliates(org_id, program_id, env_mode, normalized_email) WHERE gdpr_redacted_at IS NULL;

PRAGMA defer_foreign_keys = ON;

-- Rebuild affiliates to include 'stripe_customer_credit' payout rail
CREATE TABLE IF NOT EXISTS affiliates_v4 (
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
  payout_method_type TEXT CHECK (payout_method_type IN ('stripe_connect', 'wise', 'paypal', 'crypto_usdc', 'ach', 'wire', 'manual', 'stripe_customer_credit')),
  payout_details_encrypted TEXT,
  last_portal_ip_subnet TEXT,
  accepted_terms_version INTEGER NOT NULL DEFAULT 1,
  preferred_locale TEXT DEFAULT 'en',
  preferred_coupon_code TEXT,
  rejection_reason TEXT,
  password_updated_at INTEGER,
  payout_updated_at INTEGER,
  paused_at INTEGER,
  is_approved_agency INTEGER NOT NULL DEFAULT 0,
  gdpr_redacted_at INTEGER,
  created_at INTEGER NOT NULL,
  approved_at INTEGER,
  UNIQUE (org_id, program_id, env_mode, referral_handle),
  UNIQUE (org_id, program_id, env_mode, email)
);
INSERT INTO affiliates_v4 (
  id, org_id, program_id, env_mode, creator_passport_id, group_id, parent_affiliate_id,
  referral_handle, external_legacy_id, email, normalized_email, display_name, password_hash,
  status, application_answers_json, payout_method_type, payout_details_encrypted,
  last_portal_ip_subnet, accepted_terms_version, preferred_locale, preferred_coupon_code,
  rejection_reason, password_updated_at, payout_updated_at, paused_at, is_approved_agency,
  gdpr_redacted_at, created_at, approved_at
) SELECT
  id, org_id, program_id, env_mode, creator_passport_id, group_id, parent_affiliate_id,
  referral_handle, external_legacy_id, email, normalized_email, display_name, password_hash,
  status, application_answers_json, payout_method_type, payout_details_encrypted,
  last_portal_ip_subnet, accepted_terms_version, COALESCE(preferred_locale, 'en'), preferred_coupon_code,
  rejection_reason, password_updated_at, payout_updated_at, paused_at, COALESCE(is_approved_agency, 0),
  gdpr_redacted_at, created_at, approved_at
FROM affiliates;
DROP TABLE affiliates;
ALTER TABLE affiliates_v4 RENAME TO affiliates;
CREATE INDEX IF NOT EXISTS idx_affiliates_program_status ON affiliates(org_id, program_id, env_mode, status);
CREATE INDEX IF NOT EXISTS idx_affiliates_parent ON affiliates(org_id, parent_affiliate_id) WHERE parent_affiliate_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_norm_email ON affiliates(org_id, program_id, normalized_email);
CREATE INDEX IF NOT EXISTS idx_affiliates_legacy ON affiliates(org_id, program_id, external_legacy_id) WHERE external_legacy_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_affiliates_org_email_lower ON affiliates(org_id, LOWER(email));
CREATE UNIQUE INDEX IF NOT EXISTS idx_affiliates_norm_email_unique ON affiliates(org_id, program_id, env_mode, normalized_email) WHERE gdpr_redacted_at IS NULL;

-- Rebuild migration_imports to include 'lemonsqueezy', 'polar', 'stripe', 'partnerstack'
CREATE TABLE IF NOT EXISTS migration_imports_v2 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id),
  source_platform TEXT NOT NULL CHECK (source_platform IN ('tapfiliate', 'rewardful', 'firstpromoter', 'tolt', 'dub', 'lemonsqueezy', 'polar', 'stripe', 'partnerstack', 'csv', 'oss_bundle')),
  r2_source_key TEXT,
  status TEXT NOT NULL CHECK (status IN ('validating', 'running', 'completed', 'failed')),
  stats_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
INSERT INTO migration_imports_v2 (
  id, org_id, program_id, source_platform, r2_source_key, status, stats_json, created_at, completed_at
) SELECT
  id, org_id, program_id, source_platform, r2_source_key, status, stats_json, created_at, completed_at
FROM migration_imports;
DROP TABLE migration_imports;
ALTER TABLE migration_imports_v2 RENAME TO migration_imports;

-- Rebuild admin_users to include 'viewer' role
CREATE TABLE IF NOT EXISTS admin_users_v2 (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL DEFAULT 'org_default',
  email TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'admin', 'partner_manager', 'finance', 'developer', 'viewer')),
  password_updated_at INTEGER,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
INSERT INTO admin_users_v2 (
  id, org_id, email, full_name, password_hash, role, password_updated_at, created_at, last_login_at
) SELECT
  id, org_id, email, full_name, password_hash, role, password_updated_at, created_at, last_login_at
FROM admin_users;
DROP TABLE admin_users;
ALTER TABLE admin_users_v2 RENAME TO admin_users;

PRAGMA defer_foreign_keys = OFF;
