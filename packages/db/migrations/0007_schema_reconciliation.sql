-- 0007_schema_reconciliation.sql
-- Reconciles standalone D1 migration files with runtime applyDataPlaneSchema:
-- alternate_order_id cross-channel order deduplication, admin session revocation timestamps,
-- and hashed prospect emails + updated_at on B2B deal registrations.

ALTER TABLE conversions ADD COLUMN alternate_order_id TEXT;
CREATE INDEX IF NOT EXISTS idx_conversions_alt_order
  ON conversions(org_id, program_id, env_mode, alternate_order_id)
  WHERE alternate_order_id IS NOT NULL;

ALTER TABLE admin_users ADD COLUMN password_updated_at INTEGER;

ALTER TABLE deal_registrations ADD COLUMN normalized_email_hash TEXT;
ALTER TABLE deal_registrations ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_deal_regs_email_hash
  ON deal_registrations(org_id, program_id, env_mode, normalized_email_hash)
  WHERE normalized_email_hash IS NOT NULL;
