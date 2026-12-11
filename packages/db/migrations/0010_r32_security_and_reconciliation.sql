-- 0010_r32_security_and_reconciliation.sql
-- Round-32 Security & Schema Reconciliation:
-- 1. IAM-02 & IAM-05: created_by_role / created_by_user_id on local_api_keys; session_version on admin_users
-- 2. WHK-18: pending_webhook_refunds staging table + index for out-of-order refund clawback preservation
-- 3. WHK-20: tenant-scoped PRIMARY KEY (org_id, provider, event_id) on payout_webhook_events
-- 4. OPS-20: partner_contracts, partner_contract_acceptances, and missing referral_links / commissions hot-path indexes

ALTER TABLE local_api_keys ADD COLUMN created_by_role TEXT NOT NULL DEFAULT 'owner';
ALTER TABLE local_api_keys ADD COLUMN created_by_user_id TEXT;

ALTER TABLE admin_users ADD COLUMN session_version INTEGER NOT NULL DEFAULT 1;

ALTER TABLE customers ADD COLUMN client_apple_token_uuid TEXT;
CREATE INDEX IF NOT EXISTS idx_customers_client_apple_token
  ON customers(org_id, program_id, client_apple_token_uuid)
  WHERE client_apple_token_uuid IS NOT NULL;

-- Reconcile partner_contracts and partner_contract_acceptances (OPS-20)
CREATE TABLE IF NOT EXISTS partner_contracts (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  scope_type TEXT NOT NULL DEFAULT 'program' CHECK (scope_type IN ('program', 'group', 'affiliate')),
  scope_target_id TEXT,
  title TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  summary_note TEXT DEFAULT '',
  body_markdown TEXT NOT NULL,
  content_sha256_hex TEXT NOT NULL,
  require_acceptance_before_payout INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_by_actor TEXT DEFAULT 'console',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_partner_contracts_prog
  ON partner_contracts(org_id, program_id, active, version DESC);

CREATE TABLE IF NOT EXISTS partner_contract_acceptances (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL REFERENCES programs(id) ON DELETE CASCADE,
  contract_id TEXT NOT NULL REFERENCES partner_contracts(id) ON DELETE CASCADE,
  contract_version INTEGER NOT NULL,
  affiliate_id TEXT NOT NULL REFERENCES affiliates(id) ON DELETE CASCADE,
  signer_full_name TEXT NOT NULL,
  signer_email TEXT NOT NULL,
  signer_ip_hash TEXT NOT NULL,
  user_agent TEXT DEFAULT '',
  content_sha256_hex TEXT NOT NULL,
  accepted_at INTEGER NOT NULL,
  UNIQUE (contract_id, contract_version, affiliate_id)
);
CREATE INDEX IF NOT EXISTS idx_partner_contract_accept_aff
  ON partner_contract_acceptances(org_id, affiliate_id, accepted_at DESC);

-- Reconcile missing referral_links & maturation hot-path indexes (OPS-20)
CREATE INDEX IF NOT EXISTS idx_referral_links_slug_created
  ON referral_links(short_slug, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referral_links_org_prog_slug
  ON referral_links(org_id, program_id, short_slug);
CREATE INDEX IF NOT EXISTS idx_referral_links_affiliate
  ON referral_links(org_id, affiliate_id);
CREATE INDEX IF NOT EXISTS idx_commissions_pending_matures
  ON commissions(status, matures_at)
  WHERE status = 'pending';

-- Out-of-order refund webhook staging table (WHK-18)
CREATE TABLE IF NOT EXISTS pending_webhook_refunds (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  program_id TEXT NOT NULL,
  env_mode TEXT NOT NULL DEFAULT 'live',
  external_order_id TEXT NOT NULL,
  alternate_order_id TEXT,
  external_event_id TEXT NOT NULL,
  refund_amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  is_cumulative_refund INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  full_refund INTEGER NOT NULL DEFAULT 0,
  is_net_of_tax INTEGER NOT NULL DEFAULT 0,
  is_dispute INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE(org_id, program_id, external_event_id)
);
CREATE INDEX IF NOT EXISTS idx_pending_wh_refunds_order
  ON pending_webhook_refunds(org_id, program_id, env_mode, external_order_id);

-- Rebuild payout_webhook_events for tenant-scoped PRIMARY KEY (org_id, provider, event_id) (WHK-20)
PRAGMA defer_foreign_keys = ON;
CREATE TABLE IF NOT EXISTS payout_webhook_events_v2 (
  event_id TEXT NOT NULL,
  org_id TEXT NOT NULL,
  program_id TEXT,
  provider TEXT NOT NULL,
  payout_item_id TEXT,
  event_type TEXT NOT NULL,
  status_applied TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  processed_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, provider, event_id)
);
INSERT OR IGNORE INTO payout_webhook_events_v2 (
  event_id, org_id, program_id, provider, payout_item_id,
  event_type, status_applied, payload_json, processed_at
) SELECT
  event_id, COALESCE(NULLIF(org_id, ''), 'org_default'), program_id,
  COALESCE(NULLIF(provider, ''), 'unknown'), payout_item_id,
  event_type, status_applied, payload_json, processed_at
FROM payout_webhook_events;
DROP TABLE payout_webhook_events;
ALTER TABLE payout_webhook_events_v2 RENAME TO payout_webhook_events;
CREATE INDEX IF NOT EXISTS idx_payout_webhook_events_item
  ON payout_webhook_events(org_id, payout_item_id)
  WHERE payout_item_id IS NOT NULL;
PRAGMA defer_foreign_keys = OFF;
